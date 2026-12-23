import type { PoolClient } from 'pg';
import type {
  AnalyticsCalcRunDto,
  AnalyticsExcludedDocumentDto,
  AnalyticsExclusionEntityType,
  AnalyticsExclusionLevel,
  AnalyticsExclusionScope,
  AnalyticsExclusionsQuery,
  AnalyticsMetricFamily,
  AnalyticsReliabilityStatus,
  AnalyticsRunStatus,
  AnalyticsRunsQuery,
  CreateAnalyticsExclusionBody,
} from '../../../shared/analytics.ts';
import { pool } from '../infrastructure/database/pool.ts';

export const ANALYTICS_DAILY_JOB_TYPE = 'analytics.rebuild_daily';
export const DEFAULT_DAILY_FORMULA_VERSION = 'stage2b41_v1';
export const DEFAULT_STORE_TIMEZONE = 'Europe/Samara';

export interface ActiveExclusionSnapshot {
  id: string;
  exclusionLevel: AnalyticsExclusionLevel;
  entityType: AnalyticsExclusionEntityType;
  stockMovementId: string | null;
  documentItemId: string | null;
  documentId: string | null;
  externalId: string | null;
  exclusionScope: AnalyticsExclusionScope;
  reason: string;
}

export interface AnalyticsDailySettings {
  storeTimezone: string;
  formulaVersion: string;
  excludedAssortmentCategoryIds: string[];
  excludedAssortmentTagIds: string[];
  excludedAssortmentProductIds: string[];
}

export interface RebuildDailyMetricsResult {
  run: AnalyticsCalcRunDto;
  published: boolean;
  superseded: boolean;
  rowsProductMetrics: number;
  rowsSalesMetrics: number;
  windowStart: string;
  windowEnd: string;
  missingCostRowsCount: number;
  openDiscrepanciesCount: number;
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
  const str = String(value);
  return str.slice(0, 10);
}

function parseUuidArraySetting(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return Array.from(
    new Set(
      raw
        .filter((item): item is string => typeof item === 'string' && uuidRegex.test(item.trim()))
        .map((item) => item.trim().toLowerCase()),
    ),
  ).sort();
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
    sourceTables: Array.isArray(row['source_tables'])
      ? (row['source_tables'] as string[])
      : [],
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

function mapExclusionRow(row: Record<string, unknown>): AnalyticsExcludedDocumentDto {
  return {
    id: String(row['id']),
    exclusionLevel: row['exclusion_level'] as AnalyticsExclusionLevel,
    stockMovementId: row['stock_movement_id'] ? String(row['stock_movement_id']) : null,
    documentItemId: row['document_item_id'] ? String(row['document_item_id']) : null,
    documentId: row['document_id'] ? String(row['document_id']) : null,
    entityType: row['entity_type'] as AnalyticsExclusionEntityType,
    externalId: row['external_id'] ? String(row['external_id']) : null,
    exclusionScope: row['exclusion_scope'] as AnalyticsExclusionScope,
    reason: String(row['reason']),
    note: row['note'] ? String(row['note']) : null,
    isActive: Boolean(row['is_active']),
    excludedByUserId: row['excluded_by_user_id'] ? String(row['excluded_by_user_id']) : null,
    createdAt: toIso(row['created_at']),
    revokedByUserId: row['revoked_by_user_id'] ? String(row['revoked_by_user_id']) : null,
    revokedAt: toNullableIso(row['revoked_at']),
    revokeNote: row['revoke_note'] ? String(row['revoke_note']) : null,
  };
}

export async function loadAnalyticsDailySettings(
  client?: PoolClient,
): Promise<AnalyticsDailySettings> {
  const executor = client ?? pool;
  const res = await executor.query<{ key: string; value: unknown }>(
    `
      SELECT key, value
      FROM system_settings
      WHERE key = ANY($1::text[])
    `,
    [
      [
        'store_timezone',
        'analytics.daily_formula_version',
        'analytics.excluded_assortment_category_ids',
        'analytics.excluded_assortment_tag_ids',
        'analytics.excluded_assortment_product_ids',
      ],
    ],
  );

  const map = new Map<string, unknown>();
  for (const row of res.rows) {
    map.set(row.key, row.value);
  }

  const rawTz = map.get('store_timezone');
  const storeTimezone =
    typeof rawTz === 'string' && rawTz.trim().length > 0 ? rawTz.trim() : DEFAULT_STORE_TIMEZONE;

  const rawVer = map.get('analytics.daily_formula_version');
  const formulaVersion =
    typeof rawVer === 'string' && rawVer.trim().length > 0
      ? rawVer.trim()
      : DEFAULT_DAILY_FORMULA_VERSION;

  return {
    storeTimezone,
    formulaVersion,
    excludedAssortmentCategoryIds: parseUuidArraySetting(
      map.get('analytics.excluded_assortment_category_ids'),
    ),
    excludedAssortmentTagIds: parseUuidArraySetting(
      map.get('analytics.excluded_assortment_tag_ids'),
    ),
    excludedAssortmentProductIds: parseUuidArraySetting(
      map.get('analytics.excluded_assortment_product_ids'),
    ),
  };
}

export async function listAnalyticsCalcRuns(
  query: AnalyticsRunsQuery,
): Promise<AnalyticsCalcRunDto[]> {
  const params: unknown[] = [];
  const clauses: string[] = [];

  if (query.metricFamily) {
    params.push(query.metricFamily);
    clauses.push(`metric_family = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    clauses.push(`status = $${params.length}`);
  }
  params.push(query.limit);
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const res = await pool.query(
    `
      SELECT *
      FROM analytics_calc_runs
      ${whereSql}
      ORDER BY request_seq DESC, created_at DESC
      LIMIT $${params.length}
    `,
    params,
  );
  return res.rows.map((r) => mapCalcRunRow(r as Record<string, unknown>));
}

export async function getLatestPublishedCalcRun(
  metricFamily: AnalyticsMetricFamily = 'daily_sales',
): Promise<AnalyticsCalcRunDto | null> {
  const res = await pool.query(
    `
      SELECT *
      FROM analytics_calc_runs
      WHERE metric_family = $1
        AND is_published = true
        AND status = 'completed'
      LIMIT 1
    `,
    [metricFamily],
  );
  return res.rows[0] ? mapCalcRunRow(res.rows[0] as Record<string, unknown>) : null;
}

export async function getAnalyticsCalcRunById(
  runId: string,
): Promise<AnalyticsCalcRunDto | null> {
  const res = await pool.query(`SELECT * FROM analytics_calc_runs WHERE id = $1 LIMIT 1`, [
    runId,
  ]);
  return res.rows[0] ? mapCalcRunRow(res.rows[0] as Record<string, unknown>) : null;
}

export async function listAnalyticsExclusions(
  query: AnalyticsExclusionsQuery,
): Promise<AnalyticsExcludedDocumentDto[]> {
  const params: unknown[] = [];
  const clauses: string[] = [];

  if (!query.includeRevoked) {
    clauses.push(`is_active = true`);
  }
  if (query.scope) {
    params.push(query.scope);
    clauses.push(`exclusion_scope = $${params.length}`);
  }
  if (query.level) {
    params.push(query.level);
    clauses.push(`exclusion_level = $${params.length}`);
  }
  if (query.entityType) {
    params.push(query.entityType);
    clauses.push(`entity_type = $${params.length}`);
  }
  params.push(query.limit);
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const res = await pool.query(
    `
      SELECT *
      FROM analytics_excluded_documents
      ${whereSql}
      ORDER BY is_active DESC, created_at DESC
      LIMIT $${params.length}
    `,
    params,
  );
  return res.rows.map((r) => mapExclusionRow(r as Record<string, unknown>));
}

export async function getAnalyticsExclusionById(
  id: string,
): Promise<AnalyticsExcludedDocumentDto | null> {
  const res = await pool.query(`SELECT * FROM analytics_excluded_documents WHERE id = $1 LIMIT 1`, [
    id,
  ]);
  return res.rows[0] ? mapExclusionRow(res.rows[0] as Record<string, unknown>) : null;
}

export async function targetEntityExistsForExclusion(
  input: CreateAnalyticsExclusionBody,
): Promise<{ exists: boolean; resolvedExternalId: string | null }> {
  if (input.exclusionLevel === 'stock_movement') {
    const res = await pool.query<{ external_id: string | null }>(
      `SELECT external_id FROM stock_movements WHERE id = $1 LIMIT 1`,
      [input.stockMovementId],
    );
    return {
      exists: res.rows.length > 0,
      resolvedExternalId: res.rows[0]?.external_id ?? null,
    };
  }

  const tableMap: Record<AnalyticsExclusionEntityType, { table: string; id: string | undefined; hasExternalId: boolean }> = {
    stock_movement: { table: 'stock_movements', id: input.stockMovementId, hasExternalId: true },
    sale: { table: 'sales', id: input.documentId, hasExternalId: true },
    sale_item: { table: 'sale_items', id: input.documentItemId, hasExternalId: false },
    return: { table: 'returns', id: input.documentId, hasExternalId: true },
    return_item: { table: 'return_items', id: input.documentItemId, hasExternalId: false },
    purchase_receipt: { table: 'purchase_receipts', id: input.documentId, hasExternalId: true },
    stock_adjustment: { table: 'stock_adjustments', id: input.documentId, hasExternalId: true },
  };

  const target = tableMap[input.entityType];
  if (!target.id) return { exists: false, resolvedExternalId: null };

  const selectCol = target.hasExternalId ? 'external_id' : 'NULL::text AS external_id';
  const res = await pool.query<{ external_id: string | null }>(
    `SELECT ${selectCol} FROM ${target.table} WHERE id = $1 LIMIT 1`,
    [target.id],
  );
  return {
    exists: res.rows.length > 0,
    resolvedExternalId: res.rows[0]?.external_id ?? null,
  };
}

export async function insertAnalyticsExclusion(
  input: CreateAnalyticsExclusionBody,
  excludedByUserId: string,
  resolvedExternalId: string | null,
): Promise<AnalyticsExcludedDocumentDto> {
  const res = await pool.query(
    `
      INSERT INTO analytics_excluded_documents (
        exclusion_level,
        stock_movement_id,
        document_item_id,
        document_id,
        entity_type,
        external_id,
        exclusion_scope,
        reason,
        note,
        is_active,
        excluded_by_user_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10)
      RETURNING *
    `,
    [
      input.exclusionLevel,
      input.exclusionLevel === 'stock_movement' ? input.stockMovementId ?? null : null,
      input.exclusionLevel === 'document_item' ? input.documentItemId ?? null : null,
      input.exclusionLevel === 'document' ? input.documentId ?? null : null,
      input.entityType,
      input.externalId ?? resolvedExternalId ?? null,
      input.exclusionScope,
      input.reason,
      input.note ?? null,
      excludedByUserId,
    ],
  );
  return mapExclusionRow(res.rows[0] as Record<string, unknown>);
}

export async function revokeAnalyticsExclusionById(
  id: string,
  revokedByUserId: string,
  revokeNote?: string,
): Promise<AnalyticsExcludedDocumentDto | null> {
  const res = await pool.query(
    `
      UPDATE analytics_excluded_documents
      SET
        is_active = false,
        revoked_by_user_id = $2,
        revoked_at = now(),
        revoke_note = $3
      WHERE id = $1
        AND is_active = true
      RETURNING *
    `,
    [id, revokedByUserId, revokeNote ?? null],
  );
  return res.rows[0] ? mapExclusionRow(res.rows[0] as Record<string, unknown>) : null;
}

export async function createQueuedDailyCalcRunAndJob(params: {
  windowStart?: string;
  windowEnd?: string;
  requestedByUserId: string | null;
  reason?: string;
  priority?: number;
  maxAttempts?: number;
}): Promise<{ run: AnalyticsCalcRunDto; jobId: string; deduplicated: boolean }> {
  const dedupKey = `${ANALYTICS_DAILY_JOB_TYPE}:${params.windowStart ?? 'full'}:${params.windowEnd ?? 'latest'}`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const settings = await loadAnalyticsDailySettings(client);
    const periodStart = params.windowStart
      ? new Date(`${params.windowStart}T00:00:00Z`)
      : new Date('2019-07-01T00:00:00Z');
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
          is_published,
          limitations_note
        )
        VALUES (
          'daily_sales',
          $1,
          $2,
          $3,
          $4::date,
          $5::date,
          $6,
          $7::jsonb,
          $8::jsonb,
          '[]'::jsonb,
          $9,
          'partial_history',
          'queued',
          false,
          $10
        )
        RETURNING *
      `,
      [
        settings.formulaVersion,
        periodStart.toISOString(),
        periodEnd.toISOString(),
        params.windowStart ?? null,
        params.windowEnd ?? null,
        settings.storeTimezone,
        JSON.stringify([
          'sales',
          'sale_items',
          'returns',
          'return_items',
          'stock_movements',
          'inventory_balances',
          'inventory_discrepancies',
          'stock_snapshots',
          'products',
          'analytics_excluded_documents',
        ]),
        JSON.stringify({
          formulaVersion: settings.formulaVersion,
          storeTimezone: settings.storeTimezone,
          windowStart: params.windowStart ?? null,
          windowEnd: params.windowEnd ?? null,
          excludedAssortmentCategoryIds: settings.excludedAssortmentCategoryIds,
          excludedAssortmentTagIds: settings.excludedAssortmentTagIds,
          excludedAssortmentProductIds: settings.excludedAssortmentProductIds,
          reason: params.reason ?? null,
        }),
        params.requestedByUserId,
        null,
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
        ANALYTICS_DAILY_JOB_TYPE,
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
        `
          UPDATE analytics_calc_runs
          SET background_job_id = $2
          WHERE id = $1
          RETURNING *
        `,
        [createdRun.id, jobId],
      );
      await client.query('COMMIT');
      return {
        run: mapCalcRunRow(updatedRun.rows[0] as Record<string, unknown>),
        jobId,
        deduplicated: false,
      };
    }

    // Active job with identical dedup_key already exists: rollback orphan queued run & return active pair.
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
      throw new Error(`Active analytics job ${existingJobId} has no linked analytics_calc_runs row`);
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
      // Ignore rollback error if already rolled back
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function markCalcRunRunning(runId: string): Promise<AnalyticsCalcRunDto> {
  const res = await pool.query(
    `
      UPDATE analytics_calc_runs
      SET status = 'running',
          started_at = now(),
          error_message = NULL
      WHERE id = $1
      RETURNING *
    `,
    [runId],
  );
  if (!res.rows[0]) {
    throw new Error(`analytics_calc_runs row not found: ${runId}`);
  }
  return mapCalcRunRow(res.rows[0] as Record<string, unknown>);
}

export async function markCalcRunFailed(runId: string, errorMessage: string): Promise<void> {
  await pool.query(
    `
      UPDATE analytics_calc_runs
      SET status = 'failed',
          is_published = false,
          error_message = $2,
          finished_at = now()
      WHERE id = $1
    `,
    [runId, errorMessage.slice(0, 2000)],
  );
}

/**
 * Pure transactional Stage 2B.4.1 daily mart builder.
 * - Reads all facts from posted sales/customer_returns/stock_movements in storeTimezone (Europe/Samara).
 * - Applies active analytics_excluded_documents non-destructively at document, document_item, and stock_movement levels.
 * - Preserves Variant A services inside daily marts and flags is_excluded_from_assortment_analytics.
 * - Never converts NULL unit_cost into 0.
 * - Reconstructs end_of_day_stock backward from active baseline, stopping strictly at unknown balances and movement_chain_gap.
 * - Publishes atomically under pg_advisory_xact_lock; older request_seq runs never overwrite newer published runs.
 */
export async function rebuildDailyMetricsForRun(params: {
  calcRunId: string;
  windowStart?: string | null;
  windowEnd?: string | null;
}): Promise<RebuildDailyMetricsResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const runRes = await client.query(`SELECT * FROM analytics_calc_runs WHERE id = $1 FOR UPDATE`, [
      params.calcRunId,
    ]);
    if (!runRes.rows[0]) {
      throw new Error(`analytics_calc_runs row not found: ${params.calcRunId}`);
    }
    const runRow = runRes.rows[0] as Record<string, unknown>;
    const currentRequestSeq = Number(runRow['request_seq']);

    const settings = await loadAnalyticsDailySettings(client);
    const tz = settings.storeTimezone;

    // Resolve active window bounds in store timezone if omitted.
    const boundsRes = await client.query<{
      min_date: string | null;
      max_date: string | null;
      today_local: string;
    }>(
      `
        SELECT
          LEAST(
            (SELECT MIN((s.sold_at AT TIME ZONE $1)::date) FROM sales s WHERE s.status = 'posted' AND s.is_pre_cutover_test = false),
            (SELECT MIN((r.returned_at AT TIME ZONE $1)::date) FROM returns r WHERE r.status = 'posted' AND r.return_type = 'customer_return' AND r.is_pre_cutover_test = false),
            (SELECT MIN((sm.occurred_at AT TIME ZONE $1)::date) FROM stock_movements sm WHERE sm.is_pre_cutover_test = false)
          )::text AS min_date,
          GREATEST(
            (SELECT MAX((s.sold_at AT TIME ZONE $1)::date) FROM sales s WHERE s.status = 'posted' AND s.is_pre_cutover_test = false),
            (SELECT MAX((r.returned_at AT TIME ZONE $1)::date) FROM returns r WHERE r.status = 'posted' AND r.return_type = 'customer_return' AND r.is_pre_cutover_test = false),
            (SELECT MAX((sm.occurred_at AT TIME ZONE $1)::date) FROM stock_movements sm WHERE sm.is_pre_cutover_test = false),
            (now() AT TIME ZONE $1)::date
          )::text AS max_date,
          (now() AT TIME ZONE $1)::date::text AS today_local
      `,
      [tz],
    );
    const detectedMin = boundsRes.rows[0]?.min_date ?? boundsRes.rows[0]?.today_local ?? '2019-07-01';
    const detectedMax = boundsRes.rows[0]?.max_date ?? boundsRes.rows[0]?.today_local ?? '2026-12-31';

    const windowStart = params.windowStart || detectedMin;
    const windowEnd = params.windowEnd || detectedMax;

    // Snapshot active exclusions once inside the transaction for exact reproducibility.
    const exclRes = await client.query<{
      id: string;
      exclusion_level: AnalyticsExclusionLevel;
      entity_type: AnalyticsExclusionEntityType;
      stock_movement_id: string | null;
      document_item_id: string | null;
      document_id: string | null;
      external_id: string | null;
      exclusion_scope: AnalyticsExclusionScope;
      reason: string;
    }>(
      `
        SELECT
          id,
          exclusion_level,
          entity_type,
          stock_movement_id,
          document_item_id,
          document_id,
          external_id,
          exclusion_scope,
          reason
        FROM analytics_excluded_documents
        WHERE is_active = true
        ORDER BY created_at ASC, id ASC
      `,
    );

    const exclusionsApplied: ActiveExclusionSnapshot[] = exclRes.rows.map((row) => ({
      id: row.id,
      exclusionLevel: row.exclusion_level,
      entityType: row.entity_type,
      stockMovementId: row.stock_movement_id,
      documentItemId: row.document_item_id,
      documentId: row.document_id,
      externalId: row.external_id,
      exclusionScope: row.exclusion_scope,
      reason: row.reason,
    }));

    // Derive immutable exclusion ID arrays from the snapshot so both marts strictly match exclusions_applied.
    const exclSaleDocIds = Array.from(
      new Set(
        exclusionsApplied
          .filter((e) => e.exclusionLevel === 'document' && e.entityType === 'sale' && e.documentId)
          .map((e) => e.documentId as string),
      ),
    );
    const exclSaleItemIds = Array.from(
      new Set(
        exclusionsApplied
          .filter(
            (e) =>
              e.exclusionLevel === 'document_item' &&
              e.entityType === 'sale_item' &&
              e.documentItemId,
          )
          .map((e) => e.documentItemId as string),
      ),
    );
    const exclReturnDocIds = Array.from(
      new Set(
        exclusionsApplied
          .filter(
            (e) => e.exclusionLevel === 'document' && e.entityType === 'return' && e.documentId,
          )
          .map((e) => e.documentId as string),
      ),
    );
    const exclReturnItemIds = Array.from(
      new Set(
        exclusionsApplied
          .filter(
            (e) =>
              e.exclusionLevel === 'document_item' &&
              e.entityType === 'return_item' &&
              e.documentItemId,
          )
          .map((e) => e.documentItemId as string),
      ),
    );
    const exclStockMovementIds = Array.from(
      new Set(
        exclusionsApplied
          .filter(
            (e) =>
              e.exclusionLevel === 'stock_movement' &&
              e.exclusionScope === 'stock_and_analytics' &&
              e.stockMovementId,
          )
          .map((e) => e.stockMovementId as string),
      ),
    );
    const exclStockDocPairs = Array.from(
      new Set(
        exclusionsApplied
          .filter(
            (e) =>
              e.exclusionLevel === 'document' &&
              e.exclusionScope === 'stock_and_analytics' &&
              e.documentId,
          )
          .map((e) => `${e.entityType}:${e.documentId}`),
      ),
    );
    const exclStockItemPairs = Array.from(
      new Set(
        exclusionsApplied
          .filter(
            (e) =>
              e.exclusionLevel === 'document_item' &&
              e.exclusionScope === 'stock_and_analytics' &&
              e.documentItemId,
          )
          .map((e) => `${e.entityType}:${e.documentItemId}`),
      ),
    );

    // Active baseline snapshot metadata
    const baselineRes = await client.query<{ id: string; completed_at: Date | null }>(
      `
        SELECT id, completed_at
        FROM stock_snapshots
        WHERE is_active_baseline = true
          AND status = 'completed'
        ORDER BY completed_at DESC NULLS LAST
        LIMIT 1
      `,
    );
    const activeBaselineId = baselineRes.rows[0]?.id ?? null;
    const activeBaselineCompletedAt = baselineRes.rows[0]?.completed_at ?? null;

    // Open discrepancies summary
    const discCountRes = await client.query<{ open_total: number; open_gaps: number }>(
      `
        SELECT
          COUNT(*)::int AS open_total,
          COUNT(*) FILTER (WHERE probable_cause = 'movement_chain_gap')::int AS open_gaps
        FROM inventory_discrepancies
        WHERE status = 'open'
          AND is_pre_cutover_test = false
      `,
    );
    const openDiscrepanciesCount = Number(discCountRes.rows[0]?.open_total ?? 0);

    // Clear any leftover rows for THIS calc_run_id (e.g. retried worker attempt)
    await client.query(`DELETE FROM analytics_daily_product_metrics WHERE calc_run_id = $1`, [
      params.calcRunId,
    ]);
    await client.query(`DELETE FROM analytics_daily_sales_metrics WHERE calc_run_id = $1`, [
      params.calcRunId,
    ]);

    // 1. Build analytics_daily_product_metrics for this calc_run_id.
    const insertProductMetricsRes = await client.query<{ cnt: number }>(
      `
        WITH sales_agg AS (
          SELECT
            (s.sold_at AT TIME ZONE $2)::date AS metric_date,
            s.warehouse_id,
            si.product_id,
            SUM(si.qty) AS qty_sold,
            SUM(si.line_total) AS revenue,
            SUM(si.discount_amount) AS discounts,
            SUM(CASE WHEN si.unit_cost IS NOT NULL THEN si.line_total ELSE 0 END) AS known_cost_revenue,
            SUM(CASE WHEN si.unit_cost IS NOT NULL THEN si.qty * si.unit_cost ELSE 0 END) AS known_cogs_raw,
            COUNT(*) FILTER (WHERE si.unit_cost IS NOT NULL)::int AS known_cost_lines,
            COUNT(*) FILTER (WHERE si.unit_cost IS NULL)::int AS missing_cost_rows_count,
            COUNT(DISTINCT s.id)::int AS checks_count
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
            AND (s.sold_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
            AND NOT (s.id = ANY($9::uuid[]))
            AND NOT (si.id = ANY($10::uuid[]))
          GROUP BY 1, 2, 3
        ),
        returns_agg AS (
          SELECT
            (r.returned_at AT TIME ZONE $2)::date AS metric_date,
            r.warehouse_id,
            ri.product_id,
            SUM(ri.qty) AS qty_returned,
            SUM(ri.line_total) AS returns_amount
          FROM returns r
          JOIN return_items ri ON ri.return_id = r.id
          WHERE r.status = 'posted'
            AND r.return_type = 'customer_return'
            AND r.is_pre_cutover_test = false
            AND (r.returned_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
            AND NOT (r.id = ANY($11::uuid[]))
            AND NOT (ri.id = ANY($12::uuid[]))
          GROUP BY 1, 2, 3
        ),
        pre_cutover_test_deltas AS (
          SELECT
            sm.warehouse_id,
            sm.product_id,
            COALESCE(SUM(sm.qty_delta), 0) AS test_net_delta
          FROM stock_movements sm
          WHERE sm.is_pre_cutover_test = true
          GROUP BY 1, 2
        ),
        balance_anchors AS (
          SELECT
            ib.warehouse_id,
            ib.product_id,
            CASE
              WHEN ib.physical_qty IS NOT NULL
                THEN ib.physical_qty - COALESCE(ptd.test_net_delta, 0)
              ELSE NULL
            END AS physical_qty,
            ib.external_sync_status,
            GREATEST(COALESCE($5::timestamptz, ib.updated_at), ib.updated_at) AS anchor_ts,
            (GREATEST(COALESCE($5::timestamptz, ib.updated_at), ib.updated_at) AT TIME ZONE $2)::date AS anchor_date
          FROM inventory_balances ib
          JOIN warehouses w ON w.id = ib.warehouse_id
          LEFT JOIN pre_cutover_test_deltas ptd
            ON ptd.warehouse_id = ib.warehouse_id
           AND ptd.product_id = ib.product_id
          WHERE w.is_pre_cutover_test = false
        ),
        gap_cutoffs AS (
          SELECT
            d.warehouse_id,
            d.product_id,
            MAX((COALESCE(sm.occurred_at, d.detected_at) AT TIME ZONE $2)::date) AS max_gap_date
          FROM inventory_discrepancies d
          LEFT JOIN stock_movements sm ON sm.id = d.related_movement_id
          WHERE d.status = 'open'
            AND d.is_pre_cutover_test = false
            AND d.probable_cause = 'movement_chain_gap'
          GROUP BY 1, 2
        ),
        valid_movements_daily AS (
          SELECT
            (sm.occurred_at AT TIME ZONE $2)::date AS metric_date,
            sm.warehouse_id,
            sm.product_id,
            SUM(sm.qty_delta) AS daily_delta
          FROM stock_movements sm
          LEFT JOIN balance_anchors ba
            ON ba.warehouse_id = sm.warehouse_id AND ba.product_id = sm.product_id
          WHERE sm.is_pre_cutover_test = false
            AND NOT (sm.id = ANY($13::uuid[]))
            AND NOT (sm.document_id IS NOT NULL AND (sm.document_type || ':' || sm.document_id::text) = ANY($14::text[]))
            AND NOT (
              sm.document_item_id IS NOT NULL
              AND (
                (sm.document_type = 'sale' AND ('sale_item:' || sm.document_item_id::text) = ANY($15::text[]))
                OR (sm.document_type = 'return' AND ('return_item:' || sm.document_item_id::text) = ANY($15::text[]))
              )
            )
            AND (ba.anchor_ts IS NULL OR sm.occurred_at <= ba.anchor_ts)
          GROUP BY 1, 2, 3
        ),
        all_keys AS (
          SELECT metric_date, warehouse_id, product_id FROM sales_agg
          UNION
          SELECT metric_date, warehouse_id, product_id FROM returns_agg
          UNION
          SELECT metric_date, warehouse_id, product_id
          FROM valid_movements_daily
          WHERE metric_date BETWEEN $3::date AND $4::date
        ),
        stock_series AS (
          SELECT
            k.metric_date,
            k.warehouse_id,
            k.product_id,
            COALESCE(vm.daily_delta, 0) AS daily_delta,
            SUM(COALESCE(vm.daily_delta, 0)) OVER (
              PARTITION BY k.warehouse_id, k.product_id
              ORDER BY k.metric_date DESC
              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ) AS delta_after_day_in_window
          FROM (
            SELECT metric_date, warehouse_id, product_id FROM all_keys
            UNION
            SELECT metric_date, warehouse_id, product_id
            FROM valid_movements_daily
            WHERE metric_date > $4::date
          ) k
          LEFT JOIN valid_movements_daily vm
            ON vm.metric_date = k.metric_date
           AND vm.warehouse_id = k.warehouse_id
           AND vm.product_id = k.product_id
        ),
        assortment_excluded_products AS (
          SELECT p.id
          FROM products p
          WHERE p.id = ANY($6::uuid[])
             OR (p.category_id IS NOT NULL AND p.category_id = ANY($7::uuid[]))
             OR EXISTS (
               SELECT 1
               FROM product_tag_links ptl
               WHERE ptl.product_id = p.id
                 AND ptl.tag_id = ANY($8::uuid[])
             )
        ),
        prepared AS (
          SELECT
            k.metric_date,
            k.warehouse_id,
            k.product_id,
            ROUND(COALESCE(sa.qty_sold, 0), 3) AS qty_sold,
            ROUND(COALESCE(sa.revenue, 0), 2) AS revenue,
            ROUND(COALESCE(sa.discounts, 0), 2) AS discounts,
            CASE
              WHEN COALESCE(sa.known_cost_lines, 0) > 0
                THEN ROUND(sa.known_cogs_raw, 2)
              ELSE NULL
            END AS cogs,
            CASE
              WHEN COALESCE(sa.known_cost_lines, 0) > 0
                THEN ROUND(sa.known_cost_revenue - sa.known_cogs_raw, 2)
              ELSE NULL
            END AS gross_profit,
            ROUND(COALESCE(ra.qty_returned, 0), 3) AS qty_returned,
            ROUND(COALESCE(ra.returns_amount, 0), 2) AS returns_amount,
            ROUND(COALESCE(sa.qty_sold, 0) - COALESCE(ra.qty_returned, 0), 3) AS net_qty,
            ROUND(COALESCE(sa.revenue, 0) - COALESCE(ra.returns_amount, 0), 2) AS net_revenue,
            ROUND(COALESCE(sa.known_cost_revenue, 0), 2) AS known_cost_revenue,
            COALESCE(sa.missing_cost_rows_count, 0)::int AS missing_cost_rows_count,
            COALESCE(sa.checks_count, 0)::int AS checks_count,
            CASE
              WHEN ba.product_id IS NULL
                OR ba.external_sync_status = 'unknown'
                OR ba.physical_qty IS NULL
                OR k.metric_date > ba.anchor_date
                OR (gc.max_gap_date IS NOT NULL AND k.metric_date <= gc.max_gap_date)
                THEN false
              ELSE true
            END AS stock_confirmed,
            CASE
              WHEN ba.product_id IS NULL
                OR ba.external_sync_status = 'unknown'
                OR ba.physical_qty IS NULL
                OR k.metric_date > ba.anchor_date
                OR (gc.max_gap_date IS NOT NULL AND k.metric_date <= gc.max_gap_date)
                THEN NULL
              ELSE ROUND(ba.physical_qty - COALESCE(ss.delta_after_day_in_window, 0), 3)
            END AS end_of_day_stock,
            CASE
              WHEN COALESCE(sa.revenue, 0) > 0
                THEN LEAST(100.00, ROUND((COALESCE(sa.known_cost_revenue, 0) / sa.revenue) * 100, 2))
              WHEN COALESCE(sa.known_cost_lines, 0) > 0
                THEN 100.00
              ELSE 0.00
            END AS cost_coverage_pct,
            (aep.id IS NOT NULL) AS is_excluded_from_assortment_analytics
          FROM all_keys k
          LEFT JOIN sales_agg sa
            ON sa.metric_date = k.metric_date
           AND sa.warehouse_id = k.warehouse_id
           AND sa.product_id = k.product_id
          LEFT JOIN returns_agg ra
            ON ra.metric_date = k.metric_date
           AND ra.warehouse_id = k.warehouse_id
           AND ra.product_id = k.product_id
          LEFT JOIN balance_anchors ba
            ON ba.warehouse_id = k.warehouse_id
           AND ba.product_id = k.product_id
          LEFT JOIN gap_cutoffs gc
            ON gc.warehouse_id = k.warehouse_id
           AND gc.product_id = k.product_id
          LEFT JOIN stock_series ss
            ON ss.metric_date = k.metric_date
           AND ss.warehouse_id = k.warehouse_id
           AND ss.product_id = k.product_id
          LEFT JOIN assortment_excluded_products aep
            ON aep.id = k.product_id
        ),
        inserted AS (
          INSERT INTO analytics_daily_product_metrics (
            calc_run_id,
            metric_date,
            warehouse_id,
            product_id,
            qty_sold,
            revenue,
            discounts,
            cogs,
            gross_profit,
            qty_returned,
            returns_amount,
            net_qty,
            net_revenue,
            known_cost_revenue,
            missing_cost_rows_count,
            checks_count,
            end_of_day_stock,
            stock_confirmed,
            is_oos_day,
            is_excluded_from_assortment_analytics,
            cost_coverage_pct
          )
          SELECT
            $1,
            p.metric_date,
            p.warehouse_id,
            p.product_id,
            p.qty_sold,
            p.revenue,
            p.discounts,
            p.cogs,
            p.gross_profit,
            p.qty_returned,
            p.returns_amount,
            p.net_qty,
            p.net_revenue,
            p.known_cost_revenue,
            p.missing_cost_rows_count,
            p.checks_count,
            p.end_of_day_stock,
            p.stock_confirmed,
            CASE
              WHEN p.stock_confirmed THEN (p.end_of_day_stock = 0 AND p.qty_sold = 0)
              ELSE NULL
            END AS is_oos_day,
            p.is_excluded_from_assortment_analytics,
            p.cost_coverage_pct
          FROM prepared p
          RETURNING 1
        )
        SELECT COUNT(*)::int AS cnt FROM inserted
      `,
      [
        params.calcRunId,
        tz,
        windowStart,
        windowEnd,
        activeBaselineCompletedAt ? activeBaselineCompletedAt.toISOString() : null,
        settings.excludedAssortmentProductIds,
        settings.excludedAssortmentCategoryIds,
        settings.excludedAssortmentTagIds,
        exclSaleDocIds,
        exclSaleItemIds,
        exclReturnDocIds,
        exclReturnItemIds,
        exclStockMovementIds,
        exclStockDocPairs,
        exclStockItemPairs,
      ],
    );
    const rowsProductMetrics = Number(insertProductMetricsRes.rows[0]?.cnt ?? 0);

    // 2. Build analytics_daily_sales_metrics for this calc_run_id.
    const insertSalesMetricsRes = await client.query<{ cnt: number }>(
      `
        WITH sales_day AS (
          SELECT
            (s.sold_at AT TIME ZONE $2)::date AS metric_date,
            s.warehouse_id,
            s.channel,
            COUNT(DISTINCT s.id)::int AS checks_count,
            SUM(si.line_total) AS gross_revenue,
            SUM(si.discount_amount) AS discounts,
            SUM(si.qty) AS qty_sold,
            SUM(CASE WHEN si.unit_cost IS NOT NULL THEN si.line_total ELSE 0 END) AS known_cost_revenue,
            SUM(CASE WHEN si.unit_cost IS NOT NULL THEN si.qty * si.unit_cost ELSE 0 END) AS known_cogs_raw,
            COUNT(*) FILTER (WHERE si.unit_cost IS NOT NULL)::int AS known_cost_lines,
            COUNT(*) FILTER (WHERE si.unit_cost IS NULL)::int AS missing_cost_rows_count
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
            AND (s.sold_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
            AND NOT (s.id = ANY($5::uuid[]))
            AND NOT (si.id = ANY($6::uuid[]))
          GROUP BY 1, 2, 3
        ),
        returns_day AS (
          SELECT
            (r.returned_at AT TIME ZONE $2)::date AS metric_date,
            r.warehouse_id,
            COALESCE(orig.channel, 'retail_pos') AS channel,
            COUNT(DISTINCT r.id)::int AS returns_count,
            SUM(ri.line_total) AS returns_amount,
            SUM(ri.qty) AS qty_returned
          FROM returns r
          JOIN return_items ri ON ri.return_id = r.id
          LEFT JOIN sales orig ON orig.id = r.original_sale_id
          WHERE r.status = 'posted'
            AND r.return_type = 'customer_return'
            AND r.is_pre_cutover_test = false
            AND (r.returned_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
            AND NOT (r.id = ANY($7::uuid[]))
            AND NOT (ri.id = ANY($8::uuid[]))
          GROUP BY 1, 2, 3
        ),
        excluded_docs_day AS (
          SELECT
            metric_date,
            warehouse_id,
            channel,
            COUNT(*)::int AS excluded_documents_count
          FROM (
            SELECT
              (s.sold_at AT TIME ZONE $2)::date AS metric_date,
              s.warehouse_id,
              s.channel,
              s.id
            FROM sales s
            WHERE s.status = 'posted'
              AND s.is_pre_cutover_test = false
              AND s.id = ANY($5::uuid[])
              AND (s.sold_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
            UNION ALL
            SELECT
              (r.returned_at AT TIME ZONE $2)::date AS metric_date,
              r.warehouse_id,
              COALESCE(orig.channel, 'retail_pos') AS channel,
              r.id
            FROM returns r
            LEFT JOIN sales orig ON orig.id = r.original_sale_id
            WHERE r.status = 'posted'
              AND r.return_type = 'customer_return'
              AND r.is_pre_cutover_test = false
              AND r.id = ANY($7::uuid[])
              AND (r.returned_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
          ) x
          GROUP BY 1, 2, 3
        ),
        all_keys AS (
          SELECT metric_date, warehouse_id, channel FROM sales_day
          UNION
          SELECT metric_date, warehouse_id, channel FROM returns_day
          UNION
          SELECT metric_date, warehouse_id, channel FROM excluded_docs_day
        ),
        inserted AS (
          INSERT INTO analytics_daily_sales_metrics (
            calc_run_id,
            metric_date,
            warehouse_id,
            channel,
            checks_count,
            returns_count,
            gross_revenue,
            returns_amount,
            net_revenue,
            discounts,
            qty_sold,
            qty_returned,
            net_qty,
            avg_check,
            known_cost_revenue,
            known_cogs,
            cost_coverage_pct,
            missing_cost_rows_count,
            excluded_documents_count
          )
          SELECT
            $1,
            k.metric_date,
            k.warehouse_id,
            k.channel,
            COALESCE(sd.checks_count, 0),
            COALESCE(rd.returns_count, 0),
            ROUND(COALESCE(sd.gross_revenue, 0), 2),
            ROUND(COALESCE(rd.returns_amount, 0), 2),
            ROUND(COALESCE(sd.gross_revenue, 0) - COALESCE(rd.returns_amount, 0), 2),
            ROUND(COALESCE(sd.discounts, 0), 2),
            ROUND(COALESCE(sd.qty_sold, 0), 3),
            ROUND(COALESCE(rd.qty_returned, 0), 3),
            ROUND(COALESCE(sd.qty_sold, 0) - COALESCE(rd.qty_returned, 0), 3),
            CASE
              WHEN COALESCE(sd.checks_count, 0) > 0
                THEN ROUND(sd.gross_revenue / sd.checks_count, 2)
              ELSE NULL
            END,
            ROUND(COALESCE(sd.known_cost_revenue, 0), 2),
            CASE
              WHEN COALESCE(sd.known_cost_lines, 0) > 0
                THEN ROUND(sd.known_cogs_raw, 2)
              ELSE NULL
            END,
            CASE
              WHEN COALESCE(sd.gross_revenue, 0) > 0
                THEN LEAST(100.00, ROUND((COALESCE(sd.known_cost_revenue, 0) / sd.gross_revenue) * 100, 2))
              WHEN COALESCE(sd.known_cost_lines, 0) > 0
                THEN 100.00
              ELSE 0.00
            END,
            COALESCE(sd.missing_cost_rows_count, 0),
            COALESCE(ed.excluded_documents_count, 0)
          FROM all_keys k
          LEFT JOIN sales_day sd
            ON sd.metric_date = k.metric_date
           AND sd.warehouse_id = k.warehouse_id
           AND sd.channel = k.channel
          LEFT JOIN returns_day rd
            ON rd.metric_date = k.metric_date
           AND rd.warehouse_id = k.warehouse_id
           AND rd.channel = k.channel
          LEFT JOIN excluded_docs_day ed
            ON ed.metric_date = k.metric_date
           AND ed.warehouse_id = k.warehouse_id
           AND ed.channel = k.channel
          RETURNING 1
        )
        SELECT COUNT(*)::int AS cnt FROM inserted
      `,
      [
        params.calcRunId,
        tz,
        windowStart,
        windowEnd,
        exclSaleDocIds,
        exclSaleItemIds,
        exclReturnDocIds,
        exclReturnItemIds,
      ],
    );
    const rowsSalesMetrics = Number(insertSalesMetricsRes.rows[0]?.cnt ?? 0);

    // 3. Aggregate run-level quality metadata from built rows.
    const metaRes = await client.query<{
      missing_cost_rows: number;
      gross_rev: string;
      known_cost_rev: string;
      days_count: number;
      stock_confirmed_rows: number;
      stock_unconfirmed_rows: number;
      assortment_excluded_rows: number;
    }>(
      `
        SELECT
          COALESCE(SUM(missing_cost_rows_count), 0)::int AS missing_cost_rows,
          COALESCE(SUM(revenue), 0)::text AS gross_rev,
          COALESCE(SUM(known_cost_revenue), 0)::text AS known_cost_rev,
          COUNT(DISTINCT metric_date)::int AS days_count,
          COUNT(*) FILTER (WHERE stock_confirmed = true)::int AS stock_confirmed_rows,
          COUNT(*) FILTER (WHERE stock_confirmed = false)::int AS stock_unconfirmed_rows,
          COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = true)::int AS assortment_excluded_rows
        FROM analytics_daily_product_metrics
        WHERE calc_run_id = $1
      `,
      [params.calcRunId],
    );

    const meta = metaRes.rows[0];
    const missingCostRowsCount = Number(meta?.missing_cost_rows ?? 0);
    const grossRevNum = Number(meta?.gross_rev ?? 0);
    const knownCostRevNum = Number(meta?.known_cost_rev ?? 0);
    const historyDaysAvailable = Number(meta?.days_count ?? 0);
    const completenessPct =
      grossRevNum > 0
        ? Math.min(100, Math.round((knownCostRevNum / grossRevNum) * 10000) / 100)
        : 0;
    const reliabilityStatus: AnalyticsReliabilityStatus =
      historyDaysAvailable === 0
        ? 'insufficient_data'
        : missingCostRowsCount > 0 || openDiscrepanciesCount > 0
          ? 'partial_history'
          : 'reliable';

    // 4. Atomic compare-and-swap publication under advisory transaction lock.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('analytics_publish:daily_sales', 0))`,
    );

    const currentPublishedRes = await client.query<{ id: string; request_seq: string }>(
      `
        SELECT id, request_seq::text
        FROM analytics_calc_runs
        WHERE metric_family = 'daily_sales'
          AND is_published = true
        LIMIT 1
        FOR UPDATE
      `,
    );
    const currentPublished = currentPublishedRes.rows[0];
    const shouldPublish =
      !currentPublished || currentRequestSeq >= Number(currentPublished.request_seq);

    let limitationsNote: string | null = null;
    if (!shouldPublish) {
      limitationsNote = `superseded_before_publish: superseded by newer published run ${currentPublished.id} (request_seq=${currentPublished.request_seq})`;
    } else if (openDiscrepanciesCount > 0 || missingCostRowsCount > 0) {
      limitationsNote =
        'Режим partial_history: часть строк продаж без unit_cost (не заменяется на 0) и/или имеются открытые расхождения movement_chain_gap (остаток помечен stock_confirmed=false).';
    }

    if (shouldPublish && currentPublished && currentPublished.id !== params.calcRunId) {
      await client.query(
        `
          UPDATE analytics_calc_runs
          SET is_published = false
          WHERE id = $1
        `,
        [currentPublished.id],
      );
    }

    const finalParamsSnapshot = {
      formulaVersion: settings.formulaVersion,
      storeTimezone: tz,
      windowStart,
      windowEnd,
      activeBaselineId,
      activeBaselineCompletedAt: activeBaselineCompletedAt
        ? activeBaselineCompletedAt.toISOString()
        : null,
      excludedAssortmentCategoryIds: settings.excludedAssortmentCategoryIds,
      excludedAssortmentTagIds: settings.excludedAssortmentTagIds,
      excludedAssortmentProductIds: settings.excludedAssortmentProductIds,
      variantA: 'services_retained_in_daily_marts_flagged_for_assortment',
      stockSeriesMode: 'active_activity_days_backward_from_baseline_stop_at_gap',
      stockConfirmedRows: Number(meta?.stock_confirmed_rows ?? 0),
      stockUnconfirmedRows: Number(meta?.stock_unconfirmed_rows ?? 0),
      assortmentExcludedRows: Number(meta?.assortment_excluded_rows ?? 0),
    };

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
          rows_sales_metrics = $14,
          limitations_note = $15,
          status = 'completed',
          is_published = $16,
          published_at = CASE WHEN $16 THEN now() ELSE NULL END,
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
        JSON.stringify(finalParamsSnapshot),
        JSON.stringify(exclusionsApplied),
        historyDaysAvailable,
        completenessPct.toFixed(2),
        reliabilityStatus,
        missingCostRowsCount,
        openDiscrepanciesCount,
        rowsProductMetrics,
        rowsSalesMetrics,
        limitationsNote,
        shouldPublish,
      ],
    );

    await client.query('COMMIT');

    return {
      run: mapCalcRunRow(finalizedRes.rows[0] as Record<string, unknown>),
      published: shouldPublish,
      superseded: !shouldPublish,
      rowsProductMetrics,
      rowsSalesMetrics,
      windowStart,
      windowEnd,
      missingCostRowsCount,
      openDiscrepanciesCount,
      exclusionsAppliedCount: exclusionsApplied.length,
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
