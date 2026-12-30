export default async function (t) {
  const { daysBetween } = await t.load('domain/schedule.js');
  t.assert.deepEqual([daysBetween('2026-02-27', '2026-03-01'), daysBetween('2026-03-01', '2026-02-27'), daysBetween('2026-10-24', '2026-10-26')], [2, -2, 2]);
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  await asha.post('/api/money/accounts', { name: 'Savings', kind: 'bank', balance: 10 });
  t.assert.equal((await asha.get('/api/money/accounts')).body.accounts[0].staleDays, 0);
}
