import { z } from 'zod';
import { roundHalfUpDiv } from './sales-stage4a3.ts';

/* -------------------------------------------------------------------------- */
/* Stage 4A.4 — Operational ERP Customer Returns Shared Contracts & Math      */
/* -------------------------------------------------------------------------- */

export const RETURN_STATUSES = ['draft', 'pending_review', 'posted', 'cancelled'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const RETURN_SOURCES = ['erp', 'cloudshop'] as const;
export type ReturnSource = (typeof RETURN_SOURCES)[number];

export const RETURN_REFUND_METHODS = ['cash', 'card', 'sbp', 'mixed', 'unknown'] as const;
export type ReturnRefundMethodSummary = (typeof RETURN_REFUND_METHODS)[number];

export const RETURN_ITEM_CONDITIONS = ['sellable', 'damaged', 'defective', 'unknown'] as const;
export type ReturnItemCondition = (typeof RETURN_ITEM_CONDITIONS)[number];

export const RETURN_RESTOCK_DECISIONS = ['restock', 'write_off', 'no_stock_effect'] as const;
export type ReturnRestockDecision = (typeof RETURN_RESTOCK_DECISIONS)[number];

export const RETURN_REASON_CODES = [
  'defective',
  'wrong_size',
  'not_as_described',
  'changed_mind',
  'damaged_in_transit',
  'warranty',
  'other',
] as const;
export type ReturnReasonCode = (typeof RETURN_REASON_CODES)[number];

export const RETURN_SORT_FIELDS = [
  'returned_at',
  'total_amount',
  'return_number',
  'created_at',
] as const;
export type ReturnSortBy = (typeof RETURN_SORT_FIELDS)[number];

const DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

function parseScaledBigInt(raw: string | number, scale: 2 | 3): bigint {
  const str = typeof raw === 'number' ? raw.toFixed(scale) : raw.trim();
  if (!DECIMAL_RE.test(str)) {
    throw new Error(`Invalid decimal value: ${str}`);
  }
  const neg = str.startsWith('-');
  const unsigned = neg ? str.slice(1) : str;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  if (fracPart.length > scale) {
    throw new Error(`Decimal exceeds scale ${scale}: ${str}`);
  }
  const combined = BigInt(`${intPart}${fracPart.padEnd(scale, '0')}`);
  return neg ? -combined : combined;
}

function formatScaledBigInt(value: bigint, scale: 2 | 3): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const div = scale === 3 ? 1000n : 100n;
  const intPart = abs / div;
  const fracPart = (abs % div).toString().padStart(scale, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export interface ReturnLinePricingInput {
  qty: string;
  /** Default unit price derived from original sale line or catalog retail price. */
  defaultUnitPrice: string | null;
  /** Optional explicit manual override unit price. */
  manualUnitPrice?: string | null;
  /**
   * When linked to an original sale item and returning the EXACT remaining quantity,
   * pass the exact remaining refundable amount to prevent 1-kopeck rounding drift
   * across multiple partial returns.
   */
  exactRemainingAmount?: string | null;
  isReturningExactRemaining?: boolean;
}

export interface ReturnLinePricingResult {
  qty: string;
  defaultUnitPrice: string;
  unitPrice: string;
  lineTotal: string;
  requiresPriceOverride: boolean;
  overrideReason: 'manual_unit_price' | 'missing_default_price' | null;
}

/**
 * Exact fixed-point BigInt calculator for a customer return line.
 * Enforces Owner Decision E.1: any manual price different from default sale/catalog
 * unit price requires `sales.price_override`.
 */
export function computeReturnLinePricing(input: ReturnLinePricingInput): ReturnLinePricingResult {
  const qtyMilli = parseScaledBigInt(input.qty, 3);
  if (qtyMilli <= 0n) {
    throw new Error('Количество возврата должно быть больше 0');
  }

  const hasDefaultPrice =
    input.defaultUnitPrice !== null &&
    input.defaultUnitPrice !== undefined &&
    input.defaultUnitPrice.trim() !== '';
  const defaultCents = hasDefaultPrice ? parseScaledBigInt(input.defaultUnitPrice!, 2) : null;
  if (defaultCents !== null && defaultCents < 0n) {
    throw new Error('Базовая цена возврата не может быть отрицательной');
  }

  const hasManualPrice =
    input.manualUnitPrice !== null &&
    input.manualUnitPrice !== undefined &&
    input.manualUnitPrice.trim() !== '';
  const manualCents = hasManualPrice ? parseScaledBigInt(input.manualUnitPrice!, 2) : null;
  if (manualCents !== null && manualCents < 0n) {
    throw new Error('Цена возврата не может быть отрицательной');
  }

  let effectiveDefaultCents: bigint;
  let effectiveUnitCents: bigint;
  let requiresPriceOverride = false;
  let overrideReason: ReturnLinePricingResult['overrideReason'] = null;

  if (defaultCents === null) {
    if (manualCents === null) {
      throw new Error('Цена товара не указана в справочнике или исходной продаже');
    }
    effectiveDefaultCents = manualCents;
    effectiveUnitCents = manualCents;
    requiresPriceOverride = true;
    overrideReason = 'missing_default_price';
  } else {
    effectiveDefaultCents = defaultCents;
    if (manualCents !== null && manualCents !== defaultCents) {
      effectiveUnitCents = manualCents;
      requiresPriceOverride = true;
      overrideReason = 'manual_unit_price';
    } else {
      effectiveUnitCents = defaultCents;
    }
  }

  let lineTotalCents: bigint;
  if (
    !requiresPriceOverride &&
    input.isReturningExactRemaining &&
    input.exactRemainingAmount !== null &&
    input.exactRemainingAmount !== undefined &&
    input.exactRemainingAmount.trim() !== ''
  ) {
    const remCents = parseScaledBigInt(input.exactRemainingAmount, 2);
    lineTotalCents = remCents >= 0n ? remCents : 0n;
  } else {
    lineTotalCents = roundHalfUpDiv(qtyMilli * effectiveUnitCents, 1000n);
  }

  return {
    qty: formatScaledBigInt(qtyMilli, 3),
    defaultUnitPrice: formatScaledBigInt(effectiveDefaultCents, 2),
    unitPrice: formatScaledBigInt(effectiveUnitCents, 2),
    lineTotal: formatScaledBigInt(lineTotalCents, 2),
    requiresPriceOverride,
    overrideReason,
  };
}

/**
 * Computes the effective discounted unit price of an original sale line:
 * roundHalfUp(lineTotalCents * 1000 / soldQtyMilli)
 */
export function computeEffectiveSaleItemUnitPrice(
  soldQty: string,
  saleLineTotal: string,
): string {
  const qtyMilli = parseScaledBigInt(soldQty, 3);
  if (qtyMilli <= 0n) {
    throw new Error('Исходное количество продажи должно быть больше 0');
  }
  const totalCents = parseScaledBigInt(saleLineTotal, 2);
  if (totalCents < 0n) {
    throw new Error('Сумма исходной строки продажи отрицательна');
  }
  return formatScaledBigInt(roundHalfUpDiv(totalCents * 1000n, qtyMilli), 2);
}

/**
 * Sums line totals in exact fixed-point BigInt cents.
 */
export function computeReturnTotal(lines: ReadonlyArray<{ lineTotal: string }>): string {
  let sumCents = 0n;
  for (const line of lines) {
    sumCents += parseScaledBigInt(line.lineTotal, 2);
  }
  return formatScaledBigInt(sumCents, 2);
}

/* -------------------------------------------------------------------------- */
/* Zod Schemas                                                                */
/* -------------------------------------------------------------------------- */

const uuidSchema = z.string().uuid('Некорректный UUID');

const positiveQtyString = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,3})?$/, 'Количество должно быть положительным числом (до 3 знаков после запятой)')
  .refine((v) => parseScaledBigInt(v, 3) > 0n, 'Количество должно быть больше 0');

const nonNegativeMoneyString = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,2})?$/, 'Сумма должна быть неотрицательным числом (до 2 знаков после запятой)');

export const returnLineInputSchema = z.object({
  originalSaleItemId: uuidSchema.nullable().optional(),
  productId: uuidSchema,
  qty: positiveQtyString,
  unitPrice: nonNegativeMoneyString.nullable().optional(),
  itemCondition: z.enum(RETURN_ITEM_CONDITIONS).default('sellable'),
  restockDecision: z.enum(RETURN_RESTOCK_DECISIONS).default('restock'),
  note: z.string().trim().max(500).nullable().optional(),
});

export const createReturnSchema = z.object({
  originalSaleId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.optional(),
  customerId: uuidSchema.nullable().optional(),
  returnedAt: z.string().datetime({ offset: true }).optional(),
  refundMethodSummary: z.enum(RETURN_REFUND_METHODS).nullable().optional(),
  reasonCode: z.enum(RETURN_REASON_CODES).nullable().optional(),
  reasonNote: z.string().trim().max(2000).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional(),
  items: z.array(returnLineInputSchema).min(1, 'Добавьте хотя бы одну позицию возврата').max(500),
});

export const updateReturnSchema = z.object({
  expectedVersion: z.number().int().min(1),
  warehouseId: uuidSchema.optional(),
  customerId: uuidSchema.nullable().optional(),
  returnedAt: z.string().datetime({ offset: true }).optional(),
  refundMethodSummary: z.enum(RETURN_REFUND_METHODS).nullable().optional(),
  reasonCode: z.enum(RETURN_REASON_CODES).nullable().optional(),
  reasonNote: z.string().trim().max(2000).nullable().optional(),
  items: z.array(returnLineInputSchema).min(1, 'Добавьте хотя бы одну позицию возврата').max(500).optional(),
});

export const returnLifecycleActionSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  note: z.string().trim().max(500).optional(),
});

export const postReturnSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional(),
});

export const cancelReturnSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  cancelReason: z.string().trim().min(1, 'Укажите причину отмены возврата').max(500),
});

export const returnsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(['all', ...RETURN_STATUSES]).default('all'),
  source: z.enum(['all', ...RETURN_SOURCES]).default('all'),
  linked: z.enum(['all', 'with_sale', 'without_sale']).default('all'),
  warehouseId: uuidSchema.optional(),
  customerId: uuidSchema.optional(),
  originalSaleId: uuidSchema.optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  sortBy: z.enum(RETURN_SORT_FIELDS).default('returned_at'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const returnSaleSearchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(30).default(15),
});

/* -------------------------------------------------------------------------- */
/* Explicit TypeScript Input & DTO Interfaces                                 */
/* -------------------------------------------------------------------------- */

export interface ReturnLineInput {
  originalSaleItemId?: string | null;
  productId: string;
  qty: string;
  unitPrice?: string | null;
  itemCondition?: ReturnItemCondition;
  restockDecision?: ReturnRestockDecision;
  note?: string | null;
}

export interface CreateReturnInput {
  originalSaleId?: string | null;
  warehouseId?: string;
  customerId?: string | null;
  returnedAt?: string;
  refundMethodSummary?: ReturnRefundMethodSummary | null;
  reasonCode?: ReturnReasonCode | null;
  reasonNote?: string | null;
  idempotencyKey?: string;
  items: ReturnLineInput[];
}

export interface UpdateReturnInput {
  expectedVersion: number;
  warehouseId?: string;
  customerId?: string | null;
  returnedAt?: string;
  refundMethodSummary?: ReturnRefundMethodSummary | null;
  reasonCode?: ReturnReasonCode | null;
  reasonNote?: string | null;
  items?: ReturnLineInput[];
}

export interface ReturnLifecycleActionInput {
  expectedVersion?: number;
  note?: string;
}

export interface PostReturnInput {
  expectedVersion?: number;
  idempotencyKey?: string;
}

export interface CancelReturnInput {
  expectedVersion?: number;
  cancelReason: string;
}

export interface ReturnsListQueryInput {
  q?: string;
  status?: 'all' | ReturnStatus;
  source?: 'all' | ReturnSource;
  linked?: 'all' | 'with_sale' | 'without_sale';
  warehouseId?: string;
  customerId?: string;
  originalSaleId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: ReturnSortBy;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ReturnsSummaryResponse {
  totalReturns: number;
  erpReturns: number;
  cloudshopReturns: number;
  draftCount: number;
  pendingReviewCount: number;
  postedCount: number;
  cancelledCount: number;
  postedRefundTotal: string;
  erpPostedRefundTotal: string;
  costVisible: boolean;
  canWrite: boolean;
  canPost: boolean;
  canCancel: boolean;
  canReturnWithoutSale: boolean;
  canOverridePrice: boolean;
}

export interface ReturnListItemDto {
  id: string;
  returnNumber: string;
  source: ReturnSource;
  status: ReturnStatus;
  warehouseId: string;
  warehouseName: string;
  originalSaleId: string | null;
  originalSaleNumber: string | null;
  customerId: string | null;
  customerName: string | null;
  returnedAt: string;
  postedAt: string | null;
  totalAmount: string;
  totalCost: string | null;
  costCompleteness: 'full' | 'partial' | 'missing' | null;
  refundMethodSummary: ReturnRefundMethodSummary | null;
  reasonCode: string | null;
  itemsCount: number;
  version: number;
  isPreCutoverTest: boolean;
  createdAt: string;
}

export interface ReturnsListResponse {
  items: ReturnListItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  costVisible: boolean;
}

export interface ReturnLineDetailDto {
  id: string;
  originalSaleItemId: string | null;
  productId: string;
  productName: string;
  sku: string | null;
  unit: string | null;
  qty: string;
  unitPrice: string;
  lineTotal: string;
  unitCost: string | null;
  costSource: string | null;
  itemCondition: ReturnItemCondition;
  restockDecision: ReturnRestockDecision;
  note: string | null;
}

export interface ReturnMovementDto {
  id: string;
  productId: string;
  productName: string;
  movementType: string;
  qtyDelta: string;
  unitCost: string | null;
  costSource: string | null;
  unitPrice: string | null;
  isReversal: boolean;
  reversalOfMovementId: string | null;
  occurredAt: string;
}

export interface ReturnCostLayerDto {
  id: string;
  productId: string;
  productName: string;
  sourceMovementId: string;
  originalQty: string;
  remainingQty: string;
  unitCost: string | null;
  costSource: string;
  isClosed: boolean;
  isVoided: boolean;
}

export interface ReturnAuditEntryDto {
  id: string;
  action: string;
  actorUserId: string | null;
  actorName: string | null;
  result: string;
  createdAt: string;
}

export interface ReturnDetailDto {
  id: string;
  returnNumber: string;
  returnType: 'customer_return' | 'supplier_return';
  source: ReturnSource;
  status: ReturnStatus;
  warehouseId: string;
  warehouseName: string;
  originalSaleId: string | null;
  originalSaleNumber: string | null;
  originalSaleSource: ReturnSource | null;
  customer: {
    id: string;
    fullName: string;
    phone: string | null;
    email: string | null;
  } | null;
  returnedAt: string;
  postedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  totalAmount: string;
  totalCost: string | null;
  costCompleteness: 'full' | 'partial' | 'missing' | null;
  refundMethodSummary: ReturnRefundMethodSummary | null;
  reasonCode: string | null;
  reasonNote: string | null;
  idempotencyKey: string | null;
  copiedFromId: string | null;
  version: number;
  isPreCutoverTest: boolean;
  actorUserId: string | null;
  actorName: string | null;
  postedByUserId: string | null;
  postedByName: string | null;
  cancelledByUserId: string | null;
  cancelledByName: string | null;
  createdAt: string;
  updatedAt: string;
  items: ReturnLineDetailDto[];
  movements: ReturnMovementDto[];
  costLayers: ReturnCostLayerDto[];
  auditLogs: ReturnAuditEntryDto[];
  costVisible: boolean;
  movementsVisible: boolean;
  customerContactsVisible: boolean;
}

export interface ReturnSaleSearchItemDto {
  id: string;
  saleNumber: string;
  source: ReturnSource;
  soldAt: string;
  warehouseId: string;
  warehouseName: string;
  customerId: string | null;
  customerName: string | null;
  totalAmount: string;
  paymentMethodSummary: string | null;
  hasReturnableItems: boolean;
}

export interface ReturnableSaleItemDto {
  saleItemId: string;
  productId: string | null;
  productName: string;
  sku: string | null;
  unit: string | null;
  soldQty: string;
  saleUnitPrice: string;
  saleLineTotal: string;
  effectiveUnitPrice: string;
  postedReturnedQty: string;
  pendingReturnedQty: string;
  postedRefundedAmount: string;
  remainingQty: string;
  remainingRefundableAmount: string;
  /** Masked to null when caller lacks cost visibility. */
  unitCost: string | null;
}

export interface ReturnableSaleDetailDto {
  saleId: string;
  saleNumber: string;
  source: ReturnSource;
  status: string;
  soldAt: string;
  warehouseId: string;
  warehouseName: string;
  customer: {
    id: string;
    fullName: string;
  } | null;
  totalAmount: string;
  paymentMethodSummary: string | null;
  items: ReturnableSaleItemDto[];
}

export interface PostReturnResponse {
  returnDoc: ReturnDetailDto;
  idempotentReplay: boolean;
  restockedLinesCount: number;
  settledQueueCount: number;
}
