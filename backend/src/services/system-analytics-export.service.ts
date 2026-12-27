import { sql } from 'drizzle-orm';
import { db } from '../infrastructure/database/pool.ts';
import { logger } from '../infrastructure/logging/logger.ts';
import { writeAuditLog } from '../repositories/audit.repository.ts';

type SqlRow = Record<string, unknown>;

function toNum(value: unknown, decimals = 2): number {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  const factor = 10 ** decimals;
  return Math.round(parsed * factor) / factor;
}

function toNullableNum(value: unknown, decimals = 2): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const factor = 10 ** decimals;
  return Math.round(parsed * factor) / factor;
}

function toInt(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s.length > 0 ? s : null;
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const s = String(value).trim();
  return s.length > 0 ? s : null;
}

async function queryRows(query: ReturnType<typeof sql>): Promise<SqlRow[]> {
  const result = await db.execute(query);
  return (result.rows ?? []) as SqlRow[];
}

async function safeSection<T>(
  sectionName: string,
  loader: () => Promise<T>,
): Promise<{ available: true; data: T } | { available: false; reason: string }> {
  try {
    const data = await loader();
    return { available: true, data };
  } catch (error) {
    logger.warn('Analytics summary export section unavailable', {
      sectionName,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      available: false,
      reason: 'Раздел недоступен или данные ещё не сформированы',
    };
  }
}

export async function generateAnalyticsSummaryExport(params: {
  actorUserId: string;
  requestId?: string;
}) {
  const generatedAt = new Date().toISOString();

  const [
    metaHorizon,
    publishedRuns,
    catalogAndStock,
    salesAndMargin,
    assortmentAbcXyzAndHealth,
    basketAndCrossSell,
    demandForecastAndReplenishment,
    unmetDemand,
    customersAndRfm,
    purchasingAndSuppliers,
  ] = await Promise.all([
    safeSection('metaHorizon', async () => {
      const [row] = await queryRows(sql`
        SELECT
          (SELECT MIN(sold_at) FROM sales WHERE status = 'posted' AND is_pre_cutover_test = FALSE) AS min_sale_at,
          (SELECT MAX(sold_at) FROM sales WHERE status = 'posted' AND is_pre_cutover_test = FALSE) AS max_sale_at,
          (SELECT MIN(received_at) FROM purchase_receipts WHERE status = 'posted' AND is_pre_cutover_test = FALSE) AS min_receipt_at,
          (SELECT MAX(received_at) FROM purchase_receipts WHERE status = 'posted' AND is_pre_cutover_test = FALSE) AS max_receipt_at,
          (SELECT MIN(occurred_at) FROM stock_movements WHERE is_pre_cutover_test = FALSE) AS min_movement_at,
          (SELECT MAX(occurred_at) FROM stock_movements WHERE is_pre_cutover_test = FALSE) AS max_movement_at
      `);
      return {
        salesMinAt: toIso(row?.['min_sale_at']),
        salesMaxAt: toIso(row?.['max_sale_at']),
        purchaseReceiptsMinAt: toIso(row?.['min_receipt_at']),
        purchaseReceiptsMaxAt: toIso(row?.['max_receipt_at']),
        stockMovementsMinAt: toIso(row?.['min_movement_at']),
        stockMovementsMaxAt: toIso(row?.['max_movement_at']),
      };
    }),

    safeSection('publishedRuns', async () => {
      const rows = await queryRows(sql`
        SELECT
          metric_family,
          formula_version,
          window_start,
          window_end,
          history_days_available,
          completeness_pct,
          reliability_status,
          missing_cost_rows_count,
          open_discrepancies_count,
          published_at
        FROM analytics_calc_runs
        WHERE is_published = TRUE
        ORDER BY metric_family ASC
      `);
      return rows.map((r) => ({
        metricFamily: toStr(r['metric_family']),
        formulaVersion: toStr(r['formula_version']),
        windowStart: toIso(r['window_start']),
        windowEnd: toIso(r['window_end']),
        historyDaysAvailable: toInt(r['history_days_available']),
        completenessPct: toNullableNum(r['completeness_pct'], 2),
        reliabilityStatus: toStr(r['reliability_status']),
        missingCostRowsCount: toInt(r['missing_cost_rows_count']),
        openDiscrepanciesCount: toInt(r['open_discrepancies_count']),
        publishedAt: toIso(r['published_at']),
      }));
    }),

    safeSection('catalogAndStock', async () => {
      const [summaryRow] = await queryRows(sql`
        WITH product_stock AS (
          SELECT
            p.id,
            p.product_kind,
            p.strategic_role,
            p.is_active,
            p.is_deleted_externally,
            p.archived_at,
            p.retail_price,
            COALESCE(p.last_cost, p.last_purchase_price, 0) AS unit_cost_est,
            COALESCE(SUM(ib.physical_qty), 0) AS qty_total,
            COALESCE(SUM(ib.reserved_qty), 0) AS reserved_total
          FROM products p
          LEFT JOIN inventory_balances ib ON ib.product_id = p.id
          WHERE p.is_pre_cutover_test = FALSE
          GROUP BY p.id
        )
        SELECT
          COUNT(*)::int AS total_products,
          COUNT(*) FILTER (
            WHERE is_active = TRUE
              AND is_deleted_externally = FALSE
              AND archived_at IS NULL
              AND product_kind <> 'parent_template'
          )::int AS active_skus,
          COUNT(*) FILTER (WHERE product_kind = 'simple' AND is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL)::int AS active_simple_skus,
          COUNT(*) FILTER (WHERE product_kind = 'variant' AND is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL)::int AS active_variant_skus,
          COUNT(*) FILTER (WHERE product_kind = 'parent_template' AND is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL)::int AS active_parent_templates,
          COUNT(*) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL
              AND product_kind <> 'parent_template' AND qty_total > 0
          )::int AS skus_in_stock,
          COUNT(*) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL
              AND product_kind <> 'parent_template' AND qty_total = 0
          )::int AS skus_zero_stock,
          COUNT(*) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL
              AND product_kind <> 'parent_template' AND qty_total < 0
          )::int AS skus_negative_stock,
          COALESCE(SUM(GREATEST(qty_total, 0)) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL AND product_kind <> 'parent_template'
          ), 0) AS total_positive_qty,
          COALESCE(SUM(GREATEST(reserved_total, 0)) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL AND product_kind <> 'parent_template'
          ), 0) AS total_reserved_qty,
          COALESCE(SUM(GREATEST(qty_total, 0) * unit_cost_est) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL AND product_kind <> 'parent_template'
          ), 0) AS stock_value_cost_est,
          COALESCE(SUM(GREATEST(qty_total, 0) * retail_price) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL AND product_kind <> 'parent_template'
          ), 0) AS stock_value_retail,
          COUNT(*) FILTER (
            WHERE is_active = TRUE AND is_deleted_externally = FALSE AND archived_at IS NULL
              AND product_kind <> 'parent_template' AND qty_total > 0 AND unit_cost_est > 0
          )::int AS in_stock_skus_with_cost,
          (SELECT COUNT(*)::int FROM categories WHERE is_active = TRUE AND is_pre_cutover_test = FALSE) AS active_categories,
          (SELECT COUNT(*)::int FROM categories WHERE is_active = TRUE AND is_pre_cutover_test = FALSE AND parent_id IS NULL) AS root_categories,
          (SELECT COUNT(*)::int FROM brands WHERE is_active = TRUE AND is_pre_cutover_test = FALSE) AS active_brands,
          (SELECT COUNT(*)::int FROM warehouses WHERE is_active = TRUE) AS active_warehouses
        FROM product_stock
      `);

      const [fifoRow] = await queryRows(sql`
        SELECT
          COUNT(*)::int AS open_layers_count,
          COALESCE(SUM(remaining_qty), 0) AS open_layers_qty,
          COALESCE(SUM(remaining_qty * unit_cost), 0) AS open_layers_value
        FROM inventory_cost_layers
        WHERE is_voided = FALSE
          AND is_pre_cutover_test = FALSE
          AND remaining_qty > 0
      `);

      const byRootCategoryRows = await queryRows(sql`
        WITH RECURSIVE cat_tree AS (
          SELECT id, id AS root_id, name AS root_name, 0 AS depth
          FROM categories
          WHERE parent_id IS NULL AND is_pre_cutover_test = FALSE
          UNION ALL
          SELECT c.id, ct.root_id, ct.root_name, ct.depth + 1
          FROM categories c
          JOIN cat_tree ct ON c.parent_id = ct.id
          WHERE ct.depth < 12 AND c.is_pre_cutover_test = FALSE
        ),
        product_stock AS (
          SELECT
            p.id,
            p.category_id,
            p.retail_price,
            COALESCE(p.last_cost, p.last_purchase_price, 0) AS unit_cost_est,
            COALESCE(SUM(ib.physical_qty), 0) AS qty_total
          FROM products p
          LEFT JOIN inventory_balances ib ON ib.product_id = p.id
          WHERE p.is_active = TRUE
            AND p.is_deleted_externally = FALSE
            AND p.archived_at IS NULL
            AND p.product_kind <> 'parent_template'
            AND p.is_pre_cutover_test = FALSE
          GROUP BY p.id
        )
        SELECT
          COALESCE(ct.root_name, 'Без категории') AS root_category,
          COUNT(*)::int AS sku_count,
          COUNT(*) FILTER (WHERE ps.qty_total > 0)::int AS in_stock_sku_count,
          COALESCE(SUM(GREATEST(ps.qty_total, 0)), 0) AS stock_qty,
          COALESCE(SUM(GREATEST(ps.qty_total, 0) * ps.unit_cost_est), 0) AS stock_value_cost_est,
          COALESCE(SUM(GREATEST(ps.qty_total, 0) * ps.retail_price), 0) AS stock_value_retail
        FROM product_stock ps
        LEFT JOIN cat_tree ct ON ct.id = ps.category_id
        GROUP BY COALESCE(ct.root_name, 'Без категории')
        ORDER BY stock_value_retail DESC, sku_count DESC
        LIMIT 30
      `);

      const byLeafCategoryRows = await queryRows(sql`
        WITH product_stock AS (
          SELECT
            p.id,
            p.category_id,
            p.retail_price,
            COALESCE(p.last_cost, p.last_purchase_price, 0) AS unit_cost_est,
            COALESCE(SUM(ib.physical_qty), 0) AS qty_total
          FROM products p
          LEFT JOIN inventory_balances ib ON ib.product_id = p.id
          WHERE p.is_active = TRUE
            AND p.is_deleted_externally = FALSE
            AND p.archived_at IS NULL
            AND p.product_kind <> 'parent_template'
            AND p.is_pre_cutover_test = FALSE
          GROUP BY p.id
        )
        SELECT
          COALESCE(c.name, 'Без категории') AS category_name,
          COUNT(*)::int AS sku_count,
          COUNT(*) FILTER (WHERE ps.qty_total > 0)::int AS in_stock_sku_count,
          COALESCE(SUM(GREATEST(ps.qty_total, 0)), 0) AS stock_qty,
          COALESCE(SUM(GREATEST(ps.qty_total, 0) * ps.unit_cost_est), 0) AS stock_value_cost_est,
          COALESCE(SUM(GREATEST(ps.qty_total, 0) * ps.retail_price), 0) AS stock_value_retail
        FROM product_stock ps
        LEFT JOIN categories c ON c.id = ps.category_id
        GROUP BY COALESCE(c.name, 'Без категории')
        ORDER BY stock_value_retail DESC, sku_count DESC
        LIMIT 35
      `);

      const byBrandRows = await queryRows(sql`
        WITH product_stock AS (
          SELECT
            p.id,
            p.brand_id,
            p.retail_price,
            COALESCE(p.last_cost, p.last_purchase_price, 0) AS unit_cost_est,
            COALESCE(SUM(ib.physical_qty), 0) AS qty_total
          FROM products p
          LEFT JOIN inventory_balances ib ON ib.product_id = p.id
          WHERE p.is_active = TRUE
            AND p.is_deleted_externally = FALSE
            AND p.archived_at IS NULL
            AND p.product_kind <> 'parent_template'
            AND p.is_pre_cutover_test = FALSE
          GROUP BY p.id
        )
        SELECT
          COALESCE(b.name, 'Без бренда') AS brand_name,
          COUNT(*)::int AS sku_count,
          COUNT(*) FILTER (WHERE ps.qty_total > 0)::int AS in_stock_sku_count,
          COALESCE(SUM(GREATEST(ps.qty_total, 0)), 0) AS stock_qty,
          COALESCE(SUM(GREATEST(ps.qty_total, 0) * ps.retail_price), 0) AS stock_value_retail
        FROM product_stock ps
        LEFT JOIN brands b ON b.id = ps.brand_id
        GROUP BY COALESCE(b.name, 'Без бренда')
        ORDER BY sku_count DESC, stock_value_retail DESC
        LIMIT 25
      `);

      const byStrategicRoleRows = await queryRows(sql`
        SELECT
          p.strategic_role,
          COUNT(*)::int AS sku_count
        FROM products p
        WHERE p.is_active = TRUE
          AND p.is_deleted_externally = FALSE
          AND p.archived_at IS NULL
          AND p.product_kind <> 'parent_template'
          AND p.is_pre_cutover_test = FALSE
        GROUP BY p.strategic_role
        ORDER BY sku_count DESC
      `);

      const discrepancyRows = await queryRows(sql`
        SELECT
          stream,
          status,
          severity,
          COUNT(*)::int AS count
        FROM inventory_discrepancies
        GROUP BY stream, status, severity
        ORDER BY stream, status, severity
      `);

      return {
        summary: {
          totalProducts: toInt(summaryRow?.['total_products']),
          activeSkus: toInt(summaryRow?.['active_skus']),
          activeSimpleSkus: toInt(summaryRow?.['active_simple_skus']),
          activeVariantSkus: toInt(summaryRow?.['active_variant_skus']),
          activeParentTemplates: toInt(summaryRow?.['active_parent_templates']),
          skusInStock: toInt(summaryRow?.['skus_in_stock']),
          skusZeroStock: toInt(summaryRow?.['skus_zero_stock']),
          skusNegativeStock: toInt(summaryRow?.['skus_negative_stock']),
          totalPositiveQty: toNum(summaryRow?.['total_positive_qty'], 3),
          totalReservedQty: toNum(summaryRow?.['total_reserved_qty'], 3),
          stockValueCostEst: toNum(summaryRow?.['stock_value_cost_est'], 2),
          stockValueRetail: toNum(summaryRow?.['stock_value_retail'], 2),
          inStockSkusWithCost: toInt(summaryRow?.['in_stock_skus_with_cost']),
          activeCategories: toInt(summaryRow?.['active_categories']),
          rootCategories: toInt(summaryRow?.['root_categories']),
          activeBrands: toInt(summaryRow?.['active_brands']),
          activeWarehouses: toInt(summaryRow?.['active_warehouses']),
          fifoOpenLayers: {
            layersCount: toInt(fifoRow?.['open_layers_count']),
            remainingQty: toNum(fifoRow?.['open_layers_qty'], 3),
            totalValue: toNum(fifoRow?.['open_layers_value'], 2),
          },
        },
        byRootCategory: byRootCategoryRows.map((r) => ({
          rootCategory: toStr(r['root_category']) ?? 'Без категории',
          skuCount: toInt(r['sku_count']),
          inStockSkuCount: toInt(r['in_stock_sku_count']),
          stockQty: toNum(r['stock_qty'], 3),
          stockValueCostEst: toNum(r['stock_value_cost_est'], 2),
          stockValueRetail: toNum(r['stock_value_retail'], 2),
        })),
        byLeafCategoryTop35: byLeafCategoryRows.map((r) => ({
          category: toStr(r['category_name']) ?? 'Без категории',
          skuCount: toInt(r['sku_count']),
          inStockSkuCount: toInt(r['in_stock_sku_count']),
          stockQty: toNum(r['stock_qty'], 3),
          stockValueCostEst: toNum(r['stock_value_cost_est'], 2),
          stockValueRetail: toNum(r['stock_value_retail'], 2),
        })),
        byBrandTop25: byBrandRows.map((r) => ({
          brand: toStr(r['brand_name']) ?? 'Без бренда',
          skuCount: toInt(r['sku_count']),
          inStockSkuCount: toInt(r['in_stock_sku_count']),
          stockQty: toNum(r['stock_qty'], 3),
          stockValueRetail: toNum(r['stock_value_retail'], 2),
        })),
        byStrategicRole: byStrategicRoleRows.map((r) => ({
          strategicRole: toStr(r['strategic_role']),
          skuCount: toInt(r['sku_count']),
        })),
        discrepancies: discrepancyRows.map((r) => ({
          stream: toStr(r['stream']),
          status: toStr(r['status']),
          severity: toStr(r['severity']),
          count: toInt(r['count']),
        })),
      };
    }),

    safeSection('salesAndMargin', async () => {
      const [overallSales] = await queryRows(sql`
        SELECT
          COUNT(*)::int AS checks_count,
          COUNT(DISTINCT customer_id) FILTER (WHERE customer_id IS NOT NULL)::int AS identified_customers_count,
          COUNT(*) FILTER (WHERE customer_id IS NOT NULL)::int AS identified_checks_count,
          COALESCE(SUM(subtotal_amount), 0) AS subtotal_amount,
          COALESCE(SUM(discount_amount), 0) AS discount_amount,
          COALESCE(SUM(total_amount), 0) AS gross_revenue,
          COALESCE(AVG(total_amount), 0) AS avg_check,
          COUNT(*) FILTER (WHERE cost_completeness = 'full')::int AS checks_cost_full,
          COUNT(*) FILTER (WHERE cost_completeness = 'partial')::int AS checks_cost_partial,
          COUNT(*) FILTER (WHERE cost_completeness = 'missing')::int AS checks_cost_missing,
          COALESCE(SUM(total_amount) FILTER (WHERE total_cost IS NOT NULL AND cost_completeness = 'full'), 0) AS full_cost_revenue,
          COALESCE(SUM(total_cost) FILTER (WHERE total_cost IS NOT NULL AND cost_completeness = 'full'), 0) AS full_cost_cogs
        FROM sales
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
      `);

      const [overallItems] = await queryRows(sql`
        SELECT
          COUNT(*)::int AS line_items_count,
          COUNT(DISTINCT si.product_id) FILTER (WHERE si.product_id IS NOT NULL)::int AS distinct_products_sold,
          COALESCE(SUM(si.qty), 0) AS units_sold,
          COALESCE(SUM(si.line_total), 0) AS lines_revenue,
          COALESCE(SUM(si.line_total) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cost_revenue,
          COALESCE(SUM(si.qty * si.unit_cost) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cogs
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id
        WHERE s.status = 'posted'
          AND s.is_pre_cutover_test = FALSE
      `);

      const returnsSummaryRows = await queryRows(sql`
        SELECT
          return_type,
          COUNT(*)::int AS returns_count,
          COALESCE(SUM(total_amount), 0) AS returns_amount
        FROM returns
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
        GROUP BY return_type
      `);

      const byChannelRows = await queryRows(sql`
        SELECT
          channel,
          COUNT(*)::int AS checks_count,
          COALESCE(SUM(total_amount), 0) AS revenue,
          COALESCE(AVG(total_amount), 0) AS avg_check
        FROM sales
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
        GROUP BY channel
        ORDER BY revenue DESC
      `);

      const byPaymentMethodRows = await queryRows(sql`
        SELECT
          COALESCE(payment_method_summary, 'unknown') AS payment_method,
          COUNT(*)::int AS checks_count,
          COALESCE(SUM(total_amount), 0) AS revenue
        FROM sales
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
        GROUP BY COALESCE(payment_method_summary, 'unknown')
        ORDER BY revenue DESC
      `);

      const byYearRows = await queryRows(sql`
        WITH s_yr AS (
          SELECT
            EXTRACT(YEAR FROM sold_at AT TIME ZONE 'Europe/Samara')::int AS year,
            COUNT(*)::int AS checks_count,
            COALESCE(SUM(total_amount), 0) AS gross_revenue,
            COALESCE(SUM(discount_amount), 0) AS discounts,
            COALESCE(AVG(total_amount), 0) AS avg_check,
            COALESCE(SUM(total_amount) FILTER (WHERE total_cost IS NOT NULL AND cost_completeness = 'full'), 0) AS full_cost_revenue,
            COALESCE(SUM(total_cost) FILTER (WHERE total_cost IS NOT NULL AND cost_completeness = 'full'), 0) AS full_cost_cogs
          FROM sales
          WHERE status = 'posted' AND is_pre_cutover_test = FALSE
          GROUP BY 1
        ),
        r_yr AS (
          SELECT
            EXTRACT(YEAR FROM returned_at AT TIME ZONE 'Europe/Samara')::int AS year,
            COUNT(*)::int AS returns_count,
            COALESCE(SUM(total_amount), 0) AS returns_amount
          FROM returns
          WHERE status = 'posted'
            AND return_type = 'customer_return'
            AND is_pre_cutover_test = FALSE
          GROUP BY 1
        )
        SELECT
          s_yr.year,
          s_yr.checks_count,
          s_yr.gross_revenue,
          s_yr.discounts,
          COALESCE(r_yr.returns_count, 0)::int AS returns_count,
          COALESCE(r_yr.returns_amount, 0) AS returns_amount,
          s_yr.gross_revenue - COALESCE(r_yr.returns_amount, 0) AS net_revenue,
          s_yr.avg_check,
          s_yr.full_cost_revenue,
          s_yr.full_cost_cogs
        FROM s_yr
        LEFT JOIN r_yr ON r_yr.year = s_yr.year
        ORDER BY s_yr.year ASC
      `);

      const byMonthRows = await queryRows(sql`
        WITH s_mo AS (
          SELECT
            to_char(sold_at AT TIME ZONE 'Europe/Samara', 'YYYY-MM') AS month,
            COUNT(*)::int AS checks_count,
            COALESCE(SUM(total_amount), 0) AS gross_revenue,
            COALESCE(SUM(discount_amount), 0) AS discounts,
            COALESCE(AVG(total_amount), 0) AS avg_check
          FROM sales
          WHERE status = 'posted' AND is_pre_cutover_test = FALSE
          GROUP BY 1
        ),
        i_mo AS (
          SELECT
            to_char(s.sold_at AT TIME ZONE 'Europe/Samara', 'YYYY-MM') AS month,
            COALESCE(SUM(si.qty), 0) AS units_sold,
            COALESCE(SUM(si.line_total) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cost_revenue,
            COALESCE(SUM(si.qty * si.unit_cost) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cogs
          FROM sale_items si
          JOIN sales s ON s.id = si.sale_id
          WHERE s.status = 'posted' AND s.is_pre_cutover_test = FALSE
          GROUP BY 1
        ),
        r_mo AS (
          SELECT
            to_char(returned_at AT TIME ZONE 'Europe/Samara', 'YYYY-MM') AS month,
            COUNT(*)::int AS returns_count,
            COALESCE(SUM(total_amount), 0) AS returns_amount
          FROM returns
          WHERE status = 'posted'
            AND return_type = 'customer_return'
            AND is_pre_cutover_test = FALSE
          GROUP BY 1
        )
        SELECT
          s_mo.month,
          s_mo.checks_count,
          COALESCE(i_mo.units_sold, 0) AS units_sold,
          s_mo.gross_revenue,
          s_mo.discounts,
          COALESCE(r_mo.returns_count, 0)::int AS returns_count,
          COALESCE(r_mo.returns_amount, 0) AS returns_amount,
          s_mo.gross_revenue - COALESCE(r_mo.returns_amount, 0) AS net_revenue,
          s_mo.avg_check,
          COALESCE(i_mo.known_cost_revenue, 0) AS known_cost_revenue,
          COALESCE(i_mo.known_cogs, 0) AS known_cogs
        FROM s_mo
        LEFT JOIN i_mo ON i_mo.month = s_mo.month
        LEFT JOIN r_mo ON r_mo.month = s_mo.month
        ORDER BY s_mo.month DESC
        LIMIT 60
      `);

      const byRootCategorySalesRows = await queryRows(sql`
        WITH RECURSIVE cat_tree AS (
          SELECT id, id AS root_id, name AS root_name, 0 AS depth
          FROM categories
          WHERE parent_id IS NULL AND is_pre_cutover_test = FALSE
          UNION ALL
          SELECT c.id, ct.root_id, ct.root_name, ct.depth + 1
          FROM categories c
          JOIN cat_tree ct ON c.parent_id = ct.id
          WHERE ct.depth < 12 AND c.is_pre_cutover_test = FALSE
        )
        SELECT
          COALESCE(ct.root_name, 'Без категории') AS root_category,
          COUNT(DISTINCT s.id)::int AS checks_count,
          COUNT(DISTINCT si.product_id)::int AS distinct_skus_sold,
          COALESCE(SUM(si.qty), 0) AS units_sold,
          COALESCE(SUM(si.line_total), 0) AS revenue,
          COALESCE(SUM(si.line_total) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cost_revenue,
          COALESCE(SUM(si.qty * si.unit_cost) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cogs
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id
        LEFT JOIN products p ON p.id = si.product_id
        LEFT JOIN cat_tree ct ON ct.id = p.category_id
        WHERE s.status = 'posted'
          AND s.is_pre_cutover_test = FALSE
        GROUP BY COALESCE(ct.root_name, 'Без категории')
        ORDER BY revenue DESC
        LIMIT 30
      `);

      const byLeafCategorySalesRows = await queryRows(sql`
        SELECT
          COALESCE(c.name, 'Без категории') AS category_name,
          COUNT(DISTINCT s.id)::int AS checks_count,
          COUNT(DISTINCT si.product_id)::int AS distinct_skus_sold,
          COALESCE(SUM(si.qty), 0) AS units_sold,
          COALESCE(SUM(si.line_total), 0) AS revenue,
          COALESCE(SUM(si.line_total) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cost_revenue,
          COALESCE(SUM(si.qty * si.unit_cost) FILTER (WHERE si.unit_cost IS NOT NULL), 0) AS known_cogs
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id
        LEFT JOIN products p ON p.id = si.product_id
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE s.status = 'posted'
          AND s.is_pre_cutover_test = FALSE
        GROUP BY COALESCE(c.name, 'Без категории')
        ORDER BY revenue DESC
        LIMIT 35
      `);

      const byDayOfWeekRows = await queryRows(sql`
        SELECT
          EXTRACT(ISODOW FROM sold_at AT TIME ZONE 'Europe/Samara')::int AS iso_dow,
          COUNT(*)::int AS checks_count,
          COALESCE(SUM(total_amount), 0) AS revenue,
          COALESCE(AVG(total_amount), 0) AS avg_check
        FROM sales
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
        GROUP BY 1
        ORDER BY 1 ASC
      `);

      const grossRevenue = toNum(overallSales?.['gross_revenue'], 2);
      const customerReturnRow = returnsSummaryRows.find(
        (r) => toStr(r['return_type']) === 'customer_return',
      );
      const supplierReturnRow = returnsSummaryRows.find(
        (r) => toStr(r['return_type']) === 'supplier_return',
      );
      const customerReturnsAmount = toNum(customerReturnRow?.['returns_amount'], 2);
      const knownCostRevenue = toNum(overallItems?.['known_cost_revenue'], 2);
      const knownCogs = toNum(overallItems?.['known_cogs'], 2);
      const knownGrossProfit = toNum(knownCostRevenue - knownCogs, 2);
      const linesRevenue = toNum(overallItems?.['lines_revenue'], 2);

      return {
        overall: {
          checksCount: toInt(overallSales?.['checks_count']),
          identifiedChecksCount: toInt(overallSales?.['identified_checks_count']),
          identifiedCustomersCount: toInt(overallSales?.['identified_customers_count']),
          lineItemsCount: toInt(overallItems?.['line_items_count']),
          distinctProductsSold: toInt(overallItems?.['distinct_products_sold']),
          unitsSold: toNum(overallItems?.['units_sold'], 3),
          subtotalAmount: toNum(overallSales?.['subtotal_amount'], 2),
          discountAmount: toNum(overallSales?.['discount_amount'], 2),
          grossRevenue,
          customerReturnsCount: toInt(customerReturnRow?.['returns_count']),
          customerReturnsAmount,
          returnRatePct: grossRevenue > 0 ? toNum((customerReturnsAmount / grossRevenue) * 100, 2) : 0,
          supplierReturnsCount: toInt(supplierReturnRow?.['returns_count']),
          supplierReturnsAmount: toNum(supplierReturnRow?.['returns_amount'], 2),
          netRevenue: toNum(grossRevenue - customerReturnsAmount, 2),
          avgCheck: toNum(overallSales?.['avg_check'], 2),
          costCompletenessChecks: {
            full: toInt(overallSales?.['checks_cost_full']),
            partial: toInt(overallSales?.['checks_cost_partial']),
            missing: toInt(overallSales?.['checks_cost_missing']),
          },
          knownCostRevenue,
          knownCogs,
          knownGrossProfit,
          knownMarginPct:
            knownCostRevenue > 0 ? toNum((knownGrossProfit / knownCostRevenue) * 100, 2) : null,
          costCoveragePct:
            linesRevenue > 0 ? toNum((knownCostRevenue / linesRevenue) * 100, 2) : 0,
        },
        byChannel: byChannelRows.map((r) => ({
          channel: toStr(r['channel']),
          checksCount: toInt(r['checks_count']),
          revenue: toNum(r['revenue'], 2),
          avgCheck: toNum(r['avg_check'], 2),
        })),
        byPaymentMethod: byPaymentMethodRows.map((r) => ({
          paymentMethod: toStr(r['payment_method']),
          checksCount: toInt(r['checks_count']),
          revenue: toNum(r['revenue'], 2),
        })),
        byYear: byYearRows.map((r) => {
          const fcRev = toNum(r['full_cost_revenue'], 2);
          const fcCogs = toNum(r['full_cost_cogs'], 2);
          return {
            year: toInt(r['year']),
            checksCount: toInt(r['checks_count']),
            grossRevenue: toNum(r['gross_revenue'], 2),
            discounts: toNum(r['discounts'], 2),
            returnsCount: toInt(r['returns_count']),
            returnsAmount: toNum(r['returns_amount'], 2),
            netRevenue: toNum(r['net_revenue'], 2),
            avgCheck: toNum(r['avg_check'], 2),
            fullCostRevenue: fcRev,
            fullCostCogs: fcCogs,
            fullCostMarginPct: fcRev > 0 ? toNum(((fcRev - fcCogs) / fcRev) * 100, 2) : null,
          };
        }),
        byMonth: byMonthRows
          .map((r) => {
            const kcRev = toNum(r['known_cost_revenue'], 2);
            const kcCogs = toNum(r['known_cogs'], 2);
            return {
              month: toStr(r['month']),
              checksCount: toInt(r['checks_count']),
              unitsSold: toNum(r['units_sold'], 3),
              grossRevenue: toNum(r['gross_revenue'], 2),
              discounts: toNum(r['discounts'], 2),
              returnsCount: toInt(r['returns_count']),
              returnsAmount: toNum(r['returns_amount'], 2),
              netRevenue: toNum(r['net_revenue'], 2),
              avgCheck: toNum(r['avg_check'], 2),
              knownCostRevenue: kcRev,
              knownCogs: kcCogs,
              knownGrossProfit: toNum(kcRev - kcCogs, 2),
              knownMarginPct: kcRev > 0 ? toNum(((kcRev - kcCogs) / kcRev) * 100, 2) : null,
            };
          })
          .reverse(),
        byRootCategory: byRootCategorySalesRows.map((r) => {
          const rev = toNum(r['revenue'], 2);
          const kcRev = toNum(r['known_cost_revenue'], 2);
          const kcCogs = toNum(r['known_cogs'], 2);
          const gp = toNum(kcRev - kcCogs, 2);
          return {
            rootCategory: toStr(r['root_category']) ?? 'Без категории',
            checksCount: toInt(r['checks_count']),
            distinctSkusSold: toInt(r['distinct_skus_sold']),
            unitsSold: toNum(r['units_sold'], 3),
            revenue: rev,
            revenueSharePct: linesRevenue > 0 ? toNum((rev / linesRevenue) * 100, 2) : 0,
            knownCostRevenue: kcRev,
            knownCogs: kcCogs,
            knownGrossProfit: gp,
            knownMarginPct: kcRev > 0 ? toNum((gp / kcRev) * 100, 2) : null,
          };
        }),
        byLeafCategoryTop35: byLeafCategorySalesRows.map((r) => {
          const rev = toNum(r['revenue'], 2);
          const kcRev = toNum(r['known_cost_revenue'], 2);
          const kcCogs = toNum(r['known_cogs'], 2);
          const gp = toNum(kcRev - kcCogs, 2);
          return {
            category: toStr(r['category_name']) ?? 'Без категории',
            checksCount: toInt(r['checks_count']),
            distinctSkusSold: toInt(r['distinct_skus_sold']),
            unitsSold: toNum(r['units_sold'], 3),
            revenue: rev,
            revenueSharePct: linesRevenue > 0 ? toNum((rev / linesRevenue) * 100, 2) : 0,
            knownCostRevenue: kcRev,
            knownCogs: kcCogs,
            knownGrossProfit: gp,
            knownMarginPct: kcRev > 0 ? toNum((gp / kcRev) * 100, 2) : null,
          };
        }),
        byDayOfWeek: byDayOfWeekRows.map((r) => ({
          isoDayOfWeek: toInt(r['iso_dow']),
          checksCount: toInt(r['checks_count']),
          revenue: toNum(r['revenue'], 2),
          avgCheck: toNum(r['avg_check'], 2),
        })),
      };
    }),

    safeSection('assortmentAbcXyzAndHealth', async () => {
      const [runRow] = await queryRows(sql`
        SELECT id, formula_version, window_start, window_end, history_days_available, reliability_status, published_at
        FROM analytics_calc_runs
        WHERE metric_family = 'abc_xyz' AND is_published = TRUE
        LIMIT 1
      `);
      if (!runRow?.['id']) {
        return {
          publishedRun: null,
          note: 'Опубликованный расчёт ABC/XYZ и здоровья запасов отсутствует',
        };
      }
      const runId = String(runRow['id']);

      const [
        totalsRowList,
        abcRevRows,
        abcProfitRows,
        xyzRows,
        matrixRows,
        patternRows,
        segmentRows,
        healthRows,
        roleRows,
      ] = await Promise.all([
        queryRows(sql`
          SELECT
            COUNT(*)::int AS total_rows,
            COALESCE(SUM(net_revenue), 0) AS total_net_revenue,
            COALESCE(SUM(net_qty), 0) AS total_net_qty,
            COALESCE(SUM(known_cost_revenue), 0) AS total_known_cost_revenue,
            COALESCE(SUM(known_cogs), 0) AS total_known_cogs,
            COALESCE(SUM(known_gross_profit), 0) AS total_known_gross_profit,
            COALESCE(SUM(estimated_gross_profit_by_purchase), 0) AS total_estimated_gross_profit,
            COALESCE(SUM(estimated_cogs_by_purchase), 0) AS total_estimated_cogs,
            COALESCE(SUM(stock_value_purchase), 0) AS total_stock_value_purchase,
            COALESCE(SUM(stock_value_retail), 0) AS total_stock_value_retail,
            AVG(turnover_days) FILTER (WHERE turnover_days IS NOT NULL) AS avg_turnover_days,
            PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY turnover_days) FILTER (WHERE turnover_days IS NOT NULL) AS median_turnover_days,
            AVG(days_of_stock_left) FILTER (WHERE days_of_stock_left IS NOT NULL) AS avg_days_of_stock_left,
            AVG(in_stock_ratio) FILTER (WHERE in_stock_ratio IS NOT NULL) AS avg_in_stock_ratio,
            COALESCE(SUM(oos_days), 0)::int AS total_oos_days,
            AVG(factual_margin_pct) FILTER (WHERE factual_margin_pct IS NOT NULL) AS avg_factual_margin_pct,
            AVG(estimated_margin_pct) FILTER (WHERE estimated_margin_pct IS NOT NULL) AS avg_estimated_margin_pct,
            AVG(gmroi_factual) FILTER (WHERE gmroi_factual IS NOT NULL) AS avg_gmroi_factual,
            AVG(gmroi_estimated) FILTER (WHERE gmroi_estimated IS NOT NULL) AS avg_gmroi_estimated
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
        `),
        queryRows(sql`
          SELECT
            COALESCE(abc_revenue_class, 'unclassified') AS cls,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(net_revenue), 0) AS net_revenue,
            COALESCE(SUM(net_qty), 0) AS net_qty,
            COALESCE(SUM(known_gross_profit), 0) AS known_gross_profit,
            COALESCE(SUM(stock_value_purchase), 0) AS stock_value_purchase,
            COALESCE(SUM(stock_value_retail), 0) AS stock_value_retail
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY 1 ASC
        `),
        queryRows(sql`
          SELECT
            COALESCE(abc_profit_class, 'unclassified') AS cls,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(net_revenue), 0) AS net_revenue,
            COALESCE(SUM(known_gross_profit), 0) AS known_gross_profit
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY 1 ASC
        `),
        queryRows(sql`
          SELECT
            COALESCE(xyz_class, 'unclassified') AS cls,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(net_revenue), 0) AS net_revenue,
            AVG(cv_oos_adjusted) FILTER (WHERE cv_oos_adjusted IS NOT NULL) AS avg_cv
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY 1 ASC
        `),
        queryRows(sql`
          SELECT
            COALESCE(abc_revenue_class, '-') || COALESCE(xyz_class, '-') AS cell,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(net_revenue), 0) AS net_revenue,
            COALESCE(SUM(stock_value_purchase), 0) AS stock_value_purchase,
            COALESCE(SUM(stock_value_retail), 0) AS stock_value_retail
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY 1 ASC
        `),
        queryRows(sql`
          SELECT
            demand_pattern,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(net_revenue), 0) AS net_revenue,
            COALESCE(SUM(stock_value_purchase), 0) AS stock_value_purchase
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY sku_count DESC
        `),
        queryRows(sql`
          SELECT
            demand_segment,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(net_revenue), 0) AS net_revenue
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY demand_segment ASC
        `),
        queryRows(sql`
          SELECT
            COALESCE(stock_health, 'unknown') AS stock_health,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(GREATEST(COALESCE(current_physical_qty, 0), 0)), 0) AS physical_qty,
            COALESCE(SUM(net_revenue), 0) AS net_revenue,
            COALESCE(SUM(stock_value_purchase), 0) AS stock_value_purchase,
            COALESCE(SUM(stock_value_retail), 0) AS stock_value_retail
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY stock_value_purchase DESC, sku_count DESC
        `),
        queryRows(sql`
          SELECT
            strategic_role,
            COUNT(*)::int AS sku_count,
            COALESCE(SUM(net_revenue), 0) AS net_revenue,
            COALESCE(SUM(stock_value_purchase), 0) AS stock_value_purchase
          FROM analytics_assortment_snapshots
          WHERE calc_run_id = ${runId}::uuid
            AND is_excluded_from_assortment_analytics = FALSE
          GROUP BY 1
          ORDER BY net_revenue DESC
        `),
      ]);

      const t = totalsRowList[0];
      const totalRows = toInt(t?.['total_rows']);
      const totalRev = toNum(t?.['total_net_revenue'], 2);
      const totalStockPurchase = toNum(t?.['total_stock_value_purchase'], 2);

      return {
        publishedRun: {
          formulaVersion: toStr(runRow['formula_version']),
          windowStart: toIso(runRow['window_start']),
          windowEnd: toIso(runRow['window_end']),
          historyDaysAvailable: toInt(runRow['history_days_available']),
          reliabilityStatus: toStr(runRow['reliability_status']),
          publishedAt: toIso(runRow['published_at']),
        },
        totals: {
          analyzedSkus: totalRows,
          netRevenue: totalRev,
          netQty: toNum(t?.['total_net_qty'], 3),
          knownCostRevenue: toNum(t?.['total_known_cost_revenue'], 2),
          knownCogs: toNum(t?.['total_known_cogs'], 2),
          knownGrossProfit: toNum(t?.['total_known_gross_profit'], 2),
          estimatedCogsByPurchase: toNum(t?.['total_estimated_cogs'], 2),
          estimatedGrossProfitByPurchase: toNum(t?.['total_estimated_gross_profit'], 2),
          stockValuePurchase: totalStockPurchase,
          stockValueRetail: toNum(t?.['total_stock_value_retail'], 2),
          avgTurnoverDays: toNullableNum(t?.['avg_turnover_days'], 1),
          medianTurnoverDays: toNullableNum(t?.['median_turnover_days'], 1),
          avgDaysOfStockLeft: toNullableNum(t?.['avg_days_of_stock_left'], 1),
          avgInStockRatio: toNullableNum(t?.['avg_in_stock_ratio'], 4),
          totalOosDays: toInt(t?.['total_oos_days']),
          avgFactualMarginPct: toNullableNum(t?.['avg_factual_margin_pct'], 2),
          avgEstimatedMarginPct: toNullableNum(t?.['avg_estimated_margin_pct'], 2),
          avgGmroiFactual: toNullableNum(t?.['avg_gmroi_factual'], 2),
          avgGmroiEstimated: toNullableNum(t?.['avg_gmroi_estimated'], 2),
        },
        abcRevenue: abcRevRows.map((r) => {
          const skuCount = toInt(r['sku_count']);
          const rev = toNum(r['net_revenue'], 2);
          return {
            class: toStr(r['cls']),
            skuCount,
            skuSharePct: totalRows > 0 ? toNum((skuCount / totalRows) * 100, 2) : 0,
            netRevenue: rev,
            revenueSharePct: totalRev > 0 ? toNum((rev / totalRev) * 100, 2) : 0,
            netQty: toNum(r['net_qty'], 3),
            knownGrossProfit: toNum(r['known_gross_profit'], 2),
            stockValuePurchase: toNum(r['stock_value_purchase'], 2),
            stockValueRetail: toNum(r['stock_value_retail'], 2),
          };
        }),
        abcProfit: abcProfitRows.map((r) => ({
          class: toStr(r['cls']),
          skuCount: toInt(r['sku_count']),
          netRevenue: toNum(r['net_revenue'], 2),
          knownGrossProfit: toNum(r['known_gross_profit'], 2),
        })),
        xyz: xyzRows.map((r) => ({
          class: toStr(r['cls']),
          skuCount: toInt(r['sku_count']),
          netRevenue: toNum(r['net_revenue'], 2),
          avgCvOosAdjusted: toNullableNum(r['avg_cv'], 4),
        })),
        abcXyzMatrix: matrixRows.map((r) => {
          const rev = toNum(r['net_revenue'], 2);
          return {
            cell: toStr(r['cell']),
            skuCount: toInt(r['sku_count']),
            netRevenue: rev,
            revenueSharePct: totalRev > 0 ? toNum((rev / totalRev) * 100, 2) : 0,
            stockValuePurchase: toNum(r['stock_value_purchase'], 2),
            stockValueRetail: toNum(r['stock_value_retail'], 2),
          };
        }),
        demandPatterns: patternRows.map((r) => ({
          pattern: toStr(r['demand_pattern']),
          skuCount: toInt(r['sku_count']),
          netRevenue: toNum(r['net_revenue'], 2),
          stockValuePurchase: toNum(r['stock_value_purchase'], 2),
        })),
        demandSegments: segmentRows.map((r) => ({
          segment: toStr(r['demand_segment']),
          skuCount: toInt(r['sku_count']),
          netRevenue: toNum(r['net_revenue'], 2),
        })),
        stockHealth: healthRows.map((r) => {
          const svp = toNum(r['stock_value_purchase'], 2);
          return {
            status: toStr(r['stock_health']),
            skuCount: toInt(r['sku_count']),
            physicalQty: toNum(r['physical_qty'], 3),
            netRevenue: toNum(r['net_revenue'], 2),
            stockValuePurchase: svp,
            stockValueSharePct:
              totalStockPurchase > 0 ? toNum((svp / totalStockPurchase) * 100, 2) : 0,
            stockValueRetail: toNum(r['stock_value_retail'], 2),
          };
        }),
        strategicRoles: roleRows.map((r) => ({
          role: toStr(r['strategic_role']),
          skuCount: toInt(r['sku_count']),
          netRevenue: toNum(r['net_revenue'], 2),
          stockValuePurchase: toNum(r['stock_value_purchase'], 2),
        })),
      };
    }),

    safeSection('basketAndCrossSell', async () => {
      const [runRow] = await queryRows(sql`
        SELECT id, window_start, window_end, published_at
        FROM analytics_calc_runs
        WHERE metric_family = 'product_relations' AND is_published = TRUE
        LIMIT 1
      `);
      if (!runRow?.['id']) {
        return { publishedRun: null, summary: null, topPairs: [] };
      }
      const runId = String(runRow['id']);

      const [summaryRow] = await queryRows(sql`
        SELECT
          COUNT(*)::int AS total_pairs,
          COUNT(*) FILTER (WHERE low_support_flag = FALSE)::int AS reliable_pairs,
          COUNT(*) FILTER (WHERE companion_in_stock_now = FALSE)::int AS companion_oos_pairs,
          AVG(lift) AS avg_lift,
          MAX(lift) AS max_lift
        FROM analytics_basket_pairs
        WHERE calc_run_id = ${runId}::uuid
      `);

      const topPairRows = await queryRows(sql`
        SELECT
          pa.name AS anchor_name,
          COALESCE(ca.name, 'Без категории') AS anchor_category,
          pc.name AS companion_name,
          COALESCE(cc.name, 'Без категории') AS companion_category,
          bp.co_purchase_checks_count,
          bp.support,
          bp.confidence,
          bp.lift,
          bp.companion_revenue_total,
          bp.companion_in_stock_now,
          bp.low_support_flag
        FROM analytics_basket_pairs bp
        JOIN products pa ON pa.id = bp.anchor_product_id
        LEFT JOIN categories ca ON ca.id = pa.category_id
        JOIN products pc ON pc.id = bp.companion_product_id
        LEFT JOIN categories cc ON cc.id = pc.category_id
        WHERE bp.calc_run_id = ${runId}::uuid
        ORDER BY bp.co_purchase_checks_count DESC, bp.lift DESC
        LIMIT 20
      `);

      return {
        publishedRun: {
          windowStart: toIso(runRow['window_start']),
          windowEnd: toIso(runRow['window_end']),
          publishedAt: toIso(runRow['published_at']),
        },
        summary: {
          totalPairs: toInt(summaryRow?.['total_pairs']),
          reliablePairs: toInt(summaryRow?.['reliable_pairs']),
          companionOosPairs: toInt(summaryRow?.['companion_oos_pairs']),
          avgLift: toNullableNum(summaryRow?.['avg_lift'], 2),
          maxLift: toNullableNum(summaryRow?.['max_lift'], 2),
        },
        topPairs: topPairRows.map((r) => ({
          anchorProduct: toStr(r['anchor_name']),
          anchorCategory: toStr(r['anchor_category']),
          companionProduct: toStr(r['companion_name']),
          companionCategory: toStr(r['companion_category']),
          coPurchaseChecksCount: toInt(r['co_purchase_checks_count']),
          support: toNum(r['support'], 4),
          confidence: toNum(r['confidence'], 4),
          lift: toNum(r['lift'], 2),
          companionRevenueTotal: toNum(r['companion_revenue_total'], 2),
          companionInStockNow: r['companion_in_stock_now'] === true,
          lowSupport: r['low_support_flag'] === true,
        })),
      };
    }),

    safeSection('demandForecastAndReplenishment', async () => {
      const [runRow] = await queryRows(sql`
        SELECT id, formula_version, window_start, window_end, reliability_status, published_at
        FROM analytics_calc_runs
        WHERE metric_family = 'stock_forecast' AND is_published = TRUE
        LIMIT 1
      `);
      if (!runRow?.['id']) {
        return { publishedRun: null, byModel: [], byRecommendation: [], byHorizon: [] };
      }
      const runId = String(runRow['id']);

      const [byModelRows, byRecRows, byHorizonRows] = await Promise.all([
        queryRows(sql`
          SELECT
            COALESCE(model_used, 'none') AS model_used,
            COUNT(*)::int AS forecasts_count,
            COUNT(*) FILTER (WHERE fallback_triggered = TRUE)::int AS fallback_count,
            AVG(backtest_wape) FILTER (WHERE backtest_wape IS NOT NULL) AS avg_wape,
            AVG(backtest_mase) FILTER (WHERE backtest_mase IS NOT NULL) AS avg_mase,
            AVG(backtest_bias) FILTER (WHERE backtest_bias IS NOT NULL) AS avg_bias
          FROM analytics_demand_forecasts
          WHERE calc_run_id = ${runId}::uuid
            AND entity_level = 'product'
          GROUP BY 1
          ORDER BY forecasts_count DESC
        `),
        queryRows(sql`
          SELECT
            COALESCE(recommendation_type, 'none') AS recommendation_type,
            COUNT(*)::int AS items_count,
            COUNT(*) FILTER (WHERE rop_blocked = TRUE)::int AS rop_blocked_count,
            COALESCE(SUM(recommended_reorder_qty), 0) AS total_recommended_reorder_qty
          FROM analytics_demand_forecasts
          WHERE calc_run_id = ${runId}::uuid
            AND entity_level = 'product'
          GROUP BY 1
          ORDER BY items_count DESC
        `),
        queryRows(sql`
          SELECT
            entity_level,
            horizon_months,
            COUNT(*)::int AS entities_count,
            COALESCE(SUM(point_forecast_qty), 0) AS total_point_forecast_qty,
            COUNT(*) FILTER (WHERE rop_blocked = TRUE)::int AS rop_blocked_count
          FROM analytics_demand_forecasts
          WHERE calc_run_id = ${runId}::uuid
          GROUP BY 1, 2
          ORDER BY 1 ASC, 2 ASC
        `),
      ]);

      return {
        publishedRun: {
          formulaVersion: toStr(runRow['formula_version']),
          windowStart: toIso(runRow['window_start']),
          windowEnd: toIso(runRow['window_end']),
          reliabilityStatus: toStr(runRow['reliability_status']),
          publishedAt: toIso(runRow['published_at']),
        },
        byModel: byModelRows.map((r) => ({
          modelUsed: toStr(r['model_used']),
          forecastsCount: toInt(r['forecasts_count']),
          fallbackCount: toInt(r['fallback_count']),
          avgWape: toNullableNum(r['avg_wape'], 4),
          avgMase: toNullableNum(r['avg_mase'], 4),
          avgBias: toNullableNum(r['avg_bias'], 4),
        })),
        byRecommendation: byRecRows.map((r) => ({
          recommendationType: toStr(r['recommendation_type']),
          itemsCount: toInt(r['items_count']),
          ropBlockedCount: toInt(r['rop_blocked_count']),
          totalRecommendedReorderQty: toNum(r['total_recommended_reorder_qty'], 2),
        })),
        byHorizon: byHorizonRows.map((r) => ({
          entityLevel: toStr(r['entity_level']),
          horizonMonths: toInt(r['horizon_months']),
          entitiesCount: toInt(r['entities_count']),
          totalPointForecastQty: toNum(r['total_point_forecast_qty'], 2),
          ropBlockedCount: toInt(r['rop_blocked_count']),
        })),
      };
    }),

    safeSection('unmetDemand', async () => {
      const [summaryRow] = await queryRows(sql`
        SELECT
          COUNT(*)::int AS total_entries,
          COALESCE(SUM(COALESCE(requested_qty, 1)), 0) AS total_requested_qty,
          COALESCE(SUM(COALESCE(requested_qty, 1) * COALESCE(estimated_unit_price, 0)), 0) AS estimated_lost_revenue,
          MIN(created_at) AS first_entry_at,
          MAX(created_at) AS last_entry_at
        FROM unmet_demand_entries
      `);

      const [byReasonRows, byOutcomeRows, byChannelRows, byCategoryRows] = await Promise.all([
        queryRows(sql`
          SELECT
            COALESCE(reason_code, 'unspecified') AS reason_code,
            COUNT(*)::int AS entries_count,
            COALESCE(SUM(COALESCE(requested_qty, 1) * COALESCE(estimated_unit_price, 0)), 0) AS estimated_lost_revenue
          FROM unmet_demand_entries
          GROUP BY 1
          ORDER BY entries_count DESC
        `),
        queryRows(sql`
          SELECT
            COALESCE(analog_outcome, 'unspecified') AS analog_outcome,
            COUNT(*)::int AS entries_count
          FROM unmet_demand_entries
          GROUP BY 1
          ORDER BY entries_count DESC
        `),
        queryRows(sql`
          SELECT
            COALESCE(channel, 'unspecified') AS channel,
            COUNT(*)::int AS entries_count
          FROM unmet_demand_entries
          GROUP BY 1
          ORDER BY entries_count DESC
        `),
        queryRows(sql`
          SELECT
            COALESCE(c.name, 'Без категории') AS category_name,
            COUNT(*)::int AS entries_count,
            COALESCE(SUM(COALESCE(u.requested_qty, 1) * COALESCE(u.estimated_unit_price, 0)), 0) AS estimated_lost_revenue
          FROM unmet_demand_entries u
          LEFT JOIN categories c ON c.id = u.category_id
          GROUP BY 1
          ORDER BY entries_count DESC
          LIMIT 15
        `),
      ]);

      return {
        summary: {
          totalEntries: toInt(summaryRow?.['total_entries']),
          totalRequestedQty: toNum(summaryRow?.['total_requested_qty'], 2),
          estimatedLostRevenue: toNum(summaryRow?.['estimated_lost_revenue'], 2),
          firstEntryAt: toIso(summaryRow?.['first_entry_at']),
          lastEntryAt: toIso(summaryRow?.['last_entry_at']),
        },
        byReason: byReasonRows.map((r) => ({
          reasonCode: toStr(r['reason_code']),
          entriesCount: toInt(r['entries_count']),
          estimatedLostRevenue: toNum(r['estimated_lost_revenue'], 2),
        })),
        byAnalogOutcome: byOutcomeRows.map((r) => ({
          analogOutcome: toStr(r['analog_outcome']),
          entriesCount: toInt(r['entries_count']),
        })),
        byChannel: byChannelRows.map((r) => ({
          channel: toStr(r['channel']),
          entriesCount: toInt(r['entries_count']),
        })),
        byCategoryTop15: byCategoryRows.map((r) => ({
          category: toStr(r['category_name']),
          entriesCount: toInt(r['entries_count']),
          estimatedLostRevenue: toNum(r['estimated_lost_revenue'], 2),
        })),
      };
    }),

    safeSection('customersAndRfm', async () => {
      const [overviewRow] = await queryRows(sql`
        WITH customer_sales AS (
          SELECT
            customer_id,
            COUNT(*)::int AS checks_count,
            COALESCE(SUM(total_amount), 0) AS total_spent
          FROM sales
          WHERE status = 'posted'
            AND is_pre_cutover_test = FALSE
            AND customer_id IS NOT NULL
          GROUP BY customer_id
        )
        SELECT
          COUNT(*)::int AS total_active_customers,
          COUNT(*) FILTER (WHERE c.gender = 'male')::int AS gender_male,
          COUNT(*) FILTER (WHERE c.gender = 'female')::int AS gender_female,
          COUNT(*) FILTER (WHERE c.gender = 'other')::int AS gender_other,
          COUNT(*) FILTER (WHERE c.gender IS NULL)::int AS gender_unspecified,
          COUNT(*) FILTER (WHERE c.personal_discount_pct IS NOT NULL AND c.personal_discount_pct > 0)::int AS with_personal_discount,
          COALESCE(SUM(c.loyalty_bonus_balance), 0) AS total_loyalty_bonus_balance,
          COUNT(*) FILTER (WHERE COALESCE(cs.checks_count, 0) >= 1)::int AS buyers_1_plus,
          COUNT(*) FILTER (WHERE COALESCE(cs.checks_count, 0) >= 2)::int AS repeat_buyers_2_plus,
          COUNT(*) FILTER (WHERE COALESCE(cs.checks_count, 0) >= 3)::int AS loyal_buyers_3_plus
        FROM customers c
        LEFT JOIN customer_sales cs ON cs.customer_id = c.id
        WHERE c.is_active = TRUE
          AND c.archived_at IS NULL
          AND c.merged_into_customer_id IS NULL
          AND c.is_pre_cutover_test = FALSE
      `);

      const [rfmRunRow] = await queryRows(sql`
        SELECT id, window_start, window_end, reliability_status, published_at
        FROM analytics_calc_runs
        WHERE metric_family = 'customer_metrics' AND is_published = TRUE
        LIMIT 1
      `);

      let rfmSegments: Array<{
        segment: string | null;
        customersCount: number;
        customersSharePct: number;
        purchasesCount: number;
        netSpent: number;
        netSpentSharePct: number;
        avgCheck: number | null;
        avgRecencyDays: number | null;
      }> = [];

      if (rfmRunRow?.['id']) {
        const runId = String(rfmRunRow['id']);
        const rfmRows = await queryRows(sql`
          SELECT
            COALESCE(rfm_segment, 'no_purchases') AS segment,
            COUNT(*)::int AS customers_count,
            COALESCE(SUM(purchases_count), 0)::int AS purchases_count,
            COALESCE(SUM(net_spent), 0) AS net_spent,
            AVG(avg_check) FILTER (WHERE avg_check IS NOT NULL) AS avg_check,
            AVG(recency_days) FILTER (WHERE recency_days IS NOT NULL) AS avg_recency_days
          FROM customer_metrics
          WHERE calc_run_id = ${runId}::uuid
          GROUP BY 1
          ORDER BY net_spent DESC, customers_count DESC
        `);

        const totalRfmCustomers = rfmRows.reduce((acc, r) => acc + toInt(r['customers_count']), 0);
        const totalRfmSpent = rfmRows.reduce((acc, r) => acc + toNum(r['net_spent'], 2), 0);

        rfmSegments = rfmRows.map((r) => {
          const cnt = toInt(r['customers_count']);
          const spent = toNum(r['net_spent'], 2);
          return {
            segment: toStr(r['segment']),
            customersCount: cnt,
            customersSharePct:
              totalRfmCustomers > 0 ? toNum((cnt / totalRfmCustomers) * 100, 2) : 0,
            purchasesCount: toInt(r['purchases_count']),
            netSpent: spent,
            netSpentSharePct: totalRfmSpent > 0 ? toNum((spent / totalRfmSpent) * 100, 2) : 0,
            avgCheck: toNullableNum(r['avg_check'], 2),
            avgRecencyDays: toNullableNum(r['avg_recency_days'], 1),
          };
        });
      }

      const buyers1 = toInt(overviewRow?.['buyers_1_plus']);
      const buyers2 = toInt(overviewRow?.['repeat_buyers_2_plus']);

      return {
        piiExcluded: true,
        overview: {
          totalActiveCustomers: toInt(overviewRow?.['total_active_customers']),
          buyers1Plus: buyers1,
          repeatBuyers2Plus: buyers2,
          repeatPurchaseRatePct: buyers1 > 0 ? toNum((buyers2 / buyers1) * 100, 2) : 0,
          loyalBuyers3Plus: toInt(overviewRow?.['loyal_buyers_3_plus']),
          withPersonalDiscount: toInt(overviewRow?.['with_personal_discount']),
          totalLoyaltyBonusBalance: toNum(overviewRow?.['total_loyalty_bonus_balance'], 2),
          genderBreakdown: {
            male: toInt(overviewRow?.['gender_male']),
            female: toInt(overviewRow?.['gender_female']),
            other: toInt(overviewRow?.['gender_other']),
            unspecified: toInt(overviewRow?.['gender_unspecified']),
          },
        },
        rfmRun: rfmRunRow?.['id']
          ? {
              windowStart: toIso(rfmRunRow['window_start']),
              windowEnd: toIso(rfmRunRow['window_end']),
              reliabilityStatus: toStr(rfmRunRow['reliability_status']),
              publishedAt: toIso(rfmRunRow['published_at']),
            }
          : null,
        rfmSegments,
      };
    }),

    safeSection('purchasingAndSuppliers', async () => {
      const [suppliersRow] = await queryRows(sql`
        SELECT
          COUNT(*)::int AS total_suppliers,
          COUNT(*) FILTER (WHERE is_active = TRUE)::int AS active_suppliers,
          (
            SELECT COUNT(DISTINCT supplier_id)::int
            FROM purchase_receipts
            WHERE status = 'posted' AND is_pre_cutover_test = FALSE AND supplier_id IS NOT NULL
          ) AS suppliers_with_posted_receipts
        FROM suppliers
      `);

      const [receiptsTotalsRow] = await queryRows(sql`
        SELECT
          COUNT(*)::int AS posted_receipts_count,
          COALESCE(SUM(subtotal_amount), 0) AS subtotal_amount,
          COALESCE(SUM(discount_amount), 0) AS discount_amount,
          COALESCE(SUM(extra_costs_amount), 0) AS extra_costs_amount,
          COALESCE(SUM(total_amount), 0) AS total_amount,
          COALESCE(AVG(total_amount), 0) AS avg_receipt_amount
        FROM purchase_receipts
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
      `);

      const receiptsByYearRows = await queryRows(sql`
        SELECT
          EXTRACT(YEAR FROM received_at AT TIME ZONE 'Europe/Samara')::int AS year,
          COUNT(*)::int AS receipts_count,
          COALESCE(SUM(total_amount), 0) AS total_amount
        FROM purchase_receipts
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
        GROUP BY 1
        ORDER BY 1 ASC
      `);

      const receiptsByMonthRows = await queryRows(sql`
        SELECT
          to_char(received_at AT TIME ZONE 'Europe/Samara', 'YYYY-MM') AS month,
          COUNT(*)::int AS receipts_count,
          COALESCE(SUM(total_amount), 0) AS total_amount
        FROM purchase_receipts
        WHERE status = 'posted'
          AND is_pre_cutover_test = FALSE
        GROUP BY 1
        ORDER BY 1 DESC
        LIMIT 36
      `);

      const movementsByTypeRows = await queryRows(sql`
        SELECT
          movement_type,
          COUNT(*)::int AS movements_count,
          COALESCE(SUM(qty_delta), 0) AS net_qty_delta
        FROM stock_movements
        WHERE is_pre_cutover_test = FALSE
          AND is_reversal = FALSE
        GROUP BY 1
        ORDER BY movements_count DESC
      `);

      let purchaseOrdersByStatus: Array<{
        status: string | null;
        ordersCount: number;
        totalAmount: number;
      }> = [];
      try {
        const poRows = await queryRows(sql`
          SELECT
            status,
            COUNT(*)::int AS orders_count,
            COALESCE(SUM(total_amount), 0) AS total_amount
          FROM purchase_orders
          WHERE is_pre_cutover_test = FALSE
          GROUP BY status
          ORDER BY orders_count DESC
        `);
        purchaseOrdersByStatus = poRows.map((r) => ({
          status: toStr(r['status']),
          ordersCount: toInt(r['orders_count']),
          totalAmount: toNum(r['total_amount'], 2),
        }));
      } catch {
        purchaseOrdersByStatus = [];
      }

      return {
        suppliersOverview: {
          totalSuppliers: toInt(suppliersRow?.['total_suppliers']),
          activeSuppliers: toInt(suppliersRow?.['active_suppliers']),
          suppliersWithPostedReceipts: toInt(suppliersRow?.['suppliers_with_posted_receipts']),
        },
        purchaseOrdersByStatus,
        purchaseReceipts: {
          postedCount: toInt(receiptsTotalsRow?.['posted_receipts_count']),
          subtotalAmount: toNum(receiptsTotalsRow?.['subtotal_amount'], 2),
          discountAmount: toNum(receiptsTotalsRow?.['discount_amount'], 2),
          extraCostsAmount: toNum(receiptsTotalsRow?.['extra_costs_amount'], 2),
          totalAmount: toNum(receiptsTotalsRow?.['total_amount'], 2),
          avgReceiptAmount: toNum(receiptsTotalsRow?.['avg_receipt_amount'], 2),
          byYear: receiptsByYearRows.map((r) => ({
            year: toInt(r['year']),
            receiptsCount: toInt(r['receipts_count']),
            totalAmount: toNum(r['total_amount'], 2),
          })),
          byMonth: receiptsByMonthRows
            .map((r) => ({
              month: toStr(r['month']),
              receiptsCount: toInt(r['receipts_count']),
              totalAmount: toNum(r['total_amount'], 2),
            }))
            .reverse(),
        },
        stockMovementsByType: movementsByTypeRows.map((r) => ({
          movementType: toStr(r['movement_type']),
          movementsCount: toInt(r['movements_count']),
          netQtyDelta: toNum(r['net_qty_delta'], 3),
        })),
      };
    }),
  ]);

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'web_ui',
    action: 'system.export_analytics_summary',
    entityType: 'system_report',
    newValues: {
      schemaVersion: '1.0',
      piiExcluded: true,
      generatedAt,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return {
    meta: {
      schemaVersion: '1.0',
      generatedAt,
      storeName: 'ГАНСЛИНГЕР',
      storeTimezone: 'Europe/Samara',
      currency: 'RUB',
      piiExcluded: true,
      dataHorizon: metaHorizon,
      publishedAnalyticsRuns: publishedRuns,
    },
    catalogAndStock,
    salesAndMargin,
    assortmentAbcXyzAndHealth,
    basketAndCrossSell,
    demandForecastAndReplenishment,
    unmetDemand,
    customersAndRfm,
    purchasingAndSuppliers,
  };
}
