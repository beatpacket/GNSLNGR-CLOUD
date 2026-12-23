import React, { useCallback, useState } from 'react';
import { ChevronDown, LogOut, Store, X } from 'lucide-react';
import {
  NAV_SECTIONS,
  type NavGroupId,
  type NavSectionDefinition,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';
import { ICON_STROKE } from '../ui/Primitives.tsx';
import { SECTION_ICONS } from './navIcons.ts';

const COLLAPSED_GROUPS_KEY = 'gunslinger_erp_sidebar_groups';

const GROUP_ORDER: NavGroupId[] = ['primary', 'operations', 'management', 'system'];

const GROUP_LABELS: Partial<Record<NavGroupId, string>> = {
  operations: 'Операции',
  management: 'Управление',
  system: 'Система',
};

type CollapsedGroupsMap = Partial<Record<NavGroupId, boolean>>;

function readCollapsedGroups(): CollapsedGroupsMap {
  try {
    const raw = localStorage.getItem(COLLAPSED_GROUPS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as CollapsedGroupsMap;
    }
  } catch {
    // Ignore storage read/parse errors
  }
  return {};
}

function getInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ER';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

interface SidebarProps {
  activePath: string;
  onNavigate: (path: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activePath,
  onNavigate,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const { user, hasPermission, logout } = useAuth();
  const [collapsedGroups, setCollapsedGroups] = useState<CollapsedGroupsMap>(
    readCollapsedGroups,
  );

  const toggleGroup = useCallback((groupId: NavGroupId) => {
    setCollapsedGroups((prev) => {
      const next: CollapsedGroupsMap = {
        ...prev,
        [groupId]: !prev[groupId],
      };
      try {
        localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  }, []);

  const canAccessPos =
    hasPermission('pos.operate') ||
    hasPermission('pos.fiscal.read') ||
    hasPermission('pos.kkt.manage') ||
    hasPermission('pos.fiscal.reconcile');

  const visibleSections = NAV_SECTIONS.filter(
    (section) => section.id !== 'pos' && hasPermission(section.permission),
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

  const isPosActive = activePath === '/pos' || activePath.startsWith('/pos/');
  const primaryRole = user?.roles[0]?.name ?? 'Сотрудник';

  const renderSidebarContent = (isMobileDrawer: boolean) => (
    <aside
      className={`w-[var(--sidebar-width)] h-full flex flex-col bg-[var(--bg-sidebar)] select-none shrink-0 ${
        isMobileDrawer ? 'border-r border-[var(--border-subtle)]' : ''
      }`}
    >
      <div className="h-[var(--topbar-height)] px-2.5 flex items-center justify-between shrink-0 md:mt-2">
        <button
          type="button"
          onClick={() => {
            onNavigate('/');
            onCloseMobile();
          }}
          className="px-2 h-7 rounded-[var(--radius-sm)] inline-flex items-center text-[14px] font-medium tracking-[-0.015em] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors duration-100 whitespace-nowrap cursor-pointer"
        >
          GUNSLINGER
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Закрыть меню"
          className="md:hidden h-[var(--control-height-sm)] w-[var(--control-height-sm)] inline-flex items-center justify-center rounded-[var(--radius-sm)] text-[var(--nav-icon)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors duration-100 cursor-pointer"
        >
          <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-2" aria-label="Основная навигация">
        {grouped.map((group, groupIndex) => {
          const isCollapsible = Boolean(group.label);
          const isCollapsed = isCollapsible && Boolean(collapsedGroups[group.groupId]);

          return (
            <div key={group.groupId} className={groupIndex === 0 ? '' : 'mt-4'}>
              {group.label && (
                <button
                  type="button"
                  onClick={() => toggleGroup(group.groupId)}
                  aria-expanded={!isCollapsed}
                  className="w-full h-6 px-2 mb-0.5 rounded-[var(--radius-sm)] flex items-center gap-1 text-left text-[11px] font-normal text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors duration-100 cursor-pointer"
                >
                  <span>{group.label}</span>
                  <ChevronDown
                    className={`w-3 h-3 shrink-0 transition-transform duration-100 ${
                      isCollapsed ? '-rotate-90' : ''
                    }`}
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />
                </button>
              )}

              {!isCollapsed && (
                <ul className="space-y-0.5">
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
                          className={`w-full h-[var(--nav-item-height)] px-2 rounded-[var(--radius-sm)] flex items-center gap-2.5 text-left text-[13px] whitespace-nowrap transition-colors duration-100 cursor-pointer ${
                            isActive
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                              : 'text-[var(--nav-item-text)] font-normal hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Icon
                            className={`w-[15px] h-[15px] shrink-0 transition-colors duration-100 ${
                              isActive
                                ? 'text-[var(--nav-icon-active)]'
                                : 'text-[var(--nav-icon)]'
                            }`}
                            strokeWidth={ICON_STROKE}
                          />
                          <span className="truncate">{section.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      {canAccessPos && (
        <div className="px-2.5 pt-2 pb-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              onNavigate('/pos');
              onCloseMobile();
            }}
            aria-current={isPosActive ? 'page' : undefined}
            className={`w-full h-10 px-3 rounded-[var(--radius-md)] border flex items-center justify-center gap-2 text-[13px] font-medium whitespace-nowrap transition-colors duration-100 cursor-pointer ${
              isPosActive
                ? 'bg-[var(--button-primary-bg)] text-[var(--button-primary-text)] border-transparent'
                : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] shadow-[var(--shadow-control)]'
            }`}
          >
            <Store
              className={`w-4 h-4 shrink-0 ${
                isPosActive ? '' : 'text-emerald-600 dark:text-emerald-400'
              }`}
              strokeWidth={ICON_STROKE}
            />
            <span>Касса</span>
          </button>
        </div>
      )}

      {user && (
        <div className="px-2.5 pb-2.5 pt-1 border-t border-[var(--border-hairline)] shrink-0">
          <div className="px-2 py-1.5 rounded-[var(--radius-sm)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div
                aria-hidden="true"
                className="w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--bg-active)] border border-[var(--border-subtle)] flex items-center justify-center text-[10px] font-medium text-[var(--text-primary)] shrink-0"
              >
                {getInitials(user.fullName)}
              </div>
              <div className="min-w-0 leading-tight">
                <div className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                  {user.fullName}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {primaryRole}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              title="Выйти из системы"
              aria-label="Выйти из системы"
              className="h-7 w-7 rounded-[var(--radius-sm)] inline-flex items-center justify-center text-[var(--nav-icon)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors duration-100 shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </button>
          </div>
        </div>
      )}
    </aside>
  );

  return (
    <>
      <div className="hidden md:flex h-full">{renderSidebarContent(false)}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-[var(--bg-backdrop)]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full shadow-[var(--shadow-popover)]">
            {renderSidebarContent(true)}
          </div>
        </div>
      )}
    </>
  );
}
