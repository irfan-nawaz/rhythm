export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api);
  const { todayIn, addDays } = await t.load('domain/schedule.js');
  const from = todayIn(asha.timezone), to = addDays(from, 3), plan = `/api/groups/${asha.groupId}/meal-plan`;
  await asha.post(plan, { day: from, meal: 'dinner', note: 'Leftovers' });
  t.expect((await asha.post(`${plan}/copy-day`, { from, to })).body, { copied: 1 }, 'the first copy');
  t.assert.deepEqual((await asha.post(`${plan}/copy-day`, { from, to })).body, { copied: 0 }, 'the second copy');
}
