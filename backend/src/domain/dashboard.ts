import { DateTime } from 'luxon';
import { addDays } from './schedule.js';

// The Home dashboard's "Needs you" list: everything across tasks, bills and
// money that wants the person's attention, ranked so the most urgent comes
// first. Pure functions, no database, so the ranking is easy to test.

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low'];

/** A shortfall this close is as urgent as a late task. */
export const SHORTFALL_URGENT_DAYS = 7;
/** Bills due this soon are worth a look before the day they're due. */
export const BILL_SOON_DAYS = 3;
/** The same threshold as the scheduler's "update your balances" reminder. */
export const STALE_BALANCE_DAYS = 31;
/**
 * A task that went late within this many hours is still worth doing now
 * (take the supplement, start the laundry). Older ones are about ticking off
 * what happened, so they're grouped into one "catch up" line.
 */
export const LATE_RECENT_HOURS = 3;

export type AttentionItem =
  | {
      kind: 'task' | 'bill';
      key: string;
      severity: Severity;
      taskId: string;
      title: string;
      emoji: string | null;
      /** The day a tick counts for. */
      occurrenceDate: string;
      dueAt: string;
      status: 'due' | 'overdue';
      /** Whose it is, when it isn't yours: "Papa" for his tablet. */
      assigneeName: string | null;
      amount: number | null;
    }
  | {
      kind: 'bill_soon';
      key: string;
      severity: Severity;
      taskId: string;
      title: string;
      emoji: string | null;
      date: string;
      amount: number;
    }
  | {
      kind: 'weekly';
      key: string;
      severity: Severity;
      taskId: string;
      title: string;
      emoji: string | null;
      count: number;
      target: number;
      /** Days left this week, today included. */
      daysLeft: number;
    }
  | {
      kind: 'catch_up';
      key: string;
      severity: Severity;
      count: number;
      /** The first few, in the order they were due. */
      tasks: { title: string; emoji: string | null; assigneeName: string | null }[];
    }
  | { kind: 'shortfall'; key: string; severity: Severity; date: string; amount: number; bill: string | null }
  | { kind: 'budget'; key: string; severity: Severity; category: string; spent: number; budget: number }
  | { kind: 'stale_balances'; key: string; severity: Severity; days: number };

export interface TaskInput {
  id: string;
  title: string;
  emoji: string | null;
  status: 'pending' | 'due' | 'overdue' | 'done';
  occurrenceDate: string;
  dueAt: string;
  assigneeName: string | null;
  /** Someone else's task you asked to be told about ("if Papa hasn't taken his tablet by 9:30"). */
  watching: boolean;
  amount: number | null;
}

export interface WeeklyInput {
  id: string;
  title: string;
  emoji: string | null;
  target: number;
  countThisWeek: number;
  doneToday: boolean;
}

export interface AttentionInput {
  today: string;
  /** The current time, ISO. */
  now: string;
  tasks: TaskInput[];
  weekly: WeeklyInput[];
  /** Unpaid bills with their next dates, from the money data. */
  bills: { id: string; title: string; emoji: string | null; amount: number; unpaid: string[] }[];
  shortfall: { date: string; amount: number; bill: string | null } | null;
  budgets: { category: string; spent: number; budget: number }[];
  staleDays: number | null;
}

/** Days left in the (Monday to Sunday) week, today included. */
export function daysLeftInWeek(today: string): number {
  return 8 - DateTime.fromISO(today, { zone: 'UTC' }).weekday;
}

/**
 * A weekly goal is at risk when there's at most one spare day left to fit
 * the rest in: 3 gym sessions a week with 1 done and 3 days to go. Once it
 * can't be reached any more, it's no use nagging about it.
 */
export function weeklyAtRisk(item: WeeklyInput, today: string): boolean {
  const left = item.target - item.countThisWeek;
  if (left <= 0) return false;
  const days = daysLeftInWeek(today) - (item.doneToday ? 1 : 0);
  return left <= days && days - left <= 1;
}

const rank = (s: Severity) => SEVERITIES.indexOf(s);

export function attentionItems(input: AttentionInput): AttentionItem[] {
  const { today } = input;
  const items: (AttentionItem & { order: string })[] = [];

  const now = Date.parse(input.now);
  const earlier: TaskInput[] = [];
  for (const t of input.tasks) {
    if (t.status !== 'due' && t.status !== 'overdue') continue;
    const bill = t.amount != null;
    // Someone else's task (a child's) is theirs to do until it's late.
    if (!bill && t.assigneeName && t.status === 'due') continue;
    // A routine missed this morning isn't urgent at 2 pm; bills and things
    // you asked to be told about always are.
    if (!bill && !t.watching && t.status === 'overdue' && now - Date.parse(t.dueAt) > LATE_RECENT_HOURS * 3_600_000) {
      earlier.push(t);
      continue;
    }
    items.push({
      kind: bill ? 'bill' : 'task',
      key: `task:${t.id}:${t.occurrenceDate}`,
      // Late (past its grace time) beats due (past its time, still in grace).
      severity: t.status === 'overdue' ? 'critical' : 'high',
      taskId: t.id,
      title: t.title,
      emoji: t.emoji,
      occurrenceDate: t.occurrenceDate,
      dueAt: t.dueAt,
      status: t.status,
      assigneeName: t.assigneeName,
      amount: t.amount,
      order: t.dueAt,
    });
  }

  // Bills already due or late are on the task list above. These are the ones
  // coming up: later today, or in the next few days.
  const listed = new Set(items.map((i) => (i.kind === 'task' || i.kind === 'bill' ? i.taskId : '')));
  const soon = addDays(today, BILL_SOON_DAYS);
  for (const b of input.bills) {
    const date = b.unpaid.find((d) => d >= today && d <= soon);
    if (!date || listed.has(b.id)) continue;
    items.push({ kind: 'bill_soon', key: `bill:${b.id}:${date}`, severity: 'medium', taskId: b.id, title: b.title, emoji: b.emoji, date, amount: b.amount, order: date });
  }

  if (input.shortfall) {
    const s = input.shortfall;
    items.push({
      kind: 'shortfall',
      key: `shortfall:${s.date}`,
      severity: s.date <= addDays(today, SHORTFALL_URGENT_DAYS) ? 'critical' : 'high',
      date: s.date,
      amount: s.amount,
      bill: s.bill,
      order: s.date,
    });
  }

  // One earlier miss is shown as itself; several become one line.
  if (earlier.length === 1) {
    const t = earlier[0]!;
    items.push({ kind: 'task', key: `task:${t.id}:${t.occurrenceDate}`, severity: 'medium', taskId: t.id, title: t.title, emoji: t.emoji, occurrenceDate: t.occurrenceDate, dueAt: t.dueAt, status: 'overdue', assigneeName: t.assigneeName, amount: null, order: '~~' });
  } else if (earlier.length > 1) {
    items.push({
      kind: 'catch_up',
      key: `catch_up:${today}`,
      severity: 'medium',
      count: earlier.length,
      tasks: earlier.slice(0, 3).map((t) => ({ title: t.title, emoji: t.emoji, assigneeName: t.assigneeName })),
      order: '~~',
    });
  }

  const daysLeft = daysLeftInWeek(today);
  for (const w of input.weekly) {
    if (!weeklyAtRisk(w, today)) continue;
    items.push({ kind: 'weekly', key: `weekly:${w.id}`, severity: 'medium', taskId: w.id, title: w.title, emoji: w.emoji, count: w.countThisWeek, target: w.target, daysLeft, order: '~' });
  }

  for (const b of input.budgets) {
    if (b.spent <= b.budget) continue;
    // Furthest over first.
    const over = String(Math.round(1e9 - (b.spent - b.budget))).padStart(10, '0');
    items.push({ kind: 'budget', key: `budget:${b.category}`, severity: 'low', category: b.category, spent: b.spent, budget: b.budget, order: over });
  }

  if (input.staleDays != null && input.staleDays > STALE_BALANCE_DAYS) {
    items.push({ kind: 'stale_balances', key: 'stale', severity: 'low', days: input.staleDays, order: '~~' });
  }

  // Plain code-unit order, not localeCompare: collation puts "~" before digits.
  const byOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return items
    .sort((a, b) => rank(a.severity) - rank(b.severity) || byOrder(a.order, b.order))
    .map(({ order: _order, ...item }) => item as AttentionItem);
}

/**
 * How much could go on extras without dipping into the cushion at the
 * tightest point of the forecast, after everyday spending, bills and income.
 */
export function safeToSpend(lowestBalance: number, cushion: number): number {
  return Math.max(0, Math.floor(lowestBalance - cushion));
}
