import type { AnalyticsCalcRunDto, AnalyticsMetricFamily, AnalyticsReliabilityStatus } from '../../../shared/analytics.ts';
import {
  BASKET_COMPATIBILITY_DISCLAIMER,
  BASKET_RELATION_NATURE,
  type DemandPattern,
  type DemandSegment,
  type ProductStrategicRoleHistoryItemDto,
  type StrategicRole,
  type StrategicRoleChangeSource,
  type XyzClass,
  type XyzReason,
} from '../../../shared/analytics-stage2b42.ts';
import {
  STOCK_HEALTH_LABELS_RU,
  type StockHealthReasonCode,
  type StockHealthStatus,
} from '../../../shared/analytics-stage2b43.ts';
import { ESTIMATED_MARGIN_TAG } from '../../../shared/analytics-stage2b44.ts';
import type {
  ForecastModel,
  ModelAlternativeDto,
  RecommendationCard7PointDto,
  RecommendationType,
  RopScenarioDto,
  ServiceLevelQuantile,
} from '../../../shared/analytics-stage2b45.ts';
import type {
  AnalyticalInvariantDto,
  AnalyticsMethodologyStatusResponse,
  AnalyticsProductBreakdownResponse,
  AnalyticsReconciliationResponse,
  BacktestBenchmarkRowDto,
  ExcludedAssortmentNamedEntryDto,
  HistoricalLimitationDto,
  NsiDimensionDto,
  ProductBreakdownBasketCompanionDto,
  ProductBreakdownForecastEntryDto,
  ProductBreakdownMonthlyPointDto,
  ProductBreakdownWarehouseBalanceDto,
  ReconciliationCheckDto,
  ReconciliationCheckStatus,
  UiReliabilityGlossaryItemDto,
} from '../../../shared/analytics-stage2b47.ts';
import { DEFAULT_ROLE_PERMISSIONS } from '../../../shared/rbac.ts';
import { pool } from '../infrastructure/database/pool.ts';
import { DEFAULT_STORE_TIMEZONE, getLatestPublishedCalcRun } from './analytics.repository.ts';
import { listProductStrategicRoleHistory } from './analytics-stage2b42.repository.ts';
import { queryUnmetDemandEntries } from './missed-demand.repository.ts';
import { canViewInventoryCostPrices } from '../services/analytics-stage2b42.service.ts';

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function toStrOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function fmtMoney(num: number): string {
  return num.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₽';
}

function fmtQty(num: number): string {
  return num.toLocaleString('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

function fmtInt(num: number): string {
  return num.toLocaleString('ru-RU');
}

function fmtPct(num: number | null): string {
  if (num === null || !Number.isFinite(num)) return 'н/д';
  return `${num.toFixed(2)}%`;
}

export async function queryReconciliationReport(params: {
  includeExcluded: boolean;
  dailyRun: AnalyticsCalcRunDto | null;
  assortmentRun?: AnalyticsCalcRunDto | null;
  rfmRun: AnalyticsCalcRunDto | null;
  forecastRun?: AnalyticsCalcRunDto | null;
}): Promise<AnalyticsReconciliationResponse> {
  const checkedAtIso = new Date().toISOString();
  const tz = params.dailyRun?.storeTimezone || DEFAULT_STORE_TIMEZONE;

  // Fetch active exclusions upfront so we apply the exact same exclusion logic as daily_sales
  const exclRes = await pool.query<{
    id: string;
    exclusion_level: string;
    entity_type: string;
    stock_movement_id: string | null;
    document_item_id: string | null;
    document_id: string | null;
  }>(
    `
      SELECT
        id,
        exclusion_level,
        entity_type,
        stock_movement_id::text,
        document_item_id::text,
        document_id::text
      FROM analytics_excluded_documents
      WHERE is_active = true
    `,
  );

  const activeExclusionsCount = exclRes.rows.length;
  const exclSaleDocIds: string[] = [];
  const exclSaleItemIds: string[] = [];
  const exclReturnDocIds: string[] = [];
  const exclReturnItemIds: string[] = [];
  const exclMovementIds: string[] = [];

  for (const row of exclRes.rows) {
    if (row.exclusion_level === 'document' && row.entity_type === 'sale' && row.document_id) {
      exclSaleDocIds.push(row.document_id);
    } else if (
      row.exclusion_level === 'document_item' &&
      row.entity_type === 'sale_item' &&
      row.document_item_id
    ) {
      exclSaleItemIds.push(row.document_item_id);
    } else if (
      row.exclusion_level === 'document' &&
      row.entity_type === 'return' &&
      row.document_id
    ) {
      exclReturnDocIds.push(row.document_id);
    } else if (
      row.exclusion_level === 'document_item' &&
      row.entity_type === 'return_item' &&
      row.document_item_id
    ) {
      exclReturnItemIds.push(row.document_item_id);
    } else if (
      row.exclusion_level === 'stock_movement' &&
      row.entity_type === 'stock_movement' &&
      row.stock_movement_id
    ) {
      exclMovementIds.push(row.stock_movement_id);
    }
  }

  // Run the 6 verification query groups in two moderate batches so we don't saturate pool max=10 on cold connect
  const [
    rawCoverageRes,
    erpDocsRes,
    salesHeaderLinesRes,
    primaryNetRes,
    dailyMartRes,
  ] = await Promise.all([
    pool.query<{
      raw_total: string;
      processed_cnt: string;
      warning_no_err_cnt: string;
      skipped_return_sale_cnt: string;
      warning_outside_allowlist_cnt: string;
      failed_not_found_cnt: string;
      other_cnt: string;
    }>(`
      WITH latest_imp AS (
        SELECT DISTINCT ON (cir.raw_record_id)
          cir.raw_record_id,
          cir.processing_status,
          cir.error_code
        FROM cloudshop_import_results cir
        ORDER BY cir.raw_record_id, cir.processed_at DESC
      )
      SELECT
        count(*)::text AS raw_total,
        count(*) FILTER (WHERE li.processing_status = 'processed')::text AS processed_cnt,
        count(*) FILTER (WHERE li.processing_status = 'warning' AND li.error_code IS NULL)::text AS warning_no_err_cnt,
        count(*) FILTER (WHERE li.processing_status = 'skipped_unchanged' AND li.error_code = 'return_sale_in_sales_stream')::text AS skipped_return_sale_cnt,
        count(*) FILTER (WHERE li.processing_status = 'warning' AND li.error_code = 'warehouse_not_in_allowlist')::text AS warning_outside_allowlist_cnt,
        count(*) FILTER (WHERE li.processing_status = 'failed' AND li.error_code = 'product_not_found')::text AS failed_not_found_cnt,
        count(*) FILTER (
          WHERE li.raw_record_id IS NULL
             OR NOT (
               li.processing_status = 'processed'
               OR (li.processing_status = 'warning' AND li.error_code IS NULL)
               OR (li.processing_status = 'skipped_unchanged' AND li.error_code = 'return_sale_in_sales_stream')
               OR (li.processing_status = 'warning' AND li.error_code = 'warehouse_not_in_allowlist')
               OR (li.processing_status = 'failed' AND li.error_code = 'product_not_found')
             )
        )::text AS other_cnt
      FROM cloudshop_raw_records cr
      LEFT JOIN latest_imp li ON li.raw_record_id = cr.id
      WHERE cr.entity_type IN ('sale', 'purchase', 'return_sale', 'return_purchase', 'stock_change')
    `),
    pool.query<{
      sales_cnt: string;
      purchases_cnt: string;
      returns_cnt: string;
      adjustments_cnt: string;
    }>(`
      SELECT
        (SELECT count(*) FROM sales WHERE source = 'cloudshop')::text AS sales_cnt,
        (SELECT count(*) FROM purchase_receipts WHERE source = 'cloudshop')::text AS purchases_cnt,
        (SELECT count(*) FROM returns WHERE source = 'cloudshop')::text AS returns_cnt,
        (SELECT count(*) FROM stock_adjustments WHERE source = 'cloudshop')::text AS adjustments_cnt
    `),
    pool.query<{
      all_headers_sum: string;
      all_lines_sum: string;
      all_diff: string;
      std_headers_sum: string;
      std_lines_sum: string;
      std_diff: string;
      mismatched_docs_all: string;
      mismatched_docs_std: string;
      sale_7274_delta: string | null;
      sale_20095_delta: string | null;
    }>(
      `
        WITH per_sale AS (
          SELECT
            s.id,
            s.sale_number,
            s.external_id,
            s.total_amount::numeric AS header_sum,
            COALESCE(SUM(si.line_total) FILTER (
              WHERE NOT (si.id = ANY($2::uuid[]))
            ), 0)::numeric AS lines_sum_std,
            COALESCE(SUM(si.line_total), 0)::numeric AS lines_sum_all,
            (s.id = ANY($1::uuid[])) AS is_doc_excluded
          FROM sales s
          LEFT JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
          GROUP BY s.id, s.sale_number, s.external_id, s.total_amount
        )
        SELECT
          COALESCE(SUM(header_sum), 0)::text AS all_headers_sum,
          COALESCE(SUM(lines_sum_all), 0)::text AS all_lines_sum,
          COALESCE(SUM(header_sum - lines_sum_all), 0)::text AS all_diff,
          COALESCE(SUM(CASE WHEN NOT is_doc_excluded THEN header_sum ELSE 0 END), 0)::text AS std_headers_sum,
          COALESCE(SUM(CASE WHEN NOT is_doc_excluded THEN lines_sum_std ELSE 0 END), 0)::text AS std_lines_sum,
          COALESCE(SUM(CASE WHEN NOT is_doc_excluded THEN header_sum - lines_sum_std ELSE 0 END), 0)::text AS std_diff,
          count(*) FILTER (WHERE abs(header_sum - lines_sum_all) > 0.001)::text AS mismatched_docs_all,
          count(*) FILTER (WHERE NOT is_doc_excluded AND abs(header_sum - lines_sum_std) > 0.001)::text AS mismatched_docs_std,
          MAX(CASE WHEN external_id = '5ddffe5b0bd70c1ce45322d8' OR sale_number LIKE '%7274' THEN (header_sum - lines_sum_all)::text ELSE NULL END) AS sale_7274_delta,
          MAX(CASE WHEN external_id = '635e149dff23120e5b5ecad9' OR sale_number LIKE '%20095' THEN (header_sum - lines_sum_all)::text ELSE NULL END) AS sale_20095_delta
        FROM per_sale
      `,
      [exclSaleDocIds, exclSaleItemIds],
    ),
    pool.query<{
      gross_sales_std: string;
      returns_std: string;
      net_revenue_std: string;
      gross_sales_all: string;
      returns_all: string;
      net_revenue_all: string;
    }>(
      `
        WITH s_totals AS (
          SELECT
            COALESCE(SUM(si.line_total), 0) AS all_sales,
            COALESCE(SUM(si.line_total) FILTER (
              WHERE NOT (s.id = ANY($1::uuid[]))
                AND NOT (si.id = ANY($2::uuid[]))
            ), 0) AS std_sales
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
        ),
        r_totals AS (
          SELECT
            COALESCE(SUM(ri.line_total), 0) AS all_returns,
            COALESCE(SUM(ri.line_total) FILTER (
              WHERE NOT (r.id = ANY($3::uuid[]))
                AND NOT (ri.id = ANY($4::uuid[]))
            ), 0) AS std_returns
          FROM returns r
          JOIN return_items ri ON ri.return_id = r.id
          WHERE r.status = 'posted'
            AND r.return_type = 'customer_return'
            AND r.is_pre_cutover_test = false
        )
        SELECT
          s_totals.std_sales::text AS gross_sales_std,
          r_totals.std_returns::text AS returns_std,
          (s_totals.std_sales - r_totals.std_returns)::text AS net_revenue_std,
          s_totals.all_sales::text AS gross_sales_all,
          r_totals.all_returns::text AS returns_all,
          (s_totals.all_sales - r_totals.all_returns)::text AS net_revenue_all
        FROM s_totals, r_totals
      `,
      [exclSaleDocIds, exclSaleItemIds, exclReturnDocIds, exclReturnItemIds],
    ),
    params.dailyRun
      ? pool.query<{
          sales_mart_net: string;
          product_mart_net_all: string;
          product_mart_net_merchandise: string;
          product_mart_net_services: string;
        }>(
          `
            SELECT
              (SELECT COALESCE(SUM(net_revenue), 0) FROM analytics_daily_sales_metrics WHERE calc_run_id = $1::uuid)::text AS sales_mart_net,
              (SELECT COALESCE(SUM(net_revenue), 0) FROM analytics_daily_product_metrics WHERE calc_run_id = $1::uuid)::text AS product_mart_net_all,
              (SELECT COALESCE(SUM(net_revenue), 0) FROM analytics_daily_product_metrics WHERE calc_run_id = $1::uuid AND is_excluded_from_assortment_analytics = false)::text AS product_mart_net_merchandise,
              (SELECT COALESCE(SUM(net_revenue), 0) FROM analytics_daily_product_metrics WHERE calc_run_id = $1::uuid AND is_excluded_from_assortment_analytics = true)::text AS product_mart_net_services
          `,
          [params.dailyRun.id],
        )
      : Promise.resolve({
          rows: [
            {
              sales_mart_net: '0',
              product_mart_net_all: '0',
              product_mart_net_merchandise: '0',
              product_mart_net_services: '0',
            },
          ],
        }),
  ]);

  const [inventoryRes, movementsSumRes, customersRes, anomalyRes] = await Promise.all([
    pool.query<{
      total_rows: string;
      ok_rows: string;
      unknown_rows: string;
      mismatch_rows: string;
      physical_sum: string;
      ledger_sum: string;
      open_discrepancies_cnt: string;
    }>(`
      WITH pre_cutover_test_deltas AS (
        SELECT
          warehouse_id,
          product_id,
          COALESCE(SUM(qty_delta), 0) AS test_net_delta
        FROM stock_movements
        WHERE is_pre_cutover_test = true
        GROUP BY 1, 2
      ),
      adj_balances AS (
        SELECT
          ib.external_sync_status,
          ib.physical_qty - COALESCE(ptd.test_net_delta, 0) AS physical_qty,
          ib.ledger_qty - COALESCE(ptd.test_net_delta, 0) AS ledger_qty
        FROM inventory_balances ib
        JOIN warehouses w ON w.id = ib.warehouse_id
        LEFT JOIN pre_cutover_test_deltas ptd
          ON ptd.warehouse_id = ib.warehouse_id
         AND ptd.product_id = ib.product_id
        WHERE w.is_pre_cutover_test = false
      )
      SELECT
        count(*)::text AS total_rows,
        count(*) FILTER (WHERE external_sync_status = 'ok')::text AS ok_rows,
        count(*) FILTER (WHERE external_sync_status <> 'ok')::text AS unknown_rows,
        count(*) FILTER (WHERE external_sync_status = 'ok' AND physical_qty <> ledger_qty)::text AS mismatch_rows,
        COALESCE(SUM(physical_qty) FILTER (WHERE external_sync_status = 'ok'), 0)::text AS physical_sum,
        COALESCE(SUM(ledger_qty) FILTER (WHERE external_sync_status = 'ok'), 0)::text AS ledger_sum,
        (SELECT count(*) FROM inventory_discrepancies WHERE status IN ('open', 'in_review') AND is_pre_cutover_test = false)::text AS open_discrepancies_cnt
      FROM adj_balances
    `),
    pool.query<{
      all_moves_qty: string;
      std_moves_qty: string;
      all_moves_cnt: string;
      std_moves_cnt: string;
    }>(
      `
        SELECT
          COALESCE(SUM(qty_delta), 0)::text AS all_moves_qty,
          COALESCE(SUM(qty_delta) FILTER (WHERE NOT (id = ANY($1::uuid[]))), 0)::text AS std_moves_qty,
          count(*)::text AS all_moves_cnt,
          count(*) FILTER (WHERE NOT (id = ANY($1::uuid[])))::text AS std_moves_cnt
        FROM stock_movements
        WHERE is_pre_cutover_test = false
      `,
      [exclMovementIds],
    ),
    pool.query<{
      std_sales_cnt: string;
      std_ident_sales_cnt: string;
      std_sales_rev: string;
      std_ident_sales_rev: string;
      std_anon_sales_rev: string;
      std_headers_rev: string;
      all_sales_cnt: string;
      all_ident_sales_cnt: string;
      all_sales_rev: string;
      all_ident_sales_rev: string;
      all_anon_sales_rev: string;
      all_headers_rev: string;
      customers_cnt: string;
      rfm_customers_cnt: string;
    }>(
      `
        WITH per_sale AS (
          SELECT
            s.id,
            s.customer_id,
            s.total_amount::numeric AS header_amt,
            COALESCE(SUM(si.line_total), 0)::numeric AS all_lines_amt,
            COALESCE(SUM(si.line_total) FILTER (
              WHERE NOT (si.id = ANY($3::uuid[]))
            ), 0)::numeric AS std_lines_amt,
            (s.id = ANY($2::uuid[])) AS is_doc_excluded
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
          GROUP BY s.id, s.customer_id, s.total_amount
        )
        SELECT
          count(*) FILTER (WHERE NOT is_doc_excluded)::text AS std_sales_cnt,
          count(*) FILTER (WHERE NOT is_doc_excluded AND customer_id IS NOT NULL)::text AS std_ident_sales_cnt,
          COALESCE(SUM(std_lines_amt) FILTER (WHERE NOT is_doc_excluded), 0)::numeric(14,2)::text AS std_sales_rev,
          COALESCE(SUM(std_lines_amt) FILTER (WHERE NOT is_doc_excluded AND customer_id IS NOT NULL), 0)::numeric(14,2)::text AS std_ident_sales_rev,
          COALESCE(SUM(std_lines_amt) FILTER (WHERE NOT is_doc_excluded AND customer_id IS NULL), 0)::numeric(14,2)::text AS std_anon_sales_rev,
          COALESCE(SUM(header_amt) FILTER (WHERE NOT is_doc_excluded), 0)::numeric(14,2)::text AS std_headers_rev,
          count(*)::text AS all_sales_cnt,
          count(*) FILTER (WHERE customer_id IS NOT NULL)::text AS all_ident_sales_cnt,
          COALESCE(SUM(all_lines_amt), 0)::numeric(14,2)::text AS all_sales_rev,
          COALESCE(SUM(all_lines_amt) FILTER (WHERE customer_id IS NOT NULL), 0)::numeric(14,2)::text AS all_ident_sales_rev,
          COALESCE(SUM(all_lines_amt) FILTER (WHERE customer_id IS NULL), 0)::numeric(14,2)::text AS all_anon_sales_rev,
          COALESCE(SUM(header_amt), 0)::numeric(14,2)::text AS all_headers_rev,
          (SELECT count(*) FROM customers WHERE is_pre_cutover_test = false)::text AS customers_cnt,
          (SELECT count(*) FROM customer_metrics WHERE $1::uuid IS NOT NULL AND calc_run_id = $1::uuid)::text AS rfm_customers_cnt
        FROM per_sale
      `,
      [params.rfmRun?.id ?? null, exclSaleDocIds, exclSaleItemIds],
    ),
    pool.query<{
      anomaly_cnt: string;
      anomaly_excluded_cnt: string;
      anomaly_net_all: string;
      anomaly_net_std: string;
    }>(
      `
        SELECT
          count(*)::text AS anomaly_cnt,
          count(*) FILTER (WHERE id = ANY($1::uuid[]))::text AS anomaly_excluded_cnt,
          COALESCE(SUM(qty_delta), 0)::text AS anomaly_net_all,
          COALESCE(SUM(qty_delta) FILTER (WHERE NOT (id = ANY($1::uuid[]))), 0)::text AS anomaly_net_std
        FROM stock_movements
        WHERE is_pre_cutover_test = false
          AND (occurred_at AT TIME ZONE $2)::date = DATE '2019-07-23'
          AND abs(qty_delta) >= 1000000
      `,
      [exclMovementIds, tz],
    ),
  ]);

  const [tzInvariantRes, nullToZeroRes, custPartitionRes, zeroDenomRes, reproRes] =
    await Promise.all([
      params.dailyRun
        ? pool.query<{
            shifted_sales_cnt: string;
            total_days: string;
            mismatched_days: string;
          }>(
            `
              WITH raw_by_day AS (
                SELECT
                  (s.sold_at AT TIME ZONE $3)::date AS metric_date,
                  COALESCE(SUM(si.line_total), 0)::numeric(14,2) AS gross_rev
                FROM sales s
                JOIN sale_items si ON si.sale_id = s.id
                WHERE s.status = 'posted'
                  AND s.is_pre_cutover_test = false
                  AND NOT (s.id = ANY($1::uuid[]))
                  AND NOT (si.id = ANY($2::uuid[]))
                GROUP BY 1
              ),
              mart_by_day AS (
                SELECT
                  metric_date,
                  COALESCE(SUM(gross_revenue), 0)::numeric(14,2) AS gross_rev
                FROM analytics_daily_sales_metrics
                WHERE calc_run_id = $4::uuid
                GROUP BY 1
              ),
              joined AS (
                SELECT
                  COALESCE(r.metric_date, m.metric_date) AS metric_date,
                  COALESCE(r.gross_rev, 0) AS r_rev,
                  COALESCE(m.gross_rev, 0) AS m_rev
                FROM raw_by_day r
                FULL OUTER JOIN mart_by_day m ON m.metric_date = r.metric_date
              )
              SELECT
                (SELECT count(*) FROM sales WHERE status = 'posted' AND is_pre_cutover_test = false AND (sold_at AT TIME ZONE 'UTC')::date <> (sold_at AT TIME ZONE $3)::date)::text AS shifted_sales_cnt,
                count(*)::text AS total_days,
                count(*) FILTER (WHERE abs(r_rev - m_rev) > 0.005)::text AS mismatched_days
              FROM joined
            `,
            [exclSaleDocIds, exclSaleItemIds, tz, params.dailyRun.id],
          )
        : Promise.resolve({
            rows: [{ shifted_sales_cnt: '0', total_days: '0', mismatched_days: '0' }],
          }),
      pool.query<{
        null_cost_sale_items: string;
        bad_snapshot_rows: string;
        bad_daily_rows: string;
        bad_unknown_stock_rows: string;
      }>(
        `
          SELECT
            (SELECT count(*) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.unit_cost IS NULL AND s.is_pre_cutover_test = false)::text AS null_cost_sale_items,
            (SELECT count(*) FROM analytics_assortment_snapshots
              WHERE $1::uuid IS NOT NULL AND calc_run_id = $1::uuid
                AND cost_coverage_pct = 0
                AND factual_margin_pct IS NOT NULL
            )::text AS bad_snapshot_rows,
            (SELECT count(*) FROM analytics_daily_product_metrics
              WHERE $2::uuid IS NOT NULL AND calc_run_id = $2::uuid
                AND missing_cost_rows_count > 0
                AND cost_coverage_pct >= 100
            )::text AS bad_daily_rows,
            (SELECT count(*) FROM stock_snapshot_items
              WHERE capture_status = 'stock_unknown' AND qty IS NOT NULL
            )::text AS bad_unknown_stock_rows
        `,
        [params.assortmentRun?.id ?? null, params.dailyRun?.id ?? null],
      ),
      pool.query<{
        ident_gross_std: string;
        anon_gross_std: string;
        total_gross_std: string;
        ident_gross_all: string;
        anon_gross_all: string;
        total_gross_all: string;
        excluded_lines_gross: string;
        system_customer_rows: string;
        orphan_rfm_rows: string;
      }>(
        `
          SELECT
            COALESCE(SUM(si.line_total) FILTER (
              WHERE s.customer_id IS NOT NULL
                AND NOT (s.id = ANY($2::uuid[]))
                AND NOT (si.id = ANY($3::uuid[]))
            ), 0)::numeric(14,2)::text AS ident_gross_std,
            COALESCE(SUM(si.line_total) FILTER (
              WHERE s.customer_id IS NULL
                AND NOT (s.id = ANY($2::uuid[]))
                AND NOT (si.id = ANY($3::uuid[]))
            ), 0)::numeric(14,2)::text AS anon_gross_std,
            COALESCE(SUM(si.line_total) FILTER (
              WHERE NOT (s.id = ANY($2::uuid[]))
                AND NOT (si.id = ANY($3::uuid[]))
            ), 0)::numeric(14,2)::text AS total_gross_std,
            COALESCE(SUM(si.line_total) FILTER (WHERE s.customer_id IS NOT NULL), 0)::numeric(14,2)::text AS ident_gross_all,
            COALESCE(SUM(si.line_total) FILTER (WHERE s.customer_id IS NULL), 0)::numeric(14,2)::text AS anon_gross_all,
            COALESCE(SUM(si.line_total), 0)::numeric(14,2)::text AS total_gross_all,
            COALESCE(SUM(si.line_total) FILTER (
              WHERE (s.id = ANY($2::uuid[])) OR (si.id = ANY($3::uuid[]))
            ), 0)::numeric(14,2)::text AS excluded_lines_gross,
            (SELECT count(*) FROM customer_external_links WHERE external_id = '5d29ab510bd70c0fae06f8ed')::text AS system_customer_rows,
            (SELECT count(*) FROM customer_metrics cm
              LEFT JOIN customers c ON c.id = cm.customer_id
              WHERE $1::uuid IS NOT NULL AND cm.calc_run_id = $1::uuid AND c.id IS NULL
            )::text AS orphan_rfm_rows
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          WHERE s.status = 'posted'
            AND s.is_pre_cutover_test = false
        `,
        [params.rfmRun?.id ?? null, exclSaleDocIds, exclSaleItemIds],
      ),
      pool.query<{
        bad_dos_rows: string;
        bad_gmroi_rows: string;
        bad_s0_rows: string;
        total_s0_rows: string;
      }>(
        `
          SELECT
            (SELECT count(*) FROM analytics_assortment_snapshots
              WHERE $1::uuid IS NOT NULL AND calc_run_id = $1::uuid
                AND (COALESCE(avg_daily_sales_oos, 0) <= 0 OR stock_sync_status = 'stock_unknown')
                AND (days_of_stock_left IS NOT NULL OR months_of_stock_coverage IS NOT NULL)
            )::text AS bad_dos_rows,
            (SELECT count(*) FROM analytics_assortment_snapshots
              WHERE $1::uuid IS NOT NULL AND calc_run_id = $1::uuid
                AND COALESCE(stock_value_purchase, 0) <= 0
                AND (gmroi_factual IS NOT NULL OR gmroi_estimated IS NOT NULL)
            )::text AS bad_gmroi_rows,
            (SELECT count(*) FROM analytics_demand_forecasts
              WHERE $2::uuid IS NOT NULL AND calc_run_id = $2::uuid
                AND demand_segment = 'S0'
                AND point_forecast_qty IS NOT NULL
            )::text AS bad_s0_rows,
            (SELECT count(*) FROM analytics_demand_forecasts
              WHERE $2::uuid IS NOT NULL AND calc_run_id = $2::uuid
                AND demand_segment = 'S0'
            )::text AS total_s0_rows
        `,
        [params.assortmentRun?.id ?? null, params.forecastRun?.id ?? null],
      ),
      pool.query<{
        metric_family: string;
        run_a_id: string;
        run_b_id: string;
        a_prod_rows: number | null;
        b_prod_rows: number | null;
        a_sales_rows: number | null;
        b_sales_rows: number | null;
        latest_finished_at: Date | string | null;
      }>(`
        WITH ranked AS (
          SELECT
            id,
            metric_family,
            formula_version,
            window_start,
            window_end,
            rows_product_metrics,
            rows_sales_metrics,
            finished_at,
            ROW_NUMBER() OVER (
              PARTITION BY metric_family, formula_version, window_start, window_end
              ORDER BY finished_at DESC NULLS LAST, created_at DESC
            ) AS rn
          FROM analytics_calc_runs
          WHERE status = 'completed'
        )
        SELECT
          a.metric_family,
          a.id::text AS run_a_id,
          b.id::text AS run_b_id,
          a.rows_product_metrics AS a_prod_rows,
          b.rows_product_metrics AS b_prod_rows,
          a.rows_sales_metrics AS a_sales_rows,
          b.rows_sales_metrics AS b_sales_rows,
          a.finished_at AS latest_finished_at
        FROM ranked a
        JOIN ranked b
          ON b.metric_family = a.metric_family
         AND b.formula_version = a.formula_version
         AND b.window_start IS NOT DISTINCT FROM a.window_start
         AND b.window_end IS NOT DISTINCT FROM a.window_end
         AND a.rn = 1 AND b.rn = 2
        ORDER BY
          CASE a.metric_family
            WHEN 'daily_sales' THEN 1
            WHEN 'abc_xyz' THEN 2
            WHEN 'stock_forecast' THEN 3
            ELSE 4
          END
        LIMIT 1
      `),
    ]);

  const rawRow = rawCoverageRes.rows[0]!;
  const erpRow = erpDocsRes.rows[0]!;
  const rawTotal = Number(rawRow.raw_total);
  const processedCnt = Number(rawRow.processed_cnt);
  const warnNoErrCnt = Number(rawRow.warning_no_err_cnt);
  const skippedReturnCnt = Number(rawRow.skipped_return_sale_cnt);
  const warnAllowlistCnt = Number(rawRow.warning_outside_allowlist_cnt);
  const failedNotFoundCnt = Number(rawRow.failed_not_found_cnt);
  const normalizedSum =
    Number(erpRow.sales_cnt) +
    Number(erpRow.purchases_cnt) +
    Number(erpRow.returns_cnt) +
    Number(erpRow.adjustments_cnt);
  const expectedNormalized = processedCnt + warnNoErrCnt;
  const accountedTotal =
    expectedNormalized + skippedReturnCnt + warnAllowlistCnt + failedNotFoundCnt;
  const unaccountedDelta = rawTotal - accountedTotal;

  const shRow = salesHeaderLinesRes.rows[0]!;
  const shDelta = Number(params.includeExcluded ? shRow.all_diff : shRow.std_diff);
  const shHeaders = Number(params.includeExcluded ? shRow.all_headers_sum : shRow.std_headers_sum);
  const shLines = Number(params.includeExcluded ? shRow.all_lines_sum : shRow.std_lines_sum);
  const sale7274Label =
    shRow.sale_7274_delta !== null ? fmtMoney(Number(shRow.sale_7274_delta)) : '—';
  const sale20095Label =
    shRow.sale_20095_delta !== null ? fmtMoney(Number(shRow.sale_20095_delta)) : '—';

  const primRow = primaryNetRes.rows[0]!;
  const martRow = dailyMartRes.rows[0]!;
  const primaryNet = Number(
    params.includeExcluded ? primRow.net_revenue_all : primRow.net_revenue_std,
  );
  const primaryNetStd = Number(primRow.net_revenue_std);
  const martSalesNet = Number(martRow.sales_mart_net);
  const martProductNet = Number(martRow.product_mart_net_all);
  const martVsPrimaryDelta = martProductNet - primaryNet;
  const martVsPrimaryStdDelta = martProductNet - primaryNetStd;

  const invRow = inventoryRes.rows[0]!;
  const movRow = movementsSumRes.rows[0]!;
  const physicalSum = Number(invRow.physical_sum);
  const ledgerSum = Number(invRow.ledger_sum);
  const physicalVsLedgerDiff = physicalSum - ledgerSum;
  const movesQtySum = Number(
    params.includeExcluded ? movRow.all_moves_qty : movRow.std_moves_qty,
  );

  const custRow = customersRes.rows[0]!;
  const totalSalesRev = Number(params.includeExcluded ? custRow.all_sales_rev : custRow.std_sales_rev);
  const identSalesRev = Number(
    params.includeExcluded ? custRow.all_ident_sales_rev : custRow.std_ident_sales_rev,
  );
  const anonSalesRev = Number(
    params.includeExcluded ? custRow.all_anon_sales_rev : custRow.std_anon_sales_rev,
  );
  const headersSalesRev = Number(
    params.includeExcluded ? custRow.all_headers_rev : custRow.std_headers_rev,
  );
  const headersVsLinesCustDelta = headersSalesRev - totalSalesRev;
  const totalSalesCnt = Number(params.includeExcluded ? custRow.all_sales_cnt : custRow.std_sales_cnt);
  const identSalesCnt = Number(
    params.includeExcluded ? custRow.all_ident_sales_cnt : custRow.std_ident_sales_cnt,
  );
  const identRevPct = totalSalesRev > 0 ? (identSalesRev / totalSalesRev) * 100 : 0;
  const identCntPct = totalSalesCnt > 0 ? (identSalesCnt / totalSalesCnt) * 100 : 0;

  const anomRow = anomalyRes.rows[0]!;
  const anomCnt = Number(anomRow.anomaly_cnt);
  const anomExclCnt = Number(anomRow.anomaly_excluded_cnt);
  const anomNetActive = Number(
    params.includeExcluded ? anomRow.anomaly_net_all : anomRow.anomaly_net_std,
  );

  const checks: ReconciliationCheckDto[] = [
    {
      id: 'doc_coverage',
      number: 1,
      title: 'Покрытие первичных документов CloudShop ↔ ERP',
      formula: 'raw_docs = ERP(sales + purchases + returns + adjustments) + documented_skips',
      status: unaccountedDelta === 0 && normalizedSum === expectedNormalized ? 'ok' : 'warn',
      expectedValue: `${fmtInt(rawTotal)} док. (100% сырого потока)`,
      actualValue: `${fmtInt(normalizedSum)} в ERP + ${fmtInt(skippedReturnCnt + warnAllowlistCnt + failedNotFoundCnt)} докум. отклонений`,
      delta: `${fmtInt(unaccountedDelta)} неучтённых`,
      lastCheckedAt: checkedAtIso,
      summaryRu:
        unaccountedDelta === 0 && normalizedSum === expectedNormalized
          ? `${fmtInt(rawTotal)} сырых документов полностью сведены: ${fmtInt(normalizedSum)} в ERP + ${fmtInt(skippedReturnCnt + warnAllowlistCnt + failedNotFoundCnt)} задокументированных отклонений`
          : `Расхождение покрытия: raw=${fmtInt(rawTotal)}, учтено=${fmtInt(accountedTotal)}`,
      explanationRu:
        'Непотерянность данных при переносе из cloudshop_raw_records в таблицы ERP. Разница между сырым потоком и таблицами ERP полностью объясняется дедупликацией возвратов в потоке продаж, 341 документом складов вне allowlist и 1 строкой удалённого товара.',
      metrics: [
        { label: 'Сырые документы CloudShop', value: fmtInt(rawTotal) },
        {
          label: 'Нормализовано в ERP',
          value: `${fmtInt(normalizedSum)} (${fmtInt(Number(erpRow.sales_cnt))} прод. + ${fmtInt(Number(erpRow.purchases_cnt))} зак. + ${fmtInt(Number(erpRow.returns_cnt))} возвр. + ${fmtInt(Number(erpRow.adjustments_cnt))} корр.)`,
          tone: normalizedSum === expectedNormalized ? 'ok' : 'warn',
        },
        { label: 'Дубли return_sale в потоке продаж', value: fmtInt(skippedReturnCnt) },
        { label: 'Склады вне allowlist (warning)', value: fmtInt(warnAllowlistCnt) },
        { label: 'Товар не найден (failed)', value: fmtInt(failedNotFoundCnt) },
        {
          label: 'Неучтённая разница',
          value: fmtInt(unaccountedDelta),
          tone: unaccountedDelta === 0 ? 'ok' : 'error',
        },
      ],
      drillDownPath: '/documents',
      drillDownLabel: 'Открыть реестр документов',
    },
    {
      id: 'sales_header_vs_lines',
      number: 2,
      title: 'Сумма заголовков чеков vs сумма строк (sales ↔ sale_items)',
      formula: 'SUM(sales.total_amount) − SUM(sale_items.line_total)',
      status: Math.abs(shDelta) < 1 ? 'ok' : 'warn',
      expectedValue: `${fmtMoney(shLines)} (сумма строк sale_items)`,
      actualValue: `${fmtMoney(shHeaders)} (сумма заголовков sales)`,
      delta: `${fmtMoney(shDelta)} (${params.includeExcluded ? shRow.mismatched_docs_all : shRow.mismatched_docs_std} док.)`,
      lastCheckedAt: checkedAtIso,
      summaryRu: params.includeExcluded
        ? `Аудиторский режим (с учётом исключённого): дельта ${fmtMoney(shDelta)} по ${shRow.mismatched_docs_all} док.`
        : `Стандартный режим: дельта ${fmtMoney(shDelta)} по ${shRow.mismatched_docs_std} чеку (округление)`,
      explanationRu:
        'В CloudShop чек #7274 содержит расхождение заголовка и строк на −765,00 ₽ (выведен в исключения, при audit=true виден явно), а чек #20095 имеет копеечное округление +0,08 ₽.',
      metrics: [
        { label: 'Итого по заголовкам (sales)', value: fmtMoney(shHeaders) },
        { label: 'Итого по строкам (sale_items)', value: fmtMoney(shLines) },
        {
          label: 'Дельта в выбранном режиме',
          value: fmtMoney(shDelta),
          tone: Math.abs(shDelta) < 1 ? 'ok' : 'warn',
        },
        {
          label: 'Дельта (аудит без исключений)',
          value: fmtMoney(Number(shRow.all_diff)),
          tone: 'warn',
        },
        {
          label: 'Чек #7274 / Чек #20095',
          value: `${sale7274Label} / ${sale20095Label}`,
        },
      ],
      drillDownPath: '/sales',
      drillDownLabel: 'Перейти в реестр продаж',
    },
    {
      id: 'daily_metrics_vs_primary',
      number: 3,
      title: 'Дневные витрины (daily_sales) vs первичные строки',
      formula: 'SUM(analytics_daily_product_metrics.net_revenue) − (SUM(sale_items) − SUM(return_items))',
      status: !params.dailyRun
        ? 'not_checked'
        : !params.includeExcluded && Math.abs(martVsPrimaryDelta) < 0.05
          ? 'ok'
          : params.includeExcluded
            ? 'warn'
            : 'error',
      expectedValue: `${fmtMoney(primaryNet)} (первичные строки)`,
      actualValue: params.dailyRun ? `${fmtMoney(martProductNet)} (витрина daily_sales)` : 'Нет опубликованного прогона',
      delta: params.dailyRun ? fmtMoney(martVsPrimaryDelta) : 'Не проверено',
      lastCheckedAt: params.dailyRun ? checkedAtIso : null,
      summaryRu: !params.dailyRun
        ? 'Не проверено: отсутствует опубликованный прогон daily_sales'
        : !params.includeExcluded && Math.abs(martVsPrimaryDelta) < 0.05
          ? `Точное совпадение: дельта ${fmtMoney(martVsPrimaryDelta)} (Вариант А: услуги сохранены)`
          : `Разница между витриной и выбранным первичным контуром: ${fmtMoney(martVsPrimaryDelta)}`,
      explanationRu:
        'Витрины daily_sales агрегируют все товарные позиции и «Услуги и настройка» (Вариант А), применяя активные исключения analytics_excluded_documents. В аудиторском режиме виден точный эффект исключений.',
      metrics: [
        { label: 'Витрина товаров (все категории)', value: fmtMoney(martProductNet) },
        { label: 'Витрина чеков (daily_sales)', value: fmtMoney(martSalesNet) },
        {
          label: 'Разделение Вариант А (товары / услуги)',
          value: `${fmtMoney(Number(martRow.product_mart_net_merchandise))} / ${fmtMoney(Number(martRow.product_mart_net_services))}`,
        },
        {
          label: params.includeExcluded
            ? 'Первичный контур (БЕЗ исключений)'
            : 'Первичный контур (с исключениями)',
          value: fmtMoney(primaryNet),
        },
        {
          label: 'Расхождение с витриной',
          value: fmtMoney(martVsPrimaryDelta),
          tone: Math.abs(martVsPrimaryDelta) < 0.05 ? 'ok' : 'warn',
        },
      ],
      drillDownPath: '/analytics?tab=sales',
      drillDownLabel: 'Открыть продажи и динамику',
    },
    {
      id: 'inventory_physical_vs_ledger',
      number: 4,
      title: 'Складские остатки (physical_qty vs ledger_qty vs движения)',
      formula: 'inventory_balances (ok / stock_unknown) ↔ stock_movements.qty_delta',
      status: Number(invRow.unknown_rows) > 0 || Number(invRow.mismatch_rows) > 0 ? 'warn' : 'ok',
      expectedValue: `${fmtQty(physicalSum)} ед. (physical_qty, ${fmtInt(Number(invRow.ok_rows))} ok)`,
      actualValue: `${fmtQty(ledgerSum)} ед. (ledger_qty) · ${fmtInt(Number(invRow.unknown_rows))} stock_unknown`,
      delta: `${fmtQty(physicalVsLedgerDiff)} ед. (${fmtInt(Number(invRow.mismatch_rows))} SKU, ${fmtInt(Number(invRow.open_discrepancies_cnt))} открытых расх.)`,
      lastCheckedAt: checkedAtIso,
      summaryRu: `${fmtInt(Number(invRow.ok_rows))} подтверждённых остатков (physical=${fmtQty(physicalSum)}), ${fmtInt(Number(invRow.unknown_rows))} с неизвестным остатком (stock_unknown)`,
      explanationRu:
        'Физические остатки CloudShop отличаются от расчётного регистра на исторические разрывы цепочки движений (open discrepancies). Позиции со статусом stock_unknown не подменяются нулём.',
      metrics: [
        { label: 'Подтверждённые остатки (physical)', value: fmtQty(physicalSum) },
        { label: 'Расчётный регистр (ledger)', value: fmtQty(ledgerSum) },
        {
          label: 'Сумма движений stock_movements',
          value: `${fmtQty(movesQtySum)} (${fmtInt(Number(params.includeExcluded ? movRow.all_moves_cnt : movRow.std_moves_cnt))} строк)`,
        },
        {
          label: 'Строк со stock_unknown / расхождением',
          value: `${fmtInt(Number(invRow.unknown_rows))} / ${fmtInt(Number(invRow.mismatch_rows))}`,
          tone: 'warn',
        },
        {
          label: 'Открытых расхождений (discrepancies)',
          value: fmtInt(Number(invRow.open_discrepancies_cnt)),
          tone: Number(invRow.open_discrepancies_cnt) > 0 ? 'warn' : 'ok',
        },
      ],
      drillDownPath: '/inventory?tab=discrepancies',
      drillDownLabel: 'Открыть расхождения склада',
    },
    {
      id: 'customers_identified_vs_total',
      number: 5,
      title: 'Идентификация покупателей (RFM-охват vs все продажи)',
      formula: 'SUM(sale_items.line_total WHERE customer_id IS NOT NULL) / SUM(sale_items.line_total) [единый периметр строк]',
      status: 'warn',
      expectedValue: `${fmtMoney(totalSalesRev)} (строки sale_items, ${fmtInt(totalSalesCnt)} чеков${params.includeExcluded ? ', аудит с #7274' : ', без искл. #7274'})`,
      actualValue: `${fmtMoney(identSalesRev)} (${fmtPct(identRevPct)} выручки, ${fmtInt(identSalesCnt)} чеков)`,
      delta: `${fmtPct(100 - identRevPct)} анонимных чеков (обязательный статус partial_history)`,
      lastCheckedAt: checkedAtIso,
      summaryRu: `Персонифицировано ${fmtPct(identRevPct)} выручки по строкам (${fmtPct(identCntPct)} чеков) — обязательный статус partial_history`,
      explanationRu:
        'Единый аналитический периметр по строкам sale_items.line_total (совпадает с инвариантом №5 и RFM): в стандартном режиме исключён тестовый заказ #7274 (765,00 ₽ в строках / 0,00 ₽ в заголовке), а округление заголовка чека #20095 (+0,08 ₽) отображается отдельно без искусственной корректировки сумм.',
      metrics: [
        { label: 'Выручка по клиентам (sale_items, customer_id ≠ NULL)', value: fmtMoney(identSalesRev) },
        { label: 'Анонимные продажи (sale_items, customer_id = NULL)', value: fmtMoney(anonSalesRev) },
        {
          label: params.includeExcluded
            ? 'Общая выручка по строкам (аудит, включая #7274)'
            : 'Общая выручка по строкам (чистый контур, без #7274)',
          value: fmtMoney(totalSalesRev),
        },
        {
          label: 'Сверка с заголовками sales.total_amount (дельта #20095 / #7274)',
          value: `${fmtMoney(headersSalesRev)} (Δ ${fmtMoney(headersVsLinesCustDelta)})`,
          tone: Math.abs(headersVsLinesCustDelta) < 1 ? 'ok' : 'warn',
        },
        { label: 'Охват выручки / чеков', value: `${fmtPct(identRevPct)} / ${fmtPct(identCntPct)}`, tone: 'warn' },
        {
          label: 'Карточек клиентов / в витрине RFM',
          value: `${fmtInt(Number(custRow.customers_cnt))} / ${fmtInt(Number(custRow.rfm_customers_cnt))}`,
        },
      ],
      drillDownPath: '/analytics?tab=economics-rfm',
      drillDownLabel: 'Открыть RFM-аналитику',
    },
    {
      id: 'anomaly_2019_07_23',
      number: 6,
      title: 'Контроль исторической аномалии 23.07.2019 (±1 млрд в движениях)',
      formula: 'stock_movements WHERE abs(qty_delta) >= 1 000 000 AND date = 2019-07-23',
      status: anomExclCnt >= anomCnt && !params.includeExcluded ? 'ok' : 'warn',
      expectedValue: `0,000 в аналитике (${fmtInt(anomCnt)} исходных строк сохранены нетронутыми)`,
      actualValue: `${fmtInt(anomExclCnt)} из ${fmtInt(anomCnt)} изолировано; влияние = ${fmtQty(anomNetActive)}`,
      delta: fmtQty(anomNetActive),
      lastCheckedAt: checkedAtIso,
      summaryRu: params.includeExcluded
        ? `Аудиторский режим: обнаружено ${fmtInt(anomCnt)} аномальных движений (±1 млрд) с суммой ${fmtQty(anomNetActive)}`
        : `Все ${fmtInt(anomExclCnt)} из ${fmtInt(anomCnt)} аномальных движений изолированы исключениями; остаточное влияние: ${fmtQty(anomNetActive)}`,
      explanationRu:
        '23.07.2019 в источнике CloudShop зафиксированы сбойные корректировки (+1 000 000 013 и −999 999 998), дававшие +15 в истории движений. Они изолированы в analytics_excluded_documents без удаления первичных записей.',
      metrics: [
        { label: 'Найдено аномальных строк (±1 млрд)', value: fmtInt(anomCnt) },
        {
          label: 'Изолировано активными исключениями',
          value: `${fmtInt(anomExclCnt)} из ${fmtInt(anomCnt)}`,
          tone: anomExclCnt >= anomCnt ? 'ok' : 'warn',
        },
        {
          label: 'Влияние в активном режиме',
          value: fmtQty(anomNetActive),
          tone: Math.abs(anomNetActive) < 0.001 ? 'ok' : 'warn',
        },
      ],
      drillDownPath: '/analytics?tab=methodology',
      drillDownLabel: 'Перейти к списку исключений',
    },
  ];

  // 8 Mandatory Analytical Invariants (§13.2 of docs/07_ANALYTICS.md)
  const tzRow = tzInvariantRes.rows[0]!;
  const shiftedSalesCnt = Number(tzRow.shifted_sales_cnt);
  const totalDaysChecked = Number(tzRow.total_days);
  const mismatchedDays = Number(tzRow.mismatched_days);

  const ntzRow = nullToZeroRes.rows[0]!;
  const nullCostItemsCnt = Number(ntzRow.null_cost_sale_items);
  const badNullToZeroTotal =
    Number(ntzRow.bad_snapshot_rows) +
    Number(ntzRow.bad_daily_rows) +
    Number(ntzRow.bad_unknown_stock_rows);

  const cpRow = custPartitionRes.rows[0]!;
  const identGross = Number(params.includeExcluded ? cpRow.ident_gross_all : cpRow.ident_gross_std);
  const anonGross = Number(params.includeExcluded ? cpRow.anon_gross_all : cpRow.anon_gross_std);
  const totalGross = Number(params.includeExcluded ? cpRow.total_gross_all : cpRow.total_gross_std);
  const excludedLinesGross = Number(cpRow.excluded_lines_gross);
  const custPartitionDelta = identGross + anonGross - totalGross;
  const fakeCustomerIssues =
    Number(cpRow.system_customer_rows) + Number(cpRow.orphan_rfm_rows);

  const zdRow = zeroDenomRes.rows[0]!;
  const badZeroDenomTotal =
    Number(zdRow.bad_dos_rows) + Number(zdRow.bad_gmroi_rows) + Number(zdRow.bad_s0_rows);
  const totalS0Rows = Number(zdRow.total_s0_rows);

  const reproRow = reproRes.rows[0] ?? null;
  const reproDeltaRows = reproRow
    ? Math.abs((reproRow.a_prod_rows ?? 0) - (reproRow.b_prod_rows ?? 0)) +
      Math.abs((reproRow.a_sales_rows ?? 0) - (reproRow.b_sales_rows ?? 0))
    : null;

  // Invariant 8: Programmatic RBAC masking verification
  const sellerCostAllowed = canViewInventoryCostPrices(DEFAULT_ROLE_PERMISSIONS.seller);
  const sellerHasAnalytics = DEFAULT_ROLE_PERMISSIONS.seller.includes('analytics.read');
  const sellerHasFinance = DEFAULT_ROLE_PERMISSIONS.seller.includes('finance.read');
  const sellerHasPurchases = DEFAULT_ROLE_PERMISSIONS.seller.includes('purchases.read');
  const managerHasFinance = DEFAULT_ROLE_PERMISSIONS.manager.includes('finance.read');
  const ownerCostAllowed = canViewInventoryCostPrices(DEFAULT_ROLE_PERMISSIONS.owner);
  const financeCostAllowed = canViewInventoryCostPrices(DEFAULT_ROLE_PERMISSIONS.finance);
  const rbacViolations =
    (sellerCostAllowed ? 1 : 0) +
    (sellerHasAnalytics ? 1 : 0) +
    (sellerHasFinance ? 1 : 0) +
    (sellerHasPurchases ? 1 : 0) +
    (managerHasFinance ? 1 : 0) +
    (!ownerCostAllowed ? 1 : 0) +
    (!financeCostAllowed ? 1 : 0);

  const inv1Status: ReconciliationCheckStatus = !params.dailyRun
    ? 'not_checked'
    : Math.abs(martVsPrimaryStdDelta) < 0.05
      ? 'ok'
      : 'error';
  const inv2Status: ReconciliationCheckStatus = !params.dailyRun
    ? 'not_checked'
    : mismatchedDays === 0
      ? 'ok'
      : 'error';
  const inv3Status: ReconciliationCheckStatus =
    !params.dailyRun || !params.assortmentRun
      ? 'not_checked'
      : badNullToZeroTotal === 0
        ? 'ok'
        : 'error';
  const inv4Status: ReconciliationCheckStatus =
    anomCnt === 2 && anomExclCnt === anomCnt && Math.abs(Number(anomRow.anomaly_net_std)) < 0.001
      ? 'ok'
      : 'warn';
  const inv5Status: ReconciliationCheckStatus =
    Math.abs(custPartitionDelta) < 0.01 && fakeCustomerIssues === 0 ? 'ok' : 'error';
  const inv6Status: ReconciliationCheckStatus =
    !params.assortmentRun || !params.forecastRun
      ? 'not_checked'
      : badZeroDenomTotal === 0
        ? 'ok'
        : 'error';
  const inv7Status: ReconciliationCheckStatus = !reproRow
    ? 'not_checked'
    : reproDeltaRows === 0
      ? 'ok'
      : 'warn';
  const inv8Status: ReconciliationCheckStatus = rbacViolations === 0 ? 'ok' : 'error';

  const invariants: AnalyticalInvariantDto[] = [
    {
      id: 'inv_revenue_exact',
      number: 1,
      title: 'Инвариант выручки (витрина = первичные строки)',
      expectedValue: fmtMoney(primaryNetStd),
      actualValue: params.dailyRun ? fmtMoney(martProductNet) : 'Нет прогона daily_sales',
      delta: params.dailyRun ? fmtMoney(martVsPrimaryStdDelta) : 'Не проверено',
      status: inv1Status,
      summaryRu:
        inv1Status === 'ok'
          ? `Точное совпадение: расхождение ${fmtMoney(martVsPrimaryStdDelta)} (документированная микродельта заголовков #7274/#20095: ${fmtMoney(Number(shRow.all_diff))})`
          : inv1Status === 'not_checked'
            ? 'Не проверено: отсутствует опубликованный прогон daily_sales'
            : `Обнаружено расхождение ${fmtMoney(martVsPrimaryStdDelta)}`,
      explanationRu:
        'SUM(analytics_daily_product_metrics.net_revenue) строго равно SUM(sale_items.line_total) − SUM(return_items.line_total) с учётом утверждённых исключений и Варианта А (услуги сохранены).',
      lastCheckedAt: params.dailyRun ? checkedAtIso : null,
      drillDownPath: '/analytics?tab=sales',
      drillDownLabel: 'Открыть продажи',
    },
    {
      id: 'inv_timezone_samara',
      number: 2,
      title: `Инвариант часового пояса (${tz})`,
      expectedValue: `0 расхождений по ${fmtInt(totalDaysChecked)} датам (${fmtInt(shiftedSalesCnt)} чеков UTC ≥ 20:00)`,
      actualValue: params.dailyRun
        ? `${fmtInt(totalDaysChecked - mismatchedDays)} / ${fmtInt(totalDaysChecked)} дат совпадают`
        : 'Нет прогона daily_sales',
      delta: params.dailyRun ? `${fmtInt(mismatchedDays)} несовпадающих дат` : 'Не проверено',
      status: inv2Status,
      summaryRu:
        inv2Status === 'ok'
          ? `Все ${fmtInt(shiftedSalesCnt)} вечерних чеков (UTC ≥ 20:00) отнесены на следующие календарные сутки ${tz}; расхождений по датам: 0`
          : inv2Status === 'not_checked'
            ? 'Не проверено: отсутствует опубликованный прогон daily_sales'
            : `Обнаружено ${fmtInt(mismatchedDays)} дат с расхождением`,
      explanationRu:
        'Операции, проведённые после 20:00 UTC (например, 21:30:00Z = 01:30 следующего дня в Europe/Samara UTC+4), агрегируются строго по локальной дате магазина, без смещения на сутки.',
      lastCheckedAt: params.dailyRun ? checkedAtIso : null,
      drillDownPath: '/analytics?tab=sales',
      drillDownLabel: 'Открыть динамику по дням',
    },
    {
      id: 'inv_no_null_to_zero',
      number: 3,
      title: 'Инвариант запрета подмены NULL → 0',
      expectedValue: '0 строк с подменой неизвестной себестоимости/остатка нулём',
      actualValue:
        inv3Status === 'not_checked'
          ? 'Не проверено (нет витрин)'
          : `Проверено ${fmtInt(nullCostItemsCnt)} строк sale_items без себестоимости; нарушений: ${fmtInt(badNullToZeroTotal)}`,
      delta: inv3Status === 'not_checked' ? 'Не проверено' : `${fmtInt(badNullToZeroTotal)} нарушений`,
      status: inv3Status,
      summaryRu:
        inv3Status === 'ok'
          ? `0 нарушений: ни одна из ${fmtInt(nullCostItemsCnt)} строк без себестоимости не даёт 100% маржу; stock_unknown хранит NULL`
          : inv3Status === 'not_checked'
            ? 'Не проверено: требуются опубликованные прогоны daily_sales и abc_xyz'
            : `Обнаружено ${fmtInt(badNullToZeroTotal)} нарушений подмены NULL → 0`,
      explanationRu:
        'Строки с sale_items.unit_cost IS NULL исключаются из фактической маржи и не увеличивают cost_coverage_pct; позиции stock_unknown в stock_snapshot_items хранят qty = NULL.',
      lastCheckedAt: inv3Status === 'not_checked' ? null : checkedAtIso,
      drillDownPath: '/analytics?tab=margin',
      drillDownLabel: 'Открыть маржинальность',
    },
    {
      id: 'inv_anomaly_2019_07_23',
      number: 4,
      title: 'Инвариант аномалии 23.07.2019 (±1 млрд)',
      expectedValue: '2 первичных движения сохранены; 0,000 влияния в стандартном режиме',
      actualValue: `${fmtInt(anomCnt)} в stock_movements; ${fmtInt(anomExclCnt)} изолировано; влияние ${fmtQty(Number(anomRow.anomaly_net_std))}`,
      delta: fmtQty(Number(anomRow.anomaly_net_std)),
      status: inv4Status,
      summaryRu:
        inv4Status === 'ok'
          ? 'Исходные записи stock_movements не удалены (2 строки), оба движения изолированы активными исключениями; в аудит-режиме видны явно'
          : `Требуется проверка: найдено ${fmtInt(anomCnt)} строк, изолировано ${fmtInt(anomExclCnt)}`,
      explanationRu:
        'Сбойные движения CloudShop от 23.07.2019 изолируются исключительно через analytics_excluded_documents без изменения первичной таблицы stock_movements.',
      lastCheckedAt: checkedAtIso,
      drillDownPath: '/analytics?tab=methodology',
      drillDownLabel: 'Реестр исключений',
    },
    {
      id: 'inv_customers_partition',
      number: 5,
      title: 'Инвариант покупателей (identified + anonymous = total)',
      expectedValue: `${fmtMoney(totalGross)} (${params.includeExcluded ? 'все строки, аудит с #7274' : 'чистый контур строк, без #7274'}) · 0 фиктивных клиентов`,
      actualValue: `${fmtMoney(identGross)} (клиенты) + ${fmtMoney(anonGross)} (анонимные) · фиктивных: ${fmtInt(fakeCustomerIssues)}`,
      delta: `${fmtMoney(custPartitionDelta)} / ${fmtInt(fakeCustomerIssues)} фикт.`,
      status: inv5Status,
      summaryRu:
        inv5Status === 'ok'
          ? `Точное разбиение по строкам sale_items (дельта ${fmtMoney(custPartitionDelta)}; исключ. #7274: ${fmtMoney(excludedLinesGross)}, заголовок #20095: ${sale20095Label}); фиктивных клиентов: 0`
          : `Нарушение разбиения: дельта ${fmtMoney(custPartitionDelta)}, фиктивных записей: ${fmtInt(fakeCustomerIssues)}`,
      explanationRu:
        'Единый периметр со сверкой №5 и RFM (sale_items.line_total для проведённых продаж): сумма персонифицированных и анонимных строк строго равна итогу. В стандартном режиме исключён тестовый заказ #7274 (765,00 ₽ в строках), в режиме аудита включён явно; дельта заголовка #20095 (+0,08 ₽) не скрывается и сверяется в проверке №2.',
      lastCheckedAt: checkedAtIso,
      drillDownPath: '/analytics?tab=economics-rfm',
      drillDownLabel: 'Открыть RFM',
    },
    {
      id: 'inv_zero_denominator_and_s0',
      number: 6,
      title: 'Инвариант нулевого знаменателя и сегмента S0 (insufficient_data)',
      expectedValue: '0 строк с расчётными коэффициентами при нулевом знаменателе или прогнозом для S0',
      actualValue:
        inv6Status === 'not_checked'
          ? 'Не проверено (нет витрин)'
          : `Проверено ${fmtInt(totalS0Rows)} записей S0 и все снимки abc_xyz; нарушений: ${fmtInt(badZeroDenomTotal)}`,
      delta: inv6Status === 'not_checked' ? 'Не проверено' : `${fmtInt(badZeroDenomTotal)} нарушений`,
      status: inv6Status,
      summaryRu:
        inv6Status === 'ok'
          ? `0 нарушений: при avg_daily_sales_oos = 0 / stock_unknown / S0 (${fmtInt(totalS0Rows)} строк) коэффициенты и точечный прогноз строго NULL`
          : inv6Status === 'not_checked'
            ? 'Не проверено: требуются опубликованные прогоны abc_xyz и stock_forecast'
            : `Обнаружено ${fmtInt(badZeroDenomTotal)} нарушений (DOS: ${zdRow.bad_dos_rows}, GMROI: ${zdRow.bad_gmroi_rows}, S0: ${zdRow.bad_s0_rows})`,
      explanationRu:
        'При нулевой скорости продаж, неизвестном остатке или сегменте S0 (insufficient_data) система возвращает NULL вместо деления на 0, искусственных нулей или фиктивных прогнозов.',
      lastCheckedAt: inv6Status === 'not_checked' ? null : checkedAtIso,
      drillDownPath: '/analytics?tab=forecasts',
      drillDownLabel: 'Открыть прогнозы',
    },
    {
      id: 'inv_reproducibility',
      number: 7,
      title: 'Инвариант воспроизводимости повторных прогонов',
      expectedValue: '0 расхождений между двумя завершёнными прогонами с одинаковыми параметрами',
      actualValue: reproRow
        ? `${reproRow.metric_family}: прогон A (${reproRow.a_prod_rows ?? 0}/${reproRow.a_sales_rows ?? 0}) vs прогон B (${reproRow.b_prod_rows ?? 0}/${reproRow.b_sales_rows ?? 0})`
        : 'Нет двух завершённых прогонов с одинаковым окном и версией формул',
      delta: reproRow ? `${fmtInt(reproDeltaRows ?? 0)} строк расхождения` : 'Не проверено',
      status: inv7Status,
      summaryRu:
        inv7Status === 'ok' && reproRow
          ? `Подтверждено по семейству ${reproRow.metric_family}: повторный прогон с тем же окном и версией формул дал идентичное число строк (дельта 0)`
          : inv7Status === 'not_checked'
            ? 'Не проверено: в таблице analytics_calc_runs нет пары завершённых прогонов с совпадающими окном и версией формул'
            : `Обнаружена разница ${fmtInt(reproDeltaRows ?? 0)} строк между прогонами ${reproRow?.metric_family}`,
      explanationRu:
        'Повторный расчёт на неизменённых первичных данных и фиксированном окне воспроизводит идентичный результат в analytics_calc_runs.',
      lastCheckedAt: reproRow ? checkedAtIso : null,
      drillDownPath: '/analytics?tab=methodology',
      drillDownLabel: 'История прогонов',
    },
    {
      id: 'inv_rbac_masking',
      number: 8,
      title: 'Инвариант RBAC-маскирования закупочных цен и себестоимости',
      expectedValue: '0 утечек: seller не имеет доступа к себестоимости/аналитике, manager не имеет finance.read',
      actualValue: `Проверено 7 правил ролевой матрицы (seller cost=${sellerCostAllowed ? 'да' : 'нет'}, manager finance=${managerHasFinance ? 'да' : 'нет'}, owner/finance cost=${ownerCostAllowed && financeCostAllowed ? 'да' : 'нет'})`,
      delta: `${fmtInt(rbacViolations)} нарушений`,
      status: inv8Status,
      summaryRu:
        inv8Status === 'ok'
          ? 'Политика RBAC соблюдена: роли без purchases.read/finance.read не получают закупочные цены, COGS и маржу'
          : `Обнаружено ${fmtInt(rbacViolations)} нарушений ролевой матрицы`,
      explanationRu:
        'Проверка выполняется на уровне backend-сервисов через canViewInventoryCostPrices(permissions) до сериализации HTTP-ответа; скрытые финансовые поля обнуляются (NULL).',
      lastCheckedAt: checkedAtIso,
      drillDownPath: '/employees',
      drillDownLabel: 'Роли и права доступа',
    },
  ];

  return {
    generatedAt: checkedAtIso,
    auditIncludeExcluded: params.includeExcluded,
    activeExclusionsCount,
    dailyRunId: params.dailyRun?.id ?? null,
    rfmRunId: params.rfmRun?.id ?? null,
    checks,
    invariants,
  };
}

export async function queryMethodologyStatus(): Promise<AnalyticsMethodologyStatusResponse> {
  const families: Array<{ family: AnalyticsMetricFamily; labelRu: string }> = [
    { family: 'daily_sales', labelRu: 'Дневные витрины и остатки (daily_sales)' },
    { family: 'abc_xyz', labelRu: 'Ассортимент, Stock Health, маржа и экономика (abc_xyz)' },
    { family: 'product_relations', labelRu: 'Совместные покупки (product_relations)' },
    { family: 'customer_metrics', labelRu: 'RFM-сегментация клиентов (customer_metrics)' },
    { family: 'stock_forecast', labelRu: 'Прогнозы спроса и сценарии ROP (stock_forecast)' },
  ];

  const [
    nsiRes,
    settingsRes,
    publishedRuns,
    histStatsRes,
    excludedListCountRes,
  ] = await Promise.all([
    pool.query<{
      active_total: string;
      archived_total: string;
      active_cat: string;
      active_sku: string;
      active_barcode: string;
      active_purchase_or_cost: string;
      active_retail: string;
      active_desc: string;
      active_weight: string;
      active_dimensions: string;
      archived_cat: string;
      archived_sku: string;
      archived_barcode: string;
      archived_purchase_or_cost: string;
      archived_desc: string;
    }>(`
      SELECT
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false)::text AS active_total,
        count(*) FILTER (WHERE NOT (is_active = true AND is_deleted_externally = false))::text AS archived_total,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND category_id IS NOT NULL)::text AS active_cat,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND NULLIF(btrim(COALESCE(sku, '')), '') IS NOT NULL)::text AS active_sku,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND NULLIF(btrim(COALESCE(primary_barcode, '')), '') IS NOT NULL)::text AS active_barcode,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND (COALESCE(last_purchase_price, 0) > 0 OR COALESCE(last_cost, 0) > 0))::text AS active_purchase_or_cost,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND retail_price > 0)::text AS active_retail,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND NULLIF(btrim(COALESCE(description, '')), '') IS NOT NULL)::text AS active_desc,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND weight_kg IS NOT NULL)::text AS active_weight,
        count(*) FILTER (WHERE is_active = true AND is_deleted_externally = false AND dimensions_cm IS NOT NULL)::text AS active_dimensions,
        count(*) FILTER (WHERE NOT (is_active = true AND is_deleted_externally = false) AND category_id IS NOT NULL)::text AS archived_cat,
        count(*) FILTER (WHERE NOT (is_active = true AND is_deleted_externally = false) AND NULLIF(btrim(COALESCE(sku, '')), '') IS NOT NULL)::text AS archived_sku,
        count(*) FILTER (WHERE NOT (is_active = true AND is_deleted_externally = false) AND NULLIF(btrim(COALESCE(primary_barcode, '')), '') IS NOT NULL)::text AS archived_barcode,
        count(*) FILTER (WHERE NOT (is_active = true AND is_deleted_externally = false) AND (COALESCE(last_purchase_price, 0) > 0 OR COALESCE(last_cost, 0) > 0))::text AS archived_purchase_or_cost,
        count(*) FILTER (WHERE NOT (is_active = true AND is_deleted_externally = false) AND NULLIF(btrim(COALESCE(description, '')), '') IS NOT NULL)::text AS archived_desc
      FROM products
    `),
    pool.query<{ key: string; value: unknown }>(
      `SELECT key, value FROM system_settings WHERE key = 'store_timezone' OR key LIKE 'analytics.%'`,
    ),
    Promise.all(
      families.map(async (f) => ({
        metricFamily: f.family,
        labelRu: f.labelRu,
        run: await getLatestPublishedCalcRun(f.family),
      })),
    ),
    pool.query<{
      total_sale_items: string;
      missing_cost_sale_items: string;
      missing_cost_pct: string;
      total_returns: string;
      unlinked_returns: string;
      total_sales: string;
      anon_sales: string;
      unknown_payment_sales: string;
      stock_unknown_balances: string;
      mismatch_balances: string;
      open_gaps: string;
      archived_with_stock: string;
      no_category_products: string;
      active_exclusions: string;
      unmet_demand_cnt: string;
    }>(`
      WITH pre_cutover_test_deltas AS (
        SELECT
          warehouse_id,
          product_id,
          COALESCE(SUM(qty_delta), 0) AS test_net_delta
        FROM stock_movements
        WHERE is_pre_cutover_test = true
        GROUP BY 1, 2
      ),
      adj_balances AS (
        SELECT
          ib.product_id,
          ib.external_sync_status,
          ib.physical_qty - COALESCE(ptd.test_net_delta, 0) AS physical_qty,
          ib.ledger_qty - COALESCE(ptd.test_net_delta, 0) AS ledger_qty
        FROM inventory_balances ib
        JOIN warehouses w ON w.id = ib.warehouse_id
        LEFT JOIN pre_cutover_test_deltas ptd
          ON ptd.warehouse_id = ib.warehouse_id
         AND ptd.product_id = ib.product_id
        WHERE w.is_pre_cutover_test = false
      )
      SELECT
        (SELECT count(*) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.is_pre_cutover_test = false)::text AS total_sale_items,
        (SELECT count(*) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.unit_cost IS NULL AND s.is_pre_cutover_test = false)::text AS missing_cost_sale_items,
        (SELECT COALESCE(ROUND(100.0 * count(*) FILTER (WHERE si.unit_cost IS NULL) / NULLIF(count(*), 0), 2), 0) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.is_pre_cutover_test = false)::text AS missing_cost_pct,
        (SELECT count(*) FROM returns WHERE is_pre_cutover_test = false)::text AS total_returns,
        (SELECT count(*) FROM returns WHERE is_pre_cutover_test = false AND original_sale_id IS NULL AND original_purchase_receipt_id IS NULL)::text AS unlinked_returns,
        (SELECT count(*) FROM sales WHERE status = 'posted' AND is_pre_cutover_test = false)::text AS total_sales,
        (SELECT count(*) FROM sales WHERE status = 'posted' AND is_pre_cutover_test = false AND customer_id IS NULL)::text AS anon_sales,
        (SELECT count(*) FROM sales WHERE status = 'posted' AND is_pre_cutover_test = false AND (payment_method_summary IS NULL OR payment_method_summary = 'unknown'))::text AS unknown_payment_sales,
        (SELECT count(*) FROM adj_balances WHERE external_sync_status <> 'ok')::text AS stock_unknown_balances,
        (SELECT count(*) FROM adj_balances WHERE external_sync_status = 'ok' AND physical_qty <> ledger_qty)::text AS mismatch_balances,
        (SELECT count(*) FROM inventory_discrepancies WHERE status IN ('open', 'in_review') AND is_pre_cutover_test = false)::text AS open_gaps,
        (SELECT count(*) FROM adj_balances ab JOIN products p ON p.id = ab.product_id WHERE (p.is_active = false OR p.is_deleted_externally = true) AND ab.external_sync_status = 'ok' AND ab.physical_qty > 0)::text AS archived_with_stock,
        (SELECT count(*) FROM products WHERE is_active = true AND is_deleted_externally = false AND category_id IS NULL)::text AS no_category_products,
        (SELECT count(*) FROM analytics_excluded_documents WHERE is_active = true)::text AS active_exclusions,
        (SELECT count(*) FROM unmet_demand_entries)::text AS unmet_demand_cnt
    `),
    pool.query<{ total_exclusions: string }>(
      `SELECT count(*)::text AS total_exclusions FROM analytics_excluded_documents WHERE is_active = true`,
    ),
  ]);

  const settingsMap = new Map<string, unknown>();
  for (const r of settingsRes.rows) {
    settingsMap.set(r.key, r.value);
  }

  const getSettingObj = (k: string): Record<string, unknown> => {
    const v = settingsMap.get(k);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  const getUuidArr = (k: string): string[] => {
    const v = settingsMap.get(k);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === 'string' && x.length > 0);
  };

  const exclProductIds = getUuidArr('analytics.excluded_assortment_product_ids');
  const exclCategoryIds = getUuidArr('analytics.excluded_assortment_category_ids');
  const exclTagIds = getUuidArr('analytics.excluded_assortment_tag_ids');

  const [exclProdRes, exclCatRes, exclTagRes] = await Promise.all([
    exclProductIds.length > 0
      ? pool.query<{ id: string; name: string; sku: string | null }>(
          `SELECT id, name, sku FROM products WHERE id = ANY($1::uuid[]) ORDER BY name`,
          [exclProductIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; name: string; sku: string | null }> }),
    exclCategoryIds.length > 0
      ? pool.query<{ id: string; name: string }>(
          `SELECT id, name FROM categories WHERE id = ANY($1::uuid[]) ORDER BY name`,
          [exclCategoryIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; name: string }> }),
    exclTagIds.length > 0
      ? pool.query<{ id: string; name: string }>(
          `SELECT id, name FROM product_tags WHERE id = ANY($1::uuid[]) ORDER BY name`,
          [exclTagIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; name: string }> }),
  ]);

  const nsiRow = nsiRes.rows[0]!;
  const activeTotal = Number(nsiRow.active_total);
  const archivedTotal = Number(nsiRow.archived_total);
  const makePct = (filled: number, total: number): string | null =>
    total > 0 ? ((filled / total) * 100).toFixed(2) : null;
  const makeStatus = (pctStr: string | null): 'ok' | 'warn' | 'critical' => {
    const n = pctStr !== null ? Number(pctStr) : 0;
    if (n >= 90) return 'ok';
    if (n >= 50) return 'warn';
    return 'critical';
  };

  const dimensions: NsiDimensionDto[] = [
    {
      key: 'active_category',
      labelRu: 'Категория товара (активные)',
      filledCount: Number(nsiRow.active_cat),
      totalCount: activeTotal,
      completenessPct: makePct(Number(nsiRow.active_cat), activeTotal),
      status: makeStatus(makePct(Number(nsiRow.active_cat), activeTotal)),
      note: 'Используется для фильтрации категорий и исключения «Услуги и настройка».',
      drillDownPath: '/products',
    },
    {
      key: 'active_sku',
      labelRu: 'Артикул SKU (активные)',
      filledCount: Number(nsiRow.active_sku),
      totalCount: activeTotal,
      completenessPct: makePct(Number(nsiRow.active_sku), activeTotal),
      status: makeStatus(makePct(Number(nsiRow.active_sku), activeTotal)),
      note: 'Идентификация номенклатуры в каталоге, заказах и поиске.',
      drillDownPath: '/products',
    },
    {
      key: 'active_barcode',
      labelRu: 'Штрихкод (активные)',
      filledCount: Number(nsiRow.active_barcode),
      totalCount: activeTotal,
      completenessPct: makePct(Number(nsiRow.active_barcode), activeTotal),
      status: makeStatus(makePct(Number(nsiRow.active_barcode), activeTotal)),
      note: 'Необходим для кассы и складской приёмки.',
      drillDownPath: '/products',
    },
    {
      key: 'active_purchase_or_cost',
      labelRu: 'Закупочная цена / себестоимость в карточке (активные)',
      filledCount: Number(nsiRow.active_purchase_or_cost),
      totalCount: activeTotal,
      completenessPct: makePct(Number(nsiRow.active_purchase_or_cost), activeTotal),
      status: makeStatus(makePct(Number(nsiRow.active_purchase_or_cost), activeTotal)),
      note: 'Опорная база для расчётной оценки капитала в запасах и ориентировочной маржи.',
      drillDownPath: '/products',
    },
    {
      key: 'active_retail',
      labelRu: 'Розничная цена > 0 (активные)',
      filledCount: Number(nsiRow.active_retail),
      totalCount: activeTotal,
      completenessPct: makePct(Number(nsiRow.active_retail), activeTotal),
      status: makeStatus(makePct(Number(nsiRow.active_retail), activeTotal)),
      note: 'Используется для оценки розничной стоимости запасов и потенциального упущенного спроса.',
      drillDownPath: '/products',
    },
    {
      key: 'active_description',
      labelRu: 'Описание товара (активные)',
      filledCount: Number(nsiRow.active_desc),
      totalCount: activeTotal,
      completenessPct: makePct(Number(nsiRow.active_desc), activeTotal),
      status: makeStatus(makePct(Number(nsiRow.active_desc), activeTotal)),
      note: 'Заполненность для витрины интернет-магазина (e-commerce).',
      drillDownPath: '/products',
    },
    {
      key: 'active_weight_dimensions',
      labelRu: 'Вес и габариты (активные: вес / В×Ш×Г)',
      filledCount: Number(nsiRow.active_weight),
      totalCount: activeTotal,
      completenessPct: makePct(Number(nsiRow.active_weight), activeTotal),
      status: makeStatus(makePct(Number(nsiRow.active_weight), activeTotal)),
      note: `Вес указан у ${nsiRow.active_weight} из ${activeTotal}, габариты у ${nsiRow.active_dimensions}. Критично для расчёта доставки.`,
      drillDownPath: '/products',
    },
    {
      key: 'archived_nsi_summary',
      labelRu: 'Архивные / удалённые карточки (категория / себестоимость)',
      filledCount: Number(nsiRow.archived_cat),
      totalCount: archivedTotal,
      completenessPct: makePct(Number(nsiRow.archived_cat), archivedTotal),
      status: 'warn',
      note: `Отдельный учёт архива (${archivedTotal} шт.): SKU заполнен у ${nsiRow.archived_sku}, себестоимость у ${nsiRow.archived_purchase_or_cost}, описание у ${nsiRow.archived_desc}.`,
      drillDownPath: '/products',
    },
  ];

  // Forecast backtest summary from published stock_forecast run
  const forecastRun = publishedRuns.find((r) => r.metricFamily === 'stock_forecast')?.run ?? null;
  let storeHeadline: AnalyticsMethodologyStatusResponse['backtestSummary']['storeHeadline'] = null;
  const backtestRows: BacktestBenchmarkRowDto[] = [];

  if (forecastRun) {
    const [storeHeadRes, aggBacktestRes] = await Promise.all([
      pool.query<{
        model_recommended: string | null;
        model_used: string | null;
        point_forecast_qty: string | null;
        baseline_forecast_qty: string | null;
        backtest_wape: string | null;
        backtest_mase: string | null;
        backtest_bias: string | null;
        backtest_pinball: string | null;
      }>(
        `
          SELECT
            model_recommended,
            model_used,
            point_forecast_qty::text,
            baseline_forecast_qty::text,
            backtest_wape::text,
            backtest_mase::text,
            backtest_bias::text,
            backtest_pinball::text
          FROM analytics_demand_forecasts
          WHERE calc_run_id = $1::uuid
            AND entity_level = 'store'
            AND horizon_months = 1
          LIMIT 1
        `,
        [forecastRun.id],
      ),
      pool.query<{
        entity_level: 'store' | 'category' | 'product';
        group_label: string;
        rows_cnt: string;
        model_used: string | null;
        avg_wape: string | null;
        avg_mase: string | null;
        avg_bias: string | null;
        avg_pinball: string | null;
      }>(
        `
          SELECT
            entity_level,
            COALESCE(demand_segment, entity_level) AS group_label,
            count(*)::text AS rows_cnt,
            MODE() WITHIN GROUP (ORDER BY model_used) AS model_used,
            ROUND(AVG(backtest_wape), 2)::text AS avg_wape,
            ROUND(AVG(backtest_mase), 4)::text AS avg_mase,
            ROUND(AVG(backtest_bias), 2)::text AS avg_bias,
            ROUND(AVG(backtest_pinball), 4)::text AS avg_pinball
          FROM analytics_demand_forecasts
          WHERE calc_run_id = $1::uuid
            AND horizon_months = 1
          GROUP BY entity_level, COALESCE(demand_segment, entity_level)
          ORDER BY
            CASE entity_level WHEN 'store' THEN 1 WHEN 'category' THEN 2 ELSE 3 END,
            group_label
        `,
        [forecastRun.id],
      ),
    ]);

    const sh = storeHeadRes.rows[0];
    if (sh) {
      storeHeadline = {
        modelRecommended: sh.model_recommended,
        modelUsed: sh.model_used,
        pointForecast1mQty: sh.point_forecast_qty,
        baselineForecast1mQty: sh.baseline_forecast_qty,
        wapePct: sh.backtest_wape,
        mase: sh.backtest_mase,
        biasPct: sh.backtest_bias,
        pinball: sh.backtest_pinball,
      };
    }

    for (const row of aggBacktestRes.rows) {
      backtestRows.push({
        entityLevel: row.entity_level,
        groupLabel: row.group_label,
        rowsCount: Number(row.rows_cnt),
        primaryModel: row.model_used,
        avgWapePct: row.avg_wape,
        avgMase: row.avg_mase,
        avgBiasPct: row.avg_bias,
        avgPinball: row.avg_pinball,
      });
    }
  }

  const hist = histStatsRes.rows[0]!;
  const exclTotalCnt = Number(excludedListCountRes.rows[0]?.total_exclusions ?? 0);

  const reliabilityGlossary: UiReliabilityGlossaryItemDto[] = [
    {
      level: 'confirmed',
      labelRu: 'Подтверждено документами (Confirmed)',
      descriptionRu:
        'Прямые факты первичных документов без эвристик: выручка по чекам, возвраты, количества, подтверждённые остатки (external_sync_status = ok).',
      examplesRu: 'Выручка, число чеков, physical_qty, фактическая себестоимость известных строк',
    },
    {
      level: 'calculated',
      labelRu: 'Рассчитано (Calculated)',
      descriptionRu:
        'Математические производные по утверждённым формулам на базе подтверждённых фактов и настроенных порогов.',
      examplesRu: 'ABC/XYZ, ADI/CV², InStockRatio, ADS_oos, фактическая маржа (при покрытии ≥ 80%)',
    },
    {
      level: 'estimated',
      labelRu: 'Ориентировочно / Не для бухучёта (Estimated)',
      descriptionRu:
        'Оценочные показатели с допущениями (закупочная цена карточки, сценарный Lead Time, цена потенциального упущенного спроса). Не смешиваются с бухгалтерскими фактами.',
      examplesRu: 'Ориентировочная маржа (estimated_not_accounting), сценарный ROP (7/14/30д), EstimatedLostRevenue',
    },
    {
      level: 'partial',
      labelRu: 'Частичные данные (Partial History)',
      descriptionRu:
        'Показатель рассчитан по неполному историческому охвату: отсутствуют себестоимости части периодов, мало персонифицированных чеков или есть разрывы в движении.',
      examplesRu: 'RFM-аналитика (4,20% выручки), SKU с разрывом истории остатков или покрытием < 80%',
    },
    {
      level: 'unknown',
      labelRu: 'Неизвестно / Недостаточно данных (Unknown / Insufficient)',
      descriptionRu:
        'Отсутствует базис для расчёта: stock_unknown, 0 дней в наличии или нулевой знаменатель. Выводится «н/д» вместо подмены нулём.',
      examplesRu: 'stock_unknown, нулевой знаменатель DOC/GMROI, сегмент S0 для прогноза',
    },
  ];

  const historicalLimitations: HistoricalLimitationDto[] = [
    {
      number: 1,
      title: 'Историческая неполнота себестоимости в CloudShop',
      factSummary:
        'Массовое заполнение себестоимости в исходных строках началось с декабря 2022 года; ранние продажи часто имеют unit_cost = NULL.',
      impactRu:
        'Фактическая маржинальность считается строго только по строкам с известным unit_cost; строки без себестоимости никогда не считаются 0 ₽.',
      liveMetricLabel: 'Строк sale_items без себестоимости',
      liveMetricValue: `${fmtInt(Number(hist.missing_cost_sale_items))} из ${fmtInt(Number(hist.total_sale_items))} (${hist.missing_cost_pct}%)`,
    },
    {
      number: 2,
      title: 'Несвязанные возвраты (original_sale_id = NULL)',
      factSummary:
        'В историческом архиве CloudShop возвраты не содержат прямой ссылки на исходную продажу.',
      impactRu:
        'Нетто-выручка агрегируется за период (продажи − возвраты), а фактическая себестоимость возврата не выдумывается.',
      liveMetricLabel: 'Возвратов без связи с исходным документом',
      liveMetricValue: `${fmtInt(Number(hist.unlinked_returns))} из ${fmtInt(Number(hist.total_returns))}`,
    },
    {
      number: 3,
      title: 'Низкая персонификация розничных продаж (~95,8% анонимно)',
      factSummary:
        'Большинство розничных чеков пробито без привязки к карточке покупателя.',
      impactRu:
        'RFM-витрина показывает честный статус partial_history и не экстраполируется на анонимную выручку магазина.',
      liveMetricLabel: 'Чеков без customer_id',
      liveMetricValue: `${fmtInt(Number(hist.anon_sales))} из ${fmtInt(Number(hist.total_sales))}`,
    },
    {
      number: 4,
      title: 'Незафиксированный способ оплаты в части исторических чеков',
      factSummary: 'В раннем импорте часть документов не содержит cash/card/sbp.',
      impactRu: 'Агрегаты по выручке корректны, но аналитика способов оплаты имеет долю unknown.',
      liveMetricLabel: 'Продаж с неизвестным способом оплаты',
      liveMetricValue: `${fmtInt(Number(hist.unknown_payment_sales))} из ${fmtInt(Number(hist.total_sales))}`,
    },
    {
      number: 5,
      title: 'Товары с неизвестным остатком (stock_unknown)',
      factSummary:
        'По части позиций CloudShop не вернул подтверждённый баланс при стартовом снимке.',
      impactRu:
        'Не заменяются нулём, не блокируют работу, переводятся в статус недостаточных данных для оценки дефицита/ROP.',
      liveMetricLabel: 'Балансов со статусом stock_unknown',
      liveMetricValue: fmtInt(Number(hist.stock_unknown_balances)),
    },
    {
      number: 6,
      title: 'Разрывы цепочки движений (physical_qty ≠ ledger_qty)',
      factSummary:
        'Исторические документы на складах вне allowlist или пропуски движений образуют расхождения.',
      impactRu:
        'Отображаются в inventory_discrepancies, блокируют автоматическую переоценку остатка задним числом и ограничивают глубину точных OOS-дней.',
      liveMetricLabel: 'Балансов с дельтой / открытых расхождений',
      liveMetricValue: `${fmtInt(Number(hist.mismatch_balances))} / ${fmtInt(Number(hist.open_gaps))}`,
    },
    {
      number: 7,
      title: 'Аномалии источников (23.07.2019 ±1 млрд и чек #7274 −765 ₽)',
      factSummary:
        'Сбойные движения 2019 года и расхождение суммы заголовка чека #7274 сохранены в БД для аудита.',
      impactRu:
        'Изолированы через таблицу analytics_excluded_documents без изменения первичных таблиц.',
      liveMetricLabel: 'Активных аналитических исключений',
      liveMetricValue: fmtInt(Number(hist.active_exclusions)),
    },
    {
      number: 8,
      title: 'Архивные товары с ненулевым остатком и товары без категории',
      factSummary:
        'В каталоге сохраняются архивные SKU и единичные карточки без назначенной категории.',
      impactRu:
        'Архивные товары не смешиваются с активным рейтингом по умолчанию, а категории проверяются в матрице НСИ.',
      liveMetricLabel: 'Архив с остатком > 0 / активных без категории',
      liveMetricValue: `${fmtInt(Number(hist.archived_with_stock))} / ${fmtInt(Number(hist.no_category_products))}`,
    },
    {
      number: 9,
      title: 'Отсутствие истории сроков поставки (Lead Time) и MOQ',
      factSummary:
        'До перехода на закупочные заказы в ERP отсутствуют фактические lead_time и MOQ поставщиков.',
      impactRu:
        'ROP рассчитывается сценарно (7 / 14 / 30 дней) с обязательным флагом assumed_lead_time = true, OnOrder = 0 и MOQ = null.',
      liveMetricLabel: 'Сценарная сетка Lead Time',
      liveMetricValue: '7 / 14 / 30 дней (assumed_lead_time = true)',
    },
    {
      number: 10,
      title: 'Отсутствие исторического учёта упущенного спроса до Stage 2B.4.6',
      factSummary:
        'Отказы покупателей не фиксировались в CloudShop; журнал упущенного спроса начат в ERP с Stage 2B.4.6.',
      impactRu:
        'Упущенный спрос выводится отдельно как EstimatedLostRevenue и никогда не смешивается с NetRevenue.',
      liveMetricLabel: 'Записей в журнале упущенного спроса',
      liveMetricValue: fmtInt(Number(hist.unmet_demand_cnt)),
    },
  ];

  const excludedProducts: ExcludedAssortmentNamedEntryDto[] = exclProdRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    extra: r.sku,
  }));
  const excludedCategories: ExcludedAssortmentNamedEntryDto[] = exclCatRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    extra: 'Категория',
  }));
  const excludedTags: ExcludedAssortmentNamedEntryDto[] = exclTagRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    extra: 'Тег',
  }));

  const tzSetting = settingsMap.get('store_timezone');
  const formulaVer = settingsMap.get('analytics.daily_formula_version');
  const abcWindowRaw = settingsMap.get('analytics.abc_window_months');

  return {
    generatedAt: new Date().toISOString(),
    reliabilityGlossary,
    nsiCompleteness: {
      activeProductsCount: activeTotal,
      archivedProductsCount: archivedTotal,
      compositeScoreForbiddenNote:
        'Единый интегральный «процент заполненности НСИ» запрещён: каждое измерение оценивается отдельно и с разделением активных и архивных карточек (M-15).',
      dimensions,
    },
    activeSettings: {
      storeTimezone: typeof tzSetting === 'string' ? tzSetting : DEFAULT_STORE_TIMEZONE,
      dailyFormulaVersion: typeof formulaVer === 'string' ? formulaVer : 'stage2b41_v1',
      abcWindowMonths: typeof abcWindowRaw === 'number' ? abcWindowRaw : 12,
      abcThresholds: getSettingObj('analytics.abc_thresholds'),
      xyzThresholds: getSettingObj('analytics.xyz_thresholds'),
      stockHealthThresholds: getSettingObj('analytics.stock_health_thresholds'),
      reliabilityThresholds: getSettingObj('analytics.reliability_thresholds'),
      rfmThresholds: getSettingObj('analytics.rfm_thresholds'),
      forecastParams: getSettingObj('analytics.forecast_params'),
      basketParams: getSettingObj('analytics.basket_params'),
      protectedStrategicRoles: Array.isArray(settingsMap.get('analytics.protected_strategic_roles'))
        ? (settingsMap.get('analytics.protected_strategic_roles') as string[])
        : ['core', 'strategic'],
      excludedAssortment: {
        note: `Дневные витрины сохраняют все продажи (Вариант А), а ассортиментный анализ исключает указанные категории/теги/товары. Активных исключений документов: ${exclTotalCnt}.`,
        products: excludedProducts,
        categories: excludedCategories,
        tags: excludedTags,
      },
    },
    publishedRuns,
    backtestSummary: {
      forecastRunId: forecastRun?.id ?? null,
      windowStart: forecastRun?.windowStart ?? null,
      windowEnd: forecastRun?.windowEnd ?? null,
      mapeForbiddenNote:
        'Метрика MAPE полностью исключена (при нулевых продажах даёт деление на ноль). Используются только WAPE, MASE, Bias% и Pinball loss.',
      storeHeadline,
      rows: backtestRows,
    },
    historicalLimitations,
  };
}

export async function queryProductBreakdownData(params: {
  productId: string;
  costVisible: boolean;
  dailyRun: AnalyticsCalcRunDto | null;
  assortmentRun: AnalyticsCalcRunDto | null;
  basketRun: AnalyticsCalcRunDto | null;
  forecastRun: AnalyticsCalcRunDto | null;
}): Promise<{
  found: boolean;
  data?: Omit<AnalyticsProductBreakdownResponse, 'generatedAt' | 'assortmentMeta' | 'forecastMeta' | 'drillDownLinks'>;
}> {
  const prodRes = await pool.query<{
    id: string;
    name: string;
    sku: string | null;
    external_code: string | null;
    primary_barcode: string | null;
    unit: string;
    category_id: string | null;
    category_name: string | null;
    retail_price: string;
    last_purchase_price: string | null;
    last_cost: string | null;
    strategic_role: StrategicRole;
    is_active: boolean;
    is_deleted_externally: boolean;
  }>(
    `
      SELECT
        p.id,
        p.name,
        p.sku,
        p.external_code,
        p.primary_barcode,
        p.unit,
        p.category_id::text,
        c.name AS category_name,
        p.retail_price::text,
        p.last_purchase_price::text,
        p.last_cost::text,
        p.strategic_role,
        p.is_active,
        p.is_deleted_externally
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.id = $1::uuid
      LIMIT 1
    `,
    [params.productId],
  );

  const prod = prodRes.rows[0];
  if (!prod) {
    return { found: false };
  }

  const [
    settingsRes,
    balancesRes,
    openDiscRes,
    snapshotRes,
    monthlyRes,
    forecastsRes,
    basketRes,
    roleHistResult,
    unmetResult,
  ] = await Promise.all([
    pool.query<{ key: string; value: unknown }>(
      `SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`,
      [
        [
          'analytics.protected_strategic_roles',
          'analytics.excluded_assortment_category_ids',
          'analytics.excluded_assortment_tag_ids',
          'analytics.excluded_assortment_product_ids',
        ],
      ],
    ),
    pool.query<{
      warehouse_id: string;
      warehouse_name: string;
      physical_qty: string | null;
      ledger_qty: string | null;
      reserved_qty: string;
      pending_external_outflow_qty: string;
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
            AND product_id = $1::uuid
          GROUP BY 1, 2
        )
        SELECT
          ib.warehouse_id::text,
          w.name AS warehouse_name,
          (ib.physical_qty - COALESCE(ptd.test_net_delta, 0))::text AS physical_qty,
          (ib.ledger_qty - COALESCE(ptd.test_net_delta, 0))::text AS ledger_qty,
          ib.reserved_qty::text,
          ib.pending_external_outflow_qty::text,
          ib.external_sync_status,
          ib.updated_at
        FROM inventory_balances ib
        JOIN warehouses w ON w.id = ib.warehouse_id
        LEFT JOIN pre_cutover_test_deltas ptd
          ON ptd.warehouse_id = ib.warehouse_id
         AND ptd.product_id = ib.product_id
        WHERE ib.product_id = $1::uuid
          AND w.is_pre_cutover_test = false
        ORDER BY w.is_default DESC, w.name ASC
      `,
      [params.productId],
    ),
    pool.query<{ cnt: string }>(
      `
        SELECT count(*)::text AS cnt
        FROM inventory_discrepancies
        WHERE product_id = $1::uuid
          AND status IN ('open', 'in_review')
          AND is_pre_cutover_test = false
      `,
      [params.productId],
    ),
    params.assortmentRun
      ? pool.query<Record<string, unknown>>(
          `
            SELECT *
            FROM analytics_assortment_snapshots
            WHERE calc_run_id = $1::uuid
              AND product_id = $2::uuid
            ORDER BY net_revenue DESC
            LIMIT 1
          `,
          [params.assortmentRun.id, params.productId],
        )
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    params.dailyRun
      ? pool.query<{
          month: string;
          qty_sold: string;
          qty_returned: string;
          net_qty: string;
          net_revenue: string;
          checks_count: string;
          in_stock_days: string;
          oos_days: string;
          unknown_stock_days: string;
          avg_stock: string | null;
        }>(
          `
            SELECT
              to_char(metric_date, 'YYYY-MM') AS month,
              COALESCE(SUM(qty_sold), 0)::text AS qty_sold,
              COALESCE(SUM(qty_returned), 0)::text AS qty_returned,
              COALESCE(SUM(net_qty), 0)::text AS net_qty,
              COALESCE(SUM(net_revenue), 0)::text AS net_revenue,
              COALESCE(SUM(checks_count), 0)::text AS checks_count,
              count(*) FILTER (WHERE stock_confirmed = true AND COALESCE(is_oos_day, false) = false)::text AS in_stock_days,
              count(*) FILTER (WHERE stock_confirmed = true AND is_oos_day = true)::text AS oos_days,
              count(*) FILTER (WHERE stock_confirmed = false)::text AS unknown_stock_days,
              ROUND(AVG(end_of_day_stock) FILTER (WHERE stock_confirmed = true), 3)::text AS avg_stock
            FROM analytics_daily_product_metrics
            WHERE calc_run_id = $1::uuid
              AND product_id = $2::uuid
            GROUP BY 1
            ORDER BY 1 DESC
            LIMIT 24
          `,
          [params.dailyRun.id, params.productId],
        )
      : Promise.resolve({ rows: [] }),
    params.forecastRun
      ? pool.query<Record<string, unknown>>(
          `
            SELECT
              f.*,
              ov.id AS active_override_id,
              ov.override_model AS active_override_model,
              ov.reason AS active_override_reason
            FROM analytics_demand_forecasts f
            LEFT JOIN analytics_forecast_model_overrides ov
              ON ov.is_active = true
              AND ov.entity_level = f.entity_level
              AND ov.entity_id = f.entity_id
              AND ov.horizon_months = f.horizon_months
            WHERE f.calc_run_id = $1::uuid
              AND f.entity_level = 'product'
              AND f.entity_id = $2::text
            ORDER BY f.horizon_months ASC
          `,
          [params.forecastRun.id, params.productId],
        )
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    params.basketRun
      ? pool.query<Record<string, unknown>>(
          `
            SELECT
              bp.*,
              cp.name AS companion_product_name,
              cp.sku AS companion_sku,
              cc.name AS companion_category_name
            FROM analytics_basket_pairs bp
            JOIN products cp ON cp.id = bp.companion_product_id
            LEFT JOIN categories cc ON cc.id = cp.category_id
            WHERE bp.calc_run_id = $1::uuid
              AND bp.anchor_product_id = $2::uuid
            ORDER BY bp.co_purchase_checks_count DESC, bp.lift DESC
            LIMIT 15
          `,
          [params.basketRun.id, params.productId],
        )
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    listProductStrategicRoleHistory(params.productId),
    queryUnmetDemandEntries({
      productId: params.productId,
      onlyIncomplete: false,
      page: 1,
      pageSize: 10,
    }),
  ]);

  // Check protected role and assortment exclusion status
  let protectedRoles = ['core', 'strategic'];
  let exclCats: string[] = [];
  let exclTags: string[] = [];
  let exclProds: string[] = [];
  for (const r of settingsRes.rows) {
    if (r.key === 'analytics.protected_strategic_roles' && Array.isArray(r.value)) {
      protectedRoles = r.value.filter((x): x is string => typeof x === 'string');
    } else if (r.key === 'analytics.excluded_assortment_category_ids' && Array.isArray(r.value)) {
      exclCats = r.value.filter((x): x is string => typeof x === 'string');
    } else if (r.key === 'analytics.excluded_assortment_tag_ids' && Array.isArray(r.value)) {
      exclTags = r.value.filter((x): x is string => typeof x === 'string');
    } else if (r.key === 'analytics.excluded_assortment_product_ids' && Array.isArray(r.value)) {
      exclProds = r.value.filter((x): x is string => typeof x === 'string');
    }
  }

  let isExcludedAssortment =
    exclProds.includes(prod.id) || (prod.category_id ? exclCats.includes(prod.category_id) : false);
  if (!isExcludedAssortment && exclTags.length > 0) {
    const tagCheck = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM product_tag_links WHERE product_id = $1::uuid AND tag_id = ANY($2::uuid[])) AS exists`,
      [prod.id, exclTags],
    );
    isExcludedAssortment = Boolean(tagCheck.rows[0]?.exists);
  }

  const snapRow = snapshotRes.rows[0];
  if (snapRow && snapRow['is_excluded_from_assortment_analytics'] !== undefined) {
    isExcludedAssortment = Boolean(snapRow['is_excluded_from_assortment_analytics']);
  }

  const warehouses: ProductBreakdownWarehouseBalanceDto[] = balancesRes.rows.map((b) => {
    const isUnknown = b.external_sync_status !== 'ok';
    const physNum = b.physical_qty !== null ? Number(b.physical_qty) : null;
    const resNum = Number(b.reserved_qty);
    const pendNum = Number(b.pending_external_outflow_qty);
    const avail =
      !isUnknown && physNum !== null ? (physNum - resNum - pendNum).toFixed(3) : null;
    return {
      warehouseId: b.warehouse_id,
      warehouseName: b.warehouse_name,
      physicalQty: isUnknown ? null : b.physical_qty,
      ledgerQty: isUnknown ? null : b.ledger_qty,
      reservedQty: b.reserved_qty,
      pendingExternalOutflowQty: b.pending_external_outflow_qty,
      availableQty: avail,
      externalSyncStatus: b.external_sync_status,
      isStockUnknown: isUnknown,
      updatedAt: toIso(b.updated_at),
    };
  });

  const assortmentSnapshot: AnalyticsProductBreakdownResponse['assortmentSnapshot'] = snapRow
    ? (() => {
        const sh = (snapRow['stock_health'] as StockHealthStatus | null) ?? null;
        return {
          abcRevenueClass: (snapRow['abc_revenue_class'] as 'A' | 'B' | 'C' | null) ?? null,
          abcProfitClass: params.costVisible
            ? ((snapRow['abc_profit_class'] as 'A' | 'B' | 'C' | null) ?? null)
            : null,
          xyzClass: (snapRow['xyz_class'] as XyzClass | null) ?? null,
          xyzReason: String(snapRow['xyz_reason']) as XyzReason,
          cvOosAdjusted: toStrOrNull(snapRow['cv_oos_adjusted']),
          adi: toStrOrNull(snapRow['adi']),
          cv2: toStrOrNull(snapRow['cv2']),
          zeroRate: String(snapRow['zero_rate'] ?? '1'),
          demandPattern: String(snapRow['demand_pattern']) as DemandPattern,
          demandSegment: String(snapRow['demand_segment']) as DemandSegment,
          validMonthsCount: Number(snapRow['valid_months_count'] ?? 0),
          activeMonthsCount: Number(snapRow['active_months_count'] ?? 0),
          activeValidMonthsCount: Number(snapRow['active_valid_months_count'] ?? 0),
          grossRevenue: String(snapRow['gross_revenue'] ?? '0'),
          returnsAmount: String(snapRow['returns_amount'] ?? '0'),
          netRevenue: String(snapRow['net_revenue'] ?? '0'),
          revenueSharePct: String(snapRow['revenue_share_pct'] ?? '0'),
          qtySold: String(snapRow['qty_sold'] ?? '0'),
          qtyReturned: String(snapRow['qty_returned'] ?? '0'),
          netQty: String(snapRow['net_qty'] ?? '0'),
          totalChecksCount: Number(snapRow['total_checks_count'] ?? 0),
          multiItemChecksCount: Number(snapRow['multi_item_checks_count'] ?? 0),
          multiItemChecksShare: String(snapRow['multi_item_checks_share'] ?? '0'),
          totalChecksSharePct: String(snapRow['total_checks_share_pct'] ?? '0'),
          suggestedStrategicRole:
            (snapRow['suggested_strategic_role'] as StrategicRole | null) ?? null,
          suggestedRoleReason: toStrOrNull(snapRow['suggested_role_reason']),
          stockHealth: sh,
          stockHealthLabelRu: sh ? STOCK_HEALTH_LABELS_RU[sh] : null,
          healthReasonCode: (snapRow['health_reason_code'] as StockHealthReasonCode | null) ?? null,
          healthReasonDetails:
            snapRow['health_reason_details'] && typeof snapRow['health_reason_details'] === 'object'
              ? (snapRow['health_reason_details'] as Record<string, unknown>)
              : {},
          isNewArrivalProtected: Boolean(snapRow['is_new_arrival_protected']),
          inStockDays:
            snapRow['in_stock_days'] !== null && snapRow['in_stock_days'] !== undefined
              ? Number(snapRow['in_stock_days'])
              : null,
          oosDays:
            snapRow['oos_days'] !== null && snapRow['oos_days'] !== undefined
              ? Number(snapRow['oos_days'])
              : null,
          unknownStockDays:
            snapRow['unknown_stock_days'] !== null && snapRow['unknown_stock_days'] !== undefined
              ? Number(snapRow['unknown_stock_days'])
              : null,
          inStockRatio: toStrOrNull(snapRow['in_stock_ratio']),
          avgDailySalesOos: toStrOrNull(snapRow['avg_daily_sales_oos']),
          avgConfirmedStock: toStrOrNull(snapRow['avg_confirmed_stock']),
          daysOfStockLeft: toStrOrNull(snapRow['days_of_stock_left']),
          monthsOfStockCoverage: toStrOrNull(snapRow['months_of_stock_coverage']),
          turnoverDays: toStrOrNull(snapRow['turnover_days']),
          lastSaleDate: toStrOrNull(snapRow['last_sale_date']),
          lastMovementDate: toStrOrNull(snapRow['last_movement_date']),
          lastInflowDate: toStrOrNull(snapRow['last_inflow_date']),
          daysWithoutSales:
            snapRow['days_without_sales'] !== null && snapRow['days_without_sales'] !== undefined
              ? Number(snapRow['days_without_sales'])
              : null,
          daysWithoutMovements:
            snapRow['days_without_movements'] !== null &&
            snapRow['days_without_movements'] !== undefined
              ? Number(snapRow['days_without_movements'])
              : null,
          daysSinceLastInflow:
            snapRow['days_since_last_inflow'] !== null &&
            snapRow['days_since_last_inflow'] !== undefined
              ? Number(snapRow['days_since_last_inflow'])
              : null,
          sold180dQty: String(snapRow['sold_180d_qty'] ?? '0'),
          stockValuePurchase: params.costVisible
            ? toStrOrNull(snapRow['stock_value_purchase'])
            : null,
          stockValuePurchaseSource: params.costVisible
            ? toStrOrNull(snapRow['stock_value_purchase_source'])
            : null,
          stockValueRetail: toStrOrNull(snapRow['stock_value_retail']),
          factual: {
            coveredRevenue: params.costVisible
              ? toStrOrNull(snapRow['known_cost_revenue'])
              : null,
            coveredQty: params.costVisible ? toStrOrNull(snapRow['known_cost_qty']) : null,
            cogs: params.costVisible ? toStrOrNull(snapRow['known_cogs']) : null,
            grossProfit: params.costVisible ? toStrOrNull(snapRow['known_gross_profit']) : null,
            marginPct: params.costVisible ? toStrOrNull(snapRow['factual_margin_pct']) : null,
            markupPct: params.costVisible ? toStrOrNull(snapRow['factual_markup_pct']) : null,
            costCoverageRevenuePct: String(snapRow['cost_coverage_pct'] ?? '0'),
            costCoverageQtyPct: String(snapRow['qty_cost_coverage_pct'] ?? '0'),
            reliabilityStatus: toStrOrNull(snapRow['factual_margin_reliability']),
          },
          estimated: {
            tag: ESTIMATED_MARGIN_TAG,
            coveredRevenue: params.costVisible
              ? toStrOrNull(snapRow['estimated_covered_revenue'])
              : null,
            coveredQty: params.costVisible
              ? toStrOrNull(snapRow['estimated_covered_qty'])
              : null,
            cogs: params.costVisible
              ? toStrOrNull(snapRow['estimated_cogs_by_purchase'])
              : null,
            returnsCogs: params.costVisible
              ? toStrOrNull(snapRow['estimated_returns_cogs'])
              : null,
            grossProfit: params.costVisible
              ? toStrOrNull(snapRow['estimated_gross_profit_by_purchase'])
              : null,
            marginPct: params.costVisible ? toStrOrNull(snapRow['estimated_margin_pct']) : null,
            markupPct: params.costVisible ? toStrOrNull(snapRow['estimated_markup_pct']) : null,
            costCoverageRevenuePct: String(snapRow['estimated_cost_coverage_pct'] ?? '0'),
            costCoverageQtyPct: String(snapRow['estimated_qty_cost_coverage_pct'] ?? '0'),
            reliabilityStatus: toStrOrNull(snapRow['estimated_margin_reliability']),
          },
          gmroiFactual: params.costVisible ? toStrOrNull(snapRow['gmroi_factual']) : null,
          gmroiEstimated: params.costVisible ? toStrOrNull(snapRow['gmroi_estimated']) : null,
          reliabilityStatus: String(snapRow['reliability_status']) as AnalyticsReliabilityStatus,
        };
      })()
    : null;

  const monthlySeries: ProductBreakdownMonthlyPointDto[] = monthlyRes.rows
    .map((m) => ({
      month: m.month,
      qtySold: m.qty_sold,
      qtyReturned: m.qty_returned,
      netQty: m.net_qty,
      netRevenue: m.net_revenue,
      checksCount: Number(m.checks_count),
      inStockDays: Number(m.in_stock_days),
      oosDays: Number(m.oos_days),
      unknownStockDays: Number(m.unknown_stock_days),
      avgEndOfDayStock: m.avg_stock,
    }))
    .reverse();

  const forecasts: ProductBreakdownForecastEntryDto[] = forecastsRes.rows.map((r) => {
    const alts = Array.isArray(r['alternatives_comparison_json'])
      ? (r['alternatives_comparison_json'] as ModelAlternativeDto[])
      : [];
    const activeOvModel = toStrOrNull(r['active_override_model']) as ForecastModel | null;
    const activeOvReason = toStrOrNull(r['active_override_reason']);
    const matchedAlt = activeOvModel
      ? alts.find((a) => a.model === activeOvModel && a.eligible)
      : undefined;

    const rawCard =
      r['recommendation_card_json'] && typeof r['recommendation_card_json'] === 'object'
        ? ({ ...(r['recommendation_card_json'] as RecommendationCard7PointDto) })
        : null;

    return {
      id: String(r['id']),
      horizonMonths: Number(r['horizon_months']),
      demandSegment: toStrOrNull(r['demand_segment']),
      modelRecommended: (r['model_recommended'] as ForecastModel | null) ?? null,
      modelUsed: activeOvModel ?? ((r['model_used'] as ForecastModel | null) ?? null),
      modelOverriddenByExpert: Boolean(activeOvModel) || Boolean(r['model_overridden_by_expert']),
      modelOverrideReason: activeOvReason ?? toStrOrNull(r['model_override_reason']),
      fallbackTriggered: Boolean(r['fallback_triggered']),
      fallbackReason: toStrOrNull(r['fallback_reason']),
      pointForecastQty: matchedAlt
        ? matchedAlt.pointForecastQty
        : toStrOrNull(r['point_forecast_qty']),
      baselineForecastQty: toStrOrNull(r['baseline_forecast_qty']),
      baselineModel: toStrOrNull(r['baseline_model']),
      q80Qty: matchedAlt ? matchedAlt.q80Qty : toStrOrNull(r['q80_qty']),
      q90Qty: matchedAlt ? matchedAlt.q90Qty : toStrOrNull(r['q90_qty']),
      q95Qty: matchedAlt ? matchedAlt.q95Qty : toStrOrNull(r['q95_qty']),
      backtestWape: matchedAlt ? matchedAlt.backtestWape : toStrOrNull(r['backtest_wape']),
      backtestMase: matchedAlt ? matchedAlt.backtestMase : toStrOrNull(r['backtest_mase']),
      backtestBias: matchedAlt ? matchedAlt.backtestBias : toStrOrNull(r['backtest_bias']),
      backtestPinball: matchedAlt
        ? matchedAlt.backtestPinballQ90
        : toStrOrNull(r['backtest_pinball']),
      alternatives: alts,
      reliabilityStatus: String(r['reliability_status']) as AnalyticsReliabilityStatus,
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
      recommendationType: (r['recommendation_type'] as RecommendationType | null) ?? null,
      recommendationCard: rawCard,
    };
  });

  const basketCompanions: ProductBreakdownBasketCompanionDto[] = basketRes.rows.map((r) => ({
    companionProductId: String(r['companion_product_id']),
    companionProductName: String(r['companion_product_name']),
    companionSku: toStrOrNull(r['companion_sku']),
    companionCategoryName: toStrOrNull(r['companion_category_name']),
    coPurchaseChecksCount: Number(r['co_purchase_checks_count'] ?? 0),
    anchorChecksCount: Number(r['anchor_checks_count'] ?? 0),
    support: String(r['support'] ?? '0'),
    confidence: String(r['confidence'] ?? '0'),
    lift: String(r['lift'] ?? '0'),
    companionRevenueTotal: String(r['companion_revenue_total'] ?? '0'),
    companionInStockNow:
      r['companion_in_stock_now'] === null || r['companion_in_stock_now'] === undefined
        ? null
        : Boolean(r['companion_in_stock_now']),
    companionCurrentQty: toStrOrNull(r['companion_current_qty']),
    relationNature: BASKET_RELATION_NATURE,
    lowSupportFlag: Boolean(r['low_support_flag']),
  }));

  return {
    found: true,
    data: {
      costVisible: params.costVisible,
      product: {
        id: prod.id,
        name: prod.name,
        sku: prod.sku,
        externalCode: prod.external_code,
        primaryBarcode: prod.primary_barcode,
        unit: prod.unit,
        categoryId: prod.category_id,
        categoryName: prod.category_name,
        retailPrice: prod.retail_price,
        lastPurchasePrice: params.costVisible ? prod.last_purchase_price : null,
        lastCost: params.costVisible ? prod.last_cost : null,
        strategicRole: prod.strategic_role,
        isProtectedRole: protectedRoles.includes(prod.strategic_role),
        isActive: prod.is_active,
        isDeletedExternally: prod.is_deleted_externally,
        isExcludedFromAssortmentAnalytics: isExcludedAssortment,
      },
      liveStock: {
        warehouses,
        openDiscrepanciesCount: Number(openDiscRes.rows[0]?.cnt ?? 0),
      },
      assortmentSnapshot,
      monthlySeries,
      forecasts,
      basketCompanions,
      basketDisclaimer: BASKET_COMPATIBILITY_DISCLAIMER,
      roleHistory: roleHistResult.items as ProductStrategicRoleHistoryItemDto[],
      unmetDemand: {
        totalRequestsCount: unmetResult.total,
        recentEntries: unmetResult.items,
      },
    },
  };
}
