import React, { useCallback, useEffect, useState } from 'react';
import type {
  CashflowGranularity,
  CashflowReportDto,
  FinancialAccountDto,
  FinancialCategoryDto,
} from '../../../../shared/finance-stage4c.ts';
import {
  DataTable,
  FieldSelect,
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
import { ACCOUNT_TYPE_LABELS, formatMoneyRu } from './financeFormatters.ts';

interface FinanceCashflowTabProps {
  dateFrom: string;
  dateTo: string;
}

export function FinanceCashflowTab({ dateFrom, dateTo }: FinanceCashflowTabProps) {
  const [report, setReport] = useState<CashflowReportDto | null>(null);
  const [accounts, setAccounts] = useState<FinancialAccountDto[]>([]);
  const [categories, setCategories] = useState<FinancialCategoryDto[]>([]);
  const [granularity, setGranularity] = useState<CashflowGranularity>('day');
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfRes, accRes, catRes] = await Promise.all([
        apiClient.getFinanceCashflow({
          dateFrom,
          dateTo,
          granularity,
          accountId: accountId || undefined,
          categoryId: categoryId || undefined,
        }),
        apiClient.listFinanceAccounts({ includeArchived: true }),
        apiClient.listFinanceCategories({ includeArchived: true }),
      ]);
      setReport(cfRes);
      setAccounts(accRes.items);
      setCategories(catRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить отчёт ДДС');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, granularity, accountId, categoryId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Движение денежных средств (ДДС)"
        meta={`${dateFrom} — ${dateTo}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              size="sm"
              value={granularity}
              onChange={setGranularity}
              options={[
                { id: 'day', label: 'По дням' },
                { id: 'month', label: 'По месяцам' },
              ]}
            />
            <FieldSelect
              size="sm"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <option value="">Все счета</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              size="sm"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              <option value="">Все статьи</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </FieldSelect>
          </div>
        }
      />

      {error && (
        <SurfaceCard padding="sm" tone="rose">
          <p className="text-[12.5px] text-[var(--status-error)]">{error}</p>
        </SurfaceCard>
      )}

      {loading && !report ? (
        <SurfaceCard className="py-10 text-center text-[13px] text-[var(--text-muted)]">
          Формирование отчёта ДДС...
        </SurfaceCard>
      ) : report ? (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <SurfaceCard variant="elevated" padding="sm">
              <div className="text-[11.5px] text-[var(--text-muted)]">Остаток на начало</div>
              <div className="text-[16px] font-semibold tabular-nums mt-0.5">
                {formatMoneyRu(report.openingBalance)}
              </div>
            </SurfaceCard>
            <SurfaceCard variant="elevated" padding="sm">
              <div className="text-[11.5px] text-[var(--text-muted)]">Поступления</div>
              <div className="text-[16px] font-semibold text-[var(--status-ok)] tabular-nums mt-0.5">
                {formatMoneyRu(report.totalInflow, true)}
              </div>
            </SurfaceCard>
            <SurfaceCard variant="elevated" padding="sm">
              <div className="text-[11.5px] text-[var(--text-muted)]">Выплаты</div>
              <div className="text-[16px] font-semibold text-[var(--status-error)] tabular-nums mt-0.5">
                −{formatMoneyRu(report.totalOutflow)}
              </div>
            </SurfaceCard>
            <SurfaceCard variant="elevated" padding="sm">
              <div className="text-[11.5px] text-[var(--text-muted)]">Чистый поток</div>
              <div className="text-[16px] font-semibold tabular-nums mt-0.5">
                {formatMoneyRu(report.netCashflow, true)}
              </div>
            </SurfaceCard>
            <SurfaceCard variant="elevated" padding="sm">
              <div className="text-[11.5px] text-[var(--text-muted)]">Остаток на конец</div>
              <div className="text-[16px] font-semibold tabular-nums mt-0.5">
                {formatMoneyRu(report.closingBalance)}
              </div>
            </SurfaceCard>
            <SurfaceCard variant="subtle" padding="sm">
              <div className="text-[11.5px] text-[var(--text-muted)]">Внутр. переводы (отд.)</div>
              <div className="text-[16px] font-medium tabular-nums mt-0.5">
                {formatMoneyRu(report.internalTransfersVolume)}
              </div>
            </SurfaceCard>
          </div>

          {/* By Account */}
          <div className="space-y-2">
            <SectionTitle title="Остатки и обороты по счетам" meta={`Счетов: ${report.byAccount.length}`} />
            <DataTable
              headers={
                <>
                  <TableHeadCell>Счёт</TableHeadCell>
                  <TableHeadCell>Тип</TableHeadCell>
                  <TableHeadCell align="right">Начало</TableHeadCell>
                  <TableHeadCell align="right">Поступления</TableHeadCell>
                  <TableHeadCell align="right">Выплаты</TableHeadCell>
                  <TableHeadCell align="right">Переводы (+/−)</TableHeadCell>
                  <TableHeadCell align="right">Конец</TableHeadCell>
                </>
              }
            >
              {report.byAccount.length === 0 ? (
                <TableEmptyRow colSpan={7}>Нет счетов для отображения.</TableEmptyRow>
              ) : (
                report.byAccount.map((row) => (
                  <TableRow key={row.accountId}>
                    <TableCell emphasis>{row.accountName}</TableCell>
                    <TableCell tone="secondary">{ACCOUNT_TYPE_LABELS[row.accountType]}</TableCell>
                    <TableCell align="right" tabular tone="secondary">
                      {formatMoneyRu(row.openingBalance)}
                    </TableCell>
                    <TableCell align="right" tabular>
                      {formatMoneyRu(row.inflowAmount)}
                    </TableCell>
                    <TableCell align="right" tabular>
                      {formatMoneyRu(row.outflowAmount)}
                    </TableCell>
                    <TableCell align="right" tabular tone="muted">
                      +{formatMoneyRu(row.internalTransferIn)} / −{formatMoneyRu(row.internalTransferOut)}
                    </TableCell>
                    <TableCell align="right" tabular emphasis>
                      {formatMoneyRu(row.closingBalance)}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </DataTable>
          </div>

          {/* By Category + By Period */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="space-y-2">
              <SectionTitle title="ДДС по статьям" meta={`Статей: ${report.byCategory.length}`} />
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Статья</TableHeadCell>
                    <TableHeadCell>Тип</TableHeadCell>
                    <TableHeadCell align="right">Операций</TableHeadCell>
                    <TableHeadCell align="right">Сумма</TableHeadCell>
                  </>
                }
              >
                {report.byCategory.length === 0 ? (
                  <TableEmptyRow colSpan={4}>Нет проведённых операций за период.</TableEmptyRow>
                ) : (
                  report.byCategory.map((cat) => (
                    <TableRow key={`${cat.direction}:${cat.categoryCode}`}>
                      <TableCell emphasis>{cat.categoryName}</TableCell>
                      <TableCell>
                        <StatusText tone={cat.direction === 'inflow' ? 'ok' : 'error'}>
                          {cat.direction === 'inflow' ? 'Поступление' : 'Выплата'}
                        </StatusText>
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {cat.paymentsCount}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        {formatMoneyRu(cat.amount)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>

            <div className="space-y-2">
              <SectionTitle
                title={granularity === 'month' ? 'Динамика по месяцам' : 'Динамика по дням'}
                meta={`Интервалов: ${report.byPeriod.length}`}
              />
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Период</TableHeadCell>
                    <TableHeadCell align="right">Поступления</TableHeadCell>
                    <TableHeadCell align="right">Выплаты</TableHeadCell>
                    <TableHeadCell align="right">Чистый ДДС</TableHeadCell>
                  </>
                }
              >
                {report.byPeriod.length === 0 ? (
                  <TableEmptyRow colSpan={4}>За выбранный период проведённых платежей нет.</TableEmptyRow>
                ) : (
                  report.byPeriod.map((row) => (
                    <TableRow key={row.bucketKey}>
                      <TableCell emphasis tabular>
                        {row.bucketKey}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {formatMoneyRu(row.inflowAmount)}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {formatMoneyRu(row.outflowAmount)}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        {formatMoneyRu(row.netOperatingCashflow, true)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>
          </div>

          <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
            {report.disclaimer}
          </p>
        </>
      ) : null}
    </div>
  );
}
