import crypto from 'node:crypto';
import type { CloudShopRawEntityType } from './raw-ingestion.types.ts';

const EXPLICIT_TZ_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const NAIVE_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalizeValue(value: unknown): string | undefined {
  if (value === null) return 'null';

  const valueType = typeof value;
  if (valueType === 'boolean') return value ? 'true' : 'false';
  if (valueType === 'string') return JSON.stringify(value);
  if (valueType === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (valueType === 'undefined' || valueType === 'function' || valueType === 'symbol') {
    return undefined;
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => {
      const serialized = canonicalizeValue(item);
      return serialized === undefined ? 'null' : serialized;
    });
    return `[${items.join(',')}]`;
  }

  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of sortedKeys) {
    const serialized = canonicalizeValue(record[key]);
    if (serialized !== undefined) {
      entries.push(`${JSON.stringify(key)}:${serialized}`);
    }
  }
  return `{${entries.join(',')}}`;
}

/**
 * Produces deterministic canonical JSON with recursively sorted object keys
 * while preserving array ordering and exact primitive values.
 */
export function canonicalizeJson(value: unknown): string {
  const result = canonicalizeValue(value);
  if (result === undefined) {
    throw new TypeError('Cannot canonicalize undefined or non-JSON root value');
  }
  return result;
}

/**
 * Computes 64-char hex SHA-256 hash of canonicalized JSON payload.
 */
export function computePayloadHash(payload: unknown): string {
  return crypto.createHash('sha256').update(canonicalizeJson(payload), 'utf8').digest('hex');
}

/**
 * Safely extracts CloudShop external_id from a raw entity object without mutating it.
 */
export function extractExternalId(
  record: unknown,
  entityType: CloudShopRawEntityType,
): string | null {
  if (!isPlainObject(record)) return null;

  const primary = record['id'];
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return primary.trim();
  }
  if (typeof primary === 'number' && Number.isFinite(primary)) {
    return String(primary);
  }

  if (entityType === 'category') {
    const fallback = record['_id'];
    if (typeof fallback === 'string' && fallback.trim().length > 0) {
      return fallback.trim();
    }
  }

  return null;
}

/**
 * Parses CloudShop date/time strings strictly without relying on the server's local timezone:
 * - Strings with explicit timezone offset (`+00:00`, `Z`, etc.) use that exact offset.
 * - Naive strings (`YYYY-MM-DD HH:mm:ss`) are interpreted in the confirmed account timezone
 *   (`company.timezone`, offset in seconds from UTC).
 */
export function parseCloudShopDateTime(
  rawValue: unknown,
  accountTimezoneOffsetSeconds: number,
): Date | null {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  if (EXPLICIT_TZ_PATTERN.test(trimmed)) {
    const parsedMs = Date.parse(trimmed);
    return Number.isNaN(parsedMs) ? null : new Date(parsedMs);
  }

  const match = NAIVE_DATETIME_PATTERN.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const msRaw = match[7] ? Number(match[7].padEnd(3, '0')) : 0;

  const wallClockUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, msRaw);
  const check = new Date(wallClockUtcMs);
  if (
    Number.isNaN(wallClockUtcMs) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }

  // Convert account local wall-clock time to exact UTC instant
  return new Date(wallClockUtcMs - accountTimezoneOffsetSeconds * 1000);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Formats a UTC Date instant into CloudShop query format `YYYY-MM-DD HH:mm:ss`
 * using the explicit account timezone offset (in seconds), never server local time.
 */
export function formatDateForCloudShopQuery(
  date: Date,
  accountTimezoneOffsetSeconds: number,
): string {
  const shifted = new Date(date.getTime() + accountTimezoneOffsetSeconds * 1000);
  return (
    `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())} ` +
    `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  );
}

/**
 * Extracts `external_updated_at` from a raw CloudShop record without mutating `raw_payload`.
 */
export function extractExternalUpdatedAt(
  record: Record<string, unknown>,
  entityType: CloudShopRawEntityType,
  accountTimezoneOffsetSeconds: number,
): Date | null {
  switch (entityType) {
    case 'product':
    case 'product_deleted':
      return (
        parseCloudShopDateTime(record['updated_at'], accountTimezoneOffsetSeconds) ??
        parseCloudShopDateTime(record['published_at'], accountTimezoneOffsetSeconds)
      );

    case 'sale':
    case 'purchase':
    case 'return_sale':
    case 'return_purchase':
    case 'stock_change': {
      const timeline = record['timeline'];
      if (isPlainObject(timeline)) {
        return (
          parseCloudShopDateTime(timeline['updated_at'], accountTimezoneOffsetSeconds) ??
          parseCloudShopDateTime(timeline['processed_at'], accountTimezoneOffsetSeconds) ??
          parseCloudShopDateTime(timeline['created_at'], accountTimezoneOffsetSeconds)
        );
      }
      return parseCloudShopDateTime(record['updated_at'], accountTimezoneOffsetSeconds);
    }

    case 'customer':
      return (
        parseCloudShopDateTime(record['date_modified'], accountTimezoneOffsetSeconds) ??
        parseCloudShopDateTime(record['date_created'], accountTimezoneOffsetSeconds)
      );

    case 'store':
    case 'category':
      return parseCloudShopDateTime(record['updated_at'], accountTimezoneOffsetSeconds);
  }
}

/**
 * Detects whether a raw CloudShop product payload has missing/array stock (`stock: []` or `stock: null`)
 * requiring a point `GET /product/{id}` fetch under BR-087.
 */
export function productNeedsPointStockFetch(record: Record<string, unknown>): boolean {
  const stock = record['stock'];
  return stock === null || stock === undefined || Array.isArray(stock);
}
