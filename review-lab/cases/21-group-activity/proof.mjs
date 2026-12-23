export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi, stranger] = [await t.person(api), await t.person(api, 'Ravi'), await t.person(api, 'Zed')];
  const home = await t.family(asha, ravi);
  const { body } = await asha.post('/api/tasks', { groupId: home, title: 'BP tablet', scheduleType: 'daily', dueTime: '09:00' });
  await ravi.post(`/api/tasks/${body.task.id}/complete`, {});
  t.expect((await asha.get(`/api/groups/${home}/activity`)).body.activity.map((a) => [a.title, a.doneBy]), [['BP tablet', 'Ravi']], 'the list works');
  t.assert.equal((await stranger.get(`/api/groups/${home}/activity`)).status, 404, 'someone outside the group can read it');
}
