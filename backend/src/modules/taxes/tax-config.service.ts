import type {
  CreateFfdReferenceEntryInput,
  CreateProductTaxAttributeInput,
  CreateTaxActivityTypeInput,
  CreateTaxPatentInput,
  CreateTaxRegimeAssignmentInput,
  CreateTaxRegimeVersionInput,
  CreateTaxVatProfileInput,
  FfdReferenceEntryDto,
  FfdVersion,
  ProductTaxAttributeDto,
  PsnRestrictedCategory,
  TaxActivityTypeDto,
  TaxClassificationStatus,
  TaxConfigChecklistItem,
  TaxConfigHealthState,
  TaxOverviewResponse,
  TaxPatentDto,
  TaxPatentStatus,
  TaxpayerProfileDto,
  TaxRegimeAssignmentDto,
  TaxRegimeCode,
  TaxRegimeDto,
  TaxRegimeVersionDto,
  TaxVatMode,
  TaxVatProfileDto,
  UpdateTaxActivityTypeInput,
  UpdateTaxPatentStatusInput,
  UpsertTaxpayerProfileInput,
  VerificationStatus,
} from '../../../../shared/taxes-stage4b0.ts';
import type { PermissionCode, RoleCode } from '../../../../shared/rbac.ts';
import { withTransaction, type DbExecutor, db } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  closeTaxRegimeAssignmentRepo,
  closeTaxRegimeVersionEffectiveToRepo,
  getActiveTaxpayerProfileRepo,
  getNextTaxRegimeVersionNumberRepo,
  getTaxActivityTypeByIdRepo,
  getTaxPatentByIdRepo,
  getTaxRegimeByIdRepo,
  getTaxRegimeVersionByIdRepo,
  insertFfdReferenceEntryRepo,
  insertProductTaxAttributeRepo,
  insertTaxActivityTypeRepo,
  insertTaxPatentRepo,
  insertTaxpayerProfileRepo,
  insertTaxRegimeAssignmentRepo,
  insertTaxRegimeVersionRepo,
  insertTaxVatProfileRepo,
  listFfdReferenceRegistryRepo,
  listOverlappingRegimeAssignmentsRepo,
  listPreFiscalValidationLogsRepo,
  listProductTaxAttributesRepo,
  listTaxActivityTypesRepo,
  listTaxLookupWarehousesAndCategoriesRepo,
  listTaxPatentsRepo,
  listTaxRegimeAssignmentsRepo,
  listTaxRegimesRepo,
  listTaxRegimeVersionsRepo,
  listTaxVatProfilesRepo,
  updateTaxActivityTypeRepo,
  updateTaxPatentStatusRepo,
  updateTaxpayerProfileWithVersionRepo,
} from './tax-config.repository.ts';
import {
  DEFAULT_STORE_TIMEZONE,
  isDateWithinRange,
  resolveIsoDateInTimezone,
  validateRegimeCombination,
} from './tax-normative.ts';

/* ============================================================================
 * Stage 4B.0 — Tax Configuration & Normative Reference Services
 * Every mutation executes inside PostgreSQL transaction + writeAuditLogStrict.
 * ============================================================================ */

export interface TaxActorContext {
  userId: string;
  roles: RoleCode[];
  permissions: PermissionCode[];
  auditSource: 'web_ui' | 'api' | 'worker';
  requestId: string | null;
}

function assertPermission(actor: TaxActorContext, permission: PermissionCode): void {
  if (!actor.permissions.includes(permission)) {
    throw new AppError(403, 'FORBIDDEN', `Требуется право доступа "${permission}"`);
  }
}

function extractPgCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null) {
    if ('code' in error && typeof (error as { code?: unknown }).code === 'string') {
      return (error as { code: string }).code;
    }
    if ('cause' in error) {
      return extractPgCode((error as { cause?: unknown }).cause);
    }
  }
  return null;
}

function mapProfileRow(row: NonNullable<Awaited<ReturnType<typeof getActiveTaxpayerProfileRepo>>>): TaxpayerProfileDto {
  return {
    id: row.id,
    legalForm: 'ip',
    displayName: row.displayName,
    innMaskedOrEncrypted: row.innMaskedOrEncrypted ?? null,
    regionCode: row.regionCode ?? null,
    municipalityCode: row.municipalityCode ?? null,
    taxAccountingStartDate: row.taxAccountingStartDate ?? null,
    employeesCountDeclared: row.employeesCountDeclared ?? null,
    fixedAssetsValue: row.fixedAssetsValue ?? null,
    isActive: row.isActive,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapRegimeRow(row: Awaited<ReturnType<typeof listTaxRegimesRepo>>[number]): TaxRegimeDto {
  return {
    id: row.id,
    code: row.code as TaxRegimeCode,
    name: row.name,
    ffdSnoBitIndex: row.ffdSnoBitIndex ?? null,
    ffdSnoBitmask: row.ffdSnoBitmask ?? null,
    ffdSnoEffectiveFrom: row.ffdSnoEffectiveFrom ?? null,
    usesKkt: row.usesKkt,
    experimentEndsAt: row.experimentEndsAt ?? null,
    isMonoRegime: row.isMonoRegime,
    forbidsResale: row.forbidsResale,
    compatibleWithCodes: (row.compatibleWithCodes ?? []) as TaxRegimeCode[],
    legalBasis: row.legalBasis,
    isActive: row.isActive,
  };
}

function mapVatProfileRow(
  row: Awaited<ReturnType<typeof listTaxVatProfilesRepo>>[number],
): TaxVatProfileDto {
  return {
    id: row.id,
    taxpayerProfileId: row.taxpayerProfileId,
    vatMode: row.vatMode as TaxVatMode,
    defaultVatRatePct: row.defaultVatRatePct ?? null,
    defaultFfdTag1199: row.defaultFfdTag1199,
    allowsInputVatDeduction: row.allowsInputVatDeduction,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? null,
    legalBasis: row.legalBasis ?? null,
    sourceRef: row.sourceRef ?? null,
    verificationStatus: row.verificationStatus as VerificationStatus,
    reason: row.reason ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapActivityRow(
  row: Awaited<ReturnType<typeof listTaxActivityTypesRepo>>[number],
): TaxActivityTypeDto {
  return {
    id: row.id,
    taxpayerProfileId: row.taxpayerProfileId,
    code: row.code,
    name: row.name,
    okvedCode: row.okvedCode ?? null,
    regionCode: row.regionCode ?? null,
    municipalityCode: row.municipalityCode ?? null,
    isResaleTrade: row.isResaleTrade,
    isPsnEligible: row.isPsnEligible,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapFfdRow(
  row: Awaited<ReturnType<typeof listFfdReferenceRegistryRepo>>[number],
): FfdReferenceEntryDto {
  return {
    id: row.id,
    registryKind: row.registryKind as FfdReferenceEntryDto['registryKind'],
    tagNumber: row.tagNumber,
    attributeName: row.attributeName,
    applicationLevel: row.applicationLevel as FfdReferenceEntryDto['applicationLevel'],
    dataType: row.dataType,
    obligationCode: row.obligationCode,
    obligationConditions: row.obligationConditions ?? null,
    code: row.code,
    bitIndex: row.bitIndex ?? null,
    bitmaskValue: row.bitmaskValue ?? null,
    ffdVersions: (row.ffdVersions ?? []) as FfdVersion[],
    label: row.label,
    legalOrderRef: row.legalOrderRef,
    minjustRef: row.minjustRef ?? null,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? null,
    isRepealed: row.isRepealed,
    verificationStatus: row.verificationStatus as VerificationStatus,
    versionNumber: row.versionNumber,
    createdAt: row.createdAt.toISOString(),
  };
}

/* ----------------------------------------------------------------------------
 * 1. Taxpayer Profile (with Optimistic Locking & Strict Audit)
 * ---------------------------------------------------------------------------- */

export async function getTaxpayerProfileService(
  actor: TaxActorContext,
): Promise<TaxpayerProfileDto | null> {
  assertPermission(actor, 'tax.read');
  const row = await getActiveTaxpayerProfileRepo();
  return row ? mapProfileRow(row) : null;
}

export async function upsertTaxpayerProfileService(
  actor: TaxActorContext,
  input: UpsertTaxpayerProfileInput,
): Promise<TaxpayerProfileDto> {
  assertPermission(actor, 'tax.configure');

  return withTransaction(async (tx) => {
    const existing = await getActiveTaxpayerProfileRepo(tx);

    if (!existing) {
      const created = await insertTaxpayerProfileRepo(
        {
          legalForm: 'ip',
          displayName: input.displayName,
          innMaskedOrEncrypted: input.innMaskedOrEncrypted ?? null,
          regionCode: input.regionCode ?? null,
          municipalityCode: input.municipalityCode ?? null,
          taxAccountingStartDate: input.taxAccountingStartDate ?? null,
          employeesCountDeclared: input.employeesCountDeclared ?? null,
          fixedAssetsValue: input.fixedAssetsValue ?? null,
          isActive: true,
          version: 1,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
        },
        tx,
      );

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource,
          action: 'tax.profile.create',
          entityType: 'taxpayer_profile',
          entityId: created.id,
          oldValues: null,
          newValues: {
            legalForm: created.legalForm,
            displayName: created.displayName,
            regionCode: created.regionCode,
            municipalityCode: created.municipalityCode,
            taxAccountingStartDate: created.taxAccountingStartDate,
            version: created.version,
          },
          result: 'success',
          requestId: actor.requestId,
        },
        tx,
      );

      return mapProfileRow(created);
    }

    const expectedVersion = input.expectedVersion ?? existing.version;
    if (expectedVersion !== existing.version) {
      throw new AppError(
        409,
        'TAXPAYER_PROFILE_VERSION_CONFLICT',
        `Профиль налогоплательщика был изменён другим пользователем (ожидалась версия ${expectedVersion}, актуальная ${existing.version})`,
        { expectedVersion, actualVersion: existing.version },
      );
    }

    const updated = await updateTaxpayerProfileWithVersionRepo(
      existing.id,
      expectedVersion,
      {
        displayName: input.displayName,
        innMaskedOrEncrypted:
          input.innMaskedOrEncrypted !== undefined
            ? input.innMaskedOrEncrypted
            : existing.innMaskedOrEncrypted,
        regionCode: input.regionCode !== undefined ? input.regionCode : existing.regionCode,
        municipalityCode:
          input.municipalityCode !== undefined
            ? input.municipalityCode
            : existing.municipalityCode,
        taxAccountingStartDate:
          input.taxAccountingStartDate !== undefined
            ? input.taxAccountingStartDate
            : existing.taxAccountingStartDate,
        employeesCountDeclared:
          input.employeesCountDeclared !== undefined
            ? input.employeesCountDeclared
            : existing.employeesCountDeclared,
        fixedAssetsValue:
          input.fixedAssetsValue !== undefined
            ? input.fixedAssetsValue
            : existing.fixedAssetsValue,
        updatedByUserId: actor.userId,
      },
      tx,
    );

    if (!updated) {
      throw new AppError(
        409,
        'TAXPAYER_PROFILE_VERSION_CONFLICT',
        'Конфликт версий при одновременном обновлении профиля ИП. Обновите страницу и повторите попытку.',
      );
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.profile.update',
        entityType: 'taxpayer_profile',
        entityId: updated.id,
        oldValues: {
          displayName: existing.displayName,
          regionCode: existing.regionCode,
          municipalityCode: existing.municipalityCode,
          taxAccountingStartDate: existing.taxAccountingStartDate,
          version: existing.version,
        },
        newValues: {
          displayName: updated.displayName,
          regionCode: updated.regionCode,
          municipalityCode: updated.municipalityCode,
          taxAccountingStartDate: updated.taxAccountingStartDate,
          version: updated.version,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return mapProfileRow(updated);
  });
}

/* ----------------------------------------------------------------------------
 * 2. Tax Regimes & Normative Versions (Append-Only Versioning)
 * ---------------------------------------------------------------------------- */

export async function listTaxRegimesService(actor: TaxActorContext): Promise<TaxRegimeDto[]> {
  assertPermission(actor, 'tax.read');
  const rows = await listTaxRegimesRepo();
  return rows.map(mapRegimeRow);
}

export async function listTaxRegimeVersionsService(
  actor: TaxActorContext,
  filters: { taxRegimeId?: string } = {},
): Promise<TaxRegimeVersionDto[]> {
  assertPermission(actor, 'tax.read');
  const rows = await listTaxRegimeVersionsRepo(filters);
  return rows.map((r) => ({
    id: r.version.id,
    taxRegimeId: r.version.taxRegimeId,
    taxRegimeCode: r.regimeCode as TaxRegimeCode,
    taxRegimeName: r.regimeName,
    regionCode: r.version.regionCode ?? null,
    effectiveFrom: r.version.effectiveFrom,
    effectiveTo: r.version.effectiveTo ?? null,
    baseRatePct: r.version.baseRatePct ?? null,
    minTaxRatePct: r.version.minTaxRatePct ?? null,
    progressiveBracketsJson: r.version.progressiveBracketsJson ?? null,
    limitsJson: (r.version.limitsJson ?? {}) as Record<string, unknown>,
    legalBasis: r.version.legalBasis,
    sourceRef: r.version.sourceRef,
    versionNumber: r.version.versionNumber,
    verificationStatus: r.version.verificationStatus as VerificationStatus,
    supersedesVersionId: r.version.supersedesVersionId ?? null,
    createdAt: r.version.createdAt.toISOString(),
  }));
}

export async function createTaxRegimeVersionService(
  actor: TaxActorContext,
  input: CreateTaxRegimeVersionInput,
): Promise<TaxRegimeVersionDto> {
  assertPermission(actor, 'tax.configure');

  return withTransaction(async (tx) => {
    const regime = await getTaxRegimeByIdRepo(input.taxRegimeId, tx);
    if (!regime) {
      throw new AppError(404, 'TAX_REGIME_NOT_FOUND', 'Указанный налоговый режим не найден');
    }

    if (input.supersedesVersionId) {
      const prev = await getTaxRegimeVersionByIdRepo(input.supersedesVersionId, tx);
      if (!prev || prev.version.taxRegimeId !== regime.id) {
        throw new AppError(
          400,
          'INVALID_SUPERSEDED_VERSION',
          'Заменяемая версия не найдена или относится к другому налоговому режиму',
        );
      }
      // Close previous open-ended version the day before new effectiveFrom if applicable
      if (!prev.version.effectiveTo && input.effectiveFrom > prev.version.effectiveFrom) {
        const d = new Date(`${input.effectiveFrom}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() - 1);
        const dayBefore = d.toISOString().slice(0, 10);
        await closeTaxRegimeVersionEffectiveToRepo(prev.version.id, dayBefore, tx);
      }
    }

    const nextVer = await getNextTaxRegimeVersionNumberRepo(
      regime.id,
      input.regionCode ?? null,
      input.effectiveFrom,
      tx,
    );

    const inserted = await insertTaxRegimeVersionRepo(
      {
        taxRegimeId: regime.id,
        regionCode: input.regionCode ?? null,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo ?? null,
        baseRatePct: input.baseRatePct ?? null,
        minTaxRatePct: input.minTaxRatePct ?? null,
        progressiveBracketsJson: input.progressiveBracketsJson ?? null,
        limitsJson: input.limitsJson ?? {},
        legalBasis: input.legalBasis,
        sourceRef: input.sourceRef,
        versionNumber: nextVer,
        verificationStatus: input.verificationStatus,
        supersedesVersionId: input.supersedesVersionId ?? null,
        createdByUserId: actor.userId,
      },
      tx,
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.regime_version.create',
        entityType: 'tax_regime_version',
        entityId: inserted.id,
        oldValues: null,
        newValues: {
          taxRegimeCode: regime.code,
          regionCode: inserted.regionCode,
          effectiveFrom: inserted.effectiveFrom,
          effectiveTo: inserted.effectiveTo,
          baseRatePct: inserted.baseRatePct,
          legalBasis: inserted.legalBasis,
          versionNumber: inserted.versionNumber,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return {
      id: inserted.id,
      taxRegimeId: inserted.taxRegimeId,
      taxRegimeCode: regime.code as TaxRegimeCode,
      taxRegimeName: regime.name,
      regionCode: inserted.regionCode ?? null,
      effectiveFrom: inserted.effectiveFrom,
      effectiveTo: inserted.effectiveTo ?? null,
      baseRatePct: inserted.baseRatePct ?? null,
      minTaxRatePct: inserted.minTaxRatePct ?? null,
      progressiveBracketsJson: inserted.progressiveBracketsJson ?? null,
      limitsJson: (inserted.limitsJson ?? {}) as Record<string, unknown>,
      legalBasis: inserted.legalBasis,
      sourceRef: inserted.sourceRef,
      versionNumber: inserted.versionNumber,
      verificationStatus: inserted.verificationStatus as VerificationStatus,
      supersedesVersionId: inserted.supersedesVersionId ?? null,
      createdAt: inserted.createdAt.toISOString(),
    };
  });
}

/* ----------------------------------------------------------------------------
 * 3. VAT Profiles (Non-overlapping Periods & Strict Audit)
 * ---------------------------------------------------------------------------- */

async function requireActiveProfileInTx(tx: DbExecutor) {
  const profile = await getActiveTaxpayerProfileRepo(tx);
  if (!profile) {
    throw new AppError(
      400,
      'TAXPAYER_PROFILE_NOT_CONFIGURED',
      'Сначала необходимо заполнить профиль налогоплательщика (ИП)',
    );
  }
  return profile;
}

export async function listTaxVatProfilesService(
  actor: TaxActorContext,
): Promise<TaxVatProfileDto[]> {
  assertPermission(actor, 'tax.read');
  const profile = await getActiveTaxpayerProfileRepo();
  if (!profile) return [];
  const rows = await listTaxVatProfilesRepo(profile.id);
  return rows.map(mapVatProfileRow);
}

export async function createTaxVatProfileService(
  actor: TaxActorContext,
  input: CreateTaxVatProfileInput,
): Promise<TaxVatProfileDto> {
  assertPermission(actor, 'tax.configure');

  try {
    return await withTransaction(async (tx) => {
      const profile = await requireActiveProfileInTx(tx);

      // Service-level non-overlap verification (in addition to DB trigger trg_tax_vat_profiles_no_overlap)
      const existingList = await listTaxVatProfilesRepo(profile.id, tx);
      const newUpper = input.effectiveTo ?? '9999-12-31';
      for (const existing of existingList) {
        const existingUpper = existing.effectiveTo ?? '9999-12-31';
        if (existing.effectiveFrom <= newUpper && existingUpper >= input.effectiveFrom) {
          throw new AppError(
            409,
            'TAX_VAT_PROFILE_OVERLAP',
            `Период профиля НДС [${input.effectiveFrom}..${input.effectiveTo ?? '∞'}] пересекается с существующим профилем [${existing.effectiveFrom}..${existing.effectiveTo ?? '∞'}]`,
          );
        }
      }

      const inserted = await insertTaxVatProfileRepo(
        {
          taxpayerProfileId: profile.id,
          vatMode: input.vatMode,
          defaultVatRatePct: input.defaultVatRatePct ?? null,
          defaultFfdTag1199: input.defaultFfdTag1199,
          allowsInputVatDeduction: input.allowsInputVatDeduction,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          legalBasis: input.legalBasis ?? null,
          sourceRef: input.sourceRef ?? null,
          verificationStatus: input.verificationStatus,
          reason: input.reason ?? null,
          createdByUserId: actor.userId,
        },
        tx,
      );

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource,
          action: 'tax.vat_profile.create',
          entityType: 'tax_vat_profile',
          entityId: inserted.id,
          oldValues: null,
          newValues: {
            vatMode: inserted.vatMode,
            defaultVatRatePct: inserted.defaultVatRatePct,
            defaultFfdTag1199: inserted.defaultFfdTag1199,
            effectiveFrom: inserted.effectiveFrom,
            effectiveTo: inserted.effectiveTo,
          },
          result: 'success',
          requestId: actor.requestId,
        },
        tx,
      );

      return mapVatProfileRow(inserted);
    });
  } catch (error) {
    if (extractPgCode(error) === '23P01') {
      throw new AppError(
        409,
        'TAX_VAT_PROFILE_OVERLAP',
        'Период действия профиля НДС пересекается с уже существующей записью',
      );
    }
    throw error;
  }
}

/* ----------------------------------------------------------------------------
 * 4. Activity Types
 * ---------------------------------------------------------------------------- */

export async function listTaxActivityTypesService(
  actor: TaxActorContext,
): Promise<TaxActivityTypeDto[]> {
  assertPermission(actor, 'tax.read');
  const profile = await getActiveTaxpayerProfileRepo();
  if (!profile) return [];
  const rows = await listTaxActivityTypesRepo(profile.id);
  return rows.map(mapActivityRow);
}

export async function createTaxActivityTypeService(
  actor: TaxActorContext,
  input: CreateTaxActivityTypeInput,
): Promise<TaxActivityTypeDto> {
  assertPermission(actor, 'tax.configure');

  try {
    return await withTransaction(async (tx) => {
      const profile = await requireActiveProfileInTx(tx);
      const inserted = await insertTaxActivityTypeRepo(
        {
          taxpayerProfileId: profile.id,
          code: input.code,
          name: input.name,
          okvedCode: input.okvedCode ?? null,
          regionCode: input.regionCode ?? null,
          municipalityCode: input.municipalityCode ?? null,
          isResaleTrade: input.isResaleTrade,
          isPsnEligible: input.isPsnEligible,
          isActive: input.isActive,
          createdByUserId: actor.userId,
        },
        tx,
      );

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource,
          action: 'tax.activity_type.create',
          entityType: 'tax_activity_type',
          entityId: inserted.id,
          oldValues: null,
          newValues: {
            code: inserted.code,
            name: inserted.name,
            isResaleTrade: inserted.isResaleTrade,
            isPsnEligible: inserted.isPsnEligible,
          },
          result: 'success',
          requestId: actor.requestId,
        },
        tx,
      );

      return mapActivityRow(inserted);
    });
  } catch (error) {
    if (extractPgCode(error) === '23505') {
      throw new AppError(
        409,
        'TAX_ACTIVITY_TYPE_DUPLICATE',
        `Вид деятельности с кодом "${input.code}" уже существует`,
      );
    }
    throw error;
  }
}

export async function updateTaxActivityTypeService(
  actor: TaxActorContext,
  id: string,
  input: UpdateTaxActivityTypeInput,
): Promise<TaxActivityTypeDto> {
  assertPermission(actor, 'tax.configure');

  return withTransaction(async (tx) => {
    const existing = await getTaxActivityTypeByIdRepo(id, tx);
    if (!existing) {
      throw new AppError(404, 'TAX_ACTIVITY_TYPE_NOT_FOUND', 'Вид деятельности не найден');
    }

    const updated = await updateTaxActivityTypeRepo(
      id,
      {
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.okvedCode !== undefined ? { okvedCode: input.okvedCode } : {}),
        ...(input.regionCode !== undefined ? { regionCode: input.regionCode } : {}),
        ...(input.municipalityCode !== undefined
          ? { municipalityCode: input.municipalityCode }
          : {}),
        ...(input.isResaleTrade !== undefined ? { isResaleTrade: input.isResaleTrade } : {}),
        ...(input.isPsnEligible !== undefined ? { isPsnEligible: input.isPsnEligible } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
      tx,
    );

    if (!updated) {
      throw new AppError(404, 'TAX_ACTIVITY_TYPE_NOT_FOUND', 'Вид деятельности не найден');
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.activity_type.update',
        entityType: 'tax_activity_type',
        entityId: updated.id,
        oldValues: {
          name: existing.name,
          isResaleTrade: existing.isResaleTrade,
          isPsnEligible: existing.isPsnEligible,
          isActive: existing.isActive,
        },
        newValues: {
          name: updated.name,
          isResaleTrade: updated.isResaleTrade,
          isPsnEligible: updated.isPsnEligible,
          isActive: updated.isActive,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return mapActivityRow(updated);
  });
}

/* ----------------------------------------------------------------------------
 * 5. Patents
 * ---------------------------------------------------------------------------- */

export async function listTaxPatentsService(actor: TaxActorContext): Promise<TaxPatentDto[]> {
  assertPermission(actor, 'tax.read');
  const profile = await getActiveTaxpayerProfileRepo();
  if (!profile) return [];
  const rows = await listTaxPatentsRepo(profile.id);
  return rows.map((r) => ({
    id: r.patent.id,
    taxpayerProfileId: r.patent.taxpayerProfileId,
    activityTypeId: r.patent.activityTypeId,
    activityTypeName: r.activityTypeName ?? null,
    warehouseId: r.patent.warehouseId ?? null,
    warehouseName: r.warehouseName ?? null,
    patentNumber: r.patent.patentNumber,
    regionCode: r.patent.regionCode,
    municipalityCode: r.patent.municipalityCode ?? null,
    objectAddress: r.patent.objectAddress ?? null,
    objectKind: r.patent.objectKind ?? null,
    validFrom: r.patent.validFrom,
    validTo: r.patent.validTo,
    potentialIncome: r.patent.potentialIncome,
    patentCost: r.patent.patentCost,
    status: r.patent.status as TaxPatentStatus,
    lostRightAt: r.patent.lostRightAt ?? null,
    note: r.patent.note ?? null,
    createdAt: r.patent.createdAt.toISOString(),
    updatedAt: r.patent.updatedAt.toISOString(),
  }));
}

export async function createTaxPatentService(
  actor: TaxActorContext,
  input: CreateTaxPatentInput,
): Promise<TaxPatentDto> {
  assertPermission(actor, 'tax.configure');

  return withTransaction(async (tx) => {
    const profile = await requireActiveProfileInTx(tx);
    const activity = await getTaxActivityTypeByIdRepo(input.activityTypeId, tx);
    if (!activity || activity.taxpayerProfileId !== profile.id) {
      throw new AppError(404, 'TAX_ACTIVITY_TYPE_NOT_FOUND', 'Вид деятельности не найден');
    }
    if (!activity.isPsnEligible) {
      throw new AppError(
        409,
        'TAX_ACTIVITY_NOT_PSN_ELIGIBLE',
        `Вид деятельности "${activity.name}" не помечен как допустимый для ПСН (ст. 346.43 НК РФ)`,
      );
    }

    const inserted = await insertTaxPatentRepo(
      {
        taxpayerProfileId: profile.id,
        activityTypeId: input.activityTypeId,
        warehouseId: input.warehouseId ?? null,
        patentNumber: input.patentNumber,
        regionCode: input.regionCode,
        municipalityCode: input.municipalityCode ?? null,
        objectAddress: input.objectAddress ?? null,
        objectKind: input.objectKind ?? null,
        validFrom: input.validFrom,
        validTo: input.validTo,
        potentialIncome: input.potentialIncome,
        patentCost: input.patentCost,
        status: input.status,
        lostRightAt: input.lostRightAt ?? null,
        note: input.note ?? null,
        createdByUserId: actor.userId,
      },
      tx,
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.patent.create',
        entityType: 'tax_patent',
        entityId: inserted.id,
        oldValues: null,
        newValues: {
          patentNumber: inserted.patentNumber,
          regionCode: inserted.regionCode,
          municipalityCode: inserted.municipalityCode,
          validFrom: inserted.validFrom,
          validTo: inserted.validTo,
          status: inserted.status,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const detail = await getTaxPatentByIdRepo(inserted.id, tx);
    return {
      id: inserted.id,
      taxpayerProfileId: inserted.taxpayerProfileId,
      activityTypeId: inserted.activityTypeId,
      activityTypeName: detail?.activityTypeName ?? activity.name,
      warehouseId: inserted.warehouseId ?? null,
      warehouseName: detail?.warehouseName ?? null,
      patentNumber: inserted.patentNumber,
      regionCode: inserted.regionCode,
      municipalityCode: inserted.municipalityCode ?? null,
      objectAddress: inserted.objectAddress ?? null,
      objectKind: inserted.objectKind ?? null,
      validFrom: inserted.validFrom,
      validTo: inserted.validTo,
      potentialIncome: inserted.potentialIncome,
      patentCost: inserted.patentCost,
      status: inserted.status as TaxPatentStatus,
      lostRightAt: inserted.lostRightAt ?? null,
      note: inserted.note ?? null,
      createdAt: inserted.createdAt.toISOString(),
      updatedAt: inserted.updatedAt.toISOString(),
    };
  });
}

export async function updateTaxPatentStatusService(
  actor: TaxActorContext,
  id: string,
  input: UpdateTaxPatentStatusInput,
): Promise<TaxPatentDto> {
  assertPermission(actor, 'tax.configure');

  return withTransaction(async (tx) => {
    const existing = await getTaxPatentByIdRepo(id, tx);
    if (!existing) {
      throw new AppError(404, 'TAX_PATENT_NOT_FOUND', 'Патент не найден');
    }

    const updated = await updateTaxPatentStatusRepo(
      id,
      {
        status: input.status,
        lostRightAt: input.lostRightAt ?? null,
        note: input.note,
      },
      tx,
    );

    if (!updated) {
      throw new AppError(404, 'TAX_PATENT_NOT_FOUND', 'Патент не найден');
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.patent.status_change',
        entityType: 'tax_patent',
        entityId: updated.id,
        oldValues: {
          status: existing.patent.status,
          lostRightAt: existing.patent.lostRightAt,
        },
        newValues: {
          status: updated.status,
          lostRightAt: updated.lostRightAt,
          note: updated.note,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return {
      id: updated.id,
      taxpayerProfileId: updated.taxpayerProfileId,
      activityTypeId: updated.activityTypeId,
      activityTypeName: existing.activityTypeName ?? null,
      warehouseId: updated.warehouseId ?? null,
      warehouseName: existing.warehouseName ?? null,
      patentNumber: updated.patentNumber,
      regionCode: updated.regionCode,
      municipalityCode: updated.municipalityCode ?? null,
      objectAddress: updated.objectAddress ?? null,
      objectKind: updated.objectKind ?? null,
      validFrom: updated.validFrom,
      validTo: updated.validTo,
      potentialIncome: updated.potentialIncome,
      patentCost: updated.patentCost,
      status: updated.status as TaxPatentStatus,
      lostRightAt: updated.lostRightAt ?? null,
      note: updated.note ?? null,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  });
}

/* ----------------------------------------------------------------------------
 * 6. Regime Assignments (BR-102 Lawful Combination Enforcement on Save)
 * ---------------------------------------------------------------------------- */

export async function listTaxRegimeAssignmentsService(
  actor: TaxActorContext,
): Promise<TaxRegimeAssignmentDto[]> {
  assertPermission(actor, 'tax.read');
  const profile = await getActiveTaxpayerProfileRepo();
  if (!profile) return [];
  const rows = await listTaxRegimeAssignmentsRepo(profile.id);
  return rows.map((r) => ({
    id: r.assignment.id,
    taxpayerProfileId: r.assignment.taxpayerProfileId,
    taxRegimeId: r.assignment.taxRegimeId,
    taxRegimeCode: r.regime.code as TaxRegimeCode,
    taxRegimeName: r.regime.name,
    taxRegimeVersionId: r.assignment.taxRegimeVersionId,
    activityTypeId: r.assignment.activityTypeId ?? null,
    activityTypeName: r.activityTypeName ?? null,
    warehouseId: r.assignment.warehouseId ?? null,
    warehouseName: r.warehouseName ?? null,
    cashRegisterId: r.assignment.cashRegisterId ?? null,
    patentId: r.assignment.patentId ?? null,
    patentNumber: r.patentNumber ?? null,
    isPrimary: r.assignment.isPrimary,
    priority: r.assignment.priority,
    effectiveFrom: r.assignment.effectiveFrom,
    effectiveTo: r.assignment.effectiveTo ?? null,
    createdAt: r.assignment.createdAt.toISOString(),
  }));
}

export async function createTaxRegimeAssignmentService(
  actor: TaxActorContext,
  input: CreateTaxRegimeAssignmentInput,
): Promise<TaxRegimeAssignmentDto> {
  assertPermission(actor, 'tax.configure');

  return withTransaction(async (tx) => {
    const profile = await requireActiveProfileInTx(tx);
    const regime = await getTaxRegimeByIdRepo(input.taxRegimeId, tx);
    if (!regime) {
      throw new AppError(404, 'TAX_REGIME_NOT_FOUND', 'Налоговый режим не найден');
    }

    const versionRow = await getTaxRegimeVersionByIdRepo(input.taxRegimeVersionId, tx);
    if (!versionRow || versionRow.version.taxRegimeId !== regime.id) {
      throw new AppError(
        400,
        'TAX_REGIME_VERSION_MISMATCH',
        'Указанная версия налогового режима не найдена или относится к другому режиму',
      );
    }

    if (input.patentId) {
      if (regime.code !== 'psn') {
        throw new AppError(
          400,
          'TAX_PATENT_REQUIRES_PSN',
          'Привязка патента допустима только для режима ПСН',
        );
      }
      const patent = await getTaxPatentByIdRepo(input.patentId, tx);
      if (!patent || patent.patent.taxpayerProfileId !== profile.id) {
        throw new AppError(404, 'TAX_PATENT_NOT_FOUND', 'Указанный патент не найден');
      }
    }

    // Validate BR-102 lawful regime combination across all overlapping assignments
    const overlapping = await listOverlappingRegimeAssignmentsRepo(
      profile.id,
      input.effectiveFrom,
      input.effectiveTo ?? null,
      tx,
    );

    const combinedRegimes = [
      ...overlapping.map((o) => ({
        code: o.regime.code as TaxRegimeCode,
        isMonoRegime: o.regime.isMonoRegime,
        compatibleWithCodes: (o.regime.compatibleWithCodes ?? []) as TaxRegimeCode[],
      })),
      {
        code: regime.code as TaxRegimeCode,
        isMonoRegime: regime.isMonoRegime,
        compatibleWithCodes: (regime.compatibleWithCodes ?? []) as TaxRegimeCode[],
      },
    ];

    const comboCheck = validateRegimeCombination(combinedRegimes);
    if (!comboCheck.valid) {
      throw new AppError(
        409,
        comboCheck.code ?? 'TAX_REGIME_COMBINATION_FORBIDDEN',
        comboCheck.reason ?? 'Незаконное совмещение налоговых режимов (BR-102)',
      );
    }

    const inserted = await insertTaxRegimeAssignmentRepo(
      {
        taxpayerProfileId: profile.id,
        taxRegimeId: regime.id,
        taxRegimeVersionId: versionRow.version.id,
        activityTypeId: input.activityTypeId ?? null,
        warehouseId: input.warehouseId ?? null,
        cashRegisterId: input.cashRegisterId ?? null,
        patentId: input.patentId ?? null,
        isPrimary: input.isPrimary,
        priority: input.priority,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo ?? null,
        createdByUserId: actor.userId,
      },
      tx,
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.regime_assignment.create',
        entityType: 'tax_regime_assignment',
        entityId: inserted.id,
        oldValues: null,
        newValues: {
          taxRegimeCode: regime.code,
          taxRegimeVersionId: inserted.taxRegimeVersionId,
          activityTypeId: inserted.activityTypeId,
          warehouseId: inserted.warehouseId,
          patentId: inserted.patentId,
          isPrimary: inserted.isPrimary,
          priority: inserted.priority,
          effectiveFrom: inserted.effectiveFrom,
          effectiveTo: inserted.effectiveTo,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const all = await listTaxRegimeAssignmentsRepo(profile.id, tx);
    const created = all.find((x) => x.assignment.id === inserted.id)!;
    return {
      id: created.assignment.id,
      taxpayerProfileId: created.assignment.taxpayerProfileId,
      taxRegimeId: created.assignment.taxRegimeId,
      taxRegimeCode: created.regime.code as TaxRegimeCode,
      taxRegimeName: created.regime.name,
      taxRegimeVersionId: created.assignment.taxRegimeVersionId,
      activityTypeId: created.assignment.activityTypeId ?? null,
      activityTypeName: created.activityTypeName ?? null,
      warehouseId: created.assignment.warehouseId ?? null,
      warehouseName: created.warehouseName ?? null,
      cashRegisterId: created.assignment.cashRegisterId ?? null,
      patentId: created.assignment.patentId ?? null,
      patentNumber: created.patentNumber ?? null,
      isPrimary: created.assignment.isPrimary,
      priority: created.assignment.priority,
      effectiveFrom: created.assignment.effectiveFrom,
      effectiveTo: created.assignment.effectiveTo ?? null,
      createdAt: created.assignment.createdAt.toISOString(),
    };
  });
}

export async function closeTaxRegimeAssignmentService(
  actor: TaxActorContext,
  id: string,
  effectiveTo: string,
): Promise<{ id: string; effectiveTo: string }> {
  assertPermission(actor, 'tax.configure');

  return withTransaction(async (tx) => {
    const updated = await closeTaxRegimeAssignmentRepo(id, effectiveTo, tx);
    if (!updated) {
      throw new AppError(404, 'TAX_ASSIGNMENT_NOT_FOUND', 'Назначение режима не найдено');
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.regime_assignment.close',
        entityType: 'tax_regime_assignment',
        entityId: updated.id,
        oldValues: null,
        newValues: { effectiveTo },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return { id: updated.id, effectiveTo };
  });
}

/* ----------------------------------------------------------------------------
 * 7. Product Tax Attributes (NO DEFAULT 1 for 1212; NO 1214!)
 * ---------------------------------------------------------------------------- */

export async function listProductTaxAttributesService(
  actor: TaxActorContext,
  filters: { classificationStatus?: string; productId?: string; categoryId?: string } = {},
): Promise<ProductTaxAttributeDto[]> {
  assertPermission(actor, 'tax.read');
  const rows = await listProductTaxAttributesRepo(filters);
  return rows.map((r) => ({
    id: r.attr.id,
    productId: r.attr.productId ?? null,
    productName: r.productName ?? null,
    productSku: r.productSku ?? null,
    categoryId: r.attr.categoryId ?? null,
    categoryName: r.categoryName ?? null,
    taxVatRateOverridePct: r.attr.taxVatRateOverridePct ?? null,
    ffdVatTag1199Override: r.attr.ffdVatTag1199Override ?? null,
    ffdPaymentSubject1212: r.attr.ffdPaymentSubject1212 ?? null,
    classificationStatus: r.attr.classificationStatus as TaxClassificationStatus,
    isExcisable: r.attr.isExcisable ?? null,
    markingCategory: r.attr.markingCategory ?? null,
    psnRestrictedCategory: (r.attr.psnRestrictedCategory ?? null) as PsnRestrictedCategory | null,
    measureUnitFfd2108: r.attr.measureUnitFfd2108 ?? null,
    activityTypeId: r.attr.activityTypeId ?? null,
    activityTypeName: r.activityTypeName ?? null,
    effectiveFrom: r.attr.effectiveFrom,
    effectiveTo: r.attr.effectiveTo ?? null,
    reason: r.attr.reason ?? null,
    createdAt: r.attr.createdAt.toISOString(),
  }));
}

export async function createProductTaxAttributeService(
  actor: TaxActorContext,
  input: CreateProductTaxAttributeInput,
): Promise<ProductTaxAttributeDto> {
  assertPermission(actor, 'tax.configure');

  if (
    input.classificationStatus === 'confirmed' &&
    (input.ffdPaymentSubject1212 === null || input.ffdPaymentSubject1212 === undefined)
  ) {
    throw new AppError(
      400,
      'TAX_1212_REQUIRED_FOR_CONFIRMED',
      'Нельзя установить classification_status = confirmed без явного значения тега 1212 (DEFAULT 1 запрещён)',
    );
  }

  return withTransaction(async (tx) => {
    const inserted = await insertProductTaxAttributeRepo(
      {
        productId: input.productId ?? null,
        categoryId: input.categoryId ?? null,
        taxVatRateOverridePct: input.taxVatRateOverridePct ?? null,
        ffdVatTag1199Override: input.ffdVatTag1199Override ?? null,
        ffdPaymentSubject1212: input.ffdPaymentSubject1212 ?? null,
        classificationStatus: input.classificationStatus,
        isExcisable: input.isExcisable ?? null,
        markingCategory: input.markingCategory ?? null,
        psnRestrictedCategory: input.psnRestrictedCategory ?? null,
        measureUnitFfd2108: input.measureUnitFfd2108 ?? null,
        activityTypeId: input.activityTypeId ?? null,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo ?? null,
        reason: input.reason ?? null,
        createdByUserId: actor.userId,
      },
      tx,
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.product_attribute.create',
        entityType: 'product_tax_attribute',
        entityId: inserted.id,
        oldValues: null,
        newValues: {
          productId: inserted.productId,
          categoryId: inserted.categoryId,
          ffdPaymentSubject1212: inserted.ffdPaymentSubject1212,
          classificationStatus: inserted.classificationStatus,
          isExcisable: inserted.isExcisable,
          markingCategory: inserted.markingCategory,
          psnRestrictedCategory: inserted.psnRestrictedCategory,
          effectiveFrom: inserted.effectiveFrom,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    const rows = await listProductTaxAttributesRepo(
      {
        productId: inserted.productId ?? undefined,
        categoryId: inserted.categoryId ?? undefined,
        limit: 10,
      },
      tx,
    );
    const created = rows.find((r) => r.attr.id === inserted.id);
    return {
      id: inserted.id,
      productId: inserted.productId ?? null,
      productName: created?.productName ?? null,
      productSku: created?.productSku ?? null,
      categoryId: inserted.categoryId ?? null,
      categoryName: created?.categoryName ?? null,
      taxVatRateOverridePct: inserted.taxVatRateOverridePct ?? null,
      ffdVatTag1199Override: inserted.ffdVatTag1199Override ?? null,
      ffdPaymentSubject1212: inserted.ffdPaymentSubject1212 ?? null,
      classificationStatus: inserted.classificationStatus as TaxClassificationStatus,
      isExcisable: inserted.isExcisable ?? null,
      markingCategory: inserted.markingCategory ?? null,
      psnRestrictedCategory: (inserted.psnRestrictedCategory ?? null) as PsnRestrictedCategory | null,
      measureUnitFfd2108: inserted.measureUnitFfd2108 ?? null,
      activityTypeId: inserted.activityTypeId ?? null,
      activityTypeName: created?.activityTypeName ?? null,
      effectiveFrom: inserted.effectiveFrom,
      effectiveTo: inserted.effectiveTo ?? null,
      reason: inserted.reason ?? null,
      createdAt: inserted.createdAt.toISOString(),
    };
  });
}

/* ----------------------------------------------------------------------------
 * 8. FFD Reference Registry
 * ---------------------------------------------------------------------------- */

export async function listFfdReferenceRegistryService(
  actor: TaxActorContext,
  filters: { registryKind?: string; tagNumber?: number } = {},
): Promise<FfdReferenceEntryDto[]> {
  assertPermission(actor, 'tax.read');
  const rows = await listFfdReferenceRegistryRepo(filters);
  return rows.map(mapFfdRow);
}

export async function createFfdReferenceEntryService(
  actor: TaxActorContext,
  input: CreateFfdReferenceEntryInput,
): Promise<FfdReferenceEntryDto> {
  assertPermission(actor, 'tax.configure');

  try {
    return await withTransaction(async (tx) => {
      const inserted = await insertFfdReferenceEntryRepo(
        {
          registryKind: input.registryKind,
          tagNumber: input.tagNumber,
          attributeName: input.attributeName,
          applicationLevel: input.applicationLevel,
          dataType: input.dataType,
          obligationCode: input.obligationCode,
          obligationConditions: input.obligationConditions ?? null,
          code: input.code,
          bitIndex: input.bitIndex ?? null,
          bitmaskValue: input.bitmaskValue ?? null,
          ffdVersions: input.ffdVersions,
          label: input.label,
          legalOrderRef: input.legalOrderRef,
          minjustRef: input.minjustRef ?? null,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          isRepealed: input.isRepealed,
          verificationStatus: input.verificationStatus,
          versionNumber: input.versionNumber,
        },
        tx,
      );

      await writeAuditLogStrict(
        {
          actorUserId: actor.userId,
          source: actor.auditSource,
          action: 'tax.ffd_registry.create',
          entityType: 'ffd_reference_registry',
          entityId: inserted.id,
          oldValues: null,
          newValues: {
            registryKind: inserted.registryKind,
            tagNumber: inserted.tagNumber,
            code: inserted.code,
            bitIndex: inserted.bitIndex,
            bitmaskValue: inserted.bitmaskValue,
            effectiveFrom: inserted.effectiveFrom,
            legalOrderRef: inserted.legalOrderRef,
          },
          result: 'success',
          requestId: actor.requestId,
        },
        tx,
      );

      return mapFfdRow(inserted);
    });
  } catch (error) {
    if (extractPgCode(error) === '23505') {
      throw new AppError(
        409,
        'FFD_REGISTRY_DUPLICATE',
        `Запись ФФД (${input.registryKind}, код ${input.code}, дата ${input.effectiveFrom}) уже существует`,
      );
    }
    throw error;
  }
}

/* ----------------------------------------------------------------------------
 * 9. Honest Overview & Health State (NEVER fakes "configured"!)
 * ---------------------------------------------------------------------------- */

export async function getTaxOverviewService(
  actor: TaxActorContext,
  asOfDateParam?: string,
  executor: DbExecutor = db,
): Promise<TaxOverviewResponse> {
  assertPermission(actor, 'tax.read');

  const storeTimezone = DEFAULT_STORE_TIMEZONE;
  const asOfDate =
    (asOfDateParam && resolveIsoDateInTimezone(asOfDateParam, storeTimezone)) ||
    resolveIsoDateInTimezone(new Date().toISOString(), storeTimezone) ||
    new Date().toISOString().slice(0, 10);

  const [profile, regimes, versions, ffdEntries, productAttrs, recentLogs] = await Promise.all([
    getActiveTaxpayerProfileRepo(executor),
    listTaxRegimesRepo(executor),
    listTaxRegimeVersionsRepo({}, executor),
    listFfdReferenceRegistryRepo({}, executor),
    listProductTaxAttributesRepo({ limit: 500 }, executor),
    listPreFiscalValidationLogsRepo({ limit: 200 }, executor),
  ]);

  const [vatProfiles, activities, patents, assignments] = profile
    ? await Promise.all([
        listTaxVatProfilesRepo(profile.id, executor),
        listTaxActivityTypesRepo(profile.id, executor),
        listTaxPatentsRepo(profile.id, executor),
        listTaxRegimeAssignmentsRepo(profile.id, executor),
      ])
    : [[], [], [], []];

  const activeAssignments = assignments.filter((a) =>
    isDateWithinRange(asOfDate, a.assignment.effectiveFrom, a.assignment.effectiveTo),
  );
  const activeVatProfile =
    vatProfiles.find((v) => isDateWithinRange(asOfDate, v.effectiveFrom, v.effectiveTo)) ?? null;

  const activePatents = patents.filter(
    (p) =>
      p.patent.status === 'active' &&
      isDateWithinRange(asOfDate, p.patent.validFrom, p.patent.validTo),
  );
  const expiredOrLostPatents = patents.filter(
    (p) =>
      p.patent.status === 'expired' ||
      p.patent.status === 'lost_right' ||
      (p.patent.status === 'active' && asOfDate > p.patent.validTo),
  );

  const confirmedAttrs = productAttrs.filter((a) => a.attr.classificationStatus === 'confirmed');
  const unclassifiedOrReviewAttrs = productAttrs.filter(
    (a) => a.attr.classificationStatus !== 'confirmed',
  );

  const blockedLogsCount = recentLogs.filter((l) => l.log.decision === 'BLOCKED').length;
  const needsReviewLogsCount = recentLogs.filter(
    (l) => l.log.decision === 'NEEDS_REVIEW' && !l.log.overriddenByUserId,
  ).length;

  const comboCheck = validateRegimeCombination(
    activeAssignments.map((a) => ({
      code: a.regime.code as TaxRegimeCode,
      isMonoRegime: a.regime.isMonoRegime,
      compatibleWithCodes: (a.regime.compatibleWithCodes ?? []) as TaxRegimeCode[],
    })),
  );

  const checklist: TaxConfigChecklistItem[] = [];
  const missingItems: string[] = [];

  if (!profile) {
    checklist.push({
      code: 'PROFILE',
      label: 'Профиль ИП',
      status: 'missing',
      detail: 'Профиль налогоплательщика не заполнен — фискальные операции заблокированы',
    });
    missingItems.push('Не заполнен профиль ИП (taxpayer_profiles)');
  } else if (!profile.regionCode) {
    checklist.push({
      code: 'PROFILE_REGION',
      label: 'Регион ИП',
      status: 'warning',
      detail: 'Профиль создан, но не указан субъект РФ (region_code)',
    });
    missingItems.push('Не указан код субъекта РФ в профиле ИП');
  } else {
    checklist.push({
      code: 'PROFILE',
      label: 'Профиль ИП',
      status: 'ok',
      detail: `${profile.displayName} (регион ${profile.regionCode}, v${profile.version})`,
    });
  }

  if (activeAssignments.length === 0) {
    checklist.push({
      code: 'REGIME_ASSIGNMENTS',
      label: 'Активные налоговые режимы',
      status: 'missing',
      detail: `На ${asOfDate} нет действующих назначений режимов`,
    });
    missingItems.push('Не назначен ни один действующий налоговый режим на текущую дату');
  } else if (!comboCheck.valid) {
    checklist.push({
      code: 'REGIME_ASSIGNMENTS',
      label: 'Совмещение налоговых режимов',
      status: 'blocked',
      detail: comboCheck.reason ?? 'Незаконное совмещение режимов',
    });
  } else {
    checklist.push({
      code: 'REGIME_ASSIGNMENTS',
      label: 'Активные налоговые режимы',
      status: 'ok',
      detail: activeAssignments.map((a) => a.regime.name).join(' + '),
    });
  }

  const requiresVatProfile = activeAssignments.some(
    (a) =>
      a.regime.code === 'osno' ||
      a.regime.code === 'usn_income' ||
      a.regime.code === 'usn_income_expense' ||
      a.regime.code === 'eshn',
  );
  if (requiresVatProfile && !activeVatProfile) {
    checklist.push({
      code: 'VAT_PROFILE',
      label: 'Профиль НДС',
      status: 'missing',
      detail: `На ${asOfDate} не настроен действующий профиль НДС`,
    });
    missingItems.push('Не настроен действующий профиль НДС (tax_vat_profiles)');
  } else if (activeVatProfile) {
    checklist.push({
      code: 'VAT_PROFILE',
      label: 'Профиль НДС',
      status: activeVatProfile.verificationStatus === 'verified' ? 'ok' : 'warning',
      detail: `Режим ${activeVatProfile.vatMode}, тег 1199 = ${activeVatProfile.defaultFfdTag1199}`,
    });
  }

  const usesPsn = activeAssignments.some((a) => a.regime.code === 'psn');
  if (usesPsn) {
    if (activePatents.length === 0) {
      checklist.push({
        code: 'PATENTS',
        label: 'Патенты (ПСН)',
        status: expiredOrLostPatents.length > 0 ? 'expired' : 'missing',
        detail:
          expiredOrLostPatents.length > 0
            ? `Нет действующих патентов на ${asOfDate}; обнаружены истёкшие/утраченные (${expiredOrLostPatents.length})`
            : 'Назначен режим ПСН, но действующий патент не заведён',
      });
      missingItems.push('Отсутствует действующий патент для активного режима ПСН');
    } else {
      checklist.push({
        code: 'PATENTS',
        label: 'Патенты (ПСН)',
        status: 'ok',
        detail: `Действующих патентов: ${activePatents.length}`,
      });
    }
  }

  if (confirmedAttrs.length === 0) {
    checklist.push({
      code: 'PRODUCT_ATTRIBUTES_1212',
      label: 'Налоговые атрибуты товаров (тег 1212)',
      status: 'missing',
      detail: 'Нет ни одной подтверждённой классификации 1212 (DEFAULT 1 запрещён)',
    });
    missingItems.push('Не подтверждён признак предмета расчёта (тег 1212) для товаров/категорий');
  } else if (unclassifiedOrReviewAttrs.length > 0) {
    checklist.push({
      code: 'PRODUCT_ATTRIBUTES_1212',
      label: 'Налоговые атрибуты товаров (тег 1212)',
      status: 'warning',
      detail: `Подтверждено: ${confirmedAttrs.length}, требуют классификации/проверки: ${unclassifiedOrReviewAttrs.length}`,
    });
  } else {
    checklist.push({
      code: 'PRODUCT_ATTRIBUTES_1212',
      label: 'Налоговые атрибуты товаров (тег 1212)',
      status: 'ok',
      detail: `Подтверждено записей: ${confirmedAttrs.length}`,
    });
  }

  if (ffdEntries.length === 0) {
    checklist.push({
      code: 'FFD_REGISTRY',
      label: 'Справочник ФФД',
      status: 'blocked',
      detail: 'Справочник ffd_reference_registry пуст',
    });
  } else {
    checklist.push({
      code: 'FFD_REGISTRY',
      label: 'Справочник ФФД',
      status: 'ok',
      detail: `Нормативных записей ФФД: ${ffdEntries.length}`,
    });
  }

  // Derive honest aggregate health state
  let healthState: TaxConfigHealthState;
  if (!profile || activeAssignments.length === 0) {
    healthState = 'not_configured';
  } else if (!comboCheck.valid || ffdEntries.length === 0) {
    healthState = 'blocked';
  } else if (
    (usesPsn && activePatents.length === 0 && expiredOrLostPatents.length > 0) ||
    expiredOrLostPatents.length > 0
  ) {
    healthState = 'expired';
  } else if (
    missingItems.length > 0 ||
    unclassifiedOrReviewAttrs.length > 0 ||
    needsReviewLogsCount > 0 ||
    activeVatProfile?.verificationStatus !== 'verified'
  ) {
    healthState = missingItems.length > 0 && !activeVatProfile ? 'not_configured' : 'requires_review';
  } else {
    healthState = 'configured';
  }

  return {
    healthState,
    profile: profile ? mapProfileRow(profile) : null,
    activeRegimes: activeAssignments.map((a) => ({
      assignmentId: a.assignment.id,
      regimeCode: a.regime.code as TaxRegimeCode,
      regimeName: a.regime.name,
      isPrimary: a.assignment.isPrimary,
      effectiveFrom: a.assignment.effectiveFrom,
      effectiveTo: a.assignment.effectiveTo ?? null,
      usesKkt: a.regime.usesKkt,
    })),
    activeVatProfile: activeVatProfile ? mapVatProfileRow(activeVatProfile) : null,
    counts: {
      regimes: regimes.length,
      regimeVersions: versions.length,
      vatProfiles: vatProfiles.length,
      activityTypes: activities.length,
      activePatents: activePatents.length,
      expiredPatents: expiredOrLostPatents.length,
      assignments: assignments.length,
      productAttributesConfirmed: confirmedAttrs.length,
      productAttributesUnclassifiedOrReview: unclassifiedOrReviewAttrs.length,
      ffdReferenceEntries: ffdEntries.length,
      validationLogsTotal: recentLogs.length,
      validationLogsBlocked: blockedLogsCount,
      validationLogsNeedsReview: needsReviewLogsCount,
    },
    checklist,
    missingItems,
    combinationValidation: {
      valid: comboCheck.valid,
      error: comboCheck.reason,
    },
    asOfDate,
    storeTimezone,
  };
}

export async function listTaxLookupsService(actor: TaxActorContext) {
  assertPermission(actor, 'tax.read');
  return listTaxLookupWarehousesAndCategoriesRepo();
}
