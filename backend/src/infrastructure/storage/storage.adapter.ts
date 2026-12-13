import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { appConfig } from '../config/env.ts';

export interface PutObjectInput {
  key: string;
  body: Buffer | Uint8Array | string;
  contentType?: string;
}

export interface StoredObjectInfo {
  key: string;
  sizeBytes: number;
  contentType: string;
  driver: 'local' | 's3';
}

export interface GetObjectResult {
  key: string;
  body: Buffer;
  sizeBytes: number;
  contentType?: string;
}

export interface StorageAdapter {
  readonly driver: 'local' | 's3';
  readonly label: string;
  putObject(input: PutObjectInput): Promise<StoredObjectInfo>;
  getObject(key: string): Promise<GetObjectResult | null>;
  deleteObject(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export class StorageKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageKeyError';
  }
}

export function normalizeStorageKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new StorageKeyError('Недопустимая длина ключа файла');
  }
  if (
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/')
  ) {
    throw new StorageKeyError('Недопустимые символы в ключе файла');
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new StorageKeyError('Попытка выхода за пределы хранилища отклонена');
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(segment)) {
      throw new StorageKeyError('Ключ файла содержит недопустимые символы');
    }
  }

  return segments.join('/');
}

export class LocalStorageAdapter implements StorageAdapter {
  public readonly driver = 'local' as const;
  public readonly label = 'Локальное хранилище (dev)';
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(rawKey: string): { key: string; filePath: string } {
    const key = normalizeStorageKey(rawKey);
    const resolvedPath = path.resolve(this.baseDir, key);
    const confinedPrefix = this.baseDir.endsWith(path.sep)
      ? this.baseDir
      : `${this.baseDir}${path.sep}`;

    if (!resolvedPath.startsWith(confinedPrefix)) {
      throw new StorageKeyError('Попытка выхода за пределы директории хранилища отклонена');
    }

    return { key, filePath: resolvedPath };
  }

  async putObject(input: PutObjectInput): Promise<StoredObjectInfo> {
    const { key, filePath } = this.resolveSafePath(input.key);
    const buffer =
      typeof input.body === 'string'
        ? Buffer.from(input.body, 'utf8')
        : Buffer.from(input.body);

    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, buffer);

    return {
      key,
      sizeBytes: buffer.byteLength,
      contentType: input.contentType || 'application/octet-stream',
      driver: this.driver,
    };
  }

  async getObject(rawKey: string): Promise<GetObjectResult | null> {
    const { key, filePath } = this.resolveSafePath(rawKey);
    try {
      const body = await fs.readFile(filePath);
      return {
        key,
        body,
        sizeBytes: body.byteLength,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async deleteObject(rawKey: string): Promise<void> {
    const { filePath } = this.resolveSafePath(rawKey);
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  async exists(rawKey: string): Promise<boolean> {
    const { filePath } = this.resolveSafePath(rawKey);
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }
}

export interface S3StorageConfig {
  endpoint?: string;
  region: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
}

export class S3StorageAdapter implements StorageAdapter {
  public readonly driver = 's3' as const;
  public readonly label = 'S3-compatible Object Storage';
  private readonly config: S3StorageConfig;
  private client: S3Client | null = null;

  constructor(config: S3StorageConfig) {
    this.config = config;
  }

  private ensureClient(): { client: S3Client; bucket: string } {
    if (!this.config.bucket) {
      throw new Error('Не задана переменная окружения S3_BUCKET для S3StorageAdapter');
    }

    if (!this.client) {
      this.client = new S3Client({
        region: this.config.region,
        ...(this.config.endpoint ? { endpoint: this.config.endpoint } : {}),
        forcePathStyle: this.config.forcePathStyle,
        ...(this.config.accessKeyId && this.config.secretAccessKey
          ? {
              credentials: {
                accessKeyId: this.config.accessKeyId,
                secretAccessKey: this.config.secretAccessKey,
              },
            }
          : {}),
      });
    }

    return { client: this.client, bucket: this.config.bucket };
  }

  async putObject(input: PutObjectInput): Promise<StoredObjectInfo> {
    const key = normalizeStorageKey(input.key);
    const { client, bucket } = this.ensureClient();
    const buffer =
      typeof input.body === 'string'
        ? Buffer.from(input.body, 'utf8')
        : Buffer.from(input.body);
    const contentType = input.contentType || 'application/octet-stream';

    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      }),
    );

    return {
      key,
      sizeBytes: buffer.byteLength,
      contentType,
      driver: this.driver,
    };
  }

  async getObject(rawKey: string): Promise<GetObjectResult | null> {
    const key = normalizeStorageKey(rawKey);
    const { client, bucket } = this.ensureClient();

    try {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      if (!response.Body) return null;
      const bytes = await response.Body.transformToByteArray();
      const body = Buffer.from(bytes);
      return {
        key,
        body,
        sizeBytes: body.byteLength,
        contentType: response.ContentType,
      };
    } catch (error) {
      const errName = (error as { name?: string })?.name;
      const statusCode = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
        ?.httpStatusCode;
      if (errName === 'NoSuchKey' || statusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  async deleteObject(rawKey: string): Promise<void> {
    const key = normalizeStorageKey(rawKey);
    const { client, bucket } = this.ensureClient();
    await client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
    );
  }

  async exists(rawKey: string): Promise<boolean> {
    const key = normalizeStorageKey(rawKey);
    const { client, bucket } = this.ensureClient();
    try {
      await client.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      return true;
    } catch (error) {
      const errName = (error as { name?: string })?.name;
      const statusCode = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
        ?.httpStatusCode;
      if (errName === 'NotFound' || errName === 'NoSuchKey' || statusCode === 404) {
        return false;
      }
      throw error;
    }
  }
}

export function createStorageAdapter(
  override?: Partial<typeof appConfig.storage>,
): StorageAdapter {
  const cfg = { ...appConfig.storage, ...override };
  if (cfg.driver === 's3') {
    return new S3StorageAdapter({
      endpoint: cfg.s3Endpoint,
      region: cfg.s3Region,
      bucket: cfg.s3Bucket,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
      forcePathStyle: cfg.s3ForcePathStyle,
    });
  }
  return new LocalStorageAdapter(cfg.localDir);
}

let defaultStorageAdapter: StorageAdapter | null = null;

export function getStorageAdapter(): StorageAdapter {
  if (!defaultStorageAdapter) {
    defaultStorageAdapter = createStorageAdapter();
  }
  return defaultStorageAdapter;
}
