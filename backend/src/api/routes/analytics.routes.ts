import { Router, type NextFunction, type Response } from 'express';
import {
  analyticsExclusionIdParamSchema,
  analyticsExclusionsQuerySchema,
  analyticsRecalculateBodySchema,
  analyticsRunsQuerySchema,
  createAnalyticsExclusionBodySchema,
  revokeAnalyticsExclusionBodySchema,
} from '../../../../shared/analytics.ts';
import {
  analyticsAssortmentQuerySchema,
  analyticsBasketPairsQuerySchema,
  analyticsSalesSummaryQuerySchema,
  analyticsSalesTimeseriesQuerySchema,
  analyticsStage2b42RecalculateBodySchema,
} from '../../../../shared/analytics-stage2b42.ts';
import { analyticsInventoryHealthQuerySchema } from '../../../../shared/analytics-stage2b43.ts';
import {
  analyticsMarginQuerySchema,
  analyticsRfmCustomersQuerySchema,
} from '../../../../shared/analytics-stage2b44.ts';
import { writeAuditLog } from '../../repositories/audit.repository.ts';
import {
  createAnalyticsExclusion,
  getAnalyticsExclusions,
  getAnalyticsRuns,
  requestAnalyticsRecalculation,
  revokeAnalyticsExclusion,
} from '../../services/analytics.service.ts';
import {
  getAnalyticsAssortment,
  getAnalyticsBasketPairs,
  getAnalyticsBasketSummary,
  getAnalyticsInventoryEconomics,
  getAnalyticsInventoryHealth,
  getAnalyticsMargin,
  getAnalyticsRfmCustomers,
  getAnalyticsRfmSummary,
  getAnalyticsSalesSummary,
  getAnalyticsSalesTimeseries,
  requestAssortmentRecalculation,
  requestBasketRecalculation,
  requestRfmRecalculation,
} from '../../services/analytics-stage2b42.service.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const analyticsRouter = Router();

/**
 * Stage 2B.4.1 / 2B.4.2 binding rule:
 * Mutating analytics operations (recalculation, exclusions, strategic_role changes) are strictly
 * restricted to owner and admin roles, with denied attempts recorded in audit_logs.
 */
export async function requireOwnerOrAdmin(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const user = req.authUser;
  if (!user) {
    next(new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему'));
    return;
  }

  const allowed = user.roles.some((role) => role.code === 'owner' || role.code === 'admin');
  if (!allowed) {
    await writeAuditLog({
      actorUserId: user.id,
      source: 'api',
      action: 'permission.denied:analytics.mutate_owner_admin_only',
      entityType: 'route',
      newValues: { method: req.method, path: req.path, roles: user.roles },
      result: 'denied',
      requestId: req.requestId,
    });
    next(
      new AppError(
        403,
        'FORBIDDEN',
        'Изменение аналитических расчётов и исключений доступно только владельцу или администратору',
      ),
    );
    return;
  }

  next();
}

analyticsRouter.use(requireAuth);

analyticsRouter.get(
  '/runs',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsRunsQuerySchema.parse(req.query);
    const result = await getAnalyticsRuns(query);
    res.json(result);
  }),
);

analyticsRouter.post(
  '/recalculate',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = analyticsRecalculateBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await requestAnalyticsRecalculation({
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.status(202).json(result);
  }),
);

analyticsRouter.get(
  '/exclusions',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsExclusionsQuerySchema.parse(req.query);
    const result = await getAnalyticsExclusions(query);
    res.json(result);
  }),
);

analyticsRouter.post(
  '/exclusions',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = createAnalyticsExclusionBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const created = await createAnalyticsExclusion({
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.status(201).json(created);
  }),
);

analyticsRouter.patch(
  '/exclusions/:id/revoke',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { id } = analyticsExclusionIdParamSchema.parse(req.params);
    const body = revokeAnalyticsExclusionBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const revoked = await revokeAnalyticsExclusion({
      id,
      actorUserId: user.id,
      revokeNote: body.revokeNote,
      requestId: req.requestId,
    });
    res.json(revoked);
  }),
);

// --- Stage 2B.4.2: Sales APIs ---
analyticsRouter.get(
  '/sales/summary',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsSalesSummaryQuerySchema.parse(req.query);
    const result = await getAnalyticsSalesSummary(query);
    res.json(result);
  }),
);

analyticsRouter.get(
  '/sales/timeseries',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsSalesTimeseriesQuerySchema.parse(req.query);
    const result = await getAnalyticsSalesTimeseries(query);
    res.json(result);
  }),
);

// --- Stage 2B.4.2: Assortment APIs (ABC/XYZ/Syntetos-Boylan/strategic_role) ---
analyticsRouter.get(
  '/assortment',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsAssortmentQuerySchema.parse(req.query);
    const result = await getAnalyticsAssortment(query);
    res.json(result);
  }),
);

analyticsRouter.post(
  '/assortment/recalculate',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = analyticsStage2b42RecalculateBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await requestAssortmentRecalculation({
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.status(202).json(result);
  }),
);

// --- Stage 2B.4.2: Basket APIs (stat_bought_together only) ---
analyticsRouter.get(
  '/basket/summary',
  requirePermission('analytics.read'),
  asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
    const result = await getAnalyticsBasketSummary();
    res.json(result);
  }),
);

analyticsRouter.get(
  '/basket/pairs',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsBasketPairsQuerySchema.parse(req.query);
    const result = await getAnalyticsBasketPairs(query);
    res.json(result);
  }),
);

analyticsRouter.post(
  '/basket/recalculate',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = analyticsStage2b42RecalculateBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await requestBasketRecalculation({
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.status(202).json(result);
  }),
);

// --- Stage 2B.4.3: Stock Health, OOS, Inventory Turnover API ---
analyticsRouter.get(
  '/inventory-health',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsInventoryHealthQuerySchema.parse(req.query);
    const permissions = req.authUser?.permissions ?? [];
    const result = await getAnalyticsInventoryHealth(query, permissions);
    res.json(result);
  }),
);

// --- Stage 2B.4.4: Dual-contour Margin, Inventory Economics & RFM APIs ---
analyticsRouter.get(
  '/margin',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsMarginQuerySchema.parse(req.query);
    const permissions = req.authUser?.permissions ?? [];
    const result = await getAnalyticsMargin(query, permissions);
    res.json(result);
  }),
);

analyticsRouter.get(
  '/inventory-economics',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const permissions = req.authUser?.permissions ?? [];
    const result = await getAnalyticsInventoryEconomics(permissions);
    res.json(result);
  }),
);

analyticsRouter.get(
  '/rfm/summary',
  requirePermission('analytics.read'),
  asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
    const result = await getAnalyticsRfmSummary();
    res.json(result);
  }),
);

analyticsRouter.get(
  '/rfm/customers',
  requirePermission('analytics.read'),
  requirePermission('customers.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsRfmCustomersQuerySchema.parse(req.query);
    const result = await getAnalyticsRfmCustomers(query);
    res.json(result);
  }),
);

analyticsRouter.post(
  '/rfm/recalculate',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = analyticsStage2b42RecalculateBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await requestRfmRecalculation({
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.status(202).json(result);
  }),
);

