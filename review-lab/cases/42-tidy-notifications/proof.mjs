export default async function (t) {
  await t.migrate();
  const [asha] = await t.sql`insert into users (email, password_hash, name) values ('asha@example.com', 'x', 'Asha') returning id`;
  await t.sql`insert into money_settings (user_id, next_check_at) values (${asha.id}, now() - interval '1 minute')`;
  const [account] = await t.sql`insert into money_accounts (user_id, name, kind, asset_class) values (${asha.id}, 'Savings', 'bank', 'cash') returning id`;
  await t.sql`insert into money_balances (account_id, recorded_on, balance) values (${account.id}, current_date - 40, 100)`;
  const { checkMoney } = await t.load('scheduler/money-check.js');
  const { deleteOldNotifications } = await t.load('scheduler/due-tasks.js');
  const { sql } = await t.load('db.js');
  t.expect((await checkMoney(sql, 10)).notificationIds.length, 1, 'the first warning');
  // Eight days later, in the same month.
  await t.sql`update notifications set status = 'sent', created_at = now() - interval '8 days'`;
  await deleteOldNotifications(sql);
  await t.sql`update money_settings set next_check_at = now() - interval '1 minute'`;
  t.assert.equal((await checkMoney(sql, 10)).notificationIds.length, 0, 'the same warning again in the same month');
}
