import { z } from 'zod';
import type { AnalyticsEnvelopeMeta, StrategicRole } from './analytics-stage2b42.ts';
import { STRATEGIC_ROLES } from './analytics-stage2b42.ts';

export const STOCK_HEALTH_STATUSES = [
  'insufficient_data',
  'deficit',
  'low',
  'optimal',
  'excess',
  'slow_moving',
  'dead_stock',
] as const;

export type StockHealthStatus = (typeof STOCK_HEALTH_STATUSES)[number];

export const STOCK_HEALTH_LABELS_RU: Record<StockHealthStatus, string> = {
  insufficient_data: 'Недостаточно данных',
  deficit: 'Критический дефицит',
  low: 'Низкий запас',
  optimal: 'Оптимальный / Здоровый',
  excess: 'Избыточный запас',
  slow_moving: 'Медленно оборачиваемый',
  dead_stock: 'Потенциальный неликвид',
};

export const STOCK_HEALTH_REASON_CODES = [
  'stock_unknown',
  'negative_balance',
  'physical_vs_ledger_mismatch',
  'multi_warehouse_incomplete',
  'missing_balance',
  'oos_recent_demand_180d',
  'critical_doc_le_14d',
  'low_doc_le_45d',
  'new_arrival_protected',
  'dead_no_sale_365d_no_move_180d',
  'slow_no_sale_180d',
  'slow_rare_demand',
  'excess_doc_gt_270d',
  'oos_6_12m_watch',
  'zero_stock_no_recent_demand',
  'balanced_stock',
] as const;

export type StockHealthReasonCode = (typeof STOCK_HEALTH_REASON_CODES)[number];

export const STOCK_HEALTH_DISCLAIMER =
  'Статусы stock_health являются аналитической диагностикой, а не командами на закупку, списание, уценку или вывод товара из ассортимента. Позиции с защищённой стратегической ролью не подлежат автоматическому выводу.';

export const ANALYTICS_STOCK_HEALTH_JOB_TYPE = 'analytics.rebuild_stock_health';
export const MOS_DAYS_DIVISOR = 30.4375;

export interface StockHealthThresholds {
  profile: string;
  newArrivalDays: number;
  deficitDocDays: number;
  deficitSalesWindowDays: number;
  lowDocDays: number;
  slowNoSaleDays: number;
  deadNoSaleDays: number;
  deadNoMoveDays: number;
  excessDocDays: number;
  minInStockDaysForAds: number;
  minActiveMonthsForExcess: number;
}

export const DEFAULT_STOCK_HEALTH_THRESHOLDS: StockHealthThresholds = {
  profile: 'A',
  newArrivalDays: 90,
  deficitDocDays: 14,
  deficitSalesWindowDays: 180,
  lowDocDays: 45,
  slowNoSaleDays: 180,
  deadNoSaleDays: 365,
  deadNoMoveDays: 180,
  excessDocDays: 270,
  minInStockDaysForAds: 14,
  minActiveMonthsForExcess: 3,
};

const booleanQueryParamSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const INVENTORY_HEALTH_SORT_FIELDS = [
  'stockValuePurchase',
  'stockValueRetail',
  'daysOfStockLeft',
  'turnoverDays',
  'avgDailySalesOos',
  'daysWithoutSales',
  'daysWithoutMovements',
  'daysSinceLastInflow',
  'currentPhysicalQty',
  'inStockRatio',
  'productName',
] as const;

export const analyticsInventoryHealthQuerySchema = z.object({
  stockHealth: z.enum(STOCK_HEALTH_STATUSES).optional(),
  healthReasonCode: z.enum(STOCK_HEALTH_REASON_CODES).optional(),
  strategicRole: z.enum(STRATEGIC_ROLES).optional(),
  categoryId: z.string().uuid('Некорректный categoryId').optional(),
  warehouseId: z.string().uuid('Некорректный warehouseId').optional(),
  search: z.string().trim().max(200).optional(),
  onlyProtected: booleanQueryParamSchema,
  onlyNewArrivals: booleanQueryParamSchema,
  onlyHighGapRisk: booleanQueryParamSchema,
  includeExcluded: booleanQueryParamSchema,
  includeArchived: booleanQueryParamSchema,
  sortBy: z.enum(INVENTORY_HEALTH_SORT_FIELDS).default('stockValueRetail'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export type AnalyticsInventoryHealthQuery = z.infer<typeof analyticsInventoryHealthQuerySchema>;

export interface StockHealthStatusSummaryDto {
  status: StockHealthStatus;
  labelRu: string;
  skuCount: number;
  positiveStockSkuCount: number;
  protectedRoleSkuCount: number;
  stockValuePurchase: string | null;
  stockValuePurchaseKnownSkuCount: number;
  stockValuePurchaseMissingSkuCount: number;
  stockValueRetail: string | null;
  stockValueRetailKnownSkuCount: number;
}

export interface InventoryHealthSummaryDto {
  totalActiveSkuCount: number;
  eligibleSkuCount: number;
  excludedSkuCount: number;
  newArrivalProtectedCount: number;
  insufficientBreakdown: {
    stockUnknown: number;
    negativeBalance: number;
    physicalVsLedgerMismatch: number;
    multiWarehouseIncomplete: number;
    missingBalance: number;
  };
  gapAffectedSkuCount: number;
  baselineDate: string | null;
  baselineNote: string;
  costVisible: boolean;
  valuationCoverage: {
    positiveStockSkuCount: number;
    withPurchasePriceCount: number;
    withLastCostFallbackCount: number;
    missingPurchasePriceCount: number;
    purchasePriceCoveragePct: string;
    totalKnownPurchaseValue: string | null;
    totalKnownRetailValue: string;
    withRetailPriceCount: number;
    valuationNote: string;
  };
  byStatus: StockHealthStatusSummaryDto[];
  oosSummary: {
    skuWithConfirmedInStockDays: number;
    skuWithUnknownStockDays: number;
    avgInStockRatio: string | null;
  };
}

export interface InventoryHealthItemDto {
  productId: string;
  warehouseId: string;
  productName: string;
  sku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  isActiveAtSnapshot: boolean;
  isExcludedFromAssortmentAnalytics: boolean;
  stockHealth: StockHealthStatus;
  stockHealthLabelRu: string;
  healthReasonCode: StockHealthReasonCode;
  healthReasonDetails: Record<string, unknown>;
  isNewArrivalProtected: boolean;
  strategicRole: StrategicRole;
  isProtectedRole: boolean;
  suggestedStrategicRole: StrategicRole | null;
  abcRevenueClass: string | null;
  xyzClass: string | null;
  demandPattern: string;
  currentPhysicalQty: string | null;
  currentReservedQty: string | null;
  currentAvailableQty: string | null;
  stockSyncStatus: string;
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
  basketCompanionsCount: number;
  reliabilityStatus: string;
}

export interface AnalyticsInventoryHealthResponse {
  meta: AnalyticsEnvelopeMeta;
  disclaimer: string;
  thresholds: StockHealthThresholds;
  costVisible: boolean;
  summary: InventoryHealthSummaryDto;
  items: InventoryHealthItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    stockHealth: string | null;
    healthReasonCode: string | null;
    strategicRole: string | null;
    categoryId: string | null;
    warehouseId: string | null;
    search: string | null;
    onlyProtected: boolean;
    onlyNewArrivals: boolean;
    onlyHighGapRisk: boolean;
    includeExcluded: boolean;
    includeArchived: boolean;
    sortBy: string;
    sortDir: string;
  };
}
