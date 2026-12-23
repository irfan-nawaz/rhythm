export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const { todayIn, addDays } = await t.load('domain/schedule.js');
  const { body: { task } } = await asha.post('/api/tasks', { groupId: asha.groupId, title: 'Knee bends', scheduleType: 'daily', dueTime: '09:00' });
  await asha.post(`/api/tasks/${task.id}/complete`, {});
  const today = todayIn(asha.timezone);
  const csv = async (from, to) => (await asha.get(`/api/groups/${asha.groupId}/export?from=${from}&to=${to}`)).body;
  t.expect((await csv(addDays(today, -7), addDays(today, 7))).includes('Knee bends'), true, 'a wide range has it');
  t.assert.ok((await csv(today, today)).includes('Knee bends'), 'what was done on the last day is missing');
}
