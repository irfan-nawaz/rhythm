export default async function (t) {
  await t.migrate();
  const [asha] = await t.sql`insert into users (email, password_hash, name) values ('asha@example.com', 'x', 'Asha') returning id`;
  await t.sql`insert into money_goals (user_id, name, target_amount, monthly_add, next_add_on) values (${asha.id}, 'Trip', 50000, 2000, current_date - 1)`;
  // Updates that take a moment, so that both schedulers are at it together.
  await t.sql`create function slow() returns trigger language plpgsql as $$ begin perform pg_sleep(0.5); return new; end $$`;
  await t.sql`create trigger slow before update on money_goals for each row execute function slow()`;
  const { addToGoals } = await t.load('scheduler/goal-adds.js');
  const { sql } = await t.load('db.js');
  const results = await Promise.all([addToGoals(sql, 10), addToGoals(sql, 10)]);
  t.expect(results.some((r) => r.checked === 1), true, 'the goal is due');
  const [goal] = await t.sql`select saved_amount::int as saved from money_goals`;
  t.assert.equal(goal.saved, 2000, 'two schedulers at the same time');
}
