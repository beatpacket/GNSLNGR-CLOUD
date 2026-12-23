import { desc, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { cashRegisters, cashShifts, posPaymentTransactions } from './pos.ts';

/* ============================================================================
 * Stage 4C — Contour Ж: Financial Management (Strictly Management Accounting)
 * Matches migration 0017_stage4c_financial_management.sql 1:1.
 * accounting_scope = 'management' ALWAYS (no tax registers / КУДиР / РСБУ).
 * ============================================================================ */

export const financialAccounts = pgTable(
  'financial_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    accountType: text('account_type').notNull(),
    currency: char('currency', { length: 3 }).notNull().default('RUB'),
    openingBalance: numeric('opening_balance', { precision: 14, scale: 2 }).notNull().default('0'),
    openingBalanceDate: date('opening_balance_date', { mode: 'string' }),
    openingBalanceConfirmed: boolean('opening_balance_confirmed').notNull().default(false),
    currentBalance: numeric('current_balance', { precision: 14, scale: 2 }).notNull().default('0'),
    linkedCashRegisterId: uuid('linked_cash_register_id').references(() => cashRegisters.id, {
      onDelete: 'restrict',
    }),
    bankName: text('bank_name'),
    accountNumberLast4: text('account_number_last4'),
    acquiringFeeRatePct: numeric('acquiring_fee_rate_pct', { precision: 5, scale: 2 }),
    acquiringFeeFixed: numeric('acquiring_fee_fixed', { precision: 14, scale: 2 }),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_financial_accounts_type',
      sql`${table.accountType} IN ('cash_register', 'bank_account', 'acquiring_transit', 'other')`,
    ),
    check('chk_financial_accounts_version_pos', sql`${table.version} >= 1`),
    index('idx_financial_accounts_active_type').on(table.isActive, table.accountType, table.name),
    uniqueIndex('uq_financial_accounts_linked_cash_register')
      .on(table.linkedCashRegisterId)
      .where(sql`${table.linkedCashRegisterId} IS NOT NULL AND ${table.isActive} = TRUE`),
  ],
);

export const financialCategories = pgTable(
  'financial_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    parentId: uuid('parent_id').references((): AnyPgColumn => financialCategories.id, {
      onDelete: 'restrict',
    }),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    categoryGroup: text('category_group').notNull(),
    isOperating: boolean('is_operating').notNull().default(true),
    isSystem: boolean('is_system').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_financial_categories_kind', sql`${table.kind} IN ('income', 'expense')`),
    check(
      'chk_financial_categories_group',
      sql`${table.categoryGroup} IN ('operating_income', 'operating_expense', 'acquiring_fee', 'other_income', 'other_expense', 'settlement')`,
    ),
    index('idx_financial_categories_kind_active').on(table.kind, table.isActive, table.name),
  ],
);

export const financialObligations = pgTable(
  'financial_obligations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    obligationNumber: text('obligation_number').notNull().unique(),
    obligationType: text('obligation_type').notNull(),
    counterpartyType: text('counterparty_type').notNull(),
    counterpartyId: uuid('counterparty_id'),
    counterpartyNameSnapshot: text('counterparty_name_snapshot'),
    sourceDocumentType: text('source_document_type').notNull(),
    sourceDocumentId: uuid('source_document_id'),
    currency: char('currency', { length: 3 }).notNull().default('RUB'),
    amountTotal: numeric('amount_total', { precision: 14, scale: 2 }).notNull(),
    amountSettled: numeric('amount_settled', { precision: 14, scale: 2 }).notNull().default('0'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    status: text('status').notNull().default('open'),
    source: text('source').notNull().default('erp'),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    comment: text('comment'),
    idempotencyKey: text('idempotency_key').unique(),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
    cancelReason: text('cancel_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_financial_obligations_type',
      sql`${table.obligationType} IN ('supplier_payable', 'third_party_expense_payable', 'customer_receivable', 'customer_prepayment', 'customer_refund_payable', 'supplier_refund_receivable')`,
    ),
    check('chk_financial_obligations_amount_total_pos', sql`${table.amountTotal} > 0`),
    check(
      'chk_financial_obligations_amount_settled_bounds',
      sql`${table.amountSettled} >= 0 AND ${table.amountSettled} <= ${table.amountTotal}`,
    ),
    uniqueIndex('uq_financial_obligations_source_doc_type_active')
      .on(table.sourceDocumentType, table.sourceDocumentId, table.obligationType)
      .where(sql`${table.sourceDocumentId} IS NOT NULL AND ${table.status} <> 'cancelled'`),
    index('idx_financial_obligations_counterparty_status').on(
      table.counterpartyType,
      table.counterpartyId,
      table.status,
    ),
    index('idx_financial_obligations_occurred_desc').on(desc(table.occurredAt), table.status),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    paymentNumber: text('payment_number').notNull().unique(),
    direction: text('direction').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => financialAccounts.id, { onDelete: 'restrict' }),
    toAccountId: uuid('to_account_id').references(() => financialAccounts.id, {
      onDelete: 'restrict',
    }),
    paymentMethod: text('payment_method').notNull(),
    currency: char('currency', { length: 3 }).notNull().default('RUB'),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    grossAmount: numeric('gross_amount', { precision: 14, scale: 2 }),
    acquiringFeeAmount: numeric('acquiring_fee_amount', { precision: 14, scale: 2 }),
    acquiringFeeStatus: text('acquiring_fee_status').notNull().default('not_applicable'),
    acquiringFeeRatePct: numeric('acquiring_fee_rate_pct', { precision: 5, scale: 2 }),
    acquiringDiscrepancyAmount: numeric('acquiring_discrepancy_amount', {
      precision: 14,
      scale: 2,
    }),
    posPaymentTransactionId: uuid('pos_payment_transaction_id').references(
      () => posPaymentTransactions.id,
      { onDelete: 'restrict' },
    ),
    cashShiftId: uuid('cash_shift_id').references(() => cashShifts.id, { onDelete: 'restrict' }),
    paymentDate: timestamp('payment_date', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('draft'),
    counterpartyType: text('counterparty_type'),
    counterpartyId: uuid('counterparty_id'),
    counterpartyNameSnapshot: text('counterparty_name_snapshot'),
    categoryId: uuid('category_id').references(() => financialCategories.id, {
      onDelete: 'restrict',
    }),
    purpose: text('purpose'),
    sourceDocumentType: text('source_document_type'),
    sourceDocumentId: uuid('source_document_id'),
    idempotencyKey: text('idempotency_key').unique(),
    comment: text('comment'),
    source: text('source').notNull().default('erp'),
    externalId: text('external_id'),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    reversalOfPaymentId: uuid('reversal_of_payment_id').references((): AnyPgColumn => payments.id, {
      onDelete: 'restrict',
    }),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_payments_direction',
      sql`${table.direction} IN ('inflow', 'outflow', 'internal_transfer')`,
    ),
    check('chk_payments_amount_pos', sql`${table.amount} > 0`),
    uniqueIndex('uq_payments_source_external_id')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    uniqueIndex('uq_payments_pos_tx_active')
      .on(table.posPaymentTransactionId)
      .where(sql`${table.posPaymentTransactionId} IS NOT NULL AND ${table.status} <> 'cancelled'`),
    index('idx_payments_account_date_desc').on(table.accountId, desc(table.paymentDate)),
    index('idx_payments_date_direction_status').on(
      desc(table.paymentDate),
      table.direction,
      table.status,
    ),
  ],
);

export const paymentAllocations = pgTable(
  'payment_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    obligationId: uuid('obligation_id')
      .notNull()
      .references(() => financialObligations.id, { onDelete: 'restrict' }),
    allocatedAmount: numeric('allocated_amount', { precision: 14, scale: 2 }).notNull(),
    status: text('status').notNull().default('active'),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    reversedByUserId: uuid('reversed_by_user_id').references(() => users.id),
    reverseReason: text('reverse_reason'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_payment_allocations_amount_pos', sql`${table.allocatedAmount} > 0`),
    check('chk_payment_allocations_status', sql`${table.status} IN ('active', 'reversed')`),
    uniqueIndex('uq_payment_allocations_active_pair')
      .on(table.paymentId, table.obligationId)
      .where(sql`${table.status} = 'active'`),
    index('idx_payment_allocations_obligation').on(table.obligationId, table.status),
    index('idx_payment_allocations_payment').on(table.paymentId, table.status),
  ],
);

export const financialEntries = pgTable(
  'financial_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    entryDate: timestamp('entry_date', { withTimezone: true }).notNull(),
    accountingScope: text('accounting_scope').notNull().default('management'),
    entryType: text('entry_type').notNull(),
    valuationStatus: text('valuation_status').notNull().default('factual'),
    categoryId: uuid('category_id').references(() => financialCategories.id, {
      onDelete: 'restrict',
    }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('RUB'),
    sourceDocumentType: text('source_document_type').notNull(),
    sourceDocumentId: uuid('source_document_id').notNull(),
    source: text('source').notNull().default('erp'),
    isReversal: boolean('is_reversal').notNull().default(false),
    reversalOfEntryId: uuid('reversal_of_entry_id').references(
      (): AnyPgColumn => financialEntries.id,
      { onDelete: 'restrict' },
    ),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    meta: jsonb('meta'),
    comment: text('comment'),
    idempotencyKey: text('idempotency_key').unique(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_financial_entries_scope_management', sql`${table.accountingScope} = 'management'`),
    uniqueIndex('uq_financial_entries_source_doc_type_non_reversal')
      .on(table.sourceDocumentType, table.sourceDocumentId, table.entryType)
      .where(sql`${table.isReversal} = FALSE AND ${table.sourceDocumentType} <> 'manual'`),
    index('idx_financial_entries_scope_date_type').on(
      table.accountingScope,
      desc(table.entryDate),
      table.entryType,
    ),
    index('idx_financial_entries_source_doc').on(table.sourceDocumentType, table.sourceDocumentId),
  ],
);
