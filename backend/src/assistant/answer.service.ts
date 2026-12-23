import { Inject, Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import type { SessionUser } from '../api/common/session.js';
import { TasksService } from '../api/tasks/tasks.service.js';
import type { Sql } from '../db.js';
import { todayIn } from '../domain/schedule.js';
import { publishToUsers } from '../events.js';
import { SQL } from '../infra.module.js';
import { logger } from '../logger.js';
import { assistantAnswers, assistantTools } from '../metrics.js';
import { messagesOf, type FailReason } from './chats.js';
import { draftsOfMessages, saveDraft } from './drafts.js';
import { createModel, ModelError } from './model.js';
import { answerQuestion, cardWords, type Step } from './orchestrator.js';
import { loadPeople } from './tools/people.js';
import type { ToolContext } from './tools/tool.js';

/** From start to finish. A small model on a small card needs seconds to tens of seconds; this is for when something hangs. */
const MAX_MS = 5 * 60_000;

/** Thrown inside the work when the person tapped Stop. */
class Stopped extends Error {}
/** The reason a running answer is broken off when this process has to stop. */
export class ShuttingDown extends Error {}

interface Claimed extends SessionUser {
  messageId: string;
  chatId: string;
}

/**
 * Answers questions to Ask Rhythm, in the worker process. The empty answer in
 * the database is the record of the work, so this can be broken off and started
 * again: a second run first removes what the first one left behind.
 */
@Injectable()
export class AnswerService {
  private readonly model = createModel();

  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly tasks: TasksService,
  ) {}

  async answer(messageId: string, shutdown: AbortSignal): Promise<string> {
    const [claimed] = await this.sql<Claimed[]>`
      update assistant_messages m set status = 'working', steps = '[]'
      from users u
      where m.id = ${messageId} and m.status in ('queued', 'working') and u.id = m.user_id
      returning m.id as message_id, m.chat_id, u.id, u.email, u.name, u.timezone`;
    if (!claimed) return 'nothing to do'; // answered already, stopped, or the chat was deleted
    await this.sql`delete from assistant_drafts where message_id = ${messageId} and status = 'waiting'`;
    this.changed(claimed.id);

    const timer = assistantAnswers.startTimer();
    const late = AbortSignal.timeout(MAX_MS);
    try {
      await this.work(claimed, AbortSignal.any([shutdown, late]));
      timer({ result: 'done' });
      return 'done';
    } catch (err) {
      if (err instanceof Stopped) {
        timer({ result: 'stopped' });
        return 'stopped';
      }
      if (shutdown.aborted) {
        // Hand it back: another copy of the worker starts over in a second.
        await this.sql`update assistant_messages set status = 'queued' where id = ${messageId} and status = 'working'`;
        throw new ShuttingDown();
      }
      const reason: FailReason | null = late.aborted ? 'late' : err instanceof ModelError ? err.reason : null;
      if (!reason) throw err; // the database, or a bug: the queue tries again
      logger.warn({ messageId, reason, err: (err as Error).message }, 'the assistant could not answer');
      await this.fail(messageId, reason);
      timer({ result: reason });
      return reason;
    } finally {
      this.changed(claimed.id);
    }
  }

  /** The person sees why, in words the app has for each reason. */
  async fail(messageId: string, reason: FailReason): Promise<void> {
    const [failed] = await this.sql<{ userId: string }[]>`
      update assistant_messages set status = 'failed', error = ${reason}, finished_at = now()
      where id = ${messageId} and status in ('queued', 'working') returning user_id`;
    if (failed) this.changed(failed.userId);
  }

  private changed(userId: string) {
    publishToUsers([userId], { type: 'assistant.changed' });
  }

  private async work({ messageId, chatId, ...user }: Claimed, signal: AbortSignal): Promise<void> {
    if (!this.model) throw new ModelError('missing', 'ASSISTANT_MODEL is not set for the worker');
    const earlier = await messagesOf(this.sql, user.id, chatId, messageId);
    const question = earlier.pop();
    if (question?.role !== 'person') throw new Stopped(); // can't happen: they're written together
    const answers = earlier.filter((m) => m.role === 'assistant' && m.status === 'done');
    const cards = await draftsOfMessages(this.sql, user.id, answers.map((m) => m.id));

    const ctx: ToolContext = {
      db: this.sql,
      user,
      today: todayIn(user.timezone),
      tasks: this.tasks,
      said: [...earlier.filter((m) => m.role === 'person').slice(-2), question].map((m) => m.text).join('\n'),
    };
    const { groups, members } = await loadPeople(ctx);
    const people = groups
      .map((g) => {
        const others = members.filter((m) => m.groupId === g.id && !m.isYou).map((m) => `${m.name}${m.hasAccount ? '' : ' (no account)'}`);
        return `${g.name}${g.kind === 'personal' ? ' (only theirs)' : ''}: ${others.length > 0 ? others.join(', ') : 'nobody else'}`;
      })
      .join('. ');

    const outcome = await answerQuestion({
      model: this.model,
      ctx,
      text: question.text,
      history: earlier.filter((m) => m.role === 'person' || (m.status === 'done' && m.text)).map((m) => ({ role: m.role, text: m.text })),
      lastSpecialist: answers.at(-1)?.specialists.at(-1) ?? null,
      situation: {
        name: user.name.split(' ')[0] ?? user.name,
        now: DateTime.now().setZone(user.timezone).toFormat("cccc d LLLL yyyy, HH:mm"),
        people,
        cards: cards.filter((d) => d.status !== 'replaced').slice(-5).map((d) => `${cardWords(d.card)} (${STATUS_WORDS[d.status]})`),
      },
      onStep: (steps) => this.saveSteps(messageId, user.id, steps),
      signal,
    });

    await this.sql.begin(async (tx) => {
      const [saved] = await tx`
        update assistant_messages
        set status = 'done', text = ${outcome.text}, specialists = ${outcome.specialists}::text[], steps = ${tx.json(outcome.steps as never)},
            model = ${this.model!.name}, finished_at = now()
        where id = ${messageId} and status = 'working' returning id`;
      if (!saved) throw new Stopped();
      for (const draft of outcome.drafts) await saveDraft(tx as unknown as Sql, user.id, draft, { messageId });
    });
  }

  /** Shows the person what it's looking at, and notices when they tapped Stop. */
  private async saveSteps(messageId: string, userId: string, steps: Step[]): Promise<void> {
    const last = steps.at(-1)!;
    assistantTools.inc({ tool: last.tool, result: last.ok ? 'ok' : 'error', from: 'chat' });
    const [still] = await this.sql`
      update assistant_messages set steps = ${this.sql.json(steps as never)} where id = ${messageId} and status = 'working' returning id`;
    if (!still) throw new Stopped();
    this.changed(userId);
  }
}

const STATUS_WORDS = {
  waiting: 'waiting for their tap',
  applying: 'being saved',
  approved: 'they approved it, it is done',
  declined: 'they said no',
  replaced: 'replaced',
  failed: 'it failed',
} as const;
