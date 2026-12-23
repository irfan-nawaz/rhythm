import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commonReps, finishedAt, planFromSets, suggestSet, upNext, workoutExercises, type SetValues } from '../src/domain/fitness.js';

const lift = (weightKg: number, reps: number): SetValues => ({ weightKg, reps, durationSec: null, distanceM: null });

describe('plans', () => {
  it('finds the reps done most often, the higher on a tie', () => {
    assert.equal(commonReps([{ reps: 8 }, { reps: 8 }, { reps: 7 }]), 8);
    assert.equal(commonReps([{ reps: 10 }, { reps: 12 }]), 12);
    assert.equal(commonReps([{ reps: null }]), null);
  });

  it('turns a workout into a plan, in the order exercises were first done', () => {
    const plan = planFromSets([
      { exerciseId: 'bench', reps: 8 },
      { exerciseId: 'bench', reps: 8 },
      { exerciseId: 'press', reps: 10 },
      { exerciseId: 'bench', reps: 7 },
      { exerciseId: 'plank', reps: null },
    ]);
    assert.deepEqual(plan, [
      { exerciseId: 'bench', sets: 3, reps: 8 },
      { exerciseId: 'press', sets: 1, reps: 10 },
      { exerciseId: 'plank', sets: 1, reps: null },
    ]);
  });

  it('shows the plan first, then exercises added along the way', () => {
    const shown = workoutExercises([{ exerciseId: 'bench', sets: 3, reps: 8 }, { exerciseId: 'press', sets: 3, reps: 10 }], ['curl', 'bench', 'curl', 'dips']);
    assert.deepEqual(
      shown.map((e) => [e.exerciseId, e.target?.sets ?? null]),
      [
        ['bench', 3],
        ['press', 3],
        ['curl', null],
        ['dips', null],
      ],
    );
  });
});

describe('the next set', () => {
  const target = { sets: 3, reps: 8 };

  it('repeats the set just done', () => {
    const s = suggestSet('weight_reps', target, [lift(60, 8), lift(62.5, 6)], [lift(60, 8)]);
    assert.deepEqual([s.weightKg, s.reps, s.up], [62.5, 6, false]);
  });

  it('goes a step heavier when every set hit its reps last time', () => {
    const s = suggestSet('weight_reps', target, [], [lift(60, 8), lift(60, 8), lift(60, 9)]);
    assert.deepEqual([s.weightKg, s.reps, s.up], [62.5, 8, true]);
  });

  it('lands the heavier weight on a plate step', () => {
    const s = suggestSet('weight_reps', { sets: 2, reps: 12 }, [], [lift(12, 12), lift(12, 12)]);
    assert.deepEqual([s.weightKg, s.up], [15, true]);
  });

  it('stays at the same weight when a set fell short', () => {
    const s = suggestSet('weight_reps', target, [], [lift(60, 8), lift(60, 8), lift(60, 6)]);
    assert.deepEqual([s.weightKg, s.reps, s.up], [60, 8, false]);
  });

  it('uses the working weight, not the warm-up', () => {
    const s = suggestSet('weight_reps', null, [], [lift(40, 10), lift(60, 8), lift(60, 8)]);
    assert.deepEqual([s.weightKg, s.reps, s.up], [60, 8, false]);
  });

  it('adds a rep for bodyweight exercises', () => {
    const pullUps = (reps: number): SetValues => ({ reps, weightKg: null, durationSec: null, distanceM: null });
    const s = suggestSet('bodyweight_reps', target, [], [pullUps(8), pullUps(9), pullUps(8)]);
    assert.deepEqual([s.reps, s.up], [10, true]);
  });

  it('suggests the target with no history, and the longest run for cardio', () => {
    assert.equal(suggestSet('weight_reps', target, [], null).reps, 8);
    const run = suggestSet('distance_duration', null, [], [
      { reps: null, weightKg: null, durationSec: 1500, distanceM: 4000 },
      { reps: null, weightKg: null, durationSec: 1900, distanceM: 5000 },
    ]);
    assert.deepEqual([run.distanceM, run.durationSec], [5000, 1900]);
  });
});

describe('finishing', () => {
  const now = new Date('2026-11-19T13:00:00Z');

  it('ends now when the last set was recent', () => {
    assert.equal(finishedAt(now, new Date('2026-11-19T12:40:00Z')), now);
  });

  it('ends at the last set when the workout was left open', () => {
    const last = new Date('2026-11-18T13:05:00Z');
    assert.equal(finishedAt(now, last), last);
  });
});

describe('up next', () => {
  const day = (d: string) => new Date(`2026-11-${d}T12:40:00Z`);

  it('is the routine done longest ago', () => {
    assert.equal(upNext([{ id: 'push', lastDone: day('16') }, { id: 'legs', lastDone: day('18') }, { id: 'pull', lastDone: day('13') }]), 'pull');
  });

  it('puts a routine never done first', () => {
    assert.equal(upNext([{ id: 'push', lastDone: day('16') }, { id: 'arms', lastDone: null }]), 'arms');
  });

  it('needs two routines to have a rotation', () => {
    assert.equal(upNext([{ id: 'push', lastDone: day('16') }]), null);
  });
});
