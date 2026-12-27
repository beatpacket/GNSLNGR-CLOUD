import { Router } from 'express';
import {
  cancelSaleSchema,
  createSaleSchema,
  postSaleSchema,
  saleLifecycleActionSchema,
  salesCustomerSearchQuerySchema,
  salesProductSearchQuerySchema,
  salesQuerySchema,
  salesSummaryQuerySchema,
  updateSaleSchema,
} from '../../../../shared/index.ts';
import {
  cancelSaleService,
  copySaleService,
  createSaleDraftService,
  getSaleDetailService,
  getSalesSummaryService,
  listSalesService,
  listSalesWarehousesService,
  postSaleService,
  returnSaleToDraftService,
  searchSalesCustomersService,
  searchSalesProductsService,
  submitSaleForReviewService,
  updateSaleDraftService,
  type SalesActorContext,
} from '../../services/sales-operational.service.ts';
import {
  type AuthenticatedRequest,
  requireAuth,
  requirePermission,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

function buildActor(req: AuthenticatedRequest): SalesActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    roles: user.roles.map((r) => r.code),
    permissions: user.permissions,
    auditSource: 'web_ui',
    requestId: req.requestId ?? null,
  };
}

export const salesRouter = Router();

salesRouter.use(requireAuth);
salesRouter.use(requirePermission('sales.read'));

// Static lookup endpoints must precede /:id
salesRouter.get(
  '/summary',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = salesSummaryQuerySchema.parse(req.query);
    const summary = await getSalesSummaryService(buildActor(req), query);
    res.json(summary);
  }),
);

salesRouter.get(
  '/warehouses',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listSalesWarehousesService(buildActor(req));
    res.json({ items });
  }),
);

salesRouter.get(
  '/products/search',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = salesProductSearchQuerySchema.parse(req.query);
    const items = await searchSalesProductsService(buildActor(req), query);
    res.json({ items });
  }),
);

salesRouter.get(
  '/customers/search',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = salesCustomerSearchQuerySchema.parse(req.query);
    const items = await searchSalesCustomersService(buildActor(req), query);
    res.json({ items });
  }),
);

salesRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = salesQuerySchema.parse(req.query);
    const result = await listSalesService(buildActor(req), query);
    res.json(result);
  }),
);

salesRouter.post(
  '/',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createSaleSchema.parse(req.body ?? {});
    const result = await createSaleDraftService(buildActor(req), body);
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  }),
);

salesRouter.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getSaleDetailService(buildActor(req), String(req.params['id'] ?? ''));
    res.json(detail);
  }),
);

salesRouter.patch(
  '/:id',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateSaleSchema.parse(req.body ?? {});
    const updated = await updateSaleDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

salesRouter.post(
  '/:id/copy',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const copied = await copySaleService(buildActor(req), String(req.params['id'] ?? ''));
    res.status(201).json(copied);
  }),
);

salesRouter.post(
  '/:id/submit',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = saleLifecycleActionSchema.parse(req.body ?? {});
    const updated = await submitSaleForReviewService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

salesRouter.post(
  '/:id/return-draft',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = saleLifecycleActionSchema.parse(req.body ?? {});
    const updated = await returnSaleToDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

salesRouter.post(
  '/:id/post',
  requirePermission('sales.post'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = postSaleSchema.parse(req.body ?? {});
    const result = await postSaleService(buildActor(req), String(req.params['id'] ?? ''), body);
    res.json(result);
  }),
);

salesRouter.post(
  '/:id/cancel',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = cancelSaleSchema.parse(req.body ?? {});
    const cancelled = await cancelSaleService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(cancelled);
  }),
);
