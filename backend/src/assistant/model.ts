import type Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';

// Talking to a language model. Everything else in the assistant works with the
// Model interface below, so the private model on your own Ollama server and
// Claude are interchangeable: ASSISTANT_MODEL picks one.

/** How much the private model can hold at once. The same as for the review agent (deploy/gpu/setup.sh), or Ollama would load it again for each. */
const MEMORY_TOKENS = 16_384;
const ANSWER_TOKENS = 1200;
/** Characters in a token, on the safe side: ordinary English has more, JSON and Hindi fewer. */
const CHARS_PER_TOKEN = 3;
/** One answer from the model, the first one after a pause included: loading takes a while. */
const TIMEOUT_MS = 180_000;

export type JsonSchema = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  description: string;
  /** A JSON Schema for its input. */
  input: JsonSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type Turn =
  | { role: 'person'; text: string }
  /** `raw`: the provider's own version, handed back as it was. Claude's thinking has to be. */
  | { role: 'assistant'; text: string; calls: ToolCall[]; raw?: unknown }
  | { role: 'result'; call: ToolCall; text: string };

export interface Ask {
  system: string;
  turns: Turn[];
  tools?: ToolSpec[];
  /** Enough looking up: answer with what's there. */
  answerNow?: boolean;
  /** Answer with JSON in this shape instead of text. */
  form?: JsonSchema;
  signal?: AbortSignal;
}

export type Answer = Extract<Turn, { role: 'assistant' }>;

export interface Model {
  name: string;
  ask(question: Ask): Promise<Answer>;
}

/** The model couldn't answer. `message` is for the logs; `reason` picks the words the person sees. */
export class ModelError extends Error {
  constructor(
    readonly reason: 'unreachable' | 'missing' | 'busy' | 'broken',
    message: string,
  ) {
    super(message);
  }
}

export function createModel(): Model | null {
  if (!config.assistant) return null;
  const { model, private: isPrivate, ollamaUrl } = config.assistant;
  return isPrivate ? ollama(model, ollamaUrl) : claude(model, config.ANTHROPIC_API_KEY!);
}

// ------------------------------------------------------------------ the private model

interface OllamaMessage {
  role: string;
  content: string;
  tool_name?: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
}

export function ollama(model: string, url: string): Model {
  return {
    name: model,
    async ask({ system, turns, tools, answerNow, form, signal }) {
      const messages: OllamaMessage[] = [{ role: 'system', content: system }];
      for (const turn of makeRoom(system, turns, tools)) {
        if (turn.role === 'person') messages.push({ role: 'user', content: turn.text });
        else if (turn.role === 'result') messages.push({ role: 'tool', tool_name: turn.call.name, content: turn.text });
        else {
          messages.push({
            role: 'assistant',
            content: turn.text,
            ...(turn.calls.length > 0 && { tool_calls: turn.calls.map((c) => ({ function: { name: c.name, arguments: c.input } })) }),
          });
        }
      }
      let status = 0;
      let body: { message?: OllamaMessage; error?: string } = {};
      try {
        const res = await fetch(new URL('/api/chat', url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            messages,
            ...(tools && !answerNow && { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input } })) }),
            ...(form && { format: form }),
            think: false,
            stream: false,
            keep_alive: '10m',
            // When it gets too long, say so: otherwise the oldest messages quietly go missing.
            truncate: false,
            shift: false,
            options: { num_ctx: MEMORY_TOKENS, num_predict: ANSWER_TOKENS, temperature: 0.1, seed: 1 },
          }),
          signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
        });
        status = res.status;
        body = (await res.json()) as typeof body;
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        if (status === 0) throw new ModelError((err as Error).name === 'TimeoutError' ? 'busy' : 'unreachable', `Ollama at ${url}: ${describe(err)}`);
        // An answer that isn't JSON isn't from Ollama. The status says enough.
      }
      if (status === 404 && /not found/i.test(body.error ?? '')) throw new ModelError('missing', `Ollama doesn't have ${model}. Get it with: ollama pull ${model}`);
      if (status === 503 || status === 429) throw new ModelError('busy', `Ollama is busy (${status}): ${body.error ?? ''}`);
      if (status !== 200 || !body.message) throw new ModelError('broken', `Ollama answered ${status}: ${body.error ?? 'nothing useful'}`);
      const calls = (body.message.tool_calls ?? []).map((c, i) => ({ id: `call_${turns.length}_${i}`, name: String(c.function?.name ?? ''), input: asObject(c.function?.arguments) }));
      return { role: 'assistant', text: (body.message.content ?? '').trim(), calls };
    },
  };
}

/** "fetch failed" says little; its cause says "connect ECONNREFUSED 127.0.0.1:11434". */
const describe = (err: unknown) => {
  const { message, cause } = err as Error & { cause?: { code?: string; message?: string } };
  return cause ? `${message} (${cause.code ?? cause.message})` : message;
};

const asObject = (value: unknown): Record<string, unknown> => {
  if (typeof value === 'string') {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
};

/** Makes a long conversation fit: what the tools answered longest ago goes first. */
export function makeRoom(system: string, turns: Turn[], tools: ToolSpec[] = []): Turn[] {
  const room = (MEMORY_TOKENS - ANSWER_TOKENS - 300) * CHARS_PER_TOKEN - system.length - JSON.stringify(tools).length;
  const kept = [...turns];
  const size = () => kept.reduce((sum, t) => sum + t.text.length + (t.role === 'assistant' ? JSON.stringify(t.calls).length : 0) + 20, 0);
  for (const [i, turn] of kept.entries()) {
    if (size() <= room) break;
    if (turn.role === 'result') kept[i] = { ...turn, text: '(Left out to make room. Look it up again if you need it.)' };
  }
  return kept;
}

// ------------------------------------------------------------------ Claude

export function claude(model: string, apiKey: string, baseURL?: string): Model {
  let client: Anthropic | undefined;
  return {
    name: model,
    async ask({ system, turns, tools, answerNow, form, signal }) {
      const sdk = await import('@anthropic-ai/sdk');
      client ??= new sdk.default({ apiKey, baseURL, timeout: TIMEOUT_MS, maxRetries: 2 });
      const messages: Anthropic.MessageParam[] = [];
      for (const turn of turns) {
        if (turn.role === 'person') messages.push({ role: 'user', content: turn.text });
        else if (turn.role === 'assistant') {
          const said: Anthropic.ContentBlockParam[] = [
            // Claude refuses an empty message, so an empty answer gets a word.
            ...(turn.text || turn.calls.length === 0 ? [{ type: 'text' as const, text: turn.text || '(no answer)' }] : []),
            ...turn.calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.input })),
          ];
          const raw = turn.text || turn.calls.length > 0 ? (turn.raw as Anthropic.ContentBlockParam[] | undefined) : undefined;
          messages.push({ role: 'assistant', content: raw ?? said });
        } else {
          // The results of one turn's calls belong together in one message.
          const result: Anthropic.ToolResultBlockParam = { type: 'tool_result', tool_use_id: turn.call.id, content: turn.text };
          const last = messages.at(-1);
          if (last?.role === 'user' && Array.isArray(last.content) && last.content[0]?.type === 'tool_result') last.content.push(result);
          else messages.push({ role: 'user', content: [result] });
        }
      }
      let answer: Anthropic.Message;
      try {
        answer = await client.messages.create(
          {
            model,
            // Thinking counts too, and Claude decides how much of it a question needs.
            max_tokens: 4000,
            system,
            messages,
            ...(tools && { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input as Anthropic.Tool.InputSchema })) }),
            // The tools stay listed: Claude refuses a chat that used tools it can't see.
            ...(tools && answerNow && { tool_choice: { type: 'none' as const } }),
            output_config: { effort: 'low', ...(form && { format: { type: 'json_schema' as const, schema: form } }) },
          },
          { signal },
        );
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        if (err instanceof sdk.RateLimitError || err instanceof sdk.APIConnectionTimeoutError) throw new ModelError('busy', err.message);
        if (err instanceof sdk.NotFoundError) throw new ModelError('missing', err.message);
        if (err instanceof sdk.APIConnectionError) throw new ModelError('unreachable', describe(err));
        throw new ModelError((err as { status?: number }).status === 529 ? 'busy' : 'broken', (err as Error).message);
      }
      if (answer.stop_reason === 'refusal') return { role: 'assistant', text: '', calls: [] };
      return {
        role: 'assistant',
        text: answer.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim(),
        calls: answer.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: asObject(b.input) }] : [])),
        raw: answer.content,
      };
    },
  };
}
