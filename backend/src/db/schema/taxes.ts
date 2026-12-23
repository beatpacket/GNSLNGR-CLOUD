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
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { categories, products } from './catalog.ts';
import { warehouses } from './inventory.ts';

/**
 * Stage 4B.0 — 10 Contour N.1 tables (Tax Configuration, FFD Reference Registry,
 * and Pre-Fiscal Validation Gate).
 *
 * Strictly excludes Stage 4B tables (kkt_registrations, fiscal_attempts) and
 * Stage 4D tables (tax_periods, tax_events, tax_calculation_runs, tax_registers,
 * tax_register_entries, tax_reconciliations, npd_income_receipts).
 */

export const taxpayerProfiles = pgTable(
  'taxpayer_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legalForm: text('legal_form').notNull().default('ip'),
    displayName: text('display_name').notNull(),
    innMaskedOrEncrypted: text('inn_masked_or_encrypted'),
    regionCode: text('region_code'),
    municipalityCode: text('municipality_code'),
    taxAccountingStartDate: date('tax_accounting_start_date'),
    employeesCountDeclared: integer('employees_count_declared'),
    fixedAssetsValue: numeric('fixed_assets_value', { precision: 14, scale: 2 }),
    isActive: boolean('is_active').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_taxpayer_profiles_legal_form', sql`${table.legalForm} = 'ip'`),
    check('chk_taxpayer_profiles_display_name', sql`length(trim(${table.displayName})) > 0`),
    check(
      'chk_taxpayer_profiles_employees_nonneg',
      sql`${table.employeesCountDeclared} IS NULL OR ${table.employeesCountDeclared} >= 0`,
    ),
    check(
      'chk_taxpayer_profiles_fixed_assets_nonneg',
      sql`${table.fixedAssetsValue} IS NULL OR ${table.fixedAssetsValue} >= 0`,
    ),
    check('chk_taxpayer_profiles_version_pos', sql`${table.version} >= 1`),
    uniqueIndex('uq_taxpayer_profiles_single_active')
      .on(table.isActive)
      .where(sql`${table.isActive} = TRUE`),
  ],
);

export const taxRegimes = pgTable(
  'tax_regimes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    ffdSnoBitIndex: smallint('ffd_sno_bit_index'),
    ffdSnoBitmask: smallint('ffd_sno_bitmask'),
    ffdSnoEffectiveFrom: date('ffd_sno_effective_from'),
    usesKkt: boolean('uses_kkt').notNull(),
    experimentEndsAt: date('experiment_ends_at'),
    isMonoRegime: boolean('is_mono_regime').notNull().default(false),
    forbidsResale: boolean('forbids_resale').notNull().default(false),
    compatibleWithCodes: text('compatible_with_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    legalBasis: text('legal_basis').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_tax_regimes_code',
      sql`${table.code} IN ('osno', 'usn_income', 'usn_income_expense', 'psn', 'eshn', 'ausn_income', 'ausn_income_expense', 'npd')`,
    ),
    check(
      'chk_tax_regimes_bit_index',
      sql`${table.ffdSnoBitIndex} IS NULL OR (${table.ffdSnoBitIndex} BETWEEN 0 AND 7 AND ${table.ffdSnoBitIndex} <> 3)`,
    ),
    check(
      'chk_tax_regimes_bitmask',
      sql`${table.ffdSnoBitmask} IS NULL OR ${table.ffdSnoBitmask} IN (1, 2, 4, 16, 32, 64, 128)`,
    ),
    check(
      'chk_tax_regimes_bit_mask_match',
      sql`(${table.ffdSnoBitIndex} IS NULL AND ${table.ffdSnoBitmask} IS NULL) OR (${table.ffdSnoBitIndex} IS NOT NULL AND ${table.ffdSnoBitmask} IS NOT NULL AND ${table.ffdSnoBitmask} = (1 << ${table.ffdSnoBitIndex}))`,
    ),
    check(
      'chk_tax_regimes_kkt_consistency',
      sql`(${table.code} = 'npd' AND ${table.usesKkt} = FALSE AND ${table.ffdSnoBitIndex} IS NULL AND ${table.ffdSnoBitmask} IS NULL) OR (${table.code} <> 'npd' AND ${table.usesKkt} = TRUE AND ${table.ffdSnoBitIndex} IS NOT NULL AND ${table.ffdSnoBitmask} IS NOT NULL)`,
    ),
  ],
);

export const taxRegimeVersions = pgTable(
  'tax_regime_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxRegimeId: uuid('tax_regime_id')
      .notNull()
      .references(() => taxRegimes.id, { onDelete: 'restrict' }),
    regionCode: text('region_code'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    baseRatePct: numeric('base_rate_pct', { precision: 6, scale: 3 }),
    minTaxRatePct: numeric('min_tax_rate_pct', { precision: 6, scale: 3 }),
    progressiveBracketsJson: jsonb('progressive_brackets_json'),
    limitsJson: jsonb('limits_json').notNull().default(sql`'{}'::jsonb`),
    legalBasis: text('legal_basis').notNull(),
    sourceRef: text('source_ref').notNull().default('НК РФ / ФЗ РФ'),
    versionNumber: integer('version_number').notNull().default(1),
    verificationStatus: text('verification_status').notNull().default('verified'),
    supersedesVersionId: uuid('supersedes_version_id').references(
      (): AnyPgColumn => taxRegimeVersions.id,
      { onDelete: 'restrict' },
    ),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_tax_regime_versions_dates',
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`,
    ),
    check('chk_tax_regime_versions_ver_pos', sql`${table.versionNumber} >= 1`),
    check(
      'chk_tax_regime_versions_verification_status',
      sql`${table.verificationStatus} IN ('verified', 'unverified', 'needs_review')`,
    ),
    check('chk_tax_regime_versions_legal_basis', sql`length(trim(${table.legalBasis})) > 0`),
    check(
      'chk_tax_regime_versions_no_self_supersede',
      sql`${table.supersedesVersionId} IS NULL OR ${table.supersedesVersionId} <> ${table.id}`,
    ),
    index('idx_tax_regime_versions_lookup').on(
      table.taxRegimeId,
      table.regionCode,
      desc(table.effectiveFrom),
    ),
  ],
);

export const taxVatProfiles = pgTable(
  'tax_vat_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    vatMode: text('vat_mode').notNull(),
    defaultVatRatePct: numeric('default_vat_rate_pct', { precision: 6, scale: 3 }),
    defaultFfdTag1199: smallint('default_ffd_tag_1199').notNull(),
    allowsInputVatDeduction: boolean('allows_input_vat_deduction').notNull().default(false),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    legalBasis: text('legal_basis'),
    sourceRef: text('source_ref'),
    verificationStatus: text('verification_status').notNull().default('verified'),
    reason: text('reason'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_tax_vat_profiles_mode',
      sql`${table.vatMode} IN ('exempt', 'special_5', 'special_7', 'general')`,
    ),
    check('chk_tax_vat_profiles_tag_1199', sql`${table.defaultFfdTag1199} BETWEEN 1 AND 12`),
    check(
      'chk_tax_vat_profiles_dates',
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`,
    ),
    check(
      'chk_tax_vat_profiles_verification',
      sql`${table.verificationStatus} IN ('verified', 'unverified', 'needs_review')`,
    ),
    index('idx_tax_vat_profiles_lookup').on(table.taxpayerProfileId, desc(table.effectiveFrom)),
  ],
);

export const taxActivityTypes = pgTable(
  'tax_activity_types',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    okvedCode: text('okved_code'),
    regionCode: text('region_code'),
    municipalityCode: text('municipality_code'),
    isResaleTrade: boolean('is_resale_trade').notNull().default(false),
    isPsnEligible: boolean('is_psn_eligible').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_tax_activity_types_profile_code').on(table.taxpayerProfileId, table.code),
    check('chk_tax_activity_types_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('chk_tax_activity_types_name_nonempty', sql`length(trim(${table.name})) > 0`),
    index('idx_tax_activity_types_profile_active').on(table.taxpayerProfileId, table.isActive),
  ],
);

export const taxPatents = pgTable(
  'tax_patents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    activityTypeId: uuid('activity_type_id')
      .notNull()
      .references(() => taxActivityTypes.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    patentNumber: text('patent_number').notNull(),
    regionCode: text('region_code').notNull(),
    municipalityCode: text('municipality_code'),
    objectAddress: text('object_address'),
    objectKind: text('object_kind'),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to').notNull(),
    potentialIncome: numeric('potential_income', { precision: 14, scale: 2 }).notNull(),
    patentCost: numeric('patent_cost', { precision: 14, scale: 2 }).notNull(),
    status: text('status').notNull().default('active'),
    lostRightAt: date('lost_right_at'),
    note: text('note'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_tax_patents_dates', sql`${table.validTo} >= ${table.validFrom}`),
    check(
      'chk_tax_patents_amounts_nonneg',
      sql`${table.potentialIncome} >= 0 AND ${table.patentCost} >= 0`,
    ),
    check(
      'chk_tax_patents_status',
      sql`${table.status} IN ('active', 'expired', 'lost_right', 'cancelled')`,
    ),
    check(
      'chk_tax_patents_lost_right_consistency',
      sql`(${table.status} = 'lost_right' AND ${table.lostRightAt} IS NOT NULL) OR (${table.status} <> 'lost_right' AND ${table.lostRightAt} IS NULL)`,
    ),
    index('idx_tax_patents_lookup').on(
      table.taxpayerProfileId,
      table.status,
      table.validFrom,
      table.validTo,
    ),
  ],
);

export const taxRegimeAssignments = pgTable(
  'tax_regime_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taxpayerProfileId: uuid('taxpayer_profile_id')
      .notNull()
      .references(() => taxpayerProfiles.id, { onDelete: 'restrict' }),
    taxRegimeId: uuid('tax_regime_id')
      .notNull()
      .references(() => taxRegimes.id, { onDelete: 'restrict' }),
    taxRegimeVersionId: uuid('tax_regime_version_id')
      .notNull()
      .references(() => taxRegimeVersions.id, { onDelete: 'restrict' }),
    activityTypeId: uuid('activity_type_id').references(() => taxActivityTypes.id, {
      onDelete: 'restrict',
    }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    cashRegisterId: uuid('cash_register_id'), // Stage 4B will link to cash_registers
    patentId: uuid('patent_id').references(() => taxPatents.id, { onDelete: 'restrict' }),
    isPrimary: boolean('is_primary').notNull().default(false),
    priority: smallint('priority').notNull().default(100),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_tax_regime_assignments_dates',
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`,
    ),
    check('chk_tax_regime_assignments_priority', sql`${table.priority} BETWEEN 1 AND 1000`),
    index('idx_tax_regime_assignments_resolve').on(
      table.taxpayerProfileId,
      table.warehouseId,
      table.activityTypeId,
      table.effectiveFrom,
    ),
  ],
);

/**
 * CRITICAL INVARIANTS (BR-104 / BR-109):
 *  - ffdPaymentSubject1212 MUST stay nullable with NO DEFAULT 1.
 *  - classificationStatus defaults to 'unclassified'.
 *  - Tag 1214 (payment method) MUST NOT exist on this table.
 */
export const productTaxAttributes = pgTable(
  'product_tax_attributes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'restrict' }),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'restrict' }),
    taxVatRateOverridePct: numeric('tax_vat_rate_override_pct', { precision: 6, scale: 3 }),
    ffdVatTag1199Override: smallint('ffd_vat_tag_1199_override'),
    ffdPaymentSubject1212: smallint('ffd_payment_subject_1212'),
    classificationStatus: text('classification_status').notNull().default('unclassified'),
    isExcisable: boolean('is_excisable'),
    markingCategory: text('marking_category'),
    psnRestrictedCategory: text('psn_restricted_category'),
    measureUnitFfd2108: smallint('measure_unit_ffd_2108'),
    activityTypeId: uuid('activity_type_id').references(() => taxActivityTypes.id, {
      onDelete: 'restrict',
    }),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    reason: text('reason'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_product_tax_attributes_target_xor',
      sql`((CASE WHEN ${table.productId} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.categoryId} IS NOT NULL THEN 1 ELSE 0 END)) = 1`,
    ),
    check(
      'chk_product_tax_attributes_tag_1212',
      sql`${table.ffdPaymentSubject1212} IS NULL OR (${table.ffdPaymentSubject1212} BETWEEN 1 AND 33)`,
    ),
    check(
      'chk_product_tax_attributes_classification_status',
      sql`${table.classificationStatus} IN ('unclassified', 'confirmed', 'needs_review')`,
    ),
    check(
      'chk_product_tax_attributes_confirmed_requires_1212',
      sql`${table.classificationStatus} <> 'confirmed' OR ${table.ffdPaymentSubject1212} IS NOT NULL`,
    ),
    check(
      'chk_product_tax_attributes_psn_restricted',
      sql`${table.psnRestrictedCategory} IS NULL OR ${table.psnRestrictedCategory} IN ('shoes', 'natural_fur', 'marked_medicines', 'excisable_goods')`,
    ),
    check(
      'chk_product_tax_attributes_dates',
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`,
    ),
    index('idx_product_tax_attributes_product')
      .on(table.productId, desc(table.effectiveFrom))
      .where(sql`${table.productId} IS NOT NULL`),
    index('idx_product_tax_attributes_category')
      .on(table.categoryId, desc(table.effectiveFrom))
      .where(sql`${table.categoryId} IS NOT NULL`),
  ],
);

export const ffdReferenceRegistry = pgTable(
  'ffd_reference_registry',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    registryKind: text('registry_kind').notNull(),
    tagNumber: smallint('tag_number').notNull(),
    attributeName: text('attribute_name').notNull(),
    applicationLevel: text('application_level').notNull(),
    dataType: text('data_type').notNull(),
    obligationCode: text('obligation_code').notNull(),
    obligationConditions: text('obligation_conditions'),
    code: text('code').notNull(),
    bitIndex: smallint('bit_index'),
    bitmaskValue: smallint('bitmask_value'),
    ffdVersions: text('ffd_versions').array().notNull(),
    label: text('label').notNull(),
    legalOrderRef: text('legal_order_ref').notNull(),
    minjustRef: text('minjust_ref'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    isRepealed: boolean('is_repealed').notNull().default(false),
    verificationStatus: text('verification_status').notNull().default('verified'),
    versionNumber: integer('version_number').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_ffd_reference_registry_identity').on(
      table.registryKind,
      table.code,
      table.effectiveFrom,
    ),
    check(
      'chk_ffd_reference_registry_kind',
      sql`${table.registryKind} IN ('sno_1055_1062', 'vat_1199', 'payment_subject_1212', 'payment_method_1214', 'measure_unit_2108')`,
    ),
    check(
      'chk_ffd_reference_registry_tag_num',
      sql`${table.tagNumber} IN (1055, 1062, 1199, 1212, 1214, 2108)`,
    ),
    check(
      'chk_ffd_reference_registry_level',
      sql`${table.applicationLevel} IN ('receipt', 'line_item', 'kkt_registration')`,
    ),
    check(
      'chk_ffd_reference_registry_dates',
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`,
    ),
    check(
      'chk_ffd_reference_registry_bit_mask',
      sql`(${table.bitIndex} IS NULL AND ${table.bitmaskValue} IS NULL) OR (${table.bitIndex} IS NOT NULL AND ${table.bitmaskValue} IS NOT NULL AND ${table.bitmaskValue} = (1 << ${table.bitIndex}))`,
    ),
    index('idx_ffd_reference_registry_lookup').on(
      table.registryKind,
      table.code,
      desc(table.effectiveFrom),
    ),
  ],
);

export const preFiscalValidationLogs = pgTable(
  'pre_fiscal_validation_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    calculationId: uuid('calculation_id').defaultRandom().notNull(),
    idempotencyKey: text('idempotency_key'),
    documentType: text('document_type').notNull(),
    documentId: uuid('document_id').notNull(),
    cashRegisterId: uuid('cash_register_id'),
    kktRegistrationId: uuid('kkt_registration_id'),
    decision: text('decision').notNull(),
    checksJson: jsonb('checks_json').notNull(),
    blockingCodes: text('blocking_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    warningCodes: text('warning_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ruleVersionIdsJson: jsonb('rule_version_ids_json').notNull().default(sql`'{}'::jsonb`),
    resolvedSnapshotJson: jsonb('resolved_snapshot_json'),
    inputHash: text('input_hash').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    initiatorType: text('initiator_type').notNull().default('user'),
    parentLogId: uuid('parent_log_id').references(
      (): AnyPgColumn => preFiscalValidationLogs.id,
      { onDelete: 'restrict' },
    ),
    overriddenByUserId: uuid('overridden_by_user_id').references(() => users.id),
    overrideReason: text('override_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_pre_fiscal_logs_doc_type',
      sql`${table.documentType} IN ('sale', 'return', 'prepayment', 'credit_transfer', 'credit_repayment', 'correction', 'simulation')`,
    ),
    check(
      'chk_pre_fiscal_logs_decision',
      sql`${table.decision} IN ('PASS', 'BLOCKED', 'NEEDS_REVIEW')`,
    ),
    check(
      'chk_pre_fiscal_logs_initiator',
      sql`${table.initiatorType} IN ('user', 'system')`,
    ),
    check(
      'chk_pre_fiscal_logs_blocked_no_override',
      sql`${table.decision} <> 'BLOCKED' OR ${table.overriddenByUserId} IS NULL`,
    ),
    check(
      'chk_pre_fiscal_logs_override_reason',
      sql`${table.overriddenByUserId} IS NULL OR (${table.overrideReason} IS NOT NULL AND length(trim(${table.overrideReason})) >= 5)`,
    ),
    index('idx_pre_fiscal_validation_logs_doc').on(
      table.documentType,
      table.documentId,
      desc(table.createdAt),
    ),
    uniqueIndex('uq_pre_fiscal_validation_logs_idempotency')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
  ],
);
