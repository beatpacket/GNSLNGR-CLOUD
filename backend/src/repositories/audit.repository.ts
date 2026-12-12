import { desc, eq } from 'drizzle-orm';
import type { AuditLogItem } from '../../../shared/types.ts';
import { auditLogs, users } from '../db/schema/index.ts';
import { db, type DbExecutor } from '../infrastructure/database/pool.ts';
import { logger } from '../infrastructure/logging/logger.ts';

export interface CreateAuditLogInput {
  actorUserId?: string | null;
  source: 'web_ui' | 'api' | 'worker' | 'storefront_api';
  action: string;
  entityType: string;
  entityId?: string | null;
  oldValues?: unknown;
  newValues?: unknown;
  result: 'success' | 'denied' | 'error';
  requestId?: string | null;
}

export async function writeAuditLog(
  input: CreateAuditLogInput,
  executor: DbExecutor = db,
): Promise<void> {
  try {
    await executor.insert(auditLogs).values({
      actorUserId: input.actorUserId ?? null,
      source: input.source,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      oldValues: input.oldValues ?? null,
      newValues: input.newValues ?? null,
      result: input.result,
      requestId: input.requestId ?? null,
    });
  } catch (error) {
    logger.error('Failed to write audit log entry', { action: input.action, error });
  }
}

export async function listRecentAuditLogs(limit = 30): Promise<AuditLogItem[]> {
  const rows = await db
    .select({
      id: auditLogs.id,
      actorEmail: users.email,
      actorName: users.fullName,
      source: auditLogs.source,
      action: auditLogs.action,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      result: auditLogs.result,
      requestId: auditLogs.requestId,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .leftJoin(users, eq(auditLogs.actorUserId, users.id))
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    actorEmail: row.actorEmail ?? null,
    actorName: row.actorName ?? null,
    source: row.source,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    result: row.result,
    requestId: row.requestId,
    createdAt: row.createdAt.toISOString(),
  }));
}
