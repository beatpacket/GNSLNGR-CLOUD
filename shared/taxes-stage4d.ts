import { z } from 'zod';

/* ============================================================================
 * Stage 4D.1 — Shared Types & Zod Contracts for RF Tax Registers,
 * Reconciliations, and Separate Non-KKT NPD Journal (422-FZ / BR-110)
 * ============================================================================ */

export const TAX_PERIOD_TYPES = ['month', 'quarter', 'half_year', 'nine_months', 'year'] as const;
export type TaxPeriodType = (typeof TAX_PERIOD_TYPES)[number];

export const TAX_PERIOD_STATUSES = ['open', 'closed', 'locked'] as const;
export type TaxPeriodStatus = (typeof TAX_PERIOD_STATUSES)[number];

export const TAX_EVENT_TYPES = [
  'income',
  'income_reversal',
  'prepayment_income',
  'expense_goods_resale',
  'expense_other',
  'expense_acquiring_fee',
  'expense_reversal',
  'non_deductible_writeoff',
  'patent_event',
] as const;
export type TaxEventType = (typeof TAX_EVENT_TYPES)[number];

export const TAX_EVENT_ORIGINS = ['erp', 'manual_adjustment'] as const;
export type TaxEventOrigin = (typeof TAX_EVENT_ORIGINS)[number];

export const TAX_CALCULATION_RUN_KINDS = [
  'regular',
  'recalculation',
  'correction',
  'patent_loss_recalc',
] as const;
export type TaxCalculationRunKind = (typeof TAX_CALCULATION_RUN_KINDS)[number];

export const TAX_CALCULATION_RUN_STATUSES = ['queued', 'running', 'completed', 'failed'] as const;
export type TaxCalculationRunStatus = (typeof TAX_CALCULATION_RUN_STATUSES)[number];

export const TAX_REGISTER_TYPES = [
  'kudir_usn',
  'kud_psn',
  'separate_accounting',
  'resale_pending_expenses',
  'kudir_osno_v2',
  'kudir_eshn_v2',
  'vat_sales_book_v2',
  'vat_purchases_book_v2',
] as const;
export type TaxRegisterType = (typeof TAX_REGISTER_TYPES)[number];

export const TAX_DEDUCTIBILITY_STATUSES = [
  'deductible',
  'non_deductible',
  'pending',
  'allocated',
] as const;
export type TaxDeductibilityStatus = (typeof TAX_DEDUCTIBILITY_STATUSES)[number];

export const TAX_RECONCILIATION_TYPES = [
  'erp_vs_kkt_ofd',
  'erp_vs_bank',
  'income_limits',
  'patent_threshold',
  'separate_accounting_shares',
  'unknown_fiscal_outcomes',
] as const;
export type TaxReconciliationType = (typeof TAX_RECONCILIATION_TYPES)[number];

export const TAX_RECONCILIATION_STATUSES = ['matched', 'warning', 'discrepancy', 'resolved'] as const;
export type TaxReconciliationStatus = (typeof TAX_RECONCILIATION_STATUSES)[number];

export const NPD_RECEIPT_STATUSES = [
  'pending_manual_registration',
  'registered_externally',
  'cancelled_externally',
  'blocked_resale',
] as const;
export type NpdReceiptStatus = (typeof NPD_RECEIPT_STATUSES)[number];

export const NPD_COUNTERPARTY_TYPES = ['individual', 'legal_entity', 'ip'] as const;
export type NpdCounterpartyType = (typeof NPD_COUNTERPARTY_TYPES)[number];

export const KUDIR_USN_FORMAT_VERSION = 'ea-7-3-816-2024' as const;
export const KUD_PSN_FORMAT_VERSION = 'ea-7-3-816-2024-psn' as const;

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата должна быть в формате YYYY-MM-DD');

const moneyStringSchema = z
  .string()
  .trim()
  .regex(/^-?\d+(\.\d{1,2})?$/, 'Ожидается денежная сумма с точностью до копеек (например 1250.50)');

const positiveMoneyStringSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, 'Ожидается положительная денежная сумма')
  .refine((v) => Number(v) > 0, 'Сумма должна быть больше 0');

export const createTaxPeriodSchema = z
  .object({
    periodType: z.enum(TAX_PERIOD_TYPES),
    periodCode: z.string().trim().min(2).max(40),
    dateFrom: isoDateSchema,
    dateTo: isoDateSchema,
  })
  .refine((v) => v.dateTo >= v.dateFrom, {
    message: 'dateTo не может быть раньше dateFrom',
    path: ['dateTo'],
  });

export const lockOrReopenTaxPeriodSchema = z.object({
  action: z.enum(['close', 'lock', 'reopen']),
  reason: z.string().trim().min(3, 'Укажите причину (минимум 3 символа)').max(500).optional(),
});

export const createManualTaxEventSchema = z.object({
  eventType: z.enum(TAX_EVENT_TYPES),
  operationDate: z.string().trim().min(10),
  paymentDate: z.string().trim().min(10).nullable().optional(),
  recognitionDate: isoDateSchema.nullable().optional(),
  amount: moneyStringSchema,
  vatAmount: moneyStringSchema.nullable().optional(),
  taxRegimeId: z.string().uuid(),
  taxRegimeVersionId: z.string().uuid(),
  taxVatProfileId: z.string().uuid().nullable().optional(),
  patentId: z.string().uuid().nullable().optional(),
  activityTypeId: z.string().uuid().nullable().optional(),
  sourceDocumentType: z.string().trim().min(1).max(60).default('manual_adjustment'),
  sourceDocumentId: z.string().uuid(),
  reason: z.string().trim().min(3, 'Укажите основание ручной корректировки').max(500),
  reversalOfEventId: z.string().uuid().nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160),
});

export const ingestTaxEventsSchema = z.object({
  taxPeriodId: z.string().uuid(),
  dateFrom: isoDateSchema.optional(),
  dateTo: isoDateSchema.optional(),
});

export const runTaxCalculationSchema = z.object({
  taxPeriodId: z.string().uuid(),
  runKind: z.enum(TAX_CALCULATION_RUN_KINDS).default('regular'),
  reason: z.string().trim().max(500).optional(),
});

export const resolveTaxReconciliationSchema = z.object({
  resolutionNote: z.string().trim().min(3, 'Укажите комментарий по сверке').max(500),
});

export const createNpdIncomeReceiptSchema = z.object({
  sourceDocumentType: z.enum(['sale', 'return']),
  sourceDocumentId: z.string().uuid(),
  counterpartyType: z.enum(NPD_COUNTERPARTY_TYPES),
  operationAmount: positiveMoneyStringSchema,
  paymentDate: isoDateSchema,
  isResaleGoods: z.boolean().default(false),
  note: z.string().trim().max(500).nullable().optional(),
});

export const markNpdReceiptRegisteredSchema = z.object({
  externalReceiptUuid: z.string().trim().min(3, 'Укажите UUID/номер чека из «Мой налог»').max(120),
  registeredAt: z.string().trim().min(10).optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

export const markNpdReceiptCancelledSchema = z.object({
  cancelledReason: z.string().trim().min(3, 'Укажите причину аннулирования чека').max(500),
});

export interface TaxPeriodDto {
  id: string;
  taxpayerProfileId: string;
  periodType: TaxPeriodType;
  periodCode: string;
  dateFrom: string;
  dateTo: string;
  status: TaxPeriodStatus;
  lockedByUserId: string | null;
  lockedAt: string | null;
  reopenReason: string | null;
  createdAt: string;
}

export interface TaxEventDto {
  id: string;
  taxpayerProfileId: string;
  eventType: TaxEventType;
  operationDate: string;
  paymentDate: string | null;
  recognitionDate: string | null;
  amount: string;
  vatAmount: string | null;
  taxRegimeId: string;
  taxRegimeCode: string | null;
  taxRegimeVersionId: string;
  taxVatProfileId: string | null;
  patentId: string | null;
  activityTypeId: string | null;
  sourceDocumentType: string;
  sourceDocumentId: string;
  sourceLineId: string | null;
  fiscalReceiptId: string | null;
  npdIncomeReceiptId: string | null;
  ruleResolutionSnapshot: Record<string, unknown>;
  isReversal: boolean;
  reversalOfEventId: string | null;
  idempotencyKey: string;
  sourceOrigin: TaxEventOrigin;
  createdAt: string;
}

export interface TaxCalculationRunDto {
  id: string;
  taxpayerProfileId: string;
  taxPeriodId: string;
  runKind: TaxCalculationRunKind;
  status: TaxCalculationRunStatus;
  isCurrent: boolean;
  supersedesRunId: string | null;
  inputWatermarkAt: string;
  summaryJson: Record<string, unknown> | null;
  reason: string | null;
  triggeredByUserId: string | null;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}

export interface TaxRegisterDto {
  id: string;
  taxPeriodId: string;
  calculationRunId: string;
  registerType: TaxRegisterType;
  taxRegimeId: string | null;
  totalsJson: Record<string, unknown>;
  formatVersion: string;
  generatedAt: string;
}

export interface TaxRegisterEntryDto {
  id: string;
  taxRegisterId: string;
  taxEventId: string | null;
  entrySeq: number;
  entryDate: string;
  docBasisText: string;
  description: string;
  incomeAmount: string;
  expenseAmount: string;
  pendingExpenseAmount: string;
  allocationSharePct: string | null;
  deductibilityStatus: TaxDeductibilityStatus;
  metaJson: Record<string, unknown> | null;
}

export interface TaxReconciliationDto {
  id: string;
  taxPeriodId: string;
  reconciliationType: TaxReconciliationType;
  status: TaxReconciliationStatus;
  expectedAmount: string | null;
  actualAmount: string | null;
  diffAmount: string | null;
  detailsJson: Record<string, unknown> | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
}

export interface NpdIncomeReceiptDto {
  id: string;
  taxpayerProfileId: string;
  sourceDocumentType: 'sale' | 'return';
  sourceDocumentId: string;
  counterpartyType: NpdCounterpartyType;
  operationAmount: string;
  paymentDate: string;
  appliedRatePct: string;
  status: NpdReceiptStatus;
  externalReceiptUuid: string | null;
  registeredAt: string | null;
  cancelledReason: string | null;
  note: string | null;
  createdAt: string;
}
