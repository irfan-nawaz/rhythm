export default async function (t) {
  await t.migrate();
  const api = await t.start('api', { CACHE_URL: 'redis://127.0.0.1:1' });
  const { status, body } = await t.request(api, 'GET', '/readyz');
  t.expect(body.checks.database.ok, true, 'the database is fine');
  t.assert.equal(status, 200, 'without the cache');
}
