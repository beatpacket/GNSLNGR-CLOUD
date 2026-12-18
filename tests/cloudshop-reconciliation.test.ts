import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import dotenv from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../backend/src/db/schema/index.ts';
import type { AppDatabase } from '../backend/src/infrastructure/database/pool.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';
import { CloudShopDocumentNormalizerService } from '../backend/src/integrations/cloudshop/document-normalizer.service.ts';
import { CloudShopNormalizationRepository } from '../backend/src/repositories/cloudshop-normalization.repository.ts';

dotenv.config();

class TestRollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_RECONCILIATION_TEST_TRANSACTION');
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
 * Wraps each DB test inside a single rolled-back transaction using `pg_temp` tables
 * cloned from the real schema (`LIKE public.<table> INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES`).
 *
 * Because PostgreSQL searches `pg_temp` before `public`, `reconcileLedgerAndMovements()`
 * runs against REAL PostgreSQL 16 types (`numeric(14,3)`, `uuid`, `timestamptz`),
 * REAL CHECK constraints, REAL Drizzle SQL queries, REAL SAVEPOINT/ROLLBACK semantics,
 * and REAL session advisory locks — while reading and modifying ZERO rows in `public.*`.
 */
async function withTempReconciliationDb(
  fn: (ctx: {
    txDb: AppDatabase;
    repo: CloudShopNormalizationRepository;
    pool: Pool;
    getQueryCount: () => number;
    resetQueryCount: () => void;
    getLoggedSql: () => string[];
  }) => Promise<void>,
): Promise<void> {
  const db = requireDb();
  const pool = requirePool();

  try {
    await db.transaction(async (tx) => {
      const txDb = tx as unknown as AppDatabase;

      // Shadow reconciliation tables strictly in pg_temp (dropped automatically on rollback)
      await txDb.execute(sql`
        CREATE TEMP TABLE stock_snapshots
          (LIKE public.stock_snapshots INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)
          ON COMMIT DROP
      `);
      await txDb.execute(sql`
        CREATE TEMP TABLE stock_snapshot_items
          (LIKE public.stock_snapshot_items INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)
          ON COMMIT DROP
      `);
      await txDb.execute(sql`
        CREATE TEMP TABLE stock_movements
          (LIKE public.stock_movements INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)
          ON COMMIT DROP
      `);
      await txDb.execute(sql`
        CREATE TEMP TABLE inventory_balances
          (LIKE public.inventory_balances INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)
          ON COMMIT DROP
      `);
      await txDb.execute(sql`
        CREATE TEMP TABLE inventory_discrepancies
          (LIKE public.inventory_discrepancies INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)
          ON COMMIT DROP
      `);

      // Instrument underlying pg client on this transaction to count exact SQL statements
      const session = (tx as unknown as { session?: { client?: { query: (...args: unknown[]) => unknown } } })
        .session;
      const client = session?.client;
      let queryCount = 0;
      const loggedSql: string[] = [];
      let origQuery: ((...args: unknown[]) => unknown) | null = null;

      if (client && typeof client.query === 'function') {
        origQuery = client.query.bind(client);
        client.query = ((...args: unknown[]) => {
          queryCount += 1;
          const first = args[0];
          const sqlText =
            typeof first === 'string'
              ? first
              : first && typeof first === 'object' && 'text' in first
                ? String((first as { text: unknown }).text)
                : '';
          loggedSql.push(sqlText);
          return origQuery!(...args);
        }) as typeof client.query;
      }

      const repo = new CloudShopNormalizationRepository({ database: txDb, pgPool: pool });

      try {
        await fn({
          txDb,
          repo,
          pool,
          getQueryCount: () => queryCount,
          resetQueryCount: () => {
            queryCount = 0;
            loggedSql.length = 0;
          },
          getLoggedSql: () => [...loggedSql],
        });
      } finally {
        if (client && origQuery) {
          client.query = origQuery;
        }
      }

      throw new TestRollbackSentinel();
    });
  } catch (err) {
    if (err instanceof TestRollbackSentinel) return;
    throw err;
  }
}

async function seedBaselineSnapshot(
  txDb: AppDatabase,
  completedAt: Date,
): Promise<string> {
  const snapshotId = crypto.randomUUID();
  await txDb.execute(sql`
    INSERT INTO stock_snapshots (
      id, snapshot_type, source, status,
      source_pagination_completed, is_complete, is_active_baseline,
      started_at, completed_at
    ) VALUES (
      ${snapshotId}::uuid, 'initial_cloudshop', 'cloudshop', 'completed',
      true, true, true,
      ${completedAt}, ${completedAt}
    )
  `);
  return snapshotId;
}

async function seedSnapshotItem(
  txDb: AppDatabase,
  input: {
    snapshotId: string;
    warehouseId: string;
    productId: string;
    qty: string;
    captureStatus?: string;
  },
): Promise<void> {
  await txDb.execute(sql`
    INSERT INTO stock_snapshot_items (
      snapshot_id, warehouse_id, product_id, qty, capture_status
    ) VALUES (
      ${input.snapshotId}::uuid,
      ${input.warehouseId}::uuid,
      ${input.productId}::uuid,
      ${input.qty}::numeric(14, 3),
      ${input.captureStatus ?? 'ok'}
    )
  `);
}

async function seedBalance(
  txDb: AppDatabase,
  input: {
    warehouseId: string;
    productId: string;
    physicalQty: string;
    ledgerQty: string;
    externalSyncStatus?: string;
    updatedAt?: Date;
  },
): Promise<void> {
  await txDb.execute(sql`
    INSERT INTO inventory_balances (
      warehouse_id, product_id, physical_qty, reserved_qty, ledger_qty, external_sync_status, updated_at
    ) VALUES (
      ${input.warehouseId}::uuid,
      ${input.productId}::uuid,
      ${input.physicalQty}::numeric(14, 3),
      0,
      ${input.ledgerQty}::numeric(14, 3),
      ${input.externalSyncStatus ?? 'ok'},
      ${input.updatedAt ?? new Date('2026-01-01T00:00:00.000Z')}
    )
  `);
}

async function seedMovement(
  txDb: AppDatabase,
  input: {
    warehouseId: string;
    productId: string;
    movementType?: 'sale' | 'purchase_receipt';
    qtyDelta: string;
    externalQtyBefore?: string | null;
    externalQtyAfter?: string | null;
    occurredAt: Date;
    createdAt?: Date;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  const movType = input.movementType ?? 'sale';
  const docId = crypto.randomUUID();
  await txDb.execute(sql`
    INSERT INTO stock_movements (
      id, warehouse_id, product_id, movement_type, document_type, document_id, source, qty_delta,
      external_qty_before, external_qty_after, occurred_at, created_at
    ) VALUES (
      ${id}::uuid,
      ${input.warehouseId}::uuid,
      ${input.productId}::uuid,
      ${movType},
      ${movType},
      ${docId}::uuid,
      'cloudshop',
      ${input.qtyDelta}::numeric(14, 3),
      ${input.externalQtyBefore ?? null}::numeric(14, 3),
      ${input.externalQtyAfter ?? null}::numeric(14, 3),
      ${input.occurredAt},
      ${input.createdAt ?? input.occurredAt}
    )
  `);
  return id;
}

// ============================================================================
// PART 1 — PURE UNIT TESTS (Always execute without DB credentials)
// ============================================================================

describe('CloudShop Reconciliation Unit Tests (No DB Required)', () => {
  test('returns skippedLocked=true immediately when advisory lock is held', async () => {
    let txCalled = false;
    const stubRepo = {
      database: {
        transaction: async () => {
          txCalled = true;
          throw new Error('Transaction must not start when advisory lock is not acquired');
        },
      },
      withNormalizationLock: async <T>(
        stream: string,
        _fn: () => Promise<T>,
      ): Promise<{ acquired: false } | { acquired: true; value: T }> => {
        assert.equal(stream, 'reconcile_ledger');
        return { acquired: false };
      },
    } as unknown as CloudShopNormalizationRepository;

    const svc = new CloudShopDocumentNormalizerService({ repository: stubRepo });
    const res = await svc.reconcileLedgerAndMovements();

    assert.deepEqual(res, {
      checkedPairs: 0,
      ledgerBalancesUpdated: 0,
      chainDiscrepanciesCreated: 0,
      balanceDiscrepanciesCreated: 0,
      discrepanciesResolved: 0,
      skippedLocked: true,
    });
    assert.equal(txCalled, false);
  });

  test('executes all reconciliation steps inside a single database.transaction() call', async () => {
    let lockStream: string | null = null;
    let transactionCount = 0;

    const emptySelectChain = {
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    };

    const fakeTx = {
      select: () => emptySelectChain,
      execute: async () => ({ rows: [] }),
    };

    const stubRepo = {
      database: {
        transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>): Promise<T> => {
          transactionCount += 1;
          return fn(fakeTx);
        },
      },
      withNormalizationLock: async <T>(
        stream: string,
        fn: () => Promise<T>,
      ): Promise<{ acquired: true; value: T }> => {
        lockStream = stream;
        return { acquired: true, value: await fn() };
      },
    } as unknown as CloudShopNormalizationRepository;

    const svc = new CloudShopDocumentNormalizerService({ repository: stubRepo });
    const res = await svc.reconcileLedgerAndMovements();

    assert.equal(lockStream, 'reconcile_ledger');
    assert.equal(transactionCount, 1);
    assert.deepEqual(res, {
      checkedPairs: 0,
      ledgerBalancesUpdated: 0,
      chainDiscrepanciesCreated: 0,
      balanceDiscrepanciesCreated: 0,
      discrepanciesResolved: 0,
    });
  });
});

// ============================================================================
// PART 2 — REAL POSTGRESQL TESTS (pg_temp + rolled-back transaction)
// ============================================================================

describe('CloudShop Reconciliation PostgreSQL Integration (pg_temp Rolled-Back Isolation)', () => {
  before(async () => {
    const expectedDbName = process.env['STAGE1_TEST_DB_NAME']?.trim();
    if (!expectedDbName) return;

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
      `Refusing to run reconciliation PG tests: expected DB "${expectedDbName}", connected to "${actualDbName}"`,
    );

    testDb = drizzle(testPool, { schema }) as AppDatabase;
  });

  after(async () => {
    if (testPool) {
      await testPool.end();
      testPool = null;
    }
    testDb = null;
  });

  test('1. Deterministic ledger_qty recalculation relative to active baseline + zero unnecessary UPDATEs', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withTempReconciliationDb(async ({ txDb, repo }) => {
      const whId = crypto.randomUUID();
      const prodDrifted = crypto.randomUUID();
      const prodAlreadyCorrect = crypto.randomUUID();
      const tBaseline = new Date('2026-03-01T12:00:00.000Z');
      const tInitialUpdate = new Date('2026-03-01T12:05:00.000Z');
      const tReconcile1 = new Date('2026-03-02T10:00:00.000Z');
      const tReconcile2 = new Date('2026-03-02T11:00:00.000Z');

      const snapId = await seedBaselineSnapshot(txDb, tBaseline);

      // Product A: baseline=10, pre-baseline=-3 (ignored), at-baseline=-2 (ignored), post-baseline=+4 and -1.5 => expected ledger=12.500
      await seedSnapshotItem(txDb, { snapshotId: snapId, warehouseId: whId, productId: prodDrifted, qty: '10.000' });
      await seedBalance(txDb, {
        warehouseId: whId,
        productId: prodDrifted,
        physicalQty: '12.500',
        ledgerQty: '99.000', // drifted
        updatedAt: tInitialUpdate,
      });
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodDrifted,
        qtyDelta: '-3.000',
        occurredAt: new Date('2026-03-01T11:59:59.000Z'), // pre-baseline
      });
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodDrifted,
        qtyDelta: '-2.000',
        occurredAt: tBaseline, // exact baseline timestamp (not > completed_at)
      });
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodDrifted,
        movementType: 'purchase_receipt',
        qtyDelta: '4.000',
        occurredAt: new Date('2026-03-01T13:00:00.000Z'),
      });
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodDrifted,
        qtyDelta: '-1.500',
        occurredAt: new Date('2026-03-01T14:00:00.000Z'),
      });

      // Product B: baseline=5, no post-baseline movements, ledger_qty ALREADY 5.000 -> must NOT be updated
      await seedSnapshotItem(txDb, { snapshotId: snapId, warehouseId: whId, productId: prodAlreadyCorrect, qty: '5.000' });
      await seedBalance(txDb, {
        warehouseId: whId,
        productId: prodAlreadyCorrect,
        physicalQty: '5.000',
        ledgerQty: '5.000',
        updatedAt: tInitialUpdate,
      });

      let currentNow = tReconcile1;
      const svc = new CloudShopDocumentNormalizerService({ repository: repo, now: () => currentNow });

      const res1 = await svc.reconcileLedgerAndMovements();
      assert.equal(res1.ledgerBalancesUpdated, 1);
      assert.equal(res1.balanceDiscrepanciesCreated, 0);
      assert.equal(res1.chainDiscrepanciesCreated, 0);
      assert.equal(res1.discrepanciesResolved, 0);

      const balancesAfter1 = await txDb
        .select()
        .from(schema.inventoryBalances)
        .where(eq(schema.inventoryBalances.warehouseId, whId));
      const balA = balancesAfter1.find((b) => b.productId === prodDrifted)!;
      const balB = balancesAfter1.find((b) => b.productId === prodAlreadyCorrect)!;

      assert.equal(balA.ledgerQty, '12.500');
      assert.equal(balA.updatedAt.toISOString(), tReconcile1.toISOString());
      // Product B was untouched -> updated_at preserved!
      assert.equal(balB.ledgerQty, '5.000');
      assert.equal(balB.updatedAt.toISOString(), tInitialUpdate.toISOString());

      // Second run at later timestamp -> 0 balances updated, timestamps unchanged!
      currentNow = tReconcile2;
      const res2 = await svc.reconcileLedgerAndMovements();
      assert.equal(res2.ledgerBalancesUpdated, 0);

      const balancesAfter2 = await txDb
        .select()
        .from(schema.inventoryBalances)
        .where(eq(schema.inventoryBalances.warehouseId, whId));
      assert.equal(
        balancesAfter2.find((b) => b.productId === prodDrifted)!.updatedAt.toISOString(),
        tReconcile1.toISOString(),
      );
      assert.equal(
        balancesAfter2.find((b) => b.productId === prodAlreadyCorrect)!.updatedAt.toISOString(),
        tInitialUpdate.toISOString(),
      );
    });
  });

  test('2. Detects movement_chain_gap, movement_internal_qty_mismatch, zero false positives on clean chains, update on qty change, and auto-resolve', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withTempReconciliationDb(async ({ txDb, repo, resetQueryCount, getLoggedSql }) => {
      const whId = crypto.randomUUID();
      const prodClean = crypto.randomUUID();
      const prodGap = crypto.randomUUID();
      const prodInternal = crypto.randomUUID();

      // Clean pair with intermediate purchase (no external_qty): 10 -> 9, +5 (no ext), 14 -> 12
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodClean,
        qtyDelta: '-1.000',
        externalQtyBefore: '10.000',
        externalQtyAfter: '9.000',
        occurredAt: new Date('2026-03-01T10:00:00.000Z'),
      });
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodClean,
        movementType: 'purchase_receipt',
        qtyDelta: '5.000',
        externalQtyBefore: null,
        externalQtyAfter: null,
        occurredAt: new Date('2026-03-01T11:00:00.000Z'),
      });
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodClean,
        qtyDelta: '-2.000',
        externalQtyBefore: '14.000',
        externalQtyAfter: '12.000',
        occurredAt: new Date('2026-03-01T12:00:00.000Z'),
      });

      // Chain gap pair: 10 -> 9, then 14 -> 13 (missing +5 in between!)
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodGap,
        qtyDelta: '-1.000',
        externalQtyBefore: '10.000',
        externalQtyAfter: '9.000',
        occurredAt: new Date('2026-03-01T10:00:00.000Z'),
      });
      const gapMovId = await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodGap,
        qtyDelta: '-1.000',
        externalQtyBefore: '14.000',
        externalQtyAfter: '13.000',
        occurredAt: new Date('2026-03-01T12:00:00.000Z'),
      });

      // Internal mismatch pair: extBefore=8, delta=-2 => expectedInternalAfter=6, actual extAfter=5
      const internalMovId = await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodInternal,
        qtyDelta: '-2.000',
        externalQtyBefore: '8.000',
        externalQtyAfter: '5.000',
        occurredAt: new Date('2026-03-01T10:00:00.000Z'),
      });

      const t1 = new Date('2026-03-02T10:00:00.000Z');
      const t2 = new Date('2026-03-02T11:00:00.000Z');
      const t3 = new Date('2026-03-02T12:00:00.000Z');
      let currentNow = t1;
      const svc = new CloudShopDocumentNormalizerService({ repository: repo, now: () => currentNow });

      // Run 1: detects 2 discrepancies (1 chain gap + 1 internal mismatch), 0 for clean pair
      const res1 = await svc.reconcileLedgerAndMovements();
      assert.equal(res1.checkedPairs, 3);
      assert.equal(res1.chainDiscrepanciesCreated, 2);
      assert.equal(res1.discrepanciesResolved, 0);

      const discs1 = await txDb.select().from(schema.inventoryDiscrepancies);
      assert.equal(discs1.length, 2);
      const gapDisc = discs1.find((d) => d.relatedMovementId === gapMovId)!;
      const internalDisc = discs1.find((d) => d.relatedMovementId === internalMovId)!;

      assert.equal(gapDisc.probableCause, 'movement_chain_gap');
      assert.equal(gapDisc.expectedQty, '9.000');
      assert.equal(gapDisc.actualQty, '14.000');
      assert.equal(gapDisc.deficitQty, '-5.000');
      assert.equal(gapDisc.status, 'open');

      assert.equal(internalDisc.probableCause, 'movement_internal_qty_mismatch');
      assert.equal(internalDisc.expectedQty, '6.000');
      assert.equal(internalDisc.actualQty, '5.000');
      assert.equal(internalDisc.deficitQty, '1.000');
      assert.equal(internalDisc.status, 'open');

      // Run 2 (no changes): idempotent + ZERO INSERT/UPDATE statements on inventory_discrepancies!
      resetQueryCount();
      const res2 = await svc.reconcileLedgerAndMovements();
      const sqls2 = getLoggedSql();
      assert.equal(res2.chainDiscrepanciesCreated, 0);
      assert.equal(res2.discrepanciesResolved, 0);
      assert.equal(
        sqls2.filter((s) => /\b(INSERT|UPDATE)\b[\s\S]*inventory_discrepancies/i.test(s)).length,
        0,
        'Expected zero unnecessary INSERT/UPDATE queries on inventory_discrepancies when unchanged',
      );

      // Partial intermediate movement (+2 at 11:00) changes expectedQty from 9.000 -> 11.000 (gap shrinks -5 -> -3)
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodGap,
        movementType: 'purchase_receipt',
        qtyDelta: '2.000',
        occurredAt: new Date('2026-03-01T11:00:00.000Z'),
      });
      currentNow = t2;
      const res3 = await svc.reconcileLedgerAndMovements();
      assert.equal(res3.chainDiscrepanciesCreated, 0);
      assert.equal(res3.discrepanciesResolved, 0);

      const [updatedGap] = await txDb
        .select()
        .from(schema.inventoryDiscrepancies)
        .where(eq(schema.inventoryDiscrepancies.id, gapDisc.id));
      assert.equal(updatedGap!.expectedQty, '11.000');
      assert.equal(updatedGap!.actualQty, '14.000');
      assert.equal(updatedGap!.deficitQty, '-3.000');
      assert.equal(updatedGap!.status, 'open');

      // Remaining +3 arrives at 11:30 -> 9 + 2 + 3 = 14 -> chain discrepancy auto-resolves!
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodGap,
        movementType: 'purchase_receipt',
        qtyDelta: '3.000',
        occurredAt: new Date('2026-03-01T11:30:00.000Z'),
      });
      currentNow = t3;
      const res4 = await svc.reconcileLedgerAndMovements();
      assert.equal(res4.chainDiscrepanciesCreated, 0);
      assert.equal(res4.discrepanciesResolved, 1);

      const [resolvedGap] = await txDb
        .select()
        .from(schema.inventoryDiscrepancies)
        .where(eq(schema.inventoryDiscrepancies.id, gapDisc.id));
      assert.equal(resolvedGap!.status, 'resolved');
      assert.equal(resolvedGap!.resolvedAt?.toISOString(), t3.toISOString());
      assert.equal(
        resolvedGap!.resolutionNote,
        'Movement chain continuity restored during ledger reconciliation',
      );
    });
  });

  test('3. Step 3 physical_vs_ledger_mismatch creation, selective UPDATE, auto-resolve, and ignoring non-ok sync status', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withTempReconciliationDb(async ({ txDb, repo, resetQueryCount, getLoggedSql }) => {
      const whId = crypto.randomUUID();
      const prodMismatch = crypto.randomUUID();
      const prodPending = crypto.randomUUID();
      const tBaseline = new Date('2026-03-01T12:00:00.000Z');
      const t1 = new Date('2026-03-02T10:00:00.000Z');
      const t2 = new Date('2026-03-02T11:00:00.000Z');

      const snapId = await seedBaselineSnapshot(txDb, tBaseline);
      await seedSnapshotItem(txDb, { snapshotId: snapId, warehouseId: whId, productId: prodMismatch, qty: '10.000' });
      await seedBalance(txDb, {
        warehouseId: whId,
        productId: prodMismatch,
        physicalQty: '7.000',
        ledgerQty: '10.000',
        externalSyncStatus: 'ok',
      });

      // Non-ok externalSyncStatus must be ignored by Step 3
      await seedSnapshotItem(txDb, { snapshotId: snapId, warehouseId: whId, productId: prodPending, qty: '10.000' });
      await seedBalance(txDb, {
        warehouseId: whId,
        productId: prodPending,
        physicalQty: '1.000',
        ledgerQty: '10.000',
        externalSyncStatus: 'stale',
      });

      let currentNow = t1;
      const svc = new CloudShopDocumentNormalizerService({ repository: repo, now: () => currentNow });

      // Run 1: creates 1 balance discrepancy (expected=10, actual=7, deficit=3)
      const res1 = await svc.reconcileLedgerAndMovements();
      assert.equal(res1.balanceDiscrepanciesCreated, 1);
      assert.equal(res1.discrepanciesResolved, 0);

      const [disc1] = await txDb.select().from(schema.inventoryDiscrepancies);
      assert.equal(disc1!.probableCause, 'physical_vs_ledger_mismatch');
      assert.equal(disc1!.expectedQty, '10.000');
      assert.equal(disc1!.actualQty, '7.000');
      assert.equal(disc1!.deficitQty, '3.000');
      assert.equal(disc1!.relatedMovementId, null);

      // Re-run unchanged -> zero writes on inventory_discrepancies
      resetQueryCount();
      const resRepeat = await svc.reconcileLedgerAndMovements();
      assert.equal(resRepeat.balanceDiscrepanciesCreated, 0);
      assert.equal(resRepeat.discrepanciesResolved, 0);
      assert.equal(
        getLoggedSql().filter((s) => /\b(INSERT|UPDATE)\b[\s\S]*inventory_discrepancies/i.test(s)).length,
        0,
      );

      // Physical qty shifts 7 -> 8 (still mismatched): updates existing row in place
      await txDb
        .update(schema.inventoryBalances)
        .set({ physicalQty: '8.000' })
        .where(eq(schema.inventoryBalances.productId, prodMismatch));

      const res2 = await svc.reconcileLedgerAndMovements();
      assert.equal(res2.balanceDiscrepanciesCreated, 0);
      assert.equal(res2.discrepanciesResolved, 0);

      const [disc2] = await txDb
        .select()
        .from(schema.inventoryDiscrepancies)
        .where(eq(schema.inventoryDiscrepancies.id, disc1!.id));
      assert.equal(disc2!.expectedQty, '10.000');
      assert.equal(disc2!.actualQty, '8.000');
      assert.equal(disc2!.deficitQty, '2.000');
      assert.equal(disc2!.status, 'open');

      // Physical qty matches ledger (10.000) -> auto-resolves!
      await txDb
        .update(schema.inventoryBalances)
        .set({ physicalQty: '10.000' })
        .where(eq(schema.inventoryBalances.productId, prodMismatch));

      currentNow = t2;
      const res3 = await svc.reconcileLedgerAndMovements();
      assert.equal(res3.balanceDiscrepanciesCreated, 0);
      assert.equal(res3.discrepanciesResolved, 1);

      const [disc3] = await txDb
        .select()
        .from(schema.inventoryDiscrepancies)
        .where(eq(schema.inventoryDiscrepancies.id, disc1!.id));
      assert.equal(disc3!.status, 'resolved');
      assert.equal(disc3!.resolvedAt?.toISOString(), t2.toISOString());
      assert.equal(
        disc3!.resolutionNote,
        'Physical and ledger quantities matched during reconciliation',
      );
    });
  });

  test('4. Full transactional atomicity: failure in Step 3 rolls back Step 1 ledger_qty UPDATE and Step 2 chain discrepancy INSERTs', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withTempReconciliationDb(async ({ txDb, repo }) => {
      const whId = crypto.randomUUID();
      const prodId = crypto.randomUUID();
      const tBaseline = new Date('2026-03-01T12:00:00.000Z');
      const tInitial = new Date('2026-03-01T12:05:00.000Z');

      const snapId = await seedBaselineSnapshot(txDb, tBaseline);
      await seedSnapshotItem(txDb, { snapshotId: snapId, warehouseId: whId, productId: prodId, qty: '10.000' });
      // Step 1 will want to update ledger_qty from 99.000 -> 10.000, AND Step 3 will detect physical(4) != ledger(10)
      await seedBalance(txDb, {
        warehouseId: whId,
        productId: prodId,
        physicalQty: '4.000',
        ledgerQty: '99.000',
        externalSyncStatus: 'ok',
        updatedAt: tInitial,
      });
      // Step 2 will want to insert 1 movement_chain_gap discrepancy (pre-baseline so Step 1 expected=10)
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodId,
        qtyDelta: '-1.000',
        externalQtyBefore: '10.000',
        externalQtyAfter: '9.000',
        occurredAt: new Date('2026-03-01T10:00:00.000Z'),
      });
      await seedMovement(txDb, {
        warehouseId: whId,
        productId: prodId,
        qtyDelta: '-1.000',
        externalQtyBefore: '15.000',
        externalQtyAfter: '14.000',
        occurredAt: new Date('2026-03-01T11:00:00.000Z'),
      });

      // Inject a temp trigger strictly on pg_temp.inventory_discrepancies that fails ONLY in Step 3
      await txDb.execute(sql`
        CREATE OR REPLACE FUNCTION pg_temp.fail_on_step3_balance_discrepancy()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
          IF NEW.probable_cause = 'physical_vs_ledger_mismatch' THEN
            RAISE EXCEPTION 'INJECTED_STEP3_FAILURE';
          END IF;
          RETURN NEW;
        END;
        $$
      `);
      await txDb.execute(sql`
        CREATE TRIGGER trg_fail_step3
        BEFORE INSERT ON pg_temp.inventory_discrepancies
        FOR EACH ROW
        EXECUTE FUNCTION pg_temp.fail_on_step3_balance_discrepancy()
      `);

      const svc = new CloudShopDocumentNormalizerService({ repository: repo });

      await assert.rejects(
        () => svc.reconcileLedgerAndMovements(),
        (err: unknown) => {
          const message =
            err instanceof Error
              ? `${err.message} ${err.cause instanceof Error ? err.cause.message : ''}`
              : String(err);
          return message.includes('INJECTED_STEP3_FAILURE');
        },
      );

      // Verify Step 1 UPDATE was completely rolled back!
      const [balAfterRollback] = await txDb
        .select()
        .from(schema.inventoryBalances)
        .where(eq(schema.inventoryBalances.productId, prodId));
      assert.equal(
        balAfterRollback!.ledgerQty,
        '99.000',
        'Step 1 ledger_qty UPDATE must roll back when Step 3 fails',
      );
      assert.equal(balAfterRollback!.updatedAt.toISOString(), tInitial.toISOString());

      // Verify Step 2 INSERT was completely rolled back!
      const discsAfterRollback = await txDb.select().from(schema.inventoryDiscrepancies);
      assert.equal(
        discsAfterRollback.length,
        0,
        'Step 2 movement_chain_gap INSERTs must roll back when Step 3 fails',
      );
    });
  });

  test('5. PostgreSQL session advisory lock skips concurrent reconcile_ledger cleanly and releases after completion', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withTempReconciliationDb(async ({ repo, pool }) => {
      const svc = new CloudShopDocumentNormalizerService({ repository: repo });

      // Hold the exact reconcile_ledger advisory lock on a separate pool connection
      const lockClient = await pool.connect();
      try {
        const lockRes = await lockClient.query<{ acquired: boolean }>(
          `SELECT pg_try_advisory_lock(hashtext('gunslinger_cloudshop_normalize'), hashtext('reconcile_ledger')) AS acquired`,
        );
        assert.equal(lockRes.rows[0]?.acquired, true);

        const skipped = await svc.reconcileLedgerAndMovements();
        assert.equal(skipped.skippedLocked, true);
        assert.equal(skipped.checkedPairs, 0);
        assert.equal(skipped.ledgerBalancesUpdated, 0);
      } finally {
        await lockClient.query(
          `SELECT pg_advisory_unlock(hashtext('gunslinger_cloudshop_normalize'), hashtext('reconcile_ledger'))`,
        );
        lockClient.release();
      }

      // After unlock, reconciliation runs normally
      const ok = await svc.reconcileLedgerAndMovements();
      assert.equal(ok.skippedLocked, undefined);
      assert.equal(ok.checkedPairs, 0);
    });
  });

  test('6. Multi-product batching & idempotency: O(1) SQL queries regardless of pair count (30 products)', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withTempReconciliationDb(async ({ txDb, repo, getQueryCount, resetQueryCount }) => {
      const whId = crypto.randomUUID();
      const tBaseline = new Date('2026-03-01T12:00:00.000Z');
      const snapId = await seedBaselineSnapshot(txDb, tBaseline);

      // Seed 30 products: 10 clean, 10 with chain gap, 10 with internal mismatch + balance mismatch + drifted ledger
      for (let i = 0; i < 30; i += 1) {
        const prodId = crypto.randomUUID();
        const isGap = i >= 10 && i < 20;
        const isInternalAndBal = i >= 20;

        await seedSnapshotItem(txDb, {
          snapshotId: snapId,
          warehouseId: whId,
          productId: prodId,
          qty: '20.000',
        });
        await seedBalance(txDb, {
          warehouseId: whId,
          productId: prodId,
          physicalQty: isInternalAndBal ? '15.000' : '20.000',
          ledgerQty: isInternalAndBal ? '99.000' : '20.000',
          externalSyncStatus: 'ok',
        });

        await seedMovement(txDb, {
          warehouseId: whId,
          productId: prodId,
          qtyDelta: '-1.000',
          externalQtyBefore: '10.000',
          externalQtyAfter: '9.000',
          occurredAt: new Date('2026-03-01T10:00:00.000Z'),
        });

        if (isGap) {
          await seedMovement(txDb, {
            warehouseId: whId,
            productId: prodId,
            qtyDelta: '-1.000',
            externalQtyBefore: '14.000',
            externalQtyAfter: '13.000',
            occurredAt: new Date('2026-03-01T11:00:00.000Z'),
          });
        } else if (isInternalAndBal) {
          await seedMovement(txDb, {
            warehouseId: whId,
            productId: prodId,
            qtyDelta: '-2.000',
            externalQtyBefore: '9.000',
            externalQtyAfter: '6.000', // expected 7.000 -> internal mismatch
            occurredAt: new Date('2026-03-01T11:00:00.000Z'),
          });
        } else {
          await seedMovement(txDb, {
            warehouseId: whId,
            productId: prodId,
            qtyDelta: '-1.000',
            externalQtyBefore: '9.000',
            externalQtyAfter: '8.000',
            occurredAt: new Date('2026-03-01T11:00:00.000Z'),
          });
        }
      }

      const svc = new CloudShopDocumentNormalizerService({ repository: repo });

      resetQueryCount();
      const res1 = await svc.reconcileLedgerAndMovements();
      const run1Queries = getQueryCount();

      assert.equal(res1.checkedPairs, 30);
      assert.equal(res1.ledgerBalancesUpdated, 10);
      assert.equal(res1.chainDiscrepanciesCreated, 20);
      assert.equal(res1.balanceDiscrepanciesCreated, 10);
      assert.equal(res1.discrepanciesResolved, 0);
      // Old N+1 implementation would issue >120 queries for 30 products; batched implementation uses <=15!
      assert.ok(
        run1Queries <= 15,
        `Expected batched reconciliation to use <= 15 SQL statements for 30 products, got ${run1Queries}`,
      );

      // Idempotent second run: 0 writes, <=10 queries (SAVEPOINT + baseline + step1 + step2 read + step2 open + step3 read + step3 open + RELEASE)
      resetQueryCount();
      const res2 = await svc.reconcileLedgerAndMovements();
      const run2Queries = getQueryCount();

      assert.equal(res2.checkedPairs, 30);
      assert.equal(res2.ledgerBalancesUpdated, 0);
      assert.equal(res2.chainDiscrepanciesCreated, 0);
      assert.equal(res2.balanceDiscrepanciesCreated, 0);
      assert.equal(res2.discrepanciesResolved, 0);
      assert.ok(
        run2Queries <= 10,
        `Expected idempotent re-run to use <= 10 SQL statements, got ${run2Queries}`,
      );
    });
  });
});
