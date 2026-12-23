import { eq, sql } from 'drizzle-orm';
import type { PermissionCode, RoleCode } from '../../../../shared/rbac.ts';
import type {
  CashRegisterDto,
  CreateCashRegisterInput,
  CreateKktRegistrationInput,
  KktRegistrationDto,
  UpdateCashRegisterInput,
  UpdateKktRegistrationInput,
} from '../../../../shared/pos-stage4b.ts';
import { cashRegisters, kktRegistrations, warehouses } from '../../db/schema/index.ts';
import { withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import type { ReversalAuditSource } from '../../services/stock-reversal.service.ts';
import {
  defaultFiscalAdapterRegistry,
  type FiscalAdapterRegistry,
  type FiscalDeviceHealthResult,
  sanitizeKktPayloadForAudit,
  toFiscalAdapterTarget,
} from './fiscal-adapter.ts';
import {
  getCashRegisterByIdRepo,
  getKktRegistrationByIdRepo,
  listCashRegistersRepo,
  listKktRegistrationsRepo,
} from './pos.repository.ts';

/* ============================================================================
 * Stage 4B — Cash Registers & KKT Registrations Management Service
 * Strictly enforces pos.kkt.manage RBAC, optimistic locking, secret-safe
 * configuration, and transactional writeAuditLogStrict.
 * ============================================================================ */

export interface PosActorContext {
  userId: string;
  fullName?: string | null;
  roles: readonly RoleCode[];
  permissions: readonly PermissionCode[];
  auditSource: ReversalAuditSource;
  requestId: string | null;
}

export function assertPosPermission(
  actor: PosActorContext,
  permission: PermissionCode,
  customMessage?: string,
): void {
  if (!actor.permissions.includes(permission)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      customMessage ?? `Недостаточно прав доступа: требуется "${permission}"`,
      { requiredPermission: permission },
    );
  }
}

export function assertAnyPosPermission(
  actor: PosActorContext,
  permissions: readonly PermissionCode[],
): void {
  if (!permissions.some((p) => actor.permissions.includes(p))) {
    throw new AppError(
      403,
      'FORBIDDEN',
      `Недостаточно прав доступа: требуется одно из прав (${permissions.join(', ')})`,
      { requiredAnyPermissions: permissions },
    );
  }
}

export async function listCashRegistersService(actor: PosActorContext): Promise<CashRegisterDto[]> {
  assertAnyPosPermission(actor, ['pos.operate', 'pos.shift.manage', 'pos.fiscal.read', 'pos.kkt.manage']);
  return listCashRegistersRepo();
}

export async function createCashRegisterService(
  actor: PosActorContext,
  input: CreateCashRegisterInput,
): Promise<CashRegisterDto> {
  assertPosPermission(
    actor,
    'pos.kkt.manage',
    'Создание кассы требует права "pos.kkt.manage" (недоступно кассиру)',
  );

  return withTransaction(async (tx) => {
    const wh = await tx
      .select({ id: warehouses.id, isActive: warehouses.isActive })
      .from(warehouses)
      .where(eq(warehouses.id, input.warehouseId))
      .limit(1);
    if (!wh[0]) {
      throw new AppError(404, 'WAREHOUSE_NOT_FOUND', 'Указанный склад / торговая точка не найдена');
    }
    if (!wh[0].isActive) {
      throw new AppError(409, 'WAREHOUSE_INACTIVE', 'Нельзя привязать кассу к неактивному складу');
    }

    const sanitizedHardware = sanitizeKktPayloadForAudit(input.hardwareProfile ?? null);
    const sanitizedMeta = sanitizeKktPayloadForAudit(input.fiscalDeviceMeta ?? null);

    let insertedId: string;
    try {
      const [inserted] = await tx
        .insert(cashRegisters)
        .values({
          warehouseId: input.warehouseId,
          code: input.code,
          name: input.name,
          locationAddress: input.locationAddress ?? null,
          hardwareProfile: sanitizedHardware,
          fiscalDeviceMeta: sanitizedMeta,
          isActive: input.isActive,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
        })
        .returning({ id: cashRegisters.id });
      insertedId = inserted!.id;
    } catch (err) {
      const code = (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      if (code === '23505') {
        throw new AppError(409, 'CASH_REGISTER_CODE_EXISTS', `Касса с кодом "${input.code}" уже существует`);
      }
      throw err;
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.cash_register.create',
        entityType: 'cash_register',
        entityId: insertedId,
        oldValues: null,
        newValues: sanitizeKktPayloadForAudit({
          code: input.code,
          name: input.name,
          warehouseId: input.warehouseId,
          locationAddress: input.locationAddress ?? null,
          isActive: input.isActive,
        }),
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const all = await listCashRegistersRepo(tx);
    return all.find((r) => r.id === insertedId)!;
  });
}

export async function updateCashRegisterService(
  actor: PosActorContext,
  registerId: string,
  input: UpdateCashRegisterInput,
): Promise<CashRegisterDto> {
  assertPosPermission(actor, 'pos.kkt.manage');

  return withTransaction(async (tx) => {
    const existing = await getCashRegisterByIdRepo(registerId, tx);
    if (!existing) {
      throw new AppError(404, 'CASH_REGISTER_NOT_FOUND', 'Касса не найдена');
    }
    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw new AppError(
        409,
        'CASH_REGISTER_VERSION_CONFLICT',
        `Конфликт версий кассы (ожидалась v${input.expectedVersion}, текущая v${existing.version})`,
      );
    }

    await tx
      .update(cashRegisters)
      .set({
        ...(input.warehouseId !== undefined ? { warehouseId: input.warehouseId } : {}),
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.locationAddress !== undefined ? { locationAddress: input.locationAddress } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.hardwareProfile !== undefined
          ? { hardwareProfile: sanitizeKktPayloadForAudit(input.hardwareProfile) }
          : {}),
        ...(input.fiscalDeviceMeta !== undefined
          ? { fiscalDeviceMeta: sanitizeKktPayloadForAudit(input.fiscalDeviceMeta) }
          : {}),
        version: existing.version + 1,
        updatedByUserId: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(cashRegisters.id, registerId));

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.cash_register.update',
        entityType: 'cash_register',
        entityId: registerId,
        oldValues: {
          code: existing.code,
          name: existing.name,
          isActive: existing.isActive,
          version: existing.version,
        },
        newValues: sanitizeKktPayloadForAudit(input),
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const all = await listCashRegistersRepo(tx);
    return all.find((r) => r.id === registerId)!;
  });
}

export async function listKktRegistrationsService(
  actor: PosActorContext,
  filters: { cashRegisterId?: string; status?: string } = {},
): Promise<KktRegistrationDto[]> {
  assertAnyPosPermission(actor, ['pos.fiscal.read', 'pos.kkt.manage']);
  return listKktRegistrationsRepo(filters);
}

export async function createKktRegistrationService(
  actor: PosActorContext,
  input: CreateKktRegistrationInput,
): Promise<KktRegistrationDto> {
  assertPosPermission(
    actor,
    'pos.kkt.manage',
    'Регистрация ККТ требует права "pos.kkt.manage" (недоступно кассиру)',
  );

  // Enforce AUSN FFD bit activation rule: bits 6/7 (64/128) forbidden before 2027-03-01 (ЕД-1-20/658@)
  if (input.supportsAusnBits && input.validFrom < '2027-03-01') {
    throw new AppError(
      422,
      'KKT_AUSN_BITS_BEFORE_2027',
      'Флаг supportsAusnBits (биты 6/7, маски 64/128) не может быть активен с датой validFrom ранее 2027-03-01 (Приказ ФНС ЕД-1-20/658@).',
    );
  }

  return withTransaction(async (tx) => {
    const reg = await getCashRegisterByIdRepo(input.cashRegisterId, tx);
    if (!reg) {
      throw new AppError(404, 'CASH_REGISTER_NOT_FOUND', 'Указанная касса не найдена');
    }

    const cleanConfig = sanitizeKktPayloadForAudit(input.connectionConfig);
    const now = new Date();

    let insertedId: string;
    try {
      const [inserted] = await tx
        .insert(kktRegistrations)
        .values({
          cashRegisterId: input.cashRegisterId,
          rnm: input.rnm,
          serialNumber: input.serialNumber,
          fnSerial: input.fnSerial,
          vendorName: input.vendorName,
          modelName: input.modelName,
          adapterType: input.adapterType,
          connectionMode: input.connectionMode,
          connectionConfigJson: cleanConfig,
          ffdVersion: input.ffdVersion,
          firmwareVersion: input.firmwareVersion ?? null,
          registeredSnoMask1062: input.registeredSnoMask1062,
          supportsVat22: input.supportsVat22,
          supportsAusnBits: input.supportsAusnBits,
          supportsMarking: input.supportsMarking,
          validFrom: input.validFrom,
          validTo: input.validTo ?? null,
          status: input.status,
          lastHealthStatus: input.adapterType === 'unconfigured' ? 'not_configured' : 'unknown',
          verifiedAt: input.markVerified ? now : null,
          verifiedByUserId: input.markVerified ? actor.userId : null,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
        })
        .returning({ id: kktRegistrations.id });
      insertedId = inserted!.id;
    } catch (err) {
      const pgCode =
        (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      if (pgCode === '23505') {
        throw new AppError(
          409,
          'KKT_ACTIVE_REGISTRATION_EXISTS',
          'У данной кассы уже есть активная регистрация ККТ. Сначала переведите предыдущую регистрацию в expired / re_registration_required / suspended.',
        );
      }
      throw err;
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.kkt_registration.create',
        entityType: 'kkt_registration',
        entityId: insertedId,
        oldValues: null,
        newValues: sanitizeKktPayloadForAudit({
          cashRegisterId: input.cashRegisterId,
          rnm: input.rnm,
          serialNumber: input.serialNumber,
          fnSerial: input.fnSerial,
          vendorName: input.vendorName,
          modelName: input.modelName,
          adapterType: input.adapterType,
          connectionMode: input.connectionMode,
          connectionConfig: cleanConfig,
          ffdVersion: input.ffdVersion,
          registeredSnoMask1062: input.registeredSnoMask1062,
          supportsVat22: input.supportsVat22,
          supportsAusnBits: input.supportsAusnBits,
          supportsMarking: input.supportsMarking,
          validFrom: input.validFrom,
          validTo: input.validTo ?? null,
          status: input.status,
          markVerified: input.markVerified,
        }),
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const dto = await getKktRegistrationByIdRepo(insertedId, tx);
    return dto!;
  });
}

export async function updateKktRegistrationService(
  actor: PosActorContext,
  registrationId: string,
  input: UpdateKktRegistrationInput,
): Promise<KktRegistrationDto> {
  assertPosPermission(actor, 'pos.kkt.manage');

  return withTransaction(async (tx) => {
    const existing = await getKktRegistrationByIdRepo(registrationId, tx);
    if (!existing) {
      throw new AppError(404, 'KKT_REGISTRATION_NOT_FOUND', 'Карточка регистрации ККТ не найдена');
    }
    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw new AppError(
        409,
        'KKT_REGISTRATION_VERSION_CONFLICT',
        `Конфликт версий ККТ (ожидалась v${input.expectedVersion}, текущая v${existing.version})`,
      );
    }

    if (input.supportsAusnBits && existing.validFrom < '2027-03-01') {
      throw new AppError(
        422,
        'KKT_AUSN_BITS_BEFORE_2027',
        'Флаг supportsAusnBits не может быть включён для регистрации с validFrom ранее 2027-03-01.',
      );
    }

    const cleanConfig = input.connectionConfig
      ? sanitizeKktPayloadForAudit(input.connectionConfig)
      : undefined;

    try {
      await tx
        .update(kktRegistrations)
        .set({
          ...(input.firmwareVersion !== undefined ? { firmwareVersion: input.firmwareVersion } : {}),
          ...(input.adapterType !== undefined ? { adapterType: input.adapterType } : {}),
          ...(input.connectionMode !== undefined ? { connectionMode: input.connectionMode } : {}),
          ...(cleanConfig !== undefined ? { connectionConfigJson: cleanConfig } : {}),
          ...(input.ffdVersion !== undefined ? { ffdVersion: input.ffdVersion } : {}),
          ...(input.registeredSnoMask1062 !== undefined
            ? { registeredSnoMask1062: input.registeredSnoMask1062 }
            : {}),
          ...(input.supportsVat22 !== undefined ? { supportsVat22: input.supportsVat22 } : {}),
          ...(input.supportsAusnBits !== undefined
            ? { supportsAusnBits: input.supportsAusnBits }
            : {}),
          ...(input.supportsMarking !== undefined ? { supportsMarking: input.supportsMarking } : {}),
          ...(input.validTo !== undefined ? { validTo: input.validTo } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.markVerified === true
            ? { verifiedAt: new Date(), verifiedByUserId: actor.userId }
            : {}),
          ...(input.markVerified === false ? { verifiedAt: null, verifiedByUserId: null } : {}),
          version: existing.version + 1,
          updatedByUserId: actor.userId,
          updatedAt: new Date(),
        })
        .where(eq(kktRegistrations.id, registrationId));
    } catch (err) {
      const pgCode =
        (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      if (pgCode === '23505') {
        throw new AppError(
          409,
          'KKT_ACTIVE_REGISTRATION_EXISTS',
          'У данной кассы уже есть другая активная регистрация ККТ.',
        );
      }
      throw err;
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.kkt_registration.update',
        entityType: 'kkt_registration',
        entityId: registrationId,
        oldValues: {
          status: existing.status,
          registeredSnoMask1062: existing.registeredSnoMask1062,
          ffdVersion: existing.ffdVersion,
          adapterType: existing.adapterType,
          version: existing.version,
        },
        newValues: sanitizeKktPayloadForAudit(input),
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const updated = await getKktRegistrationByIdRepo(registrationId, tx);
    return updated!;
  });
}

export async function checkKktHealthService(
  actor: PosActorContext,
  registrationId: string,
  adapterRegistry: FiscalAdapterRegistry = defaultFiscalAdapterRegistry,
): Promise<{ registration: KktRegistrationDto; health: FiscalDeviceHealthResult }> {
  assertAnyPosPermission(actor, ['pos.kkt.manage', 'pos.fiscal.read', 'pos.shift.manage']);

  const existing = await getKktRegistrationByIdRepo(registrationId);
  if (!existing) {
    throw new AppError(404, 'KKT_REGISTRATION_NOT_FOUND', 'Карточка регистрации ККТ не найдена');
  }

  const adapter = adapterRegistry.resolve(existing.adapterType);
  const health = await adapter.checkDeviceHealth(toFiscalAdapterTarget(existing));

  const updated = await withTransaction(async (tx) => {
    await tx
      .update(kktRegistrations)
      .set({
        lastHealthCheckAt: new Date(health.checkedAt),
        lastHealthStatus: health.status,
        lastHealthMessage: health.message,
        ...(health.firmwareVersion ? { firmwareVersion: health.firmwareVersion } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(kktRegistrations.id, registrationId));

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'pos.kkt_registration.health_check',
        entityType: 'kkt_registration',
        entityId: registrationId,
        oldValues: {
          lastHealthStatus: existing.lastHealthStatus,
        },
        newValues: {
          status: health.status,
          reachable: health.reachable,
          shiftOpenOnKkt: health.shiftOpenOnKkt,
          kktShiftNumber: health.kktShiftNumber,
          message: health.message,
        },
        result: health.reachable ? 'success' : 'error',
        requestId: actor.requestId,
      },
      tx,
    );

    return (await getKktRegistrationByIdRepo(registrationId, tx))!;
  });

  return { registration: updated, health };
}
