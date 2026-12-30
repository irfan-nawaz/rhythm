export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  const { body: { account } } = await asha.post('/api/money/accounts', { name: 'Savings', kind: 'bank', balance: 10000 });
  const { body: { entry } } = await ravi.post('/api/money/entries', { kind: 'expense', amount: 500, category: 'fun' });
  const own = (await ravi.post('/api/money/accounts', { name: 'Card', kind: 'bank', balance: 0 })).body.account.id;
  t.expect((await ravi.post('/api/money/entries/move', { ids: [entry.id], accountId: own })).body, { moved: 1 }, 'moving works');
  await ravi.post('/api/money/entries/move', { ids: [entry.id], accountId: account.id });
  t.assert.equal((await asha.get('/api/money/accounts')).body.accounts[0].value, 10000, "another person's expense changed Asha's balance");
}
