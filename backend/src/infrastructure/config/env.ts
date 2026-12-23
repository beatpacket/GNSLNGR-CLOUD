import fs from 'node:fs';
import net from 'node:net';
import dotenv from 'dotenv';
import {
  parsePostgresSslMode,
  type PostgresSslMode,
} from '../database/ssl.ts';

dotenv.config();

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  appUrl: string;
  runEmbeddedWorker: boolean;
  db: {
    host: string | undefined;
    port: number | undefined;
    database: string | undefined;
    user: string | undefined;
    password: string | undefined;
    migrationHost: string | undefined;
    migrationPort: number | undefined;
    migrationDatabase: string | undefined;
    adminUser: string | undefined;
    adminPassword: string | undefined;
    poolMax: number;
    ssl: {
      mode: PostgresSslMode;
      caCert: string | undefined;
      caFile: string | undefined;
      allowSelfSigned: boolean;
    };
  };
  worker: {
    id: string;
    pollIntervalMs: number;
    heartbeatIntervalMs: number;
    staleJobTimeoutMinutes: number;
    healthPort: number | null;
  };
  storage: {
    driver: 'local' | 's3';
    localDir: string;
    s3Endpoint: string | undefined;
    s3Region: string;
    s3Bucket: string | undefined;
    s3AccessKeyId: string | undefined;
    s3SecretAccessKey: string | undefined;
    s3ForcePathStyle: boolean;
  };
  cloudshop: {
    apiToken: string | undefined;
    timeoutMs: number;
    maxResponseBytes: number;
    rateLimitPerMinute: number;
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseNodeEnv(raw: string | undefined): AppConfig['nodeEnv'] {
  if (!raw || !raw.trim()) return 'development';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'development' || normalized === 'production' || normalized === 'test') {
    return normalized;
  }
  throw new ConfigurationError(
    `Некорректное значение NODE_ENV="${raw}". Допустимые значения: development, production, test.`,
  );
}

function parseStorageDriver(raw: string | undefined): 'local' | 's3' {
  if (!raw || !raw.trim()) return 'local';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'local' || normalized === 's3') {
    return normalized;
  }
  throw new ConfigurationError(
    `Некорректное значение STORAGE_DRIVER="${raw}". Допустимые значения: local, s3.`,
  );
}

/**
 * Returns true ONLY for same-host transports:
 * - Unix domain sockets (e.g. Cloud SQL Auth Proxy `/cloudsql/...` or `/var/run/postgresql`);
 * - Loopback addresses (`localhost`, `127.0.0.0/8`, `::1`, `[::1]`).
 *
 * RFC1918 private IP ranges (10/8, 172.16/12, 192.168/16) are intentionally NOT treated
 * as trusted local hosts because PaaS VPC / cloud overlay networks are still remote network links.
 */
export function isLocalDbHost(host: string): boolean {
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return true; // Unix domain socket (e.g. Cloud SQL Auth Proxy)
  if (trimmed === 'localhost' || trimmed === '::1' || trimmed === '[::1]') return true;
  if (net.isIPv4(trimmed) && trimmed.startsWith('127.')) return true;
  return false;
}

function parseManagedPostgresUrl(rawUrl: string): {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigurationError('Некорректный формат NEON_DATABASE_URL / NEON_MIGRATION_URL.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new ConfigurationError(
      'NEON_DATABASE_URL / NEON_MIGRATION_URL должен использовать протокол postgres:// или postgresql://.',
    );
  }
  const database = parsed.pathname.replace(/^\//, '').trim();
  const host = parsed.hostname.replace('-pooler.', '.').trim();
  const user = decodeURIComponent(parsed.username || '').trim();
  const password = decodeURIComponent(parsed.password || '');
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 5432;

  if (!host || !database || !user || !password || !Number.isFinite(port)) {
    throw new ConfigurationError(
      'NEON_DATABASE_URL / NEON_MIGRATION_URL должен содержать host, database, user и password.',
    );
  }

  return { host, port, database, user, password };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = parseNodeEnv(env['NODE_ENV']);
  const storageDriver = parseStorageDriver(env['STORAGE_DRIVER']);
  const defaultPoolMax = nodeEnv === 'production' ? 10 : 4;
  const useLegacyCloudSql = env['USE_LEGACY_CLOUDSQL'] === 'true';
  const rawNeonAppUrl = useLegacyCloudSql
    ? undefined
    : env['NEON_DATABASE_URL']?.trim() || undefined;
  const rawNeonMigrationUrl = useLegacyCloudSql
    ? undefined
    : env['NEON_MIGRATION_URL']?.trim() || undefined;
  const neonAppDb = rawNeonAppUrl ? parseManagedPostgresUrl(rawNeonAppUrl) : null;
  const neonMigrationDb = rawNeonMigrationUrl
    ? parseManagedPostgresUrl(rawNeonMigrationUrl)
    : null;
  const activeRuntimeNeonDb = neonAppDb ?? neonMigrationDb;
  const activeMigrationNeonDb = neonMigrationDb ?? neonAppDb;

  const rawDbName = env['SQL_DB_NAME']?.trim() || undefined;
  // Legacy fallback while AI Studio's managed Cloud SQL instance holds
  // `cloud_sql_development_database` locked at `datconnlimit = 0`.
  const resolvedDbName = activeRuntimeNeonDb
    ? activeRuntimeNeonDb.database
    : env['SQL_DB_NAME_OVERRIDE']?.trim() ||
      (nodeEnv === 'development' && rawDbName === 'cloud_sql_development_database'
        ? 'cloud_sql_production_database'
        : rawDbName);

  const explicitSslMode = env['SQL_SSL_MODE']?.trim();
  const resolvedSslMode: PostgresSslMode = explicitSslMode
    ? parsePostgresSslMode(explicitSslMode)
    : activeRuntimeNeonDb
      ? 'verify-full'
      : 'disable';

  const fallbackHost = env['SQL_HOST']?.trim() || undefined;
  const fallbackPort = parseOptionalInt(env['SQL_PORT']);

  return {
    nodeEnv,
    port: parsePositiveInt(env['PORT'], 3000),
    appUrl: (env['APP_URL'] || 'http://localhost:3000').trim(),
    runEmbeddedWorker: env['RUN_EMBEDDED_WORKER'] === 'true',
    db: {
      host: activeRuntimeNeonDb ? activeRuntimeNeonDb.host : fallbackHost,
      port: activeRuntimeNeonDb ? activeRuntimeNeonDb.port : fallbackPort,
      database: resolvedDbName,
      user: activeRuntimeNeonDb ? activeRuntimeNeonDb.user : env['SQL_USER']?.trim() || undefined,
      password: activeRuntimeNeonDb
        ? activeRuntimeNeonDb.password
        : env['SQL_PASSWORD'] || undefined,
      migrationHost: activeMigrationNeonDb ? activeMigrationNeonDb.host : fallbackHost,
      migrationPort: activeMigrationNeonDb ? activeMigrationNeonDb.port : fallbackPort,
      migrationDatabase: activeMigrationNeonDb ? activeMigrationNeonDb.database : resolvedDbName,
      adminUser: activeMigrationNeonDb
        ? activeMigrationNeonDb.user
        : env['SQL_ADMIN_USER']?.trim() || undefined,
      adminPassword: activeMigrationNeonDb
        ? activeMigrationNeonDb.password
        : env['SQL_ADMIN_PASSWORD'] || undefined,
      poolMax: Math.min(50, parsePositiveInt(env['SQL_POOL_MAX'], defaultPoolMax)),
      ssl: {
        mode: resolvedSslMode,
        caCert: env['SQL_SSL_CA_CERT'] || undefined,
        caFile: env['SQL_SSL_CA_FILE']?.trim() || undefined,
        allowSelfSigned: env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
      },
    },
    worker: {
      id: env['WORKER_ID']?.trim() || `gunslinger-worker-${process.pid}`,
      pollIntervalMs: parsePositiveInt(env['WORKER_POLL_INTERVAL_MS'], 3000),
      heartbeatIntervalMs: parsePositiveInt(env['WORKER_HEARTBEAT_INTERVAL_MS'], 10000),
      staleJobTimeoutMinutes: parsePositiveInt(
        env['WORKER_STALE_JOB_TIMEOUT_MINUTES'],
        15,
      ),
      healthPort: parseOptionalInt(env['WORKER_HEALTH_PORT']) ?? null,
    },
    storage: {
      driver: storageDriver,
      localDir: env['LOCAL_STORAGE_DIR']?.trim() || './.runtime-storage',
      s3Endpoint: env['S3_ENDPOINT']?.trim() || undefined,
      s3Region: env['S3_REGION']?.trim() || 'ru-central1',
      s3Bucket: env['S3_BUCKET']?.trim() || undefined,
      s3AccessKeyId: env['S3_ACCESS_KEY_ID']?.trim() || undefined,
      s3SecretAccessKey: env['S3_SECRET_ACCESS_KEY']?.trim() || undefined,
      s3ForcePathStyle: env['S3_FORCE_PATH_STYLE'] !== 'false',
    },
    cloudshop: {
      apiToken: env['CLOUDSHOP_API_TOKEN']?.trim() || undefined,
      timeoutMs: parsePositiveInt(env['CLOUDSHOP_TIMEOUT_MS'], 30000),
      maxResponseBytes: parsePositiveInt(env['CLOUDSHOP_MAX_RESPONSE_BYTES'], 16 * 1024 * 1024),
      rateLimitPerMinute: Math.min(45, parsePositiveInt(env['CLOUDSHOP_RATE_LIMIT_PER_MIN'], 45)),
    },
  };
}

/**
 * Validates runtime configuration and prevents silently starting production with unsafe settings.
 * Returns non-fatal operational warnings (for example, using local storage in staging/initial PaaS).
 */
export function validateRuntimeConfig(config: AppConfig): { warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  let parsedAppUrl: URL | null = null;
  try {
    parsedAppUrl = new URL(config.appUrl);
    if (parsedAppUrl.protocol !== 'http:' && parsedAppUrl.protocol !== 'https:') {
      errors.push('APP_URL должен использовать протокол http:// или https://');
    }
  } catch {
    errors.push('APP_URL должен содержать корректный URL');
  }

  if (config.db.ssl.caFile) {
    try {
      if (!fs.statSync(config.db.ssl.caFile).isFile()) {
        errors.push(`Путь SQL_SSL_CA_FILE не является файлом: ${config.db.ssl.caFile}`);
      }
    } catch {
      errors.push(`Файл сертификата SQL_SSL_CA_FILE не найден: ${config.db.ssl.caFile}`);
    }
  }

  const hasS3AccessKey = Boolean(config.storage.s3AccessKeyId);
  const hasS3SecretKey = Boolean(config.storage.s3SecretAccessKey);
  if (hasS3AccessKey !== hasS3SecretKey) {
    errors.push('S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY должны задаваться вместе');
  }

  if (config.storage.s3Endpoint) {
    try {
      const endpointUrl = new URL(config.storage.s3Endpoint);
      if (endpointUrl.protocol !== 'http:' && endpointUrl.protocol !== 'https:') {
        errors.push('S3_ENDPOINT должен использовать протокол http:// или https://');
      } else if (config.nodeEnv === 'production' && endpointUrl.protocol !== 'https:') {
        errors.push('В production S3_ENDPOINT обязан использовать HTTPS');
      }
    } catch {
      errors.push('S3_ENDPOINT должен содержать корректный URL');
    }
  }

  if (config.nodeEnv === 'production') {
    if (!config.db.host || !config.db.database || !config.db.user || !config.db.password) {
      errors.push(
        'В production обязательны параметры PostgreSQL: SQL_HOST, SQL_DB_NAME, SQL_USER, SQL_PASSWORD',
      );
    }

    if (config.db.ssl.allowSelfSigned) {
      errors.push(
        'В production запрещён SQL_SSL_ALLOW_SELF_SIGNED=true; используйте SQL_SSL_MODE=verify-full или verify-ca с доверенным CA',
      );
    }

    if (
      config.db.host &&
      config.db.ssl.mode === 'disable' &&
      !isLocalDbHost(config.db.host)
    ) {
      errors.push(
        'В production запрещено отключать TLS (SQL_SSL_MODE=disable) при подключении к удалённому или частному сетевому хосту PostgreSQL; используйте verify-full, verify-ca или Unix socket',
      );
    }

    if (
      config.db.ssl.mode === 'verify-ca' &&
      !config.db.ssl.caCert?.trim() &&
      !config.db.ssl.caFile
    ) {
      errors.push(
        'В production режим SQL_SSL_MODE=verify-ca требует явного корневого сертификата (SQL_SSL_CA_CERT или SQL_SSL_CA_FILE); для публичных CA используйте SQL_SSL_MODE=verify-full',
      );
    }

    if (config.storage.driver === 's3' && !config.storage.s3Bucket) {
      errors.push('При STORAGE_DRIVER=s3 в production обязательна переменная S3_BUCKET');
    }

    if (config.storage.driver === 'local') {
      warnings.push(
        'STORAGE_DRIVER=local в production: файловая система PaaS-контейнера эфемерна; для постоянных файлов переключитесь на STORAGE_DRIVER=s3',
      );
    }

    if (parsedAppUrl && parsedAppUrl.protocol !== 'https:') {
      warnings.push('APP_URL в production использует не-HTTPS протокол');
    }
  }

  if (errors.length > 0) {
    throw new ConfigurationError(`Некорректная конфигурация приложения:\n- ${errors.join('\n- ')}`);
  }

  return { warnings };
}

export const appConfig = loadConfig();
