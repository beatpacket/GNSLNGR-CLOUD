import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CornerDownRight,
  ImageOff,
  Package,
  PackageMinus,
  PlusSquare,
  Receipt,
  SearchX,
  Settings,
  ShoppingBag,
  Shuffle,
  Truck,
  Undo2,
  Wallet,
  Wrench,
  X,
  ShieldAlert,
} from 'lucide-react';
import {
  DASHBOARD_METRIC_OPTIONS,
  getCategoryPaletteByKey,
  type DashboardEventCategoryId,
  type DashboardEventDto,
  type DashboardEventsResponse,
  type DashboardPeriodKey,
  type DashboardPosReceiptStatus,
  type DashboardPosSummaryResponse,
  type DashboardSalesMetric,
  type DashboardSalesResponse,
  type DashboardSummaryResponse,
  type QuickActionId,
} from '../../../../shared/dashboard.ts';
import type {
  AnalyticsAssortmentResponse,
  AnalyticsForecastsResponse,
  AnalyticsInventoryHealthResponse,
  AnalyticsRecommendationsResponse,
  BrandItem,
  UnmetDemandSummaryResponse,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';
import { apiClient } from '../../services/api.ts';
import { ICON_STROKE } from '../ui/Primitives.tsx';
import { StoreWriteOffModal } from '../inventory/StoreWriteOffModal.tsx';
import { ProductCreateModal } from '../../pages/catalog/ProductCreateModal.tsx';
import { SaleEditorModal } from '../../pages/sales/SaleEditorModal.tsx';
import { ReturnEditorModal } from '../../pages/returns/ReturnEditorModal.tsx';
import { PurchaseReceiptFormModal } from '../../pages/purchases/PurchaseReceiptFormModal.tsx';
import { MissedDemandQuickModal } from './MissedDemandQuickModal.tsx';
import { ControlAnalyticsWidgets } from './ControlAnalyticsWidgets.tsx';

const PERIOD_LABELS: Record<DashboardPeriodKey, string> = {
  week: 'Неделя',
  month: 'Месяц',
  year: 'Год',
  custom: 'Период',
};

const PERIOD_SHORT_LABELS: Record<DashboardPeriodKey, string> = {
  week: 'нед.',
  month: 'мес.',
  year: 'год',
  custom: 'пер.',
};

const PERIOD_OPTIONS: DashboardPeriodKey[] = ['week', 'month', 'year', 'custom'];

interface EventBrickMeta {
  id: DashboardEventCategoryId;
  label: string;
  brickClass: string;
}

const EVENT_BRICK_CATEGORIES: EventBrickMeta[] = [
  { id: 'purchases', label: 'Закупки', brickClass: 'bg-sky-500' },
  { id: 'sales', label: 'Продажи', brickClass: 'bg-emerald-500' },
  { id: 'returns', label: 'Возвраты', brickClass: 'bg-rose-500' },
  { id: 'inventory', label: 'Склад', brickClass: 'bg-orange-500' },
  { id: 'pos', label: 'Касса/ККТ', brickClass: 'bg-amber-500' },
  { id: 'finance', label: 'Финансы', brickClass: 'bg-violet-500' },
];

function renderEventIcon(categoryId: DashboardEventCategoryId) {
  switch (categoryId) {
    case 'purchases':
      return <Truck className="w-3 h-3 text-sky-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'sales':
      return <ShoppingBag className="w-3 h-3 text-emerald-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'returns':
      return <Undo2 className="w-3 h-3 text-rose-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'inventory':
      return <Shuffle className="w-3 h-3 text-orange-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'pos':
      return <Receipt className="w-3 h-3 text-amber-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'finance':
      return <Wallet className="w-3 h-3 text-violet-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'missed_demand':
      return <SearchX className="w-3 h-3 text-amber-600 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'catalog':
      return <ImageOff className="w-3 h-3 text-cyan-600 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'audit':
      return <ShieldAlert className="w-3 h-3 text-slate-500 shrink-0" strokeWidth={ICON_STROKE} />;
  }
}

const RUB_FORMATTER = new Intl.NumberFormat('ru-RU');

function parseNum(raw: string | null | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function formatPlain(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(n)) return '—';
  return RUB_FORMATTER.format(Math.round(n));
}

function formatMoney(value: number | string | null | undefined): string {
  const plain = formatPlain(value);
  return plain === '—' ? '—' : `${plain} ₽`;
}

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function receiptStatusDotClass(status: DashboardPosReceiptStatus): string {
  switch (status) {
    case 'fiscalized':
      return 'bg-emerald-500';
    case 'return':
      return 'bg-violet-500';
    case 'pending':
      return 'bg-amber-500';
    case 'error':
    case 'unknown_outcome':
      return 'bg-rose-500';
    case 'not_started':
      return 'bg-[#b5bbc3] dark:bg-[#555c67]';
  }
}

interface HomeDashboardCache {
  updatedAt: number;
  summary: DashboardSummaryResponse;
  salesWeek: DashboardSalesResponse | null;
  posSummary: DashboardPosSummaryResponse | null;
  eventsData: DashboardEventsResponse | null;
  recsSummary: AnalyticsRecommendationsResponse | null;
  healthSummary: AnalyticsInventoryHealthResponse | null;
  missedSummary: UnmetDemandSummaryResponse | null;
  assortmentSummary: AnalyticsAssortmentResponse | null;
  forecastSummary: AnalyticsForecastsResponse | null;
}

const HOME_CACHE_PREFIX = 'gunslinger_erp_home_cache_v1:';

function readHomeDashboardCache(userId: string | undefined): HomeDashboardCache | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${HOME_CACHE_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HomeDashboardCache>;
    if (!parsed || !parsed.summary || !parsed.summary.settings) return null;
    return {
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      summary: parsed.summary,
      salesWeek: parsed.salesWeek ?? null,
      posSummary: parsed.posSummary ?? null,
      eventsData: parsed.eventsData ?? null,
      recsSummary: parsed.recsSummary ?? null,
      healthSummary: parsed.healthSummary ?? null,
      missedSummary: parsed.missedSummary ?? null,
      assortmentSummary: parsed.assortmentSummary ?? null,
      forecastSummary: parsed.forecastSummary ?? null,
    };
  } catch {
    return null;
  }
}

function writeHomeDashboardCache(userId: string | undefined, cache: HomeDashboardCache): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${HOME_CACHE_PREFIX}${userId}`, JSON.stringify(cache));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

interface HomeDashboardProps {
  onNavigate: (path: string) => void;
}

export function HomeDashboard({ onNavigate }: HomeDashboardProps) {
  const { user, hasPermission } = useAuth();
  const initialCache = useMemo(() => readHomeDashboardCache(user?.id), [user?.id]);
  const initialPrefs = initialCache?.summary.settings.preferences;

  const todayStr = useMemo(() => toIsoDate(new Date()), []);
  const defaultStartStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 13);
    return toIsoDate(d);
  }, []);

  const [period, setPeriod] = useState<DashboardPeriodKey>('week');
  const [customStart, setCustomStart] = useState(defaultStartStr);
  const [customEnd, setCustomEnd] = useState(todayStr);
  const [periodPopoverOpen, setPeriodPopoverOpen] = useState(false);

  const [metricMode, setMetricMode] = useState<DashboardSalesMetric>('gross');
  const [activeCatIds, setActiveCatIds] = useState<Set<string> | null>(null);
  const [hiddenChartCatIds, setHiddenChartCatIds] = useState<Set<string>>(
    () => new Set(initialPrefs?.hiddenCategoryIds ?? []),
  );
  const [hiddenMetricsLocal, setHiddenMetricsLocal] = useState<Set<DashboardSalesMetric>>(
    () => new Set(initialPrefs?.hiddenMetrics ?? []),
  );
  const [maxCategoriesLocal, setMaxCategoriesLocal] = useState<number>(
    () => initialPrefs?.maxCategories ?? 10,
  );
  const [showBarLabels, setShowBarLabels] = useState<boolean>(
    () => initialPrefs?.showBarLabels ?? false,
  );
  const [includeTestsLocal, setIncludeTestsLocal] = useState<boolean>(
    () => initialPrefs?.includePreCutoverTests ?? true,
  );
  const [settingsReady, setSettingsReady] = useState<boolean>(() => Boolean(initialCache));
  const [chartSettingsOpen, setChartSettingsOpen] = useState(false);
  const [hoveredBucket, setHoveredBucket] = useState<number | null>(null);

  const [openKpiInfoId, setOpenKpiInfoId] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<DashboardEventDto | null>(null);
  const [eventCategoryFilter, setEventCategoryFilter] = useState<DashboardEventCategoryId | null>(null);
  const [missedDemandOpen, setMissedDemandOpen] = useState(false);
  const [writeOffOpen, setWriteOffOpen] = useState(false);
  const [createProductOpen, setCreateProductOpen] = useState(false);
  const [createSaleOpen, setCreateSaleOpen] = useState(false);
  const [createReturnOpen, setCreateReturnOpen] = useState(false);
  const [createReceiptOpen, setCreateReceiptOpen] = useState(false);
  const [servicesModalOpen, setServicesModalOpen] = useState(false);
  const [deferBusyKey, setDeferBusyKey] = useState<string | null>(null);

  // Lazy lookup caches for quick creation modals
  const [quickWarehouses, setQuickWarehouses] = useState<WarehouseRecordDto[]>([]);
  const [quickSuppliers, setQuickSuppliers] = useState<WarehouseSupplierOptionDto[]>([]);
  const [quickCategories, setQuickCategories] = useState<Array<{ id: string; label: string }>>([]);
  const [quickBrands, setQuickBrands] = useState<BrandItem[]>([]);

  // Live API states (hydrated synchronously from local cache when available)
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(
    () => initialCache?.summary ?? null,
  );
  const [sales, setSales] = useState<DashboardSalesResponse | null>(
    () => initialCache?.salesWeek ?? null,
  );
  const [posSummary, setPosSummary] = useState<DashboardPosSummaryResponse | null>(
    () => initialCache?.posSummary ?? null,
  );
  const [eventsData, setEventsData] = useState<DashboardEventsResponse | null>(
    () => initialCache?.eventsData ?? null,
  );
  const [recsSummary, setRecsSummary] = useState<AnalyticsRecommendationsResponse | null>(
    () => initialCache?.recsSummary ?? null,
  );
  const [healthSummary, setHealthSummary] = useState<AnalyticsInventoryHealthResponse | null>(
    () => initialCache?.healthSummary ?? null,
  );
  const [missedSummary, setMissedSummary] = useState<UnmetDemandSummaryResponse | null>(
    () => initialCache?.missedSummary ?? null,
  );
  const [assortmentSummary, setAssortmentSummary] = useState<AnalyticsAssortmentResponse | null>(
    () => initialCache?.assortmentSummary ?? null,
  );
  const [forecastSummary, setForecastSummary] = useState<AnalyticsForecastsResponse | null>(
    () => initialCache?.forecastSummary ?? null,
  );
  const cachedWeekSalesRef = useRef<DashboardSalesResponse | null>(
    initialCache?.salesWeek ?? null,
  );

  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesError, setSalesError] = useState<string | null>(null);
  const [posError, setPosError] = useState<string | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const settingsRef = useRef<HTMLDivElement | null>(null);
  const periodRef = useRef<HTMLDivElement | null>(null);
  const kpiSectionRef = useRef<HTMLElement | null>(null);

  const canReadSales =
    hasPermission('analytics.read') || hasPermission('sales.read');
  const canReadPos =
    hasPermission('pos.operate') ||
    hasPermission('pos.fiscal.read') ||
    hasPermission('pos.kkt.manage') ||
    hasPermission('pos.fiscal.reconcile');
  const canCreateMissedDemand = Boolean(
    user?.roles.some((r) => ['seller', 'manager', 'admin', 'owner'].includes(r.code)),
  );
  const canWritePurchases = hasPermission('purchases.write');
  const canWriteSales = hasPermission('sales.write');
  const canWriteReturns = hasPermission('sales.write');
  const canReturnWithoutSale = hasPermission('sales.return_without_sale');
  const canOverridePrice = hasPermission('sales.price_override');
  const canWriteInventory = hasPermission('inventory.write');
  const canWriteProducts = hasPermission('products.write');

  const ensureWarehousesLoaded = useCallback(async () => {
    if (quickWarehouses.length > 0) return;
    try {
      const res = await apiClient.getSalesWarehouses().catch(() => apiClient.getWarehouses());
      setQuickWarehouses(res.items);
    } catch {
      // handled inside modal if empty
    }
  }, [quickWarehouses.length]);

  const ensurePurchaseLookupsLoaded = useCallback(async () => {
    const tasks: Promise<unknown>[] = [];
    if (quickWarehouses.length === 0) {
      tasks.push(
        apiClient
          .getWarehouses()
          .then((res) => setQuickWarehouses(res.items))
          .catch(() => {}),
      );
    }
    if (quickSuppliers.length === 0) {
      tasks.push(
        apiClient
          .getWarehouseSuppliers()
          .then((res) => setQuickSuppliers(res.items))
          .catch(() => {}),
      );
    }
    if (tasks.length > 0) await Promise.all(tasks);
  }, [quickWarehouses.length, quickSuppliers.length]);

  const ensureCatalogLookupsLoaded = useCallback(async () => {
    if (quickCategories.length > 0 || quickBrands.length > 0) return;
    try {
      const [filtersRes, brandsRes] = await Promise.all([
        apiClient.getCatalogFilters(),
        apiClient.getCatalogBrands({ includeInactive: true }).catch(() => ({ items: [] as BrandItem[] })),
      ]);
      setQuickCategories(filtersRes.categories.map((c) => ({ id: c.id, label: c.name })));
      setQuickBrands(brandsRes.items);
    } catch {
      // non-fatal
    }
  }, [quickCategories.length, quickBrands.length]);

  const loadSummary = useCallback(async () => {
    try {
      setSummaryError(null);
      const data = await apiClient.getDashboardSummary();
      setSummary(data);
      if (data.settings.preferences.showBarLabels !== undefined) {
        setShowBarLabels(data.settings.preferences.showBarLabels);
      }
      if (data.settings.preferences.hiddenMetrics) {
        setHiddenMetricsLocal(new Set(data.settings.preferences.hiddenMetrics));
      }
      if (data.settings.preferences.hiddenCategoryIds) {
        setHiddenChartCatIds(new Set(data.settings.preferences.hiddenCategoryIds));
      }
      if (data.settings.preferences.maxCategories) {
        setMaxCategoriesLocal(data.settings.preferences.maxCategories);
      }
      if (data.settings.preferences.includePreCutoverTests !== undefined) {
        setIncludeTestsLocal(data.settings.preferences.includePreCutoverTests);
      }
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : 'Не удалось загрузить сводку');
    } finally {
      setSettingsReady(true);
    }
  }, []);

  const loadSales = useCallback(async () => {
    if (!canReadSales || !settingsReady) return;
    setSalesLoading(true);
    setSalesError(null);
    try {
      const data = await apiClient.getDashboardSales({
        period,
        from: period === 'custom' ? customStart : undefined,
        to: period === 'custom' ? customEnd : undefined,
        includePreCutoverTests: includeTestsLocal,
      });
      setSales(data);
      if (period === 'week') {
        cachedWeekSalesRef.current = data;
      }
      setActiveCatIds(null);
    } catch (err) {
      setSalesError(err instanceof Error ? err.message : 'Не удалось загрузить продажи');
    } finally {
      setSalesLoading(false);
    }
  }, [canReadSales, settingsReady, period, customStart, customEnd, includeTestsLocal]);

  const loadPos = useCallback(async () => {
    if (!canReadPos) return;
    try {
      setPosError(null);
      const data = await apiClient.getDashboardPosSummary();
      setPosSummary(data);
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'Не удалось загрузить данные кассы');
    }
  }, [canReadPos]);

  const loadEvents = useCallback(async () => {
    try {
      setEventsError(null);
      const data = await apiClient.getDashboardEvents({
        bucket: 'all',
        includeAudit: false,
        grouped: true,
        limit: 120,
      });
      setEventsData(data);
    } catch (err) {
      setEventsError(err instanceof Error ? err.message : 'Не удалось загрузить события');
    }
  }, []);

  const canReadAnalytics = hasPermission('analytics.read');

  const loadAnalyticsWidgets = useCallback(async () => {
    if (!canReadAnalytics && !hasPermission('inventory.read') && !hasPermission('sales.read')) {
      return;
    }
    const [rRes, hRes, mRes, aRes, fRes] = await Promise.all([
      canReadAnalytics
        ? apiClient.getAnalyticsRecommendations({ onlyActionable: true, pageSize: 1 }).catch(() => null)
        : Promise.resolve(null),
      canReadAnalytics || hasPermission('inventory.read')
        ? apiClient.getAnalyticsInventoryHealth({ pageSize: 1 }).catch(() => null)
        : Promise.resolve(null),
      canReadAnalytics || hasPermission('sales.read')
        ? apiClient.getMissedDemandSummary().catch(() => null)
        : Promise.resolve(null),
      canReadAnalytics
        ? apiClient.getAnalyticsAssortment({ pageSize: 1 }).catch(() => null)
        : Promise.resolve(null),
      canReadAnalytics
        ? apiClient.getAnalyticsForecasts({ entityLevel: 'store', horizonMonths: 1, pageSize: 1 }).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (rRes) setRecsSummary(rRes);
    if (hRes) setHealthSummary(hRes);
    if (mRes) setMissedSummary(mRes);
    if (aRes) setAssortmentSummary(aRes);
    if (fRes) setForecastSummary(fRes);
  }, [canReadAnalytics, hasPermission]);

  useEffect(() => {
    void loadSummary();
    void loadPos();
    void loadEvents();
    void loadAnalyticsWidgets();
  }, [loadSummary, loadPos, loadEvents, loadAnalyticsWidgets]);

  useEffect(() => {
    void loadSales();
  }, [loadSales]);

  // Persist latest dashboard snapshot for instant next-visit rendering
  useEffect(() => {
    if (!user?.id || !summary) return;
    writeHomeDashboardCache(user.id, {
      updatedAt: Date.now(),
      summary,
      salesWeek: cachedWeekSalesRef.current,
      posSummary,
      eventsData,
      recsSummary,
      healthSummary,
      missedSummary,
      assortmentSummary,
      forecastSummary,
    });
  }, [
    user?.id,
    summary,
    sales,
    posSummary,
    eventsData,
    recsSummary,
    healthSummary,
    missedSummary,
    assortmentSummary,
    forecastSummary,
  ]);

  // Outside click & Escape handlers
  useEffect(() => {
    if (!chartSettingsOpen && !periodPopoverOpen && !openKpiInfoId) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (chartSettingsOpen && settingsRef.current && !settingsRef.current.contains(target)) {
        setChartSettingsOpen(false);
      }
      if (periodPopoverOpen && periodRef.current && !periodRef.current.contains(target)) {
        setPeriodPopoverOpen(false);
      }
      if (openKpiInfoId && kpiSectionRef.current && !kpiSectionRef.current.contains(target)) {
        setOpenKpiInfoId(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [chartSettingsOpen, periodPopoverOpen, openKpiInfoId]);

  useEffect(() => {
    if (!selectedEvent && !openKpiInfoId && !chartSettingsOpen && !servicesModalOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedEvent(null);
        setOpenKpiInfoId(null);
        setChartSettingsOpen(false);
        setServicesModalOpen(false);
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [selectedEvent, openKpiInfoId, chartSettingsOpen, servicesModalOpen]);

  // Visibility flags (strictly RBAC-gated from server settings)
  const vis = summary?.settings.widgetVisibility;
  const costVisible = summary?.costVisible ?? sales?.costVisible ?? false;
  const showSalesTotal = vis ? vis.sales_total : canReadSales;
  const showProfitMetrics = vis ? vis.profit_metrics : canReadSales;
  const showSalesChart = vis ? vis.sales_chart : canReadSales;
  const showSalesGroups = vis ? vis.sales_groups : canReadSales;
  const showCashCard = vis ? vis.cash_shift || vis.cash_receipts : canReadPos;
  const showCashShift = vis ? vis.cash_shift : canReadPos;
  const showCashReceipts = vis ? vis.cash_receipts : canReadPos;
  const showQuickActions = vis ? vis.quick_actions : true;
  const showEventsFeed = vis ? vis.events_feed : false;
  const showCompletedFeed = vis ? vis.completed_feed : false;
  const showControlOverdue = vis ? vis.control_overdue : true;
  const showControlReplenishment = vis ? vis.control_replenishment : canReadAnalytics || hasPermission('purchases.read');
  const showControlStockRisk = vis ? vis.control_stock_risk : canReadAnalytics || hasPermission('inventory.read');
  const showControlMissedDemand = vis ? vis.control_missed_demand : canReadAnalytics || hasPermission('sales.read');
  const showControlFinanceDebts = vis ? vis.control_finance_debts : hasPermission('finance.read');
  const showControlDiscrepanciesKkt = vis ? vis.control_discrepancies_kkt : hasPermission('inventory.read') || canReadPos;
  const showControlAbcFocus = vis ? vis.control_abc_focus : canReadAnalytics;
  const showControlForecastMonth = vis ? vis.control_forecast_month : canReadAnalytics;
  const showControlDeadStock = vis ? vis.control_dead_stock : canReadAnalytics || hasPermission('inventory.read');

  const hiddenQuickActions = useMemo(
    () => new Set<QuickActionId>(summary?.settings.preferences.hiddenQuickActions ?? []),
    [summary?.settings.preferences.hiddenQuickActions],
  );

  // Available metrics (5 max, cost metrics hidden when !costVisible)
  const availableMetrics = useMemo(
    () => DASHBOARD_METRIC_OPTIONS.filter((m) => !m.requiresCostAccess || costVisible),
    [costVisible],
  );

  const displayedMetrics = useMemo(
    () => availableMetrics.filter((m) => !hiddenMetricsLocal.has(m.id)),
    [availableMetrics, hiddenMetricsLocal],
  );

  useEffect(() => {
    if (!availableMetrics.some((m) => m.id === metricMode)) {
      setMetricMode('gross');
    }
  }, [availableMetrics, metricMode]);

  const currentMetricMeta = useMemo(
    () => availableMetrics.find((m) => m.id === metricMode) ?? DASHBOARD_METRIC_OPTIONS[0]!,
    [availableMetrics, metricMode],
  );

  // Categories from real server response
  const serverCategories = sales?.categories ?? [];
  const displayedCategories = useMemo(
    () => serverCategories.filter((c) => !hiddenChartCatIds.has(c.id)),
    [serverCategories, hiddenChartCatIds],
  );
  const enabledCatIds = useMemo(() => {
    if (activeCatIds === null) {
      return new Set(displayedCategories.map((c) => c.id));
    }
    return activeCatIds;
  }, [activeCatIds, displayedCategories]);

  const buckets = sales?.buckets ?? [];
  const isDenseChart = buckets.length > 14;
  const useNetInBars = metricMode === 'net';

  const getBucketCategoryValue = useCallback(
    (bucketIdx: number, catId: string): number => {
      const b = buckets[bucketIdx];
      if (!b) return 0;
      const map = useNetInBars ? b.categoryNet : b.categoryGross;
      return Math.max(0, parseNum(map[catId]));
    },
    [buckets, useNetInBars],
  );

  const maxBucketTotal = useMemo(() => {
    let max = 0;
    for (let i = 0; i < buckets.length; i += 1) {
      let sum = 0;
      for (const c of serverCategories) {
        if (enabledCatIds.has(c.id)) {
          sum += getBucketCategoryValue(i, c.id);
        }
      }
      if (sum > max) max = sum;
    }
    return max > 0 ? max : 1;
  }, [buckets.length, serverCategories, enabledCatIds, getBucketCategoryValue]);

  const heroDisplay = useMemo((): { value: string; unit: string; subnote: string | null } => {
    if (!sales) return { value: '—', unit: currentMetricMeta.unit === 'pct' ? '%' : '₽', subnote: null };
    const t = sales.totals;
    switch (metricMode) {
      case 'gross':
        return { value: formatPlain(t.grossAmount), unit: '₽', subnote: `${t.checksCount} чеков` };
      case 'net':
        return {
          value: formatPlain(t.netAmount),
          unit: '₽',
          subnote: parseNum(t.returnsAmount) > 0 ? `возвраты ${formatMoney(t.returnsAmount)}` : null,
        };
      case 'avg_check':
        return {
          value: t.avgCheckAmount !== null ? formatPlain(t.avgCheckAmount) : '—',
          unit: t.avgCheckAmount !== null ? '₽' : '',
          subnote: `${t.checksCount} чеков`,
        };
      case 'profit':
        return {
          value: t.profitAmount !== null ? formatPlain(t.profitAmount) : '—',
          unit: t.profitAmount !== null ? '₽' : '',
          subnote:
            t.costCoveragePct !== null && t.missingCostRowsCount > 0
              ? `покрытие с/с ${t.costCoveragePct.replace('.', ',')}%`
              : t.missingCostRowsCount > 0
                ? 'себестоимость не заполнена'
                : null,
        };
      case 'margin':
        return {
          value: t.marginPct !== null ? t.marginPct.replace('.', ',') : '—',
          unit: t.marginPct !== null ? '%' : '',
          subnote:
            t.costCoveragePct !== null && t.missingCostRowsCount > 0
              ? `покрытие с/с ${t.costCoveragePct.replace('.', ',')}%`
              : null,
        };
      case 'returns':
        return {
          value: formatPlain(t.returnsAmount),
          unit: '₽',
          subnote: 'возвраты покупателей за период',
        };
    }
  }, [sales, metricMode, currentMetricMeta.unit]);

  // Toggle category filter on chart
  const toggleCategory = (catId: string) => {
    setActiveCatIds((prev) => {
      const current = prev === null ? new Set(displayedCategories.map((c) => c.id)) : new Set(prev);
      if (current.has(catId)) {
        if (current.size === 1) {
          return null;
        }
        current.delete(catId);
      } else {
        current.add(catId);
      }
      return current;
    });
  };

  const persistChartPrefs = useCallback(
    (patch: {
      hiddenMetrics?: DashboardSalesMetric[];
      hiddenCategoryIds?: string[];
      maxCategories?: number;
      showBarLabels?: boolean;
      includePreCutoverTests?: boolean;
    }): Promise<void> => {
      if (!summary) return Promise.resolve();
      return apiClient
        .patchDashboardSettings({
          preferences: {
            ...summary.settings.preferences,
            ...patch,
          },
          expectedVersion: summary.settings.version,
        })
        .then((updated) => {
          setSummary((prev) => (prev ? { ...prev, settings: updated } : prev));
        })
        .catch(() => {
          // keep local state if conflict occurs
        });
    },
    [summary],
  );

  const toggleVisibleChartCat = (catId: string) => {
    setHiddenChartCatIds((prev) => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId);
      else next.add(catId);
      persistChartPrefs({ hiddenCategoryIds: Array.from(next) });
      return next;
    });
  };

  const toggleVisibleMetric = (id: DashboardSalesMetric) => {
    setHiddenMetricsLocal((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
        if (metricMode === id) {
          const fallback = availableMetrics.find((m) => !next.has(m.id));
          if (fallback) setMetricMode(fallback.id);
        }
      }
      persistChartPrefs({ hiddenMetrics: Array.from(next) });
      return next;
    });
  };

  const setAllMetricsVisible = (visible: boolean) => {
    const nextArr = visible ? [] : availableMetrics.map((m) => m.id);
    setHiddenMetricsLocal(new Set(nextArr));
    persistChartPrefs({ hiddenMetrics: nextArr });
  };

  const handleChangeMaxCategories = (count: number) => {
    setMaxCategoriesLocal(count);
    if (!summary) return;
    void apiClient
      .patchDashboardSettings({
        preferences: {
          ...summary.settings.preferences,
          maxCategories: count,
        },
        expectedVersion: summary.settings.version,
      })
      .then((updated) => {
        setSummary((prev) => (prev ? { ...prev, settings: updated } : prev));
        void loadSales();
      })
      .catch(() => {});
  };

  const resetChartSettings = () => {
    setActiveCatIds(null);
    setHiddenChartCatIds(new Set());
    setHiddenMetricsLocal(new Set());
    setMaxCategoriesLocal(10);
    setMetricMode('gross');
    setShowBarLabels(false);
    setIncludeTestsLocal(true);
    setChartSettingsOpen(false);
    void persistChartPrefs({
      hiddenCategoryIds: [],
      hiddenMetrics: [],
      maxCategories: 10,
      showBarLabels: false,
      includePreCutoverTests: true,
    }).then(() => {
      void loadPos();
    });
    void loadSales();
  };

  const applyCustomPreset = (days: number) => {
    const end = new Date();
    const start = new Date(end.getTime() - (days - 1) * 86_400_000);
    setCustomStart(toIsoDate(start));
    setCustomEnd(toIsoDate(end));
    setPeriod('custom');
  };

  // Build 5-column central KPI strip: ПРОДАЖИ (розница), ОНЛАЙН (сайт), УСЛУГИ (РЕМОНТ), МАРКЕТПЛЕЙСЫ (Ozon/WB/ЯМ), СКЛАД (розница / закупка)
  const kpiColumns = useMemo(() => {
    const cols: {
      id: string;
      title: string;
      topValue: string;
      topSuffix?: string;
      bottomValue: string;
      bottomSuffix?: string;
      infoTop: string;
      infoBottom: string;
      note?: string | null;
      path?: string;
      onClick?: () => void;
    }[] = [];

    const periodQuery = sales
      ? `from=${encodeURIComponent(sales.dateFrom)}&to=${encodeURIComponent(sales.dateTo)}`
      : '';
    const periodHint = sales
      ? `${PERIOD_LABELS[period]} (${sales.dateFrom} — ${sales.dateTo})`
      : PERIOD_LABELS[period];
    const ch = sales?.channels;

    if (canReadSales) {
      const retailAmount = ch ? ch.retail.amount : sales?.totals.grossAmount ?? '0';
      const retailChecks = ch ? ch.retail.checksCount : sales?.totals.checksCount ?? 0;
      cols.push({
        id: 'retail_sales',
        title: 'ПРОДАЖИ',
        topValue: formatPlain(retailAmount),
        topSuffix: ' ₽',
        bottomValue: `${formatPlain(retailChecks)}`,
        bottomSuffix: ' чек.',
        infoTop: `Розничные продажи магазина за период: ${periodHint}`,
        infoBottom: `Количество проведённых розничных чеков за выбранный период`,
        path: `/sales?channel=retail_pos${periodQuery ? `&${periodQuery}` : ''}`,
      });

      const onlineAmount = ch?.online.amount ?? '0';
      const onlineChecks = ch?.online.checksCount ?? 0;
      cols.push({
        id: 'online_sales',
        title: 'ОНЛАЙН',
        topValue: formatPlain(onlineAmount),
        topSuffix: ' ₽',
        bottomValue: `${formatPlain(onlineChecks)}`,
        bottomSuffix: ' зак.',
        infoTop: `Продажи через интернет-магазин (сайт) за период: ${periodHint}`,
        infoBottom: `Количество проведённых онлайн-заказов за выбранный период`,
        path: `/sales?channel=online_store${periodQuery ? `&${periodQuery}` : ''}`,
      });

      const servicesAmount = ch?.services.amount ?? '0';
      const servicesCount = ch?.services.itemsCount ?? 0;
      cols.push({
        id: 'services',
        title: 'УСЛУГИ',
        topValue: formatPlain(servicesAmount),
        topSuffix: ' ₽',
        bottomValue: `${formatPlain(servicesCount)}`,
        bottomSuffix: ' рем.',
        infoTop: `Продажи по позиции «РЕМОНТ» и услугам за период: ${periodHint}`,
        infoBottom: `Нажмите на блок, чтобы открыть список продаж по ремонту за выбранный период`,
        onClick: () => setServicesModalOpen(true),
      });

      const mpAmount = ch?.marketplaces.amount ?? '0';
      const mpChecks = ch?.marketplaces.checksCount ?? 0;
      const mpParts: string[] = [];
      if (ch && parseNum(ch.marketplaces.ozonAmount) > 0) {
        mpParts.push(`Ozon ${formatPlain(ch.marketplaces.ozonAmount)}`);
      }
      if (ch && parseNum(ch.marketplaces.wbAmount) > 0) {
        mpParts.push(`WB ${formatPlain(ch.marketplaces.wbAmount)}`);
      }
      if (ch && parseNum(ch.marketplaces.yandexAmount) > 0) {
        mpParts.push(`ЯМ ${formatPlain(ch.marketplaces.yandexAmount)}`);
      }
      cols.push({
        id: 'marketplaces',
        title: 'МАРКЕТПЛЕЙСЫ',
        topValue: formatPlain(mpAmount),
        topSuffix: ' ₽',
        bottomValue: mpChecks > 0 ? `${formatPlain(mpChecks)} зак.` : 'Ozon · WB · ЯМ',
        bottomSuffix: '',
        infoTop: `Суммарные продажи на Ozon, Wildberries и Яндекс Маркет за период: ${periodHint}`,
        infoBottom:
          mpParts.length > 0
            ? mpParts.join(' · ')
            : 'Продажи по Ozon, WB и Яндекс Маркет за выбранный период',
        path: `/sales${periodQuery ? `?${periodQuery}` : ''}`,
      });
    }

    const kpis = summary?.kpis;
    if (vis ? vis.kpi_warehouse : hasPermission('inventory.read')) {
      const w = kpis?.warehouse;
      if (w) {
        const purchaseVal = w.estimatedPurchaseValuation ?? w.fifoValuation;
        const fifoPart = parseNum(w.estimatedPurchaseFromFifoValuation ?? w.fifoValuation);
        const refPart = parseNum(w.estimatedPurchaseFromRefValuation);
        const unvaluedCount = w.estimatedPurchaseUnvaluedSkuCount ?? w.fifoUnvaluedSkuCount ?? 0;
        const purchaseInfo = w.costVisible
          ? refPart > 0
            ? `Общая закупочная стоимость остатков: ${formatMoney(purchaseVal)} (FIFO-партии: ${formatMoney(fifoPart)}, по справочной цене закупки для остатков без партий: ${formatMoney(refPart)})${unvaluedCount > 0 ? `. Без закупочной цены: ${unvaluedCount} SKU` : ''}`
            : `Общая закупочная сумма (FIFO) по открытым партиям${unvaluedCount > 0 ? `. Без FIFO-слоёв: ${unvaluedCount} SKU` : ''}`
          : 'Закупочная сумма доступна при правах на закупки или финансы';
        cols.push({
          id: 'warehouse',
          title: 'СКЛАД',
          topValue: formatPlain(w.retailValuation),
          topSuffix: ' ₽',
          bottomValue: w.costVisible ? formatPlain(purchaseVal) : 'Скрыто',
          bottomSuffix: w.costVisible ? ' ₽' : '',
          infoTop: `Розничная сумма всех остатков на складе (${w.totalSkuWithStock} SKU${w.stockUnknownCount > 0 ? `, вне синхр.: ${w.stockUnknownCount}` : ''})`,
          infoBottom: purchaseInfo,
          note:
            w.costVisible && unvaluedCount > 0
              ? `без закуп. цены: ${unvaluedCount} SKU`
              : w.stockUnknownCount > 0
                ? `неизв. остаток: ${w.stockUnknownCount}`
                : null,
          path: '/inventory',
        });
      } else {
        cols.push({
          id: 'warehouse',
          title: 'СКЛАД',
          topValue: '—',
          topSuffix: '',
          bottomValue: '—',
          bottomSuffix: '',
          infoTop: 'Розничная сумма всех остатков на складе',
          infoBottom: 'Данные склада сейчас недоступны — повторите загрузку позже',
          path: '/inventory',
        });
      }
    }

    return cols;
  }, [summary, sales, period, vis, hasPermission, canReadSales]);

  // Events lists
  const allEvents = eventsData?.items ?? [];
  const filteredActiveEvents = useMemo(
    () =>
      allEvents.filter(
        (ev) => !ev.completed && (!eventCategoryFilter || ev.categoryId === eventCategoryFilter),
      ),
    [allEvents, eventCategoryFilter],
  );
  const overdueEvents = useMemo(
    () => filteredActiveEvents.filter((ev) => ev.overdue),
    [filteredActiveEvents],
  );
  const regularActiveEvents = useMemo(
    () => filteredActiveEvents.filter((ev) => !ev.overdue),
    [filteredActiveEvents],
  );
  const completedEvents = useMemo(
    () =>
      allEvents.filter(
        (ev) => ev.completed && (!eventCategoryFilter || ev.categoryId === eventCategoryFilter),
      ),
    [allEvents, eventCategoryFilter],
  );

  const handleDeferTomorrow = async (ev: DashboardEventDto) => {
    setDeferBusyKey(ev.eventKey);
    try {
      await apiClient.deferDashboardEventTomorrow(ev.eventKey);
      await loadEvents();
      if (selectedEvent?.eventKey === ev.eventKey) {
        setSelectedEvent((prev) =>
          prev ? { ...prev, overdue: false, dateLabel: 'Завтра' } : null,
        );
      }
    } catch (err) {
      setEventsError(err instanceof Error ? err.message : 'Не удалось перенести напоминание');
    } finally {
      setDeferBusyKey(null);
    }
  };

  // Quick actions — every action opens its creation window directly to minimize distance
  const quickActionItems = useMemo(() => {
    const items: {
      id: QuickActionId;
      label: string;
      icon: React.ReactNode;
      disabled?: boolean;
      hint?: string;
      onClick: () => void;
    }[] = [
      {
        id: 'sale',
        label: 'Новая продажа',
        icon: <ShoppingBag className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={ICON_STROKE} />,
        disabled: !canWriteSales && !canReadPos,
        hint: !canWriteSales && !canReadPos ? 'Нет прав на продажи' : 'Сразу открыть окно создания продажи',
        onClick: () => {
          if (canWriteSales) {
            void ensureWarehousesLoaded();
            setCreateSaleOpen(true);
          } else {
            onNavigate('/pos');
          }
        },
      },
      {
        id: 'create-product',
        label: 'Новый товар',
        icon: <PlusSquare className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" strokeWidth={ICON_STROKE} />,
        disabled: !canWriteProducts,
        hint: !canWriteProducts ? 'Нет права products.write' : 'Сразу открыть окно создания товара',
        onClick: () => {
          void ensureCatalogLookupsLoaded();
          setCreateProductOpen(true);
        },
      },
      {
        id: 'receive',
        label: 'Приёмка товара',
        icon: <Truck className="w-4 h-4 text-sky-500 shrink-0" strokeWidth={ICON_STROKE} />,
        disabled: !canWritePurchases,
        hint: !canWritePurchases ? 'Нет права purchases.write' : 'Сразу открыть окно приёмки товара',
        onClick: () => {
          void ensurePurchaseLookupsLoaded();
          setCreateReceiptOpen(true);
        },
      },
      {
        id: 'write-off',
        label: 'Списание для нужд',
        icon: <PackageMinus className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" strokeWidth={ICON_STROKE} />,
        disabled: !canWriteInventory,
        hint: !canWriteInventory ? 'Нет права inventory.write' : 'Быстро списать товар для нужд магазина',
        onClick: () => {
          void ensureWarehousesLoaded();
          setWriteOffOpen(true);
        },
      },
      {
        id: 'return',
        label: 'Оформить возврат',
        icon: <Undo2 className="w-4 h-4 text-rose-500 shrink-0" strokeWidth={ICON_STROKE} />,
        disabled: !canWriteReturns,
        hint: !canWriteReturns ? 'Нет права sales.write' : 'Сразу открыть окно оформления возврата',
        onClick: () => {
          void ensureWarehousesLoaded();
          setCreateReturnOpen(true);
        },
      },
      {
        id: 'missed-demand',
        label: 'Упущенный спрос',
        icon: <SearchX className="w-4 h-4 text-amber-500 shrink-0" strokeWidth={ICON_STROKE} />,
        disabled: !canCreateMissedDemand,
        hint: !canCreateMissedDemand ? 'Недостаточно прав' : 'Быстро зафиксировать упущенный спрос',
        onClick: () => setMissedDemandOpen(true),
      },
    ];
    return items.filter((item) => !hiddenQuickActions.has(item.id));
  }, [
    canCreateMissedDemand,
    canWritePurchases,
    canWriteReturns,
    canWriteSales,
    canReadPos,
    canWriteInventory,
    canWriteProducts,
    hiddenQuickActions,
    onNavigate,
    ensureWarehousesLoaded,
    ensurePurchaseLookupsLoaded,
    ensureCatalogLookupsLoaded,
  ]);

  const showSalesSection = showSalesTotal || showSalesChart || showSalesGroups || showProfitMetrics;
  const showTopGrid = showSalesSection || showCashCard;

  const renderActiveEventRow = (ev: DashboardEventDto) => (
    <div
      key={ev.eventKey}
      onClick={() => setSelectedEvent(ev)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setSelectedEvent(ev);
        }
      }}
      className={`w-full py-1.5 flex items-stretch text-left px-1.5 rounded-[5px] transition-colors duration-100 cursor-pointer group ${
        ev.overdue
          ? 'bg-rose-50/70 hover:bg-rose-50 dark:bg-rose-950/20 dark:hover:bg-rose-950/35'
          : 'hover:bg-[#f6f6f6] dark:hover:bg-[#1f232b]'
      }`}
    >
      <div
        className={`w-[144px] sm:w-[158px] shrink-0 pr-2.5 flex items-center gap-2 border-r ${
          ev.overdue
            ? 'border-rose-200/70 dark:border-rose-900/40'
            : 'border-[#ececee] dark:border-[#2a2f39]'
        }`}
      >
        <span
          className={`text-[10.5px] tabular-nums w-[34px] shrink-0 ${
            ev.overdue
              ? 'text-rose-500/80 dark:text-rose-400/80'
              : 'text-[#b0b5bc] dark:text-[#5d6470]'
          }`}
        >
          {ev.clockTime}
        </span>
        {renderEventIcon(ev.categoryId)}
        <span
          className={`text-[11px] font-medium truncate ${
            ev.overdue
              ? 'text-rose-800/85 dark:text-rose-200/90'
              : 'text-[#4a4f55] dark:text-[#c5cad2]'
          }`}
        >
          {ev.categoryLabel}
        </span>
      </div>

      <div className="flex-1 min-w-0 pl-3 flex items-center justify-between gap-2">
        <span
          className={`text-[11.5px] truncate ${
            ev.overdue
              ? 'text-rose-950/85 dark:text-rose-100/90'
              : 'text-[#1f2326] dark:text-[#eef0f3] group-hover:text-sky-700 dark:group-hover:text-sky-300'
          }`}
        >
          {ev.title}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          {ev.deferredUntilDate && (
            <span className="text-[10px] text-[#9aa1aa] dark:text-[#6e7580]">
              завтра
            </span>
          )}
          {ev.valueLabel && (
            <span
              className={`text-[11px] font-medium tabular-nums ${
                ev.overdue
                  ? 'text-rose-800/85 dark:text-rose-200/90'
                  : 'text-[#4a4f55] dark:text-[#c5cad2]'
              }`}
            >
              {ev.valueLabel}
            </span>
          )}
          {!ev.deferredUntilDate && (
            <button
              type="button"
              disabled={deferBusyKey === ev.eventKey}
              onClick={(e) => {
                e.stopPropagation();
                void handleDeferTomorrow(ev);
              }}
              title="Перенести напоминание на завтра (не меняет срок документа)"
              aria-label="Перенести на завтра"
              className={`h-5 w-5 rounded-[4px] inline-flex items-center justify-center transition-opacity cursor-pointer disabled:opacity-40 ${
                ev.overdue
                  ? 'text-rose-500/80 hover:text-rose-700 hover:bg-rose-100/80 dark:text-rose-300/80 dark:hover:bg-rose-900/40 opacity-75 hover:opacity-100'
                  : 'text-[#9aa1aa] hover:text-[#1f2326] dark:hover:text-[#eef0f3] hover:bg-[#e8eaed] dark:hover:bg-[#2a2f39] opacity-0 group-hover:opacity-100 focus:opacity-100'
              }`}
            >
              <CornerDownRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  // Cold load (no cached snapshot yet): show a calm skeleton instead of raw default layout
  if (!settingsReady && !summary) {
    return (
      <div className="space-y-8 pb-6 animate-pulse" aria-label="Загрузка главной страницы">
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_272px] gap-6 items-stretch">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col items-center pt-1 pb-2 gap-3">
              <div className="h-4 w-36 rounded-full bg-[#e8eaed] dark:bg-[#232730]" />
              <div className="h-12 w-56 rounded-[10px] bg-[#e8eaed] dark:bg-[#232730]" />
              <div className="h-3 w-64 rounded-full bg-[#eef0f3] dark:bg-[#1f232b]" />
            </div>
            <div className="h-[104px] px-5 flex items-end justify-between gap-3">
              {[42, 68, 52, 86, 60, 74, 38].map((h, i) => (
                <div
                  key={i}
                  className="flex-1 max-w-[30px] rounded-t-[4px] bg-[#e8eaed] dark:bg-[#232730]"
                  style={{ height: `${h}%` }}
                />
              ))}
            </div>
            <div className="h-[92px] rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e]" />
          </div>
          <div className="h-[260px] xl:h-auto rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e]" />
        </div>

        <div className="py-2 grid grid-cols-2 lg:grid-cols-5 divide-x divide-[#e4e5e7] dark:divide-[#262b34]">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="px-4 py-5 flex flex-col items-center gap-3">
              <div className="h-3 w-20 rounded bg-[#e8eaed] dark:bg-[#232730]" />
              <div className="h-5 w-24 rounded bg-[#e8eaed] dark:bg-[#232730]" />
              <div className="h-[2px] w-16 bg-[#d6d9de] dark:bg-[#2c313b]" />
              <div className="h-4 w-16 rounded bg-[#eef0f3] dark:bg-[#1f232b]" />
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="h-[46px] rounded-[10px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e]"
            />
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="h-[144px] rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e]"
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-6">
      {summaryError && (
        <div className="rounded-[10px] border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/25 px-4 py-2.5 text-[12px] text-rose-700 dark:text-rose-200">
          {summaryError}
        </div>
      )}

      {/* Upper section: Sales (Hero + Stacked bars + White Block #1) | Cash Shift Card #2 */}
      {showTopGrid && (
        <div
          className={`grid grid-cols-1 gap-6 items-stretch ${
            showSalesSection && showCashCard
              ? 'xl:grid-cols-[minmax(0,1fr)_272px]'
              : ''
          }`}
        >
          {/* Left side: Sales */}
          {showSalesSection && (
            <div className="flex flex-col min-w-0 gap-4">
              {showSalesTotal && (
                <div className="flex flex-col items-center text-center pt-1 pb-2">
                  <div className="inline-flex flex-col items-center">
                    <div className="relative w-[66.666%] min-w-[128px] mb-3.5" ref={periodRef}>
                      <div className="w-full flex items-center gap-[2px] px-[2px] mb-1">
                        {PERIOD_OPTIONS.map((key) => {
                          const isActive = period === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => {
                                setPeriod(key);
                                if (key === 'custom') {
                                  setPeriodPopoverOpen((prev) =>
                                    period === 'custom' ? !prev : true,
                                  );
                                } else {
                                  setPeriodPopoverOpen(false);
                                }
                              }}
                              title={PERIOD_LABELS[key]}
                              className={`flex-1 text-center text-[9.5px] leading-none tracking-[0.02em] transition-colors duration-150 cursor-pointer select-none ${
                                isActive
                                  ? 'text-[#17191d] dark:text-[#eef0f3] font-semibold'
                                  : 'text-[#9aa1aa] dark:text-[#6e7580] hover:text-[#4a4f55] dark:hover:text-[#c5cad2]'
                              }`}
                            >
                              {PERIOD_SHORT_LABELS[key]}
                            </button>
                          );
                        })}
                      </div>

                      <div
                        role="tablist"
                        aria-label="Период продаж"
                        className="w-full h-[11px] flex items-center gap-[2px] p-[2px] rounded-full bg-white dark:bg-[#1a1d22] border border-[#d6d9de] dark:border-[#2c313b]"
                      >
                        {PERIOD_OPTIONS.map((key) => {
                          const isActive = period === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              role="tab"
                              aria-selected={isActive}
                              aria-label={PERIOD_LABELS[key]}
                              title={PERIOD_LABELS[key]}
                              onClick={() => {
                                setPeriod(key);
                                if (key === 'custom') {
                                  setPeriodPopoverOpen((prev) =>
                                    period === 'custom' ? !prev : true,
                                  );
                                } else {
                                  setPeriodPopoverOpen(false);
                                }
                              }}
                              className={`flex-1 h-full rounded-full transition-colors duration-150 cursor-pointer ${
                                isActive
                                  ? 'bg-[#17191d] dark:bg-[#eef0f3]'
                                  : 'bg-transparent hover:bg-[#e5e7eb] dark:hover:bg-[#2a2f39]'
                              }`}
                            />
                          );
                        })}
                      </div>

                      {periodPopoverOpen && period === 'custom' && (
                        <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2.5 z-30 w-[264px] rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-3 text-left space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-[#4a4f55] dark:text-[#c5cad2]">
                              Диапазон дат
                            </span>
                            <button
                              type="button"
                              onClick={() => setPeriodPopoverOpen(false)}
                              className="text-[#8a9197] hover:text-[#1f2326] dark:hover:text-[#eef0f3] cursor-pointer"
                              aria-label="Закрыть выбор периода"
                            >
                              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <label className="space-y-1 text-[10px] text-[#8a9197]">
                              <span>От</span>
                              <input
                                type="date"
                                value={customStart}
                                max={customEnd}
                                onChange={(e) => setCustomStart(e.target.value)}
                                className="w-full h-8 px-2 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[11px] text-[#1f2326] dark:text-[#eef0f3]"
                              />
                            </label>
                            <label className="space-y-1 text-[10px] text-[#8a9197]">
                              <span>До</span>
                              <input
                                type="date"
                                value={customEnd}
                                min={customStart}
                                onChange={(e) => setCustomEnd(e.target.value)}
                                className="w-full h-8 px-2 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[11px] text-[#1f2326] dark:text-[#eef0f3]"
                              />
                            </label>
                          </div>
                          <div className="flex items-center gap-1.5 pt-0.5">
                            {[10, 14, 21].map((days) => (
                              <button
                                key={days}
                                type="button"
                                onClick={() => applyCustomPreset(days)}
                                className="flex-1 h-7 rounded-[6px] bg-[#f4f5f7] dark:bg-[#232730] hover:bg-[#e8eaef] dark:hover:bg-[#2c313b] text-[11px] text-[#2e3338] dark:text-[#d6dae1] transition-colors cursor-pointer"
                              >
                                {days} дн.
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onNavigate(
                          sales
                            ? `/sales?from=${sales.dateFrom}&to=${sales.dateTo}`
                            : '/sales',
                        )
                      }
                      className="flex items-baseline justify-center gap-2 whitespace-nowrap cursor-pointer group"
                      title="Перейти в раздел Продажи за выбранный период"
                    >
                      <span
                        className={`font-display-num text-[clamp(2rem,3.8vw,3.15rem)] leading-[0.95] font-extrabold tracking-[-0.04em] text-[#15171a] dark:text-[#f2f4f7] transition-opacity ${
                          salesLoading ? 'opacity-50' : 'group-hover:opacity-80'
                        }`}
                      >
                        {heroDisplay.value}
                      </span>
                      {heroDisplay.unit && (
                        <span className="font-display-num text-[clamp(1.15rem,2vw,1.6rem)] leading-none font-semibold text-[#8a9197] dark:text-[#6e7580]">
                          {heroDisplay.unit}
                        </span>
                      )}
                    </button>
                  </div>

                  <div className="mt-2 text-[11px] tracking-[0.02em] text-[#8a9197] dark:text-[#6e7580]">
                    {PERIOD_LABELS[period]}
                    {sales ? ` · ${sales.dateFrom} — ${sales.dateTo}` : ''}
                    {` · ${currentMetricMeta.label}`}
                    {heroDisplay.subnote ? ` · ${heroDisplay.subnote}` : ''}
                    {sales?.includesPreCutoverTests ?? includeTestsLocal ? ' · вкл. тест' : ''}
                  </div>
                  {salesError && (
                    <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                      {salesError}
                    </div>
                  )}
                </div>
              )}

              {/* Stacked bars + compact White Block #1 */}
              {(showSalesChart || showSalesGroups || showProfitMetrics) && (
                <div className="flex flex-col">
                  {showSalesChart && (
                    <div
                      className={`h-[94px] sm:h-[104px] px-3 sm:px-5 flex items-end justify-between relative ${
                        hoveredBucket !== null ? 'z-30' : 'z-10'
                      } ${isDenseChart ? 'gap-[3px] sm:gap-[5px]' : 'gap-2 sm:gap-3.5'}`}
                    >
                      {buckets.length === 0 ? (
                        <div className="w-full h-full flex items-center justify-center text-[11.5px] text-[#9aa1aa] dark:text-[#6e7580]">
                          {salesLoading ? 'Загрузка данных…' : 'Нет проведённых продаж за период'}
                        </div>
                      ) : (
                        buckets.map((bucket, idx) => {
                          const total = serverCategories.reduce(
                            (sum, c) =>
                              sum + (enabledCatIds.has(c.id) ? getBucketCategoryValue(idx, c.id) : 0),
                            0,
                          );
                          const heightPct =
                            total > 0 ? Math.max(8, Math.round((total / maxBucketTotal) * 100)) : 2;
                          const isHovered = hoveredBucket === idx;
                          const alignRight = idx > buckets.length - 3;
                          const alignLeft = idx < 2;

                          return (
                            <div
                              key={bucket.id}
                              className="flex-1 min-w-0 h-full flex flex-col items-center justify-end relative"
                              onMouseEnter={() => setHoveredBucket(idx)}
                              onMouseLeave={() => setHoveredBucket(null)}
                              onClick={() =>
                                onNavigate(`/sales?from=${bucket.dateFrom}&to=${bucket.dateTo}`)
                              }
                            >
                              {isHovered && (
                                <div
                                  className={`absolute top-full mt-2 z-30 w-[204px] rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-2.5 pointer-events-none ${
                                    alignLeft
                                      ? 'left-0'
                                      : alignRight
                                        ? 'right-0'
                                        : 'left-1/2 -translate-x-1/2'
                                  }`}
                                >
                                  <div className="flex items-baseline justify-between gap-2 pb-1.5 mb-1.5 border-b border-[#eef0f3] dark:border-[#252a33]">
                                    <span className="text-[11px] font-medium text-[#1f2326] dark:text-[#eef0f3]">
                                      {bucket.fullLabel}
                                    </span>
                                    <span className="text-[11px] font-semibold tabular-nums text-[#1f2326] dark:text-[#eef0f3]">
                                      {formatMoney(total)}
                                    </span>
                                  </div>
                                  <div className="space-y-1">
                                    {serverCategories
                                      .filter((c) => enabledCatIds.has(c.id))
                                      .map((c) => {
                                        const pal = getCategoryPaletteByKey(c.colorKey);
                                        const val = getBucketCategoryValue(idx, c.id);
                                        return (
                                          <div
                                            key={c.id}
                                            className="flex items-center justify-between gap-2 text-[11px]"
                                          >
                                            <span className="flex items-center gap-1.5 text-[#6b7278] dark:text-[#8e96a1] truncate">
                                              <span
                                                className={`w-2 h-2 rounded-full shrink-0 ${pal.dotClass}`}
                                                aria-hidden="true"
                                              />
                                              <span className="truncate">{c.label}</span>
                                            </span>
                                            <span className="tabular-nums text-[#2e3338] dark:text-[#d6dae1]">
                                              {formatPlain(val)}
                                            </span>
                                          </div>
                                        );
                                      })}
                                  </div>
                                </div>
                              )}

                              {showBarLabels && !isDenseChart && total > 0 && (
                                <span className="mb-1 text-[9px] text-[#8a9197] dark:text-[#6e7580] tabular-nums whitespace-nowrap leading-none">
                                  {total >= 1_000_000
                                    ? `${(total / 1_000_000).toFixed(1)}м`
                                    : `${Math.round(total / 1000)}к`}
                                </span>
                              )}

                              <div
                                className={`w-full rounded-t-[4px] overflow-hidden flex flex-col-reverse cursor-pointer ${
                                  isDenseChart ? 'max-w-[14px]' : 'max-w-[30px]'
                                } ${total === 0 ? 'bg-[#e6e8ec]/70 dark:bg-[#252a33]' : ''}`}
                                style={{ height: `${heightPct}%` }}
                              >
                                {total > 0 &&
                                  serverCategories.map((c) => {
                                    if (!enabledCatIds.has(c.id)) return null;
                                    const val = getBucketCategoryValue(idx, c.id);
                                    if (val <= 0) return null;
                                    const share = (val / total) * 100;
                                    const pal = getCategoryPaletteByKey(c.colorKey);
                                    return (
                                      <div
                                        key={c.id}
                                        className={`w-full ${pal.barClass} transition-opacity duration-150 ${
                                          hoveredBucket !== null && !isHovered
                                            ? 'opacity-40'
                                            : 'opacity-95'
                                        }`}
                                        style={{ height: `${share}%` }}
                                      />
                                    );
                                  })}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}

                  {/* White Block #1 */}
                  <div
                    className={`relative rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] overflow-visible ${
                      chartSettingsOpen ? 'z-40' : 'z-10'
                    }`}
                  >
                    <div className="absolute top-2 right-2 z-20" ref={settingsRef}>
                      <button
                        type="button"
                        onClick={() => setChartSettingsOpen((prev) => !prev)}
                        title="Настройки графика"
                        aria-label="Настройки графика"
                        aria-expanded={chartSettingsOpen}
                        className="h-6 w-6 rounded-[6px] inline-flex items-center justify-center text-[#9aa1aa] dark:text-[#6e7580] hover:text-[#1f2326] dark:hover:text-[#eef0f3] hover:bg-[#f2f3f5] dark:hover:bg-[#232730] transition-colors cursor-pointer"
                      >
                        <Settings className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </button>

                      {chartSettingsOpen && (
                        <div className="absolute right-0 top-full mt-2 w-[276px] z-40 rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-3 space-y-3 text-left">
                          <div>
                            <div className="flex items-center justify-between gap-2 mb-1.5">
                              <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8a9197] dark:text-[#6e7580]">
                                Групп вместо «Прочее»
                              </span>
                              <div className="flex items-center gap-1">
                                {[5, 8, 10].map((cnt) => (
                                  <button
                                    key={cnt}
                                    type="button"
                                    onClick={() => handleChangeMaxCategories(cnt)}
                                    className={`h-5 px-1.5 rounded-[4px] text-[10.5px] font-medium tabular-nums cursor-pointer transition-colors ${
                                      maxCategoriesLocal === cnt
                                        ? 'bg-[#17191d] text-white dark:bg-[#eef0f3] dark:text-[#15171a]'
                                        : 'bg-[#f2f3f5] text-[#6b7278] hover:text-[#1f2326] dark:bg-[#232730] dark:text-[#8e96a1]'
                                    }`}
                                  >
                                    {cnt}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          {serverCategories.length > 0 && (
                            <div className="border-t border-[#eef0f3] dark:border-[#252a33] pt-2.5">
                              <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8a9197] dark:text-[#6e7580] mb-1.5">
                                Категории периода
                              </div>
                              <div className="space-y-1 max-h-[168px] overflow-y-auto pr-0.5">
                                {serverCategories.map((c) => {
                                  const pal = getCategoryPaletteByKey(c.colorKey);
                                  return (
                                    <label
                                      key={c.id}
                                      className="flex items-center justify-between gap-2 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] cursor-pointer py-0.5"
                                    >
                                      <span className="flex items-center gap-2 min-w-0">
                                        <span
                                          className={`w-2 h-2 rounded-full shrink-0 ${pal.dotClass}`}
                                          aria-hidden="true"
                                        />
                                        <span className="truncate">{c.label}</span>
                                      </span>
                                      <input
                                        type="checkbox"
                                        checked={!hiddenChartCatIds.has(c.id)}
                                        onChange={() => toggleVisibleChartCat(c.id)}
                                        className="cursor-pointer"
                                      />
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          <div className="border-t border-[#eef0f3] dark:border-[#252a33] pt-2.5">
                            <div className="flex items-center justify-between gap-2 mb-1.5">
                              <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8a9197] dark:text-[#6e7580]">
                                Показатели справа
                              </span>
                              <button
                                type="button"
                                onClick={() => setAllMetricsVisible(displayedMetrics.length === 0)}
                                className="text-[10.5px] text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                              >
                                {displayedMetrics.length === 0 ? 'Показать все' : 'Скрыть все'}
                              </button>
                            </div>
                            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                              {availableMetrics.map((m) => (
                                <label
                                  key={m.id}
                                  title={m.hint}
                                  className="flex items-center justify-between gap-1.5 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] cursor-pointer py-0.5"
                                >
                                  <span className="truncate">{m.label}</span>
                                  <input
                                    type="checkbox"
                                    checked={!hiddenMetricsLocal.has(m.id)}
                                    onChange={() => toggleVisibleMetric(m.id)}
                                    className="cursor-pointer"
                                  />
                                </label>
                              ))}
                            </div>
                          </div>

                          <div className="border-t border-[#eef0f3] dark:border-[#252a33] pt-2.5 space-y-1.5">
                            <label className="flex items-center justify-between gap-2 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] cursor-pointer">
                              <span>Суммы над столбцами</span>
                              <input
                                type="checkbox"
                                checked={showBarLabels}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setShowBarLabels(next);
                                  void persistChartPrefs({ showBarLabels: next });
                                }}
                                className="cursor-pointer"
                              />
                            </label>
                            <label className="flex items-center justify-between gap-2 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] cursor-pointer">
                              <span>Показывать тестовые операции</span>
                              <input
                                type="checkbox"
                                checked={includeTestsLocal}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setIncludeTestsLocal(next);
                                  void persistChartPrefs({ includePreCutoverTests: next }).then(() => {
                                    void loadPos();
                                  });
                                }}
                                className="cursor-pointer"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => onNavigate('/dashboard')}
                              className="w-full text-left px-1.5 py-1 rounded-[5px] text-[11.5px] text-sky-600 dark:text-sky-400 hover:bg-[#f2f3f5] dark:hover:bg-[#232730] transition-colors cursor-pointer"
                            >
                              Настройка всех виджетов →
                            </button>
                            <button
                              type="button"
                              onClick={resetChartSettings}
                              className="w-full text-left px-1.5 py-1 rounded-[5px] text-[11.5px] text-[#6b7278] dark:text-[#8e96a1] hover:bg-[#f2f3f5] dark:hover:bg-[#232730] hover:text-[#1f2326] dark:hover:text-[#eef0f3] transition-colors cursor-pointer"
                            >
                              Сбросить фильтр графика
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {showSalesChart && buckets.length > 0 && (
                      <div
                        className={`pl-3 pr-8 sm:pl-5 sm:pr-9 pt-3.5 pb-1 flex justify-between ${
                          isDenseChart ? 'gap-[3px] sm:gap-[5px]' : 'gap-2 sm:gap-3.5'
                        }`}
                      >
                        {buckets.map((b, idx) => (
                          <div
                            key={b.id}
                            className={`flex-1 min-w-0 text-center text-[10px] leading-none tabular-nums transition-colors ${
                              hoveredBucket === idx
                                ? 'text-[#1f2326] dark:text-[#eef0f3] font-semibold'
                                : 'text-[#9aa1aa] dark:text-[#6e7580]'
                            }`}
                          >
                            {b.showLabel || hoveredBucket === idx ? b.label : ''}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-col md:flex-row md:items-stretch pb-1">
                      {showSalesGroups && (
                        <div className="flex-1 px-4 py-1.5 grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-0.5 content-center">
                          {displayedCategories.length === 0 ? (
                            <span className="col-span-full text-[11px] text-[#9aa1aa] dark:text-[#6e7580] py-1">
                              Нет категорий за выбранный период
                            </span>
                          ) : (
                            displayedCategories.map((c) => {
                              const enabled = enabledCatIds.has(c.id);
                              const pal = getCategoryPaletteByKey(c.colorKey);
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => toggleCategory(c.id)}
                                  className={`flex items-center gap-1.5 text-left text-[11px] rounded-[5px] px-1.5 py-0.5 -mx-1 transition-colors cursor-pointer whitespace-nowrap min-w-0 ${
                                    enabled
                                      ? 'text-[#2e3338] dark:text-[#d6dae1] hover:bg-[#f6f6f6] dark:hover:bg-[#20242b]'
                                      : 'text-[#9aa1aa] dark:text-[#6e7580] opacity-45 hover:opacity-80'
                                  }`}
                                >
                                  <span
                                    className={`w-2 h-2 rounded-full shrink-0 ${
                                      enabled ? pal.dotClass : 'bg-[#c5cbd3] dark:bg-[#49505c]'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{c.label}</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      )}

                      {showSalesGroups && showProfitMetrics && displayedMetrics.length > 0 && (
                        <div
                          aria-hidden="true"
                          className="hidden md:block w-px self-stretch my-2 bg-[#eaecf0] dark:bg-[#2a2f39] shrink-0"
                        />
                      )}

                      {showProfitMetrics && displayedMetrics.length > 0 && (
                        <div className="md:w-[228px] shrink-0 px-4 pr-8 py-1.5 flex items-center">
                          <div className="w-full grid grid-cols-2 gap-x-2 gap-y-0.5 min-w-0">
                            {displayedMetrics.map((opt) => {
                              const active = metricMode === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  title={opt.hint}
                                  onClick={() => setMetricMode(opt.id)}
                                  className={`text-left text-[11px] px-1.5 py-0.5 rounded-[4px] transition-colors cursor-pointer whitespace-nowrap truncate ${
                                    active
                                      ? 'font-medium text-[#1f2326] dark:text-[#eef0f3] bg-[#f2f3f5] dark:bg-[#232730]'
                                      : 'text-[#6b7278] dark:text-[#8e96a1] hover:text-[#1f2326] dark:hover:text-[#eef0f3]'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* White Block #2: Real POS Shift & Receipts Card */}
          {showCashCard && (
            <div className="relative xl:min-h-0">
              <div className="xl:absolute xl:inset-0 rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] flex flex-col overflow-hidden max-h-[260px] xl:max-h-none">
                {showCashShift && (
                  <button
                    type="button"
                    onClick={() => onNavigate('/pos')}
                    className="px-4 pt-3 pb-2 border-b border-dashed border-[#e5e7eb] dark:border-[#2a2f39] text-center hover:bg-[#f5f5f5] dark:hover:bg-[#1f232b] transition-colors cursor-pointer shrink-0"
                  >
                    <div className="flex items-center justify-center gap-1.5">
                      <Receipt
                        className={`w-3.5 h-3.5 shrink-0 ${
                          posSummary?.hasOpenShift ? 'text-emerald-500' : 'text-[#9aa1aa]'
                        }`}
                        strokeWidth={ICON_STROKE}
                      />
                      <span className="text-[13px] font-semibold tracking-[-0.01em] text-[#1f2326] dark:text-[#eef0f3]">
                        {posSummary?.shift
                          ? posSummary.hasOpenShift
                            ? `Смена №${posSummary.shift.shiftNumber}`
                            : `Смена не открыта`
                          : 'Смена не открыта'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[10.5px] text-[#9aa1aa] dark:text-[#6e7580] truncate">
                      {posSummary?.shift
                        ? posSummary.hasOpenShift
                          ? `${posSummary.shift.cashierName} · ${posSummary.shift.registerName}`
                          : `Последняя: №${posSummary.shift.shiftNumber} (${posSummary.shift.cashierName})`
                        : 'Откройте смену в кассе (POS)'}
                    </div>
                  </button>
                )}

                {showCashReceipts && (
                  <>
                    <div className="flex-1 min-h-0 overflow-y-auto px-4 py-1 divide-y divide-[#f3f3f4] dark:divide-[#20242b]">
                      {posError ? (
                        <div className="py-6 text-center text-[11px] text-rose-500">
                          {posError}
                        </div>
                      ) : !posSummary || posSummary.receipts.length === 0 ? (
                        <div className="py-8 text-center text-[11.5px] text-[#9aa1aa] dark:text-[#6e7580]">
                          Чеков в смене пока нет
                        </div>
                      ) : (
                        posSummary.receipts.map((item) => (
                          <button
                            key={`${item.documentType}:${item.id}`}
                            type="button"
                            onClick={() => onNavigate(item.targetPath)}
                            title={`${item.title} · ${item.fiscalStatusLabel}`}
                            className="w-full py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[#f6f6f6] dark:hover:bg-[#1f232b] px-1 -mx-1 rounded-[4px] transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] truncate min-w-0">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${receiptStatusDotClass(item.fiscalStatus)}`}
                                aria-hidden="true"
                              />
                              <span className="text-[#9aa1aa] dark:text-[#6e7580] tabular-nums shrink-0 text-[10.5px]">
                                {item.clockTime}
                              </span>
                              <span className="truncate">{item.title}</span>
                            </span>
                            <span
                              className={`text-[11.5px] tabular-nums shrink-0 font-medium ${
                                item.documentType === 'return'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-[#1f2326] dark:text-[#eef0f3]'
                              }`}
                            >
                              {item.documentType === 'return' ? '−' : ''}
                              {formatPlain(item.totalAmount)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>

                    <div className="px-4 py-2.5 border-t border-dashed border-[#e5e7eb] dark:border-[#2a2f39] flex items-baseline justify-between gap-2 bg-[#fcfcfc] dark:bg-[#16191f] shrink-0">
                      <span className="text-[11.5px] font-medium text-[#6b7278] dark:text-[#8e96a1]">
                        Итог смены
                      </span>
                      <span className="font-display-num text-[14px] font-bold tracking-[-0.03em] text-[#15171a] dark:text-[#f2f4f7]">
                        {formatMoney(posSummary?.netShiftAmount ?? '0')}
                      </span>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Middle KPI strip — ПРОДАЖИ, ОНЛАЙН, УСЛУГИ, МАРКЕТПЛЕЙСЫ, СКЛАД */}
      {kpiColumns.length > 0 && (
        <section
          ref={kpiSectionRef}
          aria-label="Ключевые показатели"
          className={`py-2 grid grid-cols-1 divide-y sm:divide-y-0 sm:divide-x divide-[#e4e5e7] dark:divide-[#262b34] ${
            kpiColumns.length === 1
              ? 'sm:grid-cols-1'
              : kpiColumns.length === 2
                ? 'sm:grid-cols-2'
                : kpiColumns.length === 3
                  ? 'sm:grid-cols-3'
                  : kpiColumns.length === 4
                    ? 'sm:grid-cols-2 lg:grid-cols-4'
                    : 'sm:grid-cols-2 lg:grid-cols-5'
          }`}
        >
          {kpiColumns.map((col) => {
            const isInfoOpen = openKpiInfoId === col.id;
            const handleColumnActivate = () => {
              if (col.onClick) {
                col.onClick();
              } else if (col.path) {
                onNavigate(col.path);
              }
            };
            return (
              <div
                key={col.id}
                role="button"
                tabIndex={0}
                onClick={handleColumnActivate}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleColumnActivate();
                  }
                }}
                className="group relative px-3.5 py-5 lg:px-4 text-center cursor-pointer flex flex-col items-center justify-center hover:bg-white/30 dark:hover:bg-white/[0.015] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenKpiInfoId((prev) => (prev === col.id ? null : col.id));
                  }}
                  aria-label={`Пояснение: ${col.title}`}
                  title="Пояснение показателя"
                  className="absolute top-2 right-2 h-5 w-5 rounded-full inline-flex items-center justify-center text-[#b0b5bc] hover:text-[#4a5057] dark:text-[#5d6470] dark:hover:text-[#c5cad2] transition-colors cursor-pointer"
                >
                  <AlertCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </button>

                {isInfoOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute top-8 right-2 z-30 w-[244px] rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-3 text-left"
                  >
                    <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[#eef0f3] dark:border-[#252a33]">
                      <span className="font-display-num text-[10.5px] font-bold text-[#32363c] dark:text-[#eef0f3]">
                        {col.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenKpiInfoId(null)}
                        aria-label="Закрыть подсказку"
                        className="text-[#9aa1aa] hover:text-[#1f2326] dark:hover:text-[#eef0f3] cursor-pointer"
                      >
                        <X className="w-3 h-3" strokeWidth={ICON_STROKE} />
                      </button>
                    </div>
                    <div className="space-y-1 text-[11px] leading-[1.4] text-[#4a4f55] dark:text-[#c5cad2]">
                      <div>
                        <span className="text-[#8a9197] dark:text-[#6e7580]">Вверху:</span>{' '}
                        {col.infoTop}
                      </div>
                      <div>
                        <span className="text-[#8a9197] dark:text-[#6e7580]">Внизу:</span>{' '}
                        {col.infoBottom}
                      </div>
                    </div>
                  </div>
                )}

                <div className="font-display-num text-[11px] sm:text-[12px] leading-none font-extrabold tracking-[0.03em] uppercase text-[#4e545b] group-hover:text-[#1f2326] dark:text-[#b4bcc7] dark:group-hover:text-[#eef0f3] transition-colors duration-100 mb-4">
                  {col.title}
                </div>

                <div className="font-display-num text-[clamp(14px,1.45vw,19px)] leading-[0.95] font-bold tracking-[-0.03em] text-[#32363c] group-hover:text-[#0f1113] dark:text-[#dce0e6] dark:group-hover:text-white transition-colors duration-100 whitespace-nowrap">
                  {col.topValue}
                  {col.topSuffix && (
                    <span className="text-[0.68em] font-semibold opacity-70">{col.topSuffix}</span>
                  )}
                </div>

                <div className="my-3.5 w-full flex items-center justify-center">
                  <span
                    aria-hidden="true"
                    className="block h-[2px] w-16 rounded-none bg-[#3d4248] group-hover:bg-[#111315] dark:bg-[#c5cad2] dark:group-hover:bg-white transition-colors duration-100"
                  />
                </div>

                <div className="font-display-num text-[clamp(13px,1.3vw,17px)] leading-[0.95] font-semibold tracking-[-0.03em] text-[#7c828a] group-hover:text-[#3d4248] dark:text-[#868e99] dark:group-hover:text-[#c5cad2] transition-colors duration-100 whitespace-nowrap">
                  {col.bottomValue}
                  {col.bottomSuffix && (
                    <span className="text-[0.72em] font-semibold opacity-75">
                      {col.bottomSuffix}
                    </span>
                  )}
                </div>

                {col.note && (
                  <div className="mt-1.5 text-[10px] text-amber-600/80 dark:text-amber-400/80">
                    {col.note}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* Quick actions row */}
      {showQuickActions && quickActionItems.length > 0 && (
        <section
          aria-label="Быстрые действия"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5"
        >
          {quickActionItems.map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={action.disabled}
              title={action.hint}
              onClick={action.onClick}
              className="h-[46px] px-3 rounded-[10px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] hover:bg-[#fcfcfc] dark:hover:bg-[#1f232b] disabled:opacity-45 disabled:cursor-not-allowed transition-colors flex items-center gap-2.5 text-left cursor-pointer group min-w-0"
            >
              {action.icon}
              <span className="text-[11.5px] font-medium leading-[1.2] text-[#2e3338] dark:text-[#d6dae1] group-hover:text-[#111315] dark:group-hover:text-white line-clamp-2">
                {action.label}
              </span>
            </button>
          ))}
        </section>
      )}

      {/* Operational Control & Analytics Widgets (replaces Events block on Home) */}
      <ControlAnalyticsWidgets
        visibility={{
          overdue: showControlOverdue,
          replenishment: showControlReplenishment,
          stockRisk: showControlStockRisk,
          missedDemand: showControlMissedDemand,
          financeDebts: showControlFinanceDebts,
          discrepanciesKkt: showControlDiscrepanciesKkt,
          abcFocus: showControlAbcFocus,
          forecastMonth: showControlForecastMonth,
          deadStock: showControlDeadStock,
        }}
        costVisible={costVisible}
        allEvents={allEvents}
        suppliesKpi={summary?.kpis.supplies ?? null}
        financeKpi={summary?.kpis.finance ?? null}
        recsSummary={recsSummary}
        healthSummary={healthSummary}
        missedSummary={missedSummary}
        assortmentSummary={assortmentSummary}
        forecastSummary={forecastSummary}
        onNavigate={onNavigate}
      />

      {/* Bottom split card: СОБЫТИЕ | ГОТОВО (hidden by default; moved to sidebar «События») */}
      {(showEventsFeed || showCompletedFeed) && (
        <section className="rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] overflow-hidden">
          {eventsError && (
            <div className="px-4 py-2 text-[11.5px] text-rose-600 dark:text-rose-300 border-b border-[#f0f1f2] dark:border-[#252a33]">
              {eventsError}
            </div>
          )}
          <div
            className={`grid grid-cols-1 divide-y lg:divide-y-0 lg:divide-x divide-[#f0f1f2] dark:divide-[#252a33] ${
              showEventsFeed && showCompletedFeed ? 'lg:grid-cols-2' : ''
            }`}
          >
            {showEventsFeed && (
              <div className="p-4 sm:p-5 min-w-0 flex flex-col">
                <div className="flex items-center justify-between gap-2 pb-2.5 mb-1.5 border-b border-[#f1f2f3] dark:border-[#252a33] shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2 h-2 rounded-full bg-sky-500 shrink-0" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => onNavigate('/events')}
                      className="text-[11px] font-semibold tracking-[0.09em] uppercase text-[#1f2326] dark:text-[#eef0f3] hover:text-sky-600 dark:hover:text-sky-400 transition-colors cursor-pointer shrink-0"
                    >
                      СОБЫТИЕ
                    </button>
                    {overdueEvents.length > 0 && (
                      <span className="text-[10px] font-medium text-rose-500/90 tabular-nums shrink-0">
                        +{overdueEvents.length}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="flex items-center gap-1" role="group" aria-label="Фильтр по разделам">
                      {EVENT_BRICK_CATEGORIES.map((cat) => {
                        const isSelected = eventCategoryFilter === cat.id;
                        const isDimmed = eventCategoryFilter !== null && !isSelected;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            title={isSelected ? `Сбросить: ${cat.label}` : `Только: ${cat.label}`}
                            aria-label={`Фильтр ${cat.label}`}
                            aria-pressed={isSelected}
                            onClick={() =>
                              setEventCategoryFilter((prev) => (prev === cat.id ? null : cat.id))
                            }
                            className={`h-[12px] w-[18px] rounded-[3px] ${cat.brickClass} transition-opacity cursor-pointer ${
                              isSelected
                                ? 'ring-1 ring-offset-1 ring-[#1f2326] dark:ring-[#eef0f3] dark:ring-offset-[#181b21]'
                                : isDimmed
                                  ? 'opacity-25 hover:opacity-65'
                                  : 'opacity-85 hover:opacity-100'
                            }`}
                          />
                        );
                      })}
                    </div>
                    <span className="ml-1.5 text-[11px] text-[#9aa1aa] dark:text-[#6e7580] tabular-nums">
                      {filteredActiveEvents.length}
                    </span>
                  </div>
                </div>

                {filteredActiveEvents.length === 0 ? (
                  <p className="py-8 text-center text-[11.5px] text-[#8a9197] dark:text-[#6e7580]">
                    {eventCategoryFilter
                      ? 'В выбранном разделе активных событий нет.'
                      : 'Активных событий нет.'}
                  </p>
                ) : (
                  <div className="max-h-[280px] overflow-y-auto pr-1">
                    {overdueEvents.length > 0 && (
                      <div className="pb-2 mb-2 border-b border-rose-200/80 dark:border-rose-900/50 space-y-1">
                        <div className="px-1.5 pb-0.5 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-rose-500/80 dark:text-rose-400/80">
                          Просрочено
                        </div>
                        {overdueEvents.map(renderActiveEventRow)}
                      </div>
                    )}

                    <div className="divide-y divide-[#f3f3f4] dark:divide-[#22262e]">
                      {regularActiveEvents.map(renderActiveEventRow)}
                    </div>
                  </div>
                )}
              </div>
            )}

            {showCompletedFeed && (
              <div className="p-4 sm:p-5 min-w-0 flex flex-col">
                <div className="flex items-center justify-between gap-2 pb-2.5 mb-1.5 border-b border-[#f1f2f3] dark:border-[#252a33] shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => onNavigate('/events?bucket=completed')}
                      className="text-[11px] font-semibold tracking-[0.09em] uppercase text-[#1f2326] dark:text-[#eef0f3] hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer"
                    >
                      ГОТОВО
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="flex items-center gap-1" role="group" aria-label="Фильтр готовых по разделам">
                      {EVENT_BRICK_CATEGORIES.map((cat) => {
                        const isSelected = eventCategoryFilter === cat.id;
                        const isDimmed = eventCategoryFilter !== null && !isSelected;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            title={isSelected ? `Сбросить: ${cat.label}` : `Только: ${cat.label}`}
                            aria-label={`Фильтр готовых: ${cat.label}`}
                            aria-pressed={isSelected}
                            onClick={() =>
                              setEventCategoryFilter((prev) => (prev === cat.id ? null : cat.id))
                            }
                            className={`h-[12px] w-[18px] rounded-[3px] ${cat.brickClass} transition-opacity cursor-pointer ${
                              isSelected
                                ? 'ring-1 ring-offset-1 ring-[#1f2326] dark:ring-[#eef0f3] dark:ring-offset-[#181b21]'
                                : isDimmed
                                  ? 'opacity-25 hover:opacity-65'
                                  : 'opacity-85 hover:opacity-100'
                            }`}
                          />
                        );
                      })}
                    </div>
                    <span className="ml-1.5 text-[11px] text-[#9aa1aa] dark:text-[#6e7580] tabular-nums">
                      {completedEvents.length}
                    </span>
                  </div>
                </div>

                {completedEvents.length === 0 ? (
                  <p className="py-8 text-center text-[11.5px] text-[#8a9197] dark:text-[#6e7580]">
                    {eventCategoryFilter
                      ? 'В выбранном разделе готовых событий нет.'
                      : 'Завершённых событий пока нет.'}
                  </p>
                ) : (
                  <div className="max-h-[280px] overflow-y-auto pr-1 divide-y divide-[#f3f3f4] dark:divide-[#22262e]">
                    {completedEvents.map((ev) => (
                      <button
                        key={ev.eventKey}
                        type="button"
                        onClick={() => setSelectedEvent(ev)}
                        className="w-full py-1.5 flex items-stretch text-left hover:bg-[#f6f6f6] dark:hover:bg-[#1f232b] px-1.5 rounded-[5px] transition-colors duration-100 cursor-pointer opacity-65 hover:opacity-100"
                      >
                        <div className="w-[144px] sm:w-[158px] shrink-0 pr-2.5 flex items-center gap-2 border-r border-[#ececee] dark:border-[#2a2f39]">
                          <span className="text-[10.5px] text-[#b8bcc2] dark:text-[#555c67] tabular-nums w-[34px] shrink-0">
                            {ev.clockTime}
                          </span>
                          {renderEventIcon(ev.categoryId)}
                          <span className="text-[11px] text-[#6b7278] dark:text-[#8e96a1] line-through truncate">
                            {ev.categoryLabel}
                          </span>
                        </div>
                        <div className="flex-1 min-w-0 pl-3 flex items-center justify-between gap-2.5">
                          <span className="text-[11.5px] text-[#6b7278] dark:text-[#8e96a1] line-through truncate">
                            {ev.title}
                          </span>
                          {ev.valueLabel && (
                            <span className="text-[11px] text-[#8a9197] dark:text-[#6e7580] line-through tabular-nums shrink-0">
                              {ev.valueLabel}
                            </span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Slide-over event details drawer (viewing NEVER mutates source doc status) */}
      {selectedEvent && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-[var(--bg-backdrop)]"
            onClick={() => setSelectedEvent(null)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-full max-w-[420px] h-full bg-white dark:bg-[#181b21] border-l border-[#e3e6ea] dark:border-[#2a2f39] shadow-[var(--shadow-popover)] flex flex-col">
            <div className="px-5 py-4 border-b border-[#eef0f3] dark:border-[#252a33] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    selectedEvent.completed
                      ? 'bg-emerald-500'
                      : selectedEvent.overdue
                        ? 'bg-rose-500'
                        : 'bg-sky-500'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-[12px] font-medium text-[#1f2326] dark:text-[#eef0f3] truncate">
                  {selectedEvent.categoryLabel}
                </span>
                <span className="text-[#8a9197]" aria-hidden="true">·</span>
                <span className="text-[11.5px] text-[#8a9197] dark:text-[#6e7580]">
                  {selectedEvent.statusLabel}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEvent(null)}
                aria-label="Закрыть карточку события"
                className="h-7 w-7 rounded-[6px] inline-flex items-center justify-center text-[#6b7278] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
              <div className="space-y-1.5">
                <h3 className="text-[18px] leading-6 font-semibold tracking-[-0.02em] text-[#1f2326] dark:text-[#eef0f3]">
                  {selectedEvent.title}
                </h3>
                {selectedEvent.valueLabel && (
                  <div className="font-display-num text-[22px] font-bold text-[#1f2326] dark:text-[#eef0f3]">
                    {selectedEvent.valueLabel}
                  </div>
                )}
              </div>

              <p className="text-[13px] leading-relaxed text-[#4a4f55] dark:text-[#c5cad2]">
                {selectedEvent.detail}
              </p>

              <div className="divide-y divide-[#eef0f3] dark:border-[#252a33] border-y border-[#eef0f3] dark:divide-[#252a33] text-[12px]">
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#8a9197] dark:text-[#6e7580]">Время</span>
                  <span className="text-[#1f2326] dark:text-[#eef0f3] tabular-nums">
                    {selectedEvent.dateLabel}, {selectedEvent.clockTime}
                  </span>
                </div>
                {selectedEvent.ownerName && (
                  <div className="py-2.5 flex justify-between gap-4">
                    <span className="text-[#8a9197] dark:text-[#6e7580]">Ответственный</span>
                    <span className="text-[#1f2326] dark:text-[#eef0f3]">
                      {selectedEvent.ownerName}
                    </span>
                  </div>
                )}
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#8a9197] dark:text-[#6e7580]">Источник</span>
                  <span className="text-[#6b7278] dark:text-[#8e96a1] font-mono text-[11px]">
                    {selectedEvent.source}
                  </span>
                </div>
              </div>
            </div>

            <div className="px-5 py-4 border-t border-[#eef0f3] dark:border-[#252a33] flex flex-wrap items-center justify-between gap-2">
              {!selectedEvent.completed && !selectedEvent.deferredUntilDate ? (
                <button
                  type="button"
                  disabled={deferBusyKey === selectedEvent.eventKey}
                  onClick={() => void handleDeferTomorrow(selectedEvent)}
                  className="h-9 px-3 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1c1f25] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] text-[12px] text-[#4a4f55] dark:text-[#c5cad2] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
                >
                  <CornerDownRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  <span>На завтра</span>
                </button>
              ) : (
                <span className="text-[11.5px] text-[#8a9197]">
                  {selectedEvent.completed
                    ? 'Статус из документа-источника'
                    : 'Напоминание перенесено на завтра'}
                </span>
              )}

              <button
                type="button"
                onClick={() => {
                  const target = selectedEvent.targetPath;
                  setSelectedEvent(null);
                  onNavigate(target);
                }}
                className="h-9 px-3.5 rounded-[6px] bg-[#17191d] dark:bg-[#eef0f3] text-white dark:text-[#15171a] text-[12px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
              >
                <span>{selectedEvent.targetLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Services (РЕМОНТ) list modal */}
      {servicesModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="services-modal-title"
        >
          <div
            className="fixed inset-0 bg-[var(--bg-backdrop)]"
            onClick={() => setServicesModalOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-[600px] max-h-[82vh] flex flex-col rounded-[14px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#181b21] shadow-[var(--shadow-popover)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#eef0f3] dark:border-[#252a33] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-[8px] bg-sky-50 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 inline-flex items-center justify-center shrink-0">
                  <Wrench className="w-4 h-4" strokeWidth={ICON_STROKE} />
                </span>
                <div className="min-w-0">
                  <h3
                    id="services-modal-title"
                    className="text-[15px] font-semibold text-[#15171a] dark:text-[#f2f4f7]"
                  >
                    Услуги и ремонт
                  </h3>
                  <p className="text-[12px] text-[#7a828c] dark:text-[#868e99]">
                    {sales
                      ? `${PERIOD_LABELS[period]} · ${sales.dateFrom} — ${sales.dateTo} · Итого: ${formatMoney(sales.channels?.services.amount ?? '0')}`
                      : PERIOD_LABELS[period]}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setServicesModalOpen(false)}
                aria-label="Закрыть"
                className="w-8 h-8 rounded-[8px] inline-flex items-center justify-center text-[#8a9197] hover:text-[#15171a] dark:hover:text-white hover:bg-[#f3f4f6] dark:hover:bg-[#232730] cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#f1f2f4] dark:divide-[#232730] px-5 py-2">
              {!sales?.channels || sales.channels.services.items.length === 0 ? (
                <div className="py-10 text-center text-[13px] text-[#8a9197]">
                  За выбранный период продаж по позиции «РЕМОНТ» нет.
                </div>
              ) : (
                sales.channels.services.items.map((item, idx) => (
                  <button
                    key={`${item.saleId}-${idx}`}
                    type="button"
                    onClick={() => {
                      setServicesModalOpen(false);
                      onNavigate(`/sales?sale=${encodeURIComponent(item.saleId)}`);
                    }}
                    className="w-full py-3 flex items-center justify-between gap-3 text-left hover:bg-[#f6f7f9] dark:hover:bg-[#1f232b] px-2 -mx-2 rounded-[8px] transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-[#15171a] dark:text-[#eef0f3] truncate">
                        {item.productName}
                      </div>
                      <div className="text-[11.5px] text-[#7a828c] dark:text-[#868e99] tabular-nums">
                        Чек {item.saleNumber} ·{' '}
                        {new Date(item.soldAt).toLocaleString('ru-RU', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        · кол-во: {formatPlain(item.qty)}
                      </div>
                    </div>
                    <div className="text-[13.5px] font-semibold tabular-nums text-[#15171a] dark:text-[#f2f4f7] shrink-0">
                      {formatMoney(item.lineTotal)}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="px-5 py-3 border-t border-[#eef0f3] dark:border-[#252a33] flex items-center justify-between gap-2 bg-[#fafbfc] dark:bg-[#15181e]">
              <span className="text-[12px] text-[#7a828c] tabular-nums">
                Позиций: {sales?.channels?.services.itemsCount ?? 0}
              </span>
              <button
                type="button"
                onClick={() => setServicesModalOpen(false)}
                className="h-9 px-4 rounded-[8px] bg-[#17191d] dark:bg-[#eef0f3] text-white dark:text-[#15171a] text-[12.5px] font-medium cursor-pointer"
              >
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Direct-to-action Quick Creation Modals */}
      <StoreWriteOffModal
        open={writeOffOpen}
        initialWarehouses={quickWarehouses}
        onClose={() => setWriteOffOpen(false)}
        onCompleted={() => {
          void loadSummary();
          void loadEvents();
        }}
      />

      <ProductCreateModal
        open={createProductOpen}
        categories={quickCategories}
        brands={quickBrands}
        onClose={() => setCreateProductOpen(false)}
        onCreated={(created) => {
          setCreateProductOpen(false);
          void loadSummary();
          void loadEvents();
          onNavigate(`/products?product=${encodeURIComponent(created.id)}`);
        }}
      />

      {createSaleOpen && (
        <SaleEditorModal
          mode="create"
          warehouses={quickWarehouses}
          canOverridePrice={canOverridePrice}
          onClose={() => setCreateSaleOpen(false)}
          onSaved={(created) => {
            setCreateSaleOpen(false);
            void loadSummary();
            void loadSales();
            void loadPos();
            void loadEvents();
            onNavigate(`/sales?sale=${encodeURIComponent(created.id)}`);
          }}
        />
      )}

      {createReturnOpen && (
        <ReturnEditorModal
          mode="create"
          warehouses={quickWarehouses}
          canReturnWithoutSale={canReturnWithoutSale}
          canOverridePrice={canOverridePrice}
          onClose={() => setCreateReturnOpen(false)}
          onSaved={(created) => {
            setCreateReturnOpen(false);
            void loadSummary();
            void loadSales();
            void loadEvents();
            onNavigate(`/returns?return=${encodeURIComponent(created.id)}`);
          }}
        />
      )}

      {createReceiptOpen && (
        <PurchaseReceiptFormModal
          mode="create"
          warehouses={quickWarehouses}
          suppliers={quickSuppliers}
          onClose={() => setCreateReceiptOpen(false)}
          onSaved={(created) => {
            setCreateReceiptOpen(false);
            void loadSummary();
            void loadEvents();
            onNavigate(`/purchases?tab=receipts&receipt=${encodeURIComponent(created.id)}`);
          }}
        />
      )}

      <MissedDemandQuickModal
        open={missedDemandOpen}
        onClose={() => setMissedDemandOpen(false)}
        onSaved={() => {
          void loadEvents();
        }}
      />
    </div>
  );
}
