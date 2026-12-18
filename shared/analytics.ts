import { z } from 'zod';

export const ANALYTICS_METRIC_FAMILIES = [
  'daily_sales',
  'abc_xyz',
  'stock_forecast',
  'seasonality',
  'demand_dynamics',
  'customer_metrics',
  'product_relations',
] as const;

export type AnalyticsMetricFamily = (typeof ANALYTICS_METRIC_FAMILIES)[number];

export const ANALYTICS_RUN_STATUSES = ['queued', 'running', 'completed', 'failed'] as const;
export type AnalyticsRunStatus = (typeof ANALYTICS_RUN_STATUSES)[number];

export const ANALYTICS_RELIABILITY_STATUSES = [
  'reliable',
  'partial_history',
  'insufficient_data',
] as const;
export type AnalyticsReliabilityStatus = (typeof ANALYTICS_RELIABILITY_STATUSES)[number];

export const ANALYTICS_EXCLUSION_LEVELS = [
  'stock_movement',
  'document_item',
  'document',
] as const;
export type AnalyticsExclusionLevel = (typeof ANALYTICS_EXCLUSION_LEVELS)[number];

export const ANALYTICS_EXCLUSION_ENTITY_TYPES = [
  'stock_movement',
  'sale',
  'sale_item',
  'return',
  'return_item',
  'purchase_receipt',
  'stock_adjustment',
] as const;
export type AnalyticsExclusionEntityType = (typeof ANALYTICS_EXCLUSION_ENTITY_TYPES)[number];

export const ANALYTICS_EXCLUSION_SCOPES = ['stock_and_analytics', 'analytics_only'] as const;
export type AnalyticsExclusionScope = (typeof ANALYTICS_EXCLUSION_SCOPES)[number];

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const optionalIsoDateSchema = z
  .string()
  .regex(isoDateRegex, 'Ожидается дата в формате YYYY-MM-DD')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Некорректная календарная дата')
  .optional();

export const analyticsRunsQuerySchema = z.object({
  metricFamily: z.enum(ANALYTICS_METRIC_FAMILIES).optional(),
  status: z.enum(ANALYTICS_RUN_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type AnalyticsRunsQuery = z.infer<typeof analyticsRunsQuerySchema>;

export const analyticsRecalculateBodySchema = z
  .object({
    windowStart: optionalIsoDateSchema,
    windowEnd: optionalIsoDateSchema,
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.windowStart && data.windowEnd) {
        return data.windowStart <= data.windowEnd;
      }
      return true;
    },
    {
      message: 'windowStart не может быть позже windowEnd',
      path: ['windowEnd'],
    },
  );

export type AnalyticsRecalculateBody = z.infer<typeof analyticsRecalculateBodySchema>;

export const analyticsExclusionsQuerySchema = z.object({
  includeRevoked: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  scope: z.enum(ANALYTICS_EXCLUSION_SCOPES).optional(),
  level: z.enum(ANALYTICS_EXCLUSION_LEVELS).optional(),
  entityType: z.enum(ANALYTICS_EXCLUSION_ENTITY_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export type AnalyticsExclusionsQuery = z.infer<typeof analyticsExclusionsQuerySchema>;

export const createAnalyticsExclusionBodySchema = z
  .object({
    exclusionLevel: z.enum(ANALYTICS_EXCLUSION_LEVELS),
    entityType: z.enum(ANALYTICS_EXCLUSION_ENTITY_TYPES),
    stockMovementId: z.string().uuid().optional(),
    documentItemId: z.string().uuid().optional(),
    documentId: z.string().uuid().optional(),
    externalId: z.string().trim().min(1).max(255).optional(),
    exclusionScope: z.enum(ANALYTICS_EXCLUSION_SCOPES),
    reason: z.string().trim().min(2).max(200),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.exclusionLevel === 'stock_movement') {
      if (!data.stockMovementId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для уровня stock_movement требуется stockMovementId',
          path: ['stockMovementId'],
        });
      }
      if (data.entityType !== 'stock_movement') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для уровня stock_movement entityType должен быть stock_movement',
          path: ['entityType'],
        });
      }
    } else if (data.exclusionLevel === 'document_item') {
      if (!data.documentItemId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для уровня document_item требуется documentItemId',
          path: ['documentItemId'],
        });
      }
      if (data.entityType !== 'sale_item' && data.entityType !== 'return_item') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для уровня document_item entityType должен быть sale_item или return_item',
          path: ['entityType'],
        });
      }
    } else if (data.exclusionLevel === 'document') {
      if (!data.documentId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для уровня document требуется documentId',
          path: ['documentId'],
        });
      }
      if (
        data.entityType !== 'sale' &&
        data.entityType !== 'return' &&
        data.entityType !== 'purchase_receipt' &&
        data.entityType !== 'stock_adjustment'
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Для уровня document entityType должен быть sale, return, purchase_receipt или stock_adjustment',
          path: ['entityType'],
        });
      }
    }
  });

export type CreateAnalyticsExclusionBody = z.infer<typeof createAnalyticsExclusionBodySchema>;

export const revokeAnalyticsExclusionBodySchema = z
  .object({
    revokeNote: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();

export type RevokeAnalyticsExclusionBody = z.infer<typeof revokeAnalyticsExclusionBodySchema>;

export const analyticsExclusionIdParamSchema = z.object({
  id: z.string().uuid('Некорректный идентификатор исключения'),
});

export interface AnalyticsCalcRunDto {
  id: string;
  metricFamily: AnalyticsMetricFamily;
  formulaVersion: string;
  periodStart: string;
  periodEnd: string;
  windowStart: string | null;
  windowEnd: string | null;
  storeTimezone: string;
  sourceTables: string[];
  paramsSnapshot: Record<string, unknown>;
  exclusionsApplied: Array<Record<string, unknown>>;
  requestedByUserId: string | null;
  backgroundJobId: string | null;
  historyDaysAvailable: number;
  completenessPct: string | null;
  reliabilityStatus: AnalyticsReliabilityStatus;
  missingCostRowsCount: number;
  openDiscrepanciesCount: number;
  limitationsNote: string | null;
  status: AnalyticsRunStatus;
  isPublished: boolean;
  publishedAt: string | null;
  requestSeq: number;
  rowsProductMetrics: number;
  rowsSalesMetrics: number;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
}

export interface AnalyticsExcludedDocumentDto {
  id: string;
  exclusionLevel: AnalyticsExclusionLevel;
  stockMovementId: string | null;
  documentItemId: string | null;
  documentId: string | null;
  entityType: AnalyticsExclusionEntityType;
  externalId: string | null;
  exclusionScope: AnalyticsExclusionScope;
  reason: string;
  note: string | null;
  isActive: boolean;
  excludedByUserId: string | null;
  createdAt: string;
  revokedByUserId: string | null;
  revokedAt: string | null;
  revokeNote: string | null;
}

export interface AnalyticsRecalculateResponse {
  run: AnalyticsCalcRunDto;
  jobId: string;
  deduplicated: boolean;
}
