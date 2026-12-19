import { z } from 'zod';
import type { AnalyticsEnvelopeMeta } from './analytics-stage2b42.ts';
import type { StockHealthStatus } from './analytics-stage2b43.ts';

export const ANALYTICS_RFM_JOB_TYPE = 'analytics.rebuild_rfm';
export const ESTIMATED_MARGIN_TAG = 'estimated_not_accounting' as const;

export const MARGIN_DISCLAIMER =
  'Фактическая маржинальность рассчитывается только по строкам с известной себестоимостью sale_items.unit_cost и НЕ является бухгалтерской прибылью P&L (не учитывает эквайринг, аренду, ФОТ, налоги, допзатраты; возвраты не имеют unit_cost). Оценочная маржинальность (estimated_not_accounting) использует исключительно ближайшую предшествующую закупочную цену (received_at <= sold_at) и никогда не смешивается с фактической.';

export const INVENTORY_ECONOMICS_DISCLAIMER =
  'Частичная закупочная оценка остатков не является полной стоимостью склада: позиции с неизвестной себестоимостью имеют значение NULL (никогда не заменяется на 0). Показатели Stock Health и Inventory Turnover переиспользуются из Stage 2B.4.3 без повторного пересчёта.';

export const RFM_PARTIAL_HISTORY_DISCLAIMER =
  'RFM-сегментация охватывает исключительно достоверно идентифицированных покупателей и НЕ экстраполируется на всю клиентскую базу. Неидентифицированные продажи и непривязанные возвраты не распределяются между клиентами. Сегменты являются аналитической диагностикой, а не автоматическим решением о скидке или маркетинговом воздействии.';

export const RFM_SEGMENTS = [
  'valuable',
  'loyal',
  'new',
  'one_time',
  'inactive',
  'lost',
] as const;

export type RfmSegment = (typeof RFM_SEGMENTS)[number];

export const RFM_SEGMENT_LABELS_RU: Record<RfmSegment, string> = {
  valuable: 'Ценные',
  loyal: 'Постоянные',
  new: 'Новые',
  one_time: 'Разовые',
  inactive: 'Неактивные',
  lost: 'Потерянные',
};

export interface MarginReliabilityThresholds {
  reliableCoveragePct: number;
  displayMinCoveragePct: number;
}

export const DEFAULT_MARGIN_RELIABILITY_THRESHOLDS: MarginReliabilityThresholds = {
  reliableCoveragePct: 80,
  displayMinCoveragePct: 1,
};

export interface RfmThresholds {
  profile: string;
  tNewDays: number;
  tInactiveDays: number;
  tLostDays: number;
  fLoyalMin: number;
  mValuableWithF2: number;
  mValuableSingle: number;
}

export const DEFAULT_RFM_THRESHOLDS: RfmThresholds = {
  profile: 'A',
  tNewDays: 90,
  tInactiveDays: 365,
  tLostDays: 730,
  fLoyalMin: 2,
  mValuableWithF2: 25000,
  mValuableSingle: 40000,
};

export const MARGIN_SORT_FIELDS = [
  'grossRevenue',
  'netRevenue',
  'factualGrossProfit',
  'factualMarginPct',
  'factualCostCoveragePct',
  'estimatedGrossProfit',
  'estimatedMarginPct',
  'estimatedCostCoveragePct',
  'gmroiEstimated',
  'productName',
] as const;

const booleanQueryParamSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const analyticsMarginQuerySchema = z.object({
  categoryId: z.string().uuid('Некорректный categoryId').optional(),
  abcRevenueClass: z.enum(['A', 'B', 'C']).optional(),
  factualReliability: z.enum(['reliable', 'partial', 'insufficient_data']).optional(),
  estimatedReliability: z.enum(['estimated', 'insufficient_data']).optional(),
  search: z.string().trim().max(200).optional(),
  includeExcluded: booleanQueryParamSchema,
  includeArchived: booleanQueryParamSchema,
  sortBy: z.enum(MARGIN_SORT_FIELDS).default('grossRevenue'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export type AnalyticsMarginQuery = z.infer<typeof analyticsMarginQuerySchema>;

export const analyticsRfmCustomersQuerySchema = z.object({
  segment: z.enum(RFM_SEGMENTS).optional(),
  onlyZeroPurchases: booleanQueryParamSchema,
  search: z.string().trim().max(200).optional(),
  sortBy: z
    .enum(['netSpent', 'recencyDays', 'purchasesCount', 'avgCheck', 'fullName'])
    .default('netSpent'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export type AnalyticsRfmCustomersQuery = z.infer<typeof analyticsRfmCustomersQuerySchema>;

export interface MarginContourFactualDto {
  isAccountingProfit: false;
  labelRu: string;
  coveredRevenue: string | null;
  coveredQty: string | null;
  cogs: string | null;
  grossProfit: string | null;
  marginPct: string | null;
  markupPct: string | null;
  costCoverageRevenuePct: string;
  costCoverageQtyPct: string;
  reliabilityStatus: 'reliable' | 'partial' | 'insufficient_data';
  returnsUnitCostAvailable: false;
}

export interface MarginContourEstimatedDto {
  tag: typeof ESTIMATED_MARGIN_TAG;
  isAccountingProfit: false;
  labelRu: string;
  priceSource: 'purchase_receipt_items.unit_price (received_at <= sold_at)';
  coveredRevenue: string | null;
  coveredQty: string | null;
  cogs: string | null;
  returnsCogs: string | null;
  grossProfit: string | null;
  marginPct: string | null;
  markupPct: string | null;
  costCoverageRevenuePct: string;
  costCoverageQtyPct: string;
  reliabilityStatus: 'estimated' | 'insufficient_data';
}

export interface MarginOverlapValidationDto {
  overlapRowsCount: number;
  factualMarginPct: string | null;
  estimatedMarginPct: string | null;
  biasPp: string | null;
  note: string;
}

export interface MarginCategoryRowDto {
  categoryId: string | null;
  categoryName: string;
  skuCount: number;
  grossRevenue: string;
  returnsAmount: string;
  netRevenue: string;
  factualCostCoveragePct: string;
  factualMarginPct: string | null;
  factualMarkupPct: string | null;
  factualReliability: 'reliable' | 'partial' | 'insufficient_data';
  estimatedCostCoveragePct: string;
  estimatedMarginPct: string | null;
  estimatedMarkupPct: string | null;
  estimatedMarginTag: typeof ESTIMATED_MARGIN_TAG;
}

export interface MarginItemDto {
  productId: string;
  warehouseId: string;
  productName: string;
  sku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  abcRevenueClass: string | null;
  isExcludedFromAssortmentAnalytics: boolean;
  grossRevenue: string;
  returnsAmount: string;
  netRevenue: string;
  qtySold: string;
  qtyReturned: string;
  netQty: string;
  factual: MarginContourFactualDto;
  estimated: MarginContourEstimatedDto;
  gmroiFactual: string | null;
  gmroiEstimated: string | null;
}

export interface AnalyticsMarginResponse {
  meta: AnalyticsEnvelopeMeta;
  disclaimer: string;
  costVisible: boolean;
  thresholds: MarginReliabilityThresholds;
  totals: {
    grossRevenue: string;
    returnsAmount: string;
    netRevenue: string;
    qtySold: string;
    qtyReturned: string;
    netQty: string;
    factual: MarginContourFactualDto;
    estimated: MarginContourEstimatedDto;
  };
  overlapValidation: MarginOverlapValidationDto | null;
  skuCoverageDistribution: {
    totalSoldSkus: number;
    factualZeroPct: number;
    factual1to49Pct: number;
    factual50to79Pct: number;
    factualReliable80Plus: number;
  };
  byCategory: MarginCategoryRowDto[];
  items: MarginItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    categoryId: string | null;
    abcRevenueClass: string | null;
    factualReliability: string | null;
    estimatedReliability: string | null;
    search: string | null;
    includeExcluded: boolean;
    includeArchived: boolean;
    sortBy: string;
    sortDir: string;
  };
}

export interface EconomicsBucketDto {
  key: string;
  labelRu: string;
  skuCount: number;
  positiveStockSkuCount: number;
  stockValuePurchase: string | null;
  stockValuePurchaseKnownSkuCount: number;
  stockValuePurchaseMissingSkuCount: number;
  stockValueRetail: string | null;
  shareOfKnownPurchaseValuePct: string | null;
  netRevenue12m: string;
  avgTurnoverDays: string | null;
  avgDaysOfStockLeft: string | null;
  salesVelocitySharePct: string;
}

export interface AnalyticsInventoryEconomicsResponse {
  meta: AnalyticsEnvelopeMeta;
  disclaimer: string;
  costVisible: boolean;
  reusesStage2b43RunId: string;
  valuationCoverage: {
    positiveStockSkuCount: number;
    withPurchasePriceCount: number;
    withLastCostFallbackCount: number;
    missingPurchasePriceCount: number;
    purchasePriceCoveragePct: string;
    totalKnownPurchaseValue: string | null;
    totalKnownRetailValue: string;
    isPartialValuation: true;
    valuationNote: string;
  };
  frozenCapital: {
    definitionRu: string;
    deadStockValuePurchase: string | null;
    deadStockSkuCount: number;
    slowMovingValuePurchase: string | null;
    slowMovingSkuCount: number;
    excessValuePurchase: string | null;
    excessSkuCount: number;
    totalDeadAndSlowPurchaseValue: string | null;
    totalDeadSlowExcessPurchaseValue: string | null;
    deadAndSlowShareOfKnownValuePct: string | null;
    missingCostInDeadSlowExcessSkuCount: number;
  };
  velocityComparison: {
    totalActivePositiveSkuCount: number;
    totalNetRevenue12m: string;
    stockToAnnualSalesRatioPurchase: string | null;
    stockToAnnualSalesRatioRetail: string | null;
    skuWithGmroiFactualCount: number;
    skuWithGmroiEstimatedCount: number;
    weightedGmroiEstimated: string | null;
  };
  byStockHealth: Array<EconomicsBucketDto & { status: StockHealthStatus }>;
  byAbc: EconomicsBucketDto[];
}

export interface RfmSegmentSummaryDto {
  segment: RfmSegment;
  labelRu: string;
  customersCount: number;
  shareOfActiveCustomersPct: string;
  netSpent: string;
  shareOfIdentifiedRevenuePct: string;
  avgCheck: string | null;
  avgRecencyDays: string | null;
  diagnosticOnly: true;
}

export interface AnalyticsRfmSummaryResponse {
  meta: AnalyticsEnvelopeMeta;
  partialHistoryBanner: {
    reliabilityStatus: 'partial_history';
    identifiedRevenueShareOfGrossPct: string;
    identifiedRevenueShareOfNetPct: string;
    identifiedChecksSharePct: string;
    unlinkedReturnsCount: number;
    unlinkedReturnsAmount: string;
    message: string;
  };
  disclaimer: string;
  thresholds: RfmThresholds;
  reconciliation: {
    totalCleanGrossRevenue: string;
    totalCleanReturnsAmount: string;
    totalCleanNetRevenue: string;
    identifiedGrossRevenue: string;
    anonymousGrossRevenue: string;
    identifiedChecksCount: number;
    anonymousChecksCount: number;
    totalCleanChecksCount: number;
    unlinkedReturnsCount: number;
    unlinkedReturnsAmount: string;
    diffGrossRub: string;
  };
  customersOverview: {
    totalUnmergedCustomers: number;
    activeCustomersWithPurchases: number;
    zeroPurchaseCustomersNullSegment: number;
    mergedCustomersExcluded: number;
    medianRecencyDays: string | null;
  };
  segments: RfmSegmentSummaryDto[];
}

export interface RfmCustomerItemDto {
  customerId: string;
  fullName: string;
  firstPurchaseAt: string | null;
  lastPurchaseAt: string | null;
  recencyDays: number | null;
  purchasesCount: number;
  grossSpent: string;
  returnsCount: number;
  returnsAmount: string;
  netSpent: string;
  avgCheck: string | null;
  rScore: number | null;
  fScore: number | null;
  mScore: number | null;
  rfmSegment: RfmSegment | null;
  rfmSegmentLabelRu: string | null;
  reliabilityStatus: string;
  limitationsNote: string | null;
}

export interface AnalyticsRfmCustomersResponse {
  meta: AnalyticsEnvelopeMeta;
  partialHistoryBanner: AnalyticsRfmSummaryResponse['partialHistoryBanner'];
  disclaimer: string;
  items: RfmCustomerItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    segment: string | null;
    onlyZeroPurchases: boolean;
    search: string | null;
    sortBy: string;
    sortDir: string;
  };
}
