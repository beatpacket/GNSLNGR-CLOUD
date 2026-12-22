import { sql } from 'drizzle-orm';
import type {
  AttributeDataType,
  ManualPriceType,
  ProductAttributeValueDetail,
  ProductKind,
  ProductOperationalPriceHistoryItem,
  ProductOperationalProfile,
  ProductVariantSummary,
} from '../../../shared/index.ts';
import { db, type DbExecutor } from '../infrastructure/database/pool.ts';

function normalizeRows<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === 'object' && 'rows' in res && Array.isArray((res as { rows: unknown }).rows)) {
    return (res as { rows: T[] }).rows;
  }
  return [];
}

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

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === 'string');
  }
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map((s) => s.replace(/^"|"$/g, ''));
  }
  return [];
}

function toStringRecordOrNull(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function toRecordOrNull(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export interface OperationalProductRow {
  id: string;
  name: string;
  description: string | null;
  categoryId: string | null;
  brandId: string | null;
  productKind: ProductKind;
  parentProductId: string | null;
  variantAttributes: Record<string, string> | null;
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
  source: 'cloudshop' | 'erp';
  erpManagedFields: string[];
  isPreCutoverTest: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type RawOperationalProductRow = {
  id: string;
  name: string;
  description: string | null;
  category_id: string | null;
  brand_id: string | null;
  product_kind: string;
  parent_product_id: string | null;
  variant_attributes: unknown;
  sku: string | null;
  external_code: string | null;
  plu_code: string | null;
  primary_barcode: string | null;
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
  erp_managed_fields: unknown;
  is_pre_cutover_test: boolean;
  archived_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapOperationalProductRow(row: RawOperationalProductRow): OperationalProductRow {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    categoryId: row.category_id,
    brandId: row.brand_id,
    productKind: row.product_kind as ProductKind,
    parentProductId: row.parent_product_id,
    variantAttributes: toStringRecordOrNull(row.variant_attributes),
    sku: row.sku,
    externalCode: row.external_code,
    pluCode: row.plu_code,
    primaryBarcode: row.primary_barcode,
    unit: row.unit,
    weightKg: row.weight_kg,
    dimensionsCm: toRecordOrNull(row.dimensions_cm),
    retailPrice: row.retail_price,
    retailDiscount: row.retail_discount,
    lastPurchasePrice: row.last_purchase_price,
    lastCost: row.last_cost,
    isActive: Boolean(row.is_active),
    isDeletedExternally: Boolean(row.is_deleted_externally),
    source: row.source === 'cloudshop' ? 'cloudshop' : 'erp',
    erpManagedFields: toStringArray(row.erp_managed_fields),
    isPreCutoverTest: Boolean(row.is_pre_cutover_test),
    archivedAt: toIsoOrNull(row.archived_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function findOperationalProductRowById(
  id: string,
  executor: DbExecutor = db,
): Promise<OperationalProductRow | null> {
  const res = await executor.execute<RawOperationalProductRow>(sql`
    SELECT
      id,
      name,
      description,
      category_id,
      brand_id,
      product_kind,
      parent_product_id,
      variant_attributes,
      sku,
      external_code,
      plu_code,
      primary_barcode,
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
      erp_managed_fields,
      is_pre_cutover_test,
      archived_at,
      created_at,
      updated_at
    FROM products
    WHERE id = ${id}::uuid
    LIMIT 1
  `);
  const row = normalizeRows<RawOperationalProductRow>(res)[0];
  return row ? mapOperationalProductRow(row) : null;
}

export async function getProductOperationalProfileData(
  productId: string,
  options: { includeCostPriceTypes: boolean },
  executor: DbExecutor = db,
): Promise<ProductOperationalProfile | null> {
  const product = await findOperationalProductRowById(productId, executor);
  if (!product) return null;

  const priceTypeFilter = options.includeCostPriceTypes
    ? sql``
    : sql`AND ph.price_type IN ('retail', 'storefront')`;

  const [brandRes, categoryRes, parentRes, variantsRes, attrValsRes, barcodesRes, priceHistRes] =
    await Promise.all([
      product.brandId
        ? executor.execute<{ id: string; name: string; slug: string }>(sql`
            SELECT id, name, slug FROM brands WHERE id = ${product.brandId}::uuid LIMIT 1
          `)
        : Promise.resolve({ rows: [] }),
      product.categoryId
        ? executor.execute<{ id: string; name: string }>(sql`
            SELECT id, name FROM categories WHERE id = ${product.categoryId}::uuid LIMIT 1
          `)
        : Promise.resolve({ rows: [] }),
      product.parentProductId
        ? executor.execute<{ id: string; name: string; sku: string | null }>(sql`
            SELECT id, name, sku FROM products WHERE id = ${product.parentProductId}::uuid LIMIT 1
          `)
        : Promise.resolve({ rows: [] }),
      executor.execute<{
        id: string;
        name: string;
        sku: string | null;
        primary_barcode: string | null;
        retail_price: string;
        retail_discount: string;
        variant_attributes: unknown;
        is_active: boolean;
        updated_at: Date | string;
      }>(sql`
        SELECT
          id,
          name,
          sku,
          primary_barcode,
          retail_price::text AS retail_price,
          retail_discount::text AS retail_discount,
          variant_attributes,
          is_active,
          updated_at
        FROM products
        WHERE parent_product_id = ${productId}::uuid
        ORDER BY is_active DESC, lower(name) ASC, id ASC
      `),
      executor.execute<{
        id: string;
        attribute_id: string;
        code: string;
        name: string;
        data_type: string;
        unit: string | null;
        is_variant_axis: boolean;
        value_text: string | null;
        value_number: string | null;
        value_boolean: boolean | null;
        updated_at: Date | string;
      }>(sql`
        SELECT
          pav.id,
          pav.attribute_id,
          pa.code,
          pa.name,
          pa.data_type,
          pa.unit,
          pa.is_variant_axis,
          pav.value_text,
          pav.value_number::text AS value_number,
          pav.value_boolean,
          pav.updated_at
        FROM product_attribute_values pav
        INNER JOIN product_attributes pa ON pa.id = pav.attribute_id
        WHERE pav.product_id = ${productId}::uuid
        ORDER BY pa.sort_order ASC, lower(pa.name) ASC
      `),
      executor.execute<{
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
      executor.execute<{
        id: string;
        price_type: string;
        price: string;
        currency: string;
        effective_from: Date | string;
        source: string;
        source_document_type: string | null;
        changed_by_user_id: string | null;
        changed_by_name: string | null;
        reason: string | null;
        created_at: Date | string;
      }>(sql`
        SELECT
          ph.id,
          ph.price_type,
          ph.price::text AS price,
          ph.currency,
          ph.effective_from,
          ph.source,
          ph.source_document_type,
          ph.changed_by_user_id,
          u.full_name AS changed_by_name,
          ph.reason,
          ph.created_at
        FROM product_price_history ph
        LEFT JOIN users u ON u.id = ph.changed_by_user_id
        WHERE ph.product_id = ${productId}::uuid
          ${priceTypeFilter}
        ORDER BY ph.effective_from DESC, ph.created_at DESC
        LIMIT 50
      `),
    ]);

  const brand = normalizeRows<{ id: string; name: string; slug: string }>(brandRes)[0] ?? null;
  const category = normalizeRows<{ id: string; name: string }>(categoryRes)[0] ?? null;
  const parentProduct =
    normalizeRows<{ id: string; name: string; sku: string | null }>(parentRes)[0] ?? null;

  const variants: ProductVariantSummary[] = normalizeRows<{
    id: string;
    name: string;
    sku: string | null;
    primary_barcode: string | null;
    retail_price: string;
    retail_discount: string;
    variant_attributes: unknown;
    is_active: boolean;
    updated_at: Date | string;
  }>(variantsRes).map((r) => ({
    id: r.id,
    name: r.name,
    sku: r.sku,
    primaryBarcode: r.primary_barcode,
    retailPrice: r.retail_price,
    retailDiscount: r.retail_discount,
    variantAttributes: toStringRecordOrNull(r.variant_attributes),
    isActive: Boolean(r.is_active),
    updatedAt: toIso(r.updated_at),
  }));

  const attributeValues: ProductAttributeValueDetail[] = normalizeRows<{
    id: string;
    attribute_id: string;
    code: string;
    name: string;
    data_type: string;
    unit: string | null;
    is_variant_axis: boolean;
    value_text: string | null;
    value_number: string | null;
    value_boolean: boolean | null;
    updated_at: Date | string;
  }>(attrValsRes).map((r) => ({
    id: r.id,
    attributeId: r.attribute_id,
    code: r.code,
    name: r.name,
    dataType: r.data_type as AttributeDataType,
    unit: r.unit,
    isVariantAxis: Boolean(r.is_variant_axis),
    valueText: r.value_text,
    valueNumber: r.value_number,
    valueBoolean: r.value_boolean === null ? null : Boolean(r.value_boolean),
    updatedAt: toIso(r.updated_at),
  }));

  const barcodes = normalizeRows<{
    id: string;
    barcode: string;
    barcode_type: string | null;
    is_primary: boolean;
    source: string;
  }>(barcodesRes).map((r) => ({
    id: r.id,
    barcode: r.barcode,
    barcodeType: r.barcode_type,
    isPrimary: Boolean(r.is_primary),
    source: r.source,
  }));

  const priceHistory: ProductOperationalPriceHistoryItem[] = normalizeRows<{
    id: string;
    price_type: string;
    price: string;
    currency: string;
    effective_from: Date | string;
    source: string;
    source_document_type: string | null;
    changed_by_user_id: string | null;
    changed_by_name: string | null;
    reason: string | null;
    created_at: Date | string;
  }>(priceHistRes).map((r) => ({
    id: r.id,
    priceType: r.price_type as ProductOperationalPriceHistoryItem['priceType'],
    price: r.price,
    currency: r.currency.trim(),
    effectiveFrom: toIso(r.effective_from),
    source: r.source,
    sourceDocumentType: r.source_document_type,
    changedByUserId: r.changed_by_user_id,
    changedByName: r.changed_by_name,
    reason: r.reason,
    createdAt: toIso(r.created_at),
  }));

  return {
    id: product.id,
    name: product.name,
    description: product.description,
    sku: product.sku,
    externalCode: product.externalCode,
    pluCode: product.pluCode,
    primaryBarcode: product.primaryBarcode,
    unit: product.unit,
    weightKg: product.weightKg,
    dimensionsCm: product.dimensionsCm,
    retailPrice: product.retailPrice,
    retailDiscount: product.retailDiscount,
    lastPurchasePrice: options.includeCostPriceTypes ? product.lastPurchasePrice : null,
    lastCost: options.includeCostPriceTypes ? product.lastCost : null,
    productKind: product.productKind,
    parentProduct,
    variantAttributes: product.variantAttributes,
    brand,
    category,
    isActive: product.isActive,
    isDeletedExternally: product.isDeletedExternally,
    source: product.source,
    erpManagedFields: product.erpManagedFields,
    isPreCutoverTest: product.isPreCutoverTest,
    archivedAt: product.archivedAt,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
    variants,
    attributeValues,
    barcodes,
    priceHistory,
    costVisible: options.includeCostPriceTypes,
  };
}

export async function countChildVariantsInTx(
  tx: DbExecutor,
  parentProductId: string,
  onlyActive: boolean,
): Promise<number> {
  const activeFilter = onlyActive ? sql`AND is_active = TRUE` : sql``;
  const res = await tx.execute<{ cnt: string }>(sql`
    SELECT count(*)::text AS cnt
    FROM products
    WHERE parent_product_id = ${parentProductId}::uuid
      ${activeFilter}
  `);
  return toInt(normalizeRows<{ cnt: string }>(res)[0]?.cnt);
}

export async function findSiblingVariantAttributesInTx(
  tx: DbExecutor,
  parentProductId: string,
  excludeProductId?: string | null,
): Promise<Array<{ id: string; variantAttributes: Record<string, string> | null }>> {
  const excludeClause = excludeProductId ? sql`AND id <> ${excludeProductId}::uuid` : sql``;
  const res = await tx.execute<{ id: string; variant_attributes: unknown }>(sql`
    SELECT id, variant_attributes
    FROM products
    WHERE parent_product_id = ${parentProductId}::uuid
      ${excludeClause}
  `);
  return normalizeRows<{ id: string; variant_attributes: unknown }>(res).map((r) => ({
    id: r.id,
    variantAttributes: toStringRecordOrNull(r.variant_attributes),
  }));
}

export interface AttributeDefinitionRow {
  id: string;
  code: string;
  name: string;
  categoryId: string | null;
  dataType: AttributeDataType;
  enumOptions: string[] | null;
  isActive: boolean;
}

export async function findProductAttributesByIdsInTx(
  tx: DbExecutor,
  attributeIds: readonly string[],
): Promise<AttributeDefinitionRow[]> {
  if (attributeIds.length === 0) return [];
  const idList = sql.join(
    attributeIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const res = await tx.execute<{
    id: string;
    code: string;
    name: string;
    category_id: string | null;
    data_type: string;
    enum_options: unknown;
    is_active: boolean;
  }>(sql`
    SELECT id, code, name, category_id, data_type, enum_options, is_active
    FROM product_attributes
    WHERE id IN (${idList})
  `);
  return normalizeRows<{
    id: string;
    code: string;
    name: string;
    category_id: string | null;
    data_type: string;
    enum_options: unknown;
    is_active: boolean;
  }>(res).map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    categoryId: r.category_id,
    dataType: r.data_type as AttributeDataType,
    enumOptions: Array.isArray(r.enum_options)
      ? r.enum_options.filter((v): v is string => typeof v === 'string')
      : null,
    isActive: Boolean(r.is_active),
  }));
}

export async function insertOperationalProductInTx(
  tx: DbExecutor,
  input: {
    name: string;
    description: string | null;
    categoryId: string | null;
    brandId: string | null;
    productKind: ProductKind;
    parentProductId: string | null;
    variantAttributes: Record<string, string> | null;
    sku: string | null;
    pluCode: string | null;
    primaryBarcode: string | null;
    unit: string;
    weightKg: string | null;
    dimensionsCm: Record<string, unknown> | null;
    retailPrice: string;
    retailDiscount: string;
    isActive: boolean;
    isPreCutoverTest: boolean;
  },
): Promise<OperationalProductRow> {
  const variantAttrsJson = input.variantAttributes ? JSON.stringify(input.variantAttributes) : null;
  const dimensionsJson = input.dimensionsCm ? JSON.stringify(input.dimensionsCm) : null;

  const res = await tx.execute<RawOperationalProductRow>(sql`
    INSERT INTO products (
      name,
      description,
      category_id,
      brand_id,
      product_kind,
      parent_product_id,
      variant_attributes,
      sku,
      plu_code,
      primary_barcode,
      unit,
      weight_kg,
      dimensions_cm,
      retail_price,
      retail_discount,
      is_active,
      source,
      is_pre_cutover_test,
      archived_at
    )
    VALUES (
      ${input.name},
      ${input.description},
      ${input.categoryId}::uuid,
      ${input.brandId}::uuid,
      ${input.productKind},
      ${input.parentProductId}::uuid,
      ${variantAttrsJson}::jsonb,
      ${input.sku},
      ${input.pluCode},
      ${input.primaryBarcode},
      ${input.unit},
      ${input.weightKg}::numeric,
      ${dimensionsJson}::jsonb,
      ${input.retailPrice}::numeric,
      ${input.retailDiscount}::numeric,
      ${input.isActive},
      'erp',
      ${input.isPreCutoverTest},
      ${input.isActive ? null : sql`now()`}
    )
    RETURNING
      id,
      name,
      description,
      category_id,
      brand_id,
      product_kind,
      parent_product_id,
      variant_attributes,
      sku,
      external_code,
      plu_code,
      primary_barcode,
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
      erp_managed_fields,
      is_pre_cutover_test,
      archived_at,
      created_at,
      updated_at
  `);
  return mapOperationalProductRow(normalizeRows<RawOperationalProductRow>(res)[0]!);
}

export async function updateOperationalProductInTx(
  tx: DbExecutor,
  id: string,
  input: {
    name: string;
    description: string | null;
    categoryId: string | null;
    brandId: string | null;
    productKind: ProductKind;
    parentProductId: string | null;
    variantAttributes: Record<string, string> | null;
    sku: string | null;
    pluCode: string | null;
    unit: string;
    weightKg: string | null;
    dimensionsCm: Record<string, unknown> | null;
    isActive: boolean;
    erpManagedFields: string[];
  },
): Promise<OperationalProductRow | null> {
  const variantAttrsJson = input.variantAttributes ? JSON.stringify(input.variantAttributes) : null;
  const dimensionsJson = input.dimensionsCm ? JSON.stringify(input.dimensionsCm) : null;
  const managedArrSql =
    input.erpManagedFields.length > 0
      ? sql`ARRAY[${sql.join(
          input.erpManagedFields.map((f) => sql`${f}`),
          sql`, `,
        )}]::text[]`
      : sql`'{}'::text[]`;

  const res = await tx.execute<RawOperationalProductRow>(sql`
    UPDATE products
    SET
      name = ${input.name},
      description = ${input.description},
      category_id = ${input.categoryId}::uuid,
      brand_id = ${input.brandId}::uuid,
      product_kind = ${input.productKind},
      parent_product_id = ${input.parentProductId}::uuid,
      variant_attributes = ${variantAttrsJson}::jsonb,
      sku = ${input.sku},
      plu_code = ${input.pluCode},
      unit = ${input.unit},
      weight_kg = ${input.weightKg}::numeric,
      dimensions_cm = ${dimensionsJson}::jsonb,
      is_active = ${input.isActive},
      archived_at = CASE WHEN ${input.isActive} THEN NULL ELSE COALESCE(archived_at, now()) END,
      erp_managed_fields = ${managedArrSql},
      updated_at = now()
    WHERE id = ${id}::uuid
    RETURNING
      id,
      name,
      description,
      category_id,
      brand_id,
      product_kind,
      parent_product_id,
      variant_attributes,
      sku,
      external_code,
      plu_code,
      primary_barcode,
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
      erp_managed_fields,
      is_pre_cutover_test,
      archived_at,
      created_at,
      updated_at
  `);
  const row = normalizeRows<RawOperationalProductRow>(res)[0];
  return row ? mapOperationalProductRow(row) : null;
}

export async function upsertProductAttributeValueInTx(
  tx: DbExecutor,
  input: {
    productId: string;
    attributeId: string;
    valueText: string | null;
    valueNumber: string | null;
    valueBoolean: boolean | null;
    updatedByUserId: string;
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO product_attribute_values (
      product_id,
      attribute_id,
      value_text,
      value_number,
      value_boolean,
      updated_by_user_id
    )
    VALUES (
      ${input.productId}::uuid,
      ${input.attributeId}::uuid,
      ${input.valueText},
      ${input.valueNumber}::numeric,
      ${input.valueBoolean},
      ${input.updatedByUserId}::uuid
    )
    ON CONFLICT (product_id, attribute_id)
    DO UPDATE SET
      value_text = EXCLUDED.value_text,
      value_number = EXCLUDED.value_number,
      value_boolean = EXCLUDED.value_boolean,
      updated_by_user_id = EXCLUDED.updated_by_user_id,
      updated_at = now()
  `);
}

export async function deleteProductAttributeValueInTx(
  tx: DbExecutor,
  productId: string,
  attributeId: string,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM product_attribute_values
    WHERE product_id = ${productId}::uuid
      AND attribute_id = ${attributeId}::uuid
  `);
}

export async function updateProductManagedFieldsInTx(
  tx: DbExecutor,
  productId: string,
  erpManagedFields: string[],
): Promise<void> {
  const managedArrSql =
    erpManagedFields.length > 0
      ? sql`ARRAY[${sql.join(
          erpManagedFields.map((f) => sql`${f}`),
          sql`, `,
        )}]::text[]`
      : sql`'{}'::text[]`;
  await tx.execute(sql`
    UPDATE products
    SET erp_managed_fields = ${managedArrSql}, updated_at = now()
    WHERE id = ${productId}::uuid
  `);
}

export interface ProductBarcodeRow {
  id: string;
  productId: string;
  barcode: string;
  barcodeType: string | null;
  isPrimary: boolean;
  source: string;
}

export async function listProductBarcodesInTx(
  tx: DbExecutor,
  productId: string,
): Promise<ProductBarcodeRow[]> {
  const res = await tx.execute<{
    id: string;
    product_id: string;
    barcode: string;
    barcode_type: string | null;
    is_primary: boolean;
    source: string;
  }>(sql`
    SELECT id, product_id, barcode, barcode_type, is_primary, source
    FROM product_barcodes
    WHERE product_id = ${productId}::uuid
    ORDER BY is_primary DESC, created_at ASC, barcode ASC
  `);
  return normalizeRows<{
    id: string;
    product_id: string;
    barcode: string;
    barcode_type: string | null;
    is_primary: boolean;
    source: string;
  }>(res).map((r) => ({
    id: r.id,
    productId: r.product_id,
    barcode: r.barcode,
    barcodeType: r.barcode_type,
    isPrimary: Boolean(r.is_primary),
    source: r.source,
  }));
}

export async function clearPrimaryBarcodesInTx(tx: DbExecutor, productId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE product_barcodes
    SET is_primary = FALSE
    WHERE product_id = ${productId}::uuid AND is_primary = TRUE
  `);
}

export async function insertProductBarcodeInTx(
  tx: DbExecutor,
  input: {
    productId: string;
    barcode: string;
    barcodeType: string | null;
    isPrimary: boolean;
  },
): Promise<ProductBarcodeRow> {
  const res = await tx.execute<{
    id: string;
    product_id: string;
    barcode: string;
    barcode_type: string | null;
    is_primary: boolean;
    source: string;
  }>(sql`
    INSERT INTO product_barcodes (product_id, barcode, barcode_type, is_primary, source)
    VALUES (
      ${input.productId}::uuid,
      ${input.barcode},
      ${input.barcodeType},
      ${input.isPrimary},
      'erp'
    )
    RETURNING id, product_id, barcode, barcode_type, is_primary, source
  `);
  const r = normalizeRows<{
    id: string;
    product_id: string;
    barcode: string;
    barcode_type: string | null;
    is_primary: boolean;
    source: string;
  }>(res)[0]!;
  return {
    id: r.id,
    productId: r.product_id,
    barcode: r.barcode,
    barcodeType: r.barcode_type,
    isPrimary: Boolean(r.is_primary),
    source: r.source,
  };
}

export async function setBarcodePrimaryFlagInTx(
  tx: DbExecutor,
  barcodeId: string,
  isPrimary: boolean,
): Promise<void> {
  await tx.execute(sql`
    UPDATE product_barcodes
    SET is_primary = ${isPrimary}
    WHERE id = ${barcodeId}::uuid
  `);
}

export async function deleteProductBarcodeInTx(
  tx: DbExecutor,
  productId: string,
  barcodeId: string,
): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    DELETE FROM product_barcodes
    WHERE id = ${barcodeId}::uuid AND product_id = ${productId}::uuid
    RETURNING id
  `);
  return normalizeRows<{ id: string }>(res).length > 0;
}

export async function syncProductPrimaryBarcodeColumnInTx(
  tx: DbExecutor,
  productId: string,
  primaryBarcode: string | null,
  erpManagedFields: string[],
): Promise<void> {
  const managedArrSql =
    erpManagedFields.length > 0
      ? sql`ARRAY[${sql.join(
          erpManagedFields.map((f) => sql`${f}`),
          sql`, `,
        )}]::text[]`
      : sql`'{}'::text[]`;
  await tx.execute(sql`
    UPDATE products
    SET
      primary_barcode = ${primaryBarcode},
      erp_managed_fields = ${managedArrSql},
      updated_at = now()
    WHERE id = ${productId}::uuid
  `);
}

export async function insertPriceHistoryEntryInTx(
  tx: DbExecutor,
  input: {
    productId: string;
    priceType: ManualPriceType;
    price: string;
    effectiveFrom: Date;
    changedByUserId: string;
    reason: string | null;
  },
): Promise<ProductOperationalPriceHistoryItem> {
  const res = await tx.execute<{
    id: string;
    price_type: string;
    price: string;
    currency: string;
    effective_from: Date | string;
    source: string;
    source_document_type: string | null;
    changed_by_user_id: string | null;
    reason: string | null;
    created_at: Date | string;
  }>(sql`
    INSERT INTO product_price_history (
      product_id,
      price_type,
      price,
      currency,
      effective_from,
      source,
      changed_by_user_id,
      reason
    )
    VALUES (
      ${input.productId}::uuid,
      ${input.priceType},
      ${input.price}::numeric,
      'RUB',
      ${input.effectiveFrom},
      'erp_manual',
      ${input.changedByUserId}::uuid,
      ${input.reason}
    )
    RETURNING
      id,
      price_type,
      price::text AS price,
      currency,
      effective_from,
      source,
      source_document_type,
      changed_by_user_id,
      reason,
      created_at
  `);
  const r = normalizeRows<{
    id: string;
    price_type: string;
    price: string;
    currency: string;
    effective_from: Date | string;
    source: string;
    source_document_type: string | null;
    changed_by_user_id: string | null;
    reason: string | null;
    created_at: Date | string;
  }>(res)[0]!;
  return {
    id: r.id,
    priceType: r.price_type as ProductOperationalPriceHistoryItem['priceType'],
    price: r.price,
    currency: r.currency.trim(),
    effectiveFrom: toIso(r.effective_from),
    source: r.source,
    sourceDocumentType: r.source_document_type,
    changedByUserId: r.changed_by_user_id,
    changedByName: null,
    reason: r.reason,
    createdAt: toIso(r.created_at),
  };
}

export async function updateProductRetailPriceInTx(
  tx: DbExecutor,
  productId: string,
  retailPrice: string,
  retailDiscount: string,
  erpManagedFields: string[],
): Promise<void> {
  const managedArrSql =
    erpManagedFields.length > 0
      ? sql`ARRAY[${sql.join(
          erpManagedFields.map((f) => sql`${f}`),
          sql`, `,
        )}]::text[]`
      : sql`'{}'::text[]`;
  await tx.execute(sql`
    UPDATE products
    SET
      retail_price = ${retailPrice}::numeric,
      retail_discount = ${retailDiscount}::numeric,
      erp_managed_fields = ${managedArrSql},
      updated_at = now()
    WHERE id = ${productId}::uuid
  `);
}
