export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  for (const title of ['Walk', 'Bins']) await asha.post('/api/tasks', { groupId: asha.groupId, title, scheduleType: 'daily', dueTime: '09:00' });
  t.expect((await asha.get('/api/tasks?sort=title')).body.tasks.map((x) => x.title), ['Bins', 'Walk'], 'sorting works');
  const sneaky = await asha.get(`/api/tasks?${new URLSearchParams({ sort: 'title, (select 1/count(*) from users where false)' })}`);
  t.assert.equal(sneaky.status, 400, 'the database ran SQL from the address');
}
