import { type SQL, sql } from 'drizzle-orm';
import type {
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
  SaleSortBy,
  SaleSource,
  SaleStatus,
} from '../../../shared/index.ts';
import { db, type DbExecutor } from '../infrastructure/database/pool.ts';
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

export async function getSalesSummaryRepo(executor: DbExecutor = db): Promise<RawSalesSummary> {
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
    ${whereSql}
    ORDER BY ${sortCol} ${sortDirSql}, s.id DESC
    LIMIT ${pageSize}
    OFFSET ${offset}
  `);

  const rows = normalizeRows<Record<string, unknown>>(itemsRes);
  const items: SaleListItemDto[] = rows.map((r) => ({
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
    hasReturns: Boolean(r['has_returns']),
    version: toInt(r['version'] ?? 1),
    isPreCutoverTest: Boolean(r['is_pre_cutover_test']),
    createdAt: toIso(r['created_at']),
  }));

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

export async function searchSalesProductsRepo(
  params: { q: string; warehouseId?: string; limit: number },
  executor: DbExecutor = db,
): Promise<SalesProductSearchItemDto[]> {
  const trimmed = params.q.trim();
  const like = trimmed ? `%${escapeLikePattern(trimmed)}%` : null;
  const searchCond = like
    ? sql`AND (
        p.name ILIKE ${like} ESCAPE '\\'
        OR COALESCE(p.sku, '') ILIKE ${like} ESCAPE '\\'
        OR COALESCE(p.primary_barcode, '') ILIKE ${like} ESCAPE '\\'
        OR COALESCE(p.external_code, '') ILIKE ${like} ESCAPE '\\'
      )`
    : sql``;

  const balJoin = params.warehouseId
    ? sql`LEFT JOIN inventory_balances ib ON ib.product_id = p.id AND ib.warehouse_id = ${params.warehouseId}::uuid`
    : sql`LEFT JOIN inventory_balances ib ON FALSE`;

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
      ib.physical_qty::text AS physical_qty,
      ib.ledger_qty::text AS ledger_qty,
      COALESCE(ib.external_sync_status, 'unknown') AS external_sync_status
    FROM products p
    ${balJoin}
    WHERE p.product_kind <> 'parent_template'
      AND p.is_active = TRUE
      AND p.is_deleted_externally = FALSE
      ${searchCond}
    ORDER BY
      CASE WHEN ${like ?? ''} <> '' AND p.primary_barcode = ${trimmed} THEN 0 ELSE 1 END,
      lower(p.name) ASC,
      p.id ASC
    LIMIT ${Math.min(50, Math.max(1, params.limit))}
  `);

  return normalizeRows<Record<string, unknown>>(res).map((r) => {
    const syncStatus = String(r['external_sync_status'] ?? 'unknown');
    const physRaw = r['physical_qty'];
    const isUnknown = params.warehouseId ? (physRaw !== null ? syncStatus !== 'ok' : false) : false;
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
    };
  });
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
