// Proves the answers. For every pull request with a bug: Rhythm still builds and
// passes its own tests with the bug in it, the proof fails, and with the fix the
// proof passes. For the ones without a bug: everything passes.
//
// Needs Postgres and two Valkeys: docker compose up -d postgres cache queue
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { join, relative } from 'node:path';

const HERE = import.meta.dirname;
const env = {
  LAB_DATABASE_URL: process.env.LAB_DATABASE_URL ?? 'postgres://rhythm:rhythm@localhost:5432/rhythm',
  LAB_CACHE_URL: process.env.LAB_CACHE_URL ?? 'redis://localhost:6379',
  LAB_QUEUE_URL: process.env.LAB_QUEUE_URL ?? 'redis://localhost:6380',
};

const answers = (url) =>
  new Promise((resolve) => {
    const { hostname, port } = new URL(url);
    const socket = connect({ host: hostname, port: Number(port), timeout: 2000 }, () => resolve(!socket.destroy().connecting));
    socket.on('error', () => resolve(false)).on('timeout', () => resolve(false));
  });

function files(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)));
}

export async function check(cases, { sh, git, lab, base, Stop }) {
  for (const url of Object.values(env)) {
    if (!(await answers(url))) throw new Stop(`Nothing answers at ${new URL(url).host}. Start the databases first: docker compose up -d postgres cache queue`);
  }
  const root = join(lab, 'check');
  const must = async (what, command, args, options) => {
    const { code, out, err } = await sh(command, args, options);
    if (code !== 0) throw new Error(`${what}:\n${(out + err).slice(-2500)}`);
    return out;
  };
  const build = async (dir) => {
    await must('it does not build', 'node_modules/.bin/tsc', ['-p', 'tsconfig.build.json', '--incremental', '--tsBuildInfoFile', '.cache/build.tsbuildinfo'], { cwd: join(dir, 'backend') });
    // Compiled files whose source belongs to another pull request.
    const sources = new Set(files(join(dir, 'backend/src')).map((f) => f.replace(/\.ts$/, '')));
    for (const f of files(join(dir, 'backend/dist'))) if (!sources.has(f.replace(/\.js(\.map)?$/, ''))) rmSync(join(dir, 'backend/dist', f));
  };

  // before: Rhythm as it was. wrong: with the pull request. right: with the bug fixed as well.
  const [before, wrong, right] = ['before', 'wrong', 'right'].map((name) => join(root, name));
  if (!existsSync(join(root, 'ready.txt'))) {
    console.log('Getting ready (once, about a minute)');
    rmSync(root, { recursive: true, force: true });
    for (const dir of [before, wrong, right]) {
      mkdirSync(dir, { recursive: true });
      await must('unpacking', 'tar', ['xzf', base, '-C', dir]);
      await git(dir, 'init', '-q', '-b', 'main');
      await git(dir, 'add', '-A');
      await git(dir, 'commit', '-q', '-m', 'Rhythm');
      if (dir === before) await must('npm ci', 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: join(dir, 'backend') });
      else symlinkSync(join(before, 'backend/node_modules'), join(dir, 'backend/node_modules'));
    }
    await build(before);
    await must('writing', 'node', ['-e', `require('fs').writeFileSync(${JSON.stringify(join(root, 'ready.txt'))}, '')`]);
  }

  let bad = 0;
  for (const c of cases) {
    const hasBug = Boolean(c.answer.bug);
    const proof = join(c.dir, 'proof.mjs');
    try {
      for (const dir of [wrong, right]) {
        await git(dir, 'checkout', '-q', '-f', 'main');
        await git(dir, 'clean', '-fdq', '-e', 'node_modules', '-e', 'dist', '-e', '.cache');
        await git(dir, 'apply', join(c.dir, 'change.patch'));
      }
      if (hasBug) await git(right, 'apply', join(c.dir, 'fix.patch'));
      const run = async (dir, n) => {
        await build(dir);
        if (!existsSync(proof)) return 0;
        const { code, out, err } = await sh('node', [join(HERE, 'proof.mjs'), dir, proof], { env: { ...env, LAB_BASE: before, LAB_CACHE_URL: `${env.LAB_CACHE_URL.replace(/\/\d*$/, '')}/${n}`, LAB_QUEUE_URL: `${env.LAB_QUEUE_URL.replace(/\/\d*$/, '')}/${n + 4}` } });
        if (code > 1) throw new Error(`the proof broke:\n${(out + err).slice(-1500)}`);
        return code;
      };
      const [withBug, withFix] = await Promise.all([run(wrong, 1), hasBug ? run(right, 2) : 0]);
      await must("Rhythm's own tests and types", 'npm', ['run', '-s', 'typecheck'], { cwd: join(wrong, 'backend') });
      await must("Rhythm's own tests and types", 'npm', ['test'], { cwd: join(wrong, 'backend') });
      if (hasBug ? !(withBug === 1 && withFix === 0) : withBug !== 0) throw new Error(`the proof ${withBug ? 'fails' : 'passes'} with the pull request and ${withFix ? 'fails' : 'passes'} with the fix`);
      console.log(`   ${c.id} ${c.title}: ${hasBug ? 'fails with the bug, passes without it' : 'nothing wrong'}`);
    } catch (err) {
      bad += 1;
      console.log(`   ${c.id} ${c.title}: ${err.message}`);
    }
  }
  if (bad) throw new Stop(`${bad} of ${cases.length} did not behave as the answers say.`);
  console.log(`All ${cases.length} behave as the answers say.`);
}
