import { logger } from '../../infrastructure/logging/logger.ts';
import {
  CloudShopSecurityError,
  type CloudShopSecurityErrorCode,
  redactSensitiveText,
} from './errors.ts';

export const CLOUDSHOP_API_ORIGIN = 'https://connect-api.cloudshop.ru' as const;
export const CLOUDSHOP_API_BASE_PATH = '/api/v4' as const;
export const CLOUDSHOP_API_BASE_URL = `${CLOUDSHOP_API_ORIGIN}${CLOUDSHOP_API_BASE_PATH}` as const;
export const CLOUDSHOP_ACCESS_TOKEN_HEADER = 'X-CloudShop-API-Access-Token' as const;

export const CLOUDSHOP_ALLOWED_ROUTE_TEMPLATES = [
  '/company',
  '/company/statistic',
  '/stores',
  '/stores/{store}',
  '/product',
  '/product/{product}',
  '/product/ext-categories',
  '/product/ext-tags',
  '/product/updated',
  '/product/deleted',
  '/documents/sales',
  '/documents/return',
  '/documents/purchases',
  '/documents/changes',
  '/customers',
  '/customers/{customer}',
] as const;

export type CloudShopRouteTemplate = (typeof CLOUDSHOP_ALLOWED_ROUTE_TEMPLATES)[number];

const STATIC_ALLOWED_ROUTES = new Set<string>([
  '/company',
  '/company/statistic',
  '/stores',
  '/product',
  '/product/ext-categories',
  '/product/ext-tags',
  '/product/updated',
  '/product/deleted',
  '/documents/sales',
  '/documents/return',
  '/documents/purchases',
  '/documents/changes',
  '/customers',
]);

// Safe external CloudShop entity IDs (24-char hex ObjectIds or safe alphanumeric/dash/underscore IDs).
const SAFE_ENTITY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL_OR_WHITESPACE_PATTERN = /[\u0000-\u0020\u007f]/;

function sanitizePathForSecurityLog(rawPath: string): string {
  const truncated = rawPath.slice(0, 120);
  return redactSensitiveText(truncated).replace(/[\u0000-\u0020\u007f]+/g, '?');
}

export function logAndThrowSecurityViolation(
  code: CloudShopSecurityErrorCode,
  message: string,
  context: {
    method?: string;
    rawPath?: string;
    statusCode?: number;
  },
): never {
  const safePath = context.rawPath ? sanitizePathForSecurityLog(context.rawPath) : undefined;
  logger.warn('CloudShop READ ONLY security policy blocked request', {
    event: 'cloudshop_security_blocked',
    code,
    method: context.method,
    path: safePath,
    ...(context.statusCode !== undefined ? { statusCode: context.statusCode } : {}),
  });

  throw new CloudShopSecurityError(code, message, {
    code,
    ...(context.method ? { method: context.method } : {}),
    ...(safePath ? { path: safePath } : {}),
  });
}

export function assertSafeEntityId(id: string, paramName: 'store' | 'product' | 'customer'): string {
  if (typeof id !== 'string' || id.length === 0) {
    logAndThrowSecurityViolation(
      'PATH_MANIPULATION',
      `CloudShop path parameter "${paramName}" must be a non-empty identifier`,
      { method: 'GET', rawPath: `/${paramName}/<empty>` },
    );
  }
  if (!SAFE_ENTITY_ID_PATTERN.test(id) || id === '.' || id === '..') {
    logAndThrowSecurityViolation(
      'PATH_MANIPULATION',
      `CloudShop path parameter "${paramName}" contains disallowed characters`,
      { method: 'GET', rawPath: `/${paramName}/${id}` },
    );
  }
  return id;
}

export interface ValidatedCloudShopRequestTarget {
  method: 'GET';
  routeTemplate: CloudShopRouteTemplate;
  exactPath: string;
  url: URL;
}

/**
 * Enforces Stage 1 READ ONLY policy (BR-084):
 * - strictly HTTP GET only;
 * - exact 16-route allowlist (never prefix matching);
 * - blocks full URLs, base URL overrides, encoded path traversal, dot segments, backslashes, query/fragment injection;
 * - double-checks final parsed URL origin and pathname against immutable CLOUDSHOP_API_BASE_URL.
 */
export function validateAndBuildReadOnlyTarget(
  method: string,
  rawPath: string,
  queryParams?: Record<string, string>,
): ValidatedCloudShopRequestTarget {
  const normalizedMethod = typeof method === 'string' ? method.trim().toUpperCase() : '';
  if (normalizedMethod !== 'GET') {
    logAndThrowSecurityViolation(
      'FORBIDDEN_METHOD',
      `CloudShop Stage 1 client is strictly READ ONLY; HTTP method "${normalizedMethod || '<empty>'}" is forbidden`,
      { method: normalizedMethod || '<empty>', rawPath },
    );
  }

  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    logAndThrowSecurityViolation(
      'FORBIDDEN_ROUTE',
      'CloudShop request path must be a non-empty relative API route',
      { method: 'GET', rawPath: String(rawPath) },
    );
  }

  // Block any attempt to inject a scheme/host/protocol-relative URL as the path
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath) || rawPath.startsWith('//')) {
    logAndThrowSecurityViolation(
      'BASE_URL_OVERRIDE_FORBIDDEN',
      'Overriding CloudShop base URL via request path is forbidden',
      { method: 'GET', rawPath },
    );
  }

  // Reject path manipulation: non-leading slash, trailing slash, encoded characters, backslashes,
  // embedded query/fragment, empty segments, dot segments, or whitespace/control characters.
  if (
    !rawPath.startsWith('/') ||
    rawPath.endsWith('/') ||
    rawPath.includes('//') ||
    rawPath.includes('\\') ||
    rawPath.includes('%') ||
    rawPath.includes('?') ||
    rawPath.includes('#') ||
    rawPath.includes('@') ||
    CONTROL_OR_WHITESPACE_PATTERN.test(rawPath)
  ) {
    logAndThrowSecurityViolation(
      'PATH_MANIPULATION',
      'CloudShop request path failed strict normalization and manipulation checks',
      { method: 'GET', rawPath },
    );
  }

  const segments = rawPath.slice(1).split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    logAndThrowSecurityViolation(
      'PATH_MANIPULATION',
      'CloudShop request path contains invalid or dot path segments',
      { method: 'GET', rawPath },
    );
  }

  let routeTemplate: CloudShopRouteTemplate | null = null;

  if (STATIC_ALLOWED_ROUTES.has(rawPath)) {
    routeTemplate = rawPath as CloudShopRouteTemplate;
  } else if (segments.length === 2) {
    const [prefix, entityId] = segments;
    if (
      (prefix === 'stores' || prefix === 'product' || prefix === 'customers') &&
      entityId !== undefined &&
      SAFE_ENTITY_ID_PATTERN.test(entityId)
    ) {
      if (prefix === 'stores') routeTemplate = '/stores/{store}';
      else if (prefix === 'product') routeTemplate = '/product/{product}';
      else routeTemplate = '/customers/{customer}';
    }
  }

  if (!routeTemplate) {
    logAndThrowSecurityViolation(
      'FORBIDDEN_ROUTE',
      'Requested CloudShop route is not in the approved Stage 1 16-route GET allowlist',
      { method: 'GET', rawPath },
    );
  }

  const finalUrl = new URL(`${CLOUDSHOP_API_BASE_URL}${rawPath}`);
  if (queryParams) {
    for (const [key, value] of Object.entries(queryParams)) {
      finalUrl.searchParams.set(key, value);
    }
  }

  // Defense-in-depth verification on the parsed URL object before any transport call
  const expectedPathname = `${CLOUDSHOP_API_BASE_PATH}${rawPath}`;
  if (
    finalUrl.protocol !== 'https:' ||
    finalUrl.origin !== CLOUDSHOP_API_ORIGIN ||
    finalUrl.pathname !== expectedPathname ||
    finalUrl.username !== '' ||
    finalUrl.password !== ''
  ) {
    logAndThrowSecurityViolation(
      'BASE_URL_OVERRIDE_FORBIDDEN',
      'Constructed CloudShop URL deviated from immutable allowed origin or base path',
      { method: 'GET', rawPath },
    );
  }

  return {
    method: 'GET',
    routeTemplate,
    exactPath: rawPath,
    url: finalUrl,
  };
}
