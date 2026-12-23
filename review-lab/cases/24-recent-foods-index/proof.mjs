export default async function (t) {
  await t.migrate({ from: t.old });
  await t.migrate();
  await t.sql`set enable_seqscan = off`;
  const [asha] = await t.sql`insert into users (email, password_hash, name) values ('asha@example.com', 'x', 'Asha') returning id`;
  const [food] = await t.sql`insert into foods (name, kcal, protein_g, carbs_g, fat_g) values ('Idli', 1, 1, 1, 1) returning id`;
  await t.sql`insert into food_entries (user_id, food_id, food_name, eaten_on, meal, quantity_g, kcal, protein_g, carbs_g, fat_g)
    select ${asha.id}, ${food.id}, 'Idli', current_date, 'lunch', 1, 1, 1, 1, 1 from generate_series(1, 2000)`;
  await t.sql`analyze food_entries`;
  const plan = await t.sql.unsafe(`explain select distinct on (food_id) food_id, quantity_g, created_at from food_entries
    where user_id = '${asha.id}' and food_id is not null order by food_id, created_at desc`);
  t.assert.match(JSON.stringify(plan), /food_entries_recent_idx/);
}
