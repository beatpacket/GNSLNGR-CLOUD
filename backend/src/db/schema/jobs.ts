import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const backgroundJobs = pgTable(
  'background_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    jobType: text('job_type').notNull(),
    dedupKey: text('dedup_key'),
    payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
    status: text('status').notNull().default('pending'),
    priority: smallint('priority').notNull().default(100),
    attempts: smallint('attempts').notNull().default(0),
    maxAttempts: smallint('max_attempts').notNull().default(5),
    runAfter: timestamp('run_after', { withTimezone: true }).notNull().defaultNow(),
    lockedBy: text('locked_by'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    lastError: text('last_error'),
    result: jsonb('result'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_background_jobs_dedup_active')
      .on(table.dedupKey)
      .where(sql`${table.dedupKey} IS NOT NULL AND ${table.status} IN ('pending', 'running')`),
    index('idx_background_jobs_pending_poll')
      .on(table.status, table.priority, table.runAfter)
      .where(sql`${table.status} = 'pending'`),
    index('idx_background_jobs_running_locked')
      .on(table.lockedAt)
      .where(sql`${table.status} = 'running'`),
  ],
);

export const workerHeartbeats = pgTable('worker_heartbeats', {
  workerId: text('worker_id').primaryKey(),
  hostname: text('hostname'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }).notNull(),
  activeJobsCount: integer('active_jobs_count').notNull().default(0),
  status: text('status').notNull().default('healthy'),
  meta: jsonb('meta'),
});
