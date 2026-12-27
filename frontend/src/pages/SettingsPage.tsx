import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileText, Play, RefreshCw } from 'lucide-react';
import type {
  AuditLogItem,
  BackgroundJobItem,
  SystemOverviewResponse,
  SystemSettingItem,
} from '../../../shared/types.ts';
import { useAuth } from '../app/AuthContext.tsx';
import { useTheme } from '../app/ThemeContext.tsx';
import { SystemStatusPanel } from '../components/settings/SystemStatusPanel.tsx';
import {
  Button,
  DataTable,
  FieldInput,
  ICON_STROKE,
  ListContainer,
  ListRow,
  PageHeader,
  SectionTitle,
  SegmentedTabs,
  StatusText,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';

type SettingsTab = 'general' | 'status' | 'jobs' | 'audit';

function getInitialTab(canReadAudit: boolean): SettingsTab {
  if (typeof window === 'undefined') return 'general';
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'status' || param === 'jobs' || param === 'general') return param;
  if (param === 'audit' && canReadAudit) return 'audit';
  return 'general';
}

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

interface SettingsPageProps {
  overview: SystemOverviewResponse | null;
  overviewLoading: boolean;
  overviewError: string | null;
  onSystemChanged: () => Promise<void>;
  onNavigate: (path: string) => void;
}

export function SettingsPage({
  overview,
  overviewLoading,
  overviewError,
  onSystemChanged,
  onNavigate,
}: SettingsPageProps) {
  const { hasPermission } = useAuth();
  const { theme, setTheme } = useTheme();
  const canReadAudit = hasPermission('audit.read');
  const [tab, setTab] = useState<SettingsTab>(() => getInitialTab(canReadAudit));

  const [settings, setSettings] = useState<SystemSettingItem[]>([]);
  const [jobs, setJobs] = useState<BackgroundJobItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [exportingSummary, setExportingSummary] = useState(false);
  const [exportSuccessNotice, setExportSuccessNotice] = useState<string | null>(null);
  const [downloadingReportId, setDownloadingReportId] = useState<string | null>(null);
  const [reportDownloadNotice, setReportDownloadNotice] = useState<string | null>(null);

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

  const handleRefresh = async () => {
    await Promise.all([loadData(), onSystemChanged()]);
  };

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

  const handleExportAnalyticsSummary = async () => {
    setExportingSummary(true);
    setError(null);
    setExportSuccessNotice(null);
    try {
      const payload = await apiClient.exportAnalyticsSummary();
      const jsonText = JSON.stringify(payload, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const fileName = `gunslinger-analytics-summary-${dateStr}.json`;
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportSuccessNotice(`Файл ${fileName} успешно сформирован и скачан.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Не удалось выгрузить аналитическую сводку',
      );
    } finally {
      setExportingSummary(false);
    }
  };

  const handleDownloadReport = async (reportId: 'nir-3-semestr' | 'ptp-3-semestr') => {
    setDownloadingReportId(reportId);
    setError(null);
    setReportDownloadNotice(null);
    try {
      const { blob, filename } = await apiClient.downloadSystemReport(reportId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setReportDownloadNotice(`Файл ${filename} успешно скачан.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось скачать отчёт (.docx)',
      );
    } finally {
      setDownloadingReportId(null);
    }
  };

  const tabOptions: Array<{ id: SettingsTab; label: string }> = [
    { id: 'general', label: 'Параметры' },
    { id: 'status', label: 'Состояние системы' },
    { id: 'jobs', label: 'Очередь Worker' },
    ...(canReadAudit ? [{ id: 'audit' as const, label: 'Журнал аудита' }] : []),
  ];

  const isRefreshing = loading || overviewLoading;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Настройки"
        description="Системные параметры PostgreSQL, состояние системы и качества данных, тема оформления, очередь фоновых задач и журнал аудита."
        action={
          <Button
            size="sm"
            variant="secondary"
            disabled={isRefreshing}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
        }
      />

      <SegmentedTabs options={tabOptions} value={tab} onChange={setTab} />

      {error && (
        <p className="text-[12px] text-[var(--status-error)]">{error}</p>
      )}

      {tab === 'status' && (
        <SystemStatusPanel
          overview={overview}
          loading={overviewLoading}
          error={overviewError}
          onRefresh={onSystemChanged}
          onNavigate={onNavigate}
        />
      )}

      {tab === 'general' && (
        <div className="space-y-7">
          <section className="space-y-1">
            <SectionTitle title="Оформление интерфейса" meta="Сохраняется локально в браузере" />
            <ListContainer>
              <ListRow>
                <span className="text-[13px] text-[var(--text-secondary)]">Цветовая тема</span>
                <SegmentedTabs
                  size="sm"
                  value={theme}
                  onChange={setTheme}
                  options={[
                    { id: 'light', label: 'Светлая' },
                    { id: 'dark', label: 'Тёмная' },
                  ]}
                />
              </ListRow>
            </ListContainer>
          </section>

          {hasPermission('settings.manage') && (
            <section className="space-y-1">
              <SectionTitle
                title="Экспорт аналитической сводки"
                meta="Агрегированные показатели без персональных данных"
              />
              <ListContainer>
                <ListRow className="flex-wrap gap-3 py-2.5">
                  <div className="min-w-0 max-w-2xl space-y-0.5">
                    <div className="text-[13px] text-[var(--text-primary)] font-medium">
                      Выгрузить сводку по магазину (JSON)
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Каталог и остатки по категориям и брендам, динамика продаж и маржи по месяцам и годам,
                      ABC/XYZ-матрица, здоровье запасов, прогнозы, упущенный спрос, RFM-сегменты клиентов
                      (без ФИО и контактов) и статистика закупок.
                    </div>
                    {exportSuccessNotice && (
                      <div className="text-[12px] text-[var(--status-ok)] pt-1">
                        {exportSuccessNotice}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={exportingSummary}
                      onClick={() => void handleExportAnalyticsSummary()}
                    >
                      <Download
                        className={`w-3.5 h-3.5 ${exportingSummary ? 'animate-pulse' : ''}`}
                        strokeWidth={ICON_STROKE}
                      />
                      <span>
                        {exportingSummary ? 'Формирование сводки...' : 'Скачать сводку (JSON)'}
                      </span>
                    </Button>
                  </div>
                </ListRow>

                <ListRow className="flex-wrap gap-3 py-2.5">
                  <div className="min-w-0 max-w-2xl space-y-0.5">
                    <div className="text-[13px] text-[var(--text-primary)] font-medium">
                      Отчёт по производственной практике: НИР (3 семестр, Word)
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Оформлен по стандарту Самарского университета (ГОСТ, Times New Roman 14 pt,
                      титульный лист, 8 таблиц, формулы, гипотезы H1–H5 и список источников).
                    </div>
                    {reportDownloadNotice && (
                      <div className="text-[12px] text-[var(--status-ok)] pt-1">
                        {reportDownloadNotice}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={downloadingReportId === 'nir-3-semestr'}
                      onClick={() => void handleDownloadReport('nir-3-semestr')}
                    >
                      <FileText
                        className={`w-3.5 h-3.5 ${downloadingReportId === 'nir-3-semestr' ? 'animate-pulse' : ''}`}
                        strokeWidth={ICON_STROKE}
                      />
                      <span>
                        {downloadingReportId === 'nir-3-semestr'
                          ? 'Скачивание...'
                          : 'Скачать НИР 3 семестр (.docx)'}
                      </span>
                    </Button>
                  </div>
                </ListRow>

                <ListRow className="flex-wrap gap-3 py-2.5">
                  <div className="min-w-0 max-w-2xl space-y-0.5">
                    <div className="text-[13px] text-[var(--text-primary)] font-medium">
                      Отчёт по производственной практике: проектно-технологическая (3 семестр, Word)
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Архитектура «ГАНСЛИНГЕР ERP» (AS-IS → TO-BE, 96 таблиц PostgreSQL, FIFO,
                      OCR накладных, миграция CloudShop, RBAC 6 ролей / 42 права, 54-ФЗ, 7 таблиц, ГОСТ).
                    </div>
                  </div>
                  <div className="shrink-0">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={downloadingReportId === 'ptp-3-semestr'}
                      onClick={() => void handleDownloadReport('ptp-3-semestr')}
                    >
                      <FileText
                        className={`w-3.5 h-3.5 ${downloadingReportId === 'ptp-3-semestr' ? 'animate-pulse' : ''}`}
                        strokeWidth={ICON_STROKE}
                      />
                      <span>
                        {downloadingReportId === 'ptp-3-semestr'
                          ? 'Скачивание...'
                          : 'Скачать ПТП 3 семестр (.docx)'}
                      </span>
                    </Button>
                  </div>
                </ListRow>
              </ListContainer>
            </section>
          )}

          <section className="space-y-1">
            <SectionTitle
              title="Системные настройки"
              meta={`${settings.length} параметров в PostgreSQL`}
            />
            <ListContainer>
              {loading ? (
                <p className="py-3 text-[12px] text-[var(--text-muted)]">Загрузка параметров...</p>
              ) : (
                settings.map((item) => {
                  const isEditing = editingKey === item.key;
                  return (
                    <ListRow key={item.key} className="flex-wrap py-2">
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
                            <FieldInput
                              size="sm"
                              type="text"
                              aria-label={item.key}
                              value={editingDraft}
                              onChange={(e) => setEditingDraft(e.target.value)}
                              className="w-48 tabular-nums"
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
                    </ListRow>
                  );
                })
              )}
            </ListContainer>
          </section>
        </div>
      )}

      {tab === 'jobs' && (
        <section className="space-y-1">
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
                  <Play className="w-3 h-3" strokeWidth={ICON_STROKE} />
                  <span>Запустить тестовую задачу</span>
                </Button>
              ) : undefined
            }
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Тип задачи</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell>Попытки</TableHeadCell>
                <TableHeadCell>Создана</TableHeadCell>
                <TableHeadCell align="right">Завершена</TableHeadCell>
              </>
            }
          >
            {jobs.length === 0 ? (
              <TableEmptyRow colSpan={5}>
                Очередь пуста. Нажмите «Запустить тестовую задачу», чтобы проверить обработку воркером.
              </TableEmptyRow>
            ) : (
              jobs.map((job) => (
                <TableRow key={job.id}>
                  <TableCell>{job.jobType}</TableCell>
                  <TableCell>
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
                  </TableCell>
                  <TableCell tone="secondary" tabular className="text-[12px]">
                    {job.attempts} / {job.maxAttempts}
                  </TableCell>
                  <TableCell tone="muted" tabular>
                    {formatDateTime(job.createdAt)}
                  </TableCell>
                  <TableCell align="right" tone="muted" tabular>
                    {formatDateTime(job.finishedAt)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </section>
      )}

      {tab === 'audit' && (
        <section className="space-y-1">
          <SectionTitle
            title="Журнал аудита"
            meta={`${auditLogs.length} последних событий`}
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Действие</TableHeadCell>
                <TableHeadCell>Пользователь / источник</TableHeadCell>
                <TableHeadCell>Результат</TableHeadCell>
                <TableHeadCell align="right">Время</TableHeadCell>
              </>
            }
          >
            {auditLogs.length === 0 ? (
              <TableEmptyRow colSpan={4}>Записи аудита отсутствуют.</TableEmptyRow>
            ) : (
              auditLogs.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell>{entry.action}</TableCell>
                  <TableCell tone="secondary" className="text-[12px]">
                    {entry.actorEmail ?? entry.source}
                  </TableCell>
                  <TableCell>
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
                  </TableCell>
                  <TableCell align="right" tone="muted" tabular>
                    {formatDateTime(entry.createdAt)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </section>
      )}
    </div>
  );
}
