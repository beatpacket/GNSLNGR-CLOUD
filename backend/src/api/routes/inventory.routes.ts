import { Router } from 'express';
import {
  inventoryBalancesQuerySchema,
  inventoryDiscrepanciesQuerySchema,
  inventoryMovementsQuerySchema,
} from '../../../../shared/index.ts';
import {
  getInventoryBalanceDetail,
  getInventoryBalancesList,
  getInventoryDiscrepanciesList,
  getInventoryMovementsList,
  getInventorySummary,
} from '../../services/inventory.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const inventoryRouter = Router();

inventoryRouter.use(requireAuth);
inventoryRouter.use(requirePermission('inventory.read'));

inventoryRouter.get(
  '/summary',
  asyncHandler(async (_req, res) => {
    const summary = await getInventorySummary();
    res.json(summary);
  }),
);

inventoryRouter.get(
  '/balances',
  asyncHandler(async (req, res) => {
    const query = inventoryBalancesQuerySchema.parse(req.query);
    const result = await getInventoryBalancesList(query);
    res.json(result);
  }),
);

inventoryRouter.get(
  '/balances/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getInventoryBalanceDetail(
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);

inventoryRouter.get(
  '/movements',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = inventoryMovementsQuerySchema.parse(req.query);
    const result = await getInventoryMovementsList(query, req.authUser!.permissions);
    res.json(result);
  }),
);

inventoryRouter.get(
  '/discrepancies',
  asyncHandler(async (req, res) => {
    const query = inventoryDiscrepanciesQuerySchema.parse(req.query);
    const result = await getInventoryDiscrepanciesList(query);
    res.json(result);
  }),
);
