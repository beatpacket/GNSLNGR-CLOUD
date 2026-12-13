import { desc, sql } from 'drizzle-orm';
import {
  char,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const syncRuns = pgTable(
  'sync_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    integration: text('integration').notNull(),
    syncType: text('sync_type').notNull(),
    status: text('status').notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }),
    periodEnd: timestamp('period_end', { withTimezone: true }),
    recordsFetched: integer('records_fetched').notNull().default(0),
    recordsUpserted: integer('records_upserted').notNull().default(0),
    recordsFailed: integer('records_failed').notNull().default(0),
    errorSummary: text('error_summary'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    check('chk_sync_runs_integration', sql`${table.integration} IN ('cloudshop', 'storefront')`),
    check(
      'chk_sync_runs_sync_type',
      sql`${table.syncType} IN ('initial_catalog', 'products_incremental', 'products_deleted', 'sales_history', 'sales_incremental', 'purchases', 'returns', 'changes', 'customers', 'reconcile')`,
    ),
    check(
      'chk_sync_runs_status',
      sql`${table.status} IN ('running', 'completed', 'partial_error', 'failed')`,
    ),
    check(
      'chk_sync_runs_counts',
      sql`${table.recordsFetched} >= 0 AND ${table.recordsUpserted} >= 0 AND ${table.recordsFailed} >= 0`,
    ),
    index('idx_sync_runs_lookup').on(table.integration, table.syncType, desc(table.startedAt)),
  ],
);

export const syncCursors = pgTable(
  'sync_cursors',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    integration: text('integration').notNull(),
    streamName: text('stream_name').notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    historyBackfillUntil: timestamp('history_backfill_until', { withTimezone: true }),
    cursorMeta: jsonb('cursor_meta'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_sync_cursors_integration_stream').on(table.integration, table.streamName),
  ],
);

export const cloudshopRawRecords = pgTable(
  'cloudshop_raw_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    source: text('source').notNull().default('cloudshop'),
    entityType: text('entity_type').notNull(),
    externalId: text('external_id').notNull(),
    payloadHash: char('payload_hash', { length: 64 }).notNull(),
    rawPayload: jsonb('raw_payload').notNull(),
    externalUpdatedAt: timestamp('external_updated_at', { withTimezone: true }),
    syncRunId: uuid('sync_run_id')
      .notNull()
      .references(() => syncRuns.id),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_cloudshop_raw_records_entity_type',
      sql`${table.entityType} IN ('store', 'category', 'product', 'product_deleted', 'sale', 'purchase', 'return_sale', 'return_purchase', 'stock_change', 'customer')`,
    ),
    unique('uq_cloudshop_raw_records_dedup').on(
      table.source,
      table.entityType,
      table.externalId,
      table.payloadHash,
    ),
    index('idx_cloudshop_raw_records_entity').on(
      table.entityType,
      table.externalId,
      desc(table.receivedAt),
    ),
  ],
);

export const cloudshopImportResults = pgTable(
  'cloudshop_import_results',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    rawRecordId: uuid('raw_record_id')
      .notNull()
      .references(() => cloudshopRawRecords.id),
    syncRunId: uuid('sync_run_id')
      .notNull()
      .references(() => syncRuns.id),
    targetEntityType: text('target_entity_type'),
    targetEntityId: uuid('target_entity_id'),
    processingStatus: text('processing_status').notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    warnings: jsonb('warnings'),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_cloudshop_import_results_status',
      sql`${table.processingStatus} IN ('processed', 'skipped_unchanged', 'warning', 'failed')`,
    ),
    index('idx_cloudshop_import_results_run_status').on(table.syncRunId, table.processingStatus),
    index('idx_cloudshop_import_results_issues')
      .on(table.processingStatus, desc(table.processedAt))
      .where(sql`${table.processingStatus} IN ('failed', 'warning')`),
  ],
);
