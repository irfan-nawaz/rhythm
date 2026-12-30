export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  const home = await t.family(asha, ravi);
  await asha.post(`/api/groups/${home}/members`, { name: 'Mina' });
  await asha.post(`/api/groups/${home}/members`, { name: 'Dadi' });
  await ravi.post(`/api/groups/${home}/recipes`, { title: 'Dal' });
  await asha.post(`/api/groups/${home}/recipes`, { title: 'Curry' });
  const list = async () => (await asha.get(`/api/groups/${home}/recipes`)).body.recipes.map((r) => [r.title, r.addedBy]);
  t.assert.deepEqual(await list(), [['Curry', 'Asha'], ['Dal', 'Ravi']]);
  await t.sql`delete from users where id = ${ravi.id}`;
  t.assert.deepEqual(await list(), [['Curry', 'Asha'], ['Dal', null]]);
}
