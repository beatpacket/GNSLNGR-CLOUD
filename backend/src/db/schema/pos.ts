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
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { warehouses } from './inventory.ts';
import { preFiscalValidationLogs } from './taxes.ts';

/* ============================================================================
 * Stage 4B — Contour M: POS, KKT Registrations, Cash Shifts,
 * Fiscal Receipts, Transactional Outbox (fiscal_attempts), and Fiscal Jobs
 * Matches migration 0016_stage4b_pos_kkt_fiscalization.sql 1:1.
 * ============================================================================ */

export const cashRegisters = pgTable(
  'cash_registers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    locationAddress: text('location_address'),
    defaultCashAccountId: uuid('default_cash_account_id'),
    hardwareProfile: jsonb('hardware_profile'),
    fiscalDeviceMeta: jsonb('fiscal_device_meta'),
    isActive: boolean('is_active').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_cash_registers_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('chk_cash_registers_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check('chk_cash_registers_version_pos', sql`${table.version} >= 1`),
    index('idx_cash_registers_warehouse_active').on(table.warehouseId, table.isActive),
  ],
);

export const kktRegistrations = pgTable(
  'kkt_registrations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cashRegisterId: uuid('cash_register_id')
      .notNull()
      .references(() => cashRegisters.id, { onDelete: 'restrict' }),
    rnm: text('rnm').notNull(),
    serialNumber: text('serial_number').notNull(),
    fnSerial: text('fn_serial').notNull(),
    vendorName: text('vendor_name').notNull(),
    modelName: text('model_name').notNull(),
    adapterType: text('adapter_type').notNull().default('unconfigured'),
    connectionMode: text('connection_mode').notNull().default('unconfigured'),
    connectionConfigJson: jsonb('connection_config_json').notNull().default({}),
    ffdVersion: text('ffd_version').notNull(),
    firmwareVersion: text('firmware_version'),
    registeredSnoMask1062: smallint('registered_sno_mask_1062').notNull(),
    supportsVat22: boolean('supports_vat_22').notNull().default(false),
    supportsAusnBits: boolean('supports_ausn_bits').notNull().default(false),
    supportsMarking: boolean('supports_marking').notNull().default(false),
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    validTo: date('valid_to', { mode: 'string' }),
    status: text('status').notNull().default('unverified'),
    lastHealthCheckAt: timestamp('last_health_check_at', { withTimezone: true }),
    lastHealthStatus: text('last_health_status').notNull().default('unknown'),
    lastHealthMessage: text('last_health_message'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedByUserId: uuid('verified_by_user_id').references(() => users.id),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_kkt_registrations_ffd_version', sql`${table.ffdVersion} IN ('1.05', '1.1', '1.2')`),
    check(
      'chk_kkt_registrations_sno_mask_bounds',
      sql`${table.registeredSnoMask1062} >= 0 AND ${table.registeredSnoMask1062} <= 255`,
    ),
    check(
      'chk_kkt_registrations_dates',
      sql`${table.validTo} IS NULL OR ${table.validTo} >= ${table.validFrom}`,
    ),
    check(
      'chk_kkt_registrations_status',
      sql`${table.status} IN ('active', 're_registration_required', 'expired', 'suspended', 'unverified')`,
    ),
    uniqueIndex('uq_kkt_registrations_single_active_per_register')
      .on(table.cashRegisterId)
      .where(sql`${table.status} = 'active'`),
    index('idx_kkt_registrations_register_status').on(
      table.cashRegisterId,
      table.status,
      desc(table.validFrom),
    ),
  ],
);

export const cashShifts = pgTable(
  'cash_shifts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cashRegisterId: uuid('cash_register_id')
      .notNull()
      .references(() => cashRegisters.id, { onDelete: 'restrict' }),
    kktRegistrationId: uuid('kkt_registration_id').references(() => kktRegistrations.id, {
      onDelete: 'restrict',
    }),
    shiftNumber: integer('shift_number').notNull(),
    kktShiftNumber: integer('kkt_shift_number'),
    kktShiftState: text('kkt_shift_state').notNull().default('not_verified'),
    openedByUserId: uuid('opened_by_user_id')
      .notNull()
      .references(() => users.id),
    closedByUserId: uuid('closed_by_user_id').references(() => users.id),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    maxDurationHours: smallint('max_duration_hours').notNull().default(24),
    openingCash: numeric('opening_cash', { precision: 14, scale: 2 }).notNull().default('0'),
    expectedCash: numeric('expected_cash', { precision: 14, scale: 2 }),
    actualCash: numeric('actual_cash', { precision: 14, scale: 2 }),
    cashDiff: numeric('cash_diff', { precision: 14, scale: 2 }),
    kktReportJson: jsonb('kkt_report_json'),
    reconciliationStatus: text('reconciliation_status').notNull().default('not_reconciled'),
    status: text('status').notNull().default('open'),
    closingNote: text('closing_note'),
    idempotencyKey: text('idempotency_key').unique(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_cash_shifts_status', sql`${table.status} IN ('open', 'closed')`),
    uniqueIndex('uq_cash_shifts_single_open_per_register')
      .on(table.cashRegisterId)
      .where(sql`${table.status} = 'open'`),
    uniqueIndex('uq_cash_shifts_register_number').on(table.cashRegisterId, table.shiftNumber),
    index('idx_cash_shifts_opened_desc').on(table.cashRegisterId, desc(table.openedAt)),
  ],
);

export const cashShiftOperations = pgTable(
  'cash_shift_operations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cashShiftId: uuid('cash_shift_id')
      .notNull()
      .references(() => cashShifts.id, { onDelete: 'restrict' }),
    operationType: text('operation_type').notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    paymentId: uuid('payment_id'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_cash_shift_ops_type', sql`${table.operationType} IN ('cash_in', 'cash_out')`),
    check('chk_cash_shift_ops_amount_pos', sql`${table.amount} > 0`),
    index('idx_cash_shift_ops_shift_created').on(table.cashShiftId, desc(table.createdAt)),
  ],
);

export const posPaymentTransactions = pgTable(
  'pos_payment_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cashShiftId: uuid('cash_shift_id')
      .notNull()
      .references(() => cashShifts.id, { onDelete: 'restrict' }),
    documentType: text('document_type').notNull(),
    documentId: uuid('document_id').notNull(),
    paymentMethod: text('payment_method').notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    status: text('status').notNull().default('confirmed'),
    terminalProvider: text('terminal_provider'),
    externalTxId: text('external_tx_id'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    meta: jsonb('meta'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_pos_payment_doc_type', sql`${table.documentType} IN ('sale', 'return')`),
    check('chk_pos_payment_method', sql`${table.paymentMethod} IN ('cash', 'card', 'sbp')`),
    check('chk_pos_payment_amount_pos', sql`${table.amount} > 0`),
    index('idx_pos_payments_doc').on(table.documentType, table.documentId),
    index('idx_pos_payments_shift').on(table.cashShiftId, desc(table.createdAt)),
  ],
);

export const fiscalReceipts = pgTable(
  'fiscal_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentType: text('document_type').notNull(),
    documentId: uuid('document_id').notNull(),
    originalFiscalReceiptId: uuid('original_fiscal_receipt_id').references(
      (): AnyPgColumn => fiscalReceipts.id,
      { onDelete: 'restrict' },
    ),
    cashShiftId: uuid('cash_shift_id').references(() => cashShifts.id, { onDelete: 'restrict' }),
    kktRegistrationId: uuid('kkt_registration_id').references(() => kktRegistrations.id, {
      onDelete: 'restrict',
    }),
    preFiscalValidationLogId: uuid('pre_fiscal_validation_log_id').references(
      () => preFiscalValidationLogs.id,
      { onDelete: 'restrict' },
    ),
    receiptKind: text('receipt_kind').notNull(),
    fiscalStatus: text('fiscal_status').notNull(),
    correctionBasisJson: jsonb('correction_basis_json'),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(),
    fnNumber: text('fn_number'),
    fdNumber: text('fd_number'),
    fpdCode: text('fpd_code'),
    ofdUrl: text('ofd_url'),
    fiscalDocumentDatetime: timestamp('fiscal_document_datetime', { withTimezone: true }),
    taxSnapshotJson: jsonb('tax_snapshot_json'),
    idempotencyKey: text('idempotency_key').unique(),
    fiscalizedAt: timestamp('fiscalized_at', { withTimezone: true }),
    rawResponse: jsonb('raw_response'),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_fiscal_receipts_doc_type', sql`${table.documentType} IN ('sale', 'return')`),
    check(
      'chk_fiscal_receipts_kind',
      sql`${table.receiptKind} IN ('sell', 'sell_refund', 'non_fiscal_slip', 'correction')`,
    ),
    uniqueIndex('uq_fiscal_receipts_active_doc_kind')
      .on(table.documentType, table.documentId, table.receiptKind)
      .where(
        sql`${table.fiscalStatus} IN ('pending', 'processing', 'unknown_outcome', 'requires_reconciliation', 'fiscalized')`,
      ),
    index('idx_fiscal_receipts_doc').on(table.documentType, table.documentId, desc(table.createdAt)),
    index('idx_fiscal_receipts_status').on(table.fiscalStatus, desc(table.createdAt)),
  ],
);

export const fiscalAttempts = pgTable(
  'fiscal_attempts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    fiscalReceiptId: uuid('fiscal_receipt_id')
      .notNull()
      .references(() => fiscalReceipts.id, { onDelete: 'restrict' }),
    attemptNo: integer('attempt_no').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    requestSha256: char('request_sha256', { length: 64 }).notNull(),
    requestPayloadJson: jsonb('request_payload_json').notNull(),
    adapterType: text('adapter_type').notNull(),
    dispatchState: text('dispatch_state').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    ackAt: timestamp('ack_at', { withTimezone: true }),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    rawResponseJson: jsonb('raw_response_json'),
    reconciledByUserId: uuid('reconciled_by_user_id').references(() => users.id),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    reconciliationNote: text('reconciliation_note'),
    reconciliationProofJson: jsonb('reconciliation_proof_json'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_fiscal_attempts_receipt_attempt_no').on(table.fiscalReceiptId, table.attemptNo),
    uniqueIndex('uq_fiscal_attempts_single_unresolved')
      .on(table.fiscalReceiptId)
      .where(
        sql`${table.dispatchState} IN ('pending', 'processing', 'sent_awaiting_ack', 'unknown_outcome', 'requires_reconciliation')`,
      ),
    index('idx_fiscal_attempts_state_created').on(table.dispatchState, desc(table.createdAt)),
  ],
);

export const fiscalJobs = pgTable(
  'fiscal_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    fiscalReceiptId: uuid('fiscal_receipt_id')
      .notNull()
      .references(() => fiscalReceipts.id, { onDelete: 'restrict' }),
    fiscalAttemptId: uuid('fiscal_attempt_id').references(() => fiscalAttempts.id, {
      onDelete: 'restrict',
    }),
    status: text('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    lastError: text('last_error'),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_fiscal_jobs_status_next_run').on(table.status, table.nextRunAt),
    index('idx_fiscal_jobs_receipt').on(table.fiscalReceiptId, desc(table.createdAt)),
  ],
);
