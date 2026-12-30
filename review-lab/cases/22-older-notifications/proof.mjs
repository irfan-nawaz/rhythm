export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  // What the scheduler does: many rows in one transaction.
  await t.sql`insert into notifications (user_id, kind, occurrence_key, title, body, status)
    select ${asha.id}, 'test', n::text, 'Reminder ' || n, '', 'sent' from generate_series(1, 40) n`;
  const first = (await asha.get('/api/notifications')).body.notifications;
  t.expect(first.length, 30, 'the first page');
  let next = await asha.get(`/api/notifications?before=${first.at(-1).id}`);
  if (next.status === 400) next = await asha.get(`/api/notifications?before=${first.at(-1).createdAt}`);
  t.expect(next.status, 200, 'the second page opens');
  t.assert.equal(new Set([...first, ...next.body.notifications].map((n) => n.id)).size, 40, 'both pages together');
}
