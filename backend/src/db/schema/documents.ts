import { desc, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { products } from './catalog.ts';
import { customers } from './customers.ts';
import { warehouses } from './inventory.ts';
import { cloudshopRawRecords } from './sync.ts';

export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    inn: text('inn'),
    kpp: text('kpp'),
    phone: text('phone'),
    email: text('email'),
    contacts: jsonb('contacts'),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    source: text('source').notNull(),
    externalId: text('external_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_suppliers_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    uniqueIndex('uq_suppliers_source_external_id')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    index('idx_suppliers_name_lower').on(sql`lower(${table.name})`),
  ],
);

export const purchaseReceipts = pgTable(
  'purchase_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    receiptNumber: text('receipt_number').notNull(),
    supplierId: uuid('supplier_id').references(() => suppliers.id),
    purchaseOrderId: uuid('purchase_order_id'),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    status: text('status').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    discountAmount: numeric('discount_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    extraCostsAmount: numeric('extra_costs_amount', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    externalFinancialStatus: text('external_financial_status'),
    note: text('note'),
    source: text('source').notNull(),
    externalId: text('external_id'),
    externalUuid: text('external_uuid'),
    rawPayloadId: uuid('raw_payload_id').references(() => cloudshopRawRecords.id),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
    cancelReason: text('cancel_reason'),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_purchase_receipts_status',
      sql`${table.status} IN ('draft', 'pending_review', 'posted', 'cancelled')`,
    ),
    check('chk_purchase_receipts_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_purchase_receipts_cancelled_consistency',
      sql`${table.source} <> 'erp' OR (${table.status} = 'cancelled' AND ${table.cancelledAt} IS NOT NULL) OR (${table.status} <> 'cancelled' AND ${table.cancelledAt} IS NULL)`,
    ),
    check(
      'chk_purchase_receipts_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    uniqueIndex('uq_purchase_receipts_source_ext')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    index('idx_purchase_receipts_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
    index('idx_purchase_receipts_received_at').on(desc(table.receivedAt)),
    index('idx_purchase_receipts_supplier_received').on(table.supplierId, desc(table.receivedAt)),
  ],
);

export const purchaseReceiptItems = pgTable(
  'purchase_receipt_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    receiptId: uuid('receipt_id')
      .notNull()
      .references(() => purchaseReceipts.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    purchaseOrderItemId: uuid('purchase_order_item_id'),
    qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
    allocatedExtraCost: numeric('allocated_extra_cost', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),
    lineTotal: numeric('line_total', { precision: 14, scale: 2 }).notNull(),
    supplierSku: text('supplier_sku'),
  },
  (table) => [
    check('chk_purchase_receipt_items_qty', sql`${table.qty} > 0`),
    check('chk_purchase_receipt_items_unit_price', sql`${table.unitPrice} >= 0`),
    index('idx_purchase_receipt_items_receipt').on(table.receiptId),
    index('idx_purchase_receipt_items_product_receipt').on(table.productId, table.receiptId),
  ],
);

export const sales = pgTable(
  'sales',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    saleNumber: text('sale_number').notNull(),
    channel: text('channel').notNull(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    customerId: uuid('customer_id').references(() => customers.id),
    onlineOrderId: uuid('online_order_id').unique(),
    cashShiftId: uuid('cash_shift_id'),
    status: text('status').notNull(),
    soldAt: timestamp('sold_at', { withTimezone: true }).notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    discountAmount: numeric('discount_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    totalCost: numeric('total_cost', { precision: 14, scale: 2 }),
    costCompleteness: text('cost_completeness').notNull().default('missing'),
    paymentMethodSummary: text('payment_method_summary'),
    externalFinancialStatus: text('external_financial_status'),
    externalReflectionStatus: text('external_reflection_status')
      .notNull()
      .default('not_applicable'),
    externalReflectedAt: timestamp('external_reflected_at', { withTimezone: true }),
    note: text('note'),
    source: text('source').notNull(),
    externalId: text('external_id'),
    externalUuid: text('external_uuid'),
    rawPayloadId: uuid('raw_payload_id').references(() => cloudshopRawRecords.id),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    externalActorName: text('external_actor_name'),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
    cancelReason: text('cancel_reason'),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    idempotencyKey: text('idempotency_key'),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    copiedFromId: uuid('copied_from_id').references((): AnyPgColumn => sales.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_sales_channel', sql`${table.channel} IN ('retail_pos', 'online_store')`),
    check(
      'chk_sales_status',
      sql`${table.status} IN ('draft', 'pending_review', 'posted', 'cancelled')`,
    ),
    check(
      'chk_sales_cost_completeness',
      sql`${table.costCompleteness} IN ('full', 'partial', 'missing')`,
    ),
    check(
      'chk_sales_payment_method_summary',
      sql`${table.paymentMethodSummary} IS NULL OR ${table.paymentMethodSummary} IN ('cash', 'card', 'sbp', 'mixed', 'unknown')`,
    ),
    check(
      'chk_sales_external_reflection_status',
      sql`${table.externalReflectionStatus} IN ('not_applicable', 'pending_cloudshop', 'confirmed_in_cloudshop')`,
    ),
    check('chk_sales_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_sales_cancelled_consistency',
      sql`${table.source} <> 'erp' OR (${table.status} = 'cancelled' AND ${table.cancelledAt} IS NOT NULL) OR (${table.status} <> 'cancelled' AND ${table.cancelledAt} IS NULL)`,
    ),
    check(
      'chk_sales_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    check('chk_sales_version_pos', sql`${table.version} >= 1`),
    check('chk_sales_subtotal_nonneg', sql`${table.subtotalAmount} >= 0`),
    check('chk_sales_discount_nonneg', sql`${table.discountAmount} >= 0`),
    check('chk_sales_total_amount_nonneg', sql`${table.totalAmount} >= 0`),
    check(
      'chk_sales_total_cost_nonneg',
      sql`${table.totalCost} IS NULL OR ${table.totalCost} >= 0`,
    ),
    uniqueIndex('uq_sales_source_ext')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    uniqueIndex('uq_sales_idempotency_key')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index('idx_sales_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
    index('idx_sales_sold_status').on(desc(table.soldAt), table.status),
    index('idx_sales_customer_sold')
      .on(table.customerId, desc(table.soldAt))
      .where(sql`${table.customerId} IS NOT NULL`),
    index('idx_sales_warehouse_sold').on(table.warehouseId, desc(table.soldAt)),
    index('idx_sales_pending_reflection')
      .on(table.externalReflectionStatus)
      .where(sql`${table.externalReflectionStatus} = 'pending_cloudshop'`),
  ],
);

export const saleItems = pgTable(
  'sale_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => products.id),
    productNameSnapshot: text('product_name_snapshot').notNull(),
    skuSnapshot: text('sku_snapshot'),
    qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
    baseUnitPrice: numeric('base_unit_price', { precision: 14, scale: 2 }),
    discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }),
    discountAmount: numeric('discount_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    lineTotal: numeric('line_total', { precision: 14, scale: 2 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 14, scale: 2 }),
    costSource: text('cost_source').notNull().default('unknown'),
    priceOverrideReason: text('price_override_reason'),
    note: text('note'),
  },
  (table) => [
    check('chk_sale_items_qty', sql`${table.qty} > 0`),
    check('chk_sale_items_unit_price_nonneg', sql`${table.unitPrice} >= 0`),
    check('chk_sale_items_discount_nonneg', sql`${table.discountAmount} >= 0`),
    check('chk_sale_items_line_total_nonneg', sql`${table.lineTotal} >= 0`),
    check(
      'chk_sale_items_unit_cost_nonneg',
      sql`${table.unitCost} IS NULL OR ${table.unitCost} >= 0`,
    ),
    check(
      'chk_sale_items_base_unit_price_nonneg',
      sql`${table.baseUnitPrice} IS NULL OR ${table.baseUnitPrice} >= 0`,
    ),
    check(
      'chk_sale_items_discount_percent_bounds',
      sql`${table.discountPercent} IS NULL OR (${table.discountPercent} >= 0 AND ${table.discountPercent} <= 100)`,
    ),
    check(
      'chk_sale_items_cost_source',
      sql`${table.costSource} IN ('cloudshop_movement', 'erp_calculated', 'estimated', 'unknown')`,
    ),
    index('idx_sale_items_sale').on(table.saleId),
    index('idx_sale_items_product_sale').on(table.productId, table.saleId),
  ],
);

export const returns = pgTable(
  'returns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    returnNumber: text('return_number').notNull(),
    returnType: text('return_type').notNull(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    originalSaleId: uuid('original_sale_id').references(() => sales.id),
    originalPurchaseReceiptId: uuid('original_purchase_receipt_id').references(
      () => purchaseReceipts.id,
    ),
    customerId: uuid('customer_id').references(() => customers.id),
    supplierId: uuid('supplier_id').references(() => suppliers.id),
    cashShiftId: uuid('cash_shift_id'),
    status: text('status').notNull(),
    returnedAt: timestamp('returned_at', { withTimezone: true }).notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    totalCost: numeric('total_cost', { precision: 14, scale: 2 }),
    costCompleteness: text('cost_completeness').notNull().default('missing'),
    refundMethodSummary: text('refund_method_summary'),
    reasonCode: text('reason_code'),
    reasonNote: text('reason_note'),
    source: text('source').notNull(),
    externalId: text('external_id'),
    rawPayloadId: uuid('raw_payload_id').references(() => cloudshopRawRecords.id),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
    cancelReason: text('cancel_reason'),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    idempotencyKey: text('idempotency_key'),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    copiedFromId: uuid('copied_from_id').references((): AnyPgColumn => returns.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_returns_return_type',
      sql`${table.returnType} IN ('customer_return', 'supplier_return')`,
    ),
    check(
      'chk_returns_status',
      sql`${table.status} IN ('draft', 'pending_review', 'posted', 'cancelled')`,
    ),
    check('chk_returns_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_returns_cancelled_consistency',
      sql`${table.source} <> 'erp' OR (${table.status} = 'cancelled' AND ${table.cancelledAt} IS NOT NULL) OR (${table.status} <> 'cancelled' AND ${table.cancelledAt} IS NULL)`,
    ),
    check(
      'chk_returns_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    check('chk_returns_version_pos', sql`${table.version} >= 1`),
    check('chk_returns_total_amount_nonneg', sql`${table.totalAmount} >= 0`),
    check(
      'chk_returns_total_cost_nonneg',
      sql`${table.totalCost} IS NULL OR ${table.totalCost} >= 0`,
    ),
    check(
      'chk_returns_cost_completeness',
      sql`${table.costCompleteness} IN ('full', 'partial', 'missing')`,
    ),
    check(
      'chk_returns_refund_method_summary',
      sql`${table.refundMethodSummary} IS NULL OR ${table.refundMethodSummary} IN ('cash', 'card', 'sbp', 'mixed', 'unknown')`,
    ),
    uniqueIndex('uq_returns_source_ext')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    uniqueIndex('uq_returns_idempotency_key')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index('idx_returns_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
    index('idx_returns_original_sale')
      .on(table.originalSaleId)
      .where(sql`${table.originalSaleId} IS NOT NULL`),
    index('idx_returns_returned_type').on(desc(table.returnedAt), table.returnType),
  ],
);

export const returnItems = pgTable(
  'return_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    returnId: uuid('return_id')
      .notNull()
      .references(() => returns.id, { onDelete: 'cascade' }),
    originalSaleItemId: uuid('original_sale_item_id').references(() => saleItems.id, {
      onDelete: 'restrict',
    }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    productNameSnapshot: text('product_name_snapshot'),
    skuSnapshot: text('sku_snapshot'),
    qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
    lineTotal: numeric('line_total', { precision: 14, scale: 2 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 14, scale: 2 }),
    costSource: text('cost_source').notNull().default('unknown'),
    itemCondition: text('item_condition').notNull().default('unknown'),
    restockDecision: text('restock_decision').notNull().default('restock'),
    note: text('note'),
  },
  (table) => [
    check('chk_return_items_qty', sql`${table.qty} > 0`),
    check('chk_return_items_unit_price_nonneg', sql`${table.unitPrice} >= 0`),
    check('chk_return_items_line_total_nonneg', sql`${table.lineTotal} >= 0`),
    check(
      'chk_return_items_unit_cost_nonneg',
      sql`${table.unitCost} IS NULL OR ${table.unitCost} >= 0`,
    ),
    check(
      'chk_return_items_cost_source',
      sql`${table.costSource} IN ('cloudshop_movement', 'erp_calculated', 'estimated', 'unknown')`,
    ),
    check(
      'chk_return_items_condition',
      sql`${table.itemCondition} IN ('sellable', 'damaged', 'defective', 'unknown')`,
    ),
    check(
      'chk_return_items_restock_decision',
      sql`${table.restockDecision} IN ('restock', 'write_off', 'no_stock_effect')`,
    ),
    index('idx_return_items_return').on(table.returnId),
    index('idx_return_items_product').on(table.productId),
    index('idx_return_items_original_sale_item')
      .on(table.originalSaleItemId)
      .where(sql`${table.originalSaleItemId} IS NOT NULL`),
  ],
);

export const documentSequences = pgTable(
  'document_sequences',
  {
    docType: text('doc_type').primaryKey(),
    prefix: text('prefix').notNull(),
    lastNumber: bigint('last_number', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_document_sequences_doc_type',
      sql`${table.docType} IN ('purchase_receipt', 'sale', 'return', 'stock_adjustment', 'stock_transfer', 'inventory_count', 'purchase_order', 'payment', 'financial_obligation')`,
    ),
    check('chk_document_sequences_prefix_nonempty', sql`length(trim(${table.prefix})) > 0`),
    check('chk_document_sequences_last_number_nonneg', sql`${table.lastNumber} >= 0`),
  ],
);
