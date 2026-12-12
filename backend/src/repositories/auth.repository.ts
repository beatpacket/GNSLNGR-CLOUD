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
import { DatabaseError, db, type DbExecutor } from '../infrastructure/database/pool.ts';
import { logger } from '../infrastructure/logging/logger.ts';

export async function countUsers(executor: DbExecutor = db): Promise<number> {
  try {
    const res = await executor.select({ total: count() }).from(users);
    return Number(res[0]?.total ?? 0);
  } catch (error) {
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

export async function findUserByFirebaseUid(firebaseUid: string, executor: DbExecutor = db) {
  const rows = await executor
    .select()
    .from(users)
    .where(eq(users.firebaseUid, firebaseUid))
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
  const user = await findUserById(userId, executor);
  if (!user) return null;

  const userRoleRows = await executor
    .select({
      roleId: roles.id,
      code: roles.code,
      name: roles.name,
    })
    .from(userRoles)
    .innerJoin(roles, eq(userRoles.roleId, roles.id))
    .where(eq(userRoles.userId, userId));

  const permRows = await executor
    .selectDistinct({
      code: permissions.code,
    })
    .from(userRoles)
    .innerJoin(rolePermissions, eq(userRoles.roleId, rolePermissions.roleId))
    .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(eq(userRoles.userId, userId));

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
    firebaseUid?: string | null;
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
      firebaseUid: input.firebaseUid ?? null,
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
  firebaseUid?: string | null,
  executor: DbExecutor = db,
): Promise<void> {
  await executor
    .update(users)
    .set({
      lastLoginAt: new Date(),
      updatedAt: new Date(),
      ...(firebaseUid ? { firebaseUid } : {}),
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
}

export async function revokeSessionByTokenHash(tokenHash: string): Promise<void> {
  await db
    .update(userSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(userSessions.tokenHash, tokenHash), isNull(userSessions.revokedAt)));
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
