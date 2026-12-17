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

function requirePool(): Pool {
  assert.ok(testPool, 'Test PostgreSQL pool not initialized');
  return testPool;
}

function requireDb(): AppDatabase {
  assert.ok(testDb, 'Test Drizzle DB not initialized');
  return testDb;
}

/**
 * Runs an integration test inside a single PostgreSQL transaction (nested `.transaction()` calls
 * use SAVEPOINTs) and rolls everything back at the end — preserving immutable `stock_snapshots`
 * triggers cleanly without requiring TRUNCATE privileges.
 */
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
    if (err instanceof TestRollbackSentinel) {
      return;
    }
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
    externalUpdatedAt?: Date | null;
    receivedAt?: Date;
  },
): Promise<string> {
  const payloadHash = computePayloadHash(input.rawPayload);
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

describe('CloudShop Block 2: Inventory Balances & Immutable Stock Snapshots', () => {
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
      max: 5,
    });

    const dbCheck = await testPool.query<{ db_name: string }>(
      'SELECT current_database() AS db_name',
    );
    const actualDbName = dbCheck.rows[0]?.db_name;
    assert.equal(
      actualDbName,
      expectedDbName,
      `Refusing to run stock normalization tests: expected DB "${expectedDbName}", connected to "${actualDbName}"`,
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

  test('1. Pure parser: stock: [], negative stock, non-allowlisted keys, invalid_payload', () => {
    const targetWarehouses = [{ id: 'w1', externalId: 'wh_main', name: 'Main Store' }];

    // stock: [] -> stock_unknown (never 0)
    const emptyArr = evaluateProductStockForWarehouses({ stock: [] }, targetWarehouses);
    assert.equal(emptyArr[0]!.captureStatus, 'stock_unknown');
    assert.equal(emptyArr[0]!.qty, null);
    assert.equal(emptyArr[0]!.externalSyncStatus, 'unknown');

    // Negative stock + extra cash/acquiring keys ignored
    const negative = evaluateProductStockForWarehouses(
      { stock: { wh_main: -1, cash_register_1: 999, acquiring_sbp: 500 } },
      targetWarehouses,
    );
    assert.equal(negative[0]!.captureStatus, 'ok');
    assert.equal(negative[0]!.qty, '-1.000');
    assert.equal(negative[0]!.warnings[0]?.code, 'negative_stock');

    // Missing allowlisted warehouse in non-empty object -> missing_warehouse_in_payload
    const missingWh = evaluateProductStockForWarehouses(
      { stock: { other_wh: 10 } },
      targetWarehouses,
    );
    assert.equal(missingWh[0]!.captureStatus, 'missing_warehouse_in_payload');
    assert.equal(missingWh[0]!.qty, null);
    assert.equal(missingWh[0]!.externalSyncStatus, 'missing_in_payload');

    // Non-numeric value -> invalid_payload
    const invalid = evaluateProductStockForWarehouses(
      { stock: { wh_main: 'NaN_value' } },
      targetWarehouses,
    );
    assert.equal(invalid[0]!.captureStatus, 'invalid_payload');
    assert.equal(invalid[0]!.qty, null);
    assert.equal(invalid[0]!.externalSyncStatus, 'invalid_payload');
  });

  test('2. Incremental stock normalization: resolves stock: [] via detailed raw version, preserves negative stock, protects confirmed physical_qty from zeroing', async () => {
    await withRolledBackDb(async ({ txDb, repo }) => {
      const catalogSvc = new CloudShopCatalogNormalizerService({ repository: repo });
      const stockSvc = new CloudShopStockNormalizerService({ repository: repo });
      const syncRunId = await seedSyncRun(txDb);

      const t1 = new Date('2026-01-10T10:00:00Z');
      const t2 = new Date('2026-01-10T10:05:00Z');
      const t3 = new Date('2026-01-10T11:00:00Z');

      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'store',
        externalId: 'wh_main',
        rawPayload: { _id: 'wh_main', name: 'Gunslinger Main', default: true },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });

      // Product 1: list returned stock: [] at t1, then point GET /product/{id} returned object stock at SAME t1 (received slightly later)
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'prod_resolved',
        rawPayload: { _id: 'prod_resolved', name: 'Resolved Hoodie', price: 4500, stock: [] },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'prod_resolved',
        rawPayload: {
          _id: 'prod_resolved',
          name: 'Resolved Hoodie',
          price: 4500,
          stock: { wh_main: 7, cash_register_ignore: 120 },
        },
        externalUpdatedAt: t1,
        receivedAt: t2,
      });

      // Product 2: negative stock (-2)
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'prod_negative',
        rawPayload: {
          _id: 'prod_negative',
          name: 'Negative Cap',
          price: 1500,
          stock: { wh_main: -2 },
        },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });

      // Product 3: truly unknown stock (stock: [] only)
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'prod_unknown',
        rawPayload: { _id: 'prod_unknown', name: 'Unknown Tee', price: 2500, stock: [] },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });

      await catalogSvc.normalizeAllMasterData({ maxBatches: 10 });
      const stockRes = await stockSvc.normalizeStocksIncremental({ maxBatches: 10 });
      assert.equal(stockRes.failed, 0);
      assert.equal(stockRes.scanned, 4);

      const balRows = await txDb.execute<{
        external_id: string;
        physical_qty: string;
        external_sync_status: string;
        external_synced_at: Date | null;
      }>(sql`
        SELECT pel.external_id, ib.physical_qty::text, ib.external_sync_status, ib.external_synced_at
        FROM inventory_balances ib
        INNER JOIN product_external_links pel ON pel.product_id = ib.product_id
        ORDER BY pel.external_id
      `);

      const byExt = new Map(balRows.rows.map((r) => [r.external_id, r]));
      assert.equal(byExt.get('prod_resolved')?.physical_qty, '7.000');
      assert.equal(byExt.get('prod_resolved')?.external_sync_status, 'ok');
      assert.ok(byExt.get('prod_resolved')?.external_synced_at !== null);

      assert.equal(byExt.get('prod_negative')?.physical_qty, '-2.000');
      assert.equal(byExt.get('prod_negative')?.external_sync_status, 'ok');

      assert.equal(byExt.get('prod_unknown')?.external_sync_status, 'unknown');
      assert.equal(byExt.get('prod_unknown')?.external_synced_at, null);

      // Simulate a strictly NEWER raw record for `prod_resolved` arriving with `stock: []` (t3 > t1):
      // Anti-zeroing protection MUST preserve physical_qty = 7.000 while switching external_sync_status -> 'unknown'!
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'prod_resolved',
        rawPayload: {
          _id: 'prod_resolved',
          name: 'Resolved Hoodie',
          price: 4500,
          updated_at: '2026-01-10 15:00:00',
          stock: [],
        },
        externalUpdatedAt: t3,
        receivedAt: t3,
      });

      const stockRes2 = await stockSvc.normalizeStocksIncremental({ maxBatches: 10 });
      assert.equal(stockRes2.scanned, 1);
      assert.equal(stockRes2.warnings, 1);

      const afterUnknown = await txDb.execute<{
        physical_qty: string;
        external_sync_status: string;
        external_synced_at: Date | null;
      }>(sql`
        SELECT ib.physical_qty::text, ib.external_sync_status, ib.external_synced_at
        FROM inventory_balances ib
        INNER JOIN product_external_links pel ON pel.product_id = ib.product_id
        WHERE pel.external_id = 'prod_resolved'
      `);
      assert.equal(
        afterUnknown.rows[0]?.physical_qty,
        '7.000',
        'Confirmed physical_qty MUST NOT be zeroed when later raw payload has stock: []',
      );
      assert.equal(afterUnknown.rows[0]?.external_sync_status, 'unknown');
      assert.ok(
        afterUnknown.rows[0]?.external_synced_at !== null,
        'Last confirmed external_synced_at must be preserved',
      );
    });
  });

  test('3. Decision Б-1 snapshots: initial_cloudshop allows unknown_stock_items_count > 0 while transition_cutover forbids it; finalized snapshots are immutable', async () => {
    await withRolledBackDb(async ({ txDb, repo }) => {
      const catalogSvc = new CloudShopCatalogNormalizerService({ repository: repo });
      const stockSvc = new CloudShopStockNormalizerService({ repository: repo });
      const syncRunId = await seedSyncRun(txDb);
      const t1 = new Date('2026-01-12T10:00:00Z');

      // Mark products_full pagination as completed in sync_cursors
      await txDb.execute(sql`
        INSERT INTO sync_cursors (integration, stream_name, last_synced_at, cursor_meta)
        VALUES (
          'cloudshop',
          'products_full',
          ${t1},
          ${JSON.stringify({ paginationCompleted: true, lastSyncRunId: syncRunId })}::jsonb
        )
        ON CONFLICT (integration, stream_name) DO UPDATE
        SET last_synced_at = EXCLUDED.last_synced_at,
            cursor_meta = EXCLUDED.cursor_meta
      `);

      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'store',
        externalId: 'wh_main',
        rawPayload: { _id: 'wh_main', name: 'Gunslinger Main', default: true },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p_ok_1',
        rawPayload: { _id: 'p_ok_1', name: 'Boots', price: 8900, stock: { wh_main: 12 } },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p_ok_zero',
        rawPayload: { _id: 'p_ok_zero', name: 'Gloves', price: 2200, stock: { wh_main: 0 } },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p_unknown',
        rawPayload: { _id: 'p_unknown', name: 'Jacket Unknown', price: 14000, stock: [] },
        externalUpdatedAt: t1,
        receivedAt: t1,
      });

      await catalogSvc.normalizeAllMasterData({ maxBatches: 10 });

      // Build `initial_cloudshop` snapshot -> MUST complete & become active baseline despite 1 unknown item (Decision Б-1)
      const initialSnap = await stockSvc.buildStockSnapshot({
        snapshotType: 'initial_cloudshop',
        completedAtOverride: new Date('2026-01-12T12:00:00Z'),
      });

      assert.equal(initialSnap.status, 'completed');
      assert.equal(initialSnap.isComplete, true);
      assert.equal(initialSnap.isActiveBaseline, true);
      assert.equal(initialSnap.sourcePaginationCompleted, true);
      assert.equal(initialSnap.warehousesCount, 1);
      assert.equal(initialSnap.processedItemsCount, 3);
      assert.equal(initialSnap.validItemsCount, 2);
      assert.equal(initialSnap.unknownStockItemsCount, 1);
      assert.equal(initialSnap.missingItemsCount, 0);
      assert.equal(initialSnap.errorItemsCount, 0);

      // Verify `p_unknown` item in stock_snapshot_items has qty = NULL and capture_status = 'stock_unknown'
      const snapItems = await txDb.execute<{
        external_id: string;
        qty: string | null;
        capture_status: string;
      }>(sql`
        SELECT pel.external_id, ssi.qty::text, ssi.capture_status
        FROM stock_snapshot_items ssi
        INNER JOIN product_external_links pel ON pel.product_id = ssi.product_id
        WHERE ssi.snapshot_id = ${initialSnap.snapshotId}
        ORDER BY pel.external_id
      `);
      const itemsByExt = new Map(snapItems.rows.map((r) => [r.external_id, r]));
      assert.equal(itemsByExt.get('p_ok_1')?.qty, '12.000');
      assert.equal(itemsByExt.get('p_ok_1')?.capture_status, 'ok');
      assert.equal(itemsByExt.get('p_ok_zero')?.qty, '0.000');
      assert.equal(itemsByExt.get('p_ok_zero')?.capture_status, 'ok');
      assert.equal(itemsByExt.get('p_unknown')?.qty, null);
      assert.equal(itemsByExt.get('p_unknown')?.capture_status, 'stock_unknown');

      // Verify ledger_qty was synced from active baseline for `ok` items
      const ledgerCheck = await txDb.execute<{ ledger_qty: string }>(sql`
        SELECT ib.ledger_qty::text
        FROM inventory_balances ib
        INNER JOIN product_external_links pel ON pel.product_id = ib.product_id
        WHERE pel.external_id = 'p_ok_1'
      `);
      assert.equal(ledgerCheck.rows[0]?.ledger_qty, '12.000');

      // Re-running `initial_cloudshop` is idempotent and returns the existing complete initial snapshot
      const initialSnapRepeat = await stockSvc.buildStockSnapshot({
        snapshotType: 'initial_cloudshop',
      });
      assert.equal(initialSnapRepeat.snapshotId, initialSnap.snapshotId);

      // Try `transition_cutover` while `p_unknown` still has stock_unknown ->
      // Per Decision Б-1, transition_cutover MUST NOT be complete or active baseline!
      const cutoverWithUnknown = await stockSvc.buildStockSnapshot({
        snapshotType: 'transition_cutover',
      });
      assert.equal(cutoverWithUnknown.status, 'completed_with_errors');
      assert.equal(cutoverWithUnknown.isComplete, false);
      assert.equal(cutoverWithUnknown.isActiveBaseline, false);
      assert.equal(cutoverWithUnknown.unknownStockItemsCount, 1);

      // Periodic checkpoint completes without hijacking active baseline
      const checkpoint = await stockSvc.buildStockSnapshot({
        snapshotType: 'periodic_checkpoint',
      });
      assert.equal(checkpoint.status, 'completed');
      assert.equal(checkpoint.isComplete, true);
      assert.equal(checkpoint.isActiveBaseline, false);

      // Resolve `p_unknown` with a real detailed raw record, then run `transition_cutover` ->
      // MUST succeed, deactivate `initial_cloudshop`, and become the single active baseline!
      const t2 = new Date('2026-01-13T10:00:00Z');
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p_unknown',
        rawPayload: { _id: 'p_unknown', name: 'Jacket Unknown', price: 14000, stock: { wh_main: 4 } },
        externalUpdatedAt: t2,
        receivedAt: t2,
      });

      const cutoverClean = await stockSvc.buildStockSnapshot({
        snapshotType: 'transition_cutover',
        completedAtOverride: new Date('2026-01-13T12:00:00Z'),
      });
      assert.equal(cutoverClean.status, 'completed');
      assert.equal(cutoverClean.isComplete, true);
      assert.equal(cutoverClean.isActiveBaseline, true);
      assert.equal(cutoverClean.unknownStockItemsCount, 0);
      assert.equal(cutoverClean.validItemsCount, 3);

      // Confirm only the new cutover is active baseline
      const activeBaselines = await txDb.execute<{ id: string }>(sql`
        SELECT id FROM stock_snapshots WHERE is_active_baseline = TRUE
      `);
      assert.equal(activeBaselines.rows.length, 1);
      assert.equal(activeBaselines.rows[0]?.id, cutoverClean.snapshotId);

      // Confirm finalized snapshot immutability trigger rejects direct edits (using SAVEPOINT)
      let triggerError: Error | null = null;
      try {
        await txDb.transaction(async (sp) => {
          await sp.execute(sql`
            UPDATE stock_snapshots SET note = 'tampered' WHERE id = ${cutoverClean.snapshotId}
          `);
        });
      } catch (err) {
        triggerError = err as Error;
      }
      assert.ok(triggerError, 'Expected immutability trigger error');
      assert.match(String(triggerError.message) + String((triggerError as { cause?: Error }).cause?.message ?? ''), /immutable/);
    });
  });
});
