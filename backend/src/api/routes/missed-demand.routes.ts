import { Router, type NextFunction, type Response } from 'express';
import {
  createUnmetDemandBodySchema,
  listUnmetDemandQuerySchema,
  summaryUnmetDemandQuerySchema,
} from '../../../../shared/analytics-stage2b46.ts';
import { writeAuditLog } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  getMissedDemandList,
  getMissedDemandSummary,
  hasUnmetDemandReadAccess,
  hasUnmetDemandWriteRole,
  recordMissedDemandEntry,
} from '../../services/missed-demand.service.ts';
import {
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const missedDemandRouter = Router();

export async function requireMissedDemandWrite(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const user = req.authUser;
  if (!user) {
    next(new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему'));
    return;
  }

  if (!hasUnmetDemandWriteRole(user.roles)) {
    await writeAuditLog({
      actorUserId: user.id,
      source: 'api',
      action: 'permission.denied:missed_demand.create',
      entityType: 'route',
      newValues: { method: req.method, path: req.path, roles: user.roles },
      result: 'denied',
      requestId: req.requestId,
    });
    next(
      new AppError(
        403,
        'FORBIDDEN',
        'Фиксация упущенного спроса доступна ролям: продавец, управляющий, администратор, владелец',
      ),
    );
    return;
  }

  next();
}

export async function requireMissedDemandRead(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const user = req.authUser;
  if (!user) {
    next(new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему'));
    return;
  }

  if (!hasUnmetDemandReadAccess(user)) {
    await writeAuditLog({
      actorUserId: user.id,
      source: 'api',
      action: 'permission.denied:missed_demand.read',
      entityType: 'route',
      newValues: { method: req.method, path: req.path, roles: user.roles },
      result: 'denied',
      requestId: req.requestId,
    });
    next(new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра журнала упущенного спроса'));
    return;
  }

  next();
}

missedDemandRouter.post(
  '/',
  requireAuth,
  requireMissedDemandWrite,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = createUnmetDemandBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные значения необязательных полей', {
        issues: parsed.error.flatten(),
      });
    }

    const item = await recordMissedDemandEntry({
      body: parsed.data,
      actor: req.authUser!,
      requestId: req.requestId,
    });

    res.status(201).json({ item });
  }),
);

missedDemandRouter.get(
  '/summary',
  requireAuth,
  requireMissedDemandRead,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = summaryUnmetDemandQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные параметры сводки упущенного спроса', {
        issues: parsed.error.flatten(),
      });
    }

    const data = await getMissedDemandSummary(parsed.data, req.authUser!);
    res.json(data);
  }),
);

missedDemandRouter.get(
  '/',
  requireAuth,
  requireMissedDemandRead,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = listUnmetDemandQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные фильтры журнала упущенного спроса', {
        issues: parsed.error.flatten(),
      });
    }

    const data = await getMissedDemandList(parsed.data, req.authUser!);
    res.json(data);
  }),
);
