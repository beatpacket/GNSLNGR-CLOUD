import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import {
  RFM_SEGMENTS,
  RFM_SEGMENT_LABELS_RU,
  type AnalyticsInventoryEconomicsResponse,
  type AnalyticsRfmCustomersResponse,
  type AnalyticsRfmSummaryResponse,
  type RfmSegment,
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
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  formatDateOnly,
  formatDec,
  formatInt,
  formatMoney,
  formatPct,
} from './analyticsFormatters.ts';

interface EconomicsRfmTabProps {
  canViewCustomers: boolean;
  onNavigate: (path: string) => void;
}

export function EconomicsRfmTab({ canViewCustomers, onNavigate }: EconomicsRfmTabProps) {
  const [economics, setEconomics] = useState<AnalyticsInventoryEconomicsResponse | null>(null);
  const [rfmSummary, setRfmSummary] = useState<AnalyticsRfmSummaryResponse | null>(null);
  const [rfmCustomers, setRfmCustomers] = useState<AnalyticsRfmCustomersResponse | null>(null);

  const [segment, setSegment] = useState<RfmSegment | ''>('');
  const [onlyZeroPurchases, setOnlyZeroPurchases] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [customersError, setCustomersError] = useState<string | null>(null);

  const loadStatic = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [econRes, rfmRes] = await Promise.all([
        apiClient.getAnalyticsInventoryEconomics(),
        apiClient.getAnalyticsRfmSummary(),
      ]);
      setEconomics(econRes);
      setRfmSummary(rfmRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить экономику и RFM');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCustomers = useCallback(async () => {
    if (!canViewCustomers) {
      setRfmCustomers(null);
      setCustomersError(null);
      return;
    }
    setCustomersError(null);
    try {
      const res = await apiClient.getAnalyticsRfmCustomers({
        segment: segment || undefined,
        onlyZeroPurchases,
        search: search.trim() || undefined,
        sortBy: 'netSpent',
        sortDir: 'desc',
        page,
        pageSize: 25,
      });
      setRfmCustomers(res);
    } catch (err) {
      setRfmCustomers(null);
      setCustomersError(
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить персональный список покупателей RFM',
      );
    }
  }, [canViewCustomers, segment, onlyZeroPurchases, search, page]);

  useEffect(() => {
    void loadStatic();
  }, [loadStatic]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  return (
    <div className="space-y-6">
      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      {/* Part A: Inventory Economics */}
      {economics && (
        <div className="space-y-4">
          <SurfaceCard padding="sm" tone="blue">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
              <span>{economics.disclaimer}</span>
              <Button size="sm" variant="secondary" onClick={() => void loadStatic()} disabled={loading}>
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Обновить
              </Button>
            </div>
          </SurfaceCard>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Частичная закупочная оценка</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
                {economics.costVisible
                  ? formatMoney(economics.valuationCoverage.totalKnownPurchaseValue)
                  : 'Скрыто (нет прав)'}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Покрытие: {formatPct(economics.valuationCoverage.purchasePriceCoveragePct, 1)} · Без цены:{' '}
                {formatInt(economics.valuationCoverage.missingPurchasePriceCount)} SKU
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Замороженный капитал (неликвид + медл.)</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
                {economics.costVisible
                  ? formatMoney(economics.frozenCapital.totalDeadAndSlowPurchaseValue)
                  : 'Скрыто'}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Доля от оценённого склада: {formatPct(economics.frozenCapital.deadAndSlowShareOfKnownValuePct, 1)} · Избыток:{' '}
                {economics.costVisible ? formatMoney(economics.frozenCapital.excessValuePurchase) : 'Скрыто'}
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">Dead Stock / Slow Moving / Excess</div>
              <div className="mt-1 text-[14px] font-semibold tabular-nums">
                Неликвид: {formatInt(economics.frozenCapital.deadStockSkuCount)} SKU · Медл.:{' '}
                {formatInt(economics.frozenCapital.slowMovingSkuCount)} · Изб.:{' '}
                {formatInt(economics.frozenCapital.excessSkuCount)}
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                Без закупочной цены в этих группах: {formatInt(economics.frozenCapital.missingCostInDeadSlowExcessSkuCount)}
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <div className="text-[12px] text-[var(--text-muted)]">GMROI и отдача запасов</div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
                {economics.costVisible ? formatDec(economics.velocityComparison.weightedGmroiEstimated, 2) : 'Скрыто'}
              </div>
              <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
                Склад / Год. продажи (розн.): {formatDec(economics.velocityComparison.stockToAnnualSalesRatioRetail, 2)} · Запас/Прод (зак.):{' '}
                {economics.costVisible ? formatDec(economics.velocityComparison.stockToAnnualSalesRatioPurchase, 2) : 'Скрыто'}
              </div>
            </SurfaceCard>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SurfaceCard>
              <SectionTitle title="Капитал и оборачиваемость по статусам Stock Health" />
              <div className="mt-2">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Статус</TableHeadCell>
                      <TableHeadCell align="right">SKU</TableHeadCell>
                      <TableHeadCell align="right">Закуп. стоимость</TableHeadCell>
                      <TableHeadCell align="right">Выручка 12м</TableHeadCell>
                      <TableHeadCell align="right">Оборот дн.</TableHeadCell>
                    </>
                  }
                >
                  {economics.byStockHealth.map((row) => (
                    <TableRow key={row.key}>
                      <TableCell emphasis>{row.labelRu}</TableCell>
                      <TableCell align="right" tabular>{formatInt(row.skuCount)}</TableCell>
                      <TableCell align="right" tabular>
                        {economics.costVisible ? formatMoney(row.stockValuePurchase) : 'Скрыто'}
                      </TableCell>
                      <TableCell align="right" tabular>{formatMoney(row.netRevenue12m)}</TableCell>
                      <TableCell align="right" tabular tone="secondary">{formatDec(row.avgTurnoverDays, 1)}</TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <SectionTitle title="Запасы по классам ABC" />
              <div className="mt-2">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Класс ABC</TableHeadCell>
                      <TableHeadCell align="right">SKU</TableHeadCell>
                      <TableHeadCell align="right">Закуп. стоимость</TableHeadCell>
                      <TableHeadCell align="right">Доля запаса</TableHeadCell>
                      <TableHeadCell align="right">Выручка 12м</TableHeadCell>
                    </>
                  }
                >
                  {economics.byAbc.map((row) => (
                    <TableRow key={row.key}>
                      <TableCell emphasis>{row.labelRu}</TableCell>
                      <TableCell align="right" tabular>{formatInt(row.skuCount)}</TableCell>
                      <TableCell align="right" tabular>
                        {economics.costVisible ? formatMoney(row.stockValuePurchase) : 'Скрыто'}
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {economics.costVisible ? formatPct(row.shareOfKnownPurchaseValuePct, 1) : 'Скрыто'}
                      </TableCell>
                      <TableCell align="right" tabular>{formatMoney(row.netRevenue12m)}</TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </div>
            </SurfaceCard>
          </div>
        </div>
      )}

      {/* Part B: RFM Analytics */}
      {rfmSummary && (
        <div className="space-y-4">
          <SurfaceCard tone="amber">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusText tone="warn">
                Частичная история (partial_history) · Персонифицировано{' '}
                {formatPct(rfmSummary.partialHistoryBanner.identifiedRevenueShareOfGrossPct, 2)} валовой выручки и{' '}
                {formatPct(rfmSummary.partialHistoryBanner.identifiedChecksSharePct, 2)} чеков
              </StatusText>
              <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                Несвязанных возвратов: {formatInt(rfmSummary.partialHistoryBanner.unlinkedReturnsCount)} (
                {formatMoney(rfmSummary.partialHistoryBanner.unlinkedReturnsAmount)})
              </span>
            </div>
            <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
              {rfmSummary.partialHistoryBanner.message}
            </p>
          </SurfaceCard>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <SurfaceCard>
              <SectionTitle title="Сверка RFM с чистыми продажами" />
              <ListContainer className="mt-2">
                <KeyValueRow
                  label="Чистая выручка (вся)"
                  value={<span className="font-mono tabular-nums">{formatMoney(rfmSummary.reconciliation.totalCleanGrossRevenue)}</span>}
                />
                <KeyValueRow
                  label="Идентифиц. покупатели"
                  value={<span className="font-mono tabular-nums font-medium">{formatMoney(rfmSummary.reconciliation.identifiedGrossRevenue)}</span>}
                  meta={`${formatInt(rfmSummary.reconciliation.identifiedChecksCount)} чек.`}
                />
                <KeyValueRow
                  label="Анонимные чеки"
                  value={<span className="font-mono tabular-nums">{formatMoney(rfmSummary.reconciliation.anonymousGrossRevenue)}</span>}
                  meta={`${formatInt(rfmSummary.reconciliation.anonymousChecksCount)} чек.`}
                />
                <KeyValueRow
                  label="Расхождение (Δ)"
                  value={<span className="font-mono tabular-nums">{formatMoney(rfmSummary.reconciliation.diffGrossRub)}</span>}
                />
              </ListContainer>
            </SurfaceCard>

            <SurfaceCard className="lg:col-span-2">
              <SectionTitle
                title="RFM-сегменты (клик по строке фильтрует клиентов)"
                meta={`Активных с покупками: ${formatInt(rfmSummary.customersOverview.activeCustomersWithPurchases)} · Без покупок: ${formatInt(rfmSummary.customersOverview.zeroPurchaseCustomersNullSegment)}`}
              />
              <div className="mt-2">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Сегмент</TableHeadCell>
                      <TableHeadCell align="right">Покупателей</TableHeadCell>
                      <TableHeadCell align="right">Доля %</TableHeadCell>
                      <TableHeadCell align="right">Net выручка</TableHeadCell>
                      <TableHeadCell align="right">Доля выр. %</TableHeadCell>
                      <TableHeadCell align="right">Ср. чек</TableHeadCell>
                      <TableHeadCell align="right">Ср. давность</TableHeadCell>
                    </>
                  }
                >
                  {rfmSummary.segments.map((seg) => (
                    <TableRow
                      key={seg.segment}
                      className={segment === seg.segment ? 'bg-[var(--bg-active)]' : ''}
                    >
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => {
                            setSegment((prev) => (prev === seg.segment ? '' : seg.segment));
                            setPage(1);
                          }}
                          className="font-medium text-[var(--text-primary)] hover:underline cursor-pointer"
                        >
                          {seg.labelRu}
                        </button>
                      </TableCell>
                      <TableCell align="right" tabular>{formatInt(seg.customersCount)}</TableCell>
                      <TableCell align="right" tabular tone="secondary">{formatPct(seg.shareOfActiveCustomersPct, 1)}</TableCell>
                      <TableCell align="right" tabular emphasis>{formatMoney(seg.netSpent)}</TableCell>
                      <TableCell align="right" tabular tone="secondary">{formatPct(seg.shareOfIdentifiedRevenuePct, 1)}</TableCell>
                      <TableCell align="right" tabular>{formatMoney(seg.avgCheck)}</TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {seg.avgRecencyDays !== null ? `${formatInt(seg.avgRecencyDays)} дн.` : 'н/д'}
                      </TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </div>
            </SurfaceCard>
          </div>

          {/* RFM Customers Table (gated by customers.read) */}
          <SurfaceCard>
            <SectionTitle
              title="Персонифицированные покупатели в RFM"
              meta={
                rfmCustomers
                  ? `Найдено: ${formatInt(rfmCustomers.pagination.total)} · Стр. ${rfmCustomers.pagination.page} из ${rfmCustomers.pagination.totalPages}`
                  : undefined
              }
            />
            {!canViewCustomers ? (
              <p className="mt-2 text-[13px] text-[var(--text-muted)]">
                Персональный список покупателей скрыт: требуется право customers.read. Агрегированные RFM-сегменты выше доступны.
              </p>
            ) : (
              <>
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <FieldInput
                    label="Поиск по ФИО"
                    size="sm"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                    placeholder="Имя или фамилия..."
                  />
                  <FieldSelect
                    label="Сегмент"
                    size="sm"
                    value={segment}
                    onChange={(e) => {
                      setSegment(e.target.value as RfmSegment | '');
                      setPage(1);
                    }}
                  >
                    <option value="">Все сегменты</option>
                    {RFM_SEGMENTS.map((s) => (
                      <option key={s} value={s}>{RFM_SEGMENT_LABELS_RU[s]}</option>
                    ))}
                  </FieldSelect>
                  <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] pb-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyZeroPurchases}
                      onChange={(e) => {
                        setOnlyZeroPurchases(e.target.checked);
                        setPage(1);
                      }}
                    />
                    Только без покупок (segment = NULL)
                  </label>
                </div>

                {customersError && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]">
                    <StatusText tone="error">{customersError}</StatusText>
                    <Button size="sm" variant="secondary" onClick={() => void loadCustomers()}>
                      Повторить
                    </Button>
                  </div>
                )}

                <div className="mt-3">
                  <DataTable
                    headers={
                      <>
                        <TableHeadCell>Покупатель</TableHeadCell>
                        <TableHeadCell>Сегмент / R·F·M</TableHeadCell>
                        <TableHeadCell align="right">Покупок</TableHeadCell>
                        <TableHeadCell align="right">Net сумма</TableHeadCell>
                        <TableHeadCell align="right">Ср. чек</TableHeadCell>
                        <TableHeadCell align="right">Давность</TableHeadCell>
                        <TableHeadCell align="right">Посл. покупка</TableHeadCell>
                      </>
                    }
                  >
                    {customersError ? (
                      <TableEmptyRow colSpan={7}>
                        Не удалось отобразить список покупателей — проверьте сообщение об ошибке выше
                      </TableEmptyRow>
                    ) : !rfmCustomers || rfmCustomers.items.length === 0 ? (
                      <TableEmptyRow colSpan={7}>Нет покупателей по выбранным фильтрам</TableEmptyRow>
                    ) : (
                      rfmCustomers.items.map((c) => (
                        <TableRow key={c.customerId}>
                          <TableCell>
                            <button
                              type="button"
                              onClick={() => onNavigate(`/customers?customer=${encodeURIComponent(c.customerId)}`)}
                              className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)] hover:underline cursor-pointer"
                            >
                              {c.fullName}
                              <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                            </button>
                          </TableCell>
                          <TableCell>
                            {c.rfmSegmentLabelRu ?? 'Без покупок'} ·{' '}
                            <span className="font-mono text-[12px] text-[var(--text-muted)]">
                              {c.rScore ?? '—'}/{c.fScore ?? '—'}/{c.mScore ?? '—'}
                            </span>
                          </TableCell>
                          <TableCell align="right" tabular>{formatInt(c.purchasesCount)}</TableCell>
                          <TableCell align="right" tabular emphasis>{formatMoney(c.netSpent)}</TableCell>
                          <TableCell align="right" tabular>{formatMoney(c.avgCheck)}</TableCell>
                          <TableCell align="right" tabular tone="secondary">
                            {c.recencyDays !== null ? `${formatInt(c.recencyDays)} дн.` : 'н/д'}
                          </TableCell>
                          <TableCell align="right" tabular tone="secondary">
                            {formatDateOnly(c.lastPurchaseAt)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </DataTable>
                </div>

                {rfmCustomers && rfmCustomers.pagination.totalPages > 1 && (
                  <div className="mt-3 flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                    <span className="tabular-nums">
                      Страница {rfmCustomers.pagination.page} из {rfmCustomers.pagination.totalPages}
                    </span>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                        Назад
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={page >= rfmCustomers.pagination.totalPages}
                        onClick={() => setPage((p) => p + 1)}
                      >
                        Далее
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </SurfaceCard>
        </div>
      )}
    </div>
  );
}
