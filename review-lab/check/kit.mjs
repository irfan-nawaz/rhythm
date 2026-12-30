// What the proofs use: a fresh database, Rhythm's real processes, and people
// who can sign in. Runs inside a built copy of Rhythm (see check.mjs).
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const ADMIN_URL = process.env.LAB_DATABASE_URL ?? 'postgres://rhythm:rhythm@localhost:5432/rhythm';
const CACHE_URL = process.env.LAB_CACHE_URL ?? 'redis://localhost:6379';
const QUEUE_URL = process.env.LAB_QUEUE_URL ?? 'redis://localhost:6380';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** Runs one proof in `root` (a copy of Rhythm with backend/dist built). Throws if the bug is there. */
export async function withKit(root, proof) {
  const backend = `${root}/backend`;
  const require = createRequire(`${backend}/package.json`);
  const pg = require('postgres');
  const postgres = pg.default ?? pg;
  const { Redis } = require('ioredis');
  const name = `lab_${process.pid}_${Date.now().toString(36)}`;
  const databaseUrl = Object.assign(new URL(ADMIN_URL), { pathname: `/${name}` }).href;
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    DATABASE_URL: databaseUrl,
    CACHE_URL,
    QUEUE_URL,
    RATE_LIMIT_AUTH_MAX: '1000',
    RATE_LIMIT_MAX: '100000',
    SCHEDULER_INTERVAL_MS: '3600000',
    SHUTDOWN_DELAY_MS: '0',
    WEBHOOK_ALLOW_PRIVATE: 'true',
  };
  Object.assign(process.env, env);

  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const sql = postgres(databaseUrl, { max: 5, onnotice: () => {}, transform: postgres.camel, types: { date: { to: 1082, from: [1082], serialize: (v) => v, parse: (v) => v } } });
  const cache = new Redis(CACHE_URL, { maxRetriesPerRequest: 1 });
  const queue = new Redis(QUEUE_URL, { maxRetriesPerRequest: 1 });
  await Promise.all([cache.flushdb(), queue.flushdb()]);
  const children = [];
  const loaded = new Set();

  const run = (script, extra = {}, cwd = backend) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script], { cwd, env: { ...env, ...extra } });
      let output = '';
      child.stdout.on('data', (d) => (output += d));
      child.stderr.on('data', (d) => (output += d));
      child.on('exit', (code) => resolve({ code, output }));
    });

  const kit = {
    assert,
    sleep,
    /** For steps on the way to the bug: a surprise here means the proof is broken, not that the bug is there. */
    expect(actual, expected, what = 'a step on the way') {
      try {
        assert.deepEqual(actual, expected);
      } catch {
        throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)?.slice(0, 500)}`);
      }
    },
    sql,
    cache,
    backend,
    /** Rhythm before the change, built: for "old and new run side by side". */
    old: process.env.LAB_BASE,
    root,
    databaseUrl,
    require,
    run,

    /** Applies the migrations: of this version, or with `from: kit.old` of the one before it. */
    async migrate({ from = root } = {}) {
      const { code, output } = await run('dist/scripts/migrate.js', {}, `${from}/backend`);
      if (code !== 0) throw new Error(`migration failed: ${output.slice(-600)}`);
    },

    /** A module of the built backend, in this process: load('domain/schedule.js'). */
    async load(path) {
      loaded.add(path);
      return import(pathToFileURL(`${backend}/dist/${path}`).href);
    },

    /** A module of the web app, as it is in the source. */
    web: (path) => import(pathToFileURL(`${root}/frontend/${path}`).href),

    /** Starts the api, worker or scheduler as its own process. */
    async start(service, extra = {}, from = root) {
      const [port, metricsPort] = [await freePort(), await freePort()];
      const child = spawn(process.execPath, [`dist/${service}/main.js`], { cwd: `${from}/backend`, env: { ...env, PORT: String(port), METRICS_PORT: String(metricsPort), HOST: '127.0.0.1', NODE_ENV: 'production', APP_URL: 'http://localhost:3000', ...extra } });
      const process_ = { logs: '', url: `http://127.0.0.1:${port}`, metricsUrl: `http://127.0.0.1:${metricsPort}/metrics`, exited: null };
      child.stdout.on('data', (d) => (process_.logs += d));
      child.stderr.on('data', (d) => (process_.logs += d));
      child.on('exit', (code) => (process_.exited = code ?? 'killed'));
      children.push(child);
      process_.stop = () => child.kill('SIGKILL');
      const ready = service === 'api' ? `${process_.url}/healthz` : `http://127.0.0.1:${metricsPort}/healthz`;
      for (let i = 0; i < 200; i += 1) {
        if (process_.exited !== null) throw new Error(`${service} stopped: ${process_.logs.slice(-800)}`);
        if (await fetch(ready).then((r) => r.ok, () => false)) return process_;
        await sleep(50);
      }
      throw new Error(`${service} didn't start: ${process_.logs.slice(-800)}`);
    },

    /** One request. Returns { status, body, headers }. */
    async request(api, method, path, { body, cookie, headers = {} } = {}) {
      const res = await fetch(`${api.url}${path}`, {
        method,
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
      const text = await res.text();
      let parsed = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status: res.status, body: parsed, headers: res.headers };
    },

    /** Signs someone up and returns them, with get, post, patch, put and del. */
    async person(api, personName = 'Asha', { timezone = 'Asia/Kolkata', email = `${personName.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}@example.com`, password = 'correct horse' } = {}) {
      const res = await kit.request(api, 'POST', '/api/auth/register', { body: { name: personName, email, password, timezone } });
      if (res.status !== 201) throw new Error(`sign-up failed: ${res.status} ${JSON.stringify(res.body)}`);
      const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const as = (method) => (path, body, on = api) => kit.request(on, method, path, { body, cookie });
      const person = { ...res.body.user, email, password, cookie, get: (path, on = api) => kit.request(on, 'GET', path, { cookie }), post: as('POST'), patch: as('PATCH'), put: as('PUT'), del: as('DELETE') };
      person.groupId = (await person.get('/api/groups')).body.groups[0].id;
      return person;
    },

    /** A shared group owned by `owner`, with the others as members. */
    async family(owner, ...others) {
      const { body } = await owner.post('/api/groups', { name: 'Home' });
      const id = body.group.id;
      for (const other of others) await sql`insert into members (group_id, user_id, name) values (${id}, ${other.id}, ${other.name})`;
      return id;
    },

    /** A time zone where it's another date than in UTC right now. */
    otherDayZone: () => (new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago'),
  };

  try {
    await proof(kit);
  } finally {
    for (const child of children) child.kill('SIGKILL');
    // Modules loaded in this process keep pools open; close what we know of.
    for (const [path, close] of [['db.js', 'closeDb'], ['cache.js', 'closeCache'], ['queue.js', 'closeQueue'], ['events.js', 'closePublisher']]) {
      if (loaded.size) await import(pathToFileURL(`${backend}/dist/${path}`).href).then((m) => m[close]?.(), () => {});
    }
    await sql.end({ timeout: 1 });
    await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
    await admin.end({ timeout: 1 });
    cache.disconnect();
    queue.disconnect();
  }
}
