import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import {
  cancelSaleSchema,
  computeSaleLinePricing,
  computeSaleTotals,
  createSaleSchema,
  DEFAULT_ROLE_PERMISSIONS,
  roundHalfUpDiv,
  salesQuerySchema,
} from '../shared/index.ts';
import { salesRouter } from '../backend/src/api/routes/sales.routes.ts';
import { pool, withTransaction } from '../backend/src/infrastructure/database/pool.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  PRE_CUTOVER_CLEANUP_CONFIRMATION,
  cleanupPreCutoverTestData,
} from '../backend/src/services/pre-cutover-cleanup.service.ts';
import {
  cancelSaleService,
  copySaleService,
  createSaleDraftService,
  getSaleDetailService,
  postSaleService,
  returnSaleToDraftService,
  submitSaleForReviewService,
  updateSaleDraftService,
  type SalesActorContext,
} from '../backend/src/services/sales-operational.service.ts';
import { createCostLayerAndSettleDeficitsInTx } from '../backend/src/services/fifo-cost.service.ts';

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function makeActor(
  userId: string,
  role: 'owner' | 'admin' | 'manager' | 'seller' | 'warehouse' | 'finance',
): SalesActorContext {
  return {
    userId,
    roles: [role],
    permissions: DEFAULT_ROLE_PERMISSIONS[role],
    auditSource: 'api',
    requestId: `test-4a3-${randomUUID()}`,
  };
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

test('Stage 4A.3 exact BigInt pricing math & Owner Decision E.1 rules', () => {
  // Half-up division helper
  assert.equal(roundHalfUpDiv(5n, 2n), 3n);
  assert.equal(roundHalfUpDiv(4n, 2n), 2n);
  assert.equal(roundHalfUpDiv(-5n, 2n), -3n);

  // Zero float drift check: 3 * 0.30 = 0.90, 0.1 + 0.2 equivalent
  const lineFloatCheck = computeSaleLinePricing({
    qty: '1.500',
    catalogRetailPrice: '99.99',
    discountPercent: '0',
    customerPersonalDiscountPct: '0',
  });
  // 1.5 * 99.99 = 149.985 -> round half up = 149.99
  assert.equal(lineFloatCheck.grossLineTotal, '149.99');
  assert.equal(lineFloatCheck.discountAmount, '0.00');
  assert.equal(lineFloatCheck.lineTotal, '149.99');
  assert.equal(lineFloatCheck.requiresPriceOverride, false);

  // Attached customer's personal discount allowed without override (E.1)
  const personalDisc = computeSaleLinePricing({
    qty: '2',
    catalogRetailPrice: '500.00',
    customerPersonalDiscountPct: '7.50',
  });
  assert.equal(personalDisc.discountPercent, '7.50');
  assert.equal(personalDisc.discountAmount, '75.00');
  assert.equal(personalDisc.lineTotal, '925.00');
  assert.equal(personalDisc.requiresPriceOverride, false);
  assert.deepEqual(personalDisc.overrideReasons, []);

  // Explicit discount <= personal discount still allowed without override
  const lowerDisc = computeSaleLinePricing({
    qty: '2',
    catalogRetailPrice: '500.00',
    discountPercent: '5.00',
    customerPersonalDiscountPct: '7.50',
  });
  assert.equal(lowerDisc.requiresPriceOverride, false);
  assert.equal(lowerDisc.discountAmount, '50.00');

  // Discount above personal discount triggers override
  const abovePersonal = computeSaleLinePricing({
    qty: '2',
    catalogRetailPrice: '500.00',
    discountPercent: '10.00',
    customerPersonalDiscountPct: '7.50',
  });
  assert.equal(abovePersonal.requiresPriceOverride, true);
  assert.deepEqual(abovePersonal.overrideReasons, ['discount_above_personal']);

  // Manual unit price change triggers override
  const manualPrice = computeSaleLinePricing({
    qty: '1',
    catalogRetailPrice: '1000.00',
    manualUnitPrice: '900.00',
    discountPercent: '0',
    customerPersonalDiscountPct: '0',
  });
  assert.equal(manualPrice.requiresPriceOverride, true);
  assert.deepEqual(manualPrice.overrideReasons, ['manual_unit_price']);

  // Passing manual unit price identical to catalog price does NOT trigger override
  const samePrice = computeSaleLinePricing({
    qty: '1',
    catalogRetailPrice: '1000.00',
    manualUnitPrice: '1000.00',
  });
  assert.equal(samePrice.requiresPriceOverride, false);

  // Missing catalog price requires manual unit price and triggers override
  assert.throws(() =>
    computeSaleLinePricing({
      qty: '1',
      catalogRetailPrice: null,
    }),
  );
  const missingCatalog = computeSaleLinePricing({
    qty: '1',
    catalogRetailPrice: null,
    manualUnitPrice: '350.00',
  });
  assert.equal(missingCatalog.requiresPriceOverride, true);
  assert.deepEqual(missingCatalog.overrideReasons, ['missing_catalog_price']);

  // Totals exact BigInt accumulation + document discount bounds
  const totals = computeSaleTotals(
    [
      { grossLineTotal: '149.99', discountAmount: '0.00', lineTotal: '149.99' },
      { grossLineTotal: '1000.00', discountAmount: '75.00', lineTotal: '925.00' },
    ],
    '24.99',
  );
  assert.equal(totals.subtotalAmount, '1149.99');
  assert.equal(totals.lineDiscountTotal, '75.00');
  assert.equal(totals.documentDiscountAmount, '24.99');
  assert.equal(totals.totalDiscountAmount, '99.99');
  assert.equal(totals.totalAmount, '1050.00');

  assert.throws(() =>
    computeSaleTotals(
      [{ grossLineTotal: '100.00', discountAmount: '0.00', lineTotal: '100.00' }],
      '100.01',
    ),
  );
});

test('Stage 4A.3 Zod schemas & salesRouter RBAC/route contract (no DELETE)', () => {
  const whId = randomUUID();
  const prodId = randomUUID();

  // Valid create payload
  const parsedCreate = createSaleSchema.parse({
    warehouseId: whId,
    channel: 'retail_pos',
    items: [{ productId: prodId, qty: '2.5' }],
  });
  assert.equal(parsedCreate.items.length, 1);

  // Empty items rejected
  assert.throws(() =>
    createSaleSchema.parse({
      warehouseId: whId,
      items: [],
    }),
  );

  // Zero/negative qty rejected
  assert.throws(() =>
    createSaleSchema.parse({
      warehouseId: whId,
      items: [{ productId: prodId, qty: '0' }],
    }),
  );

  // Cancel reason required
  assert.throws(() => cancelSaleSchema.parse({ cancelReason: '   ' }));
  assert.equal(cancelSaleSchema.parse({ cancelReason: 'Ошибка кассира' }).cancelReason, 'Ошибка кассира');

  // Query pageSize capped at 100
  assert.throws(() => salesQuerySchema.parse({ pageSize: 101 }));
  assert.equal(salesQuerySchema.parse({}).pageSize, 25);

  // Inspect router stack: confirm all expected routes exist and NO DELETE route exists (BR-076)
  type Layer = {
    route?: { path: string; methods: Record<string, boolean> };
  };
  const stack = (salesRouter as unknown as { stack: Layer[] }).stack;
  const routes = stack
    .filter((l) => Boolean(l.route))
    .map((l) => ({
      path: l.route!.path,
      methods: Object.keys(l.route!.methods).filter((m) => l.route!.methods[m]),
    }));

  const hasRoute = (method: string, path: string) =>
    routes.some((r) => r.path === path && r.methods.includes(method));

  assert.equal(hasRoute('get', '/summary'), true);
  assert.equal(hasRoute('get', '/warehouses'), true);
  assert.equal(hasRoute('get', '/products/search'), true);
  assert.equal(hasRoute('get', '/customers/search'), true);
  assert.equal(hasRoute('get', '/'), true);
  assert.equal(hasRoute('post', '/'), true);
  assert.equal(hasRoute('get', '/:id'), true);
  assert.equal(hasRoute('patch', '/:id'), true);
  assert.equal(hasRoute('post', '/:id/copy'), true);
  assert.equal(hasRoute('post', '/:id/submit'), true);
  assert.equal(hasRoute('post', '/:id/return-draft'), true);
  assert.equal(hasRoute('post', '/:id/post'), true);
  assert.equal(hasRoute('post', '/:id/cancel'), true);

  // BR-076: strictly NO DELETE endpoints on salesRouter
  assert.equal(
    routes.some((r) => r.methods.includes('delete')),
    false,
    'salesRouter must not expose DELETE endpoints (BR-076)',
  );
});

test('Stage 4A.3 live PostgreSQL end-to-end sales lifecycle, E.1, FIFO, BR-022 & invariants', async (t) => {
  const ready = await isMigration0014Applied();
  if (!ready) {
    t.skip('Migration 0014 is not applied on the currently bound database (requires Neon DB with 0014).');
    return;
  }

  const tag = `t4a3_${randomUUID().slice(0, 8)}`;
  const ownerUserId = randomUUID();
  const sellerUserId = randomUUID();
  const warehouseId = randomUUID();
  const productFifoId = randomUUID();
  const productNoCostId = randomUUID();
  const productTemplateId = randomUUID();
  const activeCustomerId = randomUUID();
  const archivedCustomerId = randomUUID();
  const mergedCustomerId = randomUUID();
  const historicalSaleId = randomUUID();

  try {
    // Seed minimal isolated test fixtures inside a single transaction
    await withTransaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO users (id, email, full_name, password_hash, is_active)
        VALUES
          (${ownerUserId}::uuid, ${`${tag}_owner@example.test`}, 'Owner Test', 'hash', true),
          (${sellerUserId}::uuid, ${`${tag}_seller@example.test`}, 'Seller Test', 'hash', true)
      `);

      await tx.execute(sql`
        INSERT INTO warehouses (id, source, code, name, is_active, is_pre_cutover_test)
        VALUES (${warehouseId}::uuid, 'erp', ${`WH_${tag}`}, ${`Test Warehouse ${tag}`}, true, true)
      `);

      await tx.execute(sql`
        INSERT INTO products (id, source, name, sku, unit, product_kind, retail_price, is_active, is_deleted_externally)
        VALUES
          (${productFifoId}::uuid, 'erp', ${`FIFO Item ${tag}`}, ${`SKU-F-${tag}`}, 'шт', 'simple', 1000.00, true, false),
          (${productNoCostId}::uuid, 'erp', ${`NoCost Item ${tag}`}, ${`SKU-N-${tag}`}, 'шт', 'simple', 500.00, true, false),
          (${productTemplateId}::uuid, 'erp', ${`Template ${tag}`}, ${`SKU-T-${tag}`}, 'шт', 'parent_template', 100.00, true, false)
      `);

      await tx.execute(sql`
        INSERT INTO inventory_balances (product_id, warehouse_id, physical_qty, ledger_qty, external_sync_status)
        VALUES
          (${productFifoId}::uuid, ${warehouseId}::uuid, 5.000, 5.000, 'ok'),
          (${productNoCostId}::uuid, ${warehouseId}::uuid, 0.000, 0.000, 'unknown')
      `);

      // Two FIFO layers via real service: 2 @ 400.00, then 3 @ 600.00
      const seedLayers = [
        { qty: '2.000', unitCost: '400.00', receivedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
        { qty: '3.000', unitCost: '600.00', receivedAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000) },
      ];
      for (const layer of seedLayers) {
        const seedDocId = randomUUID();
        const movRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            source, warehouse_id, product_id, movement_type, qty_delta, unit_cost, cost_source,
            document_type, document_id, occurred_at, is_reversal, is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            'erp', ${warehouseId}::uuid, ${productFifoId}::uuid, 'purchase_receipt',
            ${layer.qty}::numeric(14,3), ${layer.unitCost}::numeric(14,2), 'erp_calculated',
            'purchase_receipt', ${seedDocId}::uuid, ${layer.receivedAt.toISOString()}::timestamptz,
            FALSE, TRUE, ${ownerUserId}::uuid
          )
          RETURNING id
        `);
        const movId = normalizeRows<{ id: string }>(movRes)[0]!.id;
        await createCostLayerAndSettleDeficitsInTx(tx, {
          warehouseId,
          productId: productFifoId,
          sourceMovementId: movId,
          documentType: 'purchase_receipt',
          documentId: seedDocId,
          layerKind: 'purchase_receipt',
          receivedAt: layer.receivedAt,
          qty: layer.qty,
          unitCost: layer.unitCost,
          costSource: 'erp_calculated',
          isPreCutoverTest: true,
          actorUserId: ownerUserId,
          auditSource: 'api',
          requestId: `seed-4a3-${tag}`,
        });
      }

      await tx.execute(sql`
        INSERT INTO customers (id, source, full_name, personal_discount_pct, is_active, is_pre_cutover_test)
        VALUES
          (${activeCustomerId}::uuid, 'erp', ${`Active Buyer ${tag}`}, 10.00, true, true),
          (${archivedCustomerId}::uuid, 'erp', ${`Archived Buyer ${tag}`}, 5.00, false, true),
          (${mergedCustomerId}::uuid, 'erp', ${`Merged Buyer ${tag}`}, 5.00, false, true)
      `);
      await tx.execute(sql`
        UPDATE customers SET merged_into_customer_id = ${activeCustomerId}::uuid
        WHERE id = ${mergedCustomerId}::uuid
      `);

      // Historical CloudShop sale (immutable; chk_sales_pre_cutover_erp_only requires is_pre_cutover_test = false)
      await tx.execute(sql`
        INSERT INTO sales (
          id, sale_number, channel, source, status, warehouse_id, sold_at,
          subtotal_amount, discount_amount, total_amount, is_pre_cutover_test
        )
        VALUES (
          ${historicalSaleId}::uuid, ${`CS-${tag}`}, 'retail_pos', 'cloudshop', 'posted',
          ${warehouseId}::uuid, now() - interval '5 days', 100.00, 0.00, 100.00, false
        )
      `);
    });

    const owner = makeActor(ownerUserId, 'owner');
    const seller = makeActor(sellerUserId, 'seller');

    // 1. Seller cannot override price (E.1 -> 403 PRICE_OVERRIDE_FORBIDDEN)
    await assert.rejects(
      () =>
        createSaleDraftService(seller, {
          warehouseId,
          items: [{ productId: productFifoId, qty: '1', unitPrice: '800.00' }],
        }),
      (err: unknown) => err instanceof AppError && err.code === 'PRICE_OVERRIDE_FORBIDDEN',
    );

    // 2. Seller CAN apply attached active customer's personal discount (10%)
    const idempKey = `idemp-${tag}-1`;
    const created = await createSaleDraftService(seller, {
      warehouseId,
      customerId: activeCustomerId,
      idempotencyKey: idempKey,
      items: [{ productId: productFifoId, qty: '3' }],
    });
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.sale.subtotalAmount, '3000.00');
    assert.equal(created.sale.discountAmount, '300.00');
    assert.equal(created.sale.totalAmount, '2700.00');
    assert.equal(created.sale.costVisible, false);

    // 3. Idempotent replay returns exact same sale without creating duplicate
    const replayed = await createSaleDraftService(seller, {
      warehouseId,
      customerId: activeCustomerId,
      idempotencyKey: idempKey,
      items: [{ productId: productFifoId, qty: '3' }],
    });
    assert.equal(replayed.idempotentReplay, true);
    assert.equal(replayed.sale.id, created.sale.id);

    // 4. Template product, archived customer, merged customer rejected
    await assert.rejects(
      () =>
        createSaleDraftService(owner, {
          warehouseId,
          items: [{ productId: productTemplateId, qty: '1' }],
        }),
      (err: unknown) => err instanceof AppError,
    );
    await assert.rejects(
      () =>
        createSaleDraftService(owner, {
          warehouseId,
          customerId: archivedCustomerId,
          items: [{ productId: productFifoId, qty: '1' }],
        }),
      (err: unknown) => err instanceof AppError,
    );
    await assert.rejects(
      () =>
        createSaleDraftService(owner, {
          warehouseId,
          customerId: mergedCustomerId,
          items: [{ productId: productFifoId, qty: '1' }],
        }),
      (err: unknown) => err instanceof AppError,
    );

    // 5. Optimistic locking conflict on update
    await assert.rejects(
      () =>
        updateSaleDraftService(owner, created.sale.id, {
          expectedVersion: 99,
          note: 'conflict test',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'DOCUMENT_VERSION_CONFLICT',
    );

    // 6. Lifecycle: draft -> pending_review -> draft -> post
    const submitted = await submitSaleForReviewService(seller, created.sale.id, {
      expectedVersion: created.sale.version,
    });
    assert.equal(submitted.status, 'pending_review');
    const returned = await returnSaleToDraftService(seller, created.sale.id, {
      expectedVersion: submitted.version,
    });
    assert.equal(returned.status, 'draft');

    // 7. FIFO multi-layer post (3 units: 2 @ 400 + 1 @ 600 = 1400.00 cost)
    const posted = await postSaleService(owner, created.sale.id, {
      expectedVersion: returned.version,
    });
    assert.equal(posted.sale.status, 'posted');
    assert.equal(posted.sale.totalCost, '1400.00');
    assert.equal(posted.sale.costCompleteness, 'full');
    assert.equal(posted.sale.grossMargin, '1300.00');

    // Seller sees masked cost even on posted sale
    const sellerView = await getSaleDetailService(seller, created.sale.id);
    assert.equal(sellerView.costVisible, false);
    assert.equal(sellerView.totalCost, null);
    assert.equal(sellerView.grossMargin, null);

    // 8. BR-038 double post rejected
    await assert.rejects(
      () => postSaleService(owner, created.sale.id, {}),
      (err: unknown) => err instanceof AppError && err.code === 'DOCUMENT_ALREADY_POSTED',
    );

    // 9. BR-022 negative stock confirmation + BR-033 NULL cost when missing
    const negDraft = await createSaleDraftService(owner, {
      warehouseId,
      items: [{ productId: productNoCostId, qty: '2' }],
    });
    await assert.rejects(
      () => postSaleService(owner, negDraft.sale.id, {}),
      (err: unknown) =>
        err instanceof AppError && err.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED',
    );
    const negPosted = await postSaleService(owner, negDraft.sale.id, {
      confirmNegativeStock: true,
      negativeStockReason: 'test override',
    });
    assert.equal(negPosted.negativeStockConfirmed, true);
    assert.equal(negPosted.sale.totalCost, null);
    assert.equal(negPosted.sale.costCompleteness, 'missing');
    assert.ok(negPosted.sale.negativeQueueEntries.length >= 1);

    // 10. Cancel negative sale reverses movements & settles BR-022 queue (Invariant 5.1)
    const negCancelled = await cancelSaleService(owner, negDraft.sale.id, {
      cancelReason: 'Тестовая отмена BR-022',
    });
    assert.equal(negCancelled.status, 'cancelled');

    // 11. Historical CloudShop sale cannot be cancelled
    await assert.rejects(
      () => cancelSaleService(owner, historicalSaleId, { cancelReason: 'nope' }),
      (err: unknown) => err instanceof AppError && err.code === 'HISTORICAL_DOCUMENT_IMMUTABLE',
    );

    // 12. Copy historical sale into fresh ERP draft works
    const copied = await copySaleService(seller, historicalSaleId);
    assert.equal(copied.source, 'erp');
    assert.equal(copied.status, 'draft');
    assert.equal(copied.copiedFromId, historicalSaleId);

    // 13. Active non-cancelled return blocks cancelling posted sale
    await withTransaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO returns (
          return_number, return_type, original_sale_id, warehouse_id, source, status,
          returned_at, total_amount, is_pre_cutover_test
        )
        VALUES (
          ${`RT-${tag}`}, 'customer_return', ${created.sale.id}::uuid, ${warehouseId}::uuid, 'erp', 'draft',
          now(), 100.00, true
        )
      `);
    });
    await assert.rejects(
      () => cancelSaleService(owner, created.sale.id, { cancelReason: 'blocked by return' }),
      (err: unknown) => err instanceof AppError && err.code === 'SALE_HAS_ACTIVE_RETURNS',
    );
  } finally {
    // Clean up pre-cutover test data via official cleanup service if possible
    try {
      await cleanupPreCutoverTestData({
        actorUserId: ownerUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: false,
        confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
      });
    } catch {
      // Best-effort cleanup of fixture records
    }
    await pool.query(`DELETE FROM returns WHERE return_number LIKE $1`, [`RT-${tag}%`]).catch(() => {});
    await pool.query(`DELETE FROM sales WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM inventory_cost_layers WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM stock_movements WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM inventory_balances WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM customers WHERE id = ANY($1::uuid[])`, [[activeCustomerId, archivedCustomerId, mergedCustomerId]]).catch(() => {});
    await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [[productFifoId, productNoCostId, productTemplateId]]).catch(() => {});
    await pool.query(`DELETE FROM warehouses WHERE id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ownerUserId, sellerUserId]]).catch(() => {});
  }
});
