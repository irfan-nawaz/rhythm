import { DateTime } from 'luxon';
import { InvalidInputError } from './errors.js';
import { addDays } from './schedule.js';

// Weight rules: the trend behind the daily ups and downs, how fast it's
// moving, and which goals are sensible. Pure functions, so they're easy to test.

export interface WeightPoint {
  /** 'YYYY-MM-DD' in the person's time zone. */
  day: string;
  kg: number;
}

export const MIN_KG = 20;
export const MAX_KG = 400;

/**
 * Water and food move the scale by a kilo or more from one day to the next, so
 * the trend is the straight line that fits the values so far, recent ones
 * counting most: a value two weeks old counts about a third as much as today's.
 */
const TREND_DAYS = 14;
/**
 * Holds the line flat until there's enough to tell a direction from noise,
 * so the first few mornings don't look like a plunge.
 */
const TREND_CAUTION = 50;

/** The pace is measured over this many days, up to the latest value. */
const PACE_WINDOW_DAYS = 28;
/** With less than this it would mostly be noise. Weighing once a week gets there with three values. */
const PACE_MIN_DAYS = 14;
const PACE_MIN_POINTS = 3;
/** Below this, "steady" is the honest word. */
export const STEADY_KG_PER_WEEK = 0.1;

/**
 * No faster than this, up or down. NICE advises losing 0.5 to 1 kg a week at
 * most: https://www.nice.org.uk/guidance/cg189/ifp/chapter/How-much-weight-should-you-lose
 */
export const MAX_KG_PER_WEEK = 1;
/** WHO counts an adult with a body mass index under 18.5 as underweight. */
export const LOWEST_BMI = 18.5;

const round1 = (n: number) => Math.round(n * 10) / 10;
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Whole days from one date to another. Date-only strings parse as UTC midnight, so this is exact. */
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * The line through the noise, one point for each value, oldest first. A plain
 * running average would trail behind someone who is steadily losing, by a third
 * of a kilo at 0.35 kg a week; a fitted line doesn't. Days without a value count
 * too, so after a long gap the trend starts almost afresh.
 */
export function trendLine(points: WeightPoint[]): WeightPoint[] {
  // Weighted sums over the values so far, with x the days before this one
  // (zero or negative). They're carried along, so a long history stays quick.
  let w = 0;
  let wx = 0;
  let wxx = 0;
  let wy = 0;
  let wxy = 0;
  return points.map((p, i) => {
    const days = i === 0 ? 0 : daysBetween(points[i - 1]!.day, p.day);
    const fade = Math.exp(-days / TREND_DAYS);
    wxx = (wxx - 2 * days * wx + days * days * w) * fade;
    wxy = (wxy - days * wy) * fade;
    wx = (wx - days * w) * fade;
    w = w * fade + 1;
    wy = wy * fade + p.kg;

    const slope = (wxy - (wx * wy) / w) / (wxx - (wx * wx) / w + TREND_CAUTION);
    return { day: p.day, kg: round2((wy - slope * wx) / w) };
  });
}

/**
 * Kilos a week, negative when losing: the straight line that fits the last
 * four weeks best. Null when there isn't enough to go on, or when the latest
 * value is old news.
 */
export function kgPerWeek(points: WeightPoint[], today: string): number | null {
  const latest = points.at(-1);
  if (!latest || daysBetween(latest.day, today) > PACE_MIN_DAYS) return null;
  const from = addDays(latest.day, -PACE_WINDOW_DAYS);
  const recent = points.filter((p) => p.day >= from);
  if (recent.length < PACE_MIN_POINTS || daysBetween(recent[0]!.day, latest.day) < PACE_MIN_DAYS) return null;

  const x = recent.map((p) => daysBetween(from, p.day));
  const meanX = x.reduce((sum, v) => sum + v, 0) / x.length;
  const meanY = recent.reduce((sum, p) => sum + p.kg, 0) / recent.length;
  let above = 0;
  let below = 0;
  for (const [i, p] of recent.entries()) {
    above += (x[i]! - meanX) * (p.kg - meanY);
    below += (x[i]! - meanX) ** 2;
  }
  return round1((above / below) * 7);
}

/** The lowest goal for someone this tall, rounded up so it's never below the limit. */
export function lowestGoalKg(heightCm: number): number {
  return Math.ceil(LOWEST_BMI * (heightCm / 100) ** 2 * 10) / 10;
}

/** The first day a goal this far away can be reached without going too fast. */
export function earliestDay(fromKg: number, toKg: number, today: string): string {
  return addDays(today, Math.max(1, Math.ceil((Math.abs(toKg - fromKg) / MAX_KG_PER_WEEK) * 7)));
}

export interface GoalInput {
  targetKg: number;
  targetDay?: string | null;
}

/**
 * Refuses a goal that isn't healthy: below the lowest weight for the person's
 * height, or by a date that asks for too much too fast. The height is needed
 * only for losing weight.
 */
export function checkGoal(goal: GoalInput, currentKg: number, heightCm: number | null, today: string): void {
  if (Math.abs(goal.targetKg - currentKg) < 0.5) {
    throw new InvalidInputError(`That's where you are now. Your weight is about ${round1(currentKg)} kg`);
  }
  if (goal.targetKg < currentKg) {
    if (!heightCm) throw new InvalidInputError('Add your height first. It keeps the goal from going below a healthy weight');
    const lowest = lowestGoalKg(heightCm);
    if (goal.targetKg < lowest) {
      throw new InvalidInputError(
        `For someone ${heightCm} cm tall, ${lowest} kg is the lowest healthy goal. If you have a reason to go lower, plan it with a doctor`,
      );
    }
  }
  if (goal.targetDay) {
    if (goal.targetDay <= today) throw new InvalidInputError('Pick a date after today');
    const earliest = earliestDay(currentKg, goal.targetKg, today);
    if (goal.targetDay < earliest) {
      const date = DateTime.fromISO(earliest).toFormat('d LLLL yyyy');
      throw new InvalidInputError(`That's faster than ${MAX_KG_PER_WEEK} kg a week. The earliest healthy date is ${date}`);
    }
  }
}

export interface StoredGoal {
  targetKg: number;
  targetDay: string | null;
  startKg: number;
  startDay: string;
}

export interface GoalProgress extends StoredGoal {
  /** 0 to 100, from where they started to the goal. */
  percent: number;
  leftKg: number;
  reached: boolean;
  /** The day it's reached at the current pace. Null when it's steady, going the other way, or years off. */
  expectedDay: string | null;
  /**
   * With a date in mind: whether the current pace gets there in time. `late`
   * means it doesn't, and laterDay is a date that works at a healthy pace.
   */
  schedule: 'on_time' | 'late' | null;
  laterDay: string | null;
}

export function goalProgress(goal: StoredGoal, currentKg: number, perWeek: number | null, today: string): GoalProgress {
  const direction = Math.sign(goal.targetKg - goal.startKg);
  const left = round1(Math.max(0, (goal.targetKg - currentKg) * direction));
  const whole = Math.abs(goal.targetKg - goal.startKg);
  const reached = left === 0;
  const moving = perWeek !== null && Math.abs(perWeek) >= STEADY_KG_PER_WEEK && Math.sign(perWeek) === direction;
  const days = moving ? Math.ceil((left / Math.abs(perWeek)) * 7) : null;
  const expectedDay = !reached && days !== null && days <= 730 ? addDays(today, days) : null;

  let schedule: GoalProgress['schedule'] = null;
  let laterDay: string | null = null;
  if (goal.targetDay && !reached) {
    const passed = goal.targetDay <= today;
    // Without a pace yet there's nothing to judge, unless the day has passed.
    if (passed || perWeek !== null) schedule = !passed && expectedDay && expectedDay <= goal.targetDay ? 'on_time' : 'late';
    if (schedule === 'late') {
      const healthy = earliestDay(currentKg, goal.targetKg, today);
      const likely = expectedDay && expectedDay > healthy ? expectedDay : healthy;
      laterDay = likely > goal.targetDay ? likely : null;
    }
  }
  return {
    ...goal,
    percent: Math.round(Math.min(100, Math.max(0, ((whole - left) / whole) * 100))),
    leftKg: left,
    reached,
    expectedDay,
    schedule,
    laterDay,
  };
}

/** Losing faster than is healthy, over weeks rather than days: worth a word, planned or not. */
export const losingTooFast = (perWeek: number | null) => perWeek !== null && perWeek < -MAX_KG_PER_WEEK;
