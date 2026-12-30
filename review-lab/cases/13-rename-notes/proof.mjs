export default async function (t) {
  await t.migrate({ from: t.old });
  const old = await t.start('api', {}, t.old);
  const asha = await t.person(old);
  t.expect((await asha.get('/api/today')).status, 200, 'the running version works');
  await t.migrate();
  const next = await t.start('api');
  const created = await asha.post('/api/tasks', { groupId: asha.groupId, title: 'Water', notes: 'Not the cactus', scheduleType: 'daily', dueTime: '09:00' }, next);
  t.expect([(await asha.get('/api/today', next)).body.items[0].notes, created.status], ['Not the cactus', 201], 'the new version works');
  t.assert.equal((await asha.get('/api/today')).status, 200, 'the version that is still running, after the migration');
}
