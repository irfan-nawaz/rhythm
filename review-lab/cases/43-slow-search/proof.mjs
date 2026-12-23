export default async function (t) {
  await t.migrate();
  const { NutritionController } = await t.load('api/nutrition/nutrition.controller.js');
  const { sql } = await t.load('db.js');
  const noCache = { cached: (_key, _ttl, load) => load() };
  const foods = new NutritionController(sql, noCache, {});
  t.expect(await foods.search({ id: '00000000-0000-4000-8000-000000000000' }, { q: 'a', limit: 5 }), { foods: [] }, 'the search works');
  // Every connection of the pool, by keeping them all busy for a moment.
  const all = await Promise.all(Array.from({ length: 10 }, () => sql`select current_setting('statement_timeout') as timeout, pg_sleep(0.2)`));
  t.assert.deepEqual([...new Set(all.map(([row]) => row.timeout))], ['0'], 'a connection went back to the pool with the limit still on');
}
