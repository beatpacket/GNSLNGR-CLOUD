import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  NAV_SECTIONS,
  type NavSectionDefinition,
  type SystemOverviewResponse,
} from '../../../shared/index.ts';
import { AppLayout } from '../components/layout/AppLayout.tsx';
import { PageHeader } from '../components/ui/Primitives.tsx';
import { AnalyticsPage } from '../pages/AnalyticsPage.tsx';
import { AuthPage } from '../pages/AuthPage.tsx';
import { CustomersPage } from '../pages/CustomersPage.tsx';
import { DashboardSettingsPage } from '../pages/DashboardSettingsPage.tsx';
import { DocumentsPage } from '../pages/DocumentsPage.tsx';
import { EmployeesPage } from '../pages/EmployeesPage.tsx';
import { EventsPage } from '../pages/EventsPage.tsx';
import { FinancePage } from '../pages/FinancePage.tsx';
import { HomePage } from '../pages/HomePage.tsx';
import { IntegrationsPage } from '../pages/IntegrationsPage.tsx';
import { InventoryPage } from '../pages/InventoryPage.tsx';
import { MissedDemandPage } from '../pages/MissedDemandPage.tsx';
import { ModulePlaceholderPage } from '../pages/ModulePlaceholderPage.tsx';
import { NotificationsPage } from '../pages/NotificationsPage.tsx';
import { PosPage } from '../pages/PosPage.tsx';
import { PosTerminalPage } from '../pages/PosTerminalPage.tsx';
import { ProductsPage } from '../pages/ProductsPage.tsx';
import { PurchasesPage } from '../pages/PurchasesPage.tsx';
import { ReturnsPage } from '../pages/ReturnsPage.tsx';
import { SalesPage } from '../pages/SalesPage.tsx';
import { SettingsPage } from '../pages/SettingsPage.tsx';
import { SuppliersPage } from '../pages/SuppliersPage.tsx';
import { TaxesPage } from '../pages/TaxesPage.tsx';
import { apiClient } from '../services/api.ts';
import { AuthProvider, useAuth } from './AuthContext.tsx';
import { ThemeProvider } from './ThemeContext.tsx';

function normalizePath(raw: string): string {
  if (!raw || raw === '/') return '/';
  const cleaned = raw.replace(/\/+$/, '');
  return cleaned || '/';
}

function resolveSection(pathname: string): NavSectionDefinition {
  const normalized = normalizePath(pathname);
  const exact = NAV_SECTIONS.find((s) => s.path === normalized);
  if (exact) return exact;
  return NAV_SECTIONS[0]!;
}

function ErpShell() {
  const { user, loading, hasPermission } = useAuth();
  const [pathname, setPathname] = useState<string>(() =>
    normalizePath(window.location.pathname),
  );
  const [overview, setOverview] = useState<SystemOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setPathname(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    const qIdx = nextPath.indexOf('?');
    const rawPath = qIdx >= 0 ? nextPath.slice(0, qIdx) : nextPath;
    const rawSearch = qIdx >= 0 ? nextPath.slice(qIdx) : '';
    const normalized = normalizePath(rawPath);
    const fullTarget = `${normalized}${rawSearch}`;
    if (`${window.location.pathname}${window.location.search}` !== fullTarget) {
      window.history.pushState({}, '', fullTarget);
    }
    setPathname(normalized);
  }, []);

  const refreshOverview = useCallback(async () => {
    if (!user) return;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const data = await apiClient.getSystemOverview();
      setOverview(data);
    } catch (err) {
      setOverviewError(
        err instanceof Error ? err.message : 'Не удалось загрузить состояние системы',
      );
    } finally {
      setOverviewLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void refreshOverview();
    } else {
      setOverview(null);
      setOverviewError(null);
    }
  }, [user, refreshOverview]);

  const activeSection = useMemo(() => resolveSection(pathname), [pathname]);

  if (loading) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)] text-[13px]">
        Загрузка GUNSLINGER ERP...
      </div>
    );
  }

  if (!user) {
    return <AuthPage />;
  }

  const isReturnsRoute = normalizePath(pathname) === '/returns';
  const isPosTerminalRoute = normalizePath(pathname) === '/pos';
  const isPosSettingsRoute =
    normalizePath(pathname) === '/pos/settings' || normalizePath(pathname) === '/pos/admin';
  const isPosStandalone =
    isPosTerminalRoute &&
    new URLSearchParams(window.location.search).get('standalone') === '1';
  const isOrdersRoute = normalizePath(pathname) === '/orders';
  const isServicesRoute = normalizePath(pathname) === '/services';
  const isSiteRoute = normalizePath(pathname) === '/site';

  const renderPage = () => {
    if (isReturnsRoute) {
      if (!hasPermission('sales.read')) {
        return (
          <PageHeader
            title="Доступ ограничен"
            description="У вашей текущей роли нет прав для просмотра раздела «Возвраты покупателей»."
          />
        );
      }
      return <ReturnsPage onNavigate={navigate} />;
    }

    if (isOrdersRoute) {
      return (
        <ModulePlaceholderPage
          section={{
            id: 'sales',
            path: '/orders',
            label: 'Заказы клиентов',
            group: 'operations',
            permission: 'sales.read',
            stageLabel: 'Заглушка (переход с дашборда)',
            summary: 'Отложенные и предоплаченные товары клиентов, суммы внесённых предоплат и сроки выдачи.',
            plannedCapabilities: [
              'Реестр клиентских заказов с предоплатой и частичной оплатой',
              'Бронирование товара под клиента на складе без списания до выдачи',
              'Быстрое закрытие заказа с переходом в Кассу (POS) для финального чека',
            ],
          }}
          onBackHome={() => navigate('/')}
        />
      );
    }

    if (isServicesRoute) {
      return (
        <ModulePlaceholderPage
          section={{
            id: 'sales',
            path: '/services',
            label: 'Услуги и мастерская',
            group: 'operations',
            permission: 'sales.read',
            stageLabel: 'Заглушка (переход с дашборда)',
            summary: 'Учёт услуг по настройке, отстрелу, ремонту и техническому обслуживанию.',
            plannedCapabilities: [
              'Очередь заявок на настройку, отстрел и ТО с ответственными мастерами',
              'Контроль сумм «выполнено / в работе» за выбранный период',
              'Сквозная привязка к клиенту, продаже и фискализации услуги (тег 1212)',
            ],
          }}
          onBackHome={() => navigate('/')}
        />
      );
    }

    if (isSiteRoute) {
      const siteSection = NAV_SECTIONS.find((s) => s.id === 'site');
      if (siteSection) {
        return (
          <ModulePlaceholderPage
            section={siteSection}
            onBackHome={() => navigate('/')}
          />
        );
      }
    }

    if (isPosSettingsRoute) {
      if (
        !hasPermission('pos.kkt.manage') &&
        !hasPermission('pos.fiscal.read') &&
        !hasPermission('pos.fiscal.reconcile') &&
        !hasPermission('pos.shift.manage') &&
        !hasPermission('pos.operate')
      ) {
        return (
          <PageHeader
            title="Доступ ограничен"
            description="У вашей текущей роли нет прав для просмотра раздела «Настройки кассы»."
          />
        );
      }
      return (
        <PosPage
          initialTab={normalizePath(pathname) === '/pos/admin' ? 'admin' : 'admin'}
          onNavigate={navigate}
        />
      );
    }

    if (
      isPosTerminalRoute &&
      !hasPermission('pos.operate')
    ) {
      return (
        <PageHeader
          title="Доступ ограничен"
          description="У вашей текущей роли нет прав для работы в кассовом терминале."
        />
      );
    }

    if (
      activeSection.id !== 'pos' &&
      activeSection.id !== 'pos-settings' &&
      !hasPermission(activeSection.permission)
    ) {
      return (
        <PageHeader
          title="Доступ ограничен"
          description={`У вашей текущей роли нет прав для просмотра раздела «${activeSection.label}».`}
        />
      );
    }

    switch (activeSection.id) {
      case 'home':
        return <HomePage onNavigate={navigate} />;
      case 'dashboard':
        return <DashboardSettingsPage />;
      case 'events':
        return <EventsPage onNavigate={navigate} />;
      case 'notifications':
        return <NotificationsPage onNavigate={navigate} />;
      case 'products':
        return <ProductsPage onNavigate={navigate} />;
      case 'inventory':
        return <InventoryPage onNavigate={navigate} />;
      case 'documents':
        return <DocumentsPage scope="all" onNavigate={navigate} />;
      case 'sales':
        return <SalesPage onNavigate={navigate} />;
      case 'pos':
        return <PosTerminalPage onNavigate={navigate} standalone={isPosStandalone} />;
      case 'pos-settings':
        return <PosPage onNavigate={navigate} />;
      case 'missed-demand':
        return <MissedDemandPage onNavigate={navigate} />;
      case 'purchases':
        return <PurchasesPage onNavigate={navigate} />;
      case 'customers':
        return <CustomersPage onNavigate={navigate} />;
      case 'suppliers':
        return <SuppliersPage onNavigate={navigate} />;
      case 'analytics':
        return <AnalyticsPage onNavigate={navigate} />;
      case 'integrations':
        return <IntegrationsPage onNavigate={navigate} />;
      case 'employees':
        return <EmployeesPage />;
      case 'settings':
        return (
          <SettingsPage
            overview={overview}
            overviewLoading={overviewLoading}
            overviewError={overviewError}
            onSystemChanged={refreshOverview}
            onNavigate={navigate}
          />
        );
      case 'taxes':
        return <TaxesPage />;
      case 'finance':
        return <FinancePage onNavigate={navigate} />;
      default:
        return (
          <ModulePlaceholderPage
            section={activeSection}
            onBackHome={() => navigate('/')}
          />
        );
    }
  };

  return (
    <AppLayout
      activeSectionId={
        isReturnsRoute
          ? 'sales'
          : isPosSettingsRoute
            ? 'pos-settings'
            : activeSection.id
      }
      activePath={
        isReturnsRoute
          ? '/returns'
          : isPosSettingsRoute
            ? '/pos/settings'
            : activeSection.path
      }
      pageTitle={
        isReturnsRoute
          ? 'Возвраты покупателей'
          : isPosSettingsRoute
            ? 'Настройки кассы'
            : activeSection.label
      }
      terminalMode={isPosTerminalRoute}
      standalone={isPosStandalone}
      onNavigate={navigate}
    >
      {renderPage()}
    </AppLayout>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ErpShell />
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
