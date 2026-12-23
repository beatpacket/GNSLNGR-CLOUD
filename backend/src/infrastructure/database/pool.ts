import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../../db/schema/index.ts';
import { appConfig } from '../config/env.ts';
import { logger } from '../logging/logger.ts';
import { buildPostgresSslOption } from './ssl.ts';

export type AppDatabase = NodePgDatabase<typeof schema>;
export type DbTransaction = Parameters<Parameters<AppDatabase['transaction']>[0]>[0];
export type DbExecutor = Pick<
  AppDatabase,
  'select' | 'selectDistinct' | 'insert' | 'update' | 'delete' | 'execute'
>;

export class DatabaseError extends Error {
  public readonly code: string;

  constructor(message: string, cause?: unknown, code = 'DATABASE_ERROR') {
    super(message, { cause });
    this.name = 'DatabaseError';
    this.code = code;
  }
}

declare global {
  var _gunslingerPostgresPool: Pool | undefined;
}

export function isDatabaseConfigured(): boolean {
  const { host, user, database } = appConfig.db;
  return Boolean(host && user && database);
}

const TRANSIENT_IDLE_DISCONNECT_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ECONNABORTED',
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08003',
  '08006',
]);

const TRANSIENT_IDLE_DISCONNECT_PATTERN =
  /connection terminated unexpectedly|connection reset|server closed the connection unexpectedly|terminating connection due to administrator command/i;

const TRANSIENT_CONNECTION_ERROR_CODES = new Set([
  ...TRANSIENT_IDLE_DISCONNECT_CODES,
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  '53300',
  '53400',
]);

const TRANSIENT_CONNECTION_ERROR_PATTERN =
  /connection terminated unexpectedly|connection terminated due to connection timeout|timeout exceeded when trying to connect|connection reset|server closed the connection unexpectedly|terminating connection due to administrator command|the database system is starting up|sorry, too many clients already|too many connections|remaining connection slots are reserved/i;

function extractErrorChain(error: unknown, maxDepth = 6): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let i = 0; i < maxDepth && current && typeof current === 'object'; i += 1) {
    chain.push(current);
    current = 'cause' in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return chain;
}

export function isExpectedIdleDisconnectError(error: unknown): boolean {
  for (const item of extractErrorChain(error)) {
    const code = 'code' in (item as object) ? String((item as { code?: unknown }).code ?? '') : '';
    if (code && TRANSIENT_IDLE_DISCONNECT_CODES.has(code)) return true;
    const message =
      'message' in (item as object) ? String((item as { message?: unknown }).message ?? '') : '';
    if (TRANSIENT_IDLE_DISCONNECT_PATTERN.test(message)) return true;
  }
  return false;
}

export function isTransientDatabaseConnectionError(error: unknown): boolean {
  for (const item of extractErrorChain(error)) {
    const code = 'code' in (item as object) ? String((item as { code?: unknown }).code ?? '') : '';
    if (code && TRANSIENT_CONNECTION_ERROR_CODES.has(code)) return true;
    const message =
      'message' in (item as object) ? String((item as { message?: unknown }).message ?? '') : '';
    if (TRANSIENT_CONNECTION_ERROR_PATTERN.test(message)) return true;
  }
  return false;
}

export function extractMissingSchemaInfo(
  error: unknown,
): { pgCode: '42P01' | '42703'; message: string } | null {
  for (const item of extractErrorChain(error)) {
    const code = 'code' in (item as object) ? String((item as { code?: unknown }).code ?? '') : '';
    if (code === '42P01' || code === '42703') {
      const message =
        'message' in (item as object) ? String((item as { message?: unknown }).message ?? '') : '';
      return { pgCode: code, message };
    }
  }
  return null;
}

export async function withTransientDbRetry<T>(
  operation: () => Promise<T>,
  options: { maxRetries?: number; retryDelayMs?: number } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 1;
  const retryDelayMs = options.retryDelayMs ?? 500;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxRetries || !isTransientDatabaseConnectionError(error)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
    }
  }

  throw lastError;
}

export function createPool(): Pool {
  if (!global._gunslingerPostgresPool) {
    const { host, port, user, password, database, poolMax, ssl } = appConfig.db;
    const sslOption = buildPostgresSslOption(ssl);

    global._gunslingerPostgresPool = new Pool({
      host,
      ...(port ? { port } : {}),
      user,
      password,
      database,
      ssl: sslOption,
      max: poolMax,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 30000,
      allowExitOnIdle: true,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });

    global._gunslingerPostgresPool.on('error', (err) => {
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : undefined;
      if (isExpectedIdleDisconnectError(err)) {
        logger.warn('Idle PostgreSQL pool client disconnected; pool will reconnect on next query', {
          ...(pgCode ? { pgCode } : {}),
          error: err,
        });
        return;
      }
      logger.error('Unexpected error on idle PostgreSQL pool client', {
        ...(pgCode ? { pgCode } : {}),
        error: err,
      });
    });
  }

  return global._gunslingerPostgresPool;
}

export const pool = createPool();
export const db: AppDatabase = drizzle(pool, { schema });

export async function withTransaction<T>(
  callback: (tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  try {
    return await db.transaction(async (tx) => callback(tx));
  } catch (error) {
    if (error instanceof DatabaseError) {
      throw error;
    }
    const pgCode =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : undefined;
    logger.error('PostgreSQL transaction failed', { pgCode, error });
    throw error;
  }
}

export async function checkDatabaseHealth(): Promise<{
  connected: boolean;
  latencyMs: number | null;
}> {
  if (!isDatabaseConfigured()) {
    return { connected: false, latencyMs: null };
  }
  const started = Date.now();
  try {
    await db.execute(sql`SELECT 1`);
    return {
      connected: true,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    logger.error('PostgreSQL readiness check failed', { error });
    return {
      connected: false,
      latencyMs: null,
    };
  }
}

export async function closePool(): Promise<void> {
  if (global._gunslingerPostgresPool) {
    await global._gunslingerPostgresPool.end();
    global._gunslingerPostgresPool = undefined;
  }
}
