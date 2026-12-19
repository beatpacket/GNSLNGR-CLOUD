import {
  DEFAULT_STOCK_HEALTH_THRESHOLDS,
  MOS_DAYS_DIVISOR,
  type StockHealthReasonCode,
  type StockHealthStatus,
  type StockHealthThresholds,
} from '../../../shared/analytics-stage2b43.ts';
import type { StrategicRole } from '../../../shared/analytics-stage2b42.ts';

export type StockSyncStatus =
  | 'ok'
  | 'unknown'
  | 'negative'
  | 'physical_vs_ledger_mismatch'
  | 'multi_warehouse_incomplete'
  | 'missing_balance'
  | 'partial_gap';

export interface WarehouseBalanceInput {
  warehouseId: string;
  externalSyncStatus: string;
  physicalQty: number;
  reservedQty: number;
  hasOpenPhysicalVsLedgerMismatch: boolean;
}

export interface AggregatedBalanceResult {
  stockSyncStatus: StockSyncStatus;
  physicalQty: number | null;
  reservedQty: number | null;
  availableQty: number | null;
  warehousesCount: number;
  problematicWarehousesCount: number;
}

/**
 * Aggregates SKU x warehouse balances strictly without double-counting and
 * never returning an incomplete sum as a reliable total when any warehouse has
 * unknown stock, negative balance, or open physical_vs_ledger_mismatch.
 */
export function aggregateMultiWarehouseBalances(
  balances: WarehouseBalanceInput[],
): AggregatedBalanceResult {
  if (balances.length === 0) {
    return {
      stockSyncStatus: 'missing_balance',
      physicalQty: null,
      reservedQty: null,
      availableQty: null,
      warehousesCount: 0,
      problematicWarehousesCount: 0,
    };
  }

  let hasUnknown = false;
  let hasNegative = false;
  let hasMismatch = false;
  let problematicCount = 0;

  let sumPhysical = 0;
  let sumReserved = 0;

  for (const b of balances) {
    const isUnknown = b.externalSyncStatus !== 'ok';
    const isNeg = b.externalSyncStatus === 'ok' && b.physicalQty < 0;
    const isMismatch = b.hasOpenPhysicalVsLedgerMismatch;

    if (isUnknown || isNeg || isMismatch) {
      problematicCount += 1;
      if (isUnknown) hasUnknown = true;
      if (isNeg) hasNegative = true;
      if (isMismatch) hasMismatch = true;
    }

    sumPhysical += b.physicalQty;
    sumReserved += b.reservedQty;
  }

  if (problematicCount > 0) {
    if (balances.length > 1) {
      return {
        stockSyncStatus: 'multi_warehouse_incomplete',
        physicalQty: null,
        reservedQty: null,
        availableQty: null,
        warehousesCount: balances.length,
        problematicWarehousesCount: problematicCount,
      };
    }

    // Single-warehouse exact diagnostic code.
    const status: StockSyncStatus = hasUnknown
      ? 'unknown'
      : hasNegative
        ? 'negative'
        : hasMismatch
          ? 'physical_vs_ledger_mismatch'
          : 'unknown';

    return {
      stockSyncStatus: status,
      physicalQty: hasUnknown ? null : round(sumPhysical, 3),
      reservedQty: hasUnknown ? null : round(sumReserved, 3),
      availableQty: hasUnknown ? null : round(sumPhysical - sumReserved, 3),
      warehousesCount: 1,
      problematicWarehousesCount: 1,
    };
  }

  const physicalQty = round(sumPhysical, 3);
  const reservedQty = round(sumReserved, 3);
  return {
    stockSyncStatus: 'ok',
    physicalQty,
    reservedQty,
    availableQty: round(physicalQty - reservedQty, 3),
    warehousesCount: balances.length,
    problematicWarehousesCount: 0,
  };
}

export interface CoverageMetricsInput {
  stockSyncStatus: StockSyncStatus;
  availableQty: number | null;
  inStockDays: number | null;
  oosDays: number | null;
  unknownStockDays: number;
  netQtyInConfirmedInStockDays: number;
  sumConfirmedStockQtyDays: number;
  minInStockDaysForAds: number;
}

export interface CoverageMetricsResult {
  inStockRatio: number | null;
  adsOos: number | null;
  avgConfirmedStock: number | null;
  daysOfStockLeft: number | null;
  monthsOfStockCoverage: number | null;
  turnoverDays: number | null;
}

function round(val: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

/**
 * Computes OOS-aware demand velocity and coverage strictly obeying NULL discipline:
 * - Unknown stock days count as NEITHER in-stock NOR OOS.
 * - Confirmed OOS days with zero sales do NOT reduce ADS_oos.
 * - ADS_oos = 0 or insufficient confirmed in-stock days => DOC/MOS/turnoverDays = NULL (never Infinity or 0).
 */
export function computeOosAndCoverageMetrics(input: CoverageMetricsInput): CoverageMetricsResult {
  const inStock = input.inStockDays;
  const oos = input.oosDays;

  const confirmedTotalDays =
    inStock !== null && oos !== null ? Math.max(0, inStock + oos) : null;

  const inStockRatio =
    confirmedTotalDays !== null && confirmedTotalDays > 0 && inStock !== null
      ? round(Math.min(1, Math.max(0, inStock / confirmedTotalDays)), 4)
      : null;

  const hasEnoughInStockDays =
    inStock !== null && inStock >= input.minInStockDaysForAds;

  const adsOos =
    hasEnoughInStockDays && inStock !== null && inStock > 0
      ? round(Math.max(0, input.netQtyInConfirmedInStockDays) / inStock, 4)
      : null;

  const avgConfirmedStock =
    confirmedTotalDays !== null && confirmedTotalDays >= input.minInStockDaysForAds
      ? round(Math.max(0, input.sumConfirmedStockQtyDays) / confirmedTotalDays, 3)
      : null;

  const stockReliable = input.stockSyncStatus === 'ok' || input.stockSyncStatus === 'partial_gap';

  const daysOfStockLeft =
    stockReliable &&
    input.availableQty !== null &&
    input.availableQty >= 0 &&
    adsOos !== null &&
    adsOos > 0
      ? round(input.availableQty / adsOos, 2)
      : null;

  const monthsOfStockCoverage =
    daysOfStockLeft !== null ? round(daysOfStockLeft / MOS_DAYS_DIVISOR, 2) : null;

  const netSoldPos = Math.max(0, input.netQtyInConfirmedInStockDays);
  const turnoverDays =
    avgConfirmedStock !== null &&
    confirmedTotalDays !== null &&
    confirmedTotalDays >= input.minInStockDaysForAds &&
    netSoldPos > 0
      ? round((avgConfirmedStock * confirmedTotalDays) / netSoldPos, 2)
      : null;

  return {
    inStockRatio,
    adsOos,
    avgConfirmedStock,
    daysOfStockLeft,
    monthsOfStockCoverage,
    turnoverDays,
  };
}

export interface StockHealthClassificationInput {
  stockSyncStatus: StockSyncStatus;
  physicalQty: number | null;
  availableQty: number | null;
  sold180dQty: number;
  sold365dQty: number;
  activeMonths12m: number;
  adsOos: number | null;
  doc: number | null;
  mos: number | null;
  daysWithoutSales: number | null;
  daysWithoutMovements: number | null;
  daysSinceLastInflow: number | null;
  strategicRole: StrategicRole;
  isProtectedRole: boolean;
  hasActiveUnmetDemand?: boolean;
  hasMovementChainGap?: boolean;
  unitPurchasePrice?: number | null;
  unitRetailPrice?: number | null;
  thresholds?: StockHealthThresholds;
}

export interface StockHealthClassificationResult {
  stockHealth: StockHealthStatus;
  reasonCode: StockHealthReasonCode;
  isNewArrivalProtected: boolean;
  details: Record<string, unknown>;
}

/**
 * Canonical 8-step priority classifier aligned strictly with docs/07_ANALYTICS.md
 * Section 10.1, Section 17.2 Block 5, BR-066, and decision D-04 (Profile A).
 * Returns exactly one of the 7 canonical BR-066 statuses.
 */
export function classifyStockHealth(
  input: StockHealthClassificationInput,
): StockHealthClassificationResult {
  const t = input.thresholds ?? DEFAULT_STOCK_HEALTH_THRESHOLDS;
  const highUnitPrice =
    (input.unitPurchasePrice !== null &&
      input.unitPurchasePrice !== undefined &&
      input.unitPurchasePrice >= 15000) ||
    (input.unitRetailPrice !== null &&
      input.unitRetailPrice !== undefined &&
      input.unitRetailPrice >= 20000);

  const baseContext = {
    profile: t.profile,
    strategicRole: input.strategicRole,
    isProtectedRole: input.isProtectedRole,
    hasMovementChainGap: Boolean(input.hasMovementChainGap),
    highUnitPrice,
    unitPurchasePrice: input.unitPurchasePrice ?? null,
    unitRetailPrice: input.unitRetailPrice ?? null,
    diagnosticOnly: true,
    autoActionAllowed: false,
  };

  // Step 1: insufficient_data
  if (
    input.stockSyncStatus === 'unknown' ||
    input.stockSyncStatus === 'negative' ||
    input.stockSyncStatus === 'physical_vs_ledger_mismatch' ||
    input.stockSyncStatus === 'multi_warehouse_incomplete' ||
    input.stockSyncStatus === 'missing_balance' ||
    input.physicalQty === null ||
    input.availableQty === null
  ) {
    const reasonCode: StockHealthReasonCode =
      input.stockSyncStatus === 'negative'
        ? 'negative_balance'
        : input.stockSyncStatus === 'physical_vs_ledger_mismatch'
          ? 'physical_vs_ledger_mismatch'
          : input.stockSyncStatus === 'multi_warehouse_incomplete'
            ? 'multi_warehouse_incomplete'
            : input.stockSyncStatus === 'missing_balance'
              ? 'missing_balance'
              : 'stock_unknown';

    const messageMap: Record<string, string> = {
      stock_unknown: 'Текущий остаток неизвестен (external_sync_status != ok). Не приравнивается к нулю.',
      negative_balance: 'Отрицательный текущий остаток. Требуется инвентаризация; расчётное исправление запрещено.',
      physical_vs_ledger_mismatch: 'Открыто расхождение physical_vs_ledger_mismatch. Требуется разбор перед оценкой запаса.',
      multi_warehouse_incomplete: 'Данные по одному или нескольким складам неполны/недостоверны; агрегированный остаток скрыт.',
      missing_balance: 'Отсутствует запись баланса по складу.',
    };

    return {
      stockHealth: 'insufficient_data',
      reasonCode,
      isNewArrivalProtected: false,
      details: {
        ...baseContext,
        priorityStep: 1,
        explanation: messageMap[reasonCode],
      },
    };
  }

  const physicalQty = input.physicalQty;
  const availableQty = input.availableQty;
  const hasRecentDemand =
    input.sold180dQty > 0 ||
    (input.adsOos !== null && input.adsOos > 0) ||
    Boolean(input.hasActiveUnmetDemand);

  // Step 2: deficit
  if (
    hasRecentDemand &&
    (availableQty <= 0 || (input.doc !== null && input.doc <= t.deficitDocDays))
  ) {
    const isOos = availableQty <= 0;
    return {
      stockHealth: 'deficit',
      reasonCode: isOos ? 'oos_recent_demand_180d' : 'critical_doc_le_14d',
      isNewArrivalProtected: false,
      details: {
        ...baseContext,
        priorityStep: 2,
        thresholdDeficitDocDays: t.deficitDocDays,
        thresholdSalesWindowDays: t.deficitSalesWindowDays,
        sold180dQty: input.sold180dQty,
        doc: input.doc,
        availableQty,
        explanation: isOos
          ? `Подтверждённый спрос за ${t.deficitSalesWindowDays} дн. при доступном остатке <= 0.`
          : `Покрытие запасом DOC = ${input.doc} дн. <= порога ${t.deficitDocDays} дн.`,
      },
    };
  }

  // Step 3: low
  if (
    availableQty > 0 &&
    input.adsOos !== null &&
    input.adsOos > 0 &&
    input.doc !== null &&
    input.doc > t.deficitDocDays &&
    input.doc <= t.lowDocDays
  ) {
    return {
      stockHealth: 'low',
      reasonCode: 'low_doc_le_45d',
      isNewArrivalProtected: false,
      details: {
        ...baseContext,
        priorityStep: 3,
        thresholdDeficitDocDays: t.deficitDocDays,
        thresholdLowDocDays: t.lowDocDays,
        doc: input.doc,
        mos: input.mos,
        explanation: `Покрытие запасом DOC = ${input.doc} дн. находится в диапазоне (${t.deficitDocDays}..${t.lowDocDays}] дн.`,
      },
    };
  }

  // Step 4: New arrival protection rule -> optimal (NOT an 8th status!)
  if (
    physicalQty > 0 &&
    input.daysSinceLastInflow !== null &&
    input.daysSinceLastInflow >= 0 &&
    input.daysSinceLastInflow <= t.newArrivalDays
  ) {
    return {
      stockHealth: 'optimal',
      reasonCode: 'new_arrival_protected',
      isNewArrivalProtected: true,
      details: {
        ...baseContext,
        priorityStep: 4,
        thresholdNewArrivalDays: t.newArrivalDays,
        daysSinceLastInflow: input.daysSinceLastInflow,
        explanation: `Защита новинки: последнее подтверждённое поступление ${input.daysSinceLastInflow} дн. назад (<= ${t.newArrivalDays} дн.). Исключено из dead_stock/slow_moving.`,
      },
    };
  }

  // Step 5: dead_stock (confirmed prolonged absence of BOTH sales AND movements while in stock)
  const noSaleMeetsDead =
    input.daysWithoutSales !== null
      ? input.daysWithoutSales >= t.deadNoSaleDays
      : input.daysSinceLastInflow !== null && input.daysSinceLastInflow >= t.deadNoSaleDays;
  const noMoveMeetsDead =
    input.daysWithoutMovements !== null && input.daysWithoutMovements >= t.deadNoMoveDays;

  if (physicalQty > 0 && noSaleMeetsDead && noMoveMeetsDead) {
    return {
      stockHealth: 'dead_stock',
      reasonCode: 'dead_no_sale_365d_no_move_180d',
      isNewArrivalProtected: false,
      details: {
        ...baseContext,
        priorityStep: 5,
        thresholdDeadNoSaleDays: t.deadNoSaleDays,
        thresholdDeadNoMoveDays: t.deadNoMoveDays,
        daysWithoutSales: input.daysWithoutSales,
        daysWithoutMovements: input.daysWithoutMovements,
        protectedRoleNotice: input.isProtectedRole
          ? 'Позиция имеет защищённую стратегическую роль — автоматический вывод из ассортимента запрещён.'
          : null,
        explanation: `Остаток в наличии при отсутствии продаж >= ${t.deadNoSaleDays} дн. и движений >= ${t.deadNoMoveDays} дн. Требуется экспертная проверка, не авто-списание.`,
      },
    };
  }

  // Step 6: slow_moving (distinct from dead_stock and excess)
  if (
    physicalQty > 0 &&
    ((input.daysWithoutSales !== null && input.daysWithoutSales >= t.slowNoSaleDays) ||
      (input.activeMonths12m <= 2 && (input.doc === null || input.doc > t.excessDocDays)))
  ) {
    const byNoSale =
      input.daysWithoutSales !== null && input.daysWithoutSales >= t.slowNoSaleDays;
    return {
      stockHealth: 'slow_moving',
      reasonCode: byNoSale ? 'slow_no_sale_180d' : 'slow_rare_demand',
      isNewArrivalProtected: false,
      details: {
        ...baseContext,
        priorityStep: 6,
        thresholdSlowNoSaleDays: t.slowNoSaleDays,
        daysWithoutSales: input.daysWithoutSales,
        activeMonths12m: input.activeMonths12m,
        doc: input.doc,
        explanation: byNoSale
          ? `Нет продаж ${input.daysWithoutSales} дн. (>= ${t.slowNoSaleDays} дн.), но не попадает в dead_stock (движение было недавно либо менее ${t.deadNoSaleDays} дн. без продаж).`
          : `Редкий спрос (${input.activeMonths12m} активных мес. из 12) при наличии остатка.`,
      },
    };
  }

  // Step 7: excess (confirmed live demand + high coverage)
  if (
    physicalQty > 0 &&
    input.activeMonths12m >= t.minActiveMonthsForExcess &&
    input.doc !== null &&
    input.doc > t.excessDocDays
  ) {
    return {
      stockHealth: 'excess',
      reasonCode: 'excess_doc_gt_270d',
      isNewArrivalProtected: false,
      details: {
        ...baseContext,
        priorityStep: 7,
        thresholdExcessDocDays: t.excessDocDays,
        minActiveMonthsForExcess: t.minActiveMonthsForExcess,
        activeMonths12m: input.activeMonths12m,
        doc: input.doc,
        mos: input.mos,
        explanation: `Живой спрос (${input.activeMonths12m} мес.), но покрытие DOC = ${input.doc} дн. (MOS = ${input.mos}) превышает порог ${t.excessDocDays} дн.`,
      },
    };
  }

  // Step 8: optimal (balanced stock OR passive zero-stock diagnostic sub-flag)
  if (physicalQty <= 0) {
    const isWatch6to12m = input.sold365dQty > 0;
    return {
      stockHealth: 'optimal',
      reasonCode: isWatch6to12m ? 'oos_6_12m_watch' : 'zero_stock_no_recent_demand',
      isNewArrivalProtected: false,
      details: {
        ...baseContext,
        priorityStep: 8,
        sold180dQty: input.sold180dQty,
        sold365dQty: input.sold365dQty,
        explanation: isWatch6to12m
          ? 'Нулевой остаток; продаж не было 180 дн., но были в окне 6–12 мес. (режим наблюдения oos_6_12m_watch).'
          : 'Нулевой остаток без недавнего спроса за 180 дн.',
      },
    };
  }

  return {
    stockHealth: 'optimal',
    reasonCode: 'balanced_stock',
    isNewArrivalProtected: false,
    details: {
      ...baseContext,
      priorityStep: 8,
      doc: input.doc,
      mos: input.mos,
      explanation: 'Сбалансированный подтверждённый остаток в пределах порогов Профиля A.',
    },
  };
}
