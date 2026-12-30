import { DateTime } from 'luxon';
import type { Sql } from '../db.js';
import {
  EMERGENCY_KINDS,
  SAVING_CATEGORY,
  forecast,
  incomeSchedule,
  round2,
  unpaidBillDates,
  type AccountKind,
  type AssetClass,
  type Forecast,
  type Targets,
} from './money.js';
import { addDays, scheduledBetween, todayIn, type Schedule } from './schedule.js';

// Loading the numbers the money rules work on. Shared by the API (the Money
// pages) and the scheduler (the daily forecast check), so both see the same
// forecast.

/** Either the pool or a transaction handle. */
type Db = Sql | Parameters<Parameters<Sql['begin']>[1]>[0];

/** How far ahead the forecast looks: past the next payday for monthly salaries. */
export const HORIZON_DAYS = 35;
/** The daily check runs at this local hour. */
const CHECK_HOUR = 8;

export interface MoneySettings {
  currency: string;
  cushion: number;
  emergencyMonths: number;
  mainAccountId: string | null;
  targets: Targets;
}

/**
 * The next daily check in the person's time zone, after `now`: between 08:00
 * and 08:59, at a minute fixed per person. Spreading them out keeps everyone
 * in one time zone from coming due in the same scheduler tick.
 */
export function nextMoneyCheck(timezone: string, now = new Date(), userId = ''): Date {
  const local = DateTime.fromJSDate(now, { zone: timezone });
  let at = local.set({ hour: CHECK_HOUR, minute: minuteFor(userId), second: 0, millisecond: 0 });
  if (at <= local) at = at.plus({ days: 1 });
  return at.toJSDate();
}

/** A stable minute from 0 to 59 for a person, from their id. */
function minuteFor(userId: string): number {
  let h = 0;
  for (let i = 0; i < userId.length; i += 1) h = (h * 31 + userId.charCodeAt(i)) >>> 0;
  return h % 60;
}

/** Money settings start the first time someone uses Money; the daily check starts with them. */
export async function ensureSettings(db: Db, userId: string, timezone: string): Promise<MoneySettings> {
  await db`
    insert into money_settings (user_id, next_check_at) values (${userId}, ${nextMoneyCheck(timezone, new Date(), userId)})
    on conflict (user_id) do nothing`;
  return getSettings(db, userId);
}

export async function getSettings(db: Db, userId: string): Promise<MoneySettings> {
  const [row] = await db<
    {
      currency: string;
      cushion: number;
      emergencyMonths: number;
      mainAccountId: string | null;
      targetCash: number | null;
      targetDebt: number | null;
      targetEquity: number | null;
      targetGold: number | null;
      targetOther: number | null;
    }[]
  >`select currency, cushion, emergency_months, main_account_id, target_cash, target_debt, target_equity, target_gold, target_other
    from money_settings where user_id = ${userId}`;
  if (!row) return { currency: 'INR', cushion: 0, emergencyMonths: 6, mainAccountId: null, targets: { cash: null, debt: null, equity: null, gold: null, other: null } };
  return {
    currency: row.currency,
    cushion: row.cushion,
    emergencyMonths: row.emergencyMonths,
    mainAccountId: row.mainAccountId,
    targets: { cash: row.targetCash, debt: row.targetDebt, equity: row.targetEquity, gold: row.targetGold, other: row.targetOther },
  };
}

export interface AccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  assetClass: AssetClass;
  spendable: boolean;
  archived: boolean;
  /** The last value typed in, and when. */
  recordedBalance: number | null;
  recordedOn: string | null;
  /** That value plus what was logged against the account since. */
  value: number;
}

/**
 * Accounts with their current value: the latest balance the person typed,
 * plus income and minus spending logged against the account after that.
 */
export async function loadAccounts(db: Db, userId: string, includeArchived = false): Promise<AccountRow[]> {
  return db<AccountRow[]>`
    select a.id, a.name, a.kind, a.asset_class, a.spendable, a.archived,
           b.balance as recorded_balance, b.recorded_on,
           coalesce(b.balance, 0) + coalesce((
             select sum(case when e.kind = 'income' then e.amount else -e.amount end)
             from money_entries e
             where e.account_id = a.id and (b.recorded_at is null or e.created_at > b.recorded_at)
           ), 0) as value
    from money_accounts a
    left join lateral (
      select balance, recorded_on, recorded_at from money_balances
      where account_id = a.id order by recorded_on desc, recorded_at desc limit 1
    ) b on true
    where a.user_id = ${userId} ${includeArchived ? db`` : db`and not a.archived`}
    order by a.archived, a.created_at`;
}

export interface BillRow extends Schedule {
  id: string;
  title: string;
  emoji: string | null;
  amount: number;
  moneyCategory: string | null;
  groupId: string;
  groupName: string;
  groupKind: 'personal' | 'shared';
  timezone: string;
  assigneeName: string | null;
  assigneeUserId: string | null;
  createdOn: string;
  lastDone: string | null;
  /** Unpaid dates from the waiting one to the forecast's end. */
  unpaid: string[];
  /** Paid dates in the same window, for the bills list. */
  paid: string[];
}

/**
 * Bills that come out of this person's money: tasks with an amount that are
 * theirs, unassigned, or a managed member's (a child's school fees). One
 * assigned to someone else with an account (Papa's phone bill) is theirs.
 */
export async function loadBills(db: Db, userId: string, today: string, end: string): Promise<BillRow[]> {
  const rows = await db<Omit<BillRow, 'unpaid' | 'paid' | 'createdOn'>[] & { createdAt: Date }[]>`
    select t.id, t.title, t.emoji, t.amount, t.money_category, t.schedule_type, t.days_of_week, t.due_time,
           t.times_per_week, t.grace_minutes, t.start_date, t.interval_days, t.day_of_month, t.month_of_year,
           t.created_at, t.group_id, g.name as group_name, g.kind as group_kind, g.timezone,
           m.name as assignee_name, m.user_id as assignee_user_id,
           (select max(occurrence_date) from task_completions c where c.task_id = t.id) as last_done
    from tasks t
    join groups g on g.id = t.group_id
    join members me on me.group_id = t.group_id and me.user_id = ${userId}
    left join members m on m.id = t.assignee_member_id
    where t.active and t.amount is not null
      and (t.assignee_member_id is null or m.user_id = ${userId} or (m.user_id is null and me.role in ('owner', 'admin')))
    order by t.title`;
  if (rows.length === 0) return [];

  // A bill can wait for months (a yearly one), so look back far enough to see whether it was paid.
  const completions = await db<{ taskId: string; occurrenceDate: string }[]>`
    select task_id, occurrence_date from task_completions
    where task_id = any(${rows.map((r) => r.id)}::uuid[]) and occurrence_date between ${addDays(today, -400)} and ${end}`;
  const paidBy = new Map<string, Set<string>>();
  for (const c of completions) {
    if (!paidBy.has(c.taskId)) paidBy.set(c.taskId, new Set());
    paidBy.get(c.taskId)!.add(c.occurrenceDate);
  }

  return rows.map((row) => {
    const { createdAt, ...bill } = row as typeof row & { createdAt: Date };
    const createdOn = DateTime.fromJSDate(createdAt, { zone: bill.timezone }).toISODate() as string;
    const paid = paidBy.get(bill.id) ?? new Set<string>();
    return {
      ...bill,
      createdOn,
      unpaid: unpaidBillDates(bill, bill.timezone, today, end, paid, createdOn, bill.lastDone),
      paid: [...paid].filter((d) => d >= addDays(today, -31)).sort(),
    };
  });
}

export interface IncomeRow {
  id: string;
  name: string;
  amount: number;
  scheduleType: 'weekly' | 'every_n_days' | 'monthly' | 'yearly' | 'once';
  daysOfWeek: number[] | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  intervalDays: number | null;
  startDate: string | null;
  accountId: string | null;
}

export async function loadIncome(db: Db, userId: string): Promise<IncomeRow[]> {
  return db<IncomeRow[]>`
    select id, name, amount, schedule_type, days_of_week, day_of_month, month_of_year, interval_days, start_date, account_id
    from money_income where user_id = ${userId} order by created_at`;
}

/**
 * Everyday spending per day over the last 30 days: what's logged by hand,
 * not bills (they're in the forecast already) and not saving. A newer user's
 * average is over the days since they started, at least a week.
 */
export async function everydayPerDay(db: Db, userId: string, today: string): Promise<number> {
  const [row] = await db<{ total: number | null; first: string | null }[]>`
    select sum(amount) as total, min(spent_on) as first from money_entries
    where user_id = ${userId} and kind = 'expense' and task_id is null and category <> ${SAVING_CATEGORY}
      and spent_on > ${addDays(today, -30)} and spent_on <= ${today}`;
  if (!row?.total || !row.first) return 0;
  const days = Math.min(30, Math.max(7, Math.round((Date.parse(today) - Date.parse(row.first)) / 86_400_000) + 1));
  return round2(row.total / days);
}

/** Average monthly spending (bills included, saving not) over the last three full months that have any. */
export async function monthlySpend(db: Db, userId: string, today: string): Promise<number> {
  const thisMonth = `${today.slice(0, 7)}-01`;
  const rows = await db<{ total: number }[]>`
    select sum(amount) as total from money_entries
    where user_id = ${userId} and kind = 'expense' and category <> ${SAVING_CATEGORY}
      and spent_on >= (${thisMonth}::date - interval '3 months') and spent_on < ${thisMonth}::date
    group by date_trunc('month', spent_on)`;
  if (rows.length === 0) return 0;
  return round2(rows.reduce((sum, r) => sum + r.total, 0) / rows.length);
}

export interface MoneyPicture {
  today: string;
  settings: MoneySettings;
  accounts: AccountRow[];
  bills: BillRow[];
  income: IncomeRow[];
  forecast: Forecast;
}

/** Everything the forecast needs, loaded and run. */
export async function moneyForecast(db: Db, user: { id: string; timezone: string }, settings: MoneySettings): Promise<MoneyPicture> {
  const today = todayIn(user.timezone);
  const end = addDays(today, HORIZON_DAYS);
  const [accounts, bills, income, perDay] = await Promise.all([
    loadAccounts(db, user.id),
    loadBills(db, user.id, today, end),
    loadIncome(db, user.id),
    everydayPerDay(db, user.id, today),
  ]);
  const available = accounts.filter((a) => a.spendable).reduce((sum, a) => sum + a.value, 0);
  const result = forecast({
    today,
    horizonDays: HORIZON_DAYS,
    available,
    cushion: settings.cushion,
    everydayPerDay: perDay,
    bills: bills.map((b) => ({ taskId: b.id, title: b.title, amount: b.amount, dates: b.unpaid })),
    income: income.map((i) => ({ id: i.id, name: i.name, amount: i.amount, dates: scheduledBetween(incomeSchedule(i), today, end) })),
  });
  return { today, settings, accounts, bills, income, forecast: result };
}

/** Money you could reach within days: bank, cash and deposits. */
export function reachable(accounts: AccountRow[]): number {
  return round2(accounts.filter((a) => EMERGENCY_KINDS.includes(a.kind)).reduce((sum, a) => sum + a.value, 0));
}

/**
 * Ticking off a bill records what was paid, against the person's main
 * account, as spending on the day it was paid. Unticking removes it.
 */
export async function recordBillPayment(
  db: Db,
  userId: string,
  task: { id: string; title: string; amount: number; moneyCategory: string | null },
  occurrence: string,
  paidOn: string,
): Promise<{ id: string; amount: number } | null> {
  const [settings] = await db<{ mainAccountId: string | null }[]>`select main_account_id from money_settings where user_id = ${userId}`;
  const [entry] = await db<{ id: string; amount: number }[]>`
    insert into money_entries (user_id, kind, amount, category, note, spent_on, account_id, task_id, occurrence_date)
    values (${userId}, 'expense', ${task.amount}, ${task.moneyCategory ?? 'bills'}, ${task.title}, ${paidOn},
            ${settings?.mainAccountId ?? null}, ${task.id}, ${occurrence})
    on conflict (task_id, occurrence_date) where task_id is not null do nothing
    returning id, amount`;
  return entry ?? null;
}

export async function removeBillPayment(db: Db, taskId: string, occurrence: string): Promise<void> {
  await db`delete from money_entries where task_id = ${taskId} and occurrence_date = ${occurrence}`;
}

/** "₹28,000", "$1,250.50": for notification text, which isn't translated yet. */
export function formatMoney(amount: number, currency: string): string {
  const locale = currency === 'INR' ? 'en-IN' : 'en';
  return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount);
}

/**
 * A spending category over its monthly budget gets one notification a
 * month. The dedupe index makes a second one a no-op. Returns the new
 * notification's id, to queue it.
 */
export async function checkBudget(db: Db, userId: string, category: string, month: string): Promise<string | null> {
  const [row] = await db<{ limit: number; spent: number; currency: string | null }[]>`
    select b.monthly_limit as limit, s.currency,
           coalesce((select sum(amount) from money_entries
                     where user_id = ${userId} and kind = 'expense' and category = ${category}
                       and spent_on >= ${`${month}-01`}::date and spent_on < (${`${month}-01`}::date + interval '1 month')), 0) as spent
    from money_budgets b left join money_settings s on s.user_id = b.user_id
    where b.user_id = ${userId} and b.category = ${category}`;
  if (!row || row.spent <= row.limit) return null;
  const currency = row.currency ?? 'INR';
  const label = category.replace('_', ' ');
  const [n] = await db<{ id: string }[]>`
    insert into notifications (user_id, kind, occurrence_key, title, body, url)
    values (${userId}, 'budget_over', ${`budget:${category}:${month}`}, ${`Over your ${label} budget`},
            ${`${formatMoney(row.spent, currency)} spent on ${label} this month, against ${formatMoney(row.limit, currency)}.`}, '/money/spending')
    on conflict do nothing
    returning id`;
  return n?.id ?? null;
}

/** For the year's net worth trend: what each month ended at, from the typed balances. */
export async function netWorthTrend(db: Db, userId: string, today: string): Promise<{ month: string; value: number }[]> {
  const rows = await db<{ month: string; value: number }[]>`
    select to_char(m, 'YYYY-MM') as month, coalesce(sum(b.balance), 0) as value
    from generate_series(date_trunc('month', ${today}::date) - interval '11 months', date_trunc('month', ${today}::date), interval '1 month') m
    cross join money_accounts a
    left join lateral (
      select balance from money_balances
      where account_id = a.id and recorded_on < (m + interval '1 month')::date
      order by recorded_on desc limit 1
    ) b on true
    where a.user_id = ${userId} and not a.archived
    group by m order by m`;
  return rows;
}
