import { eq, sql } from 'drizzle-orm';
import type {
  FiscalizeExistingDocumentInput,
  PosCheckoutResultDto,
  PosCheckoutReturnInput,
  PosCheckoutSaleInput,
  PosOperationFiscalFilter,
  PosOperationListItemDto,
  PosWorkspaceContextResponse,
} from '../../../../shared/pos-stage4b.ts';
import type { OperationLineInput } from '../../../../shared/taxes-stage4b0.ts';
import { posPaymentTransactions, products, returns, sales } from '../../db/schema/index.ts';
import { withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  createReturnDraftService,
  getReturnDetailService,
  postReturnService,
} from '../../services/returns-operational.service.ts';
import {
  createSaleDraftService,
  getSaleDetailService,
  postSaleService,
} from '../../services/sales-operational.service.ts';
import { formatKopeksToMoney, parseMoneyToKopeks } from '../taxes/tax-normative.ts';
import {
  defaultFiscalAdapterRegistry,
  type FiscalAdapterRegistry,
} from './fiscal-adapter.ts';
import {
  buildPaymentBreakdownFromLegs,
  fiscalizeDocumentService,
  type FiscalizeDocumentResult,
} from './fiscal-orchestrator.service.ts';
import {
  assertAnyPosPermission,
  assertPosPermission,
  type PosActorContext,
} from './kkt-management.service.ts';
import {
  getActiveKktForRegisterRepo,
  getCashShiftDtoByIdRepo,
  getFiscalQueueCountersRepo,
  getPosPaymentsForDocumentRepo,
  getPosSystemFlagsRepo,
  listCashRegistersRepo,
  listCashShiftsRepo,
  listPosOperationsRepo,
} from './pos.repository.ts';

/**
 * Determines whether POS checkout/return should invoke the KKT Pre-Fiscal Gate.
 * - When no active KKT is linked and pos_fiscal_mode is not 'adapter_active',
 *   POS operates cleanly in non-fiscal ERP mode (sales/returns/FIFO/shifts work
 *   without requiring IP taxpayer profile or KKT hardware, and no fake receipt is created).
 * - As soon as an active KKT is attached OR pos_fiscal_mode === 'adapter_active',
 *   fail-closed Pre-Fiscal Validation Gate + FiscalAdapter runs automatically.
 */
export function shouldRunPosFiscalizationOnCheckout(params: {
  hasActiveKkt: boolean;
  fiscalMode: string;
}): boolean {
  return params.hasActiveKkt || params.fiscalMode === 'adapter_active';
}

/* ============================================================================
 * Stage 4B — POS Operations Orchestration Service
 *
 * Strictly reuses Stage 4A.3 (sales-operational.service.ts) and Stage 4A.4
 * (returns-operational.service.ts) — ZERO duplicate sale/return engines!
 * Clearly separates operational document posting from KKT fiscalization status.
 * ============================================================================ */

async function loadProductCategoryMap(productIds: string[]): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  if (productIds.length === 0) return map;
  const rows = await withTransaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT id, category_id
      FROM products
      WHERE id = ANY(${productIds}::uuid[])
    `);
    return Array.isArray(res)
      ? (res as unknown as Array<{ id: string; category_id: string | null }>)
      : ((res as unknown as { rows?: Array<{ id: string; category_id: string | null }> }).rows ??
        []);
  });
  for (const r of rows) {
    map.set(r.id, r.category_id ?? null);
  }
  return map;
}

export async function getPosWorkspaceContextService(
  actor: PosActorContext,
  cashRegisterId?: string,
): Promise<PosWorkspaceContextResponse> {
  assertAnyPosPermission(actor, [
    'pos.operate',
    'pos.shift.manage',
    'pos.fiscal.read',
    'pos.kkt.manage',
    'pos.fiscal.reconcile',
  ]);

  const [registers, flags, counters] = await Promise.all([
    listCashRegistersRepo(),
    getPosSystemFlagsRepo(),
    getFiscalQueueCountersRepo(),
  ]);

  let activeShift = null;
  let lastClosedShift = null;
  const openShifts = await listCashShiftsRepo({
    ...(cashRegisterId ? { cashRegisterId } : {}),
    status: 'open',
    limit: 5,
  });
  if (openShifts.length > 0) {
    activeShift = await getCashShiftDtoByIdRepo(openShifts[0]!.id, true);
  } else {
    const targetRegId = cashRegisterId ?? registers.find((r) => r.isActive)?.id;
    const closedShifts = await listCashShiftsRepo({
      ...(targetRegId ? { cashRegisterId: targetRegId } : {}),
      status: 'closed',
      limit: 1,
    });
    if (closedShifts.length > 0) {
      lastClosedShift = closedShifts[0]!;
    }
  }

  return {
    registers,
    activeShift,
    lastClosedShift,
    fiscalMode: flags.fiscalMode,
    posWebEnabled: flags.posWebEnabled,
    reconciliationQueueCount: counters.reconciliationQueueCount,
    unknownOutcomeCount: counters.unknownOutcomeCount,
    failedFiscalCount: counters.failedFiscalCount,
  };
}

export async function listPosOperationsService(
  actor: PosActorContext,
  filters: {
    fiscalFilter?: PosOperationFiscalFilter;
    documentType?: 'all' | 'sale' | 'return';
    cashShiftId?: string;
    search?: string;
    limit?: number;
  } = {},
): Promise<PosOperationListItemDto[]> {
  assertAnyPosPermission(actor, [
    'pos.operate',
    'pos.fiscal.read',
    'pos.fiscal.reconcile',
    'pos.kkt.manage',
  ]);
  return listPosOperationsRepo(filters);
}

/**
 * Full POS Retail Sale Checkout:
 *   1. Validates open cash shift & exact payment breakdown sum.
 *   2. Creates & posts operational ERP sale via Stage 4A.3 (FIFO, BR-022, E.1 RBAC, audit).
 *   3. Links sales.cash_shift_id + creates pos_payment_transactions.
 *   4. Invokes Stage 4B Fiscal Orchestrator (Pre-Fiscal Gate -> Outbox -> FiscalAdapter).
 *   5. Returns strictly separated operationalPosted vs fiscalized statuses.
 */
export async function posCheckoutSaleService(
  actor: PosActorContext,
  input: PosCheckoutSaleInput,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<PosCheckoutResultDto> {
  assertPosPermission(actor, 'pos.operate', 'Оформление продажи в POS требует права "pos.operate"');
  assertPosPermission(actor, 'sales.write', 'Оформление продажи требует права "sales.write"');
  assertPosPermission(actor, 'sales.post', 'Проведение продажи требует права "sales.post"');

  const shift = await getCashShiftDtoByIdRepo(input.cashShiftId, false);
  if (!shift) {
    throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Кассовая смена не найдена');
  }
  if (shift.status !== 'open') {
    throw new AppError(
      409,
      'CASH_SHIFT_CLOSED',
      'Невозможно оформить продажу в закрытой кассовой смене. Откройте смену на кассе.',
    );
  }
  if (shift.isDurationExceeded) {
    throw new AppError(
      409,
      'CASH_SHIFT_DURATION_EXCEEDED',
      `Смена открыта более ${shift.maxDurationHours} ч. Закройте смену и откройте новую.`,
    );
  }
  if (!shift.warehouseId) {
    throw new AppError(422, 'CASH_REGISTER_WAREHOUSE_MISSING', 'У кассы не задан склад/торговая точка');
  }

  const { breakdown, totalKopeks: paymentsTotalKopeks, summary: paymentSummary } =
    buildPaymentBreakdownFromLegs(input.payments);

  const saleActor = {
    userId: actor.userId,
    roles: actor.roles,
    permissions: actor.permissions,
    auditSource: actor.auditSource,
    requestId: actor.requestId,
  };

  // Step 1: Create & post sale via existing Stage 4A.3 operational engine (idempotent by idempotencyKey)
  const draftRes = await createSaleDraftService(saleActor, {
    warehouseId: shift.warehouseId,
    customerId: input.customerId ?? null,
    channel: 'retail_pos',
    paymentMethodSummary: paymentSummary,
    note: input.note ?? null,
    idempotencyKey: `pos-sale:${input.idempotencyKey}`,
    items: input.lines.map((l) => ({
      productId: l.productId,
      qty: l.qty,
      unitPrice: l.unitPrice ?? null,
      discountPercent: l.discountPercent ?? null,
      priceOverrideReason: l.priceOverrideReason ?? null,
      note: l.note ?? null,
    })),
  });
  const draft = draftRes.sale;

  // Verify exact payment sum == sale.totalAmount in BigInt kopeks BEFORE posting
  const saleTotalKopeks = parseMoneyToKopeks(draft.totalAmount);
  if (paymentsTotalKopeks !== saleTotalKopeks) {
    throw new AppError(
      422,
      'POS_PAYMENT_AMOUNT_MISMATCH',
      `Сумма платежей (${formatKopeksToMoney(paymentsTotalKopeks)} ₽) не совпадает с итогом чека (${draft.totalAmount} ₽).`,
    );
  }

  let postedSale = draft;
  const warnings: string[] = [];
  if (draft.status !== 'posted') {
    const postRes = await postSaleService(saleActor, draft.id, {
      expectedVersion: draft.version,
      confirmNegativeStock: input.confirmNegativeStock,
    });
    postedSale = postRes.sale;
    if (postRes.shortagesCount > 0) {
      warnings.push(
        `Зафиксировано списание в отрицательный остаток по ${postRes.shortagesCount} поз. (BR-022).`,
      );
    }
  }

  // Step 2: Link cash_shift_id on sale & insert pos_payment_transactions idempotently
  const payments = await withTransaction(async (tx) => {
    await tx
      .update(sales)
      .set({ cashShiftId: shift.id })
      .where(eq(sales.id, postedSale.id));

    for (let idx = 0; idx < input.payments.length; idx += 1) {
      const leg = input.payments[idx]!;
      const payKey = `pos-pay:${input.idempotencyKey}:${idx}`;
      await tx
        .insert(posPaymentTransactions)
        .values({
          cashShiftId: shift.id,
          documentType: 'sale',
          documentId: postedSale.id,
          paymentMethod: leg.paymentMethod,
          amount: leg.amount,
          status: 'confirmed',
          terminalProvider: leg.terminalProvider ?? null,
          externalTxId: leg.externalTxId ?? null,
          idempotencyKey: payKey,
        })
        .onConflictDoNothing({ target: posPaymentTransactions.idempotencyKey });
    }

    return getPosPaymentsForDocumentRepo('sale', postedSale.id, tx);
  });

  // Step 3: Check whether KKT fiscalization is active for this cash register
  const [activeKkt, posFlags] = await Promise.all([
    getActiveKktForRegisterRepo(shift.cashRegisterId),
    getPosSystemFlagsRepo(),
  ]);

  if (!shouldRunPosFiscalizationOnCheckout({ hasActiveKkt: Boolean(activeKkt), fiscalMode: posFlags.fiscalMode })) {
    return {
      documentType: 'sale',
      documentId: postedSale.id,
      documentNumber: postedSale.saleNumber,
      operationalStatus: postedSale.status,
      operationalPosted: postedSale.status === 'posted',
      totalAmount: postedSale.totalAmount,
      payments,
      fiscalized: false,
      fiscalStatus: 'not_started',
      fiscalReceipt: null,
      latestAttempt: null,
      preFiscalValidation: null,
      warnings,
      fiscalNotice:
        'Продажа проведена в режиме без ККТ (нефискальный учёт). После заполнения профиля ИП и подключения ККТ фискализация включится автоматически.',
      idempotentReplay: false,
    };
  }

  // Run Stage 4B fiscalization (Pre-Fiscal Gate -> Outbox -> FiscalAdapter)
  const productIds = postedSale.items
    .map((i) => i.productId)
    .filter((id): id is string => Boolean(id));
  const categoryMap = await loadProductCategoryMap(productIds);
  const markingByProductId = new Map(
    input.lines.map((l) => [l.productId, l.markingCode ?? null]),
  );

  const opLines: OperationLineInput[] = postedSale.items.map((item) => ({
    lineId: item.id,
    productId: item.productId,
    categoryId: item.productId ? (categoryMap.get(item.productId) ?? null) : null,
    name: item.productName,
    quantity: item.qty,
    unitPrice: item.unitPrice,
    lineTotal: item.lineTotal,
    markingCode: item.productId ? (markingByProductId.get(item.productId) ?? null) : null,
    hasMarkingCode: Boolean(item.productId && markingByProductId.get(item.productId)),
  }));

  const fiscalRes: FiscalizeDocumentResult = await fiscalizeDocumentService({
    actor,
    documentType: 'sale',
    documentId: postedSale.id,
    documentNumber: postedSale.saleNumber,
    warehouseId: postedSale.warehouseId,
    cashShiftId: shift.id,
    operationTimestamp: postedSale.soldAt,
    totalAmount: postedSale.totalAmount,
    lines: opLines,
    payments: breakdown,
    receiptKind: 'sell',
    settlementState: input.settlementState,
    counterpartyType: input.counterpartyType,
    electronicReceiptContact: input.electronicReceiptContact ?? null,
    requiresElectronicReceipt: input.requiresElectronicReceipt,
    preFiscalReviewConfirmationLogId: input.preFiscalReviewConfirmationLogId ?? null,
    idempotencyKey: `pos-fiscal-sale:${input.idempotencyKey}`,
    adapterRegistry,
  });

  return {
    documentType: 'sale',
    documentId: postedSale.id,
    documentNumber: postedSale.saleNumber,
    operationalStatus: postedSale.status,
    operationalPosted: postedSale.status === 'posted',
    totalAmount: postedSale.totalAmount,
    payments,
    fiscalized: fiscalRes.fiscalized,
    fiscalStatus: fiscalRes.fiscalReceipt.fiscalStatus,
    fiscalReceipt: fiscalRes.fiscalReceipt,
    latestAttempt: fiscalRes.latestAttempt,
    preFiscalValidation: fiscalRes.preFiscalValidation,
    warnings,
    fiscalNotice: fiscalRes.fiscalNotice,
    idempotentReplay: fiscalRes.idempotentReplay,
  };
}

/**
 * Full POS Customer Return Checkout:
 *   1. Validates open shift + exact refund legs sum.
 *   2. Creates & posts customer return via existing Stage 4A.4 engine (partial / multiple partial checks, FIFO, E.1/E.2 RBAC).
 *   3. Links returns.cash_shift_id + records pos_payment_transactions (refunded).
 *   4. Invokes Stage 4B Fiscal Orchestrator using original sale's IMMUTABLE tax_snapshot_json!
 */
export async function posCheckoutReturnService(
  actor: PosActorContext,
  input: PosCheckoutReturnInput,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<PosCheckoutResultDto> {
  assertPosPermission(actor, 'pos.operate', 'Оформление возврата в POS требует права "pos.operate"');
  assertPosPermission(actor, 'sales.write', 'Оформление возврата требует права "sales.write"');
  assertPosPermission(actor, 'sales.post', 'Проведение возврата требует права "sales.post"');

  const shift = await getCashShiftDtoByIdRepo(input.cashShiftId, false);
  if (!shift) {
    throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Кассовая смена не найдена');
  }
  if (shift.status !== 'open') {
    throw new AppError(
      409,
      'CASH_SHIFT_CLOSED',
      'Невозможно оформить возврат в закрытой кассовой смене. Откройте смену.',
    );
  }
  if (shift.isDurationExceeded) {
    throw new AppError(
      409,
      'CASH_SHIFT_DURATION_EXCEEDED',
      `Смена открыта более ${shift.maxDurationHours} ч. Закройте смену и откройте новую.`,
    );
  }
  if (!shift.warehouseId) {
    throw new AppError(422, 'CASH_REGISTER_WAREHOUSE_MISSING', 'У кассы не задан склад');
  }

  const { breakdown, totalKopeks: refundTotalKopeks, summary: refundSummary } =
    buildPaymentBreakdownFromLegs(input.refundPayments);

  const returnActor = {
    userId: actor.userId,
    roles: actor.roles,
    permissions: actor.permissions,
    auditSource: actor.auditSource,
    requestId: actor.requestId,
  };

  // Step 1: Create & post customer return via existing Stage 4A.4 operational engine
  const draftRes = await createReturnDraftService(returnActor, {
    warehouseId: shift.warehouseId,
    originalSaleId: input.originalSaleId ?? null,
    customerId: input.customerId ?? null,
    refundMethodSummary: refundSummary,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote ?? null,
    idempotencyKey: `pos-return:${input.idempotencyKey}`,
    items: input.lines.map((l) => ({
      originalSaleItemId: l.originalSaleItemId ?? null,
      productId: l.productId,
      qty: l.qty,
      unitPrice: l.unitPrice ?? null,
      itemCondition: l.itemCondition,
      restockDecision: l.restockDecision,
      note: l.note ?? null,
    })),
  });
  const draft = draftRes.returnDoc;

  const returnTotalKopeks = parseMoneyToKopeks(draft.totalAmount);
  if (refundTotalKopeks !== returnTotalKopeks) {
    throw new AppError(
      422,
      'POS_REFUND_AMOUNT_MISMATCH',
      `Сумма возврата средств (${formatKopeksToMoney(refundTotalKopeks)} ₽) не совпадает с итогом возврата (${draft.totalAmount} ₽).`,
    );
  }

  let postedReturn = draft;
  if (draft.status !== 'posted') {
    const postRes = await postReturnService(returnActor, draft.id, {
      expectedVersion: draft.version,
    });
    postedReturn = postRes.returnDoc;
  }

  // Step 2: Link cash_shift_id & record refund payment transactions
  const payments = await withTransaction(async (tx) => {
    await tx
      .update(returns)
      .set({ cashShiftId: shift.id })
      .where(eq(returns.id, postedReturn.id));

    for (let idx = 0; idx < input.refundPayments.length; idx += 1) {
      const leg = input.refundPayments[idx]!;
      const payKey = `pos-refund-pay:${input.idempotencyKey}:${idx}`;
      await tx
        .insert(posPaymentTransactions)
        .values({
          cashShiftId: shift.id,
          documentType: 'return',
          documentId: postedReturn.id,
          paymentMethod: leg.paymentMethod,
          amount: leg.amount,
          status: 'refunded',
          terminalProvider: leg.terminalProvider ?? null,
          externalTxId: leg.externalTxId ?? null,
          idempotencyKey: payKey,
        })
        .onConflictDoNothing({ target: posPaymentTransactions.idempotencyKey });
    }

    return getPosPaymentsForDocumentRepo('return', postedReturn.id, tx);
  });

  // Step 3: Check whether KKT fiscalization is active for this cash register
  const [activeKkt, posFlags] = await Promise.all([
    getActiveKktForRegisterRepo(shift.cashRegisterId),
    getPosSystemFlagsRepo(),
  ]);

  if (!shouldRunPosFiscalizationOnCheckout({ hasActiveKkt: Boolean(activeKkt), fiscalMode: posFlags.fiscalMode })) {
    return {
      documentType: 'return',
      documentId: postedReturn.id,
      documentNumber: postedReturn.returnNumber,
      operationalStatus: postedReturn.status,
      operationalPosted: postedReturn.status === 'posted',
      totalAmount: postedReturn.totalAmount,
      payments,
      fiscalized: false,
      fiscalStatus: 'not_started',
      fiscalReceipt: null,
      latestAttempt: null,
      preFiscalValidation: null,
      warnings: [],
      fiscalNotice:
        'Возврат проведён в режиме без ККТ (нефискальный учёт). После заполнения профиля ИП и подключения ККТ фискализация включится автоматически.',
      idempotentReplay: false,
    };
  }

  // Fiscalize return using original sale's immutable tax_snapshot_json
  const productIds = postedReturn.items
    .map((i) => i.productId)
    .filter((id): id is string => Boolean(id));
  const categoryMap = await loadProductCategoryMap(productIds);

  const opLines: OperationLineInput[] = postedReturn.items.map((item) => ({
    lineId: item.id,
    productId: item.productId,
    categoryId: item.productId ? (categoryMap.get(item.productId) ?? null) : null,
    name: item.productName ?? 'Позиция возврата',
    quantity: item.qty,
    unitPrice: item.unitPrice,
    lineTotal: item.lineTotal,
  }));

  const fiscalRes = await fiscalizeDocumentService({
    actor,
    documentType: 'return',
    documentId: postedReturn.id,
    documentNumber: postedReturn.returnNumber,
    warehouseId: postedReturn.warehouseId,
    cashShiftId: shift.id,
    operationTimestamp: postedReturn.returnedAt,
    totalAmount: postedReturn.totalAmount,
    lines: opLines,
    payments: breakdown,
    receiptKind: 'sell_refund',
    settlementState: 'full_settlement',
    electronicReceiptContact: input.electronicReceiptContact ?? null,
    requiresElectronicReceipt: input.requiresElectronicReceipt,
    preFiscalReviewConfirmationLogId: input.preFiscalReviewConfirmationLogId ?? null,
    originalSaleId: postedReturn.originalSaleId,
    idempotencyKey: `pos-fiscal-return:${input.idempotencyKey}`,
    adapterRegistry,
  });

  return {
    documentType: 'return',
    documentId: postedReturn.id,
    documentNumber: postedReturn.returnNumber,
    operationalStatus: postedReturn.status,
    operationalPosted: postedReturn.status === 'posted',
    totalAmount: postedReturn.totalAmount,
    payments,
    fiscalized: fiscalRes.fiscalized,
    fiscalStatus: fiscalRes.fiscalReceipt.fiscalStatus,
    fiscalReceipt: fiscalRes.fiscalReceipt,
    latestAttempt: fiscalRes.latestAttempt,
    preFiscalValidation: fiscalRes.preFiscalValidation,
    warnings: [],
    fiscalNotice: fiscalRes.fiscalNotice,
    idempotentReplay: fiscalRes.idempotentReplay,
  };
}

/**
 * Fiscalizes an already-posted Stage 4A.3 sale or Stage 4A.4 return (or issues a legally grounded correction receipt).
 */
export async function fiscalizeExistingDocumentService(
  actor: PosActorContext,
  input: FiscalizeExistingDocumentInput,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<FiscalizeDocumentResult> {
  assertAnyPosPermission(actor, ['pos.operate', 'pos.fiscal.reconcile']);

  if (input.receiptKind === 'correction') {
    assertPosPermission(
      actor,
      'pos.fiscal.reconcile',
      'Оформление чека коррекции требует права "pos.fiscal.reconcile"',
    );
    if (!input.correctionBasis) {
      throw new AppError(
        422,
        'CORRECTION_BASIS_REQUIRED',
        'Чек коррекции запрещено формировать без законного основания (correctionBasis).',
      );
    }
  }

  const docActor = {
    userId: actor.userId,
    roles: actor.roles,
    permissions: [...actor.permissions, 'sales.read' as const],
    auditSource: actor.auditSource,
    requestId: actor.requestId,
  };

  if (input.documentType === 'sale') {
    const sale = await getSaleDetailService(docActor, input.documentId);
    if (sale.status !== 'posted') {
      throw new AppError(
        409,
        'SALE_NOT_POSTED',
        'Фискализация возможна только для проведённой продажи (status = posted).',
      );
    }
    const existingPayments = await getPosPaymentsForDocumentRepo('sale', sale.id);
    const paymentLegs =
      existingPayments.length > 0
        ? existingPayments.map((p) => ({
            paymentMethod: p.paymentMethod,
            amount: p.amount,
          }))
        : [
            {
              paymentMethod: (sale.paymentMethodSummary === 'cash'
                ? 'cash'
                : sale.paymentMethodSummary === 'sbp'
                  ? 'sbp'
                  : 'card') as 'cash' | 'card' | 'sbp',
              amount: sale.totalAmount,
            },
          ];

    const { breakdown } = buildPaymentBreakdownFromLegs(paymentLegs);
    const productIds = sale.items
      .map((i) => i.productId)
      .filter((id): id is string => Boolean(id));
    const categoryMap = await loadProductCategoryMap(productIds);

    return fiscalizeDocumentService({
      actor,
      documentType: 'sale',
      documentId: sale.id,
      documentNumber: sale.saleNumber,
      warehouseId: sale.warehouseId,
      cashShiftId: input.cashShiftId,
      operationTimestamp: sale.soldAt,
      totalAmount: sale.totalAmount,
      lines: sale.items.map((item) => ({
        lineId: item.id,
        productId: item.productId,
        categoryId: item.productId ? (categoryMap.get(item.productId) ?? null) : null,
        name: item.productName,
        quantity: item.qty,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
      })),
      payments: breakdown,
      receiptKind: input.receiptKind ?? 'sell',
      settlementState: input.settlementState,
      electronicReceiptContact: input.electronicReceiptContact ?? null,
      requiresElectronicReceipt: input.requiresElectronicReceipt,
      preFiscalReviewConfirmationLogId: input.preFiscalReviewConfirmationLogId ?? null,
      correctionBasis: input.correctionBasis ?? null,
      idempotencyKey: input.idempotencyKey,
      adapterRegistry,
    });
  }

  const returnDoc = await getReturnDetailService(docActor, input.documentId);
  if (returnDoc.status !== 'posted') {
    throw new AppError(
      409,
      'RETURN_NOT_POSTED',
      'Фискализация возможна только для проведённого возврата (status = posted).',
    );
  }
  const existingPayments = await getPosPaymentsForDocumentRepo('return', returnDoc.id);
  const paymentLegs =
    existingPayments.length > 0
      ? existingPayments.map((p) => ({
          paymentMethod: p.paymentMethod,
          amount: p.amount,
        }))
      : [
          {
            paymentMethod: (returnDoc.refundMethodSummary === 'cash'
              ? 'cash'
              : returnDoc.refundMethodSummary === 'sbp'
                ? 'sbp'
                : 'card') as 'cash' | 'card' | 'sbp',
            amount: returnDoc.totalAmount,
          },
        ];

  const { breakdown } = buildPaymentBreakdownFromLegs(paymentLegs);
  const productIds = returnDoc.items
    .map((i) => i.productId)
    .filter((id): id is string => Boolean(id));
  const categoryMap = await loadProductCategoryMap(productIds);

  return fiscalizeDocumentService({
    actor,
    documentType: 'return',
    documentId: returnDoc.id,
    documentNumber: returnDoc.returnNumber,
    warehouseId: returnDoc.warehouseId,
    cashShiftId: input.cashShiftId,
    operationTimestamp: returnDoc.returnedAt,
    totalAmount: returnDoc.totalAmount,
    lines: returnDoc.items.map((item) => ({
      lineId: item.id,
      productId: item.productId,
      categoryId: item.productId ? (categoryMap.get(item.productId) ?? null) : null,
      name: item.productName ?? 'Позиция возврата',
      quantity: item.qty,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
    })),
    payments: breakdown,
    receiptKind: input.receiptKind ?? 'sell_refund',
    settlementState: input.settlementState,
    electronicReceiptContact: input.electronicReceiptContact ?? null,
    requiresElectronicReceipt: input.requiresElectronicReceipt,
    preFiscalReviewConfirmationLogId: input.preFiscalReviewConfirmationLogId ?? null,
    originalSaleId: returnDoc.originalSaleId,
    correctionBasis: input.correctionBasis ?? null,
    idempotencyKey: input.idempotencyKey,
    adapterRegistry,
  });
}

// Re-export strict audit helper reference for testability if needed
export { writeAuditLogStrict };
