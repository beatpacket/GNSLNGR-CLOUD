import { Router, type Request, type Response } from 'express';
import {
  bootstrapAdminSchema,
  firebaseLoginSchema,
  loginSchema,
} from '../../../../shared/index.ts';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from '../../infrastructure/auth/session.ts';
import {
  bootstrapFirstAdmin,
  getBootstrapStatus,
  loginWithFirebaseToken,
  loginWithPassword,
  logoutSession,
} from '../../services/auth.service.ts';
import {
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';
import type { RequestWithContext } from '../middleware/request-context.ts';

export const authRouter = Router();

function isSecureRequest(req: Request): boolean {
  return req.secure || req.header('x-forwarded-proto') === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  if (isSecureRequest(req)) {
    res.append(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAgeSec}`,
    );
  } else {
    res.cookie(SESSION_COOKIE_NAME, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: SESSION_TTL_MS,
    });
  }
}

function clearSessionCookie(req: Request, res: Response): void {
  if (isSecureRequest(req)) {
    res.append(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`,
    );
  } else {
    res.clearCookie(SESSION_COOKIE_NAME, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
    });
  }
}

authRouter.get(
  '/bootstrap-status',
  asyncHandler(async (_req, res) => {
    const status = await getBootstrapStatus();
    res.json(status);
  }),
);

authRouter.post(
  '/bootstrap-admin',
  asyncHandler(async (req: RequestWithContext, res) => {
    const parsed = bootstrapAdminSchema.parse(req.body);
    const session = await bootstrapFirstAdmin(parsed, {
      ip: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
    setSessionCookie(req, res, session.accessToken);
    res.status(201).json(session);
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req: RequestWithContext, res) => {
    const parsed = loginSchema.parse(req.body);
    const session = await loginWithPassword(parsed, {
      ip: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
    setSessionCookie(req, res, session.accessToken);
    res.json(session);
  }),
);

authRouter.post(
  '/firebase-login',
  asyncHandler(async (req: RequestWithContext, res) => {
    const parsed = firebaseLoginSchema.parse(req.body);
    const session = await loginWithFirebaseToken(parsed.idToken, {
      ip: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
    setSessionCookie(req, res, session.accessToken);
    res.json(session);
  }),
);

authRouter.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    await logoutSession(req.sessionToken ?? null, req.authUser?.id ?? null, req.requestId);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  }),
);
