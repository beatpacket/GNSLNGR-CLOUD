import React from 'react';
import {
  BarChart2,
  Boxes,
  FileText,
  Home,
  Package,
  Plug,
  Receipt,
  Settings,
  ShoppingBag,
  Truck,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  APP_VERSION,
  NAV_SECTIONS,
  type NavGroupId,
  type NavSectionDefinition,
  type NavSectionId,
  type SystemOverviewResponse,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';

const SECTION_ICONS: Record<NavSectionId, React.ComponentType<{ className?: string; strokeWidth?: number }>> = {
  home: Home,
  products: Package,
  inventory: Boxes,
  purchases: ShoppingBag,
  sales: Receipt,
  customers: Users,
  suppliers: Truck,
  finance: Wallet,
  analytics: BarChart2,
  documents: FileText,
  employees: UserCheck,
  integrations: Plug,
  settings: Settings,
};

const GROUP_ORDER: NavGroupId[] = ['primary', 'operations', 'management', 'system'];

const GROUP_LABELS: Partial<Record<NavGroupId, string>> = {
  operations: 'Операции',
  management: 'Управление',
  system: 'Система',
};

interface SidebarProps {
  activePath: string;
  onNavigate: (path: string) => void;
  overview: SystemOverviewResponse | null;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activePath,
  onNavigate,
  overview,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const { hasPermission } = useAuth();

  const visibleSections = NAV_SECTIONS.filter((section) =>
    hasPermission(section.permission),
  );

  const grouped = GROUP_ORDER.map((groupId) => ({
    groupId,
    label: GROUP_LABELS[groupId],
    items: visibleSections.filter((s) => s.group === groupId),
  })).filter((g) => g.items.length > 0);

  const handleClick = (section: NavSectionDefinition) => {
    onNavigate(section.path);
    onCloseMobile();
  };

  const sidebarContent = (
    <aside className="w-56 h-full flex flex-col bg-[var(--bg-sidebar)] border-r border-[var(--divider)] select-none shrink-0">
      <div className="h-11 px-3 flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={() => {
            onNavigate('/');
            onCloseMobile();
          }}
          className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)] whitespace-nowrap cursor-pointer"
        >
          GUNSLINGER
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Закрыть меню"
          className="md:hidden h-7 w-7 inline-flex items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" strokeWidth={1.6} />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-1.5" aria-label="Основная навигация">
        {grouped.map((group, groupIndex) => (
          <div key={group.groupId} className={groupIndex === 0 ? '' : 'mt-4'}>
            {group.label && (
              <div className="px-2 pb-1 text-[11px] font-normal text-[var(--text-muted)]">
                {group.label}
              </div>
            )}
            <ul className="space-y-[2px]">
              {group.items.map((section) => {
                const Icon = SECTION_ICONS[section.id];
                const isActive =
                  section.path === '/'
                    ? activePath === '/'
                    : activePath === section.path ||
                      activePath.startsWith(`${section.path}/`);

                return (
                  <li key={section.id}>
                    <button
                      type="button"
                      onClick={() => handleClick(section)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`w-full h-7 px-2 rounded-[5px] flex items-center gap-2 text-left text-[13px] transition-colors duration-100 cursor-pointer ${
                        isActive
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] font-normal hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Icon
                        className={`w-[15px] h-[15px] shrink-0 ${
                          isActive
                            ? 'text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)]'
                        }`}
                        strokeWidth={1.6}
                      />
                      <span className="truncate">{section.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="px-3 py-2.5 border-t border-[var(--divider)] space-y-0.5 shrink-0">
        <div className="text-[11px] text-[var(--text-secondary)] truncate tabular-nums">
          {overview
            ? `БД: ${overview.database.connected ? 'активна' : 'ошибка'} · Worker: ${
                overview.worker.status === 'online' ? 'онлайн' : 'офлайн'
              }`
            : 'Проверка состояния...'}
        </div>
        <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
          GUNSLINGER ERP · v{APP_VERSION}
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:flex h-full">{sidebarContent}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/35"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}
