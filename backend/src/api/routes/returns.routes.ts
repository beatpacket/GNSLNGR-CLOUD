import { Router } from 'express';
import {
  cancelReturnSchema,
  createReturnSchema,
  postReturnSchema,
  returnLifecycleActionSchema,
  returnSaleSearchQuerySchema,
  returnsQuerySchema,
  updateReturnSchema,
} from '../../../../shared/index.ts';
import {
  cancelReturnService,
  copyReturnService,
  createReturnDraftService,
  getReturnDetailService,
  getReturnableSaleDetailService,
  getReturnsSummaryService,
  listReturnsService,
  listReturnsWarehousesService,
  postReturnService,
  returnReturnToDraftService,
  searchSalesForReturnService,
  submitReturnForReviewService,
  updateReturnDraftService,
  type ReturnsActorContext,
} from '../../services/returns-operational.service.ts';
import {
  type AuthenticatedRequest,
  requireAuth,
  requirePermission,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

function buildActor(req: AuthenticatedRequest): ReturnsActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    roles: user.roles.map((r) => r.code),
    permissions: user.permissions,
    auditSource: 'web_ui',
    requestId: req.requestId ?? null,
  };
}

export const returnsRouter = Router();

returnsRouter.use(requireAuth);
returnsRouter.use(requirePermission('sales.read'));

// Static routes must precede /:id
returnsRouter.get(
  '/summary',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const summary = await getReturnsSummaryService(buildActor(req));
    res.json(summary);
  }),
);

returnsRouter.get(
  '/warehouses',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listReturnsWarehousesService(buildActor(req));
    res.json({ items });
  }),
);

returnsRouter.get(
  '/sales/search',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = returnSaleSearchQuerySchema.parse(req.query);
    const items = await searchSalesForReturnService(buildActor(req), query);
    res.json({ items });
  }),
);

returnsRouter.get(
  '/sales/:saleId/returnable',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const excludeReturnId =
      typeof req.query['excludeReturnId'] === 'string' && req.query['excludeReturnId'].trim()
        ? req.query['excludeReturnId'].trim()
        : null;
    const detail = await getReturnableSaleDetailService(
      buildActor(req),
      String(req.params['saleId'] ?? ''),
      excludeReturnId,
    );
    res.json(detail);
  }),
);

returnsRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = returnsQuerySchema.parse(req.query);
    const result = await listReturnsService(buildActor(req), query);
    res.json(result);
  }),
);

returnsRouter.post(
  '/',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createReturnSchema.parse(req.body ?? {});
    const result = await createReturnDraftService(buildActor(req), body);
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  }),
);

returnsRouter.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getReturnDetailService(buildActor(req), String(req.params['id'] ?? ''));
    res.json(detail);
  }),
);

returnsRouter.patch(
  '/:id',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateReturnSchema.parse(req.body ?? {});
    const updated = await updateReturnDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

returnsRouter.post(
  '/:id/copy',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const copied = await copyReturnService(buildActor(req), String(req.params['id'] ?? ''));
    res.status(201).json(copied);
  }),
);

returnsRouter.post(
  '/:id/submit',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = returnLifecycleActionSchema.parse(req.body ?? {});
    const updated = await submitReturnForReviewService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

returnsRouter.post(
  '/:id/return-draft',
  requirePermission('sales.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = returnLifecycleActionSchema.parse(req.body ?? {});
    const updated = await returnReturnToDraftService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(updated);
  }),
);

returnsRouter.post(
  '/:id/post',
  requirePermission('sales.post'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = postReturnSchema.parse(req.body ?? {});
    const result = await postReturnService(buildActor(req), String(req.params['id'] ?? ''), body);
    res.json(result);
  }),
);

returnsRouter.post(
  '/:id/cancel',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = cancelReturnSchema.parse(req.body ?? {});
    const cancelled = await cancelReturnService(
      buildActor(req),
      String(req.params['id'] ?? ''),
      body,
    );
    res.json(cancelled);
  }),
);
