import { z } from 'zod';
import type { AnalyticsReliabilityStatus } from './analytics.ts';
import type { AnalyticsEnvelopeMeta } from './analytics-stage2b42.ts';
import type { StockHealthStatus } from './analytics-stage2b43.ts';

export const ANALYTICS_FORECAST_JOB_TYPE = 'analytics.rebuild_forecasts';
export const STORE_TOTAL_ENTITY_ID = 'STORE_TOTAL';
export const FORECAST_BOOTSTRAP_ALGORITHM_VERSION = 'markov_bootstrap_v1';
export const DEFAULT_FORECAST_BOOTSTRAP_SEED = 20261218;

export const FORECAST_ENTITY_LEVELS = ['store', 'category', 'product'] as const;
export type ForecastEntityLevel = (typeof FORECAST_ENTITY_LEVELS)[number];

export const FORECAST_MODELS = [
  'add_hw',
  'sba',
  'tsb',
  'ma3',
  's1_policy',
  'naive',
  'none',
] as const;
export type ForecastModel = (typeof FORECAST_MODELS)[number];

export const OVERRIDABLE_FORECAST_MODELS = [
  'add_hw',
  'sba',
  'tsb',
  'ma3',
  's1_policy',
  'naive',
] as const;
export type OverridableForecastModel = (typeof OVERRIDABLE_FORECAST_MODELS)[number];

export const FORECAST_MODEL_LABELS_RU: Record<ForecastModel, string> = {
  add_hw: 'Additive Holt-Winters (AddHW)',
  sba: 'SBA (Syntetos–Boylan)',
  tsb: 'TSB (Teunter–Syntetos–Babai)',
  ma3: 'MA3 (скользящее среднее 3 мес.)',
  s1_policy: 'Политика (S-1, S) для редких SKU',
  naive: 'Naive (базовый ориентир)',
  none: 'Статистический прогноз недоступен',
};

export const LEAD_TIME_SCENARIOS = [7, 14, 30] as const;
export type LeadTimeScenarioDays = (typeof LEAD_TIME_SCENARIOS)[number];

export const SERVICE_LEVEL_QUANTILES = ['q80', 'q90', 'q95'] as const;
export type ServiceLevelQuantile = (typeof SERVICE_LEVEL_QUANTILES)[number];

export const RECOMMENDATION_TYPES = [
  'replenish',
  'monitor_low',
  'protect_long_tail',
  'audit_dead_slow',
  'audit_excess',
  'fix_data',
] as const;
export type RecommendationType = (typeof RECOMMENDATION_TYPES)[number];

export const RECOMMENDATION_TYPE_LABELS_RU: Record<RecommendationType, string> = {
  replenish: 'Пополнение запаса',
  monitor_low: 'Контроль низкого остатка',
  protect_long_tail: 'Защита длинного хвоста / роли',
  audit_dead_slow: 'Аудит неликвида / медленных продаж',
  audit_excess: 'Аудит избыточного запаса',
  fix_data: 'Исправление данных перед решением',
};

export const EXPERT_DECISIONS = ['accept', 'modify', 'reject', 'defer'] as const;
export type ExpertDecision = (typeof EXPERT_DECISIONS)[number];

export const FEEDBACK_REASON_CODES = [
  'strategic_long_tail',
  'supplier_constraint',
  'seasonality_override',
  'model_error',
  'price_change',
  'cashflow_limit',
  'data_issue',
  'other',
] as const;
export type FeedbackReasonCode = (typeof FEEDBACK_REASON_CODES)[number];

export const FORECAST_DISCLAIMER =
  'Прогнозы и рекомендации носят строго консультативный характер (принцип «Эксперт + алгоритм», BR-072). Система НЕ создаёт заказы поставщикам и НЕ меняет остатки автоматически. Все сроки поставки 7/14/30 дней являются сценарными до появления фактических данных (assumed_lead_time = true, статус «Частично»). OnOrder = 0, MOQ и кратность упаковки не известны. Метрика MAPE для прерывистого спроса не применяется.';

export interface ForecastParamsConfig {
  bootstrapSeed: number;
  bootstrapIterations: number;
  bootstrapAlgorithmVersion: string;
  backtestCutoffs: number;
  minMonthsForAddHw: number;
  minMonthsForSbaTsb: number;
  minNonZeroForSbaTsb: number;
  minMonthsForMa3: number;
  s2FallbackBiasLimitPct: number;
  defaultHorizonMonths: number;
  defaultLeadTimeDays: LeadTimeScenarioDays;
  scenarioLeadTimeDays: LeadTimeScenarioDays[];
  excessDocDays: number;
}

export const DEFAULT_FORECAST_PARAMS: ForecastParamsConfig = {
  bootstrapSeed: DEFAULT_FORECAST_BOOTSTRAP_SEED,
  bootstrapIterations: 400,
  bootstrapAlgorithmVersion: FORECAST_BOOTSTRAP_ALGORITHM_VERSION,
  backtestCutoffs: 6,
  minMonthsForAddHw: 24,
  minMonthsForSbaTsb: 6,
  minNonZeroForSbaTsb: 3,
  minMonthsForMa3: 3,
  s2FallbackBiasLimitPct: 25,
  defaultHorizonMonths: 1,
  defaultLeadTimeDays: 14,
  scenarioLeadTimeDays: [7, 14, 30],
  excessDocDays: 270,
};

export interface ServiceLevelTargetConfig {
  alpha: number;
  quantile: ServiceLevelQuantile;
}

export interface ServiceLevelMatrixConfig {
  default: ServiceLevelTargetConfig;
  byRole: Record<string, ServiceLevelTargetConfig>;
  byAbc: Record<string, ServiceLevelTargetConfig>;
  byCategoryId: Record<string, ServiceLevelTargetConfig>;
}

export const DEFAULT_SERVICE_LEVEL_MATRIX: ServiceLevelMatrixConfig = {
  default: { alpha: 0.8, quantile: 'q80' },
  byRole: {
    core: { alpha: 0.95, quantile: 'q95' },
    strategic: { alpha: 0.95, quantile: 'q95' },
    seasonal: { alpha: 0.9, quantile: 'q90' },
    long_tail: { alpha: 0.8, quantile: 'q80' },
    complementary: { alpha: 0.8, quantile: 'q80' },
  },
  byAbc: {
    A: { alpha: 0.95, quantile: 'q95' },
    B: { alpha: 0.9, quantile: 'q90' },
    C: { alpha: 0.8, quantile: 'q80' },
  },
  byCategoryId: {},
};

// --- Shared Zod schemas ---

const booleanQueryParamSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const analyticsForecastsQuerySchema = z.object({
  entityLevel: z.enum(FORECAST_ENTITY_LEVELS).optional(),
  entityId: z.string().trim().min(1).max(100).optional(),
  categoryId: z.string().uuid('Некорректный categoryId').optional(),
  horizonMonths: z.coerce
    .number()
    .int()
    .refine((v) => v === 1 || v === 2 || v === 3, 'horizonMonths должен быть 1, 2 или 3')
    .optional(),
  model: z.enum(FORECAST_MODELS).optional(),
  demandSegment: z.enum(['S0', 'S1', 'S2', 'S3', 'S4']).optional(),
  stockHealth: z
    .enum([
      'insufficient_data',
      'deficit',
      'low',
      'optimal',
      'excess',
      'slow_moving',
      'dead_stock',
    ])
    .optional(),
  strategicRole: z
    .enum(['core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard'])
    .optional(),
  reliabilityStatus: z.enum(['reliable', 'partial_history', 'insufficient_data']).optional(),
  onlyOverridden: booleanQueryParamSchema,
  onlyFallback: booleanQueryParamSchema,
  search: z.string().trim().max(200).optional(),
  sortBy: z
    .enum(['pointForecastQty', 'backtestWape', 'backtestMase', 'recommendedReorderQty', 'entityName'])
    .default('pointForecastQty'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export type AnalyticsForecastsQuery = z.infer<typeof analyticsForecastsQuerySchema>;

export const forecastModelOverrideBodySchema = z
  .object({
    entityLevel: z.enum(FORECAST_ENTITY_LEVELS),
    entityId: z.string().trim().min(1).max(100),
    horizonMonths: z
      .number()
      .int()
      .refine((v) => v === 1 || v === 2 || v === 3, 'horizonMonths должен быть 1, 2 или 3')
      .default(1),
    model: z.enum(OVERRIDABLE_FORECAST_MODELS),
    reason: z.string().trim().min(3, 'Причина переопределения обязательна (минимум 3 символа)').max(1000),
  })
  .strict();

export type ForecastModelOverrideBody = z.infer<typeof forecastModelOverrideBodySchema>;

export const analyticsRecommendationsQuerySchema = z.object({
  recType: z.enum(RECOMMENDATION_TYPES).optional(),
  categoryId: z.string().uuid('Некорректный categoryId').optional(),
  stockHealth: z
    .enum([
      'insufficient_data',
      'deficit',
      'low',
      'optimal',
      'excess',
      'slow_moving',
      'dead_stock',
    ])
    .optional(),
  strategicRole: z
    .enum(['core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard'])
    .optional(),
  reliabilityStatus: z.enum(['reliable', 'partial_history', 'insufficient_data']).optional(),
  leadTimeDays: z.coerce
    .number()
    .int()
    .refine((v) => v === 7 || v === 14 || v === 30, 'leadTimeDays должен быть 7, 14 или 30')
    .default(14),
  onlyActionable: booleanQueryParamSchema,
  search: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export type AnalyticsRecommendationsQuery = z.infer<typeof analyticsRecommendationsQuerySchema>;

export const recommendationIdParamSchema = z.object({
  id: z.string().uuid('Некорректный идентификатор рекомендации (forecast id)'),
});

export const recommendationFeedbackBodySchema = z
  .object({
    expertDecision: z.enum(EXPERT_DECISIONS),
    expertQty: z.number().finite().min(0).max(1_000_000).nullable().optional(),
    reasonCode: z.enum(FEEDBACK_REASON_CODES),
    comment: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.expertDecision === 'modify' && (data.expertQty === undefined || data.expertQty === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Для решения modify требуется указать expertQty',
        path: ['expertQty'],
      });
    }
  });

export type RecommendationFeedbackBody = z.infer<typeof recommendationFeedbackBodySchema>;

// --- DTOs ---

export interface ModelAlternativeDto {
  model: ForecastModel;
  labelRu: string;
  eligible: boolean;
  eligibilityNote: string | null;
  pointForecastQty: string | null;
  q80Qty: string | null;
  q90Qty: string | null;
  q95Qty: string | null;
  backtestWape: string | null;
  backtestMase: string | null;
  backtestBias: string | null;
  backtestPinballQ80: string | null;
  backtestPinballQ90: string | null;
  backtestPinballQ95: string | null;
  backtestObservations: number;
  isBaseline: boolean;
  isRecommended: boolean;
}

export interface RopScenarioDto {
  leadTimeDays: LeadTimeScenarioDays;
  assumedLeadTime: true;
  reliabilityStatus: 'partial_history';
  serviceLevelAlpha: number;
  serviceLevelQuantile: ServiceLevelQuantile;
  expectedDemandL: string;
  safetyStockQty: string;
  reorderPointQty: string;
  availableQty: string;
  onOrderQty: 0;
  moq: null;
  packMultiple: null;
  recommendedReorderQty: string;
  excessRiskWarning: boolean;
  formulaUsed: 'normal_s4' | 'markov_bootstrap_quantile' | 's1_policy_min';
}

export interface RecommendationCard7PointDto {
  decisionType: RecommendationType;
  decisionTypeLabelRu: string;
  summary: string;
  reason: string;
  supportingFacts: {
    windowStart: string | null;
    windowEnd: string | null;
    historyMonthsUsed: number;
    inStockDays: number | null;
    oosDays: number | null;
    adsOos: string | null;
    demandSegment: string | null;
    abcRevenueClass: string | null;
    strategicRole: string;
    isProtectedRole: boolean;
    stockHealth: StockHealthStatus | null;
    currentAvailableQty: string | null;
    stockSyncStatus: string | null;
    modelRecommended: ForecastModel | null;
    modelUsed: ForecastModel | null;
    formulaVersion: string;
    costCoveragePct: string | null;
    leadTimeScenarioDays: LeadTimeScenarioDays | null;
    assumedLeadTime: true;
    serviceLevelAlpha: number | null;
    serviceLevelQuantile: ServiceLevelQuantile | null;
  };
  expectedEffectAndRisks: {
    safetyStockQty: string | null;
    reorderPointQty: string | null;
    recommendedReorderQty: string | null;
    excessRiskWarning: boolean;
    riskNote: string;
  };
  reliabilityAndLimitations: {
    reliabilityStatus: AnalyticsReliabilityStatus;
    uiBadge: string;
    unknownFactors: string[];
    limitationsNote: string;
  };
  expertActions: ReadonlyArray<ExpertDecision>;
}

export interface ForecastItemDto {
  id: string;
  entityLevel: ForecastEntityLevel;
  entityId: string;
  entityName: string;
  sku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  horizonMonths: number;
  demandSegment: string | null;
  abcRevenueClass: string | null;
  strategicRole: string | null;
  stockHealth: StockHealthStatus | null;
  modelRecommended: ForecastModel | null;
  modelUsed: ForecastModel | null;
  modelOverriddenByExpert: boolean;
  modelOverrideReason: string | null;
  overrideId: string | null;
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
  explanation: Record<string, unknown>;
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
  bootstrapSeed: number | null;
  bootstrapAlgorithmVersion: string | null;
  historyMonthsUsed: number;
}

export interface AnalyticsForecastsResponse {
  meta: AnalyticsEnvelopeMeta;
  disclaimer: string;
  costVisible: boolean;
  forecastParams: ForecastParamsConfig;
  summary: {
    totalForecastRows: number;
    storeRows: number;
    categoryRows: number;
    productRows: number;
    s0NullForecastCount: number;
    overriddenCount: number;
    fallbackTriggeredCount: number;
    byModelUsed: Array<{ model: string; count: number }>;
    metricsNote: string;
  };
  items: ForecastItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    entityLevel: string | null;
    entityId: string | null;
    categoryId: string | null;
    horizonMonths: number | null;
    model: string | null;
    demandSegment: string | null;
    stockHealth: string | null;
    strategicRole: string | null;
    reliabilityStatus: string | null;
    onlyOverridden: boolean;
    onlyFallback: boolean;
    search: string | null;
    sortBy: string;
    sortDir: string;
  };
}

export interface RecommendationItemDto {
  id: string;
  productId: string;
  productName: string;
  sku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  recType: RecommendationType;
  recTypeLabelRu: string;
  priority: number;
  stockHealth: StockHealthStatus | null;
  demandSegment: string | null;
  abcRevenueClass: string | null;
  strategicRole: string;
  isProtectedRole: boolean;
  currentAvailableQty: string | null;
  stockSyncStatus: string | null;
  pointForecast1mQty: string | null;
  modelRecommended: ForecastModel | null;
  modelUsed: ForecastModel | null;
  modelOverriddenByExpert: boolean;
  ropBlocked: boolean;
  ropBlockReason: string | null;
  assumedLeadTime: true;
  selectedLeadTimeDays: LeadTimeScenarioDays;
  selectedScenario: RopScenarioDto | null;
  ropScenarios: RopScenarioDto[];
  stockValuePurchase: string | null;
  estimatedMarginPct: string | null;
  card: RecommendationCard7PointDto;
  latestFeedback: RecommendationFeedbackDto | null;
}

export interface AnalyticsRecommendationsResponse {
  meta: AnalyticsEnvelopeMeta;
  disclaimer: string;
  costVisible: boolean;
  selectedLeadTimeDays: LeadTimeScenarioDays;
  summary: {
    totalRecommendations: number;
    byType: Array<{ recType: RecommendationType; labelRu: string; count: number }>;
    blockedRopCount: number;
    withExpertFeedbackCount: number;
    estimatedReplenishQtyTotal: string;
  };
  items: RecommendationItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    recType: string | null;
    categoryId: string | null;
    stockHealth: string | null;
    strategicRole: string | null;
    reliabilityStatus: string | null;
    leadTimeDays: LeadTimeScenarioDays;
    onlyActionable: boolean;
    search: string | null;
  };
}

export interface ForecastModelOverrideResponse {
  override: {
    id: string;
    entityLevel: ForecastEntityLevel;
    entityId: string;
    horizonMonths: number;
    previousModel: string | null;
    overrideModel: OverridableForecastModel;
    reason: string;
    overriddenByUserId: string;
    overriddenAt: string;
    isActive: boolean;
  };
  note: string;
}

export interface RecommendationFeedbackDto {
  id: string;
  calcRunId: string;
  forecastId: string | null;
  productId: string;
  recType: string;
  expertDecision: ExpertDecision;
  expertQty: string | null;
  reasonCode: FeedbackReasonCode;
  comment: string | null;
  decidedByUserId: string;
  decidedAt: string;
  postEvalJson: Record<string, unknown> | null;
}
