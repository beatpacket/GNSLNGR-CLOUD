import { Router } from 'express';
import { catalogProductsQuerySchema } from '../../../../shared/index.ts';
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
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getCatalogProductDetail(
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);
