import { readFileSync } from 'node:fs';
import vm from 'node:vm';
export default async function (t) {
  const { pushPayload } = await t.load('worker/channels.js');
  const payload = pushPayload({ id: 'n1', title: 'BP tablet', body: '', url: '/today' }, { taskId: 't1', date: '2026-12-21', labels: { done: 'Done', snooze: 'Snooze' } });
  const handlers = {}, sent = [];
  let shown;
  const self = {
    addEventListener: (name, fn) => (handlers[name] = fn),
    registration: { showNotification: async (_title, options) => (shown = options) },
    location: { origin: 'http://localhost' },
  };
  const fetch = async (url, options) => { sent.push([url, JSON.parse(options.body)]); return { ok: true }; };
  vm.runInNewContext(readFileSync(`${t.root}/frontend/public/sw.js`, 'utf8'), { self, fetch, URL, console });
  const done = []; const waitUntil = (p) => done.push(p);
  handlers.push({ data: { json: () => JSON.parse(JSON.stringify(payload)) }, waitUntil });
  handlers.notificationclick({ action: 'done', notification: { close() {}, data: shown.data }, waitUntil });
  await Promise.all(done);
  t.expect(sent[0][0], '/api/tasks/t1/complete', 'Done ticks the task');
  t.assert.deepEqual(sent[0][1], { date: '2026-12-21' }, 'the day it was about');
}
