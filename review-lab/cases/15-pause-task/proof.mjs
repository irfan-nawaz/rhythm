export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, zed] = [await t.person(api), await t.person(api, 'Zed')];
  const { id } = (await asha.post('/api/tasks', { groupId: asha.groupId, title: 'Water', scheduleType: 'daily', dueTime: '09:00' })).body.task;
  const state = async () => { const [r] = await t.sql`select active, next_check_at is not null as due from tasks where id = ${id}`; return [r.active, r.due]; };
  t.assert.equal((await zed.post(`/api/tasks/${id}/pause`)).status, 404);
  t.assert.equal((await asha.post(`/api/tasks/${id}/pause`)).status, 204);
  t.assert.deepEqual([await state(), (await asha.get('/api/today')).body.items.length], [[false, false], 0]);
  t.assert.equal((await asha.del(`/api/tasks/${id}/pause`)).status, 204);
  t.assert.deepEqual([await state(), (await asha.get('/api/today')).body.items.length], [[true, true], 1]);
}
