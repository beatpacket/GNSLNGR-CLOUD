import assert from 'node:assert/strict';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import {
  createAdjustmentSchema,
  createReceiptSchema,
  createTransferSchema,
  DEFAULT_ROLE_PERMISSIONS,
} from '../shared/index.ts';
import { db, closePool } from '../backend/src/infrastructure/database/pool.ts';
import {
  PRE_CUTOVER_CLEANUP_CONFIRMATION,
  cleanupPreCutoverTestData,
} from '../backend/src/services/pre-cutover-cleanup.service.ts';
import {
  cancelWarehouseDocumentService,
  copyWarehouseDocumentService,
  createAdjustmentDraftService,
  createInventoryCountDraftService,
  createReceiptDraftService,
  createTransferDraftService,
  createWarehouseService,
  getWarehouseDocumentDetailService,
  getWarehouseFifoOverviewService,
  listWarehouseDocumentsService,
  populateInventoryCountDraftService,
  postWarehouseDocumentService,
  returnWarehouseDocumentToDraftService,
  reviewInventoryDiscrepancyService,
  searchStockableProductsService,
  submitWarehouseDocumentForReviewService,
  updateInventoryCountDraftService,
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

test('Stage 3C Zod schemas enforce honest unknown cost, write-off sign, and distinct transfer warehouses', () => {
  const validUnknownReceipt = createReceiptSchema.parse({
    warehouseId: '11111111-1111-4111-8111-111111111111',
    items: [
      {
        productId: '22222222-2222-4222-8222-222222222222',
        qty: '5',
        unitPrice: null,
        costSource: 'unknown',
      },
    ],
  });
  assert.equal(validUnknownReceipt.items[0].costSource, 'unknown');
  assert.equal(validUnknownReceipt.items[0].unitPrice, null);

  assert.throws(() =>
    createReceiptSchema.parse({
      warehouseId: '11111111-1111-4111-8111-111111111111',
      items: [
        {
          productId: '22222222-2222-4222-8222-222222222222',
          qty: '5',
          unitPrice: '100',
          costSource: 'unknown',
        },
      ],
    }),
  );

  assert.throws(() =>
    createReceiptSchema.parse({
      warehouseId: '11111111-1111-4111-8111-111111111111',
      items: [
        {
          productId: '22222222-2222-4222-8222-222222222222',
          qty: '5',
          unitPrice: null,
          costSource: 'purchase_doc',
        },
      ],
    }),
  );

  assert.throws(() =>
    createAdjustmentSchema.parse({
      warehouseId: '11111111-1111-4111-8111-111111111111',
      adjustmentKind: 'write_off',
      reason: 'Брак',
      items: [
        {
          productId: '22222222-2222-4222-8222-222222222222',
          qtyDelta: '2',
        },
      ],
    }),
  );

  assert.throws(() =>
    createTransferSchema.parse({
      fromWarehouseId: '11111111-1111-4111-8111-111111111111',
      toWarehouseId: '11111111-1111-4111-8111-111111111111',
      items: [
        {
          productId: '22222222-2222-4222-8222-222222222222',
          qty: '1',
        },
      ],
    }),
  );
});

test(
  'Stage 3C Live Neon End-to-End Suite (Scenarios A–E + RBAC + Cleanup + Baseline Verification)',
  { skip: !HAS_LIVE_DB },
  async () => {
    // 1. Discover real active owner user, default warehouse, and 3 deterministic zero-stock CloudShop simple products
    const userRes = await db.execute(sql`
      SELECT id FROM users WHERE is_active = TRUE ORDER BY created_at ASC LIMIT 1
    `);
    const actorUserId = normalizeRows<{ id: string }>(userRes)[0]?.id;
    assert.ok(actorUserId, 'Expected at least one active user in Neon');

    const ownerActor: WarehouseActorContext = {
      userId: actorUserId,
      roles: ['owner'],
      permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      auditSource: 'api',
      requestId: 'stage3c-test-owner',
    };

    const sellerActor: WarehouseActorContext = {
      userId: actorUserId,
      roles: ['seller'],
      permissions: DEFAULT_ROLE_PERMISSIONS.seller,
      auditSource: 'api',
      requestId: 'stage3c-test-seller',
    };

    const whRes = await db.execute(sql`
      SELECT id, name FROM warehouses WHERE is_default = TRUE AND is_active = TRUE LIMIT 1
    `);
    const defaultWh = normalizeRows<{ id: string; name: string }>(whRes)[0];
    assert.ok(defaultWh, 'Expected default warehouse in Neon');

    const prodRes = await db.execute(sql`
      SELECT p.id, p.name
      FROM products p
      INNER JOIN inventory_balances ib
        ON ib.product_id = p.id
       AND ib.warehouse_id = ${defaultWh.id}::uuid
      WHERE p.source = 'cloudshop'
        AND p.product_kind = 'simple'
        AND p.is_active = TRUE
        AND p.is_deleted_externally = FALSE
        AND ib.external_sync_status = 'ok'
        AND ib.physical_qty = 0
        AND ib.ledger_qty = 0
        AND NOT EXISTS (
          SELECT 1 FROM inventory_cost_layers icl
          WHERE icl.product_id = p.id AND icl.warehouse_id = ${defaultWh.id}::uuid AND icl.is_closed = FALSE AND icl.is_voided = FALSE
        )
        AND NOT EXISTS (
          SELECT 1 FROM inventory_negative_stock_queue nq
          WHERE nq.product_id = p.id AND nq.warehouse_id = ${defaultWh.id}::uuid AND nq.status IN ('open', 'partially_settled')
        )
      ORDER BY p.id ASC
      LIMIT 4
    `);
    const testProducts = normalizeRows<{ id: string; name: string }>(prodRes);
    assert.ok(testProducts.length >= 4, 'Expected at least 4 zero-stock active products on default warehouse');
    const [prodKnown, prodUnknown, prodTransfer, prodNeg] = testProducts;

    // Record pre-test baseline counts to verify exact restoration at the end
    async function readBaseline() {
      const r = await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM products WHERE source = 'cloudshop') AS cloudshop_products,
          (SELECT count(*)::int FROM v_documents_registry WHERE source = 'cloudshop') AS cloudshop_docs,
          (SELECT count(*)::int FROM stock_movements WHERE source = 'cloudshop') AS cloudshop_movements,
          (SELECT count(*)::int FROM inventory_balances) AS total_balances,
          (SELECT count(*)::int FROM inventory_discrepancies WHERE status IN ('open', 'in_review')) AS open_discrepancies,
          (SELECT count(*)::int FROM inventory_discrepancies WHERE stream = 'ledger_reconciliation') AS ledger_reconciliations
      `);
      return normalizeRows<{
        cloudshop_products: number;
        cloudshop_docs: number;
        cloudshop_movements: number;
        total_balances: number;
        open_discrepancies: number;
        ledger_reconciliations: number;
      }>(r)[0]!;
    }

    const baselineBefore = await readBaseline();
    assert.equal(baselineBefore.cloudshop_products, 6574);
    assert.equal(baselineBefore.cloudshop_docs, 33686);
    assert.equal(baselineBefore.cloudshop_movements, 72490);
    assert.equal(baselineBefore.total_balances, 3886);
    assert.equal(baselineBefore.open_discrepancies, 1161);

    try {
      // Ensure pre-cutover cleanup works cleanly even before starting
      // =========================================================================
      // SCENARIO A: Receipt (known + unknown cost) -> Write-off -> Cancel Write-off -> Cancel Receipt
      // =========================================================================
      const receiptA = await createReceiptDraftService(ownerActor, {
        warehouseId: defaultWh.id,
        currency: 'RUB',
        extraCostsAmount: '0.00',
        reason: 'Stage 3C Test Scenario A',
        idempotencyKey: `stage3c-scen-a-create-${Date.now()}`,
        items: [
          {
            productId: prodKnown.id,
            qty: '4',
            unitPrice: '150.00',
            allocatedExtraCost: '0.00',
            costSource: 'purchase_doc',
          },
          {
            productId: prodUnknown.id,
            qty: '3',
            unitPrice: null,
            allocatedExtraCost: '0.00',
            costSource: 'unknown',
          },
        ],
      });
      assert.equal(receiptA.status, 'draft');
      assert.equal(receiptA.isPreCutoverTest, true);
      assert.equal(receiptA.items.length, 2);

      // Lifecycle: draft -> pending_review -> draft -> post
      const submittedA = await submitWarehouseDocumentForReviewService(
        ownerActor,
        'purchase_receipt',
        receiptA.id,
        'Проверка приёмки',
      );
      assert.equal(submittedA.status, 'pending_review');

      const returnedA = await returnWarehouseDocumentToDraftService(
        ownerActor,
        'purchase_receipt',
        receiptA.id,
        'Возврат в черновик',
      );
      assert.equal(returnedA.status, 'draft');

      const postReceiptAKey = `stage3c-scen-a-post-${Date.now()}`;
      const postedReceiptARes = await postWarehouseDocumentService(
        ownerActor,
        'purchase_receipt',
        receiptA.id,
        { confirmNegativeStock: false, idempotencyKey: postReceiptAKey },
      );
      assert.equal(postedReceiptARes.idempotentReplay, false);
      assert.equal(postedReceiptARes.document.status, 'posted');
      assert.equal(postedReceiptARes.document.movements.length, 2);
      assert.equal(postedReceiptARes.document.fifoLayers.length, 2);

      const knownLayer = postedReceiptARes.document.fifoLayers.find((l) => l.productId === prodKnown.id)!;
      const unknownLayer = postedReceiptARes.document.fifoLayers.find((l) => l.productId === prodUnknown.id)!;
      assert.equal(knownLayer.unitCost, '150.00');
      assert.equal(knownLayer.costSource, 'purchase_doc');
      assert.equal(unknownLayer.unitCost, null);
      assert.equal(unknownLayer.costSource, 'unknown');

      // RBAC Cost Masking check for seller
      const sellerViewA = await getWarehouseDocumentDetailService(
        sellerActor,
        'purchase_receipt',
        receiptA.id,
      ).catch((e) => e);
      // seller does NOT have purchases.read so must be rejected with 403
      assert.equal(sellerViewA instanceof Error, true);
      assert.equal((sellerViewA as { statusCode?: number }).statusCode, 403);

      // Create & post Write-off of 2 units of prodKnown
      const writeOffA = await createAdjustmentDraftService(ownerActor, {
        warehouseId: defaultWh.id,
        adjustmentKind: 'write_off',
        reason: 'Тестовое списание по браку',
        items: [{ productId: prodKnown.id, qtyDelta: '-2' }],
      });
      const postedWriteOffARes = await postWarehouseDocumentService(
        ownerActor,
        'stock_adjustment',
        writeOffA.id,
        { confirmNegativeStock: false },
      );
      assert.equal(postedWriteOffARes.document.status, 'posted');
      assert.equal(postedWriteOffARes.document.fifoAllocations.length, 1);
      assert.equal(postedWriteOffARes.document.fifoAllocations[0].unitCost, '150.00');
      assert.equal(postedWriteOffARes.document.fifoAllocations[0].totalCost, '300.00');

      // Seller CAN read stock_adjustment (inventory.read) and MUST see masked costs!
      const sellerWriteOffDetail = await getWarehouseDocumentDetailService(
        sellerActor,
        'stock_adjustment',
        writeOffA.id,
      );
      assert.equal(sellerWriteOffDetail.costVisible, false);
      assert.equal(sellerWriteOffDetail.totalAmount, null);
      assert.equal(sellerWriteOffDetail.items[0].unitCost, null);
      assert.equal(sellerWriteOffDetail.fifoAllocations[0].unitCost, null);

      // Seller CANNOT cancel or write
      await assert.rejects(
        () =>
          cancelWarehouseDocumentService(sellerActor, 'stock_adjustment', writeOffA.id, {
            cancelReason: 'Неавторизованная попытка',
          }),
        (err: unknown) => (err as { statusCode?: number }).statusCode === 403,
      );

      // Attempt to cancel Receipt A while its FIFO layer is partially consumed by Write-off A -> MUST fail 409!
      await assert.rejects(
        () =>
          cancelWarehouseDocumentService(ownerActor, 'purchase_receipt', receiptA.id, {
            cancelReason: 'Попытка отмены потреблённой партии',
          }),
        (err: unknown) =>
          (err as { statusCode?: number; code?: string }).statusCode === 409 &&
          (err as { code?: string }).code === 'COST_LAYER_ALREADY_CONSUMED',
      );

      // Cancel Write-off A -> restores FIFO layer to 4.000 and balance to 4.000
      const cancelledWriteOffA = await cancelWarehouseDocumentService(
        ownerActor,
        'stock_adjustment',
        writeOffA.id,
        { cancelReason: 'Ошибочное списание' },
      );
      assert.equal(cancelledWriteOffA.status, 'cancelled');
      assert.equal(cancelledWriteOffA.fifoAllocations[0].isReversed, true);

      // Now cancel Receipt A -> voids both FIFO layers and restores balances to 0
      const cancelledReceiptA = await cancelWarehouseDocumentService(
        ownerActor,
        'purchase_receipt',
        receiptA.id,
        { cancelReason: 'Отмена тестовой приёмки' },
      );
      assert.equal(cancelledReceiptA.status, 'cancelled');
      assert.equal(cancelledReceiptA.fifoLayers.every((l) => l.isVoided), true);

      // =========================================================================
      // SCENARIO B: Multi-Warehouse Transfer with Multi-Layer FIFO Lineage
      // =========================================================================
      const whBCode = `TEST_WH_${Date.now().toString().slice(-6)}`;
      const warehouseB = await createWarehouseService(ownerActor, {
        code: whBCode,
        name: 'Тестовый склад B (Stage 3C)',
        address: 'Временный склад для проверки перемещений',
      });
      assert.equal(warehouseB.source, 'erp');
      assert.equal(warehouseB.isPreCutoverTest, true);

      // Two receipts on defaultWh for prodTransfer: Batch 1 (3 @ 100.00), Batch 2 (4 @ 250.00)
      const recB1 = await createReceiptDraftService(ownerActor, {
        warehouseId: defaultWh.id,
        currency: 'RUB',
        extraCostsAmount: '0.00',
        receivedAt: new Date(Date.now() - 60_000).toISOString(),
        reason: 'Партия 1 по 100 руб',
        items: [{ productId: prodTransfer.id, qty: '3', unitPrice: '100.00', allocatedExtraCost: '0.00', costSource: 'purchase_doc' }],
      });
      await postWarehouseDocumentService(ownerActor, 'purchase_receipt', recB1.id, { confirmNegativeStock: false });

      const recB2 = await createReceiptDraftService(ownerActor, {
        warehouseId: defaultWh.id,
        currency: 'RUB',
        extraCostsAmount: '0.00',
        receivedAt: new Date(Date.now() - 30_000).toISOString(),
        reason: 'Партия 2 по 250 руб',
        items: [{ productId: prodTransfer.id, qty: '4', unitPrice: '250.00', allocatedExtraCost: '0.00', costSource: 'purchase_doc' }],
      });
      await postWarehouseDocumentService(ownerActor, 'purchase_receipt', recB2.id, { confirmNegativeStock: false });

      // Transfer 5 units from defaultWh -> warehouseB (should consume 3@100 + 2@250 and create 2 distinct layers on B!)
      const transferB = await createTransferDraftService(ownerActor, {
        fromWarehouseId: defaultWh.id,
        toWarehouseId: warehouseB.id,
        reason: 'Пополнение склада B',
        items: [{ productId: prodTransfer.id, qty: '5' }],
      });
      const postedTransferB = await postWarehouseDocumentService(
        ownerActor,
        'stock_transfer',
        transferB.id,
        { confirmNegativeStock: false },
      );
      assert.equal(postedTransferB.document.status, 'posted');
      assert.equal(postedTransferB.document.movements.length, 2);
      assert.equal(postedTransferB.document.fifoLayers.length, 2);

      const destLayers = postedTransferB.document.fifoLayers
        .filter((l) => l.warehouseId === warehouseB.id)
        .sort((a, b) => Number(a.unitCost ?? 0) - Number(b.unitCost ?? 0));
      assert.equal(destLayers.length, 2);
      assert.equal(destLayers[0].originalQty, '3.000');
      assert.equal(destLayers[0].unitCost, '100.00');
      assert.ok(destLayers[0].sourceCostLayerId);
      assert.equal(destLayers[1].originalQty, '2.000');
      assert.equal(destLayers[1].unitCost, '250.00');
      assert.ok(destLayers[1].sourceCostLayerId);

      // Write-off 4 units on warehouseB -> FIFO MUST consume 3@100 + 1@250 = 550.00 total!
      const woOnB = await createAdjustmentDraftService(ownerActor, {
        warehouseId: warehouseB.id,
        adjustmentKind: 'write_off',
        reason: 'Списание со склада B для проверки FIFO lineage',
        items: [{ productId: prodTransfer.id, qtyDelta: '-4' }],
      });
      const postedWoOnB = await postWarehouseDocumentService(
        ownerActor,
        'stock_adjustment',
        woOnB.id,
        { confirmNegativeStock: false },
      );
      assert.equal(postedWoOnB.document.fifoAllocations.length, 2);
      const totalCogsB = postedWoOnB.document.fifoAllocations.reduce(
        (sum, a) => sum + Number(a.totalCost ?? 0),
        0,
      );
      assert.equal(totalCogsB, 550);

      // Cancelling transfer while dest layers on B are consumed MUST be blocked with 409!
      await assert.rejects(
        () =>
          cancelWarehouseDocumentService(ownerActor, 'stock_transfer', transferB.id, {
            cancelReason: 'Нельзя отменить пока слои на B потреблены',
          }),
        (err: unknown) =>
          (err as { statusCode?: number; code?: string }).statusCode === 409 &&
          (err as { code?: string }).code === 'COST_LAYER_ALREADY_CONSUMED',
      );

      // =========================================================================
      // SCENARIO C: Inventory Count with stock_unknown, Surplus, Shortage & Discrepancies
      // =========================================================================
      // Seed an isolated stock_unknown balance ONLY on temporary ERP warehouseB!
      await db.execute(sql`
        INSERT INTO inventory_balances (
          warehouse_id, product_id, physical_qty, ledger_qty, reserved_qty, external_sync_status
        )
        VALUES (${warehouseB.id}::uuid, ${prodUnknown.id}::uuid, 0, 0, 0, 'unknown')
        ON CONFLICT (warehouse_id, product_id) DO NOTHING
      `);

      const invCountDraft = await createInventoryCountDraftService(ownerActor, {
        warehouseId: warehouseB.id,
        reason: 'Тестовая инвентаризация склада B',
        items: [],
      });

      // Populate draft from warehouseB balances (prodTransfer has 1 remaining, prodUnknown has stock_unknown)
      const popRes = await populateInventoryCountDraftService(ownerActor, invCountDraft.id, {
        includeZeroStock: false,
        includeUnknownStock: true,
        limit: 50,
      });
      assert.ok(popRes.addedCount >= 2);

      const unknownItem = popRes.document.items.find((i) => i.productId === prodUnknown.id)!;
      assert.equal(unknownItem.expectedIsUnknown, true);
      assert.equal(unknownItem.expectedQty, null);
      assert.equal(unknownItem.countedQty, null);

      // Posting with uncounted items MUST fail with 400 INCOMPLETE_INVENTORY_COUNT (stock_unknown is NEVER auto-zeroed!)
      await assert.rejects(
        () =>
          postWarehouseDocumentService(ownerActor, 'inventory_count', invCountDraft.id, {
            confirmNegativeStock: false,
          }),
        (err: unknown) =>
          (err as { statusCode?: number; code?: string }).statusCode === 400 &&
          (err as { code?: string }).code === 'INCOMPLETE_INVENTORY_COUNT',
      );

      // Enter explicit human counts:
      // - prodUnknown (stock_unknown): countedQty = 0 (confirms real zero -> sync_status = ok, no illegal 0 movement)
      // - prodTransfer (expected = 1): countedQty = 3 (surplus +2 @ 220.00)
      const updatedCount = await updateInventoryCountDraftService(ownerActor, invCountDraft.id, {
        warehouseId: warehouseB.id,
        reason: 'Тестовая инвентаризация склада B (заполнено)',
        items: [
          { productId: prodUnknown.id, countedQty: '0', note: 'Подтверждён ноль на полке' },
          {
            productId: prodTransfer.id,
            countedQty: '3',
            unitCost: '220.00',
            costSource: 'estimated',
            note: 'Излишек 2 шт',
          },
        ],
      });
      assert.equal(updatedCount.items.length, 2);

      const postedCount = await postWarehouseDocumentService(
        ownerActor,
        'inventory_count',
        invCountDraft.id,
        { confirmNegativeStock: false },
      );
      assert.equal(postedCount.document.status, 'posted');
      // Only prodTransfer has diff (+2); prodUnknown had counted=0 so NO movement with qty_delta=0!
      assert.equal(postedCount.document.movements.length, 1);
      assert.equal(postedCount.document.movements[0].movementType, 'inventory_count_diff');
      assert.equal(postedCount.document.movements[0].qtyDelta, '2.000');

      // Check prodUnknown external_sync_status transitioned to 'ok' on warehouseB
      const unkBalRes = await db.execute(sql`
        SELECT external_sync_status, physical_qty::text AS physical_qty
        FROM inventory_balances
        WHERE warehouse_id = ${warehouseB.id}::uuid AND product_id = ${prodUnknown.id}::uuid
      `);
      const unkBal = normalizeRows<{ external_sync_status: string; physical_qty: string }>(unkBalRes)[0]!;
      assert.equal(unkBal.external_sync_status, 'ok');
      assert.equal(Number(unkBal.physical_qty), 0);

      // Check inventory_audit discrepancies were created and test controlled review on one of them
      const auditDiscRes = await db.execute(sql`
        SELECT id, stream, probable_cause, status
        FROM inventory_discrepancies
        WHERE related_document_type = 'inventory_count'
          AND related_document_id = ${invCountDraft.id}::uuid
          AND is_pre_cutover_test = TRUE
      `);
      const auditDiscs = normalizeRows<{
        id: string;
        stream: string;
        probable_cause: string;
        status: string;
      }>(auditDiscRes);
      assert.equal(auditDiscs.length, 2);
      assert.ok(auditDiscs.every((d) => d.stream === 'inventory_audit'));

      const reviewed = await reviewInventoryDiscrepancyService(ownerActor, auditDiscs[0].id, {
        status: 'in_review',
        resolutionNote: 'Контрольная проверка тестового расхождения инвентаризации',
      });
      assert.equal(reviewed.status, 'in_review');

      // Verify all historical ledger_reconciliation discrepancies are 100% untouched
      const midBaseline = await readBaseline();
      assert.equal(midBaseline.ledger_reconciliations, baselineBefore.ledger_reconciliations);

      // =========================================================================
      // SCENARIO D: BR-022 Negative Stock Confirmation + Deficit Queue + Settlement
      // =========================================================================
      const negWo = await createAdjustmentDraftService(ownerActor, {
        warehouseId: warehouseB.id,
        adjustmentKind: 'write_off',
        reason: 'Списание в минус по BR-022',
        items: [{ productId: prodNeg.id, qtyDelta: '-3' }],
      });

      // Without confirmation -> MUST return 409 NEGATIVE_STOCK_CONFIRMATION_REQUIRED with shortages
      await assert.rejects(
        () =>
          postWarehouseDocumentService(ownerActor, 'stock_adjustment', negWo.id, {
            confirmNegativeStock: false,
          }),
        (err: unknown) => {
          const appErr = err as { statusCode?: number; code?: string; details?: { shortages?: unknown[] } };
          return (
            appErr.statusCode === 409 &&
            appErr.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED' &&
            Array.isArray(appErr.details?.shortages) &&
            appErr.details!.shortages!.length === 1
          );
        },
      );

      // With explicit confirmation -> posts, drives stock to -3, creates open negative queue row
      const postedNegWo = await postWarehouseDocumentService(
        ownerActor,
        'stock_adjustment',
        negWo.id,
        { confirmNegativeStock: true },
      );
      assert.equal(postedNegWo.document.status, 'posted');
      assert.equal(postedNegWo.document.negativeStockConfirmed, true);
      assert.equal(postedNegWo.document.negativeStockQueue.length, 1);
      assert.equal(postedNegWo.document.negativeStockQueue[0].status, 'open');
      assert.equal(postedNegWo.document.negativeStockQueue[0].shortageQty, '3.000');

      // Subsequent receipt of +5 @ 400.00 on warehouseB settles the 3-unit deficit and leaves 2.000 open in FIFO!
      const settleRec = await createReceiptDraftService(ownerActor, {
        warehouseId: warehouseB.id,
        currency: 'RUB',
        extraCostsAmount: '0.00',
        reason: 'Поступление погашающее дефицит BR-022',
        items: [{ productId: prodNeg.id, qty: '5', unitPrice: '400.00', allocatedExtraCost: '0.00', costSource: 'purchase_doc' }],
      });
      const postedSettleRec = await postWarehouseDocumentService(
        ownerActor,
        'purchase_receipt',
        settleRec.id,
        { confirmNegativeStock: false },
      );
      assert.equal(postedSettleRec.document.fifoLayers[0].originalQty, '5.000');
      assert.equal(postedSettleRec.document.fifoLayers[0].remainingQty, '2.000');

      // Re-fetch prior write-off -> queue entry is now settled, prior document itself untouched!
      const negWoAfter = await getWarehouseDocumentDetailService(
        ownerActor,
        'stock_adjustment',
        negWo.id,
      );
      assert.equal(negWoAfter.negativeStockQueue[0].status, 'settled');
      assert.equal(negWoAfter.negativeStockQueue[0].settledQty, '3.000');

      // =========================================================================
      // SCENARIO E: Idempotency, Concurrency Double-Post, Copy, Registry & Search
      // =========================================================================
      const idempKey = `stage3c-idemp-create-${Date.now()}`;
      const d1 = await createReceiptDraftService(ownerActor, {
        warehouseId: warehouseB.id,
        currency: 'RUB',
        extraCostsAmount: '0.00',
        idempotencyKey: idempKey,
        items: [{ productId: prodKnown.id, qty: '2', unitPrice: '50.00', allocatedExtraCost: '0.00', costSource: 'purchase_doc' }],
      });
      const d2 = await createReceiptDraftService(ownerActor, {
        warehouseId: warehouseB.id,
        currency: 'RUB',
        extraCostsAmount: '0.00',
        idempotencyKey: idempKey,
        items: [{ productId: prodKnown.id, qty: '2', unitPrice: '50.00', allocatedExtraCost: '0.00', costSource: 'purchase_doc' }],
      });
      assert.equal(d1.id, d2.id);

      // Copy document creates new draft with copiedFromId
      const copied = await copyWarehouseDocumentService(ownerActor, 'purchase_receipt', d1.id);
      assert.notEqual(copied.id, d1.id);
      assert.equal(copied.copiedFromId, d1.id);
      assert.equal(copied.status, 'draft');

      // Concurrent double-post on d1 -> must produce strictly 1 stock movement!
      const concurrentResults = await Promise.allSettled([
        postWarehouseDocumentService(ownerActor, 'purchase_receipt', d1.id, { confirmNegativeStock: false }),
        postWarehouseDocumentService(ownerActor, 'purchase_receipt', d1.id, { confirmNegativeStock: false }),
      ]);
      const fulfilledCount = concurrentResults.filter((r) => r.status === 'fulfilled').length;
      const rejectedCount = concurrentResults.filter((r) => r.status === 'rejected').length;
      assert.equal(fulfilledCount, 1);
      assert.equal(rejectedCount, 1);

      const d1Detail = await getWarehouseDocumentDetailService(ownerActor, 'purchase_receipt', d1.id);
      assert.equal(d1Detail.movements.length, 1);

      // Idempotent replay of already-posted receipt A? Check idempotencyKey replay on newly posted copied doc
      const replayKey = `stage3c-post-replay-${Date.now()}`;
      const p1 = await postWarehouseDocumentService(ownerActor, 'purchase_receipt', copied.id, {
        confirmNegativeStock: false,
        idempotencyKey: replayKey,
      });
      const p2 = await postWarehouseDocumentService(ownerActor, 'purchase_receipt', copied.id, {
        confirmNegativeStock: false,
        idempotencyKey: replayKey,
      });
      assert.equal(p1.idempotentReplay, false);
      assert.equal(p2.idempotentReplay, true);
      assert.equal(p2.document.movements.length, 1);

      // Verify v_documents_registry contains both stock_transfer and inventory_count
      const regRes = await db.execute(sql`
        SELECT doc_type, count(*)::int AS cnt
        FROM v_documents_registry
        WHERE doc_id IN (${transferB.id}::uuid, ${invCountDraft.id}::uuid)
        GROUP BY doc_type
      `);
      const regMap = new Map(
        normalizeRows<{ doc_type: string; cnt: number }>(regRes).map((r) => [r.doc_type, r.cnt]),
      );
      assert.equal(regMap.get('stock_transfer'), 1);
      assert.equal(regMap.get('inventory_count'), 1);

      // Verify warehouse documents list & FIFO overview & product search work
      const listRes = await listWarehouseDocumentsService(ownerActor, {
        source: 'erp',
        page: 1,
        limit: 50,
      });
      assert.ok(listRes.total >= 6);

      const fifoOverviewOwner = await getWarehouseFifoOverviewService(ownerActor, warehouseB.id);
      assert.equal(fifoOverviewOwner.costVisible, true);
      assert.ok(fifoOverviewOwner.openLayersCount >= 1);

      const fifoOverviewSeller = await getWarehouseFifoOverviewService(sellerActor, warehouseB.id);
      assert.equal(fifoOverviewSeller.costVisible, false);
      assert.equal(fifoOverviewSeller.openLayersTotalValue, null);

      const searchProducts = await searchStockableProductsService(ownerActor, {
        warehouseId: warehouseB.id,
        limit: 10,
      });
      assert.ok(searchProducts.length > 0);
      assert.ok(searchProducts.every((p) => p.productKind !== 'parent_template'));
    } finally {
      // =========================================================================
      // PRE-CUTOVER CLEANUP & EXACT BASELINE RESTORATION
      // =========================================================================
      const dryRun = await cleanupPreCutoverTestData({
        actorUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: true,
        auditSource: 'api',
        requestId: 'stage3c-cleanup-dryrun',
      });
      assert.equal(dryRun.dryRun, true);

      const execRes = await cleanupPreCutoverTestData({
        actorUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: false,
        confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
        auditSource: 'api',
        requestId: 'stage3c-cleanup-exec',
      });
      assert.equal(execRes.dryRun, false);
      assert.ok(execRes.auditLogId);

      // Clean up the zero-movement audit log entries? NO! audit_logs are immutable by design.
      // Verify zero pre-cutover operational rows remain and exact historical baseline is 100% preserved!
      const verifyAfter = await cleanupPreCutoverTestData({
        actorUserId,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
        dryRun: true,
        auditSource: 'api',
        requestId: 'stage3c-cleanup-verify',
      });
      assert.equal(verifyAfter.counts.stockMovements, 0);
      assert.equal(verifyAfter.counts.inventoryCostLayers, 0);
      assert.equal(verifyAfter.counts.inventoryCostAllocations, 0);
      assert.equal(verifyAfter.counts.inventoryNegativeStockQueue, 0);
      assert.equal(verifyAfter.counts.purchaseReceipts, 0);
      assert.equal(verifyAfter.counts.stockAdjustments, 0);
      assert.equal(verifyAfter.counts.stockTransfers, 0);
      assert.equal(verifyAfter.counts.inventoryCounts, 0);
      assert.equal(verifyAfter.counts.inventoryDiscrepancies, 0);
      assert.equal(verifyAfter.counts.warehouses, 0);

      const baselineAfter = await readBaseline();
      assert.equal(baselineAfter.cloudshop_products, baselineBefore.cloudshop_products);
      assert.equal(baselineAfter.cloudshop_docs, baselineBefore.cloudshop_docs);
      assert.equal(baselineAfter.cloudshop_movements, baselineBefore.cloudshop_movements);
      assert.equal(baselineAfter.total_balances, baselineBefore.total_balances);
      assert.equal(baselineAfter.open_discrepancies, baselineBefore.open_discrepancies);
      assert.equal(baselineAfter.ledger_reconciliations, baselineBefore.ledger_reconciliations);

      await closePool();
    }
  },
);
