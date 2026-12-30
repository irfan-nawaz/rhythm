import type { Aisle, Meal, Unit } from '@/lib/api';

export const MEALS: readonly Meal[] = ['breakfast', 'lunch', 'dinner', 'snack'];

export const AISLE_EMOJI: Record<Aisle, string> = {
  produce: '🥬',
  dairy: '🥛',
  meat: '🍗',
  bakery: '🍞',
  grains: '🌾',
  pulses: '🫘',
  spices: '🌶️',
  pantry: '🫙',
  frozen: '🧊',
  household: '🧽',
  other: '🛒',
};

/** Units read in fractions in a kitchen: 1½ tbsp, ¾ cup, 2½ onions. Weights and volumes stay decimal: 1.25 kg. */
const FRACTION_UNITS: ReadonlySet<Unit> = new Set(['tsp', 'tbsp', 'cup', 'pcs', 'bunch', 'pack']);
const FRACTIONS: [number, string][] = [
  [1 / 4, '¼'],
  [1 / 3, '⅓'],
  [1 / 2, '½'],
  [2 / 3, '⅔'],
  [3 / 4, '¾'],
];

export function formatAmount(quantity: number, unit: Unit | null, locale: string): string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  if (!unit || !FRACTION_UNITS.has(unit)) return number.format(quantity);
  const whole = Math.floor(quantity + 1e-9);
  const rest = quantity - whole;
  if (rest < 0.02) return number.format(whole);
  const match = FRACTIONS.find(([value]) => Math.abs(rest - value) < 0.02);
  if (!match) return number.format(quantity);
  return whole === 0 ? match[1] : `${number.format(whole)}${match[1]}`;
}

/** "Wed 18 Nov" style labels need noon UTC so no time zone shifts the day. */
export function weekdayShort(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

/** The planned servings as a multiple of what the recipe makes, for scaling its ingredients. */
export function scaled(quantity: number | null, from: number, to: number): number | null {
  return quantity == null ? null : Math.round(((quantity * to) / from) * 100) / 100;
}

/** Read and write the kitchen group someone picked last. Storage can be missing or throw. */
const GROUP_KEY = 'rhythm.kitchen.group';
export function storedGroup(): string | null {
  try {
    return window.localStorage.getItem(GROUP_KEY);
  } catch {
    return null;
  }
}
export function storeGroup(id: string): void {
  try {
    window.localStorage.setItem(GROUP_KEY, id);
  } catch {
    // private mode: the choice lasts for this page only
  }
}
