export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  t.expect((await asha.get('/api/me')).status, 200, 'Asha uses the app');
  await t.sleep(400);
  const [row] = await t.sql`select last_seen_at from users where id = ${asha.id}`;
  t.assert.ok(row.lastSeenAt, 'last_seen_at was never written');
}
