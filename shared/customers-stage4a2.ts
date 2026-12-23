import { z } from 'zod';
import type { RoleCode } from './rbac.ts';

export const CUSTOMER_LIFECYCLE_ROLES = ['owner', 'admin', 'manager'] as const;
export type CustomerLifecycleRole = (typeof CUSTOMER_LIFECYCLE_ROLES)[number];

export function canManageCustomerLifecycle(
  roles: readonly (RoleCode | { code: RoleCode })[] | undefined | null,
): boolean {
  if (!roles || roles.length === 0) return false;
  return roles.some((entry) => {
    const code = typeof entry === 'string' ? entry : entry.code;
    return (CUSTOMER_LIFECYCLE_ROLES as readonly string[]).includes(code);
  });
}

export type PhoneNormalizationResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

/**
 * Normalizes phone numbers for comparison and storage while preserving
 * international country codes and rejecting malformed non-empty strings.
 * - Empty / null -> null
 * - Strips formatting characters (spaces, dashes, parens, dots)
 * - Leading IDD '00' converted to '+'
 * - Russian 11-digit starting with '8' or '7' (without conflicting '+') -> '+7XXXXXXXXXX'
 * - Russian 10-digit mobile starting with '9' (no leading '+') -> '+79XXXXXXXXX'
 * - Other valid 7..15-digit international numbers preserved as '+<digits>' or '<digits>'
 */
export function normalizeCustomerPhoneInput(
  raw: string | null | undefined,
): PhoneNormalizationResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }

  // Reject alphabetic or clearly invalid characters
  if (/[^\d+\s().\-/]/.test(trimmed)) {
    return {
      ok: false,
      error: 'Телефон может содержать только цифры, пробелы, скобки, дефисы и знак +.',
    };
  }

  const plusCount = (trimmed.match(/\+/g) ?? []).length;
  if (plusCount > 1 || (plusCount === 1 && !trimmed.startsWith('+'))) {
    return {
      ok: false,
      error: 'Знак + в номере телефона допускается только в начале.',
    };
  }

  const hasExplicitPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D+/g, '');

  if (!hasExplicitPlus && digits.startsWith('00') && digits.length >= 9 && digits.length <= 17) {
    digits = digits.slice(2);
    if (digits.length < 7 || digits.length > 15) {
      return {
        ok: false,
        error: 'Номер телефона должен содержать от 7 до 15 цифр.',
      };
    }
    return { ok: true, value: `+${digits}` };
  }

  if (digits.length < 7 || digits.length > 15) {
    return {
      ok: false,
      error: 'Номер телефона должен содержать от 7 до 15 цифр.',
    };
  }

  if (digits.length === 11 && (digits.startsWith('8') || digits.startsWith('7'))) {
    return { ok: true, value: `+7${digits.slice(1)}` };
  }

  if (!hasExplicitPlus && digits.length === 10 && digits.startsWith('9')) {
    return { ok: true, value: `+7${digits}` };
  }

  return {
    ok: true,
    value: hasExplicitPlus ? `+${digits}` : digits,
  };
}

export type EmailNormalizationResult =
  | { ok: true; displayEmail: string | null; comparisonEmail: string | null }
  | { ok: false; error: string };

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Validates and trims email while preserving the user-supplied casing for display
 * and providing a lowercase key for case-insensitive duplicate detection.
 */
export function normalizeCustomerEmailInput(
  raw: string | null | undefined,
): EmailNormalizationResult {
  if (raw === null || raw === undefined) {
    return { ok: true, displayEmail: null, comparisonEmail: null };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, displayEmail: null, comparisonEmail: null };
  }
  if (trimmed.length > 254 || !BASIC_EMAIL_REGEX.test(trimmed)) {
    return {
      ok: false,
      error: 'Укажите корректный адрес электронной почты.',
    };
  }
  return {
    ok: true,
    displayEmail: trimmed,
    comparisonEmail: trimmed.toLowerCase(),
  };
}

const optionalNullableString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      if (v === null || v.length === 0) return null;
      return v;
    });

const optionalNullableDate = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((v) => {
    if (v === undefined) return undefined;
    if (v === null || v.length === 0) return null;
    return v;
  })
  .refine(
    (v) => {
      if (v === undefined || v === null) return true;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
    },
    { message: 'Дата рождения должна быть в формате ГГГГ-ММ-ДД.' },
  );

const optionalNullableDiscountPct = z
  .union([z.number(), z.string()])
  .nullable()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined) return undefined;
    if (v === null) return null;
    const str = typeof v === 'string' ? v.trim().replace(',', '.') : String(v);
    if (str.length === 0) return null;
    const num = Number(str);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Персональная скидка должна быть от 0 до 100%.',
      });
      return z.NEVER;
    }
    return num.toFixed(2);
  });

const customerGenderSchema = z.enum(['male', 'female', 'other']).nullable().optional();

export const createCustomerSchema = z.object({
  fullName: z.string().trim().min(1, 'Укажите имя покупателя.').max(200),
  phone: optionalNullableString(64),
  email: optionalNullableString(254),
  gender: customerGenderSchema,
  birthday: optionalNullableDate,
  personalDiscountPct: optionalNullableDiscountPct,
  customerGroupCode: optionalNullableString(80),
  notes: optionalNullableString(2000),
  allowDuplicate: z.boolean().optional().default(false),
});

export const updateCustomerSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1, 'Требуется корректная версия карточки.'),
  fullName: z.string().trim().min(1, 'Имя покупателя не может быть пустым.').max(200).optional(),
  phone: optionalNullableString(64),
  email: optionalNullableString(254),
  gender: customerGenderSchema,
  birthday: optionalNullableDate,
  personalDiscountPct: optionalNullableDiscountPct,
  customerGroupCode: optionalNullableString(80),
  notes: optionalNullableString(2000),
  allowDuplicate: z.boolean().optional().default(false),
});

export const checkCustomerDuplicatesSchema = z.object({
  phone: optionalNullableString(64),
  email: optionalNullableString(254),
  excludeCustomerId: z.string().uuid().nullable().optional(),
});

export const archiveCustomerSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  reason: optionalNullableString(500),
});

export const restoreCustomerSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  reason: optionalNullableString(500),
});

export const mergeCustomerPreviewSchema = z.object({
  sourceCustomerId: z.string().uuid('Некорректный идентификатор исходного покупателя.'),
  targetCustomerId: z.string().uuid('Некорректный идентификатор целевого покупателя.'),
});

export const mergeCustomerExecuteSchema = z.object({
  sourceCustomerId: z.string().uuid('Некорректный идентификатор исходного покупателя.'),
  targetCustomerId: z.string().uuid('Некорректный идентификатор целевого покупателя.'),
  expectedSourceVersion: z.coerce.number().int().min(1).optional(),
  expectedTargetVersion: z.coerce.number().int().min(1).optional(),
  reason: optionalNullableString(500),
});

export interface CreateCustomerInput {
  fullName: string;
  phone?: string | null;
  email?: string | null;
  gender?: 'male' | 'female' | 'other' | null;
  birthday?: string | null;
  personalDiscountPct?: string | null;
  customerGroupCode?: string | null;
  notes?: string | null;
  allowDuplicate?: boolean;
}

export interface UpdateCustomerInput {
  expectedVersion: number;
  fullName?: string;
  phone?: string | null;
  email?: string | null;
  gender?: 'male' | 'female' | 'other' | null;
  birthday?: string | null;
  personalDiscountPct?: string | null;
  customerGroupCode?: string | null;
  notes?: string | null;
  allowDuplicate?: boolean;
}

export interface CheckCustomerDuplicatesInput {
  phone?: string | null;
  email?: string | null;
  excludeCustomerId?: string | null;
}

export interface ArchiveCustomerInput {
  expectedVersion?: number;
  reason?: string | null;
}

export interface RestoreCustomerInput {
  expectedVersion?: number;
  reason?: string | null;
}

export type MergeCustomerPreviewInput = z.infer<typeof mergeCustomerPreviewSchema>;

export interface MergeCustomerExecuteInput {
  sourceCustomerId: string;
  targetCustomerId: string;
  expectedSourceVersion?: number;
  expectedTargetVersion?: number;
  reason?: string | null;
}

export interface CustomerDuplicateCandidateDto {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  source: string;
  salesCount: number;
  lastSaleAt: string | null;
  matchedBy: Array<'phone' | 'email'>;
}

export interface CustomerDuplicateCheckResponse {
  normalizedPhone: string | null;
  comparisonEmail: string | null;
  hasDuplicates: boolean;
  duplicates: CustomerDuplicateCandidateDto[];
}

export interface CustomerMergePartyDto {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  source: string;
  isActive: boolean;
  mergedIntoCustomerId: string | null;
  version: number;
  bonusBalance: string;
  discountPercent: string | null;
  salesCount: number;
  postedSalesCount: number;
  returnsCount: number;
  postedReturnsCount: number;
  externalLinksCount: number;
  transitiveChildrenCount: number;
  externalLinks: Array<{ source: string; externalId: string }>;
}

export interface CustomerMergePreviewResponse {
  source: CustomerMergePartyDto;
  target: CustomerMergePartyDto;
  willTransfer: {
    salesCount: number;
    postedSalesCount: number;
    returnsCount: number;
    postedReturnsCount: number;
    externalLinksCount: number;
    transitiveChildrenCount: number;
  };
  projectedTarget: {
    salesCount: number;
    postedSalesCount: number;
    returnsCount: number;
    postedReturnsCount: number;
    externalLinksCount: number;
  };
  warnings: string[];
  blockingReasons: string[];
  canMerge: boolean;
}

export interface CustomerMergeResultResponse {
  sourceCustomerId: string;
  targetCustomerId: string;
  sourceVersion: number;
  targetVersion: number;
  movedSalesCount: number;
  movedReturnsCount: number;
  movedExternalLinksCount: number;
  repointedMergedChildrenCount: number;
  auditLogId: string;
}
