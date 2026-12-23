// node check/proof.mjs <folder with Rhythm> <proof.mjs>: exit code 0 when the
// proof passes (no bug), 1 when it fails.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withKit } from './kit.mjs';

const [root, file] = process.argv.slice(2).map((p) => resolve(p));
const { default: proof } = await import(pathToFileURL(file).href);
const timer = setTimeout(() => {
  console.error('the proof took over a minute');
  process.exit(3);
}, 60_000);
try {
  await withKit(root, proof);
  console.log('passes');
  process.exitCode = 0;
} catch (err) {
  // An AssertionError is the bug showing itself; anything else is a broken proof.
  const bug = err?.code === 'ERR_ASSERTION';
  console.error(bug ? `fails: ${err.message}` : `broken: ${err?.stack ?? err}`);
  process.exitCode = bug ? 1 : 2;
}
clearTimeout(timer);
setTimeout(() => process.exit(), 1500).unref();
