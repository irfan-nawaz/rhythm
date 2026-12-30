import { HttpException, Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { SessionUser } from '../api/common/session.js';
import { conflict, notFound } from '../api/common/errors.js';
import { FitnessActionsService } from '../api/fitness/fitness-actions.service.js';
import { ProfileService } from '../api/me/profile.service.js';
import { TestNotificationService } from '../api/notifications/test-notification.service.js';
import { TaskActionsService } from '../api/tasks/task-actions.service.js';
import { TasksService } from '../api/tasks/tasks.service.js';
import type { Sql } from '../db.js';
import { InvalidInputError } from '../domain/errors.js';
import { todayIn } from '../domain/schedule.js';
import { SQL } from '../infra.module.js';
import { logger } from '../logger.js';
import { assistantDrafts } from '../metrics.js';
import type { NewDraft } from './orchestrator.js';
import { findTool, tools } from './tools/index.js';
import type { Card } from './tools/tool.js';

// The gate between what a model wants and what happens. A tool only leaves a
// draft here. apply() runs in one place, DraftsService.approve, and only for
// the person the draft belongs to, on their own request. No model, and no other
// AI app, can call it.

export type DraftStatus = 'waiting' | 'applying' | 'approved' | 'declined' | 'replaced' | 'failed';

export interface Draft {
  id: string;
  messageId: string | null;
  /** The AI app that prepared it, or null when it was Ask Rhythm. */
  app: string | null;
  tool: string;
  card: Card;
  status: DraftStatus;
  error: string | null;
  href: string | null;
  createdAt: Date;
}

/** Cards nobody answered are forgotten after a week: by then they'd surprise people. */
const DRAFT_DAYS = 7;
/** Longer than this in 'applying' means the process stopped halfway. */
const STUCK_MINUTES = 1;

/**
 * What reads of drafts select. A draft left halfway by a restart shows as
 * failed: nobody can tell whether it went through, so it says to look. One
 * nobody answered in time is as good as replaced.
 */
const columns = (db: Sql) => db`
  id, message_id, app, tool, card, created_at, href,
  case when status = 'applying' and decided_at < now() - ${`${STUCK_MINUTES} minutes`}::interval then 'failed'
       when status = 'waiting' and created_at <= now() - ${`${DRAFT_DAYS} days`}::interval then 'replaced'
       else status end as status,
  case when status = 'applying' and decided_at < now() - ${`${STUCK_MINUTES} minutes`}::interval
       then 'Rhythm restarted while saving this. Check whether it is there before trying again' else error end as error`;

/** Saves what a tool prepared. A newer draft about the same thing replaces one that's still waiting. */
export async function saveDraft(db: Sql, userId: string, draft: NewDraft, from: { messageId: string } | { app: string }): Promise<string> {
  const messageId = 'messageId' in from ? from.messageId : null;
  await db`
    update assistant_drafts set status = 'replaced', decided_at = now()
    where user_id = ${userId} and status = 'waiting' and tool = ${draft.tool} and about = ${draft.about}`;
  const [row] = await db<{ id: string }[]>`
    insert into assistant_drafts (user_id, message_id, app, tool, payload, card, about)
    values (${userId}, ${messageId}, ${'app' in from ? from.app : null}, ${draft.tool}, ${db.json(draft.payload as never)}, ${db.json(draft.card as never)}, ${draft.about})
    returning id`;
  assistantDrafts.inc({ tool: draft.tool, outcome: 'prepared' });
  return row!.id;
}

export const draftsOfMessages = (db: Sql, userId: string, messageIds: string[]) =>
  db<Draft[]>`select ${columns(db)} from assistant_drafts where user_id = ${userId} and message_id = any(${messageIds}::uuid[]) order by created_at, id`;

/** Drafts other AI apps left. They have no chat to show up in, so Ask Rhythm lists them on top. */
export const draftsFromApps = (db: Sql, userId: string) =>
  db<Draft[]>`
    select ${columns(db)} from assistant_drafts
    where user_id = ${userId} and app is not null and status = 'waiting' and created_at > now() - ${`${DRAFT_DAYS} days`}::interval
    order by created_at desc limit 20`;

/** How many changes wait for a yes, for Home. */
export async function countWaiting(db: Sql, userId: string): Promise<number> {
  const [row] = await db<{ count: number }[]>`
    select count(*)::int as count from assistant_drafts
    where user_id = ${userId} and status = 'waiting' and created_at > now() - ${`${DRAFT_DAYS} days`}::interval`;
  return row!.count;
}

@Injectable()
export class DraftsService {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly tasks: TasksService,
    private readonly taskActions: TaskActionsService,
    private readonly fitnessActions: FitnessActionsService,
    private readonly profile: ProfileService,
    private readonly testNotification: TestNotificationService,
  ) {
    // Counted from 0, or Prometheus would miss the first one after every restart.
    for (const { name } of tools.filter((t) => t.kind === 'change')) for (const outcome of ['approved', 'declined', 'failed']) assistantDrafts.inc({ tool: name, outcome }, 0);
  }

  private async get(user: SessionUser, id: string): Promise<Draft> {
    const [draft] = await this.sql<Draft[]>`select ${columns(this.sql)} from assistant_drafts where id = ${id} and user_id = ${user.id}`;
    if (!draft) throw notFound('Card');
    return draft;
  }

  /**
   * The person said yes. The draft is claimed first, so a double tap, or two
   * devices, do it once; then the change goes through the same code as the
   * pages, which checks the person's rights again. Things may have changed
   * since the card was made: then it fails with the reason, and nothing happens.
   */
  async approve(user: SessionUser, id: string): Promise<Draft> {
    const [claimed] = await this.sql<{ tool: string; payload: object }[]>`
      update assistant_drafts set status = 'applying', decided_at = now()
      where id = ${id} and user_id = ${user.id} and status = 'waiting' and created_at > now() - ${`${DRAFT_DAYS} days`}::interval
      returning tool, payload`;
    if (!claimed) {
      const draft = await this.get(user, id);
      if (draft.status === 'approved' || draft.status === 'applying') return draft;
      throw conflict(draft.status === 'replaced' ? 'This card is out of date. Ask again' : 'This card was already answered', 'draft_closed');
    }
    const tool = findTool(claimed.tool);
    try {
      if (tool?.kind !== 'change') throw new InvalidInputError('Rhythm can no longer do this');
      const { href = null } = await tool.apply(
        {
          db: this.sql,
          user,
          today: todayIn(user.timezone),
          tasks: this.tasks,
          taskActions: this.taskActions,
          fitnessActions: this.fitnessActions,
          profile: this.profile,
          testNotification: this.testNotification,
        },
        claimed.payload as never,
      );
      await this.sql`update assistant_drafts set status = 'approved', href = ${href} where id = ${id}`;
      assistantDrafts.inc({ tool: claimed.tool, outcome: 'approved' });
    } catch (err) {
      const reason = reasonOf(err);
      if (!reason) {
        // Not the draft's fault (the database, a bug): it can be tried again.
        await this.sql`update assistant_drafts set status = 'waiting', decided_at = null where id = ${id}`.catch(() => {});
        throw err;
      }
      logger.info({ draftId: id, tool: claimed.tool, reason }, 'draft could not be applied');
      await this.sql`update assistant_drafts set status = 'failed', error = ${reason} where id = ${id}`;
      assistantDrafts.inc({ tool: claimed.tool, outcome: 'failed' });
    }
    return this.get(user, id);
  }

  async decline(user: SessionUser, id: string): Promise<Draft> {
    const [declined] = await this.sql<{ tool: string }[]>`
      update assistant_drafts set status = 'declined', decided_at = now()
      where id = ${id} and user_id = ${user.id} and status = 'waiting' returning tool`;
    if (declined) assistantDrafts.inc({ tool: declined.tool, outcome: 'declined' });
    return this.get(user, id);
  }
}

/** Why a change was refused, in words for the person. Null for anything unexpected. */
function reasonOf(err: unknown): string | null {
  if (err instanceof InvalidInputError) return err.message;
  if (err instanceof z.ZodError) return 'Some of the details are no longer valid';
  if (err instanceof HttpException && err.getStatus() < 500) return (err.getResponse() as { message?: string }).message ?? err.message;
  return null;
}
