import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { InfraModule } from '../infra.module.js';
import { AuthController, AuthService } from './auth/auth.controller.js';
import { AccessService } from './common/access.service.js';
import { SessionGuard } from './common/auth.js';
import { DashboardController } from './dashboard/dashboard.controller.js';
import { FitnessController } from './fitness/fitness.controller.js';
import { GroupsController } from './groups/groups.controller.js';
import { DrainState, HealthController } from './health/health.controller.js';
import { GroupInvitesController, InvitesController } from './invites/invites.controller.js';
import { KitchenController } from './kitchen/kitchen.controller.js';
import { MeController } from './me/me.controller.js';
import { MoneyController } from './money/money.controller.js';
import { NotificationsController } from './notifications/notifications.controller.js';
import { ReminderActionsController } from './notifications/reminder-actions.controller.js';
import { NutritionController } from './nutrition/nutrition.controller.js';
import { CalendarController } from './tasks/calendar.controller.js';
import { TaskActionsService } from './tasks/task-actions.service.js';
import { TasksController } from './tasks/tasks.controller.js';
import { TasksService } from './tasks/tasks.service.js';
import { LiveController, LiveService } from './live/live.js';
import { WebhooksController } from './webhooks/webhooks.controller.js';

@Module({
  imports: [InfraModule],
  controllers: [
    HealthController,
    AuthController,
    MeController,
    GroupsController,
    GroupInvitesController,
    InvitesController,
    TasksController,
    CalendarController,
    DashboardController,
    FitnessController,
    NutritionController,
    KitchenController,
    MoneyController,
    NotificationsController,
    ReminderActionsController,
    WebhooksController,
    LiveController,
  ],
  providers: [
    // Every route needs a signed-in user unless marked @Public().
    { provide: APP_GUARD, useClass: SessionGuard },
    DrainState,
    AccessService,
    AuthService,
    TasksService,
    TaskActionsService,
    LiveService,
  ],
})
export class AppModule {}
