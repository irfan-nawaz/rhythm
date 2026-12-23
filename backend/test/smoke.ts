// Starts the built API against a real Postgres and Valkey, and walks the main
// path: migrations, catalogue, sign-up, one task, and a read from every part of
// the app. The unit tests never touch a database, so this is what catches a
// broken query or migration. CI runs it on every pull request.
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
import { once } from 'node:events';
import { after, before, test } from 'node:test';

const PORT = '4100'; // not 4000, so it can run next to `npm run dev`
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
};

const run = (script: string) => execFileSync('node', [`dist/scripts/${script}.js`], { env, encoding: 'utf8' });

let api: ChildProcess;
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
  api = spawn('node', ['dist/api/main.js'], { env });
  api.stdout?.on('data', (chunk) => (log += chunk));
  api.stderr?.on('data', (chunk) => (log += chunk));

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
});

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
    '/api/notifications',
    '/api/webhooks',
  ]) {
    await call('GET', path);
  }

  // Home leaves out a section that fails and still answers 200, so look inside.
  const { unavailable } = await call('GET', '/api/dashboard');
  assert.deepEqual(unavailable, []);
});

test('SIGTERM shuts the API down cleanly', async () => {
  api.kill('SIGTERM');
  const [code] = await once(api, 'exit');
  assert.equal(code, 0, log);
});
