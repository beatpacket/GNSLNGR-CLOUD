import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../../db/schema/index.ts';
import { appConfig } from '../config/env.ts';
import { logger } from '../logging/logger.ts';
import { buildPostgresSslOption } from './ssl.ts';

export type AppDatabase = NodePgDatabase<typeof schema>;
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

export function createPool(): Pool {
  if (!global._gunslingerPostgresPool) {
    const { host, port, user, password, database, ssl } = appConfig.db;
    const sslOption = buildPostgresSslOption(ssl);

    global._gunslingerPostgresPool = new Pool({
      host,
      ...(port ? { port } : {}),
      user,
      password,
      database,
      ssl: sslOption,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });

    global._gunslingerPostgresPool.on('error', (err) => {
      logger.error('Unexpected error on idle PostgreSQL pool client', {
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
