import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Sql } from '../../db.js';
import { autoComplete } from '../../domain/auto-complete.js';
import { MEALS, UNITS, guessAisle, itemKey, mondayOf, shoppingWeek } from '../../domain/kitchen.js';
import { loadGroceries, loadWeekPlan, neededForWeek, weekRange } from '../../domain/kitchen-data.js';
import { addDays, todayIn } from '../../domain/schedule.js';
import { SQL } from '../../infra.module.js';
import { AccessService } from '../common/access.service.js';
import { CurrentUser } from '../common/auth.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { realDate, uuid } from '../common/validation.js';
import { LiveService } from '../live/live.js';

// The kitchen belongs to a group: everyone in Home sees and edits the same
// recipes, plan and shopping list. Food logs stay personal: logging a planned
// meal adds it to your own log only.

const ingredient = z.object({
  name: z.string().trim().min(1).max(80),
  quantity: z.number().positive().max(100_000).nullish(),
  unit: z.enum(UNITS).nullish(),
});
const nutrient = z.number().min(0).max(1000).nullish();
const recipeFields = {
  title: z.string().trim().min(1).max(80),
  emoji: z.string().trim().max(16).nullish(),
  servings: z.number().int().min(1).max(50),
  prepMinutes: z.number().int().min(0).max(1440).nullish(),
  steps: z.string().trim().max(4000).nullish(),
  kcal: z.number().min(0).max(10_000).nullish(),
  proteinG: nutrient,
  carbsG: nutrient,
  fatG: nutrient,
  ingredients: z.array(ingredient).max(60),
};
const recipeBody = z.object({ ...recipeFields, servings: recipeFields.servings.default(2), ingredients: recipeFields.ingredients.default([]) });
const recipePatch = z.object(recipeFields).partial();
type RecipeBody = z.infer<typeof recipePatch>;

const servings = z.number().int().min(1).max(50);
const note = z.string().trim().min(1).max(80);
const planBody = z
  .object({ day: realDate, meal: z.enum(MEALS), recipeId: uuid.nullish(), note: note.nullish(), servings: servings.default(2) })
  .refine((b) => b.recipeId || b.note, 'Pick a recipe or write a note');
const planPatch = z.object({ day: realDate, meal: z.enum(MEALS), recipeId: uuid.nullable(), note: note.nullable(), servings }).partial();
const copyBody = z.object({ from: realDate, to: realDate });
const logBody = z.object({ servings: z.number().positive().max(10).default(1) });
const weekQuery = z.object({ week: realDate.optional() });
const dayQuery = z.object({ date: realDate.optional() });
const checkBody = z.object({ week: realDate, key: z.string().min(1).max(240), status: z.enum(['bought', 'have', 'need']).nullable() });
const extraBody = z.object({ week: realDate, name: z.string().trim().min(1).max(80), note: z.string().trim().max(80).nullish() });
const extraPatch = z.object({ name: z.string().trim().min(1).max(80), note: z.string().trim().max(80).nullable(), bought: z.boolean() }).partial();
const stapleBody = z.object({ name: z.string().trim().min(1).max(80), staple: z.boolean() });

/** How far ahead (and back) a meal can be planned. */
const PLAN_AHEAD_DAYS = 400;
const PLAN_BACK_DAYS = 60;

const round = (n: number) => Math.round(n * 10) / 10;

function ingredientRows(recipeId: string, ingredients: NonNullable<RecipeBody['ingredients']>) {
  return ingredients.map((i, position) => ({
    recipe_id: recipeId,
    position,
    name: i.name,
    quantity: i.quantity ?? null,
    // A number without a unit is a count: "2 onions".
    unit: i.quantity == null ? null : (i.unit ?? 'pcs'),
  }));
}

@Controller('api')
export class KitchenController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly access: AccessService,
    private readonly live: LiveService,
  ) {}

  private changed(groupId: string) {
    void this.live.publishToGroup(groupId, { type: 'kitchen.changed' });
  }

  private async requireRecipe(userId: string, id: string) {
    const [recipe] = await this.sql<{ id: string; groupId: string; timezone: string }[]>`
      select r.id, r.group_id, g.timezone from recipes r
      join groups g on g.id = r.group_id
      join members m on m.group_id = r.group_id and m.user_id = ${userId}
      where r.id = ${id}`;
    if (!recipe) throw notFound('Recipe');
    return recipe;
  }

  private async requireEntry(userId: string, id: string) {
    const [entry] = await this.sql<{ id: string; groupId: string; timezone: string; day: string; meal: (typeof MEALS)[number]; recipeId: string | null; note: string | null }[]>`
      select p.id, p.group_id, g.timezone, p.day, p.meal, p.recipe_id, p.note from meal_plan p
      join groups g on g.id = p.group_id
      join members m on m.group_id = p.group_id and m.user_id = ${userId}
      where p.id = ${id}`;
    if (!entry) throw notFound('Planned meal');
    return entry;
  }

  private async requireRecipeInGroup(recipeId: string, groupId: string) {
    const [recipe] = await this.sql`select id from recipes where id = ${recipeId} and group_id = ${groupId}`;
    if (!recipe) throw badRequest("That recipe isn't in this group");
  }

  private checkPlanDay(day: string, timezone: string) {
    const today = todayIn(timezone);
    if (day < addDays(today, -PLAN_BACK_DAYS) || day > addDays(today, PLAN_AHEAD_DAYS)) {
      throw badRequest('Plan meals within the next year');
    }
  }

  // ------------------------------------------------------------ recipes

  @Get('groups/:groupId/recipes')
  async recipes(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string) {
    const group = await this.access.requireMember(user.id, groupId);
    const today = todayIn(group.timezone);
    const recipes = await this.sql`
      select r.id, r.title, r.emoji, r.servings, r.prep_minutes, r.kcal, r.protein_g, r.carbs_g, r.fat_g,
             (select count(*)::int from recipe_ingredients i where i.recipe_id = r.id) as ingredient_count,
             (select min(p.day) from meal_plan p where p.recipe_id = r.id and p.day >= ${today}) as next_day,
             (select count(*)::int from meal_plan p where p.recipe_id = r.id and p.day >= ${today}) as upcoming
      from recipes r where r.group_id = ${groupId}
      order by lower(r.title)`;
    // Names already used, so the same thing gets the same name and lands on one line of the list.
    const names = await this.sql<{ name: string }[]>`
      select distinct on (lower(i.name)) i.name from recipe_ingredients i
      join recipes r on r.id = i.recipe_id where r.group_id = ${groupId}
      order by lower(i.name) limit 300`;
    return { recipes, ingredientNames: names.map((n) => n.name) };
  }

  @Post('groups/:groupId/recipes')
  async createRecipe(
    @CurrentUser() user: SessionUser,
    @Param('groupId', { schema: uuid }) groupId: string,
    @Body({ schema: recipeBody }) body: z.infer<typeof recipeBody>,
  ) {
    await this.access.requireMember(user.id, groupId);
    const id = await this.sql.begin(async (tx) => {
      const [recipe] = await tx<{ id: string }[]>`
        insert into recipes (group_id, title, emoji, servings, prep_minutes, steps, kcal, protein_g, carbs_g, fat_g, created_by)
        values (${groupId}, ${body.title}, ${body.emoji ?? null}, ${body.servings}, ${body.prepMinutes ?? null}, ${body.steps ?? null},
                ${body.kcal ?? null}, ${body.proteinG ?? null}, ${body.carbsG ?? null}, ${body.fatG ?? null}, ${user.id})
        returning id`;
      const rows = ingredientRows(recipe.id, body.ingredients);
      if (rows.length) await tx`insert into recipe_ingredients ${tx(rows)}`;
      return recipe.id;
    });
    this.changed(groupId);
    return this.recipe(user, id);
  }

  @Get('recipes/:id')
  async recipe(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    await this.requireRecipe(user.id, id);
    const [recipe] = await this.sql`
      select id, group_id, title, emoji, servings, prep_minutes, steps, kcal, protein_g, carbs_g, fat_g, updated_at
      from recipes where id = ${id}`;
    const ingredients = await this.sql`
      select name, quantity, unit from recipe_ingredients where recipe_id = ${id} order by position`;
    return { recipe: { ...recipe, ingredients } };
  }

  @Patch('recipes/:id')
  async updateRecipe(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: recipePatch }) body: RecipeBody) {
    const { groupId } = await this.requireRecipe(user.id, id);
    const columns = {
      title: body.title,
      emoji: body.emoji,
      servings: body.servings,
      prep_minutes: body.prepMinutes,
      steps: body.steps,
      kcal: body.kcal,
      protein_g: body.proteinG,
      carbs_g: body.carbsG,
      fat_g: body.fatG,
    };
    const set = Object.fromEntries(Object.entries(columns).filter(([, v]) => v !== undefined));
    await this.sql.begin(async (tx) => {
      await tx`update recipes set ${tx({ ...set, updated_at: new Date() })} where id = ${id}`;
      if (body.ingredients) {
        await tx`delete from recipe_ingredients where recipe_id = ${id}`;
        const rows = ingredientRows(id, body.ingredients);
        if (rows.length) await tx`insert into recipe_ingredients ${tx(rows)}`;
      }
    });
    this.changed(groupId);
    return this.recipe(user, id);
  }

  /** Its planned meals go with it; food already logged keeps its numbers. */
  @Delete('recipes/:id')
  @HttpCode(204)
  async deleteRecipe(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const { groupId } = await this.requireRecipe(user.id, id);
    await this.sql`delete from recipes where id = ${id}`;
    this.changed(groupId);
  }

  // ------------------------------------------------------------ the plan

  @Get('groups/:groupId/meal-plan')
  async plan(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string, @Query({ schema: weekQuery }) query: z.infer<typeof weekQuery>) {
    const group = await this.access.requireMember(user.id, groupId);
    const today = todayIn(group.timezone);
    const week = weekRange(mondayOf(query.week ?? today), today);
    const plan = await loadWeekPlan(this.sql, groupId, user.id, week);
    return { group: { id: group.groupId, name: group.groupName, kind: group.groupKind }, week, ...plan };
  }

  @Post('groups/:groupId/meal-plan')
  async addMeal(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string, @Body({ schema: planBody }) body: z.infer<typeof planBody>) {
    const group = await this.access.requireMember(user.id, groupId);
    this.checkPlanDay(body.day, group.timezone);
    if (body.recipeId) await this.requireRecipeInGroup(body.recipeId, groupId);
    const [entry] = await this.sql`
      insert into meal_plan (group_id, day, meal, recipe_id, servings, note, created_by)
      values (${groupId}, ${body.day}, ${body.meal}, ${body.recipeId ?? null}, ${body.servings}, ${body.note ?? null}, ${user.id})
      returning id, day, meal, recipe_id, servings, note`;
    this.changed(groupId);
    return { entry };
  }

  /** "Repeat last week": copies a week's meals onto another, skipping any already there. */
  @Post('groups/:groupId/meal-plan/copy')
  async copyWeek(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string, @Body({ schema: copyBody }) body: z.infer<typeof copyBody>) {
    const group = await this.access.requireMember(user.id, groupId);
    const from = mondayOf(body.from);
    const to = mondayOf(body.to);
    if (from === to) throw badRequest('Pick a different week to copy to');
    this.checkPlanDay(to, group.timezone);
    const shift = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
    const copied = await this.sql`
      insert into meal_plan (group_id, day, meal, recipe_id, servings, note, created_by)
      select group_id, day + ${shift}::int, meal, recipe_id, servings, note, ${user.id}
      from meal_plan p
      where p.group_id = ${groupId} and p.day between ${from} and ${addDays(from, 6)}
        and not exists (
          select 1 from meal_plan q
          where q.group_id = p.group_id and q.day = p.day + ${shift}::int and q.meal = p.meal
            and q.recipe_id is not distinct from p.recipe_id and q.note is not distinct from p.note)
      returning id`;
    if (copied.length) this.changed(groupId);
    return { copied: copied.length };
  }

  @Patch('meal-plan/:id')
  async updateMeal(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: planPatch }) body: z.infer<typeof planPatch>) {
    const entry = await this.requireEntry(user.id, id);
    if (body.day) this.checkPlanDay(body.day, entry.timezone);
    if (body.recipeId) await this.requireRecipeInGroup(body.recipeId, entry.groupId);
    const recipeId = body.recipeId === undefined ? entry.recipeId : body.recipeId;
    const note = body.note === undefined ? entry.note : body.note;
    if (!recipeId && !note) throw badRequest('Pick a recipe or write a note');
    const columns = { day: body.day, meal: body.meal, recipe_id: body.recipeId, note: body.note, servings: body.servings };
    const set = Object.fromEntries(Object.entries(columns).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length === 0) throw badRequest('Nothing to change');
    const [updated] = await this.sql`
      update meal_plan set ${this.sql(set)} where id = ${id}
      returning id, day, meal, recipe_id, servings, note`;
    this.changed(entry.groupId);
    return { entry: updated };
  }

  @Delete('meal-plan/:id')
  @HttpCode(204)
  async deleteMeal(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const entry = await this.requireEntry(user.id, id);
    await this.sql`delete from meal_plan where id = ${id}`;
    this.changed(entry.groupId);
  }

  /**
   * "I ate this": adds the planned meal to the person's own food log, with
   * the recipe's numbers per serving, and ticks a linked meal task the same
   * way logging food by hand does.
   */
  @Post('meal-plan/:id/log')
  async logMeal(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: logBody }) body: z.infer<typeof logBody>) {
    const entry = await this.requireEntry(user.id, id);
    if (!entry.recipeId) throw badRequest('Only a meal with a recipe can be logged from the plan');
    if (entry.day > todayIn(entry.timezone)) throw badRequest("That meal hasn't happened yet");
    const [recipe] = await this.sql<{ title: string; kcal: number | null; proteinG: number | null; carbsG: number | null; fatG: number | null }[]>`
      select title, kcal, protein_g, carbs_g, fat_g from recipes where id = ${entry.recipeId}`;
    if (recipe.kcal == null) throw badRequest('Add calories per serving to this recipe to log it');
    const [already] = await this.sql`select id from food_entries where user_id = ${user.id} and meal_plan_id = ${id} limit 1`;
    if (already) throw conflict('You already logged this meal', 'already_logged');
    const s = body.servings;
    const [logged] = await this.sql`
      insert into food_entries (user_id, food_id, food_name, eaten_on, meal, quantity_g, servings, kcal, protein_g, carbs_g, fat_g, recipe_id, meal_plan_id)
      values (${user.id}, null, ${recipe.title}, ${entry.day}, ${entry.meal}, null, ${s}, ${round(recipe.kcal * s)},
              ${round((recipe.proteinG ?? 0) * s)}, ${round((recipe.carbsG ?? 0) * s)}, ${round((recipe.fatG ?? 0) * s)}, ${entry.recipeId}, ${id})
      returning id, food_id, food_name, eaten_on, meal, quantity_g, servings, kcal, protein_g, carbs_g, fat_g, recipe_id, meal_plan_id, created_at`;
    const ticked = await autoComplete(this.sql, user.id, entry.meal, entry.day);
    for (const t of ticked) void this.live.publishToGroup(t.groupId, { type: 'task.changed', taskId: t.taskId });
    return { entry: logged, ticked: ticked.map(({ taskId, title }) => ({ taskId, title })) };
  }

  /** What's planned for a day in every group the person is in, for the Food log. */
  @Get('meal-plan/today')
  async planToday(@CurrentUser() user: SessionUser, @Query({ schema: dayQuery }) query: z.infer<typeof dayQuery>) {
    const date = query.date ?? todayIn(user.timezone);
    const entries = await this.sql`
      select p.id, p.day, p.meal, p.servings, p.note, g.id as group_id, g.name as group_name, g.kind as group_kind,
             r.id as recipe_id, r.title, r.emoji, r.kcal, r.protein_g, r.carbs_g, r.fat_g,
             exists (select 1 from food_entries f where f.user_id = ${user.id} and f.meal_plan_id = p.id) as logged
      from meal_plan p
      join groups g on g.id = p.group_id
      join members m on m.group_id = p.group_id and m.user_id = ${user.id}
      left join recipes r on r.id = p.recipe_id
      where p.day = ${date}
      order by array_position(array['breakfast', 'lunch', 'dinner', 'snack'], p.meal), p.created_at`;
    return { date, entries };
  }

  // ------------------------------------------------------------ groceries

  @Get('groups/:groupId/groceries')
  async groceries(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string, @Query({ schema: weekQuery }) query: z.infer<typeof weekQuery>) {
    const group = await this.access.requireMember(user.id, groupId);
    const today = todayIn(group.timezone);
    const week = weekRange(query.week ? mondayOf(query.week) : shoppingWeek(today), today);
    const groceries = await loadGroceries(this.sql, groupId, week);
    return { group: { id: group.groupId, name: group.groupName, kind: group.groupKind }, week, ...groceries };
  }

  /**
   * Tick an item (bought, or already at home), or untick it with null. What
   * the list asked for right now is saved with the tick, so a bigger plan
   * later brings back only the difference.
   */
  @Put('groups/:groupId/groceries/checks')
  async check(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string, @Body({ schema: checkBody }) body: z.infer<typeof checkBody>) {
    const group = await this.access.requireMember(user.id, groupId);
    const week = weekRange(mondayOf(body.week), todayIn(group.timezone));
    if (body.status === null) {
      await this.sql`delete from grocery_checks where group_id = ${groupId} and week_start = ${week.start} and item_key = ${body.key}`;
    } else {
      const item = (await neededForWeek(this.sql, groupId, week)).find((i) => i.key === body.key);
      if (!item) throw notFound('Item');
      const covered = body.status === 'need' ? {} : item.needed;
      await this.sql`
        insert into grocery_checks (group_id, week_start, item_key, status, covered, checked_by)
        values (${groupId}, ${week.start}, ${body.key}, ${body.status}, ${this.sql.json(covered as Record<string, number>)}, ${user.id})
        on conflict (group_id, week_start, item_key)
        do update set status = excluded.status, covered = excluded.covered, checked_by = excluded.checked_by, checked_at = now()`;
    }
    this.changed(groupId);
    return { ok: true };
  }

  /** Mark something as usually at home (or not), for every week from now on. */
  @Put('groups/:groupId/pantry-staples')
  async staple(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string, @Body({ schema: stapleBody }) body: z.infer<typeof stapleBody>) {
    await this.access.requireMember(user.id, groupId);
    const key = itemKey(body.name);
    if (!key) throw badRequest('Give it a name');
    if (body.staple) {
      await this.sql`
        insert into pantry_staples (group_id, item_key, name, created_by)
        values (${groupId}, ${key}, ${body.name}, ${user.id})
        on conflict (group_id, item_key) do nothing`;
    } else {
      await this.sql`delete from pantry_staples where group_id = ${groupId} and item_key = ${key}`;
    }
    this.changed(groupId);
    return { key, staple: body.staple };
  }

  @Post('groups/:groupId/groceries/extras')
  async addExtra(@CurrentUser() user: SessionUser, @Param('groupId', { schema: uuid }) groupId: string, @Body({ schema: extraBody }) body: z.infer<typeof extraBody>) {
    await this.access.requireMember(user.id, groupId);
    const [extra] = await this.sql`
      insert into grocery_extras (group_id, week_start, name, note, aisle, created_by)
      values (${groupId}, ${mondayOf(body.week)}, ${body.name}, ${body.note || null}, ${guessAisle(body.name)}, ${user.id})
      returning id, name, note, aisle, bought`;
    this.changed(groupId);
    return { extra };
  }

  @Patch('grocery-extras/:id')
  async updateExtra(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: extraPatch }) body: z.infer<typeof extraPatch>) {
    const groupId = await this.extraGroup(user.id, id);
    const columns = { name: body.name, note: body.note, bought: body.bought, aisle: body.name ? guessAisle(body.name) : undefined };
    const set = Object.fromEntries(Object.entries(columns).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length === 0) throw badRequest('Nothing to change');
    const [extra] = await this.sql`update grocery_extras set ${this.sql(set)} where id = ${id} returning id, name, note, aisle, bought`;
    this.changed(groupId);
    return { extra };
  }

  @Delete('grocery-extras/:id')
  @HttpCode(204)
  async deleteExtra(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const groupId = await this.extraGroup(user.id, id);
    await this.sql`delete from grocery_extras where id = ${id}`;
    this.changed(groupId);
  }

  private async extraGroup(userId: string, id: string): Promise<string> {
    const [extra] = await this.sql<{ groupId: string }[]>`
      select e.group_id from grocery_extras e
      join members m on m.group_id = e.group_id and m.user_id = ${userId}
      where e.id = ${id}`;
    if (!extra) throw notFound('Item');
    return extra.groupId;
  }
}
