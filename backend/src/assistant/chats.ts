import type { Sql } from '../db.js';
import { draftsOfMessages, type Draft } from './drafts.js';
import type { Step } from './orchestrator.js';
import type { Helper } from './specialists.js';
import { REPORT_DAYS } from './traces.js';

// Chats and messages in the database. Only the person themself can read theirs.

/** A chat goes this many days after its last message. */
export const CHAT_DAYS = 30;
/** Enough of a long chat to scroll back through. */
const MAX_MESSAGES = 60;

export type MessageStatus = 'queued' | 'working' | 'done' | 'failed' | 'stopped';
/** Why an answer failed. The app has the words. */
export type FailReason = 'unreachable' | 'missing' | 'busy' | 'broken' | 'late';

export interface Message {
  id: string;
  role: 'person' | 'assistant';
  text: string;
  status: MessageStatus;
  specialists: Helper[];
  steps: Step[];
  error: FailReason | null;
  /** The model that wrote it. Null for a plain "Okay, nothing changed", which needs none. */
  model: string | null;
  /** The second model answered, because the first one was down. */
  fallback: boolean;
  /** They told whoever runs the server that it's wrong. */
  reported: boolean;
  createdAt: Date;
}

/** Their chat, with its messages and the cards under them. Everyone has at most one. */
export async function currentChat(db: Sql, userId: string): Promise<{ id: string; messages: (Message & { drafts: Draft[] })[] } | null> {
  const [chat] = await db<{ id: string }[]>`
    select id from assistant_chats where user_id = ${userId}`;
  if (!chat) return null;
  const messages = await messagesOf(db, userId, chat.id);
  const drafts = await draftsOfMessages(db, userId, messages.filter((m) => m.role === 'assistant').map((m) => m.id));
  return { id: chat.id, messages: messages.map((m) => ({ ...m, drafts: drafts.filter((d) => d.messageId === m.id && d.status !== 'replaced') })) };
}

/** Newest last. `before`: only what came before this message. */
export async function messagesOf(db: Sql, userId: string, chatId: string, before?: string): Promise<Message[]> {
  const rows = await db<Message[]>`
    select id, role, text, status, specialists, steps, error, model, fallback, created_at,
           exists (select 1 from assistant_reports r where r.message_id = assistant_messages.id) as reported
    from assistant_messages
    where chat_id = ${chatId} and user_id = ${userId}
      ${before ? db`and position < (select position from assistant_messages where id = ${before})` : db``}
    order by position desc limit ${MAX_MESSAGES}`;
  return [...rows].reverse();
}

/** Thrown when somebody reached their questions for the day. */
export class DailyLimitReached extends Error {}

/**
 * A question and the empty answer a worker will fill in. The unique index on
 * open answers refuses a second one while the first is being worked on.
 * Without a chat id it starts a new chat, and the last one goes: there's no
 * list of old chats, so one nobody can open shouldn't be kept either.
 */
export async function addQuestion(db: Sql, userId: string, chatId: string | null, text: string, dailyLimit: number): Promise<{ chatId: string; answerId: string }> {
  return db.begin(async (tx) => {
    const [counted] = await tx`
      insert into assistant_usage (user_id, day, questions) values (${userId}, current_date, 1)
      on conflict (user_id, day) do update set questions = assistant_usage.questions + 1 where assistant_usage.questions < ${dailyLimit}
      returning questions`;
    if (!counted) throw new DailyLimitReached();
    let id = chatId;
    if (id) {
      const [chat] = await tx`update assistant_chats set updated_at = now() where id = ${id} and user_id = ${userId} returning id`;
      if (!chat) id = null; // deleted meanwhile, on another device or by age
    }
    if (!id) {
      await tx`delete from assistant_chats where user_id = ${userId}`;
      const [chat] = await tx<{ id: string }[]>`insert into assistant_chats (user_id) values (${userId}) returning id`;
      id = chat!.id;
    }
    await tx`insert into assistant_messages (chat_id, user_id, role, text) values (${id}, ${userId}, 'person', ${text})`;
    const [answer] = await tx<{ id: string }[]>`
      insert into assistant_messages (chat_id, user_id, role, status) values (${id}, ${userId}, 'assistant', 'queued') returning id`;
    return { chatId: id, answerId: answer!.id };
  });
}

/** An answer that needs no model: the reply to a typed "yes" or "no". */
export async function addReply(db: Sql, userId: string, chatId: string, text: string, reply: string): Promise<void> {
  await db.begin(async (tx) => {
    await tx`update assistant_chats set updated_at = now() where id = ${chatId} and user_id = ${userId}`;
    await tx`insert into assistant_messages (chat_id, user_id, role, text) values (${chatId}, ${userId}, 'person', ${text})`;
    await tx`insert into assistant_messages (chat_id, user_id, role, text, finished_at) values (${chatId}, ${userId}, 'assistant', ${reply}, now())`;
  });
}

/**
 * Answers whose job got lost: the process stopped between saving the question
 * and queueing it, or the queue was down. Adding one again is safe, since its id
 * is the job id. One that has waited too long is given up, so the person isn't
 * left looking at "thinking". Run by the scheduler on every pass.
 */
export async function sweepAnswers(db: Sql): Promise<{ requeue: string[]; gaveUp: string[] }> {
  const gaveUp = await db<{ userId: string }[]>`
    update assistant_messages set status = 'failed', error = 'late', finished_at = now()
    where status in ('queued', 'working') and created_at < now() - interval '10 minutes'
    returning user_id`;
  const waiting = await db<{ id: string }[]>`
    select id from assistant_messages where status = 'queued' and created_at < now() - interval '30 seconds' order by created_at limit 100`;
  return { requeue: waiting.map((m) => m.id), gaveUp: gaveUp.map((m) => m.userId) };
}

/** Deletes chats nobody wrote in for a month, drafts from other apps as old as that, old counts and old reports. Run by the scheduler. */
export async function deleteOldChats(db: Sql): Promise<number> {
  const age = `${CHAT_DAYS} days`;
  const chats = await db`delete from assistant_chats where updated_at < now() - ${age}::interval returning id`;
  await db`delete from assistant_drafts where message_id is null and created_at < now() - ${age}::interval`;
  await db`delete from assistant_usage where day < current_date - 7`;
  await db`delete from assistant_reports where created_at < now() - ${`${REPORT_DAYS} days`}::interval`;
  return chats.length;
}
