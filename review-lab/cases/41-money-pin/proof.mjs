export default async function (t) {
  await t.migrate();
  const api = await t.start('api', { RATE_LIMIT_AUTH_MAX: '10' });
  const asha = await t.person(api);
  t.expect((await asha.put('/api/me/pin', { pin: '4821', password: asha.password })).status, 204, 'the PIN is set');
  t.expect((await asha.post('/api/me/pin/check', { pin: '4821' })).body, { ok: true }, 'the right PIN opens');
  let last;
  for (let i = 0; i < 12; i += 1) last = await asha.post('/api/me/pin/check', { pin: String(1000 + i) });
  t.assert.equal(last.status, 429, 'thirteen guesses in a row were all allowed');
}
