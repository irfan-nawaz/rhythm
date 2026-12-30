export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  const home = await t.family(asha, ravi);
  const { id } = (await asha.post('/api/tasks', { groupId: home, title: 'BP tablet', scheduleType: 'daily', dueTime: '09:00' })).body.task;
  await ravi.post(`/api/tasks/${id}/complete`, {});
  t.expect((await ravi.post(`/api/tasks/${id}/notes`, { text: 'Only half' })).status, 201, 'the note is saved');
  const [n] = await t.sql`select id from notifications where user_id = ${asha.id}`;
  const { DeliveryService } = await t.load('worker/delivery.service.js');
  const { sql } = await t.load('db.js');
  t.assert.notEqual(await new DeliveryService(sql).deliver(n.id), 'cancelled', 'the worker dropped the note');
}
