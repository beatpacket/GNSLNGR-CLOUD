import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/* Stage 4A.3 — Operational ERP Sales Shared Contracts & Exact Pricing Math   */
/* -------------------------------------------------------------------------- */

export const SALE_CHANNELS = ['retail_pos', 'online_store'] as const;
export type SaleChannel = (typeof SALE_CHANNELS)[number];

export const SALE_STATUSES = ['draft', 'pending_review', 'posted', 'cancelled'] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];

export const SALE_PAYMENT_METHODS = ['cash', 'card', 'sbp', 'mixed', 'unknown'] as const;
export type SalePaymentMethodSummary = (typeof SALE_PAYMENT_METHODS)[number];

export const SALE_SOURCES = ['erp', 'cloudshop'] as const;
export type SaleSource = (typeof SALE_SOURCES)[number];

export const SALE_SORT_FIELDS = ['sold_at', 'total_amount', 'sale_number', 'created_at'] as const;
export type SaleSortBy = (typeof SALE_SORT_FIELDS)[number];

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

export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error('Denominator must be positive');
  const neg = numerator < 0n;
  const abs = neg ? -numerator : numerator;
  const res = (abs + denominator / 2n) / denominator;
  return neg ? -res : res;
}

export interface SaleLinePricingInput {
  qty: string;
  catalogRetailPrice: string | null;
  manualUnitPrice?: string | null;
  discountPercent?: string | null;
  customerPersonalDiscountPct?: string | null;
  priceOverrideReason?: string | null;
}

export interface SaleLinePricingResult {
  qty: string;
  baseUnitPrice: string;
  unitPrice: string;
  discountPercent: string;
  discountAmount: string;
  grossLineTotal: string;
  lineTotal: string;
  requiresPriceOverride: boolean;
  overrideReasons: Array<'manual_unit_price' | 'discount_above_personal' | 'missing_catalog_price'>;
}

/**
 * Exact fixed-point BigInt calculator for a sale line.
 * Shared by backend (authoritative) and frontend (live preview) to prevent rounding drift.
 * Enforces Owner Decision E.1 (1A):
 * - Default price comes from catalog `retail_price`.
 * - Attached active customer's `personal_discount_pct` is allowed without `sales.price_override`.
 * - Any manual price change or discount above customer's `personal_discount_pct` flags `requiresPriceOverride = true`.
 */
export function computeSaleLinePricing(input: SaleLinePricingInput): SaleLinePricingResult {
  const qtyMilli = parseScaledBigInt(input.qty, 3);
  if (qtyMilli <= 0n) {
    throw new Error('Quantity must be positive');
  }

  const hasCatalogPrice =
    input.catalogRetailPrice !== null &&
    input.catalogRetailPrice !== undefined &&
    input.catalogRetailPrice.trim() !== '';

  const catalogCents = hasCatalogPrice ? parseScaledBigInt(input.catalogRetailPrice!, 2) : null;
  if (catalogCents !== null && catalogCents < 0n) {
    throw new Error('Catalog price cannot be negative');
  }

  const hasManualPrice =
    input.manualUnitPrice !== null &&
    input.manualUnitPrice !== undefined &&
    input.manualUnitPrice.trim() !== '';

  const manualCents = hasManualPrice ? parseScaledBigInt(input.manualUnitPrice!, 2) : null;
  if (manualCents !== null && manualCents < 0n) {
    throw new Error('Unit price cannot be negative');
  }

  const personalPctBps =
    input.customerPersonalDiscountPct !== null &&
    input.customerPersonalDiscountPct !== undefined &&
    input.customerPersonalDiscountPct.trim() !== ''
      ? parseScaledBigInt(input.customerPersonalDiscountPct, 2)
      : 0n;
  const safePersonalPctBps =
    personalPctBps >= 0n && personalPctBps <= 10000n ? personalPctBps : 0n;

  const hasExplicitDiscountPct =
    input.discountPercent !== null &&
    input.discountPercent !== undefined &&
    input.discountPercent.trim() !== '';

  const appliedPctBps = hasExplicitDiscountPct
    ? parseScaledBigInt(input.discountPercent!, 2)
    : safePersonalPctBps;
  if (appliedPctBps < 0n || appliedPctBps > 10000n) {
    throw new Error('Discount percent must be between 0 and 100');
  }

  const overrideReasons: SaleLinePricingResult['overrideReasons'] = [];
  let baseUnitPriceCents: bigint;
  let effectiveUnitPriceCents: bigint;

  if (catalogCents === null) {
    if (manualCents === null) {
      throw new Error('Catalog price is missing and no manual unit price provided');
    }
    baseUnitPriceCents = manualCents;
    effectiveUnitPriceCents = manualCents;
    overrideReasons.push('missing_catalog_price');
  } else {
    baseUnitPriceCents = catalogCents;
    if (manualCents !== null && manualCents !== catalogCents) {
      effectiveUnitPriceCents = manualCents;
      overrideReasons.push('manual_unit_price');
    } else {
      effectiveUnitPriceCents = catalogCents;
    }
  }

  if (appliedPctBps > safePersonalPctBps) {
    overrideReasons.push('discount_above_personal');
  }

  // grossLineCents = roundHalfUp(qtyMilli * effectiveUnitPriceCents / 1000)
  const grossLineCents = roundHalfUpDiv(qtyMilli * effectiveUnitPriceCents, 1000n);
  // discountAmountCents = roundHalfUp(grossLineCents * appliedPctBps / 10000)
  const discountAmountCents = roundHalfUpDiv(grossLineCents * appliedPctBps, 10000n);
  const clampedDiscountCents =
    discountAmountCents > grossLineCents ? grossLineCents : discountAmountCents;
  const lineTotalCents = grossLineCents - clampedDiscountCents;

  return {
    qty: formatScaledBigInt(qtyMilli, 3),
    baseUnitPrice: formatScaledBigInt(baseUnitPriceCents, 2),
    unitPrice: formatScaledBigInt(effectiveUnitPriceCents, 2),
    discountPercent: formatScaledBigInt(appliedPctBps, 2),
    discountAmount: formatScaledBigInt(clampedDiscountCents, 2),
    grossLineTotal: formatScaledBigInt(grossLineCents, 2),
    lineTotal: formatScaledBigInt(lineTotalCents, 2),
    requiresPriceOverride: overrideReasons.length > 0,
    overrideReasons,
  };
}

export interface SaleTotalsResult {
  subtotalAmount: string;
  lineDiscountTotal: string;
  documentDiscountAmount: string;
  totalDiscountAmount: string;
  totalAmount: string;
}

export function computeSaleTotals(
  lines: ReadonlyArray<{ grossLineTotal: string; discountAmount: string; lineTotal: string }>,
  documentDiscountAmount?: string | null,
): SaleTotalsResult {
  let subtotalCents = 0n;
  let lineDiscountCents = 0n;
  let afterLineDiscountCents = 0n;

  for (const line of lines) {
    subtotalCents += parseScaledBigInt(line.grossLineTotal, 2);
    lineDiscountCents += parseScaledBigInt(line.discountAmount, 2);
    afterLineDiscountCents += parseScaledBigInt(line.lineTotal, 2);
  }

  const docDiscountCents =
    documentDiscountAmount && documentDiscountAmount.trim() !== ''
      ? parseScaledBigInt(documentDiscountAmount, 2)
      : 0n;
  if (docDiscountCents < 0n) {
    throw new Error('Document discount cannot be negative');
  }
  if (docDiscountCents > afterLineDiscountCents) {
    throw new Error('Document discount exceeds sale subtotal after line discounts');
  }

  const totalDiscountCents = lineDiscountCents + docDiscountCents;
  const totalAmountCents = afterLineDiscountCents - docDiscountCents;

  return {
    subtotalAmount: formatScaledBigInt(subtotalCents, 2),
    lineDiscountTotal: formatScaledBigInt(lineDiscountCents, 2),
    documentDiscountAmount: formatScaledBigInt(docDiscountCents, 2),
    totalDiscountAmount: formatScaledBigInt(totalDiscountCents, 2),
    totalAmount: formatScaledBigInt(totalAmountCents, 2),
  };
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

const percentString = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,2})?$/, 'Процент скидки должен быть числом от 0 до 100 (до 2 знаков)')
  .refine((v) => {
    const bps = parseScaledBigInt(v, 2);
    return bps >= 0n && bps <= 10000n;
  }, 'Процент скидки должен быть в диапазоне от 0 до 100');

export const saleLineInputSchema = z.object({
  productId: uuidSchema,
  qty: positiveQtyString,
  unitPrice: nonNegativeMoneyString.nullable().optional(),
  discountPercent: percentString.nullable().optional(),
  priceOverrideReason: z.string().trim().max(300).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

export const createSaleSchema = z.object({
  warehouseId: uuidSchema,
  customerId: uuidSchema.nullable().optional(),
  channel: z.enum(SALE_CHANNELS).default('retail_pos'),
  soldAt: z.string().datetime({ offset: true }).optional(),
  paymentMethodSummary: z.enum(SALE_PAYMENT_METHODS).nullable().optional(),
  documentDiscountAmount: nonNegativeMoneyString.nullable().optional(),
  documentDiscountReason: z.string().trim().max(300).nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional(),
  items: z.array(saleLineInputSchema).min(1, 'Добавьте хотя бы одну позицию').max(500),
});

export const updateSaleSchema = z.object({
  expectedVersion: z.number().int().min(1),
  warehouseId: uuidSchema.optional(),
  customerId: uuidSchema.nullable().optional(),
  channel: z.enum(SALE_CHANNELS).optional(),
  soldAt: z.string().datetime({ offset: true }).optional(),
  paymentMethodSummary: z.enum(SALE_PAYMENT_METHODS).nullable().optional(),
  documentDiscountAmount: nonNegativeMoneyString.nullable().optional(),
  documentDiscountReason: z.string().trim().max(300).nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
  items: z.array(saleLineInputSchema).min(1, 'Добавьте хотя бы одну позицию').max(500).optional(),
});

export const saleLifecycleActionSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  note: z.string().trim().max(500).optional(),
});

export const postSaleSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  confirmNegativeStock: z.boolean().optional(),
  negativeStockReason: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional(),
});

export const cancelSaleSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  cancelReason: z.string().trim().min(1, 'Укажите причину отмены продажи').max(500),
});

export const salesQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(['all', ...SALE_STATUSES]).default('all'),
  source: z.enum(['all', ...SALE_SOURCES]).default('all'),
  channel: z.enum(['all', ...SALE_CHANNELS]).default('all'),
  warehouseId: uuidSchema.optional(),
  customerId: uuidSchema.optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  sortBy: z.enum(SALE_SORT_FIELDS).default('sold_at'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const salesSummaryQuerySchema = z.object({
  warehouseId: uuidSchema.optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export type SalesSummaryQueryInput = z.infer<typeof salesSummaryQuerySchema>;

export const salesProductSearchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  warehouseId: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const salesCustomerSearchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(30).default(15),
});

/* -------------------------------------------------------------------------- */
/* Explicit TypeScript Input & DTO Interfaces                                 */
/* -------------------------------------------------------------------------- */

export interface SaleLineInput {
  productId: string;
  qty: string;
  unitPrice?: string | null;
  discountPercent?: string | null;
  priceOverrideReason?: string | null;
  note?: string | null;
}

export interface CreateSaleInput {
  warehouseId: string;
  customerId?: string | null;
  channel?: SaleChannel;
  soldAt?: string;
  paymentMethodSummary?: SalePaymentMethodSummary | null;
  documentDiscountAmount?: string | null;
  documentDiscountReason?: string | null;
  note?: string | null;
  idempotencyKey?: string;
  items: SaleLineInput[];
}

export interface UpdateSaleInput {
  expectedVersion: number;
  warehouseId?: string;
  customerId?: string | null;
  channel?: SaleChannel;
  soldAt?: string;
  paymentMethodSummary?: SalePaymentMethodSummary | null;
  documentDiscountAmount?: string | null;
  documentDiscountReason?: string | null;
  note?: string | null;
  items?: SaleLineInput[];
}

export interface SaleLifecycleActionInput {
  expectedVersion?: number;
  note?: string;
}

export interface PostSaleInput {
  expectedVersion?: number;
  confirmNegativeStock?: boolean;
  negativeStockReason?: string;
  idempotencyKey?: string;
}

export interface CancelSaleInput {
  expectedVersion?: number;
  cancelReason: string;
}

export interface SalesListQueryInput {
  q?: string;
  status?: 'all' | SaleStatus;
  source?: 'all' | SaleSource;
  channel?: 'all' | SaleChannel;
  warehouseId?: string;
  customerId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: SaleSortBy;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface SalesSummaryResponse {
  totalSales: number;
  erpSales: number;
  cloudshopSales: number;
  draftCount: number;
  pendingReviewCount: number;
  postedCount: number;
  cancelledCount: number;
  postedRevenueTotal: string;
  erpPostedRevenueTotal: string;
  costVisible: boolean;
  canWrite: boolean;
  canPost: boolean;
  canCancel: boolean;
  canOverridePrice: boolean;
}

export interface SaleListItemDto {
  id: string;
  saleNumber: string;
  channel: SaleChannel;
  source: SaleSource;
  status: SaleStatus;
  warehouseId: string;
  warehouseName: string;
  customerId: string | null;
  customerName: string | null;
  soldAt: string;
  postedAt: string | null;
  subtotalAmount: string;
  discountAmount: string;
  totalAmount: string;
  totalCost: string | null;
  costCompleteness: 'full' | 'partial' | 'missing' | null;
  paymentMethodSummary: SalePaymentMethodSummary | null;
  itemsCount: number;
  itemsPreview?: Array<{ productName: string; qty: string }>;
  hasReturns: boolean;
  version: number;
  isPreCutoverTest: boolean;
  createdAt: string;
}

export interface SalesListResponse {
  items: SaleListItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  costVisible: boolean;
}

export interface SaleLineDetailDto {
  id: string;
  productId: string | null;
  productName: string;
  sku: string | null;
  unit: string | null;
  qty: string;
  baseUnitPrice: string | null;
  unitPrice: string;
  discountPercent: string | null;
  discountAmount: string;
  lineTotal: string;
  unitCost: string | null;
  costSource: string | null;
  priceOverrideReason: string | null;
  note: string | null;
}

export interface SaleLinkedReturnDto {
  id: string;
  returnNumber: string;
  status: string;
  returnedAt: string;
  totalAmount: string;
}

export interface SaleMovementDto {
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

export interface SaleFifoAllocationDto {
  id: string;
  costLayerId: string;
  outflowMovementId: string;
  productId: string;
  productName: string;
  allocatedQty: string;
  unitCost: string | null;
  totalCost: string | null;
  settledQueueId: string | null;
  isReversed: boolean;
  reversedAt: string | null;
}

export interface SaleNegativeQueueItemDto {
  id: string;
  productId: string;
  productName: string;
  outflowMovementId: string;
  shortageQty: string;
  settledQty: string;
  status: string;
  occurredAt: string;
}

export interface SaleAuditEntryDto {
  id: string;
  action: string;
  actorUserId: string | null;
  actorName: string | null;
  result: string;
  createdAt: string;
}

export interface SaleDetailDto {
  id: string;
  saleNumber: string;
  channel: SaleChannel;
  source: SaleSource;
  status: SaleStatus;
  warehouseId: string;
  warehouseName: string;
  customer: {
    id: string;
    fullName: string;
    phone: string | null;
    email: string | null;
    personalDiscountPct: string | null;
    isActive: boolean;
    mergedIntoCustomerId: string | null;
  } | null;
  soldAt: string;
  postedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  subtotalAmount: string;
  discountAmount: string;
  totalAmount: string;
  totalCost: string | null;
  grossMargin: string | null;
  costCompleteness: 'full' | 'partial' | 'missing' | null;
  paymentMethodSummary: SalePaymentMethodSummary | null;
  note: string | null;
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
  items: SaleLineDetailDto[];
  linkedReturns: SaleLinkedReturnDto[];
  movements: SaleMovementDto[];
  fifoAllocations: SaleFifoAllocationDto[];
  negativeQueueEntries: SaleNegativeQueueItemDto[];
  auditLogs: SaleAuditEntryDto[];
  costVisible: boolean;
  movementsVisible: boolean;
  customerContactsVisible: boolean;
}

export interface SalesProductSearchItemDto {
  id: string;
  name: string;
  sku: string | null;
  primaryBarcode: string | null;
  unit: string;
  productKind: string;
  retailPrice: string;
  isActive: boolean;
  physicalQty: string | null;
  ledgerQty: string | null;
  externalSyncStatus: string;
  isStockUnknown: boolean;
  primaryImageUrl?: string | null;
  categoryId?: string | null;
  categoryName?: string | null;
}

export interface PosRelatedProductItemDto extends SalesProductSearchItemDto {
  relationSource: 'bought_together' | 'complementary' | 'same_category' | 'popular';
}

export interface SalesCustomerSearchItemDto {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  personalDiscountPct: string | null;
}

export interface SaleNegativeStockWarningDto {
  productId: string;
  productName: string;
  sku: string | null;
  currentPhysicalQty: string | null;
  requestedQty: string;
  projectedQty: string;
  isUnknownStock: boolean;
}

export interface PostSaleResponse {
  sale: SaleDetailDto;
  idempotentReplay: boolean;
  negativeStockConfirmed: boolean;
  shortagesCount: number;
}
