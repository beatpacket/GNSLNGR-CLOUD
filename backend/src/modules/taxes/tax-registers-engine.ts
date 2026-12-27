import {
  KUDIR_USN_FORMAT_VERSION,
  KUD_PSN_FORMAT_VERSION,
  type NpdCounterpartyType,
  type TaxDeductibilityStatus,
  type TaxEventType,
  type TaxRegisterType,
} from '../../../../shared/taxes-stage4d.ts';
import {
  evaluatePsnLossOfRightThreshold,
  evaluateUsnVatExemptionThreshold,
  formatKopeksToMoney,
  parseMoneyToKopeks,
  type ThresholdEvaluationResult,
} from './tax-normative.ts';

/* ============================================================================
 * Stage 4D.1 — Pure Deterministic RF Tax Register Engine (Exact BigInt Kopeks)
 *
 * Implements:
 *   - BR-105: 3 distinct dates + triple condition for resale goods expenses
 *   - BR-106: Separate accounting proportional allocation (п. 8 ст. 346.18 НК РФ)
 *   - ст. 346.17 НК РФ: prepayment/income refund reduces income of current period
 *   - BR-108: Independent dual limits (ст. 145 / 228-ФЗ vs п. 6 ст. 346.45 / 425-ФЗ)
 *   - BR-110: NPD rate determination (4% / 6%) and resale block (422-ФЗ)
 *   - Safe CSV (UTF-8 BOM, ';', Excel formula-injection protection) & JSON exports
 * ============================================================================ */

export interface EngineTaxEventInput {
  id: string;
  eventType: TaxEventType;
  operationDate: string;
  paymentDate: string | null;
  recognitionDate: string | null;
  amount: string;
  vatAmount: string | null;
  taxRegimeId: string;
  taxRegimeCode: string;
  sourceDocumentType: string;
  sourceDocumentId: string;
  isReversal: boolean;
  docBasisText?: string | null;
  description?: string | null;
  /** Optional metadata for triple-condition resale check (BR-105) */
  resaleMeta?: {
    goodsReceived?: boolean;
    goodsPaid?: boolean;
    goodsSold?: boolean;
  } | null;
}

export interface EngineRegisterEntryDraft {
  taxEventId: string | null;
  entrySeq: number;
  entryDate: string;
  docBasisText: string;
  description: string;
  incomeAmount: string;
  expenseAmount: string;
  pendingExpenseAmount: string;
  allocationSharePct: string | null;
  deductibilityStatus: TaxDeductibilityStatus;
  metaJson: Record<string, unknown> | null;
}

export interface EngineRegisterDraft {
  registerType: TaxRegisterType;
  taxRegimeId: string | null;
  formatVersion: string;
  entries: EngineRegisterEntryDraft[];
  totalsJson: Record<string, unknown>;
}

/**
 * Resolves exact recognition date under cash-basis RF regimes (BR-105).
 * Returns null if the event is NOT yet recognized (e.g., unpaid or incomplete triple condition).
 */
export function resolveRecognitionDate(params: {
  eventType: TaxEventType;
  operationDate: string;
  paymentDate: string | null;
  resaleReceived?: boolean;
  resalePaid?: boolean;
  resaleSold?: boolean;
}): { recognitionDate: string | null; status: TaxDeductibilityStatus; reason: string } {
  const { eventType, paymentDate } = params;
  const toIsoDate = (raw: string | null): string | null =>
    raw && raw.length >= 10 ? raw.slice(0, 10) : null;

  const opDay = toIsoDate(params.operationDate);
  const payDay = toIsoDate(paymentDate);

  if (eventType === 'income' || eventType === 'prepayment_income' || eventType === 'income_reversal') {
    if (!payDay) {
      return {
        recognitionDate: null,
        status: 'pending',
        reason: 'Ожидается дата фактической оплаты / возврата денежных средств (кассовый метод).',
      };
    }
    return {
      recognitionDate: payDay,
      status: 'deductible',
      reason:
        eventType === 'income_reversal'
          ? 'Возврат оплаты/аванса уменьшает доход периода возврата (ст. 346.17 НК РФ).'
          : 'Доход признан по дате поступления оплаты (кассовый метод).',
    };
  }

  if (eventType === 'expense_goods_resale') {
    if (!params.resaleReceived || !params.resalePaid || !params.resaleSold) {
      const missing: string[] = [];
      if (!params.resaleReceived) missing.push('поступление');
      if (!params.resalePaid) missing.push('оплата поставщику');
      if (!params.resaleSold) missing.push('реализация');
      return {
        recognitionDate: null,
        status: 'pending',
        reason: `Не выполнено тройное условие расхода на перепродажу (BR-105): нет ${missing.join(', ')}.`,
      };
    }
    const candidates = [payDay, opDay].filter((d): d is string => Boolean(d));
    const latest = candidates.sort().at(-1) ?? opDay;
    return {
      recognitionDate: latest,
      status: 'deductible',
      reason: 'Выполнены все 3 условия расхода на перепродажу (поступление + оплата + реализация).',
    };
  }

  if (eventType === 'expense_other' || eventType === 'expense_acquiring_fee' || eventType === 'expense_reversal') {
    if (!payDay) {
      return {
        recognitionDate: null,
        status: 'pending',
        reason: 'Ожидается дата фактической оплаты расхода.',
      };
    }
    return {
      recognitionDate: payDay,
      status: 'deductible',
      reason: 'Расход признан по дате оплаты.',
    };
  }

  if (eventType === 'non_deductible_writeoff') {
    return {
      recognitionDate: opDay,
      status: 'non_deductible',
      reason: 'Неучитываемый в налоговой базе расход (списание/корректировка).',
    };
  }

  return {
    recognitionDate: opDay,
    status: 'non_deductible',
    reason: 'Информационное событие патентного режима.',
  };
}

/**
 * Formats basis points (0..10000) into percentage string with 4 decimal places (e.g. "62.5000").
 */
function formatSharePct(partKopeks: bigint, totalKopeks: bigint): string {
  if (totalKopeks <= 0n || partKopeks <= 0n) return '0.0000';
  // Scaled by 10_000 (4 decimals of percent = part / total * 100 * 10000)
  const scaled = (partKopeks * 1_000_000n + totalKopeks / 2n) / totalKopeks;
  const intPart = scaled / 10_000n;
  const fracPart = scaled % 10_000n;
  return `${intPart.toString()}.${fracPart.toString().padStart(4, '0')}`;
}

/**
 * Exact BigInt proportional allocation of a shared expense across regimes by income
 * (п. 8 ст. 346.18 НК РФ, BR-106) with deterministic largest-remainder kopek rounding.
 */
export function allocateSharedExpenseByIncome(params: {
  sharedExpenseKopeks: bigint;
  regimeIncomes: ReadonlyArray<{ regimeCode: string; regimeId: string; incomeKopeks: bigint }>;
}): Array<{
  regimeCode: string;
  regimeId: string;
  sharePct: string;
  allocatedKopeks: bigint;
}> {
  const positiveIncomes = params.regimeIncomes.map((r) => ({
    ...r,
    safeIncome: r.incomeKopeks > 0n ? r.incomeKopeks : 0n,
  }));
  const totalIncome = positiveIncomes.reduce((acc, r) => acc + r.safeIncome, 0n);

  if (totalIncome === 0n || params.sharedExpenseKopeks === 0n || positiveIncomes.length === 0) {
    return positiveIncomes.map((r) => ({
      regimeCode: r.regimeCode,
      regimeId: r.regimeId,
      sharePct: '0.0000',
      allocatedKopeks: 0n,
    }));
  }

  const sign = params.sharedExpenseKopeks < 0n ? -1n : 1n;
  const absExpense = params.sharedExpenseKopeks < 0n ? -params.sharedExpenseKopeks : params.sharedExpenseKopeks;

  const base = positiveIncomes.map((r, idx) => {
    const numerator = absExpense * r.safeIncome;
    const quotient = numerator / totalIncome;
    const remainder = numerator % totalIncome;
    return { r, idx, quotient, remainder };
  });

  let allocatedSum = base.reduce((acc, b) => acc + b.quotient, 0n);
  let left = absExpense - allocatedSum;

  const byRemainder = [...base].sort((a, b) => {
    if (b.remainder > a.remainder) return 1;
    if (b.remainder < a.remainder) return -1;
    return b.idx - a.idx; // deterministic tie-break: last entry
  });

  for (let i = 0; i < byRemainder.length && left > 0n; i += 1) {
    byRemainder[i]!.quotient += 1n;
    left -= 1n;
  }

  return base.map((b) => ({
    regimeCode: b.r.regimeCode,
    regimeId: b.r.regimeId,
    sharePct: formatSharePct(b.r.safeIncome, totalIncome),
    allocatedKopeks: b.quotient * sign,
  }));
}

/**
 * Resolves NPD rate (422-ФЗ, BR-110): 4% individuals, 6% legal entities / IPs.
 * Resale of third-party goods is strictly prohibited under п. 2 ч. 2 ст. 4 422-ФЗ.
 */
export function resolveNpdReceiptRule(params: {
  counterpartyType: NpdCounterpartyType;
  isResaleGoods: boolean;
}): { ratePct: '4.00' | '6.00'; initialStatus: 'pending_manual_registration' | 'blocked_resale'; reason: string } {
  const ratePct: '4.00' | '6.00' = params.counterpartyType === 'individual' ? '4.00' : '6.00';
  if (params.isResaleGoods) {
    return {
      ratePct,
      initialStatus: 'blocked_resale',
      reason: 'Перепродажа товаров чужого производства запрещена на режиме НПД (п. 2 ч. 2 ст. 4 422-ФЗ).',
    };
  }
  return {
    ratePct,
    initialStatus: 'pending_manual_registration',
    reason: `Подготовлена запись для ручной регистрации чека в «Мой налог» по ставке ${ratePct}%.`,
  };
}

/**
 * Pure builder for Stage 4D.1 registers (kudir_usn, kud_psn, separate_accounting,
 * resale_pending_expenses) + independent dual threshold evaluation.
 */
export function buildTaxRegistersAndSummary(params: {
  taxYear: number;
  dateFrom: string;
  dateTo: string;
  events: readonly EngineTaxEventInput[];
  priorYearCombinedUsnPsnIncomeKopeks?: bigint;
  sharedExpenseKopeks?: bigint;
  usnRatePct?: string | null;
  usnMinTaxRatePct?: string | null;
  limitsOverrideJson?: Record<string, unknown> | null;
}): {
  registers: EngineRegisterDraft[];
  summary: {
    taxYear: number;
    dateFrom: string;
    dateTo: string;
    usnIncomeTotal: string;
    usnExpenseTotal: string;
    usnPendingExpenseTotal: string;
    usnTaxBase: string;
    psnIncomeTotal: string;
    combinedUsnPsnIncomeTotal: string;
    nonDeductibleTotal: string;
    separateAccountingShares: Array<{
      regimeCode: string;
      regimeId: string;
      incomeAmount: string;
      sharePct: string;
      allocatedSharedExpense: string;
    }>;
    thresholds: {
      usnVatExemption: ThresholdEvaluationResult;
      psnLossOfRightCurrentYear: ThresholdEvaluationResult;
      psnLossOfRightPriorYear: ThresholdEvaluationResult | null;
    };
    estimatedUsnTaxNote: string;
  };
} {
  const inRange = params.events.filter((ev) => {
    const recDate = ev.recognitionDate ?? ev.paymentDate?.slice(0, 10) ?? ev.operationDate.slice(0, 10);
    return recDate >= params.dateFrom && recDate <= params.dateTo;
  });

  const sorted = [...inRange].sort((a, b) => {
    const da = a.recognitionDate ?? a.paymentDate?.slice(0, 10) ?? a.operationDate.slice(0, 10);
    const db = b.recognitionDate ?? b.paymentDate?.slice(0, 10) ?? b.operationDate.slice(0, 10);
    return da.localeCompare(db) || a.operationDate.localeCompare(b.operationDate) || a.id.localeCompare(b.id);
  });

  const kudirUsnEntries: EngineRegisterEntryDraft[] = [];
  const kudPsnEntries: EngineRegisterEntryDraft[] = [];
  const pendingResaleEntries: EngineRegisterEntryDraft[] = [];

  let usnIncome = 0n;
  let usnExpense = 0n;
  let usnPending = 0n;
  let psnIncome = 0n;
  let nonDeductible = 0n;
  let usnRegimeId: string | null = null;
  let psnRegimeId: string | null = null;

  for (const ev of sorted) {
    const amountKop = parseMoneyToKopeks(ev.amount);
    const absKop = amountKop < 0n ? -amountKop : amountKop;
    const isUsn = ev.taxRegimeCode === 'usn_income' || ev.taxRegimeCode === 'usn_income_expense';
    const isPsn = ev.taxRegimeCode === 'psn';
    if (isUsn && !usnRegimeId) usnRegimeId = ev.taxRegimeId;
    if (isPsn && !psnRegimeId) psnRegimeId = ev.taxRegimeId;

    const entryDate = ev.recognitionDate ?? ev.paymentDate?.slice(0, 10) ?? ev.operationDate.slice(0, 10);
    const docBasisText = ev.docBasisText ?? `${ev.sourceDocumentType} #${ev.sourceDocumentId.slice(0, 8)}`;
    const description = ev.description ?? ev.eventType;

    // Triple-condition check for resale expenses
    if (ev.eventType === 'expense_goods_resale' && ev.resaleMeta) {
      const ok =
        Boolean(ev.resaleMeta.goodsReceived) &&
        Boolean(ev.resaleMeta.goodsPaid) &&
        Boolean(ev.resaleMeta.goodsSold);
      if (!ok) {
        usnPending += absKop;
        pendingResaleEntries.push({
          taxEventId: ev.id,
          entrySeq: pendingResaleEntries.length + 1,
          entryDate,
          docBasisText,
          description,
          incomeAmount: '0.00',
          expenseAmount: '0.00',
          pendingExpenseAmount: formatKopeksToMoney(absKop),
          allocationSharePct: null,
          deductibilityStatus: 'pending',
          metaJson: { resaleMeta: ev.resaleMeta, sourceDocumentId: ev.sourceDocumentId },
        });
        continue;
      }
    }

    if (ev.eventType === 'non_deductible_writeoff') {
      nonDeductible += absKop;
      if (isUsn) {
        kudirUsnEntries.push({
          taxEventId: ev.id,
          entrySeq: kudirUsnEntries.length + 1,
          entryDate,
          docBasisText,
          description,
          incomeAmount: '0.00',
          expenseAmount: '0.00',
          pendingExpenseAmount: '0.00',
          allocationSharePct: null,
          deductibilityStatus: 'non_deductible',
          metaJson: { originalAmount: formatKopeksToMoney(absKop) },
        });
      }
      continue;
    }

    let incomeDelta = 0n;
    let expenseDelta = 0n;
    if (ev.eventType === 'income' || ev.eventType === 'prepayment_income') {
      incomeDelta = absKop;
    } else if (ev.eventType === 'income_reversal') {
      // Per ст. 346.17 НК РФ, refund/advance return reduces income of the current period
      incomeDelta = -absKop;
    } else if (
      ev.eventType === 'expense_goods_resale' ||
      ev.eventType === 'expense_other' ||
      ev.eventType === 'expense_acquiring_fee'
    ) {
      expenseDelta = absKop;
    } else if (ev.eventType === 'expense_reversal') {
      expenseDelta = -absKop;
    }

    if (isUsn) {
      usnIncome += incomeDelta;
      usnExpense += expenseDelta;
      kudirUsnEntries.push({
        taxEventId: ev.id,
        entrySeq: kudirUsnEntries.length + 1,
        entryDate,
        docBasisText,
        description,
        incomeAmount: formatKopeksToMoney(incomeDelta),
        expenseAmount: formatKopeksToMoney(expenseDelta),
        pendingExpenseAmount: '0.00',
        allocationSharePct: null,
        deductibilityStatus: 'deductible',
        metaJson: {
          eventType: ev.eventType,
          sourceDocumentType: ev.sourceDocumentType,
          sourceDocumentId: ev.sourceDocumentId,
          vatAmount: ev.vatAmount,
        },
      });
    } else if (isPsn) {
      psnIncome += incomeDelta;
      if (incomeDelta !== 0n) {
        kudPsnEntries.push({
          taxEventId: ev.id,
          entrySeq: kudPsnEntries.length + 1,
          entryDate,
          docBasisText,
          description,
          incomeAmount: formatKopeksToMoney(incomeDelta),
          expenseAmount: '0.00',
          pendingExpenseAmount: '0.00',
          allocationSharePct: null,
          deductibilityStatus: 'deductible',
          metaJson: {
            eventType: ev.eventType,
            sourceDocumentType: ev.sourceDocumentType,
            sourceDocumentId: ev.sourceDocumentId,
          },
        });
      }
    }
  }

  // Separate accounting shares (п. 8 ст. 346.18 НК РФ)
  const regimeInputs: Array<{ regimeCode: string; regimeId: string; incomeKopeks: bigint }> = [];
  if (usnRegimeId || usnIncome !== 0n) {
    regimeInputs.push({
      regimeCode: 'usn',
      regimeId: usnRegimeId ?? 'usn',
      incomeKopeks: usnIncome > 0n ? usnIncome : 0n,
    });
  }
  if (psnRegimeId || psnIncome !== 0n) {
    regimeInputs.push({
      regimeCode: 'psn',
      regimeId: psnRegimeId ?? 'psn',
      incomeKopeks: psnIncome > 0n ? psnIncome : 0n,
    });
  }

  const sharedExpenseKopeks = params.sharedExpenseKopeks ?? 0n;
  const allocation = allocateSharedExpenseByIncome({
    sharedExpenseKopeks,
    regimeIncomes: regimeInputs,
  });

  const separateEntries: EngineRegisterEntryDraft[] = allocation.map((item, idx) => {
    const inc = regimeInputs[idx]?.incomeKopeks ?? 0n;
    return {
      taxEventId: null,
      entrySeq: idx + 1,
      entryDate: params.dateTo,
      docBasisText: 'п. 8 ст. 346.18 НК РФ',
      description: `Доля доходов и распределённые общие расходы (${item.regimeCode.toUpperCase()})`,
      incomeAmount: formatKopeksToMoney(inc),
      expenseAmount: formatKopeksToMoney(item.allocatedKopeks),
      pendingExpenseAmount: '0.00',
      allocationSharePct: item.sharePct,
      deductibilityStatus: 'allocated',
      metaJson: { regimeCode: item.regimeCode, regimeId: item.regimeId },
    };
  });

  const usnSharedAllocated = allocation.find((a) => a.regimeCode === 'usn')?.allocatedKopeks ?? 0n;
  const usnTotalExpenseWithShared = usnExpense + usnSharedAllocated;
  const usnTaxBase = usnIncome - usnTotalExpenseWithShared;

  const combinedUsnPsnIncomeKop =
    (usnIncome > 0n ? usnIncome : 0n) + (psnIncome > 0n ? psnIncome : 0n);
  const combinedIncomeRub = Number(combinedUsnPsnIncomeKop / 100n);

  const usnVatExemption = evaluateUsnVatExemptionThreshold({
    taxYear: params.taxYear,
    basisPeriod: 'current_year',
    combinedUsnPsnIncomeRub: combinedIncomeRub,
    limitsOverrideJson: params.limitsOverrideJson,
  });
  const psnLossOfRightCurrentYear = evaluatePsnLossOfRightThreshold({
    taxYear: params.taxYear,
    basisPeriod: 'current_year',
    combinedUsnPsnIncomeRub: combinedIncomeRub,
    limitsOverrideJson: params.limitsOverrideJson,
  });
  const psnLossOfRightPriorYear =
    params.priorYearCombinedUsnPsnIncomeKopeks !== undefined
      ? evaluatePsnLossOfRightThreshold({
          taxYear: params.taxYear,
          basisPeriod: 'prior_year',
          combinedUsnPsnIncomeRub: Number(params.priorYearCombinedUsnPsnIncomeKopeks / 100n),
          limitsOverrideJson: params.limitsOverrideJson,
        })
      : null;

  const registers: EngineRegisterDraft[] = [
    {
      registerType: 'kudir_usn',
      taxRegimeId: usnRegimeId,
      formatVersion: KUDIR_USN_FORMAT_VERSION,
      entries: kudirUsnEntries,
      totalsJson: {
        incomeTotal: formatKopeksToMoney(usnIncome),
        expenseTotal: formatKopeksToMoney(usnExpense),
        allocatedSharedExpense: formatKopeksToMoney(usnSharedAllocated),
        expenseTotalWithShared: formatKopeksToMoney(usnTotalExpenseWithShared),
        taxBase: formatKopeksToMoney(usnTaxBase),
        entriesCount: kudirUsnEntries.length,
      },
    },
    {
      registerType: 'kud_psn',
      taxRegimeId: psnRegimeId,
      formatVersion: KUD_PSN_FORMAT_VERSION,
      entries: kudPsnEntries,
      totalsJson: {
        incomeTotal: formatKopeksToMoney(psnIncome),
        entriesCount: kudPsnEntries.length,
      },
    },
    {
      registerType: 'separate_accounting',
      taxRegimeId: null,
      formatVersion: 'nk-346-18-p8-v1',
      entries: separateEntries,
      totalsJson: {
        sharedExpenseTotal: formatKopeksToMoney(sharedExpenseKopeks),
        combinedIncomeTotal: formatKopeksToMoney(combinedUsnPsnIncomeKop),
      },
    },
    {
      registerType: 'resale_pending_expenses',
      taxRegimeId: usnRegimeId,
      formatVersion: 'br-105-triple-condition-v1',
      entries: pendingResaleEntries,
      totalsJson: {
        pendingExpenseTotal: formatKopeksToMoney(usnPending),
        entriesCount: pendingResaleEntries.length,
      },
    },
  ];

  return {
    registers,
    summary: {
      taxYear: params.taxYear,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
      usnIncomeTotal: formatKopeksToMoney(usnIncome),
      usnExpenseTotal: formatKopeksToMoney(usnTotalExpenseWithShared),
      usnPendingExpenseTotal: formatKopeksToMoney(usnPending),
      usnTaxBase: formatKopeksToMoney(usnTaxBase),
      psnIncomeTotal: formatKopeksToMoney(psnIncome),
      combinedUsnPsnIncomeTotal: formatKopeksToMoney(combinedUsnPsnIncomeKop),
      nonDeductibleTotal: formatKopeksToMoney(nonDeductible),
      separateAccountingShares: allocation.map((item, idx) => ({
        regimeCode: item.regimeCode,
        regimeId: item.regimeId,
        incomeAmount: formatKopeksToMoney(regimeInputs[idx]?.incomeKopeks ?? 0n),
        sharePct: item.sharePct,
        allocatedSharedExpense: formatKopeksToMoney(item.allocatedKopeks),
      })),
      thresholds: {
        usnVatExemption,
        psnLossOfRightCurrentYear,
        psnLossOfRightPriorYear,
      },
      estimatedUsnTaxNote:
        params.usnRatePct && usnTaxBase > 0n
          ? `Справочный расчёт по ставке ${params.usnRatePct}% (мин. ${params.usnMinTaxRatePct ?? '1'}%); не заменяет проверку бухгалтером и 1С:Бухгалтерию.`
          : 'Налоговые регистры носят учётный характер и не заменяют проверку бухгалтером.',
    },
  };
}

/**
 * Escapes CSV cells against delimiter injection and spreadsheet formula injection (=, +, -, @).
 * Preserves numeric strings (including negative monetary amounts like -120.50).
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  const isSignedNumeric = /^-?\d+(\.\d+)?$/.test(str);
  if (!isSignedNumeric && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[;"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatTaxRegisterCsv(params: {
  registerType: string;
  formatVersion: string;
  periodCode: string;
  entries: ReadonlyArray<{
    entrySeq: number;
    entryDate: string;
    docBasisText: string;
    description: string;
    incomeAmount: string;
    expenseAmount: string;
    pendingExpenseAmount: string;
    allocationSharePct: string | null;
    deductibilityStatus: string;
  }>;
}): string {
  const header = [
    '№',
    'Дата',
    'Документ-основание',
    'Содержание операции',
    'Доходы',
    'Расходы',
    'Отложенные расходы (BR-105)',
    'Доля (%)',
    'Статус',
  ];
  const lines = [
    `# Регистр: ${escapeCsvCell(params.registerType)}; Формат: ${escapeCsvCell(params.formatVersion)}; Период: ${escapeCsvCell(params.periodCode)}`,
    header.join(';'),
    ...params.entries.map((e) =>
      [
        e.entrySeq,
        e.entryDate,
        escapeCsvCell(e.docBasisText),
        escapeCsvCell(e.description),
        escapeCsvCell(e.incomeAmount),
        escapeCsvCell(e.expenseAmount),
        escapeCsvCell(e.pendingExpenseAmount),
        escapeCsvCell(e.allocationSharePct ?? ''),
        escapeCsvCell(e.deductibilityStatus),
      ].join(';'),
    ),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function formatTaxRegisterJson(params: {
  registerType: string;
  formatVersion: string;
  periodCode: string;
  dateFrom: string;
  dateTo: string;
  totals: Record<string, unknown>;
  entries: ReadonlyArray<Record<string, unknown>>;
}): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      registerType: params.registerType,
      formatVersion: params.formatVersion,
      periodCode: params.periodCode,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
      totals: params.totals,
      entries: params.entries,
    },
    null,
    2,
  );
}
