import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { DraftsService } from '../assistant/drafts.js';
import { InfraModule } from '../infra.module.js';
import { AssistantController } from './assistant/assistant.controller.js';
import { AuthController, AuthService } from './auth/auth.controller.js';
import { AccessService } from './common/access.service.js';
import { SessionGuard } from './common/auth.js';
import { ConnectedAppsController, OAuthController, WellKnownController } from './connect/connect.controller.js';
import { ConnectedAppsService } from './connect/connected-apps.service.js';
import { McpController } from './connect/mcp.controller.js';
import { DashboardController } from './dashboard/dashboard.controller.js';
import { FitnessActionsService } from './fitness/fitness-actions.service.js';
import { FitnessController } from './fitness/fitness.controller.js';
import { WeightController } from './fitness/weight.controller.js';
import { GroupsController } from './groups/groups.controller.js';
import { DrainState, HealthController } from './health/health.controller.js';
import { GroupInvitesController, InvitesController } from './invites/invites.controller.js';
import { KitchenController } from './kitchen/kitchen.controller.js';
import { MeController } from './me/me.controller.js';
import { ProfileService } from './me/profile.service.js';
import { MoneyController } from './money/money.controller.js';
import { NotificationsController } from './notifications/notifications.controller.js';
import { ReminderActionsController } from './notifications/reminder-actions.controller.js';
import { TestNotificationService } from './notifications/test-notification.service.js';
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
    WeightController,
    NutritionController,
    KitchenController,
    MoneyController,
    AssistantController,
    WellKnownController,
    OAuthController,
    ConnectedAppsController,
    McpController,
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
    FitnessActionsService,
    ProfileService,
    TestNotificationService,
    DraftsService,
    ConnectedAppsService,
    LiveService,
  ],
})
export class AppModule {}
