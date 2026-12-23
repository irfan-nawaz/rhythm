export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const send = (tasks) => asha.post(`/api/groups/${asha.groupId}/tasks/import`, { tasks });
  const daily = (title) => ({ title, scheduleType: 'daily', dueTime: '09:00' });
  t.expect((await send([daily('Bins')])).body, { added: 1 }, 'a good list');
  t.expect((await send([daily('Walk'), daily('Water'), { title: 'Gym', scheduleType: 'weekly', dueTime: '18:00' }])).status, 400, 'a list with a mistake');
  const [{ count }] = await t.sql`select count(*)::int as count from tasks where group_id = ${asha.groupId}`;
  t.assert.equal(count, 1, 'part of the wrong list was added');
}
