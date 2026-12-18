import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { APP_VERSION } from '../../shared/rbac.ts';
import { appConfig, validateRuntimeConfig } from './infrastructure/config/env.ts';
import { closePool, isDatabaseConfigured } from './infrastructure/database/pool.ts';
import { logger } from './infrastructure/logging/logger.ts';
import {
  claimNextJob,
  completeJob,
  failJob,
  recoverStaleJobs,
  upsertWorkerHeartbeat,
  type ClaimedJob,
} from './infrastructure/queue/job-queue.ts';
import { createCloudShopNormalizationJobHandlers } from './integrations/cloudshop/normalization-worker-jobs.ts';
import {
  classifyWorkerJobError,
  createCloudShopIngestionJobHandlers,
} from './integrations/cloudshop/worker-jobs.ts';
import { writeAuditLog } from './repositories/audit.repository.ts';
import { deleteExpiredSessions } from './repositories/auth.repository.ts';
import { createAnalyticsJobHandlers } from './services/analytics-worker-jobs.ts';

type JobHandler = (job: ClaimedJob, workerId: string) => Promise<Record<string, unknown>>;

const JOB_HANDLERS: Record<string, JobHandler> = {
  'system.noop_test': async (job, workerId) => {
    const started = Date.now();
    const note =
      typeof job.payload['note'] === 'string'
        ? job.payload['note']
        : 'Безопасная внутренняя тестовая задача';

    await writeAuditLog({
      source: 'worker',
      action: 'worker.job_completed',
      entityType: 'background_job',
      entityId: job.id,
      newValues: { jobType: job.jobType, workerId, note },
      result: 'success',
    });

    return {
      ok: true,
      workerId,
      note,
      durationMs: Date.now() - started,
      processedAt: new Date().toISOString(),
    };
  },

  'system.cleanup_expired_sessions': async (_job, workerId) => {
    const removed = await deleteExpiredSessions();
    return {
      ok: true,
      workerId,
      removedExpiredSessions: removed,
      processedAt: new Date().toISOString(),
    };
  },

  ...createCloudShopIngestionJobHandlers(),
  ...createCloudShopNormalizationJobHandlers(),
  ...createAnalyticsJobHandlers(),
};

export interface WorkerRuntimeHandle {
  stop: () => Promise<void>;
}

export function startWorkerLoop(options?: {
  workerId?: string;
  enableHealthHttp?: boolean;
}): WorkerRuntimeHandle {
  const workerId = options?.workerId || appConfig.worker.id;
  const startedAt = new Date();
  let running = true;
  let activeJobsCount = 0;
  let pollingInFlight = false;
  let lastError: string | null = null;

  const beat = async (status: 'healthy' | 'draining' | 'stopped' = 'healthy') => {
    if (!isDatabaseConfigured()) return;
    await upsertWorkerHeartbeat({
      workerId,
      startedAt,
      activeJobsCount,
      status,
      meta: {
        version: APP_VERSION,
        pid: process.pid,
        ...(lastError ? { lastError } : {}),
      },
    });
  };

  const pollOnce = async () => {
    if (!running || pollingInFlight || !isDatabaseConfigured()) return;
    pollingInFlight = true;
    try {
      const recovered = await recoverStaleJobs(appConfig.worker.staleJobTimeoutMinutes);
      if (recovered > 0) {
        logger.warn('Recovered stale background jobs', { workerId, recovered });
      }

      const job = await claimNextJob(workerId);
      if (!job) return;

      activeJobsCount += 1;
      await beat('healthy');

      logger.info('Worker claimed background job', {
        workerId,
        jobId: job.id,
        jobType: job.jobType,
        attempt: job.attempts,
      });

      try {
        const handler = JOB_HANDLERS[job.jobType];
        if (!handler) {
          throw new Error(`Unsupported job type: ${job.jobType}`);
        }
        const result = await handler(job, workerId);
        await completeJob(job.id, result);
        lastError = null;
        logger.info('Worker completed background job', {
          workerId,
          jobId: job.id,
          jobType: job.jobType,
        });
      } catch (jobErr) {
        const classified = classifyWorkerJobError(jobErr);
        lastError = classified.safeMessage;
        const nextStatus = await failJob(
          job.id,
          job.attempts,
          job.maxAttempts,
          classified.safeMessage,
          classified.failOptions,
        );
        logger.error('Worker job execution failed', {
          workerId,
          jobId: job.id,
          jobType: job.jobType,
          attempt: job.attempts,
          nextStatus,
          retryable: classified.failOptions?.retryable,
          retryAfterMs: classified.failOptions?.retryAfterMs,
          detail: classified.safeMessage,
        });
      } finally {
        activeJobsCount = Math.max(0, activeJobsCount - 1);
        await beat(running ? 'healthy' : 'draining');
      }
    } catch (pollErr) {
      lastError = pollErr instanceof Error ? pollErr.message : String(pollErr);
      logger.error('Worker poll iteration failed', { workerId, error: pollErr });
    } finally {
      pollingInFlight = false;
    }
  };

  let healthServer: http.Server | null = null;
  if (options?.enableHealthHttp && appConfig.worker.healthPort) {
    healthServer = http.createServer((req, res) => {
      if (req.url === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: running ? 'healthy' : 'draining',
            workerId,
            activeJobsCount,
            timestamp: new Date().toISOString(),
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    healthServer.listen(appConfig.worker.healthPort, '0.0.0.0', () => {
      logger.info('Worker health HTTP endpoint started', {
        workerId,
        port: appConfig.worker.healthPort,
      });
    });
  }

  void beat('healthy');
  const heartbeatTimer = setInterval(() => {
    void beat(running ? 'healthy' : 'draining');
  }, appConfig.worker.heartbeatIntervalMs);

  const pollTimer = setInterval(() => {
    void pollOnce();
  }, appConfig.worker.pollIntervalMs);

  // Trigger an initial poll shortly after start
  const initialTimer = setTimeout(() => {
    void pollOnce();
  }, 500);

  logger.info('GUNSLINGER ERP Worker started', {
    workerId,
    pollIntervalMs: appConfig.worker.pollIntervalMs,
    heartbeatIntervalMs: appConfig.worker.heartbeatIntervalMs,
  });

  return {
    stop: async () => {
      if (!running) return;
      running = false;
      clearTimeout(initialTimer);
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      await beat('draining');

      // Wait up to 15s for any in-flight job to complete before closing DB pool
      const drainDeadline = Date.now() + 15_000;
      while ((pollingInFlight || activeJobsCount > 0) && Date.now() < drainDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (pollingInFlight || activeJobsCount > 0) {
        logger.warn('Worker drain timeout reached while job still in flight', {
          workerId,
          activeJobsCount,
        });
      }

      if (healthServer) {
        await new Promise<void>((resolve) => healthServer?.close(() => resolve()));
      }
      await beat('stopped');
      logger.info('GUNSLINGER ERP Worker stopped cleanly', { workerId });
    },
  };
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const { warnings } = validateRuntimeConfig(appConfig);
  for (const warning of warnings) {
    logger.warn('Worker configuration warning', { warning });
  }

  const handle = startWorkerLoop({ enableHealthHttp: true });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Received shutdown signal for worker', { signal });
    await handle.stop();
    await closePool();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}
