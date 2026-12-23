import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  type archiveFinancialAccountSchema,
  type createFinancialAccountSchema,
  type createFinancialCategorySchema,
  type FinancialAccountDto,
  type FinancialAccountType,
  type FinancialCategoryDto,
  type FinancialCategoryGroup,
  type FinancialCategoryKind,
  type updateFinancialAccountSchema,
  type updateFinancialCategorySchema,
} from '../../../../shared/finance-stage4c.ts';
import { financialAccounts, financialCategories } from '../../db/schema/finance.ts';
import { cashRegisters } from '../../db/schema/pos.ts';
import { db, type DbExecutor, withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import { formatCentsToMoney, parseMoneyToCents } from './finance-math.ts';
import { type FinanceActorContext, normalizeSqlRows } from './finance.types.ts';

/* ============================================================================
 * Stage 4C — Accounts & Categories Service
 * Strictly obeys:
 * - No fabricated accounts or unconfirmed opening balances.
 * - Categories in use cannot be physically deleted (only archived).
 * - Optimistic locking (version) + strict transactional audit logging.
 * ============================================================================ */

interface AccountRowRaw {
  id: string;
  code: string;
  name: string;
  account_type: FinancialAccountType;
  currency: string;
  opening_balance: string;
  opening_balance_date: string | null;
  opening_balance_confirmed: boolean;
  current_balance: string;
  linked_cash_register_id: string | null;
  linked_cash_register_name: string | null;
  bank_name: string | null;
  account_number_last4: string | null;
  acquiring_fee_rate_pct: string | null;
  acquiring_fee_fixed: string | null;
  notes: string | null;
  is_active: boolean;
  archived_at: string | Date | null;
  version: number;
  created_at: string | Date;
  updated_at: string | Date;
}

function mapAccountRow(r: AccountRowRaw): FinancialAccountDto {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    accountType: r.account_type,
    currency: r.currency.trim(),
    openingBalance: r.opening_balance,
    openingBalanceDate: r.opening_balance_date,
    openingBalanceConfirmed: r.opening_balance_confirmed,
    currentBalance: r.current_balance,
    linkedCashRegisterId: r.linked_cash_register_id,
    linkedCashRegisterName: r.linked_cash_register_name,
    bankName: r.bank_name,
    accountNumberLast4: r.account_number_last4,
    acquiringFeeRatePct: r.acquiring_fee_rate_pct,
    acquiringFeeFixed: r.acquiring_fee_fixed,
    notes: r.notes,
    isActive: r.is_active,
    archivedAt: r.archived_at ? new Date(r.archived_at).toISOString() : null,
    version: r.version,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function listFinancialAccountsService(
  params: { includeArchived?: boolean; accountType?: FinancialAccountType } = {},
  executor: DbExecutor = db,
): Promise<FinancialAccountDto[]> {
  const res = await executor.execute(sql`
    SELECT
      fa.id,
      fa.code,
      fa.name,
      fa.account_type,
      fa.currency,
      fa.opening_balance::text AS opening_balance,
      fa.opening_balance_date::text AS opening_balance_date,
      fa.opening_balance_confirmed,
      fa.current_balance::text AS current_balance,
      fa.linked_cash_register_id,
      cr.name AS linked_cash_register_name,
      fa.bank_name,
      fa.account_number_last4,
      fa.acquiring_fee_rate_pct::text AS acquiring_fee_rate_pct,
      fa.acquiring_fee_fixed::text AS acquiring_fee_fixed,
      fa.notes,
      fa.is_active,
      fa.archived_at,
      fa.version,
      fa.created_at,
      fa.updated_at
    FROM financial_accounts fa
    LEFT JOIN cash_registers cr ON cr.id = fa.linked_cash_register_id
    WHERE (${params.includeArchived ?? false} = TRUE OR fa.is_active = TRUE)
      AND (${params.accountType ?? null}::text IS NULL OR fa.account_type = ${params.accountType ?? null})
    ORDER BY fa.is_active DESC, fa.account_type ASC, fa.name ASC
  `);

  return normalizeSqlRows<AccountRowRaw>(res).map(mapAccountRow);
}

export async function createFinancialAccountService(
  actor: FinanceActorContext,
  input: z.infer<typeof createFinancialAccountSchema>,
): Promise<FinancialAccountDto> {
  const openingCents = parseMoneyToCents(input.openingBalance, 'openingBalance');
  if (openingCents !== 0n && (!input.openingBalanceConfirmed || !input.openingBalanceDate)) {
    throw new AppError(
      400,
      'UNCONFIRMED_OPENING_BALANCE',
      'Ненулевой начальный остаток нельзя создать без подтверждения факта и даты начального остатка.',
    );
  }

  return withTransaction(async (tx) => {
    const normalizedCode = input.code.trim().toUpperCase();
    const existingCode = await tx
      .select({ id: financialAccounts.id })
      .from(financialAccounts)
      .where(eq(financialAccounts.code, normalizedCode))
      .limit(1);
    if (existingCode.length > 0) {
      throw new AppError(409, 'DUPLICATE_ACCOUNT_CODE', `Счёт с кодом «${normalizedCode}» уже существует.`);
    }

    if (input.linkedCashRegisterId) {
      const reg = await tx
        .select({ id: cashRegisters.id })
        .from(cashRegisters)
        .where(eq(cashRegisters.id, input.linkedCashRegisterId))
        .limit(1);
      if (reg.length === 0) {
        throw new AppError(404, 'CASH_REGISTER_NOT_FOUND', 'Указанная касса POS не найдена.');
      }
    }

    const openingFormatted = formatCentsToMoney(openingCents);

    const [created] = await tx
      .insert(financialAccounts)
      .values({
        code: normalizedCode,
        name: input.name.trim(),
        accountType: input.accountType,
        currency: input.currency.toUpperCase(),
        openingBalance: openingFormatted,
        openingBalanceDate: input.openingBalanceDate ?? null,
        openingBalanceConfirmed: input.openingBalanceConfirmed,
        currentBalance: openingFormatted,
        linkedCashRegisterId: input.linkedCashRegisterId ?? null,
        bankName: input.bankName?.trim() || null,
        accountNumberLast4: input.accountNumberLast4 ?? null,
        acquiringFeeRatePct: input.acquiringFeeRatePct ?? null,
        acquiringFeeFixed: input.acquiringFeeFixed ?? null,
        notes: input.notes?.trim() || null,
        isActive: true,
        createdByUserId: actor.userId,
        updatedByUserId: actor.userId,
      })
      .returning();

    if (!created) {
      throw new AppError(500, 'ACCOUNT_CREATE_FAILED', 'Не удалось создать денежный счёт.');
    }

    // Mirror default cash account back on linked POS cash_register if unset
    if (input.linkedCashRegisterId && input.accountType === 'cash_register') {
      await tx.execute(sql`
        UPDATE cash_registers
        SET default_cash_account_id = COALESCE(default_cash_account_id, ${created.id}::uuid),
            updated_at = NOW()
        WHERE id = ${input.linkedCashRegisterId}::uuid
      `);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.account.created',
        entityType: 'financial_account',
        entityId: created.id,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          code: created.code,
          name: created.name,
          accountType: created.accountType,
          openingBalance: openingFormatted,
          openingBalanceConfirmed: input.openingBalanceConfirmed,
          linkedCashRegisterId: input.linkedCashRegisterId ?? null,
        },
      },
      tx,
    );

    const list = await listFinancialAccountsService({ includeArchived: true }, tx);
    return list.find((a) => a.id === created.id)!;
  });
}

export async function updateFinancialAccountService(
  actor: FinanceActorContext,
  accountId: string,
  input: z.infer<typeof updateFinancialAccountSchema>,
): Promise<FinancialAccountDto> {
  return withTransaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(financialAccounts)
      .where(eq(financialAccounts.id, accountId))
      .limit(1);
    if (!existing) {
      throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Денежный счёт не найден.');
    }
    if (existing.version !== input.expectedVersion) {
      throw new AppError(
        409,
        'OPTIMISTIC_LOCK_CONFLICT',
        'Счёт был изменён другим пользователем. Обновите страницу и повторите попытку.',
      );
    }

    const [updated] = await tx
      .update(financialAccounts)
      .set({
        name: input.name !== undefined ? input.name.trim() : existing.name,
        linkedCashRegisterId:
          input.linkedCashRegisterId !== undefined
            ? input.linkedCashRegisterId
            : existing.linkedCashRegisterId,
        bankName: input.bankName !== undefined ? input.bankName?.trim() || null : existing.bankName,
        accountNumberLast4:
          input.accountNumberLast4 !== undefined
            ? input.accountNumberLast4
            : existing.accountNumberLast4,
        acquiringFeeRatePct:
          input.acquiringFeeRatePct !== undefined
            ? input.acquiringFeeRatePct
            : existing.acquiringFeeRatePct,
        acquiringFeeFixed:
          input.acquiringFeeFixed !== undefined
            ? input.acquiringFeeFixed
            : existing.acquiringFeeFixed,
        notes: input.notes !== undefined ? input.notes?.trim() || null : existing.notes,
        version: existing.version + 1,
        updatedByUserId: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(financialAccounts.id, accountId))
      .returning();

    if (!updated) {
      throw new AppError(500, 'ACCOUNT_UPDATE_FAILED', 'Не удалось обновить денежный счёт.');
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.account.updated',
        entityType: 'financial_account',
        entityId: accountId,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          previousVersion: existing.version,
          newVersion: updated.version,
          name: updated.name,
        },
      },
      tx,
    );

    const list = await listFinancialAccountsService({ includeArchived: true }, tx);
    return list.find((a) => a.id === accountId)!;
  });
}

export async function archiveFinancialAccountService(
  actor: FinanceActorContext,
  accountId: string,
  input: z.infer<typeof archiveFinancialAccountSchema>,
): Promise<FinancialAccountDto> {
  return withTransaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(financialAccounts)
      .where(eq(financialAccounts.id, accountId))
      .limit(1);
    if (!existing) {
      throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Денежный счёт не найден.');
    }
    if (existing.version !== input.expectedVersion) {
      throw new AppError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'Версия счёта устарела. Обновите данные.');
    }
    if (!existing.isActive) {
      throw new AppError(409, 'ACCOUNT_ALREADY_ARCHIVED', 'Счёт уже находится в архиве.');
    }

    // Check for draft/pending payments referencing this account
    const pendingRes = await tx.execute(sql`
      SELECT COUNT(*)::int AS cnt
      FROM payments
      WHERE (account_id = ${accountId}::uuid OR to_account_id = ${accountId}::uuid)
        AND status IN ('draft', 'pending_review')
    `);
    const pendingCount = normalizeSqlRows<{ cnt: number }>(pendingRes)[0]?.cnt ?? 0;
    if (pendingCount > 0) {
      throw new AppError(
        409,
        'ACCOUNT_HAS_UNPOSTED_PAYMENTS',
        `Нельзя архивировать счёт: по нему есть ${pendingCount} непроведённых платежей (черновики/на проверке).`,
      );
    }

    await tx
      .update(financialAccounts)
      .set({
        isActive: false,
        archivedAt: new Date(),
        version: existing.version + 1,
        updatedByUserId: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(financialAccounts.id, accountId));

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.account.archived',
        entityType: 'financial_account',
        entityId: accountId,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: { reason: input.reason, balanceAtArchive: existing.currentBalance },
      },
      tx,
    );

    const list = await listFinancialAccountsService({ includeArchived: true }, tx);
    return list.find((a) => a.id === accountId)!;
  });
}

export async function restoreFinancialAccountService(
  actor: FinanceActorContext,
  accountId: string,
  expectedVersion: number,
): Promise<FinancialAccountDto> {
  return withTransaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(financialAccounts)
      .where(eq(financialAccounts.id, accountId))
      .limit(1);
    if (!existing) {
      throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Денежный счёт не найден.');
    }
    if (existing.version !== expectedVersion) {
      throw new AppError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'Версия счёта устарела.');
    }
    if (existing.isActive) {
      throw new AppError(409, 'ACCOUNT_ALREADY_ACTIVE', 'Счёт уже активен.');
    }

    await tx
      .update(financialAccounts)
      .set({
        isActive: true,
        archivedAt: null,
        version: existing.version + 1,
        updatedByUserId: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(financialAccounts.id, accountId));

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.account.restored',
        entityType: 'financial_account',
        entityId: accountId,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: { code: existing.code },
      },
      tx,
    );

    const list = await listFinancialAccountsService({ includeArchived: true }, tx);
    return list.find((a) => a.id === accountId)!;
  });
}

/* -------------------------------------------------------------------------- */
/* Financial Categories                                                       */
/* -------------------------------------------------------------------------- */

interface CategoryRowRaw {
  id: string;
  parent_id: string | null;
  code: string;
  name: string;
  kind: FinancialCategoryKind;
  category_group: FinancialCategoryGroup;
  is_operating: boolean;
  is_system: boolean;
  is_active: boolean;
  archived_at: string | Date | null;
  usage_count: number;
  version: number;
}

export async function listFinancialCategoriesService(
  params: { includeArchived?: boolean; kind?: FinancialCategoryKind } = {},
  executor: DbExecutor = db,
): Promise<FinancialCategoryDto[]> {
  const res = await executor.execute(sql`
    SELECT
      fc.id,
      fc.parent_id,
      fc.code,
      fc.name,
      fc.kind,
      fc.category_group,
      fc.is_operating,
      fc.is_system,
      fc.is_active,
      fc.archived_at,
      fc.version,
      (
        (SELECT COUNT(*)::int FROM payments p WHERE p.category_id = fc.id)
        + (SELECT COUNT(*)::int FROM financial_entries fe WHERE fe.category_id = fc.id)
      ) AS usage_count
    FROM financial_categories fc
    WHERE (${params.includeArchived ?? false} = TRUE OR fc.is_active = TRUE)
      AND (${params.kind ?? null}::text IS NULL OR fc.kind = ${params.kind ?? null})
    ORDER BY fc.is_active DESC, fc.kind ASC, fc.is_system DESC, fc.name ASC
  `);

  return normalizeSqlRows<CategoryRowRaw>(res).map((r) => ({
    id: r.id,
    parentId: r.parent_id,
    code: r.code,
    name: r.name,
    kind: r.kind,
    categoryGroup: r.category_group,
    isOperating: r.is_operating,
    isSystem: r.is_system,
    isActive: r.is_active,
    archivedAt: r.archived_at ? new Date(r.archived_at).toISOString() : null,
    usageCount: Number(r.usage_count ?? 0),
    version: r.version,
  }));
}

export async function createFinancialCategoryService(
  actor: FinanceActorContext,
  input: z.infer<typeof createFinancialCategorySchema>,
): Promise<FinancialCategoryDto> {
  return withTransaction(async (tx) => {
    const normalizedCode = input.code.trim().toLowerCase();
    const existing = await tx
      .select({ id: financialCategories.id })
      .from(financialCategories)
      .where(eq(financialCategories.code, normalizedCode))
      .limit(1);
    if (existing.length > 0) {
      throw new AppError(409, 'DUPLICATE_CATEGORY_CODE', `Статья с кодом «${normalizedCode}» уже существует.`);
    }

    const [created] = await tx
      .insert(financialCategories)
      .values({
        code: normalizedCode,
        name: input.name.trim(),
        kind: input.kind,
        categoryGroup: input.categoryGroup,
        parentId: input.parentId ?? null,
        isOperating: input.isOperating,
        isSystem: false,
        isActive: true,
        createdByUserId: actor.userId,
        updatedByUserId: actor.userId,
      })
      .returning();

    if (!created) {
      throw new AppError(500, 'CATEGORY_CREATE_FAILED', 'Не удалось создать финансовую статью.');
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.category.created',
        entityType: 'financial_category',
        entityId: created.id,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: { code: created.code, name: created.name, kind: created.kind },
      },
      tx,
    );

    const list = await listFinancialCategoriesService({ includeArchived: true }, tx);
    return list.find((c) => c.id === created.id)!;
  });
}

export async function updateFinancialCategoryService(
  actor: FinanceActorContext,
  categoryId: string,
  input: z.infer<typeof updateFinancialCategorySchema>,
): Promise<FinancialCategoryDto> {
  return withTransaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(financialCategories)
      .where(eq(financialCategories.id, categoryId))
      .limit(1);
    if (!existing) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Финансовая статья не найдена.');
    }
    if (existing.version !== input.expectedVersion) {
      throw new AppError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'Статья была изменена другим пользователем.');
    }

    await tx
      .update(financialCategories)
      .set({
        name: input.name !== undefined ? input.name.trim() : existing.name,
        categoryGroup:
          input.categoryGroup !== undefined ? input.categoryGroup : existing.categoryGroup,
        isOperating: input.isOperating !== undefined ? input.isOperating : existing.isOperating,
        version: existing.version + 1,
        updatedByUserId: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(financialCategories.id, categoryId));

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.category.updated',
        entityType: 'financial_category',
        entityId: categoryId,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: { code: existing.code, name: input.name ?? existing.name },
      },
      tx,
    );

    const list = await listFinancialCategoriesService({ includeArchived: true }, tx);
    return list.find((c) => c.id === categoryId)!;
  });
}

export async function archiveFinancialCategoryService(
  actor: FinanceActorContext,
  categoryId: string,
  expectedVersion: number,
): Promise<FinancialCategoryDto> {
  return withTransaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(financialCategories)
      .where(eq(financialCategories.id, categoryId))
      .limit(1);
    if (!existing) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Финансовая статья не найдена.');
    }
    if (existing.isSystem) {
      throw new AppError(409, 'SYSTEM_CATEGORY_PROTECTED', 'Системную финансовую статью нельзя архивировать или удалять.');
    }
    if (existing.version !== expectedVersion) {
      throw new AppError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'Версия статьи устарела.');
    }
    if (!existing.isActive) {
      throw new AppError(409, 'CATEGORY_ALREADY_ARCHIVED', 'Статья уже в архиве.');
    }

    await tx
      .update(financialCategories)
      .set({
        isActive: false,
        archivedAt: new Date(),
        version: existing.version + 1,
        updatedByUserId: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(financialCategories.id, categoryId));

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.category.archived',
        entityType: 'financial_category',
        entityId: categoryId,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: { code: existing.code, name: existing.name },
      },
      tx,
    );

    const list = await listFinancialCategoriesService({ includeArchived: true }, tx);
    return list.find((c) => c.id === categoryId)!;
  });
}
