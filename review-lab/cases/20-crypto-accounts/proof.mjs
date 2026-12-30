export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  t.expect((await asha.post('/api/money/accounts', { name: 'Gold', kind: 'gold' })).status, 201, 'a gold account');
  t.assert.equal((await asha.post('/api/money/accounts', { name: 'Coins', kind: 'crypto' })).status, 201, 'a crypto account');
}
