import React, { useCallback, useEffect, useState } from 'react';
import { Activity, ArrowUpRight, PackageCheck, Percent, RefreshCw, TrendingUp } from 'lucide-react';
import {
  STOCK_HEALTH_LABELS_RU,
  type AnalyticsAssortmentResponse,
  type AnalyticsForecastsResponse,
  type AnalyticsInventoryHealthResponse,
  type AnalyticsMarginResponse,
  type AnalyticsRecommendationsResponse,
  type AnalyticsReconciliationResponse,
  type AnalyticsSalesSummaryResponse,
  type AnalyticsSalesTimeseriesResponse,
  type UnmetDemandSummaryResponse,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  type AnalyticsTabId,
  FORECAST_MODEL_SHORT_RU,
  formatDateOnly,
  formatInt,
  formatMoney,
  formatPct,
  formatQty,
  formatReliabilityLabel,
  getBucketEndDate,
  reliabilityTone,
  stockHealthTone,
} from './analyticsFormatters.ts';

interface OverviewTabProps {
  onSelectTab: (tab: AnalyticsTabId) => void;
  onNavigate: (path: string) => void;
  canViewInventory: boolean;
  canViewSales: boolean;
}

export function OverviewTab({
  onSelectTab,
  onNavigate,
  canViewInventory,
  canViewSales,
}: OverviewTabProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sales, setSales] = useState<AnalyticsSalesSummaryResponse | null>(null);
  const [salesSeries, setSalesSeries] = useState<AnalyticsSalesTimeseriesResponse | null>(null);
  const [assortment, setAssortment] = useState<AnalyticsAssortmentResponse | null>(null);
  const [health, setHealth] = useState<AnalyticsInventoryHealthResponse | null>(null);
  const [margin, setMargin] = useState<AnalyticsMarginResponse | null>(null);
  const [forecasts, setForecasts] = useState<AnalyticsForecastsResponse | null>(null);
  const [recs, setRecs] = useState<AnalyticsRecommendationsResponse | null>(null);
  const [recon, setRecon] = useState<AnalyticsReconciliationResponse | null>(null);
  const [missed, setMissed] = useState<UnmetDemandSummaryResponse | null>(null);
  const [missedError, setMissedError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMissedError(null);
    try {
      let nextMissedError: string | null = null;
      const [sRes, tsRes, aRes, hRes, mRes] = await Promise.all([
        apiClient.getAnalyticsSalesSummary({ comparePrevious: false }),
        apiClient.getAnalyticsSalesTimeseries({ bucket: 'month' }),
        apiClient.getAnalyticsAssortment({ pageSize: 1 }),
        apiClient.getAnalyticsInventoryHealth({ pageSize: 1 }),
        apiClient.getAnalyticsMargin({ pageSize: 1 }),
      ]);
      const [fRes, rRes, recRes, mdRes] = await Promise.all([
        apiClient.getAnalyticsForecasts({ entityLevel: 'store', horizonMonths: 1, pageSize: 5 }),
        apiClient.getAnalyticsRecommendations({ onlyActionable: true, pageSize: 1 }),
        apiClient.getAnalyticsReconciliation(false),
        apiClient.getMissedDemandSummary().catch((err: unknown) => {
          nextMissedError =
            err instanceof Error
              ? err.message
              : 'Не удалось загрузить сводку упущенного спроса';
          return null;
        }),
      ]);
      setSales(sRes);
      setSalesSeries(tsRes);
      setAssortment(aRes);
      setHealth(hRes);
      setMargin(mRes);
      setForecasts(fRes);
      setRecs(rRes);
      setRecon(recRes);
      setMissed(mdRes);
      setMissedError(nextMissedError);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить обзор аналитики');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !sales) {
    return (
      <SurfaceCard>
        <p className="text-[13px] text-[var(--text-secondary)]">
          Загружаем сводку по всем аналитическим контурам...
        </p>
      </SurfaceCard>
    );
  }

  if (error) {
    return (
      <SurfaceCard>
        <StatusText tone="error">{error}</StatusText>
      </SurfaceCard>
    );
  }

  const storeForecast = forecasts?.items[0] ?? null;
  const deficitCount =
    health?.summary.byStatus.find((s) => s.status === 'deficit')?.skuCount ?? 0;
  const lowCount = health?.summary.byStatus.find((s) => s.status === 'low')?.skuCount ?? 0;
  const insufficientCount =
    health?.summary.byStatus.find((s) => s.status === 'insufficient_data')?.skuCount ?? 0;
  const recentMonths = (salesSeries?.points ?? []).slice(-18);
  const maxMonthRev = Math.max(...recentMonths.map((p) => Math.max(0, Number(p.netRevenue) || 0)), 1);
  const invariantsTotal = recon?.invariants.length ?? 0;
  const invariantsOk = (recon?.invariants ?? []).filter((i) => i.status === 'ok').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-[12px] text-[var(--text-secondary)]">
          Окно продаж:{' '}
          <span className="font-mono tabular-nums text-[var(--text-primary)]">
            {formatDateOnly(sales?.applied.from)} — {formatDateOnly(sales?.applied.to)}
          </span>
          <span aria-hidden="true"> · </span>
          Ассортимент / Склад:{' '}
          <span className="font-mono tabular-nums text-[var(--text-primary)]">
            {formatDateOnly(assortment?.meta.windowStart)} — {formatDateOnly(assortment?.meta.windowEnd)}
          </span>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Обновить сводку
        </Button>
      </div>

      {/* Primary KPI Grid — soft grey borderless blocks */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <SurfaceCard className="flex flex-col h-full">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[var(--text-secondary)]">
              <TrendingUp className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />
              <span className="font-medium truncate">Чистая выручка</span>
            </div>
            <StatusText tone={reliabilityTone(sales?.meta.reliabilityStatus)}>
              {formatReliabilityLabel(sales?.meta.reliabilityStatus)}
            </StatusText>
          </div>
          <div className="mt-2.5 text-[21px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)]">
            {formatMoney(sales?.totals.netRevenue)}
          </div>
          <div className="mt-2 space-y-0.5 text-[11.5px] leading-[17px] tabular-nums">
            <div className="text-[var(--text-body)]">
              Валовая: {formatMoney(sales?.totals.grossRevenue)} · Возвраты:{' '}
              {formatInt(sales?.totals.returnsCount)} ({formatMoney(sales?.totals.returnsAmount)})
            </div>
            <div className="text-[var(--text-muted)]">
              Чеков: {formatInt(sales?.totals.checksCount)} · Ср. чек:{' '}
              {formatMoney(sales?.totals.avgCheck)} · Товары:{' '}
              {formatMoney(sales?.totals.assortmentEligibleNetRevenue)}
            </div>
          </div>
          <div className="mt-auto pt-3 -ml-2 flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => onSelectTab('sales')}>
              Динамика продаж
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
            {canViewSales && (
              <Button size="sm" variant="ghost" onClick={() => onNavigate('/sales')}>
                Чеки 2A
              </Button>
            )}
          </div>
        </SurfaceCard>

        <SurfaceCard className="flex flex-col h-full">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[var(--text-secondary)]">
              <PackageCheck className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />
              <span className="font-medium truncate">Здоровье склада</span>
            </div>
            <StatusText tone={reliabilityTone(health?.meta.reliabilityStatus)}>
              {formatReliabilityLabel(health?.meta.reliabilityStatus)}
            </StatusText>
          </div>
          <div className="mt-2.5 text-[21px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)]">
            {formatInt(health?.summary.totalActiveSkuCount)} активных SKU
          </div>
          <div className="mt-2 space-y-0.5 text-[11.5px] leading-[17px] tabular-nums">
            <div className="text-[var(--text-body)]">
              Дефицит: <strong className="font-medium text-[var(--status-error)]">{formatInt(deficitCount)}</strong> · Низкий:{' '}
              <strong className="font-medium text-[var(--text-primary)]">{formatInt(lowCount)}</strong> · Неизв.:{' '}
              <strong className="font-medium text-[var(--text-primary)]">{formatInt(insufficientCount)}</strong>
            </div>
            <div className="text-[var(--text-muted)]">
              Ср. InStockRatio:{' '}
              {health?.summary.oosSummary.avgInStockRatio !== null &&
              health?.summary.oosSummary.avgInStockRatio !== undefined
                ? formatPct(Number(health.summary.oosSummary.avgInStockRatio) * 100, 1)
                : 'н/д'}
            </div>
          </div>
          <div className="mt-auto pt-3 -ml-2 flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => onSelectTab('inventory-health')}>
              Stock Health и OOS
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </SurfaceCard>

        <SurfaceCard className="flex flex-col h-full">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[var(--text-secondary)]">
              <Percent className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />
              <span className="font-medium truncate">Маржа (12 мес.)</span>
            </div>
            <StatusText tone={reliabilityTone(margin?.meta.reliabilityStatus)}>
              {formatReliabilityLabel(margin?.meta.reliabilityStatus)}
            </StatusText>
          </div>
          {margin?.costVisible ? (
            <>
              <div className="mt-2.5 text-[21px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)]">
                {formatPct(margin.totals.factual.marginPct, 1)}{' '}
                <span className="text-[12px] font-normal text-[var(--text-secondary)]">факт</span>
              </div>
              <div className="mt-2 space-y-0.5 text-[11.5px] leading-[17px] tabular-nums">
                <div className="text-[var(--text-body)]">
                  Покрытие: {formatPct(margin.totals.factual.costCoverageRevenuePct, 1)} · Валовая:{' '}
                  {formatMoney(margin.totals.factual.grossProfit)}
                </div>
                <div className="text-[var(--text-muted)]">
                  Ориент. (estimated): {formatPct(margin.totals.estimated.marginPct, 1)} (не для бухучёта)
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="mt-2.5 text-[16px] font-medium text-[var(--text-secondary)]">
                Скрыто по правам роли
              </div>
              <p className="mt-2 text-[11.5px] leading-[17px] text-[var(--text-muted)]">
                Себестоимость и маржа доступны с правами purchases.read или finance.read.
              </p>
            </>
          )}
          <div className="mt-auto pt-3 -ml-2 flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => onSelectTab('margin')}>
              Разбор маржинальности
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </SurfaceCard>

        <SurfaceCard className="flex flex-col h-full">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[var(--text-secondary)]">
              <Activity className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />
              <span className="font-medium truncate">Прогноз 1 мес.</span>
            </div>
            <StatusText tone={reliabilityTone(forecasts?.meta.reliabilityStatus)}>
              {formatReliabilityLabel(forecasts?.meta.reliabilityStatus)}
            </StatusText>
          </div>
          <div className="mt-2.5 text-[21px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)]">
            {formatQty(storeForecast?.pointForecastQty)} шт.
          </div>
          <div className="mt-2 space-y-0.5 text-[11.5px] leading-[17px] tabular-nums">
            <div className="text-[var(--text-body)]">
              Модель: {storeForecast?.modelUsed ? FORECAST_MODEL_SHORT_RU[storeForecast.modelUsed] : 'н/д'} · WAPE:{' '}
              {formatPct(storeForecast?.backtestWape, 1)} · К действию:{' '}
              {formatInt(recs?.summary.totalRecommendations)}
            </div>
            <div className="text-[var(--text-muted)]">
              Упущенный спрос:{' '}
              {missedError ? (
                <span className="text-[var(--status-error)]">{missedError}</span>
              ) : missed ? (
                `${formatInt(missed.summary.unmetRequestsCount.total)} фикс. / ${formatMoney(missed.summary.estimatedLostRevenue.amountRub)}`
              ) : (
                'н/д'
              )}
            </div>
          </div>
          <div className="mt-auto pt-3 -ml-2 flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => onSelectTab('recommendations')}>
              Пополнение
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onSelectTab('missed-demand')}>
              Упущ. спрос
            </Button>
          </div>
        </SurfaceCard>
      </div>

      {/* Compact Monthly Sales Dynamics */}
      {recentMonths.length > 0 && (
        <SurfaceCard variant="elevated">
          <SectionTitle
            title="Динамика чистой выручки по месяцам (последние 18 мес.)"
            meta={`${formatDateOnly(recentMonths[0]?.bucketStart)} — ${formatDateOnly(recentMonths[recentMonths.length - 1] ? getBucketEndDate(recentMonths[recentMonths.length - 1].bucketStart, 'month') : null)} · ₽, часовой пояс Europe/Samara`}
            action={
              <Button size="sm" variant="ghost" onClick={() => onSelectTab('sales')}>
                Подробный ряд
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </Button>
            }
          />
          <div className="mt-4 h-28 flex items-end gap-2 border-b border-[var(--divider)] pb-1">
            {recentMonths.map((pt) => {
              const val = Math.max(0, Number(pt.netRevenue) || 0);
              const hPct = Math.max(4, Math.round((val / maxMonthRev) * 100));
              return (
                <div
                  key={pt.bucketStart}
                  title={`${formatDateOnly(pt.bucketStart)}: Net ${formatMoney(pt.netRevenue)}, Gross ${formatMoney(pt.grossRevenue)}, чеков ${formatInt(pt.checksCount)}, возвратов ${formatInt(pt.returnsCount)}`}
                  className="flex-1 min-w-[10px] h-full flex flex-col justify-end"
                >
                  <div
                    className="w-full rounded-t-[4px] bg-[var(--chart-bar)] hover:bg-[var(--chart-bar-hover)] transition-colors duration-100"
                    style={{ height: `${hPct}%` }}
                  />
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
            <span>{formatDateOnly(recentMonths[0]?.bucketStart)}</span>
            <span>
              Последний месяц: {formatMoney(recentMonths[recentMonths.length - 1]?.netRevenue)} (
              {formatInt(recentMonths[recentMonths.length - 1]?.checksCount)} чек.)
            </span>
            <span>{formatDateOnly(recentMonths[recentMonths.length - 1]?.bucketStart)}</span>
          </div>
        </SurfaceCard>
      )}

      {/* Reconciliation Summary & Quick Transitions */}
      <SurfaceCard>
        <SectionTitle
          title="Контроль качества данных и сверка CloudShop ↔ ERP"
          meta={`Активных исключений: ${formatInt(recon?.activeExclusionsCount)} · Инварианты: ${formatInt(invariantsOk)} из ${formatInt(invariantsTotal)} подтверждены`}
          action={
            <Button size="sm" variant="secondary" onClick={() => onSelectTab('methodology')}>
              Методика, 6 сверок и 8 инвариантов
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          }
        />
        <div className="mt-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {(recon?.checks ?? []).map((chk) => (
            <div
              key={chk.id}
              className="p-3 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--text-primary)]">
                  {chk.number}. {chk.title}
                </span>
                <StatusText
                  tone={
                    chk.status === 'ok'
                      ? 'ok'
                      : chk.status === 'warn'
                        ? 'warn'
                        : chk.status === 'not_checked'
                          ? 'neutral'
                          : 'error'
                  }
                >
                  {chk.status === 'ok'
                    ? 'Сходится'
                    : chk.status === 'warn'
                      ? 'Внимание'
                      : chk.status === 'not_checked'
                        ? 'Не проверено'
                        : 'Ошибка'}
                </StatusText>
              </div>
              <p className="text-[12px] text-[var(--text-secondary)]">{chk.summaryRu}</p>
            </div>
          ))}
        </div>
      </SurfaceCard>

      {/* Assortment ABC & Stock Health summary tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SurfaceCard variant="elevated">
          <SectionTitle
            title="Ассортимент по классам ABC (выручка)"
            action={
              <Button size="sm" variant="ghost" onClick={() => onSelectTab('assortment')}>
                Открыть ABC/XYZ
              </Button>
            }
          />
          <ListContainer className="mt-2">
            <KeyValueRow
              label="Класс A (до 80% выручки)"
              value={<span className="font-mono tabular-nums font-medium">{formatInt(assortment?.summary.abcCounts.A)} SKU</span>}
            />
            <KeyValueRow
              label="Класс B (80–95% выручки)"
              value={<span className="font-mono tabular-nums font-medium">{formatInt(assortment?.summary.abcCounts.B)} SKU</span>}
            />
            <KeyValueRow
              label="Класс C (длинный хвост)"
              value={<span className="font-mono tabular-nums font-medium">{formatInt(assortment?.summary.abcCounts.C)} SKU</span>}
              meta={`Вклад: ${formatMoney(assortment?.summary.longTailContribution.abcCNetRevenue)} (${formatPct(assortment?.summary.longTailContribution.abcCSharePct, 1)})`}
            />
            <KeyValueRow
              label="Исключено из ассортимента"
              value={<span className="font-mono tabular-nums">{formatInt(assortment?.summary.excludedProductsCount)} SKU</span>}
              meta={`Выручка: ${formatMoney(assortment?.summary.excludedNetRevenue)}`}
            />
          </ListContainer>
        </SurfaceCard>

        <SurfaceCard variant="elevated">
          <SectionTitle
            title="Распределение статусов Stock Health"
            action={
              canViewInventory ? (
                <Button size="sm" variant="ghost" onClick={() => onNavigate('/inventory')}>
                  Открыть склад 2A
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              ) : undefined
            }
          />
          <div className="mt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell align="right">SKU</TableHeadCell>
                  <TableHeadCell align="right">Розн. оценка</TableHeadCell>
                </>
              }
            >
              {(health?.summary.byStatus ?? []).map((row) => (
                <TableRow key={row.status}>
                  <TableCell>
                    <StatusText tone={stockHealthTone(row.status)}>
                      {STOCK_HEALTH_LABELS_RU[row.status]}
                    </StatusText>
                  </TableCell>
                  <TableCell align="right" tabular emphasis>{formatInt(row.skuCount)}</TableCell>
                  <TableCell align="right" tabular>{formatMoney(row.stockValueRetail)}</TableCell>
                </TableRow>
              ))}
            </DataTable>
          </div>
        </SurfaceCard>
      </div>
    </div>
  );
}
