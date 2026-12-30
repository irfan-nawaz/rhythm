import { DateTime } from 'luxon';
import { addDays, type Schedule } from '../domain/schedule.js';

// Between what people say and what the database holds: "monday", "31 dec" and
// "9 pm" become dates and times, and schedules become short English phrases.
// The model passes on what someone said, and the arithmetic happens here, so a
// small model never has to work out which date next Friday is.

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const SHORT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** 1 = Monday ... 7 = Sunday, from "mon", "Monday" or "mondays". */
export function readWeekday(text: string): number | null {
  const word = text.trim().toLowerCase().replace(/s$/, '');
  if (word.length < 2) return null;
  const at = WEEKDAYS.findIndex((day) => day.startsWith(word));
  return at === -1 ? null : at + 1;
}

const realDate = (iso: string) => (DateTime.fromISO(iso, { zone: 'UTC' }).isValid ? iso : null);

/**
 * A day someone named, as a date: "today", "friday", "in 3 days", "2026-12-31",
 * "31 dec" or "the 5th". `towards` decides which Friday, or which 5th: the next
 * one for something to do, the last one for something done.
 */
export function readDay(text: string, today: string, towards: 'ahead' | 'back' = 'ahead'): string | null {
  const said = text.trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
  const iso = /^\d{4}-\d{2}-\d{2}/.exec(said)?.[0];
  if (iso) return realDate(iso);
  const named: Record<string, number> = { today: 0, tonight: 0, now: 0, tomorrow: 1, yesterday: -1, 'day after tomorrow': 2, 'the day after tomorrow': 2, 'day before yesterday': -2, 'the day before yesterday': -2 };
  if (said in named) return addDays(today, named[said]!);
  const now = DateTime.fromISO(today, { zone: 'UTC' });
  const distance = /^(?:in )?(an?|\d{1,3}) (day|week|month)s?( ago)?$/.exec(said);
  if (distance) {
    const count = (/^an?$/.test(distance[1]!) ? 1 : Number(distance[1])) * (distance[3] ? -1 : 1);
    return now.plus({ [`${distance[2]}s`]: count }).toISODate();
  }
  const end = /^(?:by |at |until )?(?:the )?end of (?:the |this )?(next )?([a-z]+)(?: (20\d{2}))?$/.exec(said);
  if (end) {
    const month = end[2]!.length < 3 ? -1 : MONTHS.findIndex((m) => m.startsWith(end[2]!));
    if (end[2] !== 'month' && month === -1) return null;
    const start = end[2] === 'month' ? now.plus({ months: end[1] ? 1 : 0 }) : now.set({ year: end[3] ? Number(end[3]) : now.year, day: 1, month: month + 1 });
    // May is this year's until it's over, then next year's.
    const day = start.endOf('month');
    return (end[2] !== 'month' && !end[3] && day.toISODate()! < today ? day.plus({ days: 1 }).plus({ years: 1 }).minus({ days: 1 }) : day).toISODate();
  }

  const weekday = readWeekday(said.replace(/^(on|this|next|last|coming) /, ''));
  if (weekday) {
    // "Monday" said on a Monday means today; "next Monday" and "last Monday" don't.
    const skip = /^(next|last) /.test(said);
    for (let i = skip ? 1 : 0; i <= 7; i += 1) {
      const day = now.plus({ days: towards === 'ahead' ? i : -i });
      if (day.weekday === weekday) return day.toISODate();
    }
  }

  const number = /(?:^|\D)(\d{1,2})(?:st|nd|rd|th)?(?:\D|$)/.exec(said);
  if (!number) return null;
  const dayOfMonth = Number(number[1]);
  const month = MONTHS.findIndex((m) => said.split(' ').some((word) => word.length >= 3 && m.startsWith(word)));
  const year = /\b(20\d{2})\b/.exec(said);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (month !== -1) {
    const inYear = (y: number) => realDate(`${y}-${pad(month + 1)}-${pad(dayOfMonth)}`);
    if (year) return inYear(Number(year[1]));
    const candidates = [now.year - 1, now.year, now.year + 1].map(inYear).filter((d): d is string => d !== null);
    return (towards === 'ahead' ? candidates.find((d) => d >= today) : candidates.findLast((d) => d <= today)) ?? null;
  }
  // Just a day of the month: this month's, or the next or previous one.
  if (!/^(on )?(the )?\d{1,2}(st|nd|rd|th)?$/.test(said)) return null;
  for (let i = 0; i <= 12; i += 1) {
    const date = realDate(`${now.plus({ months: towards === 'ahead' ? i : -i }).toFormat('yyyy-MM')}-${pad(dayOfMonth)}`);
    if (date && (towards === 'ahead' ? date >= today : date <= today)) return date;
  }
  return null;
}

/** "HH:MM" from "21:30", "9 pm", "9.30am" or "7". Null if it isn't a time. */
export function readTime(text: string): string | null {
  const said = text.trim().toLowerCase();
  if (said === 'noon' || said === 'midday') return '12:00';
  if (said === 'midnight') return '23:59';
  const match = /^(?:at |by )?(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?(?: o'?clock)?$/.exec(said);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const half = match[3]?.[0];
  if (half && (hour < 1 || hour > 12)) return null;
  if (half === 'p' && hour < 12) hour += 12;
  if (half === 'a' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

// Words for a time of day, in English and Hindi (also as people type it in
// Latin letters). A digit counts too: "at 9", "21:30", "९ बजे".
const TIME_WORDS =
  /[\d०-९]|\b(noon|midnight|morning|afternoon|evening|night|tonight|breakfast|lunch|dinner|bed|bedtime|wake|sunrise|sunset|o'?clock|half past|quarter|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|subah|dopahar|shaam|sham|raat|baje)\b|सुबह|दोपहर|शाम|रात|बजे/i;

/** Did someone say anything about a time? If not, a time the model came up with is made up. */
export const mentionsTime = (said: string) => TIME_WORDS.test(said);

/**
 * Did someone say this number, or one close to it ("74 and a half" for 74.5)?
 * When they wrote no number at all it may have been in words, and when nobody
 * knows what they wrote there's nothing to compare it with: then it passes.
 */
export function mentionsNumber(said: string | undefined, value: number): boolean {
  const numbers = (said ?? '').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966)).match(/\d+(?:[.,]\d+)?/g) ?? [];
  return numbers.length === 0 || numbers.some((n) => Math.abs(Number(n.replace(',', '.')) - value) < 1);
}

/** "Tue 22 Dec", with the year only when it isn't this one. */
export function shortDate(date: string, today: string): string {
  return DateTime.fromISO(date, { zone: 'UTC' }).toFormat(date.slice(0, 4) === today.slice(0, 4) ? 'ccc d LLL' : 'ccc d LLL yyyy');
}

/** "today", "tomorrow", "yesterday" or "Fri 25 Dec". */
export function dayWord(date: string, today: string): string {
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  if (date === addDays(today, -1)) return 'yesterday';
  return shortDate(date, today);
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** How a task repeats, in words: "every day by 09:00", "Mon, Wed and Fri by 18:00". */
export function scheduleWords(s: Schedule, today: string): string {
  const by = `by ${s.dueTime}`;
  const days = (s.daysOfWeek ?? []).map((d) => SHORT_DAYS[d - 1]);
  switch (s.scheduleType) {
    case 'daily':
      return `every day ${by}`;
    case 'weekly':
      return `every ${days.length > 1 ? `${days.slice(0, -1).join(', ')} and ${days.at(-1)}` : days[0]} ${by}`;
    case 'weekly_quota':
      return `${s.timesPerWeek === 1 ? 'once' : `${s.timesPerWeek} times`} a week`;
    case 'once':
      return `once, ${dayWord(s.startDate ?? today, today)} ${by}`;
    case 'monthly':
      return `every month on ${s.dayOfMonth === 31 ? 'the last day' : `the ${ordinal(s.dayOfMonth ?? 1)}`} ${by}`;
    case 'yearly':
      return `every year on ${s.dayOfMonth} ${DateTime.fromObject({ month: s.monthOfYear ?? 1 }).toFormat('LLLL')} ${by}`;
    case 'every_n_days':
      return `every ${s.intervalDays} days ${by}`;
    case 'after_done':
      return `${s.intervalDays} ${s.intervalDays === 1 ? 'day' : 'days'} after it was last done, ${by}`;
  }
}

/** Lowercase letters and digits only, so "B.P. Tablet!" and "bp tablet" match. */
export const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/** Text somebody typed, on one line and not too long: for a place where a line break could look like a new instruction. */
export const oneLine = (text: string, length = 60) => clip(text.replace(/[\s\p{Cc}]+/gu, ' ').trim(), length);

export const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);

/** "₹2,400", the way the app writes it for someone in India; other currencies the English way. */
export const moneyText = (amount: number, currency: string) =>
  new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en', { style: 'currency', currency, maximumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount);
