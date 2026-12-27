import { type SQL, sql } from 'drizzle-orm';
import type {
  CancelPurchaseOrderInput,
  CloseShortPurchaseOrderInput,
  CreatePurchaseOrderInput,
  PurchaseOrderDetailDto,
  PurchaseOrderItemDto,
  PurchaseOrderLinkedReceiptDto,
  PurchaseOrderListItemDto,
  PurchaseOrdersQuery,
  PurchaseOrderStatus,
  UpdatePurchaseOrderInput,
} from '../../../shared/purchasing-stage3d.ts';
import { db, type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { allocateNextDocumentNumber } from '../repositories/document-sequences.repository.ts';
import { escapeLikePattern } from '../repositories/products.repository.ts';
import { AppError } from './auth.service.ts';
import { resolveIsPreCutoverTestInTx } from './document-lifecycle.service.ts';
import {
  formatScaledDecimal,
  multiplyQtyByUnitCostCents,
  parseScaledDecimal,
} from './fifo-cost.service.ts';
import { canViewCostPrices } from './products.service.ts';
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

function extractPgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let i = 0; i < 6 && current && typeof current === 'object'; i += 1) {
    const obj = current as { code?: unknown; cause?: unknown };
    if (typeof obj.code === 'string') return obj.code;
    current = obj.cause;
  }
  return undefined;
}

async function assertOrderReferencesInTx(
  tx: DbExecutor,
  supplierId: string,
  warehouseId: string,
  productIds: string[],
): Promise<void> {
  assertUuid(supplierId, 'supplierId');
  assertUuid(warehouseId, 'warehouseId');
  const uniqueProductIds = Array.from(new Set(productIds));
  for (const pid of uniqueProductIds) assertUuid(pid, 'productId');

  const [supRes, whRes, prodRes] = await Promise.all([
    tx.execute(sql`SELECT id, name, is_active FROM suppliers WHERE id = ${supplierId}::uuid LIMIT 1`),
    tx.execute(sql`SELECT id, name, is_active FROM warehouses WHERE id = ${warehouseId}::uuid LIMIT 1`),
    tx.execute(sql`
      SELECT id, name, product_kind
      FROM products
      WHERE id IN (${sql.join(
        uniqueProductIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
    `),
  ]);

  const sup = normalizeRows<{ id: string; name: string; is_active: boolean }>(supRes)[0];
  if (!sup) {
    throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');
  }
  if (!sup.is_active) {
    throw new AppError(
      409,
      'SUPPLIER_ARCHIVED',
      `Поставщик «${sup.name}» находится в архиве. Восстановите поставщика перед оформлением заказа.`,
    );
  }

  const wh = normalizeRows<{ id: string; name: string; is_active: boolean }>(whRes)[0];
  if (!wh) {
    throw new AppError(404, 'WAREHOUSE_NOT_FOUND', 'Склад не найден.');
  }
  if (!wh.is_active) {
    throw new AppError(409, 'WAREHOUSE_INACTIVE', `Склад «${wh.name}» отключён.`);
  }

  const prodRows = normalizeRows<{ id: string; name: string; product_kind: string }>(prodRes);
  const prodMap = new Map(prodRows.map((p) => [p.id, p]));
  for (const pid of uniqueProductIds) {
    const p = prodMap.get(pid);
    if (!p) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.', { productId: pid });
    }
    if (p.product_kind === 'parent_template') {
      throw new AppError(
        400,
        'PARENT_TEMPLATE_NOT_STOCKABLE',
        `Товар «${p.name}» является шаблонным родителем (parent_template). Выберите конкретный вариант для заказа.`,
      );
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Transactional PO Fulfillment Recalculation (called by Receipt Post/Cancel) */
/* -------------------------------------------------------------------------- */

/**
 * Recomputes exact `received_qty` on every item of `purchaseOrderId` from all
 * currently `posted` linked purchase receipts and transitions PO status cleanly:
 * - `draft` / `open` / `partial` / `completed` -> dynamically computed from posted receipts
 * - `closed_short` -> keeps `closed_short` unless a new receipt arrives (never deletes original `ordered_qty`)
 * - Never modifies `ordered_qty` or `unit_price`!
 */
export async function recalculatePurchaseOrderFulfillmentInTx(
  tx: DbExecutor,
  purchaseOrderId: string,
): Promise<{ status: PurchaseOrderStatus; totalOrderedQty: string; totalReceivedQty: string }> {
  assertUuid(purchaseOrderId, 'purchaseOrderId');

  const poRes = await tx.execute(sql`
    SELECT id, status, closed_at
    FROM purchase_orders
    WHERE id = ${purchaseOrderId}::uuid
    FOR UPDATE
  `);
  const po = normalizeRows<{ id: string; status: PurchaseOrderStatus; closed_at: unknown }>(poRes)[0];
  if (!po) {
    throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Заказ поставщику не найден.');
  }

  const itemsRes = await tx.execute(sql`
    SELECT id, ordered_qty::text AS ordered_qty
    FROM purchase_order_items
    WHERE order_id = ${purchaseOrderId}::uuid
    ORDER BY id ASC
    FOR UPDATE
  `);
  const poItems = normalizeRows<{ id: string; ordered_qty: string }>(itemsRes);

  const postedSumsRes = await tx.execute(sql`
    SELECT
      pri.purchase_order_item_id,
      COALESCE(SUM(pri.qty), 0)::text AS received_qty
    FROM purchase_receipt_items pri
    INNER JOIN purchase_receipts pr ON pr.id = pri.receipt_id
    WHERE pr.purchase_order_id = ${purchaseOrderId}::uuid
      AND pr.status = 'posted'
      AND pri.purchase_order_item_id IS NOT NULL
    GROUP BY pri.purchase_order_item_id
  `);
  const postedByItem = new Map(
    normalizeRows<{ purchase_order_item_id: string; received_qty: string }>(postedSumsRes).map(
      (r) => [r.purchase_order_item_id, r.received_qty],
    ),
  );

  let totalOrderedMilli = 0n;
  let totalReceivedMilli = 0n;
  let allLinesFulfilled = poItems.length > 0;
  let anyLineReceived = false;

  for (const item of poItems) {
    const orderedMilli = parseScaledDecimal(item.ordered_qty, 3, 'ordered_qty');
    const receivedStr = postedByItem.get(item.id) ?? '0.000';
    const receivedMilli = parseScaledDecimal(receivedStr, 3, 'received_qty');

    totalOrderedMilli += orderedMilli;
    totalReceivedMilli += receivedMilli;

    if (receivedMilli > 0n) anyLineReceived = true;
    if (receivedMilli < orderedMilli) allLinesFulfilled = false;

    await tx.execute(sql`
      UPDATE purchase_order_items
      SET received_qty = ${formatScaledDecimal(receivedMilli, 3)}::numeric(14,3)
      WHERE id = ${item.id}::uuid
    `);
  }

  let nextStatus: PurchaseOrderStatus = po.status;
  if (po.status !== 'cancelled' && po.status !== 'closed_short') {
    if (allLinesFulfilled) {
      nextStatus = 'completed';
    } else if (anyLineReceived) {
      nextStatus = 'partial';
    } else {
      nextStatus = 'open';
    }
  }

  const nextClosedAt =
    nextStatus === 'completed'
      ? sql`COALESCE(closed_at, now())`
      : nextStatus === 'closed_short'
        ? sql`COALESCE(closed_at, now())`
        : sql`NULL`;

  await tx.execute(sql`
    UPDATE purchase_orders
    SET
      status = ${nextStatus},
      opened_at = COALESCE(opened_at, now()),
      closed_at = ${nextClosedAt},
      updated_at = now()
    WHERE id = ${purchaseOrderId}::uuid
  `);

  return {
    status: nextStatus,
    totalOrderedQty: formatScaledDecimal(totalOrderedMilli, 3),
    totalReceivedQty: formatScaledDecimal(totalReceivedMilli, 3),
  };
}

/* -------------------------------------------------------------------------- */
/* List & Detail                                                              */
/* -------------------------------------------------------------------------- */

export async function listPurchaseOrdersService(
  actor: PurchasingActorContext,
  query: PurchaseOrdersQuery,
): Promise<{
  items: PurchaseOrderListItemDto[];
  total: number;
  page: number;
  limit: number;
  costVisible: boolean;
  totalAmountSum: string | null;
}> {
  assertPurchasingPermission(actor, 'purchases.read');
  const costVisible = canViewCostPrices(actor.permissions);

  const conditions: SQL[] = [sql`1 = 1`];
  if (query.status !== 'all') {
    conditions.push(sql`po.status = ${query.status}`);
  }
  if (query.supplierId) {
    conditions.push(sql`po.supplier_id = ${query.supplierId}::uuid`);
  }
  if (query.warehouseId) {
    conditions.push(sql`po.warehouse_id = ${query.warehouseId}::uuid`);
  }
  if (query.dateFrom) {
    conditions.push(sql`po.order_date >= (${query.dateFrom}::date)::timestamptz`);
  }
  if (query.dateTo) {
    conditions.push(sql`po.order_date < ((${query.dateTo}::date) + interval '1 day')::timestamptz`);
  }
  if (query.q && query.q.trim().length > 0) {
    const pattern = `%${escapeLikePattern(query.q.trim())}%`;
    conditions.push(sql`(
      po.order_number ILIKE ${pattern} ESCAPE '\\'
      OR s.name ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(po.comment, '') ILIKE ${pattern} ESCAPE '\\'
    )`);
  }

  const whereClause = sql.join(conditions, sql` AND `);
  const offset = (query.page - 1) * query.limit;

  const [countRes, rowsRes] = await Promise.all([
    db.execute(sql`
      SELECT
        count(*)::int AS total,
        COALESCE(SUM(po.total_amount) FILTER (WHERE po.status <> 'cancelled'), 0)::numeric(14,2)::text AS total_amount_sum
      FROM purchase_orders po
      INNER JOIN suppliers s ON s.id = po.supplier_id
      WHERE ${whereClause}
    `),
    db.execute(sql`
      SELECT
        po.id,
        po.order_number,
        po.supplier_id,
        s.name AS supplier_name,
        po.warehouse_id,
        w.name AS warehouse_name,
        po.status,
        po.order_date,
        po.expected_delivery_at,
        po.currency,
        po.total_amount::text AS total_amount,
        po.comment,
        po.created_at,
        count(poi.id)::int AS items_count,
        COALESCE(SUM(poi.ordered_qty), 0)::text AS ordered_qty_total,
        COALESCE(SUM(poi.received_qty), 0)::text AS received_qty_total,
        (
          SELECT count(*)::int
          FROM purchase_receipts pr
          WHERE pr.purchase_order_id = po.id AND pr.status <> 'cancelled'
        ) AS receipts_count
      FROM purchase_orders po
      INNER JOIN suppliers s ON s.id = po.supplier_id
      INNER JOIN warehouses w ON w.id = po.warehouse_id
      LEFT JOIN purchase_order_items poi ON poi.order_id = po.id
      WHERE ${whereClause}
      GROUP BY po.id, s.name, w.name
      ORDER BY po.order_date DESC, po.created_at DESC
      LIMIT ${query.limit}
      OFFSET ${offset}
    `),
  ]);

  const aggRow = normalizeRows<{ total: number; total_amount_sum: string | null }>(countRes)[0];
  const total = Number(aggRow?.total ?? 0);
  const totalAmountSum = costVisible ? String(aggRow?.total_amount_sum ?? '0.00') : null;
  const items: PurchaseOrderListItemDto[] = normalizeRows<Record<string, unknown>>(rowsRes).map(
    (r) => ({
      id: String(r['id']),
      orderNumber: String(r['order_number']),
      supplierId: String(r['supplier_id']),
      supplierName: String(r['supplier_name']),
      warehouseId: String(r['warehouse_id']),
      warehouseName: String(r['warehouse_name']),
      status: String(r['status']) as PurchaseOrderStatus,
      orderDate: toIso(r['order_date']),
      expectedDeliveryAt: toNullableIso(r['expected_delivery_at']),
      currency: String(r['currency'] ?? 'RUB').trim(),
      totalAmount: costVisible ? String(r['total_amount']) : null,
      itemsCount: Number(r['items_count'] ?? 0),
      orderedQtyTotal: String(r['ordered_qty_total'] ?? '0'),
      receivedQtyTotal: String(r['received_qty_total'] ?? '0'),
      receiptsCount: Number(r['receipts_count'] ?? 0),
      comment: toNullableString(r['comment']),
      createdAt: toIso(r['created_at']),
    }),
  );

  return { items, total, page: query.page, limit: query.limit, costVisible, totalAmountSum };
}

export async function getPurchaseOrderDetailService(
  actor: PurchasingActorContext,
  orderId: string,
): Promise<PurchaseOrderDetailDto> {
  assertPurchasingPermission(actor, 'purchases.read');
  assertUuid(orderId, 'orderId');
  const costVisible = canViewCostPrices(actor.permissions);

  const [headRes, itemsRes, receiptsRes, historyRes] = await Promise.all([
    db.execute(sql`
      SELECT
        po.id, po.order_number, po.supplier_id, s.name AS supplier_name,
        po.warehouse_id, w.name AS warehouse_name, po.status,
        po.order_date, po.expected_delivery_at, po.currency,
        po.total_amount::text AS total_amount, po.comment,
        po.opened_at, po.closed_at, po.close_short_reason,
        po.cancelled_at, po.cancel_reason, po.copied_from_id,
        po.is_pre_cutover_test, po.created_at, po.updated_at
      FROM purchase_orders po
      INNER JOIN suppliers s ON s.id = po.supplier_id
      INNER JOIN warehouses w ON w.id = po.warehouse_id
      WHERE po.id = ${orderId}::uuid
      LIMIT 1
    `),
    db.execute(sql`
      SELECT
        poi.id, poi.product_id, p.name AS product_name, p.sku AS product_sku,
        p.unit AS product_unit,
        poi.ordered_qty::text AS ordered_qty,
        poi.received_qty::text AS received_qty,
        poi.unit_price::text AS unit_price,
        poi.line_total::text AS line_total,
        poi.supplier_sku, poi.note
      FROM purchase_order_items poi
      INNER JOIN products p ON p.id = poi.product_id
      WHERE poi.order_id = ${orderId}::uuid
      ORDER BY poi.created_at ASC, poi.id ASC
    `),
    db.execute(sql`
      SELECT
        pr.id, pr.receipt_number, pr.status, pr.received_at, pr.posted_at,
        pr.subtotal_amount::text AS subtotal_amount,
        pr.extra_costs_amount::text AS extra_costs_amount,
        pr.total_amount::text AS total_amount,
        pr.over_delivery_confirmed,
        (SELECT count(*)::int FROM purchase_receipt_items pri WHERE pri.receipt_id = pr.id) AS items_count
      FROM purchase_receipts pr
      WHERE pr.purchase_order_id = ${orderId}::uuid
      ORDER BY pr.received_at DESC, pr.created_at DESC
    `),
    db.execute(sql`
      SELECT
        al.id, al.action, u.full_name AS actor_name, al.created_at, al.new_values
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_user_id
      WHERE al.entity_type = 'purchase_order' AND al.entity_id = ${orderId}::uuid
      ORDER BY al.created_at DESC
      LIMIT 50
    `),
  ]);

  const h = normalizeRows<Record<string, unknown>>(headRes)[0];
  if (!h) {
    throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Заказ поставщику не найден.');
  }

  let orderedMilli = 0n;
  let receivedMilli = 0n;

  const items: PurchaseOrderItemDto[] = normalizeRows<Record<string, unknown>>(itemsRes).map((r) => {
    const oMilli = parseScaledDecimal(String(r['ordered_qty']), 3, 'ordered_qty');
    const recMilli = parseScaledDecimal(String(r['received_qty']), 3, 'received_qty');
    const remMilli = oMilli > recMilli ? oMilli - recMilli : 0n;
    orderedMilli += oMilli;
    receivedMilli += recMilli;

    return {
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      productSku: toNullableString(r['product_sku']),
      productUnit: String(r['product_unit'] ?? 'шт'),
      orderedQty: formatScaledDecimal(oMilli, 3),
      receivedQty: formatScaledDecimal(recMilli, 3),
      remainingQty: formatScaledDecimal(remMilli, 3),
      unitPrice: costVisible ? String(r['unit_price']) : null,
      lineTotal: costVisible ? String(r['line_total']) : null,
      supplierSku: toNullableString(r['supplier_sku']),
      note: toNullableString(r['note']),
    };
  });

  const receipts: PurchaseOrderLinkedReceiptDto[] = normalizeRows<Record<string, unknown>>(
    receiptsRes,
  ).map((r) => ({
    id: String(r['id']),
    receiptNumber: String(r['receipt_number']),
    status: String(r['status']) as PurchaseOrderLinkedReceiptDto['status'],
    receivedAt: toIso(r['received_at']),
    postedAt: toNullableIso(r['posted_at']),
    subtotalAmount: costVisible ? String(r['subtotal_amount']) : null,
    extraCostsAmount: costVisible ? String(r['extra_costs_amount']) : null,
    totalAmount: costVisible ? String(r['total_amount']) : null,
    itemsCount: Number(r['items_count'] ?? 0),
    overDeliveryConfirmed: Boolean(r['over_delivery_confirmed']),
  }));

  const history = normalizeRows<Record<string, unknown>>(historyRes).map((r) => ({
    id: String(r['id']),
    action: String(r['action']),
    actorName: toNullableString(r['actor_name']),
    createdAt: toIso(r['created_at']),
    details:
      r['new_values'] && typeof r['new_values'] === 'object'
        ? (r['new_values'] as Record<string, unknown>)
        : null,
  }));

  const fulfillmentPct =
    orderedMilli > 0n ? Math.round((Number(receivedMilli) / Number(orderedMilli)) * 1000) / 10 : 0;

  return {
    id: String(h['id']),
    orderNumber: String(h['order_number']),
    supplierId: String(h['supplier_id']),
    supplierName: String(h['supplier_name']),
    warehouseId: String(h['warehouse_id']),
    warehouseName: String(h['warehouse_name']),
    status: String(h['status']) as PurchaseOrderStatus,
    orderDate: toIso(h['order_date']),
    expectedDeliveryAt: toNullableIso(h['expected_delivery_at']),
    currency: String(h['currency'] ?? 'RUB').trim(),
    totalAmount: costVisible ? String(h['total_amount']) : null,
    comment: toNullableString(h['comment']),
    openedAt: toNullableIso(h['opened_at']),
    closedAt: toNullableIso(h['closed_at']),
    closeShortReason: toNullableString(h['close_short_reason']),
    cancelledAt: toNullableIso(h['cancelled_at']),
    cancelReason: toNullableString(h['cancel_reason']),
    copiedFromId: toNullableString(h['copied_from_id']),
    isPreCutoverTest: Boolean(h['is_pre_cutover_test']),
    createdAt: toIso(h['created_at']),
    updatedAt: toIso(h['updated_at']),
    orderedQtyTotal: formatScaledDecimal(orderedMilli, 3),
    receivedQtyTotal: formatScaledDecimal(receivedMilli, 3),
    fulfillmentPct,
    items,
    receipts,
    history,
    costVisible,
  };
}

/* -------------------------------------------------------------------------- */
/* Create / Update Draft / Copy / Open / Close Short / Cancel                 */
/* -------------------------------------------------------------------------- */

export async function createPurchaseOrderService(
  actor: PurchasingActorContext,
  input: CreatePurchaseOrderInput,
): Promise<PurchaseOrderDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');

  const orderId = await withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existing = await tx.execute(
        sql`SELECT id FROM purchase_orders WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1`,
      );
      const foundId = normalizeRows<{ id: string }>(existing)[0]?.id;
      if (foundId) return foundId;
    }

    await assertOrderReferencesInTx(
      tx,
      input.supplierId,
      input.warehouseId,
      input.items.map((i) => i.productId),
    );

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber } = await allocateNextDocumentNumber(tx, 'purchase_order');

    const orderDateIso = input.orderDate ? new Date(input.orderDate).toISOString() : new Date().toISOString();
    const expectedIso = input.expectedDeliveryAt
      ? new Date(input.expectedDeliveryAt).toISOString()
      : null;

    let totalCents = 0n;
    const computedItems = input.items.map((item) => {
      const qtyMilli = parseScaledDecimal(item.orderedQty, 3, 'orderedQty');
      const unitCents = parseScaledDecimal(item.unitPrice, 2, 'unitPrice');
      const lineCents = multiplyQtyByUnitCostCents(qtyMilli, unitCents);
      totalCents += lineCents;
      return {
        item,
        qtyStr: formatScaledDecimal(qtyMilli, 3),
        unitPriceStr: formatScaledDecimal(unitCents, 2),
        lineTotalStr: formatScaledDecimal(lineCents, 2),
      };
    });

    let id: string;
    try {
      const res = await tx.execute(sql`
        INSERT INTO purchase_orders (
          order_number, supplier_id, warehouse_id, status, order_date,
          expected_delivery_at, currency, total_amount, comment,
          idempotency_key, source, is_pre_cutover_test, created_by_user_id, updated_at
        )
        VALUES (
          ${documentNumber},
          ${input.supplierId}::uuid,
          ${input.warehouseId}::uuid,
          'draft',
          ${orderDateIso}::timestamptz,
          ${expectedIso ? sql`${expectedIso}::timestamptz` : sql`NULL`},
          ${input.currency ?? 'RUB'},
          ${formatScaledDecimal(totalCents, 2)}::numeric(14,2),
          ${input.comment?.trim() || null},
          ${input.idempotencyKey ?? null},
          'erp',
          ${isPreCutover},
          ${actor.userId}::uuid,
          now()
        )
        RETURNING id
      `);
      id = normalizeRows<{ id: string }>(res)[0]!.id;
    } catch (error) {
      if (extractPgErrorCode(error) === '23505' && input.idempotencyKey) {
        const existing = await tx.execute(
          sql`SELECT id FROM purchase_orders WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1`,
        );
        const foundId = normalizeRows<{ id: string }>(existing)[0]?.id;
        if (foundId) return foundId;
      }
      throw error;
    }

    for (const ci of computedItems) {
      await tx.execute(sql`
        INSERT INTO purchase_order_items (
          order_id, product_id, ordered_qty, received_qty, unit_price, line_total, supplier_sku, note
        )
        VALUES (
          ${id}::uuid,
          ${ci.item.productId}::uuid,
          ${ci.qtyStr}::numeric(14,3),
          0,
          ${ci.unitPriceStr}::numeric(14,2),
          ${ci.lineTotalStr}::numeric(14,2),
          ${ci.item.supplierSku?.trim() || null},
          ${ci.item.note?.trim() || null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_order.created',
        entityType: 'purchase_order',
        entityId: id,
        newValues: {
          orderNumber: documentNumber,
          supplierId: input.supplierId,
          warehouseId: input.warehouseId,
          itemsCount: input.items.length,
          totalAmount: formatScaledDecimal(totalCents, 2),
          status: 'draft',
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return id;
  });

  return getPurchaseOrderDetailService(actor, orderId);
}

export async function updatePurchaseOrderDraftService(
  actor: PurchasingActorContext,
  orderId: string,
  input: UpdatePurchaseOrderInput,
): Promise<PurchaseOrderDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(orderId, 'orderId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, status, order_number
      FROM purchase_orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<{ id: string; status: PurchaseOrderStatus; order_number: string }>(curRes)[0];
    if (!cur) throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Заказ поставщику не найден.');
    if (cur.status !== 'draft') {
      throw new AppError(
        409,
        'PURCHASE_ORDER_NOT_EDITABLE',
        'Исходные позиции и цены заказа можно редактировать только в статусе «Черновик» (draft). После подтверждения заказа исходные заказанные количества и цены сохраняются неизменными.',
      );
    }

    await assertOrderReferencesInTx(
      tx,
      input.supplierId,
      input.warehouseId,
      input.items.map((i) => i.productId),
    );

    let totalCents = 0n;
    const computedItems = input.items.map((item) => {
      const qtyMilli = parseScaledDecimal(item.orderedQty, 3, 'orderedQty');
      const unitCents = parseScaledDecimal(item.unitPrice, 2, 'unitPrice');
      const lineCents = multiplyQtyByUnitCostCents(qtyMilli, unitCents);
      totalCents += lineCents;
      return {
        item,
        qtyStr: formatScaledDecimal(qtyMilli, 3),
        unitPriceStr: formatScaledDecimal(unitCents, 2),
        lineTotalStr: formatScaledDecimal(lineCents, 2),
      };
    });

    const orderDateIso = input.orderDate ? new Date(input.orderDate).toISOString() : undefined;
    const expectedIso = input.expectedDeliveryAt
      ? new Date(input.expectedDeliveryAt).toISOString()
      : null;

    await tx.execute(sql`
      UPDATE purchase_orders
      SET
        supplier_id = ${input.supplierId}::uuid,
        warehouse_id = ${input.warehouseId}::uuid,
        order_date = COALESCE(${orderDateIso ? sql`${orderDateIso}::timestamptz` : sql`NULL`}, order_date),
        expected_delivery_at = ${expectedIso ? sql`${expectedIso}::timestamptz` : sql`NULL`},
        currency = ${input.currency ?? 'RUB'},
        total_amount = ${formatScaledDecimal(totalCents, 2)}::numeric(14,2),
        comment = ${input.comment?.trim() || null},
        updated_at = now()
      WHERE id = ${orderId}::uuid
    `);

    await tx.execute(sql`DELETE FROM purchase_order_items WHERE order_id = ${orderId}::uuid`);

    for (const ci of computedItems) {
      await tx.execute(sql`
        INSERT INTO purchase_order_items (
          order_id, product_id, ordered_qty, received_qty, unit_price, line_total, supplier_sku, note
        )
        VALUES (
          ${orderId}::uuid,
          ${ci.item.productId}::uuid,
          ${ci.qtyStr}::numeric(14,3),
          0,
          ${ci.unitPriceStr}::numeric(14,2),
          ${ci.lineTotalStr}::numeric(14,2),
          ${ci.item.supplierSku?.trim() || null},
          ${ci.item.note?.trim() || null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_order.updated',
        entityType: 'purchase_order',
        entityId: orderId,
        newValues: {
          orderNumber: cur.order_number,
          itemsCount: input.items.length,
          totalAmount: formatScaledDecimal(totalCents, 2),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getPurchaseOrderDetailService(actor, orderId);
}

export async function copyPurchaseOrderService(
  actor: PurchasingActorContext,
  orderId: string,
): Promise<PurchaseOrderDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(orderId, 'orderId');

  const newId = await withTransaction(async (tx) => {
    const origRes = await tx.execute(sql`
      SELECT supplier_id, warehouse_id, currency, total_amount::text AS total_amount, comment
      FROM purchase_orders
      WHERE id = ${orderId}::uuid
      LIMIT 1
    `);
    const orig = normalizeRows<{
      supplier_id: string;
      warehouse_id: string;
      currency: string;
      total_amount: string;
      comment: string | null;
    }>(origRes)[0];
    if (!orig) throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Исходный заказ не найден.');

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber } = await allocateNextDocumentNumber(tx, 'purchase_order');

    const copyRes = await tx.execute(sql`
      INSERT INTO purchase_orders (
        order_number, supplier_id, warehouse_id, status, order_date,
        currency, total_amount, comment, copied_from_id,
        source, is_pre_cutover_test, created_by_user_id, updated_at
      )
      VALUES (
        ${documentNumber},
        ${orig.supplier_id}::uuid,
        ${orig.warehouse_id}::uuid,
        'draft',
        now(),
        ${orig.currency},
        ${orig.total_amount}::numeric(14,2),
        ${orig.comment},
        ${orderId}::uuid,
        'erp',
        ${isPreCutover},
        ${actor.userId}::uuid,
        now()
      )
      RETURNING id
    `);
    const copiedId = normalizeRows<{ id: string }>(copyRes)[0]!.id;

    await tx.execute(sql`
      INSERT INTO purchase_order_items (
        order_id, product_id, ordered_qty, received_qty, unit_price, line_total, supplier_sku, note
      )
      SELECT ${copiedId}::uuid, product_id, ordered_qty, 0, unit_price, line_total, supplier_sku, note
      FROM purchase_order_items
      WHERE order_id = ${orderId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_order.copied',
        entityType: 'purchase_order',
        entityId: copiedId,
        newValues: { copiedFromId: orderId, orderNumber: documentNumber },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return copiedId;
  });

  return getPurchaseOrderDetailService(actor, newId);
}

export async function openPurchaseOrderService(
  actor: PurchasingActorContext,
  orderId: string,
): Promise<PurchaseOrderDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(orderId, 'orderId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, status, order_number
      FROM purchase_orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<{ id: string; status: PurchaseOrderStatus; order_number: string }>(curRes)[0];
    if (!cur) throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Заказ поставщику не найден.');
    if (cur.status !== 'draft') {
      throw new AppError(
        409,
        'INVALID_ORDER_TRANSITION',
        `Перевести в статус «Открыт» можно только черновик (текущий статус: ${cur.status}).`,
      );
    }

    const itemsCntRes = await tx.execute(
      sql`SELECT count(*)::int AS cnt FROM purchase_order_items WHERE order_id = ${orderId}::uuid`,
    );
    if (Number(normalizeRows<{ cnt: number }>(itemsCntRes)[0]?.cnt ?? 0) === 0) {
      throw new AppError(400, 'EMPTY_DOCUMENT', 'Нельзя открыть заказ без товарных позиций.');
    }

    await tx.execute(sql`
      UPDATE purchase_orders
      SET status = 'open', opened_at = now(), opened_by_user_id = ${actor.userId}::uuid, updated_at = now()
      WHERE id = ${orderId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_order.opened',
        entityType: 'purchase_order',
        entityId: orderId,
        oldValues: { status: 'draft' },
        newValues: { status: 'open', orderNumber: cur.order_number },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getPurchaseOrderDetailService(actor, orderId);
}

export async function closeShortPurchaseOrderService(
  actor: PurchasingActorContext,
  orderId: string,
  input: CloseShortPurchaseOrderInput,
): Promise<PurchaseOrderDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(orderId, 'orderId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, status, order_number
      FROM purchase_orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<{ id: string; status: PurchaseOrderStatus; order_number: string }>(curRes)[0];
    if (!cur) throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Заказ поставщику не найден.');
    if (cur.status !== 'open' && cur.status !== 'partial') {
      throw new AppError(
        409,
        'INVALID_ORDER_TRANSITION',
        `Закрыть с недопоставкой можно только открытый или частично принятый заказ (текущий статус: ${cur.status}).`,
      );
    }

    // Never overwrite ordered_qty — preserve original ordered vs actual received!
    await tx.execute(sql`
      UPDATE purchase_orders
      SET
        status = 'closed_short',
        closed_at = now(),
        closed_by_user_id = ${actor.userId}::uuid,
        close_short_reason = ${input.reason.trim()},
        updated_at = now()
      WHERE id = ${orderId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_order.closed_short',
        entityType: 'purchase_order',
        entityId: orderId,
        oldValues: { status: cur.status },
        newValues: {
          status: 'closed_short',
          orderNumber: cur.order_number,
          reason: input.reason.trim(),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getPurchaseOrderDetailService(actor, orderId);
}

export async function cancelPurchaseOrderService(
  actor: PurchasingActorContext,
  orderId: string,
  input: CancelPurchaseOrderInput,
): Promise<PurchaseOrderDetailDto> {
  assertPurchasingPermission(actor, 'purchases.cancel');
  assertUuid(orderId, 'orderId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, status, order_number
      FROM purchase_orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<{ id: string; status: PurchaseOrderStatus; order_number: string }>(curRes)[0];
    if (!cur) throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Заказ поставщику не найден.');
    if (cur.status === 'cancelled') {
      throw new AppError(409, 'INVALID_ORDER_TRANSITION', 'Заказ уже отменён.');
    }

    const postedReceiptsRes = await tx.execute(sql`
      SELECT count(*)::int AS cnt
      FROM purchase_receipts
      WHERE purchase_order_id = ${orderId}::uuid AND status = 'posted'
    `);
    const postedCount = Number(normalizeRows<{ cnt: number }>(postedReceiptsRes)[0]?.cnt ?? 0);
    if (postedCount > 0) {
      throw new AppError(
        409,
        'PURCHASE_ORDER_HAS_POSTED_RECEIPTS',
        `Нельзя отменить заказ: по нему уже есть проведённые поступления (${postedCount}). Используйте «Закрыть с недопоставкой» или сначала отмените поступления.`,
        { postedReceiptsCount: postedCount },
      );
    }

    await tx.execute(sql`
      UPDATE purchase_orders
      SET
        status = 'cancelled',
        cancelled_at = now(),
        cancelled_by_user_id = ${actor.userId}::uuid,
        cancel_reason = ${input.cancelReason.trim()},
        updated_at = now()
      WHERE id = ${orderId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'purchase_order.cancelled',
        entityType: 'purchase_order',
        entityId: orderId,
        oldValues: { status: cur.status },
        newValues: {
          status: 'cancelled',
          orderNumber: cur.order_number,
          cancelReason: input.cancelReason.trim(),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getPurchaseOrderDetailService(actor, orderId);
}
