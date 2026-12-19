import { z } from 'zod';
import type { AnalyticsCalcRunDto, AnalyticsReliabilityStatus } from './analytics.ts';
import type {
  AbcClass,
  AnalyticsEnvelopeMeta,
  BASKET_RELATION_NATURE,
  DemandPattern,
  DemandSegment,
  ProductStrategicRoleHistoryItemDto,
  StrategicRole,
  XyzClass,
  XyzReason,
} from './analytics-stage2b42.ts';
import type { StockHealthReasonCode, StockHealthStatus } from './analytics-stage2b43.ts';
import type { ESTIMATED_MARGIN_TAG } from './analytics-stage2b44.ts';
import type {
  ForecastModel,
  ModelAlternativeDto,
  RecommendationCard7PointDto,
  RecommendationType,
  RopScenarioDto,
  ServiceLevelQuantile,
} from './analytics-stage2b45.ts';
import type { UnmetDemandEntryDto } from './analytics-stage2b46.ts';

export const analyticsReconciliationQuerySchema = z.object({
  includeExcluded: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export type AnalyticsReconciliationQuery = z.infer<typeof analyticsReconciliationQuerySchema>;

export const ANALYTICS_PRODUCT_ID_PARAM_SCHEMA = z.object({
  id: z.string().uuid('Некорректный идентификатор товара'),
});

export type ReconciliationCheckStatus = 'ok' | 'warn' | 'error' | 'not_checked';

export interface ReconciliationCheckMetricDto {
  label: string;
  value: string;
  tone?: 'default' | 'ok' | 'warn' | 'error';
}

export interface ReconciliationCheckDto {
  id:
    | 'doc_coverage'
    | 'sales_header_vs_lines'
    | 'daily_metrics_vs_primary'
    | 'inventory_physical_vs_ledger'
    | 'customers_identified_vs_total'
    | 'anomaly_2019_07_23';
  number: number;
  title: string;
  formula: string;
  status: ReconciliationCheckStatus;
  expectedValue: string;
  actualValue: string;
  delta: string;
  lastCheckedAt: string | null;
  summaryRu: string;
  explanationRu: string;
  metrics: ReconciliationCheckMetricDto[];
  drillDownPath: string | null;
  drillDownLabel: string | null;
}

export interface AnalyticalInvariantDto {
  id:
    | 'inv_revenue_exact'
    | 'inv_timezone_samara'
    | 'inv_no_null_to_zero'
    | 'inv_anomaly_2019_07_23'
    | 'inv_customers_partition'
    | 'inv_zero_denominator_and_s0'
    | 'inv_reproducibility'
    | 'inv_rbac_masking';
  number: number;
  title: string;
  expectedValue: string;
  actualValue: string;
  delta: string;
  status: ReconciliationCheckStatus;
  summaryRu: string;
  explanationRu: string;
  lastCheckedAt: string | null;
  drillDownPath: string | null;
  drillDownLabel: string | null;
}

export interface AnalyticsReconciliationResponse {
  generatedAt: string;
  auditIncludeExcluded: boolean;
  activeExclusionsCount: number;
  dailyRunId: string | null;
  rfmRunId: string | null;
  checks: ReconciliationCheckDto[];
  invariants: AnalyticalInvariantDto[];
}

export const UI_RELIABILITY_LEVELS = [
  'confirmed',
  'calculated',
  'estimated',
  'partial',
  'unknown',
] as const;

export type UiReliabilityLevel = (typeof UI_RELIABILITY_LEVELS)[number];

export interface UiReliabilityGlossaryItemDto {
  level: UiReliabilityLevel;
  labelRu: string;
  descriptionRu: string;
  examplesRu: string;
}

export interface NsiDimensionDto {
  key: string;
  labelRu: string;
  filledCount: number;
  totalCount: number;
  completenessPct: string | null;
  status: 'ok' | 'warn' | 'critical';
  note: string;
  drillDownPath: string | null;
}

export interface ExcludedAssortmentNamedEntryDto {
  id: string;
  name: string;
  extra: string | null;
}

export interface HistoricalLimitationDto {
  number: number;
  title: string;
  factSummary: string;
  impactRu: string;
  liveMetricLabel: string;
  liveMetricValue: string;
}

export interface BacktestBenchmarkRowDto {
  entityLevel: 'store' | 'category' | 'product';
  groupLabel: string;
  rowsCount: number;
  primaryModel: string | null;
  avgWapePct: string | null;
  avgMase: string | null;
  avgBiasPct: string | null;
  avgPinball: string | null;
}

export interface AnalyticsMethodologyStatusResponse {
  generatedAt: string;
  reliabilityGlossary: UiReliabilityGlossaryItemDto[];
  nsiCompleteness: {
    activeProductsCount: number;
    archivedProductsCount: number;
    compositeScoreForbiddenNote: string;
    dimensions: NsiDimensionDto[];
  };
  activeSettings: {
    storeTimezone: string;
    dailyFormulaVersion: string;
    abcWindowMonths: number;
    abcThresholds: Record<string, unknown>;
    xyzThresholds: Record<string, unknown>;
    stockHealthThresholds: Record<string, unknown>;
    reliabilityThresholds: Record<string, unknown>;
    rfmThresholds: Record<string, unknown>;
    forecastParams: Record<string, unknown>;
    basketParams: Record<string, unknown>;
    protectedStrategicRoles: string[];
    excludedAssortment: {
      note: string;
      products: ExcludedAssortmentNamedEntryDto[];
      categories: ExcludedAssortmentNamedEntryDto[];
      tags: ExcludedAssortmentNamedEntryDto[];
    };
  };
  publishedRuns: Array<{
    metricFamily: AnalyticsCalcRunDto['metricFamily'];
    labelRu: string;
    run: AnalyticsCalcRunDto | null;
  }>;
  backtestSummary: {
    forecastRunId: string | null;
    windowStart: string | null;
    windowEnd: string | null;
    mapeForbiddenNote: string;
    storeHeadline: {
      modelRecommended: string | null;
      modelUsed: string | null;
      pointForecast1mQty: string | null;
      baselineForecast1mQty: string | null;
      wapePct: string | null;
      mase: string | null;
      biasPct: string | null;
      pinball: string | null;
    } | null;
    rows: BacktestBenchmarkRowDto[];
  };
  historicalLimitations: HistoricalLimitationDto[];
}

export interface ProductBreakdownMonthlyPointDto {
  month: string;
  qtySold: string;
  qtyReturned: string;
  netQty: string;
  netRevenue: string;
  checksCount: number;
  inStockDays: number;
  oosDays: number;
  unknownStockDays: number;
  avgEndOfDayStock: string | null;
}

export interface ProductBreakdownWarehouseBalanceDto {
  warehouseId: string;
  warehouseName: string;
  physicalQty: string | null;
  ledgerQty: string | null;
  reservedQty: string;
  pendingExternalOutflowQty: string;
  availableQty: string | null;
  externalSyncStatus: string;
  isStockUnknown: boolean;
  updatedAt: string;
}

export interface ProductBreakdownBasketCompanionDto {
  companionProductId: string;
  companionProductName: string;
  companionSku: string | null;
  companionCategoryName: string | null;
  coPurchaseChecksCount: number;
  anchorChecksCount: number;
  support: string;
  confidence: string;
  lift: string;
  companionRevenueTotal: string;
  companionInStockNow: boolean | null;
  companionCurrentQty: string | null;
  relationNature: typeof BASKET_RELATION_NATURE;
  lowSupportFlag: boolean;
}

export interface ProductBreakdownForecastEntryDto {
  id: string;
  horizonMonths: number;
  demandSegment: string | null;
  modelRecommended: ForecastModel | null;
  modelUsed: ForecastModel | null;
  modelOverriddenByExpert: boolean;
  modelOverrideReason: string | null;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  pointForecastQty: string | null;
  baselineForecastQty: string | null;
  baselineModel: string | null;
  q80Qty: string | null;
  q90Qty: string | null;
  q95Qty: string | null;
  backtestWape: string | null;
  backtestMase: string | null;
  backtestBias: string | null;
  backtestPinball: string | null;
  alternatives: ModelAlternativeDto[];
  reliabilityStatus: AnalyticsReliabilityStatus;
  ropBlocked: boolean;
  ropBlockReason: string | null;
  assumedLeadTime: true;
  serviceLevelTarget: string | null;
  serviceLevelQuantile: ServiceLevelQuantile | null;
  serviceLevelReason: string | null;
  safetyStockQty: string | null;
  reorderPointQty: string | null;
  recommendedReorderQty: string | null;
  ropScenarios: RopScenarioDto[];
  recommendationType: RecommendationType | null;
  recommendationCard: RecommendationCard7PointDto | null;
}

export interface AnalyticsProductBreakdownResponse {
  generatedAt: string;
  costVisible: boolean;
  assortmentMeta: AnalyticsEnvelopeMeta | null;
  forecastMeta: AnalyticsEnvelopeMeta | null;
  product: {
    id: string;
    name: string;
    sku: string | null;
    externalCode: string | null;
    primaryBarcode: string | null;
    unit: string;
    categoryId: string | null;
    categoryName: string | null;
    retailPrice: string;
    lastPurchasePrice: string | null;
    lastCost: string | null;
    strategicRole: StrategicRole;
    isProtectedRole: boolean;
    isActive: boolean;
    isDeletedExternally: boolean;
    isExcludedFromAssortmentAnalytics: boolean;
  };
  liveStock: {
    warehouses: ProductBreakdownWarehouseBalanceDto[];
    openDiscrepanciesCount: number;
  };
  assortmentSnapshot: {
    abcRevenueClass: AbcClass | null;
    abcProfitClass: AbcClass | null;
    xyzClass: XyzClass | null;
    xyzReason: XyzReason;
    cvOosAdjusted: string | null;
    adi: string | null;
    cv2: string | null;
    zeroRate: string;
    demandPattern: DemandPattern;
    demandSegment: DemandSegment;
    validMonthsCount: number;
    activeMonthsCount: number;
    activeValidMonthsCount: number;
    grossRevenue: string;
    returnsAmount: string;
    netRevenue: string;
    revenueSharePct: string;
    qtySold: string;
    qtyReturned: string;
    netQty: string;
    totalChecksCount: number;
    multiItemChecksCount: number;
    multiItemChecksShare: string;
    suggestedStrategicRole: StrategicRole | null;
    suggestedRoleReason: string | null;
    stockHealth: StockHealthStatus | null;
    stockHealthLabelRu: string | null;
    healthReasonCode: StockHealthReasonCode | null;
    healthReasonDetails: Record<string, unknown>;
    isNewArrivalProtected: boolean;
    inStockDays: number | null;
    oosDays: number | null;
    unknownStockDays: number | null;
    inStockRatio: string | null;
    avgDailySalesOos: string | null;
    avgConfirmedStock: string | null;
    daysOfStockLeft: string | null;
    monthsOfStockCoverage: string | null;
    turnoverDays: string | null;
    lastSaleDate: string | null;
    lastMovementDate: string | null;
    lastInflowDate: string | null;
    daysWithoutSales: number | null;
    daysWithoutMovements: number | null;
    daysSinceLastInflow: number | null;
    sold180dQty: string;
    stockValuePurchase: string | null;
    stockValuePurchaseSource: string | null;
    stockValueRetail: string | null;
    factual: {
      coveredRevenue: string | null;
      coveredQty: string | null;
      cogs: string | null;
      grossProfit: string | null;
      marginPct: string | null;
      markupPct: string | null;
      costCoverageRevenuePct: string;
      costCoverageQtyPct: string;
      reliabilityStatus: string | null;
    };
    estimated: {
      tag: typeof ESTIMATED_MARGIN_TAG;
      coveredRevenue: string | null;
      coveredQty: string | null;
      cogs: string | null;
      returnsCogs: string | null;
      grossProfit: string | null;
      marginPct: string | null;
      markupPct: string | null;
      costCoverageRevenuePct: string;
      costCoverageQtyPct: string;
      reliabilityStatus: string | null;
    };
    gmroiFactual: string | null;
    gmroiEstimated: string | null;
    reliabilityStatus: AnalyticsReliabilityStatus;
  } | null;
  monthlySeries: ProductBreakdownMonthlyPointDto[];
  forecasts: ProductBreakdownForecastEntryDto[];
  basketCompanions: ProductBreakdownBasketCompanionDto[];
  basketDisclaimer: string;
  roleHistory: ProductStrategicRoleHistoryItemDto[];
  unmetDemand: {
    totalRequestsCount: number;
    recentEntries: UnmetDemandEntryDto[];
  };
  drillDownLinks: {
    productCard: string;
    inventoryMovements: string;
    inventoryDiscrepancies: string;
    documents: string;
    salesDocuments: string;
    purchaseDocuments: string | null;
    missedDemand: string;
  };
}
