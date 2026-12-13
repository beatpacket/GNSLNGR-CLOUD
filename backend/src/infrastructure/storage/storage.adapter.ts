import { constants as fsConstants } from 'node:fs';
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

export class StorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageConfigError';
  }
}

export class StorageOperationError extends Error {
  public readonly driver: 'local' | 's3';
  public readonly operation: string;
  public readonly code?: string;

  constructor(
    driver: 'local' | 's3',
    operation: string,
    message: string,
    options?: { cause?: unknown; code?: string },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'StorageOperationError';
    this.driver = driver;
    this.operation = operation;
    this.code = options?.code;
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

function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

export class LocalStorageAdapter implements StorageAdapter {
  public readonly driver = 'local' as const;
  public readonly label = 'Локальное хранилище (dev)';
  private readonly baseDir: string;

  constructor(baseDir: string) {
    if (!baseDir || !baseDir.trim()) {
      throw new StorageConfigError('Не указана директория локального хранилища');
    }
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(rawKey: string): {
    key: string;
    segments: string[];
    filePath: string;
  } {
    const key = normalizeStorageKey(rawKey);
    const segments = key.split('/');
    const resolvedPath = path.resolve(this.baseDir, key);
    const confinedPrefix = this.baseDir.endsWith(path.sep)
      ? this.baseDir
      : `${this.baseDir}${path.sep}`;

    if (!resolvedPath.startsWith(confinedPrefix)) {
      throw new StorageKeyError('Попытка выхода за пределы директории хранилища отклонена');
    }

    return { key, segments, filePath: resolvedPath };
  }

  private assertSafeDirectoryMode(stat: import('node:fs').Stats, dirPath: string): void {
    if (process.platform !== 'win32' && (stat.mode & 0o022) !== 0) {
      throw new StorageConfigError(
        `Директория локального хранилища "${dirPath}" доступна для записи посторонним пользователям (mode ${(stat.mode & 0o777).toString(8)})`,
      );
    }
  }

  private assertNotHardLinked(stat: import('node:fs').Stats): void {
    if (process.platform !== 'win32' && stat.isFile() && stat.nlink > 1) {
      throw new StorageKeyError('Жёсткие ссылки в локальном хранилище запрещены');
    }
  }

  private async ensureBaseNotSymlink(createIfMissing = false): Promise<string | null> {
    if (createIfMissing) {
      try {
        await fs.mkdir(this.baseDir, { recursive: true, mode: 0o700 });
      } catch (error) {
        if (!isErrno(error, 'EEXIST')) {
          throw error;
        }
      }
    }

    try {
      const baseStat = await fs.lstat(this.baseDir);
      if (baseStat.isSymbolicLink()) {
        throw new StorageKeyError('Корневая директория хранилища не может быть символьной ссылкой');
      }
      if (!baseStat.isDirectory()) {
        throw new StorageKeyError('Корневой путь хранилища не является директорией');
      }
      this.assertSafeDirectoryMode(baseStat, this.baseDir);
      return await fs.realpath(this.baseDir);
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Walks every segment under baseDir using lstat to reject symlinks and hard-linked files
   * anywhere on the path, checks safe directory modes, and verifies realpath containment
   * inside the canonical baseDir.
   */
  private async assertNoSymlinkEscape(segments: string[]): Promise<{
    baseReal: string | null;
    targetStat: import('node:fs').Stats | null;
  }> {
    const baseReal = await this.ensureBaseNotSymlink(false);
    if (!baseReal) {
      return { baseReal: null, targetStat: null };
    }

    const confinedRealPrefix = baseReal.endsWith(path.sep) ? baseReal : `${baseReal}${path.sep}`;
    let current = this.baseDir;
    let targetStat: import('node:fs').Stats | null = null;

    for (let i = 0; i < segments.length; i += 1) {
      current = path.join(current, segments[i]!);
      const isLast = i === segments.length - 1;
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) {
          throw new StorageKeyError('Символьные ссылки в локальном хранилище запрещены');
        }
        if (!isLast) {
          if (!stat.isDirectory()) {
            throw new StorageKeyError('Промежуточный сегмент пути не является директорией');
          }
          this.assertSafeDirectoryMode(stat, current);
        } else if (stat.isFile()) {
          this.assertNotHardLinked(stat);
        }
        const realCurrent = await fs.realpath(current);
        if (!realCurrent.startsWith(confinedRealPrefix)) {
          throw new StorageKeyError('Попытка выхода за пределы директории хранилища отклонена');
        }
        if (isLast) {
          targetStat = stat;
        }
      } catch (error) {
        if (isErrno(error, 'ENOENT')) {
          break;
        }
        throw error;
      }
    }

    return { baseReal, targetStat };
  }

  /**
   * Creates parent directories segment-by-segment with mode 0o700 while verifying
   * at every step that no existing segment is a symlink, unsafe-mode dir, or escapes baseDir.
   */
  private async ensureParentDirectories(parentSegments: string[]): Promise<void> {
    const baseReal = await this.ensureBaseNotSymlink(true);
    if (!baseReal) {
      throw new StorageConfigError('Не удалось инициализировать корневую директорию хранилища');
    }

    const confinedRealPrefix = baseReal.endsWith(path.sep) ? baseReal : `${baseReal}${path.sep}`;
    let current = this.baseDir;

    for (const segment of parentSegments) {
      current = path.join(current, segment);
      let needMkdir = false;
      try {
        const existing = await fs.lstat(current);
        if (existing.isSymbolicLink()) {
          throw new StorageKeyError('Символьные ссылки в локальном хранилище запрещены');
        }
        if (!existing.isDirectory()) {
          throw new StorageKeyError('Промежуточный сегмент пути не является директорией');
        }
        this.assertSafeDirectoryMode(existing, current);
      } catch (error) {
        if (isErrno(error, 'ENOENT')) {
          needMkdir = true;
        } else {
          throw error;
        }
      }

      if (needMkdir) {
        try {
          await fs.mkdir(current, { mode: 0o700 });
        } catch (error) {
          if (!isErrno(error, 'EEXIST')) {
            throw error;
          }
        }
      }

      const verified = await fs.lstat(current);
      if (verified.isSymbolicLink() || !verified.isDirectory()) {
        throw new StorageKeyError('Символьные ссылки в локальном хранилище запрещены');
      }
      this.assertSafeDirectoryMode(verified, current);
      const realCurrent = await fs.realpath(current);
      if (!realCurrent.startsWith(confinedRealPrefix)) {
        throw new StorageKeyError('Попытка выхода за пределы директории хранилища отклонена');
      }
    }
  }

  async putObject(input: PutObjectInput): Promise<StoredObjectInfo> {
    const { key, segments, filePath } = this.resolveSafePath(input.key);
    const buffer =
      typeof input.body === 'string'
        ? Buffer.from(input.body, 'utf8')
        : Buffer.from(input.body);

    const { targetStat } = await this.assertNoSymlinkEscape(segments);
    if (targetStat && targetStat.isDirectory()) {
      throw new StorageKeyError('Ключ файла указывает на существующую директорию');
    }

    await this.ensureParentDirectories(segments.slice(0, -1));
    await this.assertNoSymlinkEscape(segments);

    const noFollowFlag = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
    const nonBlockFlag = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0;
    let handle: fs.FileHandle | null = null;
    try {
      // Intentionally omit O_TRUNC on open so an existing file outside baseDir
      // cannot be truncated before post-open dev/ino/nlink verification completes.
      handle = await fs.open(
        filePath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | noFollowFlag | nonBlockFlag,
        0o600,
      );
      const [fdStat, postCheck] = await Promise.all([
        handle.stat(),
        this.assertNoSymlinkEscape(segments),
      ]);
      if (!fdStat.isFile()) {
        throw new StorageKeyError('Обнаружено изменение целевого пути во время записи файла');
      }
      this.assertNotHardLinked(fdStat);
      if (
        !postCheck.targetStat ||
        fdStat.dev !== postCheck.targetStat.dev ||
        fdStat.ino !== postCheck.targetStat.ino
      ) {
        throw new StorageKeyError('Обнаружено изменение целевого пути во время записи файла');
      }
      await handle.truncate(0);
      await handle.writeFile(buffer);
    } catch (error) {
      if (isErrno(error, 'ELOOP')) {
        throw new StorageKeyError('Символьные ссылки в локальном хранилище запрещены');
      }
      if (isErrno(error, 'EISDIR')) {
        throw new StorageKeyError('Ключ файла указывает на существующую директорию');
      }
      throw error;
    } finally {
      if (handle) {
        await handle.close();
      }
    }

    return {
      key,
      sizeBytes: buffer.byteLength,
      contentType: input.contentType || 'application/octet-stream',
      driver: this.driver,
    };
  }

  async getObject(rawKey: string): Promise<GetObjectResult | null> {
    const { key, segments, filePath } = this.resolveSafePath(rawKey);
    const { targetStat } = await this.assertNoSymlinkEscape(segments);
    if (!targetStat) {
      return null;
    }
    if (targetStat.isDirectory()) {
      throw new StorageKeyError('Ключ файла указывает на директорию, а не на файл');
    }

    const noFollowFlag = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
    const nonBlockFlag = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0;
    let handle: fs.FileHandle | null = null;
    try {
      handle = await fs.open(filePath, fsConstants.O_RDONLY | noFollowFlag | nonBlockFlag);
      const [fdStat, postCheck] = await Promise.all([
        handle.stat(),
        this.assertNoSymlinkEscape(segments),
      ]);
      if (!fdStat.isFile()) {
        throw new StorageKeyError('Обнаружено изменение целевого пути во время чтения файла');
      }
      this.assertNotHardLinked(fdStat);
      if (
        !postCheck.targetStat ||
        fdStat.dev !== postCheck.targetStat.dev ||
        fdStat.ino !== postCheck.targetStat.ino
      ) {
        throw new StorageKeyError('Обнаружено изменение целевого пути во время чтения файла');
      }
      const body = await handle.readFile();
      return {
        key,
        body,
        sizeBytes: body.byteLength,
      };
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        return null;
      }
      if (isErrno(error, 'ELOOP')) {
        throw new StorageKeyError('Символьные ссылки в локальном хранилище запрещены');
      }
      if (isErrno(error, 'EISDIR')) {
        throw new StorageKeyError('Ключ файла указывает на директорию, а не на файл');
      }
      throw error;
    } finally {
      if (handle) {
        await handle.close();
      }
    }
  }

  async deleteObject(rawKey: string): Promise<void> {
    const { segments, filePath } = this.resolveSafePath(rawKey);
    const { targetStat } = await this.assertNoSymlinkEscape(segments);
    if (!targetStat) {
      return;
    }
    if (targetStat.isDirectory()) {
      throw new StorageKeyError('Удаление директорий через deleteObject запрещено');
    }

    try {
      await fs.unlink(filePath);
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) {
        throw error;
      }
    }
  }

  async exists(rawKey: string): Promise<boolean> {
    const { segments } = this.resolveSafePath(rawKey);
    const { targetStat } = await this.assertNoSymlinkEscape(segments);
    return Boolean(targetStat && targetStat.isFile());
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

function isS3NotFoundError(error: unknown): boolean {
  const errName = (error as { name?: string })?.name;
  const errCode = (error as { Code?: string; code?: string })?.Code ??
    (error as { code?: string })?.code;
  const statusCode = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
    ?.httpStatusCode;
  return (
    errName === 'NoSuchKey' ||
    errName === 'NotFound' ||
    errCode === 'NoSuchKey' ||
    errCode === 'NotFound' ||
    statusCode === 404
  );
}

function wrapS3Error(operation: string, error: unknown): StorageOperationError {
  if (error instanceof StorageOperationError) {
    return error;
  }
  const errName = (error as { name?: string })?.name;
  const statusCode = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
    ?.httpStatusCode;
  const code = errName || (statusCode ? `HTTP_${statusCode}` : 'S3_ERROR');
  return new StorageOperationError(
    's3',
    operation,
    `Ошибка операции S3 (${operation}): ${code}`,
    { cause: error, code },
  );
}

export class S3StorageAdapter implements StorageAdapter {
  public readonly driver = 's3' as const;
  public readonly label = 'S3-compatible Object Storage';
  private readonly config: S3StorageConfig;
  private client: S3Client | null = null;

  constructor(config: S3StorageConfig, injectedClient?: S3Client) {
    this.config = config;
    this.client = injectedClient ?? null;
  }

  private ensureClient(): { client: S3Client; bucket: string } {
    const bucket = this.config.bucket?.trim();
    if (!bucket) {
      throw new StorageConfigError('Не задана переменная окружения S3_BUCKET для S3StorageAdapter');
    }

    const hasAccessKey = Boolean(this.config.accessKeyId?.trim());
    const hasSecretKey = Boolean(this.config.secretAccessKey?.trim());
    if (hasAccessKey !== hasSecretKey) {
      throw new StorageConfigError(
        'Для S3StorageAdapter необходимо задать обе переменные: S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY',
      );
    }

    if (this.config.endpoint) {
      let parsed: URL;
      try {
        parsed = new URL(this.config.endpoint);
      } catch {
        throw new StorageConfigError('Некорректный URL в переменной S3_ENDPOINT');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new StorageConfigError('S3_ENDPOINT должен использовать протокол http:// или https://');
      }
    }

    if (!this.client) {
      this.client = new S3Client({
        region: this.config.region || 'ru-central1',
        ...(this.config.endpoint ? { endpoint: this.config.endpoint } : {}),
        forcePathStyle: this.config.forcePathStyle,
        ...(hasAccessKey && hasSecretKey
          ? {
              credentials: {
                accessKeyId: this.config.accessKeyId!.trim(),
                secretAccessKey: this.config.secretAccessKey!.trim(),
              },
            }
          : {}),
      });
    }

    return { client: this.client, bucket };
  }

  async putObject(input: PutObjectInput): Promise<StoredObjectInfo> {
    const key = normalizeStorageKey(input.key);
    const { client, bucket } = this.ensureClient();
    const buffer =
      typeof input.body === 'string'
        ? Buffer.from(input.body, 'utf8')
        : Buffer.from(input.body);
    const contentType = input.contentType || 'application/octet-stream';

    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buffer,
          ContentType: contentType,
        }),
      );
    } catch (error) {
      throw wrapS3Error('putObject', error);
    }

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
      if (isS3NotFoundError(error)) {
        return null;
      }
      throw wrapS3Error('getObject', error);
    }
  }

  async deleteObject(rawKey: string): Promise<void> {
    const key = normalizeStorageKey(rawKey);
    const { client, bucket } = this.ensureClient();
    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
    } catch (error) {
      if (isS3NotFoundError(error)) {
        return;
      }
      throw wrapS3Error('deleteObject', error);
    }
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
      if (isS3NotFoundError(error)) {
        return false;
      }
      throw wrapS3Error('exists', error);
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
