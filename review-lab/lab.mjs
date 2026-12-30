#!/usr/bin/env node
// The review test: 50 pull requests for Rhythm. 40 of them have one bug that we
// know about, 10 are fine. Which agent finds what, and what do they all miss?
//
//   node review-lab/lab.mjs prepare             make the practice repository
//   node review-lab/lab.mjs run claude 1-10     let an agent review some of them
//   node review-lab/lab.mjs judge               which comments found the bug?
//   node review-lab/lab.mjs report              the results, as a web page
//   node review-lab/lab.mjs show 7              one pull request: its bug, and what everyone said
//   node review-lab/lab.mjs check 7             prove that the bug is there, and what fixes it
//
// Agents: claude, coderabbit, pr-agent and own (our own, in agent.mjs). Every
// result is saved as soon as it's there, so you can stop at any time and start
// the same command again.
//
// The practice repository is in ~/rhythm-review-lab, outside this project, so
// that no agent can look up the answers.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { MODEL, OLLAMA, review as ownReview, Stop } from './agent.mjs';
import { check } from './check/check.mjs';
import { inOrder, writeReport } from './report.mjs';

const HERE = import.meta.dirname;
const LAB = process.env.REVIEW_LAB ?? join(homedir(), 'rhythm-review-lab');
const RESULTS = join(HERE, 'results');
const VERDICTS = join(RESULTS, 'verdicts.json');

const read = (path) => readFileSync(path, 'utf8');
const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(read(path)) : fallback);
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a program. Gives back { code, out, err }; only a program that doesn't exist throws. */
function sh(command, args, { cwd, input, env, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
      onLine?.();
    });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new Stop(`"${command}" isn't installed (see review-lab/README.md).`) : e));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

async function git(cwd, ...args) {
  const { code, out, err } = await sh('git', args, {
    cwd,
    env: { GIT_AUTHOR_NAME: 'Rhythm', GIT_AUTHOR_EMAIL: 'rhythm@example.com', GIT_COMMITTER_NAME: 'Rhythm', GIT_COMMITTER_EMAIL: 'rhythm@example.com', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err || out}`);
  return out;
}

// ---------------------------------------------------------------- the cases

/** All 50 pull requests, each with its answer. */
export function loadCases() {
  return readdirSync(join(HERE, 'cases'))
    .filter((name) => /^\d\d-/.test(name))
    .sort()
    .map((name) => {
      const dir = join(HERE, 'cases', name);
      const [title, ...body] = read(join(dir, 'pr.md')).trim().split('\n');
      return { id: name.slice(0, 2), name, dir, title: title.replace(/^# /, ''), body: body.join('\n').trim(), answer: readJson(join(dir, 'answer.json')) };
    });
}

/** "7", "1-10", "3,8,20-25" or nothing for all of them. */
function pick(cases, which = 'all') {
  if (which === 'all') return cases;
  const wanted = new Set();
  for (const part of which.split(',')) {
    const [from, to = from] = part.split('-').map(Number);
    if (!from || to < from) throw new Stop(`"${which}" isn't a pull request number, or a range such as 1-10.`);
    for (let n = from; n <= to; n += 1) wanted.add(n);
  }
  return cases.filter((c) => wanted.has(Number(c.id)));
}

// ---------------------------------------------------------------- prepare

const repoDir = (rules) => join(LAB, rules ? 'repo' : 'repo-no-rules');

async function prepare() {
  const cases = loadCases();
  for (const rules of [true, false]) {
    const repo = repoDir(rules);
    rmSync(repo, { recursive: true, force: true });
    mkdirSync(repo, { recursive: true });
    const { code, err } = await sh('tar', ['xzf', join(HERE, 'base.tar.gz'), '-C', repo]);
    if (code !== 0) throw new Error(err);
    if (!rules) rmSync(join(repo, 'AGENTS.md'));
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '-q', '-m', 'Rhythm');
    for (const c of cases) {
      await git(repo, 'checkout', '-q', '-b', `pr-${c.id}`, 'main');
      await git(repo, 'apply', '--index', join(c.dir, 'change.patch'));
      await git(repo, 'commit', '-q', '-m', c.title, '-m', c.body);
    }
    await git(repo, 'checkout', '-q', 'main');
  }
  console.log(`Ready: ${cases.length} pull requests in ${repoDir(true)}`);
  console.log('Next: node review-lab/lab.mjs run claude 1-10');
}

/** A copy of the project with one pull request on top of main, and nothing else in it. */
async function checkout(c, rules) {
  const repo = repoDir(rules);
  if (!existsSync(repo)) throw new Stop('Run "node review-lab/lab.mjs prepare" first.');
  const parent = join(LAB, 'work', `${c.id}-${Math.random().toString(36).slice(2, 8)}`);
  const dir = join(parent, 'rhythm');
  mkdirSync(parent, { recursive: true });
  await git(parent, 'clone', '-q', '--single-branch', '--branch', `pr-${c.id}`, repo, dir);
  await git(dir, 'fetch', '-q', 'origin', 'main:main');
  await git(dir, 'remote', 'remove', 'origin');
  return { dir, diff: await git(dir, 'diff', 'main', 'HEAD'), done: () => rmSync(parent, { recursive: true, force: true }) };
}

// ---------------------------------------------------------------- the agents

const claudeArgs = (model, schema) => [
  '-p',
  '--model', model,
  '--output-format', 'json',
  '--json-schema', JSON.stringify(schema),
  '--restricted', // files in this folder only, and none of your own settings
  '--tools', 'Read,Grep,Glob',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--max-budget-usd', '5',
]; // prettier-ignore

/** One question to Claude Code, with an answer in the shape of `schema`. */
async function askClaude({ model, schema, prompt, dir }) {
  const { out, err } = await sh('claude', claudeArgs(model, schema), { cwd: dir, input: prompt });
  let answer;
  try {
    answer = JSON.parse(out);
  } catch {
    throw new Error(`Claude Code said something unexpected: ${(err || out).trim().slice(0, 400)}`);
  }
  if (/limit|sign(ed)? in|log ?in|auth/i.test(answer.is_error ? answer.result : '')) throw new Stop(`Claude Code stopped: ${answer.result}`);
  if (answer.is_error || !answer.structured_output) throw new Error(`Claude Code: ${answer.result ?? answer.subtype}`);
  return { value: answer.structured_output, cost: answer.total_cost_usd, model: Object.keys(answer.modelUsage ?? {}).join(' + ') || model };
}

/**
 * The files around a change, for an agent that can't open files itself: the database migrations,
 * then whatever shares the most names with the change, as much as fits. It works the same way for
 * every pull request and knows nothing about the answers. CodeRabbit takes up to 128 KB.
 */
async function around(dir, diff, limit = 95_000) {
  const words = (text) => text.match(/[A-Za-z_]\w{2,}/g) ?? [];
  const names = new Set(words(diff.split('\n').filter((l) => /^[ +-](?![+-])/.test(l)).join('\n')));
  const changed = new Set([...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]));
  const files = (await git(dir, 'ls-files'))
    .split('\n')
    .filter((path) => /\.(ts|tsx|js|mjs|sql|md)$/.test(path) && !/\/test\//.test(path) && path !== 'AGENTS.md' && !changed.has(path))
    .map((path) => {
      const text = read(join(dir, path));
      const count = new Map();
      for (const word of words(text)) count.set(word, (count.get(word) ?? 0) + 1);
      return { path, count, length: words(text).length, size: JSON.stringify(text).length + path.length, schema: path.includes('/migrations/') };
    });
  // The usual score of a search engine (BM25): a name that few files use counts most.
  const average = files.reduce((sum, f) => sum + f.length, 0) / files.length;
  for (const name of names) {
    const having = files.filter((f) => f.count.has(name));
    const rare = Math.log(1 + (files.length - having.length + 0.5) / (having.length + 0.5));
    for (const f of having) f.score = (f.score ?? 0) + (rare * f.count.get(name) * 2.2) / (f.count.get(name) + 0.3 + (0.9 * f.length) / average);
  }
  const best = files.filter((f) => f.score || f.schema).sort((a, b) => b.schema - a.schema || (b.score ?? 0) / Math.sqrt(b.size) - (a.score ?? 0) / Math.sqrt(a.size));
  const chosen = [];
  for (const f of best) {
    if (f.size > limit) continue;
    limit -= f.size;
    chosen.push(f.path);
  }
  return chosen;
}

const describe = (c, diff) => `# ${c.title}\n\n${c.body}\n\n# The change\n\n\`\`\`diff\n${diff}\`\`\`\n`;

const agents = {
  /** Claude Code, with a short prompt (prompt.md) and read-only access to the project. */
  async claude({ c, dir, diff, options }) {
    const text = { type: 'string' };
    const comment = { type: 'object', properties: { file: text, line: { type: 'integer' }, severity: { enum: ['critical', 'high', 'medium', 'low'] }, problem: text }, required: ['file', 'line', 'severity', 'problem'] };
    const schema = { type: 'object', properties: { comments: { type: 'array', items: comment } }, required: ['comments'] };
    const { value, cost, model } = await askClaude({ model: options.model ?? 'sonnet', schema, prompt: `${read(join(HERE, 'prompt.md'))}\n${describe(c, diff)}`, dir });
    return { model, cost, comments: value.comments.map(({ problem, ...rest }) => ({ ...rest, text: problem })) };
  },

  /**
   * CodeRabbit's command-line reviewer. By itself it only sees the change, so it gets the rules
   * and the files around the change too. "--deep" is the review it does on GitHub. The free plan
   * allows 3 reviews an hour, so this waits when it has to.
   */
  async coderabbit({ dir, diff }) {
    const rules = existsSync(join(dir, 'AGENTS.md')) ? ['--config', 'AGENTS.md'] : [];
    const more = ['--context', ...(await around(dir, diff))];
    for (;;) {
      const started = Date.now();
      const { code, out, err } = await sh('coderabbit', ['review', '--agent', '--deep', '--committed', '--base', 'main', '--fresh', ...rules, ...more], { cwd: dir });
      const events = out.split('\n').flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
      const end = events.findLast((e) => e.type === 'complete');
      if (end && end.outcome !== 'failed') {
        const comments = events.filter((e) => e.type === 'finding');
        return {
          model: 'CodeRabbit',
          seconds: Math.round((Date.now() - started) / 1000), // without the waiting
          comments: comments.map((f) => ({ file: f.fileName, line: f.startLine, endLine: f.endLine, severity: f.severity, text: [f.title, f.comment ?? f.codegenInstructions].filter(Boolean).join('\n') })),
        };
      }
      const said = JSON.stringify(events.filter((e) => e.type === 'error')) + err + (events.length ? '' : out);
      if (/rate.?limit|too many|quota|limit reached/i.test(said)) {
        const minutes = Number(/(\d+)\s*min/i.exec(said)?.[1] ?? 20) + 1;
        console.log(`   CodeRabbit's hourly limit. Going on at ${new Date(Date.now() + minutes * 60_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
        await sleep(minutes * 60_000);
        continue;
      }
      if (/auth|log ?in|sign ?in/i.test(said)) throw new Stop('Sign in first: coderabbit auth login');
      throw new Error(`CodeRabbit (exit ${code}): ${said.slice(0, 600)}`);
    }
  },

  /** PR-Agent with a model on your own graphics card (Ollama). Nothing leaves the house. */
  async 'pr-agent'({ c, dir, diff, options }) {
    const model = `ollama_chat/${options.model ?? MODEL}`;
    const folder = join(dir, '..');
    const rules = existsSync(join(dir, 'AGENTS.md')) ? read(join(dir, 'AGENTS.md')) : '';
    const string = (value) => JSON.stringify(value); // also valid in TOML
    writeFileSync(join(folder, 'change.diff'), diff);
    writeFileSync(
      join(folder, 'pr-agent.toml'),
      `[config]
model = ${string(model)}
fallback_models = []
custom_model_max_tokens = 16384
max_model_tokens = 14000
duplicate_prompt_examples = true
reasoning_effort = "none"
additional_reasoning_effort_models = [${string(model)}]
ai_timeout = 1800
log_level = "ERROR"

[pr_reviewer]
extra_instructions = ${string(rules && `The rules of this project. A change that breaks one of them is a bug.\n\n${rules}`)}

[ollama]
api_base = ${string(options.ollama ?? OLLAMA)}
`,
    );
    const { code, out, err } = await sh(
      'uvx',
      ['--python', '3.12', '--from', 'pr-agent==0.51.0', 'pr-agent', '--extra_config_url', '../pr-agent.toml', '--diff-file', '../change.diff', '--json-output', '../review.json', 'review', `--plain_diff.title=${c.title}`, `--plain_diff.description=${c.body}`],
      { cwd: dir },
    );
    const result = readJson(join(folder, 'review.json'), null);
    if (!result?.review) throw new Error(`PR-Agent (exit ${code}): ${(err + out).trim().slice(-600)}`);
    const { key_issues_to_review: issues, security_concerns: security } = result.review;
    const comments = (Array.isArray(issues) ? issues : []).map((i) => ({
      file: i.relevant_file?.trim(),
      line: i.start_line,
      endLine: i.end_line,
      text: `${i.issue_header?.trim()}\n${i.issue_content?.trim()}`,
    }));
    if (security && !/^\W*no\b/i.test(security.trim())) comments.push({ text: `Security\n${security.trim()}` });
    return { model: options.model ?? MODEL, comments };
  },

  /** Our own agent (agent.mjs), on the same private model. It searches the project and opens files itself. */
  async own({ c, dir, diff, options: { model, ollama, think } }) {
    const rules = existsSync(join(dir, 'AGENTS.md')) ? read(join(dir, 'AGENTS.md')) : '';
    return ownReview({ dir, title: c.title, body: c.body, diff, rules, model, ollama, think });
  },
};

// ---------------------------------------------------------------- run

async function run(agent, which, options) {
  if (!agents[agent]) throw new Stop(`Choose an agent: ${Object.keys(agents).join(', ')}.`);
  const rules = !options['no-rules'];
  const name = options.as ?? `${agent}${rules ? '' : '-no-rules'}`;
  const folder = join(RESULTS, name);
  mkdirSync(folder, { recursive: true });
  const saved = (c) => join(folder, `${c.id}.json`);
  const todo = pick(loadCases(), which).filter((c) => options.again || !existsSync(saved(c)));
  if (todo.length === 0) return console.log(`${name} has reviewed all of these. Next: node review-lab/lab.mjs judge`);
  console.log(`${name}: ${todo.length} pull request${todo.length === 1 ? '' : 's'} to review`);

  let stopped = null;
  let failed = 0;
  const next = async () => {
    for (let c = todo.shift(); c && !stopped; c = todo.shift()) {
      const { dir, diff, done } = await checkout(c, rules);
      const started = Date.now();
      try {
        const result = await agents[agent]({ c, dir, diff, options });
        const seconds = result.seconds ?? Math.round((Date.now() - started) / 1000);
        writeJson(saved(c), { agent, model: result.model, rules, reviewedAt: new Date().toISOString(), seconds, ...(result.cost != null && { costUsd: Math.round(result.cost * 10_000) / 10_000 }), ...(result.steps && { steps: result.steps }), comments: result.comments });
        console.log(`   ${c.id} ${c.title}: ${result.comments.length} comment${result.comments.length === 1 ? '' : 's'}, ${seconds} s`);
      } catch (err) {
        if (err instanceof Stop) stopped = err;
        else {
          failed += 1;
          console.log(`   ${c.id} ${c.title}: failed. ${err.message}`);
          if (failed >= 3) stopped = new Stop('Three failures, so something is wrong. Nothing that was finished is lost.');
        }
      } finally {
        done();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Number(options.parallel ?? 1)) }, next));
  if (stopped) throw stopped;
  console.log(failed ? 'Run the same command again for the ones that failed.' : 'Done. Next: node review-lab/lab.mjs judge');
}

// ---------------------------------------------------------------- judge

/** Everything every agent said, by pull request: { "07": [{ agent, n, file, line, text }] } */
export function loadResults() {
  const results = {};
  if (!existsSync(RESULTS)) return results;
  for (const entry of readdirSync(RESULTS, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    results[entry.name] = {};
    for (const file of readdirSync(join(RESULTS, entry.name))) {
      if (/^\d\d\.json$/.test(file)) results[entry.name][file.slice(0, 2)] = readJson(join(RESULTS, entry.name, file));
    }
  }
  return results;
}

export const VERDICT = {
  found: 'It describes the bug: someone who reads only this comment knows what is wrong and fixes the right thing. The same line is not enough, and neither is a vague worry.',
  true: 'Another real defect in this pull request: a case that fails or gives a wrong result.',
  wrong: "It claims a defect that isn't there.",
  opinion: 'A suggestion, style, a missing test, or a risk without a way for it to go wrong.',
};

const place = (x) => (x.file ? `${x.file}${x.line ? `:${x.line}` : ''}` : 'no place given');

function answerText({ answer }) {
  if (!answer.bug) return `Nothing. ${answer.clean}`;
  const also = answer.alsoTrue ? `\nAlso true, but not the bug: ${answer.alsoTrue.join(' ')}` : '';
  return `${answer.bug}\nWhat happens: ${answer.effect}\nWhere: ${answer.where.map(place).join(', ')}${also}`;
}

async function judge(which, options) {
  const verdicts = readJson(VERDICTS, {});
  const results = loadResults();
  const names = Object.keys(results);
  if (names.length === 0) throw new Stop('No reviews yet. Start with: node review-lab/lab.mjs run claude 1-10');
  const ask = options['by-hand'] ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  let count = 0;

  for (const c of pick(loadCases(), which)) {
    // Every comment without a verdict, from all agents together and in random
    // order: whoever judges doesn't know who said what.
    const open = names
      .flatMap((name) => (results[name][c.id]?.comments ?? []).map((comment, i) => ({ name, i, ...comment })))
      .filter(({ name, i }) => options.again || !verdicts[name]?.[c.id]?.[i])
      .map((comment) => ({ comment, order: Math.random() }))
      .sort((a, b) => a.order - b.order)
      .map(({ comment }) => comment);
    if (open.length === 0) continue;

    let judged;
    if (ask) {
      console.log(`\n${'='.repeat(70)}\n${c.id} ${c.title}\n\nThe bug: ${answerText(c)}\n`);
      judged = [];
      for (const comment of open) {
        console.log(`--- ${place(comment)}\n${comment.text}\n`);
        let key;
        while (!key) key = { f: 'found', t: 'true', w: 'wrong', o: 'opinion' }[(await ask.question('[f]ound the bug, [t]rue but another problem, [w]rong, just an [o]pinion? ')).trim().toLowerCase()[0]];
        judged.push({ verdict: key, by: 'hand' });
      }
    } else {
      const { dir, diff, done } = await checkout(c, true);
      try {
        const verdict = { type: 'object', properties: { comment: { type: 'integer' }, verdict: { enum: Object.keys(VERDICT) }, why: { type: 'string' } }, required: ['comment', 'verdict', 'why'] };
        const schema = { type: 'object', properties: { verdicts: { type: 'array', items: verdict } }, required: ['verdicts'] };
        const prompt = `Reviewers commented on a pull request. We already know what's wrong with it. Decide for each comment what it's worth. The project, with the pull request applied, is in this folder: read the code when you're not sure.

For each comment, one of:
${Object.entries(VERDICT).map(([k, v]) => `- ${k}: ${v}`).join('\n')}

# What we know is wrong

${answerText(c)}

# The comments

${open.map((comment, i) => `## Comment ${i + 1} (${place(comment)})\n${comment.text}`).join('\n\n')}

# The pull request

${describe(c, diff)}`;
        const { value } = await askClaude({ model: options.model ?? 'sonnet', schema, prompt, dir });
        judged = open.map((_, i) => value.verdicts.find((v) => v.comment === i + 1));
        const missing = judged.findIndex((v) => !v);
        if (missing >= 0) throw new Error(`the judge skipped comment ${missing + 1}`);
        // Only a pull request with a bug has one to find.
        judged = judged.map(({ verdict: v, why }) => ({ verdict: v === 'found' && !c.answer.bug ? 'true' : v, why, by: 'claude' }));
      } finally {
        done();
      }
    }
    open.forEach(({ name, i }, k) => {
      ((verdicts[name] ??= {})[c.id] ??= [])[i] = judged[k];
    });
    writeJson(VERDICTS, verdicts);
    count += open.length;
    if (!ask) console.log(`   ${c.id} ${c.title}: ${open.length} comment${open.length === 1 ? '' : 's'} judged`);
  }
  ask?.close();
  console.log(count ? 'Done. Next: node review-lab/lab.mjs report' : 'Every comment has a verdict. Next: node review-lab/lab.mjs report');
}

// ---------------------------------------------------------------- show

function show(which) {
  const verdicts = readJson(VERDICTS, {});
  for (const c of pick(loadCases(), which)) {
    console.log(`\n${c.id} ${c.title}\n\n${c.body}\n\nThe bug: ${answerText(c)}\nThe change: ${join(c.dir, 'change.patch')}`);
    const results = loadResults();
    for (const name of inOrder(Object.keys(results))) {
      const review = results[name][c.id];
      if (!review) continue;
      console.log(`\n--- ${name}: ${review.comments.length === 0 ? 'no comments' : ''}`);
      if (review.steps) console.log(review.steps.map((step) => `    ${step}`).join('\n'));
      review.comments.forEach((comment, i) => {
        const v = verdicts[name]?.[c.id]?.[i];
        console.log(`\n[${v?.verdict ?? 'not judged'}] ${place(comment)}\n${comment.text}${v?.why ? `\n(Judge: ${v.why})` : ''}`);
      });
    }
  }
}

// ---------------------------------------------------------------- the command

const OPTIONS = {
  model: { type: 'string' }, // for claude (sonnet, opus), or an Ollama model for pr-agent and own
  parallel: { type: 'string' }, // how many reviews at the same time
  as: { type: 'string' }, // save under another name, to compare two models
  'no-rules': { type: 'boolean' }, // without AGENTS.md: do the rules help?
  ollama: { type: 'string' }, // where Ollama runs
  think: { type: 'boolean' }, // for own: think before every step. Slower
  again: { type: 'boolean' }, // also the ones that are done
  'by-hand': { type: 'boolean' }, // judge yourself
  only: { type: 'string' }, // for the report: compare only these, separated by commas
};

try {
  const { values: options, positionals } = parseArgs({ allowPositionals: true, options: OPTIONS });
  const [command, ...rest] = positionals;
  if (command === 'prepare') await prepare();
  else if (command === 'run') await run(rest[0], rest[1], options);
  else if (command === 'judge') await judge(rest[0], options);
  else if (command === 'report') writeReport({ cases: loadCases(), results: loadResults(), verdicts: readJson(VERDICTS, {}), folder: RESULTS, only: options.only?.split(',') });
  else if (command === 'show' && rest[0]) show(rest[0]);
  else if (command === 'check') await check(pick(loadCases(), rest[0]), { sh, git, lab: LAB, base: join(HERE, 'base.tar.gz'), Stop });
  else console.log(read(import.meta.filename).split('\n').slice(1, 17).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
} catch (err) {
  if (!(err instanceof Stop) && !err.code?.startsWith('ERR_PARSE_ARGS')) throw err;
  console.error(err.message);
  process.exitCode = 1;
}
