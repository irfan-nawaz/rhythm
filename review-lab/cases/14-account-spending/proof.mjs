export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const { todayIn, addDays } = await t.load('domain/schedule.js');
  const { id } = (await asha.post('/api/money/accounts', { name: 'Card', kind: 'bank', balance: 5000 })).body.account;
  await asha.post('/api/money/entries', { kind: 'expense', amount: 100, category: 'fun', accountId: id });
  const seen = async () => { const a = (await asha.get('/api/money/accounts')).body.accounts[0]; return [a.spentThisMonth, a.updates]; };
  t.expect(await seen(), [100, 1], 'with one update');
  await asha.post(`/api/money/accounts/${id}/balance`, { balance: 6000, date: addDays(todayIn(asha.timezone), -1) });
  t.assert.deepEqual(await seen(), [100, 2], 'with two updates');
}
