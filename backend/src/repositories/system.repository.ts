import { asc, count, eq } from 'drizzle-orm';
import type { SystemSettingItem } from '../../../shared/types.ts';
import { auditLogs, roles, systemSettings, users } from '../db/schema/index.ts';
import { db } from '../infrastructure/database/pool.ts';

export async function listSystemSettings(): Promise<SystemSettingItem[]> {
  const rows = await db.select().from(systemSettings).orderBy(asc(systemSettings.key));
  return rows.map((row) => ({
    key: row.key,
    value: row.value,
    description: row.description,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function getSystemSetting(key: string) {
  const rows = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, key))
    .limit(1);
  return rows[0] ?? null;
}

export async function upsertSystemSetting(input: {
  key: string;
  value: unknown;
  description?: string;
  updatedByUserId: string;
}): Promise<SystemSettingItem> {
  const existing = await getSystemSetting(input.key);
  const res = await db
    .insert(systemSettings)
    .values({
      key: input.key,
      value: input.value,
      description: input.description ?? existing?.description ?? null,
      updatedByUserId: input.updatedByUserId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: input.value,
        ...(input.description !== undefined ? { description: input.description } : {}),
        updatedByUserId: input.updatedByUserId,
        updatedAt: new Date(),
      },
    })
    .returning();

  const row = res[0]!;
  return {
    key: row.key,
    value: row.value,
    description: row.description,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getFoundationCounts(): Promise<{
  users: number;
  roles: number;
  auditLogs: number;
  settings: number;
}> {
  const [usersRes, rolesRes, auditRes, settingsRes] = await Promise.all([
    db.select({ c: count() }).from(users),
    db.select({ c: count() }).from(roles),
    db.select({ c: count() }).from(auditLogs),
    db.select({ c: count() }).from(systemSettings),
  ]);

  return {
    users: Number(usersRes[0]?.c ?? 0),
    roles: Number(rolesRes[0]?.c ?? 0),
    auditLogs: Number(auditRes[0]?.c ?? 0),
    settings: Number(settingsRes[0]?.c ?? 0),
  };
}
