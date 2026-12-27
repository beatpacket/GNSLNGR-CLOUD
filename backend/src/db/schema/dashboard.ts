import { desc, sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';

export const userDashboardSettings = pgTable(
  'user_dashboard_settings',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    widgetVisibility: jsonb('widget_visibility').notNull().default({}),
    widgetOrder: jsonb('widget_order').notNull().default([]),
    preferences: jsonb('preferences').notNull().default({}),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_user_dashboard_settings_version', sql`${table.version} >= 1`),
  ],
);

export const notificationStates = pgTable(
  'notification_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    notificationKey: text('notification_key').notNull(),
    sourceEntityType: text('source_entity_type').notNull(),
    sourceEntityId: uuid('source_entity_id'),
    state: text('state').notNull().default('new'),
    readAt: timestamp('read_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_notification_states_user_key').on(table.userId, table.notificationKey),
    check(
      'chk_notification_states_key_len',
      sql`length(${table.notificationKey}) BETWEEN 3 AND 240`,
    ),
    check(
      'chk_notification_states_state',
      sql`${table.state} IN ('new', 'read', 'resolved', 'dismissed')`,
    ),
    index('idx_notification_states_user_state').on(
      table.userId,
      table.state,
      desc(table.updatedAt),
    ),
    index('idx_notification_states_source')
      .on(table.sourceEntityType, table.sourceEntityId)
      .where(sql`${table.sourceEntityId} IS NOT NULL`),
  ],
);

export const dashboardEventOverrides = pgTable(
  'dashboard_event_overrides',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventKey: text('event_key').notNull(),
    sourceEntityType: text('source_entity_type').notNull(),
    sourceEntityId: uuid('source_entity_id'),
    deferredUntilDate: date('deferred_until_date', { mode: 'string' }).notNull(),
    snoozeReason: text('snooze_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_dashboard_event_overrides_user_key').on(table.userId, table.eventKey),
    check(
      'chk_dashboard_event_overrides_key_len',
      sql`length(${table.eventKey}) BETWEEN 3 AND 240`,
    ),
    index('idx_dashboard_event_overrides_user_date').on(
      table.userId,
      table.deferredUntilDate,
    ),
  ],
);
