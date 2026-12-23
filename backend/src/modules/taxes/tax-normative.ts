import { createHash } from 'node:crypto';
import type {
  OperationSettlementState,
  TaxRegimeCode,
} from '../../../../shared/taxes-stage4b0.ts';

/* ============================================================================
 * Stage 4B.0 — Pure Normative RF & FFD Helpers (Zero Hardcoded Customer Choice)
 * ============================================================================ */

export const DEFAULT_STORE_TIMEZONE = 'Europe/Samara';
export const AUSN_FFD_SNO_EFFECTIVE_FROM = '2027-03-01';
export const AUSN_EXPERIMENT_ENDS_AT = '2027-12-31';
export const VAT_22_LAW_EFFECTIVE_FROM = '2026-01-01';
export const VAT_22_FFD_ORDER_EFFECTIVE_FROM = '2026-01-05';
export const REPEALED_ENVD_BIT_INDEX = 3;
export const REPEALED_ENVD_BITMASK = 8;

/**
 * Formats an ISO timestamp or YYYY-MM-DD date into YYYY-MM-DD in the given IANA timezone
 * (defaults to store timezone Europe/Samara). Handles midnight boundary crossings accurately.
 */
export function resolveIsoDateInTimezone(
  timestampOrDate: string,
  timezone = DEFAULT_STORE_TIMEZONE,
): string | null {
  const trimmed = timestampOrDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T12:00:00Z`);
    return Number.isNaN(parsed.getTime()) ? null : trimmed;
  }

  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    return null;
  }

  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (!year || !month || !day) return null;
    return `${year}-${month}-${day}`;
  } catch {
    return null;
  }
}

export function isDateWithinRange(
  targetDate: string,
  effectiveFrom: string,
  effectiveTo: string | null | undefined,
): boolean {
  if (targetDate < effectiveFrom) return false;
  if (effectiveTo && targetDate > effectiveTo) return false;
  return true;
}

/* ----------------------------------------------------------------------------
 * Exact BigInt Kopek Arithmetic (No JS floating-point money drift)
 * ---------------------------------------------------------------------------- */

export function parseMoneyToKopeks(value: string): bigint {
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new Error(`Некорректный формат денежной суммы: "${value}"`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [rubPart = '0', kopPart = ''] = unsigned.split('.');
  const paddedKop = kopPart.padEnd(2, '0');
  const total = BigInt(rubPart) * 100n + BigInt(paddedKop);
  return negative ? -total : total;
}

export function formatKopeksToMoney(kopeks: bigint): string {
  const negative = kopeks < 0n;
  const abs = negative ? -kopeks : kopeks;
  const rub = abs / 100n;
  const kop = abs % 100n;
  return `${negative ? '-' : ''}${rub.toString()}.${kop.toString().padStart(2, '0')}`;
}

export function parseQtyToMilliUnits(value: string): bigint {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(trimmed)) {
    throw new Error(`Некорректный формат количества: "${value}"`);
  }
  const [intPart = '0', fracPart = ''] = trimmed.split('.');
  return BigInt(intPart) * 1000n + BigInt(fracPart.padEnd(3, '0'));
}

/**
 * Computes line total from unitPrice (kopeks) * qty (milli-units) with half-up rounding.
 */
export function computeLineTotalKopeks(unitPriceKopeks: bigint, qtyMilliUnits: bigint): bigint {
  const numerator = unitPriceKopeks * qtyMilliUnits;
  return (numerator + 500n) / 1000n;
}

/**
 * Extracts VAT included in lineTotalKopeks according to tag 1199 code using exact BigInt math
 * (half-up rounding to kopeks).
 */
export function calculateIncludedVatKopeks(lineTotalKopeks: bigint, tag1199: number): bigint {
  let num = 0n;
  let den = 1n;
  switch (tag1199) {
    case 1:
    case 3:
      num = 20n;
      den = 120n;
      break;
    case 2:
    case 4:
      num = 10n;
      den = 110n;
      break;
    case 5:
    case 6:
      return 0n;
    case 7:
    case 9:
      num = 5n;
      den = 105n;
      break;
    case 8:
    case 10:
      num = 7n;
      den = 107n;
      break;
    case 11:
    case 12:
      num = 22n;
      den = 122n;
      break;
    default:
      throw new Error(`Неизвестный код НДС (тег 1199): ${tag1199}`);
  }
  return (lineTotalKopeks * num + den / 2n) / den;
}

/* ----------------------------------------------------------------------------
 * FFD Tag 1055 (single bit) vs Tag 1062 (KKT bitmask) — NEVER mix bit index & mask!
 * ---------------------------------------------------------------------------- */

export function bitIndexToBitmask(bitIndex: number): number {
  if (!Number.isInteger(bitIndex) || bitIndex < 0 || bitIndex > 7) {
    throw new Error(`Индекс бита СНО должен быть целым числом от 0 до 7 (получено ${bitIndex})`);
  }
  return 1 << bitIndex;
}

export function bitmaskToBitIndex(bitmask: number): number | null {
  if (!Number.isInteger(bitmask) || bitmask <= 0 || bitmask > 255) {
    return null;
  }
  // Must have strictly ONE bit set (power of 2)
  if ((bitmask & (bitmask - 1)) !== 0) {
    return null;
  }
  return Math.round(Math.log2(bitmask));
}

export function isValidSingleSnoBitmask1055(bitmask: number | null | undefined): boolean {
  if (bitmask === null || bitmask === undefined || !Number.isInteger(bitmask)) {
    return false;
  }
  if (bitmask <= 0 || bitmask > 255) return false;
  if ((bitmask & (bitmask - 1)) !== 0) return false; // strictly 1 bit
  if (bitmask === REPEALED_ENVD_BITMASK) return false; // bit 3 (8) ENVD repealed
  return true;
}

export function isSnoIncludedInKktMask1062(
  snoBitmask1055: number,
  kktRegisteredMask1062: number,
): boolean {
  if (!isValidSingleSnoBitmask1055(snoBitmask1055)) return false;
  if (!Number.isInteger(kktRegisteredMask1062) || kktRegisteredMask1062 <= 0) return false;
  return (kktRegisteredMask1062 & snoBitmask1055) === snoBitmask1055;
}

export function isAusnRegimeCode(code: TaxRegimeCode | null | undefined): boolean {
  return code === 'ausn_income' || code === 'ausn_income_expense';
}

export function isUsnRegimeCode(code: TaxRegimeCode | null | undefined): boolean {
  return code === 'usn_income' || code === 'usn_income_expense';
}

/* ----------------------------------------------------------------------------
 * BR-102: Lawful Combination Validator
 *   - Lawful pairs: osno+psn, usn_income+psn, usn_income_expense+psn, eshn+psn
 *   - Mono-regimes: ausn_income, ausn_income_expense, npd (cannot combine with anything)
 *   - Forbidden: osno+usn_*, usn_income+usn_income_expense, eshn+usn_*, osno+eshn, etc.
 * ---------------------------------------------------------------------------- */

export interface RegimeDescriptorForCombination {
  code: TaxRegimeCode;
  isMonoRegime: boolean;
  compatibleWithCodes: readonly TaxRegimeCode[];
}

export function validateRegimeCombination(
  regimes: readonly RegimeDescriptorForCombination[],
): { valid: boolean; reason: string | null; code: string | null } {
  if (regimes.length === 0) {
    return { valid: true, reason: null, code: null };
  }

  const uniqueCodes = Array.from(new Set(regimes.map((r) => r.code)));
  if (uniqueCodes.length === 1) {
    return { valid: true, reason: null, code: null };
  }

  const byCode = new Map(regimes.map((r) => [r.code, r]));

  for (const code of uniqueCodes) {
    const desc = byCode.get(code)!;
    if (desc.isMonoRegime) {
      return {
        valid: false,
        code: 'TAX_COMBINATION_MONO_REGIME_VIOLATION',
        reason: `Режим "${code}" является моно-режимом (BR-102) и не может совмещаться с другими режимами (${uniqueCodes.join(', ')})`,
      };
    }
  }

  for (let i = 0; i < uniqueCodes.length; i += 1) {
    for (let j = i + 1; j < uniqueCodes.length; j += 1) {
      const a = byCode.get(uniqueCodes[i]!)!;
      const b = byCode.get(uniqueCodes[j]!)!;
      const aAllowsB = a.compatibleWithCodes.includes(b.code);
      const bAllowsA = b.compatibleWithCodes.includes(a.code);
      if (!aAllowsB || !bAllowsA) {
        return {
          valid: false,
          code: 'TAX_COMBINATION_ILLEGAL',
          reason: `Незаконное совмещение налоговых режимов "${a.code}" и "${b.code}" (нарушение BR-102 / НК РФ)`,
        };
      }
    }
  }

  return { valid: true, reason: null, code: null };
}

/* ----------------------------------------------------------------------------
 * TWO STRICTLY INDEPENDENT LEGAL THRESHOLD MECHANISMS
 * NEVER merge these two functions or their legal bases!
 * Boundary rule for BOTH: strictly `income > limit` (equality is NOT excess).
 * ---------------------------------------------------------------------------- */

export interface ThresholdEvaluationResult {
  mechanism: 'usn_vat_exemption_art_145' | 'psn_loss_of_right_art_346_45';
  taxYear: number;
  limitRub: number;
  evaluatedIncomeRub: number;
  exceeded: boolean;
  basisPeriod: 'prior_year' | 'current_year';
  legalBasis: string;
  message: string;
}

/**
 * Mechanism A: USN VAT Exemption under Art. 145 NK RF as amended by Federal Law No. 228-FZ
 * of 04.07.2026 (effective 04.07.2026).
 *  - Prior year income check (p. 1 art. 145):
 *      2025–2028 => 20,000,000 RUB
 *      2029      => 15,000,000 RUB
 *      2030+     => 10,000,000 RUB
 *  - Current year loss of exemption (p. 5 art. 145):
 *      2026–2029 => 20,000,000 RUB
 *      2030      => 15,000,000 RUB
 *      2031+     => 10,000,000 RUB
 *  - Boundary rule: strictly income > limit (equality is NOT excess).
 */
export function evaluateUsnVatExemptionThreshold(params: {
  taxYear: number;
  basisPeriod: 'prior_year' | 'current_year';
  combinedUsnPsnIncomeRub: number;
  limitsOverrideJson?: Record<string, unknown> | null;
}): ThresholdEvaluationResult {
  const { taxYear, basisPeriod, combinedUsnPsnIncomeRub } = params;
  let limitRub: number;

  if (basisPeriod === 'prior_year') {
    const priorYear = taxYear - 1;
    if (priorYear <= 2028) {
      limitRub = 20_000_000;
    } else if (priorYear === 2029) {
      limitRub = 15_000_000;
    } else {
      limitRub = 10_000_000;
    }
  } else {
    if (taxYear <= 2029) {
      limitRub = 20_000_000;
    } else if (taxYear === 2030) {
      limitRub = 15_000_000;
    } else {
      limitRub = 10_000_000;
    }
  }

  // Allow versioned override from tax_regime_versions.limits_json if present
  const mech = params.limitsOverrideJson?.['usnVatExemptionMechanism'] as
    | Record<string, unknown>
    | undefined;
  if (mech) {
    const table =
      basisPeriod === 'prior_year'
        ? (mech['priorYearThresholdsRub'] as Record<string, number> | undefined)
        : (mech['currentYearLossThresholdsRub'] as Record<string, number> | undefined);
    const keyYear = basisPeriod === 'prior_year' ? String(taxYear - 1) : String(taxYear);
    if (table && typeof table[keyYear] === 'number') {
      limitRub = table[keyYear]!;
    }
  }

  const exceeded = combinedUsnPsnIncomeRub > limitRub; // STRICTLY '>' (equality is NOT excess)
  const legalBasis =
    'ст. 145 НК РФ (п. 1 и п. 5) в ред. ФЗ от 04.07.2026 № 228-ФЗ (действует с 04.07.2026)';

  return {
    mechanism: 'usn_vat_exemption_art_145',
    taxYear,
    limitRub,
    evaluatedIncomeRub: combinedUsnPsnIncomeRub,
    exceeded,
    basisPeriod,
    legalBasis,
    message: exceeded
      ? `Превышен порог освобождения от НДС при УСН (${combinedUsnPsnIncomeRub.toLocaleString('ru-RU')} ₽ > ${limitRub.toLocaleString('ru-RU')} ₽, ${legalBasis})`
      : `Порог освобождения от НДС при УСН не превышен (${combinedUsnPsnIncomeRub.toLocaleString('ru-RU')} ₽ <= ${limitRub.toLocaleString('ru-RU')} ₽, ${legalBasis})`,
  };
}

/**
 * Mechanism B: Loss of right to PSN under subp. 1 p. 6 Art. 346.45 NK RF as amended by
 * Federal Law No. 425-FZ of 28.11.2025 (effective 01.01.2026).
 * IMPORTANT: Federal Law No. 228-FZ did NOT modify PSN thresholds!
 *  - 2026  => 20,000,000 RUB (evaluates 2025 prior year AND 2026 current year)
 *  - 2027  => 15,000,000 RUB
 *  - 2028+ => 10,000,000 RUB
 *  - Boundary rule: strictly income > limit (equality is NOT excess).
 */
export function evaluatePsnLossOfRightThreshold(params: {
  taxYear: number;
  basisPeriod: 'prior_year' | 'current_year';
  combinedUsnPsnIncomeRub: number;
  limitsOverrideJson?: Record<string, unknown> | null;
}): ThresholdEvaluationResult {
  const { taxYear, basisPeriod, combinedUsnPsnIncomeRub } = params;
  let limitRub: number;

  if (taxYear <= 2026) {
    limitRub = 20_000_000;
  } else if (taxYear === 2027) {
    limitRub = 15_000_000;
  } else {
    limitRub = 10_000_000;
  }

  const mech = params.limitsOverrideJson?.['psnLossOfRightMechanism'] as
    | Record<string, unknown>
    | undefined;
  if (mech) {
    const table = mech['thresholdsByYearRub'] as Record<string, number> | undefined;
    const keyYear = String(taxYear);
    if (table && typeof table[keyYear] === 'number') {
      limitRub = table[keyYear]!;
    }
  }

  const exceeded = combinedUsnPsnIncomeRub > limitRub; // STRICTLY '>' (equality is NOT excess)
  const legalBasis =
    'подп. 1 п. 6 ст. 346.45 НК РФ в ред. ФЗ от 28.11.2025 № 425-ФЗ (действует с 01.01.2026; 228-ФЗ пороги ПСН НЕ менял)';

  return {
    mechanism: 'psn_loss_of_right_art_346_45',
    taxYear,
    limitRub,
    evaluatedIncomeRub: combinedUsnPsnIncomeRub,
    exceeded,
    basisPeriod,
    legalBasis,
    message: exceeded
      ? `Утрачено право на применение ПСН: совокупный доход ${combinedUsnPsnIncomeRub.toLocaleString('ru-RU')} ₽ > лимит ${limitRub.toLocaleString('ru-RU')} ₽ (${legalBasis})`
      : `Лимит права на ПСН соблюдён: ${combinedUsnPsnIncomeRub.toLocaleString('ru-RU')} ₽ <= ${limitRub.toLocaleString('ru-RU')} ₽ (${legalBasis})`,
  };
}

/* ----------------------------------------------------------------------------
 * FFD Tag 1214 (Payment Method) — Strictly computed from operation state!
 * NEVER read from product card!
 * ---------------------------------------------------------------------------- */

export function resolvePaymentMethod1214FromOperation(
  settlementState: OperationSettlementState | null | undefined,
): { ok: true; tag1214: number; label: string } | { ok: false; code: string; message: string } {
  switch (settlementState) {
    case 'prepayment_full':
      return { ok: true, tag1214: 1, label: 'Предоплата 100% (1)' };
    case 'prepayment_partial':
      return { ok: true, tag1214: 2, label: 'Частичная предоплата (2)' };
    case 'advance':
      return { ok: true, tag1214: 3, label: 'Аванс (3)' };
    case 'full_settlement':
      return { ok: true, tag1214: 4, label: 'Полный расчёт (4)' };
    case 'partial_settlement_and_credit':
      return { ok: true, tag1214: 5, label: 'Частичный расчёт и кредит (5)' };
    case 'credit_transfer':
      return { ok: true, tag1214: 6, label: 'Передача в кредит (6)' };
    case 'credit_repayment':
      return { ok: true, tag1214: 7, label: 'Оплата кредита (7)' };
    default:
      return {
        ok: false,
        code: 'TAX_1214_AMBIGUOUS_OPERATION_STATE',
        message:
          'Невозможно однозначно определить признак способа расчёта (тег 1214): не указано состояние оплаты и отгрузки операции',
      };
  }
}

/**
 * Checks if date falls inside the normative transition window 2026-01-01..2026-01-04
 * where 425-FZ raised VAT to 22% (01.01.2026) before FNS order ED-7-20/1050@ took effect (05.01.2026).
 */
export function isInVat22TransitionWindow(operationDate: string): boolean {
  return (
    operationDate >= VAT_22_LAW_EFFECTIVE_FROM &&
    operationDate < VAT_22_FFD_ORDER_EFFECTIVE_FROM
  );
}

/**
 * Maps standard settlement VAT tag 1199 to prepayment/advance calculated rate tag 1199.
 * 20% (1) -> 20/120 (3); 10% (2) -> 10/110 (4); 5% (7) -> 5/105 (9); 7% (8) -> 7/107 (10); 22% (11) -> 22/122 (12).
 */
export function mapVat1199ForPrepayment(tag1199: number): number {
  switch (tag1199) {
    case 1:
      return 3;
    case 2:
      return 4;
    case 7:
      return 9;
    case 8:
      return 10;
    case 11:
      return 12;
    default:
      return tag1199;
  }
}

export function isCalculatedVat1199(tag1199: number): boolean {
  return tag1199 === 3 || tag1199 === 4 || tag1199 === 9 || tag1199 === 10 || tag1199 === 12;
}

export function computeDeterministicInputHash(payload: unknown): string {
  const canonical = stableJsonStringify(payload);
  return createHash('sha256').update(canonical).digest('hex');
}

function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJsonStringify(obj[k])}`)
    .join(',')}}`;
}
