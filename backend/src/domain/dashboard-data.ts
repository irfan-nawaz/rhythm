import type { Sql } from '../db.js';
import { safeToSpend } from './dashboard.js';
import { upNext } from './fitness.js';
import { countFrom, mondayOf, shoppingWeek } from './kitchen.js';
import { loadGroceries, weekRange } from './kitchen-data.js';
import { SAVING_CATEGORY } from './money.js';
import { getSettings, HORIZON_DAYS, loadBills, moneyForecast } from './money-data.js';
import { addDays, todayIn } from './schedule.js';
import { weightGlance } from './weight-data.js';

// The Home dashboard's sections, each loaded on its own so one that's slow or
// failing doesn't take the others down. Each returns null when the person
// doesn't use that part of the app, so Home shows only what's relevant.

interface Person {
  id: string;
  timezone: string;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * Money: what's safe to spend, the next bill and payday, and what feeds the
 * "Needs you" list (bills coming up, a shortfall, budgets gone over, balances
 * not updated for a month). Someone who never opened Money still gets their
 * bills; nothing is set up for them by looking.
 */
export async function moneySection(db: Sql, user: Person, today: string) {
  const end = addDays(today, HORIZON_DAYS);
  const [uses] = await db`select 1 from money_settings where user_id = ${user.id}`;
  if (!uses) {
    const bills = await loadBills(db, user.id, today, end);
    if (bills.length === 0) return null;
    return { bills: bills.map(billInput), shortfall: null, overBudget: [], staleDays: null, summary: null };
  }

  const settings = await getSettings(db, user.id);
  const month = today.slice(0, 7);
  const [{ accounts, bills, forecast }, spending, budgets] = await Promise.all([
    moneyForecast(db, user, settings),
    db<{ category: string; total: number }[]>`
      select category, sum(amount) as total from money_entries
      where user_id = ${user.id} and kind = 'expense'
        and spent_on >= ${`${month}-01`}::date and spent_on < (${`${month}-01`}::date + interval '1 month')
      group by category`,
    db<{ category: string; monthlyLimit: number }[]>`select category, monthly_limit from money_budgets where user_id = ${user.id}`,
  ]);

  const spent = new Map(spending.map((s) => [s.category, s.total]));
  const recorded = accounts.map((a) => a.recordedOn).filter((d): d is string => d !== null).sort();
  // A bill already late is on the "Needs you" list; the tile shows the next one coming.
  const nextBill = forecast.events.find((e) => e.kind === 'bill' && e.dueDate >= today);
  const nextIncome = forecast.events.find((e) => e.kind === 'income');
  const billEmoji = new Map(bills.map((b) => [b.id, b.emoji]));

  return {
    bills: bills.map(billInput),
    shortfall: forecast.shortfall ? { date: forecast.shortfall.date, amount: forecast.shortfall.amount, bill: forecast.shortfall.bill?.title ?? null } : null,
    overBudget: budgets.map((b) => ({ category: b.category, spent: spent.get(b.category) ?? 0, budget: b.monthlyLimit })).filter((b) => b.spent > b.budget),
    staleDays: recorded.length ? daysBetween(recorded.at(-1)!, today) : null,
    // The tile needs at least one account money is spent from.
    summary: accounts.some((a) => a.spendable)
      ? {
          currency: settings.currency,
          available: forecast.start,
          cushion: settings.cushion,
          lowest: forecast.lowest,
          safeToSpend: safeToSpend(forecast.lowest.balance, settings.cushion),
          short: forecast.shortfall ? { date: forecast.shortfall.date, amount: forecast.shortfall.amount } : null,
          nextBill: nextBill ? { title: nextBill.title, emoji: nextBill.taskId ? (billEmoji.get(nextBill.taskId) ?? null) : null, amount: nextBill.amount, date: nextBill.date } : null,
          nextIncome: nextIncome ? { title: nextIncome.title, amount: nextIncome.amount, date: nextIncome.date } : null,
          monthSpent: [...spent].filter(([c]) => c !== SAVING_CATEGORY).reduce((sum, [, v]) => sum + v, 0),
        }
      : null,
  };
}

function billInput(b: { id: string; title: string; emoji: string | null; amount: number; unpaid: string[] }) {
  return { id: b.id, title: b.title, emoji: b.emoji, amount: b.amount, unpaid: b.unpaid };
}

/** Food today: calories and protein against goals, and planned meals still to log. */
export async function foodSection(db: Sql, user: Person, today: string) {
  const [[totals], [goals], planned] = await Promise.all([
    db<{ kcal: number; proteinG: number; entries: number }[]>`
      select coalesce(sum(kcal), 0)::float8 as kcal, coalesce(sum(protein_g), 0)::float8 as protein_g, count(*)::int as entries
      from food_entries where user_id = ${user.id} and eaten_on = ${today}`,
    db<{ kcalTarget: number | null; proteinTargetG: number | null }[]>`
      select kcal_target, protein_target_g from users where id = ${user.id}`,
    db<{ id: string; meal: string; servings: number; recipeId: string; title: string; emoji: string | null; kcal: number | null; groupId: string; groupName: string; logged: boolean }[]>`
      select p.id, p.meal, p.servings, r.id as recipe_id, r.title, r.emoji, r.kcal, g.id as group_id, g.name as group_name,
             exists (select 1 from food_entries f where f.user_id = ${user.id} and f.meal_plan_id = p.id) as logged
      from meal_plan p
      join members m on m.group_id = p.group_id and m.user_id = ${user.id}
      join groups g on g.id = p.group_id
      join recipes r on r.id = p.recipe_id
      where p.day = ${today}
      order by array_position(array['breakfast', 'lunch', 'dinner', 'snack'], p.meal), p.created_at`,
  ]);
  if (!goals.kcalTarget && totals.entries === 0 && planned.length === 0) return null;
  return {
    kcal: { value: Math.round(totals.kcal), goal: goals.kcalTarget },
    proteinG: { value: Math.round(totals.proteinG), goal: goals.proteinTargetG },
    entries: totals.entries,
    // Still to eat or log: a planned meal with calories can be logged from Home.
    planned: planned.filter((p) => !p.logged),
  };
}

/** The shopping list with the most meals planned for the week being shopped for. */
export async function grocerySection(db: Sql, user: Person, today: string) {
  const start = shoppingWeek(today);
  const from = countFrom(start, today);
  const [kitchen] = await db<{ id: string; name: string; timezone: string; meals: number }[]>`
    select g.id, g.name, g.timezone, count(p.id)::int as meals
    from members m
    join groups g on g.id = m.group_id
    join meal_plan p on p.group_id = g.id and p.recipe_id is not null and p.day between ${from} and ${addDays(start, 6)}
    where m.user_id = ${user.id}
    group by g.id
    order by count(p.id) desc, (g.kind = 'shared') desc
    limit 1`;
  if (!kitchen) return null;
  const week = weekRange(start, todayIn(kitchen.timezone));
  const { items, extras } = await loadGroceries(db, kitchen.id, week);
  const listed = items.filter((i) => i.state !== 'staple');
  const done = listed.filter((i) => i.state === 'bought' || i.state === 'have').length + extras.filter((e) => e.bought).length;
  const total = listed.length + extras.length;
  return { groupId: kitchen.id, groupName: kitchen.name, week: week.start, done, total, toBuy: total - done };
}

/**
 * Workouts this week, the last one, and what to do next: resume the workout
 * in progress, or start the routine that's up next. Only workouts with sets
 * count, not one just started. And where their weight is heading, for people
 * who log it.
 */
export async function fitnessSection(db: Sql, user: Person, today: string) {
  const monday = mondayOf(today);
  const [[week], [last], [open], routines, weight] = await Promise.all([
    db<{ count: number }[]>`
      select count(*)::int as count from workouts w
      where w.user_id = ${user.id} and w.started_at >= (${monday}::date::timestamp at time zone ${user.timezone})
        and exists (select 1 from workout_sets s where s.workout_id = w.id)`,
    db<{ id: string; title: string; startedAt: Date }[]>`
      select w.id, w.title, w.started_at from workouts w
      where w.user_id = ${user.id} and exists (select 1 from workout_sets s where s.workout_id = w.id)
      order by w.started_at desc limit 1`,
    db<{ id: string; title: string }[]>`
      select w.id, w.title from workouts w
      where w.user_id = ${user.id} and w.ended_at is null and exists (select 1 from workout_sets s where s.workout_id = w.id)`,
    db<{ id: string; name: string; emoji: string | null; lastDone: Date | null }[]>`
      select r.id, r.name, r.emoji,
             (select max(w.started_at) from workouts w
              where w.routine_id = r.id and exists (select 1 from workout_sets s where s.workout_id = w.id)) as last_done
      from routines r where r.user_id = ${user.id} order by r.created_at`,
    weightGlance(db, user.id, today),
  ]);
  if (!last && routines.length === 0 && !weight) return null;
  const next = routines.find((r) => r.id === upNext(routines)) ?? null;
  return {
    thisWeek: week.count,
    last: last ? { id: last.id, title: last.title, startedAt: last.startedAt.toISOString() } : null,
    inProgress: open ?? null,
    upNext: next ? { id: next.id, name: next.name, emoji: next.emoji } : null,
    weight,
  };
}
