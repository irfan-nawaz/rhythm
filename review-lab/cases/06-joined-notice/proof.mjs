export default async function (t) {
  await t.migrate();
  // A commit that takes a moment, as on a busy database.
  await t.sql`create function slow() returns trigger language plpgsql as $$ begin perform pg_sleep(1.5); return null; end $$`;
  await t.sql`create constraint trigger slow after insert on notifications deferrable initially deferred for each row execute function slow()`;
  const [api, worker] = [await t.start('api'), await t.start('worker')];
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  const home = await t.family(asha);
  const { url } = (await asha.post(`/api/groups/${home}/invites`, {})).body;
  const joined = await ravi.post(`/api/invites/${url.split('/').pop()}/accept`);
  t.expect(joined.body, { groupId: home, joined: true }, 'Ravi joins');
  await t.sleep(2500);
  const [n] = await t.sql`select status from notifications where kind = 'group_joined'`;
  t.assert.notEqual(n.status, 'queued', 'the worker looked before the row was there, and the notification is still waiting');
}
