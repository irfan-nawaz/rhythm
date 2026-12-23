import type { Sql } from '../db.js';
import { autoComplete, type Ticked } from './auto-complete.js';
import { InvalidInputError } from './errors.js';
import { addDays, type ScheduleType } from './schedule.js';
import {
  checkGoal,
  goalProgress,
  kgPerWeek,
  losingTooFast,
  lowestGoalKg,
  MAX_KG,
  MIN_KG,
  round2,
  trendLine,
  type GoalInput,
  type GoalProgress,
  type StoredGoal,
  type WeightPoint,
} from './weight.js';

// Reading and changing one person's weight. Every query is scoped to their id.
// Shared by the Weight page, Home and the assistant.

/** Values can be filled in for the past, not for tomorrow. */
const MAX_BACKFILL_DAYS = 3650;

export interface WeighInTask {
  id: string;
  title: string;
  scheduleType: ScheduleType;
  daysOfWeek: number[] | null;
  dueTime: string;
}

export interface WeightOverview {
  today: string;
  /** Oldest first, one a day. */
  entries: WeightPoint[];
  trend: WeightPoint[];
  latest: WeightPoint | null;
  /** The trend today: the number to go by, rather than this morning's scale. */
  trendKg: number | null;
  /** Kilos a week, negative when losing. Null until there are two weeks to go on. */
  perWeek: number | null;
  losingTooFast: boolean;
  goal: GoalProgress | null;
  heightCm: number | null;
  /** The lowest goal for their height. */
  lowestGoalKg: number | null;
  /** The task that ticks itself off when they log their weight. */
  reminder: WeighInTask | null;
}

const entriesOf = (db: Sql, userId: string) => db<WeightPoint[]>`select day, kg from weights where user_id = ${userId} order by day`;

const goalOf = (db: Sql, userId: string) =>
  db<StoredGoal[]>`select target_kg, target_day, start_kg, start_day from weight_goals where user_id = ${userId}`;

export async function loadWeight(db: Sql, userId: string, today: string): Promise<WeightOverview> {
  const [entries, [goal], [person], [reminder]] = await Promise.all([
    entriesOf(db, userId),
    goalOf(db, userId),
    db<{ heightCm: number | null }[]>`select height_cm from users where id = ${userId}`,
    db<WeighInTask[]>`
      select t.id, t.title, t.schedule_type, t.days_of_week, t.due_time
      from tasks t
      join members me on me.group_id = t.group_id and me.user_id = ${userId}
      join groups g on g.id = t.group_id
      left join members a on a.id = t.assignee_member_id
      where t.active and t.auto_complete = 'weight'
        and ((g.kind = 'personal' and t.assignee_member_id is null) or a.user_id = ${userId})
      order by t.created_at
      limit 1`,
  ]);
  const trend = trendLine(entries);
  const trendKg = trend.at(-1)?.kg ?? null;
  const perWeek = kgPerWeek(entries, today);
  const heightCm = person?.heightCm ?? null;
  return {
    today,
    entries: [...entries],
    trend,
    latest: entries.at(-1) ?? null,
    trendKg,
    perWeek,
    losingTooFast: losingTooFast(perWeek),
    goal: goal && trendKg !== null ? goalProgress(goal, trendKg, perWeek, today) : null,
    heightCm,
    lowestGoalKg: heightCm ? lowestGoalKg(heightCm) : null,
    reminder: reminder ?? null,
  };
}

/** The one line Home shows. Null for someone who doesn't log their weight. */
export async function weightGlance(db: Sql, userId: string, today: string) {
  const [entries, [goal]] = await Promise.all([entriesOf(db, userId), goalOf(db, userId)]);
  const latest = entries.at(-1);
  if (!latest) return null;
  const kg = trendLine(entries).at(-1)!.kg;
  const perWeek = kgPerWeek(entries, today);
  const progress = goal ? goalProgress(goal, kg, perWeek, today) : null;
  return { kg, day: latest.day, perWeek, leftKg: progress && !progress.reached ? progress.leftKg : null };
}

/** Checks a weight and its day the same way for the page and the assistant. */
export function checkEntry(entry: WeightPoint, today: string): WeightPoint {
  const kg = round2(entry.kg);
  if (!(kg >= MIN_KG && kg <= MAX_KG)) throw new InvalidInputError(`Enter a weight between ${MIN_KG} and ${MAX_KG} kg`);
  if (entry.day > today) throw new InvalidInputError("You can't log a weight for a day that hasn't happened yet");
  if (entry.day < addDays(today, -MAX_BACKFILL_DAYS)) throw new InvalidInputError('That day is too far back');
  return { day: entry.day, kg };
}

/** Saves the day's weight, replacing one already there, and ticks off a linked "Weigh in" task. */
export async function saveWeight(db: Sql, userId: string, entry: WeightPoint, today: string): Promise<{ entry: WeightPoint; ticked: Ticked[] }> {
  const { day, kg } = checkEntry(entry, today);
  await db`
    insert into weights (user_id, day, kg) values (${userId}, ${day}, ${kg})
    on conflict (user_id, day) do update set kg = excluded.kg, recorded_at = now()`;
  return { entry: { day, kg }, ticked: await autoComplete(db, userId, 'weight', day) };
}

export async function deleteWeight(db: Sql, userId: string, day: string): Promise<boolean> {
  const [row] = await db`delete from weights where user_id = ${userId} and day = ${day} returning day`;
  return Boolean(row);
}

export interface GoalChange extends GoalInput {
  /** Saved with the goal when given; otherwise the one already saved is used. */
  heightCm?: number | null;
}

/** What a new goal would be, or the reason it can't be. Changes nothing. */
export async function planGoal(db: Sql, userId: string, goal: GoalChange, today: string): Promise<StoredGoal & { heightCm: number | null }> {
  const { trendKg, heightCm: saved } = await loadWeight(db, userId, today);
  if (trendKg === null) throw new InvalidInputError('Log your weight first, so the goal has a starting point');
  const heightCm = goal.heightCm ?? saved;
  const targetKg = round2(goal.targetKg);
  checkGoal({ ...goal, targetKg }, trendKg, heightCm, today);
  return { targetKg, targetDay: goal.targetDay ?? null, startKg: trendKg, startDay: today, heightCm };
}

/** Sets or replaces the goal. Progress starts again from today's trend. */
export async function saveGoal(db: Sql, userId: string, goal: GoalChange, today: string): Promise<StoredGoal> {
  const { heightCm, ...plan } = await planGoal(db, userId, goal, today);
  await db`
    insert into weight_goals (user_id, target_kg, target_day, start_kg, start_day)
    values (${userId}, ${plan.targetKg}, ${plan.targetDay}, ${plan.startKg}, ${plan.startDay})
    on conflict (user_id) do update
    set target_kg = excluded.target_kg, target_day = excluded.target_day, start_kg = excluded.start_kg, start_day = excluded.start_day`;
  if (goal.heightCm && heightCm) await db`update users set height_cm = ${heightCm}, updated_at = now() where id = ${userId}`;
  return plan;
}

export async function removeGoal(db: Sql, userId: string): Promise<void> {
  await db`delete from weight_goals where user_id = ${userId}`;
}
