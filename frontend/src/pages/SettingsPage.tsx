import React, { useCallback, useEffect, useState } from 'react';
import { Play, RefreshCw } from 'lucide-react';
import type {
  AuditLogItem,
  BackgroundJobItem,
  SystemSettingItem,
} from '../../../shared/types.ts';
import { useAuth } from '../app/AuthContext.tsx';
import { useTheme } from '../app/ThemeContext.tsx';
import {
  Button,
  SectionTitle,
  StatusText,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';

type SettingsTab = 'general' | 'jobs' | 'audit';

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatSettingValue(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function SettingsPage({
  onSystemChanged,
}: {
  onSystemChanged: () => Promise<void>;
}) {
  const { hasPermission } = useAuth();
  const { theme, setTheme } = useTheme();
  const [tab, setTab] = useState<SettingsTab>('general');

  const [settings, setSettings] = useState<SystemSettingItem[]>([]);
  const [jobs, setJobs] = useState<BackgroundJobItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, jobsRes] = await Promise.all([
        apiClient.getSettings(),
        apiClient.getJobs(20),
      ]);
      setSettings(settingsRes.items);
      setJobs(jobsRes.items);

      if (hasPermission('audit.read')) {
        const auditRes = await apiClient.getAuditLogs(25);
        setAuditLogs(auditRes.items);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить настройки');
    } finally {
      setLoading(false);
    }
  }, [hasPermission]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const startEdit = (item: SystemSettingItem) => {
    setEditingKey(item.key);
    setEditingDraft(formatSettingValue(item.value));
  };

  const saveEdit = async (item: SystemSettingItem) => {
    setSaving(true);
    setError(null);
    try {
      let parsedValue: unknown = editingDraft;
      if (typeof item.value === 'number') {
        const num = Number(editingDraft);
        if (!Number.isFinite(num)) {
          throw new Error('Ожидается числовое значение');
        }
        parsedValue = num;
      } else if (typeof item.value === 'boolean') {
        parsedValue = editingDraft === 'true';
      }
      await apiClient.updateSetting(item.key, parsedValue);
      setEditingKey(null);
      await loadData();
      await onSystemChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения параметра');
    } finally {
      setSaving(false);
    }
  };

  const handleEnqueueTestJob = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiClient.enqueueTestJob('Тестовая проверка очереди из раздела Настройки');
      await loadData();
      await onSystemChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось поставить задачу');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-[18px] font-medium text-[var(--text-primary)]">
            Настройки
          </h1>
          <p className="text-[13px] text-[var(--text-secondary)]">
            Системные параметры PostgreSQL, тема оформления, очередь фоновых задач и журнал аудита.
          </p>
        </div>
        <Button size="sm" variant="secondary" disabled={loading} onClick={() => void loadData()}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.6} />
          <span>Обновить</span>
        </Button>
      </div>

      <div className="flex items-center gap-1 p-0.5 rounded-[6px] bg-[var(--bg-subtle)] w-fit">
        {(
          [
            { id: 'general', label: 'Параметры' },
            { id: 'jobs', label: 'Очередь Worker' },
            ...(hasPermission('audit.read') ? [{ id: 'audit', label: 'Журнал аудита' }] : []),
          ] as Array<{ id: SettingsTab; label: string }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`h-7 px-3 rounded-[5px] text-[12px] transition-colors duration-100 whitespace-nowrap cursor-pointer ${
              tab === item.id
                ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] font-medium'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <p className="text-[12px] text-[var(--status-error)]">{error}</p>
      )}

      {tab === 'general' && (
        <div className="space-y-7">
          <section>
            <SectionTitle title="Оформление интерфейса" meta="Сохраняется локально в браузере" />
            <div className="min-h-[34px] py-1.5 flex items-center justify-between gap-4">
              <span className="text-[13px] text-[var(--text-secondary)]">Цветовая тема</span>
              <div className="flex items-center gap-1 p-0.5 rounded-[6px] bg-[var(--bg-subtle)]">
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={`h-6 px-2.5 rounded-[4px] text-[12px] cursor-pointer ${
                    theme === 'light'
                      ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] font-medium'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Светлая
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  className={`h-6 px-2.5 rounded-[4px] text-[12px] cursor-pointer ${
                    theme === 'dark'
                      ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] font-medium'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Тёмная
                </button>
              </div>
            </div>
          </section>

          <section>
            <SectionTitle
              title="Системные настройки"
              meta={`${settings.length} параметров в PostgreSQL`}
            />
            <div className="divide-y divide-[var(--divider)]">
              {loading ? (
                <p className="py-3 text-[12px] text-[var(--text-muted)]">Загрузка параметров...</p>
              ) : (
                settings.map((item) => {
                  const isEditing = editingKey === item.key;
                  return (
                    <div
                      key={item.key}
                      className="min-h-[36px] py-2 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-[13px] text-[var(--text-primary)] font-medium">
                          {item.key}
                        </div>
                        {item.description && (
                          <div className="text-[12px] text-[var(--text-muted)]">
                            {item.description}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {isEditing ? (
                          <>
                            <input
                              type="text"
                              value={editingDraft}
                              onChange={(e) => setEditingDraft(e.target.value)}
                              className="h-7 px-2 rounded-[5px] bg-[var(--input-bg)] text-[12px] text-[var(--text-primary)] w-44"
                            />
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={saving}
                              onClick={() => void saveEdit(item)}
                            >
                              Сохранить
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setEditingKey(null)}
                            >
                              Отмена
                            </Button>
                          </>
                        ) : (
                          <>
                            <span className="text-[13px] text-[var(--text-primary)] tabular-nums">
                              {formatSettingValue(item.value)}
                            </span>
                            {hasPermission('settings.manage') && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => startEdit(item)}
                              >
                                Изменить
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'jobs' && (
        <section>
          <SectionTitle
            title="Очередь фоновых задач"
            meta={`${jobs.length} последних записей`}
            action={
              hasPermission('settings.manage') ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={saving}
                  onClick={() => void handleEnqueueTestJob()}
                >
                  <Play className="w-3 h-3" strokeWidth={1.8} />
                  <span>Запустить тестовую задачу</span>
                </Button>
              ) : undefined
            }
          />
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
                  <th className="py-2 pr-4 font-normal">Тип задачи</th>
                  <th className="py-2 pr-4 font-normal">Статус</th>
                  <th className="py-2 pr-4 font-normal">Попытки</th>
                  <th className="py-2 pr-4 font-normal">Создана</th>
                  <th className="py-2 text-right font-normal">Завершена</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)]">
                {jobs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-[12px] text-[var(--text-muted)]">
                      Очередь пуста. Нажмите «Запустить тестовую задачу», чтобы проверить обработку воркером.
                    </td>
                  </tr>
                ) : (
                  jobs.map((job) => (
                    <tr key={job.id} className="h-[34px] hover:bg-[var(--bg-subtle)]">
                      <td className="py-1.5 pr-4 text-[13px] text-[var(--text-primary)] whitespace-nowrap">
                        {job.jobType}
                      </td>
                      <td className="py-1.5 pr-4 whitespace-nowrap">
                        <StatusText
                          tone={
                            job.status === 'completed'
                              ? 'ok'
                              : job.status === 'pending' || job.status === 'running'
                                ? 'warn'
                                : 'error'
                          }
                        >
                          {job.status}
                        </StatusText>
                      </td>
                      <td className="py-1.5 pr-4 text-[12px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
                        {job.attempts} / {job.maxAttempts}
                      </td>
                      <td className="py-1.5 pr-4 text-[12px] text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                        {formatDateTime(job.createdAt)}
                      </td>
                      <td className="py-1.5 text-right text-[12px] text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                        {formatDateTime(job.finishedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'audit' && (
        <section>
          <SectionTitle
            title="Журнал аудита"
            meta={`${auditLogs.length} последних событий`}
          />
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
                  <th className="py-2 pr-4 font-normal">Действие</th>
                  <th className="py-2 pr-4 font-normal">Пользователь / источник</th>
                  <th className="py-2 pr-4 font-normal">Результат</th>
                  <th className="py-2 text-right font-normal">Время</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)]">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-4 text-[12px] text-[var(--text-muted)]">
                      Записи аудита отсутствуют.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((entry) => (
                    <tr key={entry.id} className="h-[34px] hover:bg-[var(--bg-subtle)]">
                      <td className="py-1.5 pr-4 text-[13px] text-[var(--text-primary)] whitespace-nowrap">
                        {entry.action}
                      </td>
                      <td className="py-1.5 pr-4 text-[12px] text-[var(--text-secondary)] whitespace-nowrap">
                        {entry.actorEmail ?? entry.source}
                      </td>
                      <td className="py-1.5 pr-4 whitespace-nowrap">
                        <StatusText
                          tone={
                            entry.result === 'success'
                              ? 'ok'
                              : entry.result === 'denied'
                                ? 'warn'
                                : 'error'
                          }
                        >
                          {entry.result}
                        </StatusText>
                      </td>
                      <td className="py-1.5 text-right text-[12px] text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                        {formatDateTime(entry.createdAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
