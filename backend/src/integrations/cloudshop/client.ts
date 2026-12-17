import { loadConfig } from '../../infrastructure/config/env.ts';
import { logger } from '../../infrastructure/logging/logger.ts';
import {
  CloudShopAuthError,
  CloudShopConfigurationError,
  CloudShopError,
  CloudShopInvalidResponseError,
  CloudShopNetworkError,
  CloudShopNotFoundError,
  CloudShopRateLimitError,
  CloudShopServerError,
  CloudShopTimeoutError,
  CloudShopValidationError,
  redactSensitiveText,
} from './errors.ts';
import {
  CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE,
  type CloudShopRateLimiter,
  sharedCloudShopRateLimiter,
} from './rate-limiter.ts';
import {
  CLOUDSHOP_ACCESS_TOKEN_HEADER,
  type CloudShopRouteTemplate,
  assertSafeEntityId,
  logAndThrowSecurityViolation,
  validateAndBuildReadOnlyTarget,
} from './security.ts';
import type {
  CloudShopApiResponse,
  CloudShopCategory,
  CloudShopClientOptions,
  CloudShopCompany,
  CloudShopCompanyStatistic,
  CloudShopCustomer,
  CloudShopCustomersParams,
  CloudShopDateInput,
  CloudShopDocument,
  CloudShopDocumentRangeParams,
  CloudShopHttpTransport,
  CloudShopPaginationParams,
  CloudShopProduct,
  CloudShopProductUpdatesParams,
  CloudShopRawRequestOptions,
  CloudShopReturnDocumentsParams,
  CloudShopSalesDocumentsParams,
  CloudShopStoreEnvelope,
  CloudShopStoresEnvelope,
  CloudShopTransportRequest,
} from './types.ts';

const CLOUDSHOP_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const MAX_DOCUMENT_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
const MAX_CATALOG_LIMIT = 1000;
const MAX_DOCUMENT_LIMIT = 100;
const FORBIDDEN_BASE_URL_OPTION_KEYS = ['baseUrl', 'baseURL', 'origin', 'host', 'endpoint'] as const;

type RootShapeKind =
  | 'object'
  | 'array'
  | 'string_array'
  | 'stores_envelope'
  | 'store_envelope';

const ROUTE_ROOT_SHAPES: Record<CloudShopRouteTemplate, RootShapeKind> = {
  '/company': 'object',
  '/company/statistic': 'object',
  '/stores': 'stores_envelope',
  '/stores/{store}': 'store_envelope',
  '/product': 'array',
  '/product/{product}': 'object',
  '/product/ext-categories': 'array',
  '/product/ext-tags': 'string_array',
  '/product/updated': 'array',
  '/product/deleted': 'array',
  '/documents/sales': 'array',
  '/documents/return': 'array',
  '/documents/purchases': 'array',
  '/documents/changes': 'array',
  '/customers': 'array',
  '/customers/{customer}': 'object',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatCloudShopDateTime(
  value: CloudShopDateInput,
  paramName: string,
  route: CloudShopRouteTemplate,
): { formatted: string; timestampMs: number } {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) {
      throw new CloudShopValidationError(`Invalid Date passed for query parameter "${paramName}"`, {
        route,
      });
    }
    const formatted =
      `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())} ` +
      `${pad2(value.getUTCHours())}:${pad2(value.getUTCMinutes())}:${pad2(value.getUTCSeconds())}`;
    return { formatted, timestampMs: ms };
  }

  if (typeof value !== 'string') {
    throw new CloudShopValidationError(
      `Query parameter "${paramName}" must be a Date or "YYYY-MM-DD HH:mm:ss" string`,
      { route },
    );
  }

  const trimmed = value.trim();
  const match = CLOUDSHOP_DATETIME_PATTERN.exec(trimmed);
  if (!match) {
    throw new CloudShopValidationError(
      `Query parameter "${paramName}" must strictly match "YYYY-MM-DD HH:mm:ss"`,
      { route },
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  const timestampMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(timestampMs);
  if (
    Number.isNaN(timestampMs) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    throw new CloudShopValidationError(
      `Query parameter "${paramName}" contains a non-existent calendar date or time`,
      { route },
    );
  }

  return { formatted: trimmed, timestampMs };
}

function serializeBooleanFlag(
  value: boolean,
  paramName: string,
  route: CloudShopRouteTemplate,
): '1' | '0' {
  if (typeof value !== 'boolean') {
    throw new CloudShopValidationError(
      `Query parameter "${paramName}" must be a boolean (serialized strictly as 1 or 0)`,
      { route },
    );
  }
  return value ? '1' : '0';
}

function assertAllowedKeys(
  params: Record<string, unknown>,
  allowedKeys: readonly string[],
  route: CloudShopRouteTemplate,
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(params)) {
    if (!allowed.has(key)) {
      throw new CloudShopValidationError(
        `Undocumented or unsupported query parameter "${key}" for ${route}`,
        { route },
      );
    }
  }
}

function applyPaginationQuery(
  query: Record<string, string>,
  params: CloudShopPaginationParams,
  maxLimit: number,
  route: CloudShopRouteTemplate,
): void {
  if (params.limit !== undefined) {
    if (!Number.isInteger(params.limit) || params.limit < 1 || params.limit > maxLimit) {
      throw new CloudShopValidationError(
        `Query parameter "limit" for ${route} must be an integer between 1 and ${maxLimit}`,
        { route },
      );
    }
    query['limit'] = String(params.limit);
  }

  if (params.offset !== undefined) {
    if (!Number.isInteger(params.offset) || params.offset < 0) {
      throw new CloudShopValidationError(
        `Query parameter "offset" for ${route} must be a non-negative integer`,
        { route },
      );
    }
    query['offset'] = String(params.offset);
  }
}

function applyDocumentRangeQuery(
  query: Record<string, string>,
  params: CloudShopDocumentRangeParams,
  route: CloudShopRouteTemplate,
): void {
  let startMs: number | null = null;
  let endMs: number | null = null;

  if (params.time_start !== undefined) {
    const parsedStart = formatCloudShopDateTime(params.time_start, 'time_start', route);
    query['time_start'] = parsedStart.formatted;
    startMs = parsedStart.timestampMs;
  }

  if (params.time_end !== undefined) {
    const parsedEnd = formatCloudShopDateTime(params.time_end, 'time_end', route);
    query['time_end'] = parsedEnd.formatted;
    endMs = parsedEnd.timestampMs;
  }

  if (startMs !== null && endMs !== null) {
    if (endMs < startMs) {
      throw new CloudShopValidationError(
        `Query parameter "time_end" must be greater than or equal to "time_start" for ${route}`,
        { route },
      );
    }
    if (endMs - startMs > MAX_DOCUMENT_WINDOW_MS) {
      throw new CloudShopValidationError(
        `The period between time_start and time_end must not exceed 31 days for ${route}`,
        { route },
      );
    }
  }

  applyPaginationQuery(query, params, MAX_DOCUMENT_LIMIT, route);

  if (params.deleted !== undefined) {
    query['deleted'] = serializeBooleanFlag(params.deleted, 'deleted', route);
  }
}

function parseOptionalHeaderInt(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (!raw) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function parseRetryAfterMs(headerValue: string | null, nowMs = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }
  }

  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isNaN(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }

  return null;
}

function extractSafeErrorDetail(rawText: string, secretToken: string): string | undefined {
  if (!rawText) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (isPlainObject(parsed) && typeof parsed['message'] === 'string' && parsed['message'].trim()) {
      return redactSensitiveText(parsed['message'].trim().slice(0, 200), secretToken);
    }
  } catch {
    // Non-JSON error body: intentionally do not expose raw HTML/text payloads that might echo secrets or PII.
  }
  return undefined;
}

function assertValidRootShape(
  parsed: unknown,
  expectedShape: RootShapeKind,
  route: CloudShopRouteTemplate,
  statusCode: number,
): void {
  let valid = false;

  switch (expectedShape) {
    case 'object':
      valid = isPlainObject(parsed);
      break;
    case 'array':
      valid = Array.isArray(parsed);
      break;
    case 'string_array':
      valid = Array.isArray(parsed) && parsed.every((item) => typeof item === 'string');
      break;
    case 'stores_envelope':
      valid =
        isPlainObject(parsed) &&
        typeof parsed['status'] === 'boolean' &&
        Array.isArray(parsed['shops']);
      break;
    case 'store_envelope':
      valid =
        isPlainObject(parsed) &&
        typeof parsed['status'] === 'boolean' &&
        isPlainObject(parsed['shop']);
      break;
  }

  if (!valid) {
    throw new CloudShopInvalidResponseError(
      'INVALID_RESPONSE_SHAPE',
      route,
      `CloudShop response root shape mismatch on ${route}: expected ${expectedShape}`,
      statusCode,
      { expectedShape },
    );
  }
}

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
  route: CloudShopRouteTemplate,
): Promise<{ text: string; bytesReceived: number }> {
  const declaredLength = parseOptionalHeaderInt(response.headers, 'content-length');
  if (declaredLength !== null && declaredLength > maxBytes) {
    if (response.body) {
      await response.body.cancel().catch(() => undefined);
    }
    throw new CloudShopInvalidResponseError(
      'RESPONSE_TOO_LARGE',
      route,
      `CloudShop response declared Content-Length ${declaredLength} exceeds limit of ${maxBytes} bytes on ${route}`,
      response.status,
      { declaredLength, maxBytes },
    );
  }

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new CloudShopInvalidResponseError(
              'RESPONSE_TOO_LARGE',
              route,
              `CloudShop response size exceeded limit of ${maxBytes} bytes on ${route}`,
              response.status,
              { maxBytes },
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return {
      text: new TextDecoder('utf-8').decode(merged),
      bytesReceived: totalBytes,
    };
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    throw new CloudShopInvalidResponseError(
      'RESPONSE_TOO_LARGE',
      route,
      `CloudShop response size ${buffer.byteLength} exceeds limit of ${maxBytes} bytes on ${route}`,
      response.status,
      { bytesReceived: buffer.byteLength, maxBytes },
    );
  }

  return {
    text: new TextDecoder('utf-8').decode(buffer),
    bytesReceived: buffer.byteLength,
  };
}

const defaultFetchTransport: CloudShopHttpTransport = async (
  request: CloudShopTransportRequest,
): Promise<Response> => {
  return fetch(request.url.toString(), {
    method: 'GET',
    headers: request.headers,
    signal: request.signal,
    redirect: 'manual',
  });
};

function assertNoBaseUrlOverride(options: object): void {
  const optionRecord = options as Record<string, unknown>;
  for (const forbiddenKey of FORBIDDEN_BASE_URL_OPTION_KEYS) {
    if (forbiddenKey in optionRecord && optionRecord[forbiddenKey] !== undefined) {
      logAndThrowSecurityViolation(
        'BASE_URL_OVERRIDE_FORBIDDEN',
        `Overriding CloudShop API base URL via "${forbiddenKey}" option is forbidden`,
        { method: 'GET', rawPath: `<option:${forbiddenKey}>` },
      );
    }
  }
}

export class CloudShopReadOnlyClient {
  private readonly apiToken: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly rateLimiter: CloudShopRateLimiter;
  private readonly transport: CloudShopHttpTransport;

  constructor(options: CloudShopClientOptions = {}) {
    assertNoBaseUrlOverride(options);

    const defaults = loadConfig().cloudshop;
    const resolvedToken =
      options.apiToken !== undefined ? options.apiToken.trim() : defaults.apiToken?.trim() ?? '';

    if (!resolvedToken) {
      throw new CloudShopConfigurationError(
        'CLOUDSHOP_API_TOKEN is required to initialize CloudShopReadOnlyClient',
      );
    }

    const timeoutMs = options.timeoutMs ?? defaults.timeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new CloudShopConfigurationError('CloudShop timeoutMs must be a positive integer');
    }

    const maxResponseBytes = options.maxResponseBytes ?? defaults.maxResponseBytes;
    if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1) {
      throw new CloudShopConfigurationError(
        'CloudShop maxResponseBytes must be a positive integer',
      );
    }

    const rateLimiter = options.rateLimiter ?? sharedCloudShopRateLimiter;
    if (rateLimiter.maxRequestsPerMinute > CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE) {
      throw new CloudShopConfigurationError(
        `CloudShop rate limiter cannot exceed ${CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE} req/min`,
      );
    }

    this.apiToken = resolvedToken;
    this.timeoutMs = timeoutMs;
    this.maxResponseBytes = maxResponseBytes;
    this.rateLimiter = rateLimiter;
    this.transport = options.transport ?? defaultFetchTransport;
  }

  /**
   * Low-level guarded entry point. Enforces HTTP GET only, exact 16-route allowlist,
   * base URL confinement, rate limit, timeout, size ceiling, and root JSON shape validation.
   */
  public async requestRaw<T = unknown>(
    options: CloudShopRawRequestOptions,
  ): Promise<CloudShopApiResponse<T>> {
    const method = options.method ?? 'GET';
    return this.executeReadOnlyRequest<T>(method, options.path, options.query);
  }

  // 1. GET /company
  public async getCompany(): Promise<CloudShopApiResponse<CloudShopCompany>> {
    return this.executeReadOnlyRequest<CloudShopCompany>('GET', '/company');
  }

  // 2. GET /company/statistic
  public async getCompanyStatistic(): Promise<CloudShopApiResponse<CloudShopCompanyStatistic>> {
    return this.executeReadOnlyRequest<CloudShopCompanyStatistic>('GET', '/company/statistic');
  }

  // 3. GET /stores
  public async getStores(): Promise<CloudShopApiResponse<CloudShopStoresEnvelope>> {
    return this.executeReadOnlyRequest<CloudShopStoresEnvelope>('GET', '/stores');
  }

  // 4. GET /stores/{store}
  public async getStoreById(storeId: string): Promise<CloudShopApiResponse<CloudShopStoreEnvelope>> {
    const safeId = assertSafeEntityId(storeId, 'store');
    return this.executeReadOnlyRequest<CloudShopStoreEnvelope>('GET', `/stores/${safeId}`);
  }

  // 5. GET /product
  public async getProducts(
    params: CloudShopPaginationParams = {},
  ): Promise<CloudShopApiResponse<CloudShopProduct[]>> {
    const route: CloudShopRouteTemplate = '/product';
    assertAllowedKeys(params as Record<string, unknown>, ['limit', 'offset'], route);
    const query: Record<string, string> = {};
    applyPaginationQuery(query, params, MAX_CATALOG_LIMIT, route);
    return this.executeReadOnlyRequest<CloudShopProduct[]>('GET', '/product', query);
  }

  // 6. GET /product/{product}
  public async getProductById(productId: string): Promise<CloudShopApiResponse<CloudShopProduct>> {
    const safeId = assertSafeEntityId(productId, 'product');
    return this.executeReadOnlyRequest<CloudShopProduct>('GET', `/product/${safeId}`);
  }

  // 7. GET /product/ext-categories
  public async getProductCategories(): Promise<CloudShopApiResponse<CloudShopCategory[]>> {
    return this.executeReadOnlyRequest<CloudShopCategory[]>('GET', '/product/ext-categories');
  }

  // 8. GET /product/ext-tags
  public async getProductTags(): Promise<CloudShopApiResponse<string[]>> {
    return this.executeReadOnlyRequest<string[]>('GET', '/product/ext-tags');
  }

  // 9. GET /product/updated (no limit/offset supported by CloudShop API)
  public async getUpdatedProducts(
    params: CloudShopProductUpdatesParams = {},
  ): Promise<CloudShopApiResponse<CloudShopProduct[]>> {
    const route: CloudShopRouteTemplate = '/product/updated';
    assertAllowedKeys(params as Record<string, unknown>, ['start_time'], route);
    const query: Record<string, string> = {};
    if (params.start_time !== undefined) {
      query['start_time'] = formatCloudShopDateTime(params.start_time, 'start_time', route).formatted;
    }
    return this.executeReadOnlyRequest<CloudShopProduct[]>('GET', '/product/updated', query);
  }

  // 10. GET /product/deleted (no limit/offset supported by CloudShop API)
  public async getDeletedProducts(
    params: CloudShopProductUpdatesParams = {},
  ): Promise<CloudShopApiResponse<CloudShopProduct[]>> {
    const route: CloudShopRouteTemplate = '/product/deleted';
    assertAllowedKeys(params as Record<string, unknown>, ['start_time'], route);
    const query: Record<string, string> = {};
    if (params.start_time !== undefined) {
      query['start_time'] = formatCloudShopDateTime(params.start_time, 'start_time', route).formatted;
    }
    return this.executeReadOnlyRequest<CloudShopProduct[]>('GET', '/product/deleted', query);
  }

  // 11. GET /documents/sales
  public async getSalesDocuments(
    params: CloudShopSalesDocumentsParams = {},
  ): Promise<CloudShopApiResponse<CloudShopDocument[]>> {
    const route: CloudShopRouteTemplate = '/documents/sales';
    assertAllowedKeys(
      params as Record<string, unknown>,
      ['time_start', 'time_end', 'limit', 'offset', 'include_inventory_movements', 'deleted'],
      route,
    );
    const query: Record<string, string> = {};
    applyDocumentRangeQuery(query, params, route);
    if (params.include_inventory_movements !== undefined) {
      query['include_inventory_movements'] = serializeBooleanFlag(
        params.include_inventory_movements,
        'include_inventory_movements',
        route,
      );
    }
    return this.executeReadOnlyRequest<CloudShopDocument[]>('GET', '/documents/sales', query);
  }

  // 12. GET /documents/return (type=sales|purchases is mandatory)
  public async getReturnDocuments(
    params: CloudShopReturnDocumentsParams,
  ): Promise<CloudShopApiResponse<CloudShopDocument[]>> {
    const route: CloudShopRouteTemplate = '/documents/return';
    if (!params || !isPlainObject(params)) {
      throw new CloudShopValidationError(
        'Query parameter "type" ("sales" | "purchases") is required for /documents/return',
        { route },
      );
    }
    assertAllowedKeys(
      params as unknown as Record<string, unknown>,
      ['type', 'time_start', 'time_end', 'limit', 'offset', 'deleted'],
      route,
    );
    if (params.type !== 'sales' && params.type !== 'purchases') {
      throw new CloudShopValidationError(
        'Query parameter "type" for /documents/return must be strictly "sales" or "purchases"',
        { route },
      );
    }

    const query: Record<string, string> = { type: params.type };
    applyDocumentRangeQuery(query, params, route);
    return this.executeReadOnlyRequest<CloudShopDocument[]>('GET', '/documents/return', query);
  }

  // 13. GET /documents/purchases
  public async getPurchaseDocuments(
    params: CloudShopDocumentRangeParams = {},
  ): Promise<CloudShopApiResponse<CloudShopDocument[]>> {
    const route: CloudShopRouteTemplate = '/documents/purchases';
    assertAllowedKeys(
      params as Record<string, unknown>,
      ['time_start', 'time_end', 'limit', 'offset', 'deleted'],
      route,
    );
    const query: Record<string, string> = {};
    applyDocumentRangeQuery(query, params, route);
    return this.executeReadOnlyRequest<CloudShopDocument[]>('GET', '/documents/purchases', query);
  }

  // 14. GET /documents/changes
  public async getStockChangeDocuments(
    params: CloudShopDocumentRangeParams = {},
  ): Promise<CloudShopApiResponse<CloudShopDocument[]>> {
    const route: CloudShopRouteTemplate = '/documents/changes';
    assertAllowedKeys(
      params as Record<string, unknown>,
      ['time_start', 'time_end', 'limit', 'offset', 'deleted'],
      route,
    );
    const query: Record<string, string> = {};
    applyDocumentRangeQuery(query, params, route);
    return this.executeReadOnlyRequest<CloudShopDocument[]>('GET', '/documents/changes', query);
  }

  // 15. GET /customers
  public async getCustomers(
    params: CloudShopCustomersParams = {},
  ): Promise<CloudShopApiResponse<CloudShopCustomer[]>> {
    const route: CloudShopRouteTemplate = '/customers';
    assertAllowedKeys(params as Record<string, unknown>, ['limit', 'offset', 'has_debt'], route);
    const query: Record<string, string> = {};
    applyPaginationQuery(query, params, MAX_CATALOG_LIMIT, route);
    if (params.has_debt !== undefined) {
      query['has_debt'] = serializeBooleanFlag(params.has_debt, 'has_debt', route);
    }
    return this.executeReadOnlyRequest<CloudShopCustomer[]>('GET', '/customers', query);
  }

  // 16. GET /customers/{customer}
  public async getCustomerById(customerId: string): Promise<CloudShopApiResponse<CloudShopCustomer>> {
    const safeId = assertSafeEntityId(customerId, 'customer');
    return this.executeReadOnlyRequest<CloudShopCustomer>('GET', `/customers/${safeId}`);
  }

  private async executeReadOnlyRequest<T>(
    method: string,
    rawPath: string,
    query?: Record<string, string>,
  ): Promise<CloudShopApiResponse<T>> {
    // 1. Security policy runs BEFORE rate limiter or any network call.
    const target = validateAndBuildReadOnlyTarget(method, rawPath, query);

    // 2. Enforce shared <= 45 req/min budget.
    await this.rateLimiter.acquire();

    const startedAt = Date.now();
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    let response: Response;
    try {
      response = await this.transport({
        method: 'GET',
        url: target.url,
        headers: {
          [CLOUDSHOP_ACCESS_TOKEN_HEADER]: this.apiToken,
          Accept: 'application/json',
        },
        signal: controller.signal,
        redirect: 'manual',
      });
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      if (controller.signal.aborted) {
        logger.warn('CloudShop request timed out', {
          event: 'cloudshop_request_timeout',
          route: target.routeTemplate,
          timeoutMs: this.timeoutMs,
          durationMs,
        });
        throw new CloudShopTimeoutError(target.routeTemplate, this.timeoutMs);
      }

      const rawMessage = err instanceof Error ? err.message : 'Unknown transport error';
      const safeMessage = redactSensitiveText(rawMessage, this.apiToken);
      logger.warn('CloudShop network error', {
        event: 'cloudshop_network_error',
        route: target.routeTemplate,
        durationMs,
        detail: safeMessage,
      });
      throw new CloudShopNetworkError(target.routeTemplate, safeMessage);
    } finally {
      clearTimeout(timeoutHandle);
    }

    // 3. Explicitly block redirects (3xx or opaqueredirect) so the auth token is never forwarded elsewhere.
    if (
      response.type === 'opaqueredirect' ||
      (response.status >= 300 && response.status <= 399)
    ) {
      if (response.body) {
        await response.body.cancel().catch(() => undefined);
      }
      logAndThrowSecurityViolation(
        'REDIRECT_BLOCKED',
        `CloudShop client blocked HTTP ${response.status} redirect on ${target.routeTemplate}`,
        {
          method: 'GET',
          rawPath: target.exactPath,
          statusCode: response.status,
        },
      );
    }

    const rateLimitLimit = parseOptionalHeaderInt(response.headers, 'x-ratelimit-limit');
    const rateLimitRemaining = parseOptionalHeaderInt(response.headers, 'x-ratelimit-remaining');

    const { text, bytesReceived } = await readResponseTextWithLimit(
      response,
      this.maxResponseBytes,
      target.routeTemplate,
    );
    const durationMs = Date.now() - startedAt;

    // 4. Map non-2xx HTTP status codes to typed CloudShop errors without leaking secrets or PII.
    if (response.status < 200 || response.status >= 300) {
      const safeDetail = extractSafeErrorDetail(text, this.apiToken);
      this.handleHttpErrorStatus(
        response.status,
        response.headers,
        target.routeTemplate,
        durationMs,
        safeDetail,
      );
    }

    // 5. Parse JSON and validate expected root shape for the matched route.
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      logger.warn('CloudShop returned invalid JSON', {
        event: 'cloudshop_invalid_json',
        route: target.routeTemplate,
        statusCode: response.status,
        bytesReceived,
        durationMs,
      });
      throw new CloudShopInvalidResponseError(
        'INVALID_JSON',
        target.routeTemplate,
        `CloudShop returned malformed JSON on ${target.routeTemplate}`,
        response.status,
      );
    }

    const expectedShape = ROUTE_ROOT_SHAPES[target.routeTemplate];
    assertValidRootShape(parsed, expectedShape, target.routeTemplate, response.status);

    logger.info('CloudShop GET request completed', {
      event: 'cloudshop_request_ok',
      route: target.routeTemplate,
      statusCode: response.status,
      bytesReceived,
      durationMs,
      ...(rateLimitRemaining !== null ? { rateLimitRemaining } : {}),
    });

    return {
      data: parsed as T,
      meta: {
        route: target.routeTemplate,
        exactPath: target.exactPath,
        statusCode: response.status,
        durationMs,
        bytesReceived,
        rateLimitLimit,
        rateLimitRemaining,
      },
    };
  }

  private handleHttpErrorStatus(
    statusCode: number,
    headers: Headers,
    route: CloudShopRouteTemplate,
    durationMs: number,
    safeDetail?: string,
  ): never {
    logger.warn('CloudShop HTTP error response', {
      event: 'cloudshop_http_error',
      route,
      statusCode,
      durationMs,
    });

    if (statusCode === 401 || statusCode === 403) {
      throw new CloudShopAuthError(statusCode, route, safeDetail);
    }
    if (statusCode === 404) {
      throw new CloudShopNotFoundError(route, safeDetail);
    }
    if (statusCode === 400 || statusCode === 422) {
      throw new CloudShopValidationError(
        safeDetail
          ? `CloudShop rejected request parameters (HTTP ${statusCode}) on ${route}: ${safeDetail}`
          : `CloudShop rejected request parameters (HTTP ${statusCode}) on ${route}`,
        { statusCode, route },
      );
    }
    if (statusCode === 429) {
      const retryAfterMs = parseRetryAfterMs(headers.get('retry-after'));
      throw new CloudShopRateLimitError(route, retryAfterMs, safeDetail);
    }
    if (statusCode >= 500 && statusCode <= 599) {
      throw new CloudShopServerError(statusCode, route, safeDetail);
    }

    throw new CloudShopError({
      code: 'UNEXPECTED_HTTP_STATUS',
      statusCode,
      route,
      retryable: false,
      message: safeDetail
        ? `CloudShop returned unexpected HTTP ${statusCode} on ${route}: ${safeDetail}`
        : `CloudShop returned unexpected HTTP ${statusCode} on ${route}`,
    });
  }
}

export function createCloudShopReadOnlyClient(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Omit<CloudShopClientOptions, 'apiToken'> = {},
): CloudShopReadOnlyClient {
  assertNoBaseUrlOverride(overrides);
  const cfg = loadConfig(env).cloudshop;
  return new CloudShopReadOnlyClient({
    apiToken: cfg.apiToken ?? '',
    timeoutMs: overrides.timeoutMs ?? cfg.timeoutMs,
    maxResponseBytes: overrides.maxResponseBytes ?? cfg.maxResponseBytes,
    rateLimiter: overrides.rateLimiter ?? sharedCloudShopRateLimiter,
    transport: overrides.transport,
  });
}
