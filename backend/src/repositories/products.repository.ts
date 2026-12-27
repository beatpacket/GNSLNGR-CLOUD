import { type SQL, sql } from 'drizzle-orm';
import type {
  CatalogCategoryOption,
  CatalogFiltersResponse,
  CatalogProductBarcodeItem,
  CatalogProductExternalLinkItem,
  CatalogProductImageItem,
  CatalogProductListItem,
  CatalogProductPriceHistoryItem,
  CatalogPhotoFilter,
  CatalogSortBy,
  CatalogStatusFilter,
  CatalogTagOption,
  SortDirection,
} from '../../../shared/types.ts';
import { db } from '../infrastructure/database/pool.ts';

/**
 * Single source of truth for whether product `p` currently has an available photo.
 * - `media_files.public_url IS NOT NULL` => available (local/mirrored file)
 * - non-empty `source_url` with `mirror_status <> 'failed'` => available (external URL; mirroring deferred)
 * - `mirror_status = 'failed'` without `media_files.public_url` => unavailable
 */
export const AVAILABLE_PRODUCT_PHOTO_EXISTS_SQL = sql`
  EXISTS (
    SELECT 1
    FROM product_images pi_ok
    LEFT JOIN media_files mf_ok ON mf_ok.id = pi_ok.media_file_id
    WHERE pi_ok.product_id = p.id
      AND (
        mf_ok.public_url IS NOT NULL
        OR (
          pi_ok.source_url IS NOT NULL
          AND length(trim(pi_ok.source_url)) > 0
          AND pi_ok.mirror_status <> 'failed'
        )
      )
  )
`;

function toInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return null;
}

function toRecordOrNull(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/**
 * Escapes LIKE wildcards (`\`, `%`, `_`) so user search input is matched literally.
 */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function getCatalogFiltersMetadata(): Promise<CatalogFiltersResponse> {
  const [countsRes, categoriesRes, tagsRes] = await Promise.all([
    db.execute<{
      total: string;
      active: string;
      archived: string;
      uncategorized: string;
    }>(sql`
      SELECT
        count(*)::text AS total,
        count(*) FILTER (WHERE is_active = TRUE AND is_deleted_externally = FALSE)::text AS active,
        count(*) FILTER (WHERE is_active = FALSE OR is_deleted_externally = TRUE)::text AS archived,
        count(*) FILTER (WHERE category_id IS NULL)::text AS uncategorized
      FROM products
    `),
    db.execute<{
      id: string;
      parent_id: string | null;
      name: string;
      is_active: boolean;
      sort_order: number;
      products_total: string;
      products_active: string;
      products_archived: string;
    }>(sql`
      SELECT
        c.id,
        c.parent_id,
        c.name,
        c.is_active,
        c.sort_order,
        count(p.id)::text AS products_total,
        count(p.id) FILTER (WHERE p.is_active = TRUE AND p.is_deleted_externally = FALSE)::text AS products_active,
        count(p.id) FILTER (WHERE p.is_active = FALSE OR p.is_deleted_externally = TRUE)::text AS products_archived
      FROM categories c
      LEFT JOIN products p ON p.category_id = c.id
      GROUP BY c.id, c.parent_id, c.name, c.is_active, c.sort_order
      ORDER BY c.sort_order ASC, lower(c.name) ASC, c.id ASC
    `),
    db.execute<{
      id: string;
      name: string;
      source: string;
      products_total: string;
    }>(sql`
      SELECT
        t.id,
        t.name,
        t.source,
        count(ptl.product_id)::text AS products_total
      FROM product_tags t
      LEFT JOIN product_tag_links ptl ON ptl.tag_id = t.id
      GROUP BY t.id, t.name, t.source
      ORDER BY lower(t.name) ASC, t.id ASC
    `),
  ]);

  const countsRow = countsRes.rows[0];
  const categories: CatalogCategoryOption[] = categoriesRes.rows.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    isActive: Boolean(row.is_active),
    sortOrder: toInt(row.sort_order),
    productsTotal: toInt(row.products_total),
    productsActive: toInt(row.products_active),
    productsArchived: toInt(row.products_archived),
  }));

  const tags: CatalogTagOption[] = tagsRes.rows.map((row) => ({
    id: row.id,
    name: row.name,
    source: row.source,
    productsTotal: toInt(row.products_total),
  }));

  return {
    counts: {
      total: toInt(countsRow?.total),
      active: toInt(countsRow?.active),
      archived: toInt(countsRow?.archived),
      uncategorized: toInt(countsRow?.uncategorized),
    },
    categories,
    tags,
  };
}

export interface ListCatalogProductsRepoParams {
  q?: string;
  status: CatalogStatusFilter;
  categoryId?: string;
  tagId?: string;
  photo?: CatalogPhotoFilter;
  sortBy: CatalogSortBy;
  sortDir: SortDirection;
  page: number;
  pageSize: number;
}

export interface ListCatalogProductsRepoResult {
  items: CatalogProductListItem[];
  total: number;
}

function buildOrderBySql(sortBy: CatalogSortBy, sortDir: SortDirection): SQL {
  const isDesc = sortDir === 'desc';
  switch (sortBy) {
    case 'photo_priority':
      return sql`
        CASE WHEN COALESCE(bal_agg.total_qty, 0) > 0 THEN 0 ELSE 1 END ASC,
        COALESCE(abc_agg.abc_rank, 4) ASC,
        lower(p.name) ASC,
        p.id ASC
      `;
    case 'retail_price':
      return isDesc
        ? sql`p.retail_price DESC, lower(p.name) ASC, p.id ASC`
        : sql`p.retail_price ASC, lower(p.name) ASC, p.id ASC`;
    case 'sku':
      return isDesc
        ? sql`lower(p.sku) DESC NULLS LAST, lower(p.name) ASC, p.id ASC`
        : sql`lower(p.sku) ASC NULLS LAST, lower(p.name) ASC, p.id ASC`;
    case 'external_code':
      return isDesc
        ? sql`lower(p.external_code) DESC NULLS LAST, lower(p.name) ASC, p.id ASC`
        : sql`lower(p.external_code) ASC NULLS LAST, lower(p.name) ASC, p.id ASC`;
    case 'updated_at':
      return isDesc
        ? sql`p.updated_at DESC, lower(p.name) ASC, p.id ASC`
        : sql`p.updated_at ASC, lower(p.name) ASC, p.id ASC`;
    case 'name':
    default:
      return isDesc
        ? sql`lower(p.name) DESC, p.id DESC`
        : sql`lower(p.name) ASC, p.id ASC`;
  }
}

export async function listCatalogProducts(
  params: ListCatalogProductsRepoParams,
): Promise<ListCatalogProductsRepoResult> {
  const conditions: SQL[] = [];

  if (params.status === 'active') {
    conditions.push(sql`p.is_active = TRUE AND p.is_deleted_externally = FALSE`);
  } else if (params.status === 'archived') {
    conditions.push(sql`(p.is_active = FALSE OR p.is_deleted_externally = TRUE)`);
  }

  if (params.categoryId === 'uncategorized') {
    conditions.push(sql`p.category_id IS NULL`);
  } else if (params.categoryId) {
    conditions.push(sql`p.category_id = ${params.categoryId}::uuid`);
  }

  if (params.tagId) {
    conditions.push(sql`
      EXISTS (
        SELECT 1
        FROM product_tag_links ptl
        WHERE ptl.product_id = p.id
          AND ptl.tag_id = ${params.tagId}::uuid
      )
    `);
  }

  if (params.q) {
    const likePattern = `%${escapeLikePattern(params.q)}%`;
    conditions.push(sql`
      (
        p.name ILIKE ${likePattern} ESCAPE '\\'
        OR p.sku ILIKE ${likePattern} ESCAPE '\\'
        OR p.external_code ILIKE ${likePattern} ESCAPE '\\'
        OR p.plu_code ILIKE ${likePattern} ESCAPE '\\'
        OR p.primary_barcode ILIKE ${likePattern} ESCAPE '\\'
        OR EXISTS (
          SELECT 1
          FROM product_barcodes pb
          WHERE pb.product_id = p.id
            AND pb.barcode ILIKE ${likePattern} ESCAPE '\\'
        )
      )
    `);
  }

  if (params.photo === 'missing') {
    conditions.push(sql`NOT (${AVAILABLE_PRODUCT_PHOTO_EXISTS_SQL})`);
  } else if (params.photo === 'with_photo') {
    conditions.push(AVAILABLE_PRODUCT_PHOTO_EXISTS_SQL);
  }

  const whereClause =
    conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;
  const orderByClause = buildOrderBySql(params.sortBy, params.sortDir);
  const priorityJoins =
    params.sortBy === 'photo_priority'
      ? sql`
          LEFT JOIN (
            SELECT ib.product_id, SUM(ib.physical_qty) AS total_qty
            FROM inventory_balances ib
            INNER JOIN warehouses w ON w.id = ib.warehouse_id AND w.is_active = TRUE
            GROUP BY ib.product_id
          ) bal_agg ON bal_agg.product_id = p.id
          LEFT JOIN (
            SELECT
              aas.product_id,
              MIN(
                CASE aas.abc_revenue_class
                  WHEN 'A' THEN 1
                  WHEN 'B' THEN 2
                  WHEN 'C' THEN 3
                  ELSE 4
                END
              ) AS abc_rank
            FROM analytics_assortment_snapshots aas
            INNER JOIN analytics_calc_runs acr
              ON acr.id = aas.calc_run_id
             AND acr.metric_family = 'abc_xyz'
             AND acr.status = 'completed'
             AND acr.is_published = TRUE
            GROUP BY aas.product_id
          ) abc_agg ON abc_agg.product_id = p.id
        `
      : sql``;
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM products p
      ${whereClause}
    `),
    db.execute<{
      id: string;
      name: string;
      sku: string | null;
      external_code: string | null;
      plu_code: string | null;
      primary_barcode: string | null;
      category_id: string | null;
      category_name: string | null;
      unit: string;
      retail_price: string;
      retail_discount: string;
      last_purchase_price: string | null;
      last_cost: string | null;
      is_active: boolean;
      is_deleted_externally: boolean;
      archived_at: Date | string | null;
      updated_at: Date | string;
    }>(sql`
      SELECT
        p.id,
        p.name,
        p.sku,
        p.external_code,
        p.plu_code,
        p.primary_barcode,
        p.category_id,
        c.name AS category_name,
        p.unit,
        p.retail_price::text AS retail_price,
        p.retail_discount::text AS retail_discount,
        p.last_purchase_price::text AS last_purchase_price,
        p.last_cost::text AS last_cost,
        p.is_active,
        p.is_deleted_externally,
        p.archived_at,
        p.updated_at
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      ${priorityJoins}
      ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT ${params.pageSize}
      OFFSET ${offset}
    `),
  ]);

  const total = toInt(countRes.rows[0]?.total);
  const productRows = rowsRes.rows;
  if (productRows.length === 0) {
    return { items: [], total };
  }

  const productIds = productRows.map((row) => row.id);
  const idListSql = sql.join(
    productIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

  // Batch fetch tags and primary image metadata ONLY for the current page's products (O(1) queries)
  const [tagsRes, imagesRes] = await Promise.all([
    db.execute<{ product_id: string; tag_id: string; tag_name: string }>(sql`
      SELECT ptl.product_id, t.id AS tag_id, t.name AS tag_name
      FROM product_tag_links ptl
      INNER JOIN product_tags t ON t.id = ptl.tag_id
      WHERE ptl.product_id IN (${idListSql})
      ORDER BY lower(t.name) ASC
    `),
    db.execute<{
      product_id: string;
      images_count: string;
      primary_url: string | null;
    }>(sql`
      SELECT
        pi.product_id,
        count(*)::text AS images_count,
        (
          SELECT COALESCE(mf2.public_url, pi2.source_url)
          FROM product_images pi2
          LEFT JOIN media_files mf2 ON mf2.id = pi2.media_file_id
          WHERE pi2.product_id = pi.product_id
          ORDER BY pi2.is_primary DESC, pi2.sort_order ASC, pi2.created_at ASC
          LIMIT 1
        ) AS primary_url
      FROM product_images pi
      WHERE pi.product_id IN (${idListSql})
      GROUP BY pi.product_id
    `),
  ]);

  const tagsByProduct = new Map<string, Array<{ id: string; name: string }>>();
  for (const row of tagsRes.rows) {
    const existing = tagsByProduct.get(row.product_id) ?? [];
    existing.push({ id: row.tag_id, name: row.tag_name });
    tagsByProduct.set(row.product_id, existing);
  }

  const imagesByProduct = new Map<string, { count: number; primaryUrl: string | null }>();
  for (const row of imagesRes.rows) {
    imagesByProduct.set(row.product_id, {
      count: toInt(row.images_count),
      primaryUrl: row.primary_url,
    });
  }

  const items: CatalogProductListItem[] = productRows.map((row) => {
    const imgMeta = imagesByProduct.get(row.id);
    return {
      id: row.id,
      name: row.name,
      sku: row.sku,
      externalCode: row.external_code,
      pluCode: row.plu_code,
      primaryBarcode: row.primary_barcode,
      categoryId: row.category_id,
      categoryName: row.category_name,
      tags: tagsByProduct.get(row.id) ?? [],
      unit: row.unit,
      retailPrice: row.retail_price,
      retailDiscount: row.retail_discount,
      lastPurchasePrice: row.last_purchase_price,
      lastCost: row.last_cost,
      isActive: Boolean(row.is_active),
      isDeletedExternally: Boolean(row.is_deleted_externally),
      archivedAt: toIsoOrNull(row.archived_at),
      updatedAt: toIso(row.updated_at),
      primaryImageUrl: imgMeta?.primaryUrl ?? null,
      imagesCount: imgMeta?.count ?? 0,
    };
  });

  return { items, total };
}

export interface ProductDetailRepoRecord {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  externalCode: string | null;
  pluCode: string | null;
  primaryBarcode: string | null;
  unit: string;
  weightKg: string | null;
  dimensionsCm: Record<string, unknown> | null;
  retailPrice: string;
  retailDiscount: string;
  lastPurchasePrice: string | null;
  lastCost: string | null;
  isActive: boolean;
  isDeletedExternally: boolean;
  archivedAt: string | null;
  externalUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  source: string;
  externalMeta: Record<string, unknown> | null;
  category: {
    id: string;
    name: string;
    path: string[];
  } | null;
  tags: Array<{ id: string; name: string; source: string }>;
  barcodes: CatalogProductBarcodeItem[];
  externalLinks: CatalogProductExternalLinkItem[];
  images: CatalogProductImageItem[];
  priceHistory: CatalogProductPriceHistoryItem[];
  priceHistoryTotal: number;
}

export async function getCatalogProductById(
  productId: string,
  options: { includeCostPriceTypes: boolean },
): Promise<ProductDetailRepoRecord | null> {
  const productRes = await db.execute<{
    id: string;
    category_id: string | null;
    name: string;
    description: string | null;
    sku: string | null;
    primary_barcode: string | null;
    external_code: string | null;
    plu_code: string | null;
    unit: string;
    weight_kg: string | null;
    dimensions_cm: unknown;
    retail_price: string;
    retail_discount: string;
    last_purchase_price: string | null;
    last_cost: string | null;
    is_active: boolean;
    is_deleted_externally: boolean;
    source: string;
    external_meta: unknown;
    external_updated_at: Date | string | null;
    archived_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(sql`
    SELECT
      id,
      category_id,
      name,
      description,
      sku,
      primary_barcode,
      external_code,
      plu_code,
      unit,
      weight_kg::text AS weight_kg,
      dimensions_cm,
      retail_price::text AS retail_price,
      retail_discount::text AS retail_discount,
      last_purchase_price::text AS last_purchase_price,
      last_cost::text AS last_cost,
      is_active,
      is_deleted_externally,
      source,
      external_meta,
      external_updated_at,
      archived_at,
      created_at,
      updated_at
    FROM products
    WHERE id = ${productId}::uuid
    LIMIT 1
  `);

  const p = productRes.rows[0];
  if (!p) return null;

  const priceTypeFilter = options.includeCostPriceTypes
    ? sql``
    : sql`AND price_type IN ('retail', 'storefront')`;

  const [categoryPathRes, tagsRes, barcodesRes, linksRes, imagesRes, priceHistCountRes, priceHistRes] =
    await Promise.all([
      p.category_id
        ? db.execute<{ id: string; name: string; depth: number }>(sql`
            WITH RECURSIVE cat_chain AS (
              SELECT id, parent_id, name, 0 AS depth
              FROM categories
              WHERE id = ${p.category_id}::uuid
              UNION ALL
              SELECT c.id, c.parent_id, c.name, cc.depth + 1
              FROM categories c
              INNER JOIN cat_chain cc ON c.id = cc.parent_id
              WHERE cc.depth < 10
            )
            SELECT id, name, depth
            FROM cat_chain
            ORDER BY depth DESC
          `)
        : Promise.resolve(null),
      db.execute<{ id: string; name: string; source: string }>(sql`
        SELECT t.id, t.name, t.source
        FROM product_tag_links ptl
        INNER JOIN product_tags t ON t.id = ptl.tag_id
        WHERE ptl.product_id = ${productId}::uuid
        ORDER BY lower(t.name) ASC
      `),
      db.execute<{
        id: string;
        barcode: string;
        barcode_type: string | null;
        is_primary: boolean;
        source: string;
      }>(sql`
        SELECT id, barcode, barcode_type, is_primary, source
        FROM product_barcodes
        WHERE product_id = ${productId}::uuid
        ORDER BY is_primary DESC, barcode ASC
      `),
      db.execute<{
        source: string;
        external_id: string;
        external_uuid: string | null;
      }>(sql`
        SELECT source, external_id, external_uuid
        FROM product_external_links
        WHERE product_id = ${productId}::uuid
        ORDER BY source ASC, external_id ASC
      `),
      db.execute<{
        id: string;
        source: string;
        source_url: string | null;
        public_url: string | null;
        mirror_status: string;
        mirror_error: string | null;
        is_primary: boolean;
        sort_order: number;
      }>(sql`
        SELECT
          pi.id,
          pi.source,
          pi.source_url,
          mf.public_url,
          pi.mirror_status,
          pi.mirror_error,
          pi.is_primary,
          pi.sort_order
        FROM product_images pi
        LEFT JOIN media_files mf ON mf.id = pi.media_file_id
        WHERE pi.product_id = ${productId}::uuid
        ORDER BY pi.is_primary DESC, pi.sort_order ASC, pi.created_at ASC
      `),
      db.execute<{ total: string }>(sql`
        SELECT count(*)::text AS total
        FROM product_price_history
        WHERE product_id = ${productId}::uuid
          ${priceTypeFilter}
      `),
      db.execute<{
        id: string;
        price_type: string;
        price: string;
        currency: string;
        effective_from: Date | string;
        source: string;
        source_document_type: string | null;
      }>(sql`
        SELECT
          id,
          price_type,
          price::text AS price,
          currency,
          effective_from,
          source,
          source_document_type
        FROM product_price_history
        WHERE product_id = ${productId}::uuid
          ${priceTypeFilter}
        ORDER BY effective_from DESC, created_at DESC
        LIMIT 50
      `),
    ]);

  let category: ProductDetailRepoRecord['category'] = null;
  if (categoryPathRes && categoryPathRes.rows.length > 0) {
    const leaf = categoryPathRes.rows[categoryPathRes.rows.length - 1]!;
    category = {
      id: leaf.id,
      name: leaf.name,
      path: categoryPathRes.rows.map((row) => row.name),
    };
  }

  return {
    id: p.id,
    name: p.name,
    description: p.description,
    sku: p.sku,
    externalCode: p.external_code,
    pluCode: p.plu_code,
    primaryBarcode: p.primary_barcode,
    unit: p.unit,
    weightKg: p.weight_kg,
    dimensionsCm: toRecordOrNull(p.dimensions_cm),
    retailPrice: p.retail_price,
    retailDiscount: p.retail_discount,
    lastPurchasePrice: p.last_purchase_price,
    lastCost: p.last_cost,
    isActive: Boolean(p.is_active),
    isDeletedExternally: Boolean(p.is_deleted_externally),
    archivedAt: toIsoOrNull(p.archived_at),
    externalUpdatedAt: toIsoOrNull(p.external_updated_at),
    createdAt: toIso(p.created_at),
    updatedAt: toIso(p.updated_at),
    source: p.source,
    externalMeta: toRecordOrNull(p.external_meta),
    category,
    tags: tagsRes.rows.map((r) => ({ id: r.id, name: r.name, source: r.source })),
    barcodes: barcodesRes.rows.map((r) => ({
      id: r.id,
      barcode: r.barcode,
      barcodeType: r.barcode_type,
      isPrimary: Boolean(r.is_primary),
      source: r.source,
    })),
    externalLinks: linksRes.rows.map((r) => ({
      source: r.source,
      externalId: r.external_id,
      externalUuid: r.external_uuid,
    })),
    images: imagesRes.rows.map((r) => ({
      id: r.id,
      source: r.source,
      sourceUrl: r.source_url,
      publicUrl: r.public_url,
      mirrorStatus: r.mirror_status as CatalogProductImageItem['mirrorStatus'],
      mirrorError: r.mirror_error,
      isPrimary: Boolean(r.is_primary),
      sortOrder: toInt(r.sort_order),
    })),
    priceHistory: priceHistRes.rows.map((r) => ({
      id: r.id,
      priceType: r.price_type as CatalogProductPriceHistoryItem['priceType'],
      price: r.price,
      currency: r.currency.trim(),
      effectiveFrom: toIso(r.effective_from),
      source: r.source,
      sourceDocumentType: r.source_document_type,
    })),
    priceHistoryTotal: toInt(priceHistCountRes.rows[0]?.total),
  };
}
