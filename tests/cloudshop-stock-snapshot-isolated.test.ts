import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import dotenv from 'dotenv';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../backend/src/db/schema/index.ts';
import type { AppDatabase } from '../backend/src/infrastructure/database/pool.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';
import { computePayloadHash } from '../backend/src/integrations/cloudshop/canonical-json.ts';
import { CloudShopCatalogNormalizerService } from '../backend/src/integrations/cloudshop/catalog-normalizer.service.ts';
import {
  CloudShopStockNormalizerService,
  evaluateProductStockForWarehouses,
} from '../backend/src/integrations/cloudshop/stock-normalizer.service.ts';
import { CloudShopNormalizationRepository } from '../backend/src/repositories/cloudshop-normalization.repository.ts';

dotenv.config();

class TestRollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_TEST_TRANSACTION');
  }
}

let testPool: Pool | null = null;
let testDb: AppDatabase | null = null;

const TEST_EPOCH_CURSOR = '2098-12-31T00:00:00.000000Z';
const TEST_BASE_TS_MS = Date.parse('2099-02-01T00:00:00.000Z');
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

async function withIsolatedRolledBackDb(
  fn: (ctx: {
    txDb: AppDatabase;
    repo: CloudShopNormalizationRepository;
    syncRunId: string;
    prefix: string;
    whExtId: string;
  }) => Promise<void>,
): Promise<void> {
  assert.ok(testDb && testPool, 'Test DB not initialized');
  const prefix = `stk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const whExtId = `${prefix}_wh_main`;

  try {
    await testDb.transaction(async (tx) => {
      const txDb = tx as unknown as AppDatabase;
      const repo = new CloudShopNormalizationRepository({ database: txDb, pgPool: testPool! });

      for (const streamName of [
        'normalize_stores',
        'normalize_products',
        'normalize_stocks',
      ] as const) {
        await repo.saveNormalizationCursor(streamName, {
          normalizerVersion: '1.4.0',
          lastProcessedReceivedAtIso: TEST_EPOCH_CURSOR,
          lastProcessedRawId: ZERO_UUID,
          lastRunAtIso: TEST_EPOCH_CURSOR,
          totalProcessed: 0,
          totalSkipped: 0,
          totalWarnings: 0,
          totalFailed: 0,
        });
      }

      await txDb
        .update(schema.systemSettings)
        .set({ value: [whExtId] })
        .where(eq(schema.systemSettings.key, 'cloudshop_warehouse_allowlist'));
      await txDb
        .update(schema.systemSettings)
        .set({ value: false })
        .where(eq(schema.systemSettings.key, 'cloudshop_sync_enabled'));

      const runRes = await txDb.execute<{ id: string }>(sql`
        INSERT INTO sync_runs (integration, sync_type, status, records_fetched, records_upserted, records_failed)
        VALUES ('cloudshop', 'initial_catalog', 'completed', 0, 0, 0)
        RETURNING id
      `);
      const syncRunId = runRes.rows[0]!.id;

      await fn({ txDb, repo, syncRunId, prefix, whExtId });
      throw new TestRollbackSentinel();
    });
  } catch (err) {
    if (err instanceof TestRollbackSentinel) return;
    throw err;
  }
}

async function seedRaw(
  txDb: AppDatabase,
  input: {
    syncRunId: string;
    entityType: string;
    externalId: string;
    rawPayload: Record<string, unknown>;
    offsetMs: number;
    externalUpdatedAt?: Date | null;
  },
): Promise<string> {
  const payloadHash = computePayloadHash(input.rawPayload);
  const receivedAt = new Date(TEST_BASE_TS_MS + input.offsetMs);
  const res = await txDb.execute<{ id: string }>(sql`
    INSERT INTO cloudshop_raw_records (
      source, entity_type, external_id, payload_hash, raw_payload, external_updated_at, sync_run_id, received_at
    ) VALUES (
      'cloudshop',
      ${input.entityType},
      ${input.externalId},
      ${payloadHash},
      ${JSON.stringify(input.rawPayload)}::jsonb,
      ${input.externalUpdatedAt ?? null},
      ${input.syncRunId},
      ${receivedAt}
    )
    RETURNING id
  `);
  return res.rows[0]!.id;
}

describe('CloudShop Stage 1.7: Stock Normalization & Snapshot Rules (Isolated Rolled-Back)', () => {
  before(async () => {
    const expectedDbName = process.env['STAGE1_TEST_DB_NAME']?.trim();
    assert.ok(expectedDbName, 'STAGE1_TEST_DB_NAME must be set');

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
    assert.equal(dbCheck.rows[0]?.db_name, expectedDbName);
    testDb = drizzle(testPool, { schema }) as AppDatabase;
  });

  after(async () => {
    if (testPool) {
      await testPool.end();
      testPool = null;
      testDb = null;
    }
  });

  test('1. Pure stock parser enforces BR-087 & Decision Б-1 rules', () => {
    const target = [{ id: 'w1', externalId: 'wh_main', name: 'Main' }];

    const emptyArr = evaluateProductStockForWarehouses({ stock: [] }, target);
    assert.equal(emptyArr[0]!.captureStatus, 'stock_unknown');
    assert.equal(emptyArr[0]!.qty, null);
    assert.equal(emptyArr[0]!.externalSyncStatus, 'unknown');

    const neg = evaluateProductStockForWarehouses(
      { stock: { wh_main: -3, cash_register: 9999, acquiring_account: 5000 } },
      target,
    );
    assert.equal(neg[0]!.captureStatus, 'ok');
    assert.equal(neg[0]!.qty, '-3.000');
    assert.equal(neg[0]!.warnings[0]?.code, 'negative_stock');

    const zero = evaluateProductStockForWarehouses({ stock: { wh_main: 0 } }, target);
    assert.equal(zero[0]!.captureStatus, 'ok');
    assert.equal(zero[0]!.qty, '0.000');
    assert.equal(zero[0]!.warnings.length, 0);

    const missing = evaluateProductStockForWarehouses({ stock: { cash_only: 15 } }, target);
    assert.equal(missing[0]!.captureStatus, 'missing_warehouse_in_payload');
    assert.equal(missing[0]!.qty, null);

    const invalid = evaluateProductStockForWarehouses({ stock: { wh_main: 'abc' } }, target);
    assert.equal(invalid[0]!.captureStatus, 'invalid_payload');
    assert.equal(invalid[0]!.qty, null);
  });

  test('2. Incremental stock batch normalization: resolves stock:[] via detailed version, preserves negative stock, and enforces anti-zeroing', async () => {
    await withIsolatedRolledBackDb(async ({ txDb, repo, syncRunId, prefix, whExtId }) => {
      const catalogSvc = new CloudShopCatalogNormalizerService({ repository: repo });
      const stockSvc = new CloudShopStockNormalizerService({ repository: repo });
      const t1 = new Date('2026-03-01T10:00:00Z');
      const t2 = new Date('2026-03-01T12:00:00Z');

      await seedRaw(txDb, {
        syncRunId,
        entityType: 'store',
        externalId: whExtId,
        rawPayload: { _id: whExtId, name: 'Test Warehouse' },
        offsetMs: 10,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'store',
        externalId: `${prefix}_cash_register`,
        rawPayload: { _id: `${prefix}_cash_register`, name: 'Касса' },
        offsetMs: 20,
      });

      const pPos = `${prefix}_p_pos`;
      const pZero = `${prefix}_p_zero`;
      const pNeg = `${prefix}_p_neg`;
      const pUnk = `${prefix}_p_unk`;
      const pDet = `${prefix}_p_det`;

      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: pPos,
        rawPayload: {
          options: { name: 'Positive' },
          price: 100,
          stock: { [whExtId]: 12, [`${prefix}_cash_register`]: 999 },
        },
        externalUpdatedAt: t1,
        offsetMs: 100,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: pZero,
        rawPayload: { options: { name: 'Zero' }, price: 100, stock: { [whExtId]: 0 } },
        externalUpdatedAt: t1,
        offsetMs: 110,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: pNeg,
        rawPayload: { options: { name: 'Negative' }, price: 100, stock: { [whExtId]: -4 } },
        externalUpdatedAt: t1,
        offsetMs: 120,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: pUnk,
        rawPayload: { options: { name: 'Unknown' }, price: 100, stock: [] },
        externalUpdatedAt: t1,
        offsetMs: 130,
      });
      // stock: [] list payload followed by detailed object payload at SAME external_updated_at
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: pDet,
        rawPayload: { options: { name: 'Detailed' }, price: 100, stock: [] },
        externalUpdatedAt: t1,
        offsetMs: 140,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: pDet,
        rawPayload: { options: { name: 'Detailed' }, price: 100, stock: { [whExtId]: 9 } },
        externalUpdatedAt: t1,
        offsetMs: 150,
      });

      await catalogSvc.normalizeStores({ batchSize: 50, maxBatches: 1 });
      await catalogSvc.normalizeProducts({ batchSize: 50, maxBatches: 1 });

      const res1 = await stockSvc.normalizeStocksIncremental({ batchSize: 50, maxBatches: 1 });
      assert.equal(res1.scanned, 6);
      assert.equal(res1.failed, 0);

      const whRow = (
        await txDb
          .select({ id: schema.warehouses.id })
          .from(schema.warehouses)
          .where(eq(schema.warehouses.externalId, whExtId))
      )[0]!;

      const balances = await txDb
        .select({
          externalId: schema.productExternalLinks.externalId,
          physicalQty: schema.inventoryBalances.physicalQty,
          status: schema.inventoryBalances.externalSyncStatus,
          syncedAt: schema.inventoryBalances.externalSyncedAt,
        })
        .from(schema.inventoryBalances)
        .innerJoin(
          schema.productExternalLinks,
          eq(schema.productExternalLinks.productId, schema.inventoryBalances.productId),
        )
        .where(
          and(
            eq(schema.inventoryBalances.warehouseId, whRow.id),
            inArray(schema.productExternalLinks.externalId, [pPos, pZero, pNeg, pUnk, pDet]),
          ),
        );

      const byExt = new Map(balances.map((b) => [b.externalId, b]));
      assert.equal(byExt.get(pPos)?.physicalQty, '12.000');
      assert.equal(byExt.get(pPos)?.status, 'ok');
      assert.equal(byExt.get(pZero)?.physicalQty, '0.000');
      assert.equal(byExt.get(pZero)?.status, 'ok');
      assert.equal(byExt.get(pNeg)?.physicalQty, '-4.000');
      assert.equal(byExt.get(pNeg)?.status, 'ok');
      assert.equal(byExt.get(pUnk)?.status, 'unknown');
      assert.equal(byExt.get(pUnk)?.syncedAt, null);
      assert.equal(byExt.get(pDet)?.physicalQty, '9.000');
      assert.equal(byExt.get(pDet)?.status, 'ok');

      // Anti-zeroing check: newer raw payload with stock: [] MUST NOT zero out confirmed physical_qty = 12.000!
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: pPos,
        rawPayload: { options: { name: 'Positive' }, price: 100, stock: [] },
        externalUpdatedAt: t2,
        offsetMs: 200,
      });

      const res2 = await stockSvc.normalizeStocksIncremental({ batchSize: 50, maxBatches: 1 });
      assert.equal(res2.scanned, 1);
      assert.equal(res2.warnings, 1);

      const posAfter = (
        await txDb
          .select({
            physicalQty: schema.inventoryBalances.physicalQty,
            status: schema.inventoryBalances.externalSyncStatus,
            syncedAt: schema.inventoryBalances.externalSyncedAt,
          })
          .from(schema.inventoryBalances)
          .innerJoin(
            schema.productExternalLinks,
            eq(schema.productExternalLinks.productId, schema.inventoryBalances.productId),
          )
          .where(
            and(
              eq(schema.inventoryBalances.warehouseId, whRow.id),
              eq(schema.productExternalLinks.externalId, pPos),
            ),
          )
      )[0]!;

      assert.equal(posAfter.physicalQty, '12.000');
      assert.equal(posAfter.status, 'unknown');
      assert.ok(posAfter.syncedAt !== null);
    });
  });

  test('3. initial_cloudshop snapshot enforces completeness, allows unknown stock, prevents duplicate application (idempotency)', async () => {
    await withIsolatedRolledBackDb(async ({ txDb, repo }) => {
      const stockSvc = new CloudShopStockNormalizerService({ repository: repo });

      // Check whether a completed initial_cloudshop snapshot already exists in DB
      const existing = await txDb
        .select()
        .from(schema.stockSnapshots)
        .where(
          and(
            eq(schema.stockSnapshots.snapshotType, 'initial_cloudshop'),
            eq(schema.stockSnapshots.status, 'completed'),
            eq(schema.stockSnapshots.isComplete, true),
          ),
        )
        .limit(1);

      if (existing[0]) {
        // Live Stage 1.7 snapshot already committed -> verify strict idempotency guard!
        const replayed = await stockSvc.buildStockSnapshot({ snapshotType: 'initial_cloudshop' });
        assert.equal(replayed.snapshotId, existing[0].id);
        assert.equal(replayed.isComplete, true);
        assert.equal(replayed.isActiveBaseline, true);

        const countRes = await txDb.execute<{ cnt: number }>(sql`
          SELECT count(*)::int AS cnt FROM stock_snapshots WHERE snapshot_type = 'initial_cloudshop'
        `);
        assert.equal(countRes.rows[0]!.cnt, 1);
        return;
      }

      // Restore real allowlisted warehouse inside this rolled-back tx to dry-run snapshot rules cleanly
      await txDb
        .update(schema.systemSettings)
        .set({ value: ['5d29ab510bd70c0fae06f8eb'] })
        .where(eq(schema.systemSettings.key, 'cloudshop_warehouse_allowlist'));

      const snap1 = await stockSvc.buildStockSnapshot({
        snapshotType: 'initial_cloudshop',
        batchSize: 500,
      });

      assert.equal(snap1.status, 'completed');
      assert.equal(snap1.isComplete, true);
      assert.equal(snap1.isActiveBaseline, true);
      assert.equal(snap1.sourcePaginationCompleted, true);
      assert.equal(snap1.missingItemsCount, 0);
      assert.equal(snap1.errorItemsCount, 0);
      assert.equal(snap1.processedItemsCount, snap1.validItemsCount + snap1.unknownStockItemsCount);

      // Second invocation MUST be strictly idempotent and return the exact same snapshotId
      const snap2 = await stockSvc.buildStockSnapshot({
        snapshotType: 'initial_cloudshop',
        batchSize: 500,
      });
      assert.equal(snap2.snapshotId, snap1.snapshotId);
      assert.equal(snap2.isComplete, true);
      assert.equal(snap2.isActiveBaseline, true);

      // Zero stock_movements must be created by snapshot building
      const movRes = await txDb.execute<{ cnt: number }>(sql`
        SELECT count(*)::int AS cnt FROM stock_movements
      `);
      assert.equal(movRes.rows[0]!.cnt, 0);
    });
  });
});
