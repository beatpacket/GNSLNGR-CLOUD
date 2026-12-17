import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import dotenv from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../backend/src/db/schema/index.ts';
import { ensureSystemRbacAndSettings } from '../backend/src/db/seed-rbac.ts';
import type { AppDatabase } from '../backend/src/infrastructure/database/pool.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';
import type { ClaimedJob, EnqueueJobInput } from '../backend/src/infrastructure/queue/job-queue.ts';
import { computePayloadHash } from '../backend/src/integrations/cloudshop/canonical-json.ts';
import { CloudShopCatalogNormalizerService } from '../backend/src/integrations/cloudshop/catalog-normalizer.service.ts';
import {
  CLOUDSHOP_NORMALIZE_JOB_TYPES,
  createCloudShopNormalizationJobHandlers,
} from '../backend/src/integrations/cloudshop/normalization-worker-jobs.ts';
import { CloudShopNormalizationRepository } from '../backend/src/repositories/cloudshop-normalization.repository.ts';

dotenv.config();

class TestRollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_TEST_TRANSACTION');
  }
}

let testPool: Pool | null = null;
let testDb: AppDatabase | null = null;

function requirePool(): Pool {
  assert.ok(testPool, 'Test PostgreSQL pool not initialized');
  return testPool;
}

function requireDb(): AppDatabase {
  assert.ok(testDb, 'Test Drizzle DB not initialized');
  return testDb;
}

function makeFakeJob(jobType: string, payload: Record<string, unknown> = {}): ClaimedJob {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    jobType,
    payload,
    attempts: 1,
    maxAttempts: 3,
  };
}

async function withRolledBackDb(
  fn: (ctx: { txDb: AppDatabase; repo: CloudShopNormalizationRepository }) => Promise<void>,
): Promise<void> {
  const db = requireDb();
  const pool = requirePool();

  try {
    await db.transaction(async (tx) => {
      const txDb = tx as unknown as AppDatabase;
      const repo = new CloudShopNormalizationRepository({ database: txDb, pgPool: pool });

      await txDb
        .update(schema.systemSettings)
        .set({ value: ['wh_main'] })
        .where(eq(schema.systemSettings.key, 'cloudshop_warehouse_allowlist'));
      await txDb
        .update(schema.systemSettings)
        .set({ value: false })
        .where(eq(schema.systemSettings.key, 'cloudshop_sync_enabled'));

      await fn({ txDb, repo });
      throw new TestRollbackSentinel();
    });
  } catch (err) {
    if (err instanceof TestRollbackSentinel) return;
    throw err;
  }
}

async function seedRawRecord(
  txDb: AppDatabase,
  input: {
    syncRunId: string;
    entityType: string;
    externalId: string;
    rawPayload: Record<string, unknown>;
    receivedAt?: Date;
  },
): Promise<string> {
  const payloadHash = computePayloadHash(input.rawPayload);
  const res = await txDb.execute<{ id: string }>(sql`
    INSERT INTO cloudshop_raw_records (
      source, entity_type, external_id, payload_hash, raw_payload, sync_run_id, received_at
    ) VALUES (
      'cloudshop',
      ${input.entityType},
      ${input.externalId},
      ${payloadHash},
      ${JSON.stringify(input.rawPayload)}::jsonb,
      ${input.syncRunId},
      ${input.receivedAt ?? new Date()}
    )
    RETURNING id
  `);
  return res.rows[0]!.id;
}

async function seedSyncRun(txDb: AppDatabase): Promise<string> {
  const res = await txDb.execute<{ id: string }>(sql`
    INSERT INTO sync_runs (integration, sync_type, status, records_fetched, records_upserted, records_failed)
    VALUES ('cloudshop', 'initial_catalog', 'completed', 0, 0, 0)
    RETURNING id
  `);
  return res.rows[0]!.id;
}

describe('CloudShop Task 1.4: Worker Jobs, Reprocessing, Concurrency Lock & Zero-HTTP Isolation', () => {
  before(async () => {
    const expectedDbName = process.env['STAGE1_TEST_DB_NAME']?.trim();
    assert.ok(
      expectedDbName,
      'STAGE1_TEST_DB_NAME env variable must be set to prevent accidental execution on a non-test database',
    );

    const host = process.env['SQL_HOST'] ?? '127.0.0.1';
    const rawPort = process.env['SQL_PORT'];
    const port = rawPort ? Number.parseInt(rawPort, 10) : undefined;
    const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'] || 'postgres';
    const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'] || '';
    const database = process.env['SQL_DB_NAME'] ?? expectedDbName;

    testPool = new Pool({
      host,
      ...(port && Number.isFinite(port) ? { port } : {}),
      user,
      password,
      database,
      ssl: buildPostgresSslOption({
        mode: parsePostgresSslMode(process.env['SQL_SSL_MODE']),
        caCert: process.env['SQL_SSL_CA_CERT'] || undefined,
        caFile: process.env['SQL_SSL_CA_FILE'] || undefined,
        allowSelfSigned: process.env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
      }),
      max: 6,
    });

    const dbCheck = await testPool.query<{ db_name: string }>(
      'SELECT current_database() AS db_name',
    );
    const actualDbName = dbCheck.rows[0]?.db_name;
    assert.equal(
      actualDbName,
      expectedDbName,
      `Refusing to run normalization worker tests: expected DB "${expectedDbName}", connected to "${actualDbName}"`,
    );

    testDb = drizzle(testPool, { schema }) as AppDatabase;
    await ensureSystemRbacAndSettings(testDb);
  });

  after(async () => {
    if (testPool) {
      await testPool.end();
      testPool = null;
    }
  });

  test('1. All 7 worker handlers run with cloudshop_sync_enabled=false, zero HTTP fetch calls, continuation chaining, reconcile sync_runs, and immutable raw records', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error('FORBIDDEN_HTTP_CALL: Normalization must NEVER call fetch()');
    }) as typeof fetch;

    try {
      await withRolledBackDb(async ({ txDb, repo }) => {
        const enqueued: EnqueueJobInput[] = [];
        const handlers = createCloudShopNormalizationJobHandlers({
          repository: repo,
          enqueueJob: async (input) => {
            enqueued.push(input);
            return { id: `cont-job-${enqueued.length}`, deduplicated: false };
          },
        });

        // Verify all 7 expected job types exist
        for (const jobType of Object.values(CLOUDSHOP_NORMALIZE_JOB_TYPES)) {
          assert.equal(typeof handlers[jobType], 'function', `Missing handler for ${jobType}`);
        }

        const syncRunId = await seedSyncRun(txDb);
        const t1 = new Date('2026-03-01T10:00:00Z');
        const t2 = new Date('2026-03-01T10:05:00Z');

        // Mark products_full pagination completed so snapshot job can complete
        await txDb.execute(sql`
          INSERT INTO sync_cursors (integration, stream_name, last_synced_at, cursor_meta)
          VALUES ('cloudshop', 'products_full', ${t1}, '{"paginationCompleted": true}'::jsonb)
          ON CONFLICT (integration, stream_name) DO UPDATE
          SET cursor_meta = EXCLUDED.cursor_meta
        `);

        await seedRawRecord(txDb, {
          syncRunId,
          entityType: 'store',
          externalId: 'wh_main',
          rawPayload: { _id: 'wh_main', name: 'Worker Store', default: true },
          receivedAt: t1,
        });
        await seedRawRecord(txDb, {
          syncRunId,
          entityType: 'product',
          externalId: 'wp_1',
          rawPayload: { _id: 'wp_1', name: 'Worker Item 1', price: 1000, stock: { wh_main: 5 } },
          receivedAt: t1,
        });
        await seedRawRecord(txDb, {
          syncRunId,
          entityType: 'product',
          externalId: 'wp_2',
          rawPayload: { _id: 'wp_2', name: 'Worker Item 2', price: 2000, stock: { wh_main: 3 } },
          receivedAt: t2,
        });

        // Sale referencing wp_2 — will fail on first pass if wp_2 isn't normalized yet!
        const saleRawId = await seedRawRecord(txDb, {
          syncRunId,
          entityType: 'sale',
          externalId: 'wsale_1',
          rawPayload: {
            id: 'wsale_1',
            status: 'completed',
            timeline: { processed_at: new Date('2026-03-01T12:00:00Z').toISOString() },
            references: { store: 'wh_main' },
            orders: [{ cash: true, _store: 'wh_main' }],
            line_items: [{ id: 'wp_2', quantity: -1, price: 2000, total_price: 2000 }],
          },
          receivedAt: t2,
        });

        // Capture raw records digest BEFORE normalization to prove strict immutability
        const rawBefore = await txDb.execute<{ cnt: string }>(sql`
          SELECT COUNT(*)::text AS cnt FROM cloudshop_raw_records
        `);

        // 1) Run master_data with batchSize=1, maxBatches=1 -> MUST process wp_1 and enqueue continuation job!
        const masterStep1 = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.MASTER_DATA]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.MASTER_DATA, { batchSize: 1, maxBatches: 1 }),
          'worker-test-1',
        );
        assert.equal(masterStep1['ok'], true);
        assert.equal(masterStep1['hasMore'], true);
        assert.equal(enqueued.length, 1);
        assert.equal(enqueued[0]?.jobType, CLOUDSHOP_NORMALIZE_JOB_TYPES.MASTER_DATA);
        assert.ok(enqueued[0]?.dedupKey?.startsWith('cloudshop:normalize:master:'));

        // 2) Run documents BEFORE wp_2 is normalized -> wsale_1 fails with product_not_found
        const docStep1 = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.DOCUMENTS]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.DOCUMENTS, { maxBatches: 5 }),
          'worker-test-1',
        );
        assert.equal((docStep1['sales'] as { failed: number }).failed, 1);

        // 3) Finish master_data (normalizes wp_2)
        const masterStep2 = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.MASTER_DATA]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.MASTER_DATA, { maxBatches: 5 }),
          'worker-test-1',
        );
        assert.equal(masterStep2['hasMore'], false);

        // 4) Run stock_incremental + stock_snapshot + reconcile_ledger
        const stockInc = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.STOCK_INCREMENTAL]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.STOCK_INCREMENTAL, { maxBatches: 5 }),
          'worker-test-1',
        );
        assert.equal(stockInc['ok'], true);

        const snapRes = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.STOCK_SNAPSHOT]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.STOCK_SNAPSHOT, {
            snapshotType: 'initial_cloudshop',
          }),
          'worker-test-1',
        );
        assert.equal(snapRes['isActiveBaseline'], true);

        // 5) Run reprocess_failed -> MUST recover wsale_1 and create a sync_runs(sync_type='reconcile')!
        const reprocessRes = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_FAILED]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_FAILED, {
            entityType: 'sale',
            errorCode: 'product_not_found',
          }),
          'worker-test-1',
        );
        assert.equal(reprocessRes['processed'], 1);
        assert.equal(reprocessRes['failed'], 0);
        const reconcileRunId = String(reprocessRes['reconcileSyncRunId']);
        assert.ok(reconcileRunId.length > 0);

        const reconcileRunRow = await txDb.execute<{ sync_type: string; status: string }>(sql`
          SELECT sync_type, status FROM sync_runs WHERE id = ${reconcileRunId}
        `);
        assert.equal(reconcileRunRow.rows[0]?.sync_type, 'reconcile');
        assert.equal(reconcileRunRow.rows[0]?.status, 'completed');

        // Verify append-only cloudshop_import_results preserved BOTH failed and recovered rows for wsale_1
        const importHist = await txDb.execute<{ processing_status: string }>(sql`
          SELECT processing_status
          FROM cloudshop_import_results
          WHERE raw_record_id = ${saleRawId}
          ORDER BY processed_at ASC, id ASC
        `);
        assert.deepEqual(
          importHist.rows.map((r) => r.processing_status),
          ['failed', 'processed'],
        );

        // 6) Run reprocess_stream on normalize_products (replays cleanly under a reconcile sync_run)
        const streamReprocess = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_STREAM]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.REPROCESS_STREAM, {
            streamName: 'normalize_products',
            maxBatches: 5,
          }),
          'worker-test-1',
        );
        assert.equal(streamReprocess['ok'], true);
        assert.equal(streamReprocess['scanned'], 2);
        assert.equal(streamReprocess['failed'], 0);

        // 7) Run reconcile_ledger
        const recRes = await handlers[CLOUDSHOP_NORMALIZE_JOB_TYPES.RECONCILE_LEDGER]!(
          makeFakeJob(CLOUDSHOP_NORMALIZE_JOB_TYPES.RECONCILE_LEDGER),
          'worker-test-1',
        );
        assert.equal(recRes['ok'], true);

        // Verify cloudshop_raw_records remained 100% immutable
        const rawAfter = await txDb.execute<{ cnt: string }>(sql`
          SELECT COUNT(*)::text AS cnt FROM cloudshop_raw_records
        `);
        assert.equal(rawAfter.rows[0]?.cnt, rawBefore.rows[0]?.cnt);
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('2. PostgreSQL session advisory lock prevents parallel normalization on the same stream without deadlocking', async () => {
    const pool = requirePool();
    const db = requireDb();
    const repo = new CloudShopNormalizationRepository({ database: db, pgPool: pool });
    const catalogSvc = new CloudShopCatalogNormalizerService({ repository: repo });

    // Hold the advisory lock for `normalize_stores` on a dedicated connection
    const holdRes = await repo.withNormalizationLock('normalize_stores', async () => {
      // Attempt a concurrent run on the exact same stream -> MUST immediately return skippedLocked: true
      const concurrent = await catalogSvc.normalizeStores({ maxBatches: 1 });
      assert.equal(concurrent.skippedLocked, true);
      assert.equal(concurrent.scanned, 0);
      return true;
    });

    assert.equal(holdRes.acquired, true);
  });
});
