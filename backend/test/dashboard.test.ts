import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attentionItems, daysLeftInWeek, safeToSpend, weeklyAtRisk, type AttentionInput, type TaskInput } from '../src/domain/dashboard.js';

// Thursday.
const today = '2026-11-19';

const task = (over: Partial<TaskInput>): TaskInput => ({
  id: 'walk',
  title: 'Evening walk',
  emoji: '🚶',
  status: 'pending',
  occurrenceDate: today,
  dueAt: '2026-11-19T13:00:00.000Z',
  assigneeName: null,
  watching: false,
  amount: null,
  ...over,
});

// 14:00 in India.
const now = '2026-11-19T08:30:00.000Z';
const empty: AttentionInput = { today, now, tasks: [], weekly: [], bills: [], shortfall: null, budgets: [], staleDays: null };

describe('needs you', () => {
  it('is empty when nothing is due, late, short or over', () => {
    assert.deepEqual(attentionItems({ ...empty, tasks: [task({}), task({ id: 'b', status: 'done' })] }), []);
  });

  it('puts late before due, and the latest first', () => {
    const items = attentionItems({
      ...empty,
      tasks: [
        task({ id: 'plants', title: 'Water the plants', status: 'due', dueAt: '2026-11-19T08:15:00.000Z' }),
        task({ id: 'tablet', title: 'BP tablet', status: 'overdue', dueAt: '2026-11-19T03:30:00.000Z', assigneeName: 'Papa', watching: true }),
        task({ id: 'meds', title: 'Vitamin D', status: 'overdue', dueAt: '2026-11-19T06:30:00.000Z' }),
      ],
    });
    assert.deepEqual(
      items.map((i) => [i.kind, i.severity, 'title' in i ? i.title : '']),
      [
        ['task', 'critical', 'BP tablet'],
        ['task', 'critical', 'Vitamin D'],
        ['task', 'high', 'Water the plants'],
      ],
    );
  });

  it("groups this morning's misses into one line to catch up on", () => {
    const items = attentionItems({
      ...empty,
      tasks: [
        task({ id: 'wake', title: 'Wake up', status: 'overdue', dueAt: '2026-11-19T01:00:00.000Z' }),
        task({ id: 'teeth', title: 'Brush teeth', status: 'overdue', dueAt: '2026-11-19T01:30:00.000Z', assigneeName: 'Kiddo' }),
        task({ id: 'coffee', title: 'Brew coffee', status: 'overdue', dueAt: '2026-11-19T01:45:00.000Z' }),
        task({ id: 'yoga', title: 'Yoga', status: 'overdue', dueAt: '2026-11-19T02:00:00.000Z' }),
        task({ id: 'tablet', title: 'BP tablet', status: 'overdue', dueAt: '2026-11-19T03:30:00.000Z', assigneeName: 'Papa', watching: true }),
        task({ id: 'rent', title: 'Rent', status: 'overdue', dueAt: '2026-11-01T04:30:00.000Z', amount: 28000, occurrenceDate: '2026-11-01' }),
      ],
    });
    assert.deepEqual(
      items.map((i) => [i.kind, i.severity]),
      [
        ['bill', 'critical'],
        ['task', 'critical'],
        ['catch_up', 'medium'],
      ],
    );
    const catchUp = items[2]!;
    assert.ok(catchUp.kind === 'catch_up');
    assert.equal(catchUp.count, 4);
    assert.deepEqual(catchUp.tasks.map((t) => t.title), ['Wake up', 'Brush teeth', 'Brew coffee']);
  });

  it('shows a single earlier miss as itself', () => {
    const items = attentionItems({ ...empty, tasks: [task({ id: 'wake', title: 'Wake up', status: 'overdue', dueAt: '2026-11-19T01:00:00.000Z' })] });
    assert.deepEqual(items.map((i) => [i.kind, i.severity]), [['task', 'medium']]);
  });

  it("leaves someone else's task to them until it's late", () => {
    const items = attentionItems({ ...empty, tasks: [task({ id: 'tablet', status: 'due', assigneeName: 'Papa' })] });
    assert.deepEqual(items, []);
  });

  it('calls a task with an amount a bill', () => {
    const [item] = attentionItems({ ...empty, tasks: [task({ id: 'rent', title: 'Rent', status: 'overdue', amount: 28000, occurrenceDate: '2026-11-01' })] });
    assert.equal(item!.kind, 'bill');
    assert.equal(item!.kind === 'bill' && item!.occurrenceDate, '2026-11-01');
  });

  it('lists bills coming up in the next three days, once', () => {
    const items = attentionItems({
      ...empty,
      tasks: [task({ id: 'power', title: 'Electricity', status: 'due', amount: 2400 })],
      bills: [
        { id: 'power', title: 'Electricity', emoji: null, amount: 2400, unpaid: [today] },
        { id: 'net', title: 'Broadband', emoji: '🌐', amount: 999, unpaid: ['2026-11-21', '2026-12-21'] },
        { id: 'water', title: 'Water', emoji: null, amount: 300, unpaid: [today] },
        { id: 'rent', title: 'Rent', emoji: '🏠', amount: 28000, unpaid: ['2026-12-01'] },
      ],
    });
    assert.deepEqual(
      items.map((i) => [i.kind, 'date' in i ? i.date : '', 'title' in i ? i.title : '']),
      [
        ['bill', '', 'Electricity'],
        ['bill_soon', today, 'Water'],
        ['bill_soon', '2026-11-21', 'Broadband'],
      ],
    );
  });

  it('makes a shortfall within a week as urgent as a late task', () => {
    const soon = attentionItems({ ...empty, shortfall: { date: '2026-11-24', amount: 4000, bill: 'Rent' } });
    const later = attentionItems({ ...empty, shortfall: { date: '2026-12-10', amount: 4000, bill: null } });
    assert.equal(soon[0]!.severity, 'critical');
    assert.equal(later[0]!.severity, 'high');
  });

  it('ends with budgets gone over, furthest first, then old balances', () => {
    const items = attentionItems({
      ...empty,
      staleDays: 40,
      budgets: [
        { category: 'fun', spent: 2100, budget: 2000 },
        { category: 'eating_out', spent: 6000, budget: 4000 },
        { category: 'groceries', spent: 9000, budget: 12000 },
      ],
    });
    assert.deepEqual(
      items.map((i) => i.kind === 'budget' ? i.category : i.kind),
      ['eating_out', 'fun', 'stale_balances'],
    );
  });

  it('does not nag about balances updated within a month', () => {
    assert.deepEqual(attentionItems({ ...empty, staleDays: 20 }), []);
  });
});

describe('weekly goals', () => {
  const gym = { id: 'gym', title: 'Gym', emoji: '🏋️', target: 3, countThisWeek: 1, doneToday: false };

  it('counts the days left, today included', () => {
    assert.equal(daysLeftInWeek('2026-11-16'), 7);
    assert.equal(daysLeftInWeek(today), 4);
    assert.equal(daysLeftInWeek('2026-11-22'), 1);
  });

  it('is at risk with at most one spare day', () => {
    assert.equal(weeklyAtRisk(gym, today), false); // 2 to go in 4 days
    assert.equal(weeklyAtRisk(gym, '2026-11-20'), true); // 2 to go in 3 days
    assert.equal(weeklyAtRisk(gym, '2026-11-21'), true); // 2 to go in 2 days
    assert.equal(weeklyAtRisk(gym, '2026-11-22'), false); // can't be done any more
    assert.equal(weeklyAtRisk({ ...gym, countThisWeek: 3 }, '2026-11-22'), false);
  });

  it("doesn't count today twice", () => {
    assert.equal(weeklyAtRisk({ ...gym, countThisWeek: 2, doneToday: true }, '2026-11-22'), false);
    assert.equal(weeklyAtRisk({ ...gym, countThisWeek: 2, doneToday: true }, '2026-11-21'), true);
  });
});

describe('safe to spend', () => {
  it('is what stays above the cushion at the tightest point', () => {
    assert.equal(safeToSpend(11_500.6, 5000), 6500);
    assert.equal(safeToSpend(3000, 5000), 0);
  });
});
