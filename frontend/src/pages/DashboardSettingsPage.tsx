import React, { useCallback, useEffect, useState } from 'react';
import { Lock, RotateCcw, Save } from 'lucide-react';
import {
  DASHBOARD_METRIC_OPTIONS,
  WIDGET_GROUP_LABELS,
  WIDGET_REGISTRY,
  type DashboardSalesMetric,
  type DashboardSettingsResponse,
  type DashboardWidgetGroup,
  type DashboardWidgetId,
  type QuickActionId,
} from '../../../shared/dashboard.ts';
import { apiClient } from '../services/api.ts';
import { Button, ICON_STROKE, PageHeader } from '../components/ui/Primitives.tsx';

const GROUP_ORDER: DashboardWidgetGroup[] = [
  'sales',
  'cash',
  'kpi',
  'analytics',
  'actions',
  'events',
  'header',
];

const QUICK_ACTION_LABELS: { id: QuickActionId; label: string }[] = [
  { id: 'sale', label: 'Добавление продажи' },
  { id: 'create-product', label: 'Создание товара' },
  { id: 'receive', label: 'Приёмка товара' },
  { id: 'write-off', label: 'Списание для нужд' },
  { id: 'return', label: 'Оформление возврата' },
  { id: 'missed-demand', label: 'Упущенный спрос' },
];

export function DashboardSettingsPage() {
  const [settings, setSettings] = useState<DashboardSettingsResponse | null>(null);
  const [draftUserMap, setDraftUserMap] = useState<Partial<Record<DashboardWidgetId, boolean>>>({});
  const [draftOrgMap, setDraftOrgMap] = useState<Partial<Record<DashboardWidgetId, boolean>>>({});
  const [draftHiddenActions, setDraftHiddenActions] = useState<Set<QuickActionId>>(new Set());
  const [draftHiddenMetrics, setDraftHiddenMetrics] = useState<Set<DashboardSalesMetric>>(new Set());
  const [draftMaxCategories, setDraftMaxCategories] = useState<number>(10);
  const [draftIncludeTests, setDraftIncludeTests] = useState<boolean>(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingOrg, setSavingOrg] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getDashboardSettings();
      setSettings(data);
      setDraftUserMap(data.userConfig ?? {});
      setDraftOrgMap(data.orgConfig ?? {});
      setDraftHiddenActions(new Set(data.preferences.hiddenQuickActions ?? []));
      setDraftHiddenMetrics(new Set(data.preferences.hiddenMetrics ?? []));
      setDraftMaxCategories(data.preferences.maxCategories ?? 10);
      setDraftIncludeTests(data.preferences.includePreCutoverTests ?? true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить настройки дашборда');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const getEffectiveChecked = (id: DashboardWidgetId): boolean => {
    const def = WIDGET_REGISTRY.find((w) => w.id === id);
    const rbacOk = settings?.rbacAllowed[id] ?? false;
    if (!rbacOk) return false;
    return draftUserMap[id] ?? draftOrgMap[id] ?? def?.systemDefault ?? true;
  };

  const toggleUserWidget = (id: DashboardWidgetId) => {
    if (!settings?.rbacAllowed[id]) return;
    const current = getEffectiveChecked(id);
    setDraftUserMap((prev) => ({ ...prev, [id]: !current }));
    setNotice(null);
  };

  const toggleOrgWidget = (id: DashboardWidgetId) => {
    const def = WIDGET_REGISTRY.find((w) => w.id === id);
    const current = draftOrgMap[id] ?? def?.systemDefault ?? true;
    setDraftOrgMap((prev) => ({ ...prev, [id]: !current }));
    setNotice(null);
  };

  const toggleQuickAction = (id: QuickActionId) => {
    setDraftHiddenActions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setNotice(null);
  };

  const toggleMetric = (id: DashboardSalesMetric) => {
    setDraftHiddenMetrics((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setNotice(null);
  };

  const handleSavePersonal = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiClient.patchDashboardSettings({
        widgetVisibility: draftUserMap as Record<string, boolean>,
        preferences: {
          ...settings.preferences,
          hiddenQuickActions: Array.from(draftHiddenActions),
          hiddenMetrics: Array.from(draftHiddenMetrics),
          maxCategories: draftMaxCategories,
          includePreCutoverTests: draftIncludeTests,
        },
        expectedVersion: settings.version,
      });
      setSettings(updated);
      setDraftUserMap(updated.userConfig ?? {});
      setDraftHiddenActions(new Set(updated.preferences.hiddenQuickActions ?? []));
      setDraftHiddenMetrics(new Set(updated.preferences.hiddenMetrics ?? []));
      setDraftMaxCategories(updated.preferences.maxCategories ?? 10);
      setDraftIncludeTests(updated.preferences.includePreCutoverTests ?? true);
      setNotice('Персональные настройки сохранены и синхронизированы.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить настройки');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveOrg = async () => {
    if (!settings?.canManageOrgDefaults) return;
    setSavingOrg(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiClient.patchOrgDashboardSettings(
        draftOrgMap as Record<string, boolean>,
      );
      setSettings(updated);
      setDraftOrgMap(updated.orgConfig ?? {});
      setNotice('Настройки организации по умолчанию обновлены.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить настройки организации');
    } finally {
      setSavingOrg(false);
    }
  };

  const handleResetPersonal = () => {
    setDraftUserMap({});
    setDraftHiddenActions(new Set());
    setDraftHiddenMetrics(new Set());
    setDraftMaxCategories(10);
    setDraftIncludeTests(true);
    setNotice('Черновик сброшен к настройкам организации. Нажмите «Сохранить», чтобы применить.');
  };

  return (
    <div className="space-y-6 pb-8 max-w-4xl">
      <PageHeader
        title="Настройка дашборда"
        description="Независимое управление видимостью каждого виджета главной страницы. Права доступа (RBAC) всегда имеют приоритет над пользовательскими настройками."
        action={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={handleResetPersonal} disabled={loading}>
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>К умолчанию</span>
            </Button>
            <Button size="sm" variant="primary" onClick={() => void handleSavePersonal()} disabled={saving || loading}>
              <Save className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>{saving ? 'Сохранение…' : 'Сохранить'}</span>
            </Button>
          </div>
        }
      />

      {error && (
        <div className="rounded-[10px] border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/25 px-4 py-2.5 text-[12.5px] text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-[10px] border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/25 px-4 py-2.5 text-[12.5px] text-emerald-700 dark:text-emerald-200">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
          Загрузка реестра виджетов…
        </div>
      ) : (
        <>
          <div className="space-y-4">
            {GROUP_ORDER.map((groupId) => {
              const items = WIDGET_REGISTRY.filter((w) => w.group === groupId);
              if (items.length === 0) return null;
              return (
                <section
                  key={groupId}
                  className="rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] overflow-hidden"
                >
                  <div className="px-4 py-2.5 border-b border-[var(--divider)] text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    {WIDGET_GROUP_LABELS[groupId]}
                  </div>
                  <div className="divide-y divide-[var(--divider)]">
                    {items.map((w) => {
                      const rbacOk = settings?.rbacAllowed[w.id] ?? false;
                      const checked = getEffectiveChecked(w.id);
                      const hasUserOverride = draftUserMap[w.id] !== undefined;
                      const orgVal = draftOrgMap[w.id] ?? w.systemDefault;

                      return (
                        <div
                          key={w.id}
                          className="px-4 py-3 flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="text-[13px] font-medium text-[var(--text-primary)]">
                                {w.label}
                              </span>
                              {!rbacOk && (
                                <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                                  <Lock className="w-3 h-3" strokeWidth={ICON_STROKE} />
                                  Нет доступа по роли
                                </span>
                              )}
                              {rbacOk && hasUserOverride && (
                                <span className="text-[10.5px] text-sky-600 dark:text-sky-400">
                                  лично
                                </span>
                              )}
                            </div>
                            <p className="text-[11.5px] text-[var(--text-secondary)]">
                              {w.description}
                            </p>
                          </div>

                          <div className="flex items-center gap-4 shrink-0">
                            {settings?.canManageOrgDefaults && (
                              <label
                                className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer whitespace-nowrap"
                                title="По умолчанию для всех пользователей организации"
                              >
                                <input
                                  type="checkbox"
                                  checked={orgVal}
                                  onChange={() => toggleOrgWidget(w.id)}
                                  className="cursor-pointer"
                                />
                                <span>Орг.</span>
                              </label>
                            )}
                            <label
                              className={`flex items-center gap-1.5 text-[12px] whitespace-nowrap ${
                                rbacOk ? 'cursor-pointer text-[var(--text-primary)]' : 'opacity-45 cursor-not-allowed'
                              }`}
                            >
                              <input
                                type="checkbox"
                                disabled={!rbacOk}
                                checked={checked}
                                onChange={() => toggleUserWidget(w.id)}
                                className="cursor-pointer"
                              />
                              <span>Показывать</span>
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>

          <section className="rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[var(--divider)] flex items-center justify-between gap-3">
              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                Показатели выручки и детализация графика
              </span>
              <button
                type="button"
                onClick={() => {
                  const allIds = DASHBOARD_METRIC_OPTIONS.map((m) => m.id);
                  const allHidden = draftHiddenMetrics.size >= allIds.length;
                  setDraftHiddenMetrics(allHidden ? new Set() : new Set(allIds));
                  setNotice(null);
                }}
                className="text-[11px] text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
              >
                {draftHiddenMetrics.size >= DASHBOARD_METRIC_OPTIONS.length
                  ? 'Показать все показатели'
                  : 'Скрыть все показатели'}
              </button>
            </div>
            <div className="p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--divider)]">
                <div>
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    Количество товарных групп вместо «Прочее»
                  </div>
                  <div className="text-[11.5px] text-[var(--text-secondary)]">
                    Сколько самых крупных категорий показывать своим цветом в столбцах графика.
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {[5, 8, 10].map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => {
                        setDraftMaxCategories(cnt);
                        setNotice(null);
                      }}
                      className={`h-8 px-3 rounded-[7px] text-[12px] font-medium tabular-nums cursor-pointer transition-colors ${
                        draftMaxCategories === cnt
                          ? 'bg-[#17191d] text-white dark:bg-[#eef0f3] dark:text-[#15171a]'
                          : 'border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {cnt} групп
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {DASHBOARD_METRIC_OPTIONS.map((m) => {
                  const locked = m.requiresCostAccess && !settings?.costVisible;
                  const visible = !locked && !draftHiddenMetrics.has(m.id);
                  return (
                    <label
                      key={m.id}
                      title={m.hint}
                      className={`flex items-start justify-between gap-2 px-3 py-2 rounded-[8px] border border-[var(--border-subtle)] text-[12.5px] ${
                        locked ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--text-primary)]">{m.label}</div>
                        <div className="text-[11px] text-[var(--text-muted)] leading-snug">{m.hint}</div>
                      </div>
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={visible}
                        onChange={() => toggleMetric(m.id)}
                        className="mt-0.5 cursor-pointer shrink-0"
                      />
                    </label>
                  );
                })}
              </div>
              <div className="pt-3 border-t border-[var(--divider)] flex items-center justify-between gap-3">
                <div>
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    Показывать тестовые операции на главной
                  </div>
                  <div className="text-[11.5px] text-[var(--text-secondary)]">
                    Включает продажи и возвраты, созданные в кассе и ERP до полного перехода с CloudShop.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={draftIncludeTests}
                  onChange={(e) => {
                    setDraftIncludeTests(e.target.checked);
                    setNotice(null);
                  }}
                  className="cursor-pointer shrink-0"
                />
              </div>
            </div>
          </section>

          <section className="rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[var(--divider)] text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              Видимость кнопок быстрых действий
            </div>
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {QUICK_ACTION_LABELS.map((item) => {
                const visible = !draftHiddenActions.has(item.id);
                return (
                  <label
                    key={item.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-[8px] border border-[var(--border-subtle)] cursor-pointer text-[12.5px]"
                  >
                    <span>{item.label}</span>
                    <input
                      type="checkbox"
                      checked={visible}
                      onChange={() => toggleQuickAction(item.id)}
                      className="cursor-pointer"
                    />
                  </label>
                );
              })}
            </div>
          </section>

          {settings?.canManageOrgDefaults && (
            <div className="flex items-center justify-between gap-4 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-3">
              <div className="text-[12px] text-[var(--text-secondary)]">
                Колонка <strong className="text-[var(--text-primary)]">Орг.</strong> задаёт значения по умолчанию для всех пользователей (требуется право <code>settings.manage</code>).
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={savingOrg}
                onClick={() => void handleSaveOrg()}
              >
                {savingOrg ? 'Сохранение…' : 'Сохранить орг. дефолты'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
