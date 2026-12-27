import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, CornerDownRight, RefreshCw, RotateCcw, Search } from 'lucide-react';
import type {
  DashboardEventBucket,
  DashboardEventCategoryId,
  DashboardEventDto,
  DashboardEventSeverity,
  DashboardEventsResponse,
} from '../../../shared/dashboard.ts';
import { useAuth } from '../app/AuthContext.tsx';
import { apiClient } from '../services/api.ts';
import { Button, ICON_STROKE, PageHeader } from '../components/ui/Primitives.tsx';

const BUCKET_TABS: { id: DashboardEventBucket; label: string }[] = [
  { id: 'active', label: 'Активные' },
  { id: 'overdue', label: 'Просроченные' },
  { id: 'completed', label: 'Завершённые' },
  { id: 'all', label: 'Все' },
];

const CATEGORY_OPTIONS: { id: '' | DashboardEventCategoryId; label: string }[] = [
  { id: '', label: 'Все разделы' },
  { id: 'purchases', label: 'Закупки' },
  { id: 'sales', label: 'Продажи' },
  { id: 'returns', label: 'Возвраты' },
  { id: 'inventory', label: 'Склад' },
  { id: 'pos', label: 'Касса / ККТ' },
  { id: 'finance', label: 'Финансы' },
  { id: 'missed_demand', label: 'Упущенный спрос' },
  { id: 'catalog', label: 'Каталог' },
  { id: 'audit', label: 'Аудит' },
];

const SEVERITY_OPTIONS: { id: '' | DashboardEventSeverity; label: string }[] = [
  { id: '', label: 'Любая важность' },
  { id: 'critical', label: 'Критичные' },
  { id: 'warning', label: 'Внимание' },
  { id: 'info', label: 'Информация' },
];

function readInitialBucket(): DashboardEventBucket {
  try {
    const raw = new URLSearchParams(window.location.search).get('bucket');
    if (raw === 'active' || raw === 'overdue' || raw === 'completed' || raw === 'all') return raw;
  } catch {
    // ignore
  }
  return 'active';
}

interface EventsPageProps {
  onNavigate: (path: string) => void;
}

export function EventsPage({ onNavigate }: EventsPageProps) {
  const { hasPermission } = useAuth();
  const canAudit = hasPermission('audit.read') || hasPermission('settings.read');

  const [bucket, setBucket] = useState<DashboardEventBucket>(readInitialBucket);
  const [category, setCategory] = useState<'' | DashboardEventCategoryId>('');
  const [severity, setSeverity] = useState<'' | DashboardEventSeverity>('');
  const [grouped, setGrouped] = useState(true);
  const [includeAudit, setIncludeAudit] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [data, setData] = useState<DashboardEventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getDashboardEvents({
        bucket,
        category: category || undefined,
        severity: severity || undefined,
        search: search || undefined,
        from: dateFrom || undefined,
        to: dateTo || undefined,
        grouped,
        includeAudit: canAudit && includeAudit,
        limit: 100,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить журнал событий');
    } finally {
      setLoading(false);
    }
  }, [bucket, category, severity, search, dateFrom, dateTo, grouped, canAudit, includeAudit]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDefer = async (ev: DashboardEventDto) => {
    setBusyKey(ev.eventKey);
    try {
      await apiClient.deferDashboardEventTomorrow(ev.eventKey);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось перенести напоминание');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearDefer = async (ev: DashboardEventDto) => {
    setBusyKey(ev.eventKey);
    try {
      await apiClient.clearDashboardEventDefer(ev.eventKey);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось снять отложение');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-5 pb-8">
      <PageHeader
        title="Журнал событий"
        description="Оперативные события из всех доступных разделов ERP. Просмотр не изменяет статус документов; перенос на завтра — личное напоминание."
        action={
          <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={ICON_STROKE} />
            <span>Обновить</span>
          </Button>
        }
      />

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--divider)]">
        {BUCKET_TABS.map((t) => {
          const active = bucket === t.id;
          const count = data?.counts[t.id] ?? 0;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setBucket(t.id)}
              className={`px-3.5 py-2 text-[13px] border-b-2 -mb-px transition-colors cursor-pointer ${
                active
                  ? 'border-[#17191d] dark:border-[#eef0f3] text-[var(--text-primary)] font-medium'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.label}{' '}
              <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums ml-1">
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative lg:col-span-2">
          <Search
            className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2"
            strokeWidth={ICON_STROKE}
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Поиск по заголовку, описанию, сотруднику…"
            className="w-full h-9 pl-8 pr-3 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[12.5px] text-[var(--text-primary)]"
          />
        </div>
        <select
          value={category}
          onChange={(e) => {
            const next = e.target.value as '' | DashboardEventCategoryId;
            setCategory(next);
            if (next === 'audit' && canAudit) setIncludeAudit(true);
          }}
          className="h-9 px-2.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[12.5px] text-[var(--text-primary)]"
        >
          {CATEGORY_OPTIONS.filter((opt) => opt.id !== 'audit' || canAudit).map((opt) => (
            <option key={opt.id || 'all'} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          value={severity}
          onChange={(e) => setSeverity(e.target.value as '' | DashboardEventSeverity)}
          className="h-9 px-2.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[12.5px] text-[var(--text-primary)]"
        >
          {SEVERITY_OPTIONS.map((opt) => (
            <option key={opt.id || 'all'} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-1.5">
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="flex-1 min-w-0 h-9 px-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11.5px] text-[var(--text-primary)]"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="flex-1 min-w-0 h-9 px-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11.5px] text-[var(--text-primary)]"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--text-secondary)]">
        <label className="inline-flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={grouped}
            onChange={(e) => setGrouped(e.target.checked)}
            className="rounded border-[var(--border-subtle)]"
          />
          <span>Группировать массовые расхождения</span>
        </label>
        {canAudit && (
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeAudit}
              onChange={(e) => {
                const checked = e.target.checked;
                setIncludeAudit(checked);
                if (!checked && category === 'audit') setCategory('');
              }}
              className="rounded border-[var(--border-subtle)]"
            />
            <span>Показать технический аудит</span>
          </label>
        )}
      </div>

      {error && (
        <div className="rounded-[10px] border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/25 px-4 py-2.5 text-[12.5px] text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden divide-y divide-[var(--divider)]">
        {loading && !data ? (
          <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
            Загрузка событий…
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
            По выбранным фильтрам событий нет.
          </div>
        ) : (
          data.items.map((ev) => (
            <div
              key={ev.eventKey}
              className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                ev.overdue ? 'bg-rose-50/50 dark:bg-rose-950/15' : ''
              }`}
            >
              <div className="min-w-0 space-y-0.5 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      ev.completed
                        ? 'bg-emerald-500'
                        : ev.overdue
                          ? 'bg-rose-500'
                          : ev.severity === 'critical'
                            ? 'bg-rose-500'
                            : ev.severity === 'warning'
                              ? 'bg-amber-500'
                              : 'bg-sky-500'
                    }`}
                  />
                  <span className="text-[11px] font-medium text-[var(--text-muted)]">
                    {ev.categoryLabel}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {ev.dateLabel}, {ev.clockTime}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    · {ev.statusLabel}
                  </span>
                  {ev.deferredUntilDate && (
                    <span className="text-[11px] text-amber-600 dark:text-amber-400">
                      · отложено до {ev.deferredUntilDate}
                    </span>
                  )}
                </div>
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  {ev.title}{' '}
                  {ev.valueLabel && (
                    <span className="text-[12.5px] font-semibold tabular-nums text-[var(--text-secondary)] ml-1.5">
                      {ev.valueLabel}
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-[var(--text-secondary)]">{ev.detail}</p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {!ev.completed && !ev.deferredUntilDate && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busyKey === ev.eventKey}
                    onClick={() => void handleDefer(ev)}
                    title="Перенести личное напоминание на завтра"
                  >
                    <CornerDownRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    <span>На завтра</span>
                  </Button>
                )}
                {ev.deferredUntilDate && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busyKey === ev.eventKey}
                    onClick={() => void handleClearDefer(ev)}
                    title="Снять отложение"
                  >
                    <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    <span>Вернуть</span>
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => onNavigate(ev.targetPath)}>
                  <span>Открыть</span>
                  <ArrowRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
