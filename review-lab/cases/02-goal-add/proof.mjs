export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const { id } = (await asha.post('/api/money/goals', { name: 'Trip', targetAmount: 50000 })).body.goal;
  const add = () => asha.post(`/api/money/goals/${id}/add`, { amount: 100 });
  t.expect((await add()).body, { savedAmount: 100 }, 'one add');
  await Promise.all(Array.from({ length: 20 }, add));
  const [goal] = await t.sql`select saved_amount::int as saved from money_goals where id = ${id}`;
  t.assert.equal(goal.saved, 2100, 'after twenty more at the same time');
}
