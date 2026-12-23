import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Sql } from '../../db.js';
import { addDays, todayIn } from '../../domain/schedule.js';
import { removeBillPayment } from '../../domain/money-data.js';
import { billFields, createTask, normalizeTask, recomputeTaskTimes, taskFields } from '../../domain/tasks.js';
import { SQL } from '../../infra.module.js';
import { AccessService } from '../common/access.service.js';
import { CurrentUser } from '../common/auth.js';
import { badRequest } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { isoDate, uuid } from '../common/validation.js';
import { LiveService } from '../live/live.js';
import { TaskActionsService } from './task-actions.service.js';
import { TasksService } from './tasks.service.js';

const createBody = taskFields.extend({ groupId: z.uuid() });
const patchBody = taskFields.partial();
const listQuery = z.object({ groupId: z.uuid().optional() });
const dateQuery = z.object({ date: isoDate.optional() });
// The body is optional: POST with no body means "today".
const dateBody = z.object({ date: isoDate.optional() }).default({});
const historyQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
// date: the day the reminder was about (it can be yesterday's, late at night).
const snoozeBody = z.object({ minutes: z.number().int().min(5).max(240).default(15), date: isoDate.optional() }).default({ minutes: 15 });

@Controller('api')
export class TasksController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly access: AccessService,
    private readonly tasks: TasksService,
    private readonly live: LiveService,
    private readonly actions: TaskActionsService,
  ) {}

  /** Everyone in the group sees the change straight away (see live/live.ts). */
  private changed(groupId: string, taskId: string) {
    void this.live.publishToGroup(groupId, { type: 'task.changed', taskId });
  }

  private async assertAssigneeInGroup(assigneeMemberId: string | null | undefined, groupId: string) {
    if (!assigneeMemberId) return;
    const [member] = await this.sql`select 1 from members where id = ${assigneeMemberId} and group_id = ${groupId}`;
    if (!member) throw badRequest('The assignee must be a member of the same group');
  }

  /** Escalations go out as notifications, so the person needs an account. */
  private async assertEscalationTarget(memberId: string | null | undefined, groupId: string) {
    if (!memberId) return;
    const [member] = await this.sql<{ userId: string | null }[]>`
      select user_id from members where id = ${memberId} and group_id = ${groupId}`;
    if (!member) throw badRequest('The person to tell must be in the same group');
    if (!member.userId) throw badRequest('The person to tell needs their own account to get notifications');
  }

  @Get('tasks')
  async list(@CurrentUser() user: SessionUser, @Query({ schema: listQuery }) query: z.infer<typeof listQuery>) {
    const tasks = await this.sql`
      select t.id, t.group_id, t.title, t.emoji, t.notes, t.schedule_type, t.days_of_week, t.due_time,
             t.times_per_week, t.start_date, t.interval_days, t.day_of_month, t.month_of_year,
             t.grace_minutes, t.notify, t.remind_at_due, t.escalate_member_id, t.escalate_after_minutes,
             t.auto_complete, t.amount, t.money_category, t.active, t.assignee_member_id, t.next_check_at,
             g.name as group_name, g.kind as group_kind, m.name as assignee_name, e.name as escalate_name
      from tasks t
      join groups g on g.id = t.group_id
      join members me on me.group_id = t.group_id and me.user_id = ${user.id}
      left join members m on m.id = t.assignee_member_id
      left join members e on e.id = t.escalate_member_id
      ${query.groupId ? this.sql`where t.group_id = ${query.groupId}` : this.sql``}
      order by (g.kind = 'personal') desc, g.name, t.due_time, t.title`;
    return { tasks };
  }

  @Post('tasks')
  async create(@CurrentUser() user: SessionUser, @Body({ schema: createBody }) body: z.infer<typeof createBody>) {
    const group = await this.access.requireMember(user.id, body.groupId);
    await this.assertAssigneeInGroup(body.assigneeMemberId, body.groupId);
    await this.assertEscalationTarget(body.escalateMemberId, body.groupId);
    const task = await createTask(this.sql, body.groupId, group.timezone, user.id, normalizeTask(body, todayIn(group.timezone)));
    this.changed(body.groupId, task.id);
    return { task };
  }

  @Patch('tasks/:id')
  async update(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: patchBody }) changes: z.infer<typeof patchBody>) {
    const visible = await this.access.requireTask(user.id, id);
    const [current] = await this.sql`select * from tasks where id = ${id}`;
    const merged = normalizeTask(taskFields.parse({ ...current, ...changes }), todayIn(visible.timezone));
    const bill = billFields(merged);
    await this.assertAssigneeInGroup(merged.assigneeMemberId, visible.groupId);
    await this.assertEscalationTarget(merged.escalateMemberId, visible.groupId);
    await this.sql`
      update tasks set
        title = ${merged.title}, emoji = ${merged.emoji ?? null}, notes = ${merged.notes ?? null},
        assignee_member_id = ${merged.assigneeMemberId ?? null}, schedule_type = ${merged.scheduleType},
        days_of_week = ${merged.daysOfWeek}::smallint[], due_time = ${merged.dueTime},
        times_per_week = ${merged.timesPerWeek}, start_date = ${merged.startDate ?? null},
        interval_days = ${merged.intervalDays ?? null}, day_of_month = ${merged.dayOfMonth ?? null},
        month_of_year = ${merged.monthOfYear ?? null}, grace_minutes = ${merged.graceMinutes},
        notify = ${merged.notify}, remind_at_due = ${merged.remindAtDue},
        escalate_member_id = ${merged.escalateMemberId ?? null}, escalate_after_minutes = ${merged.escalateAfterMinutes},
        auto_complete = ${merged.autoComplete ?? null}, amount = ${bill.amount}, money_category = ${bill.moneyCategory},
        active = ${merged.active}, updated_at = now()
      where id = ${id}`;
    // Next check, heads-up and escalation, from the new schedule (and, for
    // after_done, from the last time it was done).
    await recomputeTaskTimes(this.sql, id);
    const [task] = await this.sql`select * from tasks where id = ${id}`;
    this.changed(visible.groupId, id);
    return { task };
  }

  @Delete('tasks/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const task = await this.access.requireTask(user.id, id);
    await this.sql`delete from tasks where id = ${id}`;
    this.changed(task.groupId, id);
  }

  @Get('today')
  async today(@CurrentUser() user: SessionUser, @Query({ schema: dateQuery }) query: z.infer<typeof dateQuery>) {
    return this.tasks.today(user, query.date ?? todayIn(user.timezone));
  }

  @Post('tasks/:id/complete')
  complete(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: dateBody }) body: z.infer<typeof dateBody>) {
    return this.actions.complete(user, id, body.date);
  }

  /** "Remind me again in 15 minutes", from a notification's Snooze button (see TaskActionsService). */
  @Post('tasks/:id/snooze')
  @HttpCode(202)
  snooze(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: snoozeBody }) body: z.infer<typeof snoozeBody>) {
    return this.actions.snooze(user, id, body.minutes, body.date);
  }

  @Delete('tasks/:id/complete')
  @HttpCode(204)
  async uncomplete(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Query({ schema: dateQuery }) query: z.infer<typeof dateQuery>) {
    const task = await this.access.requireTask(user.id, id);
    const date = query.date ?? todayIn(task.timezone);
    await this.sql`delete from task_completions where task_id = ${id} and occurrence_date = ${date}`;
    // Not paid after all: the spending it recorded goes too.
    if (task.amount) await removeBillPayment(this.sql, id, date);
    if (task.scheduleType === 'after_done') await recomputeTaskTimes(this.sql, id);
    this.changed(task.groupId, id);
  }

  @Get('tasks/:id/history')
  async history(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Query({ schema: historyQuery }) query: z.infer<typeof historyQuery>) {
    const task = await this.access.requireTask(user.id, id);
    const completions = await this.sql`
      select occurrence_date, completed_at from task_completions
      where task_id = ${id} and occurrence_date >= ${addDays(todayIn(task.timezone), -query.days)}
      order by occurrence_date desc`;
    return { completions };
  }
}
