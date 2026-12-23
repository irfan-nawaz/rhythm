export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  const home = await t.family(asha, ravi);
  t.expect((await ravi.post(`/api/groups/${home}/invites`, {})).status, 201, 'a member can invite');
  t.expect((await asha.post(`/api/groups/${home}/invites`, { role: 'admin' })).status, 201, 'the owner can invite an admin');
  t.assert.equal((await ravi.post(`/api/groups/${home}/invites`, { role: 'admin' })).status, 403, 'a member can make an admin link');
}
