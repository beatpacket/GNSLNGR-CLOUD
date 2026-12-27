import { z } from 'zod';

export const bootstrapAdminSchema = z.object({
  email: z.string().trim().email('Укажите корректный email').max(255),
  fullName: z.string().trim().min(2, 'Укажите имя сотрудника').max(150),
  password: z
    .string()
    .min(10, 'Пароль должен содержать минимум 10 символов')
    .max(128, 'Пароль слишком длинный'),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Укажите корректный email').max(255),
  password: z.string().min(1, 'Введите пароль').max(128),
});

export const updateSettingSchema = z.object({
  value: z.unknown(),
  description: z.string().max(500).optional(),
});

export const enqueueTestJobSchema = z.object({
  note: z.string().trim().max(200).optional(),
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const catalogProductsQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(200, 'Поисковый запрос слишком длинный')
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  categoryId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine(
      (v) => v === undefined || v === 'uncategorized' || UUID_REGEX.test(v),
      'Некорректный идентификатор категории',
    ),
  tagId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine((v) => v === undefined || UUID_REGEX.test(v), 'Некорректный идентификатор тега'),
  photo: z.enum(['all', 'missing', 'with_photo']).default('all'),
  sortBy: z
    .enum(['name', 'retail_price', 'sku', 'external_code', 'updated_at', 'photo_priority'])
    .default('name'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_TOKEN_REGEX = /^[a-z0-9_]+$/i;

const optionalTrimmedSearch = z
  .string()
  .trim()
  .max(200, 'Поисковый запрос слишком длинный')
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined));

const optionalUuidField = (errorMessage: string) =>
  z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine((v) => v === undefined || UUID_REGEX.test(v), errorMessage);

const optionalIsoDateField = (errorMessage: string) =>
  z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine((v) => {
      if (v === undefined) return true;
      if (!ISO_DATE_REGEX.test(v)) return false;
      const parsed = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(v);
    }, errorMessage);

const optionalBooleanQuery = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((v) => v === true || v === 'true' || v === '1');

export const inventoryBalancesQuerySchema = z.object({
  q: optionalTrimmedSearch,
  warehouseId: optionalUuidField('Некорректный идентификатор склада'),
  productId: optionalUuidField('Некорректный идентификатор товара'),
  stockState: z
    .enum(['all', 'in_stock', 'zero', 'negative', 'unknown', 'mismatch'])
    .default('all'),
  onlyWithDiscrepancies: optionalBooleanQuery,
  sortBy: z
    .enum(['name', 'physical_qty', 'ledger_qty', 'diff_qty', 'updated_at'])
    .default('name'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const inventoryMovementsQuerySchema = z
  .object({
    q: optionalTrimmedSearch,
    warehouseId: optionalUuidField('Некорректный идентификатор склада'),
    productId: optionalUuidField('Некорректный идентификатор товара'),
    movementType: z
      .enum([
        'purchase_receipt',
        'sale',
        'customer_return',
        'supplier_return',
        'write_off',
        'adjustment',
        'inventory_count_diff',
        'transfer_out',
        'transfer_in',
      ])
      .optional()
      .or(z.literal('').transform(() => undefined)),
    direction: z.enum(['all', 'in', 'out']).default('all'),
    dateFrom: optionalIsoDateField('Некорректная дата начала периода (ожидается ГГГГ-ММ-ДД)'),
    dateTo: optionalIsoDateField('Некорректная дата окончания периода (ожидается ГГГГ-ММ-ДД)'),
    sortBy: z.enum(['occurred_at', 'qty_delta', 'product_name']).default('occurred_at'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine(
    (data) => !data.dateFrom || !data.dateTo || data.dateFrom <= data.dateTo,
    { message: 'Дата начала периода не может быть позже даты окончания', path: ['dateFrom'] },
  );

export const inventoryDiscrepanciesQuerySchema = z.object({
  q: optionalTrimmedSearch,
  warehouseId: optionalUuidField('Некорректный идентификатор склада'),
  productId: optionalUuidField('Некорректный идентификатор товара'),
  status: z.enum(['all', 'open', 'in_review', 'resolved', 'ignored']).default('all'),
  stream: z
    .enum(['all', 'reservation_conflict', 'ledger_reconciliation', 'inventory_audit'])
    .default('all'),
  severity: z.enum(['all', 'critical', 'warning', 'info']).default('all'),
  probableCause: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => (v && v.length > 0 && v !== 'all' ? v : undefined))
    .refine(
      (v) => v === undefined || SAFE_TOKEN_REGEX.test(v),
      'Некорректный код причины расхождения',
    ),
  sortBy: z.enum(['detected_at', 'deficit_abs', 'product_name', 'status']).default('detected_at'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const documentsRegistryQuerySchema = z
  .object({
    q: optionalTrimmedSearch,
    scope: z.enum(['all', 'sales', 'purchases']).default('all'),
    docType: z
      .enum([
        'all',
        'sale',
        'purchase_receipt',
        'purchase_order',
        'return',
        'stock_adjustment',
        'stock_transfer',
        'inventory_count',
      ])
      .default('all'),
    status: z
      .enum([
        'all',
        'draft',
        'pending_review',
        'posted',
        'cancelled',
        'open',
        'partial',
        'completed',
        'closed_short',
      ])
      .default('all'),
    warehouseId: optionalUuidField('Некорректный идентификатор склада'),
    productId: optionalUuidField('Некорректный идентификатор товара'),
    dateFrom: optionalIsoDateField('Некорректная дата начала периода (ожидается ГГГГ-ММ-ДД)'),
    dateTo: optionalIsoDateField('Некорректная дата окончания периода (ожидается ГГГГ-ММ-ДД)'),
    sortBy: z.enum(['doc_date', 'doc_number', 'total_amount']).default('doc_date'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine(
    (data) => !data.dateFrom || !data.dateTo || data.dateFrom <= data.dateTo,
    { message: 'Дата начала периода не может быть позже даты окончания', path: ['dateFrom'] },
  );

export const documentSummaryQuerySchema = z.object({
  scope: z.enum(['all', 'sales', 'purchases']).default('all'),
});

const SAFE_DOT_TOKEN_REGEX = /^[a-z0-9_.-]+$/i;

const optionalSafeToken = (errorMessage: string) =>
  z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => (v && v.length > 0 && v !== 'all' ? v : undefined))
    .refine((v) => v === undefined || SAFE_DOT_TOKEN_REGEX.test(v), errorMessage);

export const customersQuerySchema = z.object({
  q: optionalTrimmedSearch,
  status: z.enum(['all', 'active', 'archived', 'merged', 'inactive']).default('all'),
  activity: z.enum(['all', 'with_sales', 'without_sales']).default('all'),
  contacts: z.enum(['all', 'with_contacts', 'missing_contacts']).default('all'),
  sortBy: z
    .enum(['full_name', 'sales_count', 'sales_total', 'last_sale_at', 'updated_at'])
    .default('sales_count'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const suppliersQuerySchema = z.object({
  q: optionalTrimmedSearch,
  status: z.enum(['all', 'active', 'inactive']).default('all'),
  origin: z.enum(['all', 'identified', 'generic_source']).default('all'),
  sortBy: z
    .enum(['name', 'receipts_count', 'receipts_total', 'last_receipt_at', 'updated_at'])
    .default('receipts_count'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const integrationSyncRunsQuerySchema = z.object({
  status: z.enum(['all', 'running', 'completed', 'partial_error', 'failed']).default('all'),
  syncType: optionalSafeToken('Некорректный тип синхронизации'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const integrationImportResultsQuerySchema = z.object({
  q: optionalTrimmedSearch,
  status: z.enum(['all', 'processed', 'warning', 'failed', 'skipped_unchanged']).default('all'),
  entityType: optionalSafeToken('Некорректный тип сущности'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const integrationJobsQuerySchema = z.object({
  status: z.enum(['all', 'pending', 'running', 'completed', 'failed', 'dead_letter']).default('all'),
  jobType: optionalSafeToken('Некорректный тип фоновой задачи'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type BootstrapAdminInput = z.infer<typeof bootstrapAdminSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UpdateSettingInput = z.infer<typeof updateSettingSchema>;
export type EnqueueTestJobInput = z.infer<typeof enqueueTestJobSchema>;
export type CatalogProductsQueryInput = z.infer<typeof catalogProductsQuerySchema>;
export type InventoryBalancesQueryInput = z.infer<typeof inventoryBalancesQuerySchema>;
export type InventoryMovementsQueryInput = z.infer<typeof inventoryMovementsQuerySchema>;
export type InventoryDiscrepanciesQueryInput = z.infer<typeof inventoryDiscrepanciesQuerySchema>;
export type DocumentsRegistryQueryInput = z.infer<typeof documentsRegistryQuerySchema>;
export type DocumentSummaryQueryInput = z.infer<typeof documentSummaryQuerySchema>;
export type CustomersQueryInput = z.infer<typeof customersQuerySchema>;
export type SuppliersQueryInput = z.infer<typeof suppliersQuerySchema>;
export type IntegrationSyncRunsQueryInput = z.infer<typeof integrationSyncRunsQuerySchema>;
export type IntegrationImportResultsQueryInput = z.infer<
  typeof integrationImportResultsQuerySchema
>;
export type IntegrationJobsQueryInput = z.infer<typeof integrationJobsQuerySchema>;



