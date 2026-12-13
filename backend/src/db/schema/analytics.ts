import { desc, sql } from 'drizzle-orm';
import {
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
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { products } from './catalog.ts';
import { warehouses } from './inventory.ts';

export const analyticsCalcRuns = pgTable(
  'analytics_calc_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    metricFamily: text('metric_family').notNull(),
    formulaVersion: text('formula_version').notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    storeTimezone: text('store_timezone').notNull(),
    sourceTables: jsonb('source_tables').notNull(),
    historyDaysAvailable: integer('history_days_available').notNull().default(0),
    completenessPct: numeric('completeness_pct', { precision: 5, scale: 2 }),
    reliabilityStatus: text('reliability_status').notNull(),
    missingCostRowsCount: integer('missing_cost_rows_count').notNull().default(0),
    openDiscrepanciesCount: integer('open_discrepancies_count').notNull().default(0),
    limitationsNote: text('limitations_note'),
    status: text('status').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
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
    check('chk_analytics_calc_runs_status', sql`${table.status} IN ('running', 'completed', 'failed')`),
    index('idx_analytics_calc_runs_family_started').on(table.metricFamily, desc(table.startedAt)),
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
    endOfDayStock: numeric('end_of_day_stock', { precision: 14, scale: 3 }),
    costCoveragePct: numeric('cost_coverage_pct', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    calcRunId: uuid('calc_run_id')
      .notNull()
      .references(() => analyticsCalcRuns.id),
  },
  (table) => [
    unique('uq_analytics_daily_product_metrics_key').on(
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
