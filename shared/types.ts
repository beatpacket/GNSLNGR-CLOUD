import type { PermissionCode, RoleCode } from './rbac.ts';

export type ThemeMode = 'light' | 'dark';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  isActive: boolean;
  roles: Array<{ code: RoleCode; name: string }>;
  permissions: PermissionCode[];
  lastLoginAt: string | null;
}

export interface BootstrapStatusResponse {
  requiresSetup: boolean;
  firebaseAuthEnabled: boolean;
}

export interface AuthSessionResponse {
  user: AuthUser;
  accessToken: string;
  expiresAt: string;
}

export interface HealthLiveResponse {
  status: 'ok';
  service: 'gunslinger-erp-api';
  version: string;
  timestamp: string;
  uptimeSeconds: number;
}

export interface HealthReadyResponse {
  status: 'ready' | 'not_ready';
  database: {
    connected: boolean;
    latencyMs: number | null;
  };
  timestamp: string;
}

export interface WorkerHeartbeatInfo {
  workerId: string;
  hostname: string | null;
  status: 'healthy' | 'draining' | 'stopped';
  activeJobsCount: number;
  startedAt: string;
  lastHeartbeatAt: string;
  isOnline: boolean;
}

export interface WorkerHealthResponse {
  status: 'online' | 'offline';
  activeWorkers: number;
  workers: WorkerHeartbeatInfo[];
  queue: {
    pending: number;
    running: number;
    completed: number;
    failed: number;
    deadLetter: number;
  };
  timestamp: string;
}

export interface SystemOverviewResponse {
  version: string;
  environment: string;
  database: {
    connected: boolean;
    latencyMs: number | null;
    engine: 'PostgreSQL';
  };
  worker: {
    status: 'online' | 'offline';
    activeWorkers: number;
    lastHeartbeatAt: string | null;
    queuePending: number;
    queueCompleted: number;
    queueFailed: number;
  };
  cloudshop: {
    status: 'not_configured';
    label: string;
    mode: 'READ ONLY (запланировано на Этапе 1)';
  };
  storage: {
    driver: 'local' | 's3';
    label: string;
  };
  counts: {
    users: number;
    roles: number;
    auditLogs: number;
    settings: number;
  };
}

export interface SystemSettingItem {
  key: string;
  value: unknown;
  description: string | null;
  updatedAt: string;
}

export interface EmployeeSummary {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  isActive: boolean;
  roles: Array<{ code: RoleCode; name: string }>;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  actorEmail: string | null;
  actorName: string | null;
  source: string;
  action: string;
  entityType: string;
  entityId: string | null;
  result: string;
  requestId: string | null;
  createdAt: string;
}

export interface BackgroundJobItem {
  id: string;
  jobType: string;
  dedupKey: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'dead_letter';
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAfter: string;
  lockedBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  result: unknown;
  createdAt: string;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}
