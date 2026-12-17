import { logger } from '../../infrastructure/logging/logger.ts';
import {
  type ClaimedJob,
  type EnqueueJobInput,
  enqueueJob as defaultEnqueueJob,
} from '../../infrastructure/queue/job-queue.ts';
import { CloudShopNormalizationRepository } from '../../repositories/cloudshop-normalization.repository.ts';
import { CloudShopCatalogNormalizerService } from './catalog-normalizer.service.ts';
import { CloudShopDocumentNormalizerService } from './document-normalizer.service.ts';
import { CloudShopValidationError } from './errors.ts';
import {
  CLOUDSHOP_NORMALIZER_VERSION,
  type CloudShopImportProcessingStatus,
  type CloudShopNormalizationStreamName,
  type NormalizationStreamRunResult,
  type ReprocessFailedResult,
} from './normalization.types.ts';
import type { CloudShopRawEntityType } from './raw-ingestion.types.ts';
import {
  CloudShopStockNormalizerService,
  type StockSnapshotType,
} from './stock-normalizer.service.ts';
import type { WorkerJobHandler } from './worker-jobs.ts';

export const CLOUDSHOP_NORMALIZE_JOB_TYPES = {
  MASTER_DATA: 'cloudshop.normalize.master_data',
  STOCK_INCREMENTAL: 'cloudshop.normalize.stock_incremental',
  STOCK_SNAPSHOT: 'cloudshop.normalize.stock_snapshot',
  DOCUMENTS: 'cloudshop.normalize.documents',
  RECONCILE_LEDGER: 'cloudshop.normalize.reconcile_ledger',
  REPROCESS_FAILED: 'cloudshop.normalize.reprocess_failed',
  REPROCESS_STREAM: 'cloudshop.normalize.reprocess_stream',
} as const;

const VALID_NORMALIZATION_STREAMS = new Set<CloudShopNormalizationStreamName>([
  'normalize_stores',
  'normalize_categories',
  'normalize_products',
  'normalize_products_deleted',
  'normalize_customers',
  'normalize_stocks',
  'normalize_purchases',
  'normalize_sales',
  'normalize_return_sales',
  'normalize_return_purchases',
  'normalize_stock_changes',
]);

const VALID_RAW_ENTITY_TYPES = new Set<CloudShopRawEntityType>([
  'store',
  'category',
  'product',
  'product_deleted',
  'customer',
  'sale',
  'return_sale',
  'return_purchase',
  'purchase',
  'stock_change',
]);

const VALID_SNAPSHOT_TYPES = new Set<StockSnapshotType>([
  'initial_cloudshop',
  'periodic_checkpoint',
  'transition_cutover',
]);

function parseOptionalPositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return undefined;
  return value;
}

function assertNormalizationStreamName(value: unknown): CloudShopNormalizationStreamName {
  if (
    typeof value === 'string' &&
    VALID_NORMALIZATION_STREAMS.has(value as CloudShopNormalizationStreamName)
  ) {
    return value as CloudShopNormalizationStreamName;
  }
  throw new CloudShopValidationError(
    `Invalid normalization streamName "${String(value)}" in background job payload`,
  );
}

function parseOptionalEntityType(value: unknown): CloudShopRawEntityType | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && VALID_RAW_ENTITY_TYPES.has(value as CloudShopRawEntityType)) {
    return value as CloudShopRawEntityType;
  }
  throw new CloudShopValidationError(
    `Invalid raw entityType "${String(value)}" in background job payload`,
  );
}

function assertSnapshotType(value: unknown): StockSnapshotType {
  if (typeof value === 'string' && VALID_SNAPSHOT_TYPES.has(value as StockSnapshotType)) {
    return value as StockSnapshotType;
  }
  throw new CloudShopValidationError(
    `Invalid snapshotType "${String(value)}" in background job payload`,
  );
}

export interface CloudShopReprocessOrchestratorOptions {
  repository?: CloudShopNormalizationRepository;
  now?: () => Date;
}

/**
 * Controlled recovery and reprocessing orchestrator for CloudShop normalization:
 * - `reprocessFailed`: retries raw records whose most recent `cloudshop_import_results` status is `'failed'`,
 *   recording new outcomes under a dedicated `sync_runs` (`sync_type = 'reconcile'`) without deleting old history.
 * - `reprocessStream`: optionally resets a normalization stream cursor and replays raw records from PostgreSQL
 *   under a dedicated `sync_runs` (`sync_type = 'reconcile'`).
 *
 * Completely independent of `cloudshop_sync_enabled` and performs zero external HTTP calls.
 */
export class CloudShopReprocessOrchestrator {
  private readonly repo: CloudShopNormalizationRepository;
  private readonly catalogSvc: CloudShopCatalogNormalizerService;
  private readonly stockSvc: CloudShopStockNormalizerService;
  private readonly docSvc: CloudShopDocumentNormalizerService;

  constructor(options: CloudShopReprocessOrchestratorOptions = {}) {
    this.repo = options.repository ?? new CloudShopNormalizationRepository();
    this.catalogSvc = new CloudShopCatalogNormalizerService({
      repository: this.repo,
      now: options.now,
    });
    this.stockSvc = new CloudShopStockNormalizerService({
      repository: this.repo,
      now: options.now,
    });
    this.docSvc = new CloudShopDocumentNormalizerService({
      repository: this.repo,
      now: options.now,
    });
  }

  public async reprocessFailed(options?: {
    entityType?: CloudShopRawEntityType;
    errorCode?: string;
    limit?: number;
  }): Promise<ReprocessFailedResult> {
    const limit = Math.max(1, Math.min(options?.limit ?? 200, 1000));

    const lockRes = await this.repo.withNormalizationLock('reprocess_failed', async () => {
      const reconcileSyncRunId = await this.repo.createReconcileSyncRun();
      const settings = await this.repo.loadNormalizationSettings();

      let scanned = 0;
      let processed = 0;
      let skippedUnchanged = 0;
      let warnings = 0;
      let failed = 0;
      let hasMore = false;

      try {
        const fetched = await this.repo.fetchFailedRawRecordsBatch({
          entityType: options?.entityType,
          errorCode: options?.errorCode,
          limit,
        });
        hasMore = fetched.hasMore;

        for (const raw of fetched.records) {
          scanned += 1;
          const latestResult = await this.repo.getLatestImportResult(raw.id);
          let status: CloudShopImportProcessingStatus;

          try {
            if (
              raw.entityType === 'purchase' ||
              raw.entityType === 'sale' ||
              raw.entityType === 'return_sale' ||
              raw.entityType === 'return_purchase' ||
              raw.entityType === 'stock_change'
            ) {
              status = await this.docSvc.normalizeSingleDocumentRawRecord(raw, reconcileSyncRunId);
            } else if (
              raw.entityType === 'product' &&
              latestResult?.targetEntityType === 'inventory_balance'
            ) {
              status = await this.stockSvc.normalizeSingleStockRawRecord(raw, reconcileSyncRunId);
            } else {
              status = await this.catalogSvc.normalizeSingleRawRecord(
                raw,
                settings,
                reconcileSyncRunId,
                true,
              );
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await this.repo.recordImportResult({
              rawRecordId: raw.id,
              syncRunId: reconcileSyncRunId,
              processingStatus: 'failed',
              errorCode: 'reprocess_unexpected_error',
              errorMessage: msg,
            });
            status = 'failed';
          }

          if (status === 'processed') processed += 1;
          else if (status === 'skipped_unchanged') skippedUnchanged += 1;
          else if (status === 'warning') warnings += 1;
          else failed += 1;
        }

        await this.repo.finishReconcileSyncRun(reconcileSyncRunId, {
          status: failed > 0 ? 'partial_error' : 'completed',
          recordsFetched: scanned,
          recordsUpserted: processed + warnings,
          recordsFailed: failed,
        });

        return {
          reconcileSyncRunId,
          entityType: options?.entityType ?? null,
          errorCode: options?.errorCode ?? null,
          scanned,
          processed,
          skippedUnchanged,
          warnings,
          failed,
          hasMore,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.repo.finishReconcileSyncRun(reconcileSyncRunId, {
          status: 'failed',
          recordsFetched: scanned,
          recordsUpserted: processed + warnings,
          recordsFailed: failed + 1,
          errorSummary: msg,
        });
        throw err;
      }
    });

    if (!lockRes.acquired) {
      return {
        reconcileSyncRunId: '',
        entityType: options?.entityType ?? null,
        errorCode: options?.errorCode ?? null,
        scanned: 0,
        processed: 0,
        skippedUnchanged: 0,
        warnings: 0,
        failed: 0,
        hasMore: false,
        skippedLocked: true,
      };
    }

    return lockRes.value;
  }

  public async reprocessStream(options: {
    streamName: CloudShopNormalizationStreamName;
    batchSize?: number;
    maxBatches?: number;
    resetCursor?: boolean;
  }): Promise<NormalizationStreamRunResult> {
    const reconcileSyncRunId = await this.repo.createReconcileSyncRun();
    try {
      if (options.resetCursor !== false) {
        await this.repo.resetNormalizationCursor(
          options.streamName,
          CLOUDSHOP_NORMALIZER_VERSION,
          reconcileSyncRunId,
        );
      }

      const streamOptions = {
        batchSize: options.batchSize,
        maxBatches: options.maxBatches,
        reconcileSyncRunId,
        forceReprocess: true,
      };

      let result: NormalizationStreamRunResult;
      switch (options.streamName) {
        case 'normalize_stores':
          result = await this.catalogSvc.normalizeStores(streamOptions);
          break;
        case 'normalize_categories':
          result = await this.catalogSvc.normalizeCategories(streamOptions);
          break;
        case 'normalize_products':
          result = await this.catalogSvc.normalizeProducts(streamOptions);
          break;
        case 'normalize_products_deleted':
          result = await this.catalogSvc.normalizeDeletedProducts(streamOptions);
          break;
        case 'normalize_customers':
          result = await this.catalogSvc.normalizeCustomers(streamOptions);
          break;
        case 'normalize_stocks':
          result = await this.stockSvc.normalizeStocksIncremental(streamOptions);
          break;
        case 'normalize_purchases':
          result = await this.docSvc.normalizePurchases(streamOptions);
          break;
        case 'normalize_sales':
          result = await this.docSvc.normalizeSales(streamOptions);
          break;
        case 'normalize_return_sales':
          result = await this.docSvc.normalizeReturnSales(streamOptions);
          break;
        case 'normalize_return_purchases':
          result = await this.docSvc.normalizeReturnPurchases(streamOptions);
          break;
        case 'normalize_stock_changes':
          result = await this.docSvc.normalizeStockChanges(streamOptions);
          break;
      }

      await this.repo.finishReconcileSyncRun(reconcileSyncRunId, {
        status: result.failed > 0 ? 'partial_error' : 'completed',
        recordsFetched: result.scanned,
        recordsUpserted: result.processed + result.warnings,
        recordsFailed: result.failed,
      });

      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.finishReconcileSyncRun(reconcileSyncRunId, {
        status: 'failed',
        recordsFetched: 0,
        recordsUpserted: 0,
        recordsFailed: 1,
        errorSummary: msg,
      });
      throw err;
    }
  }
}

export interface CloudShopNormalizationWorkerDeps {
  repository?: CloudShopNormalizationRepository;
  enqueueJob?: (input: EnqueueJobInput) => Promise<{ id: string; deduplicated: boolean }>;
  now?: () => Date;
}

/**
 * Registers all Stage 1 Task 1.4 CloudShop normalization background job handlers for `worker.ts`.
 * Strictly operates on local PostgreSQL `cloudshop_raw_records` (zero HTTP calls) and runs
 * independently of `cloudshop_sync_enabled`.
 */
export function createCloudShopNormalizationJobHandlers(
  deps: CloudShopNormalizationWorkerDeps = {},
): Record<string, WorkerJobHandler> {
  const repo = deps.repository ?? new CloudShopNormalizationRepository();
  const enqueue = deps.enqueueJob ?? defaultEnqueueJob;

  const catalogSvc = new CloudShopCatalogNormalizerService({ repository: repo, now: deps.now });
  const stockSvc = new CloudShopStockNormalizerService({ repository: repo, now: deps.now });
  const docSvc = new CloudShopDocumentNormalizerService({ repository: repo, now: deps.now });
  const reprocessSvc = new CloudShopReprocessOrchestrator({ repository: repo, now: deps.now });

  const buildMasterCursorSignature = (
    res: Awaited<ReturnType<CloudShopCatalogNormalizerService['normalizeAllMasterData']>>,
  ): string =>
    [
      res.stores.cursor?.rawRecordId ?? '0',
      res.categories.cursor?.rawRecordId ?? '0',
      res.products.cursor?.rawRecordId ?? '0',
      res.productsDeleted.cursor?.rawRecordId ?? '0',
      res.customers.cursor?.rawRecordId ?? '0',
    ].join(':');

  const buildDocCursorSignature = (
    res: Awaited<ReturnType<CloudShopDocumentNormalizerService['normalizeAllDocuments']>>,
  ): string =>
    [
      res.purchases.cursor?.rawRecordId ?? '0',
      res.sales.cursor?.rawRecordId ?? '0',
      res.returnSales.cursor?.rawRecordId ?? '0',
      res.returnPurchases.cursor?.rawRecordId ?? '0',
      res.stockChanges.cursor?.rawRecordId ?? '0',
    ].join(':');

  return {
    [CLOUDSHOP_NORMALIZE_JOB_TYPES.MASTER_DATA]: async (job: ClaimedJob, workerId: string) => {
      const res = await catalogSvc.normalizeAllMasterData({
        batchSize: parseOptionalPositiveInt(job.payload['batchSize']),
        maxBatches: parseOptionalPositiveInt(job.payload['maxBatches']),
      });

      let continuationJobId: string | null = null;
      if (res.hasMore && job.payload['autoContinue'] !== false) {
        const nextJob = await enqueue({
          jobType: CLOUDSHOP_NORMALIZE_JOB_TYPES.MASTER_DATA,
          dedupKey: `cloudshop:normalize:master:${buildMasterCursorSignature(res)}`,
          payload: { ...job.payload },
          priority: 110,
          maxAttempts: job.maxAttempts,
        });
        continuationJobId = nextJob.id;
      }

      logger.info('Completed cloudshop.normalize.master_data worker job', {
        workerId,
        jobId: job.id,
        hasMore: res.hasMore,
        continuationJobId,
      });

      return { ok: true, workerId, ...res, continuationJobId };
    },

    [CLOUDSHOP_NORMALIZE_JOB_TYPES.STOCK_INCREMENTAL]: async (
      job: ClaimedJob,
      workerId: string,
    ) => {
      const res = await stockSvc.normalizeStocksIncremental({
        batchSize: parseOptionalPositiveInt(job.payload['batchSize']),
        maxBatches: parseOptionalPositiveInt(job.payload['maxBatches']),
      });

      let continuationJobId: string | null = null;
      if (
        res.hasMore &&
        !res.skippedLocked &&
        job.payload['autoContinue'] !== false &&
        res.cursor
      ) {
        const nextJob = await enqueue({
          jobType: CLOUDSHOP_NORMALIZE_JOB_TYPES.STOCK_INCREMENTAL,
          dedupKey: `cloudshop:normalize:stocks:${res.cursor.rawRecordId}`,
          payload: { ...job.payload },
          priority: 115,
          maxAttempts: job.maxAttempts,
        });
        continuationJobId = nextJob.id;
      }

      return { ok: true, workerId, ...res, continuationJobId };
    },

    [CLOUDSHOP_NORMALIZE_JOB_TYPES.STOCK_SNAPSHOT]: async (job: ClaimedJob, workerId: string) => {
      const snapshotType = assertSnapshotType(job.payload['snapshotType']);
      const res = await stockSvc.buildStockSnapshot({
        snapshotType,
        batchSize: parseOptionalPositiveInt(job.payload['batchSize']),
        syncRunId: typeof job.payload['syncRunId'] === 'string' ? job.payload['syncRunId'] : null,
        createdByUserId:
          typeof job.payload['createdByUserId'] === 'string'
            ? job.payload['createdByUserId']
            : null,
        note: typeof job.payload['note'] === 'string' ? job.payload['note'] : null,
      });
      return { ok: true, workerId, ...res };
    },

    [CLOUDSHOP_NORMALIZE_JOB_TYPES.DOCUMENTS]: async (job: ClaimedJob, workerId: string) => {
      const res = await docSvc.normalizeAllDocuments({
        batchSize: parseOptionalPositiveInt(job.payload['batchSize']),
        maxBatches: parseOptionalPositiveInt(job.payload['maxBatches']),
      });

      let continuationJobId: string | null = null;
      if (res.hasMore && job.payload['autoContinue'] !== false) {
        const nextJob = await enqueue({
          jobType: CLOUDSHOP_NORMALIZE_JOB_TYPES.DOCUMENTS,
          dedupKey: `cloudshop:normalize:documents:${buildDocCursorSignature(res)}`,
          payload: { ...job.payload },
          priority: 120,
          maxAttempts: job.maxAttempts,
        });
        continuationJobId = nextJob.id;
      }

      return { ok: true, workerId, ...res, continuationJobId };
    },

    [CLOUDSHOP_NORMALIZE_JOB_TYPES.RECONCILE_LEDGER]: async (
      _job: ClaimedJob,
      workerId: string,
    ) => {
      const res = await docSvc.reconcileLedgerAndMovements();
      return { ok: true, workerId, ...res };
    },

    [CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_FAILED]: async (
      job: ClaimedJob,
      workerId: string,
    ) => {
      const entityType = parseOptionalEntityType(job.payload['entityType']);
      const errorCode =
        typeof job.payload['errorCode'] === 'string' && job.payload['errorCode'].trim().length > 0
          ? job.payload['errorCode'].trim()
          : undefined;
      const limit = parseOptionalPositiveInt(job.payload['limit']);

      const res = await reprocessSvc.reprocessFailed({ entityType, errorCode, limit });

      let continuationJobId: string | null = null;
      // Only auto-continue if at least one failed record recovered so persistent errors cannot loop infinitely
      if (
        res.hasMore &&
        !res.skippedLocked &&
        res.processed + res.warnings + res.skippedUnchanged > 0 &&
        job.payload['autoContinue'] !== false
      ) {
        const nextJob = await enqueue({
          jobType: CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_FAILED,
          dedupKey: `cloudshop:normalize:reprocess_failed:${res.reconcileSyncRunId}`,
          payload: { ...job.payload },
          priority: 130,
          maxAttempts: job.maxAttempts,
        });
        continuationJobId = nextJob.id;
      }

      return { ok: true, workerId, ...res, continuationJobId };
    },

    [CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_STREAM]: async (
      job: ClaimedJob,
      workerId: string,
    ) => {
      const streamName = assertNormalizationStreamName(job.payload['streamName']);
      const resetCursor = job.payload['resetCursor'] !== false;
      const res = await reprocessSvc.reprocessStream({
        streamName,
        batchSize: parseOptionalPositiveInt(job.payload['batchSize']),
        maxBatches: parseOptionalPositiveInt(job.payload['maxBatches']),
        resetCursor,
      });

      let continuationJobId: string | null = null;
      if (
        res.hasMore &&
        !res.skippedLocked &&
        job.payload['autoContinue'] !== false &&
        res.cursor
      ) {
        const nextJob = await enqueue({
          jobType: CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_STREAM,
          dedupKey: `cloudshop:normalize:reprocess_stream:${streamName}:${res.cursor.rawRecordId}`,
          payload: {
            ...job.payload,
            streamName,
            resetCursor: false,
          },
          priority: 130,
          maxAttempts: job.maxAttempts,
        });
        continuationJobId = nextJob.id;
      }

      return { ok: true, workerId, ...res, continuationJobId };
    },
  };
}
