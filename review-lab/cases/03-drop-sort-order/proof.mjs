export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  t.assert.equal((await asha.get('/api/today')).status, 200, 'Today');
}
