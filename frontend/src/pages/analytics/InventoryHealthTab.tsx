import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import {
  STOCK_HEALTH_LABELS_RU,
  STOCK_HEALTH_REASON_CODES,
  STOCK_HEALTH_STATUSES,
  STRATEGIC_ROLES,
  type AnalyticsInventoryHealthResponse,
  type CatalogCategoryOption,
  type InventoryWarehouseOption,
  type StockHealthReasonCode,
  type StockHealthStatus,
  type StrategicRole,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  STOCK_HEALTH_REASON_LABELS_RU,
  STRATEGIC_ROLE_LABELS_RU,
  formatDateOnly,
  formatDec,
  formatInt,
  formatMoney,
  formatPct,
  formatQty,
  stockHealthTone,
} from './analyticsFormatters.ts';

interface InventoryHealthTabProps {
  categories: CatalogCategoryOption[];
  warehouses: InventoryWarehouseOption[];
  canViewInventory: boolean;
  onOpenProduct: (productId: string) => void;
  onNavigate: (path: string) => void;
}

export function InventoryHealthTab({
  categories,
  warehouses,
  canViewInventory,
  onOpenProduct,
  onNavigate,
}: InventoryHealthTabProps) {
  const [stockHealth, setStockHealth] = useState<StockHealthStatus | ''>('');
  const [healthReasonCode, setHealthReasonCode] = useState<StockHealthReasonCode | ''>('');
  const [strategicRole, setStrategicRole] = useState<StrategicRole | ''>('');
  const [categoryId, setCategoryId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [search, setSearch] = useState('');
  const [onlyProtected, setOnlyProtected] = useState(false);
  const [onlyNewArrivals, setOnlyNewArrivals] = useState(false);
  const [onlyHighGapRisk, setOnlyHighGapRisk] = useState(false);
  const [includeExcluded, setIncludeExcluded] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sortBy, setSortBy] = useState('stockValueRetail');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AnalyticsInventoryHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getAnalyticsInventoryHealth({
        stockHealth: stockHealth || undefined,
        healthReasonCode: healthReasonCode || undefined,
        strategicRole: strategicRole || undefined,
        categoryId: categoryId || undefined,
        warehouseId: warehouseId || undefined,
        search: search.trim() || undefined,
        onlyProtected,
        onlyNewArrivals,
        onlyHighGapRisk,
        includeExcluded,
        includeArchived,
        sortBy,
        sortDir: sortBy === 'daysOfStockLeft' ? 'asc' : 'desc',
        page,
        pageSize: 30,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить здоровье склада');
    } finally {
      setLoading(false);
    }
  }, [
    stockHealth,
    healthReasonCode,
    strategicRole,
    categoryId,
    warehouseId,
    search,
    onlyProtected,
    onlyNewArrivals,
    onlyHighGapRisk,
    includeExcluded,
    includeArchived,
    sortBy,
    page,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-5">
      {data && (
        <SurfaceCard padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="text-[var(--text-secondary)]">{data.disclaimer}</span>
            {canViewInventory && (
              <Button size="sm" variant="secondary" onClick={() => onNavigate('/inventory')}>
                Перейти в «Склад 2A»
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </Button>
            )}
          </div>
        </SurfaceCard>
      )}

      {/* 7 Status Cards */}
      {data && (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
          {STOCK_HEALTH_STATUSES.map((statusCode) => {
            const st = data.summary.byStatus.find((x) => x.status === statusCode);
            const active = stockHealth === statusCode;
            return (
              <button
                key={statusCode}
                type="button"
                onClick={() => {
                  setStockHealth((prev) => (prev === statusCode ? '' : statusCode));
                  setPage(1);
                }}
                className={`text-left p-3 rounded-[var(--radius-md)] border transition-colors cursor-pointer ${
                  active
                    ? 'border-[var(--text-primary)] bg-[var(--bg-active)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                }`}
              >
                <StatusText tone={stockHealthTone(statusCode)}>
                  {STOCK_HEALTH_LABELS_RU[statusCode]}
                </StatusText>
                <div className="mt-1 text-[18px] font-medium tabular-nums text-[var(--text-primary)]">
                  {formatInt(st?.skuCount ?? 0)}
                </div>
                <div className="mt-0.5 text-[11px] tabular-nums text-[var(--text-muted)]">
                  Розн.: {formatMoney(st?.stockValueRetail)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Root-cause & OOS Summary */}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <SurfaceCard>
            <SectionTitle title="Причины insufficient_data" />
            <div className="mt-2 space-y-1 text-[12px] tabular-nums">
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">stock_unknown</span>
                <span>{formatInt(data.summary.insufficientBreakdown.stockUnknown)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Отрицательный остаток</span>
                <span>{formatInt(data.summary.insufficientBreakdown.negativeBalance)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Расхождение физ./журнал</span>
                <span>{formatInt(data.summary.insufficientBreakdown.physicalVsLedgerMismatch)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Неполные склады / нет записи</span>
                <span>
                  {formatInt(
                    data.summary.insufficientBreakdown.multiWarehouseIncomplete +
                      data.summary.insufficientBreakdown.missingBalance,
                  )}
                </span>
              </div>
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle
              title="Наличие и OOS-история"
              meta={`База: ${formatDateOnly(data.summary.baselineDate)}`}
            />
            <div className="mt-2 space-y-1 text-[12px] tabular-nums">
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Средний InStockRatio</span>
                <span className="font-medium">
                  {data.summary.oosSummary.avgInStockRatio !== null
                    ? formatPct(Number(data.summary.oosSummary.avgInStockRatio) * 100, 1)
                    : 'н/д'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">SKU с подтвержд. днями наличия</span>
                <span>{formatInt(data.summary.oosSummary.skuWithConfirmedInStockDays)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">SKU с разрывами движений</span>
                <span>{formatInt(data.summary.gapAffectedSkuCount)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Новинки под защитой</span>
                <span>{formatInt(data.summary.newArrivalProtectedCount)}</span>
              </div>
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle title="Оценка остатков (покрытие ценами)" />
            <div className="mt-2 space-y-1 text-[12px] tabular-nums">
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Розничная стоимость (активные &gt; 0)</span>
                <span className="font-medium">{formatMoney(data.summary.valuationCoverage.totalKnownRetailValue)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Частичная закупочная оценка</span>
                <span className="font-medium">
                  {data.costVisible
                    ? formatMoney(data.summary.valuationCoverage.totalKnownPurchaseValue)
                    : 'Скрыто (нет прав)'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Покрытие закуп. ценой / без цены</span>
                <span>
                  {formatPct(data.summary.valuationCoverage.purchasePriceCoveragePct, 1)} · без:{' '}
                  {formatInt(data.summary.valuationCoverage.missingPurchasePriceCount)}
                </span>
              </div>
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* Filters */}
      <SurfaceCard padding="sm">
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
          <FieldInput
            label="Поиск SKU / названия"
            size="sm"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Поиск..."
          />
          <FieldSelect
            label="Статус BR-066"
            size="sm"
            value={stockHealth}
            onChange={(e) => {
              setStockHealth(e.target.value as StockHealthStatus | '');
              setPage(1);
            }}
          >
            <option value="">Все статусы</option>
            {STOCK_HEALTH_STATUSES.map((st) => (
              <option key={st} value={st}>{STOCK_HEALTH_LABELS_RU[st]}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Причина"
            size="sm"
            value={healthReasonCode}
            onChange={(e) => {
              setHealthReasonCode(e.target.value as StockHealthReasonCode | '');
              setPage(1);
            }}
          >
            <option value="">Любая причина</option>
            {STOCK_HEALTH_REASON_CODES.map((rc) => (
              <option key={rc} value={rc}>{STOCK_HEALTH_REASON_LABELS_RU[rc]}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Роль"
            size="sm"
            value={strategicRole}
            onChange={(e) => {
              setStrategicRole(e.target.value as StrategicRole | '');
              setPage(1);
            }}
          >
            <option value="">Все роли</option>
            {STRATEGIC_ROLES.map((r) => (
              <option key={r} value={r}>{STRATEGIC_ROLE_LABELS_RU[r]}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Категория"
            size="sm"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Все категории</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Склад"
            size="sm"
            value={warehouseId}
            onChange={(e) => {
              setWarehouseId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Все склады</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </FieldSelect>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-[12px] text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyProtected}
                onChange={(e) => {
                  setOnlyProtected(e.target.checked);
                  setPage(1);
                }}
              />
              Только защищённые роли
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyNewArrivals}
                onChange={(e) => {
                  setOnlyNewArrivals(e.target.checked);
                  setPage(1);
                }}
              />
              Только новинки
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyHighGapRisk}
                onChange={(e) => {
                  setOnlyHighGapRisk(e.target.checked);
                  setPage(1);
                }}
              />
              Разрывы движений
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeExcluded}
                onChange={(e) => {
                  setIncludeExcluded(e.target.checked);
                  setPage(1);
                }}
              />
              Вкл. исключённые
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => {
                  setIncludeArchived(e.target.checked);
                  setPage(1);
                }}
              />
              Архив
            </label>
            <FieldSelect size="sm" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="stockValueRetail">Сорт: Розн. стоимость</option>
              <option value="stockValuePurchase">Сорт: Закуп. стоимость</option>
              <option value="daysOfStockLeft">Сорт: DOC (меньше первыми)</option>
              <option value="turnoverDays">Сорт: Оборачиваемость дн.</option>
              <option value="daysWithoutSales">Сорт: Дней без продаж</option>
              <option value="inStockRatio">Сорт: InStockRatio</option>
            </FieldSelect>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>
      </SurfaceCard>

      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      <SurfaceCard>
        <SectionTitle
          title="Позиции склада: Stock Health, OOS, DOC, MOS, Оборот"
          meta={
            data
              ? `Позиций: ${formatInt(data.pagination.total)} · Стр. ${data.pagination.page} из ${data.pagination.totalPages}`
              : undefined
          }
        />
        <div className="mt-2">
          <DataTable
            headers={
              <>
                <TableHeadCell>Товар / Причина</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell align="right">Доступно</TableHeadCell>
                <TableHeadCell align="right">InStockRatio</TableHeadCell>
                <TableHeadCell align="right">ADS_oos</TableHeadCell>
                <TableHeadCell align="right">DOC / MOS</TableHeadCell>
                <TableHeadCell align="right">Оборот дн.</TableHeadCell>
                <TableHeadCell align="right">Без продаж</TableHeadCell>
                <TableHeadCell align="right">Розн. / Закуп.</TableHeadCell>
              </>
            }
          >
            {!data || data.items.length === 0 ? (
              <TableEmptyRow colSpan={9}>Нет позиций по выбранным фильтрам</TableEmptyRow>
            ) : (
              data.items.map((item) => (
                <TableRow key={`${item.productId}:${item.warehouseId}`}>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => onOpenProduct(item.productId)}
                      className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[240px] truncate block"
                      title={item.productName}
                    >
                      {item.productName}
                    </button>
                    <div className="text-[11px] text-[var(--text-muted)] max-w-[240px] truncate">
                      {STOCK_HEALTH_REASON_LABELS_RU[item.healthReasonCode]}
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusText tone={stockHealthTone(item.stockHealth)}>
                      {item.stockHealthLabelRu}
                    </StatusText>
                    {item.isProtectedRole && (
                      <div className="text-[11px] text-[var(--text-muted)]">
                        Защищён ({STRATEGIC_ROLE_LABELS_RU[item.strategicRole]})
                      </div>
                    )}
                  </TableCell>
                  <TableCell align="right" tabular emphasis>
                    {item.currentAvailableQty !== null ? formatQty(item.currentAvailableQty) : 'н/д'}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {item.inStockRatio !== null
                      ? formatPct(Number(item.inStockRatio) * 100, 1)
                      : 'н/д'}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {formatDec(item.avgDailySalesOos, 3)}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {formatDec(item.daysOfStockLeft, 1)} / {formatDec(item.monthsOfStockCoverage, 2)}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {formatDec(item.turnoverDays, 1)}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {item.daysWithoutSales !== null ? `${formatInt(item.daysWithoutSales)} дн.` : 'н/д'}
                  </TableCell>
                  <TableCell align="right" tabular>
                    <div>{formatMoney(item.stockValueRetail)}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {data.costVisible ? formatMoney(item.stockValuePurchase) : 'Скрыто'}
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </div>

        {data && data.pagination.totalPages > 1 && (
          <div className="mt-3 flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span className="tabular-nums">
              Страница {data.pagination.page} из {data.pagination.totalPages}
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Назад
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Далее
              </Button>
            </div>
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
