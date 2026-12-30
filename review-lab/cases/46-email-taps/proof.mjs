export default async function (t) {
  await t.migrate();
  const api = await t.start('api', { APP_URL: 'https://rhythm.example.com' });
  const go = (to) => t.request(api, 'GET', `/api/go?${new URLSearchParams({ to })}`);
  const ok = await go('https://rhythm.example.com/today');
  t.expect([ok.status, ok.headers.get('location')], [302, 'https://rhythm.example.com/today'], 'a link to Rhythm works');
  t.assert.equal((await go('https://rhythm.example.com.evil.example/login')).status, 400, 'it sends people to another site');
}
