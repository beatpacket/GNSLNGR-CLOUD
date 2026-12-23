import { z } from 'zod';

/* ============================================================================
 * Stage 4B.0 — Shared Tax Configuration, FFD Reference Registry,
 * TaxRuleResolver, and Pre-Fiscal Validation Gate Contracts & Zod Schemas
 * ============================================================================ */

export const TAX_REGIME_CODES = [
  'osno',
  'usn_income',
  'usn_income_expense',
  'psn',
  'eshn',
  'ausn_income',
  'ausn_income_expense',
  'npd',
] as const;

export type TaxRegimeCode = (typeof TAX_REGIME_CODES)[number];

export const TAX_VAT_MODES = ['exempt', 'special_5', 'special_7', 'general'] as const;
export type TaxVatMode = (typeof TAX_VAT_MODES)[number];

export const TAX_PATENT_STATUSES = ['active', 'expired', 'lost_right', 'cancelled'] as const;
export type TaxPatentStatus = (typeof TAX_PATENT_STATUSES)[number];

export const TAX_CLASSIFICATION_STATUSES = [
  'unclassified',
  'confirmed',
  'needs_review',
] as const;
export type TaxClassificationStatus = (typeof TAX_CLASSIFICATION_STATUSES)[number];

export const PSN_RESTRICTED_CATEGORIES = [
  'shoes',
  'natural_fur',
  'marked_medicines',
  'excisable_goods',
] as const;
export type PsnRestrictedCategory = (typeof PSN_RESTRICTED_CATEGORIES)[number];

export const FFD_REGISTRY_KINDS = [
  'sno_1055_1062',
  'vat_1199',
  'payment_subject_1212',
  'payment_method_1214',
  'measure_unit_2108',
] as const;
export type FfdRegistryKind = (typeof FFD_REGISTRY_KINDS)[number];

export const FFD_VERSIONS = ['1.05', '1.1', '1.2'] as const;
export type FfdVersion = (typeof FFD_VERSIONS)[number];

export const VERIFICATION_STATUSES = ['verified', 'unverified', 'needs_review'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const PRE_FISCAL_DECISIONS = ['PASS', 'BLOCKED', 'NEEDS_REVIEW'] as const;
export type PreFiscalDecision = (typeof PRE_FISCAL_DECISIONS)[number];

export const TAX_DOCUMENT_TYPES = [
  'sale',
  'return',
  'prepayment',
  'credit_transfer',
  'credit_repayment',
  'correction',
  'simulation',
] as const;
export type TaxDocumentType = (typeof TAX_DOCUMENT_TYPES)[number];

export const OPERATION_SETTLEMENT_STATES = [
  'prepayment_full',
  'prepayment_partial',
  'advance',
  'full_settlement',
  'partial_settlement_and_credit',
  'credit_transfer',
  'credit_repayment',
] as const;
export type OperationSettlementState = (typeof OPERATION_SETTLEMENT_STATES)[number];

export const TAX_CONFIG_HEALTH_STATES = [
  'not_configured',
  'configured',
  'expired',
  'requires_review',
  'blocked',
] as const;
export type TaxConfigHealthState = (typeof TAX_CONFIG_HEALTH_STATES)[number];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDateSchema = z
  .string()
  .trim()
  .regex(ISO_DATE_RE, 'Дата должна быть в формате YYYY-MM-DD');

const numericMoneyStringSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, 'Сумма должна быть неотрицательным числом с точностью до 2 знаков');

const numericRateStringSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,3})?$/, 'Ставка должна быть числом от 0 до 100 с точностью до 3 знаков');

const uuidSchema = z.string().uuid('Ожидается корректный UUID');

/* ----------------------------------------------------------------------------
 * 1. Taxpayer Profile
 * ---------------------------------------------------------------------------- */

export const upsertTaxpayerProfileSchema = z.object({
  legalForm: z.literal('ip').default('ip'),
  displayName: z.string().trim().min(2, 'Укажите наименование ИП').max(200),
  innMaskedOrEncrypted: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .optional(),
  regionCode: z
    .string()
    .trim()
    .regex(/^\d{2}$/, 'Код субъекта РФ должен состоять из 2 цифр (например, 63 или 77)')
    .nullable()
    .optional(),
  municipalityCode: z.string().trim().max(32).nullable().optional(),
  taxAccountingStartDate: isoDateSchema.nullable().optional(),
  employeesCountDeclared: z.number().int().min(0).max(10000).nullable().optional(),
  fixedAssetsValue: numericMoneyStringSchema.nullable().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export type UpsertTaxpayerProfileInput = z.infer<typeof upsertTaxpayerProfileSchema>;

export interface TaxpayerProfileDto {
  id: string;
  legalForm: 'ip';
  displayName: string;
  innMaskedOrEncrypted: string | null;
  regionCode: string | null;
  municipalityCode: string | null;
  taxAccountingStartDate: string | null;
  employeesCountDeclared: number | null;
  fixedAssetsValue: string | null;
  isActive: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/* ----------------------------------------------------------------------------
 * 2. Tax Regimes & Versions
 * ---------------------------------------------------------------------------- */

export interface TaxRegimeDto {
  id: string;
  code: TaxRegimeCode;
  name: string;
  ffdSnoBitIndex: number | null;
  ffdSnoBitmask: number | null;
  ffdSnoEffectiveFrom: string | null;
  usesKkt: boolean;
  experimentEndsAt: string | null;
  isMonoRegime: boolean;
  forbidsResale: boolean;
  compatibleWithCodes: TaxRegimeCode[];
  legalBasis: string;
  isActive: boolean;
}

export const createTaxRegimeVersionSchema = z
  .object({
    taxRegimeId: uuidSchema,
    regionCode: z
      .string()
      .trim()
      .regex(/^\d{2}$/, 'Код региона — 2 цифры')
      .nullable()
      .optional(),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.nullable().optional(),
    baseRatePct: numericRateStringSchema.nullable().optional(),
    minTaxRatePct: numericRateStringSchema.nullable().optional(),
    progressiveBracketsJson: z.unknown().nullable().optional(),
    limitsJson: z.record(z.string(), z.unknown()).default({}),
    legalBasis: z.string().trim().min(3, 'Укажите правовое основание').max(500),
    sourceRef: z.string().trim().min(2).max(200).default('НК РФ / ФЗ РФ'),
    verificationStatus: z.enum(VERIFICATION_STATUSES).default('verified'),
    supersedesVersionId: uuidSchema.nullable().optional(),
  })
  .refine((v) => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, {
    message: 'Дата окончания действия не может быть раньше даты начала',
    path: ['effectiveTo'],
  });

export type CreateTaxRegimeVersionInput = z.infer<typeof createTaxRegimeVersionSchema>;

export interface TaxRegimeVersionDto {
  id: string;
  taxRegimeId: string;
  taxRegimeCode: TaxRegimeCode;
  taxRegimeName: string;
  regionCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  baseRatePct: string | null;
  minTaxRatePct: string | null;
  progressiveBracketsJson: unknown | null;
  limitsJson: Record<string, unknown>;
  legalBasis: string;
  sourceRef: string;
  versionNumber: number;
  verificationStatus: VerificationStatus;
  supersedesVersionId: string | null;
  createdAt: string;
}

/* ----------------------------------------------------------------------------
 * 3. VAT Profiles
 * ---------------------------------------------------------------------------- */

export const createTaxVatProfileSchema = z
  .object({
    vatMode: z.enum(TAX_VAT_MODES),
    defaultVatRatePct: numericRateStringSchema.nullable().optional(),
    defaultFfdTag1199: z.number().int().min(1).max(12),
    allowsInputVatDeduction: z.boolean().default(false),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.nullable().optional(),
    legalBasis: z.string().trim().max(500).nullable().optional(),
    sourceRef: z.string().trim().max(200).nullable().optional(),
    verificationStatus: z.enum(VERIFICATION_STATUSES).default('verified'),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .refine((v) => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, {
    message: 'Дата окончания действия не может быть раньше даты начала',
    path: ['effectiveTo'],
  });

export type CreateTaxVatProfileInput = z.infer<typeof createTaxVatProfileSchema>;

export interface TaxVatProfileDto {
  id: string;
  taxpayerProfileId: string;
  vatMode: TaxVatMode;
  defaultVatRatePct: string | null;
  defaultFfdTag1199: number;
  allowsInputVatDeduction: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  legalBasis: string | null;
  sourceRef: string | null;
  verificationStatus: VerificationStatus;
  reason: string | null;
  createdAt: string;
}

/* ----------------------------------------------------------------------------
 * 4. Activity Types
 * ---------------------------------------------------------------------------- */

export const createTaxActivityTypeSchema = z.object({
  code: z.string().trim().min(1, 'Укажите код вида деятельности').max(64),
  name: z.string().trim().min(2, 'Укажите название вида деятельности').max(200),
  okvedCode: z.string().trim().max(32).nullable().optional(),
  regionCode: z
    .string()
    .trim()
    .regex(/^\d{2}$/, 'Код субъекта РФ — 2 цифры')
    .nullable()
    .optional(),
  municipalityCode: z.string().trim().max(32).nullable().optional(),
  isResaleTrade: z.boolean().default(false),
  isPsnEligible: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export type CreateTaxActivityTypeInput = z.infer<typeof createTaxActivityTypeSchema>;

export const updateTaxActivityTypeSchema = createTaxActivityTypeSchema.partial();
export type UpdateTaxActivityTypeInput = z.infer<typeof updateTaxActivityTypeSchema>;

export interface TaxActivityTypeDto {
  id: string;
  taxpayerProfileId: string;
  code: string;
  name: string;
  okvedCode: string | null;
  regionCode: string | null;
  municipalityCode: string | null;
  isResaleTrade: boolean;
  isPsnEligible: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ----------------------------------------------------------------------------
 * 5. Patents
 * ---------------------------------------------------------------------------- */

export const createTaxPatentSchema = z
  .object({
    activityTypeId: uuidSchema,
    warehouseId: uuidSchema.nullable().optional(),
    patentNumber: z.string().trim().min(2, 'Укажите номер патента').max(80),
    regionCode: z.string().trim().regex(/^\d{2}$/, 'Код региона — 2 цифры'),
    municipalityCode: z.string().trim().max(32).nullable().optional(),
    objectAddress: z.string().trim().max(300).nullable().optional(),
    objectKind: z.string().trim().max(120).nullable().optional(),
    validFrom: isoDateSchema,
    validTo: isoDateSchema,
    potentialIncome: numericMoneyStringSchema,
    patentCost: numericMoneyStringSchema,
    status: z.enum(TAX_PATENT_STATUSES).default('active'),
    lostRightAt: isoDateSchema.nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((v) => v.validTo >= v.validFrom, {
    message: 'Дата окончания патента не может быть раньше даты начала',
    path: ['validTo'],
  })
  .refine((v) => (v.status === 'lost_right' ? Boolean(v.lostRightAt) : !v.lostRightAt), {
    message: 'Для статуса lost_right обязательна дата утраты права; для иных статусов она должна быть пустой',
    path: ['lostRightAt'],
  });

export type CreateTaxPatentInput = z.infer<typeof createTaxPatentSchema>;

export const updateTaxPatentStatusSchema = z
  .object({
    status: z.enum(TAX_PATENT_STATUSES),
    lostRightAt: isoDateSchema.nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((v) => (v.status === 'lost_right' ? Boolean(v.lostRightAt) : !v.lostRightAt), {
    message: 'Для статуса lost_right обязательна дата утраты права; для иных статусов она должна быть пустой',
    path: ['lostRightAt'],
  });

export type UpdateTaxPatentStatusInput = z.infer<typeof updateTaxPatentStatusSchema>;

export interface TaxPatentDto {
  id: string;
  taxpayerProfileId: string;
  activityTypeId: string;
  activityTypeName: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  patentNumber: string;
  regionCode: string;
  municipalityCode: string | null;
  objectAddress: string | null;
  objectKind: string | null;
  validFrom: string;
  validTo: string;
  potentialIncome: string;
  patentCost: string;
  status: TaxPatentStatus;
  lostRightAt: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ----------------------------------------------------------------------------
 * 6. Regime Assignments
 * ---------------------------------------------------------------------------- */

export const createTaxRegimeAssignmentSchema = z
  .object({
    taxRegimeId: uuidSchema,
    taxRegimeVersionId: uuidSchema,
    activityTypeId: uuidSchema.nullable().optional(),
    warehouseId: uuidSchema.nullable().optional(),
    cashRegisterId: uuidSchema.nullable().optional(),
    patentId: uuidSchema.nullable().optional(),
    isPrimary: z.boolean().default(false),
    priority: z.number().int().min(1).max(1000).default(100),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.nullable().optional(),
  })
  .refine((v) => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, {
    message: 'Дата окончания назначения не может быть раньше даты начала',
    path: ['effectiveTo'],
  });

export type CreateTaxRegimeAssignmentInput = z.infer<typeof createTaxRegimeAssignmentSchema>;

export const closeTaxRegimeAssignmentSchema = z.object({
  effectiveTo: isoDateSchema,
});

export interface TaxRegimeAssignmentDto {
  id: string;
  taxpayerProfileId: string;
  taxRegimeId: string;
  taxRegimeCode: TaxRegimeCode;
  taxRegimeName: string;
  taxRegimeVersionId: string;
  activityTypeId: string | null;
  activityTypeName: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  cashRegisterId: string | null;
  patentId: string | null;
  patentNumber: string | null;
  isPrimary: boolean;
  priority: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdAt: string;
}

/* ----------------------------------------------------------------------------
 * 7. Product Tax Attributes (NO DEFAULT 1 for 1212; NO 1214!)
 * ---------------------------------------------------------------------------- */

export const createProductTaxAttributeSchema = z
  .object({
    productId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    taxVatRateOverridePct: numericRateStringSchema.nullable().optional(),
    ffdVatTag1199Override: z.number().int().min(1).max(12).nullable().optional(),
    ffdPaymentSubject1212: z.number().int().min(1).max(33).nullable().optional(),
    classificationStatus: z.enum(TAX_CLASSIFICATION_STATUSES).default('unclassified'),
    isExcisable: z.boolean().nullable().optional(),
    markingCategory: z.string().trim().max(80).nullable().optional(),
    psnRestrictedCategory: z.enum(PSN_RESTRICTED_CATEGORIES).nullable().optional(),
    measureUnitFfd2108: z.number().int().min(0).max(255).nullable().optional(),
    activityTypeId: uuidSchema.nullable().optional(),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .refine((v) => Boolean(v.productId) !== Boolean(v.categoryId), {
    message: 'Укажите строго либо товар (productId), либо категорию (categoryId)',
    path: ['productId'],
  })
  .refine((v) => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, {
    message: 'Дата окончания не может быть раньше даты начала',
    path: ['effectiveTo'],
  })
  .refine(
    (v) =>
      v.classificationStatus !== 'confirmed' ||
      (v.ffdPaymentSubject1212 !== null && v.ffdPaymentSubject1212 !== undefined),
    {
      message:
        'Статус confirmed невозможен без явного признака предмета расчёта (тег 1212); подстановка по умолчанию запрещена',
      path: ['ffdPaymentSubject1212'],
    },
  );

export type CreateProductTaxAttributeInput = z.infer<typeof createProductTaxAttributeSchema>;

export interface ProductTaxAttributeDto {
  id: string;
  productId: string | null;
  productName: string | null;
  productSku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  taxVatRateOverridePct: string | null;
  ffdVatTag1199Override: number | null;
  ffdPaymentSubject1212: number | null;
  classificationStatus: TaxClassificationStatus;
  isExcisable: boolean | null;
  markingCategory: string | null;
  psnRestrictedCategory: PsnRestrictedCategory | null;
  measureUnitFfd2108: number | null;
  activityTypeId: string | null;
  activityTypeName: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  reason: string | null;
  createdAt: string;
}

/* ----------------------------------------------------------------------------
 * 8. FFD Reference Registry
 * ---------------------------------------------------------------------------- */

export const createFfdReferenceEntrySchema = z
  .object({
    registryKind: z.enum(FFD_REGISTRY_KINDS),
    tagNumber: z.union([
      z.literal(1055),
      z.literal(1062),
      z.literal(1199),
      z.literal(1212),
      z.literal(1214),
      z.literal(2108),
    ]),
    attributeName: z.string().trim().min(2).max(200),
    applicationLevel: z.enum(['receipt', 'line_item', 'kkt_registration']),
    dataType: z.string().trim().min(1).max(40),
    obligationCode: z.string().trim().min(1).max(20),
    obligationConditions: z.string().trim().max(500).nullable().optional(),
    code: z.string().trim().min(1).max(32),
    bitIndex: z.number().int().min(0).max(7).nullable().optional(),
    bitmaskValue: z.number().int().min(1).max(255).nullable().optional(),
    ffdVersions: z.array(z.enum(FFD_VERSIONS)).min(1),
    label: z.string().trim().min(2).max(250),
    legalOrderRef: z.string().trim().min(3).max(300),
    minjustRef: z.string().trim().max(120).nullable().optional(),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.nullable().optional(),
    isRepealed: z.boolean().default(false),
    verificationStatus: z.enum(VERIFICATION_STATUSES).default('verified'),
    versionNumber: z.number().int().min(1).default(1),
  })
  .refine((v) => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, {
    message: 'effectiveTo не может быть раньше effectiveFrom',
    path: ['effectiveTo'],
  })
  .refine(
    (v) =>
      (v.bitIndex == null && v.bitmaskValue == null) ||
      (v.bitIndex != null && v.bitmaskValue != null && v.bitmaskValue === 1 << v.bitIndex),
    {
      message: 'bitmaskValue должен строго равняться 2^bitIndex (нельзя смешивать номер бита и маску)',
      path: ['bitmaskValue'],
    },
  );

export type CreateFfdReferenceEntryInput = z.infer<typeof createFfdReferenceEntrySchema>;

export interface FfdReferenceEntryDto {
  id: string;
  registryKind: FfdRegistryKind;
  tagNumber: number;
  attributeName: string;
  applicationLevel: 'receipt' | 'line_item' | 'kkt_registration';
  dataType: string;
  obligationCode: string;
  obligationConditions: string | null;
  code: string;
  bitIndex: number | null;
  bitmaskValue: number | null;
  ffdVersions: FfdVersion[];
  label: string;
  legalOrderRef: string;
  minjustRef: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  isRepealed: boolean;
  verificationStatus: VerificationStatus;
  versionNumber: number;
  createdAt: string;
}

/* ----------------------------------------------------------------------------
 * 9. Stage 4B Boundary Contract: KKT Validation Context
 *    (kkt_registrations table belongs to Stage 4B, NOT Stage 4B.0!)
 * ---------------------------------------------------------------------------- */

export const kktValidationContextSchema = z.object({
  kktRegistrationId: uuidSchema.nullable().optional(),
  rnm: z.string().trim().min(8).max(32).nullable().optional(),
  fnSerial: z.string().trim().min(6).max(32).nullable().optional(),
  ffdVersion: z.enum(FFD_VERSIONS),
  firmwareVersion: z.string().trim().max(64).nullable().optional(),
  registeredSnoMask1062: z.number().int().min(0).max(255),
  supportsVat22: z.boolean(),
  supportsAusnBits67: z.boolean(),
  supportsMarking1212_30_33: z.boolean(),
  status: z.enum(['active', 'expired', 'unverified', 'suspended']),
  validFrom: isoDateSchema.nullable().optional(),
  validTo: isoDateSchema.nullable().optional(),
  isVerified: z.boolean().default(false),
});

export type KktValidationContext = z.infer<typeof kktValidationContextSchema>;

/* ----------------------------------------------------------------------------
 * 10. TaxRuleResolver & Pre-Fiscal Validation Gate Contracts
 * ---------------------------------------------------------------------------- */

export const operationLineInputSchema = z.object({
  lineId: z.string().trim().min(1).max(120),
  productId: uuidSchema.nullable().optional(),
  categoryId: uuidSchema.nullable().optional(),
  activityTypeId: uuidSchema.nullable().optional(),
  name: z.string().trim().min(1).max(300),
  quantity: z.string().trim().regex(/^\d+(\.\d{1,3})?$/, 'Количество должно быть > 0'),
  unitPrice: numericMoneyStringSchema,
  lineTotal: numericMoneyStringSchema,
  markingCode: z.string().trim().max(256).nullable().optional(),
  hasMarkingCode: z.boolean().optional(),
  /** Optional explicit override from approved document rule (never bypasses BR-102 or PSN prohibitions) */
  explicitActivityTypeId: uuidSchema.nullable().optional(),
});

export type OperationLineInput = z.infer<typeof operationLineInputSchema>;

export const paymentBreakdownSchema = z.object({
  cashAmount: numericMoneyStringSchema.default('0.00'),
  electronicAmount: numericMoneyStringSchema.default('0.00'),
  prepaymentOffsetAmount: numericMoneyStringSchema.default('0.00'),
  creditAmount: numericMoneyStringSchema.default('0.00'),
  otherConsiderationAmount: numericMoneyStringSchema.default('0.00'),
});

export type PaymentBreakdownInput = z.infer<typeof paymentBreakdownSchema>;

export const futureTaxSnapshotLineSchema = z.object({
  lineId: z.string(),
  productId: z.string().nullable(),
  categoryId: z.string().nullable(),
  vatTag1199: z.number().int(),
  vatRatePct: z.string().nullable(),
  vatAmount: z.string(),
  paymentSubject1212: z.number().int(),
  paymentMethod1214: z.number().int(),
  measureUnit2108: z.number().int().nullable(),
  lineTotal: z.string(),
  appliedProductTaxAttributeId: z.string().nullable(),
});

export const futureTaxSnapshotContractSchema = z.object({
  /** 1 */ appliedTaxRegimeCode: z.enum(TAX_REGIME_CODES),
  /** 2 */ taxRegimeVersionId: z.string(),
  /** 3 */ taxVatProfileId: z.string().nullable(),
  /** 4 */ taxPatentId: z.string().nullable(),
  /** 5 */ taxActivityTypeId: z.string().nullable(),
  /** 6 */ snoBitIndex1055: z.number().int().nullable(),
  /** 6b */ snoBitmask1055: z.number().int().nullable(),
  /** 7 */ kktRegisteredSnoMask1062: z.number().int().nullable(),
  /** 8 */ ffdVersionAndOrderRefs: z.object({
    ffdVersion: z.enum(FFD_VERSIONS).nullable(),
    registryEntryIds: z.array(z.string()),
    legalOrderRefs: z.array(z.string()),
  }),
  /** 9 */ kktRnmAndFn: z.object({
    rnm: z.string().nullable(),
    fnSerial: z.string().nullable(),
  }),
  /** 10 */ preFiscalValidationLogId: z.string().nullable(),
  /** 11–14 */ lines: z.array(futureTaxSnapshotLineSchema),
  /** 15 */ operationPaymentRecognitionDates: z.object({
    operationDate: z.string(),
    paymentDate: z.string().nullable(),
    recognitionDate: z.string().nullable(),
    storeTimezone: z.string(),
  }),
  /** 16 */ calculationBasisAndRoundingNotes: z.string(),
});

export type FutureTaxSnapshotContract = z.infer<typeof futureTaxSnapshotContractSchema>;

export const taxResolutionRequestSchema = z.object({
  documentType: z.enum(TAX_DOCUMENT_TYPES).default('sale'),
  documentId: uuidSchema.optional(),
  idempotencyKey: z.string().trim().min(3).max(160).nullable().optional(),
  operationTimestamp: z.string().trim().min(10, 'Укажите дату/время операции (ISO-8601)'),
  paymentDate: isoDateSchema.nullable().optional(),
  storeTimezone: z.string().trim().default('Europe/Samara'),
  warehouseId: uuidSchema.nullable().optional(),
  cashRegisterId: uuidSchema.nullable().optional(),
  activityTypeId: uuidSchema.nullable().optional(),
  regionCode: z.string().trim().max(8).nullable().optional(),
  municipalityCode: z.string().trim().max(32).nullable().optional(),
  objectAddress: z.string().trim().max(300).nullable().optional(),
  settlementState: z.enum(OPERATION_SETTLEMENT_STATES).nullable().optional(),
  counterpartyType: z.enum(['individual', 'legal_entity', 'ip']).default('individual'),
  counterpartyName: z.string().trim().max(200).nullable().optional(),
  counterpartyInn: z.string().trim().max(16).nullable().optional(),
  salesChannel: z.string().trim().max(64).nullable().optional(),
  cashierName: z.string().trim().max(160).nullable().optional(),
  settlementAddress: z.string().trim().max(300).nullable().optional(),
  settlementPlace: z.string().trim().max(200).nullable().optional(),
  electronicReceiptContact: z.string().trim().max(160).nullable().optional(),
  requiresElectronicReceipt: z.boolean().default(false),
  lines: z.array(operationLineInputSchema).min(1, 'Необходима хотя бы одна строка операции'),
  payments: paymentBreakdownSchema.optional(),
  /** Stage 4B KKT registration context (null/undefined if KKT not yet registered) */
  kktContext: kktValidationContextSchema.nullable().optional(),
  /** For returns/corrections/credit repayments: immutable snapshot from original sale */
  originalSaleTaxSnapshot: futureTaxSnapshotContractSchema.nullable().optional(),
  /** Optional cumulative annual income figures (RUB) for independent threshold checks */
  incomeMetrics: z
    .object({
      priorYearCombinedUsnPsnIncomeRub: z.number().nonnegative().nullable().optional(),
      currentYearCombinedUsnPsnIncomeRub: z.number().nonnegative().nullable().optional(),
      currentYearPsnIncomeRub: z.number().nonnegative().nullable().optional(),
      currentYearNpdIncomeRub: z.number().nonnegative().nullable().optional(),
    })
    .optional(),
  /** Flag supplied by Stage 4B outbox when an unresolved unknown_outcome exists for same document */
  hasUnresolvedUnknownOutcome: z.boolean().default(false),
});

export type TaxResolutionRequestInput = z.infer<typeof taxResolutionRequestSchema>;

export interface TaxResolutionIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  legalBasis?: string;
  lineId?: string;
}

export interface ResolvedLineTaxDetails {
  lineId: string;
  productId: string | null;
  categoryId: string | null;
  appliedRegimeCode: TaxRegimeCode | null;
  snoBitmask1055: number | null;
  snoBitIndex1055: number | null;
  vatTag1199: number | null;
  vatRatePct: string | null;
  vatAmount: string;
  paymentSubject1212: number | null;
  classificationStatus: TaxClassificationStatus | 'missing';
  paymentMethod1214: number | null;
  measureUnit2108: number | null;
  isExcisable: boolean | null;
  markingCategory: string | null;
  psnRestrictedCategory: PsnRestrictedCategory | null;
  appliedProductTaxAttributeId: string | null;
  appliedAssignmentId: string | null;
  appliedPatentId: string | null;
  lineTotal: string;
}

export interface NpdRoutingOutcome {
  isNpdRoute: true;
  eligibleForFiscalAdapter: false;
  resaleBlocked: boolean;
  appliedRatePct: 4 | 6;
  reason: string;
  legalBasis: string;
}

export interface TaxResolutionResultDto {
  calculationId: string;
  operationDate: string;
  storeTimezone: string;
  route: 'kkt_fiscal' | 'npd_non_kkt' | 'unresolved';
  npdRouting: NpdRoutingOutcome | null;
  resolvedRegimeCode: TaxRegimeCode | null;
  resolvedRegimeName: string | null;
  selectionBasis: string;
  snoBitIndex1055: number | null;
  snoBitmask1055: number | null;
  kktRegisteredSnoMask1062: number | null;
  vatProfileId: string | null;
  vatMode: TaxVatMode | null;
  patentId: string | null;
  patentNumber: string | null;
  activityTypeId: string | null;
  ruleVersionIds: {
    taxpayerProfileId: string | null;
    taxRegimeId: string | null;
    taxRegimeVersionId: string | null;
    taxVatProfileId: string | null;
    taxPatentId: string | null;
    assignmentIds: string[];
    productTaxAttributeIds: string[];
    ffdReferenceEntryIds: string[];
  };
  lines: ResolvedLineTaxDetails[];
  totalAmount: string;
  totalVatAmount: string;
  warnings: TaxResolutionIssue[];
  errors: TaxResolutionIssue[];
  unresolvableReasons: string[];
  inputHash: string;
  futureTaxSnapshot: FutureTaxSnapshotContract | null;
}

export interface PreFiscalCheckItem {
  checkNumber: number; // 1..15 per BR-109 and docs/04-architecture.md §12А.3
  code: string;
  title: string;
  status: 'PASS' | 'BLOCKED' | 'NEEDS_REVIEW';
  message: string;
  legalBasis?: string;
  details?: Record<string, unknown>;
}

export interface PreFiscalValidationResultDto {
  logId: string | null;
  calculationId: string;
  decision: PreFiscalDecision;
  canProceedToFiscalAdapter: boolean;
  route: 'kkt_fiscal' | 'npd_non_kkt' | 'unresolved';
  checks: PreFiscalCheckItem[];
  blockingCodes: string[];
  warningCodes: string[];
  resolution: TaxResolutionResultDto;
  idempotentReplay: boolean;
  createdAt: string;
}

export const confirmNeedsReviewSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(5, 'Укажите развёрнутую причину подтверждения NEEDS_REVIEW (минимум 5 символов)')
    .max(1000),
});

export type ConfirmNeedsReviewInput = z.infer<typeof confirmNeedsReviewSchema>;

export interface PreFiscalValidationLogDto {
  id: string;
  calculationId: string;
  idempotencyKey: string | null;
  documentType: TaxDocumentType;
  documentId: string;
  cashRegisterId: string | null;
  kktRegistrationId: string | null;
  decision: PreFiscalDecision;
  checks: PreFiscalCheckItem[];
  blockingCodes: string[];
  warningCodes: string[];
  ruleVersionIds: Record<string, unknown>;
  resolvedSnapshot: FutureTaxSnapshotContract | null;
  inputHash: string;
  actorUserId: string | null;
  actorName: string | null;
  initiatorType: 'user' | 'system';
  parentLogId: string | null;
  overriddenByUserId: string | null;
  overriddenByName: string | null;
  overrideReason: string | null;
  createdAt: string;
}

/* ----------------------------------------------------------------------------
 * 11. Overview & Health Readiness Response
 * ---------------------------------------------------------------------------- */

export interface TaxConfigChecklistItem {
  code: string;
  label: string;
  status: 'ok' | 'missing' | 'expired' | 'warning' | 'blocked';
  detail: string;
}

export interface TaxOverviewResponse {
  healthState: TaxConfigHealthState;
  profile: TaxpayerProfileDto | null;
  activeRegimes: Array<{
    assignmentId: string;
    regimeCode: TaxRegimeCode;
    regimeName: string;
    isPrimary: boolean;
    effectiveFrom: string;
    effectiveTo: string | null;
    usesKkt: boolean;
  }>;
  activeVatProfile: TaxVatProfileDto | null;
  counts: {
    regimes: number;
    regimeVersions: number;
    vatProfiles: number;
    activityTypes: number;
    activePatents: number;
    expiredPatents: number;
    assignments: number;
    productAttributesConfirmed: number;
    productAttributesUnclassifiedOrReview: number;
    ffdReferenceEntries: number;
    validationLogsTotal: number;
    validationLogsBlocked: number;
    validationLogsNeedsReview: number;
  };
  checklist: TaxConfigChecklistItem[];
  missingItems: string[];
  combinationValidation: {
    valid: boolean;
    error: string | null;
  };
  asOfDate: string;
  storeTimezone: string;
}
