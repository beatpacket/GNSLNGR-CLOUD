import type { PoolClient } from 'pg';
import {
  DEFAULT_STOCK_HEALTH_THRESHOLDS,
  STOCK_HEALTH_LABELS_RU,
  STOCK_HEALTH_REASON_CODES,
  STOCK_HEALTH_STATUSES,
  type AnalyticsInventoryHealthQuery,
  type InventoryHealthItemDto,
  type InventoryHealthSummaryDto,
  type StockHealthReasonCode,
  type StockHealthStatus,
  type StockHealthStatusSummaryDto,
  type StockHealthThresholds,
} from '../../../shared/analytics-stage2b43.ts';
import type { StrategicRole } from '../../../shared/analytics-stage2b42.ts';
import { pool } from '../infrastructure/database/pool.ts';
import type { StockSyncStatus } from '../services/stock-health-classifier.ts';

export const DEFAULT_STOCK_HEALTH_FORMULA_VERSION = 'stage2b43_v1';

export interface LoadedStockHealthConfig {
  formulaVersion: string;
  thresholds: StockHealthThresholds;
}

function getPositiveNumber(obj: unknown, key: string, fallback: number): number {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return fallback;
  const raw = (obj as Record<string, unknown>)[key];
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function toDateOnly(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return null;
}

function round(val: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

export async function loadStockHealthConfig(client?: PoolClient): Promise<LoadedStockHealthConfig> {
  const executor = client ?? pool;
  const res = await executor.query<{ key: string; value: unknown }>(
    `
      SELECT key, value
      FROM system_settings
      WHERE key = ANY($1::text[])
    `,
    [['analytics.stock_health_thresholds', 'analytics.stock_health_formula_version']],
  );
  const map = new Map<string, unknown>();
  for (const row of res.rows) {
    map.set(row.key, row.value);
  }

  const rawVer = map.get('analytics.stock_health_formula_version');
  const formulaVersion =
    typeof rawVer === 'string' && rawVer.trim().length > 0
      ? rawVer.trim()
      : DEFAULT_STOCK_HEALTH_FORMULA_VERSION;

  const rawT = map.get('analytics.stock_health_thresholds');
  const profileRaw =
    rawT && typeof rawT === 'object' && !Array.isArray(rawT)
      ? (rawT as Record<string, unknown>)['profile']
      : undefined;

  const d = DEFAULT_STOCK_HEALTH_THRESHOLDS;
  const thresholds: StockHealthThresholds = {
    profile: typeof profileRaw === 'string' && profileRaw.trim() ? profileRaw.trim() : d.profile,
    newArrivalDays: getPositiveNumber(rawT, 'newArrivalDays', d.newArrivalDays),
    deficitDocDays: getPositiveNumber(rawT, 'deficitDocDays', d.deficitDocDays),
    deficitSalesWindowDays: getPositiveNumber(
      rawT,
      'deficitSalesWindowDays',
      d.deficitSalesWindowDays,
    ),
    lowDocDays: getPositiveNumber(rawT, 'lowDocDays', d.lowDocDays),
    slowNoSaleDays: getPositiveNumber(rawT, 'slowNoSaleDays', d.slowNoSaleDays),
    deadNoSaleDays: getPositiveNumber(rawT, 'deadNoSaleDays', d.deadNoSaleDays),
    deadNoMoveDays: getPositiveNumber(rawT, 'deadNoMoveDays', d.deadNoMoveDays),
    excessDocDays: getPositiveNumber(rawT, 'excessDocDays', d.excessDocDays),
    minInStockDaysForAds: getPositiveNumber(rawT, 'minInStockDaysForAds', d.minInStockDaysForAds),
    minActiveMonthsForExcess: getPositiveNumber(
      rawT,
      'minActiveMonthsForExcess',
      d.minActiveMonthsForExcess,
    ),
  };

  return { formulaVersion, thresholds };
}

export interface DayBoundarySlice {
  date: string;
  startMs: number;
  endMsExclusive: number;
}

export interface DailyStockReconstructionResult {
  inStockDays: number | null;
  oosDays: number | null;
  unknownStockDays: number;
  netQtyInConfirmedInStockDays: number;
  sumConfirmedStockQtyDays: number;
}

/**
 * Pure per-day stock reconstruction from current confirmed anchor balance + descending
 * non-excluded stock movements.
 *
 * Strict Stage 2B.4.3 invariants:
 * - Unknown / unreliable current balance => inStockDays = null, oosDays = null, unknownStockDays = total days.
 * - Any day intersecting or preceding an open movement_chain_gap cutoff => unknown_stock_days.
 * - Any day where reconstructed historical stock drops below 0 => unknown_stock_days (never OOS, never in-stock).
 * - Confirmed OOS days (qty === 0 throughout) are counted in oosDays, NOT in inStockDays,
 *   so zero sales on OOS days do NOT reduce ADS_oos.
 * - inStockDays + oosDays + unknownStockDays === days.length (when confirmed or unknown).
 */
export function reconstructDailyStockMetrics(params: {
  stockSyncStatus: StockSyncStatus;
  anchorQty: number | null;
  anchorUpdatedAtMs: number | null;
  baselineMs: number;
  gapCutoffMs: number | null;
  movesDesc: ReadonlyArray<{ tsMs: number; delta: number }>;
  days: ReadonlyArray<DayBoundarySlice>;
  dailyNetQtyByDate: ReadonlyMap<string, number> | undefined;
}): DailyStockReconstructionResult {
  const totalDays = params.days.length;
  if (
    totalDays === 0 ||
    params.stockSyncStatus !== 'ok' ||
    params.anchorQty === null ||
    params.anchorUpdatedAtMs === null
  ) {
    return {
      inStockDays: null,
      oosDays: null,
      unknownStockDays: totalDays,
      netQtyInConfirmedInStockDays: 0,
      sumConfirmedStockQtyDays: 0,
    };
  }

  const lastDayEndMs = params.days[totalDays - 1]!.endMsExclusive;
  const firstDayStartMs = params.days[0]!.startMs;
  const anchorMs = Math.max(params.baselineMs, params.anchorUpdatedAtMs, lastDayEndMs);

  // Build backward constant-stock segments [startMs, endMs, qty] ordered descending by time.
  const segments: Array<{ startMs: number; endMs: number; qty: number }> = [];
  let qty = params.anchorQty;
  let segEndMs = anchorMs;
  for (const mv of params.movesDesc) {
    if (mv.tsMs <= segEndMs) {
      if (mv.tsMs < segEndMs) {
        segments.push({ startMs: mv.tsMs, endMs: segEndMs, qty });
      }
      segEndMs = mv.tsMs;
    }
    qty -= mv.delta;
  }
  if (firstDayStartMs < segEndMs) {
    segments.push({ startMs: firstDayStartMs, endMs: segEndMs, qty });
  }

  // Segments are descending in time; reverse for linear two-pointer scan across ascending days.
  segments.reverse();

  let inStockDays = 0;
  let oosDays = 0;
  let unknownStockDays = 0;
  let netQtyInConfirmedInStockDays = 0;
  let sumConfirmedStockQtyDays = 0;

  let segIdx = 0;
  for (let dIdx = 0; dIdx < totalDays; dIdx += 1) {
    const day = params.days[dIdx]!;
    if (params.gapCutoffMs !== null && params.gapCutoffMs >= day.startMs) {
      unknownStockDays += 1;
      continue;
    }

    const dayDur = day.endMsExclusive - day.startMs;
    if (dayDur <= 0) {
      unknownStockDays += 1;
      continue;
    }

    while (segIdx < segments.length && segments[segIdx]!.endMs <= day.startMs) {
      segIdx += 1;
    }

    let inStockMs = 0;
    let hasNegativeSeg = false;
    let weightedQtyMs = 0;

    let k = segIdx;
    while (k < segments.length && segments[k]!.startMs < day.endMsExclusive) {
      const seg = segments[k]!;
      const oStart = Math.max(seg.startMs, day.startMs);
      const oEnd = Math.min(seg.endMs, day.endMsExclusive);
      const overlap = oEnd - oStart;
      if (overlap > 0) {
        if (seg.qty < -1e-6) {
          hasNegativeSeg = true;
        } else if (seg.qty > 1e-6) {
          inStockMs += overlap;
          weightedQtyMs += seg.qty * overlap;
        }
      }
      k += 1;
    }

    if (hasNegativeSeg) {
      unknownStockDays += 1;
      continue;
    }

    const avgDayQty = weightedQtyMs / dayDur;
    sumConfirmedStockQtyDays += Math.max(0, avgDayQty);

    if (inStockMs > 0) {
      inStockDays += 1;
      const dayNetQty = params.dailyNetQtyByDate?.get(day.date) ?? 0;
      if (dayNetQty > 0) {
        netQtyInConfirmedInStockDays += dayNetQty;
      }
    } else {
      oosDays += 1;
    }
  }

  return {
    inStockDays,
    oosDays,
    unknownStockDays,
    netQtyInConfirmedInStockDays: round(netQtyInConfirmedInStockDays, 3),
    sumConfirmedStockQtyDays: round(sumConfirmedStockQtyDays, 3),
  };
}

/**
 * Computes diff in calendar days (asOfDate - targetDate). Returns null when targetDate is null.
 */
export function diffCalendarDays(asOfIso: string, targetIso: string | null): number | null {
  if (!targetIso) return null;
  const a = Date.parse(`${asOfIso}T00:00:00Z`);
  const b = Date.parse(`${targetIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86_400_000);
}

/**
 * Strips purchase cost price details from healthReasonDetails when cost visibility is denied.
 */
export function sanitizeHealthReasonDetails(
  raw: unknown,
  costVisible: boolean,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  if (costVisible) {
    return raw as Record<string, unknown>;
  }
  const copy: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if ('unitPurchasePrice' in copy) {
    copy['unitPurchasePrice'] = null;
  }
  return copy;
}

export async function queryInventoryHealthOverviewAndList(params: {
  calcRunId: string;
  query: AnalyticsInventoryHealthQuery;
  costVisible: boolean;
  baselineDate: string | null;
  thresholds: StockHealthThresholds;
}): Promise<{
  summary: InventoryHealthSummaryDto;
  items: InventoryHealthItemDto[];
  total: number;
}> {
  const { calcRunId, query: q, costVisible } = params;

  // 1. Summary over active snapshot rows (full diagnostic picture, aligned with Variant A & benchmarks).
  const summaryRes = await pool.query<{
    total_active_sku: number;
    eligible_sku: number;
    excluded_sku: number;
    new_arrival_protected: number;
    insuff_stock_unknown: number;
    insuff_negative: number;
    insuff_mismatch: number;
    insuff_multi_wh: number;
    insuff_missing_balance: number;
    gap_affected_sku: number;
    pos_stock_sku: number;
    with_purchase_price: number;
    with_last_cost_fallback: number;
    missing_purchase_price: number;
    total_known_purchase_val: string | null;
    total_known_retail_val: string;
    with_retail_price: number;
    sku_with_confirmed_in_stock: number;
    sku_with_unknown_stock_days: number;
    avg_in_stock_ratio: string | null;
  }>(
    `
      SELECT
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true)::int AS total_active_sku,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND is_excluded_from_assortment_analytics = false)::int AS eligible_sku,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND is_excluded_from_assortment_analytics = true)::int AS excluded_sku,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND is_new_arrival_protected = true)::int AS new_arrival_protected,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'insufficient_data' AND health_reason_code = 'stock_unknown')::int AS insuff_stock_unknown,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'insufficient_data' AND health_reason_code = 'negative_balance')::int AS insuff_negative,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'insufficient_data' AND health_reason_code = 'physical_vs_ledger_mismatch')::int AS insuff_mismatch,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'insufficient_data' AND health_reason_code = 'multi_warehouse_incomplete')::int AS insuff_multi_wh,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'insufficient_data' AND health_reason_code = 'missing_balance')::int AS insuff_missing_balance,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND COALESCE((health_reason_details->>'hasMovementChainGap')::boolean, false) = true)::int AS gap_affected_sku,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap'))::int AS pos_stock_sku,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_purchase_source = 'products.last_purchase_price')::int AS with_purchase_price,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_purchase_source = 'products.last_cost')::int AS with_last_cost_fallback,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_purchase IS NULL)::int AS missing_purchase_price,
        SUM(stock_value_purchase) FILTER (WHERE is_active_at_snapshot = true AND stock_value_purchase IS NOT NULL)::numeric(14, 2)::text AS total_known_purchase_val,
        COALESCE(SUM(stock_value_retail) FILTER (WHERE is_active_at_snapshot = true AND stock_value_retail IS NOT NULL), 0)::numeric(14, 2)::text AS total_known_retail_val,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_retail IS NOT NULL)::int AS with_retail_price,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND in_stock_days IS NOT NULL AND in_stock_days > 0)::int AS sku_with_confirmed_in_stock,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND unknown_stock_days > 0)::int AS sku_with_unknown_stock_days,
        ROUND(AVG(in_stock_ratio) FILTER (WHERE is_active_at_snapshot = true AND in_stock_ratio IS NOT NULL), 4)::text AS avg_in_stock_ratio
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
        AND stock_health IS NOT NULL
    `,
    [calcRunId],
  );
  const sr = summaryRes.rows[0]!;

  // 2. Breakdown by all 7 canonical BR-066 statuses.
  const byStatusRes = await pool.query<{
    stock_health: string;
    sku_count: number;
    pos_sku_count: number;
    protected_sku_count: number;
    purchase_val: string | null;
    purchase_known_count: number;
    purchase_missing_count: number;
    retail_val: string | null;
    retail_known_count: number;
  }>(
    `
      SELECT
        stock_health,
        COUNT(*)::int AS sku_count,
        COUNT(*) FILTER (WHERE current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap'))::int AS pos_sku_count,
        COUNT(*) FILTER (WHERE is_protected_role = true)::int AS protected_sku_count,
        SUM(stock_value_purchase) FILTER (WHERE stock_value_purchase IS NOT NULL)::numeric(14, 2)::text AS purchase_val,
        COUNT(*) FILTER (WHERE stock_value_purchase IS NOT NULL)::int AS purchase_known_count,
        COUNT(*) FILTER (WHERE current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_purchase IS NULL)::int AS purchase_missing_count,
        SUM(stock_value_retail) FILTER (WHERE stock_value_retail IS NOT NULL)::numeric(14, 2)::text AS retail_val,
        COUNT(*) FILTER (WHERE stock_value_retail IS NOT NULL)::int AS retail_known_count
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
        AND is_active_at_snapshot = true
        AND stock_health IS NOT NULL
      GROUP BY stock_health
    `,
    [calcRunId],
  );

  const statusMap = new Map(byStatusRes.rows.map((r) => [r.stock_health, r]));
  const byStatus: StockHealthStatusSummaryDto[] = STOCK_HEALTH_STATUSES.map((status) => {
    const row = statusMap.get(status);
    return {
      status,
      labelRu: STOCK_HEALTH_LABELS_RU[status],
      skuCount: row?.sku_count ?? 0,
      positiveStockSkuCount: row?.pos_sku_count ?? 0,
      protectedRoleSkuCount: row?.protected_sku_count ?? 0,
      stockValuePurchase: costVisible ? (row?.purchase_val ?? null) : null,
      stockValuePurchaseKnownSkuCount: row?.purchase_known_count ?? 0,
      stockValuePurchaseMissingSkuCount: row?.purchase_missing_count ?? 0,
      stockValueRetail: row?.retail_val ?? null,
      stockValueRetailKnownSkuCount: row?.retail_known_count ?? 0,
    };
  });

  const knownPurchaseSkus = sr.with_purchase_price + sr.with_last_cost_fallback;
  const purchaseCoveragePct =
    sr.pos_stock_sku > 0 ? ((knownPurchaseSkus / sr.pos_stock_sku) * 100).toFixed(2) : '0.00';

  const summary: InventoryHealthSummaryDto = {
    totalActiveSkuCount: sr.total_active_sku,
    eligibleSkuCount: sr.eligible_sku,
    excludedSkuCount: sr.excluded_sku,
    newArrivalProtectedCount: sr.new_arrival_protected,
    insufficientBreakdown: {
      stockUnknown: sr.insuff_stock_unknown,
      negativeBalance: sr.insuff_negative,
      physicalVsLedgerMismatch: sr.insuff_mismatch,
      multiWarehouseIncomplete: sr.insuff_multi_wh,
      missingBalance: sr.insuff_missing_balance,
    },
    gapAffectedSkuCount: sr.gap_affected_sku,
    baselineDate: params.baselineDate,
    baselineNote: params.baselineDate
      ? `Опорный снимок остатков (baseline): ${params.baselineDate}. Для периодов до baseline используется обратная реконструкция по stock_movements с остановкой на movement_chain_gap и неизвестных остатках.`
      : 'Активный опорный снимок остатков (baseline) не найден; исторические интервалы помечаются как unknown.',
    costVisible,
    valuationCoverage: {
      positiveStockSkuCount: sr.pos_stock_sku,
      withPurchasePriceCount: sr.with_purchase_price,
      withLastCostFallbackCount: sr.with_last_cost_fallback,
      missingPurchasePriceCount: sr.missing_purchase_price,
      purchasePriceCoveragePct: purchaseCoveragePct,
      totalKnownPurchaseValue: costVisible ? sr.total_known_purchase_val : null,
      totalKnownRetailValue: sr.total_known_retail_val,
      withRetailPriceCount: sr.with_retail_price,
      valuationNote: costVisible
        ? `Частичная оценка не является полной стоимостью склада: закупочная цена известна для ${knownPurchaseSkus} из ${sr.pos_stock_sku} SKU с положительным остатком (${purchaseCoveragePct}%); ${sr.missing_purchase_price} SKU имеют stock_value_purchase = NULL.`
        : 'Закупочная стоимость скрыта правами доступа (требуется purchases.read или finance.read).',
    },
    byStatus,
    oosSummary: {
      skuWithConfirmedInStockDays: sr.sku_with_confirmed_in_stock,
      skuWithUnknownStockDays: sr.sku_with_unknown_stock_days,
      avgInStockRatio: sr.avg_in_stock_ratio,
    },
  };

  // 3. Build filtered item list query with strictly parameterized predicates.
  const clauses: string[] = [`s.calc_run_id = $1`, `s.stock_health IS NOT NULL`];
  const values: unknown[] = [calcRunId];
  let idx = 2;

  if (!q.includeArchived) clauses.push(`s.is_active_at_snapshot = true`);
  if (!q.includeExcluded) clauses.push(`s.is_excluded_from_assortment_analytics = false`);
  if (q.stockHealth) {
    clauses.push(`s.stock_health = $${idx++}`);
    values.push(q.stockHealth);
  }
  if (q.healthReasonCode) {
    clauses.push(`s.health_reason_code = $${idx++}`);
    values.push(q.healthReasonCode);
  }
  if (q.strategicRole) {
    clauses.push(`s.strategic_role = $${idx++}`);
    values.push(q.strategicRole);
  }
  if (q.categoryId) {
    clauses.push(`p.category_id = $${idx++}::uuid`);
    values.push(q.categoryId);
  }
  if (q.warehouseId) {
    clauses.push(`s.warehouse_id = $${idx++}::uuid`);
    values.push(q.warehouseId);
  }
  if (q.onlyProtected) clauses.push(`s.is_protected_role = true`);
  if (q.onlyNewArrivals) clauses.push(`s.is_new_arrival_protected = true`);
  if (q.onlyHighGapRisk) {
    clauses.push(
      `COALESCE((s.health_reason_details->>'hasMovementChainGap')::boolean, false) = true`,
    );
  }
  if (q.search && q.search.trim().length > 0) {
    const pattern = `%${q.search.trim()}%`;
    clauses.push(`(p.name ILIKE $${idx} OR COALESCE(p.sku, '') ILIKE $${idx})`);
    values.push(pattern);
    idx += 1;
  }

  const whereSql = clauses.join(' AND ');

  const countRes = await pool.query<{ total: number }>(
    `
      SELECT COUNT(*)::int AS total
      FROM analytics_assortment_snapshots s
      JOIN products p ON p.id = s.product_id
      WHERE ${whereSql}
    `,
    values,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const effectiveSortBy =
    !costVisible && q.sortBy === 'stockValuePurchase' ? 'stockValueRetail' : q.sortBy;
  const sortDir = q.sortDir === 'asc' ? 'ASC' : 'DESC';

  let orderExpr: string;
  switch (effectiveSortBy) {
    case 'stockValuePurchase':
      orderExpr = `s.stock_value_purchase ${sortDir} NULLS LAST`;
      break;
    case 'stockValueRetail':
      orderExpr = `s.stock_value_retail ${sortDir} NULLS LAST`;
      break;
    case 'daysOfStockLeft':
      orderExpr = `s.days_of_stock_left ${sortDir} NULLS LAST`;
      break;
    case 'turnoverDays':
      orderExpr = `s.turnover_days ${sortDir} NULLS LAST`;
      break;
    case 'avgDailySalesOos':
      orderExpr = `s.avg_daily_sales_oos ${sortDir} NULLS LAST`;
      break;
    case 'daysWithoutSales':
      orderExpr = `s.days_without_sales ${sortDir} NULLS LAST`;
      break;
    case 'daysWithoutMovements':
      orderExpr = `s.days_without_movements ${sortDir} NULLS LAST`;
      break;
    case 'daysSinceLastInflow':
      orderExpr = `s.days_since_last_inflow ${sortDir} NULLS LAST`;
      break;
    case 'currentPhysicalQty':
      orderExpr = `s.current_physical_qty ${sortDir} NULLS LAST`;
      break;
    case 'inStockRatio':
      orderExpr = `s.in_stock_ratio ${sortDir} NULLS LAST`;
      break;
    case 'productName':
      orderExpr = `p.name ${sortDir}`;
      break;
    default:
      orderExpr = `s.stock_value_retail ${sortDir} NULLS LAST`;
  }

  const offset = (q.page - 1) * q.pageSize;
  const limitParamIdx = idx;
  const offsetParamIdx = idx + 1;

  const basketRunRes = await pool.query<{ id: string }>(
    `
      SELECT id FROM analytics_calc_runs
      WHERE metric_family = 'product_relations' AND is_published = true AND status = 'completed'
      LIMIT 1
    `,
  );
  const basketRunId = basketRunRes.rows[0]?.id ?? null;
  const basketParamIdx = idx + 2;

  const itemsRes = await pool.query<{
    product_id: string;
    warehouse_id: string;
    product_name: string;
    sku: string | null;
    category_id: string | null;
    category_name: string | null;
    is_active_at_snapshot: boolean;
    is_excluded_from_assortment_analytics: boolean;
    stock_health: string;
    health_reason_code: string;
    health_reason_details: unknown;
    is_new_arrival_protected: boolean;
    strategic_role: string;
    is_protected_role: boolean;
    suggested_strategic_role: string | null;
    abc_revenue_class: string | null;
    xyz_class: string | null;
    demand_pattern: string;
    current_physical_qty: string | null;
    current_reserved_qty: string | null;
    current_available_qty: string | null;
    stock_sync_status: string;
    in_stock_days: number | null;
    oos_days: number | null;
    unknown_stock_days: number | null;
    in_stock_ratio: string | null;
    avg_daily_sales_oos: string | null;
    avg_confirmed_stock: string | null;
    days_of_stock_left: string | null;
    months_of_stock_coverage: string | null;
    turnover_days: string | null;
    last_sale_date: string | Date | null;
    last_movement_date: string | Date | null;
    last_inflow_date: string | Date | null;
    days_without_sales: number | null;
    days_without_movements: number | null;
    days_since_last_inflow: number | null;
    sold_180d_qty: string | null;
    stock_value_purchase: string | null;
    stock_value_purchase_source: string | null;
    stock_value_retail: string | null;
    basket_companions_count: number;
    reliability_status: string;
  }>(
    `
      SELECT
        s.product_id,
        s.warehouse_id,
        p.name AS product_name,
        p.sku,
        p.category_id,
        c.name AS category_name,
        s.is_active_at_snapshot,
        s.is_excluded_from_assortment_analytics,
        s.stock_health,
        s.health_reason_code,
        s.health_reason_details,
        s.is_new_arrival_protected,
        s.strategic_role,
        s.is_protected_role,
        s.suggested_strategic_role,
        s.abc_revenue_class,
        s.xyz_class,
        s.demand_pattern,
        s.current_physical_qty::text,
        s.current_reserved_qty::text,
        s.current_available_qty::text,
        s.stock_sync_status,
        s.in_stock_days,
        s.oos_days,
        s.unknown_stock_days,
        s.in_stock_ratio::text,
        s.avg_daily_sales_oos::text,
        s.avg_confirmed_stock::text,
        s.days_of_stock_left::text,
        s.months_of_stock_coverage::text,
        s.turnover_days::text,
        s.last_sale_date,
        s.last_movement_date,
        s.last_inflow_date,
        s.days_without_sales,
        s.days_without_movements,
        s.days_since_last_inflow,
        s.sold_180d_qty::text,
        s.stock_value_purchase::text,
        s.stock_value_purchase_source,
        s.stock_value_retail::text,
        COALESCE(bp.companions_cnt, 0)::int AS basket_companions_count,
        s.reliability_status
      FROM analytics_assortment_snapshots s
      JOIN products p ON p.id = s.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN (
        SELECT anchor_product_id, COUNT(DISTINCT companion_product_id)::int AS companions_cnt
        FROM analytics_basket_pairs
        WHERE calc_run_id = $${basketParamIdx}::uuid
        GROUP BY anchor_product_id
      ) bp ON bp.anchor_product_id = s.product_id
      WHERE ${whereSql}
      ORDER BY ${orderExpr}, s.product_id ASC
      LIMIT $${limitParamIdx}
      OFFSET $${offsetParamIdx}
    `,
    [...values, q.pageSize, offset, basketRunId],
  );

  const validReasonSet = new Set<string>(STOCK_HEALTH_REASON_CODES);

  const items: InventoryHealthItemDto[] = itemsRes.rows.map((r) => {
    const status = (
      STOCK_HEALTH_STATUSES.includes(r.stock_health as StockHealthStatus)
        ? r.stock_health
        : 'insufficient_data'
    ) as StockHealthStatus;
    const reasonCode = (
      validReasonSet.has(r.health_reason_code) ? r.health_reason_code : 'stock_unknown'
    ) as StockHealthReasonCode;

    return {
      productId: r.product_id,
      warehouseId: r.warehouse_id,
      productName: r.product_name,
      sku: r.sku,
      categoryId: r.category_id,
      categoryName: r.category_name,
      isActiveAtSnapshot: r.is_active_at_snapshot,
      isExcludedFromAssortmentAnalytics: r.is_excluded_from_assortment_analytics,
      stockHealth: status,
      stockHealthLabelRu: STOCK_HEALTH_LABELS_RU[status],
      healthReasonCode: reasonCode,
      healthReasonDetails: sanitizeHealthReasonDetails(r.health_reason_details, costVisible),
      isNewArrivalProtected: r.is_new_arrival_protected,
      strategicRole: r.strategic_role as StrategicRole,
      isProtectedRole: r.is_protected_role,
      suggestedStrategicRole: r.suggested_strategic_role as StrategicRole | null,
      abcRevenueClass: r.abc_revenue_class,
      xyzClass: r.xyz_class,
      demandPattern: r.demand_pattern,
      currentPhysicalQty: r.current_physical_qty,
      currentReservedQty: r.current_reserved_qty,
      currentAvailableQty: r.current_available_qty,
      stockSyncStatus: r.stock_sync_status,
      inStockDays: r.in_stock_days,
      oosDays: r.oos_days,
      unknownStockDays: r.unknown_stock_days,
      inStockRatio: r.in_stock_ratio,
      avgDailySalesOos: r.avg_daily_sales_oos,
      avgConfirmedStock: r.avg_confirmed_stock,
      daysOfStockLeft: r.days_of_stock_left,
      monthsOfStockCoverage: r.months_of_stock_coverage,
      turnoverDays: r.turnover_days,
      lastSaleDate: toDateOnly(r.last_sale_date),
      lastMovementDate: toDateOnly(r.last_movement_date),
      lastInflowDate: toDateOnly(r.last_inflow_date),
      daysWithoutSales: r.days_without_sales,
      daysWithoutMovements: r.days_without_movements,
      daysSinceLastInflow: r.days_since_last_inflow,
      sold180dQty: r.sold_180d_qty ?? '0.000',
      stockValuePurchase: costVisible ? r.stock_value_purchase : null,
      stockValuePurchaseSource: costVisible ? r.stock_value_purchase_source : null,
      stockValueRetail: r.stock_value_retail,
      basketCompanionsCount: r.basket_companions_count,
      reliabilityStatus: r.reliability_status,
    };
  });

  return { summary, items, total };
}
