import { desc, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { warehouses } from './inventory.ts';
import { cloudshopRawRecords } from './sync.ts';

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, {
      onDelete: 'restrict',
    }),
    name: text('name').notNull(),
    slug: text('slug').unique(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    source: text('source').notNull(),
    externalId: text('external_id'),
    externalUuid: text('external_uuid'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_categories_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    uniqueIndex('uq_categories_source_external_id')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    index('idx_categories_parent_sort').on(table.parentId, table.sortOrder),
  ],
);

export const productTags = pgTable(
  'product_tags',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_product_tags_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    uniqueIndex('uq_product_tags_source_name_lower').on(table.source, sql`lower(${table.name})`),
  ],
);

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    categoryId: uuid('category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    description: text('description'),
    sku: text('sku'),
    primaryBarcode: text('primary_barcode'),
    externalCode: text('external_code'),
    pluCode: text('plu_code'),
    unit: text('unit').notNull().default('pcs'),
    weightKg: numeric('weight_kg', { precision: 10, scale: 4 }),
    dimensionsCm: jsonb('dimensions_cm'),
    retailPrice: numeric('retail_price', { precision: 14, scale: 2 }).notNull().default('0'),
    retailDiscount: numeric('retail_discount', { precision: 14, scale: 2 }).notNull().default('0'),
    lastPurchasePrice: numeric('last_purchase_price', { precision: 14, scale: 2 }),
    lastCost: numeric('last_cost', { precision: 14, scale: 2 }),
    strategicRole: text('strategic_role').notNull().default('standard'),
    isActive: boolean('is_active').notNull().default(true),
    isDeletedExternally: boolean('is_deleted_externally').notNull().default(false),
    source: text('source').notNull(),
    externalMeta: jsonb('external_meta'),
    lastRawRecordId: uuid('last_raw_record_id').references(() => cloudshopRawRecords.id),
    externalUpdatedAt: timestamp('external_updated_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_products_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_products_strategic_role',
      sql`${table.strategicRole} IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')`,
    ),
    index('idx_products_category_active').on(table.categoryId, table.isActive),
    index('idx_products_sku_lower')
      .on(sql`lower(${table.sku})`)
      .where(sql`${table.sku} IS NOT NULL`),
    index('idx_products_external_code_lower')
      .on(sql`lower(${table.externalCode})`)
      .where(sql`${table.externalCode} IS NOT NULL`),
    index('idx_products_primary_barcode')
      .on(table.primaryBarcode)
      .where(sql`${table.primaryBarcode} IS NOT NULL`),
    index('idx_products_name_trgm').using('gin', sql`${table.name} gin_trgm_ops`),
    index('idx_products_active_deleted').on(table.isActive, table.isDeletedExternally),
    index('idx_products_strategic_role')
      .on(table.strategicRole)
      .where(sql`${table.isActive} = true AND ${table.isDeletedExternally} = false`),
  ],
);

export const productTagLinks = pgTable(
  'product_tag_links',
  {
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => productTags.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.productId, table.tagId] }),
    index('idx_product_tag_links_tag_id').on(table.tagId),
  ],
);

export const productBarcodes = pgTable(
  'product_barcodes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    barcode: text('barcode').notNull(),
    barcodeType: text('barcode_type'),
    isPrimary: boolean('is_primary').notNull().default(false),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_product_barcodes_product_barcode').on(table.productId, table.barcode),
    index('idx_product_barcodes_barcode').on(table.barcode),
  ],
);

export const productExternalLinks = pgTable(
  'product_external_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    externalUuid: text('external_uuid'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_product_external_links_source_ext').on(table.source, table.externalId),
    unique('uq_product_external_links_product_source').on(table.productId, table.source),
  ],
);

export const productPriceHistory = pgTable(
  'product_price_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id),
    priceType: text('price_type').notNull(),
    price: numeric('price', { precision: 14, scale: 2 }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('RUB'),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    source: text('source').notNull(),
    sourceDocumentType: text('source_document_type'),
    sourceDocumentId: uuid('source_document_id'),
    changedByUserId: uuid('changed_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_product_price_history_price_type',
      sql`${table.priceType} IN ('retail', 'storefront', 'purchase', 'cost')`,
    ),
    check(
      'chk_product_price_history_source',
      sql`${table.source} IN ('cloudshop_catalog', 'cloudshop_purchase', 'cloudshop_movement', 'erp_manual', 'erp_doc')`,
    ),
    index('idx_product_price_history_lookup').on(
      table.productId,
      table.priceType,
      desc(table.effectiveFrom),
    ),
  ],
);
