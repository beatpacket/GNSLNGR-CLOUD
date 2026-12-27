import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/* Common Validation Helpers                                                  */
/* -------------------------------------------------------------------------- */

const uuidSchema = z.string().uuid('Некорректный UUID');
const isoDateTimeOptional = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Некорректная дата/время')
  .optional()
  .nullable();

const isoDateOptional = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ожидается дата в формате YYYY-MM-DD')
  .optional()
  .nullable();

const positiveQtySchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? String(v) : v.trim()))
  .refine((v) => /^\d+(\.\d{1,3})?$/.test(v) && Number.parseFloat(v) > 0, {
    message: 'Количество должно быть положительным числом (до 3 знаков после запятой)',
  });

const nonNegativeMoneySchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? String(v) : v.trim()))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v) && Number.parseFloat(v) >= 0, {
    message: 'Сумма/цена должна быть неотрицательным числом (до 2 знаков после запятой)',
  });

const nullableNonNegativeMoneySchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform((v) => {
    if (v === null || v === undefined) return null;
    const s = typeof v === 'number' ? String(v) : v.trim();
    return s === '' ? null : s;
  })
  .refine((v) => v === null || (/^\d+(\.\d{1,2})?$/.test(v) && Number.parseFloat(v) >= 0), {
    message: 'Сумма/цена должна быть неотрицательным числом (до 2 знаков после запятой)',
  });

const nullablePositiveQtySchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform((v) => {
    if (v === null || v === undefined) return null;
    const s = typeof v === 'number' ? String(v) : v.trim();
    return s === '' ? null : s;
  })
  .refine((v) => v === null || (/^\d+(\.\d{1,3})?$/.test(v) && Number.parseFloat(v) > 0), {
    message: 'Количество должно быть положительным числом (до 3 знаков после запятой)',
  });

const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Валюта должна состоять из 3 латинских букв (например RUB)')
  .default('RUB');

/* -------------------------------------------------------------------------- */
/* Enums & Constants                                                          */
/* -------------------------------------------------------------------------- */

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'open',
  'partial',
  'completed',
  'closed_short',
  'cancelled',
] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const EXPENSE_ALLOCATION_METHODS = ['by_value', 'by_quantity', 'manual'] as const;
export type ExpenseAllocationMethod = (typeof EXPENSE_ALLOCATION_METHODS)[number];

export const PURCHASE_EXPENSE_TYPES = [
  'delivery',
  'transport',
  'packaging',
  'customs',
  'other',
] as const;
export type PurchaseExpenseType = (typeof PURCHASE_EXPENSE_TYPES)[number];

export const EXPENSE_COUNTERPARTY_TYPES = [
  'goods_supplier',
  'separate_carrier',
  'other',
] as const;
export type ExpenseCounterpartyType = (typeof EXPENSE_COUNTERPARTY_TYPES)[number];

/* -------------------------------------------------------------------------- */
/* 3D.1 — Suppliers & Product-Suppliers Contracts                             */
/* -------------------------------------------------------------------------- */

export const createSupplierSchema = z.object({
  name: z.string().trim().min(2, 'Укажите название поставщика (минимум 2 символа)').max(200),
  inn: z.string().trim().max(32).optional().nullable(),
  kpp: z.string().trim().max(32).optional().nullable(),
  phone: z.string().trim().max(64).optional().nullable(),
  email: z
    .string()
    .trim()
    .max(160)
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Некорректный формат email')
    .optional()
    .nullable(),
  address: z.string().trim().max(500).optional().nullable(),
  paymentTerms: z.string().trim().max(300).optional().nullable(),
  defaultLeadTimeDays: z.number().int().min(0).max(365).optional().nullable(),
  minOrderAmount: nullableNonNegativeMoneySchema.optional(),
  contacts: z.record(z.string(), z.unknown()).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;

export const updateSupplierSchema = createSupplierSchema.partial().extend({
  name: z.string().trim().min(2, 'Укажите название поставщика').max(200).optional(),
});
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;

export const upsertProductSupplierSchema = z.object({
  productId: uuidSchema,
  supplierSku: z.string().trim().max(120).optional().nullable(),
  lastPurchasePrice: nullableNonNegativeMoneySchema.optional(),
  currency: currencySchema.optional(),
  leadTimeDays: z.number().int().min(0).max(365).optional().nullable(),
  moq: nullablePositiveQtySchema.optional(),
  packMultiple: nullablePositiveQtySchema.optional(),
  isPreferred: z.boolean().optional(),
  notes: z.string().trim().max(500).optional().nullable(),
});
export type UpsertProductSupplierInput = z.infer<typeof upsertProductSupplierSchema>;

export interface SupplierProductLinkDto {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  productRetailPrice: string;
  productLastPurchasePrice: string | null;
  supplierId: string;
  supplierName: string;
  supplierSku: string | null;
  lastPurchasePrice: string | null;
  lastPurchaseAt: string | null;
  currency: string;
  leadTimeDays: number | null;
  moq: string | null;
  packMultiple: string | null;
  isPreferred: boolean;
  notes: string | null;
  updatedAt: string;
}

export interface SupplierPriceHistoryPointDto {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  receiptId: string;
  receiptNumber: string;
  receivedAt: string;
  qty: string;
  baseUnitPrice: string | null;
  allocatedExtraUnitCost: string;
  landedUnitCost: string | null;
  currency: string;
}

export interface SupplierReliabilityMetricsDto {
  ordersTotal: number;
  ordersOpen: number;
  ordersPartial: number;
  ordersCompleted: number;
  ordersClosedShort: number;
  ordersCancelled: number;
  orderedQtyTotal: string;
  receivedQtyTotal: string;
  fulfillmentRatePct: number | null;
  shortDeliveryOrdersCount: number;
  overDeliveryReceiptsCount: number;
  plannedLeadTimeAvgDays: number | null;
  actualLeadTimeAvgDays: number | null;
  onTimeDeliveriesCount: number;
  lateDeliveriesCount: number;
  onTimeRatePct: number | null;
}

export interface SupplierOperationalDetailDto {
  id: string;
  name: string;
  inn: string | null;
  kpp: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTerms: string | null;
  defaultLeadTimeDays: number | null;
  minOrderAmount: string | null;
  contacts: Record<string, unknown> | null;
  notes: string | null;
  isActive: boolean;
  archivedAt: string | null;
  source: 'cloudshop' | 'erp';
  externalId: string | null;
  isGenericSourceSupplier: boolean;
  isPreCutoverTest: boolean;
  createdAt: string;
  updatedAt: string;
  stats: {
    receiptsCount: number;
    returnsCount: number;
    ordersCount: number;
    receiptsTotal: string | null;
    firstReceiptAt: string | null;
    lastReceiptAt: string | null;
  };
  reliability: SupplierReliabilityMetricsDto;
  products: SupplierProductLinkDto[];
  recentOrders: PurchaseOrderListItemDto[];
  recentPriceHistory: SupplierPriceHistoryPointDto[];
  costVisible: boolean;
}

/* -------------------------------------------------------------------------- */
/* 3D.2 — Purchase Orders Contracts                                           */
/* -------------------------------------------------------------------------- */

export const purchaseOrderItemInputSchema = z.object({
  productId: uuidSchema,
  orderedQty: positiveQtySchema,
  unitPrice: nonNegativeMoneySchema,
  supplierSku: z.string().trim().max(120).optional().nullable(),
  note: z.string().trim().max(400).optional().nullable(),
});

export const createPurchaseOrderSchema = z.object({
  supplierId: uuidSchema,
  warehouseId: uuidSchema,
  orderDate: isoDateTimeOptional,
  expectedDeliveryAt: isoDateTimeOptional,
  currency: currencySchema.optional(),
  comment: z.string().trim().max(2000).optional().nullable(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  items: z.array(purchaseOrderItemInputSchema).min(1, 'Добавьте хотя бы одну позицию в заказ').max(500),
});
export type CreatePurchaseOrderInput = z.infer<typeof createPurchaseOrderSchema>;

export const updatePurchaseOrderSchema = z.object({
  supplierId: uuidSchema,
  warehouseId: uuidSchema,
  orderDate: isoDateTimeOptional,
  expectedDeliveryAt: isoDateTimeOptional,
  currency: currencySchema.optional(),
  comment: z.string().trim().max(2000).optional().nullable(),
  items: z.array(purchaseOrderItemInputSchema).min(1, 'Добавьте хотя бы одну позицию в заказ').max(500),
});
export type UpdatePurchaseOrderInput = z.infer<typeof updatePurchaseOrderSchema>;

export const closeShortPurchaseOrderSchema = z.object({
  reason: z.string().trim().min(3, 'Укажите причину недопоставки / закрытия (минимум 3 символа)').max(1000),
});
export type CloseShortPurchaseOrderInput = z.infer<typeof closeShortPurchaseOrderSchema>;

export const cancelPurchaseOrderSchema = z.object({
  cancelReason: z.string().trim().min(3, 'Укажите причину отмены заказа (минимум 3 символа)').max(1000),
});
export type CancelPurchaseOrderInput = z.infer<typeof cancelPurchaseOrderSchema>;

export const purchaseOrdersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  supplierId: uuidSchema.optional(),
  warehouseId: uuidSchema.optional(),
  status: z.enum(['all', ...PURCHASE_ORDER_STATUSES]).default('all'),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type PurchaseOrdersQuery = z.infer<typeof purchaseOrdersQuerySchema>;

export interface PurchaseOrderListItemDto {
  id: string;
  orderNumber: string;
  supplierId: string;
  supplierName: string;
  warehouseId: string;
  warehouseName: string;
  status: PurchaseOrderStatus;
  orderDate: string;
  expectedDeliveryAt: string | null;
  currency: string;
  totalAmount: string | null;
  itemsCount: number;
  orderedQtyTotal: string;
  receivedQtyTotal: string;
  receiptsCount: number;
  comment: string | null;
  createdAt: string;
}

export interface PurchaseOrderItemDto {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  orderedQty: string;
  receivedQty: string;
  remainingQty: string;
  unitPrice: string | null;
  lineTotal: string | null;
  supplierSku: string | null;
  note: string | null;
}

export interface PurchaseOrderLinkedReceiptDto {
  id: string;
  receiptNumber: string;
  status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
  receivedAt: string;
  postedAt: string | null;
  subtotalAmount: string | null;
  extraCostsAmount: string | null;
  totalAmount: string | null;
  itemsCount: number;
  overDeliveryConfirmed: boolean;
}

export interface PurchaseOrderDetailDto {
  id: string;
  orderNumber: string;
  supplierId: string;
  supplierName: string;
  warehouseId: string;
  warehouseName: string;
  status: PurchaseOrderStatus;
  orderDate: string;
  expectedDeliveryAt: string | null;
  currency: string;
  totalAmount: string | null;
  comment: string | null;
  openedAt: string | null;
  closedAt: string | null;
  closeShortReason: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  copiedFromId: string | null;
  isPreCutoverTest: boolean;
  createdAt: string;
  updatedAt: string;
  orderedQtyTotal: string;
  receivedQtyTotal: string;
  fulfillmentPct: number;
  items: PurchaseOrderItemDto[];
  receipts: PurchaseOrderLinkedReceiptDto[];
  history: Array<{
    id: string;
    action: string;
    actorName: string | null;
    createdAt: string;
    details: Record<string, unknown> | null;
  }>;
  costVisible: boolean;
}

/* -------------------------------------------------------------------------- */
/* 3D.3 & 3D.5 — Purchase Receipts & Additional Expenses Contracts            */
/* -------------------------------------------------------------------------- */

export const purchaseReceiptExpenseInputSchema = z.object({
  expenseType: z.enum(PURCHASE_EXPENSE_TYPES),
  description: z.string().trim().max(300).optional().nullable(),
  amount: nonNegativeMoneySchema,
  currency: currencySchema.optional(),
  counterpartyType: z.enum(EXPENSE_COUNTERPARTY_TYPES).default('goods_supplier'),
  carrierSupplierId: uuidSchema.optional().nullable(),
  carrierName: z.string().trim().max(200).optional().nullable(),
  includeInSupplierPayable: z.boolean().optional(),
});
export type PurchaseReceiptExpenseInput = z.infer<typeof purchaseReceiptExpenseInputSchema>;

export const purchaseReceiptItemInputSchema = z.object({
  productId: uuidSchema,
  purchaseOrderItemId: uuidSchema.optional().nullable(),
  qty: positiveQtySchema,
  unitPrice: nullableNonNegativeMoneySchema.optional(),
  costSource: z.enum(['purchase_doc', 'estimated', 'unknown']).optional(),
  manualAllocatedExtraCost: nullableNonNegativeMoneySchema.optional(),
  supplierSku: z.string().trim().max(120).optional().nullable(),
  isExtraToOrder: z.boolean().optional(),
  discrepancyNote: z.string().trim().max(400).optional().nullable(),
  note: z.string().trim().max(400).optional().nullable(),
});
export type PurchaseReceiptItemInput = z.infer<typeof purchaseReceiptItemInputSchema>;

export const createPurchaseReceiptSchema = z.object({
  supplierId: uuidSchema.optional().nullable(),
  purchaseOrderId: uuidSchema.optional().nullable(),
  warehouseId: uuidSchema,
  receivedAt: isoDateTimeOptional,
  invoiceNumber: z.string().trim().max(120).optional().nullable(),
  invoiceDate: isoDateOptional,
  currency: currencySchema.optional(),
  discountAmount: nonNegativeMoneySchema.optional(),
  expenseAllocationMethod: z.enum(EXPENSE_ALLOCATION_METHODS).default('by_value'),
  reason: z.string().trim().max(500).optional().nullable(),
  note: z.string().trim().max(2000).optional().nullable(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  expenses: z.array(purchaseReceiptExpenseInputSchema).max(50).default([]),
  items: z.array(purchaseReceiptItemInputSchema).min(1, 'Добавьте хотя бы одну позицию в поступление').max(500),
});
export type CreatePurchaseReceiptInput = z.infer<typeof createPurchaseReceiptSchema>;

export const updatePurchaseReceiptSchema = createPurchaseReceiptSchema.omit({ idempotencyKey: true });
export type UpdatePurchaseReceiptInput = z.infer<typeof updatePurchaseReceiptSchema>;

export const postPurchaseReceiptSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  confirmOverDelivery: z.boolean().optional().default(false),
  overDeliveryNote: z.string().trim().max(1000).optional().nullable(),
});
export type PostPurchaseReceiptInput = z.infer<typeof postPurchaseReceiptSchema>;

export const cancelPurchaseReceiptSchema = z.object({
  cancelReason: z.string().trim().min(3, 'Укажите причину отмены поступления (минимум 3 символа)').max(1000),
});
export type CancelPurchaseReceiptInput = z.infer<typeof cancelPurchaseReceiptSchema>;

export const previewExpenseAllocationSchema = z.object({
  allocationMethod: z.enum(EXPENSE_ALLOCATION_METHODS).default('by_value'),
  expenses: z.array(purchaseReceiptExpenseInputSchema).max(50).default([]),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        qty: positiveQtySchema,
        unitPrice: nullableNonNegativeMoneySchema.optional(),
        manualAllocatedExtraCost: nullableNonNegativeMoneySchema.optional(),
      }),
    )
    .min(1)
    .max(500),
  discountAmount: nonNegativeMoneySchema.optional(),
});
export type PreviewExpenseAllocationInput = z.infer<typeof previewExpenseAllocationSchema>;

export interface ExpenseAllocationPreviewDto {
  method: ExpenseAllocationMethod;
  subtotalAmount: string;
  discountAmount: string;
  extraCostsAmount: string;
  supplierOwnedExpensesAmount: string;
  separateCarrierExpensesAmount: string;
  supplierPayableAmount: string;
  totalAmount: string;
  lines: Array<{
    index: number;
    productId: string;
    qty: string;
    baseUnitPrice: string | null;
    goodsLineTotal: string | null;
    allocatedExtraCost: string;
    allocatedExtraUnitCost: string;
    landedLineTotal: string | null;
    landedUnitCost: string | null;
  }>;
}

export const purchaseReceiptsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  supplierId: uuidSchema.optional(),
  purchaseOrderId: uuidSchema.optional(),
  warehouseId: uuidSchema.optional(),
  status: z.enum(['all', 'draft', 'pending_review', 'posted', 'cancelled']).default('all'),
  source: z.enum(['all', 'erp', 'cloudshop']).default('all'),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type PurchaseReceiptsQuery = z.infer<typeof purchaseReceiptsQuerySchema>;

export interface OverDeliveryWarningItemDto {
  productId: string;
  productName: string;
  productSku: string | null;
  purchaseOrderItemId: string | null;
  orderedQty: string | null;
  alreadyReceivedQty: string;
  incomingQty: string;
  resultingReceivedQty: string;
  overDeliveryQty: string;
  isExtraToOrder: boolean;
}

export interface PurchaseReceiptExpenseDto {
  id: string;
  expenseType: PurchaseExpenseType;
  description: string | null;
  amount: string;
  currency: string;
  counterpartyType: ExpenseCounterpartyType;
  carrierSupplierId: string | null;
  carrierSupplierName: string | null;
  carrierName: string | null;
  includeInSupplierPayable: boolean;
}

export interface PurchaseReceiptItemDto {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  purchaseOrderItemId: string | null;
  orderedQtySnapshot: string | null;
  qty: string;
  unitPrice: string | null;
  goodsLineTotal: string | null;
  allocatedExtraCost: string;
  allocatedExtraUnitCost: string;
  landedUnitCost: string | null;
  landedLineTotal: string | null;
  costSource: 'purchase_doc' | 'estimated' | 'unknown';
  supplierSku: string | null;
  isExtraToOrder: boolean;
  overDeliveryQty: string;
  discrepancyNote: string | null;
  note: string | null;
}

export interface PurchaseReceiptListItemDto {
  id: string;
  receiptNumber: string;
  status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
  source: 'cloudshop' | 'erp';
  supplierId: string | null;
  supplierName: string | null;
  purchaseOrderId: string | null;
  purchaseOrderNumber: string | null;
  warehouseId: string;
  warehouseName: string;
  receivedAt: string;
  postedAt: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  subtotalAmount: string | null;
  extraCostsAmount: string | null;
  totalAmount: string | null;
  supplierPayableAmount: string | null;
  expenseAllocationMethod: ExpenseAllocationMethod;
  overDeliveryConfirmed: boolean;
  itemsCount: number;
}

export interface PurchaseReceiptDetailDto {
  id: string;
  receiptNumber: string;
  status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
  source: 'cloudshop' | 'erp';
  supplierId: string | null;
  supplierName: string | null;
  purchaseOrderId: string | null;
  purchaseOrderNumber: string | null;
  warehouseId: string;
  warehouseName: string;
  receivedAt: string;
  postedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  currency: string;
  expenseAllocationMethod: ExpenseAllocationMethod;
  subtotalAmount: string | null;
  discountAmount: string | null;
  extraCostsAmount: string | null;
  totalAmount: string | null;
  supplierPayableAmount: string | null;
  separateCarrierExpensesAmount: string | null;
  overDeliveryConfirmed: boolean;
  overDeliveryConfirmedAt: string | null;
  reason: string | null;
  note: string | null;
  copiedFromId: string | null;
  isPreCutoverTest: boolean;
  createdAt: string;
  updatedAt: string;
  expenses: PurchaseReceiptExpenseDto[];
  items: PurchaseReceiptItemDto[];
  movements: Array<{
    id: string;
    productId: string;
    productName: string;
    qtyDelta: string;
    unitCost: string | null;
    costSource: string;
    isReversal: boolean;
    occurredAt: string;
  }>;
  fifoLayers: Array<{
    id: string;
    productId: string;
    productName: string;
    originalQty: string;
    remainingQty: string;
    baseUnitCost: string | null;
    extraUnitCost: string;
    unitCost: string | null;
    costSource: string;
    isClosed: boolean;
    isVoided: boolean;
  }>;
  costVisible: boolean;
}

/* -------------------------------------------------------------------------- */
/* 3D.6 — Purchasing Analytics DTOs                                           */
/* -------------------------------------------------------------------------- */

export interface PurchasingAnalyticsOverviewDto {
  summary: {
    activeSuppliersCount: number;
    ordersTotal: number;
    ordersOpenOrPartial: number;
    ordersClosedShort: number;
    erpReceiptsPostedCount: number;
    historicalCloudshopReceiptsCount: number;
    erpGoodsPurchasedTotal: string | null;
    erpExtraExpensesTotal: string | null;
    erpLandedCostTotal: string | null;
    extraExpensesSharePct: number | null;
  };
  supplierReliability: Array<{
    supplierId: string;
    supplierName: string;
    isGenericSourceSupplier: boolean;
    ordersTotal: number;
    ordersCompleted: number;
    ordersClosedShort: number;
    orderedQtyTotal: string;
    receivedQtyTotal: string;
    fulfillmentRatePct: number | null;
    overDeliveryReceiptsCount: number;
    plannedLeadTimeAvgDays: number | null;
    actualLeadTimeAvgDays: number | null;
    onTimeRatePct: number | null;
    receiptsCount: number;
    receiptsTotal: string | null;
  }>;
  recentPurchasePriceDynamics: Array<{
    productId: string;
    productName: string;
    productSku: string | null;
    supplierId: string | null;
    supplierName: string | null;
    receiptId: string;
    receiptNumber: string;
    receivedAt: string;
    qty: string;
    baseUnitPrice: string | null;
    extraUnitCost: string;
    landedUnitCost: string | null;
    retailPrice: string;
    previousBaseUnitPrice: string | null;
    priceDeltaPct: number | null;
  }>;
  costVisible: boolean;
}

/* -------------------------------------------------------------------------- */
/* Receipt Document Recognition (DeepSeek Vision / Text)                      */
/* -------------------------------------------------------------------------- */

export const recognizePurchaseReceiptSchema = z.object({
  fileName: z.string().trim().min(1, 'Укажите имя файла').max(255),
  mimeType: z.string().trim().max(120).default('application/octet-stream'),
  dataBase64: z.string().trim().min(16, 'Пустой файл').max(14_500_000, 'Файл превышает допустимый размер 10 МБ'),
  extraImagesBase64: z
    .array(z.string().trim().min(16).max(6_000_000))
    .max(4)
    .optional(),
  warehouseId: uuidSchema.optional(),
});

export type RecognizePurchaseReceiptInput = z.infer<typeof recognizePurchaseReceiptSchema>;

export type RecognizedProductMatchConfidence =
  | 'exact_sku'
  | 'exact_name'
  | 'fuzzy_name'
  | 'unmatched';

export interface RecognizedCatalogCandidateDto {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  purchasePrice: string | null;
}

export interface RecognizedReceiptItemDto {
  rawName: string;
  sku: string | null;
  description: string | null;
  qty: string;
  unit: string | null;
  unitPrice: string | null;
  lineTotal: string | null;
  matchConfidence: RecognizedProductMatchConfidence;
  matchedProduct: RecognizedCatalogCandidateDto | null;
  suggestedProducts?: RecognizedCatalogCandidateDto[];
}

export interface RecognizePurchaseReceiptResponseDto {
  isProductDocument: boolean;
  documentSummary: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  supplierName: string | null;
  matchedSupplierId: string | null;
  documentTotal: string | null;
  computedItemsTotal: string;
  items: RecognizedReceiptItemDto[];
  mode: 'vision' | 'text';
  model: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  } | null;
}

