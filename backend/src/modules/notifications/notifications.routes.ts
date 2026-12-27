import { Router } from 'express';
import { notificationsQuerySchema } from '../../../../shared/dashboard.ts';
import {
  requireAuth,
  type AuthenticatedRequest,
} from '../../api/middleware/auth.middleware.ts';
import { asyncHandler } from '../../api/middleware/error-handler.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  getUnreadNotificationsCountService,
  listNotificationsService,
  markAllNotificationsReadService,
  setNotificationStateService,
} from './notifications.service.ts';

export const notificationsRouter = Router();

notificationsRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = notificationsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные параметры уведомлений', {
        issues: parsed.error.flatten(),
      });
    }
    const data = await listNotificationsService({
      actor: req.authUser!,
      filter: parsed.data.filter,
      limit: parsed.data.limit,
    });
    res.json(data);
  }),
);

notificationsRouter.get(
  '/unread-count',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const data = await getUnreadNotificationsCountService(req.authUser!);
    res.json(data);
  }),
);

notificationsRouter.post(
  '/read-all',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const data = await markAllNotificationsReadService(req.authUser!);
    res.json(data);
  }),
);

notificationsRouter.post(
  '/:notificationKey/read',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const notificationKey = decodeURIComponent(String(req.params.notificationKey ?? ''));
    const data = await setNotificationStateService({
      actor: req.authUser!,
      notificationKey,
      state: 'read',
    });
    res.json(data);
  }),
);

notificationsRouter.post(
  '/:notificationKey/dismiss',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const notificationKey = decodeURIComponent(String(req.params.notificationKey ?? ''));
    const data = await setNotificationStateService({
      actor: req.authUser!,
      notificationKey,
      state: 'dismissed',
    });
    res.json(data);
  }),
);
