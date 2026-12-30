import { DateTime } from 'luxon';
import { addDays } from './schedule.js';

// Kitchen rules: a week of planned meals becomes a prep list (what to cook,
// for how many) and a shopping list (what to buy, by aisle). Pure functions
// with no database, so they're easy to test.

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export type Meal = (typeof MEALS)[number];

export const UNITS = ['g', 'kg', 'ml', 'l', 'pcs', 'tsp', 'tbsp', 'cup', 'bunch', 'pack'] as const;
export type Unit = (typeof UNITS)[number];

/** In the order most shops are walked through. */
export const AISLES = ['produce', 'dairy', 'meat', 'bakery', 'grains', 'pulses', 'spices', 'pantry', 'frozen', 'household', 'other'] as const;
export type Aisle = (typeof AISLES)[number];

export type CheckStatus = 'bought' | 'have' | 'need';

// ---------------------------------------------------------------- amounts

/**
 * Amounts are added up in one base unit per kind of measure: grams, millilitres,
 * teaspoons, cups and plain counts. A recipe asking for 1 kg of rice and
 * another asking for 250 g make one line of 1.25 kg. Kinds aren't mixed: a
 * spoon of oil and a litre of oil show as "1 l + 1 tbsp".
 */
export type Base = 'g' | 'ml' | 'tsp' | 'cup' | 'pcs' | 'bunch' | 'pack';
export const BASES: readonly Base[] = ['g', 'ml', 'pcs', 'bunch', 'pack', 'cup', 'tsp'];
export type Amounts = Partial<Record<Base, number>>;

const TO_BASE: Record<Unit, [Base, number]> = {
  g: ['g', 1],
  kg: ['g', 1000],
  ml: ['ml', 1],
  l: ['ml', 1000],
  tsp: ['tsp', 1],
  tbsp: ['tsp', 3],
  cup: ['cup', 1],
  pcs: ['pcs', 1],
  bunch: ['bunch', 1],
  pack: ['pack', 1],
};

export interface Part {
  quantity: number;
  unit: Unit;
}

const EPSILON = 1e-6;
/** Round up to a step, so the list never asks for a little less than the recipes need. */
const up = (x: number, step: number) => Math.round(Math.ceil(x / step - EPSILON) * step * 100) / 100;

/** Shopping amounts: 340 g, 1.25 kg, 1.5 tbsp, 3 onions. Never 337.5 g. */
export function displayParts(amounts: Amounts): Part[] {
  const parts: Part[] = [];
  for (const base of BASES) {
    const value = amounts[base];
    if (value && value > EPSILON) parts.push(displayPart(base, value));
  }
  return parts;
}

function displayPart(base: Base, value: number): Part {
  switch (base) {
    case 'g':
    case 'ml': {
      const rounded = up(value, value < 100 ? 5 : 10);
      if (rounded < 1000) return { quantity: rounded, unit: base };
      return { quantity: up(value / 1000, 0.05), unit: base === 'g' ? 'kg' : 'l' };
    }
    case 'tsp':
      return value < 3 ? { quantity: up(value, 0.5), unit: 'tsp' } : { quantity: up(value / 3, 0.5), unit: 'tbsp' };
    case 'cup':
      return { quantity: up(value, 0.25), unit: 'cup' };
    default:
      return { quantity: Math.ceil(value - EPSILON), unit: base };
  }
}

function add(into: Amounts, base: Base, value: number): void {
  into[base] = (into[base] ?? 0) + value;
}

/** What's still needed after what was already bought: never below zero. */
export function remaining(needed: Amounts, covered: Amounts): Amounts {
  const left: Amounts = {};
  for (const base of BASES) {
    const value = (needed[base] ?? 0) - (covered[base] ?? 0);
    if (value > EPSILON) left[base] = value;
  }
  return left;
}

const isEmpty = (amounts: Amounts) => !BASES.some((base) => (amounts[base] ?? 0) > EPSILON);

// ---------------------------------------------------------------- names

function words(name: string): string[] {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * A matching stem, not a real word: "tomatoes" and "tomato" both become
 * "tomato", "chillies" and "chilli" become "chill", "berries" and "berry"
 * become "berr". Short words are left alone ("ghee" stays "ghee").
 */
function stem(word: string): string {
  let w = word;
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  const stripped = w.replace(/[eiy]+$/, '');
  return stripped.length >= 3 ? stripped : w;
}

/** The key that puts "Tomatoes" from one recipe and "tomato" from another on one line. */
export function itemKey(name: string): string {
  return words(name).map(stem).join(' ');
}

// ---------------------------------------------------------------- aisles

export const AISLE_WORDS: Readonly<Record<Exclude<Aisle, 'other'>, readonly string[]>> = {
  produce: [
    'onion', 'spring onion', 'tomato', 'potato', 'sweet potato', 'garlic', 'ginger', 'chilli', 'chili', 'green chilli', 'capsicum',
    'bell pepper', 'carrot', 'beans', 'green beans', 'french beans', 'peas', 'spinach', 'palak', 'methi', 'coriander',
    'cilantro', 'mint', 'pudina', 'curry leaves', 'curry leaf', 'lemon', 'lemon juice', 'lime', 'cucumber', 'cabbage', 'cauliflower',
    'gobi', 'broccoli', 'brinjal', 'baingan', 'eggplant', 'okra', 'bhindi', 'gourd', 'lauki', 'karela', 'drumstick',
    'pumpkin', 'beetroot', 'beet', 'radish', 'mooli', 'turnip', 'mushroom', 'corn', 'sweet corn', 'lettuce', 'celery',
    'zucchini', 'avocado', 'leek', 'sprouts', 'yam', 'coconut', 'banana', 'apple', 'mango', 'orange', 'grapes', 'papaya',
    'pomegranate', 'guava', 'watermelon', 'melon', 'pineapple', 'pear', 'plum', 'kiwi', 'strawberry', 'berries',
    'blueberries', 'cherries', 'figs', 'chikoo', 'lychee', 'fruit', 'vegetables', 'veggies', 'salad', 'herbs', 'basil',
    'parsley', 'dill', 'rosemary', 'spring greens',
  ],
  dairy: [
    'milk', 'curd', 'dahi', 'yogurt', 'yoghurt', 'paneer', 'cheese', 'cream cheese', 'butter', 'cream', 'fresh cream',
    'sour cream', 'eggs', 'buttermilk', 'chaas', 'lassi', 'khoya', 'khoa', 'tofu', 'batter', 'idli batter', 'dosa batter',
  ],
  meat: [
    'chicken', 'mutton', 'lamb', 'goat', 'beef', 'pork', 'fish', 'prawns', 'shrimp', 'crab', 'keema', 'mince', 'bacon',
    'ham', 'sausage', 'salami', 'salmon', 'tuna', 'turkey', 'seafood',
  ],
  bakery: [
    'bread', 'pav', 'bun', 'buns', 'croissant', 'bagel', 'muffin', 'cake', 'rusk', 'toast', 'naan', 'kulcha', 'tortilla',
    'wrap', 'pita', 'baguette', 'sourdough', 'bread crumbs',
  ],
  grains: [
    'rice', 'basmati', 'atta', 'flour', 'maida', 'besan', 'gram flour', 'corn flour', 'rice flour', 'rava', 'sooji',
    'suji', 'semolina', 'poha', 'oats', 'quinoa', 'millet', 'ragi', 'jowar', 'bajra', 'pasta', 'spaghetti', 'macaroni',
    'noodles', 'vermicelli', 'semiya', 'cornflakes', 'muesli', 'granola', 'couscous', 'barley', 'dalia',
  ],
  pulses: [
    'dal', 'daal', 'dhal', 'lentils', 'toor', 'arhar', 'moong', 'mung', 'masoor', 'urad', 'chana', 'chickpeas', 'chole',
    'rajma', 'kidney beans', 'black beans', 'lobia', 'soya chunks', 'soybean', 'horse gram',
  ],
  spices: [
    'salt', 'black salt', 'turmeric', 'haldi', 'chilli powder', 'chili powder', 'red chilli powder', 'kashmiri chilli', 'red chilli',
    'dried red chilli', 'garam masala', 'masala', 'cumin', 'cumin seeds', 'jeera', 'mustard', 'mustard seeds', 'rai', 'hing',
    'asafoetida', 'pepper', 'black pepper', 'peppercorns', 'cardamom', 'elaichi', 'cloves', 'laung', 'cinnamon',
    'dalchini', 'bay leaf', 'bay leaves', 'tej patta', 'coriander powder', 'dhania powder', 'coriander seeds', 'fennel',
    'saunf', 'ajwain', 'carom seeds', 'fenugreek seeds', 'methi seeds', 'kasuri methi', 'saffron', 'kesar', 'nutmeg',
    'mace', 'star anise', 'paprika', 'oregano', 'chilli flakes', 'mixed herbs', 'powder', 'seasoning', 'spices',
  ],
  pantry: [
    'oil', 'ghee', 'sugar', 'jaggery', 'gur', 'honey', 'tea', 'coffee', 'ketchup', 'sauce', 'vinegar', 'pickle', 'achar',
    'jam', 'peanut butter', 'coconut milk', 'desiccated coconut', 'nuts', 'almonds', 'cashews', 'raisins', 'walnuts',
    'pistachios', 'peanuts', 'groundnuts', 'dates', 'seeds', 'chia seeds', 'flax seeds', 'sesame', 'til', 'tamarind',
    'imli', 'stock', 'broth', 'stock cube', 'baking powder', 'baking soda', 'yeast', 'cocoa', 'chocolate', 'biscuits',
    'cookies', 'chips', 'namkeen', 'crackers', 'popcorn', 'protein powder', 'whey', 'milk powder', 'custard powder',
    'mayonnaise', 'mayo', 'syrup', 'chutney', 'paste', 'puree', 'olives', 'baked beans', 'juice', 'soda',
  ],
  frozen: ['frozen', 'ice cream', 'ice'],
  household: [
    'soap', 'dish soap', 'detergent', 'dishwash', 'washing powder', 'tissues', 'toilet paper', 'toilet roll',
    'kitchen towel', 'paper towel', 'foil', 'cling film', 'cling wrap', 'garbage bags', 'bin bags', 'trash bags', 'cleaner', 'sponge',
    'scrubber', 'napkins', 'shampoo', 'toothpaste', 'toothbrush', 'handwash', 'sanitiser', 'sanitizer',
    'bulb', 'matches', 'candles', 'diapers', 'wipes',
  ],
};

const PHRASES = new Map<string, Aisle>();
for (const [aisle, list] of Object.entries(AISLE_WORDS) as [Aisle, readonly string[]][]) {
  for (const phrase of list) {
    const key = itemKey(phrase);
    if (!PHRASES.has(key)) PHRASES.set(key, aisle);
  }
}

/**
 * Which part of the shop something is in, from its name. Two- and
 * three-word names are checked first ("coconut milk", "chilli powder"), then
 * single words with the last one first, since in "coconut oil" it's the oil
 * that decides. Anything unknown goes under Other.
 */
export function guessAisle(name: string): Aisle {
  const stems = words(name).map(stem);
  if (stems.includes('frozen')) return 'frozen';
  for (let n = Math.min(3, stems.length); n >= 2; n--) {
    for (let i = 0; i + n <= stems.length; i++) {
      const hit = PHRASES.get(stems.slice(i, i + n).join(' '));
      if (hit) return hit;
    }
  }
  for (let i = stems.length - 1; i >= 0; i--) {
    const hit = PHRASES.get(stems[i]);
    if (hit) return hit;
  }
  return 'other';
}

// ---------------------------------------------------------------- weeks

/** Monday of the week a date is in. */
export function mondayOf(date: string): string {
  return DateTime.fromISO(date, { zone: 'UTC' }).startOf('week').toISODate() as string;
}

/**
 * The week a shopping list is for: this week on weekdays, next week from
 * Saturday, when most families do the big shop.
 */
export function shoppingWeek(today: string): string {
  const day = DateTime.fromISO(today, { zone: 'UTC' });
  return day.weekday >= 6 ? addDays(mondayOf(today), 7) : mondayOf(today);
}

/**
 * The first day of a week that still needs buying or cooking for. Meals
 * already eaten are left out, so on Wednesday the list covers Wednesday to
 * Sunday. A week that's over is shown whole, as a record.
 */
export function countFrom(weekStart: string, today: string): string {
  const end = addDays(weekStart, 6);
  if (today > end || today < weekStart) return weekStart;
  return today;
}

// ---------------------------------------------------------------- the plan

export interface Ingredient {
  name: string;
  /** No quantity means "to taste": it's listed, without an amount. */
  quantity: number | null;
  /** A quantity without a unit is a count: "2 onions". */
  unit: Unit | null;
}

export interface PlanRecipe {
  id: string;
  title: string;
  emoji: string | null;
  servings: number;
  prepMinutes: number | null;
  ingredients: Ingredient[];
}

export interface PlannedMeal {
  day: string;
  meal: Meal;
  servings: number;
  recipe: PlanRecipe | null;
}

export interface NeededItem {
  key: string;
  name: string;
  aisle: Aisle;
  needed: Amounts;
  toTaste: boolean;
  sources: { recipeId: string; title: string; emoji: string | null; days: string[] }[];
}

const mealOrder = (m: PlannedMeal) => `${m.day}:${MEALS.indexOf(m.meal)}`;

/** Every ingredient of every planned meal from `from` to `to`, scaled to the servings planned and added up. */
export function neededItems(meals: PlannedMeal[], from: string, to: string): NeededItem[] {
  const items = new Map<string, NeededItem>();
  const sorted = meals.filter((m) => m.recipe && m.day >= from && m.day <= to).sort((a, b) => mealOrder(a).localeCompare(mealOrder(b)));
  for (const meal of sorted) {
    const recipe = meal.recipe!;
    const factor = meal.servings / recipe.servings;
    for (const ingredient of recipe.ingredients) {
      const key = itemKey(ingredient.name);
      if (!key) continue;
      let item = items.get(key);
      if (!item) {
        const name = ingredient.name.trim();
        item = { key, name, aisle: guessAisle(name), needed: {}, toTaste: false, sources: [] };
        items.set(key, item);
      }
      if (ingredient.quantity == null) {
        item.toTaste = true;
      } else {
        const [base, multiplier] = TO_BASE[ingredient.unit ?? 'pcs'];
        add(item.needed, base, ingredient.quantity * multiplier * factor);
      }
      let source = item.sources.find((s) => s.recipeId === recipe.id);
      if (!source) {
        source = { recipeId: recipe.id, title: recipe.title, emoji: recipe.emoji, days: [] };
        item.sources.push(source);
      }
      if (!source.days.includes(meal.day)) source.days.push(meal.day);
    }
  }
  return [...items.values()];
}

export interface Check {
  status: CheckStatus;
  covered: Amounts;
  checkedBy: string | null;
}

export type ItemState = 'todo' | 'more' | 'bought' | 'have' | 'staple';

export interface GroceryItem {
  key: string;
  name: string;
  aisle: Aisle;
  /** What's left to buy; for a ticked item, what was needed. */
  parts: Part[];
  /** For "more": what was already bought before the plan grew. */
  coveredParts: Part[];
  toTaste: boolean;
  state: ItemState;
  staple: boolean;
  checkedBy: string | null;
  sources: NeededItem['sources'];
}

/**
 * The shopping list. Ticked items stay ticked while the plan needs no more
 * than was bought; if someone plans another meal with paneer after the paneer
 * was bought, paneer comes back with just the extra amount. Staples (salt,
 * oil) go in their own "usually at home" group unless someone said they're
 * needed this week.
 */
export function groceryList(items: NeededItem[], checks: Map<string, Check>, staples: Set<string>): GroceryItem[] {
  const list = items.map((item): GroceryItem => {
    const check = checks.get(item.key);
    const staple = staples.has(item.key);
    const base = { key: item.key, name: item.name, aisle: item.aisle, toTaste: item.toTaste, staple, sources: item.sources };
    const all = displayParts(item.needed);
    if (staple && (!check || check.status === 'have')) {
      return { ...base, parts: all, coveredParts: [], state: 'staple', checkedBy: null };
    }
    if (check && check.status !== 'need') {
      const left = remaining(item.needed, check.covered);
      if (isEmpty(left)) return { ...base, parts: all, coveredParts: [], state: check.status, checkedBy: check.checkedBy };
      return { ...base, parts: displayParts(left), coveredParts: displayParts(check.covered), state: 'more', checkedBy: check.checkedBy };
    }
    return { ...base, parts: all, coveredParts: [], state: 'todo', checkedBy: check?.checkedBy ?? null };
  });
  return list.sort((a, b) => AISLES.indexOf(a.aisle) - AISLES.indexOf(b.aisle) || a.name.localeCompare(b.name));
}

export interface PrepItem {
  recipeId: string;
  title: string;
  emoji: string | null;
  /** All the servings planned from `from` to `to`, to cook in one go. */
  servings: number;
  prepMinutes: number | null;
  meals: { day: string; meal: Meal }[];
  /** The recipe's ingredients, scaled to all those servings. */
  ingredients: Ingredient[];
}

/** What to cook on prep day: each recipe once, with every serving it's planned for. */
export function prepList(meals: PlannedMeal[], from: string, to: string): PrepItem[] {
  const items = new Map<string, { item: PrepItem; recipe: PlanRecipe }>();
  const sorted = meals.filter((m) => m.recipe && m.day >= from && m.day <= to).sort((a, b) => mealOrder(a).localeCompare(mealOrder(b)));
  for (const meal of sorted) {
    const recipe = meal.recipe!;
    let entry = items.get(recipe.id);
    if (!entry) {
      const item: PrepItem = { recipeId: recipe.id, title: recipe.title, emoji: recipe.emoji, servings: 0, prepMinutes: recipe.prepMinutes, meals: [], ingredients: [] };
      entry = { item, recipe };
      items.set(recipe.id, entry);
    }
    entry.item.servings += meal.servings;
    entry.item.meals.push({ day: meal.day, meal: meal.meal });
  }
  return [...items.values()].map(({ item, recipe }) => {
    const factor = item.servings / recipe.servings;
    const ingredients = recipe.ingredients.map((i) => ({ ...i, quantity: i.quantity == null ? null : Math.round(i.quantity * factor * 100) / 100 }));
    return { ...item, ingredients };
  });
}
