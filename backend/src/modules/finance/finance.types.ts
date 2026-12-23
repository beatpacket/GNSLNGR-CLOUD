import type { PermissionCode, RoleCode } from '../../../../shared/rbac.ts';

export interface FinanceActorContext {
  userId: string;
  fullName: string;
  roles: RoleCode[];
  permissions: readonly PermissionCode[];
  auditSource: 'api' | 'web_ui' | 'worker';
  requestId?: string | null;
}

export function normalizeSqlRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

export function isIsoDateString(v: string | undefined): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

export function defaultFinanceDateRange(
  timezone: string = 'Europe/Samara',
  now: Date = new Date(),
): { dateFrom: string; dateTo: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value ?? String(now.getUTCFullYear());
    const m = parts.find((p) => p.type === 'month')?.value ?? String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = parts.find((p) => p.type === 'day')?.value ?? String(now.getUTCDate()).padStart(2, '0');
    return {
      dateFrom: `${y}-${m}-01`,
      dateTo: `${y}-${m}-${d}`,
    };
  } catch {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    return {
      dateFrom: `${y}-${m}-01`,
      dateTo: `${y}-${m}-${d}`,
    };
  }
}
