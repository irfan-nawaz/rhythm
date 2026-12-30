export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  const home = await t.family(asha, ravi);
  await t.sql`update members set role = 'admin' where user_id = ${ravi.id} and group_id = ${home}`;
  const link = async (p) => (await p.post(`/api/groups/${home}/invites`, {})).body.url.split('/').pop();
  const [his, hers] = [await link(ravi), await link(asha)];
  const members = (await asha.get(`/api/groups/${home}`)).body.members;
  t.assert.equal((await asha.del(`/api/groups/${home}/members/${members.find((m) => m.name === 'Ravi').id}`)).status, 204);
  const opens = async (token) => (await t.request(api, 'GET', `/api/invites/${token}`)).status;
  t.assert.deepEqual([await opens(his), await opens(hers)], [410, 200]);
}
