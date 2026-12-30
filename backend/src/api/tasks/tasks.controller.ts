import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Sql } from '../../db.js';
import { addDays, todayIn } from '../../domain/schedule.js';
import { taskChanges, taskFields, type TaskChanges } from '../../domain/tasks.js';
import { SQL } from '../../infra.module.js';
import { AccessService } from '../common/access.service.js';
import { CurrentUser } from '../common/auth.js';
import type { SessionUser } from '../common/session.js';
import { isoDate, uuid } from '../common/validation.js';
import { TaskActionsService } from './task-actions.service.js';
import { TasksService } from './tasks.service.js';

const createBody = taskFields.extend({ groupId: z.uuid() });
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
    private readonly actions: TaskActionsService,
  ) {}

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
  async create(@CurrentUser() user: SessionUser, @Body({ schema: createBody }) { groupId, ...fields }: z.infer<typeof createBody>) {
    return { task: await this.actions.create(user, groupId, fields) };
  }

  @Patch('tasks/:id')
  async update(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: taskChanges }) changes: TaskChanges) {
    return { task: await this.actions.update(user, id, changes) };
  }

  @Delete('tasks/:id')
  @HttpCode(204)
  remove(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    return this.actions.remove(user, id);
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
  uncomplete(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Query({ schema: dateQuery }) query: z.infer<typeof dateQuery>) {
    return this.actions.uncomplete(user, id, query.date);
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
