import { desc, sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { categories, products } from './catalog.ts';
import { customers } from './customers.ts';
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

export const productStrategicRoleHistory = pgTable(
  'product_strategic_role_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    oldRole: text('old_role').notNull(),
    newRole: text('new_role').notNull(),
    changeSource: text('change_source').notNull(),
    suggestedRole: text('suggested_role'),
    reasonCode: text('reason_code').notNull(),
    comment: text('comment'),
    changedByUserId: uuid('changed_by_user_id')
      .notNull()
      .references(() => users.id),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_product_strategic_role_history_old',
      sql`${table.oldRole} IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')`,
    ),
    check(
      'chk_product_strategic_role_history_new',
      sql`${table.newRole} IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')`,
    ),
    check(
      'chk_product_strategic_role_history_suggested',
      sql`${table.suggestedRole} IS NULL OR ${table.suggestedRole} IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')`,
    ),
    check(
      'chk_product_strategic_role_history_source',
      sql`${table.changeSource} IN ('manual_expert', 'algorithm_suggestion_accepted')`,
    ),
    index('idx_product_strategic_role_history_prod_time').on(
      table.productId,
      desc(table.changedAt),
    ),
  ],
);

export const analyticsAssortmentSnapshots = pgTable(
  'analytics_assortment_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id, { onDelete: 'cascade' }),
    snapshotDate: date('snapshot_date').notNull(),
    windowStart: date('window_start').notNull(),
    windowEnd: date('window_end').notNull(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    isActiveAtSnapshot: boolean('is_active_at_snapshot').notNull().default(true),
    isExcludedFromAssortmentAnalytics: boolean('is_excluded_from_assortment_analytics')
      .notNull()
      .default(false),
    grossRevenue: numeric('gross_revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    returnsAmount: numeric('returns_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    netRevenue: numeric('net_revenue', { precision: 14, scale: 2 }).notNull().default('0'),
    revenueSharePct: numeric('revenue_share_pct', { precision: 7, scale: 4 })
      .notNull()
      .default('0'),
    cumulativeRevenueSharePct: numeric('cumulative_revenue_share_pct', { precision: 7, scale: 4 })
      .notNull()
      .default('0'),
    qtySold: numeric('qty_sold', { precision: 14, scale: 3 }).notNull().default('0'),
    qtyReturned: numeric('qty_returned', { precision: 14, scale: 3 }).notNull().default('0'),
    netQty: numeric('net_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    knownCostRevenue: numeric('known_cost_revenue', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),
    knownCogs: numeric('known_cogs', { precision: 14, scale: 2 }),
    knownGrossProfit: numeric('known_gross_profit', { precision: 14, scale: 2 }),
    costCoveragePct: numeric('cost_coverage_pct', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    abcRevenueClass: char('abc_revenue_class', { length: 1 }),
    abcProfitClass: char('abc_profit_class', { length: 1 }),
    xyzClass: char('xyz_class', { length: 1 }),
    xyzReason: text('xyz_reason').notNull(),
    cvOosAdjusted: numeric('cv_oos_adjusted', { precision: 10, scale: 4 }),
    adi: numeric('adi', { precision: 10, scale: 4 }),
    cv2: numeric('cv2', { precision: 10, scale: 4 }),
    zeroRate: numeric('zero_rate', { precision: 6, scale: 4 }).notNull().default('1'),
    demandPattern: text('demand_pattern').notNull(),
    demandSegment: text('demand_segment').notNull(),
    validMonthsCount: smallint('valid_months_count').notNull().default(0),
    activeMonthsCount: smallint('active_months_count').notNull().default(0),
    activeValidMonthsCount: smallint('active_valid_months_count').notNull().default(0),
    inStockDaysInWindow: smallint('in_stock_days_in_window'),
    totalDaysInWindow: smallint('total_days_in_window').notNull().default(365),
    totalChecksCount: integer('total_checks_count').notNull().default(0),
    multiItemChecksCount: integer('multi_item_checks_count').notNull().default(0),
    multiItemChecksShare: numeric('multi_item_checks_share', { precision: 6, scale: 4 })
      .notNull()
      .default('0'),
    totalChecksSharePct: numeric('total_checks_share_pct', { precision: 7, scale: 4 })
      .notNull()
      .default('0'),
    strategicRole: text('strategic_role').notNull().default('standard'),
    isProtectedRole: boolean('is_protected_role').notNull().default(false),
    suggestedStrategicRole: text('suggested_strategic_role'),
    suggestedRoleReason: text('suggested_role_reason'),
    reliabilityStatus: text('reliability_status').notNull(),
    metricsBreakdown: jsonb('metrics_breakdown').notNull().default(sql`'{}'::jsonb`),
    stockHealth: text('stock_health'),
    healthReasonCode: text('health_reason_code'),
    healthReasonDetails: jsonb('health_reason_details').notNull().default(sql`'{}'::jsonb`),
    isNewArrivalProtected: boolean('is_new_arrival_protected').notNull().default(false),
    currentPhysicalQty: numeric('current_physical_qty', { precision: 14, scale: 3 }),
    currentReservedQty: numeric('current_reserved_qty', { precision: 14, scale: 3 }),
    currentAvailableQty: numeric('current_available_qty', { precision: 14, scale: 3 }),
    stockSyncStatus: text('stock_sync_status'),
    inStockDays: integer('in_stock_days'),
    oosDays: integer('oos_days'),
    unknownStockDays: integer('unknown_stock_days'),
    inStockRatio: numeric('in_stock_ratio', { precision: 6, scale: 4 }),
    avgDailySalesOos: numeric('avg_daily_sales_oos', { precision: 14, scale: 4 }),
    avgConfirmedStock: numeric('avg_confirmed_stock', { precision: 14, scale: 3 }),
    daysOfStockLeft: numeric('days_of_stock_left', { precision: 10, scale: 2 }),
    monthsOfStockCoverage: numeric('months_of_stock_coverage', { precision: 10, scale: 2 }),
    turnoverDays: numeric('turnover_days', { precision: 10, scale: 2 }),
    lastSaleDate: date('last_sale_date'),
    lastMovementDate: date('last_movement_date'),
    lastInflowDate: date('last_inflow_date'),
    daysWithoutSales: integer('days_without_sales'),
    daysWithoutMovements: integer('days_without_movements'),
    daysSinceLastInflow: integer('days_since_last_inflow'),
    sold180dQty: numeric('sold_180d_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    stockValuePurchase: numeric('stock_value_purchase', { precision: 14, scale: 2 }),
    stockValuePurchaseSource: text('stock_value_purchase_source'),
    stockValueRetail: numeric('stock_value_retail', { precision: 14, scale: 2 }),
    // Stage 2B.4.4 dual-contour margin & inventory economics columns
    knownCostQty: numeric('known_cost_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    qtyCostCoveragePct: numeric('qty_cost_coverage_pct', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    factualMarginPct: numeric('factual_margin_pct', { precision: 8, scale: 2 }),
    factualMarkupPct: numeric('factual_markup_pct', { precision: 8, scale: 2 }),
    factualMarginReliability: text('factual_margin_reliability'),
    estimatedCoveredRevenue: numeric('estimated_covered_revenue', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),
    estimatedCoveredQty: numeric('estimated_covered_qty', { precision: 14, scale: 3 })
      .notNull()
      .default('0'),
    estimatedCogsByPurchase: numeric('estimated_cogs_by_purchase', { precision: 14, scale: 2 }),
    estimatedReturnsCogs: numeric('estimated_returns_cogs', { precision: 14, scale: 2 }),
    estimatedGrossProfitByPurchase: numeric('estimated_gross_profit_by_purchase', {
      precision: 14,
      scale: 2,
    }),
    estimatedCostCoveragePct: numeric('estimated_cost_coverage_pct', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    estimatedQtyCostCoveragePct: numeric('estimated_qty_cost_coverage_pct', {
      precision: 5,
      scale: 2,
    })
      .notNull()
      .default('0'),
    estimatedMarginPct: numeric('estimated_margin_pct', { precision: 8, scale: 2 }),
    estimatedMarkupPct: numeric('estimated_markup_pct', { precision: 8, scale: 2 }),
    estimatedMarginTag: text('estimated_margin_tag'),
    estimatedMarginReliability: text('estimated_margin_reliability'),
    gmroiFactual: numeric('gmroi_factual', { precision: 10, scale: 2 }),
    gmroiEstimated: numeric('gmroi_estimated', { precision: 10, scale: 2 }),
  },
  (table) => [
    unique('uq_analytics_assortment_snapshots_run_key').on(
      table.calcRunId,
      table.warehouseId,
      table.productId,
    ),
    check(
      'chk_analytics_assortment_abc_rev',
      sql`${table.abcRevenueClass} IS NULL OR ${table.abcRevenueClass} IN ('A', 'B', 'C')`,
    ),
    check(
      'chk_analytics_assortment_abc_profit',
      sql`${table.abcProfitClass} IS NULL OR ${table.abcProfitClass} IN ('A', 'B', 'C')`,
    ),
    check(
      'chk_analytics_assortment_xyz',
      sql`${table.xyzClass} IS NULL OR ${table.xyzClass} IN ('X', 'Y', 'Z')`,
    ),
    check(
      'chk_analytics_assortment_pattern',
      sql`${table.demandPattern} IN ('smooth', 'erratic', 'intermittent', 'lumpy', 'ultra_rare', 'no_sales')`,
    ),
    check(
      'chk_analytics_assortment_segment',
      sql`${table.demandSegment} IN ('S0', 'S1', 'S2', 'S3', 'S4')`,
    ),
    check(
      'chk_analytics_assortment_role',
      sql`${table.strategicRole} IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')`,
    ),
    check(
      'chk_analytics_assortment_suggested_role',
      sql`${table.suggestedStrategicRole} IS NULL OR ${table.suggestedStrategicRole} IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')`,
    ),
    check(
      'chk_analytics_assortment_reliability',
      sql`${table.reliabilityStatus} IN ('reliable', 'partial_history', 'insufficient_data')`,
    ),
    check(
      'chk_analytics_assortment_stock_health',
      sql`${table.stockHealth} IS NULL OR ${table.stockHealth} IN ('insufficient_data', 'deficit', 'low', 'optimal', 'excess', 'slow_moving', 'dead_stock')`,
    ),
    check(
      'chk_analytics_assortment_stock_val_source',
      sql`${table.stockValuePurchaseSource} IS NULL OR ${table.stockValuePurchaseSource} IN ('products.last_purchase_price', 'products.last_cost', 'missing')`,
    ),
    index('idx_analytics_assortment_run_abc_xyz').on(
      table.calcRunId,
      table.abcRevenueClass,
      table.xyzClass,
    ),
    index('idx_analytics_assortment_run_role').on(table.calcRunId, table.strategicRole),
    index('idx_analytics_assortment_run_pattern').on(table.calcRunId, table.demandPattern),
    index('idx_analytics_assortment_run_product').on(table.calcRunId, table.productId),
    check(
      'chk_analytics_assortment_factual_margin_rel',
      sql`${table.factualMarginReliability} IS NULL OR ${table.factualMarginReliability} IN ('reliable', 'partial', 'insufficient_data')`,
    ),
    check(
      'chk_analytics_assortment_estimated_margin_tag',
      sql`${table.estimatedMarginTag} IS NULL OR ${table.estimatedMarginTag} = 'estimated_not_accounting'`,
    ),
    check(
      'chk_analytics_assortment_estimated_margin_rel',
      sql`${table.estimatedMarginReliability} IS NULL OR ${table.estimatedMarginReliability} IN ('estimated', 'insufficient_data')`,
    ),
    index('idx_analytics_assortment_run_stock_health').on(table.calcRunId, table.stockHealth),
    index('idx_analytics_assortment_run_health_reason').on(table.calcRunId, table.healthReasonCode),
    index('idx_analytics_assortment_run_factual_rel').on(
      table.calcRunId,
      table.factualMarginReliability,
    ),
    index('idx_analytics_assortment_run_est_rel').on(
      table.calcRunId,
      table.estimatedMarginReliability,
    ),
  ],
);

export const analyticsBasketPairs = pgTable(
  'analytics_basket_pairs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id, { onDelete: 'cascade' }),
    windowStart: date('window_start').notNull(),
    windowEnd: date('window_end').notNull(),
    anchorProductId: uuid('anchor_product_id')
      .notNull()
      .references(() => products.id),
    companionProductId: uuid('companion_product_id')
      .notNull()
      .references(() => products.id),
    coPurchaseChecksCount: integer('co_purchase_checks_count').notNull(),
    anchorChecksCount: integer('anchor_checks_count').notNull(),
    companionChecksCount: integer('companion_checks_count').notNull(),
    totalBasketChecksCount: integer('total_basket_checks_count').notNull(),
    support: numeric('support', { precision: 10, scale: 6 }).notNull(),
    confidence: numeric('confidence', { precision: 10, scale: 6 }).notNull(),
    reverseConfidence: numeric('reverse_confidence', { precision: 10, scale: 6 }).notNull(),
    lift: numeric('lift', { precision: 12, scale: 4 }).notNull(),
    companionRevenueTotal: numeric('companion_revenue_total', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),
    avgCompanionRevenuePerAnchor: numeric('avg_companion_revenue_per_anchor', {
      precision: 14,
      scale: 2,
    })
      .notNull()
      .default('0'),
    anchorInStockNow: boolean('anchor_in_stock_now'),
    companionInStockNow: boolean('companion_in_stock_now'),
    companionCurrentQty: numeric('companion_current_qty', { precision: 14, scale: 3 }),
    relationNature: text('relation_nature').notNull().default('stat_bought_together'),
    lowSupportFlag: boolean('low_support_flag').notNull().default(false),
  },
  (table) => [
    unique('uq_analytics_basket_pairs_run_key').on(
      table.calcRunId,
      table.anchorProductId,
      table.companionProductId,
    ),
    check(
      'chk_analytics_basket_distinct_products',
      sql`${table.anchorProductId} <> ${table.companionProductId}`,
    ),
    check(
      'chk_analytics_basket_relation_nature',
      sql`${table.relationNature} = 'stat_bought_together'`,
    ),
    check(
      'chk_analytics_basket_positive_counts',
      sql`${table.coPurchaseChecksCount} > 0 AND ${table.anchorChecksCount} >= ${table.coPurchaseChecksCount} AND ${table.companionChecksCount} >= ${table.coPurchaseChecksCount}`,
    ),
    index('idx_analytics_basket_pairs_run_anchor').on(
      table.calcRunId,
      table.anchorProductId,
      desc(table.coPurchaseChecksCount),
    ),
    index('idx_analytics_basket_pairs_run_companion').on(
      table.calcRunId,
      table.companionProductId,
    ),
    index('idx_analytics_basket_pairs_run_oos_lift').on(
      table.calcRunId,
      table.companionInStockNow,
      desc(table.lift),
    ),
  ],
);

export const customerMetrics = pgTable(
  'customer_metrics',
  {
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    firstPurchaseAt: timestamp('first_purchase_at', { withTimezone: true }),
    lastPurchaseAt: timestamp('last_purchase_at', { withTimezone: true }),
    recencyDays: integer('recency_days'),
    purchasesCount: integer('purchases_count').notNull().default(0),
    grossSpent: numeric('gross_spent', { precision: 14, scale: 2 }).notNull().default('0'),
    returnsCount: integer('returns_count').notNull().default(0),
    returnsAmount: numeric('returns_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    netSpent: numeric('net_spent', { precision: 14, scale: 2 }).notNull().default('0'),
    avgCheck: numeric('avg_check', { precision: 14, scale: 2 }),
    rScore: smallint('r_score'),
    fScore: smallint('f_score'),
    mScore: smallint('m_score'),
    rfmSegment: text('rfm_segment'),
    reliabilityStatus: text('reliability_status').notNull(),
    limitationsNote: text('limitations_note'),
  },
  (table) => [
    primaryKey({ columns: [table.calcRunId, table.customerId] }),
    check(
      'chk_customer_metrics_rfm_segment',
      sql`${table.rfmSegment} IS NULL OR ${table.rfmSegment} IN ('valuable', 'loyal', 'new', 'one_time', 'inactive', 'lost')`,
    ),
    check(
      'chk_customer_metrics_reliability',
      sql`${table.reliabilityStatus} IN ('reliable', 'partial_history', 'insufficient_data')`,
    ),
    check(
      'chk_customer_metrics_scores',
      sql`(${table.rScore} IS NULL OR (${table.rScore} BETWEEN 1 AND 5)) AND (${table.fScore} IS NULL OR (${table.fScore} BETWEEN 1 AND 5)) AND (${table.mScore} IS NULL OR (${table.mScore} BETWEEN 1 AND 5))`,
    ),
    check(
      'chk_customer_metrics_f0_nulls',
      sql`${table.purchasesCount} > 0 OR (${table.rfmSegment} IS NULL AND ${table.avgCheck} IS NULL AND ${table.rScore} IS NULL AND ${table.fScore} IS NULL AND ${table.mScore} IS NULL)`,
    ),
    index('idx_customer_metrics_run_segment').on(table.calcRunId, table.rfmSegment),
    index('idx_customer_metrics_run_net_spent').on(table.calcRunId, desc(table.netSpent)),
    index('idx_customer_metrics_run_recency').on(table.calcRunId, table.recencyDays),
  ],
);

export const analyticsDemandForecasts = pgTable(
  'analytics_demand_forecasts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id, { onDelete: 'cascade' }),
    entityLevel: text('entity_level').notNull(),
    entityId: text('entity_id').notNull(),
    horizonMonths: smallint('horizon_months').notNull(),
    demandSegment: text('demand_segment'),
    modelRecommended: text('model_recommended'),
    modelUsed: text('model_used'),
    modelOverriddenByExpert: boolean('model_overridden_by_expert').notNull().default(false),
    modelOverrideReason: text('model_override_reason'),
    fallbackTriggered: boolean('fallback_triggered').notNull().default(false),
    fallbackReason: text('fallback_reason'),
    pointForecastQty: numeric('point_forecast_qty', { precision: 14, scale: 3 }),
    baselineForecastQty: numeric('baseline_forecast_qty', { precision: 14, scale: 3 }),
    baselineModel: text('baseline_model'),
    q80Qty: numeric('q80_qty', { precision: 14, scale: 3 }),
    q90Qty: numeric('q90_qty', { precision: 14, scale: 3 }),
    q95Qty: numeric('q95_qty', { precision: 14, scale: 3 }),
    backtestWape: numeric('backtest_wape', { precision: 10, scale: 4 }),
    backtestMase: numeric('backtest_mase', { precision: 10, scale: 4 }),
    backtestBias: numeric('backtest_bias', { precision: 10, scale: 4 }),
    backtestPinball: numeric('backtest_pinball', { precision: 10, scale: 4 }),
    alternativesComparisonJson: jsonb('alternatives_comparison_json')
      .notNull()
      .default(sql`'[]'::jsonb`),
    reliabilityStatus: text('reliability_status').notNull(),
    explanationJson: jsonb('explanation_json').notNull().default(sql`'{}'::jsonb`),
    ropBlocked: boolean('rop_blocked').notNull().default(false),
    ropBlockReason: text('rop_block_reason'),
    assumedLeadTime: boolean('assumed_lead_time').notNull().default(true),
    serviceLevelTarget: numeric('service_level_target', { precision: 4, scale: 2 }),
    serviceLevelQuantile: text('service_level_quantile'),
    serviceLevelReason: text('service_level_reason'),
    safetyStockQty: numeric('safety_stock_qty', { precision: 14, scale: 3 }),
    reorderPointQty: numeric('reorder_point_qty', { precision: 14, scale: 3 }),
    recommendedReorderQty: numeric('recommended_reorder_qty', { precision: 14, scale: 3 }),
    ropScenariosJson: jsonb('rop_scenarios_json').notNull().default(sql`'[]'::jsonb`),
    recommendationType: text('recommendation_type'),
    recommendationPriority: smallint('recommendation_priority').notNull().default(100),
    recommendationCardJson: jsonb('recommendation_card_json'),
    bootstrapSeed: integer('bootstrap_seed'),
    bootstrapAlgorithmVersion: text('bootstrap_algorithm_version'),
    historyMonthsUsed: smallint('history_months_used').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_analytics_demand_forecasts_run_key').on(
      table.calcRunId,
      table.entityLevel,
      table.entityId,
      table.horizonMonths,
    ),
    index('idx_analytics_demand_forecasts_run_level_h').on(
      table.calcRunId,
      table.entityLevel,
      table.horizonMonths,
    ),
    index('idx_analytics_demand_forecasts_run_rec').on(
      table.calcRunId,
      table.recommendationType,
      table.recommendationPriority,
    ),
    index('idx_analytics_demand_forecasts_run_entity').on(table.calcRunId, table.entityId),
    index('idx_analytics_demand_forecasts_run_model').on(table.calcRunId, table.modelUsed),
  ],
);

export const analyticsForecastModelOverrides = pgTable(
  'analytics_forecast_model_overrides',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    entityLevel: text('entity_level').notNull(),
    entityId: text('entity_id').notNull(),
    horizonMonths: smallint('horizon_months').notNull(),
    previousModel: text('previous_model'),
    overrideModel: text('override_model').notNull(),
    reason: text('reason').notNull(),
    overriddenByUserId: uuid('overridden_by_user_id')
      .notNull()
      .references(() => users.id),
    overriddenAt: timestamp('overridden_at', { withTimezone: true }).notNull().defaultNow(),
    isActive: boolean('is_active').notNull().default(true),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_active_forecast_model_override')
      .on(table.entityLevel, table.entityId, table.horizonMonths)
      .where(sql`${table.isActive} = true`),
    index('idx_forecast_model_override_entity').on(
      table.entityLevel,
      table.entityId,
      desc(table.overriddenAt),
    ),
  ],
);

export const analyticsRecommendationFeedback = pgTable(
  'analytics_recommendation_feedback',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id, { onDelete: 'cascade' }),
    forecastId: uuid('forecast_id').references(() => analyticsDemandForecasts.id, {
      onDelete: 'set null',
    }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    recType: text('rec_type').notNull(),
    recommendedActionJson: jsonb('recommended_action_json').notNull(),
    expertDecision: text('expert_decision').notNull(),
    expertQty: numeric('expert_qty', { precision: 14, scale: 3 }),
    reasonCode: text('reason_code').notNull(),
    comment: text('comment'),
    decidedByUserId: uuid('decided_by_user_id')
      .notNull()
      .references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    postEvalJson: jsonb('post_eval_json'),
  },
  (table) => [
    index('idx_rec_feedback_run_product').on(
      table.calcRunId,
      table.productId,
      desc(table.decidedAt),
    ),
    index('idx_rec_feedback_product_time').on(table.productId, desc(table.decidedAt)),
    index('idx_rec_feedback_forecast').on(table.forecastId),
  ],
);

export const unmetDemandEntries = pgTable(
  'unmet_demand_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'set null' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    freeTextQuery: text('free_text_query'),
    requestedQty: numeric('requested_qty', { precision: 14, scale: 3 }),
    reasonCode: text('reason_code'),
    analogOutcome: text('analog_outcome'),
    offeredProductId: uuid('offered_product_id').references(() => products.id, {
      onDelete: 'set null',
    }),
    channel: text('channel'),
    comment: text('comment'),
    estimatedUnitPrice: numeric('estimated_unit_price', { precision: 14, scale: 2 }),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_unmet_demand_requested_qty_positive',
      sql`${table.requestedQty} IS NULL OR ${table.requestedQty} > 0`,
    ),
    check(
      'chk_unmet_demand_reason_code',
      sql`${table.reasonCode} IS NULL OR ${table.reasonCode} IN ('out_of_stock', 'not_in_assortment', 'price_too_high', 'wrong_specs', 'waiting_delivery', 'other')`,
    ),
    check(
      'chk_unmet_demand_analog_outcome',
      sql`${table.analogOutcome} IS NULL OR ${table.analogOutcome} IN ('accepted', 'rejected', 'not_offered', 'unknown')`,
    ),
    check(
      'chk_unmet_demand_channel',
      sql`${table.channel} IS NULL OR ${table.channel} IN ('retail_store', 'phone', 'online_chat', 'site_search', 'site_notify', 'other')`,
    ),
    check(
      'chk_unmet_demand_estimated_unit_price_positive',
      sql`${table.estimatedUnitPrice} IS NULL OR ${table.estimatedUnitPrice} > 0`,
    ),
    index('idx_unmet_demand_created_at').on(desc(table.createdAt)),
    index('idx_unmet_demand_product_created').on(table.productId, desc(table.createdAt)),
    index('idx_unmet_demand_category_created').on(table.categoryId, desc(table.createdAt)),
    index('idx_unmet_demand_warehouse_created').on(table.warehouseId, desc(table.createdAt)),
    index('idx_unmet_demand_reason_code').on(table.reasonCode),
    index('idx_unmet_demand_analog_outcome').on(table.analogOutcome),
    index('idx_unmet_demand_channel').on(table.channel),
  ],
);

