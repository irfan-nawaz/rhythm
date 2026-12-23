import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AISLE_WORDS,
  AISLES,
  countFrom,
  displayParts,
  groceryList,
  guessAisle,
  itemKey,
  mondayOf,
  neededItems,
  prepList,
  remaining,
  shoppingWeek,
  type Check,
  type PlannedMeal,
  type PlanRecipe,
} from '../src/domain/kitchen.js';

const rajma: PlanRecipe = {
  id: 'rajma',
  title: 'Rajma chawal',
  emoji: '🍛',
  servings: 4,
  prepMinutes: 50,
  ingredients: [
    { name: 'Rajma', quantity: 250, unit: 'g' },
    { name: 'Onions', quantity: 2, unit: null },
    { name: 'Tomatoes', quantity: 3, unit: 'pcs' },
    { name: 'Basmati rice', quantity: 1, unit: 'cup' },
    { name: 'Oil', quantity: 2, unit: 'tbsp' },
    { name: 'Salt', quantity: null, unit: null },
  ],
};
const bhurji: PlanRecipe = {
  id: 'bhurji',
  title: 'Paneer bhurji',
  emoji: '🧀',
  servings: 2,
  prepMinutes: 20,
  ingredients: [
    { name: 'Paneer', quantity: 200, unit: 'g' },
    { name: 'onion', quantity: 1, unit: 'pcs' },
    { name: 'Tomato', quantity: 1, unit: 'pcs' },
    { name: 'oil', quantity: 1, unit: 'l' },
  ],
};

const meal = (day: string, recipe: PlanRecipe | null, servings: number, m: PlannedMeal['meal'] = 'dinner'): PlannedMeal => ({ day, meal: m, servings, recipe });

describe('item keys', () => {
  it('puts singular and plural on one line', () => {
    assert.equal(itemKey('Tomatoes'), itemKey('tomato'));
    assert.equal(itemKey('Onions'), itemKey(' onion '));
    assert.equal(itemKey('Green chillies'), itemKey('green chilli'));
    assert.equal(itemKey('Berries'), itemKey('berry'));
    assert.equal(itemKey('Eggs'), itemKey('egg'));
  });

  it('keeps different things apart', () => {
    assert.notEqual(itemKey('rice'), itemKey('ice'));
    assert.notEqual(itemKey('Ghee'), itemKey('gh'));
    assert.equal(itemKey('Hummus'), 'hummus');
    assert.equal(itemKey('  '), '');
  });
});

describe('aisles', () => {
  it('reads the head word of a name', () => {
    assert.equal(guessAisle('Red onions'), 'produce');
    assert.equal(guessAisle('Coconut oil'), 'pantry');
    assert.equal(guessAisle('Chicken stock'), 'pantry');
    assert.equal(guessAisle('Boneless chicken'), 'meat');
    assert.equal(guessAisle('Basmati rice'), 'grains');
    assert.equal(guessAisle('Toor dal'), 'pulses');
  });

  it('knows phrases that mean something else', () => {
    assert.equal(guessAisle('Coconut milk'), 'pantry');
    assert.equal(guessAisle('Peanut butter'), 'pantry');
    assert.equal(guessAisle('Red chilli powder'), 'spices');
    assert.equal(guessAisle('Kidney beans'), 'pulses');
    assert.equal(guessAisle('Washing powder'), 'household');
    assert.equal(guessAisle('Frozen peas'), 'frozen');
    assert.equal(guessAisle('Greek yogurt'), 'dairy');
  });

  it('files the unknown under Other', () => {
    assert.equal(guessAisle('Birthday candles for Aarav'), 'household');
    assert.equal(guessAisle('Birthday balloons'), 'other');
  });

  it('has no phrase in two aisles', () => {
    const seen = new Map<string, string>();
    for (const [aisle, list] of Object.entries(AISLE_WORDS)) {
      for (const phrase of list) {
        const key = itemKey(phrase);
        const before = seen.get(key);
        assert.ok(!before || before === aisle, `"${phrase}" is in ${before} and ${aisle}`);
        seen.set(key, aisle);
      }
    }
  });
});

describe('amounts', () => {
  it('rounds up to amounts you can buy', () => {
    assert.deepEqual(displayParts({ g: 337.5 }), [{ quantity: 340, unit: 'g' }]);
    assert.deepEqual(displayParts({ g: 62 }), [{ quantity: 65, unit: 'g' }]);
    assert.deepEqual(displayParts({ g: 1250 }), [{ quantity: 1.25, unit: 'kg' }]);
    assert.deepEqual(displayParts({ g: 996 }), [{ quantity: 1, unit: 'kg' }]);
    assert.deepEqual(displayParts({ pcs: 2.5 }), [{ quantity: 3, unit: 'pcs' }]);
    assert.deepEqual(displayParts({ tsp: 2 }), [{ quantity: 2, unit: 'tsp' }]);
    assert.deepEqual(displayParts({ tsp: 4 }), [{ quantity: 1.5, unit: 'tbsp' }]);
    assert.deepEqual(displayParts({ cup: 1.1 }), [{ quantity: 1.25, unit: 'cup' }]);
  });

  it('does not round a whole number up by accident', () => {
    assert.deepEqual(displayParts({ g: 0.1 * 3 * 1000 }), [{ quantity: 300, unit: 'g' }]);
    assert.deepEqual(displayParts({ pcs: 3.0000000001 }), [{ quantity: 3, unit: 'pcs' }]);
  });

  it('subtracts what was already bought', () => {
    assert.deepEqual(remaining({ g: 500, pcs: 3 }, { g: 300, pcs: 3 }), { g: 200 });
    assert.deepEqual(remaining({ g: 500 }, { g: 800 }), {});
  });
});

describe('needed items', () => {
  const week = [meal('2026-11-16', rajma, 8), meal('2026-11-18', bhurji, 3), meal('2026-11-19', null, 2)];

  it('scales each recipe to the servings planned and adds them up', () => {
    const items = neededItems(week, '2026-11-16', '2026-11-22');
    const byKey = new Map(items.map((i) => [i.key, i]));
    assert.deepEqual(byKey.get(itemKey('rajma'))!.needed, { g: 500 });
    // 2 onions × 8/4 + 1 × 3/2
    assert.deepEqual(byKey.get(itemKey('onion'))!.needed, { pcs: 5.5 });
    assert.equal(byKey.get(itemKey('onion'))!.name, 'Onions');
    // 2 tbsp × 2 = 12 tsp, plus 1.5 l
    assert.deepEqual(byKey.get(itemKey('oil'))!.needed, { tsp: 12, ml: 1500 });
    assert.equal(byKey.get(itemKey('salt'))!.toTaste, true);
    assert.deepEqual(byKey.get(itemKey('salt'))!.needed, {});
  });

  it('says which recipes and days need each item', () => {
    const onion = neededItems(week, '2026-11-16', '2026-11-22').find((i) => i.key === itemKey('onion'))!;
    assert.deepEqual(
      onion.sources.map((s) => [s.title, s.days]),
      [
        ['Rajma chawal', ['2026-11-16']],
        ['Paneer bhurji', ['2026-11-18']],
      ],
    );
  });

  it('leaves out meals outside the range', () => {
    const items = neededItems(week, '2026-11-18', '2026-11-22');
    assert.equal(items.find((i) => i.key === itemKey('rajma')), undefined);
    assert.deepEqual(items.find((i) => i.key === itemKey('onion'))!.needed, { pcs: 1.5 });
  });
});

describe('grocery list', () => {
  const items = neededItems([meal('2026-11-18', bhurji, 4), meal('2026-11-19', rajma, 4)], '2026-11-16', '2026-11-22');
  const check = (status: Check['status'], covered: Check['covered'] = {}): Check => ({ status, covered, checkedBy: 'Asha' });

  it('lists by aisle, in shop order', () => {
    const list = groceryList(items, new Map(), new Set());
    const order = list.map((i) => AISLES.indexOf(i.aisle));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.equal(list[0].aisle, 'produce');
    assert.ok(list.every((i) => i.state === 'todo'));
  });

  it('keeps a ticked item ticked while the plan needs no more', () => {
    const paneer = itemKey('paneer');
    const list = groceryList(items, new Map([[paneer, check('bought', { g: 400 })]]), new Set());
    const item = list.find((i) => i.key === paneer)!;
    assert.equal(item.state, 'bought');
    assert.equal(item.checkedBy, 'Asha');
    assert.deepEqual(item.parts, [{ quantity: 400, unit: 'g' }]);
  });

  it('brings an item back with just the extra when the plan grows', () => {
    const paneer = itemKey('paneer');
    const list = groceryList(items, new Map([[paneer, check('bought', { g: 300 })]]), new Set());
    const item = list.find((i) => i.key === paneer)!;
    assert.equal(item.state, 'more');
    assert.deepEqual(item.parts, [{ quantity: 100, unit: 'g' }]);
    assert.deepEqual(item.coveredParts, [{ quantity: 300, unit: 'g' }]);
  });

  it('keeps staples aside unless someone needs them', () => {
    const oil = itemKey('oil');
    const salt = itemKey('salt');
    const list = groceryList(items, new Map([[salt, check('need')]]), new Set([oil, salt]));
    assert.equal(list.find((i) => i.key === oil)!.state, 'staple');
    assert.equal(list.find((i) => i.key === salt)!.state, 'todo');
  });

  it('counts a to-taste item as done once ticked', () => {
    const salt = itemKey('salt');
    const list = groceryList(items, new Map([[salt, check('have')]]), new Set());
    assert.equal(list.find((i) => i.key === salt)!.state, 'have');
  });
});

describe('prep list', () => {
  it('cooks each recipe once for every serving it is planned for', () => {
    const plan = [
      meal('2026-11-17', rajma, 4, 'dinner'),
      meal('2026-11-16', rajma, 4, 'lunch'),
      meal('2026-11-16', bhurji, 2, 'breakfast'),
      meal('2026-11-15', bhurji, 2, 'breakfast'),
    ];
    const prep = prepList(plan, '2026-11-16', '2026-11-22');
    assert.deepEqual(
      prep.map((p) => [p.title, p.servings, p.meals.map((m) => `${m.day} ${m.meal}`)]),
      [
        ['Paneer bhurji', 2, ['2026-11-16 breakfast']],
        ['Rajma chawal', 8, ['2026-11-16 lunch', '2026-11-17 dinner']],
      ],
    );
    // Scaled for all 8 servings of a recipe written for 4.
    assert.deepEqual(prep[1].ingredients.slice(0, 2), [
      { name: 'Rajma', quantity: 500, unit: 'g' },
      { name: 'Onions', quantity: 4, unit: null },
    ]);
  });
});

describe('weeks', () => {
  it('finds the Monday', () => {
    assert.equal(mondayOf('2026-11-18'), '2026-11-16');
    assert.equal(mondayOf('2026-11-22'), '2026-11-16');
    assert.equal(mondayOf('2026-11-23'), '2026-11-23');
  });

  it('shops for next week from Saturday', () => {
    assert.equal(shoppingWeek('2026-11-18'), '2026-11-16');
    assert.equal(shoppingWeek('2026-11-21'), '2026-11-23');
    assert.equal(shoppingWeek('2026-11-22'), '2026-11-23');
  });

  it('counts from today in the current week, and whole weeks otherwise', () => {
    assert.equal(countFrom('2026-11-16', '2026-11-18'), '2026-11-18');
    assert.equal(countFrom('2026-11-23', '2026-11-18'), '2026-11-23');
    assert.equal(countFrom('2026-11-09', '2026-11-18'), '2026-11-09');
  });
});
