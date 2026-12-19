import React, { useCallback, useEffect, useState } from 'react';
import type {
  CatalogCategoryOption,
  InventoryWarehouseOption,
} from '../../../shared/index.ts';
import { useAuth } from '../app/AuthContext.tsx';
import { PageHeader } from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';
import {
  ANALYTICS_TABS,
  type AnalyticsTabId,
  canAccessRoutePath,
} from './analytics/analyticsFormatters.ts';
import { AssortmentTab } from './analytics/AssortmentTab.tsx';
import { DemandBasketTab } from './analytics/DemandBasketTab.tsx';
import { EconomicsRfmTab } from './analytics/EconomicsRfmTab.tsx';
import { ForecastsTab } from './analytics/ForecastsTab.tsx';
import { InventoryHealthTab } from './analytics/InventoryHealthTab.tsx';
import { MarginTab } from './analytics/MarginTab.tsx';
import { MethodologyTab } from './analytics/MethodologyTab.tsx';
import { MissedDemandAnalyticsTab } from './analytics/MissedDemandAnalyticsTab.tsx';
import { OverviewTab } from './analytics/OverviewTab.tsx';
import { ProductBreakdownDrawer } from './analytics/ProductBreakdownDrawer.tsx';
import { RecommendationsTab } from './analytics/RecommendationsTab.tsx';
import { SalesTab } from './analytics/SalesTab.tsx';

function parseTabFromUrl(): AnalyticsTabId {
  try {
    const raw = new URLSearchParams(window.location.search).get('tab')?.trim();
    if (raw && ANALYTICS_TABS.some((t) => t.id === raw)) {
      return raw as AnalyticsTabId;
    }
  } catch {
    // ignore malformed URL
  }
  return 'overview';
}

function parseSelectedProductFromUrl(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('product')?.trim();
    if (raw && /^[0-9a-f-]{36}$/i.test(raw)) {
      return raw;
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

interface AnalyticsPageProps {
  onNavigate: (path: string) => void;
}

export function AnalyticsPage({ onNavigate }: AnalyticsPageProps) {
  const { user, hasPermission } = useAuth();
  const isOwnerOrAdmin = Boolean(
    user?.roles.some((r) => r.code === 'owner' || r.code === 'admin'),
  );
  const canViewProducts = hasPermission('products.read');
  const canViewInventory = hasPermission('inventory.read');
  const canViewCustomers = hasPermission('customers.read');
  const canViewSales = hasPermission('sales.read');
  const canViewPurchases = hasPermission('purchases.read');
  const canViewDocuments = hasPermission('documents.read');

  const [activeTab, setActiveTab] = useState<AnalyticsTabId>(() => parseTabFromUrl());
  const [selectedProductId, setSelectedProductId] = useState<string | null>(() =>
    parseSelectedProductFromUrl(),
  );
  const [categories, setCategories] = useState<CatalogCategoryOption[]>([]);
  const [warehouses, setWarehouses] = useState<InventoryWarehouseOption[]>([]);

  useEffect(() => {
    const onPopState = () => {
      setActiveTab(parseTabFromUrl());
      setSelectedProductId(parseSelectedProductFromUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      canViewProducts ? apiClient.getCatalogFilters().catch(() => null) : Promise.resolve(null),
      canViewInventory ? apiClient.getInventorySummary().catch(() => null) : Promise.resolve(null),
    ]).then(([catRes, invRes]) => {
      if (cancelled) return;
      if (catRes) setCategories(catRes.categories);
      if (invRes) setWarehouses(invRes.warehouses);
    });
    return () => {
      cancelled = true;
    };
  }, [canViewProducts, canViewInventory]);

  const handleSelectTab = useCallback((nextTab: AnalyticsTabId) => {
    setActiveTab(nextTab);
    try {
      const search = new URLSearchParams(window.location.search);
      search.set('tab', nextTab);
      const qs = search.toString();
      const target = `/analytics${qs ? `?${qs}` : ''}`;
      if (`${window.location.pathname}${window.location.search}` !== target) {
        window.history.pushState({}, '', target);
      }
    } catch {
      // ignore
    }
  }, []);

  const canAccessPath = useCallback(
    (path: string | null | undefined) => canAccessRoutePath(path, hasPermission),
    [hasPermission],
  );

  const handleNavigate = useCallback(
    (path: string) => {
      if (path.startsWith('/analytics')) {
        try {
          const qIdx = path.indexOf('?');
          const tab = qIdx >= 0 ? new URLSearchParams(path.slice(qIdx)).get('tab')?.trim() : null;
          if (tab && ANALYTICS_TABS.some((t) => t.id === tab)) {
            handleSelectTab(tab as AnalyticsTabId);
            return;
          }
        } catch {
          // fallback to router navigation
        }
      }
      onNavigate(path);
    },
    [handleSelectTab, onNavigate],
  );

  const activeTabMeta =
    ANALYTICS_TABS.find((t) => t.id === activeTab) ?? ANALYTICS_TABS[0];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Аналитика"
        description={activeTabMeta.description}
      />

      <nav
        role="tablist"
        aria-label="Разделы аналитики"
        className="flex items-center justify-between gap-2 border-b border-[var(--divider)] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {ANALYTICS_TABS.map((tab) => {
          const active = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleSelectTab(tab.id)}
              className={`relative pb-2.5 pt-1 px-1.5 text-[12.5px] whitespace-nowrap shrink-0 transition-colors duration-100 cursor-pointer ${
                active
                  ? 'text-[var(--text-primary)] font-medium after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      {activeTab === 'overview' && (
        <OverviewTab
          onSelectTab={handleSelectTab}
          onNavigate={onNavigate}
          canViewInventory={canViewInventory}
          canViewSales={canViewSales}
        />
      )}
      {activeTab === 'sales' && (
        <SalesTab
          warehouses={warehouses}
          canViewSales={canViewSales}
          onNavigate={onNavigate}
        />
      )}
      {activeTab === 'assortment' && (
        <AssortmentTab
          categories={categories}
          isOwnerOrAdmin={isOwnerOrAdmin}
          onOpenProduct={setSelectedProductId}
        />
      )}
      {activeTab === 'demand-basket' && (
        <DemandBasketTab onOpenProduct={setSelectedProductId} />
      )}
      {activeTab === 'inventory-health' && (
        <InventoryHealthTab
          categories={categories}
          warehouses={warehouses}
          canViewInventory={canViewInventory}
          onOpenProduct={setSelectedProductId}
          onNavigate={handleNavigate}
        />
      )}
      {activeTab === 'margin' && (
        <MarginTab
          categories={categories}
          canViewSales={canViewSales}
          canViewPurchases={canViewPurchases}
          onOpenProduct={setSelectedProductId}
          onNavigate={handleNavigate}
        />
      )}
      {activeTab === 'economics-rfm' && (
        <EconomicsRfmTab canViewCustomers={canViewCustomers} onNavigate={handleNavigate} />
      )}
      {activeTab === 'forecasts' && (
        <ForecastsTab
          categories={categories}
          isOwnerOrAdmin={isOwnerOrAdmin}
          onOpenProduct={setSelectedProductId}
        />
      )}
      {activeTab === 'recommendations' && (
        <RecommendationsTab
          categories={categories}
          isOwnerOrAdmin={isOwnerOrAdmin}
          canViewInventory={canViewInventory}
          onOpenProduct={setSelectedProductId}
          onSelectTab={handleSelectTab}
          onNavigate={handleNavigate}
        />
      )}
      {activeTab === 'missed-demand' && (
        <MissedDemandAnalyticsTab
          canViewSales={canViewSales}
          onOpenProduct={setSelectedProductId}
          onNavigate={handleNavigate}
        />
      )}
      {activeTab === 'methodology' && (
        <MethodologyTab
          isOwnerOrAdmin={isOwnerOrAdmin}
          canAccessPath={canAccessPath}
          onNavigate={handleNavigate}
        />
      )}

      <ProductBreakdownDrawer
        productId={selectedProductId}
        onClose={() => setSelectedProductId(null)}
        onSelectProduct={setSelectedProductId}
        onNavigate={(path) => {
          setSelectedProductId(null);
          onNavigate(path);
        }}
        isOwnerOrAdmin={isOwnerOrAdmin}
        canViewProducts={canViewProducts}
        canViewInventory={canViewInventory}
        canViewDocuments={canViewDocuments}
        canViewSales={canViewSales}
        canViewPurchases={canViewPurchases}
      />
    </div>
  );
}
