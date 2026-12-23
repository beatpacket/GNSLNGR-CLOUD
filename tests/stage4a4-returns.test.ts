import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import {
  cancelReturnSchema,
  computeEffectiveSaleItemUnitPrice,
  computeReturnLinePricing,
  computeReturnTotal,
  createReturnSchema,
  DEFAULT_ROLE_PERMISSIONS,
  returnSaleSearchQuerySchema,
  returnsQuerySchema,
} from '../shared/index.ts';
import { returnsRouter } from '../backend/src/api/routes/returns.routes.ts';
import { pool, withTransaction } from '../backend/src/infrastructure/database/pool.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  PRE_CUTOVER_CLEANUP_CONFIRMATION,
  cleanupPreCutoverTestData,
} from '../backend/src/services/pre-cutover-cleanup.service.ts';
import {
  cancelReturnService,
  copyReturnService,
  createReturnDraftService,
  getReturnDetailService,
  getReturnableSaleDetailService,
  postReturnService,
  returnReturnToDraftService,
  submitReturnForReviewService,
  updateReturnDraftService,
  type ReturnsActorContext,
} from '../backend/src/services/returns-operational.service.ts';
import {
  createSaleDraftService,
  postSaleService,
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
): ReturnsActorContext & SalesActorContext {
  return {
    userId,
    roles: [role],
    permissions: DEFAULT_ROLE_PERMISSIONS[role],
    auditSource: 'api',
    requestId: `test-4a4-${randomUUID()}`,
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

test('Stage 4A.4 exact BigInt pricing math, penny-drift elimination & E.1 rules', () => {
  // Effective unit price from discounted sale line: 3 items for 100.00 -> 33.33
  assert.equal(computeEffectiveSaleItemUnitPrice('3.000', '100.00'), '33.33');
  assert.equal(computeEffectiveSaleItemUnitPrice('2.000', '199.99'), '100.00'); // 99.995 -> half-up 100.00

  // Partial return 1 of 3 at 33.33 -> 33.33
  const p1 = computeReturnLinePricing({
    qty: '1',
    defaultUnitPrice: '33.33',
  });
  assert.equal(p1.unitPrice, '33.33');
  assert.equal(p1.lineTotal, '33.33');
  assert.equal(p1.requiresPriceOverride, false);
  assert.equal(p1.overrideReason, null);

  // Partial return 2 of 3 at 33.33 -> 33.33 (cumulative refunded = 66.66)
  const p2 = computeReturnLinePricing({
    qty: '1',
    defaultUnitPrice: '33.33',
  });
  assert.equal(p2.lineTotal, '33.33');

  // Final partial return 3 of 3 uses exactRemainingAmount = 33.34 (eliminates 1-kopeck drift!)
  const p3 = computeReturnLinePricing({
    qty: '1',
    defaultUnitPrice: '33.33',
    exactRemainingAmount: '33.34',
    isReturningExactRemaining: true,
  });
  assert.equal(p3.lineTotal, '33.34');
  assert.equal(p3.requiresPriceOverride, false);
  assert.equal(computeReturnTotal([p1, p2, p3]), '100.00');

  // Fractional qty rounding half-up: 1.500 * 99.99 = 149.985 -> 149.99
  const frac = computeReturnLinePricing({
    qty: '1.500',
    defaultUnitPrice: '99.99',
  });
  assert.equal(frac.lineTotal, '149.99');

  // Manual price override triggers E.1 requirement and ignores exactRemainingAmount
  const overridden = computeReturnLinePricing({
    qty: '1',
    defaultUnitPrice: '33.33',
    manualUnitPrice: '25.00',
    exactRemainingAmount: '33.34',
    isReturningExactRemaining: true,
  });
  assert.equal(overridden.requiresPriceOverride, true);
  assert.equal(overridden.overrideReason, 'manual_unit_price');
  assert.equal(overridden.unitPrice, '25.00');
  assert.equal(overridden.lineTotal, '25.00');

  // Passing manual price equal to default price does NOT require override
  const samePrice = computeReturnLinePricing({
    qty: '2',
    defaultUnitPrice: '50.00',
    manualUnitPrice: '50.00',
  });
  assert.equal(samePrice.requiresPriceOverride, false);

  // Missing default price requires manual price and triggers E.1
  assert.throws(() =>
    computeReturnLinePricing({
      qty: '1',
      defaultUnitPrice: null,
    }),
  );
  const missingDefault = computeReturnLinePricing({
    qty: '1',
    defaultUnitPrice: null,
    manualUnitPrice: '120.00',
  });
  assert.equal(missingDefault.requiresPriceOverride, true);
  assert.equal(missingDefault.overrideReason, 'missing_default_price');
  assert.equal(missingDefault.lineTotal, '120.00');

  // Negative/zero qty rejected
  assert.throws(() => computeReturnLinePricing({ qty: '0', defaultUnitPrice: '10.00' }));
  assert.throws(() => computeReturnLinePricing({ qty: '-1', defaultUnitPrice: '10.00' }));
});

test('Stage 4A.4 Zod schemas & returnsRouter RBAC/route contract (no DELETE)', () => {
  const whId = randomUUID();
  const prodId = randomUUID();
  const saleId = randomUUID();
  const saleItemId = randomUUID();

  // Valid linked return create payload
  const parsedCreate = createReturnSchema.parse({
    originalSaleId: saleId,
    warehouseId: whId,
    refundMethodSummary: 'cash',
    reasonCode: 'wrong_size',
    items: [
      {
        originalSaleItemId: saleItemId,
        productId: prodId,
        qty: '1.5',
        itemCondition: 'sellable',
        restockDecision: 'restock',
      },
    ],
  });
  assert.equal(parsedCreate.items.length, 1);

  // Empty items rejected
  assert.throws(() =>
    createReturnSchema.parse({
      warehouseId: whId,
      items: [],
    }),
  );

  // Zero qty rejected
  assert.throws(() =>
    createReturnSchema.parse({
      warehouseId: whId,
      items: [{ productId: prodId, qty: '0' }],
    }),
  );

  // Cancel reason required
  assert.throws(() => cancelReturnSchema.parse({ cancelReason: '   ' }));
  assert.equal(
    cancelReturnSchema.parse({ cancelReason: 'Ошибка оформления' }).cancelReason,
    'Ошибка оформления',
  );

  // Query bounds
  assert.throws(() => returnsQuerySchema.parse({ pageSize: 101 }));
  assert.equal(returnsQuerySchema.parse({}).pageSize, 25);
  assert.equal(returnSaleSearchQuerySchema.parse({ q: 'SL-' }).limit, 15);
  assert.throws(() => returnSaleSearchQuerySchema.parse({ q: 'SL-', limit: 50 }));

  // Inspect router stack: verify route ordering & NO DELETE endpoints (BR-076)
  type Layer = {
    route?: { path: string; methods: Record<string, boolean> };
  };
  const stack = (returnsRouter as unknown as { stack: Layer[] }).stack;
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
  assert.equal(hasRoute('get', '/sales/search'), true);
  assert.equal(hasRoute('get', '/sales/:saleId/returnable'), true);
  assert.equal(hasRoute('get', '/'), true);
  assert.equal(hasRoute('post', '/'), true);
  assert.equal(hasRoute('get', '/:id'), true);
  assert.equal(hasRoute('patch', '/:id'), true);
  assert.equal(hasRoute('post', '/:id/copy'), true);
  assert.equal(hasRoute('post', '/:id/submit'), true);
  assert.equal(hasRoute('post', '/:id/return-draft'), true);
  assert.equal(hasRoute('post', '/:id/post'), true);
  assert.equal(hasRoute('post', '/:id/cancel'), true);

  // Static routes must precede /:id
  const detailIdx = routes.findIndex((r) => r.path === '/:id' && r.methods.includes('get'));
  assert.ok(routes.findIndex((r) => r.path === '/summary') < detailIdx);
  assert.ok(routes.findIndex((r) => r.path === '/warehouses') < detailIdx);
  assert.ok(routes.findIndex((r) => r.path === '/sales/search') < detailIdx);
  assert.ok(routes.findIndex((r) => r.path === '/sales/:saleId/returnable') < detailIdx);

  // BR-076: strictly NO DELETE endpoints on returnsRouter
  assert.equal(
    routes.some((r) => r.methods.includes('delete')),
    false,
    'returnsRouter must not expose DELETE endpoints (BR-076)',
  );

  // RBAC matrix check for Owner Decision E.2
  assert.equal(DEFAULT_ROLE_PERMISSIONS.seller.includes('sales.return_without_sale'), false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.manager.includes('sales.return_without_sale'), true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.includes('sales.return_without_sale'), true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.owner.includes('sales.return_without_sale'), true);
});

test('Stage 4A.4 live PostgreSQL end-to-end returns lifecycle, E.2, FIFO, E.4 rollback & invariants', async (t) => {
  const ready = await isMigration0014Applied();
  if (!ready) {
    t.skip('Migration 0014 is not applied on the currently bound database (requires Neon DB with 0014).');
    return;
  }

  const tag = `t4a4_${randomUUID().slice(0, 8)}`;
  const ownerUserId = randomUUID();
  const managerUserId = randomUUID();
  const sellerUserId = randomUUID();
  const warehouseId = randomUUID();
  const productDriftId = randomUUID();
  const productWriteOffId = randomUUID();
  const productDownstreamId = randomUUID();
  const productNoCostId = randomUUID();
  const productTemplateId = randomUUID();
  const customerId = randomUUID();
  const historicalReturnId = randomUUID();

  try {
    await withTransaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO users (id, email, full_name, password_hash, is_active)
        VALUES
          (${ownerUserId}::uuid, ${`${tag}_owner@example.test`}, 'Owner 4A4', 'hash', true),
          (${managerUserId}::uuid, ${`${tag}_manager@example.test`}, 'Manager 4A4', 'hash', true),
          (${sellerUserId}::uuid, ${`${tag}_seller@example.test`}, 'Seller 4A4', 'hash', true)
      `);

      await tx.execute(sql`
        INSERT INTO warehouses (id, source, code, name, is_active, is_pre_cutover_test)
        VALUES (${warehouseId}::uuid, 'erp', ${`WH_${tag}`}, ${`Test WH ${tag}`}, true, true)
      `);

      await tx.execute(sql`
        INSERT INTO products (id, source, name, sku, unit, product_kind, retail_price, is_active, is_deleted_externally)
        VALUES
          (${productDriftId}::uuid, 'erp', ${`Drift Item ${tag}`}, ${`SKU-D-${tag}`}, 'шт', 'simple', 100.00, true, false),
          (${productWriteOffId}::uuid, 'erp', ${`WriteOff Item ${tag}`}, ${`SKU-W-${tag}`}, 'шт', 'simple', 250.00, true, false),
          (${productDownstreamId}::uuid, 'erp', ${`Downstream Item ${tag}`}, ${`SKU-C-${tag}`}, 'шт', 'simple', 500.00, true, false),
          (${productNoCostId}::uuid, 'erp', ${`NoCost Item ${tag}`}, ${`SKU-N-${tag}`}, 'шт', 'simple', 300.00, true, false),
          (${productTemplateId}::uuid, 'erp', ${`Template ${tag}`}, ${`SKU-T-${tag}`}, 'шт', 'parent_template', 100.00, true, false)
      `);

      await tx.execute(sql`
        INSERT INTO inventory_balances (product_id, warehouse_id, physical_qty, ledger_qty, external_sync_status)
        VALUES
          (${productDriftId}::uuid, ${warehouseId}::uuid, 3.000, 3.000, 'ok'),
          (${productWriteOffId}::uuid, ${warehouseId}::uuid, 2.000, 2.000, 'ok'),
          (${productDownstreamId}::uuid, ${warehouseId}::uuid, 2.000, 2.000, 'ok'),
          (${productNoCostId}::uuid, ${warehouseId}::uuid, 0.000, 0.000, 'unknown')
      `);

      const seedLayers: Array<{ productId: string; qty: string; unitCost: string }> = [
        { productId: productDriftId, qty: '3.000', unitCost: '20.00' },
        { productId: productWriteOffId, qty: '2.000', unitCost: '100.00' },
        { productId: productDownstreamId, qty: '2.000', unitCost: '200.00' },
      ];
      const seedDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
      for (const layer of seedLayers) {
        const seedDocId = randomUUID();
        const movRes = await tx.execute(sql`
          INSERT INTO stock_movements (
            source, warehouse_id, product_id, movement_type, qty_delta, unit_cost, cost_source,
            document_type, document_id, occurred_at, is_reversal, is_pre_cutover_test, created_by_user_id
          )
          VALUES (
            'erp', ${warehouseId}::uuid, ${layer.productId}::uuid, 'purchase_receipt',
            ${layer.qty}::numeric(14,3), ${layer.unitCost}::numeric(14,2), 'erp_calculated',
            'purchase_receipt', ${seedDocId}::uuid, ${seedDate.toISOString()}::timestamptz,
            FALSE, TRUE, ${ownerUserId}::uuid
          )
          RETURNING id
        `);
        const movId = normalizeRows<{ id: string }>(movRes)[0]!.id;
        await createCostLayerAndSettleDeficitsInTx(tx, {
          warehouseId,
          productId: layer.productId,
          sourceMovementId: movId,
          documentType: 'purchase_receipt',
          documentId: seedDocId,
          layerKind: 'purchase_receipt',
          receivedAt: seedDate,
          qty: layer.qty,
          unitCost: layer.unitCost,
          costSource: 'erp_calculated',
          isPreCutoverTest: true,
          actorUserId: ownerUserId,
          auditSource: 'api',
          requestId: `seed-4a4-${tag}`,
        });
      }

      await tx.execute(sql`
        INSERT INTO customers (id, source, full_name, personal_discount_pct, is_active, is_pre_cutover_test)
        VALUES (${customerId}::uuid, 'erp', ${`Buyer ${tag}`}, 0.00, true, true)
      `);

      // Historical CloudShop return (immutable; chk_returns_pre_cutover_erp_only requires is_pre_cutover_test = false)
      await tx.execute(sql`
        INSERT INTO returns (
          id, return_number, return_type, warehouse_id, source, status,
          returned_at, total_amount, is_pre_cutover_test
        )
        VALUES (
          ${historicalReturnId}::uuid, ${`CS-RT-${tag}`}, 'customer_return',
          ${warehouseId}::uuid, 'cloudshop', 'posted', now() - interval '4 days', 150.00, false
        )
      `);
    });

    const owner = makeActor(ownerUserId, 'owner');
    const manager = makeActor(managerUserId, 'manager');
    const seller = makeActor(sellerUserId, 'seller');

    // Create & post a sale with 3x productDriftId for exact total 100.00 (manual override by owner)
    // and 1x productWriteOffId for 250.00, plus 2x productDownstreamId for 1000.00
    const saleDraft = await createSaleDraftService(owner, {
      warehouseId,
      customerId,
      items: [
        { productId: productDriftId, qty: '3', unitPrice: '33.33' }, // line_total = 99.99 -> use 100.00 via next test
        { productId: productWriteOffId, qty: '1' },
        { productId: productDownstreamId, qty: '2' },
      ],
    });
    const postedSale = await postSaleService(owner, saleDraft.sale.id, {
      expectedVersion: saleDraft.sale.version,
    });
    // Force exact line_total = 100.00 on drift item to test penny-drift elimination on 3 partial returns
    const driftSaleItem = postedSale.sale.items.find((i) => i.productId === productDriftId)!;
    const writeOffSaleItem = postedSale.sale.items.find((i) => i.productId === productWriteOffId)!;
    const downstreamSaleItem = postedSale.sale.items.find((i) => i.productId === productDownstreamId)!;
    await pool.query(`UPDATE sale_items SET line_total = 100.00 WHERE id = $1`, [driftSaleItem.id]);

    // Capture original sale_items.unit_cost to assert returns NEVER mutate it
    const origDriftCost = driftSaleItem.unitCost;
    assert.equal(origDriftCost, '20.00');

    // 1. Check returnable sale detail (seller gets masked unitCost)
    const sellerReturnable = await getReturnableSaleDetailService(seller, postedSale.sale.id);
    const sellerDriftLine = sellerReturnable.items.find((i) => i.saleItemId === driftSaleItem.id)!;
    assert.equal(sellerDriftLine.remainingQty, '3.000');
    assert.equal(sellerDriftLine.unitCost, null);
    assert.equal(sellerDriftLine.effectiveUnitPrice, '33.33');

    // 2. Exceeding qty rejected (409 RETURN_QTY_EXCEEDED)
    await assert.rejects(
      () =>
        createReturnDraftService(seller, {
          originalSaleId: postedSale.sale.id,
          items: [
            {
              originalSaleItemId: driftSaleItem.id,
              productId: productDriftId,
              qty: '4',
            },
          ],
        }),
      (err: unknown) => err instanceof AppError && err.code === 'RETURN_QTY_EXCEEDED',
    );

    // 3. E.1: seller cannot override return unitPrice
    await assert.rejects(
      () =>
        createReturnDraftService(seller, {
          originalSaleId: postedSale.sale.id,
          items: [
            {
              originalSaleItemId: driftSaleItem.id,
              productId: productDriftId,
              qty: '1',
              unitPrice: '50.00',
            },
          ],
        }),
      (err: unknown) => err instanceof AppError && err.code === 'PRICE_OVERRIDE_FORBIDDEN',
    );

    // 4. E.2: seller CANNOT create return without original sale (403 RETURN_WITHOUT_SALE_FORBIDDEN)
    await assert.rejects(
      () =>
        createReturnDraftService(seller, {
          warehouseId,
          reasonNote: 'Попытка без чека',
          items: [{ productId: productDriftId, qty: '1' }],
        }),
      (err: unknown) => err instanceof AppError && err.code === 'RETURN_WITHOUT_SALE_FORBIDDEN',
    );

    // 5. E.2: manager/owner MUST provide reasonNote for unlinked return (400 RETURN_REASON_REQUIRED)
    await assert.rejects(
      () =>
        createReturnDraftService(manager, {
          warehouseId,
          reasonNote: '   ',
          items: [{ productId: productDriftId, qty: '1' }],
        }),
      (err: unknown) => err instanceof AppError && err.code === 'RETURN_REASON_REQUIRED',
    );

    // 6. Unlinked return by manager succeeds with honest NULL cost & rejects parent_template
    await assert.rejects(
      () =>
        createReturnDraftService(manager, {
          warehouseId,
          reasonNote: 'Шаблон',
          items: [{ productId: productTemplateId, qty: '1' }],
        }),
      (err: unknown) => err instanceof AppError,
    );
    const unlinked = await createReturnDraftService(manager, {
      warehouseId,
      reasonCode: 'changed_mind',
      reasonNote: 'Клиент потерял чек',
      items: [{ productId: productNoCostId, qty: '1', restockDecision: 'restock' }],
    });
    assert.equal(unlinked.returnDoc.totalCost, null);
    assert.equal(unlinked.returnDoc.items[0]?.unitCost, null);
    assert.equal(unlinked.returnDoc.items[0]?.costSource, 'unknown');
    const unlinkedPosted = await postReturnService(manager, unlinked.returnDoc.id, {
      expectedVersion: unlinked.returnDoc.version,
    });
    assert.equal(unlinkedPosted.returnDoc.status, 'posted');
    assert.equal(unlinkedPosted.returnDoc.totalCost, null);
    assert.equal(unlinkedPosted.returnDoc.costCompleteness, 'missing');

    // 7. Create return 1/3 with idempotency, test replay, optimistic locking, lifecycle
    const idempKey = `rt-idemp-${tag}-1`;
    const r1 = await createReturnDraftService(seller, {
      originalSaleId: postedSale.sale.id,
      idempotencyKey: idempKey,
      items: [{ originalSaleItemId: driftSaleItem.id, productId: productDriftId, qty: '1' }],
    });
    assert.equal(r1.idempotentReplay, false);
    assert.equal(r1.returnDoc.totalAmount, '33.33');
    assert.equal(r1.returnDoc.costVisible, false);

    const r1Replay = await createReturnDraftService(seller, {
      originalSaleId: postedSale.sale.id,
      idempotencyKey: idempKey,
      items: [{ originalSaleItemId: driftSaleItem.id, productId: productDriftId, qty: '1' }],
    });
    assert.equal(r1Replay.idempotentReplay, true);
    assert.equal(r1Replay.returnDoc.id, r1.returnDoc.id);

    await assert.rejects(
      () =>
        updateReturnDraftService(owner, r1.returnDoc.id, {
          expectedVersion: 99,
          reasonNote: 'conflict',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'DOCUMENT_VERSION_CONFLICT',
    );

    const r1Sub = await submitReturnForReviewService(seller, r1.returnDoc.id, {
      expectedVersion: r1.returnDoc.version,
    });
    assert.equal(r1Sub.status, 'pending_review');
    const r1Back = await returnReturnToDraftService(seller, r1.returnDoc.id, {
      expectedVersion: r1Sub.version,
    });
    assert.equal(r1Back.status, 'draft');

    // Post return 1/3 (owner) -> creates customer_return movement & FIFO layer @ 20.00
    const r1Posted = await postReturnService(owner, r1.returnDoc.id, {
      expectedVersion: r1Back.version,
      idempotencyKey: `post-${tag}-1`,
    });
    assert.equal(r1Posted.returnDoc.status, 'posted');
    assert.equal(r1Posted.restockedLinesCount, 1);
    assert.equal(r1Posted.returnDoc.totalCost, '20.00');
    assert.equal(r1Posted.returnDoc.movements.length, 1);
    assert.equal(r1Posted.returnDoc.costLayers.length, 1);

    // Double post rejected (BR-038)
    await assert.rejects(
      () => postReturnService(owner, r1.returnDoc.id, {}),
      (err: unknown) => err instanceof AppError && err.code === 'DOCUMENT_ALREADY_POSTED',
    );

    // 8. Partial return 2/3 (33.33) and final partial return 3/3 (exact remaining 33.34!)
    const r2 = await createReturnDraftService(owner, {
      originalSaleId: postedSale.sale.id,
      items: [{ originalSaleItemId: driftSaleItem.id, productId: productDriftId, qty: '1' }],
    });
    assert.equal(r2.returnDoc.totalAmount, '33.33');
    await postReturnService(owner, r2.returnDoc.id, { expectedVersion: r2.returnDoc.version });

    const r3 = await createReturnDraftService(owner, {
      originalSaleId: postedSale.sale.id,
      items: [{ originalSaleItemId: driftSaleItem.id, productId: productDriftId, qty: '1' }],
    });
    assert.equal(r3.returnDoc.totalAmount, '33.34'); // Zero penny drift: 33.33 + 33.33 + 33.34 = 100.00
    await postReturnService(owner, r3.returnDoc.id, { expectedVersion: r3.returnDoc.version });

    // Fourth return attempt rejected (remainingQty === 0)
    await assert.rejects(
      () =>
        createReturnDraftService(owner, {
          originalSaleId: postedSale.sale.id,
          items: [{ originalSaleItemId: driftSaleItem.id, productId: productDriftId, qty: '1' }],
        }),
      (err: unknown) => err instanceof AppError && err.code === 'RETURN_QTY_EXCEEDED',
    );

    // Verify original sale_items.unit_cost was NEVER mutated
    const origCostAfter = await pool.query<{ unit_cost: string }>(
      `SELECT unit_cost::numeric(14,2)::text AS unit_cost FROM sale_items WHERE id = $1`,
      [driftSaleItem.id],
    );
    assert.equal(origCostAfter.rows[0]?.unit_cost, origDriftCost);

    // 9. write_off decision creates NO stock movement and NO FIFO layer
    const rWriteOff = await createReturnDraftService(owner, {
      originalSaleId: postedSale.sale.id,
      items: [
        {
          originalSaleItemId: writeOffSaleItem.id,
          productId: productWriteOffId,
          qty: '1',
          itemCondition: 'damaged',
          restockDecision: 'write_off',
        },
      ],
    });
    const rWriteOffPosted = await postReturnService(owner, rWriteOff.returnDoc.id, {
      expectedVersion: rWriteOff.returnDoc.version,
    });
    assert.equal(rWriteOffPosted.restockedLinesCount, 0);
    assert.equal(rWriteOffPosted.returnDoc.movements.length, 0);
    assert.equal(rWriteOffPosted.returnDoc.costLayers.length, 0);
    // Cancelling write_off return succeeds cleanly with allowNoMovementsOnPosted
    const rWriteOffCancelled = await cancelReturnService(owner, rWriteOff.returnDoc.id, {
      cancelReason: 'Тестовая отмена списания',
    });
    assert.equal(rWriteOffCancelled.status, 'cancelled');

    // 10. Safe cancellation with untouched BR-022 queue settlement rollback (Policy 4A / E.4)
    const r1Cancelled = await cancelReturnService(owner, r1.returnDoc.id, {
      cancelReason: 'Тестовая отмена возврата',
    });
    assert.equal(r1Cancelled.status, 'cancelled');
    const r1Detail = await getReturnDetailService(owner, r1.returnDoc.id);
    assert.ok(r1Detail.costLayers.every((l) => l.isVoided));

    // 11. Cancellation blocked when customer_return FIFO layer is consumed downstream (409 COST_LAYER_ALREADY_CONSUMED)
    const rDownstream = await createReturnDraftService(owner, {
      originalSaleId: postedSale.sale.id,
      items: [
        {
          originalSaleItemId: downstreamSaleItem.id,
          productId: productDownstreamId,
          qty: '1',
          restockDecision: 'restock',
        },
      ],
    });
    await postReturnService(owner, rDownstream.returnDoc.id, {
      expectedVersion: rDownstream.returnDoc.version,
    });
    // Sell the returned item downstream so its FIFO layer is consumed
    const resoldDraft = await createSaleDraftService(owner, {
      warehouseId,
      items: [{ productId: productDownstreamId, qty: '1' }],
    });
    await postSaleService(owner, resoldDraft.sale.id, {
      expectedVersion: resoldDraft.sale.version,
    });
    await assert.rejects(
      () =>
        cancelReturnService(owner, rDownstream.returnDoc.id, {
          cancelReason: 'Должна откатиться атомарно',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'COST_LAYER_ALREADY_CONSUMED',
    );
    // Atomic rollback check: return status MUST still be posted
    const stillPosted = await getReturnDetailService(owner, rDownstream.returnDoc.id);
    assert.equal(stillPosted.status, 'posted');

    // 12. Historical CloudShop return immutable; copy into ERP draft works
    await assert.rejects(
      () =>
        cancelReturnService(owner, historicalReturnId, {
          cancelReason: 'Нельзя менять историю',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'HISTORICAL_DOCUMENT_IMMUTABLE',
    );
    await pool.query(
      `INSERT INTO return_items (return_id, product_id, qty, unit_price, line_total, item_condition, restock_decision)
       VALUES ($1, $2, 1.000, 150.00, 150.00, 'sellable', 'restock')`,
      [historicalReturnId, productNoCostId],
    );
    const copied = await copyReturnService(manager, historicalReturnId);
    assert.equal(copied.source, 'erp');
    assert.equal(copied.status, 'draft');
    assert.equal(copied.copiedFromId, historicalReturnId);
  } finally {
    try {
      await cleanupPreCutoverTestData({
        actorUserId: ownerUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: false,
        confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
      });
    } catch {
      // Best-effort cleanup via official service
    }
    await pool.query(`DELETE FROM returns WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM sales WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM inventory_cost_layers WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM stock_movements WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM inventory_balances WHERE warehouse_id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM customers WHERE id = $1`, [customerId]).catch(() => {});
    await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [[
      productDriftId,
      productWriteOffId,
      productDownstreamId,
      productNoCostId,
      productTemplateId,
    ]]).catch(() => {});
    await pool.query(`DELETE FROM warehouses WHERE id = $1`, [warehouseId]).catch(() => {});
    await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ownerUserId, managerUserId, sellerUserId]]).catch(() => {});
  }
});
