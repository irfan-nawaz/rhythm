export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  await t.family(asha, ravi);
  const parents = (await asha.post('/api/groups', { name: 'Parents' })).body.group.id;
  const suggested = async () => (await asha.get(`/api/groups/${parents}/suggestions`)).body.people.map((p) => p.name);
  t.expect(await suggested(), ['Ravi'], 'Ravi is suggested');
  await asha.post(`/api/groups/${parents}/members`, { name: 'Mina' });
  t.assert.deepEqual(await suggested(), ['Ravi'], 'after adding a child without an account');
}
