import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  type AcquiringFeeStatus,
  type cancelPaymentSchema,
  type createPaymentAllocationSchema,
  type createPaymentSchema,
  type FinancePaymentMethod,
  type FinancialAccountType,
  type FinancialCounterpartyType,
  type FinancialObligationType,
  type PaginatedFinanceResponse,
  type PaymentAllocationDto,
  type PaymentDetailDto,
  type PaymentDirection,
  type PaymentDto,
  type PaymentStatus,
  type PosBridgeTransactionDto,
  type postPaymentSchema,
  type reversePaymentAllocationSchema,
} from '../../../../shared/finance-stage4c.ts';
import {
  financialAccounts,
  financialCategories,
  financialEntries,
  financialObligations,
  paymentAllocations,
  payments,
} from '../../db/schema/finance.ts';
import { db, type DbExecutor, withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { allocateNextDocumentNumber } from '../../repositories/document-sequences.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  assertAllocationWithinLimits,
  assertCashBalanceNonNegative,
  computeAcquiringFeeReconciliation,
  computeObligationStatus,
  formatCentsToMoney,
  parseMoneyToCents,
} from './finance-math.ts';
import { resolveStoreDateRangeUtcBounds, resolveStoreTimezone } from './finance-timezone.ts';
import { type FinanceActorContext, normalizeSqlRows } from './finance.types.ts';

/* ============================================================================
 * Stage 4C — Payments, Payment Allocations & POS Bridge Service
 * Enforces BR-050, BR-052, BR-053, BR-054, BR-055, BR-056 with FOR UPDATE locks.
 * ============================================================================ */

interface PaymentRowRaw {
  id: string;
  payment_number: string;
  direction: PaymentDirection;
  account_id: string;
  account_name: string;
  account_type: FinancialAccountType;
  to_account_id: string | null;
  to_account_name: string | null;
  payment_method: FinancePaymentMethod;
  currency: string;
  amount: string;
  gross_amount: string | null;
  acquiring_fee_amount: string | null;
  acquiring_fee_status: AcquiringFeeStatus;
  acquiring_fee_rate_pct: string | null;
  acquiring_discrepancy_amount: string | null;
  pos_payment_transaction_id: string | null;
  cash_shift_id: string | null;
  payment_date: string | Date;
  status: PaymentStatus;
  counterparty_type: FinancialCounterpartyType | null;
  counterparty_id: string | null;
  counterparty_name_snapshot: string | null;
  category_id: string | null;
  category_name: string | null;
  purpose: string | null;
  source_document_type: string | null;
  source_document_id: string | null;
  allocated_amount: string;
  comment: string | null;
  source: 'erp' | 'cloudshop';
  external_id: string | null;
  version: number;
  created_at: string | Date;
  posted_at: string | Date | null;
  cancelled_at: string | Date | null;
  cancel_reason: string | null;
}

function mapPaymentRow(r: PaymentRowRaw): PaymentDto {
  const amountCents = parseMoneyToCents(r.amount);
  const allocCents = parseMoneyToCents(r.allocated_amount);
  const unallocCents = amountCents - allocCents > 0n ? amountCents - allocCents : 0n;
  return {
    id: r.id,
    paymentNumber: r.payment_number,
    direction: r.direction,
    accountId: r.account_id,
    accountName: r.account_name,
    accountType: r.account_type,
    toAccountId: r.to_account_id,
    toAccountName: r.to_account_name,
    paymentMethod: r.payment_method,
    currency: r.currency.trim(),
    amount: r.amount,
    grossAmount: r.gross_amount,
    acquiringFeeAmount: r.acquiring_fee_amount,
    acquiringFeeStatus: r.acquiring_fee_status,
    acquiringFeeRatePct: r.acquiring_fee_rate_pct,
    acquiringDiscrepancyAmount: r.acquiring_discrepancy_amount,
    posPaymentTransactionId: r.pos_payment_transaction_id,
    cashShiftId: r.cash_shift_id,
    paymentDate: new Date(r.payment_date).toISOString(),
    status: r.status,
    counterpartyType: r.counterparty_type,
    counterpartyId: r.counterparty_id,
    counterpartyName: r.counterparty_name_snapshot,
    categoryId: r.category_id,
    categoryName: r.category_name,
    purpose: r.purpose,
    sourceDocumentType: r.source_document_type,
    sourceDocumentId: r.source_document_id,
    allocatedAmount: formatCentsToMoney(allocCents),
    unallocatedAmount: formatCentsToMoney(unallocCents),
    comment: r.comment,
    source: r.source,
    externalId: r.external_id,
    version: r.version,
    createdAt: new Date(r.created_at).toISOString(),
    postedAt: r.posted_at ? new Date(r.posted_at).toISOString() : null,
    cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
    cancelReason: r.cancel_reason,
  };
}

export async function listPaymentsService(
  params: {
    page?: number;
    pageSize?: number;
    direction?: PaymentDirection;
    status?: PaymentStatus;
    accountId?: string;
    categoryId?: string;
    counterpartyType?: FinancialCounterpartyType;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
  } = {},
  executor: DbExecutor = db,
): Promise<PaginatedFinanceResponse<PaymentDto>> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;
  const searchLike = params.search?.trim() ? `%${params.search.trim().toLowerCase()}%` : null;
  const timezone = await resolveStoreTimezone(executor);
  const bounds = await resolveStoreDateRangeUtcBounds(
    executor,
    timezone,
    params.dateFrom,
    params.dateTo,
  );

  const countRes = await executor.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM payments p
    WHERE (${params.direction ?? null}::text IS NULL OR p.direction = ${params.direction ?? null})
      AND (${params.status ?? null}::text IS NULL OR p.status = ${params.status ?? null})
      AND (${params.accountId ?? null}::uuid IS NULL OR p.account_id = ${params.accountId ?? null}::uuid OR p.to_account_id = ${params.accountId ?? null}::uuid)
      AND (${params.categoryId ?? null}::uuid IS NULL OR p.category_id = ${params.categoryId ?? null}::uuid)
      AND (${params.counterpartyType ?? null}::text IS NULL OR p.counterparty_type = ${params.counterpartyType ?? null})
      AND (${bounds.startUtc}::timestamptz IS NULL OR p.payment_date >= ${bounds.startUtc}::timestamptz)
      AND (${bounds.endUtcExclusive}::timestamptz IS NULL OR p.payment_date < ${bounds.endUtcExclusive}::timestamptz)
      AND (${searchLike}::text IS NULL OR lower(p.payment_number) LIKE ${searchLike} OR lower(COALESCE(p.purpose, '')) LIKE ${searchLike} OR lower(COALESCE(p.counterparty_name_snapshot, '')) LIKE ${searchLike})
  `);
  const total = normalizeSqlRows<{ cnt: number }>(countRes)[0]?.cnt ?? 0;

  const rowsRes = await executor.execute(sql`
    SELECT
      p.id,
      p.payment_number,
      p.direction,
      p.account_id,
      fa.name AS account_name,
      fa.account_type,
      p.to_account_id,
      fa2.name AS to_account_name,
      p.payment_method,
      p.currency,
      p.amount::text AS amount,
      p.gross_amount::text AS gross_amount,
      p.acquiring_fee_amount::text AS acquiring_fee_amount,
      p.acquiring_fee_status,
      p.acquiring_fee_rate_pct::text AS acquiring_fee_rate_pct,
      p.acquiring_discrepancy_amount::text AS acquiring_discrepancy_amount,
      p.pos_payment_transaction_id,
      p.cash_shift_id,
      p.payment_date,
      p.status,
      p.counterparty_type,
      p.counterparty_id,
      p.counterparty_name_snapshot,
      p.category_id,
      fc.name AS category_name,
      p.purpose,
      p.source_document_type,
      p.source_document_id,
      COALESCE(
        (SELECT SUM(pa.allocated_amount) FROM payment_allocations pa WHERE pa.payment_id = p.id AND pa.status = 'active'),
        0
      )::text AS allocated_amount,
      p.comment,
      p.source,
      p.external_id,
      p.version,
      p.created_at,
      p.posted_at,
      p.cancelled_at,
      p.cancel_reason
    FROM payments p
    JOIN financial_accounts fa ON fa.id = p.account_id
    LEFT JOIN financial_accounts fa2 ON fa2.id = p.to_account_id
    LEFT JOIN financial_categories fc ON fc.id = p.category_id
    WHERE (${params.direction ?? null}::text IS NULL OR p.direction = ${params.direction ?? null})
      AND (${params.status ?? null}::text IS NULL OR p.status = ${params.status ?? null})
      AND (${params.accountId ?? null}::uuid IS NULL OR p.account_id = ${params.accountId ?? null}::uuid OR p.to_account_id = ${params.accountId ?? null}::uuid)
      AND (${params.categoryId ?? null}::uuid IS NULL OR p.category_id = ${params.categoryId ?? null}::uuid)
      AND (${params.counterpartyType ?? null}::text IS NULL OR p.counterparty_type = ${params.counterpartyType ?? null})
      AND (${bounds.startUtc}::timestamptz IS NULL OR p.payment_date >= ${bounds.startUtc}::timestamptz)
      AND (${bounds.endUtcExclusive}::timestamptz IS NULL OR p.payment_date < ${bounds.endUtcExclusive}::timestamptz)
      AND (${searchLike}::text IS NULL OR lower(p.payment_number) LIKE ${searchLike} OR lower(COALESCE(p.purpose, '')) LIKE ${searchLike} OR lower(COALESCE(p.counterparty_name_snapshot, '')) LIKE ${searchLike})
    ORDER BY p.payment_date DESC, p.created_at DESC
    LIMIT ${pageSize} OFFSET ${offset}
  `);

  return {
    items: normalizeSqlRows<PaymentRowRaw>(rowsRes).map(mapPaymentRow),
    total,
    page,
    pageSize,
  };
}

interface AllocationRowRaw {
  id: string;
  payment_id: string;
  payment_number: string;
  payment_date: string | Date;
  obligation_id: string;
  obligation_number: string;
  obligation_type: FinancialObligationType;
  counterparty_name_snapshot: string | null;
  allocated_amount: string;
  status: 'active' | 'reversed';
  reversed_at: string | Date | null;
  reverse_reason: string | null;
  created_at: string | Date;
}

function mapAllocationRow(r: AllocationRowRaw): PaymentAllocationDto {
  return {
    id: r.id,
    paymentId: r.payment_id,
    paymentNumber: r.payment_number,
    paymentDate: new Date(r.payment_date).toISOString(),
    obligationId: r.obligation_id,
    obligationNumber: r.obligation_number,
    obligationType: r.obligation_type,
    counterpartyName: r.counterparty_name_snapshot,
    allocatedAmount: r.allocated_amount,
    status: r.status,
    reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
    reverseReason: r.reverse_reason,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

export async function listPaymentAllocationsService(
  params: { paymentId?: string; obligationId?: string; includeReversed?: boolean } = {},
  executor: DbExecutor = db,
): Promise<PaymentAllocationDto[]> {
  const res = await executor.execute(sql`
    SELECT
      pa.id,
      pa.payment_id,
      p.payment_number,
      p.payment_date,
      pa.obligation_id,
      fo.obligation_number,
      fo.obligation_type,
      fo.counterparty_name_snapshot,
      pa.allocated_amount::text AS allocated_amount,
      pa.status,
      pa.reversed_at,
      pa.reverse_reason,
      pa.created_at
    FROM payment_allocations pa
    JOIN payments p ON p.id = pa.payment_id
    JOIN financial_obligations fo ON fo.id = pa.obligation_id
    WHERE (${params.paymentId ?? null}::uuid IS NULL OR pa.payment_id = ${params.paymentId ?? null}::uuid)
      AND (${params.obligationId ?? null}::uuid IS NULL OR pa.obligation_id = ${params.obligationId ?? null}::uuid)
      AND (${params.includeReversed ?? true} = TRUE OR pa.status = 'active')
    ORDER BY pa.created_at DESC
  `);
  return normalizeSqlRows<AllocationRowRaw>(res).map(mapAllocationRow);
}

export async function getPaymentDetailService(
  paymentId: string,
  executor: DbExecutor = db,
): Promise<PaymentDetailDto> {
  const res = await executor.execute(sql`
    SELECT
      p.id,
      p.payment_number,
      p.direction,
      p.account_id,
      fa.name AS account_name,
      fa.account_type,
      p.to_account_id,
      fa2.name AS to_account_name,
      p.payment_method,
      p.currency,
      p.amount::text AS amount,
      p.gross_amount::text AS gross_amount,
      p.acquiring_fee_amount::text AS acquiring_fee_amount,
      p.acquiring_fee_status,
      p.acquiring_fee_rate_pct::text AS acquiring_fee_rate_pct,
      p.acquiring_discrepancy_amount::text AS acquiring_discrepancy_amount,
      p.pos_payment_transaction_id,
      p.cash_shift_id,
      p.payment_date,
      p.status,
      p.counterparty_type,
      p.counterparty_id,
      p.counterparty_name_snapshot,
      p.category_id,
      fc.name AS category_name,
      p.purpose,
      p.source_document_type,
      p.source_document_id,
      COALESCE(
        (SELECT SUM(pa.allocated_amount) FROM payment_allocations pa WHERE pa.payment_id = p.id AND pa.status = 'active'),
        0
      )::text AS allocated_amount,
      p.comment,
      p.source,
      p.external_id,
      p.version,
      p.created_at,
      p.posted_at,
      p.cancelled_at,
      p.cancel_reason
    FROM payments p
    JOIN financial_accounts fa ON fa.id = p.account_id
    LEFT JOIN financial_accounts fa2 ON fa2.id = p.to_account_id
    LEFT JOIN financial_categories fc ON fc.id = p.category_id
    WHERE p.id = ${paymentId}::uuid
    LIMIT 1
  `);

  const row = normalizeSqlRows<PaymentRowRaw>(res)[0];
  if (!row) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Платёж не найден.');
  }
  const allocations = await listPaymentAllocationsService(
    { paymentId, includeReversed: true },
    executor,
  );
  return {
    ...mapPaymentRow(row),
    allocations,
  };
}

/**
 * Internal helper: atomically posts a payment inside an active transaction.
 * Locks account row(s) in deterministic UUID order to avoid deadlocks.
 */
async function postPaymentInTx(
  tx: DbExecutor,
  actor: FinanceActorContext,
  paymentId: string,
  expectedVersion: number,
): Promise<void> {
  const lockedPayRes = await tx.execute(sql`
    SELECT * FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE
  `);
  const payRow = normalizeSqlRows<Record<string, unknown>>(lockedPayRes)[0];
  if (!payRow) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Платёж не найден.');
  }
  const status = String(payRow.status);
  const version = Number(payRow.version);
  if (version !== expectedVersion) {
    throw new AppError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'Платёж был изменён другим пользователем.');
  }
  if (status !== 'draft' && status !== 'pending_review') {
    throw new AppError(409, 'INVALID_PAYMENT_STATUS', `Платёж в статусе «${status}» нельзя провести.`);
  }

  const direction = String(payRow.direction) as PaymentDirection;
  const accountId = String(payRow.account_id);
  const toAccountId = payRow.to_account_id ? String(payRow.to_account_id) : null;
  const amountCents = parseMoneyToCents(String(payRow.amount));

  // Lock accounts in deterministic sorted UUID order
  const accountIdsToLock = [accountId, ...(toAccountId ? [toAccountId] : [])].sort();
  const lockedAccounts = new Map<
    string,
    { id: string; name: string; accountType: FinancialAccountType; balanceCents: bigint; isActive: boolean }
  >();

  for (const aid of accountIdsToLock) {
    const aRes = await tx.execute(sql`
      SELECT id, name, account_type, current_balance::text AS current_balance, is_active
      FROM financial_accounts
      WHERE id = ${aid}::uuid
      FOR UPDATE
    `);
    const aRow = normalizeSqlRows<{
      id: string;
      name: string;
      account_type: FinancialAccountType;
      current_balance: string;
      is_active: boolean;
    }>(aRes)[0];
    if (!aRow) {
      throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Денежный счёт платежа не найден.');
    }
    if (!aRow.is_active) {
      throw new AppError(409, 'ACCOUNT_ARCHIVED', `Счёт «${aRow.name}» архивирован. Проведение запрещено.`);
    }
    lockedAccounts.set(aid, {
      id: aRow.id,
      name: aRow.name,
      accountType: aRow.account_type,
      balanceCents: parseMoneyToCents(aRow.current_balance),
      isActive: aRow.is_active,
    });
  }

  const fromAcc = lockedAccounts.get(accountId)!;

  if (direction === 'inflow') {
    const nextBal = formatCentsToMoney(fromAcc.balanceCents + amountCents);
    await tx.execute(sql`
      UPDATE financial_accounts
      SET current_balance = ${nextBal}::numeric, updated_at = NOW()
      WHERE id = ${accountId}::uuid
    `);
  } else if (direction === 'outflow') {
    assertCashBalanceNonNegative({
      accountType: fromAcc.accountType,
      accountName: fromAcc.name,
      currentBalanceCents: fromAcc.balanceCents,
      outflowCents: amountCents,
    });
    const nextBal = formatCentsToMoney(fromAcc.balanceCents - amountCents);
    await tx.execute(sql`
      UPDATE financial_accounts
      SET current_balance = ${nextBal}::numeric, updated_at = NOW()
      WHERE id = ${accountId}::uuid
    `);
  } else if (direction === 'internal_transfer') {
    if (!toAccountId || toAccountId === accountId) {
      throw new AppError(400, 'INVALID_TRANSFER_ACCOUNTS', 'Некорректные счета внутреннего перевода (BR-054).');
    }
    const toAcc = lockedAccounts.get(toAccountId)!;
    assertCashBalanceNonNegative({
      accountType: fromAcc.accountType,
      accountName: fromAcc.name,
      currentBalanceCents: fromAcc.balanceCents,
      outflowCents: amountCents,
    });
    const nextFrom = formatCentsToMoney(fromAcc.balanceCents - amountCents);
    const nextTo = formatCentsToMoney(toAcc.balanceCents + amountCents);
    await tx.execute(sql`
      UPDATE financial_accounts
      SET current_balance = ${nextFrom}::numeric, updated_at = NOW()
      WHERE id = ${accountId}::uuid
    `);
    await tx.execute(sql`
      UPDATE financial_accounts
      SET current_balance = ${nextTo}::numeric, updated_at = NOW()
      WHERE id = ${toAccountId}::uuid
    `);
  }

  await tx.execute(sql`
    UPDATE payments
    SET status = 'posted',
        posted_by_user_id = ${actor.userId}::uuid,
        posted_at = NOW(),
        version = version + 1,
        updated_at = NOW()
    WHERE id = ${paymentId}::uuid
  `);

  // BR-055: If acquiring fee is specified (factual or estimated_not_accounting) > 0, record management entry
  const acquiringFeeStatus = String(payRow.acquiring_fee_status) as AcquiringFeeStatus;
  const acquiringFeeAmountStr = payRow.acquiring_fee_amount ? String(payRow.acquiring_fee_amount) : null;
  const feeCents = parseMoneyToCents(acquiringFeeAmountStr);
  if (
    (acquiringFeeStatus === 'factual' || acquiringFeeStatus === 'estimated_not_accounting') &&
    feeCents > 0n
  ) {
    const [feeCategory] = await tx
      .select({ id: financialCategories.id })
      .from(financialCategories)
      .where(eq(financialCategories.code, 'acquiring_fee'))
      .limit(1);

    await tx
      .insert(financialEntries)
      .values({
        entryDate: new Date(String(payRow.payment_date)),
        accountingScope: 'management',
        entryType: 'acquiring_fee',
        valuationStatus:
          acquiringFeeStatus === 'estimated_not_accounting' ? 'estimated_not_accounting' : 'factual',
        categoryId: feeCategory?.id ?? null,
        amount: formatCentsToMoney(feeCents),
        currency: String(payRow.currency ?? 'RUB').trim(),
        sourceDocumentType: 'payment',
        sourceDocumentId: paymentId,
        source: 'erp',
        isReversal: false,
        comment: `Комиссия эквайринга по платежу ${String(payRow.payment_number)} (${acquiringFeeStatus})`,
        idempotencyKey: `entry:payment:${paymentId}:acquiring_fee`,
        createdByUserId: actor.userId,
      })
      .onConflictDoNothing();
  }

  // BR-053: If payment is an operating expense or other income directly classified by category (and NOT a settlement or internal_transfer),
  // create corresponding management P&L entry atomically.
  const categoryId = payRow.category_id ? String(payRow.category_id) : null;
  if (categoryId && direction !== 'internal_transfer') {
    const [cat] = await tx
      .select()
      .from(financialCategories)
      .where(eq(financialCategories.id, categoryId))
      .limit(1);

    if (cat && cat.categoryGroup !== 'settlement') {
      let entryType: 'operating_expense' | 'other_income' | 'other_expense' | 'acquiring_fee' | null =
        null;
      if (direction === 'outflow' && cat.categoryGroup === 'operating_expense') {
        entryType = 'operating_expense';
      } else if (direction === 'outflow' && cat.categoryGroup === 'other_expense') {
        entryType = 'other_expense';
      } else if (direction === 'outflow' && cat.categoryGroup === 'acquiring_fee') {
        entryType = 'acquiring_fee';
      } else if (direction === 'inflow' && (cat.categoryGroup === 'other_income' || cat.categoryGroup === 'operating_income')) {
        entryType = 'other_income';
      }

      if (entryType) {
        await tx
          .insert(financialEntries)
          .values({
            entryDate: new Date(String(payRow.payment_date)),
            accountingScope: 'management',
            entryType,
            valuationStatus: 'factual',
            categoryId: cat.id,
            amount: formatCentsToMoney(amountCents),
            currency: String(payRow.currency ?? 'RUB').trim(),
            sourceDocumentType: 'payment',
            sourceDocumentId: paymentId,
            source: 'erp',
            isReversal: false,
            comment: `${cat.name} (${String(payRow.payment_number)})`,
            idempotencyKey: `entry:payment:${paymentId}:${entryType}`,
            createdByUserId: actor.userId,
          })
          .onConflictDoNothing();
      }
    }
  }

  await writeAuditLogStrict(
    {
      actorUserId: actor.userId,
      action: 'finance.payment.posted',
      entityType: 'payment',
      entityId: paymentId,
      result: 'success',
      source: actor.auditSource,
      requestId: actor.requestId ?? null,
      newValues: {
        paymentNumber: payRow.payment_number,
        direction,
        amount: formatCentsToMoney(amountCents),
        accountId,
        toAccountId,
        acquiringFeeStatus,
        acquiringFeeAmount: acquiringFeeAmountStr,
      },
    },
    tx,
  );
}

/**
 * Internal helper: allocates a posted payment to an obligation inside an active transaction.
 */
async function createAllocationInTx(
  tx: DbExecutor,
  actor: FinanceActorContext,
  paymentId: string,
  obligationId: string,
  allocatedAmountStr: string,
): Promise<string> {
  const allocCents = parseMoneyToCents(allocatedAmountStr, 'allocatedAmount');

  const payRes = await tx.execute(sql`
    SELECT id, payment_number, direction, amount::text AS amount, status
    FROM payments
    WHERE id = ${paymentId}::uuid
    FOR UPDATE
  `);
  const pay = normalizeSqlRows<{
    id: string;
    payment_number: string;
    direction: PaymentDirection;
    amount: string;
    status: PaymentStatus;
  }>(payRes)[0];

  if (!pay) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Платёж не найден.');
  }
  if (pay.status !== 'posted') {
    throw new AppError(
      409,
      'PAYMENT_NOT_POSTED',
      'Разносить по обязательствам можно только проведённый платёж.',
    );
  }
  if (pay.direction === 'internal_transfer') {
    throw new AppError(
      400,
      'TRANSFER_CANNOT_BE_ALLOCATED',
      'Внутреннее перемещение между счетами нельзя разносить на обязательства.',
    );
  }

  const obRes = await tx.execute(sql`
    SELECT id, obligation_number, obligation_type, amount_total::text AS amount_total, amount_settled::text AS amount_settled, status
    FROM financial_obligations
    WHERE id = ${obligationId}::uuid
    FOR UPDATE
  `);
  const ob = normalizeSqlRows<{
    id: string;
    obligation_number: string;
    obligation_type: FinancialObligationType;
    amount_total: string;
    amount_settled: string;
    status: string;
  }>(obRes)[0];

  if (!ob) {
    throw new AppError(404, 'OBLIGATION_NOT_FOUND', 'Финансовое обязательство не найдено.');
  }
  if (ob.status === 'cancelled' || ob.status === 'settled') {
    throw new AppError(
      409,
      'OBLIGATION_NOT_OPEN',
      `Обязательство ${ob.obligation_number} уже закрыто или отменено (${ob.status}).`,
    );
  }

  // Direction compatibility check (inflow -> receivables/prepayments/supplier_refund, outflow -> payables/customer_refund)
  const inflowTypes: FinancialObligationType[] = [
    'customer_receivable',
    'customer_prepayment',
    'supplier_refund_receivable',
  ];
  const outflowTypes: FinancialObligationType[] = [
    'supplier_payable',
    'third_party_expense_payable',
    'customer_refund_payable',
  ];
  if (pay.direction === 'inflow' && !inflowTypes.includes(ob.obligation_type)) {
    throw new AppError(
      400,
      'DIRECTION_OBLIGATION_MISMATCH',
      'Входящий платёж нельзя разнести на кредиторскую задолженность или возврат покупателю.',
    );
  }
  if (pay.direction === 'outflow' && !outflowTypes.includes(ob.obligation_type)) {
    throw new AppError(
      400,
      'DIRECTION_OBLIGATION_MISMATCH',
      'Исходящий платёж нельзя разнести на дебиторскую задолженность покупателя.',
    );
  }

  const existingPair = await tx
    .select({ id: paymentAllocations.id })
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.paymentId, paymentId),
        eq(paymentAllocations.obligationId, obligationId),
        eq(paymentAllocations.status, 'active'),
      ),
    )
    .limit(1);

  if (existingPair.length > 0) {
    throw new AppError(
      409,
      'DUPLICATE_ALLOCATION',
      'Активное разнесение этого платежа на данное обязательство уже существует. Для корректировки отмените прежнее разнесение.',
    );
  }

  const payAllocSumRes = await tx.execute(sql`
    SELECT COALESCE(SUM(allocated_amount), 0)::text AS sum_alloc
    FROM payment_allocations
    WHERE payment_id = ${paymentId}::uuid AND status = 'active'
  `);
  const paymentAlreadyAllocatedCents = parseMoneyToCents(
    normalizeSqlRows<{ sum_alloc: string }>(payAllocSumRes)[0]?.sum_alloc,
  );

  const obligationTotalCents = parseMoneyToCents(ob.amount_total);
  const obligationSettledCents = parseMoneyToCents(ob.amount_settled);

  assertAllocationWithinLimits({
    paymentAmountCents: parseMoneyToCents(pay.amount),
    paymentAlreadyAllocatedCents,
    obligationTotalCents,
    obligationAlreadySettledCents: obligationSettledCents,
    newAllocationCents: allocCents,
  });

  const [createdAlloc] = await tx
    .insert(paymentAllocations)
    .values({
      paymentId,
      obligationId,
      allocatedAmount: formatCentsToMoney(allocCents),
      status: 'active',
      createdByUserId: actor.userId,
    })
    .returning();

  if (!createdAlloc) {
    throw new AppError(500, 'ALLOCATION_CREATE_FAILED', 'Не удалось сохранить разнесение платежа.');
  }

  const nextSettledCents = obligationSettledCents + allocCents;
  const nextStatus = computeObligationStatus(obligationTotalCents, nextSettledCents, false);

  await tx.execute(sql`
    UPDATE financial_obligations
    SET amount_settled = ${formatCentsToMoney(nextSettledCents)}::numeric,
        status = ${nextStatus},
        version = version + 1,
        updated_by_user_id = ${actor.userId}::uuid,
        updated_at = NOW()
    WHERE id = ${obligationId}::uuid
  `);

  await writeAuditLogStrict(
    {
      actorUserId: actor.userId,
      action: 'finance.allocation.created',
      entityType: 'payment_allocation',
      entityId: createdAlloc.id,
      result: 'success',
      source: actor.auditSource,
      requestId: actor.requestId ?? null,
      newValues: {
        paymentId,
        paymentNumber: pay.payment_number,
        obligationId,
        obligationNumber: ob.obligation_number,
        allocatedAmount: formatCentsToMoney(allocCents),
        obligationNextStatus: nextStatus,
      },
    },
    tx,
  );

  return createdAlloc.id;
}

export async function createPaymentService(
  actor: FinanceActorContext,
  input: z.infer<typeof createPaymentSchema>,
): Promise<{ payment: PaymentDetailDto; idempotentReplay: boolean }> {
  // Check if postImmediately requires finance.payments.post
  if (input.postImmediately && !actor.permissions.includes('finance.payments.post')) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Для немедленного проведения платежа требуется право finance.payments.post.',
    );
  }
  if (
    input.allocations &&
    input.allocations.length > 0 &&
    !actor.permissions.includes('finance.allocations.manage')
  ) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Для разнесения платежа по обязательствам требуется право finance.allocations.manage.',
    );
  }

  return withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existing = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existing[0]) {
        const detail = await getPaymentDetailService(existing[0].id, tx);
        return { payment: detail, idempotentReplay: true };
      }
    }

    const [fromAcc] = await tx
      .select()
      .from(financialAccounts)
      .where(eq(financialAccounts.id, input.accountId))
      .limit(1);
    if (!fromAcc) {
      throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Выбранный денежный счёт не найден.');
    }
    if (!fromAcc.isActive) {
      throw new AppError(409, 'ACCOUNT_ARCHIVED', `Счёт «${fromAcc.name}» архивирован.`);
    }

    if (input.toAccountId) {
      const [toAcc] = await tx
        .select()
        .from(financialAccounts)
        .where(eq(financialAccounts.id, input.toAccountId))
        .limit(1);
      if (!toAcc || !toAcc.isActive) {
        throw new AppError(404, 'TO_ACCOUNT_NOT_FOUND', 'Активный счёт-получатель не найден.');
      }
    }

    // Compute BR-055 acquiring fee reconciliation
    const netAmountCents = parseMoneyToCents(input.amount, 'amount');
    const feeCalc = computeAcquiringFeeReconciliation({
      netReceivedCents: netAmountCents,
      grossAmountCents: input.grossAmount ? parseMoneyToCents(input.grossAmount, 'grossAmount') : null,
      explicitFeeCents: input.acquiringFeeAmount
        ? parseMoneyToCents(input.acquiringFeeAmount, 'acquiringFeeAmount')
        : null,
      feeStatus: input.acquiringFeeStatus,
      ratePct: input.acquiringFeeRatePct ?? fromAcc.acquiringFeeRatePct ?? null,
      fixedFeeCents: fromAcc.acquiringFeeFixed
        ? parseMoneyToCents(fromAcc.acquiringFeeFixed)
        : null,
    });

    const seq = await allocateNextDocumentNumber(tx, 'payment');

    const [created] = await tx
      .insert(payments)
      .values({
        paymentNumber: seq.documentNumber,
        direction: input.direction,
        accountId: input.accountId,
        toAccountId: input.direction === 'internal_transfer' ? input.toAccountId ?? null : null,
        paymentMethod: input.paymentMethod,
        currency: fromAcc.currency,
        amount: formatCentsToMoney(netAmountCents),
        grossAmount: feeCalc.grossAmountCents !== null ? formatCentsToMoney(feeCalc.grossAmountCents) : null,
        acquiringFeeAmount: feeCalc.feeCents !== null ? formatCentsToMoney(feeCalc.feeCents) : null,
        acquiringFeeStatus: feeCalc.feeStatus,
        acquiringFeeRatePct: input.acquiringFeeRatePct ?? fromAcc.acquiringFeeRatePct ?? null,
        acquiringDiscrepancyAmount:
          feeCalc.discrepancyCents !== null ? formatCentsToMoney(feeCalc.discrepancyCents) : null,
        posPaymentTransactionId: input.posPaymentTransactionId ?? null,
        cashShiftId: input.cashShiftId ?? null,
        paymentDate: new Date(input.paymentDate),
        status: 'draft',
        counterpartyType: input.counterpartyType ?? null,
        counterpartyId: input.counterpartyId ?? null,
        counterpartyNameSnapshot: input.counterpartyNameSnapshot?.trim() || null,
        categoryId: input.categoryId ?? null,
        purpose: input.purpose?.trim() || null,
        sourceDocumentType: input.sourceDocumentType ?? null,
        sourceDocumentId: input.sourceDocumentId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        comment: input.comment?.trim() || null,
        source: 'erp',
        createdByUserId: actor.userId,
      })
      .returning();

    if (!created) {
      throw new AppError(500, 'PAYMENT_CREATE_FAILED', 'Не удалось создать платёж.');
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.payment.created',
        entityType: 'payment',
        entityId: created.id,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          paymentNumber: created.paymentNumber,
          direction: created.direction,
          amount: created.amount,
          accountId: created.accountId,
          postImmediately: input.postImmediately,
        },
      },
      tx,
    );

    if (input.postImmediately) {
      await postPaymentInTx(tx, actor, created.id, 1);
      if (input.allocations && input.allocations.length > 0) {
        for (const alloc of input.allocations) {
          await createAllocationInTx(
            tx,
            actor,
            created.id,
            alloc.obligationId,
            alloc.allocatedAmount,
          );
        }
      }
    }

    const detail = await getPaymentDetailService(created.id, tx);
    return { payment: detail, idempotentReplay: false };
  });
}

export async function postPaymentService(
  actor: FinanceActorContext,
  paymentId: string,
  input: z.infer<typeof postPaymentSchema>,
): Promise<PaymentDetailDto> {
  return withTransaction(async (tx) => {
    await postPaymentInTx(tx, actor, paymentId, input.expectedVersion);
    return getPaymentDetailService(paymentId, tx);
  });
}

export async function cancelPaymentService(
  actor: FinanceActorContext,
  paymentId: string,
  input: z.infer<typeof cancelPaymentSchema>,
): Promise<PaymentDetailDto> {
  return withTransaction(async (tx) => {
    const lockedRes = await tx.execute(sql`
      SELECT * FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE
    `);
    const payRow = normalizeSqlRows<Record<string, unknown>>(lockedRes)[0];
    if (!payRow) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Платёж не найден.');
    }
    const status = String(payRow.status);
    const version = Number(payRow.version);
    if (version !== input.expectedVersion) {
      throw new AppError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'Версия платежа устарела.');
    }
    if (status === 'cancelled') {
      throw new AppError(409, 'PAYMENT_ALREADY_CANCELLED', 'Платёж уже отменён.');
    }
    if (String(payRow.source) === 'cloudshop') {
      throw new AppError(403, 'HISTORICAL_CLOUDSHOP_IMMUTABLE', 'Исторические операции CloudShop неизменяемы.');
    }

    // Reverse any active allocations first so obligations stay consistent
    const activeAllocs = await tx
      .select()
      .from(paymentAllocations)
      .where(and(eq(paymentAllocations.paymentId, paymentId), eq(paymentAllocations.status, 'active')));

    for (const alloc of activeAllocs) {
      await reverseAllocationInTx(tx, actor, alloc.id, `Отмена платежа ${String(payRow.payment_number)}: ${input.reason}`);
    }

    // If posted, reverse account balance impact atomically and append reversing management entries
    if (status === 'posted') {
      const direction = String(payRow.direction) as PaymentDirection;
      const accountId = String(payRow.account_id);
      const toAccountId = payRow.to_account_id ? String(payRow.to_account_id) : null;
      const amountCents = parseMoneyToCents(String(payRow.amount));

      const ids = [accountId, ...(toAccountId ? [toAccountId] : [])].sort();
      const accMap = new Map<string, { balanceCents: bigint }>();
      for (const aid of ids) {
        const r = await tx.execute(sql`
          SELECT current_balance::text AS current_balance FROM financial_accounts WHERE id = ${aid}::uuid FOR UPDATE
        `);
        const row = normalizeSqlRows<{ current_balance: string }>(r)[0];
        if (row) accMap.set(aid, { balanceCents: parseMoneyToCents(row.current_balance) });
      }

      if (direction === 'inflow') {
        const nextBal = formatCentsToMoney((accMap.get(accountId)?.balanceCents ?? 0n) - amountCents);
        await tx.execute(sql`UPDATE financial_accounts SET current_balance = ${nextBal}::numeric, updated_at = NOW() WHERE id = ${accountId}::uuid`);
      } else if (direction === 'outflow') {
        const nextBal = formatCentsToMoney((accMap.get(accountId)?.balanceCents ?? 0n) + amountCents);
        await tx.execute(sql`UPDATE financial_accounts SET current_balance = ${nextBal}::numeric, updated_at = NOW() WHERE id = ${accountId}::uuid`);
      } else if (direction === 'internal_transfer' && toAccountId) {
        const nextFrom = formatCentsToMoney((accMap.get(accountId)?.balanceCents ?? 0n) + amountCents);
        const nextTo = formatCentsToMoney((accMap.get(toAccountId)?.balanceCents ?? 0n) - amountCents);
        await tx.execute(sql`UPDATE financial_accounts SET current_balance = ${nextFrom}::numeric, updated_at = NOW() WHERE id = ${accountId}::uuid`);
        await tx.execute(sql`UPDATE financial_accounts SET current_balance = ${nextTo}::numeric, updated_at = NOW() WHERE id = ${toAccountId}::uuid`);
      }

      // Append compensating reversal financial_entries for any entries created by this payment
      const origEntries = await tx
        .select()
        .from(financialEntries)
        .where(
          and(
            eq(financialEntries.sourceDocumentType, 'payment'),
            eq(financialEntries.sourceDocumentId, paymentId),
            eq(financialEntries.isReversal, false),
          ),
        );

      for (const entry of origEntries) {
        const negAmount = formatCentsToMoney(-parseMoneyToCents(entry.amount));
        await tx
          .insert(financialEntries)
          .values({
            entryDate: new Date(),
            accountingScope: 'management',
            entryType: entry.entryType,
            valuationStatus: entry.valuationStatus,
            categoryId: entry.categoryId,
            amount: negAmount,
            currency: entry.currency,
            sourceDocumentType: 'payment',
            sourceDocumentId: paymentId,
            source: 'erp',
            isReversal: true,
            reversalOfEntryId: entry.id,
            comment: `Сторно по отмене платежа ${String(payRow.payment_number)}: ${input.reason}`,
            idempotencyKey: `reversal:${entry.id}`,
            createdByUserId: actor.userId,
          })
          .onConflictDoNothing();
      }
    }

    await tx.execute(sql`
      UPDATE payments
      SET status = 'cancelled',
          cancelled_by_user_id = ${actor.userId}::uuid,
          cancelled_at = NOW(),
          cancel_reason = ${input.reason},
          version = version + 1,
          updated_at = NOW()
      WHERE id = ${paymentId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.payment.cancelled',
        entityType: 'payment',
        entityId: paymentId,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          paymentNumber: payRow.payment_number,
          previousStatus: status,
          reason: input.reason,
          reversedAllocationsCount: activeAllocs.length,
        },
      },
      tx,
    );

    return getPaymentDetailService(paymentId, tx);
  });
}

export async function createPaymentAllocationService(
  actor: FinanceActorContext,
  input: z.infer<typeof createPaymentAllocationSchema>,
): Promise<PaymentAllocationDto> {
  return withTransaction(async (tx) => {
    const id = await createAllocationInTx(
      tx,
      actor,
      input.paymentId,
      input.obligationId,
      input.allocatedAmount,
    );
    const list = await listPaymentAllocationsService(
      { paymentId: input.paymentId, includeReversed: true },
      tx,
    );
    return list.find((a) => a.id === id)!;
  });
}

async function reverseAllocationInTx(
  tx: DbExecutor,
  actor: FinanceActorContext,
  allocationId: string,
  reason: string,
): Promise<void> {
  const lockedAllocRes = await tx.execute(sql`
    SELECT * FROM payment_allocations WHERE id = ${allocationId}::uuid FOR UPDATE
  `);
  const alloc = normalizeSqlRows<{
    id: string;
    payment_id: string;
    obligation_id: string;
    allocated_amount: string;
    status: string;
  }>(lockedAllocRes)[0];

  if (!alloc) {
    throw new AppError(404, 'ALLOCATION_NOT_FOUND', 'Разнесение платежа не найдено.');
  }
  if (alloc.status === 'reversed') {
    throw new AppError(409, 'ALLOCATION_ALREADY_REVERSED', 'Разнесение уже отменено.');
  }

  const obRes = await tx.execute(sql`
    SELECT id, amount_total::text AS amount_total, amount_settled::text AS amount_settled, status
    FROM financial_obligations
    WHERE id = ${alloc.obligation_id}::uuid
    FOR UPDATE
  `);
  const ob = normalizeSqlRows<{
    id: string;
    amount_total: string;
    amount_settled: string;
    status: string;
  }>(obRes)[0];

  if (!ob) {
    throw new AppError(404, 'OBLIGATION_NOT_FOUND', 'Связанное обязательство не найдено.');
  }

  await tx.execute(sql`
    UPDATE payment_allocations
    SET status = 'reversed',
        reversed_at = NOW(),
        reversed_by_user_id = ${actor.userId}::uuid,
        reverse_reason = ${reason}
    WHERE id = ${allocationId}::uuid
  `);

  const allocCents = parseMoneyToCents(alloc.allocated_amount);
  const currentSettled = parseMoneyToCents(ob.amount_settled);
  const nextSettled = currentSettled - allocCents > 0n ? currentSettled - allocCents : 0n;
  const nextStatus = computeObligationStatus(
    parseMoneyToCents(ob.amount_total),
    nextSettled,
    ob.status === 'cancelled',
  );

  await tx.execute(sql`
    UPDATE financial_obligations
    SET amount_settled = ${formatCentsToMoney(nextSettled)}::numeric,
        status = ${nextStatus},
        version = version + 1,
        updated_by_user_id = ${actor.userId}::uuid,
        updated_at = NOW()
    WHERE id = ${alloc.obligation_id}::uuid
  `);

  await writeAuditLogStrict(
    {
      actorUserId: actor.userId,
      action: 'finance.allocation.reversed',
      entityType: 'payment_allocation',
      entityId: allocationId,
      result: 'success',
      source: actor.auditSource,
      requestId: actor.requestId ?? null,
      newValues: {
        paymentId: alloc.payment_id,
        obligationId: alloc.obligation_id,
        reversedAmount: alloc.allocated_amount,
        reason,
      },
    },
    tx,
  );
}

export async function reversePaymentAllocationService(
  actor: FinanceActorContext,
  allocationId: string,
  input: z.infer<typeof reversePaymentAllocationSchema>,
): Promise<PaymentAllocationDto> {
  return withTransaction(async (tx) => {
    await reverseAllocationInTx(tx, actor, allocationId, input.reason);
    const list = await listPaymentAllocationsService({ includeReversed: true }, tx);
    return list.find((a) => a.id === allocationId)!;
  });
}

/* -------------------------------------------------------------------------- */
/* POS Bridge (Stage 4B -> Stage 4C read-only visibility without duplication) */
/* -------------------------------------------------------------------------- */

interface PosBridgeRowRaw {
  pos_transaction_id: string;
  cash_shift_id: string;
  cash_register_name: string;
  document_type: 'sale' | 'return';
  document_id: string;
  document_number: string | null;
  payment_method: 'cash' | 'card' | 'sbp';
  amount: string;
  created_at: string | Date;
  fiscal_status: string | null;
  linked_payment_id: string | null;
  linked_payment_number: string | null;
  linked_payment_status: PaymentStatus | null;
}

export async function listPosBridgeTransactionsService(
  params: { onlyUnsettled?: boolean; limit?: number } = {},
  executor: DbExecutor = db,
): Promise<PosBridgeTransactionDto[]> {
  const limit = Math.min(200, Math.max(1, params.limit ?? 50));
  const res = await executor.execute(sql`
    SELECT
      pt.id AS pos_transaction_id,
      pt.cash_shift_id,
      cr.name AS cash_register_name,
      pt.document_type,
      pt.document_id,
      COALESCE(s.sale_number, r.return_number) AS document_number,
      pt.payment_method,
      pt.amount::text AS amount,
      pt.created_at,
      (
        SELECT fr.fiscal_status
        FROM fiscal_receipts fr
        WHERE fr.document_type = pt.document_type AND fr.document_id = pt.document_id
        ORDER BY fr.created_at DESC
        LIMIT 1
      ) AS fiscal_status,
      p.id AS linked_payment_id,
      p.payment_number AS linked_payment_number,
      p.status AS linked_payment_status
    FROM pos_payment_transactions pt
    JOIN cash_shifts cs ON cs.id = pt.cash_shift_id
    JOIN cash_registers cr ON cr.id = cs.cash_register_id
    LEFT JOIN sales s ON pt.document_type = 'sale' AND s.id = pt.document_id
    LEFT JOIN returns r ON pt.document_type = 'return' AND r.id = pt.document_id
    LEFT JOIN payments p ON p.pos_payment_transaction_id = pt.id AND p.status <> 'cancelled'
    WHERE pt.status = 'confirmed'
      AND (${params.onlyUnsettled ?? false} = FALSE OR p.id IS NULL)
    ORDER BY pt.created_at DESC
    LIMIT ${limit}
  `);

  return normalizeSqlRows<PosBridgeRowRaw>(res).map((r) => ({
    posTransactionId: r.pos_transaction_id,
    cashShiftId: r.cash_shift_id,
    cashRegisterName: r.cash_register_name,
    documentType: r.document_type,
    documentId: r.document_id,
    documentNumber: r.document_number,
    paymentMethod: r.payment_method,
    amount: r.amount,
    createdAt: new Date(r.created_at).toISOString(),
    fiscalStatus: r.fiscal_status,
    linkedPaymentId: r.linked_payment_id,
    linkedPaymentNumber: r.linked_payment_number,
    linkedPaymentStatus: r.linked_payment_status,
  }));
}
