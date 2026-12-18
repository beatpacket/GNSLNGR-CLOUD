import type {
  BackgroundJobItem,
  BackgroundJobStatus,
  ImportProcessingStatus,
  IntegrationCursorItem,
  IntegrationFailedImportSummary,
  IntegrationImportResultItem,
  IntegrationImportResultsQueryInput,
  IntegrationImportStatusBreakdown,
  IntegrationImportWarningGroup,
  IntegrationJobsQueryInput,
  IntegrationSyncRunItem,
  IntegrationSyncRunsQueryInput,
  SyncRunStatus,
} from '../../../shared/index.ts';
import { pool } from '../infrastructure/database/pool.ts';

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function readNum(obj: Record<string, unknown> | null, key: string): number | null {
  if (!obj) return null;
  const val = obj[key];
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function readBool(obj: Record<string, unknown> | null, key: string): boolean | null {
  if (!obj) return null;
  const val = obj[key];
  if (typeof val === 'boolean') return val;
  return null;
}

function readStr(obj: Record<string, unknown> | null, key: string): string | null {
  if (!obj) return null;
  const val = obj[key];
  return typeof val === 'string' && val.trim().length > 0 ? val : null;
}

export interface IntegrationsOverviewRaw {
  rawRecordsTotal: number;
  rawByEntityType: Array<{ entityType: string; count: number }>;
  syncRunsTotal: number;
  syncRunsCompleted: number;
  syncRunsPartialError: number;
  syncRunsFailed: number;
  syncRunsRunning: number;
  lastSyncRunAt: string | null;
  importResultsTotal: number;
  importByStatus: IntegrationImportStatusBreakdown[];
  warningGroups: IntegrationImportWarningGroup[];
  failedItems: IntegrationFailedImportSummary[];
  cursors: IntegrationCursorItem[];
  jobsByType: Array<{
    jobType: string;
    status: BackgroundJobStatus;
    count: number;
    lastFinishedAt: string | null;
  }>;
  mediaFilesCount: number;
  productImagesTotal: number;
  productImagesByStatus: Array<{
    status: 'pending' | 'synced' | 'failed' | 'local_only';
    count: number;
  }>;
  inventoryDiscrepancies: {
    openTotal: number;
    openChainGaps: number;
    openBalanceMismatches: number;
    lastReconciliationAt: string | null;
  };
  dataQualityCounts: {
    anonymousSalesCount: number;
    totalSalesCount: number;
    genericSupplierReceiptsCount: number;
    totalReceiptsCount: number;
    allowlistSkippedCount: number;
  };
}

export async function getIntegrationsOverviewRawRepo(): Promise<IntegrationsOverviewRaw> {
  const [
    rawByTypeRes,
    syncRunsAggRes,
    importStatusRes,
    warningGroupsRes,
    failedItemsRes,
    cursorsRes,
    jobsByTypeRes,
    mediaRes,
    imagesRes,
    discrepanciesRes,
    dataQualityRes,
  ] = await Promise.all([
    pool.query<{ entity_type: string; cnt: number }>(`
      SELECT entity_type, count(*)::int AS cnt
      FROM cloudshop_raw_records
      GROUP BY entity_type
      ORDER BY cnt DESC, entity_type ASC
    `),
    pool.query<{
      total: number;
      completed: number;
      partial_error: number;
      failed: number;
      running: number;
      last_run_at: Date | string | null;
    }>(`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE status = 'completed')::int AS completed,
        count(*) FILTER (WHERE status = 'partial_error')::int AS partial_error,
        count(*) FILTER (WHERE status = 'failed')::int AS failed,
        count(*) FILTER (WHERE status = 'running')::int AS running,
        MAX(COALESCE(finished_at, started_at)) AS last_run_at
      FROM sync_runs
      WHERE integration = 'cloudshop'
    `),
    pool.query<{ processing_status: ImportProcessingStatus; cnt: number }>(`
      SELECT processing_status, count(*)::int AS cnt
      FROM cloudshop_import_results
      GROUP BY processing_status
      ORDER BY cnt DESC
    `),
    pool.query<{ entity_type: string; error_code: string | null; cnt: number }>(`
      SELECT
        r.entity_type,
        ir.error_code,
        count(*)::int AS cnt
      FROM cloudshop_import_results ir
      JOIN cloudshop_raw_records r ON r.id = ir.raw_record_id
      WHERE ir.processing_status = 'warning'
      GROUP BY r.entity_type, ir.error_code
      ORDER BY cnt DESC, r.entity_type ASC
    `),
    pool.query<{
      id: string;
      entity_type: string;
      external_id: string;
      error_code: string | null;
      error_message: string | null;
      processed_at: Date | string;
    }>(`
      SELECT
        ir.id,
        r.entity_type,
        r.external_id,
        ir.error_code,
        ir.error_message,
        ir.processed_at
      FROM cloudshop_import_results ir
      JOIN cloudshop_raw_records r ON r.id = ir.raw_record_id
      WHERE ir.processing_status = 'failed'
      ORDER BY ir.processed_at DESC
      LIMIT 25
    `),
    pool.query<{
      stream_name: string;
      last_synced_at: Date | string | null;
      history_backfill_until: Date | string | null;
      cursor_meta: Record<string, unknown> | null;
      updated_at: Date | string;
    }>(`
      SELECT
        stream_name,
        last_synced_at,
        history_backfill_until,
        cursor_meta,
        updated_at
      FROM sync_cursors
      WHERE integration = 'cloudshop'
      ORDER BY stream_name ASC
    `),
    pool.query<{
      job_type: string;
      status: BackgroundJobStatus;
      cnt: number;
      last_finished_at: Date | string | null;
    }>(`
      SELECT
        job_type,
        status,
        count(*)::int AS cnt,
        MAX(finished_at) AS last_finished_at
      FROM background_jobs
      GROUP BY job_type, status
      ORDER BY cnt DESC, job_type ASC
    `),
    pool.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM media_files`),
    pool.query<{ mirror_status: 'pending' | 'synced' | 'failed' | 'local_only'; cnt: number }>(`
      SELECT mirror_status, count(*)::int AS cnt
      FROM product_images
      GROUP BY mirror_status
      ORDER BY cnt DESC
    `),
    pool.query<{
      open_total: number;
      open_chain_gaps: number;
      open_balance_mismatches: number;
      last_reconcile_at: Date | string | null;
    }>(`
      SELECT
        (SELECT count(*)::int FROM inventory_discrepancies WHERE status = 'open') AS open_total,
        (
          SELECT count(*)::int
          FROM inventory_discrepancies
          WHERE status = 'open' AND probable_cause = 'movement_chain_gap'
        ) AS open_chain_gaps,
        (
          SELECT count(*)::int
          FROM inventory_discrepancies
          WHERE status = 'open' AND probable_cause = 'physical_vs_ledger_mismatch'
        ) AS open_balance_mismatches,
        (
          SELECT MAX(finished_at)
          FROM background_jobs
          WHERE job_type = 'cloudshop.normalize.reconcile_ledger' AND status = 'completed'
        ) AS last_reconcile_at
    `),
    pool.query<{
      anonymous_sales: number;
      total_sales: number;
      generic_receipts: number;
      total_receipts: number;
      allowlist_skipped: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM sales WHERE customer_id IS NULL) AS anonymous_sales,
        (SELECT count(*)::int FROM sales) AS total_sales,
        (
          SELECT count(*)::int
          FROM purchase_receipts pr
          JOIN suppliers s ON s.id = pr.supplier_id
          WHERE s.external_id = '5d29ab510bd70c0fae06f8ec'
             OR (s.source = 'cloudshop' AND lower(btrim(s.name)) = 'поставщик')
        ) AS generic_receipts,
        (SELECT count(*)::int FROM purchase_receipts) AS total_receipts,
        (
          SELECT count(*)::int
          FROM cloudshop_import_results
          WHERE error_code = 'warehouse_not_in_allowlist'
        ) AS allowlist_skipped
    `),
  ]);

  const rawByEntityType = rawByTypeRes.rows.map((r) => ({
    entityType: r.entity_type,
    count: Number(r.cnt),
  }));
  const rawRecordsTotal = rawByEntityType.reduce((acc, item) => acc + item.count, 0);

  const importByStatus: IntegrationImportStatusBreakdown[] = importStatusRes.rows.map((r) => ({
    status: r.processing_status,
    count: Number(r.cnt),
  }));
  const importResultsTotal = importByStatus.reduce((acc, item) => acc + item.count, 0);

  const cursors: IntegrationCursorItem[] = cursorsRes.rows.map((row) => {
    const meta =
      row.cursor_meta && typeof row.cursor_meta === 'object' && !Array.isArray(row.cursor_meta)
        ? row.cursor_meta
        : null;
    const isNormalize = row.stream_name.startsWith('normalize_');
    return {
      streamName: row.stream_name,
      category: isNormalize ? 'normalize' : 'ingest',
      lastSyncedAt: toNullableIso(row.last_synced_at),
      historyBackfillUntil: toNullableIso(row.history_backfill_until),
      paginationCompleted: readBool(meta, 'paginationCompleted'),
      normalizerVersion: readStr(meta, 'normalizerVersion'),
      recordsFetched: readNum(meta, 'recordsFetched'),
      recordsInserted: readNum(meta, 'recordsInserted'),
      recordsUnchanged: readNum(meta, 'recordsUnchanged'),
      recordsFailed: readNum(meta, 'recordsFailed'),
      totalProcessed: readNum(meta, 'totalProcessed'),
      totalWarnings: readNum(meta, 'totalWarnings'),
      totalFailed: readNum(meta, 'totalFailed'),
      totalSkipped: readNum(meta, 'totalSkipped'),
      updatedAt: toIso(row.updated_at),
    };
  });

  const productImagesByStatus = imagesRes.rows.map((r) => ({
    status: r.mirror_status,
    count: Number(r.cnt),
  }));
  const productImagesTotal = productImagesByStatus.reduce((acc, item) => acc + item.count, 0);

  const sr = syncRunsAggRes.rows[0];
  const disc = discrepanciesRes.rows[0];
  const dq = dataQualityRes.rows[0];

  return {
    rawRecordsTotal,
    rawByEntityType,
    syncRunsTotal: Number(sr?.total ?? 0),
    syncRunsCompleted: Number(sr?.completed ?? 0),
    syncRunsPartialError: Number(sr?.partial_error ?? 0),
    syncRunsFailed: Number(sr?.failed ?? 0),
    syncRunsRunning: Number(sr?.running ?? 0),
    lastSyncRunAt: toNullableIso(sr?.last_run_at),
    importResultsTotal,
    importByStatus,
    warningGroups: warningGroupsRes.rows.map((w) => ({
      entityType: w.entity_type,
      errorCode: w.error_code,
      count: Number(w.cnt),
    })),
    failedItems: failedItemsRes.rows.map((f) => ({
      id: f.id,
      entityType: f.entity_type,
      externalId: f.external_id,
      errorCode: f.error_code,
      errorMessage: f.error_message,
      processedAt: toIso(f.processed_at),
    })),
    cursors,
    jobsByType: jobsByTypeRes.rows.map((j) => ({
      jobType: j.job_type,
      status: j.status,
      count: Number(j.cnt),
      lastFinishedAt: toNullableIso(j.last_finished_at),
    })),
    mediaFilesCount: Number(mediaRes.rows[0]?.cnt ?? 0),
    productImagesTotal,
    productImagesByStatus,
    inventoryDiscrepancies: {
      openTotal: Number(disc?.open_total ?? 0),
      openChainGaps: Number(disc?.open_chain_gaps ?? 0),
      openBalanceMismatches: Number(disc?.open_balance_mismatches ?? 0),
      lastReconciliationAt: toNullableIso(disc?.last_reconcile_at),
    },
    dataQualityCounts: {
      anonymousSalesCount: Number(dq?.anonymous_sales ?? 0),
      totalSalesCount: Number(dq?.total_sales ?? 0),
      genericSupplierReceiptsCount: Number(dq?.generic_receipts ?? 0),
      totalReceiptsCount: Number(dq?.total_receipts ?? 0),
      allowlistSkippedCount: Number(dq?.allowlist_skipped ?? 0),
    },
  };
}

export async function listIntegrationSyncRunsRepo(
  query: IntegrationSyncRunsQueryInput,
): Promise<{
  items: IntegrationSyncRunItem[];
  total: number;
  availableSyncTypes: string[];
}> {
  const conditions: string[] = [`integration = 'cloudshop'`];
  const params: unknown[] = [];

  if (query.status !== 'all') {
    params.push(query.status);
    conditions.push(`status = $${params.length}`);
  }
  if (query.syncType) {
    params.push(query.syncType);
    conditions.push(`sync_type = $${params.length}`);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;
  const offset = (query.page - 1) * query.pageSize;

  const [countRes, typesRes, rowsRes] = await Promise.all([
    pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM sync_runs ${whereClause}`,
      params,
    ),
    pool.query<{ sync_type: string }>(
      `SELECT DISTINCT sync_type FROM sync_runs WHERE integration = 'cloudshop' ORDER BY sync_type ASC`,
    ),
    pool.query<{
      id: string;
      integration: string;
      sync_type: string;
      status: SyncRunStatus;
      period_start: Date | string | null;
      period_end: Date | string | null;
      records_fetched: number;
      records_upserted: number;
      records_failed: number;
      error_summary: string | null;
      started_at: Date | string;
      finished_at: Date | string | null;
    }>(
      `
        SELECT
          id,
          integration,
          sync_type,
          status,
          period_start,
          period_end,
          records_fetched,
          records_upserted,
          records_failed,
          error_summary,
          started_at,
          finished_at
        FROM sync_runs
        ${whereClause}
        ORDER BY started_at DESC, id DESC
        LIMIT $${params.length + 1}
        OFFSET $${params.length + 2}
      `,
      [...params, query.pageSize, offset],
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total ?? 0),
    availableSyncTypes: typesRes.rows.map((r) => r.sync_type),
    items: rowsRes.rows.map((row) => ({
      id: row.id,
      integration: row.integration,
      syncType: row.sync_type,
      status: row.status,
      periodStart: toNullableIso(row.period_start),
      periodEnd: toNullableIso(row.period_end),
      recordsFetched: Number(row.records_fetched ?? 0),
      recordsUpserted: Number(row.records_upserted ?? 0),
      recordsFailed: Number(row.records_failed ?? 0),
      errorSummary: row.error_summary,
      startedAt: toIso(row.started_at),
      finishedAt: toNullableIso(row.finished_at),
    })),
  };
}

export async function listIntegrationImportResultsRepo(
  query: IntegrationImportResultsQueryInput,
): Promise<{
  items: IntegrationImportResultItem[];
  total: number;
  availableEntityTypes: string[];
}> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.status !== 'all') {
    params.push(query.status);
    conditions.push(`ir.processing_status = $${params.length}`);
  }
  if (query.entityType) {
    params.push(query.entityType);
    conditions.push(`r.entity_type = $${params.length}`);
  }
  if (query.q) {
    params.push(`%${escapeLike(query.q)}%`);
    const pIdx = params.length;
    conditions.push(`(
      r.external_id ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(ir.error_code, '') ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(ir.error_message, '') ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(ir.target_entity_type, '') ILIKE $${pIdx} ESCAPE '\\'
    )`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (query.page - 1) * query.pageSize;

  const [countRes, typesRes, rowsRes] = await Promise.all([
    pool.query<{ total: number }>(
      `
        SELECT count(*)::int AS total
        FROM cloudshop_import_results ir
        JOIN cloudshop_raw_records r ON r.id = ir.raw_record_id
        ${whereClause}
      `,
      params,
    ),
    pool.query<{ entity_type: string }>(
      `
        SELECT DISTINCT r.entity_type
        FROM cloudshop_import_results ir
        JOIN cloudshop_raw_records r ON r.id = ir.raw_record_id
        ORDER BY r.entity_type ASC
      `,
    ),
    pool.query<{
      id: string;
      raw_record_id: string;
      sync_run_id: string | null;
      entity_type: string;
      external_id: string;
      target_entity_type: string | null;
      target_entity_id: string | null;
      processing_status: ImportProcessingStatus;
      error_code: string | null;
      error_message: string | null;
      warnings: unknown;
      processed_at: Date | string;
    }>(
      `
        SELECT
          ir.id,
          ir.raw_record_id,
          ir.sync_run_id,
          r.entity_type,
          r.external_id,
          ir.target_entity_type,
          ir.target_entity_id,
          ir.processing_status,
          ir.error_code,
          ir.error_message,
          ir.warnings,
          ir.processed_at
        FROM cloudshop_import_results ir
        JOIN cloudshop_raw_records r ON r.id = ir.raw_record_id
        ${whereClause}
        ORDER BY
          CASE ir.processing_status
            WHEN 'failed' THEN 0
            WHEN 'warning' THEN 1
            WHEN 'processed' THEN 2
            ELSE 3
          END ASC,
          ir.processed_at DESC,
          ir.id DESC
        LIMIT $${params.length + 1}
        OFFSET $${params.length + 2}
      `,
      [...params, query.pageSize, offset],
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total ?? 0),
    availableEntityTypes: typesRes.rows.map((r) => r.entity_type),
    items: rowsRes.rows.map((row) => ({
      id: row.id,
      rawRecordId: row.raw_record_id,
      syncRunId: row.sync_run_id,
      entityType: row.entity_type,
      externalId: row.external_id,
      targetEntityType: row.target_entity_type,
      targetEntityId: row.target_entity_id,
      processingStatus: row.processing_status,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      warnings: row.warnings,
      processedAt: toIso(row.processed_at),
    })),
  };
}

export async function listIntegrationJobsRepo(
  query: IntegrationJobsQueryInput,
): Promise<{
  items: BackgroundJobItem[];
  total: number;
  availableJobTypes: string[];
}> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.status !== 'all') {
    params.push(query.status);
    conditions.push(`status = $${params.length}`);
  }
  if (query.jobType) {
    params.push(query.jobType);
    conditions.push(`job_type = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (query.page - 1) * query.pageSize;

  const [countRes, typesRes, rowsRes] = await Promise.all([
    pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM background_jobs ${whereClause}`,
      params,
    ),
    pool.query<{ job_type: string }>(
      `SELECT DISTINCT job_type FROM background_jobs ORDER BY job_type ASC`,
    ),
    pool.query<{
      id: string;
      job_type: string;
      dedup_key: string | null;
      status: BackgroundJobStatus;
      priority: number;
      attempts: number;
      max_attempts: number;
      run_after: Date | string;
      locked_by: string | null;
      started_at: Date | string | null;
      finished_at: Date | string | null;
      last_error: string | null;
      result: unknown;
      created_at: Date | string;
    }>(
      `
        SELECT
          id,
          job_type,
          dedup_key,
          status,
          priority,
          attempts,
          max_attempts,
          run_after,
          locked_by,
          started_at,
          finished_at,
          last_error,
          result,
          created_at
        FROM background_jobs
        ${whereClause}
        ORDER BY COALESCE(finished_at, started_at, created_at) DESC, id DESC
        LIMIT $${params.length + 1}
        OFFSET $${params.length + 2}
      `,
      [...params, query.pageSize, offset],
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total ?? 0),
    availableJobTypes: typesRes.rows.map((r) => r.job_type),
    items: rowsRes.rows.map((row) => ({
      id: row.id,
      jobType: row.job_type,
      dedupKey: row.dedup_key,
      status: row.status,
      priority: Number(row.priority ?? 0),
      attempts: Number(row.attempts ?? 0),
      maxAttempts: Number(row.max_attempts ?? 0),
      runAfter: toIso(row.run_after),
      lockedBy: row.locked_by,
      startedAt: toNullableIso(row.started_at),
      finishedAt: toNullableIso(row.finished_at),
      lastError: row.last_error,
      result: row.result,
      createdAt: toIso(row.created_at),
    })),
  };
}
