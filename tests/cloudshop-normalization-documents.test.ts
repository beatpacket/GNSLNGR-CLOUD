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
import { CloudShopDocumentNormalizerService } from '../backend/src/integrations/cloudshop/document-normalizer.service.ts';
import { CloudShopStockNormalizerService } from '../backend/src/integrations/cloudshop/stock-normalizer.service.ts';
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
        .set({ value: ['sys_retail_buyer'] })
        .where(eq(schema.systemSettings.key, 'cloudshop_system_customer_ids'));
      await txDb
        .update(schema.systemSettings)
        .set({ value: { acc_sber: 'card', acc_sbp: 'sbp' } })
        .where(eq(schema.systemSettings.key, 'cloudshop_payment_account_map'));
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

async function seedSyncRun(txDb: AppDatabase, syncType = 'initial_catalog'): Promise<string> {
  const res = await txDb.execute<{ id: string }>(sql`
    INSERT INTO sync_runs (integration, sync_type, status, records_fetched, records_upserted, records_failed)
    VALUES ('cloudshop', ${syncType}, 'completed', 0, 0, 0)
    RETURNING id
  `);
  return res.rows[0]!.id;
}

describe('CloudShop Block 3: Documents, Movements, Cost & Ledger Reconciliation', () => {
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
      `Refusing to run document normalization tests: expected DB "${expectedDbName}", connected to "${actualDbName}"`,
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

  test('1. All 5 document types, anonymous buyer, payment map, cost matching, service line, posted immutability, and pre/post-baseline ledger_qty', async () => {
    await withRolledBackDb(async ({ txDb, repo }) => {
      const catalogSvc = new CloudShopCatalogNormalizerService({ repository: repo });
      const stockSvc = new CloudShopStockNormalizerService({ repository: repo });
      const docSvc = new CloudShopDocumentNormalizerService({ repository: repo });
      const syncRunId = await seedSyncRun(txDb);

      const tBaseline = new Date('2026-01-10T12:00:00Z');
      const tBeforeBaseline = new Date('2026-01-05T10:00:00Z');
      const tAfter1 = new Date('2026-01-11T10:00:00Z');
      const tAfter2 = new Date('2026-01-11T12:00:00Z');
      const tAfter3 = new Date('2026-01-11T14:00:00Z');
      const tAfter4 = new Date('2026-01-11T16:00:00Z');

      // Seed master data (warehouse, 2 products, 1 real customer)
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'store',
        externalId: 'wh_main',
        rawPayload: { _id: 'wh_main', name: 'Main Store', default: true },
        externalUpdatedAt: tBeforeBaseline,
        receivedAt: tBeforeBaseline,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p1',
        rawPayload: { _id: 'p1', name: 'Holster Pro', price: 3000, stock: { wh_main: 10 } },
        externalUpdatedAt: tBaseline,
        receivedAt: tBeforeBaseline,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p2',
        rawPayload: { _id: 'p2', name: 'Belt Tactical', price: 2000, stock: { wh_main: 5 } },
        externalUpdatedAt: tBaseline,
        receivedAt: tBeforeBaseline,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'customer',
        externalId: 'cust_real',
        rawPayload: { id: 'cust_real', name: 'Alex Buyer', billing: { phone: ['+79001112233'] } },
        externalUpdatedAt: tBeforeBaseline,
        receivedAt: tBeforeBaseline,
      });

      await catalogSvc.normalizeAllMasterData({ maxBatches: 10 });

      // Build active baseline at tBaseline (p1 = 10, p2 = 5)
      const baseline = await stockSvc.buildStockSnapshot({
        snapshotType: 'initial_cloudshop',
        sourcePaginationCompletedOverride: true,
        completedAtOverride: tBaseline,
      });
      assert.equal(baseline.isActiveBaseline, true);

      // 1) PRE-BASELINE historical purchase (p1 +50 at tBeforeBaseline):
      // MUST be recorded in purchase_receipts + stock_movements + product_price_history,
      // MUST NOT add +50 to post-baseline ledger_qty!
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'purchase',
        externalId: 'pr_hist',
        rawPayload: {
          id: 'pr_hist',
          number: 'PR-001',
          status: 'completed',
          total_price: 50000,
          timeline: { processed_at: tBeforeBaseline.toISOString() },
          references: { store: 'wh_main' },
          source: { id: 'sup_1', name: 'Gunslinger Supplier LLC', kind: 'suppliers' },
          line_items: [{ id: 'p1', quantity: 50, price: 1000, total_price: 50000 }],
        },
        receivedAt: tBeforeBaseline,
      });

      // 2) POST-BASELINE Sale (tAfter1):
      // - Anonymous retail buyer (`sys_retail_buyer` -> customer_id = NULL)
      // - Mixed payment (cash + acc_sber -> 'mixed')
      // - Line 0: inventory product p1 (qty = -2, price = 3000, matched cost = 1200.50)
      // - Line 1: non-inventory service (not in catalog, legacy_line.product.type = 'service' -> product_id = NULL)
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: 'sale_1',
        rawPayload: {
          id: 'sale_1',
          number: 'S-1001',
          status: 'completed',
          financial_status: 'paid',
          total_price: 6500,
          timeline: { processed_at: tAfter1.toISOString() },
          references: { store: 'wh_main' },
          customer: { id: 'sys_retail_buyer', name: 'Розничный покупатель' },
          orders: [
            { cash: true, _store: 'wh_main', sum: 3000 },
            { cash: false, _store: 'acc_sber', sum: 3500 },
          ],
          line_items: [
            {
              id: 'p1',
              quantity: -2,
              price: 3000,
              total_price: 6000,
              legacy_line: { product: { type: 'inventory', name: 'Holster Pro' } },
            },
            {
              id: 'svc_delivery',
              quantity: -1,
              price: 500,
              total_price: 500,
              legacy_line: { product: { type: 'service', name: 'Доставка курьером' } },
            },
          ],
          inventory_movements: [
            { qty: -2, qty_before: 10, qty_after: 8, price: 3000, cost: 1200.5 },
          ],
        },
        receivedAt: tAfter1,
      });

      // 3) POST-BASELINE Customer return (tAfter2): p1 +1
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'return_sale',
        externalId: 'rets_1',
        rawPayload: {
          id: 'rets_1',
          number: 'RS-01',
          status: 'completed',
          total_price: 3000,
          timeline: { processed_at: tAfter2.toISOString() },
          references: { store: 'wh_main' },
          source: { id: 'cust_real', name: 'Alex Buyer', kind: 'clients' },
          destination: { id: 'wh_main', name: 'Gunslinger Flagship Store', kind: 'stores' },
          customer: { id: 'wh_main', name: 'Gunslinger Flagship Store', tags: 'stores' },
          line_items: [{ id: 'p1', quantity: 1, price: 3000, total_price: 3000 }],
        },
        receivedAt: tAfter2,
      });

      // 4) POST-BASELINE Supplier return (tAfter3): p2 -2
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'return_purchase',
        externalId: 'retp_1',
        rawPayload: {
          id: 'retp_1',
          number: 'RP-01',
          status: 'completed',
          total_price: 1600,
          timeline: { processed_at: tAfter3.toISOString() },
          references: { store: 'wh_main' },
          source: { id: 'wh_main', name: 'Gunslinger Flagship Store', kind: 'stores' },
          destination: { id: 'sup_1', name: 'Gunslinger Supplier LLC', kind: 'suppliers' },
          line_items: [{ id: 'p2', quantity: 2, price: 800, total_price: 1600 }],
        },
        receivedAt: tAfter3,
      });

      // 5) POST-BASELINE Stock change (tAfter4): p1 -1 (write_off), p2 +3 (adjustment), plus 0-qty line skipped
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'stock_change',
        externalId: 'chg_1',
        rawPayload: {
          id: 'chg_1',
          number: 'ADJ-01',
          status: 'completed',
          timeline: { processed_at: tAfter4.toISOString() },
          references: { store: 'wh_main' },
          line_items: [
            { id: 'p1', quantity: -1, price: 1000 },
            { id: 'p2', quantity: 3, price: 800 },
            { id: 'p2', quantity: 0, price: 800 },
          ],
        },
        receivedAt: tAfter4,
      });

      const docRes = await docSvc.normalizeAllDocuments({ maxBatches: 10 });
      assert.equal(docRes.purchases.processed, 1);
      assert.equal(docRes.sales.warnings, 1); // unlinked service line warning
      assert.equal(docRes.sales.failed, 0);
      assert.equal(docRes.returnSales.processed, 1);
      assert.equal(docRes.returnPurchases.processed, 1);
      assert.equal(docRes.stockChanges.warnings, 1); // 0-qty line skipped warning

      // Verify sale fields
      const saleRows = await txDb.execute<{
        customer_id: string | null;
        payment_method_summary: string | null;
        cost_completeness: string;
        total_cost: string | null;
        total_amount: string;
      }>(sql`
        SELECT customer_id, payment_method_summary, cost_completeness, total_cost::text, total_amount::text
        FROM sales
        WHERE external_id = 'sale_1'
      `);
      assert.equal(saleRows.rows[0]?.customer_id, null, 'System retail buyer must map to NULL');
      assert.equal(saleRows.rows[0]?.payment_method_summary, 'mixed');
      assert.equal(saleRows.rows[0]?.cost_completeness, 'full');
      assert.equal(saleRows.rows[0]?.total_cost, '2401.00');
      assert.equal(saleRows.rows[0]?.total_amount, '6500.00');

      // Verify sale_items (positive qty + service line with product_id = NULL)
      const saleItemRows = await txDb.execute<{
        product_id: string | null;
        product_name_snapshot: string;
        qty: string;
        unit_cost: string | null;
        cost_source: string;
      }>(sql`
        SELECT si.product_id, si.product_name_snapshot, si.qty::text, si.unit_cost::text, si.cost_source
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        WHERE s.external_id = 'sale_1'
        ORDER BY si.unit_price DESC
      `);
      assert.equal(saleItemRows.rows.length, 2);
      assert.equal(saleItemRows.rows[0]?.qty, '2.000');
      assert.equal(saleItemRows.rows[0]?.unit_cost, '1200.50');
      assert.equal(saleItemRows.rows[0]?.cost_source, 'cloudshop_movement');
      assert.equal(saleItemRows.rows[1]?.product_id, null);
      assert.equal(saleItemRows.rows[1]?.product_name_snapshot, 'Доставка курьером');

      // Verify products.last_purchase_price and products.last_cost updated
      const prodPrices = await txDb.execute<{
        last_purchase_price: string | null;
        last_cost: string | null;
      }>(sql`
        SELECT p.last_purchase_price::text, p.last_cost::text
        FROM products p
        INNER JOIN product_external_links pel ON pel.product_id = p.id
        WHERE pel.external_id = 'p1'
      `);
      assert.equal(prodPrices.rows[0]?.last_purchase_price, '1000.00');
      assert.equal(prodPrices.rows[0]?.last_cost, '1200.50');

      // Verify `v_documents_registry` exposes all 5 normalized documents
      const regCount = await txDb.execute<{ cnt: string }>(sql`
        SELECT COUNT(*)::text AS cnt FROM v_documents_registry WHERE source = 'cloudshop'
      `);
      assert.equal(Number(regCount.rows[0]?.cnt), 5);

      // Verify ledger_qty:
      // p1: baseline 10 + (sale -2) + (customer_return +1) + (write_off -1) = 8.000
      //     (pre-baseline purchase +50 MUST NOT be double-counted!)
      // p2: baseline 5 + (supplier_return -2) + (adjustment +3) = 6.000
      const balRows = await txDb.execute<{ external_id: string; ledger_qty: string }>(sql`
        SELECT pel.external_id, ib.ledger_qty::text
        FROM inventory_balances ib
        INNER JOIN product_external_links pel ON pel.product_id = ib.product_id
        ORDER BY pel.external_id
      `);
      const ledgerByExt = new Map(balRows.rows.map((r) => [r.external_id, r.ledger_qty]));
      assert.equal(ledgerByExt.get('p1'), '8.000', 'Pre-baseline purchase must NOT inflate ledger_qty');
      assert.equal(ledgerByExt.get('p2'), '6.000');

      // Verify POSTED DOCUMENT IMMUTABILITY (BR-003 / BR-086):
      // Insert a modified raw payload for `sale_1` (total_price changed to 9999) and normalize ->
      // MUST NOT overwrite `sales.total_amount`, MUST emit warning `posted_document_payload_changed`!
      const tModified = new Date('2026-01-12T10:00:00Z');
      const modifiedRawId = await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: 'sale_1',
        rawPayload: {
          id: 'sale_1',
          number: 'S-1001',
          status: 'completed',
          total_price: 9999,
          timeline: { processed_at: tAfter1.toISOString() },
          references: { store: 'wh_main' },
          line_items: [{ id: 'p1', quantity: -2, price: 4999.5, total_price: 9999 }],
        },
        receivedAt: tModified,
      });

      const saleModRes = await docSvc.normalizeSales({ maxBatches: 10 });
      assert.equal(saleModRes.warnings, 1);

      const saleAfterMod = await txDb.execute<{ total_amount: string }>(sql`
        SELECT total_amount::text FROM sales WHERE external_id = 'sale_1'
      `);
      assert.equal(
        saleAfterMod.rows[0]?.total_amount,
        '6500.00',
        'Posted sale MUST NOT be overwritten when incoming payload changes',
      );

      const modImportRes = await txDb.execute<{
        processing_status: string;
        error_code: string | null;
      }>(sql`
        SELECT processing_status, error_code
        FROM cloudshop_import_results
        WHERE raw_record_id = ${modifiedRawId}
      `);
      assert.equal(modImportRes.rows[0]?.processing_status, 'warning');
      assert.equal(modImportRes.rows[0]?.error_code, 'posted_document_payload_changed');
    });
  });

  test('2. Movement chain reconciliation detects qty_before->qty_after gap and auto-resolves when backdated purchase arrives; product_not_found recovers on reprocess', async () => {
    await withRolledBackDb(async ({ txDb, repo }) => {
      const catalogSvc = new CloudShopCatalogNormalizerService({ repository: repo });
      const docSvc = new CloudShopDocumentNormalizerService({ repository: repo });
      const syncRunId = await seedSyncRun(txDb);

      const t0 = new Date('2026-02-01T08:00:00Z');
      const tSale1 = new Date('2026-02-01T10:00:00Z');
      const tBackdatedPurchase = new Date('2026-02-01T11:00:00Z');
      const tSale2 = new Date('2026-02-01T12:00:00Z');

      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'store',
        externalId: 'wh_main',
        rawPayload: { _id: 'wh_main', name: 'Main Store', default: true },
        receivedAt: t0,
      });
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p_chain',
        rawPayload: { _id: 'p_chain', name: 'Chain Item', price: 1000, stock: { wh_main: 10 } },
        receivedAt: t0,
      });
      await catalogSvc.normalizeAllMasterData({ maxBatches: 10 });

      // Sale 1: 10 -> 9 at 10:00
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: 'chain_s1',
        rawPayload: {
          id: 'chain_s1',
          status: 'completed',
          timeline: { processed_at: tSale1.toISOString() },
          references: { store: 'wh_main' },
          orders: [{ cash: true, _store: 'wh_main' }],
          line_items: [{ id: 'p_chain', quantity: -1, price: 1000, total_price: 1000 }],
          inventory_movements: [{ qty: -1, qty_before: 10, qty_after: 9, price: 1000, cost: 500 }],
        },
        receivedAt: tSale1,
      });

      // Sale 2: 14 -> 13 at 12:00 (GAP! Expected 9, actual qty_before = 14 because +5 purchase at 11:00 hasn't arrived yet)
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: 'chain_s2',
        rawPayload: {
          id: 'chain_s2',
          status: 'completed',
          timeline: { processed_at: tSale2.toISOString() },
          references: { store: 'wh_main' },
          orders: [{ cash: true, _store: 'wh_main' }],
          line_items: [{ id: 'p_chain', quantity: -1, price: 1000, total_price: 1000 }],
          inventory_movements: [{ qty: -1, qty_before: 14, qty_after: 13, price: 1000, cost: 500 }],
        },
        receivedAt: tSale2,
      });

      // Sale 3 referencing a product NOT YET in catalog -> must fail with product_not_found
      const missingProdSaleRawId = await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: 'sale_missing_prod',
        rawPayload: {
          id: 'sale_missing_prod',
          status: 'completed',
          timeline: { processed_at: tSale2.toISOString() },
          references: { store: 'wh_main' },
          orders: [{ cash: true, _store: 'wh_main' }],
          line_items: [{ id: 'p_late', quantity: -1, price: 500, total_price: 500 }],
        },
        receivedAt: new Date('2026-02-01T12:05:00Z'),
      });

      const docRes1 = await docSvc.normalizeSales({ maxBatches: 10 });
      assert.equal(docRes1.processed, 2);
      assert.equal(docRes1.failed, 1);

      // Reconcile -> MUST detect 1 open `movement_chain_gap` discrepancy!
      const rec1 = await docSvc.reconcileLedgerAndMovements();
      assert.equal(rec1.chainDiscrepanciesCreated, 1);
      assert.equal(rec1.discrepanciesResolved, 0);

      // Re-running reconcile without new data MUST NOT create duplicate open discrepancies!
      const rec1Repeat = await docSvc.reconcileLedgerAndMovements();
      assert.equal(rec1Repeat.chainDiscrepanciesCreated, 0);

      // Now backdated purchase (+5 at 11:00) arrives!
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'purchase',
        externalId: 'pr_backdated',
        rawPayload: {
          id: 'pr_backdated',
          status: 'completed',
          timeline: { processed_at: tBackdatedPurchase.toISOString() },
          references: { store: 'wh_main' },
          line_items: [{ id: 'p_chain', quantity: 5, price: 500, total_price: 2500 }],
        },
        receivedAt: new Date('2026-02-01T13:00:00Z'),
      });
      await docSvc.normalizePurchases({ maxBatches: 10 });

      // Reconcile again -> 9 + 5 = 14 === 14 -> discrepancy MUST auto-resolve!
      const rec2 = await docSvc.reconcileLedgerAndMovements();
      assert.equal(rec2.chainDiscrepanciesCreated, 0);
      assert.equal(rec2.discrepanciesResolved, 1);

      // Now late product `p_late` arrives in catalog -> normalize catalog -> reprocess failed sale!
      await seedRawRecord(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: 'p_late',
        rawPayload: { _id: 'p_late', name: 'Late Arrival Patch', price: 500, stock: { wh_main: 3 } },
        receivedAt: new Date('2026-02-01T13:10:00Z'),
      });
      await catalogSvc.normalizeProducts({ maxBatches: 10 });

      const failedBatch = await repo.fetchFailedRawRecordsBatch({
        entityType: 'sale',
        errorCode: 'product_not_found',
        limit: 10,
      });
      assert.equal(failedBatch.records.length, 1);
      assert.equal(failedBatch.records[0]!.id, missingProdSaleRawId);

      const reconcileRunId = await repo.createReconcileSyncRun();
      const retryStatus = await docSvc.normalizeSingleDocumentRawRecord(
        failedBatch.records[0]!,
        reconcileRunId,
      );
      assert.equal(retryStatus, 'processed');

      // Old failed result row MUST still exist in cloudshop_import_results (append-only history!)
      const historyRows = await txDb.execute<{
        processing_status: string;
        sync_run_id: string;
      }>(sql`
        SELECT processing_status, sync_run_id
        FROM cloudshop_import_results
        WHERE raw_record_id = ${missingProdSaleRawId}
        ORDER BY processed_at ASC, id ASC
      `);
      assert.equal(historyRows.rows.length, 2);
      assert.equal(historyRows.rows[0]?.processing_status, 'failed');
      assert.equal(historyRows.rows[0]?.sync_run_id, syncRunId);
      assert.equal(historyRows.rows[1]?.processing_status, 'processed');
      assert.equal(historyRows.rows[1]?.sync_run_id, reconcileRunId);
    });
  });
});
