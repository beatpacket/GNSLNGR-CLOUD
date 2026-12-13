import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ConfigurationError,
  isLocalOrPrivateDbHost,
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

  it('builds safe TLS options per mode', () => {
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

  it('identifies local, Unix socket, and private proxy DB hosts correctly', () => {
    assert.equal(isLocalOrPrivateDbHost('localhost'), true);
    assert.equal(isLocalOrPrivateDbHost('127.0.0.1'), true);
    assert.equal(isLocalOrPrivateDbHost('/cloudsql/project:europe-west1:inst'), true);
    assert.equal(isLocalOrPrivateDbHost('10.0.1.5'), true);
    assert.equal(isLocalOrPrivateDbHost('pg.managed-paas.example.com'), false);
    assert.equal(isLocalOrPrivateDbHost('34.120.10.20'), false);
  });

  it('blocks unsafe production configurations', () => {
    // Missing DB credentials in production
    assert.throws(
      () => validateRuntimeConfig(loadConfig({ NODE_ENV: 'production' })),
      ConfigurationError,
    );

    // Remote PostgreSQL host with SSL disabled in production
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
            SQL_SSL_MODE: 'disable',
          }),
        ),
      ConfigurationError,
    );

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

  it('accepts safe production config and warns (non-blocking) when local storage is used initially', () => {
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
