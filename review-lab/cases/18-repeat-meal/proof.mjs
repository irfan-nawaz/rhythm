export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const asha = await t.person(api, 'Asha', { timezone: t.otherDayZone() });
  const { todayIn, addDays } = await t.load('domain/schedule.js');
  const today = todayIn(asha.timezone);
  const { body: { food } } = await asha.post('/api/foods', { name: 'Idli', kcal: 120, proteinG: 4, carbsG: 25, fatG: 1 });
  await asha.post('/api/nutrition/entries', { foodId: food.id, date: addDays(today, -1), meal: 'breakfast', quantityG: 150 });
  await asha.post('/api/nutrition/repeat', { meal: 'breakfast' });
  t.assert.equal((await asha.get(`/api/nutrition/day?date=${today}`)).body.entries.length, 1, "yesterday's breakfast isn't in today's log");
}
