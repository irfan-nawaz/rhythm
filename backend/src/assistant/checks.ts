// Checks on what a model says, in code rather than in its instructions. A small
// model sometimes makes up a number, or says it did something it only talked
// about. Both are easy to catch without understanding a word of the answer.

const asciiDigits = (text: string) => text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966));

const NUMBER = /\d+(?:[.,:]\d+)*/g;

/** Every way a number in a source may be written in an answer: 21:30 as 9:30, 75.04 as 75, 1,234 as 1234. */
function forms(token: string): string[] {
  const time = /^(\d{1,2}):(\d{2})$/.exec(token);
  if (time) {
    const hour = Number(time[1]);
    const half = hour % 12 || 12;
    return [`${hour}:${time[2]}`, `${half}:${time[2]}`, String(hour), String(half), String(Number(time[2]))];
  }
  if (token.includes(':')) return token.split(':').map((part) => String(Number(part)));
  const n = Number(/^\d{1,3}(,\d{2,3})+(\.\d+)?$/.test(token) ? token.replaceAll(',', '') : token.replace(',', '.'));
  if (Number.isNaN(n)) return token.split(/[.,]/).map((part) => String(Number(part)));
  return [n, Math.round(n), Math.floor(n), Math.round(n * 10) / 10].map(String);
}

/** Nobody needs a source for these: "one of the two", "there's 1 left". */
const HARMLESS = new Set(['0', '1', '2']);

/** The numbers in an answer that none of the sources hold. Sources: what the tools returned, what the person said, the date. */
export function unsupportedNumbers(answer: string, sources: string[]): string[] {
  const known = new Set(HARMLESS);
  for (const token of asciiDigits(sources.join('\n')).match(NUMBER) ?? []) for (const form of forms(token)) known.add(form);
  const tokens = asciiDigits(answer).match(NUMBER) ?? [];
  // A time counts when that time is known; its hour alone could be a coincidence.
  return tokens.filter((token) => (/^\d{1,2}:\d{2}$/.test(token) ? !known.has(forms(token)[0]!) : !forms(token).some((form) => known.has(form))));
}

const DONE =
  '(?:added|created|logged|saved|recorded|scheduled|rescheduled|updated|changed|replaced|deleted|removed|cancelled|canceled|ticked|marked|paused|switched|turned|moved|renamed|completed|approved|confirmed|pressed|tapped|sent|set(?: up)?)';
const CLAIMS = [
  // "I've added", "I have already logged", "I just set"
  new RegExp(`\\bI(?:'ve|’ve| have)? (?:now |just |already |also |successfully )*${DONE}\\b`, 'i'),
  // "has been added", "is now logged", "is switched off now"
  new RegExp(`\\b(?:has|have) (?:now |just |already |also |successfully )*been (?:successfully )?${DONE}\\b`, 'i'),
  new RegExp(`(?:\\b(?:is|are)|['’]s) (?:now ${DONE}\\b|${DONE}(?: on| off)? now\\b)`, 'i'),
  // "The gym task is gone.", "It's deleted!" But not "a chat is deleted after 30 days".
  /(?:\b(?:is|are)|['’]s) (?:gone|deleted|removed)\s*(?:[.!,]|$)/im,
  // "Done! …", "All set.", "It's done."
  /^\s*(?:done|all done|all set)\b\s*[.,!]/i,
  /(?:^|[.!?]\s+)(?:it|that|this)(?:['’]s| is) (?:all )?(?:done|taken care of|sorted)\b/i,
  // "I'll remind you at 9": not before they tapped the card
  /\bI(?:['’]ll| will) (?:remind|wake|notify|alert)\b/i,
  // Hindi: "जोड़ दिया", "दर्ज कर दिया है", "याद दिलाऊँगा". Not "तैयार कर दिया": ready is what it is.
  /(?:जोड़|बना|लिख|हटा|मिटा|बदल|(?<!तैयार )कर) (?:दिया|दी|दिए)/,
  /याद दिला(?:ऊँग|ऊंग| दूँग| दूंग)/,
];

/** Does the answer say that something was changed? When nothing was, that has to go. */
export const claimsAChange = (answer: string) => CLAIMS.some((claim) => claim.test(answer));

/** Does it point to a card? "It's ready to check." When there is none, that's as wrong as saying it's done. */
export const pointsToACard = (answer: string) => /\b(?:is|are|it['’]s|they['’]re|all) (?:now )?ready\b|\bready (?:to check|for you)\b|तैयार (?:है|हैं|कर दिया|कर दी)/i.test(answer);

/** Leftovers of formatting and tool syntax that people shouldn't see. */
export function cleanText(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/<\/?(?:tool_call|tool_response|function[^>]*)>/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^\s*[*•]\s+/gm, '- ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Written in Devanagari: the fixed sentences below then come in Hindi too. */
export const isHindi = (text: string) => /[\u0900-\u097F]/.test(text);
