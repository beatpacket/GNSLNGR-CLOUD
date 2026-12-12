import { sql } from 'drizzle-orm';
import type {
  AuthSessionResponse,
  AuthUser,
  BootstrapStatusResponse,
  BootstrapAdminInput,
  LoginInput,
} from '../../../shared/index.ts';
import { ensureSystemRbacAndSettings } from '../db/seed-rbac.ts';
import {
  isFirebaseAuthConfigured,
  verifyFirebaseIdToken,
} from '../infrastructure/auth/firebase-admin.ts';
import { hashPassword, verifyPassword } from '../infrastructure/auth/password.ts';
import {
  generateSessionToken,
  hashSessionToken,
  normalizeClientIp,
  SESSION_TTL_MS,
} from '../infrastructure/auth/session.ts';
import { withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLog } from '../repositories/audit.repository.ts';
import {
  countUsers,
  createSession,
  createUserWithRole,
  findActiveSessionByTokenHash,
  findUserByEmail,
  findUserByFirebaseUid,
  loadAuthUserById,
  revokeSessionByTokenHash,
  touchUserLastLogin,
} from '../repositories/auth.repository.ts';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

const BOOTSTRAP_LOCK_ID = 74291001;

export async function getBootstrapStatus(): Promise<BootstrapStatusResponse> {
  const totalUsers = await countUsers();
  return {
    requiresSetup: totalUsers === 0,
    firebaseAuthEnabled: isFirebaseAuthConfigured(),
  };
}

export async function bootstrapFirstAdmin(
  input: BootstrapAdminInput,
  meta: RequestMeta,
): Promise<AuthSessionResponse> {
  const passwordHash = await hashPassword(input.password);
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const authUser = await withTransaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_ID})`);

    const existingCount = await countUsers(tx);
    if (existingCount > 0) {
      throw new AppError(
        409,
        'ALREADY_INITIALIZED',
        'Первичная настройка администратора уже выполнена.',
      );
    }

    await ensureSystemRbacAndSettings(tx);

    const created = await createUserWithRole(
      {
        email: input.email,
        fullName: input.fullName,
        passwordHash,
        roleCode: 'owner',
      },
      tx,
    );

    await touchUserLastLogin(created.id, null, tx);

    await createSession(
      {
        userId: created.id,
        tokenHash,
        ipAddress: normalizeClientIp(meta.ip),
        userAgent: meta.userAgent ?? null,
        expiresAt,
      },
      tx,
    );

    await writeAuditLog(
      {
        actorUserId: created.id,
        source: 'web_ui',
        action: 'auth.bootstrap_admin',
        entityType: 'user',
        entityId: created.id,
        newValues: { email: created.email, role: 'owner' },
        result: 'success',
        requestId: meta.requestId,
      },
      tx,
    );

    const loaded = await loadAuthUserById(created.id, tx);
    if (!loaded) {
      throw new AppError(500, 'AUTH_LOAD_FAILED', 'Не удалось загрузить профиль администратора');
    }
    return loaded;
  });

  return {
    user: authUser,
    accessToken: rawToken,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function loginWithPassword(
  input: LoginInput,
  meta: RequestMeta,
): Promise<AuthSessionResponse> {
  const user = await findUserByEmail(input.email);
  if (!user) {
    await writeAuditLog({
      source: 'web_ui',
      action: 'auth.login_failed',
      entityType: 'user',
      newValues: { email: input.email.trim().toLowerCase(), reason: 'not_found' },
      result: 'denied',
      requestId: meta.requestId,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный email или пароль');
  }

  if (!user.isActive) {
    await writeAuditLog({
      actorUserId: user.id,
      source: 'web_ui',
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: user.id,
      newValues: { reason: 'inactive' },
      result: 'denied',
      requestId: meta.requestId,
    });
    throw new AppError(403, 'ACCOUNT_DISABLED', 'Учётная запись сотрудника отключена');
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    await writeAuditLog({
      actorUserId: user.id,
      source: 'web_ui',
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: user.id,
      newValues: { reason: 'wrong_password' },
      result: 'denied',
      requestId: meta.requestId,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный email или пароль');
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const authUser = await withTransaction(async (tx) => {
    await ensureSystemRbacAndSettings(tx);
    await touchUserLastLogin(user.id, null, tx);
    await createSession(
      {
        userId: user.id,
        tokenHash,
        ipAddress: normalizeClientIp(meta.ip),
        userAgent: meta.userAgent ?? null,
        expiresAt,
      },
      tx,
    );

    await writeAuditLog(
      {
        actorUserId: user.id,
        source: 'web_ui',
        action: 'auth.login',
        entityType: 'user',
        entityId: user.id,
        result: 'success',
        requestId: meta.requestId,
      },
      tx,
    );

    return loadAuthUserById(user.id, tx);
  });

  if (!authUser) {
    throw new AppError(500, 'AUTH_LOAD_FAILED', 'Не удалось загрузить профиль пользователя');
  }

  return {
    user: authUser,
    accessToken: rawToken,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function loginWithFirebaseToken(
  idToken: string,
  meta: RequestMeta,
): Promise<AuthSessionResponse> {
  const decoded = await verifyFirebaseIdToken(idToken);
  if (!decoded || !decoded.email) {
    throw new AppError(401, 'INVALID_FIREBASE_TOKEN', 'Не удалось проверить токен Google/Firebase');
  }

  const email = decoded.email.trim().toLowerCase();
  const fullName = (decoded.name && decoded.name.trim()) || email.split('@')[0] || 'Сотрудник';
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const authUser = await withTransaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_ID})`);
    await ensureSystemRbacAndSettings(tx);

    let user = await findUserByFirebaseUid(decoded.uid, tx);
    if (!user) {
      user = await findUserByEmail(email, tx);
    }

    if (!user) {
      const totalUsers = await countUsers(tx);
      if (totalUsers > 0) {
        await writeAuditLog(
          {
            source: 'web_ui',
            action: 'auth.firebase_login_denied',
            entityType: 'user',
            newValues: { email, reason: 'not_invited' },
            result: 'denied',
            requestId: meta.requestId,
          },
          tx,
        );
        throw new AppError(
          403,
          'STAFF_NOT_FOUND',
          'Учётная запись сотрудника с этим email не зарегистрирована в ERP',
        );
      }

      // First-run owner creation via verified Google account
      user = await createUserWithRole(
        {
          email,
          fullName,
          passwordHash: 'oauth_only$disabled',
          roleCode: 'owner',
          firebaseUid: decoded.uid,
        },
        tx,
      );
    }

    if (!user.isActive) {
      throw new AppError(403, 'ACCOUNT_DISABLED', 'Учётная запись сотрудника отключена');
    }

    await touchUserLastLogin(user.id, decoded.uid, tx);
    await createSession(
      {
        userId: user.id,
        tokenHash,
        ipAddress: normalizeClientIp(meta.ip),
        userAgent: meta.userAgent ?? null,
        expiresAt,
      },
      tx,
    );

    await writeAuditLog(
      {
        actorUserId: user.id,
        source: 'web_ui',
        action: 'auth.firebase_login',
        entityType: 'user',
        entityId: user.id,
        result: 'success',
        requestId: meta.requestId,
      },
      tx,
    );

    return loadAuthUserById(user.id, tx);
  });

  if (!authUser) {
    throw new AppError(500, 'AUTH_LOAD_FAILED', 'Не удалось загрузить профиль пользователя');
  }

  return {
    user: authUser,
    accessToken: rawToken,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function authenticateSessionToken(rawToken: string): Promise<AuthUser | null> {
  const tokenHash = hashSessionToken(rawToken);
  const session = await findActiveSessionByTokenHash(tokenHash);
  if (!session) return null;

  const user = await loadAuthUserById(session.userId);
  if (!user || !user.isActive) return null;
  return user;
}

export async function authenticateFirebaseBearer(idToken: string): Promise<AuthUser | null> {
  const decoded = await verifyFirebaseIdToken(idToken);
  if (!decoded) return null;

  const user =
    (await findUserByFirebaseUid(decoded.uid)) ??
    (decoded.email ? await findUserByEmail(decoded.email) : null);

  if (!user || !user.isActive) return null;
  return loadAuthUserById(user.id);
}

export async function logoutSession(
  rawToken: string | null,
  actorUserId: string | null,
  requestId?: string,
): Promise<void> {
  if (rawToken) {
    await revokeSessionByTokenHash(hashSessionToken(rawToken));
  }
  if (actorUserId) {
    await writeAuditLog({
      actorUserId,
      source: 'web_ui',
      action: 'auth.logout',
      entityType: 'user',
      entityId: actorUserId,
      result: 'success',
      requestId,
    });
  }
}
