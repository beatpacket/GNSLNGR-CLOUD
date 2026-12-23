import type { PoolClient } from 'pg';
import type { AppConfig } from '../infrastructure/config/env.ts';

/* ============================================================================
 * Fail-Closed Neon PostgreSQL CLI Guard (db:migrate & db:seed-rbac)
 *
 * Guarantees that CLI DDL migrations and RBAC seeding NEVER silently fall back
 * to legacy Cloud SQL (`cloud_sql_production_database` / `/app/cloudsql/...`)
 * when NEON_DATABASE_URL / NEON_MIGRATION_URL are absent in the shell.
 *
 * Strictly NEVER logs connection strings, endpoint IDs, passwords, or tokens.
 * ============================================================================ */

export type CliDbGuardMode = 'migrate' | 'seed-rbac';

export interface NeonCliConfigCheckResult {
  passed: boolean;
  hostMasked: string;
  sslMode: string;
  database: string;
  checks: {
    neonEnvPresent: boolean;
    neonHostAndTls: boolean;
    notLegacyDatabaseName: boolean;
  };
  failures: string[];
}

export interface NeonCliLivePreflightReport extends NeonCliConfigCheckResult {
  mode: CliDbGuardMode;
  dryRun: boolean;
  liveChecks: {
    currentDatabase: string;
    currentUser: string;
    currentSchema: string;
    inRecovery: boolean;
    canCreatePublic: boolean;
    notLegacyDatabaseName: boolean;
    hasExpectedNeonRole: boolean;
    appliedMigrationsCount: number;
    appliedMigrationsLatest: string | null;
    baselineCounts: Record<string, number | null>;
  };
}

export function maskDbHostForLog(host: string | undefined): string {
  if (!host) return 'UNSET';
  const trimmed = host.trim();
  if (!trimmed) return 'UNSET';
  if (trimmed.startsWith('/')) return 'UNIX_SOCKET_REDACTED';
  const labels = trimmed.split('.').filter(Boolean);
  if (labels.length >= 3) {
    return `***.${labels.slice(-3).join('.')}`;
  }
  return '***REDACTED***';
}

export function evaluateNeonCliConfigGuard(
  config: AppConfig,
  mode: CliDbGuardMode,
  env: NodeJS.ProcessEnv = process.env,
): NeonCliConfigCheckResult {
  const allowLegacyOverride = env['ALLOW_LEGACY_CLOUDSQL_CLI'] === 'true';
  const hasNeonMig = Boolean(env['NEON_MIGRATION_URL']?.trim());
  const hasNeonDb = Boolean(env['NEON_DATABASE_URL']?.trim());
  const useLegacyFlag = env['USE_LEGACY_CLOUDSQL'] === 'true';

  const targetHost =
    mode === 'migrate'
      ? config.db.migrationHost || config.db.host
      : config.db.host;
  const targetDatabase =
    mode === 'migrate'
      ? config.db.migrationDatabase || config.db.database || ''
      : config.db.database || '';
  const sslMode = config.db.ssl.mode;

  const neonEnvPresent = !useLegacyFlag && (hasNeonMig || hasNeonDb);
  const hostLower = (targetHost ?? '').trim().toLowerCase();
  const isUnixSocket = hostLower.startsWith('/');
  const isNeonHost = hostLower.endsWith('.neon.tech') && !isUnixSocket;
  const isStrictTls = sslMode === 'verify-full' || sslMode === 'verify-ca';
  const neonHostAndTls = isNeonHost && isStrictTls;

  const dbLower = targetDatabase.trim().toLowerCase();
  const notLegacyDatabaseName =
    Boolean(dbLower) &&
    !dbLower.startsWith('cloud_sql_') &&
    dbLower !== 'cloud_sql_production_database' &&
    dbLower !== 'cloud_sql_development_database';

  const failures: string[] = [];

  if (!allowLegacyOverride) {
    if (!neonEnvPresent) {
      failures.push(
        'Check 1 FAIL: NEON_MIGRATION_URL / NEON_DATABASE_URL не заданы в окружении CLI (или включён USE_LEGACY_CLOUDSQL=true).',
      );
    }
    if (!neonHostAndTls) {
      failures.push(
        `Check 2 FAIL: целевой хост (${maskDbHostForLog(targetHost)}) не является *.neon.tech или TLS (${sslMode}) не verify-full/verify-ca.`,
      );
    }
    if (!notLegacyDatabaseName) {
      failures.push(
        `Check 3 FAIL: целевая БД "${targetDatabase || 'UNSET'}" относится к legacy Cloud SQL или не задана.`,
      );
    }
  }

  return {
    passed: failures.length === 0,
    hostMasked: maskDbHostForLog(targetHost),
    sslMode,
    database: targetDatabase || 'UNSET',
    checks: {
      neonEnvPresent,
      neonHostAndTls,
      notLegacyDatabaseName,
    },
    failures,
  };
}

export async function runNeonLivePreflight(
  client: PoolClient,
  config: AppConfig,
  mode: CliDbGuardMode,
  dryRun: boolean,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NeonCliLivePreflightReport> {
  const cfgCheck = evaluateNeonCliConfigGuard(config, mode, env);
  const allowLegacyOverride = env['ALLOW_LEGACY_CLOUDSQL_CLI'] === 'true';

  const metaRes = await client.query<{
    db_name: string;
    db_user: string;
    db_schema: string;
    in_recovery: boolean;
    can_create_public: boolean;
  }>(`
    SELECT
      current_database() AS db_name,
      current_user AS db_user,
      current_schema() AS db_schema,
      pg_is_in_recovery() AS in_recovery,
      has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public
  `);
  const meta = metaRes.rows[0]!;

  const migTableRes = await client.query<{ exists: boolean }>(`
    SELECT (to_regclass('public.schema_migrations') IS NOT NULL) AS exists
  `);
  let appliedMigrationsCount = 0;
  let appliedMigrationsLatest: string | null = null;
  if (migTableRes.rows[0]?.exists) {
    const migRes = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations ORDER BY filename ASC',
    );
    appliedMigrationsCount = migRes.rows.length;
    appliedMigrationsLatest = migRes.rows[migRes.rows.length - 1]?.filename ?? null;
  }

  const safeTableCount = async (tableName: string): Promise<number | null> => {
    const reg = await client.query<{ exists: boolean }>(
      `SELECT (to_regclass($1) IS NOT NULL) AS exists`,
      [`public.${tableName}`],
    );
    if (!reg.rows[0]?.exists) return null;
    const cnt = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM "${tableName}"`,
    );
    return cnt.rows[0]?.cnt ?? 0;
  };

  const baseTablesRes = await client.query<{ cnt: number }>(`
    SELECT COUNT(*)::int AS cnt
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);

  const baselineCounts: Record<string, number | null> = {
    base_tables: baseTablesRes.rows[0]?.cnt ?? 0,
    products: await safeTableCount('products'),
    sales: await safeTableCount('sales'),
    returns: await safeTableCount('returns'),
    purchase_receipts: await safeTableCount('purchase_receipts'),
    stock_movements: await safeTableCount('stock_movements'),
    users: await safeTableCount('users'),
    roles: await safeTableCount('roles'),
    permissions: await safeTableCount('permissions'),
    role_permissions: await safeTableCount('role_permissions'),
  };

  const liveNotLegacyDb = !meta.db_name.toLowerCase().startsWith('cloud_sql_');
  const hasExpectedNeonRole =
    meta.db_user !== 'ai_studio_app_user' &&
    !meta.in_recovery &&
    (mode === 'migrate' ? meta.can_create_public : true);

  const failures = [...cfgCheck.failures];
  if (!allowLegacyOverride) {
    if (!liveNotLegacyDb) {
      failures.push(`Check 3 (live) FAIL: current_database()="${meta.db_name}" — legacy Cloud SQL.`);
    }
    if (!hasExpectedNeonRole) {
      failures.push(
        `Check 4 (live) FAIL: current_user="${meta.db_user}", in_recovery=${String(meta.in_recovery)}, can_create_public=${String(meta.can_create_public)}.`,
      );
    }
  }

  return {
    ...cfgCheck,
    passed: failures.length === 0,
    failures,
    mode,
    dryRun,
    liveChecks: {
      currentDatabase: meta.db_name,
      currentUser: meta.db_user,
      currentSchema: meta.db_schema,
      inRecovery: meta.in_recovery,
      canCreatePublic: meta.can_create_public,
      notLegacyDatabaseName: liveNotLegacyDb,
      hasExpectedNeonRole,
      appliedMigrationsCount,
      appliedMigrationsLatest,
      baselineCounts,
    },
  };
}
