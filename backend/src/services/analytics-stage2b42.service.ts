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
