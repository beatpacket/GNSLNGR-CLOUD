import { APP_VERSION, type SystemOverviewResponse } from '../../../shared/index.ts';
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
  getFoundationCounts,
  getSystemSetting,
  listSystemSettings,
  upsertSystemSetting,
} from '../repositories/system.repository.ts';
import { AppError } from './auth.service.ts';

export async function getSystemOverview(): Promise<SystemOverviewResponse> {
  const [dbHealth, workerHealth, counts] = await Promise.all([
    checkDatabaseHealth(),
    getWorkerHealthSnapshot(),
    getFoundationCounts(),
  ]);

  const latestHeartbeat = workerHealth.workers[0]?.lastHeartbeatAt ?? null;

  return {
    version: APP_VERSION,
    environment: appConfig.nodeEnv,
    database: {
      connected: dbHealth.connected,
      latencyMs: dbHealth.latencyMs,
      engine: 'PostgreSQL',
    },
    worker: {
      status: workerHealth.status,
      activeWorkers: workerHealth.activeWorkers,
      lastHeartbeatAt: latestHeartbeat,
      queuePending: workerHealth.queue.pending,
      queueCompleted: workerHealth.queue.completed,
      queueFailed: workerHealth.queue.failed + workerHealth.queue.deadLetter,
    },
    cloudshop: {
      status: 'not_configured',
      label: 'Ожидает настройки',
      mode: 'READ ONLY (запланировано на Этапе 1)',
    },
    storage: (() => {
      const adapter = getStorageAdapter();
      return {
        driver: adapter.driver,
        label: adapter.label,
      };
    })(),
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
