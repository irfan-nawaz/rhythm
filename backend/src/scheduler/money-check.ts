import { DateTime } from 'luxon';
import type { Sql } from '../db.js';
import { formatMoney, getSettings, moneyForecast, nextMoneyCheck } from '../domain/money-data.js';
import { notificationsCreated, schedulerMoneyChecks } from '../metrics.js';
import type { CheckResult } from './due-tasks.js';

/** After this long without a typed balance, the forecast is guesswork: say so, once a month. */
const STALE_DAYS = 31;

const shortDate = (date: string) => DateTime.fromISO(date).toFormat('ccc d LLL');

/**
 * The daily money check, at 08:00 where each person lives: run their
 * forecast and warn if a bill coming up can't be covered, while there's
 * still time to move money. Same pattern as the task passes: rows locked
 * with SKIP LOCKED so replicas share the work, notifications written as an
 * outbox in the same transaction, one per bill date thanks to the dedupe
 * index. If the bill gets paid before delivery, the worker drops it.
 */
export async function checkMoney(sql: Sql, batchSize: number): Promise<CheckResult> {
  return sql.begin(async (tx) => {
    const due = await tx<{ userId: string; timezone: string }[]>`
      select s.user_id, u.timezone
      from money_settings s join users u on u.id = s.user_id
      where s.next_check_at <= now()
      order by s.next_check_at
      limit ${batchSize}
      for update of s skip locked`;

    const notificationIds: string[] = [];
    for (const person of due) {
      const settings = await getSettings(tx, person.userId);
      const { today, accounts, forecast } = await moneyForecast(tx, { id: person.userId, timezone: person.timezone }, settings);
      const money = (n: number) => formatMoney(n, settings.currency);

      const short = forecast.shortfall;
      if (short) {
        const cushion = settings.cushion > 0 ? ` That keeps ${money(settings.cushion)} aside, as you asked.` : '';
        const [row] = short.bill
          ? await tx<{ id: string }[]>`
              insert into notifications (user_id, task_id, kind, occurrence_key, title, body, url)
              values (${person.userId}, ${short.bill.taskId}, 'money_short', ${short.bill.dueDate},
                      ${`💸 Money may run short for ${short.bill.title}`},
                      ${`You'd be ${money(short.amount)} short on ${shortDate(short.date)}, when ${short.bill.title} (${money(short.bill.amount)}) is due.${cushion} Move money in, or log what's already paid.`},
                      '/money')
              on conflict do nothing
              returning id`
          : await tx<{ id: string }[]>`
              insert into notifications (user_id, kind, occurrence_key, title, body, url)
              values (${person.userId}, 'money_short', ${`short:${short.date}`}, '💸 Money may run short',
                      ${`At your usual spending you'd be ${money(short.amount)} short by ${shortDate(short.date)}.${cushion}`}, '/money')
              on conflict do nothing
              returning id`;
        if (row) {
          notificationIds.push(row.id);
          notificationsCreated.inc({ kind: 'money_short' });
        }
      }

      // Balances nobody has updated in a month make the forecast guesswork.
      const latest = accounts.map((a) => a.recordedOn).filter((d): d is string => d !== null).sort().at(-1);
      if (latest && (Date.parse(today) - Date.parse(latest)) / 86_400_000 > STALE_DAYS) {
        const [row] = await tx<{ id: string }[]>`
          insert into notifications (user_id, kind, occurrence_key, title, body, url)
          values (${person.userId}, 'balances_stale', ${`stale:${today.slice(0, 7)}`}, '🏦 Time to update your balances',
                  'Your account values are over a month old. The money forecast is only as good as they are.', '/money/accounts')
          on conflict do nothing
          returning id`;
        if (row) {
          notificationIds.push(row.id);
          notificationsCreated.inc({ kind: 'balances_stale' });
        }
      }

      await tx`update money_settings set next_check_at = ${nextMoneyCheck(person.timezone, new Date(), person.userId)} where user_id = ${person.userId}`;
      schedulerMoneyChecks.inc({ outcome: short ? 'short' : 'ok' });
    }
    return { checked: due.length, notificationIds };
  });
}
