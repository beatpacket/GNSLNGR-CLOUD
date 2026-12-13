import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { S3Client } from '@aws-sdk/client-s3';
import {
  createStorageAdapter,
  getStorageAdapter,
  LocalStorageAdapter,
  normalizeStorageKey,
  S3StorageAdapter,
  StorageConfigError,
  StorageKeyError,
  StorageOperationError,
} from '../backend/src/infrastructure/storage/storage.adapter.ts';

describe('StorageAdapter — key validation & LocalStorageAdapter', () => {
  let tmpRoot: string;
  let storageDir: string;
  let outsideDir: string;
  let adapter: LocalStorageAdapter;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gunslinger-storage-test-'));
    storageDir = path.join(tmpRoot, 'vault');
    outsideDir = path.join(tmpRoot, 'outside');
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');
    adapter = new LocalStorageAdapter(storageDir);
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('performs putObject, exists, getObject, overwrite, and deleteObject cleanly', async () => {
    const key = 'documents/2026/invoice_001.txt';
    assert.equal(await adapter.exists(key), false);
    assert.equal(await adapter.getObject(key), null);

    const put = await adapter.putObject({
      key,
      body: 'invoice-payload-v1',
      contentType: 'text/plain',
    });
    assert.equal(put.driver, 'local');
    assert.equal(put.key, key);
    assert.equal(put.sizeBytes, Buffer.byteLength('invoice-payload-v1'));

    assert.equal(await adapter.exists(key), true);
    const got = await adapter.getObject(key);
    assert.ok(got);
    assert.equal(got.body.toString('utf8'), 'invoice-payload-v1');

    // Overwrite existing file
    await adapter.putObject({ key, body: Buffer.from('v2-bytes') });
    const got2 = await adapter.getObject(key);
    assert.equal(got2?.body.toString('utf8'), 'v2-bytes');

    // Directory path is not treated as an existing file
    assert.equal(await adapter.exists('documents/2026'), false);
    await assert.rejects(() => adapter.getObject('documents/2026'), StorageKeyError);
    await assert.rejects(() => adapter.deleteObject('documents/2026'), StorageKeyError);

    // Delete and verify idempotent delete on missing key
    await adapter.deleteObject(key);
    assert.equal(await adapter.exists(key), false);
    assert.equal(await adapter.getObject(key), null);
    await adapter.deleteObject(key);
  });

  it('rejects path traversal and malformed keys', async () => {
    const invalidKeys = [
      '',
      '   ',
      '../secret.txt',
      '../../etc/passwd',
      'a/../../etc/passwd',
      '/etc/passwd',
      'nested/file/',
      'nested//file.txt',
      'nested/./file.txt',
      'nested\\file.txt',
      'file\0name.txt',
      'file with space.txt',
      'a'.repeat(513),
    ];

    for (const badKey of invalidKeys) {
      assert.throws(() => normalizeStorageKey(badKey), StorageKeyError);
      await assert.rejects(() => adapter.getObject(badKey), StorageKeyError);
      await assert.rejects(() => adapter.exists(badKey), StorageKeyError);
      await assert.rejects(() => adapter.putObject({ key: badKey, body: 'x' }), StorageKeyError);
      await assert.rejects(() => adapter.deleteObject(badKey), StorageKeyError);
    }
  });

  it('blocks symlinked files pointing outside storage directory', async () => {
    await fs.mkdir(path.join(storageDir, 'docs'), { recursive: true });
    await fs.symlink(
      path.join(outsideDir, 'secret.txt'),
      path.join(storageDir, 'docs', 'linked.txt'),
    );

    await assert.rejects(() => adapter.getObject('docs/linked.txt'), StorageKeyError);
    await assert.rejects(() => adapter.exists('docs/linked.txt'), StorageKeyError);
    await assert.rejects(
      () => adapter.putObject({ key: 'docs/linked.txt', body: 'pwn' }),
      StorageKeyError,
    );
    await assert.rejects(() => adapter.deleteObject('docs/linked.txt'), StorageKeyError);

    // Ensure outside file remained untouched
    assert.equal(
      await fs.readFile(path.join(outsideDir, 'secret.txt'), 'utf8'),
      'TOP_SECRET',
    );
  });

  it('blocks symlinked parent directories pointing outside storage directory', async () => {
    await fs.mkdir(storageDir, { recursive: true });
    await fs.symlink(outsideDir, path.join(storageDir, 'escape-dir'));

    await assert.rejects(() => adapter.getObject('escape-dir/secret.txt'), StorageKeyError);
    await assert.rejects(() => adapter.exists('escape-dir/secret.txt'), StorageKeyError);
    await assert.rejects(
      () => adapter.putObject({ key: 'escape-dir/new.txt', body: 'pwn' }),
      StorageKeyError,
    );
    await assert.rejects(() => adapter.deleteObject('escape-dir/secret.txt'), StorageKeyError);
  });

  it('blocks symlinked storage root directory itself', async () => {
    const symlinkBase = path.join(tmpRoot, 'vault-link');
    await fs.symlink(outsideDir, symlinkBase);
    const linkedAdapter = new LocalStorageAdapter(symlinkBase);

    await assert.rejects(() => linkedAdapter.exists('secret.txt'), StorageKeyError);
    await assert.rejects(() => linkedAdapter.getObject('secret.txt'), StorageKeyError);
  });

  it('creates private 0700/0600 permissions and rejects group/world-writable baseDir', async () => {
    await adapter.putObject({ key: 'nested/sub/doc.txt', body: 'private-data' });
    const baseStat = await fs.stat(storageDir);
    const subStat = await fs.stat(path.join(storageDir, 'nested', 'sub'));
    const fileStat = await fs.stat(path.join(storageDir, 'nested', 'sub', 'doc.txt'));

    assert.equal(baseStat.mode & 0o077, 0);
    assert.equal(subStat.mode & 0o077, 0);
    assert.equal(fileStat.mode & 0o077, 0);

    // If baseDir becomes writable by group or others, refuse access
    await fs.chmod(storageDir, 0o775);
    await assert.rejects(() => adapter.exists('nested/sub/doc.txt'), StorageConfigError);
    await assert.rejects(
      () => adapter.putObject({ key: 'nested/sub/doc2.txt', body: 'x' }),
      StorageConfigError,
    );
    await fs.chmod(storageDir, 0o700);

    // If an intermediate subdirectory becomes group/world-writable, refuse access too
    const subDir = path.join(storageDir, 'nested', 'sub');
    await fs.chmod(subDir, 0o775);
    await assert.rejects(() => adapter.exists('nested/sub/doc.txt'), StorageConfigError);
    await assert.rejects(() => adapter.getObject('nested/sub/doc.txt'), StorageConfigError);
    await assert.rejects(
      () => adapter.putObject({ key: 'nested/sub/doc2.txt', body: 'x' }),
      StorageConfigError,
    );
    await fs.chmod(subDir, 0o700);
  });

  it('blocks hard-linked files pointing to external files without truncating or leaking them', async () => {
    await fs.mkdir(path.join(storageDir, 'docs'), { recursive: true, mode: 0o700 });
    await fs.link(
      path.join(outsideDir, 'secret.txt'),
      path.join(storageDir, 'docs', 'hardlinked.txt'),
    );

    await assert.rejects(() => adapter.exists('docs/hardlinked.txt'), StorageKeyError);
    await assert.rejects(() => adapter.getObject('docs/hardlinked.txt'), StorageKeyError);
    await assert.rejects(
      () => adapter.putObject({ key: 'docs/hardlinked.txt', body: 'overwritten' }),
      StorageKeyError,
    );
    await assert.rejects(() => adapter.deleteObject('docs/hardlinked.txt'), StorageKeyError);

    // Ensure outside file was neither modified nor truncated
    assert.equal(
      await fs.readFile(path.join(outsideDir, 'secret.txt'), 'utf8'),
      'TOP_SECRET',
    );
  });
});

describe('StorageAdapter — S3StorageAdapter & factory', () => {
  it('initializes lazily and validates S3 configuration on demand without blocking local mode', async () => {
    const missingBucket = new S3StorageAdapter({
      region: 'ru-central1',
      forcePathStyle: true,
    });
    assert.equal(missingBucket.driver, 's3');
    await assert.rejects(() => missingBucket.exists('a/b.txt'), StorageConfigError);

    const halfCreds = new S3StorageAdapter({
      region: 'ru-central1',
      bucket: 'gunslinger-media',
      accessKeyId: 'AKIA_ONLY',
      forcePathStyle: true,
    });
    await assert.rejects(() => halfCreds.exists('a/b.txt'), StorageConfigError);

    const badEndpoint = new S3StorageAdapter({
      region: 'ru-central1',
      bucket: 'gunslinger-media',
      endpoint: 'ftp://invalid-endpoint.local',
      forcePathStyle: true,
    });
    await assert.rejects(() => badEndpoint.exists('a/b.txt'), StorageConfigError);
  });

  it('handles putObject, getObject, exists, deleteObject, 404, and non-404 S3 errors', async () => {
    const store = new Map<string, { body: Buffer; contentType: string }>();
    let failNextWith: Error | null = null;

    const fakeClient = {
      send: async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
        if (failNextWith) {
          const err = failNextWith;
          failNextWith = null;
          throw err;
        }
        const key = String(cmd.input['Key']);
        switch (cmd.constructor.name) {
          case 'PutObjectCommand':
            store.set(key, {
              body: Buffer.from(cmd.input['Body'] as Buffer),
              contentType: String(cmd.input['ContentType']),
            });
            return {};
          case 'HeadObjectCommand':
            if (!store.has(key)) {
              const e = new Error('NotFound');
              e.name = 'NotFound';
              throw e;
            }
            return {};
          case 'GetObjectCommand': {
            const item = store.get(key);
            if (!item) {
              const e = new Error('NoSuchKey');
              e.name = 'NoSuchKey';
              throw e;
            }
            return {
              ContentType: item.contentType,
              Body: {
                transformToByteArray: async () => new Uint8Array(item.body),
              },
            };
          }
          case 'DeleteObjectCommand':
            store.delete(key);
            return {};
          default:
            throw new Error(`Unexpected command ${cmd.constructor.name}`);
        }
      },
    } as unknown as S3Client;

    const s3 = new S3StorageAdapter(
      {
        region: 'ru-central1',
        bucket: 'gunslinger-test',
        endpoint: 'https://storage.yandexcloud.net',
        forcePathStyle: true,
      },
      fakeClient,
    );

    assert.equal(await s3.exists('photos/item-1.jpg'), false);
    assert.equal(await s3.getObject('photos/item-1.jpg'), null);

    const put = await s3.putObject({
      key: 'photos/item-1.jpg',
      body: 'jpeg-bytes',
      contentType: 'image/jpeg',
    });
    assert.equal(put.driver, 's3');
    assert.equal(await s3.exists('photos/item-1.jpg'), true);

    const got = await s3.getObject('photos/item-1.jpg');
    assert.equal(got?.body.toString('utf8'), 'jpeg-bytes');
    assert.equal(got?.contentType, 'image/jpeg');

    await s3.deleteObject('photos/item-1.jpg');
    assert.equal(await s3.exists('photos/item-1.jpg'), false);

    // Non-404 S3 error must be wrapped in StorageOperationError (not silently treated as missing)
    const accessDenied = new Error('Access Denied');
    accessDenied.name = 'AccessDenied';
    failNextWith = accessDenied;
    await assert.rejects(() => s3.exists('photos/item-1.jpg'), StorageOperationError);

    failNextWith = Object.assign(new Error('Network down'), { name: 'NetworkingError' });
    await assert.rejects(() => s3.getObject('photos/item-1.jpg'), StorageOperationError);
  });

  it('reuses singleton from getStorageAdapter and does not touch S3 in local mode', () => {
    const a1 = getStorageAdapter();
    const a2 = getStorageAdapter();
    assert.strictEqual(a1, a2);

    const local = createStorageAdapter({ driver: 'local', localDir: './.runtime-storage' });
    assert.equal(local.driver, 'local');
  });
});
