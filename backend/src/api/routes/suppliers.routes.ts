import { Router } from 'express';
import { suppliersQuerySchema } from '../../../../shared/index.ts';
import {
  getSupplierDetail,
  getSuppliersList,
  getSuppliersSummary,
} from '../../services/suppliers.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const suppliersRouter = Router();

suppliersRouter.use(requireAuth);
suppliersRouter.use(requirePermission('purchases.read'));

suppliersRouter.get(
  '/summary',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const summary = await getSuppliersSummary(req.authUser!.permissions);
    res.json(summary);
  }),
);

suppliersRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = suppliersQuerySchema.parse(req.query);
    const result = await getSuppliersList(query, req.authUser!.permissions);
    res.json(result);
  }),
);

suppliersRouter.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getSupplierDetail(
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);
