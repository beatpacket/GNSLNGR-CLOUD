import { sql } from 'drizzle-orm';
import type { CashflowGranularity, FinancialObligationStatus } from '../../../../shared/finance-stage4c.ts';
import { db, type DbExecutor } from '../../infrastructure/database/pool.ts';
import { isIsoDateString, normalizeSqlRows } from './finance.types.ts';

/* ============================================================================
 * Stage 4C — Unified Store Timezone & Calendar Boundary Utilities
 *
 * Single source of truth for ALL financial date boundaries across Stage 4C:
 * - ДДС (Cash Flow) period bounds & day/month buckets;
 * - Management P&L period bounds;
 * - Payments list dateFrom / dateTo filtering;
 * - Obligations overdue SQL filter & JS overdueDays badge;
 * - Management financial entries date filtering & document sync date windows.
 *
 * Always resolves `store_timezone` from `system_settings` with safe fallback
 * to `Europe/Samara` (never relies on Neon UTC session CURRENT_DATE or host TZ).
 * ============================================================================ */

export const DEFAULT_STORE_TIMEZONE = 'Europe/Samara';

const IANA_TZ_PATTERN = /^[A-Za-z0-9_/+.-]{2,64}$/;

export function isValidIanaTimezone(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || !IANA_TZ_PATTERN.test(trimmed)) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function parseStoreTimezoneSetting(rawValue: unknown): string {
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (isValidIanaTimezone(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_STORE_TIMEZONE;
}

export async function resolveStoreTimezone(executor: DbExecutor = db): Promise<string> {
  try {
    const rows = normalizeSqlRows<{ value: unknown }>(
      await executor.execute(
        sql`SELECT value FROM system_settings WHERE key = 'store_timezone' LIMIT 1`,
      ),
    );
    return parseStoreTimezoneSetting(rows[0]?.value);
  } catch {
    return DEFAULT_STORE_TIMEZONE;
  }
}

export function formatCalendarDateInTimezone(
  dateInput: string | Date,
  timezone: string = DEFAULT_STORE_TIMEZONE,
): string {
  const safeTz = isValidIanaTimezone(timezone) ? timezone.trim() : DEFAULT_STORE_TIMEZONE;
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function formatDateBucketInTimezone(
  dateInput: string | Date,
  timezone: string,
  granularity: CashflowGranularity,
): string {
  const isoDay = formatCalendarDateInTimezone(dateInput, timezone);
  return granularity === 'month' ? isoDay.slice(0, 7) : isoDay;
}

export function getDefaultFinanceDateRangeForTimezone(
  timezone: string = DEFAULT_STORE_TIMEZONE,
  now: Date = new Date(),
): { dateFrom: string; dateTo: string } {
  const todayLocal = formatCalendarDateInTimezone(now, timezone);
  return {
    dateFrom: `${todayLocal.slice(0, 7)}-01`,
    dateTo: todayLocal,
  };
}

export function computeOverdueInfoForTimezone(
  dueDateStr: string | null,
  status: FinancialObligationStatus | string,
  timezone: string = DEFAULT_STORE_TIMEZONE,
  now: Date = new Date(),
): { isOverdue: boolean; overdueDays: number } {
  if (!dueDateStr || status === 'settled' || status === 'cancelled') {
    return { isOverdue: false, overdueDays: 0 };
  }
  const todayLocal = formatCalendarDateInTimezone(now, timezone);
  const todayMs = Date.parse(`${todayLocal}T00:00:00.000Z`);
  const dueMs = Date.parse(`${dueDateStr}T00:00:00.000Z`);
  if (Number.isNaN(todayMs) || Number.isNaN(dueMs) || dueMs >= todayMs) {
    return { isOverdue: false, overdueDays: 0 };
  }
  const overdueDays = Math.floor((todayMs - dueMs) / 86_400_000);
  return { isOverdue: overdueDays > 0, overdueDays };
}

export interface StoreUtcDateBounds {
  timezone: string;
  startUtc: string | null;
  endUtcExclusive: string | null;
}

/**
 * Resolves exact half-open UTC boundaries `[dateFrom 00:00:00, (dateTo + 1 day) 00:00:00)`
 * in the configured `store_timezone` using PostgreSQL `AT TIME ZONE`.
 */
export async function resolveStoreDateRangeUtcBounds(
  executor: DbExecutor,
  timezone: string,
  dateFrom?: string,
  dateTo?: string,
): Promise<StoreUtcDateBounds> {
  const safeTz = isValidIanaTimezone(timezone) ? timezone.trim() : DEFAULT_STORE_TIMEZONE;
  const validFrom = isIsoDateString(dateFrom) ? dateFrom : null;
  const validTo = isIsoDateString(dateTo) ? dateTo : null;

  if (!validFrom && !validTo) {
    return { timezone: safeTz, startUtc: null, endUtcExclusive: null };
  }

  const boundsRows = normalizeSqlRows<{
    start_utc: string | Date | null;
    end_utc: string | Date | null;
  }>(
    await executor.execute(sql`
      SELECT
        CASE
          WHEN ${validFrom}::date IS NOT NULL
          THEN (${validFrom}::date::timestamp AT TIME ZONE ${safeTz})
          ELSE NULL
        END AS start_utc,
        CASE
          WHEN ${validTo}::date IS NOT NULL
          THEN ((${validTo}::date + INTERVAL '1 day')::timestamp AT TIME ZONE ${safeTz})
          ELSE NULL
        END AS end_utc
    `),
  );

  const row = boundsRows[0];
  return {
    timezone: safeTz,
    startUtc: row?.start_utc ? new Date(row.start_utc).toISOString() : null,
    endUtcExclusive: row?.end_utc ? new Date(row.end_utc).toISOString() : null,
  };
}
