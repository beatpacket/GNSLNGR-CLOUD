import { logger } from '../../infrastructure/logging/logger.ts';
import { CloudShopSyncRepository } from '../../repositories/cloudshop-sync.repository.ts';
import {
  computePayloadHash,
  extractExternalId,
  extractExternalUpdatedAt,
  formatDateForCloudShopQuery,
  productNeedsPointStockFetch,
} from './canonical-json.ts';
import type { CloudShopReadOnlyClient } from './client.ts';
import {
  CloudShopInvalidResponseError,
  CloudShopNotFoundError,
  CloudShopTimeoutError,
  redactSensitiveText,
} from './errors.ts';
import type {
  CloudShopCompanyServiceMeta,
  CloudShopCursorMeta,
  CloudShopDocumentStreamName,
  CloudShopPointFetchStats,
  CloudShopRawEntityType,
  CloudShopRawRecordInsert,
  CloudShopStatisticServiceMeta,
  CloudShopStreamName,
  CloudShopSyncCursorRecord,
  CloudShopSyncRunStatus,
  CloudShopSyncType,
  CloudShopTagsServiceMeta,
  InitialCatalogBootstrapResult,
  RawIngestionRunResult,
} from './raw-ingestion.types.ts';
import type { CloudShopApiResponse, CloudShopDocument } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DEFAULT_CATALOG_PAGE_SIZE = 1000;
const DEFAULT_DOCUMENT_PAGE_SIZE = 100;
const DEFAULT_DOCUMENT_WINDOW_DAYS = 30;
const MAX_ALLOWED_WINDOW_DAYS = 31;
const DEFAULT_PRODUCTS_UPDATED_OVERLAP_MIN = 15;
const DEFAULT_PRODUCTS_DELETED_OVERLAP_MIN = 60;
const DEFAULT_PRODUCTS_DELETED_INITIAL_LOOKBACK_DAYS = 180;
const DEFAULT_PRODUCTS_INCREMENTAL_MAX_GAP_DAYS = 30;
const DEFAULT_BACKFILL_WINDOWS_PER_STEP = 3;
const DEFAULT_INCREMENTAL_WINDOWS_PER_STEP = 6;
const DEFAULT_DOCUMENT_INITIAL_INCREMENTAL_LOOKBACK_DAYS = 7;

interface DocumentStreamConfig {
  streamName: CloudShopDocumentStreamName;
  entityType: Extract<
    CloudShopRawEntityType,
    'sale' | 'return_sale' | 'return_purchase' | 'purchase' | 'stock_change'
  >;
  backfillSyncType: CloudShopSyncType;
  incrementalSyncType: CloudShopSyncType;
  overlapMinutes: number;
  fetchPage: (
    client: CloudShopReadOnlyClient,
    params: {
      time_start: string;
      time_end: string;
      limit: number;
      offset: number;
    },
  ) => Promise<CloudShopApiResponse<CloudShopDocument[]>>;
}

const DOCUMENT_STREAM_CONFIGS: Record<CloudShopDocumentStreamName, DocumentStreamConfig> = {
  documents_sales: {
    streamName: 'documents_sales',
    entityType: 'sale',
    backfillSyncType: 'sales_history',
    incrementalSyncType: 'sales_incremental',
    overlapMinutes: 120,
    fetchPage: (client, params) =>
      client.getSalesDocuments({
        ...params,
        include_inventory_movements: true,
      }),
  },
  documents_return_sales: {
    streamName: 'documents_return_sales',
    entityType: 'return_sale',
    backfillSyncType: 'returns',
    incrementalSyncType: 'returns',
    overlapMinutes: 360,
    fetchPage: (client, params) =>
      client.getReturnDocuments({
        ...params,
        type: 'sales',
      }),
  },
  documents_return_purchases: {
    streamName: 'documents_return_purchases',
    entityType: 'return_purchase',
    backfillSyncType: 'returns',
    incrementalSyncType: 'returns',
    overlapMinutes: 360,
    fetchPage: (client, params) =>
      client.getReturnDocuments({
        ...params,
        type: 'purchases',
      }),
  },
  documents_purchases: {
    streamName: 'documents_purchases',
    entityType: 'purchase',
    backfillSyncType: 'purchases',
    incrementalSyncType: 'purchases',
    overlapMinutes: 360,
    fetchPage: (client, params) => client.getPurchaseDocuments(params),
  },
  documents_changes: {
    streamName: 'documents_changes',
    entityType: 'stock_change',
    backfillSyncType: 'changes',
    incrementalSyncType: 'changes',
    overlapMinutes: 360,
    fetchPage: (client, params) => client.getStockChangeDocuments(params),
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createEmptyPointFetchStats(): CloudShopPointFetchStats {
  return {
    candidates: 0,
    fetched: 0,
    insertedVersions: 0,
    unchanged: 0,
    notFound: 0,
    failed: 0,
  };
}

function buildSafeErrorSummary(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return redactSensitiveText(raw).slice(0, 1500);
}

function makeLockedResult(
  streamName: CloudShopStreamName,
  syncType: CloudShopSyncType,
): RawIngestionRunResult {
  return {
    syncRunId: '',
    streamName,
    syncType,
    status: 'completed',
    skippedLocked: true,
    recordsFetched: 0,
    recordsInserted: 0,
    recordsUnchanged: 0,
    recordsFailed: 0,
    pagesFetched: 0,
    httpRequestsCount: 0,
    paginationCompleted: false,
    cursorLastSyncedAt: null,
    cursorHistoryBackfillUntil: null,
  };
}

export interface CloudShopRawIngestionServiceOptions {
  client: CloudShopReadOnlyClient;
  repository?: CloudShopSyncRepository;
  now?: () => Date;
}

/**
 * Stage 1 Task 1.3 — CloudShop Raw Data Ingestion Service.
 *
 * Strictly READ ONLY against CloudShop via `CloudShopReadOnlyClient`, strictly append-only
 * into `cloudshop_raw_records` with operational tracking in `sync_runs` and `sync_cursors`.
 * Performs ZERO normalization into ERP business tables.
 */
export class CloudShopRawIngestionService {
  private readonly client: CloudShopReadOnlyClient;
  private readonly repo: CloudShopSyncRepository;
  private readonly now: () => Date;

  constructor(options: CloudShopRawIngestionServiceOptions) {
    this.client = options.client;
    this.repo = options.repository ?? new CloudShopSyncRepository();
    this.now = options.now ?? (() => new Date());
  }

  // ============================================================================
  // BLOCK B: COMPANY METADATA, TAGS, STORES, CATEGORIES, PRODUCTS & CUSTOMERS
  // ============================================================================

  /**
   * Fetches `/company` and `/company/statistic` and persists strictly safe operational
   * service metadata (including confirmed `company.timezone` offset in seconds) into
   * `sync_cursors.cursor_meta` for stream `'company_meta'`. Excludes owner PII (`currentUser`).
   */
  public async ingestCompanyMetadata(): Promise<{
    company: CloudShopCompanyServiceMeta;
    statistic: CloudShopStatisticServiceMeta;
    skippedLocked?: boolean;
  }> {
    const lockRes = await this.repo.withStreamAdvisoryLock('company_meta', async () => {
      const fetchedAt = this.now();
      const [companyRes, statRes] = await Promise.all([
        this.client.getCompany(),
        this.client.getCompanyStatistic(),
      ]);

      const companyData = companyRes.data;
      const settingsObj = isPlainObject(companyData.settings) ? companyData.settings : null;
      const settingsCompany =
        settingsObj && isPlainObject(settingsObj['company']) ? settingsObj['company'] : null;

      const readOptionalString = (value: unknown): string | null => {
        if (typeof value !== 'string') return null;
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      };

      const rawCompanyId = readOptionalString(companyData.id);
      const rawTimezone =
        settingsCompany &&
        settingsCompany['timezone'] !== undefined &&
        settingsCompany['timezone'] !== null
          ? settingsCompany['timezone']
          : companyData.timezone;

      if (
        !rawCompanyId ||
        typeof rawTimezone !== 'number' ||
        !Number.isInteger(rawTimezone) ||
        rawTimezone < -43200 ||
        rawTimezone > 50400
      ) {
        throw new CloudShopInvalidResponseError(
          'INVALID_RESPONSE_SHAPE',
          '/company',
          'CloudShop /company response must include non-empty id and valid integer timezone offset in seconds (settings.company.timezone or timezone)',
          companyRes.meta.statusCode,
        );
      }

      const rootCurrency = companyData.currency;
      const rootCurrencyCode = isPlainObject(rootCurrency)
        ? readOptionalString(rootCurrency['code'])
        : null;
      const rootCurrencySymbol = isPlainObject(rootCurrency)
        ? readOptionalString(rootCurrency['symbol'])
        : readOptionalString(rootCurrency);

      const companyName =
        readOptionalString(settingsCompany?.['name']) ?? readOptionalString(companyData.name);
      const country =
        readOptionalString(settingsCompany?.['country']) ?? readOptionalString(companyData.country);
      const currencyCode =
        readOptionalString(settingsCompany?.['currency_iso']) ??
        readOptionalString(companyData.currency_iso) ??
        rootCurrencyCode;
      const currencySymbol =
        readOptionalString(settingsCompany?.['currency']) ?? rootCurrencySymbol;
      const plan = readOptionalString(companyData.plan);

      const invitedUnix =
        typeof companyData.invited === 'number' && Number.isFinite(companyData.invited)
          ? companyData.invited
          : null;

      // Explicitly strip owner/contact PII (`email`, `phones`, `contacts`, `currentUser`)
      // and persist only safe account operational metadata without inventing defaults.
      const companyMeta: CloudShopCompanyServiceMeta = {
        companyId: rawCompanyId,
        name: companyName,
        timezoneOffsetSeconds: rawTimezone,
        plan,
        country,
        currencyCode,
        currencySymbol,
        invitedUnix,
        invitedAtIso: invitedUnix !== null ? new Date(invitedUnix * 1000).toISOString() : null,
        payloadHash: computePayloadHash({
          id: rawCompanyId,
          name: companyName,
          plan,
          country,
          currencyCode,
          currencySymbol,
          timezone: rawTimezone,
          invited: invitedUnix,
        }),
        fetchedAt: fetchedAt.toISOString(),
      };

      const statData = statRes.data;
      const statisticMeta: CloudShopStatisticServiceMeta = {
        catalog: typeof statData.catalog === 'number' ? statData.catalog : null,
        stores: typeof statData.stores === 'number' ? statData.stores : null,
        registers: typeof statData.registers === 'number' ? statData.registers : null,
        clients: typeof statData.clients === 'number' ? statData.clients : null,
        suppliers: typeof statData.suppliers === 'number' ? statData.suppliers : null,
        staff: typeof statData.staff === 'number' ? statData.staff : null,
        ecommerce: typeof statData.ecommerce === 'boolean' ? statData.ecommerce : null,
        payloadHash: computePayloadHash(statData),
        fetchedAt: fetchedAt.toISOString(),
      };

      await this.repo.upsertSyncCursor({
        streamName: 'company_meta',
        lastSyncedAt: fetchedAt,
        cursorMeta: {
          company: companyMeta,
          statistic: statisticMeta,
          httpRequestsCount: 2,
          paginationCompleted: true,
        },
      });

      return { company: companyMeta, statistic: statisticMeta };
    });

    if (!lockRes.acquired) {
      const existing = await this.repo.getSyncCursor('company_meta');
      if (existing?.cursorMeta?.company && existing.cursorMeta.statistic) {
        return {
          company: existing.cursorMeta.company,
          statistic: existing.cursorMeta.statistic,
          skippedLocked: true,
        };
      }
      throw new Error('Could not acquire advisory lock for company_meta and no cached metadata exists');
    }

    return lockRes.value;
  }

  /**
   * Fetches `/product/ext-tags` and persists compact service digest (`tagsCount`, `tagsHash`)
   * in `sync_cursors.cursor_meta` without dumping raw responses or adding new entity types.
   */
  public async ingestProductTags(): Promise<{
    tags: CloudShopTagsServiceMeta;
    skippedLocked?: boolean;
  }> {
    const lockRes = await this.repo.withStreamAdvisoryLock('product_tags', async () => {
      const fetchedAt = this.now();
      const res = await this.client.getProductTags();
      const sortedUnique = Array.from(new Set(res.data)).sort();

      const tagsMeta: CloudShopTagsServiceMeta = {
        tagsCount: sortedUnique.length,
        tagsHash: computePayloadHash(sortedUnique),
        fetchedAt: fetchedAt.toISOString(),
      };

      await this.repo.upsertSyncCursor({
        streamName: 'product_tags',
        lastSyncedAt: fetchedAt,
        cursorMeta: {
          tags: tagsMeta,
          httpRequestsCount: 1,
          paginationCompleted: true,
        },
      });

      return { tags: tagsMeta };
    });

    if (!lockRes.acquired) {
      const existing = await this.repo.getSyncCursor('product_tags');
      return {
        tags: existing?.cursorMeta?.tags ?? {
          tagsCount: 0,
          tagsHash: '',
          fetchedAt: this.now().toISOString(),
        },
        skippedLocked: true,
      };
    }

    return lockRes.value;
  }

  /**
   * Loads all records from `GET /stores` (unfiltered, preserving physical stores and financial accounts raw).
   */
  public async ingestStores(options?: {
    syncType?: 'initial_catalog' | 'reconcile';
  }): Promise<RawIngestionRunResult> {
    const syncType = options?.syncType ?? 'initial_catalog';
    return this.runSingleCollectionStream({
      streamName: 'stores',
      syncType,
      entityType: 'store',
      fetchItems: async () => {
        const res = await this.client.getStores();
        return res.data.shops;
      },
    });
  }

  /**
   * Loads all category records from `GET /product/ext-categories`.
   */
  public async ingestCategories(options?: {
    syncType?: 'initial_catalog' | 'reconcile';
  }): Promise<RawIngestionRunResult> {
    const syncType = options?.syncType ?? 'initial_catalog';
    return this.runSingleCollectionStream({
      streamName: 'categories',
      syncType,
      entityType: 'category',
      fetchItems: async () => {
        const res = await this.client.getProductCategories();
        return res.data;
      },
    });
  }

  /**
   * Full paginated catalog ingestion (`GET /product?limit=1000&offset=...`) with:
   * - page-by-page checkpoint persistence in `sync_cursors.cursor_meta`;
   * - automatic resume from interrupted offset without losing progress or duplicating rows;
   * - point `GET /product/{id}` enrichment for items with `stock: []` or `stock: null` (BR-087);
   * - strict completion check (`items.length < pageSize`) before advancing `last_synced_at`.
   */
  public async ingestProductsFull(options?: {
    syncType?: 'initial_catalog' | 'reconcile';
    pageSize?: number;
    enablePointStockFetch?: boolean;
  }): Promise<RawIngestionRunResult> {
    const syncType = options?.syncType ?? 'initial_catalog';
    const pageSize = options?.pageSize ?? DEFAULT_CATALOG_PAGE_SIZE;
    const enablePointStockFetch = options?.enablePointStockFetch ?? true;
    const streamName: CloudShopStreamName = 'products_full';

    const lockRes = await this.repo.withStreamAdvisoryLock(streamName, async () => {
      const tzOffset = await this.resolveAccountTimezoneOffsetSeconds();
      const existingCursor = await this.repo.getSyncCursor(streamName);
      await this.recoverOrphanedRunIfNeeded(existingCursor);

      const prevMeta = existingCursor?.cursorMeta;
      const resumingInterrupted =
        typeof prevMeta?.inProgressOffset === 'number' &&
        prevMeta.inProgressOffset >= 0 &&
        prevMeta.paginationCompleted === false;

      let offset = resumingInterrupted ? prevMeta!.inProgressOffset! : 0;
      const effectiveRunStartedAt =
        resumingInterrupted && typeof prevMeta?.inProgressRunStartedAtIso === 'string'
          ? new Date(prevMeta.inProgressRunStartedAtIso)
          : this.now();

      const run = await this.repo.createSyncRun({ syncType });
      let recordsFetched = 0;
      let recordsInserted = 0;
      let recordsUnchanged = 0;
      let recordsFailed = 0;
      let pagesFetched = 0;
      let httpRequestsCount = 0;
      let lastPageSize = 0;
      const pointFetchStats = createEmptyPointFetchStats();
      const errorNotes: string[] = [];

      await this.repo.upsertSyncCursor({
        streamName,
        cursorMeta: {
          ...prevMeta,
          activeSyncRunId: run.id,
          inProgressOffset: offset,
          inProgressRunStartedAtIso: effectiveRunStartedAt.toISOString(),
          paginationCompleted: false,
        },
      });

      try {
        while (true) {
          const pageRes = await this.client.getProducts({ limit: pageSize, offset });
          httpRequestsCount += 1;
          const items = pageRes.data;
          lastPageSize = items.length;
          pagesFetched += 1;

          const prepared = this.prepareRawBatch(items, 'product', run.id, tzOffset);
          recordsFetched += items.length;
          recordsFailed += prepared.failedCount;
          if (prepared.errorNotes.length > 0) {
            errorNotes.push(...prepared.errorNotes);
          }

          const batchResult = await this.repo.insertRawRecordsBatch(prepared.rows);
          recordsInserted += batchResult.inserted;
          recordsUnchanged += batchResult.unchanged;

          // Point GET /product/{id} for products whose bulk payload has stock: [] or stock: null
          if (enablePointStockFetch) {
            const pointCandidates = prepared.rows.filter((row) =>
              productNeedsPointStockFetch(row.rawPayload),
            );
            const beforePointInserted = pointFetchStats.insertedVersions;
            const pointHttpCalls = await this.fetchAndStoreProductDetails(
              pointCandidates.map((c) => c.externalId),
              run.id,
              tzOffset,
              pointFetchStats,
              errorNotes,
            );
            httpRequestsCount += pointHttpCalls;
            recordsInserted += pointFetchStats.insertedVersions - beforePointInserted;
          }

          // Recompute exact upserted count (bulk + point versions) cleanly
          const totalUpserted = recordsInserted;
          await this.repo.updateSyncRunProgress(run.id, {
            recordsFetched,
            recordsUpserted: totalUpserted,
            recordsFailed,
          });

          const isLastPage = items.length < pageSize;
          if (isLastPage) {
            const finalStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
              recordsFailed > 0 || pointFetchStats.failed > 0 ? 'partial_error' : 'completed';
            const errorSummary = errorNotes.length > 0 ? errorNotes.slice(0, 10).join('; ') : null;

            await this.repo.finishSyncRun(run.id, {
              status: finalStatus,
              recordsFetched,
              recordsUpserted: totalUpserted,
              recordsFailed,
              errorSummary,
            });

            const updatedCursor = await this.repo.upsertSyncCursor({
              streamName,
              lastSyncedAt: effectiveRunStartedAt,
              cursorMeta: {
                lastSyncRunId: run.id,
                activeSyncRunId: undefined,
                paginationCompleted: true,
                pagesFetched,
                lastPageSize,
                inProgressOffset: null,
                inProgressRunStartedAtIso: null,
                httpRequestsCount,
                recordsFetched,
                recordsInserted: totalUpserted,
                recordsUnchanged,
                recordsFailed,
                pointFetch: pointFetchStats,
              },
            });

            return {
              syncRunId: run.id,
              streamName,
              syncType,
              status: finalStatus,
              recordsFetched,
              recordsInserted: totalUpserted,
              recordsUnchanged,
              recordsFailed,
              pagesFetched,
              httpRequestsCount,
              paginationCompleted: true,
              pointFetch: pointFetchStats,
              cursorLastSyncedAt: updatedCursor.lastSyncedAt?.toISOString() ?? null,
              cursorHistoryBackfillUntil: null,
              errorSummary,
            };
          }

          // Advance offset checkpoint ONLY after full page (bulk + point fetches) is persisted
          offset += pageSize;
          await this.repo.upsertSyncCursor({
            streamName,
            cursorMeta: {
              ...prevMeta,
              activeSyncRunId: run.id,
              lastSyncRunId: run.id,
              paginationCompleted: false,
              pagesFetched,
              lastPageSize,
              inProgressOffset: offset,
              inProgressRunStartedAtIso: effectiveRunStartedAt.toISOString(),
              httpRequestsCount,
              recordsFetched,
              recordsInserted: totalUpserted,
              recordsUnchanged,
              recordsFailed,
              pointFetch: pointFetchStats,
            },
          });
        }
      } catch (error) {
        const errSummary = buildSafeErrorSummary(error);
        const failStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          pagesFetched > 0 || recordsInserted > 0 ? 'partial_error' : 'failed';

        await this.repo.finishSyncRun(run.id, {
          status: failStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary: errSummary,
        });

        // Keep `inProgressOffset` so the next attempt resumes from this exact page without advancing `lastSyncedAt`
        await this.repo.upsertSyncCursor({
          streamName,
          cursorMeta: {
            ...prevMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
            paginationCompleted: false,
            pagesFetched,
            lastPageSize,
            inProgressOffset: offset,
            inProgressRunStartedAtIso: effectiveRunStartedAt.toISOString(),
            httpRequestsCount,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
            pointFetch: pointFetchStats,
          },
        });

        throw error;
      }
    });

    if (!lockRes.acquired) {
      return makeLockedResult(streamName, syncType);
    }
    return lockRes.value;
  }

  /**
   * Incremental product updates via `GET /product/updated?start_time=...` (no limit/offset).
   * Uses explicit overlap (default 15m) from cursor and executes point `GET /product/{id}`
   * for items with `stock: []` / `stock: null`.
   */
  public async ingestProductsIncremental(options?: {
    startTime?: Date;
    overlapMinutes?: number;
    maxGapDays?: number;
    enablePointStockFetch?: boolean;
  }): Promise<RawIngestionRunResult> {
    const streamName: CloudShopStreamName = 'products_updated';
    const syncType: CloudShopSyncType = 'products_incremental';
    const overlapMinutes = options?.overlapMinutes ?? DEFAULT_PRODUCTS_UPDATED_OVERLAP_MIN;
    const maxGapDays = options?.maxGapDays ?? DEFAULT_PRODUCTS_INCREMENTAL_MAX_GAP_DAYS;
    const enablePointStockFetch = options?.enablePointStockFetch ?? true;

    const lockRes = await this.repo.withStreamAdvisoryLock(streamName, async () => {
      const tzOffset = await this.resolveAccountTimezoneOffsetSeconds();
      const [existingCursor, fullCursor] = await Promise.all([
        this.repo.getSyncCursor(streamName),
        this.repo.getSyncCursor('products_full'),
      ]);
      await this.recoverOrphanedRunIfNeeded(existingCursor);

      const runStartedAt = this.now();
      const baseline = existingCursor?.lastSyncedAt ?? fullCursor?.lastSyncedAt ?? null;
      let startDate: Date;

      if (options?.startTime) {
        startDate = options.startTime;
      } else if (baseline) {
        const gapMs = runStartedAt.getTime() - baseline.getTime();
        if (gapMs > maxGapDays * DAY_MS) {
          // Guard against huge unpaginated /product/updated response (>16MB) after long downtime
          startDate = new Date(runStartedAt.getTime() - maxGapDays * DAY_MS);
        } else {
          startDate = new Date(baseline.getTime() - overlapMinutes * MINUTE_MS);
        }
      } else {
        startDate = new Date(runStartedAt.getTime() - DAY_MS);
      }

      const run = await this.repo.createSyncRun({
        syncType,
        periodStart: startDate,
        periodEnd: runStartedAt,
      });

      let recordsFetched = 0;
      let recordsInserted = 0;
      let recordsUnchanged = 0;
      let recordsFailed = 0;
      let httpRequestsCount = 0;
      const pointFetchStats = createEmptyPointFetchStats();
      const errorNotes: string[] = [];

      await this.repo.upsertSyncCursor({
        streamName,
        cursorMeta: {
          ...existingCursor?.cursorMeta,
          activeSyncRunId: run.id,
        },
      });

      try {
        const startTimeStr = formatDateForCloudShopQuery(startDate, tzOffset);
        const res = await this.client.getUpdatedProducts({ start_time: startTimeStr });
        httpRequestsCount += 1;

        const items = res.data;
        recordsFetched = items.length;
        const prepared = this.prepareRawBatch(items, 'product', run.id, tzOffset);
        recordsFailed += prepared.failedCount;
        if (prepared.errorNotes.length > 0) errorNotes.push(...prepared.errorNotes);

        const batchResult = await this.repo.insertRawRecordsBatch(prepared.rows);
        recordsInserted += batchResult.inserted;
        recordsUnchanged += batchResult.unchanged;

        if (enablePointStockFetch) {
          const pointCandidates = prepared.rows.filter((row) =>
            productNeedsPointStockFetch(row.rawPayload),
          );
          const beforePointInserted = pointFetchStats.insertedVersions;
          const pointCalls = await this.fetchAndStoreProductDetails(
            pointCandidates.map((c) => c.externalId),
            run.id,
            tzOffset,
            pointFetchStats,
            errorNotes,
          );
          httpRequestsCount += pointCalls;
          recordsInserted += pointFetchStats.insertedVersions - beforePointInserted;
        }

        const finalStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          recordsFailed > 0 || pointFetchStats.failed > 0 ? 'partial_error' : 'completed';
        const errorSummary = errorNotes.length > 0 ? errorNotes.slice(0, 10).join('; ') : null;

        await this.repo.finishSyncRun(run.id, {
          status: finalStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary,
        });

        const updatedCursor = await this.repo.upsertSyncCursor({
          streamName,
          lastSyncedAt: runStartedAt,
          cursorMeta: {
            lastSyncRunId: run.id,
            activeSyncRunId: undefined,
            paginationCompleted: true,
            pagesFetched: 1,
            lastPageSize: items.length,
            httpRequestsCount,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
            pointFetch: pointFetchStats,
          },
        });

        return {
          syncRunId: run.id,
          streamName,
          syncType,
          status: finalStatus,
          recordsFetched,
          recordsInserted,
          recordsUnchanged,
          recordsFailed,
          pagesFetched: 1,
          httpRequestsCount,
          paginationCompleted: true,
          pointFetch: pointFetchStats,
          cursorLastSyncedAt: updatedCursor.lastSyncedAt?.toISOString() ?? null,
          cursorHistoryBackfillUntil: null,
          errorSummary,
        };
      } catch (error) {
        const errSummary = buildSafeErrorSummary(error);
        const failStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          recordsInserted > 0 ? 'partial_error' : 'failed';

        await this.repo.finishSyncRun(run.id, {
          status: failStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary: errSummary,
        });

        await this.repo.upsertSyncCursor({
          streamName,
          cursorMeta: {
            ...existingCursor?.cursorMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
          },
        });

        throw error;
      }
    });

    if (!lockRes.acquired) {
      return makeLockedResult(streamName, syncType);
    }
    return lockRes.value;
  }

  /**
   * Loads deleted product cards via `GET /product/deleted?start_time=...` (no limit/offset).
   */
  public async ingestProductsDeleted(options?: {
    startTime?: Date;
    overlapMinutes?: number;
    defaultLookbackDays?: number;
  }): Promise<RawIngestionRunResult> {
    const streamName: CloudShopStreamName = 'products_deleted';
    const syncType: CloudShopSyncType = 'products_deleted';
    const overlapMinutes = options?.overlapMinutes ?? DEFAULT_PRODUCTS_DELETED_OVERLAP_MIN;
    const defaultLookbackDays =
      options?.defaultLookbackDays ?? DEFAULT_PRODUCTS_DELETED_INITIAL_LOOKBACK_DAYS;

    const lockRes = await this.repo.withStreamAdvisoryLock(streamName, async () => {
      const tzOffset = await this.resolveAccountTimezoneOffsetSeconds();
      const existingCursor = await this.repo.getSyncCursor(streamName);
      await this.recoverOrphanedRunIfNeeded(existingCursor);

      const runStartedAt = this.now();
      const startDate =
        options?.startTime ??
        (existingCursor?.lastSyncedAt
          ? new Date(existingCursor.lastSyncedAt.getTime() - overlapMinutes * MINUTE_MS)
          : new Date(runStartedAt.getTime() - defaultLookbackDays * DAY_MS));

      const run = await this.repo.createSyncRun({
        syncType,
        periodStart: startDate,
        periodEnd: runStartedAt,
      });

      let recordsFetched = 0;
      let recordsInserted = 0;
      let recordsUnchanged = 0;
      let recordsFailed = 0;
      const errorNotes: string[] = [];

      await this.repo.upsertSyncCursor({
        streamName,
        cursorMeta: {
          ...existingCursor?.cursorMeta,
          activeSyncRunId: run.id,
        },
      });

      try {
        const startTimeStr = formatDateForCloudShopQuery(startDate, tzOffset);
        const res = await this.client.getDeletedProducts({ start_time: startTimeStr });
        const items = res.data;
        recordsFetched = items.length;

        const prepared = this.prepareRawBatch(items, 'product_deleted', run.id, tzOffset);
        recordsFailed += prepared.failedCount;
        if (prepared.errorNotes.length > 0) errorNotes.push(...prepared.errorNotes);

        const batchResult = await this.repo.insertRawRecordsBatch(prepared.rows);
        recordsInserted = batchResult.inserted;
        recordsUnchanged = batchResult.unchanged;

        const finalStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          recordsFailed > 0 ? 'partial_error' : 'completed';
        const errorSummary = errorNotes.length > 0 ? errorNotes.slice(0, 10).join('; ') : null;

        await this.repo.finishSyncRun(run.id, {
          status: finalStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary,
        });

        const updatedCursor = await this.repo.upsertSyncCursor({
          streamName,
          lastSyncedAt: runStartedAt,
          cursorMeta: {
            lastSyncRunId: run.id,
            activeSyncRunId: undefined,
            paginationCompleted: true,
            pagesFetched: 1,
            lastPageSize: items.length,
            httpRequestsCount: 1,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
          },
        });

        return {
          syncRunId: run.id,
          streamName,
          syncType,
          status: finalStatus,
          recordsFetched,
          recordsInserted,
          recordsUnchanged,
          recordsFailed,
          pagesFetched: 1,
          httpRequestsCount: 1,
          paginationCompleted: true,
          cursorLastSyncedAt: updatedCursor.lastSyncedAt?.toISOString() ?? null,
          cursorHistoryBackfillUntil: null,
          errorSummary,
        };
      } catch (error) {
        const errSummary = buildSafeErrorSummary(error);
        await this.repo.finishSyncRun(run.id, {
          status: 'failed',
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary: errSummary,
        });
        await this.repo.upsertSyncCursor({
          streamName,
          cursorMeta: {
            ...existingCursor?.cursorMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
          },
        });
        throw error;
      }
    });

    if (!lockRes.acquired) {
      return makeLockedResult(streamName, syncType);
    }
    return lockRes.value;
  }

  /**
   * Resumable paginated customer ingestion (`GET /customers?limit=1000&offset=...`).
   * Never logs customer names, emails, or phones.
   */
  public async ingestCustomers(options?: {
    pageSize?: number;
  }): Promise<RawIngestionRunResult> {
    const streamName: CloudShopStreamName = 'customers';
    const syncType: CloudShopSyncType = 'customers';
    const pageSize = options?.pageSize ?? DEFAULT_CATALOG_PAGE_SIZE;

    const lockRes = await this.repo.withStreamAdvisoryLock(streamName, async () => {
      const tzOffset = await this.resolveAccountTimezoneOffsetSeconds();
      const existingCursor = await this.repo.getSyncCursor(streamName);
      await this.recoverOrphanedRunIfNeeded(existingCursor);

      const prevMeta = existingCursor?.cursorMeta;
      const resuming =
        typeof prevMeta?.inProgressOffset === 'number' &&
        prevMeta.inProgressOffset >= 0 &&
        prevMeta.paginationCompleted === false;

      let offset = resuming ? prevMeta!.inProgressOffset! : 0;
      const effectiveRunStartedAt =
        resuming && typeof prevMeta?.inProgressRunStartedAtIso === 'string'
          ? new Date(prevMeta.inProgressRunStartedAtIso)
          : this.now();

      const run = await this.repo.createSyncRun({ syncType });
      let recordsFetched = 0;
      let recordsInserted = 0;
      let recordsUnchanged = 0;
      let recordsFailed = 0;
      let pagesFetched = 0;
      let httpRequestsCount = 0;
      let lastPageSize = 0;
      const errorNotes: string[] = [];

      await this.repo.upsertSyncCursor({
        streamName,
        cursorMeta: {
          ...prevMeta,
          activeSyncRunId: run.id,
          inProgressOffset: offset,
          inProgressRunStartedAtIso: effectiveRunStartedAt.toISOString(),
          paginationCompleted: false,
        },
      });

      try {
        while (true) {
          const pageRes = await this.client.getCustomers({ limit: pageSize, offset });
          httpRequestsCount += 1;
          const items = pageRes.data;
          lastPageSize = items.length;
          pagesFetched += 1;

          const prepared = this.prepareRawBatch(items, 'customer', run.id, tzOffset);
          recordsFetched += items.length;
          recordsFailed += prepared.failedCount;
          if (prepared.errorNotes.length > 0) errorNotes.push(...prepared.errorNotes);

          const batchResult = await this.repo.insertRawRecordsBatch(prepared.rows);
          recordsInserted += batchResult.inserted;
          recordsUnchanged += batchResult.unchanged;

          await this.repo.updateSyncRunProgress(run.id, {
            recordsFetched,
            recordsUpserted: recordsInserted,
            recordsFailed,
          });

          if (items.length < pageSize) {
            const finalStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
              recordsFailed > 0 ? 'partial_error' : 'completed';
            const errorSummary = errorNotes.length > 0 ? errorNotes.slice(0, 10).join('; ') : null;

            await this.repo.finishSyncRun(run.id, {
              status: finalStatus,
              recordsFetched,
              recordsUpserted: recordsInserted,
              recordsFailed,
              errorSummary,
            });

            const updatedCursor = await this.repo.upsertSyncCursor({
              streamName,
              lastSyncedAt: effectiveRunStartedAt,
              cursorMeta: {
                lastSyncRunId: run.id,
                activeSyncRunId: undefined,
                paginationCompleted: true,
                pagesFetched,
                lastPageSize,
                inProgressOffset: null,
                inProgressRunStartedAtIso: null,
                httpRequestsCount,
                recordsFetched,
                recordsInserted,
                recordsUnchanged,
                recordsFailed,
              },
            });

            return {
              syncRunId: run.id,
              streamName,
              syncType,
              status: finalStatus,
              recordsFetched,
              recordsInserted,
              recordsUnchanged,
              recordsFailed,
              pagesFetched,
              httpRequestsCount,
              paginationCompleted: true,
              cursorLastSyncedAt: updatedCursor.lastSyncedAt?.toISOString() ?? null,
              cursorHistoryBackfillUntil: null,
              errorSummary,
            };
          }

          offset += pageSize;
          await this.repo.upsertSyncCursor({
            streamName,
            cursorMeta: {
              ...prevMeta,
              activeSyncRunId: run.id,
              lastSyncRunId: run.id,
              paginationCompleted: false,
              pagesFetched,
              lastPageSize,
              inProgressOffset: offset,
              inProgressRunStartedAtIso: effectiveRunStartedAt.toISOString(),
              httpRequestsCount,
              recordsFetched,
              recordsInserted,
              recordsUnchanged,
              recordsFailed,
            },
          });
        }
      } catch (error) {
        const errSummary = buildSafeErrorSummary(error);
        const failStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          pagesFetched > 0 || recordsInserted > 0 ? 'partial_error' : 'failed';

        await this.repo.finishSyncRun(run.id, {
          status: failStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary: errSummary,
        });

        await this.repo.upsertSyncCursor({
          streamName,
          cursorMeta: {
            ...prevMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
            paginationCompleted: false,
            pagesFetched,
            lastPageSize,
            inProgressOffset: offset,
            inProgressRunStartedAtIso: effectiveRunStartedAt.toISOString(),
            httpRequestsCount,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
          },
        });

        throw error;
      }
    });

    if (!lockRes.acquired) {
      return makeLockedResult(streamName, syncType);
    }
    return lockRes.value;
  }

  /**
   * Executes the full initial catalog bootstrap sequence (without normalizing ERP tables).
   */
  public async runInitialCatalogBootstrap(options?: {
    productPageSize?: number;
    enablePointStockFetch?: boolean;
    deletedLookbackDays?: number;
  }): Promise<InitialCatalogBootstrapResult> {
    const companyRes = await this.ingestCompanyMetadata();
    const stores = await this.ingestStores({ syncType: 'initial_catalog' });
    const categories = await this.ingestCategories({ syncType: 'initial_catalog' });
    const tagsRes = await this.ingestProductTags();
    const products = await this.ingestProductsFull({
      syncType: 'initial_catalog',
      pageSize: options?.productPageSize,
      enablePointStockFetch: options?.enablePointStockFetch,
    });
    const deletedProducts = await this.ingestProductsDeleted({
      defaultLookbackDays: options?.deletedLookbackDays,
    });

    return {
      companyTimezoneOffsetSeconds: companyRes.company.timezoneOffsetSeconds,
      companyId: companyRes.company.companyId,
      stores,
      categories,
      tagsCount: tagsRes.tags.tagsCount,
      products,
      deletedProducts,
    };
  }

  // ============================================================================
  // BLOCK C: DOCUMENT STREAMS (HISTORICAL BACKFILL & INCREMENTAL SYNC)
  // ============================================================================

  /**
   * Executes a bounded historical backfill step (walking backward in windows <= 31 days)
   * for any of the 5 CloudShop document streams. Persists progress after every page and
   * advances `history_backfill_until` strictly after each completed window.
   */
  public async ingestDocumentsBackfillStep(
    streamName: CloudShopDocumentStreamName,
    options?: {
      targetStart?: Date;
      windowDays?: number;
      maxWindowsPerRun?: number;
      pageSize?: number;
    },
  ): Promise<RawIngestionRunResult> {
    const config = DOCUMENT_STREAM_CONFIGS[streamName];
    const windowDays = this.normalizeWindowDays(options?.windowDays);
    const maxWindowsPerRun = Math.max(1, options?.maxWindowsPerRun ?? DEFAULT_BACKFILL_WINDOWS_PER_STEP);
    const pageSize = options?.pageSize ?? DEFAULT_DOCUMENT_PAGE_SIZE;

    const lockRes = await this.repo.withStreamAdvisoryLock(streamName, async () => {
      const tzOffset = await this.resolveAccountTimezoneOffsetSeconds();
      const existingCursor = await this.repo.getSyncCursor(streamName);
      await this.recoverOrphanedRunIfNeeded(existingCursor);

      const prevMeta = existingCursor?.cursorMeta;
      const runAnchor = this.now();
      const targetStart = await this.resolveBackfillTargetStart(options?.targetStart, prevMeta);

      // Start walking backward from the oldest already-completed boundary or `runAnchor`
      let currentEnd = existingCursor?.historyBackfillUntil
        ? new Date(existingCursor.historyBackfillUntil.getTime())
        : runAnchor;

      // If an interrupted backfill window exists in cursor_meta, resume that exact window first
      const hasInterruptedWindow =
        prevMeta?.inProgressDirection === 'backfill' &&
        typeof prevMeta.inProgressWindowStartIso === 'string' &&
        typeof prevMeta.inProgressWindowEndIso === 'string' &&
        typeof prevMeta.inProgressWindowOffset === 'number' &&
        prevMeta.inProgressWindowOffset >= 0;

      if (currentEnd.getTime() <= targetStart.getTime() && !hasInterruptedWindow) {
        const noopRun = await this.repo.createSyncRun({
          syncType: config.backfillSyncType,
          periodStart: targetStart,
          periodEnd: currentEnd,
        });
        await this.repo.finishSyncRun(noopRun.id, {
          status: 'completed',
          recordsFetched: 0,
          recordsUpserted: 0,
          recordsFailed: 0,
        });
        await this.repo.upsertSyncCursor({
          streamName,
          cursorMeta: {
            ...prevMeta,
            lastSyncRunId: noopRun.id,
            backfillCompleted: true,
            backfillTargetStartIso: targetStart.toISOString(),
            paginationCompleted: true,
          },
        });
        return {
          syncRunId: noopRun.id,
          streamName,
          syncType: config.backfillSyncType,
          status: 'completed' as const,
          recordsFetched: 0,
          recordsInserted: 0,
          recordsUnchanged: 0,
          recordsFailed: 0,
          pagesFetched: 0,
          httpRequestsCount: 0,
          paginationCompleted: true,
          cursorLastSyncedAt: existingCursor?.lastSyncedAt?.toISOString() ?? null,
          cursorHistoryBackfillUntil: currentEnd.toISOString(),
          hasMoreBackfill: false,
          windowsCompleted: 0,
        };
      }

      const run = await this.repo.createSyncRun({
        syncType: config.backfillSyncType,
        periodStart: targetStart,
        periodEnd: currentEnd,
      });

      let recordsFetched = 0;
      let recordsInserted = 0;
      let recordsUnchanged = 0;
      let recordsFailed = 0;
      let pagesFetched = 0;
      let httpRequestsCount = 0;
      let windowsCompleted = 0;
      const errorNotes: string[] = [];

      let activeWindowStart: Date | null = null;
      let activeWindowEnd: Date | null = null;
      let activeOffset = 0;
      let latestLastSyncedAt = existingCursor?.lastSyncedAt ?? null;
      let latestBackfillUntil = existingCursor?.historyBackfillUntil ?? null;

      await this.repo.upsertSyncCursor({
        streamName,
        cursorMeta: {
          ...prevMeta,
          activeSyncRunId: run.id,
          backfillTargetStartIso: targetStart.toISOString(),
        },
      });

      try {
        while (windowsCompleted < maxWindowsPerRun) {
          let wStart: Date;
          let wEnd: Date;
          let startOffset = 0;

          if (windowsCompleted === 0 && hasInterruptedWindow) {
            wStart = new Date(prevMeta!.inProgressWindowStartIso!);
            wEnd = new Date(prevMeta!.inProgressWindowEndIso!);
            startOffset = prevMeta!.inProgressWindowOffset!;
          } else {
            if (currentEnd.getTime() <= targetStart.getTime()) {
              break;
            }
            wEnd = currentEnd;
            const candidateStartMs = wEnd.getTime() - windowDays * DAY_MS;
            wStart = new Date(Math.max(targetStart.getTime(), candidateStartMs));
          }

          activeWindowStart = wStart;
          activeWindowEnd = wEnd;
          activeOffset = startOffset;

          const winStats = await this.ingestSingleDocumentWindow({
            config,
            runId: run.id,
            windowStart: wStart,
            windowEnd: wEnd,
            startOffset,
            pageSize,
            tzOffset,
            onPagePersisted: async (pageInfo) => {
              activeOffset = pageInfo.nextOffset;
              recordsFetched += pageInfo.fetched;
              recordsInserted += pageInfo.inserted;
              recordsUnchanged += pageInfo.unchanged;
              recordsFailed += pageInfo.failed;
              pagesFetched += 1;
              httpRequestsCount += 1;
              if (pageInfo.errorNotes.length > 0) errorNotes.push(...pageInfo.errorNotes);

              await this.repo.updateSyncRunProgress(run.id, {
                recordsFetched,
                recordsUpserted: recordsInserted,
                recordsFailed,
              });

              await this.repo.upsertSyncCursor({
                streamName,
                cursorMeta: {
                  ...prevMeta,
                  activeSyncRunId: run.id,
                  lastSyncRunId: run.id,
                  backfillCompleted: false,
                  backfillTargetStartIso: targetStart.toISOString(),
                  paginationCompleted: false,
                  inProgressDirection: 'backfill',
                  inProgressWindowStartIso: wStart.toISOString(),
                  inProgressWindowEndIso: wEnd.toISOString(),
                  inProgressWindowOffset: pageInfo.nextOffset,
                  pagesFetched,
                  httpRequestsCount,
                },
              });
            },
          });

          // Window fully paginated: advance `history_backfill_until` backward to wStart
          windowsCompleted += 1;
          currentEnd = wStart;
          latestBackfillUntil = wStart;
          if (!latestLastSyncedAt) {
            latestLastSyncedAt = wEnd;
          }

          const hasMore = currentEnd.getTime() > targetStart.getTime();
          await this.repo.upsertSyncCursor({
            streamName,
            lastSyncedAt: latestLastSyncedAt,
            historyBackfillUntil: latestBackfillUntil,
            cursorMeta: {
              ...prevMeta,
              activeSyncRunId: run.id,
              lastSyncRunId: run.id,
              backfillCompleted: !hasMore,
              backfillTargetStartIso: targetStart.toISOString(),
              paginationCompleted: true,
              lastPageSize: winStats.lastPageSize,
              inProgressDirection: null,
              inProgressWindowStartIso: null,
              inProgressWindowEndIso: null,
              inProgressWindowOffset: null,
              lastCompletedWindowStartIso: wStart.toISOString(),
              lastCompletedWindowEndIso: wEnd.toISOString(),
              pagesFetched,
              httpRequestsCount,
              recordsFetched,
              recordsInserted,
              recordsUnchanged,
              recordsFailed,
            },
          });

          activeWindowStart = null;
          activeWindowEnd = null;
          activeOffset = 0;
        }

        const hasMoreBackfill = currentEnd.getTime() > targetStart.getTime();
        const finalStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          recordsFailed > 0 ? 'partial_error' : 'completed';
        const errorSummary = errorNotes.length > 0 ? errorNotes.slice(0, 10).join('; ') : null;

        await this.repo.finishSyncRun(run.id, {
          status: finalStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary,
        });

        const finalCursor = await this.repo.upsertSyncCursor({
          streamName,
          lastSyncedAt: latestLastSyncedAt,
          historyBackfillUntil: latestBackfillUntil,
          cursorMeta: {
            ...prevMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
            backfillCompleted: !hasMoreBackfill,
            backfillTargetStartIso: targetStart.toISOString(),
            paginationCompleted: true,
            inProgressDirection: null,
            inProgressWindowStartIso: null,
            inProgressWindowEndIso: null,
            inProgressWindowOffset: null,
            pagesFetched,
            httpRequestsCount,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
          },
        });

        return {
          syncRunId: run.id,
          streamName,
          syncType: config.backfillSyncType,
          status: finalStatus,
          recordsFetched,
          recordsInserted,
          recordsUnchanged,
          recordsFailed,
          pagesFetched,
          httpRequestsCount,
          paginationCompleted: true,
          cursorLastSyncedAt: finalCursor.lastSyncedAt?.toISOString() ?? null,
          cursorHistoryBackfillUntil: finalCursor.historyBackfillUntil?.toISOString() ?? null,
          hasMoreBackfill,
          windowsCompleted,
          errorSummary,
        };
      } catch (error) {
        const errSummary = buildSafeErrorSummary(error);
        const failStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          windowsCompleted > 0 || pagesFetched > 0 || recordsInserted > 0
            ? 'partial_error'
            : 'failed';

        await this.repo.finishSyncRun(run.id, {
          status: failStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary: errSummary,
        });

        await this.repo.upsertSyncCursor({
          streamName,
          cursorMeta: {
            ...prevMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
            backfillCompleted: false,
            backfillTargetStartIso: targetStart.toISOString(),
            paginationCompleted: false,
            inProgressDirection: activeWindowStart ? 'backfill' : null,
            inProgressWindowStartIso: activeWindowStart?.toISOString() ?? null,
            inProgressWindowEndIso: activeWindowEnd?.toISOString() ?? null,
            inProgressWindowOffset: activeWindowStart ? activeOffset : null,
            pagesFetched,
            httpRequestsCount,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
          },
        });

        throw error;
      }
    });

    if (!lockRes.acquired) {
      return makeLockedResult(streamName, config.backfillSyncType);
    }
    return lockRes.value;
  }

  /**
   * Executes forward incremental ingestion for any of the 5 CloudShop document streams.
   * Applies overlap (2h for sales, 6h for purchases/returns/changes), splits gaps > 30 days
   * into contiguous windows <= 31 days, persists page checkpoints, and advances `last_synced_at`
   * strictly after each fully paginated window.
   */
  public async ingestDocumentsIncremental(
    streamName: CloudShopDocumentStreamName,
    options?: {
      startTime?: Date;
      endTime?: Date;
      overlapMinutes?: number;
      windowDays?: number;
      maxWindowsPerRun?: number;
      pageSize?: number;
    },
  ): Promise<RawIngestionRunResult> {
    const config = DOCUMENT_STREAM_CONFIGS[streamName];
    const windowDays = this.normalizeWindowDays(options?.windowDays);
    const maxWindowsPerRun = Math.max(
      1,
      options?.maxWindowsPerRun ?? DEFAULT_INCREMENTAL_WINDOWS_PER_STEP,
    );
    const pageSize = options?.pageSize ?? DEFAULT_DOCUMENT_PAGE_SIZE;
    const overlapMinutes = options?.overlapMinutes ?? config.overlapMinutes;

    const lockRes = await this.repo.withStreamAdvisoryLock(streamName, async () => {
      const tzOffset = await this.resolveAccountTimezoneOffsetSeconds();
      const existingCursor = await this.repo.getSyncCursor(streamName);
      await this.recoverOrphanedRunIfNeeded(existingCursor);

      const prevMeta = existingCursor?.cursorMeta;
      const overallEnd = options?.endTime ?? this.now();

      const hasInterruptedForwardWindow =
        prevMeta?.inProgressDirection === 'incremental' &&
        typeof prevMeta.inProgressWindowStartIso === 'string' &&
        typeof prevMeta.inProgressWindowEndIso === 'string' &&
        typeof prevMeta.inProgressWindowOffset === 'number' &&
        prevMeta.inProgressWindowOffset >= 0 &&
        prevMeta.paginationCompleted === false;

      let cursorStart: Date;
      if (options?.startTime) {
        cursorStart = options.startTime;
      } else if (existingCursor?.lastSyncedAt) {
        cursorStart = new Date(existingCursor.lastSyncedAt.getTime() - overlapMinutes * MINUTE_MS);
      } else {
        cursorStart = new Date(
          overallEnd.getTime() - DEFAULT_DOCUMENT_INITIAL_INCREMENTAL_LOOKBACK_DAYS * DAY_MS,
        );
      }

      if (cursorStart.getTime() > overallEnd.getTime()) {
        cursorStart = overallEnd;
      }

      const run = await this.repo.createSyncRun({
        syncType: config.incrementalSyncType,
        periodStart: cursorStart,
        periodEnd: overallEnd,
      });

      let recordsFetched = 0;
      let recordsInserted = 0;
      let recordsUnchanged = 0;
      let recordsFailed = 0;
      let pagesFetched = 0;
      let httpRequestsCount = 0;
      let windowsCompleted = 0;
      const errorNotes: string[] = [];

      let currentStart = cursorStart;
      let activeWindowStart: Date | null = null;
      let activeWindowEnd: Date | null = null;
      let activeOffset = 0;
      let latestLastSyncedAt = existingCursor?.lastSyncedAt ?? null;

      await this.repo.upsertSyncCursor({
        streamName,
        cursorMeta: {
          ...prevMeta,
          activeSyncRunId: run.id,
        },
      });

      try {
        while (windowsCompleted < maxWindowsPerRun) {
          let wStart: Date;
          let wEnd: Date;
          let startOffset = 0;

          if (windowsCompleted === 0 && hasInterruptedForwardWindow && !options?.startTime) {
            wStart = new Date(prevMeta!.inProgressWindowStartIso!);
            wEnd = new Date(prevMeta!.inProgressWindowEndIso!);
            startOffset = prevMeta!.inProgressWindowOffset!;
            currentStart = wStart;
          } else {
            if (currentStart.getTime() >= overallEnd.getTime() && windowsCompleted > 0) {
              break;
            }
            wStart = currentStart;
            const candidateEndMs = wStart.getTime() + windowDays * DAY_MS;
            wEnd = new Date(Math.min(overallEnd.getTime(), candidateEndMs));
          }

          activeWindowStart = wStart;
          activeWindowEnd = wEnd;
          activeOffset = startOffset;

          const winStats = await this.ingestSingleDocumentWindow({
            config,
            runId: run.id,
            windowStart: wStart,
            windowEnd: wEnd,
            startOffset,
            pageSize,
            tzOffset,
            onPagePersisted: async (pageInfo) => {
              activeOffset = pageInfo.nextOffset;
              recordsFetched += pageInfo.fetched;
              recordsInserted += pageInfo.inserted;
              recordsUnchanged += pageInfo.unchanged;
              recordsFailed += pageInfo.failed;
              pagesFetched += 1;
              httpRequestsCount += 1;
              if (pageInfo.errorNotes.length > 0) errorNotes.push(...pageInfo.errorNotes);

              await this.repo.updateSyncRunProgress(run.id, {
                recordsFetched,
                recordsUpserted: recordsInserted,
                recordsFailed,
              });

              await this.repo.upsertSyncCursor({
                streamName,
                cursorMeta: {
                  ...prevMeta,
                  activeSyncRunId: run.id,
                  lastSyncRunId: run.id,
                  paginationCompleted: false,
                  inProgressDirection: 'incremental',
                  inProgressWindowStartIso: wStart.toISOString(),
                  inProgressWindowEndIso: wEnd.toISOString(),
                  inProgressWindowOffset: pageInfo.nextOffset,
                  pagesFetched,
                  httpRequestsCount,
                },
              });
            },
          });

          // Window fully paginated: advance `last_synced_at` forward to wEnd
          windowsCompleted += 1;
          currentStart = wEnd;
          latestLastSyncedAt =
            latestLastSyncedAt && latestLastSyncedAt.getTime() > wEnd.getTime()
              ? latestLastSyncedAt
              : wEnd;

          await this.repo.upsertSyncCursor({
            streamName,
            lastSyncedAt: latestLastSyncedAt,
            cursorMeta: {
              ...prevMeta,
              activeSyncRunId: run.id,
              lastSyncRunId: run.id,
              paginationCompleted: true,
              lastPageSize: winStats.lastPageSize,
              inProgressDirection: null,
              inProgressWindowStartIso: null,
              inProgressWindowEndIso: null,
              inProgressWindowOffset: null,
              lastCompletedWindowStartIso: wStart.toISOString(),
              lastCompletedWindowEndIso: wEnd.toISOString(),
              pagesFetched,
              httpRequestsCount,
              recordsFetched,
              recordsInserted,
              recordsUnchanged,
              recordsFailed,
            },
          });

          activeWindowStart = null;
          activeWindowEnd = null;
          activeOffset = 0;

          if (currentStart.getTime() >= overallEnd.getTime()) {
            break;
          }
        }

        const finalStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          recordsFailed > 0 ? 'partial_error' : 'completed';
        const errorSummary = errorNotes.length > 0 ? errorNotes.slice(0, 10).join('; ') : null;

        await this.repo.finishSyncRun(run.id, {
          status: finalStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary,
        });

        const finalCursor = await this.repo.upsertSyncCursor({
          streamName,
          lastSyncedAt: latestLastSyncedAt,
          cursorMeta: {
            ...prevMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
            paginationCompleted: true,
            inProgressDirection: null,
            inProgressWindowStartIso: null,
            inProgressWindowEndIso: null,
            inProgressWindowOffset: null,
            pagesFetched,
            httpRequestsCount,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
          },
        });

        return {
          syncRunId: run.id,
          streamName,
          syncType: config.incrementalSyncType,
          status: finalStatus,
          recordsFetched,
          recordsInserted,
          recordsUnchanged,
          recordsFailed,
          pagesFetched,
          httpRequestsCount,
          paginationCompleted: true,
          cursorLastSyncedAt: finalCursor.lastSyncedAt?.toISOString() ?? null,
          cursorHistoryBackfillUntil: finalCursor.historyBackfillUntil?.toISOString() ?? null,
          hasMoreBackfill: currentStart.getTime() < overallEnd.getTime(),
          windowsCompleted,
          errorSummary,
        };
      } catch (error) {
        const errSummary = buildSafeErrorSummary(error);
        const failStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          windowsCompleted > 0 || pagesFetched > 0 || recordsInserted > 0
            ? 'partial_error'
            : 'failed';

        await this.repo.finishSyncRun(run.id, {
          status: failStatus,
          recordsFetched,
          recordsUpserted: recordsInserted,
          recordsFailed,
          errorSummary: errSummary,
        });

        await this.repo.upsertSyncCursor({
          streamName,
          cursorMeta: {
            ...prevMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
            paginationCompleted: false,
            inProgressDirection: activeWindowStart ? 'incremental' : null,
            inProgressWindowStartIso: activeWindowStart?.toISOString() ?? null,
            inProgressWindowEndIso: activeWindowEnd?.toISOString() ?? null,
            inProgressWindowOffset: activeWindowStart ? activeOffset : null,
            pagesFetched,
            httpRequestsCount,
            recordsFetched,
            recordsInserted,
            recordsUnchanged,
            recordsFailed,
          },
        });

        throw error;
      }
    });

    if (!lockRes.acquired) {
      return makeLockedResult(streamName, config.incrementalSyncType);
    }
    return lockRes.value;
  }

  // ============================================================================
  // INTERNAL HELPERS
  // ============================================================================

  private async resolveAccountTimezoneOffsetSeconds(): Promise<number> {
    const companyCursor = await this.repo.getSyncCursor('company_meta');
    const cachedOffset = companyCursor?.cursorMeta?.company?.timezoneOffsetSeconds;
    if (typeof cachedOffset === 'number' && Number.isInteger(cachedOffset)) {
      return cachedOffset;
    }
    const fetched = await this.ingestCompanyMetadata();
    return fetched.company.timezoneOffsetSeconds;
  }

  private async resolveBackfillTargetStart(
    explicitTargetStart: Date | undefined,
    prevMeta: CloudShopCursorMeta | null | undefined,
  ): Promise<Date> {
    if (explicitTargetStart) return explicitTargetStart;
    if (typeof prevMeta?.backfillTargetStartIso === 'string') {
      const parsed = Date.parse(prevMeta.backfillTargetStartIso);
      if (!Number.isNaN(parsed)) return new Date(parsed);
    }

    const companyCursor = await this.repo.getSyncCursor('company_meta');
    const invitedIso = companyCursor?.cursorMeta?.company?.invitedAtIso;
    if (typeof invitedIso === 'string') {
      const parsed = Date.parse(invitedIso);
      if (!Number.isNaN(parsed)) return new Date(parsed);
    }

    // Fallback: 365 days before now if company.invited is unavailable
    return new Date(this.now().getTime() - 365 * DAY_MS);
  }

  private normalizeWindowDays(requested?: number): number {
    const days = requested ?? DEFAULT_DOCUMENT_WINDOW_DAYS;
    if (!Number.isFinite(days) || days < 1 || days > MAX_ALLOWED_WINDOW_DAYS) {
      throw new Error(
        `Document windowDays must be between 1 and ${MAX_ALLOWED_WINDOW_DAYS} days`,
      );
    }
    return days;
  }

  private async recoverOrphanedRunIfNeeded(
    cursor: CloudShopSyncCursorRecord | null,
  ): Promise<void> {
    const activeRunId = cursor?.cursorMeta?.['activeSyncRunId'];
    if (typeof activeRunId === 'string' && activeRunId.length > 0) {
      const closed = await this.repo.failSpecificSyncRunIfRunning(activeRunId);
      if (closed) {
        logger.warn('Closed orphaned CloudShop sync_run before resuming stream', {
          streamName: cursor?.streamName,
          orphanedSyncRunId: activeRunId,
        });
      }
    }
  }

  private prepareRawBatch(
    items: unknown[],
    entityType: CloudShopRawEntityType,
    syncRunId: string,
    tzOffsetSeconds: number,
  ): {
    rows: CloudShopRawRecordInsert[];
    failedCount: number;
    errorNotes: string[];
  } {
    const rows: CloudShopRawRecordInsert[] = [];
    let failedCount = 0;
    const errorNotes: string[] = [];

    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];
      if (!isPlainObject(item)) {
        failedCount += 1;
        errorNotes.push(`record[${idx}]: non-object payload for ${entityType}`);
        continue;
      }

      const externalId = extractExternalId(item, entityType);
      if (!externalId) {
        failedCount += 1;
        errorNotes.push(`record[${idx}]: missing external_id for ${entityType}`);
        continue;
      }

      rows.push({
        entityType,
        externalId,
        payloadHash: computePayloadHash(item),
        rawPayload: item,
        externalUpdatedAt: extractExternalUpdatedAt(item, entityType, tzOffsetSeconds),
        syncRunId,
      });
    }

    return { rows, failedCount, errorNotes };
  }

  /**
   * Point `GET /product/{id}` enrichment for items whose bulk response has `stock: []` / `stock: null`.
   * Saves the detail response as an independent raw version if its `payload_hash` differs.
   */
  private async fetchAndStoreProductDetails(
    externalIds: string[],
    syncRunId: string,
    tzOffsetSeconds: number,
    stats: CloudShopPointFetchStats,
    errorNotes: string[],
  ): Promise<number> {
    if (externalIds.length === 0) return 0;

    let httpCalls = 0;
    const uniqueIds = Array.from(new Set(externalIds));
    stats.candidates += uniqueIds.length;

    for (const productId of uniqueIds) {
      try {
        const detailRes = await this.client.getProductById(productId);
        httpCalls += 1;
        stats.fetched += 1;

        const detailObj = detailRes.data as Record<string, unknown>;
        const prepared = this.prepareRawBatch([detailObj], 'product', syncRunId, tzOffsetSeconds);
        if (prepared.rows.length > 0) {
          const insertRes = await this.repo.insertRawRecordsBatch(prepared.rows);
          stats.insertedVersions += insertRes.inserted;
          stats.unchanged += insertRes.unchanged;
        } else {
          stats.failed += prepared.failedCount;
          if (prepared.errorNotes.length > 0) errorNotes.push(...prepared.errorNotes);
        }
      } catch (err) {
        if (err instanceof CloudShopNotFoundError) {
          httpCalls += 1;
          stats.notFound += 1;
          logger.warn('CloudShop point GET /product/{id} returned 404 during raw ingestion', {
            event: 'cloudshop_point_product_not_found',
            externalId: productId,
          });
          continue;
        }
        // Retryable / auth / security errors propagate so checkpoint recovery works properly
        throw err;
      }
    }

    return httpCalls;
  }

  private async runSingleCollectionStream(params: {
    streamName: CloudShopStreamName;
    syncType: CloudShopSyncType;
    entityType: CloudShopRawEntityType;
    fetchItems: () => Promise<unknown[]>;
  }): Promise<RawIngestionRunResult> {
    const lockRes = await this.repo.withStreamAdvisoryLock(params.streamName, async () => {
      const tzOffset = await this.resolveAccountTimezoneOffsetSeconds();
      const existingCursor = await this.repo.getSyncCursor(params.streamName);
      await this.recoverOrphanedRunIfNeeded(existingCursor);

      const runStartedAt = this.now();
      const run = await this.repo.createSyncRun({ syncType: params.syncType });

      await this.repo.upsertSyncCursor({
        streamName: params.streamName,
        cursorMeta: {
          ...existingCursor?.cursorMeta,
          activeSyncRunId: run.id,
        },
      });

      try {
        const items = await params.fetchItems();
        const prepared = this.prepareRawBatch(items, params.entityType, run.id, tzOffset);
        const batchResult = await this.repo.insertRawRecordsBatch(prepared.rows);

        const finalStatus: Exclude<CloudShopSyncRunStatus, 'running'> =
          prepared.failedCount > 0 ? 'partial_error' : 'completed';
        const errorSummary =
          prepared.errorNotes.length > 0 ? prepared.errorNotes.slice(0, 10).join('; ') : null;

        await this.repo.finishSyncRun(run.id, {
          status: finalStatus,
          recordsFetched: items.length,
          recordsUpserted: batchResult.inserted,
          recordsFailed: prepared.failedCount,
          errorSummary,
        });

        const updatedCursor = await this.repo.upsertSyncCursor({
          streamName: params.streamName,
          lastSyncedAt: runStartedAt,
          cursorMeta: {
            lastSyncRunId: run.id,
            activeSyncRunId: undefined,
            paginationCompleted: true,
            pagesFetched: 1,
            lastPageSize: items.length,
            httpRequestsCount: 1,
            recordsFetched: items.length,
            recordsInserted: batchResult.inserted,
            recordsUnchanged: batchResult.unchanged,
            recordsFailed: prepared.failedCount,
          },
        });

        return {
          syncRunId: run.id,
          streamName: params.streamName,
          syncType: params.syncType,
          status: finalStatus,
          recordsFetched: items.length,
          recordsInserted: batchResult.inserted,
          recordsUnchanged: batchResult.unchanged,
          recordsFailed: prepared.failedCount,
          pagesFetched: 1,
          httpRequestsCount: 1,
          paginationCompleted: true,
          cursorLastSyncedAt: updatedCursor.lastSyncedAt?.toISOString() ?? null,
          cursorHistoryBackfillUntil: null,
          errorSummary,
        };
      } catch (error) {
        const errSummary = buildSafeErrorSummary(error);
        await this.repo.finishSyncRun(run.id, {
          status: 'failed',
          recordsFetched: 0,
          recordsUpserted: 0,
          recordsFailed: 0,
          errorSummary: errSummary,
        });
        await this.repo.upsertSyncCursor({
          streamName: params.streamName,
          cursorMeta: {
            ...existingCursor?.cursorMeta,
            activeSyncRunId: undefined,
            lastSyncRunId: run.id,
          },
        });
        throw error;
      }
    });

    if (!lockRes.acquired) {
      return makeLockedResult(params.streamName, params.syncType);
    }
    return lockRes.value;
  }

  private async ingestSingleDocumentWindow(params: {
    config: DocumentStreamConfig;
    runId: string;
    windowStart: Date;
    windowEnd: Date;
    startOffset: number;
    pageSize: number;
    tzOffset: number;
    onPagePersisted: (info: {
      fetched: number;
      inserted: number;
      unchanged: number;
      failed: number;
      nextOffset: number;
      errorNotes: string[];
    }) => Promise<void>;
  }): Promise<{ lastPageSize: number }> {
    const timeStartStr = formatDateForCloudShopQuery(params.windowStart, params.tzOffset);
    const timeEndStr = formatDateForCloudShopQuery(params.windowEnd, params.tzOffset);
    let offset = params.startOffset;

    while (true) {
      let pageRes: CloudShopApiResponse<CloudShopDocument[]>;
      try {
        pageRes = await params.config.fetchPage(this.client, {
          time_start: timeStartStr,
          time_end: timeEndStr,
          limit: params.pageSize,
          offset,
        });
      } catch (err) {
        // Propagate timeout & other errors so outer checkpoint/retry handles recovery cleanly
        if (err instanceof CloudShopTimeoutError) {
          throw err;
        }
        throw err;
      }

      const items = pageRes.data;
      const prepared = this.prepareRawBatch(
        items,
        params.config.entityType,
        params.runId,
        params.tzOffset,
      );
      const batchResult = await this.repo.insertRawRecordsBatch(prepared.rows);
      const nextOffset = offset + params.pageSize;

      await params.onPagePersisted({
        fetched: items.length,
        inserted: batchResult.inserted,
        unchanged: batchResult.unchanged,
        failed: prepared.failedCount,
        nextOffset,
        errorNotes: prepared.errorNotes,
      });

      if (items.length < params.pageSize) {
        return { lastPageSize: items.length };
      }

      offset = nextOffset;
    }
  }
}
