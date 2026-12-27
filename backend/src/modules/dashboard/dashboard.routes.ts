import { Router } from 'express';
import {
  dashboardSalesQuerySchema,
  patchDashboardSettingsBodySchema,
  patchOrgDashboardSettingsBodySchema,
} from '../../../../shared/dashboard.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../../api/middleware/auth.middleware.ts';
import { asyncHandler } from '../../api/middleware/error-handler.ts';
import {
  getDashboardPosSummaryService,
  getDashboardSalesService,
  getDashboardSettingsService,
  getDashboardSummaryService,
  patchDashboardSettingsService,
  patchOrgDashboardSettingsService,
} from './dashboard.service.ts';

export const dashboardRouter = Router();

dashboardRouter.get(
  '/summary',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const data = await getDashboardSummaryService(req.authUser!);
    res.json(data);
  }),
);

dashboardRouter.get(
  '/sales',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = dashboardSalesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные параметры запроса продаж дашборда', {
        issues: parsed.error.flatten(),
      });
    }
    const data = await getDashboardSalesService({
      actor: req.authUser!,
      period: parsed.data.period,
      from: parsed.data.from,
      to: parsed.data.to,
      includePreCutoverTests: parsed.data.includePreCutoverTests,
    });
    res.json(data);
  }),
);

dashboardRouter.get(
  '/pos-summary',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const data = await getDashboardPosSummaryService(req.authUser!);
    res.json(data);
  }),
);

dashboardRouter.get(
  '/settings',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const data = await getDashboardSettingsService(req.authUser!);
    res.json(data);
  }),
);

dashboardRouter.patch(
  '/settings',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = patchDashboardSettingsBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные настройки дашборда', {
        issues: parsed.error.flatten(),
      });
    }
    const data = await patchDashboardSettingsService({
      actor: req.authUser!,
      widgetVisibility: parsed.data.widgetVisibility,
      widgetOrder: parsed.data.widgetOrder,
      preferences: parsed.data.preferences,
      expectedVersion: parsed.data.expectedVersion,
      requestId: req.requestId,
    });
    res.json(data);
  }),
);

dashboardRouter.patch(
  '/org-settings',
  requireAuth,
  requirePermission('settings.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = patchOrgDashboardSettingsBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные настройки организации для дашборда', {
        issues: parsed.error.flatten(),
      });
    }
    const data = await patchOrgDashboardSettingsService({
      actor: req.authUser!,
      widgetVisibility: parsed.data.widgetVisibility,
      requestId: req.requestId,
    });
    res.json(data);
  }),
);
