import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Info,
  RefreshCw,
  Search,
} from 'lucide-react';
import type {
  BackgroundJobStatus,
  ImportProcessingStatus,
  IntegrationImportResultsListResponse,
  IntegrationJobsListResponse,
  IntegrationOverviewResponse,
  IntegrationSyncRunsListResponse,
  SyncRunStatus,
} from '../../../shared/index.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  PageHeader,
  SectionTitle,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';

type MonitoringTab = 'overview' | 'import_results' | 'sync_runs' | 'jobs';

const INT_FMT = new Intl.NumberFormat('ru-RU');
const DATE_TIME_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatInt(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  return INT_FMT.format(val);
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE_TIME_FMT.format(d);
}

function entityTypeLabel(code: string): string {
  const map: Record<string, string> = {
    sale: 'Продажи',
    purchase: 'Поступления',
    return_sale: 'Возвраты покупателей',
    return_purchase: 'Возвраты поставщикам',
    stock_change: 'Корректировки остатков',
    product: 'Товары (активные)',
    product_deleted: 'Товары (архивные)',
    customer: 'Покупатели',
    category: 'Категории',
    store: 'Склады',
  };
  return map[code] || code;
}

function syncTypeLabel(code: string): string {
  const map: Record<string, string> = {
    initial_catalog: 'Первичная загрузка каталога',
    products_deleted: 'Архивные товары',
    customers: 'Покупатели',
    sales_history: 'История продаж',
    purchases: 'Поступления товара',
    returns: 'Возвраты',
    changes: 'Корректировки и движения',
  };
  return map[code] || code;
}

function cursorStreamLabel(name: string): string {
  const map: Record<string, string> = {
    company_meta: 'Профиль компании',
    stores: 'Склады',
    categories: 'Категории',
    product_tags: 'Теги каталога',
    products_full: 'Активные товары',
    products_deleted: 'Архивные товары',
    customers: 'Покупатели',
    documents_sales: 'Документы: продажи',
    documents_purchases: 'Документы: поступления',
    documents_return_sales: 'Документы: возвраты покупателей',
    documents_return_purchases: 'Документы: возвраты поставщикам',
    documents_changes: 'Документы: корректировки остатков',
    normalize_stores: 'Нормализация складов',
    normalize_categories: 'Нормализация категорий',
    normalize_products: 'Нормализация активных товаров',
    normalize_products_deleted: 'Нормализация архивных товаров',
    normalize_customers: 'Нормализация покупателей',
    normalize_stocks: 'Нормализация остатков (baseline)',
    normalize_purchases: 'Нормализация поступлений',
    normalize_sales: 'Нормализация продаж',
    normalize_return_sales: 'Нормализация возвратов покупателей',
    normalize_return_purchases: 'Нормализация возвратов поставщикам',
    normalize_stock_changes: 'Нормализация корректировок остатков',
  };
  return map[name] || name;
}

function jobTypeLabel(jobType: string): string {
  const map: Record<string, string> = {
    'cloudshop.ingest.initial_catalog': 'Историческая загрузка каталога и остатков',
    'cloudshop.ingest.customers': 'Историческая загрузка покупателей',
    'cloudshop.ingest.documents_backfill_step': 'Шаг исторической загрузки документов',
    'cloudshop.normalize.master_data': 'Нормализация справочников',
    'cloudshop.normalize.stock_snapshot': 'Фиксация базового снимка остатков',
    'cloudshop.normalize.stock_incremental': 'Инкрементальная нормализация движений',
    'cloudshop.normalize.reconcile_ledger': 'Сверка остатков и цепочек движений',
    'system.noop': 'Тестовая проверка очереди',
  };
  return map[jobType] || jobType;
}

function errorCodeLabel(code: string | null): string {
  if (!code) return 'Предупреждения источника';
  const map: Record<string, string> = {
    product_not_found: 'Удалённый товар/комплект отсутствует в API источника',
    missing_customer_name: 'Пустое имя покупателя в карточке источника',
    warehouse_not_in_allowlist: 'Исторический склад вне текущего списка отслеживания',
  };
  return map[code] || code;
}

function syncStatusInfo(status: SyncRunStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'completed':
      return { label: 'Завершён', tone: 'ok' };
    case 'partial_error':
      return { label: 'Частично с ошибками', tone: 'warn' };
    case 'failed':
      return { label: 'Ошибка запуска', tone: 'error' };
    case 'running':
    default:
      return { label: 'Выполняется', tone: 'neutral' };
  }
}

function importStatusInfo(status: ImportProcessingStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'processed':
      return { label: 'Обработано', tone: 'ok' };
    case 'warning':
      return { label: 'Предупреждение', tone: 'warn' };
    case 'failed':
      return { label: 'Ошибка импорта', tone: 'error' };
    case 'skipped_unchanged':
    default:
      return { label: 'Пропущено (без изменений)', tone: 'neutral' };
  }
}

function jobStatusInfo(status: BackgroundJobStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'completed':
      return { label: 'Выполнена', tone: 'ok' };
    case 'running':
      return { label: 'Выполняется', tone: 'neutral' };
    case 'pending':
      return { label: 'В очереди', tone: 'warn' };
    case 'failed':
      return { label: 'Ошибка', tone: 'error' };
    case 'dead_letter':
    default:
      return { label: 'Остановлена (dead letter)', tone: 'error' };
  }
}

function workerModeInfo(mode: IntegrationOverviewResponse['workerAndJobs']['mode']): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
  hint: string;
} {
  if (mode === 'online') {
    return {
      label: 'Активен',
      tone: 'ok',
      hint: 'Фоновый обработчик запущен и принимает задачи.',
    };
  }
  if (mode === 'external_idle') {
    return {
      label: 'Отдельный процесс (ожидание)',
      tone: 'neutral',
      hint: 'Встроенный воркер отключён (RUN_EMBEDDED_WORKER=false) — это штатный режим, при котором задачи запускаются отдельным процессом по требованию.',
    };
  }
  return {
    label: 'Не отвечает',
    tone: 'error',
    hint: 'Встроенный воркер включён, но свежих сигналов heartbeat нет.',
  };
}

function accountingModeLabel(mode: string): string {
  if (mode === 'cloudshop_transition') return 'Переходный режим (история CloudShop, READ ONLY)';
  if (mode === 'erp_primary') return 'Основной учёт в ERP';
  return mode;
}

function formatWarningsPreview(warnings: unknown): string | null {
  if (!warnings) return null;
  if (Array.isArray(warnings)) {
    const texts = warnings
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          return String(rec['message'] || rec['code'] || JSON.stringify(rec));
        }
        return String(item);
      })
      .filter(Boolean);
    return texts.length > 0 ? texts.join('; ') : null;
  }
  if (typeof warnings === 'string') return warnings;
  return null;
}

function PaginationBar({
  page,
  totalPages,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  totalPages: number;
  pageSize: number;
  total: number;
  onPageChange: (next: number) => void;
  onPageSizeChange: (nextSize: number) => void;
}) {
  const safeTotalPages = Math.max(totalPages, 1);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--divider)]">
      <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
        {total === 0
          ? 'Записей нет'
          : `Показано ${formatInt(from)}–${formatInt(to)} из ${formatInt(total)}`}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-[116px]">
          <FieldSelect
            size="sm"
            aria-label="Строк на странице"
            value={String(pageSize)}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            <option value="25">25 на стр.</option>
            <option value="50">50 на стр.</option>
            <option value="100">100 на стр.</option>
          </FieldSelect>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="secondary"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            <span className="hidden sm:inline">Назад</span>
          </Button>
          <span className="px-2 text-[12px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
            {formatInt(page)} / {formatInt(safeTotalPages)}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={page >= safeTotalPages}
            onClick={() => onPageChange(page + 1)}
          >
            <span className="hidden sm:inline">Вперёд</span>
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function IntegrationsPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<MonitoringTab>('overview');
  const [overview, setOverview] = useState<IntegrationOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Import results tab state
  const [importData, setImportData] = useState<IntegrationImportResultsListResponse | null>(null);
  const [importLoading, setImportLoading] = useState(false);
  const [importStatus, setImportStatus] = useState<ImportProcessingStatus | 'all'>('failed');
  const [importEntityType, setImportEntityType] = useState('');
  const [importSearchInput, setImportSearchInput] = useState('');
  const [importAppliedQ, setImportAppliedQ] = useState('');
  const [importPage, setImportPage] = useState(1);
  const [importPageSize, setImportPageSize] = useState(25);

  // Sync runs tab state
  const [runsData, setRunsData] = useState<IntegrationSyncRunsListResponse | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsStatus, setRunsStatus] = useState<SyncRunStatus | 'all'>('all');
  const [runsSyncType, setRunsSyncType] = useState('');
  const [runsPage, setRunsPage] = useState(1);
  const [runsPageSize, setRunsPageSize] = useState(25);

  // Jobs tab state
  const [jobsData, setJobsData] = useState<IntegrationJobsListResponse | null>(null);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsStatus, setJobsStatus] = useState<BackgroundJobStatus | 'all'>('all');
  const [jobsType, setJobsType] = useState('');
  const [jobsPage, setJobsPage] = useState(1);
  const [jobsPageSize, setJobsPageSize] = useState(25);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const data = await apiClient.getIntegrationsOverview();
      setOverview(data);
    } catch (err) {
      setOverviewError(
        err instanceof Error ? err.message : 'Не удалось загрузить состояние интеграций',
      );
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const loadImportResults = useCallback(async () => {
    setImportLoading(true);
    try {
      const data = await apiClient.getIntegrationImportResults({
        q: importAppliedQ || undefined,
        status: importStatus,
        entityType: importEntityType || undefined,
        page: importPage,
        pageSize: importPageSize,
      });
      setImportData(data);
    } finally {
      setImportLoading(false);
    }
  }, [importAppliedQ, importStatus, importEntityType, importPage, importPageSize]);

  const loadSyncRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      const data = await apiClient.getIntegrationSyncRuns({
        status: runsStatus,
        syncType: runsSyncType || undefined,
        page: runsPage,
        pageSize: runsPageSize,
      });
      setRunsData(data);
    } finally {
      setRunsLoading(false);
    }
  }, [runsStatus, runsSyncType, runsPage, runsPageSize]);

  const loadJobs = useCallback(async () => {
    setJobsLoading(true);
    try {
      const data = await apiClient.getIntegrationJobs({
        status: jobsStatus,
        jobType: jobsType || undefined,
        page: jobsPage,
        pageSize: jobsPageSize,
      });
      setJobsData(data);
    } finally {
      setJobsLoading(false);
    }
  }, [jobsStatus, jobsType, jobsPage, jobsPageSize]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setImportAppliedQ((prev) => {
        if (prev !== importSearchInput.trim()) {
          setImportPage(1);
          return importSearchInput.trim();
        }
        return prev;
      });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [importSearchInput]);

  useEffect(() => {
    if (tab === 'import_results') void loadImportResults();
  }, [tab, loadImportResults]);

  useEffect(() => {
    if (tab === 'sync_runs') void loadSyncRuns();
  }, [tab, loadSyncRuns]);

  useEffect(() => {
    if (tab === 'jobs') void loadJobs();
  }, [tab, loadJobs]);

  const refreshActiveTab = () => {
    void loadOverview();
    if (tab === 'import_results') void loadImportResults();
    if (tab === 'sync_runs') void loadSyncRuns();
    if (tab === 'jobs') void loadJobs();
  };

  const openImportTabWithFilter = (status: ImportProcessingStatus | 'all', entityType = '') => {
    setImportStatus(status);
    setImportEntityType(entityType);
    setImportPage(1);
    setTab('import_results');
  };

  const workerInfo = overview ? workerModeInfo(overview.workerAndJobs.mode) : null;
  const pendingImages =
    overview?.mediaAndImages.byMirrorStatus.find((s) => s.status === 'pending')?.count ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Интеграции и качество данных"
        description="Мониторинг подключения CloudShop, итогов исторической загрузки, нормализации, фоновых задач и ограничений данных (только чтение)."
        action={
          <Button size="sm" variant="secondary" onClick={refreshActiveTab}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        }
      />

      {/* Tabs */}
      <div className="overflow-x-auto pb-1">
        <SegmentedTabs<MonitoringTab>
          value={tab}
          onChange={setTab}
          options={[
            { id: 'overview', label: 'Обзор и качество' },
            {
              id: 'import_results',
              label: overview
                ? `Нормализация (${formatInt(overview.normalization.failedCount)} ош. / ${formatInt(overview.normalization.warningCount)} пред.)`
                : 'Нормализация',
            },
            {
              id: 'sync_runs',
              label: overview
                ? `Запуски загрузки (${formatInt(overview.historicalLoad.syncRunsTotal)})`
                : 'Запуски загрузки',
            },
            {
              id: 'jobs',
              label: overview
                ? `Фоновые задачи (${formatInt(overview.workerAndJobs.queue.total)})`
                : 'Фоновые задачи',
            },
          ]}
        />
      </div>

      {overviewError && (
        <SurfaceCard>
          <p className="text-[13px] text-[var(--status-error)]">{overviewError}</p>
        </SurfaceCard>
      )}

      {tab === 'overview' && overview && workerInfo && (
        <div className="space-y-6">
          {/* 5 Clearly Separated Operational Pillars */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <SurfaceCard padding="sm">
              <div className="text-[11px] text-[var(--text-muted)]">
                1. Регулярная синхронизация
              </div>
              <div className="mt-1">
                <StatusText tone={overview.connection.syncEnabled ? 'ok' : 'neutral'}>
                  {overview.connection.syncEnabled ? 'Включена' : 'Отключена (пауза)'}
                </StatusText>
              </div>
              <div className="text-[11px] text-[var(--text-muted)] mt-1">
                Режим: строго READ ONLY · история уже загружена в PostgreSQL
              </div>
            </SurfaceCard>

            <SurfaceCard padding="sm">
              <div className="text-[11px] text-[var(--text-muted)]">2. Историческая загрузка</div>
              <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
                {formatInt(overview.historicalLoad.rawRecordsTotal)}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                сырых записей · потоков завершено:{' '}
                {formatInt(overview.historicalLoad.ingestCursorsCompleted)} /{' '}
                {formatInt(overview.historicalLoad.ingestCursorsTotal)}
              </div>
            </SurfaceCard>

            <SurfaceCard padding="sm">
              <div className="text-[11px] text-[var(--text-muted)]">
                3. Нормализация (ошибки и предупреждения)
              </div>
              <div className="flex items-baseline gap-2 mt-0.5 tabular-nums">
                <span className="text-[20px] leading-7 font-medium text-[var(--status-error)]">
                  {formatInt(overview.normalization.failedCount)}
                </span>
                <span className="text-[12px] text-[var(--text-muted)]">ошибок</span>
                <span className="text-[var(--text-muted)]">·</span>
                <span className="text-[16px] font-medium text-[var(--status-warn)]">
                  {formatInt(overview.normalization.warningCount)}
                </span>
                <span className="text-[12px] text-[var(--text-muted)]">предупр.</span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                Обработано без ошибок: {formatInt(overview.normalization.processedCount)}
              </div>
            </SurfaceCard>

            <SurfaceCard padding="sm">
              <div className="text-[11px] text-[var(--text-muted)]">
                4. Фоновый воркер и очередь
              </div>
              <div className="mt-1">
                <StatusText tone={workerInfo.tone}>{workerInfo.label}</StatusText>
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums mt-1">
                Выполнено: {formatInt(overview.workerAndJobs.queue.completed)} · В очереди:{' '}
                {formatInt(overview.workerAndJobs.queue.pending)} · Ошибок:{' '}
                {formatInt(
                  overview.workerAndJobs.queue.failed + overview.workerAndJobs.queue.deadLetter,
                )}
              </div>
            </SurfaceCard>
          </div>

          {/* Connection & Mode vs Worker & Media */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SurfaceCard>
              <SectionTitle title="Подключение CloudShop и режим работы" />
              <div className="mt-2 divide-y divide-[var(--divider)]">
                <KeyValueRow
                  label="Статус контура"
                  value={overview.connection.label}
                />
                <KeyValueRow
                  label="Режим учёта ERP"
                  value={accountingModeLabel(overview.connection.accountingMode)}
                />
                <KeyValueRow
                  label="Направление обмена"
                  value={<StatusText tone="ok">Только чтение (GET-only)</StatusText>}
                />
                <KeyValueRow
                  label="Регулярная синхронизация"
                  value={
                    <StatusText tone={overview.connection.syncEnabled ? 'ok' : 'neutral'}>
                      {overview.connection.syncEnabled ? 'Включена' : 'Отключена'}
                    </StatusText>
                  }
                  meta="cloudshop_sync_enabled"
                />
                <KeyValueRow
                  label="Токен доступа API"
                  value={
                    overview.connection.tokenConfigured
                      ? 'Задан в конфигурации сервера'
                      : 'Не задан'
                  }
                />
                <KeyValueRow
                  label="Отслеживаемые склады"
                  value={`${formatInt(overview.connection.warehouseAllowlistCount)} склад(а)`}
                />
              </div>
            </SurfaceCard>

            <SurfaceCard>
              <SectionTitle title="Воркер, очередь задач и медиафайлы" />
              <div className="mt-2 divide-y divide-[var(--divider)]">
                <KeyValueRow
                  label="Режим воркера"
                  value={<StatusText tone={workerInfo.tone}>{workerInfo.label}</StatusText>}
                />
                <KeyValueRow
                  label="Задачи в очереди"
                  value={`Ожидают: ${formatInt(overview.workerAndJobs.queue.pending)} · В работе: ${formatInt(overview.workerAndJobs.queue.running)}`}
                  meta={`Всего ${formatInt(overview.workerAndJobs.queue.total)}`}
                />
                <KeyValueRow
                  label="Последний сигнал воркера"
                  value={
                    overview.workerAndJobs.workers[0]
                      ? `${overview.workerAndJobs.workers[0].workerId} (${formatDateTime(overview.workerAndJobs.workers[0].lastHeartbeatAt)})`
                      : 'Нет записей heartbeat'
                  }
                />
                <KeyValueRow
                  label="Зеркалирование фото"
                  value={
                    <StatusText tone={overview.mediaAndImages.mirrorImagesEnabled ? 'ok' : 'neutral'}>
                      {overview.mediaAndImages.mirrorImagesEnabled ? 'Включено' : 'Отключено'}
                    </StatusText>
                  }
                  meta="cloudshop_mirror_images_enabled"
                />
                <KeyValueRow
                  label="Фотографии товаров"
                  value={`Всего ссылок: ${formatInt(overview.mediaAndImages.productImagesTotal)} · Ожидают копирования: ${formatInt(pendingImages)}`}
                  meta={`Медиафайлов: ${formatInt(overview.mediaAndImages.mediaFilesCount)}`}
                />
              </div>
              <p className="mt-3 text-[12px] text-[var(--text-muted)]">{workerInfo.hint}</p>
            </SurfaceCard>
          </div>

          {/* Explicit Separation: Import Errors/Warnings vs Stock Discrepancies */}
          <SurfaceCard>
            <SectionTitle
              title="Разделение ошибок импорта, предупреждений и складских расхождений"
              meta="Три разных класса событий — не смешиваются"
            />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
              <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] space-y-2">
                <div className="text-[12px] font-medium text-[var(--text-primary)]">
                  Ошибки импорта (нормализации)
                </div>
                <div className="text-[22px] font-medium text-[var(--status-error)] tabular-nums">
                  {formatInt(overview.normalization.failedCount)}
                </div>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  Сырые записи CloudShop, которые невозможно перенести в рабочие таблицы без потери
                  корректности.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => openImportTabWithFilter('failed')}
                >
                  Открыть список ({formatInt(overview.normalization.failedCount)})
                </Button>
              </div>

              <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] space-y-2">
                <div className="text-[12px] font-medium text-[var(--text-primary)]">
                  Предупреждения импорта
                </div>
                <div className="text-[22px] font-medium text-[var(--status-warn)] tabular-nums">
                  {formatInt(overview.normalization.warningCount)}
                </div>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  Записи обработаны или штатно отфильтрованы с пояснением (отсутствующая себестоимость,
                  исторические склады вне allowlist и др.).
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => openImportTabWithFilter('warning')}
                >
                  Посмотреть предупреждения
                </Button>
              </div>

              <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] space-y-2">
                <div className="text-[12px] font-medium text-[var(--text-primary)]">
                  Складские расхождения сверки
                </div>
                <div className="text-[22px] font-medium text-[var(--text-primary)] tabular-nums">
                  {formatInt(overview.inventoryDiscrepanciesSeparation.openTotal)}
                </div>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  Разрывы исторической цепочки движений (
                  {formatInt(overview.inventoryDiscrepanciesSeparation.openChainGaps)}) и
                  расхождения физического остатка с регистром (
                  {formatInt(overview.inventoryDiscrepanciesSeparation.openBalanceMismatches)}). Это
                  не ошибки импорта.
                </p>
                {hasPermission('inventory.read') && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => onNavigate('/inventory')}
                  >
                    Перейти в «Склад»
                    <ExternalLink className="w-3 h-3" strokeWidth={ICON_STROKE} />
                  </Button>
                )}
              </div>
            </div>
          </SurfaceCard>

          {/* The Failed Import Records (if any) */}
          {overview.normalization.failedItems.length > 0 && (
            <SurfaceCard>
              <SectionTitle
                title="Ошибки нормализации источника"
                meta={`${formatInt(overview.normalization.failedCount)} записей`}
              />
              <div className="mt-3 divide-y divide-[var(--divider)]">
                {overview.normalization.failedItems.map((item) => (
                  <div key={item.id} className="py-2.5 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[13px] font-medium text-[var(--text-primary)]">
                        {entityTypeLabel(item.entityType)} · внешний ID {item.externalId}
                      </div>
                      <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                        {formatDateTime(item.processedAt)}
                      </span>
                    </div>
                    <div className="text-[12px] text-[var(--status-error)]">
                      {errorCodeLabel(item.errorCode)}
                    </div>
                    {item.errorMessage && (
                      <div className="text-[12px] text-[var(--text-muted)] break-words">
                        {item.errorMessage}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </SurfaceCard>
          )}

          {/* Warning Breakdown by Entity */}
          {overview.normalization.warningGroups.length > 0 && (
            <SurfaceCard>
              <SectionTitle
                title="Структура предупреждений нормализации"
                meta="Группировка по типу данных и причине"
              />
              <div className="mt-2">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Тип данных</TableHeadCell>
                      <TableHeadCell>Причина предупреждения</TableHeadCell>
                      <TableHeadCell align="right">Количество</TableHeadCell>
                    </>
                  }
                >
                  {overview.normalization.warningGroups.map((grp, idx) => (
                    <TableRow
                      key={`${grp.entityType}-${grp.errorCode || 'json'}-${idx}`}
                      className="cursor-pointer"
                    >
                      <TableCell emphasis>
                        <button
                          type="button"
                          onClick={() => openImportTabWithFilter('warning', grp.entityType)}
                          className="hover:underline text-left cursor-pointer"
                        >
                          {entityTypeLabel(grp.entityType)}
                        </button>
                      </TableCell>
                      <TableCell tone="secondary">{errorCodeLabel(grp.errorCode)}</TableCell>
                      <TableCell align="right" emphasis tabular>
                        {formatInt(grp.count)}
                      </TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </div>
            </SurfaceCard>
          )}

          {/* Data Quality Limitations */}
          <SurfaceCard>
            <SectionTitle
              title="Известные ограничения качества исторических данных"
              meta="Зафиксированные свойства источника"
            />
            <div className="mt-3 divide-y divide-[var(--divider)]">
              {overview.dataQualityLimitations.map((item) => (
                <div key={item.code} className="py-3 flex items-start gap-2.5">
                  {item.severity === 'warning' ? (
                    <AlertTriangle
                      className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5"
                      strokeWidth={ICON_STROKE}
                    />
                  ) : (
                    <Info
                      className="w-4 h-4 text-[var(--text-muted)] shrink-0 mt-0.5"
                      strokeWidth={ICON_STROKE}
                    />
                  )}
                  <div className="space-y-0.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[13px] font-medium text-[var(--text-primary)]">
                        {item.title}
                      </span>
                      {item.countLabel && (
                        <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                          {item.countLabel}
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-[var(--text-secondary)]">{item.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </SurfaceCard>

          {/* Cursors Table (Ingest & Normalize separated) */}
          <SurfaceCard>
            <SectionTitle
              title="Состояние потоков загрузки и нормализации (курсоры)"
              meta={`${formatInt(overview.cursors.length)} потоков`}
            />
            <div className="hidden md:block mt-2">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Поток</TableHeadCell>
                    <TableHeadCell>Этап</TableHeadCell>
                    <TableHeadCell>Состояние</TableHeadCell>
                    <TableHeadCell align="right">Показатели</TableHeadCell>
                    <TableHeadCell align="right">Последнее обновление</TableHeadCell>
                  </>
                }
              >
                {overview.cursors.map((c) => {
                  const summaryText =
                    c.category === 'ingest'
                      ? c.recordsFetched !== null
                        ? `Загружено ${formatInt(c.recordsFetched)}`
                        : 'Выполнено'
                      : `Обраб. ${formatInt(c.totalProcessed ?? 0)} · Пред. ${formatInt(c.totalWarnings ?? 0)} · Ош. ${formatInt(c.totalFailed ?? 0)}`;
                  return (
                    <TableRow key={c.streamName}>
                      <TableCell emphasis>{cursorStreamLabel(c.streamName)}</TableCell>
                      <TableCell tone="secondary">
                        {c.category === 'ingest' ? 'Историческая загрузка' : 'Нормализация'}
                      </TableCell>
                      <TableCell>
                        {c.category === 'ingest' ? (
                          <StatusText tone={c.paginationCompleted ? 'ok' : 'warn'}>
                            {c.paginationCompleted ? 'История загружена' : 'Не завершён'}
                          </StatusText>
                        ) : (
                          <StatusText tone={(c.totalFailed ?? 0) > 0 ? 'warn' : 'ok'}>
                            {(c.totalFailed ?? 0) > 0
                              ? `Завершено (${formatInt(c.totalFailed)} ош.)`
                              : 'Нормализовано'}
                          </StatusText>
                        )}
                      </TableCell>
                      <TableCell align="right" tone="secondary" tabular>
                        {summaryText}
                      </TableCell>
                      <TableCell align="right" tone="muted" tabular>
                        {formatDateTime(c.lastSyncedAt || c.updatedAt)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </DataTable>
            </div>

            <div className="md:hidden mt-2 divide-y divide-[var(--divider)]">
              {overview.cursors.map((c) => (
                <div key={c.streamName} className="py-2.5 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">
                      {cursorStreamLabel(c.streamName)}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                      {c.category === 'ingest' ? 'Загрузка' : 'Нормализация'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)] tabular-nums">
                    <span>
                      {c.category === 'ingest'
                        ? c.paginationCompleted
                          ? 'История загружена'
                          : 'Не завершён'
                        : `Обраб. ${formatInt(c.totalProcessed ?? 0)} · Ош. ${formatInt(c.totalFailed ?? 0)}`}
                    </span>
                    <span>{formatDateTime(c.lastSyncedAt || c.updatedAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          </SurfaceCard>
        </div>
      )}

      {tab === 'overview' && overviewLoading && !overview && (
        <SurfaceCard>
          <p className="text-[13px] text-[var(--text-muted)]">
            Загрузка состояния интеграций...
          </p>
        </SurfaceCard>
      )}

      {/* TAB: Import Results */}
      {tab === 'import_results' && (
        <SurfaceCard>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pb-4 border-b border-[var(--divider)]">
            <div className="md:col-span-5 relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                placeholder="Поиск по внешнему ID, коду или тексту ошибки..."
                value={importSearchInput}
                onChange={(e) => setImportSearchInput(e.target.value)}
              />
            </div>

            <div className="md:col-span-3">
              <FieldSelect
                size="sm"
                aria-label="Статус нормализации"
                value={importStatus}
                onChange={(e) => {
                  setImportStatus(e.target.value as ImportProcessingStatus | 'all');
                  setImportPage(1);
                }}
              >
                <option value="all">Все статусы</option>
                <option value="failed">Только ошибки импорта</option>
                <option value="warning">Только предупреждения</option>
                <option value="processed">Обработано</option>
                <option value="skipped_unchanged">Пропущено (без изменений)</option>
              </FieldSelect>
            </div>

            <div className="md:col-span-4">
              <FieldSelect
                size="sm"
                aria-label="Тип сущности"
                value={importEntityType}
                onChange={(e) => {
                  setImportEntityType(e.target.value);
                  setImportPage(1);
                }}
              >
                <option value="">Все типы данных</option>
                {(importData?.availableEntityTypes ?? []).map((et) => (
                  <option key={et} value={et}>
                    {entityTypeLabel(et)}
                  </option>
                ))}
              </FieldSelect>
            </div>
          </div>

          <div className="hidden md:block pt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Тип</TableHeadCell>
                  <TableHeadCell>Внешний ID</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell>Пояснение / детали</TableHeadCell>
                  <TableHeadCell align="right">Обработано</TableHeadCell>
                </>
              }
            >
              {importLoading ? (
                <TableEmptyRow colSpan={5}>Загрузка журнала нормализации...</TableEmptyRow>
              ) : !importData || importData.items.length === 0 ? (
                <TableEmptyRow colSpan={5}>Записи по заданным фильтрам не найдены.</TableEmptyRow>
              ) : (
                importData.items.map((item) => {
                  const st = importStatusInfo(item.processingStatus);
                  const details =
                    item.errorMessage ||
                    formatWarningsPreview(item.warnings) ||
                    (item.errorCode ? errorCodeLabel(item.errorCode) : '—');
                  return (
                    <TableRow key={item.id}>
                      <TableCell emphasis>{entityTypeLabel(item.entityType)}</TableCell>
                      <TableCell tone="secondary" tabular>
                        {item.externalId}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </TableCell>
                      <TableCell
                        tone="secondary"
                        className="max-w-[380px] truncate"
                      >
                        <span title={details}>{details}</span>
                      </TableCell>
                      <TableCell align="right" tone="muted" tabular>
                        {formatDateTime(item.processedAt)}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </div>

          <div className="md:hidden divide-y divide-[var(--divider)]">
            {importLoading ? (
              <div className="py-6 text-[13px] text-[var(--text-muted)]">Загрузка...</div>
            ) : !importData || importData.items.length === 0 ? (
              <div className="py-6 text-[13px] text-[var(--text-muted)]">
                Записи по заданным фильтрам не найдены.
              </div>
            ) : (
              importData.items.map((item) => {
                const st = importStatusInfo(item.processingStatus);
                const details =
                  item.errorMessage ||
                  formatWarningsPreview(item.warnings) ||
                  (item.errorCode ? errorCodeLabel(item.errorCode) : null);
                return (
                  <div key={item.id} className="py-3 space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[13px] font-medium text-[var(--text-primary)]">
                        {entityTypeLabel(item.entityType)}
                      </span>
                      <StatusText tone={st.tone}>{st.label}</StatusText>
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)] tabular-nums break-all">
                      ID: {item.externalId} · {formatDateTime(item.processedAt)}
                    </div>
                    {details && (
                      <div className="text-[12px] text-[var(--text-secondary)] break-words">
                        {details}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {importData && (
            <PaginationBar
              page={importData.pagination.page}
              totalPages={importData.pagination.totalPages}
              pageSize={importData.pagination.pageSize}
              total={importData.pagination.total}
              onPageChange={setImportPage}
              onPageSizeChange={(next) => {
                setImportPageSize(next);
                setImportPage(1);
              }}
            />
          )}
        </SurfaceCard>
      )}

      {/* TAB: Sync Runs */}
      {tab === 'sync_runs' && (
        <SurfaceCard>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pb-4 border-b border-[var(--divider)]">
            <FieldSelect
              size="sm"
              aria-label="Статус запуска"
              value={runsStatus}
              onChange={(e) => {
                setRunsStatus(e.target.value as SyncRunStatus | 'all');
                setRunsPage(1);
              }}
            >
              <option value="all">Все статусы запусков</option>
              <option value="completed">Завершён</option>
              <option value="partial_error">Частично с ошибками</option>
              <option value="failed">Ошибка запуска</option>
              <option value="running">Выполняется</option>
            </FieldSelect>

            <FieldSelect
              size="sm"
              aria-label="Поток загрузки"
              value={runsSyncType}
              onChange={(e) => {
                setRunsSyncType(e.target.value);
                setRunsPage(1);
              }}
            >
              <option value="">Все потоки загрузки</option>
              {(runsData?.availableSyncTypes ?? []).map((st) => (
                <option key={st} value={st}>
                  {syncTypeLabel(st)}
                </option>
              ))}
            </FieldSelect>
          </div>

          <div className="hidden md:block pt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Поток исторической загрузки</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell align="right">Получено</TableHeadCell>
                  <TableHeadCell align="right">Сохранено</TableHeadCell>
                  <TableHeadCell align="right">Ошибок</TableHeadCell>
                  <TableHeadCell align="right">Завершён</TableHeadCell>
                </>
              }
            >
              {runsLoading ? (
                <TableEmptyRow colSpan={6}>Загрузка истории запусков...</TableEmptyRow>
              ) : !runsData || runsData.items.length === 0 ? (
                <TableEmptyRow colSpan={6}>Запуски загрузки не найдены.</TableEmptyRow>
              ) : (
                runsData.items.map((run) => {
                  const st = syncStatusInfo(run.status);
                  return (
                    <TableRow key={run.id}>
                      <TableCell emphasis>
                        <div>{syncTypeLabel(run.syncType)}</div>
                        {run.errorSummary && (
                          <div
                            className="text-[11px] text-[var(--status-error)] truncate max-w-[300px]"
                            title={run.errorSummary}
                          >
                            {run.errorSummary}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </TableCell>
                      <TableCell align="right" tone="secondary" tabular>
                        {formatInt(run.recordsFetched)}
                      </TableCell>
                      <TableCell align="right" tone="secondary" tabular>
                        {formatInt(run.recordsUpserted)}
                      </TableCell>
                      <TableCell align="right" tone="secondary" tabular>
                        {formatInt(run.recordsFailed)}
                      </TableCell>
                      <TableCell align="right" tone="muted" tabular>
                        {formatDateTime(run.finishedAt || run.startedAt)}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </div>

          <div className="md:hidden divide-y divide-[var(--divider)]">
            {runsLoading ? (
              <div className="py-6 text-[13px] text-[var(--text-muted)]">Загрузка...</div>
            ) : !runsData || runsData.items.length === 0 ? (
              <div className="py-6 text-[13px] text-[var(--text-muted)]">
                Запуски загрузки не найдены.
              </div>
            ) : (
              runsData.items.map((run) => {
                const st = syncStatusInfo(run.status);
                return (
                  <div key={run.id} className="py-3 space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[13px] font-medium text-[var(--text-primary)]">
                        {syncTypeLabel(run.syncType)}
                      </span>
                      <StatusText tone={st.tone}>{st.label}</StatusText>
                    </div>
                    <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        Получено: {formatInt(run.recordsFetched)} · Сохр.:{' '}
                        {formatInt(run.recordsUpserted)}
                      </span>
                      <span>{formatDateTime(run.finishedAt || run.startedAt)}</span>
                    </div>
                    {run.errorSummary && (
                      <div className="text-[12px] text-[var(--status-error)] break-words">
                        {run.errorSummary}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {runsData && (
            <PaginationBar
              page={runsData.pagination.page}
              totalPages={runsData.pagination.totalPages}
              pageSize={runsData.pagination.pageSize}
              total={runsData.pagination.total}
              onPageChange={setRunsPage}
              onPageSizeChange={(next) => {
                setRunsPageSize(next);
                setRunsPage(1);
              }}
            />
          )}
        </SurfaceCard>
      )}

      {/* TAB: Background Jobs */}
      {tab === 'jobs' && (
        <SurfaceCard>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pb-4 border-b border-[var(--divider)]">
            <FieldSelect
              size="sm"
              aria-label="Статус задачи"
              value={jobsStatus}
              onChange={(e) => {
                setJobsStatus(e.target.value as BackgroundJobStatus | 'all');
                setJobsPage(1);
              }}
            >
              <option value="all">Все статусы задач</option>
              <option value="completed">Выполнена</option>
              <option value="pending">В очереди</option>
              <option value="running">Выполняется</option>
              <option value="failed">Ошибка</option>
              <option value="dead_letter">Остановлена</option>
            </FieldSelect>

            <FieldSelect
              size="sm"
              aria-label="Тип задачи"
              value={jobsType}
              onChange={(e) => {
                setJobsType(e.target.value);
                setJobsPage(1);
              }}
            >
              <option value="">Все типы задач</option>
              {(jobsData?.availableJobTypes ?? []).map((jt) => (
                <option key={jt} value={jt}>
                  {jobTypeLabel(jt)}
                </option>
              ))}
            </FieldSelect>
          </div>

          <div className="hidden md:block pt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Фоновая задача</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell align="right">Попыток</TableHeadCell>
                  <TableHeadCell align="right">Завершена</TableHeadCell>
                </>
              }
            >
              {jobsLoading ? (
                <TableEmptyRow colSpan={4}>Загрузка фоновых задач...</TableEmptyRow>
              ) : !jobsData || jobsData.items.length === 0 ? (
                <TableEmptyRow colSpan={4}>Фоновые задачи не найдены.</TableEmptyRow>
              ) : (
                jobsData.items.map((job) => {
                  const st = jobStatusInfo(job.status);
                  return (
                    <TableRow key={job.id}>
                      <TableCell emphasis>
                        <div>{jobTypeLabel(job.jobType)}</div>
                        {job.lastError && (
                          <div
                            className="text-[11px] text-[var(--status-error)] truncate max-w-[360px]"
                            title={job.lastError}
                          >
                            {job.lastError}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </TableCell>
                      <TableCell align="right" tone="secondary" tabular>
                        {job.attempts} / {job.maxAttempts}
                      </TableCell>
                      <TableCell align="right" tone="muted" tabular>
                        {formatDateTime(job.finishedAt || job.startedAt || job.createdAt)}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </div>

          <div className="md:hidden divide-y divide-[var(--divider)]">
            {jobsLoading ? (
              <div className="py-6 text-[13px] text-[var(--text-muted)]">Загрузка...</div>
            ) : !jobsData || jobsData.items.length === 0 ? (
              <div className="py-6 text-[13px] text-[var(--text-muted)]">
                Фоновые задачи не найдены.
              </div>
            ) : (
              jobsData.items.map((job) => {
                const st = jobStatusInfo(job.status);
                return (
                  <div key={job.id} className="py-3 space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[13px] font-medium text-[var(--text-primary)]">
                        {jobTypeLabel(job.jobType)}
                      </span>
                      <StatusText tone={st.tone}>{st.label}</StatusText>
                    </div>
                    <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        Попыток: {job.attempts} / {job.maxAttempts}
                      </span>
                      <span>{formatDateTime(job.finishedAt || job.startedAt || job.createdAt)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {jobsData && (
            <PaginationBar
              page={jobsData.pagination.page}
              totalPages={jobsData.pagination.totalPages}
              pageSize={jobsData.pagination.pageSize}
              total={jobsData.pagination.total}
              onPageChange={setJobsPage}
              onPageSizeChange={(next) => {
                setJobsPageSize(next);
                setJobsPage(1);
              }}
            />
          )}
        </SurfaceCard>
      )}
    </div>
  );
}
