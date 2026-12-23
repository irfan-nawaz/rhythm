import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import type { Sql } from '../../db.js';
import { QueueService, SQL } from '../../infra.module.js';
import { logger } from '../../logger.js';
import { notificationsCreated } from '../../metrics.js';
import type { SessionUser } from '../common/session.js';

/** Sends a notification right away, through the same queue and worker as reminders. Used by Settings and the assistant. */
@Injectable()
export class TestNotificationService {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly queue: QueueService,
  ) {}

  async send(user: SessionUser) {
    const [notification] = await this.sql`
      insert into notifications (user_id, kind, occurrence_key, title, body, url)
      values (${user.id}, 'test', ${randomUUID()}, '🔔 Test notification', 'Notifications from Rhythm are working.', '/settings')
      returning id, kind, title, body, status, created_at`;
    notificationsCreated.inc({ kind: 'test' });
    try {
      await this.queue.enqueueNotification(notification.id);
    } catch (err) {
      logger.error({ err }, 'could not enqueue test notification');
      // The row stays 'queued'; the scheduler's sweep enqueues it once the queue is back.
      throw new HttpException({ code: 'queue_unavailable', message: 'Saved, but the notification queue is unavailable right now' }, 503);
    }
    return notification;
  }
}
