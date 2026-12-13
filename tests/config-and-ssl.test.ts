import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ConfigurationError,
  isLocalDbHost,
  loadConfig,
  validateRuntimeConfig,
} from '../backend/src/infrastructure/config/env.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';

describe('PostgreSQL SSL configuration', () => {
  it('parses valid SSL modes and rejects typos instead of silently disabling TLS', () => {
    assert.equal(parsePostgresSslMode(undefined), 'disable');
    assert.equal(parsePostgresSslMode(''), 'disable');
    assert.equal(parsePostgresSslMode('disable'), 'disable');
    assert.equal(parsePostgresSslMode('require'), 'require');
    assert.equal(parsePostgresSslMode('verify-ca'), 'verify-ca');
    assert.equal(parsePostgresSslMode('VERIFY-FULL'), 'verify-full');

    assert.throws(() => parsePostgresSslMode('verify_full'));
    assert.throws(() => parsePostgresSslMode('true'));
    assert.throws(() => parsePostgresSslMode('prefer'));
  });

  it('builds safe TLS options per mode and rejects empty CA files', async () => {
    assert.equal(buildPostgresSslOption({ mode: 'disable' }), false);

    assert.deepEqual(buildPostgresSslOption({ mode: 'verify-full' }), {
      rejectUnauthorized: true,
    });

    const verifyCa = buildPostgresSslOption({
      mode: 'verify-ca',
      caCert: '-----BEGIN CERTIFICATE-----\\nTEST\\n-----END CERTIFICATE-----',
    });
    assert.equal(typeof verifyCa, 'object');
    assert.equal((verifyCa as { rejectUnauthorized?: boolean }).rejectUnauthorized, true);
    assert.equal(
      (verifyCa as { ca?: string }).ca,
      '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----',
    );
    assert.equal(typeof (verifyCa as { checkServerIdentity?: unknown }).checkServerIdentity, 'function');

    // require keeps certificate verification enabled unless explicitly overridden
    assert.deepEqual(buildPostgresSslOption({ mode: 'require' }), {
      rejectUnauthorized: true,
    });
    assert.deepEqual(
      buildPostgresSslOption({ mode: 'require', allowSelfSigned: true }),
      { rejectUnauthorized: false },
    );

    assert.throws(() =>
      buildPostgresSslOption({
        mode: 'verify-full',
        caFile: '/nonexistent/path/to/root.crt',
      }),
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunslinger-ssl-test-'));
    try {
      const emptyCaPath = path.join(tmpDir, 'empty.crt');
      await fs.writeFile(emptyCaPath, '   \n', 'utf8');
      assert.throws(() =>
        buildPostgresSslOption({
          mode: 'verify-full',
          caFile: emptyCaPath,
        }),
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Environment & production safety validation', () => {
  it('rejects unknown STORAGE_DRIVER and NODE_ENV values in loadConfig', () => {
    assert.throws(
      () => loadConfig({ STORAGE_DRIVER: 'gcs' }),
      ConfigurationError,
    );
    assert.throws(
      () => loadConfig({ NODE_ENV: 'staging' }),
      ConfigurationError,
    );

    const dev = loadConfig({});
    assert.equal(dev.nodeEnv, 'development');
    assert.equal(dev.storage.driver, 'local');
    assert.equal(dev.storage.localDir, './.runtime-storage');
  });

  it('identifies only Unix domain sockets and loopback as local DB hosts (not private/VPC IPs)', () => {
    assert.equal(isLocalDbHost('localhost'), true);
    assert.equal(isLocalDbHost('127.0.0.1'), true);
    assert.equal(isLocalDbHost('127.0.1.1'), true);
    assert.equal(isLocalDbHost('::1'), true);
    assert.equal(isLocalDbHost('[::1]'), true);
    assert.equal(isLocalDbHost('/cloudsql/project:europe-west1:inst'), true);
    assert.equal(isLocalDbHost('/var/run/postgresql'), true);

    // RFC1918, CGNAT, link-local, ULA IPv6, IPv4-mapped IPv6, and internal DNS must NOT be trusted
    assert.equal(isLocalDbHost('10.0.1.5'), false);
    assert.equal(isLocalDbHost('172.16.0.10'), false);
    assert.equal(isLocalDbHost('172.31.255.1'), false);
    assert.equal(isLocalDbHost('192.168.1.50'), false);
    assert.equal(isLocalDbHost('100.64.0.10'), false);
    assert.equal(isLocalDbHost('169.254.169.254'), false);
    assert.equal(isLocalDbHost('0.0.0.0'), false);
    assert.equal(isLocalDbHost('fc00::1'), false);
    assert.equal(isLocalDbHost('fd12:3456::1'), false);
    assert.equal(isLocalDbHost('fe80::1'), false);
    assert.equal(isLocalDbHost('::ffff:10.0.1.5'), false);
    assert.equal(isLocalDbHost('postgres'), false);
    assert.equal(isLocalDbHost('db.internal'), false);
    assert.equal(isLocalDbHost('127.internal.example.com'), false);
    assert.equal(isLocalDbHost('pg.managed-paas.example.com'), false);
    assert.equal(isLocalDbHost('34.120.10.20'), false);
  });

  it('blocks unsafe production configurations including disable SSL on private IPs and verify-ca without CA', async () => {
    // Missing DB credentials in production
    assert.throws(
      () => validateRuntimeConfig(loadConfig({ NODE_ENV: 'production' })),
      ConfigurationError,
    );

    // Remote PostgreSQL host with SSL disabled or omitted in production
    for (const sslMode of ['disable', undefined]) {
      assert.throws(
        () =>
          validateRuntimeConfig(
            loadConfig({
              NODE_ENV: 'production',
              APP_URL: 'https://erp.gunslinger.ru',
              SQL_HOST: 'pg.external-paas.ru',
              SQL_DB_NAME: 'gunslinger_erp',
              SQL_USER: 'app',
              SQL_PASSWORD: 'secret',
              ...(sslMode ? { SQL_SSL_MODE: sslMode } : {}),
            }),
          ),
        ConfigurationError,
      );
    }

    // Private/VPC IPs and internal hostnames with SSL disabled in production must be rejected
    for (const privateHost of ['10.0.1.5', '172.16.0.10', '192.168.1.50', '100.64.0.10', 'postgres']) {
      assert.throws(
        () =>
          validateRuntimeConfig(
            loadConfig({
              NODE_ENV: 'production',
              APP_URL: 'https://erp.gunslinger.ru',
              SQL_HOST: privateHost,
              SQL_DB_NAME: 'gunslinger_erp',
              SQL_USER: 'app',
              SQL_PASSWORD: 'secret',
              SQL_SSL_MODE: 'disable',
            }),
          ),
        ConfigurationError,
      );
    }

    // verify-ca without explicit CA cert/file in production must be rejected
    assert.throws(
      () =>
        validateRuntimeConfig(
          loadConfig({
            NODE_ENV: 'production',
            APP_URL: 'https://erp.gunslinger.ru',
            SQL_HOST: '10.0.1.5',
            SQL_DB_NAME: 'gunslinger_erp',
            SQL_USER: 'app',
            SQL_PASSWORD: 'secret',
            SQL_SSL_MODE: 'verify-ca',
          }),
        ),
      ConfigurationError,
    );

    // SQL_SSL_CA_FILE pointing to a directory must be rejected
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunslinger-ca-dir-'));
    try {
      assert.throws(
        () =>
          validateRuntimeConfig(
            loadConfig({
              NODE_ENV: 'production',
              APP_URL: 'https://erp.gunslinger.ru',
              SQL_HOST: '10.0.1.5',
              SQL_DB_NAME: 'gunslinger_erp',
              SQL_USER: 'app',
              SQL_PASSWORD: 'secret',
              SQL_SSL_MODE: 'verify-ca',
              SQL_SSL_CA_FILE: tmpDir,
            }),
          ),
        ConfigurationError,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    // Self-signed TLS bypass in production
    assert.throws(
      () =>
        validateRuntimeConfig(
          loadConfig({
            NODE_ENV: 'production',
            APP_URL: 'https://erp.gunslinger.ru',
            SQL_HOST: 'pg.external-paas.ru',
            SQL_DB_NAME: 'gunslinger_erp',
            SQL_USER: 'app',
            SQL_PASSWORD: 'secret',
            SQL_SSL_MODE: 'require',
            SQL_SSL_ALLOW_SELF_SIGNED: 'true',
          }),
        ),
      ConfigurationError,
    );

    // S3 driver in production without bucket or with insecure HTTP endpoint
    assert.throws(
      () =>
        validateRuntimeConfig(
          loadConfig({
            NODE_ENV: 'production',
            APP_URL: 'https://erp.gunslinger.ru',
            SQL_HOST: 'pg.external-paas.ru',
            SQL_DB_NAME: 'gunslinger_erp',
            SQL_USER: 'app',
            SQL_PASSWORD: 'secret',
            SQL_SSL_MODE: 'verify-full',
            STORAGE_DRIVER: 's3',
          }),
        ),
      ConfigurationError,
    );

    assert.throws(
      () =>
        validateRuntimeConfig(
          loadConfig({
            NODE_ENV: 'production',
            APP_URL: 'https://erp.gunslinger.ru',
            SQL_HOST: 'pg.external-paas.ru',
            SQL_DB_NAME: 'gunslinger_erp',
            SQL_USER: 'app',
            SQL_PASSWORD: 'secret',
            SQL_SSL_MODE: 'verify-full',
            STORAGE_DRIVER: 's3',
            S3_BUCKET: 'gunslinger-prod',
            S3_ENDPOINT: 'http://insecure-s3.example.com',
          }),
        ),
      ConfigurationError,
    );
  });

  it('accepts safe production configs (verify-full, private IP with verify-ca + pinned CA, Cloud SQL Unix socket)', () => {
    const strictS3Prod = validateRuntimeConfig(
      loadConfig({
        NODE_ENV: 'production',
        APP_URL: 'https://erp.gunslinger.ru',
        SQL_HOST: 'pg.external-paas.ru',
        SQL_DB_NAME: 'gunslinger_erp',
        SQL_USER: 'app',
        SQL_PASSWORD: 'secret',
        SQL_SSL_MODE: 'verify-full',
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'gunslinger-prod',
        S3_ENDPOINT: 'https://storage.yandexcloud.net',
        S3_ACCESS_KEY_ID: 'key-id',
        S3_SECRET_ACCESS_KEY: 'key-secret',
      }),
    );
    assert.deepEqual(strictS3Prod.warnings, []);

    // Private IP managed PostgreSQL with verify-ca + pinned provider CA succeeds cleanly
    const privateIpWithCa = validateRuntimeConfig(
      loadConfig({
        NODE_ENV: 'production',
        APP_URL: 'https://erp.gunslinger.ru',
        SQL_HOST: '10.0.1.5',
        SQL_DB_NAME: 'gunslinger_erp',
        SQL_USER: 'app',
        SQL_PASSWORD: 'secret',
        SQL_SSL_MODE: 'verify-ca',
        SQL_SSL_CA_CERT: '-----BEGIN CERTIFICATE-----\\nPROVIDER_CA\\n-----END CERTIFICATE-----',
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'gunslinger-prod',
        S3_ENDPOINT: 'https://storage.yandexcloud.net',
        S3_ACCESS_KEY_ID: 'key-id',
        S3_SECRET_ACCESS_KEY: 'key-secret',
      }),
    );
    assert.deepEqual(privateIpWithCa.warnings, []);

    // Cloud SQL Unix socket + local storage (initial deployment) passes with warning
    const cloudSqlProd = validateRuntimeConfig(
      loadConfig({
        NODE_ENV: 'production',
        APP_URL: 'https://erp.gunslinger.ru',
        SQL_HOST: '/cloudsql/project:europe-west1:inst',
        SQL_DB_NAME: 'gunslinger_erp',
        SQL_USER: 'app',
        SQL_PASSWORD: 'secret',
        SQL_SSL_MODE: 'disable',
        STORAGE_DRIVER: 'local',
      }),
    );
    assert.equal(cloudSqlProd.warnings.length, 1);
  });
});
