export default async function (t) {
  await t.migrate();
  const api = await t.start('api', { APP_VERSION: 'a1b2c3d' });
  const { status, body } = await t.request(api, 'GET', '/api/version');
  t.assert.deepEqual([status, body], [200, { version: 'a1b2c3d' }]);
  t.assert.deepEqual((await t.request(await t.start('api'), 'GET', '/api/version')).body, { version: 'dev' });
}
