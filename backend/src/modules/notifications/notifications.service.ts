import { sql } from 'drizzle-orm';
import type { AuthUser } from '../../../../shared/index.ts';
import type {
  DashboardEventDto,
  NotificationItemDto,
  NotificationState,
  NotificationsListResponse,
} from '../../../../shared/dashboard.ts';
import { db } from '../../infrastructure/database/pool.ts';
import { AppError } from '../../services/auth.service.ts';
import { collectAuthorizedEvents } from '../events/events.service.ts';
import {
  formatCalendarDateInTimezone,
  resolveStoreTimezone,
} from '../finance/finance-timezone.ts';
import { normalizeSqlRows } from '../finance/finance.types.ts';

function parseNotificationKeyParts(notificationKey: string): {
  sourceEntityType: string;
  sourceEntityId: string | null;
} {
  const parts = notificationKey.split(':');
  const sourceEntityType =
    parts[0] === 'group' ? `group_${parts[1] ?? 'notification'}` : (parts[0] ?? 'notification');
  const maybeUuid = parts[1];
  const isUuid =
    typeof maybeUuid === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(maybeUuid);
  return { sourceEntityType, sourceEntityId: isUuid ? maybeUuid : null };
}

/**
 * Pure state resolver for notifications (exported for unit tests).
 * - If no saved row exists => `new` (or `resolved` when already completed)
 * - If user dismissed it => stays `dismissed`
 * - If source is resolved/completed => `resolved`
 * - If user read it:
 *   - `catalog_missing_photos` stays `read` while active because `product_images` has no reliable
 *     updated_at / deletion timestamp (explicit Iteration 1 limitation).
 *   - Other sources return to `new` ONLY when `ev.occurredAt` is strictly newer than `readAt`.
 */
export function resolveEffectiveNotificationState(params: {
  source: DashboardEventDto['source'];
  completed: boolean;
  occurredAt: string;
  saved?: { state: NotificationState; readAt: string | null; updatedAt?: string | null };
}): NotificationState {
  const { source, completed, occurredAt, saved } = params;
  if (completed) return 'resolved';
  if (!saved) return 'new';
  if (saved.state === 'dismissed') return 'dismissed';
  if (saved.state === 'resolved') {
    // Re-opened after being resolved (unless missing_photos without trustworthy timestamp)
    if (source === 'catalog_missing_photos') return 'new';
    const ref = saved.readAt ?? saved.updatedAt ?? null;
    if (!ref) return 'new';
    return Date.parse(occurredAt) > Date.parse(ref) ? 'new' : 'read';
  }
  if (saved.state === 'read') {
    if (source === 'catalog_missing_photos') return 'read';
    const ref = saved.readAt ?? saved.updatedAt ?? null;
    if (!ref) return 'read';
    return Date.parse(occurredAt) > Date.parse(ref) ? 'new' : 'read';
  }
  return 'new';
}

function isNotificationCandidate(ev: DashboardEventDto): boolean {
  if (ev.source === 'audit_logs') return false;
  if (ev.completed) return ev.severity === 'critical';
  return (
    ev.severity === 'critical' ||
    ev.overdue ||
    ev.severity === 'warning' ||
    Boolean(ev.isGrouped) ||
    ev.source === 'inventory_discrepancies' ||
    ev.source === 'inventory_negative_stock_queue' ||
    ev.source === 'catalog_missing_photos'
  );
}

async function buildAuthorizedNotifications(actor: AuthUser): Promise<{
  timezone: string;
  items: NotificationItemDto[];
}> {
  const timezone = await resolveStoreTimezone(db);
  const todayDate = formatCalendarDateInTimezone(new Date(), timezone);

  // Never include technical audit_logs in bell notifications; always use safe grouping
  const [events, stateRes] = await Promise.all([
    collectAuthorizedEvents({
      actor,
      timezone,
      todayDate,
      perSourceLimit: 25,
      includeAudit: false,
      grouped: true,
    }),
    db.execute(sql`
      SELECT notification_key, state, read_at, dismissed_at, updated_at
      FROM notification_states
      WHERE user_id = ${actor.id}
    `),
  ]);

  const stateMap = new Map<
    string,
    { state: NotificationState; readAt: string | null; dismissedAt: string | null; updatedAt: string | null }
  >();
  for (const row of normalizeSqlRows<{
    notification_key: string;
    state: NotificationState;
    read_at: string | Date | null;
    dismissed_at: string | Date | null;
    updated_at: string | Date | null;
  }>(stateRes)) {
    stateMap.set(row.notification_key, {
      state: row.state,
      readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
      dismissedAt: row.dismissed_at ? new Date(row.dismissed_at).toISOString() : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    });
  }

  const items: NotificationItemDto[] = events
    .filter(isNotificationCandidate)
    .slice(0, 120)
    .map((ev) => {
      const saved = stateMap.get(ev.eventKey);
      const effectiveState = resolveEffectiveNotificationState({
        source: ev.source,
        completed: ev.completed,
        occurredAt: ev.occurredAt,
        saved,
      });
      return {
        notificationKey: ev.eventKey,
        source: ev.source,
        sourceEntityId: ev.sourceEntityId,
        categoryId: ev.categoryId,
        categoryLabel: ev.categoryLabel,
        severity: ev.severity,
        title: ev.title,
        detail: ev.detail,
        occurredAt: ev.occurredAt,
        clockTime: ev.clockTime,
        dateLabel: ev.dateLabel,
        targetPath: ev.targetPath,
        state: effectiveState,
        readAt: saved?.readAt ?? null,
        dismissedAt: saved?.dismissedAt ?? null,
      };
    });

  return { timezone, items };
}

export async function listNotificationsService(params: {
  actor: AuthUser;
  filter: 'all' | 'unread' | 'critical';
  limit: number;
}): Promise<NotificationsListResponse> {
  const { timezone, items } = await buildAuthorizedNotifications(params.actor);
  const visibleItems = items.filter((n) => n.state !== 'dismissed');
  const unreadCount = visibleItems.filter((n) => n.state === 'new').length;
  const criticalCount = visibleItems.filter((n) => n.severity === 'critical' && n.state === 'new').length;

  const filtered = visibleItems.filter((n) => {
    if (params.filter === 'unread') return n.state === 'new';
    if (params.filter === 'critical') return n.severity === 'critical';
    return true;
  });

  return {
    timezone,
    items: filtered.slice(0, params.limit),
    unreadCount,
    criticalCount,
    totalCount: visibleItems.length,
  };
}

export async function getUnreadNotificationsCountService(
  actor: AuthUser,
): Promise<{ unreadCount: number; criticalCount: number }> {
  const { items } = await buildAuthorizedNotifications(actor);
  const visible = items.filter((n) => n.state !== 'dismissed');
  return {
    unreadCount: visible.filter((n) => n.state === 'new').length,
    criticalCount: visible.filter((n) => n.severity === 'critical' && n.state === 'new').length,
  };
}

export async function setNotificationStateService(params: {
  actor: AuthUser;
  notificationKey: string;
  state: 'read' | 'dismissed';
}): Promise<{ notificationKey: string; state: NotificationState }> {
  if (
    !params.notificationKey ||
    params.notificationKey.length < 3 ||
    params.notificationKey.length > 240
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Некорректный ключ уведомления');
  }
  const { sourceEntityType, sourceEntityId } = parseNotificationKeyParts(params.notificationKey);

  // Strictly personal notification state — NEVER mutates source document!
  await db.execute(sql`
    INSERT INTO notification_states (
      user_id, notification_key, source_entity_type, source_entity_id,
      state, read_at, dismissed_at, created_at, updated_at
    )
    VALUES (
      ${params.actor.id},
      ${params.notificationKey},
      ${sourceEntityType},
      ${sourceEntityId},
      ${params.state},
      CASE WHEN ${params.state} IN ('read', 'dismissed') THEN now() ELSE NULL END,
      CASE WHEN ${params.state} = 'dismissed' THEN now() ELSE NULL END,
      now(),
      now()
    )
    ON CONFLICT (user_id, notification_key) DO UPDATE SET
      state = EXCLUDED.state,
      read_at = CASE WHEN EXCLUDED.state IN ('read', 'dismissed') THEN now() ELSE notification_states.read_at END,
      dismissed_at = CASE WHEN EXCLUDED.state = 'dismissed' THEN now() ELSE notification_states.dismissed_at END,
      updated_at = now()
  `);

  return { notificationKey: params.notificationKey, state: params.state };
}

export async function markAllNotificationsReadService(
  actor: AuthUser,
): Promise<{ updatedCount: number }> {
  const { items } = await buildAuthorizedNotifications(actor);
  const unread = items.filter((n) => n.state === 'new');
  if (unread.length === 0) return { updatedCount: 0 };

  // Single batched upsert (eliminates N+1 inserts)
  const valuesSql = sql.join(
    unread.map((n) => {
      const { sourceEntityType, sourceEntityId } = parseNotificationKeyParts(n.notificationKey);
      return sql`(
        ${actor.id},
        ${n.notificationKey},
        ${sourceEntityType},
        ${sourceEntityId},
        'read',
        now(),
        now(),
        now()
      )`;
    }),
    sql`, `,
  );

  await db.execute(sql`
    INSERT INTO notification_states (
      user_id, notification_key, source_entity_type, source_entity_id,
      state, read_at, created_at, updated_at
    )
    VALUES ${valuesSql}
    ON CONFLICT (user_id, notification_key) DO UPDATE SET
      state = CASE WHEN notification_states.state = 'dismissed' THEN 'dismissed' ELSE 'read' END,
      read_at = now(),
      updated_at = now()
  `);

  return { updatedCount: unread.length };
}
