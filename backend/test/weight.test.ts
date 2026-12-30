import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addDays } from '../src/domain/schedule.js';
import {
  checkGoal,
  earliestDay,
  goalProgress,
  kgPerWeek,
  losingTooFast,
  lowestGoalKg,
  trendLine,
  type StoredGoal,
  type WeightPoint,
} from '../src/domain/weight.js';

// Tuesday.
const today = '2026-12-22';

/** A value every `every` days, ending today. */
const series = (days: number, every: number, kg: (day: number) => number): WeightPoint[] => {
  const points: WeightPoint[] = [];
  for (let back = days; back >= 0; back -= every) points.push({ day: addDays(today, -back), kg: kg(days - back) });
  return points;
};
/** Up and down by the same half kilo, like water does. */
const noise = (day: number) => [0.5, -0.4, 0.1, -0.5, 0.4, -0.1][day % 6]!;

describe('the trend', () => {
  it('has one point for each value, and starts at the first', () => {
    const points = series(20, 2, () => 70);
    const trend = trendLine(points);
    assert.deepEqual(trend, points);
    assert.deepEqual(trendLine([]), []);
  });

  it('hardly moves on one odd morning', () => {
    const points = [...series(20, 1, () => 70).slice(0, -1), { day: today, kg: 72 }];
    const last = trendLine(points).at(-1)!.kg;
    assert.ok(last > 70 && last < 70.5, `moved to ${last}`);
  });

  it("doesn't trail behind a steady change", () => {
    // 0.35 and 0.7 kg a week, weighing every day and once a week.
    for (const [perDay, every] of [[0.05, 1], [0.1, 1], [0.05, 7]] as const) {
      const last = trendLine(series(84, every, (d) => 80 - d * perDay + noise(d))).at(-1)!.kg;
      const actual = 80 - 84 * perDay;
      assert.ok(Math.abs(last - actual) < 0.4, `ended at ${last}, actually ${actual}`);
    }
  });

  it("doesn't call the first few mornings a plunge", () => {
    const last = trendLine(series(3, 1, (d) => [71, 70.6, 70.1, 69.7][d]!)).at(-1)!.kg;
    assert.ok(last > 70, `already at ${last}`);
  });

  it('starts almost afresh after a long gap', () => {
    const trend = trendLine([{ day: '2026-01-01', kg: 90 }, { day: today, kg: 75 }]);
    assert.equal(trend.at(-1)!.kg, 75);
  });
});

describe('the pace', () => {
  it('sees through daily noise', () => {
    assert.equal(kgPerWeek(series(28, 1, (d) => 80 - d * (0.5 / 7) + noise(d)), today), -0.5);
  });

  it('works for someone who weighs once a week', () => {
    assert.equal(kgPerWeek(series(14, 7, (d) => 70 + (d / 7) * 0.3), today), 0.3);
  });

  it('says nothing with too little to go on', () => {
    assert.equal(kgPerWeek([], today), null);
    assert.equal(kgPerWeek(series(10, 1, () => 70), today), null); // under two weeks
    assert.equal(kgPerWeek(series(20, 20, () => 70), today), null); // two values
  });

  it('says nothing when the latest value is old', () => {
    const old = series(28, 1, (d) => 80 - d * 0.1).map((p) => ({ ...p, day: addDays(p.day, -30) }));
    assert.equal(kgPerWeek(old, today), null);
  });

  it('only looks at the last four weeks', () => {
    const points = [...series(90, 1, () => 90).filter((p) => p.day < addDays(today, -28)), ...series(28, 1, () => 70)];
    assert.equal(kgPerWeek(points, today), 0);
  });

  it('flags losing more than a kilo a week, not gaining it', () => {
    assert.equal(losingTooFast(-1.1), true);
    assert.equal(losingTooFast(-1), false);
    assert.equal(losingTooFast(1.5), false);
    assert.equal(losingTooFast(null), false);
  });
});

describe('a healthy goal', () => {
  it('is never below a BMI of 18.5', () => {
    // 1.70 m: 18.5 x 2.89 = 53.465.
    assert.equal(lowestGoalKg(170), 53.5);
    assert.doesNotThrow(() => checkGoal({ targetKg: 53.5 }, 60, 170, today));
    assert.throws(() => checkGoal({ targetKg: 53.4 }, 60, 170, today), /53.5 kg is the lowest healthy goal/);
  });

  it('needs the height to lose weight, not to gain it', () => {
    assert.throws(() => checkGoal({ targetKg: 65 }, 70, null, today), /Add your height/);
    assert.doesNotThrow(() => checkGoal({ targetKg: 75 }, 70, null, today));
  });

  it('is somewhere else than here', () => {
    assert.throws(() => checkGoal({ targetKg: 70.3 }, 70, 170, today), /where you are now/);
  });

  it('takes at least a week for each kilo', () => {
    assert.equal(earliestDay(70, 66, today), '2027-01-19');
    assert.doesNotThrow(() => checkGoal({ targetKg: 66, targetDay: '2027-01-19' }, 70, 170, today));
    assert.throws(() => checkGoal({ targetKg: 66, targetDay: '2027-01-18' }, 70, 170, today), /earliest healthy date is 19 January 2027/);
    assert.throws(() => checkGoal({ targetKg: 75, targetDay: '2027-01-10' }, 70, null, today), /faster than 1 kg a week/);
    assert.throws(() => checkGoal({ targetKg: 66, targetDay: today }, 70, 170, today), /after today/);
  });
});

describe('progress', () => {
  const goal: StoredGoal = { targetKg: 70, targetDay: null, startKg: 80, startDay: '2026-10-01' };

  it('counts from where they started', () => {
    const p = goalProgress(goal, 76, -0.5, today);
    assert.equal(p.percent, 40);
    assert.equal(p.leftKg, 6);
    assert.equal(p.expectedDay, addDays(today, 84)); // 12 weeks
    assert.equal(p.schedule, null);
  });

  it('works for gaining too', () => {
    const p = goalProgress({ ...goal, startKg: 60, targetKg: 65 }, 62, 0.25, today);
    assert.equal(p.percent, 40);
    assert.equal(p.expectedDay, addDays(today, 84));
  });

  it('expects nothing when steady, or going the other way', () => {
    assert.equal(goalProgress(goal, 76, 0, today).expectedDay, null);
    assert.equal(goalProgress(goal, 76, 0.4, today).expectedDay, null);
    assert.equal(goalProgress(goal, 76, null, today).expectedDay, null);
    assert.equal(goalProgress(goal, 82, 0.4, today).percent, 0);
  });

  it('is reached at the goal and past it', () => {
    for (const kg of [70, 69.2]) {
      const p = goalProgress(goal, kg, -0.5, today);
      assert.equal(p.reached, true);
      assert.equal(p.percent, 100);
      assert.equal(p.expectedDay, null);
    }
  });

  it('compares the pace with the date', () => {
    const dated = { ...goal, targetDay: addDays(today, 90) };
    assert.equal(goalProgress(dated, 76, -0.5, today).schedule, 'on_time');
    const late = goalProgress(dated, 76, -0.3, today);
    assert.equal(late.schedule, 'late');
    assert.equal(late.laterDay, addDays(today, 140));
    assert.equal(goalProgress(dated, 76, null, today).schedule, null); // no pace yet
  });

  it('never suggests a date that needs an unhealthy pace', () => {
    const soon = goalProgress({ ...goal, targetDay: addDays(today, 7) }, 76, 0, today);
    assert.equal(soon.schedule, 'late');
    assert.equal(soon.laterDay, addDays(today, 42)); // 6 kg, a kilo a week
    const passed = goalProgress({ ...goal, targetDay: addDays(today, -1) }, 76, -2, today);
    assert.equal(passed.schedule, 'late');
    assert.equal(passed.laterDay, addDays(today, 42));
  });
});
