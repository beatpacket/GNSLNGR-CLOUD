import { randomUUID } from 'node:crypto';
import type {
  ConfirmNeedsReviewInput,
  FutureTaxSnapshotContract,
  PreFiscalCheckItem,
  PreFiscalDecision,
  PreFiscalValidationLogDto,
  PreFiscalValidationResultDto,
  TaxDocumentType,
  TaxResolutionRequestInput,
  TaxResolutionResultDto,
} from '../../../../shared/taxes-stage4b0.ts';
import { withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  getPreFiscalValidationLogByIdempotencyKeyRepo,
  getPreFiscalValidationLogByIdRepo,
  insertPreFiscalValidationLogRepo,
  listPreFiscalValidationLogsRepo,
} from './tax-config.repository.ts';
import type { TaxActorContext } from './tax-config.service.ts';
import {
  AUSN_EXPERIMENT_ENDS_AT,
  AUSN_FFD_SNO_EFFECTIVE_FROM,
  computeLineTotalKopeks,
  DEFAULT_STORE_TIMEZONE,
  formatKopeksToMoney,
  isAusnRegimeCode,
  isDateWithinRange,
  isSnoIncludedInKktMask1062,
  isValidSingleSnoBitmask1055,
  parseMoneyToKopeks,
  parseQtyToMilliUnits,
  resolveIsoDateInTimezone,
} from './tax-normative.ts';
import {
  loadTaxResolverContextFromDb,
  resolveTaxRulesPure,
  type TaxResolverContextData,
} from './tax-rule-resolver.ts';

/* ============================================================================
 * Stage 4B.0 — Mandatory Server-Side Pre-Fiscal Validation Gate (15 Checks)
 * Implements BR-109, BR-110, BR-111 and docs/04-architecture.md §12А.3.
 *
 * Strictly enforces:
 *   - ALL 15 numbered checks executed individually without collapsing;
 *   - Missing KKT context NEVER returns PASS;
 *   - BLOCKED cannot be overridden or bypassed;
 *   - NEEDS_REVIEW requires explicit tax.configure confirmation with reason +
 *     append-only linked record + writeAuditLogStrict;
 *   - Ready for direct server-side invocation by future Stage 4B POS-1.
 * ============================================================================ */

function hasError(resolution: TaxResolutionResultDto, codes: readonly string[]): boolean {
  return resolution.errors.some((e) => codes.includes(e.code));
}

function findErrorMsg(resolution: TaxResolutionResultDto, codes: readonly string[]): string {
  return resolution.errors
    .filter((e) => codes.includes(e.code))
    .map((e) => e.message)
    .join('; ');
}

function hasWarning(resolution: TaxResolutionResultDto, codes: readonly string[]): boolean {
  return resolution.warnings.some((w) => codes.includes(w.code));
}

function findWarningMsg(resolution: TaxResolutionResultDto, codes: readonly string[]): string {
  return resolution.warnings
    .filter((w) => codes.includes(w.code))
    .map((w) => w.message)
    .join('; ');
}

/**
 * Pure deterministic 15-check Pre-Fiscal Validation Gate (docs/04-architecture.md §12А.3 / BR-109).
 */
export function evaluatePreFiscalGatePure(
  request: TaxResolutionRequestInput,
  ctx: TaxResolverContextData,
  existingResolution?: TaxResolutionResultDto,
): PreFiscalValidationResultDto {
  const resolution = existingResolution ?? resolveTaxRulesPure(request, ctx);
  const storeTimezone = request.storeTimezone || DEFAULT_STORE_TIMEZONE;
  const opDate = resolveIsoDateInTimezone(request.operationTimestamp, storeTimezone);
  const isNpd = resolution.resolvedRegimeCode === 'npd';
  const kkt = request.kktContext ?? null;

  const checks: PreFiscalCheckItem[] = [];

  // --------------------------------------------------------------------------
  // Check 1: Active IP taxpayer profile & valid date in store timezone
  // --------------------------------------------------------------------------
  if (!ctx.profile || !ctx.profile.isActive || !opDate) {
    checks.push({
      checkNumber: 1,
      code: 'CHECK_01_PROFILE_AND_DATE',
      title: 'Активный налоговый профиль ИП и дата расчёта',
      status: 'BLOCKED',
      message: !ctx.profile
        ? 'Налоговый профиль ИП не заполнен — фискализация невозможна'
        : !ctx.profile.isActive
          ? 'Налоговый профиль ИП не активен'
          : `Некорректная дата расчёта или часовой пояс (${storeTimezone})`,
      legalBasis: 'BR-109 §1',
    });
  } else {
    checks.push({
      checkNumber: 1,
      code: 'CHECK_01_PROFILE_AND_DATE',
      title: 'Активный налоговый профиль ИП и дата расчёта',
      status: 'PASS',
      message: `Профиль ИП "${ctx.profile.displayName}" активен (v${ctx.profile.version}), дата ${opDate} (${storeTimezone})`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 2: Active regime is NOT NPD (NPD uses separate non-KKT route, BR-110)
  // --------------------------------------------------------------------------
  if (isNpd) {
    checks.push({
      checkNumber: 2,
      code: 'CHECK_02_NOT_NPD_KKT_ROUTE',
      title: 'Исключение режима НПД из ККТ-маршрута (BR-110)',
      status: 'BLOCKED',
      message: resolution.npdRouting?.resaleBlocked
        ? resolution.npdRouting.reason
        : 'Активный режим НПД (422-ФЗ) не применяет ККТ и заблокирован для FiscalAdapter; используйте отдельный маршрут НПД (BR-110)',
      legalBasis: 'ст. 2, ст. 14 ФЗ № 422-ФЗ; BR-110',
    });
  } else {
    checks.push({
      checkNumber: 2,
      code: 'CHECK_02_NOT_NPD_KKT_ROUTE',
      title: 'Исключение режима НПД из ККТ-маршрута (BR-110)',
      status: 'PASS',
      message: 'Операция не относится к не-ККТ режиму НПД',
    });
  }

  // --------------------------------------------------------------------------
  // Check 3: Lawfulness of simultaneously active tax regime combination (BR-102)
  // --------------------------------------------------------------------------
  const comboErrors = ['TAX_COMBINATION_MONO_REGIME_VIOLATION', 'TAX_COMBINATION_ILLEGAL'];
  if (hasError(resolution, comboErrors)) {
    checks.push({
      checkNumber: 3,
      code: 'CHECK_03_REGIME_COMBINATION',
      title: 'Законность совмещения активных налоговых режимов (BR-102)',
      status: 'BLOCKED',
      message: findErrorMsg(resolution, comboErrors),
      legalBasis: 'BR-102 / НК РФ',
    });
  } else {
    checks.push({
      checkNumber: 3,
      code: 'CHECK_03_REGIME_COMBINATION',
      title: 'Законность совмещения активных налоговых режимов (BR-102)',
      status: 'PASS',
      message: 'Комбинация одновременно активных налоговых режимов законна',
    });
  }

  // --------------------------------------------------------------------------
  // Check 4: Unambiguous TaxRuleResolver outcome (no conflicts/missing assignments)
  // --------------------------------------------------------------------------
  const resolverConflictCodes = [
    'TAX_NO_ACTIVE_ASSIGNMENTS',
    'TAX_NO_MATCHING_ASSIGNMENT',
    'TAX_ASSIGNMENT_CONFLICT',
    'TAX_REGIME_VERSION_OUT_OF_DATE',
    'TAX_VAT_PROFILE_CONFLICT',
  ];
  if (hasError(resolution, resolverConflictCodes) || !resolution.resolvedRegimeCode) {
    checks.push({
      checkNumber: 4,
      code: 'CHECK_04_RESOLVER_UNAMBIGUOUS',
      title: 'Однозначность определения правил TaxRuleResolver (BR-104)',
      status: 'BLOCKED',
      message:
        findErrorMsg(resolution, resolverConflictCodes) ||
        'Налоговый режим операции не определён однозначно (fail-closed)',
      legalBasis: 'BR-104',
    });
  } else if (hasWarning(resolution, ['TAX_REGIME_VERSION_UNVERIFIED'])) {
    checks.push({
      checkNumber: 4,
      code: 'CHECK_04_RESOLVER_UNAMBIGUOUS',
      title: 'Однозначность определения правил TaxRuleResolver (BR-104)',
      status: 'NEEDS_REVIEW',
      message: findWarningMsg(resolution, ['TAX_REGIME_VERSION_UNVERIFIED']),
      legalBasis: 'BR-103, BR-104',
    });
  } else {
    checks.push({
      checkNumber: 4,
      code: 'CHECK_04_RESOLVER_UNAMBIGUOUS',
      title: 'Однозначность определения правил TaxRuleResolver (BR-104)',
      status: 'PASS',
      message: `Определён режим "${resolution.resolvedRegimeName}" (${resolution.selectionBasis})`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 5: PSN Patent validity, territory, prohibited goods (346.43 p. 3),
  //          and independent PSN threshold (346.45 p. 6 / 425-FZ)
  // --------------------------------------------------------------------------
  const psnErrorCodes = [
    'TAX_PATENT_CONFLICT',
    'TAX_PATENT_INACTIVE_OR_MISMATCH',
    'TAX_PSN_ACTIVITY_INELIGIBLE',
    'TAX_PSN_PROHIBITED_GOODS',
    'TAX_PSN_THRESHOLD_EXCEEDED_PRIOR_YEAR',
    'TAX_PSN_THRESHOLD_EXCEEDED_CURRENT_YEAR',
  ];
  if (hasError(resolution, psnErrorCodes)) {
    checks.push({
      checkNumber: 5,
      code: 'CHECK_05_PSN_PATENT_AND_LIMITS',
      title: 'ПСН: патент, территория, запрещённые товары и порог 346.45 (425-ФЗ)',
      status: 'BLOCKED',
      message: findErrorMsg(resolution, psnErrorCodes),
      legalBasis: 'ст. 346.43 п. 3, подп. 1 п. 6 ст. 346.45 НК РФ (ред. 425-ФЗ)',
    });
  } else {
    checks.push({
      checkNumber: 5,
      code: 'CHECK_05_PSN_PATENT_AND_LIMITS',
      title: 'ПСН: патент, территория, запрещённые товары и порог 346.45 (425-ФЗ)',
      status: 'PASS',
      message:
        resolution.resolvedRegimeCode === 'psn'
          ? `Патент № ${resolution.patentNumber ?? resolution.patentId} действует, запрещённых товаров и превышения порога ПСН нет`
          : 'ПСН не применяется к текущей операции',
    });
  }

  // --------------------------------------------------------------------------
  // Check 6: AUSN experiment end date (31.12.2027), region, and hard block of
  //          bits 6/7 (masks 64/128) strictly before 01.03.2027
  // --------------------------------------------------------------------------
  const ausnErrorCodes = [
    'TAX_AUSN_SNO_BEFORE_EFFECTIVE_DATE',
    'TAX_AUSN_EXPERIMENT_EXPIRED',
    'TAX_AUSN_REGION_UNCONFIRMED',
  ];
  if (hasError(resolution, ausnErrorCodes)) {
    checks.push({
      checkNumber: 6,
      code: 'CHECK_06_AUSN_DATES_AND_REGION',
      title: 'АУСН: дата вступления 01.03.2027, срок эксперимента и регион',
      status: 'BLOCKED',
      message: findErrorMsg(resolution, ausnErrorCodes),
      legalBasis: `ФЗ № 17-ФЗ (до ${AUSN_EXPERIMENT_ENDS_AT}); Приказ ФНС ЕД-1-20/658@ (с ${AUSN_FFD_SNO_EFFECTIVE_FROM})`,
    });
  } else {
    checks.push({
      checkNumber: 6,
      code: 'CHECK_06_AUSN_DATES_AND_REGION',
      title: 'АУСН: дата вступления 01.03.2027, срок эксперимента и регион',
      status: 'PASS',
      message: isAusnRegimeCode(resolution.resolvedRegimeCode)
        ? `АУСН допустим на дату ${opDate} (с ${AUSN_FFD_SNO_EFFECTIVE_FROM} по ${AUSN_EXPERIMENT_ENDS_AT})`
        : 'АУСН не применяется к текущей операции',
    });
  }

  // --------------------------------------------------------------------------
  // Check 7: Tag 1055 strictly 1 bit = 1, non-zero, not repealed bit 3 (ENVD=8)
  // --------------------------------------------------------------------------
  const sno1055 = resolution.snoBitmask1055;
  const sno1055RegistryErrors = ['TAX_INVALID_SNO_1055_BITMASK', 'TAX_FFD_1055_NOT_ACTIVE_ON_DATE'];
  if (isNpd || !isValidSingleSnoBitmask1055(sno1055) || hasError(resolution, sno1055RegistryErrors)) {
    checks.push({
      checkNumber: 7,
      code: 'CHECK_07_TAG_1055_SINGLE_BIT',
      title: 'Тег 1055: ровно 1 бит СНО и запрет ЕНВД (бит 3 / маска 8)',
      status: 'BLOCKED',
      message: isNpd
        ? 'Для НПД тег 1055 не формируется (не-ККТ маршрут)'
        : findErrorMsg(resolution, sno1055RegistryErrors) ||
          `Некорректный или отсутствующий тег 1055 (${sno1055 ?? 'null'})`,
      legalBasis: 'Приказ ФНС ЕД-7-20/662@ Табл. 6; BR-107',
    });
  } else {
    checks.push({
      checkNumber: 7,
      code: 'CHECK_07_TAG_1055_SINGLE_BIT',
      title: 'Тег 1055: ровно 1 бит СНО и запрет ЕНВД (бит 3 / маска 8)',
      status: 'PASS',
      message: `Тег 1055 = ${sno1055} (бит ${resolution.snoBitIndex1055}, ровно 1 бит активен)`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 8: KKT registration context verified/active & tag 1055 subset of 1062
  //          CRITICAL: Missing KKT context MUST NEVER yield PASS!
  // --------------------------------------------------------------------------
  if (!kkt) {
    checks.push({
      checkNumber: 8,
      code: 'CHECK_08_KKT_CONTEXT_AND_1062',
      title: 'Регистрационные данные ККТ (тег 1062) и вхождение тега 1055',
      status: 'BLOCKED',
      message:
        'Отсутствует обязательный KKT context (данные регистрации ККТ и маска тега 1062): выдача PASS без подтверждённых данных ККТ запрещена (BR-109)',
      legalBasis: 'BR-107, BR-109',
    });
  } else if (kkt.status !== 'active' || !kkt.isVerified) {
    checks.push({
      checkNumber: 8,
      code: 'CHECK_08_KKT_CONTEXT_AND_1062',
      title: 'Регистрационные данные ККТ (тег 1062) и вхождение тега 1055',
      status: kkt.status === 'unverified' || !kkt.isVerified ? 'NEEDS_REVIEW' : 'BLOCKED',
      message:
        kkt.status !== 'active'
          ? `Регистрация ККТ имеет статус "${kkt.status}" (требуется active)`
          : 'Регистрационные данные ККТ не подтверждены (isVerified = false)',
      legalBasis: 'BR-107, BR-109',
    });
  } else if (
    opDate &&
    ((kkt.validFrom && opDate < kkt.validFrom) || (kkt.validTo && opDate > kkt.validTo))
  ) {
    checks.push({
      checkNumber: 8,
      code: 'CHECK_08_KKT_CONTEXT_AND_1062',
      title: 'Регистрационные данные ККТ (тег 1062) и вхождение тега 1055',
      status: 'BLOCKED',
      message: `Срок регистрации ККТ/ФН (${kkt.validFrom ?? '—'}..${kkt.validTo ?? '—'}) не покрывает дату ${opDate}`,
      legalBasis: '54-ФЗ; BR-109',
    });
  } else if (sno1055 === null || !isSnoIncludedInKktMask1062(sno1055, kkt.registeredSnoMask1062)) {
    checks.push({
      checkNumber: 8,
      code: 'CHECK_08_KKT_CONTEXT_AND_1062',
      title: 'Регистрационные данные ККТ (тег 1062) и вхождение тега 1055',
      status: 'BLOCKED',
      message: `СНО чека 1055=${sno1055 ?? 'null'} не входит в зарегистрированную маску ККТ 1062=${kkt.registeredSnoMask1062}`,
      legalBasis: 'BR-107, BR-109',
    });
  } else {
    checks.push({
      checkNumber: 8,
      code: 'CHECK_08_KKT_CONTEXT_AND_1062',
      title: 'Регистрационные данные ККТ (тег 1062) и вхождение тега 1055',
      status: 'PASS',
      message: `Тег 1055=${sno1055} входит в подтверждённую маску ККТ 1062=${kkt.registeredSnoMask1062} (ФФД ${kkt.ffdVersion})`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 9: Unified SNO 1055 across all receipt lines (no mixed SNO basket)
  // --------------------------------------------------------------------------
  if (hasError(resolution, ['TAX_MIXED_SNO_BASKET'])) {
    checks.push({
      checkNumber: 9,
      code: 'CHECK_09_SINGLE_SNO_BASKET',
      title: 'Единая СНО (1055) для всех позиций чека',
      status: 'BLOCKED',
      message: findErrorMsg(resolution, ['TAX_MIXED_SNO_BASKET']),
      legalBasis: 'BR-104, BR-109',
    });
  } else {
    checks.push({
      checkNumber: 9,
      code: 'CHECK_09_SINGLE_SNO_BASKET',
      title: 'Единая СНО (1055) для всех позиций чека',
      status: 'PASS',
      message: 'Все позиции корзины относятся к единой системе налогообложения',
    });
  }

  // --------------------------------------------------------------------------
  // Check 10: Tag 1199 valid in ffd_reference_registry on date, VAT 22%
  //           transition window (01–04.01.2026 → NEEDS_REVIEW), & USN VAT 228-FZ
  // --------------------------------------------------------------------------
  const vatErrorCodes = [
    'TAX_VAT_PROFILE_MISSING',
    'TAX_FFD_1199_NOT_ACTIVE_ON_DATE',
    'TAX_USN_VAT_EXEMPTION_LOST_PRIOR_YEAR',
    'TAX_USN_VAT_EXEMPTION_LOST_CURRENT_YEAR',
  ];
  if (hasError(resolution, vatErrorCodes)) {
    checks.push({
      checkNumber: 10,
      code: 'CHECK_10_VAT_TAG_1199',
      title: 'Ставка НДС (тег 1199), реестр ФФД и порог ст. 145 НК РФ (228-ФЗ)',
      status: 'BLOCKED',
      message: findErrorMsg(resolution, vatErrorCodes),
      legalBasis: 'ст. 145 НК РФ (228-ФЗ); ЕД-7-20/1038@, ЕД-7-20/1050@',
    });
  } else if (hasWarning(resolution, ['TAX_VAT_22_TRANSITION_WINDOW_2026'])) {
    checks.push({
      checkNumber: 10,
      code: 'CHECK_10_VAT_TAG_1199',
      title: 'Ставка НДС (тег 1199), реестр ФФД и порог ст. 145 НК РФ (228-ФЗ)',
      status: 'NEEDS_REVIEW',
      message: findWarningMsg(resolution, ['TAX_VAT_22_TRANSITION_WINDOW_2026']),
      legalBasis: 'ФЗ № 425-ФЗ; Приказ ФНС ЕД-7-20/1050@',
    });
  } else if (!isNpd && resolution.lines.some((l) => l.vatTag1199 === null)) {
    checks.push({
      checkNumber: 10,
      code: 'CHECK_10_VAT_TAG_1199',
      title: 'Ставка НДС (тег 1199), реестр ФФД и порог ст. 145 НК РФ (228-ФЗ)',
      status: 'BLOCKED',
      message: 'Не для всех строк определён код ставки НДС (тег 1199)',
      legalBasis: 'BR-109',
    });
  } else {
    checks.push({
      checkNumber: 10,
      code: 'CHECK_10_VAT_TAG_1199',
      title: 'Ставка НДС (тег 1199), реестр ФФД и порог ст. 145 НК РФ (228-ФЗ)',
      status: 'PASS',
      message: isNpd
        ? 'НДС не применяется на режиме НПД'
        : `Тег 1199 подтверждён по справочнику ФФД (коды: ${Array.from(new Set(resolution.lines.map((l) => l.vatTag1199))).join(', ')})`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 11: Tag 1212 non-NULL & confirmed (NO DEFAULT 1!), marking 30-33, excisable
  // --------------------------------------------------------------------------
  const tag1212Errors = [
    'TAX_1212_UNCLASSIFIED',
    'TAX_FFD_1212_NOT_IN_REGISTRY',
    'TAX_1212_MARKING_REQUIRES_30_33',
    'TAX_1212_EXCISABLE_MISMATCH',
  ];
  if (hasError(resolution, tag1212Errors)) {
    checks.push({
      checkNumber: 11,
      code: 'CHECK_11_TAG_1212_CONFIRMED',
      title: 'Признак предмета расчёта (тег 1212 без DEFAULT 1, маркировка/акциз)',
      status: 'BLOCKED',
      message: findErrorMsg(resolution, tag1212Errors),
      legalBasis: 'Приказ ФНС ЕД-7-20/662@ Табл. 101; BR-109',
    });
  } else if (resolution.lines.some((l) => l.paymentSubject1212 === null || l.classificationStatus !== 'confirmed')) {
    checks.push({
      checkNumber: 11,
      code: 'CHECK_11_TAG_1212_CONFIRMED',
      title: 'Признак предмета расчёта (тег 1212 без DEFAULT 1, маркировка/акциз)',
      status: 'BLOCKED',
      message: 'Обнаружены строки без подтверждённого признака предмета расчёта (тег 1212)',
      legalBasis: 'BR-109',
    });
  } else {
    checks.push({
      checkNumber: 11,
      code: 'CHECK_11_TAG_1212_CONFIRMED',
      title: 'Признак предмета расчёта (тег 1212 без DEFAULT 1, маркировка/акциз)',
      status: 'PASS',
      message: `Тег 1212 подтверждён для всех ${resolution.lines.length} строк(и)`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 12: Tag 1214 computed strictly from operation state & matches payments
  // --------------------------------------------------------------------------
  const tag1214Errors = ['TAX_1214_AMBIGUOUS_OPERATION_STATE', 'TAX_FFD_1214_NOT_IN_REGISTRY'];
  if (hasError(resolution, tag1214Errors) || resolution.lines.some((l) => l.paymentMethod1214 === null)) {
    checks.push({
      checkNumber: 12,
      code: 'CHECK_12_TAG_1214_LIFECYCLE',
      title: 'Признак способа расчёта (тег 1214 из состояния операции и оплат)',
      status: 'BLOCKED',
      message:
        findErrorMsg(resolution, tag1214Errors) ||
        'Не определён признак способа расчёта (тег 1214) из состояния оплаты/отгрузки',
      legalBasis: 'Приказ ФНС ЕД-7-20/662@ Табл. 28/100; BR-104, BR-109',
    });
  } else {
    const tag1214 = resolution.lines[0]!.paymentMethod1214!;
    let paymentStateConflict: string | null = null;
    if (request.payments) {
      const creditKop = parseMoneyToKopeks(request.payments.creditAmount);
      const prepayKop = parseMoneyToKopeks(request.payments.prepaymentOffsetAmount);
      const cashOrElecKop =
        parseMoneyToKopeks(request.payments.cashAmount) +
        parseMoneyToKopeks(request.payments.electronicAmount);

      if (tag1214 === 6 && cashOrElecKop > 0n) {
        paymentStateConflict =
          'Тег 1214=6 (передача в кредит) несовместим с денежной оплатой в момент передачи';
      } else if (tag1214 === 5 && (creditKop <= 0n || cashOrElecKop <= 0n)) {
        paymentStateConflict =
          'Тег 1214=5 (частичный расчёт и кредит) требует одновременно денежную оплату и сумму постоплаты (кредита)';
      } else if ((tag1214 === 1 || tag1214 === 2 || tag1214 === 3) && prepayKop > 0n) {
        paymentStateConflict =
          'При приёме предоплаты/аванса (1214=1/2/3) не может передаваться зачёт аванса (1215 > 0)';
      }
    }

    if (paymentStateConflict) {
      checks.push({
        checkNumber: 12,
        code: 'CHECK_12_TAG_1214_LIFECYCLE',
        title: 'Признак способа расчёта (тег 1214 из состояния операции и оплат)',
        status: 'BLOCKED',
        message: paymentStateConflict,
        legalBasis: 'Приказ ФНС ЕД-7-20/662@; BR-109',
      });
    } else {
      checks.push({
        checkNumber: 12,
        code: 'CHECK_12_TAG_1214_LIFECYCLE',
        title: 'Признак способа расчёта (тег 1214 из состояния операции и оплат)',
        status: 'PASS',
        message: `Тег 1214 = ${tag1214} вычислен из состояния операции "${request.settlementState ?? 'snapshot'}"`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // Check 13: Tag 2108 (FFD 1.2), mandatory requisites (1008, 1227/1228, etc.)
  //           & exact BigInt math consistency
  // --------------------------------------------------------------------------
  const req13Errors: string[] = [];
  if (hasError(resolution, ['TAX_FFD_2108_NOT_IN_REGISTRY'])) {
    req13Errors.push(findErrorMsg(resolution, ['TAX_FFD_2108_NOT_IN_REGISTRY']));
  }
  if (kkt?.ffdVersion === '1.2' && !isNpd) {
    const missing2108 = resolution.lines.filter((l) => l.measureUnit2108 === null);
    if (missing2108.length > 0) {
      req13Errors.push(
        `Для ФФД 1.2 обязателен тег 2108 (мера количества) по каждой строке (отсутствует у ${missing2108.length} поз.)`,
      );
    }
  }
  if (request.requiresElectronicReceipt && !request.electronicReceiptContact?.trim()) {
    req13Errors.push('Для электронного чека обязателен контакт покупателя (тег 1008 — телефон или email)');
  }
  if (
    (request.counterpartyType === 'legal_entity' || request.counterpartyType === 'ip') &&
    !isNpd &&
    (!request.counterpartyInn?.trim() || !request.counterpartyName?.trim())
  ) {
    req13Errors.push('Для расчёта B2B (ЮЛ/ИП) требуются реквизиты покупателя (теги 1227/1228 — наименование и ИНН)');
  }

  // Exact BigInt mathematical verification: qty * unitPrice === lineTotal & sum(lines) === sum(payments)
  let sumLinesKop = 0n;
  for (const line of request.lines) {
    try {
      const qtyMilli = parseQtyToMilliUnits(line.quantity);
      if (qtyMilli <= 0n) {
        req13Errors.push(`Количество по строке "${line.name}" должно быть строго больше 0`);
        continue;
      }
      const priceKop = parseMoneyToKopeks(line.unitPrice);
      const totalKop = parseMoneyToKopeks(line.lineTotal);
      const expectedKop = computeLineTotalKopeks(priceKop, qtyMilli);
      if (expectedKop !== totalKop) {
        req13Errors.push(
          `Математическое расхождение по строке "${line.name}": ${line.quantity} × ${line.unitPrice} = ${formatKopeksToMoney(expectedKop)}, передано ${line.lineTotal}`,
        );
      }
      sumLinesKop += totalKop;
    } catch (e) {
      req13Errors.push(e instanceof Error ? e.message : 'Ошибка формата сумм строки');
    }
  }

  if (sumLinesKop <= 0n) {
    req13Errors.push('Итоговая сумма чека (тег 1020) должна быть строго больше 0');
  }

  if (request.payments) {
    const sumPaymentsKop =
      parseMoneyToKopeks(request.payments.cashAmount) +
      parseMoneyToKopeks(request.payments.electronicAmount) +
      parseMoneyToKopeks(request.payments.prepaymentOffsetAmount) +
      parseMoneyToKopeks(request.payments.creditAmount) +
      parseMoneyToKopeks(request.payments.otherConsiderationAmount);
    if (sumPaymentsKop !== sumLinesKop) {
      req13Errors.push(
        `Сумма оплат (${formatKopeksToMoney(sumPaymentsKop)}) не совпадает с итогом позиций (${formatKopeksToMoney(sumLinesKop)})`,
      );
    }
  }

  if (req13Errors.length > 0) {
    checks.push({
      checkNumber: 13,
      code: 'CHECK_13_REQUISITES_AND_MATH',
      title: 'Тег 2108, обязательные реквизиты чека и точность расчётов (BigInt)',
      status: 'BLOCKED',
      message: req13Errors.join('; '),
      legalBasis: 'Приказ ФНС ЕД-7-20/662@; BR-109 §13',
    });
  } else {
    checks.push({
      checkNumber: 13,
      code: 'CHECK_13_REQUISITES_AND_MATH',
      title: 'Тег 2108, обязательные реквизиты чека и точность расчётов (BigInt)',
      status: 'PASS',
      message: `Реквизиты и математика BigInt согласованы (итого ${formatKopeksToMoney(sumLinesKop)} ₽)`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 14: Confirmed KKT hardware/firmware capabilities cover this receipt
  // --------------------------------------------------------------------------
  const capErrors: string[] = [];
  if (!kkt) {
    capErrors.push('Невозможно проверить аппаратные возможности ККТ: отсутствует KKT context');
  } else {
    const needsVat22 = resolution.lines.some((l) => l.vatTag1199 === 11 || l.vatTag1199 === 12);
    if (needsVat22 && !kkt.supportsVat22) {
      capErrors.push('Прошивка/ФН ККТ не поддерживает НДС 22% / 22/122 (тег 1199 = 11/12)');
    }
    const needsAusn = isAusnRegimeCode(resolution.resolvedRegimeCode);
    if (needsAusn && !kkt.supportsAusnBits67) {
      capErrors.push('Прошивка/ФН ККТ не поддерживает биты АУСН 6/7 (маски 64/128, ЕД-1-20/658@)');
    }
    const needsMarking3033 = resolution.lines.some(
      (l) => l.paymentSubject1212 !== null && l.paymentSubject1212 >= 30 && l.paymentSubject1212 <= 33,
    );
    if (needsMarking3033 && (!kkt.supportsMarking1212_30_33 || kkt.ffdVersion !== '1.2')) {
      capErrors.push('ККТ не поддерживает ФФД 1.2 и коды маркировки 1212=30..33');
    }
  }

  if (capErrors.length > 0) {
    checks.push({
      checkNumber: 14,
      code: 'CHECK_14_KKT_CAPABILITIES',
      title: 'Аппаратные возможности ККТ/ФН (НДС 22%, АУСН, маркировка 1.2)',
      status: 'BLOCKED',
      message: capErrors.join('; '),
      legalBasis: 'BR-107, BR-109 §14',
    });
  } else {
    checks.push({
      checkNumber: 14,
      code: 'CHECK_14_KKT_CAPABILITIES',
      title: 'Аппаратные возможности ККТ/ФН (НДС 22%, АУСН, маркировка 1.2)',
      status: 'PASS',
      message: `Подтверждённые возможности ККТ (ФФД ${kkt!.ffdVersion}) покрывают все реквизиты чека`,
    });
  }

  // --------------------------------------------------------------------------
  // Check 15: Return snapshot consistency & Idempotency / No unresolved unknown_outcome
  // --------------------------------------------------------------------------
  const check15Errors: string[] = [];
  const returnErrors = [
    'TAX_RETURN_MISSING_ORIGINAL_SNAPSHOT',
    'TAX_RETURN_LINE_NOT_IN_SNAPSHOT',
  ];
  if (hasError(resolution, returnErrors)) {
    check15Errors.push(findErrorMsg(resolution, returnErrors));
  }
  if (request.hasUnresolvedUnknownOutcome) {
    check15Errors.push(
      'По данному документу имеется незакрытая фискальная попытка в статусе unknown_outcome / requires_reconciliation — повторная отправка запрещена (BR-111)',
    );
  }

  if (check15Errors.length > 0) {
    checks.push({
      checkNumber: 15,
      code: 'CHECK_15_RETURN_SNAPSHOT_AND_IDEMPOTENCY',
      title: 'Снимок возврата, идемпотентность и отсутствие unknown_outcome (BR-111)',
      status: 'BLOCKED',
      message: check15Errors.join('; '),
      legalBasis: 'BR-103, BR-109 §15, BR-111',
    });
  } else {
    checks.push({
      checkNumber: 15,
      code: 'CHECK_15_RETURN_SNAPSHOT_AND_IDEMPOTENCY',
      title: 'Снимок возврата, идемпотентность и отсутствие unknown_outcome (BR-111)',
      status: 'PASS',
      message:
        request.documentType === 'return'
          ? 'Возврат согласован с историческим налоговым снимком исходной продажи; незакрытых unknown_outcome нет'
          : 'Незакрытых попыток unknown_outcome по документу не обнаружено',
    });
  }

  // Aggregate final decision (fail-closed)
  const blockingChecks = checks.filter((c) => c.status === 'BLOCKED');
  const reviewChecks = checks.filter((c) => c.status === 'NEEDS_REVIEW');

  let decision: PreFiscalDecision;
  if (blockingChecks.length > 0) {
    decision = 'BLOCKED';
  } else if (reviewChecks.length > 0) {
    decision = 'NEEDS_REVIEW';
  } else {
    decision = 'PASS';
  }

  return {
    logId: null,
    calculationId: resolution.calculationId,
    decision,
    canProceedToFiscalAdapter: decision === 'PASS' && !isNpd,
    route: resolution.route,
    checks,
    blockingCodes: blockingChecks.map((c) => c.code),
    warningCodes: [
      ...reviewChecks.map((c) => c.code),
      ...resolution.warnings.map((w) => w.code),
    ],
    resolution,
    idempotentReplay: false,
    createdAt: new Date().toISOString(),
  };
}

/* ============================================================================
 * DB-Backed Services (Resolver Preview, Pre-Fiscal Gate + Append-Only Log,
 * Audited NEEDS_REVIEW Confirmation)
 * ============================================================================ */

export async function previewTaxResolutionService(
  actor: TaxActorContext,
  request: TaxResolutionRequestInput,
): Promise<TaxResolutionResultDto> {
  if (!actor.permissions.includes('tax.read')) {
    throw new AppError(403, 'FORBIDDEN', 'Требуется право доступа "tax.read"');
  }
  const ctx = await loadTaxResolverContextFromDb(request);
  return resolveTaxRulesPure(request, ctx);
}

export async function runPreFiscalValidationService(
  actor: TaxActorContext,
  request: TaxResolutionRequestInput,
): Promise<PreFiscalValidationResultDto> {
  if (!actor.permissions.includes('tax.read')) {
    throw new AppError(403, 'FORBIDDEN', 'Требуется право доступа "tax.read"');
  }

  return withTransaction(async (tx) => {
    const ctx = await loadTaxResolverContextFromDb(request, tx);
    const gateResult = evaluatePreFiscalGatePure(request, ctx);

    // Idempotency check if caller supplied idempotencyKey
    if (request.idempotencyKey) {
      const existing = await getPreFiscalValidationLogByIdempotencyKeyRepo(
        request.idempotencyKey,
        tx,
      );
      if (existing) {
        if (existing.inputHash !== gateResult.resolution.inputHash) {
          throw new AppError(
            409,
            'PRE_FISCAL_IDEMPOTENCY_CONFLICT',
            `Ключ идемпотентности "${request.idempotencyKey}" уже использован с другими входными параметрами`,
          );
        }
        return {
          ...gateResult,
          logId: existing.id,
          calculationId: existing.calculationId,
          decision: existing.decision as PreFiscalDecision,
          canProceedToFiscalAdapter: existing.decision === 'PASS' && gateResult.route === 'kkt_fiscal',
          checks: existing.checksJson as PreFiscalCheckItem[],
          blockingCodes: existing.blockingCodes,
          warningCodes: existing.warningCodes,
          idempotentReplay: true,
          createdAt: existing.createdAt.toISOString(),
        };
      }
    }

    const docId = request.documentId ?? randomUUID();
    const snapshotWithLogId: FutureTaxSnapshotContract | null = gateResult.resolution.futureTaxSnapshot
      ? {
          ...gateResult.resolution.futureTaxSnapshot,
        }
      : null;

    // Strip any unneeded PII before storing technical validation log
    const inserted = await insertPreFiscalValidationLogRepo(
      {
        calculationId: gateResult.calculationId,
        idempotencyKey: request.idempotencyKey ?? null,
        documentType: request.documentType,
        documentId: docId,
        cashRegisterId: request.cashRegisterId ?? null,
        kktRegistrationId: request.kktContext?.kktRegistrationId ?? null,
        decision: gateResult.decision,
        checksJson: gateResult.checks,
        blockingCodes: gateResult.blockingCodes,
        warningCodes: gateResult.warningCodes,
        ruleVersionIdsJson: gateResult.resolution.ruleVersionIds,
        resolvedSnapshotJson: snapshotWithLogId,
        inputHash: gateResult.resolution.inputHash,
        actorUserId: actor.userId,
        initiatorType: actor.auditSource === 'worker' ? 'system' : 'user',
      },
      tx,
    );

    if (gateResult.resolution.futureTaxSnapshot) {
      gateResult.resolution.futureTaxSnapshot.preFiscalValidationLogId = inserted.id;
    }

    return {
      ...gateResult,
      logId: inserted.id,
      createdAt: inserted.createdAt.toISOString(),
    };
  });
}

/**
 * Authorized confirmation of a NEEDS_REVIEW validation log.
 * STRICTLY FORBIDS overriding BLOCKED (409) and requires tax.configure (403 otherwise).
 * Preserves append-only immutability by inserting a new linked row + writeAuditLogStrict.
 */
export async function confirmNeedsReviewValidationService(
  actor: TaxActorContext,
  logId: string,
  input: ConfirmNeedsReviewInput,
): Promise<PreFiscalValidationLogDto> {
  if (!actor.permissions.includes('tax.configure')) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Подтверждение NEEDS_REVIEW требует права доступа "tax.configure" (кассир и менеджер не могут подтверждать)',
    );
  }

  return withTransaction(async (tx) => {
    const original = await getPreFiscalValidationLogByIdRepo(logId, tx);
    if (!original) {
      throw new AppError(
        404,
        'PRE_FISCAL_LOG_NOT_FOUND',
        'Запись журнала Pre-Fiscal Validation не найдена',
      );
    }

    if (original.decision === 'BLOCKED') {
      throw new AppError(
        409,
        'PRE_FISCAL_BLOCKED_CANNOT_OVERRIDE',
        'Статус BLOCKED невозможно обойти или подтвердить: исправьте причины блокировки в настройках и выполните проверку повторно (BR-109)',
      );
    }

    if (original.decision === 'PASS') {
      throw new AppError(
        409,
        'PRE_FISCAL_ALREADY_PASSED',
        'Проверка уже имеет статус PASS и не требует подтверждения NEEDS_REVIEW',
      );
    }

    // Append-only linked confirmation record (original row stays untouched!)
    const confirmationRow = await insertPreFiscalValidationLogRepo(
      {
        calculationId: original.calculationId,
        idempotencyKey: null,
        documentType: original.documentType,
        documentId: original.documentId,
        cashRegisterId: original.cashRegisterId,
        kktRegistrationId: original.kktRegistrationId,
        decision: 'NEEDS_REVIEW', // Never falsely rewrite NEEDS_REVIEW as PASS!
        checksJson: original.checksJson,
        blockingCodes: original.blockingCodes,
        warningCodes: original.warningCodes,
        ruleVersionIdsJson: original.ruleVersionIdsJson,
        resolvedSnapshotJson: original.resolvedSnapshotJson,
        inputHash: original.inputHash,
        actorUserId: actor.userId,
        initiatorType: 'user',
        parentLogId: original.id,
        overriddenByUserId: actor.userId,
        overrideReason: input.reason,
      },
      tx,
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource,
        action: 'tax.pre_fiscal.confirm_needs_review',
        entityType: 'pre_fiscal_validation_log',
        entityId: confirmationRow.id,
        oldValues: {
          originalLogId: original.id,
          decision: original.decision,
          warningCodes: original.warningCodes,
        },
        newValues: {
          confirmationLogId: confirmationRow.id,
          parentLogId: original.id,
          overriddenByUserId: actor.userId,
          overrideReason: input.reason,
        },
        result: 'success',
        requestId: actor.requestId,
      },
      tx,
    );

    return {
      id: confirmationRow.id,
      calculationId: confirmationRow.calculationId,
      idempotencyKey: confirmationRow.idempotencyKey ?? null,
      documentType: confirmationRow.documentType as TaxDocumentType,
      documentId: confirmationRow.documentId,
      cashRegisterId: confirmationRow.cashRegisterId ?? null,
      kktRegistrationId: confirmationRow.kktRegistrationId ?? null,
      decision: confirmationRow.decision as PreFiscalDecision,
      checks: confirmationRow.checksJson as PreFiscalCheckItem[],
      blockingCodes: confirmationRow.blockingCodes,
      warningCodes: confirmationRow.warningCodes,
      ruleVersionIds: (confirmationRow.ruleVersionIdsJson ?? {}) as Record<string, unknown>,
      resolvedSnapshot: (confirmationRow.resolvedSnapshotJson ?? null) as FutureTaxSnapshotContract | null,
      inputHash: confirmationRow.inputHash,
      actorUserId: confirmationRow.actorUserId ?? null,
      actorName: null,
      initiatorType: confirmationRow.initiatorType as 'user' | 'system',
      parentLogId: confirmationRow.parentLogId ?? null,
      overriddenByUserId: confirmationRow.overriddenByUserId ?? null,
      overriddenByName: null,
      overrideReason: confirmationRow.overrideReason ?? null,
      createdAt: confirmationRow.createdAt.toISOString(),
    };
  });
}

export async function listPreFiscalValidationLogsService(
  actor: TaxActorContext,
  filters: { decision?: string; documentId?: string; limit?: number } = {},
): Promise<PreFiscalValidationLogDto[]> {
  if (!actor.permissions.includes('tax.read')) {
    throw new AppError(403, 'FORBIDDEN', 'Требуется право доступа "tax.read"');
  }
  const rows = await listPreFiscalValidationLogsRepo(filters);
  return rows.map((r) => ({
    id: r.log.id,
    calculationId: r.log.calculationId,
    idempotencyKey: r.log.idempotencyKey ?? null,
    documentType: r.log.documentType as TaxDocumentType,
    documentId: r.log.documentId,
    cashRegisterId: r.log.cashRegisterId ?? null,
    kktRegistrationId: r.log.kktRegistrationId ?? null,
    decision: r.log.decision as PreFiscalDecision,
    checks: r.log.checksJson as PreFiscalCheckItem[],
    blockingCodes: r.log.blockingCodes,
    warningCodes: r.log.warningCodes,
    ruleVersionIds: (r.log.ruleVersionIdsJson ?? {}) as Record<string, unknown>,
    resolvedSnapshot: (r.log.resolvedSnapshotJson ?? null) as FutureTaxSnapshotContract | null,
    inputHash: r.log.inputHash,
    actorUserId: r.log.actorUserId ?? null,
    actorName: r.actorName,
    initiatorType: r.log.initiatorType as 'user' | 'system',
    parentLogId: r.log.parentLogId ?? null,
    overriddenByUserId: r.log.overriddenByUserId ?? null,
    overriddenByName: r.overriddenByName,
    overrideReason: r.log.overrideReason ?? null,
    createdAt: r.log.createdAt.toISOString(),
  }));
}
