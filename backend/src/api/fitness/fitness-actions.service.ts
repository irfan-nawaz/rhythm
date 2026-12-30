import { Inject, Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { isUniqueViolation, type Sql } from '../../db.js';
import { autoComplete, type Ticked } from '../../domain/auto-complete.js';
import { planFromSets, type PlanItem, type SetValues } from '../../domain/fitness.js';
import { todayIn } from '../../domain/schedule.js';
import { removeGoal, saveGoal, saveWeight, type GoalChange } from '../../domain/weight-data.js';
import type { WeightPoint } from '../../domain/weight.js';
import { publishToUsers } from '../../events.js';
import { SQL } from '../../infra.module.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { LiveService } from '../live/live.js';

export interface RoutineInput {
  name: string;
  emoji?: string | null;
  exercises: PlanItem[];
}

/** Sets of one exercise, as someone tells them: "3 sets of 8 at 60 kg". */
export interface DoneExercise {
  exerciseId: string;
  sets: SetValues[];
}

/**
 * Changes to routines, workouts and weight that the Fitness pages and the
 * assistant both make: the assistant's go through here once the person has
 * approved them (assistant/drafts.ts).
 */
@Injectable()
export class FitnessActionsService {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly live: LiveService,
  ) {}

  /** The person's other open screens refresh, and so does everyone who sees a task it ticked off. */
  private changed(userId: string, ticked: Ticked[] = []) {
    publishToUsers([userId], { type: 'fitness.changed' });
    for (const t of ticked) void this.live.publishToGroup(t.groupId, { type: 'task.changed', taskId: t.taskId });
  }

  /** Every exercise in a plan must be one this person can use: the catalogue's or their own. */
  async checkExercises(userId: string, exerciseIds: string[]): Promise<void> {
    const ids = [...new Set(exerciseIds)];
    if (ids.length === 0) return;
    const found = await this.sql`
      select id from exercises where id in ${this.sql(ids)} and (owner_user_id is null or owner_user_id = ${userId})`;
    if (found.length !== ids.length) throw badRequest('Unknown exercise');
  }

  /** A new routine. `fromWorkoutId`: it was saved from that workout, which counts as its first time. */
  async createRoutine(user: SessionUser, { name, emoji, exercises }: RoutineInput, fromWorkoutId?: string): Promise<string> {
    await this.checkExercises(user.id, exercises.map((e) => e.exerciseId));
    try {
      const id = await this.sql.begin(async (tx) => {
        const [routine] = await tx<{ id: string }[]>`
          insert into routines (user_id, name, emoji) values (${user.id}, ${name}, ${emoji || null}) returning id`;
        if (exercises.length) await tx`insert into routine_exercises ${tx(routineRows(routine.id, exercises))}`;
        if (fromWorkoutId) await tx`update workouts set routine_id = ${routine.id} where id = ${fromWorkoutId} and user_id = ${user.id} and routine_id is null`;
        return routine.id;
      });
      this.changed(user.id);
      return id;
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(`You already have a routine called ${name}`, 'routine_exists');
      throw err;
    }
  }

  async updateRoutine(user: SessionUser, id: string, changes: Partial<RoutineInput>): Promise<void> {
    const [routine] = await this.sql<{ name: string }[]>`select name from routines where id = ${id} and user_id = ${user.id}`;
    if (!routine) throw notFound('Routine');
    if (changes.exercises) await this.checkExercises(user.id, changes.exercises.map((e) => e.exerciseId));
    try {
      await this.sql.begin(async (tx) => {
        await tx`
          update routines set name = ${changes.name ?? routine.name},
                 emoji = ${changes.emoji === undefined ? tx`emoji` : changes.emoji || null}, updated_at = now()
          where id = ${id}`;
        if (!changes.exercises) return;
        await tx`delete from routine_exercises where routine_id = ${id}`;
        if (changes.exercises.length) await tx`insert into routine_exercises ${tx(routineRows(id, changes.exercises))}`;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(`You already have a routine called ${changes.name}`, 'routine_exists');
      throw err;
    }
    this.changed(user.id);
  }

  /**
   * Sets someone did, told all at once. They join the day's workout when there
   * is one: the one in progress, or the last one that day. Otherwise they make
   * a finished workout of their own, so nothing is left open.
   */
  async logWorkout(user: SessionUser, { day, title, exercises }: { day: string; title: string | null; exercises: DoneExercise[] }): Promise<{ workoutId: string }> {
    await this.checkExercises(user.id, exercises.map((e) => e.exerciseId));
    const today = todayIn(user.timezone);
    if (day > today) throw badRequest("That day hasn't happened yet");
    const start = DateTime.fromISO(day, { zone: user.timezone });

    const existing = await workoutOn(this.sql, user, day);

    const { workoutId, first } = await this.sql.begin(async (tx) => {
      let id = existing?.id;
      if (!id) {
        // Today: it just ended. An earlier day: early evening, since nobody said when.
        const endedAt = day === today ? new Date() : start.set({ hour: 19 }).toJSDate();
        const startedAt = new Date(Math.max(endedAt.getTime() - 60 * 60_000, start.toMillis()));
        const plan = planFromSets(exercises.flatMap((e) => e.sets.map((s) => ({ exerciseId: e.exerciseId, reps: s.reps }))));
        const [created] = await tx<{ id: string }[]>`
          insert into workouts (user_id, title, started_at, ended_at, plan)
          values (${user.id}, ${title ?? 'Workout'}, ${startedAt}, ${endedAt}, ${tx.json(plan as never)}) returning id`;
        id = created.id;
      }
      const [{ last }] = await tx<{ last: number }[]>`select coalesce(max(position), 0)::int as last from workout_sets where workout_id = ${id}`;
      const rows = exercises.flatMap((e) => e.sets.map((s) => ({ exercise_id: e.exerciseId, ...s })));
      await tx`
        insert into workout_sets ${tx(
          rows.map((s, i) => ({
            workout_id: id,
            exercise_id: s.exercise_id,
            position: last + i + 1,
            reps: s.reps,
            weight_kg: s.weightKg,
            duration_sec: s.durationSec,
            distance_m: s.distanceM,
          })),
        )}`;
      return { workoutId: id, first: last === 0 };
    });
    this.changed(user.id, first ? await autoComplete(this.sql, user.id, 'workout', day) : []);
    return { workoutId };
  }

  async logWeight(user: SessionUser, entry: WeightPoint) {
    const saved = await saveWeight(this.sql, user.id, entry, todayIn(user.timezone));
    this.changed(user.id, saved.ticked);
    return saved;
  }

  async setWeightGoal(user: SessionUser, goal: GoalChange) {
    const saved = await saveGoal(this.sql, user.id, goal, todayIn(user.timezone));
    this.changed(user.id);
    return saved;
  }

  async removeWeightGoal(user: SessionUser): Promise<void> {
    await removeGoal(this.sql, user.id);
    this.changed(user.id);
  }
}

const routineRows = (routineId: string, exercises: PlanItem[]) =>
  exercises.map((i, position) => ({ routine_id: routineId, position, exercise_id: i.exerciseId, sets: i.sets, reps: i.reps }));

/** The workout that sets told on a day belong to: the one in progress, or that day's last. */
export async function workoutOn(db: Sql, user: SessionUser, day: string): Promise<{ id: string; title: string } | null> {
  const [workout] = await db<{ id: string; title: string }[]>`
    select id, title from workouts
    where user_id = ${user.id} and (started_at at time zone ${user.timezone})::date = ${day}
    order by (ended_at is null) desc, started_at desc
    limit 1`;
  return workout ?? null;
}
