import { Inject, Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import type { Sql } from '../../db.js';
import { checkBudget, recordBillPayment, removeBillPayment } from '../../domain/money-data.js';
import { addDays, carriesOver, hasDeadlineOn, isAvailableOn, todayIn } from '../../domain/schedule.js';
import {
  billFields,
  createTask,
  normalizeTask,
  recomputeTaskTimes,
  taskFields,
  type TaskChanges,
  type TaskFields,
} from '../../domain/tasks.js';
import { QueueService, SQL } from '../../infra.module.js';
import { logger } from '../../logger.js';
import { notificationsCreated } from '../../metrics.js';
import { AccessService } from '../common/access.service.js';
import { badRequest } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { LiveService } from '../live/live.js';

/** Same as the money forecast's horizon (domain/money-data.ts). */
const BILL_PAY_AHEAD_DAYS = 35;
const MAX_BACKFILL_DAYS = 7;

/**
 * Everything that changes a task: adding, editing, deleting, ticking off and
 * snoozing its reminder. Shared by the app (a signed-in request), the Done and
 * Snooze buttons in the ntfy app, which act for the person the reminder went to
 * (notifications/reminder-actions.controller.ts), and changes the assistant
 * prepared, once the person has approved them (assistant/drafts.ts).
 */
@Injectable()
export class TaskActionsService {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly access: AccessService,
    private readonly live: LiveService,
    private readonly queue: QueueService,
  ) {}

  /** Everyone in the group sees the change straight away (see live/live.ts). */
  private changed(groupId: string, taskId: string) {
    void this.live.publishToGroup(groupId, { type: 'task.changed', taskId });
  }

  private async checkPeople(t: Pick<TaskFields, 'assigneeMemberId' | 'escalateMemberId'>, groupId: string) {
    if (t.assigneeMemberId) {
      const [member] = await this.sql`select 1 from members where id = ${t.assigneeMemberId} and group_id = ${groupId}`;
      if (!member) throw badRequest('The assignee must be a member of the same group');
    }
    if (t.escalateMemberId) {
      // Escalations go out as notifications, so the person needs an account.
      const [member] = await this.sql<{ userId: string | null }[]>`
        select user_id from members where id = ${t.escalateMemberId} and group_id = ${groupId}`;
      if (!member) throw badRequest('The person to tell must be in the same group');
      if (!member.userId) throw badRequest('The person to tell needs their own account to get notifications');
    }
  }

  async create(user: SessionUser, groupId: string, fields: TaskFields) {
    const group = await this.access.requireMember(user.id, groupId);
    const normalized = normalizeTask(fields, todayIn(group.timezone));
    await this.checkPeople(normalized, groupId);
    const task = await createTask(this.sql, groupId, group.timezone, user.id, normalized);
    this.changed(groupId, task.id);
    return task;
  }

  async update(user: SessionUser, id: string, changes: TaskChanges) {
    const { groupId, timezone } = await this.access.requireTask(user.id, id);
    const [current] = await this.sql`select * from tasks where id = ${id}`;
    const t = normalizeTask({ ...taskFields.parse(current), ...changes }, todayIn(timezone));
    await this.checkPeople(t, groupId);
    const bill = billFields(t);
    await this.sql`
      update tasks set
        title = ${t.title}, emoji = ${t.emoji ?? null}, notes = ${t.notes ?? null},
        assignee_member_id = ${t.assigneeMemberId ?? null}, schedule_type = ${t.scheduleType},
        days_of_week = ${t.daysOfWeek}::smallint[], due_time = ${t.dueTime},
        times_per_week = ${t.timesPerWeek}, start_date = ${t.startDate ?? null},
        interval_days = ${t.intervalDays ?? null}, day_of_month = ${t.dayOfMonth ?? null},
        month_of_year = ${t.monthOfYear ?? null}, grace_minutes = ${t.graceMinutes},
        notify = ${t.notify}, remind_at_due = ${t.remindAtDue},
        escalate_member_id = ${t.escalateMemberId ?? null}, escalate_after_minutes = ${t.escalateAfterMinutes},
        auto_complete = ${t.autoComplete ?? null}, amount = ${bill.amount}, money_category = ${bill.moneyCategory},
        active = ${t.active}, updated_at = now()
      where id = ${id}`;
    // Next check, heads-up and escalation, from the new schedule (and, for
    // after_done, from the last time it was done).
    await recomputeTaskTimes(this.sql, id);
    const [task] = await this.sql`select * from tasks where id = ${id}`;
    this.changed(groupId, id);
    return task;
  }

  async remove(user: SessionUser, id: string): Promise<void> {
    const task = await this.access.requireTask(user.id, id);
    await this.sql`delete from tasks where id = ${id}`;
    this.changed(task.groupId, id);
  }

  async uncomplete(user: SessionUser, id: string, requestedDate?: string): Promise<void> {
    const task = await this.access.requireTask(user.id, id);
    const date = requestedDate ?? todayIn(task.timezone);
    await this.sql`delete from task_completions where task_id = ${id} and occurrence_date = ${date}`;
    // Not paid after all: the spending it recorded goes too.
    if (task.amount) await removeBillPayment(this.sql, id, date);
    if (task.scheduleType === 'after_done') await recomputeTaskTimes(this.sql, id);
    this.changed(task.groupId, id);
  }

  async complete(user: SessionUser, id: string, requestedDate?: string) {
    const task = await this.access.requireTask(user.id, id);
    const today = todayIn(task.timezone);
    const date = requestedDate ?? today;
    const day = DateTime.fromISO(date, { zone: task.timezone });
    // A bill can be paid ahead of its date (the forecast looks this far ahead); anything else can't be done early.
    const latest = task.amount ? addDays(today, BILL_PAY_AHEAD_DAYS) : today;
    if (date > latest) throw badRequest(task.amount ? `A bill can be paid up to ${BILL_PAY_AHEAD_DAYS} days ahead` : "You can't tick off a day that hasn't happened yet");
    if (carriesOver(task) && task.scheduleType !== 'after_done') {
      // A bill paid three weeks late still counts for the day it was due, so
      // there's no backfill limit; the date must be one it was due on.
      if (!hasDeadlineOn(task, day)) throw badRequest('This task is not scheduled on that day');
    } else {
      if (date < addDays(today, -MAX_BACKFILL_DAYS)) throw badRequest(`You can only fill in the last ${MAX_BACKFILL_DAYS} days`);
      if (!isAvailableOn(task, day)) throw badRequest('This task is not scheduled on that day');
    }

    // Idempotent: ticking twice keeps the first completion.
    const [completion] = await this.sql`
      insert into task_completions (task_id, member_id, completed_by, occurrence_date)
      values (${id}, ${task.assigneeMemberId ?? task.myMemberId}, ${user.id}, ${date})
      on conflict (task_id, occurrence_date) do update set completed_at = task_completions.completed_at
      returning occurrence_date, completed_at`;
    // after_done counts its next date from now on.
    if (task.scheduleType === 'after_done') await recomputeTaskTimes(this.sql, id);
    // Paying a bill is spending: record it for whoever ticked it (see domain/money-data.ts).
    const expense = task.amount ? await recordBillPayment(this.sql, user.id, { ...task, amount: task.amount }, date, todayIn(user.timezone)) : null;
    if (expense && task.moneyCategory) {
      const notificationId = await checkBudget(this.sql, user.id, task.moneyCategory, todayIn(user.timezone).slice(0, 7));
      if (notificationId) await this.queue.enqueueNotification(notificationId).catch(() => undefined); // the sweep retries
    }
    this.changed(task.groupId, id);
    return { completion, expense };
  }

  /**
   * "Remind me again in 15 minutes", from a notification's Snooze button. A
   * new notification row with send_after, delivered by a delayed job. If the
   * task is done by then, the worker cancels it instead of sending it.
   */
  async snooze(user: SessionUser, id: string, minutes: number, requestedDate?: string) {
    const task = await this.access.requireTask(user.id, id);
    const date = requestedDate ?? todayIn(task.timezone);
    const sendAfter = new Date(Date.now() + minutes * 60_000);
    const [details] = await this.sql<{ emoji: string | null; assigneeName: string | null; assigneeUserId: string | null }[]>`
      select t.emoji, m.name as assignee_name, m.user_id as assignee_user_id
      from tasks t left join members m on m.id = t.assignee_member_id
      where t.id = ${id}`;
    const forSomeoneElse = details.assigneeName !== null && details.assigneeUserId !== user.id;
    const title = `${details.emoji ?? '⏰'} ${task.title}`;
    const message = forSomeoneElse ? `${details.assigneeName} still hasn't done this.` : 'Still to do. You asked to be reminded.';

    // One snooze per minute per task: a double tap doesn't remind you twice.
    const [notification] = await this.sql<{ id: string }[]>`
      insert into notifications (user_id, task_id, kind, occurrence_key, title, body, url, send_after)
      values (${user.id}, ${id}, 'task_snoozed', ${`${date}@${sendAfter.toISOString().slice(0, 16)}`},
              ${title}, ${message}, '/today', ${sendAfter})
      on conflict (user_id, task_id, kind, occurrence_key) do nothing
      returning id`;
    if (notification) {
      notificationsCreated.inc({ kind: 'task_snoozed' });
      try {
        await this.queue.enqueueNotification(notification.id, minutes * 60_000);
      } catch (err) {
        // The row is saved; the scheduler's sweep queues it once it's due.
        logger.error({ err, notificationId: notification.id }, 'could not enqueue snoozed reminder');
      }
    }
    return { remindAt: sendAfter };
  }
}
