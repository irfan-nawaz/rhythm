// Starts the built API and worker against a real Postgres and Valkey, and walks
// the main path: migrations, catalogue, sign-up, one task, a question to the
// assistant, another app signing in, and a read from every part of the app. The
// unit tests never touch a database, so this is what catches a broken query or
// migration. CI runs it on every pull request.
//
// The assistant's model is a stand-in that always wants to add the same task.
// How good a real model is, is what assistant-lab/ measures.
//
// On your machine, from backend/:
//   docker compose up -d
//   npm run build
//   node --import tsx --test test/smoke.ts
//
// Each run leaves one throwaway account behind, so don't point it at real data.
// (npm test runs only *.test.ts, so it skips this file.)

import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

const PORT = '4100'; // not 4000, so it can run next to `npm run dev`
const MODEL_PORT = 4101;
const API = `http://localhost:${PORT}`;

// NODE_ENV=production, so config comes from here and never from a .env file.
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'production',
  LOG_LEVEL: 'info',
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://rhythm:rhythm@localhost:5432/rhythm',
  CACHE_URL: process.env.CACHE_URL ?? 'redis://localhost:6379',
  QUEUE_URL: process.env.QUEUE_URL ?? 'redis://localhost:6380',
  APP_URL: 'http://localhost:3000',
  PORT,
  METRICS_PORT: '9564',
  SHUTDOWN_DELAY_MS: '0',
  ASSISTANT_MODEL: 'stand-in',
  OLLAMA_URL: `http://localhost:${MODEL_PORT}`,
};

const run = (script: string) => execFileSync('node', [`dist/scripts/${script}.js`], { env, encoding: 'utf8' });

/** Answers like Ollama: sends the question to Tasks, asks for a new task once, then says it's ready. */
const model = createServer((req, res) => {
  let text = '';
  req.on('data', (chunk) => (text += chunk)).on('end', () => {
    const { format, messages } = JSON.parse(text) as { format?: object; messages: { role: string }[] };
    const message = format
      ? { content: '{"parts":[{"helper":"tasks","request":"Remind me to feed the cat every day at 8"}]}' }
      : messages.at(-1)!.role === 'tool'
        ? { content: "It's ready to check." }
        : { content: '', tool_calls: [{ function: { name: 'new_task', arguments: { title: 'Feed the cat', repeat: 'daily', time: '8 am' } } }] };
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ message: { role: 'assistant', ...message }, prompt_eval_count: 900, eval_count: 20 }));
  });
});

let api: ChildProcess;
let worker: ChildProcess;
let log = '';
let cookie = '';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  assert.ok(res.ok, `${method} ${path} answered ${res.status}: ${text}`);
  cookie = res.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
  return JSON.parse(text);
}

before(async () => {
  run('migrate');
  run('seed');
  model.listen(MODEL_PORT);
  api = spawn('node', ['dist/api/main.js'], { env });
  worker = spawn('node', ['dist/worker/main.js'], { env: { ...env, METRICS_PORT: '9565' } });
  for (const stream of [api.stdout, api.stderr, worker.stdout, worker.stderr]) stream?.on('data', (chunk) => (log += chunk));

  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (api.exitCode !== null) break;
    const ready = await fetch(`${API}/readyz`).then((res) => res.ok, () => false);
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The API never became ready:\n${log}`);
});

after(() => {
  api?.kill('SIGKILL');
  worker?.kill('SIGKILL');
  model.close();
});

const titles = async () => (await call('GET', '/api/tasks')).tasks.map((t: { title: string }) => t.title);

test('a second migration run finds nothing to do', () => {
  assert.match(run('migrate'), /"applied":0/);
});

test('sign up, add a task, tick it off', async () => {
  await call('POST', '/api/auth/register', {
    name: 'Smoke test',
    email: `smoke-${Date.now()}@example.com`,
    password: 'only-for-this-test',
    timezone: 'Asia/Kolkata',
  });
  assert.match(cookie, /^rhythm_sid=/);

  const { groups } = await call('GET', '/api/groups');
  const { task } = await call('POST', '/api/tasks', {
    groupId: groups[0].id,
    title: 'Water the plants',
    scheduleType: 'daily',
    dueTime: '07:30',
  });
  await call('POST', `/api/tasks/${task.id}/complete`, {});

  const { tasks } = await call('GET', '/api/dashboard');
  assert.equal(tasks.done, 1);
});

test('changing one thing about a task leaves the rest alone', async () => {
  const { groups } = await call('GET', '/api/groups');
  const { task } = await call('POST', '/api/tasks', { groupId: groups[0].id, title: 'Read', scheduleType: 'daily', dueTime: '21:00', notify: false, graceMinutes: 45 });
  const { task: changed } = await call('PATCH', `/api/tasks/${task.id}`, { dueTime: '22:00' });
  assert.deepEqual([changed.dueTime, changed.notify, changed.graceMinutes], ['22:00', false, 45]);
});

test('log a weight and set a goal', async () => {
  const { today } = await call('GET', '/api/weight');
  await call('PUT', `/api/weight/entries/${today}`, { kg: 80 });
  await call('PUT', '/api/weight/goal', { targetKg: 78, heightCm: 175 });
  const { latest, goal } = await call('GET', '/api/weight');
  assert.deepEqual([latest.kg, goal.targetKg], [80, 78]);
});

test('the assistant prepares a task, and only a tap adds it', async () => {
  await call('POST', '/api/assistant/messages', { text: 'Remind me to feed the cat every day at 8' });
  let answer;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const { chat } = await call('GET', '/api/assistant');
    answer = chat.messages.at(-1);
    if (!['queued', 'working'].includes(answer.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(answer.text, "It's ready to check.", log);
  assert.deepEqual([answer.drafts.length, answer.drafts[0].card.lines[1].value], [1, 'Every day by 08:00']);
  assert.ok(!(await titles()).includes('Feed the cat'));

  // Somebody else can't see it, tap it or report it. For them it doesn't exist.
  const mine = cookie;
  await call('POST', '/api/auth/register', { name: 'Somebody else', email: `smoke-else-${Date.now()}@example.com`, password: 'only-for-this-test', timezone: 'Asia/Kolkata' });
  assert.equal((await call('GET', '/api/assistant')).chat, null);
  for (const [method, path] of [
    ['POST', `drafts/${answer.drafts[0].id}/approve`],
    ['POST', `drafts/${answer.drafts[0].id}/decline`],
    ['POST', `answers/${answer.id}/report`],
    ['GET', `answers/${answer.id}/trace`],
  ]) {
    const res = await fetch(`${API}/api/assistant/${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    assert.equal(res.status, 404, `${method} ${path}`);
  }
  cookie = mine;

  const { draft } = await call('POST', `/api/assistant/drafts/${answer.drafts[0].id}/approve`, {});
  assert.equal(draft.status, 'approved');
  assert.ok((await titles()).includes('Feed the cat'));

  // Every call to the model is written down, and a wrong answer can be reported.
  const { instructions, calls } = await call('GET', `/api/assistant/answers/${answer.id}/trace`);
  assert.match(instructions, /^[0-9a-f]{8}$/);
  assert.deepEqual(calls.map((c: { helper: string; tokensIn: number; tools: { name: string }[] }) => [c.helper, c.tokensIn, c.tools.map((t) => t.name).join()]), [
    ['coordinator', 900, ''],
    ['tasks', 900, 'new_task'],
    ['tasks', 900, ''],
  ]);
  const reported = await fetch(`${API}/api/assistant/answers/${answer.id}/report`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"comment":"It is a dog"}' });
  assert.equal(reported.status, 204);
  assert.match(run('assistant-reports'), /Asked: +Remind me to feed the cat[^]*They say: It is a dog[^]*used: +new_task/);
});

test('another app signs in, prepares a change, and is disconnected', async () => {
  const verifier = 'smoke-test-'.repeat(5);
  const app = await call('POST', '/api/oauth/register', { client_name: 'Smoke app', redirect_uris: ['http://localhost:9/callback'] });
  const request = {
    response_type: 'code',
    client_id: app.client_id,
    redirect_uri: 'http://localhost:9/callback',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  };
  const { back } = await call('POST', '/api/oauth/authorize', { request, allow: true });
  const exchange = await fetch(`${API}/api/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: app.client_id, code: new URL(back).searchParams.get('code')!, code_verifier: verifier }),
  });
  const { access_token: token } = (await exchange.json()) as { access_token: string };
  const useTool = (name: string, input: object) =>
    fetch(`${API}/api/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }),
    });

  assert.match(await (await useTool('find_tasks', {})).text(), /Feed the cat/);
  assert.match(await (await useTool('delete_task', { task: 'Feed the cat' })).text(), /not done/);
  assert.ok((await titles()).includes('Feed the cat'));
  assert.equal((await call('GET', '/api/assistant')).fromApps[0].app, 'Smoke app');

  const { apps } = await call('GET', '/api/connected-apps');
  await fetch(`${API}/api/connected-apps/${apps[0].id}`, { method: 'DELETE', headers: { cookie } });
  assert.equal((await useTool('find_tasks', {})).status, 401);
});

test('every part of the app answers', async () => {
  const { groups } = await call('GET', '/api/groups');
  const group = `/api/groups/${groups[0].id}`;
  for (const path of [
    '/api/me',
    '/api/today',
    '/api/calendar?from=2026-01-01&to=2026-12-31',
    '/api/money',
    '/api/money/bills',
    '/api/nutrition/day',
    '/api/nutrition/week',
    '/api/foods?q=rice',
    '/api/meal-plan/today',
    `${group}/recipes`,
    `${group}/groceries`,
    '/api/exercises',
    '/api/workouts',
    '/api/routines',
    '/api/weight',
    '/api/assistant',
    '/api/connected-apps',
    '/api/notifications',
    '/api/webhooks',
  ]) {
    await call('GET', path);
  }

  // Home leaves out a section that fails and still answers 200, so look inside.
  const { unavailable } = await call('GET', '/api/dashboard');
  assert.deepEqual(unavailable, []);
});

test('SIGTERM shuts both down cleanly', async () => {
  for (const running of [api, worker]) {
    running.kill('SIGTERM');
    const [code] = await once(running, 'exit');
    assert.equal(code, 0, log);
  }
});
