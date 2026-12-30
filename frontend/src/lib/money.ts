import type { AccountKind, AssetClass, MoneyCategory } from '@/lib/api';

/**
 * Rupees are grouped in lakhs and crores (₹13,49,000), so Indian English or
 * Hindi formatting is used for INR whatever the app's language.
 */
function localeFor(locale: string, currency: string): string {
  if (currency !== 'INR') return locale;
  return locale === 'hi' ? 'hi-IN' : 'en-IN';
}

/** "₹28,000", "$1,250.50", "-₹2,400". Whole amounts drop the paise or cents. */
export function formatMoney(amount: number, currency: string, locale: string): string {
  const whole = Number.isInteger(Math.round(amount * 100) / 100);
  return new Intl.NumberFormat(localeFor(locale, currency), {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(amount);
}

/** "₹13.5L", "$1.3M": for chart axes and tight spaces. */
export function formatMoneyShort(amount: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(localeFor(locale, currency), {
    style: 'currency',
    currency,
    notation: 'compact',
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  }).format(amount);
}

/** The symbol alone, for an amount input's prefix. */
export function currencySymbol(currency: string, locale: string): string {
  return (
    new Intl.NumberFormat(localeFor(locale, currency), { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0)
      .find((p) => p.type === 'currency')?.value ?? currency
  );
}

export const CATEGORY_EMOJI: Record<MoneyCategory, string> = {
  groceries: '🛒',
  housing: '🏠',
  bills: '🧾',
  eating_out: '🍜',
  transport: '🚌',
  health: '💊',
  kids: '🧸',
  shopping: '🛍️',
  fun: '🎬',
  travel: '✈️',
  family: '👪',
  insurance: '🛡️',
  loans: '🏦',
  saving: '📈',
  other: '📦',
  salary: '💼',
  business: '🏪',
  interest: '🪙',
  gift: '🎁',
  other_income: '➕',
};

/** What a new account counts as unless changed; matches the API's defaults. */
export const DEFAULT_CLASS: Record<AccountKind, AssetClass> = {
  bank: 'cash',
  cash: 'cash',
  deposit: 'debt',
  stocks: 'equity',
  funds: 'equity',
  retirement: 'debt',
  gold: 'gold',
  property: 'other',
  other: 'other',
};
export const SPENDABLE_KINDS: readonly AccountKind[] = ['bank', 'cash'];

/** A few common currencies first; any ISO code works through the API. */
export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD', 'SAR', 'JPY', 'CHF', 'NZD', 'ZAR', 'BDT', 'LKR', 'NPR', 'PKR', 'MYR', 'HKD', 'QAR'];

/** Money typed in a form: "1,24,000" or "1240.50" become numbers. */
export function parseAmount(text: string): number | null {
  const cleaned = text.replace(/[^\d.-]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
