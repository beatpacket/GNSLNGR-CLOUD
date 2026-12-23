import type { NextFunction, Request, Response } from 'express';
import type { AuthUser, PermissionCode, RoleCode } from '../../../../shared/index.ts';
import { SESSION_COOKIE_NAME } from '../../infrastructure/auth/session.ts';
import { writeAuditLog } from '../../repositories/audit.repository.ts';
import {
  AppError,
  authenticateSessionToken,
} from '../../services/auth.service.ts';
import type { RequestWithContext } from './request-context.ts';

export interface AuthenticatedRequest extends RequestWithContext {
  authUser?: AuthUser;
  sessionToken?: string | null;
}

function isMutatingMethod(method: string): boolean {
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
}

function passesCsrfCheck(req: Request): boolean {
  if (req.header('x-requested-with')?.toLowerCase() === 'xmlhttprequest') {
    return true;
  }
  const origin = req.header('origin');
  const host = req.header('x-forwarded-host') || req.header('host');
  if (!origin || !host) {
    return false;
  }
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function requireAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.header('authorization');
    if (authHeader !== undefined) {
      const bearerToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : null;

      if (!bearerToken) {
        next(new AppError(401, 'UNAUTHORIZED', 'Требуется действующая сессия ERP'));
        return;
      }

      const sessionUser = await authenticateSessionToken(bearerToken);
      if (sessionUser) {
        req.authUser = sessionUser;
        req.sessionToken = bearerToken;
        next();
        return;
      }

      next(new AppError(401, 'UNAUTHORIZED', 'Сессия недействительна или истекла'));
      return;
    }

    const cookieToken =
      typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? req.cookies[SESSION_COOKIE_NAME]
        : null;

    if (cookieToken) {
      if (isMutatingMethod(req.method) && !passesCsrfCheck(req)) {
        next(new AppError(403, 'CSRF_CHECK_FAILED', 'Отклонено проверкой безопасности запроса'));
        return;
      }

      const cookieUser = await authenticateSessionToken(cookieToken);
      if (cookieUser) {
        req.authUser = cookieUser;
        req.sessionToken = cookieToken;
        next();
        return;
      }
    }

    next(new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему'));
  } catch (error) {
    next(error);
  }
}

export function requirePermission(permission: PermissionCode) {
  return async (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      next(new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему'));
      return;
    }

    if (!user.permissions.includes(permission)) {
      await writeAuditLog({
        actorUserId: user.id,
        source: 'api',
        action: `permission.denied:${permission}`,
        entityType: 'route',
        newValues: { method: req.method, path: req.path },
        result: 'denied',
        requestId: req.requestId,
      });
      next(new AppError(403, 'FORBIDDEN', 'Недостаточно прав для выполнения этого действия'));
      return;
    }

    next();
  };
}

export function requireAnyRole(allowedRoles: readonly RoleCode[]) {
  return async (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      next(new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему'));
      return;
    }

    const hasAllowed = user.roles.some((r) => allowedRoles.includes(r.code));
    if (!hasAllowed) {
      await writeAuditLog({
        actorUserId: user.id,
        source: 'api',
        action: `permission.denied:role:${allowedRoles.join(',')}`,
        entityType: 'route',
        newValues: { method: req.method, path: req.path },
        result: 'denied',
        requestId: req.requestId,
      });
      next(new AppError(403, 'FORBIDDEN', 'Недостаточно прав для выполнения этого действия'));
      return;
    }

    next();
  };
}

