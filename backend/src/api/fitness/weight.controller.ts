import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import type { Sql } from '../../db.js';
import { todayIn } from '../../domain/schedule.js';
import { deleteWeight, loadWeight } from '../../domain/weight-data.js';
import { MAX_KG, MIN_KG } from '../../domain/weight.js';
import { publishToUsers } from '../../events.js';
import { SQL } from '../../infra.module.js';
import { CurrentUser } from '../common/auth.js';
import { notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { realDate } from '../common/validation.js';
import { FitnessActionsService } from './fitness-actions.service.js';

const kg = z.number().min(MIN_KG).max(MAX_KG);
const entryBody = z.object({ kg });
const goalBody = z.object({
  targetKg: kg,
  targetDay: realDate.nullish(),
  heightCm: z.number().int().min(100).max(250).nullish(),
});

/**
 * Someone's weight: a value a day, the trend through them, and a goal. Private
 * to the person: nobody else in their groups can see it. The rules are in
 * domain/weight.ts.
 */
@Controller('api/weight')
export class WeightController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly actions: FitnessActionsService,
  ) {}

  @Get()
  overview(@CurrentUser() user: SessionUser) {
    return loadWeight(this.sql, user.id, todayIn(user.timezone));
  }

  /** PUT, because a day has one weight: sending it twice changes nothing. */
  @Put('entries/:day')
  async save(@CurrentUser() user: SessionUser, @Param('day', { schema: realDate }) day: string, @Body({ schema: entryBody }) body: z.infer<typeof entryBody>) {
    const { entry, ticked } = await this.actions.logWeight(user, { day, kg: body.kg });
    return { entry, ticked: ticked.map(({ taskId, title }) => ({ taskId, title })) };
  }

  @Delete('entries/:day')
  @HttpCode(204)
  async remove(@CurrentUser() user: SessionUser, @Param('day', { schema: realDate }) day: string) {
    if (!(await deleteWeight(this.sql, user.id, day))) throw notFound('Weight');
    publishToUsers([user.id], { type: 'fitness.changed' });
  }

  @Put('goal')
  async setGoal(@CurrentUser() user: SessionUser, @Body({ schema: goalBody }) body: z.infer<typeof goalBody>) {
    return { goal: await this.actions.setWeightGoal(user, body) };
  }

  @Delete('goal')
  @HttpCode(204)
  clearGoal(@CurrentUser() user: SessionUser) {
    return this.actions.removeWeightGoal(user);
  }
}
