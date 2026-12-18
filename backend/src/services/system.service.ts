import {
  APP_VERSION,
  type CloudShopOverviewStatus,
  type PermissionCode,
  type SystemOverviewResponse,
  type WorkerOverviewMode,
} from '../../../shared/index.ts';
import { appConfig } from '../infrastructure/config/env.ts';
import { checkDatabaseHealth } from '../infrastructure/database/pool.ts';
import {
  enqueueJob,
  getWorkerHealthSnapshot,
  listRecentJobs,
} from '../infrastructure/queue/job-queue.ts';
import { getStorageAdapter } from '../infrastructure/storage/storage.adapter.ts';
import { listRecentAuditLogs, writeAuditLog } from '../repositories/audit.repository.ts';
import { listEmployeesWithRoles } from '../repositories/auth.repository.ts';
import {
  getCatalogOverviewStats,
  getCloudShopOverviewStats,
  getDocumentsOverviewStats,
  getFoundationCounts,
  getInventoryOverviewStats,
  getStorageMediaStats,
  getSystemSetting,
  getSystemSettingsByKeys,
  listSystemSettings,
  upsertSystemSetting,
} from '../repositories/system.repository.ts';
import { AppError } from './auth.service.ts';

export function parseBooleanSetting(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return fallback;
}

export function parseStringSetting(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return fallback;
}

export function resolveWorkerOverviewMode(params: {
  activeWorkers: number;
  embeddedWorkerEnabled: boolean;
}): WorkerOverviewMode {
  if (params.activeWorkers > 0) return 'online';
  if (!params.embeddedWorkerEnabled) return 'external_idle';
  return 'offline';
}

export function resolveCloudShopOverviewMeta(params: {
  syncEnabled: boolean;
  tokenConfigured: boolean;
  rawRecordsCount: number;
  syncRunsTotal: number;
}): {
  status: CloudShopOverviewStatus;
  label: string;
  mode: string;
} {
  if (params.syncEnabled) {
    return {
      status: 'sync_enabled',
      label: 'Подключён · регулярная синхронизация включена',
      mode: 'READ ONLY · регулярный опрос активен',
    };
  }

  if (params.rawRecordsCount > 0 || params.syncRunsTotal > 0) {
    return {
      status: 'historical_readonly',
      label: 'Источник исторических данных · регулярная синхронизация отключена',
      mode: 'READ ONLY · история загружена в PostgreSQL',
    };
  }

  if (params.tokenConfigured) {
    return {
      status: 'configured_idle',
      label: 'Подключён · импорт ещё не запускался',
      mode: 'READ ONLY · регулярная синхронизация отключена',
    };
  }

  return {
    status: 'not_configured',
    label: 'Не настроен',
    mode: 'READ ONLY · токен CloudShop не задан',
  };
}

export interface SystemOverviewDeps {
  checkDatabaseHealth: typeof checkDatabaseHealth;
  getWorkerHealthSnapshot: typeof getWorkerHealthSnapshot;
  getFoundationCounts: typeof getFoundationCounts;
  getSystemSettingsByKeys: typeof getSystemSettingsByKeys;
  getCloudShopOverviewStats: typeof getCloudShopOverviewStats;
  getStorageMediaStats: typeof getStorageMediaStats;
  getCatalogOverviewStats: typeof getCatalogOverviewStats;
  getInventoryOverviewStats: typeof getInventoryOverviewStats;
  getDocumentsOverviewStats: typeof getDocumentsOverviewStats;
  getStorageAdapter: typeof getStorageAdapter;
  config: {
    nodeEnv: string;
    runEmbeddedWorker: boolean;
    cloudshopTokenConfigured: boolean;
  };
}

export async function getSystemOverview(
  permissions?: readonly PermissionCode[],
  deps?: Partial<SystemOverviewDeps>,
): Promise<SystemOverviewResponse> {
  const d: SystemOverviewDeps = {
    checkDatabaseHealth: deps?.checkDatabaseHealth ?? checkDatabaseHealth,
    getWorkerHealthSnapshot: deps?.getWorkerHealthSnapshot ?? getWorkerHealthSnapshot,
    getFoundationCounts: deps?.getFoundationCounts ?? getFoundationCounts,
    getSystemSettingsByKeys: deps?.getSystemSettingsByKeys ?? getSystemSettingsByKeys,
    getCloudShopOverviewStats: deps?.getCloudShopOverviewStats ?? getCloudShopOverviewStats,
    getStorageMediaStats: deps?.getStorageMediaStats ?? getStorageMediaStats,
    getCatalogOverviewStats: deps?.getCatalogOverviewStats ?? getCatalogOverviewStats,
    getInventoryOverviewStats: deps?.getInventoryOverviewStats ?? getInventoryOverviewStats,
    getDocumentsOverviewStats: deps?.getDocumentsOverviewStats ?? getDocumentsOverviewStats,
    getStorageAdapter: deps?.getStorageAdapter ?? getStorageAdapter,
    config: deps?.config ?? {
      nodeEnv: appConfig.nodeEnv,
      runEmbeddedWorker: appConfig.runEmbeddedWorker,
      cloudshopTokenConfigured: Boolean(appConfig.cloudshop.apiToken),
    },
  };

  const permSet = permissions ? new Set<PermissionCode>(permissions) : null;
  const canReadProducts = permSet ? permSet.has('products.read') : true;
  const canReadCustomers = permSet ? permSet.has('customers.read') : true;
  const canReadPurchases = permSet ? permSet.has('purchases.read') : true;
  const canReadInventory = permSet ? permSet.has('inventory.read') : true;
  const canReadDocuments = permSet
    ? permSet.has('documents.read') || permSet.has('sales.read') || permSet.has('purchases.read')
    : true;

  const [
    dbHealth,
    workerHealth,
    counts,
    settingsMap,
    cloudshopStats,
    storageStats,
    catalogStats,
    inventoryStats,
    documentsStats,
  ] = await Promise.all([
    d.checkDatabaseHealth(),
    d.getWorkerHealthSnapshot(),
    d.getFoundationCounts(),
    d.getSystemSettingsByKeys([
      'cloudshop_sync_enabled',
      'cloudshop_mirror_images_enabled',
      'erp_accounting_mode',
      'store_timezone',
    ]),
    d.getCloudShopOverviewStats(),
    d.getStorageMediaStats(),
    canReadProducts
      ? d.getCatalogOverviewStats({
          includeCustomers: canReadCustomers,
          includeSuppliers: canReadPurchases,
        })
      : Promise.resolve(null),
    canReadInventory ? d.getInventoryOverviewStats() : Promise.resolve(null),
    canReadDocuments ? d.getDocumentsOverviewStats() : Promise.resolve(null),
  ]);

  const latestWorker = workerHealth.workers[0] ?? null;
  const syncEnabled = parseBooleanSetting(settingsMap.get('cloudshop_sync_enabled'), false);
  const mirrorImagesEnabled = parseBooleanSetting(
    settingsMap.get('cloudshop_mirror_images_enabled'),
    false,
  );
  const storeTimezone = parseStringSetting(settingsMap.get('store_timezone'), 'Europe/Samara');
  const accountingMode = parseStringSetting(
    settingsMap.get('erp_accounting_mode'),
    'cloudshop_transition',
  );
  const tokenConfigured = d.config.cloudshopTokenConfigured;

  const cloudshopMeta = resolveCloudShopOverviewMeta({
    syncEnabled,
    tokenConfigured,
    rawRecordsCount: cloudshopStats.rawRecordsCount,
    syncRunsTotal: cloudshopStats.syncRunsTotal,
  });

  const workerMode = resolveWorkerOverviewMode({
    activeWorkers: workerHealth.activeWorkers,
    embeddedWorkerEnabled: d.config.runEmbeddedWorker,
  });

  const adapter = d.getStorageAdapter();

  return {
    version: APP_VERSION,
    environment: d.config.nodeEnv,
    storeTimezone,
    accountingMode,
    generatedAt: new Date().toISOString(),
    database: {
      connected: dbHealth.connected,
      latencyMs: dbHealth.latencyMs,
      engine: 'PostgreSQL',
    },
    worker: {
      status: workerHealth.status,
      mode: workerMode,
      embeddedWorkerEnabled: d.config.runEmbeddedWorker,
      activeWorkers: workerHealth.activeWorkers,
      lastWorkerId: latestWorker?.workerId ?? null,
      lastWorkerStatus: latestWorker?.status ?? null,
      lastHeartbeatAt: latestWorker?.lastHeartbeatAt ?? null,
      queuePending: workerHealth.queue.pending,
      queueRunning: workerHealth.queue.running,
      queueCompleted: workerHealth.queue.completed,
      queueFailed: workerHealth.queue.failed + workerHealth.queue.deadLetter,
    },
    cloudshop: {
      status: cloudshopMeta.status,
      label: cloudshopMeta.label,
      mode: cloudshopMeta.mode,
      readOnly: true,
      syncEnabled,
      mirrorImagesEnabled,
      tokenConfigured,
      lastSyncAt: cloudshopStats.lastSyncAt,
      lastImportStatus: cloudshopStats.lastImportStatus,
      rawRecordsCount: cloudshopStats.rawRecordsCount,
      syncRunsTotal: cloudshopStats.syncRunsTotal,
      cursorsTotal: cloudshopStats.cursorsTotal,
      cursorsPending: cloudshopStats.cursorsPending,
      importResultsTotal: cloudshopStats.importResultsTotal,
      importWarningsCount: cloudshopStats.importWarningsCount,
      importFailedCount: cloudshopStats.importFailedCount,
    },
    storage: {
      driver: adapter.driver,
      label: adapter.label,
      mediaFilesCount: storageStats.mediaFilesCount,
      productImagesTotal: storageStats.productImagesTotal,
      productImagesPendingMirror: storageStats.productImagesPendingMirror,
    },
    catalog: catalogStats,
    inventory: inventoryStats,
    documents: documentsStats,
    counts,
  };
}

export async function getSettingsList() {
  return listSystemSettings();
}

export async function updateSettingByKey(params: {
  key: string;
  value: unknown;
  description?: string;
  actorUserId: string;
  requestId?: string;
}) {
  const cleanKey = params.key.trim();
  if (!/^[a-z0-9_.-]{2,64}$/.test(cleanKey)) {
    throw new AppError(400, 'INVALID_SETTING_KEY', 'Недопустимый ключ настройки');
  }

  const prev = await getSystemSetting(cleanKey);
  const updated = await upsertSystemSetting({
    key: cleanKey,
    value: params.value,
    description: params.description,
    updatedByUserId: params.actorUserId,
  });

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'web_ui',
    action: 'settings.update',
    entityType: 'system_setting',
    oldValues: prev ? { key: prev.key, value: prev.value } : null,
    newValues: { key: updated.key, value: updated.value },
    result: 'success',
    requestId: params.requestId,
  });

  return updated;
}

export async function enqueueInternalTestJob(params: {
  note?: string;
  actorUserId: string;
  requestId?: string;
}) {
  const result = await enqueueJob({
    jobType: 'system.noop_test',
    payload: {
      note: params.note || 'Проверка очереди фоновых задач',
      requestedByUserId: params.actorUserId,
      requestedAt: new Date().toISOString(),
    },
    priority: 50,
    maxAttempts: 3,
  });

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'web_ui',
    action: 'worker.enqueue_test_job',
    entityType: 'background_job',
    entityId: result.id,
    newValues: { jobType: 'system.noop_test', note: params.note || null },
    result: 'success',
    requestId: params.requestId,
  });

  return result;
}

export async function getAuditLogs(limit = 30) {
  return listRecentAuditLogs(Math.min(Math.max(limit, 1), 100));
}

export async function getEmployeesDirectory() {
  return listEmployeesWithRoles();
}

export async function getRecentBackgroundJobs(limit = 25) {
  return listRecentJobs(Math.min(Math.max(limit, 1), 100));
}
