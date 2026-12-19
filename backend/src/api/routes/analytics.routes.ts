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
import {
  analyticsForecastsQuerySchema,
  analyticsRecommendationsQuerySchema,
  forecastModelOverrideBodySchema,
  recommendationFeedbackBodySchema,
  recommendationIdParamSchema,
} from '../../../../shared/analytics-stage2b45.ts';
import {
  ANALYTICS_PRODUCT_ID_PARAM_SCHEMA,
  analyticsReconciliationQuerySchema,
} from '../../../../shared/analytics-stage2b47.ts';
import { writeAuditLog } from '../../repositories/audit.repository.ts';
import {
  createAnalyticsExclusion,
  getAnalyticsExclusions,
  getAnalyticsRuns,
  requestAnalyticsRecalculation,
  revokeAnalyticsExclusion,
} from '../../services/analytics.service.ts';
import {
  applyForecastModelOverride,
  getAnalyticsAssortment,
  getAnalyticsBasketPairs,
  getAnalyticsBasketSummary,
  getAnalyticsForecasts,
  getAnalyticsInventoryEconomics,
  getAnalyticsInventoryHealth,
  getAnalyticsMargin,
  getAnalyticsRecommendations,
  getAnalyticsRfmCustomers,
  getAnalyticsRfmSummary,
  getAnalyticsSalesSummary,
  getAnalyticsSalesTimeseries,
  getRecommendationFeedbackHistory,
  requestAssortmentRecalculation,
  requestBasketRecalculation,
  requestForecastRecalculation,
  requestRfmRecalculation,
  submitRecommendationFeedback,
} from '../../services/analytics-stage2b42.service.ts';
import {
  getAnalyticsMethodologyStatus,
  getAnalyticsProductBreakdown,
  getAnalyticsReconciliation,
} from '../../services/analytics-stage2b47.service.ts';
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

// --- Stage 2B.4.5: Demand Forecasting, Scenario ROP & Advisory Recommendations ---
analyticsRouter.get(
  '/forecasts',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsForecastsQuerySchema.parse(req.query);
    const permissions = req.authUser?.permissions ?? [];
    const result = await getAnalyticsForecasts(query, permissions);
    res.json(result);
  }),
);

analyticsRouter.patch(
  '/forecasts/model-override',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = forecastModelOverrideBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await applyForecastModelOverride({
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.json(result);
  }),
);

analyticsRouter.post(
  '/forecasts/recalculate',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = analyticsStage2b42RecalculateBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await requestForecastRecalculation({
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.status(202).json(result);
  }),
);

analyticsRouter.get(
  '/recommendations',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsRecommendationsQuerySchema.parse(req.query);
    const permissions = req.authUser?.permissions ?? [];
    const result = await getAnalyticsRecommendations(query, permissions);
    res.json(result);
  }),
);

analyticsRouter.get(
  '/recommendations/feedback',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const productIdRaw = typeof req.query['productId'] === 'string' ? req.query['productId'].trim() : undefined;
    if (productIdRaw && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productIdRaw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректный productId');
    }
    const limitRaw = req.query['limit'] !== undefined ? Number(req.query['limit']) : undefined;
    const limit = Number.isFinite(limitRaw) ? limitRaw : undefined;
    const result = await getRecommendationFeedbackHistory({ productId: productIdRaw, limit });
    res.json(result);
  }),
);

analyticsRouter.post(
  '/recommendations/:id/feedback',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { id } = recommendationIdParamSchema.parse(req.params);
    const body = recommendationFeedbackBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await submitRecommendationFeedback({
      forecastId: id,
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.status(201).json(result);
  }),
);

// --- Stage 2B.4.7: Reconciliation, Methodology Status & Product Analytics Breakdown ---
analyticsRouter.get(
  '/reconciliation',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = analyticsReconciliationQuerySchema.parse(req.query);
    const result = await getAnalyticsReconciliation(query.includeExcluded);
    res.json(result);
  }),
);

analyticsRouter.get(
  '/methodology-status',
  requirePermission('analytics.read'),
  asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
    const result = await getAnalyticsMethodologyStatus();
    res.json(result);
  }),
);

analyticsRouter.get(
  '/products/:id/breakdown',
  requirePermission('analytics.read'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { id } = ANALYTICS_PRODUCT_ID_PARAM_SCHEMA.parse(req.params);
    const permissions = req.authUser?.permissions ?? [];
    const result = await getAnalyticsProductBreakdown(id, permissions);
    res.json(result);
  }),
);
