import type {
  IntegrationImportResultsListResponse,
  IntegrationImportResultsQueryInput,
  IntegrationJobsListResponse,
  IntegrationJobsQueryInput,
  IntegrationOverviewResponse,
  IntegrationSyncRunsListResponse,
  IntegrationSyncRunsQueryInput,
} from '../../../shared/index.ts';
import { appConfig } from '../infrastructure/config/env.ts';
import { getWorkerHealthSnapshot } from '../infrastructure/queue/job-queue.ts';
import { getStorageAdapter } from '../infrastructure/storage/storage.adapter.ts';
import {
  getIntegrationsOverviewRawRepo,
  listIntegrationImportResultsRepo,
  listIntegrationJobsRepo,
  listIntegrationSyncRunsRepo,
} from '../repositories/integrations.repository.ts';
import { getSystemSettingsByKeys } from '../repositories/system.repository.ts';
import {
  parseBooleanSetting,
  parseStringSetting,
  resolveCloudShopOverviewMeta,
  resolveWorkerOverviewMode,
} from './system.service.ts';

export interface IntegrationsServiceDeps {
  getIntegrationsOverviewRawRepo: typeof getIntegrationsOverviewRawRepo;
  listIntegrationSyncRunsRepo: typeof listIntegrationSyncRunsRepo;
  listIntegrationImportResultsRepo: typeof listIntegrationImportResultsRepo;
  listIntegrationJobsRepo: typeof listIntegrationJobsRepo;
  getSystemSettingsByKeys: typeof getSystemSettingsByKeys;
  getWorkerHealthSnapshot: typeof getWorkerHealthSnapshot;
  getStorageAdapter: typeof getStorageAdapter;
  config: {
    runEmbeddedWorker: boolean;
    cloudshopTokenConfigured: boolean;
  };
}

function parseArrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function parseNumberSetting(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export async function getIntegrationsOverview(
  deps?: Partial<IntegrationsServiceDeps>,
): Promise<IntegrationOverviewResponse> {
  const overviewRepo = deps?.getIntegrationsOverviewRawRepo ?? getIntegrationsOverviewRawRepo;
  const settingsRepo = deps?.getSystemSettingsByKeys ?? getSystemSettingsByKeys;
  const workerSnapshotFn = deps?.getWorkerHealthSnapshot ?? getWorkerHealthSnapshot;
  const storageAdapterFn = deps?.getStorageAdapter ?? getStorageAdapter;
  const cfg = deps?.config ?? {
    runEmbeddedWorker: appConfig.runEmbeddedWorker,
    cloudshopTokenConfigured: Boolean(appConfig.cloudshop.apiToken),
  };

  const [raw, settingsMap, workerHealth] = await Promise.all([
    overviewRepo(),
    settingsRepo([
      'cloudshop_sync_enabled',
      'cloudshop_mirror_images_enabled',
      'erp_accounting_mode',
      'cloudshop_warehouse_allowlist',
      'cloudshop_system_customer_ids',
      'stock_freshness_threshold_minutes',
    ]),
    workerSnapshotFn(),
  ]);

  const storage = storageAdapterFn();
  const syncEnabled = parseBooleanSetting(settingsMap.get('cloudshop_sync_enabled'), false);
  const mirrorImagesEnabled = parseBooleanSetting(
    settingsMap.get('cloudshop_mirror_images_enabled'),
    false,
  );
  const accountingMode = parseStringSetting(
    settingsMap.get('erp_accounting_mode'),
    'cloudshop_transition',
  );

  const cloudshopMeta = resolveCloudShopOverviewMeta({
    syncEnabled,
    tokenConfigured: cfg.cloudshopTokenConfigured,
    rawRecordsCount: raw.rawRecordsTotal,
    syncRunsTotal: raw.syncRunsTotal,
  });

  const workerMode = resolveWorkerOverviewMode({
    activeWorkers: workerHealth.activeWorkers,
    embeddedWorkerEnabled: cfg.runEmbeddedWorker,
  });

  const ingestCursors = raw.cursors.filter((c) => c.category === 'ingest');
  const normalizeCursors = raw.cursors.filter((c) => c.category === 'normalize');
  const ingestCursorsCompleted = ingestCursors.filter((c) => c.paginationCompleted === true).length;

  const lastNormalizedAt = normalizeCursors.reduce<string | null>((latest, cursor) => {
    if (!cursor.lastSyncedAt) return latest;
    if (!latest || cursor.lastSyncedAt > latest) return cursor.lastSyncedAt;
    return latest;
  }, null);

  const statusCount = (status: 'processed' | 'warning' | 'skipped_unchanged' | 'failed'): number =>
    raw.importByStatus.find((s) => s.status === status)?.count ?? 0;

  const processedCount = statusCount('processed');
  const warningCount = statusCount('warning');
  const skippedUnchangedCount = statusCount('skipped_unchanged');
  const failedCount = statusCount('failed');

  const pendingMirrorCount =
    raw.productImagesByStatus.find((item) => item.status === 'pending')?.count ?? 0;

  const dataQualityLimitations: IntegrationOverviewResponse['dataQualityLimitations'] = [];

  if (failedCount > 0) {
    dataQualityLimitations.push({
      code: 'known_source_import_failures',
      title: 'Ненормализованные записи источника',
      severity: 'warning',
      description:
        'Небольшое число записей из CloudShop невозможно перенести без искажений (удалённый комплект в продаже и карточка покупателя с пустым именем). Они сохранены в сыром виде для прозрачности и не подменяются фиктивными объектами.',
      countLabel: `${failedCount} записей`,
    });
  }

  if (raw.dataQualityCounts.genericSupplierReceiptsCount > 0) {
    dataQualityLimitations.push({
      code: 'generic_source_supplier',
      title: 'Обобщённый поставщик в исторических поступлениях',
      severity: 'info',
      description:
        'Большинство исторических поступлений в CloudShop было оформлено на технического поставщика «Поставщик». Реальные контрагенты в этих документах источником не переданы.',
      countLabel: `${raw.dataQualityCounts.genericSupplierReceiptsCount} из ${raw.dataQualityCounts.totalReceiptsCount} поступлений`,
    });
  }

  if (raw.dataQualityCounts.anonymousSalesCount > 0) {
    dataQualityLimitations.push({
      code: 'anonymous_retail_sales',
      title: 'Обезличенные розничные продажи',
      severity: 'info',
      description:
        'Чеки, оформленные в CloudShop без выбора конкретного клиента (на системного покупателя «Розничный покупатель»), хранятся с пустым полем покупателя. Фиктивные карточки не создаются.',
      countLabel: `${raw.dataQualityCounts.anonymousSalesCount} из ${raw.dataQualityCounts.totalSalesCount} продаж`,
    });
  }

  if (raw.dataQualityCounts.allowlistSkippedCount > 0) {
    dataQualityLimitations.push({
      code: 'warehouse_allowlist_filter',
      title: 'Документы исторических складов вне списка отслеживания',
      severity: 'info',
      description:
        'Часть исторических документов CloudShop относится к старым складам, не входящим в текущий рабочий список складов ERP. Они помечены предупреждением и не влияют на текущий складской баланс.',
      countLabel: `${raw.dataQualityCounts.allowlistSkippedCount} предупреждений`,
    });
  }

  if (pendingMirrorCount > 0 && !mirrorImagesEnabled) {
    dataQualityLimitations.push({
      code: 'image_mirroring_paused',
      title: 'Зеркалирование фотографий товаров отключено',
      severity: 'info',
      description:
        'Ссылки на фотографии из CloudShop сохранены в базе, но локальное/облачное копирование медиафайлов намеренно отключено (cloudshop_mirror_images_enabled = false).',
      countLabel: `${pendingMirrorCount} фото ожидают`,
    });
  }

  const queueTotal =
    workerHealth.queue.pending +
    workerHealth.queue.running +
    workerHealth.queue.completed +
    workerHealth.queue.failed +
    workerHealth.queue.deadLetter;

  return {
    generatedAt: new Date().toISOString(),
    connection: {
      integration: 'cloudshop',
      status: cloudshopMeta.status,
      label: cloudshopMeta.label,
      accountingMode,
      readOnly: true,
      tokenConfigured: cfg.cloudshopTokenConfigured,
      syncEnabled,
      mirrorImagesEnabled,
      warehouseAllowlistCount: parseArrayLength(settingsMap.get('cloudshop_warehouse_allowlist')),
      systemCustomerIdsCount: parseArrayLength(settingsMap.get('cloudshop_system_customer_ids')),
      stockFreshnessThresholdMinutes: parseNumberSetting(
        settingsMap.get('stock_freshness_threshold_minutes'),
      ),
    },
    historicalLoad: {
      rawRecordsTotal: raw.rawRecordsTotal,
      rawByEntityType: raw.rawByEntityType,
      syncRunsTotal: raw.syncRunsTotal,
      syncRunsCompleted: raw.syncRunsCompleted,
      syncRunsPartialError: raw.syncRunsPartialError,
      syncRunsFailed: raw.syncRunsFailed,
      syncRunsRunning: raw.syncRunsRunning,
      lastSyncRunAt: raw.lastSyncRunAt,
      ingestCursorsCompleted,
      ingestCursorsTotal: ingestCursors.length,
    },
    normalization: {
      importResultsTotal: raw.importResultsTotal,
      byStatus: raw.importByStatus,
      processedCount,
      warningCount,
      skippedUnchangedCount,
      failedCount,
      normalizeCursorsTotal: normalizeCursors.length,
      lastNormalizedAt,
      warningGroups: raw.warningGroups,
      failedItems: raw.failedItems,
    },
    cursors: raw.cursors,
    workerAndJobs: {
      mode: workerMode,
      embeddedWorkerEnabled: cfg.runEmbeddedWorker,
      activeWorkers: workerHealth.activeWorkers,
      workers: workerHealth.workers,
      queue: {
        ...workerHealth.queue,
        total: queueTotal,
      },
      byJobType: raw.jobsByType,
    },
    mediaAndImages: {
      storageDriver: storage.driver,
      mirrorImagesEnabled,
      mediaFilesCount: raw.mediaFilesCount,
      productImagesTotal: raw.productImagesTotal,
      byMirrorStatus: raw.productImagesByStatus,
    },
    inventoryDiscrepanciesSeparation: raw.inventoryDiscrepancies,
    dataQualityLimitations,
  };
}

export async function getIntegrationSyncRuns(
  query: IntegrationSyncRunsQueryInput,
  deps?: Partial<IntegrationsServiceDeps>,
): Promise<IntegrationSyncRunsListResponse> {
  const repo = deps?.listIntegrationSyncRunsRepo ?? listIntegrationSyncRunsRepo;
  const { items, total, availableSyncTypes } = await repo(query);
  const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);

  return {
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    applied: {
      status: query.status,
      syncType: query.syncType ?? null,
    },
    availableSyncTypes,
  };
}

export async function getIntegrationImportResults(
  query: IntegrationImportResultsQueryInput,
  deps?: Partial<IntegrationsServiceDeps>,
): Promise<IntegrationImportResultsListResponse> {
  const repo = deps?.listIntegrationImportResultsRepo ?? listIntegrationImportResultsRepo;
  const { items, total, availableEntityTypes } = await repo(query);
  const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);

  return {
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    applied: {
      q: query.q ?? null,
      status: query.status,
      entityType: query.entityType ?? null,
    },
    availableEntityTypes,
  };
}

export async function getIntegrationJobs(
  query: IntegrationJobsQueryInput,
  deps?: Partial<IntegrationsServiceDeps>,
): Promise<IntegrationJobsListResponse> {
  const repo = deps?.listIntegrationJobsRepo ?? listIntegrationJobsRepo;
  const { items, total, availableJobTypes } = await repo(query);
  const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);

  return {
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    applied: {
      status: query.status,
      jobType: query.jobType ?? null,
    },
    availableJobTypes,
  };
}
