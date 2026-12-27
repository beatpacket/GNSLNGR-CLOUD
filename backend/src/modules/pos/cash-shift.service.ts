import { eq, sql } from 'drizzle-orm';
import type {
  CashShiftDto,
  CashShiftKktState,
  CashShiftOperationDto,
  CashShiftReconciliationStatus,
  CloseCashShiftInput,
  CreateCashShiftOperationInput,
  OpenCashShiftInput,
} from '../../../../shared/pos-stage4b.ts';
import { cashShiftOperations, cashShifts } from '../../db/schema/index.ts';
import { withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import { formatKopeksToMoney, parseMoneyToKopeks } from '../taxes/tax-normative.ts';
import {
  defaultFiscalAdapterRegistry,
  type FiscalAdapterRegistry,
  toFiscalAdapterTarget,
} from './fiscal-adapter.ts';
import {
  assertAnyPosPermission,
  assertPosPermission,
  type PosActorContext,
} from './kkt-management.service.ts';
import {
  computeShiftTotalsRepo,
  getActiveKktForRegisterRepo,
  getCashRegisterByIdRepo,
  getCashShiftDtoByIdRepo,
  listCashShiftsRepo,
} from './pos.repository.ts';

/* ============================================================================
 * Stage 4B — Cash Shift Lifecycle Service
 *
 * Key invariants:
 *   - At most ONE open shift per cash_register_id (enforced in TX + PG UNIQUE).
 *   - NEVER fakes KKT shift open/close status: records actual adapter result
 *     (opened_on_kkt / closed_on_kkt / kkt_unavailable / mismatch).
 *   - Tracks 24-hour shift duration limit (54-ФЗ) and cash reconciliation diff.
 *   - Every mutation is idempotent and audited via writeAuditLogStrict.
 * ============================================================================ */

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

export async function listCashShiftsService(
  actor: PosActorContext,
  filters: { cashRegisterId?: string; status?: string; limit?: number } = {},
): Promise<CashShiftDto[]> {
  assertAnyPosPermission(actor, ['pos.operate', 'pos.shift.manage', 'pos.fiscal.read', 'pos.kkt.manage']);
  return listCashShiftsRepo(filters);
}

export async function getCashShiftDetailService(
  actor: PosActorContext,
  shiftId: string,
): Promise<CashShiftDto> {
  assertAnyPosPermission(actor, ['pos.operate', 'pos.shift.manage', 'pos.fiscal.read', 'pos.kkt.manage']);
  const dto = await getCashShiftDtoByIdRepo(shiftId, true);
  if (!dto) {
    throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Кассовая смена не найдена');
  }
  return dto;
}

export async function openCashShiftService(
  actor: PosActorContext,
  input: OpenCashShiftInput,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<{ shift: CashShiftDto; kktMessage: string | null; idempotentReplay: boolean }> {
  assertPosPermission(
    actor,
    'pos.shift.manage',
    'Открытие кассовой смены требует права "pos.shift.manage"',
  );

  // Idempotent replay check before touching KKT
  const existingByKey = await withTransaction(async (tx) => {
    const res = await tx
      .select({ id: cashShifts.id })
      .from(cashShifts)
      .where(eq(cashShifts.idempotencyKey, input.idempotencyKey))
      .limit(1);
    return res[0]?.id ?? null;
  });

  if (existingByKey) {
    const existingDto = await getCashShiftDtoByIdRepo(existingByKey, true);
    if (existingDto) {
      return { shift: existingDto, kktMessage: null, idempotentReplay: true };
    }
  }

  // Validate register & active KKT registration before calling KKT adapter
  const reg = await getCashRegisterByIdRepo(input.cashRegisterId);
  if (!reg) {
    throw new AppError(404, 'CASH_REGISTER_NOT_FOUND', 'Касса не найдена');
  }
  if (!reg.isActive) {
    throw new AppError(409, 'CASH_REGISTER_INACTIVE', 'Касса отключена — открытие смены невозможно');
  }

  const activeKkt = await getActiveKktForRegisterRepo(input.cashRegisterId);

  // Query KKT adapter outside DB transaction (honest state: never pretend KKT opened if unavailable)
  let kktShiftState: CashShiftKktState = 'not_verified';
  let kktShiftNumber: number | null = null;
  let kktMessage: string | null = null;

  if (activeKkt) {
    const adapter = adapterRegistry.resolve(activeKkt.adapterType);
    const kktOpen = await adapter.openKktShift(
      toFiscalAdapterTarget(activeKkt),
      actor.fullName ?? null,
    );
    kktMessage = kktOpen.message;
    if (kktOpen.outcome === 'opened_on_kkt') {
      kktShiftState = 'opened_on_kkt';
      kktShiftNumber = kktOpen.kktShiftNumber;
    } else if (kktOpen.outcome === 'rejected') {
      throw new AppError(
        409,
        'KKT_SHIFT_OPEN_REJECTED',
        `ККТ отклонила открытие смены: ${kktOpen.message}`,
      );
    } else {
      kktShiftState = 'kkt_unavailable';
    }
  } else {
    kktShiftState = 'not_verified';
    kktMessage =
      'Смена открыта в режиме без ККТ (нефискальный учёт). Продажи, возвраты и учёт наличных работают полностью; после заполнения профиля ИП и подключения ККТ фискализация включится автоматически.';
  }

  const openedShift = await withTransaction(async (tx) => {
    // Lock register row to serialize shift number allocation & single-open-shift invariant
    await tx.execute(sql`SELECT id FROM cash_registers WHERE id = ${input.cashRegisterId}::uuid FOR UPDATE`);

    const openCheck = await tx.execute(sql`
      SELECT id, shift_number
      FROM cash_shifts
      WHERE cash_register_id = ${input.cashRegisterId}::uuid
        AND status = 'open'
      LIMIT 1
    `);
    const existingOpen = normalizeRows<{ id: string; shift_number: number }>(openCheck)[0];
    if (existingOpen) {
      throw new AppError(
        409,
        'CASH_SHIFT_ALREADY_OPEN',
        `На этой кассе уже открыта смена №${existingOpen.shift_number}. Сначала закройте текущую смену.`,
        { openShiftId: existingOpen.id },
      );
    }

    const nextNumRes = await tx.execute(sql`
      SELECT COALESCE(MAX(shift_number), 0)::int + 1 AS next_num
      FROM cash_shifts
      WHERE cash_register_id = ${input.cashRegisterId}::uuid
    `);
    const nextShiftNumber = normalizeRows<{ next_num: number }>(nextNumRes)[0]?.next_num ?? 1;

    const [inserted] = await tx
      .insert(cashShifts)
      .values({
        cashRegisterId: input.cashRegisterId,
        kktRegistrationId: activeKkt?.id ?? null,
        shiftNumber: nextShiftNumber,
        kktShiftNumber,
        kktShiftState,
        openedByUserId: actor.userId,
        maxDurationHours: input.maxDurationHours,
        openingCash: input.openingCash,
        status: 'open',
        reconciliationStatus: 'not_reconciled',
        idempotencyKey: input.idempotencyKey,
      })
      .returning({ id: cashShifts.id });

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.cash_shift.open',
        entityType: 'cash_shift',
        entityId: inserted!.id,
        oldValues: null,
        newValues: {
          cashRegisterId: input.cashRegisterId,
          shiftNumber: nextShiftNumber,
          openingCash: input.openingCash,
          kktRegistrationId: activeKkt?.id ?? null,
          kktShiftState,
          kktShiftNumber,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return (await getCashShiftDtoByIdRepo(inserted!.id, true, tx))!;
  });

  return { shift: openedShift, kktMessage, idempotentReplay: false };
}

export async function addCashShiftOperationService(
  actor: PosActorContext,
  shiftId: string,
  input: CreateCashShiftOperationInput,
): Promise<{ operation: CashShiftOperationDto; shift: CashShiftDto; idempotentReplay: boolean }> {
  assertPosPermission(actor, 'pos.shift.manage');

  return withTransaction(async (tx) => {
    const existingOp = await tx
      .select()
      .from(cashShiftOperations)
      .where(eq(cashShiftOperations.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (existingOp[0]) {
      const shiftDto = (await getCashShiftDtoByIdRepo(existingOp[0].cashShiftId, true, tx))!;
      return {
        operation: {
          id: existingOp[0].id,
          cashShiftId: existingOp[0].cashShiftId,
          operationType: existingOp[0].operationType as 'cash_in' | 'cash_out',
          amount: existingOp[0].amount,
          reason: existingOp[0].reason,
          actorUserId: existingOp[0].actorUserId,
          actorName: actor.fullName ?? null,
          idempotencyKey: existingOp[0].idempotencyKey,
          createdAt: existingOp[0].createdAt.toISOString(),
        },
        shift: shiftDto,
        idempotentReplay: true,
      };
    }

    const lockRes = await tx.execute(sql`
      SELECT id, status, opening_cash::text AS opening_cash
      FROM cash_shifts
      WHERE id = ${shiftId}::uuid
      FOR UPDATE
    `);
    const locked = normalizeRows<{ id: string; status: string; opening_cash: string }>(lockRes)[0];
    if (!locked) {
      throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Кассовая смена не найдена');
    }
    if (locked.status !== 'open') {
      throw new AppError(
        409,
        'CASH_SHIFT_CLOSED',
        'Нельзя выполнять внесение/изъятие наличных в закрытой кассовой смене',
      );
    }

    // Prevent cash_out exceeding current computed cash in drawer
    if (input.operationType === 'cash_out') {
      const totals = await computeShiftTotalsRepo(shiftId, locked.opening_cash, tx);
      const currentCash = parseMoneyToKopeks(totals.computedExpectedCash);
      const outKopeks = parseMoneyToKopeks(input.amount);
      if (outKopeks > currentCash) {
        throw new AppError(
          422,
          'INSUFFICIENT_DRAWER_CASH',
          `Сумма изъятия (${input.amount} ₽) превышает расчётный остаток наличных в кассе (${totals.computedExpectedCash} ₽).`,
        );
      }
    }

    const [inserted] = await tx
      .insert(cashShiftOperations)
      .values({
        cashShiftId: shiftId,
        operationType: input.operationType,
        amount: input.amount,
        reason: input.reason,
        actorUserId: actor.userId,
        idempotencyKey: input.idempotencyKey,
      })
      .returning();

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: `pos.cash_shift.${input.operationType}`,
        entityType: 'cash_shift_operation',
        entityId: inserted!.id,
        oldValues: null,
        newValues: {
          cashShiftId: shiftId,
          operationType: input.operationType,
          amount: input.amount,
          reason: input.reason,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const updatedShift = (await getCashShiftDtoByIdRepo(shiftId, true, tx))!;
    return {
      operation: {
        id: inserted!.id,
        cashShiftId: inserted!.cashShiftId,
        operationType: inserted!.operationType as 'cash_in' | 'cash_out',
        amount: inserted!.amount,
        reason: inserted!.reason,
        actorUserId: inserted!.actorUserId,
        actorName: actor.fullName ?? null,
        idempotencyKey: inserted!.idempotencyKey,
        createdAt: inserted!.createdAt.toISOString(),
      },
      shift: updatedShift,
      idempotentReplay: false,
    };
  });
}

export async function closeCashShiftService(
  actor: PosActorContext,
  shiftId: string,
  input: CloseCashShiftInput,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<{ shift: CashShiftDto; kktMessage: string | null }> {
  assertPosPermission(
    actor,
    'pos.shift.manage',
    'Закрытие кассовой смены требует права "pos.shift.manage"',
  );

  const preShift = await getCashShiftDtoByIdRepo(shiftId, false);
  if (!preShift) {
    throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Кассовая смена не найдена');
  }
  if (preShift.status !== 'open') {
    throw new AppError(409, 'CASH_SHIFT_ALREADY_CLOSED', 'Кассовая смена уже закрыта');
  }

  // Query KKT adapter to close shift / obtain Z-report (outside DB transaction)
  let nextKktShiftState: CashShiftKktState = preShift.kktShiftState;
  let kktReportJson: Record<string, unknown> | null = null;
  let kktMessage: string | null = null;

  const activeKkt = await getActiveKktForRegisterRepo(preShift.cashRegisterId);
  if (activeKkt) {
    const adapter = adapterRegistry.resolve(activeKkt.adapterType);
    const kktClose = await adapter.closeKktShift(
      toFiscalAdapterTarget(activeKkt),
      actor.fullName ?? null,
    );
    kktMessage = kktClose.message;
    if (kktClose.outcome === 'closed_on_kkt') {
      nextKktShiftState = 'closed_on_kkt';
      kktReportJson = kktClose.reportJson;
    } else if (kktClose.outcome === 'rejected') {
      throw new AppError(
        409,
        'KKT_SHIFT_CLOSE_REJECTED',
        `ККТ отклонила закрытие смены: ${kktClose.message}`,
      );
    } else {
      nextKktShiftState = 'kkt_unavailable';
    }
  } else {
    nextKktShiftState = 'not_verified';
    kktMessage = 'Смена закрыта в режиме без ККТ (Z-отчёт не формировался).';
  }

  const closedShift = await withTransaction(async (tx) => {
    const lockRes = await tx.execute(sql`
      SELECT id, status, version, opening_cash::text AS opening_cash
      FROM cash_shifts
      WHERE id = ${shiftId}::uuid
      FOR UPDATE
    `);
    const locked = normalizeRows<{
      id: string;
      status: string;
      version: number;
      opening_cash: string;
    }>(lockRes)[0];

    if (!locked) {
      throw new AppError(404, 'CASH_SHIFT_NOT_FOUND', 'Кассовая смена не найдена');
    }
    if (locked.status !== 'open') {
      throw new AppError(409, 'CASH_SHIFT_ALREADY_CLOSED', 'Кассовая смена уже закрыта');
    }
    if (input.expectedVersion !== undefined && locked.version !== input.expectedVersion) {
      throw new AppError(
        409,
        'CASH_SHIFT_VERSION_CONFLICT',
        `Конфликт версий смены (ожидалась v${input.expectedVersion}, текущая v${locked.version})`,
      );
    }

    const totals = await computeShiftTotalsRepo(shiftId, locked.opening_cash, tx);
    const expectedKopeks = parseMoneyToKopeks(totals.computedExpectedCash);
    const actualKopeks = parseMoneyToKopeks(input.actualCash);
    const diffKopeks = actualKopeks - expectedKopeks;

    let reconciliationStatus: CashShiftReconciliationStatus;
    if (nextKktShiftState === 'kkt_unavailable') {
      reconciliationStatus = 'kkt_unavailable';
    } else if (diffKopeks !== 0n || totals.unresolvedFiscalCount > 0) {
      reconciliationStatus = 'discrepancy';
    } else if (nextKktShiftState === 'not_verified') {
      reconciliationStatus = 'not_reconciled';
    } else {
      reconciliationStatus = 'matched';
    }

    await tx
      .update(cashShifts)
      .set({
        status: 'closed',
        closedByUserId: actor.userId,
        closedAt: new Date(),
        expectedCash: formatKopeksToMoney(expectedKopeks),
        actualCash: formatKopeksToMoney(actualKopeks),
        cashDiff: formatKopeksToMoney(diffKopeks),
        kktShiftState: nextKktShiftState,
        kktReportJson,
        reconciliationStatus,
        closingNote: input.closingNote ?? null,
        version: locked.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(cashShifts.id, shiftId));

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.cash_shift.close',
        entityType: 'cash_shift',
        entityId: shiftId,
        oldValues: { status: 'open', version: locked.version },
        newValues: {
          status: 'closed',
          expectedCash: formatKopeksToMoney(expectedKopeks),
          actualCash: formatKopeksToMoney(actualKopeks),
          cashDiff: formatKopeksToMoney(diffKopeks),
          kktShiftState: nextKktShiftState,
          reconciliationStatus,
          unresolvedFiscalCount: totals.unresolvedFiscalCount,
          closingNote: input.closingNote ?? null,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return (await getCashShiftDtoByIdRepo(shiftId, true, tx))!;
  });

  return { shift: closedShift, kktMessage };
}
