export default async function (t) {
  await t.migrate({ from: t.old });
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const title = "Grandma's Sunday chicken curry with coconut and roasted red chillies (the mild one)";
  t.expect((await asha.post(`/api/groups/${asha.groupId}/recipes`, { title: 'Dal' })).status, 201, 'a short title');
  t.assert.equal((await asha.post(`/api/groups/${asha.groupId}/recipes`, { title })).status, 201, 'a title of 83 characters');
}
