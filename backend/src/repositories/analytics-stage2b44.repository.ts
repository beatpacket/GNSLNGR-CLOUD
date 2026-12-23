import type { PoolClient } from 'pg';
import type { AnalyticsCalcRunDto } from '../../../shared/analytics.ts';
import {
  DEFAULT_MARGIN_RELIABILITY_THRESHOLDS,
  DEFAULT_RFM_THRESHOLDS,
  ESTIMATED_MARGIN_TAG,
  RFM_PARTIAL_HISTORY_DISCLAIMER,
  RFM_SEGMENT_LABELS_RU,
  RFM_SEGMENTS,
  type AnalyticsInventoryEconomicsResponse,
  type AnalyticsMarginQuery,
  type AnalyticsMarginResponse,
  type AnalyticsRfmCustomersQuery,
  type AnalyticsRfmSummaryResponse,
  type EconomicsBucketDto,
  type MarginCategoryRowDto,
  type MarginItemDto,
  type MarginOverlapValidationDto,
  type MarginReliabilityThresholds,
  type RfmCustomerItemDto,
  type RfmSegment,
  type RfmSegmentSummaryDto,
  type RfmThresholds,
} from '../../../shared/analytics-stage2b44.ts';
import {
  STOCK_HEALTH_LABELS_RU,
  STOCK_HEALTH_STATUSES,
  type StockHealthStatus,
} from '../../../shared/analytics-stage2b43.ts';
import { pool } from '../infrastructure/database/pool.ts';
import { DEFAULT_STORE_TIMEZONE } from './analytics.repository.ts';
import { classifyRfmCustomer } from '../services/margin-rfm-calculator.ts';

export const DEFAULT_MARGIN_FORMULA_VERSION = 'stage2b44_v1';
export const DEFAULT_RFM_FORMULA_VERSION = 'stage2b44_v1';

function getPositiveNumber(obj: unknown, key: string, fallback: number): number {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return fallback;
  const raw = (obj as Record<string, unknown>)[key];
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function toDateOnly(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'string') return value.slice(0, 10);
  return null;
}

function round(val: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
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
      ? (row['exclusions_applied'] as Record<string, unknown>[])
      : [],
    requestedByUserId: row['requested_by_user_id'] ? String(row['requested_by_user_id']) : null,
    backgroundJobId: row['background_job_id'] ? String(row['background_job_id']) : null,
    historyDaysAvailable: Number(row['history_days_available'] ?? 0),
    completenessPct:
      row['completeness_pct'] !== null && row['completeness_pct'] !== undefined
        ? String(row['completeness_pct'])
        : null,
    reliabilityStatus: row['reliability_status'] as AnalyticsCalcRunDto['reliabilityStatus'],
    missingCostRowsCount: Number(row['missing_cost_rows_count'] ?? 0),
    openDiscrepanciesCount: Number(row['open_discrepancies_count'] ?? 0),
    limitationsNote: row['limitations_note'] ? String(row['limitations_note']) : null,
    status: row['status'] as AnalyticsCalcRunDto['status'],
    isPublished: Boolean(row['is_published']),
    publishedAt: toNullableIso(row['published_at']),
    requestSeq: Number(row['request_seq'] ?? 0),
    rowsProductMetrics: Number(row['rows_product_metrics'] ?? 0),
    rowsSalesMetrics: Number(row['rows_sales_metrics'] ?? 0),
    errorMessage: row['error_message'] ? String(row['error_message']) : null,
    queuedAt: toIso(row['queued_at']),
    startedAt: toIso(row['started_at']),
    finishedAt: toNullableIso(row['finished_at']),
    createdAt: toIso(row['created_at']),
  };
}

export async function loadMarginConfig(client?: PoolClient): Promise<{
  formulaVersion: string;
  thresholds: MarginReliabilityThresholds;
}> {
  const executor = client ?? pool;
  const res = await executor.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`,
    [['analytics.margin_formula_version', 'analytics.reliability_thresholds']],
  );
  const map = new Map(res.rows.map((r) => [r.key, r.value]));
  const rawVer = map.get('analytics.margin_formula_version');
  const rawTh = map.get('analytics.reliability_thresholds');
  const d = DEFAULT_MARGIN_RELIABILITY_THRESHOLDS;
  return {
    formulaVersion:
      typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim() : DEFAULT_MARGIN_FORMULA_VERSION,
    thresholds: {
      reliableCoveragePct: getPositiveNumber(rawTh, 'reliableCoveragePct', d.reliableCoveragePct),
      displayMinCoveragePct: getPositiveNumber(
        rawTh,
        'displayMinCoveragePct',
        d.displayMinCoveragePct,
      ),
    },
  };
}

export async function loadRfmConfig(client?: PoolClient): Promise<{
  storeTimezone: string;
  formulaVersion: string;
  thresholds: RfmThresholds;
}> {
  const executor = client ?? pool;
  const res = await executor.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`,
    [['store_timezone', 'analytics.rfm_formula_version', 'analytics.rfm_thresholds']],
  );
  const map = new Map(res.rows.map((r) => [r.key, r.value]));
  const rawTz = map.get('store_timezone');
  const rawVer = map.get('analytics.rfm_formula_version');
  const rawTh = map.get('analytics.rfm_thresholds');
  const profileRaw =
    rawTh && typeof rawTh === 'object' && !Array.isArray(rawTh)
      ? (rawTh as Record<string, unknown>)['profile']
      : undefined;
  const d = DEFAULT_RFM_THRESHOLDS;
  return {
    storeTimezone:
      typeof rawTz === 'string' && rawTz.trim() ? rawTz.trim() : DEFAULT_STORE_TIMEZONE,
    formulaVersion:
      typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim() : DEFAULT_RFM_FORMULA_VERSION,
    thresholds: {
      profile: typeof profileRaw === 'string' && profileRaw.trim() ? profileRaw.trim() : d.profile,
      tNewDays: getPositiveNumber(rawTh, 'tNewDays', d.tNewDays),
      tInactiveDays: getPositiveNumber(rawTh, 'tInactiveDays', d.tInactiveDays),
      tLostDays: getPositiveNumber(rawTh, 'tLostDays', d.tLostDays),
      fLoyalMin: getPositiveNumber(rawTh, 'fLoyalMin', d.fLoyalMin),
      mValuableWithF2: getPositiveNumber(rawTh, 'mValuableWithF2', d.mValuableWithF2),
      mValuableSingle: getPositiveNumber(rawTh, 'mValuableSingle', d.mValuableSingle),
    },
  };
}

export interface ProductDualMarginRaw {
  grossQtySold: number;
  grossRevenueRaw: number;
  factualCoveredQty: number;
  factualCoveredRevenue: number;
  factualCogs: number;
  hasAnyFactualCost: boolean;
  estimatedGrossCoveredQty: number;
  estimatedGrossCoveredRevenue: number;
  estimatedGrossCogs: number;
  estimatedReturnsCoveredAmount: number;
  estimatedReturnsCogs: number;
  hasAnyEstimatedCost: boolean;
}

/**
 * Loads strictly causal dual-contour margin inputs for the canonical window directly from
 * posted sale_items and return_items (excluding active analytics_excluded_documents).
 * Contour 2 strictly enforces pr.received_at <= s.sold_at (NO future price leakage!).
 */
export async function loadDualMarginInputsForWindow(params: {
  client: PoolClient;
  tz: string;
  windowStart: string;
  windowEnd: string;
  exclSaleDocIds: string[];
  exclSaleItemIds: string[];
  exclReturnDocIds: string[];
  exclReturnItemIds: string[];
}): Promise<{
  byKey: Map<string, ProductDualMarginRaw>;
  overlapValidation: MarginOverlapValidationDto;
}> {
  const { client, tz, windowStart, windowEnd } = params;

  const salesRes = await client.query<{
    warehouse_id: string;
    product_id: string;
    gross_qty: string;
    gross_rev: string;
    fact_cov_qty: string;
    fact_cov_rev: string;
    fact_cogs: string;
    fact_cnt: number;
    est_cov_qty: string;
    est_cov_rev: string;
    est_cogs: string;
    est_cnt: number;
    overlap_cnt: number;
    overlap_rev: string;
    overlap_fact_cogs: string;
    overlap_est_cogs: string;
  }>(
    `
      WITH si_enriched AS (
        SELECT
          s.warehouse_id,
          si.product_id,
          si.qty,
          si.line_total,
          si.unit_cost,
          (
            SELECT pri.unit_price
            FROM purchase_receipt_items pri
            JOIN purchase_receipts pr ON pr.id = pri.receipt_id
            WHERE pr.status = 'posted'
              AND pr.is_pre_cutover_test = false
              AND pri.product_id = si.product_id
              AND pri.unit_price > 0
              AND pr.received_at <= s.sold_at
            ORDER BY pr.received_at DESC, pr.created_at DESC, pri.id DESC
            LIMIT 1
          ) AS prior_purchase_price
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        WHERE s.status = 'posted'
          AND s.is_pre_cutover_test = false
          AND si.product_id IS NOT NULL
          AND (s.sold_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
          AND NOT (s.id = ANY($4::uuid[]))
          AND NOT (si.id = ANY($5::uuid[]))
      )
      SELECT
        warehouse_id,
        product_id,
        COALESCE(SUM(qty), 0)::text AS gross_qty,
        COALESCE(SUM(line_total), 0)::text AS gross_rev,
        COALESCE(SUM(qty) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0), 0)::text AS fact_cov_qty,
        COALESCE(SUM(line_total) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0), 0)::text AS fact_cov_rev,
        COALESCE(SUM(unit_cost * qty) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0), 0)::text AS fact_cogs,
        COUNT(*) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0)::int AS fact_cnt,
        COALESCE(SUM(qty) FILTER (WHERE prior_purchase_price IS NOT NULL), 0)::text AS est_cov_qty,
        COALESCE(SUM(line_total) FILTER (WHERE prior_purchase_price IS NOT NULL), 0)::text AS est_cov_rev,
        COALESCE(SUM(prior_purchase_price * qty) FILTER (WHERE prior_purchase_price IS NOT NULL), 0)::text AS est_cogs,
        COUNT(*) FILTER (WHERE prior_purchase_price IS NOT NULL)::int AS est_cnt,
        COUNT(*) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0 AND prior_purchase_price IS NOT NULL)::int AS overlap_cnt,
        COALESCE(SUM(line_total) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0 AND prior_purchase_price IS NOT NULL), 0)::text AS overlap_rev,
        COALESCE(SUM(unit_cost * qty) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0 AND prior_purchase_price IS NOT NULL), 0)::text AS overlap_fact_cogs,
        COALESCE(SUM(prior_purchase_price * qty) FILTER (WHERE unit_cost IS NOT NULL AND unit_cost > 0 AND prior_purchase_price IS NOT NULL), 0)::text AS overlap_est_cogs
      FROM si_enriched
      GROUP BY warehouse_id, product_id
    `,
    [tz, windowStart, windowEnd, params.exclSaleDocIds, params.exclSaleItemIds],
  );

  const returnsRes = await client.query<{
    warehouse_id: string;
    product_id: string;
    est_ret_rev: string;
    est_ret_cogs: string;
    est_ret_cnt: number;
  }>(
    `
      WITH ri_enriched AS (
        SELECT
          r.warehouse_id,
          ri.product_id,
          ri.qty,
          ri.line_total,
          (
            SELECT pri.unit_price
            FROM purchase_receipt_items pri
            JOIN purchase_receipts pr ON pr.id = pri.receipt_id
            WHERE pr.status = 'posted'
              AND pr.is_pre_cutover_test = false
              AND pri.product_id = ri.product_id
              AND pri.unit_price > 0
              AND pr.received_at <= r.returned_at
            ORDER BY pr.received_at DESC, pr.created_at DESC, pri.id DESC
            LIMIT 1
          ) AS prior_purchase_price
        FROM returns r
        JOIN return_items ri ON ri.return_id = r.id
        WHERE r.status = 'posted'
          AND r.return_type = 'customer_return'
          AND r.is_pre_cutover_test = false
          AND ri.product_id IS NOT NULL
          AND (r.returned_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
          AND NOT (r.id = ANY($4::uuid[]))
          AND NOT (ri.id = ANY($5::uuid[]))
      )
      SELECT
        warehouse_id,
        product_id,
        COALESCE(SUM(line_total) FILTER (WHERE prior_purchase_price IS NOT NULL), 0)::text AS est_ret_rev,
        COALESCE(SUM(prior_purchase_price * qty) FILTER (WHERE prior_purchase_price IS NOT NULL), 0)::text AS est_ret_cogs,
        COUNT(*) FILTER (WHERE prior_purchase_price IS NOT NULL)::int AS est_ret_cnt
      FROM ri_enriched
      GROUP BY warehouse_id, product_id
    `,
    [tz, windowStart, windowEnd, params.exclReturnDocIds, params.exclReturnItemIds],
  );

  const byKey = new Map<string, ProductDualMarginRaw>();
  let overlapCnt = 0;
  let overlapRev = 0;
  let overlapFactCogs = 0;
  let overlapEstCogs = 0;

  for (const r of salesRes.rows) {
    const key = `${r.warehouse_id}:${r.product_id}`;
    byKey.set(key, {
      grossQtySold: Number(r.gross_qty),
      grossRevenueRaw: Number(r.gross_rev),
      factualCoveredQty: Number(r.fact_cov_qty),
      factualCoveredRevenue: Number(r.fact_cov_rev),
      factualCogs: Number(r.fact_cogs),
      hasAnyFactualCost: Number(r.fact_cnt) > 0,
      estimatedGrossCoveredQty: Number(r.est_cov_qty),
      estimatedGrossCoveredRevenue: Number(r.est_cov_rev),
      estimatedGrossCogs: Number(r.est_cogs),
      estimatedReturnsCoveredAmount: 0,
      estimatedReturnsCogs: 0,
      hasAnyEstimatedCost: Number(r.est_cnt) > 0,
    });
    overlapCnt += Number(r.overlap_cnt);
    overlapRev += Number(r.overlap_rev);
    overlapFactCogs += Number(r.overlap_fact_cogs);
    overlapEstCogs += Number(r.overlap_est_cogs);
  }

  for (const r of returnsRes.rows) {
    const key = `${r.warehouse_id}:${r.product_id}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.estimatedReturnsCoveredAmount += Number(r.est_ret_rev);
      existing.estimatedReturnsCogs += Number(r.est_ret_cogs);
    } else if (Number(r.est_ret_cnt) > 0) {
      byKey.set(key, {
        grossQtySold: 0,
        grossRevenueRaw: 0,
        factualCoveredQty: 0,
        factualCoveredRevenue: 0,
        factualCogs: 0,
        hasAnyFactualCost: false,
        estimatedGrossCoveredQty: 0,
        estimatedGrossCoveredRevenue: 0,
        estimatedGrossCogs: 0,
        estimatedReturnsCoveredAmount: Number(r.est_ret_rev),
        estimatedReturnsCogs: Number(r.est_ret_cogs),
        hasAnyEstimatedCost: true,
      });
    }
  }

  const factMarginPct =
    overlapRev > 0 ? round(((overlapRev - overlapFactCogs) / overlapRev) * 100, 2) : null;
  const estMarginPct =
    overlapRev > 0 ? round(((overlapRev - overlapEstCogs) / overlapRev) * 100, 2) : null;
  const biasPp =
    factMarginPct !== null && estMarginPct !== null ? round(estMarginPct - factMarginPct, 2) : null;

  return {
    byKey,
    overlapValidation: {
      overlapRowsCount: overlapCnt,
      factualMarginPct: factMarginPct !== null ? factMarginPct.toFixed(2) : null,
      estimatedMarginPct: estMarginPct !== null ? estMarginPct.toFixed(2) : null,
      biasPp: biasPp !== null ? biasPp.toFixed(2) : null,
      note:
        overlapCnt > 0
          ? `Сравнение на ${overlapCnt} строках продаж, где известны ОБА источника (unit_cost и ближайшая предшествующая закупка received_at <= sold_at).`
          : 'Нет строк пересечения фактической и закупочной себестоимости в окне.',
    },
  };
}

export interface RebuildRfmResult {
  run: AnalyticsCalcRunDto;
  published: boolean;
  superseded: boolean;
  totalUnmergedCustomers: number;
  activeCustomers: number;
  zeroPurchaseCustomers: number;
  identifiedRevenueShareOfGrossPct: string;
}

export async function rebuildRfmMetricsForRun(params: {
  calcRunId: string;
}): Promise<RebuildRfmResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const runRes = await client.query<{ id: string; request_seq: string }>(
      `SELECT id, request_seq::text FROM analytics_calc_runs WHERE id = $1 FOR UPDATE`,
      [params.calcRunId],
    );
    if (!runRes.rows[0]) {
      throw new Error(`analytics_calc_runs row not found: ${params.calcRunId}`);
    }
    const currentRequestSeq = Number(runRes.rows[0].request_seq);

    const rfmConfig = await loadRfmConfig(client);
    const tz = rfmConfig.storeTimezone;

    // Deterministic asOfDate from active baseline completed_at in store timezone.
    const baselineRes = await client.query<{ baseline_date_local: string | null }>(
      `
        SELECT (completed_at AT TIME ZONE $1)::date::text AS baseline_date_local
        FROM stock_snapshots
        WHERE is_active_baseline = true AND status = 'completed'
        ORDER BY completed_at DESC NULLS LAST
        LIMIT 1
      `,
      [tz],
    );
    const dateRangeRes = await client.query<{ min_date: string | null; max_date: string | null }>(
      `
        SELECT
          MIN((sold_at AT TIME ZONE $1)::date)::text AS min_date,
          MAX((sold_at AT TIME ZONE $1)::date)::text AS max_date
        FROM sales
        WHERE status = 'posted'
          AND is_pre_cutover_test = false
      `,
      [tz],
    );
    const windowStart = dateRangeRes.rows[0]?.min_date ?? '2019-07-13';
    const asOfDate =
      baselineRes.rows[0]?.baseline_date_local ??
      dateRangeRes.rows[0]?.max_date ??
      new Date().toISOString().slice(0, 10);

    // Fetch active exclusions snapshot.
    const exclRes = await client.query<{
      id: string;
      exclusion_level: string;
      entity_type: string;
      document_id: string | null;
      document_item_id: string | null;
      external_id: string | null;
      exclusion_scope: string;
      reason: string;
    }>(
      `
        SELECT id, exclusion_level, entity_type, document_id, document_item_id, external_id, exclusion_scope, reason
        FROM analytics_excluded_documents
        WHERE is_active = true
        ORDER BY created_at ASC, id ASC
      `,
    );
    const exclSaleDocIds = exclRes.rows
      .filter((e) => e.exclusion_level === 'document' && e.entity_type === 'sale' && e.document_id)
      .map((e) => e.document_id as string);
    const exclSaleItemIds = exclRes.rows
      .filter(
        (e) =>
          e.exclusion_level === 'document_item' &&
          e.entity_type === 'sale_item' &&
          e.document_item_id,
      )
      .map((e) => e.document_item_id as string);
    const exclReturnDocIds = exclRes.rows
      .filter((e) => e.exclusion_level === 'document' && e.entity_type === 'return' && e.document_id)
      .map((e) => e.document_id as string);
    const exclReturnItemIds = exclRes.rows
      .filter(
        (e) =>
          e.exclusion_level === 'document_item' &&
          e.entity_type === 'return_item' &&
          e.document_item_id,
      )
      .map((e) => e.document_item_id as string);

    // Full store reconciliation (identified vs anonymous, never extrapolating).
    const reconRes = await client.query<{
      total_gross_rev: string;
      ident_gross_rev: string;
      anon_gross_rev: string;
      total_checks: number;
      ident_checks: number;
      anon_checks: number;
      total_returns: string;
      unlinked_returns_cnt: number;
      unlinked_returns_amt: string;
      merged_customers_cnt: number;
    }>(
      `
        WITH clean_sales AS (
          SELECT
            s.id AS sale_id,
            s.customer_id,
            SUM(si.line_total) AS sale_gross
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
            AND NOT (s.id = ANY($1::uuid[]))
            AND NOT (si.id = ANY($2::uuid[]))
          GROUP BY s.id, s.customer_id
        ),
        clean_returns AS (
          SELECT
            r.id AS return_id,
            r.customer_id,
            SUM(ri.line_total) AS ret_amt
          FROM returns r
          JOIN return_items ri ON ri.return_id = r.id
          WHERE r.status = 'posted'
            AND r.return_type = 'customer_return'
            AND r.is_pre_cutover_test = false
            AND NOT (r.id = ANY($3::uuid[]))
            AND NOT (ri.id = ANY($4::uuid[]))
          GROUP BY r.id, r.customer_id
        )
        SELECT
          (SELECT COALESCE(SUM(sale_gross), 0)::numeric(14,2)::text FROM clean_sales) AS total_gross_rev,
          (SELECT COALESCE(SUM(sale_gross) FILTER (WHERE customer_id IS NOT NULL), 0)::numeric(14,2)::text FROM clean_sales) AS ident_gross_rev,
          (SELECT COALESCE(SUM(sale_gross) FILTER (WHERE customer_id IS NULL), 0)::numeric(14,2)::text FROM clean_sales) AS anon_gross_rev,
          (SELECT COUNT(*)::int FROM clean_sales) AS total_checks,
          (SELECT COUNT(*) FILTER (WHERE customer_id IS NOT NULL)::int FROM clean_sales) AS ident_checks,
          (SELECT COUNT(*) FILTER (WHERE customer_id IS NULL)::int FROM clean_sales) AS anon_checks,
          (SELECT COALESCE(SUM(ret_amt), 0)::numeric(14,2)::text FROM clean_returns) AS total_returns,
          (SELECT COUNT(*) FILTER (WHERE customer_id IS NULL)::int FROM clean_returns) AS unlinked_returns_cnt,
          (SELECT COALESCE(SUM(ret_amt) FILTER (WHERE customer_id IS NULL), 0)::numeric(14,2)::text FROM clean_returns) AS unlinked_returns_amt,
          (SELECT COUNT(*)::int FROM customers WHERE merged_into_customer_id IS NOT NULL AND is_pre_cutover_test = false) AS merged_customers_cnt
      `,
      [exclSaleDocIds, exclSaleItemIds, exclReturnDocIds, exclReturnItemIds],
    );
    const rc = reconRes.rows[0]!;
    const totalGrossNum = Number(rc.total_gross_rev);
    const totalReturnsNum = Number(rc.total_returns);
    const totalNetNum = round(totalGrossNum - totalReturnsNum, 2);
    const identGrossNum = Number(rc.ident_gross_rev);
    const identShareGrossPct =
      totalGrossNum > 0 ? ((identGrossNum / totalGrossNum) * 100).toFixed(2) : '0.00';
    const identShareNetPct =
      totalNetNum > 0 ? ((identGrossNum / totalNetNum) * 100).toFixed(2) : '0.00';
    const identChecksSharePct =
      rc.total_checks > 0 ? ((rc.ident_checks / rc.total_checks) * 100).toFixed(2) : '0.00';

    // Per-customer metrics strictly for unmerged identified profiles (NO synthetic customers).
    const custRes = await client.query<{
      customer_id: string;
      first_purchase_at: Date | null;
      last_purchase_at: Date | null;
      recency_days: number | null;
      days_since_first: number | null;
      purchases_count: number;
      gross_spent: string;
      returns_count: number;
      returns_amount: string;
    }>(
      `
        WITH cust_sales AS (
          SELECT
            s.customer_id,
            MIN(s.sold_at) AS first_at,
            MAX(s.sold_at) AS last_at,
            COUNT(DISTINCT s.id)::int AS purchases_cnt,
            COALESCE(SUM(si.line_total), 0)::numeric(14,2) AS gross_amt
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
            AND s.customer_id IS NOT NULL
            AND NOT (s.id = ANY($1::uuid[]))
            AND NOT (si.id = ANY($2::uuid[]))
          GROUP BY s.customer_id
        ),
        cust_returns AS (
          SELECT
            r.customer_id,
            COUNT(DISTINCT r.id)::int AS returns_cnt,
            COALESCE(SUM(ri.line_total), 0)::numeric(14,2) AS returns_amt
          FROM returns r
          JOIN return_items ri ON ri.return_id = r.id
          WHERE r.status = 'posted'
            AND r.return_type = 'customer_return'
            AND r.is_pre_cutover_test = false
            AND r.customer_id IS NOT NULL
            AND NOT (r.id = ANY($3::uuid[]))
            AND NOT (ri.id = ANY($4::uuid[]))
          GROUP BY r.customer_id
        )
        SELECT
          c.id AS customer_id,
          cs.first_at AS first_purchase_at,
          cs.last_at AS last_purchase_at,
          CASE WHEN cs.last_at IS NOT NULL
            THEN ($5::date - (cs.last_at AT TIME ZONE $6)::date)::int
            ELSE NULL
          END AS recency_days,
          CASE WHEN cs.first_at IS NOT NULL
            THEN ($5::date - (cs.first_at AT TIME ZONE $6)::date)::int
            ELSE NULL
          END AS days_since_first,
          COALESCE(cs.purchases_cnt, 0)::int AS purchases_count,
          COALESCE(cs.gross_amt, 0)::numeric(14,2)::text AS gross_spent,
          COALESCE(cr.returns_cnt, 0)::int AS returns_count,
          COALESCE(cr.returns_amt, 0)::numeric(14,2)::text AS returns_amount
        FROM customers c
        LEFT JOIN cust_sales cs ON cs.customer_id = c.id
        LEFT JOIN cust_returns cr ON cr.customer_id = c.id
        WHERE c.merged_into_customer_id IS NULL
          AND c.is_pre_cutover_test = false
        ORDER BY c.id ASC
      `,
      [exclSaleDocIds, exclSaleItemIds, exclReturnDocIds, exclReturnItemIds, asOfDate, tz],
    );

    const limitationsNote = `partial_history: идентифицированные продажи составляют ${identShareGrossPct}% валовой выручки (${identShareNetPct}% чистой выручки) и ${identChecksSharePct}% чеков. Не привязаны к клиентам: ${rc.unlinked_returns_cnt} возвратов на ${rc.unlinked_returns_amt} ₽. Экстраполяция на всю клиентскую базу запрещена (D-06).`;

    await client.query(`DELETE FROM customer_metrics WHERE calc_run_id = $1`, [params.calcRunId]);

    let activeCustomers = 0;
    let zeroPurchaseCustomers = 0;
    const rowsToInsert = custRes.rows.map((r) => {
      const purchasesCount = Number(r.purchases_count);
      const grossSpent = Number(r.gross_spent);
      const returnsAmount = Number(r.returns_amount);
      const netSpent = round(grossSpent - returnsAmount, 2);

      if (purchasesCount > 0) activeCustomers += 1;
      else zeroPurchaseCustomers += 1;

      const classified = classifyRfmCustomer({
        purchasesCount,
        netSpent,
        recencyDays: r.recency_days,
        daysSinceFirstPurchase: r.days_since_first,
        thresholds: rfmConfig.thresholds,
      });

      const note =
        purchasesCount === 0
          ? 'Профиль без подтверждённых продаж (F=0); сегмент и средний чек не присваиваются (NULL).'
          : limitationsNote;

      return {
        customerId: r.customer_id,
        firstPurchaseAt: r.first_purchase_at,
        lastPurchaseAt: r.last_purchase_at,
        recencyDays: r.recency_days,
        purchasesCount,
        grossSpent: grossSpent.toFixed(2),
        returnsCount: Number(r.returns_count),
        returnsAmount: returnsAmount.toFixed(2),
        netSpent: netSpent.toFixed(2),
        avgCheck: classified.avgCheck !== null ? classified.avgCheck.toFixed(2) : null,
        rScore: classified.rScore,
        fScore: classified.fScore,
        mScore: classified.mScore,
        rfmSegment: classified.rfmSegment,
        reliabilityStatus: 'partial_history' as const,
        limitationsNote: note,
      };
    });

    const chunkSize = 250;
    for (let offset = 0; offset < rowsToInsert.length; offset += chunkSize) {
      const chunk = rowsToInsert.slice(offset, offset + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      let idx = 1;
      for (const row of chunk) {
        placeholders.push(
          `($${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++})`,
        );
        values.push(
          params.calcRunId,
          row.customerId,
          row.firstPurchaseAt,
          row.lastPurchaseAt,
          row.recencyDays,
          row.purchasesCount,
          row.grossSpent,
          row.returnsCount,
          row.returnsAmount,
          row.netSpent,
          row.avgCheck,
          row.rScore,
          row.fScore,
          row.mScore,
          row.rfmSegment,
          row.reliabilityStatus,
          row.limitationsNote,
        );
      }
      await client.query(
        `
          INSERT INTO customer_metrics (
            calc_run_id, customer_id, first_purchase_at, last_purchase_at, recency_days,
            purchases_count, gross_spent, returns_count, returns_amount, net_spent, avg_check,
            r_score, f_score, m_score, rfm_segment, reliability_status, limitations_note
          )
          VALUES ${placeholders.join(',\n')}
        `,
        values,
      );
    }

    // Atomic publish under family-specific advisory lock.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('analytics_publish:customer_metrics', 0))`,
    );
    const currentPubRes = await client.query<{ id: string; request_seq: string }>(
      `
        SELECT id, request_seq::text
        FROM analytics_calc_runs
        WHERE metric_family = 'customer_metrics' AND is_published = true
        LIMIT 1
        FOR UPDATE
      `,
    );
    const currentPub = currentPubRes.rows[0];
    const shouldPublish = !currentPub || currentRequestSeq >= Number(currentPub.request_seq);
    if (shouldPublish && currentPub && currentPub.id !== params.calcRunId) {
      await client.query(`UPDATE analytics_calc_runs SET is_published = false WHERE id = $1`, [
        currentPub.id,
      ]);
    }

    const totalDays = Math.max(
      1,
      Math.round((Date.parse(`${asOfDate}T00:00:00Z`) - Date.parse(`${windowStart}T00:00:00Z`)) / 86_400_000) + 1,
    );

    const finalizedRes = await client.query(
      `
        UPDATE analytics_calc_runs
        SET
          formula_version = $2,
          store_timezone = $3,
          window_start = $4::date,
          window_end = $5::date,
          period_start = ($4::date::timestamp AT TIME ZONE $3),
          period_end = (($5::date::timestamp + interval '23 hours 59 minutes 59 seconds') AT TIME ZONE $3),
          params_snapshot = $6::jsonb,
          exclusions_applied = $7::jsonb,
          history_days_available = $8,
          completeness_pct = $9,
          reliability_status = 'partial_history',
          missing_cost_rows_count = 0,
          open_discrepancies_count = 0,
          rows_product_metrics = $10,
          rows_sales_metrics = 0,
          limitations_note = $11,
          status = 'completed',
          is_published = $12,
          published_at = CASE WHEN $12 THEN now() ELSE NULL END,
          error_message = NULL,
          finished_at = now()
        WHERE id = $1
        RETURNING *
      `,
      [
        params.calcRunId,
        rfmConfig.formulaVersion,
        tz,
        windowStart,
        asOfDate,
        JSON.stringify({
          asOfDate,
          rfmProfile: rfmConfig.thresholds.profile,
          thresholds: rfmConfig.thresholds,
          totalCleanGrossRevenue: rc.total_gross_rev,
          totalCleanReturnsAmount: rc.total_returns,
          totalCleanNetRevenue: totalNetNum.toFixed(2),
          identifiedGrossRevenue: rc.ident_gross_rev,
          anonymousGrossRevenue: rc.anon_gross_rev,
          identifiedRevenueShareOfGrossPct: identShareGrossPct,
          identifiedRevenueShareOfNetPct: identShareNetPct,
          totalCleanChecksCount: rc.total_checks,
          identifiedChecksCount: rc.ident_checks,
          anonymousChecksCount: rc.anon_checks,
          identifiedChecksSharePct: identChecksSharePct,
          unlinkedReturnsCount: rc.unlinked_returns_cnt,
          unlinkedReturnsAmount: rc.unlinked_returns_amt,
          totalUnmergedCustomers: rowsToInsert.length,
          activeCustomers,
          zeroPurchaseCustomers,
          mergedCustomersExcluded: rc.merged_customers_cnt,
        }),
        JSON.stringify(
          exclRes.rows.map((e) => ({
            id: e.id,
            exclusionLevel: e.exclusion_level,
            entityType: e.entity_type,
            documentId: e.document_id,
            externalId: e.external_id,
            exclusionScope: e.exclusion_scope,
            reason: e.reason,
          })),
        ),
        totalDays,
        identShareGrossPct,
        rowsToInsert.length,
        shouldPublish
          ? limitationsNote
          : `superseded_before_publish: superseded by ${currentPub!.id}`,
        shouldPublish,
      ],
    );

    await client.query('COMMIT');

    return {
      run: mapCalcRunRow(finalizedRes.rows[0] as Record<string, unknown>),
      published: shouldPublish,
      superseded: !shouldPublish,
      totalUnmergedCustomers: rowsToInsert.length,
      activeCustomers,
      zeroPurchaseCustomers,
      identifiedRevenueShareOfGrossPct: identShareGrossPct,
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

export async function queryMarginReport(params: {
  calcRunId: string;
  query: AnalyticsMarginQuery;
  costVisible: boolean;
  thresholds: MarginReliabilityThresholds;
  overlapValidation: MarginOverlapValidationDto | null;
}): Promise<Omit<AnalyticsMarginResponse, 'meta' | 'disclaimer' | 'applied'>> {
  const { calcRunId, query: q, costVisible, thresholds } = params;

  const totalsRes = await pool.query<{
    gross_rev: string;
    returns_amt: string;
    net_rev: string;
    qty_sold: string;
    qty_ret: string;
    net_qty: string;
    fact_cov_rev: string;
    fact_cov_qty: string;
    fact_cogs: string | null;
    fact_gp: string | null;
    est_cov_rev: string;
    est_cov_qty: string;
    est_cogs: string | null;
    est_ret_cogs: string | null;
    est_gp: string | null;
    sold_skus: number;
    fact_zero: number;
    fact_1_49: number;
    fact_50_79: number;
    fact_80_plus: number;
  }>(
    `
      SELECT
        COALESCE(SUM(gross_revenue), 0)::numeric(14,2)::text AS gross_rev,
        COALESCE(SUM(returns_amount), 0)::numeric(14,2)::text AS returns_amt,
        COALESCE(SUM(net_revenue), 0)::numeric(14,2)::text AS net_rev,
        COALESCE(SUM(qty_sold), 0)::numeric(14,3)::text AS qty_sold,
        COALESCE(SUM(qty_returned), 0)::numeric(14,3)::text AS qty_ret,
        COALESCE(SUM(net_qty), 0)::numeric(14,3)::text AS net_qty,
        COALESCE(SUM(known_cost_revenue), 0)::numeric(14,2)::text AS fact_cov_rev,
        COALESCE(SUM(known_cost_qty), 0)::numeric(14,3)::text AS fact_cov_qty,
        SUM(known_cogs) FILTER (WHERE known_cogs IS NOT NULL)::numeric(14,2)::text AS fact_cogs,
        SUM(known_gross_profit) FILTER (WHERE known_gross_profit IS NOT NULL)::numeric(14,2)::text AS fact_gp,
        COALESCE(SUM(estimated_covered_revenue), 0)::numeric(14,2)::text AS est_cov_rev,
        COALESCE(SUM(estimated_covered_qty), 0)::numeric(14,3)::text AS est_cov_qty,
        SUM(estimated_cogs_by_purchase) FILTER (WHERE estimated_cogs_by_purchase IS NOT NULL)::numeric(14,2)::text AS est_cogs,
        SUM(estimated_returns_cogs) FILTER (WHERE estimated_returns_cogs IS NOT NULL)::numeric(14,2)::text AS est_ret_cogs,
        SUM(estimated_gross_profit_by_purchase) FILTER (WHERE estimated_gross_profit_by_purchase IS NOT NULL)::numeric(14,2)::text AS est_gp,
        COUNT(*) FILTER (WHERE gross_revenue > 0 AND is_excluded_from_assortment_analytics = false)::int AS sold_skus,
        COUNT(*) FILTER (WHERE gross_revenue > 0 AND is_excluded_from_assortment_analytics = false AND cost_coverage_pct = 0)::int AS fact_zero,
        COUNT(*) FILTER (WHERE gross_revenue > 0 AND is_excluded_from_assortment_analytics = false AND cost_coverage_pct > 0 AND cost_coverage_pct < 50)::int AS fact_1_49,
        COUNT(*) FILTER (WHERE gross_revenue > 0 AND is_excluded_from_assortment_analytics = false AND cost_coverage_pct >= 50 AND cost_coverage_pct < 80)::int AS fact_50_79,
        COUNT(*) FILTER (WHERE gross_revenue > 0 AND is_excluded_from_assortment_analytics = false AND cost_coverage_pct >= 80)::int AS fact_80_plus
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
    `,
    [calcRunId],
  );
  const tr = totalsRes.rows[0]!;
  const grossRevNum = Number(tr.gross_rev);
  const qtySoldNum = Number(tr.qty_sold);
  const factCovRevNum = Number(tr.fact_cov_rev);
  const factCovQtyNum = Number(tr.fact_cov_qty);
  const factCogsNum = tr.fact_cogs !== null ? Number(tr.fact_cogs) : null;
  const factGpNum = tr.fact_gp !== null ? Number(tr.fact_gp) : null;
  const estCovRevNum = Number(tr.est_cov_rev);
  const estCovQtyNum = Number(tr.est_cov_qty);
  const estCogsNum = tr.est_cogs !== null ? Number(tr.est_cogs) : null;
  const estGpNum = tr.est_gp !== null ? Number(tr.est_gp) : null;

  const factCovPct = grossRevNum > 0 ? round((factCovRevNum / grossRevNum) * 100, 2) : 0;
  const factQtyCovPct = qtySoldNum > 0 ? round((factCovQtyNum / qtySoldNum) * 100, 2) : 0;
  const factRel: 'reliable' | 'partial' | 'insufficient_data' =
    factCovPct >= thresholds.reliableCoveragePct
      ? 'reliable'
      : factCovPct >= thresholds.displayMinCoveragePct
        ? 'partial'
        : 'insufficient_data';

  const estCovGrossApproxPct =
    grossRevNum > 0 ? Math.min(100, round((estCovRevNum / grossRevNum) * 100, 2)) : 0;
  const estQtyCovPct = qtySoldNum > 0 ? Math.min(100, round((estCovQtyNum / qtySoldNum) * 100, 2)) : 0;
  const estRel: 'estimated' | 'insufficient_data' =
    estCovGrossApproxPct >= thresholds.displayMinCoveragePct ? 'estimated' : 'insufficient_data';

  const factMarginPct =
    factGpNum !== null && factCovRevNum > 0 ? round((factGpNum / factCovRevNum) * 100, 2) : null;
  const factMarkupPct =
    factGpNum !== null && factCogsNum !== null && factCogsNum > 0
      ? round((factGpNum / factCogsNum) * 100, 2)
      : null;

  const estMarginPct =
    estGpNum !== null && estCovRevNum > 0 ? round((estGpNum / estCovRevNum) * 100, 2) : null;
  const estMarkupPct =
    estGpNum !== null && estCogsNum !== null && estCogsNum > 0
      ? round((estGpNum / estCogsNum) * 100, 2)
      : null;

  // Categories breakdown (top 50 by gross revenue).
  const catRes = await pool.query<{
    category_id: string | null;
    category_name: string;
    sku_count: number;
    gross_rev: string;
    ret_amt: string;
    net_rev: string;
    fact_cov_rev: string;
    fact_cogs: string | null;
    fact_gp: string | null;
    est_cov_rev: string;
    est_cogs: string | null;
    est_gp: string | null;
  }>(
    `
      SELECT
        p.category_id,
        COALESCE(c.name, 'Без категории') AS category_name,
        COUNT(*)::int AS sku_count,
        COALESCE(SUM(s.gross_revenue), 0)::numeric(14,2)::text AS gross_rev,
        COALESCE(SUM(s.returns_amount), 0)::numeric(14,2)::text AS ret_amt,
        COALESCE(SUM(s.net_revenue), 0)::numeric(14,2)::text AS net_rev,
        COALESCE(SUM(s.known_cost_revenue), 0)::numeric(14,2)::text AS fact_cov_rev,
        SUM(s.known_cogs) FILTER (WHERE s.known_cogs IS NOT NULL)::numeric(14,2)::text AS fact_cogs,
        SUM(s.known_gross_profit) FILTER (WHERE s.known_gross_profit IS NOT NULL)::numeric(14,2)::text AS fact_gp,
        COALESCE(SUM(s.estimated_covered_revenue), 0)::numeric(14,2)::text AS est_cov_rev,
        SUM(s.estimated_cogs_by_purchase) FILTER (WHERE s.estimated_cogs_by_purchase IS NOT NULL)::numeric(14,2)::text AS est_cogs,
        SUM(s.estimated_gross_profit_by_purchase) FILTER (WHERE s.estimated_gross_profit_by_purchase IS NOT NULL)::numeric(14,2)::text AS est_gp
      FROM analytics_assortment_snapshots s
      JOIN products p ON p.id = s.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE s.calc_run_id = $1
        AND s.gross_revenue > 0
        AND s.is_excluded_from_assortment_analytics = false
      GROUP BY p.category_id, COALESCE(c.name, 'Без категории')
      ORDER BY SUM(s.gross_revenue) DESC
      LIMIT 50
    `,
    [calcRunId],
  );

  const byCategory: MarginCategoryRowDto[] = catRes.rows.map((cr) => {
    const cg = Number(cr.gross_rev);
    const cf = Number(cr.fact_cov_rev);
    const cfc = cr.fact_cogs !== null ? Number(cr.fact_cogs) : null;
    const cfg = cr.fact_gp !== null ? Number(cr.fact_gp) : null;
    const ce = Number(cr.est_cov_rev);
    const cec = cr.est_cogs !== null ? Number(cr.est_cogs) : null;
    const ceg = cr.est_gp !== null ? Number(cr.est_gp) : null;
    const fPct = cg > 0 ? round((cf / cg) * 100, 2) : 0;
    const ePct = cg > 0 ? Math.min(100, round((ce / cg) * 100, 2)) : 0;
    const rel: 'reliable' | 'partial' | 'insufficient_data' =
      fPct >= thresholds.reliableCoveragePct
        ? 'reliable'
        : fPct >= thresholds.displayMinCoveragePct
          ? 'partial'
          : 'insufficient_data';

    return {
      categoryId: cr.category_id,
      categoryName: cr.category_name,
      skuCount: cr.sku_count,
      grossRevenue: cr.gross_rev,
      returnsAmount: cr.ret_amt,
      netRevenue: cr.net_rev,
      factualCostCoveragePct: fPct.toFixed(2),
      factualMarginPct:
        costVisible && rel !== 'insufficient_data' && cfg !== null && cf > 0
          ? round((cfg / cf) * 100, 2).toFixed(2)
          : null,
      factualMarkupPct:
        costVisible && rel !== 'insufficient_data' && cfg !== null && cfc !== null && cfc > 0
          ? round((cfg / cfc) * 100, 2).toFixed(2)
          : null,
      factualReliability: rel,
      estimatedCostCoveragePct: ePct.toFixed(2),
      estimatedMarginPct:
        costVisible && ceg !== null && ce > 0 ? round((ceg / ce) * 100, 2).toFixed(2) : null,
      estimatedMarkupPct:
        costVisible && ceg !== null && cec !== null && cec > 0
          ? round((ceg / cec) * 100, 2).toFixed(2)
          : null,
      estimatedMarginTag: ESTIMATED_MARGIN_TAG,
    };
  });

  // Filtered SKU list
  const clauses: string[] = [`s.calc_run_id = $1`, `s.gross_revenue > 0`];
  const values: unknown[] = [calcRunId];
  let idx = 2;

  if (!q.includeArchived) clauses.push(`s.is_active_at_snapshot = true`);
  if (!q.includeExcluded) clauses.push(`s.is_excluded_from_assortment_analytics = false`);
  if (q.categoryId) {
    clauses.push(`p.category_id = $${idx++}::uuid`);
    values.push(q.categoryId);
  }
  if (q.abcRevenueClass) {
    clauses.push(`s.abc_revenue_class = $${idx++}`);
    values.push(q.abcRevenueClass);
  }
  if (q.factualReliability) {
    clauses.push(`s.factual_margin_reliability = $${idx++}`);
    values.push(q.factualReliability);
  }
  if (q.estimatedReliability) {
    clauses.push(`s.estimated_margin_reliability = $${idx++}`);
    values.push(q.estimatedReliability);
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

  const costSensitiveSorts = new Set([
    'factualGrossProfit',
    'factualMarginPct',
    'estimatedGrossProfit',
    'estimatedMarginPct',
    'gmroiEstimated',
  ]);
  const effectiveSortBy = !costVisible && costSensitiveSorts.has(q.sortBy) ? 'grossRevenue' : q.sortBy;
  const sortDir = q.sortDir === 'asc' ? 'ASC' : 'DESC';

  let orderExpr: string;
  switch (effectiveSortBy) {
    case 'netRevenue':
      orderExpr = `s.net_revenue ${sortDir}`;
      break;
    case 'factualGrossProfit':
      orderExpr = `s.known_gross_profit ${sortDir} NULLS LAST`;
      break;
    case 'factualMarginPct':
      orderExpr = `s.factual_margin_pct ${sortDir} NULLS LAST`;
      break;
    case 'factualCostCoveragePct':
      orderExpr = `s.cost_coverage_pct ${sortDir}`;
      break;
    case 'estimatedGrossProfit':
      orderExpr = `s.estimated_gross_profit_by_purchase ${sortDir} NULLS LAST`;
      break;
    case 'estimatedMarginPct':
      orderExpr = `s.estimated_margin_pct ${sortDir} NULLS LAST`;
      break;
    case 'estimatedCostCoveragePct':
      orderExpr = `s.estimated_cost_coverage_pct ${sortDir}`;
      break;
    case 'gmroiEstimated':
      orderExpr = `s.gmroi_estimated ${sortDir} NULLS LAST`;
      break;
    case 'productName':
      orderExpr = `p.name ${sortDir}`;
      break;
    default:
      orderExpr = `s.gross_revenue ${sortDir}`;
  }

  const offset = (q.page - 1) * q.pageSize;
  const itemsRes = await pool.query<{
    product_id: string;
    warehouse_id: string;
    product_name: string;
    sku: string | null;
    category_id: string | null;
    category_name: string | null;
    abc_revenue_class: string | null;
    is_excluded_from_assortment_analytics: boolean;
    gross_revenue: string;
    returns_amount: string;
    net_revenue: string;
    qty_sold: string;
    qty_returned: string;
    net_qty: string;
    known_cost_revenue: string;
    known_cost_qty: string;
    known_cogs: string | null;
    known_gross_profit: string | null;
    cost_coverage_pct: string;
    qty_cost_coverage_pct: string;
    factual_margin_pct: string | null;
    factual_markup_pct: string | null;
    factual_margin_reliability: string | null;
    estimated_covered_revenue: string;
    estimated_covered_qty: string;
    estimated_cogs_by_purchase: string | null;
    estimated_returns_cogs: string | null;
    estimated_gross_profit_by_purchase: string | null;
    estimated_cost_coverage_pct: string;
    estimated_qty_cost_coverage_pct: string;
    estimated_margin_pct: string | null;
    estimated_markup_pct: string | null;
    estimated_margin_reliability: string | null;
    gmroi_factual: string | null;
    gmroi_estimated: string | null;
  }>(
    `
      SELECT
        s.product_id, s.warehouse_id, p.name AS product_name, p.sku, p.category_id,
        c.name AS category_name, s.abc_revenue_class, s.is_excluded_from_assortment_analytics,
        s.gross_revenue::text, s.returns_amount::text, s.net_revenue::text,
        s.qty_sold::text, s.qty_returned::text, s.net_qty::text,
        s.known_cost_revenue::text, s.known_cost_qty::text,
        s.known_cogs::text, s.known_gross_profit::text,
        s.cost_coverage_pct::text, s.qty_cost_coverage_pct::text,
        s.factual_margin_pct::text, s.factual_markup_pct::text, s.factual_margin_reliability,
        s.estimated_covered_revenue::text, s.estimated_covered_qty::text,
        s.estimated_cogs_by_purchase::text, s.estimated_returns_cogs::text,
        s.estimated_gross_profit_by_purchase::text,
        s.estimated_cost_coverage_pct::text, s.estimated_qty_cost_coverage_pct::text,
        s.estimated_margin_pct::text, s.estimated_markup_pct::text,
        s.estimated_margin_reliability,
        s.gmroi_factual::text, s.gmroi_estimated::text
      FROM analytics_assortment_snapshots s
      JOIN products p ON p.id = s.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${whereSql}
      ORDER BY ${orderExpr}, s.product_id ASC
      LIMIT $${idx}
      OFFSET $${idx + 1}
    `,
    [...values, q.pageSize, offset],
  );

  const items: MarginItemDto[] = itemsRes.rows.map((r) => ({
    productId: r.product_id,
    warehouseId: r.warehouse_id,
    productName: r.product_name,
    sku: r.sku,
    categoryId: r.category_id,
    categoryName: r.category_name,
    abcRevenueClass: r.abc_revenue_class,
    isExcludedFromAssortmentAnalytics: r.is_excluded_from_assortment_analytics,
    grossRevenue: r.gross_revenue,
    returnsAmount: r.returns_amount,
    netRevenue: r.net_revenue,
    qtySold: r.qty_sold,
    qtyReturned: r.qty_returned,
    netQty: r.net_qty,
    factual: {
      isAccountingProfit: false,
      labelRu: 'Фактическая маржа (только известная себестоимость)',
      coveredRevenue: costVisible ? r.known_cost_revenue : null,
      coveredQty: costVisible ? r.known_cost_qty : null,
      cogs: costVisible ? r.known_cogs : null,
      grossProfit: costVisible ? r.known_gross_profit : null,
      marginPct: costVisible ? r.factual_margin_pct : null,
      markupPct: costVisible ? r.factual_markup_pct : null,
      costCoverageRevenuePct: r.cost_coverage_pct,
      costCoverageQtyPct: r.qty_cost_coverage_pct,
      reliabilityStatus: (r.factual_margin_reliability ?? 'insufficient_data') as
        | 'reliable'
        | 'partial'
        | 'insufficient_data',
      returnsUnitCostAvailable: false,
    },
    estimated: {
      tag: ESTIMATED_MARGIN_TAG,
      isAccountingProfit: false,
      labelRu: 'Оценочная маржа по закупке (не учёт)',
      priceSource: 'purchase_receipt_items.unit_price (received_at <= sold_at)',
      coveredRevenue: costVisible ? r.estimated_covered_revenue : null,
      coveredQty: costVisible ? r.estimated_covered_qty : null,
      cogs: costVisible ? r.estimated_cogs_by_purchase : null,
      returnsCogs: costVisible ? r.estimated_returns_cogs : null,
      grossProfit: costVisible ? r.estimated_gross_profit_by_purchase : null,
      marginPct: costVisible ? r.estimated_margin_pct : null,
      markupPct: costVisible ? r.estimated_markup_pct : null,
      costCoverageRevenuePct: r.estimated_cost_coverage_pct,
      costCoverageQtyPct: r.estimated_qty_cost_coverage_pct,
      reliabilityStatus: (r.estimated_margin_reliability ?? 'insufficient_data') as
        | 'estimated'
        | 'insufficient_data',
    },
    gmroiFactual: costVisible ? r.gmroi_factual : null,
    gmroiEstimated: costVisible ? r.gmroi_estimated : null,
  }));

  return {
    costVisible,
    thresholds,
    totals: {
      grossRevenue: tr.gross_rev,
      returnsAmount: tr.returns_amt,
      netRevenue: tr.net_rev,
      qtySold: tr.qty_sold,
      qtyReturned: tr.qty_ret,
      netQty: tr.net_qty,
      factual: {
        isAccountingProfit: false,
        labelRu: 'Фактическая маржа (только известная себестоимость)',
        coveredRevenue: costVisible ? tr.fact_cov_rev : null,
        coveredQty: costVisible ? tr.fact_cov_qty : null,
        cogs: costVisible ? tr.fact_cogs : null,
        grossProfit: costVisible ? tr.fact_gp : null,
        marginPct: costVisible && factMarginPct !== null ? factMarginPct.toFixed(2) : null,
        markupPct: costVisible && factMarkupPct !== null ? factMarkupPct.toFixed(2) : null,
        costCoverageRevenuePct: factCovPct.toFixed(2),
        costCoverageQtyPct: factQtyCovPct.toFixed(2),
        reliabilityStatus: factRel,
        returnsUnitCostAvailable: false,
      },
      estimated: {
        tag: ESTIMATED_MARGIN_TAG,
        isAccountingProfit: false,
        labelRu: 'Оценочная маржа по закупке (не учёт)',
        priceSource: 'purchase_receipt_items.unit_price (received_at <= sold_at)',
        coveredRevenue: costVisible ? tr.est_cov_rev : null,
        coveredQty: costVisible ? tr.est_cov_qty : null,
        cogs: costVisible ? tr.est_cogs : null,
        returnsCogs: costVisible ? tr.est_ret_cogs : null,
        grossProfit: costVisible ? tr.est_gp : null,
        marginPct: costVisible && estMarginPct !== null ? estMarginPct.toFixed(2) : null,
        markupPct: costVisible && estMarkupPct !== null ? estMarkupPct.toFixed(2) : null,
        costCoverageRevenuePct: estCovGrossApproxPct.toFixed(2),
        costCoverageQtyPct: estQtyCovPct.toFixed(2),
        reliabilityStatus: estRel,
      },
    },
    overlapValidation: costVisible ? params.overlapValidation : null,
    skuCoverageDistribution: {
      totalSoldSkus: tr.sold_skus,
      factualZeroPct: tr.fact_zero,
      factual1to49Pct: tr.fact_1_49,
      factual50to79Pct: tr.fact_50_79,
      factualReliable80Plus: tr.fact_80_plus,
    },
    byCategory,
    items,
    pagination: {
      page: q.page,
      pageSize: q.pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / q.pageSize) : 0,
    },
  };
}

export async function queryInventoryEconomicsReport(params: {
  calcRunId: string;
  costVisible: boolean;
}): Promise<Omit<AnalyticsInventoryEconomicsResponse, 'meta' | 'disclaimer'>> {
  const { calcRunId, costVisible } = params;

  const ovRes = await pool.query<{
    pos_sku: number;
    with_lpp: number;
    with_lc: number;
    missing_cost: number;
    total_purch: string | null;
    total_retail: string;
    total_net_rev: string;
    dead_val: string | null;
    dead_cnt: number;
    slow_val: string | null;
    slow_cnt: number;
    excess_val: string | null;
    excess_cnt: number;
    dse_missing: number;
    gmroi_fact_cnt: number;
    gmroi_est_cnt: number;
    est_gp_gmroi_sum: string | null;
    est_stock_gmroi_sum: string | null;
  }>(
    `
      SELECT
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap'))::int AS pos_sku,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_purchase_source = 'products.last_purchase_price')::int AS with_lpp,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_purchase_source = 'products.last_cost')::int AS with_lc,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND current_physical_qty > 0 AND stock_sync_status IN ('ok', 'partial_gap') AND stock_value_purchase IS NULL)::int AS missing_cost,
        SUM(stock_value_purchase) FILTER (WHERE is_active_at_snapshot = true AND stock_value_purchase IS NOT NULL)::numeric(14,2)::text AS total_purch,
        COALESCE(SUM(stock_value_retail) FILTER (WHERE is_active_at_snapshot = true AND stock_value_retail IS NOT NULL), 0)::numeric(14,2)::text AS total_retail,
        COALESCE(SUM(net_revenue) FILTER (WHERE is_active_at_snapshot = true), 0)::numeric(14,2)::text AS total_net_rev,
        SUM(stock_value_purchase) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'dead_stock' AND stock_value_purchase IS NOT NULL)::numeric(14,2)::text AS dead_val,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'dead_stock')::int AS dead_cnt,
        SUM(stock_value_purchase) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'slow_moving' AND stock_value_purchase IS NOT NULL)::numeric(14,2)::text AS slow_val,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'slow_moving')::int AS slow_cnt,
        SUM(stock_value_purchase) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'excess' AND stock_value_purchase IS NOT NULL)::numeric(14,2)::text AS excess_val,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'excess')::int AS excess_cnt,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health IN ('dead_stock','slow_moving','excess') AND current_physical_qty > 0 AND stock_value_purchase IS NULL)::int AS dse_missing,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND gmroi_factual IS NOT NULL)::int AS gmroi_fact_cnt,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND gmroi_estimated IS NOT NULL)::int AS gmroi_est_cnt,
        SUM(estimated_gross_profit_by_purchase) FILTER (WHERE is_active_at_snapshot = true AND gmroi_estimated IS NOT NULL AND stock_value_purchase > 0)::numeric(14,2)::text AS est_gp_gmroi_sum,
        SUM(stock_value_purchase) FILTER (WHERE is_active_at_snapshot = true AND gmroi_estimated IS NOT NULL AND stock_value_purchase > 0)::numeric(14,2)::text AS est_stock_gmroi_sum
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
    `,
    [calcRunId],
  );
  const ov = ovRes.rows[0]!;
  const totalPurchNum = ov.total_purch !== null ? Number(ov.total_purch) : 0;
  const totalRetailNum = Number(ov.total_retail);
  const totalNetRevNum = Number(ov.total_net_rev);
  const deadNum = ov.dead_val !== null ? Number(ov.dead_val) : 0;
  const slowNum = ov.slow_val !== null ? Number(ov.slow_val) : 0;
  const excessNum = ov.excess_val !== null ? Number(ov.excess_val) : 0;
  const deadSlowSum = round(deadNum + slowNum, 2);
  const dseSum = round(deadNum + slowNum + excessNum, 2);
  const knownPurchSkus = ov.with_lpp + ov.with_lc;
  const covPct = ov.pos_sku > 0 ? ((knownPurchSkus / ov.pos_sku) * 100).toFixed(2) : '0.00';

  const weightedGmroiEst =
    ov.est_gp_gmroi_sum !== null && ov.est_stock_gmroi_sum !== null && Number(ov.est_stock_gmroi_sum) > 0
      ? round(Number(ov.est_gp_gmroi_sum) / Number(ov.est_stock_gmroi_sum), 2).toFixed(2)
      : null;

  // By stock_health (reusing Stage 2B.4.3 classifications directly)
  const shRes = await pool.query<{
    status: string;
    sku_cnt: number;
    pos_cnt: number;
    purch_val: string | null;
    purch_known: number;
    purch_missing: number;
    retail_val: string | null;
    net_rev: string;
    avg_turnover: string | null;
    avg_doc: string | null;
  }>(
    `
      SELECT
        stock_health AS status,
        COUNT(*)::int AS sku_cnt,
        COUNT(*) FILTER (WHERE current_physical_qty > 0 AND stock_sync_status IN ('ok','partial_gap'))::int AS pos_cnt,
        SUM(stock_value_purchase) FILTER (WHERE stock_value_purchase IS NOT NULL)::numeric(14,2)::text AS purch_val,
        COUNT(*) FILTER (WHERE stock_value_purchase IS NOT NULL)::int AS purch_known,
        COUNT(*) FILTER (WHERE current_physical_qty > 0 AND stock_sync_status IN ('ok','partial_gap') AND stock_value_purchase IS NULL)::int AS purch_missing,
        SUM(stock_value_retail) FILTER (WHERE stock_value_retail IS NOT NULL)::numeric(14,2)::text AS retail_val,
        COALESCE(SUM(net_revenue), 0)::numeric(14,2)::text AS net_rev,
        ROUND(AVG(turnover_days) FILTER (WHERE turnover_days IS NOT NULL), 2)::text AS avg_turnover,
        ROUND(AVG(days_of_stock_left) FILTER (WHERE days_of_stock_left IS NOT NULL), 2)::text AS avg_doc
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
        AND is_active_at_snapshot = true
        AND stock_health IS NOT NULL
      GROUP BY stock_health
    `,
    [calcRunId],
  );
  const shMap = new Map(shRes.rows.map((r) => [r.status, r]));
  const byStockHealth = STOCK_HEALTH_STATUSES.map((status) => {
    const r = shMap.get(status);
    const pVal = r?.purch_val !== null && r?.purch_val !== undefined ? Number(r.purch_val) : null;
    const rev = Number(r?.net_rev ?? 0);
    return {
      status,
      key: status,
      labelRu: STOCK_HEALTH_LABELS_RU[status],
      skuCount: r?.sku_cnt ?? 0,
      positiveStockSkuCount: r?.pos_cnt ?? 0,
      stockValuePurchase: costVisible ? (r?.purch_val ?? null) : null,
      stockValuePurchaseKnownSkuCount: r?.purch_known ?? 0,
      stockValuePurchaseMissingSkuCount: r?.purch_missing ?? 0,
      stockValueRetail: r?.retail_val ?? null,
      shareOfKnownPurchaseValuePct:
        costVisible && pVal !== null && totalPurchNum > 0
          ? round((pVal / totalPurchNum) * 100, 2).toFixed(2)
          : null,
      netRevenue12m: r?.net_rev ?? '0.00',
      avgTurnoverDays: r?.avg_turnover ?? null,
      avgDaysOfStockLeft: r?.avg_doc ?? null,
      salesVelocitySharePct:
        totalNetRevNum > 0 ? round((rev / totalNetRevNum) * 100, 2).toFixed(2) : '0.00',
    };
  });

  // By ABC revenue class (reusing Stage 2B.4.2 ABC + Stage 2B.4.3 valuation)
  const abcRes = await pool.query<{
    bucket: string;
    sku_cnt: number;
    pos_cnt: number;
    purch_val: string | null;
    purch_known: number;
    purch_missing: number;
    retail_val: string | null;
    net_rev: string;
    avg_turnover: string | null;
    avg_doc: string | null;
  }>(
    `
      SELECT
        COALESCE(abc_revenue_class, 'unclassified') AS bucket,
        COUNT(*)::int AS sku_cnt,
        COUNT(*) FILTER (WHERE current_physical_qty > 0 AND stock_sync_status IN ('ok','partial_gap'))::int AS pos_cnt,
        SUM(stock_value_purchase) FILTER (WHERE stock_value_purchase IS NOT NULL)::numeric(14,2)::text AS purch_val,
        COUNT(*) FILTER (WHERE stock_value_purchase IS NOT NULL)::int AS purch_known,
        COUNT(*) FILTER (WHERE current_physical_qty > 0 AND stock_sync_status IN ('ok','partial_gap') AND stock_value_purchase IS NULL)::int AS purch_missing,
        SUM(stock_value_retail) FILTER (WHERE stock_value_retail IS NOT NULL)::numeric(14,2)::text AS retail_val,
        COALESCE(SUM(net_revenue), 0)::numeric(14,2)::text AS net_rev,
        ROUND(AVG(turnover_days) FILTER (WHERE turnover_days IS NOT NULL), 2)::text AS avg_turnover,
        ROUND(AVG(days_of_stock_left) FILTER (WHERE days_of_stock_left IS NOT NULL), 2)::text AS avg_doc
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
        AND is_active_at_snapshot = true
      GROUP BY COALESCE(abc_revenue_class, 'unclassified')
    `,
    [calcRunId],
  );
  const abcLabels: Record<string, string> = {
    A: 'Класс A (ядро выручки)',
    B: 'Класс B (средний вклад)',
    C: 'Класс C (длинный хвост)',
    unclassified: 'Без класса ABC (нет продаж / исключены)',
  };
  const abcMap = new Map(abcRes.rows.map((r) => [r.bucket, r]));
  const byAbc: EconomicsBucketDto[] = ['A', 'B', 'C', 'unclassified'].map((key) => {
    const r = abcMap.get(key);
    const pVal = r?.purch_val !== null && r?.purch_val !== undefined ? Number(r.purch_val) : null;
    const rev = Number(r?.net_rev ?? 0);
    return {
      key,
      labelRu: abcLabels[key]!,
      skuCount: r?.sku_cnt ?? 0,
      positiveStockSkuCount: r?.pos_cnt ?? 0,
      stockValuePurchase: costVisible ? (r?.purch_val ?? null) : null,
      stockValuePurchaseKnownSkuCount: r?.purch_known ?? 0,
      stockValuePurchaseMissingSkuCount: r?.purch_missing ?? 0,
      stockValueRetail: r?.retail_val ?? null,
      shareOfKnownPurchaseValuePct:
        costVisible && pVal !== null && totalPurchNum > 0
          ? round((pVal / totalPurchNum) * 100, 2).toFixed(2)
          : null,
      netRevenue12m: r?.net_rev ?? '0.00',
      avgTurnoverDays: r?.avg_turnover ?? null,
      avgDaysOfStockLeft: r?.avg_doc ?? null,
      salesVelocitySharePct:
        totalNetRevNum > 0 ? round((rev / totalNetRevNum) * 100, 2).toFixed(2) : '0.00',
    };
  });

  return {
    costVisible,
    reusesStage2b43RunId: calcRunId,
    valuationCoverage: {
      positiveStockSkuCount: ov.pos_sku,
      withPurchasePriceCount: ov.with_lpp,
      withLastCostFallbackCount: ov.with_lc,
      missingPurchasePriceCount: ov.missing_cost,
      purchasePriceCoveragePct: covPct,
      totalKnownPurchaseValue: costVisible ? ov.total_purch : null,
      totalKnownRetailValue: ov.total_retail,
      isPartialValuation: true,
      valuationNote: costVisible
        ? `Частичная закупочная оценка охватывает ${knownPurchSkus} из ${ov.pos_sku} положительных надёжных SKU (${covPct}%); ${ov.missing_cost} SKU без цены имеют NULL и не включены в сумму.`
        : 'Закупочная стоимость скрыта правами доступа (требуется purchases.read или finance.read).',
    },
    frozenCapital: {
      definitionRu:
        'Сумма известной закупочной стоимости остатков в статусах dead_stock и slow_moving (справочно отдельно показан excess). Позиции с неизвестной ценой не приравниваются к 0.',
      deadStockValuePurchase: costVisible ? ov.dead_val : null,
      deadStockSkuCount: ov.dead_cnt,
      slowMovingValuePurchase: costVisible ? ov.slow_val : null,
      slowMovingSkuCount: ov.slow_cnt,
      excessValuePurchase: costVisible ? ov.excess_val : null,
      excessSkuCount: ov.excess_cnt,
      totalDeadAndSlowPurchaseValue: costVisible ? deadSlowSum.toFixed(2) : null,
      totalDeadSlowExcessPurchaseValue: costVisible ? dseSum.toFixed(2) : null,
      deadAndSlowShareOfKnownValuePct:
        costVisible && totalPurchNum > 0 ? round((deadSlowSum / totalPurchNum) * 100, 2).toFixed(2) : null,
      missingCostInDeadSlowExcessSkuCount: ov.dse_missing,
    },
    velocityComparison: {
      totalActivePositiveSkuCount: ov.pos_sku,
      totalNetRevenue12m: ov.total_net_rev,
      stockToAnnualSalesRatioPurchase:
        costVisible && totalNetRevNum > 0 ? round(totalPurchNum / totalNetRevNum, 4).toFixed(4) : null,
      stockToAnnualSalesRatioRetail:
        totalNetRevNum > 0 ? round(totalRetailNum / totalNetRevNum, 4).toFixed(4) : null,
      skuWithGmroiFactualCount: ov.gmroi_fact_cnt,
      skuWithGmroiEstimatedCount: ov.gmroi_est_cnt,
      weightedGmroiEstimated: costVisible ? weightedGmroiEst : null,
    },
    byStockHealth,
    byAbc,
  };
}

export async function queryRfmSummaryFromRun(
  run: AnalyticsCalcRunDto,
): Promise<Omit<AnalyticsRfmSummaryResponse, 'meta' | 'disclaimer'>> {
  const ps = run.paramsSnapshot;
  const totalGross = String(ps['totalCleanGrossRevenue'] ?? '0.00');
  const totalRet = String(ps['totalCleanReturnsAmount'] ?? '0.00');
  const totalNet = String(ps['totalCleanNetRevenue'] ?? '0.00');
  const identGross = String(ps['identifiedGrossRevenue'] ?? '0.00');
  const anonGross = String(ps['anonymousGrossRevenue'] ?? '0.00');
  const identShareGross = String(ps['identifiedRevenueShareOfGrossPct'] ?? '0.00');
  const identShareNet = String(ps['identifiedRevenueShareOfNetPct'] ?? '0.00');
  const identChecksShare = String(ps['identifiedChecksSharePct'] ?? '0.00');
  const unlinkedRetCnt = Number(ps['unlinkedReturnsCount'] ?? 0);
  const unlinkedRetAmt = String(ps['unlinkedReturnsAmount'] ?? '0.00');
  const diffGross = (Number(identGross) + Number(anonGross) - Number(totalGross)).toFixed(2);

  const statsRes = await pool.query<{
    total_unmerged: number;
    active_cnt: number;
    zero_cnt: number;
    median_recency: string | null;
    total_ident_net: string;
  }>(
    `
      SELECT
        COUNT(*)::int AS total_unmerged,
        COUNT(*) FILTER (WHERE purchases_count > 0)::int AS active_cnt,
        COUNT(*) FILTER (WHERE purchases_count = 0)::int AS zero_cnt,
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY recency_days) FILTER (WHERE purchases_count > 0)::numeric(10,1)::text AS median_recency,
        COALESCE(SUM(net_spent) FILTER (WHERE purchases_count > 0), 0)::numeric(14,2)::text AS total_ident_net
      FROM customer_metrics
      WHERE calc_run_id = $1
    `,
    [run.id],
  );
  const st = statsRes.rows[0]!;
  const activeTotal = st.active_cnt;
  const identNetTotal = Number(st.total_ident_net);

  const segRes = await pool.query<{
    rfm_segment: string;
    cnt: number;
    net_spent: string;
    avg_check: string | null;
    avg_recency: string | null;
  }>(
    `
      SELECT
        rfm_segment,
        COUNT(*)::int AS cnt,
        COALESCE(SUM(net_spent), 0)::numeric(14,2)::text AS net_spent,
        ROUND(AVG(avg_check), 2)::text AS avg_check,
        ROUND(AVG(recency_days), 1)::text AS avg_recency
      FROM customer_metrics
      WHERE calc_run_id = $1
        AND rfm_segment IS NOT NULL
      GROUP BY rfm_segment
    `,
    [run.id],
  );
  const segMap = new Map(segRes.rows.map((r) => [r.rfm_segment, r]));

  const segments: RfmSegmentSummaryDto[] = RFM_SEGMENTS.map((seg) => {
    const r = segMap.get(seg);
    const cnt = r?.cnt ?? 0;
    const spent = Number(r?.net_spent ?? 0);
    return {
      segment: seg,
      labelRu: RFM_SEGMENT_LABELS_RU[seg],
      customersCount: cnt,
      shareOfActiveCustomersPct:
        activeTotal > 0 ? round((cnt / activeTotal) * 100, 2).toFixed(2) : '0.00',
      netSpent: r?.net_spent ?? '0.00',
      shareOfIdentifiedRevenuePct:
        identNetTotal > 0 ? round((spent / identNetTotal) * 100, 2).toFixed(2) : '0.00',
      avgCheck: r?.avg_check ?? null,
      avgRecencyDays: r?.avg_recency ?? null,
      diagnosticOnly: true,
    };
  });

  const thresholds =
    ps['thresholds'] && typeof ps['thresholds'] === 'object'
      ? (ps['thresholds'] as RfmThresholds)
      : DEFAULT_RFM_THRESHOLDS;

  return {
    partialHistoryBanner: {
      reliabilityStatus: 'partial_history',
      identifiedRevenueShareOfGrossPct: identShareGross,
      identifiedRevenueShareOfNetPct: identShareNet,
      identifiedChecksSharePct: identChecksShare,
      unlinkedReturnsCount: unlinkedRetCnt,
      unlinkedReturnsAmount: unlinkedRetAmt,
      message: `${RFM_PARTIAL_HISTORY_DISCLAIMER} Идентифицированная выручка: ${identShareGross}% валовой (${identShareNet}% чистой), чеков: ${identChecksShare}%. Не привязаны к клиентам: ${unlinkedRetCnt} возвратов (${unlinkedRetAmt} ₽).`,
    },
    thresholds,
    reconciliation: {
      totalCleanGrossRevenue: totalGross,
      totalCleanReturnsAmount: totalRet,
      totalCleanNetRevenue: totalNet,
      identifiedGrossRevenue: identGross,
      anonymousGrossRevenue: anonGross,
      identifiedChecksCount: Number(ps['identifiedChecksCount'] ?? 0),
      anonymousChecksCount: Number(ps['anonymousChecksCount'] ?? 0),
      totalCleanChecksCount: Number(ps['totalCleanChecksCount'] ?? 0),
      unlinkedReturnsCount: unlinkedRetCnt,
      unlinkedReturnsAmount: unlinkedRetAmt,
      diffGrossRub: diffGross,
    },
    customersOverview: {
      totalUnmergedCustomers: st.total_unmerged,
      activeCustomersWithPurchases: st.active_cnt,
      zeroPurchaseCustomersNullSegment: st.zero_cnt,
      mergedCustomersExcluded: Number(ps['mergedCustomersExcluded'] ?? 0),
      medianRecencyDays: st.median_recency,
    },
    segments,
  };
}

export async function queryRfmCustomersList(params: {
  calcRunId: string;
  query: AnalyticsRfmCustomersQuery;
}): Promise<{ items: RfmCustomerItemDto[]; total: number }> {
  const { calcRunId, query: q } = params;
  const clauses: string[] = [`cm.calc_run_id = $1`];
  const values: unknown[] = [calcRunId];
  let idx = 2;

  if (q.onlyZeroPurchases) {
    clauses.push(`cm.purchases_count = 0`);
  } else if (q.segment) {
    clauses.push(`cm.rfm_segment = $${idx++}`);
    values.push(q.segment);
  }
  if (q.search && q.search.trim().length > 0) {
    clauses.push(`c.full_name ILIKE $${idx++}`);
    values.push(`%${q.search.trim()}%`);
  }

  const whereSql = clauses.join(' AND ');
  const countRes = await pool.query<{ total: number }>(
    `
      SELECT COUNT(*)::int AS total
      FROM customer_metrics cm
      JOIN customers c ON c.id = cm.customer_id
      WHERE ${whereSql}
    `,
    values,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const sortDir = q.sortDir === 'asc' ? 'ASC' : 'DESC';
  let orderExpr: string;
  switch (q.sortBy) {
    case 'recencyDays':
      orderExpr = `cm.recency_days ${sortDir} NULLS LAST`;
      break;
    case 'purchasesCount':
      orderExpr = `cm.purchases_count ${sortDir}`;
      break;
    case 'avgCheck':
      orderExpr = `cm.avg_check ${sortDir} NULLS LAST`;
      break;
    case 'fullName':
      orderExpr = `c.full_name ${sortDir}`;
      break;
    default:
      orderExpr = `cm.net_spent ${sortDir}`;
  }

  const offset = (q.page - 1) * q.pageSize;
  const res = await pool.query<{
    customer_id: string;
    full_name: string;
    first_purchase_at: Date | null;
    last_purchase_at: Date | null;
    recency_days: number | null;
    purchases_count: number;
    gross_spent: string;
    returns_count: number;
    returns_amount: string;
    net_spent: string;
    avg_check: string | null;
    r_score: number | null;
    f_score: number | null;
    m_score: number | null;
    rfm_segment: string | null;
    reliability_status: string;
    limitations_note: string | null;
  }>(
    `
      SELECT
        cm.customer_id, c.full_name, cm.first_purchase_at, cm.last_purchase_at,
        cm.recency_days, cm.purchases_count, cm.gross_spent::text,
        cm.returns_count, cm.returns_amount::text, cm.net_spent::text,
        cm.avg_check::text, cm.r_score, cm.f_score, cm.m_score,
        cm.rfm_segment, cm.reliability_status, cm.limitations_note
      FROM customer_metrics cm
      JOIN customers c ON c.id = cm.customer_id
      WHERE ${whereSql}
      ORDER BY ${orderExpr}, cm.customer_id ASC
      LIMIT $${idx}
      OFFSET $${idx + 1}
    `,
    [...values, q.pageSize, offset],
  );

  const items: RfmCustomerItemDto[] = res.rows.map((r) => {
    const seg = r.rfm_segment as RfmSegment | null;
    return {
      customerId: r.customer_id,
      fullName: r.full_name,
      firstPurchaseAt: toNullableIso(r.first_purchase_at),
      lastPurchaseAt: toNullableIso(r.last_purchase_at),
      recencyDays: r.recency_days,
      purchasesCount: r.purchases_count,
      grossSpent: r.gross_spent,
      returnsCount: r.returns_count,
      returnsAmount: r.returns_amount,
      netSpent: r.net_spent,
      avgCheck: r.avg_check,
      rScore: r.r_score,
      fScore: r.f_score,
      mScore: r.m_score,
      rfmSegment: seg,
      rfmSegmentLabelRu: seg ? RFM_SEGMENT_LABELS_RU[seg] : null,
      reliabilityStatus: r.reliability_status,
      limitationsNote: r.limitations_note,
    };
  });

  return { items, total };
}
