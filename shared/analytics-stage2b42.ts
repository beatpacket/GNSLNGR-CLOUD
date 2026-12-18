import { z } from 'zod';
import type { AnalyticsCalcRunDto, AnalyticsReliabilityStatus } from './analytics.ts';

export const STRATEGIC_ROLES = [
  'core',
  'strategic',
  'long_tail',
  'complementary',
  'seasonal',
  'experimental',
  'standard',
] as const;

export type StrategicRole = (typeof STRATEGIC_ROLES)[number];

export const PROTECTED_STRATEGIC_ROLES = [
  'core',
  'strategic',
  'long_tail',
  'complementary',
  'seasonal',
] as const;

export const STRATEGIC_ROLE_CHANGE_SOURCES = [
  'manual_expert',
  'algorithm_suggestion_accepted',
] as const;

export type StrategicRoleChangeSource = (typeof STRATEGIC_ROLE_CHANGE_SOURCES)[number];

export const ABC_CLASSES = ['A', 'B', 'C'] as const;
export type AbcClass = (typeof ABC_CLASSES)[number];

export const XYZ_CLASSES = ['X', 'Y', 'Z'] as const;
export type XyzClass = (typeof XYZ_CLASSES)[number];

export const XYZ_REASONS = [
  'computed',
  'zero_sales_with_stock',
  'no_sales_in_window',
  'insufficient_valid_months',
  'insufficient_active_months',
  'zero_mean_demand',
  'excluded_from_assortment',
] as const;

export type XyzReason = (typeof XYZ_REASONS)[number];

export const DEMAND_PATTERNS = [
  'smooth',
  'erratic',
  'intermittent',
  'lumpy',
  'ultra_rare',
  'no_sales',
] as const;

export type DemandPattern = (typeof DEMAND_PATTERNS)[number];

export const DEMAND_SEGMENTS = ['S0', 'S1', 'S2', 'S3', 'S4'] as const;
export type DemandSegment = (typeof DEMAND_SEGMENTS)[number];

export const SALES_TIME_BUCKETS = ['day', 'week', 'month', 'year'] as const;
export type SalesTimeBucket = (typeof SALES_TIME_BUCKETS)[number];

export const BASKET_RELATION_NATURE = 'stat_bought_together' as const;

export const BASKET_COMPATIBILITY_DISCLAIMER =
  'Статистически покупают вместе (stat_bought_together). НЕ является технической совместимостью или взаимозаменяемостью товаров.';

export const ANALYTICS_ASSORTMENT_JOB_TYPE = 'analytics.rebuild_assortment';
export const ANALYTICS_BASKET_JOB_TYPE = 'analytics.rebuild_basket';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const optionalIsoDateSchema = z
  .string()
  .regex(isoDateRegex, 'Ожидается дата в формате YYYY-MM-DD')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Некорректная календарная дата')
  .optional();

const booleanQueryParamSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const analyticsSalesSummaryQuerySchema = z
  .object({
    from: optionalIsoDateSchema,
    to: optionalIsoDateSchema,
    warehouseId: z.string().uuid('Некорректный warehouseId').optional(),
    channel: z.string().trim().min(1).max(64).optional(),
    comparePrevious: booleanQueryParamSchema,
  })
  .refine((d) => (!d.from || !d.to ? true : d.from <= d.to), {
    message: 'Параметр from не может быть позже to',
    path: ['to'],
  });

export type AnalyticsSalesSummaryQuery = z.infer<typeof analyticsSalesSummaryQuerySchema>;

export const analyticsSalesTimeseriesQuerySchema = z
  .object({
    from: optionalIsoDateSchema,
    to: optionalIsoDateSchema,
    warehouseId: z.string().uuid('Некорректный warehouseId').optional(),
    channel: z.string().trim().min(1).max(64).optional(),
    bucket: z.enum(SALES_TIME_BUCKETS).default('month'),
  })
  .refine((d) => (!d.from || !d.to ? true : d.from <= d.to), {
    message: 'Параметр from не может быть позже to',
    path: ['to'],
  });

export type AnalyticsSalesTimeseriesQuery = z.infer<typeof analyticsSalesTimeseriesQuerySchema>;

export const ASSORTMENT_SORT_FIELDS = [
  'netRevenue',
  'netQty',
  'revenueSharePct',
  'knownGrossProfit',
  'cvOosAdjusted',
  'adi',
  'totalChecksCount',
  'multiItemChecksShare',
  'productName',
] as const;

export const analyticsAssortmentQuerySchema = z.object({
  abc: z.enum(ABC_CLASSES).optional(),
  xyz: z.union([z.enum(XYZ_CLASSES), z.literal('unclassified')]).optional(),
  demandPattern: z.enum(DEMAND_PATTERNS).optional(),
  demandSegment: z.enum(DEMAND_SEGMENTS).optional(),
  strategicRole: z.enum(STRATEGIC_ROLES).optional(),
  categoryId: z.string().uuid('Некорректный categoryId').optional(),
  search: z.string().trim().max(200).optional(),
  includeExcluded: booleanQueryParamSchema,
  includeArchived: booleanQueryParamSchema,
  sortBy: z.enum(ASSORTMENT_SORT_FIELDS).default('netRevenue'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export type AnalyticsAssortmentQuery = z.infer<typeof analyticsAssortmentQuerySchema>;

export const analyticsBasketSummaryQuerySchema = z
  .object({
    windowStart: optionalIsoDateSchema,
    windowEnd: optionalIsoDateSchema,
  })
  .refine((d) => (!d.windowStart || !d.windowEnd ? true : d.windowStart <= d.windowEnd), {
    message: 'windowStart не может быть позже windowEnd',
    path: ['windowEnd'],
  });

export type AnalyticsBasketSummaryQuery = z.infer<typeof analyticsBasketSummaryQuerySchema>;

export const BASKET_SORT_FIELDS = [
  'coPurchaseChecksCount',
  'confidence',
  'lift',
  'support',
  'companionRevenueTotal',
  'avgCompanionRevenuePerAnchor',
] as const;

export const analyticsBasketPairsQuerySchema = z.object({
  anchorProductId: z.string().uuid('Некорректный anchorProductId').optional(),
  anchorCategoryId: z.string().uuid('Некорректный anchorCategoryId').optional(),
  preset: z.enum(['jager']).optional(),
  minCoChecks: z.coerce.number().int().min(1).max(10000).optional(),
  minLift: z.coerce.number().min(0).max(100000).optional(),
  companionOos: z
    .enum(['true', 'false', 'unknown'])
    .optional(),
  hideLowSupport: booleanQueryParamSchema,
  search: z.string().trim().max(200).optional(),
  sortBy: z.enum(BASKET_SORT_FIELDS).default('coPurchaseChecksCount'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export type AnalyticsBasketPairsQuery = z.infer<typeof analyticsBasketPairsQuerySchema>;

export const analyticsStage2b42RecalculateBodySchema = z
  .object({
    windowStart: optionalIsoDateSchema,
    windowEnd: optionalIsoDateSchema,
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((d) => (!d.windowStart || !d.windowEnd ? true : d.windowStart <= d.windowEnd), {
    message: 'windowStart не может быть позже windowEnd',
    path: ['windowEnd'],
  });

export type AnalyticsStage2b42RecalculateBody = z.infer<
  typeof analyticsStage2b42RecalculateBodySchema
>;

export const productIdParamSchema = z.object({
  id: z.string().uuid('Некорректный идентификатор товара'),
});

export const updateStrategicRoleBodySchema = z
  .object({
    newRole: z.enum(STRATEGIC_ROLES),
    changeSource: z.enum(STRATEGIC_ROLE_CHANGE_SOURCES).default('manual_expert'),
    suggestedRole: z.enum(STRATEGIC_ROLES).nullable().optional(),
    reasonCode: z.string().trim().min(2).max(100),
    comment: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export type UpdateStrategicRoleBody = z.infer<typeof updateStrategicRoleBodySchema>;

export interface AnalyticsEnvelopeMeta {
  calcRunId: string;
  formulaVersion: string;
  windowStart: string | null;
  windowEnd: string | null;
  reliabilityStatus: AnalyticsReliabilityStatus;
  uiBadge: string;
  limitationsNote: string | null;
  publishedAt: string | null;
}

export interface SalesTotalsDto {
  checksCount: number;
  returnsCount: number;
  grossRevenue: string;
  returnsAmount: string;
  netRevenue: string;
  discounts: string;
  qtySold: string;
  qtyReturned: string;
  netQty: string;
  avgCheck: string | null;
  knownCostRevenue: string;
  knownCogs: string | null;
  knownGrossProfit: string | null;
  costCoveragePct: string;
  missingCostRowsCount: number;
  excludedDocumentsCount: number;
  assortmentEligibleNetRevenue: string;
  excludedAssortmentNetRevenue: string;
}

export interface AnalyticsSalesSummaryResponse {
  meta: AnalyticsEnvelopeMeta;
  applied: {
    from: string;
    to: string;
    warehouseId: string | null;
    channel: string | null;
    comparePrevious: boolean;
  };
  totals: SalesTotalsDto;
  previousPeriod: {
    from: string;
    to: string;
    totals: SalesTotalsDto;
    deltas: {
      netRevenueAbs: string;
      netRevenuePct: string | null;
      checksCountAbs: number;
      checksCountPct: string | null;
      avgCheckAbs: string | null;
      avgCheckPct: string | null;
    };
  } | null;
}

export interface SalesTimeseriesPointDto {
  bucketStart: string;
  checksCount: number;
  returnsCount: number;
  grossRevenue: string;
  returnsAmount: string;
  netRevenue: string;
  discounts: string;
  qtySold: string;
  qtyReturned: string;
  netQty: string;
  avgCheck: string | null;
  knownCostRevenue: string;
  knownCogs: string | null;
  costCoveragePct: string;
  missingCostRowsCount: number;
}

export interface AnalyticsSalesTimeseriesResponse {
  meta: AnalyticsEnvelopeMeta;
  applied: {
    from: string;
    to: string;
    warehouseId: string | null;
    channel: string | null;
    bucket: SalesTimeBucket;
  };
  points: SalesTimeseriesPointDto[];
}

export interface AssortmentSnapshotItemDto {
  productId: string;
  productName: string;
  sku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  isActiveAtSnapshot: boolean;
  isExcludedFromAssortmentAnalytics: boolean;
  grossRevenue: string;
  returnsAmount: string;
  netRevenue: string;
  revenueSharePct: string;
  cumulativeRevenueSharePct: string;
  qtySold: string;
  qtyReturned: string;
  netQty: string;
  knownCostRevenue: string;
  knownCogs: string | null;
  knownGrossProfit: string | null;
  costCoveragePct: string;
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
  inStockDaysInWindow: number | null;
  totalDaysInWindow: number;
  totalChecksCount: number;
  multiItemChecksCount: number;
  multiItemChecksShare: string;
  totalChecksSharePct: string;
  strategicRole: StrategicRole;
  isProtectedRole: boolean;
  suggestedStrategicRole: StrategicRole | null;
  suggestedRoleReason: string | null;
  reliabilityStatus: AnalyticsReliabilityStatus;
  metricsBreakdown: Record<string, unknown>;
}

export interface AssortmentSummaryDto {
  totalProductsInRun: number;
  eligibleProductsCount: number;
  excludedProductsCount: number;
  eligibleNetRevenue: string;
  excludedNetRevenue: string;
  abcCounts: Record<'A' | 'B' | 'C' | 'unclassified', number>;
  abcProfitCounts: Record<'A' | 'B' | 'C' | 'unclassified', number>;
  xyzCounts: Record<'X' | 'Y' | 'Z' | 'unclassified', number>;
  xyzReasonCounts: Record<string, number>;
  demandPatternCounts: Record<DemandPattern, number>;
  demandSegmentCounts: Record<DemandSegment, number>;
  strategicRoleCounts: Record<StrategicRole, number>;
  matrixAbcXyz: Array<{
    abc: AbcClass | null;
    xyz: XyzClass | null;
    count: number;
    netRevenue: string;
  }>;
  longTailContribution: {
    abcCCount: number;
    abcCNetRevenue: string;
    abcCSharePct: string;
    abcCInMultiItemChecksCount: number;
    longTailRoleCount: number;
    complementaryRoleCount: number;
  };
}

export interface AnalyticsAssortmentResponse {
  meta: AnalyticsEnvelopeMeta;
  summary: AssortmentSummaryDto;
  items: AssortmentSnapshotItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    abc: string | null;
    xyz: string | null;
    demandPattern: string | null;
    demandSegment: string | null;
    strategicRole: string | null;
    categoryId: string | null;
    search: string | null;
    includeExcluded: boolean;
    includeArchived: boolean;
    sortBy: string;
    sortDir: string;
  };
}

export interface BasketPairItemDto {
  anchorProductId: string;
  anchorProductName: string;
  anchorSku: string | null;
  anchorCategoryId: string | null;
  anchorCategoryName: string | null;
  companionProductId: string;
  companionProductName: string;
  companionSku: string | null;
  companionCategoryId: string | null;
  companionCategoryName: string | null;
  coPurchaseChecksCount: number;
  anchorChecksCount: number;
  companionChecksCount: number;
  totalBasketChecksCount: number;
  support: string;
  confidence: string;
  reverseConfidence: string;
  lift: string;
  companionRevenueTotal: string;
  avgCompanionRevenuePerAnchor: string;
  anchorInStockNow: boolean | null;
  companionInStockNow: boolean | null;
  companionCurrentQty: string | null;
  relationNature: typeof BASKET_RELATION_NATURE;
  lowSupportFlag: boolean;
}

export interface AnalyticsBasketSummaryResponse {
  meta: AnalyticsEnvelopeMeta;
  compatibilityDisclaimer: string;
  relationNature: typeof BASKET_RELATION_NATURE;
  stats: {
    totalCleanChecks: number;
    totalMultiItemChecks: number;
    multiItemChecksSharePct: string;
    directedPairsCount: number;
    undirectedPairsCount: number;
    pairsCoChecksGe3Count: number;
    pairsCoChecksGe5Count: number;
    oosCompanionsPairsCount: number;
    unknownStockCompanionsPairsCount: number;
    lowSupportPairsCount: number;
    jagerDirectedPairsCount: number;
    jagerOosCompanionsPairsCount: number;
  };
}

export interface AnalyticsBasketPairsResponse {
  meta: AnalyticsEnvelopeMeta;
  compatibilityDisclaimer: string;
  relationNature: typeof BASKET_RELATION_NATURE;
  items: BasketPairItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    anchorProductId: string | null;
    anchorCategoryId: string | null;
    preset: string | null;
    minCoChecks: number | null;
    minLift: number | null;
    companionOos: string | null;
    hideLowSupport: boolean;
    search: string | null;
    sortBy: string;
    sortDir: string;
  };
}

export interface ProductStrategicRoleHistoryItemDto {
  id: string;
  productId: string;
  oldRole: StrategicRole;
  newRole: StrategicRole;
  changeSource: StrategicRoleChangeSource;
  suggestedRole: StrategicRole | null;
  reasonCode: string;
  comment: string | null;
  changedByUserId: string;
  changedByName: string | null;
  changedAt: string;
}

export interface UpdateStrategicRoleResponse {
  productId: string;
  oldRole: StrategicRole;
  newRole: StrategicRole;
  isProtectedRole: boolean;
  historyEntry: ProductStrategicRoleHistoryItemDto;
}

export interface AnalyticsStage2b42RecalculateResponse {
  run: AnalyticsCalcRunDto;
  jobId: string;
  deduplicated: boolean;
}
