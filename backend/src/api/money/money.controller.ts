import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Sql } from '../../db.js';
import { publishToUsers } from '../../events.js';
import {
  ACCOUNT_KINDS,
  ASSET_CLASSES,
  DEFAULT_CLASS,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  SAVING_CATEGORY,
  SPENDABLE_KINDS,
  allocation,
  emergencyMonths,
  goalProgress,
  incomeSchedule,
  monthlyEquivalent,
  round2,
  validTargets,
} from '../../domain/money.js';
import {
  HORIZON_DAYS,
  checkBudget,
  ensureSettings,
  everydayPerDay,
  loadAccounts,
  loadBills,
  loadIncome,
  moneyForecast,
  monthlySpend,
  netWorthTrend,
  reachable,
  type AccountRow,
} from '../../domain/money-data.js';
import { addDays, scheduledBetween, todayIn } from '../../domain/schedule.js';
import { QueueService, SQL } from '../../infra.module.js';
import { CurrentUser } from '../common/auth.js';
import { badRequest, notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { realDate, uuid } from '../common/validation.js';

// Everything here belongs to one person: every query is scoped to the
// signed-in user's id, so there's nothing to share by accident. Bills are
// tasks with an amount and are shared the way tasks are.

const LIMIT = 10_000_000_000;
const amount = z.number().positive().max(LIMIT).transform(round2);
/** Balances can be negative: an overdrawn account, a credit card. */
const balance = z.number().min(-LIMIT).max(LIMIT).transform(round2);
const currencies = new Set(Intl.supportedValuesOf('currency'));
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

const accountBody = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(ACCOUNT_KINDS),
  assetClass: z.enum(ASSET_CLASSES).optional(),
  spendable: z.boolean().optional(),
  balance: balance.optional(),
});
const accountPatch = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  kind: z.enum(ACCOUNT_KINDS).optional(),
  assetClass: z.enum(ASSET_CLASSES).optional(),
  spendable: z.boolean().optional(),
  archived: z.boolean().optional(),
});
const balanceBody = z.object({ balance, date: realDate.optional() });

const entryFields = z.object({
  kind: z.enum(['expense', 'income']),
  amount,
  category: z.enum([...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES]),
  note: z.string().trim().max(200).nullish(),
  date: realDate.optional(),
  accountId: uuid.nullish(),
});
const matchingCategory = (e: { kind?: string; category?: string }) =>
  !e.kind || !e.category || (e.kind === 'expense' ? (EXPENSE_CATEGORIES as readonly string[]) : (INCOME_CATEGORIES as readonly string[])).includes(e.category);
const entryBody = entryFields.refine(matchingCategory, 'That category is for the other kind of entry');
const entryPatch = entryFields.partial().refine(matchingCategory, 'That category is for the other kind of entry');

const budgetBody = z.object({ monthlyLimit: amount.nullable() });

const percent = z.number().int().min(0).max(100).nullable();
const settingsBody = z.object({
  currency: z
    .string()
    .length(3)
    .transform((c) => c.toUpperCase())
    .refine((c) => currencies.has(c), 'Unknown currency')
    .optional(),
  cushion: z.number().min(0).max(LIMIT).transform(round2).optional(),
  emergencyMonths: z.number().int().min(0).max(36).optional(),
  mainAccountId: uuid.nullable().optional(),
  targets: z.object({ cash: percent, debt: percent, equity: percent, gold: percent, other: percent }).optional(),
});

const incomeBody = z.object({
  name: z.string().trim().min(1).max(60),
  amount,
  scheduleType: z.enum(['weekly', 'every_n_days', 'monthly', 'yearly', 'once']),
  daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1).max(7).nullish(),
  dayOfMonth: z.number().int().min(1).max(31).nullish(),
  monthOfYear: z.number().int().min(1).max(12).nullish(),
  intervalDays: z.number().int().min(1).max(365).nullish(),
  startDate: realDate.nullish(),
  accountId: uuid.nullish(),
});
type IncomeBody = z.infer<typeof incomeBody>;

const goalBody = z.object({
  name: z.string().trim().min(1).max(60),
  emoji: z.string().trim().max(16).nullish(),
  targetAmount: amount,
  targetDate: realDate.nullish(),
  accountId: uuid.nullish(),
  savedAmount: z.number().min(0).max(LIMIT).transform(round2).optional(),
});

const monthQuery = z.object({ month: month.optional() });

/** Keep the fields an income schedule uses, require them, clear the rest. */
function normalizeIncome(body: IncomeBody, today: string) {
  const base = { daysOfWeek: null as number[] | null, dayOfMonth: null as number | null, monthOfYear: null as number | null, intervalDays: null as number | null, startDate: null as string | null };
  switch (body.scheduleType) {
    case 'weekly':
      if (!body.daysOfWeek?.length) throw badRequest('Pick the days it comes in');
      return { ...base, daysOfWeek: [...new Set(body.daysOfWeek)].sort() };
    case 'monthly':
      if (!body.dayOfMonth) throw badRequest('Pick the day of the month it comes in');
      return { ...base, dayOfMonth: body.dayOfMonth };
    case 'yearly':
      if (!body.dayOfMonth || !body.monthOfYear) throw badRequest('Pick the date it comes in');
      return { ...base, dayOfMonth: body.dayOfMonth, monthOfYear: body.monthOfYear };
    case 'every_n_days':
      if (!body.intervalDays || body.intervalDays < 2) throw badRequest('Every 2 days or more');
      return { ...base, intervalDays: body.intervalDays, startDate: body.startDate ?? today };
    case 'once':
      if (!body.startDate) throw badRequest('Pick the date it comes in');
      return { ...base, startDate: body.startDate };
  }
}

@Controller('api/money')
export class MoneyController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly queue: QueueService,
  ) {}

  /** The person's other devices refresh. Money is private, so only they hear about it. */
  private changed(userId: string) {
    publishToUsers([userId], { type: 'money.changed' });
  }

  private async requireAccount(userId: string, accountId: string | null | undefined) {
    if (!accountId) return;
    const [row] = await this.sql`select 1 from money_accounts where id = ${accountId} and user_id = ${userId}`;
    if (!row) throw notFound('Account not found');
  }

  private async budgetCheck(userId: string, kind: string, category: string, date: string) {
    if (kind !== 'expense') return;
    const id = await checkBudget(this.sql, userId, category, date.slice(0, 7));
    // If queueing fails, the scheduler's sweep picks the row up.
    if (id) await this.queue.enqueueNotification(id).catch(() => undefined);
  }

  // ------------------------------------------------------------ overview

  @Get()
  async overview(@CurrentUser() user: SessionUser) {
    const settings = await ensureSettings(this.sql, user.id, user.timezone);
    const { today, accounts, bills, income, forecast } = await moneyForecast(this.sql, user, settings);
    const thisMonth = today.slice(0, 7);
    const [totals, budgets, goals, trend, spendPerMonth] = await Promise.all([
      this.sql<{ kind: string; category: string; total: number }[]>`
        select kind, category, sum(amount) as total from money_entries
        where user_id = ${user.id} and spent_on >= ${`${thisMonth}-01`}::date and spent_on < (${`${thisMonth}-01`}::date + interval '1 month')
        group by kind, category`,
      this.sql<{ category: string; monthlyLimit: number }[]>`select category, monthly_limit from money_budgets where user_id = ${user.id}`,
      this.sql<{ id: string; name: string; emoji: string | null; targetAmount: number; targetDate: string | null; accountId: string | null; savedAmount: number }[]>`
        select id, name, emoji, target_amount, target_date, account_id, saved_amount from money_goals where user_id = ${user.id} order by created_at`,
      netWorthTrend(this.sql, user.id, today),
      monthlySpend(this.sql, user.id, today),
    ]);

    const netWorth = round2(accounts.reduce((sum, a) => sum + a.value, 0));
    // The trend comes from typed balances; this month's point is the live value.
    if (trend.length) trend[trend.length - 1]!.value = netWorth;
    const expenses = totals.filter((t) => t.kind === 'expense');
    const limits = new Map(budgets.map((b) => [b.category, b.monthlyLimit]));
    const categories = new Set([...expenses.map((e) => e.category), ...limits.keys()]);
    categories.delete(SAVING_CATEGORY);
    const billsByTask = new Map(bills.map((b) => [b.id, b]));
    // Without three months of history, estimate a month from the bills and recent everyday spending.
    const spend =
      spendPerMonth || round2(bills.reduce((sum, b) => sum + monthlyEquivalent(b, b.amount), 0) + forecast.everydayPerDay * (365.25 / 12));
    const values = new Map(accounts.map((a) => [a.id, a.value]));

    return {
      currency: settings.currency,
      today,
      horizonDays: HORIZON_DAYS,
      accounts: accounts.map((a) => ({ id: a.id, name: a.name, spendable: a.spendable })),
      mainAccountId: settings.mainAccountId,
      available: {
        total: forecast.start,
        accounts: accounts.filter((a) => a.spendable).map((a) => ({ id: a.id, name: a.name, value: a.value })),
      },
      forecast: {
        ...forecast,
        events: forecast.events.map((e) => ({ ...e, emoji: e.taskId ? (billsByTask.get(e.taskId)?.emoji ?? null) : null })),
      },
      month: {
        month: thisMonth,
        spent: round2(expenses.filter((e) => e.category !== SAVING_CATEGORY).reduce((sum, e) => sum + e.total, 0)),
        saved: round2(expenses.find((e) => e.category === SAVING_CATEGORY)?.total ?? 0),
        received: round2(totals.filter((t) => t.kind === 'income').reduce((sum, t) => sum + t.total, 0)),
        categories: [...categories]
          .map((category) => ({ category, spent: expenses.find((e) => e.category === category)?.total ?? 0, budget: limits.get(category) ?? null }))
          .sort((a, b) => b.spent - a.spent),
      },
      portfolio: {
        netWorth,
        allocation: allocation(accounts, settings.targets),
        emergency: { reachable: reachable(accounts), monthlySpend: spend, months: emergencyMonths(reachable(accounts), spend), target: settings.emergencyMonths },
      },
      goals: goals.map((g) => {
        const saved = g.accountId ? (values.get(g.accountId) ?? 0) : g.savedAmount;
        return { ...g, accountName: accounts.find((a) => a.id === g.accountId)?.name ?? null, ...goalProgress(g.targetAmount, saved, g.targetDate, today) };
      }),
      trend,
      setup: {
        accounts: accounts.length,
        spendable: accounts.filter((a) => a.spendable).length,
        income: income.length,
        bills: bills.length,
        /** Days since any balance was typed in; null with no accounts. */
        staleDays: staleDays(accounts, today),
      },
    };
  }

  // ------------------------------------------------------------ settings

  @Patch('settings')
  async updateSettings(@CurrentUser() user: SessionUser, @Body({ schema: settingsBody }) body: z.infer<typeof settingsBody>) {
    await ensureSettings(this.sql, user.id, user.timezone);
    if (body.targets && !validTargets(body.targets)) throw badRequest('The target mix must add up to 100%, or be left empty');
    if (body.mainAccountId) await this.requireAccount(user.id, body.mainAccountId);
    const t = body.targets;
    await this.sql`
      update money_settings set
        currency = coalesce(${body.currency ?? null}, currency),
        cushion = coalesce(${body.cushion ?? null}::numeric, cushion),
        emergency_months = coalesce(${body.emergencyMonths ?? null}::smallint, emergency_months),
        main_account_id = ${body.mainAccountId === undefined ? this.sql`main_account_id` : body.mainAccountId},
        ${t ? this.sql`target_cash = ${t.cash}, target_debt = ${t.debt}, target_equity = ${t.equity}, target_gold = ${t.gold}, target_other = ${t.other},` : this.sql``}
        user_id = user_id
      where user_id = ${user.id}`;
    this.changed(user.id);
    return { settings: await ensureSettings(this.sql, user.id, user.timezone) };
  }

  // ------------------------------------------------------------ accounts

  @Get('accounts')
  async accounts(@CurrentUser() user: SessionUser) {
    const settings = await ensureSettings(this.sql, user.id, user.timezone);
    const today = todayIn(user.timezone);
    const all = await loadAccounts(this.sql, user.id, true);
    const open = all.filter((a) => !a.archived);
    return {
      currency: settings.currency,
      today,
      settings,
      accounts: all.map((a) => ({ ...a, staleDays: a.recordedOn ? daysBetween(a.recordedOn, today) : null })),
      netWorth: round2(open.reduce((sum, a) => sum + a.value, 0)),
      allocation: allocation(open, settings.targets),
    };
  }

  @Post('accounts')
  async createAccount(@CurrentUser() user: SessionUser, @Body({ schema: accountBody }) body: z.infer<typeof accountBody>) {
    await ensureSettings(this.sql, user.id, user.timezone);
    const account = await this.sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`
        insert into money_accounts (user_id, name, kind, asset_class, spendable)
        values (${user.id}, ${body.name}, ${body.kind}, ${body.assetClass ?? DEFAULT_CLASS[body.kind]},
                ${body.spendable ?? SPENDABLE_KINDS.includes(body.kind)})
        returning id`;
      if (body.balance !== undefined) {
        await tx`insert into money_balances (account_id, recorded_on, balance) values (${row!.id}, ${todayIn(user.timezone)}, ${body.balance})`;
      }
      // The first spendable account is where bills are paid from, until the person picks another.
      await tx`
        update money_settings set main_account_id = ${row!.id}
        where user_id = ${user.id} and main_account_id is null and ${body.spendable ?? SPENDABLE_KINDS.includes(body.kind)}`;
      return row!;
    });
    this.changed(user.id);
    return { account };
  }

  @Patch('accounts/:id')
  async updateAccount(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: accountPatch }) body: z.infer<typeof accountPatch>) {
    const columns = (Object.keys(body) as (keyof typeof body)[]).filter((k) => body[k] !== undefined);
    if (columns.length === 0) return { ok: true };
    const [row] = await this.sql`update money_accounts set ${this.sql(body, columns)} where id = ${id} and user_id = ${user.id} returning id`;
    if (!row) throw notFound('Account not found');
    this.changed(user.id);
    return { ok: true };
  }

  /** "My savings account says ₹1,24,000 today." Replaces that day's value if typed twice. */
  @Post('accounts/:id/balance')
  async recordBalance(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: balanceBody }) body: z.infer<typeof balanceBody>) {
    await this.requireAccount(user.id, id);
    const today = todayIn(user.timezone);
    const date = body.date ?? today;
    if (date > today) throw badRequest("A balance can't be from the future");
    await this.sql`
      insert into money_balances (account_id, recorded_on, balance) values (${id}, ${date}, ${body.balance})
      on conflict (account_id, recorded_on) do update set balance = excluded.balance, recorded_at = now()`;
    this.changed(user.id);
    return { ok: true };
  }

  @Get('accounts/:id/history')
  async balanceHistory(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    await this.requireAccount(user.id, id);
    const balances = await this.sql`
      select recorded_on, balance from money_balances where account_id = ${id} order by recorded_on desc limit 60`;
    return { balances };
  }

  // ------------------------------------------------------------ spending and income

  @Get('entries')
  async entries(@CurrentUser() user: SessionUser, @Query({ schema: monthQuery }) query: z.infer<typeof monthQuery>) {
    const settings = await ensureSettings(this.sql, user.id, user.timezone);
    const today = todayIn(user.timezone);
    const m = query.month ?? today.slice(0, 7);
    const start = `${m}-01`;
    const [entries, budgets, accounts] = await Promise.all([
      this.sql`
        select e.id, e.kind, e.amount, e.category, e.note, e.spent_on, e.account_id, a.name as account_name,
               e.task_id, e.occurrence_date, e.created_at
        from money_entries e left join money_accounts a on a.id = e.account_id
        where e.user_id = ${user.id} and e.spent_on >= ${start}::date and e.spent_on < (${start}::date + interval '1 month')
        order by e.spent_on desc, e.created_at desc`,
      this.sql`select category, monthly_limit from money_budgets where user_id = ${user.id} order by category`,
      this.sql`select id, name, spendable from money_accounts where user_id = ${user.id} and not archived order by created_at`,
    ]);
    return { currency: settings.currency, today, month: m, mainAccountId: settings.mainAccountId, entries, budgets, accounts };
  }

  @Post('entries')
  async createEntry(@CurrentUser() user: SessionUser, @Body({ schema: entryBody }) body: z.infer<typeof entryBody>) {
    await ensureSettings(this.sql, user.id, user.timezone);
    await this.requireAccount(user.id, body.accountId);
    const date = body.date ?? todayIn(user.timezone);
    const [entry] = await this.sql`
      insert into money_entries (user_id, kind, amount, category, note, spent_on, account_id)
      values (${user.id}, ${body.kind}, ${body.amount}, ${body.category}, ${body.note ?? null}, ${date}, ${body.accountId ?? null})
      returning id, kind, amount, category, note, spent_on, account_id`;
    await this.budgetCheck(user.id, body.kind, body.category, date);
    this.changed(user.id);
    return { entry };
  }

  @Patch('entries/:id')
  async updateEntry(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: entryPatch }) body: z.infer<typeof entryPatch>) {
    const [current] = await this.sql<{ kind: string; category: string }[]>`
      select kind, category from money_entries where id = ${id} and user_id = ${user.id}`;
    if (!current) throw notFound('Entry not found');
    if (!matchingCategory({ kind: body.kind ?? current.kind, category: body.category ?? current.category })) {
      throw badRequest('That category is for the other kind of entry');
    }
    await this.requireAccount(user.id, body.accountId);
    const changes = {
      kind: body.kind,
      amount: body.amount,
      category: body.category,
      note: body.note,
      spentOn: body.date,
      accountId: body.accountId,
    };
    const columns = (Object.keys(changes) as (keyof typeof changes)[]).filter((k) => changes[k] !== undefined);
    const [entry] = columns.length
      ? await this.sql<{ kind: string; category: string; spentOn: string }[]>`
          update money_entries set ${this.sql(changes, columns)} where id = ${id} and user_id = ${user.id}
          returning id, kind, amount, category, note, spent_on, account_id`
      : [];
    if (entry) await this.budgetCheck(user.id, entry.kind, entry.category, entry.spentOn);
    this.changed(user.id);
    return { entry };
  }

  @Delete('entries/:id')
  @HttpCode(204)
  async deleteEntry(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    // A bill's payment is removed by unticking the bill; deleting it here would leave the bill looking paid.
    const [row] = await this.sql<{ taskId: string | null }[]>`select task_id from money_entries where id = ${id} and user_id = ${user.id}`;
    if (!row) throw notFound('Entry not found');
    if (row.taskId) throw badRequest('This was recorded by paying a bill. Untick the bill on Today to remove it.');
    await this.sql`delete from money_entries where id = ${id} and user_id = ${user.id}`;
    this.changed(user.id);
  }

  /** Set or clear a category's monthly budget. */
  @Put('budgets/:category')
  async setBudget(
    @CurrentUser() user: SessionUser,
    @Param('category', { schema: z.enum(EXPENSE_CATEGORIES) }) category: string,
    @Body({ schema: budgetBody }) body: z.infer<typeof budgetBody>,
  ) {
    if (body.monthlyLimit === null) {
      await this.sql`delete from money_budgets where user_id = ${user.id} and category = ${category}`;
    } else {
      await this.sql`
        insert into money_budgets (user_id, category, monthly_limit) values (${user.id}, ${category}, ${body.monthlyLimit})
        on conflict (user_id, category) do update set monthly_limit = excluded.monthly_limit`;
      await this.budgetCheck(user.id, 'expense', category, todayIn(user.timezone));
    }
    this.changed(user.id);
    return { ok: true };
  }

  // ------------------------------------------------------------ bills and income

  /** Bills (tasks with an amount) and income, with what's next and what they come to a month. */
  @Get('bills')
  async bills(@CurrentUser() user: SessionUser) {
    const settings = await ensureSettings(this.sql, user.id, user.timezone);
    const today = todayIn(user.timezone);
    // Look a year ahead, so a yearly bill has a next date.
    const end = addDays(today, 366);
    const [bills, income, perDay] = await Promise.all([
      loadBills(this.sql, user.id, today, end),
      loadIncome(this.sql, user.id),
      everydayPerDay(this.sql, user.id, today),
    ]);
    return {
      currency: settings.currency,
      today,
      everydayPerDay: perDay,
      bills: bills.map((b) => ({
        id: b.id,
        title: b.title,
        emoji: b.emoji,
        amount: b.amount,
        moneyCategory: b.moneyCategory,
        scheduleType: b.scheduleType,
        daysOfWeek: b.daysOfWeek,
        dayOfMonth: b.dayOfMonth ?? null,
        monthOfYear: b.monthOfYear ?? null,
        intervalDays: b.intervalDays ?? null,
        startDate: b.startDate ?? null,
        dueTime: b.dueTime,
        groupName: b.groupName,
        groupKind: b.groupKind,
        assigneeName: b.assigneeUserId === user.id ? null : b.assigneeName,
        next: b.unpaid[0] ?? null,
        lastPaid: b.lastDone,
        perMonth: round2(monthlyEquivalent(b, b.amount)),
      })),
      income: income.map((i) => ({ ...i, next: scheduledBetween(incomeSchedule(i), today, end)[0] ?? null, perMonth: round2(monthlyEquivalent(incomeSchedule(i), i.amount)) })),
    };
  }

  @Post('income')
  async createIncome(@CurrentUser() user: SessionUser, @Body({ schema: incomeBody }) body: IncomeBody) {
    await ensureSettings(this.sql, user.id, user.timezone);
    await this.requireAccount(user.id, body.accountId);
    const s = normalizeIncome(body, todayIn(user.timezone));
    const [income] = await this.sql`
      insert into money_income (user_id, name, amount, schedule_type, days_of_week, day_of_month, month_of_year, interval_days, start_date, account_id)
      values (${user.id}, ${body.name}, ${body.amount}, ${body.scheduleType}, ${s.daysOfWeek}::smallint[], ${s.dayOfMonth}, ${s.monthOfYear},
              ${s.intervalDays}, ${s.startDate}, ${body.accountId ?? null})
      returning id`;
    this.changed(user.id);
    return { income };
  }

  @Patch('income/:id')
  async updateIncome(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: incomeBody }) body: IncomeBody) {
    await this.requireAccount(user.id, body.accountId);
    const s = normalizeIncome(body, todayIn(user.timezone));
    const [row] = await this.sql`
      update money_income set name = ${body.name}, amount = ${body.amount}, schedule_type = ${body.scheduleType},
        days_of_week = ${s.daysOfWeek}::smallint[], day_of_month = ${s.dayOfMonth}, month_of_year = ${s.monthOfYear},
        interval_days = ${s.intervalDays}, start_date = ${s.startDate}, account_id = ${body.accountId ?? null}
      where id = ${id} and user_id = ${user.id} returning id`;
    if (!row) throw notFound('Income not found');
    this.changed(user.id);
    return { ok: true };
  }

  @Delete('income/:id')
  @HttpCode(204)
  async deleteIncome(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const [row] = await this.sql`delete from money_income where id = ${id} and user_id = ${user.id} returning id`;
    if (!row) throw notFound('Income not found');
    this.changed(user.id);
  }

  // ------------------------------------------------------------ goals

  @Post('goals')
  async createGoal(@CurrentUser() user: SessionUser, @Body({ schema: goalBody }) body: z.infer<typeof goalBody>) {
    await ensureSettings(this.sql, user.id, user.timezone);
    await this.requireAccount(user.id, body.accountId);
    const [goal] = await this.sql`
      insert into money_goals (user_id, name, emoji, target_amount, target_date, account_id, saved_amount)
      values (${user.id}, ${body.name}, ${body.emoji ?? null}, ${body.targetAmount}, ${body.targetDate ?? null},
              ${body.accountId ?? null}, ${body.savedAmount ?? 0})
      returning id`;
    this.changed(user.id);
    return { goal };
  }

  @Patch('goals/:id')
  async updateGoal(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: goalBody }) body: z.infer<typeof goalBody>) {
    await this.requireAccount(user.id, body.accountId);
    const [row] = await this.sql`
      update money_goals set name = ${body.name}, emoji = ${body.emoji ?? null}, target_amount = ${body.targetAmount},
        target_date = ${body.targetDate ?? null}, account_id = ${body.accountId ?? null},
        saved_amount = coalesce(${body.savedAmount ?? null}::numeric, saved_amount)
      where id = ${id} and user_id = ${user.id} returning id`;
    if (!row) throw notFound('Goal not found');
    this.changed(user.id);
    return { ok: true };
  }

  @Delete('goals/:id')
  @HttpCode(204)
  async deleteGoal(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const [row] = await this.sql`delete from money_goals where id = ${id} and user_id = ${user.id} returning id`;
    if (!row) throw notFound('Goal not found');
    this.changed(user.id);
  }
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** Days since the most recently updated account was typed in. */
function staleDays(accounts: AccountRow[], today: string): number | null {
  const dates = accounts.map((a) => a.recordedOn).filter((d): d is string => d !== null);
  if (dates.length === 0) return null;
  return daysBetween(dates.sort().at(-1)!, today);
}
