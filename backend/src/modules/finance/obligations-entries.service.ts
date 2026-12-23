import { sql } from 'drizzle-orm';
import {
  cancelObligationSchema,
  createManagementEntrySchema,
  createObligationSchema,
  reverseManagementEntrySchema,
  syncFinanceFromDocsSchema,
  type FinancialCounterpartyType,
  type FinancialEntryDto,
  type FinancialEntryType,
  type FinancialObligationDetailDto,
  type FinancialObligationDto,
  type FinancialObligationStatus,
  type FinancialObligationType,
  type FinancialValuationStatus,
  type FinanceSyncResultDto,
  type PaginatedFinanceResponse,
  type PaymentAllocationDto,
} from '../../../../shared/finance-stage4c.ts';
import { db, withTransaction } from '../../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../../repositories/audit.repository.ts';
import { allocateNextDocumentNumber } from '../../repositories/document-sequences.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import { formatCentsToMoney, parseMoneyToCents } from './finance-math.ts';
import {
  computeOverdueInfoForTimezone,
  DEFAULT_STORE_TIMEZONE,
  resolveStoreDateRangeUtcBounds,
  resolveStoreTimezone,
} from './finance-timezone.ts';
import { normalizeSqlRows, type FinanceActorContext } from './finance.types.ts';

/* ============================================================================
 * Stage 4C — Obligations (AR / AP / Prepayments / Refunds) & Management Entries
 * Strictly accounting_scope = 'management'. Never mutates 3D/4A/4B documents.
 * ============================================================================ */

interface ObligationRow {
  id: string;
  obligation_number: string;
  obligation_type: FinancialObligationType;
  counterparty_type: FinancialCounterpartyType;
  counterparty_id: string | null;
  counterparty_name_snapshot: string | null;
  source_document_type: FinancialObligationDto['sourceDocumentType'];
  source_document_id: string | null;
  source_document_number: string | null;
  currency: string;
  amount_total: string;
  amount_settled: string;
  occurred_at: string | Date;
  due_date: string | Date | null;
  status: FinancialObligationStatus;
  source: 'erp' | 'cloudshop';
  comment: string | null;
  version: number;
  created_at: string | Date;
}

interface AllocationRow {
  id: string;
  payment_id: string;
  payment_number: string;
  payment_date: string | Date;
  obligation_id: string;
  obligation_number: string;
  obligation_type: FinancialObligationType;
  counterparty_name: string | null;
  allocated_amount: string;
  status: 'active' | 'reversed';
  reversed_at: string | Date | null;
  reverse_reason: string | null;
  created_at: string | Date;
}

interface EntryRow {
  id: string;
  entry_date: string | Date;
  accounting_scope: 'management';
  entry_type: FinancialEntryType;
  valuation_status: FinancialValuationStatus;
  category_id: string | null;
  category_name: string | null;
  amount: string;
  currency: string;
  source_document_type: FinancialEntryDto['sourceDocumentType'];
  source_document_id: string;
  source: 'erp' | 'cloudshop';
  is_reversal: boolean;
  reversal_of_entry_id: string | null;
  comment: string | null;
  meta: Record<string, unknown> | null;
  created_at: string | Date;
}

function toIsoDateOnly(val: string | Date | null): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

function mapObligationRow(
  r: ObligationRow,
  timezone: string = DEFAULT_STORE_TIMEZONE,
): FinancialObligationDto {
  const totalCents = parseMoneyToCents(r.amount_total, 'amount_total');
  const settledCents = parseMoneyToCents(r.amount_settled, 'amount_settled');
  const remainingCents = totalCents > settledCents ? totalCents - settledCents : 0n;
  const dueDate = toIsoDateOnly(r.due_date);
  const { isOverdue, overdueDays } = computeOverdueInfoForTimezone(dueDate, r.status, timezone);

  return {
    id: r.id,
    obligationNumber: r.obligation_number,
    obligationType: r.obligation_type,
    counterpartyType: r.counterparty_type,
    counterpartyId: r.counterparty_id,
    counterpartyName: r.counterparty_name_snapshot,
    sourceDocumentType: r.source_document_type,
    sourceDocumentId: r.source_document_id,
    sourceDocumentNumber: r.source_document_number,
    currency: r.currency,
    amountTotal: formatCentsToMoney(totalCents),
    amountSettled: formatCentsToMoney(settledCents),
    amountRemaining: formatCentsToMoney(remainingCents),
    occurredAt: new Date(r.occurred_at).toISOString(),
    dueDate,
    isOverdue,
    overdueDays,
    status: r.status,
    source: r.source,
    comment: r.comment,
    version: Number(r.version),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapAllocationRow(r: AllocationRow): PaymentAllocationDto {
  return {
    id: r.id,
    paymentId: r.payment_id,
    paymentNumber: r.payment_number,
    paymentDate: new Date(r.payment_date).toISOString(),
    obligationId: r.obligation_id,
    obligationNumber: r.obligation_number,
    obligationType: r.obligation_type,
    counterpartyName: r.counterparty_name,
    allocatedAmount: formatCentsToMoney(parseMoneyToCents(r.allocated_amount, 'allocated_amount')),
    status: r.status,
    reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
    reverseReason: r.reverse_reason,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapEntryRow(r: EntryRow): FinancialEntryDto {
  return {
    id: r.id,
    entryDate: new Date(r.entry_date).toISOString(),
    accountingScope: 'management',
    entryType: r.entry_type,
    valuationStatus: r.valuation_status,
    categoryId: r.category_id,
    categoryName: r.category_name,
    amount: formatCentsToMoney(parseMoneyToCents(r.amount, 'amount')),
    currency: r.currency,
    sourceDocumentType: r.source_document_type,
    sourceDocumentId: r.source_document_id,
    source: r.source,
    isReversal: Boolean(r.is_reversal),
    reversalOfEntryId: r.reversal_of_entry_id,
    comment: r.comment,
    meta: r.meta,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* Obligations CRUD & Queries                                                 */
/* -------------------------------------------------------------------------- */

export interface ListObligationsFilters {
  obligationType?: FinancialObligationType;
  counterpartyType?: FinancialCounterpartyType;
  counterpartyId?: string;
  status?: FinancialObligationStatus;
  overdueOnly?: boolean;
  search?: string;
  page?: number;
  pageSize?: number;
}

export async function listObligationsService(
  filters: ListObligationsFilters = {},
): Promise<PaginatedFinanceResponse<FinancialObligationDto>> {
  const page = Math.max(1, Number(filters.page ?? 1));
  const pageSize = Math.min(200, Math.max(1, Number(filters.pageSize ?? 50)));
  const offset = (page - 1) * pageSize;
  const timezone = await resolveStoreTimezone(db);

  const conditions = [sql`1 = 1`];
  if (filters.obligationType) {
    conditions.push(sql`o.obligation_type = ${filters.obligationType}`);
  }
  if (filters.counterpartyType) {
    conditions.push(sql`o.counterparty_type = ${filters.counterpartyType}`);
  }
  if (filters.counterpartyId) {
    conditions.push(sql`o.counterparty_id = ${filters.counterpartyId}::uuid`);
  }
  if (filters.status) {
    conditions.push(sql`o.status = ${filters.status}`);
  }
  if (filters.overdueOnly) {
    conditions.push(
      sql`o.status IN ('open', 'partially_settled') AND o.due_date IS NOT NULL AND o.due_date < (NOW() AT TIME ZONE ${timezone})::date`,
    );
  }
  if (filters.search && filters.search.trim().length > 0) {
    const pattern = `%${filters.search.trim().toLowerCase()}%`;
    conditions.push(
      sql`(lower(o.obligation_number) LIKE ${pattern} OR lower(COALESCE(o.counterparty_name_snapshot, '')) LIKE ${pattern} OR lower(COALESCE(o.comment, '')) LIKE ${pattern})`,
    );
  }

  const whereClause = sql.join(conditions, sql` AND `);

  const countRows = normalizeSqlRows<{ cnt: string }>(
    await db.execute(sql`SELECT COUNT(*)::text AS cnt FROM financial_obligations o WHERE ${whereClause}`),
  );
  const total = Number(countRows[0]?.cnt ?? 0);

  const rows = normalizeSqlRows<ObligationRow>(
    await db.execute(sql`
      SELECT
        o.id,
        o.obligation_number,
        o.obligation_type,
        o.counterparty_type,
        o.counterparty_id,
        o.counterparty_name_snapshot,
        o.source_document_type,
        o.source_document_id,
        COALESCE(pr.receipt_number, s.sale_number, r.return_number) AS source_document_number,
        o.currency,
        o.amount_total::text AS amount_total,
        o.amount_settled::text AS amount_settled,
        o.occurred_at,
        o.due_date,
        o.status,
        o.source,
        o.comment,
        o.version,
        o.created_at
      FROM financial_obligations o
      LEFT JOIN purchase_receipts pr
        ON o.source_document_type = 'purchase_receipt' AND o.source_document_id = pr.id
      LEFT JOIN sales s
        ON o.source_document_type = 'sale' AND o.source_document_id = s.id
      LEFT JOIN returns r
        ON o.source_document_type = 'return' AND o.source_document_id = r.id
      WHERE ${whereClause}
      ORDER BY
        CASE WHEN o.status IN ('open', 'partially_settled') THEN 0 ELSE 1 END ASC,
        o.due_date ASC NULLS LAST,
        o.occurred_at DESC
      LIMIT ${pageSize} OFFSET ${offset}
    `),
  );

  return {
    items: rows.map((row) => mapObligationRow(row, timezone)),
    total,
    page,
    pageSize,
  };
}

export async function getObligationDetailService(
  obligationId: string,
): Promise<FinancialObligationDetailDto> {
  const timezone = await resolveStoreTimezone(db);
  const rows = normalizeSqlRows<ObligationRow>(
    await db.execute(sql`
      SELECT
        o.id,
        o.obligation_number,
        o.obligation_type,
        o.counterparty_type,
        o.counterparty_id,
        o.counterparty_name_snapshot,
        o.source_document_type,
        o.source_document_id,
        COALESCE(pr.receipt_number, s.sale_number, r.return_number) AS source_document_number,
        o.currency,
        o.amount_total::text AS amount_total,
        o.amount_settled::text AS amount_settled,
        o.occurred_at,
        o.due_date,
        o.status,
        o.source,
        o.comment,
        o.version,
        o.created_at
      FROM financial_obligations o
      LEFT JOIN purchase_receipts pr
        ON o.source_document_type = 'purchase_receipt' AND o.source_document_id = pr.id
      LEFT JOIN sales s
        ON o.source_document_type = 'sale' AND o.source_document_id = s.id
      LEFT JOIN returns r
        ON o.source_document_type = 'return' AND o.source_document_id = r.id
      WHERE o.id = ${obligationId}::uuid
    `),
  );

  if (rows.length === 0) {
    throw new AppError(404, 'OBLIGATION_NOT_FOUND', 'Финансовое обязательство не найдено.');
  }

  const allocRows = normalizeSqlRows<AllocationRow>(
    await db.execute(sql`
      SELECT
        pa.id,
        pa.payment_id,
        p.payment_number,
        p.payment_date,
        pa.obligation_id,
        o.obligation_number,
        o.obligation_type,
        o.counterparty_name_snapshot AS counterparty_name,
        pa.allocated_amount::text AS allocated_amount,
        pa.status,
        pa.reversed_at,
        pa.reverse_reason,
        pa.created_at
      FROM payment_allocations pa
      JOIN payments p ON p.id = pa.payment_id
      JOIN financial_obligations o ON o.id = pa.obligation_id
      WHERE pa.obligation_id = ${obligationId}::uuid
      ORDER BY pa.created_at DESC
    `),
  );

  return {
    ...mapObligationRow(rows[0]!, timezone),
    allocations: allocRows.map(mapAllocationRow),
  };
}

export async function createObligationService(
  rawInput: unknown,
  actor: FinanceActorContext,
): Promise<FinancialObligationDto> {
  const parsed = createObligationSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Некорректные данные обязательства');
  }
  const input = parsed.data;
  const amountCents = parseMoneyToCents(input.amountTotal, 'amountTotal');
  if (amountCents <= 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Сумма обязательства должна быть строго больше 0.');
  }

  const createdId = await withTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existing = normalizeSqlRows<{ id: string }>(
        await tx.execute(sql`
          SELECT id FROM financial_obligations WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1
        `),
      );
      if (existing[0]) return existing[0].id;
    }

    const { documentNumber: obligationNumber } = await allocateNextDocumentNumber(tx, 'financial_obligation');
    const amountFormatted = formatCentsToMoney(amountCents);
    const occurredAtIso = new Date(input.occurredAt).toISOString();

    const inserted = normalizeSqlRows<{ id: string }>(
      await tx.execute(sql`
        INSERT INTO financial_obligations (
          obligation_number,
          obligation_type,
          counterparty_type,
          counterparty_id,
          counterparty_name_snapshot,
          source_document_type,
          source_document_id,
          currency,
          amount_total,
          amount_settled,
          occurred_at,
          due_date,
          status,
          source,
          comment,
          idempotency_key,
          created_by_user_id
        ) VALUES (
          ${obligationNumber},
          ${input.obligationType},
          ${input.counterpartyType},
          ${input.counterpartyId ?? null}::uuid,
          ${input.counterpartyNameSnapshot},
          ${input.sourceDocumentType},
          ${input.sourceDocumentId ?? null}::uuid,
          'RUB',
          ${amountFormatted}::numeric,
          0::numeric,
          ${occurredAtIso}::timestamptz,
          ${input.dueDate ?? null}::date,
          'open',
          'erp',
          ${input.comment ?? null},
          ${input.idempotencyKey ?? null},
          ${actor.userId}::uuid
        )
        RETURNING id
      `),
    );

    const id = inserted[0]!.id;

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.obligation.created',
        entityType: 'financial_obligation',
        entityId: id,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          obligationNumber,
          obligationType: input.obligationType,
          counterpartyType: input.counterpartyType,
          counterpartyName: input.counterpartyNameSnapshot,
          amountTotal: amountFormatted,
          dueDate: input.dueDate ?? null,
        },
      },
      tx,
    );

    return id;
  });

  const detail = await getObligationDetailService(createdId);
  return detail;
}

export async function cancelObligationService(
  obligationId: string,
  rawInput: unknown,
  actor: FinanceActorContext,
): Promise<FinancialObligationDto> {
  const parsed = cancelObligationSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Укажите причину отмены обязательства');
  }
  const input = parsed.data;

  await withTransaction(async (tx) => {
    const locked = normalizeSqlRows<{
      id: string;
      obligation_number: string;
      status: FinancialObligationStatus;
      amount_settled: string;
      version: number;
    }>(
      await tx.execute(sql`
        SELECT id, obligation_number, status, amount_settled::text AS amount_settled, version
        FROM financial_obligations
        WHERE id = ${obligationId}::uuid
        FOR UPDATE
      `),
    );

    if (locked.length === 0) {
      throw new AppError(404, 'OBLIGATION_NOT_FOUND', 'Финансовое обязательство не найдено.');
    }

    const row = locked[0]!;
    if (Number(row.version) !== input.expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Обязательство было изменено другим пользователем. Обновите страницу.');
    }
    if (row.status === 'cancelled') {
      throw new AppError(409, 'ALREADY_CANCELLED', 'Обязательство уже отменено.');
    }
    if (parseMoneyToCents(row.amount_settled, 'amount_settled') > 0n) {
      throw new AppError(
        409,
        'OBLIGATION_HAS_ALLOCATIONS',
        'Нельзя отменить обязательство с активными разнесениями платежей. Сначала сторнируйте связанные разнесения.',
      );
    }

    await tx.execute(sql`
      UPDATE financial_obligations
      SET status = 'cancelled',
          cancelled_at = now(),
          cancelled_by_user_id = ${actor.userId}::uuid,
          cancel_reason = ${input.reason},
          version = version + 1,
          updated_at = now()
      WHERE id = ${obligationId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.obligation.cancelled',
        entityType: 'financial_obligation',
        entityId: obligationId,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        oldValues: { status: row.status },
        newValues: { status: 'cancelled', reason: input.reason },
      },
      tx,
    );
  });

  return getObligationDetailService(obligationId);
}

/* -------------------------------------------------------------------------- */
/* Idempotent Sync of Obligations from Posted ERP Documents (3D & 4A)         */
/* Never mutates original docs; strictly ignores CloudShop historical docs.   */
/* -------------------------------------------------------------------------- */

export async function syncObligationsFromPostedDocumentsService(
  rawInput: unknown,
  actor: FinanceActorContext,
): Promise<FinanceSyncResultDto> {
  const parsed = syncFinanceFromDocsSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Некорректные параметры синхронизации');
  }
  const input = parsed.data;
  let createdCount = 0;
  let skippedExistingCount = 0;
  const details: string[] = [];

  await withTransaction(async (tx) => {
    const timezone = await resolveStoreTimezone(tx);
    const bounds = await resolveStoreDateRangeUtcBounds(
      tx,
      timezone,
      input.dateFrom,
      input.dateTo,
    );

    // 1. Stage 3D Posted ERP Purchase Receipts -> supplier_payable
    const prConditions = [
      sql`pr.source = 'erp'`,
      sql`pr.status = 'posted'`,
      sql`COALESCE(pr.supplier_payable_amount, pr.total_amount) > 0`,
    ];
    if (bounds.startUtc) {
      prConditions.push(sql`pr.received_at >= ${bounds.startUtc}::timestamptz`);
    }
    if (bounds.endUtcExclusive) {
      prConditions.push(sql`pr.received_at < ${bounds.endUtcExclusive}::timestamptz`);
    }

    const receipts = normalizeSqlRows<{
      id: string;
      receipt_number: string;
      supplier_id: string | null;
      supplier_name: string | null;
      payable_amount: string;
      received_at: string | Date;
    }>(
      await tx.execute(sql`
        SELECT
          pr.id,
          pr.receipt_number,
          pr.supplier_id,
          sup.name AS supplier_name,
          COALESCE(pr.supplier_payable_amount, pr.total_amount)::text AS payable_amount,
          pr.received_at
        FROM purchase_receipts pr
        LEFT JOIN suppliers sup ON sup.id = pr.supplier_id
        WHERE ${sql.join(prConditions, sql` AND `)}
        ORDER BY pr.received_at DESC
        LIMIT ${input.limit}
      `),
    );

    for (const r of receipts) {
      const exists = normalizeSqlRows<{ id: string }>(
        await tx.execute(sql`
          SELECT id FROM financial_obligations
          WHERE source_document_type = 'purchase_receipt'
            AND source_document_id = ${r.id}::uuid
            AND obligation_type = 'supplier_payable'
            AND status <> 'cancelled'
          LIMIT 1
        `),
      );
      if (exists.length > 0) {
        skippedExistingCount += 1;
        continue;
      }

      const { documentNumber: obligationNumber } = await allocateNextDocumentNumber(tx, 'financial_obligation');
      const amount = formatCentsToMoney(parseMoneyToCents(r.payable_amount, 'payable_amount'));
      await tx.execute(sql`
        INSERT INTO financial_obligations (
          obligation_number, obligation_type, counterparty_type, counterparty_id,
          counterparty_name_snapshot, source_document_type, source_document_id,
          currency, amount_total, amount_settled, occurred_at, status, source,
          comment, created_by_user_id
        ) VALUES (
          ${obligationNumber}, 'supplier_payable', 'supplier', ${r.supplier_id}::uuid,
          ${r.supplier_name ?? 'Поставщик (приёмка)'}, 'purchase_receipt', ${r.id}::uuid,
          'RUB', ${amount}::numeric, 0::numeric, ${new Date(r.received_at).toISOString()}::timestamptz,
          'open', 'erp', ${`Кредиторская задолженность по приёмке ${r.receipt_number}`},
          ${actor.userId}::uuid
        )
      `);
      createdCount += 1;
      details.push(`Создано обязательство ${obligationNumber} по приёмке ${r.receipt_number} (${amount} ₽)`);
    }

    // 2. Stage 3D Third-Party Delivery/Transport Expenses (include_in_supplier_payable = FALSE)
    const tpConditions = [
      sql`pr.source = 'erp'`,
      sql`pr.status = 'posted'`,
      sql`pre.include_in_supplier_payable = FALSE`,
      sql`pre.amount > 0`,
    ];
    if (bounds.startUtc) {
      tpConditions.push(sql`pr.received_at >= ${bounds.startUtc}::timestamptz`);
    }
    if (bounds.endUtcExclusive) {
      tpConditions.push(sql`pr.received_at < ${bounds.endUtcExclusive}::timestamptz`);
    }

    const thirdPartyRows = normalizeSqlRows<{
      receipt_id: string;
      receipt_number: string;
      carrier_supplier_id: string | null;
      carrier_name: string | null;
      amount: string;
      received_at: string | Date;
    }>(
      await tx.execute(sql`
        SELECT
          pr.id AS receipt_id,
          pr.receipt_number,
          pre.carrier_supplier_id,
          COALESCE(sup.name, pre.carrier_name, 'Сторонний перевозчик / подрядчик') AS carrier_name,
          SUM(pre.amount)::text AS amount,
          pr.received_at
        FROM purchase_receipt_expenses pre
        JOIN purchase_receipts pr ON pr.id = pre.receipt_id
        LEFT JOIN suppliers sup ON sup.id = pre.carrier_supplier_id
        WHERE ${sql.join(tpConditions, sql` AND `)}
        GROUP BY pr.id, pr.receipt_number, pre.carrier_supplier_id, sup.name, pre.carrier_name, pr.received_at
        ORDER BY pr.received_at DESC
        LIMIT ${input.limit}
      `),
    );

    for (const tp of thirdPartyRows) {
      const exists = normalizeSqlRows<{ id: string }>(
        await tx.execute(sql`
          SELECT id FROM financial_obligations
          WHERE source_document_type = 'purchase_receipt'
            AND source_document_id = ${tp.receipt_id}::uuid
            AND obligation_type = 'third_party_expense_payable'
            AND status <> 'cancelled'
          LIMIT 1
        `),
      );
      if (exists.length > 0) {
        skippedExistingCount += 1;
        continue;
      }

      const { documentNumber: obligationNumber } = await allocateNextDocumentNumber(tx, 'financial_obligation');
      const amount = formatCentsToMoney(parseMoneyToCents(tp.amount, 'third_party_amount'));
      await tx.execute(sql`
        INSERT INTO financial_obligations (
          obligation_number, obligation_type, counterparty_type, counterparty_id,
          counterparty_name_snapshot, source_document_type, source_document_id,
          currency, amount_total, amount_settled, occurred_at, status, source,
          comment, created_by_user_id
        ) VALUES (
          ${obligationNumber}, 'third_party_expense_payable',
          ${tp.carrier_supplier_id ? 'supplier' : 'other'},
          ${tp.carrier_supplier_id}::uuid,
          ${tp.carrier_name ?? 'Сторонний контрагент'}, 'purchase_receipt', ${tp.receipt_id}::uuid,
          'RUB', ${amount}::numeric, 0::numeric, ${new Date(tp.received_at).toISOString()}::timestamptz,
          'open', 'erp', ${`Доп. расходы стороннему контрагенту по приёмке ${tp.receipt_number}`},
          ${actor.userId}::uuid
        )
      `);
      createdCount += 1;
      details.push(`Создано обязательство ${obligationNumber} (доп. расходы по ${tp.receipt_number}, ${amount} ₽)`);
    }

    // 3. Stage 4A.3 Posted ERP Sales without full POS settlement -> customer_receivable
    const saleConditions = [
      sql`s.source = 'erp'`,
      sql`s.status = 'posted'`,
      sql`s.total_amount > 0`,
    ];
    if (bounds.startUtc) {
      saleConditions.push(sql`s.sold_at >= ${bounds.startUtc}::timestamptz`);
    }
    if (bounds.endUtcExclusive) {
      saleConditions.push(sql`s.sold_at < ${bounds.endUtcExclusive}::timestamptz`);
    }

    const salesRows = normalizeSqlRows<{
      id: string;
      sale_number: string;
      customer_id: string | null;
      customer_name: string | null;
      total_amount: string;
      sold_at: string | Date;
    }>(
      await tx.execute(sql`
        SELECT
          s.id,
          s.sale_number,
          s.customer_id,
          c.full_name AS customer_name,
          s.total_amount::text AS total_amount,
          s.sold_at
        FROM sales s
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE ${sql.join(saleConditions, sql` AND `)}
          AND s.customer_id IS NOT NULL
        ORDER BY s.sold_at DESC
        LIMIT ${input.limit}
      `),
    );

    for (const s of salesRows) {
      const exists = normalizeSqlRows<{ id: string }>(
        await tx.execute(sql`
          SELECT id FROM financial_obligations
          WHERE source_document_type = 'sale'
            AND source_document_id = ${s.id}::uuid
            AND obligation_type = 'customer_receivable'
            AND status <> 'cancelled'
          LIMIT 1
        `),
      );
      if (exists.length > 0) {
        skippedExistingCount += 1;
        continue;
      }

      const { documentNumber: obligationNumber } = await allocateNextDocumentNumber(tx, 'financial_obligation');
      const amount = formatCentsToMoney(parseMoneyToCents(s.total_amount, 'total_amount'));
      await tx.execute(sql`
        INSERT INTO financial_obligations (
          obligation_number, obligation_type, counterparty_type, counterparty_id,
          counterparty_name_snapshot, source_document_type, source_document_id,
          currency, amount_total, amount_settled, occurred_at, status, source,
          comment, created_by_user_id
        ) VALUES (
          ${obligationNumber}, 'customer_receivable', 'customer', ${s.customer_id}::uuid,
          ${s.customer_name ?? 'Покупатель'}, 'sale', ${s.id}::uuid,
          'RUB', ${amount}::numeric, 0::numeric, ${new Date(s.sold_at).toISOString()}::timestamptz,
          'open', 'erp', ${`Дебиторская задолженность по продаже ${s.sale_number}`},
          ${actor.userId}::uuid
        )
      `);
      createdCount += 1;
      details.push(`Создано обязательство ${obligationNumber} по продаже ${s.sale_number} (${amount} ₽)`);
    }

    // 4. Stage 4A.4 Posted ERP Returns -> customer_refund_payable / supplier_refund_receivable
    const returnConditions = [
      sql`r.source = 'erp'`,
      sql`r.status = 'posted'`,
      sql`r.total_amount > 0`,
    ];
    if (bounds.startUtc) {
      returnConditions.push(sql`r.returned_at >= ${bounds.startUtc}::timestamptz`);
    }
    if (bounds.endUtcExclusive) {
      returnConditions.push(sql`r.returned_at < ${bounds.endUtcExclusive}::timestamptz`);
    }

    const returnsRows = normalizeSqlRows<{
      id: string;
      return_number: string;
      return_type: 'customer_return' | 'supplier_return';
      customer_id: string | null;
      customer_name: string | null;
      supplier_id: string | null;
      supplier_name: string | null;
      total_amount: string;
      returned_at: string | Date;
    }>(
      await tx.execute(sql`
        SELECT
          r.id,
          r.return_number,
          r.return_type,
          r.customer_id,
          c.full_name AS customer_name,
          r.supplier_id,
          sup.name AS supplier_name,
          r.total_amount::text AS total_amount,
          r.returned_at
        FROM returns r
        LEFT JOIN customers c ON c.id = r.customer_id
        LEFT JOIN suppliers sup ON sup.id = r.supplier_id
        WHERE ${sql.join(returnConditions, sql` AND `)}
        ORDER BY r.returned_at DESC
        LIMIT ${input.limit}
      `),
    );

    for (const ret of returnsRows) {
      const obligationType: FinancialObligationType =
        ret.return_type === 'customer_return'
          ? 'customer_refund_payable'
          : 'supplier_refund_receivable';
      const counterpartyType: FinancialCounterpartyType =
        ret.return_type === 'customer_return' ? 'customer' : 'supplier';
      const counterpartyId =
        ret.return_type === 'customer_return' ? ret.customer_id : ret.supplier_id;
      const counterpartyName =
        ret.return_type === 'customer_return'
          ? ret.customer_name ?? 'Розничный покупатель (возврат)'
          : ret.supplier_name ?? 'Поставщик (возврат)';

      const exists = normalizeSqlRows<{ id: string }>(
        await tx.execute(sql`
          SELECT id FROM financial_obligations
          WHERE source_document_type = 'return'
            AND source_document_id = ${ret.id}::uuid
            AND obligation_type = ${obligationType}
            AND status <> 'cancelled'
          LIMIT 1
        `),
      );
      if (exists.length > 0) {
        skippedExistingCount += 1;
        continue;
      }

      const { documentNumber: obligationNumber } = await allocateNextDocumentNumber(tx, 'financial_obligation');
      const amount = formatCentsToMoney(parseMoneyToCents(ret.total_amount, 'return_amount'));
      await tx.execute(sql`
        INSERT INTO financial_obligations (
          obligation_number, obligation_type, counterparty_type, counterparty_id,
          counterparty_name_snapshot, source_document_type, source_document_id,
          currency, amount_total, amount_settled, occurred_at, status, source,
          comment, created_by_user_id
        ) VALUES (
          ${obligationNumber}, ${obligationType}, ${counterpartyType}, ${counterpartyId}::uuid,
          ${counterpartyName}, 'return', ${ret.id}::uuid,
          'RUB', ${amount}::numeric, 0::numeric, ${new Date(ret.returned_at).toISOString()}::timestamptz,
          'open', 'erp', ${`Обязательство по возврату ${ret.return_number}`},
          ${actor.userId}::uuid
        )
      `);
      createdCount += 1;
      details.push(`Создано обязательство ${obligationNumber} по возврату ${ret.return_number} (${amount} ₽)`);
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.obligations.synced',
        entityType: 'financial_obligation',
        entityId: null,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          createdCount,
          skippedExistingCount,
          dateFrom: input.dateFrom ?? null,
          dateTo: input.dateTo ?? null,
        },
      },
      tx,
    );
  });

  return {
    createdCount,
    skippedExistingCount,
    details: details.slice(0, 50),
  };
}

/* -------------------------------------------------------------------------- */
/* Management Financial Entries (Append-Only, accounting_scope = 'management')*/
/* -------------------------------------------------------------------------- */

export interface ListFinancialEntriesFilters {
  entryType?: FinancialEntryType;
  valuationStatus?: FinancialValuationStatus;
  source?: 'erp' | 'cloudshop';
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}

export async function listFinancialEntriesService(
  filters: ListFinancialEntriesFilters = {},
): Promise<PaginatedFinanceResponse<FinancialEntryDto>> {
  const page = Math.max(1, Number(filters.page ?? 1));
  const pageSize = Math.min(200, Math.max(1, Number(filters.pageSize ?? 50)));
  const offset = (page - 1) * pageSize;

  const timezone = await resolveStoreTimezone(db);
  const bounds = await resolveStoreDateRangeUtcBounds(
    db,
    timezone,
    filters.dateFrom,
    filters.dateTo,
  );

  const conditions = [sql`fe.accounting_scope = 'management'`];
  if (filters.entryType) {
    conditions.push(sql`fe.entry_type = ${filters.entryType}`);
  }
  if (filters.valuationStatus) {
    conditions.push(sql`fe.valuation_status = ${filters.valuationStatus}`);
  }
  if (filters.source) {
    conditions.push(sql`fe.source = ${filters.source}`);
  }
  if (bounds.startUtc) {
    conditions.push(sql`fe.entry_date >= ${bounds.startUtc}::timestamptz`);
  }
  if (bounds.endUtcExclusive) {
    conditions.push(sql`fe.entry_date < ${bounds.endUtcExclusive}::timestamptz`);
  }

  const whereClause = sql.join(conditions, sql` AND `);

  const countRows = normalizeSqlRows<{ cnt: string }>(
    await db.execute(sql`SELECT COUNT(*)::text AS cnt FROM financial_entries fe WHERE ${whereClause}`),
  );
  const total = Number(countRows[0]?.cnt ?? 0);

  const rows = normalizeSqlRows<EntryRow>(
    await db.execute(sql`
      SELECT
        fe.id,
        fe.entry_date,
        fe.accounting_scope,
        fe.entry_type,
        fe.valuation_status,
        fe.category_id,
        fc.name AS category_name,
        fe.amount::text AS amount,
        fe.currency,
        fe.source_document_type,
        fe.source_document_id,
        fe.source,
        fe.is_reversal,
        fe.reversal_of_entry_id,
        fe.comment,
        fe.meta,
        fe.created_at
      FROM financial_entries fe
      LEFT JOIN financial_categories fc ON fc.id = fe.category_id
      WHERE ${whereClause}
      ORDER BY fe.entry_date DESC, fe.created_at DESC
      LIMIT ${pageSize} OFFSET ${offset}
    `),
  );

  return {
    items: rows.map(mapEntryRow),
    total,
    page,
    pageSize,
  };
}

export async function createManagementEntryService(
  rawInput: unknown,
  actor: FinanceActorContext,
): Promise<FinancialEntryDto> {
  const parsed = createManagementEntrySchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Некорректные данные начисления');
  }
  const input = parsed.data;
  const amountCents = parseMoneyToCents(input.amount, 'amount');
  if (amountCents <= 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Сумма начисления должна быть строго больше 0.');
  }

  const createdRow = await withTransaction(async (tx) => {
    const catCheck = normalizeSqlRows<{ id: string; name: string }>(
      await tx.execute(sql`
        SELECT id, name FROM financial_categories WHERE id = ${input.categoryId}::uuid AND is_active = TRUE LIMIT 1
      `),
    );
    if (catCheck.length === 0) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Финансовая статья не найдена или архивирована.');
    }

    const amountFormatted = formatCentsToMoney(amountCents);
    const entryDateIso = new Date(input.entryDate).toISOString();

    const inserted = normalizeSqlRows<EntryRow>(
      await tx.execute(sql`
        INSERT INTO financial_entries (
          entry_date,
          accounting_scope,
          entry_type,
          valuation_status,
          category_id,
          amount,
          currency,
          source_document_type,
          source_document_id,
          source,
          is_reversal,
          comment,
          meta,
          created_by_user_id
        ) VALUES (
          ${entryDateIso}::timestamptz,
          'management',
          ${input.entryType},
          ${input.valuationStatus},
          ${input.categoryId}::uuid,
          ${amountFormatted}::numeric,
          'RUB',
          'manual',
          gen_random_uuid(),
          'erp',
          FALSE,
          ${input.comment},
          ${JSON.stringify({ idempotencyKey: input.idempotencyKey ?? null })}::jsonb,
          ${actor.userId}::uuid
        )
        RETURNING
          id, entry_date, accounting_scope, entry_type, valuation_status,
          category_id, ${catCheck[0]!.name}::text AS category_name,
          amount::text AS amount, currency, source_document_type, source_document_id,
          source, is_reversal, reversal_of_entry_id, comment, meta, created_at
      `),
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.entry.created',
        entityType: 'financial_entry',
        entityId: inserted[0]!.id,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          accountingScope: 'management',
          entryType: input.entryType,
          valuationStatus: input.valuationStatus,
          amount: amountFormatted,
          categoryId: input.categoryId,
        },
      },
      tx,
    );

    return inserted[0]!;
  });

  return mapEntryRow(createdRow);
}

export async function reverseManagementEntryService(
  entryId: string,
  rawInput: unknown,
  actor: FinanceActorContext,
): Promise<FinancialEntryDto> {
  const parsed = reverseManagementEntrySchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Укажите причину сторнирования');
  }
  const input = parsed.data;

  const reversalRow = await withTransaction(async (tx) => {
    const origRows = normalizeSqlRows<EntryRow>(
      await tx.execute(sql`
        SELECT
          fe.id, fe.entry_date, fe.accounting_scope, fe.entry_type, fe.valuation_status,
          fe.category_id, fc.name AS category_name, fe.amount::text AS amount, fe.currency,
          fe.source_document_type, fe.source_document_id, fe.source, fe.is_reversal,
          fe.reversal_of_entry_id, fe.comment, fe.meta, fe.created_at
        FROM financial_entries fe
        LEFT JOIN financial_categories fc ON fc.id = fe.category_id
        WHERE fe.id = ${entryId}::uuid
      `),
    );

    if (origRows.length === 0) {
      throw new AppError(404, 'ENTRY_NOT_FOUND', 'Управленческая запись не найдена.');
    }
    const orig = origRows[0]!;
    if (orig.is_reversal) {
      throw new AppError(409, 'CANNOT_REVERSE_REVERSAL', 'Нельзя сторнировать уже сторнирующую запись.');
    }

    const alreadyReversed = normalizeSqlRows<{ id: string }>(
      await tx.execute(sql`
        SELECT id FROM financial_entries WHERE reversal_of_entry_id = ${entryId}::uuid LIMIT 1
      `),
    );
    if (alreadyReversed.length > 0) {
      throw new AppError(409, 'ENTRY_ALREADY_REVERSED', 'Эта запись уже была сторнирована.');
    }

    const negatedCents = -parseMoneyToCents(orig.amount, 'amount');
    const negatedFormatted = formatCentsToMoney(negatedCents);

    const inserted = normalizeSqlRows<EntryRow>(
      await tx.execute(sql`
        INSERT INTO financial_entries (
          entry_date,
          accounting_scope,
          entry_type,
          valuation_status,
          category_id,
          amount,
          currency,
          source_document_type,
          source_document_id,
          source,
          is_reversal,
          reversal_of_entry_id,
          comment,
          meta,
          created_by_user_id
        ) VALUES (
          now(),
          'management',
          ${orig.entry_type},
          ${orig.valuation_status},
          ${orig.category_id}::uuid,
          ${negatedFormatted}::numeric,
          ${orig.currency},
          ${orig.source_document_type},
          ${orig.source_document_id}::uuid,
          'erp',
          TRUE,
          ${orig.id}::uuid,
          ${`Сторно записи: ${input.reason}`},
          ${JSON.stringify({ reversedEntryId: orig.id, reason: input.reason })}::jsonb,
          ${actor.userId}::uuid
        )
        RETURNING
          id, entry_date, accounting_scope, entry_type, valuation_status,
          category_id, ${orig.category_name}::text AS category_name,
          amount::text AS amount, currency, source_document_type, source_document_id,
          source, is_reversal, reversal_of_entry_id, comment, meta, created_at
      `),
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.entry.reversed',
        entityType: 'financial_entry',
        entityId: inserted[0]!.id,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: {
          reversalOfEntryId: orig.id,
          entryType: orig.entry_type,
          amount: negatedFormatted,
          reason: input.reason,
        },
      },
      tx,
    );

    return inserted[0]!;
  });

  return mapEntryRow(reversalRow);
}

/* -------------------------------------------------------------------------- */
/* Idempotent Sync of Management Accrual Entries from Posted ERP Sales/Returns*/
/* Preserves NULL unknown FIFO cost — NEVER inserts synthetic 0 COGS!         */
/* -------------------------------------------------------------------------- */

export async function syncManagementEntriesFromPostedDocsService(
  rawInput: unknown,
  actor: FinanceActorContext,
): Promise<FinanceSyncResultDto> {
  const parsed = syncFinanceFromDocsSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Некорректные параметры синхронизации');
  }
  const input = parsed.data;
  let createdCount = 0;
  let skippedExistingCount = 0;
  const details: string[] = [];

  await withTransaction(async (tx) => {
    const timezone = await resolveStoreTimezone(tx);
    const bounds = await resolveStoreDateRangeUtcBounds(
      tx,
      timezone,
      input.dateFrom,
      input.dateTo,
    );

    const revCat = normalizeSqlRows<{ id: string }>(
      await tx.execute(sql`
        SELECT id
        FROM financial_categories
        WHERE code IN ('sales_revenue', 'sales_inflow')
        ORDER BY CASE WHEN code = 'sales_revenue' THEN 0 ELSE 1 END
        LIMIT 1
      `),
    );
    const salesRevCatId = revCat[0]?.id ?? null;

    // 1. Posted ERP sales -> revenue + factual FIFO cogs (if total_cost IS NOT NULL)
    const saleConds = [sql`s.source = 'erp'`, sql`s.status = 'posted'`];
    if (bounds.startUtc) saleConds.push(sql`s.sold_at >= ${bounds.startUtc}::timestamptz`);
    if (bounds.endUtcExclusive) saleConds.push(sql`s.sold_at < ${bounds.endUtcExclusive}::timestamptz`);

    const erpSales = normalizeSqlRows<{
      id: string;
      sale_number: string;
      sold_at: string | Date;
      total_amount: string;
      total_cost: string | null;
      cost_completeness: 'full' | 'partial' | 'missing';
    }>(
      await tx.execute(sql`
        SELECT id, sale_number, sold_at, total_amount::text AS total_amount,
               total_cost::text AS total_cost, cost_completeness
        FROM sales s
        WHERE ${sql.join(saleConds, sql` AND `)}
        ORDER BY s.sold_at DESC
        LIMIT ${input.limit}
      `),
    );

    for (const s of erpSales) {
      const revRes = normalizeSqlRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO financial_entries (
            entry_date, accounting_scope, entry_type, valuation_status,
            category_id, amount, currency, source_document_type, source_document_id,
            source, is_reversal, comment, created_by_user_id
          ) VALUES (
            ${new Date(s.sold_at).toISOString()}::timestamptz,
            'management', 'revenue', 'factual',
            ${salesRevCatId}::uuid, ${formatCentsToMoney(parseMoneyToCents(s.total_amount))}::numeric,
            'RUB', 'sale', ${s.id}::uuid, 'erp', FALSE,
            ${`Управленческая выручка по продаже ${s.sale_number}`},
            ${actor.userId}::uuid
          )
          ON CONFLICT DO NOTHING
          RETURNING id
        `),
      );
      if (revRes.length > 0) {
        createdCount += 1;
        details.push(`Выручка по продаже ${s.sale_number}`);
      } else {
        skippedExistingCount += 1;
      }

      // COGS entry ONLY when total_cost IS NOT NULL (never convert NULL to 0!)
      if (s.total_cost !== null && s.cost_completeness !== 'missing') {
        const valuation: FinancialValuationStatus =
          s.cost_completeness === 'full' ? 'factual' : 'incomplete_cost';
        const cogsRes = normalizeSqlRows<{ id: string }>(
          await tx.execute(sql`
            INSERT INTO financial_entries (
              entry_date, accounting_scope, entry_type, valuation_status,
              category_id, amount, currency, source_document_type, source_document_id,
              source, is_reversal, comment, meta, created_by_user_id
            ) VALUES (
              ${new Date(s.sold_at).toISOString()}::timestamptz,
              'management', 'cogs', ${valuation},
              NULL, ${formatCentsToMoney(parseMoneyToCents(s.total_cost))}::numeric,
              'RUB', 'sale', ${s.id}::uuid, 'erp', FALSE,
              ${`FIFO-себестоимость по продаже ${s.sale_number}`},
              ${JSON.stringify({ costCompleteness: s.cost_completeness })}::jsonb,
              ${actor.userId}::uuid
            )
            ON CONFLICT DO NOTHING
            RETURNING id
          `),
        );
        if (cogsRes.length > 0) {
          createdCount += 1;
        } else {
          skippedExistingCount += 1;
        }
      }
    }

    // 2. Posted ERP customer returns -> refund_adjustment + cogs_refund (if total_cost IS NOT NULL)
    const retConds = [
      sql`r.source = 'erp'`,
      sql`r.status = 'posted'`,
      sql`r.return_type = 'customer_return'`,
    ];
    if (bounds.startUtc) retConds.push(sql`r.returned_at >= ${bounds.startUtc}::timestamptz`);
    if (bounds.endUtcExclusive) retConds.push(sql`r.returned_at < ${bounds.endUtcExclusive}::timestamptz`);

    const erpReturns = normalizeSqlRows<{
      id: string;
      return_number: string;
      returned_at: string | Date;
      total_amount: string;
      total_cost: string | null;
      cost_completeness: 'full' | 'partial' | 'missing';
    }>(
      await tx.execute(sql`
        SELECT id, return_number, returned_at, total_amount::text AS total_amount,
               total_cost::text AS total_cost, cost_completeness
        FROM returns r
        WHERE ${sql.join(retConds, sql` AND `)}
        ORDER BY r.returned_at DESC
        LIMIT ${input.limit}
      `),
    );

    for (const r of erpReturns) {
      const refRes = normalizeSqlRows<{ id: string }>(
        await tx.execute(sql`
          INSERT INTO financial_entries (
            entry_date, accounting_scope, entry_type, valuation_status,
            category_id, amount, currency, source_document_type, source_document_id,
            source, is_reversal, comment, created_by_user_id
          ) VALUES (
            ${new Date(r.returned_at).toISOString()}::timestamptz,
            'management', 'refund_adjustment', 'factual',
            NULL, ${formatCentsToMoney(parseMoneyToCents(r.total_amount))}::numeric,
            'RUB', 'return', ${r.id}::uuid, 'erp', FALSE,
            ${`Корректировка выручки по возврату ${r.return_number}`},
            ${actor.userId}::uuid
          )
          ON CONFLICT DO NOTHING
          RETURNING id
        `),
      );
      if (refRes.length > 0) {
        createdCount += 1;
        details.push(`Корректировка по возврату ${r.return_number}`);
      } else {
        skippedExistingCount += 1;
      }

      if (r.total_cost !== null && r.cost_completeness !== 'missing') {
        const valuation: FinancialValuationStatus =
          r.cost_completeness === 'full' ? 'factual' : 'incomplete_cost';
        const cogsRef = normalizeSqlRows<{ id: string }>(
          await tx.execute(sql`
            INSERT INTO financial_entries (
              entry_date, accounting_scope, entry_type, valuation_status,
              category_id, amount, currency, source_document_type, source_document_id,
              source, is_reversal, comment, created_by_user_id
            ) VALUES (
              ${new Date(r.returned_at).toISOString()}::timestamptz,
              'management', 'cogs_refund', ${valuation},
              NULL, ${formatCentsToMoney(parseMoneyToCents(r.total_cost))}::numeric,
              'RUB', 'return', ${r.id}::uuid, 'erp', FALSE,
              ${`Восстановление себестоимости по возврату ${r.return_number}`},
              ${actor.userId}::uuid
            )
            ON CONFLICT DO NOTHING
            RETURNING id
          `),
        );
        if (cogsRef.length > 0) {
          createdCount += 1;
        } else {
          skippedExistingCount += 1;
        }
      }
    }

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        action: 'finance.entries.synced',
        entityType: 'financial_entry',
        entityId: null,
        result: 'success',
        source: actor.auditSource,
        requestId: actor.requestId ?? null,
        newValues: { createdCount, skippedExistingCount },
      },
      tx,
    );
  });

  return {
    createdCount,
    skippedExistingCount,
    details: details.slice(0, 50),
  };
}
