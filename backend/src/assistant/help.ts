import { helpPages, type HelpPage } from '../scripts/catalog/help.js';
import { plain } from './words.js';

// Finds the help pages a question is about. By words and not by meaning, so
// there's no vector database and nothing to keep up to date: some 25 short
// pages fit in memory, and each lists the words people use for it, in English,
// in Hindi and in Hindi typed with Latin letters. test/help.test.ts asks
// everyday questions and fails when too few of them find their page.

/** Words that say nothing about the subject. */
const EMPTY = new Set(
  `a about after again all already also always am an and another any anything are as at back be because been before being both but by can could did do does doing don each else even ever for from get gets give go goes going
  got had has have having he her here him his how i if in into is it its just keep keeps let like ll lot m made make makes many may me might more most much must my need needs never new next no not now of off often on one only or
  other our out over please put question re really rhythm right s same say says she should since so some someone something still such sure t take than that the their them then there these they thing things this those through to
  together too try twice two under until up us use used using ve very want wants was way we well were what when where which while who whom whose why will with without won would yes you your
  aap aapka aur bata batao bhi chahiye ek ha hai hain ho hoga hona hota hoti hu hum hamara is ise isme iska jo ka kab kaha kahan kaise kar kare karen karna karne karo karta karte karu karun karke kaun ke ki kis kitna kitne ko koi
  kuch kya kyo kyon kyu kyun main mai me mein mera mere meri mujhe na nahi nahin ne nhi par pe pehle phir raha rahi rahe sab sakta sakte sakti se tha thi to toh tum uska usko wala wali wo woh ya yah ye yeh
  अपना अपनी अपने आप आपका इस इसे इसमें उस उसे एक और कब कर करना करने करता करते करें करो करूं कहां का कि किस कितना कितने की कुछ के कैसे को कोई कौन क्या क्यों चाहिए जो तक तुम तो था थी थे दो न नहीं ना ने पर फिर बताओ बहुत भी मुझे में मेरा मेरी
  मेरे मैं यह या ये रहा रही रहे लिए लेकिन वह वाला वाली वो सकता सकती सकते सब से हम हमारा ही हुआ हुई हूं है हैं हो होगा होता होती होना`
    .split(/\s+/)
    .map(fold),
);

/** The same word however it's typed: Hindi with or without the dot under a letter, ँ or ं. */
function fold(word: string): string {
  return word.normalize('NFKD').replaceAll('\u093C', '').replaceAll('\u0901', '\u0902');
}

const HINDI_ENDINGS = /(?<=..)(?:ाएंगी|ाएंगे|ाऊंगी|ाऊंगा|ाएगी|ाएगा|ाओगी|ाओगे|ाऊं|ियां|ियों|ाओं|ाएं|ाइए|ाना|ाने|ाता|ाते|ाती|ाया|ाए|ाई|ाओ|ना|ने|नी|ता|ते|ती|ों|ें|ीं|ूं|ां|ो|े|ू|ु|ी|ि|ा)$/;

/** Reminders, reminded and reminding are one word, and so are हटाना and हटाऊँ. Rough on purpose: the same rough form on both sides is all it takes. */
function stem(word: string): string {
  if (/[\u0900-\u097F]/.test(word)) return word.length > 3 ? word.replace(HINDI_ENDINGS, '') : word;
  let s = word.length > 3 ? word.replace(/ies$/, 'y').replace(/(?<![su])s$/, '') : word;
  s = s.replace(/^(.{3,})(?:ing|ed)$/, '$1').replace(/^(.{5,})(?:er|ion|ly)$/, '$1');
  return s.length > 3 ? s.replace(/e$/, '').replace(/([^aeiou])\1$/, '$1') : s;
}

/** The words of a text that say something, in their rough form. */
export function terms(text: string): string[] {
  return plain(text)
    .split(' ')
    .map(fold)
    .filter((w) => w.length > 1 && !EMPTY.has(w))
    .map(stem);
}

// The usual formula for this, BM25: a word counts for more when few pages have
// it, for less every time it's repeated, and for less on a long page.
const TITLE = 3;
const WORDS = 3;
const REPEAT = 1.2;
const LONG = 0.4;

interface Indexed {
  page: HelpPage;
  counts: Map<string, number>;
  length: number;
}

function index(pages: HelpPage[]): { pages: Indexed[]; rare: Map<string, number>; usualLength: number } {
  const indexed = pages.map((page): Indexed => {
    const counts = new Map<string, number>();
    const add = (text: string, worth: number) => {
      for (const term of terms(text)) counts.set(term, (counts.get(term) ?? 0) + worth);
    };
    add(page.title, TITLE);
    add(page.words, WORDS);
    add(page.body, 1);
    return { page, counts, length: terms(page.body).length };
  });
  const on = new Map<string, number>();
  for (const { counts } of indexed) for (const term of counts.keys()) on.set(term, (on.get(term) ?? 0) + 1);
  const rare = new Map([...on].map(([term, n]) => [term, Math.log(1 + (pages.length - n + 0.5) / (n + 0.5))]));
  return { pages: indexed, rare, usualLength: indexed.reduce((sum, p) => sum + p.length, 0) / indexed.length };
}

let indexed: ReturnType<typeof index> | undefined;

/** The pages that fit best, best first. Empty when none has any of the words. */
export function searchHelp(question: string, atMost = 3): HelpPage[] {
  indexed ??= index(helpPages);
  const { pages, rare, usualLength } = indexed;
  const wanted = [...new Set(terms(question))];
  return pages
    .map(({ page, counts, length }) => {
      const score = wanted.reduce((sum, term) => {
        const n = counts.get(term) ?? 0;
        return sum + ((rare.get(term) ?? 0) * n * (REPEAT + 1)) / (n + REPEAT * (1 - LONG + (LONG * length) / usualLength));
      }, 0);
      return { page, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, atMost)
    .map(({ page }) => page);
}
