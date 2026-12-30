import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { addQuestion, addReply, CHAT_DAYS, currentChat, DailyLimitReached } from '../../assistant/chats.js';
import { draftsFromApps, DraftsService, type Draft } from '../../assistant/drafts.js';
import { quickReply } from '../../assistant/quick-reply.js';
import { reportAnswer, traceOf } from '../../assistant/traces.js';
import { config } from '../../config.js';
import { isUniqueViolation, type Sql } from '../../db.js';
import { publishToUsers } from '../../events.js';
import { QueueService, SQL } from '../../infra.module.js';
import { logger } from '../../logger.js';
import { assistantReports } from '../../metrics.js';
import { CurrentUser } from '../common/auth.js';
import { conflict, notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { uuid } from '../common/validation.js';

const messageBody = z.object({
  text: z.string().trim().min(1).max(2000),
  /** The chat it continues. Without one it starts a new chat, which takes the place of the last. */
  chatId: z.uuid().nullish(),
});

const reportBody = z.object({ comment: z.string().trim().max(1000).nullish() });

/** Questions keep a model busy for a while, so fewer of them than ordinary requests. */
const questionLimit = {
  rateLimit: { max: 15, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `assistant:${req.user?.id ?? req.ip}` },
};

/**
 * Ask Rhythm. This process only takes the question and hands out the answer;
 * the thinking happens in the worker (assistant/answer.service.ts), and a live
 * event tells the screen when there's something new. Changes the assistant
 * prepared are made here, and only here, when the person approves them.
 */
@Controller('api/assistant')
export class AssistantController {
  constructor(
    @Inject(SQL) private readonly sql: Sql,
    private readonly queue: QueueService,
    private readonly drafts: DraftsService,
  ) {}

  private changed(userId: string) {
    publishToUsers([userId], { type: 'assistant.changed' });
  }

  @Get()
  async chat(@CurrentUser() user: SessionUser) {
    const [chat, fromApps] = await Promise.all([currentChat(this.sql, user.id), draftsFromApps(this.sql, user.id)]);
    return {
      available: config.assistant !== null,
      model: config.assistant?.model ?? null,
      /** When questions leave your own machines, for the note under the chat: never, always, or when_down. */
      sentOut: config.assistant?.sentOut ?? 'never',
      chat,
      fromApps,
      keptDays: CHAT_DAYS,
    };
  }

  @Post('messages')
  @HttpCode(202)
  @RouteConfig(questionLimit)
  async ask(@CurrentUser() user: SessionUser, @Body({ schema: messageBody }) { text, chatId }: z.infer<typeof messageBody>) {
    if (!config.assistant) throw conflict('Ask Rhythm is not set up on this server', 'assistant_unavailable');

    // "Yes" typed under a single card is the person's own yes, as good as a tap.
    const chat = chatId ? await currentChat(this.sql, user.id) : null;
    if (chat && chat.id === chatId) {
      const waiting = (chat.messages.at(-1)?.drafts ?? []).filter((d) => d.status === 'waiting');
      const reply = await quickReply(text, waiting, (id) => this.drafts.approve(user, id), (id) => this.drafts.decline(user, id));
      if (reply) {
        await addReply(this.sql, user.id, chat.id, text, reply);
        this.changed(user.id);
        return { chatId: chat.id };
      }
    }

    let saved: { chatId: string; answerId: string };
    try {
      saved = await addQuestion(this.sql, user.id, chatId ?? null, text, config.ASSISTANT_DAILY_LIMIT);
    } catch (err) {
      if (err instanceof DailyLimitReached) throw conflict(`That's ${config.ASSISTANT_DAILY_LIMIT} questions in a day. Try again tomorrow`, 'assistant_limit');
      if (isUniqueViolation(err)) throw conflict('Still working on your last question', 'assistant_busy');
      throw err;
    }
    // After the commit. If the queue is down, the scheduler's sweep adds it later.
    await this.queue.enqueueAnswer(saved.answerId).catch((err: unknown) => logger.error({ err, messageId: saved.answerId }, 'could not enqueue question'));
    this.changed(user.id);
    return { chatId: saved.chatId };
  }

  /** Stop the answer in progress. The worker notices before its next step. */
  @Post('stop')
  @HttpCode(204)
  async stop(@CurrentUser() user: SessionUser) {
    await this.sql`
      update assistant_messages set status = 'stopped', finished_at = now()
      where user_id = ${user.id} and status in ('queued', 'working')`;
    this.changed(user.id);
  }

  @Delete('chats/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const [deleted] = await this.sql`delete from assistant_chats where id = ${id} and user_id = ${user.id} returning id`;
    if (!deleted) throw notFound('Chat');
    this.changed(user.id);
  }

  /** How one of their own answers came about, call by call. For assistant-lab/. */
  @Get('answers/:id/trace')
  async trace(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    const trace = await traceOf(this.sql, user.id, id);
    if (!trace) throw notFound('Answer');
    return trace;
  }

  /** "Wrong answer?": shares this one answer, and how it came about, with whoever runs the server. */
  @Post('answers/:id/report')
  @HttpCode(204)
  async report(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: reportBody }) { comment }: z.infer<typeof reportBody>) {
    if (!(await reportAnswer(this.sql, user.id, id, comment || null))) throw notFound('Answer');
    assistantReports.inc();
    logger.info({ userId: user.id, messageId: id }, 'an answer was reported as wrong');
    this.changed(user.id);
  }

  /** The one place a prepared change is made (see assistant/drafts.ts). */
  @Post('drafts/:id/approve')
  @HttpCode(200)
  async approve(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string): Promise<{ draft: Draft }> {
    const draft = await this.drafts.approve(user, id);
    this.changed(user.id);
    return { draft };
  }

  @Post('drafts/:id/decline')
  @HttpCode(200)
  async decline(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string): Promise<{ draft: Draft }> {
    const draft = await this.drafts.decline(user, id);
    this.changed(user.id);
    return { draft };
  }
}
