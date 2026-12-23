import { randomUUID } from 'node:crypto';
import type {
  FfdReferenceEntryDto,
  FutureTaxSnapshotContract,
  NpdRoutingOutcome,
  ProductTaxAttributeDto,
  PsnRestrictedCategory,
  ResolvedLineTaxDetails,
  TaxActivityTypeDto,
  TaxPatentDto,
  TaxpayerProfileDto,
  TaxRegimeAssignmentDto,
  TaxRegimeCode,
  TaxRegimeDto,
  TaxRegimeVersionDto,
  TaxResolutionIssue,
  TaxResolutionRequestInput,
  TaxResolutionResultDto,
  TaxVatProfileDto,
} from '../../../../shared/taxes-stage4b0.ts';
import { db, type DbExecutor } from '../../infrastructure/database/pool.ts';
import {
  getActiveTaxpayerProfileRepo,
  listFfdReferenceRegistryRepo,
  listProductTaxAttributesForLookupRepo,
  listTaxActivityTypesRepo,
  listTaxPatentsRepo,
  listTaxRegimeAssignmentsRepo,
  listTaxRegimesRepo,
  listTaxRegimeVersionsRepo,
  listTaxVatProfilesRepo,
} from './tax-config.repository.ts';
import {
  AUSN_EXPERIMENT_ENDS_AT,
  AUSN_FFD_SNO_EFFECTIVE_FROM,
  calculateIncludedVatKopeks,
  computeDeterministicInputHash,
  DEFAULT_STORE_TIMEZONE,
  evaluatePsnLossOfRightThreshold,
  evaluateUsnVatExemptionThreshold,
  formatKopeksToMoney,
  isAusnRegimeCode,
  isDateWithinRange,
  isInVat22TransitionWindow,
  isSnoIncludedInKktMask1062,
  isUsnRegimeCode,
  isValidSingleSnoBitmask1055,
  mapVat1199ForPrepayment,
  parseMoneyToKopeks,
  resolveIsoDateInTimezone,
  resolvePaymentMethod1214FromOperation,
  validateRegimeCombination,
} from './tax-normative.ts';

/* ============================================================================
 * Stage 4B.0 — Fail-Closed Deterministic TaxRuleResolver (Cascade A → G)
 * Implements BR-102, BR-103, BR-104, BR-107, BR-110.
 * Zero silent fallbacks; zero DEFAULT 1 for 1212; zero 1214 on product card;
 * counterparty type & sales channel NEVER dictate taxpayer's tax regime.
 * ============================================================================ */

export interface TaxResolverContextData {
  profile: TaxpayerProfileDto | null;
  regimes: TaxRegimeDto[];
  regimeVersions: TaxRegimeVersionDto[];
  vatProfiles: TaxVatProfileDto[];
  activityTypes: TaxActivityTypeDto[];
  patents: TaxPatentDto[];
  assignments: TaxRegimeAssignmentDto[];
  productTaxAttributes: ProductTaxAttributeDto[];
  ffdRegistry: FfdReferenceEntryDto[];
}

function getAssignmentSpecificityScore(
  assignment: TaxRegimeAssignmentDto,
  req: {
    cashRegisterId?: string | null;
    warehouseId?: string | null;
    activityTypeId?: string | null;
  },
): number | null {
  // If assignment specifies a scope dimension, request MUST match it
  if (assignment.cashRegisterId && assignment.cashRegisterId !== req.cashRegisterId) {
    return null;
  }
  if (assignment.warehouseId && assignment.warehouseId !== req.warehouseId) {
    return null;
  }
  if (assignment.activityTypeId && assignment.activityTypeId !== req.activityTypeId) {
    return null;
  }

  let score = 0;
  if (assignment.cashRegisterId) score += 4;
  if (assignment.warehouseId) score += 2;
  if (assignment.activityTypeId) score += 1;
  return score;
}

function findActiveFfdEntry(
  registry: readonly FfdReferenceEntryDto[],
  kind: FfdReferenceEntryDto['registryKind'],
  code: string,
  operationDate: string,
  ffdVersion?: string | null,
): FfdReferenceEntryDto | null {
  const candidates = registry.filter(
    (entry) =>
      entry.registryKind === kind &&
      entry.code === code &&
      !entry.isRepealed &&
      isDateWithinRange(operationDate, entry.effectiveFrom, entry.effectiveTo) &&
      (!ffdVersion || entry.ffdVersions.includes(ffdVersion as FfdReferenceEntryDto['ffdVersions'][number])),
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.versionNumber - a.versionNumber);
  return candidates[0] ?? null;
}

function resolveProductAttributeForLine(
  attrs: readonly ProductTaxAttributeDto[],
  productId: string | null | undefined,
  categoryId: string | null | undefined,
  operationDate: string,
): ProductTaxAttributeDto | null {
  const active = attrs.filter((a) => isDateWithinRange(operationDate, a.effectiveFrom, a.effectiveTo));

  if (productId) {
    const productMatches = active
      .filter((a) => a.productId === productId)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.createdAt.localeCompare(a.createdAt));
    if (productMatches.length > 0) return productMatches[0]!;
  }

  if (categoryId) {
    const catMatches = active
      .filter((a) => a.categoryId === categoryId)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.createdAt.localeCompare(a.createdAt));
    if (catMatches.length > 0) return catMatches[0]!;
  }

  return null;
}

function resolvePatentForLine(params: {
  patents: readonly TaxPatentDto[];
  assignment: TaxRegimeAssignmentDto;
  operationDate: string;
  activityTypeId: string | null;
  warehouseId: string | null;
  regionCode: string | null;
  municipalityCode: string | null;
  objectAddress: string | null;
}): {
  patent: TaxPatentDto | null;
  conflict: boolean;
  reason: string | null;
} {
  const { patents, assignment, operationDate, activityTypeId, warehouseId, regionCode, municipalityCode, objectAddress } = params;

  // If assignment explicitly references a patent, validate that specific patent strictly
  if (assignment.patentId) {
    const linked = patents.find((p) => p.id === assignment.patentId);
    if (!linked) {
      return { patent: null, conflict: false, reason: 'Привязанный к назначению ПСН патент не найден' };
    }
    if (linked.status !== 'active') {
      return {
        patent: null,
        conflict: false,
        reason: `Патент № ${linked.patentNumber} имеет статус "${linked.status}" (не активен)`,
      };
    }
    if (!isDateWithinRange(operationDate, linked.validFrom, linked.validTo)) {
      return {
        patent: null,
        conflict: false,
        reason: `Срок действия патента № ${linked.patentNumber} (${linked.validFrom}..${linked.validTo}) не покрывает дату операции ${operationDate}`,
      };
    }
    if (regionCode && linked.regionCode !== regionCode) {
      return {
        patent: null,
        conflict: false,
        reason: `Регион операции (${regionCode}) не совпадает с регионом патента № ${linked.patentNumber} (${linked.regionCode})`,
      };
    }
    if (linked.municipalityCode && municipalityCode && linked.municipalityCode !== municipalityCode) {
      return {
        patent: null,
        conflict: false,
        reason: `Муниципалитет операции (${municipalityCode}) не совпадает с патентом № ${linked.patentNumber} (${linked.municipalityCode})`,
      };
    }
    if (linked.warehouseId && warehouseId && linked.warehouseId !== warehouseId) {
      return {
        patent: null,
        conflict: false,
        reason: `Склад/торговая точка операции не совпадает с объектом патента № ${linked.patentNumber}`,
      };
    }
    if (linked.objectAddress && objectAddress && linked.objectAddress.trim().toLowerCase() !== objectAddress.trim().toLowerCase()) {
      return {
        patent: null,
        conflict: false,
        reason: `Адрес объекта операции не совпадает с адресом патента № ${linked.patentNumber}`,
      };
    }
    return { patent: linked, conflict: false, reason: null };
  }

  // Otherwise search matching active patents
  const matching = patents.filter((p) => {
    if (p.status !== 'active') return false;
    if (!isDateWithinRange(operationDate, p.validFrom, p.validTo)) return false;
    if (activityTypeId && p.activityTypeId !== activityTypeId) return false;
    if (regionCode && p.regionCode !== regionCode) return false;
    if (p.municipalityCode && municipalityCode && p.municipalityCode !== municipalityCode) return false;
    if (p.warehouseId && warehouseId && p.warehouseId !== warehouseId) return false;
    if (p.objectAddress && objectAddress && p.objectAddress.trim().toLowerCase() !== objectAddress.trim().toLowerCase()) {
      return false;
    }
    return true;
  });

  if (matching.length === 0) {
    return {
      patent: null,
      conflict: false,
      reason: `На дату ${operationDate} отсутствует действующий патент, покрывающий территорию, объект и вид деятельности`,
    };
  }
  if (matching.length > 1) {
    return {
      patent: null,
      conflict: true,
      reason: `Конфликт пересекающихся активных патентов (${matching.map((m) => m.patentNumber).join(', ')}): автоматический выбор запрещён`,
    };
  }
  return { patent: matching[0]!, conflict: false, reason: null };
}

/**
 * Pure deterministic TaxRuleResolver (Cascade A → G).
 * Same inputs + same rule versions ALWAYS produce the exact same result & inputHash.
 */
export function resolveTaxRulesPure(
  request: TaxResolutionRequestInput,
  ctx: TaxResolverContextData,
  options: { calculationId?: string } = {},
): TaxResolutionResultDto {
  const calculationId = options.calculationId ?? randomUUID();
  const storeTimezone = request.storeTimezone || DEFAULT_STORE_TIMEZONE;
  const operationDate = resolveIsoDateInTimezone(request.operationTimestamp, storeTimezone);

  const errors: TaxResolutionIssue[] = [];
  const warnings: TaxResolutionIssue[] = [];
  const unresolvableReasons: string[] = [];

  const regimeById = new Map(ctx.regimes.map((r) => [r.id, r]));
  const regimeByCode = new Map(ctx.regimes.map((r) => [r.code, r]));
  const versionById = new Map(ctx.regimeVersions.map((v) => [v.id, v]));
  const activityById = new Map(ctx.activityTypes.map((a) => [a.id, a]));

  const inputHash = computeDeterministicInputHash({
    documentType: request.documentType,
    documentId: request.documentId ?? null,
    operationDate,
    storeTimezone,
    warehouseId: request.warehouseId ?? null,
    cashRegisterId: request.cashRegisterId ?? null,
    activityTypeId: request.activityTypeId ?? null,
    regionCode: request.regionCode ?? ctx.profile?.regionCode ?? null,
    municipalityCode: request.municipalityCode ?? ctx.profile?.municipalityCode ?? null,
    settlementState: request.settlementState ?? null,
    counterpartyType: request.counterpartyType,
    lines: request.lines.map((l) => ({
      lineId: l.lineId,
      productId: l.productId ?? null,
      categoryId: l.categoryId ?? null,
      activityTypeId: l.activityTypeId ?? null,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
    })),
    kktContext: request.kktContext ?? null,
    profileVersion: ctx.profile?.version ?? null,
    originalSaleTaxSnapshot: request.originalSaleTaxSnapshot ?? null,
  });

  if (!operationDate) {
    errors.push({
      code: 'TAX_INVALID_OPERATION_DATE',
      severity: 'error',
      message: `Некорректная дата/время операции или часовой пояс (${request.operationTimestamp}, ${storeTimezone})`,
    });
    unresolvableReasons.push('Некорректная дата операции');
    return buildUnresolvedResult({
      calculationId,
      operationDate: request.operationTimestamp,
      storeTimezone,
      inputHash,
      request,
      errors,
      warnings,
      unresolvableReasons,
      profileId: ctx.profile?.id ?? null,
    });
  }

  /* --------------------------------------------------------------------------
   * CASCADE A: Return / Correction / Credit Repayment → Immutable Original Snapshot!
   * Never recalculates a return using current tax settings!
   * -------------------------------------------------------------------------- */
  if (request.documentType === 'return') {
    const snap = request.originalSaleTaxSnapshot;
    if (!snap) {
      errors.push({
        code: 'TAX_RETURN_MISSING_ORIGINAL_SNAPSHOT',
        severity: 'error',
        message:
          'Для возврата обязателен неизменяемый налоговый снимок исходной продажи (пересчёт по текущим ставкам запрещён, BR-103/BR-104)',
        legalBasis: 'BR-103, BR-104',
      });
      unresolvableReasons.push('Отсутствует налоговый снимок исходной продажи');
      return buildUnresolvedResult({
        calculationId,
        operationDate,
        storeTimezone,
        inputHash,
        request,
        errors,
        warnings,
        unresolvableReasons,
        profileId: ctx.profile?.id ?? null,
      });
    }

    const regime = regimeByCode.get(snap.appliedTaxRegimeCode) ?? null;
    const isNpd = snap.appliedTaxRegimeCode === 'npd';
    const resolvedLines: ResolvedLineTaxDetails[] = [];
    let totalKopeks = 0n;
    let totalVatKopeks = 0n;

    for (const reqLine of request.lines) {
      const snapLine =
        snap.lines.find((sl) => sl.lineId === reqLine.lineId) ??
        (reqLine.productId ? snap.lines.find((sl) => sl.productId === reqLine.productId) : undefined);

      if (!snapLine) {
        errors.push({
          code: 'TAX_RETURN_LINE_NOT_IN_SNAPSHOT',
          severity: 'error',
          lineId: reqLine.lineId,
          message: `Строка возврата "${reqLine.name}" не найдена в историческом налоговом снимке исходной продажи`,
        });
        continue;
      }

      const lineKopeks = parseMoneyToKopeks(reqLine.lineTotal);
      const vatKopeks = isNpd ? 0n : calculateIncludedVatKopeks(lineKopeks, snapLine.vatTag1199);
      totalKopeks += lineKopeks;
      totalVatKopeks += vatKopeks;

      resolvedLines.push({
        lineId: reqLine.lineId,
        productId: reqLine.productId ?? null,
        categoryId: reqLine.categoryId ?? null,
        appliedRegimeCode: snap.appliedTaxRegimeCode,
        snoBitmask1055: snap.snoBitmask1055,
        snoBitIndex1055: snap.snoBitIndex1055,
        vatTag1199: snapLine.vatTag1199,
        vatRatePct: snapLine.vatRatePct,
        vatAmount: formatKopeksToMoney(vatKopeks),
        paymentSubject1212: snapLine.paymentSubject1212,
        classificationStatus: 'confirmed',
        paymentMethod1214: snapLine.paymentMethod1214,
        measureUnit2108: snapLine.measureUnit2108,
        isExcisable: null,
        markingCategory: null,
        psnRestrictedCategory: null,
        appliedProductTaxAttributeId: snapLine.appliedProductTaxAttributeId,
        appliedAssignmentId: null,
        appliedPatentId: snap.taxPatentId,
        lineTotal: formatKopeksToMoney(lineKopeks),
      });
    }

    const npdRouting: NpdRoutingOutcome | null = isNpd
      ? {
          isNpdRoute: true,
          eligibleForFiscalAdapter: false,
          resaleBlocked: false,
          appliedRatePct: request.counterpartyType === 'individual' ? 4 : 6,
          reason: 'Возврат по операции НПД оформляется через аннулирование чека НПД (без ККТ, BR-110)',
          legalBasis: 'ст. 8, ст. 14 ФЗ № 422-ФЗ',
        }
      : null;

    const futureSnapshot: FutureTaxSnapshotContract | null =
      errors.length === 0
        ? {
            ...snap,
            lines: resolvedLines.map((rl) => ({
              lineId: rl.lineId,
              productId: rl.productId,
              categoryId: rl.categoryId,
              vatTag1199: rl.vatTag1199!,
              vatRatePct: rl.vatRatePct,
              vatAmount: rl.vatAmount,
              paymentSubject1212: rl.paymentSubject1212!,
              paymentMethod1214: rl.paymentMethod1214!,
              measureUnit2108: rl.measureUnit2108,
              lineTotal: rl.lineTotal,
              appliedProductTaxAttributeId: rl.appliedProductTaxAttributeId,
            })),
            operationPaymentRecognitionDates: {
              operationDate,
              paymentDate: request.paymentDate ?? operationDate,
              recognitionDate: request.paymentDate ?? operationDate,
              storeTimezone,
            },
            calculationBasisAndRoundingNotes:
              'Возврат рассчитан строго по неизменяемому историческому налоговому снимку исходной продажи (BR-103/BR-104); арифметика BigInt в копейках.',
          }
        : null;

    return {
      calculationId,
      operationDate,
      storeTimezone,
      route: isNpd ? 'npd_non_kkt' : errors.length > 0 ? 'unresolved' : 'kkt_fiscal',
      npdRouting,
      resolvedRegimeCode: snap.appliedTaxRegimeCode,
      resolvedRegimeName: regime?.name ?? snap.appliedTaxRegimeCode,
      selectionBasis: 'Неизменяемый исторический налоговый снимок исходной продажи (каскад A, BR-103/BR-104)',
      snoBitIndex1055: snap.snoBitIndex1055,
      snoBitmask1055: snap.snoBitmask1055,
      kktRegisteredSnoMask1062:
        request.kktContext?.registeredSnoMask1062 ?? snap.kktRegisteredSnoMask1062,
      vatProfileId: snap.taxVatProfileId,
      vatMode: null,
      patentId: snap.taxPatentId,
      patentNumber: null,
      activityTypeId: snap.taxActivityTypeId,
      ruleVersionIds: {
        taxpayerProfileId: ctx.profile?.id ?? null,
        taxRegimeId: regime?.id ?? null,
        taxRegimeVersionId: snap.taxRegimeVersionId,
        taxVatProfileId: snap.taxVatProfileId,
        taxPatentId: snap.taxPatentId,
        assignmentIds: [],
        productTaxAttributeIds: resolvedLines
          .map((l) => l.appliedProductTaxAttributeId)
          .filter((x): x is string => Boolean(x)),
        ffdReferenceEntryIds: snap.ffdVersionAndOrderRefs.registryEntryIds,
      },
      lines: resolvedLines,
      totalAmount: formatKopeksToMoney(totalKopeks),
      totalVatAmount: formatKopeksToMoney(totalVatKopeks),
      warnings,
      errors,
      unresolvableReasons,
      inputHash,
      futureTaxSnapshot: futureSnapshot,
    };
  }

  /* --------------------------------------------------------------------------
   * Profile & Lawful Active Regime Combination Verification (BR-102)
   * -------------------------------------------------------------------------- */
  if (!ctx.profile || !ctx.profile.isActive) {
    errors.push({
      code: 'TAX_PROFILE_NOT_CONFIGURED',
      severity: 'error',
      message:
        'Профиль налогоплательщика (ИП) не настроен или не активен — определение налоговых реквизитов заблокировано',
    });
    unresolvableReasons.push('Отсутствует активный профиль ИП');
    return buildUnresolvedResult({
      calculationId,
      operationDate,
      storeTimezone,
      inputHash,
      request,
      errors,
      warnings,
      unresolvableReasons,
      profileId: null,
    });
  }

  const effectiveRegionCode = request.regionCode ?? ctx.profile.regionCode ?? null;
  const effectiveMunicipalityCode =
    request.municipalityCode ?? ctx.profile.municipalityCode ?? null;

  const activeAssignmentsOnDate = ctx.assignments.filter((a) =>
    isDateWithinRange(operationDate, a.effectiveFrom, a.effectiveTo),
  );

  if (activeAssignmentsOnDate.length === 0) {
    errors.push({
      code: 'TAX_NO_ACTIVE_ASSIGNMENTS',
      severity: 'error',
      message: `На дату операции ${operationDate} нет ни одного активного назначения налогового режима`,
    });
    unresolvableReasons.push('Нет активного назначения налогового режима на дату операции');
    return buildUnresolvedResult({
      calculationId,
      operationDate,
      storeTimezone,
      inputHash,
      request,
      errors,
      warnings,
      unresolvableReasons,
      profileId: ctx.profile.id,
    });
  }

  const activeRegimeDescriptors = activeAssignmentsOnDate
    .map((a) => regimeById.get(a.taxRegimeId))
    .filter((r): r is TaxRegimeDto => Boolean(r));

  const combinationCheck = validateRegimeCombination(activeRegimeDescriptors);
  if (!combinationCheck.valid) {
    errors.push({
      code: combinationCheck.code ?? 'TAX_COMBINATION_ILLEGAL',
      severity: 'error',
      message: combinationCheck.reason ?? 'Обнаружено незаконное совмещение активных налоговых режимов',
      legalBasis: 'BR-102 / НК РФ',
    });
  }

  /* --------------------------------------------------------------------------
   * CASCADE E: Compute Tag 1214 strictly from operation settlement state
   * -------------------------------------------------------------------------- */
  const method1214Result = resolvePaymentMethod1214FromOperation(request.settlementState);
  let resolvedTag1214: number | null = null;
  const ffdUsedIds = new Set<string>();
  const legalOrderRefs = new Set<string>();

  if (!method1214Result.ok) {
    errors.push({
      code: method1214Result.code,
      severity: 'error',
      message: method1214Result.message,
      legalBasis: 'Приказ ФНС ЕД-7-20/662@ Табл. 28/100; BR-104',
    });
  } else {
    resolvedTag1214 = method1214Result.tag1214;
    const ffd1214 = findActiveFfdEntry(
      ctx.ffdRegistry,
      'payment_method_1214',
      String(resolvedTag1214),
      operationDate,
      request.kktContext?.ffdVersion ?? null,
    );
    if (!ffd1214) {
      errors.push({
        code: 'TAX_FFD_1214_NOT_IN_REGISTRY',
        severity: 'error',
        message: `Код способа расчёта 1214=${resolvedTag1214} не найден или не действует в ffd_reference_registry на дату ${operationDate}`,
      });
    } else {
      ffdUsedIds.add(ffd1214.id);
      legalOrderRefs.add(ffd1214.legalOrderRef);
    }
  }

  // Active VAT profile on operation date
  const activeVatProfilesOnDate = ctx.vatProfiles.filter((v) =>
    isDateWithinRange(operationDate, v.effectiveFrom, v.effectiveTo),
  );
  if (activeVatProfilesOnDate.length > 1) {
    errors.push({
      code: 'TAX_VAT_PROFILE_CONFLICT',
      severity: 'error',
      message: `Обнаружено несколько пересекающихся профилей НДС на дату ${operationDate}`,
    });
  }
  const activeVatProfile = activeVatProfilesOnDate[0] ?? null;

  /* --------------------------------------------------------------------------
   * CASCADE B, C, D, F, G — Resolve each operation line deterministically
   * -------------------------------------------------------------------------- */
  const resolvedLines: ResolvedLineTaxDetails[] = [];
  const usedAssignmentIds = new Set<string>();
  const usedAttrIds = new Set<string>();
  const distinctLineRegimeCodes = new Set<TaxRegimeCode>();
  const distinctLineSnoMasks = new Set<number>();

  let primaryRegime: TaxRegimeDto | null = null;
  let primaryVersion: TaxRegimeVersionDto | null = null;
  let primaryPatent: TaxPatentDto | null = null;
  let primaryActivityId: string | null = request.activityTypeId ?? null;
  let selectionBasis = '';

  let totalKopeks = 0n;
  let totalVatKopeks = 0n;
  let npdResaleBlocked = false;

  const taxYear = Number.parseInt(operationDate.slice(0, 4), 10);
  const ffdVersion = request.kktContext?.ffdVersion ?? null;

  for (const line of request.lines) {
    const lineKopeks = parseMoneyToKopeks(line.lineTotal);
    totalKopeks += lineKopeks;

    // Step D1: Product / Category Tax Attributes (Product overrides Category)
    const productAttr = resolveProductAttributeForLine(
      ctx.productTaxAttributes,
      line.productId,
      line.categoryId,
      operationDate,
    );
    if (productAttr) {
      usedAttrIds.add(productAttr.id);
    }

    const lineActivityTypeId =
      line.explicitActivityTypeId ??
      line.activityTypeId ??
      productAttr?.activityTypeId ??
      request.activityTypeId ??
      null;

    // Step B: Find matching active assignments by (warehouse, cashRegister, activityType)
    // NOTE: counterpartyType & salesChannel are STRICTLY excluded from SNO selection!
    const scoredMatches: Array<{ assignment: TaxRegimeAssignmentDto; score: number }> = [];
    for (const assignment of activeAssignmentsOnDate) {
      const score = getAssignmentSpecificityScore(assignment, {
        cashRegisterId: request.cashRegisterId ?? null,
        warehouseId: request.warehouseId ?? null,
        activityTypeId: lineActivityTypeId,
      });
      if (score !== null) {
        scoredMatches.push({ assignment, score });
      }
    }

    let selectedAssignment: TaxRegimeAssignmentDto | null = null;
    if (scoredMatches.length === 0) {
      errors.push({
        code: 'TAX_NO_MATCHING_ASSIGNMENT',
        severity: 'error',
        lineId: line.lineId,
        message: `Не удалось подобрать активное назначение налогового режима для строки "${line.name}" на ${operationDate}`,
      });
    } else {
      // Highest specificity first; then lowest priority number (higher precedence)
      scoredMatches.sort(
        (a, b) => b.score - a.score || a.assignment.priority - b.assignment.priority,
      );
      const top = scoredMatches[0]!;
      const ties = scoredMatches.filter(
        (m) => m.score === top.score && m.assignment.priority === top.assignment.priority,
      );

      if (ties.length > 1) {
        // Check if ties represent a real conflict (different regimes or different patents)
        const uniqueTieRegimes = new Set(ties.map((t) => `${t.assignment.taxRegimeId}:${t.assignment.patentId ?? ''}`));
        if (uniqueTieRegimes.size > 1) {
          // If specificity == 0 (generic assignments), allow isPrimary ONLY if strictly one is marked isPrimary AND no other non-primary has higher specificity
          // Per BR-104 (C): equal priority conflict MUST return BLOCKED (NO silent fallback to is_primary)!
          errors.push({
            code: 'TAX_ASSIGNMENT_CONFLICT',
            severity: 'error',
            lineId: line.lineId,
            message: `Конфликт равноприоритетных назначений налогового режима для строки "${line.name}" (${ties.map((t) => t.assignment.taxRegimeCode).join(' vs ')}) — автоматический fallback на is_primary запрещён (BR-104)`,
            legalBasis: 'BR-104',
          });
        } else {
          selectedAssignment = top.assignment;
        }
      } else {
        selectedAssignment = top.assignment;
      }
    }

    const lineRegime = selectedAssignment ? (regimeById.get(selectedAssignment.taxRegimeId) ?? null) : null;
    const lineVersion = selectedAssignment
      ? (versionById.get(selectedAssignment.taxRegimeVersionId) ?? null)
      : null;

    if (selectedAssignment) {
      usedAssignmentIds.add(selectedAssignment.id);
    }

    if (lineRegime && lineVersion) {
      if (!isDateWithinRange(operationDate, lineVersion.effectiveFrom, lineVersion.effectiveTo)) {
        errors.push({
          code: 'TAX_REGIME_VERSION_OUT_OF_DATE',
          severity: 'error',
          lineId: line.lineId,
          message: `Версия налогового режима "${lineRegime.name}" (${lineVersion.effectiveFrom}..${lineVersion.effectiveTo ?? '∞'}) не действует на дату ${operationDate}`,
        });
      }
      if (lineVersion.verificationStatus !== 'verified') {
        warnings.push({
          code: 'TAX_REGIME_VERSION_UNVERIFIED',
          severity: 'warning',
          lineId: line.lineId,
          message: `Версия правил "${lineRegime.name}" имеет статус проверки "${lineVersion.verificationStatus}"`,
        });
      }
    }

    // Track primary resolved regime & basis
    if (lineRegime && !primaryRegime) {
      primaryRegime = lineRegime;
      primaryVersion = lineVersion;
      primaryActivityId = lineActivityTypeId;
      selectionBasis = selectedAssignment?.isPrimary
        ? `Назначение режима "${lineRegime.name}" (is_primary, приоритет ${selectedAssignment.priority}, с ${selectedAssignment.effectiveFrom})`
        : `Точечное назначение режима "${lineRegime.name}" (приоритет ${selectedAssignment?.priority ?? '-'}, с ${selectedAssignment?.effectiveFrom ?? '-'})`;
    }

    if (lineRegime) {
      distinctLineRegimeCodes.add(lineRegime.code);
      if (lineRegime.ffdSnoBitmask !== null) {
        distinctLineSnoMasks.add(lineRegime.ffdSnoBitmask);
      }
    }

    // Step C: PSN Patent validation + prohibited goods (Art. 346.43 p. 3) + independent PSN threshold (Art. 346.45 p. 6 / 425-FZ)
    let linePatent: TaxPatentDto | null = null;
    if (lineRegime?.code === 'psn' && selectedAssignment) {
      const patentResolution = resolvePatentForLine({
        patents: ctx.patents,
        assignment: selectedAssignment,
        operationDate,
        activityTypeId: lineActivityTypeId,
        warehouseId: request.warehouseId ?? null,
        regionCode: effectiveRegionCode,
        municipalityCode: effectiveMunicipalityCode,
        objectAddress: request.objectAddress ?? null,
      });

      if (patentResolution.conflict) {
        errors.push({
          code: 'TAX_PATENT_CONFLICT',
          severity: 'error',
          lineId: line.lineId,
          message: patentResolution.reason ?? 'Конфликт пересекающихся патентов',
          legalBasis: 'гл. 26.5 НК РФ; BR-104',
        });
      } else if (!patentResolution.patent) {
        errors.push({
          code: 'TAX_PATENT_INACTIVE_OR_MISMATCH',
          severity: 'error',
          lineId: line.lineId,
          message: patentResolution.reason ?? 'Отсутствует действующий патент для ПСН',
          legalBasis: 'гл. 26.5 НК РФ',
        });
      } else {
        linePatent = patentResolution.patent;
        if (!primaryPatent) primaryPatent = linePatent;
      }

      // Check activity PSN eligibility
      if (lineActivityTypeId) {
        const act = activityById.get(lineActivityTypeId);
        if (act && !act.isPsnEligible) {
          errors.push({
            code: 'TAX_PSN_ACTIVITY_INELIGIBLE',
            severity: 'error',
            lineId: line.lineId,
            message: `Вид деятельности "${act.name}" не допускает применение ПСН`,
            legalBasis: 'п. 3 ст. 346.43 НК РФ',
          });
        }
      }

      // Check prohibited goods on PSN (shoes, natural_fur, marked_medicines, excisable_goods)
      const restrictedCat = productAttr?.psnRestrictedCategory ?? null;
      if (restrictedCat || productAttr?.isExcisable === true) {
        errors.push({
          code: 'TAX_PSN_PROHIBITED_GOODS',
          severity: 'error',
          lineId: line.lineId,
          message: `Товар "${line.name}" запрещён к реализации в рамках ПСН (${restrictedCat ?? 'подакцизный товар'}, п. 3 ст. 346.43 НК РФ)`,
          legalBasis: 'п. 3 ст. 346.43 НК РФ',
        });
      }

      // Independent PSN threshold check (425-FZ: 20M in 2026, 15M in 2027, 10M in 2028+)
      if (request.incomeMetrics) {
        const psnPrior = request.incomeMetrics.priorYearCombinedUsnPsnIncomeRub;
        const psnCurr =
          request.incomeMetrics.currentYearCombinedUsnPsnIncomeRub ??
          request.incomeMetrics.currentYearPsnIncomeRub;

        if (taxYear === 2026 && typeof psnPrior === 'number') {
          const priorCheck = evaluatePsnLossOfRightThreshold({
            taxYear: 2026,
            basisPeriod: 'prior_year',
            combinedUsnPsnIncomeRub: psnPrior,
            limitsOverrideJson: lineVersion?.limitsJson ?? null,
          });
          if (priorCheck.exceeded) {
            errors.push({
              code: 'TAX_PSN_THRESHOLD_EXCEEDED_PRIOR_YEAR',
              severity: 'error',
              lineId: line.lineId,
              message: priorCheck.message,
              legalBasis: priorCheck.legalBasis,
            });
          }
        }
        if (typeof psnCurr === 'number') {
          const currCheck = evaluatePsnLossOfRightThreshold({
            taxYear,
            basisPeriod: 'current_year',
            combinedUsnPsnIncomeRub: psnCurr,
            limitsOverrideJson: lineVersion?.limitsJson ?? null,
          });
          if (currCheck.exceeded) {
            errors.push({
              code: 'TAX_PSN_THRESHOLD_EXCEEDED_CURRENT_YEAR',
              severity: 'error',
              lineId: line.lineId,
              message: currCheck.message,
              legalBasis: currCheck.legalBasis,
            });
          }
        }
      }
    }

    // Step F (NPD check): Forbid resale & mark non-KKT route
    if (lineRegime?.code === 'npd') {
      const act = lineActivityTypeId ? activityById.get(lineActivityTypeId) : null;
      if (act?.isResaleTrade) {
        npdResaleBlocked = true;
        errors.push({
          code: 'TAX_NPD_RESALE_FORBIDDEN',
          severity: 'error',
          lineId: line.lineId,
          message: `Перепродажа чужих товаров ("${act.name}") прямо запрещена на режиме НПД (п. 2 ч. 2 ст. 4 ФЗ № 422-ФЗ)`,
          legalBasis: 'п. 2 ч. 2 ст. 4 ФЗ № 422-ФЗ; BR-110',
        });
      }
      if (
        request.incomeMetrics &&
        typeof request.incomeMetrics.currentYearNpdIncomeRub === 'number' &&
        request.incomeMetrics.currentYearNpdIncomeRub > 2_400_000
      ) {
        errors.push({
          code: 'TAX_NPD_INCOME_LIMIT_EXCEEDED',
          severity: 'error',
          lineId: line.lineId,
          message: `Превышен годовой лимит дохода НПД 2 400 000 ₽ (${request.incomeMetrics.currentYearNpdIncomeRub.toLocaleString('ru-RU')} ₽)`,
          legalBasis: 'п. 8 ч. 2 ст. 4 ФЗ № 422-ФЗ',
        });
      }
    }

    // Step F/G (AUSN checks): Block bits 6/7 (64/128) strictly before 2027-03-01 & after 2027-12-31
    if (lineRegime && isAusnRegimeCode(lineRegime.code)) {
      const snoEffFrom = lineRegime.ffdSnoEffectiveFrom ?? AUSN_FFD_SNO_EFFECTIVE_FROM;
      const expEnds = lineRegime.experimentEndsAt ?? AUSN_EXPERIMENT_ENDS_AT;
      if (operationDate < snoEffFrom) {
        errors.push({
          code: 'TAX_AUSN_SNO_BEFORE_EFFECTIVE_DATE',
          severity: 'error',
          lineId: line.lineId,
          message: `Применение кодов ФФД АУСН (бит ${lineRegime.ffdSnoBitIndex} → маска ${lineRegime.ffdSnoBitmask}) запрещено до ${snoEffFrom} (Приказ ФНС ЕД-1-20/658@)`,
          legalBasis: 'Приказ ФНС от 04.09.2026 № ЕД-1-20/658@',
        });
      }
      if (operationDate > expEnds) {
        errors.push({
          code: 'TAX_AUSN_EXPERIMENT_EXPIRED',
          severity: 'error',
          lineId: line.lineId,
          message: `Срок эксперимента АУСН истёк ${expEnds} (ФЗ № 17-ФЗ)`,
          legalBasis: 'ФЗ от 25.02.2022 № 17-ФЗ',
        });
      }
      if (!effectiveRegionCode) {
        errors.push({
          code: 'TAX_AUSN_REGION_UNCONFIRMED',
          severity: 'error',
          lineId: line.lineId,
          message: 'Для применения АУСН требуется подтверждённый субъект РФ (region_code)',
          legalBasis: 'ФЗ № 17-ФЗ',
        });
      }
    }

    // Step D2: Validate tag 1212 (STRICTLY NO DEFAULT 1!)
    const tag1212 = productAttr?.ffdPaymentSubject1212 ?? null;
    const classStatus = productAttr?.classificationStatus ?? 'missing';
    if (!productAttr || classStatus !== 'confirmed' || tag1212 === null) {
      errors.push({
        code: 'TAX_1212_UNCLASSIFIED',
        severity: 'error',
        lineId: line.lineId,
        message: `Для позиции "${line.name}" не подтверждён признак предмета расчёта (тег 1212; статус: ${classStatus}) — подстановка DEFAULT 1 запрещена (BR-104/BR-109)`,
        legalBasis: 'BR-104, BR-109',
      });
    } else {
      // Check against ffd_reference_registry
      const ffd1212 = findActiveFfdEntry(
        ctx.ffdRegistry,
        'payment_subject_1212',
        String(tag1212),
        operationDate,
        ffdVersion,
      );
      if (!ffd1212) {
        errors.push({
          code: 'TAX_FFD_1212_NOT_IN_REGISTRY',
          severity: 'error',
          lineId: line.lineId,
          message: `Код 1212=${tag1212} для "${line.name}" не найден или не действует в ffd_reference_registry для ФФД ${ffdVersion ?? 'любой'} на ${operationDate}`,
        });
      } else {
        ffdUsedIds.add(ffd1212.id);
        legalOrderRefs.add(ffd1212.legalOrderRef);
      }

      // Marking goods in FFD 1.2 require 30..33
      if (productAttr.markingCategory && (ffdVersion === '1.2' || line.markingCode || line.hasMarkingCode)) {
        if (tag1212 < 30 || tag1212 > 33) {
          errors.push({
            code: 'TAX_1212_MARKING_REQUIRES_30_33',
            severity: 'error',
            lineId: line.lineId,
            message: `Маркированный товар "${line.name}" (категория ${productAttr.markingCategory}) в ФФД 1.2 обязан иметь тег 1212 в диапазоне 30–33 (указано ${tag1212})`,
            legalBasis: 'Приказ ФНС ЕД-7-20/662@ Табл. 101; BR-109',
          });
        }
      }

      // Excisable goods require 2, 30, or 31
      if (productAttr.isExcisable === true && tag1212 !== 2 && tag1212 !== 30 && tag1212 !== 31) {
        errors.push({
          code: 'TAX_1212_EXCISABLE_MISMATCH',
          severity: 'error',
          lineId: line.lineId,
          message: `Подакцизный товар "${line.name}" обязан иметь тег 1212 = 2, 30 или 31 (указано ${tag1212})`,
          legalBasis: 'Приказ ФНС ЕД-7-20/662@ Табл. 101; BR-109',
        });
      }
    }

    // Step G: Determine VAT (tag 1199) and validate against ffd_reference_registry & independent USN VAT threshold (Art. 145 / 228-FZ)
    let resolvedVatTag1199: number | null = null;
    let resolvedVatRatePct: string | null = null;

    if (lineRegime?.code === 'npd') {
      resolvedVatTag1199 = null;
      resolvedVatRatePct = null;
    } else if (lineRegime?.code === 'psn' || (lineRegime && isAusnRegimeCode(lineRegime.code))) {
      // PSN and AUSN are not VAT payers for their covered retail operations (tag 1199 = 6)
      resolvedVatTag1199 = 6;
      resolvedVatRatePct = '0.000';
    } else {
      // OSNO, USN, ESHN require an active VAT profile (or explicit product override)
      if (!activeVatProfile && productAttr?.ffdVatTag1199Override == null) {
        errors.push({
          code: 'TAX_VAT_PROFILE_MISSING',
          severity: 'error',
          lineId: line.lineId,
          message: `На дату ${operationDate} отсутствует действующий профиль НДС для режима "${lineRegime?.name ?? 'неизвестно'}"`,
          legalBasis: 'BR-103, BR-104',
        });
      } else {
        const baseTag = productAttr?.ffdVatTag1199Override ?? activeVatProfile!.defaultFfdTag1199;
        const baseRate = productAttr?.taxVatRateOverridePct ?? activeVatProfile?.defaultVatRatePct ?? null;
        const isPrepaymentOp =
          resolvedTag1214 === 1 || resolvedTag1214 === 2 || resolvedTag1214 === 3;
        resolvedVatTag1199 = isPrepaymentOp ? mapVat1199ForPrepayment(baseTag) : baseTag;
        resolvedVatRatePct = baseRate;

        // Independent USN VAT exemption check (Art. 145 NK RF / 228-FZ — NEVER merged with PSN!)
        if (
          lineRegime &&
          isUsnRegimeCode(lineRegime.code) &&
          activeVatProfile?.vatMode === 'exempt' &&
          request.incomeMetrics
        ) {
          if (typeof request.incomeMetrics.priorYearCombinedUsnPsnIncomeRub === 'number') {
            const vatPrior = evaluateUsnVatExemptionThreshold({
              taxYear,
              basisPeriod: 'prior_year',
              combinedUsnPsnIncomeRub: request.incomeMetrics.priorYearCombinedUsnPsnIncomeRub,
              limitsOverrideJson: lineVersion?.limitsJson ?? null,
            });
            if (vatPrior.exceeded) {
              errors.push({
                code: 'TAX_USN_VAT_EXEMPTION_LOST_PRIOR_YEAR',
                severity: 'error',
                lineId: line.lineId,
                message: vatPrior.message,
                legalBasis: vatPrior.legalBasis,
              });
            }
          }
          if (typeof request.incomeMetrics.currentYearCombinedUsnPsnIncomeRub === 'number') {
            const vatCurr = evaluateUsnVatExemptionThreshold({
              taxYear,
              basisPeriod: 'current_year',
              combinedUsnPsnIncomeRub: request.incomeMetrics.currentYearCombinedUsnPsnIncomeRub,
              limitsOverrideJson: lineVersion?.limitsJson ?? null,
            });
            if (vatCurr.exceeded) {
              errors.push({
                code: 'TAX_USN_VAT_EXEMPTION_LOST_CURRENT_YEAR',
                severity: 'error',
                lineId: line.lineId,
                message: vatCurr.message,
                legalBasis: vatCurr.legalBasis,
              });
            }
          }
        }
      }
    }

    // Validate tag 1199 against ffd_reference_registry & 2026-01-01..04 transition window
    if (resolvedVatTag1199 !== null) {
      const isVat22Code = resolvedVatTag1199 === 11 || resolvedVatTag1199 === 12;
      if (isVat22Code && isInVat22TransitionWindow(operationDate)) {
        warnings.push({
          code: 'TAX_VAT_22_TRANSITION_WINDOW_2026',
          severity: 'warning',
          lineId: line.lineId,
          message: `Дата ${operationDate} попадает в переходное окно 01.01.2026–04.01.2026 (425-ФЗ вступил 01.01.2026, приказ ФНС ЕД-7-20/1050@ по тегу 1199=11/12 — 05.01.2026): требуется подтверждение бухгалтера (NEEDS_REVIEW)`,
          legalBasis: 'ФЗ № 425-ФЗ; Приказ ФНС ЕД-7-20/1050@ от 08.12.2025',
        });
      } else {
        const ffd1199 = findActiveFfdEntry(
          ctx.ffdRegistry,
          'vat_1199',
          String(resolvedVatTag1199),
          operationDate,
          ffdVersion,
        );
        if (!ffd1199) {
          errors.push({
            code: 'TAX_FFD_1199_NOT_ACTIVE_ON_DATE',
            severity: 'error',
            lineId: line.lineId,
            message: `Код ставки НДС 1199=${resolvedVatTag1199} не действует в ffd_reference_registry на дату ${operationDate}`,
            legalBasis: 'Приказ ФНС ЕД-7-20/662@ / 1038@ / 1050@',
          });
        } else {
          ffdUsedIds.add(ffd1199.id);
          legalOrderRefs.add(ffd1199.legalOrderRef);
        }
      }
    }

    // Measure unit 2108 (mandatory in FFD 1.2)
    const measureUnit2108 = productAttr?.measureUnitFfd2108 ?? null;
    if (measureUnit2108 !== null) {
      const ffd2108 = findActiveFfdEntry(
        ctx.ffdRegistry,
        'measure_unit_2108',
        String(measureUnit2108),
        operationDate,
        ffdVersion,
      );
      if (ffd2108) {
        ffdUsedIds.add(ffd2108.id);
        legalOrderRefs.add(ffd2108.legalOrderRef);
      } else if (ffdVersion === '1.2') {
        errors.push({
          code: 'TAX_FFD_2108_NOT_IN_REGISTRY',
          severity: 'error',
          lineId: line.lineId,
          message: `Код меры количества 2108=${measureUnit2108} не найден в ffd_reference_registry для ФФД 1.2`,
        });
      }
    }

    const lineVatKopeks =
      resolvedVatTag1199 !== null ? calculateIncludedVatKopeks(lineKopeks, resolvedVatTag1199) : 0n;
    totalVatKopeks += lineVatKopeks;

    resolvedLines.push({
      lineId: line.lineId,
      productId: line.productId ?? null,
      categoryId: line.categoryId ?? null,
      appliedRegimeCode: lineRegime?.code ?? null,
      snoBitmask1055: lineRegime?.ffdSnoBitmask ?? null,
      snoBitIndex1055: lineRegime?.ffdSnoBitIndex ?? null,
      vatTag1199: resolvedVatTag1199,
      vatRatePct: resolvedVatRatePct,
      vatAmount: formatKopeksToMoney(lineVatKopeks),
      paymentSubject1212: tag1212,
      classificationStatus: classStatus,
      paymentMethod1214: resolvedTag1214,
      measureUnit2108,
      isExcisable: productAttr?.isExcisable ?? null,
      markingCategory: productAttr?.markingCategory ?? null,
      psnRestrictedCategory: (productAttr?.psnRestrictedCategory ?? null) as PsnRestrictedCategory | null,
      appliedProductTaxAttributeId: productAttr?.id ?? null,
      appliedAssignmentId: selectedAssignment?.id ?? null,
      appliedPatentId: linePatent?.id ?? null,
      lineTotal: formatKopeksToMoney(lineKopeks),
    });
  }

  /* --------------------------------------------------------------------------
   * Mixed SNO Basket Check (No silent split into multiple receipts!)
   * -------------------------------------------------------------------------- */
  if (distinctLineRegimeCodes.size > 1 || distinctLineSnoMasks.size > 1) {
    errors.push({
      code: 'TAX_MIXED_SNO_BASKET',
      severity: 'error',
      message: `Корзина содержит позиции с несовместимыми СНО (${Array.from(distinctLineRegimeCodes).join(', ')}): формирование одного чека с несколькими СНО и автоматическое деление чека запрещены (BR-104/BR-109)`,
      legalBasis: 'BR-104, BR-107, BR-109',
    });
  }

  /* --------------------------------------------------------------------------
   * FFD Registry verification for Tag 1055 & KKT 1062 compatibility (non-NPD)
   * -------------------------------------------------------------------------- */
  const isNpdRoute =
    distinctLineRegimeCodes.size === 1 && distinctLineRegimeCodes.has('npd');

  const resolvedSnoMask1055 =
    !isNpdRoute && distinctLineSnoMasks.size === 1
      ? Array.from(distinctLineSnoMasks)[0]!
      : null;
  const resolvedSnoBitIndex1055 =
    !isNpdRoute && primaryRegime ? primaryRegime.ffdSnoBitIndex : null;

  if (!isNpdRoute && resolvedSnoMask1055 !== null) {
    if (!isValidSingleSnoBitmask1055(resolvedSnoMask1055)) {
      errors.push({
        code: 'TAX_INVALID_SNO_1055_BITMASK',
        severity: 'error',
        message: `Некорректное значение тега 1055=${resolvedSnoMask1055}: допускается строго 1 бит, бит 3 (ЕНВД=8) запрещён`,
        legalBasis: 'Приказ ФНС ЕД-7-20/662@ Табл. 6; BR-107',
      });
    } else {
      const ffd1055 = findActiveFfdEntry(
        ctx.ffdRegistry,
        'sno_1055_1062',
        String(resolvedSnoMask1055),
        operationDate,
        ffdVersion,
      );
      if (!ffd1055) {
        errors.push({
          code: 'TAX_FFD_1055_NOT_ACTIVE_ON_DATE',
          severity: 'error',
          message: `Код СНО 1055=${resolvedSnoMask1055} не действует в ffd_reference_registry на дату ${operationDate}`,
          legalBasis: 'Приказ ФНС ЕД-7-20/662@ / ЕД-1-20/658@',
        });
      } else {
        ffdUsedIds.add(ffd1055.id);
        legalOrderRefs.add(ffd1055.legalOrderRef);
      }

      if (request.kktContext) {
        if (!isSnoIncludedInKktMask1062(resolvedSnoMask1055, request.kktContext.registeredSnoMask1062)) {
          errors.push({
            code: 'TAX_SNO_1055_NOT_IN_KKT_1062',
            severity: 'error',
            message: `СНО чека (тег 1055=${resolvedSnoMask1055}) отсутствует в зарегистрированной маске ККТ (тег 1062=${request.kktContext.registeredSnoMask1062})`,
            legalBasis: 'BR-107, BR-109',
          });
        }
      }
    }
  }

  /* --------------------------------------------------------------------------
   * Build NPD Routing Outcome (if NPD) OR 16-item Future Tax Snapshot Contract
   * -------------------------------------------------------------------------- */
  const npdRouting: NpdRoutingOutcome | null = isNpdRoute
    ? {
        isNpdRoute: true,
        eligibleForFiscalAdapter: false,
        resaleBlocked: npdResaleBlocked,
        appliedRatePct: request.counterpartyType === 'individual' ? 4 : 6,
        reason: npdResaleBlocked
          ? 'Операция НПД заблокирована: перепродажа чужих товаров запрещена (п. 2 ч. 2 ст. 4 ФЗ № 422-ФЗ)'
          : `Отдельный не-ККТ маршрут НПД (ставка ${request.counterpartyType === 'individual' ? '4%' : '6%'}): FiscalAdapter и ККТ не используются (BR-110)`,
        legalBasis: 'ФЗ от 27.11.2018 № 422-ФЗ (ст. 2, ст. 4, ст. 10, ст. 14); BR-110',
      }
    : null;

  for (const err of errors) {
    unresolvableReasons.push(err.message);
  }

  const allLinesCompleteForSnapshot =
    resolvedLines.length > 0 &&
    resolvedLines.every(
      (l) =>
        l.paymentSubject1212 !== null &&
        l.paymentMethod1214 !== null &&
        (isNpdRoute || l.vatTag1199 !== null),
    );

  const futureTaxSnapshot: FutureTaxSnapshotContract | null =
    !isNpdRoute &&
    primaryRegime &&
    primaryVersion &&
    resolvedSnoMask1055 !== null &&
    allLinesCompleteForSnapshot
      ? {
          appliedTaxRegimeCode: primaryRegime.code,
          taxRegimeVersionId: primaryVersion.id,
          taxVatProfileId: activeVatProfile?.id ?? null,
          taxPatentId: primaryPatent?.id ?? null,
          taxActivityTypeId: primaryActivityId,
          snoBitIndex1055: resolvedSnoBitIndex1055,
          snoBitmask1055: resolvedSnoMask1055,
          kktRegisteredSnoMask1062: request.kktContext?.registeredSnoMask1062 ?? null,
          ffdVersionAndOrderRefs: {
            ffdVersion: request.kktContext?.ffdVersion ?? null,
            registryEntryIds: Array.from(ffdUsedIds),
            legalOrderRefs: Array.from(legalOrderRefs),
          },
          kktRnmAndFn: {
            rnm: request.kktContext?.rnm ?? null,
            fnSerial: request.kktContext?.fnSerial ?? null,
          },
          preFiscalValidationLogId: null, // populated upon persistence in PreFiscalValidationGate
          lines: resolvedLines.map((rl) => ({
            lineId: rl.lineId,
            productId: rl.productId,
            categoryId: rl.categoryId,
            vatTag1199: rl.vatTag1199!,
            vatRatePct: rl.vatRatePct,
            vatAmount: rl.vatAmount,
            paymentSubject1212: rl.paymentSubject1212!,
            paymentMethod1214: rl.paymentMethod1214!,
            measureUnit2108: rl.measureUnit2108,
            lineTotal: rl.lineTotal,
            appliedProductTaxAttributeId: rl.appliedProductTaxAttributeId,
          })),
          operationPaymentRecognitionDates: {
            operationDate,
            paymentDate: request.paymentDate ?? operationDate,
            recognitionDate: request.paymentDate ?? operationDate,
            storeTimezone,
          },
          calculationBasisAndRoundingNotes: `${selectionBasis}; расчёт НДС и сумм выполнен в точной BigInt-арифметике в копейках с округлением half-up.`,
        }
      : null;

  return {
    calculationId,
    operationDate,
    storeTimezone,
    route: isNpdRoute
      ? 'npd_non_kkt'
      : primaryRegime && errors.length === 0
        ? 'kkt_fiscal'
        : 'unresolved',
    npdRouting,
    resolvedRegimeCode: primaryRegime?.code ?? null,
    resolvedRegimeName: primaryRegime?.name ?? null,
    selectionBasis:
      selectionBasis || 'Налоговый режим не определён (недостаточно данных или конфликт правил)',
    snoBitIndex1055: resolvedSnoBitIndex1055,
    snoBitmask1055: resolvedSnoMask1055,
    kktRegisteredSnoMask1062: request.kktContext?.registeredSnoMask1062 ?? null,
    vatProfileId: activeVatProfile?.id ?? null,
    vatMode: activeVatProfile?.vatMode ?? null,
    patentId: primaryPatent?.id ?? null,
    patentNumber: primaryPatent?.patentNumber ?? null,
    activityTypeId: primaryActivityId,
    ruleVersionIds: {
      taxpayerProfileId: ctx.profile.id,
      taxRegimeId: primaryRegime?.id ?? null,
      taxRegimeVersionId: primaryVersion?.id ?? null,
      taxVatProfileId: activeVatProfile?.id ?? null,
      taxPatentId: primaryPatent?.id ?? null,
      assignmentIds: Array.from(usedAssignmentIds),
      productTaxAttributeIds: Array.from(usedAttrIds),
      ffdReferenceEntryIds: Array.from(ffdUsedIds),
    },
    lines: resolvedLines,
    totalAmount: formatKopeksToMoney(totalKopeks),
    totalVatAmount: formatKopeksToMoney(totalVatKopeks),
    warnings,
    errors,
    unresolvableReasons,
    inputHash,
    futureTaxSnapshot,
  };
}

function buildUnresolvedResult(params: {
  calculationId: string;
  operationDate: string;
  storeTimezone: string;
  inputHash: string;
  request: TaxResolutionRequestInput;
  errors: TaxResolutionIssue[];
  warnings: TaxResolutionIssue[];
  unresolvableReasons: string[];
  profileId: string | null;
}): TaxResolutionResultDto {
  let totalKopeks = 0n;
  for (const line of params.request.lines) {
    try {
      totalKopeks += parseMoneyToKopeks(line.lineTotal);
    } catch {
      // handled in gate check 13
    }
  }
  return {
    calculationId: params.calculationId,
    operationDate: params.operationDate,
    storeTimezone: params.storeTimezone,
    route: 'unresolved',
    npdRouting: null,
    resolvedRegimeCode: null,
    resolvedRegimeName: null,
    selectionBasis: 'Не определено (fail-closed)',
    snoBitIndex1055: null,
    snoBitmask1055: null,
    kktRegisteredSnoMask1062: params.request.kktContext?.registeredSnoMask1062 ?? null,
    vatProfileId: null,
    vatMode: null,
    patentId: null,
    patentNumber: null,
    activityTypeId: params.request.activityTypeId ?? null,
    ruleVersionIds: {
      taxpayerProfileId: params.profileId,
      taxRegimeId: null,
      taxRegimeVersionId: null,
      taxVatProfileId: null,
      taxPatentId: null,
      assignmentIds: [],
      productTaxAttributeIds: [],
      ffdReferenceEntryIds: [],
    },
    lines: params.request.lines.map((l) => ({
      lineId: l.lineId,
      productId: l.productId ?? null,
      categoryId: l.categoryId ?? null,
      appliedRegimeCode: null,
      snoBitmask1055: null,
      snoBitIndex1055: null,
      vatTag1199: null,
      vatRatePct: null,
      vatAmount: '0.00',
      paymentSubject1212: null,
      classificationStatus: 'missing',
      paymentMethod1214: null,
      measureUnit2108: null,
      isExcisable: null,
      markingCategory: null,
      psnRestrictedCategory: null,
      appliedProductTaxAttributeId: null,
      appliedAssignmentId: null,
      appliedPatentId: null,
      lineTotal: l.lineTotal,
    })),
    totalAmount: formatKopeksToMoney(totalKopeks),
    totalVatAmount: '0.00',
    warnings: params.warnings,
    errors: params.errors,
    unresolvableReasons: params.unresolvableReasons,
    inputHash: params.inputHash,
    futureTaxSnapshot: null,
  };
}

/**
 * Loads live PostgreSQL configuration context for TaxRuleResolver and Pre-Fiscal Gate.
 */
export async function loadTaxResolverContextFromDb(
  request: TaxResolutionRequestInput,
  executor: DbExecutor = db,
): Promise<TaxResolverContextData> {
  const productIds = Array.from(
    new Set(request.lines.map((l) => l.productId).filter((x): x is string => Boolean(x))),
  );
  const categoryIds = Array.from(
    new Set(request.lines.map((l) => l.categoryId).filter((x): x is string => Boolean(x))),
  );

  const [profileRow, regimeRows, versionRows, ffdRows, attrRows] = await Promise.all([
    getActiveTaxpayerProfileRepo(executor),
    listTaxRegimesRepo(executor),
    listTaxRegimeVersionsRepo({}, executor),
    listFfdReferenceRegistryRepo({}, executor),
    listProductTaxAttributesForLookupRepo(productIds, categoryIds, executor),
  ]);

  const [vatRows, activityRows, patentRows, assignmentRows] = profileRow
    ? await Promise.all([
        listTaxVatProfilesRepo(profileRow.id, executor),
        listTaxActivityTypesRepo(profileRow.id, executor),
        listTaxPatentsRepo(profileRow.id, executor),
        listTaxRegimeAssignmentsRepo(profileRow.id, executor),
      ])
    : [[], [], [], []];

  return {
    profile: profileRow
      ? {
          id: profileRow.id,
          legalForm: 'ip',
          displayName: profileRow.displayName,
          innMaskedOrEncrypted: profileRow.innMaskedOrEncrypted ?? null,
          regionCode: profileRow.regionCode ?? null,
          municipalityCode: profileRow.municipalityCode ?? null,
          taxAccountingStartDate: profileRow.taxAccountingStartDate ?? null,
          employeesCountDeclared: profileRow.employeesCountDeclared ?? null,
          fixedAssetsValue: profileRow.fixedAssetsValue ?? null,
          isActive: profileRow.isActive,
          version: profileRow.version,
          createdAt: profileRow.createdAt.toISOString(),
          updatedAt: profileRow.updatedAt.toISOString(),
        }
      : null,
    regimes: regimeRows.map((r) => ({
      id: r.id,
      code: r.code as TaxRegimeCode,
      name: r.name,
      ffdSnoBitIndex: r.ffdSnoBitIndex ?? null,
      ffdSnoBitmask: r.ffdSnoBitmask ?? null,
      ffdSnoEffectiveFrom: r.ffdSnoEffectiveFrom ?? null,
      usesKkt: r.usesKkt,
      experimentEndsAt: r.experimentEndsAt ?? null,
      isMonoRegime: r.isMonoRegime,
      forbidsResale: r.forbidsResale,
      compatibleWithCodes: (r.compatibleWithCodes ?? []) as TaxRegimeCode[],
      legalBasis: r.legalBasis,
      isActive: r.isActive,
    })),
    regimeVersions: versionRows.map((v) => ({
      id: v.version.id,
      taxRegimeId: v.version.taxRegimeId,
      taxRegimeCode: v.regimeCode as TaxRegimeCode,
      taxRegimeName: v.regimeName,
      regionCode: v.version.regionCode ?? null,
      effectiveFrom: v.version.effectiveFrom,
      effectiveTo: v.version.effectiveTo ?? null,
      baseRatePct: v.version.baseRatePct ?? null,
      minTaxRatePct: v.version.minTaxRatePct ?? null,
      progressiveBracketsJson: v.version.progressiveBracketsJson ?? null,
      limitsJson: (v.version.limitsJson ?? {}) as Record<string, unknown>,
      legalBasis: v.version.legalBasis,
      sourceRef: v.version.sourceRef,
      versionNumber: v.version.versionNumber,
      verificationStatus: v.version.verificationStatus as TaxRegimeVersionDto['verificationStatus'],
      supersedesVersionId: v.version.supersedesVersionId ?? null,
      createdAt: v.version.createdAt.toISOString(),
    })),
    vatProfiles: vatRows.map((v) => ({
      id: v.id,
      taxpayerProfileId: v.taxpayerProfileId,
      vatMode: v.vatMode as TaxVatProfileDto['vatMode'],
      defaultVatRatePct: v.defaultVatRatePct ?? null,
      defaultFfdTag1199: v.defaultFfdTag1199,
      allowsInputVatDeduction: v.allowsInputVatDeduction,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo ?? null,
      legalBasis: v.legalBasis ?? null,
      sourceRef: v.sourceRef ?? null,
      verificationStatus: v.verificationStatus as TaxVatProfileDto['verificationStatus'],
      reason: v.reason ?? null,
      createdAt: v.createdAt.toISOString(),
    })),
    activityTypes: activityRows.map((a) => ({
      id: a.id,
      taxpayerProfileId: a.taxpayerProfileId,
      code: a.code,
      name: a.name,
      okvedCode: a.okvedCode ?? null,
      regionCode: a.regionCode ?? null,
      municipalityCode: a.municipalityCode ?? null,
      isResaleTrade: a.isResaleTrade,
      isPsnEligible: a.isPsnEligible,
      isActive: a.isActive,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
    })),
    patents: patentRows.map((p) => ({
      id: p.patent.id,
      taxpayerProfileId: p.patent.taxpayerProfileId,
      activityTypeId: p.patent.activityTypeId,
      activityTypeName: p.activityTypeName ?? null,
      warehouseId: p.patent.warehouseId ?? null,
      warehouseName: p.warehouseName ?? null,
      patentNumber: p.patent.patentNumber,
      regionCode: p.patent.regionCode,
      municipalityCode: p.patent.municipalityCode ?? null,
      objectAddress: p.patent.objectAddress ?? null,
      objectKind: p.patent.objectKind ?? null,
      validFrom: p.patent.validFrom,
      validTo: p.patent.validTo,
      potentialIncome: p.patent.potentialIncome,
      patentCost: p.patent.patentCost,
      status: p.patent.status as TaxPatentDto['status'],
      lostRightAt: p.patent.lostRightAt ?? null,
      note: p.patent.note ?? null,
      createdAt: p.patent.createdAt.toISOString(),
      updatedAt: p.patent.updatedAt.toISOString(),
    })),
    assignments: assignmentRows.map((a) => ({
      id: a.assignment.id,
      taxpayerProfileId: a.assignment.taxpayerProfileId,
      taxRegimeId: a.assignment.taxRegimeId,
      taxRegimeCode: a.regime.code as TaxRegimeCode,
      taxRegimeName: a.regime.name,
      taxRegimeVersionId: a.assignment.taxRegimeVersionId,
      activityTypeId: a.assignment.activityTypeId ?? null,
      activityTypeName: a.activityTypeName ?? null,
      warehouseId: a.assignment.warehouseId ?? null,
      warehouseName: a.warehouseName ?? null,
      cashRegisterId: a.assignment.cashRegisterId ?? null,
      patentId: a.assignment.patentId ?? null,
      patentNumber: a.patentNumber ?? null,
      isPrimary: a.assignment.isPrimary,
      priority: a.assignment.priority,
      effectiveFrom: a.assignment.effectiveFrom,
      effectiveTo: a.assignment.effectiveTo ?? null,
      createdAt: a.assignment.createdAt.toISOString(),
    })),
    productTaxAttributes: attrRows.map((a) => ({
      id: a.id,
      productId: a.productId ?? null,
      productName: null,
      productSku: null,
      categoryId: a.categoryId ?? null,
      categoryName: null,
      taxVatRateOverridePct: a.taxVatRateOverridePct ?? null,
      ffdVatTag1199Override: a.ffdVatTag1199Override ?? null,
      ffdPaymentSubject1212: a.ffdPaymentSubject1212 ?? null,
      classificationStatus: a.classificationStatus as ProductTaxAttributeDto['classificationStatus'],
      isExcisable: a.isExcisable ?? null,
      markingCategory: a.markingCategory ?? null,
      psnRestrictedCategory: (a.psnRestrictedCategory ?? null) as PsnRestrictedCategory | null,
      measureUnitFfd2108: a.measureUnitFfd2108 ?? null,
      activityTypeId: a.activityTypeId ?? null,
      activityTypeName: null,
      effectiveFrom: a.effectiveFrom,
      effectiveTo: a.effectiveTo ?? null,
      reason: a.reason ?? null,
      createdAt: a.createdAt.toISOString(),
    })),
    ffdRegistry: ffdRows.map((f) => ({
      id: f.id,
      registryKind: f.registryKind as FfdReferenceEntryDto['registryKind'],
      tagNumber: f.tagNumber,
      attributeName: f.attributeName,
      applicationLevel: f.applicationLevel as FfdReferenceEntryDto['applicationLevel'],
      dataType: f.dataType,
      obligationCode: f.obligationCode,
      obligationConditions: f.obligationConditions ?? null,
      code: f.code,
      bitIndex: f.bitIndex ?? null,
      bitmaskValue: f.bitmaskValue ?? null,
      ffdVersions: (f.ffdVersions ?? []) as FfdReferenceEntryDto['ffdVersions'],
      label: f.label,
      legalOrderRef: f.legalOrderRef,
      minjustRef: f.minjustRef ?? null,
      effectiveFrom: f.effectiveFrom,
      effectiveTo: f.effectiveTo ?? null,
      isRepealed: f.isRepealed,
      verificationStatus: f.verificationStatus as FfdReferenceEntryDto['verificationStatus'],
      versionNumber: f.versionNumber,
      createdAt: f.createdAt.toISOString(),
    })),
  };
}
