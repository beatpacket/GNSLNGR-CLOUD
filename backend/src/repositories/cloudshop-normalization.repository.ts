import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import {
  cloudshopImportResults,
  cloudshopRawRecords,
  syncCursors,
  syncRuns,
  systemSettings,
} from '../db/schema/index.ts';
import {
  type AppDatabase,
  type DbExecutor,
  db as defaultDb,
  pool as defaultPool,
} from '../infrastructure/database/pool.ts';
import { logger } from '../infrastructure/logging/logger.ts';
import { redactSensitiveText } from '../integrations/cloudshop/errors.ts';
import { isPlainObject } from '../integrations/cloudshop/normalization.parsers.ts';
import type {
  CloudShopNormalizationSettings,
  CloudShopNormalizationStreamName,
  ImportResultWriteInput,
  MappedPaymentMethod,
  NormalizationCursorMeta,
  NormalizationKeysetCursor,
  RawRecordRow,
} from '../integrations/cloudshop/normalization.types.ts';
import type { CloudShopRawEntityType } from '../integrations/cloudshop/raw-ingestion.types.ts';
import type { AdvisoryLockResult } from './cloudshop-sync.repository.ts';

const NORMALIZATION_ADVISORY_LOCK_NAMESPACE = 'gunslinger_cloudshop_normalize';
const VALID_MAPPED_PAYMENT_METHODS = new Set<MappedPaymentMethod>(['cash', 'card', 'sbp']);

export interface CloudShopNormalizationRepositoryOptions {
  database?: AppDatabase;
  pgPool?: Pool;
}

function mapRawRow(row: {
  id: string;
  source: string;
  entity_type: string;
  external_id: string;
  payload_hash: string;
  raw_payload: unknown;
  external_updated_at: Date | string | null;
  sync_run_id: string;
  received_at: Date | string;
  received_at_iso?: string | null;
}): RawRecordRow {
  const receivedAt = new Date(row.received_at);
  return {
    id: row.id,
    source: row.source,
    entityType: row.entity_type as CloudShopRawEntityType,
    externalId: row.external_id,
    payloadHash: row.payload_hash.trim(),
    rawPayload: isPlainObject(row.raw_payload) ? row.raw_payload : {},
    externalUpdatedAt: row.external_updated_at ? new Date(row.external_updated_at) : null,
    syncRunId: row.sync_run_id,
    receivedAt,
    receivedAtIso: row.received_at_iso ?? receivedAt.toISOString(),
  };
}

/**
 * Data access layer for CloudShop Stage 1 normalization (Blocks 1, 2, 3).
 * Strictly READ ONLY on `cloudshop_raw_records` (zero UPDATE/DELETE),
 * append-only on `cloudshop_import_results`, and uses single-connection
 * PostgreSQL session advisory locks per stream.
 */
export class CloudShopNormalizationRepository {
  public readonly database: AppDatabase;
  public readonly pgPool: Pool;

  constructor(options: CloudShopNormalizationRepositoryOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.pgPool = options.pgPool ?? defaultPool;
  }

  /**
   * Acquires a PostgreSQL session advisory lock for a normalization stream using ONE dedicated
   * PoolClient connection, runs `fn`, and releases the lock on the exact same connection.
   */
  public async withNormalizationLock<T>(
    lockKey: string,
    fn: () => Promise<T>,
  ): Promise<AdvisoryLockResult<T>> {
    const client = await this.pgPool.connect();
    let lockHeld = false;
    let destroyConnection = false;

    try {
      const lockRes = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1), hashtext($2)) AS acquired',
        [NORMALIZATION_ADVISORY_LOCK_NAMESPACE, lockKey],
      );

      if (!lockRes.rows[0]?.acquired) {
        return { acquired: false };
      }

      lockHeld = true;
      const value = await fn();
      return { acquired: true, value };
    } finally {
      if (lockHeld) {
        try {
          const unlockRes = await client.query<{ unlocked: boolean }>(
            'SELECT pg_advisory_unlock(hashtext($1), hashtext($2)) AS unlocked',
            [NORMALIZATION_ADVISORY_LOCK_NAMESPACE, lockKey],
          );
          if (!unlockRes.rows[0]?.unlocked) {
            destroyConnection = true;
            logger.warn(
              'CloudShop normalization advisory lock was not held during unlock; discarding connection',
              { lockKey },
            );
          }
        } catch (unlockError) {
          destroyConnection = true;
          logger.error(
            'Failed to release CloudShop normalization advisory lock; destroying connection',
            { lockKey, error: unlockError },
          );
        }
      }
      client.release(destroyConnection);
    }
  }

  /**
   * Loads operational normalization settings from `system_settings` and account timezone
   * from `sync_cursors` (`company_meta`), with strict validation and safe defaults.
   */
  public async loadNormalizationSettings(): Promise<CloudShopNormalizationSettings> {
    const [settingsRows, companyCursorRows] = await Promise.all([
      this.database
        .select({ key: systemSettings.key, value: systemSettings.value })
        .from(systemSettings)
        .where(
          inArray(systemSettings.key, [
            'cloudshop_warehouse_allowlist',
            'cloudshop_system_customer_ids',
            'cloudshop_payment_account_map',
            'default_currency',
          ]),
        ),
      this.database
        .select({ cursorMeta: syncCursors.cursorMeta })
        .from(syncCursors)
        .where(
          and(eq(syncCursors.integration, 'cloudshop'), eq(syncCursors.streamName, 'company_meta')),
        )
        .limit(1),
    ]);

    const settingsMap = new Map<string, unknown>(settingsRows.map((r) => [r.key, r.value]));

    const rawAllowlist = settingsMap.get('cloudshop_warehouse_allowlist');
    const warehouseAllowlist = Array.isArray(rawAllowlist)
      ? rawAllowlist
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      : [];

    const rawSystemCustomers = settingsMap.get('cloudshop_system_customer_ids');
    const systemCustomerIds = Array.isArray(rawSystemCustomers)
      ? rawSystemCustomers
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      : [];

    const rawPaymentMap = settingsMap.get('cloudshop_payment_account_map');
    const paymentAccountMap: Record<string, MappedPaymentMethod> = {};
    if (isPlainObject(rawPaymentMap)) {
      for (const [storeKey, methodVal] of Object.entries(rawPaymentMap)) {
        const cleanKey = storeKey.trim();
        if (
          cleanKey.length > 0 &&
          typeof methodVal === 'string' &&
          VALID_MAPPED_PAYMENT_METHODS.has(methodVal as MappedPaymentMethod)
        ) {
          paymentAccountMap[cleanKey] = methodVal as MappedPaymentMethod;
        }
      }
    }

    const rawCurrency = settingsMap.get('default_currency');
    const defaultCurrency =
      typeof rawCurrency === 'string' && rawCurrency.trim().length === 3
        ? rawCurrency.trim().toUpperCase()
        : 'RUB';

    let accountTimezoneOffsetSeconds = 14400; // Default Europe/Samara UTC+4 if company_meta not yet fetched
    const companyMeta = companyCursorRows[0]?.cursorMeta;
    if (isPlainObject(companyMeta) && isPlainObject(companyMeta['company'])) {
      const tz = companyMeta['company']['timezoneOffsetSeconds'];
      if (typeof tz === 'number' && Number.isInteger(tz) && tz >= -43200 && tz <= 50400) {
        accountTimezoneOffsetSeconds = tz;
      }
    }

    return {
      warehouseAllowlist,
      systemCustomerIds,
      paymentAccountMap,
      defaultCurrency,
      accountTimezoneOffsetSeconds,
    };
  }

  /**
   * Reads `sync_cursors.cursor_meta.paginationCompleted` for a raw ingestion stream (e.g. `products_full`).
   */
  public async getIngestionStreamPaginationInfo(streamName: string): Promise<{
    paginationCompleted: boolean;
    lastSyncRunId: string | null;
    lastSyncedAt: Date | null;
  }> {
    const rows = await this.database
      .select({
        lastSyncedAt: syncCursors.lastSyncedAt,
        cursorMeta: syncCursors.cursorMeta,
      })
      .from(syncCursors)
      .where(and(eq(syncCursors.integration, 'cloudshop'), eq(syncCursors.streamName, streamName)))
      .limit(1);

    const row = rows[0];
    if (!row || !isPlainObject(row.cursorMeta)) {
      return { paginationCompleted: false, lastSyncRunId: null, lastSyncedAt: null };
    }

    return {
      paginationCompleted: row.cursorMeta['paginationCompleted'] === true,
      lastSyncRunId:
        typeof row.cursorMeta['lastSyncRunId'] === 'string'
          ? row.cursorMeta['lastSyncRunId']
          : null,
      lastSyncedAt: row.lastSyncedAt ?? null,
    };
  }

  public async getNormalizationCursor(
    streamName: CloudShopNormalizationStreamName,
  ): Promise<NormalizationCursorMeta | null> {
    const rows = await this.database
      .select({ cursorMeta: syncCursors.cursorMeta })
      .from(syncCursors)
      .where(and(eq(syncCursors.integration, 'cloudshop'), eq(syncCursors.streamName, streamName)))
      .limit(1);

    const meta = rows[0]?.cursorMeta;
    return isPlainObject(meta) ? (meta as NormalizationCursorMeta) : null;
  }

  public async saveNormalizationCursor(
    streamName: CloudShopNormalizationStreamName,
    cursorMeta: NormalizationCursorMeta,
    lastSyncedAt?: Date | null,
  ): Promise<void> {
    const existing = await this.database
      .select({ lastSyncedAt: syncCursors.lastSyncedAt })
      .from(syncCursors)
      .where(and(eq(syncCursors.integration, 'cloudshop'), eq(syncCursors.streamName, streamName)))
      .limit(1);

    const nextLastSyncedAt =
      lastSyncedAt !== undefined ? lastSyncedAt : (existing[0]?.lastSyncedAt ?? null);
    const now = new Date();

    await this.database
      .insert(syncCursors)
      .values({
        integration: 'cloudshop',
        streamName,
        lastSyncedAt: nextLastSyncedAt,
        cursorMeta,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [syncCursors.integration, syncCursors.streamName],
        set: {
          lastSyncedAt: nextLastSyncedAt,
          cursorMeta,
          updatedAt: now,
        },
      });
  }

  public async resetNormalizationCursor(
    streamName: CloudShopNormalizationStreamName,
    normalizerVersion: string,
    reconcileSyncRunId?: string | null,
  ): Promise<void> {
    await this.saveNormalizationCursor(streamName, {
      normalizerVersion,
      lastProcessedReceivedAtIso: null,
      lastProcessedRawId: null,
      lastRunAtIso: new Date().toISOString(),
      lastReconcileSyncRunId: reconcileSyncRunId ?? null,
      totalProcessed: 0,
      totalSkipped: 0,
      totalWarnings: 0,
      totalFailed: 0,
    });
  }

  /**
   * Creates a `sync_runs` row with `sync_type = 'reconcile'` for controlled reprocessing / reconciliation runs.
   */
  public async createReconcileSyncRun(): Promise<string> {
    const inserted = await this.database
      .insert(syncRuns)
      .values({
        integration: 'cloudshop',
        syncType: 'reconcile',
        status: 'running',
        recordsFetched: 0,
        recordsUpserted: 0,
        recordsFailed: 0,
      })
      .returning({ id: syncRuns.id });

    return inserted[0]!.id;
  }

  public async finishReconcileSyncRun(
    runId: string,
    input: {
      status: 'completed' | 'partial_error' | 'failed';
      recordsFetched: number;
      recordsUpserted: number;
      recordsFailed: number;
      errorSummary?: string | null;
    },
  ): Promise<void> {
    await this.database
      .update(syncRuns)
      .set({
        status: input.status,
        recordsFetched: input.recordsFetched,
        recordsUpserted: input.recordsUpserted,
        recordsFailed: input.recordsFailed,
        errorSummary: input.errorSummary
          ? redactSensitiveText(input.errorSummary).slice(0, 2000)
          : null,
        finishedAt: new Date(),
      })
      .where(eq(syncRuns.id, runId));
  }

  /**
   * Fetches the next batch of immutable raw records for an `entity_type` using deterministic keyset pagination
   * `(received_at ASC, id ASC)`. Never loads the entire table into memory.
   */
  public async fetchRawRecordsBatch(
    entityType: CloudShopRawEntityType,
    afterCursor: NormalizationKeysetCursor | null,
    limit: number,
  ): Promise<{ records: RawRecordRow[]; hasMore: boolean }> {
    const fetchLimit = Math.max(1, limit) + 1;
    const res = afterCursor
      ? await this.database.execute<{
          id: string;
          source: string;
          entity_type: string;
          external_id: string;
          payload_hash: string;
          raw_payload: unknown;
          external_updated_at: Date | string | null;
          sync_run_id: string;
          received_at: Date | string;
          received_at_iso: string;
        }>(sql`
          WITH cursor_ref AS (
            SELECT received_at
            FROM cloudshop_raw_records
            WHERE id = ${afterCursor.rawRecordId}::uuid
          ),
          cursor_ts AS (
            SELECT COALESCE(
              (SELECT received_at FROM cursor_ref),
              ${afterCursor.receivedAtIso}::timestamptz
            ) AS ts
          )
          SELECT
            id,
            source,
            entity_type,
            external_id,
            payload_hash,
            raw_payload,
            external_updated_at,
            sync_run_id,
            received_at,
            to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received_at_iso
          FROM cloudshop_raw_records
          WHERE source = 'cloudshop'
            AND entity_type = ${entityType}
            AND (
              received_at > (SELECT ts FROM cursor_ts)
              OR (received_at = (SELECT ts FROM cursor_ts) AND id > ${afterCursor.rawRecordId}::uuid)
            )
          ORDER BY received_at ASC, id ASC
          LIMIT ${fetchLimit}
        `)
      : await this.database.execute<{
          id: string;
          source: string;
          entity_type: string;
          external_id: string;
          payload_hash: string;
          raw_payload: unknown;
          external_updated_at: Date | string | null;
          sync_run_id: string;
          received_at: Date | string;
          received_at_iso: string;
        }>(sql`
          SELECT
            id,
            source,
            entity_type,
            external_id,
            payload_hash,
            raw_payload,
            external_updated_at,
            sync_run_id,
            received_at,
            to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received_at_iso
          FROM cloudshop_raw_records
          WHERE source = 'cloudshop'
            AND entity_type = ${entityType}
          ORDER BY received_at ASC, id ASC
          LIMIT ${fetchLimit}
        `);

    const hasMore = res.rows.length > limit;
    const sliced = hasMore ? res.rows.slice(0, limit) : res.rows;
    return {
      records: sliced.map(mapRawRow),
      hasMore,
    };
  }

  /**
   * Fetches the latest raw versions for a set of `external_id`s ordered strictly by:
   * `external_updated_at DESC NULLS LAST, received_at DESC, id DESC`.
   * Used to prevent stale rollbacks and to resolve detailed `GET /product/{id}` versions for `stock: []`.
   */
  public async fetchLatestRawRecordsByExternalIds(
    entityType: CloudShopRawEntityType,
    externalIds: string[],
  ): Promise<Map<string, RawRecordRow>> {
    const result = new Map<string, RawRecordRow>();
    if (externalIds.length === 0) return result;

    const uniqueIds = Array.from(new Set(externalIds));
    const idParams = sql.join(
      uniqueIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const res = await this.database.execute<{
      id: string;
      source: string;
      entity_type: string;
      external_id: string;
      payload_hash: string;
      raw_payload: unknown;
      external_updated_at: Date | string | null;
      sync_run_id: string;
      received_at: Date | string;
    }>(sql`
      SELECT DISTINCT ON (external_id)
        id,
        source,
        entity_type,
        external_id,
        payload_hash,
        raw_payload,
        external_updated_at,
        sync_run_id,
        received_at
      FROM cloudshop_raw_records
      WHERE source = 'cloudshop'
        AND entity_type = ${entityType}
        AND external_id IN (${idParams})
      ORDER BY external_id, external_updated_at DESC NULLS LAST, received_at DESC, id DESC
    `);

    for (const row of res.rows) {
      result.set(row.external_id, mapRawRow(row));
    }
    return result;
  }

  /**
   * Fetches raw records whose MOST RECENT `cloudshop_import_results` entry has `processing_status = 'failed'`.
   * Preserves full history of previous failed attempts (never deletes old import results).
   */
  public async fetchFailedRawRecordsBatch(options: {
    entityType?: CloudShopRawEntityType;
    errorCode?: string;
    limit: number;
  }): Promise<{ records: RawRecordRow[]; hasMore: boolean }> {
    const fetchLimit = Math.max(1, options.limit) + 1;
    const entityFilter = options.entityType
      ? sql`AND r.entity_type = ${options.entityType}`
      : sql``;
    const errorCodeFilter = options.errorCode
      ? sql`AND latest.error_code = ${options.errorCode}`
      : sql``;

    const res = await this.database.execute<{
      id: string;
      source: string;
      entity_type: string;
      external_id: string;
      payload_hash: string;
      raw_payload: unknown;
      external_updated_at: Date | string | null;
      sync_run_id: string;
      received_at: Date | string;
    }>(sql`
      WITH latest_results AS (
        SELECT DISTINCT ON (raw_record_id)
          raw_record_id,
          processing_status,
          error_code,
          processed_at
        FROM cloudshop_import_results
        ORDER BY raw_record_id, processed_at DESC, id DESC
      )
      SELECT
        r.id,
        r.source,
        r.entity_type,
        r.external_id,
        r.payload_hash,
        r.raw_payload,
        r.external_updated_at,
        r.sync_run_id,
        r.received_at
      FROM latest_results latest
      INNER JOIN cloudshop_raw_records r ON r.id = latest.raw_record_id
      WHERE r.source = 'cloudshop'
        AND latest.processing_status = 'failed'
        ${entityFilter}
        ${errorCodeFilter}
      ORDER BY r.received_at ASC, r.id ASC
      LIMIT ${fetchLimit}
    `);

    const hasMore = res.rows.length > options.limit;
    const sliced = hasMore ? res.rows.slice(0, options.limit) : res.rows;
    return {
      records: sliced.map(mapRawRow),
      hasMore,
    };
  }

  /**
   * Append-only recording of a raw record normalization outcome into `cloudshop_import_results`.
   */
  public async recordImportResult(
    input: ImportResultWriteInput,
    executor: DbExecutor = this.database,
  ): Promise<string> {
    const safeErrorMessage = input.errorMessage
      ? redactSensitiveText(input.errorMessage).slice(0, 2000)
      : null;

    const inserted = await executor
      .insert(cloudshopImportResults)
      .values({
        rawRecordId: input.rawRecordId,
        syncRunId: input.syncRunId,
        targetEntityType: input.targetEntityType ?? null,
        targetEntityId: input.targetEntityId ?? null,
        processingStatus: input.processingStatus,
        errorCode: input.errorCode ?? null,
        errorMessage: safeErrorMessage,
        warnings: input.warnings && input.warnings.length > 0 ? input.warnings : null,
        processedAt: sql`clock_timestamp()`,
      })
      .returning({ id: cloudshopImportResults.id });

    return inserted[0]!.id;
  }

  /**
   * Append-only batch recording of normalization outcomes into `cloudshop_import_results`.
   * Preserves exact sanitization and warning normalization semantics of `recordImportResult`.
   */
  public async recordImportResultsBatch(
    inputs: ImportResultWriteInput[],
    executor: DbExecutor = this.database,
  ): Promise<void> {
    if (inputs.length === 0) return;

    const CHUNK_SIZE = 500;
    for (let i = 0; i < inputs.length; i += CHUNK_SIZE) {
      const chunk = inputs.slice(i, i + CHUNK_SIZE);
      await executor.insert(cloudshopImportResults).values(
        chunk.map((input) => ({
          rawRecordId: input.rawRecordId,
          syncRunId: input.syncRunId,
          targetEntityType: input.targetEntityType ?? null,
          targetEntityId: input.targetEntityId ?? null,
          processingStatus: input.processingStatus,
          errorCode: input.errorCode ?? null,
          errorMessage: input.errorMessage
            ? redactSensitiveText(input.errorMessage).slice(0, 2000)
            : null,
          warnings: input.warnings && input.warnings.length > 0 ? input.warnings : null,
          processedAt: sql`clock_timestamp()`,
        })),
      );
    }
  }

  /**
   * Looks up the latest `cloudshop_import_results` entry for a given raw_record_id.
   */
  public async getLatestImportResult(rawRecordId: string) {
    const rows = await this.database
      .select()
      .from(cloudshopImportResults)
      .where(eq(cloudshopImportResults.rawRecordId, rawRecordId))
      .orderBy(desc(cloudshopImportResults.processedAt), desc(cloudshopImportResults.id))
      .limit(1);

    return rows[0] ?? null;
  }
}
