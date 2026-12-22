import { sql } from 'drizzle-orm';
import type { PermissionCode, RoleCode } from '../../../shared/rbac.ts';
import type {
  CreateSupplierInput,
  PurchaseOrderListItemDto,
  PurchasingAnalyticsOverviewDto,
  SupplierOperationalDetailDto,
  SupplierPriceHistoryPointDto,
  SupplierProductLinkDto,
  SupplierReliabilityMetricsDto,
  UpdateSupplierInput,
  UpsertProductSupplierInput,
} from '../../../shared/purchasing-stage3d.ts';
import { db, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { isGenericSourceSupplierRecord } from '../repositories/suppliers.repository.ts';
import { AppError } from './auth.service.ts';
import { resolveIsPreCutoverTestInTx } from './document-lifecycle.service.ts';
import { canViewCostPrices } from './products.service.ts';
import type { ReversalAuditSource } from './stock-reversal.service.ts';

export interface PurchasingActorContext {
  userId: string;
  roles: readonly RoleCode[];
  permissions: readonly PermissionCode[];
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректный идентификатор ${fieldName}.`);
  }
}

export function assertPurchasingPermission(
  actor: PurchasingActorContext,
  permission: PermissionCode,
): void {
  if (!actor.permissions.includes(permission)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      `Недостаточно прав для выполнения операции (${permission}).`,
      { requiredPermission: permission },
    );
  }
}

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
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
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

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/* -------------------------------------------------------------------------- */
/* Supplier Operational Card (Terms + Products + Orders + Price History + KPI)*/
/* -------------------------------------------------------------------------- */

export async function getSupplierOperationalDetailService(
  actor: PurchasingActorContext,
  supplierId: string,
): Promise<SupplierOperationalDetailDto> {
  assertPurchasingPermission(actor, 'purchases.read');
  assertUuid(supplierId, 'supplierId');

  const costVisible = canViewCostPrices(actor.permissions);

  const [supRes, statsRes, reliabilityRes, productsRes, ordersRes, priceHistoryRes] =
    await Promise.all([
      db.execute(sql`
        SELECT
          id, name, inn, kpp, phone, email, address, payment_terms,
          default_lead_time_days, min_order_amount::text AS min_order_amount,
          contacts, notes, is_active, archived_at, source, external_id,
          is_pre_cutover_test, created_at, updated_at
        FROM suppliers
        WHERE id = ${supplierId}::uuid
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM purchase_receipts WHERE supplier_id = ${supplierId}::uuid AND status = 'posted') AS receipts_count,
          (SELECT count(*)::int FROM returns WHERE supplier_id = ${supplierId}::uuid AND return_type = 'supplier_return') AS returns_count,
          (SELECT count(*)::int FROM purchase_orders WHERE supplier_id = ${supplierId}::uuid) AS orders_count,
          (SELECT COALESCE(SUM(total_amount), 0)::text FROM purchase_receipts WHERE supplier_id = ${supplierId}::uuid AND status = 'posted') AS receipts_total,
          (SELECT MIN(received_at) FROM purchase_receipts WHERE supplier_id = ${supplierId}::uuid AND status = 'posted') AS first_receipt_at,
          (SELECT MAX(received_at) FROM purchase_receipts WHERE supplier_id = ${supplierId}::uuid AND status = 'posted') AS last_receipt_at
      `),
      db.execute(sql`
        WITH po_stats AS (
          SELECT
            po.id,
            po.status,
            po.order_date,
            po.expected_delivery_at,
            COALESCE(SUM(poi.ordered_qty), 0) AS ordered_qty,
            COALESCE(SUM(poi.received_qty), 0) AS received_qty,
            (
              SELECT MIN(pr.received_at)
              FROM purchase_receipts pr
              WHERE pr.purchase_order_id = po.id
                AND pr.status = 'posted'
            ) AS first_receipt_at
          FROM purchase_orders po
          LEFT JOIN purchase_order_items poi ON poi.order_id = po.id
          WHERE po.supplier_id = ${supplierId}::uuid
          GROUP BY po.id
        )
        SELECT
          count(*)::int AS orders_total,
          count(*) FILTER (WHERE status = 'open')::int AS orders_open,
          count(*) FILTER (WHERE status = 'partial')::int AS orders_partial,
          count(*) FILTER (WHERE status = 'completed')::int AS orders_completed,
          count(*) FILTER (WHERE status = 'closed_short')::int AS orders_closed_short,
          count(*) FILTER (WHERE status = 'cancelled')::int AS orders_cancelled,
          COALESCE(SUM(ordered_qty) FILTER (WHERE status <> 'cancelled'), 0)::text AS ordered_qty_total,
          COALESCE(SUM(received_qty) FILTER (WHERE status <> 'cancelled'), 0)::text AS received_qty_total,
          ROUND(
            AVG(EXTRACT(EPOCH FROM (expected_delivery_at - order_date)) / 86400.0)
              FILTER (WHERE expected_delivery_at IS NOT NULL AND status <> 'cancelled'),
            1
          )::float8 AS planned_lead_avg,
          ROUND(
            AVG(EXTRACT(EPOCH FROM (first_receipt_at - order_date)) / 86400.0)
              FILTER (WHERE first_receipt_at IS NOT NULL AND status <> 'cancelled'),
            1
          )::float8 AS actual_lead_avg,
          count(*) FILTER (
            WHERE expected_delivery_at IS NOT NULL
              AND first_receipt_at IS NOT NULL
              AND first_receipt_at <= expected_delivery_at + INTERVAL '1 day'
              AND status <> 'cancelled'
          )::int AS on_time_count,
          count(*) FILTER (
            WHERE expected_delivery_at IS NOT NULL
              AND first_receipt_at IS NOT NULL
              AND first_receipt_at > expected_delivery_at + INTERVAL '1 day'
              AND status <> 'cancelled'
          )::int AS late_count,
          (
            SELECT count(*)::int
            FROM purchase_receipts pr
            WHERE pr.supplier_id = ${supplierId}::uuid
              AND pr.status = 'posted'
              AND pr.over_delivery_confirmed = TRUE
          ) AS over_delivery_receipts_count
        FROM po_stats
      `),
      db.execute(sql`
        SELECT
          ps.id,
          ps.product_id,
          p.name AS product_name,
          p.sku AS product_sku,
          p.unit AS product_unit,
          p.retail_price::text AS product_retail_price,
          p.last_purchase_price::text AS product_last_purchase_price,
          ps.supplier_id,
          s.name AS supplier_name,
          ps.supplier_sku,
          ps.last_purchase_price::text AS last_purchase_price,
          ps.last_purchase_at,
          ps.currency,
          ps.lead_time_days,
          ps.moq::text AS moq,
          ps.pack_multiple::text AS pack_multiple,
          ps.is_preferred,
          ps.notes,
          ps.updated_at
        FROM product_suppliers ps
        INNER JOIN products p ON p.id = ps.product_id
        INNER JOIN suppliers s ON s.id = ps.supplier_id
        WHERE ps.supplier_id = ${supplierId}::uuid
        ORDER BY ps.is_preferred DESC, p.name ASC
        LIMIT 200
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
        WHERE po.supplier_id = ${supplierId}::uuid
        GROUP BY po.id, s.name, w.name
        ORDER BY po.order_date DESC, po.created_at DESC
        LIMIT 30
      `),
      db.execute(sql`
        SELECT
          pri.id,
          pri.product_id,
          p.name AS product_name,
          p.sku AS product_sku,
          pr.id AS receipt_id,
          pr.receipt_number,
          pr.received_at,
          pri.qty::text AS qty,
          pri.unit_price::text AS base_unit_price,
          pri.allocated_extra_unit_cost::text AS allocated_extra_unit_cost,
          COALESCE(pri.landed_unit_cost, pri.unit_price)::text AS landed_unit_cost,
          pr.currency
        FROM purchase_receipt_items pri
        INNER JOIN purchase_receipts pr ON pr.id = pri.receipt_id
        INNER JOIN products p ON p.id = pri.product_id
        WHERE pr.supplier_id = ${supplierId}::uuid
          AND pr.status = 'posted'
        ORDER BY pr.received_at DESC, pri.id DESC
        LIMIT 50
      `),
    ]);

  const sup = normalizeRows<Record<string, unknown>>(supRes)[0];
  if (!sup) {
    throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');
  }

  const st = normalizeRows<Record<string, unknown>>(statsRes)[0] ?? {};
  const rel = normalizeRows<Record<string, unknown>>(reliabilityRes)[0] ?? {};

  const orderedQtyNum = Number.parseFloat(String(rel['ordered_qty_total'] ?? '0'));
  const receivedQtyNum = Number.parseFloat(String(rel['received_qty_total'] ?? '0'));
  const fulfillmentRatePct =
    orderedQtyNum > 0 ? Math.round((receivedQtyNum / orderedQtyNum) * 1000) / 10 : null;

  const onTimeCount = Number(rel['on_time_count'] ?? 0);
  const lateCount = Number(rel['late_count'] ?? 0);
  const measuredDeliveries = onTimeCount + lateCount;
  const onTimeRatePct =
    measuredDeliveries > 0 ? Math.round((onTimeCount / measuredDeliveries) * 1000) / 10 : null;

  const reliability: SupplierReliabilityMetricsDto = {
    ordersTotal: Number(rel['orders_total'] ?? 0),
    ordersOpen: Number(rel['orders_open'] ?? 0),
    ordersPartial: Number(rel['orders_partial'] ?? 0),
    ordersCompleted: Number(rel['orders_completed'] ?? 0),
    ordersClosedShort: Number(rel['orders_closed_short'] ?? 0),
    ordersCancelled: Number(rel['orders_cancelled'] ?? 0),
    orderedQtyTotal: String(rel['ordered_qty_total'] ?? '0'),
    receivedQtyTotal: String(rel['received_qty_total'] ?? '0'),
    fulfillmentRatePct,
    shortDeliveryOrdersCount: Number(rel['orders_closed_short'] ?? 0),
    overDeliveryReceiptsCount: Number(rel['over_delivery_receipts_count'] ?? 0),
    plannedLeadTimeAvgDays: toNullableNumber(rel['planned_lead_avg']),
    actualLeadTimeAvgDays: toNullableNumber(rel['actual_lead_avg']),
    onTimeDeliveriesCount: onTimeCount,
    lateDeliveriesCount: lateCount,
    onTimeRatePct,
  };

  const products: SupplierProductLinkDto[] = normalizeRows<Record<string, unknown>>(productsRes).map(
    (r) => ({
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      productSku: toNullableString(r['product_sku']),
      productUnit: String(r['product_unit'] ?? 'шт'),
      productRetailPrice: String(r['product_retail_price'] ?? '0.00'),
      productLastPurchasePrice: costVisible ? toNullableString(r['product_last_purchase_price']) : null,
      supplierId: String(r['supplier_id']),
      supplierName: String(r['supplier_name']),
      supplierSku: toNullableString(r['supplier_sku']),
      lastPurchasePrice: costVisible ? toNullableString(r['last_purchase_price']) : null,
      lastPurchaseAt: toNullableIso(r['last_purchase_at']),
      currency: String(r['currency'] ?? 'RUB').trim(),
      leadTimeDays: toNullableNumber(r['lead_time_days']),
      moq: toNullableString(r['moq']),
      packMultiple: toNullableString(r['pack_multiple']),
      isPreferred: Boolean(r['is_preferred']),
      notes: toNullableString(r['notes']),
      updatedAt: toIso(r['updated_at']),
    }),
  );

  const recentOrders: PurchaseOrderListItemDto[] = normalizeRows<Record<string, unknown>>(ordersRes).map(
    (r) => ({
      id: String(r['id']),
      orderNumber: String(r['order_number']),
      supplierId: String(r['supplier_id']),
      supplierName: String(r['supplier_name']),
      warehouseId: String(r['warehouse_id']),
      warehouseName: String(r['warehouse_name']),
      status: String(r['status']) as PurchaseOrderListItemDto['status'],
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

  const recentPriceHistory: SupplierPriceHistoryPointDto[] = normalizeRows<Record<string, unknown>>(
    priceHistoryRes,
  ).map((r) => ({
    id: String(r['id']),
    productId: String(r['product_id']),
    productName: String(r['product_name']),
    productSku: toNullableString(r['product_sku']),
    receiptId: String(r['receipt_id']),
    receiptNumber: String(r['receipt_number']),
    receivedAt: toIso(r['received_at']),
    qty: String(r['qty']),
    baseUnitPrice: costVisible ? toNullableString(r['base_unit_price']) : null,
    allocatedExtraUnitCost: costVisible ? String(r['allocated_extra_unit_cost'] ?? '0.00') : '0.00',
    landedUnitCost: costVisible ? toNullableString(r['landed_unit_cost']) : null,
    currency: String(r['currency'] ?? 'RUB').trim(),
  }));

  const isGeneric = isGenericSourceSupplierRecord({
    source: String(sup['source']),
    externalId: toNullableString(sup['external_id']),
    name: String(sup['name']),
  });

  return {
    id: String(sup['id']),
    name: String(sup['name']),
    inn: toNullableString(sup['inn']),
    kpp: toNullableString(sup['kpp']),
    phone: toNullableString(sup['phone']),
    email: toNullableString(sup['email']),
    address: toNullableString(sup['address']),
    paymentTerms: toNullableString(sup['payment_terms']),
    defaultLeadTimeDays: toNullableNumber(sup['default_lead_time_days']),
    minOrderAmount: toNullableString(sup['min_order_amount']),
    contacts:
      sup['contacts'] && typeof sup['contacts'] === 'object'
        ? (sup['contacts'] as Record<string, unknown>)
        : null,
    notes: toNullableString(sup['notes']),
    isActive: Boolean(sup['is_active']),
    archivedAt: toNullableIso(sup['archived_at']),
    source: String(sup['source']) === 'erp' ? 'erp' : 'cloudshop',
    externalId: toNullableString(sup['external_id']),
    isGenericSourceSupplier: isGeneric,
    isPreCutoverTest: Boolean(sup['is_pre_cutover_test']),
    createdAt: toIso(sup['created_at']),
    updatedAt: toIso(sup['updated_at']),
    stats: {
      receiptsCount: Number(st['receipts_count'] ?? 0),
      returnsCount: Number(st['returns_count'] ?? 0),
      ordersCount: Number(st['orders_count'] ?? 0),
      receiptsTotal: costVisible ? String(st['receipts_total'] ?? '0.00') : null,
      firstReceiptAt: toNullableIso(st['first_receipt_at']),
      lastReceiptAt: toNullableIso(st['last_receipt_at']),
    },
    reliability,
    products,
    recentOrders,
    recentPriceHistory,
    costVisible,
  };
}

/* -------------------------------------------------------------------------- */
/* Supplier Create / Update / Archive / Restore                               */
/* -------------------------------------------------------------------------- */

export async function createSupplierService(
  actor: PurchasingActorContext,
  input: CreateSupplierInput,
): Promise<SupplierOperationalDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');

  const supplierId = await withTransaction(async (tx) => {
    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const name = input.name.trim();
    const inn = input.inn?.trim() || null;
    const kpp = input.kpp?.trim() || null;
    const phone = input.phone?.trim() || null;
    const email = input.email?.trim() || null;
    const address = input.address?.trim() || null;
    const paymentTerms = input.paymentTerms?.trim() || null;
    const notes = input.notes?.trim() || null;

    const res = await tx.execute(sql`
      INSERT INTO suppliers (
        name, inn, kpp, phone, email, address, payment_terms,
        default_lead_time_days, min_order_amount, contacts, notes,
        is_active, source, is_pre_cutover_test, updated_at
      )
      VALUES (
        ${name},
        ${inn},
        ${kpp},
        ${phone},
        ${email},
        ${address},
        ${paymentTerms},
        ${input.defaultLeadTimeDays ?? null},
        ${input.minOrderAmount ? sql`${input.minOrderAmount}::numeric(14,2)` : sql`NULL`},
        ${input.contacts ? sql`${JSON.stringify(input.contacts)}::jsonb` : sql`NULL`},
        ${notes},
        TRUE,
        'erp',
        ${isPreCutover},
        now()
      )
      RETURNING id
    `);
    const id = normalizeRows<{ id: string }>(res)[0]!.id;

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'supplier.created',
        entityType: 'supplier',
        entityId: id,
        newValues: {
          name,
          inn,
          kpp,
          phone,
          email,
          paymentTerms,
          defaultLeadTimeDays: input.defaultLeadTimeDays ?? null,
          isPreCutoverTest: isPreCutover,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return id;
  });

  return getSupplierOperationalDetailService(actor, supplierId);
}

export async function updateSupplierService(
  actor: PurchasingActorContext,
  supplierId: string,
  input: UpdateSupplierInput,
): Promise<SupplierOperationalDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(supplierId, 'supplierId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, name, inn, kpp, phone, email, address, payment_terms,
             default_lead_time_days, min_order_amount::text AS min_order_amount,
             contacts, notes, source, external_id
      FROM suppliers
      WHERE id = ${supplierId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<Record<string, unknown>>(curRes)[0];
    if (!cur) {
      throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');
    }

    const isGeneric = isGenericSourceSupplierRecord({
      source: String(cur['source']),
      externalId: toNullableString(cur['external_id']),
      name: String(cur['name']),
    });
    if (isGeneric && input.name !== undefined && input.name.trim() !== String(cur['name'])) {
      throw new AppError(
        409,
        'GENERIC_SUPPLIER_NAME_PROTECTED',
        'Название обобщённого исторического поставщика CloudShop («Поставщик») нельзя изменять, чтобы не исказить исторические документы.',
      );
    }

    const nextName = input.name !== undefined ? input.name.trim() : String(cur['name']);
    const nextInn = input.inn !== undefined ? input.inn?.trim() || null : toNullableString(cur['inn']);
    const nextKpp = input.kpp !== undefined ? input.kpp?.trim() || null : toNullableString(cur['kpp']);
    const nextPhone =
      input.phone !== undefined ? input.phone?.trim() || null : toNullableString(cur['phone']);
    const nextEmail =
      input.email !== undefined ? input.email?.trim() || null : toNullableString(cur['email']);
    const nextAddress =
      input.address !== undefined ? input.address?.trim() || null : toNullableString(cur['address']);
    const nextPaymentTerms =
      input.paymentTerms !== undefined
        ? input.paymentTerms?.trim() || null
        : toNullableString(cur['payment_terms']);
    const nextLeadTime =
      input.defaultLeadTimeDays !== undefined
        ? input.defaultLeadTimeDays
        : toNullableNumber(cur['default_lead_time_days']);
    const nextMinOrder =
      input.minOrderAmount !== undefined
        ? input.minOrderAmount
        : toNullableString(cur['min_order_amount']);
    const nextContacts =
      input.contacts !== undefined
        ? input.contacts
        : (cur['contacts'] as Record<string, unknown> | null);
    const nextNotes =
      input.notes !== undefined ? input.notes?.trim() || null : toNullableString(cur['notes']);

    await tx.execute(sql`
      UPDATE suppliers
      SET
        name = ${nextName},
        inn = ${nextInn},
        kpp = ${nextKpp},
        phone = ${nextPhone},
        email = ${nextEmail},
        address = ${nextAddress},
        payment_terms = ${nextPaymentTerms},
        default_lead_time_days = ${nextLeadTime},
        min_order_amount = ${nextMinOrder ? sql`${nextMinOrder}::numeric(14,2)` : sql`NULL`},
        contacts = ${nextContacts ? sql`${JSON.stringify(nextContacts)}::jsonb` : sql`NULL`},
        notes = ${nextNotes},
        updated_at = now()
      WHERE id = ${supplierId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'supplier.updated',
        entityType: 'supplier',
        entityId: supplierId,
        oldValues: {
          name: cur['name'],
          inn: cur['inn'],
          phone: cur['phone'],
          paymentTerms: cur['payment_terms'],
          defaultLeadTimeDays: cur['default_lead_time_days'],
        },
        newValues: {
          name: nextName,
          inn: nextInn,
          phone: nextPhone,
          paymentTerms: nextPaymentTerms,
          defaultLeadTimeDays: nextLeadTime,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getSupplierOperationalDetailService(actor, supplierId);
}

export async function archiveSupplierService(
  actor: PurchasingActorContext,
  supplierId: string,
): Promise<SupplierOperationalDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(supplierId, 'supplierId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, name, is_active, source, external_id
      FROM suppliers
      WHERE id = ${supplierId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<Record<string, unknown>>(curRes)[0];
    if (!cur) throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');

    const openOrdersRes = await tx.execute(sql`
      SELECT count(*)::int AS cnt
      FROM purchase_orders
      WHERE supplier_id = ${supplierId}::uuid
        AND status IN ('draft', 'open', 'partial')
    `);
    const openOrders = Number(normalizeRows<{ cnt: number }>(openOrdersRes)[0]?.cnt ?? 0);
    if (openOrders > 0) {
      throw new AppError(
        409,
        'SUPPLIER_HAS_OPEN_ORDERS',
        `Нельзя архивировать поставщика: есть активные заказы (${openOrders}). Сначала завершите или отмените их.`,
        { openOrders },
      );
    }

    await tx.execute(sql`
      UPDATE suppliers
      SET is_active = FALSE, archived_at = now(), updated_at = now()
      WHERE id = ${supplierId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'supplier.archived',
        entityType: 'supplier',
        entityId: supplierId,
        oldValues: { isActive: cur['is_active'] },
        newValues: { isActive: false },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getSupplierOperationalDetailService(actor, supplierId);
}

export async function restoreSupplierService(
  actor: PurchasingActorContext,
  supplierId: string,
): Promise<SupplierOperationalDetailDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(supplierId, 'supplierId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, is_active
      FROM suppliers
      WHERE id = ${supplierId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<Record<string, unknown>>(curRes)[0];
    if (!cur) throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');

    await tx.execute(sql`
      UPDATE suppliers
      SET is_active = TRUE, archived_at = NULL, updated_at = now()
      WHERE id = ${supplierId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'supplier.restored',
        entityType: 'supplier',
        entityId: supplierId,
        oldValues: { isActive: cur['is_active'] },
        newValues: { isActive: true },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getSupplierOperationalDetailService(actor, supplierId);
}

/* -------------------------------------------------------------------------- */
/* Product-Supplier Catalog Links (`product_suppliers`)                       */
/* -------------------------------------------------------------------------- */

export async function upsertSupplierProductLinkService(
  actor: PurchasingActorContext,
  supplierId: string,
  input: UpsertProductSupplierInput,
): Promise<SupplierProductLinkDto> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(supplierId, 'supplierId');
  assertUuid(input.productId, 'productId');

  const linkId = await withTransaction(async (tx) => {
    const [supRes, prodRes] = await Promise.all([
      tx.execute(sql`SELECT id, name FROM suppliers WHERE id = ${supplierId}::uuid LIMIT 1`),
      tx.execute(
        sql`SELECT id, name, product_kind FROM products WHERE id = ${input.productId}::uuid LIMIT 1`,
      ),
    ]);
    if (normalizeRows(supRes).length === 0) {
      throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');
    }
    const prod = normalizeRows<{ id: string; name: string; product_kind: string }>(prodRes)[0];
    if (!prod) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }
    if (prod.product_kind === 'parent_template') {
      throw new AppError(
        400,
        'PARENT_TEMPLATE_NOT_STOCKABLE',
        'Шаблонный родительский товар не может быть привязан к закупкам. Выберите конкретный вариант.',
      );
    }

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);

    if (input.isPreferred) {
      await tx.execute(sql`
        UPDATE product_suppliers
        SET is_preferred = FALSE, updated_at = now()
        WHERE product_id = ${input.productId}::uuid AND supplier_id <> ${supplierId}::uuid
      `);
    }

    const res = await tx.execute(sql`
      INSERT INTO product_suppliers (
        product_id, supplier_id, supplier_sku, last_purchase_price,
        currency, lead_time_days, moq, pack_multiple, is_preferred, notes,
        is_pre_cutover_test, updated_at
      )
      VALUES (
        ${input.productId}::uuid,
        ${supplierId}::uuid,
        ${input.supplierSku?.trim() || null},
        ${input.lastPurchasePrice ? sql`${input.lastPurchasePrice}::numeric(14,2)` : sql`NULL`},
        ${input.currency ?? 'RUB'},
        ${input.leadTimeDays ?? null},
        ${input.moq ? sql`${input.moq}::numeric(14,3)` : sql`NULL`},
        ${input.packMultiple ? sql`${input.packMultiple}::numeric(14,3)` : sql`NULL`},
        ${input.isPreferred ?? false},
        ${input.notes?.trim() || null},
        ${isPreCutover},
        now()
      )
      ON CONFLICT (product_id, supplier_id) DO UPDATE
      SET
        supplier_sku = EXCLUDED.supplier_sku,
        last_purchase_price = COALESCE(EXCLUDED.last_purchase_price, product_suppliers.last_purchase_price),
        currency = EXCLUDED.currency,
        lead_time_days = EXCLUDED.lead_time_days,
        moq = EXCLUDED.moq,
        pack_multiple = EXCLUDED.pack_multiple,
        is_preferred = EXCLUDED.is_preferred,
        notes = EXCLUDED.notes,
        updated_at = now()
      RETURNING id
    `);
    const id = normalizeRows<{ id: string }>(res)[0]!.id;

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'product_supplier.upserted',
        entityType: 'product_supplier',
        entityId: id,
        newValues: {
          supplierId,
          productId: input.productId,
          supplierSku: input.supplierSku ?? null,
          lastPurchasePrice: input.lastPurchasePrice ?? null,
          leadTimeDays: input.leadTimeDays ?? null,
          isPreferred: input.isPreferred ?? false,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return id;
  });

  const detail = await getSupplierOperationalDetailService(actor, supplierId);
  const found = detail.products.find((p) => p.id === linkId);
  if (!found) {
    throw new AppError(500, 'PRODUCT_SUPPLIER_LOAD_FAILED', 'Не удалось загрузить привязку товара к поставщику.');
  }
  return found;
}

export async function deleteSupplierProductLinkService(
  actor: PurchasingActorContext,
  supplierId: string,
  productId: string,
): Promise<{ deleted: true }> {
  assertPurchasingPermission(actor, 'purchases.write');
  assertUuid(supplierId, 'supplierId');
  assertUuid(productId, 'productId');

  await withTransaction(async (tx) => {
    const res = await tx.execute(sql`
      DELETE FROM product_suppliers
      WHERE supplier_id = ${supplierId}::uuid AND product_id = ${productId}::uuid
      RETURNING id
    `);
    const deleted = normalizeRows<{ id: string }>(res)[0];
    if (!deleted) {
      throw new AppError(404, 'PRODUCT_SUPPLIER_NOT_FOUND', 'Связь товара с поставщиком не найдена.');
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'product_supplier.deleted',
        entityType: 'product_supplier',
        entityId: deleted.id,
        oldValues: { supplierId, productId },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return { deleted: true };
}

/* -------------------------------------------------------------------------- */
/* 3D.6 — Purchasing Analytics Overview                                       */
/* -------------------------------------------------------------------------- */

export async function getPurchasingAnalyticsOverviewService(
  actor: PurchasingActorContext,
): Promise<PurchasingAnalyticsOverviewDto> {
  assertPurchasingPermission(actor, 'purchases.read');
  const costVisible = canViewCostPrices(actor.permissions);

  const [summaryRes, reliabilityRes, priceDynamicsRes] = await Promise.all([
    db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM suppliers WHERE is_active = TRUE) AS active_suppliers_count,
        (SELECT count(*)::int FROM purchase_orders) AS orders_total,
        (SELECT count(*)::int FROM purchase_orders WHERE status IN ('open', 'partial')) AS orders_open_or_partial,
        (SELECT count(*)::int FROM purchase_orders WHERE status = 'closed_short') AS orders_closed_short,
        (SELECT count(*)::int FROM purchase_receipts WHERE source = 'erp' AND status = 'posted') AS erp_receipts_posted,
        (SELECT count(*)::int FROM purchase_receipts WHERE source = 'cloudshop' AND status = 'posted') AS cs_receipts_posted,
        (SELECT COALESCE(SUM(subtotal_amount - discount_amount), 0)::text FROM purchase_receipts WHERE source = 'erp' AND status = 'posted') AS erp_goods_total,
        (SELECT COALESCE(SUM(extra_costs_amount), 0)::text FROM purchase_receipts WHERE source = 'erp' AND status = 'posted') AS erp_extra_total,
        (SELECT COALESCE(SUM(total_amount), 0)::text FROM purchase_receipts WHERE source = 'erp' AND status = 'posted') AS erp_landed_total
    `),
    db.execute(sql`
      WITH po_agg AS (
        SELECT
          po.supplier_id,
          count(DISTINCT po.id)::int AS orders_total,
          count(DISTINCT po.id) FILTER (WHERE po.status = 'completed')::int AS orders_completed,
          count(DISTINCT po.id) FILTER (WHERE po.status = 'closed_short')::int AS orders_closed_short,
          COALESCE(SUM(poi.ordered_qty) FILTER (WHERE po.status <> 'cancelled'), 0) AS ordered_qty,
          COALESCE(SUM(poi.received_qty) FILTER (WHERE po.status <> 'cancelled'), 0) AS received_qty,
          ROUND(
            AVG(EXTRACT(EPOCH FROM (po.expected_delivery_at - po.order_date)) / 86400.0)
              FILTER (WHERE po.expected_delivery_at IS NOT NULL AND po.status <> 'cancelled'),
            1
          )::float8 AS planned_lead_avg
        FROM purchase_orders po
        LEFT JOIN purchase_order_items poi ON poi.order_id = po.id
        GROUP BY po.supplier_id
      ),
      po_lead AS (
        SELECT
          po.supplier_id,
          ROUND(
            AVG(EXTRACT(EPOCH FROM (fr.first_received_at - po.order_date)) / 86400.0),
            1
          )::float8 AS actual_lead_avg,
          count(*) FILTER (
            WHERE po.expected_delivery_at IS NOT NULL
              AND fr.first_received_at <= po.expected_delivery_at + INTERVAL '1 day'
          )::int AS on_time_cnt,
          count(*) FILTER (
            WHERE po.expected_delivery_at IS NOT NULL
          )::int AS measured_cnt
        FROM purchase_orders po
        INNER JOIN (
          SELECT purchase_order_id, MIN(received_at) AS first_received_at
          FROM purchase_receipts
          WHERE status = 'posted' AND purchase_order_id IS NOT NULL
          GROUP BY purchase_order_id
        ) fr ON fr.purchase_order_id = po.id
        WHERE po.status <> 'cancelled'
        GROUP BY po.supplier_id
      ),
      rc_agg AS (
        SELECT
          supplier_id,
          count(*)::int AS receipts_count,
          COALESCE(SUM(total_amount), 0)::text AS receipts_total,
          count(*) FILTER (WHERE over_delivery_confirmed = TRUE)::int AS over_delivery_cnt
        FROM purchase_receipts
        WHERE status = 'posted' AND supplier_id IS NOT NULL
        GROUP BY supplier_id
      )
      SELECT
        s.id AS supplier_id,
        s.name AS supplier_name,
        s.source,
        s.external_id,
        COALESCE(pa.orders_total, 0)::int AS orders_total,
        COALESCE(pa.orders_completed, 0)::int AS orders_completed,
        COALESCE(pa.orders_closed_short, 0)::int AS orders_closed_short,
        COALESCE(pa.ordered_qty, 0)::text AS ordered_qty_total,
        COALESCE(pa.received_qty, 0)::text AS received_qty_total,
        pa.planned_lead_avg,
        pl.actual_lead_avg,
        pl.on_time_cnt,
        pl.measured_cnt,
        COALESCE(ra.receipts_count, 0)::int AS receipts_count,
        COALESCE(ra.receipts_total, '0.00')::text AS receipts_total,
        COALESCE(ra.over_delivery_cnt, 0)::int AS over_delivery_cnt
      FROM suppliers s
      LEFT JOIN po_agg pa ON pa.supplier_id = s.id
      LEFT JOIN po_lead pl ON pl.supplier_id = s.id
      LEFT JOIN rc_agg ra ON ra.supplier_id = s.id
      WHERE COALESCE(pa.orders_total, 0) > 0 OR COALESCE(ra.receipts_count, 0) > 0
      ORDER BY COALESCE(pa.orders_total, 0) DESC, COALESCE(ra.receipts_count, 0) DESC, s.name ASC
      LIMIT 40
    `),
    db.execute(sql`
      WITH ranked AS (
        SELECT
          pri.id,
          pri.product_id,
          p.name AS product_name,
          p.sku AS product_sku,
          p.retail_price::text AS retail_price,
          pr.supplier_id,
          s.name AS supplier_name,
          pr.id AS receipt_id,
          pr.receipt_number,
          pr.received_at,
          pri.qty::text AS qty,
          pri.unit_price::text AS base_unit_price,
          pri.allocated_extra_unit_cost::text AS extra_unit_cost,
          COALESCE(pri.landed_unit_cost, pri.unit_price)::text AS landed_unit_cost,
          LAG(pri.unit_price) OVER (PARTITION BY pri.product_id ORDER BY pr.received_at ASC, pri.id ASC)::text AS prev_unit_price
        FROM purchase_receipt_items pri
        INNER JOIN purchase_receipts pr ON pr.id = pri.receipt_id
        INNER JOIN products p ON p.id = pri.product_id
        LEFT JOIN suppliers s ON s.id = pr.supplier_id
        WHERE pr.status = 'posted'
          AND pri.unit_price IS NOT NULL
      )
      SELECT *
      FROM ranked
      ORDER BY received_at DESC, id DESC
      LIMIT 50
    `),
  ]);

  const s = normalizeRows<Record<string, unknown>>(summaryRes)[0] ?? {};
  const erpGoodsNum = Number.parseFloat(String(s['erp_goods_total'] ?? '0'));
  const erpExtraNum = Number.parseFloat(String(s['erp_extra_total'] ?? '0'));
  const extraSharePct =
    erpGoodsNum > 0 ? Math.round((erpExtraNum / erpGoodsNum) * 1000) / 10 : null;

  const supplierReliability = normalizeRows<Record<string, unknown>>(reliabilityRes).map((r) => {
    const orderedNum = Number.parseFloat(String(r['ordered_qty_total'] ?? '0'));
    const receivedNum = Number.parseFloat(String(r['received_qty_total'] ?? '0'));
    const onTimeCnt = Number(r['on_time_cnt'] ?? 0);
    const measuredCnt = Number(r['measured_cnt'] ?? 0);

    return {
      supplierId: String(r['supplier_id']),
      supplierName: String(r['supplier_name']),
      isGenericSourceSupplier: isGenericSourceSupplierRecord({
        source: String(r['source']),
        externalId: toNullableString(r['external_id']),
        name: String(r['supplier_name']),
      }),
      ordersTotal: Number(r['orders_total'] ?? 0),
      ordersCompleted: Number(r['orders_completed'] ?? 0),
      ordersClosedShort: Number(r['orders_closed_short'] ?? 0),
      orderedQtyTotal: String(r['ordered_qty_total'] ?? '0'),
      receivedQtyTotal: String(r['received_qty_total'] ?? '0'),
      fulfillmentRatePct:
        orderedNum > 0 ? Math.round((receivedNum / orderedNum) * 1000) / 10 : null,
      overDeliveryReceiptsCount: Number(r['over_delivery_cnt'] ?? 0),
      plannedLeadTimeAvgDays: toNullableNumber(r['planned_lead_avg']),
      actualLeadTimeAvgDays: toNullableNumber(r['actual_lead_avg']),
      onTimeRatePct: measuredCnt > 0 ? Math.round((onTimeCnt / measuredCnt) * 1000) / 10 : null,
      receiptsCount: Number(r['receipts_count'] ?? 0),
      receiptsTotal: costVisible ? String(r['receipts_total'] ?? '0.00') : null,
    };
  });

  const recentPurchasePriceDynamics = normalizeRows<Record<string, unknown>>(priceDynamicsRes).map(
    (r) => {
      const curPrice = r['base_unit_price'] !== null ? Number.parseFloat(String(r['base_unit_price'])) : null;
      const prevPrice = r['prev_unit_price'] !== null ? Number.parseFloat(String(r['prev_unit_price'])) : null;
      const deltaPct =
        costVisible && curPrice !== null && prevPrice !== null && prevPrice > 0
          ? Math.round(((curPrice - prevPrice) / prevPrice) * 1000) / 10
          : null;

      return {
        productId: String(r['product_id']),
        productName: String(r['product_name']),
        productSku: toNullableString(r['product_sku']),
        supplierId: toNullableString(r['supplier_id']),
        supplierName: toNullableString(r['supplier_name']),
        receiptId: String(r['receipt_id']),
        receiptNumber: String(r['receipt_number']),
        receivedAt: toIso(r['received_at']),
        qty: String(r['qty']),
        baseUnitPrice: costVisible ? toNullableString(r['base_unit_price']) : null,
        extraUnitCost: costVisible ? String(r['extra_unit_cost'] ?? '0.00') : '0.00',
        landedUnitCost: costVisible ? toNullableString(r['landed_unit_cost']) : null,
        retailPrice: String(r['retail_price'] ?? '0.00'),
        previousBaseUnitPrice: costVisible ? toNullableString(r['prev_unit_price']) : null,
        priceDeltaPct: deltaPct,
      };
    },
  );

  return {
    summary: {
      activeSuppliersCount: Number(s['active_suppliers_count'] ?? 0),
      ordersTotal: Number(s['orders_total'] ?? 0),
      ordersOpenOrPartial: Number(s['orders_open_or_partial'] ?? 0),
      ordersClosedShort: Number(s['orders_closed_short'] ?? 0),
      erpReceiptsPostedCount: Number(s['erp_receipts_posted'] ?? 0),
      historicalCloudshopReceiptsCount: Number(s['cs_receipts_posted'] ?? 0),
      erpGoodsPurchasedTotal: costVisible ? String(s['erp_goods_total'] ?? '0.00') : null,
      erpExtraExpensesTotal: costVisible ? String(s['erp_extra_total'] ?? '0.00') : null,
      erpLandedCostTotal: costVisible ? String(s['erp_landed_total'] ?? '0.00') : null,
      extraExpensesSharePct: costVisible ? extraSharePct : null,
    },
    supplierReliability,
    recentPurchasePriceDynamics,
    costVisible,
  };
}
