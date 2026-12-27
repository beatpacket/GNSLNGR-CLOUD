import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Check, CheckCheck, RefreshCw, X } from 'lucide-react';
import type { NotificationItemDto, NotificationsListResponse } from '../../../shared/dashboard.ts';
import { apiClient } from '../services/api.ts';
import { Button, ICON_STROKE, PageHeader } from '../components/ui/Primitives.tsx';

type NotifFilter = 'all' | 'unread' | 'critical';

interface NotificationsPageProps {
  onNavigate: (path: string) => void;
}

export function NotificationsPage({ onNavigate }: NotificationsPageProps) {
  const [filter, setFilter] = useState<NotifFilter>('all');
  const [data, setData] = useState<NotificationsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getNotifications({ filter, limit: 120 });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить уведомления');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleMarkRead = async (item: NotificationItemDto) => {
    try {
      await apiClient.markNotificationRead(item.notificationKey);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось отметить прочитанным');
    }
  };

  const handleDismiss = async (item: NotificationItemDto) => {
    try {
      await apiClient.dismissNotification(item.notificationKey);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось скрыть уведомление');
    }
  };

  const handleReadAll = async () => {
    setBusy(true);
    try {
      await apiClient.markAllNotificationsRead();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось отметить все прочитанными');
    } finally {
      setBusy(false);
    }
  };

  const handleOpen = async (item: NotificationItemDto) => {
    if (item.state === 'new') {
      try {
        await apiClient.markNotificationRead(item.notificationKey);
      } catch {
        // navigate even if state mark fails
      }
    }
    onNavigate(item.targetPath);
  };

  return (
    <div className="space-y-5 pb-8 max-w-4xl">
      <PageHeader
        title="Уведомления"
        description="Персональные уведомления по доступным вам разделам ERP. Отметка о прочтении не изменяет статус документа-источника."
        action={
          <div className="flex items-center gap-2">
            {(data?.unreadCount ?? 0) > 0 && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleReadAll()}>
                <CheckCheck className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                <span>Прочитать все</span>
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        }
      />

      <div className="flex items-center gap-1 border-b border-[var(--divider)]">
        {(
          [
            { id: 'all', label: 'Все', count: data?.totalCount },
            { id: 'unread', label: 'Непрочитанные', count: data?.unreadCount },
            { id: 'critical', label: 'Критичные', count: data?.criticalCount },
          ] as const
        ).map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3.5 py-2 text-[13px] border-b-2 -mb-px transition-colors cursor-pointer ${
                active
                  ? 'border-[#17191d] dark:border-[#eef0f3] text-[var(--text-primary)] font-medium'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {tab.label}
              {tab.count !== undefined && (
                <span className="ml-1.5 text-[11.5px] text-[var(--text-muted)] tabular-nums">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-[10px] border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/25 px-4 py-2.5 text-[12.5px] text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden divide-y divide-[var(--divider)]">
        {loading && !data ? (
          <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
            Загрузка уведомлений…
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
            Уведомлений в этой категории нет.
          </div>
        ) : (
          data.items.map((item) => {
            const isUnread = item.state === 'new';
            return (
              <div
                key={item.notificationKey}
                className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  isUnread ? '' : 'opacity-70'
                }`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        item.severity === 'critical'
                          ? 'bg-rose-500'
                          : item.severity === 'warning'
                            ? 'bg-amber-500'
                            : isUnread
                              ? 'bg-sky-500'
                              : 'bg-[#c5cbd3] dark:bg-[#49505c]'
                      }`}
                    />
                    <span>{item.categoryLabel}</span>
                    <span className="tabular-nums">
                      {item.dateLabel}, {item.clockTime}
                    </span>
                  </div>
                  <div
                    className={`text-[13px] ${
                      isUnread
                        ? 'font-medium text-[var(--text-primary)]'
                        : 'font-normal text-[var(--text-secondary)]'
                    }`}
                  >
                    {item.title}
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)]">{item.detail}</p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isUnread && (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Отметить прочитанным"
                      onClick={() => void handleMarkRead(item)}
                    >
                      <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Скрыть"
                    onClick={() => void handleDismiss(item)}
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => void handleOpen(item)}>
                    <span>Открыть</span>
                    <ArrowRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
