export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const { body } = await asha.post('/api/calendar-feed');
  const path = new URL(body.url).pathname;
  t.expect((await t.request(api, 'GET', path)).status, 200, 'the feed opens');
  await t.sleep(300);
  t.assert.ok(!api.logs.includes(path.split('/').pop()), 'the secret from the link is in the logs');
}
