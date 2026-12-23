import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { appConfig } from '../infrastructure/config/env.ts';
import { buildPostgresSslOption } from '../infrastructure/database/ssl.ts';
import { logger } from '../infrastructure/logging/logger.ts';
import {
  evaluateNeonCliConfigGuard,
  runNeonLivePreflight,
} from './neon-cli-guard.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runMigrations(): Promise<void> {
  const dryRun =
    process.argv.includes('--dry-run') || process.env['MIGRATE_DRY_RUN'] === 'true';

  const configCheck = evaluateNeonCliConfigGuard(appConfig, 'migrate');
  if (!configCheck.passed) {
    logger.error('Fail-closed Neon CLI guard blocked db:migrate before connecting', {
      dryRun,
      hostMasked: configCheck.hostMasked,
      database: configCheck.database,
      sslMode: configCheck.sslMode,
      checks: configCheck.checks,
      failures: configCheck.failures,
    });
    throw new Error(
      `db:migrate заблокирован fail-closed защитой Neon:\n- ${configCheck.failures.join('\n- ')}`,
    );
  }

  const host = appConfig.db.migrationHost || appConfig.db.host;
  const database = appConfig.db.migrationDatabase || appConfig.db.database;
  const user = appConfig.db.adminUser || appConfig.db.user;
  const password = appConfig.db.adminPassword || appConfig.db.password;
  const port = appConfig.db.migrationPort ?? appConfig.db.port;

  if (!host || !database || !user) {
    throw new Error(
      'Missing PostgreSQL environment variables (NEON_MIGRATION_URL / NEON_DATABASE_URL).',
    );
  }

  const sslOption = buildPostgresSslOption(appConfig.db.ssl);

  const pool = new Pool({
    host,
    ...(port && Number.isFinite(port) ? { port } : {}),
    database,
    user,
    password,
    ssl: sslOption,
    max: 2,
    connectionTimeoutMillis: 15000,
  });

  const client = await pool.connect();
  try {
    const preflight = await runNeonLivePreflight(client, appConfig, 'migrate', dryRun);
    const migrationsDir = path.resolve(__dirname, 'migrations');
    const files = (await fs.readdir(migrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    let applied = new Set<string>();
    const hasMigTable = preflight.liveChecks.appliedMigrationsCount > 0;
    if (hasMigTable) {
      const appliedRes = await client.query<{ filename: string }>(
        'SELECT filename FROM schema_migrations',
      );
      applied = new Set(appliedRes.rows.map((r) => r.filename));
    }
    const pendingMigrations = files.filter((f) => !applied.has(f));

    logger.info('Neon CLI pre-flight check result (db:migrate)', {
      passed: preflight.passed,
      dryRun,
      hostMasked: preflight.hostMasked,
      sslMode: preflight.sslMode,
      checks: preflight.checks,
      liveChecks: preflight.liveChecks,
      pendingMigrations,
      failures: preflight.failures,
    });

    if (!preflight.passed) {
      throw new Error(
        `db:migrate остановлен live pre-flight защитой Neon:\n- ${preflight.failures.join('\n- ')}`,
      );
    }

    if (dryRun) {
      logger.info('db:migrate --dry-run completed with ZERO database changes', {
        pendingMigrations,
      });
      return;
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const appliedRes = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations',
    );
    applied = new Set(appliedRes.rows.map((r) => r.filename));

    for (const filename of files) {
      if (applied.has(filename)) {
        logger.info('Migration already applied, skipping', { filename });
        continue;
      }

      const fullPath = path.resolve(migrationsDir, filename);
      const sqlText = await fs.readFile(fullPath, 'utf8');

      logger.info('Applying SQL migration', { filename });
      await client.query('BEGIN');
      try {
        await client.query(sqlText);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
          [filename],
        );
        await client.query('COMMIT');
        logger.info('SQL migration applied successfully', { filename });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
}

runMigrations()
  .then(() => {
    logger.info('db:migrate finished cleanly');
    process.exit(0);
  })
  .catch((error) => {
    logger.error('SQL migration failed', { error });
    process.exit(1);
  });
