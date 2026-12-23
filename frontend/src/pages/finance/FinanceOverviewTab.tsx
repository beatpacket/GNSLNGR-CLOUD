import React from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Landmark,
  Receipt,
  RefreshCw,
  Scale,
  Wallet,
} from 'lucide-react';
import type { FinanceOverviewDto } from '../../../../shared/finance-stage4c.ts';
import {
  Button,
  DataTable,
  Divider,
  ICON_STROKE,
  IconBadge,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import {
  ACCOUNT_TYPE_LABELS,
  formatMoneyRu,
  type FinanceTabId,
} from './financeFormatters.ts';

interface FinanceOverviewTabProps {
  overview: FinanceOverviewDto | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onSelectTab: (tab: FinanceTabId) => void;
}

export function FinanceOverviewTab({
  overview,
  loading,
  error,
  onRefresh,
  onSelectTab,
}: FinanceOverviewTabProps) {
  if (error) {
    return (
      <SurfaceCard tone="rose" className="space-y-2">
        <p className="text-[13px] font-medium text-[var(--status-error)]">
          Не удалось загрузить сводку финансов
        </p>
        <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
        <Button size="sm" onClick={onRefresh}>
          Повторить
        </Button>
      </SurfaceCard>
    );
  }

  if (loading && !overview) {
    return (
      <SurfaceCard className="py-10 text-center text-[13px] text-[var(--text-muted)]">
        Загрузка управленческой финансовой сводки...
      </SurfaceCard>
    );
  }

  if (!overview) return null;

  const netCfNum = Number(overview.periodNetCashflow);

  return (
    <div className="space-y-6">
      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <SurfaceCard variant="elevated" className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-[var(--text-secondary)]">Остаток денежных средств</span>
            <IconBadge tone="blue">
              <Wallet className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </IconBadge>
          </div>
          <p className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-[var(--text-primary)] tabular-nums">
            {formatMoneyRu(overview.totalCashBalance)}
          </p>
          <p className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
            Активных счетов: {overview.accountsCount}
          </p>
        </SurfaceCard>

        <SurfaceCard variant="elevated" className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-[var(--text-secondary)]">Чистый ДДС за период</span>
            <IconBadge tone={netCfNum >= 0 ? 'green' : 'rose'}>
              {netCfNum >= 0 ? (
                <ArrowDownLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              ) : (
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              )}
            </IconBadge>
          </div>
          <p className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-[var(--text-primary)] tabular-nums">
            {formatMoneyRu(overview.periodNetCashflow, true)}
          </p>
          <p className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
            +{formatMoneyRu(overview.periodInflow)} · −{formatMoneyRu(overview.periodOutflow)}
          </p>
        </SurfaceCard>

        <SurfaceCard variant="elevated" className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-[var(--text-secondary)]">Взаиморасчёты (ДЗ / КЗ)</span>
            <IconBadge tone={overview.overdueCount > 0 ? 'amber' : 'neutral'}>
              <Scale className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </IconBadge>
          </div>
          <p className="text-[15px] leading-6 font-semibold text-[var(--text-primary)] tabular-nums">
            ДЗ {formatMoneyRu(overview.receivablesTotal)} · КЗ {formatMoneyRu(overview.payablesTotal)}
          </p>
          <p className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
            {overview.overdueCount > 0
              ? `Просрочено обязательств: ${overview.overdueCount}`
              : `Авансы покупателей: ${formatMoneyRu(overview.customerPrepaymentsTotal)}`}
          </p>
        </SurfaceCard>

        <SurfaceCard variant="elevated" className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-[var(--text-secondary)]">
              {overview.costVisible ? 'Валовая прибыль (FIFO)' : 'Чистая выручка периода'}
            </span>
            <IconBadge tone="lavender">
              <Receipt className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </IconBadge>
          </div>
          <p className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-[var(--text-primary)] tabular-nums">
            {overview.costVisible
              ? overview.periodGrossProfit !== null
                ? formatMoneyRu(overview.periodGrossProfit)
                : 'Нет данных с/с'
              : formatMoneyRu(overview.periodNetRevenue)}
          </p>
          <p className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
            {overview.costVisible
              ? overview.periodGrossMarginPct
                ? `Маржа ${overview.periodGrossMarginPct}% · Выручка ${formatMoneyRu(overview.periodNetRevenue)}`
                : `Чистая выручка ${formatMoneyRu(overview.periodNetRevenue)}`
              : 'Себестоимость скрыта правами роли'}
          </p>
        </SurfaceCard>
      </div>

      {/* Attention alerts (only if real conditions exist) */}
      {(overview.overdueCount > 0 || overview.unsettledPosTxCount > 0 || overview.hasIncompleteCost) && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {overview.overdueCount > 0 && (
            <SurfaceCard padding="sm" tone="rose" className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-[12.5px] font-medium text-[var(--status-error)]">
                  Просроченные обязательства: {overview.overdueCount}
                </p>
                <p className="text-[11.5px] text-[var(--text-secondary)] tabular-nums">
                  ДЗ: {formatMoneyRu(overview.overdueReceivablesTotal)} · КЗ:{' '}
                  {formatMoneyRu(overview.overduePayablesTotal)}
                </p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => onSelectTab('obligations')}>
                Проверить
              </Button>
            </SurfaceCard>
          )}
          {overview.unsettledPosTxCount > 0 && (
            <SurfaceCard padding="sm" tone="amber" className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-[12.5px] font-medium text-[var(--status-warn)]">
                  POS-операции без платежа: {overview.unsettledPosTxCount}
                </p>
                <p className="text-[11.5px] text-[var(--text-secondary)]">
                  Кассовые транзакции Stage 4B, не отражённые в реестре платежей.
                </p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => onSelectTab('payments')}>
                К платежам
              </Button>
            </SurfaceCard>
          )}
          {overview.hasIncompleteCost && (
            <SurfaceCard padding="sm" tone="neutral" className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-[12.5px] font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-[var(--status-warn)]" strokeWidth={ICON_STROKE} />
                  Неполная FIFO-себестоимость
                </p>
                <p className="text-[11.5px] text-[var(--text-secondary)]">
                  Часть продаж периода без полной с/с. Неизвестная себестоимость не обнуляется.
                </p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => onSelectTab('profit-loss')}>
                P&amp;L
              </Button>
            </SurfaceCard>
          )}
        </div>
      )}

      {/* Accounts Snapshot & Period Management Snapshot */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 space-y-2.5">
          <SectionTitle
            title="Денежные счета и кассы"
            meta={`Всего ${overview.accountsSummary.length}`}
            icon={<Landmark className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />}
            action={
              <Button size="sm" variant="ghost" onClick={() => onSelectTab('accounts')}>
                Управление счетами
              </Button>
            }
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Счёт / касса</TableHeadCell>
                <TableHeadCell>Тип</TableHeadCell>
                <TableHeadCell align="right">Текущий остаток</TableHeadCell>
              </>
            }
          >
            {overview.accountsSummary.length === 0 ? (
              <TableEmptyRow colSpan={3}>
                Денежные счета ещё не заведены. Создайте кассу или расчётный счёт во вкладке «Денежные счета».
              </TableEmptyRow>
            ) : (
              overview.accountsSummary.map((acc) => (
                <TableRow key={acc.id}>
                  <TableCell emphasis>{acc.name}</TableCell>
                  <TableCell tone="secondary">{ACCOUNT_TYPE_LABELS[acc.accountType]}</TableCell>
                  <TableCell align="right" tabular emphasis>
                    {formatMoneyRu(acc.currentBalance)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </div>

        <div className="lg:col-span-5 space-y-2.5">
          <SectionTitle
            title="Управленческие показатели периода"
            meta={`${overview.dateFrom} — ${overview.dateTo}`}
            action={
              <Button size="sm" variant="ghost" onClick={onRefresh} disabled={loading}>
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Обновить
              </Button>
            }
          />
          <SurfaceCard variant="elevated" className="space-y-2.5 text-[13px]">
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Чистая выручка (продажи − возвраты)</span>
              <span className="font-medium tabular-nums">{formatMoneyRu(overview.periodNetRevenue)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Фактическая FIFO-себестоимость</span>
              <span className="tabular-nums">
                {overview.costVisible
                  ? overview.periodFactualCogs !== null
                    ? formatMoneyRu(overview.periodFactualCogs)
                    : 'Неизвестна (NULL)'
                  : 'Скрыто'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Комиссии эквайринга (факт)</span>
              <span className="tabular-nums">{formatMoneyRu(overview.periodAcquiringFeesFactual)}</span>
            </div>
            {Number(overview.periodAcquiringFeesEstimated) > 0 && (
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">Комиссии эквайринга (оценка, не бухг.)</span>
                <span className="tabular-nums text-[var(--text-muted)]">
                  {formatMoneyRu(overview.periodAcquiringFeesEstimated)}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Операционные расходы</span>
              <span className="tabular-nums">{formatMoneyRu(overview.periodOperatingExpenses)}</span>
            </div>
            <Divider />
            <div className="flex items-center justify-between pt-0.5">
              <StatusText tone="info">Управленческий контур (до налогов)</StatusText>
              <Button size="sm" variant="secondary" onClick={() => onSelectTab('profit-loss')}>
                Открыть P&amp;L
              </Button>
            </div>
          </SurfaceCard>
        </div>
      </div>

      <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">{overview.taxNotice}</p>
    </div>
  );
}
