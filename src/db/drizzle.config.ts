import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../../backend/src/infrastructure/database/ssl.ts';

dotenv.config();

const sqlHost = process.env['SQL_HOST'];
const sqlDbName = process.env['SQL_DB_NAME'];
const user = process.env['SQL_ADMIN_USER'];
const password = process.env['SQL_ADMIN_PASSWORD'];
const rawPort = process.env['SQL_PORT'];
const port = rawPort ? Number.parseInt(rawPort, 10) : undefined;

if (!sqlHost) throw new Error('SQL_HOST must be set in environment variables.');
if (!sqlDbName) throw new Error('SQL_DB_NAME must be set in environment variables.');
if (!user) throw new Error('SQL_ADMIN_USER must be set in environment variables.');
if (!password) throw new Error('SQL_ADMIN_PASSWORD must be set in environment variables.');

const sslOption = buildPostgresSslOption({
  mode: parsePostgresSslMode(process.env['SQL_SSL_MODE']),
  caCert: process.env['SQL_SSL_CA_CERT'] || undefined,
  caFile: process.env['SQL_SSL_CA_FILE'] || undefined,
  allowSelfSigned: process.env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
});

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './backend/src/db/migrations',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: {
    host: sqlHost,
    ...(port && Number.isFinite(port) ? { port } : {}),
    user,
    password,
    database: sqlDbName,
    ssl: sslOption,
  },
  verbose: true,
});
