import { logger } from '../../infrastructure/logging/logger.ts';
import {
  type ClaimedJob,
  type EnqueueJobInput,
  type FailJobOptions,
  enqueueJob as defaultEnqueueJob,
} from '../../infrastructure/queue/job-queue.ts';
import { writeAuditLog as defaultWriteAuditLog } from '../../repositories/audit.repository.ts';
import { CloudShopSyncRepository } from '../../repositories/cloudshop-sync.repository.ts';
import {
  type CloudShopReadOnlyClient,
  createCloudShopReadOnlyClient,
} from './client.ts';
import {
  CloudShopAuthError,
  CloudShopError,
  CloudShopRateLimitError,
  CloudShopValidationError,
  redactSensitiveText,
} from './errors.ts';
import { CloudShopRawIngestionService } from './raw-ingestion.service.ts';
import type { CloudShopDocumentStreamName } from './raw-ingestion.types.ts';

export const CLOUDSHOP_INGEST_JOB_TYPES = {
  INITIAL_CATALOG: 'cloudshop.ingest.initial_catalog',
  PRODUCTS_FULL: 'cloudshop.ingest.products_full',
  PRODUCTS_INCREMENTAL: 'cloudshop.ingest.products_incremental',
  PRODUCTS_DELETED: 'cloudshop.ingest.products_deleted',
  CUSTOMERS: 'cloudshop.ingest.customers',
  DOCUMENTS_BACKFILL_STEP: 'cloudshop.ingest.documents_backfill_step',
  DOCUMENTS_INCREMENTAL: 'cloudshop.ingest.documents_incremental',
} as const;

const VALID_DOCUMENT_STREAMS = new Set<CloudShopDocumentStreamName>([
  'documents_sales',
  'documents_return_sales',
  'documents_return_purchases',
  'documents_purchases',
  'documents_changes',
]);

function assertDocumentStreamName(value: unknown): CloudShopDocumentStreamName {
  if (typeof value === 'string' && VALID_DOCUMENT_STREAMS.has(value as CloudShopDocumentStreamName)) {
    return value as CloudShopDocumentStreamName;
  }
  throw new CloudShopValidationError(
    `Invalid document streamName "${String(value)}" in background job payload`,
  );
}

function parseOptionalDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms);
}

function parseOptionalPositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return undefined;
  return value;
}

export interface ClassifiedWorkerJobError {
  safeMessage: string;
  failOptions?: FailJobOptions;
}

/**
 * Classifies worker errors for `failJob`:
 * - `CloudShopRateLimitError` (429): retryable, respects `Retry-After` (`retryAfterMs`).
 * - `CloudShopError`: respects typed `retryable` flag (401/403/400/422/security/config -> dead_letter immediately; 5xx/timeout/network -> retry).
 * - Other errors: returns default undefined options (100% backward-compatible with Foundation jobs).
 */
export function classifyWorkerJobError(error: unknown): ClassifiedWorkerJobError {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const safeMessage = redactSensitiveText(rawMessage).slice(0, 2000);

  if (error instanceof CloudShopRateLimitError) {
    return {
      safeMessage,
      failOptions: {
        retryable: true,
        retryAfterMs: error.retryAfterMs,
      },
    };
  }

  if (error instanceof CloudShopError) {
    return {
      safeMessage,
      failOptions: {
        retryable: error.retryable,
      },
    };
  }

  return { safeMessage };
}

export interface CloudShopWorkerHandlersDeps {
  createClient?: () => CloudShopReadOnlyClient;
  repository?: CloudShopSyncRepository;
  enqueueJob?: (input: EnqueueJobInput) => Promise<{ id: string; deduplicated: boolean }>;
  writeAuditLog?: typeof defaultWriteAuditLog;
  now?: () => Date;
}

export type WorkerJobHandler = (
  job: ClaimedJob,
  workerId: string,
) => Promise<Record<string, unknown>>;

/**
 * Creates worker job handlers for all Stage 1 CloudShop raw ingestion jobs.
 * Unconditionally checks `cloudshop_sync_enabled` before opening any API client,
 * chains bounded document backfill steps safely with boundary-scoped dedup keys, and records
 * critical auth failures in `audit_logs` without leaking secrets or PII.
 */
export function createCloudShopIngestionJobHandlers(
  deps: CloudShopWorkerHandlersDeps = {},
): Record<string, WorkerJobHandler> {
  const repo = deps.repository ?? new CloudShopSyncRepository();
  const enqueue = deps.enqueueJob ?? defaultEnqueueJob;
  const writeAudit = deps.writeAuditLog ?? defaultWriteAuditLog;
  const createClient = deps.createClient ?? (() => createCloudShopReadOnlyClient());

  const runGuarded = async (
    job: ClaimedJob,
    workerId: string,
    executor: (service: CloudShopRawIngestionService) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    const enabled = await repo.isCloudShopSyncEnabled();
    if (!enabled) {
      logger.info('Skipped CloudShop raw ingestion job because cloudshop_sync_enabled is false', {
        workerId,
        jobId: job.id,
        jobType: job.jobType,
      });
      return {
        ok: true,
        skipped: true,
        reason: 'cloudshop_sync_disabled',
        jobType: job.jobType,
        workerId,
      };
    }

    const client = createClient();
    const service = new CloudShopRawIngestionService({
      client,
      repository: repo,
      now: deps.now,
    });

    try {
      return await executor(service);
    } catch (err) {
      if (err instanceof CloudShopAuthError) {
        await writeAudit({
          source: 'worker',
          action: 'cloudshop.auth_failed',
          entityType: 'integration',
          newValues: {
            integration: 'cloudshop',
            jobId: job.id,
            jobType: job.jobType,
            statusCode: err.statusCode,
            route: err.route,
          },
          result: 'error',
        }).catch((auditErr) => {
          logger.error('Failed to write audit log for CloudShop auth failure', { error: auditErr });
        });
      }
      throw err;
    }
  };

  return {
    [CLOUDSHOP_INGEST_JOB_TYPES.INITIAL_CATALOG]: async (job, workerId) =>
      runGuarded(job, workerId, async (service) => {
        const res = await service.runInitialCatalogBootstrap({
          productPageSize: parseOptionalPositiveInt(job.payload['productPageSize']),
          enablePointStockFetch: job.payload['enablePointStockFetch'] !== false,
          deletedLookbackDays: parseOptionalPositiveInt(job.payload['deletedLookbackDays']),
        });
        return { ok: true, workerId, ...res };
      }),

    [CLOUDSHOP_INGEST_JOB_TYPES.PRODUCTS_FULL]: async (job, workerId) =>
      runGuarded(job, workerId, async (service) => {
        const syncType =
          job.payload['syncType'] === 'reconcile' ? 'reconcile' : 'initial_catalog';
        const res = await service.ingestProductsFull({
          syncType,
          pageSize: parseOptionalPositiveInt(job.payload['pageSize']),
          enablePointStockFetch: job.payload['enablePointStockFetch'] !== false,
        });
        return { ok: true, workerId, ...res };
      }),

    [CLOUDSHOP_INGEST_JOB_TYPES.PRODUCTS_INCREMENTAL]: async (job, workerId) =>
      runGuarded(job, workerId, async (service) => {
        const res = await service.ingestProductsIncremental({
          startTime: parseOptionalDate(job.payload['startTime']),
          overlapMinutes: parseOptionalPositiveInt(job.payload['overlapMinutes']),
          enablePointStockFetch: job.payload['enablePointStockFetch'] !== false,
        });
        return { ok: true, workerId, ...res };
      }),

    [CLOUDSHOP_INGEST_JOB_TYPES.PRODUCTS_DELETED]: async (job, workerId) =>
      runGuarded(job, workerId, async (service) => {
        const res = await service.ingestProductsDeleted({
          startTime: parseOptionalDate(job.payload['startTime']),
          overlapMinutes: parseOptionalPositiveInt(job.payload['overlapMinutes']),
          defaultLookbackDays: parseOptionalPositiveInt(job.payload['defaultLookbackDays']),
        });
        return { ok: true, workerId, ...res };
      }),

    [CLOUDSHOP_INGEST_JOB_TYPES.CUSTOMERS]: async (job, workerId) =>
      runGuarded(job, workerId, async (service) => {
        const res = await service.ingestCustomers({
          pageSize: parseOptionalPositiveInt(job.payload['pageSize']),
        });
        return { ok: true, workerId, ...res };
      }),

    [CLOUDSHOP_INGEST_JOB_TYPES.DOCUMENTS_BACKFILL_STEP]: async (job, workerId) =>
      runGuarded(job, workerId, async (service) => {
        const streamName = assertDocumentStreamName(job.payload['streamName']);
        const res = await service.ingestDocumentsBackfillStep(streamName, {
          targetStart: parseOptionalDate(job.payload['targetStart']),
          windowDays: parseOptionalPositiveInt(job.payload['windowDays']),
          maxWindowsPerRun: parseOptionalPositiveInt(job.payload['maxWindowsPerRun']),
          pageSize: parseOptionalPositiveInt(job.payload['pageSize']),
        });

        let continuationJobId: string | null = null;
        if (
          res.hasMoreBackfill &&
          !res.skippedLocked &&
          job.payload['autoContinue'] !== false &&
          res.cursorHistoryBackfillUntil
        ) {
          // Boundary-scoped dedupKey avoids colliding with the currently 'running' parent job
          const nextJob = await enqueue({
            jobType: CLOUDSHOP_INGEST_JOB_TYPES.DOCUMENTS_BACKFILL_STEP,
            dedupKey: `cloudshop:ingest:backfill:${streamName}:${res.cursorHistoryBackfillUntil}`,
            payload: {
              ...job.payload,
              streamName,
            },
            priority: 120,
            maxAttempts: job.maxAttempts,
          });
          continuationJobId = nextJob.id;
        }

        return { ok: true, workerId, ...res, continuationJobId };
      }),

    [CLOUDSHOP_INGEST_JOB_TYPES.DOCUMENTS_INCREMENTAL]: async (job, workerId) =>
      runGuarded(job, workerId, async (service) => {
        const streamName = assertDocumentStreamName(job.payload['streamName']);
        const res = await service.ingestDocumentsIncremental(streamName, {
          startTime: parseOptionalDate(job.payload['startTime']),
          endTime: parseOptionalDate(job.payload['endTime']),
          overlapMinutes: parseOptionalPositiveInt(job.payload['overlapMinutes']),
          windowDays: parseOptionalPositiveInt(job.payload['windowDays']),
          maxWindowsPerRun: parseOptionalPositiveInt(job.payload['maxWindowsPerRun']),
          pageSize: parseOptionalPositiveInt(job.payload['pageSize']),
        });
        return { ok: true, workerId, ...res };
      }),
  };
}
