import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { DEFAULT_ROLE_PERMISSIONS } from '../shared/rbac.ts';
import {
  db,
  type DbExecutor,
  isDatabaseConfigured,
} from '../backend/src/infrastructure/database/pool.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  classifyCostCompleteness,
  computeWeightedUnitCostCents,
  consumeFifoCostLayersInTx,
  createCostLayerAndSettleDeficitsInTx,
  formatScaledDecimal,
  multiplyQtyByUnitCostCents,
  parseScaledDecimal,
  reverseOutflowCostAllocationsInTx,
  voidInboundCostLayerInTx,
} from '../backend/src/services/fifo-cost.service.ts';
import {
  cleanupPreCutoverTestDataInTx,
  PRE_CUTOVER_CLEANUP_CONFIRMATION,
} from '../backend/src/services/pre-cutover-cleanup.service.ts';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const UUID_5 = '55555555-5555-4555-8555-555555555555';
const UUID_6 = '66666666-6666-4666-8666-666666666666';

// ---------------------------------------------------------------------------
// 1. Unit & mocked-tx tests (always run, zero DDL prerequisite)
// ---------------------------------------------------------------------------

test('fixed-point decimal arithmetic calculates exact FIFO costs without floating-point drift', () => {
  assert.equal(parseScaledDecimal('5.250', 3, 'qty'), 5250n);
  assert.equal(parseScaledDecimal('10', 3, 'qty'), 10000n);
  assert.equal(formatScaledDecimal(5250n, 3), '5.250');

  assert.equal(parseScaledDecimal('120.50', 2, 'cost'), 12050n);
  assert.equal(formatScaledDecimal(12050n, 2), '120.50');

  // 2.500 units * 100.33 RUB = 250.825 -> half-up 250.83 RUB (25083 cents)
  const total = multiplyQtyByUnitCostCents(2500n, 10033n);
  assert.equal(total, 25083n);
  assert.equal(formatScaledDecimal(total, 2), '250.83');

  // Weighted unit cost: (2 * 100 + 3 * 200) / 5 = 800 / 5 = 160.00
  const weighted = computeWeightedUnitCostCents(80000n, 5000n);
  assert.equal(formatScaledDecimal(weighted, 2), '160.00');

  assert.equal(classifyCostCompleteness(5000n, 5000n), 'full');
  assert.equal(classifyCostCompleteness(5000n, 2000n), 'partial');
  assert.equal(classifyCostCompleteness(5000n, 0n), 'missing');

  // Rejects excessive precision
  assert.throws(
    () => parseScaledDecimal('1.2345', 3, 'qty'),
    (err: unknown) => err instanceof AppError && err.statusCode === 400,
  );
});

test('consumeFifoCostLayersInTx consumes multiple layers FIFO and enqueues BR-022 shortage when stock is insufficient', async () => {
  // Scenario A: 2 open layers (2.000 @ 100.00, 3.000 @ 200.00), request 7.000 -> partial + 2.000 BR-022 shortage
  let step = 0;
  const partialTx = {
    execute: async () => {
      step += 1;
      if (step === 1) {
        return {
          rows: [
            { id: UUID_5, remaining_qty: '2.000', unit_cost: '100.00' },
            { id: UUID_6, remaining_qty: '3.000', unit_cost: '200.00' },
          ],
        };
      }
      if (step === 3 || step === 5) return { rows: [{ id: crypto.randomUUID() }] }; // allocation insert
      if (step === 6) return { rows: [{ id: UUID_4 }] }; // BR-022 queue insert
      return { rows: [] };
    },
  } as unknown as DbExecutor;

  const partialRes = await consumeFifoCostLayersInTx(partialTx, {
    warehouseId: UUID_1,
    productId: UUID_2,
    outflowMovementId: UUID_3,
    documentType: 'sale',
    documentId: UUID_4,
    occurredAt: new Date('2026-12-20T10:00:00Z'),
    qty: '7.000',
    isPreCutoverTest: true,
  });

  assert.equal(partialRes.requestedQty, '7.000');
  assert.equal(partialRes.allocatedQty, '5.000');
  assert.equal(partialRes.shortageQty, '2.000');
  assert.equal(partialRes.totalAllocatedCost, '800.00');
  assert.equal(partialRes.weightedUnitCost, '160.00');
  assert.equal(partialRes.costCompleteness, 'partial');
  assert.equal(partialRes.allocations.length, 2);
  assert.equal(partialRes.negativeQueueEntryId, UUID_4);

  // Scenario B: 0 open layers -> missing completeness + full qty queued in BR-022 (never blocks retail POS!)
  let emptyStep = 0;
  const emptyTx = {
    execute: async () => {
      emptyStep += 1;
      if (emptyStep === 1) return { rows: [] };
      return { rows: [{ id: UUID_5 }] };
    },
  } as unknown as DbExecutor;

  const missingRes = await consumeFifoCostLayersInTx(emptyTx, {
    warehouseId: UUID_1,
    productId: UUID_2,
    outflowMovementId: UUID_3,
    documentType: 'sale',
    documentId: UUID_4,
    occurredAt: new Date('2026-12-20T10:05:00Z'),
    qty: '3.500',
    isPreCutoverTest: true,
  });

  assert.equal(missingRes.allocatedQty, '0.000');
  assert.equal(missingRes.shortageQty, '3.500');
  assert.equal(missingRes.totalAllocatedCost, '0.00');
  assert.equal(missingRes.weightedUnitCost, null);
  assert.equal(missingRes.costCompleteness, 'missing');
  assert.equal(missingRes.negativeQueueEntryId, UUID_5);
});

test('createCostLayerAndSettleDeficitsInTx settles open BR-022 queue FIFO and writes strict audit', async () => {
  // Incoming batch: 5.000 @ 150.00
  // Open deficits: #1 needs 3.000 (settled), #2 needs 4.000 (partially_settled by 2.000) -> layer closed (0.000 remaining)
  let step = 0;
  const auditActions: string[] = [];
  const tx = {
    execute: async () => {
      step += 1;
      if (step === 1) return { rows: [{ id: UUID_5 }] }; // layer insert
      if (step === 2) {
        return {
          rows: [
            {
              id: UUID_1,
              outflow_movement_id: UUID_2,
              shortage_qty: '3.000',
              settled_qty: '0.000',
              is_pre_cutover_test: true,
            },
            {
              id: UUID_3,
              outflow_movement_id: UUID_4,
              shortage_qty: '4.000',
              settled_qty: '0.000',
              is_pre_cutover_test: true,
            },
          ],
        };
      }
      if (step === 3 || step === 5) return { rows: [{ id: crypto.randomUUID() }] }; // allocation inserts
      return { rows: [] };
    },
    insert: () => ({
      values: (val: { action: string }) => {
        auditActions.push(val.action);
        return { returning: async () => [{ id: UUID_6 }] };
      },
    }),
  } as unknown as DbExecutor;

  const result = await createCostLayerAndSettleDeficitsInTx(tx, {
    warehouseId: UUID_1,
    productId: UUID_2,
    sourceMovementId: UUID_3,
    documentType: 'purchase_receipt',
    documentId: UUID_4,
    layerKind: 'purchase_receipt',
    receivedAt: new Date('2026-12-20T11:00:00Z'),
    qty: '5.000',
    unitCost: '150.00',
    isPreCutoverTest: true,
    actorUserId: UUID_1,
  });

  assert.equal(result.layerId, UUID_5);
  assert.equal(result.remainingQty, '0.000');
  assert.equal(result.isClosed, true);
  assert.equal(result.settledDeficits.length, 2);
  assert.equal(result.settledDeficits[0]?.settledQty, '3.000');
  assert.equal(result.settledDeficits[0]?.newStatus, 'settled');
  assert.equal(result.settledDeficits[0]?.totalCost, '450.00');
  assert.equal(result.settledDeficits[1]?.settledQty, '2.000');
  assert.equal(result.settledDeficits[1]?.newStatus, 'partially_settled');
  assert.equal(result.settledDeficits[1]?.totalCost, '300.00');
  assert.equal(result.settlementAuditLogId, UUID_6);
  assert.deepEqual(auditActions, ['fifo.negative_stock_settled']);
});

test('voidInboundCostLayerInTx blocks voiding partially consumed layers and allows unconsumed layers', async () => {
  const consumedTx = {
    execute: async () => ({
      rows: [{ id: UUID_5, original_qty: '10.000', remaining_qty: '4.000', is_voided: false }],
    }),
  } as unknown as DbExecutor;

  await assert.rejects(
    () => voidInboundCostLayerInTx(consumedTx, { sourceMovementId: UUID_1 }),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'COST_LAYER_ALREADY_CONSUMED',
  );

  let step = 0;
  const untouchedTx = {
    execute: async () => {
      step += 1;
      if (step === 1) {
        return {
          rows: [{ id: UUID_5, original_qty: '10.000', remaining_qty: '10.000', is_voided: false }],
        };
      }
      return { rows: [] };
    },
  } as unknown as DbExecutor;

  const voided = await voidInboundCostLayerInTx(untouchedTx, { sourceMovementId: UUID_1 });
  assert.deepEqual(voided, { layerId: UUID_5, voidedQty: '10.000' });
});

test('reverseOutflowCostAllocationsInTx cancels queue entry and restores originating layers', async () => {
  let step = 0;
  const tx = {
    execute: async () => {
      step += 1;
      if (step === 1) return { rows: [{ id: UUID_6 }] }; // cancelled queue row
      if (step === 2) {
        return {
          rows: [
            { id: UUID_3, cost_layer_id: UUID_4, allocated_qty: '2.500' },
            { id: UUID_5, cost_layer_id: UUID_4, allocated_qty: '1.500' },
          ],
        };
      }
      return { rows: [] };
    },
  } as unknown as DbExecutor;

  const res = await reverseOutflowCostAllocationsInTx(tx, {
    originalOutflowMovementId: UUID_1,
    reversalMovementId: UUID_2,
  });

  assert.equal(res.reversedAllocationsCount, 2);
  assert.equal(res.restoredQty, '4.000');
  assert.equal(res.cancelledQueueEntryId, UUID_6);
});

test('cleanupPreCutoverTestDataInTx enforces RBAC, erp_master lockout, confirmation phrase, dry-run, and strict audit', async () => {
  const noopTx = { execute: async () => ({ rows: [] }) } as unknown as DbExecutor;

  // 1. Manager lacks settings.manage -> 403 FORBIDDEN
  await assert.rejects(
    () =>
      cleanupPreCutoverTestDataInTx(noopTx, {
        actorUserId: UUID_1,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.manager,
        dryRun: true,
      }),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );

  // 2. Permanently blocked in erp_master production mode -> 409 CUTOVER_ALREADY_ACTIVE
  const masterModeTx = {
    execute: async () => ({ rows: [{ value: 'erp_master' }] }),
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      cleanupPreCutoverTestDataInTx(masterModeTx, {
        actorUserId: UUID_1,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: true,
      }),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 409 && err.code === 'CUTOVER_ALREADY_ACTIVE',
  );

  // 3. Dry-run returns preview counts without deleting or writing audit
  let dryStep = 0;
  const dryTx = {
    execute: async () => {
      dryStep += 1;
      if (dryStep === 1) return { rows: [{ value: 'cloudshop_transition' }] };
      return {
        rows: [
          {
            cost_allocations: 2,
            neg_queue: 1,
            cost_layers: 3,
            stock_movements: 4,
            returns_cnt: 0,
            sales_cnt: 1,
            receipts_cnt: 2,
            adjustments_cnt: 1,
            affected_balance_pairs: 2,
          },
        ],
      };
    },
  } as unknown as DbExecutor;

  const preview = await cleanupPreCutoverTestDataInTx(dryTx, {
    actorUserId: UUID_1,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
    dryRun: true,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.auditLogId, null);
  assert.equal(preview.counts.stockMovements, 4);
  assert.equal(preview.counts.purchaseReceipts, 2);

  // 4. Live execution rejects wrong confirmation phrase
  let badPhraseStep = 0;
  const badPhraseTx = {
    execute: async () => {
      badPhraseStep += 1;
      if (badPhraseStep === 1) return { rows: [{ value: 'cloudshop_transition' }] };
      return { rows: [{}] };
    },
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      cleanupPreCutoverTestDataInTx(badPhraseTx, {
        actorUserId: UUID_1,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: false,
        confirmationPhrase: 'WRONG',
      }),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 400 &&
      err.code === 'INVALID_CONFIRMATION_PHRASE',
  );

  // 5. Live execution with exact confirmation phrase reverses balances, deletes tagged rows, writes strict audit
  let execStep = 0;
  const auditActions: string[] = [];
  const execTx = {
    execute: async () => {
      execStep += 1;
      if (execStep === 1) return { rows: [{ value: 'cloudshop_transition' }] };
      if (execStep === 2) {
        return {
          rows: [
            {
              cost_allocations: 1,
              neg_queue: 0,
              cost_layers: 1,
              stock_movements: 2,
              returns_cnt: 0,
              sales_cnt: 1,
              receipts_cnt: 1,
              adjustments_cnt: 0,
              affected_balance_pairs: 1,
            },
          ],
        };
      }
      if (execStep === 3) {
        return { rows: [{ warehouse_id: UUID_1, product_id: UUID_2, net_qty_delta: '5.000' }] };
      }
      return { rows: [] };
    },
    insert: () => ({
      values: (val: { action: string }) => {
        auditActions.push(val.action);
        return { returning: async () => [{ id: UUID_6 }] };
      },
    }),
  } as unknown as DbExecutor;

  const cleaned = await cleanupPreCutoverTestDataInTx(execTx, {
    actorUserId: UUID_1,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
    dryRun: false,
    confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
  });
  assert.equal(cleaned.dryRun, false);
  assert.equal(cleaned.auditLogId, UUID_6);
  assert.deepEqual(auditActions, ['system.pre_cutover_test_data_cleaned']);
});

// ---------------------------------------------------------------------------
// 2. Real PostgreSQL integration test (0009 + 0010 gated, strictly rolled back)
// ---------------------------------------------------------------------------

class TestRollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_TEST_TRANSACTION');
  }
}

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

async function withRolledBackTx(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await fn(tx);
      throw new TestRollbackSentinel();
    });
  } catch (error) {
    if (error instanceof TestRollbackSentinel) return;
    throw error;
  }
}

const DB_AVAILABLE = isDatabaseConfigured();

test(
  'PG live integration (0009+0010): FIFO layers, BR-022 deficit settlement, reversal restore, and pre-cutover cleanup',
  { skip: !DB_AVAILABLE },
  async (t) => {
    const schemaCheck = normalizeRows<{ ready: boolean }>(
      await db.execute(sql`
        SELECT (
          to_regclass('public.inventory_cost_layers') IS NOT NULL
          AND to_regclass('public.inventory_cost_allocations') IS NOT NULL
          AND to_regclass('public.inventory_negative_stock_queue') IS NOT NULL
          AND to_regclass('public.document_sequences') IS NOT NULL
        ) AS ready
      `),
    )[0];

    if (!schemaCheck?.ready) {
      t.skip(
        'Migrations 0009+0010 are not yet applied to target DB (requires SQL_ADMIN_USER)',
      );
      return;
    }

    await withRolledBackTx(async (tx) => {
      const wh = normalizeRows<{ id: string }>(
        await tx.execute(sql`SELECT id FROM warehouses ORDER BY is_default DESC, created_at ASC LIMIT 1`),
      )[0];
      const prod = normalizeRows<{ id: string }>(
        await tx.execute(sql`SELECT id FROM products ORDER BY created_at ASC LIMIT 1`),
      )[0];
      let usr = normalizeRows<{ id: string }>(
        await tx.execute(sql`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`),
      )[0];
      if (!usr) {
        usr = normalizeRows<{ id: string }>(
          await tx.execute(sql`
            INSERT INTO users (email, password_hash, full_name, is_active)
            VALUES ('stage3a2-test@example.local', 'not-a-real-hash', 'Stage 3A.2 Test', TRUE)
            RETURNING id
          `),
        )[0];
      }

      // Capture baseline CloudShop counts & product balance
      const csCountBefore = normalizeRows<{ cnt: string }>(
        await tx.execute(sql`SELECT count(*)::text AS cnt FROM stock_movements WHERE source = 'cloudshop'`),
      )[0];

      await tx.execute(sql`
        INSERT INTO inventory_balances (warehouse_id, product_id, physical_qty, ledger_qty, reserved_qty, pending_external_outflow_qty, external_sync_status)
        VALUES (${wh.id}::uuid, ${prod.id}::uuid, 0, 0, 0, 0, 'ok')
        ON CONFLICT (warehouse_id, product_id) DO NOTHING
      `);
      const balBefore = normalizeRows<{ physical_qty: string; ledger_qty: string }>(
        await tx.execute(sql`
          SELECT physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
          FROM inventory_balances
          WHERE warehouse_id = ${wh.id}::uuid AND product_id = ${prod.id}::uuid
        `),
      )[0];

      // 1. Sell 4.000 with zero FIFO layers -> BR-022 queues 4.000 shortage
      const saleRow = normalizeRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO sales (sale_number, channel, warehouse_id, status, sold_at, posted_at, subtotal_amount, discount_amount, total_amount, source, actor_user_id, posted_by_user_id, is_pre_cutover_test)
          VALUES ('SL-TEST-001', 'retail_pos', ${wh.id}::uuid, 'posted', now(), now(), 1200.00, 0, 1200.00, 'erp', ${usr.id}::uuid, ${usr.id}::uuid, TRUE)
          RETURNING id
        `),
      )[0];
      const saleMov = normalizeRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO stock_movements (warehouse_id, product_id, movement_type, qty_delta, occurred_at, document_type, document_id, source, is_pre_cutover_test, created_by_user_id)
          VALUES (${wh.id}::uuid, ${prod.id}::uuid, 'sale', -4.000, now(), 'sale', ${saleRow.id}::uuid, 'erp', TRUE, ${usr.id}::uuid)
          RETURNING id
        `),
      )[0];
      await tx.execute(sql`
        UPDATE inventory_balances SET physical_qty = physical_qty - 4.000, ledger_qty = ledger_qty - 4.000
        WHERE warehouse_id = ${wh.id}::uuid AND product_id = ${prod.id}::uuid
      `);

      const consumeRes = await consumeFifoCostLayersInTx(tx, {
        warehouseId: wh.id,
        productId: prod.id,
        outflowMovementId: saleMov.id,
        documentType: 'sale',
        documentId: saleRow.id,
        occurredAt: new Date(),
        qty: '4.000',
        isPreCutoverTest: true,
      });
      assert.equal(consumeRes.costCompleteness, 'missing');
      assert.equal(consumeRes.shortageQty, '4.000');
      assert.ok(consumeRes.negativeQueueEntryId);

      // 2. Receive 6.000 @ 180.00 -> automatically settles 4.000 deficit, leaves 2.000 open in FIFO layer
      const prRow = normalizeRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO purchase_receipts (receipt_number, warehouse_id, status, received_at, posted_at, subtotal_amount, discount_amount, extra_costs_amount, total_amount, source, created_by_user_id, posted_by_user_id, is_pre_cutover_test)
          VALUES ('PR-TEST-001', ${wh.id}::uuid, 'posted', now(), now(), 1080.00, 0, 0, 1080.00, 'erp', ${usr.id}::uuid, ${usr.id}::uuid, TRUE)
          RETURNING id
        `),
      )[0];
      const prMov = normalizeRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO stock_movements (warehouse_id, product_id, movement_type, qty_delta, unit_cost, cost_source, occurred_at, document_type, document_id, source, is_pre_cutover_test, created_by_user_id)
          VALUES (${wh.id}::uuid, ${prod.id}::uuid, 'purchase_receipt', 6.000, 180.00, 'purchase_doc', now(), 'purchase_receipt', ${prRow.id}::uuid, 'erp', TRUE, ${usr.id}::uuid)
          RETURNING id
        `),
      )[0];
      await tx.execute(sql`
        UPDATE inventory_balances SET physical_qty = physical_qty + 6.000, ledger_qty = ledger_qty + 6.000
        WHERE warehouse_id = ${wh.id}::uuid AND product_id = ${prod.id}::uuid
      `);

      const layerRes = await createCostLayerAndSettleDeficitsInTx(tx, {
        warehouseId: wh.id,
        productId: prod.id,
        sourceMovementId: prMov.id,
        documentType: 'purchase_receipt',
        documentId: prRow.id,
        layerKind: 'purchase_receipt',
        receivedAt: new Date(),
        qty: '6.000',
        unitCost: '180.00',
        isPreCutoverTest: true,
        actorUserId: usr.id,
      });
      assert.equal(layerRes.settledDeficits.length, 1);
      assert.equal(layerRes.settledDeficits[0]?.newStatus, 'settled');
      assert.equal(layerRes.remainingQty, '2.000');
      assert.ok(layerRes.settlementAuditLogId);

      // 3. Pre-cutover cleanup removes all tagged ERP test rows, restores balance to baseline, leaves CloudShop untouched
      const cleaned = await cleanupPreCutoverTestDataInTx(tx, {
        actorUserId: usr.id,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: false,
        confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
      });
      assert.equal(cleaned.dryRun, false);
      assert.ok(cleaned.counts.stockMovements >= 2);
      assert.ok(cleaned.auditLogId);

      const balAfter = normalizeRows<{ physical_qty: string; ledger_qty: string }>(
        await tx.execute(sql`
          SELECT physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
          FROM inventory_balances
          WHERE warehouse_id = ${wh.id}::uuid AND product_id = ${prod.id}::uuid
        `),
      )[0];
      assert.equal(balAfter.physical_qty, balBefore.physical_qty);
      assert.equal(balAfter.ledger_qty, balBefore.ledger_qty);

      const csCountAfter = normalizeRows<{ cnt: string }>(
        await tx.execute(sql`SELECT count(*)::text AS cnt FROM stock_movements WHERE source = 'cloudshop'`),
      )[0];
      assert.equal(csCountAfter.cnt, csCountBefore.cnt);
    });
  },
);
