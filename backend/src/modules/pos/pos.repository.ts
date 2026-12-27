import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type {
  CashRegisterDto,
  CashShiftDto,
  CashShiftKktState,
  CashShiftOperationDto,
  CashShiftOperationType,
  CashShiftReconciliationStatus,
  CashShiftStatus,
  FiscalAttemptDto,
  FiscalAttemptState,
  FiscalReceiptDto,
  FiscalReceiptKind,
  FiscalReceiptStatus,
  KktAdapterType,
  KktConnectionConfig,
  KktConnectionMode,
  KktHealthStatus,
  KktRegistrationDto,
  KktRegistrationStatus,
  PosOperationFiscalFilter,
  PosOperationListItemDto,
  PosPaymentMethod,
  PosPaymentStatus,
  PosPaymentTransactionDto,
} from '../../../../shared/pos-stage4b.ts';
import type { FutureTaxSnapshotContract } from '../../../../shared/taxes-stage4b0.ts';
import {
  cashRegisters,
  cashShiftOperations,
  cashShifts,
  fiscalAttempts,
  fiscalJobs,
  fiscalReceipts,
  kktRegistrations,
  posPaymentTransactions,
  systemSettings,
  users,
  warehouses,
} from '../../db/schema/index.ts';
import { db, type DbExecutor } from '../../infrastructure/database/pool.ts';
import { formatKopeksToMoney, parseMoneyToKopeks } from '../taxes/tax-normative.ts';

/* ============================================================================
 * Stage 4B — POS, KKT Registrations, Cash Shifts & Fiscalization Repository
 * Strictly parameterized Drizzle ORM queries.
 * ============================================================================ */

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function mapKktRowToDto(
  row: typeof kktRegistrations.$inferSelect,
  extra?: {
    cashRegisterCode?: string | null;
    cashRegisterName?: string | null;
    warehouseId?: string | null;
    warehouseName?: string | null;
  },
): KktRegistrationDto {
  const cfg = (row.connectionConfigJson ?? {}) as Partial<KktConnectionConfig>;
  return {
    id: row.id,
    cashRegisterId: row.cashRegisterId,
    cashRegisterCode: extra?.cashRegisterCode ?? null,
    cashRegisterName: extra?.cashRegisterName ?? null,
    warehouseId: extra?.warehouseId ?? null,
    warehouseName: extra?.warehouseName ?? null,
    rnm: row.rnm,
    serialNumber: row.serialNumber,
    fnSerial: row.fnSerial,
    vendorName: row.vendorName,
    modelName: row.modelName,
    adapterType: row.adapterType as KktAdapterType,
    connectionMode: row.connectionMode as KktConnectionMode,
    connectionConfig: {
      endpointHost: cfg.endpointHost ?? null,
      endpointPort: cfg.endpointPort ?? null,
      devicePath: cfg.devicePath ?? null,
      timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : 15000,
      secretEnvVarName: cfg.secretEnvVarName ?? null,
      ofdName: cfg.ofdName ?? null,
      ofdInn: cfg.ofdInn ?? null,
    },
    ffdVersion: row.ffdVersion as '1.05' | '1.1' | '1.2',
    firmwareVersion: row.firmwareVersion ?? null,
    registeredSnoMask1062: row.registeredSnoMask1062,
    supportsVat22: row.supportsVat22,
    supportsAusnBits: row.supportsAusnBits,
    supportsMarking: row.supportsMarking,
    validFrom: row.validFrom,
    validTo: row.validTo ?? null,
    status: row.status as KktRegistrationStatus,
    lastHealthCheckAt: row.lastHealthCheckAt ? row.lastHealthCheckAt.toISOString() : null,
    lastHealthStatus: row.lastHealthStatus as KktHealthStatus,
    lastHealthMessage: row.lastHealthMessage ?? null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    verifiedByUserId: row.verifiedByUserId ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listCashRegistersRepo(
  executor: DbExecutor = db,
): Promise<CashRegisterDto[]> {
  const regs = await executor
    .select({
      reg: cashRegisters,
      warehouseName: warehouses.name,
    })
    .from(cashRegisters)
    .leftJoin(warehouses, eq(cashRegisters.warehouseId, warehouses.id))
    .orderBy(cashRegisters.code);

  const kkts = await executor
    .select()
    .from(kktRegistrations)
    .where(eq(kktRegistrations.status, 'active'));

  const openShifts = await executor
    .select({
      shift: cashShifts,
      openedByName: users.fullName,
    })
    .from(cashShifts)
    .leftJoin(users, eq(cashShifts.openedByUserId, users.id))
    .where(eq(cashShifts.status, 'open'));

  const kktByRegister = new Map(kkts.map((k) => [k.cashRegisterId, k]));
  const shiftByRegister = new Map(openShifts.map((s) => [s.shift.cashRegisterId, s]));

  return regs.map(({ reg, warehouseName }) => {
    const kkt = kktByRegister.get(reg.id);
    const open = shiftByRegister.get(reg.id);
    return {
      id: reg.id,
      warehouseId: reg.warehouseId,
      warehouseName: warehouseName ?? null,
      code: reg.code,
      name: reg.name,
      locationAddress: reg.locationAddress ?? null,
      isActive: reg.isActive,
      version: reg.version,
      activeKktRegistration: kkt
        ? mapKktRowToDto(kkt, {
            cashRegisterCode: reg.code,
            cashRegisterName: reg.name,
            warehouseId: reg.warehouseId,
            warehouseName: warehouseName ?? null,
          })
        : null,
      openShiftId: open?.shift.id ?? null,
      openShiftNumber: open?.shift.shiftNumber ?? null,
      openShiftOpenedAt: open?.shift.openedAt ? open.shift.openedAt.toISOString() : null,
      openShiftOpenedByName: open?.openedByName ?? null,
      createdAt: reg.createdAt.toISOString(),
      updatedAt: reg.updatedAt.toISOString(),
    };
  });
}

export async function getCashRegisterByIdRepo(
  id: string,
  executor: DbExecutor = db,
): Promise<typeof cashRegisters.$inferSelect | null> {
  const rows = await executor
    .select()
    .from(cashRegisters)
    .where(eq(cashRegisters.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function listKktRegistrationsRepo(
  filters: { cashRegisterId?: string; status?: string } = {},
  executor: DbExecutor = db,
): Promise<KktRegistrationDto[]> {
  const conditions = [];
  if (filters.cashRegisterId) {
    conditions.push(eq(kktRegistrations.cashRegisterId, filters.cashRegisterId));
  }
  if (filters.status) {
    conditions.push(eq(kktRegistrations.status, filters.status));
  }

  const rows = await executor
    .select({
      kkt: kktRegistrations,
      cashRegisterCode: cashRegisters.code,
      cashRegisterName: cashRegisters.name,
      warehouseId: cashRegisters.warehouseId,
      warehouseName: warehouses.name,
    })
    .from(kktRegistrations)
    .leftJoin(cashRegisters, eq(kktRegistrations.cashRegisterId, cashRegisters.id))
    .leftJoin(warehouses, eq(cashRegisters.warehouseId, warehouses.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(kktRegistrations.createdAt));

  return rows.map((r) =>
    mapKktRowToDto(r.kkt, {
      cashRegisterCode: r.cashRegisterCode,
      cashRegisterName: r.cashRegisterName,
      warehouseId: r.warehouseId,
      warehouseName: r.warehouseName,
    }),
  );
}

export async function getKktRegistrationByIdRepo(
  id: string,
  executor: DbExecutor = db,
): Promise<KktRegistrationDto | null> {
  const rows = await executor
    .select({
      kkt: kktRegistrations,
      cashRegisterCode: cashRegisters.code,
      cashRegisterName: cashRegisters.name,
      warehouseId: cashRegisters.warehouseId,
      warehouseName: warehouses.name,
    })
    .from(kktRegistrations)
    .leftJoin(cashRegisters, eq(kktRegistrations.cashRegisterId, cashRegisters.id))
    .leftJoin(warehouses, eq(cashRegisters.warehouseId, warehouses.id))
    .where(eq(kktRegistrations.id, id))
    .limit(1);

  if (!rows[0]) return null;
  return mapKktRowToDto(rows[0].kkt, {
    cashRegisterCode: rows[0].cashRegisterCode,
    cashRegisterName: rows[0].cashRegisterName,
    warehouseId: rows[0].warehouseId,
    warehouseName: rows[0].warehouseName,
  });
}

export async function getActiveKktForRegisterRepo(
  cashRegisterId: string,
  executor: DbExecutor = db,
): Promise<KktRegistrationDto | null> {
  const rows = await executor
    .select({
      kkt: kktRegistrations,
      cashRegisterCode: cashRegisters.code,
      cashRegisterName: cashRegisters.name,
      warehouseId: cashRegisters.warehouseId,
      warehouseName: warehouses.name,
    })
    .from(kktRegistrations)
    .leftJoin(cashRegisters, eq(kktRegistrations.cashRegisterId, cashRegisters.id))
    .leftJoin(warehouses, eq(cashRegisters.warehouseId, warehouses.id))
    .where(
      and(
        eq(kktRegistrations.cashRegisterId, cashRegisterId),
        eq(kktRegistrations.status, 'active'),
      ),
    )
    .limit(1);

  if (!rows[0]) return null;
  return mapKktRowToDto(rows[0].kkt, {
    cashRegisterCode: rows[0].cashRegisterCode,
    cashRegisterName: rows[0].cashRegisterName,
    warehouseId: rows[0].warehouseId,
    warehouseName: rows[0].warehouseName,
  });
}

export async function computeShiftTotalsRepo(
  shiftId: string,
  openingCash: string,
  executor: DbExecutor = db,
): Promise<CashShiftDto['totals']> {
  const payRes = await executor.execute(sql`
    SELECT
      document_type,
      payment_method,
      status,
      COALESCE(SUM(amount), 0)::text AS total_amount,
      COUNT(DISTINCT document_id)::int AS doc_count
    FROM pos_payment_transactions
    WHERE cash_shift_id = ${shiftId}::uuid
      AND status IN ('confirmed', 'refunded')
    GROUP BY document_type, payment_method, status
  `);

  const opsRes = await executor.execute(sql`
    SELECT
      operation_type,
      COALESCE(SUM(amount), 0)::text AS total_amount
    FROM cash_shift_operations
    WHERE cash_shift_id = ${shiftId}::uuid
    GROUP BY operation_type
  `);

  const fiscalRes = await executor.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE fiscal_status = 'fiscalized')::int AS fiscalized_count,
      COUNT(*) FILTER (
        WHERE fiscal_status IN ('pending', 'processing', 'unknown_outcome', 'requires_reconciliation', 'blocked_validation', 'failed', 'failed_before_dispatch')
      )::int AS unresolved_count
    FROM fiscal_receipts
    WHERE cash_shift_id = ${shiftId}::uuid
  `);

  const salesCountRes = await executor.execute(sql`
    SELECT
      (SELECT COUNT(*)::int FROM sales WHERE cash_shift_id = ${shiftId}::uuid AND status = 'posted') AS sales_count,
      (SELECT COALESCE(SUM(total_amount), 0)::text FROM sales WHERE cash_shift_id = ${shiftId}::uuid AND status = 'posted') AS sales_total,
      (SELECT COUNT(*)::int FROM returns WHERE cash_shift_id = ${shiftId}::uuid AND status = 'posted') AS returns_count,
      (SELECT COALESCE(SUM(total_amount), 0)::text FROM returns WHERE cash_shift_id = ${shiftId}::uuid AND status = 'posted') AS returns_total
  `);

  let cashSalesKopeks = 0n;
  let cardSalesKopeks = 0n;
  let sbpSalesKopeks = 0n;
  let cashRefundsKopeks = 0n;

  for (const row of normalizeRows<{
    document_type: string;
    payment_method: string;
    total_amount: string;
  }>(payRes)) {
    const k = parseMoneyToKopeks(row.total_amount);
    if (row.document_type === 'sale') {
      if (row.payment_method === 'cash') cashSalesKopeks += k;
      else if (row.payment_method === 'card') cardSalesKopeks += k;
      else if (row.payment_method === 'sbp') sbpSalesKopeks += k;
    } else if (row.document_type === 'return') {
      if (row.payment_method === 'cash') cashRefundsKopeks += k;
    }
  }

  let cashInKopeks = 0n;
  let cashOutKopeks = 0n;
  for (const row of normalizeRows<{ operation_type: string; total_amount: string }>(opsRes)) {
    const k = parseMoneyToKopeks(row.total_amount);
    if (row.operation_type === 'cash_in') cashInKopeks += k;
    else if (row.operation_type === 'cash_out') cashOutKopeks += k;
  }

  const openingKopeks = parseMoneyToKopeks(openingCash);
  const expectedKopeks =
    openingKopeks + cashSalesKopeks - cashRefundsKopeks + cashInKopeks - cashOutKopeks;

  const docRow = normalizeRows<{
    sales_count: number;
    sales_total: string;
    returns_count: number;
    returns_total: string;
  }>(salesCountRes)[0];

  const fisRow = normalizeRows<{
    fiscalized_count: number;
    unresolved_count: number;
  }>(fiscalRes)[0];

  return {
    salesCount: docRow?.sales_count ?? 0,
    salesTotal: formatKopeksToMoney(parseMoneyToKopeks(docRow?.sales_total ?? '0.00')),
    returnsCount: docRow?.returns_count ?? 0,
    returnsTotal: formatKopeksToMoney(parseMoneyToKopeks(docRow?.returns_total ?? '0.00')),
    cashSalesTotal: formatKopeksToMoney(cashSalesKopeks),
    cardSalesTotal: formatKopeksToMoney(cardSalesKopeks),
    sbpSalesTotal: formatKopeksToMoney(sbpSalesKopeks),
    cashRefundsTotal: formatKopeksToMoney(cashRefundsKopeks),
    cashInTotal: formatKopeksToMoney(cashInKopeks),
    cashOutTotal: formatKopeksToMoney(cashOutKopeks),
    computedExpectedCash: formatKopeksToMoney(expectedKopeks),
    fiscalizedReceiptsCount: fisRow?.fiscalized_count ?? 0,
    unresolvedFiscalCount: fisRow?.unresolved_count ?? 0,
  };
}

export async function getCashShiftDtoByIdRepo(
  shiftId: string,
  includeOperations: boolean = false,
  executor: DbExecutor = db,
): Promise<CashShiftDto | null> {
  const rows = await executor.execute(sql`
    SELECT
      cs.*,
      cr.code AS cash_register_code,
      cr.name AS cash_register_name,
      cr.warehouse_id AS warehouse_id,
      w.name AS warehouse_name,
      kr.rnm AS kkt_rnm,
      u_open.full_name AS opened_by_name,
      u_close.full_name AS closed_by_name
    FROM cash_shifts cs
    JOIN cash_registers cr ON cr.id = cs.cash_register_id
    LEFT JOIN warehouses w ON w.id = cr.warehouse_id
    LEFT JOIN kkt_registrations kr ON kr.id = cs.kkt_registration_id
    LEFT JOIN users u_open ON u_open.id = cs.opened_by_user_id
    LEFT JOIN users u_close ON u_close.id = cs.closed_by_user_id
    WHERE cs.id = ${shiftId}::uuid
    LIMIT 1
  `);

  const r = normalizeRows<Record<string, unknown>>(rows)[0];
  if (!r) return null;

  const openedAt = new Date(String(r['opened_at']));
  const closedAt = r['closed_at'] ? new Date(String(r['closed_at'])) : null;
  const endTs = closedAt ? closedAt.getTime() : Date.now();
  const durationMinutes = Math.max(0, Math.floor((endTs - openedAt.getTime()) / 60000));
  const maxDurationHours = Number(r['max_duration_hours'] ?? 24);
  const openingCash = String(r['opening_cash'] ?? '0.00');
  const totals = await computeShiftTotalsRepo(shiftId, openingCash, executor);

  let operations: CashShiftOperationDto[] | undefined;
  if (includeOperations) {
    const opsRows = await executor
      .select({
        op: cashShiftOperations,
        actorName: users.fullName,
      })
      .from(cashShiftOperations)
      .leftJoin(users, eq(cashShiftOperations.actorUserId, users.id))
      .where(eq(cashShiftOperations.cashShiftId, shiftId))
      .orderBy(desc(cashShiftOperations.createdAt));

    operations = opsRows.map((o) => ({
      id: o.op.id,
      cashShiftId: o.op.cashShiftId,
      operationType: o.op.operationType as CashShiftOperationType,
      amount: o.op.amount,
      reason: o.op.reason,
      actorUserId: o.op.actorUserId,
      actorName: o.actorName ?? null,
      idempotencyKey: o.op.idempotencyKey,
      createdAt: o.op.createdAt.toISOString(),
    }));
  }

  return {
    id: String(r['id']),
    cashRegisterId: String(r['cash_register_id']),
    cashRegisterCode: (r['cash_register_code'] as string) ?? null,
    cashRegisterName: (r['cash_register_name'] as string) ?? null,
    warehouseId: (r['warehouse_id'] as string) ?? null,
    warehouseName: (r['warehouse_name'] as string) ?? null,
    kktRegistrationId: (r['kkt_registration_id'] as string) ?? null,
    kktRnm: (r['kkt_rnm'] as string) ?? null,
    shiftNumber: Number(r['shift_number']),
    kktShiftNumber: r['kkt_shift_number'] != null ? Number(r['kkt_shift_number']) : null,
    kktShiftState: String(r['kkt_shift_state']) as CashShiftKktState,
    openedByUserId: String(r['opened_by_user_id']),
    openedByName: (r['opened_by_name'] as string) ?? null,
    closedByUserId: (r['closed_by_user_id'] as string) ?? null,
    closedByName: (r['closed_by_name'] as string) ?? null,
    openedAt: openedAt.toISOString(),
    closedAt: closedAt ? closedAt.toISOString() : null,
    maxDurationHours,
    durationMinutes,
    isDurationExceeded: String(r['status']) === 'open' && durationMinutes > maxDurationHours * 60,
    openingCash,
    expectedCash: r['expected_cash'] != null ? String(r['expected_cash']) : null,
    actualCash: r['actual_cash'] != null ? String(r['actual_cash']) : null,
    cashDiff: r['cash_diff'] != null ? String(r['cash_diff']) : null,
    reconciliationStatus: String(r['reconciliation_status']) as CashShiftReconciliationStatus,
    status: String(r['status']) as CashShiftStatus,
    closingNote: (r['closing_note'] as string) ?? null,
    version: Number(r['version'] ?? 1),
    totals,
    ...(operations ? { operations } : {}),
  };
}

export async function listCashShiftsRepo(
  filters: { cashRegisterId?: string; status?: string; limit?: number } = {},
  executor: DbExecutor = db,
): Promise<CashShiftDto[]> {
  const conditions = [];
  if (filters.cashRegisterId) {
    conditions.push(eq(cashShifts.cashRegisterId, filters.cashRegisterId));
  }
  if (filters.status) {
    conditions.push(eq(cashShifts.status, filters.status));
  }
  const rows = await executor
    .select({ id: cashShifts.id })
    .from(cashShifts)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(cashShifts.openedAt))
    .limit(filters.limit ?? 50);

  const out: CashShiftDto[] = [];
  for (const row of rows) {
    const dto = await getCashShiftDtoByIdRepo(row.id, false, executor);
    if (dto) out.push(dto);
  }
  return out;
}

export async function listFiscalAttemptsByReceiptIdsRepo(
  receiptIds: string[],
  executor: DbExecutor = db,
): Promise<Map<string, FiscalAttemptDto[]>> {
  const map = new Map<string, FiscalAttemptDto[]>();
  if (receiptIds.length === 0) return map;

  const rows = await executor
    .select({
      attempt: fiscalAttempts,
      reconciledByName: users.fullName,
    })
    .from(fiscalAttempts)
    .leftJoin(users, eq(fiscalAttempts.reconciledByUserId, users.id))
    .where(inArray(fiscalAttempts.fiscalReceiptId, receiptIds))
    .orderBy(fiscalAttempts.attemptNo);

  for (const r of rows) {
    const dto: FiscalAttemptDto = {
      id: r.attempt.id,
      fiscalReceiptId: r.attempt.fiscalReceiptId,
      attemptNo: r.attempt.attemptNo,
      idempotencyKey: r.attempt.idempotencyKey,
      requestSha256: r.attempt.requestSha256,
      adapterType: r.attempt.adapterType,
      dispatchState: r.attempt.dispatchState as FiscalAttemptState,
      sentAt: r.attempt.sentAt ? r.attempt.sentAt.toISOString() : null,
      ackAt: r.attempt.ackAt ? r.attempt.ackAt.toISOString() : null,
      errorCode: r.attempt.errorCode ?? null,
      errorMessage: r.attempt.errorMessage ?? null,
      reconciledByUserId: r.attempt.reconciledByUserId ?? null,
      reconciledByName: r.reconciledByName ?? null,
      reconciledAt: r.attempt.reconciledAt ? r.attempt.reconciledAt.toISOString() : null,
      reconciliationNote: r.attempt.reconciliationNote ?? null,
      createdAt: r.attempt.createdAt.toISOString(),
    };
    const arr = map.get(dto.fiscalReceiptId) ?? [];
    arr.push(dto);
    map.set(dto.fiscalReceiptId, arr);
  }
  return map;
}

export async function getFiscalReceiptDtoByIdRepo(
  receiptId: string,
  executor: DbExecutor = db,
): Promise<FiscalReceiptDto | null> {
  const res = await executor.execute(sql`
    SELECT
      fr.*,
      kr.rnm AS kkt_rnm,
      CASE
        WHEN fr.document_type = 'sale' THEN (SELECT s.sale_number FROM sales s WHERE s.id = fr.document_id)
        WHEN fr.document_type = 'return' THEN (SELECT ret.return_number FROM returns ret WHERE ret.id = fr.document_id)
        ELSE NULL
      END AS document_number
    FROM fiscal_receipts fr
    LEFT JOIN kkt_registrations kr ON kr.id = fr.kkt_registration_id
    WHERE fr.id = ${receiptId}::uuid
    LIMIT 1
  `);

  const r = normalizeRows<Record<string, unknown>>(res)[0];
  if (!r) return null;

  const attemptsMap = await listFiscalAttemptsByReceiptIdsRepo([receiptId], executor);
  return {
    id: String(r['id']),
    documentType: String(r['document_type']) as 'sale' | 'return',
    documentId: String(r['document_id']),
    documentNumber: (r['document_number'] as string) ?? null,
    originalFiscalReceiptId: (r['original_fiscal_receipt_id'] as string) ?? null,
    cashShiftId: (r['cash_shift_id'] as string) ?? null,
    kktRegistrationId: (r['kkt_registration_id'] as string) ?? null,
    kktRnm: (r['kkt_rnm'] as string) ?? null,
    preFiscalValidationLogId: (r['pre_fiscal_validation_log_id'] as string) ?? null,
    receiptKind: String(r['receipt_kind']) as FiscalReceiptKind,
    fiscalStatus: String(r['fiscal_status']) as FiscalReceiptStatus,
    totalAmount: String(r['total_amount']),
    fnNumber: (r['fn_number'] as string) ?? null,
    fdNumber: (r['fd_number'] as string) ?? null,
    fpdCode: (r['fpd_code'] as string) ?? null,
    ofdUrl: (r['ofd_url'] as string) ?? null,
    fiscalDocumentDatetime: r['fiscal_document_datetime']
      ? new Date(String(r['fiscal_document_datetime'])).toISOString()
      : null,
    taxSnapshot: (r['tax_snapshot_json'] ?? null) as FutureTaxSnapshotContract | null,
    correctionBasis: (r['correction_basis_json'] ?? null) as Record<string, unknown> | null,
    fiscalizedAt: r['fiscalized_at'] ? new Date(String(r['fiscalized_at'])).toISOString() : null,
    version: Number(r['version'] ?? 1),
    createdAt: new Date(String(r['created_at'])).toISOString(),
    updatedAt: new Date(String(r['updated_at'])).toISOString(),
    attempts: attemptsMap.get(receiptId) ?? [],
  };
}

export async function listFiscalReceiptsRepo(
  filters: {
    status?: string;
    documentType?: string;
    cashShiftId?: string;
    onlyReconciliationQueue?: boolean;
    limit?: number;
  } = {},
  executor: DbExecutor = db,
): Promise<FiscalReceiptDto[]> {
  const conditions = [];
  if (filters.status) {
    conditions.push(eq(fiscalReceipts.fiscalStatus, filters.status));
  }
  if (filters.documentType) {
    conditions.push(eq(fiscalReceipts.documentType, filters.documentType));
  }
  if (filters.cashShiftId) {
    conditions.push(eq(fiscalReceipts.cashShiftId, filters.cashShiftId));
  }
  if (filters.onlyReconciliationQueue) {
    conditions.push(
      inArray(fiscalReceipts.fiscalStatus, ['unknown_outcome', 'requires_reconciliation']),
    );
  }

  const rows = await executor
    .select({ id: fiscalReceipts.id })
    .from(fiscalReceipts)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(fiscalReceipts.createdAt))
    .limit(filters.limit ?? 100);

  const out: FiscalReceiptDto[] = [];
  for (const row of rows) {
    const dto = await getFiscalReceiptDtoByIdRepo(row.id, executor);
    if (dto) out.push(dto);
  }
  return out;
}

export async function listPosOperationsRepo(
  filters: {
    fiscalFilter?: PosOperationFiscalFilter;
    documentType?: 'all' | 'sale' | 'return';
    cashShiftId?: string;
    search?: string;
    limit?: number;
  } = {},
  executor: DbExecutor = db,
): Promise<PosOperationListItemDto[]> {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const searchPattern = filters.search?.trim() ? `%${filters.search.trim().toLowerCase()}%` : null;

  const res = await executor.execute(sql`
    WITH combined AS (
      SELECT
        'sale'::text AS document_type,
        s.id AS document_id,
        s.sale_number AS document_number,
        s.sold_at AS document_date,
        s.status AS operational_status,
        s.total_amount::text AS total_amount,
        s.payment_method_summary,
        c.full_name AS customer_name,
        s.warehouse_id,
        w.name AS warehouse_name,
        s.cash_shift_id
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN warehouses w ON w.id = s.warehouse_id
      WHERE s.source = 'erp'
      UNION ALL
      SELECT
        'return'::text AS document_type,
        r.id AS document_id,
        r.return_number AS document_number,
        r.returned_at AS document_date,
        r.status AS operational_status,
        r.total_amount::text AS total_amount,
        r.refund_method_summary AS payment_method_summary,
        c.full_name AS customer_name,
        r.warehouse_id,
        w.name AS warehouse_name,
        r.cash_shift_id
      FROM returns r
      LEFT JOIN customers c ON c.id = r.customer_id
      LEFT JOIN warehouses w ON w.id = r.warehouse_id
      WHERE r.source = 'erp' AND r.return_type = 'customer_return'
    ),
    enriched AS (
      SELECT
        cb.*,
        fr.id AS fiscal_receipt_id,
        COALESCE(fr.fiscal_status, 'not_started') AS fiscal_status,
        fr.fn_number,
        fr.fd_number,
        fr.fpd_code,
        EXISTS (
          SELECT 1
          FROM fiscal_attempts fa
          WHERE fa.fiscal_receipt_id = fr.id
            AND fa.dispatch_state IN ('pending', 'processing', 'sent_awaiting_ack', 'unknown_outcome', 'requires_reconciliation')
        ) AS has_unresolved_attempt,
        (
          SELECT fa2.error_message
          FROM fiscal_attempts fa2
          WHERE fa2.fiscal_receipt_id = fr.id
          ORDER BY fa2.attempt_no DESC
          LIMIT 1
        ) AS latest_error_message,
        COALESCE(li.items_count, 0)::int AS items_count,
        COALESCE(li.items_json, '[]'::jsonb) AS items_json
      FROM combined cb
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*)::int AS items_count,
          jsonb_agg(
            jsonb_build_object(
              'productName', sub.product_name,
              'qty', sub.qty,
              'lineTotal', sub.line_total
            )
            ORDER BY sub.sort_id
          ) AS items_json
        FROM (
          SELECT
            si.id AS sort_id,
            COALESCE(si.product_name_snapshot, p.name, 'Товар') AS product_name,
            si.qty::text AS qty,
            si.line_total::text AS line_total
          FROM sale_items si
          LEFT JOIN products p ON p.id = si.product_id
          WHERE cb.document_type = 'sale' AND si.sale_id = cb.document_id
          UNION ALL
          SELECT
            ri.id AS sort_id,
            COALESCE(ri.product_name_snapshot, p.name, 'Товар') AS product_name,
            ri.qty::text AS qty,
            ri.line_total::text AS line_total
          FROM return_items ri
          LEFT JOIN products p ON p.id = ri.product_id
          WHERE cb.document_type = 'return' AND ri.return_id = cb.document_id
          LIMIT 20
        ) sub
      ) li ON TRUE
      LEFT JOIN LATERAL (
        SELECT *
        FROM fiscal_receipts fr0
        WHERE fr0.document_type = cb.document_type
          AND fr0.document_id = cb.document_id
        ORDER BY fr0.created_at DESC
        LIMIT 1
      ) fr ON TRUE
    )
    SELECT *
    FROM enriched
    WHERE (${filters.documentType ?? 'all'}::text = 'all' OR document_type = ${filters.documentType ?? 'all'}::text)
      AND (${filters.cashShiftId ?? null}::uuid IS NULL OR cash_shift_id = ${filters.cashShiftId ?? null}::uuid)
      AND (
        ${filters.fiscalFilter ?? 'all'}::text = 'all'
        OR (${filters.fiscalFilter ?? 'all'}::text = 'failed' AND fiscal_status IN ('failed', 'failed_before_dispatch'))
        OR fiscal_status = ${filters.fiscalFilter ?? 'all'}::text
      )
      AND (
        ${searchPattern}::text IS NULL
        OR lower(document_number) LIKE ${searchPattern}
        OR lower(COALESCE(customer_name, '')) LIKE ${searchPattern}
        OR lower(COALESCE(fn_number, '')) LIKE ${searchPattern}
        OR lower(COALESCE(fd_number, '')) LIKE ${searchPattern}
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(items_json) elem
          WHERE lower(COALESCE(elem->>'productName', '')) LIKE ${searchPattern}
        )
      )
    ORDER BY document_date DESC
    LIMIT ${limit}
  `);

  return normalizeRows<Record<string, unknown>>(res).map((r) => {
    const rawItems = Array.isArray(r['items_json']) ? (r['items_json'] as unknown[]) : [];
    const itemsPreview = rawItems
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => ({
        productName: String(x['productName'] ?? 'Товар'),
        qty: String(x['qty'] ?? '0'),
        lineTotal: String(x['lineTotal'] ?? '0'),
      }));
    return {
      documentType: String(r['document_type']) as 'sale' | 'return',
      documentId: String(r['document_id']),
      documentNumber: String(r['document_number']),
      documentDate: new Date(String(r['document_date'])).toISOString(),
      operationalStatus: String(r['operational_status']),
      totalAmount: String(r['total_amount']),
      paymentMethodSummary: (r['payment_method_summary'] as string) ?? null,
      customerName: (r['customer_name'] as string) ?? null,
      warehouseId: String(r['warehouse_id']),
      warehouseName: (r['warehouse_name'] as string) ?? null,
      cashShiftId: (r['cash_shift_id'] as string) ?? null,
      fiscalStatus: String(r['fiscal_status']) as FiscalReceiptStatus | 'not_started',
      fiscalReceiptId: (r['fiscal_receipt_id'] as string) ?? null,
      fnNumber: (r['fn_number'] as string) ?? null,
      fdNumber: (r['fd_number'] as string) ?? null,
      fpdCode: (r['fpd_code'] as string) ?? null,
      hasUnresolvedAttempt: Boolean(r['has_unresolved_attempt']),
      latestErrorMessage: (r['latest_error_message'] as string) ?? null,
      itemsCount: Number(r['items_count'] ?? itemsPreview.length),
      itemsPreview,
    };
  });
}

export async function getPosPaymentsForDocumentRepo(
  documentType: 'sale' | 'return',
  documentId: string,
  executor: DbExecutor = db,
): Promise<PosPaymentTransactionDto[]> {
  const rows = await executor
    .select()
    .from(posPaymentTransactions)
    .where(
      and(
        eq(posPaymentTransactions.documentType, documentType),
        eq(posPaymentTransactions.documentId, documentId),
      ),
    )
    .orderBy(posPaymentTransactions.createdAt);

  return rows.map((p) => ({
    id: p.id,
    cashShiftId: p.cashShiftId,
    documentType: p.documentType as 'sale' | 'return',
    documentId: p.documentId,
    paymentMethod: p.paymentMethod as PosPaymentMethod,
    amount: p.amount,
    status: p.status as PosPaymentStatus,
    terminalProvider: p.terminalProvider ?? null,
    externalTxId: p.externalTxId ?? null,
    createdAt: p.createdAt.toISOString(),
  }));
}

export async function getPosSystemFlagsRepo(
  executor: DbExecutor = db,
): Promise<{ posWebEnabled: boolean; posWindowsEnabled: boolean; fiscalMode: string }> {
  const rows = await executor
    .select()
    .from(systemSettings)
    .where(inArray(systemSettings.key, ['pos_web_enabled', 'pos_windows_enabled', 'pos_fiscal_mode']));

  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    posWebEnabled: map.get('pos_web_enabled') !== false,
    posWindowsEnabled: map.get('pos_windows_enabled') === true,
    fiscalMode: typeof map.get('pos_fiscal_mode') === 'string' ? (map.get('pos_fiscal_mode') as string) : 'disabled_dev',
  };
}

export async function getFiscalQueueCountersRepo(
  executor: DbExecutor = db,
): Promise<{
  reconciliationQueueCount: number;
  unknownOutcomeCount: number;
  failedFiscalCount: number;
}> {
  const res = await executor.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE fiscal_status IN ('unknown_outcome', 'requires_reconciliation'))::int AS reconciliation_count,
      COUNT(*) FILTER (WHERE fiscal_status = 'unknown_outcome')::int AS unknown_count,
      COUNT(*) FILTER (WHERE fiscal_status IN ('failed', 'failed_before_dispatch', 'blocked_validation'))::int AS failed_count
    FROM fiscal_receipts
  `);
  const row = normalizeRows<{
    reconciliation_count: number;
    unknown_count: number;
    failed_count: number;
  }>(res)[0];
  return {
    reconciliationQueueCount: row?.reconciliation_count ?? 0,
    unknownOutcomeCount: row?.unknown_count ?? 0,
    failedFiscalCount: row?.failed_count ?? 0,
  };
}

export async function hasUnresolvedFiscalAttemptForDocumentRepo(
  documentType: 'sale' | 'return',
  documentId: string,
  executor: DbExecutor = db,
): Promise<boolean> {
  const res = await executor.execute(sql`
    SELECT EXISTS (
      SELECT 1
      FROM fiscal_receipts fr
      JOIN fiscal_attempts fa ON fa.fiscal_receipt_id = fr.id
      WHERE fr.document_type = ${documentType}
        AND fr.document_id = ${documentId}::uuid
        AND fa.dispatch_state IN ('pending', 'processing', 'sent_awaiting_ack', 'unknown_outcome', 'requires_reconciliation')
    ) AS has_unresolved
  `);
  const row = normalizeRows<{ has_unresolved: boolean }>(res)[0];
  return Boolean(row?.has_unresolved);
}

export async function getFiscalizedReceiptForSaleRepo(
  saleId: string,
  executor: DbExecutor = db,
): Promise<FiscalReceiptDto | null> {
  const rows = await executor
    .select({ id: fiscalReceipts.id })
    .from(fiscalReceipts)
    .where(
      and(
        eq(fiscalReceipts.documentType, 'sale'),
        eq(fiscalReceipts.documentId, saleId),
        eq(fiscalReceipts.receiptKind, 'sell'),
        eq(fiscalReceipts.fiscalStatus, 'fiscalized'),
      ),
    )
    .orderBy(desc(fiscalReceipts.createdAt))
    .limit(1);

  if (!rows[0]) return null;
  return getFiscalReceiptDtoByIdRepo(rows[0].id, executor);
}

export async function listFiscalJobsRepo(
  limit: number = 50,
  executor: DbExecutor = db,
) {
  return executor
    .select()
    .from(fiscalJobs)
    .orderBy(desc(fiscalJobs.createdAt))
    .limit(limit);
}
