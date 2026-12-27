import { Router } from 'express';
import {
  cancelPurchaseOrderSchema,
  cancelPurchaseReceiptSchema,
  closeShortPurchaseOrderSchema,
  createPurchaseOrderSchema,
  createPurchaseReceiptSchema,
  createSupplierSchema,
  postPurchaseReceiptSchema,
  previewExpenseAllocationSchema,
  purchaseOrdersQuerySchema,
  purchaseReceiptsQuerySchema,
  recognizePurchaseReceiptSchema,
  updatePurchaseOrderSchema,
  updatePurchaseReceiptSchema,
  updateSupplierSchema,
  upsertProductSupplierSchema,
} from '../../../../shared/index.ts';
import { computePurchaseReceiptExpenseAllocation } from '../../services/purchase-expense-allocator.ts';
import {
  cancelPurchaseOrderService,
  closeShortPurchaseOrderService,
  copyPurchaseOrderService,
  createPurchaseOrderService,
  getPurchaseOrderDetailService,
  listPurchaseOrdersService,
  openPurchaseOrderService,
  updatePurchaseOrderDraftService,
} from '../../services/purchasing-orders.service.ts';
import {
  cancelPurchaseReceiptService,
  copyPurchaseReceiptService,
  createPurchaseReceiptDraftService,
  getPurchaseReceiptDetailService,
  listPurchaseReceiptsService,
  postPurchaseReceiptService,
  updatePurchaseReceiptDraftService,
} from '../../services/purchasing-receipts.service.ts';
import { recognizePurchaseReceiptService } from '../../services/purchasing-recognize.service.ts';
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
} from '../../services/purchasing-suppliers.service.ts';
import {
  type AuthenticatedRequest,
  requireAuth,
  requirePermission,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const purchasingRouter = Router();

purchasingRouter.use(requireAuth);

function buildActor(req: AuthenticatedRequest): PurchasingActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    roles: user.roles.map((r) => r.code),
    permissions: user.permissions,
    auditSource: 'web_ui',
    requestId: req.requestId ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* 3D.6 — Purchasing Analytics & Expense Allocation Preview                   */
/* -------------------------------------------------------------------------- */

purchasingRouter.get(
  '/analytics/overview',
  requirePermission('purchases.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const overview = await getPurchasingAnalyticsOverviewService(buildActor(req));
    res.json(overview);
  }),
);

purchasingRouter.post(
  '/expenses/preview',
  requirePermission('purchases.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = previewExpenseAllocationSchema.parse(req.body);
    const computation = computePurchaseReceiptExpenseAllocation({
      method: body.allocationMethod,
      items: body.items.map((item) => ({
        qty: item.qty,
        unitPrice: item.unitPrice ?? null,
        manualAllocatedExtraCost: item.manualAllocatedExtraCost ?? null,
      })),
      expenses: body.expenses.map((exp) => ({
        amount: exp.amount,
        counterpartyType: exp.counterpartyType,
        includeInSupplierPayable: exp.includeInSupplierPayable,
      })),
      discountAmount: body.discountAmount ?? '0.00',
    });
    res.json({
      method: computation.method,
      subtotalAmount: computation.goodsSubtotalStr,
      discountAmount: computation.discountStr,
      extraCostsAmount: computation.totalExpensesStr,
      supplierOwnedExpensesAmount: computation.supplierOwnedExpensesStr,
      separateCarrierExpensesAmount: computation.separateCarrierExpensesStr,
      supplierPayableAmount: computation.supplierPayableAmountStr,
      totalAmount: computation.totalLandedCostStr,
      lines: computation.lines.map((line, idx) => ({
        index: line.index,
        productId: body.items[idx]?.productId ?? '',
        qty: line.qtyStr,
        baseUnitPrice: line.baseUnitPriceStr,
        goodsLineTotal: line.goodsLineTotalStr,
        allocatedExtraCost: line.allocatedExtraCostStr,
        allocatedExtraUnitCost: line.allocatedExtraUnitCostStr,
        landedLineTotal: line.landedLineTotalStr,
        landedUnitCost: line.landedUnitCostStr,
      })),
    });
  }),
);

/* -------------------------------------------------------------------------- */
/* 3D.1 — Operational Suppliers & Product-Suppliers                           */
/* -------------------------------------------------------------------------- */

purchasingRouter.get(
  '/suppliers/:id',
  requirePermission('purchases.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getSupplierOperationalDetailService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.json(detail);
  }),
);

purchasingRouter.post(
  '/suppliers',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createSupplierSchema.parse(req.body);
    const created = await createSupplierService(buildActor(req), body);
    res.status(201).json(created);
  }),
);

purchasingRouter.patch(
  '/suppliers/:id',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateSupplierSchema.parse(req.body);
    const updated = await updateSupplierService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

purchasingRouter.post(
  '/suppliers/:id/archive',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const updated = await archiveSupplierService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.json(updated);
  }),
);

purchasingRouter.post(
  '/suppliers/:id/restore',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const updated = await restoreSupplierService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.json(updated);
  }),
);

purchasingRouter.put(
  '/suppliers/:id/products',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = upsertProductSupplierSchema.parse(req.body);
    const link = await upsertSupplierProductLinkService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(link);
  }),
);

purchasingRouter.delete(
  '/suppliers/:id/products/:productId',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const result = await deleteSupplierProductLinkService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      String(req.params['productId'] ?? ''),
    );
    res.json(result);
  }),
);

/* -------------------------------------------------------------------------- */
/* 3D.2 — Purchase Orders                                                     */
/* -------------------------------------------------------------------------- */

purchasingRouter.get(
  '/orders',
  requirePermission('purchases.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = purchaseOrdersQuerySchema.parse(req.query);
    const result = await listPurchaseOrdersService(buildActor(req), query);
    res.json(result);
  }),
);

purchasingRouter.get(
  '/orders/:id',
  requirePermission('purchases.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getPurchaseOrderDetailService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.json(detail);
  }),
);

purchasingRouter.post(
  '/orders',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createPurchaseOrderSchema.parse(req.body);
    const created = await createPurchaseOrderService(buildActor(req), body);
    res.status(201).json(created);
  }),
);

purchasingRouter.patch(
  '/orders/:id',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updatePurchaseOrderSchema.parse(req.body);
    const updated = await updatePurchaseOrderDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

purchasingRouter.post(
  '/orders/:id/copy',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const copied = await copyPurchaseOrderService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.status(201).json(copied);
  }),
);

purchasingRouter.post(
  '/orders/:id/open',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const opened = await openPurchaseOrderService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.json(opened);
  }),
);

purchasingRouter.post(
  '/orders/:id/close-short',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = closeShortPurchaseOrderSchema.parse(req.body);
    const closed = await closeShortPurchaseOrderService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(closed);
  }),
);

purchasingRouter.post(
  '/orders/:id/cancel',
  requirePermission('purchases.cancel'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = cancelPurchaseOrderSchema.parse(req.body);
    const cancelled = await cancelPurchaseOrderService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(cancelled);
  }),
);

/* -------------------------------------------------------------------------- */
/* 3D.3 & 3D.5 — Purchase Receipts & Additional Expenses                      */
/* -------------------------------------------------------------------------- */

purchasingRouter.get(
  '/receipts',
  requirePermission('purchases.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = purchaseReceiptsQuerySchema.parse(req.query);
    const result = await listPurchaseReceiptsService(buildActor(req), query);
    res.json(result);
  }),
);

purchasingRouter.post(
  '/receipts/recognize',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = recognizePurchaseReceiptSchema.parse(req.body);
    const result = await recognizePurchaseReceiptService(buildActor(req), body);
    res.json(result);
  }),
);

purchasingRouter.get(
  '/receipts/:id',
  requirePermission('purchases.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getPurchaseReceiptDetailService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.json(detail);
  }),
);

purchasingRouter.post(
  '/receipts',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createPurchaseReceiptSchema.parse(req.body);
    const created = await createPurchaseReceiptDraftService(buildActor(req), body);
    res.status(201).json(created);
  }),
);

purchasingRouter.patch(
  '/receipts/:id',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updatePurchaseReceiptSchema.parse(req.body);
    const updated = await updatePurchaseReceiptDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

purchasingRouter.post(
  '/receipts/:id/copy',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const copied = await copyPurchaseReceiptService(
      buildActor(req),
      String(req.params['id'] ?? ''),
    );
    res.status(201).json(copied);
  }),
);

purchasingRouter.post(
  '/receipts/:id/post',
  requirePermission('purchases.post'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = postPurchaseReceiptSchema.parse(req.body ?? {});
    const result = await postPurchaseReceiptService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(result);
  }),
);

purchasingRouter.post(
  '/receipts/:id/cancel',
  requirePermission('purchases.cancel'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = cancelPurchaseReceiptSchema.parse(req.body);
    const cancelled = await cancelPurchaseReceiptService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(cancelled);
  }),
);
