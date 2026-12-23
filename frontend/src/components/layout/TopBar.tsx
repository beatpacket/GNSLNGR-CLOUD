import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCheck,
  Globe,
  Menu,
  Moon,
  Package,
  ShoppingBag,
  Sun,
  Truck,
} from 'lucide-react';
import type { NavSectionId } from '../../../../shared/index.ts';
import { useTheme } from '../../app/ThemeContext.tsx';
import { Button, ICON_STROKE } from '../ui/Primitives.tsx';
import { SECTION_ICONS } from './navIcons.ts';

interface TopBarProps {
  sectionId: NavSectionId;
  title: string;
  onOpenMobileMenu: () => void;
  onNavigate?: (path: string) => void;
}

interface DemoNotification {
  id: string;
  title: string;
  meta: string;
  time: string;
  path: string;
  read: boolean;
  icon: React.ReactNode;
}

const INITIAL_NOTIFICATIONS: DemoNotification[] = [
  {
    id: 'n-1',
    title: 'Новый заказ с сайта №1042',
    meta: 'Сумма 55 000 ₽ · ожидает сборки',
    time: '5 мин назад',
    path: '/site',
    read: false,
    icon: <Globe className="w-3.5 h-3.5 text-violet-500" strokeWidth={ICON_STROKE} />,
  },
  {
    id: 'n-2',
    title: 'Поставка от поставщика в пути',
    meta: 'Приход на 285 000 ₽ · ожидается сегодня',
    time: '32 мин назад',
    path: '/purchases',
    read: false,
    icon: <Truck className="w-3.5 h-3.5 text-amber-500" strokeWidth={ICON_STROKE} />,
  },
  {
    id: 'n-3',
    title: 'Зафиксирован пересорт по складу',
    meta: 'Винтовка PCP · расхождение −1 шт.',
    time: '2 ч назад',
    path: '/inventory',
    read: false,
    icon: <Package className="w-3.5 h-3.5 text-rose-500" strokeWidth={ICON_STROKE} />,
  },
  {
    id: 'n-4',
    title: 'Предоплата по клиентскому заказу',
    meta: 'Внесено 2 500 ₽ из 60 000 ₽',
    time: 'Сегодня, 10:15',
    path: '/orders',
    read: true,
    icon: <ShoppingBag className="w-3.5 h-3.5 text-emerald-500" strokeWidth={ICON_STROKE} />,
  },
];

export function TopBar({ sectionId, title, onOpenMobileMenu, onNavigate }: TopBarProps) {
  const { theme, toggleTheme } = useTheme();
  const SectionIcon = SECTION_ICONS[sectionId];
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<DemoNotification[]>(INITIAL_NOTIFICATIONS);
  const notifRef = useRef<HTMLDivElement | null>(null);

  const unreadCount = notifications.filter((n) => !n.read).length;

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

  const markAllRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const handleOpenNotification = (item: DemoNotification) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === item.id ? { ...n, read: true } : n)),
    );
    setNotifOpen(false);
    if (onNavigate) onNavigate(item.path);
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
                  Уведомления{' '}
                  <span className="text-[var(--text-muted)] font-normal">
                    · демо-макет
                  </span>
                </div>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={markAllRead}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <CheckCheck className="w-3 h-3" strokeWidth={ICON_STROKE} />
                    <span>Прочитать все</span>
                  </button>
                )}
              </div>

              <div className="max-h-[320px] overflow-y-auto divide-y divide-[var(--divider)]">
                {notifications.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleOpenNotification(item)}
                    className={`w-full text-left px-3.5 py-2.5 flex items-start gap-2.5 hover:bg-[var(--bg-hover-subtle)] transition-colors cursor-pointer ${
                      item.read ? 'opacity-65' : ''
                    }`}
                  >
                    <span className="mt-0.5 shrink-0" aria-hidden="true">
                      {item.icon}
                    </span>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={`text-[12px] truncate ${
                            item.read
                              ? 'font-normal text-[var(--text-secondary)]'
                              : 'font-medium text-[var(--text-primary)]'
                          }`}
                        >
                          {item.title}
                        </span>
                        <span className="text-[10px] text-[var(--text-muted)] shrink-0 tabular-nums">
                          {item.time}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] truncate">
                        {item.meta}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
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
