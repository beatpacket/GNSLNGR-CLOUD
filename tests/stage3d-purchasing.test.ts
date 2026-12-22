import assert from 'node:assert/strict';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import {
  createPurchaseOrderSchema,
  createPurchaseReceiptSchema,
  createSupplierSchema,
  DEFAULT_ROLE_PERMISSIONS,
} from '../shared/index.ts';
import { db, closePool } from '../backend/src/infrastructure/database/pool.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  PRE_CUTOVER_CLEANUP_CONFIRMATION,
  cleanupPreCutoverTestData,
} from '../backend/src/services/pre-cutover-cleanup.service.ts';
import { computePurchaseReceiptExpenseAllocation } from '../backend/src/services/purchase-expense-allocator.ts';
import {
  cancelPurchaseOrderService,
  closeShortPurchaseOrderService,
  copyPurchaseOrderService,
  createPurchaseOrderService,
  getPurchaseOrderDetailService,
  listPurchaseOrdersService,
  openPurchaseOrderService,
  updatePurchaseOrderDraftService,
} from '../backend/src/services/purchasing-orders.service.ts';
import {
  cancelPurchaseReceiptService,
  copyPurchaseReceiptService,
  createPurchaseReceiptDraftService,
  getPurchaseReceiptDetailService,
  listPurchaseReceiptsService,
  postPurchaseReceiptService,
  updatePurchaseReceiptDraftService,
} from '../backend/src/services/purchasing-receipts.service.ts';
import {
  archiveSupplierService,
  createSupplierService,
  deleteSupplierProductLinkService,
  getPurchasingAnalyticsOverviewService,
  getSupplierOperationalDetailService,
  type PurchasingActorContext,
  restoreSupplierService,
  updateSupplierService,
  upsertSupplierProductLinkService,
} from '../backend/src/services/purchasing-suppliers.service.ts';
import {
  cancelWarehouseDocumentService,
  createAdjustmentDraftService,
  postWarehouseDocumentService,
  type WarehouseActorContext,
} from '../backend/src/services/warehouse-operations.service.ts';

const HAS_LIVE_DB = Boolean(process.env['NEON_MIGRATION_URL'] || process.env['DATABASE_URL']);

function normalizeRows<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === 'object' && 'rows' in res && Array.isArray(res.rows)) {
    return res.rows as T[];
  }
  return [];
}

/* -------------------------------------------------------------------------- */
/* 1. Pure Unit Tests — BR-029 Expense Allocation & Schemas                   */
/* -------------------------------------------------------------------------- */

test('BR-029 allocator distributes expenses proportionally by_value with exact penny remainder and carrier payable split', () => {
  const res = computePurchaseReceiptExpenseAllocation({
    method: 'by_value',
    items: [
      { qty: '2', unitPrice: '1000.00' }, // goods = 2000.00 (2/3)
      { qty: '5', unitPrice: '200.00' }, // goods = 1000.00 (1/3)
    ],
    expenses: [
      {
        amount: '1000.00',
        counterpartyType: 'separate_carrier',
        includeInSupplierPayable: false,
      },
      {
        amount: '333.33',
        counterpartyType: 'goods_supplier',
        includeInSupplierPayable: true,
      },
    ],
  });

  assert.equal(res.goodsSubtotalStr, '3000.00');
  assert.equal(res.totalExpensesStr, '1333.33');
  assert.equal(res.totalLandedCostStr, '4333.33');
  assert.equal(res.supplierOwnedExpensesStr, '333.33');
  assert.equal(res.separateCarrierExpensesStr, '1000.00');
  // Supplier payable = 3000.00 goods + 333.33 supplier-owned expenses (excludes 1000.00 separate carrier!)
  assert.equal(res.supplierPayableAmountStr, '3333.33');

  // Line 1 gets 2/3 of 1333.33 = 888.8866.. -> 888.89; Line 2 gets 1/3 = 444.4433.. -> 444.44
  assert.equal(res.lines[0]!.allocatedExtraCostStr, '888.89');
  assert.equal(res.lines[1]!.allocatedExtraCostStr, '444.44');
  // Exact sum invariant: 888.89 + 444.44 === 1333.33
  assert.equal(
    (
      Number.parseFloat(res.lines[0]!.allocatedExtraCostStr) +
      Number.parseFloat(res.lines[1]!.allocatedExtraCostStr)
    ).toFixed(2),
    '1333.33',
  );
  // Line 1 landed unit cost = (2000.00 + 888.89) / 2 = 1444.445 -> 1444.45
  assert.equal(res.lines[0]!.baseUnitPriceStr, '1000.00');
  assert.equal(res.lines[0]!.landedLineTotalStr, '2888.89');
  assert.equal(res.lines[0]!.landedUnitCostStr, '1444.45');
  // Line 2 landed unit cost = (1000.00 + 444.44) / 5 = 288.888 -> 288.89
  assert.equal(res.lines[1]!.baseUnitPriceStr, '200.00');
  assert.equal(res.lines[1]!.landedLineTotalStr, '1444.44');
  assert.equal(res.lines[1]!.landedUnitCostStr, '288.89');
});

test('BR-029 allocator supports by_quantity and strict manual mode', () => {
  const byQty = computePurchaseReceiptExpenseAllocation({
    method: 'by_quantity',
    items: [
      { qty: '1', unitPrice: '5000.00' },
      { qty: '3', unitPrice: '100.00' },
    ],
    expenses: [{ amount: '100.00', counterpartyType: 'goods_supplier' }],
  });
  assert.equal(byQty.lines[0]!.allocatedExtraCostStr, '25.00');
  assert.equal(byQty.lines[1]!.allocatedExtraCostStr, '75.00');

  // Manual exact match succeeds
  const manualOk = computePurchaseReceiptExpenseAllocation({
    method: 'manual',
    items: [
      { qty: '2', unitPrice: '500.00', manualAllocatedExtraCost: '400.00' },
      { qty: '2', unitPrice: '500.00', manualAllocatedExtraCost: '100.00' },
    ],
    expenses: [{ amount: '500.00', counterpartyType: 'separate_carrier' }],
  });
  assert.equal(manualOk.lines[0]!.allocatedExtraCostStr, '400.00');
  assert.equal(manualOk.lines[0]!.allocatedExtraUnitCostStr, '200.00');
  assert.equal(manualOk.lines[0]!.landedUnitCostStr, '700.00');
  assert.equal(manualOk.lines[1]!.landedUnitCostStr, '550.00');

  // Manual sum mismatch fails with 400 EXPENSE_ALLOCATION_SUM_MISMATCH
  assert.throws(
    () =>
      computePurchaseReceiptExpenseAllocation({
        method: 'manual',
        items: [
          { qty: '2', unitPrice: '500.00', manualAllocatedExtraCost: '300.00' },
          { qty: '2', unitPrice: '500.00', manualAllocatedExtraCost: '100.00' },
        ],
        expenses: [{ amount: '500.00', counterpartyType: 'goods_supplier' }],
      }),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 400 && err.code === 'EXPENSE_ALLOCATION_SUM_MISMATCH',
  );

  // Zero goods value with non-zero expenses in by_value mode fails cleanly
  assert.throws(
    () =>
      computePurchaseReceiptExpenseAllocation({
        method: 'by_value',
        items: [{ qty: '2', unitPrice: '0.00' }],
        expenses: [{ amount: '100.00', counterpartyType: 'goods_supplier' }],
      }),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 400 && err.code === 'EXPENSE_ALLOCATION_ZERO_BASE',
  );
});

test('Stage 3D Zod schemas enforce supplier, PO, and receipt invariants', () => {
  assert.throws(() => createSupplierSchema.parse({ name: 'A' }));
  assert.throws(() => createSupplierSchema.parse({ name: 'Valid LLC', email: 'not-an-email' }));
  const sup = createSupplierSchema.parse({
    name: 'ООО Тест Поставка',
    inn: '6316000001',
    defaultLeadTimeDays: 7,
    minOrderAmount: '15000.00',
  });
  assert.equal(sup.defaultLeadTimeDays, 7);

  assert.throws(() =>
    createPurchaseOrderSchema.parse({
      supplierId: '11111111-1111-4111-8111-111111111111',
      warehouseId: '22222222-2222-4222-8222-222222222222',
      items: [],
    }),
  );

  const rec = createPurchaseReceiptSchema.parse({
    warehouseId: '22222222-2222-4222-8222-222222222222',
    items: [
      {
        productId: '33333333-3333-4333-8333-333333333333',
        qty: '2',
        unitPrice: '1500.00',
      },
    ],
  });
  assert.equal(rec.expenseAllocationMethod, 'by_value');
  assert.deepEqual(rec.expenses, []);
});

/* -------------------------------------------------------------------------- */
/* 2. Live Neon End-to-End Integration Suite (Scenarios A–H + RBAC + Cleanup) */
/* -------------------------------------------------------------------------- */

test(
  'Stage 3D Live Neon End-to-End Suite (Scenarios A–H, RBAC, Generic Supplier Guard, Cleanup & Baseline)',
  { skip: !HAS_LIVE_DB },
  async () => {
    // Capture exact CloudShop baseline counts before test run
    const captureBaseline = async () => {
      const res = await db.execute(sql`
        SELECT
          (SELECT COUNT(*)::int FROM products WHERE source = 'cloudshop') AS cs_products,
          (SELECT COUNT(*)::int FROM suppliers WHERE source = 'cloudshop') AS cs_suppliers,
          (SELECT COUNT(*)::int FROM purchase_receipts WHERE source = 'cloudshop') AS cs_receipts,
          (SELECT COUNT(*)::int FROM stock_movements WHERE source = 'cloudshop') AS cs_movements,
          (SELECT COUNT(*)::int FROM inventory_balances) AS balances_count,
          (SELECT COUNT(*)::int FROM inventory_discrepancies WHERE is_pre_cutover_test = FALSE) AS prod_discrepancies
      `);
      return normalizeRows<Record<string, number>>(res)[0]!;
    };

    const baselineBefore = await captureBaseline();

    // Load active owner actor, main warehouse, and 3 stockable CloudShop products
    const actorRes = await db.execute(sql`
      SELECT id FROM users WHERE is_active = TRUE ORDER BY created_at ASC LIMIT 1
    `);
    const actorUserId = normalizeRows<{ id: string }>(actorRes)[0]!.id;

    const ownerActor: PurchasingActorContext = {
      userId: actorUserId,
      roles: ['owner'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.owner],
      auditSource: 'api',
    };
    const ownerWhActor: WarehouseActorContext = {
      userId: actorUserId,
      roles: ['owner'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.owner],
      auditSource: 'api',
    };
    const sellerActor: PurchasingActorContext = {
      userId: actorUserId,
      roles: ['seller'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.seller],
      auditSource: 'api',
    };
    const warehouseActor: PurchasingActorContext = {
      userId: actorUserId,
      roles: ['warehouse'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.warehouse],
      auditSource: 'api',
    };

    const whRes = await db.execute(sql`
      SELECT id FROM warehouses WHERE is_active = TRUE ORDER BY created_at ASC LIMIT 1
    `);
    const warehouseId = normalizeRows<{ id: string }>(whRes)[0]!.id;

    const prodRes = await db.execute(sql`
      SELECT p.id, p.name, p.last_purchase_price::text AS last_purchase_price, p.last_cost::text AS last_cost,
             COALESCE(ib.physical_qty, 0)::text AS physical_qty
      FROM products p
      LEFT JOIN inventory_balances ib ON ib.product_id = p.id AND ib.warehouse_id = ${warehouseId}::uuid
      WHERE p.is_active = TRUE
        AND p.product_kind <> 'service'
        AND COALESCE(ib.external_sync_status, 'ok') = 'ok'
        AND COALESCE(ib.physical_qty, 0) >= 0
      ORDER BY p.created_at ASC
      LIMIT 3
    `);
    const testProducts = normalizeRows<{
      id: string;
      name: string;
      last_purchase_price: string | null;
      last_cost: string | null;
      physical_qty: string;
    }>(prodRes);
    assert.equal(testProducts.length, 3, 'Expected 3 stockable products in Neon');

    const [prodA, prodB, prodC] = testProducts as [
      (typeof testProducts)[0],
      (typeof testProducts)[0],
      (typeof testProducts)[0],
    ];

    // Snapshot original balance existence + product prices so baseline stays 100% intact
    const origBalancesRes = await db.execute(sql`
      SELECT product_id, physical_qty::text AS physical_qty, ledger_qty::text AS ledger_qty
      FROM inventory_balances
      WHERE warehouse_id = ${warehouseId}::uuid
        AND product_id IN (${prodA.id}::uuid, ${prodB.id}::uuid, ${prodC.id}::uuid)
    `);
    const origBalances = new Map(
      normalizeRows<{ product_id: string; physical_qty: string; ledger_qty: string }>(origBalancesRes).map(
        (r) => [r.product_id, r],
      ),
    );

    const getQty = async (productId: string): Promise<number> => {
      const r = await db.execute(sql`
        SELECT COALESCE(physical_qty, 0)::text AS qty
        FROM inventory_balances
        WHERE warehouse_id = ${warehouseId}::uuid AND product_id = ${productId}::uuid
      `);
      return Number.parseFloat(normalizeRows<{ qty: string }>(r)[0]?.qty ?? '0');
    };

    try {
      /* ---------------- RBAC & Guard Checks ---------------- */
      await assert.rejects(
        () => listPurchaseOrdersService(sellerActor, { status: 'all', page: 1, limit: 10 }),
        (err: unknown) => err instanceof AppError && err.statusCode === 403,
      );
      await assert.rejects(
        () => createSupplierService(sellerActor, { name: 'Forbidden Supplier' }),
        (err: unknown) => err instanceof AppError && err.statusCode === 403,
      );

      // Generic CloudShop supplier protection
      const genericSupRes = await db.execute(sql`
        SELECT id, name FROM suppliers WHERE external_id = '5d29ab510bd70c0fae06f8ec' LIMIT 1
      `);
      const genericSup = normalizeRows<{ id: string; name: string }>(genericSupRes)[0];
      if (genericSup) {
        await assert.rejects(
          () => updateSupplierService(ownerActor, genericSup.id, { name: 'Переименованный Поставщик' }),
          (err: unknown) =>
            err instanceof AppError && err.statusCode === 409 && err.code === 'GENERIC_SUPPLIER_NAME_PROTECTED',
        );
      }

      // Historical CloudShop receipt immutability
      const histReceiptRes = await db.execute(sql`
        SELECT id FROM purchase_receipts WHERE source = 'cloudshop' LIMIT 1
      `);
      const histReceiptId = normalizeRows<{ id: string }>(histReceiptRes)[0]?.id;
      if (histReceiptId) {
        await assert.rejects(
          () =>
            cancelPurchaseReceiptService(ownerActor, histReceiptId, {
              cancelReason: 'Попытка отменить исторический документ',
            }),
          (err: unknown) => err instanceof AppError && err.statusCode === 409,
        );
      }

      /* ---------------- Scenario A: Supplier -> PO -> 2 Partial Receipts -> Completed ---------------- */
      const qtyABefore = await getQty(prodA.id);
      const supplier = await createSupplierService(ownerActor, {
        name: 'STAGE3D_TEST_Тактика_Опт',
        inn: '6316999001',
        kpp: '631601001',
        phone: '+7 999 000 33 44',
        email: 'opt@taktika-test.ru',
        address: 'г. Самара, ул. Складская, 10',
        paymentTerms: 'Отсрочка 14 дней',
        defaultLeadTimeDays: 5,
        minOrderAmount: '10000.00',
        notes: 'Тестовый поставщик Stage 3D',
      });
      assert.equal(supplier.isActive, true);
      assert.equal(supplier.source, 'erp');
      assert.equal(supplier.isPreCutoverTest, true);

      // Edit supplier
      const updatedSup = await updateSupplierService(ownerActor, supplier.id, {
        defaultLeadTimeDays: 7,
      });
      assert.equal(updatedSup.defaultLeadTimeDays, 7);

      // Link product to supplier (product_suppliers)
      const linkA = await upsertSupplierProductLinkService(ownerActor, supplier.id, {
        productId: prodA.id,
        supplierSku: 'SUP-A-001',
        lastPurchasePrice: '500.00',
        leadTimeDays: 7,
        moq: '5',
        packMultiple: '1',
        isPreferred: true,
      });
      assert.equal(linkA.supplierSku, 'SUP-A-001');
      assert.equal(linkA.isPreferred, true);

      // Create PO (10 units @ 500.00), update draft, then open
      const expectedDelivery = new Date(Date.now() + 5 * 86400 * 1000).toISOString();
      const poA = await createPurchaseOrderService(ownerActor, {
        supplierId: supplier.id,
        warehouseId,
        expectedDeliveryAt: expectedDelivery,
        comment: 'Scenario A PO',
        items: [{ productId: prodA.id, orderedQty: '8', unitPrice: '500.00', supplierSku: 'SUP-A-001' }],
      });
      assert.equal(poA.status, 'draft');
      assert.equal(poA.totalAmount, '4000.00');

      const poAUpdated = await updatePurchaseOrderDraftService(ownerActor, poA.id, {
        supplierId: supplier.id,
        warehouseId,
        expectedDeliveryAt: expectedDelivery,
        comment: 'Scenario A PO (updated to 10)',
        items: [{ productId: prodA.id, orderedQty: '10', unitPrice: '500.00', supplierSku: 'SUP-A-001' }],
      });
      assert.equal(poAUpdated.totalAmount, '5000.00');
      assert.equal(poAUpdated.items[0]!.orderedQty, '10.000');

      // Open PO (does NOT affect stock!)
      const poAOpen = await openPurchaseOrderService(ownerActor, poA.id);
      assert.equal(poAOpen.status, 'open');
      assert.equal(await getQty(prodA.id), qtyABefore, 'Opening PO must NOT change inventory balance');

      // Archiving supplier with open PO must be blocked
      await assert.rejects(
        () => archiveSupplierService(ownerActor, supplier.id),
        (err: unknown) =>
          err instanceof AppError && err.statusCode === 409 && err.code === 'SUPPLIER_HAS_OPEN_ORDERS',
      );

      // Receipt #1 against PO: 4 units
      const recA1Draft = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        purchaseOrderId: poA.id,
        warehouseId,
        invoiceNumber: 'INV-A-01',
        invoiceDate: '2026-12-22',
        expenseAllocationMethod: 'by_value',
        expenses: [],
        items: [
          {
            productId: prodA.id,
            purchaseOrderItemId: poAOpen.items[0]!.id,
            qty: '4',
            unitPrice: '500.00',
            costSource: 'purchase_doc',
          },
        ],
      });
      const recA1Posted = await postPurchaseReceiptService(ownerActor, recA1Draft.id, {
        idempotencyKey: `stage3d-a1-${poA.id}`,
        confirmOverDelivery: false,
      });
      assert.equal(recA1Posted.idempotentReplay, false);
      assert.equal(recA1Posted.document.status, 'posted');
      assert.equal(recA1Posted.document.fifoLayers.length, 1);
      assert.equal(recA1Posted.document.fifoLayers[0]!.unitCost, '500.00');
      assert.equal(await getQty(prodA.id), qtyABefore + 4);

      const poAAfter1 = await getPurchaseOrderDetailService(ownerActor, poA.id);
      assert.equal(poAAfter1.status, 'partial');
      assert.equal(poAAfter1.receivedQtyTotal, '4.000');

      // Receipt #2 against PO: remaining 6 units at 520.00
      const recA2Draft = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        purchaseOrderId: poA.id,
        warehouseId,
        invoiceNumber: 'INV-A-02',
        invoiceDate: '2026-12-22',
        expenseAllocationMethod: 'by_value',
        expenses: [],
        items: [
          {
            productId: prodA.id,
            purchaseOrderItemId: poAOpen.items[0]!.id,
            qty: '6',
            unitPrice: '520.00',
            costSource: 'purchase_doc',
          },
        ],
      });
      const recA2Posted = await postPurchaseReceiptService(ownerActor, recA2Draft.id, {
        idempotencyKey: `stage3d-a2-${poA.id}`,
        confirmOverDelivery: false,
      });
      assert.equal(recA2Posted.document.status, 'posted');
      assert.equal(await getQty(prodA.id), qtyABefore + 10);

      const poAAfter2 = await getPurchaseOrderDetailService(ownerActor, poA.id);
      assert.equal(poAAfter2.status, 'completed');
      assert.equal(poAAfter2.receivedQtyTotal, '10.000');
      assert.equal(poAAfter2.fulfillmentPct, 100);

      // Verify products.last_purchase_price and product_price_history updated
      const prodAAfterRes = await db.execute(sql`
        SELECT last_purchase_price::text AS lpp, last_cost::text AS lc
        FROM products WHERE id = ${prodA.id}::uuid
      `);
      const prodAAfter = normalizeRows<{ lpp: string; lc: string }>(prodAAfterRes)[0]!;
      assert.equal(prodAAfter.lpp, '520.00');
      assert.equal(prodAAfter.lc, '520.00');

      const phRes = await db.execute(sql`
        SELECT COUNT(*)::int AS cnt FROM product_price_history
        WHERE product_id = ${prodA.id}::uuid AND is_pre_cutover_test = TRUE
      `);
      assert.ok(normalizeRows<{ cnt: number }>(phRes)[0]!.cnt >= 2);

      /* ---------------- Scenario B: Direct Receipt Without PO (BR-024) ---------------- */
      const qtyBBefore = await getQty(prodB.id);
      const recBDirect = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        purchaseOrderId: null,
        warehouseId,
        invoiceNumber: 'DIRECT-B-01',
        expenseAllocationMethod: 'by_value',
        expenses: [],
        items: [{ productId: prodB.id, qty: '3', unitPrice: '750.00', costSource: 'purchase_doc' }],
      });
      assert.equal(recBDirect.purchaseOrderId, null);
      const recBPosted = await postPurchaseReceiptService(ownerActor, recBDirect.id, {
        confirmOverDelivery: false,
      });
      assert.equal(recBPosted.document.status, 'posted');
      assert.equal(await getQty(prodB.id), qtyBBefore + 3);

      /* ---------------- Scenario C: Receipt with Additional Expenses (BR-029 by_value + Carrier Split + FIFO Consumption) ---------------- */
      const recCDraft = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        warehouseId,
        invoiceNumber: 'LANDED-C-01',
        expenseAllocationMethod: 'by_value',
        expenses: [
          {
            expenseType: 'delivery',
            description: 'Доставка СДЭК',
            amount: '1000.00',
            counterpartyType: 'separate_carrier',
            carrierName: 'СДЭК',
            includeInSupplierPayable: false,
          },
          {
            expenseType: 'packaging',
            description: 'Упаковка от поставщика',
            amount: '333.33',
            counterpartyType: 'goods_supplier',
            includeInSupplierPayable: true,
          },
        ],
        items: [
          { productId: prodA.id, qty: '2', unitPrice: '1000.00', costSource: 'purchase_doc' },
          { productId: prodB.id, qty: '5', unitPrice: '200.00', costSource: 'purchase_doc' },
        ],
      });
      const recCPosted = await postPurchaseReceiptService(ownerActor, recCDraft.id, {
        confirmOverDelivery: false,
      });
      const docC = recCPosted.document;
      assert.equal(docC.subtotalAmount, '3000.00');
      assert.equal(docC.extraCostsAmount, '1333.33');
      assert.equal(docC.totalAmount, '4333.33');
      // Supplier payable excludes 1000.00 separate carrier delivery!
      assert.equal(docC.supplierPayableAmount, '3333.33');
      assert.equal(docC.separateCarrierExpensesAmount, '1000.00');
      // Verify FIFO layers have separate base_unit_cost, extra_unit_cost, and full landed unit_cost
      const layerCA = docC.fifoLayers.find((l) => l.productId === prodA.id)!;
      const layerCB = docC.fifoLayers.find((l) => l.productId === prodB.id)!;
      assert.equal(layerCA.baseUnitCost, '1000.00');
      assert.equal(layerCA.extraUnitCost, '444.45');
      assert.equal(layerCA.unitCost, '1444.45');
      assert.equal(layerCB.baseUnitCost, '200.00');
      assert.equal(layerCB.extraUnitCost, '88.89');
      assert.equal(layerCB.unitCost, '288.89');

      /* ---------------- Scenario D: Manual Expense Allocation (Mismatch Reject + Exact Success) ---------------- */
      await assert.rejects(
        () =>
          createPurchaseReceiptDraftService(ownerActor, {
            supplierId: supplier.id,
            warehouseId,
            expenseAllocationMethod: 'manual',
            expenses: [{ expenseType: 'transport', amount: '500.00', counterpartyType: 'separate_carrier' }],
            items: [
              {
                productId: prodA.id,
                qty: '2',
                unitPrice: '500.00',
                manualAllocatedExtraCost: '200.00',
                costSource: 'purchase_doc',
              },
              {
                productId: prodB.id,
                qty: '2',
                unitPrice: '500.00',
                manualAllocatedExtraCost: '200.00',
                costSource: 'purchase_doc',
              },
            ],
          }),
        (err: unknown) =>
          err instanceof AppError && err.statusCode === 400 && err.code === 'EXPENSE_ALLOCATION_SUM_MISMATCH',
      );

      const recDManual = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        warehouseId,
        expenseAllocationMethod: 'manual',
        expenses: [{ expenseType: 'transport', amount: '500.00', counterpartyType: 'separate_carrier' }],
        items: [
          {
            productId: prodA.id,
            qty: '2',
            unitPrice: '500.00',
            manualAllocatedExtraCost: '400.00',
            costSource: 'purchase_doc',
          },
          {
            productId: prodB.id,
            qty: '2',
            unitPrice: '500.00',
            manualAllocatedExtraCost: '100.00',
            costSource: 'purchase_doc',
          },
        ],
      });
      const recDPosted = await postPurchaseReceiptService(ownerActor, recDManual.id, {
        confirmOverDelivery: false,
      });
      const layerDA = recDPosted.document.fifoLayers.find((l) => l.productId === prodA.id)!;
      const layerDB = recDPosted.document.fifoLayers.find((l) => l.productId === prodB.id)!;
      assert.equal(layerDA.unitCost, '700.00');
      assert.equal(layerDB.unitCost, '550.00');

      /* ---------------- Scenario E: PO Closed Short (Preserves Original ordered_qty) ---------------- */
      const poE = await createPurchaseOrderService(ownerActor, {
        supplierId: supplier.id,
        warehouseId,
        items: [{ productId: prodC.id, orderedQty: '10', unitPrice: '400.00' }],
      });
      await openPurchaseOrderService(ownerActor, poE.id);
      const recE = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        purchaseOrderId: poE.id,
        warehouseId,
        expenseAllocationMethod: 'by_value',
        expenses: [],
        items: [
          {
            productId: prodC.id,
            purchaseOrderItemId: poE.items[0]!.id,
            qty: '4',
            unitPrice: '400.00',
            costSource: 'purchase_doc',
          },
        ],
      });
      await postPurchaseReceiptService(ownerActor, recE.id, { confirmOverDelivery: false });
      const poEClosedShort = await closeShortPurchaseOrderService(ownerActor, poE.id, {
        reason: 'Поставщик снял с производства остаток 6 шт',
      });
      assert.equal(poEClosedShort.status, 'closed_short');
      // Original ordered_qty MUST stay 10.000!
      assert.equal(poEClosedShort.items[0]!.orderedQty, '10.000');
      assert.equal(poEClosedShort.items[0]!.receivedQty, '4.000');
      assert.equal(poEClosedShort.closeShortReason, 'Поставщик снял с производства остаток 6 шт');

      /* ---------------- Scenario F: Over-Delivery + Extra Product Against PO (BR-027) ---------------- */
      const poF = await createPurchaseOrderService(ownerActor, {
        supplierId: supplier.id,
        warehouseId,
        items: [{ productId: prodA.id, orderedQty: '5', unitPrice: '600.00' }],
      });
      await openPurchaseOrderService(ownerActor, poF.id);

      const recFDraft = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        purchaseOrderId: poF.id,
        warehouseId,
        expenseAllocationMethod: 'by_value',
        expenses: [],
        items: [
          {
            productId: prodA.id,
            purchaseOrderItemId: poF.items[0]!.id,
            qty: '7', // Over-delivery by 2
            unitPrice: '600.00',
            costSource: 'purchase_doc',
          },
          {
            productId: prodC.id, // Extra product not in PO
            qty: '1',
            unitPrice: '300.00',
            costSource: 'purchase_doc',
            isExtraToOrder: true,
          },
        ],
      });

      // Without confirmOverDelivery -> 409 OVER_DELIVERY_CONFIRMATION_REQUIRED
      let capturedOverDeliveryDetails: Record<string, unknown> | undefined;
      await assert.rejects(
        () =>
          postPurchaseReceiptService(ownerActor, recFDraft.id, {
            confirmOverDelivery: false,
          }),
        (err: unknown) => {
          if (err instanceof AppError && err.statusCode === 409 && err.code === 'OVER_DELIVERY_CONFIRMATION_REQUIRED') {
            capturedOverDeliveryDetails = err.details as Record<string, unknown>;
            return true;
          }
          return false;
        },
      );
      assert.ok(Array.isArray(capturedOverDeliveryDetails?.['overDeliveries']));
      assert.equal((capturedOverDeliveryDetails?.['overDeliveries'] as unknown[]).length, 2);

      // With confirmOverDelivery: true -> posts cleanly + records discrepancies
      const recFPosted = await postPurchaseReceiptService(ownerActor, recFDraft.id, {
        confirmOverDelivery: true,
        overDeliveryNote: 'Согласовано с менеджером поставщика',
      });
      assert.equal(recFPosted.document.status, 'posted');
      assert.equal(recFPosted.document.overDeliveryConfirmed, true);
      const lineFA = recFPosted.document.items.find((i) => i.productId === prodA.id)!;
      const lineFC = recFPosted.document.items.find((i) => i.productId === prodC.id)!;
      assert.equal(lineFA.overDeliveryQty, '2.000');
      assert.equal(lineFC.isExtraToOrder, true);

      const discFRes = await db.execute(sql`
        SELECT COUNT(*)::int AS cnt FROM inventory_discrepancies
        WHERE related_document_type = 'purchase_receipt' AND related_document_id = ${recFDraft.id}::uuid
      `);
      assert.equal(normalizeRows<{ cnt: number }>(discFRes)[0]!.cnt, 2);

      /* ---------------- Scenario G: Idempotency & Concurrent Double-Post Protection ---------------- */
      const replayA1 = await postPurchaseReceiptService(ownerActor, recA1Draft.id, {
        idempotencyKey: `stage3d-a1-${poA.id}`,
        confirmOverDelivery: false,
      });
      assert.equal(replayA1.idempotentReplay, true);

      const recGDraft = await createPurchaseReceiptDraftService(ownerActor, {
        supplierId: supplier.id,
        warehouseId,
        expenseAllocationMethod: 'by_value',
        expenses: [],
        items: [{ productId: prodB.id, qty: '2', unitPrice: '800.00', costSource: 'purchase_doc' }],
      });
      // Concurrent double-post without idempotency key: exactly 1 succeeds, 1 rejects with 409
      const [r1, r2] = await Promise.allSettled([
        postPurchaseReceiptService(ownerActor, recGDraft.id, { confirmOverDelivery: false }),
        postPurchaseReceiptService(ownerActor, recGDraft.id, { confirmOverDelivery: false }),
      ]);
      const fulfilledCount = [r1, r2].filter((r) => r.status === 'fulfilled').length;
      const rejectedCount = [r1, r2].filter((r) => r.status === 'rejected').length;
      assert.equal(fulfilledCount, 1, 'Exactly one concurrent post must succeed');
      assert.equal(rejectedCount, 1, 'Second concurrent post must reject');

      /* ---------------- Scenario H: Cancellation, PO Rollback & Consumed FIFO Layer Guard ---------------- */
      // Warehouse role cannot cancel receipts (no purchases.cancel permission)
      await assert.rejects(
        () =>
          cancelPurchaseReceiptService(warehouseActor, recA2Draft.id, {
            cancelReason: 'Недостаточно прав у кладовщика',
          }),
        (err: unknown) => err instanceof AppError && err.statusCode === 403,
      );

      // Cancel recA2 (6 units) -> rolls back balance by -6, voids FIFO layer, rolls back PO A from completed -> partial (4/10)
      const qtyBeforeCancelA2 = await getQty(prodA.id);
      const recA2Cancelled = await cancelPurchaseReceiptService(ownerActor, recA2Draft.id, {
        cancelReason: 'Ошибка в количестве второй партии',
      });
      assert.equal(recA2Cancelled.status, 'cancelled');
      assert.equal(await getQty(prodA.id), qtyBeforeCancelA2 - 6);
      assert.ok(recA2Cancelled.fifoLayers.every((l) => l.isVoided));

      const poAAfterCancel = await getPurchaseOrderDetailService(ownerActor, poA.id);
      assert.equal(poAAfterCancel.status, 'partial');
      assert.equal(poAAfterCancel.receivedQtyTotal, '4.000');

      // Double-cancel must reject
      await assert.rejects(
        () =>
          cancelPurchaseReceiptService(ownerActor, recA2Draft.id, {
            cancelReason: 'Повторная отмена',
          }),
        (err: unknown) => err instanceof AppError && err.statusCode === 409,
      );

      // Consumed FIFO layer guard: write off all stock of prodC (or enough to consume recE's layer) -> cancelling recE must fail with 409 COST_LAYER_ALREADY_CONSUMED
      const qtyCNow = await getQty(prodC.id);
      const adjWriteOff = await createAdjustmentDraftService(ownerWhActor, {
        warehouseId,
        adjustmentKind: 'write_off',
        reason: 'Stage 3D consumed FIFO guard check',
        items: [{ productId: prodC.id, qtyDelta: `-${qtyCNow.toFixed(3)}` }],
      });
      await postWarehouseDocumentService(ownerWhActor, 'stock_adjustment', adjWriteOff.id, {
        confirmNegativeStock: false,
      });

      await assert.rejects(
        () =>
          cancelPurchaseReceiptService(ownerActor, recE.id, {
            cancelReason: 'Попытка отменить уже израсходованную партию',
          }),
        (err: unknown) =>
          err instanceof AppError && err.statusCode === 409 && err.code === 'COST_LAYER_ALREADY_CONSUMED',
      );

      // Reverse the write-off so layers are restored
      await cancelWarehouseDocumentService(ownerWhActor, 'stock_adjustment', adjWriteOff.id, {
        cancelReason: 'Возврат после проверки COST_LAYER_ALREADY_CONSUMED',
      });

      /* ---------------- Copy, Cancel Draft PO, Supplier Analytics, Archive/Restore ---------------- */
      const copiedPo = await copyPurchaseOrderService(ownerActor, poA.id);
      assert.equal(copiedPo.status, 'draft');
      assert.equal(copiedPo.copiedFromId, poA.id);
      const cancelledPo = await cancelPurchaseOrderService(ownerActor, copiedPo.id, {
        cancelReason: 'Отмена копии заказа',
      });
      assert.equal(cancelledPo.status, 'cancelled');

      const copiedReceipt = await copyPurchaseReceiptService(ownerActor, recCDraft.id);
      assert.equal(copiedReceipt.status, 'draft');
      assert.equal(copiedReceipt.expenses.length, 2);

      // Update draft receipt
      const updatedRecCopy = await updatePurchaseReceiptDraftService(ownerActor, copiedReceipt.id, {
        supplierId: supplier.id,
        warehouseId,
        expenseAllocationMethod: 'by_quantity',
        expenses: [{ expenseType: 'delivery', amount: '200.00', counterpartyType: 'goods_supplier' }],
        items: [{ productId: prodA.id, qty: '1', unitPrice: '500.00', costSource: 'purchase_doc' }],
      });
      assert.equal(updatedRecCopy.expenseAllocationMethod, 'by_quantity');
      assert.equal(updatedRecCopy.totalAmount, '700.00');

      // Supplier operational card + Purchasing analytics overview
      const supCard = await getSupplierOperationalDetailService(ownerActor, supplier.id);
      assert.ok(supCard.reliability.ordersTotal >= 4);
      assert.equal(supCard.reliability.ordersClosedShort, 1);
      assert.equal(supCard.reliability.overDeliveryReceiptsCount, 1);
      assert.ok(supCard.recentPriceHistory.length >= 2);

      const analytics = await getPurchasingAnalyticsOverviewService(ownerActor);
      assert.ok(analytics.summary.erpReceiptsPostedCount >= 5);
      assert.ok(analytics.summary.ordersClosedShort >= 1);
      assert.ok(analytics.supplierReliability.some((s) => s.supplierId === supplier.id));
      assert.ok(analytics.recentPurchasePriceDynamics.length >= 1);

      // Receipts list filter
      const erpReceipts = await listPurchaseReceiptsService(ownerActor, {
        supplierId: supplier.id,
        source: 'erp',
        status: 'all',
        page: 1,
        limit: 20,
      });
      assert.ok(erpReceipts.total >= 6);

      // Delete supplier-product link
      const delLink = await deleteSupplierProductLinkService(ownerActor, supplier.id, prodA.id);
      assert.equal(delLink.deleted, true);

      // Close remaining partial PO A short so we can test archive + restore supplier
      await closeShortPurchaseOrderService(ownerActor, poA.id, {
        reason: 'Закрытие тестового заказа для проверки архивации',
      });
      const archivedSup = await archiveSupplierService(ownerActor, supplier.id);
      assert.equal(archivedSup.isActive, false);
      assert.ok(archivedSup.archivedAt !== null);

      const restoredSup = await restoreSupplierService(ownerActor, supplier.id);
      assert.equal(restoredSup.isActive, true);
      assert.equal(restoredSup.archivedAt, null);
    } finally {
      // Restore modified CloudShop product price/cost snapshots & run canonical pre-cutover cleanup
      for (const p of testProducts) {
        await db.execute(sql`
          UPDATE products
          SET
            last_purchase_price = ${p.last_purchase_price !== null ? sql`${p.last_purchase_price}::numeric(14,2)` : sql`NULL`},
            last_cost = ${p.last_cost !== null ? sql`${p.last_cost}::numeric(14,2)` : sql`NULL`}
          WHERE id = ${p.id}::uuid
        `);
      }

      await cleanupPreCutoverTestData({
        actorUserId,
        userPermissions: [...DEFAULT_ROLE_PERMISSIONS.owner],
        confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
        dryRun: false,
      });

      // Restore exact original balance rows for any product that didn't have a balance row before
      for (const p of testProducts) {
        if (!origBalances.has(p.id)) {
          await db.execute(sql`
            DELETE FROM inventory_balances
            WHERE warehouse_id = ${warehouseId}::uuid
              AND product_id = ${p.id}::uuid
              AND physical_qty = 0
              AND ledger_qty = 0
          `);
        }
      }
    }

    // Verify exact CloudShop baseline after cleanup!
    const baselineAfter = await captureBaseline();
    assert.deepEqual(baselineAfter, baselineBefore, 'CloudShop baseline MUST remain 100% identical after cleanup');

    const leftoversRes = await db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM purchase_orders WHERE is_pre_cutover_test = TRUE) AS po,
        (SELECT COUNT(*)::int FROM purchase_receipts WHERE is_pre_cutover_test = TRUE) AS pr,
        (SELECT COUNT(*)::int FROM purchase_receipt_expenses WHERE is_pre_cutover_test = TRUE) AS pre,
        (SELECT COUNT(*)::int FROM suppliers WHERE is_pre_cutover_test = TRUE) AS sup,
        (SELECT COUNT(*)::int FROM product_price_history WHERE is_pre_cutover_test = TRUE) AS pph,
        (SELECT COUNT(*)::int FROM inventory_cost_layers WHERE is_pre_cutover_test = TRUE) AS icl,
        (SELECT COUNT(*)::int FROM stock_movements WHERE is_pre_cutover_test = TRUE) AS sm
    `);
    const leftovers = normalizeRows<Record<string, number>>(leftoversRes)[0]!;
    assert.deepEqual(leftovers, { po: 0, pr: 0, pre: 0, sup: 0, pph: 0, icl: 0, sm: 0 });

    await closePool();
  },
);
