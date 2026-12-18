import { Router } from 'express';
import { customersQuerySchema } from '../../../../shared/index.ts';
import {
  getCustomerDetail,
  getCustomersList,
  getCustomersSummary,
} from '../../services/customers.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const customersRouter = Router();

customersRouter.use(requireAuth);
customersRouter.use(requirePermission('customers.read'));

customersRouter.get(
  '/summary',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const summary = await getCustomersSummary(req.authUser!.permissions);
    res.json(summary);
  }),
);

customersRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = customersQuerySchema.parse(req.query);
    const result = await getCustomersList(query, req.authUser!.permissions);
    res.json(result);
  }),
);

customersRouter.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getCustomerDetail(
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);
