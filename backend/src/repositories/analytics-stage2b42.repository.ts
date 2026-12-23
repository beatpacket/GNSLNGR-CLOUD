import type { PoolClient } from 'pg';
import type {
  AnalyticsCalcRunDto,
  AnalyticsMetricFamily,
  AnalyticsReliabilityStatus,
  AnalyticsRunStatus,
} from '../../../shared/analytics.ts';
import {
  ANALYTICS_ASSORTMENT_JOB_TYPE,
  ANALYTICS_BASKET_JOB_TYPE,
  BASKET_RELATION_NATURE,
  PROTECTED_STRATEGIC_ROLES,
  type AbcClass,
  type AnalyticsAssortmentQuery,
  type AnalyticsBasketPairsQuery,
  type AnalyticsSalesSummaryQuery,
  type AnalyticsSalesTimeseriesQuery,
  type AssortmentSnapshotItemDto,
  type AssortmentSummaryDto,
  type BasketPairItemDto,
  type DemandPattern,
  type DemandSegment,
  type ProductStrategicRoleHistoryItemDto,
  type SalesTotalsDto,
  type SalesTimeseriesPointDto,
  type StrategicRole,
  type StrategicRoleChangeSource,
  type XyzClass,
  type XyzReason,
} from '../../../shared/analytics-stage2b42.ts';
import type {
  StockHealthReasonCode,
  StockHealthStatus,
} from '../../../shared/analytics-stage2b43.ts';
import {
  ANALYTICS_RFM_JOB_TYPE,
  type MarginOverlapValidationDto,
} from '../../../shared/analytics-stage2b44.ts';
import { ANALYTICS_FORECAST_JOB_TYPE } from '../../../shared/analytics-stage2b45.ts';
import {
  aggregateMultiWarehouseBalances,
  classifyStockHealth,
  computeOosAndCoverageMetrics,
  type WarehouseBalanceInput,
} from '../services/stock-health-classifier.ts';
import { computeDualContourMargin } from '../services/margin-rfm-calculator.ts';
import { pool } from '../infrastructure/database/pool.ts';
import { DEFAULT_STORE_TIMEZONE, getLatestPublishedCalcRun } from './analytics.repository.ts';
import {
  diffCalendarDays,
  loadStockHealthConfig,
  reconstructDailyStockMetrics,
  type DayBoundarySlice,
} from './analytics-stage2b43.repository.ts';
import {
  DEFAULT_RFM_FORMULA_VERSION,
  loadDualMarginInputsForWindow,
  loadMarginConfig,
} from './analytics-stage2b44.repository.ts';
import { DEFAULT_FORECAST_FORMULA_VERSION } from './analytics-stage2b45.repository.ts';

export const DEFAULT_ASSORTMENT_FORMULA_VERSION = 'stage2b42_v1';
export const DEFAULT_BASKET_FORMULA_VERSION = 'stage2b42_v1';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AnalyticsAssortmentSettings {
  storeTimezone: string;
  formulaVersion: string;
  abcWindowMonths: number;
  abcA: number;
  abcB: number;
  minProfitCostCoveragePct: number;
  xyzXY: number;
  xyzYZ: number;
  xyzMinValidMonths: number;
  xyzMinActiveMonths: number;
  xyzMinMonthInStockRatio: number;
  protectedStrategicRoles: StrategicRole[];
  excludedAssortmentCategoryIds: string[];
  excludedAssortmentTagIds: string[];
  excludedAssortmentProductIds: string[];
}

export interface AnalyticsBasketSettings {
  storeTimezone: string;
  formulaVersion: string;
  windowMonths: number | null;
  minCoChecks: number;
  minLift: number;
  lowSupportThreshold: number;
  excludedAssortmentCategoryIds: string[];
  excludedAssortmentTagIds: string[];
  excludedAssortmentProductIds: string[];
}

export interface RebuildAssortmentResult {
  run: AnalyticsCalcRunDto;
  published: boolean;
  superseded: boolean;
  windowStart: string;
  windowEnd: string;
  totalProducts: number;
  eligibleProducts: number;
  excludedProducts: number;
  openDiscrepanciesCount: number;
}

export interface RebuildBasketResult {
  run: AnalyticsCalcRunDto;
  published: boolean;
  superseded: boolean;
  windowStart: string;
  windowEnd: string;
  directedPairsCount: number;
  totalCleanChecks: number;
  totalMultiItemChecks: number;
  exclusionsAppliedCount: number;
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

function parseUuidArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((item): item is string => typeof item === 'string' && UUID_REGEX.test(item.trim()))
        .map((item) => item.trim().toLowerCase()),
    ),
  ).sort();
}

function parseProtectedRoles(raw: unknown): StrategicRole[] {
  const allowed = new Set<string>([
    'core',
    'strategic',
    'long_tail',
    'complementary',
    'seasonal',
    'experimental',
    'standard',
  ]);
  if (!Array.isArray(raw)) return [...PROTECTED_STRATEGIC_ROLES];
  const parsed = raw.filter(
    (item): item is StrategicRole => typeof item === 'string' && allowed.has(item),
  );
  return parsed.length > 0 ? Array.from(new Set(parsed)) : [...PROTECTED_STRATEGIC_ROLES];
}

function mapCalcRunRow(row: Record<string, unknown>): AnalyticsCalcRunDto {
  return {
    id: String(row['id']),
    metricFamily: row['metric_family'] as AnalyticsMetricFamily,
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
    requestedByUserId: row['requested_by_user_id'] ? String(row['requested_by_user_id']) : null,
    backgroundJobId: row['background_job_id'] ? String(row['background_job_id']) : null,
    historyDaysAvailable: Number(row['history_days_available'] ?? 0),
    completenessPct:
      row['completeness_pct'] === null || row['completeness_pct'] === undefined
        ? null
        : String(row['completeness_pct']),
    reliabilityStatus: row['reliability_status'] as AnalyticsReliabilityStatus,
    missingCostRowsCount: Number(row['missing_cost_rows_count'] ?? 0),
    openDiscrepanciesCount: Number(row['open_discrepancies_count'] ?? 0),
    limitationsNote: row['limitations_note'] ? String(row['limitations_note']) : null,
    status: row['status'] as AnalyticsRunStatus,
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

function addDaysUtc(isoDate: string, deltaDays: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function diffDaysInclusive(startIso: string, endIso: string): number {
  const s = new Date(`${startIso}T00:00:00Z`).getTime();
  const e = new Date(`${endIso}T00:00:00Z`).getTime();
  return Math.max(0, Math.round((e - s) / 86_400_000) + 1);
}

export interface CalendarMonthSlice {
  key: string; // YYYY-MM
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string; // YYYY-MM-DD inclusive
  startMs: number; // UTC ms of startDate 00:00:00 (approximate boundary; SQL uses store timezone)
  endMsExclusive: number; // UTC ms of (endDate + 1 day) 00:00:00
  days: number;
}

export function resolveCanonicalFullMonthsWindow(
  dailyWindowEnd: string,
  monthsCount: number,
): { windowStart: string; windowEnd: string; months: CalendarMonthSlice[] } {
  const [yStr, mStr] = dailyWindowEnd.slice(0, 7).split('-');
  // Previous full calendar month before dailyWindowEnd's month.
  const endRef = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, 0)); // last day of previous month
  const endYear = endRef.getUTCFullYear();
  const endMonth0 = endRef.getUTCMonth();

  const months: CalendarMonthSlice[] = [];
  for (let offset = monthsCount - 1; offset >= 0; offset -= 1) {
    const startDt = new Date(Date.UTC(endYear, endMonth0 - offset, 1));
    const nextStartDt = new Date(Date.UTC(endYear, endMonth0 - offset + 1, 1));
    const lastDt = new Date(nextStartDt.getTime() - 86_400_000);
    const startDate = startDt.toISOString().slice(0, 10);
    const endDate = lastDt.toISOString().slice(0, 10);
    months.push({
      key: startDate.slice(0, 7),
      startDate,
      endDate,
      startMs: startDt.getTime(),
      endMsExclusive: nextStartDt.getTime(),
      days: Math.round((nextStartDt.getTime() - startDt.getTime()) / 86_400_000),
    });
  }
  return {
    windowStart: months[0]!.startDate,
    windowEnd: months[months.length - 1]!.endDate,
    months,
  };
}

function buildMonthsCoveringRange(windowStart: string, windowEnd: string): CalendarMonthSlice[] {
  const startDt = new Date(`${windowStart.slice(0, 7)}-01T00:00:00Z`);
  const endYm = windowEnd.slice(0, 7);
  const months: CalendarMonthSlice[] = [];
  let cursor = new Date(startDt.getTime());
  let guard = 0;
  while (guard < 120) {
    guard += 1;
    const ym = cursor.toISOString().slice(0, 7);
    const next = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
    const last = new Date(next.getTime() - 86_400_000);
    const sliceStart = ym === windowStart.slice(0, 7) ? windowStart : cursor.toISOString().slice(0, 10);
    const sliceEnd = ym === endYm ? windowEnd : last.toISOString().slice(0, 10);
    const sMs = new Date(`${sliceStart}T00:00:00Z`).getTime();
    const eMs = new Date(`${sliceEnd}T00:00:00Z`).getTime() + 86_400_000;
    months.push({
      key: ym,
      startDate: sliceStart,
      endDate: sliceEnd,
      startMs: sMs,
      endMsExclusive: eMs,
      days: Math.max(1, Math.round((eMs - sMs) / 86_400_000)),
    });
    if (ym >= endYm) break;
    cursor = next;
  }
  return months;
}

function getNumber(obj: unknown, key: string, fallback: number): number {
  if (!obj || typeof obj !== 'object') return fallback;
  const val = (obj as Record<string, unknown>)[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

export async function loadAnalyticsAssortmentSettings(
  client?: PoolClient,
): Promise<AnalyticsAssortmentSettings> {
  const executor = client ?? pool;
  const res = await executor.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`,
    [
      [
        'store_timezone',
        'analytics.assortment_formula_version',
        'analytics.abc_window_months',
        'analytics.abc_thresholds',
        'analytics.xyz_thresholds',
        'analytics.protected_strategic_roles',
        'analytics.excluded_assortment_category_ids',
        'analytics.excluded_assortment_tag_ids',
        'analytics.excluded_assortment_product_ids',
      ],
    ],
  );
  const map = new Map<string, unknown>();
  for (const row of res.rows) map.set(row.key, row.value);

  const rawTz = map.get('store_timezone');
  const rawVer = map.get('analytics.assortment_formula_version');
  const rawWinMonths = map.get('analytics.abc_window_months');
  const abcTh = map.get('analytics.abc_thresholds');
  const xyzTh = map.get('analytics.xyz_thresholds');

  return {
    storeTimezone:
      typeof rawTz === 'string' && rawTz.trim() ? rawTz.trim() : DEFAULT_STORE_TIMEZONE,
    formulaVersion:
      typeof rawVer === 'string' && rawVer.trim()
        ? rawVer.trim()
        : DEFAULT_ASSORTMENT_FORMULA_VERSION,
    abcWindowMonths:
      typeof rawWinMonths === 'number' && Number.isInteger(rawWinMonths) && rawWinMonths >= 3
        ? Math.min(36, rawWinMonths)
        : 12,
    abcA: getNumber(abcTh, 'a', 80),
    abcB: getNumber(abcTh, 'b', 95),
    minProfitCostCoveragePct: getNumber(abcTh, 'minProfitCostCoveragePct', 80),
    xyzXY: getNumber(xyzTh, 'xy', 0.65),
    xyzYZ: getNumber(xyzTh, 'yz', 1.2),
    xyzMinValidMonths: Math.max(1, Math.trunc(getNumber(xyzTh, 'minValidMonths', 6))),
    xyzMinActiveMonths: Math.max(1, Math.trunc(getNumber(xyzTh, 'minActiveMonths', 3))),
    xyzMinMonthInStockRatio: Math.max(0.01, Math.min(1, getNumber(xyzTh, 'minMonthInStockRatio', 0.5))),
    protectedStrategicRoles: parseProtectedRoles(map.get('analytics.protected_strategic_roles')),
    excludedAssortmentCategoryIds: parseUuidArray(
      map.get('analytics.excluded_assortment_category_ids'),
    ),
    excludedAssortmentTagIds: parseUuidArray(map.get('analytics.excluded_assortment_tag_ids')),
    excludedAssortmentProductIds: parseUuidArray(
      map.get('analytics.excluded_assortment_product_ids'),
    ),
  };
}

export async function loadAnalyticsBasketSettings(
  client?: PoolClient,
): Promise<AnalyticsBasketSettings> {
  const executor = client ?? pool;
  const res = await executor.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`,
    [
      [
        'store_timezone',
        'analytics.basket_formula_version',
        'analytics.basket_params',
        'analytics.excluded_assortment_category_ids',
        'analytics.excluded_assortment_tag_ids',
        'analytics.excluded_assortment_product_ids',
      ],
    ],
  );
  const map = new Map<string, unknown>();
  for (const row of res.rows) map.set(row.key, row.value);

  const rawTz = map.get('store_timezone');
  const rawVer = map.get('analytics.basket_formula_version');
  const params = map.get('analytics.basket_params') as Record<string, unknown> | undefined;
  const rawWindowMonths = params && typeof params === 'object' ? params['windowMonths'] : null;

  return {
    storeTimezone:
      typeof rawTz === 'string' && rawTz.trim() ? rawTz.trim() : DEFAULT_STORE_TIMEZONE,
    formulaVersion:
      typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim() : DEFAULT_BASKET_FORMULA_VERSION,
    windowMonths:
      typeof rawWindowMonths === 'number' && Number.isInteger(rawWindowMonths) && rawWindowMonths > 0
        ? rawWindowMonths
        : null,
    minCoChecks: Math.max(1, Math.trunc(getNumber(params, 'minCoChecks', 2))),
    minLift: Math.max(0, getNumber(params, 'minLift', 1.0)),
    lowSupportThreshold: Math.max(1, Math.trunc(getNumber(params, 'lowSupportThreshold', 3))),
    excludedAssortmentCategoryIds: parseUuidArray(
      map.get('analytics.excluded_assortment_category_ids'),
    ),
    excludedAssortmentTagIds: parseUuidArray(map.get('analytics.excluded_assortment_tag_ids')),
    excludedAssortmentProductIds: parseUuidArray(
      map.get('analytics.excluded_assortment_product_ids'),
    ),
  };
}

export async function createQueuedFamilyCalcRunAndJob(params: {
  metricFamily: 'abc_xyz' | 'product_relations' | 'customer_metrics' | 'stock_forecast';
  windowStart?: string | null;
  windowEnd?: string | null;
  requestedByUserId: string;
  reason?: string;
  priority?: number;
  maxAttempts?: number;
}): Promise<{ run: AnalyticsCalcRunDto; jobId: string; deduplicated: boolean }> {
  const jobType =
    params.metricFamily === 'abc_xyz'
      ? ANALYTICS_ASSORTMENT_JOB_TYPE
      : params.metricFamily === 'product_relations'
        ? ANALYTICS_BASKET_JOB_TYPE
        : params.metricFamily === 'stock_forecast'
          ? ANALYTICS_FORECAST_JOB_TYPE
          : ANALYTICS_RFM_JOB_TYPE;
  const dedupKey = `${jobType}:${params.windowStart ?? 'auto'}:${params.windowEnd ?? 'auto'}`;
  const formulaVersion =
    params.metricFamily === 'abc_xyz'
      ? DEFAULT_ASSORTMENT_FORMULA_VERSION
      : params.metricFamily === 'product_relations'
        ? DEFAULT_BASKET_FORMULA_VERSION
        : params.metricFamily === 'stock_forecast'
          ? DEFAULT_FORECAST_FORMULA_VERSION
          : DEFAULT_RFM_FORMULA_VERSION;
  const sourceTables =
    params.metricFamily === 'abc_xyz'
      ? [
          'analytics_daily_product_metrics',
          'sales',
          'sale_items',
          'returns',
          'return_items',
          'purchase_receipts',
          'purchase_receipt_items',
          'products',
          'categories',
          'inventory_balances',
          'stock_movements',
          'inventory_discrepancies',
          'stock_snapshots',
          'analytics_excluded_documents',
        ]
      : params.metricFamily === 'product_relations'
        ? [
            'sales',
            'sale_items',
            'products',
            'categories',
            'inventory_balances',
            'analytics_excluded_documents',
          ]
        : params.metricFamily === 'stock_forecast'
          ? [
              'analytics_daily_product_metrics',
              'analytics_assortment_snapshots',
              'analytics_forecast_model_overrides',
              'products',
              'categories',
              'inventory_discrepancies',
            ]
          : [
              'customers',
              'sales',
              'sale_items',
              'returns',
              'return_items',
              'stock_snapshots',
              'analytics_excluded_documents',
            ];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const periodStart = params.windowStart
      ? new Date(`${params.windowStart}T00:00:00Z`)
      : new Date('2019-01-01T00:00:00Z');
    const periodEnd = params.windowEnd
      ? new Date(`${params.windowEnd}T23:59:59Z`)
      : new Date();

    const runInsert = await client.query(
      `
        INSERT INTO analytics_calc_runs (
          metric_family,
          formula_version,
          period_start,
          period_end,
          window_start,
          window_end,
          store_timezone,
          source_tables,
          params_snapshot,
          exclusions_applied,
          requested_by_user_id,
          reliability_status,
          status,
          is_published
        )
        VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8::jsonb, $9::jsonb, '[]'::jsonb, $10, 'partial_history', 'queued', false)
        RETURNING *
      `,
      [
        params.metricFamily,
        formulaVersion,
        periodStart.toISOString(),
        periodEnd.toISOString(),
        params.windowStart ?? null,
        params.windowEnd ?? null,
        DEFAULT_STORE_TIMEZONE,
        JSON.stringify(sourceTables),
        JSON.stringify({
          windowStart: params.windowStart ?? null,
          windowEnd: params.windowEnd ?? null,
          reason: params.reason ?? null,
        }),
        params.requestedByUserId,
      ],
    );
    const createdRun = mapCalcRunRow(runInsert.rows[0] as Record<string, unknown>);

    const jobInsert = await client.query<{ id: string }>(
      `
        INSERT INTO background_jobs (
          job_type,
          dedup_key,
          payload,
          priority,
          max_attempts,
          run_after
        )
        VALUES ($1, $2, $3::jsonb, $4, $5, now())
        ON CONFLICT (dedup_key) WHERE (dedup_key IS NOT NULL AND status IN ('pending', 'running'))
        DO NOTHING
        RETURNING id
      `,
      [
        jobType,
        dedupKey,
        JSON.stringify({
          calcRunId: createdRun.id,
          windowStart: params.windowStart ?? null,
          windowEnd: params.windowEnd ?? null,
          requestedByUserId: params.requestedByUserId,
        }),
        params.priority ?? 50,
        params.maxAttempts ?? 3,
      ],
    );

    if (jobInsert.rows[0]) {
      const jobId = jobInsert.rows[0].id;
      const updatedRun = await client.query(
        `UPDATE analytics_calc_runs SET background_job_id = $2 WHERE id = $1 RETURNING *`,
        [createdRun.id, jobId],
      );
      await client.query('COMMIT');
      return {
        run: mapCalcRunRow(updatedRun.rows[0] as Record<string, unknown>),
        jobId,
        deduplicated: false,
      };
    }

    await client.query('ROLLBACK');

    const existingJob = await pool.query<{ id: string; payload: Record<string, unknown> }>(
      `
        SELECT id, payload
        FROM background_jobs
        WHERE dedup_key = $1
          AND status IN ('pending', 'running')
        ORDER BY created_at DESC
        LIMIT 1
      `,
      [dedupKey],
    );
    if (!existingJob.rows[0]) {
      throw new Error('Concurrent deduplicated job disappeared before lookup');
    }
    const existingJobId = existingJob.rows[0].id;
    const existingRunId =
      typeof existingJob.rows[0].payload?.['calcRunId'] === 'string'
        ? existingJob.rows[0].payload['calcRunId']
        : null;
    const existingRunRes = existingRunId
      ? await pool.query(`SELECT * FROM analytics_calc_runs WHERE id = $1 LIMIT 1`, [existingRunId])
      : await pool.query(
          `SELECT * FROM analytics_calc_runs WHERE background_job_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [existingJobId],
        );
    if (!existingRunRes.rows[0]) {
      throw new Error(`Active analytics job ${existingJobId} has no linked calc run`);
    }
    return {
      run: mapCalcRunRow(existingRunRes.rows[0] as Record<string, unknown>),
      jobId: existingJobId,
      deduplicated: true,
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

function classifyAbcByShare(cumPrevPct: number, aPct: number, bPct: number): AbcClass {
  if (cumPrevPct < aPct) return 'A';
  if (cumPrevPct < bPct) return 'B';
  return 'C';
}

function computeMeanAndPopStd(values: number[]): { mean: number; std: number; variance: number } {
  if (values.length === 0) return { mean: 0, std: 0, variance: 0 };
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  let sq = 0;
  for (const v of values) {
    const d = v - mean;
    sq += d * d;
  }
  const variance = sq / values.length;
  return { mean, std: Math.sqrt(variance), variance };
}

function round(val: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

export async function rebuildAssortmentSnapshotForRun(params: {
  calcRunId: string;
  windowStart?: string | null;
  windowEnd?: string | null;
}): Promise<RebuildAssortmentResult> {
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

    const dailyRunRes = await client.query<{
      id: string;
      window_start: string | Date;
      window_end: string | Date;
      store_timezone: string;
    }>(
      `
        SELECT id, window_start, window_end, store_timezone
        FROM analytics_calc_runs
        WHERE metric_family = 'daily_sales'
          AND is_published = true
          AND status = 'completed'
        LIMIT 1
      `,
    );
    if (!dailyRunRes.rows[0]) {
      throw new Error('No published daily_sales calc run found. Run Stage 2B.4.1 daily rebuild first.');
    }
    const dailyRunId = dailyRunRes.rows[0].id;
    const dailyWindowEnd = toDateOnly(dailyRunRes.rows[0].window_end)!;

    const settings = await loadAnalyticsAssortmentSettings(client);
    const stockHealthConfig = await loadStockHealthConfig(client);
    const marginConfig = await loadMarginConfig(client);
    const tz = settings.storeTimezone;

    let windowStart: string;
    let windowEnd: string;
    let months: CalendarMonthSlice[];
    if (params.windowStart && params.windowEnd) {
      windowStart = params.windowStart;
      windowEnd = params.windowEnd;
      months = buildMonthsCoveringRange(windowStart, windowEnd);
    } else {
      const resolved = resolveCanonicalFullMonthsWindow(dailyWindowEnd, settings.abcWindowMonths);
      windowStart = resolved.windowStart;
      windowEnd = resolved.windowEnd;
      months = resolved.months;
    }
    const totalDaysInWindow = diffDaysInclusive(windowStart, windowEnd);
    const monthsCount = months.length;

    // Fetch active baseline timestamp & timezone-local baseline date.
    const baselineRes = await client.query<{
      id: string;
      completed_at: Date | null;
      baseline_date_local: string | null;
    }>(
      `
        SELECT
          id,
          completed_at,
          (completed_at AT TIME ZONE $1)::date::text AS baseline_date_local
        FROM stock_snapshots
        WHERE is_active_baseline = true AND status = 'completed'
        ORDER BY completed_at DESC NULLS LAST
        LIMIT 1
      `,
      [tz],
    );
    const baselineCompletedAt = baselineRes.rows[0]?.completed_at ?? null;
    const baselineDate = baselineRes.rows[0]?.baseline_date_local ?? null;
    // Deterministic as-of date for recency metrics (days without sales/movements/inflow, 180d/365d demand).
    const asOfDate = baselineDate ?? dailyWindowEnd;

    // Fetch active exclusions snapshot (for stock movements & checks).
    const exclRes = await client.query<{
      id: string;
      exclusion_level: string;
      entity_type: string;
      stock_movement_id: string | null;
      document_item_id: string | null;
      document_id: string | null;
      external_id: string | null;
      exclusion_scope: string;
      reason: string;
    }>(
      `
        SELECT id, exclusion_level, entity_type, stock_movement_id, document_item_id, document_id, external_id, exclusion_scope, reason
        FROM analytics_excluded_documents
        WHERE is_active = true
        ORDER BY created_at ASC, id ASC
      `,
    );
    const exclusionsApplied = exclRes.rows.map((r) => ({
      id: r.id,
      exclusionLevel: r.exclusion_level,
      entityType: r.entity_type,
      stockMovementId: r.stock_movement_id,
      documentItemId: r.document_item_id,
      documentId: r.document_id,
      externalId: r.external_id,
      exclusionScope: r.exclusion_scope,
      reason: r.reason,
    }));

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
      .filter(
        (e) => e.exclusion_level === 'document' && e.entity_type === 'return' && e.document_id,
      )
      .map((e) => e.document_id as string);
    const exclReturnItemIds = exclRes.rows
      .filter(
        (e) =>
          e.exclusion_level === 'document_item' &&
          e.entity_type === 'return_item' &&
          e.document_item_id,
      )
      .map((e) => e.document_item_id as string);
    const exclStockMovementIds = exclRes.rows
      .filter(
        (e) =>
          e.exclusion_level === 'stock_movement' &&
          e.exclusion_scope === 'stock_and_analytics' &&
          e.stock_movement_id,
      )
      .map((e) => e.stock_movement_id as string);

    // Fetch default/active warehouses.
    const whRes = await client.query<{ id: string }>(
      `SELECT id FROM warehouses WHERE is_active = true AND is_pre_cutover_test = false ORDER BY is_default DESC, created_at ASC`,
    );
    const primaryWarehouseId = whRes.rows[0]?.id;
    if (!primaryWarehouseId) {
      throw new Error('No active warehouse found');
    }

    // Identify PCP rifle category subtree (for suggested_strategic_role heuristic only).
    const pcpCatRes = await client.query<{ id: string }>(
      `
        WITH RECURSIVE pcp_tree AS (
          SELECT id FROM categories
          WHERE lower(name) LIKE '%винтовки pcp%' OR lower(name) LIKE '%jaeger%' OR lower(name) LIKE '%егерь%'
          UNION
          SELECT c.id FROM categories c JOIN pcp_tree t ON c.parent_id = t.id
        )
        SELECT id FROM pcp_tree
        WHERE id NOT IN (
          SELECT id FROM categories WHERE lower(name) LIKE 'аксессуар%'
        )
      `,
    );
    const pcpCategoryIds = new Set(pcpCatRes.rows.map((r) => r.id));

    // Identify products excluded from assortment analytics per Variant A settings.
    const prodMetaRes = await client.query<{
      id: string;
      category_id: string | null;
      is_active: boolean;
      is_deleted_externally: boolean;
      strategic_role: string;
      is_excluded: boolean;
      last_purchase_price: string | null;
      last_cost: string | null;
      retail_price: string | null;
    }>(
      `
        SELECT
          p.id,
          p.category_id,
          p.is_active,
          p.is_deleted_externally,
          p.strategic_role,
          p.last_purchase_price::text,
          p.last_cost::text,
          p.retail_price::text,
          (
            p.id = ANY($1::uuid[])
            OR (p.category_id IS NOT NULL AND p.category_id = ANY($2::uuid[]))
            OR EXISTS (
              SELECT 1 FROM product_tag_links ptl
              WHERE ptl.product_id = p.id AND ptl.tag_id = ANY($3::uuid[])
            )
          ) AS is_excluded
        FROM products p
      `,
      [
        settings.excludedAssortmentProductIds,
        settings.excludedAssortmentCategoryIds,
        settings.excludedAssortmentTagIds,
      ],
    );

    const productMeta = new Map(prodMetaRes.rows.map((r) => [r.id, r]));

    // Pull monthly metrics from published daily_sales mart (Variant A preserved).
    const monthlySalesRes = await client.query<{
      warehouse_id: string;
      product_id: string;
      ym: string;
      gross_revenue: string;
      returns_amount: string;
      net_revenue: string;
      qty_sold: string;
      qty_returned: string;
      net_qty: string;
      known_cost_revenue: string;
      known_cogs_raw: string | null;
      known_profit_raw: string | null;
      is_excluded: boolean;
    }>(
      `
        SELECT
          m.warehouse_id,
          m.product_id,
          to_char(m.metric_date, 'YYYY-MM') AS ym,
          SUM(m.revenue)::text AS gross_revenue,
          SUM(m.returns_amount)::text AS returns_amount,
          SUM(m.net_revenue)::text AS net_revenue,
          SUM(m.qty_sold)::text AS qty_sold,
          SUM(m.qty_returned)::text AS qty_returned,
          SUM(m.net_qty)::text AS net_qty,
          SUM(m.known_cost_revenue)::text AS known_cost_revenue,
          SUM(m.cogs)::text AS known_cogs_raw,
          SUM(m.gross_profit)::text AS known_profit_raw,
          bool_or(m.is_excluded_from_assortment_analytics) AS is_excluded
        FROM analytics_daily_product_metrics m
        WHERE m.calc_run_id = $1
          AND m.metric_date BETWEEN $2::date AND $3::date
        GROUP BY m.warehouse_id, m.product_id, to_char(m.metric_date, 'YYYY-MM')
      `,
      [dailyRunId, windowStart, windowEnd],
    );

    // Pull check-level multi-item participation (excluding active sale/sale_item exclusions).
    const checksRes = await client.query<{
      warehouse_id: string;
      product_id: string;
      total_checks: number;
      multi_item_checks: number;
    }>(
      `
        WITH clean_items AS (
          SELECT
            s.id AS sale_id,
            s.warehouse_id,
            si.product_id
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
            AND (s.sold_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
            AND si.product_id IS NOT NULL
            AND NOT (s.id = ANY($4::uuid[]))
            AND NOT (si.id = ANY($5::uuid[]))
        ),
        check_sizes AS (
          SELECT sale_id, COUNT(DISTINCT product_id)::int AS sku_cnt
          FROM clean_items
          GROUP BY sale_id
        )
        SELECT
          ci.warehouse_id,
          ci.product_id,
          COUNT(DISTINCT ci.sale_id)::int AS total_checks,
          COUNT(DISTINCT ci.sale_id) FILTER (WHERE cs.sku_cnt >= 2)::int AS multi_item_checks
        FROM clean_items ci
        JOIN check_sizes cs ON cs.sale_id = ci.sale_id
        GROUP BY ci.warehouse_id, ci.product_id
      `,
      [tz, windowStart, windowEnd, exclSaleDocIds, exclSaleItemIds],
    );

    const checkStatsByKey = new Map<string, { total: number; multi: number }>();
    for (const r of checksRes.rows) {
      checkStatsByKey.set(`${r.warehouse_id}:${r.product_id}`, {
        total: Number(r.total_checks),
        multi: Number(r.multi_item_checks),
      });
    }

    // Total clean checks in window (for total_checks_share_pct).
    const totalChecksRes = await client.query<{ cnt: number }>(
      `
        SELECT COUNT(DISTINCT s.id)::int AS cnt
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        WHERE s.status = 'posted'
          AND s.is_pre_cutover_test = false
          AND (s.sold_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
          AND si.product_id IS NOT NULL
          AND NOT (s.id = ANY($4::uuid[]))
          AND NOT (si.id = ANY($5::uuid[]))
      `,
      [tz, windowStart, windowEnd, exclSaleDocIds, exclSaleItemIds],
    );
    const totalCleanChecksWindow = Math.max(0, Number(totalChecksRes.rows[0]?.cnt ?? 0));

    // Stage 2B.4.4: Strictly causal dual-contour margin inputs (received_at <= sold_at).
    const dualMarginInputs = await loadDualMarginInputsForWindow({
      client,
      tz,
      windowStart,
      windowEnd,
      exclSaleDocIds,
      exclSaleItemIds,
      exclReturnDocIds,
      exclReturnItemIds,
    });
    const overlapValidation: MarginOverlapValidationDto = dualMarginInputs.overlapValidation;

    const activeWarehouseIds = new Set(whRes.rows.map((w) => w.id));

    // Fetch open physical_vs_ledger_mismatch discrepancies (per warehouse x product).
    const mismatchRes = await client.query<{
      warehouse_id: string;
      product_id: string;
    }>(
      `
        SELECT DISTINCT warehouse_id, product_id
        FROM inventory_discrepancies
        WHERE status = 'open'
          AND is_pre_cutover_test = false
          AND probable_cause = 'physical_vs_ledger_mismatch'
      `,
    );
    const mismatchPairSet = new Set(
      mismatchRes.rows.map((m) => `${m.warehouse_id}:${m.product_id}`),
    );

    // Fetch current inventory balances for anchor reconstruction and multi-warehouse aggregation,
    // subtracting net pre-cutover test movement deltas (Decision 5A).
    const balancesRes = await client.query<{
      warehouse_id: string;
      product_id: string;
      physical_qty: string;
      reserved_qty: string;
      external_sync_status: string;
      updated_at: Date;
    }>(
      `
        WITH pre_cutover_test_deltas AS (
          SELECT
            warehouse_id,
            product_id,
            COALESCE(SUM(qty_delta), 0) AS test_net_delta
          FROM stock_movements
          WHERE is_pre_cutover_test = true
          GROUP BY 1, 2
        )
        SELECT
          ib.warehouse_id,
          ib.product_id,
          (ib.physical_qty - COALESCE(ptd.test_net_delta, 0))::text AS physical_qty,
          ib.reserved_qty::text,
          ib.external_sync_status,
          ib.updated_at
        FROM inventory_balances ib
        JOIN warehouses w ON w.id = ib.warehouse_id
        LEFT JOIN pre_cutover_test_deltas ptd
          ON ptd.warehouse_id = ib.warehouse_id
         AND ptd.product_id = ib.product_id
        WHERE w.is_pre_cutover_test = false
      `,
    );
    const balanceByKey = new Map<
      string,
      { qty: number; reservedQty: number; syncStatus: string; updatedAtMs: number }
    >();
    const balancesByProduct = new Map<string, WarehouseBalanceInput[]>();
    for (const b of balancesRes.rows) {
      const key = `${b.warehouse_id}:${b.product_id}`;
      const qty = Number(b.physical_qty);
      const reservedQty = Number(b.reserved_qty);
      balanceByKey.set(key, {
        qty,
        reservedQty,
        syncStatus: b.external_sync_status,
        updatedAtMs: b.updated_at.getTime(),
      });
      if (activeWarehouseIds.has(b.warehouse_id)) {
        let list = balancesByProduct.get(b.product_id);
        if (!list) {
          list = [];
          balancesByProduct.set(b.product_id, list);
        }
        list.push({
          warehouseId: b.warehouse_id,
          externalSyncStatus: b.external_sync_status,
          physicalQty: qty,
          reservedQty,
          hasOpenPhysicalVsLedgerMismatch: mismatchPairSet.has(key),
        });
      }
    }

    // Fetch daily net_qty from published daily_sales mart for exact per-day ADS_oos math.
    const dailyNetQtyRes = await client.query<{
      warehouse_id: string;
      product_id: string;
      metric_date: string | Date;
      net_qty: string;
    }>(
      `
        SELECT warehouse_id, product_id, metric_date, net_qty::text
        FROM analytics_daily_product_metrics
        WHERE calc_run_id = $1
          AND metric_date BETWEEN $2::date AND $3::date
          AND net_qty <> 0
      `,
      [dailyRunId, windowStart, windowEnd],
    );
    const dailyNetQtyByKey = new Map<string, Map<string, number>>();
    for (const row of dailyNetQtyRes.rows) {
      const key = `${row.warehouse_id}:${row.product_id}`;
      const dStr = toDateOnly(row.metric_date);
      if (!dStr) continue;
      let dMap = dailyNetQtyByKey.get(key);
      if (!dMap) {
        dMap = new Map<string, number>();
        dailyNetQtyByKey.set(key, dMap);
      }
      dMap.set(dStr, (dMap.get(dStr) ?? 0) + Number(row.net_qty));
    }

    // Fetch rolling 180d/365d sales and last_sale_date up to asOfDate from published daily_sales mart
    // (automatically excludes #7274 and respects Variant A).
    const salesRecencyRes = await client.query<{
      product_id: string;
      last_sale_date: string | Date | null;
      sold_180d_qty: string;
      sold_365d_qty: string;
    }>(
      `
        SELECT
          product_id,
          MAX(metric_date) FILTER (WHERE qty_sold > 0 AND metric_date <= $2::date) AS last_sale_date,
          COALESCE(SUM(net_qty) FILTER (WHERE metric_date > ($2::date - 180) AND metric_date <= $2::date), 0)::numeric(14, 3)::text AS sold_180d_qty,
          COALESCE(SUM(net_qty) FILTER (WHERE metric_date > ($2::date - 365) AND metric_date <= $2::date), 0)::numeric(14, 3)::text AS sold_365d_qty
        FROM analytics_daily_product_metrics
        WHERE calc_run_id = $1
          AND metric_date <= $2::date
        GROUP BY product_id
      `,
      [dailyRunId, asOfDate],
    );
    const salesRecencyByProduct = new Map<
      string,
      { lastSaleDate: string | null; sold180dQty: number; sold365dQty: number }
    >();
    for (const r of salesRecencyRes.rows) {
      salesRecencyByProduct.set(r.product_id, {
        lastSaleDate: toDateOnly(r.last_sale_date),
        sold180dQty: Number(r.sold_180d_qty),
        sold365dQty: Number(r.sold_365d_qty),
      });
    }

    // Fetch last_movement_date & last_inflow_date across ALL non-excluded stock movements up to asOfDate.
    const moveRecencyRes = await client.query<{
      product_id: string;
      last_movement_date: string | null;
      last_inflow_date: string | null;
    }>(
      `
        SELECT
          product_id,
          MAX((occurred_at AT TIME ZONE $1)::date)::text AS last_movement_date,
          MAX((occurred_at AT TIME ZONE $1)::date) FILTER (
            WHERE movement_type IN ('purchase_receipt', 'transfer_in') AND qty_delta > 0
          )::text AS last_inflow_date
        FROM stock_movements
        WHERE is_pre_cutover_test = false
          AND NOT (id = ANY($2::uuid[]))
          AND (occurred_at AT TIME ZONE $1)::date <= $3::date
        GROUP BY product_id
      `,
      [tz, exclStockMovementIds, asOfDate],
    );
    const moveRecencyByProduct = new Map<
      string,
      { lastMovementDate: string | null; lastInflowDate: string | null }
    >();
    for (const r of moveRecencyRes.rows) {
      moveRecencyByProduct.set(r.product_id, {
        lastMovementDate: r.last_movement_date,
        lastInflowDate: r.last_inflow_date,
      });
    }

    // Compute exact timezone-aware day boundaries for per-day OOS/in-stock reconstruction.
    const dayBoundsRes = await client.query<{
      day_date: string;
      start_ts: Date;
      end_ts_excl: Date;
    }>(
      `
        SELECT
          d::date::text AS day_date,
          (d::date::timestamp AT TIME ZONE $1) AS start_ts,
          ((d::date + 1)::timestamp AT TIME ZONE $1) AS end_ts_excl
        FROM generate_series($2::date, $3::date, interval '1 day') AS d
        ORDER BY d ASC
      `,
      [tz, windowStart, windowEnd],
    );
    const windowDaySlices: DayBoundarySlice[] = dayBoundsRes.rows.map((r) => ({
      date: r.day_date,
      startMs: r.start_ts.getTime(),
      endMsExclusive: r.end_ts_excl.getTime(),
    }));

    // Fetch open movement_chain_gap cutoffs using COALESCE(sm.occurred_at, d.detected_at).
    const gapsRes = await client.query<{
      warehouse_id: string;
      product_id: string;
      max_gap_at: Date;
    }>(
      `
        SELECT
          d.warehouse_id,
          d.product_id,
          MAX(COALESCE(sm.occurred_at, d.detected_at)) AS max_gap_at
        FROM inventory_discrepancies d
        LEFT JOIN stock_movements sm ON sm.id = d.related_movement_id
        WHERE d.status = 'open'
          AND d.is_pre_cutover_test = false
          AND d.probable_cause = 'movement_chain_gap'
        GROUP BY d.warehouse_id, d.product_id
      `,
    );
    const gapCutoffByKey = new Map<string, number>();
    for (const g of gapsRes.rows) {
      gapCutoffByKey.set(`${g.warehouse_id}:${g.product_id}`, g.max_gap_at.getTime());
    }

    // Open discrepancies total count for run metadata.
    const openDiscRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM inventory_discrepancies WHERE status = 'open' AND is_pre_cutover_test = false`,
    );
    const openDiscrepanciesCount = Number(openDiscRes.rows[0]?.cnt ?? 0);

    // Fetch non-excluded stock movements from windowStart onwards for exact interval math.
    const windowStartBoundaryRes = await client.query<{ ts: Date }>(
      `SELECT ($1::date::timestamp AT TIME ZONE $2) AS ts`,
      [windowStart, tz],
    );
    const windowStartMs = windowStartBoundaryRes.rows[0]!.ts.getTime();

    // Compute exact timezone-aware month boundaries from PG.
    const monthBoundsRes = await client.query<{
      ym: string;
      start_ts: Date;
      end_ts_excl: Date;
    }>(
      `
        SELECT
          to_char(d::date, 'YYYY-MM') AS ym,
          (s_date::timestamp AT TIME ZONE $1) AS start_ts,
          ((e_date::date + 1)::timestamp AT TIME ZONE $1) AS end_ts_excl
        FROM unnest($2::date[], $3::date[]) AS t(s_date, e_date)
        CROSS JOIN LATERAL (SELECT s_date AS d) x
      `,
      [
        tz,
        months.map((m) => m.startDate),
        months.map((m) => m.endDate),
      ],
    );
    const tzMonthBounds = new Map<string, { startMs: number; endMsExclusive: number }>();
    for (const mb of monthBoundsRes.rows) {
      tzMonthBounds.set(mb.ym, {
        startMs: mb.start_ts.getTime(),
        endMsExclusive: mb.end_ts_excl.getTime(),
      });
    }
    const resolvedMonths = months.map((m) => {
      const b = tzMonthBounds.get(m.key);
      return b ? { ...m, startMs: b.startMs, endMsExclusive: b.endMsExclusive } : m;
    });

    const movementsRes = await client.query<{
      warehouse_id: string;
      product_id: string;
      occurred_at: Date;
      qty_delta: string;
    }>(
      `
        SELECT warehouse_id, product_id, occurred_at, qty_delta::text
        FROM stock_movements
        WHERE is_pre_cutover_test = false
          AND occurred_at >= $1::timestamptz
          AND NOT (id = ANY($2::uuid[]))
        ORDER BY warehouse_id, product_id, occurred_at DESC, created_at DESC, id DESC
      `,
      [new Date(windowStartMs).toISOString(), exclStockMovementIds],
    );

    const movementsByKey = new Map<string, Array<{ tsMs: number; delta: number }>>();
    for (const mv of movementsRes.rows) {
      const key = `${mv.warehouse_id}:${mv.product_id}`;
      let list = movementsByKey.get(key);
      if (!list) {
        list = [];
        movementsByKey.set(key, list);
      }
      list.push({ tsMs: mv.occurred_at.getTime(), delta: Number(mv.qty_delta) });
    }

    // Build universe of (warehouse_id, product_id): all active non-deleted products on primary warehouse
    // + any product that had sales in the canonical window (including archived/excluded per Variant A).
    type ProductAgg = {
      warehouseId: string;
      productId: string;
      isActive: boolean;
      isExcluded: boolean;
      strategicRole: StrategicRole;
      categoryId: string | null;
      grossRevenue: number;
      returnsAmount: number;
      netRevenue: number;
      qtySold: number;
      qtyReturned: number;
      netQty: number;
      knownCostRevenue: number;
      knownCogs: number;
      knownProfit: number;
      hasAnyKnownCost: boolean;
      monthlyNetQty: number[];
    };

    const aggByKey = new Map<string, ProductAgg>();
    const monthIndexByKey = new Map(resolvedMonths.map((m, i) => [m.key, i]));

    for (const p of prodMetaRes.rows) {
      if (p.is_active && !p.is_deleted_externally) {
        const key = `${primaryWarehouseId}:${p.id}`;
        aggByKey.set(key, {
          warehouseId: primaryWarehouseId,
          productId: p.id,
          isActive: true,
          isExcluded: p.is_excluded,
          strategicRole: p.strategic_role as StrategicRole,
          categoryId: p.category_id,
          grossRevenue: 0,
          returnsAmount: 0,
          netRevenue: 0,
          qtySold: 0,
          qtyReturned: 0,
          netQty: 0,
          knownCostRevenue: 0,
          knownCogs: 0,
          knownProfit: 0,
          hasAnyKnownCost: false,
          monthlyNetQty: new Array<number>(monthsCount).fill(0),
        });
      }
    }

    for (const row of monthlySalesRes.rows) {
      const key = `${row.warehouse_id}:${row.product_id}`;
      let agg = aggByKey.get(key);
      if (!agg) {
        const pm = productMeta.get(row.product_id);
        agg = {
          warehouseId: row.warehouse_id,
          productId: row.product_id,
          isActive: Boolean(pm?.is_active && !pm?.is_deleted_externally),
          isExcluded: Boolean(row.is_excluded || pm?.is_excluded),
          strategicRole: (pm?.strategic_role ?? 'standard') as StrategicRole,
          categoryId: pm?.category_id ?? null,
          grossRevenue: 0,
          returnsAmount: 0,
          netRevenue: 0,
          qtySold: 0,
          qtyReturned: 0,
          netQty: 0,
          knownCostRevenue: 0,
          knownCogs: 0,
          knownProfit: 0,
          hasAnyKnownCost: false,
          monthlyNetQty: new Array<number>(monthsCount).fill(0),
        };
        aggByKey.set(key, agg);
      } else if (row.is_excluded) {
        agg.isExcluded = true;
      }

      agg.grossRevenue += Number(row.gross_revenue);
      agg.returnsAmount += Number(row.returns_amount);
      agg.netRevenue += Number(row.net_revenue);
      agg.qtySold += Number(row.qty_sold);
      agg.qtyReturned += Number(row.qty_returned);
      agg.netQty += Number(row.net_qty);
      agg.knownCostRevenue += Number(row.known_cost_revenue);
      if (row.known_cogs_raw !== null) {
        agg.knownCogs += Number(row.known_cogs_raw);
        agg.hasAnyKnownCost = true;
      }
      if (row.known_profit_raw !== null) {
        agg.knownProfit += Number(row.known_profit_raw);
        agg.hasAnyKnownCost = true;
      }
      const mIdx = monthIndexByKey.get(row.ym);
      if (mIdx !== undefined) {
        agg.monthlyNetQty[mIdx]! += Number(row.net_qty);
      }
    }

    const protectedRoleSet = new Set<string>(settings.protectedStrategicRoles);
    const baselineMs = baselineCompletedAt ? baselineCompletedAt.getTime() : 0;

    // Step 1: Compute per-product metrics before ABC ranking.
    type SnapshotDraft = {
      agg: ProductAgg;
      revenueSharePct: number;
      cumulativeRevenueSharePct: number;
      costCoveragePct: number;
      knownCogs: number | null;
      knownGrossProfit: number | null;
      abcRevenueClass: AbcClass | null;
      abcProfitClass: AbcClass | null;
      xyzClass: XyzClass | null;
      xyzReason: XyzReason;
      cvOosAdjusted: number | null;
      adi: number | null;
      cv2: number | null;
      zeroRate: number;
      demandPattern: DemandPattern;
      demandSegment: DemandSegment;
      validMonthsCount: number;
      activeMonthsCount: number;
      activeValidMonthsCount: number;
      inStockDaysInWindow: number | null;
      totalChecksCount: number;
      multiItemChecksCount: number;
      multiItemChecksShare: number;
      totalChecksSharePct: number;
      isProtectedRole: boolean;
      suggestedStrategicRole: StrategicRole | null;
      suggestedRoleReason: string | null;
      reliabilityStatus: AnalyticsReliabilityStatus;
      metricsBreakdown: Record<string, unknown>;
      // Stage 2B.4.3 stock health & turnover fields
      stockHealth: StockHealthStatus;
      healthReasonCode: StockHealthReasonCode;
      healthReasonDetails: Record<string, unknown>;
      isNewArrivalProtected: boolean;
      currentPhysicalQty: number | null;
      currentReservedQty: number | null;
      currentAvailableQty: number | null;
      stockSyncStatus: string;
      inStockDays: number | null;
      oosDays: number | null;
      unknownStockDays: number;
      inStockRatio: number | null;
      avgDailySalesOos: number | null;
      avgConfirmedStock: number | null;
      daysOfStockLeft: number | null;
      monthsOfStockCoverage: number | null;
      turnoverDays: number | null;
      lastSaleDate: string | null;
      lastMovementDate: string | null;
      lastInflowDate: string | null;
      daysWithoutSales: number | null;
      daysWithoutMovements: number | null;
      daysSinceLastInflow: number | null;
      sold180dQty: number;
      stockValuePurchase: number | null;
      stockValuePurchaseSource: string | null;
      stockValueRetail: number | null;
      // Stage 2B.4.4 dual-contour margin & GMROI fields
      knownCostQty: number;
      qtyCostCoveragePct: number;
      factualMarginPct: number | null;
      factualMarkupPct: number | null;
      factualMarginReliability: 'reliable' | 'partial' | 'insufficient_data';
      estimatedCoveredRevenue: number;
      estimatedCoveredQty: number;
      estimatedCogsByPurchase: number | null;
      estimatedReturnsCogs: number | null;
      estimatedGrossProfitByPurchase: number | null;
      estimatedCostCoveragePct: number;
      estimatedQtyCostCoveragePct: number;
      estimatedMarginPct: number | null;
      estimatedMarkupPct: number | null;
      estimatedMarginTag: 'estimated_not_accounting' | null;
      estimatedMarginReliability: 'estimated' | 'insufficient_data';
      gmroiFactual: number | null;
      gmroiEstimated: number | null;
    };

    const drafts: SnapshotDraft[] = [];

    for (const [key, agg] of aggByKey.entries()) {
      const checkStats = checkStatsByKey.get(key) ?? { total: 0, multi: 0 };
      const multiItemChecksShare =
        checkStats.total > 0 ? round(checkStats.multi / checkStats.total, 4) : 0;
      const totalChecksSharePct =
        totalCleanChecksWindow > 0 ? round((checkStats.total / totalCleanChecksWindow) * 100, 4) : 0;

      const costCoveragePct =
        agg.grossRevenue > 0
          ? Math.min(100, round((agg.knownCostRevenue / agg.grossRevenue) * 100, 2))
          : 0;
      const knownCogs = agg.hasAnyKnownCost ? round(agg.knownCogs, 2) : null;
      const knownGrossProfit = agg.hasAnyKnownCost ? round(agg.knownProfit, 2) : null;

      // Exact event-interval monthly stock reconstruction.
      const balance = balanceByKey.get(key);
      const stockUnknown = !balance || balance.syncStatus !== 'ok';
      const gapCutoffMs = gapCutoffByKey.get(key) ?? null;

      const monthInStockRatios: Array<number | null> = new Array<number | null>(monthsCount).fill(null);
      let inStockDaysTotal = 0;
      let confirmedMonthsCount = 0;
      let gapMonthsCount = 0;

      if (!stockUnknown && balance) {
        const anchorMs = Math.max(baselineMs, balance.updatedAtMs);
        const moves = movementsByKey.get(key) ?? [];
        // Precompute constant-stock segments [startMs, endMs, qty] ordered backward (endMs >= startMs).
        const segments: Array<{ startMs: number; endMs: number; qty: number }> = [];
        let qty = balance.qty;
        let segEndMs = Math.max(anchorMs, resolvedMonths[monthsCount - 1]!.endMsExclusive);
        for (const mv of moves) {
          if (mv.tsMs <= segEndMs) {
            segments.push({ startMs: mv.tsMs, endMs: segEndMs, qty });
            segEndMs = mv.tsMs;
          }
          qty -= mv.delta;
        }
        segments.push({
          startMs: resolvedMonths[0]!.startMs,
          endMs: segEndMs,
          qty,
        });

        for (let i = 0; i < monthsCount; i += 1) {
          const m = resolvedMonths[i]!;
          if (gapCutoffMs !== null && gapCutoffMs >= m.startMs) {
            monthInStockRatios[i] = null;
            gapMonthsCount += 1;
            continue;
          }
          const monthDur = m.endMsExclusive - m.startMs;
          let inStockMs = 0;
          for (const seg of segments) {
            if (seg.qty <= 0) continue;
            const oStart = Math.max(seg.startMs, m.startMs);
            const oEnd = Math.min(seg.endMs, m.endMsExclusive);
            if (oEnd > oStart) {
              inStockMs += oEnd - oStart;
            }
          }
          const ratio = monthDur > 0 ? Math.min(1, Math.max(0, inStockMs / monthDur)) : 0;
          monthInStockRatios[i] = round(ratio, 4);
          inStockDaysTotal += ratio * m.days;
          confirmedMonthsCount += 1;
        }
      }

      // Monthly demands (clamped >= 0 for Syntetos–Boylan / XYZ dispersion; signed value kept in breakdown).
      const clampedDemands = agg.monthlyNetQty.map((q) => (q > 0 ? q : 0));
      const positiveDemands: number[] = [];
      for (const d of clampedDemands) {
        if (d > 0) positiveDemands.push(d);
      }

      const activeMonthsCount = positiveDemands.length;
      const zeroRate = monthsCount > 0 ? round((monthsCount - activeMonthsCount) / monthsCount, 4) : 1;
      const adi = activeMonthsCount > 0 ? round(monthsCount / activeMonthsCount, 4) : null;
      let cv2: number | null = null;
      if (activeMonthsCount >= 2) {
        const stats = computeMeanAndPopStd(positiveDemands);
        if (stats.mean > 0) {
          cv2 = round(stats.variance / (stats.mean * stats.mean), 4);
        }
      }

      let demandPattern: DemandPattern;
      let demandSegment: DemandSegment;
      if (activeMonthsCount === 0) {
        demandPattern = 'no_sales';
        demandSegment = 'S0';
      } else if (activeMonthsCount === 1) {
        demandPattern = 'ultra_rare';
        demandSegment = 'S1';
      } else if (adi !== null && cv2 !== null) {
        if (adi < 1.32 && cv2 < 0.49) {
          demandPattern = 'smooth';
          demandSegment = 'S2';
        } else if (adi < 1.32 && cv2 >= 0.49) {
          demandPattern = 'erratic';
          demandSegment = 'S2';
        } else if (adi >= 1.32 && cv2 < 0.49) {
          demandPattern = 'intermittent';
          demandSegment = 'S3';
        } else {
          demandPattern = 'lumpy';
          demandSegment = 'S4';
        }
      } else {
        demandPattern = 'ultra_rare';
        demandSegment = 'S1';
      }

      // OOS-filtered XYZ calculation.
      const validMonthDemands: number[] = [];
      let activeValidMonthsCount = 0;
      for (let i = 0; i < monthsCount; i += 1) {
        const ratio = monthInStockRatios[i];
        if (ratio !== null && ratio >= settings.xyzMinMonthInStockRatio) {
          const d = clampedDemands[i]!;
          validMonthDemands.push(d);
          if (d > 0) activeValidMonthsCount += 1;
        }
      }
      const validMonthsCount = validMonthDemands.length;

      let xyzClass: XyzClass | null = null;
      let xyzReason: XyzReason = 'insufficient_valid_months';
      let cvOosAdjusted: number | null = null;

      if (agg.isExcluded) {
        xyzClass = null;
        xyzReason = 'excluded_from_assortment';
      } else if (validMonthsCount < settings.xyzMinValidMonths) {
        xyzClass = null;
        xyzReason = 'insufficient_valid_months';
      } else if (activeValidMonthsCount === 0) {
        xyzClass = null;
        xyzReason = 'zero_sales_with_stock';
      } else if (activeValidMonthsCount < settings.xyzMinActiveMonths) {
        xyzClass = null;
        xyzReason = 'insufficient_active_months';
      } else {
        const vStats = computeMeanAndPopStd(validMonthDemands);
        if (vStats.mean <= 0) {
          xyzClass = null;
          xyzReason = 'zero_mean_demand';
        } else {
          cvOosAdjusted = round(vStats.std / vStats.mean, 4);
          xyzReason = 'computed';
          if (cvOosAdjusted <= settings.xyzXY) {
            xyzClass = 'X';
          } else if (cvOosAdjusted <= settings.xyzYZ) {
            xyzClass = 'Y';
          } else {
            xyzClass = 'Z';
          }
        }
      }

      const reliabilityStatus: AnalyticsReliabilityStatus = stockUnknown
        ? 'insufficient_data'
        : gapMonthsCount > 0 || (agg.grossRevenue > 0 && costCoveragePct < settings.minProfitCostCoveragePct)
          ? 'partial_history'
          : 'reliable';

      // --- Stage 2B.4.3: Stock health, OOS, ADS_oos, DOC/MOS, turnover, valuation ---
      const pm = productMeta.get(agg.productId);
      const whBalances = balancesByProduct.get(agg.productId) ?? [];
      const aggregatedBalance = aggregateMultiWarehouseBalances(whBalances);
      const hasMovementChainGap = gapCutoffByKey.has(key);

      // Reconstruct exact per-day stock stats over the canonical 12-month window.
      const singleBalance = balanceByKey.get(key);
      const movesDesc = movementsByKey.get(key) ?? [];
      const dailyRecon = reconstructDailyStockMetrics({
        stockSyncStatus: aggregatedBalance.stockSyncStatus,
        anchorQty:
          aggregatedBalance.stockSyncStatus === 'ok' && singleBalance
            ? singleBalance.qty
            : aggregatedBalance.physicalQty,
        anchorUpdatedAtMs: singleBalance?.updatedAtMs ?? null,
        baselineMs,
        gapCutoffMs,
        movesDesc,
        days: windowDaySlices,
        dailyNetQtyByDate: dailyNetQtyByKey.get(key),
      });

      const coverage = computeOosAndCoverageMetrics({
        stockSyncStatus: aggregatedBalance.stockSyncStatus,
        availableQty: aggregatedBalance.availableQty,
        inStockDays: dailyRecon.inStockDays,
        oosDays: dailyRecon.oosDays,
        unknownStockDays: dailyRecon.unknownStockDays,
        netQtyInConfirmedInStockDays: dailyRecon.netQtyInConfirmedInStockDays,
        sumConfirmedStockQtyDays: dailyRecon.sumConfirmedStockQtyDays,
        minInStockDaysForAds: stockHealthConfig.thresholds.minInStockDaysForAds,
      });

      const salesRecency = salesRecencyByProduct.get(agg.productId);
      const moveRecency = moveRecencyByProduct.get(agg.productId);
      const lastSaleDate = salesRecency?.lastSaleDate ?? null;
      const lastMovementDate = moveRecency?.lastMovementDate ?? null;
      const lastInflowDate = moveRecency?.lastInflowDate ?? null;
      const sold180dQty = salesRecency?.sold180dQty ?? 0;
      const sold365dQty = salesRecency?.sold365dQty ?? 0;

      const daysWithoutSales = diffCalendarDays(asOfDate, lastSaleDate);
      const daysWithoutMovements = diffCalendarDays(asOfDate, lastMovementDate);
      const daysSinceLastInflow = diffCalendarDays(asOfDate, lastInflowDate);

      const lastPurchasePriceRaw =
        pm?.last_purchase_price !== null && pm?.last_purchase_price !== undefined
          ? Number(pm.last_purchase_price)
          : null;
      const lastCostRaw =
        pm?.last_cost !== null && pm?.last_cost !== undefined ? Number(pm.last_cost) : null;
      const retailPriceRaw =
        pm?.retail_price !== null && pm?.retail_price !== undefined
          ? Number(pm.retail_price)
          : null;

      const unitPurchasePrice =
        lastPurchasePriceRaw !== null && Number.isFinite(lastPurchasePriceRaw) && lastPurchasePriceRaw > 0
          ? lastPurchasePriceRaw
          : lastCostRaw !== null && Number.isFinite(lastCostRaw) && lastCostRaw > 0
            ? lastCostRaw
            : null;
      const unitPurchaseSource =
        lastPurchasePriceRaw !== null && Number.isFinite(lastPurchasePriceRaw) && lastPurchasePriceRaw > 0
          ? 'products.last_purchase_price'
          : lastCostRaw !== null && Number.isFinite(lastCostRaw) && lastCostRaw > 0
            ? 'products.last_cost'
            : null;
      const unitRetailPrice =
        retailPriceRaw !== null && Number.isFinite(retailPriceRaw) && retailPriceRaw > 0
          ? retailPriceRaw
          : null;

      const stockQtyReliableForValuation =
        (aggregatedBalance.stockSyncStatus === 'ok' ||
          aggregatedBalance.stockSyncStatus === 'partial_gap') &&
        aggregatedBalance.physicalQty !== null &&
        aggregatedBalance.physicalQty > 0;

      const stockValuePurchase =
        stockQtyReliableForValuation && unitPurchasePrice !== null
          ? round(aggregatedBalance.physicalQty! * unitPurchasePrice, 2)
          : null;
      const stockValuePurchaseSource = stockQtyReliableForValuation
        ? unitPurchaseSource ?? 'missing'
        : null;
      const stockValueRetail =
        stockQtyReliableForValuation && unitRetailPrice !== null
          ? round(aggregatedBalance.physicalQty! * unitRetailPrice, 2)
          : null;

      const isProtectedRole = protectedRoleSet.has(agg.strategicRole);

      const healthResult = classifyStockHealth({
        stockSyncStatus: aggregatedBalance.stockSyncStatus,
        physicalQty: aggregatedBalance.physicalQty,
        availableQty: aggregatedBalance.availableQty,
        sold180dQty,
        sold365dQty,
        activeMonths12m: activeMonthsCount,
        adsOos: coverage.adsOos,
        doc: coverage.daysOfStockLeft,
        mos: coverage.monthsOfStockCoverage,
        daysWithoutSales,
        daysWithoutMovements,
        daysSinceLastInflow,
        strategicRole: agg.strategicRole,
        isProtectedRole,
        hasMovementChainGap,
        unitPurchasePrice,
        unitRetailPrice,
        thresholds: stockHealthConfig.thresholds,
      });

      const effectiveSyncStatus =
        aggregatedBalance.stockSyncStatus === 'ok' && hasMovementChainGap
          ? 'partial_gap'
          : aggregatedBalance.stockSyncStatus;

      const enrichedReasonDetails: Record<string, unknown> = {
        ...healthResult.details,
        asOfDate,
        baselineDate,
        warehousesCount: aggregatedBalance.warehousesCount,
        problematicWarehousesCount: aggregatedBalance.problematicWarehousesCount,
        preBaselineCaveat:
          baselineDate && windowStart < baselineDate
            ? `Окно анализа (${windowStart}..${windowEnd}) предшествует опорному снимку baseline (${baselineDate}); исторический остаток реконструирован обратно от baseline.`
            : null,
      };

      const dm = dualMarginInputs.byKey.get(key);
      const dualMargin = computeDualContourMargin({
        grossRevenue: dm?.grossRevenueRaw ?? agg.grossRevenue,
        grossQty: dm?.grossQtySold ?? agg.qtySold,
        factualCoveredRevenue: dm?.factualCoveredRevenue ?? agg.knownCostRevenue,
        factualCoveredQty: dm?.factualCoveredQty ?? 0,
        factualCogs: dm?.factualCogs ?? agg.knownCogs,
        hasAnyFactualCost: dm?.hasAnyFactualCost ?? agg.hasAnyKnownCost,
        estimatedGrossCoveredRevenue: dm?.estimatedGrossCoveredRevenue ?? 0,
        estimatedGrossCoveredQty: dm?.estimatedGrossCoveredQty ?? 0,
        estimatedGrossCogs: dm?.estimatedGrossCogs ?? 0,
        estimatedReturnsCoveredAmount: dm?.estimatedReturnsCoveredAmount ?? 0,
        estimatedReturnsCogs: dm?.estimatedReturnsCogs ?? 0,
        hasAnyEstimatedCost: dm?.hasAnyEstimatedCost ?? false,
        stockValuePurchase,
        thresholds: marginConfig.thresholds,
      });

      drafts.push({
        agg,
        revenueSharePct: 0,
        cumulativeRevenueSharePct: 0,
        costCoveragePct,
        knownCogs,
        knownGrossProfit,
        abcRevenueClass: null,
        abcProfitClass: null,
        xyzClass,
        xyzReason,
        cvOosAdjusted,
        adi,
        cv2,
        zeroRate,
        demandPattern,
        demandSegment,
        validMonthsCount,
        activeMonthsCount,
        activeValidMonthsCount,
        inStockDaysInWindow:
          stockUnknown || confirmedMonthsCount === 0 ? null : Math.round(inStockDaysTotal),
        totalChecksCount: checkStats.total,
        multiItemChecksCount: checkStats.multi,
        multiItemChecksShare,
        totalChecksSharePct,
        isProtectedRole,
        suggestedStrategicRole: null,
        suggestedRoleReason: null,
        reliabilityStatus,
        metricsBreakdown: {
          stockStatus: stockUnknown ? 'unknown' : gapMonthsCount > 0 ? 'partial_gap' : 'confirmed',
          confirmedMonthsCount,
          gapMonthsCount,
          months: resolvedMonths.map((m, i) => ({
            ym: m.key,
            netQty: round(agg.monthlyNetQty[i]!, 3),
            inStockRatio: monthInStockRatios[i],
          })),
        },
        stockHealth: healthResult.stockHealth,
        healthReasonCode: healthResult.reasonCode,
        healthReasonDetails: enrichedReasonDetails,
        isNewArrivalProtected: healthResult.isNewArrivalProtected,
        currentPhysicalQty: aggregatedBalance.physicalQty,
        currentReservedQty: aggregatedBalance.reservedQty,
        currentAvailableQty: aggregatedBalance.availableQty,
        stockSyncStatus: effectiveSyncStatus,
        inStockDays: dailyRecon.inStockDays,
        oosDays: dailyRecon.oosDays,
        unknownStockDays: dailyRecon.unknownStockDays,
        inStockRatio: coverage.inStockRatio,
        avgDailySalesOos: coverage.adsOos,
        avgConfirmedStock: coverage.avgConfirmedStock,
        daysOfStockLeft: coverage.daysOfStockLeft,
        monthsOfStockCoverage: coverage.monthsOfStockCoverage,
        turnoverDays: coverage.turnoverDays,
        lastSaleDate,
        lastMovementDate,
        lastInflowDate,
        daysWithoutSales,
        daysWithoutMovements,
        daysSinceLastInflow,
        sold180dQty: round(sold180dQty, 3),
        stockValuePurchase,
        stockValuePurchaseSource,
        stockValueRetail,
        knownCostQty: round(dm?.factualCoveredQty ?? 0, 3),
        qtyCostCoveragePct: dualMargin.factualQtyCoveragePct,
        factualMarginPct: dualMargin.factualMarginPct,
        factualMarkupPct: dualMargin.factualMarkupPct,
        factualMarginReliability: dualMargin.factualReliability,
        estimatedCoveredRevenue: dualMargin.estimatedCoveredRevenue,
        estimatedCoveredQty: dualMargin.estimatedCoveredQty,
        estimatedCogsByPurchase: dualMargin.estimatedCogsNet,
        estimatedReturnsCogs: dualMargin.estimatedReturnsCogs,
        estimatedGrossProfitByPurchase: dualMargin.estimatedGrossProfit,
        estimatedCostCoveragePct: dualMargin.estimatedCostCoveragePct,
        estimatedQtyCostCoveragePct: dualMargin.estimatedQtyCoveragePct,
        estimatedMarginPct: dualMargin.estimatedMarginPct,
        estimatedMarkupPct: dualMargin.estimatedMarkupPct,
        estimatedMarginTag: dualMargin.estimatedTag,
        estimatedMarginReliability: dualMargin.estimatedReliability,
        gmroiFactual: dualMargin.gmroiFactual,
        gmroiEstimated: dualMargin.gmroiEstimated,
      });
    }

    // Step 2: ABC by Net Revenue (assortment-eligible positive netRevenue only).
    const eligibleRevDrafts = drafts
      .filter((d) => !d.agg.isExcluded && d.agg.netRevenue > 0)
      .sort((a, b) => b.agg.netRevenue - a.agg.netRevenue || a.agg.productId.localeCompare(b.agg.productId));

    const totalEligiblePositiveRev = eligibleRevDrafts.reduce((s, d) => s + d.agg.netRevenue, 0);
    let cumRevPct = 0;
    for (const d of eligibleRevDrafts) {
      const sharePct =
        totalEligiblePositiveRev > 0 ? (d.agg.netRevenue / totalEligiblePositiveRev) * 100 : 0;
      const cumPrev = cumRevPct;
      cumRevPct += sharePct;
      d.revenueSharePct = round(sharePct, 4);
      d.cumulativeRevenueSharePct = Math.min(100, round(cumRevPct, 4));
      d.abcRevenueClass = classifyAbcByShare(cumPrev, settings.abcA, settings.abcB);
    }

    // Step 3: ABC by Gross Profit (ONLY eligible products with cost_coverage >= minProfitCostCoveragePct & profit > 0).
    const eligibleProfitDrafts = drafts
      .filter(
        (d) =>
          !d.agg.isExcluded &&
          d.costCoveragePct >= settings.minProfitCostCoveragePct &&
          d.knownGrossProfit !== null &&
          d.knownGrossProfit > 0,
      )
      .sort(
        (a, b) =>
          (b.knownGrossProfit ?? 0) - (a.knownGrossProfit ?? 0) ||
          a.agg.productId.localeCompare(b.agg.productId),
      );
    const totalEligiblePositiveProfit = eligibleProfitDrafts.reduce(
      (s, d) => s + (d.knownGrossProfit ?? 0),
      0,
    );
    let cumProfitPct = 0;
    for (const d of eligibleProfitDrafts) {
      const profit = d.knownGrossProfit ?? 0;
      const sharePct =
        totalEligiblePositiveProfit > 0 ? (profit / totalEligiblePositiveProfit) * 100 : 0;
      const cumPrev = cumProfitPct;
      cumProfitPct += sharePct;
      d.abcProfitClass = classifyAbcByShare(cumPrev, settings.abcA, settings.abcB);
    }

    // Step 4: Heuristic suggested_strategic_role (advisory ONLY — principle "Эксперт + алгоритм").
    for (const d of drafts) {
      if (d.agg.isExcluded) continue;
      if (d.agg.categoryId && pcpCategoryIds.has(d.agg.categoryId) && d.agg.netRevenue >= 40000) {
        d.suggestedStrategicRole = 'strategic';
        d.suggestedRoleReason = 'Категория PCP/Jaeger с выручкой >= 40 000 ₽ за окно';
      } else if (
        d.abcRevenueClass === 'A' &&
        (d.demandPattern === 'smooth' || d.demandPattern === 'erratic')
      ) {
        d.suggestedStrategicRole = 'core';
        d.suggestedRoleReason = 'Класс ABC A с регулярным спросом (smooth/erratic)';
      } else if (
        d.abcRevenueClass === 'C' &&
        d.multiItemChecksShare >= 0.5 &&
        d.multiItemChecksCount >= 3
      ) {
        d.suggestedStrategicRole = 'complementary';
        d.suggestedRoleReason = 'Класс C, >= 50% продаж в мульти-чеках (>= 3 чеков)';
      } else if (d.abcRevenueClass === 'C' && d.totalChecksCount >= 2) {
        d.suggestedStrategicRole = 'long_tail';
        d.suggestedRoleReason = 'Класс C с повторными покупками (>= 2 чеков за окно)';
      }
    }

    // Clear previous draft rows for this run id if retried.
    await client.query(`DELETE FROM analytics_assortment_snapshots WHERE calc_run_id = $1`, [
      params.calcRunId,
    ]);

    // Batch insert snapshots (chunks of 150 rows x 90 columns = 13,500 params).
    const chunkSize = 150;
    for (let offset = 0; offset < drafts.length; offset += chunkSize) {
      const chunk = drafts.slice(offset, offset + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      let idx = 1;
      for (const d of chunk) {
        placeholders.push(
          `($${idx++}, $${idx++}::date, $${idx++}::date, $${idx++}::date, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}::jsonb, $${idx++}, $${idx++}, $${idx++}::jsonb, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}::date, $${idx++}::date, $${idx++}::date, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++})`,
        );
        values.push(
          params.calcRunId,
          windowEnd,
          windowStart,
          windowEnd,
          d.agg.warehouseId,
          d.agg.productId,
          d.agg.isActive,
          d.agg.isExcluded,
          round(d.agg.grossRevenue, 2).toFixed(2),
          round(d.agg.returnsAmount, 2).toFixed(2),
          round(d.agg.netRevenue, 2).toFixed(2),
          d.revenueSharePct.toFixed(4),
          d.cumulativeRevenueSharePct.toFixed(4),
          round(d.agg.qtySold, 3).toFixed(3),
          round(d.agg.qtyReturned, 3).toFixed(3),
          round(d.agg.netQty, 3).toFixed(3),
          round(d.agg.knownCostRevenue, 2).toFixed(2),
          d.knownCogs !== null ? d.knownCogs.toFixed(2) : null,
          d.knownGrossProfit !== null ? d.knownGrossProfit.toFixed(2) : null,
          d.costCoveragePct.toFixed(2),
          d.abcRevenueClass,
          d.abcProfitClass,
          d.xyzClass,
          d.xyzReason,
          d.cvOosAdjusted !== null ? d.cvOosAdjusted.toFixed(4) : null,
          d.adi !== null ? d.adi.toFixed(4) : null,
          d.cv2 !== null ? d.cv2.toFixed(4) : null,
          d.zeroRate.toFixed(4),
          d.demandPattern,
          d.demandSegment,
          d.validMonthsCount,
          d.activeMonthsCount,
          d.activeValidMonthsCount,
          d.inStockDaysInWindow,
          totalDaysInWindow,
          d.totalChecksCount,
          d.multiItemChecksCount,
          d.multiItemChecksShare.toFixed(4),
          d.totalChecksSharePct.toFixed(4),
          d.agg.strategicRole,
          d.isProtectedRole,
          d.suggestedStrategicRole,
          d.suggestedRoleReason,
          d.reliabilityStatus,
          JSON.stringify(d.metricsBreakdown),
          // 27 Stage 2B.4.3 columns
          d.stockHealth,
          d.healthReasonCode,
          JSON.stringify(d.healthReasonDetails),
          d.isNewArrivalProtected,
          d.currentPhysicalQty !== null ? d.currentPhysicalQty.toFixed(3) : null,
          d.currentReservedQty !== null ? d.currentReservedQty.toFixed(3) : null,
          d.currentAvailableQty !== null ? d.currentAvailableQty.toFixed(3) : null,
          d.stockSyncStatus,
          d.inStockDays,
          d.oosDays,
          d.unknownStockDays,
          d.inStockRatio !== null ? d.inStockRatio.toFixed(4) : null,
          d.avgDailySalesOos !== null ? d.avgDailySalesOos.toFixed(4) : null,
          d.avgConfirmedStock !== null ? d.avgConfirmedStock.toFixed(3) : null,
          d.daysOfStockLeft !== null ? d.daysOfStockLeft.toFixed(2) : null,
          d.monthsOfStockCoverage !== null ? d.monthsOfStockCoverage.toFixed(2) : null,
          d.turnoverDays !== null ? d.turnoverDays.toFixed(2) : null,
          d.lastSaleDate,
          d.lastMovementDate,
          d.lastInflowDate,
          d.daysWithoutSales,
          d.daysWithoutMovements,
          d.daysSinceLastInflow,
          d.sold180dQty.toFixed(3),
          d.stockValuePurchase !== null ? d.stockValuePurchase.toFixed(2) : null,
          d.stockValuePurchaseSource,
          d.stockValueRetail !== null ? d.stockValueRetail.toFixed(2) : null,
          // 18 Stage 2B.4.4 columns
          d.knownCostQty.toFixed(3),
          d.qtyCostCoveragePct.toFixed(2),
          d.factualMarginPct !== null ? d.factualMarginPct.toFixed(2) : null,
          d.factualMarkupPct !== null ? d.factualMarkupPct.toFixed(2) : null,
          d.factualMarginReliability,
          d.estimatedCoveredRevenue.toFixed(2),
          d.estimatedCoveredQty.toFixed(3),
          d.estimatedCogsByPurchase !== null ? d.estimatedCogsByPurchase.toFixed(2) : null,
          d.estimatedReturnsCogs !== null ? d.estimatedReturnsCogs.toFixed(2) : null,
          d.estimatedGrossProfitByPurchase !== null ? d.estimatedGrossProfitByPurchase.toFixed(2) : null,
          d.estimatedCostCoveragePct.toFixed(2),
          d.estimatedQtyCostCoveragePct.toFixed(2),
          d.estimatedMarginPct !== null ? d.estimatedMarginPct.toFixed(2) : null,
          d.estimatedMarkupPct !== null ? d.estimatedMarkupPct.toFixed(2) : null,
          d.estimatedMarginTag,
          d.estimatedMarginReliability,
          d.gmroiFactual !== null ? d.gmroiFactual.toFixed(2) : null,
          d.gmroiEstimated !== null ? d.gmroiEstimated.toFixed(2) : null,
        );
      }

      await client.query(
        `
          INSERT INTO analytics_assortment_snapshots (
            calc_run_id, snapshot_date, window_start, window_end, warehouse_id, product_id,
            is_active_at_snapshot, is_excluded_from_assortment_analytics,
            gross_revenue, returns_amount, net_revenue, revenue_share_pct, cumulative_revenue_share_pct,
            qty_sold, qty_returned, net_qty,
            known_cost_revenue, known_cogs, known_gross_profit, cost_coverage_pct,
            abc_revenue_class, abc_profit_class, xyz_class, xyz_reason, cv_oos_adjusted,
            adi, cv2, zero_rate, demand_pattern, demand_segment,
            valid_months_count, active_months_count, active_valid_months_count,
            in_stock_days_in_window, total_days_in_window,
            total_checks_count, multi_item_checks_count, multi_item_checks_share, total_checks_share_pct,
            strategic_role, is_protected_role, suggested_strategic_role, suggested_role_reason,
            reliability_status, metrics_breakdown,
            stock_health, health_reason_code, health_reason_details, is_new_arrival_protected,
            current_physical_qty, current_reserved_qty, current_available_qty, stock_sync_status,
            in_stock_days, oos_days, unknown_stock_days, in_stock_ratio,
            avg_daily_sales_oos, avg_confirmed_stock,
            days_of_stock_left, months_of_stock_coverage, turnover_days,
            last_sale_date, last_movement_date, last_inflow_date,
            days_without_sales, days_without_movements, days_since_last_inflow,
            sold_180d_qty, stock_value_purchase, stock_value_purchase_source, stock_value_retail,
            known_cost_qty, qty_cost_coverage_pct, factual_margin_pct, factual_markup_pct, factual_margin_reliability,
            estimated_covered_revenue, estimated_covered_qty, estimated_cogs_by_purchase, estimated_returns_cogs,
            estimated_gross_profit_by_purchase, estimated_cost_coverage_pct, estimated_qty_cost_coverage_pct,
            estimated_margin_pct, estimated_markup_pct, estimated_margin_tag, estimated_margin_reliability,
            gmroi_factual, gmroi_estimated
          )
          VALUES ${placeholders.join(',\n')}
        `,
        values,
      );
    }

    const totalProducts = drafts.length;
    const excludedProducts = drafts.filter((d) => d.agg.isExcluded).length;
    const eligibleProducts = totalProducts - excludedProducts;
    const missingCostRowsCount = drafts.filter(
      (d) => d.agg.grossRevenue > 0 && d.costCoveragePct < settings.minProfitCostCoveragePct,
    ).length;
    const grossSum = drafts.reduce((s, d) => s + d.agg.grossRevenue, 0);
    const knownCostRevSum = drafts.reduce((s, d) => s + d.agg.knownCostRevenue, 0);
    const completenessPct =
      grossSum > 0 ? Math.min(100, round((knownCostRevSum / grossSum) * 100, 2)) : 0;

    // Atomic publish under family-specific advisory lock.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('analytics_publish:abc_xyz', 0))`,
    );
    const currentPubRes = await client.query<{ id: string; request_seq: string }>(
      `
        SELECT id, request_seq::text
        FROM analytics_calc_runs
        WHERE metric_family = 'abc_xyz' AND is_published = true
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

    const reliabilityStatus: AnalyticsReliabilityStatus =
      totalProducts === 0
        ? 'insufficient_data'
        : openDiscrepanciesCount > 0 || missingCostRowsCount > 0
          ? 'partial_history'
          : 'reliable';

    const limitationsNote = !shouldPublish
      ? `superseded_before_publish: superseded by ${currentPub!.id}`
      : 'Режим partial_history: XYZ рассчитывается только по месяцам с подтверждённым остатком (InStockRatio >= 50%), позиции без себестоимости не получают abc_profit_class, услуги исключены из ассортиментного слоя (Вариант А).';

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
          reliability_status = $10,
          missing_cost_rows_count = $11,
          open_discrepancies_count = $12,
          rows_product_metrics = $13,
          rows_sales_metrics = 0,
          limitations_note = $14,
          status = 'completed',
          is_published = $15,
          published_at = CASE WHEN $15 THEN now() ELSE NULL END,
          error_message = NULL,
          finished_at = now()
        WHERE id = $1
        RETURNING *
      `,
      [
        params.calcRunId,
        settings.formulaVersion,
        tz,
        windowStart,
        windowEnd,
        JSON.stringify({
          dailySalesRunId: dailyRunId,
          windowMonths: monthsCount,
          abcA: settings.abcA,
          abcB: settings.abcB,
          minProfitCostCoveragePct: settings.minProfitCostCoveragePct,
          xyzXY: settings.xyzXY,
          xyzYZ: settings.xyzYZ,
          xyzMinValidMonths: settings.xyzMinValidMonths,
          xyzMinActiveMonths: settings.xyzMinActiveMonths,
          xyzMinMonthInStockRatio: settings.xyzMinMonthInStockRatio,
          excludedAssortmentCategoryIds: settings.excludedAssortmentCategoryIds,
          excludedAssortmentTagIds: settings.excludedAssortmentTagIds,
          excludedAssortmentProductIds: settings.excludedAssortmentProductIds,
          totalProducts,
          eligibleProducts,
          excludedProducts,
          totalCleanChecksWindow,
          baselineDate,
          asOfDate,
          stockHealthFormulaVersion: stockHealthConfig.formulaVersion,
          stockHealthProfile: stockHealthConfig.thresholds.profile,
          newArrivalProtectedCount: drafts.filter((d) => d.agg.isActive && d.isNewArrivalProtected)
            .length,
          marginFormulaVersion: marginConfig.formulaVersion,
          marginThresholds: marginConfig.thresholds,
          overlapValidation,
        }),
        JSON.stringify(exclusionsApplied),
        totalDaysInWindow,
        completenessPct.toFixed(2),
        reliabilityStatus,
        missingCostRowsCount,
        openDiscrepanciesCount,
        totalProducts,
        limitationsNote,
        shouldPublish,
      ],
    );

    await client.query('COMMIT');

    return {
      run: mapCalcRunRow(finalizedRes.rows[0] as Record<string, unknown>),
      published: shouldPublish,
      superseded: !shouldPublish,
      windowStart,
      windowEnd,
      totalProducts,
      eligibleProducts,
      excludedProducts,
      openDiscrepanciesCount,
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

export async function rebuildBasketPairsForRun(params: {
  calcRunId: string;
  windowStart?: string | null;
  windowEnd?: string | null;
}): Promise<RebuildBasketResult> {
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

    const settings = await loadAnalyticsBasketSettings(client);
    const tz = settings.storeTimezone;

    // Resolve clean sales history bounds when window not explicitly provided.
    const boundsRes = await client.query<{ min_date: string | null; max_date: string | null }>(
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
    const minHistDate = boundsRes.rows[0]?.min_date ?? '2019-01-01';
    const maxHistDate = boundsRes.rows[0]?.max_date ?? new Date().toISOString().slice(0, 10);

    let windowStart = params.windowStart ?? minHistDate;
    const windowEnd = params.windowEnd ?? maxHistDate;
    if (!params.windowStart && settings.windowMonths) {
      const endDt = new Date(`${windowEnd}T00:00:00Z`);
      endDt.setUTCMonth(endDt.getUTCMonth() - settings.windowMonths);
      windowStart = endDt.toISOString().slice(0, 10);
    }
    const historyDaysAvailable = diffDaysInclusive(windowStart, windowEnd);

    // Fetch active exclusions snapshot (sale & sale_item).
    const exclRes = await client.query<{
      id: string;
      exclusion_level: string;
      entity_type: string;
      document_item_id: string | null;
      document_id: string | null;
      external_id: string | null;
      exclusion_scope: string;
      reason: string;
    }>(
      `
        SELECT id, exclusion_level, entity_type, document_item_id, document_id, external_id, exclusion_scope, reason
        FROM analytics_excluded_documents
        WHERE is_active = true
        ORDER BY created_at ASC, id ASC
      `,
    );
    const exclusionsApplied = exclRes.rows.map((r) => ({
      id: r.id,
      exclusionLevel: r.exclusion_level,
      entityType: r.entity_type,
      documentItemId: r.document_item_id,
      documentId: r.document_id,
      externalId: r.external_id,
      exclusionScope: r.exclusion_scope,
      reason: r.reason,
    }));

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

    // Clear previous draft rows for this run id.
    await client.query(`DELETE FROM analytics_basket_pairs WHERE calc_run_id = $1`, [
      params.calcRunId,
    ]);

    // Total clean checks & multi-SKU checks (Variant A: excl. #7274 & excluded_assortment_*).
    const totalsRes = await client.query<{
      total_clean_checks: number;
      total_multi_checks: number;
    }>(
      `
        WITH clean_lines AS (
          SELECT
            s.id AS sale_id,
            si.product_id
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          JOIN products p ON p.id = si.product_id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
            AND (s.sold_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
            AND NOT (s.id = ANY($4::uuid[]))
            AND NOT (si.id = ANY($5::uuid[]))
            AND NOT (p.id = ANY($6::uuid[]))
            AND NOT (p.category_id IS NOT NULL AND p.category_id = ANY($7::uuid[]))
            AND NOT EXISTS (
              SELECT 1 FROM product_tag_links ptl
              WHERE ptl.product_id = p.id AND ptl.tag_id = ANY($8::uuid[])
            )
        ),
        by_check AS (
          SELECT sale_id, COUNT(DISTINCT product_id)::int AS sku_cnt
          FROM clean_lines
          GROUP BY sale_id
        )
        SELECT
          COUNT(*)::int AS total_clean_checks,
          COUNT(*) FILTER (WHERE sku_cnt >= 2)::int AS total_multi_checks
        FROM by_check
      `,
      [
        tz,
        windowStart,
        windowEnd,
        exclSaleDocIds,
        exclSaleItemIds,
        settings.excludedAssortmentProductIds,
        settings.excludedAssortmentCategoryIds,
        settings.excludedAssortmentTagIds,
      ],
    );

    const totalCleanChecks = Number(totalsRes.rows[0]?.total_clean_checks ?? 0);
    const totalMultiItemChecks = Number(totalsRes.rows[0]?.total_multi_checks ?? 0);

    // Insert directed (anchor, companion) pairs in one fast SQL query.
    const insertRes = await client.query<{ cnt: number }>(
      `
        WITH clean_check_products AS (
          SELECT
            s.id AS sale_id,
            si.product_id,
            SUM(si.line_total) AS line_revenue
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          JOIN products p ON p.id = si.product_id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
            AND (s.sold_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
            AND NOT (s.id = ANY($4::uuid[]))
            AND NOT (si.id = ANY($5::uuid[]))
            AND NOT (p.id = ANY($6::uuid[]))
            AND NOT (p.category_id IS NOT NULL AND p.category_id = ANY($7::uuid[]))
            AND NOT EXISTS (
              SELECT 1 FROM product_tag_links ptl
              WHERE ptl.product_id = p.id AND ptl.tag_id = ANY($8::uuid[])
            )
          GROUP BY s.id, si.product_id
        ),
        product_checks AS (
          SELECT product_id, COUNT(*)::int AS checks_cnt
          FROM clean_check_products
          GROUP BY product_id
        ),
        directed_pairs AS (
          SELECT
            a.product_id AS anchor_product_id,
            b.product_id AS companion_product_id,
            COUNT(*)::int AS co_cnt,
            SUM(b.line_revenue)::numeric(14, 2) AS companion_rev_total
          FROM clean_check_products a
          JOIN clean_check_products b
            ON a.sale_id = b.sale_id
           AND a.product_id <> b.product_id
          GROUP BY a.product_id, b.product_id
          HAVING COUNT(*) >= $9
        ),
        pre_cutover_test_deltas AS (
          SELECT
            warehouse_id,
            product_id,
            COALESCE(SUM(qty_delta), 0) AS test_net_delta
          FROM stock_movements
          WHERE is_pre_cutover_test = true
          GROUP BY 1, 2
        ),
        stock_now AS (
          SELECT
            ib.product_id,
            CASE
              WHEN bool_and(ib.external_sync_status = 'ok')
                THEN SUM(ib.physical_qty - COALESCE(ptd.test_net_delta, 0))
              ELSE NULL
            END AS qty_now,
            CASE
              WHEN bool_and(ib.external_sync_status = 'ok')
                THEN (SUM(ib.physical_qty - COALESCE(ptd.test_net_delta, 0)) > 0)
              ELSE NULL
            END AS in_stock_now
          FROM inventory_balances ib
          JOIN warehouses w
            ON w.id = ib.warehouse_id
           AND w.is_active = true
           AND w.is_pre_cutover_test = false
          LEFT JOIN pre_cutover_test_deltas ptd
            ON ptd.warehouse_id = ib.warehouse_id
           AND ptd.product_id = ib.product_id
          GROUP BY ib.product_id
        ),
        inserted AS (
          INSERT INTO analytics_basket_pairs (
            calc_run_id,
            window_start,
            window_end,
            anchor_product_id,
            companion_product_id,
            co_purchase_checks_count,
            anchor_checks_count,
            companion_checks_count,
            total_basket_checks_count,
            support,
            confidence,
            reverse_confidence,
            lift,
            companion_revenue_total,
            avg_companion_revenue_per_anchor,
            anchor_in_stock_now,
            companion_in_stock_now,
            companion_current_qty,
            relation_nature,
            low_support_flag
          )
          SELECT
            $10::uuid,
            $2::date,
            $3::date,
            dp.anchor_product_id,
            dp.companion_product_id,
            dp.co_cnt,
            pa.checks_cnt,
            pb.checks_cnt,
            $11::int,
            CASE WHEN $11::int > 0 THEN ROUND(dp.co_cnt::numeric / $11::numeric, 6) ELSE 0 END,
            ROUND(dp.co_cnt::numeric / NULLIF(pa.checks_cnt, 0)::numeric, 6),
            ROUND(dp.co_cnt::numeric / NULLIF(pb.checks_cnt, 0)::numeric, 6),
            CASE
              WHEN $11::int > 0 AND pa.checks_cnt > 0 AND pb.checks_cnt > 0
                THEN LEAST(99999999.9999, ROUND((dp.co_cnt::numeric * $11::numeric) / (pa.checks_cnt::numeric * pb.checks_cnt::numeric), 4))
              ELSE 0
            END,
            dp.companion_rev_total,
            ROUND(dp.companion_rev_total / NULLIF(dp.co_cnt, 0)::numeric, 2),
            sa.in_stock_now,
            sb.in_stock_now,
            sb.qty_now,
            'stat_bought_together',
            (dp.co_cnt < $12::int)
          FROM directed_pairs dp
          JOIN product_checks pa ON pa.product_id = dp.anchor_product_id
          JOIN product_checks pb ON pb.product_id = dp.companion_product_id
          LEFT JOIN stock_now sa ON sa.product_id = dp.anchor_product_id
          LEFT JOIN stock_now sb ON sb.product_id = dp.companion_product_id
          RETURNING 1
        )
        SELECT COUNT(*)::int AS cnt FROM inserted
      `,
      [
        tz,
        windowStart,
        windowEnd,
        exclSaleDocIds,
        exclSaleItemIds,
        settings.excludedAssortmentProductIds,
        settings.excludedAssortmentCategoryIds,
        settings.excludedAssortmentTagIds,
        settings.minCoChecks,
        params.calcRunId,
        totalCleanChecks,
        settings.lowSupportThreshold,
      ],
    );
    const directedPairsCount = Number(insertRes.rows[0]?.cnt ?? 0);

    // Atomic publish under family-specific advisory lock.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('analytics_publish:product_relations', 0))`,
    );
    const currentPubRes = await client.query<{ id: string; request_seq: string }>(
      `
        SELECT id, request_seq::text
        FROM analytics_calc_runs
        WHERE metric_family = 'product_relations' AND is_published = true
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

    const openDiscRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM inventory_discrepancies WHERE status = 'open' AND is_pre_cutover_test = false`,
    );
    const openDiscrepanciesCount = Number(openDiscRes.rows[0]?.cnt ?? 0);

    const reliabilityStatus: AnalyticsReliabilityStatus =
      directedPairsCount === 0 ? 'insufficient_data' : 'partial_history';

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
          completeness_pct = 100.00,
          reliability_status = $9,
          missing_cost_rows_count = 0,
          open_discrepancies_count = $10,
          rows_product_metrics = $11,
          rows_sales_metrics = 0,
          limitations_note = $12,
          status = 'completed',
          is_published = $13,
          published_at = CASE WHEN $13 THEN now() ELSE NULL END,
          error_message = NULL,
          finished_at = now()
        WHERE id = $1
        RETURNING *
      `,
      [
        params.calcRunId,
        settings.formulaVersion,
        tz,
        windowStart,
        windowEnd,
        JSON.stringify({
          windowMonths: settings.windowMonths,
          minCoChecks: settings.minCoChecks,
          minLift: settings.minLift,
          lowSupportThreshold: settings.lowSupportThreshold,
          excludedAssortmentCategoryIds: settings.excludedAssortmentCategoryIds,
          excludedAssortmentTagIds: settings.excludedAssortmentTagIds,
          excludedAssortmentProductIds: settings.excludedAssortmentProductIds,
          totalCleanChecks,
          totalMultiItemChecks,
          directedPairsCount,
          relationNature: BASKET_RELATION_NATURE,
        }),
        JSON.stringify(exclusionsApplied),
        historyDaysAvailable,
        reliabilityStatus,
        openDiscrepanciesCount,
        directedPairsCount,
        !shouldPublish
          ? `superseded_before_publish: superseded by ${currentPub!.id}`
          : 'Только статистическая совместная покупка (stat_bought_together). НЕ является технической совместимостью. Позиции с неизвестным остатком имеют companion_in_stock_now = NULL.',
        shouldPublish,
      ],
    );

    await client.query('COMMIT');

    return {
      run: mapCalcRunRow(finalizedRes.rows[0] as Record<string, unknown>),
      published: shouldPublish,
      superseded: !shouldPublish,
      windowStart,
      windowEnd,
      directedPairsCount,
      totalCleanChecks,
      totalMultiItemChecks,
      exclusionsAppliedCount: exclusionsApplied.length,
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

export async function querySalesTotalsForRange(params: {
  dailyRunId: string;
  from: string;
  to: string;
  warehouseId?: string;
  channel?: string;
}): Promise<SalesTotalsDto> {
  const salesParams: unknown[] = [params.dailyRunId, params.from, params.to];
  const salesClauses: string[] = [
    `calc_run_id = $1`,
    `metric_date BETWEEN $2::date AND $3::date`,
  ];
  if (params.warehouseId) {
    salesParams.push(params.warehouseId);
    salesClauses.push(`warehouse_id = $${salesParams.length}`);
  }
  if (params.channel) {
    salesParams.push(params.channel);
    salesClauses.push(`channel = $${salesParams.length}`);
  }

  const salesRes = await pool.query<{
    checks_count: number;
    returns_count: number;
    gross_revenue: string;
    returns_amount: string;
    net_revenue: string;
    discounts: string;
    qty_sold: string;
    qty_returned: string;
    net_qty: string;
    known_cost_revenue: string;
    known_cogs: string | null;
    missing_cost_rows_count: number;
    excluded_documents_count: number;
  }>(
    `
      SELECT
        COALESCE(SUM(checks_count), 0)::int AS checks_count,
        COALESCE(SUM(returns_count), 0)::int AS returns_count,
        COALESCE(SUM(gross_revenue), 0)::numeric(14, 2)::text AS gross_revenue,
        COALESCE(SUM(returns_amount), 0)::numeric(14, 2)::text AS returns_amount,
        COALESCE(SUM(net_revenue), 0)::numeric(14, 2)::text AS net_revenue,
        COALESCE(SUM(discounts), 0)::numeric(14, 2)::text AS discounts,
        COALESCE(SUM(qty_sold), 0)::numeric(14, 3)::text AS qty_sold,
        COALESCE(SUM(qty_returned), 0)::numeric(14, 3)::text AS qty_returned,
        COALESCE(SUM(net_qty), 0)::numeric(14, 3)::text AS net_qty,
        COALESCE(SUM(known_cost_revenue), 0)::numeric(14, 2)::text AS known_cost_revenue,
        SUM(known_cogs)::numeric(14, 2)::text AS known_cogs,
        COALESCE(SUM(missing_cost_rows_count), 0)::int AS missing_cost_rows_count,
        COALESCE(SUM(excluded_documents_count), 0)::int AS excluded_documents_count
      FROM analytics_daily_sales_metrics
      WHERE ${salesClauses.join(' AND ')}
    `,
    salesParams,
  );

  // Variant A breakdown from daily product mart (when channel filter is absent or matches retail_pos).
  const prodParams: unknown[] = [params.dailyRunId, params.from, params.to];
  const prodClauses: string[] = [
    `calc_run_id = $1`,
    `metric_date BETWEEN $2::date AND $3::date`,
  ];
  if (params.warehouseId) {
    prodParams.push(params.warehouseId);
    prodClauses.push(`warehouse_id = $${prodParams.length}`);
  }
  const prodRes = await pool.query<{
    eligible_net_revenue: string;
    excluded_net_revenue: string;
    known_gross_profit: string | null;
  }>(
    `
      SELECT
        COALESCE(SUM(net_revenue) FILTER (WHERE is_excluded_from_assortment_analytics = false), 0)::numeric(14, 2)::text AS eligible_net_revenue,
        COALESCE(SUM(net_revenue) FILTER (WHERE is_excluded_from_assortment_analytics = true), 0)::numeric(14, 2)::text AS excluded_net_revenue,
        SUM(gross_profit)::numeric(14, 2)::text AS known_gross_profit
      FROM analytics_daily_product_metrics
      WHERE ${prodClauses.join(' AND ')}
    `,
    prodParams,
  );

  const row = salesRes.rows[0]!;
  const pRow = prodRes.rows[0]!;
  const checksCount = Number(row.checks_count ?? 0);
  const grossRev = Number(row.gross_revenue ?? 0);
  const knownCostRev = Number(row.known_cost_revenue ?? 0);
  const avgCheck = checksCount > 0 ? (grossRev / checksCount).toFixed(2) : null;
  const costCoveragePct =
    grossRev > 0 ? Math.min(100, round((knownCostRev / grossRev) * 100, 2)).toFixed(2) : '0.00';

  return {
    checksCount,
    returnsCount: Number(row.returns_count ?? 0),
    grossRevenue: row.gross_revenue,
    returnsAmount: row.returns_amount,
    netRevenue: row.net_revenue,
    discounts: row.discounts,
    qtySold: row.qty_sold,
    qtyReturned: row.qty_returned,
    netQty: row.net_qty,
    avgCheck,
    knownCostRevenue: row.known_cost_revenue,
    knownCogs: row.known_cogs,
    knownGrossProfit: pRow.known_gross_profit,
    costCoveragePct,
    missingCostRowsCount: Number(row.missing_cost_rows_count ?? 0),
    excludedDocumentsCount: Number(row.excluded_documents_count ?? 0),
    assortmentEligibleNetRevenue: pRow.eligible_net_revenue,
    excludedAssortmentNetRevenue: pRow.excluded_net_revenue,
  };
}

export async function querySalesTimeseries(params: {
  dailyRunId: string;
  query: AnalyticsSalesTimeseriesQuery;
  from: string;
  to: string;
}): Promise<SalesTimeseriesPointDto[]> {
  const bucketExpr =
    params.query.bucket === 'day'
      ? `metric_date`
      : params.query.bucket === 'week'
        ? `date_trunc('week', metric_date::timestamp)::date`
        : params.query.bucket === 'month'
          ? `date_trunc('month', metric_date::timestamp)::date`
          : `date_trunc('year', metric_date::timestamp)::date`;

  const sqlParams: unknown[] = [params.dailyRunId, params.from, params.to];
  const clauses: string[] = [
    `calc_run_id = $1`,
    `metric_date BETWEEN $2::date AND $3::date`,
  ];
  if (params.query.warehouseId) {
    sqlParams.push(params.query.warehouseId);
    clauses.push(`warehouse_id = $${sqlParams.length}`);
  }
  if (params.query.channel) {
    sqlParams.push(params.query.channel);
    clauses.push(`channel = $${sqlParams.length}`);
  }

  const res = await pool.query<{
    bucket_start: string;
    checks_count: number;
    returns_count: number;
    gross_revenue: string;
    returns_amount: string;
    net_revenue: string;
    discounts: string;
    qty_sold: string;
    qty_returned: string;
    net_qty: string;
    known_cost_revenue: string;
    known_cogs: string | null;
    missing_cost_rows_count: number;
  }>(
    `
      SELECT
        (${bucketExpr})::text AS bucket_start,
        COALESCE(SUM(checks_count), 0)::int AS checks_count,
        COALESCE(SUM(returns_count), 0)::int AS returns_count,
        COALESCE(SUM(gross_revenue), 0)::numeric(14, 2)::text AS gross_revenue,
        COALESCE(SUM(returns_amount), 0)::numeric(14, 2)::text AS returns_amount,
        COALESCE(SUM(net_revenue), 0)::numeric(14, 2)::text AS net_revenue,
        COALESCE(SUM(discounts), 0)::numeric(14, 2)::text AS discounts,
        COALESCE(SUM(qty_sold), 0)::numeric(14, 3)::text AS qty_sold,
        COALESCE(SUM(qty_returned), 0)::numeric(14, 3)::text AS qty_returned,
        COALESCE(SUM(net_qty), 0)::numeric(14, 3)::text AS net_qty,
        COALESCE(SUM(known_cost_revenue), 0)::numeric(14, 2)::text AS known_cost_revenue,
        SUM(known_cogs)::numeric(14, 2)::text AS known_cogs,
        COALESCE(SUM(missing_cost_rows_count), 0)::int AS missing_cost_rows_count
      FROM analytics_daily_sales_metrics
      WHERE ${clauses.join(' AND ')}
      GROUP BY ${bucketExpr}
      ORDER BY ${bucketExpr} ASC
    `,
    sqlParams,
  );

  return res.rows.map((r) => {
    const checks = Number(r.checks_count ?? 0);
    const gross = Number(r.gross_revenue ?? 0);
    const knownCostRev = Number(r.known_cost_revenue ?? 0);
    return {
      bucketStart: r.bucket_start,
      checksCount: checks,
      returnsCount: Number(r.returns_count ?? 0),
      grossRevenue: r.gross_revenue,
      returnsAmount: r.returns_amount,
      netRevenue: r.net_revenue,
      discounts: r.discounts,
      qtySold: r.qty_sold,
      qtyReturned: r.qty_returned,
      netQty: r.net_qty,
      avgCheck: checks > 0 ? (gross / checks).toFixed(2) : null,
      knownCostRevenue: r.known_cost_revenue,
      knownCogs: r.known_cogs,
      costCoveragePct:
        gross > 0 ? Math.min(100, round((knownCostRev / gross) * 100, 2)).toFixed(2) : '0.00',
      missingCostRowsCount: Number(r.missing_cost_rows_count ?? 0),
    };
  });
}

export function getPreviousPeriodRange(from: string, to: string): { from: string; to: string } {
  const days = diffDaysInclusive(from, to);
  const prevTo = addDaysUtc(from, -1);
  const prevFrom = addDaysUtc(prevTo, -(days - 1));
  return { from: prevFrom, to: prevTo };
}

export async function queryAssortmentOverviewAndList(params: {
  calcRunId: string;
  query: AnalyticsAssortmentQuery;
}): Promise<{
  summary: AssortmentSummaryDto;
  items: AssortmentSnapshotItemDto[];
  total: number;
}> {
  const summaryRes = await pool.query<{
    total_products: number;
    eligible_products: number;
    excluded_products: number;
    eligible_net_rev: string;
    excluded_net_rev: string;
    abc_a: number;
    abc_b: number;
    abc_c: number;
    abc_null: number;
    abcp_a: number;
    abcp_b: number;
    abcp_c: number;
    abcp_null: number;
    xyz_x: number;
    xyz_y: number;
    xyz_z: number;
    xyz_null: number;
    pat_smooth: number;
    pat_erratic: number;
    pat_intermittent: number;
    pat_lumpy: number;
    pat_ultra_rare: number;
    pat_no_sales: number;
    seg_s0: number;
    seg_s1: number;
    seg_s2: number;
    seg_s3: number;
    seg_s4: number;
    role_core: number;
    role_strategic: number;
    role_long_tail: number;
    role_complementary: number;
    role_seasonal: number;
    role_experimental: number;
    role_standard: number;
    abc_c_net_rev: string;
    abc_c_multi_cnt: number;
  }>(
    `
      SELECT
        COUNT(*)::int AS total_products,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false)::int AS eligible_products,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = true)::int AS excluded_products,
        COALESCE(SUM(net_revenue) FILTER (WHERE is_excluded_from_assortment_analytics = false), 0)::numeric(14,2)::text AS eligible_net_rev,
        COALESCE(SUM(net_revenue) FILTER (WHERE is_excluded_from_assortment_analytics = true), 0)::numeric(14,2)::text AS excluded_net_rev,
        COUNT(*) FILTER (WHERE abc_revenue_class = 'A')::int AS abc_a,
        COUNT(*) FILTER (WHERE abc_revenue_class = 'B')::int AS abc_b,
        COUNT(*) FILTER (WHERE abc_revenue_class = 'C')::int AS abc_c,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND abc_revenue_class IS NULL)::int AS abc_null,
        COUNT(*) FILTER (WHERE abc_profit_class = 'A')::int AS abcp_a,
        COUNT(*) FILTER (WHERE abc_profit_class = 'B')::int AS abcp_b,
        COUNT(*) FILTER (WHERE abc_profit_class = 'C')::int AS abcp_c,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND abc_profit_class IS NULL)::int AS abcp_null,
        COUNT(*) FILTER (WHERE xyz_class = 'X')::int AS xyz_x,
        COUNT(*) FILTER (WHERE xyz_class = 'Y')::int AS xyz_y,
        COUNT(*) FILTER (WHERE xyz_class = 'Z')::int AS xyz_z,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND xyz_class IS NULL)::int AS xyz_null,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_pattern = 'smooth')::int AS pat_smooth,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_pattern = 'erratic')::int AS pat_erratic,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_pattern = 'intermittent')::int AS pat_intermittent,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_pattern = 'lumpy')::int AS pat_lumpy,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_pattern = 'ultra_rare')::int AS pat_ultra_rare,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_pattern = 'no_sales')::int AS pat_no_sales,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_segment = 'S0')::int AS seg_s0,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_segment = 'S1')::int AS seg_s1,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_segment = 'S2')::int AS seg_s2,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_segment = 'S3')::int AS seg_s3,
        COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = false AND demand_segment = 'S4')::int AS seg_s4,
        COUNT(*) FILTER (WHERE strategic_role = 'core')::int AS role_core,
        COUNT(*) FILTER (WHERE strategic_role = 'strategic')::int AS role_strategic,
        COUNT(*) FILTER (WHERE strategic_role = 'long_tail')::int AS role_long_tail,
        COUNT(*) FILTER (WHERE strategic_role = 'complementary')::int AS role_complementary,
        COUNT(*) FILTER (WHERE strategic_role = 'seasonal')::int AS role_seasonal,
        COUNT(*) FILTER (WHERE strategic_role = 'experimental')::int AS role_experimental,
        COUNT(*) FILTER (WHERE strategic_role = 'standard')::int AS role_standard,
        COALESCE(SUM(net_revenue) FILTER (WHERE abc_revenue_class = 'C'), 0)::numeric(14,2)::text AS abc_c_net_rev,
        COUNT(*) FILTER (WHERE abc_revenue_class = 'C' AND multi_item_checks_count > 0)::int AS abc_c_multi_cnt
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
    `,
    [params.calcRunId],
  );
  const s = summaryRes.rows[0]!;

  const xyzReasonsRes = await pool.query<{ xyz_reason: string; cnt: number }>(
    `
      SELECT xyz_reason, COUNT(*)::int AS cnt
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
      GROUP BY xyz_reason
    `,
    [params.calcRunId],
  );
  const xyzReasonCounts: Record<string, number> = {};
  for (const r of xyzReasonsRes.rows) xyzReasonCounts[r.xyz_reason] = Number(r.cnt);

  const matrixRes = await pool.query<{
    abc: string | null;
    xyz: string | null;
    cnt: number;
    net_rev: string;
  }>(
    `
      SELECT
        abc_revenue_class AS abc,
        xyz_class AS xyz,
        COUNT(*)::int AS cnt,
        COALESCE(SUM(net_revenue), 0)::numeric(14, 2)::text AS net_rev
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
        AND is_excluded_from_assortment_analytics = false
      GROUP BY abc_revenue_class, xyz_class
      ORDER BY abc_revenue_class NULLS LAST, xyz_class NULLS LAST
    `,
    [params.calcRunId],
  );

  // Build filtered list query.
  const q = params.query;
  const sqlParams: unknown[] = [params.calcRunId];
  const clauses: string[] = [`s.calc_run_id = $1`];

  if (!q.includeExcluded) clauses.push(`s.is_excluded_from_assortment_analytics = false`);
  if (!q.includeArchived) clauses.push(`s.is_active_at_snapshot = true`);
  if (q.abc) {
    sqlParams.push(q.abc);
    clauses.push(`s.abc_revenue_class = $${sqlParams.length}`);
  }
  if (q.xyz === 'unclassified') {
    clauses.push(`s.xyz_class IS NULL`);
  } else if (q.xyz) {
    sqlParams.push(q.xyz);
    clauses.push(`s.xyz_class = $${sqlParams.length}`);
  }
  if (q.demandPattern) {
    sqlParams.push(q.demandPattern);
    clauses.push(`s.demand_pattern = $${sqlParams.length}`);
  }
  if (q.demandSegment) {
    sqlParams.push(q.demandSegment);
    clauses.push(`s.demand_segment = $${sqlParams.length}`);
  }
  if (q.strategicRole) {
    sqlParams.push(q.strategicRole);
    clauses.push(`s.strategic_role = $${sqlParams.length}`);
  }
  if (q.categoryId) {
    sqlParams.push(q.categoryId);
    clauses.push(`p.category_id = $${sqlParams.length}`);
  }
  if (q.search && q.search.length > 0) {
    sqlParams.push(`%${q.search.toLowerCase()}%`);
    clauses.push(
      `(lower(p.name) LIKE $${sqlParams.length} OR lower(COALESCE(p.sku, '')) LIKE $${sqlParams.length})`,
    );
  }

  const whereSql = `WHERE ${clauses.join(' AND ')}`;
  const countRes = await pool.query<{ cnt: number }>(
    `
      SELECT COUNT(*)::int AS cnt
      FROM analytics_assortment_snapshots s
      JOIN products p ON p.id = s.product_id
      ${whereSql}
    `,
    sqlParams,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const sortMap: Record<string, string> = {
    netRevenue: 's.net_revenue',
    netQty: 's.net_qty',
    revenueSharePct: 's.revenue_share_pct',
    knownGrossProfit: 's.known_gross_profit',
    cvOosAdjusted: 's.cv_oos_adjusted',
    adi: 's.adi',
    totalChecksCount: 's.total_checks_count',
    multiItemChecksShare: 's.multi_item_checks_share',
    productName: 'p.name',
  };
  const orderCol = sortMap[q.sortBy] ?? 's.net_revenue';
  const orderDir = q.sortDir === 'asc' ? 'ASC' : 'DESC';
  const offset = (q.page - 1) * q.pageSize;

  sqlParams.push(q.pageSize, offset);
  const rowsRes = await pool.query(
    `
      SELECT
        s.*,
        p.name AS product_name,
        p.sku AS product_sku,
        p.category_id,
        c.name AS category_name
      FROM analytics_assortment_snapshots s
      JOIN products p ON p.id = s.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      ${whereSql}
      ORDER BY ${orderCol} ${orderDir} NULLS LAST, p.name ASC
      LIMIT $${sqlParams.length - 1} OFFSET $${sqlParams.length}
    `,
    sqlParams,
  );

  const eligibleNetRevNum = Number(s.eligible_net_rev ?? 0);
  const abcCNetRevNum = Number(s.abc_c_net_rev ?? 0);

  const summary: AssortmentSummaryDto = {
    totalProductsInRun: Number(s.total_products),
    eligibleProductsCount: Number(s.eligible_products),
    excludedProductsCount: Number(s.excluded_products),
    eligibleNetRevenue: s.eligible_net_rev,
    excludedNetRevenue: s.excluded_net_rev,
    abcCounts: { A: s.abc_a, B: s.abc_b, C: s.abc_c, unclassified: s.abc_null },
    abcProfitCounts: { A: s.abcp_a, B: s.abcp_b, C: s.abcp_c, unclassified: s.abcp_null },
    xyzCounts: { X: s.xyz_x, Y: s.xyz_y, Z: s.xyz_z, unclassified: s.xyz_null },
    xyzReasonCounts,
    demandPatternCounts: {
      smooth: s.pat_smooth,
      erratic: s.pat_erratic,
      intermittent: s.pat_intermittent,
      lumpy: s.pat_lumpy,
      ultra_rare: s.pat_ultra_rare,
      no_sales: s.pat_no_sales,
    },
    demandSegmentCounts: {
      S0: s.seg_s0,
      S1: s.seg_s1,
      S2: s.seg_s2,
      S3: s.seg_s3,
      S4: s.seg_s4,
    },
    strategicRoleCounts: {
      core: s.role_core,
      strategic: s.role_strategic,
      long_tail: s.role_long_tail,
      complementary: s.role_complementary,
      seasonal: s.role_seasonal,
      experimental: s.role_experimental,
      standard: s.role_standard,
    },
    matrixAbcXyz: matrixRes.rows.map((r) => ({
      abc: r.abc ? (r.abc.trim() as AbcClass) : null,
      xyz: r.xyz ? (r.xyz.trim() as XyzClass) : null,
      count: Number(r.cnt),
      netRevenue: r.net_rev,
    })),
    longTailContribution: {
      abcCCount: s.abc_c,
      abcCNetRevenue: s.abc_c_net_rev,
      abcCSharePct:
        eligibleNetRevNum > 0
          ? round((abcCNetRevNum / eligibleNetRevNum) * 100, 2).toFixed(2)
          : '0.00',
      abcCInMultiItemChecksCount: s.abc_c_multi_cnt,
      longTailRoleCount: s.role_long_tail,
      complementaryRoleCount: s.role_complementary,
    },
  };

  const items: AssortmentSnapshotItemDto[] = rowsRes.rows.map((r: Record<string, unknown>) => ({
    productId: String(r['product_id']),
    productName: String(r['product_name']),
    sku: r['product_sku'] ? String(r['product_sku']) : null,
    categoryId: r['category_id'] ? String(r['category_id']) : null,
    categoryName: r['category_name'] ? String(r['category_name']) : null,
    isActiveAtSnapshot: Boolean(r['is_active_at_snapshot']),
    isExcludedFromAssortmentAnalytics: Boolean(r['is_excluded_from_assortment_analytics']),
    grossRevenue: String(r['gross_revenue']),
    returnsAmount: String(r['returns_amount']),
    netRevenue: String(r['net_revenue']),
    revenueSharePct: String(r['revenue_share_pct']),
    cumulativeRevenueSharePct: String(r['cumulative_revenue_share_pct']),
    qtySold: String(r['qty_sold']),
    qtyReturned: String(r['qty_returned']),
    netQty: String(r['net_qty']),
    knownCostRevenue: String(r['known_cost_revenue']),
    knownCogs: r['known_cogs'] !== null && r['known_cogs'] !== undefined ? String(r['known_cogs']) : null,
    knownGrossProfit:
      r['known_gross_profit'] !== null && r['known_gross_profit'] !== undefined
        ? String(r['known_gross_profit'])
        : null,
    costCoveragePct: String(r['cost_coverage_pct']),
    abcRevenueClass: r['abc_revenue_class'] ? (String(r['abc_revenue_class']).trim() as AbcClass) : null,
    abcProfitClass: r['abc_profit_class'] ? (String(r['abc_profit_class']).trim() as AbcClass) : null,
    xyzClass: r['xyz_class'] ? (String(r['xyz_class']).trim() as XyzClass) : null,
    xyzReason: String(r['xyz_reason']) as XyzReason,
    cvOosAdjusted:
      r['cv_oos_adjusted'] !== null && r['cv_oos_adjusted'] !== undefined
        ? String(r['cv_oos_adjusted'])
        : null,
    adi: r['adi'] !== null && r['adi'] !== undefined ? String(r['adi']) : null,
    cv2: r['cv2'] !== null && r['cv2'] !== undefined ? String(r['cv2']) : null,
    zeroRate: String(r['zero_rate']),
    demandPattern: String(r['demand_pattern']) as DemandPattern,
    demandSegment: String(r['demand_segment']) as DemandSegment,
    validMonthsCount: Number(r['valid_months_count']),
    activeMonthsCount: Number(r['active_months_count']),
    activeValidMonthsCount: Number(r['active_valid_months_count']),
    inStockDaysInWindow:
      r['in_stock_days_in_window'] !== null && r['in_stock_days_in_window'] !== undefined
        ? Number(r['in_stock_days_in_window'])
        : null,
    totalDaysInWindow: Number(r['total_days_in_window']),
    totalChecksCount: Number(r['total_checks_count']),
    multiItemChecksCount: Number(r['multi_item_checks_count']),
    multiItemChecksShare: String(r['multi_item_checks_share']),
    totalChecksSharePct: String(r['total_checks_share_pct']),
    strategicRole: String(r['strategic_role']) as StrategicRole,
    isProtectedRole: Boolean(r['is_protected_role']),
    suggestedStrategicRole: r['suggested_strategic_role']
      ? (String(r['suggested_strategic_role']) as StrategicRole)
      : null,
    suggestedRoleReason: r['suggested_role_reason'] ? String(r['suggested_role_reason']) : null,
    reliabilityStatus: String(r['reliability_status']) as AnalyticsReliabilityStatus,
    metricsBreakdown:
      r['metrics_breakdown'] && typeof r['metrics_breakdown'] === 'object'
        ? (r['metrics_breakdown'] as Record<string, unknown>)
        : {},
  }));

  return { summary, items, total };
}

export async function queryBasketSummaryStats(calcRunId: string): Promise<{
  directedPairsCount: number;
  undirectedPairsCount: number;
  pairsCoChecksGe3Count: number;
  pairsCoChecksGe5Count: number;
  oosCompanionsPairsCount: number;
  unknownStockCompanionsPairsCount: number;
  lowSupportPairsCount: number;
  jagerDirectedPairsCount: number;
  jagerOosCompanionsPairsCount: number;
}> {
  const res = await pool.query<{
    directed_pairs: number;
    ge3_pairs: number;
    ge5_pairs: number;
    oos_pairs: number;
    unknown_pairs: number;
    low_support_pairs: number;
    jager_pairs: number;
    jager_oos_pairs: number;
  }>(
    `
      WITH jager_cats AS (
        WITH RECURSIVE jc AS (
          SELECT id FROM categories
          WHERE lower(name) LIKE '%jaeger%' OR lower(name) LIKE '%егерь%'
          UNION
          SELECT c.id FROM categories c JOIN jc ON c.parent_id = jc.id
        )
        SELECT id FROM jc
      )
      SELECT
        COUNT(*)::int AS directed_pairs,
        COUNT(*) FILTER (WHERE bp.co_purchase_checks_count >= 3)::int AS ge3_pairs,
        COUNT(*) FILTER (WHERE bp.co_purchase_checks_count >= 5)::int AS ge5_pairs,
        COUNT(*) FILTER (WHERE bp.companion_in_stock_now = false)::int AS oos_pairs,
        COUNT(*) FILTER (WHERE bp.companion_in_stock_now IS NULL)::int AS unknown_pairs,
        COUNT(*) FILTER (WHERE bp.low_support_flag = true)::int AS low_support_pairs,
        COUNT(*) FILTER (
          WHERE (ap.category_id IN (SELECT id FROM jager_cats)
             OR lower(ap.name) LIKE '%егерь%'
             OR lower(ap.name) LIKE '%jaeger%'
             OR lower(ap.name) LIKE '%jager%')
        )::int AS jager_pairs,
        COUNT(*) FILTER (
          WHERE bp.companion_in_stock_now = false
            AND (ap.category_id IN (SELECT id FROM jager_cats)
             OR lower(ap.name) LIKE '%егерь%'
             OR lower(ap.name) LIKE '%jaeger%'
             OR lower(ap.name) LIKE '%jager%')
        )::int AS jager_oos_pairs
      FROM analytics_basket_pairs bp
      JOIN products ap ON ap.id = bp.anchor_product_id
      WHERE bp.calc_run_id = $1
    `,
    [calcRunId],
  );
  const r = res.rows[0]!;
  return {
    directedPairsCount: Number(r.directed_pairs),
    undirectedPairsCount: Math.floor(Number(r.directed_pairs) / 2),
    pairsCoChecksGe3Count: Number(r.ge3_pairs),
    pairsCoChecksGe5Count: Number(r.ge5_pairs),
    oosCompanionsPairsCount: Number(r.oos_pairs),
    unknownStockCompanionsPairsCount: Number(r.unknown_pairs),
    lowSupportPairsCount: Number(r.low_support_pairs),
    jagerDirectedPairsCount: Number(r.jager_pairs),
    jagerOosCompanionsPairsCount: Number(r.jager_oos_pairs),
  };
}

export async function queryBasketPairsList(params: {
  calcRunId: string;
  query: AnalyticsBasketPairsQuery;
}): Promise<{ items: BasketPairItemDto[]; total: number }> {
  const q = params.query;
  const sqlParams: unknown[] = [params.calcRunId];
  const clauses: string[] = [`bp.calc_run_id = $1`];

  if (q.anchorProductId) {
    sqlParams.push(q.anchorProductId);
    clauses.push(`bp.anchor_product_id = $${sqlParams.length}`);
  }
  if (q.anchorCategoryId) {
    sqlParams.push(q.anchorCategoryId);
    clauses.push(`ap.category_id = $${sqlParams.length}`);
  }
  if (q.preset === 'jager') {
    clauses.push(`(
      ap.category_id IN (
        WITH RECURSIVE jc AS (
          SELECT id FROM categories WHERE lower(name) LIKE '%jaeger%' OR lower(name) LIKE '%егерь%'
          UNION
          SELECT c.id FROM categories c JOIN jc ON c.parent_id = jc.id
        )
        SELECT id FROM jc
      )
      OR lower(ap.name) LIKE '%егерь%'
      OR lower(ap.name) LIKE '%jaeger%'
      OR lower(ap.name) LIKE '%jager%'
    )`);
  }
  if (q.minCoChecks !== undefined) {
    sqlParams.push(q.minCoChecks);
    clauses.push(`bp.co_purchase_checks_count >= $${sqlParams.length}`);
  }
  if (q.minLift !== undefined) {
    sqlParams.push(q.minLift);
    clauses.push(`bp.lift >= $${sqlParams.length}`);
  }
  if (q.companionOos === 'true') {
    clauses.push(`bp.companion_in_stock_now = false`);
  } else if (q.companionOos === 'false') {
    clauses.push(`bp.companion_in_stock_now = true`);
  } else if (q.companionOos === 'unknown') {
    clauses.push(`bp.companion_in_stock_now IS NULL`);
  }
  if (q.hideLowSupport) {
    clauses.push(`bp.low_support_flag = false`);
  }
  if (q.search && q.search.length > 0) {
    sqlParams.push(`%${q.search.toLowerCase()}%`);
    clauses.push(
      `(lower(ap.name) LIKE $${sqlParams.length} OR lower(cp.name) LIKE $${sqlParams.length} OR lower(COALESCE(ap.sku, '')) LIKE $${sqlParams.length} OR lower(COALESCE(cp.sku, '')) LIKE $${sqlParams.length})`,
    );
  }

  const whereSql = `WHERE ${clauses.join(' AND ')}`;
  const countRes = await pool.query<{ cnt: number }>(
    `
      SELECT COUNT(*)::int AS cnt
      FROM analytics_basket_pairs bp
      JOIN products ap ON ap.id = bp.anchor_product_id
      JOIN products cp ON cp.id = bp.companion_product_id
      ${whereSql}
    `,
    sqlParams,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const sortMap: Record<string, string> = {
    coPurchaseChecksCount: 'bp.co_purchase_checks_count',
    confidence: 'bp.confidence',
    lift: 'bp.lift',
    support: 'bp.support',
    companionRevenueTotal: 'bp.companion_revenue_total',
    avgCompanionRevenuePerAnchor: 'bp.avg_companion_revenue_per_anchor',
  };
  const orderCol = sortMap[q.sortBy] ?? 'bp.co_purchase_checks_count';
  const orderDir = q.sortDir === 'asc' ? 'ASC' : 'DESC';
  const offset = (q.page - 1) * q.pageSize;

  sqlParams.push(q.pageSize, offset);
  const rowsRes = await pool.query(
    `
      SELECT
        bp.*,
        ap.name AS anchor_name,
        ap.sku AS anchor_sku,
        ap.category_id AS anchor_category_id,
        ac.name AS anchor_category_name,
        cp.name AS companion_name,
        cp.sku AS companion_sku,
        cp.category_id AS companion_category_id,
        cc.name AS companion_category_name
      FROM analytics_basket_pairs bp
      JOIN products ap ON ap.id = bp.anchor_product_id
      LEFT JOIN categories ac ON ac.id = ap.category_id
      JOIN products cp ON cp.id = bp.companion_product_id
      LEFT JOIN categories cc ON cc.id = cp.category_id
      ${whereSql}
      ORDER BY ${orderCol} ${orderDir}, bp.lift DESC, ap.name ASC
      LIMIT $${sqlParams.length - 1} OFFSET $${sqlParams.length}
    `,
    sqlParams,
  );

  const items: BasketPairItemDto[] = rowsRes.rows.map((r: Record<string, unknown>) => ({
    anchorProductId: String(r['anchor_product_id']),
    anchorProductName: String(r['anchor_name']),
    anchorSku: r['anchor_sku'] ? String(r['anchor_sku']) : null,
    anchorCategoryId: r['anchor_category_id'] ? String(r['anchor_category_id']) : null,
    anchorCategoryName: r['anchor_category_name'] ? String(r['anchor_category_name']) : null,
    companionProductId: String(r['companion_product_id']),
    companionProductName: String(r['companion_name']),
    companionSku: r['companion_sku'] ? String(r['companion_sku']) : null,
    companionCategoryId: r['companion_category_id'] ? String(r['companion_category_id']) : null,
    companionCategoryName: r['companion_category_name'] ? String(r['companion_category_name']) : null,
    coPurchaseChecksCount: Number(r['co_purchase_checks_count']),
    anchorChecksCount: Number(r['anchor_checks_count']),
    companionChecksCount: Number(r['companion_checks_count']),
    totalBasketChecksCount: Number(r['total_basket_checks_count']),
    support: String(r['support']),
    confidence: String(r['confidence']),
    reverseConfidence: String(r['reverse_confidence']),
    lift: String(r['lift']),
    companionRevenueTotal: String(r['companion_revenue_total']),
    avgCompanionRevenuePerAnchor: String(r['avg_companion_revenue_per_anchor']),
    anchorInStockNow:
      r['anchor_in_stock_now'] === null || r['anchor_in_stock_now'] === undefined
        ? null
        : Boolean(r['anchor_in_stock_now']),
    companionInStockNow:
      r['companion_in_stock_now'] === null || r['companion_in_stock_now'] === undefined
        ? null
        : Boolean(r['companion_in_stock_now']),
    companionCurrentQty:
      r['companion_current_qty'] !== null && r['companion_current_qty'] !== undefined
        ? String(r['companion_current_qty'])
        : null,
    relationNature: BASKET_RELATION_NATURE,
    lowSupportFlag: Boolean(r['low_support_flag']),
  }));

  return { items, total };
}

export async function updateProductStrategicRoleTx(params: {
  productId: string;
  newRole: StrategicRole;
  changeSource: StrategicRoleChangeSource;
  suggestedRole: StrategicRole | null;
  reasonCode: string;
  comment: string | null;
  actorUserId: string;
}): Promise<{
  found: boolean;
  oldRole?: StrategicRole;
  newRole?: StrategicRole;
  isProtectedRole?: boolean;
  historyEntry?: ProductStrategicRoleHistoryItemDto;
}> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const prodRes = await client.query<{ id: string; strategic_role: string }>(
      `SELECT id, strategic_role FROM products WHERE id = $1 FOR UPDATE`,
      [params.productId],
    );
    if (!prodRes.rows[0]) {
      await client.query('ROLLBACK');
      return { found: false };
    }
    const oldRole = prodRes.rows[0].strategic_role as StrategicRole;

    await client.query(`UPDATE products SET strategic_role = $2, updated_at = now() WHERE id = $1`, [
      params.productId,
      params.newRole,
    ]);

    const histRes = await client.query<{
      id: string;
      product_id: string;
      old_role: string;
      new_role: string;
      change_source: string;
      suggested_role: string | null;
      reason_code: string;
      comment: string | null;
      changed_by_user_id: string;
      changed_at: Date;
    }>(
      `
        INSERT INTO product_strategic_role_history (
          product_id, old_role, new_role, change_source, suggested_role, reason_code, comment, changed_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
      `,
      [
        params.productId,
        oldRole,
        params.newRole,
        params.changeSource,
        params.suggestedRole,
        params.reasonCode,
        params.comment,
        params.actorUserId,
      ],
    );

    const settingsRes = await client.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'analytics.protected_strategic_roles' LIMIT 1`,
    );
    const protectedRoles = parseProtectedRoles(settingsRes.rows[0]?.value);
    const isProtectedRole = protectedRoles.includes(params.newRole);

    // Reflect latest manual role into published assortment snapshot row if present (without changing calc run metrics).
    const pubAssortRes = await client.query<{ id: string }>(
      `SELECT id FROM analytics_calc_runs WHERE metric_family = 'abc_xyz' AND is_published = true LIMIT 1`,
    );
    if (pubAssortRes.rows[0]) {
      await client.query(
        `
          UPDATE analytics_assortment_snapshots
          SET strategic_role = $3, is_protected_role = $4
          WHERE calc_run_id = $1 AND product_id = $2
        `,
        [pubAssortRes.rows[0].id, params.productId, params.newRole, isProtectedRole],
      );
    }

    const userRes = await client.query<{ full_name: string | null; email: string | null }>(
      `SELECT full_name, email FROM users WHERE id = $1 LIMIT 1`,
      [params.actorUserId],
    );
    const changedByName = userRes.rows[0]?.full_name ?? userRes.rows[0]?.email ?? null;

    await client.query('COMMIT');

    const h = histRes.rows[0]!;
    return {
      found: true,
      oldRole,
      newRole: params.newRole,
      isProtectedRole,
      historyEntry: {
        id: h.id,
        productId: h.product_id,
        oldRole: h.old_role as StrategicRole,
        newRole: h.new_role as StrategicRole,
        changeSource: h.change_source as StrategicRoleChangeSource,
        suggestedRole: h.suggested_role ? (h.suggested_role as StrategicRole) : null,
        reasonCode: h.reason_code,
        comment: h.comment,
        changedByUserId: h.changed_by_user_id,
        changedByName,
        changedAt: toIso(h.changed_at),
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

export async function listProductStrategicRoleHistory(
  productId: string,
): Promise<{ found: boolean; items: ProductStrategicRoleHistoryItemDto[] }> {
  const existsRes = await pool.query(`SELECT 1 FROM products WHERE id = $1 LIMIT 1`, [productId]);
  if (!existsRes.rows[0]) {
    return { found: false, items: [] };
  }
  const res = await pool.query<{
    id: string;
    product_id: string;
    old_role: string;
    new_role: string;
    change_source: string;
    suggested_role: string | null;
    reason_code: string;
    comment: string | null;
    changed_by_user_id: string;
    changed_by_name: string | null;
    changed_at: Date;
  }>(
    `
      SELECT
        h.*,
        COALESCE(u.full_name, u.email) AS changed_by_name
      FROM product_strategic_role_history h
      LEFT JOIN users u ON u.id = h.changed_by_user_id
      WHERE h.product_id = $1
      ORDER BY h.changed_at DESC, h.id DESC
      LIMIT 100
    `,
    [productId],
  );
  return {
    found: true,
    items: res.rows.map((r) => ({
      id: r.id,
      productId: r.product_id,
      oldRole: r.old_role as StrategicRole,
      newRole: r.new_role as StrategicRole,
      changeSource: r.change_source as StrategicRoleChangeSource,
      suggestedRole: r.suggested_role ? (r.suggested_role as StrategicRole) : null,
      reasonCode: r.reason_code,
      comment: r.comment,
      changedByUserId: r.changed_by_user_id,
      changedByName: r.changed_by_name,
      changedAt: toIso(r.changed_at),
    })),
  };
}

export { getLatestPublishedCalcRun };
