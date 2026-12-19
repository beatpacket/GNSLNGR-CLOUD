import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import {
  type AnalyticsSalesSummaryResponse,
  type AnalyticsSalesTimeseriesResponse,
  type InventoryWarehouseOption,
  type SalesTimeBucket,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  SectionTitle,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  RELIABILITY_LABELS_RU,
  formatDateOnly,
  formatInt,
  formatMoney,
  formatPct,
  formatQty,
  getBucketEndDate,
  reliabilityTone,
} from './analyticsFormatters.ts';

interface SalesTabProps {
  warehouses: InventoryWarehouseOption[];
  canViewSales: boolean;
  onNavigate: (path: string) => void;
}

export function SalesTab({ warehouses, canViewSales, onNavigate }: SalesTabProps) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [channel, setChannel] = useState('');
  const [bucket, setBucket] = useState<SalesTimeBucket>('month');
  const [comparePrevious, setComparePrevious] = useState(true);

  const [summary, setSummary] = useState<AnalyticsSalesSummaryResponse | null>(null);
  const [series, setSeries] = useState<AnalyticsSalesTimeseriesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, tsRes] = await Promise.all([
        apiClient.getAnalyticsSalesSummary({
          from: from || undefined,
          to: to || undefined,
          warehouseId: warehouseId || undefined,
          channel: channel.trim() || undefined,
          comparePrevious,
        }),
        apiClient.getAnalyticsSalesTimeseries({
          from: from || undefined,
          to: to || undefined,
          warehouseId: warehouseId || undefined,
          channel: channel.trim() || undefined,
          bucket,
        }),
      ]);
      setSummary(sumRes);
      setSeries(tsRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить аналитику продаж');
    } finally {
      setLoading(false);
    }
  }, [from, to, warehouseId, channel, bucket, comparePrevious]);

  useEffect(() => {
    void load();
  }, [load]);

  const points = series?.points ?? [];
  const maxRevenue = Math.max(...points.map((p) => Math.max(0, Number(p.netRevenue) || 0)), 1);

  return (
    <div className="space-y-5">
      {/* Filters Bar */}
      <SurfaceCard padding="sm" variant="subtle">
        <div className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
          <FieldInput
            label="Дата с"
            type="date"
            size="sm"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <FieldInput
            label="Дата по"
            type="date"
            size="sm"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <FieldSelect
            label="Склад"
            size="sm"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">Все склады</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Канал"
            size="sm"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
          >
            <option value="">Все каналы</option>
            <option value="retail">Розница</option>
            <option value="online">Онлайн</option>
          </FieldSelect>
          <div className="space-y-1">
            <div className="text-[12px] text-[var(--text-secondary)]">Группировка</div>
            <SegmentedTabs
              size="sm"
              value={bucket}
              onChange={setBucket}
              options={[
                { id: 'day', label: 'День' },
                { id: 'week', label: 'Нед.' },
                { id: 'month', label: 'Мес.' },
                { id: 'year', label: 'Год' },
              ]}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={comparePrevious}
                onChange={(e) => setComparePrevious(e.target.checked)}
              />
              Сравнить период
            </label>
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </div>
      </SurfaceCard>

      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      {summary && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Чистая выручка (NetRevenue)</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums text-[var(--text-primary)]">
                {formatMoney(summary.totals.netRevenue)}
              </div>
              {summary.previousPeriod && (
                <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                  К пред. периоду: {formatMoney(summary.previousPeriod.deltas.netRevenueAbs)} (
                  {formatPct(summary.previousPeriod.deltas.netRevenuePct, 1)})
                </div>
              )}
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Чеки и средний чек</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums text-[var(--text-primary)]">
                {formatInt(summary.totals.checksCount)} чек.
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Средний чек: {formatMoney(summary.totals.avgCheck)} · Возвратов:{' '}
                {formatInt(summary.totals.returnsCount)}
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Вариант А: Товары vs Услуги</div>
              <div className="mt-1 text-[18px] font-semibold tracking-[-0.015em] tabular-nums text-[var(--text-primary)]">
                {formatMoney(summary.totals.assortmentEligibleNetRevenue)}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Услуги / искл. ассортимент: {formatMoney(summary.totals.excludedAssortmentNetRevenue)}
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Покрытие себестоимостью</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums text-[var(--text-primary)]">
                {formatPct(summary.totals.costCoveragePct, 1)}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Строк без с/с: {formatInt(summary.totals.missingCostRowsCount)} ·{' '}
                <StatusText tone={reliabilityTone(summary.meta.reliabilityStatus)}>
                  {RELIABILITY_LABELS_RU[summary.meta.reliabilityStatus]}
                </StatusText>
              </div>
            </SurfaceCard>
          </div>

          <SurfaceCard>
            <SectionTitle
              title="Разложение выручки (Вариант А: первичная витрина сохраняет все продажи)"
              meta={`${formatDateOnly(summary.applied.from)} — ${formatDateOnly(summary.applied.to)}`}
              action={
                canViewSales ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const qs = new URLSearchParams();
                      if (summary.applied.from) qs.set('from', summary.applied.from);
                      if (summary.applied.to) qs.set('to', summary.applied.to);
                      if (warehouseId) qs.set('warehouse', warehouseId);
                      onNavigate(`/sales${qs.toString() ? `?${qs.toString()}` : ''}`);
                    }}
                  >
                    Первичные продажи за период
                    <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                ) : undefined
              }
            />
            <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-4">
              <ListContainer>
                <KeyValueRow
                  label="Валовая выручка (Gross)"
                  value={<span className="font-mono tabular-nums">{formatMoney(summary.totals.grossRevenue)}</span>}
                />
                <KeyValueRow
                  label="Возвраты"
                  value={<span className="font-mono tabular-nums">−{formatMoney(summary.totals.returnsAmount)}</span>}
                />
                <KeyValueRow
                  label="Чистая выручка (Net)"
                  value={<span className="font-mono tabular-nums font-medium">{formatMoney(summary.totals.netRevenue)}</span>}
                />
                <KeyValueRow
                  label="Скидки"
                  value={<span className="font-mono tabular-nums">{formatMoney(summary.totals.discounts)}</span>}
                />
              </ListContainer>
              <ListContainer>
                <KeyValueRow
                  label="Продано / Возвращено / Net шт."
                  value={
                    <span className="font-mono tabular-nums">
                      {formatQty(summary.totals.qtySold)} / {formatQty(summary.totals.qtyReturned)} / {formatQty(summary.totals.netQty)}
                    </span>
                  }
                />
                <KeyValueRow
                  label="Исключено документов (аномалии)"
                  value={<span className="font-mono tabular-nums">{formatInt(summary.totals.excludedDocumentsCount)}</span>}
                />
                <KeyValueRow
                  label="Выручка с известной с/с"
                  value={<span className="font-mono tabular-nums">{formatMoney(summary.totals.knownCostRevenue)}</span>}
                />
                <KeyValueRow
                  label="Известная валовая прибыль"
                  value={<span className="font-mono tabular-nums">{formatMoney(summary.totals.knownGrossProfit)}</span>}
                />
              </ListContainer>
            </div>
          </SurfaceCard>
        </>
      )}

      {/* Timeseries Chart & Table */}
      <SurfaceCard variant="elevated">
        <SectionTitle
          title="Временной ряд продаж"
          meta={`Точек: ${formatInt(points.length)}`}
        />
        {points.length > 0 && (
          <div className="mt-4 h-36 flex items-end gap-1.5 border-b border-[var(--divider)] pb-1 overflow-x-auto">
            {points.slice(-60).map((pt) => {
              const val = Math.max(0, Number(pt.netRevenue) || 0);
              const hPct = Math.max(3, Math.round((val / maxRevenue) * 100));
              return (
                <div
                  key={pt.bucketStart}
                  title={`${formatDateOnly(pt.bucketStart)}: ${formatMoney(pt.netRevenue)} (${formatInt(pt.checksCount)} чек.)`}
                  className="flex-1 min-w-[8px] h-full flex flex-col justify-end"
                >
                  <div
                    className="w-full rounded-t-[4px] bg-[var(--chart-bar)] hover:bg-[var(--chart-bar-hover)] transition-colors duration-100"
                    style={{ height: `${hPct}%` }}
                  />
                </div>
              );
            })}
          </div>
        )}
        <div className="mt-3">
          <DataTable
            headers={
              <>
                <TableHeadCell>Период</TableHeadCell>
                <TableHeadCell align="right">Чеков</TableHeadCell>
                <TableHeadCell align="right">Возвр.</TableHeadCell>
                <TableHeadCell align="right">Gross</TableHeadCell>
                <TableHeadCell align="right">Возвраты</TableHeadCell>
                <TableHeadCell align="right">Net выручка</TableHeadCell>
                <TableHeadCell align="right">Net шт.</TableHeadCell>
                <TableHeadCell align="right">Ср. чек</TableHeadCell>
                <TableHeadCell align="right">Покрытие с/с</TableHeadCell>
                {canViewSales && <TableHeadCell align="right">Первичка</TableHeadCell>}
              </>
            }
          >
            {points.length === 0 ? (
              <TableEmptyRow colSpan={canViewSales ? 10 : 9}>Нет данных по выбранным фильтрам</TableEmptyRow>
            ) : (
              [...points].reverse().slice(0, 120).map((pt) => (
                <TableRow key={pt.bucketStart}>
                  <TableCell tabular>{formatDateOnly(pt.bucketStart)}</TableCell>
                  <TableCell align="right" tabular>{formatInt(pt.checksCount)}</TableCell>
                  <TableCell align="right" tabular tone="secondary">{formatInt(pt.returnsCount)}</TableCell>
                  <TableCell align="right" tabular tone="secondary">{formatMoney(pt.grossRevenue)}</TableCell>
                  <TableCell align="right" tabular tone="secondary">{formatMoney(pt.returnsAmount)}</TableCell>
                  <TableCell align="right" tabular emphasis>{formatMoney(pt.netRevenue)}</TableCell>
                  <TableCell align="right" tabular>{formatQty(pt.netQty)}</TableCell>
                  <TableCell align="right" tabular tone="secondary">{formatMoney(pt.avgCheck)}</TableCell>
                  <TableCell align="right" tabular tone="secondary">{formatPct(pt.costCoveragePct, 1)}</TableCell>
                  {canViewSales && (
                    <TableCell align="right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const qs = new URLSearchParams();
                          qs.set('from', pt.bucketStart);
                          qs.set('to', getBucketEndDate(pt.bucketStart, bucket));
                          if (warehouseId) qs.set('warehouse', warehouseId);
                          onNavigate(`/sales?${qs.toString()}`);
                        }}
                      >
                        Чеки
                        <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))
            )}
          </DataTable>
        </div>
      </SurfaceCard>
    </div>
  );
}
