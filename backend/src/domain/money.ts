import { addDays, carriesOver, latestOccurrence, openOccurrence, scheduledBetween, type Schedule } from './schedule.js';

// Money: the rules, as pure functions so they're unit tested without a
// database (test/money.test.ts). Loading the numbers is in money-data.ts.

export const ACCOUNT_KINDS = ['bank', 'cash', 'deposit', 'stocks', 'funds', 'retirement', 'gold', 'property', 'other'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** How the money is invested, for the target mix. */
export const ASSET_CLASSES = ['cash', 'debt', 'equity', 'gold', 'other'] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

/** What a new account counts as unless the person says otherwise. A debt fund is 'funds' but 'debt'. */
export const DEFAULT_CLASS: Record<AccountKind, AssetClass> = {
  bank: 'cash',
  cash: 'cash',
  deposit: 'debt',
  stocks: 'equity',
  funds: 'equity',
  retirement: 'debt',
  gold: 'gold',
  property: 'other',
  other: 'other',
};
export const SPENDABLE_KINDS: readonly AccountKind[] = ['bank', 'cash'];
/** Money you could reach within days in an emergency: not retirement, property or markets. */
export const EMERGENCY_KINDS: readonly AccountKind[] = ['bank', 'cash', 'deposit'];

export const EXPENSE_CATEGORIES = [
  'groceries',
  'housing',
  'bills',
  'eating_out',
  'transport',
  'health',
  'kids',
  'shopping',
  'fun',
  'travel',
  'family',
  'insurance',
  'loans',
  'saving',
  'other',
] as const;
export const INCOME_CATEGORIES = ['salary', 'business', 'interest', 'gift', 'other_income'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export type IncomeCategory = (typeof INCOME_CATEGORIES)[number];
/** Money moved into savings and investments (a SIP): it leaves the bank account but isn't spending. */
export const SAVING_CATEGORY: ExpenseCategory = 'saving';

export const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- forecast

export interface ForecastBill {
  taskId: string;
  title: string;
  amount: number;
  /** Unpaid dates. One before today is overdue and counts as due today. */
  dates: string[];
}

export interface ForecastIncome {
  id: string;
  name: string;
  amount: number;
  dates: string[];
}

export interface ForecastInput {
  today: string;
  horizonDays: number;
  /** Money in spendable accounts now. */
  available: number;
  /** Warn below this, not only below zero. */
  cushion: number;
  bills: ForecastBill[];
  income: ForecastIncome[];
  /** Everyday spending (not bills, not saving) per day, from recent weeks. */
  everydayPerDay: number;
}

export interface ForecastEvent {
  date: string;
  /** When it was due; earlier than `date` for an overdue bill. */
  dueDate: string;
  kind: 'bill' | 'income';
  title: string;
  amount: number;
  taskId: string | null;
}

export interface Shortfall {
  /** The first day spendable money drops below the cushion. */
  date: string;
  /** How much more is needed to stay above the cushion until money comes in again. */
  amount: number;
  /** The bill that tips it over, if one does (it can also be everyday spending). */
  bill: { taskId: string; title: string; amount: number; dueDate: string } | null;
}

export interface Forecast {
  start: number;
  cushion: number;
  everydayPerDay: number;
  /** End-of-day balance for each day from today. */
  days: { date: string; balance: number }[];
  events: ForecastEvent[];
  lowest: { date: string; balance: number };
  shortfall: Shortfall | null;
  billsTotal: number;
  incomeTotal: number;
}

/**
 * Walk the coming days: start from the money in spendable accounts, take
 * off everyday spending, add income on its days and take bills off on
 * theirs. Income lands before bills on the same day (a salary on the 1st
 * pays the rent on the 1st). Finds the first day it dips below the cushion.
 */
export function forecast(input: ForecastInput): Forecast {
  const { today, horizonDays, cushion, everydayPerDay } = input;
  const end = addDays(today, horizonDays);

  const events: ForecastEvent[] = [];
  for (const bill of input.bills) {
    for (const due of bill.dates) {
      if (due > end) continue;
      events.push({ date: due < today ? today : due, dueDate: due, kind: 'bill', title: bill.title, amount: bill.amount, taskId: bill.taskId });
    }
  }
  for (const income of input.income) {
    for (const date of income.dates) {
      if (date < today || date > end) continue;
      events.push({ date, dueDate: date, kind: 'income', title: income.name, amount: income.amount, taskId: null });
    }
  }
  // By day; income first; overdue bills, then the biggest, first.
  events.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.kind === b.kind ? 0 : a.kind === 'income' ? -1 : 1) ||
      a.dueDate.localeCompare(b.dueDate) ||
      b.amount - a.amount,
  );

  let balance = input.available;
  let shortfall: Shortfall | null = null;
  let deepest = Infinity; // lowest balance while short
  let recovered = false;
  const days: Forecast['days'] = [];
  let lowest = { date: today, balance: balance };
  let next = 0;

  for (let i = 0; i <= horizonDays; i += 1) {
    const date = addDays(today, i);
    if (i > 0) balance -= everydayPerDay;
    // Income first (the sort puts it first on its day)...
    while (next < events.length && events[next]!.date === date && events[next]!.kind === 'income') {
      balance += events[next]!.amount;
      next += 1;
    }
    // ...so a dip here is everyday spending, not a bill...
    if (!shortfall && balance < cushion) shortfall = { date, amount: 0, bill: null };
    // ...then the day's bills, noting the one that tips it under.
    while (next < events.length && events[next]!.date === date) {
      const bill = events[next]!;
      balance -= bill.amount;
      if (!shortfall && balance < cushion) {
        shortfall = { date, amount: 0, bill: { taskId: bill.taskId as string, title: bill.title, amount: round2(bill.amount), dueDate: bill.dueDate } };
      }
      next += 1;
    }
    if (shortfall && !recovered) {
      if (balance < cushion) deepest = Math.min(deepest, balance);
      else recovered = true;
    }
    days.push({ date, balance: round2(balance) });
    if (balance < lowest.balance) lowest = { date, balance };
  }
  // Everyday spending is an estimate, so the shortfall is in whole units, rounded up.
  if (shortfall) shortfall.amount = Math.ceil(cushion - deepest - 1e-9);

  return {
    start: round2(input.available),
    cushion,
    everydayPerDay: round2(everydayPerDay),
    days,
    events: events.map((e) => ({ ...e, amount: round2(e.amount) })),
    lowest: { date: lowest.date, balance: round2(lowest.balance) },
    shortfall,
    billsTotal: round2(events.filter((e) => e.kind === 'bill').reduce((sum, e) => sum + e.amount, 0)),
    incomeTotal: round2(events.filter((e) => e.kind === 'income').reduce((sum, e) => sum + e.amount, 0)),
  };
}

/**
 * A bill's unpaid dates from today to `end`, plus the one still waiting from
 * before today (an unpaid electricity bill from the 10th). A daily or weekly
 * bill's missed past days aren't owed, so they don't count.
 */
export function unpaidBillDates(
  task: Schedule,
  timezone: string,
  today: string,
  end: string,
  paid: ReadonlySet<string>,
  createdOn: string,
  lastDone: string | null,
): string[] {
  if (task.scheduleType === 'weekly_quota') return [];
  const dates = new Set<string>();
  if (carriesOver(task)) {
    const open =
      task.scheduleType === 'after_done' ? latestOccurrence(task, timezone, today, lastDone) : openOccurrence(task, timezone, today, createdOn);
    if (open && !paid.has(open)) dates.add(open);
  }
  for (const date of scheduledBetween(task, today, end, lastDone)) {
    if (!paid.has(date)) dates.add(date);
  }
  return [...dates].sort();
}

/** Roughly what a bill costs a month, for "bills come to about X a month". One-offs don't count. */
export function monthlyEquivalent(s: Schedule, amount: number): number {
  const perMonth = 365.25 / 12;
  switch (s.scheduleType) {
    case 'daily':
      return amount * perMonth;
    case 'weekly':
      return (amount * (s.daysOfWeek?.length ?? 1) * perMonth) / 7;
    case 'weekly_quota':
      return (amount * (s.timesPerWeek ?? 1) * perMonth) / 7;
    case 'every_n_days':
    case 'after_done':
      return (amount * perMonth) / (s.intervalDays ?? 30);
    case 'monthly':
      return amount;
    case 'yearly':
      return amount / 12;
    default:
      return 0;
  }
}

/** Income rows use the task schedule engine; they have no time of day or grace. */
export function incomeSchedule(row: {
  scheduleType: 'weekly' | 'every_n_days' | 'monthly' | 'yearly' | 'once';
  daysOfWeek: number[] | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  intervalDays: number | null;
  startDate: string | null;
}): Schedule {
  return {
    scheduleType: row.scheduleType,
    daysOfWeek: row.daysOfWeek,
    dueTime: '00:00',
    timesPerWeek: null,
    graceMinutes: 0,
    startDate: row.startDate,
    intervalDays: row.intervalDays,
    dayOfMonth: row.dayOfMonth,
    monthOfYear: row.monthOfYear,
  };
}

// ---------------------------------------------------------------- portfolio

export interface Targets {
  cash: number | null;
  debt: number | null;
  equity: number | null;
  gold: number | null;
  other: number | null;
}

export interface Allocation {
  total: number;
  hasTarget: boolean;
  classes: { assetClass: AssetClass; value: number; share: number; target: number | null; drift: number | null }[];
}

/** Points away from the target before the mix counts as drifted. */
export const DRIFT_POINTS = 5;

/** The mix of what you have against the mix you chose. Shares and drift are in percentage points. */
export function allocation(accounts: { assetClass: AssetClass; value: number }[], targets: Targets): Allocation {
  const byClass = new Map<AssetClass, number>(ASSET_CLASSES.map((c) => [c, 0]));
  // Debts (a negative balance) don't make a share negative; they reduce the total.
  for (const a of accounts) byClass.set(a.assetClass, (byClass.get(a.assetClass) ?? 0) + Math.max(0, a.value));
  const total = [...byClass.values()].reduce((sum, v) => sum + v, 0);
  const hasTarget = ASSET_CLASSES.some((c) => targets[c] !== null);
  return {
    total: round2(total),
    hasTarget,
    classes: ASSET_CLASSES.map((assetClass) => {
      const value = byClass.get(assetClass) ?? 0;
      const share = total > 0 ? Math.round((value / total) * 1000) / 10 : 0;
      const target = hasTarget ? (targets[assetClass] ?? 0) : null;
      return { assetClass, value: round2(value), share, target, drift: target === null ? null : Math.round((share - target) * 10) / 10 };
    }),
  };
}

/** A target mix must add up to 100, or be left out entirely. */
export function validTargets(t: Targets): boolean {
  const values = ASSET_CLASSES.map((c) => t[c]);
  if (values.every((v) => v === null)) return true;
  return values.every((v) => v !== null && v >= 0 && v <= 100) && values.reduce((sum: number, v) => sum + (v ?? 0), 0) === 100;
}

/** How many months of spending the money you could reach quickly would cover. */
export function emergencyMonths(reachable: number, monthlySpend: number): number | null {
  if (monthlySpend <= 0) return null;
  return Math.round((Math.max(0, reachable) / monthlySpend) * 10) / 10;
}

// ---------------------------------------------------------------- goals

export interface GoalProgress {
  saved: number;
  remaining: number;
  /** 0 to 100. */
  percent: number;
  /** To reach the target by its date, from this month on; null without a date or once reached. */
  perMonth: number | null;
  monthsLeft: number | null;
}

export function goalProgress(target: number, saved: number, targetDate: string | null, today: string): GoalProgress {
  const remaining = Math.max(0, round2(target - saved));
  const percent = Math.min(100, Math.round((Math.max(0, saved) / target) * 100));
  if (!targetDate || remaining === 0) return { saved: round2(saved), remaining, percent, perMonth: null, monthsLeft: null };
  const [ty, tm] = targetDate.split('-').map(Number) as [number, number];
  const [y, m] = today.split('-').map(Number) as [number, number];
  // Counting this month: a goal due later this month still has one month to go.
  const monthsLeft = Math.max(1, (ty - y) * 12 + (tm - m) + 1);
  return { saved: round2(saved), remaining, percent, perMonth: round2(remaining / monthsLeft), monthsLeft };
}
