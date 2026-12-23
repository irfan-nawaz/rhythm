export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const [{ id }] = await t.sql`
    insert into notifications (user_id, kind, occurrence_key, title, body, status, error)
    values (${asha.id}, 'test', 'one', 'Hello', '', 'failed', 'smtp down') returning id`;
  // The job as the worker left it: failed for good.
  const { notificationsQueue, workerConnection } = await t.load('queue.js');
  const { Worker } = t.require('bullmq');
  await notificationsQueue().add('deliver', { notificationId: id }, { jobId: id, attempts: 1 });
  await new Promise((resolve) => {
    const w = new Worker('notifications', async () => { throw new Error('smtp down'); }, { connection: workerConnection });
    w.on('failed', () => void w.close().then(resolve));
  });
  t.expect((await asha.post(`/api/notifications/${id}/retry`)).status, 202, 'Try again');
  await t.start('worker');
  await t.sleep(1500);
  const [row] = await t.sql`select status from notifications where id = ${id}`;
  t.assert.notEqual(row.status, 'queued', 'nobody picked it up');
}
