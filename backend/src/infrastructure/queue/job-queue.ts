import os from 'node:os';
import { desc, eq, sql } from 'drizzle-orm';
import type { BackgroundJobItem, WorkerHealthResponse } from '../../../../shared/types.ts';
import { backgroundJobs, workerHeartbeats } from '../../db/schema/index.ts';
import { DatabaseError, db, type DbExecutor } from '../database/pool.ts';
import { logger } from '../logging/logger.ts';

export interface EnqueueJobInput {
  jobType: string;
  payload?: Record<string, unknown>;
  dedupKey?: string | null;
  priority?: number;
  maxAttempts?: number;
  runAfter?: Date;
}

export interface ClaimedJob {
  id: string;
  jobType: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
}

const WORKER_ONLINE_THRESHOLD_MS = 45_000;

export async function enqueueJob(
  input: EnqueueJobInput,
  executor: DbExecutor = db,
): Promise<{ id: string; deduplicated: boolean }> {
  try {
    const inserted = await executor
      .insert(backgroundJobs)
      .values({
        jobType: input.jobType,
        payload: input.payload ?? {},
        dedupKey: input.dedupKey ?? null,
        priority: input.priority ?? 100,
        maxAttempts: input.maxAttempts ?? 5,
        runAfter: input.runAfter ?? new Date(),
      })
      .onConflictDoNothing()
      .returning({ id: backgroundJobs.id });

    if (inserted[0]) {
      return { id: inserted[0].id, deduplicated: false };
    }

    if (input.dedupKey) {
      const existing = await executor
        .select({ id: backgroundJobs.id })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.dedupKey, input.dedupKey))
        .orderBy(desc(backgroundJobs.createdAt))
        .limit(1);

      if (existing[0]) {
        return { id: existing[0].id, deduplicated: true };
      }
    }

    throw new DatabaseError('Failed to enqueue background job');
  } catch (error) {
    if (error instanceof DatabaseError) throw error;
    logger.error('Failed to enqueue background job', { jobType: input.jobType, error });
    throw new DatabaseError('Не удалось поставить фоновую задачу в очередь', error);
  }
}

export async function claimNextJob(
  workerId: string,
  executor: DbExecutor = db,
): Promise<ClaimedJob | null> {
  try {
    const result = await executor.execute<{
      id: string;
      job_type: string;
      payload: Record<string, unknown>;
      attempts: number;
      max_attempts: number;
    }>(sql`
      WITH next_job AS (
        SELECT id
        FROM background_jobs
        WHERE status = 'pending'
          AND run_after <= now()
        ORDER BY priority ASC, run_after ASC, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE background_jobs
      SET
        status = 'running',
        locked_by = ${workerId},
        locked_at = now(),
        started_at = COALESCE(started_at, now()),
        attempts = attempts + 1
      FROM next_job
      WHERE background_jobs.id = next_job.id
      RETURNING
        background_jobs.id,
        background_jobs.job_type,
        background_jobs.payload,
        background_jobs.attempts,
        background_jobs.max_attempts
    `);

    const row = result.rows[0];
    if (!row) return null;

    return {
      id: row.id,
      jobType: row.job_type,
      payload: (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<
        string,
        unknown
      >,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
    };
  } catch (error) {
    logger.error('Failed to claim next background job', { workerId, error });
    throw new DatabaseError('Ошибка получения фоновой задачи из очереди', error);
  }
}

export async function completeJob(
  jobId: string,
  resultPayload: Record<string, unknown>,
): Promise<void> {
  try {
    await db
      .update(backgroundJobs)
      .set({
        status: 'completed',
        finishedAt: new Date(),
        lockedBy: null,
        lockedAt: null,
        lastError: null,
        result: resultPayload,
      })
      .where(eq(backgroundJobs.id, jobId));
  } catch (error) {
    logger.error('Failed to mark job completed', { jobId, error });
    throw new DatabaseError('Ошибка сохранения результата задачи', error);
  }
}

export interface FailJobOptions {
  retryable?: boolean;
  retryAfterMs?: number | null;
}

export async function failJob(
  jobId: string,
  attempts: number,
  maxAttempts: number,
  errorMessage: string,
  options?: FailJobOptions,
  executor: DbExecutor = db,
): Promise<'pending' | 'dead_letter'> {
  const nonRetryable = options?.retryable === false;
  const exhausted = nonRetryable || attempts >= maxAttempts;
  const defaultBackoffMs = Math.min(300, Math.pow(2, attempts) * 15) * 1000;
  const retryDelayMs =
    typeof options?.retryAfterMs === 'number' &&
    Number.isFinite(options.retryAfterMs) &&
    options.retryAfterMs > 0
      ? Math.min(3_600_000, Math.max(1_000, Math.ceil(options.retryAfterMs)))
      : defaultBackoffMs;
  const nextRun = new Date(Date.now() + retryDelayMs);

  try {
    await executor
      .update(backgroundJobs)
      .set({
        status: exhausted ? 'dead_letter' : 'pending',
        runAfter: exhausted ? new Date() : nextRun,
        finishedAt: exhausted ? new Date() : null,
        lockedBy: null,
        lockedAt: null,
        lastError: errorMessage.slice(0, 2000),
      })
      .where(eq(backgroundJobs.id, jobId));

    return exhausted ? 'dead_letter' : 'pending';
  } catch (error) {
    logger.error('Failed to record job failure', { jobId, error });
    throw new DatabaseError('Ошибка фиксации сбоя фоновой задачи', error);
  }
}

export async function recoverStaleJobs(timeoutMinutes: number): Promise<number> {
  try {
    const cutoff = new Date(Date.now() - timeoutMinutes * 60_000);
    const res = await db.execute<{ id: string }>(sql`
      UPDATE background_jobs
      SET
        status = CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'pending' END,
        locked_by = NULL,
        locked_at = NULL,
        last_error = COALESCE(last_error, 'Recovered after worker lock timeout')
      WHERE status = 'running'
        AND locked_at < ${cutoff}
      RETURNING id
    `);
    return res.rows.length;
  } catch (error) {
    logger.error('Failed to recover stale jobs', { error });
    return 0;
  }
}

export async function upsertWorkerHeartbeat(params: {
  workerId: string;
  startedAt: Date;
  activeJobsCount: number;
  status: 'healthy' | 'draining' | 'stopped';
  meta?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db
      .insert(workerHeartbeats)
      .values({
        workerId: params.workerId,
        hostname: os.hostname(),
        startedAt: params.startedAt,
        lastHeartbeatAt: new Date(),
        activeJobsCount: params.activeJobsCount,
        status: params.status,
        meta: params.meta ?? null,
      })
      .onConflictDoUpdate({
        target: workerHeartbeats.workerId,
        set: {
          hostname: os.hostname(),
          lastHeartbeatAt: new Date(),
          activeJobsCount: params.activeJobsCount,
          status: params.status,
          meta: params.meta ?? null,
        },
      });
  } catch (error) {
    logger.error('Failed to upsert worker heartbeat', { workerId: params.workerId, error });
  }
}

export async function getWorkerHealthSnapshot(): Promise<WorkerHealthResponse> {
  const now = Date.now();
  const [workersRows, queueCounts] = await Promise.all([
    db
      .select()
      .from(workerHeartbeats)
      .orderBy(desc(workerHeartbeats.lastHeartbeatAt))
      .limit(10),
    db.execute<{ status: string; cnt: string }>(sql`
      SELECT status, count(*)::text AS cnt
      FROM background_jobs
      GROUP BY status
    `),
  ]);

  const workers = workersRows.map((row) => {
    const ageMs = now - row.lastHeartbeatAt.getTime();
    const isOnline = row.status === 'healthy' && ageMs <= WORKER_ONLINE_THRESHOLD_MS;
    return {
      workerId: row.workerId,
      hostname: row.hostname,
      status: row.status as 'healthy' | 'draining' | 'stopped',
      activeJobsCount: row.activeJobsCount,
      startedAt: row.startedAt.toISOString(),
      lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
      isOnline,
    };
  });

  const activeWorkers = workers.filter((w) => w.isOnline).length;
  const countsMap = new Map<string, number>();
  for (const row of queueCounts.rows) {
    countsMap.set(row.status, Number.parseInt(row.cnt, 10) || 0);
  }

  return {
    status: activeWorkers > 0 ? 'online' : 'offline',
    activeWorkers,
    workers,
    queue: {
      pending: countsMap.get('pending') ?? 0,
      running: countsMap.get('running') ?? 0,
      completed: countsMap.get('completed') ?? 0,
      failed: countsMap.get('failed') ?? 0,
      deadLetter: countsMap.get('dead_letter') ?? 0,
    },
    timestamp: new Date().toISOString(),
  };
}

export async function listRecentJobs(limit = 25): Promise<BackgroundJobItem[]> {
  const rows = await db
    .select()
    .from(backgroundJobs)
    .orderBy(desc(backgroundJobs.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    jobType: row.jobType,
    dedupKey: row.dedupKey,
    status: row.status as BackgroundJobItem['status'],
    priority: row.priority,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    runAfter: row.runAfter.toISOString(),
    lockedBy: row.lockedBy,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    lastError: row.lastError,
    result: row.result,
    createdAt: row.createdAt.toISOString(),
  }));
}
