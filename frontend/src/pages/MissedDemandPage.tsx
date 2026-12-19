import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  UNMET_DEMAND_ANALOG_OUTCOMES,
  UNMET_DEMAND_ANALOG_OUTCOME_LABELS_RU,
  UNMET_DEMAND_CHANNELS,
  UNMET_DEMAND_CHANNEL_LABELS_RU,
  UNMET_DEMAND_REASON_CODES,
  UNMET_DEMAND_REASON_LABELS_RU,
  type CatalogFiltersResponse,
  type CatalogProductDetailResponse,
  type CatalogProductListItem,
  type CreateUnmetDemandBody,
  type InventoryBalanceListItem,
  type UnmetDemandAnalogOutcome,
  type UnmetDemandChannel,
  type UnmetDemandEntryDto,
  type UnmetDemandListResponse,
  type UnmetDemandReasonCode,
  type UnmetDemandStockContextDto,
  type UnmetDemandSummaryResponse,
} from '../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  PageHeader,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';

const STORE_TZ = 'Europe/Samara';
const INT_FORMATTER = new Intl.NumberFormat('ru-RU');

function formatInt(value: number): string {
  return INT_FORMATTER.format(value);
}

function formatMoney(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'н/д';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 'н/д';
  return `${num.toLocaleString('ru-RU', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })} ₽`;
}

function formatQty(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'н/д';
  return `${value.toLocaleString('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  })} %`;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      timeZone: STORE_TZ,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatStockAvailableLabel(stock: UnmetDemandStockContextDto | null): string {
  if (!stock) return '—';
  if (stock.isUnknown || stock.totalAvailableQty === null) {
    if (stock.syncStatus === 'missing') return 'нет данных об остатке';
    return 'н/д (остаток неизвестен)';
  }
  return `${formatQty(stock.totalAvailableQty)} доступно`;
}

function readInitialQueryParams(): {
  productId: string | null;
  categoryId: string | null;
  warehouseId: string | null;
  freeTextQuery: string;
} {
  try {
    const params = new URLSearchParams(window.location.search);
    return {
      productId: params.get('productId')?.trim() || null,
      categoryId: params.get('categoryId')?.trim() || null,
      warehouseId: params.get('warehouseId')?.trim() || null,
      freeTextQuery: params.get('freeTextQuery')?.trim() || '',
    };
  } catch {
    return { productId: null, categoryId: null, warehouseId: null, freeTextQuery: '' };
  }
}

interface SelectedProductSummary {
  id: string;
  name: string;
  sku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  retailPrice: string | null;
}

function ProductSearchPicker({
  label,
  placeholder,
  selected,
  onSelect,
  onClear,
}: {
  label: string;
  placeholder: string;
  selected: SelectedProductSummary | null;
  onSelect: (product: CatalogProductListItem) => void;
  onClear: () => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogProductListItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || selected) {
      setResults([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiClient.getCatalogProducts({
          q: trimmed,
          status: 'active',
          page: 1,
          pageSize: 8,
        });
        if (!cancelled) {
          setResults(res.items);
          setOpen(true);
        }
      } catch {
        if (!cancelled) {
          setResults([]);
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, selected]);

  if (selected) {
    return (
      <div className="space-y-1">
        <span className="block text-[12px] text-[var(--text-secondary)]">{label}</span>
        <div className="h-[var(--control-height-md)] px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2">
          <span className="text-[13px] text-[var(--text-primary)] truncate">
            {selected.name}
            {selected.sku ? ` · ${selected.sku}` : ''}
          </span>
          <button
            type="button"
            onClick={() => {
              onClear();
              setQuery('');
              setResults([]);
              setOpen(false);
            }}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
            title="Сбросить выбранный товар"
          >
            <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1 relative">
      <label className="block text-[12px] text-[var(--text-secondary)]">{label}</label>
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
          strokeWidth={ICON_STROKE}
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            if (results.length > 0) setOpen(true);
          }}
          placeholder={placeholder}
          className="w-full h-[var(--control-height-md)] pl-8 pr-2.5 text-[13px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-strong)] focus:border-[var(--border-strong)] focus:bg-[var(--input-focus-bg)] focus:outline-none transition-colors duration-100"
        />
      </div>

      {open && (query.trim().length > 0) && (
        <div className="absolute z-30 left-0 right-0 mt-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-60 overflow-y-auto">
          {searching && (
            <div className="px-3 py-2 text-[12px] text-[var(--text-muted)]">Поиск в каталоге...</div>
          )}
          {!searching && results.length === 0 && (
            <div className="px-3 py-2 text-[12px] text-[var(--text-muted)]">
              Ничего не найдено — можно сохранить как текстовый запрос
            </div>
          )}
          {!searching &&
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelect(item);
                  setQuery('');
                  setResults([]);
                  setOpen(false);
                }}
                className="w-full px-3 py-2 text-left hover:bg-[var(--bg-hover)] border-b last:border-b-0 border-[var(--divider)] flex items-center justify-between gap-3 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[13px] text-[var(--text-primary)] truncate">{item.name}</div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                    {[item.sku ? `SKU ${item.sku}` : null, item.categoryName]
                      .filter(Boolean)
                      .join(' · ') || 'Без категории'}
                  </div>
                </div>
                <span className="text-[12px] text-[var(--text-secondary)] tabular-nums shrink-0">
                  {formatMoney(item.retailPrice)}
                </span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function MissedDemandPage({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const initialParams = useMemo(() => readInitialQueryParams(), []);

  // Quick-entry form state (ZERO mandatory user fields per D-09)
  const [selectedProduct, setSelectedProduct] = useState<SelectedProductSummary | null>(null);
  const [selectedProductDetail, setSelectedProductDetail] =
    useState<CatalogProductDetailResponse | null>(null);
  const [selectedProductBalances, setSelectedProductBalances] = useState<
    InventoryBalanceListItem[]
  >([]);
  const [selectedProductLoading, setSelectedProductLoading] = useState(false);

  const [offeredProduct, setOfferedProduct] = useState<SelectedProductSummary | null>(null);
  const [categoryId, setCategoryId] = useState(initialParams.categoryId ?? '');
  const [warehouseId, setWarehouseId] = useState(initialParams.warehouseId ?? '');
  const [freeTextQuery, setFreeTextQuery] = useState(initialParams.freeTextQuery);
  const [requestedQty, setRequestedQty] = useState('1');
  const [reasonCode, setReasonCode] = useState<UnmetDemandReasonCode | ''>('');
  const [analogOutcome, setAnalogOutcome] = useState<UnmetDemandAnalogOutcome | ''>('');
  const [channel, setChannel] = useState<UnmetDemandChannel>('retail_store');
  const [estimatedUnitPrice, setEstimatedUnitPrice] = useState('');
  const [comment, setComment] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lastCreatedEntry, setLastCreatedEntry] = useState<UnmetDemandEntryDto | null>(null);

  // Catalog categories for optional selector & filters
  const [catalogFilters, setCatalogFilters] = useState<CatalogFiltersResponse | null>(null);

  // Journal filters
  const [filterSearch, setFilterSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [filterCategoryId, setFilterCategoryId] = useState('');
  const [filterWarehouseId, setFilterWarehouseId] = useState('');
  const [filterReasonCode, setFilterReasonCode] = useState<UnmetDemandReasonCode | ''>('');
  const [filterAnalogOutcome, setFilterAnalogOutcome] = useState<UnmetDemandAnalogOutcome | ''>('');
  const [filterChannel, setFilterChannel] = useState<UnmetDemandChannel | ''>('');
  const [onlyIncomplete, setOnlyIncomplete] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 25;

  // Data state
  const [listData, setListData] = useState<UnmetDemandListResponse | null>(null);
  const [summaryData, setSummaryData] = useState<UnmetDemandSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch((prev) => {
        const next = filterSearch.trim();
        if (prev !== next) setPage(1);
        return next;
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [filterSearch]);

  useEffect(() => {
    let active = true;
    void apiClient
      .getCatalogFilters()
      .then((res) => {
        if (active) setCatalogFilters(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const loadProductContext = useCallback(async (productId: string) => {
    setSelectedProductLoading(true);
    try {
      const detail = await apiClient.getCatalogProductDetail(productId);
      setSelectedProductDetail(detail);
      setSelectedProduct({
        id: detail.id,
        name: detail.name,
        sku: detail.sku,
        categoryId: detail.category?.id ?? null,
        categoryName: detail.category?.name ?? null,
        retailPrice: detail.retailPrice,
      });
      if (detail.category?.id) {
        setCategoryId((prev) => prev || detail.category!.id);
      }

      const searchTerm = detail.sku || detail.externalCode || detail.name;
      try {
        const balancesRes = await apiClient.getInventoryBalances({
          q: searchTerm,
          page: 1,
          pageSize: 20,
        });
        setSelectedProductBalances(
          balancesRes.items.filter((item) => item.productId === detail.id),
        );
      } catch {
        setSelectedProductBalances([]);
      }
    } catch {
      setSelectedProductDetail(null);
      setSelectedProductBalances([]);
    } finally {
      setSelectedProductLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialParams.productId) {
      void loadProductContext(initialParams.productId);
    }
  }, [initialParams.productId, loadProductContext]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const commonFilters = {
        from: filterFrom || undefined,
        to: filterTo || undefined,
        categoryId: filterCategoryId || undefined,
        warehouseId: filterWarehouseId || undefined,
        reasonCode: filterReasonCode || undefined,
        analogOutcome: filterAnalogOutcome || undefined,
        channel: filterChannel || undefined,
        search: debouncedSearch || undefined,
      };

      const [listRes, summaryRes] = await Promise.all([
        apiClient.getMissedDemandList({
          ...commonFilters,
          onlyIncomplete,
          page,
          pageSize,
        }),
        apiClient.getMissedDemandSummary(commonFilters),
      ]);

      setListData(listRes);
      setSummaryData(summaryRes);
      setWarehouseId((prev) => prev || listRes.defaultWarehouseId || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить упущенный спрос');
    } finally {
      setLoading(false);
    }
  }, [
    filterFrom,
    filterTo,
    filterCategoryId,
    filterWarehouseId,
    filterReasonCode,
    filterAnalogOutcome,
    filterChannel,
    debouncedSearch,
    onlyIncomplete,
    page,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSelectMainProduct = (item: CatalogProductListItem) => {
    setSelectedProduct({
      id: item.id,
      name: item.name,
      sku: item.sku,
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      retailPrice: item.retailPrice,
    });
    if (item.categoryId) {
      setCategoryId(item.categoryId);
    }
    void loadProductContext(item.id);
  };

  const handleClearMainProduct = () => {
    setSelectedProduct(null);
    setSelectedProductDetail(null);
    setSelectedProductBalances([]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);

    try {
      const payload: CreateUnmetDemandBody = {
        warehouseId: warehouseId || null,
        productId: selectedProduct?.id ?? null,
        categoryId: categoryId || null,
        freeTextQuery: freeTextQuery.trim() || null,
        requestedQty: requestedQty.trim() ? Number(requestedQty.trim().replace(',', '.')) : null,
        reasonCode: reasonCode || null,
        analogOutcome: analogOutcome || null,
        offeredProductId: offeredProduct?.id ?? null,
        channel: channel || null,
        comment: comment.trim() || null,
        estimatedUnitPrice: estimatedUnitPrice.trim()
          ? Number(estimatedUnitPrice.trim().replace(',', '.'))
          : null,
      };

      const res = await apiClient.createMissedDemandEntry(payload);
      setLastCreatedEntry(res.item);

      // Reset optional details while keeping quick-entry ergonomics
      setSelectedProduct(null);
      setSelectedProductDetail(null);
      setSelectedProductBalances([]);
      setOfferedProduct(null);
      setCategoryId('');
      setFreeTextQuery('');
      setRequestedQty('1');
      setReasonCode('');
      setAnalogOutcome('');
      setEstimatedUnitPrice('');
      setComment('');
      setPage(1);

      await loadData();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Не удалось сохранить обращение упущенного спроса',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const resetFilters = () => {
    setFilterSearch('');
    setDebouncedSearch('');
    setFilterFrom('');
    setFilterTo('');
    setFilterCategoryId('');
    setFilterWarehouseId('');
    setFilterReasonCode('');
    setFilterAnalogOutcome('');
    setFilterChannel('');
    setOnlyIncomplete(false);
    setPage(1);
  };

  const canCreate = listData?.canCreate ?? summaryData?.canCreate ?? true;
  const warehouses = listData?.warehouses ?? summaryData?.warehouses ?? [];
  const categories = catalogFilters?.categories ?? [];
  const summary = summaryData?.summary;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Упущенный спрос"
        meta={summary ? `${formatInt(summary.unmetRequestsCount.total)} обращений` : undefined}
        description="Быстрая фиксация отказов и неудовлетворённого спроса без обязательных ручных полей (D-09). Оценка упущенной выручки носит аналитический характер и отделена от фактического NetRevenue."
        action={
          <Button size="sm" variant="secondary" disabled={loading} onClick={() => void loadData()}>
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
        }
      />

      {canCreate && (
        <SurfaceCard className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[14px] font-medium text-[var(--text-primary)]">
                Быстрая фиксация обращения
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)]">
                Любые поля необязательны: можно сохранить в 1 клик сразу при обращении клиента или уточнить детали.
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={submitting}
              onClick={(e) => void handleSubmit(e as unknown as React.FormEvent)}
            >
              <Plus className="w-4 h-4" strokeWidth={ICON_STROKE} />
              <span>{submitting ? 'Сохранение...' : 'Зафиксировать обращение (1 клик)'}</span>
            </Button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <ProductSearchPicker
                label="Товар из каталога (опц.)"
                placeholder="Поиск по названию, SKU, штрихкоду..."
                selected={selectedProduct}
                onSelect={handleSelectMainProduct}
                onClear={handleClearMainProduct}
              />

              <FieldInput
                id="md-free-text"
                label="Текстовый запрос (опц.)"
                placeholder="Например: прицел 1-6x24, ремень..."
                value={freeTextQuery}
                onChange={(e) => setFreeTextQuery(e.target.value)}
              />

              <FieldSelect
                id="md-category"
                label="Категория (опц.)"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <option value="">Не выбрана</option>
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </FieldSelect>

              <FieldSelect
                id="md-reason"
                label="Причина (опц.)"
                value={reasonCode}
                onChange={(e) => setReasonCode(e.target.value as UnmetDemandReasonCode | '')}
              >
                <option value="">Не указана</option>
                {UNMET_DEMAND_REASON_CODES.map((code) => (
                  <option key={code} value={code}>
                    {UNMET_DEMAND_REASON_LABELS_RU[code]}
                  </option>
                ))}
              </FieldSelect>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <FieldInput
                id="md-qty"
                label="Кол-во (опц.)"
                type="number"
                step="any"
                min="0.001"
                placeholder="1"
                value={requestedQty}
                onChange={(e) => setRequestedQty(e.target.value)}
              />

              <FieldSelect
                id="md-analog-outcome"
                label="Исход аналога (опц.)"
                value={analogOutcome}
                onChange={(e) => setAnalogOutcome(e.target.value as UnmetDemandAnalogOutcome | '')}
              >
                <option value="">Не указан</option>
                {UNMET_DEMAND_ANALOG_OUTCOMES.map((outcome) => (
                  <option key={outcome} value={outcome}>
                    {UNMET_DEMAND_ANALOG_OUTCOME_LABELS_RU[outcome]}
                  </option>
                ))}
              </FieldSelect>

              <div className="lg:col-span-2">
                <ProductSearchPicker
                  label="Предложенный аналог (опц.)"
                  placeholder="Найти предложенный аналог..."
                  selected={offeredProduct}
                  onSelect={(item) =>
                    setOfferedProduct({
                      id: item.id,
                      name: item.name,
                      sku: item.sku,
                      categoryId: item.categoryId,
                      categoryName: item.categoryName,
                      retailPrice: item.retailPrice,
                    })
                  }
                  onClear={() => setOfferedProduct(null)}
                />
              </div>

              <FieldSelect
                id="md-channel"
                label="Канал"
                value={channel}
                onChange={(e) => setChannel(e.target.value as UnmetDemandChannel)}
              >
                {UNMET_DEMAND_CHANNELS.map((ch) => (
                  <option key={ch} value={ch}>
                    {UNMET_DEMAND_CHANNEL_LABELS_RU[ch]}
                  </option>
                ))}
              </FieldSelect>

              <FieldInput
                id="md-est-price"
                label="Оц. цена, ₽ (опц.)"
                type="number"
                step="0.01"
                min="0.01"
                placeholder={
                  selectedProduct?.retailPrice && Number(selectedProduct.retailPrice) > 0
                    ? `Каталог: ${selectedProduct.retailPrice}`
                    : 'Авто по товару'
                }
                value={estimatedUnitPrice}
                onChange={(e) => setEstimatedUnitPrice(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div className="md:col-span-2">
                <FieldInput
                  id="md-comment"
                  label="Комментарий (опц.)"
                  placeholder="Дополнительный контекст по запросу клиента..."
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              </div>

              <FieldSelect
                id="md-warehouse"
                label="Склад / точка"
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
              >
                <option value="">По умолчанию</option>
                {warehouses.map((wh) => (
                  <option key={wh.id} value={wh.id}>
                    {wh.name}
                  </option>
                ))}
              </FieldSelect>
            </div>
          </form>

          {selectedProduct && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 flex flex-wrap items-center justify-between gap-3 text-[12px]">
              <div className="space-y-0.5 min-w-0">
                <div className="text-[var(--text-primary)] font-medium">
                  Контекст каталога и остатков: {selectedProduct.name}
                </div>
                {selectedProductLoading ? (
                  <div className="text-[var(--text-muted)]">Загрузка остатков из inventory_balances...</div>
                ) : selectedProductDetail ? (
                  <div className="text-[var(--text-secondary)] tabular-nums">
                    Розничная цена: {formatMoney(selectedProductDetail.retailPrice)} ·{' '}
                    {selectedProductBalances.length === 0
                      ? 'Остатки: нет данных об остатках на складах'
                      : selectedProductBalances
                          .map((b) => {
                            if (b.isStockUnknown || b.physicalQty === null) {
                              return `${b.warehouseName}: н/д (остаток неизвестен)`;
                            }
                            const phys = Number(b.physicalQty);
                            const res = Number(b.reservedQty ?? '0');
                            const avail = Number.isFinite(phys) && Number.isFinite(res) ? phys - res : null;
                            return `${b.warehouseName}: ${formatQty(avail)} доступно (физ. ${formatQty(b.physicalQty)}, резерв ${formatQty(b.reservedQty)})`;
                          })
                          .join(' · ')}
                  </div>
                ) : (
                  <div className="text-[var(--text-muted)]">Цена: {formatMoney(selectedProduct.retailPrice)}</div>
                )}
              </div>
              {onNavigate && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onNavigate(`/products?product=${selectedProduct.id}`)}
                >
                  <ExternalLink className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  <span>Карточка товара</span>
                </Button>
              )}
            </div>
          )}

          {submitError && <StatusText tone="error">{submitError}</StatusText>}

          {lastCreatedEntry && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
              <StatusText tone="ok">
                Запись сохранена ({formatDateTime(lastCreatedEntry.createdAt)}) ·{' '}
                {lastCreatedEntry.productName ||
                  lastCreatedEntry.freeTextQuery ||
                  lastCreatedEntry.categoryName ||
                  'Зафиксировано в 1 клик без доп. деталей'}
              </StatusText>
              <button
                type="button"
                onClick={() => setLastCreatedEntry(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Скрыть
              </button>
            </div>
          )}
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard className="flex flex-wrap items-center justify-between gap-3">
          <StatusText tone="error">{error}</StatusText>
          <Button size="sm" variant="secondary" onClick={() => void loadData()}>
            Повторить
          </Button>
        </SurfaceCard>
      )}

      {summary && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <SurfaceCard className="space-y-1.5">
              <div className="text-[12px] text-[var(--text-secondary)]">
                Зафиксировано обращений
              </div>
              <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
                {formatInt(summary.unmetRequestsCount.total)}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                С деталями: {formatInt(summary.unmetRequestsCount.completeEntriesCount)} ·
                В 1 клик без деталей: {formatInt(summary.unmetRequestsCount.incompleteEntriesCount)} ·
                Без причины: {formatInt(summary.unmetRequestsCount.withoutReasonCount)}
              </div>
            </SurfaceCard>

            <SurfaceCard className="space-y-1.5">
              <div className="text-[12px] text-[var(--text-secondary)]">
                Принятие аналогов (AnalogAcceptanceRate)
              </div>
              <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
                {formatPct(summary.analogAcceptanceRate.acceptanceRatePct)}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                Принято: {formatInt(summary.analogAcceptanceRate.acceptedCount)} ·
                Отказов: {formatInt(summary.analogAcceptanceRate.rejectedCount)} ·
                Вне расчёта (не предл./неизв.):{' '}
                {formatInt(
                  summary.analogAcceptanceRate.notOfferedCount +
                    summary.analogAcceptanceRate.unknownOutcomeCount,
                )}
              </div>
            </SurfaceCard>

            <SurfaceCard className="space-y-1.5">
              <div className="text-[12px] text-[var(--text-secondary)]">
                Оценка упущенной выручки · Оценка
              </div>
              <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
                {formatMoney(summary.estimatedLostRevenue.amountRub)}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                С ценой: {formatInt(summary.estimatedLostRevenue.pricedEntriesCount)} ·
                Без цены: {formatInt(summary.estimatedLostRevenue.unpricedEntriesCount)} ·
                Спасено аналогом: {formatInt(summary.estimatedLostRevenue.excludedAcceptedAnalogCount)}
              </div>
            </SurfaceCard>

            <SurfaceCard className="space-y-1.5">
              <div className="text-[12px] text-[var(--text-secondary)]">Основные причины</div>
              {summary.reasonDistribution.length === 0 ? (
                <div className="text-[13px] text-[var(--text-muted)]">Нет обращений</div>
              ) : (
                <div className="space-y-1">
                  {summary.reasonDistribution.slice(0, 3).map((item) => (
                    <div
                      key={item.reasonCode ?? 'none'}
                      className="flex items-center justify-between gap-2 text-[12px]"
                    >
                      <span className="text-[var(--text-primary)] truncate">{item.label}</span>
                      <span className="text-[var(--text-secondary)] tabular-nums shrink-0">
                        {formatInt(item.count)} ({formatPct(item.sharePct)})
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </SurfaceCard>
          </div>

          {summaryData?.limitationsNote && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
              {summaryData.limitationsNote}
            </div>
          )}

          {(summary.topProducts.length > 0 || summary.topFreeTextQueries.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-8 space-y-2">
                <SectionTitle
                  title="Топ востребованных товаров каталога"
                  meta="Живой контекст остатков из inventory_balances"
                />
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Товар</TableHeadCell>
                      <TableHeadCell align="right">Обращ.</TableHeadCell>
                      <TableHeadCell align="right">Кол-во</TableHeadCell>
                      <TableHeadCell>Остаток сейчас</TableHeadCell>
                      <TableHeadCell align="right">Оценка потерь</TableHeadCell>
                    </>
                  }
                >
                  {summary.topProducts.length === 0 ? (
                    <TableEmptyRow colSpan={5}>
                      За выбранный период нет обращений с привязкой к товару каталога.
                    </TableEmptyRow>
                  ) : (
                    summary.topProducts.map((item) => (
                      <TableRow key={item.productId}>
                        <TableCell emphasis>
                          {onNavigate ? (
                            <button
                              type="button"
                              onClick={() => onNavigate(`/products?product=${item.productId}`)}
                              className="text-left hover:underline cursor-pointer truncate max-w-[260px] block"
                            >
                              {item.productName}
                            </button>
                          ) : (
                            item.productName
                          )}
                        </TableCell>
                        <TableCell align="right" tabular>
                          {formatInt(item.requestsCount)}
                        </TableCell>
                        <TableCell align="right" tabular>
                          {formatQty(item.totalRequestedQty)}
                        </TableCell>
                        <TableCell tone={item.stock.isUnknown ? 'muted' : 'secondary'} tabular>
                          {formatStockAvailableLabel(item.stock)}
                        </TableCell>
                        <TableCell align="right" tabular>
                          {formatMoney(item.estimatedLostRevenueRub)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </DataTable>
              </div>

              <div className="lg:col-span-4 space-y-2">
                <SectionTitle title="Текстовые запросы без товара" meta="Топ-10" />
                <SurfaceCard padding="sm" className="space-y-2">
                  {summary.topFreeTextQueries.length === 0 ? (
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Свободных текстовых запросов пока нет.
                    </div>
                  ) : (
                    summary.topFreeTextQueries.map((item) => (
                      <div
                        key={item.queryText}
                        className="flex items-center justify-between gap-2 text-[12px] py-1 border-b last:border-b-0 border-[var(--divider)]"
                      >
                        <span className="text-[var(--text-primary)] truncate">{item.queryText}</span>
                        <span className="text-[var(--text-secondary)] tabular-nums shrink-0">
                          {formatInt(item.requestsCount)}
                        </span>
                      </div>
                    ))
                  )}
                </SurfaceCard>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="space-y-3">
        <SectionTitle
          title="Журнал обращений упущенного спроса"
          meta={listData ? `Всего: ${formatInt(listData.pagination.total)}` : undefined}
        />

        <SurfaceCard padding="sm" className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <FieldInput
              size="sm"
              placeholder="Поиск: товар, SKU, текст..."
              value={filterSearch}
              onChange={(e) => setFilterSearch(e.target.value)}
            />
            <FieldInput
              size="sm"
              type="date"
              value={filterFrom}
              onChange={(e) => {
                setFilterFrom(e.target.value);
                setPage(1);
              }}
              aria-label="Дата с"
            />
            <FieldInput
              size="sm"
              type="date"
              value={filterTo}
              onChange={(e) => {
                setFilterTo(e.target.value);
                setPage(1);
              }}
              aria-label="Дата по"
            />
            <FieldSelect
              size="sm"
              value={filterReasonCode}
              onChange={(e) => {
                setFilterReasonCode(e.target.value as UnmetDemandReasonCode | '');
                setPage(1);
              }}
            >
              <option value="">Все причины</option>
              {UNMET_DEMAND_REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {UNMET_DEMAND_REASON_LABELS_RU[code]}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              size="sm"
              value={filterAnalogOutcome}
              onChange={(e) => {
                setFilterAnalogOutcome(e.target.value as UnmetDemandAnalogOutcome | '');
                setPage(1);
              }}
            >
              <option value="">Любой исход аналога</option>
              {UNMET_DEMAND_ANALOG_OUTCOMES.map((outcome) => (
                <option key={outcome} value={outcome}>
                  {UNMET_DEMAND_ANALOG_OUTCOME_LABELS_RU[outcome]}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              size="sm"
              value={filterChannel}
              onChange={(e) => {
                setFilterChannel(e.target.value as UnmetDemandChannel | '');
                setPage(1);
              }}
            >
              <option value="">Все каналы</option>
              {UNMET_DEMAND_CHANNELS.map((ch) => (
                <option key={ch} value={ch}>
                  {UNMET_DEMAND_CHANNEL_LABELS_RU[ch]}
                </option>
              ))}
            </FieldSelect>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <FieldSelect
                size="sm"
                value={filterCategoryId}
                onChange={(e) => {
                  setFilterCategoryId(e.target.value);
                  setPage(1);
                }}
                className="min-w-44"
              >
                <option value="">Все категории</option>
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </FieldSelect>

              {warehouses.length > 1 && (
                <FieldSelect
                  size="sm"
                  value={filterWarehouseId}
                  onChange={(e) => {
                    setFilterWarehouseId(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Все склады</option>
                  {warehouses.map((wh) => (
                    <option key={wh.id} value={wh.id}>
                      {wh.name}
                    </option>
                  ))}
                </FieldSelect>
              )}

              <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyIncomplete}
                  onChange={(e) => {
                    setOnlyIncomplete(e.target.checked);
                    setPage(1);
                  }}
                />
                <span>Только неполные (1 клик)</span>
              </label>
            </div>

            <Button size="sm" variant="ghost" onClick={resetFilters}>
              Сбросить фильтры
            </Button>
          </div>
        </SurfaceCard>

        <DataTable
          headers={
            <>
              <TableHeadCell>Дата</TableHeadCell>
              <TableHeadCell>Запрос / Товар</TableHeadCell>
              <TableHeadCell align="right">Кол-во</TableHeadCell>
              <TableHeadCell>Остаток сейчас</TableHeadCell>
              <TableHeadCell>Причина</TableHeadCell>
              <TableHeadCell>Аналог / исход</TableHeadCell>
              <TableHeadCell align="right">Оценка потерь</TableHeadCell>
              <TableHeadCell>Канал / Автор</TableHeadCell>
            </>
          }
        >
          {loading && !listData ? (
            <TableEmptyRow colSpan={8}>Загрузка журнала упущенного спроса...</TableEmptyRow>
          ) : !listData || listData.items.length === 0 ? (
            <TableEmptyRow colSpan={8}>
              Записей упущенного спроса за выбранные фильтры пока нет.
            </TableEmptyRow>
          ) : (
            listData.items.map((row) => (
              <TableRow key={row.id}>
                <TableCell tone="muted" tabular>
                  {formatDateTime(row.createdAt)}
                </TableCell>
                <TableCell>
                  <div className="max-w-[260px] truncate">
                    {row.productId && row.productName ? (
                      onNavigate ? (
                        <button
                          type="button"
                          onClick={() => onNavigate(`/products?product=${row.productId}`)}
                          className="text-[var(--text-primary)] font-medium hover:underline cursor-pointer truncate block"
                        >
                          {row.productName}
                        </button>
                      ) : (
                        <span className="font-medium">{row.productName}</span>
                      )
                    ) : row.freeTextQuery ? (
                      <span>{row.freeTextQuery}</span>
                    ) : row.categoryName ? (
                      <span className="text-[var(--text-secondary)]">Категория: {row.categoryName}</span>
                    ) : (
                      <span className="text-[var(--text-muted)]">Быстрая фиксация (без деталей)</span>
                    )}
                    {(row.comment || row.categoryName) && (
                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                        {[row.categoryName, row.comment].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </div>
                </TableCell>
                <TableCell align="right" tabular>
                  {formatQty(row.requestedQty)}
                </TableCell>
                <TableCell tone={row.productStock?.isUnknown ? 'muted' : 'secondary'} tabular>
                  {row.productStock ? formatStockAvailableLabel(row.productStock) : '—'}
                </TableCell>
                <TableCell tone={row.reasonCode ? 'secondary' : 'muted'}>
                  {row.reasonCode ? UNMET_DEMAND_REASON_LABELS_RU[row.reasonCode] : 'Не указана'}
                </TableCell>
                <TableCell tone={row.analogOutcome ? 'secondary' : 'muted'}>
                  <div className="max-w-[210px] truncate">
                    {row.analogOutcome
                      ? UNMET_DEMAND_ANALOG_OUTCOME_LABELS_RU[row.analogOutcome]
                      : 'Не указан'}
                    {row.offeredProductName && (
                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                        {row.offeredProductName}
                      </div>
                    )}
                  </div>
                </TableCell>
                <TableCell align="right" tabular tone={row.analogOutcome === 'accepted' ? 'muted' : 'primary'}>
                  {row.analogOutcome === 'accepted'
                    ? 'Аналог принят'
                    : formatMoney(row.estimatedLineLostRevenue)}
                </TableCell>
                <TableCell tone="muted">
                  <div className="max-w-[170px] truncate">
                    {[
                      row.channel ? UNMET_DEMAND_CHANNEL_LABELS_RU[row.channel] : null,
                      row.createdByName,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </div>
                </TableCell>
              </TableRow>
            ))
          )}
        </DataTable>

        {listData && listData.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between gap-4 pt-1 text-[12px] text-[var(--text-secondary)]">
            <span className="tabular-nums">
              Страница {listData.pagination.page} из {listData.pagination.totalPages} · Всего{' '}
              {formatInt(listData.pagination.total)}
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                <span>Назад</span>
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= listData.pagination.totalPages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                <span>Вперёд</span>
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
