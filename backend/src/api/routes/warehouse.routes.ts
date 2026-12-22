import { Router } from 'express';
import {
  cancelWarehouseDocumentSchema,
  createAdjustmentSchema,
  createInventoryCountSchema,
  createReceiptSchema,
  createTransferSchema,
  createWarehouseSchema,
  populateInventoryCountSchema,
  postWarehouseDocumentSchema,
  reviewDiscrepancySchema,
  transitionWarehouseDocumentSchema,
  updateAdjustmentSchema,
  updateInventoryCountSchema,
  updateReceiptSchema,
  updateTransferSchema,
  WAREHOUSE_DOC_TYPES,
  type WarehouseDocType,
  warehouseDocumentsQuerySchema,
} from '../../../../shared/index.ts';
import { AppError } from '../../services/auth.service.ts';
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
  listSuppliersService,
  listWarehouseDocumentsService,
  listWarehousesService,
  populateInventoryCountDraftService,
  postWarehouseDocumentService,
  returnWarehouseDocumentToDraftService,
  reviewInventoryDiscrepancyService,
  searchStockableProductsService,
  submitWarehouseDocumentForReviewService,
  updateAdjustmentDraftService,
  updateInventoryCountDraftService,
  updateReceiptDraftService,
  updateTransferDraftService,
  type WarehouseActorContext,
} from '../../services/warehouse-operations.service.ts';
import {
  type AuthenticatedRequest,
  requireAuth,
  requirePermission,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const warehouseRouter = Router();

warehouseRouter.use(requireAuth);

function buildActor(req: AuthenticatedRequest): WarehouseActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    roles: user.roles.map((r) => r.code),
    permissions: user.permissions,
    auditSource: 'web_ui',
    requestId: req.requestId ?? null,
  };
}

function parseDocTypeParam(raw: unknown): WarehouseDocType {
  const clean = String(raw ?? '').trim();
  if ((WAREHOUSE_DOC_TYPES as readonly string[]).includes(clean)) {
    return clean as WarehouseDocType;
  }
  throw new AppError(
    400,
    'INVALID_DOCUMENT_TYPE',
    'Неподдерживаемый тип складского документа (допустимы: purchase_receipt, stock_adjustment, stock_transfer, inventory_count).',
  );
}

// --- Warehouses & Reference Lookups ---

warehouseRouter.get(
  '/warehouses',
  requirePermission('inventory.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listWarehousesService(buildActor(req));
    res.json({ items });
  }),
);

warehouseRouter.post(
  '/warehouses',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createWarehouseSchema.parse(req.body);
    const warehouse = await createWarehouseService(buildActor(req), body);
    res.status(201).json(warehouse);
  }),
);

warehouseRouter.get(
  '/suppliers',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const q = typeof req.query['q'] === 'string' ? req.query['q'] : undefined;
    const items = await listSuppliersService(buildActor(req), q);
    res.json({ items });
  }),
);

warehouseRouter.get(
  '/products',
  requirePermission('inventory.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const warehouseId = String(req.query['warehouseId'] ?? '').trim();
    if (!warehouseId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Необходимо указать warehouseId.');
    }
    const q = typeof req.query['q'] === 'string' ? req.query['q'] : undefined;
    const limit = req.query['limit'] ? Number(req.query['limit']) : 30;
    const items = await searchStockableProductsService(buildActor(req), {
      warehouseId,
      q,
      limit: Number.isFinite(limit) ? limit : 30,
    });
    res.json({ items });
  }),
);

warehouseRouter.get(
  '/fifo/overview',
  requirePermission('inventory.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const warehouseId =
      typeof req.query['warehouseId'] === 'string' && req.query['warehouseId'].trim()
        ? req.query['warehouseId'].trim()
        : undefined;
    const overview = await getWarehouseFifoOverviewService(buildActor(req), warehouseId);
    res.json(overview);
  }),
);

// --- Unified Warehouse Documents Registry & Detail ---

warehouseRouter.get(
  '/documents',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = warehouseDocumentsQuerySchema.parse(req.query);
    const result = await listWarehouseDocumentsService(buildActor(req), query);
    res.json(result);
  }),
);

warehouseRouter.get(
  '/documents/:docType/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const docType = parseDocTypeParam(req.params['docType']);
    const detail = await getWarehouseDocumentDetailService(
      buildActor(req),
      docType,
      String(req.params['id'] ?? ''),
    );
    res.json(detail);
  }),
);

// --- Draft Creation & Editing per Operation Type ---

warehouseRouter.post(
  '/receipts',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createReceiptSchema.parse(req.body);
    const detail = await createReceiptDraftService(buildActor(req), body);
    res.status(201).json(detail);
  }),
);

warehouseRouter.put(
  '/receipts/:id',
  requirePermission('purchases.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateReceiptSchema.parse(req.body);
    const detail = await updateReceiptDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(detail);
  }),
);

warehouseRouter.post(
  '/adjustments',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createAdjustmentSchema.parse(req.body);
    const detail = await createAdjustmentDraftService(buildActor(req), body);
    res.status(201).json(detail);
  }),
);

warehouseRouter.put(
  '/adjustments/:id',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateAdjustmentSchema.parse(req.body);
    const detail = await updateAdjustmentDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(detail);
  }),
);

warehouseRouter.post(
  '/transfers',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createTransferSchema.parse(req.body);
    const detail = await createTransferDraftService(buildActor(req), body);
    res.status(201).json(detail);
  }),
);

warehouseRouter.put(
  '/transfers/:id',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateTransferSchema.parse(req.body);
    const detail = await updateTransferDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(detail);
  }),
);

warehouseRouter.post(
  '/inventory-counts',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createInventoryCountSchema.parse(req.body);
    const detail = await createInventoryCountDraftService(buildActor(req), body);
    res.status(201).json(detail);
  }),
);

warehouseRouter.put(
  '/inventory-counts/:id',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateInventoryCountSchema.parse(req.body);
    const detail = await updateInventoryCountDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(detail);
  }),
);

warehouseRouter.post(
  '/inventory-counts/:id/populate',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = populateInventoryCountSchema.parse(req.body ?? {});
    const result = await populateInventoryCountDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(result);
  }),
);

// --- Lifecycle Transitions: Copy, Submit, Return Draft, Post, Cancel ---

warehouseRouter.post(
  '/documents/:docType/:id/copy',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const docType = parseDocTypeParam(req.params['docType']);
    const detail = await copyWarehouseDocumentService(
      buildActor(req),
      docType,
      String(req.params['id'] ?? ''),
    );
    res.status(201).json(detail);
  }),
);

warehouseRouter.post(
  '/documents/:docType/:id/submit',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const docType = parseDocTypeParam(req.params['docType']);
    const body = transitionWarehouseDocumentSchema.parse(req.body ?? {});
    const detail = await submitWarehouseDocumentForReviewService(
      buildActor(req),
      docType,
      String(req.params['id'] ?? ''),
      body.note,
    );
    res.json(detail);
  }),
);

warehouseRouter.post(
  '/documents/:docType/:id/return-draft',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const docType = parseDocTypeParam(req.params['docType']);
    const body = transitionWarehouseDocumentSchema.parse(req.body ?? {});
    const detail = await returnWarehouseDocumentToDraftService(
      buildActor(req),
      docType,
      String(req.params['id'] ?? ''),
      body.note,
    );
    res.json(detail);
  }),
);

warehouseRouter.post(
  '/documents/:docType/:id/post',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const docType = parseDocTypeParam(req.params['docType']);
    const body = postWarehouseDocumentSchema.parse(req.body ?? {});
    const result = await postWarehouseDocumentService(
      buildActor(req),
      docType,
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(result);
  }),
);

warehouseRouter.post(
  '/documents/:docType/:id/cancel',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const docType = parseDocTypeParam(req.params['docType']);
    const body = cancelWarehouseDocumentSchema.parse(req.body ?? {});
    const detail = await cancelWarehouseDocumentService(
      buildActor(req),
      docType,
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(detail);
  }),
);

// --- Controlled Discrepancy Review ---

warehouseRouter.patch(
  '/discrepancies/:id',
  requirePermission('inventory.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = reviewDiscrepancySchema.parse(req.body);
    const updated = await reviewInventoryDiscrepancyService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);
