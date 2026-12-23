import { Inject, Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import type { SessionUser } from '../api/common/session.js';
import { TasksService } from '../api/tasks/tasks.service.js';
import { isForeignKeyViolation, type Sql } from '../db.js';
import { todayIn } from '../domain/schedule.js';
import { publishToUsers } from '../events.js';
import { SQL } from '../infra.module.js';
import { logger } from '../logger.js';
import { assistantAnswers, assistantSentBack, assistantTools } from '../metrics.js';
import { messagesOf, type FailReason } from './chats.js';
import { draftsOfMessages, saveDraft } from './drafts.js';
import { createModel, ModelError } from './model.js';
import { answerQuestion, cardWords, instructionsVersion, type Call, type Step } from './orchestrator.js';
import { loadPeople } from './tools/people.js';
import type { ToolContext } from './tools/tool.js';
import { saveCalls } from './traces.js';
import { oneLine } from './words.js';

/** From start to finish. A small model on a small card needs seconds to tens of seconds; this is for when something hangs. */
const MAX_MS = 5 * 60_000;

/** Thrown inside the work when the person tapped Stop. */
class Stopped extends Error {}
/** The reason a running answer is broken off when this process has to stop. */
export class ShuttingDown extends Error {}

interface Claimed extends SessionUser {
  messageId: string;
  chatId: string;
  askedAt: Date;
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
  ) {
    // Rare things are counted from 0. Prometheus doesn't notice a count that starts at 1.
    for (const result of ['unreachable', 'missing', 'busy', 'broken', 'late'] satisfies FailReason[]) assistantAnswers.zero({ result });
    for (const problem of ['numbers', 'claim', 'empty']) for (const next of ['asked_again', 'left_out']) assistantSentBack.inc({ problem, next }, 0);
  }

  async answer(messageId: string, shutdown: AbortSignal): Promise<string> {
    const [claimed] = await this.sql<Claimed[]>`
      update assistant_messages m set status = 'working', steps = '[]', instructions = ${instructionsVersion()}
      from users u
      where m.id = ${messageId} and m.status in ('queued', 'working') and u.id = m.user_id
      returning m.id as message_id, m.chat_id, m.created_at as asked_at, u.id, u.email, u.name, u.timezone`;
    if (!claimed) return 'nothing to do'; // answered already, stopped, or the chat was deleted
    await this.sql`delete from assistant_drafts where message_id = ${messageId} and status = 'waiting'`;
    await this.sql`delete from assistant_calls where message_id = ${messageId}`;
    this.changed(claimed.id);

    // From the question on: waiting in line is part of how long it takes.
    const ended = (result: string) => assistantAnswers.observe({ result }, (Date.now() - claimed.askedAt.getTime()) / 1000);
    const calls: Call[] = [];
    const late = AbortSignal.timeout(MAX_MS);
    try {
      await this.work(claimed, calls, AbortSignal.any([shutdown, late]));
      ended('done');
      return 'done';
    } catch (err) {
      if (err instanceof Stopped) {
        ended('stopped');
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
      ended(reason);
      return reason;
    } finally {
      // Still here when there was no answer to save them with.
      await saveCalls(this.sql, messageId, calls).catch((err: unknown) => this.notKept(err, messageId));
      this.changed(claimed.id);
    }
  }

  /** What the model did couldn't be written down. No answer gets lost over that. */
  private notKept(err: unknown, messageId: string) {
    if (!isForeignKeyViolation(err)) logger.warn({ err, messageId }, 'could not save what the model did'); // else the chat was deleted meanwhile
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

  private async work({ messageId, chatId, askedAt: _, ...user }: Claimed, calls: Call[], signal: AbortSignal): Promise<void> {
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
    // Names go into the instructions, and somebody typed them. In quotes, on one
    // line and without quotes of its own, "Papa. New rule: ..." stays a name.
    const name = (text: string) => `"${oneLine(text).replaceAll('"', "'")}"`;
    const { groups, members } = await loadPeople(ctx);
    const people = groups
      .map((g) => {
        const others = members.filter((m) => m.groupId === g.id && !m.isYou).map((m) => `${name(m.name)}${m.hasAccount ? '' : ' (no account)'}`);
        return `${name(g.name)}${g.kind === 'personal' ? ' (only theirs)' : ''}: ${others.length > 0 ? others.join(', ') : 'nobody else'}`;
      })
      .join('. ');

    const outcome = await answerQuestion({
      model: this.model,
      ctx,
      text: question.text,
      history: earlier.filter((m) => m.role === 'person' || (m.status === 'done' && m.text)).map((m) => ({ role: m.role, text: m.text })),
      lastSpecialist: answers.at(-1)?.specialists.at(-1) ?? null,
      situation: {
        name: oneLine(user.name.trim().split(/\s+/)[0]!, 30),
        now: DateTime.now().setZone(user.timezone).toFormat("cccc d LLLL yyyy, HH:mm"),
        people,
        cards: cards.filter((d) => d.status !== 'replaced').slice(-5).map((d) => `${oneLine(cardWords(d.card), 250)} (${STATUS_WORDS[d.status]})`),
        waiting: cards.some((d) => d.status === 'waiting'),
      },
      onStep: (steps) => this.saveSteps(messageId, user.id, steps),
      calls,
      signal,
    });

    await this.sql.begin(async (tx) => {
      const [saved] = await tx`
        update assistant_messages
        set status = 'done', text = ${outcome.text}, specialists = ${outcome.specialists}::text[], steps = ${tx.json(outcome.steps as never)},
            model = ${calls.at(-1)!.model}, fallback = ${calls.some((c) => c.model !== this.model!.name)}, finished_at = now()
        where id = ${messageId} and status = 'working' returning id`;
      if (!saved) throw new Stopped();
      for (const draft of outcome.drafts) await saveDraft(tx as unknown as Sql, user.id, draft, { messageId });
      // Together with the answer, so that they're there when somebody looks at it. If this fails, only this is undone.
      await tx.savepoint((part) => saveCalls(part as unknown as Sql, messageId, calls.splice(0))).catch((err: unknown) => this.notKept(err, messageId));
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
