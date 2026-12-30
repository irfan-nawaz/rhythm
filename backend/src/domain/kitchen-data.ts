import type { Sql } from '../db.js';
import {
  countFrom,
  groceryList,
  neededItems,
  prepList,
  type Amounts,
  type Check,
  type CheckStatus,
  type Meal,
  type NeededItem,
  type PlannedMeal,
  type PlanRecipe,
  type Unit,
} from './kitchen.js';
import { addDays } from './schedule.js';

// Loading the kitchen from the database. The rules are in kitchen.ts.

export interface PlanRecipeRow extends PlanRecipe {
  kcal: number | null;
}

export interface PlanEntry extends PlannedMeal {
  id: string;
  note: string | null;
  recipe: PlanRecipeRow | null;
}

/** Recipes with their ingredients, for a set of ids. */
export async function loadRecipes(db: Sql, ids: string[]): Promise<Map<string, PlanRecipeRow>> {
  if (ids.length === 0) return new Map();
  const recipes = await db<Omit<PlanRecipeRow, 'ingredients'>[]>`
    select id, title, emoji, servings, prep_minutes, kcal from recipes where id in ${db(ids)}`;
  const ingredients = await db<{ recipeId: string; name: string; quantity: number | null; unit: Unit | null }[]>`
    select recipe_id, name, quantity, unit from recipe_ingredients
    where recipe_id in ${db(ids)} order by recipe_id, position`;
  const byId = new Map<string, PlanRecipeRow>(recipes.map((r) => [r.id, { ...r, ingredients: [] }]));
  for (const { recipeId, ...ingredient } of ingredients) byId.get(recipeId)?.ingredients.push(ingredient);
  return byId;
}

/** A group's planned meals from `from` to `to`, in eating order. */
export async function loadPlan(db: Sql, groupId: string, from: string, to: string): Promise<PlanEntry[]> {
  const rows = await db<{ id: string; day: string; meal: Meal; servings: number; note: string | null; recipeId: string | null }[]>`
    select id, day, meal, servings, note, recipe_id from meal_plan
    where group_id = ${groupId} and day between ${from} and ${to}
    order by day, array_position(array['breakfast', 'lunch', 'dinner', 'snack'], meal), created_at`;
  const recipes = await loadRecipes(db, [...new Set(rows.flatMap((r) => (r.recipeId ? [r.recipeId] : [])))]);
  return rows.map(({ recipeId, ...row }) => ({ ...row, recipe: recipeId ? (recipes.get(recipeId) ?? null) : null }));
}

export interface WeekRange {
  start: string;
  end: string;
  /** The first day still to shop or cook for: today in the current week. */
  from: string;
  today: string;
}

export function weekRange(start: string, today: string): WeekRange {
  return { start, end: addDays(start, 6), from: countFrom(start, today), today };
}

/** What the plan needs from `week.from` to the end of the week. */
export async function neededForWeek(db: Sql, groupId: string, week: WeekRange): Promise<NeededItem[]> {
  return neededItems(await loadPlan(db, groupId, week.from, week.end), week.from, week.end);
}

async function plannedForWeek(db: Sql, groupId: string, week: WeekRange) {
  const plan = await loadPlan(db, groupId, week.from, week.end);
  return { items: neededItems(plan, week.from, week.end), plannedMeals: plan.filter((p) => p.recipe).length };
}

/** The grocery list for a week, with who ticked what, plus the extras typed in by hand. */
export async function loadGroceries(db: Sql, groupId: string, week: WeekRange) {
  const [{ items, plannedMeals }, checks, staples, extras] = await Promise.all([
    plannedForWeek(db, groupId, week),
    db<{ itemKey: string; status: CheckStatus; covered: Amounts; checkedBy: string | null }[]>`
      select c.item_key, c.status, c.covered, coalesce(m.name, u.name) as checked_by
      from grocery_checks c
      left join users u on u.id = c.checked_by
      left join members m on m.group_id = c.group_id and m.user_id = c.checked_by
      where c.group_id = ${groupId} and c.week_start = ${week.start}`,
    db<{ itemKey: string }[]>`select item_key from pantry_staples where group_id = ${groupId}`,
    db`
      select e.id, e.name, e.note, e.aisle, e.bought, coalesce(m.name, u.name) as added_by
      from grocery_extras e
      left join users u on u.id = e.created_by
      left join members m on m.group_id = e.group_id and m.user_id = e.created_by
      where e.group_id = ${groupId} and e.week_start = ${week.start}
      order by e.created_at`,
  ]);
  const checkMap = new Map<string, Check>(checks.map((c) => [c.itemKey, { status: c.status, covered: c.covered ?? {}, checkedBy: c.checkedBy }]));
  const list = groceryList(items, checkMap, new Set(staples.map((s) => s.itemKey)));
  return { items: list, extras, plannedMeals };
}

/** Everything the plan shows for a week: the meals, and what to cook on prep day. */
export async function loadWeekPlan(db: Sql, groupId: string, userId: string, week: WeekRange) {
  const entries = await loadPlan(db, groupId, week.start, week.end);
  const ids = entries.map((e) => e.id);
  const logged = ids.length
    ? await db<{ mealPlanId: string }[]>`
        select distinct meal_plan_id from food_entries where user_id = ${userId} and meal_plan_id in ${db(ids)}`
    : [];
  const loggedIds = new Set(logged.map((l) => l.mealPlanId));
  const [previous] = await db<{ count: number }[]>`
    select count(*)::int as count from meal_plan
    where group_id = ${groupId} and day between ${addDays(week.start, -7)} and ${addDays(week.start, -1)}`;
  return {
    entries: entries.map((e) => ({
      id: e.id,
      day: e.day,
      meal: e.meal,
      servings: e.servings,
      note: e.note,
      recipe: e.recipe && {
        id: e.recipe.id,
        title: e.recipe.title,
        emoji: e.recipe.emoji,
        servings: e.recipe.servings,
        prepMinutes: e.recipe.prepMinutes,
        kcal: e.recipe.kcal,
      },
      logged: loggedIds.has(e.id),
    })),
    prep: prepList(entries, week.from, week.end),
    previousWeekCount: previous.count,
  };
}
