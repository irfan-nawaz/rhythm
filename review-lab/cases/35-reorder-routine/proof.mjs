export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const exercises = [];
  for (const name of ['Squat', 'Bench', 'Row']) {
    const { exercise } = (await asha.post('/api/exercises', { name, muscleGroup: 'body', equipment: 'bar', kind: 'weight_reps' })).body;
    exercises.push({ exerciseId: exercise.id, sets: 3, reps: 5 });
  }
  const { id } = (await asha.post('/api/routines', { name: 'Full body', exercises })).body.routine;
  t.expect((await asha.put(`/api/routines/${id}/order`, { order: [0, 1, 2] })).status, 200, 'the same order again');
  t.assert.equal((await asha.put(`/api/routines/${id}/order`, { order: [1, 0, 2] })).status, 200, 'swapping the first two');
  t.expect((await asha.get('/api/routines')).body.routines[0].exercises.map((e) => e.name), ['Bench', 'Squat', 'Row'], 'the new order');
}
