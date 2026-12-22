-- ============================================================================
-- GNSL CLOUD — Migration 0011: Stage 3B.1 Catalog Brands, Attributes & Variants
-- Strictly additive schema migration:
--   1. brands: ERP brand dictionary.
--   2. categories: additive erp_managed_fields & is_pre_cutover_test markers.
--   3. product_attributes & product_attribute_values: typed attributes per category.
--   4. products: additive brand_id, product_kind (simple/parent_template/variant),
--      parent_product_id, variant_attributes, erp_managed_fields, is_pre_cutover_test.
--   5. product_price_history: additive reason column for ERP price changes.
-- Zero modifications to existing historical source = 'cloudshop' rows.
-- ============================================================================

-- 1. brands
CREATE TABLE IF NOT EXISTS brands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT,
  country TEXT,
  website_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL DEFAULT 'erp',
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_brands_name_nonempty CHECK (length(trim(name)) > 0),
  CONSTRAINT chk_brands_slug_nonempty CHECK (length(trim(slug)) > 0),
  CONSTRAINT chk_brands_source CHECK (source IN ('cloudshop', 'erp')),
  CONSTRAINT chk_brands_pre_cutover_erp_only CHECK (NOT is_pre_cutover_test OR source = 'erp')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_name_lower
  ON brands (lower(trim(name)));

CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_slug_lower
  ON brands (lower(trim(slug)));

CREATE INDEX IF NOT EXISTS idx_brands_active
  ON brands (is_active);

CREATE INDEX IF NOT EXISTS idx_brands_pre_cutover_test
  ON brands (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- 2. categories: additive Day X ownership & pre-cutover test markers
ALTER TABLE categories
  ADD COLUMN IF NOT EXISTS erp_managed_fields TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE categories
  DROP CONSTRAINT IF EXISTS chk_categories_pre_cutover_erp_only,
  ADD CONSTRAINT chk_categories_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

CREATE INDEX IF NOT EXISTS idx_categories_pre_cutover_test
  ON categories (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- 3. product_attributes (global or category-scoped typed attribute definitions)
CREATE TABLE IF NOT EXISTS product_attributes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  data_type TEXT NOT NULL,
  unit TEXT,
  enum_options JSONB,
  is_variant_axis BOOLEAN NOT NULL DEFAULT FALSE,
  is_required BOOLEAN NOT NULL DEFAULT FALSE,
  is_filterable BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_attributes_code_nonempty CHECK (length(trim(code)) > 0),
  CONSTRAINT chk_product_attributes_name_nonempty CHECK (length(trim(name)) > 0),
  CONSTRAINT chk_product_attributes_data_type CHECK (
    data_type IN ('string', 'number', 'boolean', 'enum')
  ),
  CONSTRAINT chk_product_attributes_enum_options CHECK (
    data_type <> 'enum'
    OR (
      enum_options IS NOT NULL
      AND jsonb_typeof(enum_options) = 'array'
      AND jsonb_array_length(enum_options) > 0
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_attributes_code_lower
  ON product_attributes (lower(trim(code)));

CREATE INDEX IF NOT EXISTS idx_product_attributes_category_sort
  ON product_attributes (category_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_product_attributes_pre_cutover_test
  ON product_attributes (id)
  WHERE is_pre_cutover_test = TRUE;

-- 4. products: additive brand, parent/variant hierarchy, ERP-managed fields, and pre-cutover flag
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS brand_id UUID REFERENCES brands(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS product_kind TEXT NOT NULL DEFAULT 'simple',
  ADD COLUMN IF NOT EXISTS parent_product_id UUID REFERENCES products(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS variant_attributes JSONB,
  ADD COLUMN IF NOT EXISTS erp_managed_fields TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE products
  DROP CONSTRAINT IF EXISTS chk_products_kind,
  ADD CONSTRAINT chk_products_kind CHECK (
    product_kind IN ('simple', 'parent_template', 'variant')
  );

ALTER TABLE products
  DROP CONSTRAINT IF EXISTS chk_products_variant_parent_consistency,
  ADD CONSTRAINT chk_products_variant_parent_consistency CHECK (
    (product_kind = 'variant' AND parent_product_id IS NOT NULL)
    OR (product_kind <> 'variant' AND parent_product_id IS NULL)
  );

ALTER TABLE products
  DROP CONSTRAINT IF EXISTS chk_products_no_self_parent,
  ADD CONSTRAINT chk_products_no_self_parent CHECK (
    parent_product_id IS NULL OR parent_product_id <> id
  );

ALTER TABLE products
  DROP CONSTRAINT IF EXISTS chk_products_variant_attrs_object,
  ADD CONSTRAINT chk_products_variant_attrs_object CHECK (
    variant_attributes IS NULL OR jsonb_typeof(variant_attributes) = 'object'
  );

ALTER TABLE products
  DROP CONSTRAINT IF EXISTS chk_products_pre_cutover_erp_only,
  ADD CONSTRAINT chk_products_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

CREATE INDEX IF NOT EXISTS idx_products_brand_active
  ON products (brand_id, is_active)
  WHERE brand_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_products_parent_product
  ON products (parent_product_id)
  WHERE parent_product_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_products_kind
  ON products (product_kind);

CREATE INDEX IF NOT EXISTS idx_products_pre_cutover_test
  ON products (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- 5. product_attribute_values (typed values attached to products / variants)
CREATE TABLE IF NOT EXISTS product_attribute_values (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  attribute_id UUID NOT NULL REFERENCES product_attributes(id) ON DELETE CASCADE,
  value_text TEXT,
  value_number NUMERIC(14, 4),
  value_boolean BOOLEAN,
  updated_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_attribute_values_single_typed_value CHECK (
    (
      (CASE WHEN value_text IS NOT NULL THEN 1 ELSE 0 END)
      + (CASE WHEN value_number IS NOT NULL THEN 1 ELSE 0 END)
      + (CASE WHEN value_boolean IS NOT NULL THEN 1 ELSE 0 END)
    ) = 1
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_attribute_values_product_attr
  ON product_attribute_values (product_id, attribute_id);

CREATE INDEX IF NOT EXISTS idx_product_attribute_values_attr
  ON product_attribute_values (attribute_id);

-- 6. product_price_history: additive reason column for ERP manual price changes
ALTER TABLE product_price_history
  ADD COLUMN IF NOT EXISTS reason TEXT;
