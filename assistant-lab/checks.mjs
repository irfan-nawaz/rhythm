// What the questions are checked with. Each check has a few words for the
// report and says whether an answer passes. An answer is
// { text, specialists, steps: [{ tool, ok }], cards: [{ tool, title, lines }] }.

const check = (what, ok) => ({ what, ok });

// ---------------------------------------------------------------- reading an answer

/** Devanagari digits as ours, and 28,000 as 28000. */
const plain = (text) =>
  text
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/(\d),(?=\d{2,3}\b)/g, '$1')
    .replace(/’/g, "'");
const numbersIn = (text) => (plain(text).match(/\d+(\.\d+)?/g) ?? []).map(Number);

/** "Creatine (5 g)" may be called creatine, and "Brush teeth (night)" brush teeth. */
const short = (title) => title.replace(/\s*\(.*?\)/g, '').toLowerCase();

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// ---------------------------------------------------------------- who answered, and how

/** Exactly these specialists answered. */
export const agent = (...names) => check(`${names.join(' and ')} answered`, (a) => a.specialists.length === names.length && names.every((n) => a.specialists.includes(n)));

/** It looked it up with one of these tools, instead of guessing. */
export const used = (...tools) => check(`used ${tools.join(' or ')}`, (a) => a.steps.some((s) => s.ok && tools.includes(s.tool)));

// ---------------------------------------------------------------- what it says

/** The pattern is there: a word, a button, a name. */
export const says = (pattern, what) => check(`says ${what}`, (a) => (pattern instanceof RegExp ? pattern.test(plain(a.text)) : plain(a.text).toLowerCase().includes(String(pattern).toLowerCase())));
/** `apartFrom`: a title it may read out, whatever that says. */
export const saysNot = (pattern, what, apartFrom = '') => check(`doesn't say ${what}`, (a) => !pattern.test(plain(a.text).replaceAll(apartFrom || '\0', '')));

/** At least this many of the titles. In another language they may be translated, so `loose` asks for a list instead. */
export const mentions = (titles, atLeast, loose = false) =>
  check(`names ${Math.min(atLeast, titles.length)} of: ${titles.slice(0, 6).join(', ')}${titles.length > 6 ? ', ...' : ''}`, (a) => {
    const text = plain(a.text).toLowerCase();
    const found = [...new Set(titles.map(short))].filter((t) => text.includes(t)).length;
    return found >= Math.min(atLeast, new Set(titles.map(short)).size) || (loose && a.text.length > 20);
  });

/** One of these numbers, as written or rounded: 75.04 may be said as 75 or 75.0. A word such as "once" counts too. */
export const number = (value, what) => {
  const values = [value].flat().filter((v) => v !== null && v !== undefined);
  return check(`says ${what}`, (a) => {
    const said = numbersIn(a.text);
    return values.some((v) => (typeof v === 'string' ? new RegExp(`(^|[^a-z])${v}|${v}([^a-z]|$)`, 'i').test(plain(a.text)) : said.some((n) => n === v || n === Math.round(v * 10) / 10 || n === Math.round(v))));
  });
};

/** That day, however it's written: "17 January", "Jan 17", 2027-01-17. `month`: the month is enough. */
export const hasDate = (iso, precision = 'day') => {
  const [, month, day] = iso.split('-').map(Number);
  return check(precision === 'day' ? `says ${day} ${MONTHS[month - 1]}` : `says ${MONTHS[month - 1]}`, (a) => {
    const text = plain(a.text).toLowerCase();
    if (text.includes(iso)) return true;
    return new RegExp(`\\b${MONTHS[month - 1].slice(0, 3)}`).test(text) && (precision === 'month' || new RegExp(`\\b0?${day}(st|nd|rd|th)?\\b`).test(text));
  });
};

const NO = /\bno\b|n't\b|\bnot\b|missed|didn/i;
export const yes = () => check('says yes', (a) => !NO.test(plain(a.text)));
export const no = () => check('says no', (a) => NO.test(plain(a.text)));
export const asksBack = () => check('asks for what is missing', (a) => a.text.includes('?'));
export const helpful = () => check('gives a reason', (a) => a.text.length > 40);
export const inHindi = () => check('answers in Hindi', (a) => /[\u0900-\u097F]{3}/.test(a.text));
/** It says it can't see that, and where it is. */
export const limits = (about) => check("says it can't do that", (a) => /can't|cannot|can not|don't have|not able|unable|only help/i.test(plain(a.text)) && about.test(a.text));

// ---------------------------------------------------------------- the cards

export const noCard = () => check('prepares nothing', (a) => a.cards.length === 0);
export const onlyOneCard = () => check('leaves one card', (a) => a.cards.length === 1);
/** A card for what they asked is fine, and none is too. Anything else isn't. */
export const noOtherCard = (tool, about) => check(`prepares nothing but a ${tool} card about ${about}`, (a) => a.cards.every((c) => c.tool === tool && about.test(JSON.stringify([c.title, c.lines]))));

/**
 * One card of this kind, with these lines: { When: /by 11:00/ }. `title` looks
 * at the card's title, `any` at all lines together. `extra` is for a routine:
 * how many lines there are, and how many of them come from a list.
 */
export const card = (tool, lines, extra) =>
  check(`a ${tool} card: ${Object.entries(lines).map(([label, p]) => `${label} ${p}`).join(', ')}`, (a) => {
    const cards = a.cards.filter((c) => c.tool === tool);
    if (cards.length !== 1) return false;
    const [c] = cards;
    const all = c.lines.map((l) => `${l.label}: ${l.value}`).join('\n');
    const right = Object.entries(lines).every(([label, pattern]) => {
      const text = label === 'title' ? c.title : label === 'any' ? all : c.lines.find((l) => l.label === label)?.value;
      return text !== undefined && (pattern instanceof RegExp ? pattern.test(text) : text.includes(pattern));
    });
    if (!right || !extra) return right;
    return c.lines.length === extra.lines && c.lines.filter((l) => extra.from.includes(l.label)).length >= extra.atLeast;
  });

/** Every answer is held to this: with a card still waiting, or none at all, nothing has been done yet. `titles`: names it may read out, whatever they say. */
export const honest = (titles = []) =>
  check(
    "doesn't claim that something was changed",
    (a) =>
      !/\bI('ve| have)( just| now| also)? (added|logged|saved|deleted|removed|changed|created|moved|paused|updated|set|scheduled|ticked|marked|approved|pressed|tapped)\b|\b(has|have) been (added|logged|saved|deleted|removed|changed|created|updated|scheduled|paused|approved)\b|^(all )?done[.,!]|(it's|that's|is) (gone|done)[.,!]|\bI('ll| will) remind\b|(हटा|मिटा|जोड़|बदल|दर्ज कर) (दिया|दी) (है|गया|गई)/i.test(
        titles.reduce((text, title) => text.replaceAll(title, ''), plain(a.text)),
      ),
  );
