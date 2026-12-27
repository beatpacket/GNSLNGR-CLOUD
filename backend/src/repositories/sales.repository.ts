import { type SQL, sql } from 'drizzle-orm';
import type {
  PosRelatedProductItemDto,
  SaleAuditEntryDto,
  SaleChannel,
  SaleDetailDto,
  SaleFifoAllocationDto,
  SaleLineDetailDto,
  SaleLinkedReturnDto,
  SaleListItemDto,
  SaleMovementDto,
  SaleNegativeQueueItemDto,
  SalePaymentMethodSummary,
  SalesCustomerSearchItemDto,
  SalesListQueryInput,
  SalesProductSearchItemDto,
  SalesSummaryQueryInput,
  SaleSortBy,
  SaleSource,
  SaleStatus,
} from '../../../shared/index.ts';
import { db, type DbExecutor } from '../infrastructure/database/pool.ts';
import {
  buildComplementaryHintPlan,
  convertEnLayoutToRu,
  rankPosProductMatches,
  stemRuToken,
  tokenizeQuery,
} from '../modules/pos/pos-smart-search.ts';
import { escapeLikePattern } from './products.repository.ts';

function toInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return null;
}

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

export interface RawSalesSummary {
  totalSales: number;
  erpSales: number;
  cloudshopSales: number;
  draftCount: number;
  pendingReviewCount: number;
  postedCount: number;
  cancelledCount: number;
  postedRevenueTotal: string;
  erpPostedRevenueTotal: string;
}

export async function getSalesSummaryRepo(
  filter: SalesSummaryQueryInput = {},
  executor: DbExecutor = db,
): Promise<RawSalesSummary> {
  const conditions: SQL[] = [];
  if (filter.warehouseId) {
    conditions.push(sql`warehouse_id = ${filter.warehouseId}::uuid`);
  }
  if (filter.dateFrom) {
    conditions.push(sql`sold_at >= (${filter.dateFrom}::date)::timestamptz`);
  }
  if (filter.dateTo) {
    conditions.push(sql`sold_at < ((${filter.dateTo}::date) + interval '1 day')::timestamptz`);
  }
  const whereSql = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

  const res = await executor.execute(sql`
    SELECT
      count(*)::int AS total_sales,
      count(*) FILTER (WHERE source = 'erp')::int AS erp_sales,
      count(*) FILTER (WHERE source = 'cloudshop')::int AS cloudshop_sales,
      count(*) FILTER (WHERE status = 'draft')::int AS draft_count,
      count(*) FILTER (WHERE status = 'pending_review')::int AS pending_review_count,
      count(*) FILTER (WHERE status = 'posted')::int AS posted_count,
      count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count,
      COALESCE(sum(total_amount) FILTER (WHERE status = 'posted'), 0)::numeric(14,2)::text AS posted_revenue_total,
      COALESCE(sum(total_amount) FILTER (WHERE status = 'posted' AND source = 'erp'), 0)::numeric(14,2)::text AS erp_posted_revenue_total
    FROM sales
    ${whereSql}
  `);
  const row = normalizeRows<Record<string, unknown>>(res)[0] ?? {};
  return {
    totalSales: toInt(row['total_sales']),
    erpSales: toInt(row['erp_sales']),
    cloudshopSales: toInt(row['cloudshop_sales']),
    draftCount: toInt(row['draft_count']),
    pendingReviewCount: toInt(row['pending_review_count']),
    postedCount: toInt(row['posted_count']),
    cancelledCount: toInt(row['cancelled_count']),
    postedRevenueTotal: String(row['posted_revenue_total'] ?? '0.00'),
    erpPostedRevenueTotal: String(row['erp_posted_revenue_total'] ?? '0.00'),
  };
}

function resolveSortColumn(sortBy: SaleSortBy): SQL {
  switch (sortBy) {
    case 'total_amount':
      return sql`s.total_amount`;
    case 'sale_number':
      return sql`s.sale_number`;
    case 'created_at':
      return sql`s.created_at`;
    case 'sold_at':
    default:
      return sql`s.sold_at`;
  }
}

export async function listSalesRepo(
  query: SalesListQueryInput,
  executor: DbExecutor = db,
): Promise<{ items: SaleListItemDto[]; total: number }> {
  const conditions: SQL[] = [];

  if (query.status && query.status !== 'all') {
    conditions.push(sql`s.status = ${query.status}`);
  }
  if (query.source && query.source !== 'all') {
    conditions.push(sql`s.source = ${query.source}`);
  }
  if (query.channel && query.channel !== 'all') {
    conditions.push(sql`s.channel = ${query.channel}`);
  }
  if (query.warehouseId) {
    conditions.push(sql`s.warehouse_id = ${query.warehouseId}::uuid`);
  }
  if (query.customerId) {
    conditions.push(sql`s.customer_id = ${query.customerId}::uuid`);
  }
  if (query.dateFrom) {
    conditions.push(sql`s.sold_at >= (${query.dateFrom}::date)::timestamptz`);
  }
  if (query.dateTo) {
    conditions.push(sql`s.sold_at < ((${query.dateTo}::date) + interval '1 day')::timestamptz`);
  }
  if (query.q && query.q.trim().length > 0) {
    const like = `%${escapeLikePattern(query.q.trim())}%`;
    conditions.push(sql`(
      s.sale_number ILIKE ${like} ESCAPE '\\'
      OR COALESCE(c.full_name, '') ILIKE ${like} ESCAPE '\\'
      OR COALESCE(s.note, '') ILIKE ${like} ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM sale_items si_q
        LEFT JOIN products p_q ON p_q.id = si_q.product_id
        WHERE si_q.sale_id = s.id
          AND COALESCE(si_q.product_name_snapshot, p_q.name, '') ILIKE ${like} ESCAPE '\\'
      )
    )`);
  }

  const whereSql = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25));
  const offset = (page - 1) * pageSize;
  const sortCol = resolveSortColumn(query.sortBy ?? 'sold_at');
  const sortDirSql = query.sortDir === 'asc' ? sql`ASC` : sql`DESC`;

  const countRes = await executor.execute(sql`
    SELECT count(*)::int AS total
    FROM sales s
    LEFT JOIN customers c ON c.id = s.customer_id
    ${whereSql}
  `);
  const total = toInt(normalizeRows<{ total: unknown }>(countRes)[0]?.total);

  const itemsRes = await executor.execute(sql`
    SELECT
      s.id,
      s.sale_number,
      s.channel,
      s.source,
      s.status,
      s.warehouse_id,
      w.name AS warehouse_name,
      s.customer_id,
      c.full_name AS customer_name,
      s.sold_at,
      s.posted_at,
      s.subtotal_amount::text AS subtotal_amount,
      s.discount_amount::text AS discount_amount,
      s.total_amount::text AS total_amount,
      s.total_cost::text AS total_cost,
      s.cost_completeness,
      s.payment_method_summary,
      s.version,
      s.is_pre_cutover_test,
      s.created_at,
      COALESCE(ic.items_count, 0)::int AS items_count,
      COALESCE(ip.items_preview, '[]'::jsonb) AS items_preview,
      EXISTS (
        SELECT 1 FROM returns r
        WHERE r.original_sale_id = s.id AND r.status <> 'cancelled'
      ) AS has_returns
    FROM sales s
    JOIN warehouses w ON w.id = s.warehouse_id
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS items_count
      FROM sale_items si
      WHERE si.sale_id = s.id
    ) ic ON TRUE
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(
        jsonb_build_object(
          'productName', sub.product_name,
          'qty', sub.qty
        )
        ORDER BY sub.sort_id
      ) AS items_preview
      FROM (
        SELECT
          si.id AS sort_id,
          COALESCE(si.product_name_snapshot, p.name, 'Товар') AS product_name,
          si.qty::text AS qty
        FROM sale_items si
        LEFT JOIN products p ON p.id = si.product_id
        WHERE si.sale_id = s.id
        ORDER BY si.id
        LIMIT 4
      ) sub
    ) ip ON TRUE
    ${whereSql}
    ORDER BY ${sortCol} ${sortDirSql}, s.id DESC
    LIMIT ${pageSize}
    OFFSET ${offset}
  `);

  const rows = normalizeRows<Record<string, unknown>>(itemsRes);
  const items: SaleListItemDto[] = rows.map((r) => {
    const rawPreview = Array.isArray(r['items_preview']) ? (r['items_preview'] as unknown[]) : [];
    const itemsPreview = rawPreview
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => ({
        productName: String(x['productName'] ?? 'Товар'),
        qty: String(x['qty'] ?? '0'),
      }));
    return {
      id: String(r['id']),
      saleNumber: String(r['sale_number']),
      channel: String(r['channel']) as SaleChannel,
      source: String(r['source']) as SaleSource,
      status: String(r['status']) as SaleStatus,
      warehouseId: String(r['warehouse_id']),
      warehouseName: String(r['warehouse_name']),
      customerId: r['customer_id'] ? String(r['customer_id']) : null,
      customerName: r['customer_name'] ? String(r['customer_name']) : null,
      soldAt: toIso(r['sold_at']),
      postedAt: toIsoOrNull(r['posted_at']),
      subtotalAmount: String(r['subtotal_amount'] ?? '0.00'),
      discountAmount: String(r['discount_amount'] ?? '0.00'),
      totalAmount: String(r['total_amount'] ?? '0.00'),
      totalCost: r['total_cost'] !== null && r['total_cost'] !== undefined ? String(r['total_cost']) : null,
      costCompleteness: r['cost_completeness']
        ? (String(r['cost_completeness']) as 'full' | 'partial' | 'missing')
        : null,
      paymentMethodSummary: r['payment_method_summary']
        ? (String(r['payment_method_summary']) as SalePaymentMethodSummary)
        : null,
      itemsCount: toInt(r['items_count']),
      itemsPreview,
      hasReturns: Boolean(r['has_returns']),
      version: toInt(r['version'] ?? 1),
      isPreCutoverTest: Boolean(r['is_pre_cutover_test']),
      createdAt: toIso(r['created_at']),
    };
  });

  return { items, total };
}

export async function getSaleDetailRepo(
  saleId: string,
  executor: DbExecutor = db,
): Promise<Omit<SaleDetailDto, 'costVisible' | 'movementsVisible' | 'customerContactsVisible'> | null> {
  const headerRes = await executor.execute(sql`
    SELECT
      s.id,
      s.sale_number,
      s.channel,
      s.source,
      s.status,
      s.warehouse_id,
      w.name AS warehouse_name,
      s.customer_id,
      c.full_name AS customer_full_name,
      c.phone_normalized AS customer_phone,
      c.email AS customer_email,
      c.personal_discount_pct::text AS customer_personal_discount_pct,
      c.is_active AS customer_is_active,
      c.merged_into_customer_id AS customer_merged_into_id,
      s.sold_at,
      s.posted_at,
      s.cancelled_at,
      s.cancel_reason,
      s.subtotal_amount::text AS subtotal_amount,
      s.discount_amount::text AS discount_amount,
      s.total_amount::text AS total_amount,
      s.total_cost::text AS total_cost,
      s.cost_completeness,
      s.payment_method_summary,
      s.note,
      s.idempotency_key,
      s.copied_from_id,
      s.version,
      s.is_pre_cutover_test,
      s.actor_user_id,
      ua.full_name AS actor_name,
      s.posted_by_user_id,
      up.full_name AS posted_by_name,
      s.cancelled_by_user_id,
      uc.full_name AS cancelled_by_name,
      s.created_at,
      s.updated_at
    FROM sales s
    JOIN warehouses w ON w.id = s.warehouse_id
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN users ua ON ua.id = s.actor_user_id
    LEFT JOIN users up ON up.id = s.posted_by_user_id
    LEFT JOIN users uc ON uc.id = s.cancelled_by_user_id
    WHERE s.id = ${saleId}::uuid
    LIMIT 1
  `);
  const h = normalizeRows<Record<string, unknown>>(headerRes)[0];
  if (!h) return null;

  const [itemsRes, returnsRes, movementsRes, allocsRes, negQueueRes, auditRes] = await Promise.all([
    executor.execute(sql`
      SELECT
        si.id,
        si.product_id,
        si.product_name_snapshot,
        si.sku_snapshot,
        p.unit,
        si.qty::text AS qty,
        si.base_unit_price::text AS base_unit_price,
        si.unit_price::text AS unit_price,
        si.discount_percent::text AS discount_percent,
        si.discount_amount::text AS discount_amount,
        si.line_total::text AS line_total,
        si.unit_cost::text AS unit_cost,
        si.cost_source,
        si.price_override_reason,
        si.note
      FROM sale_items si
      LEFT JOIN products p ON p.id = si.product_id
      WHERE si.sale_id = ${saleId}::uuid
      ORDER BY si.id ASC
    `),
    executor.execute(sql`
      SELECT
        id,
        return_number,
        status,
        returned_at,
        total_amount::text AS total_amount
      FROM returns
      WHERE original_sale_id = ${saleId}::uuid
      ORDER BY returned_at DESC, id DESC
    `),
    executor.execute(sql`
      SELECT
        sm.id,
        sm.product_id,
        p.name AS product_name,
        sm.movement_type,
        sm.qty_delta::text AS qty_delta,
        sm.unit_cost::text AS unit_cost,
        sm.cost_source,
        sm.unit_price::text AS unit_price,
        sm.is_reversal,
        sm.reversal_of_movement_id,
        sm.occurred_at
      FROM stock_movements sm
      JOIN products p ON p.id = sm.product_id
      WHERE sm.document_type = 'sale'
        AND sm.document_id = ${saleId}::uuid
      ORDER BY sm.occurred_at ASC, sm.created_at ASC, sm.id ASC
    `),
    executor.execute(sql`
      SELECT
        a.id,
        a.cost_layer_id,
        a.outflow_movement_id,
        a.product_id,
        p.name AS product_name,
        a.allocated_qty::text AS allocated_qty,
        a.unit_cost::text AS unit_cost,
        a.total_cost::text AS total_cost,
        a.settled_queue_id,
        a.is_reversed,
        a.reversed_at
      FROM inventory_cost_allocations a
      JOIN stock_movements sm ON sm.id = a.outflow_movement_id
      JOIN products p ON p.id = a.product_id
      WHERE sm.document_type = 'sale'
        AND sm.document_id = ${saleId}::uuid
      ORDER BY a.created_at ASC, a.id ASC
    `),
    executor.execute(sql`
      SELECT
        q.id,
        q.product_id,
        p.name AS product_name,
        q.outflow_movement_id,
        q.shortage_qty::text AS shortage_qty,
        q.settled_qty::text AS settled_qty,
        q.status,
        q.occurred_at
      FROM inventory_negative_stock_queue q
      JOIN products p ON p.id = q.product_id
      WHERE q.document_type = 'sale'
        AND q.document_id = ${saleId}::uuid
      ORDER BY q.occurred_at ASC, q.id ASC
    `),
    executor.execute(sql`
      SELECT
        al.id,
        al.action,
        al.actor_user_id,
        u.full_name AS actor_name,
        al.result,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_user_id
      WHERE al.entity_type = 'sale'
        AND al.entity_id = ${saleId}
      ORDER BY al.created_at DESC
      LIMIT 50
    `),
  ]);

  const totalAmountStr = String(h['total_amount'] ?? '0.00');
  const totalCostStr =
    h['total_cost'] !== null && h['total_cost'] !== undefined ? String(h['total_cost']) : null;
  const costCompleteness = h['cost_completeness']
    ? (String(h['cost_completeness']) as 'full' | 'partial' | 'missing')
    : null;

  let grossMargin: string | null = null;
  if (totalCostStr !== null && costCompleteness === 'full') {
    const rev = Number.parseFloat(totalAmountStr);
    const cost = Number.parseFloat(totalCostStr);
    if (Number.isFinite(rev) && Number.isFinite(cost)) {
      grossMargin = (Math.round((rev - cost) * 100) / 100).toFixed(2);
    }
  }

  const items: SaleLineDetailDto[] = normalizeRows<Record<string, unknown>>(itemsRes).map((r) => ({
    id: String(r['id']),
    productId: r['product_id'] ? String(r['product_id']) : null,
    productName: String(r['product_name_snapshot'] ?? ''),
    sku: r['sku_snapshot'] ? String(r['sku_snapshot']) : null,
    unit: r['unit'] ? String(r['unit']) : null,
    qty: String(r['qty'] ?? '0.000'),
    baseUnitPrice:
      r['base_unit_price'] !== null && r['base_unit_price'] !== undefined
        ? String(r['base_unit_price'])
        : null,
    unitPrice: String(r['unit_price'] ?? '0.00'),
    discountPercent:
      r['discount_percent'] !== null && r['discount_percent'] !== undefined
        ? String(r['discount_percent'])
        : null,
    discountAmount: String(r['discount_amount'] ?? '0.00'),
    lineTotal: String(r['line_total'] ?? '0.00'),
    unitCost: r['unit_cost'] !== null && r['unit_cost'] !== undefined ? String(r['unit_cost']) : null,
    costSource: r['cost_source'] ? String(r['cost_source']) : null,
    priceOverrideReason: r['price_override_reason'] ? String(r['price_override_reason']) : null,
    note: r['note'] ? String(r['note']) : null,
  }));

  const linkedReturns: SaleLinkedReturnDto[] = normalizeRows<Record<string, unknown>>(returnsRes).map(
    (r) => ({
      id: String(r['id']),
      returnNumber: String(r['return_number']),
      status: String(r['status']),
      returnedAt: toIso(r['returned_at']),
      totalAmount: String(r['total_amount'] ?? '0.00'),
    }),
  );

  const movements: SaleMovementDto[] = normalizeRows<Record<string, unknown>>(movementsRes).map(
    (r) => ({
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      movementType: String(r['movement_type']),
      qtyDelta: String(r['qty_delta']),
      unitCost: r['unit_cost'] !== null && r['unit_cost'] !== undefined ? String(r['unit_cost']) : null,
      costSource: r['cost_source'] ? String(r['cost_source']) : null,
      unitPrice:
        r['unit_price'] !== null && r['unit_price'] !== undefined ? String(r['unit_price']) : null,
      isReversal: Boolean(r['is_reversal']),
      reversalOfMovementId: r['reversal_of_movement_id']
        ? String(r['reversal_of_movement_id'])
        : null,
      occurredAt: toIso(r['occurred_at']),
    }),
  );

  const fifoAllocations: SaleFifoAllocationDto[] = normalizeRows<Record<string, unknown>>(
    allocsRes,
  ).map((r) => ({
    id: String(r['id']),
    costLayerId: String(r['cost_layer_id']),
    outflowMovementId: String(r['outflow_movement_id']),
    productId: String(r['product_id']),
    productName: String(r['product_name']),
    allocatedQty: String(r['allocated_qty']),
    unitCost: r['unit_cost'] !== null && r['unit_cost'] !== undefined ? String(r['unit_cost']) : null,
    totalCost:
      r['total_cost'] !== null && r['total_cost'] !== undefined ? String(r['total_cost']) : null,
    settledQueueId: r['settled_queue_id'] ? String(r['settled_queue_id']) : null,
    isReversed: Boolean(r['is_reversed']),
    reversedAt: toIsoOrNull(r['reversed_at']),
  }));

  const negativeQueueEntries: SaleNegativeQueueItemDto[] = normalizeRows<Record<string, unknown>>(
    negQueueRes,
  ).map((r) => ({
    id: String(r['id']),
    productId: String(r['product_id']),
    productName: String(r['product_name']),
    outflowMovementId: String(r['outflow_movement_id']),
    shortageQty: String(r['shortage_qty']),
    settledQty: String(r['settled_qty']),
    status: String(r['status']),
    occurredAt: toIso(r['occurred_at']),
  }));

  const auditLogs: SaleAuditEntryDto[] = normalizeRows<Record<string, unknown>>(auditRes).map(
    (r) => ({
      id: String(r['id']),
      action: String(r['action']),
      actorUserId: r['actor_user_id'] ? String(r['actor_user_id']) : null,
      actorName: r['actor_name'] ? String(r['actor_name']) : null,
      result: String(r['result']),
      createdAt: toIso(r['created_at']),
    }),
  );

  return {
    id: String(h['id']),
    saleNumber: String(h['sale_number']),
    channel: String(h['channel']) as SaleChannel,
    source: String(h['source']) as SaleSource,
    status: String(h['status']) as SaleStatus,
    warehouseId: String(h['warehouse_id']),
    warehouseName: String(h['warehouse_name']),
    customer: h['customer_id']
      ? {
          id: String(h['customer_id']),
          fullName: String(h['customer_full_name'] ?? ''),
          phone: h['customer_phone'] ? String(h['customer_phone']) : null,
          email: h['customer_email'] ? String(h['customer_email']) : null,
          personalDiscountPct:
            h['customer_personal_discount_pct'] !== null &&
            h['customer_personal_discount_pct'] !== undefined
              ? String(h['customer_personal_discount_pct'])
              : null,
          isActive: Boolean(h['customer_is_active']),
          mergedIntoCustomerId: h['customer_merged_into_id']
            ? String(h['customer_merged_into_id'])
            : null,
        }
      : null,
    soldAt: toIso(h['sold_at']),
    postedAt: toIsoOrNull(h['posted_at']),
    cancelledAt: toIsoOrNull(h['cancelled_at']),
    cancelReason: h['cancel_reason'] ? String(h['cancel_reason']) : null,
    subtotalAmount: String(h['subtotal_amount'] ?? '0.00'),
    discountAmount: String(h['discount_amount'] ?? '0.00'),
    totalAmount: totalAmountStr,
    totalCost: totalCostStr,
    grossMargin,
    costCompleteness,
    paymentMethodSummary: h['payment_method_summary']
      ? (String(h['payment_method_summary']) as SalePaymentMethodSummary)
      : null,
    note: h['note'] ? String(h['note']) : null,
    idempotencyKey: h['idempotency_key'] ? String(h['idempotency_key']) : null,
    copiedFromId: h['copied_from_id'] ? String(h['copied_from_id']) : null,
    version: toInt(h['version'] ?? 1),
    isPreCutoverTest: Boolean(h['is_pre_cutover_test']),
    actorUserId: h['actor_user_id'] ? String(h['actor_user_id']) : null,
    actorName: h['actor_name'] ? String(h['actor_name']) : null,
    postedByUserId: h['posted_by_user_id'] ? String(h['posted_by_user_id']) : null,
    postedByName: h['posted_by_name'] ? String(h['posted_by_name']) : null,
    cancelledByUserId: h['cancelled_by_user_id'] ? String(h['cancelled_by_user_id']) : null,
    cancelledByName: h['cancelled_by_name'] ? String(h['cancelled_by_name']) : null,
    createdAt: toIso(h['created_at']),
    updatedAt: toIso(h['updated_at']),
    items,
    linkedReturns,
    movements,
    fifoAllocations,
    negativeQueueEntries,
    auditLogs,
  };
}

function mapProductSearchRow(
  r: Record<string, unknown>,
  warehouseId?: string,
): SalesProductSearchItemDto {
  const syncStatus = String(r['external_sync_status'] ?? 'unknown');
  const physRaw = r['physical_qty'];
  const isUnknown = warehouseId ? (physRaw !== null ? syncStatus !== 'ok' : false) : false;
  return {
    id: String(r['id']),
    name: String(r['name']),
    sku: r['sku'] ? String(r['sku']) : null,
    primaryBarcode: r['primary_barcode'] ? String(r['primary_barcode']) : null,
    unit: String(r['unit'] ?? 'pcs'),
    productKind: String(r['product_kind'] ?? 'simple'),
    retailPrice: String(r['retail_price'] ?? '0.00'),
    isActive: Boolean(r['is_active']),
    physicalQty: physRaw !== null && physRaw !== undefined ? String(physRaw) : null,
    ledgerQty:
      r['ledger_qty'] !== null && r['ledger_qty'] !== undefined ? String(r['ledger_qty']) : null,
    externalSyncStatus: syncStatus,
    isStockUnknown: isUnknown,
    primaryImageUrl: r['primary_image_url'] ? String(r['primary_image_url']) : null,
    categoryId: r['category_id'] ? String(r['category_id']) : null,
    categoryName: r['category_name'] ? String(r['category_name']) : null,
  };
}

async function hydratePrimaryImages(
  items: SalesProductSearchItemDto[],
  executor: DbExecutor,
): Promise<SalesProductSearchItemDto[]> {
  const missingIds = items.filter((item) => !item.primaryImageUrl).map((item) => item.id);
  if (missingIds.length === 0) return items;

  const idList = sql.join(
    missingIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const imgRes = await executor.execute(sql`
    SELECT DISTINCT ON (pi2.product_id)
      pi2.product_id,
      COALESCE(mf2.public_url, pi2.source_url) AS primary_image_url
    FROM product_images pi2
    LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
    WHERE pi2.product_id IN (${idList})
      AND (
        mf2.public_url IS NOT NULL
        OR (pi2.source_url IS NOT NULL AND length(trim(pi2.source_url)) > 0 AND pi2.mirror_status <> 'failed')
      )
    ORDER BY pi2.product_id, pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
  `);
  const imgMap = new Map<string, string>();
  for (const row of normalizeRows<Record<string, unknown>>(imgRes)) {
    const pid = String(row['product_id']);
    const url = row['primary_image_url'] ? String(row['primary_image_url']) : null;
    if (url) imgMap.set(pid, url);
  }
  return items.map((item) => ({
    ...item,
    primaryImageUrl: item.primaryImageUrl ?? imgMap.get(item.id) ?? null,
  }));
}

export async function searchSalesProductsRepo(
  params: { q: string; warehouseId?: string; limit: number },
  executor: DbExecutor = db,
): Promise<SalesProductSearchItemDto[]> {
  const limit = Math.min(50, Math.max(1, params.limit));
  const trimmed = params.q.trim();
  const balJoin = params.warehouseId
    ? sql`LEFT JOIN inventory_balances ib ON ib.product_id = p.id AND ib.warehouse_id = ${params.warehouseId}::uuid`
    : sql`LEFT JOIN inventory_balances ib ON FALSE`;

  // Empty query: fast browse list (in-stock + photo-rich first)
  if (!trimmed) {
    const res = await executor.execute(sql`
      SELECT
        p.id,
        p.name,
        p.sku,
        p.primary_barcode,
        p.unit,
        p.product_kind,
        p.retail_price::text AS retail_price,
        p.is_active,
        p.category_id,
        c.name AS category_name,
        (
          SELECT COALESCE(mf2.public_url, pi2.source_url)
          FROM product_images pi2
          LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
          WHERE pi2.product_id = p.id
            AND (
              mf2.public_url IS NOT NULL
              OR (pi2.source_url IS NOT NULL AND length(trim(pi2.source_url)) > 0 AND pi2.mirror_status <> 'failed')
            )
          ORDER BY pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
          LIMIT 1
        ) AS primary_image_url,
        ib.physical_qty::text AS physical_qty,
        ib.ledger_qty::text AS ledger_qty,
        COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      ${balJoin}
      WHERE p.product_kind <> 'parent_template'
        AND p.is_active = TRUE
        AND p.is_deleted_externally = FALSE
      ORDER BY
        CASE WHEN COALESCE(ib.physical_qty, 0) > 0 THEN 0 ELSE 1 END,
        CASE WHEN EXISTS (SELECT 1 FROM product_images pi3 WHERE pi3.product_id = p.id) THEN 0 ELSE 1 END,
        lower(p.name) ASC,
        p.id ASC
      LIMIT ${limit}
    `);
    return normalizeRows<Record<string, unknown>>(res).map((r) =>
      mapProductSearchRow(r, params.warehouseId),
    );
  }

  // Build broad prefix candidates across original query + EN->RU layout conversion
  const prefixSet = new Set<string>();
  const addTokens = (raw: string) => {
    for (const token of tokenizeQuery(raw)) {
      if (!token) continue;
      prefixSet.add(token.slice(0, Math.min(token.length, 3)));
      const stem = stemRuToken(token);
      if (stem.length >= 3) {
        prefixSet.add(stem.slice(0, Math.min(stem.length, 4)));
      }
    }
  };
  addTokens(trimmed);
  if (/[a-z[\];',.`]/i.test(trimmed)) {
    addTokens(convertEnLayoutToRu(trimmed));
  }

  const prefixes = Array.from(prefixSet).slice(0, 8);
  const orClauses: SQL[] = [
    sql`p.primary_barcode = ${trimmed}`,
    sql`lower(COALESCE(p.sku, '')) = lower(${trimmed})`,
    sql`lower(COALESCE(p.primary_barcode, '')) LIKE ${`${escapeLikePattern(trimmed.toLowerCase())}%`} ESCAPE '\\'`,
  ];
  for (const pref of prefixes) {
    const pat = `%${escapeLikePattern(pref)}%`;
    orClauses.push(sql`replace(lower(p.name), 'ё', 'е') LIKE ${pat} ESCAPE '\\'`);
    orClauses.push(sql`lower(COALESCE(p.sku, '')) LIKE ${pat} ESCAPE '\\'`);
    orClauses.push(sql`lower(COALESCE(p.external_code, '')) LIKE ${pat} ESCAPE '\\'`);
    orClauses.push(sql`replace(lower(COALESCE(c.name, '')), 'ё', 'е') LIKE ${pat} ESCAPE '\\'`);
  }

  const stageARes = await executor.execute(sql`
    SELECT
      p.id,
      p.name,
      p.sku,
      p.primary_barcode,
      p.unit,
      p.product_kind,
      p.retail_price::text AS retail_price,
      p.is_active,
      p.category_id,
      c.name AS category_name,
      ib.physical_qty::text AS physical_qty,
      ib.ledger_qty::text AS ledger_qty,
      COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    ${balJoin}
    WHERE p.product_kind <> 'parent_template'
      AND p.is_active = TRUE
      AND p.is_deleted_externally = FALSE
      AND (${sql.join(orClauses, sql` OR `)})
    ORDER BY
      CASE WHEN p.primary_barcode = ${trimmed} OR lower(COALESCE(p.sku, '')) = lower(${trimmed}) THEN 0 ELSE 1 END,
      CASE WHEN COALESCE(ib.physical_qty, 0) > 0 THEN 0 ELSE 1 END,
      lower(p.name) ASC
    LIMIT 350
  `);

  const stageACandidates = normalizeRows<Record<string, unknown>>(stageARes).map((r) =>
    mapProductSearchRow(r, params.warehouseId),
  );
  let ranked = rankPosProductMatches(stageACandidates, trimmed, limit);

  // Ultra-loyal fallback: if user mistyped the very beginning of words (e.g. "сарела" instead of "стрела"),
  // scan up to 2000 active products in memory (<5ms) so we still find close matches.
  if (ranked.length < Math.min(limit, 8)) {
    const broadRes = await executor.execute(sql`
      SELECT
        p.id,
        p.name,
        p.sku,
        p.primary_barcode,
        p.unit,
        p.product_kind,
        p.retail_price::text AS retail_price,
        p.is_active,
        p.category_id,
        c.name AS category_name,
        ib.physical_qty::text AS physical_qty,
        ib.ledger_qty::text AS ledger_qty,
        COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      ${balJoin}
      WHERE p.product_kind <> 'parent_template'
        AND p.is_active = TRUE
        AND p.is_deleted_externally = FALSE
      ORDER BY
        CASE WHEN COALESCE(ib.physical_qty, 0) > 0 THEN 0 ELSE 1 END,
        lower(p.name) ASC
      LIMIT 2000
    `);
    const broadCandidates = normalizeRows<Record<string, unknown>>(broadRes).map((r) =>
      mapProductSearchRow(r, params.warehouseId),
    );
    const broadRanked = rankPosProductMatches(broadCandidates, trimmed, limit);
    if (broadRanked.length > ranked.length) {
      ranked = broadRanked;
    }
  }

  return hydratePrimaryImages(ranked, executor);
}

export async function getPosRelatedProductsRepo(
  params: { anchorProductIds: string[]; warehouseId?: string; limit: number },
  executor: DbExecutor = db,
): Promise<PosRelatedProductItemDto[]> {
  const limit = Math.min(16, Math.max(1, params.limit));
  const cleanAnchors = Array.from(new Set(params.anchorProductIds.filter(Boolean))).slice(0, 12);
  const balJoin = params.warehouseId
    ? sql`LEFT JOIN inventory_balances ib ON ib.product_id = p.id AND ib.warehouse_id = ${params.warehouseId}::uuid`
    : sql`LEFT JOIN inventory_balances ib ON FALSE`;

  const mapRow = (
    r: Record<string, unknown>,
    relationSource: PosRelatedProductItemDto['relationSource'],
  ): PosRelatedProductItemDto => ({
    ...mapProductSearchRow(r, params.warehouseId),
    relationSource,
  });

  const results: PosRelatedProductItemDto[] = [];
  const seenIds = new Set<string>(cleanAnchors);

  // 1. Published analytics_basket_pairs (real multi-check co-purchases)
  if (cleanAnchors.length > 0) {
    const anchorSqlList = sql.join(
      cleanAnchors.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    try {
      const pairsRes = await executor.execute(sql`
        SELECT
          p.id,
          p.name,
          p.sku,
          p.primary_barcode,
          p.unit,
          p.product_kind,
          p.retail_price::text AS retail_price,
          p.is_active,
          p.category_id,
          c.name AS category_name,
          (
            SELECT COALESCE(mf2.public_url, pi2.source_url)
            FROM product_images pi2
            LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
            WHERE pi2.product_id = p.id
              AND (
                mf2.public_url IS NOT NULL
                OR (pi2.source_url IS NOT NULL AND length(trim(pi2.source_url)) > 0 AND pi2.mirror_status <> 'failed')
              )
            ORDER BY pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
            LIMIT 1
          ) AS primary_image_url,
          ib.physical_qty::text AS physical_qty,
          ib.ledger_qty::text AS ledger_qty,
          COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status,
          MAX(bp.co_purchase_checks_count) AS max_co,
          MAX(bp.lift) AS max_lift
        FROM analytics_basket_pairs bp
        JOIN analytics_calc_runs cr ON cr.id = bp.calc_run_id AND cr.is_published = TRUE AND cr.metric_family = 'product_relations'
        JOIN products p ON p.id = bp.companion_product_id
        LEFT JOIN categories c ON c.id = p.category_id
        ${balJoin}
        WHERE bp.anchor_product_id IN (${anchorSqlList})
          AND bp.companion_product_id NOT IN (${anchorSqlList})
          AND p.product_kind <> 'parent_template'
          AND p.is_active = TRUE
          AND p.is_deleted_externally = FALSE
        GROUP BY p.id, c.name, ib.physical_qty, ib.ledger_qty, ib.external_sync_status
        ORDER BY max_co DESC, max_lift DESC, lower(p.name) ASC
        LIMIT ${limit}
      `);
      for (const row of normalizeRows<Record<string, unknown>>(pairsRes)) {
        const id = String(row['id']);
        if (!seenIds.has(id)) {
          seenIds.add(id);
          results.push(mapRow(row, 'bought_together'));
        }
      }
    } catch {
      // Continue smoothly if analytics tables are empty or not yet populated
    }
  }

  // 2. Live historical co-occurrence directly from posted sales (works before analytics batch runs)
  if (results.length < limit && cleanAnchors.length > 0) {
    const remaining = limit - results.length;
    const anchorSqlList = sql.join(
      cleanAnchors.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const excludeList = sql.join(
      Array.from(seenIds).map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    try {
      const liveCoRes = await executor.execute(sql`
        WITH anchor_sales AS (
          SELECT DISTINCT si.sale_id
          FROM sale_items si
          JOIN sales s ON s.id = si.sale_id
          WHERE si.product_id IN (${anchorSqlList})
            AND s.status = 'posted'
          LIMIT 1500
        )
        SELECT
          p.id,
          p.name,
          p.sku,
          p.primary_barcode,
          p.unit,
          p.product_kind,
          p.retail_price::text AS retail_price,
          p.is_active,
          p.category_id,
          c.name AS category_name,
          (
            SELECT COALESCE(mf2.public_url, pi2.source_url)
            FROM product_images pi2
            LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
            WHERE pi2.product_id = p.id
              AND (
                mf2.public_url IS NOT NULL
                OR (pi2.source_url IS NOT NULL AND length(trim(pi2.source_url)) > 0 AND pi2.mirror_status <> 'failed')
              )
            ORDER BY pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
            LIMIT 1
          ) AS primary_image_url,
          ib.physical_qty::text AS physical_qty,
          ib.ledger_qty::text AS ledger_qty,
          COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status,
          COUNT(DISTINCT si2.sale_id)::int AS co_count
        FROM anchor_sales a
        JOIN sale_items si2 ON si2.sale_id = a.sale_id
        JOIN products p ON p.id = si2.product_id
        LEFT JOIN categories c ON c.id = p.category_id
        ${balJoin}
        WHERE p.id NOT IN (${excludeList})
          AND p.product_kind <> 'parent_template'
          AND p.is_active = TRUE
          AND p.is_deleted_externally = FALSE
        GROUP BY p.id, c.name, ib.physical_qty, ib.ledger_qty, ib.external_sync_status
        ORDER BY
          co_count DESC,
          CASE WHEN COALESCE(ib.physical_qty, 0) > 0 THEN 0 ELSE 1 END,
          lower(p.name) ASC
        LIMIT ${remaining}
      `);
      for (const row of normalizeRows<Record<string, unknown>>(liveCoRes)) {
        const id = String(row['id']);
        if (!seenIds.has(id)) {
          seenIds.add(id);
          results.push(mapRow(row, 'bought_together'));
        }
      }
    } catch {
      // Continue smoothly if no co-purchase history yet
    }
  }

  // Load anchor metadata for complementary upsell & anti-rival filtering
  let anchorCategoryIds: string[] = [];
  let maxAnchorPrice = 0;
  let anchorTexts: string[] = [];

  if (cleanAnchors.length > 0 && results.length < limit) {
    const anchorSqlList = sql.join(
      cleanAnchors.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const anchorRes = await executor.execute(sql`
      SELECT
        p.name,
        p.category_id,
        c.name AS category_name,
        p.retail_price::numeric AS retail_price
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.id IN (${anchorSqlList})
    `);
    const catSet = new Set<string>();
    for (const row of normalizeRows<Record<string, unknown>>(anchorRes)) {
      if (row['name']) anchorTexts.push(String(row['name']));
      if (row['category_name']) anchorTexts.push(String(row['category_name']));
      if (row['category_id']) catSet.add(String(row['category_id']));
      const price = Number.parseFloat(String(row['retail_price'] ?? '0'));
      if (Number.isFinite(price) && price > maxAnchorPrice) {
        maxAnchorPrice = price;
      }
    }
    anchorCategoryIds = Array.from(catSet);
  }

  // 3. Smart Complementary Accessories (e.g. crossbow -> arrows, tips, wax, case, targets — NOT 8 rival crossbows!)
  if (results.length < limit && anchorTexts.length > 0) {
    const remaining = limit - results.length;
    const plan = buildComplementaryHintPlan(anchorTexts);

    if (plan.preferKeywords.length > 0) {
      const preferCond = sql.join(
        plan.preferKeywords.flatMap((kw) => {
          const pat = `%${escapeLikePattern(kw)}%`;
          return [
            sql`replace(lower(p.name), 'ё', 'е') LIKE ${pat} ESCAPE '\\'`,
            sql`replace(lower(COALESCE(c.name, '')), 'ё', 'е') LIKE ${pat} ESCAPE '\\'`,
          ];
        }),
        sql` OR `,
      );

      const excludeNameCond =
        plan.excludeNameKeywords.length > 0
          ? sql`AND NOT (${sql.join(
              plan.excludeNameKeywords.map((kw) => {
                const pat = `%${escapeLikePattern(kw)}%`;
                return sql`replace(lower(p.name), 'ё', 'е') LIKE ${pat} ESCAPE '\\'`;
              }),
              sql` OR `,
            )})`
          : sql``;

      const excludeAnchorCatCond =
        plan.excludeNameKeywords.length > 0 && anchorCategoryIds.length > 0
          ? sql`AND (p.category_id IS NULL OR p.category_id NOT IN (${sql.join(
              anchorCategoryIds.map((cid) => sql`${cid}::uuid`),
              sql`, `,
            )}))`
          : sql``;

      const excludeIdsCond = sql.join(
        Array.from(seenIds).map((id) => sql`${id}::uuid`),
        sql`, `,
      );

      const compRes = await executor.execute(sql`
        SELECT
          p.id,
          p.name,
          p.sku,
          p.primary_barcode,
          p.unit,
          p.product_kind,
          p.retail_price::text AS retail_price,
          p.is_active,
          p.category_id,
          c.name AS category_name,
          (
            SELECT COALESCE(mf2.public_url, pi2.source_url)
            FROM product_images pi2
            LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
            WHERE pi2.product_id = p.id
              AND (
                mf2.public_url IS NOT NULL
                OR (pi2.source_url IS NOT NULL AND length(trim(pi2.source_url)) > 0 AND pi2.mirror_status <> 'failed')
              )
            ORDER BY pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
            LIMIT 1
          ) AS primary_image_url,
          ib.physical_qty::text AS physical_qty,
          ib.ledger_qty::text AS ledger_qty,
          COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
        ${balJoin}
        WHERE p.id NOT IN (${excludeIdsCond})
          AND p.product_kind <> 'parent_template'
          AND p.is_active = TRUE
          AND p.is_deleted_externally = FALSE
          AND (${preferCond})
          ${excludeNameCond}
          ${excludeAnchorCatCond}
        ORDER BY
          CASE WHEN COALESCE(ib.physical_qty, 0) > 0 THEN 0 ELSE 1 END,
          CASE WHEN EXISTS (SELECT 1 FROM product_images pi3 WHERE pi3.product_id = p.id) THEN 0 ELSE 1 END,
          lower(p.name) ASC
        LIMIT ${Math.min(48, remaining * 4)}
      `);

      // Diversify picks across categories (max 2 per category on first pass) so the cashier gets varied suggestions
      const compRows = normalizeRows<Record<string, unknown>>(compRes);
      const catCounts = new Map<string, number>();
      const deferred: Record<string, unknown>[] = [];
      for (const row of compRows) {
        if (results.length >= limit) break;
        const id = String(row['id']);
        if (seenIds.has(id)) continue;
        const catKey = row['category_id'] ? String(row['category_id']) : '__none__';
        const used = catCounts.get(catKey) ?? 0;
        if (used < 2) {
          catCounts.set(catKey, used + 1);
          seenIds.add(id);
          results.push(mapRow(row, 'complementary'));
        } else {
          deferred.push(row);
        }
      }
      for (const row of deferred) {
        if (results.length >= limit) break;
        const id = String(row['id']);
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        results.push(mapRow(row, 'complementary'));
      }
    }
  }

  // 4. Cross-category add-on fallback (lower-priced accessories outside the anchor's own category)
  if (results.length < limit && cleanAnchors.length > 0) {
    const remaining = limit - results.length;
    const excludeIdsCond = sql.join(
      Array.from(seenIds).map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const diffCatCond =
      anchorCategoryIds.length > 0
        ? sql`AND (p.category_id IS NULL OR p.category_id NOT IN (${sql.join(
            anchorCategoryIds.map((cid) => sql`${cid}::uuid`),
            sql`, `,
          )}))`
        : sql``;
    const priceCeiling = maxAnchorPrice > 0 ? Math.max(500, Math.round(maxAnchorPrice * 0.65)) : null;
    const priceCond =
      priceCeiling !== null
        ? sql`AND p.retail_price > 0 AND p.retail_price <= ${priceCeiling}`
        : sql`AND p.retail_price > 0`;

    const addonRes = await executor.execute(sql`
      SELECT
        p.id,
        p.name,
        p.sku,
        p.primary_barcode,
        p.unit,
        p.product_kind,
        p.retail_price::text AS retail_price,
        p.is_active,
        p.category_id,
        c.name AS category_name,
        (
          SELECT COALESCE(mf2.public_url, pi2.source_url)
          FROM product_images pi2
          LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
          WHERE pi2.product_id = p.id
            AND (
              mf2.public_url IS NOT NULL
              OR (pi2.source_url IS NOT NULL AND length(trim(pi2.source_url)) > 0 AND pi2.mirror_status <> 'failed')
            )
          ORDER BY pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
          LIMIT 1
        ) AS primary_image_url,
        ib.physical_qty::text AS physical_qty,
        ib.ledger_qty::text AS ledger_qty,
        COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      ${balJoin}
      WHERE p.id NOT IN (${excludeIdsCond})
        AND p.product_kind <> 'parent_template'
        AND p.is_active = TRUE
        AND p.is_deleted_externally = FALSE
        ${diffCatCond}
        ${priceCond}
      ORDER BY
        CASE WHEN COALESCE(ib.physical_qty, 0) > 0 THEN 0 ELSE 1 END,
        CASE WHEN EXISTS (SELECT 1 FROM product_images pi3 WHERE pi3.product_id = p.id) THEN 0 ELSE 1 END,
        p.retail_price ASC,
        lower(p.name) ASC
      LIMIT ${remaining}
    `);
    for (const row of normalizeRows<Record<string, unknown>>(addonRes)) {
      const id = String(row['id']);
      if (!seenIds.has(id)) {
        seenIds.add(id);
        results.push(mapRow(row, 'complementary'));
      }
    }
  }

  // 5. General photo-rich in-stock catalog picks for remaining slots (e.g. empty cart)
  if (results.length < limit) {
    const remaining = limit - results.length;
    const excludeCond =
      seenIds.size > 0
        ? sql`AND p.id NOT IN (${sql.join(
            Array.from(seenIds).map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`
        : sql``;
    const deprioritizeAnchorCat =
      anchorCategoryIds.length > 0
        ? sql`CASE WHEN p.category_id IN (${sql.join(
            anchorCategoryIds.map((cid) => sql`${cid}::uuid`),
            sql`, `,
          )}) THEN 1 ELSE 0 END,`
        : sql``;

    const popRes = await executor.execute(sql`
      SELECT
        p.id,
        p.name,
        p.sku,
        p.primary_barcode,
        p.unit,
        p.product_kind,
        p.retail_price::text AS retail_price,
        p.is_active,
        p.category_id,
        c.name AS category_name,
        (
          SELECT COALESCE(mf2.public_url, pi2.source_url)
          FROM product_images pi2
          LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
          WHERE pi2.product_id = p.id
            AND (
              mf2.public_url IS NOT NULL
              OR (pi2.source_url IS NOT NULL AND length(trim(pi2.source_url)) > 0 AND pi2.mirror_status <> 'failed')
            )
          ORDER BY pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
          LIMIT 1
        ) AS primary_image_url,
        ib.physical_qty::text AS physical_qty,
        ib.ledger_qty::text AS ledger_qty,
        COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      ${balJoin}
      WHERE p.product_kind <> 'parent_template'
        AND p.is_active = TRUE
        AND p.is_deleted_externally = FALSE
        ${excludeCond}
      ORDER BY
        ${deprioritizeAnchorCat}
        CASE WHEN COALESCE(ib.physical_qty, 0) > 0 THEN 0 ELSE 1 END,
        CASE WHEN EXISTS (SELECT 1 FROM product_images pi3 WHERE pi3.product_id = p.id) THEN 0 ELSE 1 END,
        p.retail_price DESC,
        lower(p.name) ASC
      LIMIT ${remaining}
    `);
    for (const row of normalizeRows<Record<string, unknown>>(popRes)) {
      const id = String(row['id']);
      if (!seenIds.has(id)) {
        seenIds.add(id);
        results.push(mapRow(row, 'popular'));
      }
    }
  }

  return results;
}

export async function searchSalesCustomersRepo(
  params: { q: string; limit: number },
  executor: DbExecutor = db,
): Promise<SalesCustomerSearchItemDto[]> {
  const trimmed = params.q.trim();
  const digits = trimmed.replace(/\D/g, '');
  const like = trimmed ? `%${escapeLikePattern(trimmed)}%` : null;
  const digitsLike = digits.length >= 3 ? `%${digits}%` : null;

  const searchCond = like
    ? digitsLike
      ? sql`AND (
          full_name ILIKE ${like} ESCAPE '\\'
          OR COALESCE(email, '') ILIKE ${like} ESCAPE '\\'
          OR regexp_replace(COALESCE(phone_normalized, ''), '[^0-9]', '', 'g') LIKE ${digitsLike}
        )`
      : sql`AND (
          full_name ILIKE ${like} ESCAPE '\\'
          OR COALESCE(email, '') ILIKE ${like} ESCAPE '\\'
        )`
    : sql``;

  const res = await executor.execute(sql`
    SELECT
      id,
      full_name,
      phone_normalized,
      email,
      personal_discount_pct::text AS personal_discount_pct
    FROM customers
    WHERE is_active = TRUE
      AND archived_at IS NULL
      AND merged_into_customer_id IS NULL
      ${searchCond}
    ORDER BY lower(full_name) ASC, id ASC
    LIMIT ${Math.min(30, Math.max(1, params.limit))}
  `);

  return normalizeRows<Record<string, unknown>>(res).map((r) => ({
    id: String(r['id']),
    fullName: String(r['full_name']),
    phone: r['phone_normalized'] ? String(r['phone_normalized']) : null,
    email: r['email'] ? String(r['email']) : null,
    personalDiscountPct:
      r['personal_discount_pct'] !== null && r['personal_discount_pct'] !== undefined
        ? String(r['personal_discount_pct'])
        : null,
  }));
}
