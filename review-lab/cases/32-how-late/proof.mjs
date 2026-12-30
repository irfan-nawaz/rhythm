export default async function (t) {
  await t.migrate();
  // A place where it's just past midnight now.
  let now = new Date();
  if (now.getUTCMinutes() === 0 && now.getUTCSeconds() < 5) { await t.sleep(6000); now = new Date(); }
  const h = now.getUTCHours();
  const zone = h <= 12 ? `Etc/GMT+${h}` : `Etc/GMT-${24 - h}`;
  const at = new Date(now.getTime() - 2000);
  const wait = now.getUTCMinutes() + 15; // so the deadline was before midnight
  const deadline = new Date(at.getTime() - wait * 60000);
  const { DateTime } = t.require('luxon');
  const due = DateTime.fromJSDate(deadline, { zone });
  t.expect(due.toISODate() < DateTime.fromJSDate(at, { zone }).toISODate(), true, 'the deadline was yesterday');
  const [papa] = await t.sql`insert into users (email, password_hash, name) values ('papa@example.com', 'x', 'Papa') returning id`;
  const [asha] = await t.sql`insert into users (email, password_hash, name) values ('asha@example.com', 'x', 'Asha') returning id`;
  const [g] = await t.sql`insert into groups (name, timezone) values ('Home', ${zone}) returning id`;
  const [p] = await t.sql`insert into members (group_id, user_id, name) values (${g.id}, ${papa.id}, 'Papa') returning id`;
  const [a] = await t.sql`insert into members (group_id, user_id, name) values (${g.id}, ${asha.id}, 'Asha') returning id`;
  const [task] = await t.sql`
    insert into tasks (group_id, assignee_member_id, title, schedule_type, due_time, grace_minutes, escalate_member_id, escalate_after_minutes, next_escalation_at)
    values (${g.id}, ${p.id}, 'BP tablet', 'daily', ${due.toFormat('HH:mm')}, 0, ${a.id}, ${wait}, ${at}) returning id`;
  await t.sql`insert into task_completions (task_id, occurrence_date) values (${task.id}, ${due.toISODate()})`;
  const { checkEscalations } = await t.load('scheduler/due-tasks.js');
  const { sql } = await t.load('db.js');
  const { checked, notificationIds } = await checkEscalations(sql, 10, 180);
  t.expect(checked, 1, 'the escalation is looked at');
  t.assert.equal(notificationIds.length, 0, "Asha is told Papa hasn't taken it, but he has");
}
