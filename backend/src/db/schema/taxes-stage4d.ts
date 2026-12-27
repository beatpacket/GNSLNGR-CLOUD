import { desc, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { fiscalReceipts } from './pos.ts';
import {
  taxActivityTypes,
  taxPatents,
  taxpayerProfiles,
  taxRegimes,
  taxRegimeVersions,
  taxVatProfiles,
} from './taxes.ts';

/**
 * Stage 4D.1 — 7 Contour N.2 tables (Tax Periods, Append-Only Tax Events,
 * Versioned Calculation Runs, Tax Registers & Entries, Reconciliations,
 * and Separate Non-KKT NPD Journal under 422-FZ / BR-110).
 * Matches migration 0019_stage4d1_tax_registers_reconciliations.sql 1:1.
 */

export const taxPeriods = pgTable(
  'tax_periods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    periodType: text('period_type').notNull(),
    periodCode: text('period_code').notNull(),
    dateFrom: date('date_from', { mode: 'string' }).notNull(),
    dateTo: date('date_to', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('open'),
    lockedByUserId: uuid('locked_by_user_id').references(() => users.id),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    reopenReason: text('reopen_reason'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_tax_periods_profile_type_code').on(
      table.taxpayerProfileId,
      table.periodType,
      table.periodCode,
    ),
    check(
      'chk_tax_periods_type',
      sql`${table.periodType} IN ('month', 'quarter', 'half_year', 'nine_months', 'year')`,
    ),
    check('chk_tax_periods_code_nonempty', sql`length(trim(${table.periodCode})) > 0`),
    check('chk_tax_periods_dates', sql`${table.dateTo} >= ${table.dateFrom}`),
    check('chk_tax_periods_status', sql`${table.status} IN ('open', 'closed', 'locked')`),
    index('idx_tax_periods_profile_dates').on(
      table.taxpayerProfileId,
      desc(table.dateFrom),
      desc(table.dateTo),
    ),
  ],
);

export const npdIncomeReceipts = pgTable(
  'npd_income_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    sourceDocumentType: text('source_document_type').notNull(),
    sourceDocumentId: uuid('source_document_id').notNull(),
    counterpartyType: text('counterparty_type').notNull(),
    operationAmount: numeric('operation_amount', { precision: 14, scale: 2 }).notNull(),
    paymentDate: date('payment_date', { mode: 'string' }).notNull(),
    appliedRatePct: numeric('applied_rate_pct', { precision: 5, scale: 2 }).notNull(),
    status: text('status').notNull().default('pending_manual_registration'),
    externalReceiptUuid: text('external_receipt_uuid'),
    registeredAt: timestamp('registered_at', { withTimezone: true }),
    cancelledReason: text('cancelled_reason'),
    note: text('note'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_npd_income_receipts_doc_type', sql`${table.sourceDocumentType} IN ('sale', 'return')`),
    check(
      'chk_npd_income_receipts_counterparty',
      sql`${table.counterpartyType} IN ('individual', 'legal_entity', 'ip')`,
    ),
    check('chk_npd_income_receipts_amount_pos', sql`${table.operationAmount} > 0`),
    check('chk_npd_income_receipts_rate', sql`${table.appliedRatePct} IN (4.00, 6.00)`),
    check(
      'chk_npd_income_receipts_status',
      sql`${table.status} IN ('pending_manual_registration', 'registered_externally', 'cancelled_externally', 'blocked_resale')`,
    ),
    uniqueIndex('uq_npd_income_receipts_source_active')
      .on(table.sourceDocumentType, table.sourceDocumentId)
      .where(sql`${table.status} <> 'cancelled_externally'`),
    index('idx_npd_income_receipts_profile_payment_date').on(
      table.taxpayerProfileId,
      desc(table.paymentDate),
      table.status,
    ),
  ],
);

export const taxEvents = pgTable(
  'tax_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    eventType: text('event_type').notNull(),
    operationDate: timestamp('operation_date', { withTimezone: true }).notNull(),
    paymentDate: timestamp('payment_date', { withTimezone: true }),
    recognitionDate: date('recognition_date', { mode: 'string' }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    vatAmount: numeric('vat_amount', { precision: 14, scale: 2 }),
    taxRegimeId: uuid('tax_regime_id')
      .notNull()
      .references(() => taxRegimes.id, { onDelete: 'restrict' }),
    taxRegimeVersionId: uuid('tax_regime_version_id')
      .notNull()
      .references(() => taxRegimeVersions.id, { onDelete: 'restrict' }),
    taxVatProfileId: uuid('tax_vat_profile_id').references(() => taxVatProfiles.id, {
      onDelete: 'restrict',
    }),
    patentId: uuid('patent_id').references(() => taxPatents.id, { onDelete: 'restrict' }),
    activityTypeId: uuid('activity_type_id').references(() => taxActivityTypes.id, {
      onDelete: 'restrict',
    }),
    sourceDocumentType: text('source_document_type').notNull(),
    sourceDocumentId: uuid('source_document_id').notNull(),
    sourceLineId: uuid('source_line_id'),
    fiscalReceiptId: uuid('fiscal_receipt_id').references(() => fiscalReceipts.id, {
      onDelete: 'restrict',
    }),
    npdIncomeReceiptId: uuid('npd_income_receipt_id').references(() => npdIncomeReceipts.id, {
      onDelete: 'restrict',
    }),
    ruleResolutionSnapshot: jsonb('rule_resolution_snapshot')
      .notNull()
      .default(sql`'{}'::jsonb`),
    isReversal: boolean('is_reversal').notNull().default(false),
    reversalOfEventId: uuid('reversal_of_event_id').references((): AnyPgColumn => taxEvents.id, {
      onDelete: 'restrict',
    }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    sourceOrigin: text('source_origin').notNull().default('erp'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_tax_events_type',
      sql`${table.eventType} IN ('income', 'income_reversal', 'prepayment_income', 'expense_goods_resale', 'expense_other', 'expense_acquiring_fee', 'expense_reversal', 'non_deductible_writeoff', 'patent_event')`,
    ),
    check('chk_tax_events_origin', sql`${table.sourceOrigin} IN ('erp', 'manual_adjustment')`),
    check(
      'chk_tax_events_fiscal_or_npd_exclusive',
      sql`NOT (${table.fiscalReceiptId} IS NOT NULL AND ${table.npdIncomeReceiptId} IS NOT NULL)`,
    ),
    index('idx_tax_events_profile_recognition_regime').on(
      table.taxpayerProfileId,
      table.recognitionDate,
      table.taxRegimeId,
    ),
    index('idx_tax_events_source_doc').on(table.sourceDocumentType, table.sourceDocumentId),
  ],
);

export const taxCalculationRuns = pgTable(
  'tax_calculation_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    taxPeriodId: uuid('tax_period_id')
      .notNull()
      .references(() => taxPeriods.id, { onDelete: 'restrict' }),
    runKind: text('run_kind').notNull().default('regular'),
    status: text('status').notNull().default('completed'),
    isCurrent: boolean('is_current').notNull().default(false),
    supersedesRunId: uuid('supersedes_run_id').references(
      (): AnyPgColumn => taxCalculationRuns.id,
      { onDelete: 'restrict' },
    ),
    inputWatermarkAt: timestamp('input_watermark_at', { withTimezone: true }).notNull(),
    summaryJson: jsonb('summary_json'),
    reason: text('reason'),
    triggeredByUserId: uuid('triggered_by_user_id').references(() => users.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    errorMessage: text('error_message'),
  },
  (table) => [
    check(
      'chk_tax_calculation_runs_kind',
      sql`${table.runKind} IN ('regular', 'recalculation', 'correction', 'patent_loss_recalc')`,
    ),
    check(
      'chk_tax_calculation_runs_status',
      sql`${table.status} IN ('queued', 'running', 'completed', 'failed')`,
    ),
    uniqueIndex('uq_tax_calculation_runs_current_per_period')
      .on(table.taxPeriodId)
      .where(sql`${table.isCurrent} = TRUE`),
    index('idx_tax_calculation_runs_period_started').on(table.taxPeriodId, desc(table.startedAt)),
  ],
);

export const taxRegisters = pgTable(
  'tax_registers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxPeriodId: uuid('tax_period_id')
      .notNull()
      .references(() => taxPeriods.id, { onDelete: 'restrict' }),
    calculationRunId: uuid('calculation_run_id')
      .notNull()
      .references(() => taxCalculationRuns.id, { onDelete: 'restrict' }),
    registerType: text('register_type').notNull(),
    taxRegimeId: uuid('tax_regime_id').references(() => taxRegimes.id, { onDelete: 'restrict' }),
    totalsJson: jsonb('totals_json')
      .notNull()
      .default(sql`'{}'::jsonb`),
    formatVersion: text('format_version').notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_tax_registers_type',
      sql`${table.registerType} IN ('kudir_usn', 'kud_psn', 'separate_accounting', 'resale_pending_expenses', 'kudir_osno_v2', 'kudir_eshn_v2', 'vat_sales_book_v2', 'vat_purchases_book_v2')`,
    ),
    index('idx_tax_registers_period_type_run').on(
      table.taxPeriodId,
      table.registerType,
      table.calculationRunId,
    ),
  ],
);

export const taxRegisterEntries = pgTable(
  'tax_register_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxRegisterId: uuid('tax_register_id')
      .notNull()
      .references(() => taxRegisters.id, { onDelete: 'restrict' }),
    taxEventId: uuid('tax_event_id').references(() => taxEvents.id, { onDelete: 'restrict' }),
    entrySeq: integer('entry_seq').notNull(),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    docBasisText: text('doc_basis_text').notNull(),
    description: text('description').notNull(),
    incomeAmount: numeric('income_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    expenseAmount: numeric('expense_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    pendingExpenseAmount: numeric('pending_expense_amount', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),
    allocationSharePct: numeric('allocation_share_pct', { precision: 7, scale: 4 }),
    deductibilityStatus: text('deductibility_status').notNull(),
    metaJson: jsonb('meta_json'),
  },
  (table) => [
    unique('uq_tax_register_entries_register_seq').on(table.taxRegisterId, table.entrySeq),
    check('chk_tax_register_entries_seq_pos', sql`${table.entrySeq} >= 1`),
    check(
      'chk_tax_register_entries_deductibility',
      sql`${table.deductibilityStatus} IN ('deductible', 'non_deductible', 'pending', 'allocated')`,
    ),
    index('idx_tax_register_entries_register_date').on(table.taxRegisterId, table.entryDate),
  ],
);

export const taxReconciliations = pgTable(
  'tax_reconciliations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxPeriodId: uuid('tax_period_id')
      .notNull()
      .references(() => taxPeriods.id, { onDelete: 'restrict' }),
    reconciliationType: text('reconciliation_type').notNull(),
    status: text('status').notNull(),
    expectedAmount: numeric('expected_amount', { precision: 14, scale: 2 }),
    actualAmount: numeric('actual_amount', { precision: 14, scale: 2 }),
    diffAmount: numeric('diff_amount', { precision: 14, scale: 2 }),
    detailsJson: jsonb('details_json'),
    resolvedByUserId: uuid('resolved_by_user_id').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_tax_reconciliations_type',
      sql`${table.reconciliationType} IN ('erp_vs_kkt_ofd', 'erp_vs_bank', 'income_limits', 'patent_threshold', 'separate_accounting_shares', 'unknown_fiscal_outcomes')`,
    ),
    check(
      'chk_tax_reconciliations_status',
      sql`${table.status} IN ('matched', 'warning', 'discrepancy', 'resolved')`,
    ),
    index('idx_tax_reconciliations_period_status_type').on(
      table.taxPeriodId,
      table.status,
      table.reconciliationType,
    ),
  ],
);
