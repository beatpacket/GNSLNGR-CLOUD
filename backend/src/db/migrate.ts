import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../infrastructure/database/ssl.ts';
import { logger } from '../infrastructure/logging/logger.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runMigrations(): Promise<void> {
  const host = process.env['SQL_HOST'];
  const database = process.env['SQL_DB_NAME'];
  const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
  const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];
  const rawPort = process.env['SQL_PORT'];
  const port = rawPort ? Number.parseInt(rawPort, 10) : undefined;

  if (!host || !database || !user) {
    throw new Error('Missing PostgreSQL environment variables (SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER/SQL_USER).');
  }

  const sslOption = buildPostgresSslOption({
    mode: parsePostgresSslMode(process.env['SQL_SSL_MODE']),
    caCert: process.env['SQL_SSL_CA_CERT'] || undefined,
    caFile: process.env['SQL_SSL_CA_FILE'] || undefined,
    allowSelfSigned: process.env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
  });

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
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const migrationsDir = path.resolve(__dirname, 'migrations');
    const files = (await fs.readdir(migrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const appliedRes = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations',
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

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
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [filename]);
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
    logger.info('All SQL migrations completed');
    process.exit(0);
  })
  .catch((error) => {
    logger.error('SQL migration failed', { error });
    process.exit(1);
  });
