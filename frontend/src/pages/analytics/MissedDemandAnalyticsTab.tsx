import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import {
  UNMET_DEMAND_ANALOG_OUTCOME_LABELS_RU,
  UNMET_DEMAND_REASON_LABELS_RU,
  type UnmetDemandListResponse,
  type UnmetDemandSummaryResponse,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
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
  formatDateTime,
  formatInt,
  formatMoney,
  formatPct,
  formatQty,
} from './analyticsFormatters.ts';

interface MissedDemandAnalyticsTabProps {
  canViewSales: boolean;
  onOpenProduct: (productId: string) => void;
  onNavigate: (path: string) => void;
}

export function MissedDemandAnalyticsTab({
  canViewSales,
  onOpenProduct,
  onNavigate,
}: MissedDemandAnalyticsTabProps) {
  const [summary, setSummary] = useState<UnmetDemandSummaryResponse | null>(null);
  const [list, setList] = useState<UnmetDemandListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, listRes] = await Promise.all([
        apiClient.getMissedDemandSummary(),
        apiClient.getMissedDemandList({ page: 1, pageSize: 15 }),
      ]);
      setSummary(sumRes);
      setList(listRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить данные упущенного спроса');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-5">
      <SurfaceCard padding="sm" tone="amber">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[12px] text-[var(--text-secondary)]">
            <StatusText tone="warn">EstimatedLostRevenue ≠ NetRevenue</StatusText> ·{' '}
            {summary?.summary.estimatedLostRevenue.disclaimer ??
              'Оценка упущенной выручки никогда не включается в фактическую выручку магазина или управленческий P&L.'}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
            {canViewSales && (
              <Button size="sm" variant="primary" onClick={() => onNavigate('/missed-demand')}>
                Открыть журнал упущенного спроса
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </Button>
            )}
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
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Зафиксировано обращений</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
                {formatInt(summary.summary.unmetRequestsCount.total)}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                По товарам каталога: {formatInt(summary.summary.unmetRequestsCount.withCatalogProductCount)} · Своб. запрос:{' '}
                {formatInt(summary.summary.unmetRequestsCount.withFreeTextCount)}
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Принятие аналогов</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
                {formatPct(summary.summary.analogAcceptanceRate.acceptanceRatePct, 1)}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Принято: {formatInt(summary.summary.analogAcceptanceRate.acceptedCount)} · Отказов:{' '}
                {formatInt(summary.summary.analogAcceptanceRate.rejectedCount)}
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">
                Оценка упущенной выручки (EstimatedLostRevenue)
              </div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
                {formatMoney(summary.summary.estimatedLostRevenue.amountRub)}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Покрытие ценой: {formatPct(summary.summary.estimatedLostRevenue.coveragePct, 1)} · Исключено спасённых:{' '}
                {formatInt(summary.summary.estimatedLostRevenue.excludedAcceptedAnalogCount)}
              </div>
            </SurfaceCard>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SurfaceCard>
              <SectionTitle title="Причины отказов" />
              <div className="mt-2">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Причина</TableHeadCell>
                      <TableHeadCell align="right">Обращений</TableHeadCell>
                      <TableHeadCell align="right">Доля %</TableHeadCell>
                    </>
                  }
                >
                  {summary.summary.reasonDistribution.length === 0 ? (
                    <TableEmptyRow colSpan={3}>Нет зафиксированных обращений</TableEmptyRow>
                  ) : (
                    summary.summary.reasonDistribution.map((r) => (
                      <TableRow key={r.reasonCode ?? 'null'}>
                        <TableCell>{r.label}</TableCell>
                        <TableCell align="right" tabular emphasis>{formatInt(r.count)}</TableCell>
                        <TableCell align="right" tabular tone="secondary">{formatPct(r.sharePct, 1)}</TableCell>
                      </TableRow>
                    ))
                  )}
                </DataTable>
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <SectionTitle title="Топ товаров по упущенному спросу" />
              <div className="mt-2">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Товар</TableHeadCell>
                      <TableHeadCell align="right">Запросов</TableHeadCell>
                      <TableHeadCell align="right">Шт.</TableHeadCell>
                      <TableHeadCell align="right">Оценка упущ.</TableHeadCell>
                    </>
                  }
                >
                  {summary.summary.topProducts.length === 0 ? (
                    <TableEmptyRow colSpan={4}>Нет товаров в обращениях</TableEmptyRow>
                  ) : (
                    summary.summary.topProducts.slice(0, 10).map((p) => (
                      <TableRow key={p.productId}>
                        <TableCell>
                          <button
                            type="button"
                            onClick={() => onOpenProduct(p.productId)}
                            className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[220px] truncate block"
                          >
                            {p.productName}
                          </button>
                        </TableCell>
                        <TableCell align="right" tabular>{formatInt(p.requestsCount)}</TableCell>
                        <TableCell align="right" tabular>{formatQty(p.totalRequestedQty)}</TableCell>
                        <TableCell align="right" tabular emphasis>
                          {formatMoney(p.estimatedLostRevenueRub)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </DataTable>
              </div>
            </SurfaceCard>
          </div>
        </>
      )}

      {/* Recent Entries */}
      <SurfaceCard>
        <SectionTitle
          title="Последние фиксации упущенного спроса"
          meta={list ? `Всего в журнале: ${formatInt(list.pagination.total)}` : undefined}
        />
        <div className="mt-2">
          <DataTable
            headers={
              <>
                <TableHeadCell>Дата</TableHeadCell>
                <TableHeadCell>Товар / Запрос</TableHeadCell>
                <TableHeadCell>Причина</TableHeadCell>
                <TableHeadCell>Аналог</TableHeadCell>
                <TableHeadCell align="right">Кол-во</TableHeadCell>
                <TableHeadCell align="right">Оценка упущ.</TableHeadCell>
              </>
            }
          >
            {!list || list.items.length === 0 ? (
              <TableEmptyRow colSpan={6}>Журнал упущенного спроса пока пуст</TableEmptyRow>
            ) : (
              list.items.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell tabular tone="secondary">{formatDateTime(entry.createdAt)}</TableCell>
                  <TableCell>
                    {entry.productId ? (
                      <button
                        type="button"
                        onClick={() => onOpenProduct(entry.productId!)}
                        className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[230px] truncate block"
                      >
                        {entry.productName ?? entry.freeTextQuery ?? 'Товар'}
                      </button>
                    ) : (
                      <span>{entry.freeTextQuery ?? entry.categoryName ?? 'Свободный запрос'}</span>
                    )}
                  </TableCell>
                  <TableCell tone="secondary">
                    {entry.reasonCode ? UNMET_DEMAND_REASON_LABELS_RU[entry.reasonCode] : '—'}
                  </TableCell>
                  <TableCell tone="secondary">
                    {entry.analogOutcome ? UNMET_DEMAND_ANALOG_OUTCOME_LABELS_RU[entry.analogOutcome] : '—'}
                  </TableCell>
                  <TableCell align="right" tabular>{formatQty(entry.requestedQty)}</TableCell>
                  <TableCell align="right" tabular>{formatMoney(entry.estimatedLineLostRevenue)}</TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </div>
      </SurfaceCard>
    </div>
  );
}
