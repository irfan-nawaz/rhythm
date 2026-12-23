import { Controller, Get, Inject } from '@nestjs/common';
import { countWaiting } from '../../assistant/drafts.js';
import type { Sql } from '../../db.js';
import { attentionItems } from '../../domain/dashboard.js';
import { fitnessSection, foodSection, grocerySection, moneySection } from '../../domain/dashboard-data.js';
import { todayIn } from '../../domain/schedule.js';
import { SQL } from '../../infra.module.js';
import { logger } from '../../logger.js';
import { dashboardSectionDuration } from '../../metrics.js';
import { CurrentUser } from '../common/auth.js';
import type { SessionUser } from '../common/session.js';
import { TasksService } from '../tasks/tasks.service.js';

/**
 * A section that takes longer than this is left out rather than holding up
 * the page; Home says that part couldn't load and the rest shows as usual.
 */
const SECTION_TIMEOUT_MS = 2000;
const TIMED_OUT = Symbol('timed out');

/**
 * One section of Home, timed and isolated: an error or a timeout gives null
 * and adds the section's name to `unavailable`, so a slow money forecast
 * can't take the task list down with it.
 */
async function section<T>(name: string, load: () => Promise<T>, unavailable: string[]): Promise<T | null> {
  const stop = dashboardSectionDuration.startTimer({ section: name });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), SECTION_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([load(), timeout]);
    if (result === TIMED_OUT) {
      stop({ outcome: 'timeout' });
      unavailable.push(name);
      logger.warn({ section: name, timeoutMs: SECTION_TIMEOUT_MS }, 'dashboard section timed out');
      return null;
    }
    stop({ outcome: 'ok' });
    return result;
  } catch (err) {
    stop({ outcome: 'error' });
    unavailable.push(name);
    logger.error({ err, section: name }, 'dashboard section failed');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

@Controller('api')
export class DashboardController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly tasks: TasksService,
  ) {}

  /**
   * Home: what needs the person now, ranked, and a glance at each part of
   * the app they use. One request, with the sections built side by side.
   */
  @Get('dashboard')
  async dashboard(@CurrentUser() user: SessionUser) {
    const today = todayIn(user.timezone);
    const unavailable: string[] = [];
    const [tasks, money, food, groceries, fitness, waiting] = await Promise.all([
      section('tasks', () => this.tasks.today(user, today), unavailable),
      section('money', () => moneySection(this.sql, user, today), unavailable),
      section('food', () => foodSection(this.sql, user, today), unavailable),
      section('groceries', () => grocerySection(this.sql, user, today), unavailable),
      section('fitness', () => fitnessSection(this.sql, user, today), unavailable),
      // Not worth a "couldn't load" on Home: the cards are on Ask Rhythm anyway.
      section('assistant', () => countWaiting(this.sql, user.id), []),
    ]);

    const next = (tasks?.items ?? [])
      .filter((i) => i.status === 'pending' && i.dueDate === today)
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))[0];

    return {
      today,
      attention: attentionItems({
        today,
        now: new Date().toISOString(),
        tasks: tasks?.items ?? [],
        weekly: tasks?.weekly ?? [],
        bills: money?.bills ?? [],
        shortfall: money?.shortfall ?? null,
        budgets: money?.overBudget ?? [],
        staleDays: money?.staleDays ?? null,
      }),
      tasks: tasks && {
        done: tasks.summary.done,
        total: tasks.summary.total,
        next: next ? { id: next.id, title: next.title, emoji: next.emoji, dueAt: next.dueAt, assigneeName: next.assigneeName } : null,
        weekly: tasks.weekly.map((w) => ({ id: w.id, title: w.title, emoji: w.emoji, count: w.countThisWeek, target: w.target, status: w.status })),
      },
      money: money?.summary ?? null,
      food,
      groceries,
      fitness,
      /**
       * Changes the assistant or an AI app prepared that wait for a yes. Not one
       * of the attention items: a browser that still has the previous version of
       * the web app open doesn't know that kind, and would fail on it.
       */
      waitingForYou: waiting ?? 0,
      /** Sections that failed or took too long this time. */
      unavailable,
    };
  }
}
