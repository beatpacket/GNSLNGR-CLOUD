import { sql } from 'drizzle-orm';
import type {
  AttributeDataType,
  AttributeListQuery,
  BrandItem,
  BrandListQuery,
  CatalogCategoryAdminItem,
  CategoryListQuery,
  ProductAttributeItem,
} from '../../../shared/index.ts';
import { db, type DbExecutor } from '../infrastructure/database/pool.ts';
import { escapeLikePattern } from './products.repository.ts';

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  return [];
}

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

interface BrandRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  country: string | null;
  website_url: string | null;
  is_active: boolean;
  source: 'cloudshop' | 'erp';
  is_pre_cutover_test: boolean;
  products_count: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapBrandRow(row: BrandRow): BrandItem {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    country: row.country,
    websiteUrl: row.website_url,
    isActive: Boolean(row.is_active),
    source: row.source,
    isPreCutoverTest: Boolean(row.is_pre_cutover_test),
    productsCount: Number(row.products_count ?? 0),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listBrands(
  query: BrandListQuery,
  executor: DbExecutor = db,
): Promise<BrandItem[]> {
  const conditions = [sql`1 = 1`];
  if (!query.includeInactive) {
    conditions.push(sql`b.is_active = TRUE`);
  }
  if (query.q) {
    const pattern = `%${escapeLikePattern(query.q)}%`;
    conditions.push(sql`(b.name ILIKE ${pattern} ESCAPE '\\' OR b.slug ILIKE ${pattern} ESCAPE '\\')`);
  }

  const res = await executor.execute(sql`
    SELECT
      b.id,
      b.name,
      b.slug,
      b.description,
      b.country,
      b.website_url,
      b.is_active,
      b.source,
      b.is_pre_cutover_test,
      COALESCE(p.cnt, 0)::int AS products_count,
      b.created_at,
      b.updated_at
    FROM brands b
    LEFT JOIN (
      SELECT brand_id, count(*)::int AS cnt
      FROM products
      WHERE brand_id IS NOT NULL
      GROUP BY brand_id
    ) p ON p.brand_id = b.id
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY b.is_active DESC, lower(b.name) ASC
  `);

  return normalizeRows<BrandRow>(res).map(mapBrandRow);
}

export async function findBrandById(
  id: string,
  executor: DbExecutor = db,
): Promise<BrandItem | null> {
  const res = await executor.execute(sql`
    SELECT
      b.id,
      b.name,
      b.slug,
      b.description,
      b.country,
      b.website_url,
      b.is_active,
      b.source,
      b.is_pre_cutover_test,
      (SELECT count(*)::int FROM products p WHERE p.brand_id = b.id) AS products_count,
      b.created_at,
      b.updated_at
    FROM brands b
    WHERE b.id = ${id}::uuid
    LIMIT 1
  `);
  const row = normalizeRows<BrandRow>(res)[0];
  return row ? mapBrandRow(row) : null;
}

export async function insertBrandInTx(
  tx: DbExecutor,
  values: {
    name: string;
    slug: string;
    description: string | null;
    country: string | null;
    websiteUrl: string | null;
    isActive: boolean;
    isPreCutoverTest: boolean;
    createdByUserId: string;
  },
): Promise<BrandItem> {
  const res = await tx.execute(sql`
    INSERT INTO brands (
      name,
      slug,
      description,
      country,
      website_url,
      is_active,
      source,
      is_pre_cutover_test,
      created_by_user_id
    )
    VALUES (
      ${values.name},
      ${values.slug},
      ${values.description},
      ${values.country},
      ${values.websiteUrl},
      ${values.isActive},
      'erp',
      ${values.isPreCutoverTest},
      ${values.createdByUserId}::uuid
    )
    RETURNING
      id, name, slug, description, country, website_url, is_active, source,
      is_pre_cutover_test, 0::int AS products_count, created_at, updated_at
  `);
  return mapBrandRow(normalizeRows<BrandRow>(res)[0]);
}

export async function updateBrandInTx(
  tx: DbExecutor,
  id: string,
  values: {
    name: string;
    slug: string;
    description: string | null;
    country: string | null;
    websiteUrl: string | null;
    isActive: boolean;
  },
): Promise<BrandItem | null> {
  const res = await tx.execute(sql`
    UPDATE brands
    SET
      name = ${values.name},
      slug = ${values.slug},
      description = ${values.description},
      country = ${values.country},
      website_url = ${values.websiteUrl},
      is_active = ${values.isActive},
      updated_at = now()
    WHERE id = ${id}::uuid
    RETURNING
      id, name, slug, description, country, website_url, is_active, source,
      is_pre_cutover_test,
      (SELECT count(*)::int FROM products p WHERE p.brand_id = brands.id) AS products_count,
      created_at, updated_at
  `);
  const row = normalizeRows<BrandRow>(res)[0];
  return row ? mapBrandRow(row) : null;
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

interface CategoryAdminRow {
  id: string;
  parent_id: string | null;
  parent_name: string | null;
  name: string;
  slug: string | null;
  sort_order: number;
  is_active: boolean;
  source: 'cloudshop' | 'erp';
  erp_managed_fields: string[] | null;
  is_pre_cutover_test: boolean;
  products_count: number;
  children_count: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapCategoryAdminRow(row: CategoryAdminRow): CatalogCategoryAdminItem {
  return {
    id: row.id,
    parentId: row.parent_id,
    parentName: row.parent_name,
    name: row.name,
    slug: row.slug,
    sortOrder: Number(row.sort_order ?? 0),
    isActive: Boolean(row.is_active),
    source: row.source,
    erpManagedFields: toStringArray(row.erp_managed_fields),
    isPreCutoverTest: Boolean(row.is_pre_cutover_test),
    productsCount: Number(row.products_count ?? 0),
    childrenCount: Number(row.children_count ?? 0),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listCategoriesAdmin(
  query: CategoryListQuery,
  executor: DbExecutor = db,
): Promise<CatalogCategoryAdminItem[]> {
  const conditions = [sql`1 = 1`];
  if (!query.includeInactive) {
    conditions.push(sql`c.is_active = TRUE`);
  }
  if (query.q) {
    const pattern = `%${escapeLikePattern(query.q)}%`;
    conditions.push(sql`(c.name ILIKE ${pattern} ESCAPE '\\' OR COALESCE(c.slug, '') ILIKE ${pattern} ESCAPE '\\')`);
  }

  const res = await executor.execute(sql`
    SELECT
      c.id,
      c.parent_id,
      pc.name AS parent_name,
      c.name,
      c.slug,
      c.sort_order,
      c.is_active,
      c.source,
      c.erp_managed_fields,
      c.is_pre_cutover_test,
      COALESCE(prod.cnt, 0)::int AS products_count,
      COALESCE(ch.cnt, 0)::int AS children_count,
      c.created_at,
      c.updated_at
    FROM categories c
    LEFT JOIN categories pc ON pc.id = c.parent_id
    LEFT JOIN (
      SELECT category_id, count(*)::int AS cnt
      FROM products
      WHERE category_id IS NOT NULL
      GROUP BY category_id
    ) prod ON prod.category_id = c.id
    LEFT JOIN (
      SELECT parent_id, count(*)::int AS cnt
      FROM categories
      WHERE parent_id IS NOT NULL AND is_active = TRUE
      GROUP BY parent_id
    ) ch ON ch.parent_id = c.id
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY c.is_active DESC, c.sort_order ASC, lower(c.name) ASC
  `);

  return normalizeRows<CategoryAdminRow>(res).map(mapCategoryAdminRow);
}

export async function findCategoryById(
  id: string,
  executor: DbExecutor = db,
): Promise<CatalogCategoryAdminItem | null> {
  const res = await executor.execute(sql`
    SELECT
      c.id,
      c.parent_id,
      pc.name AS parent_name,
      c.name,
      c.slug,
      c.sort_order,
      c.is_active,
      c.source,
      c.erp_managed_fields,
      c.is_pre_cutover_test,
      (SELECT count(*)::int FROM products p WHERE p.category_id = c.id) AS products_count,
      (SELECT count(*)::int FROM categories ch WHERE ch.parent_id = c.id AND ch.is_active = TRUE) AS children_count,
      c.created_at,
      c.updated_at
    FROM categories c
    LEFT JOIN categories pc ON pc.id = c.parent_id
    WHERE c.id = ${id}::uuid
    LIMIT 1
  `);
  const row = normalizeRows<CategoryAdminRow>(res)[0];
  return row ? mapCategoryAdminRow(row) : null;
}

export async function getCategoryParentMap(
  executor: DbExecutor = db,
): Promise<Map<string, string | null>> {
  const res = await executor.execute(sql`SELECT id, parent_id FROM categories`);
  const rows = normalizeRows<{ id: string; parent_id: string | null }>(res);
  return new Map(rows.map((r) => [r.id, r.parent_id]));
}

export async function insertCategoryInTx(
  tx: DbExecutor,
  values: {
    name: string;
    parentId: string | null;
    slug: string | null;
    sortOrder: number;
    isActive: boolean;
    isPreCutoverTest: boolean;
  },
): Promise<CatalogCategoryAdminItem> {
  const res = await tx.execute(sql`
    INSERT INTO categories (
      parent_id,
      name,
      slug,
      sort_order,
      is_active,
      source,
      erp_managed_fields,
      is_pre_cutover_test
    )
    VALUES (
      ${values.parentId ? sql`${values.parentId}::uuid` : sql`NULL`},
      ${values.name},
      ${values.slug},
      ${values.sortOrder},
      ${values.isActive},
      'erp',
      ARRAY['name', 'parent_id', 'slug', 'sort_order', 'is_active']::text[],
      ${values.isPreCutoverTest}
    )
    RETURNING id
  `);
  const inserted = normalizeRows<{ id: string }>(res)[0];
  const full = await findCategoryById(inserted.id, tx);
  if (!full) {
    throw new Error('Failed to load newly inserted category');
  }
  return full;
}

export async function updateCategoryInTx(
  tx: DbExecutor,
  id: string,
  values: {
    name: string;
    parentId: string | null;
    slug: string | null;
    sortOrder: number;
    isActive: boolean;
    erpManagedFields: string[];
  },
): Promise<CatalogCategoryAdminItem | null> {
  const fieldsSql =
    values.erpManagedFields.length > 0
      ? sql`ARRAY[${sql.join(
          values.erpManagedFields.map((f) => sql`${f}`),
          sql`, `,
        )}]::text[]`
      : sql`'{}'::text[]`;

  await tx.execute(sql`
    UPDATE categories
    SET
      name = ${values.name},
      parent_id = ${values.parentId ? sql`${values.parentId}::uuid` : sql`NULL`},
      slug = ${values.slug},
      sort_order = ${values.sortOrder},
      is_active = ${values.isActive},
      erp_managed_fields = ${fieldsSql},
      updated_at = now()
    WHERE id = ${id}::uuid
  `);

  return findCategoryById(id, tx);
}

// ---------------------------------------------------------------------------
// Product Attributes
// ---------------------------------------------------------------------------

interface ProductAttributeRow {
  id: string;
  code: string;
  name: string;
  category_id: string | null;
  category_name: string | null;
  data_type: AttributeDataType;
  unit: string | null;
  enum_options: unknown;
  is_variant_axis: boolean;
  is_required: boolean;
  is_filterable: boolean;
  sort_order: number;
  is_active: boolean;
  is_pre_cutover_test: boolean;
  values_count: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapAttributeRow(row: ProductAttributeRow): ProductAttributeItem {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    dataType: row.data_type,
    unit: row.unit,
    enumOptions: Array.isArray(row.enum_options) ? row.enum_options.map((v) => String(v)) : null,
    isVariantAxis: Boolean(row.is_variant_axis),
    isRequired: Boolean(row.is_required),
    isFilterable: Boolean(row.is_filterable),
    sortOrder: Number(row.sort_order ?? 0),
    isActive: Boolean(row.is_active),
    isPreCutoverTest: Boolean(row.is_pre_cutover_test),
    valuesCount: Number(row.values_count ?? 0),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listProductAttributes(
  query: AttributeListQuery,
  executor: DbExecutor = db,
): Promise<ProductAttributeItem[]> {
  const conditions = [sql`1 = 1`];
  if (!query.includeInactive) {
    conditions.push(sql`a.is_active = TRUE`);
  }
  if (query.onlyVariantAxes) {
    conditions.push(sql`a.is_variant_axis = TRUE`);
  }
  if (query.categoryId) {
    if (query.includeGlobal) {
      conditions.push(sql`(a.category_id = ${query.categoryId}::uuid OR a.category_id IS NULL)`);
    } else {
      conditions.push(sql`a.category_id = ${query.categoryId}::uuid`);
    }
  }

  const res = await executor.execute(sql`
    SELECT
      a.id,
      a.code,
      a.name,
      a.category_id,
      c.name AS category_name,
      a.data_type,
      a.unit,
      a.enum_options,
      a.is_variant_axis,
      a.is_required,
      a.is_filterable,
      a.sort_order,
      a.is_active,
      a.is_pre_cutover_test,
      COALESCE(v.cnt, 0)::int AS values_count,
      a.created_at,
      a.updated_at
    FROM product_attributes a
    LEFT JOIN categories c ON c.id = a.category_id
    LEFT JOIN (
      SELECT attribute_id, count(*)::int AS cnt
      FROM product_attribute_values
      GROUP BY attribute_id
    ) v ON v.attribute_id = a.id
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY a.is_active DESC, a.sort_order ASC, lower(a.name) ASC
  `);

  return normalizeRows<ProductAttributeRow>(res).map(mapAttributeRow);
}

export async function findAttributeById(
  id: string,
  executor: DbExecutor = db,
): Promise<ProductAttributeItem | null> {
  const res = await executor.execute(sql`
    SELECT
      a.id,
      a.code,
      a.name,
      a.category_id,
      c.name AS category_name,
      a.data_type,
      a.unit,
      a.enum_options,
      a.is_variant_axis,
      a.is_required,
      a.is_filterable,
      a.sort_order,
      a.is_active,
      a.is_pre_cutover_test,
      (SELECT count(*)::int FROM product_attribute_values v WHERE v.attribute_id = a.id) AS values_count,
      a.created_at,
      a.updated_at
    FROM product_attributes a
    LEFT JOIN categories c ON c.id = a.category_id
    WHERE a.id = ${id}::uuid
    LIMIT 1
  `);
  const row = normalizeRows<ProductAttributeRow>(res)[0];
  return row ? mapAttributeRow(row) : null;
}

export async function insertAttributeInTx(
  tx: DbExecutor,
  values: {
    code: string;
    name: string;
    categoryId: string | null;
    dataType: AttributeDataType;
    unit: string | null;
    enumOptions: string[] | null;
    isVariantAxis: boolean;
    isRequired: boolean;
    isFilterable: boolean;
    sortOrder: number;
    isActive: boolean;
    isPreCutoverTest: boolean;
    createdByUserId: string;
  },
): Promise<ProductAttributeItem> {
  const enumJson = values.enumOptions ? JSON.stringify(values.enumOptions) : null;
  const res = await tx.execute(sql`
    INSERT INTO product_attributes (
      code,
      name,
      category_id,
      data_type,
      unit,
      enum_options,
      is_variant_axis,
      is_required,
      is_filterable,
      sort_order,
      is_active,
      is_pre_cutover_test,
      created_by_user_id
    )
    VALUES (
      ${values.code},
      ${values.name},
      ${values.categoryId ? sql`${values.categoryId}::uuid` : sql`NULL`},
      ${values.dataType},
      ${values.unit},
      ${enumJson !== null ? sql`${enumJson}::jsonb` : sql`NULL`},
      ${values.isVariantAxis},
      ${values.isRequired},
      ${values.isFilterable},
      ${values.sortOrder},
      ${values.isActive},
      ${values.isPreCutoverTest},
      ${values.createdByUserId}::uuid
    )
    RETURNING id
  `);
  const inserted = normalizeRows<{ id: string }>(res)[0];
  const full = await findAttributeById(inserted.id, tx);
  if (!full) {
    throw new Error('Failed to load newly inserted product attribute');
  }
  return full;
}

export async function updateAttributeInTx(
  tx: DbExecutor,
  id: string,
  values: {
    name: string;
    categoryId: string | null;
    unit: string | null;
    enumOptions: string[] | null;
    isVariantAxis: boolean;
    isRequired: boolean;
    isFilterable: boolean;
    sortOrder: number;
    isActive: boolean;
  },
): Promise<ProductAttributeItem | null> {
  const enumJson = values.enumOptions ? JSON.stringify(values.enumOptions) : null;
  await tx.execute(sql`
    UPDATE product_attributes
    SET
      name = ${values.name},
      category_id = ${values.categoryId ? sql`${values.categoryId}::uuid` : sql`NULL`},
      unit = ${values.unit},
      enum_options = ${enumJson !== null ? sql`${enumJson}::jsonb` : sql`NULL`},
      is_variant_axis = ${values.isVariantAxis},
      is_required = ${values.isRequired},
      is_filterable = ${values.isFilterable},
      sort_order = ${values.sortOrder},
      is_active = ${values.isActive},
      updated_at = now()
    WHERE id = ${id}::uuid
  `);

  return findAttributeById(id, tx);
}
