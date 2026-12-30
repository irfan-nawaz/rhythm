export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const [asha, ravi] = [await t.person(api), await t.person(api, 'Ravi')];
  await asha.post('/api/exercises', { name: 'Knee physio, left', muscleGroup: 'legs', equipment: 'none', kind: 'duration' });
  const names = async (p) => (await p.get('/api/exercises')).body.exercises.map((e) => e.name);
  t.expect(await names(asha), ['Knee physio, left'], 'you see your own');
  await t.sleep(100);
  t.assert.deepEqual(await names(ravi), [], "someone else sees Asha's own exercise");
}
