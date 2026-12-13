import dotenv from 'dotenv';
import {
  parsePostgresSslMode,
  type PostgresSslMode,
} from '../database/ssl.ts';

dotenv.config();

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
    adminUser: string | undefined;
    adminPassword: string | undefined;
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
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function loadConfig(): AppConfig {
  const rawEnv = process.env['NODE_ENV'];
  const nodeEnv: AppConfig['nodeEnv'] =
    rawEnv === 'production' || rawEnv === 'test' ? rawEnv : 'development';

  const storageDriver = process.env['STORAGE_DRIVER'] === 's3' ? 's3' : 'local';

  return {
    nodeEnv,
    port: parsePositiveInt(process.env['PORT'], 3000),
    appUrl: process.env['APP_URL'] || 'http://localhost:3000',
    runEmbeddedWorker: process.env['RUN_EMBEDDED_WORKER'] === 'true',
    db: {
      host: process.env['SQL_HOST'],
      port: parseOptionalInt(process.env['SQL_PORT']),
      database: process.env['SQL_DB_NAME'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      adminUser: process.env['SQL_ADMIN_USER'],
      adminPassword: process.env['SQL_ADMIN_PASSWORD'],
      ssl: {
        mode: parsePostgresSslMode(process.env['SQL_SSL_MODE']),
        caCert: process.env['SQL_SSL_CA_CERT'] || undefined,
        caFile: process.env['SQL_SSL_CA_FILE'] || undefined,
        allowSelfSigned: process.env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
      },
    },
    worker: {
      id:
        process.env['WORKER_ID'] ||
        `gunslinger-worker-${process.pid}`,
      pollIntervalMs: parsePositiveInt(process.env['WORKER_POLL_INTERVAL_MS'], 3000),
      heartbeatIntervalMs: parsePositiveInt(process.env['WORKER_HEARTBEAT_INTERVAL_MS'], 10000),
      staleJobTimeoutMinutes: parsePositiveInt(
        process.env['WORKER_STALE_JOB_TIMEOUT_MINUTES'],
        15,
      ),
      healthPort: parseOptionalInt(process.env['WORKER_HEALTH_PORT']) ?? null,
    },
    storage: {
      driver: storageDriver,
      localDir: process.env['LOCAL_STORAGE_DIR'] || './.runtime-storage',
      s3Endpoint: process.env['S3_ENDPOINT'] || undefined,
      s3Region: process.env['S3_REGION'] || 'ru-central1',
      s3Bucket: process.env['S3_BUCKET'] || undefined,
      s3AccessKeyId: process.env['S3_ACCESS_KEY_ID'] || undefined,
      s3SecretAccessKey: process.env['S3_SECRET_ACCESS_KEY'] || undefined,
      s3ForcePathStyle: process.env['S3_FORCE_PATH_STYLE'] !== 'false',
    },
  };
}

export const appConfig = loadConfig();
