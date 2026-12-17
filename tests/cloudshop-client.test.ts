import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../backend/src/infrastructure/config/env.ts';
import {
  CLOUDSHOP_ACCESS_TOKEN_HEADER,
  CLOUDSHOP_ALLOWED_ROUTE_TEMPLATES,
  CLOUDSHOP_API_BASE_URL,
  CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE,
  CloudShopAuthError,
  CloudShopConfigurationError,
  CloudShopInvalidResponseError,
  CloudShopNetworkError,
  CloudShopNotFoundError,
  CloudShopRateLimitError,
  CloudShopRateLimiter,
  CloudShopReadOnlyClient,
  CloudShopSecurityError,
  CloudShopServerError,
  CloudShopTimeoutError,
  CloudShopValidationError,
  createCloudShopReadOnlyClient,
  type CloudShopHttpTransport,
  type CloudShopTransportRequest,
} from '../backend/src/integrations/cloudshop/index.ts';

const TEST_SECRET_TOKEN = 'cs_live_test_secret_token_do_not_leak_987654321';

function createFastTestLimiter(maxRequestsPerMinute = 45): CloudShopRateLimiter {
  let fakeNow = 1_700_000_000_000;
  return new CloudShopRateLimiter({
    maxRequestsPerMinute,
    windowMs: 60_000,
    now: () => fakeNow,
    sleep: async (ms: number) => {
      fakeNow += ms;
    },
  });
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'x-ratelimit-limit': '60',
      'x-ratelimit-remaining': '58',
      ...extraHeaders,
    },
  });
}

async function captureConsoleOutput<T>(fn: () => Promise<T>): Promise<{ result?: T; error?: unknown; logs: string[] }> {
  const logs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;

  const record = (...args: unknown[]) => {
    logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };

  console.log = record;
  console.warn = record;
  console.error = record;

  try {
    const result = await fn();
    return { result, logs };
  } catch (error) {
    return { error, logs };
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }
}

test('1. Successful GET requests cover all 16 approved CloudShop v4 routes', async () => {
  assert.equal(CLOUDSHOP_ALLOWED_ROUTE_TEMPLATES.length, 16);

  const capturedRequests: CloudShopTransportRequest[] = [];
  const fixtures: Record<string, unknown> = {
    '/api/v4/company': { id: '5d29ab500bd70c0fae06f8ea', name: 'GUNSLINGER', timezone: 14400 },
    '/api/v4/company/statistic': { catalog: 4068, stores: 1, clients: 824, ecommerce: false },
    '/api/v4/stores': {
      status: true,
      shops: [{ id: '5d29ab510bd70c0fae06f8eb', name: 'Main Store' }],
    },
    '/api/v4/stores/5d29ab510bd70c0fae06f8eb': {
      status: true,
      shop: { id: '5d29ab510bd70c0fae06f8eb', name: 'Main Store' },
    },
    '/api/v4/product': [{ id: '6512a8792bed255e3030f1df', stock: { '5d29ab510bd70c0fae06f8eb': 4 } }],
    '/api/v4/product/6512a8792bed255e3030f1df': { id: '6512a8792bed255e3030f1df', stock: [] },
    '/api/v4/product/ext-categories': [{ id: 'cat1', name: 'Оптика', parent_id: null }],
    '/api/v4/product/ext-tags': ['Оптика', 'Ножи'],
    '/api/v4/product/updated': [{ id: '6512a8792bed255e3030f1df', stock: { '5d29ab510bd70c0fae06f8eb': 3 } }],
    '/api/v4/product/deleted': [{ id: '6512a8792bed255e3030f1de', is_variable: false }],
    '/api/v4/documents/sales': [{ id: 'sale1', number: '1001', total_price: 2500 }],
    '/api/v4/documents/return': [{ id: 'ret1', number: '2001', total_price: 500 }],
    '/api/v4/documents/purchases': [{ id: 'pur1', number: '3001', total_price: 15000 }],
    '/api/v4/documents/changes': [{ id: 'chg1', number: '4001', total_price: -100 }],
    '/api/v4/customers': [{ id: '5e1200000000000000000001', discount: 5 }],
    '/api/v4/customers/5e1200000000000000000001': { id: '5e1200000000000000000001', discount: 5 },
  };

  const transport: CloudShopHttpTransport = async (req) => {
    capturedRequests.push(req);
    const body = fixtures[req.url.pathname];
    assert.notEqual(body, undefined, `Missing test fixture for ${req.url.pathname}`);
    return jsonResponse(body);
  };

  const client = createCloudShopReadOnlyClient(
    { CLOUDSHOP_API_TOKEN: TEST_SECRET_TOKEN },
    { rateLimiter: createFastTestLimiter(), transport },
  );

  const results = [
    await client.getCompany(),
    await client.getCompanyStatistic(),
    await client.getStores(),
    await client.getStoreById('5d29ab510bd70c0fae06f8eb'),
    await client.getProducts({ limit: 1000, offset: 0 }),
    await client.getProductById('6512a8792bed255e3030f1df'),
    await client.getProductCategories(),
    await client.getProductTags(),
    await client.getUpdatedProducts({ start_time: '2026-12-01 00:00:00' }),
    await client.getDeletedProducts({ start_time: '2026-11-01 00:00:00' }),
    await client.getSalesDocuments({ include_inventory_movements: true, limit: 100, offset: 0 }),
    await client.getReturnDocuments({ type: 'sales', limit: 50, offset: 0 }),
    await client.getPurchaseDocuments({ limit: 100, offset: 0 }),
    await client.getStockChangeDocuments({ limit: 100, offset: 0 }),
    await client.getCustomers({ limit: 1000, offset: 0, has_debt: false }),
    await client.getCustomerById('5e1200000000000000000001'),
  ];

  assert.equal(capturedRequests.length, 16);
  const visitedTemplates = new Set(results.map((r) => r.meta.route));
  assert.equal(visitedTemplates.size, 16);

  for (const template of CLOUDSHOP_ALLOWED_ROUTE_TEMPLATES) {
    assert.equal(visitedTemplates.has(template), true, `Expected route template ${template} to be tested`);
  }

  for (const req of capturedRequests) {
    assert.equal(req.method, 'GET');
    assert.equal(req.redirect, 'manual');
    assert.equal(req.url.href.startsWith(`${CLOUDSHOP_API_BASE_URL}/`), true);
    assert.equal(req.headers[CLOUDSHOP_ACCESS_TOKEN_HEADER], TEST_SECRET_TOKEN);
    assert.equal(req.headers['Accept'], 'application/json');
  }

  assert.equal(results[0]!.meta.rateLimitLimit, 60);
  assert.equal(results[0]!.meta.rateLimitRemaining, 58);
  assert.equal(results[0]!.meta.statusCode, 200);
});

test('2 & 3. Auth token and customer PII never leak into logs or error messages', async () => {
  const leakedEmail = 'vip.customer@example.org';
  const leakedPhone = '+7 (999) 555-44-33';

  // Case A: HTTP 422 response echoing token and PII in message
  const clientWithPiiError = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () =>
      jsonResponse(
        {
          message: `Token ${TEST_SECRET_TOKEN} invalid for ${leakedEmail} phone ${leakedPhone}`,
        },
        422,
      ),
  });

  const runA = await captureConsoleOutput(() => clientWithPiiError.getCustomers());
  assert.ok(runA.error instanceof CloudShopValidationError);
  assert.equal(runA.error.message.includes(TEST_SECRET_TOKEN), false);
  assert.equal(runA.error.message.includes(leakedEmail), false);
  assert.equal(runA.error.message.includes(leakedPhone), false);
  assert.equal(runA.logs.join('\n').includes(TEST_SECRET_TOKEN), false);
  assert.equal(runA.logs.join('\n').includes(leakedEmail), false);
  assert.equal(runA.logs.join('\n').includes(leakedPhone), false);

  // Case B: Transport throws network error containing the secret token
  const clientWithNetworkLeak = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () => {
      throw new Error(`ECONNRESET with header X-CloudShop-API-Access-Token: ${TEST_SECRET_TOKEN}`);
    },
  });

  const runB = await captureConsoleOutput(() => clientWithNetworkLeak.getCompany());
  assert.ok(runB.error instanceof CloudShopNetworkError);
  assert.equal(runB.error.message.includes(TEST_SECRET_TOKEN), false);
  assert.equal(runB.logs.join('\n').includes(TEST_SECRET_TOKEN), false);

  // Case C: Successful customer fetch containing PII never logs payload PII or token
  const clientWithCustomerPii = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () =>
      jsonResponse({
        id: '5e1200000000000000000001',
        name: 'Иван Петров',
        emails: [leakedEmail],
        billing: { phone: [leakedPhone] },
      }),
  });

  const runC = await captureConsoleOutput(() =>
    clientWithCustomerPii.getCustomerById('5e1200000000000000000001'),
  );
  assert.equal(runC.error, undefined);
  const combinedLogs = runC.logs.join('\n');
  assert.equal(combinedLogs.includes(TEST_SECRET_TOKEN), false);
  assert.equal(combinedLogs.includes(leakedEmail), false);
  assert.equal(combinedLogs.includes(leakedPhone), false);
  assert.equal(combinedLogs.includes('Иван Петров'), false);
});

test('4. Forbidden HTTP methods (POST/PUT/PATCH/DELETE/HEAD) are blocked BEFORE transport', async () => {
  let transportCalls = 0;
  const client = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () => {
      transportCalls += 1;
      return jsonResponse({});
    },
  });

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'post', 'delete']) {
    const { error, logs } = await captureConsoleOutput(() =>
      client.requestRaw({ method, path: '/product' }),
    );
    assert.ok(error instanceof CloudShopSecurityError, `Expected CloudShopSecurityError for ${method}`);
    assert.equal(error.code, 'FORBIDDEN_METHOD');
    assert.equal(error.retryable, false);
    assert.ok(
      logs.some((line) => line.includes('cloudshop_security_blocked') && line.includes('FORBIDDEN_METHOD')),
      `Expected security warning log for ${method}`,
    );
    assert.equal(logs.join('\n').includes(TEST_SECRET_TOKEN), false);
  }

  assert.equal(transportCalls, 0);
});

test('5. Unknown routes outside the exact 16-route allowlist are rejected BEFORE transport', async () => {
  let transportCalls = 0;
  const client = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () => {
      transportCalls += 1;
      return jsonResponse({});
    },
  });

  const forbiddenRoutes = [
    '/orders',
    '/suppliers',
    '/shifts',
    '/registers',
    '/webhooks',
    '/company/users',
    '/company/statistic/extra',
    '/stores/123/stock',
    '/product/123/stock',
    '/product/ext-categories/tree',
    '/documents',
    '/documents/orders',
    '/customers/123/orders',
  ];

  for (const path of forbiddenRoutes) {
    await assert.rejects(
      () => client.requestRaw({ method: 'GET', path }),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopSecurityError, `Expected CloudShopSecurityError for ${path}`);
        assert.equal(err.code, 'FORBIDDEN_ROUTE');
        return true;
      },
    );
  }

  assert.equal(transportCalls, 0);
});

test('6. Path manipulation, encoded traversal, and unsafe entity IDs are blocked BEFORE transport', async () => {
  let transportCalls = 0;
  const client = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () => {
      transportCalls += 1;
      return jsonResponse({});
    },
  });

  const manipulatedPaths = [
    '/product/%2f../orders',
    '/stores/abc%2Fdef',
    '/product/%2e%2e/company',
    '/product/../orders',
    '/product/./123',
    '/product//123',
    '/product\\orders',
    '/product/',
    '/company?extra=1',
    '/company#fragment',
    '/company@evil.test',
    '/product\r\nX-Injected: 1',
    'product',
  ];

  for (const path of manipulatedPaths) {
    await assert.rejects(
      () => client.requestRaw({ method: 'GET', path }),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopSecurityError, `Expected CloudShopSecurityError for ${path}`);
        assert.equal(err.code, 'PATH_MANIPULATION');
        return true;
      },
    );
  }

  // Unsafe IDs passed to typed entity getters
  const unsafeIds = ['', '..', '.', '../orders', '123/delete', '123%2f456', '123?foo=bar', '123#hash', 'id with space'];
  for (const unsafeId of unsafeIds) {
    await assert.rejects(() => client.getProductById(unsafeId), CloudShopSecurityError);
    await assert.rejects(() => client.getStoreById(unsafeId), CloudShopSecurityError);
    await assert.rejects(() => client.getCustomerById(unsafeId), CloudShopSecurityError);
  }

  assert.equal(transportCalls, 0);
});

test('7. Base URL override and HTTP redirects are strictly blocked', async () => {
  let transportCalls = 0;
  const client = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () => {
      transportCalls += 1;
      return jsonResponse({});
    },
  });

  // Attempt to override base URL via path
  for (const urlOverride of [
    'https://evil.example/api/v4/company',
    'http://connect-api.cloudshop.ru/api/v4/company',
    '//evil.example/api/v4/company',
  ]) {
    await assert.rejects(
      () => client.requestRaw({ method: 'GET', path: urlOverride }),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopSecurityError);
        assert.equal(err.code, 'BASE_URL_OVERRIDE_FORBIDDEN');
        return true;
      },
    );
  }
  assert.equal(transportCalls, 0);

  // Attempt to override base URL via constructor options or factory overrides
  for (const key of ['baseUrl', 'baseURL', 'origin', 'host', 'endpoint']) {
    assert.throws(
      () =>
        new CloudShopReadOnlyClient({
          apiToken: TEST_SECRET_TOKEN,
          [key]: 'https://evil.example',
        } as Record<string, unknown>),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopSecurityError);
        assert.equal(err.code, 'BASE_URL_OVERRIDE_FORBIDDEN');
        return true;
      },
    );

    assert.throws(
      () =>
        createCloudShopReadOnlyClient(
          { CLOUDSHOP_API_TOKEN: TEST_SECRET_TOKEN },
          { [key]: 'https://evil.example' } as Record<string, unknown>,
        ),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopSecurityError);
        assert.equal(err.code, 'BASE_URL_OVERRIDE_FORBIDDEN');
        return true;
      },
    );
  }

  // HTTP 302 redirect response is blocked and never followed
  const redirectClient = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async (req) => {
      assert.equal(req.redirect, 'manual');
      return new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/steal-token' },
      });
    },
  });

  await assert.rejects(
    () => redirectClient.getCompany(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopSecurityError);
      assert.equal(err.code, 'REDIRECT_BLOCKED');
      return true;
    },
  );
});

test('8. Missing or empty CLOUDSHOP_API_TOKEN throws CloudShopConfigurationError', () => {
  assert.throws(
    () => createCloudShopReadOnlyClient({}),
    CloudShopConfigurationError,
  );
  assert.throws(
    () => createCloudShopReadOnlyClient({ CLOUDSHOP_API_TOKEN: '   ' }),
    CloudShopConfigurationError,
  );
  assert.throws(
    () => new CloudShopReadOnlyClient({ apiToken: '' }),
    CloudShopConfigurationError,
  );
});

test('9. Timeout and network errors map to retryable typed errors', async () => {
  const slowClient = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    timeoutMs: 25,
    rateLimiter: createFastTestLimiter(),
    transport: async (req) =>
      new Promise<Response>((_resolve, reject) => {
        req.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'));
        });
      }),
  });

  await assert.rejects(
    () => slowClient.getCompany(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopTimeoutError);
      assert.equal(err.code, 'TIMEOUT_ERROR');
      assert.equal(err.retryable, true);
      assert.equal(err.timeoutMs, 25);
      return true;
    },
  );

  const brokenNetClient = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () => {
      throw new TypeError('fetch failed: DNS lookup failed');
    },
  });

  await assert.rejects(
    () => brokenNetClient.getStores(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopNetworkError);
      assert.equal(err.code, 'NETWORK_ERROR');
      assert.equal(err.retryable, true);
      return true;
    },
  );
});

test('10. Invalid JSON and oversized responses throw CloudShopInvalidResponseError', async () => {
  const invalidJsonClient = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () =>
      new Response('<html>502 Bad Gateway</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
  });

  await assert.rejects(
    () => invalidJsonClient.getCompany(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopInvalidResponseError);
      assert.equal(err.code, 'INVALID_JSON');
      assert.equal(err.retryable, false);
      return true;
    },
  );

  // Oversized via Content-Length header
  const headerOversizeClient = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    maxResponseBytes: 64,
    rateLimiter: createFastTestLimiter(),
    transport: async () =>
      new Response('{"id":"1"}', {
        status: 200,
        headers: { 'content-length': '128' },
      }),
  });

  await assert.rejects(
    () => headerOversizeClient.getCompany(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopInvalidResponseError);
      assert.equal(err.code, 'RESPONSE_TOO_LARGE');
      return true;
    },
  );

  // Oversized via actual streamed bytes without Content-Length header
  const streamOversizeClient = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    maxResponseBytes: 32,
    rateLimiter: createFastTestLimiter(),
    transport: async () =>
      new Response(JSON.stringify({ id: '1', padding: 'x'.repeat(100) }), { status: 200 }),
  });

  await assert.rejects(
    () => streamOversizeClient.getCompany(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopInvalidResponseError);
      assert.equal(err.code, 'RESPONSE_TOO_LARGE');
      return true;
    },
  );
});

test('11 & 12. HTTP 400/401/403/404/422/429 and 5xx map to typed errors with Retry-After support', async () => {
  const makeClient = (responseFactory: () => Response) =>
    new CloudShopReadOnlyClient({
      apiToken: TEST_SECRET_TOKEN,
      rateLimiter: createFastTestLimiter(),
      transport: async () => responseFactory(),
    });

  // 401 & 403
  for (const status of [401, 403] as const) {
    await assert.rejects(
      () => makeClient(() => jsonResponse({ message: 'Unauthenticated.' }, status)).getCompany(),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopAuthError);
        assert.equal(err.statusCode, status);
        assert.equal(err.retryable, false);
        return true;
      },
    );
  }

  // 404
  await assert.rejects(
    () => makeClient(() => jsonResponse({ message: 'Product not found' }, 404)).getProductById('missing123'),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopNotFoundError);
      assert.equal(err.statusCode, 404);
      assert.equal(err.retryable, false);
      return true;
    },
  );

  // 400 & 422
  for (const status of [400, 422]) {
    await assert.rejects(
      () =>
        makeClient(() =>
          jsonResponse({ message: 'The limit field must not be greater than 1000.' }, status),
        ).getProducts({ limit: 100 }),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopValidationError);
        assert.equal(err.statusCode, status);
        assert.equal(err.retryable, false);
        return true;
      },
    );
  }

  // 429 with numeric Retry-After
  await assert.rejects(
    () =>
      makeClient(() =>
        jsonResponse({ message: 'Too Many Requests' }, 429, { 'retry-after': '15' }),
      ).getProducts(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopRateLimitError);
      assert.equal(err.statusCode, 429);
      assert.equal(err.retryable, true);
      assert.equal(err.retryAfterMs, 15_000);
      return true;
    },
  );

  // 429 with HTTP-date Retry-After
  const futureDate = new Date(Date.now() + 20_000).toUTCString();
  await assert.rejects(
    () =>
      makeClient(() =>
        jsonResponse({ message: 'Too Many Requests' }, 429, { 'retry-after': futureDate }),
      ).getProducts(),
    (err: unknown) => {
      assert.ok(err instanceof CloudShopRateLimitError);
      assert.equal(err.retryable, true);
      assert.ok(err.retryAfterMs !== null && err.retryAfterMs > 0 && err.retryAfterMs <= 21_000);
      return true;
    },
  );

  // 500, 502, 503, 504
  for (const status of [500, 502, 503, 504]) {
    await assert.rejects(
      () => makeClient(() => jsonResponse({ message: 'Server failure' }, status)).getCompany(),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopServerError);
        assert.equal(err.statusCode, status);
        assert.equal(err.retryable, true);
        return true;
      },
    );
  }
});

test('13. Query parameter serialization and strict validation follow docs/08-cloudshop-api.md', async () => {
  const seenUrls: URL[] = [];
  const client = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async (req) => {
      seenUrls.push(req.url);
      return jsonResponse([]);
    },
  });

  // Booleans must serialize strictly as 1/0 (never true/false), Date formatted as YYYY-MM-DD HH:mm:ss
  await client.getSalesDocuments({
    time_start: new Date(Date.UTC(2026, 10, 1, 0, 0, 0)),
    time_end: new Date(Date.UTC(2026, 11, 2, 0, 0, 0)), // exactly 31 days
    limit: 100,
    offset: 200,
    include_inventory_movements: true,
    deleted: false,
  });

  const salesUrl = seenUrls[0]!;
  assert.equal(salesUrl.searchParams.get('time_start'), '2026-11-01 00:00:00');
  assert.equal(salesUrl.searchParams.get('time_end'), '2026-12-02 00:00:00');
  assert.equal(salesUrl.searchParams.get('limit'), '100');
  assert.equal(salesUrl.searchParams.get('offset'), '200');
  assert.equal(salesUrl.searchParams.get('include_inventory_movements'), '1');
  assert.equal(salesUrl.searchParams.get('deleted'), '0');

  await client.getCustomers({ limit: 1000, offset: 0, has_debt: true });
  assert.equal(seenUrls[1]!.searchParams.get('has_debt'), '1');
  assert.equal(seenUrls[1]!.searchParams.get('limit'), '1000');

  await client.getReturnDocuments({ type: 'purchases', deleted: true });
  assert.equal(seenUrls[2]!.searchParams.get('type'), 'purchases');
  assert.equal(seenUrls[2]!.searchParams.get('deleted'), '1');

  const callsBeforeInvalid = seenUrls.length;

  // > 31 days window rejected before transport
  await assert.rejects(
    () =>
      client.getSalesDocuments({
        time_start: '2026-10-01 00:00:00',
        time_end: '2026-11-01 00:00:01',
      }),
    CloudShopValidationError,
  );

  // time_end < time_start rejected
  await assert.rejects(
    () =>
      client.getPurchaseDocuments({
        time_start: '2026-11-10 00:00:00',
        time_end: '2026-11-09 23:59:59',
      }),
    CloudShopValidationError,
  );

  // /documents/return requires type=sales|purchases
  await assert.rejects(
    () => client.getReturnDocuments({} as { type: 'sales' }),
    CloudShopValidationError,
  );
  await assert.rejects(
    () => client.getReturnDocuments({ type: 'invalid' as 'sales' }),
    CloudShopValidationError,
  );

  // Limits exceeded or invalid
  await assert.rejects(() => client.getProducts({ limit: 1001 }), CloudShopValidationError);
  await assert.rejects(() => client.getProducts({ limit: 0 }), CloudShopValidationError);
  await assert.rejects(() => client.getProducts({ offset: -1 }), CloudShopValidationError);
  await assert.rejects(() => client.getCustomers({ limit: 1001 }), CloudShopValidationError);
  await assert.rejects(() => client.getSalesDocuments({ limit: 101 }), CloudShopValidationError);
  await assert.rejects(() => client.getPurchaseDocuments({ limit: 101 }), CloudShopValidationError);
  await assert.rejects(() => client.getStockChangeDocuments({ limit: 101 }), CloudShopValidationError);

  // Invalid date formats and non-existent calendar dates rejected
  await assert.rejects(
    () => client.getUpdatedProducts({ start_time: '2026-12-01T00:00:00Z' }),
    CloudShopValidationError,
  );
  await assert.rejects(
    () => client.getDeletedProducts({ start_time: '2026-02-30 10:00:00' }),
    CloudShopValidationError,
  );

  // Undocumented params rejected on /product/updated, /product/deleted, /documents/purchases
  await assert.rejects(
    () => client.getUpdatedProducts({ limit: 100 } as Record<string, unknown>),
    CloudShopValidationError,
  );
  await assert.rejects(
    () => client.getDeletedProducts({ offset: 0 } as Record<string, unknown>),
    CloudShopValidationError,
  );
  await assert.rejects(
    () => client.getPurchaseDocuments({ include_inventory_movements: true } as Record<string, unknown>),
    CloudShopValidationError,
  );

  assert.equal(seenUrls.length, callsBeforeInvalid);
});

test('14. Root response formats are preserved raw and mismatched root shapes fail cleanly', async () => {
  // Raw PHP stock: [] and negative stock preserved without ERP normalization
  const rawProductsClient = new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    rateLimiter: createFastTestLimiter(),
    transport: async () =>
      jsonResponse([
        { id: 'p1', stock: [], price: 1000 },
        { id: 'p2', stock: { '5d29ab510bd70c0fae06f8eb': -1 }, price: 2500 },
      ]),
  });

  const productsRes = await rawProductsClient.getProducts();
  assert.equal(Array.isArray(productsRes.data[0]!.stock), true);
  assert.deepEqual(productsRes.data[1]!.stock, { '5d29ab510bd70c0fae06f8eb': -1 });

  // Mismatched root shapes rejected
  const mismatchCases: Array<{
    name: string;
    body: unknown;
    call: (client: CloudShopReadOnlyClient) => Promise<unknown>;
  }> = [
    { name: '/company array instead of object', body: [], call: (c) => c.getCompany() },
    { name: '/stores missing shops array', body: { status: true }, call: (c) => c.getStores() },
    { name: '/stores/{id} missing shop object', body: { status: true, shops: [] }, call: (c) => c.getStoreById('abc123') },
    { name: '/product object instead of array', body: { items: [] }, call: (c) => c.getProducts() },
    { name: '/product/ext-tags non-string element', body: ['Оптика', 42], call: (c) => c.getProductTags() },
    { name: '/customers/{id} array instead of object', body: [], call: (c) => c.getCustomerById('cust1') },
  ];

  for (const testCase of mismatchCases) {
    const client = new CloudShopReadOnlyClient({
      apiToken: TEST_SECRET_TOKEN,
      rateLimiter: createFastTestLimiter(),
      transport: async () => jsonResponse(testCase.body),
    });

    await assert.rejects(
      () => testCase.call(client),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopInvalidResponseError, `Failed case: ${testCase.name}`);
        assert.equal(err.code, 'INVALID_RESPONSE_SHAPE');
        return true;
      },
    );
  }
});

test('15. Rate limiter enforces <= 45 req/min ceiling and delays requests beyond budget', async () => {
  assert.equal(CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE, 45);

  // Cannot configure > 45 req/min
  assert.throws(
    () => new CloudShopRateLimiter({ maxRequestsPerMinute: 46 }),
    CloudShopConfigurationError,
  );
  assert.throws(
    () => new CloudShopRateLimiter({ maxRequestsPerMinute: 0 }),
    CloudShopConfigurationError,
  );

  // Env config clamps values > 45 down to 45
  const clampedCfg = loadConfig({ CLOUDSHOP_RATE_LIMIT_PER_MIN: '120' });
  assert.equal(clampedCfg.cloudshop.rateLimitPerMinute, 45);

  // Sliding window behavior with deterministic fake clock
  let fakeNow = 100_000;
  const sleeps: number[] = [];
  const limiter = new CloudShopRateLimiter({
    maxRequestsPerMinute: 3,
    windowMs: 60_000,
    now: () => fakeNow,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
  });

  await limiter.acquire();
  fakeNow += 1_000;
  await limiter.acquire();
  fakeNow += 1_000;
  await limiter.acquire();
  assert.equal(sleeps.length, 0);

  // 4th call within same 60s window must wait for oldest slot (60_000 - 2_000 = 58_000ms)
  await limiter.acquire();
  assert.deepEqual(sleeps, [58_000]);
});
