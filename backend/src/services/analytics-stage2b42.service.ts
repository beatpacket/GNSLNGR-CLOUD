import type { AnalyticsCalcRunDto, AnalyticsReliabilityStatus } from '../../../shared/analytics.ts';
import {
  BASKET_COMPATIBILITY_DISCLAIMER,
  BASKET_RELATION_NATURE,
  type AnalyticsAssortmentQuery,
  type AnalyticsAssortmentResponse,
  type AnalyticsBasketPairsQuery,
  type AnalyticsBasketPairsResponse,
  type AnalyticsBasketSummaryResponse,
  type AnalyticsEnvelopeMeta,
  type AnalyticsSalesSummaryQuery,
  type AnalyticsSalesSummaryResponse,
  type AnalyticsSalesTimeseriesQuery,
  type AnalyticsSalesTimeseriesResponse,
  type AnalyticsStage2b42RecalculateBody,
  type AnalyticsStage2b42RecalculateResponse,
  type ProductStrategicRoleHistoryItemDto,
  type UpdateStrategicRoleBody,
  type UpdateStrategicRoleResponse,
} from '../../../shared/analytics-stage2b42.ts';
import {
  STOCK_HEALTH_DISCLAIMER,
  type AnalyticsInventoryHealthQuery,
  type AnalyticsInventoryHealthResponse,
} from '../../../shared/analytics-stage2b43.ts';
import {
  INVENTORY_ECONOMICS_DISCLAIMER,
  MARGIN_DISCLAIMER,
  RFM_PARTIAL_HISTORY_DISCLAIMER,
  type AnalyticsInventoryEconomicsResponse,
  type AnalyticsMarginQuery,
  type AnalyticsMarginResponse,
  type AnalyticsRfmCustomersQuery,
  type AnalyticsRfmCustomersResponse,
  type AnalyticsRfmSummaryResponse,
  type MarginOverlapValidationDto,
} from '../../../shared/analytics-stage2b44.ts';
import {
  FORECAST_DISCLAIMER,
  type AnalyticsForecastsQuery,
  type AnalyticsForecastsResponse,
  type AnalyticsRecommendationsQuery,
  type AnalyticsRecommendationsResponse,
  type ForecastModelOverrideBody,
  type ForecastModelOverrideResponse,
  type LeadTimeScenarioDays,
  type RecommendationFeedbackBody,
  type RecommendationFeedbackDto,
} from '../../../shared/analytics-stage2b45.ts';
import type { PermissionCode } from '../../../shared/rbac.ts';
import {
  createQueuedFamilyCalcRunAndJob,
  getLatestPublishedCalcRun,
  getPreviousPeriodRange,
  listProductStrategicRoleHistory,
  queryAssortmentOverviewAndList,
  queryBasketPairsList,
  queryBasketSummaryStats,
  querySalesTimeseries,
  querySalesTotalsForRange,
  updateProductStrategicRoleTx,
} from '../repositories/analytics-stage2b42.repository.ts';
import {
  loadStockHealthConfig,
  queryInventoryHealthOverviewAndList,
} from '../repositories/analytics-stage2b43.repository.ts';
import {
  loadMarginConfig,
  queryInventoryEconomicsReport,
  queryMarginReport,
  queryRfmCustomersList,
  queryRfmSummaryFromRun,
} from '../repositories/analytics-stage2b44.repository.ts';
import {
  createForecastModelOverride,
  createRecommendationFeedback,
  listRecommendationFeedback,
  loadForecastConfig,
  queryForecastsList,
  queryRecommendationsList,
} from '../repositories/analytics-stage2b45.repository.ts';
import { writeAuditLog } from '../repositories/audit.repository.ts';
import { AppError } from './auth.service.ts';

function buildUiBadge(status: AnalyticsReliabilityStatus): string {
  if (status === 'reliable') return 'Надёжные данные';
  if (status === 'partial_history') return 'Частичная история';
  return 'Недостаточно данных';
}

function buildMeta(run: AnalyticsCalcRunDto): AnalyticsEnvelopeMeta {
  return {
    calcRunId: run.id,
    formulaVersion: run.formulaVersion,
    windowStart: run.windowStart,
    windowEnd: run.windowEnd,
    reliabilityStatus: run.reliabilityStatus,
    uiBadge: buildUiBadge(run.reliabilityStatus),
    limitationsNote: run.limitationsNote,
    publishedAt: run.publishedAt,
  };
}

function formatPctDelta(current: number, prev: number): string | null {
  if (prev === 0) return null;
  return (((current - prev) / Math.abs(prev)) * 100).toFixed(2);
}

export async function getAnalyticsSalesSummary(
  query: AnalyticsSalesSummaryQuery,
): Promise<AnalyticsSalesSummaryResponse> {
  const run = await getLatestPublishedCalcRun('daily_sales');
  if (!run || !run.windowStart || !run.windowEnd) {
    throw new AppError(
      404,
      'ANALYTICS_RUN_NOT_FOUND',
      'Опубликованный расчёт daily_sales ещё не готов. Запустите пересчёт аналитики.',
    );
  }
  const from = query.from ?? run.windowStart;
  const to = query.to ?? run.windowEnd;
  const totals = await querySalesTotalsForRange({
    dailyRunId: run.id,
    from,
    to,
    warehouseId: query.warehouseId,
    channel: query.channel,
  });

  let previousPeriod: AnalyticsSalesSummaryResponse['previousPeriod'] = null;
  if (query.comparePrevious) {
    const prevRange = getPreviousPeriodRange(from, to);
    const prevTotals = await querySalesTotalsForRange({
      dailyRunId: run.id,
      from: prevRange.from,
      to: prevRange.to,
      warehouseId: query.warehouseId,
      channel: query.channel,
    });
    const curRev = Number(totals.netRevenue);
    const prevRev = Number(prevTotals.netRevenue);
    const curAvg = totals.avgCheck !== null ? Number(totals.avgCheck) : null;
    const prevAvg = prevTotals.avgCheck !== null ? Number(prevTotals.avgCheck) : null;

    previousPeriod = {
      from: prevRange.from,
      to: prevRange.to,
      totals: prevTotals,
      deltas: {
        netRevenueAbs: (curRev - prevRev).toFixed(2),
        netRevenuePct: formatPctDelta(curRev, prevRev),
        checksCountAbs: totals.checksCount - prevTotals.checksCount,
        checksCountPct: formatPctDelta(totals.checksCount, prevTotals.checksCount),
        avgCheckAbs: curAvg !== null && prevAvg !== null ? (curAvg - prevAvg).toFixed(2) : null,
        avgCheckPct: curAvg !== null && prevAvg !== null ? formatPctDelta(curAvg, prevAvg) : null,
      },
    };
  }

  return {
    meta: buildMeta(run),
    applied: {
      from,
      to,
      warehouseId: query.warehouseId ?? null,
      channel: query.channel ?? null,
      comparePrevious: query.comparePrevious,
    },
    totals,
    previousPeriod,
  };
}

export async function getAnalyticsSalesTimeseries(
  query: AnalyticsSalesTimeseriesQuery,
): Promise<AnalyticsSalesTimeseriesResponse> {
  const run = await getLatestPublishedCalcRun('daily_sales');
  if (!run || !run.windowStart || !run.windowEnd) {
    throw new AppError(
      404,
      'ANALYTICS_RUN_NOT_FOUND',
      'Опубликованный расчёт daily_sales ещё не готов. Запустите пересчёт аналитики.',
    );
  }
  const from = query.from ?? run.windowStart;
  const to = query.to ?? run.windowEnd;
  const points = await querySalesTimeseries({
    dailyRunId: run.id,
    query,
    from,
    to,
  });

  return {
    meta: buildMeta(run),
    applied: {
      from,
      to,
      warehouseId: query.warehouseId ?? null,
      channel: query.channel ?? null,
      bucket: query.bucket,
    },
    points,
  };
}

export async function getAnalyticsAssortment(
  query: AnalyticsAssortmentQuery,
): Promise<AnalyticsAssortmentResponse> {
  const run = await getLatestPublishedCalcRun('abc_xyz');
  if (!run) {
    throw new AppError(
      404,
      'ASSORTMENT_RUN_NOT_FOUND',
      'Опубликованный расчёт ассортимента (abc_xyz) ещё не готов. Запустите POST /api/analytics/assortment/recalculate.',
    );
  }

  const { summary, items, total } = await queryAssortmentOverviewAndList({
    calcRunId: run.id,
    query,
  });

  return {
    meta: buildMeta(run),
    summary,
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / query.pageSize) : 0,
    },
    applied: {
      abc: query.abc ?? null,
      xyz: query.xyz ?? null,
      demandPattern: query.demandPattern ?? null,
      demandSegment: query.demandSegment ?? null,
      strategicRole: query.strategicRole ?? null,
      categoryId: query.categoryId ?? null,
      search: query.search ?? null,
      includeExcluded: query.includeExcluded,
      includeArchived: query.includeArchived,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}

export async function requestAssortmentRecalculation(params: {
  body: AnalyticsStage2b42RecalculateBody;
  actorUserId: string;
  requestId?: string;
}): Promise<AnalyticsStage2b42RecalculateResponse> {
  const result = await createQueuedFamilyCalcRunAndJob({
    metricFamily: 'abc_xyz',
    windowStart: params.body.windowStart ?? null,
    windowEnd: params.body.windowEnd ?? null,
    requestedByUserId: params.actorUserId,
    reason: params.body.reason,
  });

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: result.deduplicated
      ? 'analytics.assortment_recalculate_deduplicated'
      : 'analytics.assortment_recalculate_requested',
    entityType: 'analytics_calc_run',
    entityId: result.run.id,
    newValues: {
      jobId: result.jobId,
      deduplicated: result.deduplicated,
      windowStart: params.body.windowStart ?? null,
      windowEnd: params.body.windowEnd ?? null,
      reason: params.body.reason ?? null,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return result;
}

export async function getAnalyticsBasketSummary(): Promise<AnalyticsBasketSummaryResponse> {
  const run = await getLatestPublishedCalcRun('product_relations');
  if (!run) {
    throw new AppError(
      404,
      'BASKET_RUN_NOT_FOUND',
      'Опубликованный расчёт совместных покупок ещё не готов. Запустите POST /api/analytics/basket/recalculate.',
    );
  }
  const pairStats = await queryBasketSummaryStats(run.id);
  const totalCleanChecks = Number(run.paramsSnapshot['totalCleanChecks'] ?? 0);
  const totalMultiItemChecks = Number(run.paramsSnapshot['totalMultiItemChecks'] ?? 0);
  const multiShare =
    totalCleanChecks > 0 ? ((totalMultiItemChecks / totalCleanChecks) * 100).toFixed(2) : '0.00';

  return {
    meta: buildMeta(run),
    compatibilityDisclaimer: BASKET_COMPATIBILITY_DISCLAIMER,
    relationNature: BASKET_RELATION_NATURE,
    stats: {
      totalCleanChecks,
      totalMultiItemChecks,
      multiItemChecksSharePct: multiShare,
      ...pairStats,
    },
  };
}

export async function getAnalyticsBasketPairs(
  query: AnalyticsBasketPairsQuery,
): Promise<AnalyticsBasketPairsResponse> {
  const run = await getLatestPublishedCalcRun('product_relations');
  if (!run) {
    throw new AppError(
      404,
      'BASKET_RUN_NOT_FOUND',
      'Опубликованный расчёт совместных покупок ещё не готов. Запустите POST /api/analytics/basket/recalculate.',
    );
  }
  const { items, total } = await queryBasketPairsList({
    calcRunId: run.id,
    query,
  });

  return {
    meta: buildMeta(run),
    compatibilityDisclaimer: BASKET_COMPATIBILITY_DISCLAIMER,
    relationNature: BASKET_RELATION_NATURE,
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / query.pageSize) : 0,
    },
    applied: {
      anchorProductId: query.anchorProductId ?? null,
      anchorCategoryId: query.anchorCategoryId ?? null,
      preset: query.preset ?? null,
      minCoChecks: query.minCoChecks ?? null,
      minLift: query.minLift ?? null,
      companionOos: query.companionOos ?? null,
      hideLowSupport: query.hideLowSupport,
      search: query.search ?? null,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}

export async function requestBasketRecalculation(params: {
  body: AnalyticsStage2b42RecalculateBody;
  actorUserId: string;
  requestId?: string;
}): Promise<AnalyticsStage2b42RecalculateResponse> {
  const result = await createQueuedFamilyCalcRunAndJob({
    metricFamily: 'product_relations',
    windowStart: params.body.windowStart ?? null,
    windowEnd: params.body.windowEnd ?? null,
    requestedByUserId: params.actorUserId,
    reason: params.body.reason,
  });

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: result.deduplicated
      ? 'analytics.basket_recalculate_deduplicated'
      : 'analytics.basket_recalculate_requested',
    entityType: 'analytics_calc_run',
    entityId: result.run.id,
    newValues: {
      jobId: result.jobId,
      deduplicated: result.deduplicated,
      windowStart: params.body.windowStart ?? null,
      windowEnd: params.body.windowEnd ?? null,
      reason: params.body.reason ?? null,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return result;
}

export async function updateProductStrategicRole(params: {
  productId: string;
  body: UpdateStrategicRoleBody;
  actorUserId: string;
  requestId?: string;
}): Promise<UpdateStrategicRoleResponse> {
  const result = await updateProductStrategicRoleTx({
    productId: params.productId,
    newRole: params.body.newRole,
    changeSource: params.body.changeSource,
    suggestedRole: params.body.suggestedRole ?? null,
    reasonCode: params.body.reasonCode,
    comment: params.body.comment ?? null,
    actorUserId: params.actorUserId,
  });

  if (!result.found || !result.historyEntry || !result.oldRole || !result.newRole) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден');
  }

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: 'product.strategic_role_updated',
    entityType: 'product',
    entityId: params.productId,
    oldValues: { strategicRole: result.oldRole },
    newValues: {
      strategicRole: result.newRole,
      changeSource: params.body.changeSource,
      suggestedRole: params.body.suggestedRole ?? null,
      reasonCode: params.body.reasonCode,
      comment: params.body.comment ?? null,
      historyEntryId: result.historyEntry.id,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return {
    productId: params.productId,
    oldRole: result.oldRole,
    newRole: result.newRole,
    isProtectedRole: Boolean(result.isProtectedRole),
    historyEntry: result.historyEntry,
  };
}

export async function getProductStrategicRoleHistory(
  productId: string,
): Promise<{ items: ProductStrategicRoleHistoryItemDto[] }> {
  const result = await listProductStrategicRoleHistory(productId);
  if (!result.found) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден');
  }
  return { items: result.items };
}

/**
 * Strict Stage 2B.4.3 cost visibility check for inventory health valuation:
 * requires explicit purchases.read or finance.read permission so purchase prices
 * are never leaked to roles with analytics.read alone.
 */
export function canViewInventoryCostPrices(permissions: readonly PermissionCode[]): boolean {
  return permissions.includes('purchases.read') || permissions.includes('finance.read');
}

export async function getAnalyticsInventoryHealth(
  query: AnalyticsInventoryHealthQuery,
  permissions: readonly PermissionCode[],
): Promise<AnalyticsInventoryHealthResponse> {
  const run = await getLatestPublishedCalcRun('abc_xyz');
  if (!run) {
    throw new AppError(
      404,
      'INVENTORY_HEALTH_RUN_NOT_FOUND',
      'Опубликованный расчёт здоровья запасов (abc_xyz) ещё не готов. Запустите POST /api/analytics/assortment/recalculate.',
    );
  }

  const costVisible = canViewInventoryCostPrices(permissions);
  const { thresholds } = await loadStockHealthConfig();
  const baselineDateRaw = run.paramsSnapshot['baselineDate'];
  const baselineDate = typeof baselineDateRaw === 'string' ? baselineDateRaw : null;

  const { summary, items, total } = await queryInventoryHealthOverviewAndList({
    calcRunId: run.id,
    query,
    costVisible,
    baselineDate,
    thresholds,
  });

  return {
    meta: buildMeta(run),
    disclaimer: STOCK_HEALTH_DISCLAIMER,
    thresholds,
    costVisible,
    summary,
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / query.pageSize) : 0,
    },
    applied: {
      stockHealth: query.stockHealth ?? null,
      healthReasonCode: query.healthReasonCode ?? null,
      strategicRole: query.strategicRole ?? null,
      categoryId: query.categoryId ?? null,
      warehouseId: query.warehouseId ?? null,
      search: query.search ?? null,
      onlyProtected: query.onlyProtected,
      onlyNewArrivals: query.onlyNewArrivals,
      onlyHighGapRisk: query.onlyHighGapRisk,
      includeExcluded: query.includeExcluded,
      includeArchived: query.includeArchived,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}

// --- Stage 2B.4.4: Dual-contour Margin, Inventory Economics & RFM ---

export async function getAnalyticsMargin(
  query: AnalyticsMarginQuery,
  permissions: readonly PermissionCode[],
): Promise<AnalyticsMarginResponse> {
  const run = await getLatestPublishedCalcRun('abc_xyz');
  if (!run) {
    throw new AppError(
      404,
      'MARGIN_RUN_NOT_FOUND',
      'Опубликованный расчёт маржинальности (abc_xyz) ещё не готов. Запустите POST /api/analytics/assortment/recalculate.',
    );
  }

  const costVisible = canViewInventoryCostPrices(permissions);
  const { thresholds } = await loadMarginConfig();
  const rawOverlap = run.paramsSnapshot['overlapValidation'];
  const overlapValidation =
    rawOverlap && typeof rawOverlap === 'object'
      ? (rawOverlap as MarginOverlapValidationDto)
      : null;

  const report = await queryMarginReport({
    calcRunId: run.id,
    query,
    costVisible,
    thresholds,
    overlapValidation,
  });

  return {
    meta: buildMeta(run),
    disclaimer: MARGIN_DISCLAIMER,
    ...report,
    applied: {
      categoryId: query.categoryId ?? null,
      abcRevenueClass: query.abcRevenueClass ?? null,
      factualReliability: query.factualReliability ?? null,
      estimatedReliability: query.estimatedReliability ?? null,
      search: query.search ?? null,
      includeExcluded: query.includeExcluded,
      includeArchived: query.includeArchived,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}

export async function getAnalyticsInventoryEconomics(
  permissions: readonly PermissionCode[],
): Promise<AnalyticsInventoryEconomicsResponse> {
  const run = await getLatestPublishedCalcRun('abc_xyz');
  if (!run) {
    throw new AppError(
      404,
      'INVENTORY_ECONOMICS_RUN_NOT_FOUND',
      'Опубликованный расчёт экономики запасов (abc_xyz) ещё не готов. Запустите POST /api/analytics/assortment/recalculate.',
    );
  }

  const costVisible = canViewInventoryCostPrices(permissions);
  const report = await queryInventoryEconomicsReport({
    calcRunId: run.id,
    costVisible,
  });

  return {
    meta: buildMeta(run),
    disclaimer: INVENTORY_ECONOMICS_DISCLAIMER,
    ...report,
  };
}

export async function getAnalyticsRfmSummary(): Promise<AnalyticsRfmSummaryResponse> {
  const run = await getLatestPublishedCalcRun('customer_metrics');
  if (!run) {
    throw new AppError(
      404,
      'RFM_RUN_NOT_FOUND',
      'Опубликованный RFM-расчёт (customer_metrics) ещё не готов. Запустите POST /api/analytics/rfm/recalculate.',
    );
  }

  const summary = await queryRfmSummaryFromRun(run);
  return {
    meta: buildMeta(run),
    disclaimer: RFM_PARTIAL_HISTORY_DISCLAIMER,
    ...summary,
  };
}

export async function getAnalyticsRfmCustomers(
  query: AnalyticsRfmCustomersQuery,
): Promise<AnalyticsRfmCustomersResponse> {
  const run = await getLatestPublishedCalcRun('customer_metrics');
  if (!run) {
    throw new AppError(
      404,
      'RFM_RUN_NOT_FOUND',
      'Опубликованный RFM-расчёт (customer_metrics) ещё не готов. Запустите POST /api/analytics/rfm/recalculate.',
    );
  }

  const summary = await queryRfmSummaryFromRun(run);
  const { items, total } = await queryRfmCustomersList({
    calcRunId: run.id,
    query,
  });

  return {
    meta: buildMeta(run),
    partialHistoryBanner: summary.partialHistoryBanner,
    disclaimer: RFM_PARTIAL_HISTORY_DISCLAIMER,
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / query.pageSize) : 0,
    },
    applied: {
      segment: query.segment ?? null,
      onlyZeroPurchases: query.onlyZeroPurchases,
      search: query.search ?? null,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}

export async function requestRfmRecalculation(params: {
  body: AnalyticsStage2b42RecalculateBody;
  actorUserId: string;
  requestId?: string;
}): Promise<AnalyticsStage2b42RecalculateResponse> {
  const result = await createQueuedFamilyCalcRunAndJob({
    metricFamily: 'customer_metrics',
    windowStart: null,
    windowEnd: null,
    requestedByUserId: params.actorUserId,
    reason: params.body.reason,
  });

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: result.deduplicated
      ? 'analytics.rfm_recalculate_deduplicated'
      : 'analytics.rfm_recalculate_requested',
    entityType: 'analytics_calc_run',
    entityId: result.run.id,
    newValues: {
      jobId: result.jobId,
      deduplicated: result.deduplicated,
      reason: params.body.reason ?? null,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return result;
}

// --- Stage 2B.4.5: Demand Forecasting, Scenario ROP & Advisory Recommendations ---

export async function getAnalyticsForecasts(
  query: AnalyticsForecastsQuery,
  permissions: readonly PermissionCode[],
): Promise<AnalyticsForecastsResponse> {
  const run = await getLatestPublishedCalcRun('stock_forecast');
  if (!run) {
    throw new AppError(
      404,
      'FORECAST_RUN_NOT_FOUND',
      'Опубликованный прогноз спроса (stock_forecast) ещё не готов. Запустите POST /api/analytics/forecasts/recalculate.',
    );
  }
  const assortmentRun = await getLatestPublishedCalcRun('abc_xyz');
  const config = await loadForecastConfig();
  const costVisible = canViewInventoryCostPrices(permissions);

  const { summary, items, total } = await queryForecastsList({
    calcRunId: run.id,
    assortmentRunId: assortmentRun?.id ?? null,
    query,
  });

  return {
    meta: buildMeta(run),
    disclaimer: FORECAST_DISCLAIMER,
    costVisible,
    forecastParams: config.params,
    summary,
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / query.pageSize) : 0,
    },
    applied: {
      entityLevel: query.entityLevel ?? null,
      entityId: query.entityId ?? null,
      categoryId: query.categoryId ?? null,
      horizonMonths: query.horizonMonths ?? null,
      model: query.model ?? null,
      demandSegment: query.demandSegment ?? null,
      stockHealth: query.stockHealth ?? null,
      strategicRole: query.strategicRole ?? null,
      reliabilityStatus: query.reliabilityStatus ?? null,
      onlyOverridden: query.onlyOverridden,
      onlyFallback: query.onlyFallback,
      search: query.search ?? null,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}

export async function applyForecastModelOverride(params: {
  body: ForecastModelOverrideBody;
  actorUserId: string;
  requestId?: string;
}): Promise<ForecastModelOverrideResponse> {
  const run = await getLatestPublishedCalcRun('stock_forecast');
  if (!run) {
    throw new AppError(
      404,
      'FORECAST_RUN_NOT_FOUND',
      'Опубликованный прогноз спроса (stock_forecast) не найден.',
    );
  }

  const result = await createForecastModelOverride({
    calcRunId: run.id,
    body: params.body,
    actorUserId: params.actorUserId,
  });

  if (!result.found || !result.override) {
    throw new AppError(
      404,
      'FORECAST_ENTITY_NOT_FOUND',
      'Указанная сущность и горизонт не найдены в опубликованном прогнозе.',
    );
  }

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: 'analytics.forecast_model_overridden',
    entityType: 'analytics_forecast_model_override',
    entityId: result.override.id,
    oldValues: { model: result.previousModel },
    newValues: {
      entityLevel: params.body.entityLevel,
      entityId: params.body.entityId,
      horizonMonths: params.body.horizonMonths,
      overrideModel: params.body.model,
      reason: params.body.reason,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return {
    override: result.override,
    note: 'Переопределение сохранено в неизменяемом журнале. Исходный снимок прогноза не изменён; новое правило применяется при чтении и последующих пересчётах.',
  };
}

export async function getAnalyticsRecommendations(
  query: AnalyticsRecommendationsQuery,
  permissions: readonly PermissionCode[],
): Promise<AnalyticsRecommendationsResponse> {
  const run = await getLatestPublishedCalcRun('stock_forecast');
  if (!run) {
    throw new AppError(
      404,
      'FORECAST_RUN_NOT_FOUND',
      'Опубликованные рекомендации (stock_forecast) ещё не готовы. Запустите POST /api/analytics/forecasts/recalculate.',
    );
  }
  const assortmentRun = await getLatestPublishedCalcRun('abc_xyz');
  const costVisible = canViewInventoryCostPrices(permissions);

  const { summary, items, total } = await queryRecommendationsList({
    calcRunId: run.id,
    assortmentRunId: assortmentRun?.id ?? null,
    query,
    costVisible,
  });

  return {
    meta: buildMeta(run),
    disclaimer: FORECAST_DISCLAIMER,
    costVisible,
    selectedLeadTimeDays: query.leadTimeDays as LeadTimeScenarioDays,
    summary,
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: total > 0 ? Math.ceil(total / query.pageSize) : 0,
    },
    applied: {
      recType: query.recType ?? null,
      categoryId: query.categoryId ?? null,
      stockHealth: query.stockHealth ?? null,
      strategicRole: query.strategicRole ?? null,
      reliabilityStatus: query.reliabilityStatus ?? null,
      leadTimeDays: query.leadTimeDays as LeadTimeScenarioDays,
      onlyActionable: query.onlyActionable,
      search: query.search ?? null,
    },
  };
}

export async function submitRecommendationFeedback(params: {
  forecastId: string;
  body: RecommendationFeedbackBody;
  actorUserId: string;
  requestId?: string;
}): Promise<{ feedback: RecommendationFeedbackDto }> {
  const result = await createRecommendationFeedback({
    forecastId: params.forecastId,
    body: params.body,
    actorUserId: params.actorUserId,
  });

  if (!result.found || !result.feedback) {
    throw new AppError(
      404,
      'RECOMMENDATION_NOT_FOUND',
      'Консультативная рекомендация с указанным идентификатором не найдена.',
    );
  }

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: 'analytics.recommendation_feedback_recorded',
    entityType: 'analytics_recommendation_feedback',
    entityId: result.feedback.id,
    newValues: {
      forecastId: params.forecastId,
      productId: result.feedback.productId,
      recType: result.feedback.recType,
      expertDecision: params.body.expertDecision,
      expertQty: params.body.expertQty ?? null,
      reasonCode: params.body.reasonCode,
      comment: params.body.comment ?? null,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return { feedback: result.feedback };
}

export async function getRecommendationFeedbackHistory(params: {
  productId?: string;
  limit?: number;
}): Promise<{ items: RecommendationFeedbackDto[] }> {
  const items = await listRecommendationFeedback(params);
  return { items };
}

export async function requestForecastRecalculation(params: {
  body: AnalyticsStage2b42RecalculateBody;
  actorUserId: string;
  requestId?: string;
}): Promise<AnalyticsStage2b42RecalculateResponse> {
  const result = await createQueuedFamilyCalcRunAndJob({
    metricFamily: 'stock_forecast',
    windowStart: null,
    windowEnd: null,
    requestedByUserId: params.actorUserId,
    reason: params.body.reason,
  });

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: result.deduplicated
      ? 'analytics.forecast_recalculate_deduplicated'
      : 'analytics.forecast_recalculate_requested',
    entityType: 'analytics_calc_run',
    entityId: result.run.id,
    newValues: {
      jobId: result.jobId,
      deduplicated: result.deduplicated,
      reason: params.body.reason ?? null,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return result;
}

