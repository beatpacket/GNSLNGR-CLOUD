import { Router } from 'express';
import {
  enqueueTestJobSchema,
  updateSettingSchema,
} from '../../../../shared/index.ts';
import { AppError, revokeSessionsForUser } from '../../services/auth.service.ts';
import {
  enqueueInternalTestJob,
  getAuditLogs,
  getEmployeesDirectory,
  getRecentBackgroundJobs,
  getSettingsList,
  getSystemOverview,
  updateSettingByKey,
} from '../../services/system.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const systemRouter = Router();

systemRouter.use(requireAuth);

systemRouter.get(
  '/overview',
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const overview = await getSystemOverview(req.authUser!.permissions);
    res.json(overview);
  }),
);

systemRouter.get(
  '/settings',
  requirePermission('settings.read'),
  asyncHandler(async (_req, res) => {
    const items = await getSettingsList();
    res.json({ items });
  }),
);

systemRouter.patch(
  '/settings/:key',
  requirePermission('settings.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = updateSettingSchema.parse(req.body);
    const updated = await updateSettingByKey({
      key: String(req.params['key'] || ''),
      value: parsed.value,
      description: parsed.description,
      actorUserId: req.authUser!.id,
      requestId: req.requestId,
    });
    res.json({ item: updated });
  }),
);

systemRouter.get(
  '/audit',
  requirePermission('audit.read'),
  asyncHandler(async (req, res) => {
    const rawLimit = Number.parseInt(String(req.query['limit'] ?? '30'), 10);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
    const items = await getAuditLogs(limit);
    res.json({ items });
  }),
);

systemRouter.get(
  '/employees',
  requirePermission('employees.read'),
  asyncHandler(async (_req, res) => {
    const items = await getEmployeesDirectory();
    res.json({ items });
  }),
);

systemRouter.post(
  '/employees/:id/revoke-sessions',
  requirePermission('employees.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const targetUserId = String(req.params['id'] || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
      throw new AppError(400, 'INVALID_USER_ID', 'Некорректный идентификатор сотрудника');
    }
    const result = await revokeSessionsForUser({
      targetUserId,
      actorUserId: req.authUser!.id,
      requestId: req.requestId,
    });
    res.json({ ok: true, revokedCount: result.revokedCount });
  }),
);

systemRouter.get(
  '/jobs',
  requirePermission('settings.read'),
  asyncHandler(async (req, res) => {
    const rawLimit = Number.parseInt(String(req.query['limit'] ?? '25'), 10);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 25;
    const items = await getRecentBackgroundJobs(limit);
    res.json({ items });
  }),
);

systemRouter.post(
  '/jobs/test',
  requirePermission('settings.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = enqueueTestJobSchema.parse(req.body ?? {});
    const created = await enqueueInternalTestJob({
      note: parsed.note,
      actorUserId: req.authUser!.id,
      requestId: req.requestId,
    });
    res.status(201).json(created);
  }),
);
