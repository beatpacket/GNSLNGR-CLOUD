import { sql } from 'drizzle-orm';
import {
  computeEffectiveSaleItemUnitPrice,
  computeReturnLinePricing,
  computeReturnTotal,
  type CancelReturnInput,
  type CreateReturnInput,
  type PermissionCode,
  type PostReturnInput,
  type PostReturnResponse,
  type ReturnDetailDto,
  type ReturnItemCondition,
  type ReturnLifecycleActionInput,
  type ReturnLineInput,
  type ReturnRestockDecision,
  type ReturnSaleSearchItemDto,
  type ReturnsListQueryInput,
  type ReturnsListResponse,
  type ReturnsSummaryResponse,
  type ReturnableSaleDetailDto,
  type RoleCode,
  type UpdateReturnInput,
} from '../../../shared/index.ts';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { allocateNextDocumentNumber } from '../repositories/document-sequences.repository.ts';
import {
  getReturnDetailRepo,
  getReturnableSaleDetailRepo,
  getReturnsSummaryRepo,
  listReturnsRepo,
  searchPostedSalesForReturnRepo,
} from '../repositories/returns.repository.ts';
import { listWarehousesRepo } from '../repositories/warehouse-operations.repository.ts';
import { AppError } from './auth.service.ts';
import {
  assertExpectedDocumentVersion,
  assertValidDocumentTransition,
  cancelErpDocumentInTx,
  markErpDocumentPostedInTx,
  resolveIsPreCutoverTestInTx,
  returnErpDocumentToDraftInTx,
  submitErpDocumentForReviewInTx,
} from './document-lifecycle.service.ts';
import {
  classifyCostCompleteness,
  createCostLayerAndSettleDeficitsInTx,
  formatScaledDecimal,
  multiplyQtyByUnitCostCents,
  parseScaledDecimal,
  voidInboundCostLayersByMovementInTx,
  type CostSourceType,
} from './fifo-cost.service.ts';
import { canViewCostPrices } from './products.service.ts';
import type { ReversalAuditSource } from './stock-reversal.service.ts';

export interface ReturnsActorContext {
  userId: string;
  roles: readonly RoleCode[];
  permissions: readonly PermissionCode[];
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректный идентификатор ${fieldName}.`);
  }
}

function assertPermission(actor: ReturnsActorContext, permission: PermissionCode): void {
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

function extractPgErrorDetails(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let i = 0; i < 6 && current && typeof current === 'object'; i += 1) {
    const rec = current as Record<string, unknown>;
    if (typeof rec['code'] === 'string') {
      return {
        code: rec['code'],
        constraint: typeof rec['constraint'] === 'string' ? rec['constraint'] : undefined,
      };
    }
    current = rec['cause'];
  }
  return {};
}

function getVisibility(actor: ReturnsActorContext) {
  return {
    costVisible: canViewCostPrices(actor.permissions),
    movementsVisible: actor.permissions.includes('inventory.read'),
    customerContactsVisible: actor.permissions.includes('customers.read'),
  };
}

function getCapabilities(actor: ReturnsActorContext) {
  return {
    canWrite: actor.permissions.includes('sales.write'),
    canPost: actor.permissions.includes('sales.post'),
    canCancel: actor.permissions.includes('sales.cancel'),
    canReturnWithoutSale: actor.permissions.includes('sales.return_without_sale'),
    canOverridePrice: actor.permissions.includes('sales.price_override'),
  };
}

function assertCanReturnWithoutSale(actor: ReturnsActorContext): void {
  if (!actor.permissions.includes('sales.return_without_sale')) {
    throw new AppError(
      403,
      'RETURN_WITHOUT_SALE_FORBIDDEN',
      'Оформление возврата без исходной продажи требует права sales.return_without_sale (E.2).',
      { requiredPermission: 'sales.return_without_sale' },
    );
  }
}

function assertReturnWithoutSaleReason(reasonNote: string | null | undefined): string {
  const trimmed = (reasonNote ?? '').trim();
  if (trimmed.length === 0) {
    throw new AppError(
      400,
      'RETURN_REASON_REQUIRED',
      'Для возврата без исходной продажи обязательно укажите причину возврата.',
    );
  }
  return trimmed;
}

interface LockedSaleHeader {
  id: string;
  sale_number: string;
  source: string;
  status: string;
  warehouse_id: string;
  customer_id: string | null;
}

interface LockedSaleItemRow {
  id: string;
  product_id: string | null;
  product_name: string;
  sku: string | null;
  qty: string;
  unit_price: string;
  line_total: string;
  unit_cost: string | null;
  cost_source: string | null;
  posted_returned_qty: string;
  pending_returned_qty: string;
  posted_refunded_amount: string;
}

interface ResolvedReturnLine {
  originalSaleItemId: string | null;
  productId: string;
  productNameSnapshot: string;
  skuSnapshot: string | null;
  qty: string;
  unitPrice: string;
  lineTotal: string;
  unitCost: string | null;
  costSource: 'cloudshop_movement' | 'erp_calculated' | 'estimated' | 'unknown';
  itemCondition: ReturnItemCondition;
  restockDecision: ReturnRestockDecision;
  note: string | null;
  requiresPriceOverride: boolean;
}

async function lockAndVerifyOriginalSale(
  tx: DbExecutor,
  saleId: string,
): Promise<LockedSaleHeader> {
  assertUuid(saleId, 'originalSaleId');
  const res = await tx.execute(sql`
    SELECT id, sale_number, source, status, warehouse_id, customer_id
    FROM sales
    WHERE id = ${saleId}::uuid
    FOR UPDATE
  `);
  const row = normalizeRows<LockedSaleHeader>(res)[0];
  if (!row) {
    throw new AppError(404, 'SALE_NOT_FOUND', 'Исходная продажа не найдена.');
  }
  if (row.status !== 'posted') {
    throw new AppError(
      409,
      'ORIGINAL_SALE_NOT_POSTED',
      `Невозможно оформить возврат по непроведённой или отменённой продаже (статус: ${row.status}).`,
      { saleId, status: row.status },
    );
  }
  return row;
}

async function loadOriginalSaleItemsWithReturnsInTx(
  tx: DbExecutor,
  saleId: string,
  excludeReturnId: string | null,
): Promise<Map<string, LockedSaleItemRow>> {
  const excludeClause = excludeReturnId
    ? sql`AND r.id <> ${excludeReturnId}::uuid`
    : sql``;

  const res = await tx.execute(sql`
    SELECT
      si.id,
      si.product_id,
      COALESCE(si.product_name_snapshot, p.name, 'Товар') AS product_name,
      COALESCE(si.sku_snapshot, p.sku) AS sku,
      si.qty::numeric(14,3)::text AS qty,
      si.unit_price::numeric(14,2)::text AS unit_price,
      si.line_total::numeric(14,2)::text AS line_total,
      si.unit_cost::numeric(14,2)::text AS unit_cost,
      si.cost_source,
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

  const rows = normalizeRows<LockedSaleItemRow>(res);
  return new Map(rows.map((r) => [r.id, r]));
}

async function resolveAndValidateReturnLinesInTx(
  tx: DbExecutor,
  actor: ReturnsActorContext,
  originalSale: LockedSaleHeader | null,
  rawItems: ReturnLineInput[],
  excludeReturnId: string | null,
): Promise<{ lines: ResolvedReturnLine[]; totalAmount: string; anyOverride: boolean }> {
  const canOverride = actor.permissions.includes('sales.price_override');
  const resolved: ResolvedReturnLine[] = [];
  let anyOverride = false;

  if (originalSale) {
    const saleItemsMap = await loadOriginalSaleItemsWithReturnsInTx(
      tx,
      originalSale.id,
      excludeReturnId,
    );
    const requestedBySaleItem = new Map<string, bigint>();

    for (const item of rawItems) {
      if (!item.originalSaleItemId) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Для возврата по исходной продаже каждая позиция должна ссылаться на строку продажи.',
        );
      }
      assertUuid(item.originalSaleItemId, 'originalSaleItemId');
      assertUuid(item.productId, 'productId');

      const saleItem = saleItemsMap.get(item.originalSaleItemId);
      if (!saleItem) {
        throw new AppError(
          400,
          'SALE_ITEM_NOT_FOUND',
          'Указанная позиция не принадлежит исходной продаже.',
          { originalSaleItemId: item.originalSaleItemId },
        );
      }
      if (!saleItem.product_id || saleItem.product_id !== item.productId) {
        throw new AppError(
          400,
          'PRODUCT_MISMATCH',
          'Товар позиции возврата не совпадает с товаром в исходной продаже.',
          { originalSaleItemId: item.originalSaleItemId, productId: item.productId },
        );
      }

      const reqMilli = parseScaledDecimal(item.qty, 3, 'qty');
      if (reqMilli <= 0n) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Количество возврата должно быть больше 0.');
      }

      const prevRequested = requestedBySaleItem.get(saleItem.id) ?? 0n;
      const cumulativeReq = prevRequested + reqMilli;
      requestedBySaleItem.set(saleItem.id, cumulativeReq);

      const soldMilli = parseScaledDecimal(saleItem.qty, 3, 'sold_qty');
      const postedMilli = parseScaledDecimal(saleItem.posted_returned_qty, 3, 'posted_returned_qty');
      const pendingMilli = parseScaledDecimal(saleItem.pending_returned_qty, 3, 'pending_returned_qty');
      const availableMilli = soldMilli - postedMilli - pendingMilli;

      if (cumulativeReq > availableMilli) {
        throw new AppError(
          409,
          'RETURN_QTY_EXCEEDED',
          `Нельзя вернуть больше доступного количества по позиции «${saleItem.product_name}». Доступно: ${formatScaledDecimal(availableMilli > 0n ? availableMilli : 0n, 3)}.`,
          {
            originalSaleItemId: saleItem.id,
            productId: item.productId,
            soldQty: saleItem.qty,
            postedReturnedQty: saleItem.posted_returned_qty,
            pendingReturnedQty: saleItem.pending_returned_qty,
            availableQty: formatScaledDecimal(availableMilli > 0n ? availableMilli : 0n, 3),
            requestedQty: formatScaledDecimal(cumulativeReq, 3),
          },
        );
      }

      const effectiveUnitPrice = computeEffectiveSaleItemUnitPrice(
        saleItem.qty,
        saleItem.line_total,
      );
      const soldCents = parseScaledDecimal(saleItem.line_total, 2, 'line_total');
      const postedRefundCents = parseScaledDecimal(
        saleItem.posted_refunded_amount,
        2,
        'posted_refunded_amount',
      );
      const remainingRefundCents = soldCents > postedRefundCents ? soldCents - postedRefundCents : 0n;
      const isExactRemaining = cumulativeReq === availableMilli && prevRequested === 0n;

      const pricing = computeReturnLinePricing({
        qty: item.qty,
        defaultUnitPrice: effectiveUnitPrice,
        manualUnitPrice: item.unitPrice ?? null,
        exactRemainingAmount: formatScaledDecimal(remainingRefundCents, 2),
        isReturningExactRemaining: isExactRemaining && pendingMilli === 0n,
      });

      if (pricing.requiresPriceOverride) {
        anyOverride = true;
        if (!canOverride) {
          throw new AppError(
            403,
            'PRICE_OVERRIDE_FORBIDDEN',
            'Изменение цены возврата относительно исходной продажи требует права sales.price_override (E.1).',
            { requiredPermission: 'sales.price_override', originalSaleItemId: saleItem.id },
          );
        }
      }

      const rawUnitCost = saleItem.unit_cost;
      const hasValidCost =
        rawUnitCost !== null && parseScaledDecimal(rawUnitCost, 2, 'unit_cost') >= 0n;
      const costSource: ResolvedReturnLine['costSource'] = hasValidCost
        ? originalSale.source === 'cloudshop'
          ? 'cloudshop_movement'
          : 'erp_calculated'
        : 'unknown';

      resolved.push({
        originalSaleItemId: saleItem.id,
        productId: item.productId,
        productNameSnapshot: saleItem.product_name,
        skuSnapshot: saleItem.sku,
        qty: pricing.qty,
        unitPrice: pricing.unitPrice,
        lineTotal: pricing.lineTotal,
        unitCost: hasValidCost ? rawUnitCost : null,
        costSource,
        itemCondition: item.itemCondition ?? 'sellable',
        restockDecision: item.restockDecision ?? 'restock',
        note: item.note?.trim() || null,
        requiresPriceOverride: pricing.requiresPriceOverride,
      });
    }
  } else {
    // Unlinked return (without original sale) — validate products exist and are stockable
    const productIds = Array.from(new Set(rawItems.map((i) => i.productId)));
    for (const pid of productIds) {
      assertUuid(pid, 'productId');
    }

    const prodRes = await tx.execute(sql`
      SELECT id, name, sku, product_kind, retail_price::numeric(14,2)::text AS retail_price, is_active, is_deleted_externally
      FROM products
      WHERE id IN (${sql.join(
        productIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
    `);
    const prodMap = new Map(
      normalizeRows<{
        id: string;
        name: string;
        sku: string | null;
        product_kind: string;
        retail_price: string | null;
        is_active: boolean;
        is_deleted_externally: boolean;
      }>(prodRes).map((p) => [p.id, p]),
    );

    for (const item of rawItems) {
      const prod = prodMap.get(item.productId);
      if (!prod) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', `Товар не найден: ${item.productId}`);
      }
      if (prod.product_kind === 'parent_template') {
        throw new AppError(
          400,
          'INVALID_PRODUCT_KIND',
          `Нельзя оформить возврат для родительского шаблона «${prod.name}». Выберите конкретную модификацию.`,
        );
      }

      const pricing = computeReturnLinePricing({
        qty: item.qty,
        defaultUnitPrice: prod.retail_price,
        manualUnitPrice: item.unitPrice ?? null,
      });

      if (pricing.requiresPriceOverride) {
        anyOverride = true;
        if (!canOverride) {
          throw new AppError(
            403,
            'PRICE_OVERRIDE_FORBIDDEN',
            'Изменение цены возврата относительно розничной цены требует права sales.price_override (E.1).',
            { requiredPermission: 'sales.price_override', productId: prod.id },
          );
        }
      }

      resolved.push({
        originalSaleItemId: null,
        productId: prod.id,
        productNameSnapshot: prod.name,
        skuSnapshot: prod.sku,
        qty: pricing.qty,
        unitPrice: pricing.unitPrice,
        lineTotal: pricing.lineTotal,
        // Honest BR-033: never fabricate cost on an unlinked return
        unitCost: null,
        costSource: 'unknown',
        itemCondition: item.itemCondition ?? 'sellable',
        restockDecision: item.restockDecision ?? 'restock',
        note: item.note?.trim() || null,
        requiresPriceOverride: pricing.requiresPriceOverride,
      });
    }
  }

  const totalAmount = computeReturnTotal(resolved);
  return { lines: resolved, totalAmount, anyOverride };
}

async function assertWarehouseActive(tx: DbExecutor, warehouseId: string): Promise<void> {
  assertUuid(warehouseId, 'warehouseId');
  const res = await tx.execute(sql`
    SELECT id, is_active FROM warehouses WHERE id = ${warehouseId}::uuid LIMIT 1
  `);
  const row = normalizeRows<{ id: string; is_active: boolean }>(res)[0];
  if (!row) {
    throw new AppError(404, 'WAREHOUSE_NOT_FOUND', 'Склад не найден.');
  }
  if (!row.is_active) {
    throw new AppError(400, 'WAREHOUSE_INACTIVE', 'Выбранный склад неактивен.');
  }
}

async function assertCustomerUsableIfProvided(
  tx: DbExecutor,
  customerId: string | null | undefined,
): Promise<string | null> {
  if (!customerId) return null;
  assertUuid(customerId, 'customerId');
  const res = await tx.execute(sql`
    SELECT id FROM customers WHERE id = ${customerId}::uuid LIMIT 1
  `);
  const row = normalizeRows<{ id: string }>(res)[0];
  if (!row) {
    throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Покупатель не найден.');
  }
  return row.id;
}

/* -------------------------------------------------------------------------- */
/* Read Operations                                                            */
/* -------------------------------------------------------------------------- */

export async function getReturnsSummaryService(
  actor: ReturnsActorContext,
): Promise<ReturnsSummaryResponse> {
  assertPermission(actor, 'sales.read');
  return withTransaction((tx) =>
    getReturnsSummaryRepo(tx, canViewCostPrices(actor.permissions), getCapabilities(actor)),
  );
}

export async function listReturnsService(
  actor: ReturnsActorContext,
  query: ReturnsListQueryInput,
): Promise<ReturnsListResponse> {
  assertPermission(actor, 'sales.read');
  return withTransaction((tx) =>
    listReturnsRepo(tx, query, canViewCostPrices(actor.permissions)),
  );
}

export async function getReturnDetailService(
  actor: ReturnsActorContext,
  returnId: string,
): Promise<ReturnDetailDto> {
  assertPermission(actor, 'sales.read');
  assertUuid(returnId, 'returnId');
  const detail = await withTransaction((tx) =>
    getReturnDetailRepo(tx, returnId, getVisibility(actor)),
  );
  if (!detail) {
    throw new AppError(404, 'RETURN_NOT_FOUND', 'Возврат не найден.');
  }
  return detail;
}

export async function listReturnsWarehousesService(actor: ReturnsActorContext) {
  assertPermission(actor, 'sales.read');
  return listWarehousesRepo();
}

export async function searchSalesForReturnService(
  actor: ReturnsActorContext,
  query: { q: string; limit: number },
): Promise<ReturnSaleSearchItemDto[]> {
  assertPermission(actor, 'sales.read');
  return withTransaction((tx) => searchPostedSalesForReturnRepo(tx, query.q, query.limit));
}

export async function getReturnableSaleDetailService(
  actor: ReturnsActorContext,
  saleId: string,
  excludeReturnId?: string | null,
): Promise<ReturnableSaleDetailDto> {
  assertPermission(actor, 'sales.read');
  assertUuid(saleId, 'saleId');
  if (excludeReturnId) assertUuid(excludeReturnId, 'excludeReturnId');
  const detail = await withTransaction((tx) =>
    getReturnableSaleDetailRepo(tx, saleId, canViewCostPrices(actor.permissions), excludeReturnId),
  );
  if (!detail) {
    throw new AppError(404, 'SALE_NOT_FOUND', 'Продажа не найдена.');
  }
  return detail;
}

/* -------------------------------------------------------------------------- */
/* Write & Lifecycle Operations                                               */
/* -------------------------------------------------------------------------- */

export async function createReturnDraftService(
  actor: ReturnsActorContext,
  input: CreateReturnInput,
): Promise<{ returnDoc: ReturnDetailDto; idempotentReplay: boolean }> {
  assertPermission(actor, 'sales.write');

  const idempotencyKey = input.idempotencyKey?.trim() || null;

  if (idempotencyKey) {
    const existingId = await withTransaction(async (tx) => {
      const res = await tx.execute(sql`
        SELECT id FROM returns WHERE idempotency_key = ${idempotencyKey} LIMIT 1
      `);
      return normalizeRows<{ id: string }>(res)[0]?.id ?? null;
    });
    if (existingId) {
      const doc = await getReturnDetailService(actor, existingId);
      return { returnDoc: doc, idempotentReplay: true };
    }
  }

  // E.2 enforcement: return without original sale strictly requires permission & reason
  if (!input.originalSaleId) {
    assertCanReturnWithoutSale(actor);
    assertReturnWithoutSaleReason(input.reasonNote);
  }

  try {
    const createdId = await withTransaction(async (tx) => {
      const originalSale = input.originalSaleId
        ? await lockAndVerifyOriginalSale(tx, input.originalSaleId)
        : null;

      let warehouseId = input.warehouseId ?? originalSale?.warehouse_id ?? '';
      if (!warehouseId) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Укажите склад приёма возврата.');
      }
      if (originalSale && input.warehouseId && input.warehouseId !== originalSale.warehouse_id) {
        throw new AppError(
          400,
          'WAREHOUSE_MISMATCH',
          'Склад возврата должен совпадать со складом исходной продажи.',
        );
      }
      await assertWarehouseActive(tx, warehouseId);

      const customerId = await assertCustomerUsableIfProvided(
        tx,
        input.customerId !== undefined ? input.customerId : (originalSale?.customer_id ?? null),
      );

      const { lines, totalAmount, anyOverride } = await resolveAndValidateReturnLinesInTx(
        tx,
        actor,
        originalSale,
        input.items,
        null,
      );

      const seq = await allocateNextDocumentNumber(tx, 'return');
      const isPreCutoverTest = await resolveIsPreCutoverTestInTx(tx);
      const returnedAt = input.returnedAt ? new Date(input.returnedAt) : new Date();
      const reasonNote = input.reasonNote?.trim() || null;

      const insertRes = await tx.execute(sql`
        INSERT INTO returns (
          return_number,
          return_type,
          warehouse_id,
          original_sale_id,
          customer_id,
          status,
          returned_at,
          total_amount,
          total_cost,
          cost_completeness,
          refund_method_summary,
          reason_code,
          reason_note,
          source,
          created_by_user_id,
          is_pre_cutover_test,
          idempotency_key,
          version
        )
        VALUES (
          ${seq.documentNumber},
          'customer_return',
          ${warehouseId}::uuid,
          ${originalSale ? sql`${originalSale.id}::uuid` : sql`NULL`},
          ${customerId ? sql`${customerId}::uuid` : sql`NULL`},
          'draft',
          ${returnedAt.toISOString()}::timestamptz,
          ${totalAmount}::numeric(14,2),
          NULL,
          'missing',
          ${input.refundMethodSummary ?? null},
          ${input.reasonCode ?? null},
          ${reasonNote},
          'erp',
          ${actor.userId}::uuid,
          ${isPreCutoverTest},
          ${idempotencyKey},
          1
        )
        RETURNING id
      `);
      const returnId = normalizeRows<{ id: string }>(insertRes)[0]?.id;
      if (!returnId) {
        throw new AppError(500, 'RETURN_INSERT_FAILED', 'Не удалось создать документ возврата.');
      }

      for (const line of lines) {
        await tx.execute(sql`
          INSERT INTO return_items (
            return_id,
            original_sale_item_id,
            product_id,
            product_name_snapshot,
            sku_snapshot,
            qty,
            unit_price,
            line_total,
            unit_cost,
            cost_source,
            item_condition,
            restock_decision,
            note
          )
          VALUES (
            ${returnId}::uuid,
            ${line.originalSaleItemId ? sql`${line.originalSaleItemId}::uuid` : sql`NULL`},
            ${line.productId}::uuid,
            ${line.productNameSnapshot},
            ${line.skuSnapshot},
            ${line.qty}::numeric(14,3),
            ${line.unitPrice}::numeric(14,2),
            ${line.lineTotal}::numeric(14,2),
            ${line.unitCost !== null ? sql`${line.unitCost}::numeric(14,2)` : sql`NULL`},
            ${line.costSource},
            ${line.itemCondition},
            ${line.restockDecision},
            ${line.note}
          )
        `);
      }

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource ?? 'web_ui',
          action: 'return.created',
          entityType: 'return',
          entityId: returnId,
          newValues: {
            returnNumber: seq.documentNumber,
            status: 'draft',
            originalSaleId: originalSale?.id ?? null,
            withoutSale: !originalSale,
            warehouseId,
            itemsCount: lines.length,
            totalAmount,
            priceOverrideUsed: anyOverride,
            isPreCutoverTest,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return returnId;
    });

    const doc = await getReturnDetailService(actor, createdId);
    return { returnDoc: doc, idempotentReplay: false };
  } catch (err) {
    const pg = extractPgErrorDetails(err);
    if (idempotencyKey && pg.code === '23505' && pg.constraint === 'uq_returns_idempotency_key') {
      const existingId = await withTransaction(async (tx) => {
        const res = await tx.execute(sql`
          SELECT id FROM returns WHERE idempotency_key = ${idempotencyKey} LIMIT 1
        `);
        return normalizeRows<{ id: string }>(res)[0]?.id ?? null;
      });
      if (existingId) {
        const doc = await getReturnDetailService(actor, existingId);
        return { returnDoc: doc, idempotentReplay: true };
      }
    }
    throw err;
  }
}

export async function updateReturnDraftService(
  actor: ReturnsActorContext,
  returnId: string,
  input: UpdateReturnInput,
): Promise<ReturnDetailDto> {
  assertPermission(actor, 'sales.write');
  assertUuid(returnId, 'returnId');

  await withTransaction(async (tx) => {
    const headerRes = await tx.execute(sql`
      SELECT
        id, return_number, return_type, source, status, warehouse_id,
        original_sale_id, customer_id, returned_at, refund_method_summary,
        reason_code, reason_note, version
      FROM returns
      WHERE id = ${returnId}::uuid
      FOR UPDATE
    `);
    const header = normalizeRows<{
      id: string;
      return_number: string;
      return_type: string;
      source: string;
      status: string;
      warehouse_id: string;
      original_sale_id: string | null;
      customer_id: string | null;
      returned_at: Date | string;
      refund_method_summary: string | null;
      reason_code: string | null;
      reason_note: string | null;
      version: number;
    }>(headerRes)[0];

    if (!header) {
      throw new AppError(404, 'RETURN_NOT_FOUND', 'Возврат не найден.');
    }
    if (header.source !== 'erp') {
      throw new AppError(
        409,
        'HISTORICAL_DOCUMENT_IMMUTABLE',
        'Исторический возврат CloudShop доступен только для чтения.',
      );
    }
    if (header.status !== 'draft' && header.status !== 'pending_review') {
      throw new AppError(
        409,
        'DOCUMENT_NOT_EDITABLE',
        `Редактирование возврата в статусе «${header.status}» запрещено.`,
      );
    }

    assertExpectedDocumentVersion(header.version, input.expectedVersion, 'return', header.id);

    const nextReasonNote =
      input.reasonNote !== undefined ? (input.reasonNote?.trim() || null) : header.reason_note;

    if (!header.original_sale_id) {
      assertCanReturnWithoutSale(actor);
      assertReturnWithoutSaleReason(nextReasonNote);
    }

    const originalSale = header.original_sale_id
      ? await lockAndVerifyOriginalSale(tx, header.original_sale_id)
      : null;

    const nextWarehouseId = input.warehouseId ?? header.warehouse_id;
    if (originalSale && nextWarehouseId !== originalSale.warehouse_id) {
      throw new AppError(
        400,
        'WAREHOUSE_MISMATCH',
        'Склад возврата должен совпадать со складом исходной продажи.',
      );
    }
    await assertWarehouseActive(tx, nextWarehouseId);

    const nextCustomerId = await assertCustomerUsableIfProvided(
      tx,
      input.customerId !== undefined ? input.customerId : header.customer_id,
    );

    const nextReturnedAt = input.returnedAt ? new Date(input.returnedAt) : new Date(header.returned_at);
    const nextRefundMethod =
      input.refundMethodSummary !== undefined
        ? input.refundMethodSummary
        : header.refund_method_summary;
    const nextReasonCode =
      input.reasonCode !== undefined ? input.reasonCode : header.reason_code;

    let nextTotalAmountSql = sql`total_amount`;
    let anyOverride = false;

    if (input.items) {
      const { lines, totalAmount, anyOverride: ov } = await resolveAndValidateReturnLinesInTx(
        tx,
        actor,
        originalSale,
        input.items,
        header.id,
      );
      anyOverride = ov;
      nextTotalAmountSql = sql`${totalAmount}::numeric(14,2)`;

      await tx.execute(sql`DELETE FROM return_items WHERE return_id = ${header.id}::uuid`);
      for (const line of lines) {
        await tx.execute(sql`
          INSERT INTO return_items (
            return_id,
            original_sale_item_id,
            product_id,
            product_name_snapshot,
            sku_snapshot,
            qty,
            unit_price,
            line_total,
            unit_cost,
            cost_source,
            item_condition,
            restock_decision,
            note
          )
          VALUES (
            ${header.id}::uuid,
            ${line.originalSaleItemId ? sql`${line.originalSaleItemId}::uuid` : sql`NULL`},
            ${line.productId}::uuid,
            ${line.productNameSnapshot},
            ${line.skuSnapshot},
            ${line.qty}::numeric(14,3),
            ${line.unitPrice}::numeric(14,2),
            ${line.lineTotal}::numeric(14,2),
            ${line.unitCost !== null ? sql`${line.unitCost}::numeric(14,2)` : sql`NULL`},
            ${line.costSource},
            ${line.itemCondition},
            ${line.restockDecision},
            ${line.note}
          )
        `);
      }
    }

    await tx.execute(sql`
      UPDATE returns
      SET
        warehouse_id = ${nextWarehouseId}::uuid,
        customer_id = ${nextCustomerId ? sql`${nextCustomerId}::uuid` : sql`NULL`},
        returned_at = ${nextReturnedAt.toISOString()}::timestamptz,
        total_amount = ${nextTotalAmountSql},
        refund_method_summary = ${nextRefundMethod},
        reason_code = ${nextReasonCode},
        reason_note = ${nextReasonNote},
        version = version + 1,
        updated_at = now()
      WHERE id = ${header.id}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'web_ui',
        action: 'return.updated',
        entityType: 'return',
        entityId: header.id,
        oldValues: { version: header.version },
        newValues: {
          version: header.version + 1,
          warehouseId: nextWarehouseId,
          itemsUpdated: Boolean(input.items),
          priceOverrideUsed: anyOverride,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getReturnDetailService(actor, returnId);
}

export async function copyReturnService(
  actor: ReturnsActorContext,
  sourceReturnId: string,
): Promise<ReturnDetailDto> {
  assertPermission(actor, 'sales.write');
  assertUuid(sourceReturnId, 'sourceReturnId');

  const copiedId = await withTransaction(async (tx) => {
    const headerRes = await tx.execute(sql`
      SELECT
        id, return_type, warehouse_id, original_sale_id, customer_id,
        refund_method_summary, reason_code, reason_note
      FROM returns
      WHERE id = ${sourceReturnId}::uuid
      LIMIT 1
    `);
    const src = normalizeRows<{
      id: string;
      return_type: string;
      warehouse_id: string;
      original_sale_id: string | null;
      customer_id: string | null;
      refund_method_summary: string | null;
      reason_code: string | null;
      reason_note: string | null;
    }>(headerRes)[0];
    if (!src) {
      throw new AppError(404, 'RETURN_NOT_FOUND', 'Исходный возврат для копирования не найден.');
    }

    if (!src.original_sale_id) {
      assertCanReturnWithoutSale(actor);
    }

    const itemsRes = await tx.execute(sql`
      SELECT
        original_sale_item_id,
        product_id,
        qty::numeric(14,3)::text AS qty,
        unit_price::numeric(14,2)::text AS unit_price,
        item_condition,
        restock_decision,
        note
      FROM return_items
      WHERE return_id = ${sourceReturnId}::uuid
      ORDER BY id ASC
    `);
    const srcItems = normalizeRows<{
      original_sale_item_id: string | null;
      product_id: string;
      qty: string;
      unit_price: string;
      item_condition: ReturnItemCondition;
      restock_decision: ReturnRestockDecision;
      note: string | null;
    }>(itemsRes);

    if (srcItems.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'В исходном возврате нет позиций для копирования.');
    }

    const originalSale = src.original_sale_id
      ? await lockAndVerifyOriginalSale(tx, src.original_sale_id)
      : null;

    const canOverride = actor.permissions.includes('sales.price_override');
    const draftInputs: ReturnLineInput[] = srcItems.map((i) => ({
      originalSaleItemId: originalSale ? i.original_sale_item_id : null,
      productId: i.product_id,
      qty: i.qty,
      unitPrice: canOverride ? i.unit_price : null,
      itemCondition: i.item_condition,
      restockDecision: i.restock_decision,
      note: i.note,
    }));

    const { lines, totalAmount } = await resolveAndValidateReturnLinesInTx(
      tx,
      actor,
      originalSale,
      draftInputs,
      null,
    );

    const seq = await allocateNextDocumentNumber(tx, 'return');
    const isPreCutoverTest = await resolveIsPreCutoverTestInTx(tx);
    const reasonNote =
      src.reason_note?.trim() || (originalSale ? null : 'Копия возврата без исходной продажи');

    const insertRes = await tx.execute(sql`
      INSERT INTO returns (
        return_number,
        return_type,
        warehouse_id,
        original_sale_id,
        customer_id,
        status,
        returned_at,
        total_amount,
        total_cost,
        cost_completeness,
        refund_method_summary,
        reason_code,
        reason_note,
        source,
        created_by_user_id,
        copied_from_id,
        is_pre_cutover_test,
        version
      )
      VALUES (
        ${seq.documentNumber},
        'customer_return',
        ${src.warehouse_id}::uuid,
        ${originalSale ? sql`${originalSale.id}::uuid` : sql`NULL`},
        ${src.customer_id ? sql`${src.customer_id}::uuid` : sql`NULL`},
        'draft',
        now(),
        ${totalAmount}::numeric(14,2),
        NULL,
        'missing',
        ${src.refund_method_summary},
        ${src.reason_code},
        ${reasonNote},
        'erp',
        ${actor.userId}::uuid,
        ${src.id}::uuid,
        ${isPreCutoverTest},
        1
      )
      RETURNING id
    `);
    const newId = normalizeRows<{ id: string }>(insertRes)[0]!.id;

    for (const line of lines) {
      await tx.execute(sql`
        INSERT INTO return_items (
          return_id, original_sale_item_id, product_id, product_name_snapshot, sku_snapshot,
          qty, unit_price, line_total, unit_cost, cost_source, item_condition, restock_decision, note
        )
        VALUES (
          ${newId}::uuid,
          ${line.originalSaleItemId ? sql`${line.originalSaleItemId}::uuid` : sql`NULL`},
          ${line.productId}::uuid,
          ${line.productNameSnapshot},
          ${line.skuSnapshot},
          ${line.qty}::numeric(14,3),
          ${line.unitPrice}::numeric(14,2),
          ${line.lineTotal}::numeric(14,2),
          ${line.unitCost !== null ? sql`${line.unitCost}::numeric(14,2)` : sql`NULL`},
          ${line.costSource},
          ${line.itemCondition},
          ${line.restockDecision},
          ${line.note}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'web_ui',
        action: 'return.copied',
        entityType: 'return',
        entityId: newId,
        newValues: { returnNumber: seq.documentNumber, copiedFromId: src.id, totalAmount },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return newId;
  });

  return getReturnDetailService(actor, copiedId);
}

export async function submitReturnForReviewService(
  actor: ReturnsActorContext,
  returnId: string,
  input: ReturnLifecycleActionInput,
): Promise<ReturnDetailDto> {
  assertPermission(actor, 'sales.write');
  await withTransaction((tx) =>
    submitErpDocumentForReviewInTx(tx, {
      docType: 'return',
      documentId: returnId,
      expectedVersion: input.expectedVersion,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'web_ui',
      requestId: actor.requestId ?? null,
    }),
  );
  return getReturnDetailService(actor, returnId);
}

export async function returnReturnToDraftService(
  actor: ReturnsActorContext,
  returnId: string,
  input: ReturnLifecycleActionInput,
): Promise<ReturnDetailDto> {
  assertPermission(actor, 'sales.write');
  await withTransaction((tx) =>
    returnErpDocumentToDraftInTx(tx, {
      docType: 'return',
      documentId: returnId,
      expectedVersion: input.expectedVersion,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'web_ui',
      requestId: actor.requestId ?? null,
    }),
  );
  return getReturnDetailService(actor, returnId);
}

export async function postReturnService(
  actor: ReturnsActorContext,
  returnId: string,
  input: PostReturnInput,
): Promise<PostReturnResponse> {
  assertPermission(actor, 'sales.post');
  assertUuid(returnId, 'returnId');

  const result = await withTransaction(async (tx) => {
    const headerRes = await tx.execute(sql`
      SELECT
        id,
        return_number,
        return_type,
        source,
        status,
        warehouse_id,
        original_sale_id,
        returned_at,
        reason_note,
        idempotency_key,
        is_pre_cutover_test,
        version
      FROM returns
      WHERE id = ${returnId}::uuid
      FOR UPDATE
    `);
    const header = normalizeRows<{
      id: string;
      return_number: string;
      return_type: string;
      source: string;
      status: string;
      warehouse_id: string;
      original_sale_id: string | null;
      returned_at: Date | string;
      reason_note: string | null;
      idempotency_key: string | null;
      is_pre_cutover_test: boolean;
      version: number;
    }>(headerRes)[0];

    if (!header) {
      throw new AppError(404, 'RETURN_NOT_FOUND', 'Возврат не найден.');
    }
    if (header.source !== 'erp') {
      throw new AppError(
        409,
        'HISTORICAL_DOCUMENT_IMMUTABLE',
        'Исторический возврат CloudShop нельзя провести повторно.',
      );
    }

    // Idempotent replay when posting an already-posted return with the matching key
    if (
      header.status === 'posted' &&
      input.idempotencyKey &&
      header.idempotency_key === input.idempotencyKey
    ) {
      return { idempotentReplay: true, restockedLinesCount: 0, settledQueueCount: 0 };
    }

    assertValidDocumentTransition(header.status as 'draft' | 'pending_review' | 'posted' | 'cancelled', 'posted');
    assertExpectedDocumentVersion(header.version, input.expectedVersion, 'return', header.id);

    // Re-check E.2 permission and mandatory reason before posting
    if (!header.original_sale_id) {
      assertCanReturnWithoutSale(actor);
      assertReturnWithoutSaleReason(header.reason_note);
    }

    // Load return lines
    const itemsRes = await tx.execute(sql`
      SELECT
        id,
        original_sale_item_id,
        product_id,
        qty::numeric(14,3)::text AS qty,
        unit_price::numeric(14,2)::text AS unit_price,
        line_total::numeric(14,2)::text AS line_total,
        unit_cost::numeric(14,2)::text AS unit_cost,
        cost_source,
        restock_decision
      FROM return_items
      WHERE return_id = ${header.id}::uuid
      ORDER BY product_id ASC, id ASC
    `);
    const items = normalizeRows<{
      id: string;
      original_sale_item_id: string | null;
      product_id: string;
      qty: string;
      unit_price: string;
      line_total: string;
      unit_cost: string | null;
      cost_source: string;
      restock_decision: ReturnRestockDecision;
    }>(itemsRes);

    if (items.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Невозможно провести возврат без позиций.');
    }

    // Serialize concurrent returns against the same original sale row and re-verify available qty
    let originalSale: LockedSaleHeader | null = null;
    let saleItemsMap = new Map<string, LockedSaleItemRow>();
    if (header.original_sale_id) {
      originalSale = await lockAndVerifyOriginalSale(tx, header.original_sale_id);
      saleItemsMap = await loadOriginalSaleItemsWithReturnsInTx(tx, originalSale.id, header.id);

      const requestedBySaleItem = new Map<string, bigint>();
      for (const item of items) {
        if (!item.original_sale_item_id) continue;
        const saleItem = saleItemsMap.get(item.original_sale_item_id);
        if (!saleItem) {
          throw new AppError(
            409,
            'SALE_ITEM_NOT_FOUND',
            'Исходная строка продажи не найдена при проведении возврата.',
          );
        }
        const reqMilli = parseScaledDecimal(item.qty, 3, 'qty');
        const nextReq = (requestedBySaleItem.get(saleItem.id) ?? 0n) + reqMilli;
        requestedBySaleItem.set(saleItem.id, nextReq);

        const soldMilli = parseScaledDecimal(saleItem.qty, 3, 'sold_qty');
        const postedMilli = parseScaledDecimal(saleItem.posted_returned_qty, 3, 'posted_returned_qty');
        const availableForPost = soldMilli - postedMilli;
        if (nextReq > availableForPost) {
          throw new AppError(
            409,
            'RETURN_QTY_EXCEEDED',
            `Превышено доступное количество для возврата по позиции «${saleItem.product_name}». Осталось к возврату: ${formatScaledDecimal(availableForPost > 0n ? availableForPost : 0n, 3)}.`,
            {
              originalSaleItemId: saleItem.id,
              soldQty: saleItem.qty,
              postedReturnedQty: saleItem.posted_returned_qty,
              availableQty: formatScaledDecimal(availableForPost > 0n ? availableForPost : 0n, 3),
              requestedQty: formatScaledDecimal(nextReq, 3),
            },
          );
        }
      }
    }

    // Lock inventory_balances for all restock products in deterministic sorted order
    const restockProductIds = Array.from(
      new Set(items.filter((i) => i.restock_decision === 'restock').map((i) => i.product_id)),
    ).sort();

    for (const productId of restockProductIds) {
      await tx.execute(sql`
        INSERT INTO inventory_balances (warehouse_id, product_id, physical_qty, ledger_qty, external_sync_status)
        VALUES (${header.warehouse_id}::uuid, ${productId}::uuid, 0, 0, 'unknown')
        ON CONFLICT (warehouse_id, product_id) DO NOTHING
      `);
      await tx.execute(sql`
        SELECT id FROM inventory_balances
        WHERE warehouse_id = ${header.warehouse_id}::uuid
          AND product_id = ${productId}::uuid
        FOR UPDATE
      `);
    }

    const postedAt = new Date();
    const returnedAtDate = new Date(header.returned_at);

    let totalRestockMilli = 0n;
    let totalKnownCostMilli = 0n;
    let totalKnownCostCents = 0n;
    let restockedLinesCount = 0;
    let settledQueueCount = 0;

    for (const item of items) {
      // Determine honest unitCost from original sale item (never mutating historical sale_items.unit_cost)
      let effectiveUnitCost: string | null = item.unit_cost;
      let effectiveCostSource: CostSourceType = 'unknown';

      if (originalSale && item.original_sale_item_id) {
        const saleItem = saleItemsMap.get(item.original_sale_item_id);
        if (saleItem && saleItem.unit_cost !== null) {
          const parsedCost = parseScaledDecimal(saleItem.unit_cost, 2, 'unit_cost');
          if (parsedCost >= 0n) {
            effectiveUnitCost = saleItem.unit_cost;
            effectiveCostSource =
              originalSale.source === 'cloudshop' ? 'cloudshop_movement' : 'erp_calculated';
          }
        } else {
          effectiveUnitCost = null;
          effectiveCostSource = 'unknown';
        }
      } else {
        effectiveUnitCost = null;
        effectiveCostSource = 'unknown';
      }

      const itemCostSourceDb: 'cloudshop_movement' | 'erp_calculated' | 'estimated' | 'unknown' =
        effectiveCostSource === 'cloudshop_movement' || effectiveCostSource === 'erp_calculated'
          ? effectiveCostSource
          : 'unknown';

      await tx.execute(sql`
        UPDATE return_items
        SET
          unit_cost = ${effectiveUnitCost !== null ? sql`${effectiveUnitCost}::numeric(14,2)` : sql`NULL`},
          cost_source = ${itemCostSourceDb}
        WHERE id = ${item.id}::uuid
      `);

      if (item.restock_decision === 'restock') {
        const qtyMilli = parseScaledDecimal(item.qty, 3, 'qty');
        totalRestockMilli += qtyMilli;
        if (effectiveUnitCost !== null) {
          const costCents = parseScaledDecimal(effectiveUnitCost, 2, 'unit_cost');
          totalKnownCostMilli += qtyMilli;
          totalKnownCostCents += multiplyQtyByUnitCostCents(qtyMilli, costCents);
        }

        const movRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            warehouse_id,
            product_id,
            movement_type,
            qty_delta,
            unit_cost,
            cost_source,
            unit_price,
            occurred_at,
            document_type,
            document_id,
            document_item_id,
            source,
            is_reversal,
            reversal_of_movement_id,
            is_pre_cutover_test,
            created_by_user_id
          )
          VALUES (
            ${header.warehouse_id}::uuid,
            ${item.product_id}::uuid,
            'customer_return',
            ${item.qty}::numeric(14,3),
            ${effectiveUnitCost !== null ? sql`${effectiveUnitCost}::numeric(14,2)` : sql`NULL`},
            ${itemCostSourceDb},
            ${item.unit_price}::numeric(14,2),
            ${returnedAtDate.toISOString()}::timestamptz,
            'return',
            ${header.id}::uuid,
            ${item.id}::uuid,
            'erp',
            FALSE,
            NULL,
            ${header.is_pre_cutover_test},
            ${actor.userId}::uuid
          )
          RETURNING id
        `);
        const movementId = normalizeRows<{ id: string }>(movRes)[0]?.id;
        if (!movementId) {
          throw new AppError(500, 'MOVEMENT_INSERT_FAILED', 'Не удалось записать движение возврата.');
        }

        await tx.execute(sql`
          UPDATE inventory_balances
          SET
            physical_qty = physical_qty + ${item.qty}::numeric(14,3),
            ledger_qty = ledger_qty + ${item.qty}::numeric(14,3),
            updated_at = now()
          WHERE warehouse_id = ${header.warehouse_id}::uuid
            AND product_id = ${item.product_id}::uuid
        `);

        const layerResult = await createCostLayerAndSettleDeficitsInTx(tx, {
          warehouseId: header.warehouse_id,
          productId: item.product_id,
          sourceMovementId: movementId,
          documentType: 'return',
          documentId: header.id,
          layerKind: 'customer_return',
          receivedAt: returnedAtDate,
          qty: item.qty,
          unitCost: effectiveUnitCost,
          costSource: effectiveCostSource,
          isPreCutoverTest: header.is_pre_cutover_test,
          actorUserId: actor.userId,
          auditSource: actor.auditSource ?? 'web_ui',
          requestId: actor.requestId ?? null,
        });

        restockedLinesCount += 1;
        settledQueueCount += layerResult.settledDeficits.length;
      }
    }

    const costCompleteness =
      totalRestockMilli > 0n
        ? classifyCostCompleteness(totalRestockMilli, totalKnownCostMilli)
        : 'missing';
    const totalCostSql =
      costCompleteness === 'missing'
        ? sql`NULL`
        : sql`${formatScaledDecimal(totalKnownCostCents, 2)}::numeric(14,2)`;

    await tx.execute(sql`
      UPDATE returns
      SET
        total_cost = ${totalCostSql},
        cost_completeness = ${costCompleteness}
      WHERE id = ${header.id}::uuid
    `);

    await markErpDocumentPostedInTx(tx, {
      docType: 'return',
      documentId: header.id,
      expectedVersion: header.version,
      postedAt,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'web_ui',
      requestId: actor.requestId ?? null,
    });

    return { idempotentReplay: false, restockedLinesCount, settledQueueCount };
  });

  const returnDoc = await getReturnDetailService(actor, returnId);
  return {
    returnDoc,
    idempotentReplay: result.idempotentReplay,
    restockedLinesCount: result.restockedLinesCount,
    settledQueueCount: result.settledQueueCount,
  };
}

export async function cancelReturnService(
  actor: ReturnsActorContext,
  returnId: string,
  input: CancelReturnInput,
): Promise<ReturnDetailDto> {
  assertUuid(returnId, 'returnId');

  await withTransaction(async (tx) => {
    const cancelResult = await cancelErpDocumentInTx(tx, {
      docType: 'return',
      documentId: returnId,
      expectedVersion: input.expectedVersion,
      cancelReason: input.cancelReason,
      allowNoMovementsOnPosted: true,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'web_ui',
      requestId: actor.requestId ?? null,
    });

    // Policy 4A / Decision E.4: void customer_return FIFO cost layers safely.
    // Rolls back BR-022 queue settlements when untouched by subsequent outflows;
    // rejects with 409 COST_LAYER_ALREADY_CONSUMED (rolling back the entire TX) otherwise.
    for (const rev of cancelResult.reversals) {
      await voidInboundCostLayersByMovementInTx(tx, {
        sourceMovementId: rev.originalMovementId,
        reversalMovementId: rev.reversalMovementId,
        allowNegativeQueueSettlementRollback: true,
        actorUserId: actor.userId,
        auditSource: actor.auditSource ?? 'web_ui',
        requestId: actor.requestId ?? null,
      });
    }
  });

  return getReturnDetailService(actor, returnId);
}
