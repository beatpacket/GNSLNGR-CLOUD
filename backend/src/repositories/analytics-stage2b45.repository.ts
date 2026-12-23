import type { PoolClient } from 'pg';
import type { AnalyticsCalcRunDto, AnalyticsReliabilityStatus } from '../../../shared/analytics.ts';
import {
  DEFAULT_FORECAST_PARAMS,
  DEFAULT_SERVICE_LEVEL_MATRIX,
  RECOMMENDATION_TYPE_LABELS_RU,
  STORE_TOTAL_ENTITY_ID,
  type AnalyticsForecastsQuery,
  type AnalyticsRecommendationsQuery,
  type ExpertDecision,
  type FeedbackReasonCode,
  type ForecastEntityLevel,
  type ForecastItemDto,
  type ForecastModel,
  type ForecastModelOverrideBody,
  type ForecastParamsConfig,
  type LeadTimeScenarioDays,
  type ModelAlternativeDto,
  type OverridableForecastModel,
  type RecommendationCard7PointDto,
  type RecommendationFeedbackBody,
  type RecommendationFeedbackDto,
  type RecommendationItemDto,
  type RecommendationType,
  type RopScenarioDto,
  type ServiceLevelMatrixConfig,
  type ServiceLevelQuantile,
} from '../../../shared/analytics-stage2b45.ts';
import type { StockHealthStatus } from '../../../shared/analytics-stage2b43.ts';
import { pool } from '../infrastructure/database/pool.ts';
import { DEFAULT_STORE_TIMEZONE, getLatestPublishedCalcRun } from './analytics.repository.ts';
import {
  buildRecommendationCard7Point,
  computeRopScenarios,
  forecastEntitySeries,
} from '../services/demand-forecast-engine.ts';

export const DEFAULT_FORECAST_FORMULA_VERSION = 'stage2b45_v1';

export interface LoadedForecastConfig {
  storeTimezone: string;
  formulaVersion: string;
  params: ForecastParamsConfig;
  serviceLevelMatrix: ServiceLevelMatrixConfig;
}

export interface RebuildForecastsResult {
  run: AnalyticsCalcRunDto;
  published: boolean;
  superseded: boolean;
  windowStart: string;
  windowEnd: string;
  fullMonthsCount: number;
  storeRows: number;
  categoryRows: number;
  productRows: number;
  totalRows: number;
  s0NullCount: number;
  fallbackTriggeredCount: number;
  blockedRopCount: number;
  overriddenCount: number;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function toDateOnly(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function toNumOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toStrOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function mapCalcRunRow(row: Record<string, unknown>): AnalyticsCalcRunDto {
  return {
    id: String(row['id']),
    metricFamily: row['metric_family'] as AnalyticsCalcRunDto['metricFamily'],
    formulaVersion: String(row['formula_version']),
    periodStart: toIso(row['period_start']),
    periodEnd: toIso(row['period_end']),
    windowStart: toDateOnly(row['window_start']),
    windowEnd: toDateOnly(row['window_end']),
    storeTimezone: String(row['store_timezone']),
    sourceTables: Array.isArray(row['source_tables']) ? (row['source_tables'] as string[]) : [],
    paramsSnapshot:
      row['params_snapshot'] && typeof row['params_snapshot'] === 'object'
        ? (row['params_snapshot'] as Record<string, unknown>)
        : {},
    exclusionsApplied: Array.isArray(row['exclusions_applied'])
      ? (row['exclusions_applied'] as Array<Record<string, unknown>>)
      : [],
    requestedByUserId: toStrOrNull(row['requested_by_user_id']),
    backgroundJobId: toStrOrNull(row['background_job_id']),
    historyDaysAvailable: Number(row['history_days_available'] ?? 0),
    completenessPct: toStrOrNull(row['completeness_pct']),
    reliabilityStatus: row['reliability_status'] as AnalyticsReliabilityStatus,
    missingCostRowsCount: Number(row['missing_cost_rows_count'] ?? 0),
    openDiscrepanciesCount: Number(row['open_discrepancies_count'] ?? 0),
    limitationsNote: toStrOrNull(row['limitations_note']),
    status: row['status'] as AnalyticsCalcRunDto['status'],
    isPublished: Boolean(row['is_published']),
    publishedAt: toNullableIso(row['published_at']),
    requestSeq: Number(row['request_seq'] ?? 0),
    rowsProductMetrics: Number(row['rows_product_metrics'] ?? 0),
    rowsSalesMetrics: Number(row['rows_sales_metrics'] ?? 0),
    errorMessage: toStrOrNull(row['error_message']),
    queuedAt: toIso(row['queued_at']),
    startedAt: toIso(row['started_at']),
    finishedAt: toNullableIso(row['finished_at']),
    createdAt: toIso(row['created_at']),
  };
}

/**
 * Generates an ordered list of full calendar months 'YYYY-MM' strictly covered by [minDate, maxDate].
 * Partial boundary months (e.g. 2019-07 starting on the 13th, 2026-12 ending on the 17th) are excluded.
 */
export function getFullCalendarMonths(minDate: string, maxDate: string): string[] {
  const startParts = minDate.slice(0, 10).split('-').map(Number);
  const endParts = maxDate.slice(0, 10).split('-').map(Number);
  let startY = startParts[0]!;
  let startM = startParts[1]!;
  const startD = startParts[2]!;

  if (startD > 1) {
    startM += 1;
    if (startM > 12) {
      startM = 1;
      startY += 1;
    }
  }

  let endY = endParts[0]!;
  let endM = endParts[1]!;
  const endD = endParts[2]!;
  const daysInEndMonth = new Date(Date.UTC(endY, endM, 0)).getUTCDate();
  if (endD < daysInEndMonth) {
    endM -= 1;
    if (endM < 1) {
      endM = 12;
      endY -= 1;
    }
  }

  const months: string[] = [];
  let y = startY;
  let m = startM;
  while (y < endY || (y === endY && m <= endM)) {
    months.push(`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
}

export async function loadForecastConfig(client?: PoolClient): Promise<LoadedForecastConfig> {
  const db = client ?? pool;
  const res = await db.query<{ key: string; value: unknown }>(
    `
      SELECT key, value
      FROM system_settings
      WHERE key = ANY($1::text[])
    `,
    [
      [
        'store_timezone',
        'analytics.forecast_formula_version',
        'analytics.forecast_params',
        'analytics.service_level_matrix',
      ],
    ],
  );

  const map = new Map<string, unknown>();
  for (const row of res.rows) {
    map.set(row.key, row.value);
  }

  const tzRaw = map.get('store_timezone');
  const storeTimezone =
    typeof tzRaw === 'string' && tzRaw.trim() ? tzRaw.trim() : DEFAULT_STORE_TIMEZONE;

  const fvRaw = map.get('analytics.forecast_formula_version');
  const formulaVersion =
    typeof fvRaw === 'string' && fvRaw.trim() ? fvRaw.trim() : DEFAULT_FORECAST_FORMULA_VERSION;

  const paramsRaw = map.get('analytics.forecast_params');
  const mergedParams: ForecastParamsConfig = {
    ...DEFAULT_FORECAST_PARAMS,
    ...(paramsRaw && typeof paramsRaw === 'object' ? (paramsRaw as Partial<ForecastParamsConfig>) : {}),
  };

  const matrixRaw = map.get('analytics.service_level_matrix');
  const matrixObj =
    matrixRaw && typeof matrixRaw === 'object'
      ? (matrixRaw as Partial<ServiceLevelMatrixConfig>)
      : {};
  const serviceLevelMatrix: ServiceLevelMatrixConfig = {
    default: matrixObj.default ?? DEFAULT_SERVICE_LEVEL_MATRIX.default,
    byRole: { ...DEFAULT_SERVICE_LEVEL_MATRIX.byRole, ...(matrixObj.byRole ?? {}) },
    byAbc: { ...DEFAULT_SERVICE_LEVEL_MATRIX.byAbc, ...(matrixObj.byAbc ?? {}) },
    byCategoryId: { ...(matrixObj.byCategoryId ?? {}) },
  };

  return { storeTimezone, formulaVersion, params: mergedParams, serviceLevelMatrix };
}

interface ForecastInsertRow {
  calc_run_id: string;
  entity_level: ForecastEntityLevel;
  entity_id: string;
  horizon_months: number;
  demand_segment: string | null;
  model_recommended: ForecastModel | null;
  model_used: ForecastModel | null;
  model_overridden_by_expert: boolean;
  model_override_reason: string | null;
  fallback_triggered: boolean;
  fallback_reason: string | null;
  point_forecast_qty: string | null;
  baseline_forecast_qty: string | null;
  baseline_model: string | null;
  q80_qty: string | null;
  q90_qty: string | null;
  q95_qty: string | null;
  backtest_wape: string | null;
  backtest_mase: string | null;
  backtest_bias: string | null;
  backtest_pinball: string | null;
  alternatives_comparison_json: string;
  reliability_status: AnalyticsReliabilityStatus;
  explanation_json: string;
  rop_blocked: boolean;
  rop_block_reason: string | null;
  assumed_lead_time: boolean;
  service_level_target: string | null;
  service_level_quantile: ServiceLevelQuantile | null;
  service_level_reason: string | null;
  safety_stock_qty: string | null;
  reorder_point_qty: string | null;
  recommended_reorder_qty: string | null;
  rop_scenarios_json: string;
  recommendation_type: RecommendationType | null;
  recommendation_priority: number;
  recommendation_card_json: string | null;
  bootstrap_seed: number | null;
  bootstrap_algorithm_version: string | null;
  history_months_used: number;
}

const INSERT_COLS = [
  'calc_run_id',
  'entity_level',
  'entity_id',
  'horizon_months',
  'demand_segment',
  'model_recommended',
  'model_used',
  'model_overridden_by_expert',
  'model_override_reason',
  'fallback_triggered',
  'fallback_reason',
  'point_forecast_qty',
  'baseline_forecast_qty',
  'baseline_model',
  'q80_qty',
  'q90_qty',
  'q95_qty',
  'backtest_wape',
  'backtest_mase',
  'backtest_bias',
  'backtest_pinball',
  'alternatives_comparison_json',
  'reliability_status',
  'explanation_json',
  'rop_blocked',
  'rop_block_reason',
  'assumed_lead_time',
  'service_level_target',
  'service_level_quantile',
  'service_level_reason',
  'safety_stock_qty',
  'reorder_point_qty',
  'recommended_reorder_qty',
  'rop_scenarios_json',
  'recommendation_type',
  'recommendation_priority',
  'recommendation_card_json',
  'bootstrap_seed',
  'bootstrap_algorithm_version',
  'history_months_used',
] as const;

async function bulkInsertForecastRows(client: PoolClient, rows: ForecastInsertRow[]): Promise<void> {
  const CHUNK_SIZE = 150;
  const colCount = INSERT_COLS.length;

  for (let offset = 0; offset < rows.length; offset += CHUNK_SIZE) {
    const chunk = rows.slice(offset, offset + CHUNK_SIZE);
    const values: unknown[] = [];
    const tuples: string[] = [];

    for (let r = 0; r < chunk.length; r += 1) {
      const row = chunk[r]!;
      const base = r * colCount;
      const placeholders: string[] = [];
      for (let c = 0; c < colCount; c += 1) {
        const colName = INSERT_COLS[c]!;
        const idx = base + c + 1;
        if (
          colName === 'alternatives_comparison_json' ||
          colName === 'explanation_json' ||
          colName === 'rop_scenarios_json' ||
          colName === 'recommendation_card_json'
        ) {
          placeholders.push(`$${idx}::jsonb`);
        } else {
          placeholders.push(`$${idx}`);
        }
        values.push(row[colName]);
      }
      tuples.push(`(${placeholders.join(',')})`);
    }

    await client.query(
      `INSERT INTO analytics_demand_forecasts (${INSERT_COLS.join(',')}) VALUES ${tuples.join(',')}`,
      values,
    );
  }
}

export async function rebuildForecastsForRun(params: {
  calcRunId: string;
}): Promise<RebuildForecastsResult> {
  const config = await loadForecastConfig();
  const dailyRun = await getLatestPublishedCalcRun('daily_sales');
  if (!dailyRun) {
    throw new Error('Published daily_sales run is required before rebuilding stock_forecast');
  }
  const assortmentRun = await getLatestPublishedCalcRun('abc_xyz');
  if (!assortmentRun) {
    throw new Error('Published abc_xyz run is required before rebuilding stock_forecast');
  }

  const client = await pool.connect();
  try {
    // 1. Determine full calendar months from published daily_sales run
    const boundsRes = await client.query<{ min_date: string | null; max_date: string | null }>(
      `
        SELECT
          min(metric_date)::text AS min_date,
          max(metric_date)::text AS max_date
        FROM analytics_daily_product_metrics
        WHERE calc_run_id = $1
          AND is_excluded_from_assortment_analytics = false
      `,
      [dailyRun.id],
    );
    const minDate = boundsRes.rows[0]?.min_date;
    const maxDate = boundsRes.rows[0]?.max_date;
    if (!minDate || !maxDate) {
      throw new Error('No eligible daily product metrics found in published daily_sales run');
    }

    const fullMonths = getFullCalendarMonths(minDate, maxDate);
    if (fullMonths.length === 0) {
      throw new Error('No full calendar months available for demand forecasting');
    }
    const windowStart = `${fullMonths[0]!}-01`;
    const lastMonthParts = fullMonths[fullMonths.length - 1]!.split('-').map(Number);
    const lastDay = new Date(Date.UTC(lastMonthParts[0]!, lastMonthParts[1]!, 0)).getUTCDate();
    const windowEnd = `${fullMonths[fullMonths.length - 1]!}-${String(lastDay).padStart(2, '0')}`;
    const monthIndexMap = new Map<string, number>();
    fullMonths.forEach((m, idx) => monthIndexMap.set(m, idx));
    const nMonths = fullMonths.length;

    // 2. Load active products joined with latest published abc_xyz snapshot
    const productsRes = await client.query<{
      product_id: string;
      category_id: string | null;
      demand_segment: string | null;
      abc_revenue_class: string | null;
      strategic_role: string;
      is_protected_role: boolean;
      stock_health: StockHealthStatus | null;
      current_physical_qty: string | null;
      current_available_qty: string | null;
      stock_sync_status: string | null;
      in_stock_days: number | null;
      oos_days: number | null;
      avg_daily_sales_oos: string | null;
      cost_coverage_pct: string | null;
    }>(
      `
        SELECT
          s.product_id,
          p.category_id,
          s.demand_segment,
          s.abc_revenue_class,
          s.strategic_role,
          s.is_protected_role,
          s.stock_health,
          s.current_physical_qty::text,
          s.current_available_qty::text,
          s.stock_sync_status,
          s.in_stock_days,
          s.oos_days,
          s.avg_daily_sales_oos::text,
          s.cost_coverage_pct::text
        FROM analytics_assortment_snapshots s
        JOIN products p ON p.id = s.product_id
        WHERE s.calc_run_id = $1
          AND s.is_active_at_snapshot = true
        ORDER BY s.product_id ASC
      `,
      [assortmentRun.id],
    );

    // 3. Load open critical discrepancies from inventory_discrepancies (defense-in-depth)
    const discRes = await client.query<{ product_id: string }>(
      `
        SELECT DISTINCT product_id
        FROM inventory_discrepancies
        WHERE status = 'open'
          AND severity = 'critical'
          AND is_pre_cutover_test = false
      `,
    );
    const criticalDiscProducts = new Set<string>(discRes.rows.map((r) => r.product_id));

    // 4. Load active expert model overrides
    const overridesRes = await client.query<{
      entity_level: ForecastEntityLevel;
      entity_id: string;
      horizon_months: number;
      override_model: OverridableForecastModel;
      reason: string;
    }>(
      `
        SELECT entity_level, entity_id, horizon_months, override_model, reason
        FROM analytics_forecast_model_overrides
        WHERE is_active = true
      `,
    );
    const overrideMap = new Map<string, { model: OverridableForecastModel; reason: string }>();
    for (const row of overridesRes.rows) {
      overrideMap.set(`${row.entity_level}:${row.entity_id}:${row.horizon_months}`, {
        model: row.override_model,
        reason: row.reason,
      });
    }

    // 5. Load monthly net quantities per product (excluding assortment-excluded services)
    const monthlyRes = await client.query<{
      product_id: string;
      ym: string;
      net_qty: string;
    }>(
      `
        SELECT
          product_id,
          to_char(metric_date, 'YYYY-MM') AS ym,
          sum(net_qty)::text AS net_qty
        FROM analytics_daily_product_metrics
        WHERE calc_run_id = $1
          AND is_excluded_from_assortment_analytics = false
          AND metric_date >= $2::date
          AND metric_date <= $3::date
        GROUP BY product_id, to_char(metric_date, 'YYYY-MM')
      `,
      [dailyRun.id, windowStart, windowEnd],
    );

    const productCategoryMap = new Map<string, string | null>();
    const activeCategoryIds = new Set<string>();
    for (const p of productsRes.rows) {
      productCategoryMap.set(p.product_id, p.category_id);
      if (p.category_id) activeCategoryIds.add(p.category_id);
    }

    const storeSeries = new Array<number>(nMonths).fill(0);
    const categorySeriesMap = new Map<string, number[]>();
    for (const catId of activeCategoryIds) {
      categorySeriesMap.set(catId, new Array<number>(nMonths).fill(0));
    }
    const productSeriesMap = new Map<string, number[]>();

    for (const row of monthlyRes.rows) {
      const mIdx = monthIndexMap.get(row.ym);
      if (mIdx === undefined) continue;
      const qty = Math.max(0, Number(row.net_qty) || 0);
      if (qty <= 0) continue;

      storeSeries[mIdx] = (storeSeries[mIdx] ?? 0) + qty;

      const catId = productCategoryMap.get(row.product_id);
      if (catId && categorySeriesMap.has(catId)) {
        const cArr = categorySeriesMap.get(catId)!;
        cArr[mIdx] = (cArr[mIdx] ?? 0) + qty;
      }

      if (productCategoryMap.has(row.product_id)) {
        let pArr = productSeriesMap.get(row.product_id);
        if (!pArr) {
          pArr = new Array<number>(nMonths).fill(0);
          productSeriesMap.set(row.product_id, pArr);
        }
        pArr[mIdx] = (pArr[mIdx] ?? 0) + qty;
      }
    }

    const insertRows: ForecastInsertRow[] = [];
    let storeRows = 0;
    let categoryRows = 0;
    let productRows = 0;
    let s0NullCount = 0;
    let fallbackTriggeredCount = 0;
    let blockedRopCount = 0;
    let overriddenCount = 0;

    const horizons: ReadonlyArray<1 | 2 | 3> = [1, 2, 3];

    const pushRow = (
      entityLevel: ForecastEntityLevel,
      entityId: string,
      horizon: 1 | 2 | 3,
      demandSegment: string | null,
      fc: ReturnType<typeof forecastEntitySeries>,
      rop: ReturnType<typeof computeRopScenarios> | null,
      rec: ReturnType<typeof buildRecommendationCard7Point> | null,
    ) => {
      if (fc.pointForecastQty === null && demandSegment === 'S0') s0NullCount += 1;
      if (fc.fallbackTriggered) fallbackTriggeredCount += 1;
      if (fc.modelOverriddenByExpert) overriddenCount += 1;
      if (horizon === 1 && entityLevel === 'product' && rop?.ropBlocked) blockedRopCount += 1;

      insertRows.push({
        calc_run_id: params.calcRunId,
        entity_level: entityLevel,
        entity_id: entityId,
        horizon_months: horizon,
        demand_segment: demandSegment,
        model_recommended: fc.modelRecommended,
        model_used: fc.modelUsed,
        model_overridden_by_expert: fc.modelOverriddenByExpert,
        model_override_reason: fc.modelOverrideReason,
        fallback_triggered: fc.fallbackTriggered,
        fallback_reason: fc.fallbackReason,
        point_forecast_qty: fc.pointForecastQty !== null ? fc.pointForecastQty.toFixed(3) : null,
        baseline_forecast_qty:
          fc.baselineForecastQty !== null ? fc.baselineForecastQty.toFixed(3) : null,
        baseline_model: fc.baselineModel,
        q80_qty: fc.q80Qty !== null ? fc.q80Qty.toFixed(3) : null,
        q90_qty: fc.q90Qty !== null ? fc.q90Qty.toFixed(3) : null,
        q95_qty: fc.q95Qty !== null ? fc.q95Qty.toFixed(3) : null,
        backtest_wape: fc.backtestWape !== null ? fc.backtestWape.toFixed(4) : null,
        backtest_mase: fc.backtestMase !== null ? fc.backtestMase.toFixed(4) : null,
        backtest_bias: fc.backtestBias !== null ? fc.backtestBias.toFixed(4) : null,
        backtest_pinball: fc.backtestPinball !== null ? fc.backtestPinball.toFixed(4) : null,
        alternatives_comparison_json: JSON.stringify(fc.alternatives),
        reliability_status: fc.reliabilityStatus,
        explanation_json: JSON.stringify(fc.explanation),
        rop_blocked: rop ? rop.ropBlocked : demandSegment === 'S0',
        rop_block_reason: rop ? rop.ropBlockReason : demandSegment === 'S0' ? 's0_no_forecast' : null,
        assumed_lead_time: true,
        service_level_target:
          rop && rop.serviceLevelTarget !== null ? rop.serviceLevelTarget.toFixed(2) : null,
        service_level_quantile: rop ? rop.serviceLevelQuantile : null,
        service_level_reason: rop ? rop.serviceLevelReason : null,
        safety_stock_qty:
          rop && rop.safetyStockQty !== null ? rop.safetyStockQty.toFixed(3) : null,
        reorder_point_qty:
          rop && rop.reorderPointQty !== null ? rop.reorderPointQty.toFixed(3) : null,
        recommended_reorder_qty:
          rop && rop.recommendedReorderQty !== null ? rop.recommendedReorderQty.toFixed(3) : null,
        rop_scenarios_json: JSON.stringify(rop ? rop.ropScenarios : []),
        recommendation_type: rec ? rec.recType : null,
        recommendation_priority: rec ? rec.priority : 100,
        recommendation_card_json: rec && rec.card ? JSON.stringify(rec.card) : null,
        bootstrap_seed: fc.bootstrapSeed,
        bootstrap_algorithm_version: fc.bootstrapAlgorithmVersion,
        history_months_used: fc.historyMonthsUsed,
      });
    };

    // 6. Store-level forecasts
    for (const h of horizons) {
      const ov = overrideMap.get(`store:${STORE_TOTAL_ENTITY_ID}:${h}`);
      const fc = forecastEntitySeries({
        entityLevel: 'store',
        entityId: STORE_TOTAL_ENTITY_ID,
        horizonMonths: h,
        monthlySeries: storeSeries,
        demandSegment: null,
        overrideModel: ov?.model ?? null,
        overrideReason: ov?.reason ?? null,
        paramsConfig: config.params,
      });
      pushRow('store', STORE_TOTAL_ENTITY_ID, h, null, fc, null, null);
      storeRows += 1;
    }

    // 7. Category-level forecasts (sorted for deterministic order)
    const sortedCategoryIds = Array.from(activeCategoryIds).sort();
    for (const catId of sortedCategoryIds) {
      const series = categorySeriesMap.get(catId)!;
      for (const h of horizons) {
        const ov = overrideMap.get(`category:${catId}:${h}`);
        const fc = forecastEntitySeries({
          entityLevel: 'category',
          entityId: catId,
          horizonMonths: h,
          monthlySeries: series,
          demandSegment: null,
          overrideModel: ov?.model ?? null,
          overrideReason: ov?.reason ?? null,
          paramsConfig: config.params,
        });
        pushRow('category', catId, h, null, fc, null, null);
        categoryRows += 1;
      }
    }

    // 8. Product-level forecasts, scenario ROP (horizon=1), and 7-point recommendation cards
    const emptySeries = new Array<number>(nMonths).fill(0);
    for (const p of productsRes.rows) {
      const series = productSeriesMap.get(p.product_id) ?? emptySeries;
      const seg = p.demand_segment ?? 'S0';
      const hasCriticalDisc = criticalDiscProducts.has(p.product_id);

      for (const h of horizons) {
        const ov = overrideMap.get(`product:${p.product_id}:${h}`);
        const fc = forecastEntitySeries({
          entityLevel: 'product',
          entityId: p.product_id,
          horizonMonths: h,
          monthlySeries: series,
          demandSegment: seg,
          overrideModel: ov?.model ?? null,
          overrideReason: ov?.reason ?? null,
          paramsConfig: config.params,
        });

        let rop: ReturnType<typeof computeRopScenarios> | null = null;
        let rec: ReturnType<typeof buildRecommendationCard7Point> | null = null;

        if (h === 1) {
          rop = computeRopScenarios({
            productId: p.product_id,
            demandSegment: seg,
            stockHealth: p.stock_health,
            stockSyncStatus: p.stock_sync_status,
            currentPhysicalQty: toNumOrNull(p.current_physical_qty),
            currentAvailableQty: toNumOrNull(p.current_available_qty),
            hasCriticalOpenDiscrepancy: hasCriticalDisc,
            pointForecast1mQty: fc.pointForecastQty,
            monthlySeries: series,
            categoryId: p.category_id,
            strategicRole: p.strategic_role,
            abcRevenueClass: p.abc_revenue_class,
            matrix: config.serviceLevelMatrix,
            paramsConfig: config.params,
          });

          rec = buildRecommendationCard7Point({
            windowStart,
            windowEnd,
            formulaVersion: config.formulaVersion,
            historyMonthsUsed: fc.historyMonthsUsed,
            inStockDays: p.in_stock_days,
            oosDays: p.oos_days,
            adsOos: p.avg_daily_sales_oos,
            demandSegment: seg,
            abcRevenueClass: p.abc_revenue_class,
            strategicRole: p.strategic_role,
            isProtectedRole: p.is_protected_role,
            stockHealth: p.stock_health,
            currentAvailableQty: p.current_available_qty,
            stockSyncStatus: p.stock_sync_status,
            costCoveragePct: p.cost_coverage_pct,
            modelRecommended: fc.modelRecommended,
            modelUsed: fc.modelUsed,
            rop,
          });
        }

        pushRow('product', p.product_id, h, seg, fc, rop, rec);
        productRows += 1;
      }
    }

    // 9. Persist & atomically publish under advisory transaction lock
    await client.query('BEGIN');
    await client.query(`DELETE FROM analytics_demand_forecasts WHERE calc_run_id = $1`, [
      params.calcRunId,
    ]);
    await bulkInsertForecastRows(client, insertRows);

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('analytics_publish:stock_forecast', 0))`,
    );

    const newerCheck = await client.query<{ id: string }>(
      `
        SELECT id
        FROM analytics_calc_runs
        WHERE metric_family = 'stock_forecast'
          AND is_published = true
          AND id <> $1
          AND created_at > (SELECT created_at FROM analytics_calc_runs WHERE id = $1)
        LIMIT 1
      `,
      [params.calcRunId],
    );
    const superseded = newerCheck.rows.length > 0;
    const published = !superseded;

    const paramsSnapshot = {
      dailySalesRunId: dailyRun.id,
      assortmentRunId: assortmentRun.id,
      fullMonthsCount: nMonths,
      fullMonthsFirst: fullMonths[0],
      fullMonthsLast: fullMonths[nMonths - 1],
      forecastParams: config.params,
      serviceLevelMatrix: config.serviceLevelMatrix,
      storeRows,
      categoryRows,
      productRows,
      totalRows: insertRows.length,
      s0NullCount,
      fallbackTriggeredCount,
      blockedRopCount,
      overriddenCount,
      mapeUsed: false,
      assumedLeadTime: true,
    };

    const limitationsNote =
      'Все сроки поставки 7/14/30 дней являются сценарными (assumed_lead_time = true). OnOrder = 0, MOQ и кратность упаковки не известны. Метрика MAPE не применяется.';

    if (published) {
      await client.query(
        `
          UPDATE analytics_calc_runs
          SET is_published = false
          WHERE metric_family = 'stock_forecast'
            AND is_published = true
            AND id <> $1
        `,
        [params.calcRunId],
      );
    }

    const updatedRunRes = await client.query(
      `
        UPDATE analytics_calc_runs
        SET status = 'completed',
            is_published = $2,
            published_at = CASE WHEN $2 THEN now() ELSE NULL END,
            finished_at = now(),
            window_start = $3::date,
            window_end = $4::date,
            period_start = $3::timestamptz,
            period_end = $4::timestamptz,
            formula_version = $5,
            store_timezone = $6,
            reliability_status = 'partial_history',
            limitations_note = $7,
            params_snapshot = $8::jsonb,
            rows_product_metrics = $9,
            error_message = NULL
        WHERE id = $1
        RETURNING *
      `,
      [
        params.calcRunId,
        published,
        windowStart,
        windowEnd,
        config.formulaVersion,
        config.storeTimezone,
        limitationsNote,
        JSON.stringify(paramsSnapshot),
        insertRows.length,
      ],
    );

    await client.query('COMMIT');

    return {
      run: mapCalcRunRow(updatedRunRes.rows[0] as Record<string, unknown>),
      published,
      superseded,
      windowStart,
      windowEnd,
      fullMonthsCount: nMonths,
      storeRows,
      categoryRows,
      productRows,
      totalRows: insertRows.length,
      s0NullCount,
      fallbackTriggeredCount,
      blockedRopCount,
      overriddenCount,
    };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

// --- Read Queries (dynamically honoring append-only expert overrides) ---

function applyDynamicOverride(
  row: ForecastItemDto,
  override: { id: string; model: OverridableForecastModel; reason: string } | undefined,
): ForecastItemDto {
  if (!override) return row;
  const alt = row.alternatives.find((a) => a.model === override.model && a.eligible);
  if (!alt) {
    return {
      ...row,
      modelOverriddenByExpert: true,
      modelOverrideReason: override.reason,
      overrideId: override.id,
    };
  }
  return {
    ...row,
    modelUsed: override.model,
    modelOverriddenByExpert: true,
    modelOverrideReason: override.reason,
    overrideId: override.id,
    pointForecastQty: alt.pointForecastQty,
    q80Qty: alt.q80Qty,
    q90Qty: alt.q90Qty,
    q95Qty: alt.q95Qty,
    backtestWape: alt.backtestWape,
    backtestMase: alt.backtestMase,
    backtestBias: alt.backtestBias,
    backtestPinball: alt.backtestPinballQ90,
  };
}

export async function queryForecastsList(params: {
  calcRunId: string;
  assortmentRunId: string | null;
  query: AnalyticsForecastsQuery;
}): Promise<{
  summary: {
    totalForecastRows: number;
    storeRows: number;
    categoryRows: number;
    productRows: number;
    s0NullForecastCount: number;
    overriddenCount: number;
    fallbackTriggeredCount: number;
    byModelUsed: Array<{ model: string; count: number }>;
    metricsNote: string;
  };
  items: ForecastItemDto[];
  total: number;
}> {
  const { calcRunId, assortmentRunId, query } = params;

  const summaryRes = await pool.query<{
    total: number;
    store_rows: number;
    category_rows: number;
    product_rows: number;
    s0_null: number;
    overridden: number;
    fallback_count: number;
  }>(
    `
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE entity_level = 'store')::int AS store_rows,
        count(*) FILTER (WHERE entity_level = 'category')::int AS category_rows,
        count(*) FILTER (WHERE entity_level = 'product')::int AS product_rows,
        count(*) FILTER (WHERE demand_segment = 'S0' AND point_forecast_qty IS NULL)::int AS s0_null,
        count(*) FILTER (WHERE model_overridden_by_expert = true)::int AS overridden,
        count(*) FILTER (WHERE fallback_triggered = true)::int AS fallback_count
      FROM analytics_demand_forecasts
      WHERE calc_run_id = $1
    `,
    [calcRunId],
  );

  const byModelRes = await pool.query<{ model: string; count: number }>(
    `
      SELECT coalesce(model_used, 'none') AS model, count(*)::int AS count
      FROM analytics_demand_forecasts
      WHERE calc_run_id = $1
      GROUP BY coalesce(model_used, 'none')
      ORDER BY count DESC
    `,
    [calcRunId],
  );

  const activeOverridesCountRes = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM analytics_forecast_model_overrides WHERE is_active = true`,
  );

  const conditions: string[] = ['f.calc_run_id = $1'];
  const values: unknown[] = [calcRunId];
  let idx = 2;

  if (assortmentRunId) {
    // param $2 reserved for assortmentRunId in LEFT JOIN
    values.push(assortmentRunId);
    idx = 3;
  }

  if (query.entityLevel) {
    conditions.push(`f.entity_level = $${idx++}`);
    values.push(query.entityLevel);
  }
  if (query.entityId) {
    conditions.push(`f.entity_id = $${idx++}`);
    values.push(query.entityId);
  }
  if (query.categoryId) {
    conditions.push(
      `((f.entity_level = 'category' AND f.entity_id = $${idx}) OR (f.entity_level = 'product' AND p.category_id::text = $${idx}))`,
    );
    values.push(query.categoryId);
    idx += 1;
  }
  if (query.horizonMonths !== undefined) {
    conditions.push(`f.horizon_months = $${idx++}`);
    values.push(query.horizonMonths);
  }
  if (query.model) {
    conditions.push(`coalesce(ov.override_model, f.model_used) = $${idx++}`);
    values.push(query.model);
  }
  if (query.demandSegment) {
    conditions.push(`f.demand_segment = $${idx++}`);
    values.push(query.demandSegment);
  }
  if (query.stockHealth && assortmentRunId) {
    conditions.push(`s.stock_health = $${idx++}`);
    values.push(query.stockHealth);
  }
  if (query.strategicRole && assortmentRunId) {
    conditions.push(`s.strategic_role = $${idx++}`);
    values.push(query.strategicRole);
  }
  if (query.reliabilityStatus) {
    conditions.push(`f.reliability_status = $${idx++}`);
    values.push(query.reliabilityStatus);
  }
  if (query.onlyOverridden) {
    conditions.push(`(f.model_overridden_by_expert = true OR ov.id IS NOT NULL)`);
  }
  if (query.onlyFallback) {
    conditions.push(`f.fallback_triggered = true`);
  }
  if (query.search) {
    conditions.push(
      `(CASE
         WHEN f.entity_level = 'store' THEN 'Весь магазин'
         WHEN f.entity_level = 'category' THEN coalesce(cat.name, f.entity_id)
         ELSE coalesce(p.name, f.entity_id)
       END ILIKE $${idx} OR coalesce(p.sku, '') ILIKE $${idx})`,
    );
    values.push(`%${query.search}%`);
    idx += 1;
  }

  const joinAssortment = assortmentRunId
    ? `LEFT JOIN analytics_assortment_snapshots s ON s.calc_run_id = $2 AND f.entity_level = 'product' AND s.product_id::text = f.entity_id`
    : '';

  const sortCol =
    query.sortBy === 'backtestWape'
      ? 'f.backtest_wape'
      : query.sortBy === 'backtestMase'
        ? 'f.backtest_mase'
        : query.sortBy === 'recommendedReorderQty'
          ? 'f.recommended_reorder_qty'
          : query.sortBy === 'entityName'
            ? `CASE WHEN f.entity_level = 'store' THEN 'Весь магазин' WHEN f.entity_level = 'category' THEN coalesce(cat.name, f.entity_id) ELSE coalesce(p.name, f.entity_id) END`
            : 'f.point_forecast_qty';
  const sortDir = query.sortDir === 'asc' ? 'ASC' : 'DESC';

  const countSql = `
    SELECT count(*)::int AS total
    FROM analytics_demand_forecasts f
    LEFT JOIN products p ON f.entity_level = 'product' AND p.id::text = f.entity_id
    LEFT JOIN categories cat ON cat.id::text = CASE WHEN f.entity_level = 'category' THEN f.entity_id ELSE p.category_id::text END
    ${joinAssortment}
    LEFT JOIN analytics_forecast_model_overrides ov
      ON ov.is_active = true
      AND ov.entity_level = f.entity_level
      AND ov.entity_id = f.entity_id
      AND ov.horizon_months = f.horizon_months
    WHERE ${conditions.join(' AND ')}
  `;
  const countRes = await pool.query<{ total: number }>(countSql, values);
  const total = countRes.rows[0]?.total ?? 0;

  const limitIdx = idx++;
  const offsetIdx = idx++;
  const dataValues = [...values, query.pageSize, (query.page - 1) * query.pageSize];

  const dataSql = `
    SELECT
      f.*,
      CASE
        WHEN f.entity_level = 'store' THEN 'Весь магазин (STORE_TOTAL)'
        WHEN f.entity_level = 'category' THEN coalesce(cat.name, f.entity_id)
        ELSE coalesce(p.name, f.entity_id)
      END AS entity_name,
      p.sku,
      CASE WHEN f.entity_level = 'category' THEN f.entity_id ELSE p.category_id::text END AS category_id,
      cat.name AS category_name,
      ${assortmentRunId ? 's.abc_revenue_class, s.strategic_role, s.stock_health' : 'NULL::text AS abc_revenue_class, NULL::text AS strategic_role, NULL::text AS stock_health'},
      ov.id AS active_override_id,
      ov.override_model AS active_override_model,
      ov.reason AS active_override_reason
    FROM analytics_demand_forecasts f
    LEFT JOIN products p ON f.entity_level = 'product' AND p.id::text = f.entity_id
    LEFT JOIN categories cat ON cat.id::text = CASE WHEN f.entity_level = 'category' THEN f.entity_id ELSE p.category_id::text END
    ${joinAssortment}
    LEFT JOIN analytics_forecast_model_overrides ov
      ON ov.is_active = true
      AND ov.entity_level = f.entity_level
      AND ov.entity_id = f.entity_id
      AND ov.horizon_months = f.horizon_months
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${sortCol} ${sortDir} NULLS LAST, f.entity_level ASC, f.entity_id ASC, f.horizon_months ASC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const dataRes = await pool.query<Record<string, unknown>>(dataSql, dataValues);
  const items: ForecastItemDto[] = dataRes.rows.map((r) => {
    const base: ForecastItemDto = {
      id: String(r['id']),
      entityLevel: r['entity_level'] as ForecastEntityLevel,
      entityId: String(r['entity_id']),
      entityName: String(r['entity_name']),
      sku: toStrOrNull(r['sku']),
      categoryId: toStrOrNull(r['category_id']),
      categoryName: toStrOrNull(r['category_name']),
      horizonMonths: Number(r['horizon_months']),
      demandSegment: toStrOrNull(r['demand_segment']),
      abcRevenueClass: toStrOrNull(r['abc_revenue_class']),
      strategicRole: toStrOrNull(r['strategic_role']),
      stockHealth: (r['stock_health'] as StockHealthStatus | null) ?? null,
      modelRecommended: (r['model_recommended'] as ForecastModel | null) ?? null,
      modelUsed: (r['model_used'] as ForecastModel | null) ?? null,
      modelOverriddenByExpert: Boolean(r['model_overridden_by_expert']),
      modelOverrideReason: toStrOrNull(r['model_override_reason']),
      overrideId: null,
      fallbackTriggered: Boolean(r['fallback_triggered']),
      fallbackReason: toStrOrNull(r['fallback_reason']),
      pointForecastQty: toStrOrNull(r['point_forecast_qty']),
      baselineForecastQty: toStrOrNull(r['baseline_forecast_qty']),
      baselineModel: toStrOrNull(r['baseline_model']),
      q80Qty: toStrOrNull(r['q80_qty']),
      q90Qty: toStrOrNull(r['q90_qty']),
      q95Qty: toStrOrNull(r['q95_qty']),
      backtestWape: toStrOrNull(r['backtest_wape']),
      backtestMase: toStrOrNull(r['backtest_mase']),
      backtestBias: toStrOrNull(r['backtest_bias']),
      backtestPinball: toStrOrNull(r['backtest_pinball']),
      alternatives: Array.isArray(r['alternatives_comparison_json'])
        ? (r['alternatives_comparison_json'] as ModelAlternativeDto[])
        : [],
      reliabilityStatus: r['reliability_status'] as AnalyticsReliabilityStatus,
      explanation:
        r['explanation_json'] && typeof r['explanation_json'] === 'object'
          ? (r['explanation_json'] as Record<string, unknown>)
          : {},
      ropBlocked: Boolean(r['rop_blocked']),
      ropBlockReason: toStrOrNull(r['rop_block_reason']),
      assumedLeadTime: true,
      serviceLevelTarget: toStrOrNull(r['service_level_target']),
      serviceLevelQuantile: (r['service_level_quantile'] as ServiceLevelQuantile | null) ?? null,
      serviceLevelReason: toStrOrNull(r['service_level_reason']),
      safetyStockQty: toStrOrNull(r['safety_stock_qty']),
      reorderPointQty: toStrOrNull(r['reorder_point_qty']),
      recommendedReorderQty: toStrOrNull(r['recommended_reorder_qty']),
      ropScenarios: Array.isArray(r['rop_scenarios_json'])
        ? (r['rop_scenarios_json'] as RopScenarioDto[])
        : [],
      bootstrapSeed: toNumOrNull(r['bootstrap_seed']),
      bootstrapAlgorithmVersion: toStrOrNull(r['bootstrap_algorithm_version']),
      historyMonthsUsed: Number(r['history_months_used'] ?? 0),
    };

    const ov = r['active_override_id']
      ? {
          id: String(r['active_override_id']),
          model: r['active_override_model'] as OverridableForecastModel,
          reason: String(r['active_override_reason']),
        }
      : undefined;

    return applyDynamicOverride(base, ov);
  });

  const sRow = summaryRes.rows[0];
  return {
    summary: {
      totalForecastRows: sRow?.total ?? 0,
      storeRows: sRow?.store_rows ?? 0,
      categoryRows: sRow?.category_rows ?? 0,
      productRows: sRow?.product_rows ?? 0,
      s0NullForecastCount: sRow?.s0_null ?? 0,
      overriddenCount: Math.max(sRow?.overridden ?? 0, activeOverridesCountRes.rows[0]?.count ?? 0),
      fallbackTriggeredCount: sRow?.fallback_count ?? 0,
      byModelUsed: byModelRes.rows,
      metricsNote: 'Качество моделей оценивается по WAPE, MASE, Bias%, Pinball loss. MAPE не применяется.',
    },
    items,
    total,
  };
}

export async function queryRecommendationsList(params: {
  calcRunId: string;
  assortmentRunId: string | null;
  query: AnalyticsRecommendationsQuery;
  costVisible: boolean;
}): Promise<{
  summary: {
    totalRecommendations: number;
    byType: Array<{ recType: RecommendationType; labelRu: string; count: number }>;
    blockedRopCount: number;
    withExpertFeedbackCount: number;
    estimatedReplenishQtyTotal: string;
  };
  items: RecommendationItemDto[];
  total: number;
}> {
  const { calcRunId, assortmentRunId, query, costVisible } = params;
  const leadTimeDays = query.leadTimeDays as LeadTimeScenarioDays;

  const summaryRes = await pool.query<{ rec_type: RecommendationType; count: number }>(
    `
      SELECT recommendation_type AS rec_type, count(*)::int AS count
      FROM analytics_demand_forecasts
      WHERE calc_run_id = $1
        AND entity_level = 'product'
        AND horizon_months = 1
        AND recommendation_type IS NOT NULL
      GROUP BY recommendation_type
      ORDER BY count DESC
    `,
    [calcRunId],
  );

  const blockedRes = await pool.query<{ count: number }>(
    `
      SELECT count(*)::int AS count
      FROM analytics_demand_forecasts
      WHERE calc_run_id = $1
        AND entity_level = 'product'
        AND horizon_months = 1
        AND rop_blocked = true
    `,
    [calcRunId],
  );

  const fbCountRes = await pool.query<{ count: number }>(
    `
      SELECT count(DISTINCT product_id)::int AS count
      FROM analytics_recommendation_feedback
      WHERE calc_run_id = $1
    `,
    [calcRunId],
  );

  const replenishTotalRes = await pool.query<{ total_qty: string }>(
    `
      SELECT coalesce(sum((sc->>'recommendedReorderQty')::numeric), 0)::text AS total_qty
      FROM analytics_demand_forecasts f,
           jsonb_array_elements(f.rop_scenarios_json) AS sc
      WHERE f.calc_run_id = $1
        AND f.entity_level = 'product'
        AND f.horizon_months = 1
        AND f.rop_blocked = false
        AND f.recommendation_type = 'replenish'
        AND (sc->>'leadTimeDays')::int = $2
    `,
    [calcRunId, leadTimeDays],
  );

  const conditions: string[] = [
    'f.calc_run_id = $1',
    `f.entity_level = 'product'`,
    'f.horizon_months = 1',
    'f.recommendation_type IS NOT NULL',
  ];
  const values: unknown[] = [calcRunId];
  let idx = 2;

  if (assortmentRunId) {
    values.push(assortmentRunId);
    idx = 3;
  }

  if (query.recType) {
    conditions.push(`f.recommendation_type = $${idx++}`);
    values.push(query.recType);
  }
  if (query.categoryId) {
    conditions.push(`p.category_id = $${idx++}`);
    values.push(query.categoryId);
  }
  if (query.stockHealth && assortmentRunId) {
    conditions.push(`s.stock_health = $${idx++}`);
    values.push(query.stockHealth);
  }
  if (query.strategicRole && assortmentRunId) {
    conditions.push(`s.strategic_role = $${idx++}`);
    values.push(query.strategicRole);
  }
  if (query.reliabilityStatus) {
    conditions.push(`f.reliability_status = $${idx++}`);
    values.push(query.reliabilityStatus);
  }
  if (query.onlyActionable) {
    conditions.push(`f.recommendation_type IN ('replenish', 'fix_data', 'audit_dead_slow', 'audit_excess')`);
  }
  if (query.search) {
    conditions.push(`(p.name ILIKE $${idx} OR coalesce(p.sku, '') ILIKE $${idx})`);
    values.push(`%${query.search}%`);
    idx += 1;
  }

  const joinAssortment = assortmentRunId
    ? `LEFT JOIN analytics_assortment_snapshots s ON s.calc_run_id = $2 AND s.product_id = p.id`
    : '';

  const countSql = `
    SELECT count(*)::int AS total
    FROM analytics_demand_forecasts f
    JOIN products p ON p.id::text = f.entity_id
    ${joinAssortment}
    WHERE ${conditions.join(' AND ')}
  `;
  const countRes = await pool.query<{ total: number }>(countSql, values);
  const total = countRes.rows[0]?.total ?? 0;

  const limitIdx = idx++;
  const offsetIdx = idx++;
  const dataValues = [...values, query.pageSize, (query.page - 1) * query.pageSize];

  const dataSql = `
    SELECT
      f.*,
      p.id AS product_id,
      p.name AS product_name,
      p.sku,
      p.category_id,
      cat.name AS category_name,
      ${
        assortmentRunId
          ? 's.abc_revenue_class, s.strategic_role, s.is_protected_role, s.stock_health, s.current_available_qty::text, s.stock_sync_status, s.stock_value_purchase::text, s.estimated_margin_pct::text'
          : "NULL::text AS abc_revenue_class, p.strategic_role, false AS is_protected_role, NULL::text AS stock_health, NULL::text AS current_available_qty, NULL::text AS stock_sync_status, NULL::text AS stock_value_purchase, NULL::text AS estimated_margin_pct"
      },
      ov.override_model AS active_override_model,
      fb.id AS fb_id,
      fb.calc_run_id AS fb_calc_run_id,
      fb.forecast_id AS fb_forecast_id,
      fb.product_id AS fb_product_id,
      fb.rec_type AS fb_rec_type,
      fb.expert_decision AS fb_expert_decision,
      fb.expert_qty::text AS fb_expert_qty,
      fb.reason_code AS fb_reason_code,
      fb.comment AS fb_comment,
      fb.decided_by_user_id AS fb_decided_by_user_id,
      fb.decided_at AS fb_decided_at,
      fb.post_eval_json AS fb_post_eval_json
    FROM analytics_demand_forecasts f
    JOIN products p ON p.id::text = f.entity_id
    LEFT JOIN categories cat ON cat.id = p.category_id
    ${joinAssortment}
    LEFT JOIN analytics_forecast_model_overrides ov
      ON ov.is_active = true
      AND ov.entity_level = 'product'
      AND ov.entity_id = f.entity_id
      AND ov.horizon_months = 1
    LEFT JOIN LATERAL (
      SELECT *
      FROM analytics_recommendation_feedback rfb
      WHERE rfb.product_id = p.id
      ORDER BY rfb.decided_at DESC
      LIMIT 1
    ) fb ON true
    WHERE ${conditions.join(' AND ')}
    ORDER BY f.recommendation_priority ASC, f.recommended_reorder_qty DESC NULLS LAST, p.name ASC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const dataRes = await pool.query<Record<string, unknown>>(dataSql, dataValues);
  const items: RecommendationItemDto[] = dataRes.rows.map((r) => {
    const recType = r['recommendation_type'] as RecommendationType;
    const scenarios = Array.isArray(r['rop_scenarios_json'])
      ? (r['rop_scenarios_json'] as RopScenarioDto[])
      : [];
    const selectedScenario =
      scenarios.find((sc) => sc.leadTimeDays === leadTimeDays) ?? scenarios[0] ?? null;

    const latestFeedback: RecommendationFeedbackDto | null = r['fb_id']
      ? {
          id: String(r['fb_id']),
          calcRunId: String(r['fb_calc_run_id']),
          forecastId: toStrOrNull(r['fb_forecast_id']),
          productId: String(r['fb_product_id']),
          recType: String(r['fb_rec_type']),
          expertDecision: r['fb_expert_decision'] as ExpertDecision,
          expertQty: toStrOrNull(r['fb_expert_qty']),
          reasonCode: r['fb_reason_code'] as FeedbackReasonCode,
          comment: toStrOrNull(r['fb_comment']),
          decidedByUserId: String(r['fb_decided_by_user_id']),
          decidedAt: toIso(r['fb_decided_at']),
          postEvalJson:
            r['fb_post_eval_json'] && typeof r['fb_post_eval_json'] === 'object'
              ? (r['fb_post_eval_json'] as Record<string, unknown>)
              : null,
        }
      : null;

    return {
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      sku: toStrOrNull(r['sku']),
      categoryId: toStrOrNull(r['category_id']),
      categoryName: toStrOrNull(r['category_name']),
      recType,
      recTypeLabelRu: RECOMMENDATION_TYPE_LABELS_RU[recType],
      priority: Number(r['recommendation_priority']),
      stockHealth: (r['stock_health'] as StockHealthStatus | null) ?? null,
      demandSegment: toStrOrNull(r['demand_segment']),
      abcRevenueClass: toStrOrNull(r['abc_revenue_class']),
      strategicRole: String(r['strategic_role'] ?? 'standard'),
      isProtectedRole: Boolean(r['is_protected_role']),
      currentAvailableQty: toStrOrNull(r['current_available_qty']),
      stockSyncStatus: toStrOrNull(r['stock_sync_status']),
      pointForecast1mQty: toStrOrNull(r['point_forecast_qty']),
      modelRecommended: (r['model_recommended'] as ForecastModel | null) ?? null,
      modelUsed: (r['active_override_model'] ?? r['model_used']) as ForecastModel | null,
      modelOverriddenByExpert: Boolean(r['model_overridden_by_expert'] || r['active_override_model']),
      ropBlocked: Boolean(r['rop_blocked']),
      ropBlockReason: toStrOrNull(r['rop_block_reason']),
      assumedLeadTime: true,
      selectedLeadTimeDays: leadTimeDays,
      selectedScenario,
      ropScenarios: scenarios,
      stockValuePurchase: costVisible ? toStrOrNull(r['stock_value_purchase']) : null,
      estimatedMarginPct: costVisible ? toStrOrNull(r['estimated_margin_pct']) : null,
      card: r['recommendation_card_json'] as RecommendationCard7PointDto,
      latestFeedback,
    };
  });

  return {
    summary: {
      totalRecommendations: summaryRes.rows.reduce((acc, row) => acc + row.count, 0),
      byType: summaryRes.rows.map((row) => ({
        recType: row.rec_type,
        labelRu: RECOMMENDATION_TYPE_LABELS_RU[row.rec_type],
        count: row.count,
      })),
      blockedRopCount: blockedRes.rows[0]?.count ?? 0,
      withExpertFeedbackCount: fbCountRes.rows[0]?.count ?? 0,
      estimatedReplenishQtyTotal: Number(replenishTotalRes.rows[0]?.total_qty ?? 0).toFixed(3),
    },
    items,
    total,
  };
}

// --- Append-only Expert Model Overrides & Recommendation Feedback ---

export async function createForecastModelOverride(params: {
  calcRunId: string;
  body: ForecastModelOverrideBody;
  actorUserId: string;
}): Promise<{
  found: boolean;
  previousModel: string | null;
  override: {
    id: string;
    entityLevel: ForecastEntityLevel;
    entityId: string;
    horizonMonths: number;
    previousModel: string | null;
    overrideModel: OverridableForecastModel;
    reason: string;
    overriddenByUserId: string;
    overriddenAt: string;
    isActive: boolean;
  } | null;
}> {
  const { calcRunId, body, actorUserId } = params;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingForecast = await client.query<{
      id: string;
      model_used: string | null;
      model_recommended: string | null;
    }>(
      `
        SELECT id, model_used, model_recommended
        FROM analytics_demand_forecasts
        WHERE calc_run_id = $1
          AND entity_level = $2
          AND entity_id = $3
          AND horizon_months = $4
        LIMIT 1
      `,
      [calcRunId, body.entityLevel, body.entityId, body.horizonMonths],
    );

    if (existingForecast.rows.length === 0) {
      await client.query('ROLLBACK');
      return { found: false, previousModel: null, override: null };
    }

    const prevActive = await client.query<{ id: string; override_model: string }>(
      `
        UPDATE analytics_forecast_model_overrides
        SET is_active = false,
            revoked_at = now()
        WHERE entity_level = $1
          AND entity_id = $2
          AND horizon_months = $3
          AND is_active = true
        RETURNING id, override_model
      `,
      [body.entityLevel, body.entityId, body.horizonMonths],
    );

    const previousModel =
      prevActive.rows[0]?.override_model ??
      existingForecast.rows[0]?.model_used ??
      existingForecast.rows[0]?.model_recommended ??
      null;

    const inserted = await client.query<Record<string, unknown>>(
      `
        INSERT INTO analytics_forecast_model_overrides (
          entity_level,
          entity_id,
          horizon_months,
          previous_model,
          override_model,
          reason,
          overridden_by_user_id,
          is_active
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, true)
        RETURNING *
      `,
      [
        body.entityLevel,
        body.entityId,
        body.horizonMonths,
        previousModel,
        body.model,
        body.reason,
        actorUserId,
      ],
    );

    await client.query('COMMIT');
    const row = inserted.rows[0]!;
    return {
      found: true,
      previousModel,
      override: {
        id: String(row['id']),
        entityLevel: row['entity_level'] as ForecastEntityLevel,
        entityId: String(row['entity_id']),
        horizonMonths: Number(row['horizon_months']),
        previousModel: toStrOrNull(row['previous_model']),
        overrideModel: row['override_model'] as OverridableForecastModel,
        reason: String(row['reason']),
        overriddenByUserId: String(row['overridden_by_user_id']),
        overriddenAt: toIso(row['overridden_at']),
        isActive: Boolean(row['is_active']),
      },
    };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function createRecommendationFeedback(params: {
  forecastId: string;
  body: RecommendationFeedbackBody;
  actorUserId: string;
}): Promise<{ found: boolean; feedback: RecommendationFeedbackDto | null }> {
  const fcRes = await pool.query<{
    id: string;
    calc_run_id: string;
    entity_level: string;
    entity_id: string;
    recommendation_type: string | null;
    recommendation_card_json: Record<string, unknown> | null;
    recommended_reorder_qty: string | null;
    reorder_point_qty: string | null;
  }>(
    `
      SELECT
        id, calc_run_id, entity_level, entity_id, recommendation_type,
        recommendation_card_json, recommended_reorder_qty::text, reorder_point_qty::text
      FROM analytics_demand_forecasts
      WHERE id = $1
        AND entity_level = 'product'
      LIMIT 1
    `,
    [params.forecastId],
  );

  const fc = fcRes.rows[0];
  if (!fc || !fc.recommendation_type) {
    return { found: false, feedback: null };
  }

  const snapshot = {
    recType: fc.recommendation_type,
    recommendedReorderQty: fc.recommended_reorder_qty,
    reorderPointQty: fc.reorder_point_qty,
    cardSummary:
      fc.recommendation_card_json && typeof fc.recommendation_card_json === 'object'
        ? fc.recommendation_card_json['summary'] ?? null
        : null,
  };

  const inserted = await pool.query<Record<string, unknown>>(
    `
      INSERT INTO analytics_recommendation_feedback (
        calc_run_id,
        forecast_id,
        product_id,
        rec_type,
        recommended_action_json,
        expert_decision,
        expert_qty,
        reason_code,
        comment,
        decided_by_user_id
      )
      VALUES ($1, $2, $3::uuid, $4, $5::jsonb, $6, $7, $8, $9, $10)
      RETURNING *
    `,
    [
      fc.calc_run_id,
      fc.id,
      fc.entity_id,
      fc.recommendation_type,
      JSON.stringify(snapshot),
      params.body.expertDecision,
      params.body.expertQty !== undefined && params.body.expertQty !== null
        ? params.body.expertQty
        : null,
      params.body.reasonCode,
      params.body.comment ?? null,
      params.actorUserId,
    ],
  );

  const row = inserted.rows[0]!;
  return {
    found: true,
    feedback: {
      id: String(row['id']),
      calcRunId: String(row['calc_run_id']),
      forecastId: toStrOrNull(row['forecast_id']),
      productId: String(row['product_id']),
      recType: String(row['rec_type']),
      expertDecision: row['expert_decision'] as ExpertDecision,
      expertQty: toStrOrNull(row['expert_qty']),
      reasonCode: row['reason_code'] as FeedbackReasonCode,
      comment: toStrOrNull(row['comment']),
      decidedByUserId: String(row['decided_by_user_id']),
      decidedAt: toIso(row['decided_at']),
      postEvalJson:
        row['post_eval_json'] && typeof row['post_eval_json'] === 'object'
          ? (row['post_eval_json'] as Record<string, unknown>)
          : null,
    },
  };
}

export async function listRecommendationFeedback(params: {
  productId?: string;
  limit?: number;
}): Promise<RecommendationFeedbackDto[]> {
  const limit = Math.min(200, Math.max(1, params.limit ?? 50));
  const res = params.productId
    ? await pool.query<Record<string, unknown>>(
        `
          SELECT * FROM analytics_recommendation_feedback
          WHERE product_id = $1::uuid
          ORDER BY decided_at DESC
          LIMIT $2
        `,
        [params.productId, limit],
      )
    : await pool.query<Record<string, unknown>>(
        `
          SELECT * FROM analytics_recommendation_feedback
          ORDER BY decided_at DESC
          LIMIT $1
        `,
        [limit],
      );

  return res.rows.map((row) => ({
    id: String(row['id']),
    calcRunId: String(row['calc_run_id']),
    forecastId: toStrOrNull(row['forecast_id']),
    productId: String(row['product_id']),
    recType: String(row['rec_type']),
    expertDecision: row['expert_decision'] as ExpertDecision,
    expertQty: toStrOrNull(row['expert_qty']),
    reasonCode: row['reason_code'] as FeedbackReasonCode,
    comment: toStrOrNull(row['comment']),
    decidedByUserId: String(row['decided_by_user_id']),
    decidedAt: toIso(row['decided_at']),
    postEvalJson:
      row['post_eval_json'] && typeof row['post_eval_json'] === 'object'
        ? (row['post_eval_json'] as Record<string, unknown>)
        : null,
  }));
}
