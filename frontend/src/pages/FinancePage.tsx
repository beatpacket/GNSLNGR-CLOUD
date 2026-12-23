import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { FinanceOverviewDto } from '../../../shared/finance-stage4c.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  FieldInput,
  PageHeader,
  SegmentedTabs,
  type SegmentedTabOption,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';
import { FinanceAccountsTab } from './finance/FinanceAccountsTab.tsx';
import { FinanceCashflowTab } from './finance/FinanceCashflowTab.tsx';
import { FinanceCategoriesTab } from './finance/FinanceCategoriesTab.tsx';
import { FinanceObligationsTab } from './finance/FinanceObligationsTab.tsx';
import { FinanceOverviewTab } from './finance/FinanceOverviewTab.tsx';
import { FinancePaymentsTab } from './finance/FinancePaymentsTab.tsx';
import { FinanceProfitLossTab } from './finance/FinanceProfitLossTab.tsx';
import { defaultMonthDateRange, type FinanceTabId } from './finance/financeFormatters.ts';

interface FinancePageProps {
  onNavigate?: (path: string) => void;
}

export function FinancePage(_props: FinancePageProps) {
  const { hasPermission } = useAuth();
  const defaultRange = useMemo(() => defaultMonthDateRange(), []);
  const [activeTab, setActiveTab] = useState<FinanceTabId>('overview');
  const [dateFrom, setDateFrom] = useState(defaultRange.dateFrom);
  const [dateTo, setDateTo] = useState(defaultRange.dateTo);

  const [overview, setOverview] = useState<FinanceOverviewDto | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const canManageAccounts = hasPermission('finance.accounts.manage');
  const canWrite = hasPermission('finance.write');
  const canPostPayments = hasPermission('finance.payments.post');
  const canManageAllocations = hasPermission('finance.allocations.manage');
  const canReadReports = hasPermission('finance.reports.read');

  const tabs = useMemo<Array<SegmentedTabOption<FinanceTabId>>>(() => {
    const items: Array<SegmentedTabOption<FinanceTabId>> = [
      { id: 'overview', label: 'Обзор финансов' },
      { id: 'accounts', label: 'Денежные счета' },
      { id: 'payments', label: 'Платежи' },
    ];
    if (canReadReports) {
      items.push({ id: 'cashflow', label: 'ДДС' });
    }
    items.push({ id: 'obligations', label: 'Взаиморасчёты' });
    if (canReadReports) {
      items.push({ id: 'profit-loss', label: 'Управленческий P&L' });
    }
    items.push({ id: 'categories', label: 'Финансовые статьи' });
    return items;
  }, [canReadReports]);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const data = await apiClient.getFinanceOverview({ dateFrom, dateTo });
      setOverview(data);
    } catch (err) {
      setOverviewError(
        err instanceof Error ? err.message : 'Не удалось загрузить сводку финансового контура',
      );
    } finally {
      setOverviewLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Финансы"
        meta="Управленческий контур · Stage 4C"
        description="Денежные счета, фактические платежи, ДДС, взаиморасчёты с контрагентами и управленческий P&L до налогов."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <FieldInput
              size="sm"
              type="date"
              aria-label="Дата начала периода"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
            <span className="text-[12px] text-[var(--text-muted)]">—</span>
            <FieldInput
              size="sm"
              type="date"
              aria-label="Дата окончания периода"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </div>
        }
      />

      <div className="overflow-x-auto pb-1">
        <SegmentedTabs options={tabs} value={activeTab} onChange={setActiveTab} />
      </div>

      {activeTab === 'overview' && (
        <FinanceOverviewTab
          overview={overview}
          loading={overviewLoading}
          error={overviewError}
          onRefresh={() => void loadOverview()}
          onSelectTab={setActiveTab}
        />
      )}

      {activeTab === 'accounts' && (
        <FinanceAccountsTab
          canManage={canManageAccounts}
          onDataChanged={() => void loadOverview()}
        />
      )}

      {activeTab === 'payments' && (
        <FinancePaymentsTab
          dateFrom={dateFrom}
          dateTo={dateTo}
          canWrite={canWrite}
          canPost={canPostPayments}
          onDataChanged={() => void loadOverview()}
        />
      )}

      {activeTab === 'cashflow' && canReadReports && (
        <FinanceCashflowTab dateFrom={dateFrom} dateTo={dateTo} />
      )}

      {activeTab === 'obligations' && (
        <FinanceObligationsTab
          canManageAllocations={canManageAllocations}
          onDataChanged={() => void loadOverview()}
        />
      )}

      {activeTab === 'profit-loss' && canReadReports && (
        <FinanceProfitLossTab
          dateFrom={dateFrom}
          dateTo={dateTo}
          canWrite={canWrite}
          onDataChanged={() => void loadOverview()}
        />
      )}

      {activeTab === 'categories' && (
        <FinanceCategoriesTab
          canManage={canManageAccounts}
          onDataChanged={() => void loadOverview()}
        />
      )}
    </div>
  );
}
