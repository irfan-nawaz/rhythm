import { Controller, GoneException, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import type { Sql } from '../../db.js';
import { occurrenceDate } from '../../domain/reminders.js';
import { SQL } from '../../infra.module.js';
import { ACTION_LINK_TTL_HOURS } from '../../ntfy.js';
import { hashToken } from '../../tokens.js';
import { Public } from '../common/auth.js';
import { notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { TaskActionsService } from '../tasks/task-actions.service.js';

const tokenParam = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/);
const actionParam = z.enum(['done', 'snooze']);

interface Reminder {
  taskId: string | null;
  occurrenceKey: string;
  expired: boolean;
  userId: string;
  email: string;
  name: string;
  timezone: string;
}

@Controller('api')
export class ReminderActionsController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly actions: TaskActionsService,
  ) {}

  /**
   * The Done and Snooze buttons on a reminder in the ntfy app. The app calls
   * this straight from the notification, with no session: the random token in
   * the URL stands for that one reminder and the person it went to, for a day.
   * It does exactly what the same buttons do on a push notification.
   */
  @Public()
  @Post('reminder-actions/:token/:action')
  @HttpCode(200)
  async act(@Param('token', { schema: tokenParam }) token: string, @Param('action', { schema: actionParam }) action: z.infer<typeof actionParam>) {
    const [reminder] = await this.sql<Reminder[]>`
      select n.task_id, n.occurrence_key,
             n.created_at < now() - make_interval(hours => ${ACTION_LINK_TTL_HOURS}) as expired,
             u.id as user_id, u.email, u.name, u.timezone
      from notifications n join users u on u.id = n.user_id
      where n.action_token = ${hashToken(token)}`;
    if (!reminder?.taskId) throw notFound('Reminder');
    if (reminder.expired) throw new GoneException({ code: 'expired', message: 'This reminder is over a day old. Open Rhythm to tick it off.' });

    // Act as the person the reminder went to; the task checks still apply
    // (they must still be in its group, the day must be one it was due on).
    const user: SessionUser = { id: reminder.userId, email: reminder.email, name: reminder.name, timezone: reminder.timezone };
    const date = occurrenceDate(reminder.occurrenceKey) ?? undefined;
    if (action === 'done') await this.actions.complete(user, reminder.taskId, date);
    else await this.actions.snooze(user, reminder.taskId, 15, date);
    return { ok: true, action };
  }
}
