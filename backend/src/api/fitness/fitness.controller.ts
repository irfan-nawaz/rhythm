import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { isUniqueViolation, type Sql } from '../../db.js';
import { DateTime } from 'luxon';
import { autoComplete } from '../../domain/auto-complete.js';
import {
  finishedAt,
  MAX_PLAN_ITEMS,
  planFromSets,
  suggestSet,
  upNext,
  workoutExercises,
  type ExerciseKind,
  type PlanItem,
  type SetValues,
} from '../../domain/fitness.js';
import { CacheService, SQL } from '../../infra.module.js';
import { CurrentUser } from '../common/auth.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { uuid } from '../common/validation.js';
import { LiveService } from '../live/live.js';

const exerciseBody = z.object({
  name: z.string().trim().min(1).max(80),
  muscleGroup: z.string().trim().min(1).max(40),
  equipment: z.string().trim().min(1).max(40),
  kind: z.enum(['weight_reps', 'bodyweight_reps', 'duration', 'distance_duration']),
});

const setFields = z.object({
  reps: z.number().int().min(0).max(1000).nullish(),
  weightKg: z.number().min(0).max(1000).nullish(),
  durationSec: z.number().int().min(0).max(86_400).nullish(),
  distanceM: z.number().int().min(0).max(500_000).nullish(),
  rpe: z.number().min(1).max(10).nullish(),
});
const setBody = setFields.extend({ exerciseId: z.uuid() });

const planItem = z.object({
  exerciseId: z.uuid(),
  sets: z.number().int().min(1).max(20),
  reps: z.number().int().min(1).max(100).nullable(),
});
const plan = z.array(planItem).max(MAX_PLAN_ITEMS);
// Start from scratch with a name, from a routine, or by repeating a past workout.
const workoutBody = z
  .object({ title: z.string().trim().min(1).max(80).optional(), routineId: z.uuid().optional(), repeatOf: z.uuid().optional() })
  .default({});
const workoutPatch = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  notes: z.string().max(2000).nullish(),
  finished: z.literal(true).optional(),
  /** Exercises to do, with targets: adding one shows its card before any set is logged. */
  plan: plan.optional(),
});
const routineFields = {
  name: z.string().trim().min(1).max(60),
  emoji: z.string().trim().max(16).nullish(),
  exercises: plan,
};
const routineBody = z.object({ ...routineFields, exercises: plan.default([]), fromWorkoutId: z.uuid().optional() });
const routinePatch = z.object(routineFields).partial();
const searchQuery = z.object({ q: z.string().max(80).optional() });
const limitQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });

interface Exercise {
  id: string;
  name: string;
  muscleGroup: string;
  equipment: string;
  kind: string;
  custom: boolean;
}

@Controller('api')
export class FitnessController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly cache: CacheService,
    private readonly live: LiveService,
  ) {}

  private async requireWorkout(userId: string, workoutId: string) {
    const [workout] = await this.sql`select * from workouts where id = ${workoutId} and user_id = ${userId}`;
    if (!workout) throw notFound('Workout');
    return workout;
  }

  private async requireRoutine(userId: string, routineId: string) {
    const [routine] = await this.sql<{ id: string; name: string }[]>`select id, name from routines where id = ${routineId} and user_id = ${userId}`;
    if (!routine) throw notFound('Routine');
    const exercises = await this.sql<PlanItem[]>`
      select exercise_id, sets, reps from routine_exercises where routine_id = ${routineId} order by position`;
    return { ...routine, exercises };
  }

  /** Every exercise in a plan must be one this person can use: the catalogue's or their own. */
  private async checkPlan(userId: string, items: PlanItem[]) {
    const ids = [...new Set(items.map((i) => i.exerciseId))];
    if (ids.length === 0) return;
    const found = await this.sql`
      select id from exercises where id in ${this.sql(ids)} and (owner_user_id is null or owner_user_id = ${userId})`;
    if (found.length !== ids.length) throw badRequest('Unknown exercise');
  }

  /**
   * For each exercise, the sets done the last time it was done, in an
   * earlier workout. Each lookup walks the person's own workouts newest
   * first and stops at the first match, so it stays cheap however many
   * people do bench press.
   */
  private async lastTime(userId: string, workoutId: string, before: Date, ids: string[]) {
    if (ids.length === 0) return new Map<string, { workoutId: string; startedAt: Date; sets: SetValues[] }>();
    const rows = await this.sql<{ exerciseId: string; workoutId: string; startedAt: Date; sets: SetValues[] }[]>`
      select e.exercise_id, prev.id as workout_id, prev.started_at,
             (select json_agg(json_build_object('reps', s.reps, 'weightKg', s.weight_kg, 'durationSec', s.duration_sec, 'distanceM', s.distance_m)
                              order by s.position)
              from workout_sets s where s.workout_id = prev.id and s.exercise_id = e.exercise_id) as sets
      from unnest(${ids}::uuid[]) as e(exercise_id)
      cross join lateral (
        select w.id, w.started_at from workouts w
        where w.user_id = ${userId} and w.id <> ${workoutId} and w.started_at < ${before}
          and exists (select 1 from workout_sets s where s.workout_id = w.id and s.exercise_id = e.exercise_id)
        order by w.started_at desc
        limit 1
      ) prev`;
    return new Map(rows.map((r) => [r.exerciseId, { workoutId: r.workoutId, startedAt: r.startedAt, sets: r.sets }]));
  }

  private async requireExercise(userId: string, exerciseId: string) {
    const [exercise] = await this.sql`
      select id, name, muscle_group, equipment, kind from exercises
      where id = ${exerciseId} and (owner_user_id is null or owner_user_id = ${userId})`;
    if (!exercise) throw badRequest('Unknown exercise');
    return exercise;
  }

  /** The catalog is the same for everyone and rarely changes, so it's cached for an hour. */
  @Get('exercises')
  async exercises(@CurrentUser() user: SessionUser, @Query({ schema: searchQuery }) query: z.infer<typeof searchQuery>) {
    const catalog = await this.cache.cached<Exercise[]>('exercises:catalog', 3600, () =>
      this.sql<Exercise[]>`
        select id, name, muscle_group, equipment, kind, false as custom
        from exercises where owner_user_id is null order by muscle_group, name`,
    );
    const mine = await this.sql<Exercise[]>`
      select id, name, muscle_group, equipment, kind, true as custom
      from exercises where owner_user_id = ${user.id} order by name`;
    const needle = query.q?.trim().toLowerCase();
    const all = [...mine, ...catalog];
    const exercises = needle
      ? all.filter((e) => e.name.toLowerCase().includes(needle) || e.muscleGroup.toLowerCase().includes(needle))
      : all;
    return { exercises };
  }

  @Post('exercises')
  async createExercise(@CurrentUser() user: SessionUser, @Body({ schema: exerciseBody }) body: z.infer<typeof exerciseBody>) {
    const [exercise] = await this.sql`
      insert into exercises (owner_user_id, name, muscle_group, equipment, kind)
      values (${user.id}, ${body.name}, ${body.muscleGroup}, ${body.equipment}, ${body.kind})
      returning id, name, muscle_group, equipment, kind, true as custom`;
    return { exercise };
  }

  /** Per-workout bests for one exercise, newest first, plus all-time records. */
  @Get('exercises/:id/progress')
  async progress(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const exercise = await this.requireExercise(user.id, id);
    const sessions = await this.sql`
      select w.id as workout_id, w.started_at, count(*)::int as sets,
             max(s.weight_kg) as top_weight_kg,
             max(case when s.reps between 1 and 12 and s.weight_kg > 0
                      then s.weight_kg * (1 + s.reps / 30.0) end) as est_one_rep_max_kg,
             sum(coalesce(s.reps, 0) * coalesce(s.weight_kg, 0)) as volume_kg,
             max(s.reps) as top_reps, max(s.duration_sec) as top_duration_sec, max(s.distance_m) as top_distance_m
      from workout_sets s
      join workouts w on w.id = s.workout_id
      where w.user_id = ${user.id} and s.exercise_id = ${id}
      group by w.id, w.started_at
      order by w.started_at desc
      limit 50`;
    const best = (key: string) =>
      sessions.reduce<number | null>((max, s) => (s[key] != null && (max === null || s[key] > max) ? s[key] : max), null);
    return {
      exercise,
      sessions,
      records: {
        topWeightKg: best('topWeightKg'),
        estOneRepMaxKg: best('estOneRepMaxKg'),
        topReps: best('topReps'),
        topDurationSec: best('topDurationSec'),
        topDistanceM: best('topDistanceM'),
      },
    };
  }

  @Get('workouts')
  async workouts(@CurrentUser() user: SessionUser, @Query({ schema: limitQuery }) query: z.infer<typeof limitQuery>) {
    const workouts = await this.sql`
      select w.id, w.title, w.notes, w.started_at, w.ended_at, w.routine_id,
             count(s.id)::int as set_count,
             coalesce(sum(coalesce(s.reps, 0) * coalesce(s.weight_kg, 0)), 0)::float8 as volume_kg,
             coalesce(array_agg(distinct e.name) filter (where e.name is not null), '{}') as exercises
      from workouts w
      left join workout_sets s on s.workout_id = w.id
      left join exercises e on e.id = s.exercise_id
      where w.user_id = ${user.id}
      group by w.id
      order by w.started_at desc
      limit ${query.limit}`;
    return { workouts };
  }

  /**
   * Start a workout. There's only ever one in progress: an empty one left
   * from an earlier tap is reused, and one with sets is finished at its last
   * set. Two taps racing each other meet at the unique index and get the
   * same workout back.
   */
  @Post('workouts')
  async startWorkout(@CurrentUser() user: SessionUser, @Body({ schema: workoutBody }) body: z.infer<typeof workoutBody>) {
    let title = body.title ?? 'Workout';
    let routineId: string | null = null;
    let items: PlanItem[] = [];
    if (body.routineId) {
      const routine = await this.requireRoutine(user.id, body.routineId);
      title = body.title ?? routine.name;
      routineId = routine.id;
      items = routine.exercises;
    } else if (body.repeatOf) {
      const past = await this.requireWorkout(user.id, body.repeatOf);
      const sets = await this.sql<{ exerciseId: string; reps: number | null }[]>`
        select exercise_id, reps from workout_sets where workout_id = ${past.id} order by position`;
      title = body.title ?? past.title;
      routineId = past.routineId ?? null;
      items = sets.length > 0 ? planFromSets(sets) : (past.plan as PlanItem[]);
    }

    let finished: { id: string; title: string } | null = null;
    const workout = await this.sql.begin(async (tx) => {
      const [open] = await tx<{ id: string; title: string; lastSetAt: Date | null }[]>`
        select w.id, w.title, (select max(s.created_at) from workout_sets s where s.workout_id = w.id) as last_set_at
        from workouts w where w.user_id = ${user.id} and w.ended_at is null
        for update`;
      if (open?.lastSetAt) {
        await tx`update workouts set ended_at = ${finishedAt(new Date(), open.lastSetAt)} where id = ${open.id}`;
        finished = { id: open.id, title: open.title };
      }
      const [row] = await tx`
        insert into workouts (user_id, title, routine_id, plan)
        values (${user.id}, ${title}, ${routineId}, ${tx.json(items as never)})
        on conflict (user_id) where ended_at is null
        do update set title = excluded.title, routine_id = excluded.routine_id, plan = excluded.plan, started_at = now()
        returning *`;
      return row;
    });
    return { workout, finished };
  }

  /**
   * A workout as cards, one per exercise: the plan's exercises first, with
   * targets, then any added along the way; each with what was done last time
   * and the values to fill in for the next set.
   */
  @Get('workouts/:id')
  async workout(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const workout = await this.requireWorkout(user.id, id);
    const sets = await this.sql<({ id: string; exerciseId: string; exerciseName: string; exerciseKind: ExerciseKind } & SetValues)[]>`
      select s.id, s.exercise_id, e.name as exercise_name, e.kind as exercise_kind, e.muscle_group,
             s.position, s.reps, s.weight_kg, s.duration_sec, s.distance_m, s.rpe, s.created_at
      from workout_sets s join exercises e on e.id = s.exercise_id
      where s.workout_id = ${id}
      order by s.position`;
    const shown = workoutExercises(workout.plan as PlanItem[], sets.map((s) => s.exerciseId));
    const ids = shown.map((e) => e.exerciseId);
    const [info, last] = await Promise.all([
      ids.length
        ? this.sql<{ id: string; name: string; kind: ExerciseKind; equipment: string; muscleGroup: string }[]>`
            select id, name, kind, equipment, muscle_group from exercises where id in ${this.sql(ids)}`
        : [],
      this.lastTime(user.id, id, workout.startedAt, ids),
    ]);
    const byId = new Map(info.map((e) => [e.id, e]));
    const exercises = shown.flatMap(({ exerciseId, target }) => {
      const exercise = byId.get(exerciseId);
      if (!exercise) return [];
      const previous = last.get(exerciseId) ?? null;
      const done = sets.filter((s) => s.exerciseId === exerciseId);
      return [
        {
          exerciseId,
          name: exercise.name,
          kind: exercise.kind,
          equipment: exercise.equipment,
          muscleGroup: exercise.muscleGroup,
          target,
          last: previous,
          suggestion: suggestSet(exercise.kind, target, done, previous?.sets ?? null),
        },
      ];
    });
    return { workout, exercises, sets };
  }

  @Patch('workouts/:id')
  async updateWorkout(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: workoutPatch }) body: z.infer<typeof workoutPatch>) {
    const current = await this.requireWorkout(user.id, id);
    if (body.plan) await this.checkPlan(user.id, body.plan);
    let endedAt: Date | null = current.endedAt;
    if (body.finished && !current.endedAt) {
      const [{ lastSetAt }] = await this.sql<{ lastSetAt: Date | null }[]>`select max(created_at) as last_set_at from workout_sets where workout_id = ${id}`;
      endedAt = finishedAt(new Date(), lastSetAt);
    }
    const [workout] = await this.sql`
      update workouts set
        title = ${body.title ?? current.title},
        notes = ${body.notes === undefined ? current.notes : body.notes},
        plan = ${body.plan ? this.sql.json(body.plan as never) : this.sql`plan`},
        ended_at = ${endedAt}
      where id = ${id} returning *`;
    return { workout };
  }

  @Delete('workouts/:id')
  @HttpCode(204)
  async deleteWorkout(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    await this.requireWorkout(user.id, id);
    await this.sql`delete from workouts where id = ${id}`;
  }

  // ------------------------------------------------------------ routines

  /** Routines with their exercises, when each was last done, and which is up next. */
  @Get('routines')
  async routines(@CurrentUser() user: SessionUser) {
    const routines = await this.sql<{ id: string; name: string; emoji: string | null; lastDone: Date | null; timesDone: number }[]>`
      select r.id, r.name, r.emoji, d.last_done, coalesce(d.times_done, 0) as times_done
      from routines r
      -- Only workouts with at least one set count as done: not one just started.
      left join lateral (
        select max(w.started_at) as last_done, count(*)::int as times_done
        from workouts w
        where w.routine_id = r.id and exists (select 1 from workout_sets s where s.workout_id = w.id)
      ) d on true
      where r.user_id = ${user.id}
      order by r.created_at`;
    const items = routines.length
      ? await this.sql<{ routineId: string; exerciseId: string; sets: number; reps: number | null; name: string; kind: ExerciseKind }[]>`
          select re.routine_id, re.exercise_id, re.sets, re.reps, e.name, e.kind
          from routine_exercises re join exercises e on e.id = re.exercise_id
          where re.routine_id in ${this.sql(routines.map((r) => r.id))}
          order by re.routine_id, re.position`
      : [];
    return {
      routines: routines.map((r) => ({
        ...r,
        exercises: items.filter((i) => i.routineId === r.id).map(({ routineId: _r, ...item }) => item),
      })),
      upNext: upNext(routines),
    };
  }

  /** A new routine, typed in or saved from a workout ("save as routine"). */
  @Post('routines')
  async createRoutine(@CurrentUser() user: SessionUser, @Body({ schema: routineBody }) body: z.infer<typeof routineBody>) {
    let items = body.exercises;
    if (body.fromWorkoutId) {
      const workout = await this.requireWorkout(user.id, body.fromWorkoutId);
      const sets = await this.sql<{ exerciseId: string; reps: number | null }[]>`
        select exercise_id, reps from workout_sets where workout_id = ${workout.id} order by position`;
      if (items.length === 0) items = sets.length > 0 ? planFromSets(sets) : (workout.plan as PlanItem[]);
    }
    await this.checkPlan(user.id, items);
    try {
      const id = await this.sql.begin(async (tx) => {
        const [routine] = await tx<{ id: string }[]>`
          insert into routines (user_id, name, emoji) values (${user.id}, ${body.name}, ${body.emoji || null}) returning id`;
        if (items.length) {
          await tx`
            insert into routine_exercises ${tx(items.map((i, position) => ({ routine_id: routine.id, position, exercise_id: i.exerciseId, sets: i.sets, reps: i.reps })))}`;
        }
        // The workout it came from counts as the routine's first time.
        if (body.fromWorkoutId) await tx`update workouts set routine_id = ${routine.id} where id = ${body.fromWorkoutId} and routine_id is null`;
        return routine.id;
      });
      return { routine: { id } };
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(`You already have a routine called ${body.name}`, 'routine_exists');
      throw err;
    }
  }

  @Patch('routines/:id')
  async updateRoutine(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: routinePatch }) body: z.infer<typeof routinePatch>) {
    const routine = await this.requireRoutine(user.id, id);
    if (body.exercises) await this.checkPlan(user.id, body.exercises);
    try {
      await this.sql.begin(async (tx) => {
        await tx`
          update routines set name = ${body.name ?? routine.name},
                 emoji = ${body.emoji === undefined ? tx`emoji` : body.emoji || null}, updated_at = now()
          where id = ${id}`;
        if (!body.exercises) return;
        await tx`delete from routine_exercises where routine_id = ${id}`;
        if (body.exercises.length) {
          await tx`
            insert into routine_exercises ${tx(body.exercises.map((i, position) => ({ routine_id: id, position, exercise_id: i.exerciseId, sets: i.sets, reps: i.reps })))}`;
        }
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(`You already have a routine called ${body.name}`, 'routine_exists');
      throw err;
    }
    return { routine: { id } };
  }

  /** Workouts done from it stay, with their names. */
  @Delete('routines/:id')
  @HttpCode(204)
  async deleteRoutine(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    await this.requireRoutine(user.id, id);
    await this.sql`delete from routines where id = ${id}`;
  }

  @Post('workouts/:id/sets')
  async addSet(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: setBody }) body: z.infer<typeof setBody>) {
    const workout = await this.requireWorkout(user.id, id);
    await this.requireExercise(user.id, body.exerciseId);
    const [set] = await this.sql`
      insert into workout_sets (workout_id, exercise_id, position, reps, weight_kg, duration_sec, distance_m, rpe)
      values (${id}, ${body.exerciseId},
              (select coalesce(max(position), 0) + 1 from workout_sets where workout_id = ${id}),
              ${body.reps ?? null}, ${body.weightKg ?? null}, ${body.durationSec ?? null}, ${body.distanceM ?? null}, ${body.rpe ?? null})
      returning *`;
    // The first set makes it a real workout: tick off a "Gym" task linked to
    // workouts, for the day the workout started (see domain/auto-complete.ts).
    let ticked: { taskId: string; title: string }[] = [];
    if (set.position === 1) {
      const day = DateTime.fromJSDate(workout.startedAt, { zone: user.timezone }).toISODate() as string;
      const done = await autoComplete(this.sql, user.id, 'workout', day);
      for (const t of done) void this.live.publishToGroup(t.groupId, { type: 'task.changed', taskId: t.taskId });
      ticked = done.map(({ taskId, title }) => ({ taskId, title }));
    }
    return { set, ticked };
  }

  @Patch('workouts/:id/sets/:setId')
  async updateSet(
    @CurrentUser() user: SessionUser,
    @Param('id', { schema: uuid }) id: string,
    @Param('setId', { schema: uuid }) setId: string,
    @Body({ schema: setFields }) body: z.infer<typeof setFields>,
  ) {
    await this.requireWorkout(user.id, id);
    const [set] = await this.sql`
      update workout_sets set reps = ${body.reps ?? null}, weight_kg = ${body.weightKg ?? null},
             duration_sec = ${body.durationSec ?? null}, distance_m = ${body.distanceM ?? null}, rpe = ${body.rpe ?? null}
      where id = ${setId} and workout_id = ${id} returning *`;
    if (!set) throw notFound('Set');
    return { set };
  }

  @Delete('workouts/:id/sets/:setId')
  @HttpCode(204)
  async deleteSet(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Param('setId', { schema: uuid }) setId: string) {
    await this.requireWorkout(user.id, id);
    await this.sql`delete from workout_sets where id = ${setId} and workout_id = ${id}`;
  }
}
