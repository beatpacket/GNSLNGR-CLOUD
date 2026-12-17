import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import * as schema from '../backend/src/db/schema/index.ts';
import { ensureSystemRbacAndSettings } from '../backend/src/db/seed-rbac.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';

dotenv.config();

const STAGE1_NEW_TABLES = [
  // Contour И (4)
  'sync_runs',
  'sync_cursors',
  'cloudshop_raw_records',
  'cloudshop_import_results',
  // Contour Б (7)
  'categories',
  'product_tags',
  'product_tag_links',
  'products',
  'product_barcodes',
  'product_external_links',
  'product_price_history',
  // Contour В (9)
  'warehouses',
  'inventory_balances',
  'stock_snapshots',
  'stock_snapshot_warehouses',
  'stock_snapshot_items',
  'stock_movements',
  'stock_adjustments',
  'stock_adjustment_items',
  'inventory_discrepancies',
  // Contour Г (3)
  'suppliers',
  'purchase_receipts',
  'purchase_receipt_items',
  // Contour Д (4)
  'sales',
  'sale_items',
  'returns',
  'return_items',
  // Contour З (2)
  'customers',
  'customer_external_links',
  // Contour К (3)
  'media_files',
  'product_images',
  'document_attachments',
  // Contour Л (3)
  'analytics_calc_runs',
  'analytics_daily_product_metrics',
  'internal_notes',
] as const;

let pool: Pool | null = null;

function requirePool(): Pool {
  assert.ok(pool, 'PostgreSQL test pool was not initialized');
  return pool;
}

async function withRollbackTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await requirePool().connect();
  try {
    await client.query('BEGIN');
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

async function expectSqlError(
  client: PoolClient,
  sqlText: string,
  params: unknown[],
  expectedPattern: RegExp,
): Promise<void> {
  await client.query('SAVEPOINT sp_expect_err');
  let caught: Error | null = null;
  try {
    await client.query(sqlText, params);
  } catch (err) {
    caught = err as Error;
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT sp_expect_err');
    await client.query('RELEASE SAVEPOINT sp_expect_err');
  }

  assert.ok(caught, `Expected SQL error matching ${expectedPattern}, but query succeeded`);
  assert.match(
    caught.message,
    expectedPattern,
    `Unexpected SQL error message: ${caught.message}`,
  );
}

async function seedWarehouseAndProducts(client: PoolClient): Promise<{
  warehouseId: string;
  otherWarehouseId: string;
  product1Id: string;
  product2Id: string;
}> {
  const wh1 = await client.query<{ id: string }>(
    `INSERT INTO warehouses (code, name, source, external_id)
     VALUES ('test_main_' || gen_random_uuid()::text, 'Test Warehouse 1', 'cloudshop', 'cs_wh_' || gen_random_uuid()::text)
     RETURNING id`,
  );
  const wh2 = await client.query<{ id: string }>(
    `INSERT INTO warehouses (code, name, source)
     VALUES ('test_extra_' || gen_random_uuid()::text, 'Test Warehouse 2', 'erp')
     RETURNING id`,
  );
  const p1 = await client.query<{ id: string }>(
    `INSERT INTO products (name, sku, external_code, source)
     VALUES ('Test Knife Alpha', 'DUP-SKU-1', '00003912', 'cloudshop')
     RETURNING id`,
  );
  const p2 = await client.query<{ id: string }>(
    `INSERT INTO products (name, sku, external_code, source)
     VALUES ('Test Knife Beta', 'DUP-SKU-1', '00003913', 'cloudshop')
     RETURNING id`,
  );

  return {
    warehouseId: wh1.rows[0]!.id,
    otherWarehouseId: wh2.rows[0]!.id,
    product1Id: p1.rows[0]!.id,
    product2Id: p2.rows[0]!.id,
  };
}

describe('Stage 1 Database Foundation — Schema, Constraints, Triggers, View & Settings', () => {
  before(async () => {
    const expectedTestDb = process.env['STAGE1_TEST_DB_NAME']?.trim();
    if (!expectedTestDb) {
      throw new Error(
        'Refusing to run Stage 1 DB tests: STAGE1_TEST_DB_NAME environment variable is not set. Explicitly set STAGE1_TEST_DB_NAME to the exact target test PostgreSQL database name.',
      );
    }

    const host = process.env['SQL_HOST'];
    const database = process.env['SQL_DB_NAME'];
    const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
    const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];
    const rawPort = process.env['SQL_PORT'];
    const port = rawPort ? Number.parseInt(rawPort, 10) : undefined;

    assert.ok(host && database && user, 'PostgreSQL connection env vars must be configured');

    const candidatePool = new Pool({
      host,
      ...(port && Number.isFinite(port) ? { port } : {}),
      database,
      user,
      password,
      ssl: buildPostgresSslOption({
        mode: parsePostgresSslMode(process.env['SQL_SSL_MODE']),
        caCert: process.env['SQL_SSL_CA_CERT'] || undefined,
        caFile: process.env['SQL_SSL_CA_FILE'] || undefined,
        allowSelfSigned: process.env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
      }),
      max: 4,
    });

    try {
      const dbCheck = await candidatePool.query<{ db_name: string }>(
        'SELECT current_database() AS db_name',
      );
      const actualDbName = dbCheck.rows[0]?.db_name;
      if (!actualDbName || actualDbName !== expectedTestDb) {
        throw new Error(
          `Refusing to run Stage 1 DB tests: actual PostgreSQL current_database() is "${actualDbName ?? '<unknown>'}", which does not match STAGE1_TEST_DB_NAME="${expectedTestDb}".`,
        );
      }
      pool = candidatePool;
    } catch (err) {
      await candidatePool.end();
      pool = null;
      throw err;
    }
  });

  after(async () => {
    if (pool) {
      await pool.end();
      pool = null;
    }
  });

  test('1. All 35 new Stage 1 tables exist in PostgreSQL & Drizzle schema with Decision Б-2 compliance', async () => {
    assert.equal(STAGE1_NEW_TABLES.length, 35);
    const activePool = requirePool();

    const dbTablesRes = await activePool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    const dbTableSet = new Set(dbTablesRes.rows.map((r) => r.table_name));

    for (const tableName of STAGE1_NEW_TABLES) {
      assert.ok(dbTableSet.has(tableName), `Missing Stage 1 table in PostgreSQL: ${tableName}`);
    }

    // Verify Drizzle schema exports all 45 tables (10 Foundation + 35 Stage 1)
    const drizzleTableNames = new Set(
      Object.values(schema).map((tbl) => getTableConfig(tbl as Parameters<typeof getTableConfig>[0]).name),
    );
    assert.equal(drizzleTableNames.size, 45);
    for (const tableName of STAGE1_NEW_TABLES) {
      assert.ok(drizzleTableNames.has(tableName), `Missing Stage 1 table in Drizzle schema: ${tableName}`);
    }

    // Verify drizzle(pool, { schema }) initializes and executes a query cleanly
    const drizzleDb = drizzle(activePool, { schema });
    const rows = await drizzleDb.select({ id: schema.products.id }).from(schema.products).limit(1);
    assert.ok(Array.isArray(rows));

    // Verify Decision Б-2 on products: external_code exists, internal_code does NOT exist, partial index exists
    const colsRes = await activePool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'products'`,
    );
    const productCols = new Set(colsRes.rows.map((r) => r.column_name));
    assert.ok(productCols.has('external_code'), 'products.external_code must exist');
    assert.ok(productCols.has('sku'), 'products.sku must exist');
    assert.ok(!productCols.has('internal_code'), 'products.internal_code must NOT exist');

    const idxRes = await activePool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'products'`,
    );
    const productIndexes = new Set(idxRes.rows.map((r) => r.indexname));
    assert.ok(
      productIndexes.has('idx_products_external_code_lower'),
      'idx_products_external_code_lower must exist',
    );
    assert.ok(productIndexes.has('idx_products_name_trgm'), 'idx_products_name_trgm must exist');

    // Verify duplicate sku is allowed on products (no global UNIQUE on sku)
    await withRollbackTx(async (client) => {
      const { product1Id, product2Id } = await seedWarehouseAndProducts(client);
      assert.notEqual(product1Id, product2Id);
    });
  });

  test('2. VIEW v_documents_registry exists and unions purchase_receipt, sale, return, stock_adjustment', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId } = await seedWarehouseAndProducts(client);

      const sup = await client.query<{ id: string }>(
        `INSERT INTO suppliers (name, source) VALUES ('Test Supplier', 'cloudshop') RETURNING id`,
      );
      const cust = await client.query<{ id: string }>(
        `INSERT INTO customers (full_name, source) VALUES ('Test Customer', 'cloudshop') RETURNING id`,
      );

      const pr = await client.query<{ id: string }>(
        `INSERT INTO purchase_receipts (receipt_number, supplier_id, warehouse_id, status, received_at, total_amount, source)
         VALUES ('PR-TEST-1', $1, $2, 'posted', now(), 1500.00, 'cloudshop') RETURNING id`,
        [sup.rows[0]!.id, warehouseId],
      );
      const sale = await client.query<{ id: string }>(
        `INSERT INTO sales (sale_number, channel, warehouse_id, customer_id, status, sold_at, total_amount, source)
         VALUES ('SALE-TEST-1', 'retail_pos', $1, $2, 'posted', now(), 2500.00, 'cloudshop') RETURNING id`,
        [warehouseId, cust.rows[0]!.id],
      );
      const ret = await client.query<{ id: string }>(
        `INSERT INTO returns (return_number, return_type, warehouse_id, original_sale_id, customer_id, status, returned_at, total_amount, source)
         VALUES ('RET-TEST-1', 'customer_return', $1, $2, $3, 'posted', now(), 500.00, 'cloudshop') RETURNING id`,
        [warehouseId, sale.rows[0]!.id, cust.rows[0]!.id],
      );
      const adj = await client.query<{ id: string }>(
        `INSERT INTO stock_adjustments (document_number, warehouse_id, adjustment_kind, status, occurred_at, source)
         VALUES ('ADJ-TEST-1', $1, 'cloudshop_change', 'posted', now(), 'cloudshop') RETURNING id`,
        [warehouseId],
      );

      const viewRes = await client.query<{
        doc_type: string;
        doc_id: string;
        doc_number: string;
        counterparty_type: string | null;
        counterparty_id: string | null;
        total_amount: string | null;
      }>(
        `SELECT doc_type, doc_id, doc_number, doc_date, status, warehouse_id,
                counterparty_type, counterparty_id, total_amount, source, created_by_user_id
         FROM v_documents_registry
         WHERE warehouse_id = $1
         ORDER BY doc_type`,
        [warehouseId],
      );

      assert.equal(viewRes.rows.length, 4);
      const byType = new Map(viewRes.rows.map((r) => [r.doc_type, r]));
      assert.equal(byType.get('purchase_receipt')?.doc_id, pr.rows[0]!.id);
      assert.equal(byType.get('purchase_receipt')?.counterparty_type, 'supplier');
      assert.equal(byType.get('sale')?.doc_id, sale.rows[0]!.id);
      assert.equal(byType.get('sale')?.counterparty_type, 'customer');
      assert.equal(byType.get('return')?.doc_id, ret.rows[0]!.id);
      assert.equal(byType.get('return')?.counterparty_type, 'customer');
      assert.equal(byType.get('stock_adjustment')?.doc_id, adj.rows[0]!.id);
      assert.equal(byType.get('stock_adjustment')?.total_amount, null);
    });
  });

  test('3. CHECK constraints on stock_snapshots and stock_snapshot_items reject invalid values', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, otherWarehouseId, product1Id } = await seedWarehouseAndProducts(client);

      // Invalid snapshot_type
      await expectSqlError(
        client,
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('invalid_type', 'cloudshop')`,
        [],
        /chk_stock_snapshots_type/,
      );

      // Create valid in_progress snapshot
      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('periodic_checkpoint', 'cloudshop') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;

      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );

      // Composite FK blocks inserting item for warehouse outside snapshot scope
      await expectSqlError(
        client,
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 5, 'ok')`,
        [snapId, otherWarehouseId, product1Id],
        /fk_stock_snapshot_items_scope/,
      );

      // Invalid capture_status
      await expectSqlError(
        client,
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, NULL, 'bogus_status')`,
        [snapId, warehouseId, product1Id],
        /chk_stock_snapshot_items_capture_status/,
      );

      // Negative counter rejected
      await expectSqlError(
        client,
        `UPDATE stock_snapshots SET unknown_stock_items_count = -1 WHERE id = $1`,
        [snapId],
        /chk_stock_snapshots_counts_nonneg/,
      );

      // periodic_checkpoint cannot become is_active_baseline = TRUE
      await client.query(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 2, 'ok')`,
        [snapId, warehouseId, product1Id],
      );
      await expectSqlError(
        client,
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             is_active_baseline = TRUE,
             processed_items_count = 1,
             valid_items_count = 1,
             unknown_stock_items_count = 0,
             missing_items_count = 0,
             error_items_count = 0
         WHERE id = $1`,
        [snapId],
        /chk_stock_snapshots_active_baseline/,
      );
    });
  });

  test('4. Cannot write non-NULL qty for capture_status = stock_unknown (or missing/invalid)', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, product1Id } = await seedWarehouseAndProducts(client);

      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('initial_cloudshop', 'cloudshop') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );

      for (const badStatus of [
        'stock_unknown',
        'missing_warehouse_in_payload',
        'missing_product_in_payload',
        'invalid_payload',
      ]) {
        await expectSqlError(
          client,
          `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
           VALUES ($1, $2, $3, 0, $4)`,
          [snapId, warehouseId, product1Id, badStatus],
          /chk_stock_snapshot_items_qty_by_status/,
        );
      }

      // NULL qty for stock_unknown MUST succeed
      const okInsert = await client.query<{ id: string; qty: string | null }>(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, NULL, 'stock_unknown') RETURNING id, qty`,
        [snapId, warehouseId, product1Id],
      );
      assert.equal(okInsert.rows[0]!.qty, null);
    });
  });

  test('5. Cannot write qty IS NULL for capture_status = ok', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, product1Id } = await seedWarehouseAndProducts(client);

      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('initial_cloudshop', 'cloudshop') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );

      await expectSqlError(
        client,
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, NULL, 'ok')`,
        [snapId, warehouseId, product1Id],
        /chk_stock_snapshot_items_qty_by_status/,
      );
    });
  });

  test('6. Cannot close stock_snapshots with mismatched 5 counters or without warehouses', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, product1Id, product2Id } = await seedWarehouseAndProducts(client);

      // Snapshot without warehouses cannot close as completed
      const emptySnap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('periodic_checkpoint', 'erp') RETURNING id`,
      );
      await expectSqlError(
        client,
        `UPDATE stock_snapshots
         SET status = 'completed', completed_at = now(), source_pagination_completed = TRUE, is_complete = TRUE
         WHERE id = $1`,
        [emptySnap.rows[0]!.id],
        /without at least one warehouse/,
      );

      // Cancelling an empty snapshot with 0/0/0/0/0 counters MUST succeed
      await client.query(
        `UPDATE stock_snapshots SET status = 'cancelled', completed_at = now() WHERE id = $1`,
        [emptySnap.rows[0]!.id],
      );

      // Snapshot with 1 ok + 1 stock_unknown
      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('initial_cloudshop', 'cloudshop') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );
      await client.query(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 10, 'ok'), ($1, $2, $4, NULL, 'stock_unknown')`,
        [snapId, warehouseId, product1Id, product2Id],
      );

      // Sum mismatch caught directly by CHECK while staying in_progress (BEFORE UPDATE trigger runs before CHECK on close)
      await expectSqlError(
        client,
        `UPDATE stock_snapshots
         SET processed_items_count = 3, valid_items_count = 1, unknown_stock_items_count = 1
         WHERE id = $1`,
        [snapId],
        /chk_stock_snapshots_counts_sum/,
      );

      // Arithmetically consistent (2 = 2 + 0 + 0 + 0) but mismatched with actual DB rows (1 ok, 1 unknown) caught by trigger
      await expectSqlError(
        client,
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             processed_items_count = 2,
             valid_items_count = 2,
             unknown_stock_items_count = 0,
             missing_items_count = 0,
             error_items_count = 0
         WHERE id = $1`,
        [snapId],
        /do not match actual stock_snapshot_items counts/,
      );
    });
  });

  test('7. Decision Б-1: initial_cloudshop CAN close as is_complete=TRUE and is_active_baseline=TRUE with unknown_stock_items_count > 0', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, product1Id, product2Id } = await seedWarehouseAndProducts(client);

      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('initial_cloudshop', 'cloudshop') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );
      await client.query(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 4, 'ok'), ($1, $2, $4, NULL, 'stock_unknown')`,
        [snapId, warehouseId, product1Id, product2Id],
      );

      const finalized = await client.query<{
        status: string;
        is_complete: boolean;
        is_active_baseline: boolean;
        unknown_stock_items_count: number;
      }>(
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             is_active_baseline = TRUE,
             processed_items_count = 2,
             valid_items_count = 1,
             unknown_stock_items_count = 1,
             missing_items_count = 0,
             error_items_count = 0
         WHERE id = $1
         RETURNING status, is_complete, is_active_baseline, unknown_stock_items_count`,
        [snapId],
      );

      assert.equal(finalized.rows[0]!.status, 'completed');
      assert.equal(finalized.rows[0]!.is_complete, true);
      assert.equal(finalized.rows[0]!.is_active_baseline, true);
      assert.equal(finalized.rows[0]!.unknown_stock_items_count, 1);
    });
  });

  test('8. Decision Б-1: transition_cutover CANNOT become is_complete=TRUE or is_active_baseline=TRUE when unknown_stock_items_count > 0', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, product1Id, product2Id } = await seedWarehouseAndProducts(client);

      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('transition_cutover', 'erp') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );
      await client.query(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 4, 'ok'), ($1, $2, $4, NULL, 'stock_unknown')`,
        [snapId, warehouseId, product1Id, product2Id],
      );

      await expectSqlError(
        client,
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             is_active_baseline = TRUE,
             processed_items_count = 2,
             valid_items_count = 1,
             unknown_stock_items_count = 1,
             missing_items_count = 0,
             error_items_count = 0
         WHERE id = $1`,
        [snapId],
        /chk_stock_snapshots_completeness/,
      );
    });
  });

  test('9. Cannot DELETE a closed snapshot or mutate child warehouses/items of a closed snapshot', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, otherWarehouseId, product1Id, product2Id } =
        await seedWarehouseAndProducts(client);

      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('initial_cloudshop', 'cloudshop') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );
      const item = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 5, 'ok') RETURNING id`,
        [snapId, warehouseId, product1Id],
      );

      // Finalize snapshot
      await client.query(
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             processed_items_count = 1,
             valid_items_count = 1
         WHERE id = $1`,
        [snapId],
      );

      // DELETE snapshot forbidden
      await expectSqlError(
        client,
        `DELETE FROM stock_snapshots WHERE id = $1`,
        [snapId],
        /Physical DELETE on stock_snapshots is forbidden/,
      );

      // Child warehouse INSERT / DELETE forbidden
      await expectSqlError(
        client,
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, otherWarehouseId],
        /Cannot INSERT rows in stock_snapshot_warehouses/,
      );
      await expectSqlError(
        client,
        `DELETE FROM stock_snapshot_warehouses WHERE snapshot_id = $1 AND warehouse_id = $2`,
        [snapId, warehouseId],
        /Cannot DELETE rows in stock_snapshot_warehouses/,
      );

      // Child items INSERT / UPDATE / DELETE forbidden
      await expectSqlError(
        client,
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 1, 'ok')`,
        [snapId, warehouseId, product2Id],
        /Cannot INSERT rows in stock_snapshot_items/,
      );
      await expectSqlError(
        client,
        `UPDATE stock_snapshot_items SET qty = 999 WHERE id = $1`,
        [item.rows[0]!.id],
        /Cannot UPDATE rows in stock_snapshot_items/,
      );
      await expectSqlError(
        client,
        `DELETE FROM stock_snapshot_items WHERE id = $1`,
        [item.rows[0]!.id],
        /Cannot DELETE rows in stock_snapshot_items/,
      );
    });
  });

  test('10. Cannot UPDATE data/metadata fields on a closed snapshot', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, product1Id } = await seedWarehouseAndProducts(client);

      const snap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('initial_cloudshop', 'cloudshop') RETURNING id`,
      );
      const snapId = snap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [snapId, warehouseId],
      );
      await client.query(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 7, 'ok')`,
        [snapId, warehouseId, product1Id],
      );
      await client.query(
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             processed_items_count = 1,
             valid_items_count = 1
         WHERE id = $1`,
        [snapId],
      );

      await expectSqlError(
        client,
        `UPDATE stock_snapshots SET note = 'tampered' WHERE id = $1`,
        [snapId],
        /is immutable/,
      );

      await expectSqlError(
        client,
        `UPDATE stock_snapshots SET status = 'cancelled' WHERE id = $1`,
        [snapId],
        /is immutable/,
      );

      // Even changing note alongside is_active_baseline toggle must be blocked
      await expectSqlError(
        client,
        `UPDATE stock_snapshots SET is_active_baseline = TRUE, note = 'sneaky' WHERE id = $1`,
        [snapId],
        /is immutable/,
      );
    });
  });

  test('11. Controlled is_active_baseline toggle works on completed complete baseline & enforces single global baseline', async () => {
    await withRollbackTx(async (client) => {
      const { warehouseId, product1Id } = await seedWarehouseAndProducts(client);

      // Finalize initial_cloudshop as active baseline
      const initSnap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('initial_cloudshop', 'cloudshop') RETURNING id`,
      );
      const initId = initSnap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [initId, warehouseId],
      );
      await client.query(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 5, 'ok')`,
        [initId, warehouseId, product1Id],
      );
      await client.query(
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             is_active_baseline = TRUE,
             processed_items_count = 1,
             valid_items_count = 1
         WHERE id = $1`,
        [initId],
      );

      // Finalize transition_cutover as inactive first
      const cutoverSnap = await client.query<{ id: string }>(
        `INSERT INTO stock_snapshots (snapshot_type, source) VALUES ('transition_cutover', 'erp') RETURNING id`,
      );
      const cutoverId = cutoverSnap.rows[0]!.id;
      await client.query(
        `INSERT INTO stock_snapshot_warehouses (snapshot_id, warehouse_id) VALUES ($1, $2)`,
        [cutoverId, warehouseId],
      );
      await client.query(
        `INSERT INTO stock_snapshot_items (snapshot_id, warehouse_id, product_id, qty, capture_status)
         VALUES ($1, $2, $3, 5, 'ok')`,
        [cutoverId, warehouseId, product1Id],
      );
      await client.query(
        `UPDATE stock_snapshots
         SET status = 'completed',
             completed_at = now(),
             source_pagination_completed = TRUE,
             is_complete = TRUE,
             is_active_baseline = FALSE,
             processed_items_count = 1,
             valid_items_count = 1
         WHERE id = $1`,
        [cutoverId],
      );

      // Attempting to activate transition_cutover while initial_cloudshop is still active must fail unique index
      await expectSqlError(
        client,
        `UPDATE stock_snapshots SET is_active_baseline = TRUE, updated_at = now() WHERE id = $1`,
        [cutoverId],
        /uq_stock_snapshots_single_active_baseline/,
      );

      // Atomic cutover switch: deactivate initial_cloudshop, then activate transition_cutover
      await client.query(
        `UPDATE stock_snapshots SET is_active_baseline = FALSE, updated_at = now() WHERE id = $1`,
        [initId],
      );
      const switched = await client.query<{ is_active_baseline: boolean }>(
        `UPDATE stock_snapshots SET is_active_baseline = TRUE, updated_at = now() WHERE id = $1 RETURNING is_active_baseline`,
        [cutoverId],
      );
      assert.equal(switched.rows[0]!.is_active_baseline, true);
    });
  });

  test('12. Cannot directly INSERT stock_snapshots in a closed, complete, or active baseline state', async () => {
    await withRollbackTx(async (client) => {
      await expectSqlError(
        client,
        `INSERT INTO stock_snapshots (snapshot_type, status, source, completed_at)
         VALUES ('initial_cloudshop', 'completed', 'cloudshop', now())`,
        [],
        /Direct INSERT into stock_snapshots in a finalized/,
      );

      await expectSqlError(
        client,
        `INSERT INTO stock_snapshots (snapshot_type, status, source, completed_at)
         VALUES ('periodic_checkpoint', 'cancelled', 'erp', now())`,
        [],
        /Direct INSERT into stock_snapshots in a finalized/,
      );

      await expectSqlError(
        client,
        `INSERT INTO stock_snapshots (snapshot_type, status, source, completed_at)
         VALUES ('periodic_checkpoint', 'completed_with_errors', 'cloudshop', now())`,
        [],
        /Direct INSERT into stock_snapshots in a finalized/,
      );
    });
  });

  test('13. ensureSystemRbacAndSettings is idempotent, creates all 5 CloudShop settings, stores no token, and preserves user overrides', async () => {
    await withRollbackTx(async (client) => {
      const txDb = drizzle(client, { schema });

      await ensureSystemRbacAndSettings(txDb);
      await ensureSystemRbacAndSettings(txDb);

      const settingsRows = await txDb.select().from(schema.systemSettings);
      const byKey = new Map(settingsRows.map((r) => [r.key, r.value]));

      assert.equal(byKey.get('cloudshop_sync_enabled'), false);
      assert.equal(byKey.get('cloudshop_mirror_images_enabled'), false);
      assert.deepEqual(byKey.get('cloudshop_warehouse_allowlist'), ['5d29ab510bd70c0fae06f8eb']);
      assert.deepEqual(byKey.get('cloudshop_payment_account_map'), {});
      assert.deepEqual(byKey.get('cloudshop_system_customer_ids'), ['5d29ab510bd70c0fae06f8ed']);

      // Ensure no CloudShop API token is ever seeded into system_settings
      for (const key of byKey.keys()) {
        assert.ok(!key.toLowerCase().includes('token'), `Unexpected token key in system_settings: ${key}`);
      }

      // Modify a setting and re-run seed — must NOT overwrite user value
      await txDb
        .update(schema.systemSettings)
        .set({ value: { '5d29ab510bd70c0fae06f8ee': 'card' } })
        .where(eq(schema.systemSettings.key, 'cloudshop_payment_account_map'));

      await ensureSystemRbacAndSettings(txDb);

      const afterReseed = await txDb
        .select()
        .from(schema.systemSettings)
        .where(eq(schema.systemSettings.key, 'cloudshop_payment_account_map'));
      assert.deepEqual(afterReseed[0]!.value, { '5d29ab510bd70c0fae06f8ee': 'card' });
    });
  });

  test('14. SQL migration 0002_stage1_catalog_inventory_sync.sql defines all 35 tables, pg_trgm, 3 triggers, and v_documents_registry cleanly', async () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'backend/src/db/migrations/0002_stage1_catalog_inventory_sync.sql',
    );
    const content = await fs.readFile(sqlPath, 'utf8');

    assert.match(content, /CREATE EXTENSION IF NOT EXISTS pg_trgm;/);
    for (const tableName of STAGE1_NEW_TABLES) {
      assert.match(
        content,
        new RegExp(`CREATE TABLE IF NOT EXISTS ${tableName}\\b`),
        `Migration 0002 missing CREATE TABLE IF NOT EXISTS ${tableName}`,
      );
    }

    assert.match(content, /CREATE TRIGGER trg_stock_snapshots_protect_finalized/);
    assert.match(content, /CREATE TRIGGER trg_stock_snapshot_warehouses_protect_finalized/);
    assert.match(content, /CREATE TRIGGER trg_stock_snapshot_items_protect_finalized/);
    assert.match(content, /CREATE OR REPLACE VIEW v_documents_registry AS/);

    // Verify no internal_code column and no premature FK references to Stage 3-5 tables
    assert.doesNotMatch(content, /\binternal_code\s+TEXT\b/);
    assert.doesNotMatch(content, /REFERENCES\s+(online_orders|reservations|purchase_orders|purchase_order_items|cash_shifts)\b/);
  });
});
