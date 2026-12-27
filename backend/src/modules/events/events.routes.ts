import { Router } from 'express';
import {
  dashboardEventsQuerySchema,
  deferEventBodySchema,
} from '../../../../shared/dashboard.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../../api/middleware/auth.middleware.ts';
import { asyncHandler } from '../../api/middleware/error-handler.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  clearEventDeferService,
  deferEventToTomorrowService,
  listDashboardEventsService,
} from './events.service.ts';

export const eventsRouter = Router();

eventsRouter.get(
  '/',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = dashboardEventsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные фильтры журнала событий', {
        issues: parsed.error.flatten(),
      });
    }
    const data = await listDashboardEventsService({
      actor: req.authUser!,
      bucket: parsed.data.bucket,
      category: parsed.data.category,
      source: parsed.data.source,
      severity: parsed.data.severity,
      search: parsed.data.search,
      from: parsed.data.from,
      to: parsed.data.to,
      includeAudit: parsed.data.includeAudit,
      grouped: parsed.data.grouped,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
    res.json(data);
  }),
);

eventsRouter.post(
  '/:eventKey/defer-tomorrow',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = deferEventBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректная причина переноса', {
        issues: parsed.error.flatten(),
      });
    }
    const eventKey = decodeURIComponent(String(req.params.eventKey ?? ''));
    const data = await deferEventToTomorrowService({
      actor: req.authUser!,
      eventKey,
      reason: parsed.data.reason,
      requestId: req.requestId,
    });
    res.json(data);
  }),
);

eventsRouter.delete(
  '/:eventKey/defer',
  requireAuth,
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const eventKey = decodeURIComponent(String(req.params.eventKey ?? ''));
    const data = await clearEventDeferService({
      actor: req.authUser!,
      eventKey,
      requestId: req.requestId,
    });
    res.json(data);
  }),
);
