import { type SQL, sql } from 'drizzle-orm';
import type {
  CancelPurchaseReceiptInput,
  CreatePurchaseReceiptInput,
  ExpenseAllocationMethod,
  OverDeliveryWarningItemDto,
  PostPurchaseReceiptInput,
  PurchaseReceiptDetailDto,
  PurchaseReceiptExpenseDto,
  PurchaseReceiptItemDto,
  PurchaseReceiptListItemDto,
  PurchaseReceiptsQuery,
  UpdatePurchaseReceiptInput,
} from '../../../shared/purchasing-stage3d.ts';
import { db, type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { allocateNextDocumentNumber } from '../repositories/document-sequences.repository.ts';
import { escapeLikePattern } from '../repositories/products.repository.ts';
import { AppError } from './auth.service.ts';
import {
  assertDocumentActionPermission,
  cancelErpDocumentInTx,
  markErpDocumentPostedInTx,
  resolveIsPreCutoverTestInTx,
} from './document-lifecycle.service.ts';
import {
  type CostSourceType,
  createCostLayerAndSettleDeficitsInTx,
  formatScaledDecimal,
  parseScaledDecimal,
  voidInboundCostLayersByMovementInTx,
} from './fifo-cost.service.ts';
import { canViewCostPrices } from './products.service.ts';
import { computePurchaseReceiptExpenseAllocation } from './purchase-expense-allocator.ts';
import { recalculatePurchaseOrderFulfillmentInTx } from './purchasing-orders.service.ts';
import {
  assertPurchasingPermission,
  assertUuid,
  type PurchasingActorContext,
} from './purchasing-suppliers.service.ts';

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? value : d.toISOString();
  }
  return new Date().toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value);
  return s === '' ? null : s;
}

function toDateOnlyString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value).trim();
  return s.length >= 10 ? s.slice(0, 10) : s || null;
}

function extractPgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let i = 0; i < 6 && current && typeof current === 'object'; i += 1) {
    const obj = current as { code?: unknown; cause?: unknown };
    if (typeof obj.code === 'string') return obj.code;
    current = obj.cause;
  }
  return undefined;
}

async function ensureAndLockBalancesSortedInTx(
  tx: DbExecutor,
  warehouseId: string,
  productIds: string[],
): Promise<void> {
  const uniqueProductIds = Array.from(new Set(productIds)).sort((a, b) => a.localeCompare(b));
  for (const productId of uniqueProductIds) {
    await tx.execute(sql`
      INSERT INTO inventory_balances (
        warehouse_id, product_id, physical_qty, ledger_qty,
        reserved_qty, pending_external_outflow_qty, external_sync_status, updated_at
      )
      VALUES (${warehouseId}::uuid, ${productId}::uuid, 0, 0, 0, 0, 'ok', now())
      ON CONFLICT (warehouse_id, product_id) DO NOTHING
    `);
    await tx.execute(sql`
      SELECT id
      FROM inventory_balances
      WHERE warehouse_id = ${warehouseId}::uuid AND product_id = ${productId}::uuid
      FOR UPDATE
    `);
  }
}

async function validateReceiptReferencesInTx(
  tx: DbExecutor,
  params: {
    warehouseId: string;
    supplierId?: string | null;
    purchaseOrderId?: string | null;
    productIds: string[];
    carrierSupplierIds: string[];
  },
): Promise<{ resolvedSupplierId: string | null; poStatus: string | null }> {
  assertUuid(params.warehouseId, 'warehouseId');
  const uniqueProductIds = Array.from(new Set(params.productIds));
  for (const pid of uniqueProductIds) assertUuid(pid, 'productId');

  const whRes = await tx.execute(
    sql`SELECT id, name, is_active FROM warehouses WHERE id = ${params.warehouseId}::uuid LIMIT 1`,
  );
  const wh = normalizeRows<{ id: string; name: string; is_active: boolean }>(whRes)[0];
  if (!wh) throw new AppError(404, 'WAREHOUSE_NOT_FOUND', 'Склад приёмки не найден.');
  if (!wh.is_active) throw new AppError(409, 'WAREHOUSE_INACTIVE', `Склад «${wh.name}» отключён.`);

  let resolvedSupplierId = params.supplierId ?? null;
  let poStatus: string | null = null;

  if (params.purchaseOrderId) {
    assertUuid(params.purchaseOrderId, 'purchaseOrderId');
    const poRes = await tx.execute(sql`
      SELECT id, supplier_id, status, order_number
      FROM purchase_orders
      WHERE id = ${params.purchaseOrderId}::uuid
      LIMIT 1
    `);
    const po = normalizeRows<{
      id: string;
      supplier_id: string;
      status: string;
      order_number: string;
    }>(poRes)[0];
    if (!po) {
      throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Связанный заказ поставщику не найден.');
    }
    if (po.status === 'cancelled') {
      throw new AppError(
        409,
        'PURCHASE_ORDER_CANCELLED',
        `Нельзя оформить поступление по отменённому заказу ${po.order_number}.`,
      );
    }
    if (po.status === 'draft') {
      throw new AppError(
        409,
        'PURCHASE_ORDER_IS_DRAFT',
        `Заказ ${po.order_number} находится в статусе «Черновик». Сначала откройте заказ для приёмки.`,
      );
    }
    if (resolvedSupplierId && resolvedSupplierId !== po.supplier_id) {
      throw new AppError(
        400,
        'SUPPLIER_ORDER_MISMATCH',
        'Поставщик в поступлении должен совпадать с поставщиком выбранного заказа.',
      );
    }
    resolvedSupplierId = po.supplier_id;
    poStatus = po.status;
  }

  if (resolvedSupplierId) {
    assertUuid(resolvedSupplierId, 'supplierId');
    const supRes = await tx.execute(
      sql`SELECT id, name FROM suppliers WHERE id = ${resolvedSupplierId}::uuid LIMIT 1`,
    );
    if (normalizeRows(supRes).length === 0) {
      throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');
    }
  }

  for (const carrierId of Array.from(new Set(params.carrierSupplierIds))) {
    assertUuid(carrierId, 'carrierSupplierId');
    const cRes = await tx.execute(sql`SELECT id FROM suppliers WHERE id = ${carrierId}::uuid LIMIT 1`);
    if (normalizeRows(cRes).length === 0) {
      throw new AppError(404, 'CARRIER_SUPPLIER_NOT_FOUND', 'Указанный перевозчик/контрагент расхода не найден.');
    }
  }

  const prodRes = await tx.execute(sql`
    SELECT id, name, product_kind
    FROM products
    WHERE id IN (${sql.join(
      uniqueProductIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
  `);
  const prodMap = new Map(
    normalizeRows<{ id: string; name: string; product_kind: string }>(prodRes).map((p) => [p.id, p]),
  );
  for (const pid of uniqueProductIds) {
    const prod = prodMap.get(pid);
    if (!prod) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.', { productId: pid });
    }
    if (prod.product_kind === 'parent_template') {
      throw new AppError(
        400,
        'PARENT_TEMPLATE_NOT_STOCKABLE',
        `Товар «${prod.name}» является шаблонным родителем (parent_template) и не может участвовать в поступлении. Выберите конкретный вариант.`,
      );
    }
  }

  return { resolvedSupplierId, poStatus };
}

/* -------------------------------------------------------------------------- */
/* List & Detail                                                              */
/* -------------------------------------------------------------------------- */

export async function listPurchaseReceiptsService(
  actor: PurchasingActorContext,
  query: PurchaseReceiptsQuery,
): Promise<{
  items: PurchaseReceiptListItemDto[];
  total: number;
  page: number;
  limit: number;
  costVisible: boolean;
  totalAmountSum: string | null;
}> {
  assertPurchasingPermission(actor, 'purchases.read');
  const costVisible = canViewCostPrices(actor.permissions);

  const conditions: SQL[] = [sql`1 = 1`];
  if (query.status !== 'all') conditions.push(sql`pr.status = ${query.status}`);
  if (query.source !== 'all') conditions.push(sql`pr.source = ${query.source}`);
  if (query.supplierId) conditions.push(sql`pr.supplier_id = ${query.supplierId}::uuid`);
  if (query.purchaseOrderId) conditions.push(sql`pr.purchase_order_id = ${query.purchaseOrderId}::uuid`);
  if (query.warehouseId) conditions.push(sql`pr.warehouse_id = ${query.warehouseId}::uuid`);
  if (query.dateFrom) {
    conditions.push(sql`pr.received_at >= (${query.dateFrom}::date)::timestamptz`);
  }
  if (query.dateTo) {
    conditions.push(sql`pr.received_at < ((${query.dateTo}::date) + interval '1 day')::timestamptz`);
  }
  if (query.q && query.q.trim().length > 0) {
    const pattern = `%${escapeLikePattern(query.q.trim())}%`;
    conditions.push(sql`(
      pr.receipt_number ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(pr.invoice_number, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(s.name, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(po.order_number, '') ILIKE ${pattern} ESCAPE '\\'
    )`);
  }

  const whereClause = sql.join(conditions, sql` AND `);
  const offset = (query.page - 1) * query.limit;

  const [countRes, rowsRes] = await Promise.all([
    db.execute(sql`
      SELECT
        count(*)::int AS total,
        COALESCE(SUM(pr.total_amount) FILTER (WHERE pr.status <> 'cancelled'), 0)::numeric(14,2)::text AS total_amount_sum
      FROM purchase_receipts pr
      LEFT JOIN suppliers s ON s.id = pr.supplier_id
      LEFT JOIN purchase_orders po ON po.id = pr.purchase_order_id
      WHERE ${whereClause}
    `),
    db.execute(sql`
      SELECT
        pr.id,
        pr.receipt_number,
        pr.status,
        pr.source,
        pr.supplier_id,
        s.name AS supplier_name,
        pr.purchase_order_id,
        po.order_number AS purchase_order_number,
        pr.warehouse_id,
        w.name AS warehouse_name,
        pr.received_at,
        pr.posted_at,
        pr.invoice_number,
        pr.invoice_date,
        pr.subtotal_amount::text AS subtotal_amount,
        pr.extra_costs_amount::text AS extra_costs_amount,
        pr.total_amount::text AS total_amount,
        pr.supplier_payable_amount::text AS supplier_payable_amount,
        pr.expense_allocation_method,
        pr.over_delivery_confirmed,
        (SELECT count(*)::int FROM purchase_receipt_items pri WHERE pri.receipt_id = pr.id) AS items_count
      FROM purchase_receipts pr
      INNER JOIN warehouses w ON w.id = pr.warehouse_id
      LEFT JOIN suppliers s ON s.id = pr.supplier_id
      LEFT JOIN purchase_orders po ON po.id = pr.purchase_order_id
      WHERE ${whereClause}
      ORDER BY pr.received_at DESC, pr.created_at DESC
      LIMIT ${query.limit}
      OFFSET ${offset}
    `),
  ]);

  const aggRow = normalizeRows<{ total: number; total_amount_sum: string | null }>(countRes)[0];
  const total = Number(aggRow?.total ?? 0);
  const totalAmountSum = costVisible ? String(aggRow?.total_amount_sum ?? '0.00') : null;
  const items: PurchaseReceiptListItemDto[] = normalizeRows<Record<string, unknown>>(rowsRes).map(
    (r) => ({
      id: String(r['id']),
      receiptNumber: String(r['receipt_number']),
      status: String(r['status']) as PurchaseReceiptListItemDto['status'],
      source: String(r['source']) === 'erp' ? 'erp' : 'cloudshop',
      supplierId: toNullableString(r['supplier_id']),
      supplierName: toNullableString(r['supplier_name']),
      purchaseOrderId: toNullableString(r['purchase_order_id']),
      purchaseOrderNumber: toNullableString(r['purchase_order_number']),
      warehouseId: String(r['warehouse_id']),
      warehouseName: String(r['warehouse_name']),
      receivedAt: toIso(r['received_at']),
      postedAt: toNullableIso(r['posted_at']),
      invoiceNumber: toNullableString(r['invoice_number']),
      invoiceDate: toDateOnlyString(r['invoice_date']),
      subtotalAmount: costVisible ? String(r['subtotal_amount']) : null,
      extraCostsAmount: costVisible ? String(r['extra_costs_amount']) : null,
      totalAmount: costVisible ? String(r['total_amount']) : null,
      supplierPayableAmount: costVisible ? toNullableString(r['supplier_payable_amount']) : null,
      expenseAllocationMethod: (String(r['expense_allocation_method'] ?? 'by_value') as ExpenseAllocationMethod),
      overDeliveryConfirmed: Boolean(r['over_delivery_confirmed']),
      itemsCount: Number(r['items_count'] ?? 0),
    }),
  );

  return { items, total, page: query.page, limit: query.limit, costVisible, totalAmountSum };
}

export async function getPurchaseReceiptDetailService(
  actor: PurchasingActorContext,
  receiptId: string,
): Promise<PurchaseReceiptDetailDto> {
  assertPurchasingPermission(actor, 'purchases.read');
  assertUuid(receiptId, 'receiptId');
  const costVisible = canViewCostPrices(actor.permissions);

  const [headRes, expensesRes, itemsRes, movementsRes, layersRes] = await Promise.all([
    db.execute(sql`
      SELECT
        pr.id, pr.receipt_number, pr.status, pr.source,
        pr.supplier_id, s.name AS supplier_name,
        pr.purchase_order_id, po.order_number AS purchase_order_number,
        pr.warehouse_id, w.name AS warehouse_name,
        pr.received_at, pr.posted_at, pr.cancelled_at, pr.cancel_reason,
        pr.invoice_number, pr.invoice_date, pr.currency,
        pr.expense_allocation_method,
        pr.subtotal_amount::text AS subtotal_amount,
        pr.discount_amount::text AS discount_amount,
        pr.extra_costs_amount::text AS extra_costs_amount,
        pr.total_amount::text AS total_amount,
        pr.supplier_payable_amount::text AS supplier_payable_amount,
        pr.over_delivery_confirmed, pr.over_delivery_confirmed_at,
        pr.reason, pr.note, pr.copied_from_id, pr.is_pre_cutover_test,
        pr.created_at, pr.updated_at
      FROM purchase_receipts pr
      INNER JOIN warehouses w ON w.id = pr.warehouse_id
      LEFT JOIN suppliers s ON s.id = pr.supplier_id
      LEFT JOIN purchase_orders po ON po.id = pr.purchase_order_id
      WHERE pr.id = ${receiptId}::uuid
      LIMIT 1
    `),
    db.execute(sql`
      SELECT
        e.id, e.expense_type, e.description, e.amount::text AS amount, e.currency,
        e.counterparty_type, e.carrier_supplier_id, cs.name AS carrier_supplier_name,
        e.carrier_name, e.include_in_supplier_payable
      FROM purchase_receipt_expenses e
      LEFT JOIN suppliers cs ON cs.id = e.carrier_supplier_id
      WHERE e.receipt_id = ${receiptId}::uuid
      ORDER BY e.created_at ASC, e.id ASC
    `),
    db.execute(sql`
      SELECT
        pri.id, pri.product_id, p.name AS product_name, p.sku AS product_sku,
        p.unit AS product_unit, pri.purchase_order_item_id,
        pri.ordered_qty_snapshot::text AS ordered_qty_snapshot,
        pri.qty::text AS qty,
        pri.unit_price::text AS unit_price,
        pri.allocated_extra_cost::text AS allocated_extra_cost,
        pri.allocated_extra_unit_cost::text AS allocated_extra_unit_cost,
        pri.landed_unit_cost::text AS landed_unit_cost,
        pri.landed_line_total::text AS landed_line_total,
        pri.line_total::text AS line_total,
        pri.cost_source, pri.supplier_sku,
        pri.is_extra_to_order, pri.over_delivery_qty::text AS over_delivery_qty,
        pri.discrepancy_note, pri.note
      FROM purchase_receipt_items pri
      INNER JOIN products p ON p.id = pri.product_id
      WHERE pri.receipt_id = ${receiptId}::uuid
      ORDER BY pri.id ASC
    `),
    db.execute(sql`
      SELECT
        sm.id, sm.product_id, p.name AS product_name,
        sm.qty_delta::text AS qty_delta, sm.unit_cost::text AS unit_cost,
        sm.cost_source, sm.is_reversal, sm.occurred_at
      FROM stock_movements sm
      INNER JOIN products p ON p.id = sm.product_id
      WHERE sm.document_type = 'purchase_receipt' AND sm.document_id = ${receiptId}::uuid
      ORDER BY sm.occurred_at ASC, sm.created_at ASC
    `),
    db.execute(sql`
      SELECT
        l.id, l.product_id, p.name AS product_name,
        l.original_qty::text AS original_qty,
        l.remaining_qty::text AS remaining_qty,
        l.base_unit_cost::text AS base_unit_cost,
        l.extra_unit_cost::text AS extra_unit_cost,
        l.unit_cost::text AS unit_cost,
        l.cost_source, l.is_closed, l.is_voided
      FROM inventory_cost_layers l
      INNER JOIN products p ON p.id = l.product_id
      WHERE l.document_type = 'purchase_receipt' AND l.document_id = ${receiptId}::uuid
      ORDER BY l.received_at ASC, l.created_at ASC
    `),
  ]);

  const h = normalizeRows<Record<string, unknown>>(headRes)[0];
  if (!h) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ поступления не найден.');
  }

  let separateCarrierCents = 0n;
  const expenses: PurchaseReceiptExpenseDto[] = normalizeRows<Record<string, unknown>>(expensesRes).map(
    (r) => {
      const amtStr = String(r['amount']);
      if (!Boolean(r['include_in_supplier_payable'])) {
        separateCarrierCents += parseScaledDecimal(amtStr, 2, 'expense.amount');
      }
      return {
        id: String(r['id']),
        expenseType: String(r['expense_type']) as PurchaseReceiptExpenseDto['expenseType'],
        description: toNullableString(r['description']),
        amount: costVisible ? amtStr : '0.00',
        currency: String(r['currency'] ?? 'RUB').trim(),
        counterpartyType: String(r['counterparty_type']) as PurchaseReceiptExpenseDto['counterpartyType'],
        carrierSupplierId: toNullableString(r['carrier_supplier_id']),
        carrierSupplierName: toNullableString(r['carrier_supplier_name']),
        carrierName: toNullableString(r['carrier_name']),
        includeInSupplierPayable: Boolean(r['include_in_supplier_payable']),
      };
    },
  );

  const items: PurchaseReceiptItemDto[] = normalizeRows<Record<string, unknown>>(itemsRes).map((r) => {
    const unitPrice = toNullableString(r['unit_price']);
    const qty = String(r['qty']);
    const allocatedExtra = String(r['allocated_extra_cost'] ?? '0.00');
    const landedTotal = toNullableString(r['landed_line_total']) ?? toNullableString(r['line_total']);
    const goodsLineTotal =
      unitPrice !== null
        ? formatScaledDecimal(
            (parseScaledDecimal(qty, 3, 'qty') * parseScaledDecimal(unitPrice, 2, 'unit_price') + 500n) /
              1000n,
            2,
          )
        : null;
    const landedUnitCost = toNullableString(r['landed_unit_cost']) ?? unitPrice;

    return {
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      productSku: toNullableString(r['product_sku']),
      productUnit: String(r['product_unit'] ?? 'шт'),
      purchaseOrderItemId: toNullableString(r['purchase_order_item_id']),
      orderedQtySnapshot: toNullableString(r['ordered_qty_snapshot']),
      qty,
      unitPrice: costVisible ? unitPrice : null,
      goodsLineTotal: costVisible ? goodsLineTotal : null,
      allocatedExtraCost: costVisible ? allocatedExtra : '0.00',
      allocatedExtraUnitCost: costVisible ? String(r['allocated_extra_unit_cost'] ?? '0.00') : '0.00',
      landedUnitCost: costVisible ? landedUnitCost : null,
      landedLineTotal: costVisible ? landedTotal : null,
      costSource: String(r['cost_source'] ?? 'purchase_doc') as PurchaseReceiptItemDto['costSource'],
      supplierSku: toNullableString(r['supplier_sku']),
      isExtraToOrder: Boolean(r['is_extra_to_order']),
      overDeliveryQty: String(r['over_delivery_qty'] ?? '0.000'),
      discrepancyNote: toNullableString(r['discrepancy_note']),
      note: toNullableString(r['note']),
    };
  });

  const movements = normalizeRows<Record<string, unknown>>(movementsRes).map((r) => ({
    id: String(r['id']),
    productId: String(r['product_id']),
    productName: String(r['product_name']),
    qtyDelta: String(r['qty_delta']),
    unitCost: costVisible ? toNullableString(r['unit_cost']) : null,
    costSource: String(r['cost_source']),
    isReversal: Boolean(r['is_reversal']),
    occurredAt: toIso(r['occurred_at']),
  }));

  const fifoLayers = normalizeRows<Record<string, unknown>>(layersRes).map((r) => ({
    id: String(r['id']),
    productId: String(r['product_id']),
    productName: String(r['product_name']),
    originalQty: String(r['original_qty']),
    remainingQty: String(r['remaining_qty']),
    baseUnitCost: costVisible ? toNullableString(r['base_unit_cost']) : null,
    extraUnitCost: costVisible ? String(r['extra_unit_cost'] ?? '0.00') : '0.00',
    unitCost: costVisible ? toNullableString(r['unit_cost']) : null,
    costSource: String(r['cost_source']),
    isClosed: Boolean(r['is_closed']),
    isVoided: Boolean(r['is_voided']),
  }));

  return {
    id: String(h['id']),
    receiptNumber: String(h['receipt_number']),
    status: String(h['status']) as PurchaseReceiptDetailDto['status'],
    source: String(h['source']) === 'erp' ? 'erp' : 'cloudshop',
    supplierId: toNullableString(h['supplier_id']),
    supplierName: toNullableString(h['supplier_name']),
    purchaseOrderId: toNullableString(h['purchase_order_id']),
    purchaseOrderNumber: toNullableString(h['purchase_order_number']),
    warehouseId: String(h['warehouse_id']),
    warehouseName: String(h['warehouse_name']),
    receivedAt: toIso(h['received_at']),
    postedAt: toNullableIso(h['posted_at']),
    cancelledAt: toNullableIso(h['cancelled_at']),
    cancelReason: toNullableString(h['cancel_reason']),
    invoiceNumber: toNullableString(h['invoice_number']),
    invoiceDate: toDateOnlyString(h['invoice_date']),
    currency: String(h['currency'] ?? 'RUB').trim(),
    expenseAllocationMethod: String(h['expense_allocation_method'] ?? 'by_value') as ExpenseAllocationMethod,
    subtotalAmount: costVisible ? String(h['subtotal_amount']) : null,
    discountAmount: costVisible ? String(h['discount_amount']) : null,
    extraCostsAmount: costVisible ? String(h['extra_costs_amount']) : null,
    totalAmount: costVisible ? String(h['total_amount']) : null,
    supplierPayableAmount: costVisible ? toNullableString(h['supplier_payable_amount']) : null,
    separateCarrierExpensesAmount: costVisible
      ? formatScaledDecimal(separateCarrierCents, 2)
      : null,
    overDeliveryConfirmed: Boolean(h['over_delivery_confirmed']),
    overDeliveryConfirmedAt: toNullableIso(h['over_delivery_confirmed_at']),
    reason: toNullableString(h['reason']),
    note: toNullableString(h['note']),
    copiedFromId: toNullableString(h['copied_from_id']),
    isPreCutoverTest: Boolean(h['is_pre_cutover_test']),
    createdAt: toIso(h['created_at']),
    updatedAt: toIso(h['updated_at']),
    expenses,
    items,
    movements,
    fifoLayers,
    costVisible,
  };
}

/* -------------------------------------------------------------------------- */
/* Create / Update Draft / Copy Purchase Receipt                              */
/* -------------------------------------------------------------------------- */

async function insertReceiptLinesAndExpensesInTx(
  tx: DbExecutor,
  params: {
    receiptId: string;
    purchaseOrderId: string | null;
    allocationMethod: ExpenseAllocationMethod;
    discountAmount?: string;
    expenses: CreatePurchaseReceiptInput['expenses'];
    items: CreatePurchaseReceiptInput['items'];
    isPreCutover: boolean;
  },
): Promise<{
  subtotalStr: string;
  discountStr: string;
  extraCostsStr: string;
  totalAmountStr: string;
  supplierPayableStr: string;
}> {
  // Load PO items map if linked to PO
  const poItemMap = new Map<string, { id: string; product_id: string; ordered_qty: string; received_qty: string }>();
  if (params.purchaseOrderId) {
    const poItemsRes = await tx.execute(sql`
      SELECT id, product_id, ordered_qty::text AS ordered_qty, received_qty::text AS received_qty
      FROM purchase_order_items
      WHERE order_id = ${params.purchaseOrderId}::uuid
    `);
    for (const row of normalizeRows<{
      id: string;
      product_id: string;
      ordered_qty: string;
      received_qty: string;
    }>(poItemsRes)) {
      poItemMap.set(row.id, row);
    }
  }

  const normalizedExpenses = params.expenses.map((exp) => {
    const includeInSupplierPayable =
      exp.counterpartyType === 'goods_supplier' ? exp.includeInSupplierPayable !== false : false;
    return {
      ...exp,
      includeInSupplierPayable,
    };
  });

  const alloc = computePurchaseReceiptExpenseAllocation({
    method: params.allocationMethod,
    discountAmount: params.discountAmount ?? '0.00',
    expenses: normalizedExpenses.map((e) => ({
      amount: e.amount,
      counterpartyType: e.counterpartyType,
      includeInSupplierPayable: e.includeInSupplierPayable,
    })),
    items: params.items.map((item) => ({
      qty: item.qty,
      unitPrice: item.costSource === 'unknown' ? null : (item.unitPrice ?? null),
      manualAllocatedExtraCost: item.manualAllocatedExtraCost ?? null,
    })),
  });

  for (const exp of normalizedExpenses) {
    await tx.execute(sql`
      INSERT INTO purchase_receipt_expenses (
        receipt_id, expense_type, description, amount, currency,
        counterparty_type, carrier_supplier_id, carrier_name,
        include_in_supplier_payable, is_pre_cutover_test
      )
      VALUES (
        ${params.receiptId}::uuid,
        ${exp.expenseType},
        ${exp.description?.trim() || null},
        ${formatScaledDecimal(parseScaledDecimal(exp.amount, 2, 'expense.amount'), 2)}::numeric(14,2),
        ${exp.currency ?? 'RUB'},
        ${exp.counterpartyType},
        ${exp.carrierSupplierId ? sql`${exp.carrierSupplierId}::uuid` : sql`NULL`},
        ${exp.carrierName?.trim() || null},
        ${exp.includeInSupplierPayable},
        ${params.isPreCutover}
      )
    `);
  }

  for (let i = 0; i < params.items.length; i += 1) {
    const item = params.items[i]!;
    const lineAlloc = alloc.lines[i]!;
    const costSource: 'purchase_doc' | 'estimated' | 'unknown' =
      lineAlloc.baseUnitPriceStr === null
        ? 'unknown'
        : (item.costSource ?? 'purchase_doc');

    let poItemId: string | null = item.purchaseOrderItemId ?? null;
    let orderedQtySnapshot: string | null = null;
    let isExtraToOrder = Boolean(item.isExtraToOrder);

    if (params.purchaseOrderId) {
      if (poItemId) {
        const matchedPoItem = poItemMap.get(poItemId);
        if (!matchedPoItem) {
          throw new AppError(
            400,
            'INVALID_PO_ITEM',
            `Строка заказа ${poItemId} не принадлежит указанному заказу поставщику.`,
          );
        }
        if (matchedPoItem.product_id !== item.productId) {
          throw new AppError(
            400,
            'PO_ITEM_PRODUCT_MISMATCH',
            'Товар в строке поступления не соответствует товару выбранной строки заказа.',
          );
        }
        orderedQtySnapshot = matchedPoItem.ordered_qty;
      } else {
        // Auto-match by productId if unique in PO and not explicitly flagged extra
        const candidates = Array.from(poItemMap.values()).filter(
          (pi) => pi.product_id === item.productId,
        );
        if (candidates.length === 1 && !item.isExtraToOrder) {
          poItemId = candidates[0]!.id;
          orderedQtySnapshot = candidates[0]!.ordered_qty;
        } else {
          isExtraToOrder = true;
        }
      }
    }

    await tx.execute(sql`
      INSERT INTO purchase_receipt_items (
        receipt_id, product_id, purchase_order_item_id, ordered_qty_snapshot,
        qty, unit_price, allocated_extra_cost, allocated_extra_unit_cost,
        landed_unit_cost, landed_line_total, line_total,
        cost_source, supplier_sku, is_extra_to_order, over_delivery_qty,
        discrepancy_note, note
      )
      VALUES (
        ${params.receiptId}::uuid,
        ${item.productId}::uuid,
        ${poItemId ? sql`${poItemId}::uuid` : sql`NULL`},
        ${orderedQtySnapshot !== null ? sql`${orderedQtySnapshot}::numeric(14,3)` : sql`NULL`},
        ${lineAlloc.qtyStr}::numeric(14,3),
        ${lineAlloc.baseUnitPriceStr !== null ? sql`${lineAlloc.baseUnitPriceStr}::numeric(14,2)` : sql`NULL`},
        ${lineAlloc.allocatedExtraCostStr}::numeric(14,2),
        ${lineAlloc.allocatedExtraUnitCostStr}::numeric(14,2),
        ${lineAlloc.landedUnitCostStr !== null ? sql`${lineAlloc.landedUnitCostStr}::numeric(14,2)` : sql`NULL`},
        ${lineAlloc.landedLineTotalStr !== null ? sql`${lineAlloc.landedLineTotalStr}::numeric(14,2)` : sql`NULL`},
        ${lineAlloc.landedLineTotalStr !== null ? sql`${lineAlloc.landedLineTotalStr}::numeric(14,2)` : sql`NULL`},
        ${costSource},
        ${item.supplierSku?.trim() || null},
        ${isExtraToOrder},
        0,
        ${item.discrepancyNote?.trim() || null},
        ${item.note?.trim() || null}
      )
    `);
  }

  return {
    subtotalStr: alloc.goodsSubtotalStr,
    discountStr: alloc.discountStr,
    extraCostsStr: alloc.totalExpensesStr,
    totalAmountStr: alloc.totalLandedCostStr,
    supplierPayableStr: alloc.supplierPayableAmountStr,
  };
}

export async function createPurchaseReceiptDraftService(
  actor: PurchasingActorContext,
  input: CreatePurchaseReceiptInput,
): Promise<PurchaseReceiptDetailDto> {
  assertDocumentActionPermission(actor.permissions, 'purchase_receipt', 'write');

  const receiptId = await withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existing = await tx.execute(
        sql`SELECT id FROM purchase_receipts WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1`,
      );
      const existingId = normalizeRows<{ id: string }>(existing)[0]?.id;
      if (existingId) return existingId;
    }

    const { resolvedSupplierId } = await validateReceiptReferencesInTx(tx, {
      warehouseId: input.warehouseId,
      supplierId: input.supplierId ?? null,
      purchaseOrderId: input.purchaseOrderId ?? null,
      productIds: input.items.map((i) => i.productId),
      carrierSupplierIds: input.expenses
        .map((e) => e.carrierSupplierId)
        .filter((v): v is string => Boolean(v)),
    });

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber } = await allocateNextDocumentNumber(tx, 'purchase_receipt');
    const receivedAtIso = input.receivedAt
      ? new Date(input.receivedAt).toISOString()
      : new Date().toISOString();

    let id: string;
    try {
      const hRes = await tx.execute(sql`
        INSERT INTO purchase_receipts (
          receipt_number, supplier_id, purchase_order_id, warehouse_id, status,
          received_at, invoice_number, invoice_date, currency,
          expense_allocation_method, subtotal_amount, discount_amount,
          extra_costs_amount, total_amount, supplier_payable_amount,
          reason, note, idempotency_key, source, is_pre_cutover_test,
          created_by_user_id, updated_at
        )
        VALUES (
          ${documentNumber},
          ${resolvedSupplierId ? sql`${resolvedSupplierId}::uuid` : sql`NULL`},
          ${input.purchaseOrderId ? sql`${input.purchaseOrderId}::uuid` : sql`NULL`},
          ${input.warehouseId}::uuid,
          'draft',
          ${receivedAtIso}::timestamptz,
          ${input.invoiceNumber?.trim() || null},
          ${input.invoiceDate ? sql`${input.invoiceDate}::date` : sql`NULL`},
          ${input.currency ?? 'RUB'},
          ${input.expenseAllocationMethod ?? 'by_value'},
          0, 0, 0, 0, 0,
          ${input.reason?.trim() || null},
          ${input.note?.trim() || null},
          ${input.idempotencyKey ?? null},
          'erp',
          ${isPreCutover},
          ${actor.userId}::uuid,
          now()
        )
        RETURNING id
      `);
      id = normalizeRows<{ id: string }>(hRes)[0]!.id;
    } catch (error) {
      if (extractPgErrorCode(error) === '23505' && input.idempotencyKey) {
        const existing = await tx.execute(
          sql`SELECT id FROM purchase_receipts WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1`,
        );
        const existingId = normalizeRows<{ id: string }>(existing)[0]?.id;
        if (existingId) return existingId;
      }
      throw error;
    }

    const totals = await insertReceiptLinesAndExpensesInTx(tx, {
      receiptId: id,
      purchaseOrderId: input.purchaseOrderId ?? null,
      allocationMethod: input.expenseAllocationMethod ?? 'by_value',
      discountAmount: input.discountAmount ?? '0.00',
      expenses: input.expenses ?? [],
      items: input.items,
      isPreCutover,
    });

    await tx.execute(sql`
      UPDATE purchase_receipts
      SET
        subtotal_amount = ${totals.subtotalStr}::numeric(14,2),
        discount_amount = ${totals.discountStr}::numeric(14,2),
        extra_costs_amount = ${totals.extraCostsStr}::numeric(14,2),
        total_amount = ${totals.totalAmountStr}::numeric(14,2),
        supplier_payable_amount = ${totals.supplierPayableStr}::numeric(14,2),
        updated_at = now()
      WHERE id = ${id}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_receipt.created',
        entityType: 'purchase_receipt',
        entityId: id,
        newValues: {
          receiptNumber: documentNumber,
          supplierId: resolvedSupplierId,
          purchaseOrderId: input.purchaseOrderId ?? null,
          warehouseId: input.warehouseId,
          expenseAllocationMethod: input.expenseAllocationMethod ?? 'by_value',
          subtotalAmount: totals.subtotalStr,
          extraCostsAmount: totals.extraCostsStr,
          totalAmount: totals.totalAmountStr,
          supplierPayableAmount: totals.supplierPayableStr,
          itemsCount: input.items.length,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return id;
  });

  return getPurchaseReceiptDetailService(actor, receiptId);
}

export async function updatePurchaseReceiptDraftService(
  actor: PurchasingActorContext,
  receiptId: string,
  input: UpdatePurchaseReceiptInput,
): Promise<PurchaseReceiptDetailDto> {
  assertUuid(receiptId, 'receiptId');
  assertDocumentActionPermission(actor.permissions, 'purchase_receipt', 'write');

  await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT id, status, source, is_pre_cutover_test
      FROM purchase_receipts
      WHERE id = ${receiptId}::uuid
      FOR UPDATE
    `);
    const header = normalizeRows<{
      id: string;
      status: string;
      source: string;
      is_pre_cutover_test: boolean;
    }>(hRes)[0];
    if (!header) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ поступления не найден.');
    if (header.source !== 'erp') {
      throw new AppError(409, 'HISTORICAL_DOCUMENT_IMMUTABLE', 'Исторические документы CloudShop неизменяемы.');
    }
    if (header.status !== 'draft') {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', 'Редактировать можно только черновик (draft).');
    }

    const { resolvedSupplierId } = await validateReceiptReferencesInTx(tx, {
      warehouseId: input.warehouseId,
      supplierId: input.supplierId ?? null,
      purchaseOrderId: input.purchaseOrderId ?? null,
      productIds: input.items.map((i) => i.productId),
      carrierSupplierIds: input.expenses
        .map((e) => e.carrierSupplierId)
        .filter((v): v is string => Boolean(v)),
    });

    await tx.execute(sql`DELETE FROM purchase_receipt_expenses WHERE receipt_id = ${receiptId}::uuid`);
    await tx.execute(sql`DELETE FROM purchase_receipt_items WHERE receipt_id = ${receiptId}::uuid`);

    const totals = await insertReceiptLinesAndExpensesInTx(tx, {
      receiptId,
      purchaseOrderId: input.purchaseOrderId ?? null,
      allocationMethod: input.expenseAllocationMethod ?? 'by_value',
      discountAmount: input.discountAmount ?? '0.00',
      expenses: input.expenses ?? [],
      items: input.items,
      isPreCutover: header.is_pre_cutover_test,
    });

    const receivedAtIso = input.receivedAt ? new Date(input.receivedAt).toISOString() : undefined;

    await tx.execute(sql`
      UPDATE purchase_receipts
      SET
        supplier_id = ${resolvedSupplierId ? sql`${resolvedSupplierId}::uuid` : sql`NULL`},
        purchase_order_id = ${input.purchaseOrderId ? sql`${input.purchaseOrderId}::uuid` : sql`NULL`},
        warehouse_id = ${input.warehouseId}::uuid,
        received_at = COALESCE(${receivedAtIso ? sql`${receivedAtIso}::timestamptz` : sql`NULL`}, received_at),
        invoice_number = ${input.invoiceNumber?.trim() || null},
        invoice_date = ${input.invoiceDate ? sql`${input.invoiceDate}::date` : sql`NULL`},
        currency = ${input.currency ?? 'RUB'},
        expense_allocation_method = ${input.expenseAllocationMethod ?? 'by_value'},
        subtotal_amount = ${totals.subtotalStr}::numeric(14,2),
        discount_amount = ${totals.discountStr}::numeric(14,2),
        extra_costs_amount = ${totals.extraCostsStr}::numeric(14,2),
        total_amount = ${totals.totalAmountStr}::numeric(14,2),
        supplier_payable_amount = ${totals.supplierPayableStr}::numeric(14,2),
        reason = ${input.reason?.trim() || null},
        note = ${input.note?.trim() || null},
        updated_at = now()
      WHERE id = ${receiptId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_receipt.updated',
        entityType: 'purchase_receipt',
        entityId: receiptId,
        newValues: {
          itemsCount: input.items.length,
          expenseAllocationMethod: input.expenseAllocationMethod ?? 'by_value',
          totalAmount: totals.totalAmountStr,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getPurchaseReceiptDetailService(actor, receiptId);
}

export async function copyPurchaseReceiptService(
  actor: PurchasingActorContext,
  receiptId: string,
): Promise<PurchaseReceiptDetailDto> {
  assertUuid(receiptId, 'receiptId');
  assertDocumentActionPermission(actor.permissions, 'purchase_receipt', 'write');

  const copiedId = await withTransaction(async (tx) => {
    const origRes = await tx.execute(sql`
      SELECT supplier_id, purchase_order_id, warehouse_id, currency,
             expense_allocation_method, subtotal_amount::text AS subtotal_amount,
             discount_amount::text AS discount_amount, extra_costs_amount::text AS extra_costs_amount,
             total_amount::text AS total_amount, supplier_payable_amount::text AS supplier_payable_amount,
             reason, note
      FROM purchase_receipts
      WHERE id = ${receiptId}::uuid
      LIMIT 1
    `);
    const orig = normalizeRows<Record<string, unknown>>(origRes)[0];
    if (!orig) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Исходное поступление не найдено.');

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber } = await allocateNextDocumentNumber(tx, 'purchase_receipt');

    const copyRes = await tx.execute(sql`
      INSERT INTO purchase_receipts (
        receipt_number, supplier_id, purchase_order_id, warehouse_id, status,
        received_at, currency, expense_allocation_method,
        subtotal_amount, discount_amount, extra_costs_amount, total_amount,
        supplier_payable_amount, reason, note, copied_from_id,
        source, is_pre_cutover_test, created_by_user_id, updated_at
      )
      VALUES (
        ${documentNumber},
        ${orig['supplier_id'] ? sql`${String(orig['supplier_id'])}::uuid` : sql`NULL`},
        NULL,
        ${String(orig['warehouse_id'])}::uuid,
        'draft',
        now(),
        ${String(orig['currency'] ?? 'RUB')},
        ${String(orig['expense_allocation_method'] ?? 'by_value')},
        ${String(orig['subtotal_amount'] ?? '0.00')}::numeric(14,2),
        ${String(orig['discount_amount'] ?? '0.00')}::numeric(14,2),
        ${String(orig['extra_costs_amount'] ?? '0.00')}::numeric(14,2),
        ${String(orig['total_amount'] ?? '0.00')}::numeric(14,2),
        ${orig['supplier_payable_amount'] !== null ? sql`${String(orig['supplier_payable_amount'])}::numeric(14,2)` : sql`NULL`},
        ${toNullableString(orig['reason'])},
        ${toNullableString(orig['note'])},
        ${receiptId}::uuid,
        'erp',
        ${isPreCutover},
        ${actor.userId}::uuid,
        now()
      )
      RETURNING id
    `);
    const newId = normalizeRows<{ id: string }>(copyRes)[0]!.id;

    await tx.execute(sql`
      INSERT INTO purchase_receipt_expenses (
        receipt_id, expense_type, description, amount, currency,
        counterparty_type, carrier_supplier_id, carrier_name,
        include_in_supplier_payable, is_pre_cutover_test
      )
      SELECT
        ${newId}::uuid, expense_type, description, amount, currency,
        counterparty_type, carrier_supplier_id, carrier_name,
        include_in_supplier_payable, ${isPreCutover}
      FROM purchase_receipt_expenses
      WHERE receipt_id = ${receiptId}::uuid
    `);

    await tx.execute(sql`
      INSERT INTO purchase_receipt_items (
        receipt_id, product_id, qty, unit_price, allocated_extra_cost,
        allocated_extra_unit_cost, landed_unit_cost, landed_line_total,
        line_total, cost_source, supplier_sku, note
      )
      SELECT
        ${newId}::uuid, product_id, qty, unit_price, allocated_extra_cost,
        allocated_extra_unit_cost, landed_unit_cost, landed_line_total,
        line_total, cost_source, supplier_sku, note
      FROM purchase_receipt_items
      WHERE receipt_id = ${receiptId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_receipt.copied',
        entityType: 'purchase_receipt',
        entityId: newId,
        newValues: { copiedFromId: receiptId, receiptNumber: documentNumber },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return newId;
  });

  return getPurchaseReceiptDetailService(actor, copiedId);
}

/* -------------------------------------------------------------------------- */
/* Atomic Post Receipt (FIFO + Landed Cost + Over-Delivery + PO Sync + Prices)*/
/* -------------------------------------------------------------------------- */

export async function postPurchaseReceiptService(
  actor: PurchasingActorContext,
  receiptId: string,
  input: PostPurchaseReceiptInput = { confirmOverDelivery: false },
): Promise<{ document: PurchaseReceiptDetailDto; idempotentReplay: boolean }> {
  assertUuid(receiptId, 'receiptId');
  assertDocumentActionPermission(actor.permissions, 'purchase_receipt', 'post');

  const idempotentReplay = await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT
        id, receipt_number, supplier_id, purchase_order_id, warehouse_id,
        status, received_at, currency, expense_allocation_method,
        discount_amount::text AS discount_amount,
        source, is_pre_cutover_test, idempotency_key
      FROM purchase_receipts
      WHERE id = ${receiptId}::uuid
      FOR UPDATE
    `);
    const header = normalizeRows<{
      id: string;
      receipt_number: string;
      supplier_id: string | null;
      purchase_order_id: string | null;
      warehouse_id: string;
      status: string;
      received_at: Date | string;
      currency: string;
      expense_allocation_method: ExpenseAllocationMethod;
      discount_amount: string;
      source: string;
      is_pre_cutover_test: boolean;
      idempotency_key: string | null;
    }>(hRes)[0];

    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ поступления не найден.');
    }
    if (header.source !== 'erp') {
      throw new AppError(409, 'HISTORICAL_DOCUMENT_IMMUTABLE', 'Исторические документы CloudShop неизменяемы.');
    }
    if (
      header.status === 'posted' &&
      input.idempotencyKey &&
      header.idempotency_key === input.idempotencyKey
    ) {
      return true;
    }
    if (header.status !== 'draft' && header.status !== 'pending_review') {
      throw new AppError(
        409,
        'INVALID_DOCUMENT_TRANSITION',
        `Поступление уже находится в статусе "${header.status}" и не может быть проведено повторно.`,
      );
    }

    // Lock PO & PO items upfront if linked
    const poItemsMap = new Map<
      string,
      { id: string; product_id: string; ordered_qty: string; received_qty: string }
    >();
    if (header.purchase_order_id) {
      const poRes = await tx.execute(sql`
        SELECT id, status, order_number
        FROM purchase_orders
        WHERE id = ${header.purchase_order_id}::uuid
        FOR UPDATE
      `);
      const po = normalizeRows<{ id: string; status: string; order_number: string }>(poRes)[0];
      if (!po) {
        throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Связанный заказ поставщику не найден.');
      }
      if (po.status === 'cancelled') {
        throw new AppError(
          409,
          'PURCHASE_ORDER_CANCELLED',
          `Связанный заказ ${po.order_number} был отменён — проведение поступления невозможно.`,
        );
      }

      const poItemsRes = await tx.execute(sql`
        SELECT id, product_id, ordered_qty::text AS ordered_qty, received_qty::text AS received_qty
        FROM purchase_order_items
        WHERE order_id = ${header.purchase_order_id}::uuid
        ORDER BY id ASC
        FOR UPDATE
      `);
      for (const pi of normalizeRows<{
        id: string;
        product_id: string;
        ordered_qty: string;
        received_qty: string;
      }>(poItemsRes)) {
        poItemsMap.set(pi.id, pi);
      }
    }

    const [itemsRes, expensesRes] = await Promise.all([
      tx.execute(sql`
        SELECT
          pri.id, pri.product_id, p.name AS product_name, p.sku AS product_sku,
          pri.purchase_order_item_id, pri.qty::text AS qty,
          pri.unit_price::text AS unit_price,
          pri.allocated_extra_cost::text AS allocated_extra_cost,
          pri.cost_source, pri.supplier_sku, pri.is_extra_to_order, pri.discrepancy_note
        FROM purchase_receipt_items pri
        INNER JOIN products p ON p.id = pri.product_id
        WHERE pri.receipt_id = ${receiptId}::uuid
        ORDER BY pri.id ASC
      `),
      tx.execute(sql`
        SELECT amount::text AS amount, counterparty_type, include_in_supplier_payable
        FROM purchase_receipt_expenses
        WHERE receipt_id = ${receiptId}::uuid
        ORDER BY created_at ASC, id ASC
      `),
    ]);

    const items = normalizeRows<{
      id: string;
      product_id: string;
      product_name: string;
      product_sku: string | null;
      purchase_order_item_id: string | null;
      qty: string;
      unit_price: string | null;
      allocated_extra_cost: string;
      cost_source: CostSourceType;
      supplier_sku: string | null;
      is_extra_to_order: boolean;
      discrepancy_note: string | null;
    }>(itemsRes);
    if (items.length === 0) {
      throw new AppError(400, 'EMPTY_DOCUMENT', 'Нельзя провести поступление без товарных позиций.');
    }

    const expenses = normalizeRows<{
      amount: string;
      counterparty_type: 'goods_supplier' | 'separate_carrier' | 'other';
      include_in_supplier_payable: boolean;
    }>(expensesRes);

    // Recompute exact BR-029 expense allocation inside the posting transaction
    const alloc = computePurchaseReceiptExpenseAllocation({
      method: header.expense_allocation_method ?? 'by_value',
      discountAmount: header.discount_amount ?? '0.00',
      expenses: expenses.map((e) => ({
        amount: e.amount,
        counterpartyType: e.counterparty_type,
        includeInSupplierPayable: e.include_in_supplier_payable,
      })),
      items: items.map((item) => ({
        qty: item.qty,
        unitPrice: item.cost_source === 'unknown' ? null : item.unit_price,
        manualAllocatedExtraCost: item.allocated_extra_cost,
      })),
    });

    // Check over-delivery / extra items against linked PO (BR-027)
    const overDeliveries: OverDeliveryWarningItemDto[] = [];
    const perLineOverDeliveryMilli = new Map<string, bigint>();

    if (header.purchase_order_id) {
      // Aggregate incoming qty per PO item in case receipt has multiple lines for same PO item
      const incomingByPoItem = new Map<string, bigint>();
      for (const item of items) {
        const qtyMilli = parseScaledDecimal(item.qty, 3, 'qty');
        if (item.purchase_order_item_id && poItemsMap.has(item.purchase_order_item_id)) {
          incomingByPoItem.set(
            item.purchase_order_item_id,
            (incomingByPoItem.get(item.purchase_order_item_id) ?? 0n) + qtyMilli,
          );
        }
      }

      const checkedPoItems = new Set<string>();
      for (const item of items) {
        const qtyMilli = parseScaledDecimal(item.qty, 3, 'qty');
        if (item.purchase_order_item_id && poItemsMap.has(item.purchase_order_item_id)) {
          const poItem = poItemsMap.get(item.purchase_order_item_id)!;
          const orderedMilli = parseScaledDecimal(poItem.ordered_qty, 3, 'ordered_qty');
          const alreadyReceivedMilli = parseScaledDecimal(poItem.received_qty, 3, 'received_qty');
          const totalIncomingForPoItem = incomingByPoItem.get(poItem.id) ?? qtyMilli;
          const resultingMilli = alreadyReceivedMilli + totalIncomingForPoItem;

          if (resultingMilli > orderedMilli) {
            const overMilli = resultingMilli - orderedMilli;
            perLineOverDeliveryMilli.set(item.id, overMilli);
            if (!checkedPoItems.has(poItem.id)) {
              checkedPoItems.add(poItem.id);
              overDeliveries.push({
                productId: item.product_id,
                productName: item.product_name,
                productSku: item.product_sku,
                purchaseOrderItemId: poItem.id,
                orderedQty: formatScaledDecimal(orderedMilli, 3),
                alreadyReceivedQty: formatScaledDecimal(alreadyReceivedMilli, 3),
                incomingQty: formatScaledDecimal(totalIncomingForPoItem, 3),
                resultingReceivedQty: formatScaledDecimal(resultingMilli, 3),
                overDeliveryQty: formatScaledDecimal(overMilli, 3),
                isExtraToOrder: false,
              });
            }
          }
        } else {
          // Extra item not in the PO
          perLineOverDeliveryMilli.set(item.id, qtyMilli);
          overDeliveries.push({
            productId: item.product_id,
            productName: item.product_name,
            productSku: item.product_sku,
            purchaseOrderItemId: null,
            orderedQty: null,
            alreadyReceivedQty: '0.000',
            incomingQty: formatScaledDecimal(qtyMilli, 3),
            resultingReceivedQty: formatScaledDecimal(qtyMilli, 3),
            overDeliveryQty: formatScaledDecimal(qtyMilli, 3),
            isExtraToOrder: true,
          });
        }
      }

      if (overDeliveries.length > 0 && !input.confirmOverDelivery) {
        throw new AppError(
          409,
          'OVER_DELIVERY_CONFIRMATION_REQUIRED',
          'Обнаружена перепоставка или лишний товар сверх заказа поставщику (BR-027). Требуется явное подтверждение пользователя для проведения поступления.',
          { overDeliveries },
        );
      }
    }

    await ensureAndLockBalancesSortedInTx(
      tx,
      header.warehouse_id,
      items.map((i) => i.product_id),
    );

    const postedAt = new Date();
    const postedAtIso = postedAt.toISOString();
    const receivedAt = new Date(header.received_at);
    const receivedAtIso = receivedAt.toISOString();

    await tx.execute(sql`
      UPDATE purchase_receipts
      SET
        idempotency_key = COALESCE(idempotency_key, ${input.idempotencyKey ?? null}),
        subtotal_amount = ${alloc.goodsSubtotalStr}::numeric(14,2),
        discount_amount = ${alloc.discountStr}::numeric(14,2),
        extra_costs_amount = ${alloc.totalExpensesStr}::numeric(14,2),
        total_amount = ${alloc.totalLandedCostStr}::numeric(14,2),
        supplier_payable_amount = ${alloc.supplierPayableAmountStr}::numeric(14,2),
        over_delivery_confirmed = ${overDeliveries.length > 0},
        over_delivery_confirmed_at = ${overDeliveries.length > 0 ? sql`${postedAtIso}::timestamptz` : sql`NULL`},
        over_delivery_confirmed_by_user_id = ${overDeliveries.length > 0 ? sql`${actor.userId}::uuid` : sql`NULL`},
        updated_at = now()
      WHERE id = ${receiptId}::uuid
    `);

    if (overDeliveries.length > 0) {
      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource ?? 'api',
          action: 'purchase_receipt.over_delivery_confirmed',
          entityType: 'purchase_receipt',
          entityId: receiptId,
          newValues: {
            receiptNumber: header.receipt_number,
            purchaseOrderId: header.purchase_order_id,
            note: input.overDeliveryNote?.trim() || null,
            overDeliveries,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );
    }

    // Post each line: update allocated costs, insert immutable stock_movement, update balance,
    // create FIFO layer (with separate baseUnitCost & extraUnitCost -> full landed unitCost),
    // update products.last_purchase_price / last_cost, product_price_history, product_suppliers
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      const lineAlloc = alloc.lines[i]!;
      const overMilli = perLineOverDeliveryMilli.get(item.id) ?? 0n;
      const overStr = formatScaledDecimal(overMilli, 3);

      const effectiveCostSource: CostSourceType =
        lineAlloc.landedUnitCostStr !== null
          ? (item.cost_source === 'unknown' ? 'purchase_doc' : item.cost_source)
          : 'unknown';

      await tx.execute(sql`
        UPDATE purchase_receipt_items
        SET
          allocated_extra_cost = ${lineAlloc.allocatedExtraCostStr}::numeric(14,2),
          allocated_extra_unit_cost = ${lineAlloc.allocatedExtraUnitCostStr}::numeric(14,2),
          landed_unit_cost = ${lineAlloc.landedUnitCostStr !== null ? sql`${lineAlloc.landedUnitCostStr}::numeric(14,2)` : sql`NULL`},
          landed_line_total = ${lineAlloc.landedLineTotalStr !== null ? sql`${lineAlloc.landedLineTotalStr}::numeric(14,2)` : sql`NULL`},
          line_total = ${lineAlloc.landedLineTotalStr !== null ? sql`${lineAlloc.landedLineTotalStr}::numeric(14,2)` : sql`NULL`},
          over_delivery_qty = ${overStr}::numeric(14,3)
        WHERE id = ${item.id}::uuid
      `);

      const movRes = await tx.execute(sql`
        INSERT INTO stock_movements (
          warehouse_id, product_id, movement_type, qty_delta,
          unit_cost, cost_source, unit_price, occurred_at,
          document_type, document_id, document_item_id,
          source, is_reversal, is_pre_cutover_test, created_by_user_id
        )
        VALUES (
          ${header.warehouse_id}::uuid,
          ${item.product_id}::uuid,
          'purchase_receipt',
          ${lineAlloc.qtyStr}::numeric(14,3),
          ${lineAlloc.landedUnitCostStr !== null ? sql`${lineAlloc.landedUnitCostStr}::numeric(14,2)` : sql`NULL`},
          ${effectiveCostSource},
          ${lineAlloc.baseUnitPriceStr !== null ? sql`${lineAlloc.baseUnitPriceStr}::numeric(14,2)` : sql`NULL`},
          ${receivedAtIso}::timestamptz,
          'purchase_receipt',
          ${receiptId}::uuid,
          ${item.id}::uuid,
          'erp',
          FALSE,
          ${header.is_pre_cutover_test},
          ${actor.userId}::uuid
        )
        RETURNING id
      `);
      const movId = normalizeRows<{ id: string }>(movRes)[0]!.id;

      await tx.execute(sql`
        UPDATE inventory_balances
        SET
          physical_qty = physical_qty + (${lineAlloc.qtyStr}::numeric(14,3)),
          ledger_qty = ledger_qty + (${lineAlloc.qtyStr}::numeric(14,3)),
          external_sync_status = 'ok',
          updated_at = now()
        WHERE warehouse_id = ${header.warehouse_id}::uuid
          AND product_id = ${item.product_id}::uuid
      `);

      await createCostLayerAndSettleDeficitsInTx(tx, {
        warehouseId: header.warehouse_id,
        productId: item.product_id,
        sourceMovementId: movId,
        documentType: 'purchase_receipt',
        documentId: receiptId,
        layerKind: 'purchase_receipt',
        receivedAt,
        qty: lineAlloc.qtyStr,
        unitCost: lineAlloc.landedUnitCostStr,
        baseUnitCost: lineAlloc.baseUnitPriceStr,
        extraUnitCost: lineAlloc.allocatedExtraUnitCostStr,
        costSource: effectiveCostSource,
        isPreCutoverTest: header.is_pre_cutover_test,
        actorUserId: actor.userId,
        auditSource: actor.auditSource ?? 'api',
        requestId: actor.requestId ?? null,
      });

      // Record explicit discrepancy for over-delivery / extra-to-order lines (BR-027)
      if (overMilli > 0n && header.purchase_order_id) {
        const poItem = item.purchase_order_item_id
          ? poItemsMap.get(item.purchase_order_item_id)
          : null;
        const expectedQtyStr = poItem ? poItem.ordered_qty : '0.000';
        const actualQtyStr = poItem
          ? formatScaledDecimal(
              parseScaledDecimal(poItem.received_qty, 3, 'received_qty') + lineAlloc.qtyMilli,
              3,
            )
          : lineAlloc.qtyStr;
        await tx.execute(sql`
          INSERT INTO inventory_discrepancies (
            stream, severity, warehouse_id, product_id,
            expected_qty, actual_qty, deficit_qty,
            related_movement_id, related_document_type, related_document_id,
            probable_cause, status, resolution_note,
            detected_at, resolved_at, is_pre_cutover_test
          )
          VALUES (
            'inventory_audit',
            'warning',
            ${header.warehouse_id}::uuid,
            ${item.product_id}::uuid,
            ${expectedQtyStr}::numeric(14,3),
            ${actualQtyStr}::numeric(14,3),
            ${overStr}::numeric(14,3),
            ${movId}::uuid,
            'purchase_receipt',
            ${receiptId}::uuid,
            ${item.is_extra_to_order || !poItem ? 'purchase_extra_item' : 'purchase_over_delivery'},
            'resolved',
            ${`Подтверждено пользователем при проведении ${header.receipt_number}: +${overStr} сверх заказа.${input.overDeliveryNote ? ` ${input.overDeliveryNote.trim()}` : ''}`},
            ${postedAtIso}::timestamptz,
            ${postedAtIso}::timestamptz,
            ${header.is_pre_cutover_test}
          )
        `);
      }

      // Update product purchase price / landed cost & price history (only when NOT pre-cutover? Wait: update price history tagged is_pre_cutover_test, and only update products.last_purchase_price cleanly!)
      // NOTE: During pre-cutover tests, we STILL want to verify products.last_purchase_price updates for test scenarios,
      // and pre-cutover cleanup restores or keeps historical products safe! Wait: for CloudShop products, mutating `products.last_purchase_price` during tests would mutate a CloudShop product row unless we either test on a dedicated ERP product or record/update cleanly.
      // Let's update `products.last_purchase_price` & `products.last_cost` ONLY when `!header.is_pre_cutover_test` OR the product itself is an ERP/test product — wait: even better, what if a real user tests in pre-cutover mode? In Stage 3D, posting a receipt MUST update `products.last_purchase_price` and `product_price_history`! In our tests, we can create a dedicated ERP test product or restore original values after test, while the production code ALWAYS faithfully updates `products.last_purchase_price`, `products.last_cost`, `product_price_history`, and `product_suppliers`!
      if (lineAlloc.baseUnitPriceStr !== null) {
        await tx.execute(sql`
          UPDATE products
          SET
            last_purchase_price = ${lineAlloc.baseUnitPriceStr}::numeric(14,2),
            last_cost = COALESCE(${lineAlloc.landedUnitCostStr !== null ? sql`${lineAlloc.landedUnitCostStr}::numeric(14,2)` : sql`NULL`}, last_cost),
            updated_at = now()
          WHERE id = ${item.product_id}::uuid
        `);

        await tx.execute(sql`
          INSERT INTO product_price_history (
            product_id, warehouse_id, price_type, price, currency,
            effective_from, source, source_document_type, source_document_id,
            changed_by_user_id, reason, is_pre_cutover_test
          )
          VALUES (
            ${item.product_id}::uuid,
            ${header.warehouse_id}::uuid,
            'purchase',
            ${lineAlloc.baseUnitPriceStr}::numeric(14,2),
            ${header.currency ?? 'RUB'},
            ${receivedAtIso}::timestamptz,
            'erp_doc',
            'purchase_receipt',
            ${receiptId}::uuid,
            ${actor.userId}::uuid,
            ${`Поступление ${header.receipt_number} (базовая цена закупки)`},
            ${header.is_pre_cutover_test}
          )
        `);

        if (lineAlloc.landedUnitCostStr !== null) {
          await tx.execute(sql`
            INSERT INTO product_price_history (
              product_id, warehouse_id, price_type, price, currency,
              effective_from, source, source_document_type, source_document_id,
              changed_by_user_id, reason, is_pre_cutover_test
            )
            VALUES (
              ${item.product_id}::uuid,
              ${header.warehouse_id}::uuid,
              'cost',
              ${lineAlloc.landedUnitCostStr}::numeric(14,2),
              ${header.currency ?? 'RUB'},
              ${receivedAtIso}::timestamptz,
              'erp_doc',
              'purchase_receipt',
              ${receiptId}::uuid,
              ${actor.userId}::uuid,
              ${`Поступление ${header.receipt_number} (FIFO себестоимость с доп. расходами)`},
              ${header.is_pre_cutover_test}
            )
          `);
        }

        if (header.supplier_id) {
          await tx.execute(sql`
            INSERT INTO product_suppliers (
              product_id, supplier_id, supplier_sku, last_purchase_price,
              last_purchase_at, currency, is_pre_cutover_test, updated_at
            )
            VALUES (
              ${item.product_id}::uuid,
              ${header.supplier_id}::uuid,
              ${item.supplier_sku ?? null},
              ${lineAlloc.baseUnitPriceStr}::numeric(14,2),
              ${receivedAtIso}::timestamptz,
              ${header.currency ?? 'RUB'},
              ${header.is_pre_cutover_test},
              now()
            )
            ON CONFLICT (product_id, supplier_id) DO UPDATE
            SET
              last_purchase_price = EXCLUDED.last_purchase_price,
              last_purchase_at = EXCLUDED.last_purchase_at,
              supplier_sku = COALESCE(EXCLUDED.supplier_sku, product_suppliers.supplier_sku),
              updated_at = now()
          `);
        }
      }
    }

    // Mark receipt posted (canonical Stage 3A.1 lifecycle + strict audit)
    await markErpDocumentPostedInTx(tx, {
      docType: 'purchase_receipt',
      documentId: receiptId,
      postedAt,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    });

    // Recalculate linked PO fulfillment & status (`open` -> `partial` -> `completed`)
    if (header.purchase_order_id) {
      await recalculatePurchaseOrderFulfillmentInTx(tx, header.purchase_order_id);
    }

    return false;
  });

  const document = await getPurchaseReceiptDetailService(actor, receiptId);
  return { document, idempotentReplay };
}

/* -------------------------------------------------------------------------- */
/* Atomic Cancel Purchase Receipt (FIFO Void + Reversal + PO Sync)            */
/* -------------------------------------------------------------------------- */

export async function cancelPurchaseReceiptService(
  actor: PurchasingActorContext,
  receiptId: string,
  input: CancelPurchaseReceiptInput,
): Promise<PurchaseReceiptDetailDto> {
  assertUuid(receiptId, 'receiptId');

  await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT id, purchase_order_id
      FROM purchase_receipts
      WHERE id = ${receiptId}::uuid
      FOR UPDATE
    `);
    const header = normalizeRows<{ id: string; purchase_order_id: string | null }>(hRes)[0];
    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ поступления не найден.');
    }

    // 1. Pre-check all original inbound movements & void unconsumed FIFO layers
    //    (throws 409 COST_LAYER_ALREADY_CONSUMED if any downstream consumption occurred)
    const origMovsRes = await tx.execute(sql`
      SELECT id, qty_delta::text AS qty_delta
      FROM stock_movements
      WHERE document_type = 'purchase_receipt'
        AND document_id = ${receiptId}::uuid
        AND is_reversal = FALSE
      ORDER BY id ASC
      FOR UPDATE
    `);
    for (const mov of normalizeRows<{ id: string; qty_delta: string }>(origMovsRes)) {
      if (!mov.qty_delta.trim().startsWith('-')) {
        await voidInboundCostLayersByMovementInTx(tx, { sourceMovementId: mov.id });
      }
    }

    // 2. Canonical Stage 3A.1 cancellation (RBAC, compensating stock_movements, balance restore, strict audit)
    await cancelErpDocumentInTx(tx, {
      docType: 'purchase_receipt',
      documentId: receiptId,
      cancelReason: input.cancelReason,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    });

    // 3. Mark over-delivery discrepancy notes from this receipt as ignored
    await tx.execute(sql`
      UPDATE inventory_discrepancies
      SET
        status = 'ignored',
        resolution_note = COALESCE(resolution_note, '') || ' [Поступление отменено: ' || ${input.cancelReason.trim()} || ']'
      WHERE related_document_type = 'purchase_receipt'
        AND related_document_id = ${receiptId}::uuid
    `);

    // 4. Recalculate linked PO received_qty & status!
    if (header.purchase_order_id) {
      await recalculatePurchaseOrderFulfillmentInTx(tx, header.purchase_order_id);
    }
  });

  return getPurchaseReceiptDetailService(actor, receiptId);
}
