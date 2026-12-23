import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw, Undo2 } from 'lucide-react';
import type {
  FinancialCategoryDto,
  FinancialEntryDto,
  ManagementProfitLossDto,
} from '../../../../shared/finance-stage4c.ts';
import {
  Button,
  DataTable,
  Divider,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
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
  ENTRY_TYPE_LABELS,
  VALUATION_STATUS_LABELS,
  createIdempotencyKey,
  formatDateShort,
  formatMoneyRu,
  todayIsoDate,
} from './financeFormatters.ts';

interface FinanceProfitLossTabProps {
  dateFrom: string;
  dateTo: string;
  canWrite: boolean;
  onDataChanged: () => void;
}

export function FinanceProfitLossTab({
  dateFrom,
  dateTo,
  canWrite,
  onDataChanged,
}: FinanceProfitLossTabProps) {
  const [pnl, setPnl] = useState<ManagementProfitLossDto | null>(null);
  const [entries, setEntries] = useState<FinancialEntryDto[]>([]);
  const [categories, setCategories] = useState<FinancialCategoryDto[]>([]);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'erp' | 'cloudshop'>('all');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create manual management entry
  const [showCreate, setShowCreate] = useState(false);
  const [entryDate, setEntryDate] = useState(todayIsoDate());
  const [entryType, setEntryType] = useState<
    'operating_expense' | 'other_income' | 'other_expense' | 'acquiring_fee'
  >('operating_expense');
  const [valuationStatus, setValuationStatus] = useState<'factual' | 'estimated_not_accounting'>(
    'factual',
  );
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Reverse entry inline prompt
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pnlRes, entriesRes, catRes] = await Promise.all([
        apiClient.getFinanceProfitLoss({ dateFrom, dateTo, source: sourceFilter }),
        apiClient.listFinanceEntries({
          dateFrom,
          dateTo,
          source: sourceFilter === 'all' ? undefined : sourceFilter,
          pageSize: 80,
        }),
        apiClient.listFinanceCategories(),
      ]);
      setPnl(pnlRes);
      setEntries(entriesRes.items);
      setCategories(catRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить управленческий P&L');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, sourceFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSyncEntries = async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.syncFinanceEntries({ dateFrom, dateTo, limit: 300 });
      setNotice(
        `Управленческие начисления синхронизированы: создано ${res.createdCount}, пропущено существующих ${res.skippedExistingCount}.`,
      );
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка синхронизации записей');
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.createFinanceEntry({
        entryDate: new Date(`${entryDate}T12:00:00.000Z`).toISOString(),
        entryType,
        valuationStatus,
        categoryId,
        amount: amount.trim(),
        comment: comment.trim(),
        idempotencyKey: createIdempotencyKey('fe'),
      });
      setNotice('Управленческая запись добавлена в журнал.');
      setShowCreate(false);
      setAmount('');
      setComment('');
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка добавления записи');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseEntry = async (id: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.reverseFinanceEntry(id, reverseReason.trim());
      setNotice('Сторнирующая запись добавлена (оригинал сохранён неизменным).');
      setReversingId(null);
      setReverseReason('');
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сторнирования записи');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Управленческий P&L (прибыль и убытки до налогов)"
        meta={`${dateFrom} — ${dateTo}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              size="sm"
              value={sourceFilter}
              onChange={setSourceFilter}
              options={[
                { id: 'all', label: 'Все источники' },
                { id: 'erp', label: 'Только ERP' },
                { id: 'cloudshop', label: 'CloudShop' },
              ]}
            />
            {canWrite && (
              <>
                <Button size="sm" variant="secondary" onClick={handleSyncEntries} disabled={syncing}>
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  {syncing ? 'Синхронизация...' : 'Сформировать из ERP'}
                </Button>
                <Button size="sm" variant="primary" onClick={() => setShowCreate((v) => !v)}>
                  <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  {showCreate ? 'Скрыть форму' : 'Ручное начисление'}
                </Button>
              </>
            )}
          </div>
        }
      />

      {error && (
        <SurfaceCard padding="sm" tone="rose">
          <p className="text-[12.5px] text-[var(--status-error)]">{error}</p>
        </SurfaceCard>
      )}
      {notice && (
        <SurfaceCard padding="sm" tone="green">
          <p className="text-[12.5px] text-[var(--status-ok)]">{notice}</p>
        </SurfaceCard>
      )}

      {showCreate && canWrite && (
        <SurfaceCard variant="elevated">
          <form onSubmit={handleCreateEntry} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <FieldSelect
                label="Тип начисления"
                value={entryType}
                onChange={(e) =>
                  setEntryType(
                    e.target.value as
                      | 'operating_expense'
                      | 'other_income'
                      | 'other_expense'
                      | 'acquiring_fee',
                  )
                }
              >
                <option value="operating_expense">Операционный расход</option>
                <option value="acquiring_fee">Комиссия эквайринга</option>
                <option value="other_income">Прочий доход</option>
                <option value="other_expense">Прочий расход</option>
              </FieldSelect>
              <FieldSelect
                label="Финансовая статья"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                required
              >
                <option value="">Выберите статью</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </FieldSelect>
              <FieldInput
                label="Сумма (₽)"
                placeholder="15000.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
              <FieldInput
                label="Дата начисления"
                type="date"
                value={entryDate}
                onChange={(e) => setEntryDate(e.target.value)}
                required
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <FieldSelect
                label="Достоверность оценки"
                value={valuationStatus}
                onChange={(e) =>
                  setValuationStatus(e.target.value as 'factual' | 'estimated_not_accounting')
                }
              >
                <option value="factual">Фактическая (подтверждена)</option>
                <option value="estimated_not_accounting">Оценка (не бухгалтерская)</option>
              </FieldSelect>
              <div className="md:col-span-2">
                <FieldInput
                  label="Пояснение"
                  placeholder="Аренда торговой площади за месяц / услуги связи"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>
                Отмена
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Сохранение...' : 'Добавить начисление'}
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {loading && !pnl ? (
        <SurfaceCard className="py-10 text-center text-[13px] text-[var(--text-muted)]">
          Расчёт управленческого отчёта о прибылях и убытках...
        </SurfaceCard>
      ) : pnl ? (
        <>
          {/* Honest FIFO Cost Coverage Banner */}
          {pnl.costCoverage.hasIncompleteCost && (
            <SurfaceCard padding="sm" tone="amber" className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-[var(--status-warn)] mt-0.5 shrink-0" strokeWidth={ICON_STROKE} />
              <div className="space-y-0.5 text-[12px]">
                <p className="font-medium text-[var(--text-primary)]">
                  Покрытие FIFO-себестоимостью:{' '}
                  {pnl.costCoverage.fullCostCoveragePct !== null
                    ? `${pnl.costCoverage.fullCostCoveragePct}%`
                    : '0%'}{' '}
                  ({pnl.costCoverage.fullCostSalesCount} полных ·{' '}
                  {pnl.costCoverage.partialCostSalesCount} частичных ·{' '}
                  {pnl.costCoverage.missingCostSalesCount} без с/с)
                </p>
                <p className="text-[var(--text-secondary)]">{pnl.disclaimer}</p>
              </div>
            </SurfaceCard>
          )}

          {/* Waterfall P&L Statement */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <SurfaceCard variant="elevated" className="lg:col-span-7 space-y-2.5 text-[13px]">
              <div className="flex items-center justify-between pb-1">
                <span className="font-semibold text-[14px] text-[var(--text-primary)]">
                  Отчёт о прибылях и убытках (управленческий)
                </span>
                <StatusText tone="info">scope: management</StatusText>
              </div>
              <Divider />

              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Валовая выручка (проведённые продажи)</span>
                <span className="tabular-nums font-medium">{formatMoneyRu(pnl.grossRevenue)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Возвраты покупателей</span>
                <span className="tabular-nums text-[var(--status-error)]">
                  −{formatMoneyRu(pnl.returnsAmount)}
                </span>
              </div>
              <div className="flex justify-between font-semibold text-[var(--text-primary)] pt-0.5">
                <span>Чистая выручка</span>
                <span className="tabular-nums">{formatMoneyRu(pnl.netRevenue)}</span>
              </div>

              <Divider />

              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Фактическая FIFO-себестоимость</span>
                <span className="tabular-nums">
                  {pnl.costVisible
                    ? pnl.factualFifoCogs !== null
                      ? `−${formatMoneyRu(pnl.factualFifoCogs)}`
                      : 'Неизвестна (NULL)'
                    : 'Скрыто правами роли'}
                </span>
              </div>
              <div className="flex justify-between font-semibold text-[var(--text-primary)]">
                <span>
                  Валовая прибыль{' '}
                  {pnl.costVisible && pnl.grossMarginPct ? `(маржа ${pnl.grossMarginPct}%)` : ''}
                </span>
                <span className="tabular-nums">
                  {pnl.costVisible
                    ? pnl.grossProfit !== null
                      ? formatMoneyRu(pnl.grossProfit)
                      : 'Неизвестна'
                    : 'Скрыто'}
                </span>
              </div>

              <Divider />

              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Комиссии эквайринга (факт)</span>
                <span className="tabular-nums">−{formatMoneyRu(pnl.acquiringFeesFactual)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">
                  Справочно: эквайринг (оценка, не в итоге)
                </span>
                <span className="tabular-nums text-[var(--text-muted)]">
                  {formatMoneyRu(pnl.acquiringFeesEstimated)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Операционные расходы</span>
                <span className="tabular-nums">−{formatMoneyRu(pnl.operatingExpenses)}</span>
              </div>
              <div className="flex justify-between font-medium text-[var(--text-primary)]">
                <span>Операционный результат</span>
                <span className="tabular-nums">
                  {pnl.costVisible
                    ? pnl.managementOperatingResult !== null
                      ? formatMoneyRu(pnl.managementOperatingResult)
                      : 'Неизвестен'
                    : 'Скрыто'}
                </span>
              </div>

              <Divider />

              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Прочие доходы</span>
                <span className="tabular-nums">{formatMoneyRu(pnl.otherIncome, true)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Прочие расходы</span>
                <span className="tabular-nums">−{formatMoneyRu(pnl.otherExpenses)}</span>
              </div>

              <Divider />

              <div className="flex justify-between text-[15px] font-semibold text-[var(--text-primary)] pt-0.5">
                <span>Управленческий результат до налогов</span>
                <span className="tabular-nums">
                  {pnl.costVisible
                    ? pnl.managementNetResultBeforeTax !== null
                      ? formatMoneyRu(pnl.managementNetResultBeforeTax)
                      : 'Нет полных данных с/с'
                    : 'Скрыто правами роли'}
                </span>
              </div>
            </SurfaceCard>

            <div className="lg:col-span-5 space-y-4">
              <SurfaceCard variant="elevated" className="space-y-2.5 text-[12.5px]">
                <p className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Расходы и комиссии по статьям
                </p>
                <Divider />
                {pnl.byExpenseCategory.length === 0 ? (
                  <p className="text-[var(--text-muted)] py-2">
                    За выбранный период управленческих расходов по статьям нет.
                  </p>
                ) : (
                  pnl.byExpenseCategory.map((item, idx) => (
                    <div
                      key={`${item.categoryId ?? idx}-${item.valuationStatus}`}
                      className="flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate">{item.categoryName}</span>
                        <StatusText
                          tone={item.valuationStatus === 'factual' ? 'neutral' : 'warn'}
                        >
                          {VALUATION_STATUS_LABELS[item.valuationStatus]}
                        </StatusText>
                      </div>
                      <span className="tabular-nums font-medium shrink-0">
                        {formatMoneyRu(item.amount)}
                      </span>
                    </div>
                  ))
                )}
              </SurfaceCard>

              <SurfaceCard variant="subtle" padding="sm" className="space-y-1 text-[12px] text-[var(--text-secondary)]">
                <p className="font-medium text-[var(--text-primary)]">Охват исходных документов</p>
                <p className="tabular-nums">
                  Продажи: ERP {pnl.dataBreakdown.erpSalesCount} · CloudShop{' '}
                  {pnl.dataBreakdown.cloudshopSalesCount}
                </p>
                <p className="tabular-nums">
                  Возвраты: ERP {pnl.dataBreakdown.erpReturnsCount} · CloudShop{' '}
                  {pnl.dataBreakdown.cloudshopReturnsCount}
                </p>
                <p className="tabular-nums">
                  Управленческих записей в журнале: {pnl.dataBreakdown.managementEntriesCount}
                </p>
              </SurfaceCard>
            </div>
          </div>

          {/* Append-only Management Entries Journal */}
          <div className="space-y-2.5">
            <SectionTitle
              title="Журнал управленческих записей (append-only)"
              meta={`Показано: ${entries.length}`}
            />
            <DataTable
              headers={
                <>
                  <TableHeadCell>Дата</TableHeadCell>
                  <TableHeadCell>Тип записи</TableHeadCell>
                  <TableHeadCell>Статья / пояснение</TableHeadCell>
                  <TableHeadCell>Оценка</TableHeadCell>
                  <TableHeadCell align="right">Сумма</TableHeadCell>
                  {canWrite && <TableHeadCell align="right">Сторно</TableHeadCell>}
                </>
              }
            >
              {entries.length === 0 ? (
                <TableEmptyRow colSpan={canWrite ? 6 : 5}>
                  За выбранный период записей в управленческом журнале нет.
                </TableEmptyRow>
              ) : (
                entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell tabular tone="secondary">
                      {formatDateShort(entry.entryDate)}
                    </TableCell>
                    <TableCell emphasis>
                      <div>{ENTRY_TYPE_LABELS[entry.entryType]}</div>
                      {entry.isReversal && (
                        <div className="text-[11px] text-[var(--status-error)]">Сторно</div>
                      )}
                    </TableCell>
                    <TableCell tone="secondary">
                      <div>{entry.categoryName ?? '—'}</div>
                      {entry.comment && (
                        <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[320px]">
                          {entry.comment}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusText tone={entry.valuationStatus === 'factual' ? 'ok' : 'warn'}>
                        {VALUATION_STATUS_LABELS[entry.valuationStatus]}
                      </StatusText>
                    </TableCell>
                    <TableCell align="right" tabular emphasis>
                      {formatMoneyRu(entry.amount)}
                    </TableCell>
                    {canWrite && (
                      <TableCell align="right">
                        {!entry.isReversal && entry.sourceDocumentType === 'manual' ? (
                          reversingId === entry.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <FieldInput
                                size="sm"
                                placeholder="Причина"
                                value={reverseReason}
                                onChange={(e) => setReverseReason(e.target.value)}
                              />
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={submitting || reverseReason.trim().length < 3}
                                onClick={() => void handleReverseEntry(entry.id)}
                              >
                                ОК
                              </Button>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setReversingId(entry.id);
                                setReverseReason('');
                              }}
                            >
                              <Undo2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                              Сторно
                            </Button>
                          )
                        ) : (
                          <span className="text-[11px] text-[var(--text-muted)]">—</span>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </DataTable>
          </div>

          <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">{pnl.taxNotice}</p>
        </>
      ) : null}
    </div>
  );
}
