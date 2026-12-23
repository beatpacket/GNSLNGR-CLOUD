import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_CODES,
  type PermissionCode,
} from '../shared/rbac.ts';
import {
  pool,
  withTransaction,
} from '../backend/src/infrastructure/database/pool.ts';
import {
  consumeFifoCostLayersInTx,
  createCostLayerAndSettleDeficitsInTx,
  reverseOutflowCostAllocationsInTx,
  voidInboundCostLayersByMovementInTx,
} from '../backend/src/services/fifo-cost.service.ts';
import {
  assertExpectedDocumentVersion,
  cancelErpDocumentInTx,
  markErpDocumentPostedInTx,
  resolveIsPreCutoverTestInTx,
  returnErpDocumentToDraftInTx,
  submitErpDocumentForReviewInTx,
} from '../backend/src/services/document-lifecycle.service.ts';
import {
  PRE_CUTOVER_CLEANUP_CONFIRMATION,
  cleanupPreCutoverTestData,
} from '../backend/src/services/pre-cutover-cleanup.service.ts';
import {
  getCustomerDetailByIdRepo,
  getCustomersSummaryRepo,
  listCustomersRepo,
} from '../backend/src/repositories/customers.repository.ts';
import { getLatestPublishedCalcRun } from '../backend/src/repositories/analytics.repository.ts';
import { loadDualMarginInputsForWindow } from '../backend/src/repositories/analytics-stage2b44.repository.ts';
import {
  queryMethodologyStatus,
  queryProductBreakdownData,
  queryReconciliationReport,
} from '../backend/src/repositories/analytics-stage2b47.repository.ts';
import { AppError } from '../backend/src/services/auth.service.ts';

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

async function isMigration0014Applied(): Promise<boolean> {
  try {
    const res = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM schema_migrations WHERE filename = '0014_stage4a_sales_returns_customers.sql'
       ) AS exists`,
    );
    return Boolean(res.rows[0]?.exists);
  } catch {
    return false;
  }
}

test('Stage 4A.1 RBAC shared matrix enforces Decisions E.1, E.2, and E.3', () => {
  assert.ok(PERMISSION_CODES.includes('customers.write'));
  assert.ok(PERMISSION_CODES.includes('sales.price_override'));
  assert.ok(PERMISSION_CODES.includes('sales.return_without_sale'));

  // E.3 (3A): customers.write -> owner, admin, manager, seller
  for (const role of ['owner', 'admin', 'manager', 'seller'] as const) {
    assert.ok(
      DEFAULT_ROLE_PERMISSIONS[role].includes('customers.write'),
      `role ${role} must have customers.write`,
    );
  }
  for (const role of ['warehouse', 'finance'] as const) {
    assert.ok(
      !DEFAULT_ROLE_PERMISSIONS[role].includes('customers.write'),
      `role ${role} must NOT have customers.write`,
    );
  }

  // E.1 (1A) & E.2 (2A): sales.price_override + sales.return_without_sale -> owner, admin, manager
  for (const perm of ['sales.price_override', 'sales.return_without_sale'] as const) {
    for (const role of ['owner', 'admin', 'manager'] as const) {
      assert.ok(DEFAULT_ROLE_PERMISSIONS[role].includes(perm), `role ${role} must have ${perm}`);
    }
    for (const role of ['seller', 'warehouse', 'finance'] as const) {
      assert.ok(!DEFAULT_ROLE_PERMISSIONS[role].includes(perm), `role ${role} must NOT have ${perm}`);
    }
  }
});

test('assertExpectedDocumentVersion throws 409 DOCUMENT_VERSION_CONFLICT on mismatch', () => {
  assert.doesNotThrow(() => assertExpectedDocumentVersion(3, undefined, 'sale', 'doc-1'));
  assert.doesNotThrow(() => assertExpectedDocumentVersion(3, 3, 'sale', 'doc-1'));
  assert.throws(
    () => assertExpectedDocumentVersion(3, 2, 'sale', 'doc-1'),
    (err: unknown) =>
      err instanceof AppError &&
      err.statusCode === 409 &&
      err.code === 'DOCUMENT_VERSION_CONFLICT',
  );
});

test('PG live integration (0014): Stage 4A.1 schema, RBAC, FIFO 5.1/5.2, lifecycle versioning, KPIs, 5A analytics isolation, and cleanup', async (t) => {
  const ready = await isMigration0014Applied();
  if (!ready) {
    t.skip('Migration 0014_stage4a_sales_returns_customers.sql is not applied on target DB');
    return;
  }

  const ownerPerms: readonly PermissionCode[] = DEFAULT_ROLE_PERMISSIONS.owner;

  // Capture clean CloudShop baseline before touching anything
  const baselineRes = await pool.query<{
    cs_sales: number;
    cs_returns: number;
    cs_customers: number;
    active_jobs: number;
  }>(`
    SELECT
      (SELECT count(*)::int FROM sales WHERE source = 'cloudshop') AS cs_sales,
      (SELECT count(*)::int FROM returns WHERE source = 'cloudshop') AS cs_returns,
      (SELECT count(*)::int FROM customers WHERE source = 'cloudshop') AS cs_customers,
      (SELECT count(*)::int FROM background_jobs WHERE status IN ('queued', 'running')) AS active_jobs
  `);
  const baseline = baselineRes.rows[0]!;

  // Pick a real actor user, real CloudShop warehouse + product with existing balance
  const actorRes = await pool.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`);
  assert.ok(actorRes.rows[0]?.id, 'Expected at least 1 user in users table');
  const actorUserId = actorRes.rows[0]!.id;

  const realBalanceRes = await pool.query<{
    warehouse_id: string;
    product_id: string;
    physical_qty: string;
    ledger_qty: string;
  }>(`
    SELECT ib.warehouse_id, ib.product_id, ib.physical_qty::text, ib.ledger_qty::text
    FROM inventory_balances ib
    JOIN warehouses w ON w.id = ib.warehouse_id AND w.source = 'cloudshop' AND w.is_pre_cutover_test = FALSE
    JOIN products p ON p.id = ib.product_id
    WHERE ib.physical_qty > 10
    ORDER BY ib.physical_qty DESC
    LIMIT 1
  `);
  assert.ok(realBalanceRes.rows[0], 'Expected at least 1 CloudShop inventory_balance row with physical_qty > 10');
  const realWhId = realBalanceRes.rows[0]!.warehouse_id;
  const realProdId = realBalanceRes.rows[0]!.product_id;
  const realOrigPhysical = Number(realBalanceRes.rows[0]!.physical_qty);
  const realOrigLedger = Number(realBalanceRes.rows[0]!.ledger_qty);

  // Also grab a second product for isolated FIFO tests
  const prod2Res = await pool.query<{ id: string }>(
    `SELECT id FROM products WHERE id <> $1::uuid LIMIT 1`,
    [realProdId],
  );
  const fifoProdId = prod2Res.rows[0]?.id ?? realProdId;

  // Snapshot live analytics reports BEFORE inserting any pre-cutover test data
  const [dailyRun, assortmentRun, basketRun, rfmRun, forecastRun] = await Promise.all([
    getLatestPublishedCalcRun('daily_sales'),
    getLatestPublishedCalcRun('abc_xyz'),
    getLatestPublishedCalcRun('product_relations'),
    getLatestPublishedCalcRun('customer_metrics'),
    getLatestPublishedCalcRun('stock_forecast'),
  ]);

  const loadDualMarginSnapshot = async () => {
    const client = await pool.connect();
    try {
      const res = await loadDualMarginInputsForWindow({
        client,
        tz: 'Europe/Moscow',
        windowStart: '2026-01-01',
        windowEnd: '2026-12-31',
        exclSaleDocIds: [],
        exclSaleItemIds: [],
        exclReturnDocIds: [],
        exclReturnItemIds: [],
      });
      return {
        overlapValidation: res.overlapValidation,
        targetKey: res.byKey.get(`${realWhId}:${realProdId}`) ?? null,
        totalKeys: res.byKey.size,
      };
    } finally {
      client.release();
    }
  };

  const preMethodology = await queryMethodologyStatus();
  const preRecon = await queryReconciliationReport({
    includeExcluded: false,
    dailyRun,
    assortmentRun,
    rfmRun,
    forecastRun,
  });
  const preProductBreakdown = await queryProductBreakdownData({
    productId: realProdId,
    costVisible: true,
    dailyRun,
    assortmentRun,
    basketRun,
    forecastRun,
  });
  const preDualMargin = await loadDualMarginSnapshot();

  const queryAdjustedAnchor = async (warehouseId: string, productId: string): Promise<number> => {
    const r = await pool.query<{ adjusted_qty: string }>(
      `WITH test_net AS (
         SELECT warehouse_id, product_id, COALESCE(SUM(qty_delta), 0)::numeric(14,3) AS net_test_delta
         FROM stock_movements
         WHERE is_pre_cutover_test = TRUE
         GROUP BY warehouse_id, product_id
       )
       SELECT (ib.physical_qty - COALESCE(tn.net_test_delta, 0))::text AS adjusted_qty
       FROM inventory_balances ib
       LEFT JOIN test_net tn ON tn.warehouse_id = ib.warehouse_id AND tn.product_id = ib.product_id
       WHERE ib.warehouse_id = $1::uuid AND ib.product_id = $2::uuid`,
      [warehouseId, productId],
    );
    return Number(r.rows[0]!.adjusted_qty);
  };
  const preAdjustedAnchor = await queryAdjustedAnchor(realWhId, realProdId);
  assert.equal(preAdjustedAnchor, realOrigPhysical);

  try {
    // =========================================================================
    // 1. Live DB RBAC sync check
    // =========================================================================
    const dbPermsRes = await pool.query<{ role_code: string; perm_code: string }>(`
      SELECT r.code AS role_code, p.code AS perm_code
      FROM role_permissions rp
      JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id
      WHERE p.code IN ('customers.write', 'sales.price_override', 'sales.return_without_sale')
      ORDER BY p.code, r.code
    `);
    const permsByCode = new Map<string, string[]>();
    for (const row of dbPermsRes.rows) {
      const list = permsByCode.get(row.perm_code) ?? [];
      list.push(row.role_code);
      permsByCode.set(row.perm_code, list);
    }
    assert.deepEqual(permsByCode.get('customers.write'), ['admin', 'manager', 'owner', 'seller']);
    assert.deepEqual(permsByCode.get('sales.price_override'), ['admin', 'manager', 'owner']);
    assert.deepEqual(permsByCode.get('sales.return_without_sale'), ['admin', 'manager', 'owner']);

    // =========================================================================
    // 2. Migration 0014 constraints check (inside rolled-back savepoints)
    // =========================================================================
    await withTransaction(async (tx) => {
      // 2a. customers CHECKs
      await tx.execute(sql`SAVEPOINT sp_c1`);
      await assert.rejects(
        () =>
          tx.execute(sql`
            INSERT INTO customers (source, full_name, is_pre_cutover_test)
            VALUES ('cloudshop', 'Bad Test CS Customer', TRUE)
          `),
        (err: unknown) => (err as { code?: string; cause?: { code?: string } })?.code === '23514' || (err as { cause?: { code?: string } })?.cause?.code === '23514',
      );
      await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_c1`);

      await tx.execute(sql`SAVEPOINT sp_c2`);
      await assert.rejects(
        () =>
          tx.execute(sql`
            INSERT INTO customers (source, full_name, personal_discount_pct, is_pre_cutover_test)
            VALUES ('erp', 'Bad Discount Customer', 120.00, TRUE)
          `),
        (err: unknown) => (err as { code?: string; cause?: { code?: string } })?.code === '23514' || (err as { cause?: { code?: string } })?.cause?.code === '23514',
      );
      await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_c2`);

      // 2b. idempotency_key uniqueness + multiple NULL allowed on sales
      const dupKey = `test-idem-${randomUUID()}`;
      const s1Res = await tx.execute(sql`
        INSERT INTO sales (source, channel, sale_number, sold_at, warehouse_id, status, idempotency_key, is_pre_cutover_test)
        VALUES ('erp', 'retail_pos', ${'TST-S-' + randomUUID().slice(0, 8)}, now(), ${realWhId}::uuid, 'draft', ${dupKey}, TRUE)
        RETURNING id
      `);
      const s1Id = normalizeRows<{ id: string }>(s1Res)[0]!.id;

      await tx.execute(sql`SAVEPOINT sp_s_dup`);
      await assert.rejects(
        () =>
          tx.execute(sql`
            INSERT INTO sales (source, channel, sale_number, sold_at, warehouse_id, status, idempotency_key, is_pre_cutover_test)
            VALUES ('erp', 'retail_pos', ${'TST-S-' + randomUUID().slice(0, 8)}, now(), ${realWhId}::uuid, 'draft', ${dupKey}, TRUE)
          `),
        (err: unknown) => (err as { code?: string; cause?: { code?: string } })?.code === '23505' || (err as { cause?: { code?: string } })?.cause?.code === '23505',
      );
      await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_s_dup`);

      // Multiple NULL idempotency_key allowed
      await tx.execute(sql`
        INSERT INTO sales (source, channel, sale_number, sold_at, warehouse_id, status, idempotency_key, is_pre_cutover_test)
        VALUES
          ('erp', 'retail_pos', ${'TST-SN1-' + randomUUID().slice(0, 8)}, now(), ${realWhId}::uuid, 'draft', NULL, TRUE),
          ('erp', 'retail_pos', ${'TST-SN2-' + randomUUID().slice(0, 8)}, now(), ${realWhId}::uuid, 'draft', NULL, TRUE)
      `);

      // 2c. Negative sale_items.unit_price rejected (NOT VALID CHECK enforces on new rows!)
      await tx.execute(sql`SAVEPOINT sp_si_neg`);
      await assert.rejects(
        () =>
          tx.execute(sql`
            INSERT INTO sale_items (sale_id, product_id, product_name_snapshot, qty, unit_price, line_total)
            VALUES (${s1Id}::uuid, ${realProdId}::uuid, 'Test Product', 1, -10.00, 0)
          `),
        (err: unknown) => (err as { code?: string; cause?: { code?: string } })?.code === '23514' || (err as { cause?: { code?: string } })?.cause?.code === '23514',
      );
      await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_si_neg`);

      // 2d. return_items.original_sale_item_id ON DELETE RESTRICT
      const siRes = await tx.execute(sql`
        INSERT INTO sale_items (sale_id, product_id, product_name_snapshot, qty, unit_price, base_unit_price, discount_percent, line_total)
        VALUES (${s1Id}::uuid, ${realProdId}::uuid, 'Test Product', 2, 100.00, 100.00, 0.00, 200.00)
        RETURNING id
      `);
      const siId = normalizeRows<{ id: string }>(siRes)[0]!.id;

      const r1Res = await tx.execute(sql`
        INSERT INTO returns (source, return_type, return_number, returned_at, warehouse_id, original_sale_id, status, is_pre_cutover_test)
        VALUES ('erp', 'customer_return', ${'TST-R-' + randomUUID().slice(0, 8)}, now(), ${realWhId}::uuid, ${s1Id}::uuid, 'draft', TRUE)
        RETURNING id
      `);
      const r1Id = normalizeRows<{ id: string }>(r1Res)[0]!.id;

      await tx.execute(sql`
        INSERT INTO return_items (return_id, product_id, original_sale_item_id, qty, unit_price, line_total)
        VALUES (${r1Id}::uuid, ${realProdId}::uuid, ${siId}::uuid, 1, 100.00, 100.00)
      `);

      await tx.execute(sql`SAVEPOINT sp_fk_restrict`);
      await assert.rejects(
        () => tx.execute(sql`DELETE FROM sale_items WHERE id = ${siId}::uuid`),
        (err: unknown) => {
          const code =
            (err as { code?: string; cause?: { code?: string } })?.code ??
            (err as { cause?: { code?: string } })?.cause?.code;
          return code === '23001' || code === '23503';
        },
      );
      await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_fk_restrict`);

      // 2e. resolveIsPreCutoverTestInTx switches to false under erp_master (rolled back!)
      assert.equal(await resolveIsPreCutoverTestInTx(tx), true);
      await tx.execute(sql`
        INSERT INTO system_settings (key, value)
        VALUES ('erp_accounting_mode', '"erp_master"'::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = '"erp_master"'::jsonb
      `);
      assert.equal(await resolveIsPreCutoverTestInTx(tx), false);

      // Force rollback of this entire constraint-check tx
      throw new Error('__INTENTIONAL_ROLLBACK__');
    }).catch((err: unknown) => {
      if (!(err instanceof Error) || err.message !== '__INTENTIONAL_ROLLBACK__') {
        throw err;
      }
    });

    // =========================================================================
    // 3. Create isolated ERP test warehouse for FIFO 5.1 & 5.2 tests
    // =========================================================================
    const testWhRes = await pool.query<{ id: string }>(`
      INSERT INTO warehouses (source, code, name, is_active, is_pre_cutover_test)
      VALUES ('erp', $1, 'Stage 4A.1 Test FIFO Warehouse', TRUE, TRUE)
      RETURNING id
    `, [`TST-WH-${randomUUID().slice(0, 8)}`]);
    const testWhId = testWhRes.rows[0]!.id;

    // Helper to insert a test ERP stock_movement
    const insertTestMovement = async (
      tx: Parameters<Parameters<typeof withTransaction>[0]>[0],
      opts: {
        movementType: string;
        qtyDelta: string;
        docType: string;
        docId: string;
        occurredAt: Date;
        isReversal?: boolean;
        reversalOfMovementId?: string | null;
      },
    ): Promise<string> => {
      const res = await tx.execute(sql`
        INSERT INTO stock_movements (
          source, warehouse_id, product_id, movement_type, qty_delta,
          document_type, document_id, occurred_at,
          is_reversal, reversal_of_movement_id, is_pre_cutover_test, created_by_user_id
        )
        VALUES (
          'erp', ${testWhId}::uuid, ${fifoProdId}::uuid, ${opts.movementType}, ${opts.qtyDelta}::numeric(14,3),
          ${opts.docType}, ${opts.docId}::uuid, ${opts.occurredAt.toISOString()}::timestamptz,
          ${opts.isReversal ?? false}, ${opts.reversalOfMovementId ?? null}::uuid, TRUE, ${actorUserId}::uuid
        )
        RETURNING id
      `);
      return normalizeRows<{ id: string }>(res)[0]!.id;
    };

    // =========================================================================
    // 4. FIFO Invariant 5.1 — Sale cancellation restores layers & re-settles BR-022 FIFO
    // =========================================================================
    await withTransaction(async (tx) => {
      const t1 = new Date('2026-06-01T10:00:00Z');
      const t2 = new Date('2026-06-02T10:00:00Z');
      const t3 = new Date('2026-06-03T10:00:00Z');
      const t4 = new Date('2026-06-04T10:00:00Z');

      const docP1 = randomUUID();
      const docP2 = randomUUID();
      const movP1 = await insertTestMovement(tx, {
        movementType: 'purchase_receipt',
        qtyDelta: '2.000',
        docType: 'purchase_receipt',
        docId: docP1,
        occurredAt: t1,
      });
      const movP2 = await insertTestMovement(tx, {
        movementType: 'purchase_receipt',
        qtyDelta: '2.000',
        docType: 'purchase_receipt',
        docId: docP2,
        occurredAt: t2,
      });

      const l1 = await createCostLayerAndSettleDeficitsInTx(tx, {
        warehouseId: testWhId,
        productId: fifoProdId,
        sourceMovementId: movP1,
        documentType: 'purchase_receipt',
        documentId: docP1,
        layerKind: 'purchase_receipt',
        receivedAt: t1,
        qty: '2.000',
        unitCost: '100.00',
        costSource: 'purchase_doc',
        isPreCutoverTest: true,
        actorUserId,
      });
      const l2 = await createCostLayerAndSettleDeficitsInTx(tx, {
        warehouseId: testWhId,
        productId: fifoProdId,
        sourceMovementId: movP2,
        documentType: 'purchase_receipt',
        documentId: docP2,
        layerKind: 'purchase_receipt',
        receivedAt: t2,
        qty: '2.000',
        unitCost: '200.00',
        costSource: 'purchase_doc',
        isPreCutoverTest: true,
        actorUserId,
      });

      // Create actual sale A + sale_item to prove sale_items.unit_cost is NOT mutated on cancel
      const saleARes = await tx.execute(sql`
        INSERT INTO sales (source, channel, sale_number, sold_at, warehouse_id, status, total_amount, is_pre_cutover_test)
        VALUES ('erp', 'retail_pos', ${'TST-51A-' + randomUUID().slice(0, 8)}, ${t3.toISOString()}::timestamptz, ${testWhId}::uuid, 'posted', 900.00, TRUE)
        RETURNING id
      `);
      const saleAId = normalizeRows<{ id: string }>(saleARes)[0]!.id;
      const saleAItemRes = await tx.execute(sql`
        INSERT INTO sale_items (sale_id, product_id, product_name_snapshot, qty, unit_price, unit_cost, line_total)
        VALUES (${saleAId}::uuid, ${fifoProdId}::uuid, 'FIFO Test Item', 3, 300.00, 133.33, 900.00)
        RETURNING id
      `);
      const saleAItemId = normalizeRows<{ id: string }>(saleAItemRes)[0]!.id;

      const movSaleA = await insertTestMovement(tx, {
        movementType: 'sale',
        qtyDelta: '-3.000',
        docType: 'sale',
        docId: saleAId,
        occurredAt: t3,
      });
      const allocA = await consumeFifoCostLayersInTx(tx, {
        warehouseId: testWhId,
        productId: fifoProdId,
        outflowMovementId: movSaleA,
        documentType: 'sale',
        documentId: saleAId,
        documentItemId: saleAItemId,
        occurredAt: t3,
        qty: '3.000',
        isPreCutoverTest: true,
      });
      assert.equal(allocA.allocatedQty, '3.000');
      assert.equal(allocA.shortageQty, '0.000');

      // Sale B consumes 3 -> 1 from L2 + 2 shortage (BR-022 queue)
      const saleBId = randomUUID();
      const movSaleB = await insertTestMovement(tx, {
        movementType: 'sale',
        qtyDelta: '-3.000',
        docType: 'sale',
        docId: saleBId,
        occurredAt: t4,
      });
      const allocB = await consumeFifoCostLayersInTx(tx, {
        warehouseId: testWhId,
        productId: fifoProdId,
        outflowMovementId: movSaleB,
        documentType: 'sale',
        documentId: saleBId,
        occurredAt: t4,
        qty: '3.000',
        isPreCutoverTest: true,
      });
      assert.equal(allocB.allocatedQty, '1.000');
      assert.equal(allocB.shortageQty, '2.000');
      assert.ok(allocB.negativeQueueEntryId);

      // Now cancel Sale A -> L1 (older, cost 100) must re-settle Sale B's 2-unit shortage FIRST!
      const movRevA = await insertTestMovement(tx, {
        movementType: 'sale',
        qtyDelta: '3.000',
        docType: 'sale',
        docId: saleAId,
        occurredAt: new Date('2026-06-05T10:00:00Z'),
        isReversal: true,
        reversalOfMovementId: movSaleA,
      });

      const revRes = await reverseOutflowCostAllocationsInTx(tx, {
        originalOutflowMovementId: movSaleA,
        reversalMovementId: movRevA,
        actorUserId,
        auditSource: 'api',
      });
      assert.equal(revRes.reversedAllocationsCount, 2);
      assert.equal(revRes.restoredQty, '3.000');
      assert.equal(revRes.settledDeficits.length, 1);
      assert.equal(revRes.settledDeficits[0]!.queueId, allocB.negativeQueueEntryId);
      assert.equal(revRes.settledDeficits[0]!.settledQty, '2.000');
      assert.equal(revRes.settledDeficits[0]!.unitCost, '100.00'); // L1 (older!) was used!

      // Verify layer states: L1 fully re-consumed by Sale B settlement, L2 has 2.000 remaining
      const layersCheck = await tx.execute(sql`
        SELECT id, remaining_qty::text, is_closed
        FROM inventory_cost_layers
        WHERE id IN (${l1.layerId}::uuid, ${l2.layerId}::uuid)
      `);
      const layerMap = new Map(
        normalizeRows<{ id: string; remaining_qty: string; is_closed: boolean }>(layersCheck).map(
          (r) => [r.id, r],
        ),
      );
      assert.equal(layerMap.get(l1.layerId)!.remaining_qty, '0.000');
      assert.equal(layerMap.get(l1.layerId)!.is_closed, true);
      assert.equal(layerMap.get(l2.layerId)!.remaining_qty, '1.000');
      assert.equal(layerMap.get(l2.layerId)!.is_closed, false);

      // Verify Sale B queue row is now settled
      const qCheck = await tx.execute(sql`
        SELECT status, settled_qty::text FROM inventory_negative_stock_queue WHERE id = ${allocB.negativeQueueEntryId!}::uuid
      `);
      const qRow = normalizeRows<{ status: string; settled_qty: string }>(qCheck)[0]!;
      assert.equal(qRow.status, 'settled');
      assert.equal(qRow.settled_qty, '2.000');

      // Verify settlement allocation has settled_queue_id set
      const allocCheck = await tx.execute(sql`
        SELECT settled_queue_id, cost_layer_id
        FROM inventory_cost_allocations
        WHERE id = ${revRes.settledDeficits[0]!.allocationId}::uuid
      `);
      const allocRow = normalizeRows<{ settled_queue_id: string | null; cost_layer_id: string }>(allocCheck)[0]!;
      assert.equal(allocRow.settled_queue_id, allocB.negativeQueueEntryId);
      assert.equal(allocRow.cost_layer_id, l1.layerId);

      // Verify Sale A's sale_items.unit_cost was NOT mutated
      const siAfter = await tx.execute(sql`
        SELECT unit_cost::text FROM sale_items WHERE id = ${saleAItemId}::uuid
      `);
      assert.equal(normalizeRows<{ unit_cost: string }>(siAfter)[0]!.unit_cost, '133.33');

      // Verify strict audit entry fifo.negative_stock_settled was written
      const auditRes = await tx.execute(sql`
        SELECT count(*)::int AS cnt
        FROM audit_logs
        WHERE action = 'fifo.negative_stock_settled' AND entity_id = ${l1.layerId}::uuid
      `);
      assert.ok(normalizeRows<{ cnt: number }>(auditRes)[0]!.cnt >= 1);

      // Verify idempotency on repeat reversal call
      const revRepeat = await reverseOutflowCostAllocationsInTx(tx, {
        originalOutflowMovementId: movSaleA,
        reversalMovementId: movRevA,
        actorUserId,
      });
      assert.equal(revRepeat.reversedAllocationsCount, 0);
      assert.equal(revRepeat.restoredQty, '0.000');
      assert.equal(revRepeat.settledDeficits.length, 0);
    });

    // =========================================================================
    // 5. FIFO Invariant 5.2 — Policy 4A return cancellation (pure settlement rollback vs consumed 409)
    // =========================================================================
    // Use a fresh isolated warehouse so L2 from test 4 doesn't interfere
    const testWh2Res = await pool.query<{ id: string }>(`
      INSERT INTO warehouses (source, code, name, is_active, is_pre_cutover_test)
      VALUES ('erp', $1, 'Stage 4A.1 Test Return FIFO Warehouse', TRUE, TRUE)
      RETURNING id
    `, [`TST-WH2-${randomUUID().slice(0, 8)}`]);
    const testWh2Id = testWh2Res.rows[0]!.id;

    const insertTestMovementWh2 = async (
      tx: Parameters<Parameters<typeof withTransaction>[0]>[0],
      opts: {
        movementType: string;
        qtyDelta: string;
        docType: string;
        docId: string;
        occurredAt: Date;
        isReversal?: boolean;
        reversalOfMovementId?: string | null;
      },
    ): Promise<string> => {
      const res = await tx.execute(sql`
        INSERT INTO stock_movements (
          source, warehouse_id, product_id, movement_type, qty_delta,
          document_type, document_id, occurred_at,
          is_reversal, reversal_of_movement_id, is_pre_cutover_test, created_by_user_id
        )
        VALUES (
          'erp', ${testWh2Id}::uuid, ${fifoProdId}::uuid, ${opts.movementType}, ${opts.qtyDelta}::numeric(14,3),
          ${opts.docType}, ${opts.docId}::uuid, ${opts.occurredAt.toISOString()}::timestamptz,
          ${opts.isReversal ?? false}, ${opts.reversalOfMovementId ?? null}::uuid, TRUE, ${actorUserId}::uuid
        )
        RETURNING id
      `);
      return normalizeRows<{ id: string }>(res)[0]!.id;
    };

    // Case 5.2A: pure BR-022 settlement rollback succeeds cleanly
    await withTransaction(async (tx) => {
      const saleCId = randomUUID();
      const movSaleC = await insertTestMovementWh2(tx, {
        movementType: 'sale',
        qtyDelta: '-3.000',
        docType: 'sale',
        docId: saleCId,
        occurredAt: new Date('2026-06-10T10:00:00Z'),
      });
      const consC = await consumeFifoCostLayersInTx(tx, {
        warehouseId: testWh2Id,
        productId: fifoProdId,
        outflowMovementId: movSaleC,
        documentType: 'sale',
        documentId: saleCId,
        occurredAt: new Date('2026-06-10T10:00:00Z'),
        qty: '3.000',
        isPreCutoverTest: true,
      });
      assert.equal(consC.shortageQty, '3.000');
      assert.ok(consC.negativeQueueEntryId);

      // Customer return qty 3 settles the entire 3-unit BR-022 queue
      const retDocId = randomUUID();
      const movRetIn = await insertTestMovementWh2(tx, {
        movementType: 'customer_return',
        qtyDelta: '3.000',
        docType: 'return',
        docId: retDocId,
        occurredAt: new Date('2026-06-11T10:00:00Z'),
      });
      const retLayer = await createCostLayerAndSettleDeficitsInTx(tx, {
        warehouseId: testWh2Id,
        productId: fifoProdId,
        sourceMovementId: movRetIn,
        documentType: 'return',
        documentId: retDocId,
        layerKind: 'customer_return',
        receivedAt: new Date('2026-06-11T10:00:00Z'),
        qty: '3.000',
        unitCost: '150.00',
        costSource: 'erp_calculated',
        isPreCutoverTest: true,
        actorUserId,
      });
      assert.equal(retLayer.remainingQty, '0.000');
      assert.equal(retLayer.settledDeficits.length, 1);

      // Cancel return -> rollback BR-022 settlement safely!
      const movRetRev = await insertTestMovementWh2(tx, {
        movementType: 'customer_return',
        qtyDelta: '-3.000',
        docType: 'return',
        docId: retDocId,
        occurredAt: new Date('2026-06-12T10:00:00Z'),
        isReversal: true,
        reversalOfMovementId: movRetIn,
      });

      const voided = await voidInboundCostLayersByMovementInTx(tx, {
        sourceMovementId: movRetIn,
        reversalMovementId: movRetRev,
        actorUserId,
        auditSource: 'api',
      });
      assert.equal(voided.length, 1);
      assert.equal(voided[0]!.layerId, retLayer.layerId);
      assert.equal(voided[0]!.rolledBackSettlements?.length, 1);
      assert.equal(voided[0]!.rolledBackSettlements![0]!.newStatus, 'open');
      assert.equal(voided[0]!.rolledBackSettlements![0]!.newSettledQty, '0.000');

      // Queue reverted to open
      const qAfter = await tx.execute(sql`
        SELECT status, settled_qty::text, settled_at FROM inventory_negative_stock_queue WHERE id = ${consC.negativeQueueEntryId!}::uuid
      `);
      const qRow = normalizeRows<{ status: string; settled_qty: string; settled_at: string | null }>(qAfter)[0]!;
      assert.equal(qRow.status, 'open');
      assert.equal(qRow.settled_qty, '0.000');
      assert.equal(qRow.settled_at, null);

      // Settlement allocation marked is_reversed = TRUE
      const allocAfter = await tx.execute(sql`
        SELECT is_reversed, reversed_by_movement_id
        FROM inventory_cost_allocations
        WHERE id = ${retLayer.settledDeficits[0]!.allocationId}::uuid
      `);
      const aRow = normalizeRows<{ is_reversed: boolean; reversed_by_movement_id: string | null }>(allocAfter)[0]!;
      assert.equal(aRow.is_reversed, true);
      assert.equal(aRow.reversed_by_movement_id, movRetRev);

      // Audit entry fifo.return_settlement_rolled_back written
      const auditRb = await tx.execute(sql`
        SELECT count(*)::int AS cnt
        FROM audit_logs
        WHERE action = 'fifo.return_settlement_rolled_back' AND entity_id = ${retLayer.layerId}::uuid
      `);
      assert.equal(normalizeRows<{ cnt: number }>(auditRb)[0]!.cnt, 1);

      // Repeat call is idempotent
      const voidedRepeat = await voidInboundCostLayersByMovementInTx(tx, {
        sourceMovementId: movRetIn,
        reversalMovementId: movRetRev,
        actorUserId,
      });
      assert.equal(voidedRepeat.length, 0);

      // Case 5.2B: Subsequent sale consumes part of return layer -> MUST reject with 409 COST_LAYER_ALREADY_CONSUMED
      const retDoc2Id = randomUUID();
      const movRet2In = await insertTestMovementWh2(tx, {
        movementType: 'customer_return',
        qtyDelta: '5.000',
        docType: 'return',
        docId: retDoc2Id,
        occurredAt: new Date('2026-06-13T10:00:00Z'),
      });
      const retLayer2 = await createCostLayerAndSettleDeficitsInTx(tx, {
        warehouseId: testWh2Id,
        productId: fifoProdId,
        sourceMovementId: movRet2In,
        documentType: 'return',
        documentId: retDoc2Id,
        layerKind: 'customer_return',
        receivedAt: new Date('2026-06-13T10:00:00Z'),
        qty: '5.000',
        unitCost: '150.00',
        costSource: 'erp_calculated',
        isPreCutoverTest: true,
        actorUserId,
      });
      // Settled Sale C's 3-unit shortage, leaving 2.000 remaining
      assert.equal(retLayer2.remainingQty, '2.000');

      // Subsequent Sale E consumes 1.000 from retLayer2
      const saleEId = randomUUID();
      const movSaleE = await insertTestMovementWh2(tx, {
        movementType: 'sale',
        qtyDelta: '-1.000',
        docType: 'sale',
        docId: saleEId,
        occurredAt: new Date('2026-06-14T10:00:00Z'),
      });
      const consE = await consumeFifoCostLayersInTx(tx, {
        warehouseId: testWh2Id,
        productId: fifoProdId,
        outflowMovementId: movSaleE,
        documentType: 'sale',
        documentId: saleEId,
        occurredAt: new Date('2026-06-14T10:00:00Z'),
        qty: '1.000',
        isPreCutoverTest: true,
      });
      assert.equal(consE.allocatedQty, '1.000');

      const movRet2Rev = await insertTestMovementWh2(tx, {
        movementType: 'customer_return',
        qtyDelta: '-5.000',
        docType: 'return',
        docId: retDoc2Id,
        occurredAt: new Date('2026-06-15T10:00:00Z'),
        isReversal: true,
        reversalOfMovementId: movRet2In,
      });

      await assert.rejects(
        () =>
          voidInboundCostLayersByMovementInTx(tx, {
            sourceMovementId: movRet2In,
            reversalMovementId: movRet2Rev,
            actorUserId,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 409 &&
          err.code === 'COST_LAYER_ALREADY_CONSUMED',
      );

      // Verify zero partial mutation: queue stays settled and layer stays active
      const qStay = await tx.execute(sql`
        SELECT status, settled_qty::text FROM inventory_negative_stock_queue WHERE id = ${consC.negativeQueueEntryId!}::uuid
      `);
      assert.equal(normalizeRows<{ status: string }>(qStay)[0]!.status, 'settled');
      const lStay = await tx.execute(sql`
        SELECT is_voided, remaining_qty::text FROM inventory_cost_layers WHERE id = ${retLayer2.layerId}::uuid
      `);
      assert.equal(normalizeRows<{ is_voided: boolean; remaining_qty: string }>(lStay)[0]!.is_voided, false);
      assert.equal(normalizeRows<{ is_voided: boolean; remaining_qty: string }>(lStay)[0]!.remaining_qty, '1.000');
    });

    // =========================================================================
    // 6. Lifecycle optimistic locking (version + updated_at) on sale & return
    // =========================================================================
    await withTransaction(async (tx) => {
      const sRes = await tx.execute(sql`
        INSERT INTO sales (source, channel, sale_number, sold_at, warehouse_id, status, is_pre_cutover_test)
        VALUES ('erp', 'retail_pos', ${'TST-LC-S-' + randomUUID().slice(0, 8)}, now(), ${testWhId}::uuid, 'draft', TRUE)
        RETURNING id, version, updated_at
      `);
      const s = normalizeRows<{ id: string; version: number; updated_at: string }>(sRes)[0]!;
      assert.equal(Number(s.version), 1);

      const sub = await submitErpDocumentForReviewInTx(tx, {
        docType: 'sale',
        documentId: s.id,
        expectedVersion: 1,
        actorUserId,
        userPermissions: ownerPerms,
      });
      assert.equal(sub.version, 2);

      // Stale expectedVersion must throw 409 DOCUMENT_VERSION_CONFLICT
      await assert.rejects(
        () =>
          returnErpDocumentToDraftInTx(tx, {
            docType: 'sale',
            documentId: s.id,
            expectedVersion: 1,
            actorUserId,
            userPermissions: ownerPerms,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 409 &&
          err.code === 'DOCUMENT_VERSION_CONFLICT',
      );

      const back = await returnErpDocumentToDraftInTx(tx, {
        docType: 'sale',
        documentId: s.id,
        expectedVersion: 2,
        actorUserId,
        userPermissions: ownerPerms,
      });
      assert.equal(back.version, 3);

      // Ensure inventory_balances row exists on testWhId for reversal
      await tx.execute(sql`
        INSERT INTO inventory_balances (warehouse_id, product_id, physical_qty, ledger_qty)
        VALUES (${testWhId}::uuid, ${fifoProdId}::uuid, 10.000, 10.000)
        ON CONFLICT (warehouse_id, product_id) DO NOTHING
      `);

      const posted = await markErpDocumentPostedInTx(tx, {
        docType: 'sale',
        documentId: s.id,
        expectedVersion: 3,
        actorUserId,
        userPermissions: ownerPerms,
      });
      assert.equal(posted.version, 4);

      await insertTestMovement(tx, {
        movementType: 'sale',
        qtyDelta: '-1.000',
        docType: 'sale',
        docId: s.id,
        occurredAt: new Date('2026-06-15T10:00:00Z'),
      });

      const cancelled = await cancelErpDocumentInTx(tx, {
        docType: 'sale',
        documentId: s.id,
        expectedVersion: 4,
        cancelReason: 'Stage 4A.1 lifecycle test',
        actorUserId,
        userPermissions: ownerPerms,
      });
      assert.equal(cancelled.version, 5);

      // Same optimistic locking check on ERP return
      const rRes = await tx.execute(sql`
        INSERT INTO returns (source, return_type, return_number, returned_at, warehouse_id, status, is_pre_cutover_test)
        VALUES ('erp', 'customer_return', ${'TST-LC-R-' + randomUUID().slice(0, 8)}, now(), ${testWhId}::uuid, 'draft', TRUE)
        RETURNING id, version
      `);
      const r = normalizeRows<{ id: string; version: number }>(rRes)[0]!;
      assert.equal(Number(r.version), 1);

      const rSub = await submitErpDocumentForReviewInTx(tx, {
        docType: 'return',
        documentId: r.id,
        expectedVersion: 1,
        actorUserId,
        userPermissions: ownerPerms,
      });
      assert.equal(rSub.version, 2);

      const rPost = await markErpDocumentPostedInTx(tx, {
        docType: 'return',
        documentId: r.id,
        expectedVersion: 2,
        actorUserId,
        userPermissions: ownerPerms,
      });
      assert.equal(rPost.version, 3);

      await insertTestMovement(tx, {
        movementType: 'customer_return',
        qtyDelta: '1.000',
        docType: 'return',
        docId: r.id,
        occurredAt: new Date('2026-06-15T11:00:00Z'),
      });

      const rCancel = await cancelErpDocumentInTx(tx, {
        docType: 'return',
        documentId: r.id,
        expectedVersion: 3,
        cancelReason: 'Stage 4A.1 return cancel test',
        actorUserId,
        userPermissions: ownerPerms,
      });
      assert.equal(rCancel.version, 4);
    });

    // =========================================================================
    // 7. Customers KPI posted-only & Analytics Isolation + Decision 5A Balance Anchor
    // =========================================================================
    const custName = `Stage4A1 KPI Customer ${randomUUID().slice(0, 8)}`;
    const custRes = await pool.query<{ id: string }>(
      `INSERT INTO customers (source, full_name, phone_normalized, is_pre_cutover_test, created_by_user_id)
       VALUES ('erp', $1, '+79990004411', TRUE, $2::uuid)
       RETURNING id`,
      [custName, actorUserId],
    );
    const testCustId = custRes.rows[0]!.id;

    // Second test customer referencing the first via merged_into_customer_id + external link (to test cleanup)
    const cust2Res = await pool.query<{ id: string }>(
      `INSERT INTO customers (source, full_name, merged_into_customer_id, is_pre_cutover_test, created_by_user_id)
       VALUES ('erp', $1, $2::uuid, TRUE, $3::uuid)
       RETURNING id`,
      [`Merged ${custName}`, testCustId, actorUserId],
    );
    const testCust2Id = cust2Res.rows[0]!.id;
    await pool.query(
      `INSERT INTO customer_external_links (customer_id, source, external_id)
       VALUES ($1::uuid, 'erp', $2)`,
      [testCust2Id, `tst-ext-${randomUUID().slice(0, 8)}`],
    );

    // Insert 1 posted sale (500), 1 draft sale (9999), 1 pending_review sale (8888), 1 cancelled sale (7777)
    // Plus 1 posted return (200) and 1 draft return (4444), plus copied_from_id chain!
    const postedSaleRes = await pool.query<{ id: string }>(
      `INSERT INTO sales (source, channel, sale_number, sold_at, warehouse_id, customer_id, status, total_amount, is_pre_cutover_test)
       VALUES ('erp', 'retail_pos', $1, '2026-06-15T12:00:00Z'::timestamptz, $2::uuid, $3::uuid, 'posted', 500.00, TRUE)
       RETURNING id`,
      [`TST-KPI-P-${randomUUID().slice(0, 8)}`, realWhId, testCustId],
    );
    const postedSaleId = postedSaleRes.rows[0]!.id;

    const postedSaleItemRes = await pool.query<{ id: string }>(
      `INSERT INTO sale_items (sale_id, product_id, product_name_snapshot, qty, unit_price, unit_cost, line_total)
       VALUES ($1::uuid, $2::uuid, 'KPI Posted Item', 5, 100.00, 60.00, 500.00)
       RETURNING id`,
      [postedSaleId, realProdId],
    );
    const postedSaleItemId = postedSaleItemRes.rows[0]!.id;

    // Draft / pending / cancelled sales (including copied_from_id chain)
    for (const [status, amt] of [
      ['draft', 9999],
      ['pending_review', 8888],
      ['cancelled', 7777],
    ] as const) {
      const sNonPosted = await pool.query<{ id: string }>(
        `INSERT INTO sales (source, channel, sale_number, sold_at, warehouse_id, customer_id, status, cancelled_at, total_amount, copied_from_id, is_pre_cutover_test)
         VALUES ('erp', 'retail_pos', $1, '2026-06-16T12:00:00Z'::timestamptz, $2::uuid, $3::uuid, $4, CASE WHEN $4 = 'cancelled' THEN now() ELSE NULL END, $5, $6::uuid, TRUE)
         RETURNING id`,
        [`TST-KPI-${status.slice(0, 3)}-${randomUUID().slice(0, 8)}`, realWhId, testCustId, status, amt, postedSaleId],
      );
      await pool.query(
        `INSERT INTO sale_items (sale_id, product_id, product_name_snapshot, qty, unit_price, line_total)
         VALUES ($1::uuid, $2::uuid, 'KPI NonPosted Item', 10, $3, $4)`,
        [sNonPosted.rows[0]!.id, realProdId, amt / 10, amt],
      );
    }

    // Posted return (200) and Draft return (4444) with copied_from_id
    const postedRetRes = await pool.query<{ id: string }>(
      `INSERT INTO returns (source, return_type, return_number, returned_at, warehouse_id, customer_id, original_sale_id, status, total_amount, is_pre_cutover_test)
       VALUES ('erp', 'customer_return', $1, '2026-06-17T12:00:00Z'::timestamptz, $2::uuid, $3::uuid, $4::uuid, 'posted', 200.00, TRUE)
       RETURNING id`,
      [`TST-KPI-RP-${randomUUID().slice(0, 8)}`, realWhId, testCustId, postedSaleId],
    );
    const postedRetId = postedRetRes.rows[0]!.id;
    await pool.query(
      `INSERT INTO return_items (return_id, product_id, original_sale_item_id, qty, unit_price, line_total)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 2, 100.00, 200.00)`,
      [postedRetId, realProdId, postedSaleItemId],
    );
    await pool.query(
      `INSERT INTO returns (source, return_type, return_number, returned_at, warehouse_id, customer_id, status, total_amount, copied_from_id, is_pre_cutover_test)
       VALUES ('erp', 'customer_return', $1, '2026-06-18T12:00:00Z'::timestamptz, $2::uuid, $3::uuid, 'draft', 4444.00, $4::uuid, TRUE)`,
      [`TST-KPI-RD-${randomUUID().slice(0, 8)}`, realWhId, testCustId, postedRetId],
    );

    // Check Customers Repository KPIs count ONLY posted documents
    const listRes = await listCustomersRepo({
      q: custName,
      status: 'all',
      activity: 'all',
      contacts: 'all',
      sortBy: 'full_name',
      sortDir: 'asc',
      page: 1,
      pageSize: 10,
    });
    const listCust = listRes.items.find((c) => c.id === testCustId);
    assert.ok(listCust, 'Expected test customer in listCustomersRepo');
    assert.equal(listCust.salesCount, 1);
    assert.equal(Number(listCust.salesTotal), 500);
    assert.equal(listCust.returnsCount, 1);

    const detailRes = await getCustomerDetailByIdRepo(testCustId);
    assert.ok(detailRes, 'Expected test customer in getCustomerDetailByIdRepo');
    assert.equal(detailRes.customer.salesCount, 1);
    assert.equal(Number(detailRes.customer.salesTotal), 500);
    assert.equal(detailRes.customer.returnsCount, 1);
    // purchasedProducts must only include the 5 units (500) from the posted sale, NOT the 30 units from draft/pending/cancelled!
    assert.equal(detailRes.purchasedProducts.length, 1);
    assert.equal(Number(detailRes.purchasedProducts[0]!.totalQty), 5);
    assert.equal(Number(detailRes.purchasedProducts[0]!.totalAmount), 500);

    // Also verify getCustomersSummaryRepo executes cleanly
    const summaryRes = await getCustomersSummaryRepo();
    assert.ok(Number(summaryRes.totalCustomers) >= baseline.cs_customers);

    // Apply pre-cutover test movements directly on realWhId/realProdId and mutate inventory_balances (-5 + 2 = -3 net!)
    // plus a zero-net cancelled movement (-3 + 3 = 0) and a test inventory_discrepancy
    await withTransaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO stock_movements (source, warehouse_id, product_id, movement_type, qty_delta, document_type, document_id, occurred_at, is_pre_cutover_test, created_by_user_id)
        VALUES
          ('erp', ${realWhId}::uuid, ${realProdId}::uuid, 'sale', -5.000, 'sale', ${postedSaleId}::uuid, '2026-06-15T12:00:00Z'::timestamptz, TRUE, ${actorUserId}::uuid),
          ('erp', ${realWhId}::uuid, ${realProdId}::uuid, 'customer_return', 2.000, 'return', ${postedRetId}::uuid, '2026-06-17T12:00:00Z'::timestamptz, TRUE, ${actorUserId}::uuid)
      `);
      const mCancOut = await tx.execute(sql`
        INSERT INTO stock_movements (source, warehouse_id, product_id, movement_type, qty_delta, document_type, document_id, occurred_at, is_pre_cutover_test, created_by_user_id)
        VALUES ('erp', ${realWhId}::uuid, ${realProdId}::uuid, 'sale', -3.000, 'sale', ${randomUUID()}::uuid, '2026-06-18T12:00:00Z'::timestamptz, TRUE, ${actorUserId}::uuid)
        RETURNING id
      `);
      const mCancOutId = normalizeRows<{ id: string }>(mCancOut)[0]!.id;
      await tx.execute(sql`
        INSERT INTO stock_movements (source, warehouse_id, product_id, movement_type, qty_delta, document_type, document_id, occurred_at, is_reversal, reversal_of_movement_id, is_pre_cutover_test, created_by_user_id)
        VALUES ('erp', ${realWhId}::uuid, ${realProdId}::uuid, 'sale', 3.000, 'sale', ${randomUUID()}::uuid, '2026-06-18T12:05:00Z'::timestamptz, TRUE, ${mCancOutId}::uuid, TRUE, ${actorUserId}::uuid)
      `);
      await tx.execute(sql`
        UPDATE inventory_balances
        SET physical_qty = physical_qty - 3.000, ledger_qty = ledger_qty - 3.000, updated_at = now()
        WHERE warehouse_id = ${realWhId}::uuid AND product_id = ${realProdId}::uuid
      `);
      await tx.execute(sql`
        INSERT INTO inventory_discrepancies (stream, severity, warehouse_id, product_id, expected_qty, actual_qty, deficit_qty, status, is_pre_cutover_test)
        VALUES ('ledger_reconciliation', 'warning', ${realWhId}::uuid, ${realProdId}::uuid, 10, 7, 3, 'open', TRUE)
      `);
    });

    // Verify Decision 5A adjusted balance anchor equals EXACT pre-test physical_qty!
    const duringAdjustedAnchor = await queryAdjustedAnchor(realWhId, realProdId);
    assert.equal(
      duringAdjustedAnchor,
      realOrigPhysical,
      'Decision 5A adjusted balance anchor must equal exact pre-test physical_qty despite -3 net test delta',
    );

    // Verify ALL live analytics readouts are 100% invariant to pre-cutover test data!
    const duringMethodology = await queryMethodologyStatus();
    const duringRecon = await queryReconciliationReport({
      includeExcluded: false,
      dailyRun,
      assortmentRun,
      rfmRun,
      forecastRun,
    });
    const duringProductBreakdown = await queryProductBreakdownData({
      productId: realProdId,
      costVisible: true,
      dailyRun,
      assortmentRun,
      basketRun,
      forecastRun,
    });
    const duringDualMargin = await loadDualMarginSnapshot();

    const stripLastCheckedAt = <T extends { lastCheckedAt: string | null }>(items: T[]) =>
      items.map(({ lastCheckedAt: _ignored, ...rest }) => rest);

    assert.deepEqual(
      stripLastCheckedAt(duringRecon.invariants),
      stripLastCheckedAt(preRecon.invariants),
      'queryReconciliationReport invariants must be 100% invariant',
    );
    assert.deepEqual(
      stripLastCheckedAt(duringRecon.checks),
      stripLastCheckedAt(preRecon.checks),
      'queryReconciliationReport checks must be 100% invariant',
    );
    assert.deepEqual(duringDualMargin, preDualMargin, 'loadDualMarginInputsForWindow must be 100% invariant');
    const normalizeLiveStock = (
      ls?: NonNullable<typeof preProductBreakdown.data>['liveStock'],
    ) =>
      ls
        ? {
            openDiscrepanciesCount: ls.openDiscrepanciesCount,
            warehouses: ls.warehouses.map(({ updatedAt: _ignored, ...rest }) => rest),
          }
        : undefined;

    assert.deepEqual(
      normalizeLiveStock(duringProductBreakdown.data?.liveStock),
      normalizeLiveStock(preProductBreakdown.data?.liveStock),
      'queryProductBreakdownData liveStock must be 100% invariant',
    );
    assert.deepEqual(
      duringProductBreakdown.data?.assortmentSnapshot,
      preProductBreakdown.data?.assortmentSnapshot,
      'queryProductBreakdownData assortmentSnapshot must be 100% invariant',
    );
    assert.deepEqual(
      duringMethodology.nsiCompleteness,
      preMethodology.nsiCompleteness,
      'queryMethodologyStatus nsiCompleteness must be 100% invariant',
    );
    assert.deepEqual(
      duringMethodology.historicalLimitations,
      preMethodology.historicalLimitations,
      'queryMethodologyStatus historicalLimitations must be 100% invariant',
    );

    // =========================================================================
    // 8. Pre-cutover cleanup: dry-run + execute + idempotency + baseline check
    // =========================================================================
    const dryRun = await cleanupPreCutoverTestData({
      actorUserId,
      userPermissions: ownerPerms,
      dryRun: true,
    });
    assert.equal(dryRun.dryRun, true);
    assert.ok(dryRun.counts.customers >= 2, 'dry-run must count pre-cutover test customers');
    assert.ok(dryRun.counts.sales >= 5, 'dry-run must count pre-cutover test sales');
    assert.ok(dryRun.counts.returns >= 3, 'dry-run must count pre-cutover test returns');
    assert.ok(dryRun.counts.stockMovements >= 10);
    assert.ok(dryRun.counts.inventoryCostLayers >= 3);
    assert.ok(dryRun.counts.inventoryCostAllocations >= 3);
    assert.ok(dryRun.counts.inventoryNegativeStockQueue >= 2);
    assert.ok(dryRun.counts.inventoryDiscrepancies >= 1);
    assert.ok(dryRun.counts.warehouses >= 2);
    assert.ok(dryRun.counts.affectedBalancePairs >= 1);

    const execCleanup = await cleanupPreCutoverTestData({
      actorUserId,
      userPermissions: ownerPerms,
      dryRun: false,
      confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
    });
    assert.equal(execCleanup.dryRun, false);
    assert.ok(execCleanup.auditLogId);
    assert.deepEqual(execCleanup.counts, dryRun.counts);

    // Second run must be completely idempotent (all zero)
    const repeatCleanup = await cleanupPreCutoverTestData({
      actorUserId,
      userPermissions: ownerPerms,
      dryRun: false,
      confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
    });
    for (const [k, v] of Object.entries(repeatCleanup.counts)) {
      assert.equal(v, 0, `Expected ${k} = 0 on repeat cleanup, got ${v}`);
    }

    // Verify exact balance restoration on realWhId/realProdId
    const restoredBal = await pool.query<{ physical_qty: string; ledger_qty: string }>(
      `SELECT physical_qty::text, ledger_qty::text FROM inventory_balances WHERE warehouse_id = $1::uuid AND product_id = $2::uuid`,
      [realWhId, realProdId],
    );
    assert.equal(Number(restoredBal.rows[0]!.physical_qty), realOrigPhysical);
    assert.equal(Number(restoredBal.rows[0]!.ledger_qty), realOrigLedger);

    // Verify CloudShop baseline is 100% untouched
    const afterBaseline = await pool.query<{
      cs_sales: number;
      cs_returns: number;
      cs_customers: number;
      active_jobs: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM sales WHERE source = 'cloudshop') AS cs_sales,
        (SELECT count(*)::int FROM returns WHERE source = 'cloudshop') AS cs_returns,
        (SELECT count(*)::int FROM customers WHERE source = 'cloudshop') AS cs_customers,
        (SELECT count(*)::int FROM background_jobs WHERE status IN ('queued', 'running')) AS active_jobs
    `);
    assert.deepEqual(afterBaseline.rows[0], baseline);
  } finally {
    // Safety net: ensure ZERO pre-cutover test data remains even if an assertion fails mid-test
    try {
      await cleanupPreCutoverTestData({
        actorUserId,
        userPermissions: ownerPerms,
        dryRun: false,
        confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
      });
    } catch {
      // ignore cleanup safety errors
    }
  }
});

test.after(async () => {
  await pool.end();
});
