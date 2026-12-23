import { z } from 'zod';

/* ============================================================================
 * Stage 4C — Financial Management (Operational Management Accounting)
 * Strictly accounting_scope = 'management' (no tax registers / КУДиР / РСБУ).
 * ============================================================================ */

export const FINANCIAL_ACCOUNT_TYPES = [
  'cash_register',
  'bank_account',
  'acquiring_transit',
  'other',
] as const;
export type FinancialAccountType = (typeof FINANCIAL_ACCOUNT_TYPES)[number];

export const FINANCIAL_CATEGORY_KINDS = ['income', 'expense'] as const;
export type FinancialCategoryKind = (typeof FINANCIAL_CATEGORY_KINDS)[number];

export const FINANCIAL_CATEGORY_GROUPS = [
  'operating_income',
  'operating_expense',
  'acquiring_fee',
  'other_income',
  'other_expense',
  'settlement',
] as const;
export type FinancialCategoryGroup = (typeof FINANCIAL_CATEGORY_GROUPS)[number];

export const PAYMENT_DIRECTIONS = ['inflow', 'outflow', 'internal_transfer'] as const;
export type PaymentDirection = (typeof PAYMENT_DIRECTIONS)[number];

export const PAYMENT_METHODS = ['cash', 'card', 'sbp', 'bank_transfer', 'other'] as const;
export type FinancePaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ['draft', 'pending_review', 'posted', 'cancelled'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const ACQUIRING_FEE_STATUSES = [
  'not_applicable',
  'factual',
  'estimated_not_accounting',
  'unknown',
] as const;
export type AcquiringFeeStatus = (typeof ACQUIRING_FEE_STATUSES)[number];

export const OBLIGATION_TYPES = [
  'supplier_payable',
  'third_party_expense_payable',
  'customer_receivable',
  'customer_prepayment',
  'customer_refund_payable',
  'supplier_refund_receivable',
] as const;
export type FinancialObligationType = (typeof OBLIGATION_TYPES)[number];

export const OBLIGATION_STATUSES = [
  'open',
  'partially_settled',
  'settled',
  'cancelled',
] as const;
export type FinancialObligationStatus = (typeof OBLIGATION_STATUSES)[number];

export const OBLIGATION_SOURCE_DOC_TYPES = [
  'purchase_receipt',
  'sale',
  'return',
  'online_order',
  'manual',
] as const;
export type ObligationSourceDocumentType = (typeof OBLIGATION_SOURCE_DOC_TYPES)[number];

export const FINANCIAL_COUNTERPARTY_TYPES = ['supplier', 'customer', 'other'] as const;
export type FinancialCounterpartyType = (typeof FINANCIAL_COUNTERPARTY_TYPES)[number];

export const FINANCIAL_ENTRY_TYPES = [
  'revenue',
  'refund_adjustment',
  'cogs',
  'cogs_refund',
  'acquiring_fee',
  'operating_expense',
  'other_income',
  'other_expense',
] as const;
export type FinancialEntryType = (typeof FINANCIAL_ENTRY_TYPES)[number];

export const FINANCIAL_VALUATION_STATUSES = [
  'factual',
  'incomplete_cost',
  'estimated_not_accounting',
] as const;
export type FinancialValuationStatus = (typeof FINANCIAL_VALUATION_STATUSES)[number];

export const FINANCIAL_ENTRY_SOURCE_TYPES = [
  'sale',
  'return',
  'payment',
  'pos_payment_transaction',
  'manual',
] as const;
export type FinancialEntrySourceType = (typeof FINANCIAL_ENTRY_SOURCE_TYPES)[number];

export const CASHFLOW_GRANULARITIES = ['day', 'month'] as const;
export type CashflowGranularity = (typeof CASHFLOW_GRANULARITIES)[number];

/* -------------------------------------------------------------------------- */
/* Reusable Validation Primitives                                             */
/* -------------------------------------------------------------------------- */

const moneyDecimalSchema = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,2})?$/, 'Ожидается неотрицательная денежная сумма (до 2 знаков)');

const signedMoneyDecimalSchema = z
  .string()
  .trim()
  .regex(/^-?\d+(?:\.\d{1,2})?$/, 'Ожидается денежная сумма (до 2 знаков)');

const positiveMoneySchema = moneyDecimalSchema.refine(
  (v) => Number(v) > 0,
  'Сумма должна быть строго больше 0',
);

const ratePctSchema = z
  .string()
  .trim()
  .regex(/^\d{1,3}(?:\.\d{1,2})?$/, 'Ожидается процент от 0 до 100')
  .refine((v) => Number(v) >= 0 && Number(v) <= 100, 'Процент должен быть от 0 до 100');

const isoDateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ожидается дата в формате YYYY-MM-DD');

const isoDatetimeOrDateSchema = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Некорректная дата/время');

/* -------------------------------------------------------------------------- */
/* Accounts & Categories Zod Schemas                                          */
/* -------------------------------------------------------------------------- */

export const createFinancialAccountSchema = z
  .object({
    code: z.string().trim().min(1, 'Укажите код счёта').max(64),
    name: z.string().trim().min(1, 'Укажите название счёта').max(160),
    accountType: z.enum(FINANCIAL_ACCOUNT_TYPES),
    currency: z.string().trim().length(3).default('RUB'),
    openingBalance: signedMoneyDecimalSchema.default('0.00'),
    openingBalanceDate: isoDateOnlySchema.nullable().optional(),
    openingBalanceConfirmed: z.boolean().default(false),
    linkedCashRegisterId: z.string().uuid().nullable().optional(),
    bankName: z.string().trim().max(160).nullable().optional(),
    accountNumberLast4: z
      .string()
      .trim()
      .regex(/^\d{4}$/, 'Укажите ровно 4 последние цифры номера счёта')
      .nullable()
      .optional(),
    acquiringFeeRatePct: ratePctSchema.nullable().optional(),
    acquiringFeeFixed: moneyDecimalSchema.nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const openingNum = Number(data.openingBalance);
    if (openingNum !== 0) {
      if (!data.openingBalanceConfirmed) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['openingBalanceConfirmed'],
          message: 'Ненулевой начальный остаток требует явного подтверждения факта',
        });
      }
      if (!data.openingBalanceDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['openingBalanceDate'],
          message: 'Укажите дату подтверждённого начального остатка',
        });
      }
    }
  });

export const updateFinancialAccountSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(160).optional(),
  linkedCashRegisterId: z.string().uuid().nullable().optional(),
  bankName: z.string().trim().max(160).nullable().optional(),
  accountNumberLast4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, 'Укажите ровно 4 последние цифры')
    .nullable()
    .optional(),
  acquiringFeeRatePct: ratePctSchema.nullable().optional(),
  acquiringFeeFixed: moneyDecimalSchema.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const archiveFinancialAccountSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(2, 'Укажите причину архивирования').max(500),
});

export const createFinancialCategorySchema = z.object({
  code: z.string().trim().min(1, 'Укажите код статьи').max(64),
  name: z.string().trim().min(1, 'Укажите название статьи').max(160),
  kind: z.enum(FINANCIAL_CATEGORY_KINDS),
  categoryGroup: z.enum(FINANCIAL_CATEGORY_GROUPS),
  parentId: z.string().uuid().nullable().optional(),
  isOperating: z.boolean().default(true),
});

export const updateFinancialCategorySchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(160).optional(),
  categoryGroup: z.enum(FINANCIAL_CATEGORY_GROUPS).optional(),
  isOperating: z.boolean().optional(),
});

/* -------------------------------------------------------------------------- */
/* Payments & Allocations Zod Schemas                                         */
/* -------------------------------------------------------------------------- */

export const createPaymentSchema = z
  .object({
    direction: z.enum(PAYMENT_DIRECTIONS),
    accountId: z.string().uuid('Выберите денежный счёт'),
    toAccountId: z.string().uuid().nullable().optional(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    amount: positiveMoneySchema,
    grossAmount: positiveMoneySchema.nullable().optional(),
    acquiringFeeAmount: moneyDecimalSchema.nullable().optional(),
    acquiringFeeStatus: z.enum(ACQUIRING_FEE_STATUSES).default('not_applicable'),
    acquiringFeeRatePct: ratePctSchema.nullable().optional(),
    posPaymentTransactionId: z.string().uuid().nullable().optional(),
    cashShiftId: z.string().uuid().nullable().optional(),
    paymentDate: isoDatetimeOrDateSchema,
    counterpartyType: z.enum(FINANCIAL_COUNTERPARTY_TYPES).nullable().optional(),
    counterpartyId: z.string().uuid().nullable().optional(),
    counterpartyNameSnapshot: z.string().trim().max(200).nullable().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    purpose: z.string().trim().max(500).nullable().optional(),
    sourceDocumentType: z.enum(OBLIGATION_SOURCE_DOC_TYPES).nullable().optional(),
    sourceDocumentId: z.string().uuid().nullable().optional(),
    comment: z.string().trim().max(1000).nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
    postImmediately: z.boolean().default(false),
    allocations: z
      .array(
        z.object({
          obligationId: z.string().uuid(),
          allocatedAmount: positiveMoneySchema,
        }),
      )
      .max(50)
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.direction === 'internal_transfer') {
      if (!data.toAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['toAccountId'],
          message: 'Для внутреннего перемещения выберите счёт-получатель (BR-054)',
        });
      } else if (data.toAccountId === data.accountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['toAccountId'],
          message: 'Счёт-отправитель и счёт-получатель не могут совпадать (BR-054)',
        });
      }
      if (data.allocations && data.allocations.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['allocations'],
          message: 'Внутреннее перемещение нельзя разносить по обязательствам контрагентов',
        });
      }
    } else if (data.toAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['toAccountId'],
        message: 'Счёт-получатель указывается только для внутреннего перемещения',
      });
    }

    if (data.acquiringFeeStatus === 'factual' && !data.acquiringFeeAmount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['acquiringFeeAmount'],
        message: 'Для фактической комиссии эквайринга укажите её точную сумму (BR-055)',
      });
    }
  });

export const postPaymentSchema = z.object({
  expectedVersion: z.number().int().min(1),
});

export const cancelPaymentSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Укажите причину отмены платежа').max(500),
});

export const createPaymentAllocationSchema = z.object({
  paymentId: z.string().uuid(),
  obligationId: z.string().uuid(),
  allocatedAmount: positiveMoneySchema,
});

export const reversePaymentAllocationSchema = z.object({
  reason: z.string().trim().min(3, 'Укажите причину отмены разнесения').max(500),
});

/* -------------------------------------------------------------------------- */
/* Obligations & Management Entries Zod Schemas                               */
/* -------------------------------------------------------------------------- */

export const createObligationSchema = z.object({
  obligationType: z.enum(OBLIGATION_TYPES),
  counterpartyType: z.enum(FINANCIAL_COUNTERPARTY_TYPES),
  counterpartyId: z.string().uuid().nullable().optional(),
  counterpartyNameSnapshot: z.string().trim().min(1, 'Укажите контрагента').max(200),
  sourceDocumentType: z.enum(OBLIGATION_SOURCE_DOC_TYPES).default('manual'),
  sourceDocumentId: z.string().uuid().nullable().optional(),
  amountTotal: positiveMoneySchema,
  occurredAt: isoDatetimeOrDateSchema,
  dueDate: isoDateOnlySchema.nullable().optional(),
  comment: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

export const cancelObligationSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Укажите причину отмены обязательства').max(500),
});

export const syncFinanceFromDocsSchema = z.object({
  dateFrom: isoDateOnlySchema.optional(),
  dateTo: isoDateOnlySchema.optional(),
  limit: z.number().int().min(1).max(500).default(200),
});

export const createManagementEntrySchema = z.object({
  entryDate: isoDatetimeOrDateSchema,
  entryType: z.enum(['operating_expense', 'other_income', 'other_expense', 'acquiring_fee']),
  valuationStatus: z.enum(['factual', 'estimated_not_accounting']).default('factual'),
  categoryId: z.string().uuid('Выберите финансовую статью'),
  amount: positiveMoneySchema,
  comment: z.string().trim().min(2, 'Добавьте пояснение к начислению').max(1000),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

export const reverseManagementEntrySchema = z.object({
  reason: z.string().trim().min(3, 'Укажите причину сторнирования записи').max(500),
});

/* -------------------------------------------------------------------------- */
/* DTOs                                                                       */
/* -------------------------------------------------------------------------- */

export interface FinancialAccountDto {
  id: string;
  code: string;
  name: string;
  accountType: FinancialAccountType;
  currency: string;
  openingBalance: string;
  openingBalanceDate: string | null;
  openingBalanceConfirmed: boolean;
  currentBalance: string;
  linkedCashRegisterId: string | null;
  linkedCashRegisterName: string | null;
  bankName: string | null;
  accountNumberLast4: string | null;
  acquiringFeeRatePct: string | null;
  acquiringFeeFixed: string | null;
  notes: string | null;
  isActive: boolean;
  archivedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface FinancialCategoryDto {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  kind: FinancialCategoryKind;
  categoryGroup: FinancialCategoryGroup;
  isOperating: boolean;
  isSystem: boolean;
  isActive: boolean;
  archivedAt: string | null;
  usageCount: number;
  version: number;
}

export interface PaymentAllocationDto {
  id: string;
  paymentId: string;
  paymentNumber: string;
  paymentDate: string;
  obligationId: string;
  obligationNumber: string;
  obligationType: FinancialObligationType;
  counterpartyName: string | null;
  allocatedAmount: string;
  status: 'active' | 'reversed';
  reversedAt: string | null;
  reverseReason: string | null;
  createdAt: string;
}

export interface PaymentDto {
  id: string;
  paymentNumber: string;
  direction: PaymentDirection;
  accountId: string;
  accountName: string;
  accountType: FinancialAccountType;
  toAccountId: string | null;
  toAccountName: string | null;
  paymentMethod: FinancePaymentMethod;
  currency: string;
  amount: string;
  grossAmount: string | null;
  acquiringFeeAmount: string | null;
  acquiringFeeStatus: AcquiringFeeStatus;
  acquiringFeeRatePct: string | null;
  acquiringDiscrepancyAmount: string | null;
  posPaymentTransactionId: string | null;
  cashShiftId: string | null;
  paymentDate: string;
  status: PaymentStatus;
  counterpartyType: FinancialCounterpartyType | null;
  counterpartyId: string | null;
  counterpartyName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  purpose: string | null;
  sourceDocumentType: string | null;
  sourceDocumentId: string | null;
  allocatedAmount: string;
  unallocatedAmount: string;
  comment: string | null;
  source: 'erp' | 'cloudshop';
  externalId: string | null;
  version: number;
  createdAt: string;
  postedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface PaymentDetailDto extends PaymentDto {
  allocations: PaymentAllocationDto[];
}

export interface FinancialObligationDto {
  id: string;
  obligationNumber: string;
  obligationType: FinancialObligationType;
  counterpartyType: FinancialCounterpartyType;
  counterpartyId: string | null;
  counterpartyName: string | null;
  sourceDocumentType: ObligationSourceDocumentType;
  sourceDocumentId: string | null;
  sourceDocumentNumber: string | null;
  currency: string;
  amountTotal: string;
  amountSettled: string;
  amountRemaining: string;
  occurredAt: string;
  dueDate: string | null;
  isOverdue: boolean;
  overdueDays: number;
  status: FinancialObligationStatus;
  source: 'erp' | 'cloudshop';
  comment: string | null;
  version: number;
  createdAt: string;
}

export interface FinancialObligationDetailDto extends FinancialObligationDto {
  allocations: PaymentAllocationDto[];
}

export interface FinancialEntryDto {
  id: string;
  entryDate: string;
  accountingScope: 'management';
  entryType: FinancialEntryType;
  valuationStatus: FinancialValuationStatus;
  categoryId: string | null;
  categoryName: string | null;
  amount: string;
  currency: string;
  sourceDocumentType: FinancialEntrySourceType;
  sourceDocumentId: string;
  source: 'erp' | 'cloudshop';
  isReversal: boolean;
  reversalOfEntryId: string | null;
  comment: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

export interface CashflowAccountRowDto {
  accountId: string;
  accountName: string;
  accountType: FinancialAccountType;
  openingBalance: string;
  inflowAmount: string;
  outflowAmount: string;
  internalTransferIn: string;
  internalTransferOut: string;
  netChange: string;
  closingBalance: string;
}

export interface CashflowCategoryRowDto {
  categoryId: string | null;
  categoryCode: string;
  categoryName: string;
  direction: 'inflow' | 'outflow';
  amount: string;
  paymentsCount: number;
}

export interface CashflowPeriodRowDto {
  bucketKey: string;
  inflowAmount: string;
  outflowAmount: string;
  internalTransferVolume: string;
  netOperatingCashflow: string;
}

export interface CashflowReportDto {
  dateFrom: string;
  dateTo: string;
  granularity: CashflowGranularity;
  currency: string;
  openingBalance: string;
  totalInflow: string;
  totalOutflow: string;
  internalTransfersVolume: string;
  netCashflow: string;
  closingBalance: string;
  postedPaymentsCount: number;
  byAccount: CashflowAccountRowDto[];
  byCategory: CashflowCategoryRowDto[];
  byPeriod: CashflowPeriodRowDto[];
  disclaimer: string;
}

export interface ManagementProfitLossDto {
  dateFrom: string;
  dateTo: string;
  accountingScope: 'management';
  currency: string;
  costVisible: boolean;
  grossRevenue: string;
  returnsAmount: string;
  netRevenue: string;
  factualFifoCogs: string | null;
  grossProfit: string | null;
  grossMarginPct: string | null;
  acquiringFeesFactual: string;
  acquiringFeesEstimated: string;
  operatingExpenses: string;
  otherIncome: string;
  otherExpenses: string;
  managementOperatingResult: string | null;
  managementNetResultBeforeTax: string | null;
  costCoverage: {
    salesCount: number;
    fullCostSalesCount: number;
    partialCostSalesCount: number;
    missingCostSalesCount: number;
    revenueWithFullCost: string;
    revenueWithUnknownCost: string;
    fullCostCoveragePct: string | null;
    hasIncompleteCost: boolean;
  };
  dataBreakdown: {
    erpSalesCount: number;
    cloudshopSalesCount: number;
    erpReturnsCount: number;
    cloudshopReturnsCount: number;
    managementEntriesCount: number;
  };
  byExpenseCategory: Array<{
    categoryId: string | null;
    categoryName: string;
    amount: string;
    valuationStatus: FinancialValuationStatus;
  }>;
  taxNotice: string;
  disclaimer: string;
}

export interface FinanceOverviewDto {
  dateFrom: string;
  dateTo: string;
  currency: string;
  costVisible: boolean;
  totalCashBalance: string;
  accountsCount: number;
  accountsSummary: Array<{
    id: string;
    name: string;
    accountType: FinancialAccountType;
    currentBalance: string;
  }>;
  periodInflow: string;
  periodOutflow: string;
  periodNetCashflow: string;
  receivablesTotal: string;
  payablesTotal: string;
  customerPrepaymentsTotal: string;
  overdueReceivablesTotal: string;
  overduePayablesTotal: string;
  overdueCount: number;
  periodNetRevenue: string;
  periodFactualCogs: string | null;
  periodGrossProfit: string | null;
  periodGrossMarginPct: string | null;
  periodAcquiringFeesFactual: string;
  periodAcquiringFeesEstimated: string;
  periodOperatingExpenses: string;
  unsettledPosTxCount: number;
  hasIncompleteCost: boolean;
  taxNotice: string;
}

export interface PosBridgeTransactionDto {
  posTransactionId: string;
  cashShiftId: string;
  cashRegisterName: string;
  documentType: 'sale' | 'return';
  documentId: string;
  documentNumber: string | null;
  paymentMethod: 'cash' | 'card' | 'sbp';
  amount: string;
  createdAt: string;
  fiscalStatus: string | null;
  linkedPaymentId: string | null;
  linkedPaymentNumber: string | null;
  linkedPaymentStatus: PaymentStatus | null;
}

export interface FinanceSyncResultDto {
  createdCount: number;
  skippedExistingCount: number;
  details: string[];
}

export interface PaginatedFinanceResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
