import { z } from 'zod';

// ============================================================================
// GNSL CLOUD — Stage 3C Shared Warehouse Operations Contracts & DTOs
// ============================================================================

export const WAREHOUSE_DOC_TYPES = [
  'purchase_receipt',
  'stock_adjustment',
  'stock_transfer',
  'inventory_count',
] as const;

export type WarehouseDocType = (typeof WAREHOUSE_DOC_TYPES)[number];

export const WAREHOUSE_OPERATION_KINDS = [
  'receipt',
  'write_off',
  'adjustment',
  'transfer',
  'inventory_count',
] as const;

export type WarehouseOperationKind = (typeof WAREHOUSE_OPERATION_KINDS)[number];

export const WAREHOUSE_DOC_STATUSES = [
  'draft',
  'pending_review',
  'posted',
  'cancelled',
] as const;

export type WarehouseDocStatus = (typeof WAREHOUSE_DOC_STATUSES)[number];

export const RECEIPT_COST_SOURCES = ['purchase_doc', 'estimated', 'unknown'] as const;
export type ReceiptCostSource = (typeof RECEIPT_COST_SOURCES)[number];

export const ADJUSTMENT_COST_SOURCES = [
  'purchase_doc',
  'erp_calculated',
  'estimated',
  'unknown',
] as const;
export type AdjustmentCostSource = (typeof ADJUSTMENT_COST_SOURCES)[number];

export const STOCK_ADJUSTMENT_KINDS = ['write_off', 'surplus', 'correction'] as const;
export type OperationalAdjustmentKind = (typeof STOCK_ADJUSTMENT_KINDS)[number];

const uuidSchema = z.string().uuid('Некорректный UUID');
const decimalStringSchema = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^-?\d+(?:\.\d+)?$/.test(v), 'Некорректное числовое значение');

const positiveQtySchema = decimalStringSchema.refine((v) => Number(v) > 0, 'Количество должно быть больше 0');
const nonNegQtySchema = decimalStringSchema.refine((v) => Number(v) >= 0, 'Количество не может быть отрицательным');
const nonNegMoneySchema = decimalStringSchema.refine((v) => Number(v) >= 0, 'Сумма не может быть отрицательной');
const isoDateTimeOptional = z.string().datetime({ offset: true }).optional();

// --- Warehouses ---

export const createWarehouseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, 'Код склада минимум 2 символа')
    .max(40, 'Код склада максимум 40 символов')
    .regex(/^[A-Za-z0-9_-]+$/, 'Код склада: латиница, цифры, дефис или подчёркивание'),
  name: z.string().trim().min(2, 'Название склада обязательно').max(160),
  address: z.string().trim().max(400).optional().nullable(),
});

export type CreateWarehouseInput = z.infer<typeof createWarehouseSchema>;

export interface WarehouseRecordDto {
  id: string;
  code: string;
  name: string;
  address: string | null;
  isDefault: boolean;
  isActive: boolean;
  source: 'cloudshop' | 'erp';
  isPreCutoverTest: boolean;
  createdAt: string;
}

// --- Receipt (Приёмка / purchase_receipt) ---

export const receiptItemInputSchema = z
  .object({
    productId: uuidSchema,
    qty: positiveQtySchema,
    unitPrice: nonNegMoneySchema.nullable().optional(),
    allocatedExtraCost: nonNegMoneySchema.optional().default('0.00'),
    costSource: z.enum(RECEIPT_COST_SOURCES).optional(),
    supplierSku: z.string().trim().max(120).optional().nullable(),
    note: z.string().trim().max(500).optional().nullable(),
  })
  .superRefine((val, ctx) => {
    const hasPrice = val.unitPrice !== undefined && val.unitPrice !== null && val.unitPrice !== '';
    const effectiveSource = val.costSource ?? (hasPrice ? 'purchase_doc' : 'unknown');
    if (effectiveSource === 'unknown' && hasPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'При источнике себестоимости unknown цена должна отсутствовать (null).',
        path: ['unitPrice'],
      });
    }
    if (effectiveSource !== 'unknown' && !hasPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Укажите закупочную цену или выберите "Себестоимость неизвестна".',
        path: ['unitPrice'],
      });
    }
  });

export const createReceiptSchema = z.object({
  warehouseId: uuidSchema,
  supplierId: uuidSchema.nullable().optional(),
  receivedAt: isoDateTimeOptional,
  currency: z.string().trim().length(3).optional().default('RUB'),
  extraCostsAmount: nonNegMoneySchema.optional().default('0.00'),
  reason: z.string().trim().max(300).optional().nullable(),
  externalReference: z.string().trim().max(160).optional().nullable(),
  note: z.string().trim().max(2000).optional().nullable(),
  idempotencyKey: z.string().trim().min(1).max(160).optional().nullable(),
  items: z.array(receiptItemInputSchema).min(1, 'Добавьте хотя бы одну позицию'),
});

export const updateReceiptSchema = createReceiptSchema.omit({ idempotencyKey: true });

export type CreateReceiptInput = z.infer<typeof createReceiptSchema>;
export type UpdateReceiptInput = z.infer<typeof updateReceiptSchema>;

// --- Stock Adjustment / Write-Off (Списание / Корректировка / Оприходование) ---

export const adjustmentItemInputSchema = z.object({
  productId: uuidSchema,
  qtyDelta: decimalStringSchema.refine((v) => Number(v) !== 0, 'Изменение количества не может быть равно 0'),
  targetQty: decimalStringSchema.nullable().optional(),
  unitCost: nonNegMoneySchema.nullable().optional(),
  costSource: z.enum(ADJUSTMENT_COST_SOURCES).optional(),
  note: z.string().trim().max(500).optional().nullable(),
});

export const createAdjustmentSchema = z
  .object({
    warehouseId: uuidSchema,
    adjustmentKind: z.enum(STOCK_ADJUSTMENT_KINDS),
    occurredAt: isoDateTimeOptional,
    reason: z.string().trim().min(2, 'Укажите причину операции').max(500),
    note: z.string().trim().max(2000).optional().nullable(),
    idempotencyKey: z.string().trim().min(1).max(160).optional().nullable(),
    items: z.array(adjustmentItemInputSchema).min(1, 'Добавьте хотя бы одну позицию'),
  })
  .superRefine((val, ctx) => {
    for (let i = 0; i < val.items.length; i += 1) {
      const delta = Number(val.items[i].qtyDelta);
      if (val.adjustmentKind === 'write_off' && delta >= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для списания количество изменения должно быть отрицательным.',
          path: ['items', i, 'qtyDelta'],
        });
      }
      if (val.adjustmentKind === 'surplus' && delta <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для оприходования количество изменения должно быть положительным.',
          path: ['items', i, 'qtyDelta'],
        });
      }
    }
  });

export const updateAdjustmentSchema = z
  .object({
    warehouseId: uuidSchema,
    adjustmentKind: z.enum(STOCK_ADJUSTMENT_KINDS),
    occurredAt: isoDateTimeOptional,
    reason: z.string().trim().min(2, 'Укажите причину операции').max(500),
    note: z.string().trim().max(2000).optional().nullable(),
    items: z.array(adjustmentItemInputSchema).min(1, 'Добавьте хотя бы одну позицию'),
  })
  .superRefine((val, ctx) => {
    for (let i = 0; i < val.items.length; i += 1) {
      const delta = Number(val.items[i].qtyDelta);
      if (val.adjustmentKind === 'write_off' && delta >= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для списания количество изменения должно быть отрицательным.',
          path: ['items', i, 'qtyDelta'],
        });
      }
      if (val.adjustmentKind === 'surplus' && delta <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Для оприходования количество изменения должно быть положительным.',
          path: ['items', i, 'qtyDelta'],
        });
      }
    }
  });

export type CreateAdjustmentInput = z.infer<typeof createAdjustmentSchema>;
export type UpdateAdjustmentInput = z.infer<typeof updateAdjustmentSchema>;

// --- Stock Transfer (Перемещение между складами) ---

export const transferItemInputSchema = z.object({
  productId: uuidSchema,
  qty: positiveQtySchema,
  note: z.string().trim().max(500).optional().nullable(),
});

export const createTransferSchema = z
  .object({
    fromWarehouseId: uuidSchema,
    toWarehouseId: uuidSchema,
    transferredAt: isoDateTimeOptional,
    reason: z.string().trim().max(500).optional().nullable(),
    note: z.string().trim().max(2000).optional().nullable(),
    idempotencyKey: z.string().trim().min(1).max(160).optional().nullable(),
    items: z.array(transferItemInputSchema).min(1, 'Добавьте хотя бы одну позицию'),
  })
  .refine((val) => val.fromWarehouseId !== val.toWarehouseId, {
    message: 'Склад-отправитель и склад-получатель должны различаться.',
    path: ['toWarehouseId'],
  });

export const updateTransferSchema = z
  .object({
    fromWarehouseId: uuidSchema,
    toWarehouseId: uuidSchema,
    transferredAt: isoDateTimeOptional,
    reason: z.string().trim().max(500).optional().nullable(),
    note: z.string().trim().max(2000).optional().nullable(),
    items: z.array(transferItemInputSchema).min(1, 'Добавьте хотя бы одну позицию'),
  })
  .refine((val) => val.fromWarehouseId !== val.toWarehouseId, {
    message: 'Склад-отправитель и склад-получатель должны различаться.',
    path: ['toWarehouseId'],
  });

export type CreateTransferInput = z.infer<typeof createTransferSchema>;
export type UpdateTransferInput = z.infer<typeof updateTransferSchema>;

// --- Inventory Count (Инвентаризация) ---

export const inventoryCountItemInputSchema = z.object({
  productId: uuidSchema,
  countedQty: nonNegQtySchema.nullable().optional(),
  unitCost: nonNegMoneySchema.nullable().optional(),
  costSource: z.enum(ADJUSTMENT_COST_SOURCES).optional(),
  note: z.string().trim().max(500).optional().nullable(),
});

export const createInventoryCountSchema = z.object({
  warehouseId: uuidSchema,
  countedAt: isoDateTimeOptional,
  reason: z.string().trim().max(500).optional().nullable(),
  note: z.string().trim().max(2000).optional().nullable(),
  idempotencyKey: z.string().trim().min(1).max(160).optional().nullable(),
  items: z.array(inventoryCountItemInputSchema).default([]),
});

export const updateInventoryCountSchema = createInventoryCountSchema.omit({ idempotencyKey: true });

export const populateInventoryCountSchema = z.object({
  categoryId: uuidSchema.optional(),
  includeZeroStock: z.boolean().optional().default(false),
  includeUnknownStock: z.boolean().optional().default(true),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional().default(150),
});

export type CreateInventoryCountInput = z.infer<typeof createInventoryCountSchema>;
export type UpdateInventoryCountInput = z.infer<typeof updateInventoryCountSchema>;
export type PopulateInventoryCountInput = z.infer<typeof populateInventoryCountSchema>;

// --- Lifecycle Action Inputs ---

export const postWarehouseDocumentSchema = z.object({
  confirmNegativeStock: z.boolean().optional().default(false),
  idempotencyKey: z.string().trim().min(1).max(160).optional().nullable(),
});

export const cancelWarehouseDocumentSchema = z.object({
  cancelReason: z.string().trim().min(2, 'Укажите причину отмены (минимум 2 символа)').max(500),
});

export const transitionWarehouseDocumentSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

export const reviewDiscrepancySchema = z.object({
  status: z.enum(['open', 'in_review', 'resolved', 'ignored']),
  resolutionNote: z.string().trim().min(2, 'Укажите комментарий проверки').max(1000),
});

export type PostWarehouseDocumentInput = z.infer<typeof postWarehouseDocumentSchema>;
export type CancelWarehouseDocumentInput = z.infer<typeof cancelWarehouseDocumentSchema>;
export type ReviewDiscrepancyInput = z.infer<typeof reviewDiscrepancySchema>;

// --- Query Schemas ---

export const warehouseDocumentsQuerySchema = z.object({
  operationKind: z.enum(WAREHOUSE_OPERATION_KINDS).optional(),
  docType: z.enum(WAREHOUSE_DOC_TYPES).optional(),
  status: z.enum(WAREHOUSE_DOC_STATUSES).optional(),
  warehouseId: uuidSchema.optional(),
  source: z.enum(['cloudshop', 'erp']).optional(),
  search: z.string().trim().max(120).optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type WarehouseDocumentsQuery = z.infer<typeof warehouseDocumentsQuerySchema>;

// --- Response DTOs ---

export interface NegativeStockShortageItemDto {
  productId: string;
  productName: string;
  sku: string | null;
  warehouseId: string;
  warehouseName: string;
  currentQty: string | null;
  isStockUnknown: boolean;
  requestedOutflowQty: string;
  projectedQty: string;
}

export interface WarehouseDocumentListItemDto {
  docType: WarehouseDocType;
  operationKind: WarehouseOperationKind;
  id: string;
  documentNumber: string;
  status: WarehouseDocStatus;
  docDate: string;
  warehouseId: string;
  warehouseName: string;
  toWarehouseId: string | null;
  toWarehouseName: string | null;
  supplierId: string | null;
  supplierName: string | null;
  adjustmentKind: string | null;
  reason: string | null;
  itemsCount: number;
  totalQtyAbs: string;
  totalAmount: string | null;
  costVisible: boolean;
  source: 'cloudshop' | 'erp';
  isPreCutoverTest: boolean;
  negativeStockConfirmed: boolean;
  createdByName: string | null;
  postedAt: string | null;
  cancelledAt: string | null;
}

export interface WarehouseDocumentLineDto {
  id: string;
  productId: string;
  productName: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  qty: string | null;
  qtyDelta: string | null;
  expectedQty: string | null;
  expectedIsUnknown: boolean;
  countedQty: string | null;
  diffQty: string | null;
  targetQty: string | null;
  currentLedgerQty: string | null;
  currentStockUnknown: boolean;
  unitCost: string | null;
  allocatedExtraCost: string | null;
  totalCost: string | null;
  costSource: string | null;
  costCompleteness: string | null;
  supplierSku: string | null;
  note: string | null;
}

export interface WarehouseLinkedMovementDto {
  id: string;
  occurredAt: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  sku: string | null;
  movementType: string;
  qtyDelta: string;
  unitCost: string | null;
  costSource: string;
  isReversal: boolean;
  reversalOfMovementId: string | null;
}

export interface WarehouseFifoLayerDto {
  id: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  sku: string | null;
  sourceMovementId: string;
  layerKind: string;
  receivedAt: string;
  originalQty: string;
  remainingQty: string;
  unitCost: string | null;
  costSource: string;
  sourceCostLayerId: string | null;
  isClosed: boolean;
  isVoided: boolean;
}

export interface WarehouseFifoAllocationDto {
  id: string;
  costLayerId: string;
  outflowMovementId: string;
  productId: string;
  productName: string;
  sku: string | null;
  allocatedQty: string;
  unitCost: string | null;
  totalCost: string | null;
  isReversed: boolean;
  createdAt: string;
}

export interface WarehouseNegativeQueueItemDto {
  id: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  sku: string | null;
  outflowMovementId: string;
  shortageQty: string;
  settledQty: string;
  status: 'open' | 'partially_settled' | 'settled' | 'cancelled';
  occurredAt: string;
  settledAt: string | null;
  cancelledAt: string | null;
}

export interface WarehouseAuditEntryDto {
  id: string;
  createdAt: string;
  action: string;
  actorUserId: string | null;
  actorName: string | null;
  source: string;
  result: string;
  oldValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
}

export interface WarehouseDocumentDetailDto {
  docType: WarehouseDocType;
  operationKind: WarehouseOperationKind;
  id: string;
  documentNumber: string;
  status: WarehouseDocStatus;
  docDate: string;
  warehouseId: string;
  warehouseName: string;
  toWarehouseId: string | null;
  toWarehouseName: string | null;
  supplierId: string | null;
  supplierName: string | null;
  adjustmentKind: string | null;
  currency: string | null;
  extraCostsAmount: string | null;
  totalAmount: string | null;
  costCompleteness: string | null;
  reason: string | null;
  externalReference: string | null;
  note: string | null;
  source: 'cloudshop' | 'erp';
  isPreCutoverTest: boolean;
  negativeStockConfirmed: boolean;
  negativeStockConfirmedAt: string | null;
  negativeStockConfirmedByName: string | null;
  copiedFromId: string | null;
  createdAt: string;
  createdByName: string | null;
  postedAt: string | null;
  postedByName: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  costVisible: boolean;
  items: WarehouseDocumentLineDto[];
  movements: WarehouseLinkedMovementDto[];
  fifoLayers: WarehouseFifoLayerDto[];
  fifoAllocations: WarehouseFifoAllocationDto[];
  negativeStockQueue: WarehouseNegativeQueueItemDto[];
  auditLogs: WarehouseAuditEntryDto[];
  negativeStockPreview: NegativeStockShortageItemDto[];
}

export interface WarehouseSupplierOptionDto {
  id: string;
  name: string;
  inn: string | null;
  isActive: boolean;
}

export interface WarehouseProductSearchItemDto {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  productKind: string;
  retailPrice: string | null;
  purchasePrice: string | null;
  costVisible: boolean;
  currentLedgerQty: string | null;
  currentPhysicalQty: string | null;
  currentAvailableQty: string | null;
  isStockUnknown: boolean;
}

export interface WarehouseFifoOverviewDto {
  costVisible: boolean;
  openLayersCount: number;
  openLayersQty: string;
  openLayersTotalValue: string | null;
  unknownCostLayersCount: number;
  openNegativeQueueCount: number;
  openNegativeQueueQty: string;
}
