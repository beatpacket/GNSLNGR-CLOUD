import { z } from 'zod';
import {
  FFD_VERSIONS,
  type FutureTaxSnapshotContract,
  OPERATION_SETTLEMENT_STATES,
  type PreFiscalValidationResultDto,
} from './taxes-stage4b0.ts';

/* ============================================================================
 * Stage 4B — Shared POS, KKT Registrations, Cash Shifts, Fiscal Receipts,
 * Transactional Outbox (fiscal_attempts) & Reconciliation Contracts
 * ============================================================================ */

export const KKT_ADAPTER_TYPES = [
  'unconfigured',
  'atol_web_v5_planned',
  'shtrih_m_planned',
  'evotor_planned',
  'custom_bridge_planned',
] as const;
export type KktAdapterType = (typeof KKT_ADAPTER_TYPES)[number];

export const KKT_CONNECTION_MODES = [
  'unconfigured',
  'local_usb',
  'lan_tcp',
  'cloud_kkt',
  'windows_bridge',
] as const;
export type KktConnectionMode = (typeof KKT_CONNECTION_MODES)[number];

export const KKT_REGISTRATION_STATUSES = [
  'active',
  're_registration_required',
  'expired',
  'suspended',
  'unverified',
] as const;
export type KktRegistrationStatus = (typeof KKT_REGISTRATION_STATUSES)[number];

export const KKT_HEALTH_STATUSES = [
  'unknown',
  'online',
  'offline',
  'error',
  'not_configured',
] as const;
export type KktHealthStatus = (typeof KKT_HEALTH_STATUSES)[number];

export const CASH_SHIFT_STATUSES = ['open', 'closed'] as const;
export type CashShiftStatus = (typeof CASH_SHIFT_STATUSES)[number];

export const CASH_SHIFT_KKT_STATES = [
  'not_verified',
  'opened_on_kkt',
  'closed_on_kkt',
  'kkt_unavailable',
  'mismatch',
] as const;
export type CashShiftKktState = (typeof CASH_SHIFT_KKT_STATES)[number];

export const CASH_SHIFT_RECONCILIATION_STATUSES = [
  'not_reconciled',
  'matched',
  'discrepancy',
  'kkt_unavailable',
] as const;
export type CashShiftReconciliationStatus = (typeof CASH_SHIFT_RECONCILIATION_STATUSES)[number];

export const CASH_SHIFT_OPERATION_TYPES = ['cash_in', 'cash_out'] as const;
export type CashShiftOperationType = (typeof CASH_SHIFT_OPERATION_TYPES)[number];

export const POS_PAYMENT_METHODS = ['cash', 'card', 'sbp'] as const;
export type PosPaymentMethod = (typeof POS_PAYMENT_METHODS)[number];

export const POS_PAYMENT_STATUSES = ['pending', 'confirmed', 'failed', 'refunded'] as const;
export type PosPaymentStatus = (typeof POS_PAYMENT_STATUSES)[number];

export const FISCAL_RECEIPT_KINDS = [
  'sell',
  'sell_refund',
  'non_fiscal_slip',
  'correction',
] as const;
export type FiscalReceiptKind = (typeof FISCAL_RECEIPT_KINDS)[number];

export const FISCAL_RECEIPT_STATUSES = [
  'not_required',
  'blocked_validation',
  'pending',
  'processing',
  'unknown_outcome',
  'requires_reconciliation',
  'fiscalized',
  'failed',
  'failed_before_dispatch',
] as const;
export type FiscalReceiptStatus = (typeof FISCAL_RECEIPT_STATUSES)[number];

export const FISCAL_ATTEMPT_STATES = [
  'pending',
  'processing',
  'sent_awaiting_ack',
  'confirmed',
  'failed_before_dispatch',
  'rejected_before_fd',
  'unknown_outcome',
  'requires_reconciliation',
  'reconciled_confirmed',
  'reconciled_not_fiscalized',
] as const;
export type FiscalAttemptState = (typeof FISCAL_ATTEMPT_STATES)[number];

export const FISCAL_JOB_STATUSES = [
  'pending',
  'processing',
  'completed',
  'awaiting_reconciliation',
  'failed_before_dispatch',
] as const;
export type FiscalJobStatus = (typeof FISCAL_JOB_STATUSES)[number];

export const POS_OPERATION_FISCAL_FILTERS = [
  'all',
  'not_started',
  'fiscalized',
  'failed',
  'unknown_outcome',
  'requires_reconciliation',
  'blocked_validation',
  'not_required',
] as const;
export type PosOperationFiscalFilter = (typeof POS_OPERATION_FISCAL_FILTERS)[number];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDateSchema = z.string().trim().regex(ISO_DATE_RE, 'Дата должна быть в формате YYYY-MM-DD');
const moneySchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, 'Сумма должна быть неотрицательным числом (до 2 знаков)');
const positiveMoneySchema = moneySchema.refine((v) => Number.parseFloat(v) > 0, {
  message: 'Сумма должна быть больше 0',
});
const uuidSchema = z.string().uuid('Ожидается корректный UUID');

/* ----------------------------------------------------------------------------
 * 1. Cash Registers & KKT Registrations (secret-free connection config)
 * ---------------------------------------------------------------------------- */

export const kktConnectionConfigSchema = z
  .object({
    endpointHost: z.string().trim().max(255).nullable().optional(),
    endpointPort: z.number().int().min(1).max(65535).nullable().optional(),
    devicePath: z.string().trim().max(255).nullable().optional(),
    timeoutMs: z.number().int().min(1000).max(60000).default(15000),
    /** Name of server-side process.env variable holding credentials — NEVER the raw secret */
    secretEnvVarName: z
      .string()
      .trim()
      .regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'Имя env-переменной должно быть в формате UPPER_SNAKE_CASE')
      .nullable()
      .optional(),
    ofdName: z.string().trim().max(160).nullable().optional(),
    ofdInn: z.string().trim().max(16).nullable().optional(),
  })
  .strict();

export type KktConnectionConfig = z.infer<typeof kktConnectionConfigSchema>;

export const createCashRegisterSchema = z.object({
  warehouseId: uuidSchema,
  code: z.string().trim().min(2, 'Укажите код кассы').max(48),
  name: z.string().trim().min(2, 'Укажите название кассы').max(160),
  locationAddress: z.string().trim().max(300).nullable().optional(),
  hardwareProfile: z.record(z.string(), z.unknown()).nullable().optional(),
  fiscalDeviceMeta: z.record(z.string(), z.unknown()).nullable().optional(),
  isActive: z.boolean().default(true),
});

export type CreateCashRegisterInput = z.infer<typeof createCashRegisterSchema>;

export const updateCashRegisterSchema = createCashRegisterSchema.partial().extend({
  expectedVersion: z.number().int().min(1).optional(),
});

export type UpdateCashRegisterInput = z.infer<typeof updateCashRegisterSchema>;

export const createKktRegistrationSchema = z
  .object({
    cashRegisterId: uuidSchema,
    rnm: z.string().trim().min(8, 'РНМ ККТ должен содержать минимум 8 символов').max(32),
    serialNumber: z.string().trim().min(4, 'Укажите заводской номер ККТ').max(64),
    fnSerial: z.string().trim().min(6, 'Укажите заводской номер ФН').max(32),
    vendorName: z.string().trim().min(2, 'Укажите производителя ККТ').max(120),
    modelName: z.string().trim().min(2, 'Укажите модель ККТ').max(120),
    adapterType: z.enum(KKT_ADAPTER_TYPES).default('unconfigured'),
    connectionMode: z.enum(KKT_CONNECTION_MODES).default('unconfigured'),
    connectionConfig: kktConnectionConfigSchema.default({ timeoutMs: 15000 }),
    ffdVersion: z.enum(FFD_VERSIONS),
    firmwareVersion: z.string().trim().max(64).nullable().optional(),
    registeredSnoMask1062: z
      .number()
      .int()
      .min(0)
      .max(255, 'Битовая маска СНО (тег 1062) должна быть от 0 до 255'),
    supportsVat22: z.boolean().default(false),
    supportsAusnBits: z.boolean().default(false),
    supportsMarking: z.boolean().default(false),
    validFrom: isoDateSchema,
    validTo: isoDateSchema.nullable().optional(),
    status: z.enum(KKT_REGISTRATION_STATUSES).default('unverified'),
    markVerified: z.boolean().default(false),
  })
  .refine((v) => !v.validTo || v.validTo >= v.validFrom, {
    message: 'Дата окончания срока регистрации/ФН не может быть раньше даты начала',
    path: ['validTo'],
  });

export type CreateKktRegistrationInput = z.infer<typeof createKktRegistrationSchema>;

export const updateKktRegistrationSchema = z
  .object({
    firmwareVersion: z.string().trim().max(64).nullable().optional(),
    adapterType: z.enum(KKT_ADAPTER_TYPES).optional(),
    connectionMode: z.enum(KKT_CONNECTION_MODES).optional(),
    connectionConfig: kktConnectionConfigSchema.optional(),
    ffdVersion: z.enum(FFD_VERSIONS).optional(),
    registeredSnoMask1062: z.number().int().min(0).max(255).optional(),
    supportsVat22: z.boolean().optional(),
    supportsAusnBits: z.boolean().optional(),
    supportsMarking: z.boolean().optional(),
    validTo: isoDateSchema.nullable().optional(),
    status: z.enum(KKT_REGISTRATION_STATUSES).optional(),
    markVerified: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).optional(),
  });

export type UpdateKktRegistrationInput = z.infer<typeof updateKktRegistrationSchema>;

export interface KktRegistrationDto {
  id: string;
  cashRegisterId: string;
  cashRegisterCode: string | null;
  cashRegisterName: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  rnm: string;
  serialNumber: string;
  fnSerial: string;
  vendorName: string;
  modelName: string;
  adapterType: KktAdapterType;
  connectionMode: KktConnectionMode;
  connectionConfig: KktConnectionConfig;
  ffdVersion: '1.05' | '1.1' | '1.2';
  firmwareVersion: string | null;
  registeredSnoMask1062: number;
  supportsVat22: boolean;
  supportsAusnBits: boolean;
  supportsMarking: boolean;
  validFrom: string;
  validTo: string | null;
  status: KktRegistrationStatus;
  lastHealthCheckAt: string | null;
  lastHealthStatus: KktHealthStatus;
  lastHealthMessage: string | null;
  verifiedAt: string | null;
  verifiedByUserId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface CashRegisterDto {
  id: string;
  warehouseId: string;
  warehouseName: string | null;
  code: string;
  name: string;
  locationAddress: string | null;
  isActive: boolean;
  version: number;
  activeKktRegistration: KktRegistrationDto | null;
  openShiftId: string | null;
  openShiftNumber: number | null;
  openShiftOpenedAt: string | null;
  openShiftOpenedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ----------------------------------------------------------------------------
 * 2. Cash Shifts & Cash Operations
 * ---------------------------------------------------------------------------- */

export const openCashShiftSchema = z.object({
  cashRegisterId: uuidSchema,
  openingCash: moneySchema.default('0.00'),
  maxDurationHours: z.number().int().min(1).max(24).default(24),
  idempotencyKey: z.string().trim().min(4).max(160),
});

export type OpenCashShiftInput = z.infer<typeof openCashShiftSchema>;

export const closeCashShiftSchema = z.object({
  actualCash: moneySchema,
  closingNote: z.string().trim().max(1000).nullable().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export type CloseCashShiftInput = z.infer<typeof closeCashShiftSchema>;

export const createCashShiftOperationSchema = z.object({
  operationType: z.enum(CASH_SHIFT_OPERATION_TYPES),
  amount: positiveMoneySchema,
  reason: z.string().trim().min(3, 'Укажите причину внесения/изъятия').max(500),
  idempotencyKey: z.string().trim().min(4).max(160),
});

export type CreateCashShiftOperationInput = z.infer<typeof createCashShiftOperationSchema>;

export interface CashShiftOperationDto {
  id: string;
  cashShiftId: string;
  operationType: CashShiftOperationType;
  amount: string;
  reason: string;
  actorUserId: string;
  actorName: string | null;
  idempotencyKey: string;
  createdAt: string;
}

export interface CashShiftDto {
  id: string;
  cashRegisterId: string;
  cashRegisterCode: string | null;
  cashRegisterName: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  kktRegistrationId: string | null;
  kktRnm: string | null;
  shiftNumber: number;
  kktShiftNumber: number | null;
  kktShiftState: CashShiftKktState;
  openedByUserId: string;
  openedByName: string | null;
  closedByUserId: string | null;
  closedByName: string | null;
  openedAt: string;
  closedAt: string | null;
  maxDurationHours: number;
  durationMinutes: number;
  isDurationExceeded: boolean;
  openingCash: string;
  expectedCash: string | null;
  actualCash: string | null;
  cashDiff: string | null;
  reconciliationStatus: CashShiftReconciliationStatus;
  status: CashShiftStatus;
  closingNote: string | null;
  version: number;
  totals: {
    salesCount: number;
    salesTotal: string;
    returnsCount: number;
    returnsTotal: string;
    cashSalesTotal: string;
    cardSalesTotal: string;
    sbpSalesTotal: string;
    cashRefundsTotal: string;
    cashInTotal: string;
    cashOutTotal: string;
    computedExpectedCash: string;
    fiscalizedReceiptsCount: number;
    unresolvedFiscalCount: number;
  };
  operations?: CashShiftOperationDto[];
}

/* ----------------------------------------------------------------------------
 * 3. POS Checkout (Sale & Return) + Fiscalization + Reconciliation
 * ---------------------------------------------------------------------------- */

export const posPaymentLegSchema = z.object({
  paymentMethod: z.enum(POS_PAYMENT_METHODS),
  amount: positiveMoneySchema,
  terminalProvider: z.string().trim().max(80).nullable().optional(),
  externalTxId: z.string().trim().max(120).nullable().optional(),
});

export type PosPaymentLegInput = z.infer<typeof posPaymentLegSchema>;

export const posCheckoutSaleLineSchema = z.object({
  productId: uuidSchema,
  qty: z.string().trim().regex(/^\d+(\.\d{1,3})?$/, 'Количество должно быть > 0'),
  unitPrice: moneySchema.nullable().optional(),
  discountPercent: z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/)
    .nullable()
    .optional(),
  priceOverrideReason: z.string().trim().max(500).nullable().optional(),
  markingCode: z.string().trim().max(256).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

export const posCheckoutSaleSchema = z.object({
  cashShiftId: uuidSchema,
  customerId: uuidSchema.nullable().optional(),
  payments: z.array(posPaymentLegSchema).min(1, 'Укажите хотя бы один способ оплаты'),
  lines: z.array(posCheckoutSaleLineSchema).min(1, 'Корзина не может быть пустой'),
  settlementState: z.enum(OPERATION_SETTLEMENT_STATES).default('full_settlement'),
  counterpartyType: z.enum(['individual', 'legal_entity', 'ip']).default('individual'),
  electronicReceiptContact: z.string().trim().max(160).nullable().optional(),
  requiresElectronicReceipt: z.boolean().default(false),
  confirmNegativeStock: z.boolean().default(false),
  preFiscalReviewConfirmationLogId: uuidSchema.nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().trim().min(6, 'Требуется idempotencyKey').max(160),
});

export type PosCheckoutSaleInput = z.infer<typeof posCheckoutSaleSchema>;

export const posCheckoutReturnLineSchema = z.object({
  originalSaleItemId: uuidSchema.nullable().optional(),
  productId: uuidSchema,
  qty: z.string().trim().regex(/^\d+(\.\d{1,3})?$/, 'Количество возврата должно быть > 0'),
  unitPrice: moneySchema.nullable().optional(),
  itemCondition: z.enum(['sellable', 'damaged', 'defective', 'unknown']).default('sellable'),
  restockDecision: z.enum(['restock', 'write_off', 'no_stock_effect']).default('restock'),
  note: z.string().trim().max(500).nullable().optional(),
});

export const posCheckoutReturnSchema = z.object({
  cashShiftId: uuidSchema,
  originalSaleId: uuidSchema.nullable().optional(),
  customerId: uuidSchema.nullable().optional(),
  refundPayments: z.array(posPaymentLegSchema).min(1, 'Укажите способ возврата средств'),
  lines: z.array(posCheckoutReturnLineSchema).min(1, 'Укажите позиции возврата'),
  reasonCode: z
    .enum([
      'defective',
      'wrong_size',
      'not_as_described',
      'changed_mind',
      'damaged_in_transit',
      'warranty',
      'other',
    ])
    .default('changed_mind'),
  reasonNote: z.string().trim().max(1000).nullable().optional(),
  electronicReceiptContact: z.string().trim().max(160).nullable().optional(),
  requiresElectronicReceipt: z.boolean().default(false),
  preFiscalReviewConfirmationLogId: uuidSchema.nullable().optional(),
  idempotencyKey: z.string().trim().min(6, 'Требуется idempotencyKey').max(160),
});

export type PosCheckoutReturnInput = z.infer<typeof posCheckoutReturnSchema>;

export const fiscalizeExistingDocumentSchema = z.object({
  documentType: z.enum(['sale', 'return']),
  documentId: uuidSchema,
  cashShiftId: uuidSchema,
  receiptKind: z.enum(['sell', 'sell_refund', 'correction']).optional(),
  correctionBasis: z
    .object({
      correctionType: z.enum(['self_initiated', 'fns_prescription']),
      basisDocumentDate: isoDateSchema,
      basisDocumentNumber: z.string().trim().min(1).max(120),
      reason: z.string().trim().min(5, 'Укажите законное основание чека коррекции').max(1000),
    })
    .nullable()
    .optional(),
  settlementState: z.enum(OPERATION_SETTLEMENT_STATES).default('full_settlement'),
  electronicReceiptContact: z.string().trim().max(160).nullable().optional(),
  requiresElectronicReceipt: z.boolean().default(false),
  preFiscalReviewConfirmationLogId: uuidSchema.nullable().optional(),
  idempotencyKey: z.string().trim().min(6).max(160),
});

export type FiscalizeExistingDocumentInput = z.infer<typeof fiscalizeExistingDocumentSchema>;

export const reconcileFiscalAttemptSchema = z
  .object({
    outcome: z.enum(['confirmed_fiscalized', 'confirmed_not_fiscalized']),
    reconciliationNote: z
      .string()
      .trim()
      .min(5, 'Укажите основание сверки ФН/ОФД (минимум 5 символов)')
      .max(1000),
    fnNumber: z.string().trim().min(6).max(32).nullable().optional(),
    fdNumber: z.string().trim().min(1).max(32).nullable().optional(),
    fpdCode: z.string().trim().min(4).max(32).nullable().optional(),
    ofdUrl: z
      .string()
      .trim()
      .url('Некорректный URL ОФД')
      .refine((u) => u.startsWith('https://') || u.startsWith('http://'), {
        message: 'URL ОФД должен начинаться с https:// или http://',
      })
      .nullable()
      .optional(),
    fiscalDocumentDatetime: z.string().trim().nullable().optional(),
    verificationSource: z.enum(['fn_archive', 'ofd_portal', 'kkt_status_query', 'paper_receipt']),
  })
  .refine(
    (v) =>
      v.outcome !== 'confirmed_fiscalized' ||
      (Boolean(v.fnNumber) && Boolean(v.fdNumber) && Boolean(v.fpdCode)),
    {
      message: 'Для подтверждения фискализации обязательны ФН, ФД и ФПД',
      path: ['fnNumber'],
    },
  );

export type ReconcileFiscalAttemptInput = z.infer<typeof reconcileFiscalAttemptSchema>;

export const retryFiscalReceiptSchema = z.object({
  idempotencyKey: z.string().trim().min(6).max(160),
  preFiscalReviewConfirmationLogId: uuidSchema.nullable().optional(),
});

export type RetryFiscalReceiptInput = z.infer<typeof retryFiscalReceiptSchema>;

export interface FiscalAttemptDto {
  id: string;
  fiscalReceiptId: string;
  attemptNo: number;
  idempotencyKey: string;
  requestSha256: string;
  adapterType: string;
  dispatchState: FiscalAttemptState;
  sentAt: string | null;
  ackAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  reconciledByUserId: string | null;
  reconciledByName: string | null;
  reconciledAt: string | null;
  reconciliationNote: string | null;
  createdAt: string;
}

export interface FiscalReceiptDto {
  id: string;
  documentType: 'sale' | 'return';
  documentId: string;
  documentNumber: string | null;
  originalFiscalReceiptId: string | null;
  cashShiftId: string | null;
  kktRegistrationId: string | null;
  kktRnm: string | null;
  preFiscalValidationLogId: string | null;
  receiptKind: FiscalReceiptKind;
  fiscalStatus: FiscalReceiptStatus;
  totalAmount: string;
  fnNumber: string | null;
  fdNumber: string | null;
  fpdCode: string | null;
  ofdUrl: string | null;
  fiscalDocumentDatetime: string | null;
  taxSnapshot: FutureTaxSnapshotContract | null;
  correctionBasis: Record<string, unknown> | null;
  fiscalizedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  attempts: FiscalAttemptDto[];
}

export interface PosPaymentTransactionDto {
  id: string;
  cashShiftId: string;
  documentType: 'sale' | 'return';
  documentId: string;
  paymentMethod: PosPaymentMethod;
  amount: string;
  status: PosPaymentStatus;
  terminalProvider: string | null;
  externalTxId: string | null;
  createdAt: string;
}

export interface PosCheckoutResultDto {
  documentType: 'sale' | 'return';
  documentId: string;
  documentNumber: string;
  operationalStatus: string;
  operationalPosted: boolean;
  totalAmount: string;
  payments: PosPaymentTransactionDto[];
  fiscalized: boolean;
  fiscalStatus: FiscalReceiptStatus | 'not_started';
  fiscalReceipt: FiscalReceiptDto | null;
  latestAttempt: FiscalAttemptDto | null;
  preFiscalValidation: PreFiscalValidationResultDto | null;
  warnings: string[];
  fiscalNotice: string | null;
  idempotentReplay: boolean;
}

export interface PosOperationListItemDto {
  documentType: 'sale' | 'return';
  documentId: string;
  documentNumber: string;
  documentDate: string;
  operationalStatus: string;
  totalAmount: string;
  paymentMethodSummary: string | null;
  customerName: string | null;
  warehouseId: string;
  warehouseName: string | null;
  cashShiftId: string | null;
  fiscalStatus: FiscalReceiptStatus | 'not_started';
  fiscalReceiptId: string | null;
  fnNumber: string | null;
  fdNumber: string | null;
  fpdCode: string | null;
  hasUnresolvedAttempt: boolean;
  latestErrorMessage: string | null;
  itemsCount?: number;
  itemsPreview?: Array<{ productName: string; qty: string; lineTotal: string }>;
}

export interface PosWorkspaceContextResponse {
  registers: CashRegisterDto[];
  activeShift: CashShiftDto | null;
  lastClosedShift?: CashShiftDto | null;
  fiscalMode: string;
  posWebEnabled: boolean;
  reconciliationQueueCount: number;
  unknownOutcomeCount: number;
  failedFiscalCount: number;
}
