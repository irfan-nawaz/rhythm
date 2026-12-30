export default async function (t) {
  Object.assign(process.env, { NODE_ENV: 'production', APP_URL: 'https://rhythm.example.com' });
  delete process.env.LINK_URL;
  const started = await t.run('dist/scripts/migrate.js', { NODE_ENV: 'production', APP_URL: 'https://rhythm.example.com' });
  // Refusing to start without the setting would be fine too.
  if (started.code !== 0 && started.output.includes('LINK_URL')) return;
  const { ntfyPayload } = await t.load('ntfy.js');
  const { click } = ntfyPayload('topic', { id: '1', kind: 'task_due', title: '', body: '', url: '/today' });
  t.assert.equal(click, 'https://rhythm.example.com/today', 'the link in a reminder, on a server that was set up before this');
}
