#!/usr/bin/env node
// Our own review agent. It runs on your private model (Ollama), so nothing leaves the house.
//
// A review agent is made of four things, and all of them are in this file:
//
//   1. a model            ask()     a small one, on your graphics card or your Mac
//   2. instructions       START     the same prompt.md that Claude Code gets, and AGENTS.md
//   3. something to read  TOOLS     it can search the project and open its files
//   4. a fixed form       FORM      a list of comments: which line, and what goes wrong
//
// review() puts them together. The heart of it is a loop: the model says what it wants to look
// at, this program looks it up and shows it, and so on, until the model has seen enough.
//
// In the test it's the agent "own" (see lab.mjs). You can also let it look at your own work:
//
//   node review-lab/agent.mjs                    everything you changed since main
//   node review-lab/agent.mjs backend/src/api    only what you changed in this folder
//
// Options: --base another-branch, --model, --ollama http://127.0.0.1:11434, --think
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

export const MODEL = 'qwen3.5:4b-q4_K_M';
export const OLLAMA = 'http://10.10.20.40:11434';

const STEPS = 12; // how many searches and files, at most
const MEMORY = 16_384; // how much the model can hold in its head at once, in tokens...
const TOKEN = 3.2; // ...and how many characters of code make a token, on the safe side

/** Something the person has to do or know. Printed without a stack trace. */
export class Stop extends Error {}

// ---------------------------------------------------------------- 1. the model

/** Sends JSON and waits for the answer as long as it takes. (fetch gives up after five minutes.) */
function post(url, body) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json' } }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (part) => (text += part));
      response.on('end', () => resolve({ status: response.statusCode, text }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

/** One turn of the model. With `tools` it may ask to see something; with `form` it has to fill that in. */
async function ask({ model, ollama, think }, messages, { tools, form }) {
  const answerRoom = think ? 5000 : 1500;
  const body = {
    model,
    messages: fit(messages, (MEMORY - answerRoom - 500) * TOKEN),
    tools,
    format: form,
    think,
    stream: false,
    keep_alive: '10m',
    truncate: false, // when it gets too long, say so. Otherwise Ollama quietly forgets the pull request
    shift: false,
    options: { num_ctx: MEMORY, num_predict: answerRoom, temperature: think ? 0.6 : 0.2, seed: 1 },
  };
  const address = ollama.includes('://') ? ollama : `http://${ollama}`;
  const { status, text } = await post(new URL('/api/chat', address), body).catch((err) => {
    throw new Stop(`Ollama doesn't answer at ${ollama} (${err.code ?? err.message}). Is it running? Another address goes in --ollama.`);
  });
  let answer = {};
  try {
    answer = JSON.parse(text);
  } catch {
    // Not from Ollama. The status says enough.
  }
  if (status === 404 && /not found/.test(answer.error)) throw new Stop(`Ollama doesn't have this model yet. Get it with: ollama pull ${model}`);
  if (status !== 200 || !answer.message) throw new Error(`Ollama (${status}): ${answer.error ?? text.slice(0, 300)}`);
  return answer.message;
}

/** Makes the conversation fit in the model's head: the oldest things it read or thought go first. */
function fit(messages, room) {
  const kept = messages.map((message) => ({ ...message }));
  const size = () => JSON.stringify(kept).length;
  for (const message of kept) {
    if (size() <= room) break;
    if (message.role === 'tool') message.content = '(Taken out to make room. Look it up again if you need it.)';
    delete message.thinking;
  }
  return kept;
}

// ---------------------------------------------------------------- 2. the instructions

const START = (rules) =>
  `You review pull requests. You have two tools, search and open_file. They show you the project as it is with the pull request applied.

Work in small steps and ask for one thing at a time. Never guess what a file says: open it. When you've seen enough to judge the change, stop using the tools and say in a few words what you found.${
    rules ? `\n\nThe rules of this project, all of AGENTS.md. A change that breaks one of them is a bug:\n\n${rules}` : ''
  }`;

const LOOK = 'Look before you judge: what else in the project relies on what this change touches? Start with a search or a file.';

const WRITE = `Write your review now. Only defects in this change that you can explain from code you've seen; no style, no advice. If nothing is wrong, give an empty list.

For each defect, as JSON:
- code: one line of code that shows it, copied exactly
- problem: what has to happen, and what goes wrong then
- file and line: where it is
- severity: critical, high, medium or low`;

// ---------------------------------------------------------------- 3. something to read

const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const TOOLS = [
  tool(
    'search',
    'Shows every place in the project where a word or a piece of code appears.',
    { text: { type: 'string', description: 'The exact text, for example sort_order or requireMember(' } },
    ['text'],
  ),
  tool(
    'open_file',
    'Shows about 90 lines of a file, with line numbers.',
    {
      path: { type: 'string', description: 'For example backend/src/queue.ts' },
      line: { type: 'integer', description: 'Show the lines around this one. Leave it out for the top of the file.' },
    },
    ['path'],
  ),
];

const plain = (text) => text.replace(/\s+/g, ' ').trim();
const cut = (text, length) => (text.length > length ? `${text.slice(0, length)}…` : text);
const IMPORT = /^(import\b|\} from )/;
/** Files that say nothing about the code. The review test itself is one: it holds the answers. */
const SKIP = /^review-lab\/|(^|\/)package-lock\.json$|\.(png|jpe?g|ico|svg|woff2?|pdf|gz|zip)$/i;
/** The lines of a change that were added or taken out, without the + or - in front. */
const changedLines = (diff) => diff.split('\n').filter((line) => /^[+-](?!\+\+ |-- )/.test(line)).map((line) => line.slice(1));

/** The project, as far as the agent may see it: files that Git knows. Nothing else on your computer. */
function openProject(dir) {
  const files = new Map();
  for (const path of execFileSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8', maxBuffer: 1e8 }).split('\0')) {
    if (!path || SKIP.test(path) || !existsSync(join(dir, path))) continue;
    const text = readFileSync(join(dir, path), 'utf8');
    if (!text.includes('\0')) files.set(path, text.split('\n'));
  }
  const paths = [...files.keys()].sort((a, b) => /\/test\//.test(a) - /\/test\//.test(b) || a.localeCompare(b));

  const lookups = {
    search({ text }) {
      const wanted = String(text ?? '').trim();
      if (wanted.length < 2) return 'Give a word or a piece of code to search for.';
      const find = (has) =>
        paths.flatMap((path) => {
          const all = files.get(path).flatMap((line, i) => (has(line) ? [{ line: line.trim(), at: i + 1 }] : []));
          const hits = all.some(({ line }) => !IMPORT.test(line)) ? all.filter(({ line }) => !IMPORT.test(line)) : all;
          return hits.length ? [{ path, hits }] : [];
        });
      let found = find((line) => line.includes(wanted));
      if (!found.length) found = find((line) => line.toLowerCase().includes(wanted.toLowerCase()));
      if (!found.length) return `"${wanted}" appears nowhere in the project.`;
      const shown = found.slice(0, 12).flatMap(({ path, hits }) => [
        path,
        ...hits.slice(0, 4).map(({ line, at }) => `  ${at}: ${cut(line, 160)}`),
        ...(hits.length > 4 ? [`  and ${hits.length - 4} more lines in this file`] : []),
      ]);
      return [...shown, ...(found.length > 12 ? [`and ${found.length - 12} more files. Search for something more exact.`] : [])].join('\n');
    },

    open_file({ path, line }) {
      const [, wanted, inPath] = /^(?:\.?\/)?(.*?)(?::(\d+))?$/.exec(String(path ?? '').trim());
      const lines = files.get(wanted);
      if (!lines) {
        const name = wanted.split('/').pop().replace(/\..*/, '').toLowerCase();
        const near = paths.filter((p) => name && p.split('/').pop().toLowerCase().startsWith(name)).slice(0, 5);
        return `There is no file ${wanted}. ${near.length ? `Did you mean ${near.join(' or ')}?` : 'Search for a name to find the right one.'}`;
      }
      const around = Number(line ?? inPath) || 1;
      const from = Math.max(1, Math.min(around - 30, lines.length - 89));
      const shown = lines.slice(from - 1, from + 89);
      return `${wanted}, lines ${from} to ${from + shown.length - 1} of ${lines.length}:\n${shown.map((l, i) => `${from + i}  ${cut(l, 180)}`).join('\n')}`;
    },
  };

  return {
    /** Does what the model asked for, or says why that doesn't work, so that it can try something else. */
    lookUp(name, what) {
      return lookups[name] ? lookups[name](what ?? {}) : `There is no tool "${name}". You have search and open_file.`;
    },

    /** Where to look first: names in the change that a few other files use too, and where they're made. */
    elsewhere(diff) {
      const changed = new Set([...diff.matchAll(/^(?:\+\+\+ b|--- a)\/(.+)$/gm)].map(([, path]) => path));
      const code = changedLines(diff).filter((line) => !IMPORT.test(line.trim())).join('\n');
      const names = new Set(code.match(/\b[A-Za-z]+(?:_[A-Za-z0-9_]+|[a-z][A-Z][A-Za-z0-9]*)\b/g) ?? []);
      return [...names]
        .map((name) => {
          const used = new RegExp(`\\b${name}\\b`);
          const made = new RegExp(`\\b(function|const|class|interface|type|table|async) ${name}\\b|^ *${name}(\\(.*\\{$| (text|uuid|int|bool|date|time|num|jsonb))`);
          const places = paths.flatMap((path) => {
            if (changed.has(path) || path === 'AGENTS.md') return [];
            const lines = files.get(path);
            const at = lines.findIndex((line) => made.test(line));
            if (at >= 0) return [{ first: true, text: `made in ${path}:${at + 1}` }];
            const i = lines.findIndex((line) => used.test(line) && !IMPORT.test(line.trim()));
            return i >= 0 ? [{ first: false, text: `${path}:${i + 1}` }] : [];
          });
          return { name, places: places.sort((a, b) => b.first - a.first).map(({ text }) => text) };
        })
        .filter(({ places }) => places.length > 0 && places.length <= 8)
        .sort((a, b) => a.places.length - b.places.length)
        .slice(0, 10)
        .map(({ name, places }) => `- ${name}: ${places.slice(0, 4).join(', ')}${places.length > 4 ? ` and ${places.length - 4} more` : ''}`)
        .join('\n');
    },

    /** Is at least one line of this quote really in the project or in the change? */
    isReal(quote, diff) {
      const lines = String(quote).split('\n').map((line) => plain(line.replace(/^\s*(?:\d+\s\s|[+-]\s?)/, ''))).filter((line) => line.length >= 6);
      const has = (all) => lines.some((quoted) => all.some((line) => plain(line).includes(quoted)));
      return has(changedLines(diff)) || [...files.values()].some(has);
    },
  };
}

// ---------------------------------------------------------------- 4. the fixed form

const FORM = {
  type: 'object',
  properties: {
    comments: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        properties: { code: { type: 'string' }, problem: { type: 'string' }, file: { type: 'string' }, line: { type: 'integer' }, severity: { enum: ['critical', 'high', 'medium', 'low'] } },
        required: ['code', 'problem', 'file', 'line', 'severity'],
      },
    },
  },
  required: ['comments'],
};

// ---------------------------------------------------------------- all together

/**
 * Reviews one pull request. `dir` is the project with the pull request applied, and `say` hears
 * what the agent is doing. Gives back the comments, and the steps it took to get there.
 */
export async function review({ dir, title, body, diff, rules, model = MODEL, ollama = OLLAMA, think = false, say = () => {} }) {
  const settings = { model, ollama, think };
  const project = openProject(dir);
  const elsewhere = project.elsewhere(diff);
  const messages = [
    { role: 'system', content: START(rules) },
    {
      role: 'user',
      content: `${readFileSync(join(import.meta.dirname, 'prompt.md'), 'utf8')}
# ${title}\n\n${body}\n\n# The change\n\n\`\`\`diff\n${diff}\`\`\`${elsewhere && `\n\n# Names in this change that other files use too\n\n${elsewhere}`}\n\n${LOOK}`,
    },
  ];
  const steps = [];
  const step = (text) => {
    steps.push(text);
    say(text);
  };

  // Look around, one step at a time.
  let reminded = false;
  while (steps.length < STEPS) {
    const answer = await ask(settings, messages, { tools: TOOLS });
    messages.push(answer);
    if (!answer.tool_calls?.length) {
      if (steps.length || reminded) break; // it has seen enough
      reminded = true;
      messages.push({ role: 'user', content: LOOK });
      continue;
    }
    for (const { function: call } of answer.tool_calls) {
      const what = call.arguments ?? {};
      const text = { search: `search ${what.text}`, open_file: `open ${what.path}${what.line ? `:${what.line}` : ''}` }[call.name] ?? `${call.name}?`;
      const again = steps.filter((s) => s === text).length;
      step(text);
      messages.push({ role: 'tool', tool_name: call.name, content: again < 2 ? project.lookUp(call.name, what) : "You've already looked at this twice. Look at something else, or stop." });
    }
  }

  // Then fill in the form.
  messages.push({ role: 'user', content: WRITE });
  let comments;
  for (let attempt = 1; !comments; attempt += 1) {
    const { content } = await ask(settings, messages, { form: FORM });
    try {
      ({ comments } = JSON.parse(content));
    } catch {
      if (attempt === 2) throw new Error(`The model didn't finish its answer: ${cut(content, 200)}`);
      messages.push({ role: 'user', content: 'That was cut off. Give at most two defects, each in one or two sentences.' });
    }
  }

  // A small model sometimes makes things up. A comment that quotes code which doesn't exist goes.
  const real = comments.filter((c) => {
    if (project.isReal(c.code, diff)) return true;
    step(`leave out a comment, because this code doesn't exist: ${cut(plain(c.code), 100)}`);
    return false;
  });
  return { model, steps, comments: real.map(({ code, problem, file, line, severity }) => ({ file, line, severity, text: `${problem}\n\`${plain(code)}\`` })) };
}

// ---------------------------------------------------------------- on your own work

async function main() {
  const { values: options, positionals: only } = parseArgs({
    allowPositionals: true,
    options: { base: { type: 'string', default: 'main' }, model: { type: 'string' }, ollama: { type: 'string' }, think: { type: 'boolean' } },
  });
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let dir;
  let since;
  try {
    dir = git('rev-parse', '--show-toplevel');
    since = git('merge-base', options.base, 'HEAD');
  } catch {
    throw new Stop(dir ? `There is no branch "${options.base}" to compare with. Another one goes in --base.` : "This folder isn't in a Git project.");
  }
  const diff = `${git('diff', since, '--', ...only, ':(exclude)*package-lock.json')}\n`;
  if (!diff.trim()) throw new Stop(`Nothing has changed since ${options.base}. (New files count once you've run "git add" on them.)`);
  if (diff.length > 20_000) {
    throw new Stop(`This change is ${Math.round(diff.length / 1000)} KB, and a small model can take 20 KB at once. Review it in parts: node review-lab/agent.mjs path/to/a/folder`);
  }
  const commits = git('log', '--reverse', '--format=%s', `${since}..HEAD`);
  const rules = existsSync(join(dir, 'AGENTS.md')) ? readFileSync(join(dir, 'AGENTS.md'), 'utf8') : '';

  const { comments } = await review({ dir, title: git('branch', '--show-current') || 'My change', body: commits, diff, rules, ...options, say: (step) => console.log(`   ${step}`) });
  if (comments.length === 0) console.log('\nNothing to report.');
  for (const { file, line, severity, text } of comments) console.log(`\n${file}:${line} (${severity})\n${text}`);
}

if (process.argv[1] === import.meta.filename) {
  main().catch((err) => {
    console.error(err instanceof Stop || err.code?.startsWith('ERR_PARSE_ARGS') ? err.message : err);
    process.exitCode = 1;
  });
}
