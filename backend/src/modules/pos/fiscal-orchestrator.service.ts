import { and, desc, eq, sql } from 'drizzle-orm';
import type {
  FiscalAttemptDto,
  FiscalAttemptState,
  FiscalReceiptDto,
  FiscalReceiptKind,
  FiscalReceiptStatus,
  PosPaymentLegInput,
  ReconcileFiscalAttemptInput,
  RetryFiscalReceiptInput,
} from '../../../../shared/pos-stage4b.ts';
import type {
  FutureTaxSnapshotContract,
  OperationLineInput,
  OperationSettlementState,
  PaymentBreakdownInput,
  PreFiscalValidationResultDto,
  TaxResolutionRequestInput,
} from '../../../../shared/taxes-stage4b0.ts';
import {
  fiscalAttempts,
  fiscalJobs,
  fiscalReceipts,
  preFiscalValidationLogs,
} from '../../db/schema/index.ts';
import { withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import { runPreFiscalValidationService } from '../taxes/pre-fiscal-validation.service.ts';
import {
  DEFAULT_STORE_TIMEZONE,
  formatKopeksToMoney,
  parseMoneyToKopeks,
} from '../taxes/tax-normative.ts';
import {
  buildFiscalDocumentPayload,
  defaultFiscalAdapterRegistry,
  type FiscalAdapterRegistry,
  type FiscalDispatchOutcome,
  type FiscalStatusQueryResult,
  sanitizeKktPayloadForAudit,
  toFiscalAdapterTarget,
  toKktValidationContext,
} from './fiscal-adapter.ts';
import {
  assertAnyPosPermission,
  assertPosPermission,
  type PosActorContext,
} from './kkt-management.service.ts';
import {
  getActiveKktForRegisterRepo,
  getCashRegisterByIdRepo,
  getCashShiftDtoByIdRepo,
  getFiscalizedReceiptForSaleRepo,
  getFiscalReceiptDtoByIdRepo,
  getKktRegistrationByIdRepo,
  hasUnresolvedFiscalAttemptForDocumentRepo,
  listFiscalReceiptsRepo,
} from './pos.repository.ts';

/* ============================================================================
 * Stage 4B — Fiscal Orchestrator, Transactional Outbox (fiscal_attempts)
 * and Unknown-Outcome Reconciliation Service (BR-107 / BR-109 / BR-110 / BR-111)
 * ============================================================================ */

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

/**
 * Pure BR-111 state guard: states where a blind retry is STRICTLY FORBIDDEN.
 */
export function isUnresolvedAttemptState(state: FiscalAttemptState): boolean {
  return (
    state === 'pending' ||
    state === 'processing' ||
    state === 'sent_awaiting_ack' ||
    state === 'unknown_outcome' ||
    state === 'requires_reconciliation'
  );
}

/**
 * Pure BR-111 retry guard: retry is allowed ONLY when every previous attempt has a
 * proved non-fiscalized terminal outcome.
 */
export function canSafelyCreateRetryAttempt(
  receiptStatus: FiscalReceiptStatus,
  attempts: ReadonlyArray<{ dispatchState: FiscalAttemptState }>,
): { allowed: boolean; reason: string | null } {
  if (receiptStatus === 'fiscalized') {
    return {
      allowed: false,
      reason: 'Чек уже фискализирован — повторная фискализация запрещена.',
    };
  }
  if (receiptStatus === 'not_required') {
    return {
      allowed: false,
      reason: 'Для данного документа ККТ-фискализация не требуется (например, маршрут НПД).',
    };
  }
  if (receiptStatus === 'blocked_validation') {
    return {
      allowed: false,
      reason:
        'Чек заблокирован Pre-Fiscal Validation Gate (BLOCKED). Исправьте налоговые/ФФД реквизиты и запустите новую проверку.',
    };
  }
  for (const att of attempts) {
    if (att.dispatchState === 'confirmed' || att.dispatchState === 'reconciled_confirmed') {
      return {
        allowed: false,
        reason: 'Одна из попыток уже подтверждена как фискализированная — дублирование чека запрещено.',
      };
    }
    if (isUnresolvedAttemptState(att.dispatchState)) {
      return {
        allowed: false,
        reason: `Слепой повтор запрещён (BR-111): существует незавершённая или неопределённая попытка в состоянии "${att.dispatchState}". Сначала выполните сверку с ФН/ОФД.`,
      };
    }
  }
  return { allowed: true, reason: null };
}

/**
 * Pure exact-kopek payment breakdown aggregator for FFD receipt payments.
 */
export function buildPaymentBreakdownFromLegs(
  legs: ReadonlyArray<PosPaymentLegInput>,
): { breakdown: PaymentBreakdownInput; totalKopeks: bigint; summary: 'cash' | 'card' | 'sbp' | 'mixed' } {
  let cash = 0n;
  let electronic = 0n;
  const methods = new Set<string>();

  for (const leg of legs) {
    const k = parseMoneyToKopeks(leg.amount);
    if (k <= 0n) {
      throw new AppError(400, 'INVALID_PAYMENT_AMOUNT', 'Сумма каждого платежа должна быть > 0');
    }
    methods.add(leg.paymentMethod);
    if (leg.paymentMethod === 'cash') {
      cash += k;
    } else {
      electronic += k;
    }
  }

  const summary: 'cash' | 'card' | 'sbp' | 'mixed' =
    methods.size > 1
      ? 'mixed'
      : methods.has('cash')
        ? 'cash'
        : methods.has('sbp')
          ? 'sbp'
          : 'card';

  return {
    breakdown: {
      cashAmount: formatKopeksToMoney(cash),
      electronicAmount: formatKopeksToMoney(electronic),
      prepaymentOffsetAmount: '0.00',
      creditAmount: '0.00',
      otherConsiderationAmount: '0.00',
    },
    totalKopeks: cash + electronic,
    summary,
  };
}

/**
 * Pure exact-kopek guard verifying cumulative fiscalized refunds do not exceed original sale.
 */
export function assertReturnAmountWithinOriginalSale(params: {
  originalSaleTotal: string;
  previouslyFiscalizedReturnTotal: string;
  currentReturnTotal: string;
}): void {
  const orig = parseMoneyToKopeks(params.originalSaleTotal);
  const prev = parseMoneyToKopeks(params.previouslyFiscalizedReturnTotal);
  const curr = parseMoneyToKopeks(params.currentReturnTotal);
  if (curr <= 0n) {
    throw new AppError(422, 'INVALID_RETURN_AMOUNT', 'Сумма возврата для фискализации должна быть > 0');
  }
  if (prev + curr > orig) {
    throw new AppError(
      409,
      'RETURN_EXCEEDS_ORIGINAL_SALE_FISCAL_AMOUNT',
      `Суммарный фискальный возврат (${formatKopeksToMoney(prev + curr)} ₽) превышает сумму исходной продажи (${formatKopeksToMoney(orig)} ₽).`,
    );
  }
}

export interface FiscalizeDocumentParams {
  actor: PosActorContext;
  documentType: 'sale' | 'return';
  documentId: string;
  documentNumber: string;
  warehouseId: string;
  cashShiftId: string;
  operationTimestamp: string;
  totalAmount: string;
  lines: OperationLineInput[];
  payments: PaymentBreakdownInput;
  receiptKind: Exclude<FiscalReceiptKind, 'non_fiscal_slip'>;
  settlementState: OperationSettlementState;
  counterpartyType?: 'individual' | 'legal_entity' | 'ip';
  electronicReceiptContact?: string | null;
  requiresElectronicReceipt?: boolean;
  preFiscalReviewConfirmationLogId?: string | null;
  originalSaleId?: string | null;
  correctionBasis?: Record<string, unknown> | null;
  idempotencyKey: string;
  adapterRegistry?: FiscalAdapterRegistry;
}

export interface FiscalizeDocumentResult {
  fiscalReceipt: FiscalReceiptDto;
  latestAttempt: FiscalAttemptDto | null;
  preFiscalValidation: PreFiscalValidationResultDto;
  fiscalized: boolean;
  fiscalNotice: string | null;
  idempotentReplay: boolean;
}

/**
 * Core Stage 4B fiscalization pipeline:
 *   1. Validates open non-expired shift + KKT registration context.
 *   2. For returns: loads original sale's immutable tax_snapshot_json and validates cumulative refund ceiling.
 *   3. Runs Stage 4B.0 Pre-Fiscal Validation Gate (15 checks).
 *   4. Routes NPD strictly away from KKT (BR-110).
 *   5. Blocks BLOCKED & unconfirmed NEEDS_REVIEW (BR-109).
 *   6. Commits transactional outbox (fiscal_receipts + fiscal_attempts + fiscal_jobs) BEFORE external I/O.
 *   7. Dispatches via FiscalAdapter and commits confirmed / failed_before_dispatch / unknown_outcome (BR-111).
 */
export async function fiscalizeDocumentService(
  params: FiscalizeDocumentParams,
): Promise<FiscalizeDocumentResult> {
  const { actor } = params;
  const registry = params.adapterRegistry ?? defaultFiscalAdapterRegistry;

  // Idempotent replay by fiscal_receipts.idempotency_key
  const existingReceiptId = await withTransaction(async (tx) => {
    const rows = await tx
      .select({ id: fiscalReceipts.id })
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.idempotencyKey, params.idempotencyKey))
      .limit(1);
    return rows[0]?.id ?? null;
  });

  if (existingReceiptId) {
    const existingDto = await getFiscalReceiptDtoByIdRepo(existingReceiptId);
    if (existingDto) {
      return {
        fiscalReceipt: existingDto,
        latestAttempt: existingDto.attempts[existingDto.attempts.length - 1] ?? null,
        preFiscalValidation: {
          logId: existingDto.preFiscalValidationLogId,
          calculationId: existingDto.id,
          decision: existingDto.fiscalStatus === 'blocked_validation' ? 'BLOCKED' : 'PASS',
          canProceedToFiscalAdapter: existingDto.fiscalStatus === 'fiscalized',
          route: existingDto.fiscalStatus === 'not_required' ? 'npd_non_kkt' : 'kkt_fiscal',
          checks: [],
          blockingCodes: [],
          warningCodes: [],
          resolution: {} as PreFiscalValidationResultDto['resolution'],
          idempotentReplay: true,
          createdAt: existingDto.createdAt,
        },
        fiscalized: existingDto.fiscalStatus === 'fiscalized',
        fiscalNotice: 'Идемпотентный повтор фискальной операции',
        idempotentReplay: true,
      };
    }
  }

  // 1. Validate shift is OPEN and not >24h exceeded
  const shift = await getCashShiftDtoByIdRepo(params.cashShiftId, false);
  if (!shift) {
    throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Указанная кассовая смена не найдена');
  }
  if (shift.status !== 'open') {
    throw new AppError(
      409,
      'CASH_SHIFT_CLOSED',
      'Фискализация запрещена при закрытой кассовой смене. Откройте смену на кассе.',
    );
  }
  if (shift.isDurationExceeded) {
    throw new AppError(
      409,
      'CASH_SHIFT_DURATION_EXCEEDED',
      `Превышена допустимая длительность смены (${shift.maxDurationHours} ч). Закройте текущую смену и откройте новую (54-ФЗ).`,
    );
  }

  const register = await getCashRegisterByIdRepo(shift.cashRegisterId);
  if (!register || !register.isActive) {
    throw new AppError(409, 'CASH_REGISTER_INACTIVE', 'Касса не найдена или отключена');
  }

  const activeKkt = await getActiveKktForRegisterRepo(shift.cashRegisterId);
  const kktContext = activeKkt ? toKktValidationContext(activeKkt) : null;

  // 2. For returns: load original sale's immutable fiscal receipt & tax snapshot + verify cumulative ceiling
  let originalFiscalReceiptId: string | null = null;
  let originalSaleTaxSnapshot: FutureTaxSnapshotContract | null = null;

  if (params.documentType === 'return' && params.originalSaleId) {
    const origReceipt = await getFiscalizedReceiptForSaleRepo(params.originalSaleId);
    if (origReceipt) {
      originalFiscalReceiptId = origReceipt.id;
      originalSaleTaxSnapshot = origReceipt.taxSnapshot;

      const prevRefundRes = await withTransaction(async (tx) => {
        const res = await tx.execute(sql`
          SELECT COALESCE(SUM(total_amount), 0)::text AS refunded_sum
          FROM fiscal_receipts
          WHERE document_type = 'return'
            AND original_fiscal_receipt_id = ${origReceipt.id}::uuid
            AND fiscal_status IN ('pending', 'processing', 'unknown_outcome', 'requires_reconciliation', 'fiscalized')
        `);
        return normalizeRows<{ refunded_sum: string }>(res)[0]?.refunded_sum ?? '0.00';
      });

      assertReturnAmountWithinOriginalSale({
        originalSaleTotal: origReceipt.totalAmount,
        previouslyFiscalizedReturnTotal: prevRefundRes,
        currentReturnTotal: params.totalAmount,
      });
    }
  }

  // Check if document already has an active / fiscalized receipt (prevents duplicate fiscalization)
  const existingActiveRes = await withTransaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT id, fiscal_status
      FROM fiscal_receipts
      WHERE document_type = ${params.documentType}
        AND document_id = ${params.documentId}::uuid
        AND receipt_kind = ${params.receiptKind}
        AND fiscal_status IN ('pending', 'processing', 'unknown_outcome', 'requires_reconciliation', 'fiscalized')
      LIMIT 1
    `);
    return normalizeRows<{ id: string; fiscal_status: string }>(res)[0] ?? null;
  });

  if (existingActiveRes) {
    throw new AppError(
      409,
      'DUPLICATE_FISCAL_RECEIPT_FORBIDDEN',
      `Для документа уже существует фискальный чек в статусе "${existingActiveRes.fiscal_status}" — повторная фискализация запрещена (BR-111).`,
      { fiscalReceiptId: existingActiveRes.id, fiscalStatus: existingActiveRes.fiscal_status },
    );
  }

  // Check for unresolved unknown_outcome on same document
  const hasUnresolvedUnknownOutcome = await hasUnresolvedFiscalAttemptForDocumentRepo(
    params.documentType,
    params.documentId,
  );

  // 3. Execute Stage 4B.0 Pre-Fiscal Validation Gate (15 mandatory checks)
  const validationRequest: TaxResolutionRequestInput = {
    documentType: params.receiptKind === 'correction' ? 'correction' : params.documentType,
    documentId: params.documentId,
    idempotencyKey: `pfv:${params.idempotencyKey}`,
    operationTimestamp: params.operationTimestamp,
    paymentDate: params.operationTimestamp.slice(0, 10),
    storeTimezone: DEFAULT_STORE_TIMEZONE,
    warehouseId: params.warehouseId,
    cashRegisterId: shift.cashRegisterId,
    settlementState: params.settlementState,
    counterpartyType: params.counterpartyType ?? 'individual',
    cashierName: actor.fullName ?? null,
    settlementAddress: register.locationAddress ?? null,
    settlementPlace: register.name,
    electronicReceiptContact: params.electronicReceiptContact ?? null,
    requiresElectronicReceipt: params.requiresElectronicReceipt ?? false,
    lines: params.lines,
    payments: params.payments,
    kktContext,
    originalSaleTaxSnapshot,
    hasUnresolvedUnknownOutcome,
  };

  const validation = await runPreFiscalValidationService(
    {
      userId: actor.userId,
      roles: [...actor.roles],
      permissions: [...actor.permissions, 'tax.read'], // internal server invocation for POS fiscal gate
      auditSource:
        actor.auditSource === 'web_ui' || actor.auditSource === 'worker'
          ? actor.auditSource
          : 'api',
      requestId: actor.requestId,
    },
    validationRequest,
  );

  // Verify authorized NEEDS_REVIEW confirmation if supplied
  let verifiedReviewLogId: string | null = null;
  if (validation.decision === 'NEEDS_REVIEW' && params.preFiscalReviewConfirmationLogId) {
    const confirmedRow = await withTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(preFiscalValidationLogs)
        .where(eq(preFiscalValidationLogs.id, params.preFiscalReviewConfirmationLogId!))
        .limit(1);
      return rows[0] ?? null;
    });
    if (
      confirmedRow &&
      confirmedRow.decision === 'NEEDS_REVIEW' &&
      confirmedRow.overriddenByUserId &&
      confirmedRow.overrideReason &&
      confirmedRow.documentId === params.documentId
    ) {
      verifiedReviewLogId = confirmedRow.id;
    }
  }

  // 4. Route NPD strictly away from FiscalAdapter (BR-110)
  if (validation.route === 'npd_non_kkt' || validation.resolution.resolvedRegimeCode === 'npd') {
    const npdReceipt = await withTransaction(async (tx) => {
      const [inserted] = await tx
        .insert(fiscalReceipts)
        .values({
          documentType: params.documentType,
          documentId: params.documentId,
          originalFiscalReceiptId,
          cashShiftId: params.cashShiftId,
          kktRegistrationId: null,
          preFiscalValidationLogId: validation.logId,
          receiptKind: 'non_fiscal_slip',
          fiscalStatus: 'not_required',
          totalAmount: params.totalAmount,
          taxSnapshotJson: validation.resolution.futureTaxSnapshot,
          idempotencyKey: params.idempotencyKey,
          createdByUserId: actor.userId,
        })
        .returning({ id: fiscalReceipts.id });

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource,
          action: 'pos.fiscal.npd_non_kkt_routed',
          entityType: 'fiscal_receipt',
          entityId: inserted!.id,
          oldValues: null,
          newValues: {
            documentType: params.documentType,
            documentId: params.documentId,
            route: 'npd_non_kkt',
            preFiscalValidationLogId: validation.logId,
            decision: validation.decision,
          },
          result: 'success',
          requestId: actor.requestId,
        },
        tx,
      );

      return (await getFiscalReceiptDtoByIdRepo(inserted!.id, tx))!;
    });

    return {
      fiscalReceipt: npdReceipt,
      latestAttempt: null,
      preFiscalValidation: validation,
      fiscalized: false,
      fiscalNotice:
        'Операция отнесена к режиму НПД (422-ФЗ, BR-110): в ККТ и FiscalAdapter не направлялась. Требуется оформление чека самозанятого вне ККТ.',
      idempotentReplay: false,
    };
  }

  // 5. Handle BLOCKED or unconfirmed NEEDS_REVIEW (fail-closed, NEVER call FiscalAdapter)
  if (
    validation.decision === 'BLOCKED' ||
    (validation.decision === 'NEEDS_REVIEW' && !verifiedReviewLogId) ||
    !activeKkt ||
    !kktContext
  ) {
    const blockedReceipt = await withTransaction(async (tx) => {
      const [inserted] = await tx
        .insert(fiscalReceipts)
        .values({
          documentType: params.documentType,
          documentId: params.documentId,
          originalFiscalReceiptId,
          cashShiftId: params.cashShiftId,
          kktRegistrationId: activeKkt?.id ?? null,
          preFiscalValidationLogId: validation.logId,
          receiptKind: params.receiptKind,
          fiscalStatus: 'blocked_validation',
          correctionBasisJson: params.correctionBasis ?? null,
          totalAmount: params.totalAmount,
          taxSnapshotJson: validation.resolution.futureTaxSnapshot,
          idempotencyKey: params.idempotencyKey,
          createdByUserId: actor.userId,
        })
        .returning({ id: fiscalReceipts.id });

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource,
          action: 'pos.fiscal.blocked_pre_fiscal',
          entityType: 'fiscal_receipt',
          entityId: inserted!.id,
          oldValues: null,
          newValues: {
            documentType: params.documentType,
            documentId: params.documentId,
            decision: validation.decision,
            blockingCodes: validation.blockingCodes,
            warningCodes: validation.warningCodes,
            preFiscalValidationLogId: validation.logId,
          },
          result: 'error',
          requestId: actor.requestId,
        },
        tx,
      );

      return (await getFiscalReceiptDtoByIdRepo(inserted!.id, tx))!;
    });

    const notice =
      validation.decision === 'NEEDS_REVIEW'
        ? `Фискализация приостановлена (NEEDS_REVIEW: ${validation.warningCodes.join(', ')}). Требуется подтверждение уполномоченного пользователя (tax.configure).`
        : `Фискализация заблокирована Pre-Fiscal Validation Gate (BLOCKED: ${validation.blockingCodes.join(', ') || 'KKT_NOT_CONFIGURED'}).`;

    return {
      fiscalReceipt: blockedReceipt,
      latestAttempt: null,
      preFiscalValidation: validation,
      fiscalized: false,
      fiscalNotice: notice,
      idempotentReplay: false,
    };
  }

  // 6. Build canonical FFD payload + SHA-256 hash
  const attemptIdempotencyKey = `${params.idempotencyKey}:att:1`;
  const { payload, requestSha256 } = buildFiscalDocumentPayload({
    attemptIdempotencyKey,
    documentType: params.documentType,
    documentId: params.documentId,
    documentNumber: params.documentNumber,
    receiptKind: params.receiptKind,
    operationTimestamp: params.operationTimestamp,
    storeTimezone: DEFAULT_STORE_TIMEZONE,
    cashRegisterId: shift.cashRegisterId,
    kkt: kktContext,
    cashierName: actor.fullName ?? null,
    settlementAddress: register.locationAddress ?? null,
    settlementPlace: register.name,
    electronicReceiptContact: params.electronicReceiptContact ?? null,
    payments: params.payments,
    lineInputs: params.lines.map((l) => ({
      lineId: l.lineId,
      name: l.name,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      markingCode: l.markingCode ?? null,
    })),
    validation,
    confirmedNeedsReviewLogId: verifiedReviewLogId,
    originalFiscalReceiptId,
    correctionBasis: params.correctionBasis ?? null,
  });

  // TX 1: Commit Transactional Outbox BEFORE external KKT dispatch (BR-111)
  const outbox = await withTransaction(async (tx) => {
    const [receiptRow] = await tx
      .insert(fiscalReceipts)
      .values({
        documentType: params.documentType,
        documentId: params.documentId,
        originalFiscalReceiptId,
        cashShiftId: params.cashShiftId,
        kktRegistrationId: activeKkt.id,
        preFiscalValidationLogId: verifiedReviewLogId ?? validation.logId,
        receiptKind: params.receiptKind,
        fiscalStatus: 'processing',
        correctionBasisJson: params.correctionBasis ?? null,
        totalAmount: params.totalAmount,
        taxSnapshotJson: payload.taxSnapshot,
        idempotencyKey: params.idempotencyKey,
        createdByUserId: actor.userId,
      })
      .returning({ id: fiscalReceipts.id });

    const [attemptRow] = await tx
      .insert(fiscalAttempts)
      .values({
        fiscalReceiptId: receiptRow!.id,
        attemptNo: 1,
        idempotencyKey: attemptIdempotencyKey,
        requestSha256,
        requestPayloadJson: payload,
        adapterType: activeKkt.adapterType,
        dispatchState: 'sent_awaiting_ack',
        sentAt: new Date(),
      })
      .returning({ id: fiscalAttempts.id });

    const [jobRow] = await tx
      .insert(fiscalJobs)
      .values({
        fiscalReceiptId: receiptRow!.id,
        fiscalAttemptId: attemptRow!.id,
        status: 'processing',
        attempts: 1,
      })
      .returning({ id: fiscalJobs.id });

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.fiscal.attempt_dispatched',
        entityType: 'fiscal_attempt',
        entityId: attemptRow!.id,
        oldValues: null,
        newValues: {
          fiscalReceiptId: receiptRow!.id,
          attemptNo: 1,
          requestSha256,
          adapterType: activeKkt.adapterType,
          kktRnm: activeKkt.rnm,
          snoBitmask1055: payload.snoBitmask1055,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return {
      receiptId: receiptRow!.id,
      attemptId: attemptRow!.id,
      jobId: jobRow!.id,
    };
  });

  // 7. Dispatch to isolated FiscalAdapter OUTSIDE DB transaction
  const adapter = registry.resolve(activeKkt.adapterType);
  let dispatchOutcome: FiscalDispatchOutcome;
  try {
    dispatchOutcome = await adapter.dispatchFiscalDocument(
      toFiscalAdapterTarget(activeKkt),
      payload,
    );
  } catch (err) {
    // Any unhandled transport/timeout exception AFTER sent_awaiting_ack MUST become unknown_outcome (BR-111)
    dispatchOutcome = {
      outcome: 'unknown_outcome',
      errorCode: 'KKT_TRANSPORT_EXCEPTION',
      errorMessage:
        err instanceof Error
          ? `Неопределённый исход после отправки в ККТ: ${err.message}`
          : 'Неопределённый исход после отправки запроса в ККТ (таймаут/обрыв связи).',
      rawResponse: null,
    };
  }

  // TX 2: Commit exact outcome to fiscal_attempts, fiscal_receipts, fiscal_jobs + audit
  const finalized = await commitDispatchOutcomeTx({
    actor,
    receiptId: outbox.receiptId,
    attemptId: outbox.attemptId,
    jobId: outbox.jobId,
    outcome: dispatchOutcome,
  });

  return {
    fiscalReceipt: finalized.receipt,
    latestAttempt: finalized.attempt,
    preFiscalValidation: validation,
    fiscalized: finalized.receipt.fiscalStatus === 'fiscalized',
    fiscalNotice: finalized.notice,
    idempotentReplay: false,
  };
}

async function commitDispatchOutcomeTx(params: {
  actor: PosActorContext;
  receiptId: string;
  attemptId: string;
  jobId: string;
  outcome: FiscalDispatchOutcome;
}): Promise<{ receipt: FiscalReceiptDto; attempt: FiscalAttemptDto | null; notice: string | null }> {
  return withTransaction(async (tx) => {
    const now = new Date();
    let notice: string | null = null;

    if (params.outcome.outcome === 'confirmed') {
      const docDt = params.outcome.fiscalDocumentDatetime
        ? new Date(params.outcome.fiscalDocumentDatetime)
        : now;

      await tx
        .update(fiscalAttempts)
        .set({
          dispatchState: 'confirmed',
          ackAt: now,
          rawResponseJson: sanitizeKktPayloadForAudit(params.outcome.rawResponse),
        })
        .where(eq(fiscalAttempts.id, params.attemptId));

      await tx
        .update(fiscalReceipts)
        .set({
          fiscalStatus: 'fiscalized',
          fnNumber: params.outcome.fnNumber,
          fdNumber: params.outcome.fdNumber,
          fpdCode: params.outcome.fpdCode,
          ofdUrl: params.outcome.ofdUrl,
          fiscalDocumentDatetime: docDt,
          fiscalizedAt: now,
          rawResponse: sanitizeKktPayloadForAudit(params.outcome.rawResponse),
          version: sql`${fiscalReceipts.version} + 1`,
          updatedAt: now,
        })
        .where(eq(fiscalReceipts.id, params.receiptId));

      await tx
        .update(fiscalJobs)
        .set({ status: 'completed', lastError: null, updatedAt: now })
        .where(eq(fiscalJobs.id, params.jobId));

      await writeAuditLogStrict(
        {
          actorUserId: params.actor.userId,
          source: params.actor.auditSource,
          action: 'pos.fiscal.confirmed',
          entityType: 'fiscal_receipt',
          entityId: params.receiptId,
          oldValues: { fiscalStatus: 'processing' },
          newValues: {
            fiscalStatus: 'fiscalized',
            fnNumber: params.outcome.fnNumber,
            fdNumber: params.outcome.fdNumber,
            fpdCode: params.outcome.fpdCode,
          },
          result: 'success',
          requestId: params.actor.requestId,
        },
        tx,
      );
    } else if (
      params.outcome.outcome === 'failed_before_dispatch' ||
      params.outcome.outcome === 'rejected_before_fd'
    ) {
      notice = params.outcome.errorMessage;
      await tx
        .update(fiscalAttempts)
        .set({
          dispatchState: params.outcome.outcome,
          ackAt: now,
          errorCode: params.outcome.errorCode,
          errorMessage: params.outcome.errorMessage,
          rawResponseJson: sanitizeKktPayloadForAudit(params.outcome.rawResponse),
        })
        .where(eq(fiscalAttempts.id, params.attemptId));

      await tx
        .update(fiscalReceipts)
        .set({
          fiscalStatus: 'failed_before_dispatch',
          rawResponse: sanitizeKktPayloadForAudit(params.outcome.rawResponse),
          version: sql`${fiscalReceipts.version} + 1`,
          updatedAt: now,
        })
        .where(eq(fiscalReceipts.id, params.receiptId));

      await tx
        .update(fiscalJobs)
        .set({
          status: 'failed_before_dispatch',
          lastError: params.outcome.errorMessage,
          updatedAt: now,
        })
        .where(eq(fiscalJobs.id, params.jobId));

      await writeAuditLogStrict(
        {
          actorUserId: params.actor.userId,
          source: params.actor.auditSource,
          action: 'pos.fiscal.failed_before_dispatch',
          entityType: 'fiscal_receipt',
          entityId: params.receiptId,
          oldValues: { fiscalStatus: 'processing' },
          newValues: {
            fiscalStatus: 'failed_before_dispatch',
            errorCode: params.outcome.errorCode,
            errorMessage: params.outcome.errorMessage,
          },
          result: 'error',
          requestId: params.actor.requestId,
        },
        tx,
      );
    } else {
      // unknown_outcome -> NEVER auto-retry; move into reconciliation queue (BR-111)
      notice = `${params.outcome.errorMessage} Повторная отправка заблокирована до сверки с ФН/ОФД (BR-111).`;
      await tx
        .update(fiscalAttempts)
        .set({
          dispatchState: 'unknown_outcome',
          errorCode: params.outcome.errorCode,
          errorMessage: params.outcome.errorMessage,
          rawResponseJson: sanitizeKktPayloadForAudit(params.outcome.rawResponse),
        })
        .where(eq(fiscalAttempts.id, params.attemptId));

      await tx
        .update(fiscalReceipts)
        .set({
          fiscalStatus: 'unknown_outcome',
          rawResponse: sanitizeKktPayloadForAudit(params.outcome.rawResponse),
          version: sql`${fiscalReceipts.version} + 1`,
          updatedAt: now,
        })
        .where(eq(fiscalReceipts.id, params.receiptId));

      await tx
        .update(fiscalJobs)
        .set({
          status: 'awaiting_reconciliation',
          lastError: params.outcome.errorMessage,
          updatedAt: now,
        })
        .where(eq(fiscalJobs.id, params.jobId));

      await writeAuditLogStrict(
        {
          actorUserId: params.actor.userId,
          source: params.actor.auditSource,
          action: 'pos.fiscal.unknown_outcome',
          entityType: 'fiscal_receipt',
          entityId: params.receiptId,
          oldValues: { fiscalStatus: 'processing' },
          newValues: {
            fiscalStatus: 'unknown_outcome',
            attemptId: params.attemptId,
            errorCode: params.outcome.errorCode,
            errorMessage: params.outcome.errorMessage,
          },
          result: 'error',
          requestId: params.actor.requestId,
        },
        tx,
      );
    }

    const receipt = (await getFiscalReceiptDtoByIdRepo(params.receiptId, tx))!;
    const attempt = receipt.attempts.find((a) => a.id === params.attemptId) ?? null;
    return { receipt, attempt, notice };
  });
}

/**
 * Operator / protocol reconciliation of an unknown_outcome / requires_reconciliation attempt (BR-111).
 * Strictly requires pos.fiscal.reconcile.
 */
export async function reconcileFiscalAttemptService(
  actor: PosActorContext,
  attemptId: string,
  input: ReconcileFiscalAttemptInput,
): Promise<FiscalReceiptDto> {
  assertPosPermission(
    actor,
    'pos.fiscal.reconcile',
    'Сверка неопределённого исхода ККТ требует права "pos.fiscal.reconcile"',
  );

  return withTransaction(async (tx) => {
    const attRows = await tx
      .select()
      .from(fiscalAttempts)
      .where(eq(fiscalAttempts.id, attemptId))
      .limit(1);
    const attempt = attRows[0];
    if (!attempt) {
      throw new AppError(404, 'FISCAL_ATTEMPT_NOT_FOUND', 'Попытка фискализации не найдена');
    }

    if (
      attempt.dispatchState !== 'unknown_outcome' &&
      attempt.dispatchState !== 'requires_reconciliation' &&
      attempt.dispatchState !== 'sent_awaiting_ack'
    ) {
      throw new AppError(
        409,
        'FISCAL_ATTEMPT_NOT_RECONCILABLE',
        `Попытка в статусе "${attempt.dispatchState}" не требует сверки.`,
      );
    }

    const now = new Date();
    if (input.outcome === 'confirmed_fiscalized') {
      await tx
        .update(fiscalAttempts)
        .set({
          dispatchState: 'reconciled_confirmed',
          ackAt: now,
          reconciledByUserId: actor.userId,
          reconciledAt: now,
          reconciliationNote: input.reconciliationNote,
          reconciliationProofJson: {
            verificationSource: input.verificationSource,
            fnNumber: input.fnNumber,
            fdNumber: input.fdNumber,
            fpdCode: input.fpdCode,
            ofdUrl: input.ofdUrl ?? null,
          },
        })
        .where(eq(fiscalAttempts.id, attemptId));

      await tx
        .update(fiscalReceipts)
        .set({
          fiscalStatus: 'fiscalized',
          fnNumber: input.fnNumber!,
          fdNumber: input.fdNumber!,
          fpdCode: input.fpdCode!,
          ofdUrl: input.ofdUrl ?? null,
          fiscalDocumentDatetime: input.fiscalDocumentDatetime
            ? new Date(input.fiscalDocumentDatetime)
            : now,
          fiscalizedAt: now,
          version: sql`${fiscalReceipts.version} + 1`,
          updatedAt: now,
        })
        .where(eq(fiscalReceipts.id, attempt.fiscalReceiptId));

      await tx
        .update(fiscalJobs)
        .set({ status: 'completed', lastError: null, updatedAt: now })
        .where(eq(fiscalJobs.fiscalReceiptId, attempt.fiscalReceiptId));
    } else {
      await tx
        .update(fiscalAttempts)
        .set({
          dispatchState: 'reconciled_not_fiscalized',
          ackAt: now,
          reconciledByUserId: actor.userId,
          reconciledAt: now,
          reconciliationNote: input.reconciliationNote,
          reconciliationProofJson: {
            verificationSource: input.verificationSource,
            confirmedAbsentInFnOfd: true,
          },
        })
        .where(eq(fiscalAttempts.id, attemptId));

      await tx
        .update(fiscalReceipts)
        .set({
          fiscalStatus: 'failed',
          version: sql`${fiscalReceipts.version} + 1`,
          updatedAt: now,
        })
        .where(eq(fiscalReceipts.id, attempt.fiscalReceiptId));

      await tx
        .update(fiscalJobs)
        .set({
          status: 'failed_before_dispatch',
          lastError: `Сверка подтвердила отсутствие чека в ФН/ОФД: ${input.reconciliationNote}`,
          updatedAt: now,
        })
        .where(eq(fiscalJobs.fiscalReceiptId, attempt.fiscalReceiptId));
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: `pos.fiscal.reconcile.${input.outcome}`,
        entityType: 'fiscal_attempt',
        entityId: attemptId,
        oldValues: { dispatchState: attempt.dispatchState },
        newValues: {
          outcome: input.outcome,
          verificationSource: input.verificationSource,
          reconciliationNote: input.reconciliationNote,
          fnNumber: input.fnNumber ?? null,
          fdNumber: input.fdNumber ?? null,
          fpdCode: input.fpdCode ?? null,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return (await getFiscalReceiptDtoByIdRepo(attempt.fiscalReceiptId, tx))!;
  });
}

/**
 * Protocol-level status check on KKT for an unknown_outcome attempt (if supported by adapter).
 */
export async function queryFiscalAttemptStatusService(
  actor: PosActorContext,
  attemptId: string,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<FiscalStatusQueryResult> {
  assertAnyPosPermission(actor, ['pos.fiscal.reconcile', 'pos.fiscal.read']);

  const row = await withTransaction(async (tx) => {
    const rows = await tx
      .select()
      .from(fiscalAttempts)
      .where(eq(fiscalAttempts.id, attemptId))
      .limit(1);
    return rows[0] ?? null;
  });
  if (!row) {
    throw new AppError(404, 'FISCAL_ATTEMPT_NOT_FOUND', 'Попытка фискализации не найдена');
  }
  const receipt = await getFiscalReceiptDtoByIdRepo(row.fiscalReceiptId);
  if (!receipt || !receipt.kktRegistrationId) {
    return {
      supported: false,
      found: null,
      message: 'У чека не привязана карточка ККТ — протокольный запрос статуса невозможен.',
    };
  }
  const kkt = await getKktRegistrationByIdRepo(receipt.kktRegistrationId);
  if (!kkt) {
    return {
      supported: false,
      found: null,
      message: 'Карточка ККТ не найдена.',
    };
  }
  const adapter = adapterRegistry.resolve(kkt.adapterType);
  if (!adapter.supportsStatusQuery || !adapter.queryDocumentStatus) {
    return {
      supported: false,
      found: null,
      message: `Адаптер "${kkt.adapterType}" не поддерживает автоматический опрос статуса ФД — выполните ручную сверку в ФН/ОФД.`,
    };
  }
  return adapter.queryDocumentStatus(
    toFiscalAdapterTarget(kkt),
    row.idempotencyKey,
    row.requestSha256,
  );
}

/**
 * Safe retry after proved failed_before_dispatch / rejected_before_fd / reconciled_not_fiscalized (BR-111).
 * Strictly FORBIDS blind retry on unknown_outcome / sent_awaiting_ack / processing / fiscalized.
 */
export async function retryFiscalReceiptService(
  actor: PosActorContext,
  receiptId: string,
  input: RetryFiscalReceiptInput,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<{ receipt: FiscalReceiptDto; attempt: FiscalAttemptDto | null; notice: string | null }> {
  assertAnyPosPermission(actor, ['pos.fiscal.reconcile', 'pos.operate']);

  const receipt = await getFiscalReceiptDtoByIdRepo(receiptId);
  if (!receipt) {
    throw new AppError(404, 'FISCAL_RECEIPT_NOT_FOUND', 'Фискальный чек не найден');
  }

  const guard = canSafelyCreateRetryAttempt(receipt.fiscalStatus, receipt.attempts);
  if (!guard.allowed) {
    throw new AppError(409, 'BLIND_RETRY_FORBIDDEN', guard.reason!);
  }

  if (!receipt.kktRegistrationId) {
    throw new AppError(422, 'KKT_REGISTRATION_REQUIRED', 'К чеку не привязана активная ККТ');
  }
  const kkt = await getKktRegistrationByIdRepo(receipt.kktRegistrationId);
  if (!kkt || kkt.status !== 'active') {
    throw new AppError(409, 'KKT_REGISTRATION_INACTIVE', 'Регистрация ККТ неактивна');
  }

  // Reuse the immutable payload from the latest previous attempt (same tax snapshot, new attempt_no & idempotency_key)
  const prevAttemptRaw = await withTransaction(async (tx) => {
    const rows = await tx
      .select()
      .from(fiscalAttempts)
      .where(eq(fiscalAttempts.fiscalReceiptId, receiptId))
      .orderBy(desc(fiscalAttempts.attemptNo))
      .limit(1);
    return rows[0] ?? null;
  });

  if (!prevAttemptRaw) {
    throw new AppError(
      409,
      'NO_PRIOR_ATTEMPT_TO_RETRY',
      'Нет исходной попытки с проверенным пакетом ФФД. Запустите полную фискализацию документа.',
    );
  }

  const nextAttemptNo = prevAttemptRaw.attemptNo + 1;
  const retryPayload = {
    ...(prevAttemptRaw.requestPayloadJson as Record<string, unknown>),
    attemptIdempotencyKey: input.idempotencyKey,
  } as unknown as Parameters<ReturnType<FiscalAdapterRegistry['resolve']>['dispatchFiscalDocument']>[1];

  // TX 1: Outbox insert before calling KKT
  const outbox = await withTransaction(async (tx) => {
    // Re-check inside lock to prevent concurrent double retry
    const latestInLock = await tx
      .select({ dispatchState: fiscalAttempts.dispatchState })
      .from(fiscalAttempts)
      .where(eq(fiscalAttempts.fiscalReceiptId, receiptId));
    const recheck = canSafelyCreateRetryAttempt(
      receipt.fiscalStatus,
      latestInLock.map((r) => ({ dispatchState: r.dispatchState as FiscalAttemptState })),
    );
    if (!recheck.allowed) {
      throw new AppError(409, 'BLIND_RETRY_FORBIDDEN', recheck.reason!);
    }

    const [attemptRow] = await tx
      .insert(fiscalAttempts)
      .values({
        fiscalReceiptId: receiptId,
        attemptNo: nextAttemptNo,
        idempotencyKey: input.idempotencyKey,
        requestSha256: prevAttemptRaw.requestSha256,
        requestPayloadJson: retryPayload,
        adapterType: kkt.adapterType,
        dispatchState: 'sent_awaiting_ack',
        sentAt: new Date(),
      })
      .returning({ id: fiscalAttempts.id });

    await tx
      .update(fiscalReceipts)
      .set({ fiscalStatus: 'processing', updatedAt: new Date() })
      .where(eq(fiscalReceipts.id, receiptId));

    const [jobRow] = await tx
      .insert(fiscalJobs)
      .values({
        fiscalReceiptId: receiptId,
        fiscalAttemptId: attemptRow!.id,
        status: 'processing',
        attempts: nextAttemptNo,
      })
      .returning({ id: fiscalJobs.id });

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.fiscal.retry_dispatched',
        entityType: 'fiscal_attempt',
        entityId: attemptRow!.id,
        oldValues: { previousAttemptNo: prevAttemptRaw.attemptNo },
        newValues: {
          fiscalReceiptId: receiptId,
          attemptNo: nextAttemptNo,
          idempotencyKey: input.idempotencyKey,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return { attemptId: attemptRow!.id, jobId: jobRow!.id };
  });

  const adapter = adapterRegistry.resolve(kkt.adapterType);
  let outcome: FiscalDispatchOutcome;
  try {
    outcome = await adapter.dispatchFiscalDocument(toFiscalAdapterTarget(kkt), retryPayload);
  } catch (err) {
    outcome = {
      outcome: 'unknown_outcome',
      errorCode: 'KKT_TRANSPORT_EXCEPTION',
      errorMessage:
        err instanceof Error
          ? `Неопределённый исход при повторе: ${err.message}`
          : 'Неопределённый исход при повторной отправке в ККТ.',
      rawResponse: null,
    };
  }

  return commitDispatchOutcomeTx({
    actor,
    receiptId,
    attemptId: outbox.attemptId,
    jobId: outbox.jobId,
    outcome,
  });
}

export async function listFiscalReceiptsService(
  actor: PosActorContext,
  filters: {
    status?: string;
    documentType?: string;
    cashShiftId?: string;
    onlyReconciliationQueue?: boolean;
    limit?: number;
  } = {},
): Promise<FiscalReceiptDto[]> {
  assertAnyPosPermission(actor, ['pos.fiscal.read', 'pos.fiscal.reconcile', 'pos.kkt.manage']);
  return listFiscalReceiptsRepo(filters);
}

export async function getFiscalReceiptDetailService(
  actor: PosActorContext,
  receiptId: string,
): Promise<FiscalReceiptDto> {
  assertAnyPosPermission(actor, [
    'pos.fiscal.read',
    'pos.fiscal.reconcile',
    'pos.kkt.manage',
    'pos.operate',
  ]);
  const dto = await getFiscalReceiptDtoByIdRepo(receiptId);
  if (!dto) {
    throw new AppError(404, 'FISCAL_RECEIPT_NOT_FOUND', 'Фискальный чек не найден');
  }
  return dto;
}
