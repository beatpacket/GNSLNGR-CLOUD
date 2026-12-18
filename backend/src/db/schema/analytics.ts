import { desc, sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { products } from './catalog.ts';
import { stockMovements, warehouses } from './inventory.ts';
import { backgroundJobs } from './jobs.ts';

export const analyticsCalcRuns = pgTable(
  'analytics_calc_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    metricFamily: text('metric_family').notNull(),
    formulaVersion: text('formula_version').notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    windowStart: date('window_start'),
    windowEnd: date('window_end'),
    storeTimezone: text('store_timezone').notNull(),
    sourceTables: jsonb('source_tables').notNull(),
    paramsSnapshot: jsonb('params_snapshot').notNull().default(sql`'{}'::jsonb`),
    exclusionsApplied: jsonb('exclusions_applied').notNull().default(sql`'[]'::jsonb`),
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id),
    backgroundJobId: uuid('background_job_id').references(() => backgroundJobs.id),
    historyDaysAvailable: integer('history_days_available').notNull().default(0),
    completenessPct: numeric('completeness_pct', { precision: 5, scale: 2 }),
    reliabilityStatus: text('reliability_status').notNull(),
    missingCostRowsCount: integer('missing_cost_rows_count').notNull().default(0),
    openDiscrepanciesCount: integer('open_discrepancies_count').notNull().default(0),
    limitationsNote: text('limitations_note'),
    status: text('status').notNull(),
    isPublished: boolean('is_published').notNull().default(false),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    requestSeq: bigserial('request_seq', { mode: 'number' }).notNull(),
    rowsProductMetrics: integer('rows_product_metrics').notNull().default(0),
    rowsSalesMetrics: integer('rows_sales_metrics').notNull().default(0),
    errorMessage: text('error_message'),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_analytics_calc_runs_family',
      sql`${table.metricFamily} IN ('daily_sales', 'abc_xyz', 'stock_forecast', 'seasonality', 'demand_dynamics', 'customer_metrics', 'product_relations')`,
    ),
    check(
      'chk_analytics_calc_runs_reliability',
      sql`${table.reliabilityStatus} IN ('reliable', 'partial_history', 'insufficient_data')`,
    ),
    check(
      'chk_analytics_calc_runs_status',
      sql`${table.status} IN ('queued', 'running', 'completed', 'failed')`,
    ),
    uniqueIndex('uq_analytics_calc_runs_published_family')
      .on(table.metricFamily)
      .where(sql`${table.isPublished} = true`),
    index('idx_analytics_calc_runs_family_started').on(table.metricFamily, desc(table.startedAt)),
    index('idx_analytics_calc_runs_request_seq').on(table.metricFamily, desc(table.requestSeq)),
    index('idx_analytics_calc_runs_status_queued').on(table.status, desc(table.queuedAt)),
  ],
);

export const analyticsDailyProductMetrics = pgTable(
  'analytics_daily_product_metrics',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    metricDate: date('metric_date').notNull(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    qtySold: numeric('qty_sold', { precision: 14, scale: 3 }).notNull().default('0'),
    revenue: numeric('revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    discounts: numeric('discounts', { precision: 14, scale: 2 }).notNull().default('0'),
    cogs: numeric('cogs', { precision: 14, scale: 2 }),
    grossProfit: numeric('gross_profit', { precision: 14, scale: 2 }),
    qtyReturned: numeric('qty_returned', { precision: 14, scale: 3 }).notNull().default('0'),
    returnsAmount: numeric('returns_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    netQty: numeric('net_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    netRevenue: numeric('net_revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    knownCostRevenue: numeric('known_cost_revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    missingCostRowsCount: integer('missing_cost_rows_count').notNull().default(0),
    checksCount: integer('checks_count').notNull().default(0),
    endOfDayStock: numeric('end_of_day_stock', { precision: 14, scale: 3 }),
    stockConfirmed: boolean('stock_confirmed').notNull().default(false),
    isOosDay: boolean('is_oos_day'),
    isExcludedFromAssortmentAnalytics: boolean('is_excluded_from_assortment_analytics')
      .notNull()
      .default(false),
    costCoveragePct: numeric('cost_coverage_pct', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id),
  },
  (table) => [
    unique('uq_analytics_daily_product_metrics_run_key').on(
      table.calcRunId,
      table.metricDate,
      table.warehouseId,
      table.productId,
    ),
    index('idx_analytics_daily_product_metrics_warehouse_date').on(
      table.warehouseId,
      desc(table.metricDate),
    ),
    index('idx_analytics_daily_product_metrics_product_date').on(
      table.productId,
      desc(table.metricDate),
    ),
    index('idx_analytics_daily_product_metrics_run_wh_date').on(
      table.calcRunId,
      table.warehouseId,
      desc(table.metricDate),
    ),
    index('idx_analytics_daily_product_metrics_run_prod_date').on(
      table.calcRunId,
      table.productId,
      desc(table.metricDate),
    ),
    index('idx_analytics_daily_product_metrics_run_assort_date').on(
      table.calcRunId,
      table.isExcludedFromAssortmentAnalytics,
      desc(table.metricDate),
    ),
  ],
);

export const analyticsDailySalesMetrics = pgTable(
  'analytics_daily_sales_metrics',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id),
    metricDate: date('metric_date').notNull(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    channel: text('channel').notNull(),
    checksCount: integer('checks_count').notNull().default(0),
    returnsCount: integer('returns_count').notNull().default(0),
    grossRevenue: numeric('gross_revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    returnsAmount: numeric('returns_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    netRevenue: numeric('net_revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    discounts: numeric('discounts', { precision: 14, scale: 2 }).notNull().default('0'),
    qtySold: numeric('qty_sold', { precision: 14, scale: 3 }).notNull().default('0'),
    qtyReturned: numeric('qty_returned', { precision: 14, scale: 3 }).notNull().default('0'),
    netQty: numeric('net_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    avgCheck: numeric('avg_check', { precision: 14, scale: 2 }),
    knownCostRevenue: numeric('known_cost_revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    knownCogs: numeric('known_cogs', { precision: 14, scale: 2 }),
    costCoveragePct: numeric('cost_coverage_pct', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    missingCostRowsCount: integer('missing_cost_rows_count').notNull().default(0),
    excludedDocumentsCount: integer('excluded_documents_count').notNull().default(0),
  },
  (table) => [
    unique('uq_analytics_daily_sales_metrics_run_key').on(
      table.calcRunId,
      table.metricDate,
      table.warehouseId,
      table.channel,
    ),
    index('idx_analytics_daily_sales_metrics_run_wh_date').on(
      table.calcRunId,
      table.warehouseId,
      desc(table.metricDate),
    ),
  ],
);

export const analyticsExcludedDocuments = pgTable(
  'analytics_excluded_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    exclusionLevel: text('exclusion_level').notNull(),
    stockMovementId: uuid('stock_movement_id').references(() => stockMovements.id),
    documentItemId: uuid('document_item_id'),
    documentId: uuid('document_id'),
    entityType: text('entity_type').notNull(),
    externalId: text('external_id'),
    exclusionScope: text('exclusion_scope').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    isActive: boolean('is_active').notNull().default(true),
    excludedByUserId: uuid('excluded_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedByUserId: uuid('revoked_by_user_id').references(() => users.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokeNote: text('revoke_note'),
  },
  (table) => [
    check(
      'chk_analytics_excluded_level',
      sql`${table.exclusionLevel} IN ('stock_movement', 'document_item', 'document')`,
    ),
    check(
      'chk_analytics_excluded_entity_type',
      sql`${table.entityType} IN ('stock_movement', 'sale', 'sale_item', 'return', 'return_item', 'purchase_receipt', 'stock_adjustment')`,
    ),
    check(
      'chk_analytics_excluded_scope',
      sql`${table.exclusionScope} IN ('stock_and_analytics', 'analytics_only')`,
    ),
    check(
      'chk_analytics_excluded_target',
      sql`(${table.exclusionLevel} = 'stock_movement' AND ${table.stockMovementId} IS NOT NULL) OR (${table.exclusionLevel} = 'document_item' AND ${table.documentItemId} IS NOT NULL) OR (${table.exclusionLevel} = 'document' AND ${table.documentId} IS NOT NULL)`,
    ),
    check(
      'chk_analytics_excluded_revoke_consistency',
      sql`(${table.isActive} = true AND ${table.revokedAt} IS NULL) OR (${table.isActive} = false AND ${table.revokedAt} IS NOT NULL)`,
    ),
    uniqueIndex('uq_analytics_excluded_active_sm')
      .on(table.stockMovementId)
      .where(sql`${table.isActive} = true AND ${table.exclusionLevel} = 'stock_movement'`),
    uniqueIndex('uq_analytics_excluded_active_item')
      .on(table.entityType, table.documentItemId)
      .where(sql`${table.isActive} = true AND ${table.exclusionLevel} = 'document_item'`),
    uniqueIndex('uq_analytics_excluded_active_doc')
      .on(table.entityType, table.documentId)
      .where(sql`${table.isActive} = true AND ${table.exclusionLevel} = 'document'`),
    index('idx_analytics_excluded_active_scope').on(
      table.isActive,
      table.exclusionScope,
      table.exclusionLevel,
    ),
  ],
);

export const internalNotes = pgTable(
  'internal_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    authorUserId: uuid('author_user_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_internal_notes_entity').on(table.entityType, table.entityId, desc(table.createdAt)),
  ],
);
