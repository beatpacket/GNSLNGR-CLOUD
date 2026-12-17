import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import {
  cloudshopRawRecords,
  syncCursors,
  syncRuns,
  systemSettings,
} from '../db/schema/index.ts';
import {
  type AppDatabase,
  db as defaultDb,
  pool as defaultPool,
} from '../infrastructure/database/pool.ts';
import { logger } from '../infrastructure/logging/logger.ts';
import { redactSensitiveText } from '../integrations/cloudshop/errors.ts';
import type {
  CloudShopCursorMeta,
  CloudShopRawRecordInsert,
  CloudShopSyncCursorRecord,
  CloudShopSyncRunRecord,
  CloudShopSyncRunStatus,
  CloudShopSyncType,
  RawBatchInsertResult,
} from '../integrations/cloudshop/raw-ingestion.types.ts';

const ADVISORY_LOCK_NAMESPACE = 'gunslinger_cloudshop_raw_ingest';
const RAW_INSERT_CHUNK_SIZE = 200;

export interface CloudShopSyncRepositoryOptions {
  database?: AppDatabase;
  pgPool?: Pool;
}

export type AdvisoryLockResult<T> =
  | { acquired: true; value: T }
  | { acquired: false };

/**
 * Data access layer for CloudShop Stage 1 raw ingestion.
 * Enforces append-only immutability on `cloudshop_raw_records` (zero UPDATE/DELETE queries)
 * and single-connection PostgreSQL session advisory locks per stream.
 */
export class CloudShopSyncRepository {
  private readonly database: AppDatabase;
  private readonly pgPool: Pool;

  constructor(options: CloudShopSyncRepositoryOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.pgPool = options.pgPool ?? defaultPool;
  }

  /**
   * Acquires a PostgreSQL session advisory lock for a specific stream using ONE dedicated
   * PoolClient connection, runs `fn`, and guarantees unlock on the exact same connection.
   */
  public async withStreamAdvisoryLock<T>(
    streamName: string,
    fn: () => Promise<T>,
  ): Promise<AdvisoryLockResult<T>> {
    const client = await this.pgPool.connect();
    let lockHeld = false;
    let destroyConnection = false;

    try {
      const lockRes = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1), hashtext($2)) AS acquired',
        [ADVISORY_LOCK_NAMESPACE, streamName],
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
            [ADVISORY_LOCK_NAMESPACE, streamName],
          );
          if (!unlockRes.rows[0]?.unlocked) {
            destroyConnection = true;
            logger.warn('CloudShop stream advisory lock was not held during unlock; discarding connection', {
              streamName,
            });
          }
        } catch (unlockError) {
          destroyConnection = true;
          logger.error('Failed to release CloudShop stream advisory lock; destroying connection', {
            streamName,
            error: unlockError,
          });
        }
      }
      client.release(destroyConnection);
    }
  }

  public async isCloudShopSyncEnabled(): Promise<boolean> {
    const rows = await this.database
      .select({ value: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, 'cloudshop_sync_enabled'))
      .limit(1);

    return rows[0]?.value === true;
  }

  public async createSyncRun(input: {
    syncType: CloudShopSyncType;
    periodStart?: Date | null;
    periodEnd?: Date | null;
  }): Promise<CloudShopSyncRunRecord> {
    const inserted = await this.database
      .insert(syncRuns)
      .values({
        integration: 'cloudshop',
        syncType: input.syncType,
        status: 'running',
        periodStart: input.periodStart ?? null,
        periodEnd: input.periodEnd ?? null,
        recordsFetched: 0,
        recordsUpserted: 0,
        recordsFailed: 0,
      })
      .returning();

    const row = inserted[0]!;
    return {
      id: row.id,
      integration: row.integration,
      syncType: row.syncType as CloudShopSyncType,
      status: row.status as CloudShopSyncRunStatus,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      recordsFetched: row.recordsFetched,
      recordsUpserted: row.recordsUpserted,
      recordsFailed: row.recordsFailed,
      errorSummary: row.errorSummary,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
    };
  }

  public async updateSyncRunProgress(
    runId: string,
    counters: {
      recordsFetched: number;
      recordsUpserted: number;
      recordsFailed: number;
    },
  ): Promise<void> {
    await this.database
      .update(syncRuns)
      .set({
        recordsFetched: counters.recordsFetched,
        recordsUpserted: counters.recordsUpserted,
        recordsFailed: counters.recordsFailed,
      })
      .where(eq(syncRuns.id, runId));
  }

  public async finishSyncRun(
    runId: string,
    input: {
      status: Exclude<CloudShopSyncRunStatus, 'running'>;
      recordsFetched: number;
      recordsUpserted: number;
      recordsFailed: number;
      errorSummary?: string | null;
    },
  ): Promise<void> {
    const safeSummary = input.errorSummary
      ? redactSensitiveText(input.errorSummary).slice(0, 2000)
      : null;

    await this.database
      .update(syncRuns)
      .set({
        status: input.status,
        recordsFetched: input.recordsFetched,
        recordsUpserted: input.recordsUpserted,
        recordsFailed: input.recordsFailed,
        errorSummary: safeSummary,
        finishedAt: new Date(),
      })
      .where(eq(syncRuns.id, runId));
  }

  /**
   * Closes a specific orphaned 'running' sync_run (identified via the locked stream's cursor_meta)
   * without affecting other streams that share the same sync_type.
   */
  public async failSpecificSyncRunIfRunning(
    runId: string,
    reason = 'Interrupted by process restart before completion',
  ): Promise<boolean> {
    const updated = await this.database
      .update(syncRuns)
      .set({
        status: 'failed',
        errorSummary: redactSensitiveText(reason).slice(0, 2000),
        finishedAt: new Date(),
      })
      .where(
        and(
          eq(syncRuns.id, runId),
          eq(syncRuns.integration, 'cloudshop'),
          eq(syncRuns.status, 'running'),
        ),
      )
      .returning({ id: syncRuns.id });

    return updated.length > 0;
  }

  /**
   * Closes orphaned 'running' sync_runs for the given sync types (left behind by an abrupt crash).
   * Must only be called when no other stream sharing those syncTypes can be active.
   */
  public async failOrphanedSyncRuns(
    syncTypes: CloudShopSyncType[],
    reason = 'Interrupted by process restart before completion',
  ): Promise<number> {
    if (syncTypes.length === 0) return 0;

    const updated = await this.database
      .update(syncRuns)
      .set({
        status: 'failed',
        errorSummary: redactSensitiveText(reason).slice(0, 2000),
        finishedAt: new Date(),
      })
      .where(
        and(
          eq(syncRuns.integration, 'cloudshop'),
          eq(syncRuns.status, 'running'),
          inArray(syncRuns.syncType, syncTypes),
        ),
      )
      .returning({ id: syncRuns.id });

    return updated.length;
  }

  public async getSyncCursor(streamName: string): Promise<CloudShopSyncCursorRecord | null> {
    const rows = await this.database
      .select()
      .from(syncCursors)
      .where(and(eq(syncCursors.integration, 'cloudshop'), eq(syncCursors.streamName, streamName)))
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    return {
      id: row.id,
      integration: row.integration,
      streamName: row.streamName,
      lastSyncedAt: row.lastSyncedAt,
      historyBackfillUntil: row.historyBackfillUntil,
      cursorMeta:
        row.cursorMeta && typeof row.cursorMeta === 'object' && !Array.isArray(row.cursorMeta)
          ? (row.cursorMeta as CloudShopCursorMeta)
          : null,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * Upserts a CloudShop stream cursor. Only overwrites `lastSyncedAt` or `historyBackfillUntil`
   * when explicitly passed (not `undefined`), preserving previously confirmed boundaries during
   * intermediate checkpoint saves.
   */
  public async upsertSyncCursor(input: {
    streamName: string;
    lastSyncedAt?: Date | null;
    historyBackfillUntil?: Date | null;
    cursorMeta?: CloudShopCursorMeta | null;
  }): Promise<CloudShopSyncCursorRecord> {
    const existing = await this.getSyncCursor(input.streamName);
    const nextLastSyncedAt =
      input.lastSyncedAt !== undefined ? input.lastSyncedAt : (existing?.lastSyncedAt ?? null);
    const nextHistoryBackfillUntil =
      input.historyBackfillUntil !== undefined
        ? input.historyBackfillUntil
        : (existing?.historyBackfillUntil ?? null);
    const nextMeta =
      input.cursorMeta !== undefined ? input.cursorMeta : (existing?.cursorMeta ?? null);

    const now = new Date();
    const res = await this.database
      .insert(syncCursors)
      .values({
        integration: 'cloudshop',
        streamName: input.streamName,
        lastSyncedAt: nextLastSyncedAt,
        historyBackfillUntil: nextHistoryBackfillUntil,
        cursorMeta: nextMeta,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [syncCursors.integration, syncCursors.streamName],
        set: {
          lastSyncedAt: nextLastSyncedAt,
          historyBackfillUntil: nextHistoryBackfillUntil,
          cursorMeta: nextMeta,
          updatedAt: now,
        },
      })
      .returning();

    const row = res[0]!;
    return {
      id: row.id,
      integration: row.integration,
      streamName: row.streamName,
      lastSyncedAt: row.lastSyncedAt,
      historyBackfillUntil: row.historyBackfillUntil,
      cursorMeta:
        row.cursorMeta && typeof row.cursorMeta === 'object' && !Array.isArray(row.cursorMeta)
          ? (row.cursorMeta as CloudShopCursorMeta)
          : null,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * Append-only idempotent batch insert into `cloudshop_raw_records`.
   * Identical `(source, entity_type, external_id, payload_hash)` tuples are ignored (`ON CONFLICT DO NOTHING`);
   * modified payloads with a new `payload_hash` are stored alongside previous versions.
   */
  public async insertRawRecordsBatch(
    records: CloudShopRawRecordInsert[],
  ): Promise<RawBatchInsertResult> {
    if (records.length === 0) {
      return { attempted: 0, inserted: 0, unchanged: 0 };
    }

    // Deduplicate identical versions within the same batch to avoid unnecessary conflict work
    const uniqueRecords: CloudShopRawRecordInsert[] = [];
    const seen = new Set<string>();
    for (const rec of records) {
      const dedupKey = `${rec.entityType}:${rec.externalId}:${rec.payloadHash}`;
      if (!seen.has(dedupKey)) {
        seen.add(dedupKey);
        uniqueRecords.push(rec);
      }
    }

    let insertedCount = 0;

    for (let i = 0; i < uniqueRecords.length; i += RAW_INSERT_CHUNK_SIZE) {
      const chunk = uniqueRecords.slice(i, i + RAW_INSERT_CHUNK_SIZE);
      const insertedRows = await this.database
        .insert(cloudshopRawRecords)
        .values(
          chunk.map((rec) => ({
            source: 'cloudshop',
            entityType: rec.entityType,
            externalId: rec.externalId,
            payloadHash: rec.payloadHash,
            rawPayload: rec.rawPayload,
            externalUpdatedAt: rec.externalUpdatedAt,
            syncRunId: rec.syncRunId,
          })),
        )
        .onConflictDoNothing({
          target: [
            cloudshopRawRecords.source,
            cloudshopRawRecords.entityType,
            cloudshopRawRecords.externalId,
            cloudshopRawRecords.payloadHash,
          ],
        })
        .returning({ id: cloudshopRawRecords.id });

      insertedCount += insertedRows.length;
    }

    return {
      attempted: records.length,
      inserted: insertedCount,
      unchanged: Math.max(0, records.length - insertedCount),
    };
  }

  /**
   * Helper for tests/diagnostics: returns count of raw records by entity_type (read-only).
   */
  public async countRawRecordsByEntityType(entityType?: string): Promise<number> {
    const res = entityType
      ? await this.database.execute<{ cnt: string }>(
          sql`SELECT count(*)::text AS cnt FROM cloudshop_raw_records WHERE source = 'cloudshop' AND entity_type = ${entityType}`,
        )
      : await this.database.execute<{ cnt: string }>(
          sql`SELECT count(*)::text AS cnt FROM cloudshop_raw_records WHERE source = 'cloudshop'`,
        );

    return Number.parseInt(res.rows[0]?.cnt ?? '0', 10) || 0;
  }
}
