import { sql } from 'drizzle-orm';
import type {
  NpdIncomeReceiptDto,
  TaxCalculationRunDto,
  TaxEventDto,
  TaxPeriodDto,
  TaxReconciliationDto,
  TaxRegisterDto,
  TaxRegisterEntryDto,
} from '../../../../shared/taxes-stage4d.ts';
import type { PermissionCode } from '../../../../shared/rbac.ts';
import { db, withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import { type TaxActorContext } from './tax-config.service.ts';
import { formatKopeksToMoney, parseMoneyToKopeks } from './tax-normative.ts';
import {
  buildTaxRegistersAndSummary,
  type EngineTaxEventInput,
  formatTaxRegisterCsv,
  formatTaxRegisterJson,
  resolveNpdReceiptRule,
} from './tax-registers-engine.ts';

/* ============================================================================
 * Stage 4D.1 — Transactional Service Layer for Tax Periods, Append-Only Events,
 * Versioned Calculation Runs, Registers, Reconciliations & Non-KKT NPD Journal
 *
 * Key guarantees:
 *   - ZERO mutations to warehouse, FIFO, sales, returns, POS, or management finance.
 *   - NEVER auto-loads CloudShop historical records (source = 'erp' only).
 *   - Strict RBAC: tax.read, tax.configure, tax.recalculate, tax.export, tax.period.lock.
 *   - Every mutation logs via writeAuditLogStrict in the same transaction.
 *   - Exact BigInt kopek math for totals & reconciliation diffs.
 * ============================================================================ */

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function assertPerm(actor: TaxActorContext, perm: PermissionCode, message: string): void {
  if (!actor.permissions.includes(perm)) {
    throw new AppError(403, 'FORBIDDEN', message, { requiredPermission: perm });
  }
}

function toIsoDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'string') return val.slice(0, 10);
  return String(val ?? '').slice(0, 10);
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date(0).toISOString();
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  return toIso(val);
}

async function getActiveTaxpayerProfileIdOrThrow(): Promise<string> {
  const res = await db.execute(sql`
    SELECT id FROM taxpayer_profiles WHERE is_active = TRUE LIMIT 1
  `);
  const row = normalizeRows<{ id: string }>(res)[0];
  if (!row) {
    throw new AppError(
      422,
      'TAXPAYER_PROFILE_MISSING',
      'Не создан активный профиль налогоплательщика ИП. Сначала заполните вкладку «Налоги → Обзор».',
    );
  }
  return row.id;
}

function mapTaxPeriod(r: Record<string, unknown>): TaxPeriodDto {
  return {
    id: String(r['id']),
    taxpayerProfileId: String(r['taxpayer_profile_id']),
    periodType: r['period_type'] as TaxPeriodDto['periodType'],
    periodCode: String(r['period_code']),
    dateFrom: toIsoDate(r['date_from']),
    dateTo: toIsoDate(r['date_to']),
    status: r['status'] as TaxPeriodDto['status'],
    lockedByUserId: (r['locked_by_user_id'] as string | null) ?? null,
    lockedAt: toIsoOrNull(r['locked_at']),
    reopenReason: (r['reopen_reason'] as string | null) ?? null,
    createdAt: toIso(r['created_at']),
  };
}

function mapTaxEvent(r: Record<string, unknown>): TaxEventDto {
  return {
    id: String(r['id']),
    taxpayerProfileId: String(r['taxpayer_profile_id']),
    eventType: r['event_type'] as TaxEventDto['eventType'],
    operationDate: toIso(r['operation_date']),
    paymentDate: toIsoOrNull(r['payment_date']),
    recognitionDate: r['recognition_date'] ? toIsoDate(r['recognition_date']) : null,
    amount: String(r['amount']),
    vatAmount: (r['vat_amount'] as string | null) ?? null,
    taxRegimeId: String(r['tax_regime_id']),
    taxRegimeCode: (r['tax_regime_code'] as string | null) ?? null,
    taxRegimeVersionId: String(r['tax_regime_version_id']),
    taxVatProfileId: (r['tax_vat_profile_id'] as string | null) ?? null,
    patentId: (r['patent_id'] as string | null) ?? null,
    activityTypeId: (r['activity_type_id'] as string | null) ?? null,
    sourceDocumentType: String(r['source_document_type']),
    sourceDocumentId: String(r['source_document_id']),
    sourceLineId: (r['source_line_id'] as string | null) ?? null,
    fiscalReceiptId: (r['fiscal_receipt_id'] as string | null) ?? null,
    npdIncomeReceiptId: (r['npd_income_receipt_id'] as string | null) ?? null,
    ruleResolutionSnapshot: (r['rule_resolution_snapshot'] as Record<string, unknown>) ?? {},
    isReversal: Boolean(r['is_reversal']),
    reversalOfEventId: (r['reversal_of_event_id'] as string | null) ?? null,
    idempotencyKey: String(r['idempotency_key']),
    sourceOrigin: r['source_origin'] as TaxEventDto['sourceOrigin'],
    createdAt: toIso(r['created_at']),
  };
}

function mapCalcRun(r: Record<string, unknown>): TaxCalculationRunDto {
  return {
    id: String(r['id']),
    taxpayerProfileId: String(r['taxpayer_profile_id']),
    taxPeriodId: String(r['tax_period_id']),
    runKind: r['run_kind'] as TaxCalculationRunDto['runKind'],
    status: r['status'] as TaxCalculationRunDto['status'],
    isCurrent: Boolean(r['is_current']),
    supersedesRunId: (r['supersedes_run_id'] as string | null) ?? null,
    inputWatermarkAt: toIso(r['input_watermark_at']),
    summaryJson: (r['summary_json'] as Record<string, unknown> | null) ?? null,
    reason: (r['reason'] as string | null) ?? null,
    triggeredByUserId: (r['triggered_by_user_id'] as string | null) ?? null,
    startedAt: toIso(r['started_at']),
    finishedAt: toIsoOrNull(r['finished_at']),
    errorMessage: (r['error_message'] as string | null) ?? null,
  };
}

function mapRegister(r: Record<string, unknown>): TaxRegisterDto {
  return {
    id: String(r['id']),
    taxPeriodId: String(r['tax_period_id']),
    calculationRunId: String(r['calculation_run_id']),
    registerType: r['register_type'] as TaxRegisterDto['registerType'],
    taxRegimeId: (r['tax_regime_id'] as string | null) ?? null,
    totalsJson: (r['totals_json'] as Record<string, unknown>) ?? {},
    formatVersion: String(r['format_version']),
    generatedAt: toIso(r['generated_at']),
  };
}

function mapRegisterEntry(r: Record<string, unknown>): TaxRegisterEntryDto {
  return {
    id: String(r['id']),
    taxRegisterId: String(r['tax_register_id']),
    taxEventId: (r['tax_event_id'] as string | null) ?? null,
    entrySeq: Number(r['entry_seq']),
    entryDate: toIsoDate(r['entry_date']),
    docBasisText: String(r['doc_basis_text']),
    description: String(r['description']),
    incomeAmount: String(r['income_amount']),
    expenseAmount: String(r['expense_amount']),
    pendingExpenseAmount: String(r['pending_expense_amount']),
    allocationSharePct: (r['allocation_share_pct'] as string | null) ?? null,
    deductibilityStatus: r['deductibility_status'] as TaxRegisterEntryDto['deductibilityStatus'],
    metaJson: (r['meta_json'] as Record<string, unknown> | null) ?? null,
  };
}

function mapReconciliation(r: Record<string, unknown>): TaxReconciliationDto {
  return {
    id: String(r['id']),
    taxPeriodId: String(r['tax_period_id']),
    reconciliationType: r['reconciliation_type'] as TaxReconciliationDto['reconciliationType'],
    status: r['status'] as TaxReconciliationDto['status'],
    expectedAmount: (r['expected_amount'] as string | null) ?? null,
    actualAmount: (r['actual_amount'] as string | null) ?? null,
    diffAmount: (r['diff_amount'] as string | null) ?? null,
    detailsJson: (r['details_json'] as Record<string, unknown> | null) ?? null,
    resolvedByUserId: (r['resolved_by_user_id'] as string | null) ?? null,
    resolvedAt: toIsoOrNull(r['resolved_at']),
    resolutionNote: (r['resolution_note'] as string | null) ?? null,
    createdAt: toIso(r['created_at']),
  };
}

function mapNpdReceipt(r: Record<string, unknown>): NpdIncomeReceiptDto {
  return {
    id: String(r['id']),
    taxpayerProfileId: String(r['taxpayer_profile_id']),
    sourceDocumentType: r['source_document_type'] as 'sale' | 'return',
    sourceDocumentId: String(r['source_document_id']),
    counterpartyType: r['counterparty_type'] as NpdIncomeReceiptDto['counterpartyType'],
    operationAmount: String(r['operation_amount']),
    paymentDate: toIsoDate(r['payment_date']),
    appliedRatePct: String(r['applied_rate_pct']),
    status: r['status'] as NpdIncomeReceiptDto['status'],
    externalReceiptUuid: (r['external_receipt_uuid'] as string | null) ?? null,
    registeredAt: toIsoOrNull(r['registered_at']),
    cancelledReason: (r['cancelled_reason'] as string | null) ?? null,
    note: (r['note'] as string | null) ?? null,
    createdAt: toIso(r['created_at']),
  };
}

/* ----------------------------------------------------------------------------
 * 1. Tax Periods
 * ---------------------------------------------------------------------------- */

export async function listTaxPeriodsService(actor: TaxActorContext): Promise<TaxPeriodDto[]> {
  assertPerm(actor, 'tax.read', 'Требуется право tax.read.');
  const res = await db.execute(sql`
    SELECT * FROM tax_periods ORDER BY date_from DESC, period_code DESC
  `);
  return normalizeRows<Record<string, unknown>>(res).map(mapTaxPeriod);
}

export async function createTaxPeriodService(
  actor: TaxActorContext,
  input: {
    periodType: TaxPeriodDto['periodType'];
    periodCode: string;
    dateFrom: string;
    dateTo: string;
  },
): Promise<TaxPeriodDto> {
  assertPerm(actor, 'tax.configure', 'Создание налогового периода требует права tax.configure.');
  const profileId = await getActiveTaxpayerProfileIdOrThrow();

  return withTransaction(async (tx) => {
    const ins = await tx.execute(sql`
      INSERT INTO tax_periods (
        taxpayer_profile_id, period_type, period_code, date_from, date_to, status, created_by_user_id
      ) VALUES (
        ${profileId}::uuid, ${input.periodType}, ${input.periodCode},
        ${input.dateFrom}::date, ${input.dateTo}::date, 'open', ${actor.userId}::uuid
      )
      RETURNING *
    `);
    const row = normalizeRows<Record<string, unknown>>(ins)[0]!;
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'tax_period.created',
        entityType: 'tax_period',
        entityId: String(row['id']),
        newValues: input,
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return mapTaxPeriod(row);
  });
}

export async function transitionTaxPeriodStatusService(
  actor: TaxActorContext,
  periodId: string,
  input: { action: 'close' | 'lock' | 'reopen'; reason?: string },
): Promise<TaxPeriodDto> {
  assertPerm(
    actor,
    'tax.period.lock',
    'Закрытие, блокировка или открытие налогового периода требует права tax.period.lock.',
  );
  if (input.action === 'reopen' && (!input.reason || input.reason.trim().length < 3)) {
    throw new AppError(
      422,
      'REOPEN_REASON_REQUIRED',
      'Для разблокировки налогового периода обязательно укажите причину (BR-103).',
    );
  }

  return withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT * FROM tax_periods WHERE id = ${periodId}::uuid FOR UPDATE
    `);
    const cur = normalizeRows<Record<string, unknown>>(curRes)[0];
    if (!cur) {
      throw new AppError(404, 'TAX_PERIOD_NOT_FOUND', 'Налоговый период не найден.');
    }

    const nextStatus =
      input.action === 'close' ? 'closed' : input.action === 'lock' ? 'locked' : 'open';
    const updRes = await tx.execute(sql`
      UPDATE tax_periods
      SET
        status = ${nextStatus},
        locked_by_user_id = ${nextStatus === 'locked' ? sql`${actor.userId}::uuid` : sql`NULL`},
        locked_at = ${nextStatus === 'locked' ? sql`now()` : sql`NULL`},
        reopen_reason = ${input.action === 'reopen' ? input.reason!.trim() : cur['reopen_reason']},
        updated_at = now()
      WHERE id = ${periodId}::uuid
      RETURNING *
    `);
    const updated = normalizeRows<Record<string, unknown>>(updRes)[0]!;
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: `tax_period.${input.action}`,
        entityType: 'tax_period',
        entityId: periodId,
        oldValues: { status: cur['status'] },
        newValues: { status: nextStatus, reason: input.reason ?? null },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return mapTaxPeriod(updated);
  });
}

/* ----------------------------------------------------------------------------
 * 2. Append-Only Tax Events (ERP-only, zero CloudShop auto-import)
 * ---------------------------------------------------------------------------- */

export async function listTaxEventsService(
  actor: TaxActorContext,
  filters: { dateFrom?: string; dateTo?: string; limit?: number },
): Promise<TaxEventDto[]> {
  assertPerm(actor, 'tax.read', 'Требуется право tax.read.');
  const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
  const res = await db.execute(sql`
    SELECT te.*, tr.code AS tax_regime_code
    FROM tax_events te
    INNER JOIN tax_regimes tr ON tr.id = te.tax_regime_id
    WHERE (${filters.dateFrom ?? null}::date IS NULL OR COALESCE(te.recognition_date, te.operation_date::date) >= ${filters.dateFrom ?? null}::date)
      AND (${filters.dateTo ?? null}::date IS NULL OR COALESCE(te.recognition_date, te.operation_date::date) <= ${filters.dateTo ?? null}::date)
    ORDER BY COALESCE(te.recognition_date, te.operation_date::date) DESC, te.created_at DESC
    LIMIT ${limit}
  `);
  return normalizeRows<Record<string, unknown>>(res).map(mapTaxEvent);
}

export async function createManualTaxEventService(
  actor: TaxActorContext,
  input: {
    eventType: TaxEventDto['eventType'];
    operationDate: string;
    paymentDate?: string | null;
    recognitionDate?: string | null;
    amount: string;
    vatAmount?: string | null;
    taxRegimeId: string;
    taxRegimeVersionId: string;
    taxVatProfileId?: string | null;
    patentId?: string | null;
    activityTypeId?: string | null;
    sourceDocumentType: string;
    sourceDocumentId: string;
    reason: string;
    reversalOfEventId?: string | null;
    idempotencyKey: string;
  },
): Promise<{ item: TaxEventDto; idempotentReplay: boolean }> {
  assertPerm(
    actor,
    'tax.configure',
    'Создание ручной налоговой корректировки требует права tax.configure.',
  );
  const profileId = await getActiveTaxpayerProfileIdOrThrow();

  return withTransaction(async (tx) => {
    const existing = await tx.execute(sql`
      SELECT te.*, tr.code AS tax_regime_code
      FROM tax_events te
      INNER JOIN tax_regimes tr ON tr.id = te.tax_regime_id
      WHERE te.idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    const found = normalizeRows<Record<string, unknown>>(existing)[0];
    if (found) {
      return { item: mapTaxEvent(found), idempotentReplay: true };
    }

    const ins = await tx.execute(sql`
      INSERT INTO tax_events (
        taxpayer_profile_id, event_type, operation_date, payment_date, recognition_date,
        amount, vat_amount, tax_regime_id, tax_regime_version_id, tax_vat_profile_id,
        patent_id, activity_type_id, source_document_type, source_document_id,
        rule_resolution_snapshot, is_reversal, reversal_of_event_id,
        idempotency_key, source_origin, created_by_user_id
      ) VALUES (
        ${profileId}::uuid, ${input.eventType}, ${input.operationDate}::timestamptz,
        ${input.paymentDate ? sql`${input.paymentDate}::timestamptz` : sql`NULL`},
        ${input.recognitionDate ? sql`${input.recognitionDate}::date` : sql`NULL`},
        ${input.amount}::numeric(14,2),
        ${input.vatAmount ? sql`${input.vatAmount}::numeric(14,2)` : sql`NULL`},
        ${input.taxRegimeId}::uuid, ${input.taxRegimeVersionId}::uuid,
        ${input.taxVatProfileId ? sql`${input.taxVatProfileId}::uuid` : sql`NULL`},
        ${input.patentId ? sql`${input.patentId}::uuid` : sql`NULL`},
        ${input.activityTypeId ? sql`${input.activityTypeId}::uuid` : sql`NULL`},
        ${input.sourceDocumentType}, ${input.sourceDocumentId}::uuid,
        ${JSON.stringify({ reason: input.reason })}::jsonb,
        ${Boolean(input.reversalOfEventId)},
        ${input.reversalOfEventId ? sql`${input.reversalOfEventId}::uuid` : sql`NULL`},
        ${input.idempotencyKey}, 'manual_adjustment', ${actor.userId}::uuid
      )
      RETURNING *
    `);
    const created = normalizeRows<Record<string, unknown>>(ins)[0]!;
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'tax_event.manual_created',
        entityType: 'tax_event',
        entityId: String(created['id']),
        newValues: { eventType: input.eventType, amount: input.amount, reason: input.reason },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return { item: mapTaxEvent(created), idempotentReplay: false };
  });
}

/**
 * Ingests ERP-origin fiscalized receipts (sales & returns) into append-only tax_events.
 * Strictly ignores CloudShop history (source = 'cloudshop') and pre-cutover test rows.
 * Idempotent via UNIQUE idempotency_key.
 */
export async function ingestTaxEventsFromErpService(
  actor: TaxActorContext,
  input: { taxPeriodId: string; dateFrom?: string; dateTo?: string },
): Promise<{ inserted: number; skipped: number }> {
  assertPerm(
    actor,
    'tax.recalculate',
    'Синхронизация налоговых событий требует права tax.recalculate.',
  );

  return withTransaction(async (tx) => {
    const periodRes = await tx.execute(sql`
      SELECT * FROM tax_periods WHERE id = ${input.taxPeriodId}::uuid FOR UPDATE
    `);
    const periodRow = normalizeRows<Record<string, unknown>>(periodRes)[0];
    if (!periodRow) {
      throw new AppError(404, 'TAX_PERIOD_NOT_FOUND', 'Налоговый период не найден.');
    }
    if (periodRow['status'] === 'locked') {
      throw new AppError(
        409,
        'TAX_PERIOD_LOCKED',
        'Налоговый период заблокирован. Разблокируйте период (tax.period.lock) с указанием причины.',
      );
    }

    const profileId = String(periodRow['taxpayer_profile_id']);
    const dateFrom = input.dateFrom ?? toIsoDate(periodRow['date_from']);
    const dateTo = input.dateTo ?? toIsoDate(periodRow['date_to']);

    const receiptsRes = await tx.execute(sql`
      SELECT
        fr.id AS fiscal_receipt_id,
        fr.document_type,
        fr.document_id,
        fr.receipt_kind,
        fr.total_amount::text AS total_amount,
        fr.total_vat_amount::text AS total_vat_amount,
        fr.tax_snapshot_json,
        COALESCE(fr.fiscal_document_datetime, fr.created_at) AS op_at,
        tr.id AS tax_regime_id,
        trv.id AS tax_regime_version_id
      FROM fiscal_receipts fr
      LEFT JOIN sales s ON fr.document_type = 'sale' AND s.id = fr.document_id
      LEFT JOIN returns ret ON fr.document_type = 'return' AND ret.id = fr.document_id
      INNER JOIN tax_regimes tr ON tr.code = (fr.tax_snapshot_json ->> 'resolvedRegimeCode')
      INNER JOIN tax_regime_versions trv ON trv.id = NULLIF(fr.tax_snapshot_json ->> 'regimeVersionId', '')::uuid
      WHERE fr.status = 'fiscalized'
        AND COALESCE(fr.fiscal_document_datetime, fr.created_at)::date BETWEEN ${dateFrom}::date AND ${dateTo}::date
        AND (
          (fr.document_type = 'sale' AND s.source = 'erp' AND s.is_pre_cutover_test = FALSE)
          OR (fr.document_type = 'return' AND ret.source = 'erp' AND ret.is_pre_cutover_test = FALSE)
        )
    `);

    const receipts = normalizeRows<Record<string, unknown>>(receiptsRes);
    let inserted = 0;
    let skipped = 0;

    for (const r of receipts) {
      const receiptId = String(r['fiscal_receipt_id']);
      const docType = String(r['document_type']);
      const docId = String(r['document_id']);
      const idemKey = `fiscal_receipt:${receiptId}`;
      const isReturn = docType === 'return';
      const eventType = isReturn ? 'income_reversal' : 'income';
      const opAt = toIso(r['op_at']);
      const recDate = opAt.slice(0, 10);

      const ins = await tx.execute(sql`
        INSERT INTO tax_events (
          taxpayer_profile_id, event_type, operation_date, payment_date, recognition_date,
          amount, vat_amount, tax_regime_id, tax_regime_version_id,
          source_document_type, source_document_id, fiscal_receipt_id,
          rule_resolution_snapshot, is_reversal, idempotency_key, source_origin, created_by_user_id
        ) VALUES (
          ${profileId}::uuid, ${eventType}, ${opAt}::timestamptz, ${opAt}::timestamptz, ${recDate}::date,
          ${String(r['total_amount'])}::numeric(14,2),
          ${String(r['total_vat_amount'] ?? '0.00')}::numeric(14,2),
          ${String(r['tax_regime_id'])}::uuid, ${String(r['tax_regime_version_id'])}::uuid,
          ${docType}, ${docId}::uuid, ${receiptId}::uuid,
          ${JSON.stringify(r['tax_snapshot_json'] ?? {})}::jsonb,
          ${isReturn}, ${idemKey}, 'erp', ${actor.userId}::uuid
        )
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id
      `);
      if (normalizeRows(ins).length > 0) inserted += 1;
      else skipped += 1;
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'tax_events.ingested',
        entityType: 'tax_period',
        entityId: input.taxPeriodId,
        newValues: { dateFrom, dateTo, inserted, skipped },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return { inserted, skipped };
  });
}

/* ----------------------------------------------------------------------------
 * 3. Versioned Calculation Runs, Registers & Exports
 * ---------------------------------------------------------------------------- */

export async function runTaxCalculationService(
  actor: TaxActorContext,
  input: {
    taxPeriodId: string;
    runKind: TaxCalculationRunDto['runKind'];
    reason?: string;
  },
): Promise<{ run: TaxCalculationRunDto; registers: TaxRegisterDto[] }> {
  assertPerm(actor, 'tax.recalculate', 'Пересчёт налоговых регистров требует права tax.recalculate.');

  return withTransaction(async (tx) => {
    const periodRes = await tx.execute(sql`
      SELECT * FROM tax_periods WHERE id = ${input.taxPeriodId}::uuid FOR UPDATE
    `);
    const periodRow = normalizeRows<Record<string, unknown>>(periodRes)[0];
    if (!periodRow) {
      throw new AppError(404, 'TAX_PERIOD_NOT_FOUND', 'Налоговый период не найден.');
    }
    if (periodRow['status'] === 'locked') {
      throw new AppError(
        409,
        'TAX_PERIOD_LOCKED',
        'Нельзя пересчитывать заблокированный налоговый период. Сначала выполните разблокировку с причиной.',
      );
    }

    const profileId = String(periodRow['taxpayer_profile_id']);
    const dateFrom = toIsoDate(periodRow['date_from']);
    const dateTo = toIsoDate(periodRow['date_to']);
    const taxYear = Number.parseInt(dateFrom.slice(0, 4), 10);

    const eventsRes = await tx.execute(sql`
      SELECT te.*, tr.code AS tax_regime_code
      FROM tax_events te
      INNER JOIN tax_regimes tr ON tr.id = te.tax_regime_id
      WHERE te.taxpayer_profile_id = ${profileId}::uuid
        AND COALESCE(te.recognition_date, te.payment_date::date, te.operation_date::date) BETWEEN ${dateFrom}::date AND ${dateTo}::date
      ORDER BY COALESCE(te.recognition_date, te.operation_date::date) ASC, te.created_at ASC
    `);
    const eventInputs: EngineTaxEventInput[] = normalizeRows<Record<string, unknown>>(eventsRes).map(
      (r) => ({
        id: String(r['id']),
        eventType: r['event_type'] as EngineTaxEventInput['eventType'],
        operationDate: toIso(r['operation_date']),
        paymentDate: toIsoOrNull(r['payment_date']),
        recognitionDate: r['recognition_date'] ? toIsoDate(r['recognition_date']) : null,
        amount: String(r['amount']),
        vatAmount: (r['vat_amount'] as string | null) ?? null,
        taxRegimeId: String(r['tax_regime_id']),
        taxRegimeCode: String(r['tax_regime_code']),
        sourceDocumentType: String(r['source_document_type']),
        sourceDocumentId: String(r['source_document_id']),
        isReversal: Boolean(r['is_reversal']),
      }),
    );

    const computed = buildTaxRegistersAndSummary({
      taxYear,
      dateFrom,
      dateTo,
      events: eventInputs,
    });

    const prevRes = await tx.execute(sql`
      SELECT id FROM tax_calculation_runs
      WHERE tax_period_id = ${input.taxPeriodId}::uuid AND is_current = TRUE
      LIMIT 1
    `);
    const prevRunId = normalizeRows<{ id: string }>(prevRes)[0]?.id ?? null;

    if (prevRunId) {
      await tx.execute(sql`
        UPDATE tax_calculation_runs SET is_current = FALSE WHERE id = ${prevRunId}::uuid
      `);
    }

    const runIns = await tx.execute(sql`
      INSERT INTO tax_calculation_runs (
        taxpayer_profile_id, tax_period_id, run_kind, status, is_current,
        supersedes_run_id, input_watermark_at, summary_json, reason,
        triggered_by_user_id, started_at, finished_at
      ) VALUES (
        ${profileId}::uuid, ${input.taxPeriodId}::uuid, ${input.runKind}, 'completed', TRUE,
        ${prevRunId ? sql`${prevRunId}::uuid` : sql`NULL`}, now(),
        ${JSON.stringify(computed.summary)}::jsonb, ${input.reason ?? null},
        ${actor.userId}::uuid, now(), now()
      )
      RETURNING *
    `);
    const runRow = normalizeRows<Record<string, unknown>>(runIns)[0]!;
    const runId = String(runRow['id']);

    const registerDtos: TaxRegisterDto[] = [];
    for (const reg of computed.registers) {
      const regIns = await tx.execute(sql`
        INSERT INTO tax_registers (
          tax_period_id, calculation_run_id, register_type, tax_regime_id, totals_json, format_version
        ) VALUES (
          ${input.taxPeriodId}::uuid, ${runId}::uuid, ${reg.registerType},
          ${reg.taxRegimeId ? sql`${reg.taxRegimeId}::uuid` : sql`NULL`},
          ${JSON.stringify(reg.totalsJson)}::jsonb, ${reg.formatVersion}
        )
        RETURNING *
      `);
      const regRow = normalizeRows<Record<string, unknown>>(regIns)[0]!;
      const regId = String(regRow['id']);

      for (const entry of reg.entries) {
        await tx.execute(sql`
          INSERT INTO tax_register_entries (
            tax_register_id, tax_event_id, entry_seq, entry_date, doc_basis_text,
            description, income_amount, expense_amount, pending_expense_amount,
            allocation_share_pct, deductibility_status, meta_json
          ) VALUES (
            ${regId}::uuid,
            ${entry.taxEventId ? sql`${entry.taxEventId}::uuid` : sql`NULL`},
            ${entry.entrySeq}, ${entry.entryDate}::date, ${entry.docBasisText},
            ${entry.description},
            ${entry.incomeAmount}::numeric(14,2),
            ${entry.expenseAmount}::numeric(14,2),
            ${entry.pendingExpenseAmount}::numeric(14,2),
            ${entry.allocationSharePct ? sql`${entry.allocationSharePct}::numeric(7,4)` : sql`NULL`},
            ${entry.deductibilityStatus},
            ${entry.metaJson ? sql`${JSON.stringify(entry.metaJson)}::jsonb` : sql`NULL`}
          )
        `);
      }

      registerDtos.push(mapRegister(regRow));
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'tax_calculation.completed',
        entityType: 'tax_calculation_run',
        entityId: runId,
        newValues: { taxPeriodId: input.taxPeriodId, runKind: input.runKind, eventsCount: eventInputs.length },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return { run: mapCalcRun(runRow), registers: registerDtos };
  });
}

export async function listTaxRegistersService(
  actor: TaxActorContext,
  taxPeriodId: string,
): Promise<TaxRegisterDto[]> {
  assertPerm(actor, 'tax.read', 'Требуется право tax.read.');
  const res = await db.execute(sql`
    SELECT r.*
    FROM tax_registers r
    INNER JOIN tax_calculation_runs cr ON cr.id = r.calculation_run_id
    WHERE r.tax_period_id = ${taxPeriodId}::uuid AND cr.is_current = TRUE
    ORDER BY r.register_type ASC
  `);
  return normalizeRows<Record<string, unknown>>(res).map(mapRegister);
}

export async function getTaxRegisterEntriesService(
  actor: TaxActorContext,
  registerId: string,
): Promise<{ register: TaxRegisterDto; entries: TaxRegisterEntryDto[] }> {
  assertPerm(actor, 'tax.read', 'Требуется право tax.read.');
  const regRes = await db.execute(sql`
    SELECT * FROM tax_registers WHERE id = ${registerId}::uuid LIMIT 1
  `);
  const regRow = normalizeRows<Record<string, unknown>>(regRes)[0];
  if (!regRow) {
    throw new AppError(404, 'TAX_REGISTER_NOT_FOUND', 'Налоговый регистр не найден.');
  }
  const entRes = await db.execute(sql`
    SELECT * FROM tax_register_entries WHERE tax_register_id = ${registerId}::uuid ORDER BY entry_seq ASC
  `);
  return {
    register: mapRegister(regRow),
    entries: normalizeRows<Record<string, unknown>>(entRes).map(mapRegisterEntry),
  };
}

export async function exportTaxRegisterService(
  actor: TaxActorContext,
  registerId: string,
  format: 'csv' | 'json',
): Promise<{ contentType: string; filename: string; body: string }> {
  assertPerm(actor, 'tax.export', 'Экспорт налогового регистра требует права tax.export.');
  const regRes = await db.execute(sql`
    SELECT r.*, p.period_code, p.date_from, p.date_to
    FROM tax_registers r
    INNER JOIN tax_periods p ON p.id = r.tax_period_id
    WHERE r.id = ${registerId}::uuid
    LIMIT 1
  `);
  const regRow = normalizeRows<Record<string, unknown>>(regRes)[0];
  if (!regRow) {
    throw new AppError(404, 'TAX_REGISTER_NOT_FOUND', 'Налоговый регистр не найден.');
  }
  const entRes = await db.execute(sql`
    SELECT * FROM tax_register_entries WHERE tax_register_id = ${registerId}::uuid ORDER BY entry_seq ASC
  `);
  const entries = normalizeRows<Record<string, unknown>>(entRes).map(mapRegisterEntry);
  const periodCode = String(regRow['period_code']);
  const regType = String(regRow['register_type']);
  const safeCode = periodCode.replace(/[^a-zA-Z0-9_-]/g, '_');

  await withTransaction(async (tx) => {
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'tax_register.exported',
        entityType: 'tax_register',
        entityId: registerId,
        newValues: { format, registerType: regType, periodCode, entriesCount: entries.length },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  if (format === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `${regType}_${safeCode}.json`,
      body: formatTaxRegisterJson({
        registerType: regType,
        formatVersion: String(regRow['format_version']),
        periodCode,
        dateFrom: toIsoDate(regRow['date_from']),
        dateTo: toIsoDate(regRow['date_to']),
        totals: (regRow['totals_json'] as Record<string, unknown>) ?? {},
        entries: entries as unknown as Array<Record<string, unknown>>,
      }),
    };
  }

  return {
    contentType: 'text/csv; charset=utf-8',
    filename: `${regType}_${safeCode}.csv`,
    body: formatTaxRegisterCsv({
      registerType: regType,
      formatVersion: String(regRow['format_version']),
      periodCode,
      entries,
    }),
  };
}

/* ----------------------------------------------------------------------------
 * 4. Reconciliations (ERP <-> KKT/OFD <-> Bank & Unknown Fiscal Outcomes)
 * ---------------------------------------------------------------------------- */

export async function runTaxReconciliationsService(
  actor: TaxActorContext,
  taxPeriodId: string,
): Promise<TaxReconciliationDto[]> {
  assertPerm(actor, 'tax.recalculate', 'Запуск налоговых сверок требует права tax.recalculate.');

  return withTransaction(async (tx) => {
    const periodRes = await tx.execute(sql`
      SELECT * FROM tax_periods WHERE id = ${taxPeriodId}::uuid LIMIT 1
    `);
    const periodRow = normalizeRows<Record<string, unknown>>(periodRes)[0];
    if (!periodRow) {
      throw new AppError(404, 'TAX_PERIOD_NOT_FOUND', 'Налоговый период не найден.');
    }
    const dateFrom = toIsoDate(periodRow['date_from']);
    const dateTo = toIsoDate(periodRow['date_to']);

    // Compare ERP posted sales vs fiscalized KKT receipts (strictly source = 'erp')
    const sumsRes = await tx.execute(sql`
      SELECT
        COALESCE((
          SELECT SUM(total_amount)::text FROM sales
          WHERE source = 'erp' AND is_pre_cutover_test = FALSE AND status = 'posted'
            AND sold_at::date BETWEEN ${dateFrom}::date AND ${dateTo}::date
        ), '0.00') AS erp_sales,
        COALESCE((
          SELECT SUM(fr.total_amount)::text FROM fiscal_receipts fr
          INNER JOIN sales s ON fr.document_type = 'sale' AND s.id = fr.document_id
          WHERE fr.status = 'fiscalized' AND s.source = 'erp' AND s.is_pre_cutover_test = FALSE
            AND COALESCE(fr.fiscal_document_datetime, fr.created_at)::date BETWEEN ${dateFrom}::date AND ${dateTo}::date
        ), '0.00') AS kkt_sales,
        (
          SELECT count(*)::int FROM fiscal_attempts
          WHERE dispatch_state IN ('unknown_outcome', 'requires_reconciliation')
        ) AS unknown_cnt,
        COALESCE((
          SELECT SUM(amount)::text FROM payments
          WHERE source = 'erp' AND is_pre_cutover_test = FALSE AND status = 'posted' AND direction = 'inflow'
            AND payment_date::date BETWEEN ${dateFrom}::date AND ${dateTo}::date
        ), '0.00') AS bank_inflow
    `);
    const sums = normalizeRows<{
      erp_sales: string;
      kkt_sales: string;
      unknown_cnt: number;
      bank_inflow: string;
    }>(sumsRes)[0]!;

    const erpKop = parseMoneyToKopeks(sums.erp_sales);
    const kktKop = parseMoneyToKopeks(sums.kkt_sales);
    const bankKop = parseMoneyToKopeks(sums.bank_inflow);
    const kktDiff = erpKop - kktKop;
    const bankDiff = erpKop - bankKop;

    const checks: Array<{
      type: TaxReconciliationDto['reconciliationType'];
      status: TaxReconciliationDto['status'];
      expected: string | null;
      actual: string | null;
      diff: string | null;
      details: Record<string, unknown>;
    }> = [
      {
        type: 'erp_vs_kkt_ofd',
        status: kktDiff === 0n ? 'matched' : 'discrepancy',
        expected: formatKopeksToMoney(erpKop),
        actual: formatKopeksToMoney(kktKop),
        diff: formatKopeksToMoney(kktDiff),
        details: { dateFrom, dateTo },
      },
      {
        type: 'erp_vs_bank',
        status: bankDiff === 0n ? 'matched' : 'warning',
        expected: formatKopeksToMoney(erpKop),
        actual: formatKopeksToMoney(bankKop),
        diff: formatKopeksToMoney(bankDiff),
        details: { dateFrom, dateTo, note: 'Сравнение с проведёнными поступлениями Stage 4C.' },
      },
      {
        type: 'unknown_fiscal_outcomes',
        status: sums.unknown_cnt === 0 ? 'matched' : 'discrepancy',
        expected: '0.00',
        actual: `${sums.unknown_cnt}.00`,
        diff: `${sums.unknown_cnt}.00`,
        details: { unresolvedCount: sums.unknown_cnt },
      },
    ];

    const created: TaxReconciliationDto[] = [];
    for (const c of checks) {
      const ins = await tx.execute(sql`
        INSERT INTO tax_reconciliations (
          tax_period_id, reconciliation_type, status, expected_amount, actual_amount, diff_amount, details_json
        ) VALUES (
          ${taxPeriodId}::uuid, ${c.type}, ${c.status},
          ${c.expected}::numeric(14,2), ${c.actual}::numeric(14,2), ${c.diff}::numeric(14,2),
          ${JSON.stringify(c.details)}::jsonb
        )
        RETURNING *
      `);
      created.push(mapReconciliation(normalizeRows<Record<string, unknown>>(ins)[0]!));
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'tax_reconciliation.executed',
        entityType: 'tax_period',
        entityId: taxPeriodId,
        newValues: { count: created.length, unknownOutcomes: sums.unknown_cnt },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return created;
  });
}

export async function listTaxReconciliationsService(
  actor: TaxActorContext,
  taxPeriodId: string,
): Promise<TaxReconciliationDto[]> {
  assertPerm(actor, 'tax.read', 'Требуется право tax.read.');
  const res = await db.execute(sql`
    SELECT * FROM tax_reconciliations WHERE tax_period_id = ${taxPeriodId}::uuid ORDER BY created_at DESC
  `);
  return normalizeRows<Record<string, unknown>>(res).map(mapReconciliation);
}

export async function resolveTaxReconciliationService(
  actor: TaxActorContext,
  id: string,
  resolutionNote: string,
): Promise<TaxReconciliationDto> {
  assertPerm(actor, 'tax.configure', 'Закрытие расхождения сверки требует права tax.configure.');
  return withTransaction(async (tx) => {
    const upd = await tx.execute(sql`
      UPDATE tax_reconciliations
      SET status = 'resolved', resolved_by_user_id = ${actor.userId}::uuid, resolved_at = now(), resolution_note = ${resolutionNote}
      WHERE id = ${id}::uuid
      RETURNING *
    `);
    const row = normalizeRows<Record<string, unknown>>(upd)[0];
    if (!row) {
      throw new AppError(404, 'TAX_RECONCILIATION_NOT_FOUND', 'Запись сверки не найдена.');
    }
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'tax_reconciliation.resolved',
        entityType: 'tax_reconciliation',
        entityId: id,
        newValues: { resolutionNote },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return mapReconciliation(row);
  });
}

/* ----------------------------------------------------------------------------
 * 5. Separate Non-KKT NPD Journal (422-FZ, BR-110) — NEVER touches FiscalAdapter
 * ---------------------------------------------------------------------------- */

export async function listNpdReceiptsService(actor: TaxActorContext): Promise<NpdIncomeReceiptDto[]> {
  assertPerm(actor, 'tax.read', 'Требуется право tax.read.');
  const res = await db.execute(sql`
    SELECT * FROM npd_income_receipts ORDER BY payment_date DESC, created_at DESC LIMIT 200
  `);
  return normalizeRows<Record<string, unknown>>(res).map(mapNpdReceipt);
}

export async function createNpdReceiptService(
  actor: TaxActorContext,
  input: {
    sourceDocumentType: 'sale' | 'return';
    sourceDocumentId: string;
    counterpartyType: NpdIncomeReceiptDto['counterpartyType'];
    operationAmount: string;
    paymentDate: string;
    isResaleGoods: boolean;
    note?: string | null;
  },
): Promise<NpdIncomeReceiptDto> {
  assertPerm(actor, 'tax.configure', 'Регистрация операции НПД требует права tax.configure.');
  const profileId = await getActiveTaxpayerProfileIdOrThrow();
  const rule = resolveNpdReceiptRule({
    counterpartyType: input.counterpartyType,
    isResaleGoods: input.isResaleGoods,
  });

  return withTransaction(async (tx) => {
    const ins = await tx.execute(sql`
      INSERT INTO npd_income_receipts (
        taxpayer_profile_id, source_document_type, source_document_id, counterparty_type,
        operation_amount, payment_date, applied_rate_pct, status, note, created_by_user_id
      ) VALUES (
        ${profileId}::uuid, ${input.sourceDocumentType}, ${input.sourceDocumentId}::uuid,
        ${input.counterpartyType}, ${input.operationAmount}::numeric(14,2),
        ${input.paymentDate}::date, ${rule.ratePct}::numeric(5,2), ${rule.initialStatus},
        ${input.note ?? rule.reason}, ${actor.userId}::uuid
      )
      RETURNING *
    `);
    const row = normalizeRows<Record<string, unknown>>(ins)[0]!;
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'npd_receipt.created',
        entityType: 'npd_income_receipt',
        entityId: String(row['id']),
        newValues: { status: rule.initialStatus, ratePct: rule.ratePct, amount: input.operationAmount },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return mapNpdReceipt(row);
  });
}

export async function markNpdReceiptRegisteredService(
  actor: TaxActorContext,
  id: string,
  input: { externalReceiptUuid: string; registeredAt?: string; note?: string | null },
): Promise<NpdIncomeReceiptDto> {
  assertPerm(actor, 'tax.configure', 'Подтверждение внешнего чека НПД требует права tax.configure.');
  return withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT * FROM npd_income_receipts WHERE id = ${id}::uuid FOR UPDATE
    `);
    const cur = normalizeRows<Record<string, unknown>>(curRes)[0];
    if (!cur) {
      throw new AppError(404, 'NPD_RECEIPT_NOT_FOUND', 'Запись НПД не найдена.');
    }
    if (cur['status'] === 'blocked_resale') {
      throw new AppError(
        422,
        'NPD_RESALE_BLOCKED',
        'Нельзя отметить чек НПД по перепродаже чужих товаров (п. 2 ч. 2 ст. 4 422-ФЗ).',
      );
    }
    const upd = await tx.execute(sql`
      UPDATE npd_income_receipts
      SET
        status = 'registered_externally',
        external_receipt_uuid = ${input.externalReceiptUuid.trim()},
        registered_at = ${input.registeredAt ? sql`${input.registeredAt}::timestamptz` : sql`now()`},
        note = COALESCE(${input.note ?? null}, note),
        updated_at = now()
      WHERE id = ${id}::uuid
      RETURNING *
    `);
    const row = normalizeRows<Record<string, unknown>>(upd)[0]!;
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'npd_receipt.registered_externally',
        entityType: 'npd_income_receipt',
        entityId: id,
        newValues: { externalReceiptUuid: input.externalReceiptUuid.trim() },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return mapNpdReceipt(row);
  });
}

export async function markNpdReceiptCancelledService(
  actor: TaxActorContext,
  id: string,
  cancelledReason: string,
): Promise<NpdIncomeReceiptDto> {
  assertPerm(actor, 'tax.configure', 'Аннулирование записи НПД требует права tax.configure.');
  return withTransaction(async (tx) => {
    const upd = await tx.execute(sql`
      UPDATE npd_income_receipts
      SET status = 'cancelled_externally', cancelled_reason = ${cancelledReason}, updated_at = now()
      WHERE id = ${id}::uuid
      RETURNING *
    `);
    const row = normalizeRows<Record<string, unknown>>(upd)[0];
    if (!row) {
      throw new AppError(404, 'NPD_RECEIPT_NOT_FOUND', 'Запись НПД не найдена.');
    }
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'npd_receipt.cancelled_externally',
        entityType: 'npd_income_receipt',
        entityId: id,
        newValues: { cancelledReason },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
    return mapNpdReceipt(row);
  });
}
