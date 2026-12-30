import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HttpException } from '@nestjs/common';
import { InvalidInputError } from '../domain/errors.js';
import { assistantSentBack } from '../metrics.js';
import { claimsAChange, cleanText, isHindi, pointsToACard, unsupportedNumbers } from './checks.js';
import { ModelError, type Answer, type Ask, type JsonSchema, type Model, type ToolCall, type ToolSpec, type Turn } from './model.js';
import { COORDINATOR_FORM, coordinatorPrompt, specialistPrompt, type Helper, type Situation } from './specialists.js';
import { toolsOf } from './tools/index.js';
import { ToolError, type Card, type SpecialistName, type Tool, type ToolContext } from './tools/tool.js';
import { clip } from './words.js';

// How a question becomes an answer:
//
//   1. The coordinator reads it and says which specialist should answer, or
//      splits it when it holds two separate questions.
//   2. Each specialist works in a loop with its own few tools: the model says
//      what it wants to see, this code looks it up and shows it, until the model
//      has enough to answer. Tools that change something only prepare a card.
//   3. Every answer is checked before anyone sees it (checks.ts).
//
// Several small specialists rather than one that does everything, because a
// small model picks the right tool from seven far more often than from twenty.

/** Look-ups and tries for one part of a question. */
const MAX_STEPS = 7;
const MAX_PARTS = 3;
/** Earlier messages a specialist sees, and how much of each. */
const HISTORY_TURNS = 6;
const HISTORY_CHARS = 600;
const RESULT_CHARS = 6000;

export interface Step {
  specialist: Helper;
  tool: string;
  ok: boolean;
}

/** One time the model was asked: what it took, what came back and what became of it. Kept as long as the answer (chats.ts). */
export interface Call {
  helper: 'coordinator' | Helper;
  model: string;
  tokensIn: number | null;
  tokensOut: number | null;
  ms: number;
  /** What it wrote, before any check. */
  said: string;
  /** The tools it wanted, and what they returned. */
  tools: { name: string; input: object; result: string }[];
  /** Why the answer was refused, why there was none, or why another model gave it. */
  problem: string | null;
}

export interface NewDraft {
  tool: string;
  payload: object;
  card: Card;
  about: string;
}

export interface Outcome {
  text: string;
  specialists: Helper[];
  steps: Step[];
  drafts: NewDraft[];
}

export interface Question {
  model: Model;
  ctx: ToolContext;
  text: string;
  /** Earlier messages of this chat, oldest first. */
  history: { role: 'person' | 'assistant'; text: string }[];
  lastSpecialist: Helper | null;
  situation: Situation;
  /** Called after every look-up, so the person can see what's going on. Throws to stop. */
  onStep(steps: Step[]): Promise<void>;
  /** Filled in along the way, so that it's there too when something fails. */
  calls: Call[];
  signal?: AbortSignal;
}

/** Enough of what a tool returned to see what the model saw. */
const KEPT_RESULT_CHARS = 1500;

/** Asks the model, and writes down how that went. */
async function ask(q: Question, helper: Call['helper'], what: Omit<Ask, 'signal'>): Promise<{ answer: Answer; call: Call }> {
  const call: Call = { helper, model: q.model.name, tokensIn: null, tokensOut: null, ms: 0, said: '', tools: [], problem: null };
  q.calls.push(call);
  const started = performance.now();
  try {
    const answer = await q.model.ask({ ...what, signal: q.signal });
    call.model = answer.by ?? q.model.name;
    call.tokensIn = answer.tokensIn ?? null;
    call.tokensOut = answer.tokensOut ?? null;
    call.said = answer.text;
    call.problem = answer.instead ?? null;
    return { answer, call };
  } catch (err) {
    if (err instanceof ModelError) call.model = err.model ?? call.model;
    call.problem = err instanceof ModelError ? `${err.reason}: ${err.message}` : 'broken off';
    throw err;
  } finally {
    call.ms = Math.round(performance.now() - started);
  }
}

export async function answerQuestion(question: Question): Promise<Outcome> {
  const parts = await coordinate(question);
  const steps: Step[] = [];
  const drafts: NewDraft[] = [];
  const texts: string[] = [];
  for (const part of parts) {
    const answer = await askSpecialist(question, part.helper, part.request, steps);
    texts.push(answer.text);
    for (const draft of answer.drafts) {
      const same = drafts.findIndex((d) => d.about === draft.about && d.tool === draft.tool);
      if (same === -1) drafts.push(draft);
      else drafts[same] = draft;
    }
  }
  return { text: [...new Set(texts.filter(Boolean))].join('\n\n'), specialists: [...new Set(parts.map((p) => p.helper))], steps, drafts };
}

// ------------------------------------------------------------------ the coordinator

const partsShape = z.object({ parts: z.array(z.object({ helper: z.enum(['tasks', 'fitness', 'support', 'other']), request: z.string() })) });

async function coordinate(q: Question): Promise<{ helper: Helper; request: string }[]> {
  const { text, history, lastSpecialist } = q;
  const before = history.slice(-2).map((m) => `${m.role === 'person' ? 'They wrote' : 'The answer was'}: ${clip(m.text, 200)}`);
  const { answer, call } = await ask(q, 'coordinator', {
    system: coordinatorPrompt(lastSpecialist),
    turns: [{ role: 'person', text: [...before, `Now they write: ${text}`].join('\n') }],
    form: COORDINATOR_FORM,
  });
  let parts: { helper: Helper; request: string }[] = [];
  try {
    parts = partsShape.parse(JSON.parse(answer.text)).parts;
  } catch {
    // Not the form. The words of the question decide instead.
    call.problem = 'not the form';
  }
  // One helper gets one part, and the person's own words when it's the only one.
  const merged = new Map<Helper, string[]>();
  for (const p of parts) merged.set(p.helper, [...(merged.get(p.helper) ?? []), p.request]);
  // "other" next to a real helper is a greeting or a thank-you: nothing to answer.
  if (merged.size > 1) merged.delete('other');
  if (merged.size === 0) return [{ helper: guessHelper(text, lastSpecialist), request: text }];
  if (merged.size === 1) return [{ helper: [...merged.keys()][0]!, request: text }];
  return [...merged].slice(0, MAX_PARTS).map(([helper, requests]) => ({ helper, request: requests.join(' ') }));
}

const HINTS: [Helper, RegExp][] = [
  ['support', /\b(how do i|how can i|where (is|do|can)|setting|notification|theme|dark mode|language|password|invite|install|iphone|android|log ?in|sign ?in|connect)\b/i],
  ['fitness', /\b(workout|gym|exercise|routine|bench|squat|deadlift|press|reps?|sets|kg|weigh|weight|run|ran|km|muscle|train)/i],
  ['tasks', /\b(task|remind|today|tomorrow|tonight|chore|bill|done|late|due|every|overdue|birthday|habit|to ?do\b|have to|need to|left)/i],
];

/** The fallback when the coordinator's answer can't be read. */
export const guessHelper = (text: string, last: Helper | null): Helper => HINTS.find(([, words]) => words.test(text))?.[0] ?? last ?? 'other';

// ------------------------------------------------------------------ a specialist

const PHRASES = {
  en: {
    ready: (n: number) => (n === 1 ? 'I prepared this for you. Nothing changes until you tap the button.' : 'I prepared these for you. Nothing changes until you tap a button.'),
    notDone: "I didn't change anything. Tell me once more what you'd like, with the details, and I'll prepare it.",
    found: "Here's what I found:",
    stuck: "I couldn't work that out. Could you say it another way?",
  },
  hi: {
    ready: () => 'मैंने यह तैयार कर दिया है। बटन दबाने तक कुछ नहीं बदलेगा।',
    notDone: 'मैंने अभी कुछ नहीं बदला है। कृपया पूरी जानकारी के साथ फिर से बताएँ, मैं तैयार कर दूँगा।',
    found: 'यह मिला:',
    stuck: 'मैं यह समझ नहीं पाया। क्या आप इसे दूसरे शब्दों में कह सकते हैं?',
  },
};

async function askSpecialist(q: Question, helper: Helper, request: string, steps: Step[]): Promise<{ text: string; drafts: NewDraft[] }> {
  const phrases = isHindi(q.text) ? PHRASES.hi : PHRASES.en;
  const tools = helper === 'other' ? [] : toolsOf(helper as SpecialistName);
  const system = specialistPrompt(helper, q.situation);
  const recent = q.history.slice(-HISTORY_TURNS);
  // A chat starts with the person: Claude insists on it.
  while (recent[0]?.role === 'assistant') recent.shift();
  const turns: Turn[] = [
    ...recent.map((m): Turn => (m.role === 'person' ? { role: 'person', text: clip(m.text, HISTORY_CHARS) } : { role: 'assistant', text: clip(m.text, HISTORY_CHARS), calls: [] })),
    { role: 'person', text: request },
  ];
  const drafts: NewDraft[] = [];
  const found: string[] = [];
  /** Everything the tools said, refusals too: "54.8 kg is the lowest healthy goal" is worth passing on. */
  const heard: string[] = [];
  const seen = new Set<string>();
  const told = new Set<string>();

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const last = step === MAX_STEPS - 1;
    const { answer, call } = await ask(q, helper, { system, turns, tools: tools.length > 0 ? tools.map(toolSpec) : undefined, answerNow: last });

    if (answer.calls.length === 0 || last) {
      const text = cleanText(answer.text);
      const problem = whatsWrong(text, { drafts, waiting: q.situation.waiting, sources: [...heard, ...drafts.map((d) => JSON.stringify(d.card)), q.text, ...q.history.map((m) => m.text), q.situation.now, q.situation.people, ...q.situation.cards] });
      if (!problem) return { text, drafts };
      const again = !last && !told.has(problem.kind);
      call.problem = problem.message;
      assistantSentBack.inc({ problem: problem.kind, next: again ? 'asked_again' : 'left_out' });
      if (again) {
        // Say what's wrong, once. Most of the time the second answer is right.
        told.add(problem.kind);
        turns.push(answer, { role: 'person', text: problem.message });
        continue;
      }
      // Still wrong: leave the model's words out, and show what is certain.
      if (drafts.length > 0) return { text: phrases.ready(drafts.length), drafts };
      if (problem.kind === 'claim') return { text: phrases.notDone, drafts };
      return { text: found.length > 0 ? `${phrases.found}\n${clip(found.at(-1)!, 900)}` : phrases.stuck, drafts };
    }

    turns.push(answer);
    for (const wanted of answer.calls.slice(0, 4)) {
      const reply = (text: string) => {
        turns.push({ role: 'result', call: wanted, text });
        call.tools.push({ name: wanted.name, input: wanted.input, result: clip(text, KEPT_RESULT_CHARS) });
      };
      const same = JSON.stringify([wanted.name, wanted.input]);
      if (seen.has(same)) {
        reply('You already did exactly this, and the answer is above. Now answer them.');
        continue;
      }
      seen.add(same);
      const result = await useTool(q.ctx, tools, wanted);
      steps.push({ specialist: helper, tool: wanted.name, ok: result.kind !== 'error' });
      await q.onStep(steps);
      if (result.kind === 'draft') {
        const same = drafts.findIndex((d) => d.about === result.draft.about && d.tool === result.draft.tool);
        if (same === -1) drafts.push(result.draft);
        else drafts[same] = result.draft;
        reply(`Ready, but not done: ${cardWords(result.draft.card)}. They see it as a card with a button. If they asked for something else too, do that now. Otherwise say in one short sentence that it's ready to check.`);
      } else if (result.kind === 'question') {
        // The tool knows what's missing, so it asks. In another language the model puts it into words.
        if (!isHindi(q.text) && /^[\x20-\x7E\s’‘“”–]*$/.test(q.text)) {
          reply(result.text);
          return { text: result.text, drafts };
        }
        reply(`Not prepared yet. Ask them this, in their language: ${result.text}`);
      } else {
        if (result.kind === 'found') found.push(result.text);
        heard.push(result.text);
        reply(allOf(result));
      }
    }
  }
  return { text: drafts.length > 0 ? phrases.ready(drafts.length) : phrases.stuck, drafts };
}

interface Problem {
  kind: 'empty' | 'claim' | 'numbers';
  message: string;
}

function whatsWrong(text: string, { drafts, waiting, sources }: { drafts: NewDraft[]; waiting: boolean; sources: string[] }): Problem | null {
  if (!text) return { kind: 'empty', message: 'Now answer in one to three short sentences.' };
  if (claimsAChange(text)) {
    return {
      kind: 'claim',
      message:
        drafts.length > 0
          ? "That says it's done, but it isn't: they still have to tap the button on the card. Say it again without claiming it's done."
          : "Nothing was changed: you didn't use a tool. If they asked for a change, prepare it with a tool now. If not, answer again without saying that something was done.",
    };
  }
  if (drafts.length === 0 && !waiting && pointsToACard(text)) {
    return { kind: 'claim', message: "There is no card: nothing was prepared. Prepare it with a tool now, or ask for what's missing." };
  }
  const wrong = unsupportedNumbers(text, sources);
  if (wrong.length > 0) {
    return { kind: 'numbers', message: `Where does ${wrong.slice(0, 3).join(' and ')} come from? The tools didn't return that. Answer again with only what they returned, or look it up.` };
  }
  return null;
}

export const cardWords = (card: Card) => `${card.title}: ${card.lines.map((l) => `${l.label} ${l.before ? `${l.before} -> ` : ''}${l.value}`).join(', ')}`;

// ------------------------------------------------------------------ using a tool

export type ToolResult =
  | { kind: 'found'; text: string; hint?: string }
  | { kind: 'draft'; draft: NewDraft }
  | { kind: 'question'; text: string }
  /** What went wrong, in words the model can act on. */
  | { kind: 'error'; text: string };

/** All of it, for a model. */
export const allOf = (result: { text: string; hint?: string }) => (result.hint ? `${result.text}\n\n${result.hint}` : result.text);

/** Runs one tool. Whatever goes wrong comes back as text, so the model can try something else. */
export async function useTool(ctx: ToolContext, tools: Tool[], call: Pick<ToolCall, 'name' | 'input'>): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === call.name);
  if (!tool) return { kind: 'error', text: `There is no tool "${call.name}". You have: ${tools.map((t) => t.name).join(', ')}.` };
  const parsed = tool.input.safeParse(tidyInput(jsonSchema(tool), call.input));
  if (!parsed.success) {
    return { kind: 'error', text: `That input doesn't fit ${tool.name}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}.` };
  }
  try {
    if (tool.kind === 'look_up') {
      const found = await tool.run(ctx, parsed.data);
      return typeof found === 'string' ? { kind: 'found', text: clip(found, RESULT_CHARS) } : { kind: 'found', ...found };
    }
    const prepared = await tool.prepare(ctx, parsed.data);
    if ('question' in prepared) return { kind: 'question', text: prepared.question };
    return { kind: 'draft', draft: { tool: tool.name, ...prepared } };
  } catch (err) {
    if (err instanceof ToolError || err instanceof InvalidInputError || err instanceof z.ZodError) return { kind: 'error', text: err instanceof z.ZodError ? 'Some of that input is not valid.' : err.message };
    if (err instanceof HttpException && err.getStatus() < 500) return { kind: 'error', text: (err.getResponse() as { message?: string }).message ?? err.message };
    throw err; // the database is down, or a bug: not something a model can solve
  }
}

const schemas = new Map<string, JsonSchema>();

/** A tool's input as JSON Schema, without the parts a small model only trips over. */
export function jsonSchema(tool: Tool): JsonSchema {
  if (!schemas.has(tool.name)) {
    const { $schema: _, ...schema } = z.toJSONSchema(tool.input, { io: 'input' }) as JsonSchema;
    schemas.set(tool.name, simplify(schema));
  }
  return schemas.get(tool.name)!;
}

const LEAVE_OUT = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems']);
function simplify(value: unknown): JsonSchema {
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'object' ? simplify(v) : v)) as never;
  return Object.fromEntries(
    Object.entries(value as object)
      .filter(([key]) => !LEAVE_OUT.has(key))
      .map(([key, v]) => [key, typeof v === 'object' && v !== null ? simplify(v) : v]),
  );
}

export const toolSpec = (tool: Tool): ToolSpec => ({ name: tool.name, description: tool.description, input: jsonSchema(tool) });

let version: string | undefined;

/**
 * A short name for the instructions and the tools: it changes when any word of
 * them does. Saved with every answer, so that a wrong one, or a better test
 * result, can be traced to what caused it.
 */
export function instructionsVersion(): string {
  if (!version) {
    const someone: Situation = { name: '', now: '', people: '', cards: [''], waiting: false };
    const told = (['tasks', 'fitness', 'support', 'other'] as const).map((h) => [specialistPrompt(h, someone), h === 'other' ? [] : toolsOf(h).map(toolSpec)]);
    version = createHash('sha256').update(JSON.stringify([coordinatorPrompt('tasks'), COORDINATOR_FORM, told])).digest('hex').slice(0, 8);
  }
  return version;
}

/**
 * Small models get the meaning right more often than the form: "3" for 3,
 * "monday" for ["monday"], null or "" for something that should be left out.
 * This puts the form right, using the tool's own schema, and leaves the
 * meaning alone.
 */
export function tidyInput(schema: JsonSchema, input: unknown): unknown {
  const type = schema.type;
  if (type === 'object') {
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
    const required = new Set((schema.required as string[] | undefined) ?? []);
    const given = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(properties)) {
      const value = given[key];
      const nothing = value === undefined || value === null || (typeof value === 'string' && /^\s*(null|none|n\/a|undefined|unknown)?\s*$/i.test(value)) || (Array.isArray(value) && value.length === 0);
      if (nothing) {
        if (required.has(key) && value !== undefined && value !== null) out[key] = value;
        continue;
      }
      const tidied = tidyInput(property, value);
      // A zero for "they didn't say": left out rather than refused.
      if (!required.has(key) && tidied === 0) continue;
      out[key] = tidied;
    }
    return out;
  }
  if (type === 'array') {
    const items = (schema.items ?? {}) as JsonSchema;
    const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/,| and /).map((s) => s.trim()).filter(Boolean) : [input];
    return list.map((item) => tidyInput(items, item));
  }
  if ((type === 'number' || type === 'integer') && typeof input === 'string') {
    const n = Number(/-?\d+(?:[.,]\d+)?/.exec(input)?.[0]?.replace(',', '.'));
    return Number.isNaN(n) ? input : n;
  }
  if (type === 'integer' && typeof input === 'number') return Math.round(input);
  if (type === 'boolean' && typeof input === 'string') return /^(true|yes|1|on)$/i.test(input.trim());
  if (type === 'string') {
    const text = typeof input === 'string' ? input.trim() : typeof input === 'object' ? JSON.stringify(input) : String(input);
    const options = schema.enum as string[] | undefined;
    const said = text.toLowerCase().replace(/[\s-]+/g, '_');
    // "Large text" for large, "every day" stays what it is and is refused with the choices.
    return options?.find((o) => o === said) ?? options?.find((o) => said.split('_').includes(o)) ?? text;
  }
  return input;
}
