import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  NAV_SECTIONS,
  type NavSectionDefinition,
  type SystemOverviewResponse,
} from '../../../shared/index.ts';
import { AppLayout } from '../components/layout/AppLayout.tsx';
import { AuthPage } from '../pages/AuthPage.tsx';
import { EmployeesPage } from '../pages/EmployeesPage.tsx';
import { HomePage } from '../pages/HomePage.tsx';
import { ModulePlaceholderPage } from '../pages/ModulePlaceholderPage.tsx';
import { SettingsPage } from '../pages/SettingsPage.tsx';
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

  useEffect(() => {
    const onPopState = () => {
      setPathname(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    const normalized = normalizePath(nextPath);
    if (window.location.pathname !== normalized) {
      window.history.pushState({}, '', normalized);
    }
    setPathname(normalized);
  }, []);

  const refreshOverview = useCallback(async () => {
    if (!user) return;
    setOverviewLoading(true);
    try {
      const data = await apiClient.getSystemOverview();
      setOverview(data);
    } catch {
      // Overview error is surfaced cleanly through retry/refresh
    } finally {
      setOverviewLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void refreshOverview();
    } else {
      setOverview(null);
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

  const renderPage = () => {
    if (!hasPermission(activeSection.permission)) {
      return (
        <div className="space-y-2 max-w-lg">
          <h1 className="text-[18px] font-medium text-[var(--text-primary)]">
            Доступ ограничен
          </h1>
          <p className="text-[13px] text-[var(--text-secondary)]">
            У вашей текущей роли нет прав для просмотра раздела «{activeSection.label}».
          </p>
        </div>
      );
    }

    switch (activeSection.id) {
      case 'home':
        return (
          <HomePage
            overview={overview}
            loading={overviewLoading}
            onRefresh={refreshOverview}
            onNavigate={navigate}
          />
        );
      case 'employees':
        return <EmployeesPage />;
      case 'settings':
        return <SettingsPage onSystemChanged={refreshOverview} />;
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
      activePath={activeSection.path}
      pageTitle={activeSection.label}
      overview={overview}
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
