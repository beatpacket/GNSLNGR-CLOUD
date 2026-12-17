import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../backend/src/db/schema/index.ts';
import { ensureSystemRbacAndSettings } from '../backend/src/db/seed-rbac.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';
import {
  claimNextJob,
  enqueueJob,
  failJob,
} from '../backend/src/infrastructure/queue/job-queue.ts';
import { writeAuditLog } from '../backend/src/repositories/audit.repository.ts';
import {
  CLOUDSHOP_INGEST_JOB_TYPES,
  CloudShopAuthError,
  CloudShopInvalidResponseError,
  CloudShopRateLimitError,
  CloudShopRateLimiter,
  CloudShopRawIngestionService,
  CloudShopReadOnlyClient,
  CloudShopServerError,
  CloudShopSyncRepository,
  CloudShopTimeoutError,
  canonicalizeJson,
  classifyWorkerJobError,
  computePayloadHash,
  createCloudShopIngestionJobHandlers,
  formatDateForCloudShopQuery,
  parseCloudShopDateTime,
  type CloudShopHttpTransport,
  type CloudShopTransportRequest,
} from '../backend/src/integrations/cloudshop/index.ts';

dotenv.config();

const TEST_SECRET_TOKEN = 'cs_raw_ingest_test_token_never_leak_5544332211';
const TEST_PII_EMAIL = 'secret.buyer@example.org';
const TEST_PII_PHONE = '+7 (912) 345-67-89';
const TEST_OWNER_EMAIL = 'owner.private@example.org';
const TEST_OWNER_PHONE = '+7 (900) 111-22-33';

const BUSINESS_TABLES_MUST_STAY_UNTOUCHED = [
  'categories',
  'product_tags',
  'product_tag_links',
  'products',
  'product_barcodes',
  'product_external_links',
  'product_price_history',
  'warehouses',
  'inventory_balances',
  'stock_snapshots',
  'stock_snapshot_warehouses',
  'stock_snapshot_items',
  'stock_movements',
  'stock_adjustments',
  'stock_adjustment_items',
  'inventory_discrepancies',
  'suppliers',
  'purchase_receipts',
  'purchase_receipt_items',
  'sales',
  'sale_items',
  'returns',
  'return_items',
  'customers',
  'customer_external_links',
  'media_files',
  'product_images',
  'cloudshop_import_results',
] as const;

let testPool: Pool | null = null;
let testDb: ReturnType<typeof drizzle<typeof schema>> | null = null;
let repo: CloudShopSyncRepository | null = null;
let initialBusinessCounts: Record<string, number> = {};

function requirePool(): Pool {
  assert.ok(testPool, 'Test PostgreSQL pool not initialized');
  return testPool;
}

function requireDb(): ReturnType<typeof drizzle<typeof schema>> {
  assert.ok(testDb, 'Test Drizzle DB not initialized');
  return testDb;
}

function requireRepo(): CloudShopSyncRepository {
  assert.ok(repo, 'CloudShopSyncRepository not initialized');
  return repo;
}

function createFastLimiter(): CloudShopRateLimiter {
  let now = 1_700_000_000_000;
  return new CloudShopRateLimiter({
    maxRequestsPerMinute: 45,
    windowMs: 60_000,
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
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
      'x-ratelimit-remaining': '57',
      ...extraHeaders,
    },
  });
}

function makeClient(transport: CloudShopHttpTransport, timeoutMs = 5000): CloudShopReadOnlyClient {
  return new CloudShopReadOnlyClient({
    apiToken: TEST_SECRET_TOKEN,
    timeoutMs,
    rateLimiter: createFastLimiter(),
    transport,
  });
}

async function captureConsole<T>(
  fn: () => Promise<T>,
): Promise<{ result?: T; error?: unknown; logs: string[] }> {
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

async function snapshotBusinessTableCounts(): Promise<Record<string, number>> {
  const pool = requirePool();
  const counts: Record<string, number> = {};
  for (const table of BUSINESS_TABLES_MUST_STAY_UNTOUCHED) {
    const res = await pool.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM "${table}"`);
    counts[table] = Number.parseInt(res.rows[0]?.cnt ?? '0', 10) || 0;
  }
  return counts;
}

async function cleanSyncTestData(): Promise<void> {
  const pool = requirePool();
  // Clean ONLY sync/queue test artifacts in the isolated STAGE1_TEST_DB_NAME database
  await pool.query(`DELETE FROM cloudshop_raw_records WHERE source = 'cloudshop'`);
  await pool.query(`DELETE FROM sync_cursors WHERE integration = 'cloudshop'`);
  await pool.query(`DELETE FROM sync_runs WHERE integration = 'cloudshop'`);
  await pool.query(`DELETE FROM background_jobs WHERE job_type LIKE 'cloudshop.ingest.%' OR job_type = 'test.non_cloudshop_job'`);
  await pool.query(`DELETE FROM audit_logs WHERE action = 'cloudshop.auth_failed'`);
}

describe('Task 1.3 — Pure Canonical JSON & Account-Timezone Date Parsing', () => {
  test('canonicalizeJson and computePayloadHash are key-order independent but array-order sensitive', () => {
    const a = { b: 1, a: { y: true, x: [1, 2, 3] }, c: null };
    const b = { c: null, a: { x: [1, 2, 3], y: true }, b: 1 };
    const c = { c: null, a: { x: [1, 3, 2], y: true }, b: 1 };

    assert.equal(canonicalizeJson(a), canonicalizeJson(b));
    assert.equal(computePayloadHash(a), computePayloadHash(b));
    assert.equal(computePayloadHash(a).length, 64);
    assert.notEqual(computePayloadHash(a), computePayloadHash(c));
  });

  test('naive CloudShop timestamps use explicit account timezone offset (company.timezone), never server TZ', () => {
    // UTC+4 (14400 seconds): "2026-12-10 14:15:02" -> 2026-12-10T10:15:02.000Z
    const parsedUtcPlus4 = parseCloudShopDateTime('2026-12-10 14:15:02', 14400);
    assert.equal(parsedUtcPlus4?.toISOString(), '2026-12-10T10:15:02.000Z');

    // UTC+7 (25200 seconds): same naive string -> 2026-12-10T07:15:02.000Z
    const parsedUtcPlus7 = parseCloudShopDateTime('2026-12-10 14:15:02', 25200);
    assert.equal(parsedUtcPlus7?.toISOString(), '2026-12-10T07:15:02.000Z');

    // Explicit offset string ignores account offset and preserves its exact instant
    const parsedExplicit = parseCloudShopDateTime('2026-12-11T16:18:55+00:00', 14400);
    assert.equal(parsedExplicit?.toISOString(), '2026-12-11T16:18:55.000Z');

    // Formatting query timestamps back to account wall-clock time
    const formatted = formatDateForCloudShopQuery(new Date('2026-12-10T10:15:02.000Z'), 14400);
    assert.equal(formatted, '2026-12-10 14:15:02');
  });
});

describe('Task 1.3 — CloudShop Raw Data Ingestion (PostgreSQL Integration)', () => {
  before(async () => {
    const expectedTestDb = process.env['STAGE1_TEST_DB_NAME']?.trim();
    if (!expectedTestDb) {
      throw new Error(
        'Refusing to run Task 1.3 DB tests: STAGE1_TEST_DB_NAME environment variable is not set.',
      );
    }

    const sslOption = buildPostgresSslOption({
      mode: parsePostgresSslMode(process.env['SQL_SSL_MODE']),
      caCert: process.env['SQL_SSL_CA_CERT'],
      caFile: process.env['SQL_SSL_CA_FILE']?.trim(),
      allowSelfSigned: process.env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
    });

    testPool = new Pool({
      host: process.env['SQL_HOST'],
      port: process.env['SQL_PORT'] ? Number(process.env['SQL_PORT']) : undefined,
      database: expectedTestDb,
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      ssl: sslOption,
      max: 8,
    });

    const dbCheck = await testPool.query<{ db_name: string }>('SELECT current_database() AS db_name');
    const actualDbName = dbCheck.rows[0]?.db_name;
    if (actualDbName !== expectedTestDb) {
      await testPool.end();
      testPool = null;
      throw new Error(
        `Refusing to run Task 1.3 DB tests: connected database "${actualDbName}" does not match STAGE1_TEST_DB_NAME="${expectedTestDb}"`,
      );
    }

    testDb = drizzle(testPool, { schema });
    repo = new CloudShopSyncRepository({ database: testDb, pgPool: testPool });
    await ensureSystemRbacAndSettings(testDb);
    await cleanSyncTestData();
    initialBusinessCounts = await snapshotBusinessTableCounts();
  });

  beforeEach(async () => {
    await cleanSyncTestData();
  });

  after(async () => {
    if (testPool) {
      // Restore default cloudshop_sync_enabled=false and verify zero business table mutations
      await testPool.query(
        `UPDATE system_settings SET value = 'false'::jsonb WHERE key = 'cloudshop_sync_enabled'`,
      );
      await cleanSyncTestData();
      const finalCounts = await snapshotBusinessTableCounts();
      assert.deepEqual(
        finalCounts,
        initialBusinessCounts,
        'Task 1.3 must NOT insert or modify any normalized ERP business tables',
      );
      await testPool.end();
      testPool = null;
    }
  });

  test('1. Initial catalog bootstrap: metadata without PII, stores, categories, tags, paginated products, point GET /product/{id}, deleted & customers', async () => {
    const requests: CloudShopTransportRequest[] = [];
    const fixedNow = new Date('2026-12-13T12:00:00.000Z');

    const transport: CloudShopHttpTransport = async (req) => {
      requests.push(req);
      assert.equal(req.method, 'GET');

      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({
          id: '5d29ab500bd70c0fae06f8ea',
          name: 'GUNSLINGER',
          plan: 'base',
          country: 'country_RU',
          currency: { code: 'RUB', symbol: 'руб.' },
          timezone: 14400,
          invited: 1563011920,
          currentUser: {
            id: 'owner1',
            name: 'Owner Secret Name',
            email: TEST_OWNER_EMAIL,
            phone: TEST_OWNER_PHONE,
          },
        });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({
          catalog: 4068,
          stores: 1,
          registers: 1,
          clients: 824,
          suppliers: 44,
          staff: 3,
          ecommerce: false,
        });
      }
      if (req.url.pathname === '/api/v4/stores') {
        return jsonResponse({
          status: true,
          shops: [
            { id: '5d29ab510bd70c0fae06f8eb', name: 'Main Store' },
            { id: '5d29ab510bd70c0fae06f8ee', name: 'Acquiring Account' },
            { id: '5d29ab510bd70c0fae06f8f0', name: 'Cash Register 1' },
          ],
        });
      }
      if (req.url.pathname === '/api/v4/product/ext-categories') {
        return jsonResponse([
          { id: 'cat_1', name: 'Оптика', parent_id: null },
          { _id: 'cat_2', name: 'Ножи', parent_id: 'cat_1' },
        ]);
      }
      if (req.url.pathname === '/api/v4/product/ext-tags') {
        return jsonResponse(['Ножи', 'Оптика', 'Арбалеты']);
      }
      if (req.url.pathname === '/api/v4/product') {
        const offset = Number(req.url.searchParams.get('offset') ?? '0');
        if (offset === 0) {
          return jsonResponse([
            {
              id: 'prod_ok',
              updated_at: '2026-12-10 14:15:02',
              price: 1500,
              stock: { '5d29ab510bd70c0fae06f8eb': -1 },
            },
            {
              id: 'prod_empty_stock',
              updated_at: '2026-12-10 15:00:00',
              price: 2200,
              stock: [],
            },
          ]);
        }
        if (offset === 2) {
          return jsonResponse([
            {
              id: 'prod_null_stock_404',
              updated_at: '2026-12-10 16:00:00',
              price: 3000,
              stock: null,
            },
          ]);
        }
        return jsonResponse([]);
      }
      if (req.url.pathname === '/api/v4/product/prod_empty_stock') {
        return jsonResponse({
          id: 'prod_empty_stock',
          updated_at: '2026-12-10 15:00:00',
          price: 2200,
          stock: { '5d29ab510bd70c0fae06f8eb': 7, '5d29ab510bd70c0fae06f8ee': 0 },
        });
      }
      if (req.url.pathname === '/api/v4/product/prod_null_stock_404') {
        return jsonResponse({ message: 'Product not found' }, 404);
      }
      if (req.url.pathname === '/api/v4/product/deleted') {
        return jsonResponse([
          { id: 'prod_del_1', updated_at: '2026-11-01 10:00:00', is_variable: false },
        ]);
      }
      if (req.url.pathname === '/api/v4/customers') {
        return jsonResponse([
          {
            id: 'cust_1',
            date_modified: '2026-11-20 09:10:00',
            name: 'Иван Сидоров',
            emails: [TEST_PII_EMAIL],
            billing: { phone: [TEST_PII_PHONE] },
          },
        ]);
      }

      throw new Error(`Unexpected path in mock transport: ${req.url.pathname}`);
    };

    const service = new CloudShopRawIngestionService({
      client: makeClient(transport),
      repository: requireRepo(),
      now: () => fixedNow,
    });

    const { result: bootstrap, error, logs } = await captureConsole(async () => {
      const boot = await service.runInitialCatalogBootstrap({ productPageSize: 2 });
      const customers = await service.ingestCustomers({ pageSize: 10 });
      return { boot, customers };
    });

    assert.equal(error, undefined);
    assert.ok(bootstrap);
    assert.equal(bootstrap.boot.companyTimezoneOffsetSeconds, 14400);
    assert.equal(bootstrap.boot.stores.recordsInserted, 3);
    assert.equal(bootstrap.boot.categories.recordsInserted, 2);
    assert.equal(bootstrap.boot.tagsCount, 3);
    assert.equal(bootstrap.boot.products.pagesFetched, 2);
    assert.equal(bootstrap.boot.products.paginationCompleted, true);
    // 3 bulk products + 1 detailed version for prod_empty_stock = 4 rows
    assert.equal(bootstrap.boot.products.recordsInserted, 4);
    assert.equal(bootstrap.boot.products.pointFetch?.candidates, 2);
    assert.equal(bootstrap.boot.products.pointFetch?.insertedVersions, 1);
    assert.equal(bootstrap.boot.products.pointFetch?.notFound, 1);
    assert.equal(bootstrap.boot.deletedProducts.recordsInserted, 1);
    assert.equal(bootstrap.customers.recordsInserted, 1);

    // Verify company_meta cursor contains timezone=14400 and NO owner PII
    const companyCursor = await requireRepo().getSyncCursor('company_meta');
    assert.equal(companyCursor?.cursorMeta?.company?.timezoneOffsetSeconds, 14400);
    const companyMetaJson = JSON.stringify(companyCursor?.cursorMeta ?? {});
    assert.equal(companyMetaJson.includes(TEST_OWNER_EMAIL), false);
    assert.equal(companyMetaJson.includes(TEST_OWNER_PHONE), false);
    assert.equal(companyMetaJson.includes('Owner Secret Name'), false);

    // Verify product_tags cursor stores digest, not full raw dump
    const tagsCursor = await requireRepo().getSyncCursor('product_tags');
    assert.equal(tagsCursor?.cursorMeta?.tags?.tagsCount, 3);
    assert.equal(tagsCursor?.cursorMeta?.tags?.tagsHash.length, 64);

    // Verify raw payloads preserve original JSON verbatim (including stock: [] and naive date string)
    const rawRows = await requirePool().query<{
      entity_type: string;
      external_id: string;
      raw_payload: Record<string, unknown>;
      external_updated_at: Date | null;
    }>(
      `SELECT entity_type, external_id, raw_payload, external_updated_at
       FROM cloudshop_raw_records
       WHERE entity_type = 'product'
       ORDER BY external_id, received_at ASC`,
    );
    assert.equal(rawRows.rows.length, 4);

    const emptyStockVersions = rawRows.rows.filter((r) => r.external_id === 'prod_empty_stock');
    assert.equal(emptyStockVersions.length, 2);
    assert.equal(Array.isArray(emptyStockVersions[0]!.raw_payload['stock']), true);
    assert.deepEqual(emptyStockVersions[1]!.raw_payload['stock'], {
      '5d29ab510bd70c0fae06f8eb': 7,
      '5d29ab510bd70c0fae06f8ee': 0,
    });

    // Verify naive date "2026-12-10 14:15:02" interpreted in UTC+4 (14400s) -> 2026-12-10T10:15:02.000Z
    // while raw_payload.updated_at remains untouched!
    const prodOk = rawRows.rows.find((r) => r.external_id === 'prod_ok')!;
    assert.equal(prodOk.raw_payload['updated_at'], '2026-12-10 14:15:02');
    assert.equal(prodOk.external_updated_at?.toISOString(), '2026-12-10T10:15:02.000Z');
    assert.deepEqual(prodOk.raw_payload['stock'], { '5d29ab510bd70c0fae06f8eb': -1 });

    // Verify zero secret token or PII in logs
    const allLogs = logs.join('\n');
    assert.equal(allLogs.includes(TEST_SECRET_TOKEN), false);
    assert.equal(allLogs.includes(TEST_PII_EMAIL), false);
    assert.equal(allLogs.includes(TEST_PII_PHONE), false);
    assert.equal(allLogs.includes(TEST_OWNER_EMAIL), false);
    assert.equal(allLogs.includes('Иван Сидоров'), false);
  });

  test('2. Idempotency and append-only versioning: repeated identical run inserts 0 rows; mutated object creates new version without altering old row', async () => {
    let price = 1000;
    const transport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({ id: 'comp1', timezone: 14400 });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ catalog: 2 });
      }
      if (req.url.pathname === '/api/v4/product') {
        return jsonResponse([
          { id: 'p_same', updated_at: '2026-12-10 10:00:00', price: 500, stock: { wh1: 2 } },
          { id: 'p_changing', updated_at: '2026-12-10 10:00:00', price, stock: { wh1: 5 } },
        ]);
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const service = new CloudShopRawIngestionService({
      client: makeClient(transport),
      repository: requireRepo(),
    });

    const first = await service.ingestProductsFull({ pageSize: 10 });
    assert.equal(first.recordsFetched, 2);
    assert.equal(first.recordsInserted, 2);
    assert.equal(first.recordsUnchanged, 0);

    // Capture initial rows verbatim
    const beforeSnapshot = await requirePool().query(
      `SELECT id, external_id, payload_hash, raw_payload, received_at FROM cloudshop_raw_records ORDER BY external_id`,
    );

    // Run 2 with identical data -> 0 inserted
    const second = await service.ingestProductsFull({ pageSize: 10 });
    assert.equal(second.recordsFetched, 2);
    assert.equal(second.recordsInserted, 0);
    assert.equal(second.recordsUnchanged, 2);

    // Mutate price of p_changing -> exactly 1 new version inserted alongside untouched original
    price = 1250;
    const third = await service.ingestProductsFull({ pageSize: 10 });
    assert.equal(third.recordsFetched, 2);
    assert.equal(third.recordsInserted, 1);
    assert.equal(third.recordsUnchanged, 1);

    const afterSnapshot = await requirePool().query(
      `SELECT id, external_id, payload_hash, raw_payload, received_at FROM cloudshop_raw_records ORDER BY external_id, received_at ASC`,
    );
    assert.equal(afterSnapshot.rows.length, 3);

    // Verify original two rows are 100% untouched (immutable)
    for (const orig of beforeSnapshot.rows) {
      const matching = afterSnapshot.rows.find((r) => r.id === orig.id);
      assert.ok(matching);
      assert.equal(matching.payload_hash, orig.payload_hash);
      assert.deepEqual(matching.raw_payload, orig.raw_payload);
      assert.equal(matching.received_at.toISOString(), orig.received_at.toISOString());
    }
  });

  test('3. Mid-pagination crash recovery on products_full + incremental products_updated without limit/offset', async () => {
    let failPage2Once = true;
    const seenUpdatedUrls: URL[] = [];

    const transport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({ id: 'comp1', timezone: 14400 });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ catalog: 5 });
      }
      if (req.url.pathname === '/api/v4/product') {
        const offset = Number(req.url.searchParams.get('offset') ?? '0');
        if (offset === 0) {
          return jsonResponse([
            { id: 'p1', stock: { wh1: 1 } },
            { id: 'p2', stock: { wh1: 2 } },
          ]);
        }
        if (offset === 2) {
          if (failPage2Once) {
            failPage2Once = false;
            return jsonResponse({ message: 'Temporary upstream outage' }, 503);
          }
          return jsonResponse([
            { id: 'p3', stock: { wh1: 3 } },
            { id: 'p4', stock: { wh1: 4 } },
          ]);
        }
        if (offset === 4) {
          return jsonResponse([{ id: 'p5', stock: { wh1: 5 } }]);
        }
      }
      if (req.url.pathname === '/api/v4/product/updated') {
        seenUpdatedUrls.push(req.url);
        return jsonResponse([{ id: 'p2', price: 999, stock: { wh1: 1 } }]);
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    let currentNow = new Date('2026-12-13T10:00:00.000Z');
    const service = new CloudShopRawIngestionService({
      client: makeClient(transport),
      repository: requireRepo(),
      now: () => currentNow,
    });

    // Attempt 1 fails on page 2 (offset=2) after persisting page 1 (p1, p2)
    await assert.rejects(
      () => service.ingestProductsFull({ pageSize: 2 }),
      CloudShopServerError,
    );

    const midCursor = await requireRepo().getSyncCursor('products_full');
    assert.equal(midCursor?.lastSyncedAt, null);
    assert.equal(midCursor?.cursorMeta?.paginationCompleted, false);
    assert.equal(midCursor?.cursorMeta?.inProgressOffset, 2);
    assert.equal(await requireRepo().countRawRecordsByEntityType('product'), 2);

    // Attempt 2 resumes from offset=2 and finishes p3, p4, p5 without skipping or re-fetching page 1
    currentNow = new Date('2026-12-13T10:05:00.000Z');
    const resumed = await service.ingestProductsFull({ pageSize: 2 });
    assert.equal(resumed.paginationCompleted, true);
    assert.equal(resumed.recordsInserted, 3);
    assert.equal(await requireRepo().countRawRecordsByEntityType('product'), 5);

    // last_synced_at preserves earliest start of the interrupted full scan (10:00:00Z)
    const doneCursor = await requireRepo().getSyncCursor('products_full');
    assert.equal(doneCursor?.lastSyncedAt?.toISOString(), '2026-12-13T10:00:00.000Z');
    assert.equal(doneCursor?.cursorMeta?.inProgressOffset, null);

    // Incremental /product/updated uses last_synced_at - 15m in UTC+4 (09:45Z -> 13:45:00) and NO limit/offset
    currentNow = new Date('2026-12-13T10:10:00.000Z');
    const inc = await service.ingestProductsIncremental();
    assert.equal(inc.recordsInserted, 1);
    assert.equal(seenUpdatedUrls.length, 1);
    assert.equal(seenUpdatedUrls[0]!.searchParams.get('start_time'), '2026-12-13 13:45:00');
    assert.equal(seenUpdatedUrls[0]!.searchParams.has('limit'), false);
    assert.equal(seenUpdatedUrls[0]!.searchParams.has('offset'), false);
  });

  test('4. All 5 document streams: deleted omitted (avoids CloudShop empty [] bug), <=31d windowing, mid-window crash recovery, zero gaps, and forward incremental sync', async () => {
    const requestedUrls: URL[] = [];
    let failSalesWindow2Page2Once = true;

    const transport: CloudShopHttpTransport = async (req) => {
      requestedUrls.push(req.url);
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({ id: 'comp1', timezone: 14400, invited: 1704067200 });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ catalog: 1 });
      }

      // Every active document request MUST omit `deleted` (CloudShop API returns [] for deleted=0)
      if (req.url.pathname.startsWith('/api/v4/documents/')) {
        assert.equal(
          req.url.searchParams.has('deleted'),
          false,
          `Document stream ${req.url.pathname} must NOT send deleted query param`,
        );
        const offset = Number(req.url.searchParams.get('offset') ?? '0');
        const tStart = req.url.searchParams.get('time_start')!;
        const tEnd = req.url.searchParams.get('time_end')!;

        if (req.url.pathname === '/api/v4/documents/sales') {
          assert.equal(req.url.searchParams.get('include_inventory_movements'), '1');
          // Window 2 starts in Oct 2026 -> simulate 2 pages + crash on page 2 once
          if (tStart.startsWith('2026-10-') && offset === 0) {
            return jsonResponse([
              { id: `sale_${tStart}_0`, timeline: { updated_at: '2026-10-20T12:00:00+00:00' } },
              { id: `sale_${tStart}_1`, timeline: { updated_at: '2026-10-21T12:00:00+00:00' } },
            ]);
          }
          if (tStart.startsWith('2026-10-') && offset === 2) {
            if (failSalesWindow2Page2Once) {
              failSalesWindow2Page2Once = false;
              return jsonResponse({ message: 'Too Many Requests' }, 429, { 'retry-after': '12' });
            }
            return jsonResponse([
              { id: `sale_${tStart}_2`, timeline: { updated_at: '2026-10-22T12:00:00+00:00' } },
            ]);
          }
          return jsonResponse([
            { id: `sale_${tStart}_${tEnd}_${offset}`, timeline: { updated_at: '2026-12-01T12:00:00+00:00' } },
          ]);
        }

        if (req.url.pathname === '/api/v4/documents/return') {
          const retType = req.url.searchParams.get('type');
          assert.ok(retType === 'sales' || retType === 'purchases');
          return jsonResponse([{ id: `ret_${retType}_${tStart}` }]);
        }

        if (req.url.pathname === '/api/v4/documents/purchases') {
          return jsonResponse([{ id: `pur_${tStart}` }]);
        }

        if (req.url.pathname === '/api/v4/documents/changes') {
          return jsonResponse([{ id: `chg_${tStart}` }]);
        }
      }

      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const anchorNow = new Date('2026-12-13T00:00:00.000Z');
    const targetStart = new Date('2026-09-09T00:00:00.000Z'); // 95 days -> 4 windows (30+30+30+5)
    const service = new CloudShopRawIngestionService({
      client: makeClient(transport),
      repository: requireRepo(),
      now: () => anchorNow,
    });

    // Step 1 on sales backfill: Window 1 (Nov 13 - Dec 13) succeeds, Window 2 (Oct 14 - Nov 13) fails with 429 on page 2
    await assert.rejects(
      () =>
        service.ingestDocumentsBackfillStep('documents_sales', {
          targetStart,
          windowDays: 30,
          maxWindowsPerRun: 4,
          pageSize: 2,
        }),
      (err: unknown) => {
        assert.ok(err instanceof CloudShopRateLimitError);
        assert.equal(err.retryAfterMs, 12_000);
        return true;
      },
    );

    // Verify Window 1 progress persisted and Window 2 page checkpoint saved
    const salesCursorMid = await requireRepo().getSyncCursor('documents_sales');
    assert.equal(salesCursorMid?.historyBackfillUntil?.toISOString(), '2026-11-13T00:00:00.000Z');
    assert.equal(salesCursorMid?.cursorMeta?.inProgressDirection, 'backfill');
    assert.equal(salesCursorMid?.cursorMeta?.inProgressWindowStartIso, '2026-10-14T00:00:00.000Z');
    assert.equal(salesCursorMid?.cursorMeta?.inProgressWindowOffset, 2);

    // Step 2 resumes Window 2 at offset=2, then completes Windows 3 & 4 without gaps!
    const resumedSales = await service.ingestDocumentsBackfillStep('documents_sales', {
      targetStart,
      windowDays: 30,
      maxWindowsPerRun: 4,
      pageSize: 2,
    });
    assert.equal(resumedSales.status, 'completed');
    assert.equal(resumedSales.hasMoreBackfill, false);
    assert.equal(resumedSales.windowsCompleted, 3);
    assert.equal(resumedSales.cursorHistoryBackfillUntil, targetStart.toISOString());
    // 1 (win1) + 3 (win2: 2 before crash + 1 after resume) + 1 (win3) + 1 (win4) = 6 raw sales
    assert.equal(await requireRepo().countRawRecordsByEntityType('sale'), 6);

    // Verify the other 4 document streams work end-to-end
    const retSales = await service.ingestDocumentsIncremental('documents_return_sales', {
      startTime: new Date('2026-12-01T00:00:00.000Z'),
      endTime: anchorNow,
    });
    const retPurchases = await service.ingestDocumentsIncremental('documents_return_purchases', {
      startTime: new Date('2026-12-01T00:00:00.000Z'),
      endTime: anchorNow,
    });
    const purchases = await service.ingestDocumentsIncremental('documents_purchases', {
      startTime: new Date('2026-12-01T00:00:00.000Z'),
      endTime: anchorNow,
    });
    const changes = await service.ingestDocumentsIncremental('documents_changes', {
      startTime: new Date('2026-12-01T00:00:00.000Z'),
      endTime: anchorNow,
    });

    assert.equal(retSales.recordsInserted, 1);
    assert.equal(retPurchases.recordsInserted, 1);
    assert.equal(purchases.recordsInserted, 1);
    assert.equal(changes.recordsInserted, 1);
    assert.equal(await requireRepo().countRawRecordsByEntityType('return_sale'), 1);
    assert.equal(await requireRepo().countRawRecordsByEntityType('return_purchase'), 1);
    assert.equal(await requireRepo().countRawRecordsByEntityType('purchase'), 1);
    assert.equal(await requireRepo().countRawRecordsByEntityType('stock_change'), 1);

    // Forward incremental sync on sales with 40-day gap splits automatically into 2 windows <= 30d
    const incSales = await service.ingestDocumentsIncremental('documents_sales', {
      endTime: new Date('2027-01-22T00:00:00.000Z'),
      windowDays: 30,
      maxWindowsPerRun: 5,
    });
    assert.equal(incSales.status, 'completed');
    assert.equal(incSales.windowsCompleted, 2);
    assert.equal(incSales.cursorLastSyncedAt, '2027-01-22T00:00:00.000Z');
  });

  test('5. Parallel runs of the same stream are serialized via single-connection advisory lock and lock is reliably released', async () => {
    let releaseFirstCall!: () => void;
    const firstCallEntered = new Promise<void>((resolve) => {
      releaseFirstCall = resolve;
    });
    let allowFirstToFinish!: () => void;
    const firstCanFinish = new Promise<void>((resolve) => {
      allowFirstToFinish = resolve;
    });

    let storesFetchCount = 0;
    const transport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({ id: 'comp1', timezone: 14400 });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ stores: 1 });
      }
      if (req.url.pathname === '/api/v4/stores') {
        storesFetchCount += 1;
        if (storesFetchCount === 1) {
          releaseFirstCall();
          await firstCanFinish;
        }
        return jsonResponse({ status: true, shops: [{ id: 'wh_1', name: 'Main' }] });
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const service = new CloudShopRawIngestionService({
      client: makeClient(transport),
      repository: requireRepo(),
    });

    // Seed company_meta first so both concurrent calls hit 'stores' lock simultaneously
    await service.ingestCompanyMetadata();

    const firstRunPromise = service.ingestStores();
    await firstCallEntered;

    // Second concurrent call on the exact same stream must skip cleanly because lock is held
    const secondRun = await service.ingestStores();
    assert.equal(secondRun.skippedLocked, true);

    // Let first call finish -> lock must be released on the exact same connection
    allowFirstToFinish();
    const firstRun = await firstRunPromise;
    assert.equal(firstRun.skippedLocked, undefined);
    assert.equal(firstRun.recordsInserted, 1);

    // Immediate subsequent call must acquire the lock cleanly (proving no leaked advisory lock!)
    const thirdRun = await service.ingestStores();
    assert.equal(thirdRun.skippedLocked, undefined);
    assert.equal(thirdRun.recordsUnchanged, 1);
    assert.equal(storesFetchCount, 2);
  });

  test('6. Malformed raw item without external_id is isolated (partial_error) without failing valid records', async () => {
    const transport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({ id: 'comp1', timezone: 14400 });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ catalog: 2 });
      }
      if (req.url.pathname === '/api/v4/product/ext-categories') {
        return jsonResponse([
          { id: 'cat_valid', name: 'Valid Category' },
          { name: 'Broken Category Without ID' },
        ]);
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const service = new CloudShopRawIngestionService({
      client: makeClient(transport),
      repository: requireRepo(),
    });

    const res = await service.ingestCategories();
    assert.equal(res.status, 'partial_error');
    assert.equal(res.recordsFetched, 2);
    assert.equal(res.recordsInserted, 1);
    assert.equal(res.recordsFailed, 1);
    assert.equal(await requireRepo().countRawRecordsByEntityType('category'), 1);
  });

  test('7. Worker handlers: cloudshop_sync_enabled=false skips safely; 401/403/429/timeout error classification & failJob; backfill continuation chaining', async () => {
    const db = requireDb();

    // 7A. cloudshop_sync_enabled = false -> zero API calls
    await db
      .update(schema.systemSettings)
      .set({ value: false })
      .where(eq(schema.systemSettings.key, 'cloudshop_sync_enabled'));

    let transportCalled = 0;
    const disabledHandlers = createCloudShopIngestionJobHandlers({
      repository: requireRepo(),
      createClient: () =>
        makeClient(async () => {
          transportCalled += 1;
          return jsonResponse({});
        }),
    });

    const skippedRes = await disabledHandlers[CLOUDSHOP_INGEST_JOB_TYPES.CUSTOMERS]!(
      {
        id: '00000000-0000-0000-0000-000000000001',
        jobType: CLOUDSHOP_INGEST_JOB_TYPES.CUSTOMERS,
        payload: {},
        attempts: 1,
        maxAttempts: 5,
      },
      'test-worker',
    );
    assert.equal(skippedRes['skipped'], true);
    assert.equal(skippedRes['reason'], 'cloudshop_sync_disabled');
    assert.equal(transportCalled, 0);

    // Even payload.force=true must NOT bypass cloudshop_sync_enabled=false
    const skippedForceRes = await disabledHandlers[CLOUDSHOP_INGEST_JOB_TYPES.CUSTOMERS]!(
      {
        id: '00000000-0000-0000-0000-000000000002',
        jobType: CLOUDSHOP_INGEST_JOB_TYPES.CUSTOMERS,
        payload: { force: true },
        attempts: 1,
        maxAttempts: 5,
      },
      'test-worker',
    );
    assert.equal(skippedForceRes['skipped'], true);
    assert.equal(skippedForceRes['reason'], 'cloudshop_sync_disabled');
    assert.equal(transportCalled, 0);

    // Enable sync for subsequent worker checks
    await db
      .update(schema.systemSettings)
      .set({ value: true })
      .where(eq(schema.systemSettings.key, 'cloudshop_sync_enabled'));

    // 7B. 401 & 403 -> audit_logs entry without token, classified non-retryable -> dead_letter on attempt 1
    for (const authStatus of [401, 403] as const) {
      const authHandlers = createCloudShopIngestionJobHandlers({
        repository: requireRepo(),
        enqueueJob: (input) => enqueueJob(input, db),
        writeAuditLog: (input) => writeAuditLog(input, db),
        createClient: () =>
          makeClient(async () =>
            jsonResponse(
              { message: `Invalid token ${TEST_SECRET_TOKEN} for ${TEST_PII_EMAIL}` },
              authStatus,
            ),
          ),
      });

      const enqueued = await enqueueJob(
        {
          jobType: CLOUDSHOP_INGEST_JOB_TYPES.PRODUCTS_FULL,
          dedupKey: `test:auth:${authStatus}`,
          payload: {},
        },
        db,
      );
      const claimed = await claimNextJob('test-worker-auth', db);
      assert.ok(claimed && claimed.id === enqueued.id);

      let caught: unknown;
      try {
        await authHandlers[claimed.jobType]!(claimed, 'test-worker-auth');
      } catch (e) {
        caught = e;
      }
      assert.ok(caught instanceof CloudShopAuthError);

      const classified = classifyWorkerJobError(caught);
      assert.equal(classified.failOptions?.retryable, false);
      assert.equal(classified.safeMessage.includes(TEST_SECRET_TOKEN), false);
      assert.equal(classified.safeMessage.includes(TEST_PII_EMAIL), false);

      const nextStatus = await failJob(
        claimed.id,
        claimed.attempts,
        claimed.maxAttempts,
        classified.safeMessage,
        classified.failOptions,
        db,
      );
      assert.equal(nextStatus, 'dead_letter');
    }

    // Verify audit_logs recorded auth failure without leaking token
    const auditRows = await requirePool().query<{ new_values: Record<string, unknown> }>(
      `SELECT new_values FROM audit_logs WHERE action = 'cloudshop.auth_failed'`,
    );
    assert.equal(auditRows.rows.length, 2);
    assert.equal(JSON.stringify(auditRows.rows).includes(TEST_SECRET_TOKEN), false);

    // 7C. 429 Retry-After -> stays pending and schedules run_after according to Retry-After
    const rlJob = await enqueueJob(
      {
        jobType: CLOUDSHOP_INGEST_JOB_TYPES.CUSTOMERS,
        dedupKey: 'test:429',
        payload: {},
      },
      db,
    );
    const rlClaimed = await claimNextJob('test-worker-429', db);
    assert.ok(rlClaimed && rlClaimed.id === rlJob.id);

    const rlClassified = classifyWorkerJobError(new CloudShopRateLimitError('/customers', 42_000));
    assert.equal(rlClassified.failOptions?.retryable, true);
    assert.equal(rlClassified.failOptions?.retryAfterMs, 42_000);

    const beforeFailMs = Date.now();
    const rlStatus = await failJob(
      rlClaimed.id,
      rlClaimed.attempts,
      rlClaimed.maxAttempts,
      rlClassified.safeMessage,
      rlClassified.failOptions,
      db,
    );
    assert.equal(rlStatus, 'pending');

    const rlRow = await requirePool().query<{ run_after: Date }>(
      `SELECT run_after FROM background_jobs WHERE id = $1`,
      [rlClaimed.id],
    );
    const scheduledDeltaMs = rlRow.rows[0]!.run_after.getTime() - beforeFailMs;
    assert.ok(scheduledDeltaMs >= 40_000 && scheduledDeltaMs <= 45_000);

    // 7D. Timeout -> retryable pending; non-CloudShop error -> backward-compatible default behavior
    const timeoutClassified = classifyWorkerJobError(new CloudShopTimeoutError('/company', 5000));
    assert.equal(timeoutClassified.failOptions?.retryable, true);

    const genericClassified = classifyWorkerJobError(new Error('Some generic DB hiccup'));
    assert.equal(genericClassified.failOptions, undefined);

    // 7E. Backfill worker handler enqueues continuation job with boundary-scoped dedupKey (no collision with running parent)
    const backfillTransport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({ id: 'comp1', timezone: 14400 });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ catalog: 1 });
      }
      if (req.url.pathname === '/api/v4/documents/purchases') {
        return jsonResponse([{ id: `pur_${req.url.searchParams.get('time_start')}` }]);
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const parentJob = await enqueueJob(
      {
        jobType: CLOUDSHOP_INGEST_JOB_TYPES.DOCUMENTS_BACKFILL_STEP,
        dedupKey: 'cloudshop:ingest:backfill:documents_purchases:initial',
        payload: {
          streamName: 'documents_purchases',
          targetStart: '2026-10-01T00:00:00.000Z',
          windowDays: 30,
          maxWindowsPerRun: 1,
        },
      },
      db,
    );
    const claimedParent = await claimNextJob('test-worker-backfill', db);
    assert.ok(claimedParent && claimedParent.id === parentJob.id);

    const backfillHandlers = createCloudShopIngestionJobHandlers({
      repository: requireRepo(),
      enqueueJob: (input) => enqueueJob(input, db),
      writeAuditLog: (input) => writeAuditLog(input, db),
      createClient: () => makeClient(backfillTransport),
      now: () => new Date('2026-12-13T00:00:00.000Z'),
    });

    const stepRes = await backfillHandlers[claimedParent.jobType]!(
      claimedParent,
      'test-worker-backfill',
    );
    assert.equal(stepRes['hasMoreBackfill'], true);
    assert.equal(typeof stepRes['continuationJobId'], 'string');
    assert.notEqual(stepRes['continuationJobId'], claimedParent.id);
  });

  test('8. Regression: GET /company parses nested settings.company.*, supports root fallback, strips PII, and rejects missing/invalid timezone without invented defaults', async () => {
    const fixedNow = new Date('2026-12-17T12:00:00.000Z');

    // 8A. Real CloudShop nested settings.company.* response
    const nestedTransport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({
          id: '5d29ab500bd70c0fae06f8ea',
          plan: 'base',
          email: TEST_OWNER_EMAIL,
          contacts: {
            name: 'Owner Contact',
            phone: TEST_OWNER_PHONE,
            email: TEST_OWNER_EMAIL,
          },
          settings: {
            company: {
              name: 'Gunslinger Test Club',
              email: TEST_OWNER_EMAIL,
              phones: [TEST_OWNER_PHONE],
              country: 'country_RU',
              currency_iso: 'RUB',
              currency: 'руб.',
              timezone: 14400,
              daily_email_report: true,
              ecom_invite_accepted: null,
            },
          },
          currentUser: {
            id: 'owner_1',
            type: 'owner',
            name: 'Owner Private',
            email: TEST_OWNER_EMAIL,
            phone: TEST_OWNER_PHONE,
          },
        });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ catalog: 4068, stores: 1, clients: 824, ecommerce: false });
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const nestedService = new CloudShopRawIngestionService({
      client: makeClient(nestedTransport),
      repository: requireRepo(),
      now: () => fixedNow,
    });
    const nestedRes = await nestedService.ingestCompanyMetadata();
    assert.equal(nestedRes.company.companyId, '5d29ab500bd70c0fae06f8ea');
    assert.equal(nestedRes.company.name, 'Gunslinger Test Club');
    assert.equal(nestedRes.company.plan, 'base');
    assert.equal(nestedRes.company.country, 'country_RU');
    assert.equal(nestedRes.company.currencyCode, 'RUB');
    assert.equal(nestedRes.company.currencySymbol, 'руб.');
    assert.equal(nestedRes.company.timezoneOffsetSeconds, 14400);

    // Verify PII stripped from persisted cursor_meta
    const persistedCursor = await requireRepo().getSyncCursor('company_meta');
    const serializedMeta = JSON.stringify(persistedCursor?.cursorMeta ?? {});
    assert.equal(serializedMeta.includes(TEST_OWNER_EMAIL), false);
    assert.equal(serializedMeta.includes(TEST_OWNER_PHONE), false);
    assert.equal(serializedMeta.includes('currentUser'), false);
    assert.equal(serializedMeta.includes('contacts'), false);

    // 8B. Backward-compatible root fallback when settings.company is absent
    const rootFallbackTransport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({
          id: 'comp_legacy',
          name: 'Legacy Root Company',
          plan: 'pro',
          country: 'RU',
          currency: { code: 'RUB', symbol: '₽' },
          timezone: 10800,
        });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({ catalog: 10 });
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const rootService = new CloudShopRawIngestionService({
      client: makeClient(rootFallbackTransport),
      repository: requireRepo(),
      now: () => fixedNow,
    });
    const rootRes = await rootService.ingestCompanyMetadata();
    assert.equal(rootRes.company.companyId, 'comp_legacy');
    assert.equal(rootRes.company.name, 'Legacy Root Company');
    assert.equal(rootRes.company.country, 'RU');
    assert.equal(rootRes.company.currencyCode, 'RUB');
    assert.equal(rootRes.company.currencySymbol, '₽');
    assert.equal(rootRes.company.timezoneOffsetSeconds, 10800);

    // 8C. Missing optional fields stay null (no invented defaults)
    const minimalTransport: CloudShopHttpTransport = async (req) => {
      if (req.url.pathname === '/api/v4/company') {
        return jsonResponse({
          id: 'comp_minimal',
          settings: {
            company: {
              timezone: 0,
              name: '   ',
              country: null,
              currency_iso: '',
              currency: 123,
            },
          },
        });
      }
      if (req.url.pathname === '/api/v4/company/statistic') {
        return jsonResponse({});
      }
      throw new Error(`Unexpected path: ${req.url.pathname}`);
    };

    const minimalService = new CloudShopRawIngestionService({
      client: makeClient(minimalTransport),
      repository: requireRepo(),
      now: () => fixedNow,
    });
    const minimalRes = await minimalService.ingestCompanyMetadata();
    assert.equal(minimalRes.company.timezoneOffsetSeconds, 0);
    assert.equal(minimalRes.company.name, null);
    assert.equal(minimalRes.company.country, null);
    assert.equal(minimalRes.company.currencyCode, null);
    assert.equal(minimalRes.company.currencySymbol, null);
    assert.equal(minimalRes.company.plan, null);

    // 8D. Missing or invalid timezone rejects with CloudShopInvalidResponseError (never invents default)
    const invalidCompanyPayloads: Record<string, unknown>[] = [
      { id: 'comp_no_tz', settings: { company: { currency_iso: 'RUB' } } },
      { id: 'comp_str_tz', settings: { company: { timezone: '14400' } } },
      { id: 'comp_float_tz', settings: { company: { timezone: 14400.5 } } },
      { id: 'comp_oob_tz', settings: { company: { timezone: 999999 } } },
    ];

    for (const badPayload of invalidCompanyPayloads) {
      const badTransport: CloudShopHttpTransport = async (req) => {
        if (req.url.pathname === '/api/v4/company') return jsonResponse(badPayload);
        if (req.url.pathname === '/api/v4/company/statistic') return jsonResponse({});
        throw new Error(`Unexpected path: ${req.url.pathname}`);
      };
      const badService = new CloudShopRawIngestionService({
        client: makeClient(badTransport),
        repository: requireRepo(),
        now: () => fixedNow,
      });
      await assert.rejects(
        () => badService.ingestCompanyMetadata(),
        (err: unknown) => err instanceof CloudShopInvalidResponseError,
      );
    }
  });
});
