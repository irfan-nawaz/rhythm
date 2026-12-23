import { isHindi } from './checks.js';
import type { Draft } from './drafts.js';

// Typing "yes" under a card instead of tapping it. No model reads this: the
// message has to be one of these words and nothing else, and there has to be
// exactly one card to say yes to. Anything longer ("yes but at 8") is a new
// question.

const YES = new Set(['yes', 'y', 'yep', 'yeah', 'yes please', 'ok', 'okay', 'sure', 'do it', 'go ahead', 'add it', 'save it', 'log it', 'confirm', 'approve', 'correct', 'haan', 'ha', 'theek hai', 'हाँ', 'हां', 'जी', 'ठीक है', 'कर दो']);
const NO = new Set(['no', 'n', 'nope', 'no thanks', 'cancel', "don't", 'dont', 'never mind', 'nevermind', 'nahi', 'nahin', 'नहीं', 'मत करो', 'रहने दो']);

const normal = (text: string) => text.trim().toLowerCase().replace(/[.!,।]+$/g, '').replace(/’/g, "'").replace(/\s+/g, ' ');

export const isYes = (text: string) => YES.has(normal(text));
export const isNo = (text: string) => NO.has(normal(text));

/** The reply to a plain yes or no under one waiting card, or null when it's something for the model. */
export async function quickReply(text: string, waiting: Draft[], approve: (id: string) => Promise<Draft>, decline: (id: string) => Promise<Draft>): Promise<string | null> {
  const yes = isYes(text);
  if (!yes && !isNo(text)) return null;
  const hindi = isHindi(text);
  if (waiting.length === 0) return null;
  if (waiting.length > 1) return hindi ? 'यहाँ एक से ज़्यादा कार्ड हैं। जो चाहिए उसका बटन दबाएँ।' : 'There is more than one card. Tap the button on the ones you want.';
  const draft = yes ? await approve(waiting[0]!.id) : await decline(waiting[0]!.id);
  if (draft.status === 'failed') return hindi ? `यह नहीं हो पाया: ${draft.error}` : `That didn't work: ${draft.error}.`;
  if (draft.status === 'declined') return hindi ? 'ठीक है, कुछ नहीं बदला।' : 'Okay, nothing changed.';
  return hindi ? 'हो गया।' : 'Done.';
}
