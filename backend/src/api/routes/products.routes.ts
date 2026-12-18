import { Router } from 'express';
import {
  catalogProductsQuerySchema,
  productIdParamSchema,
  updateStrategicRoleBodySchema,
} from '../../../../shared/index.ts';
import {
  getProductStrategicRoleHistory,
  updateProductStrategicRole,
} from '../../services/analytics-stage2b42.service.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  getCatalogFilters,
  getCatalogProductDetail,
  getCatalogProductsList,
} from '../../services/products.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';
import { requireOwnerOrAdmin } from './analytics.routes.ts';

export const productsRouter = Router();

productsRouter.use(requireAuth);
productsRouter.use(requirePermission('products.read'));

productsRouter.get(
  '/filters',
  asyncHandler(async (_req, res) => {
    const filters = await getCatalogFilters();
    res.json(filters);
  }),
);

productsRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = catalogProductsQuerySchema.parse(req.query);
    const result = await getCatalogProductsList(query, req.authUser!.permissions);
    res.json(result);
  }),
);

productsRouter.get(
  '/:id/strategic-role/history',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const result = await getProductStrategicRoleHistory(id);
    res.json(result);
  }),
);

productsRouter.patch(
  '/:id/strategic-role',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const body = updateStrategicRoleBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await updateProductStrategicRole({
      productId: id,
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.json(result);
  }),
);

productsRouter.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getCatalogProductDetail(
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);

