import { DateTime } from 'luxon';
import { z } from 'zod';
import { workoutOn, type DoneExercise } from '../../api/fitness/fitness-actions.service.js';
import { MAX_PLAN_ITEMS, suggestSet, upNext, type ExerciseKind, type PlanItem, type SetValues } from '../../domain/fitness.js';
import { mondayOf } from '../../domain/kitchen.js';
import { addDays, todayIn } from '../../domain/schedule.js';
import { checkEntry, loadWeight, planGoal, type GoalChange, type WeightOverview } from '../../domain/weight-data.js';
import { MAX_KG_PER_WEEK, STEADY_KG_PER_WEEK, type WeightPoint } from '../../domain/weight.js';
import { dayWord, mentionsNumber, plain, readDay, shortDate } from '../words.js';
import { change, lookUp, ToolError, type Card, type Tool, type ToolContext } from './tool.js';

// What the Fitness specialist can look up and prepare: workouts, exercises,
// routines and weight. All of it is private to the person.

const LB = 0.45359237;
const one = (n: number) => String(Math.round(n * 10) / 10);
const kgText = (n: number) => `${Math.round(n * 100) / 100} kg`;

/** "8 x 60 kg, 8 x 60 kg", "12 reps", "5 km in 28 min". */
function setText(kind: ExerciseKind, s: SetValues): string {
  const minutes = s.durationSec ? `${one(s.durationSec / 60)} min` : null;
  switch (kind) {
    case 'weight_reps':
      return `${s.reps ?? 0} x ${kgText(s.weightKg ?? 0)}`;
    case 'bodyweight_reps':
      return `${s.reps ?? 0} reps${s.weightKg ? ` with ${kgText(s.weightKg)}` : ''}`;
    case 'duration':
      return s.durationSec && s.durationSec < 120 ? `${s.durationSec} s` : (minutes ?? '0 min');
    case 'distance_duration':
      return [s.distanceM ? `${Math.round(s.distanceM / 10) / 100} km` : null, minutes].filter(Boolean).join(' in ') || 'done';
  }
}

/** The same sets in fewer words: "3 sets of 8 at 60 kg" when they're all alike. */
function setsText(kind: ExerciseKind, sets: SetValues[]): string {
  const texts = sets.map((s) => setText(kind, s));
  if (sets.length < 2 || new Set(texts).size > 1) return texts.join(', ');
  const [first] = sets as [SetValues, ...SetValues[]];
  if (kind === 'weight_reps') return `${sets.length} sets of ${first.reps ?? 0} at ${kgText(first.weightKg ?? 0)}`;
  return `${sets.length} sets of ${texts[0]!.replace(' reps', '')}`;
}

interface Exercise {
  id: string;
  name: string;
  muscleGroup: string;
  equipment: string;
  kind: ExerciseKind;
}

/** Every exercise they can use, and how many workouts they did it in: the ones they do come first. */
const exercisesOf = ({ db, user }: ToolContext) =>
  db<(Exercise & { times: number })[]>`
    select e.id, e.name, e.muscle_group, e.equipment, e.kind, coalesce(d.times, 0)::int as times
    from exercises e
    left join (
      select s.exercise_id, count(distinct w.id) as times
      from workouts w join workout_sets s on s.workout_id = w.id
      where w.user_id = ${user.id} group by s.exercise_id
    ) d on d.exercise_id = e.id
    where e.owner_user_id is null or e.owner_user_id = ${user.id}
    order by times desc, e.muscle_group, e.name`;

// What people say when it could be several exercises, or a word that isn't in any name.
const USUALLY: Record<string, string> = {
  bench: 'barbell bench press',
  'bench press': 'barbell bench press',
  squat: 'barbell back squat',
  squats: 'barbell back squat',
  row: 'barbell row',
  rows: 'barbell row',
  curl: 'dumbbell curl',
  curls: 'dumbbell curl',
  ohp: 'overhead press',
  rdl: 'romanian deadlift',
  pullups: 'pull up',
  pushups: 'push up',
  chinups: 'chin up',
  run: 'outdoor run',
  ran: 'outdoor run',
  running: 'outdoor run',
  jog: 'outdoor run',
  jogging: 'outdoor run',
  cycling: 'stationary bike',
  bike: 'stationary bike',
  skipping: 'jump rope',
  rowing: 'rowing machine',
};

/** "lunges" and "lunge", "running" and "run": the same word. */
const stem = (word: string) =>
  word
    .replace(/(.)\1ing$|ing$/, '$1')
    .replace(/(?<!s)s$/, '')
    .replace(/e$/, '');

/** The exercise they mean: by name, else the one they usually do. When it still isn't clear, the message offers the closest names. */
function matchExercise(all: (Exercise & { times: number })[], name: string): Exercise {
  const wanted = plain(name);
  const exact = all.find((e) => plain(e.name) === wanted);
  if (exact) return exact;
  const words = wanted.split(' ').filter((w) => w.length > 1).map(stem);
  const hits = (e: Exercise) => {
    const parts = plain(e.name).split(' ').map(stem);
    return words.filter((w) => parts.includes(w)).length;
  };
  const complete = words.length > 0 ? all.filter((e) => hits(e) === words.length) : [];
  if (complete.length === 1) return complete[0]!;
  // `all` starts with what they do most, so the first of these is their usual one.
  if (complete.length > 1 && complete[0]!.times > complete[1]!.times) return complete[0]!;
  const usual = USUALLY[wanted] && all.find((e) => plain(e.name) === USUALLY[wanted]);
  if (usual) return usual;
  const close = complete.length > 0 ? complete : all.filter((e) => hits(e) > 0).sort((x, y) => hits(y) - hits(x));
  if (close.length > 0) throw new ToolError(`"${name}" could be ${close.slice(0, 5).map((e) => `"${e.name}"`).join(' or ')}. Use one of these names, or ask which one.`);
  throw new ToolError(`There is no exercise called "${name}". Use find_exercises to see what there is. They can add their own on the Fitness page.`);
}

/** Where the weight is and where it's going, in sentences a model can repeat. */
function weightWords(w: WeightOverview): string {
  if (!w.latest) return 'No weight logged yet.';
  const pace =
    w.perWeek === null
      ? 'There is not enough logged yet to say how fast it moves: that takes two weeks.'
      : Math.abs(w.perWeek) < STEADY_KG_PER_WEEK
        ? 'It is steady.'
        : `It is going ${w.perWeek < 0 ? 'down' : 'up'} ${one(Math.abs(w.perWeek))} kg a week.`;
  const parts = [`Weight now: ${one(w.trendKg!)} kg (the trend, which evens out daily ups and downs). Last on the scale: ${kgText(w.latest.kg)}, ${dayWord(w.latest.day, w.today)}.`, pace];
  if (w.losingTooFast) parts.push(`That is faster than the ${MAX_KG_PER_WEEK} kg a week doctors advise. If it isn't on purpose, they should see one.`);
  const g = w.goal;
  if (!g) parts.push('No goal set.');
  else if (g.reached) parts.push(`Goal: ${kgText(g.targetKg)}. Reached.`);
  else {
    parts.push(`Goal: ${kgText(g.targetKg)}${g.targetDay ? ` by ${shortDate(g.targetDay, w.today)}` : ''}. ${one(g.leftKg)} kg to go, ${g.percent}% of the way since ${shortDate(g.startDay, w.today)}.`);
    if (g.expectedDay) parts.push(`At this pace they get there around ${shortDate(g.expectedDay, w.today)}.`);
    if (g.schedule === 'late') parts.push(`That is too late for the date they picked${g.laterDay ? `; ${shortDate(g.laterDay, w.today)} is more realistic` : ''}.`);
  }
  return parts.join(' ');
}

interface WorkoutRow {
  id: string;
  title: string;
  day: string;
  open: boolean;
  exercise: string;
  kind: ExerciseKind;
  sets: SetValues[];
}

// ------------------------------------------------------------------ looking up

const overview = lookUp({
  name: 'fitness_overview',
  specialist: 'fitness',
  title: 'Look at training and weight',
  description: "Their training at a glance: workouts this week, the last few with their sets, their routines and which one is next, and their weight. Start here for questions about how it's going or what to do today.",
  input: z.object({}),
  async run(ctx) {
    const { db, user, today } = ctx;
    const monday = mondayOf(today);
    const [rows, [week], routines, weight] = await Promise.all([
      db<WorkoutRow[]>`
        select w.id, w.title, (w.started_at at time zone ${user.timezone})::date as day, w.ended_at is null as open, e.name as exercise, e.kind,
               json_agg(json_build_object('reps', s.reps, 'weightKg', s.weight_kg, 'durationSec', s.duration_sec, 'distanceM', s.distance_m) order by s.position) as sets
        from (select * from workouts where user_id = ${user.id} order by started_at desc limit 5) w
        join workout_sets s on s.workout_id = w.id
        join exercises e on e.id = s.exercise_id
        group by w.id, w.title, w.started_at, w.ended_at, e.name, e.kind
        order by w.started_at desc, min(s.position)`,
      db<{ workouts: number; kg: number }[]>`
        select count(distinct w.id)::int as workouts, coalesce(sum(coalesce(s.reps, 0) * coalesce(s.weight_kg, 0)), 0)::float8 as kg
        from workouts w join workout_sets s on s.workout_id = w.id
        where w.user_id = ${user.id} and w.started_at >= (${monday}::date::timestamp at time zone ${user.timezone})`,
      db<{ id: string; name: string; lastDone: Date | null; exercises: string[] }[]>`
        select r.id, r.name,
               (select max(w.started_at) from workouts w where w.routine_id = r.id and exists (select 1 from workout_sets s where s.workout_id = w.id)) as last_done,
               (select coalesce(array_agg(e.name || ' ' || x.sets || case when x.reps is null then ' sets' else 'x' || x.reps end order by x.position), '{}')
                from routine_exercises x join exercises e on e.id = x.exercise_id where x.routine_id = r.id) as exercises
        from routines r where r.user_id = ${user.id} order by r.created_at`,
      loadWeight(db, user.id, today),
    ]);
    const parts = [`This week (since Monday): ${week!.workouts} ${week!.workouts === 1 ? 'workout' : 'workouts'}, ${Math.round(week!.kg)} kg lifted.`];
    const workouts = [...new Map(rows.map((r) => [r.id, r])).values()];
    if (workouts.length === 0) parts.push('No workouts logged yet.');
    else {
      parts.push('Last workouts:');
      for (const w of workouts) {
        const lines = rows.filter((r) => r.id === w.id).map((r) => `${r.exercise}: ${setsText(r.kind, r.sets)}`);
        parts.push(`- ${w.title}, ${dayWord(w.day, today)}${w.open ? ' (still in progress)' : ''}. ${lines.join('; ')}`);
      }
    }
    if (routines.length > 0) {
      const next = upNext(routines);
      parts.push('Routines:');
      for (const r of routines) {
        const last = r.lastDone ? `last done ${dayWord(DateTime.fromJSDate(r.lastDone, { zone: user.timezone }).toISODate()!, today)}` : 'never done';
        parts.push(`- ${r.name}${r.id === next ? ' (up next)' : ''}, ${last}. ${r.exercises.join(', ')}`);
      }
    }
    parts.push(weightWords(weight));
    return parts.join('\n');
  },
});

const exerciseHistory = lookUp({
  name: 'exercise_history',
  specialist: 'fitness',
  title: 'Look at an exercise',
  description: 'One exercise: their records, the last sessions, whether it is going up, and what to try next time.',
  input: z.object({ exercise: z.string().describe('Like bench press') }),
  async run(ctx, { exercise }) {
    const { db, user, today } = ctx;
    const e = matchExercise(await exercisesOf(ctx), exercise);
    const sessions = await db<{ day: string; sets: SetValues[]; oneRepMax: number | null }[]>`
      select (w.started_at at time zone ${user.timezone})::date as day,
             json_agg(json_build_object('reps', s.reps, 'weightKg', s.weight_kg, 'durationSec', s.duration_sec, 'distanceM', s.distance_m) order by s.position) as sets,
             max(case when s.reps between 1 and 12 and s.weight_kg > 0 then s.weight_kg * (1 + s.reps / 30.0) end) as one_rep_max
      from workout_sets s join workouts w on w.id = s.workout_id
      where w.user_id = ${user.id} and s.exercise_id = ${e.id}
      group by w.id, w.started_at order by w.started_at desc limit 60`;
    if (sessions.length === 0) return `${e.name} (${e.muscleGroup}, ${e.equipment}): never done yet.`;
    const all = sessions.flatMap((s) => s.sets);
    const best = (pick: (s: SetValues) => number | null) => Math.max(0, ...all.map((s) => pick(s) ?? 0));
    const records = {
      weight_reps: [`heaviest ${kgText(best((s) => s.weightKg))}`, `best estimated 1-rep max ${one(Math.max(0, ...sessions.map((s) => s.oneRepMax ?? 0)))} kg`],
      bodyweight_reps: [`most reps ${best((s) => s.reps)}`],
      duration: [`longest ${one(best((s) => s.durationSec) / 60)} min`],
      distance_duration: [`furthest ${Math.round(best((s) => s.distanceM) / 10) / 100} km`],
    }[e.kind];
    const [target] = await db<{ sets: number; reps: number | null }[]>`
      select x.sets, x.reps from routine_exercises x join routines r on r.id = x.routine_id
      where r.user_id = ${user.id} and x.exercise_id = ${e.id} order by r.created_at limit 1`;
    const next = suggestSet(e.kind, target ?? null, [], sessions[0]!.sets);
    const nextText = setText(e.kind, next);
    const first = sessions.at(-1)!;
    const trend =
      e.kind === 'weight_reps' && sessions.length >= 3 && sessions[0]!.oneRepMax && first.oneRepMax
        ? `Estimated 1-rep max: from ${one(first.oneRepMax)} kg on ${shortDate(first.day, today)} to ${one(sessions[0]!.oneRepMax)} kg last time.`
        : null;
    return [
      `${e.name} (${e.muscleGroup}, ${e.equipment}). Records: ${records.join(', ')}.`,
      trend,
      `Last sessions:\n${sessions.slice(0, 5).map((s) => `- ${dayWord(s.day, today)}: ${setsText(e.kind, s.sets)}`).join('\n')}`,
      `Next time: ${nextText}${next.up ? ', a step heavier, because every set hit its reps last time' : ''}.`,
    ]
      .filter(Boolean)
      .join('\n');
  },
});

const weightHistory = lookUp({
  name: 'weight_history',
  specialist: 'fitness',
  title: 'Look at body weight',
  description: 'Their body weight: where it is, how fast it moves, the goal, and the values over a period.',
  input: z.object({ days: z.number().int().min(1).max(3650).describe('How many days back. 30 unless they said otherwise').optional() }),
  async run(ctx, { days = 30 }) {
    const w = await loadWeight(ctx.db, ctx.user.id, ctx.today);
    if (!w.latest) return 'No weight logged yet.';
    const from = addDays(ctx.today, -days);
    const recent = w.entries.map((e, i) => ({ ...e, trend: w.trend[i]!.kg })).filter((e) => e.day >= from);
    const parts = [weightWords(w)];
    if (recent.length >= 2) {
      const change = recent.at(-1)!.trend - recent[0]!.trend;
      const values = recent.map((e) => e.kg);
      parts.push(
        `In the last ${days} days: the trend went from ${one(recent[0]!.trend)} to ${one(recent.at(-1)!.trend)} kg, ${Math.abs(change) < 0.05 ? 'no change' : `${change < 0 ? 'down' : 'up'} ${one(Math.abs(change))} kg`}. Lowest on the scale ${kgText(Math.min(...values))}, highest ${kgText(Math.max(...values))}, ${recent.length} values.`,
      );
    }
    parts.push(`Latest values: ${w.entries.slice(-7).reverse().map((e) => `${dayWord(e.day, ctx.today)} ${kgText(e.kg)}`).join(', ')}.`);
    return parts.join('\n');
  },
});

const findExercises = lookUp({
  name: 'find_exercises',
  specialist: 'fitness',
  title: 'Find exercises',
  description: 'Exercises in Rhythm for a muscle group, a piece of equipment or a name. Use it before making a routine: only exercises that exist can go in one.',
  input: z.object({ words: z.string().describe('Like chest, dumbbell, legs or pull') }),
  async run(ctx, { words }) {
    const all = await exercisesOf(ctx);
    const wanted = plain(words).split(' ').filter((w) => w.length > 1);
    const hits = (e: Exercise) => wanted.filter((w) => plain(`${e.name} ${e.muscleGroup} ${e.equipment}`).includes(w.replace(/s$/, ''))).length;
    const found = all.filter((e) => hits(e) > 0).sort((a, b) => hits(b) - hits(a));
    if (found.length === 0) return `Nothing for "${words}". Muscle groups: ${[...new Set(all.map((e) => e.muscleGroup))].join(', ')}. Equipment: ${[...new Set(all.map((e) => e.equipment))].join(', ')}.`;
    return found.slice(0, 20).map((e) => `- ${e.name} (${e.muscleGroup}, ${e.equipment})`).join('\n');
  },
});

// ------------------------------------------------------------------ preparing changes

const toKg = (value: number, unit?: string) => (unit === 'lb' ? value * LB : value);

/** Said "72", heard "7.2" or "720": more than a tenth away from the trend is worth a second look. */
const unlikely = (kg: number, w: WeightOverview) => w.trendKg !== null && Math.abs(kg - w.trendKg) > w.trendKg * 0.1;

const logWeight = change<z.ZodObject, WeightPoint>({
  name: 'log_weight',
  specialist: 'fitness',
  title: 'Prepare to log a weight',
  description: 'Prepares to log their body weight for a day.',
  input: z.object({
    weight: z.number().positive().describe('The number they said'),
    unit: z.enum(['kg', 'lb']).describe('kg unless they said pounds').optional(),
    day: z.string().describe('Leave out for today').optional(),
  }),
  async prepare(ctx, raw) {
    const input = raw as { weight: number; unit?: 'kg' | 'lb'; day?: string };
    const day = input.day ? readDay(input.day, ctx.today, 'back') : ctx.today;
    if (!day) throw new ToolError(`"${input.day}" isn't a day. Give a date like ${ctx.today}, or a word like yesterday.`);
    if (!mentionsNumber(ctx.said, input.weight)) throw new ToolError(`They never said ${input.weight}. Use the number they wrote, or ask for it.`);
    const entry = checkEntry({ day, kg: toKg(input.weight, input.unit) }, ctx.today);
    const w = await loadWeight(ctx.db, ctx.user.id, ctx.today);
    const existing = w.entries.find((e) => e.day === day);
    return {
      payload: entry,
      card: {
        title: 'Log weight',
        lines: [
          { label: 'Weight', value: kgText(entry.kg), ...(existing && { before: kgText(existing.kg) }) },
          { label: 'Day', value: shortDate(day, ctx.today) },
        ],
        ...(unlikely(entry.kg, w) && { note: `That's far from the ${one(w.trendKg!)} kg you were at. Check the number.` }),
      },
      about: `weight:${day}`,
    };
  },
  async apply(ctx, entry) {
    await ctx.fitnessActions.logWeight(ctx.user, entry);
    return { href: '/fitness/weight' };
  },
});

const setWeightGoal = change<z.ZodObject, GoalChange | { remove: true }>({
  name: 'set_weight_goal',
  specialist: 'fitness',
  title: 'Prepare a weight goal',
  description: 'Prepares a goal for their body weight, or prepares to remove it. Unhealthy goals are refused; then say why, and what is possible.',
  input: z.object({
    weight: z.number().positive().describe('The goal').optional(),
    unit: z.enum(['kg', 'lb']).describe('kg unless they said pounds').optional(),
    by: z.string().describe('The day they want to be there, if they named one').optional(),
    height_cm: z.number().describe('Their height, only if they said it').optional(),
    remove: z.boolean().describe('true to remove the goal').optional(),
  }),
  async prepare(ctx, raw) {
    const input = raw as { weight?: number; unit?: 'kg' | 'lb'; by?: string; height_cm?: number; remove?: boolean };
    const w = await loadWeight(ctx.db, ctx.user.id, ctx.today);
    if (input.remove) {
      if (!w.goal) throw new ToolError('They have no weight goal.');
      return { payload: { remove: true }, card: { title: 'Remove weight goal', lines: [{ label: 'Goal', value: kgText(w.goal.targetKg) }] }, about: 'weight_goal' };
    }
    if (input.weight === undefined) return { question: 'What weight do you want to get to?' };
    if (!w.latest) return { question: 'What do you weigh now? The goal needs a starting point, so log that first.' };
    const targetDay = input.by ? readDay(input.by, ctx.today) : null;
    if (input.by && !targetDay) throw new ToolError(`"${input.by}" isn't a day. Give a date like ${addDays(ctx.today, 90)}.`);
    const heightCm = input.height_cm ?? null;
    if (heightCm !== null && !(heightCm >= 100 && heightCm <= 250)) throw new ToolError('The height has to be in centimetres, like 172.');
    const targetKg = toKg(input.weight, input.unit);
    if (targetKg < w.trendKg! && !w.heightCm && !heightCm) return { question: 'How tall are you, in centimetres? It keeps the goal from going below a healthy weight.' };
    const goal: GoalChange = { targetKg, targetDay, heightCm: heightCm === null ? null : Math.round(heightCm) };
    const plan = await planGoal(ctx.db, ctx.user.id, goal, ctx.today);
    return {
      payload: { ...goal, targetKg: plan.targetKg },
      card: {
        title: 'Weight goal',
        lines: [
          { label: 'Goal', value: kgText(plan.targetKg), ...(w.goal && { before: kgText(w.goal.targetKg) }) },
          { label: 'From', value: `${one(plan.startKg)} kg now` },
          { label: 'By', value: targetDay ? shortDate(targetDay, ctx.today) : 'No date, at your own pace' },
          ...(goal.heightCm ? [{ label: 'Height', value: `${goal.heightCm} cm` }] : []),
        ],
      },
      about: 'weight_goal',
    };
  },
  async apply(ctx, goal) {
    if ('remove' in goal) await ctx.fitnessActions.removeWeightGoal(ctx.user);
    else await ctx.fitnessActions.setWeightGoal(ctx.user, goal);
    return { href: '/fitness/weight' };
  },
});

const logWorkout = change<z.ZodObject, { day: string; title: string | null; exercises: DoneExercise[] }>({
  name: 'log_workout',
  specialist: 'fitness',
  title: 'Prepare to log a workout',
  description: 'Prepares to log exercise they say they did, like "3 sets of 8 bench press at 60 kg" or "ran 5 km in 28 minutes".',
  input: z.object({
    exercises: z
      .array(
        z.object({
          exercise: z.string().describe('Like bench press or running'),
          sets: z.number().int().min(1).max(20).describe('How many sets. 1 for a run').optional(),
          reps: z.number().int().min(1).max(1000).describe('Repetitions in each set').optional(),
          weight: z.number().min(0).max(1000).describe('The weight they lifted').optional(),
          unit: z.enum(['kg', 'lb']).optional(),
          minutes: z.number().min(0).max(1440).optional(),
          km: z.number().min(0).max(500).optional(),
        }),
      )
      .min(1)
      .max(12),
    day: z.string().describe('Leave out for today').optional(),
    title: z.string().max(60).describe('A name for the workout, if they gave one').optional(),
  }),
  async prepare(ctx, raw) {
    const input = raw as {
      exercises: { exercise: string; sets?: number; reps?: number; weight?: number; unit?: 'kg' | 'lb'; minutes?: number; km?: number }[];
      day?: string;
      title?: string;
    };
    const day = input.day ? readDay(input.day, ctx.today, 'back') : ctx.today;
    if (!day) throw new ToolError(`"${input.day}" isn't a day. Give a date like ${ctx.today}, or a word like yesterday.`);
    if (day > ctx.today) throw new ToolError(`${shortDate(day, ctx.today)} hasn't happened yet.`);
    const all = await exercisesOf(ctx);
    const exercises: DoneExercise[] = [];
    const lines: Card['lines'] = [];
    for (const said of input.exercises) {
      const e = matchExercise(all, said.exercise);
      const set: SetValues = {
        reps: said.reps ?? null,
        weightKg: said.weight === undefined ? null : Math.round(toKg(said.weight, said.unit) * 100) / 100,
        durationSec: said.minutes ? Math.round(said.minutes * 60) : null,
        distanceM: said.km ? Math.round(said.km * 1000) : null,
      };
      if ((e.kind === 'weight_reps' || e.kind === 'bodyweight_reps') && !set.reps) return { question: `How many reps of ${e.name.toLowerCase()} did you do in each set?` };
      if (e.kind === 'weight_reps' && set.weightKg === null) return { question: `What weight did you use for ${e.name.toLowerCase()}?` };
      if (e.kind === 'duration' && !set.durationSec) return { question: `How long did you do ${e.name.toLowerCase()} for?` };
      if (e.kind === 'distance_duration' && !set.distanceM && !set.durationSec) return { question: `How far or how long was the ${e.name.toLowerCase()}?` };
      const sets = Array.from({ length: said.sets ?? 1 }, () => set);
      exercises.push({ exerciseId: e.id, sets });
      lines.push({ label: e.name, value: setsText(e.kind, sets) });
    }
    const joins = await workoutOn(ctx.db, ctx.user, day);
    return {
      payload: { day, title: joins ? null : (input.title?.trim() ?? null), exercises },
      card: {
        title: 'Log workout',
        lines: [...lines, { label: 'Day', value: shortDate(day, ctx.today) }],
        ...(joins && { note: `Added to your "${joins.title}" of that day.` }),
      },
      about: `workout:${day}:${exercises.map((e) => e.exerciseId).join()}`,
    };
  },
  async apply(ctx, done) {
    const { workoutId } = await ctx.fitnessActions.logWorkout(ctx.user, done);
    return { href: `/fitness/workouts/${workoutId}` };
  },
});

const saveRoutine = change<z.ZodObject, { routineId: string | null; name: string; exercises: PlanItem[] }>({
  name: 'save_routine',
  specialist: 'fitness',
  title: 'Prepare a routine',
  description: 'Prepares a routine, a workout they repeat like Push day, or new exercises for one they have. Look the exercises up with find_exercises first.',
  input: z.object({
    name: z.string().min(1).max(60).describe('Like Push day'),
    exercises: z
      .array(
        z.object({
          exercise: z.string().describe('A name from find_exercises'),
          sets: z.number().int().min(1).max(20).optional(),
          reps: z.number().int().min(1).max(100).optional(),
        }),
      )
      .min(1)
      .max(12)
      .describe('In the order they do them'),
  }),
  async prepare(ctx, raw) {
    const input = raw as { name: string; exercises: { exercise: string; sets?: number; reps?: number }[] };
    const all = await exercisesOf(ctx);
    const name = input.name.trim();
    const [existing] = await ctx.db<{ id: string; name: string }[]>`select id, name from routines where user_id = ${ctx.user.id} and lower(name) = lower(${name})`;
    const items: PlanItem[] = [];
    const lines: Card['lines'] = [{ label: 'Name', value: existing?.name ?? name }];
    for (const said of input.exercises.slice(0, MAX_PLAN_ITEMS)) {
      const e = matchExercise(all, said.exercise);
      if (items.some((i) => i.exerciseId === e.id)) continue;
      const counted = e.kind === 'weight_reps' || e.kind === 'bodyweight_reps';
      const item = { exerciseId: e.id, sets: said.sets ?? (counted ? 3 : 1), reps: counted ? (said.reps ?? 10) : null };
      items.push(item);
      lines.push({ label: e.name, value: item.reps ? `${item.sets} sets of ${item.reps}` : `${item.sets} ${item.sets === 1 ? 'set' : 'sets'}` });
    }
    return {
      payload: { routineId: existing?.id ?? null, name: existing?.name ?? name, exercises: items },
      card: { title: existing ? 'Change routine' : 'New routine', lines, ...(existing && { note: 'This replaces the exercises it has now.' }) },
      about: `routine:${plain(name)}`,
    };
  },
  async apply(ctx, { routineId, name, exercises }) {
    if (routineId) await ctx.fitnessActions.updateRoutine(ctx.user, routineId, { exercises });
    else await ctx.fitnessActions.createRoutine(ctx.user, { name, exercises });
    return { href: '/fitness' };
  },
});

export const fitnessTools: Tool[] = [overview, exerciseHistory, weightHistory, findExercises, logWeight, setWeightGoal, logWorkout, saveRoutine];
