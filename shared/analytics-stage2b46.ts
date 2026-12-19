import { z } from 'zod';
import type { RoleCode } from './rbac.ts';

export const UNMET_DEMAND_REASON_CODES = [
  'out_of_stock',
  'not_in_assortment',
  'price_too_high',
  'wrong_specs',
  'waiting_delivery',
  'other',
] as const;

export type UnmetDemandReasonCode = (typeof UNMET_DEMAND_REASON_CODES)[number];

export const UNMET_DEMAND_REASON_LABELS_RU: Record<UnmetDemandReasonCode, string> = {
  out_of_stock: 'Нет в наличии на складе',
  not_in_assortment: 'Нет в ассортименте',
  price_too_high: 'Не устроила цена',
  wrong_specs: 'Не подошли характеристики',
  waiting_delivery: 'Ожидает поступления / предзаказ',
  other: 'Другая причина',
};

export const UNMET_DEMAND_ANALOG_OUTCOMES = [
  'accepted',
  'rejected',
  'not_offered',
  'unknown',
] as const;

export type UnmetDemandAnalogOutcome = (typeof UNMET_DEMAND_ANALOG_OUTCOMES)[number];

export const UNMET_DEMAND_ANALOG_OUTCOME_LABELS_RU: Record<UnmetDemandAnalogOutcome, string> = {
  accepted: 'Аналог принят (продажа спасена)',
  rejected: 'Клиент отказался от аналога',
  not_offered: 'Аналог не предлагался',
  unknown: 'Исход не указан',
};

export const UNMET_DEMAND_CHANNELS = [
  'retail_store',
  'phone',
  'online_chat',
  'site_search',
  'site_notify',
  'other',
] as const;

export type UnmetDemandChannel = (typeof UNMET_DEMAND_CHANNELS)[number];

export const UNMET_DEMAND_CHANNEL_LABELS_RU: Record<UnmetDemandChannel, string> = {
  retail_store: 'Магазин / касса',
  phone: 'Телефон / звонок',
  online_chat: 'Мессенджер / чат',
  site_search: 'Поиск на сайте',
  site_notify: 'Подписка на поступление',
  other: 'Другой канал',
};

export const UNMET_DEMAND_WRITE_ROLES: readonly RoleCode[] = [
  'seller',
  'manager',
  'admin',
  'owner',
] as const;

export const UNMET_DEMAND_DISCLAIMER =
  'Оценка упущенной выручки (EstimatedLostRevenue) является аналитическим ориентиром, исключает случаи принятого аналога, не подменяет неизвестную цену нулём и никогда не включается в фактическую выручку (NetRevenue) или управленческий P&L.';

function emptyStringToNull(val: unknown): unknown {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  }
  return val;
}

function optionalPositiveNumber(val: unknown): unknown {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.length === 0) return null;
    const normalized = trimmed.replace(',', '.');
    const parsed = Number(normalized);
    return parsed;
  }
  return val;
}

const optionalUuidSchema = z.preprocess(
  emptyStringToNull,
  z.string().uuid('Некорректный UUID').nullable(),
);

const optionalTextSchema = (maxLen: number) =>
  z.preprocess(
    emptyStringToNull,
    z.string().max(maxLen, `Максимум ${maxLen} символов`).nullable(),
  );

const optionalPositiveNumericSchema = z.preprocess(
  optionalPositiveNumber,
  z
    .number({ error: 'Должно быть числом' })
    .finite('Некорректное число')
    .positive('Значение должно быть больше нуля')
    .max(100_000_000, 'Слишком большое значение')
    .nullable(),
);

export const createUnmetDemandBodySchema = z
  .object({
    warehouseId: optionalUuidSchema.optional().default(null),
    productId: optionalUuidSchema.optional().default(null),
    categoryId: optionalUuidSchema.optional().default(null),
    freeTextQuery: optionalTextSchema(500).optional().default(null),
    requestedQty: optionalPositiveNumericSchema.optional().default(null),
    reasonCode: z
      .preprocess(emptyStringToNull, z.enum(UNMET_DEMAND_REASON_CODES).nullable())
      .optional()
      .default(null),
    analogOutcome: z
      .preprocess(emptyStringToNull, z.enum(UNMET_DEMAND_ANALOG_OUTCOMES).nullable())
      .optional()
      .default(null),
    offeredProductId: optionalUuidSchema.optional().default(null),
    channel: z
      .preprocess(emptyStringToNull, z.enum(UNMET_DEMAND_CHANNELS).nullable())
      .optional()
      .default(null),
    comment: optionalTextSchema(1000).optional().default(null),
    estimatedUnitPrice: optionalPositiveNumericSchema.optional().default(null),
  })
  .prefault({});

export type CreateUnmetDemandBody = z.infer<typeof createUnmetDemandBodySchema>;

function optionalIsoDateString(val: unknown): unknown {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }
  return val;
}

const dateFilterSchema = z.preprocess(
  optionalIsoDateString,
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата должна быть в формате YYYY-MM-DD')
    .optional(),
);

const optionalUuidFilterSchema = z.preprocess(
  optionalIsoDateString,
  z.string().uuid().optional(),
);

export const listUnmetDemandQuerySchema = z.object({
  from: dateFilterSchema,
  to: dateFilterSchema,
  productId: optionalUuidFilterSchema,
  categoryId: optionalUuidFilterSchema,
  warehouseId: optionalUuidFilterSchema,
  reasonCode: z.preprocess(
    optionalIsoDateString,
    z.enum(UNMET_DEMAND_REASON_CODES).optional(),
  ),
  analogOutcome: z.preprocess(
    optionalIsoDateString,
    z.enum(UNMET_DEMAND_ANALOG_OUTCOMES).optional(),
  ),
  channel: z.preprocess(
    optionalIsoDateString,
    z.enum(UNMET_DEMAND_CHANNELS).optional(),
  ),
  search: z.preprocess(optionalIsoDateString, z.string().max(200).optional()),
  onlyIncomplete: z.coerce.boolean().optional().default(false),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(25),
});

export type ListUnmetDemandQuery = z.infer<typeof listUnmetDemandQuerySchema>;

export const summaryUnmetDemandQuerySchema = z.object({
  from: dateFilterSchema,
  to: dateFilterSchema,
  productId: optionalUuidFilterSchema,
  categoryId: optionalUuidFilterSchema,
  warehouseId: optionalUuidFilterSchema,
  reasonCode: z.preprocess(
    optionalIsoDateString,
    z.enum(UNMET_DEMAND_REASON_CODES).optional(),
  ),
  analogOutcome: z.preprocess(
    optionalIsoDateString,
    z.enum(UNMET_DEMAND_ANALOG_OUTCOMES).optional(),
  ),
  channel: z.preprocess(
    optionalIsoDateString,
    z.enum(UNMET_DEMAND_CHANNELS).optional(),
  ),
  search: z.preprocess(optionalIsoDateString, z.string().max(200).optional()),
});

export type SummaryUnmetDemandQuery = z.infer<typeof summaryUnmetDemandQuerySchema>;

export interface UnmetDemandStockWarehouseDto {
  warehouseId: string;
  warehouseName: string;
  physicalQty: string | null;
  reservedQty: string | null;
  availableQty: string | null;
  syncStatus: string;
}

export interface UnmetDemandStockContextDto {
  totalPhysicalQty: string | null;
  totalReservedQty: string | null;
  totalAvailableQty: string | null;
  syncStatus: 'unknown' | 'synced' | 'partial' | 'missing';
  isUnknown: boolean;
  warehouses: UnmetDemandStockWarehouseDto[];
}

export interface UnmetDemandEntryDto {
  id: string;
  warehouseId: string | null;
  warehouseName: string | null;
  productId: string | null;
  productName: string | null;
  productSku: string | null;
  productRetailPrice: string | null;
  productStock: UnmetDemandStockContextDto | null;
  categoryId: string | null;
  categoryName: string | null;
  freeTextQuery: string | null;
  requestedQty: string | null;
  reasonCode: UnmetDemandReasonCode | null;
  analogOutcome: UnmetDemandAnalogOutcome | null;
  offeredProductId: string | null;
  offeredProductName: string | null;
  offeredProductSku: string | null;
  channel: UnmetDemandChannel | null;
  comment: string | null;
  estimatedUnitPrice: string | null;
  effectiveUnitPrice: string | null;
  estimatedLineLostRevenue: number | null;
  isComplete: boolean;
  createdByUserId: string;
  createdByName: string | null;
  createdAt: string;
}

export interface UnmetDemandMetricsSummaryDto {
  unmetRequestsCount: {
    total: number;
    completeEntriesCount: number;
    incompleteEntriesCount: number;
    withoutReasonCount: number;
    withoutProductCount: number;
    withCatalogProductCount: number;
    withFreeTextCount: number;
  };
  analogAcceptanceRate: {
    acceptanceRatePct: number | null;
    acceptedCount: number;
    rejectedCount: number;
    decidedCount: number;
    notOfferedCount: number;
    unknownOutcomeCount: number;
  };
  estimatedLostRevenue: {
    amountRub: number | null;
    tag: 'estimated_not_revenue';
    disclaimer: string;
    pricedEntriesCount: number;
    unpricedEntriesCount: number;
    excludedAcceptedAnalogCount: number;
    assumedDefaultQtyEntriesCount: number;
    coveragePct: number | null;
  };
  reasonDistribution: Array<{
    reasonCode: UnmetDemandReasonCode | null;
    label: string;
    count: number;
    sharePct: number;
  }>;
  channelDistribution: Array<{
    channel: UnmetDemandChannel | null;
    label: string;
    count: number;
    sharePct: number;
  }>;
  topProducts: Array<{
    productId: string;
    productName: string;
    sku: string | null;
    categoryName: string | null;
    retailPrice: string | null;
    requestsCount: number;
    totalRequestedQty: number;
    acceptedAnalogCount: number;
    estimatedLostRevenueRub: number | null;
    stock: UnmetDemandStockContextDto;
  }>;
  topCategories: Array<{
    categoryId: string;
    categoryName: string;
    requestsCount: number;
    totalRequestedQty: number;
    estimatedLostRevenueRub: number | null;
  }>;
  topFreeTextQueries: Array<{
    queryText: string;
    requestsCount: number;
  }>;
}

export interface UnmetDemandWarehouseOption {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface UnmetDemandListResponse {
  items: UnmetDemandEntryDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  warehouses: UnmetDemandWarehouseOption[];
  defaultWarehouseId: string | null;
  canCreate: boolean;
}

export interface UnmetDemandSummaryResponse {
  summary: UnmetDemandMetricsSummaryDto;
  warehouses: UnmetDemandWarehouseOption[];
  defaultWarehouseId: string | null;
  canCreate: boolean;
  limitationsNote: string;
}
