import { sql } from 'drizzle-orm';
import type {
  AuthSessionResponse,
  AuthUser,
  BootstrapAdminInput,
  BootstrapStatusResponse,
  LoginInput,
} from '../../../shared/index.ts';
import { ensureSystemRbacAndSettings } from '../db/seed-rbac.ts';
import {
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginRateLimit,
} from '../infrastructure/auth/login-rate-limit.ts';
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
  findUserById,
  loadAuthUserById,
  revokeAllUserSessions,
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
// Dummy scrypt hash used when email is not found to reduce timing oracle differences
const DUMMY_PASSWORD_HASH =
  'scrypt$00112233445566778899aabbccddeeff$' + '00'.repeat(64);

export async function getBootstrapStatus(): Promise<BootstrapStatusResponse> {
  const totalUsers = await countUsers();
  return {
    requiresSetup: totalUsers === 0,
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

    await touchUserLastLogin(created.id, tx);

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
  const normalizedEmail = input.email.trim().toLowerCase();
  const clientIp = normalizeClientIp(meta.ip);

  const rateLimit = checkLoginRateLimit(clientIp, normalizedEmail);
  if (!rateLimit.allowed) {
    await writeAuditLog({
      source: 'web_ui',
      action: 'auth.login_rate_limited',
      entityType: 'user',
      newValues: { email: normalizedEmail, retryAfterSeconds: rateLimit.retryAfterSeconds },
      result: 'denied',
      requestId: meta.requestId,
    });
    throw new AppError(
      429,
      'TOO_MANY_ATTEMPTS',
      'Слишком много неудачных попыток входа. Повторите попытку позже.',
      { retryAfterSeconds: rateLimit.retryAfterSeconds },
    );
  }

  const user = await findUserByEmail(normalizedEmail);
  if (!user) {
    await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
    recordLoginFailure(clientIp, normalizedEmail);
    await writeAuditLog({
      source: 'web_ui',
      action: 'auth.login_failed',
      entityType: 'user',
      newValues: { email: normalizedEmail, reason: 'invalid_credentials' },
      result: 'denied',
      requestId: meta.requestId,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный email или пароль');
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    recordLoginFailure(clientIp, normalizedEmail);
    await writeAuditLog({
      actorUserId: user.id,
      source: 'web_ui',
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: user.id,
      newValues: { reason: 'invalid_credentials' },
      result: 'denied',
      requestId: meta.requestId,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Неверный email или пароль');
  }

  if (!user.isActive) {
    recordLoginFailure(clientIp, normalizedEmail);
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

  resetLoginRateLimit(clientIp, normalizedEmail);

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const authUser = await withTransaction(async (tx) => {
    await ensureSystemRbacAndSettings(tx);
    await touchUserLastLogin(user.id, tx);
    await createSession(
      {
        userId: user.id,
        tokenHash,
        ipAddress: clientIp,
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

// Single-flight deduplication for concurrent requests carrying the same session token.
// Entries are removed immediately in `finally` when the lookup settles (no stale cache).
const inFlightSessionAuth = new Map<string, Promise<AuthUser | null>>();

export async function authenticateSessionToken(rawToken: string): Promise<AuthUser | null> {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 512) {
    return null;
  }
  const tokenHash = hashSessionToken(rawToken);
  const existing = inFlightSessionAuth.get(tokenHash);
  if (existing) {
    return existing;
  }

  const lookupPromise = (async (): Promise<AuthUser | null> => {
    const session = await findActiveSessionByTokenHash(tokenHash);
    if (!session) return null;

    const user = await loadAuthUserById(session.userId);
    if (!user || !user.isActive) return null;
    return user;
  })();

  inFlightSessionAuth.set(tokenHash, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    if (inFlightSessionAuth.get(tokenHash) === lookupPromise) {
      inFlightSessionAuth.delete(tokenHash);
    }
  }
}

export async function logoutSession(
  rawToken: string | null,
  actorUserId: string | null,
  requestId?: string,
): Promise<void> {
  if (rawToken) {
    const tokenHash = hashSessionToken(rawToken);
    inFlightSessionAuth.delete(tokenHash);
    await revokeSessionByTokenHash(tokenHash);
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

export async function revokeSessionsForUser(params: {
  targetUserId: string;
  actorUserId: string;
  requestId?: string;
}): Promise<{ revokedCount: number }> {
  const targetUser = await findUserById(params.targetUserId);
  if (!targetUser) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Пользователь не найден');
  }

  inFlightSessionAuth.clear();
  const revokedCount = await revokeAllUserSessions(targetUser.id);
  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'web_ui',
    action: 'auth.sessions_revoked',
    entityType: 'user',
    entityId: targetUser.id,
    newValues: { revokedCount },
    result: 'success',
    requestId: params.requestId,
  });

  return { revokedCount };
}
