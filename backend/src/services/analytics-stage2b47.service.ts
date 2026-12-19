import type { AnalyticsCalcRunDto, AnalyticsReliabilityStatus } from '../../../shared/analytics.ts';
import type { AnalyticsEnvelopeMeta } from '../../../shared/analytics-stage2b42.ts';
import type {
  AnalyticsMethodologyStatusResponse,
  AnalyticsProductBreakdownResponse,
  AnalyticsReconciliationResponse,
} from '../../../shared/analytics-stage2b47.ts';
import type { PermissionCode } from '../../../shared/rbac.ts';
import { getLatestPublishedCalcRun } from '../repositories/analytics.repository.ts';
import {
  queryMethodologyStatus,
  queryProductBreakdownData,
  queryReconciliationReport,
} from '../repositories/analytics-stage2b47.repository.ts';
import { canViewInventoryCostPrices } from './analytics-stage2b42.service.ts';
import { AppError } from './auth.service.ts';

function buildUiBadge(status: AnalyticsReliabilityStatus): string {
  if (status === 'reliable') return 'Надёжные данные';
  if (status === 'partial_history') return 'Частичная история';
  return 'Недостаточно данных';
}

function buildMeta(run: AnalyticsCalcRunDto | null): AnalyticsEnvelopeMeta | null {
  if (!run) return null;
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

export async function getAnalyticsReconciliation(
  includeExcluded: boolean,
): Promise<AnalyticsReconciliationResponse> {
  const [dailyRun, assortmentRun, rfmRun, forecastRun] = await Promise.all([
    getLatestPublishedCalcRun('daily_sales'),
    getLatestPublishedCalcRun('abc_xyz'),
    getLatestPublishedCalcRun('customer_metrics'),
    getLatestPublishedCalcRun('stock_forecast'),
  ]);

  return queryReconciliationReport({
    includeExcluded,
    dailyRun,
    assortmentRun,
    rfmRun,
    forecastRun,
  });
}

export async function getAnalyticsMethodologyStatus(): Promise<AnalyticsMethodologyStatusResponse> {
  return queryMethodologyStatus();
}

export async function getAnalyticsProductBreakdown(
  productId: string,
  permissions: readonly PermissionCode[],
): Promise<AnalyticsProductBreakdownResponse> {
  const [dailyRun, assortmentRun, basketRun, forecastRun] = await Promise.all([
    getLatestPublishedCalcRun('daily_sales'),
    getLatestPublishedCalcRun('abc_xyz'),
    getLatestPublishedCalcRun('product_relations'),
    getLatestPublishedCalcRun('stock_forecast'),
  ]);

  const costVisible = canViewInventoryCostPrices(permissions);

  const result = await queryProductBreakdownData({
    productId,
    costVisible,
    dailyRun,
    assortmentRun,
    basketRun,
    forecastRun,
  });

  if (!result.found || !result.data) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден');
  }

  const canViewPurchases = permissions.includes('purchases.read');

  return {
    generatedAt: new Date().toISOString(),
    assortmentMeta: buildMeta(assortmentRun),
    forecastMeta: buildMeta(forecastRun),
    ...result.data,
    drillDownLinks: {
      productCard: `/products?product=${productId}`,
      inventoryMovements: `/inventory?tab=movements&product=${productId}`,
      inventoryDiscrepancies: `/inventory?tab=discrepancies&product=${productId}`,
      documents: `/documents?product=${productId}`,
      salesDocuments: `/sales?product=${productId}`,
      purchaseDocuments: canViewPurchases ? `/purchases?product=${productId}` : null,
      missedDemand: `/missed-demand?productId=${productId}`,
    },
  };
}
