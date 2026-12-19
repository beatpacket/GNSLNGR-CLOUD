import {
  UNMET_DEMAND_ANALOG_OUTCOMES,
  UNMET_DEMAND_CHANNELS,
  UNMET_DEMAND_CHANNEL_LABELS_RU,
  UNMET_DEMAND_DISCLAIMER,
  UNMET_DEMAND_REASON_CODES,
  UNMET_DEMAND_REASON_LABELS_RU,
  type UnmetDemandAnalogOutcome,
  type UnmetDemandChannel,
  type UnmetDemandMetricsSummaryDto,
  type UnmetDemandReasonCode,
  type UnmetDemandStockContextDto,
  type UnmetDemandStockWarehouseDto,
} from '../../../shared/analytics-stage2b46.ts';

export interface RawInventoryBalanceSnapshotRow {
  warehouseId: string;
  warehouseName: string;
  physicalQty: string | null;
  reservedQty: string | null;
  externalSyncStatus: string | null;
}

export interface UnmetDemandMetricSourceRow {
  id: string;
  warehouseId: string | null;
  productId: string | null;
  productName: string | null;
  productSku: string | null;
  productRetailPrice: number | null;
  categoryId: string | null;
  categoryName: string | null;
  freeTextQuery: string | null;
  requestedQty: number | null;
  reasonCode: UnmetDemandReasonCode | null;
  analogOutcome: UnmetDemandAnalogOutcome | null;
  offeredProductId: string | null;
  channel: UnmetDemandChannel | null;
  comment: string | null;
  estimatedUnitPrice: number | null;
}

function roundTo2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundTo3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

export function formatQtyNumber(value: number): string {
  const rounded = roundTo3(value);
  return rounded.toFixed(3);
}

export function isEntryComplete(row: {
  productId: string | null;
  categoryId: string | null;
  freeTextQuery: string | null;
  reasonCode: UnmetDemandReasonCode | null;
  offeredProductId: string | null;
  comment: string | null;
}): boolean {
  return Boolean(
    row.productId ||
      row.categoryId ||
      (row.freeTextQuery && row.freeTextQuery.trim().length > 0) ||
      row.reasonCode ||
      row.offeredProductId ||
      (row.comment && row.comment.trim().length > 0),
  );
}

export function resolveEffectiveUnitPrice(
  estimatedUnitPrice: number | null,
  productRetailPrice: number | null,
): number | null {
  if (
    estimatedUnitPrice !== null &&
    Number.isFinite(estimatedUnitPrice) &&
    estimatedUnitPrice > 0
  ) {
    return roundTo2(estimatedUnitPrice);
  }
  if (
    productRetailPrice !== null &&
    Number.isFinite(productRetailPrice) &&
    productRetailPrice > 0
  ) {
    return roundTo2(productRetailPrice);
  }
  return null;
}

export interface LineLostRevenueResult {
  amountRub: number | null;
  excludedAcceptedAnalog: boolean;
  priced: boolean;
  assumedDefaultQty: boolean;
}

export function computeLineEstimatedLostRevenue(input: {
  analogOutcome: UnmetDemandAnalogOutcome | null;
  requestedQty: number | null;
  effectiveUnitPrice: number | null;
}): LineLostRevenueResult {
  if (input.analogOutcome === 'accepted') {
    return {
      amountRub: null,
      excludedAcceptedAnalog: true,
      priced: false,
      assumedDefaultQty: false,
    };
  }

  if (
    input.effectiveUnitPrice === null ||
    !Number.isFinite(input.effectiveUnitPrice) ||
    input.effectiveUnitPrice <= 0
  ) {
    return {
      amountRub: null,
      excludedAcceptedAnalog: false,
      priced: false,
      assumedDefaultQty: false,
    };
  }

  const hasExplicitPositiveQty =
    input.requestedQty !== null &&
    Number.isFinite(input.requestedQty) &&
    input.requestedQty > 0;
  const qty = hasExplicitPositiveQty ? input.requestedQty! : 1;

  return {
    amountRub: roundTo2(qty * input.effectiveUnitPrice),
    excludedAcceptedAnalog: false,
    priced: true,
    assumedDefaultQty: !hasExplicitPositiveQty,
  };
}

export function buildStockContext(
  rows: readonly RawInventoryBalanceSnapshotRow[],
): UnmetDemandStockContextDto {
  if (rows.length === 0) {
    return {
      totalPhysicalQty: null,
      totalReservedQty: null,
      totalAvailableQty: null,
      syncStatus: 'missing',
      isUnknown: true,
      warehouses: [],
    };
  }

  let hasUnknown = false;
  let hasKnown = false;
  let physicalSum = 0;
  let reservedSum = 0;
  let availableSum = 0;

  const warehouses: UnmetDemandStockWarehouseDto[] = rows.map((row) => {
    const sync = (row.externalSyncStatus ?? 'unknown').trim() || 'unknown';
    if (sync === 'unknown' || row.physicalQty === null || row.reservedQty === null) {
      hasUnknown = true;
      return {
        warehouseId: row.warehouseId,
        warehouseName: row.warehouseName,
        physicalQty: null,
        reservedQty: null,
        availableQty: null,
        syncStatus: sync,
      };
    }

    const physical = Number(row.physicalQty);
    const reserved = Number(row.reservedQty);
    if (!Number.isFinite(physical) || !Number.isFinite(reserved)) {
      hasUnknown = true;
      return {
        warehouseId: row.warehouseId,
        warehouseName: row.warehouseName,
        physicalQty: null,
        reservedQty: null,
        availableQty: null,
        syncStatus: 'unknown',
      };
    }

    hasKnown = true;
    const available = physical - reserved;
    physicalSum += physical;
    reservedSum += reserved;
    availableSum += available;

    return {
      warehouseId: row.warehouseId,
      warehouseName: row.warehouseName,
      physicalQty: formatQtyNumber(physical),
      reservedQty: formatQtyNumber(reserved),
      availableQty: formatQtyNumber(available),
      syncStatus: sync,
    };
  });

  if (hasUnknown) {
    return {
      totalPhysicalQty: null,
      totalReservedQty: null,
      totalAvailableQty: null,
      syncStatus: hasKnown ? 'partial' : 'unknown',
      isUnknown: true,
      warehouses,
    };
  }

  return {
    totalPhysicalQty: formatQtyNumber(physicalSum),
    totalReservedQty: formatQtyNumber(reservedSum),
    totalAvailableQty: formatQtyNumber(availableSum),
    syncStatus: 'synced',
    isUnknown: false,
    warehouses,
  };
}

export function computeUnmetDemandMetrics(
  rows: readonly UnmetDemandMetricSourceRow[],
  stockByProductId: ReadonlyMap<string, UnmetDemandStockContextDto> = new Map(),
): UnmetDemandMetricsSummaryDto {
  const total = rows.length;
  let completeEntriesCount = 0;
  let incompleteEntriesCount = 0;
  let withoutReasonCount = 0;
  let withoutProductCount = 0;
  let withCatalogProductCount = 0;
  let withFreeTextCount = 0;

  let acceptedCount = 0;
  let rejectedCount = 0;
  let notOfferedCount = 0;
  let unknownOutcomeCount = 0;

  let lostRevenueSum = 0;
  let pricedEntriesCount = 0;
  let unpricedEntriesCount = 0;
  let excludedAcceptedAnalogCount = 0;
  let assumedDefaultQtyEntriesCount = 0;

  const reasonCounts = new Map<UnmetDemandReasonCode | null, number>();
  const channelCounts = new Map<UnmetDemandChannel | null, number>();

  const productAgg = new Map<
    string,
    {
      productId: string;
      productName: string;
      sku: string | null;
      categoryName: string | null;
      retailPrice: string | null;
      requestsCount: number;
      totalRequestedQty: number;
      acceptedAnalogCount: number;
      lostRevenueSum: number;
      hasPricedNonAccepted: boolean;
    }
  >();

  const categoryAgg = new Map<
    string,
    {
      categoryId: string;
      categoryName: string;
      requestsCount: number;
      totalRequestedQty: number;
      lostRevenueSum: number;
      hasPricedNonAccepted: boolean;
    }
  >();

  const freeTextAgg = new Map<string, { queryText: string; requestsCount: number }>();

  for (const row of rows) {
    if (isEntryComplete(row)) {
      completeEntriesCount += 1;
    } else {
      incompleteEntriesCount += 1;
    }

    if (!row.reasonCode) {
      withoutReasonCount += 1;
    }
    if (!row.productId) {
      withoutProductCount += 1;
    } else {
      withCatalogProductCount += 1;
    }
    if (row.freeTextQuery && row.freeTextQuery.trim().length > 0) {
      withFreeTextCount += 1;
    }

    if (row.analogOutcome === 'accepted') {
      acceptedCount += 1;
    } else if (row.analogOutcome === 'rejected') {
      rejectedCount += 1;
    } else if (row.analogOutcome === 'not_offered') {
      notOfferedCount += 1;
    } else {
      unknownOutcomeCount += 1;
    }

    const effectivePrice = resolveEffectiveUnitPrice(
      row.estimatedUnitPrice,
      row.productRetailPrice,
    );
    const lineRevenue = computeLineEstimatedLostRevenue({
      analogOutcome: row.analogOutcome,
      requestedQty: row.requestedQty,
      effectiveUnitPrice: effectivePrice,
    });

    if (lineRevenue.excludedAcceptedAnalog) {
      excludedAcceptedAnalogCount += 1;
    } else if (lineRevenue.priced && lineRevenue.amountRub !== null) {
      pricedEntriesCount += 1;
      lostRevenueSum += lineRevenue.amountRub;
      if (lineRevenue.assumedDefaultQty) {
        assumedDefaultQtyEntriesCount += 1;
      }
    } else {
      unpricedEntriesCount += 1;
    }

    reasonCounts.set(row.reasonCode, (reasonCounts.get(row.reasonCode) ?? 0) + 1);
    channelCounts.set(row.channel, (channelCounts.get(row.channel) ?? 0) + 1);

    const qtyForAggregation =
      row.requestedQty !== null && Number.isFinite(row.requestedQty) && row.requestedQty > 0
        ? row.requestedQty
        : 1;

    if (row.productId) {
      const existing = productAgg.get(row.productId);
      const retailPriceStr =
        row.productRetailPrice !== null && row.productRetailPrice > 0
          ? row.productRetailPrice.toFixed(2)
          : null;
      if (!existing) {
        productAgg.set(row.productId, {
          productId: row.productId,
          productName: row.productName ?? 'Товар без названия',
          sku: row.productSku,
          categoryName: row.categoryName,
          retailPrice: retailPriceStr,
          requestsCount: 1,
          totalRequestedQty: roundTo3(qtyForAggregation),
          acceptedAnalogCount: row.analogOutcome === 'accepted' ? 1 : 0,
          lostRevenueSum: lineRevenue.amountRub ?? 0,
          hasPricedNonAccepted: lineRevenue.priced,
        });
      } else {
        existing.requestsCount += 1;
        existing.totalRequestedQty = roundTo3(existing.totalRequestedQty + qtyForAggregation);
        if (row.analogOutcome === 'accepted') {
          existing.acceptedAnalogCount += 1;
        }
        if (lineRevenue.priced && lineRevenue.amountRub !== null) {
          existing.lostRevenueSum = roundTo2(existing.lostRevenueSum + lineRevenue.amountRub);
          existing.hasPricedNonAccepted = true;
        }
      }
    }

    if (row.categoryId) {
      const existing = categoryAgg.get(row.categoryId);
      if (!existing) {
        categoryAgg.set(row.categoryId, {
          categoryId: row.categoryId,
          categoryName: row.categoryName ?? 'Без названия',
          requestsCount: 1,
          totalRequestedQty: roundTo3(qtyForAggregation),
          lostRevenueSum: lineRevenue.amountRub ?? 0,
          hasPricedNonAccepted: lineRevenue.priced,
        });
      } else {
        existing.requestsCount += 1;
        existing.totalRequestedQty = roundTo3(existing.totalRequestedQty + qtyForAggregation);
        if (lineRevenue.priced && lineRevenue.amountRub !== null) {
          existing.lostRevenueSum = roundTo2(existing.lostRevenueSum + lineRevenue.amountRub);
          existing.hasPricedNonAccepted = true;
        }
      }
    }

    if (!row.productId && row.freeTextQuery && row.freeTextQuery.trim().length > 0) {
      const normalizedKey = row.freeTextQuery.trim().toLowerCase();
      const existing = freeTextAgg.get(normalizedKey);
      if (!existing) {
        freeTextAgg.set(normalizedKey, {
          queryText: row.freeTextQuery.trim(),
          requestsCount: 1,
        });
      } else {
        existing.requestsCount += 1;
      }
    }
  }

  const decidedCount = acceptedCount + rejectedCount;
  const acceptanceRatePct =
    decidedCount > 0 ? roundTo2((acceptedCount / decidedCount) * 100) : null;

  const nonAcceptedTotal = pricedEntriesCount + unpricedEntriesCount;
  const coveragePct =
    nonAcceptedTotal > 0 ? roundTo2((pricedEntriesCount / nonAcceptedTotal) * 100) : null;

  let estimatedAmountRub: number | null;
  if (total === 0) {
    estimatedAmountRub = 0;
  } else if (pricedEntriesCount > 0) {
    estimatedAmountRub = roundTo2(lostRevenueSum);
  } else if (nonAcceptedTotal === 0 && excludedAcceptedAnalogCount > 0) {
    estimatedAmountRub = 0;
  } else {
    estimatedAmountRub = null;
  }

  const reasonKeys: Array<UnmetDemandReasonCode | null> = [...UNMET_DEMAND_REASON_CODES, null];
  const reasonDistribution = reasonKeys
    .map((code) => {
      const count = reasonCounts.get(code) ?? 0;
      return {
        reasonCode: code,
        label: code ? UNMET_DEMAND_REASON_LABELS_RU[code] : 'Причина не указана',
        count,
        sharePct: total > 0 ? roundTo2((count / total) * 100) : 0,
      };
    })
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count);

  const channelKeys: Array<UnmetDemandChannel | null> = [...UNMET_DEMAND_CHANNELS, null];
  const channelDistribution = channelKeys
    .map((ch) => {
      const count = channelCounts.get(ch) ?? 0;
      return {
        channel: ch,
        label: ch ? UNMET_DEMAND_CHANNEL_LABELS_RU[ch] : 'Канал не указан',
        count,
        sharePct: total > 0 ? roundTo2((count / total) * 100) : 0,
      };
    })
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count);

  const topProducts = [...productAgg.values()]
    .sort((a, b) => {
      if (b.requestsCount !== a.requestsCount) return b.requestsCount - a.requestsCount;
      return b.lostRevenueSum - a.lostRevenueSum;
    })
    .slice(0, 10)
    .map((item) => ({
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      categoryName: item.categoryName,
      retailPrice: item.retailPrice,
      requestsCount: item.requestsCount,
      totalRequestedQty: item.totalRequestedQty,
      acceptedAnalogCount: item.acceptedAnalogCount,
      estimatedLostRevenueRub: item.hasPricedNonAccepted
        ? roundTo2(item.lostRevenueSum)
        : item.acceptedAnalogCount === item.requestsCount
          ? 0
          : null,
      stock:
        stockByProductId.get(item.productId) ??
        buildStockContext([]),
    }));

  const topCategories = [...categoryAgg.values()]
    .sort((a, b) => {
      if (b.requestsCount !== a.requestsCount) return b.requestsCount - a.requestsCount;
      return b.lostRevenueSum - a.lostRevenueSum;
    })
    .slice(0, 10)
    .map((item) => ({
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      requestsCount: item.requestsCount,
      totalRequestedQty: item.totalRequestedQty,
      estimatedLostRevenueRub: item.hasPricedNonAccepted ? roundTo2(item.lostRevenueSum) : null,
    }));

  const topFreeTextQueries = [...freeTextAgg.values()]
    .sort((a, b) => b.requestsCount - a.requestsCount)
    .slice(0, 10);

  return {
    unmetRequestsCount: {
      total,
      completeEntriesCount,
      incompleteEntriesCount,
      withoutReasonCount,
      withoutProductCount,
      withCatalogProductCount,
      withFreeTextCount,
    },
    analogAcceptanceRate: {
      acceptanceRatePct,
      acceptedCount,
      rejectedCount,
      decidedCount,
      notOfferedCount,
      unknownOutcomeCount,
    },
    estimatedLostRevenue: {
      amountRub: estimatedAmountRub,
      tag: 'estimated_not_revenue',
      disclaimer: UNMET_DEMAND_DISCLAIMER,
      pricedEntriesCount,
      unpricedEntriesCount,
      excludedAcceptedAnalogCount,
      assumedDefaultQtyEntriesCount,
      coveragePct,
    },
    reasonDistribution,
    channelDistribution,
    topProducts,
    topCategories,
    topFreeTextQueries,
  };
}

export { UNMET_DEMAND_ANALOG_OUTCOMES };
