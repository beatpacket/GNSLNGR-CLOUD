import { z } from 'zod';
import type { PermissionCode } from './rbac.ts';

/* -------------------------------------------------------------------------- */
/* Widget Registry                                                            */
/* -------------------------------------------------------------------------- */

export type DashboardWidgetId =
  | 'sales_total'
  | 'profit_metrics'
  | 'sales_chart'
  | 'sales_groups'
  | 'cash_shift'
  | 'cash_receipts'
  | 'kpi_supplies'
  | 'kpi_warehouse'
  | 'kpi_returns'
  | 'kpi_finance'
  | 'quick_actions'
  | 'events_feed'
  | 'completed_feed'
  | 'control_overdue'
  | 'control_replenishment'
  | 'control_stock_risk'
  | 'control_missed_demand'
  | 'control_finance_debts'
  | 'control_discrepancies_kkt'
  | 'control_abc_focus'
  | 'control_forecast_month'
  | 'control_dead_stock'
  | 'notifications';

export type DashboardWidgetGroup =
  | 'sales'
  | 'cash'
  | 'kpi'
  | 'actions'
  | 'events'
  | 'analytics'
  | 'header';

export interface DashboardWidgetDefinition {
  id: DashboardWidgetId;
  group: DashboardWidgetGroup;
  label: string;
  description: string;
  systemDefault: boolean;
  /** Any of these permissions grants access (empty = any authenticated user). */
  requiredAnyPermissions: readonly PermissionCode[];
  /** Indicates the widget contains purchase cost / profit data masked without cost access. */
  hasCostData: boolean;
}

export const WIDGET_REGISTRY: readonly DashboardWidgetDefinition[] = [
  {
    id: 'sales_total',
    group: 'sales',
    label: 'Основная сумма продаж',
    description: 'Крупный показатель выбранной метрики за период (неделя, месяц, год или свой диапазон).',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'sales.read'],
    hasCostData: true,
  },
  {
    id: 'profit_metrics',
    group: 'sales',
    label: 'Переключатель показателей выручки',
    description: 'Оборот, Чистая, Прибыль, Маржа, Возвраты и Средний чек. Можно выбрать нужные или скрыть все.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'sales.read'],
    hasCostData: true,
  },
  {
    id: 'sales_chart',
    group: 'sales',
    label: 'График продаж по категориям',
    description: 'Столбчатый график по реальным товарным группам (до 10 цветов + «Прочее» и «Без категории»).',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'sales.read'],
    hasCostData: false,
  },
  {
    id: 'sales_groups',
    group: 'sales',
    label: 'Легенда категорий с точками',
    description: 'Фильтрация графика по реальным категориям выбранного периода.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'sales.read'],
    hasCostData: false,
  },
  {
    id: 'cash_shift',
    group: 'cash',
    label: 'Текущая кассовая смена',
    description: 'Состояние открытой или последней смены POS без подстановки фиктивных данных.',
    systemDefault: true,
    requiredAnyPermissions: ['pos.operate', 'pos.fiscal.read', 'pos.kkt.manage', 'pos.fiscal.reconcile'],
    hasCostData: false,
  },
  {
    id: 'cash_receipts',
    group: 'cash',
    label: 'Чеки кассовой смены',
    description: 'Реальные продажи и возвраты смены со статусом фискализации.',
    systemDefault: true,
    requiredAnyPermissions: ['pos.operate', 'pos.fiscal.read', 'pos.kkt.manage', 'pos.fiscal.reconcile'],
    hasCostData: false,
  },
  {
    id: 'kpi_supplies',
    group: 'kpi',
    label: 'ПОСТАВКИ',
    description: 'Открытые и частично принятые заказы поставщикам (ожидаемое поступление).',
    systemDefault: true,
    requiredAnyPermissions: ['purchases.read'],
    hasCostData: true,
  },
  {
    id: 'kpi_warehouse',
    group: 'kpi',
    label: 'СКЛАД',
    description: 'Розничная оценка остатков и общая закупочная стоимость (FIFO-слои + справочная цена закупки для остатков без партий).',
    systemDefault: true,
    requiredAnyPermissions: ['inventory.read'],
    hasCostData: true,
  },
  {
    id: 'kpi_returns',
    group: 'kpi',
    label: 'ВОЗВРАТЫ',
    description: 'Незавершённые возвраты покупателей (черновик, на проверке).',
    systemDefault: true,
    requiredAnyPermissions: ['sales.read'],
    hasCostData: false,
  },
  {
    id: 'kpi_finance',
    group: 'kpi',
    label: 'ФИНАНСЫ',
    description: 'Раздельная дебиторская (AR) и кредиторская (AP) задолженность по неоплаченным обязательствам.',
    systemDefault: true,
    requiredAnyPermissions: ['finance.read'],
    hasCostData: false,
  },
  {
    id: 'quick_actions',
    group: 'actions',
    label: 'Плитки быстрых действий',
    description: 'Быстрый переход к формам создания упущенного спроса, приёмки, возврата, продажи и товара.',
    systemDefault: true,
    requiredAnyPermissions: [],
    hasCostData: false,
  },
  {
    id: 'control_overdue',
    group: 'analytics',
    label: 'Просрочено и контроль',
    description: 'Сводка просроченных задач, расхождений склада и проблемных чеков ККТ вместо общей ленты событий.',
    systemDefault: true,
    requiredAnyPermissions: [],
    hasCostData: false,
  },
  {
    id: 'control_replenishment',
    group: 'analytics',
    label: 'Пополнение и заказы',
    description: 'Товары, рекомендованные аналитикой к дозакупке, и открытые заказы поставщикам.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'purchases.read'],
    hasCostData: false,
  },
  {
    id: 'control_stock_risk',
    group: 'analytics',
    label: 'Дефицит и здоровье склада',
    description: 'Позиции в дефиците, с низким остатком и товары с неполными данными по остаткам.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'inventory.read'],
    hasCostData: false,
  },
  {
    id: 'control_missed_demand',
    group: 'analytics',
    label: 'Упущенный спрос',
    description: 'Количество зафиксированных отказов и оценка недополученной выручки.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'sales.read'],
    hasCostData: false,
  },
  {
    id: 'control_finance_debts',
    group: 'analytics',
    label: 'Финансовые долги (нам / мы)',
    description: 'Сравнение дебиторской и кредиторской задолженности с выделением просроченных сумм.',
    systemDefault: true,
    requiredAnyPermissions: ['finance.read'],
    hasCostData: false,
  },
  {
    id: 'control_discrepancies_kkt',
    group: 'analytics',
    label: 'Несхождения и касса',
    description: 'Открытые расхождения остатков, минусовые позиции и ошибки фискализации чеков ККТ.',
    systemDefault: true,
    requiredAnyPermissions: ['inventory.read', 'pos.operate', 'pos.fiscal.read'],
    hasCostData: false,
  },
  {
    id: 'control_abc_focus',
    group: 'analytics',
    label: 'ABC-фокус ассортимента',
    description: 'Распределение товаров по вкладу в выручку: ключевая группа A, средняя B и хвост C.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read'],
    hasCostData: false,
  },
  {
    id: 'control_forecast_month',
    group: 'analytics',
    label: 'Прогноз продаж на месяц',
    description: 'Ожидаемый объём продаж магазина на ближайший месяц по модели аналитики.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read'],
    hasCostData: false,
  },
  {
    id: 'control_dead_stock',
    group: 'analytics',
    label: 'Неликвид и заморожено',
    description: 'Деньги, замороженные в медленных и неликвидных остатках без активных продаж.',
    systemDefault: true,
    requiredAnyPermissions: ['analytics.read', 'inventory.read'],
    hasCostData: true,
  },
  {
    id: 'events_feed',
    group: 'events',
    label: 'СОБЫТИЕ (архив на главной)',
    description: 'Перенесено в левое меню «События». Можно включить обратно на главной вручную.',
    systemDefault: false,
    requiredAnyPermissions: [],
    hasCostData: false,
  },
  {
    id: 'completed_feed',
    group: 'events',
    label: 'ГОТОВО (завершённые)',
    description: 'Перенесено в левое меню «События». Можно включить обратно на главной вручную.',
    systemDefault: false,
    requiredAnyPermissions: [],
    hasCostData: false,
  },
  {
    id: 'notifications',
    group: 'header',
    label: 'Уведомления в шапке',
    description: 'Колокольчик оперативных уведомлений с персональными статусами прочтения.',
    systemDefault: true,
    requiredAnyPermissions: [],
    hasCostData: false,
  },
] as const;

export const ALL_WIDGET_IDS: readonly DashboardWidgetId[] = WIDGET_REGISTRY.map((w) => w.id);

export const WIDGET_GROUP_LABELS: Record<DashboardWidgetGroup, string> = {
  sales: 'Продажи и график',
  cash: 'Касса (POS)',
  kpi: 'Ключевые показатели',
  actions: 'Быстрые действия',
  analytics: 'Контроль и аналитика',
  events: 'Лента событий (перенесено в меню)',
  header: 'Верхняя панель',
};

export function hasWidgetRbacAccess(
  widget: DashboardWidgetDefinition,
  permissions: readonly PermissionCode[],
): boolean {
  if (widget.requiredAnyPermissions.length === 0) return true;
  return widget.requiredAnyPermissions.some((p) => permissions.includes(p));
}

export function canUserViewDashboardCost(permissions: readonly PermissionCode[]): boolean {
  return permissions.includes('purchases.read') || permissions.includes('finance.read');
}

export function computeEffectiveWidgetVisibility(params: {
  permissions: readonly PermissionCode[];
  orgConfig?: Partial<Record<string, boolean>>;
  userConfig?: Partial<Record<string, boolean>>;
}): Record<DashboardWidgetId, boolean> {
  const result = {} as Record<DashboardWidgetId, boolean>;
  for (const w of WIDGET_REGISTRY) {
    const rbacAllowed = hasWidgetRbacAccess(w, params.permissions);
    const userVal = params.userConfig?.[w.id];
    const orgVal = params.orgConfig?.[w.id];
    result[w.id] = rbacAllowed && (userVal ?? orgVal ?? w.systemDefault);
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Sales Metrics (clear, non-overlapping labels; all toggleable)             */
/* -------------------------------------------------------------------------- */

export type DashboardSalesMetric = 'gross' | 'net' | 'profit' | 'margin' | 'avg_check' | 'returns';
export type DashboardPeriodKey = 'week' | 'month' | 'year' | 'custom';

export interface SalesMetricOption {
  id: DashboardSalesMetric;
  label: string;
  hint: string;
  unit: 'rub' | 'pct';
  requiresCostAccess: boolean;
}

export const DASHBOARD_METRIC_OPTIONS: readonly SalesMetricOption[] = [
  { id: 'gross', label: 'Оборот', hint: 'Сумма всех проведённых продаж до вычета возвратов', unit: 'rub', requiresCostAccess: false },
  { id: 'profit', label: 'Прибыль', hint: 'Выручка минус себестоимость проданных товаров', unit: 'rub', requiresCostAccess: true },
  { id: 'returns', label: 'Возвраты', hint: 'Сумма оформленных возвратов покупателей за период', unit: 'rub', requiresCostAccess: false },
  { id: 'avg_check', label: 'Ср. чек', hint: 'Оборот, делённый на количество проведённых чеков', unit: 'rub', requiresCostAccess: false },
  { id: 'net', label: 'Чистая выручка', hint: 'Оборот минус возвраты покупателей', unit: 'rub', requiresCostAccess: false },
  { id: 'margin', label: 'Маржа %', hint: 'Доля прибыли в выручке (в процентах)', unit: 'pct', requiresCostAccess: true },
] as const;

export const DASHBOARD_CATEGORY_PALETTE = [
  {
    key: 'sky',
    barClass: 'bg-sky-500 dark:bg-sky-400',
    dotClass: 'bg-sky-500 dark:bg-sky-400',
  },
  {
    key: 'violet',
    barClass: 'bg-violet-500 dark:bg-violet-400',
    dotClass: 'bg-violet-500 dark:bg-violet-400',
  },
  {
    key: 'emerald',
    barClass: 'bg-emerald-500 dark:bg-emerald-400',
    dotClass: 'bg-emerald-500 dark:bg-emerald-400',
  },
  {
    key: 'amber',
    barClass: 'bg-amber-500 dark:bg-amber-400',
    dotClass: 'bg-amber-500 dark:bg-amber-400',
  },
  {
    key: 'rose',
    barClass: 'bg-rose-400 dark:bg-rose-400',
    dotClass: 'bg-rose-400 dark:bg-rose-400',
  },
  {
    key: 'cyan',
    barClass: 'bg-cyan-500 dark:bg-cyan-400',
    dotClass: 'bg-cyan-500 dark:bg-cyan-400',
  },
  {
    key: 'indigo',
    barClass: 'bg-indigo-500 dark:bg-indigo-400',
    dotClass: 'bg-indigo-500 dark:bg-indigo-400',
  },
  {
    key: 'teal',
    barClass: 'bg-teal-500 dark:bg-teal-400',
    dotClass: 'bg-teal-500 dark:bg-teal-400',
  },
  {
    key: 'orange',
    barClass: 'bg-orange-500 dark:bg-orange-400',
    dotClass: 'bg-orange-500 dark:bg-orange-400',
  },
  {
    key: 'pink',
    barClass: 'bg-pink-500 dark:bg-pink-400',
    dotClass: 'bg-pink-500 dark:bg-pink-400',
  },
  {
    key: 'slate',
    barClass: 'bg-slate-400 dark:bg-slate-500',
    dotClass: 'bg-slate-400 dark:bg-slate-500',
  },
  {
    key: 'zinc',
    barClass: 'bg-zinc-400 dark:bg-zinc-500',
    dotClass: 'bg-zinc-400 dark:bg-zinc-500',
  },
] as const;

export type DashboardCategoryColorKey = (typeof DASHBOARD_CATEGORY_PALETTE)[number]['key'];

export function getCategoryPaletteByKey(key: string) {
  return (
    DASHBOARD_CATEGORY_PALETTE.find((p) => p.key === key) ??
    DASHBOARD_CATEGORY_PALETTE[DASHBOARD_CATEGORY_PALETTE.length - 1]!
  );
}

/* -------------------------------------------------------------------------- */
/* Quick Actions                                                              */
/* -------------------------------------------------------------------------- */

export type QuickActionId =
  | 'missed-demand'
  | 'receive'
  | 'return'
  | 'write-off'
  | 'ship'
  | 'sale'
  | 'create-product';

export interface DashboardPreferences {
  defaultPeriod?: DashboardPeriodKey;
  showBarLabels?: boolean;
  hiddenMetrics?: DashboardSalesMetric[];
  hiddenQuickActions?: QuickActionId[];
  maxCategories?: number;
  hiddenCategoryIds?: string[];
  includePreCutoverTests?: boolean;
}

export const ORG_DASHBOARD_SETTINGS_KEY = 'dashboard.org_defaults';

/* -------------------------------------------------------------------------- */
/* Events & Notifications                                                     */
/* -------------------------------------------------------------------------- */

export type DashboardEventCategoryId =
  | 'purchases'
  | 'sales'
  | 'returns'
  | 'inventory'
  | 'pos'
  | 'finance'
  | 'missed_demand'
  | 'catalog'
  | 'audit';

export type DashboardEventSource =
  | 'purchase_orders'
  | 'purchase_receipts'
  | 'sales'
  | 'returns'
  | 'inventory_discrepancies'
  | 'inventory_negative_stock_queue'
  | 'fiscal_attempts'
  | 'cash_shifts'
  | 'financial_obligations'
  | 'unmet_demand_entries'
  | 'catalog_missing_photos'
  | 'audit_logs';

export type DashboardEventSeverity = 'info' | 'warning' | 'critical';
export type DashboardEventBucket = 'active' | 'overdue' | 'completed' | 'all';

export interface DashboardEventGroupMetaDto {
  stream?: 'ledger_reconciliation' | 'reservation_conflict' | 'inventory_audit';
  warehouseId?: string | null;
  warehouseName?: string | null;
  probableCause?: string | null;
  relatedDocumentId?: string | null;
}

export interface DashboardEventDto {
  eventKey: string;
  source: DashboardEventSource;
  sourceEntityId: string;
  categoryId: DashboardEventCategoryId;
  categoryLabel: string;
  severity: DashboardEventSeverity;
  title: string;
  detail: string;
  valueLabel: string | null;
  occurredAt: string;
  clockTime: string;
  dateLabel: string;
  dueDate: string | null;
  ownerName: string | null;
  statusLabel: string;
  targetPath: string;
  targetLabel: string;
  completed: boolean;
  overdue: boolean;
  deferredUntilDate: string | null;
  isGrouped?: boolean;
  groupCount?: number;
  criticalCount?: number;
  inStockCount?: number;
  pendingCount?: number;
  groupMeta?: DashboardEventGroupMetaDto;
}

export interface DashboardEventsResponse {
  timezone: string;
  todayDate: string;
  grouped: boolean;
  includeAudit: boolean;
  items: DashboardEventDto[];
  counts: {
    active: number;
    overdue: number;
    completed: number;
    all: number;
  };
  limit: number;
  offset: number;
  hasMore: boolean;
}

export type NotificationState = 'new' | 'read' | 'resolved' | 'dismissed';

export interface NotificationItemDto {
  notificationKey: string;
  source: DashboardEventSource;
  sourceEntityId: string;
  categoryId: DashboardEventCategoryId;
  categoryLabel: string;
  severity: DashboardEventSeverity;
  title: string;
  detail: string;
  occurredAt: string;
  clockTime: string;
  dateLabel: string;
  targetPath: string;
  state: NotificationState;
  readAt: string | null;
  dismissedAt: string | null;
}

export interface NotificationsListResponse {
  timezone: string;
  items: NotificationItemDto[];
  unreadCount: number;
  criticalCount: number;
  totalCount: number;
}

/* -------------------------------------------------------------------------- */
/* Dashboard API DTOs                                                         */
/* -------------------------------------------------------------------------- */

export interface DashboardSettingsResponse {
  widgetVisibility: Record<DashboardWidgetId, boolean>;
  userConfig: Partial<Record<DashboardWidgetId, boolean>>;
  orgConfig: Partial<Record<DashboardWidgetId, boolean>>;
  widgetOrder: DashboardWidgetId[];
  preferences: DashboardPreferences;
  version: number;
  canManageOrgDefaults: boolean;
  rbacAllowed: Record<DashboardWidgetId, boolean>;
  costVisible: boolean;
}

export interface DashboardKpiSuppliesDto {
  openOrdersCount: number;
  partialOrdersCount: number;
  totalRemainingQty: string;
  totalRemainingAmount: string;
}

export interface DashboardKpiWarehouseDto {
  totalSkuWithStock: number;
  stockUnknownCount: number;
  retailValuation: string;
  retailUnvaluedSkuCount: number;
  costVisible: boolean;
  fifoValuation: string | null;
  fifoValuedQty: string | null;
  fifoUnvaluedQty: string | null;
  fifoUnvaluedSkuCount: number | null;
  unknownCostLayerCount: number | null;
  estimatedPurchaseValuation?: string | null;
  estimatedPurchaseValuedSkuCount?: number | null;
  estimatedPurchaseUnvaluedSkuCount?: number | null;
  estimatedPurchaseFromFifoValuation?: string | null;
  estimatedPurchaseFromRefValuation?: string | null;
}

export interface DashboardKpiReturnsDto {
  unfinishedCount: number;
  draftCount: number;
  pendingReviewCount: number;
  totalAmount: string;
}

export interface DashboardKpiFinanceDto {
  receivablesTotal: string;
  payablesTotal: string;
  customerPrepaymentsTotal: string;
  overdueReceivablesTotal: string;
  overduePayablesTotal: string;
  overdueCount: number;
  openObligationsCount: number;
}

export interface DashboardSummaryResponse {
  timezone: string;
  generatedAt: string;
  costVisible: boolean;
  settings: DashboardSettingsResponse;
  kpis: {
    supplies: DashboardKpiSuppliesDto | null;
    warehouse: DashboardKpiWarehouseDto | null;
    returns: DashboardKpiReturnsDto | null;
    finance: DashboardKpiFinanceDto | null;
  };
}

export interface DashboardCategoryMetaDto {
  id: string; // UUID or '__other__' or '__uncategorized__'
  label: string;
  colorKey: DashboardCategoryColorKey;
  totalGross: string;
}

export interface DashboardSalesBucketDto {
  id: string;
  label: string;
  showLabel: boolean;
  fullLabel: string;
  dateFrom: string;
  dateTo: string;
  grossAmount: string;
  returnsAmount: string;
  netAmount: string;
  checksCount: number;
  categoryGross: Record<string, string>;
  categoryNet: Record<string, string>;
}

export interface DashboardSalesResponse {
  timezone: string;
  period: DashboardPeriodKey;
  dateFrom: string;
  dateTo: string;
  granularity: 'day' | 'month';
  costVisible: boolean;
  exclusionsApplied: boolean;
  includesPreCutoverTests?: boolean;
  categories: DashboardCategoryMetaDto[];
  buckets: DashboardSalesBucketDto[];
  totals: {
    grossAmount: string;
    returnsAmount: string;
    netAmount: string;
    checksCount: number;
    avgCheckAmount: string | null;
    profitAmount: string | null;
    coveredRevenueAmount: string | null;
    costCoveragePct: string | null;
    missingCostRowsCount: number;
    marginPct: string | null;
  };
  channels?: DashboardSalesChannelsDto;
}

export interface DashboardServiceSaleItemDto {
  saleId: string;
  saleNumber: string;
  soldAt: string;
  productName: string;
  qty: string;
  lineTotal: string;
}

export interface DashboardSalesChannelsDto {
  retail: {
    amount: string;
    checksCount: number;
  };
  online: {
    amount: string;
    checksCount: number;
  };
  services: {
    amount: string;
    itemsCount: number;
    checksCount: number;
    items: DashboardServiceSaleItemDto[];
  };
  marketplaces: {
    amount: string;
    checksCount: number;
    ozonAmount: string;
    wbAmount: string;
    yandexAmount: string;
  };
}

export type DashboardPosReceiptStatus =
  | 'fiscalized'
  | 'return'
  | 'pending'
  | 'not_started'
  | 'error'
  | 'unknown_outcome';

export interface DashboardPosReceiptItemDto {
  id: string;
  documentType: 'sale' | 'return';
  documentNumber: string;
  occurredAt: string;
  clockTime: string;
  title: string;
  totalAmount: string;
  paymentMethod: string | null;
  fiscalStatus: DashboardPosReceiptStatus;
  fiscalStatusLabel: string;
  errorCode: string | null;
  targetPath: string;
}

export interface DashboardPosSummaryResponse {
  timezone: string;
  hasOpenShift: boolean;
  shift: {
    id: string;
    shiftNumber: number;
    registerName: string;
    cashierName: string;
    status: 'open' | 'closed';
    openedAt: string;
    closedAt: string | null;
    expectedCash: string | null;
  } | null;
  receipts: DashboardPosReceiptItemDto[];
  totalSalesAmount: string;
  totalReturnsAmount: string;
  netShiftAmount: string;
}

/* -------------------------------------------------------------------------- */
/* Zod Schemas                                                                */
/* -------------------------------------------------------------------------- */

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const optionalBooleanQuerySchema = z.preprocess((v) => {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  return undefined;
}, z.boolean().optional());

export const dashboardSalesQuerySchema = z.object({
  period: z.enum(['week', 'month', 'year', 'custom']).default('week'),
  from: z.string().regex(isoDateRegex).optional(),
  to: z.string().regex(isoDateRegex).optional(),
  includePreCutoverTests: optionalBooleanQuerySchema,
});

export const dashboardWidgetIdSchema = z.enum([
  'sales_total',
  'profit_metrics',
  'sales_chart',
  'sales_groups',
  'cash_shift',
  'cash_receipts',
  'kpi_supplies',
  'kpi_warehouse',
  'kpi_returns',
  'kpi_finance',
  'quick_actions',
  'events_feed',
  'completed_feed',
  'control_overdue',
  'control_replenishment',
  'control_stock_risk',
  'control_missed_demand',
  'control_finance_debts',
  'control_discrepancies_kkt',
  'control_abc_focus',
  'control_forecast_month',
  'control_dead_stock',
  'notifications',
]);

export const quickActionIdSchema = z.enum([
  'missed-demand',
  'receive',
  'return',
  'write-off',
  'ship',
  'sale',
  'create-product',
]);

export const dashboardPreferencesSchema = z.object({
  defaultPeriod: z.enum(['week', 'month', 'year', 'custom']).optional(),
  showBarLabels: z.boolean().optional(),
  hiddenMetrics: z
    .array(z.enum(['gross', 'net', 'profit', 'margin', 'avg_check', 'returns']))
    .max(6)
    .optional(),
  hiddenQuickActions: z.array(quickActionIdSchema).max(7).optional(),
  maxCategories: z.number().int().min(3).max(10).optional(),
  hiddenCategoryIds: z.array(z.string().max(80)).max(50).optional(),
  includePreCutoverTests: z.boolean().optional(),
});

export const patchDashboardSettingsBodySchema = z.object({
  widgetVisibility: z.record(z.string(), z.boolean()).optional(),
  widgetOrder: z.array(dashboardWidgetIdSchema).max(20).optional(),
  preferences: dashboardPreferencesSchema.optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export const patchOrgDashboardSettingsBodySchema = z.object({
  widgetVisibility: z.record(z.string(), z.boolean()),
});

const booleanDefaultFalseSchema = z
  .preprocess(
    (v) => (v === true || v === 'true' ? true : v === false || v === 'false' || v === undefined ? false : v),
    z.boolean(),
  )
  .default(false);

const booleanDefaultTrueSchema = z
  .preprocess(
    (v) => (v === false || v === 'false' ? false : v === true || v === 'true' || v === undefined ? true : v),
    z.boolean(),
  )
  .default(true);

export const dashboardEventsQuerySchema = z.object({
  bucket: z.enum(['active', 'overdue', 'completed', 'all']).default('all'),
  category: z
    .enum([
      'purchases',
      'sales',
      'returns',
      'inventory',
      'pos',
      'finance',
      'missed_demand',
      'catalog',
      'audit',
    ])
    .optional(),
  source: z
    .enum([
      'purchase_orders',
      'purchase_receipts',
      'sales',
      'returns',
      'inventory_discrepancies',
      'inventory_negative_stock_queue',
      'fiscal_attempts',
      'cash_shifts',
      'financial_obligations',
      'unmet_demand_entries',
      'catalog_missing_photos',
      'audit_logs',
    ])
    .optional(),
  severity: z.enum(['info', 'warning', 'critical']).optional(),
  search: z.string().trim().max(120).optional(),
  from: z.string().regex(isoDateRegex).optional(),
  to: z.string().regex(isoDateRegex).optional(),
  includeAudit: booleanDefaultFalseSchema,
  grouped: booleanDefaultTrueSchema,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const deferEventBodySchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export const notificationsQuerySchema = z.object({
  filter: z.enum(['all', 'unread', 'critical']).default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/* -------------------------------------------------------------------------- */
/* Lossless Decimal String Formatting & Discrepancy Labels (Iteration 1)      */
/* -------------------------------------------------------------------------- */

const DECIMAL_STR_RE = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/**
 * Pure string sign parser for PostgreSQL NUMERIC values.
 * Never converts to JS `number`, preserving full arbitrary precision.
 */
export function parseDecimalSign(raw: string | null | undefined): -1 | 0 | 1 {
  if (raw == null) return 0;
  const trimmed = String(raw).trim().replace(',', '.');
  const match = DECIMAL_STR_RE.exec(trimmed);
  if (!match) return 0;
  const sign = match[1];
  const intPart = match[2] ?? '0';
  const fracPart = match[3] ?? '';
  const hasNonZero = /[1-9]/.test(intPart) || /[1-9]/.test(fracPart);
  if (!hasNonZero) return 0;
  return sign === '-' ? -1 : 1;
}

/**
 * Returns exact non-negative decimal string without leading `+`/`-`.
 */
export function absDecimalString(raw: string | null | undefined): string {
  if (raw == null) return '0';
  const trimmed = String(raw).trim().replace(',', '.');
  const match = DECIMAL_STR_RE.exec(trimmed);
  if (!match) return trimmed;
  const intRaw = match[2] ?? '0';
  const intNormalized = intRaw.replace(/^0+(?=\d)/, '') || '0';
  const fracPart = match[3] ?? '';
  return fracPart.length > 0 ? `${intNormalized}.${fracPart}` : intNormalized;
}

/**
 * Formats a PostgreSQL NUMERIC decimal string for Russian UI display without
 * converting to JS number or losing fractional precision.
 * Examples:
 *  - "17.000"  -> "17 шт."
 *  - "1.500"   -> "1,5 шт."
 *  - "0.250"   -> "0,25 шт."
 *  - "-17.000" -> "−17 шт."
 *  - "-0.000"  -> "0 шт."
 */
export function formatQtyRu(
  raw: string | null | undefined,
  options?: { unit?: string | null; abs?: boolean; includePlus?: boolean },
): string {
  if (raw == null) return '—';
  const trimmed = String(raw).trim().replace(',', '.');
  const match = DECIMAL_STR_RE.exec(trimmed);
  if (!match) return options?.unit ? `${trimmed} ${options.unit}` : trimmed;

  const signChar = match[1];
  const intNormalized = (match[2] ?? '0').replace(/^0+(?=\d)/, '') || '0';
  const fracTrimmed = (match[3] ?? '').replace(/0+$/, '');
  const isZero = intNormalized === '0' && fracTrimmed.length === 0;

  const groupedInt = intNormalized.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const body = fracTrimmed.length > 0 ? `${groupedInt},${fracTrimmed}` : groupedInt;

  let prefix = '';
  if (!isZero && !options?.abs) {
    if (signChar === '-') prefix = '−';
    else if (options?.includePlus && signChar === '+') prefix = '+';
  }

  const unit = options?.unit === undefined ? 'шт.' : options.unit;
  return unit ? `${prefix}${body} ${unit}` : `${prefix}${body}`;
}

export type DiscrepancyStreamKey =
  | 'ledger_reconciliation'
  | 'reservation_conflict'
  | 'inventory_audit';

export function getDiscrepancyStreamLabel(stream: string): string {
  switch (stream) {
    case 'ledger_reconciliation':
      return 'Сверка учёта';
    case 'reservation_conflict':
      return 'Конфликт резерва';
    case 'inventory_audit':
      return 'Инвентаризация';
    default:
      return stream;
  }
}

export function describeDiscrepancyDeltaRu(
  stream: string,
  deficitQtyRaw: string,
  expectedQtyRaw?: string | null,
  actualQtyRaw?: string | null,
): {
  categoryLabel: string;
  valueLabel: string;
  explanation: string;
  targetLabel: string;
} {
  const sign = parseDecimalSign(deficitQtyRaw);
  const absQty = formatQtyRu(deficitQtyRaw, { abs: true });
  const expText = expectedQtyRaw != null ? formatQtyRu(expectedQtyRaw) : null;
  const actText = actualQtyRaw != null ? formatQtyRu(actualQtyRaw) : null;
  const pairHint =
    expText && actText ? ` (учёт: ${expText}, факт сверки: ${actText})` : '';

  if (stream === 'ledger_reconciliation') {
    if (sign < 0) {
      return {
        categoryLabel: 'Сверка учёта',
        valueLabel: `+${absQty}`,
        explanation: `По данным сверки фактический остаток выше учётного на ${absQty}${pairHint}.`,
        targetLabel: 'Открыть сверку учёта',
      };
    }
    if (sign > 0) {
      return {
        categoryLabel: 'Сверка учёта',
        valueLabel: `−${absQty}`,
        explanation: `По данным сверки фактический остаток ниже учётного на ${absQty}${pairHint}.`,
        targetLabel: 'Открыть сверку учёта',
      };
    }
    return {
      categoryLabel: 'Сверка учёта',
      valueLabel: '0 шт.',
      explanation: `Количественное расхождение равно 0 шт.${pairHint}.`,
      targetLabel: 'Открыть сверку учёта',
    };
  }

  if (stream === 'reservation_conflict') {
    return {
      categoryLabel: 'Конфликт резерва',
      valueLabel: sign > 0 ? `−${absQty}` : absQty,
      explanation:
        sign > 0
          ? `Для резерва не хватает ${absQty} свободного остатка${pairHint}.`
          : `Проверьте распределение резерва${pairHint}.`,
      targetLabel: 'Открыть конфликты резервов',
    };
  }

  if (stream === 'inventory_audit') {
    if (sign > 0) {
      return {
        categoryLabel: 'Инвентаризация',
        valueLabel: `−${absQty}`,
        explanation: `По итогам инвентаризации недостача ${absQty}${pairHint}.`,
        targetLabel: 'Открыть расхождения инвентаризации',
      };
    }
    if (sign < 0) {
      return {
        categoryLabel: 'Инвентаризация',
        valueLabel: `+${absQty}`,
        explanation: `По итогам инвентаризации излишек ${absQty}${pairHint}.`,
        targetLabel: 'Открыть расхождения инвентаризации',
      };
    }
    return {
      categoryLabel: 'Инвентаризация',
      valueLabel: '0 шт.',
      explanation: `Факт совпал с учётом при инвентаризации${pairHint}.`,
      targetLabel: 'Открыть расхождения инвентаризации',
    };
  }

  return {
    categoryLabel: getDiscrepancyStreamLabel(stream),
    valueLabel: formatQtyRu(deficitQtyRaw),
    explanation: `Расхождение количества: ${formatQtyRu(deficitQtyRaw)}${pairHint}.`,
    targetLabel: 'Открыть расхождения',
  };
}
