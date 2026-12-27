import { sql } from 'drizzle-orm';
import {
  type PermissionCode,
  type RoleCode,
} from '../../../shared/rbac.ts';
import type {
  CancelWarehouseDocumentInput,
  CreateAdjustmentInput,
  CreateInventoryCountInput,
  CreateReceiptInput,
  CreateTransferInput,
  CreateWarehouseInput,
  NegativeStockShortageItemDto,
  PopulateInventoryCountInput,
  PostWarehouseDocumentInput,
  ReviewDiscrepancyInput,
  UpdateAdjustmentInput,
  UpdateInventoryCountInput,
  UpdateReceiptInput,
  UpdateTransferInput,
  WarehouseDocType,
  WarehouseDocumentDetailDto,
  WarehouseDocumentListItemDto,
  WarehouseDocumentsQuery,
  WarehouseFifoOverviewDto,
  WarehouseProductSearchItemDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../shared/warehouse-stage3c.ts';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { allocateNextDocumentNumber } from '../repositories/document-sequences.repository.ts';
import {
  getWarehouseDocumentDetailRepo,
  getWarehouseFifoOverviewRepo,
  listSuppliersRepo,
  listWarehouseDocumentsRepo,
  listWarehousesRepo,
  searchStockableProductsRepo,
} from '../repositories/warehouse-operations.repository.ts';
import { AppError } from './auth.service.ts';
import {
  assertDocumentActionPermission,
  cancelErpDocumentInTx,
  markErpDocumentPostedInTx,
  resolveIsPreCutoverTestInTx,
  returnErpDocumentToDraftInTx,
  submitErpDocumentForReviewInTx,
} from './document-lifecycle.service.ts';
import {
  classifyCostCompleteness,
  computeWeightedUnitCostCents,
  consumeFifoCostLayersInTx,
  type CostSourceType,
  createCostLayerAndSettleDeficitsInTx,
  formatScaledDecimal,
  multiplyQtyByUnitCostCents,
  parseScaledDecimal,
  reverseOutflowCostAllocationsInTx,
  transferFifoCostLayersInTx,
  voidInboundCostLayersByMovementInTx,
} from './fifo-cost.service.ts';
import { canViewCostPrices } from './products.service.ts';
import { recalculatePurchaseOrderFulfillmentInTx } from './purchasing-orders.service.ts';
import type { ReversalAuditSource } from './stock-reversal.service.ts';

export interface WarehouseActorContext {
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

function assertPermission(actor: WarehouseActorContext, permission: PermissionCode): void {
  if (!actor.permissions.includes(permission)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      `Недостаточно прав для выполнения операции (${permission}).`,
      { requiredPermission: permission },
    );
  }
}

function normalizeSqlRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function extractPgErrorDetails(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let i = 0; i < 6 && current && typeof current === 'object'; i += 1) {
    const obj = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof obj.code === 'string') {
      return {
        code: obj.code,
        ...(typeof obj.constraint === 'string' ? { constraint: obj.constraint } : {}),
      };
    }
    current = obj.cause;
  }
  return {};
}

function mapFifoCompletenessToDb(
  status: 'full' | 'partial' | 'missing',
): 'complete' | 'partial' | 'missing' {
  return status === 'full' ? 'complete' : status;
}

/* -------------------------------------------------------------------------- */
/* Internal Transactional Guards & Helpers                                    */
/* -------------------------------------------------------------------------- */

interface ValidatedWarehouseRow {
  id: string;
  name: string;
  is_active: boolean;
}

async function assertActiveWarehouseInTx(
  tx: DbExecutor,
  warehouseId: string,
  label = 'Склад',
): Promise<ValidatedWarehouseRow> {
  assertUuid(warehouseId, 'warehouseId');
  const res = await tx.execute(sql`
    SELECT id, name, is_active
    FROM warehouses
    WHERE id = ${warehouseId}::uuid
    LIMIT 1
  `);
  const row = normalizeSqlRows<ValidatedWarehouseRow>(res)[0];
  if (!row) {
    throw new AppError(404, 'WAREHOUSE_NOT_FOUND', `${label} не найден.`, { warehouseId });
  }
  if (!row.is_active) {
    throw new AppError(409, 'WAREHOUSE_INACTIVE', `${label} отключён и недоступен для операций.`, {
      warehouseId,
    });
  }
  return row;
}

interface ValidatedProductRow {
  id: string;
  name: string;
  sku: string | null;
  product_kind: string;
  is_deleted_externally: boolean;
}

async function assertStockableProductsInTx(
  tx: DbExecutor,
  productIds: string[],
): Promise<Map<string, ValidatedProductRow>> {
  const uniqueIds = Array.from(new Set(productIds));
  if (uniqueIds.length === 0) return new Map();

  for (const id of uniqueIds) {
    assertUuid(id, 'productId');
  }

  const res = await tx.execute(sql`
    SELECT id, name, sku, product_kind, is_deleted_externally
    FROM products
    WHERE id IN (${sql.join(
      uniqueIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
  `);
  const rows = normalizeSqlRows<ValidatedProductRow>(res);
  const byId = new Map<string, ValidatedProductRow>();
  for (const r of rows) {
    byId.set(r.id, r);
  }

  for (const id of uniqueIds) {
    const prod = byId.get(id);
    if (!prod) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.', { productId: id });
    }
    if (prod.product_kind === 'parent_template') {
      throw new AppError(
        400,
        'PARENT_TEMPLATE_NOT_STOCKABLE',
        `Товар «${prod.name}» является шаблонным родителем (parent_template) и не может участвовать в складских движениях. Выберите конкретный вариант.`,
        { productId: prod.id, productName: prod.name },
      );
    }
  }

  return byId;
}

interface LockedBalanceRow {
  id: string;
  warehouse_id: string;
  product_id: string;
  physical_qty: string;
  ledger_qty: string;
  external_sync_status: string;
}

/**
 * Deterministically ensures and row-locks `(warehouseId, productId)` entries in
 * `inventory_balances` in sorted order to prevent deadlocks across concurrent postings.
 */
async function ensureAndLockBalancesInTx(
  tx: DbExecutor,
  pairs: Array<{ warehouseId: string; productId: string }>,
): Promise<Map<string, LockedBalanceRow>> {
  const dedup = new Map<string, { warehouseId: string; productId: string }>();
  for (const p of pairs) {
    dedup.set(`${p.warehouseId}::${p.productId}`, p);
  }
  const sorted = Array.from(dedup.values()).sort((a, b) => {
    const wc = a.warehouseId.localeCompare(b.warehouseId);
    return wc !== 0 ? wc : a.productId.localeCompare(b.productId);
  });

  const locked = new Map<string, LockedBalanceRow>();
  for (const pair of sorted) {
    await tx.execute(sql`
      INSERT INTO inventory_balances (
        warehouse_id,
        product_id,
        physical_qty,
        ledger_qty,
        reserved_qty,
        pending_external_outflow_qty,
        external_sync_status,
        updated_at
      )
      VALUES (
        ${pair.warehouseId}::uuid,
        ${pair.productId}::uuid,
        0,
        0,
        0,
        0,
        'ok',
        now()
      )
      ON CONFLICT (warehouse_id, product_id) DO NOTHING
    `);

    const rowRes = await tx.execute(sql`
      SELECT
        id,
        warehouse_id,
        product_id,
        physical_qty::text AS physical_qty,
        ledger_qty::text AS ledger_qty,
        external_sync_status
      FROM inventory_balances
      WHERE warehouse_id = ${pair.warehouseId}::uuid
        AND product_id = ${pair.productId}::uuid
      FOR UPDATE
    `);
    const row = normalizeSqlRows<LockedBalanceRow>(rowRes)[0];
    if (row) {
      locked.set(`${pair.warehouseId}::${pair.productId}`, row);
    }
  }

  return locked;
}

/**
 * Locks open FIFO layers for `(warehouseId, productId)` inside `tx` and computes
 * the exact weighted unit cost BEFORE inserting the immutable `stock_movements` row
 * (avoiding any UPDATE on `stock_movements` which is protected by trigger).
 */
async function previewFifoOutflowCostInTx(
  tx: DbExecutor,
  warehouseId: string,
  productId: string,
  requestedQtyMilli: bigint,
): Promise<{
  weightedUnitCost: string | null;
  totalKnownCost: string | null;
  costSource: CostSourceType;
  costCompleteness: 'full' | 'partial' | 'missing';
}> {
  const layersRes = await tx.execute(sql`
    SELECT
      remaining_qty::text AS remaining_qty,
      unit_cost::text AS unit_cost
    FROM inventory_cost_layers
    WHERE warehouse_id = ${warehouseId}::uuid
      AND product_id = ${productId}::uuid
      AND remaining_qty > 0
      AND is_voided = FALSE
    ORDER BY received_at ASC, created_at ASC, id ASC
    FOR UPDATE
  `);
  const layers = normalizeSqlRows<{ remaining_qty: string; unit_cost: string | null }>(layersRes);

  let needed = requestedQtyMilli;
  let knownMilli = 0n;
  let totalCents = 0n;

  for (const layer of layers) {
    if (needed <= 0n) break;
    const avail = parseScaledDecimal(layer.remaining_qty, 3, 'remaining_qty');
    if (avail <= 0n) continue;
    const take = needed < avail ? needed : avail;
    if (layer.unit_cost !== null) {
      const unitCents = parseScaledDecimal(layer.unit_cost, 2, 'unit_cost');
      totalCents += multiplyQtyByUnitCostCents(take, unitCents);
      knownMilli += take;
    }
    needed -= take;
  }

  const completeness = classifyCostCompleteness(requestedQtyMilli, knownMilli);
  if (knownMilli <= 0n) {
    return {
      weightedUnitCost: null,
      totalKnownCost: null,
      costSource: 'unknown',
      costCompleteness: completeness,
    };
  }

  return {
    weightedUnitCost: formatScaledDecimal(computeWeightedUnitCostCents(totalCents, knownMilli), 2),
    totalKnownCost: formatScaledDecimal(totalCents, 2),
    costSource: 'erp_calculated',
    costCompleteness: completeness,
  };
}

function checkNegativeStockShortages(params: {
  warehouseId: string;
  warehouseName: string;
  outflowsByProduct: Map<string, bigint>;
  lockedBalances: Map<string, LockedBalanceRow>;
  productsById: Map<string, ValidatedProductRow>;
}): NegativeStockShortageItemDto[] {
  const shortages: NegativeStockShortageItemDto[] = [];
  for (const [productId, outMilli] of params.outflowsByProduct.entries()) {
    if (outMilli <= 0n) continue;
    const bal = params.lockedBalances.get(`${params.warehouseId}::${productId}`);
    const prod = params.productsById.get(productId);
    const isUnknown = bal !== undefined && bal.external_sync_status !== 'ok';
    const currentMilli =
      bal && !isUnknown ? parseScaledDecimal(bal.physical_qty, 3, 'physical_qty') : 0n;
    const projectedMilli = currentMilli - outMilli;

    if (isUnknown || projectedMilli < 0n) {
      shortages.push({
        productId,
        productName: prod?.name ?? productId,
        sku: prod?.sku ?? null,
        warehouseId: params.warehouseId,
        warehouseName: params.warehouseName,
        currentQty: isUnknown ? null : formatScaledDecimal(currentMilli, 3),
        isStockUnknown: isUnknown,
        requestedOutflowQty: formatScaledDecimal(outMilli, 3),
        projectedQty: formatScaledDecimal(projectedMilli, 3),
      });
    }
  }
  return shortages;
}

async function recordNegativeStockConfirmationInTx(
  tx: DbExecutor,
  params: {
    docType: 'stock_adjustment' | 'stock_transfer' | 'inventory_count';
    documentId: string;
    actor: WarehouseActorContext;
    shortages: NegativeStockShortageItemDto[];
  },
): Promise<void> {
  if (params.docType === 'stock_adjustment') {
    await tx.execute(sql`
      UPDATE stock_adjustments
      SET
        negative_stock_confirmed = TRUE,
        negative_stock_confirmed_at = now(),
        negative_stock_confirmed_by_user_id = ${params.actor.userId}::uuid,
        updated_at = now()
      WHERE id = ${params.documentId}::uuid
    `);
  } else if (params.docType === 'stock_transfer') {
    await tx.execute(sql`
      UPDATE stock_transfers
      SET
        negative_stock_confirmed = TRUE,
        negative_stock_confirmed_at = now(),
        negative_stock_confirmed_by_user_id = ${params.actor.userId}::uuid,
        updated_at = now()
      WHERE id = ${params.documentId}::uuid
    `);
  } else {
    await tx.execute(sql`
      UPDATE inventory_counts
      SET
        negative_stock_confirmed = TRUE,
        negative_stock_confirmed_at = now(),
        negative_stock_confirmed_by_user_id = ${params.actor.userId}::uuid,
        updated_at = now()
      WHERE id = ${params.documentId}::uuid
    `);
  }

  await writeAuditLogStrict(
    {
      actorUserId: params.actor.userId,
      source: params.actor.auditSource ?? 'api',
      action: 'warehouse.negative_stock_confirmed',
      entityType: params.docType,
      entityId: params.documentId,
      newValues: {
        confirmedByUserId: params.actor.userId,
        shortagesCount: params.shortages.length,
        shortages: params.shortages,
      },
      result: 'success',
      requestId: params.actor.requestId ?? null,
    },
    tx,
  );
}

async function findExistingByIdempotencyKeyInTx(
  tx: DbExecutor,
  docType: WarehouseDocType,
  idempotencyKey: string,
): Promise<string | null> {
  let res: unknown;
  switch (docType) {
    case 'purchase_receipt':
      res = await tx.execute(
        sql`SELECT id FROM purchase_receipts WHERE idempotency_key = ${idempotencyKey} LIMIT 1`,
      );
      break;
    case 'stock_adjustment':
      res = await tx.execute(
        sql`SELECT id FROM stock_adjustments WHERE idempotency_key = ${idempotencyKey} LIMIT 1`,
      );
      break;
    case 'stock_transfer':
      res = await tx.execute(
        sql`SELECT id FROM stock_transfers WHERE idempotency_key = ${idempotencyKey} LIMIT 1`,
      );
      break;
    case 'inventory_count':
      res = await tx.execute(
        sql`SELECT id FROM inventory_counts WHERE idempotency_key = ${idempotencyKey} LIMIT 1`,
      );
      break;
  }
  return normalizeSqlRows<{ id: string }>(res)[0]?.id ?? null;
}

/* -------------------------------------------------------------------------- */
/* Read Operations                                                            */
/* -------------------------------------------------------------------------- */

export async function listWarehousesService(
  actor: WarehouseActorContext,
): Promise<WarehouseRecordDto[]> {
  assertPermission(actor, 'inventory.read');
  return listWarehousesRepo();
}

export async function createWarehouseService(
  actor: WarehouseActorContext,
  input: CreateWarehouseInput,
): Promise<WarehouseRecordDto> {
  assertPermission(actor, 'inventory.write');

  return withTransaction(async (tx) => {
    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    const address = input.address?.trim() || null;

    let inserted: {
      id: string;
      code: string;
      name: string;
      address: string | null;
      is_default: boolean;
      is_active: boolean;
      source: string;
      is_pre_cutover_test: boolean;
      created_at: Date | string;
    };

    try {
      const res = await tx.execute(sql`
        INSERT INTO warehouses (code, name, address, is_default, is_active, source, is_pre_cutover_test)
        VALUES (${code}, ${name}, ${address}, FALSE, TRUE, 'erp', ${isPreCutover})
        RETURNING id, code, name, address, is_default, is_active, source, is_pre_cutover_test, created_at
      `);
      const row = normalizeSqlRows<typeof inserted>(res)[0];
      if (!row) {
        throw new AppError(500, 'WAREHOUSE_CREATE_FAILED', 'Не удалось создать склад.');
      }
      inserted = row;
    } catch (error) {
      const pg = extractPgErrorDetails(error);
      if (pg.code === '23505') {
        throw new AppError(409, 'WAREHOUSE_CODE_EXISTS', `Склад с кодом «${code}» уже существует.`);
      }
      throw error;
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'warehouse.created',
        entityType: 'warehouse',
        entityId: inserted.id,
        newValues: { code, name, address, isPreCutoverTest: isPreCutover },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return {
      id: inserted.id,
      code: inserted.code,
      name: inserted.name,
      address: inserted.address,
      isDefault: Boolean(inserted.is_default),
      isActive: Boolean(inserted.is_active),
      source: inserted.source as 'cloudshop' | 'erp',
      isPreCutoverTest: Boolean(inserted.is_pre_cutover_test),
      createdAt:
        inserted.created_at instanceof Date
          ? inserted.created_at.toISOString()
          : new Date(inserted.created_at).toISOString(),
    };
  });
}

export async function listSuppliersService(
  actor: WarehouseActorContext,
  q?: string,
): Promise<WarehouseSupplierOptionDto[]> {
  if (!actor.permissions.includes('inventory.read') && !actor.permissions.includes('purchases.read')) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра списка поставщиков.');
  }
  return listSuppliersRepo(q);
}

export async function searchStockableProductsService(
  actor: WarehouseActorContext,
  params: { warehouseId: string; q?: string; limit?: number },
): Promise<WarehouseProductSearchItemDto[]> {
  assertPermission(actor, 'inventory.read');
  assertUuid(params.warehouseId, 'warehouseId');
  const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);
  return searchStockableProductsRepo({
    warehouseId: params.warehouseId,
    q: params.q,
    limit,
    costVisible: canViewCostPrices(actor.permissions),
  });
}

export async function getWarehouseFifoOverviewService(
  actor: WarehouseActorContext,
  warehouseId?: string,
): Promise<WarehouseFifoOverviewDto> {
  assertPermission(actor, 'inventory.read');
  if (warehouseId) assertUuid(warehouseId, 'warehouseId');
  return getWarehouseFifoOverviewRepo({
    warehouseId,
    costVisible: canViewCostPrices(actor.permissions),
  });
}

export async function listWarehouseDocumentsService(
  actor: WarehouseActorContext,
  query: WarehouseDocumentsQuery,
): Promise<{
  items: WarehouseDocumentListItemDto[];
  total: number;
  page: number;
  limit: number;
  costVisible: boolean;
}> {
  const allowedDocTypes: WarehouseDocType[] = [];
  if (actor.permissions.includes('purchases.read')) {
    allowedDocTypes.push('purchase_receipt');
  }
  if (actor.permissions.includes('inventory.read')) {
    allowedDocTypes.push('stock_adjustment', 'stock_transfer', 'inventory_count');
  }
  if (allowedDocTypes.length === 0) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра складских документов.');
  }

  const costVisible = canViewCostPrices(actor.permissions);
  const result = await listWarehouseDocumentsRepo(query, { allowedDocTypes, costVisible });
  return {
    ...result,
    page: query.page,
    limit: query.limit,
    costVisible,
  };
}

export async function getWarehouseDocumentDetailService(
  actor: WarehouseActorContext,
  docType: WarehouseDocType,
  documentId: string,
): Promise<WarehouseDocumentDetailDto> {
  assertUuid(documentId, 'documentId');
  const requiredPerm: PermissionCode =
    docType === 'purchase_receipt' ? 'purchases.read' : 'inventory.read';
  assertPermission(actor, requiredPerm);

  const detail = await getWarehouseDocumentDetailRepo(docType, documentId, {
    costVisible: canViewCostPrices(actor.permissions),
  });
  if (!detail) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Складской документ не найден.', {
      docType,
      documentId,
    });
  }
  return detail;
}

/* -------------------------------------------------------------------------- */
/* 1. Receipt (Приёмка / purchase_receipt)                                    */
/* -------------------------------------------------------------------------- */

function computeReceiptLineValues(item: CreateReceiptInput['items'][number]): {
  qtyStr: string;
  unitPriceStr: string | null;
  extraCostStr: string;
  lineTotalStr: string | null;
  costSource: 'purchase_doc' | 'estimated' | 'unknown';
  subtotalCents: bigint;
  extraCents: bigint;
} {
  const qtyMilli = parseScaledDecimal(item.qty, 3, 'qty');
  const extraCents = parseScaledDecimal(item.allocatedExtraCost ?? '0.00', 2, 'allocatedExtraCost');
  const hasPrice = item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '';
  const costSource = item.costSource ?? (hasPrice ? 'purchase_doc' : 'unknown');

  if (costSource === 'unknown' || !hasPrice) {
    return {
      qtyStr: formatScaledDecimal(qtyMilli, 3),
      unitPriceStr: null,
      extraCostStr: formatScaledDecimal(extraCents, 2),
      lineTotalStr: null,
      costSource: 'unknown',
      subtotalCents: 0n,
      extraCents,
    };
  }

  const unitPriceCents = parseScaledDecimal(item.unitPrice!, 2, 'unitPrice');
  const subtotalCents = multiplyQtyByUnitCostCents(qtyMilli, unitPriceCents);
  const lineTotalCents = subtotalCents + extraCents;
  return {
    qtyStr: formatScaledDecimal(qtyMilli, 3),
    unitPriceStr: formatScaledDecimal(unitPriceCents, 2),
    extraCostStr: formatScaledDecimal(extraCents, 2),
    lineTotalStr: formatScaledDecimal(lineTotalCents, 2),
    costSource,
    subtotalCents,
    extraCents,
  };
}

export async function createReceiptDraftService(
  actor: WarehouseActorContext,
  input: CreateReceiptInput,
): Promise<WarehouseDocumentDetailDto> {
  assertDocumentActionPermission(actor.permissions, 'purchase_receipt', 'write');

  const docId = await withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingId = await findExistingByIdempotencyKeyInTx(
        tx,
        'purchase_receipt',
        input.idempotencyKey,
      );
      if (existingId) return existingId;
    }

    await assertActiveWarehouseInTx(tx, input.warehouseId, 'Склад приёмки');
    if (input.supplierId) {
      const supRes = await tx.execute(
        sql`SELECT id FROM suppliers WHERE id = ${input.supplierId}::uuid LIMIT 1`,
      );
      if (normalizeSqlRows(supRes).length === 0) {
        throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден.');
      }
    }
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber: docNumber } = await allocateNextDocumentNumber(tx, 'purchase_receipt');
    const receivedAtIso = input.receivedAt ? new Date(input.receivedAt).toISOString() : new Date().toISOString();

    const computedLines = input.items.map((item) => ({
      item,
      calc: computeReceiptLineValues(item),
    }));

    const subtotalCents = computedLines.reduce((acc, l) => acc + l.calc.subtotalCents, 0n);
    const lineExtraCents = computedLines.reduce((acc, l) => acc + l.calc.extraCents, 0n);
    const headerExtraCents = parseScaledDecimal(input.extraCostsAmount ?? '0.00', 2, 'extraCostsAmount');
    const totalExtraCents = headerExtraCents > lineExtraCents ? headerExtraCents : lineExtraCents;
    const totalAmountCents = subtotalCents + totalExtraCents;

    let receiptId: string;
    try {
      const headerRes = await tx.execute(sql`
        INSERT INTO purchase_receipts (
          receipt_number,
          supplier_id,
          warehouse_id,
          status,
          received_at,
          subtotal_amount,
          discount_amount,
          extra_costs_amount,
          total_amount,
          currency,
          reason,
          external_reference,
          note,
          idempotency_key,
          source,
          is_pre_cutover_test,
          created_by_user_id,
          updated_at
        )
        VALUES (
          ${docNumber},
          ${input.supplierId ? sql`${input.supplierId}::uuid` : sql`NULL`},
          ${input.warehouseId}::uuid,
          'draft',
          ${receivedAtIso}::timestamptz,
          ${formatScaledDecimal(subtotalCents, 2)}::numeric(14,2),
          0,
          ${formatScaledDecimal(totalExtraCents, 2)}::numeric(14,2),
          ${formatScaledDecimal(totalAmountCents, 2)}::numeric(14,2),
          ${input.currency ?? 'RUB'},
          ${input.reason ?? null},
          ${input.externalReference ?? null},
          ${input.note ?? null},
          ${input.idempotencyKey ?? null},
          'erp',
          ${isPreCutover},
          ${actor.userId}::uuid,
          now()
        )
        RETURNING id
      `);
      receiptId = normalizeSqlRows<{ id: string }>(headerRes)[0]!.id;
    } catch (error) {
      const pg = extractPgErrorDetails(error);
      if (pg.code === '23505' && input.idempotencyKey) {
        const existingId = await findExistingByIdempotencyKeyInTx(
          tx,
          'purchase_receipt',
          input.idempotencyKey,
        );
        if (existingId) return existingId;
      }
      throw error;
    }

    for (const { item, calc } of computedLines) {
      await tx.execute(sql`
        INSERT INTO purchase_receipt_items (
          receipt_id,
          product_id,
          qty,
          unit_price,
          allocated_extra_cost,
          line_total,
          cost_source,
          supplier_sku,
          note
        )
        VALUES (
          ${receiptId}::uuid,
          ${item.productId}::uuid,
          ${calc.qtyStr}::numeric(14,3),
          ${calc.unitPriceStr !== null ? sql`${calc.unitPriceStr}::numeric(14,2)` : sql`NULL`},
          ${calc.extraCostStr}::numeric(14,2),
          ${calc.lineTotalStr !== null ? sql`${calc.lineTotalStr}::numeric(14,2)` : sql`NULL`},
          ${calc.costSource},
          ${item.supplierSku ?? null},
          ${item.note ?? null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.created',
        entityType: 'purchase_receipt',
        entityId: receiptId,
        newValues: {
          documentNumber: docNumber,
          warehouseId: input.warehouseId,
          supplierId: input.supplierId ?? null,
          itemsCount: input.items.length,
          status: 'draft',
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return receiptId;
  });

  return getWarehouseDocumentDetailService(actor, 'purchase_receipt', docId);
}

export async function updateReceiptDraftService(
  actor: WarehouseActorContext,
  documentId: string,
  input: UpdateReceiptInput,
): Promise<WarehouseDocumentDetailDto> {
  assertUuid(documentId, 'documentId');
  assertDocumentActionPermission(actor.permissions, 'purchase_receipt', 'write');

  await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT id, status, source
      FROM purchase_receipts
      WHERE id = ${documentId}::uuid
      FOR UPDATE
    `);
    const header = normalizeSqlRows<{ id: string; status: string; source: string }>(hRes)[0];
    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ приёмки не найден.');
    }
    if (header.source !== 'erp') {
      throw new AppError(409, 'HISTORICAL_DOCUMENT_IMMUTABLE', 'Исторические документы CloudShop неизменяемы.');
    }
    if (header.status !== 'draft') {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', 'Редактировать можно только черновик (draft).');
    }

    await assertActiveWarehouseInTx(tx, input.warehouseId, 'Склад приёмки');
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const computedLines = input.items.map((item) => ({
      item,
      calc: computeReceiptLineValues(item),
    }));
    const subtotalCents = computedLines.reduce((acc, l) => acc + l.calc.subtotalCents, 0n);
    const lineExtraCents = computedLines.reduce((acc, l) => acc + l.calc.extraCents, 0n);
    const headerExtraCents = parseScaledDecimal(input.extraCostsAmount ?? '0.00', 2, 'extraCostsAmount');
    const totalExtraCents = headerExtraCents > lineExtraCents ? headerExtraCents : lineExtraCents;
    const totalAmountCents = subtotalCents + totalExtraCents;
    const receivedAtIso = input.receivedAt ? new Date(input.receivedAt).toISOString() : undefined;

    await tx.execute(sql`
      UPDATE purchase_receipts
      SET
        supplier_id = ${input.supplierId ? sql`${input.supplierId}::uuid` : sql`NULL`},
        warehouse_id = ${input.warehouseId}::uuid,
        received_at = COALESCE(${receivedAtIso ? sql`${receivedAtIso}::timestamptz` : sql`NULL`}, received_at),
        subtotal_amount = ${formatScaledDecimal(subtotalCents, 2)}::numeric(14,2),
        extra_costs_amount = ${formatScaledDecimal(totalExtraCents, 2)}::numeric(14,2),
        total_amount = ${formatScaledDecimal(totalAmountCents, 2)}::numeric(14,2),
        currency = ${input.currency ?? 'RUB'},
        reason = ${input.reason ?? null},
        external_reference = ${input.externalReference ?? null},
        note = ${input.note ?? null},
        updated_at = now()
      WHERE id = ${documentId}::uuid
    `);

    await tx.execute(sql`DELETE FROM purchase_receipt_items WHERE receipt_id = ${documentId}::uuid`);

    for (const { item, calc } of computedLines) {
      await tx.execute(sql`
        INSERT INTO purchase_receipt_items (
          receipt_id,
          product_id,
          qty,
          unit_price,
          allocated_extra_cost,
          line_total,
          cost_source,
          supplier_sku,
          note
        )
        VALUES (
          ${documentId}::uuid,
          ${item.productId}::uuid,
          ${calc.qtyStr}::numeric(14,3),
          ${calc.unitPriceStr !== null ? sql`${calc.unitPriceStr}::numeric(14,2)` : sql`NULL`},
          ${calc.extraCostStr}::numeric(14,2),
          ${calc.lineTotalStr !== null ? sql`${calc.lineTotalStr}::numeric(14,2)` : sql`NULL`},
          ${calc.costSource},
          ${item.supplierSku ?? null},
          ${item.note ?? null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.updated',
        entityType: 'purchase_receipt',
        entityId: documentId,
        newValues: { itemsCount: input.items.length, warehouseId: input.warehouseId },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getWarehouseDocumentDetailService(actor, 'purchase_receipt', documentId);
}

/* -------------------------------------------------------------------------- */
/* 2. Stock Adjustment / Write-Off (Списание / Корректировка / Оприходование) */
/* -------------------------------------------------------------------------- */

export async function createAdjustmentDraftService(
  actor: WarehouseActorContext,
  input: CreateAdjustmentInput,
): Promise<WarehouseDocumentDetailDto> {
  assertDocumentActionPermission(actor.permissions, 'stock_adjustment', 'write');

  const docId = await withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingId = await findExistingByIdempotencyKeyInTx(
        tx,
        'stock_adjustment',
        input.idempotencyKey,
      );
      if (existingId) return existingId;
    }

    await assertActiveWarehouseInTx(tx, input.warehouseId, 'Склад операции');
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber: docNumber } = await allocateNextDocumentNumber(tx, 'stock_adjustment');
    const occurredAtIso = input.occurredAt ? new Date(input.occurredAt).toISOString() : new Date().toISOString();

    let adjustmentId: string;
    try {
      const hRes = await tx.execute(sql`
        INSERT INTO stock_adjustments (
          document_number,
          warehouse_id,
          adjustment_kind,
          status,
          reason,
          note,
          occurred_at,
          idempotency_key,
          source,
          is_pre_cutover_test,
          created_by_user_id,
          updated_at
        )
        VALUES (
          ${docNumber},
          ${input.warehouseId}::uuid,
          ${input.adjustmentKind},
          'draft',
          ${input.reason},
          ${input.note ?? null},
          ${occurredAtIso}::timestamptz,
          ${input.idempotencyKey ?? null},
          'erp',
          ${isPreCutover},
          ${actor.userId}::uuid,
          now()
        )
        RETURNING id
      `);
      adjustmentId = normalizeSqlRows<{ id: string }>(hRes)[0]!.id;
    } catch (error) {
      const pg = extractPgErrorDetails(error);
      if (pg.code === '23505' && input.idempotencyKey) {
        const existingId = await findExistingByIdempotencyKeyInTx(
          tx,
          'stock_adjustment',
          input.idempotencyKey,
        );
        if (existingId) return existingId;
      }
      throw error;
    }

    // Snapshot current expected_qty for draft transparency
    const balRes = await tx.execute(sql`
      SELECT product_id, ledger_qty::text AS ledger_qty, external_sync_status
      FROM inventory_balances
      WHERE warehouse_id = ${input.warehouseId}::uuid
        AND product_id IN (${sql.join(
          input.items.map((i) => sql`${i.productId}::uuid`),
          sql`, `,
        )})
    `);
    const balMap = new Map(
      normalizeSqlRows<{ product_id: string; ledger_qty: string; external_sync_status: string }>(
        balRes,
      ).map((r) => [r.product_id, r]),
    );

    for (const item of input.items) {
      const deltaMilli = parseScaledDecimal(item.qtyDelta, 3, 'qtyDelta');
      const bal = balMap.get(item.productId);
      const expectedQty = bal && bal.external_sync_status === 'ok' ? bal.ledger_qty : null;
      const targetQty =
        item.targetQty !== undefined && item.targetQty !== null
          ? formatScaledDecimal(parseScaledDecimal(item.targetQty, 3, 'targetQty'), 3)
          : expectedQty !== null
            ? formatScaledDecimal(
                parseScaledDecimal(expectedQty, 3, 'expectedQty') + deltaMilli,
                3,
              )
            : null;
      const unitCostCents =
        item.unitCost !== undefined && item.unitCost !== null && item.unitCost !== ''
          ? parseScaledDecimal(item.unitCost, 2, 'unitCost')
          : null;
      const absMilli = deltaMilli < 0n ? -deltaMilli : deltaMilli;
      const totalCostStr =
        unitCostCents !== null
          ? formatScaledDecimal(multiplyQtyByUnitCostCents(absMilli, unitCostCents), 2)
          : null;
      const costSource =
        unitCostCents !== null ? (item.costSource ?? 'estimated') : 'unknown';

      await tx.execute(sql`
        INSERT INTO stock_adjustment_items (
          adjustment_id,
          product_id,
          qty_delta,
          expected_qty,
          target_qty,
          unit_cost,
          cost_source,
          total_cost,
          note
        )
        VALUES (
          ${adjustmentId}::uuid,
          ${item.productId}::uuid,
          ${formatScaledDecimal(deltaMilli, 3)}::numeric(14,3),
          ${expectedQty !== null ? sql`${expectedQty}::numeric(14,3)` : sql`NULL`},
          ${targetQty !== null ? sql`${targetQty}::numeric(14,3)` : sql`NULL`},
          ${unitCostCents !== null ? sql`${formatScaledDecimal(unitCostCents, 2)}::numeric(14,2)` : sql`NULL`},
          ${costSource},
          ${totalCostStr !== null ? sql`${totalCostStr}::numeric(14,2)` : sql`NULL`},
          ${item.note ?? null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.created',
        entityType: 'stock_adjustment',
        entityId: adjustmentId,
        newValues: {
          documentNumber: docNumber,
          adjustmentKind: input.adjustmentKind,
          warehouseId: input.warehouseId,
          itemsCount: input.items.length,
          reason: input.reason,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return adjustmentId;
  });

  return getWarehouseDocumentDetailService(actor, 'stock_adjustment', docId);
}

export async function updateAdjustmentDraftService(
  actor: WarehouseActorContext,
  documentId: string,
  input: UpdateAdjustmentInput,
): Promise<WarehouseDocumentDetailDto> {
  assertUuid(documentId, 'documentId');
  assertDocumentActionPermission(actor.permissions, 'stock_adjustment', 'write');

  await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT id, status, source
      FROM stock_adjustments
      WHERE id = ${documentId}::uuid
      FOR UPDATE
    `);
    const header = normalizeSqlRows<{ id: string; status: string; source: string }>(hRes)[0];
    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ корректировки/списания не найден.');
    }
    if (header.source !== 'erp') {
      throw new AppError(409, 'HISTORICAL_DOCUMENT_IMMUTABLE', 'Исторические документы CloudShop неизменяемы.');
    }
    if (header.status !== 'draft') {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', 'Редактировать можно только черновик (draft).');
    }

    await assertActiveWarehouseInTx(tx, input.warehouseId, 'Склад операции');
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const occurredAtIso = input.occurredAt ? new Date(input.occurredAt).toISOString() : undefined;
    await tx.execute(sql`
      UPDATE stock_adjustments
      SET
        warehouse_id = ${input.warehouseId}::uuid,
        adjustment_kind = ${input.adjustmentKind},
        reason = ${input.reason},
        note = ${input.note ?? null},
        occurred_at = COALESCE(${occurredAtIso ? sql`${occurredAtIso}::timestamptz` : sql`NULL`}, occurred_at),
        updated_at = now()
      WHERE id = ${documentId}::uuid
    `);

    await tx.execute(
      sql`DELETE FROM stock_adjustment_items WHERE adjustment_id = ${documentId}::uuid`,
    );

    const balRes = await tx.execute(sql`
      SELECT product_id, ledger_qty::text AS ledger_qty, external_sync_status
      FROM inventory_balances
      WHERE warehouse_id = ${input.warehouseId}::uuid
        AND product_id IN (${sql.join(
          input.items.map((i) => sql`${i.productId}::uuid`),
          sql`, `,
        )})
    `);
    const balMap = new Map(
      normalizeSqlRows<{ product_id: string; ledger_qty: string; external_sync_status: string }>(
        balRes,
      ).map((r) => [r.product_id, r]),
    );

    for (const item of input.items) {
      const deltaMilli = parseScaledDecimal(item.qtyDelta, 3, 'qtyDelta');
      const bal = balMap.get(item.productId);
      const expectedQty = bal && bal.external_sync_status === 'ok' ? bal.ledger_qty : null;
      const targetQty =
        item.targetQty !== undefined && item.targetQty !== null
          ? formatScaledDecimal(parseScaledDecimal(item.targetQty, 3, 'targetQty'), 3)
          : expectedQty !== null
            ? formatScaledDecimal(
                parseScaledDecimal(expectedQty, 3, 'expectedQty') + deltaMilli,
                3,
              )
            : null;
      const unitCostCents =
        item.unitCost !== undefined && item.unitCost !== null && item.unitCost !== ''
          ? parseScaledDecimal(item.unitCost, 2, 'unitCost')
          : null;
      const absMilli = deltaMilli < 0n ? -deltaMilli : deltaMilli;
      const totalCostStr =
        unitCostCents !== null
          ? formatScaledDecimal(multiplyQtyByUnitCostCents(absMilli, unitCostCents), 2)
          : null;
      const costSource = unitCostCents !== null ? (item.costSource ?? 'estimated') : 'unknown';

      await tx.execute(sql`
        INSERT INTO stock_adjustment_items (
          adjustment_id,
          product_id,
          qty_delta,
          expected_qty,
          target_qty,
          unit_cost,
          cost_source,
          total_cost,
          note
        )
        VALUES (
          ${documentId}::uuid,
          ${item.productId}::uuid,
          ${formatScaledDecimal(deltaMilli, 3)}::numeric(14,3),
          ${expectedQty !== null ? sql`${expectedQty}::numeric(14,3)` : sql`NULL`},
          ${targetQty !== null ? sql`${targetQty}::numeric(14,3)` : sql`NULL`},
          ${unitCostCents !== null ? sql`${formatScaledDecimal(unitCostCents, 2)}::numeric(14,2)` : sql`NULL`},
          ${costSource},
          ${totalCostStr !== null ? sql`${totalCostStr}::numeric(14,2)` : sql`NULL`},
          ${item.note ?? null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.updated',
        entityType: 'stock_adjustment',
        entityId: documentId,
        newValues: { adjustmentKind: input.adjustmentKind, itemsCount: input.items.length },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getWarehouseDocumentDetailService(actor, 'stock_adjustment', documentId);
}

/* -------------------------------------------------------------------------- */
/* 3. Stock Transfer (Перемещение между складами)                             */
/* -------------------------------------------------------------------------- */

export async function createTransferDraftService(
  actor: WarehouseActorContext,
  input: CreateTransferInput,
): Promise<WarehouseDocumentDetailDto> {
  assertDocumentActionPermission(actor.permissions, 'stock_transfer', 'write');

  const docId = await withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingId = await findExistingByIdempotencyKeyInTx(
        tx,
        'stock_transfer',
        input.idempotencyKey,
      );
      if (existingId) return existingId;
    }

    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new AppError(
        400,
        'SAME_WAREHOUSE_TRANSFER',
        'Склад-отправитель и склад-получатель должны различаться.',
      );
    }

    await assertActiveWarehouseInTx(tx, input.fromWarehouseId, 'Склад-отправитель');
    await assertActiveWarehouseInTx(tx, input.toWarehouseId, 'Склад-получатель');
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const seen = new Set<string>();
    for (const item of input.items) {
      if (seen.has(item.productId)) {
        throw new AppError(
          400,
          'DUPLICATE_PRODUCT_IN_TRANSFER',
          'Один и тот же товар указан в перемещении дважды. Объедините количество в одну строку.',
        );
      }
      seen.add(item.productId);
    }

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber: docNumber } = await allocateNextDocumentNumber(tx, 'stock_transfer');
    const transferredAtIso = input.transferredAt
      ? new Date(input.transferredAt).toISOString()
      : new Date().toISOString();

    let transferId: string;
    try {
      const hRes = await tx.execute(sql`
        INSERT INTO stock_transfers (
          document_number,
          from_warehouse_id,
          to_warehouse_id,
          status,
          transferred_at,
          reason,
          note,
          idempotency_key,
          source,
          is_pre_cutover_test,
          created_by_user_id,
          updated_at
        )
        VALUES (
          ${docNumber},
          ${input.fromWarehouseId}::uuid,
          ${input.toWarehouseId}::uuid,
          'draft',
          ${transferredAtIso}::timestamptz,
          ${input.reason ?? null},
          ${input.note ?? null},
          ${input.idempotencyKey ?? null},
          'erp',
          ${isPreCutover},
          ${actor.userId}::uuid,
          now()
        )
        RETURNING id
      `);
      transferId = normalizeSqlRows<{ id: string }>(hRes)[0]!.id;
    } catch (error) {
      const pg = extractPgErrorDetails(error);
      if (pg.code === '23505' && input.idempotencyKey) {
        const existingId = await findExistingByIdempotencyKeyInTx(
          tx,
          'stock_transfer',
          input.idempotencyKey,
        );
        if (existingId) return existingId;
      }
      throw error;
    }

    for (const item of input.items) {
      const qtyStr = formatScaledDecimal(parseScaledDecimal(item.qty, 3, 'qty'), 3);
      await tx.execute(sql`
        INSERT INTO stock_transfer_items (transfer_id, product_id, qty, note)
        VALUES (
          ${transferId}::uuid,
          ${item.productId}::uuid,
          ${qtyStr}::numeric(14,3),
          ${item.note ?? null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.created',
        entityType: 'stock_transfer',
        entityId: transferId,
        newValues: {
          documentNumber: docNumber,
          fromWarehouseId: input.fromWarehouseId,
          toWarehouseId: input.toWarehouseId,
          itemsCount: input.items.length,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return transferId;
  });

  return getWarehouseDocumentDetailService(actor, 'stock_transfer', docId);
}

export async function updateTransferDraftService(
  actor: WarehouseActorContext,
  documentId: string,
  input: UpdateTransferInput,
): Promise<WarehouseDocumentDetailDto> {
  assertUuid(documentId, 'documentId');
  assertDocumentActionPermission(actor.permissions, 'stock_transfer', 'write');

  await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT id, status, source
      FROM stock_transfers
      WHERE id = ${documentId}::uuid
      FOR UPDATE
    `);
    const header = normalizeSqlRows<{ id: string; status: string; source: string }>(hRes)[0];
    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ перемещения не найден.');
    }
    if (header.status !== 'draft') {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', 'Редактировать можно только черновик (draft).');
    }

    await assertActiveWarehouseInTx(tx, input.fromWarehouseId, 'Склад-отправитель');
    await assertActiveWarehouseInTx(tx, input.toWarehouseId, 'Склад-получатель');
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const seen = new Set<string>();
    for (const item of input.items) {
      if (seen.has(item.productId)) {
        throw new AppError(400, 'DUPLICATE_PRODUCT_IN_TRANSFER', 'Товар указан в перемещении дважды.');
      }
      seen.add(item.productId);
    }

    const transferredAtIso = input.transferredAt
      ? new Date(input.transferredAt).toISOString()
      : undefined;

    await tx.execute(sql`
      UPDATE stock_transfers
      SET
        from_warehouse_id = ${input.fromWarehouseId}::uuid,
        to_warehouse_id = ${input.toWarehouseId}::uuid,
        transferred_at = COALESCE(${transferredAtIso ? sql`${transferredAtIso}::timestamptz` : sql`NULL`}, transferred_at),
        reason = ${input.reason ?? null},
        note = ${input.note ?? null},
        updated_at = now()
      WHERE id = ${documentId}::uuid
    `);

    await tx.execute(sql`DELETE FROM stock_transfer_items WHERE transfer_id = ${documentId}::uuid`);
    for (const item of input.items) {
      const qtyStr = formatScaledDecimal(parseScaledDecimal(item.qty, 3, 'qty'), 3);
      await tx.execute(sql`
        INSERT INTO stock_transfer_items (transfer_id, product_id, qty, note)
        VALUES (
          ${documentId}::uuid,
          ${item.productId}::uuid,
          ${qtyStr}::numeric(14,3),
          ${item.note ?? null}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.updated',
        entityType: 'stock_transfer',
        entityId: documentId,
        newValues: {
          fromWarehouseId: input.fromWarehouseId,
          toWarehouseId: input.toWarehouseId,
          itemsCount: input.items.length,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getWarehouseDocumentDetailService(actor, 'stock_transfer', documentId);
}

/* -------------------------------------------------------------------------- */
/* 4. Inventory Count (Инвентаризация)                                        */
/* -------------------------------------------------------------------------- */

async function insertInventoryCountItemsInTx(
  tx: DbExecutor,
  countId: string,
  warehouseId: string,
  items: CreateInventoryCountInput['items'],
): Promise<void> {
  if (items.length === 0) return;

  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.productId)) {
      throw new AppError(400, 'DUPLICATE_PRODUCT_IN_COUNT', 'Товар указан в инвентаризации дважды.');
    }
    seen.add(item.productId);
  }

  const balRes = await tx.execute(sql`
    SELECT product_id, ledger_qty::text AS ledger_qty, external_sync_status
    FROM inventory_balances
    WHERE warehouse_id = ${warehouseId}::uuid
      AND product_id IN (${sql.join(
        items.map((i) => sql`${i.productId}::uuid`),
        sql`, `,
      )})
  `);
  const balMap = new Map(
    normalizeSqlRows<{ product_id: string; ledger_qty: string; external_sync_status: string }>(
      balRes,
    ).map((r) => [r.product_id, r]),
  );

  for (const item of items) {
    const bal = balMap.get(item.productId);
    // BR-087: preserve explicit stock_unknown (never silently convert to 0!)
    const expectedIsUnknown = bal !== undefined && bal.external_sync_status !== 'ok';
    const expectedQtyStr = expectedIsUnknown ? null : (bal?.ledger_qty ?? '0.000');

    const countedMilli =
      item.countedQty !== undefined && item.countedQty !== null && item.countedQty !== ''
        ? parseScaledDecimal(item.countedQty, 3, 'countedQty')
        : null;
    const countedStr = countedMilli !== null ? formatScaledDecimal(countedMilli, 3) : null;

    let diffStr: string | null = null;
    if (countedMilli !== null) {
      if (expectedIsUnknown) {
        diffStr = countedStr;
      } else {
        const expMilli = parseScaledDecimal(expectedQtyStr!, 3, 'expectedQty');
        diffStr = formatScaledDecimal(countedMilli - expMilli, 3);
      }
    }

    const unitCostCents =
      item.unitCost !== undefined && item.unitCost !== null && item.unitCost !== ''
        ? parseScaledDecimal(item.unitCost, 2, 'unitCost')
        : null;
    const costSource = unitCostCents !== null ? (item.costSource ?? 'estimated') : 'unknown';

    await tx.execute(sql`
      INSERT INTO inventory_count_items (
        count_id,
        product_id,
        expected_qty,
        expected_is_unknown,
        counted_qty,
        diff_qty,
        unit_cost,
        cost_source,
        note
      )
      VALUES (
        ${countId}::uuid,
        ${item.productId}::uuid,
        ${expectedQtyStr !== null ? sql`${expectedQtyStr}::numeric(14,3)` : sql`NULL`},
        ${expectedIsUnknown},
        ${countedStr !== null ? sql`${countedStr}::numeric(14,3)` : sql`NULL`},
        ${diffStr !== null ? sql`${diffStr}::numeric(14,3)` : sql`NULL`},
        ${unitCostCents !== null ? sql`${formatScaledDecimal(unitCostCents, 2)}::numeric(14,2)` : sql`NULL`},
        ${costSource},
        ${item.note ?? null}
      )
    `);
  }
}

export async function createInventoryCountDraftService(
  actor: WarehouseActorContext,
  input: CreateInventoryCountInput,
): Promise<WarehouseDocumentDetailDto> {
  assertDocumentActionPermission(actor.permissions, 'inventory_count', 'write');

  const docId = await withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingId = await findExistingByIdempotencyKeyInTx(
        tx,
        'inventory_count',
        input.idempotencyKey,
      );
      if (existingId) return existingId;
    }

    await assertActiveWarehouseInTx(tx, input.warehouseId, 'Склад инвентаризации');
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber: docNumber } = await allocateNextDocumentNumber(tx, 'inventory_count');
    const countedAtIso = input.countedAt
      ? new Date(input.countedAt).toISOString()
      : new Date().toISOString();

    let countId: string;
    try {
      const hRes = await tx.execute(sql`
        INSERT INTO inventory_counts (
          document_number,
          warehouse_id,
          status,
          counted_at,
          reason,
          note,
          idempotency_key,
          source,
          is_pre_cutover_test,
          created_by_user_id,
          updated_at
        )
        VALUES (
          ${docNumber},
          ${input.warehouseId}::uuid,
          'draft',
          ${countedAtIso}::timestamptz,
          ${input.reason ?? null},
          ${input.note ?? null},
          ${input.idempotencyKey ?? null},
          'erp',
          ${isPreCutover},
          ${actor.userId}::uuid,
          now()
        )
        RETURNING id
      `);
      countId = normalizeSqlRows<{ id: string }>(hRes)[0]!.id;
    } catch (error) {
      const pg = extractPgErrorDetails(error);
      if (pg.code === '23505' && input.idempotencyKey) {
        const existingId = await findExistingByIdempotencyKeyInTx(
          tx,
          'inventory_count',
          input.idempotencyKey,
        );
        if (existingId) return existingId;
      }
      throw error;
    }

    await insertInventoryCountItemsInTx(tx, countId, input.warehouseId, input.items);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.created',
        entityType: 'inventory_count',
        entityId: countId,
        newValues: {
          documentNumber: docNumber,
          warehouseId: input.warehouseId,
          itemsCount: input.items.length,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return countId;
  });

  return getWarehouseDocumentDetailService(actor, 'inventory_count', docId);
}

export async function updateInventoryCountDraftService(
  actor: WarehouseActorContext,
  documentId: string,
  input: UpdateInventoryCountInput,
): Promise<WarehouseDocumentDetailDto> {
  assertUuid(documentId, 'documentId');
  assertDocumentActionPermission(actor.permissions, 'inventory_count', 'write');

  await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT id, status
      FROM inventory_counts
      WHERE id = ${documentId}::uuid
      FOR UPDATE
    `);
    const header = normalizeSqlRows<{ id: string; status: string }>(hRes)[0];
    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ инвентаризации не найден.');
    }
    if (header.status !== 'draft') {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', 'Редактировать можно только черновик (draft).');
    }

    await assertActiveWarehouseInTx(tx, input.warehouseId, 'Склад инвентаризации');
    await assertStockableProductsInTx(
      tx,
      input.items.map((i) => i.productId),
    );

    const countedAtIso = input.countedAt ? new Date(input.countedAt).toISOString() : undefined;
    await tx.execute(sql`
      UPDATE inventory_counts
      SET
        warehouse_id = ${input.warehouseId}::uuid,
        counted_at = COALESCE(${countedAtIso ? sql`${countedAtIso}::timestamptz` : sql`NULL`}, counted_at),
        reason = ${input.reason ?? null},
        note = ${input.note ?? null},
        updated_at = now()
      WHERE id = ${documentId}::uuid
    `);

    await tx.execute(sql`DELETE FROM inventory_count_items WHERE count_id = ${documentId}::uuid`);
    await insertInventoryCountItemsInTx(tx, documentId, input.warehouseId, input.items);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.updated',
        entityType: 'inventory_count',
        entityId: documentId,
        newValues: { warehouseId: input.warehouseId, itemsCount: input.items.length },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getWarehouseDocumentDetailService(actor, 'inventory_count', documentId);
}

export async function populateInventoryCountDraftService(
  actor: WarehouseActorContext,
  documentId: string,
  input: PopulateInventoryCountInput,
): Promise<{ addedCount: number; document: WarehouseDocumentDetailDto }> {
  assertUuid(documentId, 'documentId');
  assertDocumentActionPermission(actor.permissions, 'inventory_count', 'write');

  const addedCount = await withTransaction(async (tx) => {
    const hRes = await tx.execute(sql`
      SELECT id, warehouse_id, status
      FROM inventory_counts
      WHERE id = ${documentId}::uuid
      FOR UPDATE
    `);
    const header = normalizeSqlRows<{ id: string; warehouse_id: string; status: string }>(hRes)[0];
    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ инвентаризации не найден.');
    }
    if (header.status !== 'draft') {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', 'Заполнять позиции можно только в черновике.');
    }

    const stateConditions = [
      sql`(ib.external_sync_status = 'ok' AND ib.physical_qty <> 0)`,
    ];
    if (input.includeZeroStock) {
      stateConditions.push(sql`(ib.external_sync_status = 'ok' AND ib.physical_qty = 0)`);
    }
    if (input.includeUnknownStock) {
      stateConditions.push(sql`(ib.external_sync_status <> 'ok')`);
    }

    const conds = [
      sql`ib.warehouse_id = ${header.warehouse_id}::uuid`,
      sql`p.product_kind <> 'parent_template'`,
      sql`p.is_deleted_externally = FALSE`,
      sql`(${sql.join(stateConditions, sql` OR `)})`,
      sql`NOT EXISTS (
        SELECT 1 FROM inventory_count_items ici
        WHERE ici.count_id = ${documentId}::uuid AND ici.product_id = ib.product_id
      )`,
    ];

    if (input.categoryId) {
      conds.push(sql`p.category_id = ${input.categoryId}::uuid`);
    }
    if (input.search?.trim()) {
      const like = `%${input.search.trim().replace(/[%_\\]/g, '\\$&')}%`;
      conds.push(sql`(p.name ILIKE ${like} ESCAPE '\\' OR p.sku ILIKE ${like} ESCAPE '\\')`);
    }

    const candRes = await tx.execute(sql`
      SELECT
        ib.product_id,
        ib.ledger_qty::text AS ledger_qty,
        ib.external_sync_status
      FROM inventory_balances ib
      INNER JOIN products p ON p.id = ib.product_id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY lower(p.name) ASC, ib.product_id ASC
      LIMIT ${input.limit}
    `);
    const candidates = normalizeSqlRows<{
      product_id: string;
      ledger_qty: string;
      external_sync_status: string;
    }>(candRes);

    for (const c of candidates) {
      const isUnknown = c.external_sync_status !== 'ok';
      await tx.execute(sql`
        INSERT INTO inventory_count_items (
          count_id,
          product_id,
          expected_qty,
          expected_is_unknown,
          counted_qty,
          diff_qty,
          cost_source
        )
        VALUES (
          ${documentId}::uuid,
          ${c.product_id}::uuid,
          ${isUnknown ? sql`NULL` : sql`${c.ledger_qty}::numeric(14,3)`},
          ${isUnknown},
          NULL,
          NULL,
          'unknown'
        )
        ON CONFLICT (count_id, product_id) DO NOTHING
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'inventory_count.populated',
        entityType: 'inventory_count',
        entityId: documentId,
        newValues: { addedCount: candidates.length },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return candidates.length;
  });

  const document = await getWarehouseDocumentDetailService(actor, 'inventory_count', documentId);
  return { addedCount, document };
}

/* -------------------------------------------------------------------------- */
/* Lifecycle: Copy, Submit for Review, Return to Draft                        */
/* -------------------------------------------------------------------------- */

export async function copyWarehouseDocumentService(
  actor: WarehouseActorContext,
  docType: WarehouseDocType,
  documentId: string,
): Promise<WarehouseDocumentDetailDto> {
  assertUuid(documentId, 'documentId');
  assertDocumentActionPermission(actor.permissions, docType, 'write');

  const newDocId = await withTransaction(async (tx) => {
    const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
    const { documentNumber: docNumber } = await allocateNextDocumentNumber(tx, docType);

    if (docType === 'purchase_receipt') {
      const origRes = await tx.execute(sql`
        SELECT supplier_id, warehouse_id, currency, extra_costs_amount, subtotal_amount, total_amount, reason, external_reference, note
        FROM purchase_receipts WHERE id = ${documentId}::uuid LIMIT 1
      `);
      const orig = normalizeSqlRows<{
        supplier_id: string | null;
        warehouse_id: string;
        currency: string;
        extra_costs_amount: string;
        subtotal_amount: string;
        total_amount: string;
        reason: string | null;
        external_reference: string | null;
        note: string | null;
      }>(origRes)[0];
      if (!orig) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Исходный документ не найден.');

      const copyRes = await tx.execute(sql`
        INSERT INTO purchase_receipts (
          receipt_number, supplier_id, warehouse_id, status, received_at,
          subtotal_amount, discount_amount, extra_costs_amount, total_amount,
          currency, reason, external_reference, note, copied_from_id,
          source, is_pre_cutover_test, created_by_user_id, updated_at
        )
        VALUES (
          ${docNumber}, ${orig.supplier_id ? sql`${orig.supplier_id}::uuid` : sql`NULL`},
          ${orig.warehouse_id}::uuid, 'draft', now(),
          ${orig.subtotal_amount}::numeric(14,2), 0, ${orig.extra_costs_amount}::numeric(14,2), ${orig.total_amount}::numeric(14,2),
          ${orig.currency}, ${orig.reason}, ${orig.external_reference}, ${orig.note}, ${documentId}::uuid,
          'erp', ${isPreCutover}, ${actor.userId}::uuid, now()
        )
        RETURNING id
      `);
      const newId = normalizeSqlRows<{ id: string }>(copyRes)[0]!.id;

      await tx.execute(sql`
        INSERT INTO purchase_receipt_items (
          receipt_id, product_id, qty, unit_price, allocated_extra_cost, line_total, cost_source, supplier_sku, note
        )
        SELECT ${newId}::uuid, product_id, qty, unit_price, allocated_extra_cost, line_total, cost_source, supplier_sku, note
        FROM purchase_receipt_items
        WHERE receipt_id = ${documentId}::uuid
      `);

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource ?? 'api',
          action: 'document.copied',
          entityType: docType,
          entityId: newId,
          newValues: { copiedFromId: documentId, documentNumber: docNumber },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );
      return newId;
    }

    if (docType === 'stock_adjustment') {
      const origRes = await tx.execute(sql`
        SELECT warehouse_id, adjustment_kind, reason, note
        FROM stock_adjustments WHERE id = ${documentId}::uuid LIMIT 1
      `);
      const orig = normalizeSqlRows<{
        warehouse_id: string;
        adjustment_kind: string;
        reason: string | null;
        note: string | null;
      }>(origRes)[0];
      if (!orig) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Исходный документ не найден.');

      const copyKind =
        orig.adjustment_kind === 'cloudshop_change' ? 'correction' : orig.adjustment_kind;

      const copyRes = await tx.execute(sql`
        INSERT INTO stock_adjustments (
          document_number, warehouse_id, adjustment_kind, status, reason, note, occurred_at,
          copied_from_id, source, is_pre_cutover_test, created_by_user_id, updated_at
        )
        VALUES (
          ${docNumber}, ${orig.warehouse_id}::uuid, ${copyKind}, 'draft',
          ${orig.reason ?? 'Копия документа'}, ${orig.note}, now(),
          ${documentId}::uuid, 'erp', ${isPreCutover}, ${actor.userId}::uuid, now()
        )
        RETURNING id
      `);
      const newId = normalizeSqlRows<{ id: string }>(copyRes)[0]!.id;

      await tx.execute(sql`
        INSERT INTO stock_adjustment_items (
          adjustment_id, product_id, qty_delta, unit_cost, cost_source, total_cost, note
        )
        SELECT ${newId}::uuid, product_id, qty_delta, unit_cost, cost_source, total_cost, note
        FROM stock_adjustment_items
        WHERE adjustment_id = ${documentId}::uuid
      `);

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource ?? 'api',
          action: 'document.copied',
          entityType: docType,
          entityId: newId,
          newValues: { copiedFromId: documentId, documentNumber: docNumber },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );
      return newId;
    }

    if (docType === 'stock_transfer') {
      const origRes = await tx.execute(sql`
        SELECT from_warehouse_id, to_warehouse_id, reason, note
        FROM stock_transfers WHERE id = ${documentId}::uuid LIMIT 1
      `);
      const orig = normalizeSqlRows<{
        from_warehouse_id: string;
        to_warehouse_id: string;
        reason: string | null;
        note: string | null;
      }>(origRes)[0];
      if (!orig) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Исходный документ не найден.');

      const copyRes = await tx.execute(sql`
        INSERT INTO stock_transfers (
          document_number, from_warehouse_id, to_warehouse_id, status, transferred_at,
          reason, note, copied_from_id, source, is_pre_cutover_test, created_by_user_id, updated_at
        )
        VALUES (
          ${docNumber}, ${orig.from_warehouse_id}::uuid, ${orig.to_warehouse_id}::uuid, 'draft', now(),
          ${orig.reason}, ${orig.note}, ${documentId}::uuid, 'erp', ${isPreCutover}, ${actor.userId}::uuid, now()
        )
        RETURNING id
      `);
      const newId = normalizeSqlRows<{ id: string }>(copyRes)[0]!.id;

      await tx.execute(sql`
        INSERT INTO stock_transfer_items (transfer_id, product_id, qty, note)
        SELECT ${newId}::uuid, product_id, qty, note
        FROM stock_transfer_items
        WHERE transfer_id = ${documentId}::uuid
      `);

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource ?? 'api',
          action: 'document.copied',
          entityType: docType,
          entityId: newId,
          newValues: { copiedFromId: documentId, documentNumber: docNumber },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );
      return newId;
    }

    // inventory_count
    const origRes = await tx.execute(sql`
      SELECT warehouse_id, reason, note FROM inventory_counts WHERE id = ${documentId}::uuid LIMIT 1
    `);
    const orig = normalizeSqlRows<{
      warehouse_id: string;
      reason: string | null;
      note: string | null;
    }>(origRes)[0];
    if (!orig) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Исходный документ не найден.');

    const copyRes = await tx.execute(sql`
      INSERT INTO inventory_counts (
        document_number, warehouse_id, status, counted_at,
        reason, note, copied_from_id, source, is_pre_cutover_test, created_by_user_id, updated_at
      )
      VALUES (
        ${docNumber}, ${orig.warehouse_id}::uuid, 'draft', now(),
        ${orig.reason}, ${orig.note}, ${documentId}::uuid, 'erp', ${isPreCutover}, ${actor.userId}::uuid, now()
      )
      RETURNING id
    `);
    const newId = normalizeSqlRows<{ id: string }>(copyRes)[0]!.id;

    const origItemsRes = await tx.execute(sql`
      SELECT product_id, unit_cost::text AS unit_cost, cost_source, note
      FROM inventory_count_items WHERE count_id = ${documentId}::uuid
    `);
    const origItems = normalizeSqlRows<{
      product_id: string;
      unit_cost: string | null;
      cost_source: 'purchase_doc' | 'erp_calculated' | 'estimated' | 'unknown';
      note: string | null;
    }>(origItemsRes);

    await insertInventoryCountItemsInTx(
      tx,
      newId,
      orig.warehouse_id,
      origItems.map((i) => ({
        productId: i.product_id,
        countedQty: null,
        unitCost: i.unit_cost,
        costSource: i.cost_source,
        note: i.note,
      })),
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'document.copied',
        entityType: docType,
        entityId: newId,
        newValues: { copiedFromId: documentId, documentNumber: docNumber },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return newId;
  });

  return getWarehouseDocumentDetailService(actor, docType, newDocId);
}

export async function submitWarehouseDocumentForReviewService(
  actor: WarehouseActorContext,
  docType: WarehouseDocType,
  documentId: string,
  note?: string,
): Promise<WarehouseDocumentDetailDto> {
  await withTransaction((tx) =>
    submitErpDocumentForReviewInTx(tx, {
      docType,
      documentId,
      note,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    }),
  );
  return getWarehouseDocumentDetailService(actor, docType, documentId);
}

export async function returnWarehouseDocumentToDraftService(
  actor: WarehouseActorContext,
  docType: WarehouseDocType,
  documentId: string,
  note?: string,
): Promise<WarehouseDocumentDetailDto> {
  await withTransaction((tx) =>
    returnErpDocumentToDraftInTx(tx, {
      docType,
      documentId,
      note,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    }),
  );
  return getWarehouseDocumentDetailService(actor, docType, documentId);
}

/* -------------------------------------------------------------------------- */
/* Transactional Posting (Idempotent, Concurrency-Locked, FIFO + BR-022)      */
/* -------------------------------------------------------------------------- */

export async function postWarehouseDocumentService(
  actor: WarehouseActorContext,
  docType: WarehouseDocType,
  documentId: string,
  input: PostWarehouseDocumentInput = { confirmNegativeStock: false },
): Promise<{ document: WarehouseDocumentDetailDto; idempotentReplay: boolean }> {
  assertUuid(documentId, 'documentId');
  assertDocumentActionPermission(actor.permissions, docType, 'post');

  const idempotentReplay = await withTransaction(async (tx) => {
    const postedAt = new Date();
    const postedAtIso = postedAt.toISOString();

    if (docType === 'purchase_receipt') {
      const hRes = await tx.execute(sql`
        SELECT id, receipt_number, warehouse_id, status, received_at, source, is_pre_cutover_test, idempotency_key
        FROM purchase_receipts
        WHERE id = ${documentId}::uuid
        FOR UPDATE
      `);
      const header = normalizeSqlRows<{
        id: string;
        receipt_number: string;
        warehouse_id: string;
        status: string;
        received_at: Date | string;
        source: string;
        is_pre_cutover_test: boolean;
        idempotency_key: string | null;
      }>(hRes)[0];
      if (!header) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ приёмки не найден.');
      if (header.source !== 'erp') {
        throw new AppError(409, 'HISTORICAL_DOCUMENT_IMMUTABLE', 'Исторические документы CloudShop неизменяемы.');
      }
      if (header.status === 'posted' && input.idempotencyKey && header.idempotency_key === input.idempotencyKey) {
        return true;
      }
      if (header.status !== 'draft' && header.status !== 'pending_review') {
        throw new AppError(409, 'INVALID_DOCUMENT_TRANSITION', `Документ уже находится в статусе "${header.status}" и не может быть проведён повторно.`);
      }

      const itemsRes = await tx.execute(sql`
        SELECT id, product_id, qty::text AS qty, unit_price::text AS unit_price,
               allocated_extra_cost::text AS allocated_extra_cost, cost_source
        FROM purchase_receipt_items
        WHERE receipt_id = ${documentId}::uuid
        ORDER BY id ASC
      `);
      const items = normalizeSqlRows<{
        id: string;
        product_id: string;
        qty: string;
        unit_price: string | null;
        allocated_extra_cost: string;
        cost_source: CostSourceType;
      }>(itemsRes);
      if (items.length === 0) {
        throw new AppError(400, 'EMPTY_DOCUMENT', 'Нельзя провести документ без товарных позиций.');
      }

      await assertActiveWarehouseInTx(tx, header.warehouse_id, 'Склад приёмки');
      await assertStockableProductsInTx(
        tx,
        items.map((i) => i.product_id),
      );
      await ensureAndLockBalancesInTx(
        tx,
        items.map((i) => ({ warehouseId: header.warehouse_id, productId: i.product_id })),
      );

      if (input.idempotencyKey && !header.idempotency_key) {
        await tx.execute(sql`
          UPDATE purchase_receipts SET idempotency_key = ${input.idempotencyKey}, updated_at = now()
          WHERE id = ${documentId}::uuid
        `);
      }

      const receivedAt = new Date(header.received_at);
      const receivedAtIso = receivedAt.toISOString();

      for (const item of items) {
        const qtyMilli = parseScaledDecimal(item.qty, 3, 'qty');
        const extraCents = parseScaledDecimal(item.allocated_extra_cost ?? '0.00', 2, 'allocatedExtraCost');

        let effectiveUnitCostStr: string | null = null;
        let effectiveCostSource: CostSourceType = 'unknown';

        if (item.unit_price !== null && item.cost_source !== 'unknown') {
          const baseUnitCents = parseScaledDecimal(item.unit_price, 2, 'unit_price');
          const perUnitExtraCents =
            extraCents > 0n ? (extraCents * 1000n + qtyMilli / 2n) / qtyMilli : 0n;
          effectiveUnitCostStr = formatScaledDecimal(baseUnitCents + perUnitExtraCents, 2);
          effectiveCostSource = item.cost_source;
        }

        const movRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            warehouse_id, product_id, movement_type, qty_delta,
            unit_cost, cost_source, unit_price, occurred_at,
            document_type, document_id, document_item_id,
            source, is_reversal, is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            ${header.warehouse_id}::uuid, ${item.product_id}::uuid, 'purchase_receipt',
            ${item.qty}::numeric(14,3),
            ${effectiveUnitCostStr !== null ? sql`${effectiveUnitCostStr}::numeric(14,2)` : sql`NULL`},
            ${effectiveCostSource},
            ${item.unit_price !== null ? sql`${item.unit_price}::numeric(14,2)` : sql`NULL`},
            ${receivedAtIso}::timestamptz,
            'purchase_receipt', ${documentId}::uuid, ${item.id}::uuid,
            'erp', FALSE, ${header.is_pre_cutover_test}, ${actor.userId}::uuid
          )
          RETURNING id
        `);
        const movId = normalizeSqlRows<{ id: string }>(movRes)[0]!.id;

        await tx.execute(sql`
          UPDATE inventory_balances
          SET
            physical_qty = physical_qty + (${item.qty}::numeric(14,3)),
            ledger_qty = ledger_qty + (${item.qty}::numeric(14,3)),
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
          documentId,
          layerKind: 'purchase_receipt',
          receivedAt,
          qty: item.qty,
          unitCost: effectiveUnitCostStr,
          costSource: effectiveCostSource,
          isPreCutoverTest: header.is_pre_cutover_test,
          actorUserId: actor.userId,
          auditSource: actor.auditSource ?? 'api',
          requestId: actor.requestId ?? null,
        });
      }

      await markErpDocumentPostedInTx(tx, {
        docType: 'purchase_receipt',
        documentId,
        postedAt,
        actorUserId: actor.userId,
        userPermissions: actor.permissions,
        auditSource: actor.auditSource ?? 'api',
        requestId: actor.requestId ?? null,
      });

      return false;
    }

    if (docType === 'stock_adjustment') {
      const hRes = await tx.execute(sql`
        SELECT id, document_number, warehouse_id, adjustment_kind, status, occurred_at, source, is_pre_cutover_test, idempotency_key
        FROM stock_adjustments
        WHERE id = ${documentId}::uuid
        FOR UPDATE
      `);
      const header = normalizeSqlRows<{
        id: string;
        document_number: string;
        warehouse_id: string;
        adjustment_kind: string;
        status: string;
        occurred_at: Date | string;
        source: string;
        is_pre_cutover_test: boolean;
        idempotency_key: string | null;
      }>(hRes)[0];
      if (!header) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ корректировки не найден.');
      if (header.source !== 'erp') {
        throw new AppError(409, 'HISTORICAL_DOCUMENT_IMMUTABLE', 'Исторические документы CloudShop неизменяемы.');
      }
      if (header.status === 'posted' && input.idempotencyKey && header.idempotency_key === input.idempotencyKey) {
        return true;
      }
      if (header.status !== 'draft' && header.status !== 'pending_review') {
        throw new AppError(409, 'INVALID_DOCUMENT_TRANSITION', `Документ уже находится в статусе "${header.status}" и не может быть проведён повторно.`);
      }

      const itemsRes = await tx.execute(sql`
        SELECT id, product_id, qty_delta::text AS qty_delta, unit_cost::text AS unit_cost, cost_source
        FROM stock_adjustment_items
        WHERE adjustment_id = ${documentId}::uuid
        ORDER BY id ASC
      `);
      const items = normalizeSqlRows<{
        id: string;
        product_id: string;
        qty_delta: string;
        unit_cost: string | null;
        cost_source: CostSourceType;
      }>(itemsRes);
      if (items.length === 0) {
        throw new AppError(400, 'EMPTY_DOCUMENT', 'Нельзя провести документ без товарных позиций.');
      }

      const wh = await assertActiveWarehouseInTx(tx, header.warehouse_id, 'Склад операции');
      const productsById = await assertStockableProductsInTx(
        tx,
        items.map((i) => i.product_id),
      );
      const lockedBalances = await ensureAndLockBalancesInTx(
        tx,
        items.map((i) => ({ warehouseId: header.warehouse_id, productId: i.product_id })),
      );

      // Compute net outflows per product for BR-022 check
      const outflowsByProduct = new Map<string, bigint>();
      for (const item of items) {
        const deltaMilli = parseScaledDecimal(item.qty_delta, 3, 'qty_delta');
        if (deltaMilli < 0n) {
          outflowsByProduct.set(
            item.product_id,
            (outflowsByProduct.get(item.product_id) ?? 0n) + -deltaMilli,
          );
        }
      }

      const shortages = checkNegativeStockShortages({
        warehouseId: header.warehouse_id,
        warehouseName: wh.name,
        outflowsByProduct,
        lockedBalances,
        productsById,
      });

      if (shortages.length > 0) {
        if (!input.confirmNegativeStock) {
          throw new AppError(
            409,
            'NEGATIVE_STOCK_CONFIRMATION_REQUIRED',
            'Недостаточно остатка на складе для списания. Требуется подтверждение ухода в минус (BR-022).',
            { shortages },
          );
        }
        await recordNegativeStockConfirmationInTx(tx, {
          docType: 'stock_adjustment',
          documentId,
          actor,
          shortages,
        });
      }

      if (input.idempotencyKey && !header.idempotency_key) {
        await tx.execute(sql`
          UPDATE stock_adjustments SET idempotency_key = ${input.idempotencyKey}, updated_at = now()
          WHERE id = ${documentId}::uuid
        `);
      }

      const occurredAt = new Date(header.occurred_at);
      const occurredAtIso = occurredAt.toISOString();

      for (const item of items) {
        const deltaMilli = parseScaledDecimal(item.qty_delta, 3, 'qty_delta');
        if (deltaMilli === 0n) continue;

        if (deltaMilli < 0n) {
          const outQtyMilli = -deltaMilli;
          const outQtyStr = formatScaledDecimal(outQtyMilli, 3);
          const movType = header.adjustment_kind === 'write_off' ? 'write_off' : 'adjustment';

          const preview = await previewFifoOutflowCostInTx(
            tx,
            header.warehouse_id,
            item.product_id,
            outQtyMilli,
          );

          const movRes = await tx.execute(sql`
            INSERT INTO stock_movements (
              warehouse_id, product_id, movement_type, qty_delta,
              unit_cost, cost_source, occurred_at,
              document_type, document_id, document_item_id,
              source, is_reversal, is_pre_cutover_test, created_by_user_id
            )
            VALUES (
              ${header.warehouse_id}::uuid, ${item.product_id}::uuid, ${movType},
              ${item.qty_delta}::numeric(14,3),
              ${preview.weightedUnitCost !== null ? sql`${preview.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
              ${preview.costSource},
              ${occurredAtIso}::timestamptz,
              'stock_adjustment', ${documentId}::uuid, ${item.id}::uuid,
              'erp', FALSE, ${header.is_pre_cutover_test}, ${actor.userId}::uuid
            )
            RETURNING id
          `);
          const movId = normalizeSqlRows<{ id: string }>(movRes)[0]!.id;

          await tx.execute(sql`
            UPDATE inventory_balances
            SET
              physical_qty = physical_qty + (${item.qty_delta}::numeric(14,3)),
              ledger_qty = ledger_qty + (${item.qty_delta}::numeric(14,3)),
              external_sync_status = 'ok',
              updated_at = now()
            WHERE warehouse_id = ${header.warehouse_id}::uuid
              AND product_id = ${item.product_id}::uuid
          `);

          const consumed = await consumeFifoCostLayersInTx(tx, {
            warehouseId: header.warehouse_id,
            productId: item.product_id,
            outflowMovementId: movId,
            documentType: 'stock_adjustment',
            documentId,
            documentItemId: item.id,
            occurredAt,
            qty: outQtyStr,
            isPreCutoverTest: header.is_pre_cutover_test,
          });

          const totalCostStr = consumed.weightedUnitCost !== null ? consumed.totalAllocatedCost : null;
          await tx.execute(sql`
            UPDATE stock_adjustment_items
            SET
              unit_cost = ${consumed.weightedUnitCost !== null ? sql`${consumed.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
              cost_source = ${consumed.weightedUnitCost !== null ? 'erp_calculated' : 'unknown'},
              total_cost = ${totalCostStr !== null ? sql`${totalCostStr}::numeric(14,2)` : sql`NULL`}
            WHERE id = ${item.id}::uuid
          `);
        } else {
          // Positive surplus / correction
          const inQtyStr = formatScaledDecimal(deltaMilli, 3);
          const unitCostStr = item.unit_cost !== null ? item.unit_cost : null;
          const costSource: CostSourceType =
            unitCostStr !== null ? (item.cost_source ?? 'estimated') : 'unknown';

          const movRes = await tx.execute(sql`
            INSERT INTO stock_movements (
              warehouse_id, product_id, movement_type, qty_delta,
              unit_cost, cost_source, occurred_at,
              document_type, document_id, document_item_id,
              source, is_reversal, is_pre_cutover_test, created_by_user_id
            )
            VALUES (
              ${header.warehouse_id}::uuid, ${item.product_id}::uuid, 'adjustment',
              ${inQtyStr}::numeric(14,3),
              ${unitCostStr !== null ? sql`${unitCostStr}::numeric(14,2)` : sql`NULL`},
              ${costSource},
              ${occurredAtIso}::timestamptz,
              'stock_adjustment', ${documentId}::uuid, ${item.id}::uuid,
              'erp', FALSE, ${header.is_pre_cutover_test}, ${actor.userId}::uuid
            )
            RETURNING id
          `);
          const movId = normalizeSqlRows<{ id: string }>(movRes)[0]!.id;

          await tx.execute(sql`
            UPDATE inventory_balances
            SET
              physical_qty = physical_qty + (${inQtyStr}::numeric(14,3)),
              ledger_qty = ledger_qty + (${inQtyStr}::numeric(14,3)),
              external_sync_status = 'ok',
              updated_at = now()
            WHERE warehouse_id = ${header.warehouse_id}::uuid
              AND product_id = ${item.product_id}::uuid
          `);

          await createCostLayerAndSettleDeficitsInTx(tx, {
            warehouseId: header.warehouse_id,
            productId: item.product_id,
            sourceMovementId: movId,
            documentType: 'stock_adjustment',
            documentId,
            layerKind: 'surplus_adjustment',
            receivedAt: occurredAt,
            qty: inQtyStr,
            unitCost: unitCostStr,
            costSource,
            isPreCutoverTest: header.is_pre_cutover_test,
            actorUserId: actor.userId,
            auditSource: actor.auditSource ?? 'api',
            requestId: actor.requestId ?? null,
          });
        }
      }

      await markErpDocumentPostedInTx(tx, {
        docType: 'stock_adjustment',
        documentId,
        postedAt,
        actorUserId: actor.userId,
        userPermissions: actor.permissions,
        auditSource: actor.auditSource ?? 'api',
        requestId: actor.requestId ?? null,
      });

      return false;
    }

    if (docType === 'stock_transfer') {
      const hRes = await tx.execute(sql`
        SELECT id, document_number, from_warehouse_id, to_warehouse_id, status, transferred_at, source, is_pre_cutover_test, idempotency_key
        FROM stock_transfers
        WHERE id = ${documentId}::uuid
        FOR UPDATE
      `);
      const header = normalizeSqlRows<{
        id: string;
        document_number: string;
        from_warehouse_id: string;
        to_warehouse_id: string;
        status: string;
        transferred_at: Date | string;
        source: string;
        is_pre_cutover_test: boolean;
        idempotency_key: string | null;
      }>(hRes)[0];
      if (!header) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ перемещения не найден.');
      if (header.status === 'posted' && input.idempotencyKey && header.idempotency_key === input.idempotencyKey) {
        return true;
      }
      if (header.status !== 'draft' && header.status !== 'pending_review') {
        throw new AppError(409, 'INVALID_DOCUMENT_TRANSITION', `Документ уже находится в статусе "${header.status}" и не может быть проведён повторно.`);
      }

      const itemsRes = await tx.execute(sql`
        SELECT id, product_id, qty::text AS qty
        FROM stock_transfer_items
        WHERE transfer_id = ${documentId}::uuid
        ORDER BY id ASC
      `);
      const items = normalizeSqlRows<{ id: string; product_id: string; qty: string }>(itemsRes);
      if (items.length === 0) {
        throw new AppError(400, 'EMPTY_DOCUMENT', 'Нельзя провести перемещение без позиций.');
      }

      const fromWh = await assertActiveWarehouseInTx(tx, header.from_warehouse_id, 'Склад-отправитель');
      await assertActiveWarehouseInTx(tx, header.to_warehouse_id, 'Склад-получатель');
      const productsById = await assertStockableProductsInTx(
        tx,
        items.map((i) => i.product_id),
      );

      // Deadlock-free lock across both source and destination warehouses
      const lockPairs: Array<{ warehouseId: string; productId: string }> = [];
      for (const item of items) {
        lockPairs.push({ warehouseId: header.from_warehouse_id, productId: item.product_id });
        lockPairs.push({ warehouseId: header.to_warehouse_id, productId: item.product_id });
      }
      const lockedBalances = await ensureAndLockBalancesInTx(tx, lockPairs);

      const outflowsByProduct = new Map<string, bigint>();
      for (const item of items) {
        const q = parseScaledDecimal(item.qty, 3, 'qty');
        outflowsByProduct.set(item.product_id, (outflowsByProduct.get(item.product_id) ?? 0n) + q);
      }

      const shortages = checkNegativeStockShortages({
        warehouseId: header.from_warehouse_id,
        warehouseName: fromWh.name,
        outflowsByProduct,
        lockedBalances,
        productsById,
      });

      if (shortages.length > 0) {
        if (!input.confirmNegativeStock) {
          throw new AppError(
            409,
            'NEGATIVE_STOCK_CONFIRMATION_REQUIRED',
            'На складе-отправителе недостаточно остатка для перемещения. Требуется подтверждение ухода в минус (BR-022).',
            { shortages },
          );
        }
        await recordNegativeStockConfirmationInTx(tx, {
          docType: 'stock_transfer',
          documentId,
          actor,
          shortages,
        });
      }

      if (input.idempotencyKey && !header.idempotency_key) {
        await tx.execute(sql`
          UPDATE stock_transfers SET idempotency_key = ${input.idempotencyKey}, updated_at = now()
          WHERE id = ${documentId}::uuid
        `);
      }

      const transferredAt = new Date(header.transferred_at);
      const transferredAtIso = transferredAt.toISOString();

      let docTotalCostCents = 0n;
      let anyKnownCost = false;
      let allCompleteCost = true;

      for (const item of items) {
        const qtyMilli = parseScaledDecimal(item.qty, 3, 'qty');
        const preview = await previewFifoOutflowCostInTx(
          tx,
          header.from_warehouse_id,
          item.product_id,
          qtyMilli,
        );

        const outMovRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            warehouse_id, product_id, movement_type, qty_delta,
            unit_cost, cost_source, occurred_at,
            document_type, document_id, document_item_id,
            source, is_reversal, is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            ${header.from_warehouse_id}::uuid, ${item.product_id}::uuid, 'transfer_out',
            -(${item.qty}::numeric(14,3)),
            ${preview.weightedUnitCost !== null ? sql`${preview.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
            ${preview.costSource},
            ${transferredAtIso}::timestamptz,
            'stock_transfer', ${documentId}::uuid, ${item.id}::uuid,
            'erp', FALSE, ${header.is_pre_cutover_test}, ${actor.userId}::uuid
          )
          RETURNING id
        `);
        const outMovId = normalizeSqlRows<{ id: string }>(outMovRes)[0]!.id;

        const inMovRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            warehouse_id, product_id, movement_type, qty_delta,
            unit_cost, cost_source, occurred_at,
            document_type, document_id, document_item_id,
            source, is_reversal, is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            ${header.to_warehouse_id}::uuid, ${item.product_id}::uuid, 'transfer_in',
            ${item.qty}::numeric(14,3),
            ${preview.weightedUnitCost !== null ? sql`${preview.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
            ${preview.costSource},
            ${transferredAtIso}::timestamptz,
            'stock_transfer', ${documentId}::uuid, ${item.id}::uuid,
            'erp', FALSE, ${header.is_pre_cutover_test}, ${actor.userId}::uuid
          )
          RETURNING id
        `);
        const inMovId = normalizeSqlRows<{ id: string }>(inMovRes)[0]!.id;

        // Update both balances atomically
        await tx.execute(sql`
          UPDATE inventory_balances
          SET
            physical_qty = physical_qty - (${item.qty}::numeric(14,3)),
            ledger_qty = ledger_qty - (${item.qty}::numeric(14,3)),
            external_sync_status = 'ok',
            updated_at = now()
          WHERE warehouse_id = ${header.from_warehouse_id}::uuid
            AND product_id = ${item.product_id}::uuid
        `);
        await tx.execute(sql`
          UPDATE inventory_balances
          SET
            physical_qty = physical_qty + (${item.qty}::numeric(14,3)),
            ledger_qty = ledger_qty + (${item.qty}::numeric(14,3)),
            external_sync_status = 'ok',
            updated_at = now()
          WHERE warehouse_id = ${header.to_warehouse_id}::uuid
            AND product_id = ${item.product_id}::uuid
        `);

        // Transfer exact FIFO layers (preserving per-batch original unit_cost & lineage!)
        const transferFifo = await transferFifoCostLayersInTx(tx, {
          fromWarehouseId: header.from_warehouse_id,
          toWarehouseId: header.to_warehouse_id,
          productId: item.product_id,
          outflowMovementId: outMovId,
          inflowMovementId: inMovId,
          documentId,
          documentItemId: item.id,
          transferredAt,
          qty: item.qty,
          isPreCutoverTest: header.is_pre_cutover_test,
          actorUserId: actor.userId,
          auditSource: actor.auditSource ?? 'api',
          requestId: actor.requestId ?? null,
        });

        const itemCompletenessDb = mapFifoCompletenessToDb(transferFifo.consumption.costCompleteness);
        const itemTotalCostStr =
          transferFifo.consumption.weightedUnitCost !== null
            ? transferFifo.consumption.totalAllocatedCost
            : null;
        if (itemTotalCostStr !== null) {
          anyKnownCost = true;
          docTotalCostCents += parseScaledDecimal(itemTotalCostStr, 2, 'totalCost');
        }
        if (itemCompletenessDb !== 'complete') {
          allCompleteCost = false;
        }

        await tx.execute(sql`
          UPDATE stock_transfer_items
          SET
            unit_cost = ${transferFifo.consumption.weightedUnitCost !== null ? sql`${transferFifo.consumption.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
            total_cost = ${itemTotalCostStr !== null ? sql`${itemTotalCostStr}::numeric(14,2)` : sql`NULL`},
            cost_completeness = ${itemCompletenessDb}
          WHERE id = ${item.id}::uuid
        `);
      }

      const docCompleteness = allCompleteCost ? 'complete' : anyKnownCost ? 'partial' : 'missing';
      await tx.execute(sql`
        UPDATE stock_transfers
        SET
          total_cost = ${anyKnownCost ? sql`${formatScaledDecimal(docTotalCostCents, 2)}::numeric(14,2)` : sql`NULL`},
          cost_completeness = ${docCompleteness},
          updated_at = now()
        WHERE id = ${documentId}::uuid
      `);

      await markErpDocumentPostedInTx(tx, {
        docType: 'stock_transfer',
        documentId,
        postedAt,
        actorUserId: actor.userId,
        userPermissions: actor.permissions,
        auditSource: actor.auditSource ?? 'api',
        requestId: actor.requestId ?? null,
      });

      return false;
    }

    // 4. inventory_count
    const hRes = await tx.execute(sql`
      SELECT id, document_number, warehouse_id, status, counted_at, source, is_pre_cutover_test, idempotency_key
      FROM inventory_counts
      WHERE id = ${documentId}::uuid
      FOR UPDATE
    `);
    const header = normalizeSqlRows<{
      id: string;
      document_number: string;
      warehouse_id: string;
      status: string;
      counted_at: Date | string;
      source: string;
      is_pre_cutover_test: boolean;
      idempotency_key: string | null;
    }>(hRes)[0];
    if (!header) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ инвентаризации не найден.');
    if (header.status === 'posted' && input.idempotencyKey && header.idempotency_key === input.idempotencyKey) {
      return true;
    }
    if (header.status !== 'draft' && header.status !== 'pending_review') {
      throw new AppError(409, 'INVALID_DOCUMENT_TRANSITION', `Документ уже находится в статусе "${header.status}" и не может быть проведён повторно.`);
    }

    const itemsRes = await tx.execute(sql`
      SELECT id, product_id, counted_qty::text AS counted_qty, unit_cost::text AS unit_cost, cost_source
      FROM inventory_count_items
      WHERE count_id = ${documentId}::uuid
      ORDER BY id ASC
    `);
    const items = normalizeSqlRows<{
      id: string;
      product_id: string;
      counted_qty: string | null;
      unit_cost: string | null;
      cost_source: CostSourceType;
    }>(itemsRes);
    if (items.length === 0) {
      throw new AppError(400, 'EMPTY_DOCUMENT', 'В инвентаризации нет позиций для проведения.');
    }

    const uncounted = items.filter((i) => i.counted_qty === null);
    if (uncounted.length > 0) {
      throw new AppError(
        400,
        'INCOMPLETE_INVENTORY_COUNT',
        `Укажите фактическое количество для всех позиций (не заполнено: ${uncounted.length}). Неизвестный остаток не обнуляется автоматически.`,
        { uncountedProductIds: uncounted.map((u) => u.product_id) },
      );
    }

    await assertActiveWarehouseInTx(tx, header.warehouse_id, 'Склад инвентаризации');
    await assertStockableProductsInTx(
      tx,
      items.map((i) => i.product_id),
    );
    const lockedBalances = await ensureAndLockBalancesInTx(
      tx,
      items.map((i) => ({ warehouseId: header.warehouse_id, productId: i.product_id })),
    );

    if (input.idempotencyKey && !header.idempotency_key) {
      await tx.execute(sql`
        UPDATE inventory_counts SET idempotency_key = ${input.idempotencyKey}, updated_at = now()
        WHERE id = ${documentId}::uuid
      `);
    }

    const countedAt = new Date(header.counted_at);
    const countedAtIso = countedAt.toISOString();

    for (const item of items) {
      const bal = lockedBalances.get(`${header.warehouse_id}::${item.product_id}`);
      const expectedIsUnknown = bal !== undefined && bal.external_sync_status !== 'ok';
      const expectedMilli = expectedIsUnknown
        ? null
        : parseScaledDecimal(bal?.ledger_qty ?? '0.000', 3, 'ledger_qty');
      const countedMilli = parseScaledDecimal(item.counted_qty!, 3, 'counted_qty');
      const countedStr = formatScaledDecimal(countedMilli, 3);
      const expectedStr = expectedMilli !== null ? formatScaledDecimal(expectedMilli, 3) : null;

      // For stock_unknown: factual count establishes the confirmed balance directly (diff = countedQty)
      const diffMilli = expectedIsUnknown ? countedMilli : countedMilli - expectedMilli!;
      const diffStr = formatScaledDecimal(diffMilli, 3);

      if (expectedIsUnknown && countedMilli === 0n) {
        // Explicitly confirmed 0 for a previously stock_unknown SKU
        await tx.execute(sql`
          UPDATE inventory_balances
          SET
            physical_qty = 0,
            ledger_qty = 0,
            external_sync_status = 'ok',
            external_sync_note = ${`Подтверждён нулевой остаток инвентаризацией ${header.document_number}`},
            updated_at = now()
          WHERE warehouse_id = ${header.warehouse_id}::uuid
            AND product_id = ${item.product_id}::uuid
        `);

        await tx.execute(sql`
          INSERT INTO inventory_discrepancies (
            stream, severity, warehouse_id, product_id,
            expected_qty, actual_qty, deficit_qty,
            related_document_type, related_document_id,
            probable_cause, status, resolution_note,
            detected_at, resolved_at, is_pre_cutover_test
          )
          VALUES (
            'inventory_audit', 'info', ${header.warehouse_id}::uuid, ${item.product_id}::uuid,
            0, 0, 0,
            'inventory_count', ${documentId}::uuid,
            'stock_unknown_confirmed_zero', 'resolved',
            ${`Статус stock_unknown снят инвентаризацией ${header.document_number}: подтверждён факт 0.`},
            ${postedAtIso}::timestamptz, ${postedAtIso}::timestamptz, ${header.is_pre_cutover_test}
          )
        `);

        await tx.execute(sql`
          UPDATE inventory_count_items
          SET expected_qty = NULL, expected_is_unknown = TRUE, diff_qty = 0, unit_cost = NULL, total_cost = NULL
          WHERE id = ${item.id}::uuid
        `);
        continue;
      }

      if (diffMilli === 0n) {
        await tx.execute(sql`
          UPDATE inventory_count_items
          SET expected_qty = ${expectedStr}::numeric(14,3), expected_is_unknown = FALSE, diff_qty = 0
          WHERE id = ${item.id}::uuid
        `);
        continue;
      }

      if (diffMilli > 0n) {
        const unitCostStr = item.unit_cost !== null ? item.unit_cost : null;
        const costSource: CostSourceType =
          unitCostStr !== null ? (item.cost_source ?? 'estimated') : 'unknown';
        const totalCostStr =
          unitCostStr !== null
            ? formatScaledDecimal(
                multiplyQtyByUnitCostCents(diffMilli, parseScaledDecimal(unitCostStr, 2, 'unitCost')),
                2,
              )
            : null;

        const movRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            warehouse_id, product_id, movement_type, qty_delta,
            unit_cost, cost_source, occurred_at,
            document_type, document_id, document_item_id,
            source, is_reversal, is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            ${header.warehouse_id}::uuid, ${item.product_id}::uuid, 'inventory_count_diff',
            ${diffStr}::numeric(14,3),
            ${unitCostStr !== null ? sql`${unitCostStr}::numeric(14,2)` : sql`NULL`},
            ${costSource},
            ${countedAtIso}::timestamptz,
            'inventory_count', ${documentId}::uuid, ${item.id}::uuid,
            'erp', FALSE, ${header.is_pre_cutover_test}, ${actor.userId}::uuid
          )
          RETURNING id
        `);
        const movId = normalizeSqlRows<{ id: string }>(movRes)[0]!.id;

        if (expectedIsUnknown) {
          await tx.execute(sql`
            UPDATE inventory_balances
            SET
              physical_qty = ${countedStr}::numeric(14,3),
              ledger_qty = ${countedStr}::numeric(14,3),
              external_sync_status = 'ok',
              external_sync_note = ${`Остаток установлен инвентаризацией ${header.document_number}`},
              updated_at = now()
            WHERE warehouse_id = ${header.warehouse_id}::uuid
              AND product_id = ${item.product_id}::uuid
          `);
        } else {
          await tx.execute(sql`
            UPDATE inventory_balances
            SET
              physical_qty = physical_qty + (${diffStr}::numeric(14,3)),
              ledger_qty = ledger_qty + (${diffStr}::numeric(14,3)),
              external_sync_status = 'ok',
              updated_at = now()
            WHERE warehouse_id = ${header.warehouse_id}::uuid
              AND product_id = ${item.product_id}::uuid
          `);
        }

        await createCostLayerAndSettleDeficitsInTx(tx, {
          warehouseId: header.warehouse_id,
          productId: item.product_id,
          sourceMovementId: movId,
          documentType: 'inventory_count',
          documentId,
          layerKind: 'surplus_adjustment',
          receivedAt: countedAt,
          qty: diffStr,
          unitCost: unitCostStr,
          costSource,
          isPreCutoverTest: header.is_pre_cutover_test,
          actorUserId: actor.userId,
          auditSource: actor.auditSource ?? 'api',
          requestId: actor.requestId ?? null,
        });

        await tx.execute(sql`
          INSERT INTO inventory_discrepancies (
            stream, severity, warehouse_id, product_id,
            expected_qty, actual_qty, deficit_qty,
            related_movement_id, related_document_type, related_document_id,
            probable_cause, status, resolution_note,
            detected_at, resolved_at, is_pre_cutover_test
          )
          VALUES (
            'inventory_audit', 'info', ${header.warehouse_id}::uuid, ${item.product_id}::uuid,
            ${expectedIsUnknown ? 0 : sql`${expectedStr}::numeric(14,3)`},
            ${countedStr}::numeric(14,3),
            ${diffStr}::numeric(14,3),
            ${movId}::uuid, 'inventory_count', ${documentId}::uuid,
            ${expectedIsUnknown ? 'stock_unknown_established_by_count' : 'inventory_count_surplus'},
            'resolved',
            ${`Оприходовано по инвентаризации ${header.document_number} (+${diffStr}).`},
            ${postedAtIso}::timestamptz, ${postedAtIso}::timestamptz, ${header.is_pre_cutover_test}
          )
        `);

        await tx.execute(sql`
          UPDATE inventory_count_items
          SET
            expected_qty = ${expectedStr !== null ? sql`${expectedStr}::numeric(14,3)` : sql`NULL`},
            expected_is_unknown = ${expectedIsUnknown},
            diff_qty = ${diffStr}::numeric(14,3),
            unit_cost = ${unitCostStr !== null ? sql`${unitCostStr}::numeric(14,2)` : sql`NULL`},
            cost_source = ${costSource},
            total_cost = ${totalCostStr !== null ? sql`${totalCostStr}::numeric(14,2)` : sql`NULL`}
          WHERE id = ${item.id}::uuid
        `);
      } else {
        // diffMilli < 0 (shortage discovered by physical count)
        const shortageMilli = -diffMilli;
        const shortageStr = formatScaledDecimal(shortageMilli, 3);
        const preview = await previewFifoOutflowCostInTx(
          tx,
          header.warehouse_id,
          item.product_id,
          shortageMilli,
        );

        const movRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            warehouse_id, product_id, movement_type, qty_delta,
            unit_cost, cost_source, occurred_at,
            document_type, document_id, document_item_id,
            source, is_reversal, is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            ${header.warehouse_id}::uuid, ${item.product_id}::uuid, 'inventory_count_diff',
            ${diffStr}::numeric(14,3),
            ${preview.weightedUnitCost !== null ? sql`${preview.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
            ${preview.costSource},
            ${countedAtIso}::timestamptz,
            'inventory_count', ${documentId}::uuid, ${item.id}::uuid,
            'erp', FALSE, ${header.is_pre_cutover_test}, ${actor.userId}::uuid
          )
          RETURNING id
        `);
        const movId = normalizeSqlRows<{ id: string }>(movRes)[0]!.id;

        await tx.execute(sql`
          UPDATE inventory_balances
          SET
            physical_qty = physical_qty + (${diffStr}::numeric(14,3)),
            ledger_qty = ledger_qty + (${diffStr}::numeric(14,3)),
            external_sync_status = 'ok',
            updated_at = now()
          WHERE warehouse_id = ${header.warehouse_id}::uuid
            AND product_id = ${item.product_id}::uuid
        `);

        const consumed = await consumeFifoCostLayersInTx(tx, {
          warehouseId: header.warehouse_id,
          productId: item.product_id,
          outflowMovementId: movId,
          documentType: 'inventory_count',
          documentId,
          documentItemId: item.id,
          occurredAt: countedAt,
          qty: shortageStr,
          isPreCutoverTest: header.is_pre_cutover_test,
        });

        await tx.execute(sql`
          INSERT INTO inventory_discrepancies (
            stream, severity, warehouse_id, product_id,
            expected_qty, actual_qty, deficit_qty,
            related_movement_id, related_document_type, related_document_id,
            probable_cause, status, resolution_note,
            detected_at, resolved_at, is_pre_cutover_test
          )
          VALUES (
            'inventory_audit', 'warning', ${header.warehouse_id}::uuid, ${item.product_id}::uuid,
            ${expectedStr}::numeric(14,3),
            ${countedStr}::numeric(14,3),
            ${diffStr}::numeric(14,3),
            ${movId}::uuid, 'inventory_count', ${documentId}::uuid,
            'inventory_count_shortage',
            'resolved',
            ${`Списана недостача по инвентаризации ${header.document_number} (${diffStr}).`},
            ${postedAtIso}::timestamptz, ${postedAtIso}::timestamptz, ${header.is_pre_cutover_test}
          )
        `);

        const totalCostStr = consumed.weightedUnitCost !== null ? consumed.totalAllocatedCost : null;
        await tx.execute(sql`
          UPDATE inventory_count_items
          SET
            expected_qty = ${expectedStr}::numeric(14,3),
            expected_is_unknown = FALSE,
            diff_qty = ${diffStr}::numeric(14,3),
            unit_cost = ${consumed.weightedUnitCost !== null ? sql`${consumed.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
            cost_source = ${consumed.weightedUnitCost !== null ? 'erp_calculated' : 'unknown'},
            total_cost = ${totalCostStr !== null ? sql`${totalCostStr}::numeric(14,2)` : sql`NULL`}
          WHERE id = ${item.id}::uuid
        `);
      }
    }

    await markErpDocumentPostedInTx(tx, {
      docType: 'inventory_count',
      documentId,
      postedAt,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    });

    return false;
  });

  const document = await getWarehouseDocumentDetailService(actor, docType, documentId);
  return { document, idempotentReplay };
}

/* -------------------------------------------------------------------------- */
/* Transactional Cancel + FIFO Layer Void / Allocation Reversal               */
/* -------------------------------------------------------------------------- */

export async function cancelWarehouseDocumentService(
  actor: WarehouseActorContext,
  docType: WarehouseDocType,
  documentId: string,
  input: CancelWarehouseDocumentInput,
): Promise<WarehouseDocumentDetailDto> {
  assertUuid(documentId, 'documentId');

  await withTransaction(async (tx) => {
    // 1. Pre-check all original inbound movements of this document:
    //    if ANY inbound FIFO cost layer has already been consumed downstream,
    //    voidInboundCostLayersByMovementInTx throws 409 COST_LAYER_ALREADY_CONSUMED
    //    and atomically rolls back before touching movements or status!
    const origMovsRes = await tx.execute(sql`
      SELECT id, qty_delta::text AS qty_delta, movement_type
      FROM stock_movements
      WHERE document_type = ${docType}
        AND document_id = ${documentId}::uuid
        AND is_reversal = FALSE
      ORDER BY id ASC
      FOR UPDATE
    `);
    const origMovs = normalizeSqlRows<{
      id: string;
      qty_delta: string;
      movement_type: string;
    }>(origMovsRes);

    for (const mov of origMovs) {
      if (!mov.qty_delta.trim().startsWith('-')) {
        await voidInboundCostLayersByMovementInTx(tx, { sourceMovementId: mov.id });
      }
    }

    // 2. Execute canonical Stage 3A.1 cancellation (RBAC, status lock, compensating stock_movements,
    //    inventory_balances restore, strict audit)
    const cancelResult = await cancelErpDocumentInTx(tx, {
      docType,
      documentId,
      cancelReason: input.cancelReason,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
      allowNoMovementsOnPosted: docType === 'inventory_count',
    });

    // 3. For every reversed outflow movement (originalQtyDelta < 0), restore FIFO allocations & cancel BR-022 queue
    for (const rev of cancelResult.reversals) {
      if (rev.originalQtyDelta.trim().startsWith('-')) {
        await reverseOutflowCostAllocationsInTx(tx, {
          originalOutflowMovementId: rev.originalMovementId,
          reversalMovementId: rev.reversalMovementId,
        });
      }
    }

    // 4. For inventory_count cancellation: mark its own inventory_audit discrepancies ignored
    //    and restore stock_unknown status for items that were unknown before the count
    if (docType === 'inventory_count' && cancelResult.previousStatus === 'posted') {
      await tx.execute(sql`
        UPDATE inventory_discrepancies
        SET
          status = 'ignored',
          resolution_note = COALESCE(resolution_note, '') || ' [Отменено: ' || ${input.cancelReason} || ']'
        WHERE related_document_type = 'inventory_count'
          AND related_document_id = ${documentId}::uuid
      `);

      const unknownItemsRes = await tx.execute(sql`
        SELECT ic.warehouse_id, ici.product_id
        FROM inventory_count_items ici
        INNER JOIN inventory_counts ic ON ic.id = ici.count_id
        WHERE ici.count_id = ${documentId}::uuid
          AND ici.expected_is_unknown = TRUE
      `);
      const unknownItems = normalizeSqlRows<{ warehouse_id: string; product_id: string }>(
        unknownItemsRes,
      );
      for (const ui of unknownItems) {
        await tx.execute(sql`
          UPDATE inventory_balances
          SET
            external_sync_status = 'stock_unknown',
            external_sync_note = 'Инвентаризация отменена — остаток возвращён в stock_unknown',
            updated_at = now()
          WHERE warehouse_id = ${ui.warehouse_id}::uuid
            AND product_id = ${ui.product_id}::uuid
        `);
      }
    }

    // 5. If cancelling a purchase_receipt linked to a purchase_order, recalculate PO received_qty & status
    if (docType === 'purchase_receipt') {
      const poLinkRes = await tx.execute(sql`
        SELECT purchase_order_id
        FROM purchase_receipts
        WHERE id = ${documentId}::uuid
      `);
      const poId = normalizeSqlRows<{ purchase_order_id: string | null }>(poLinkRes)[0]?.purchase_order_id;
      if (poId) {
        await recalculatePurchaseOrderFulfillmentInTx(tx, poId);
      }
    }
  });

  return getWarehouseDocumentDetailService(actor, docType, documentId);
}

/* -------------------------------------------------------------------------- */
/* Controlled Discrepancy Review                                              */
/* -------------------------------------------------------------------------- */

export async function reviewInventoryDiscrepancyService(
  actor: WarehouseActorContext,
  discrepancyId: string,
  input: ReviewDiscrepancyInput,
): Promise<{
  id: string;
  status: string;
  resolutionNote: string;
  resolvedAt: string | null;
}> {
  assertUuid(discrepancyId, 'discrepancyId');
  assertPermission(actor, 'inventory.write');

  return withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, stream, status, resolution_note, resolved_at
      FROM inventory_discrepancies
      WHERE id = ${discrepancyId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeSqlRows<{
      id: string;
      stream: string;
      status: string;
      resolution_note: string | null;
      resolved_at: Date | string | null;
    }>(curRes)[0];
    if (!cur) {
      throw new AppError(404, 'DISCREPANCY_NOT_FOUND', 'Расхождение не найдено.');
    }

    const normalizedNote = input.resolutionNote?.trim() ? input.resolutionNote.trim() : null;
    const isTerminal = input.status === 'resolved' || input.status === 'ignored';
    const updRes = await tx.execute(sql`
      UPDATE inventory_discrepancies
      SET
        status = ${input.status},
        resolution_note = ${normalizedNote},
        assigned_user_id = ${actor.userId}::uuid,
        resolved_at = ${isTerminal ? sql`now()` : sql`NULL`}
      WHERE id = ${discrepancyId}::uuid
      RETURNING id, status, resolution_note, resolved_at
    `);
    const updated = normalizeSqlRows<{
      id: string;
      status: string;
      resolution_note: string | null;
      resolved_at: Date | string | null;
    }>(updRes)[0]!;

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'inventory_discrepancy.reviewed',
        entityType: 'inventory_discrepancy',
        entityId: discrepancyId,
        oldValues: { status: cur.status, resolutionNote: cur.resolution_note, stream: cur.stream },
        newValues: { status: updated.status, resolutionNote: updated.resolution_note },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return {
      id: updated.id,
      status: updated.status,
      resolutionNote: updated.resolution_note ?? '',
      resolvedAt: updated.resolved_at
        ? updated.resolved_at instanceof Date
          ? updated.resolved_at.toISOString()
          : new Date(updated.resolved_at).toISOString()
        : null,
    };
  });
}
