// Workout rules: what a routine or a past workout plans, which exercises a
// workout page shows, and what to fill in for the next set. Pure functions,
// so they're easy to test.

export type ExerciseKind = 'weight_reps' | 'bodyweight_reps' | 'duration' | 'distance_duration';

/** One exercise of a plan: how many sets, and the reps to aim for (none for timed exercises). */
export interface PlanItem {
  exerciseId: string;
  sets: number;
  reps: number | null;
}

export interface SetValues {
  reps: number | null;
  weightKg: number | null;
  durationSec: number | null;
  distanceM: number | null;
}

/** How much heavier to suggest after a session where every set hit its reps. */
export const WEIGHT_STEP_KG = 2.5;
/** Suggested weights land on what plates and dumbbells come in: steps of 1.25 kg. */
export const WEIGHT_GRID_KG = 1.25;
export const MAX_PLAN_ITEMS = 30;

/** The reps done most often; on a tie, the higher number. */
export function commonReps(sets: { reps: number | null }[]): number | null {
  const counts = new Map<number, number>();
  for (const s of sets) if (s.reps != null && s.reps > 0) counts.set(s.reps, (counts.get(s.reps) ?? 0) + 1);
  let best: number | null = null;
  for (const [reps, count] of counts) {
    if (best === null || count > counts.get(best)! || (count === counts.get(best)! && reps > best)) best = reps;
  }
  return best;
}

/**
 * A plan from what was done, for "repeat this workout" and "save as a
 * routine": exercises in the order they were first done, how many sets each,
 * and the reps done most often.
 */
export function planFromSets(sets: ({ exerciseId: string } & Pick<SetValues, 'reps'>)[]): PlanItem[] {
  const order: string[] = [];
  const byExercise = new Map<string, { reps: number | null }[]>();
  for (const s of sets) {
    if (!byExercise.has(s.exerciseId)) {
      order.push(s.exerciseId);
      byExercise.set(s.exerciseId, []);
    }
    byExercise.get(s.exerciseId)!.push(s);
  }
  return order.slice(0, MAX_PLAN_ITEMS).map((exerciseId) => {
    const done = byExercise.get(exerciseId)!;
    return { exerciseId, sets: Math.min(done.length, 20), reps: commonReps(done) };
  });
}

/**
 * The exercises a workout page shows, in order: the plan first, then
 * anything logged that wasn't planned, in the order it was first logged.
 */
export function workoutExercises(plan: PlanItem[], loggedInOrder: string[]): { exerciseId: string; target: { sets: number; reps: number | null } | null }[] {
  const planned = new Set(plan.map((p) => p.exerciseId));
  const extra = [...new Set(loggedInOrder)].filter((id) => !planned.has(id));
  return [...plan.map((p) => ({ exerciseId: p.exerciseId, target: { sets: p.sets, reps: p.reps } })), ...extra.map((exerciseId) => ({ exerciseId, target: null }))];
}

export interface Suggestion extends SetValues {
  /** True when it's a step heavier than last time, because every set hit its reps. */
  up: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const max = (values: (number | null)[]) => values.reduce<number | null>((m, v) => (v != null && (m === null || v > m) ? v : m), null);

/**
 * What to fill in for the next set, so logging it is one tap:
 * - after a set in this workout, the same again;
 * - otherwise last time's working weight, and a step heavier if every set
 *   last time reached the target reps;
 * - with no history, just the target reps.
 */
export function suggestSet(
  kind: ExerciseKind,
  target: { sets: number; reps: number | null } | null,
  done: SetValues[],
  last: SetValues[] | null,
): Suggestion {
  const empty: Suggestion = { reps: null, weightKg: null, durationSec: null, distanceM: null, up: false };
  if (done.length > 0) {
    const previous = done.at(-1)!;
    return { reps: previous.reps, weightKg: previous.weightKg, durationSec: previous.durationSec, distanceM: previous.distanceM, up: false };
  }
  if (!last || last.length === 0) return { ...empty, reps: kind === 'weight_reps' || kind === 'bodyweight_reps' ? (target?.reps ?? null) : null };

  switch (kind) {
    case 'weight_reps': {
      const working = max(last.map((s) => s.weightKg));
      const reps = target?.reps ?? commonReps(last);
      const hitAll = target?.reps != null && working != null && working > 0 && last.every((s) => (s.reps ?? 0) >= target.reps!);
      const heavier = working == null ? null : round2(Math.round((working + WEIGHT_STEP_KG) / WEIGHT_GRID_KG) * WEIGHT_GRID_KG);
      return { ...empty, reps, weightKg: hitAll ? heavier : working, up: hitAll };
    }
    case 'bodyweight_reps': {
      // Bodyweight goes up a rep at a time rather than in kilos.
      const top = max(last.map((s) => s.reps));
      const hitAll = target?.reps != null && last.every((s) => (s.reps ?? 0) >= target.reps!);
      return { ...empty, reps: hitAll && top != null ? top + 1 : (target?.reps ?? top), weightKg: max(last.map((s) => s.weightKg)), up: hitAll };
    }
    case 'duration':
      return { ...empty, durationSec: max(last.map((s) => s.durationSec)) };
    case 'distance_duration': {
      const longest = [...last].sort((a, b) => (b.distanceM ?? 0) - (a.distanceM ?? 0))[0]!;
      return { ...empty, distanceM: longest.distanceM, durationSec: longest.durationSec };
    }
  }
}

/**
 * When a finished workout ended: now, unless the last set was over an hour
 * ago (someone finishing yesterday's workout this morning), then that set.
 */
export function finishedAt(now: Date, lastSetAt: Date | null): Date {
  if (lastSetAt && now.getTime() - lastSetAt.getTime() > 60 * 60_000) return lastSetAt;
  return now;
}

/**
 * The routine to suggest next in a rotation (push, pull, legs): the one not
 * done for the longest, and one never done before any other. Needs at least
 * two routines to mean anything.
 */
export function upNext(routines: { id: string; lastDone: Date | null }[]): string | null {
  if (routines.length < 2) return null;
  let pick = routines[0]!;
  for (const r of routines) {
    if (pick.lastDone === null) break;
    if (r.lastDone === null || r.lastDone < pick.lastDone) pick = r;
  }
  return pick.id;
}
