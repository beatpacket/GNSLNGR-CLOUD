import type {
  AcquiringFeeStatus,
  CashflowAccountRowDto,
  CashflowCategoryRowDto,
  CashflowGranularity,
  CashflowPeriodRowDto,
  CashflowReportDto,
  FinancialAccountType,
  FinancialEntryType,
  FinancialObligationStatus,
  FinancialValuationStatus,
  ManagementProfitLossDto,
  PaymentDirection,
} from '../../../../shared/finance-stage4c.ts';
import { AppError } from '../../services/auth.service.ts';

/* ============================================================================
 * Stage 4C — Pure Deterministic Financial Math & Invariants (BigInt Cents)
 * Zero JS floating-point drift. Zero DB dependencies — 100% unit-testable.
 * ============================================================================ */

const MONEY_REGEX = /^-?\d+(?:\.\d{1,2})?$/;

export function parseMoneyToCents(raw: string | null | undefined, fieldName = 'amount'): bigint {
  if (raw == null || raw.trim() === '') return 0n;
  const trimmed = raw.trim();
  if (!MONEY_REGEX.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректная денежная сумма (${fieldName}): ${raw}`);
  }
  const neg = trimmed.startsWith('-');
  const unsigned = neg ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  const cents = BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, '0'));
  return neg ? -cents : cents;
}

export function formatCentsToMoney(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const intPart = abs / 100n;
  const fracPart = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export function computePercentageStr(numeratorCents: bigint, denominatorCents: bigint): string | null {
  if (denominatorCents <= 0n) return null;
  // Scale by 10000 for 2 decimal places (basis points) with half-up rounding
  const neg = numeratorCents < 0n;
  const absNum = neg ? -numeratorCents : numeratorCents;
  const scaled = (absNum * 10000n + denominatorCents / 2n) / denominatorCents;
  const intPart = scaled / 100n;
  const fracPart = (scaled % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

/* -------------------------------------------------------------------------- */
/* Obligation & Allocation Invariants (BR-052, BR-056)                        */
/* -------------------------------------------------------------------------- */

export function computeObligationStatus(
  amountTotalCents: bigint,
  amountSettledCents: bigint,
  isCancelled = false,
): FinancialObligationStatus {
  if (isCancelled) return 'cancelled';
  if (amountSettledCents <= 0n) return 'open';
  if (amountSettledCents >= amountTotalCents) return 'settled';
  return 'partially_settled';
}

export function assertAllocationWithinLimits(params: {
  paymentAmountCents: bigint;
  paymentAlreadyAllocatedCents: bigint;
  obligationTotalCents: bigint;
  obligationAlreadySettledCents: bigint;
  newAllocationCents: bigint;
}): void {
  if (params.newAllocationCents <= 0n) {
    throw new AppError(400, 'INVALID_ALLOCATION_AMOUNT', 'Сумма разнесения должна быть строго больше 0.');
  }
  const paymentRemaining = params.paymentAmountCents - params.paymentAlreadyAllocatedCents;
  if (params.newAllocationCents > paymentRemaining) {
    throw new AppError(
      409,
      'PAYMENT_OVERALLOCATION',
      `Сумма разнесения (${formatCentsToMoney(params.newAllocationCents)} ₽) превышает нераспределённый остаток платежа (${formatCentsToMoney(paymentRemaining)} ₽) (BR-052).`,
    );
  }
  const obligationRemaining = params.obligationTotalCents - params.obligationAlreadySettledCents;
  if (params.newAllocationCents > obligationRemaining) {
    throw new AppError(
      409,
      'OBLIGATION_OVERSETTLEMENT',
      `Сумма разнесения (${formatCentsToMoney(params.newAllocationCents)} ₽) превышает непогашенный остаток обязательства (${formatCentsToMoney(obligationRemaining)} ₽) (BR-052).`,
    );
  }
}

export function assertCashBalanceNonNegative(params: {
  accountType: FinancialAccountType;
  accountName: string;
  currentBalanceCents: bigint;
  outflowCents: bigint;
}): void {
  if (params.accountType !== 'cash_register') return;
  if (params.currentBalanceCents - params.outflowCents < 0n) {
    throw new AppError(
      409,
      'INSUFFICIENT_CASH_BALANCE',
      `Недостаточно наличных в кассе «${params.accountName}» (текущий остаток ${formatCentsToMoney(params.currentBalanceCents)} ₽, расход ${formatCentsToMoney(params.outflowCents)} ₽) (BR-053).`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Acquiring Fee Computation (BR-055)                                         */
/* -------------------------------------------------------------------------- */

export interface AcquiringFeeComputationInput {
  netReceivedCents: bigint;
  grossAmountCents: bigint | null;
  explicitFeeCents: bigint | null;
  feeStatus: AcquiringFeeStatus;
  ratePct: string | null;
  fixedFeeCents: bigint | null;
}

export interface AcquiringFeeComputationResult {
  grossAmountCents: bigint | null;
  feeCents: bigint | null;
  feeStatus: AcquiringFeeStatus;
  discrepancyCents: bigint | null;
}

/**
 * Computes acquiring reconciliation strictly obeying BR-055:
 * - Never pretends estimated fee is factual.
 * - If actual fee is unknown and no explicit fee is provided, keeps fee = null ('unknown')
 *   or computes an explicitly tagged 'estimated_not_accounting' estimate only when requested.
 * - Verifies gross - fee = netReceived and surfaces any discrepancy transparently.
 */
export function computeAcquiringFeeReconciliation(
  input: AcquiringFeeComputationInput,
): AcquiringFeeComputationResult {
  if (input.feeStatus === 'not_applicable') {
    return {
      grossAmountCents: input.grossAmountCents,
      feeCents: null,
      feeStatus: 'not_applicable',
      discrepancyCents: null,
    };
  }

  if (input.feeStatus === 'unknown') {
    return {
      grossAmountCents: input.grossAmountCents,
      feeCents: null,
      feeStatus: 'unknown',
      discrepancyCents: null,
    };
  }

  if (input.feeStatus === 'factual') {
    const feeCents = input.explicitFeeCents ?? 0n;
    const grossCents = input.grossAmountCents ?? input.netReceivedCents + feeCents;
    const expectedNet = grossCents - feeCents;
    const discrepancyCents = input.netReceivedCents - expectedNet;
    return {
      grossAmountCents: grossCents,
      feeCents,
      feeStatus: 'factual',
      discrepancyCents,
    };
  }

  // estimated_not_accounting
  const baseGross = input.grossAmountCents ?? input.netReceivedCents;
  let estimatedFee = input.explicitFeeCents;
  if (estimatedFee === null) {
    let pctFee = 0n;
    if (input.ratePct !== null && input.ratePct.trim() !== '') {
      const rateBp = parseMoneyToCents(input.ratePct, 'acquiringFeeRatePct'); // e.g. 2.50% -> 250
      pctFee = (baseGross * rateBp + 5000n) / 10000n;
    }
    const fixedFee = input.fixedFeeCents ?? 0n;
    estimatedFee = pctFee + fixedFee;
  }

  const expectedNet = baseGross - estimatedFee;
  const discrepancyCents =
    input.grossAmountCents !== null ? input.netReceivedCents - expectedNet : null;

  return {
    grossAmountCents: baseGross,
    feeCents: estimatedFee,
    feeStatus: 'estimated_not_accounting',
    discrepancyCents,
  };
}

/* -------------------------------------------------------------------------- */
/* Pure Cash Flow (ДДС) Calculator (BR-050, BR-053, BR-054)                   */
/* -------------------------------------------------------------------------- */

export interface CashflowAccountInput {
  id: string;
  name: string;
  accountType: FinancialAccountType;
  openingBalanceCents: bigint;
}

export interface CashflowPaymentInput {
  id: string;
  direction: PaymentDirection;
  status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
  accountId: string;
  toAccountId: string | null;
  amountCents: bigint;
  paymentDateIso: string; // UTC ISO
  bucketKey: string; // YYYY-MM-DD or YYYY-MM in store_timezone
  categoryId: string | null;
  categoryCode: string | null;
  categoryName: string | null;
}

/**
 * Pure Cash Flow calculator:
 * - Uses ONLY `status === 'posted'` payments (never unpaid sales, never drafts, never cancelled).
 * - Internal transfers update individual account balances cleanly (`-from`, `+to`),
 *   but DO NOT inflate total organization inflows, outflows, or net cash flow (BR-054).
 */
export function buildCashflowReport(params: {
  dateFrom: string;
  dateTo: string;
  granularity: CashflowGranularity;
  currency: string;
  accounts: CashflowAccountInput[];
  priorPostedPayments: CashflowPaymentInput[];
  periodPostedPayments: CashflowPaymentInput[];
}): CashflowReportDto {
  const openingByAccount = new Map<string, bigint>();
  const accountMap = new Map<string, CashflowAccountInput>();

  for (const acc of params.accounts) {
    accountMap.set(acc.id, acc);
    openingByAccount.set(acc.id, acc.openingBalanceCents);
  }

  // Roll forward prior posted payments into period opening balance
  for (const p of params.priorPostedPayments) {
    if (p.status !== 'posted') continue;
    if (p.direction === 'inflow') {
      if (openingByAccount.has(p.accountId)) {
        openingByAccount.set(p.accountId, (openingByAccount.get(p.accountId) ?? 0n) + p.amountCents);
      }
    } else if (p.direction === 'outflow') {
      if (openingByAccount.has(p.accountId)) {
        openingByAccount.set(p.accountId, (openingByAccount.get(p.accountId) ?? 0n) - p.amountCents);
      }
    } else if (p.direction === 'internal_transfer') {
      if (openingByAccount.has(p.accountId)) {
        openingByAccount.set(p.accountId, (openingByAccount.get(p.accountId) ?? 0n) - p.amountCents);
      }
      if (p.toAccountId && openingByAccount.has(p.toAccountId)) {
        openingByAccount.set(
          p.toAccountId,
          (openingByAccount.get(p.toAccountId) ?? 0n) + p.amountCents,
        );
      }
    }
  }

  const accInflow = new Map<string, bigint>();
  const accOutflow = new Map<string, bigint>();
  const accTransferIn = new Map<string, bigint>();
  const accTransferOut = new Map<string, bigint>();

  const catTotals = new Map<
    string,
    {
      categoryId: string | null;
      categoryCode: string;
      categoryName: string;
      direction: 'inflow' | 'outflow';
      amountCents: bigint;
      count: number;
    }
  >();

  const periodTotals = new Map<
    string,
    { inflowCents: bigint; outflowCents: bigint; transferCents: bigint }
  >();

  let totalInflowCents = 0n;
  let totalOutflowCents = 0n;
  let internalTransferVolumeCents = 0n;
  let postedCount = 0;

  for (const p of params.periodPostedPayments) {
    if (p.status !== 'posted') continue;
    postedCount += 1;

    const pBucket = periodTotals.get(p.bucketKey) ?? {
      inflowCents: 0n,
      outflowCents: 0n,
      transferCents: 0n,
    };

    if (p.direction === 'inflow') {
      totalInflowCents += p.amountCents;
      pBucket.inflowCents += p.amountCents;
      if (accountMap.has(p.accountId)) {
        accInflow.set(p.accountId, (accInflow.get(p.accountId) ?? 0n) + p.amountCents);
      }
      const catKey = `inflow:${p.categoryId ?? 'uncategorized'}`;
      const existingCat = catTotals.get(catKey) ?? {
        categoryId: p.categoryId,
        categoryCode: p.categoryCode ?? 'uncategorized',
        categoryName: p.categoryName ?? 'Без статьи (поступления)',
        direction: 'inflow' as const,
        amountCents: 0n,
        count: 0,
      };
      existingCat.amountCents += p.amountCents;
      existingCat.count += 1;
      catTotals.set(catKey, existingCat);
    } else if (p.direction === 'outflow') {
      totalOutflowCents += p.amountCents;
      pBucket.outflowCents += p.amountCents;
      if (accountMap.has(p.accountId)) {
        accOutflow.set(p.accountId, (accOutflow.get(p.accountId) ?? 0n) + p.amountCents);
      }
      const catKey = `outflow:${p.categoryId ?? 'uncategorized'}`;
      const existingCat = catTotals.get(catKey) ?? {
        categoryId: p.categoryId,
        categoryCode: p.categoryCode ?? 'uncategorized',
        categoryName: p.categoryName ?? 'Без статьи (выплаты)',
        direction: 'outflow' as const,
        amountCents: 0n,
        count: 0,
      };
      existingCat.amountCents += p.amountCents;
      existingCat.count += 1;
      catTotals.set(catKey, existingCat);
    } else if (p.direction === 'internal_transfer') {
      // Internal transfer NEVER inflates totalInflow or totalOutflow!
      internalTransferVolumeCents += p.amountCents;
      pBucket.transferCents += p.amountCents;
      if (accountMap.has(p.accountId)) {
        accTransferOut.set(p.accountId, (accTransferOut.get(p.accountId) ?? 0n) + p.amountCents);
      }
      if (p.toAccountId && accountMap.has(p.toAccountId)) {
        accTransferIn.set(p.toAccountId, (accTransferIn.get(p.toAccountId) ?? 0n) + p.amountCents);
      }
    }

    periodTotals.set(p.bucketKey, pBucket);
  }

  let totalOpeningCents = 0n;
  let totalClosingCents = 0n;

  const byAccount: CashflowAccountRowDto[] = params.accounts.map((acc) => {
    const opening = openingByAccount.get(acc.id) ?? 0n;
    const inflow = accInflow.get(acc.id) ?? 0n;
    const outflow = accOutflow.get(acc.id) ?? 0n;
    const trIn = accTransferIn.get(acc.id) ?? 0n;
    const trOut = accTransferOut.get(acc.id) ?? 0n;
    const netChange = inflow - outflow + trIn - trOut;
    const closing = opening + netChange;

    totalOpeningCents += opening;
    totalClosingCents += closing;

    return {
      accountId: acc.id,
      accountName: acc.name,
      accountType: acc.accountType,
      openingBalance: formatCentsToMoney(opening),
      inflowAmount: formatCentsToMoney(inflow),
      outflowAmount: formatCentsToMoney(outflow),
      internalTransferIn: formatCentsToMoney(trIn),
      internalTransferOut: formatCentsToMoney(trOut),
      netChange: formatCentsToMoney(netChange),
      closingBalance: formatCentsToMoney(closing),
    };
  });

  const byCategory: CashflowCategoryRowDto[] = Array.from(catTotals.values())
    .sort((a, b) => (b.amountCents > a.amountCents ? 1 : b.amountCents < a.amountCents ? -1 : 0))
    .map((c) => ({
      categoryId: c.categoryId,
      categoryCode: c.categoryCode,
      categoryName: c.categoryName,
      direction: c.direction,
      amount: formatCentsToMoney(c.amountCents),
      paymentsCount: c.count,
    }));

  const byPeriod: CashflowPeriodRowDto[] = Array.from(periodTotals.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bucketKey, row]) => ({
      bucketKey,
      inflowAmount: formatCentsToMoney(row.inflowCents),
      outflowAmount: formatCentsToMoney(row.outflowCents),
      internalTransferVolume: formatCentsToMoney(row.transferCents),
      netOperatingCashflow: formatCentsToMoney(row.inflowCents - row.outflowCents),
    }));

  return {
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    granularity: params.granularity,
    currency: params.currency,
    openingBalance: formatCentsToMoney(totalOpeningCents),
    totalInflow: formatCentsToMoney(totalInflowCents),
    totalOutflow: formatCentsToMoney(totalOutflowCents),
    internalTransfersVolume: formatCentsToMoney(internalTransferVolumeCents),
    netCashflow: formatCentsToMoney(totalInflowCents - totalOutflowCents),
    closingBalance: formatCentsToMoney(totalClosingCents),
    postedPaymentsCount: postedCount,
    byAccount,
    byCategory,
    byPeriod,
    disclaimer:
      'Фактический ДДС включает только проведённые платежи (payments.status = posted). Неоплаченные продажи и закупки в ДДС не входят; внутренние переводы между собственными счетами показаны отдельно и не увеличивают совокупный денежный поток (BR-050, BR-054).',
  };
}

/* -------------------------------------------------------------------------- */
/* Pure Management P&L & FIFO Gross Profit Aggregator (BR-055, BR-057, BR-058)*/
/* -------------------------------------------------------------------------- */

export interface PnlSaleFactInput {
  id: string;
  source: 'erp' | 'cloudshop';
  totalAmountCents: bigint;
  totalCostCents: bigint | null; // NULL stays NULL (unknown cost)!
  costCompleteness: 'full' | 'partial' | 'missing';
}

export interface PnlReturnFactInput {
  id: string;
  source: 'erp' | 'cloudshop';
  totalAmountCents: bigint;
  totalCostCents: bigint | null;
  costCompleteness: 'full' | 'partial' | 'missing';
}

export interface PnlManagementEntryInput {
  id: string;
  entryType: FinancialEntryType;
  valuationStatus: FinancialValuationStatus;
  amountCents: bigint; // positive for normal, negative for reversal
  categoryId: string | null;
  categoryName: string | null;
}

/**
 * Pure Management P&L aggregator (strictly accounting_scope = 'management'):
 * - Revenue & COGS come from posted sales & customer returns (using existing FIFO total_cost).
 * - Unknown cost (NULL) is NEVER coerced to 0! If any sale has incomplete/missing cost,
 *   `hasIncompleteCost = true` and `revenueWithUnknownCost` is explicitly reported.
 *   If ALL sales have unknown cost (`fullCostSalesCount === 0 && salesCount > 0`),
 *   `factualFifoCogs` and `grossProfit` remain `null` (honest unknown).
 * - Returns reduce revenue and COGS cleanly once (no double counting).
 * - Acquiring fees are separated into `factual` vs `estimated_not_accounting` (BR-055).
 * - Cost/margin fields are strictly masked (`null`) when `costVisible = false`.
 */
export function buildManagementProfitLoss(params: {
  dateFrom: string;
  dateTo: string;
  currency: string;
  costVisible: boolean;
  salesFacts: PnlSaleFactInput[];
  returnFacts: PnlReturnFactInput[];
  managementEntries: PnlManagementEntryInput[];
}): ManagementProfitLossDto {
  let grossRevenueCents = 0n;
  let returnsCents = 0n;

  let salesCogsCents = 0n;
  let returnsCogsCents = 0n;

  let fullCostSalesCount = 0;
  let partialCostSalesCount = 0;
  let missingCostSalesCount = 0;
  let revenueWithFullCostCents = 0n;
  let revenueWithUnknownCostCents = 0n;
  let hasAnyKnownCost = false;

  let erpSalesCount = 0;
  let cloudshopSalesCount = 0;
  let erpReturnsCount = 0;
  let cloudshopReturnsCount = 0;

  for (const s of params.salesFacts) {
    grossRevenueCents += s.totalAmountCents;
    if (s.source === 'erp') erpSalesCount += 1;
    else cloudshopSalesCount += 1;

    if (s.costCompleteness === 'full' && s.totalCostCents !== null) {
      fullCostSalesCount += 1;
      revenueWithFullCostCents += s.totalAmountCents;
      salesCogsCents += s.totalCostCents;
      hasAnyKnownCost = true;
    } else if (s.costCompleteness === 'partial' && s.totalCostCents !== null) {
      partialCostSalesCount += 1;
      revenueWithUnknownCostCents += s.totalAmountCents;
      salesCogsCents += s.totalCostCents;
      hasAnyKnownCost = true;
    } else {
      missingCostSalesCount += 1;
      revenueWithUnknownCostCents += s.totalAmountCents;
      // Do NOT add 0 as if cost were known!
    }
  }

  for (const r of params.returnFacts) {
    returnsCents += r.totalAmountCents;
    if (r.source === 'erp') erpReturnsCount += 1;
    else cloudshopReturnsCount += 1;

    if (r.totalCostCents !== null) {
      returnsCogsCents += r.totalCostCents;
    }
  }

  const netRevenueCents = grossRevenueCents - returnsCents;

  // Factual FIFO COGS: null if there are sales but zero known cost rows (honest NULL)
  const factualCogsKnown =
    params.salesFacts.length === 0 ? 0n : hasAnyKnownCost ? salesCogsCents - returnsCogsCents : null;

  let acquiringFeesFactualCents = 0n;
  let acquiringFeesEstimatedCents = 0n;
  let operatingExpensesCents = 0n;
  let otherIncomeCents = 0n;
  let otherExpensesCents = 0n;

  const expenseCategoryMap = new Map<
    string,
    {
      categoryId: string | null;
      categoryName: string;
      valuationStatus: FinancialValuationStatus;
      amountCents: bigint;
    }
  >();

  for (const e of params.managementEntries) {
    if (e.entryType === 'acquiring_fee') {
      if (e.valuationStatus === 'estimated_not_accounting') {
        acquiringFeesEstimatedCents += e.amountCents;
      } else {
        acquiringFeesFactualCents += e.amountCents;
      }
      const key = `${e.categoryId ?? 'acquiring_fee'}:${e.valuationStatus}`;
      const existing = expenseCategoryMap.get(key) ?? {
        categoryId: e.categoryId,
        categoryName: e.categoryName ?? 'Комиссия эквайринга',
        valuationStatus: e.valuationStatus,
        amountCents: 0n,
      };
      existing.amountCents += e.amountCents;
      expenseCategoryMap.set(key, existing);
    } else if (e.entryType === 'operating_expense') {
      operatingExpensesCents += e.amountCents;
      const key = `${e.categoryId ?? 'operating_expense'}:${e.valuationStatus}`;
      const existing = expenseCategoryMap.get(key) ?? {
        categoryId: e.categoryId,
        categoryName: e.categoryName ?? 'Операционные расходы',
        valuationStatus: e.valuationStatus,
        amountCents: 0n,
      };
      existing.amountCents += e.amountCents;
      expenseCategoryMap.set(key, existing);
    } else if (e.entryType === 'other_income') {
      otherIncomeCents += e.amountCents;
    } else if (e.entryType === 'other_expense') {
      otherExpensesCents += e.amountCents;
    }
    // Note: revenue / refund_adjustment / cogs / cogs_refund entries mirror sales/returns facts;
    // we do NOT add them on top of salesFacts/returnFacts to prevent double counting (BR-058).
  }

  const grossProfitCents = factualCogsKnown !== null ? netRevenueCents - factualCogsKnown : null;
  const grossMarginPct =
    grossProfitCents !== null && netRevenueCents > 0n
      ? computePercentageStr(grossProfitCents, netRevenueCents)
      : null;

  // Operating & management result use ONLY factual acquiring fees (estimated shown separately!)
  const operatingResultCents =
    grossProfitCents !== null
      ? grossProfitCents - acquiringFeesFactualCents - operatingExpensesCents
      : null;
  const netResultBeforeTaxCents =
    operatingResultCents !== null
      ? operatingResultCents + otherIncomeCents - otherExpensesCents
      : null;

  const hasIncompleteCost = partialCostSalesCount > 0 || missingCostSalesCount > 0;
  const fullCostCoveragePct = computePercentageStr(revenueWithFullCostCents, grossRevenueCents);

  const byExpenseCategory = Array.from(expenseCategoryMap.values())
    .filter((x) => x.amountCents !== 0n)
    .sort((a, b) => (b.amountCents > a.amountCents ? 1 : b.amountCents < a.amountCents ? -1 : 0))
    .map((x) => ({
      categoryId: x.categoryId,
      categoryName: x.categoryName,
      amount: formatCentsToMoney(x.amountCents),
      valuationStatus: x.valuationStatus,
    }));

  return {
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    accountingScope: 'management',
    currency: params.currency,
    costVisible: params.costVisible,
    grossRevenue: formatCentsToMoney(grossRevenueCents),
    returnsAmount: formatCentsToMoney(returnsCents),
    netRevenue: formatCentsToMoney(netRevenueCents),
    factualFifoCogs:
      params.costVisible && factualCogsKnown !== null ? formatCentsToMoney(factualCogsKnown) : null,
    grossProfit:
      params.costVisible && grossProfitCents !== null ? formatCentsToMoney(grossProfitCents) : null,
    grossMarginPct: params.costVisible ? grossMarginPct : null,
    acquiringFeesFactual: formatCentsToMoney(acquiringFeesFactualCents),
    acquiringFeesEstimated: formatCentsToMoney(acquiringFeesEstimatedCents),
    operatingExpenses: formatCentsToMoney(operatingExpensesCents),
    otherIncome: formatCentsToMoney(otherIncomeCents),
    otherExpenses: formatCentsToMoney(otherExpensesCents),
    managementOperatingResult:
      params.costVisible && operatingResultCents !== null
        ? formatCentsToMoney(operatingResultCents)
        : null,
    managementNetResultBeforeTax:
      params.costVisible && netResultBeforeTaxCents !== null
        ? formatCentsToMoney(netResultBeforeTaxCents)
        : null,
    costCoverage: {
      salesCount: params.salesFacts.length,
      fullCostSalesCount,
      partialCostSalesCount,
      missingCostSalesCount,
      revenueWithFullCost: formatCentsToMoney(revenueWithFullCostCents),
      revenueWithUnknownCost: formatCentsToMoney(revenueWithUnknownCostCents),
      fullCostCoveragePct,
      hasIncompleteCost,
    },
    dataBreakdown: {
      erpSalesCount,
      cloudshopSalesCount,
      erpReturnsCount,
      cloudshopReturnsCount,
      managementEntriesCount: params.managementEntries.length,
    },
    byExpenseCategory,
    taxNotice:
      'Управленческий финансовый результат (accounting_scope = management) рассчитан до вычета налогов и не является налоговым регистром (КУДиР/КУД) или бухгалтерской отчётностью РСБУ (BR-057).',
    disclaimer: hasIncompleteCost
      ? `Внимание: по части продаж периода (${partialCostSalesCount + missingCostSalesCount} из ${params.salesFacts.length}) фактическая FIFO-себестоимость отсутствует или неполна (выручка без полной себестоимости: ${formatCentsToMoney(revenueWithUnknownCostCents)} ₽). Неизвестная себестоимость не заменяется вымышленным нулём.`
      : 'Все проведённые продажи периода покрыты фактической FIFO-себестоимостью. Оценочные комиссии эквайринга (estimated_not_accounting) отображаются отдельно от фактических.',
  };
}
