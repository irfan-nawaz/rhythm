import type { Sql } from '../db.js';
import type { Card } from './tools/tool.js';
import type { Call } from './orchestrator.js';

// What went on behind an answer: every time the model was asked, kept as long
// as the answer itself. And a copy of the answers people reported as wrong,
// for whoever runs this server (npm run assistant:reports).

/** Reports go after this many days, read or not. */
export const REPORT_DAYS = 90;
/** How much of the chat before the question goes into a report. */
const EARLIER_MESSAGES = 4;

export async function saveCalls(db: Sql, messageId: string, calls: Call[]): Promise<void> {
  if (calls.length === 0) return;
  const rows = calls.map((c) => ({ ...c, messageId, tools: db.json(c.tools as never) }));
  await db`insert into assistant_calls ${db(rows, 'messageId', 'helper', 'model', 'tokensIn', 'tokensOut', 'ms', 'said', 'tools', 'problem')}`;
}

/** How one of their own answers came about: the version of the instructions, and every call in order. */
export async function traceOf(db: Sql, userId: string, messageId: string): Promise<{ instructions: string | null; calls: Call[] } | null> {
  const [answer] = await db<{ instructions: string | null }[]>`
    select instructions from assistant_messages where id = ${messageId} and user_id = ${userId} and role = 'assistant'`;
  if (!answer) return null;
  const calls = await db<Call[]>`
    select helper, model, tokens_in, tokens_out, ms, said, tools, problem from assistant_calls where message_id = ${messageId} order by id`;
  return { instructions: answer.instructions, calls: [...calls] };
}

export interface Report {
  id: string;
  createdAt: Date;
  name: string;
  comment: string | null;
  question: string;
  answer: string;
  details: {
    /** Why there was no answer, when there was none. */
    error: string | null;
    instructions: string | null;
    before: { role: 'person' | 'assistant'; text: string }[];
    cards: { card: Card; status: string }[];
    calls: Call[];
  };
}

/** Copies one of their own answers for whoever runs the server. False when there is no such answer. */
export async function reportAnswer(db: Sql, userId: string, messageId: string, comment: string | null): Promise<boolean> {
  const [answer] = await db<{ chatId: string; position: string; text: string; error: string | null }[]>`
    select chat_id, position, text, error from assistant_messages
    where id = ${messageId} and user_id = ${userId} and role = 'assistant' and status in ('done', 'failed')`;
  if (!answer) return false;
  const [before, cards, trace] = await Promise.all([
    db<{ role: 'person' | 'assistant'; text: string }[]>`
      select role, text from assistant_messages
      where chat_id = ${answer.chatId} and user_id = ${userId} and position < ${answer.position} order by position desc limit ${EARLIER_MESSAGES + 1}`,
    db<{ card: Card; status: string }[]>`select card, status from assistant_drafts where message_id = ${messageId} and user_id = ${userId} order by created_at, id`,
    traceOf(db, userId, messageId),
  ]);
  const [question, ...earlier] = before;
  const details: Report['details'] = { ...trace!, error: answer.error, before: earlier.reverse(), cards: [...cards] };
  await db`
    insert into assistant_reports (user_id, message_id, comment, question, answer, details)
    values (${userId}, ${messageId}, ${comment}, ${question?.text ?? ''}, ${answer.text}, ${db.json(details as never)})
    on conflict (message_id) do update set comment = coalesce(excluded.comment, assistant_reports.comment)`;
  return true;
}

export const allReports = (db: Sql) =>
  db<Report[]>`
    select r.id, r.created_at, u.name, r.comment, r.question, r.answer, r.details
    from assistant_reports r join users u on u.id = r.user_id order by r.created_at`;
