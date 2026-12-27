import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCheck,
  Menu,
  Moon,
  Sun,
} from 'lucide-react';
import type { NavSectionId } from '../../../../shared/index.ts';
import type { NotificationItemDto } from '../../../../shared/dashboard.ts';
import { useTheme } from '../../app/ThemeContext.tsx';
import { apiClient } from '../../services/api.ts';
import { Button, ICON_STROKE } from '../ui/Primitives.tsx';
import { SECTION_ICONS } from './navIcons.ts';

interface TopBarProps {
  sectionId: NavSectionId;
  title: string;
  onOpenMobileMenu: () => void;
  onNavigate?: (path: string) => void;
}

export function TopBar({ sectionId, title, onOpenMobileMenu, onNavigate }: TopBarProps) {
  const { theme, toggleTheme } = useTheme();
  const SectionIcon = SECTION_ICONS[sectionId];
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItemDto[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const notifRef = useRef<HTMLDivElement | null>(null);

  const loadUnreadCount = useCallback(async () => {
    try {
      const res = await apiClient.getUnreadNotificationsCount();
      setUnreadCount(res.unreadCount);
    } catch {
      // keep silent when offline or unauthenticated
    }
  }, []);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.getNotifications({ filter: 'all', limit: 20 });
      setNotifications(res.items);
      setUnreadCount(res.unreadCount);
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUnreadCount();
  }, [loadUnreadCount]);

  useEffect(() => {
    if (notifOpen) {
      void loadNotifications();
    }
  }, [notifOpen, loadNotifications]);

  useEffect(() => {
    if (!notifOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [notifOpen]);

  const markAllRead = async () => {
    try {
      await apiClient.markAllNotificationsRead();
      await loadNotifications();
    } catch {
      // ignore
    }
  };

  const handleOpenNotification = async (item: NotificationItemDto) => {
    if (item.state === 'new') {
      try {
        await apiClient.markNotificationRead(item.notificationKey);
        setNotifications((prev) =>
          prev.map((n) =>
            n.notificationKey === item.notificationKey ? { ...n, state: 'read' } : n,
          ),
        );
        setUnreadCount((c) => Math.max(0, c - 1));
      } catch {
        // navigate even if state update fails
      }
    }
    setNotifOpen(false);
    if (onNavigate) onNavigate(item.targetPath);
  };

  return (
    <header className="h-[var(--topbar-height)] px-4 md:px-6 flex items-center justify-between gap-4 border-b border-[var(--divider)] bg-[var(--bg-canvas)] shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenMobileMenu}
          aria-label="Открыть навигацию"
          className="md:hidden w-[var(--control-height-sm)] px-0"
        >
          <Menu className="w-4 h-4" strokeWidth={ICON_STROKE} />
        </Button>
        <SectionIcon
          className="w-[15px] h-[15px] text-[var(--nav-icon)] shrink-0"
          strokeWidth={ICON_STROKE}
        />
        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
          {title}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <div className="relative" ref={notifRef}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setNotifOpen((prev) => !prev)}
            aria-label="Уведомления"
            aria-expanded={notifOpen}
            className="relative px-2"
          >
            <Bell className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            <span className="hidden sm:inline">Уведомления</span>
            {unreadCount > 0 && (
              <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums">
                {unreadCount}
              </span>
            )}
          </Button>

          {notifOpen && (
            <div className="absolute right-0 mt-1.5 w-[320px] sm:w-[360px] z-50 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden">
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 border-b border-[var(--divider)]">
                <div className="text-[12px] font-medium text-[var(--text-primary)]">
                  Уведомления
                </div>
                <div className="flex items-center gap-2.5">
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void markAllRead()}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <CheckCheck className="w-3 h-3" strokeWidth={ICON_STROKE} />
                      <span>Прочитать все</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-[320px] overflow-y-auto divide-y divide-[var(--divider)]">
                {loading && notifications.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[11.5px] text-[var(--text-muted)]">
                    Загрузка…
                  </div>
                ) : notifications.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[11.5px] text-[var(--text-muted)]">
                    Новых уведомлений нет
                  </div>
                ) : (
                  notifications.map((item) => {
                    const isUnread = item.state === 'new';
                    return (
                      <button
                        key={item.notificationKey}
                        type="button"
                        onClick={() => void handleOpenNotification(item)}
                        className={`w-full text-left px-3.5 py-2.5 flex items-start gap-2.5 hover:bg-[var(--bg-hover-subtle)] transition-colors cursor-pointer ${
                          isUnread ? '' : 'opacity-65'
                        }`}
                      >
                        <span
                          className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                            item.severity === 'critical'
                              ? 'bg-rose-500'
                              : item.severity === 'warning'
                                ? 'bg-amber-500'
                                : isUnread
                                  ? 'bg-sky-500'
                                  : 'bg-[#c5cbd3] dark:bg-[#49505c]'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <span
                              className={`text-[12px] truncate ${
                                isUnread
                                  ? 'font-medium text-[var(--text-primary)]'
                                  : 'font-normal text-[var(--text-secondary)]'
                              }`}
                            >
                              {item.title}
                            </span>
                            <span className="text-[10px] text-[var(--text-muted)] shrink-0 tabular-nums">
                              {item.clockTime}
                            </span>
                          </div>
                          <p className="text-[11px] text-[var(--text-secondary)] truncate">
                            {item.detail}
                          </p>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {onNavigate && (
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen(false);
                    onNavigate('/notifications');
                  }}
                  className="w-full px-3.5 py-2 border-t border-[var(--divider)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover-subtle)] transition-colors cursor-pointer"
                >
                  Все уведомления →
                </button>
              )}
            </div>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={toggleTheme}
          title={theme === 'light' ? 'Переключить на тёмную тему' : 'Переключить на светлую тему'}
        >
          {theme === 'light' ? (
            <>
              <Moon className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span className="hidden sm:inline">Тёмная</span>
            </>
          ) : (
            <>
              <Sun className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span className="hidden sm:inline">Светлая</span>
            </>
          )}
        </Button>
      </div>
    </header>
  );
}
