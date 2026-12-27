import { sql } from 'drizzle-orm';
import {
  computeSaleLinePricing,
  computeSaleTotals,
  type CancelSaleInput,
  type CreateSaleInput,
  type PermissionCode,
  type PostSaleInput,
  type PostSaleResponse,
  type RoleCode,
  type SaleDetailDto,
  type SaleLifecycleActionInput,
  type SaleLineInput,
  type SaleNegativeStockWarningDto,
  type SalesCustomerSearchItemDto,
  type SalesListQueryInput,
  type SalesListResponse,
  type SalesProductSearchItemDto,
  type SalesSummaryQueryInput,
  type SalesSummaryResponse,
  type UpdateSaleInput,
} from '../../../shared/index.ts';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { allocateNextDocumentNumber } from '../repositories/document-sequences.repository.ts';
import {
  getSaleDetailRepo,
  getSalesSummaryRepo,
  listSalesRepo,
  searchSalesCustomersRepo,
  searchSalesProductsRepo,
} from '../repositories/sales.repository.ts';
import { listWarehousesRepo } from '../repositories/warehouse-operations.repository.ts';
import { AppError } from './auth.service.ts';
import {
  assertExpectedDocumentVersion,
  cancelErpDocumentInTx,
  markErpDocumentPostedInTx,
  resolveIsPreCutoverTestInTx,
  returnErpDocumentToDraftInTx,
  submitErpDocumentForReviewInTx,
} from './document-lifecycle.service.ts';
import {
  classifyCostCompleteness,
  consumeFifoCostLayersInTx,
  formatScaledDecimal,
  parseScaledDecimal,
  reverseOutflowCostAllocationsInTx,
} from './fifo-cost.service.ts';
import { canViewCostPrices } from './products.service.ts';
import type { ReversalAuditSource } from './stock-reversal.service.ts';

export interface SalesActorContext {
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

function assertPermission(actor: SalesActorContext, permission: PermissionCode): void {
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

function maskSaleDetail(
  raw: Omit<SaleDetailDto, 'costVisible' | 'movementsVisible' | 'customerContactsVisible'>,
  permissions: readonly PermissionCode[],
): SaleDetailDto {
  const costVisible = canViewCostPrices(permissions);
  const movementsVisible = permissions.includes('inventory.read');
  const customerContactsVisible = permissions.includes('customers.read');

  return {
    ...raw,
    customer: raw.customer
      ? {
          ...raw.customer,
          phone: customerContactsVisible ? raw.customer.phone : null,
          email: customerContactsVisible ? raw.customer.email : null,
        }
      : null,
    totalCost: costVisible ? raw.totalCost : null,
    grossMargin: costVisible ? raw.grossMargin : null,
    costCompleteness: costVisible ? raw.costCompleteness : null,
    items: raw.items.map((item) => ({
      ...item,
      unitCost: costVisible ? item.unitCost : null,
      costSource: costVisible ? item.costSource : null,
    })),
    movements: movementsVisible
      ? raw.movements.map((mov) => ({
          ...mov,
          unitCost: costVisible ? mov.unitCost : null,
          costSource: costVisible ? mov.costSource : null,
        }))
      : [],
    fifoAllocations: costVisible && movementsVisible ? raw.fifoAllocations : [],
    negativeQueueEntries: movementsVisible ? raw.negativeQueueEntries : [],
    costVisible,
    movementsVisible,
    customerContactsVisible,
  };
}

interface ValidatedWarehouseRow {
  id: string;
  name: string;
  is_active: boolean;
}

async function assertActiveWarehouseInTx(
  tx: DbExecutor,
  warehouseId: string,
): Promise<ValidatedWarehouseRow> {
  assertUuid(warehouseId, 'warehouseId');
  const res = await tx.execute(sql`
    SELECT id, name, is_active
    FROM warehouses
    WHERE id = ${warehouseId}::uuid
    LIMIT 1
  `);
  const row = normalizeRows<ValidatedWarehouseRow>(res)[0];
  if (!row) {
    throw new AppError(404, 'WAREHOUSE_NOT_FOUND', 'Склад не найден.', { warehouseId });
  }
  if (!row.is_active) {
    throw new AppError(409, 'WAREHOUSE_INACTIVE', 'Склад отключён и недоступен для продаж.', {
      warehouseId,
    });
  }
  return row;
}

interface ValidatedCustomerRow {
  id: string;
  full_name: string;
  personal_discount_pct: string | null;
  is_active: boolean;
  archived_at: Date | string | null;
  merged_into_customer_id: string | null;
}

async function assertActiveCustomerInTx(
  tx: DbExecutor,
  customerId: string | null | undefined,
): Promise<ValidatedCustomerRow | null> {
  if (!customerId) return null;
  assertUuid(customerId, 'customerId');

  const res = await tx.execute(sql`
    SELECT
      id,
      full_name,
      personal_discount_pct::text AS personal_discount_pct,
      is_active,
      archived_at,
      merged_into_customer_id
    FROM customers
    WHERE id = ${customerId}::uuid
    LIMIT 1
  `);
  const row = normalizeRows<ValidatedCustomerRow>(res)[0];
  if (!row) {
    throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Покупатель не найден.', { customerId });
  }
  if (row.merged_into_customer_id) {
    throw new AppError(
      409,
      'CUSTOMER_MERGED',
      'Покупатель был объединён с другой карточкой. Выберите актуального покупателя.',
      { customerId, mergedIntoCustomerId: row.merged_into_customer_id },
    );
  }
  if (!row.is_active || row.archived_at) {
    throw new AppError(
      409,
      'CUSTOMER_ARCHIVED',
      'Покупатель находится в архиве и не может быть выбран для новой продажи.',
      { customerId },
    );
  }
  return row;
}

interface ValidatedProductRow {
  id: string;
  name: string;
  sku: string | null;
  product_kind: string;
  retail_price: string | null;
  is_active: boolean;
  is_deleted_externally: boolean;
}

async function loadAndValidateSaleProductsInTx(
  tx: DbExecutor,
  productIds: string[],
): Promise<Map<string, ValidatedProductRow>> {
  const uniqueIds = Array.from(new Set(productIds));
  if (uniqueIds.length === 0) return new Map();

  for (const id of uniqueIds) {
    assertUuid(id, 'productId');
  }

  const res = await tx.execute(sql`
    SELECT
      id,
      name,
      sku,
      product_kind,
      retail_price::text AS retail_price,
      is_active,
      is_deleted_externally
    FROM products
    WHERE id IN (${sql.join(
      uniqueIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
  `);
  const rows = normalizeRows<ValidatedProductRow>(res);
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
        `Товар «${prod.name}» является шаблонным родителем (parent_template). Выберите конкретный вариант SKU.`,
        { productId: prod.id },
      );
    }
  }

  return byId;
}

interface PreparedSaleLine {
  productId: string;
  productNameSnapshot: string;
  skuSnapshot: string | null;
  qty: string;
  baseUnitPrice: string;
  unitPrice: string;
  discountPercent: string;
  discountAmount: string;
  grossLineTotal: string;
  lineTotal: string;
  priceOverrideReason: string | null;
  note: string | null;
  requiresPriceOverride: boolean;
  overrideReasons: string[];
}

function prepareSaleLinesAndTotals(params: {
  actor: SalesActorContext;
  items: SaleLineInput[];
  productsById: Map<string, ValidatedProductRow>;
  customerPersonalDiscountPct: string | null;
  documentDiscountAmount?: string | null;
  documentDiscountReason?: string | null;
}): {
  lines: PreparedSaleLine[];
  totals: ReturnType<typeof computeSaleTotals>;
  hasAnyOverride: boolean;
} {
  const canOverride = params.actor.permissions.includes('sales.price_override');
  const lines: PreparedSaleLine[] = [];
  let hasAnyOverride = false;

  for (const inputLine of params.items) {
    const prod = params.productsById.get(inputLine.productId);
    if (!prod) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.', {
        productId: inputLine.productId,
      });
    }

    let pricing;
    try {
      pricing = computeSaleLinePricing({
        qty: inputLine.qty,
        catalogRetailPrice: prod.retail_price,
        manualUnitPrice: inputLine.unitPrice ?? null,
        discountPercent: inputLine.discountPercent ?? null,
        customerPersonalDiscountPct: params.customerPersonalDiscountPct,
        priceOverrideReason: inputLine.priceOverrideReason ?? null,
      });
    } catch (err) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        err instanceof Error ? err.message : 'Некорректные параметры цены или скидки строки.',
        { productId: inputLine.productId },
      );
    }

    if (pricing.requiresPriceOverride) {
      hasAnyOverride = true;
      if (!canOverride) {
        throw new AppError(
          403,
          'PRICE_OVERRIDE_FORBIDDEN',
          `Недостаточно прав (sales.price_override) для ручного изменения цены или произвольной скидки по товару «${prod.name}».`,
          {
            requiredPermission: 'sales.price_override',
            productId: prod.id,
            reasons: pricing.overrideReasons,
          },
        );
      }
      const reason = inputLine.priceOverrideReason?.trim() ?? '';
      if (!reason && pricing.overrideReasons.includes('manual_unit_price')) {
        throw new AppError(
          400,
          'PRICE_OVERRIDE_REASON_REQUIRED',
          `Укажите причину ручного изменения цены для товара «${prod.name}».`,
          { productId: prod.id },
        );
      }
    }

    lines.push({
      productId: prod.id,
      productNameSnapshot: prod.name,
      skuSnapshot: prod.sku,
      qty: pricing.qty,
      baseUnitPrice: pricing.baseUnitPrice,
      unitPrice: pricing.unitPrice,
      discountPercent: pricing.discountPercent,
      discountAmount: pricing.discountAmount,
      grossLineTotal: pricing.grossLineTotal,
      lineTotal: pricing.lineTotal,
      priceOverrideReason: inputLine.priceOverrideReason?.trim() || null,
      note: inputLine.note?.trim() || null,
      requiresPriceOverride: pricing.requiresPriceOverride,
      overrideReasons: pricing.overrideReasons,
    });
  }

  const docDiscRaw = params.documentDiscountAmount?.trim() ?? '';
  const hasDocDiscount =
    docDiscRaw !== '' && parseScaledDecimal(docDiscRaw, 2, 'documentDiscountAmount') > 0n;
  if (hasDocDiscount) {
    hasAnyOverride = true;
    if (!canOverride) {
      throw new AppError(
        403,
        'PRICE_OVERRIDE_FORBIDDEN',
        'Недостаточно прав (sales.price_override) для произвольной скидки на документ.',
        { requiredPermission: 'sales.price_override', reason: 'document_discount' },
      );
    }
    if (!params.documentDiscountReason?.trim()) {
      throw new AppError(
        400,
        'PRICE_OVERRIDE_REASON_REQUIRED',
        'Укажите причину произвольной скидки на документ.',
      );
    }
  }

  let totals;
  try {
    totals = computeSaleTotals(lines, hasDocDiscount ? docDiscRaw : '0.00');
  } catch (err) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      err instanceof Error ? err.message : 'Ошибка расчёта итоговой суммы продажи.',
    );
  }

  return { lines, totals, hasAnyOverride };
}

interface LockedBalanceRow {
  id: string;
  warehouse_id: string;
  product_id: string;
  physical_qty: string;
  ledger_qty: string;
  external_sync_status: string;
}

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

    const res = await tx.execute(sql`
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
    const row = normalizeRows<LockedBalanceRow>(res)[0];
    if (row) {
      locked.set(`${pair.warehouseId}::${pair.productId}`, row);
    }
  }
  return locked;
}

/* -------------------------------------------------------------------------- */
/* Read Services                                                              */
/* -------------------------------------------------------------------------- */

export async function getSalesSummaryService(
  actor: SalesActorContext,
  filter: SalesSummaryQueryInput = {},
): Promise<SalesSummaryResponse> {
  assertPermission(actor, 'sales.read');
  const raw = await getSalesSummaryRepo(filter);
  return {
    ...raw,
    costVisible: canViewCostPrices(actor.permissions),
    canWrite: actor.permissions.includes('sales.write'),
    canPost: actor.permissions.includes('sales.post'),
    canCancel: actor.permissions.includes('sales.cancel'),
    canOverridePrice: actor.permissions.includes('sales.price_override'),
  };
}

export async function listSalesService(
  actor: SalesActorContext,
  query: SalesListQueryInput,
): Promise<SalesListResponse> {
  assertPermission(actor, 'sales.read');
  const costVisible = canViewCostPrices(actor.permissions);
  const { items, total } = await listSalesRepo(query);
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25));

  return {
    items: costVisible
      ? items
      : items.map((item) => ({
          ...item,
          totalCost: null,
          costCompleteness: null,
        })),
    pagination: {
      page,
      pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / pageSize) : 0,
    },
    costVisible,
  };
}

export async function getSaleDetailService(
  actor: SalesActorContext,
  saleId: string,
): Promise<SaleDetailDto> {
  assertPermission(actor, 'sales.read');
  assertUuid(saleId, 'saleId');
  const raw = await getSaleDetailRepo(saleId);
  if (!raw) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Продажа не найдена.', { saleId });
  }
  return maskSaleDetail(raw, actor.permissions);
}

export async function listSalesWarehousesService(actor: SalesActorContext) {
  assertPermission(actor, 'sales.read');
  return listWarehousesRepo();
}

export async function searchSalesProductsService(
  actor: SalesActorContext,
  params: { q: string; warehouseId?: string; limit: number },
): Promise<SalesProductSearchItemDto[]> {
  assertPermission(actor, 'sales.read');
  if (params.warehouseId) {
    assertUuid(params.warehouseId, 'warehouseId');
  }
  return searchSalesProductsRepo(params);
}

export async function searchSalesCustomersService(
  actor: SalesActorContext,
  params: { q: string; limit: number },
): Promise<SalesCustomerSearchItemDto[]> {
  assertPermission(actor, 'sales.read');
  const items = await searchSalesCustomersRepo(params);
  const canViewContacts = actor.permissions.includes('customers.read');
  if (canViewContacts) return items;
  return items.map((c) => ({ ...c, phone: null, email: null }));
}

/* -------------------------------------------------------------------------- */
/* Write & Lifecycle Services                                                 */
/* -------------------------------------------------------------------------- */

export async function createSaleDraftService(
  actor: SalesActorContext,
  input: CreateSaleInput,
): Promise<{ sale: SaleDetailDto; idempotentReplay: boolean }> {
  assertPermission(actor, 'sales.write');

  // Check idempotency key early to return cleanly without consuming sequence numbers
  if (input.idempotencyKey) {
    const existing = await withTransaction(async (tx) => {
      const res = await tx.execute(sql`
        SELECT id FROM sales WHERE idempotency_key = ${input.idempotencyKey!} LIMIT 1
      `);
      return normalizeRows<{ id: string }>(res)[0] ?? null;
    });
    if (existing) {
      const detail = await getSaleDetailService(actor, existing.id);
      return { sale: detail, idempotentReplay: true };
    }
  }

  let saleId: string;
  let idempotentReplay = false;

  try {
    saleId = await withTransaction(async (tx) => {
      await assertActiveWarehouseInTx(tx, input.warehouseId);
      const customer = await assertActiveCustomerInTx(tx, input.customerId ?? null);
      const productsById = await loadAndValidateSaleProductsInTx(
        tx,
        input.items.map((i) => i.productId),
      );

      const { lines, totals, hasAnyOverride } = prepareSaleLinesAndTotals({
        actor,
        items: input.items,
        productsById,
        customerPersonalDiscountPct: customer?.personal_discount_pct ?? null,
        documentDiscountAmount: input.documentDiscountAmount ?? null,
        documentDiscountReason: input.documentDiscountReason ?? null,
      });

      const seq = await allocateNextDocumentNumber(tx, 'sale');
      const isPreCutoverTest = await resolveIsPreCutoverTestInTx(tx);
      const soldAtIso = input.soldAt ? new Date(input.soldAt).toISOString() : new Date().toISOString();

      const headerRes = await tx.execute(sql`
        INSERT INTO sales (
          sale_number,
          channel,
          warehouse_id,
          customer_id,
          status,
          sold_at,
          subtotal_amount,
          discount_amount,
          total_amount,
          total_cost,
          cost_completeness,
          payment_method_summary,
          external_reflection_status,
          note,
          source,
          actor_user_id,
          is_pre_cutover_test,
          idempotency_key,
          version
        )
        VALUES (
          ${seq.documentNumber},
          ${input.channel ?? 'retail_pos'},
          ${input.warehouseId}::uuid,
          ${customer ? sql`${customer.id}::uuid` : sql`NULL`},
          'draft',
          ${soldAtIso}::timestamptz,
          ${totals.subtotalAmount}::numeric(14,2),
          ${totals.totalDiscountAmount}::numeric(14,2),
          ${totals.totalAmount}::numeric(14,2),
          NULL,
          'missing',
          ${input.paymentMethodSummary ?? null},
          'not_applicable',
          ${input.note?.trim() || null},
          'erp',
          ${actor.userId}::uuid,
          ${isPreCutoverTest},
          ${input.idempotencyKey ?? null},
          1
        )
        RETURNING id
      `);
      const insertedHeader = normalizeRows<{ id: string }>(headerRes)[0];
      if (!insertedHeader) {
        throw new AppError(500, 'SALE_CREATE_FAILED', 'Не удалось создать черновик продажи.');
      }

      for (const line of lines) {
        await tx.execute(sql`
          INSERT INTO sale_items (
            sale_id,
            product_id,
            product_name_snapshot,
            sku_snapshot,
            qty,
            unit_price,
            base_unit_price,
            discount_percent,
            discount_amount,
            line_total,
            unit_cost,
            cost_source,
            price_override_reason,
            note
          )
          VALUES (
            ${insertedHeader.id}::uuid,
            ${line.productId}::uuid,
            ${line.productNameSnapshot},
            ${line.skuSnapshot},
            ${line.qty}::numeric(14,3),
            ${line.unitPrice}::numeric(14,2),
            ${line.baseUnitPrice}::numeric(14,2),
            ${line.discountPercent}::numeric(5,2),
            ${line.discountAmount}::numeric(14,2),
            ${line.lineTotal}::numeric(14,2),
            NULL,
            'unknown',
            ${line.priceOverrideReason},
            ${line.note}
          )
        `);
      }

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource ?? 'api',
          action: 'sale.created',
          entityType: 'sale',
          entityId: insertedHeader.id,
          newValues: {
            saleNumber: seq.documentNumber,
            channel: input.channel ?? 'retail_pos',
            warehouseId: input.warehouseId,
            customerId: customer?.id ?? null,
            itemsCount: lines.length,
            subtotalAmount: totals.subtotalAmount,
            discountAmount: totals.totalDiscountAmount,
            totalAmount: totals.totalAmount,
            usedPriceOverride: hasAnyOverride,
            ...(input.documentDiscountReason ? { documentDiscountReason: input.documentDiscountReason.trim() } : {}),
            version: 1,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return insertedHeader.id;
    });
  } catch (error) {
    const pg = extractPgErrorDetails(error);
    if (pg.code === '23505' && pg.constraint === 'uq_sales_idempotency_key' && input.idempotencyKey) {
      const existing = await withTransaction(async (tx) => {
        const res = await tx.execute(sql`
          SELECT id FROM sales WHERE idempotency_key = ${input.idempotencyKey!} LIMIT 1
        `);
        return normalizeRows<{ id: string }>(res)[0] ?? null;
      });
      if (existing) {
        saleId = existing.id;
        idempotentReplay = true;
      } else {
        throw error;
      }
    } else {
      throw error;
    }
  }

  const sale = await getSaleDetailService(actor, saleId);
  return { sale, idempotentReplay };
}

export async function updateSaleDraftService(
  actor: SalesActorContext,
  saleId: string,
  input: UpdateSaleInput,
): Promise<SaleDetailDto> {
  assertPermission(actor, 'sales.write');
  assertUuid(saleId, 'saleId');

  await withTransaction(async (tx) => {
    const lockRes = await tx.execute(sql`
      SELECT
        id,
        sale_number,
        warehouse_id,
        customer_id,
        channel,
        status,
        source,
        sold_at,
        payment_method_summary,
        note,
        version
      FROM sales
      WHERE id = ${saleId}::uuid
      FOR UPDATE
    `);
    const current = normalizeRows<{
      id: string;
      sale_number: string;
      warehouse_id: string;
      customer_id: string | null;
      channel: string;
      status: string;
      source: string;
      sold_at: Date | string;
      payment_method_summary: string | null;
      note: string | null;
      version: number;
    }>(lockRes)[0];

    if (!current) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Продажа не найдена.', { saleId });
    }
    if (current.source !== 'erp') {
      throw new AppError(
        409,
        'HISTORICAL_DOCUMENT_IMMUTABLE',
        'Исторические продажи CloudShop защищены от редактирования.',
        { saleId, source: current.source },
      );
    }
    if (current.status !== 'draft' && current.status !== 'pending_review') {
      throw new AppError(
        409,
        'DOCUMENT_NOT_EDITABLE',
        'Редактировать можно только черновик или продажу на проверке.',
        { saleId, status: current.status },
      );
    }
    assertExpectedDocumentVersion(Number(current.version), input.expectedVersion, 'sale', current.id);

    const nextWarehouseId = input.warehouseId ?? current.warehouse_id;
    await assertActiveWarehouseInTx(tx, nextWarehouseId);

    const nextCustomerId =
      input.customerId === undefined ? current.customer_id : input.customerId;
    const customer = await assertActiveCustomerInTx(tx, nextCustomerId);

    let effectiveItems: SaleLineInput[];
    if (input.items) {
      effectiveItems = input.items;
    } else {
      const existingItemsRes = await tx.execute(sql`
        SELECT
          product_id,
          qty::text AS qty,
          unit_price::text AS unit_price,
          discount_percent::text AS discount_percent,
          price_override_reason,
          note
        FROM sale_items
        WHERE sale_id = ${saleId}::uuid
        ORDER BY id ASC
      `);
      effectiveItems = normalizeRows<Record<string, unknown>>(existingItemsRes).map((r) => ({
        productId: String(r['product_id']),
        qty: String(r['qty']),
        unitPrice: r['unit_price'] !== null ? String(r['unit_price']) : null,
        discountPercent: r['discount_percent'] !== null ? String(r['discount_percent']) : null,
        priceOverrideReason: r['price_override_reason'] ? String(r['price_override_reason']) : null,
        note: r['note'] ? String(r['note']) : null,
      }));
    }

    const productsById = await loadAndValidateSaleProductsInTx(
      tx,
      effectiveItems.map((i) => i.productId),
    );

    const { lines, totals, hasAnyOverride } = prepareSaleLinesAndTotals({
      actor,
      items: effectiveItems,
      productsById,
      customerPersonalDiscountPct: customer?.personal_discount_pct ?? null,
      documentDiscountAmount: input.documentDiscountAmount ?? null,
      documentDiscountReason: input.documentDiscountReason ?? null,
    });

    const nextChannel = input.channel ?? current.channel;
    const nextPayment =
      input.paymentMethodSummary === undefined
        ? current.payment_method_summary
        : input.paymentMethodSummary;
    const nextNote = input.note === undefined ? current.note : input.note?.trim() || null;
    const nextSoldAtIso = input.soldAt
      ? new Date(input.soldAt).toISOString()
      : new Date(current.sold_at).toISOString();

    await tx.execute(sql`DELETE FROM sale_items WHERE sale_id = ${saleId}::uuid`);

    for (const line of lines) {
      await tx.execute(sql`
        INSERT INTO sale_items (
          sale_id,
          product_id,
          product_name_snapshot,
          sku_snapshot,
          qty,
          unit_price,
          base_unit_price,
          discount_percent,
          discount_amount,
          line_total,
          unit_cost,
          cost_source,
          price_override_reason,
          note
        )
        VALUES (
          ${saleId}::uuid,
          ${line.productId}::uuid,
          ${line.productNameSnapshot},
          ${line.skuSnapshot},
          ${line.qty}::numeric(14,3),
          ${line.unitPrice}::numeric(14,2),
          ${line.baseUnitPrice}::numeric(14,2),
          ${line.discountPercent}::numeric(5,2),
          ${line.discountAmount}::numeric(14,2),
          ${line.lineTotal}::numeric(14,2),
          NULL,
          'unknown',
          ${line.priceOverrideReason},
          ${line.note}
        )
      `);
    }

    await tx.execute(sql`
      UPDATE sales
      SET
        warehouse_id = ${nextWarehouseId}::uuid,
        customer_id = ${customer ? sql`${customer.id}::uuid` : sql`NULL`},
        channel = ${nextChannel},
        sold_at = ${nextSoldAtIso}::timestamptz,
        payment_method_summary = ${nextPayment},
        subtotal_amount = ${totals.subtotalAmount}::numeric(14,2),
        discount_amount = ${totals.totalDiscountAmount}::numeric(14,2),
        total_amount = ${totals.totalAmount}::numeric(14,2),
        note = ${nextNote},
        version = version + 1,
        updated_at = now()
      WHERE id = ${saleId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'sale.updated',
        entityType: 'sale',
        entityId: saleId,
        oldValues: {
          version: Number(current.version),
          warehouseId: current.warehouse_id,
          customerId: current.customer_id,
        },
        newValues: {
          version: Number(current.version) + 1,
          warehouseId: nextWarehouseId,
          customerId: customer?.id ?? null,
          itemsCount: lines.length,
          subtotalAmount: totals.subtotalAmount,
          discountAmount: totals.totalDiscountAmount,
          totalAmount: totals.totalAmount,
          usedPriceOverride: hasAnyOverride,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getSaleDetailService(actor, saleId);
}

export async function copySaleService(
  actor: SalesActorContext,
  sourceSaleId: string,
): Promise<SaleDetailDto> {
  assertPermission(actor, 'sales.write');
  assertUuid(sourceSaleId, 'saleId');
  const canOverride = actor.permissions.includes('sales.price_override');

  const newSaleId = await withTransaction(async (tx) => {
    const srcRes = await tx.execute(sql`
      SELECT id, warehouse_id, customer_id, channel, payment_method_summary, note
      FROM sales
      WHERE id = ${sourceSaleId}::uuid
      LIMIT 1
    `);
    const src = normalizeRows<{
      id: string;
      warehouse_id: string;
      customer_id: string | null;
      channel: string;
      payment_method_summary: string | null;
      note: string | null;
    }>(srcRes)[0];
    if (!src) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Исходная продажа не найдена.', {
        saleId: sourceSaleId,
      });
    }

    await assertActiveWarehouseInTx(tx, src.warehouse_id);

    // If source customer is archived or merged, omit silently so user can pick an active one
    let validCustomer: ValidatedCustomerRow | null = null;
    if (src.customer_id) {
      const cRes = await tx.execute(sql`
        SELECT id, full_name, personal_discount_pct::text AS personal_discount_pct,
               is_active, archived_at, merged_into_customer_id
        FROM customers
        WHERE id = ${src.customer_id}::uuid
        LIMIT 1
      `);
      const c = normalizeRows<ValidatedCustomerRow>(cRes)[0];
      if (c && c.is_active && !c.archived_at && !c.merged_into_customer_id) {
        validCustomer = c;
      }
    }

    const srcItemsRes = await tx.execute(sql`
      SELECT
        si.product_id,
        si.qty::text AS qty,
        si.unit_price::text AS unit_price,
        si.discount_percent::text AS discount_percent,
        si.price_override_reason,
        si.note
      FROM sale_items si
      WHERE si.sale_id = ${sourceSaleId}::uuid
        AND si.product_id IS NOT NULL
      ORDER BY si.id ASC
    `);
    const srcItems = normalizeRows<Record<string, unknown>>(srcItemsRes);
    if (srcItems.length === 0) {
      throw new AppError(
        409,
        'SALE_EMPTY_ITEMS',
        'Невозможно скопировать продажу без товарных позиций.',
      );
    }

    const productsById = await loadAndValidateSaleProductsInTx(
      tx,
      srcItems.map((i) => String(i['product_id'])),
    );

    const lineInputs: SaleLineInput[] = srcItems.map((r) => ({
      productId: String(r['product_id']),
      qty: String(r['qty']),
      unitPrice: canOverride && r['unit_price'] !== null ? String(r['unit_price']) : null,
      discountPercent:
        canOverride && r['discount_percent'] !== null ? String(r['discount_percent']) : null,
      priceOverrideReason:
        canOverride && r['price_override_reason']
          ? String(r['price_override_reason'])
          : canOverride
            ? 'Копия исходного документа'
            : null,
      note: r['note'] ? String(r['note']) : null,
    }));

    const { lines, totals } = prepareSaleLinesAndTotals({
      actor,
      items: lineInputs,
      productsById,
      customerPersonalDiscountPct: validCustomer?.personal_discount_pct ?? null,
    });

    const seq = await allocateNextDocumentNumber(tx, 'sale');
    const isPreCutoverTest = await resolveIsPreCutoverTestInTx(tx);

    const insertedRes = await tx.execute(sql`
      INSERT INTO sales (
        sale_number,
        channel,
        warehouse_id,
        customer_id,
        status,
        sold_at,
        subtotal_amount,
        discount_amount,
        total_amount,
        total_cost,
        cost_completeness,
        payment_method_summary,
        external_reflection_status,
        note,
        source,
        actor_user_id,
        is_pre_cutover_test,
        copied_from_id,
        version
      )
      VALUES (
        ${seq.documentNumber},
        ${src.channel},
        ${src.warehouse_id}::uuid,
        ${validCustomer ? sql`${validCustomer.id}::uuid` : sql`NULL`},
        'draft',
        now(),
        ${totals.subtotalAmount}::numeric(14,2),
        ${totals.totalDiscountAmount}::numeric(14,2),
        ${totals.totalAmount}::numeric(14,2),
        NULL,
        'missing',
        ${src.payment_method_summary},
        'not_applicable',
        ${src.note},
        'erp',
        ${actor.userId}::uuid,
        ${isPreCutoverTest},
        ${src.id}::uuid,
        1
      )
      RETURNING id
    `);
    const created = normalizeRows<{ id: string }>(insertedRes)[0];
    if (!created) {
      throw new AppError(500, 'SALE_CREATE_FAILED', 'Не удалось скопировать продажу.');
    }

    for (const line of lines) {
      await tx.execute(sql`
        INSERT INTO sale_items (
          sale_id,
          product_id,
          product_name_snapshot,
          sku_snapshot,
          qty,
          unit_price,
          base_unit_price,
          discount_percent,
          discount_amount,
          line_total,
          unit_cost,
          cost_source,
          price_override_reason,
          note
        )
        VALUES (
          ${created.id}::uuid,
          ${line.productId}::uuid,
          ${line.productNameSnapshot},
          ${line.skuSnapshot},
          ${line.qty}::numeric(14,3),
          ${line.unitPrice}::numeric(14,2),
          ${line.baseUnitPrice}::numeric(14,2),
          ${line.discountPercent}::numeric(5,2),
          ${line.discountAmount}::numeric(14,2),
          ${line.lineTotal}::numeric(14,2),
          NULL,
          'unknown',
          ${line.priceOverrideReason},
          ${line.note}
        )
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'sale.copied',
        entityType: 'sale',
        entityId: created.id,
        newValues: {
          saleNumber: seq.documentNumber,
          copiedFromId: src.id,
          totalAmount: totals.totalAmount,
          itemsCount: lines.length,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return created.id;
  });

  return getSaleDetailService(actor, newSaleId);
}

export async function submitSaleForReviewService(
  actor: SalesActorContext,
  saleId: string,
  input: SaleLifecycleActionInput = {},
): Promise<SaleDetailDto> {
  assertPermission(actor, 'sales.write');
  await withTransaction((tx) =>
    submitErpDocumentForReviewInTx(tx, {
      docType: 'sale',
      documentId: saleId,
      expectedVersion: input.expectedVersion,
      note: input.note,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    }),
  );
  return getSaleDetailService(actor, saleId);
}

export async function returnSaleToDraftService(
  actor: SalesActorContext,
  saleId: string,
  input: SaleLifecycleActionInput = {},
): Promise<SaleDetailDto> {
  assertPermission(actor, 'sales.write');
  await withTransaction((tx) =>
    returnErpDocumentToDraftInTx(tx, {
      docType: 'sale',
      documentId: saleId,
      expectedVersion: input.expectedVersion,
      note: input.note,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    }),
  );
  return getSaleDetailService(actor, saleId);
}

/**
 * Atomically posts an ERP sale (`draft | pending_review -> posted`):
 * - Locks sale header FOR UPDATE (guards BR-038 double-posting & optimistic version lock)
 * - Supports idempotent replay when matching `idempotencyKey` on an already posted sale
 * - Locks inventory_balances in sorted `(warehouse_id, product_id)` order
 * - Checks BR-022 non-blocking negative stock: returns HTTP 409 NEGATIVE_STOCK_CONFIRMATION_REQUIRED
 *   with exact shortages unless `confirmNegativeStock: true`
 * - Writes outbound `stock_movements` (`movement_type = 'sale'`, `qty_delta = -qty`, `source = 'erp'`)
 * - Consumes FIFO layers (`consumeFifoCostLayersInTx`) and records shortages in `inventory_negative_stock_queue`
 * - Updates `inventory_balances.physical_qty` & `ledger_qty`
 * - Updates `sale_items` (`unit_cost`, `cost_source`) and `sales` (`total_cost`, `cost_completeness`, `posted_at`)
 * - Never writes fake `0.00` when FIFO cost is missing (`total_cost = NULL`, `BR-033`)
 */
export async function postSaleService(
  actor: SalesActorContext,
  saleId: string,
  input: PostSaleInput = {},
): Promise<PostSaleResponse> {
  assertPermission(actor, 'sales.post');
  assertUuid(saleId, 'saleId');

  const outcome = await withTransaction(async (tx) => {
    const lockRes = await tx.execute(sql`
      SELECT
        id,
        sale_number,
        warehouse_id,
        customer_id,
        status,
        source,
        sold_at,
        subtotal_amount::text AS subtotal_amount,
        discount_amount::text AS discount_amount,
        total_amount::text AS total_amount,
        is_pre_cutover_test,
        idempotency_key,
        version
      FROM sales
      WHERE id = ${saleId}::uuid
      FOR UPDATE
    `);
    const header = normalizeRows<{
      id: string;
      sale_number: string;
      warehouse_id: string;
      customer_id: string | null;
      status: string;
      source: string;
      sold_at: Date | string;
      subtotal_amount: string;
      discount_amount: string;
      total_amount: string;
      is_pre_cutover_test: boolean;
      idempotency_key: string | null;
      version: number;
    }>(lockRes)[0];

    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Продажа не найдена.', { saleId });
    }
    if (header.source !== 'erp') {
      throw new AppError(
        409,
        'HISTORICAL_DOCUMENT_IMMUTABLE',
        'Исторические продажи CloudShop нельзя проводить повторно.',
        { saleId, source: header.source },
      );
    }

    // Idempotent replay for already-posted sale with matching key
    if (
      header.status === 'posted' &&
      input.idempotencyKey &&
      header.idempotency_key &&
      input.idempotencyKey === header.idempotency_key
    ) {
      return { idempotentReplay: true, negativeStockConfirmed: false, shortagesCount: 0 };
    }

    if (header.status === 'posted') {
      throw new AppError(
        409,
        'DOCUMENT_ALREADY_POSTED',
        'Продажа уже проведена. Повторное проведение запрещено.',
        { saleId, status: header.status },
      );
    }
    if (header.status === 'cancelled') {
      throw new AppError(
        409,
        'DOCUMENT_ALREADY_CANCELLED',
        'Отменённая продажа не может быть проведена.',
        { saleId, status: header.status },
      );
    }
    assertExpectedDocumentVersion(Number(header.version), input.expectedVersion, 'sale', header.id);

    await assertActiveWarehouseInTx(tx, header.warehouse_id);

    const itemsRes = await tx.execute(sql`
      SELECT
        si.id,
        si.product_id,
        si.product_name_snapshot,
        si.sku_snapshot,
        si.qty::text AS qty,
        si.unit_price::text AS unit_price,
        si.line_total::text AS line_total
      FROM sale_items si
      WHERE si.sale_id = ${saleId}::uuid
      ORDER BY si.product_id ASC, si.id ASC
    `);
    const lines = normalizeRows<{
      id: string;
      product_id: string | null;
      product_name_snapshot: string;
      sku_snapshot: string | null;
      qty: string;
      unit_price: string;
      line_total: string;
    }>(itemsRes);

    if (lines.length === 0) {
      throw new AppError(
        409,
        'SALE_EMPTY_ITEMS',
        'Невозможно провести продажу без товарных позиций.',
      );
    }

    const productIds: string[] = [];
    for (const line of lines) {
      if (!line.product_id) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `В строке «${line.product_name_snapshot}» отсутствует привязка к товару каталога.`,
        );
      }
      productIds.push(line.product_id);
    }
    await loadAndValidateSaleProductsInTx(tx, productIds);

    // Ensure & lock balances deterministically
    const balances = await ensureAndLockBalancesInTx(
      tx,
      productIds.map((productId) => ({ warehouseId: header.warehouse_id, productId })),
    );

    // Aggregate requested outbound qty per product (supports multiple lines with the same SKU)
    const outgoingByProduct = new Map<
      string,
      { qtyMilli: bigint; name: string; sku: string | null }
    >();
    for (const line of lines) {
      const pid = line.product_id!;
      const qtyMilli = parseScaledDecimal(line.qty, 3, 'qty');
      const existing = outgoingByProduct.get(pid);
      if (existing) {
        existing.qtyMilli += qtyMilli;
      } else {
        outgoingByProduct.set(pid, {
          qtyMilli,
          name: line.product_name_snapshot,
          sku: line.sku_snapshot,
        });
      }
    }

    // BR-022 shortage check
    const shortages: SaleNegativeStockWarningDto[] = [];
    for (const [productId, reqInfo] of outgoingByProduct.entries()) {
      const bal = balances.get(`${header.warehouse_id}::${productId}`);
      const isUnknownStock = bal ? bal.external_sync_status !== 'ok' : false;
      const currentMilli = bal
        ? parseScaledDecimal(bal.physical_qty, 3, 'physical_qty')
        : 0n;
      const projectedMilli = currentMilli - reqInfo.qtyMilli;
      if (projectedMilli < 0n || isUnknownStock) {
        shortages.push({
          productId,
          productName: reqInfo.name,
          sku: reqInfo.sku,
          currentPhysicalQty: isUnknownStock ? null : formatScaledDecimal(currentMilli, 3),
          requestedQty: formatScaledDecimal(reqInfo.qtyMilli, 3),
          projectedQty: formatScaledDecimal(projectedMilli, 3),
          isUnknownStock,
        });
      }
    }

    if (shortages.length > 0 && !input.confirmNegativeStock) {
      throw new AppError(
        409,
        'NEGATIVE_STOCK_CONFIRMATION_REQUIRED',
        'Недостаточно остатка на складе (или остаток неизвестен). Подтвердите проведение в минус (BR-022).',
        { shortages },
      );
    }

    const postedAt = new Date();
    const occurredAt = new Date(header.sold_at);
    const occurredAtIso = occurredAt.toISOString();

    let totalRequestedMilli = 0n;
    let totalKnownCostMilli = 0n;
    let totalAllocatedCostCents = 0n;

    for (const line of lines) {
      const productId = line.product_id!;
      const qtyMilli = parseScaledDecimal(line.qty, 3, 'qty');
      const qtyStr = formatScaledDecimal(qtyMilli, 3);
      totalRequestedMilli += qtyMilli;

      // 1. Insert outbound stock movement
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
          ${productId}::uuid,
          'sale',
          -(${qtyStr}::numeric(14,3)),
          NULL,
          'unknown',
          ${line.unit_price}::numeric(14,2),
          ${occurredAtIso}::timestamptz,
          'sale',
          ${header.id}::uuid,
          ${line.id}::uuid,
          'erp',
          FALSE,
          NULL,
          ${header.is_pre_cutover_test},
          ${actor.userId}::uuid
        )
        RETURNING id
      `);
      const movRow = normalizeRows<{ id: string }>(movRes)[0];
      if (!movRow) {
        throw new AppError(500, 'STOCK_MOVEMENT_FAILED', 'Не удалось записать складское списание.');
      }

      // 2. Consume FIFO cost layers (and enqueue BR-022 shortage if needed)
      const fifo = await consumeFifoCostLayersInTx(tx, {
        warehouseId: header.warehouse_id,
        productId,
        outflowMovementId: movRow.id,
        documentType: 'sale',
        documentId: header.id,
        documentItemId: line.id,
        occurredAt,
        qty: qtyStr,
        isPreCutoverTest: header.is_pre_cutover_test,
      });

      const lineCostSource = fifo.weightedUnitCost !== null ? 'erp_calculated' : 'unknown';

      // Note: stock_movements is immutable by trigger after INSERT, so cost_source/unit_cost on
      // sale_items stores authoritative FIFO cost while stock_movements keeps the outflow record
      // and inventory_cost_allocations links each movement to exact cost layers.
      await tx.execute(sql`
        UPDATE sale_items
        SET
          unit_cost = ${fifo.weightedUnitCost !== null ? sql`${fifo.weightedUnitCost}::numeric(14,2)` : sql`NULL`},
          cost_source = ${lineCostSource}
        WHERE id = ${line.id}::uuid
      `);

      // Update inventory_balances atomically
      await tx.execute(sql`
        UPDATE inventory_balances
        SET
          physical_qty = physical_qty - (${qtyStr}::numeric(14,3)),
          ledger_qty = ledger_qty - (${qtyStr}::numeric(14,3)),
          updated_at = now()
        WHERE warehouse_id = ${header.warehouse_id}::uuid
          AND product_id = ${productId}::uuid
      `);

      for (const alloc of fifo.allocations) {
        if (alloc.unitCost !== null && alloc.totalCost !== null) {
          const allocMilli = parseScaledDecimal(alloc.allocatedQty, 3, 'allocatedQty');
          const allocCents = parseScaledDecimal(alloc.totalCost, 2, 'totalCost');
          totalKnownCostMilli += allocMilli;
          totalAllocatedCostCents += allocCents;
        }
      }
    }

    const costCompleteness = classifyCostCompleteness(totalRequestedMilli, totalKnownCostMilli);
    const totalCostSql =
      costCompleteness === 'missing'
        ? sql`NULL`
        : sql`${formatScaledDecimal(totalAllocatedCostCents, 2)}::numeric(14,2)`;

    await tx.execute(sql`
      UPDATE sales
      SET
        total_cost = ${totalCostSql},
        cost_completeness = ${costCompleteness}
      WHERE id = ${header.id}::uuid
    `);

    if (shortages.length > 0 && input.confirmNegativeStock) {
      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource ?? 'api',
          action: 'sales.negative_stock_confirmed',
          entityType: 'sale',
          entityId: header.id,
          newValues: {
            saleNumber: header.sale_number,
            shortagesCount: shortages.length,
            shortages,
            reason: input.negativeStockReason?.trim() || null,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );
    }

    await markErpDocumentPostedInTx(tx, {
      docType: 'sale',
      documentId: header.id,
      expectedVersion: Number(header.version),
      postedAt,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    });

    return {
      idempotentReplay: false,
      negativeStockConfirmed: shortages.length > 0 && Boolean(input.confirmNegativeStock),
      shortagesCount: shortages.length,
    };
  });

  const sale = await getSaleDetailService(actor, saleId);
  return {
    sale,
    idempotentReplay: outcome.idempotentReplay,
    negativeStockConfirmed: outcome.negativeStockConfirmed,
    shortagesCount: outcome.shortagesCount,
  };
}

/**
 * Cancels an ERP sale (`draft | pending_review | posted -> cancelled`).
 * - Blocks cancelling historical CloudShop sales (`409 HISTORICAL_DOCUMENT_IMMUTABLE`).
 * - Blocks cancelling a posted sale with non-cancelled returns (`409 SALE_HAS_ACTIVE_RETURNS`).
 * - Reverses all stock movements (`is_reversal = TRUE`) and restores `inventory_balances`.
 * - Reverses FIFO allocations and re-settles open BR-022 negative-stock queue entries (Invariant 5.1).
 * - Never alters historical `sale_items.unit_cost` (`BR-033`).
 */
export async function cancelSaleService(
  actor: SalesActorContext,
  saleId: string,
  input: CancelSaleInput,
): Promise<SaleDetailDto> {
  assertUuid(saleId, 'saleId');

  await withTransaction(async (tx) => {
    const lockRes = await tx.execute(sql`
      SELECT id, status, source, version, payment_method_summary
      FROM sales
      WHERE id = ${saleId}::uuid
      FOR UPDATE
    `);
    const header = normalizeRows<{
      id: string;
      status: string;
      source: string;
      version: number;
      payment_method_summary: string | null;
    }>(lockRes)[0];
    if (!header) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Продажа не найдена.', { saleId });
    }
    if (header.source !== 'erp') {
      throw new AppError(
        409,
        'HISTORICAL_DOCUMENT_IMMUTABLE',
        'Исторические продажи CloudShop нельзя отменять.',
        { saleId, source: header.source },
      );
    }

    if (header.status === 'posted') {
      const paymentTxRes = await tx.execute(sql`
        SELECT payment_method
        FROM pos_payment_transactions
        WHERE document_type = 'sale'
          AND document_id = ${saleId}::uuid
          AND status IN ('pending', 'confirmed')
      `);
      const paymentLegs = normalizeRows<{ payment_method: string }>(paymentTxRes);
      const hasNonCashLeg = paymentLegs.some((leg) => leg.payment_method !== 'cash');
      const isCashOnly =
        paymentLegs.length > 0
          ? !hasNonCashLeg
          : header.payment_method_summary === 'cash';

      if (!isCashOnly) {
        const isCardOrBank =
          hasNonCashLeg ||
          header.payment_method_summary === 'card' ||
          header.payment_method_summary === 'sbp' ||
          header.payment_method_summary === 'mixed';
        throw new AppError(
          409,
          'CANCEL_ONLY_FOR_CASH',
          isCardOrBank
            ? 'Отмена продажи недоступна при оплате картой или безналичным способом — деньги уже отправлены в банк. Оформите «Возврат».'
            : 'Отмена проведённой продажи возможна только при оплате наличными. Для этой продажи оформите «Возврат».',
          {
            saleId,
            paymentMethodSummary: header.payment_method_summary,
            paymentMethods: paymentLegs.map((l) => l.payment_method),
          },
        );
      }

      const returnsRes = await tx.execute(sql`
        SELECT count(*)::int AS cnt
        FROM returns
        WHERE original_sale_id = ${saleId}::uuid
          AND status <> 'cancelled'
      `);
      const activeReturnsCount = Number(
        normalizeRows<{ cnt: unknown }>(returnsRes)[0]?.cnt ?? 0,
      );
      if (activeReturnsCount > 0) {
        throw new AppError(
          409,
          'SALE_HAS_ACTIVE_RETURNS',
          'Невозможно отменить продажу: по ней уже оформлены действующие возвраты. Сначала отмените возвраты.',
          { saleId, activeReturnsCount },
        );
      }
    }

    const cancelled = await cancelErpDocumentInTx(tx, {
      docType: 'sale',
      documentId: saleId,
      expectedVersion: input.expectedVersion,
      cancelReason: input.cancelReason,
      actorUserId: actor.userId,
      userPermissions: actor.permissions,
      auditSource: actor.auditSource ?? 'api',
      requestId: actor.requestId ?? null,
    });

    // Reverse FIFO allocations & re-settle open BR-022 queue rows (Invariant 5.1)
    for (const rev of cancelled.reversals) {
      await reverseOutflowCostAllocationsInTx(tx, {
        originalOutflowMovementId: rev.originalMovementId,
        reversalMovementId: rev.reversalMovementId,
        actorUserId: actor.userId,
        auditSource: actor.auditSource ?? 'api',
        requestId: actor.requestId ?? null,
      });
    }
  });

  return getSaleDetailService(actor, saleId);
}
