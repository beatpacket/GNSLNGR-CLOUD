import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_CODES } from '../shared/rbac.ts';
import {
  db,
  type DbExecutor,
  isDatabaseConfigured,
} from '../backend/src/infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../backend/src/repositories/audit.repository.ts';
import {
  allocateNextDocumentNumber,
  formatDocumentNumber,
} from '../backend/src/repositories/document-sequences.repository.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  assertDocumentActionPermission,
  assertValidDocumentTransition,
  cancelErpDocumentInTx,
  canTransitionDocumentStatus,
  markErpDocumentPostedInTx,
  resolveIsPreCutoverTestInTx,
  resolveRequiredDocumentPermission,
  returnErpDocumentToDraftInTx,
  submitErpDocumentForReviewInTx,
} from '../backend/src/services/document-lifecycle.service.ts';
import {
  reverseDocumentMovementsInTx,
  reverseErpMovementInTx,
} from '../backend/src/services/stock-reversal.service.ts';

const VALID_UUID_1 = '11111111-1111-4111-8111-111111111111';
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222';
const VALID_UUID_3 = '33333333-3333-4333-8333-333333333333';
const VALID_UUID_4 = '44444444-4444-4444-8444-444444444444';
const VALID_UUID_5 = '55555555-5555-4555-8555-555555555555';

// ---------------------------------------------------------------------------
// 1. Unit & mocked-tx tests (always run, zero DDL prerequisite)
// ---------------------------------------------------------------------------

test('writeAuditLogStrict requires an explicit executor and propagates DB errors without swallowing', async () => {
  await assert.rejects(
    () =>
      writeAuditLogStrict(
        {
          source: 'api',
          action: 'document.posted',
          entityType: 'sale',
          result: 'success',
        },
        undefined as unknown as DbExecutor,
      ),
    /explicit transactional database executor/i,
  );

  const failingTx = {
    insert: () => ({
      values: () => ({
        returning: async () => {
          throw new Error('simulated audit insert failure');
        },
      }),
    }),
  } as unknown as DbExecutor;

  await assert.rejects(
    () =>
      writeAuditLogStrict(
        {
          source: 'api',
          action: 'document.posted',
          entityType: 'sale',
          result: 'success',
        },
        failingTx,
      ),
    /simulated audit insert failure/,
  );

  const okTx = {
    insert: () => ({
      values: () => ({
        returning: async () => [{ id: VALID_UUID_1 }],
      }),
    }),
  } as unknown as DbExecutor;

  const res = await writeAuditLogStrict(
    {
      source: 'api',
      action: 'document.posted',
      entityType: 'sale',
      result: 'success',
    },
    okTx,
  );
  assert.equal(res.id, VALID_UUID_1);
});

test('document lifecycle state machine enforces canonical transitions and blocks invalid jumps', () => {
  assert.equal(canTransitionDocumentStatus('draft', 'pending_review'), true);
  assert.equal(canTransitionDocumentStatus('draft', 'posted'), true);
  assert.equal(canTransitionDocumentStatus('draft', 'cancelled'), true);
  assert.equal(canTransitionDocumentStatus('pending_review', 'draft'), true);
  assert.equal(canTransitionDocumentStatus('pending_review', 'posted'), true);
  assert.equal(canTransitionDocumentStatus('pending_review', 'cancelled'), true);
  assert.equal(canTransitionDocumentStatus('posted', 'cancelled'), true);

  assert.equal(canTransitionDocumentStatus('posted', 'draft'), false);
  assert.equal(canTransitionDocumentStatus('posted', 'pending_review'), false);
  assert.equal(canTransitionDocumentStatus('posted', 'posted'), false);
  assert.equal(canTransitionDocumentStatus('cancelled', 'draft'), false);
  assert.equal(canTransitionDocumentStatus('cancelled', 'posted'), false);

  assert.throws(
    () => assertValidDocumentTransition('posted', 'posted'),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 409 && err.code === 'DOCUMENT_ALREADY_POSTED',
  );
  assert.throws(
    () => assertValidDocumentTransition('cancelled', 'draft'),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'DOCUMENT_ALREADY_CANCELLED',
  );
  assert.throws(
    () => assertValidDocumentTransition('posted', 'draft'),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'INVALID_DOCUMENT_TRANSITION',
  );
});

test('operational RBAC matrix enforces least-privilege permissions per role and document type', () => {
  for (const perm of [
    'products.write',
    'inventory.write',
    'inventory.post',
    'inventory.cancel',
    'purchases.write',
    'purchases.post',
    'purchases.cancel',
    'sales.write',
    'sales.post',
    'sales.cancel',
    'finance.write',
  ] as const) {
    assert.ok(PERMISSION_CODES.includes(perm), `Missing permission ${perm}`);
  }

  assert.equal(
    resolveRequiredDocumentPermission('return', 'cancel', 'customer_return'),
    'sales.cancel',
  );
  assert.equal(
    resolveRequiredDocumentPermission('return', 'cancel', 'supplier_return'),
    'purchases.cancel',
  );

  assert.equal(
    assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.seller, 'sale', 'post'),
    'sales.post',
  );
  assert.throws(
    () => assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.seller, 'sale', 'cancel'),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );
  assert.throws(
    () =>
      assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.seller, 'purchase_receipt', 'write'),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );

  assert.equal(
    assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.warehouse, 'purchase_receipt', 'post'),
    'purchases.post',
  );
  assert.equal(
    assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.warehouse, 'stock_adjustment', 'post'),
    'inventory.post',
  );
  assert.throws(
    () =>
      assertDocumentActionPermission(
        DEFAULT_ROLE_PERMISSIONS.warehouse,
        'purchase_receipt',
        'cancel',
      ),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );
  assert.throws(
    () => assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.warehouse, 'sale', 'write'),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );

  assert.equal(
    assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.manager, 'purchase_receipt', 'cancel'),
    'purchases.cancel',
  );
  assert.equal(
    assertDocumentActionPermission(DEFAULT_ROLE_PERMISSIONS.owner, 'stock_adjustment', 'cancel'),
    'inventory.cancel',
  );

  assert.equal(DEFAULT_ROLE_PERMISSIONS.finance.includes('inventory.read'), false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.finance.includes('inventory.write'), false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.finance.includes('finance.write'), true);
});

test('formatDocumentNumber pads up to 6 digits and expands cleanly past 999999', () => {
  assert.equal(formatDocumentNumber('PR', 1), 'PR-000001');
  assert.equal(formatDocumentNumber('SL', 420), 'SL-000420');
  assert.equal(formatDocumentNumber('SA', 1234567), 'SA-1234567');
});

test('reverseErpMovementInTx guards historical CloudShop rows, reversal rows, duplicates, and concurrent 23505 races', async () => {
  const baseRow = {
    id: VALID_UUID_1,
    warehouse_id: VALID_UUID_2,
    product_id: VALID_UUID_3,
    movement_type: 'purchase_receipt',
    qty_delta: '5.000',
    unit_cost: '100.00',
    cost_source: 'purchase_doc',
    unit_price: null,
    document_type: 'purchase_receipt',
    document_id: VALID_UUID_4,
    document_item_id: VALID_UUID_5,
    source: 'erp',
    is_reversal: false,
    reversal_of_movement_id: null,
    is_pre_cutover_test: true,
  };

  // 1. Historical CloudShop movement rejected
  const cloudshopTx = {
    execute: async () => ({ rows: [{ ...baseRow, source: 'cloudshop' }] }),
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      reverseErpMovementInTx(cloudshopTx, {
        movementId: VALID_UUID_1,
        actorUserId: VALID_UUID_2,
        reason: 'test',
      }),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'HISTORICAL_MOVEMENT_IMMUTABLE',
  );

  // 2. Reversing a reversal rejected
  const reversalRowTx = {
    execute: async () => ({
      rows: [{ ...baseRow, is_reversal: true, reversal_of_movement_id: VALID_UUID_4 }],
    }),
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      reverseErpMovementInTx(reversalRowTx, {
        movementId: VALID_UUID_1,
        actorUserId: VALID_UUID_2,
        reason: 'test',
      }),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 409 && err.code === 'CANNOT_REVERSE_REVERSAL',
  );

  // 3. Already reversed rejected
  let stepDup = 0;
  const dupTx = {
    execute: async () => {
      stepDup += 1;
      if (stepDup === 1) return { rows: [baseRow] };
      return { rows: [{ reversal_of_movement_id: VALID_UUID_1 }] };
    },
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      reverseErpMovementInTx(dupTx, {
        movementId: VALID_UUID_1,
        actorUserId: VALID_UUID_2,
        reason: 'test',
      }),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'MOVEMENT_ALREADY_REVERSED',
  );

  // 4. Concurrent PostgreSQL unique violation 23505 on uq_stock_movements_single_reversal maps to 409
  let stepRace = 0;
  const raceTx = {
    execute: async () => {
      stepRace += 1;
      if (stepRace === 1) return { rows: [baseRow] }; // SELECT FOR UPDATE
      if (stepRace === 2) return { rows: [] }; // existing reversals check
      if (stepRace === 3 || stepRace === 4) return { rows: [] }; // balance upsert & lock
      const pgErr = Object.assign(new Error('duplicate key'), {
        code: '23505',
        constraint: 'uq_stock_movements_single_reversal',
      });
      throw pgErr;
    },
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      reverseErpMovementInTx(raceTx, {
        movementId: VALID_UUID_1,
        actorUserId: VALID_UUID_2,
        reason: 'race test',
      }),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'MOVEMENT_ALREADY_REVERSED',
  );
});

test('cancelErpDocumentInTx enforces RBAC, blocks historical CloudShop docs, and orchestrates movement reversal + strict audit', async () => {
  // 1. Historical CloudShop document rejected even for owner
  const cloudshopDocTx = {
    execute: async () => ({
      rows: [
        {
          id: VALID_UUID_4,
          document_number: 'CS-100',
          status: 'posted',
          source: 'cloudshop',
          return_type: null,
          is_pre_cutover_test: false,
        },
      ],
    }),
  } as unknown as DbExecutor;

  await assert.rejects(
    () =>
      cancelErpDocumentInTx(cloudshopDocTx, {
        docType: 'sale',
        documentId: VALID_UUID_4,
        actorUserId: VALID_UUID_1,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        cancelReason: 'Attempt to cancel historical doc',
      }),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'HISTORICAL_DOCUMENT_IMMUTABLE',
  );

  // 2. Posted ERP purchase_receipt: warehouse gets 403 FORBIDDEN, manager succeeds with reversal + 2 strict audits
  const postedErpHeader = {
    id: VALID_UUID_4,
    document_number: 'PR-000001',
    status: 'posted',
    source: 'erp',
    return_type: null,
    is_pre_cutover_test: true,
  };

  const warehouseTx = {
    execute: async () => ({ rows: [postedErpHeader] }),
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      cancelErpDocumentInTx(warehouseTx, {
        docType: 'purchase_receipt',
        documentId: VALID_UUID_4,
        actorUserId: VALID_UUID_1,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.warehouse,
        cancelReason: 'Unauthorized cancel',
      }),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );

  let execCalls = 0;
  const auditActions: string[] = [];
  const managerTx = {
    execute: async () => {
      execCalls += 1;
      if (execCalls === 1) return { rows: [postedErpHeader] }; // lock document header
      if (execCalls === 2) {
        return {
          rows: [
            {
              id: VALID_UUID_1,
              warehouse_id: VALID_UUID_2,
              product_id: VALID_UUID_3,
              movement_type: 'purchase_receipt',
              qty_delta: '4.000',
              unit_cost: '150.00',
              cost_source: 'purchase_doc',
              unit_price: null,
              document_type: 'purchase_receipt',
              document_id: VALID_UUID_4,
              document_item_id: VALID_UUID_5,
              source: 'erp',
              is_reversal: false,
              reversal_of_movement_id: null,
              is_pre_cutover_test: true,
            },
          ],
        };
      }
      if (execCalls === 3) return { rows: [] }; // existing reversals check
      if (execCalls === 4 || execCalls === 5) return { rows: [] }; // balance upsert & lock
      if (execCalls === 6) return { rows: [{ id: VALID_UUID_5, qty_delta: '-4.000' }] }; // insert reversal
      return { rows: [] }; // update balance + update document status
    },
    insert: () => ({
      values: (val: { action: string }) => {
        auditActions.push(val.action);
        return {
          returning: async () => [{ id: crypto.randomUUID() }],
        };
      },
    }),
  } as unknown as DbExecutor;

  const cancelled = await cancelErpDocumentInTx(managerTx, {
    docType: 'purchase_receipt',
    documentId: VALID_UUID_4,
    actorUserId: VALID_UUID_1,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.manager,
    cancelReason: 'Ошибка приёмки',
  });
  assert.equal(cancelled.newStatus, 'cancelled');
  assert.equal(cancelled.reversals.length, 1);
  assert.equal(cancelled.reversals[0]?.reversalQtyDelta, '-4.000');
  assert.deepEqual(auditActions, ['stock_movement.document_reversed', 'document.cancelled']);

  // 3. Empty movements on reverseDocumentMovementsInTx with allowEmpty = false raises 409
  const emptyMovTx = {
    execute: async () => ({ rows: [] }),
  } as unknown as DbExecutor;
  await assert.rejects(
    () =>
      reverseDocumentMovementsInTx(emptyMovTx, {
        documentType: 'purchase_receipt',
        documentId: VALID_UUID_4,
        actorUserId: VALID_UUID_1,
        reason: 'Missing movements',
      }),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'DOCUMENT_HAS_NO_MOVEMENTS',
  );
});

// ---------------------------------------------------------------------------
// 2. Real PostgreSQL integration tests (strictly rolled back via sentinel)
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
    if (error instanceof TestRollbackSentinel) {
      return;
    }
    throw error;
  }
}

const DB_AVAILABLE = isDatabaseConfigured();

test(
  'PG live integration (0001+): writeAuditLogStrict persists in tx and rolls back accompanying DB write on failure',
  { skip: !DB_AVAILABLE },
  async () => {
    await withRolledBackTx(async (tx) => {
      const isPreCutover = await resolveIsPreCutoverTestInTx(tx);
      assert.equal(typeof isPreCutover, 'boolean');

      // Successful strict audit insert inside rolled-back tx
      const okAudit = await writeAuditLogStrict(
        {
          actorUserId: null,
          source: 'api',
          action: 'stage3a1.strict_audit_ok',
          entityType: 'system_setting',
          result: 'success',
        },
        tx,
      );
      assert.ok(okAudit.id);

      // Failed strict audit insert (invalid actor_user_id FK) rolls back an accompanying DB write inside SAVEPOINT
      const markerKey = `stage3a1_rollback_probe_${crypto.randomUUID().slice(0, 8)}`;
      await tx.execute(sql`SAVEPOINT sp_strict_audit_rollback`);
      let failed = false;
      try {
        await tx.execute(sql`
          INSERT INTO system_settings (key, value, description)
          VALUES (${markerKey}, '"probe"'::jsonb, 'stage3a1 rollback test')
        `);
        await writeAuditLogStrict(
          {
            actorUserId: '00000000-0000-4000-8000-000000000099',
            source: 'api',
            action: 'stage3a1.strict_audit_fail',
            entityType: 'system_setting',
            result: 'success',
          },
          tx,
        );
      } catch {
        failed = true;
        await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_strict_audit_rollback`);
      } finally {
        await tx.execute(sql`RELEASE SAVEPOINT sp_strict_audit_rollback`);
      }
      assert.equal(failed, true);

      const probeRows = normalizeRows<{ key: string }>(
        await tx.execute(sql`SELECT key FROM system_settings WHERE key = ${markerKey}`),
      );
      assert.equal(probeRows.length, 0, 'Accompanying write must be rolled back when strict audit fails');
    });
  },
);

async function loadTestFixtures(tx: DbExecutor): Promise<{
  warehouseId: string;
  productId: string;
  productId2: string;
  actorUserId: string;
  cloudshopMovementId: string | null;
  cloudshopSaleId: string | null;
}> {
  const whRows = normalizeRows<{ id: string }>(
    await tx.execute(sql`SELECT id FROM warehouses ORDER BY is_default DESC, created_at ASC LIMIT 1`),
  );
  const prodRows = normalizeRows<{ id: string }>(
    await tx.execute(sql`SELECT id FROM products ORDER BY created_at ASC LIMIT 2`),
  );
  let userRows = normalizeRows<{ id: string }>(
    await tx.execute(sql`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`),
  );

  assert.ok(whRows[0]?.id, 'Expected at least 1 warehouse in database');
  assert.ok(prodRows[0]?.id && prodRows[1]?.id, 'Expected at least 2 products in database');

  if (!userRows[0]?.id) {
    userRows = normalizeRows<{ id: string }>(
      await tx.execute(sql`
        INSERT INTO users (email, password_hash, full_name, is_active)
        VALUES ('stage3a1-test@example.local', 'not-a-real-hash', 'Stage 3A.1 Test Actor', TRUE)
        RETURNING id
      `),
    );
  }

  const csMovement = normalizeRows<{ id: string }>(
    await tx.execute(sql`SELECT id FROM stock_movements WHERE source = 'cloudshop' LIMIT 1`),
  );
  const csSale = normalizeRows<{ id: string }>(
    await tx.execute(sql`SELECT id FROM sales WHERE source = 'cloudshop' LIMIT 1`),
  );

  return {
    warehouseId: whRows[0].id,
    productId: prodRows[0].id,
    productId2: prodRows[1].id,
    actorUserId: userRows[0].id,
    cloudshopMovementId: csMovement[0]?.id ?? null,
    cloudshopSaleId: csSale[0]?.id ?? null,
  };
}

test(
  'PG live integration (0009): document_sequences, immutability trigger, movement reversal, and posted document cancellation',
  { skip: !DB_AVAILABLE },
  async (t) => {
    const schemaCheck = normalizeRows<{ has_seq: boolean; has_rev_col: boolean }>(
      await db.execute(sql`
        SELECT
          (to_regclass('public.document_sequences') IS NOT NULL) AS has_seq,
          EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'stock_movements' AND column_name = 'is_reversal'
          ) AS has_rev_col
      `),
    )[0];

    if (!schemaCheck?.has_seq || !schemaCheck?.has_rev_col) {
      t.skip(
        'Migration 0009_stage3a1_operational_core.sql is not yet applied to target DB (requires SQL_ADMIN_USER)',
      );
      return;
    }

    await withRolledBackTx(async (tx) => {
      const fx = await loadTestFixtures(tx);

      const seq1 = await allocateNextDocumentNumber(tx, 'purchase_receipt');
      const seq2 = await allocateNextDocumentNumber(tx, 'purchase_receipt');
      assert.equal(seq1.prefix, 'PR');
      assert.equal(seq2.sequenceNumber, seq1.sequenceNumber + 1);
      assert.equal(seq2.documentNumber, formatDocumentNumber('PR', seq2.sequenceNumber));

      await tx.execute(sql`
        INSERT INTO inventory_balances (warehouse_id, product_id, physical_qty, ledger_qty, reserved_qty, pending_external_outflow_qty, external_sync_status)
        VALUES (${fx.warehouseId}::uuid, ${fx.productId}::uuid, 0, 0, 0, 0, 'ok')
        ON CONFLICT (warehouse_id, product_id) DO NOTHING
      `);
      const initialBal1 = normalizeRows<{ physical_qty: string; ledger_qty: string }>(
        await tx.execute(sql`
          SELECT physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
          FROM inventory_balances
          WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId}::uuid
        `),
      )[0];

      const adjNum = (await allocateNextDocumentNumber(tx, 'stock_adjustment')).documentNumber;
      const adjRow = normalizeRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO stock_adjustments (
            document_number, warehouse_id, adjustment_kind, status, occurred_at, posted_at,
            source, created_by_user_id, posted_by_user_id, is_pre_cutover_test
          )
          VALUES (
            ${adjNum}, ${fx.warehouseId}::uuid, 'surplus', 'posted', now(), now(),
            'erp', ${fx.actorUserId}::uuid, ${fx.actorUserId}::uuid, TRUE
          )
          RETURNING id
        `),
      )[0];
      const fakeDocItemId = crypto.randomUUID();
      const origMovement = normalizeRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO stock_movements (
            warehouse_id, product_id, movement_type, qty_delta, unit_cost, cost_source,
            occurred_at, document_type, document_id, document_item_id, source,
            is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            ${fx.warehouseId}::uuid, ${fx.productId}::uuid, 'adjustment', 5.250, 120.50, 'erp_calculated',
            now(), 'stock_adjustment', ${adjRow.id}::uuid, ${fakeDocItemId}::uuid, 'erp',
            TRUE, ${fx.actorUserId}::uuid
          )
          RETURNING id
        `),
      )[0];

      await tx.execute(sql`
        UPDATE inventory_balances
        SET physical_qty = physical_qty + 5.250, ledger_qty = ledger_qty + 5.250
        WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId}::uuid
      `);

      // Immutability trigger blocks UPDATE on stock_movements
      await tx.execute(sql`SAVEPOINT sp_immutable_update`);
      let updateBlocked = false;
      try {
        await tx.execute(
          sql`UPDATE stock_movements SET qty_delta = 1.000 WHERE id = ${origMovement.id}::uuid`,
        );
      } catch {
        updateBlocked = true;
        await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_immutable_update`);
      } finally {
        await tx.execute(sql`RELEASE SAVEPOINT sp_immutable_update`);
      }
      assert.equal(updateBlocked, true);

      const reversed = await reverseErpMovementInTx(tx, {
        movementId: origMovement.id,
        actorUserId: fx.actorUserId,
        reason: 'Ошибка оприходования в тесте Stage 3A.1',
      });
      assert.equal(reversed.originalMovementId, origMovement.id);
      assert.equal(reversed.originalQtyDelta, '5.250');
      assert.equal(reversed.reversalQtyDelta, '-5.250');
      assert.ok(reversed.auditLogId);

      const afterRevBal1 = normalizeRows<{ physical_qty: string; ledger_qty: string }>(
        await tx.execute(sql`
          SELECT physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
          FROM inventory_balances
          WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId}::uuid
        `),
      )[0];
      assert.equal(afterRevBal1.physical_qty, initialBal1.physical_qty);
      assert.equal(afterRevBal1.ledger_qty, initialBal1.ledger_qty);

      await assert.rejects(
        () =>
          reverseErpMovementInTx(tx, {
            movementId: origMovement.id,
            actorUserId: fx.actorUserId,
            reason: 'Повторное сторнирование',
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 409 &&
          err.code === 'MOVEMENT_ALREADY_REVERSED',
      );

      if (fx.cloudshopMovementId) {
        await assert.rejects(
          () =>
            reverseErpMovementInTx(tx, {
              movementId: fx.cloudshopMovementId!,
              actorUserId: fx.actorUserId,
              reason: 'Попытка сторнировать историческое движение CloudShop',
            }),
          (err: unknown) =>
            err instanceof AppError &&
            err.statusCode === 409 &&
            err.code === 'HISTORICAL_MOVEMENT_IMMUTABLE',
        );
      }

      // Full Document Lifecycle + Posted Document Cancellation
      await tx.execute(sql`
        INSERT INTO inventory_balances (warehouse_id, product_id, physical_qty, ledger_qty, reserved_qty, pending_external_outflow_qty, external_sync_status)
        VALUES (${fx.warehouseId}::uuid, ${fx.productId2}::uuid, 0, 0, 0, 0, 'ok')
        ON CONFLICT (warehouse_id, product_id) DO NOTHING
      `);
      const initialBal2 = normalizeRows<{ physical_qty: string; ledger_qty: string }>(
        await tx.execute(sql`
          SELECT physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
          FROM inventory_balances
          WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId2}::uuid
        `),
      )[0];

      const prNum = (await allocateNextDocumentNumber(tx, 'purchase_receipt')).documentNumber;
      const prRow = normalizeRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO purchase_receipts (
            receipt_number, warehouse_id, status, received_at,
            subtotal_amount, discount_amount, extra_costs_amount, total_amount,
            source, created_by_user_id, is_pre_cutover_test
          )
          VALUES (
            ${prNum}, ${fx.warehouseId}::uuid, 'draft', now(),
            1000.00, 0.00, 0.00, 1000.00,
            'erp', ${fx.actorUserId}::uuid, TRUE
          )
          RETURNING id
        `),
      )[0];

      const submitted = await submitErpDocumentForReviewInTx(tx, {
        docType: 'purchase_receipt',
        documentId: prRow.id,
        actorUserId: fx.actorUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.warehouse,
      });
      assert.equal(submitted.newStatus, 'pending_review');

      const returnedDraft = await returnErpDocumentToDraftInTx(tx, {
        docType: 'purchase_receipt',
        documentId: prRow.id,
        actorUserId: fx.actorUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.warehouse,
      });
      assert.equal(returnedDraft.newStatus, 'draft');

      const prItem1 = crypto.randomUUID();
      const prItem2 = crypto.randomUUID();
      await tx.execute(sql`
        INSERT INTO stock_movements (
          warehouse_id, product_id, movement_type, qty_delta, unit_cost, cost_source,
          occurred_at, document_type, document_id, document_item_id, source,
          is_pre_cutover_test, created_by_user_id
        )
        VALUES
          (${fx.warehouseId}::uuid, ${fx.productId}::uuid, 'purchase_receipt', 3.000, 100.00, 'purchase_doc', now(), 'purchase_receipt', ${prRow.id}::uuid, ${prItem1}::uuid, 'erp', TRUE, ${fx.actorUserId}::uuid),
          (${fx.warehouseId}::uuid, ${fx.productId2}::uuid, 'purchase_receipt', 7.500, 200.00, 'purchase_doc', now(), 'purchase_receipt', ${prRow.id}::uuid, ${prItem2}::uuid, 'erp', TRUE, ${fx.actorUserId}::uuid)
      `);
      await tx.execute(sql`
        UPDATE inventory_balances SET physical_qty = physical_qty + 3.000, ledger_qty = ledger_qty + 3.000
        WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId}::uuid
      `);
      await tx.execute(sql`
        UPDATE inventory_balances SET physical_qty = physical_qty + 7.500, ledger_qty = ledger_qty + 7.500
        WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId2}::uuid
      `);

      const posted = await markErpDocumentPostedInTx(tx, {
        docType: 'purchase_receipt',
        documentId: prRow.id,
        actorUserId: fx.actorUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.warehouse,
      });
      assert.equal(posted.newStatus, 'posted');

      const cancelled = await cancelErpDocumentInTx(tx, {
        docType: 'purchase_receipt',
        documentId: prRow.id,
        actorUserId: fx.actorUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.manager,
        cancelReason: 'Поставщик отгрузил неверный артикул',
      });
      assert.equal(cancelled.newStatus, 'cancelled');
      assert.equal(cancelled.reversals.length, 2);

      const finalBal1 = normalizeRows<{ physical_qty: string; ledger_qty: string }>(
        await tx.execute(sql`
          SELECT physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
          FROM inventory_balances
          WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId}::uuid
        `),
      )[0];
      const finalBal2 = normalizeRows<{ physical_qty: string; ledger_qty: string }>(
        await tx.execute(sql`
          SELECT physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
          FROM inventory_balances
          WHERE warehouse_id = ${fx.warehouseId}::uuid AND product_id = ${fx.productId2}::uuid
        `),
      )[0];
      assert.equal(finalBal1.physical_qty, initialBal1.physical_qty);
      assert.equal(finalBal1.ledger_qty, initialBal1.ledger_qty);
      assert.equal(finalBal2.physical_qty, initialBal2.physical_qty);
      assert.equal(finalBal2.ledger_qty, initialBal2.ledger_qty);

      if (fx.cloudshopSaleId) {
        await assert.rejects(
          () =>
            cancelErpDocumentInTx(tx, {
              docType: 'sale',
              documentId: fx.cloudshopSaleId!,
              actorUserId: fx.actorUserId,
              userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
              cancelReason: 'Попытка отмены исторического документа CloudShop',
            }),
          (err: unknown) =>
            err instanceof AppError &&
            err.statusCode === 409 &&
            err.code === 'HISTORICAL_DOCUMENT_IMMUTABLE',
        );
      }
    });
  },
);
