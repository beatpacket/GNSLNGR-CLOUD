import { sql } from 'drizzle-orm';
import {
  computeEffectiveSaleItemUnitPrice,
  type ReturnAuditEntryDto,
  type ReturnCostLayerDto,
  type ReturnDetailDto,
  type ReturnItemCondition,
  type ReturnLineDetailDto,
  type ReturnListItemDto,
  type ReturnMovementDto,
  type ReturnRefundMethodSummary,
  type ReturnRestockDecision,
  type ReturnSaleSearchItemDto,
  type ReturnsListQueryInput,
  type ReturnsListResponse,
  type ReturnSource,
  type ReturnsSummaryResponse,
  type ReturnStatus,
  type ReturnableSaleDetailDto,
  type ReturnableSaleItemDto,
} from '../../../shared/index.ts';
import type { DbExecutor } from '../infrastructure/database/pool.ts';
import { parseScaledDecimal, formatScaledDecimal } from '../services/fifo-cost.service.ts';

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? '');
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toNullableStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

export interface ReturnsRepoVisibility {
  costVisible: boolean;
  movementsVisible: boolean;
  customerContactsVisible: boolean;
}

export interface ReturnsRepoCapabilities {
  canWrite: boolean;
  canPost: boolean;
  canCancel: boolean;
  canReturnWithoutSale: boolean;
  canOverridePrice: boolean;
}

export async function getReturnsSummaryRepo(
  db: DbExecutor,
  costVisible: boolean,
  capabilities: ReturnsRepoCapabilities,
): Promise<ReturnsSummaryResponse> {
  const res = await db.execute(sql`
    SELECT
      count(*)::int AS total_returns,
      count(*) FILTER (WHERE source = 'erp')::int AS erp_returns,
      count(*) FILTER (WHERE source = 'cloudshop')::int AS cloudshop_returns,
      count(*) FILTER (WHERE status = 'draft')::int AS draft_count,
      count(*) FILTER (WHERE status = 'pending_review')::int AS pending_review_count,
      count(*) FILTER (WHERE status = 'posted')::int AS posted_count,
      count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count,
      COALESCE(SUM(total_amount) FILTER (WHERE status = 'posted'), 0)::numeric(14,2)::text AS posted_refund_total,
      COALESCE(SUM(total_amount) FILTER (WHERE status = 'posted' AND source = 'erp'), 0)::numeric(14,2)::text AS erp_posted_refund_total
    FROM returns
    WHERE return_type = 'customer_return'
      AND is_pre_cutover_test = FALSE
  `);

  const row = normalizeRows<Record<string, unknown>>(res)[0] ?? {};
  return {
    totalReturns: Number(row['total_returns'] ?? 0),
    erpReturns: Number(row['erp_returns'] ?? 0),
    cloudshopReturns: Number(row['cloudshop_returns'] ?? 0),
    draftCount: Number(row['draft_count'] ?? 0),
    pendingReviewCount: Number(row['pending_review_count'] ?? 0),
    postedCount: Number(row['posted_count'] ?? 0),
    cancelledCount: Number(row['cancelled_count'] ?? 0),
    postedRefundTotal: String(row['posted_refund_total'] ?? '0.00'),
    erpPostedRefundTotal: String(row['erp_posted_refund_total'] ?? '0.00'),
    costVisible,
    ...capabilities,
  };
}

export async function listReturnsRepo(
  db: DbExecutor,
  query: ReturnsListQueryInput,
  costVisible: boolean,
): Promise<ReturnsListResponse> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  const conditions = [sql`r.return_type = 'customer_return'`];

  if (query.status && query.status !== 'all') {
    conditions.push(sql`r.status = ${query.status}`);
  }
  if (query.source && query.source !== 'all') {
    conditions.push(sql`r.source = ${query.source}`);
  }
  if (query.linked === 'with_sale') {
    conditions.push(sql`r.original_sale_id IS NOT NULL`);
  } else if (query.linked === 'without_sale') {
    conditions.push(sql`r.original_sale_id IS NULL`);
  }
  if (query.warehouseId) {
    conditions.push(sql`r.warehouse_id = ${query.warehouseId}::uuid`);
  }
  if (query.customerId) {
    conditions.push(sql`r.customer_id = ${query.customerId}::uuid`);
  }
  if (query.originalSaleId) {
    conditions.push(sql`r.original_sale_id = ${query.originalSaleId}::uuid`);
  }
  if (query.dateFrom) {
    conditions.push(sql`r.returned_at >= ${`${query.dateFrom}T00:00:00.000Z`}::timestamptz`);
  }
  if (query.dateTo) {
    conditions.push(sql`r.returned_at < (${query.dateTo}::date + interval '1 day')::timestamptz`);
  }
  if (query.q && query.q.trim().length > 0) {
    const pattern = `%${query.q.trim()}%`;
    conditions.push(sql`(
      r.return_number ILIKE ${pattern}
      OR COALESCE(s.sale_number, '') ILIKE ${pattern}
      OR COALESCE(c.full_name, '') ILIKE ${pattern}
    )`);
  }

  const whereClause = sql.join(conditions, sql` AND `);

  const sortCol = (() => {
    switch (query.sortBy) {
      case 'total_amount':
        return sql`r.total_amount`;
      case 'return_number':
        return sql`r.return_number`;
      case 'created_at':
        return sql`r.created_at`;
      case 'returned_at':
      default:
        return sql`r.returned_at`;
    }
  })();
  const sortDir = query.sortDir === 'asc' ? sql`ASC` : sql`DESC`;

  const countRes = await db.execute(sql`
    SELECT count(*)::int AS total
    FROM returns r
    LEFT JOIN sales s ON s.id = r.original_sale_id
    LEFT JOIN customers c ON c.id = r.customer_id
    WHERE ${whereClause}
  `);
  const total = Number(normalizeRows<{ total: number }>(countRes)[0]?.total ?? 0);

  const listRes = await db.execute(sql`
    SELECT
      r.id,
      r.return_number,
      r.source,
      r.status,
      r.warehouse_id,
      w.name AS warehouse_name,
      r.original_sale_id,
      s.sale_number AS original_sale_number,
      r.customer_id,
      c.full_name AS customer_name,
      r.returned_at,
      r.posted_at,
      r.total_amount::numeric(14,2)::text AS total_amount,
      r.total_cost::numeric(14,2)::text AS total_cost,
      r.cost_completeness,
      r.refund_method_summary,
      r.reason_code,
      r.version,
      r.is_pre_cutover_test,
      r.created_at,
      (SELECT count(*)::int FROM return_items ri WHERE ri.return_id = r.id) AS items_count
    FROM returns r
    JOIN warehouses w ON w.id = r.warehouse_id
    LEFT JOIN sales s ON s.id = r.original_sale_id
    LEFT JOIN customers c ON c.id = r.customer_id
    WHERE ${whereClause}
    ORDER BY ${sortCol} ${sortDir}, r.created_at DESC, r.id DESC
    LIMIT ${pageSize} OFFSET ${offset}
  `);

  const items: ReturnListItemDto[] = normalizeRows<Record<string, unknown>>(listRes).map((row) => ({
    id: String(row['id']),
    returnNumber: String(row['return_number']),
    source: String(row['source']) as ReturnSource,
    status: String(row['status']) as ReturnStatus,
    warehouseId: String(row['warehouse_id']),
    warehouseName: String(row['warehouse_name']),
    originalSaleId: toNullableStr(row['original_sale_id']),
    originalSaleNumber: toNullableStr(row['original_sale_number']),
    customerId: toNullableStr(row['customer_id']),
    customerName: toNullableStr(row['customer_name']),
    returnedAt: toIso(row['returned_at']),
    postedAt: toNullableIso(row['posted_at']),
    totalAmount: String(row['total_amount'] ?? '0.00'),
    totalCost: costVisible ? toNullableStr(row['total_cost']) : null,
    costCompleteness: costVisible
      ? ((toNullableStr(row['cost_completeness']) as 'full' | 'partial' | 'missing' | null) ?? null)
      : null,
    refundMethodSummary: (toNullableStr(row['refund_method_summary']) as ReturnRefundMethodSummary | null) ?? null,
    reasonCode: toNullableStr(row['reason_code']),
    itemsCount: Number(row['items_count'] ?? 0),
    version: Number(row['version'] ?? 1),
    isPreCutoverTest: Boolean(row['is_pre_cutover_test']),
    createdAt: toIso(row['created_at']),
  }));

  return {
    items,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
    costVisible,
  };
}

export async function getReturnDetailRepo(
  db: DbExecutor,
  returnId: string,
  visibility: ReturnsRepoVisibility,
): Promise<ReturnDetailDto | null> {
  const headerRes = await db.execute(sql`
    SELECT
      r.id,
      r.return_number,
      r.return_type,
      r.source,
      r.status,
      r.warehouse_id,
      w.name AS warehouse_name,
      r.original_sale_id,
      s.sale_number AS original_sale_number,
      s.source AS original_sale_source,
      r.customer_id,
      c.full_name AS customer_full_name,
      c.phone_normalized AS customer_phone,
      c.email AS customer_email,
      r.returned_at,
      r.posted_at,
      r.cancelled_at,
      r.cancel_reason,
      r.total_amount::numeric(14,2)::text AS total_amount,
      r.total_cost::numeric(14,2)::text AS total_cost,
      r.cost_completeness,
      r.refund_method_summary,
      r.reason_code,
      r.reason_note,
      r.idempotency_key,
      r.copied_from_id,
      r.version,
      r.is_pre_cutover_test,
      r.created_by_user_id,
      uc.full_name AS actor_name,
      r.posted_by_user_id,
      up.full_name AS posted_by_name,
      r.cancelled_by_user_id,
      ux.full_name AS cancelled_by_name,
      r.created_at,
      r.updated_at
    FROM returns r
    JOIN warehouses w ON w.id = r.warehouse_id
    LEFT JOIN sales s ON s.id = r.original_sale_id
    LEFT JOIN customers c ON c.id = r.customer_id
    LEFT JOIN users uc ON uc.id = r.created_by_user_id
    LEFT JOIN users up ON up.id = r.posted_by_user_id
    LEFT JOIN users ux ON ux.id = r.cancelled_by_user_id
    WHERE r.id = ${returnId}::uuid
    LIMIT 1
  `);

  const h = normalizeRows<Record<string, unknown>>(headerRes)[0];
  if (!h) return null;

  const itemsRes = await db.execute(sql`
    SELECT
      ri.id,
      ri.original_sale_item_id,
      ri.product_id,
      COALESCE(ri.product_name_snapshot, p.name) AS product_name,
      COALESCE(ri.sku_snapshot, p.sku) AS sku,
      p.unit,
      ri.qty::numeric(14,3)::text AS qty,
      ri.unit_price::numeric(14,2)::text AS unit_price,
      ri.line_total::numeric(14,2)::text AS line_total,
      ri.unit_cost::numeric(14,2)::text AS unit_cost,
      ri.cost_source,
      ri.item_condition,
      ri.restock_decision,
      ri.note
    FROM return_items ri
    JOIN products p ON p.id = ri.product_id
    WHERE ri.return_id = ${returnId}::uuid
    ORDER BY ri.id ASC
  `);

  const items: ReturnLineDetailDto[] = normalizeRows<Record<string, unknown>>(itemsRes).map((r) => ({
    id: String(r['id']),
    originalSaleItemId: toNullableStr(r['original_sale_item_id']),
    productId: String(r['product_id']),
    productName: String(r['product_name'] ?? ''),
    sku: toNullableStr(r['sku']),
    unit: toNullableStr(r['unit']),
    qty: String(r['qty'] ?? '0.000'),
    unitPrice: String(r['unit_price'] ?? '0.00'),
    lineTotal: String(r['line_total'] ?? '0.00'),
    unitCost: visibility.costVisible ? toNullableStr(r['unit_cost']) : null,
    costSource: visibility.costVisible ? toNullableStr(r['cost_source']) : null,
    itemCondition: String(r['item_condition'] ?? 'unknown') as ReturnItemCondition,
    restockDecision: String(r['restock_decision'] ?? 'restock') as ReturnRestockDecision,
    note: toNullableStr(r['note']),
  }));

  let movements: ReturnMovementDto[] = [];
  let costLayers: ReturnCostLayerDto[] = [];

  if (visibility.movementsVisible) {
    const movRes = await db.execute(sql`
      SELECT
        m.id,
        m.product_id,
        p.name AS product_name,
        m.movement_type,
        m.qty_delta::numeric(14,3)::text AS qty_delta,
        m.unit_cost::numeric(14,2)::text AS unit_cost,
        m.cost_source,
        m.unit_price::numeric(14,2)::text AS unit_price,
        m.is_reversal,
        m.reversal_of_movement_id,
        m.occurred_at
      FROM stock_movements m
      JOIN products p ON p.id = m.product_id
      WHERE m.document_type = 'return'
        AND m.document_id = ${returnId}::uuid
      ORDER BY m.occurred_at ASC, m.created_at ASC, m.id ASC
    `);

    movements = normalizeRows<Record<string, unknown>>(movRes).map((r) => ({
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name'] ?? ''),
      movementType: String(r['movement_type']),
      qtyDelta: String(r['qty_delta'] ?? '0.000'),
      unitCost: visibility.costVisible ? toNullableStr(r['unit_cost']) : null,
      costSource: visibility.costVisible ? toNullableStr(r['cost_source']) : null,
      unitPrice: toNullableStr(r['unit_price']),
      isReversal: Boolean(r['is_reversal']),
      reversalOfMovementId: toNullableStr(r['reversal_of_movement_id']),
      occurredAt: toIso(r['occurred_at']),
    }));

    const layerRes = await db.execute(sql`
      SELECT
        l.id,
        l.product_id,
        p.name AS product_name,
        l.source_movement_id,
        l.original_qty::numeric(14,3)::text AS original_qty,
        l.remaining_qty::numeric(14,3)::text AS remaining_qty,
        l.unit_cost::numeric(14,2)::text AS unit_cost,
        l.cost_source,
        l.is_closed,
        l.is_voided
      FROM inventory_cost_layers l
      JOIN products p ON p.id = l.product_id
      WHERE l.document_type = 'return'
        AND l.document_id = ${returnId}::uuid
      ORDER BY l.created_at ASC, l.id ASC
    `);

    costLayers = normalizeRows<Record<string, unknown>>(layerRes).map((r) => ({
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name'] ?? ''),
      sourceMovementId: String(r['source_movement_id']),
      originalQty: String(r['original_qty'] ?? '0.000'),
      remainingQty: String(r['remaining_qty'] ?? '0.000'),
      unitCost: visibility.costVisible ? toNullableStr(r['unit_cost']) : null,
      costSource: visibility.costVisible ? String(r['cost_source'] ?? 'unknown') : 'masked',
      isClosed: Boolean(r['is_closed']),
      isVoided: Boolean(r['is_voided']),
    }));
  }

  const auditRes = await db.execute(sql`
    SELECT
      a.id,
      a.action,
      a.actor_user_id,
      u.full_name AS actor_name,
      a.result,
      a.created_at
    FROM audit_logs a
    LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.entity_type = 'return'
      AND a.entity_id = ${returnId}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT 100
  `);

  const auditLogs: ReturnAuditEntryDto[] = normalizeRows<Record<string, unknown>>(auditRes).map((r) => ({
    id: String(r['id']),
    action: String(r['action']),
    actorUserId: toNullableStr(r['actor_user_id']),
    actorName: toNullableStr(r['actor_name']),
    result: String(r['result']),
    createdAt: toIso(r['created_at']),
  }));

  const customerId = toNullableStr(h['customer_id']);
  return {
    id: String(h['id']),
    returnNumber: String(h['return_number']),
    returnType: String(h['return_type']) as 'customer_return' | 'supplier_return',
    source: String(h['source']) as ReturnSource,
    status: String(h['status']) as ReturnStatus,
    warehouseId: String(h['warehouse_id']),
    warehouseName: String(h['warehouse_name']),
    originalSaleId: toNullableStr(h['original_sale_id']),
    originalSaleNumber: toNullableStr(h['original_sale_number']),
    originalSaleSource: (toNullableStr(h['original_sale_source']) as ReturnSource | null) ?? null,
    customer: customerId
      ? {
          id: customerId,
          fullName: String(h['customer_full_name'] ?? ''),
          phone: visibility.customerContactsVisible ? toNullableStr(h['customer_phone']) : null,
          email: visibility.customerContactsVisible ? toNullableStr(h['customer_email']) : null,
        }
      : null,
    returnedAt: toIso(h['returned_at']),
    postedAt: toNullableIso(h['posted_at']),
    cancelledAt: toNullableIso(h['cancelled_at']),
    cancelReason: toNullableStr(h['cancel_reason']),
    totalAmount: String(h['total_amount'] ?? '0.00'),
    totalCost: visibility.costVisible ? toNullableStr(h['total_cost']) : null,
    costCompleteness: visibility.costVisible
      ? ((toNullableStr(h['cost_completeness']) as 'full' | 'partial' | 'missing' | null) ?? null)
      : null,
    refundMethodSummary: (toNullableStr(h['refund_method_summary']) as ReturnRefundMethodSummary | null) ?? null,
    reasonCode: toNullableStr(h['reason_code']),
    reasonNote: toNullableStr(h['reason_note']),
    idempotencyKey: toNullableStr(h['idempotency_key']),
    copiedFromId: toNullableStr(h['copied_from_id']),
    version: Number(h['version'] ?? 1),
    isPreCutoverTest: Boolean(h['is_pre_cutover_test']),
    actorUserId: toNullableStr(h['created_by_user_id']),
    actorName: toNullableStr(h['actor_name']),
    postedByUserId: toNullableStr(h['posted_by_user_id']),
    postedByName: toNullableStr(h['posted_by_name']),
    cancelledByUserId: toNullableStr(h['cancelled_by_user_id']),
    cancelledByName: toNullableStr(h['cancelled_by_name']),
    createdAt: toIso(h['created_at']),
    updatedAt: toIso(h['updated_at']),
    items,
    movements,
    costLayers,
    auditLogs,
    costVisible: visibility.costVisible,
    movementsVisible: visibility.movementsVisible,
    customerContactsVisible: visibility.customerContactsVisible,
  };
}

export async function searchPostedSalesForReturnRepo(
  db: DbExecutor,
  q: string,
  limit: number,
): Promise<ReturnSaleSearchItemDto[]> {
  const safeLimit = Math.min(30, Math.max(1, limit));
  const trimmed = q.trim();
  const whereSearch = trimmed
    ? sql`AND (s.sale_number ILIKE ${`%${trimmed}%`} OR COALESCE(c.full_name, '') ILIKE ${`%${trimmed}%`})`
    : sql``;

  const res = await db.execute(sql`
    SELECT
      s.id,
      s.sale_number,
      s.source,
      s.sold_at,
      s.warehouse_id,
      w.name AS warehouse_name,
      s.customer_id,
      c.full_name AS customer_name,
      s.total_amount::numeric(14,2)::text AS total_amount,
      s.payment_method_summary,
      EXISTS (
        SELECT 1
        FROM sale_items si
        WHERE si.sale_id = s.id
          AND si.product_id IS NOT NULL
          AND si.qty > COALESCE((
            SELECT SUM(ri.qty)
            FROM return_items ri
            JOIN returns r ON r.id = ri.return_id
            WHERE ri.original_sale_item_id = si.id
              AND r.return_type = 'customer_return'
              AND r.status IN ('posted', 'draft', 'pending_review')
          ), 0)
      ) AS has_returnable_items
    FROM sales s
    JOIN warehouses w ON w.id = s.warehouse_id
    LEFT JOIN customers c ON c.id = s.customer_id
    WHERE s.status = 'posted'
      ${whereSearch}
    ORDER BY s.sold_at DESC, s.created_at DESC
    LIMIT ${safeLimit}
  `);

  return normalizeRows<Record<string, unknown>>(res).map((r) => ({
    id: String(r['id']),
    saleNumber: String(r['sale_number']),
    source: String(r['source']) as ReturnSource,
    soldAt: toIso(r['sold_at']),
    warehouseId: String(r['warehouse_id']),
    warehouseName: String(r['warehouse_name']),
    customerId: toNullableStr(r['customer_id']),
    customerName: toNullableStr(r['customer_name']),
    totalAmount: String(r['total_amount'] ?? '0.00'),
    paymentMethodSummary: toNullableStr(r['payment_method_summary']),
    hasReturnableItems: Boolean(r['has_returnable_items']),
  }));
}

export async function getReturnableSaleDetailRepo(
  db: DbExecutor,
  saleId: string,
  costVisible: boolean,
  excludeReturnId?: string | null,
): Promise<ReturnableSaleDetailDto | null> {
  const headerRes = await db.execute(sql`
    SELECT
      s.id,
      s.sale_number,
      s.source,
      s.status,
      s.sold_at,
      s.warehouse_id,
      w.name AS warehouse_name,
      s.customer_id,
      c.full_name AS customer_name,
      s.total_amount::numeric(14,2)::text AS total_amount,
      s.payment_method_summary
    FROM sales s
    JOIN warehouses w ON w.id = s.warehouse_id
    LEFT JOIN customers c ON c.id = s.customer_id
    WHERE s.id = ${saleId}::uuid
    LIMIT 1
  `);
  const h = normalizeRows<Record<string, unknown>>(headerRes)[0];
  if (!h) return null;

  const excludeClause = excludeReturnId
    ? sql`AND r.id <> ${excludeReturnId}::uuid`
    : sql``;

  const itemsRes = await db.execute(sql`
    SELECT
      si.id AS sale_item_id,
      si.product_id,
      COALESCE(si.product_name_snapshot, p.name, 'Товар') AS product_name,
      COALESCE(si.sku_snapshot, p.sku) AS sku,
      p.unit,
      si.qty::numeric(14,3)::text AS sold_qty,
      si.unit_price::numeric(14,2)::text AS sale_unit_price,
      si.line_total::numeric(14,2)::text AS sale_line_total,
      si.unit_cost::numeric(14,2)::text AS unit_cost,
      COALESCE((
        SELECT SUM(ri.qty)
        FROM return_items ri
        JOIN returns r ON r.id = ri.return_id
        WHERE ri.original_sale_item_id = si.id
          AND r.return_type = 'customer_return'
          AND r.status = 'posted'
          ${excludeClause}
      ), 0)::numeric(14,3)::text AS posted_returned_qty,
      COALESCE((
        SELECT SUM(ri.qty)
        FROM return_items ri
        JOIN returns r ON r.id = ri.return_id
        WHERE ri.original_sale_item_id = si.id
          AND r.return_type = 'customer_return'
          AND r.status IN ('draft', 'pending_review')
          ${excludeClause}
      ), 0)::numeric(14,3)::text AS pending_returned_qty,
      COALESCE((
        SELECT SUM(ri.line_total)
        FROM return_items ri
        JOIN returns r ON r.id = ri.return_id
        WHERE ri.original_sale_item_id = si.id
          AND r.return_type = 'customer_return'
          AND r.status = 'posted'
          ${excludeClause}
      ), 0)::numeric(14,2)::text AS posted_refunded_amount
    FROM sale_items si
    LEFT JOIN products p ON p.id = si.product_id
    WHERE si.sale_id = ${saleId}::uuid
    ORDER BY si.id ASC
  `);

  const items: ReturnableSaleItemDto[] = normalizeRows<Record<string, unknown>>(itemsRes).map((r) => {
    const soldQtyStr = String(r['sold_qty'] ?? '0.000');
    const saleLineTotalStr = String(r['sale_line_total'] ?? '0.00');
    const postedReturnedStr = String(r['posted_returned_qty'] ?? '0.000');
    const pendingReturnedStr = String(r['pending_returned_qty'] ?? '0.000');
    const postedRefundedStr = String(r['posted_refunded_amount'] ?? '0.00');

    const soldMilli = parseScaledDecimal(soldQtyStr, 3, 'sold_qty');
    const postedMilli = parseScaledDecimal(postedReturnedStr, 3, 'posted_returned_qty');
    const pendingMilli = parseScaledDecimal(pendingReturnedStr, 3, 'pending_returned_qty');
    const remMilli = soldMilli - postedMilli - pendingMilli;
    const safeRemMilli = remMilli > 0n ? remMilli : 0n;

    const lineTotalCents = parseScaledDecimal(saleLineTotalStr, 2, 'sale_line_total');
    const postedRefundCents = parseScaledDecimal(postedRefundedStr, 2, 'posted_refunded_amount');
    const safeRemCents = lineTotalCents > postedRefundCents ? lineTotalCents - postedRefundCents : 0n;

    let effectiveUnitPrice = String(r['sale_unit_price'] ?? '0.00');
    if (soldMilli > 0n && lineTotalCents >= 0n) {
      effectiveUnitPrice = computeEffectiveSaleItemUnitPrice(soldQtyStr, saleLineTotalStr);
    }

    return {
      saleItemId: String(r['sale_item_id']),
      productId: toNullableStr(r['product_id']),
      productName: String(r['product_name'] ?? ''),
      sku: toNullableStr(r['sku']),
      unit: toNullableStr(r['unit']),
      soldQty: soldQtyStr,
      saleUnitPrice: String(r['sale_unit_price'] ?? '0.00'),
      saleLineTotal: saleLineTotalStr,
      effectiveUnitPrice,
      postedReturnedQty: postedReturnedStr,
      pendingReturnedQty: pendingReturnedStr,
      postedRefundedAmount: postedRefundedStr,
      remainingQty: formatScaledDecimal(safeRemMilli, 3),
      remainingRefundableAmount: formatScaledDecimal(safeRemCents, 2),
      unitCost: costVisible ? toNullableStr(r['unit_cost']) : null,
    };
  });

  const customerId = toNullableStr(h['customer_id']);
  return {
    saleId: String(h['id']),
    saleNumber: String(h['sale_number']),
    source: String(h['source']) as ReturnSource,
    status: String(h['status']),
    soldAt: toIso(h['sold_at']),
    warehouseId: String(h['warehouse_id']),
    warehouseName: String(h['warehouse_name']),
    customer: customerId
      ? {
          id: customerId,
          fullName: String(h['customer_name'] ?? ''),
        }
      : null,
    totalAmount: String(h['total_amount'] ?? '0.00'),
    paymentMethodSummary: toNullableStr(h['payment_method_summary']),
    items,
  };
}
