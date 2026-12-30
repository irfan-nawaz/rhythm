import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextMoneyCheck } from '../src/domain/money-data.js';
import {
  allocation,
  emergencyMonths,
  forecast,
  goalProgress,
  monthlyEquivalent,
  unpaidBillDates,
  validTargets,
  type ForecastInput,
} from '../src/domain/money.js';
import type { Schedule } from '../src/domain/schedule.js';

const IST = 'Asia/Kolkata';
const today = '2026-11-18';
const base: ForecastInput = { today, horizonDays: 35, available: 0, cushion: 0, bills: [], income: [], everydayPerDay: 0 };

describe('forecast', () => {
  it('is covered when income arrives in time', () => {
    const f = forecast({
      ...base,
      available: 50_000,
      bills: [{ taskId: 'rent', title: 'Rent', amount: 28_000, dates: ['2026-12-01'] }],
      income: [{ id: 'pay', name: 'Salary', amount: 110_000, dates: ['2026-12-01'] }],
    });
    assert.equal(f.shortfall, null);
    assert.deepEqual(f.lowest, { date: today, balance: 50_000 });
    assert.equal(f.days.find((d) => d.date === '2026-12-01')!.balance, 132_000);
    assert.equal(f.days.length, 36);
  });

  it('finds the bill before payday that can not be covered, and how much is missing', () => {
    const f = forecast({
      ...base,
      available: 21_000,
      everydayPerDay: 900,
      bills: [{ taskId: 'car', title: 'Car insurance', amount: 18_500, dates: ['2026-11-28'] }],
      income: [{ id: 'pay', name: 'Salary', amount: 110_000, dates: ['2026-12-02'] }],
    });
    // 21,000 - 10 days x 900 - 18,500 = -6,500 on the 28th; -9,200 by the 1st; salary on the 2nd.
    assert.deepEqual(f.shortfall, {
      date: '2026-11-28',
      amount: 9_200,
      bill: { taskId: 'car', title: 'Car insurance', amount: 18_500, dueDate: '2026-11-28' },
    });
    assert.equal(f.days.find((d) => d.date === '2026-12-02')!.balance, 99_900);
  });

  it('counts an overdue bill as due today', () => {
    const f = forecast({ ...base, available: 1_000, bills: [{ taskId: 'power', title: 'Electricity', amount: 2_400, dates: ['2026-11-10'] }] });
    assert.equal(f.events[0]!.date, today);
    assert.equal(f.events[0]!.dueDate, '2026-11-10');
    assert.equal(f.shortfall?.date, today);
    assert.equal(f.shortfall?.amount, 1_400);
  });

  it('keeps the cushion the person asked for', () => {
    const f = forecast({ ...base, available: 30_000, cushion: 25_000, bills: [{ taskId: 'fees', title: 'School fees', amount: 10_000, dates: ['2026-11-20'] }] });
    assert.equal(f.shortfall?.date, '2026-11-20');
    assert.equal(f.shortfall?.amount, 5_000);
  });

  it('can run short from everyday spending alone', () => {
    const f = forecast({ ...base, available: 5_000, everydayPerDay: 1_000 });
    assert.equal(f.shortfall?.date, '2026-11-24');
    assert.equal(f.shortfall?.bill, null);
  });

  it('pays a same-day bill from same-day income', () => {
    const f = forecast({
      ...base,
      available: 0,
      bills: [{ taskId: 'rent', title: 'Rent', amount: 28_000, dates: ['2026-12-01'] }],
      income: [{ id: 'pay', name: 'Salary', amount: 110_000, dates: ['2026-12-01'] }],
    });
    assert.equal(f.shortfall, null);
  });

  it('ignores what falls outside the horizon', () => {
    const f = forecast({ ...base, available: 100, bills: [{ taskId: 'x', title: 'Later', amount: 500, dates: ['2027-03-01'] }] });
    assert.equal(f.events.length, 0);
    assert.equal(f.billsTotal, 0);
  });
});

const bill = (fields: Partial<Schedule>): Schedule => ({
  scheduleType: 'monthly',
  daysOfWeek: null,
  dueTime: '10:00',
  timesPerWeek: null,
  graceMinutes: 0,
  dayOfMonth: 1,
  ...fields,
});

describe('unpaidBillDates', () => {
  const end = '2026-12-23';
  it('lists coming dates that are not paid', () => {
    assert.deepEqual(unpaidBillDates(bill({}), IST, today, end, new Set(['2026-11-01']), '2026-10-01', null), ['2026-12-01']);
  });

  it("includes this month's bill while it waits to be paid", () => {
    assert.deepEqual(unpaidBillDates(bill({}), IST, today, end, new Set(), '2026-10-01', null), ['2026-11-01', '2026-12-01']);
  });

  it("doesn't owe a daily bill's missed days", () => {
    const milk = bill({ scheduleType: 'daily', dayOfMonth: null });
    const dates = unpaidBillDates(milk, IST, today, '2026-11-20', new Set(), '2026-10-01', null);
    assert.deepEqual(dates, ['2026-11-18', '2026-11-19', '2026-11-20']);
  });

  it('counts an after-done bill from when it was last paid', () => {
    const gas = bill({ scheduleType: 'after_done', dayOfMonth: null, intervalDays: 30, startDate: '2026-09-01' });
    assert.deepEqual(unpaidBillDates(gas, IST, today, end, new Set(), '2026-09-01', '2026-10-10'), ['2026-11-09']);
    assert.deepEqual(unpaidBillDates(gas, IST, today, end, new Set(), '2026-09-01', '2026-11-15'), ['2026-12-15']);
  });

  it('has no dates for a weekly quota', () => {
    assert.deepEqual(unpaidBillDates(bill({ scheduleType: 'weekly_quota', timesPerWeek: 2 }), IST, today, end, new Set(), '2026-10-01', null), []);
  });
});

describe('monthlyEquivalent', () => {
  it('turns any schedule into a monthly cost', () => {
    assert.equal(monthlyEquivalent(bill({}), 1_000), 1_000);
    assert.equal(monthlyEquivalent(bill({ scheduleType: 'yearly', monthOfYear: 4 }), 12_000), 1_000);
    assert.equal(Math.round(monthlyEquivalent(bill({ scheduleType: 'every_n_days', intervalDays: 90 }), 6_000)), 2_029);
    assert.equal(Math.round(monthlyEquivalent(bill({ scheduleType: 'weekly', daysOfWeek: [1, 4] }), 100)), 870);
    assert.equal(monthlyEquivalent(bill({ scheduleType: 'once', startDate: '2026-12-05' }), 18_500), 0);
  });
});

describe('allocation', () => {
  const accounts = [
    { assetClass: 'cash' as const, value: 20 },
    { assetClass: 'equity' as const, value: 50 },
    { assetClass: 'debt' as const, value: 30 },
  ];

  it('compares the mix with the target', () => {
    const a = allocation(accounts, { cash: 10, debt: 30, equity: 60, gold: 0, other: 0 });
    const by = Object.fromEntries(a.classes.map((c) => [c.assetClass, c]));
    assert.equal(a.total, 100);
    assert.deepEqual([by.cash!.share, by.cash!.drift], [20, 10]);
    assert.deepEqual([by.equity!.share, by.equity!.drift], [50, -10]);
    assert.equal(by.debt!.drift, 0);
  });

  it('has no drift without a target', () => {
    const a = allocation(accounts, { cash: null, debt: null, equity: null, gold: null, other: null });
    assert.equal(a.hasTarget, false);
    assert.ok(a.classes.every((c) => c.target === null && c.drift === null));
  });

  it("doesn't let a negative balance make a share negative", () => {
    const a = allocation([{ assetClass: 'cash', value: -500 }, { assetClass: 'equity', value: 1_000 }], { cash: null, debt: null, equity: null, gold: null, other: null });
    assert.equal(a.classes.find((c) => c.assetClass === 'cash')!.share, 0);
  });
});

describe('validTargets', () => {
  const none = { cash: null, debt: null, equity: null, gold: null, other: null };
  it('accepts no target, or one that adds up to 100', () => {
    assert.equal(validTargets(none), true);
    assert.equal(validTargets({ cash: 10, debt: 30, equity: 50, gold: 10, other: 0 }), true);
  });
  it('rejects a mix that is partial or does not add up', () => {
    assert.equal(validTargets({ ...none, equity: 100, cash: null }), false);
    assert.equal(validTargets({ cash: 10, debt: 30, equity: 50, gold: 0, other: 0 }), false);
  });
});

describe('emergencyMonths and goals', () => {
  it('counts months of spending covered', () => {
    assert.equal(emergencyMonths(120_000, 40_000), 3);
    assert.equal(emergencyMonths(50_000, 0), null);
  });

  it('works out what to put away each month for a goal', () => {
    const g = goalProgress(60_000, 15_000, '2027-05-31', today);
    assert.deepEqual([g.remaining, g.percent, g.monthsLeft, g.perMonth], [45_000, 25, 7, 6_428.57]);
  });

  it('stops asking once a goal is reached', () => {
    const g = goalProgress(60_000, 61_000, '2027-05-31', today);
    assert.deepEqual([g.remaining, g.percent, g.perMonth], [0, 100, null]);
  });
});

describe('nextMoneyCheck', () => {
  it('spreads people over the hour, always at the same minute for one person', () => {
    const now = new Date('2026-11-18T05:00:00Z');
    const a = nextMoneyCheck(IST, now, '3f1c9a52-8d47-4f0e-9c1b-2b7f5d0e6a11');
    assert.equal(a.toISOString(), nextMoneyCheck(IST, now, '3f1c9a52-8d47-4f0e-9c1b-2b7f5d0e6a11').toISOString());
    const minutes = new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => nextMoneyCheck(IST, now, id).getUTCMinutes()));
    assert.ok(minutes.size > 1);
  });

  it('is the next 08:00 where the person lives', () => {
    assert.equal(nextMoneyCheck(IST, new Date('2026-11-18T05:00:00Z')).toISOString(), '2026-11-19T02:30:00.000Z');
    assert.equal(nextMoneyCheck(IST, new Date('2026-11-18T01:00:00Z')).toISOString(), '2026-11-18T02:30:00.000Z');
  });
});
