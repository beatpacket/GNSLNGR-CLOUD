const EMAIL_PII_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_PII_PATTERN = /(?:\+?\d[\d\s().-]{8,}\d)/g;
const HEADER_TOKEN_PATTERN = /(x-cloudshop-api-access-token\s*[:=]\s*)([^\s,;'"}\]]+)/gi;

/**
 * Scrubs API token, auth header values, and obvious email/phone PII from any diagnostic string.
 */
export function redactSensitiveText(input: string, secretToken?: string): string {
  let sanitized = input;
  if (secretToken && secretToken.length > 0) {
    sanitized = sanitized.split(secretToken).join('[REDACTED_TOKEN]');
  }
  sanitized = sanitized.replace(HEADER_TOKEN_PATTERN, '$1[REDACTED_TOKEN]');
  sanitized = sanitized.replace(EMAIL_PII_PATTERN, '[REDACTED_EMAIL]');
  sanitized = sanitized.replace(PHONE_PII_PATTERN, '[REDACTED_PHONE]');
  return sanitized;
}

export type CloudShopErrorCode =
  | 'CONFIGURATION_ERROR'
  | 'FORBIDDEN_METHOD'
  | 'FORBIDDEN_ROUTE'
  | 'BASE_URL_OVERRIDE_FORBIDDEN'
  | 'PATH_MANIPULATION'
  | 'REDIRECT_BLOCKED'
  | 'AUTH_ERROR'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'TIMEOUT_ERROR'
  | 'NETWORK_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_RESPONSE_SHAPE'
  | 'RESPONSE_TOO_LARGE'
  | 'UNEXPECTED_HTTP_STATUS';

export interface CloudShopErrorOptions {
  code: CloudShopErrorCode;
  message: string;
  statusCode?: number;
  retryable: boolean;
  route?: string;
  diagnostics?: Record<string, unknown>;
  cause?: unknown;
}

export class CloudShopError extends Error {
  public readonly code: CloudShopErrorCode;
  public readonly statusCode?: number;
  public readonly retryable: boolean;
  public readonly route?: string;
  public readonly diagnostics?: Record<string, unknown>;

  constructor(options: CloudShopErrorOptions) {
    super(options.message);
    this.name = 'CloudShopError';
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable;
    this.route = options.route;
    this.diagnostics = options.diagnostics;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export class CloudShopConfigurationError extends CloudShopError {
  constructor(message: string) {
    super({
      code: 'CONFIGURATION_ERROR',
      message,
      retryable: false,
    });
    this.name = 'CloudShopConfigurationError';
  }
}

export type CloudShopSecurityErrorCode =
  | 'FORBIDDEN_METHOD'
  | 'FORBIDDEN_ROUTE'
  | 'BASE_URL_OVERRIDE_FORBIDDEN'
  | 'PATH_MANIPULATION'
  | 'REDIRECT_BLOCKED';

export class CloudShopSecurityError extends CloudShopError {
  constructor(
    code: CloudShopSecurityErrorCode,
    message: string,
    diagnostics?: Record<string, unknown>,
  ) {
    super({
      code,
      message,
      retryable: false,
      diagnostics,
    });
    this.name = 'CloudShopSecurityError';
  }
}

export class CloudShopAuthError extends CloudShopError {
  constructor(statusCode: 401 | 403, route: string, detail?: string) {
    super({
      code: 'AUTH_ERROR',
      statusCode,
      route,
      retryable: false,
      message: detail
        ? `CloudShop authorization failed (HTTP ${statusCode}) on ${route}: ${detail}`
        : `CloudShop authorization failed (HTTP ${statusCode}) on ${route}`,
    });
    this.name = 'CloudShopAuthError';
  }
}

export class CloudShopNotFoundError extends CloudShopError {
  constructor(route: string, detail?: string) {
    super({
      code: 'NOT_FOUND',
      statusCode: 404,
      route,
      retryable: false,
      message: detail
        ? `CloudShop resource not found (HTTP 404) on ${route}: ${detail}`
        : `CloudShop resource not found (HTTP 404) on ${route}`,
    });
    this.name = 'CloudShopNotFoundError';
  }
}

export class CloudShopValidationError extends CloudShopError {
  constructor(message: string, options?: { statusCode?: number; route?: string; diagnostics?: Record<string, unknown> }) {
    super({
      code: 'VALIDATION_ERROR',
      statusCode: options?.statusCode,
      route: options?.route,
      retryable: false,
      message,
      diagnostics: options?.diagnostics,
    });
    this.name = 'CloudShopValidationError';
  }
}

export class CloudShopRateLimitError extends CloudShopError {
  public readonly retryAfterMs: number | null;

  constructor(route: string, retryAfterMs: number | null, detail?: string) {
    super({
      code: 'RATE_LIMITED',
      statusCode: 429,
      route,
      retryable: true,
      message: detail
        ? `CloudShop rate limit exceeded (HTTP 429) on ${route}: ${detail}`
        : `CloudShop rate limit exceeded (HTTP 429) on ${route}`,
      diagnostics: { retryAfterMs },
    });
    this.name = 'CloudShopRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class CloudShopServerError extends CloudShopError {
  constructor(statusCode: number, route: string, detail?: string) {
    super({
      code: 'SERVER_ERROR',
      statusCode,
      route,
      retryable: true,
      message: detail
        ? `CloudShop server error (HTTP ${statusCode}) on ${route}: ${detail}`
        : `CloudShop server error (HTTP ${statusCode}) on ${route}`,
    });
    this.name = 'CloudShopServerError';
  }
}

export class CloudShopTimeoutError extends CloudShopError {
  public readonly timeoutMs: number;

  constructor(route: string, timeoutMs: number) {
    super({
      code: 'TIMEOUT_ERROR',
      route,
      retryable: true,
      message: `CloudShop request timed out after ${timeoutMs}ms on ${route}`,
      diagnostics: { timeoutMs },
    });
    this.name = 'CloudShopTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class CloudShopNetworkError extends CloudShopError {
  constructor(route: string, detail: string) {
    super({
      code: 'NETWORK_ERROR',
      route,
      retryable: true,
      message: `CloudShop network error on ${route}: ${detail}`,
    });
    this.name = 'CloudShopNetworkError';
  }
}

export class CloudShopInvalidResponseError extends CloudShopError {
  constructor(
    code: 'INVALID_JSON' | 'INVALID_RESPONSE_SHAPE' | 'RESPONSE_TOO_LARGE',
    route: string,
    message: string,
    statusCode?: number,
    diagnostics?: Record<string, unknown>,
  ) {
    super({
      code,
      statusCode,
      route,
      retryable: false,
      message,
      diagnostics,
    });
    this.name = 'CloudShopInvalidResponseError';
  }
}
