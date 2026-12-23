import { Injectable, type BeforeApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import { AnswerService, ShuttingDown } from '../assistant/answer.service.js';
import { instructionsVersion } from '../assistant/orchestrator.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { jobDuration, queueJobs } from '../metrics.js';
import { ASSISTANT_QUEUE, limitAnswers, NOTIFICATIONS_QUEUE, notificationsQueue, workerConnection, type AnswerJob, type DeliverJob } from '../queue.js';
import { DeliveryService } from './delivery.service.js';

/**
 * Pulls jobs from the notifications queue, up to WORKER_CONCURRENCY at once
 * per process. Scale out by running more worker replicas; the queue depth
 * metric (queue_jobs{state="waiting"}) tells you when you need them.
 *
 * Questions to Ask Rhythm have a queue and a limit of their own
 * (ASSISTANT_CONCURRENCY): they take seconds to minutes, mostly waiting for the
 * model, and reminders shouldn't stand in line behind them.
 */
@Injectable()
export class WorkerService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private worker?: Worker<DeliverJob>;
  private assistant?: Worker<AnswerJob>;
  private readonly shutdown = new AbortController();
  private depthTimer?: NodeJS.Timeout;

  constructor(
    private readonly delivery: DeliveryService,
    private readonly answers: AnswerService,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker<DeliverJob>(
      NOTIFICATIONS_QUEUE,
      async (job: Job<DeliverJob>) => {
        const endTimer = jobDuration.startTimer();
        try {
          const result = await this.delivery.deliver(job.data.notificationId);
          endTimer({ result });
          return result;
        } catch (err) {
          endTimer({ result: 'error' });
          throw err;
        }
      },
      { connection: workerConnection, concurrency: config.WORKER_CONCURRENCY },
    );

    this.worker.on('completed', (job, result) => {
      logger.info({ jobId: job.id, result }, 'notification processed');
    });
    this.worker.on('failed', (job, err) => {
      if (!job) return;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1);
      logger.warn({ jobId: job.id, attempt: job.attemptsMade, final, err: err.message }, 'notification job failed');
      if (final) void this.delivery.markFailed(job.data.notificationId, err.message);
    });
    this.worker.on('error', (err) => logger.error({ err }, 'worker error'));
    if (config.assistant) this.startAssistant();

    this.depthTimer = setInterval(() => void this.reportQueueDepth(), 15_000);
    void this.reportQueueDepth();
    logger.info({ concurrency: config.WORKER_CONCURRENCY }, 'worker started');
  }

  private startAssistant(): void {
    limitAnswers(config.ASSISTANT_CONCURRENCY).catch((err: unknown) => logger.warn({ err }, 'could not limit how many answers run at once'));
    this.assistant = new Worker<AnswerJob>(ASSISTANT_QUEUE, (job: Job<AnswerJob>) => this.answers.answer(job.data.messageId, this.shutdown.signal), {
      connection: workerConnection,
      concurrency: config.ASSISTANT_CONCURRENCY,
    });
    this.assistant.on('completed', (job, result) => {
      logger.info({ jobId: job.id, result }, 'question answered');
    });
    this.assistant.on('failed', (job, err) => {
      if (!job || err instanceof ShuttingDown) return;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1);
      logger.error({ jobId: job.id, attempt: job.attemptsMade, final, err }, 'question failed');
      if (final) void this.answers.fail(job.data.messageId, 'broken').catch(() => {});
    });
    this.assistant.on('error', (err) => logger.error({ err }, 'assistant worker error'));
    const { model, fallback } = config.assistant!;
    logger.info({ model, fallback, instructions: instructionsVersion(), concurrency: config.ASSISTANT_CONCURRENCY }, 'assistant started');
  }

  /**
   * Stop taking new jobs and wait for the running ones to finish. An answer can
   * take longer than the time we get, so those go back in the queue instead.
   */
  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.depthTimer);
    this.shutdown.abort(new ShuttingDown());
    await Promise.all([this.worker?.close(), this.assistant?.close()]);
  }

  private async reportQueueDepth(): Promise<void> {
    try {
      const counts = await notificationsQueue().getJobCounts('waiting', 'active', 'delayed', 'failed');
      for (const [state, count] of Object.entries(counts)) queueJobs.set({ state }, count);
    } catch {
      // The queue is unreachable; the worker's own reconnect logs say so.
    }
  }
}
