import { and, asc, count, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type { PermissionCode, RoleCode } from '../../../shared/rbac.ts';
import type { AuthUser, EmployeeSummary } from '../../../shared/types.ts';
import {
  permissions,
  rolePermissions,
  roles,
  userRoles,
  userSessions,
  users,
} from '../db/schema/index.ts';
import {
  DatabaseError,
  db,
  isTransientDatabaseConnectionError,
  withTransientDbRetry,
  type DbExecutor,
} from '../infrastructure/database/pool.ts';
import { logger } from '../infrastructure/logging/logger.ts';

export async function countUsers(executor: DbExecutor = db): Promise<number> {
  try {
    const query = () => executor.select({ total: count() }).from(users);
    const res = executor === db ? await withTransientDbRetry(query) : await query();
    return Number(res[0]?.total ?? 0);
  } catch (error) {
    if (isTransientDatabaseConnectionError(error)) {
      throw error;
    }
    logger.error('Failed to count users', { error });
    throw new DatabaseError('Не удалось проверить наличие пользователей', error);
  }
}

export async function findUserByEmail(email: string, executor: DbExecutor = db) {
  const normalized = email.trim().toLowerCase();
  const rows = await executor
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${normalized}`)
    .limit(1);
  return rows[0] ?? null;
}

export async function findUserById(userId: string, executor: DbExecutor = db) {
  const rows = await executor.select().from(users).where(eq(users.id, userId)).limit(1);
  return rows[0] ?? null;
}

export async function loadAuthUserById(
  userId: string,
  executor: DbExecutor = db,
): Promise<AuthUser | null> {
  const loadRoles = () =>
    executor
      .select({
        roleId: roles.id,
        code: roles.code,
        name: roles.name,
      })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id))
      .where(eq(userRoles.userId, userId));

  const loadPermissions = () =>
    executor
      .selectDistinct({
        code: permissions.code,
      })
      .from(userRoles)
      .innerJoin(rolePermissions, eq(userRoles.roleId, rolePermissions.roleId))
      .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
      .where(eq(userRoles.userId, userId));

  const runSequential = async () => {
    const foundUser = await findUserById(userId, executor);
    if (!foundUser) return null;
    const foundRoles = await loadRoles();
    const foundPerms = await loadPermissions();
    return { user: foundUser, userRoleRows: foundRoles, permRows: foundPerms };
  };

  const loaded =
    executor === db ? await withTransientDbRetry(runSequential) : await runSequential();
  if (!loaded) return null;
  const { user, userRoleRows, permRows } = loaded;

  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    isActive: user.isActive,
    roles: userRoleRows.map((r) => ({ code: r.code as RoleCode, name: r.name })),
    permissions: permRows.map((p) => p.code as PermissionCode),
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
  };
}

export async function createUserWithRole(
  input: {
    email: string;
    fullName: string;
    passwordHash: string;
    roleCode: RoleCode;
    assignedByUserId?: string | null;
  },
  executor: DbExecutor = db,
) {
  const normalizedEmail = input.email.trim().toLowerCase();
  const inserted = await executor
    .insert(users)
    .values({
      email: normalizedEmail,
      fullName: input.fullName.trim(),
      passwordHash: input.passwordHash,
      isActive: true,
    })
    .returning();

  const created = inserted[0];
  if (!created) {
    throw new DatabaseError('Не удалось создать учётную запись');
  }

  const roleRow = await executor
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.code, input.roleCode))
    .limit(1);

  if (!roleRow[0]) {
    throw new DatabaseError(`Системная роль ${input.roleCode} не найдена`);
  }

  await executor
    .insert(userRoles)
    .values({
      userId: created.id,
      roleId: roleRow[0].id,
      assignedByUserId: input.assignedByUserId ?? null,
    })
    .onConflictDoNothing();

  return created;
}

export async function touchUserLastLogin(
  userId: string,
  executor: DbExecutor = db,
): Promise<void> {
  await executor
    .update(users)
    .set({
      lastLoginAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

export async function createSession(
  input: {
    userId: string;
    tokenHash: string;
    ipAddress: string | null;
    userAgent: string | null;
    expiresAt: Date;
  },
  executor: DbExecutor = db,
) {
  const inserted = await executor
    .insert(userSessions)
    .values({
      userId: input.userId,
      tokenHash: input.tokenHash,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      expiresAt: input.expiresAt,
    })
    .returning();
  return inserted[0];
}

export async function findActiveSessionByTokenHash(tokenHash: string) {
  return withTransientDbRetry(async () => {
    const rows = await db
      .select()
      .from(userSessions)
      .where(
        and(
          eq(userSessions.tokenHash, tokenHash),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  });
}

export async function revokeSessionByTokenHash(tokenHash: string): Promise<void> {
  await db
    .update(userSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(userSessions.tokenHash, tokenHash), isNull(userSessions.revokedAt)));
}

export async function revokeAllUserSessions(
  userId: string,
  executor: DbExecutor = db,
): Promise<number> {
  const revoked = await executor
    .update(userSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt)))
    .returning({ id: userSessions.id });
  return revoked.length;
}

export async function deleteExpiredSessions(): Promise<number> {
  const deleted = await db
    .delete(userSessions)
    .where(lt(userSessions.expiresAt, new Date()))
    .returning({ id: userSessions.id });
  return deleted.length;
}

export async function listEmployeesWithRoles(): Promise<EmployeeSummary[]> {
  const [userRows, roleLinks] = await Promise.all([
    db.select().from(users).orderBy(asc(users.createdAt)),
    db
      .select({
        userId: userRoles.userId,
        code: roles.code,
        name: roles.name,
      })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id)),
  ]);

  const rolesByUser = new Map<string, Array<{ code: RoleCode; name: string }>>();
  for (const link of roleLinks) {
    const existing = rolesByUser.get(link.userId) ?? [];
    existing.push({ code: link.code as RoleCode, name: link.name });
    rolesByUser.set(link.userId, existing);
  }

  return userRows.map((u) => ({
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    isActive: u.isActive,
    roles: rolesByUser.get(u.id) ?? [],
    lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
  }));
}
