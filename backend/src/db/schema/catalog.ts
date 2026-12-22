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
    erpManagedFields: text('erp_managed_fields').array().notNull().default(sql`'{}'::text[]`),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_categories_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_categories_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    uniqueIndex('uq_categories_source_external_id')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    index('idx_categories_parent_sort').on(table.parentId, table.sortOrder),
    index('idx_categories_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
  ],
);

export const brands = pgTable(
  'brands',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    country: text('country'),
    websiteUrl: text('website_url'),
    isActive: boolean('is_active').notNull().default(true),
    source: text('source').notNull().default('erp'),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_brands_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check('chk_brands_slug_nonempty', sql`length(trim(${table.slug})) > 0`),
    check('chk_brands_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_brands_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    uniqueIndex('uq_brands_name_lower').on(sql`lower(trim(${table.name}))`),
    uniqueIndex('uq_brands_slug_lower').on(sql`lower(trim(${table.slug}))`),
    index('idx_brands_active').on(table.isActive),
    index('idx_brands_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
  ],
);

export const productAttributes = pgTable(
  'product_attributes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    categoryId: uuid('category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    dataType: text('data_type').notNull(),
    unit: text('unit'),
    enumOptions: jsonb('enum_options'),
    isVariantAxis: boolean('is_variant_axis').notNull().default(false),
    isRequired: boolean('is_required').notNull().default(false),
    isFilterable: boolean('is_filterable').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_product_attributes_code_nonempty', sql`length(trim(${table.code})) > 0`),
    check('chk_product_attributes_name_nonempty', sql`length(trim(${table.name})) > 0`),
    check(
      'chk_product_attributes_data_type',
      sql`${table.dataType} IN ('string', 'number', 'boolean', 'enum')`,
    ),
    check(
      'chk_product_attributes_enum_options',
      sql`${table.dataType} <> 'enum' OR (${table.enumOptions} IS NOT NULL AND jsonb_typeof(${table.enumOptions}) = 'array' AND jsonb_array_length(${table.enumOptions}) > 0)`,
    ),
    uniqueIndex('uq_product_attributes_code_lower').on(sql`lower(trim(${table.code}))`),
    index('idx_product_attributes_category_sort').on(table.categoryId, table.sortOrder),
    index('idx_product_attributes_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.isPreCutoverTest} = TRUE`),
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
    brandId: uuid('brand_id').references(() => brands.id, {
      onDelete: 'set null',
    }),
    productKind: text('product_kind').notNull().default('simple'),
    parentProductId: uuid('parent_product_id').references((): AnyPgColumn => products.id, {
      onDelete: 'restrict',
    }),
    variantAttributes: jsonb('variant_attributes'),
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
    erpManagedFields: text('erp_managed_fields').array().notNull().default(sql`'{}'::text[]`),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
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
      'chk_products_kind',
      sql`${table.productKind} IN ('simple', 'parent_template', 'variant')`,
    ),
    check(
      'chk_products_variant_parent_consistency',
      sql`(${table.productKind} = 'variant' AND ${table.parentProductId} IS NOT NULL) OR (${table.productKind} <> 'variant' AND ${table.parentProductId} IS NULL)`,
    ),
    check(
      'chk_products_no_self_parent',
      sql`${table.parentProductId} IS NULL OR ${table.parentProductId} <> ${table.id}`,
    ),
    check(
      'chk_products_variant_attrs_object',
      sql`${table.variantAttributes} IS NULL OR jsonb_typeof(${table.variantAttributes}) = 'object'`,
    ),
    check(
      'chk_products_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    check(
      'chk_products_strategic_role',
      sql`${table.strategicRole} IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')`,
    ),
    index('idx_products_category_active').on(table.categoryId, table.isActive),
    index('idx_products_brand_active')
      .on(table.brandId, table.isActive)
      .where(sql`${table.brandId} IS NOT NULL`),
    index('idx_products_parent_product')
      .on(table.parentProductId)
      .where(sql`${table.parentProductId} IS NOT NULL`),
    index('idx_products_kind').on(table.productKind),
    index('idx_products_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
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

export const productAttributeValues = pgTable(
  'product_attribute_values',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    attributeId: uuid('attribute_id')
      .notNull()
      .references(() => productAttributes.id, { onDelete: 'cascade' }),
    valueText: text('value_text'),
    valueNumber: numeric('value_number', { precision: 14, scale: 4 }),
    valueBoolean: boolean('value_boolean'),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_product_attribute_values_single_typed_value',
      sql`((CASE WHEN ${table.valueText} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.valueNumber} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.valueBoolean} IS NOT NULL THEN 1 ELSE 0 END)) = 1`,
    ),
    uniqueIndex('uq_product_attribute_values_product_attr').on(table.productId, table.attributeId),
    index('idx_product_attribute_values_attr').on(table.attributeId),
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
    reason: text('reason'),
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
