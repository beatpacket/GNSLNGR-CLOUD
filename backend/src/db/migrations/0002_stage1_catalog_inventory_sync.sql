-- GUNSLINGER ERP — Migration 0002: Stage 1 Catalog, Inventory, Documents, Customers, Sync, Media, Analytics
-- Strictly matches docs/05-database.md, docs/06-business-rules.md, docs/08-cloudshop-api.md
-- Approved decisions enforced:
--   Б-1: stock_unknown capture_status (qty IS NULL), 5 counters on stock_snapshots,
--        initial_cloudshop allows unknown_stock_items_count > 0 for completeness/baseline,
--        transition_cutover strictly requires unknown_stock_items_count = 0.
--   Б-2: products.sku without global UNIQUE, products.external_code for CloudShop.code
--        with partial index on lower(external_code); no internal_code column.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ============================================================================
-- 1. CONTOUR И: CLOUDSHOP INTEGRATION & SYNC LAYER (4 tables)
-- Created first because normalized Stage 1 tables reference cloudshop_raw_records / sync_runs.
-- ============================================================================

CREATE TABLE IF NOT EXISTS sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  integration TEXT NOT NULL,
  sync_type TEXT NOT NULL,
  status TEXT NOT NULL,
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  records_fetched INTEGER NOT NULL DEFAULT 0,
  records_upserted INTEGER NOT NULL DEFAULT 0,
  records_failed INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  CONSTRAINT chk_sync_runs_integration CHECK (integration IN ('cloudshop', 'storefront')),
  CONSTRAINT chk_sync_runs_sync_type CHECK (
    sync_type IN (
      'initial_catalog',
      'products_incremental',
      'products_deleted',
      'sales_history',
      'sales_incremental',
      'purchases',
      'returns',
      'changes',
      'customers',
      'reconcile'
    )
  ),
  CONSTRAINT chk_sync_runs_status CHECK (status IN ('running', 'completed', 'partial_error', 'failed')),
  CONSTRAINT chk_sync_runs_counts CHECK (
    records_fetched >= 0 AND records_upserted >= 0 AND records_failed >= 0
  )
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_lookup
  ON sync_runs (integration, sync_type, started_at DESC);

CREATE TABLE IF NOT EXISTS sync_cursors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  integration TEXT NOT NULL,
  stream_name TEXT NOT NULL,
  last_synced_at TIMESTAMPTZ,
  history_backfill_until TIMESTAMPTZ,
  cursor_meta JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sync_cursors_integration_stream UNIQUE (integration, stream_name)
);

CREATE TABLE IF NOT EXISTS cloudshop_raw_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL DEFAULT 'cloudshop',
  entity_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  raw_payload JSONB NOT NULL,
  external_updated_at TIMESTAMPTZ,
  sync_run_id UUID NOT NULL REFERENCES sync_runs(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cloudshop_raw_records_entity_type CHECK (
    entity_type IN (
      'store',
      'category',
      'product',
      'product_deleted',
      'sale',
      'purchase',
      'return_sale',
      'return_purchase',
      'stock_change',
      'customer'
    )
  ),
  CONSTRAINT uq_cloudshop_raw_records_dedup UNIQUE (source, entity_type, external_id, payload_hash)
);

CREATE INDEX IF NOT EXISTS idx_cloudshop_raw_records_entity
  ON cloudshop_raw_records (entity_type, external_id, received_at DESC);

CREATE TABLE IF NOT EXISTS cloudshop_import_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_record_id UUID NOT NULL REFERENCES cloudshop_raw_records(id),
  sync_run_id UUID NOT NULL REFERENCES sync_runs(id),
  target_entity_type TEXT,
  target_entity_id UUID,
  processing_status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  warnings JSONB,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cloudshop_import_results_status CHECK (
    processing_status IN ('processed', 'skipped_unchanged', 'warning', 'failed')
  )
);

CREATE INDEX IF NOT EXISTS idx_cloudshop_import_results_run_status
  ON cloudshop_import_results (sync_run_id, processing_status);

CREATE INDEX IF NOT EXISTS idx_cloudshop_import_results_issues
  ON cloudshop_import_results (processing_status, processed_at DESC)
  WHERE processing_status IN ('failed', 'warning');

-- ============================================================================
-- 2. CONTOUR В (BASE): WAREHOUSES (1 table)
-- Created before product_price_history and inventory/documents tables.
-- ============================================================================

CREATE TABLE IF NOT EXISTS warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL,
  external_id TEXT,
  external_uuid TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_warehouses_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_source_external_id
  ON warehouses (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_single_default
  ON warehouses (is_default)
  WHERE is_default = TRUE;

-- ============================================================================
-- 3. CONTOUR Б: CATALOG (7 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID REFERENCES categories(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL,
  external_id TEXT,
  external_uuid TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_categories_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_source_external_id
  ON categories (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_categories_parent_sort
  ON categories (parent_id, sort_order);

CREATE TABLE IF NOT EXISTS product_tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_tags_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_tags_source_name_lower
  ON product_tags (source, lower(name));

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  sku TEXT,
  primary_barcode TEXT,
  external_code TEXT,
  plu_code TEXT,
  unit TEXT NOT NULL DEFAULT 'pcs',
  weight_kg NUMERIC(10, 4),
  dimensions_cm JSONB,
  retail_price NUMERIC(14, 2) NOT NULL DEFAULT 0,
  retail_discount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  last_purchase_price NUMERIC(14, 2),
  last_cost NUMERIC(14, 2),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_deleted_externally BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL,
  external_meta JSONB,
  last_raw_record_id UUID REFERENCES cloudshop_raw_records(id),
  external_updated_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_products_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE INDEX IF NOT EXISTS idx_products_category_active
  ON products (category_id, is_active);

CREATE INDEX IF NOT EXISTS idx_products_sku_lower
  ON products (lower(sku))
  WHERE sku IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_products_external_code_lower
  ON products (lower(external_code))
  WHERE external_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_products_primary_barcode
  ON products (primary_barcode)
  WHERE primary_barcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_products_name_trgm
  ON products USING gin (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_products_active_deleted
  ON products (is_active, is_deleted_externally);

CREATE TABLE IF NOT EXISTS product_tag_links (
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES product_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (product_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_product_tag_links_tag_id
  ON product_tag_links (tag_id);

CREATE TABLE IF NOT EXISTS product_barcodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  barcode TEXT NOT NULL,
  barcode_type TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_product_barcodes_product_barcode UNIQUE (product_id, barcode)
);

CREATE INDEX IF NOT EXISTS idx_product_barcodes_barcode
  ON product_barcodes (barcode);

CREATE TABLE IF NOT EXISTS product_external_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_uuid TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_product_external_links_source_ext UNIQUE (source, external_id),
  CONSTRAINT uq_product_external_links_product_source UNIQUE (product_id, source)
);

CREATE TABLE IF NOT EXISTS product_price_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id UUID REFERENCES warehouses(id),
  price_type TEXT NOT NULL,
  price NUMERIC(14, 2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  effective_from TIMESTAMPTZ NOT NULL,
  source TEXT NOT NULL,
  source_document_type TEXT,
  source_document_id UUID,
  changed_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_price_history_price_type CHECK (
    price_type IN ('retail', 'storefront', 'purchase', 'cost')
  ),
  CONSTRAINT chk_product_price_history_source CHECK (
    source IN ('cloudshop_catalog', 'cloudshop_purchase', 'cloudshop_movement', 'erp_manual', 'erp_doc')
  )
);

CREATE INDEX IF NOT EXISTS idx_product_price_history_lookup
  ON product_price_history (product_id, price_type, effective_from DESC);

-- ============================================================================
-- 4. CONTOUR З: CUSTOMERS (2 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  phone_normalized TEXT,
  email TEXT,
  gender TEXT,
  birthday DATE,
  personal_discount_pct NUMERIC(5, 2),
  loyalty_bonus_balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  customer_group_code TEXT,
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  archived_at TIMESTAMPTZ,
  merged_into_customer_id UUID REFERENCES customers(id),
  source TEXT NOT NULL,
  last_raw_record_id UUID REFERENCES cloudshop_raw_records(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_customers_gender CHECK (gender IS NULL OR gender IN ('male', 'female', 'other')),
  CONSTRAINT chk_customers_source CHECK (source IN ('cloudshop', 'erp', 'storefront'))
);

CREATE INDEX IF NOT EXISTS idx_customers_phone_normalized
  ON customers (phone_normalized)
  WHERE phone_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customers_email_lower
  ON customers (lower(email))
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customers_full_name_trgm
  ON customers USING gin (full_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_customers_is_active
  ON customers (is_active);

CREATE TABLE IF NOT EXISTS customer_external_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_uuid TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_customer_external_links_source_ext UNIQUE (source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_customer_external_links_customer_source
  ON customer_external_links (customer_id, source);

-- ============================================================================
-- 5. CONTOUR Г: SUPPLIERS & PURCHASE RECEIPTS (3 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  inn TEXT,
  kpp TEXT,
  phone TEXT,
  email TEXT,
  contacts JSONB,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  source TEXT NOT NULL,
  external_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_suppliers_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_suppliers_source_external_id
  ON suppliers (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_suppliers_name_lower
  ON suppliers (lower(name));

CREATE TABLE IF NOT EXISTS purchase_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number TEXT NOT NULL,
  supplier_id UUID REFERENCES suppliers(id),
  purchase_order_id UUID,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  posted_at TIMESTAMPTZ,
  subtotal_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  extra_costs_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  external_financial_status TEXT,
  note TEXT,
  source TEXT NOT NULL,
  external_id TEXT,
  external_uuid TEXT,
  raw_payload_id UUID REFERENCES cloudshop_raw_records(id),
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_purchase_receipts_status CHECK (status IN ('draft', 'pending_review', 'posted', 'cancelled')),
  CONSTRAINT chk_purchase_receipts_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_receipts_source_ext
  ON purchase_receipts (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_receipts_received_at
  ON purchase_receipts (received_at DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_receipts_supplier_received
  ON purchase_receipts (supplier_id, received_at DESC);

CREATE TABLE IF NOT EXISTS purchase_receipt_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id UUID NOT NULL REFERENCES purchase_receipts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  purchase_order_item_id UUID,
  qty NUMERIC(14, 3) NOT NULL,
  unit_price NUMERIC(14, 2) NOT NULL,
  allocated_extra_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14, 2) NOT NULL,
  supplier_sku TEXT,
  CONSTRAINT chk_purchase_receipt_items_qty CHECK (qty > 0),
  CONSTRAINT chk_purchase_receipt_items_unit_price CHECK (unit_price >= 0)
);

CREATE INDEX IF NOT EXISTS idx_purchase_receipt_items_receipt
  ON purchase_receipt_items (receipt_id);

CREATE INDEX IF NOT EXISTS idx_purchase_receipt_items_product_receipt
  ON purchase_receipt_items (product_id, receipt_id);

-- ============================================================================
-- 6. CONTOUR Д: SALES & RETURNS (4 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_number TEXT NOT NULL,
  channel TEXT NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  customer_id UUID REFERENCES customers(id),
  online_order_id UUID UNIQUE,
  cash_shift_id UUID,
  status TEXT NOT NULL,
  sold_at TIMESTAMPTZ NOT NULL,
  posted_at TIMESTAMPTZ,
  subtotal_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_cost NUMERIC(14, 2),
  cost_completeness TEXT NOT NULL DEFAULT 'missing',
  payment_method_summary TEXT,
  external_financial_status TEXT,
  external_reflection_status TEXT NOT NULL DEFAULT 'not_applicable',
  external_reflected_at TIMESTAMPTZ,
  note TEXT,
  source TEXT NOT NULL,
  external_id TEXT,
  external_uuid TEXT,
  raw_payload_id UUID REFERENCES cloudshop_raw_records(id),
  actor_user_id UUID REFERENCES users(id),
  external_actor_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_sales_channel CHECK (channel IN ('retail_pos', 'online_store')),
  CONSTRAINT chk_sales_status CHECK (status IN ('draft', 'pending_review', 'posted', 'cancelled')),
  CONSTRAINT chk_sales_cost_completeness CHECK (cost_completeness IN ('full', 'partial', 'missing')),
  CONSTRAINT chk_sales_payment_method_summary CHECK (
    payment_method_summary IS NULL OR payment_method_summary IN ('cash', 'card', 'sbp', 'mixed', 'unknown')
  ),
  CONSTRAINT chk_sales_external_reflection_status CHECK (
    external_reflection_status IN ('not_applicable', 'pending_cloudshop', 'confirmed_in_cloudshop')
  ),
  CONSTRAINT chk_sales_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_source_ext
  ON sales (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_sold_status
  ON sales (sold_at DESC, status);

CREATE INDEX IF NOT EXISTS idx_sales_customer_sold
  ON sales (customer_id, sold_at DESC)
  WHERE customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_warehouse_sold
  ON sales (warehouse_id, sold_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_pending_reflection
  ON sales (external_reflection_status)
  WHERE external_reflection_status = 'pending_cloudshop';

CREATE TABLE IF NOT EXISTS sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id UUID REFERENCES products(id),
  product_name_snapshot TEXT NOT NULL,
  sku_snapshot TEXT,
  qty NUMERIC(14, 3) NOT NULL,
  unit_price NUMERIC(14, 2) NOT NULL,
  discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14, 2) NOT NULL,
  unit_cost NUMERIC(14, 2),
  cost_source TEXT NOT NULL DEFAULT 'unknown',
  CONSTRAINT chk_sale_items_qty CHECK (qty > 0),
  CONSTRAINT chk_sale_items_cost_source CHECK (
    cost_source IN ('cloudshop_movement', 'erp_calculated', 'estimated', 'unknown')
  )
);

CREATE INDEX IF NOT EXISTS idx_sale_items_sale
  ON sale_items (sale_id);

CREATE INDEX IF NOT EXISTS idx_sale_items_product_sale
  ON sale_items (product_id, sale_id);

CREATE TABLE IF NOT EXISTS returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_number TEXT NOT NULL,
  return_type TEXT NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  original_sale_id UUID REFERENCES sales(id),
  original_purchase_receipt_id UUID REFERENCES purchase_receipts(id),
  customer_id UUID REFERENCES customers(id),
  supplier_id UUID REFERENCES suppliers(id),
  status TEXT NOT NULL,
  returned_at TIMESTAMPTZ NOT NULL,
  posted_at TIMESTAMPTZ,
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  reason_code TEXT,
  reason_note TEXT,
  source TEXT NOT NULL,
  external_id TEXT,
  raw_payload_id UUID REFERENCES cloudshop_raw_records(id),
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_returns_return_type CHECK (return_type IN ('customer_return', 'supplier_return')),
  CONSTRAINT chk_returns_status CHECK (status IN ('draft', 'pending_review', 'posted', 'cancelled')),
  CONSTRAINT chk_returns_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_returns_source_ext
  ON returns (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_returns_original_sale
  ON returns (original_sale_id)
  WHERE original_sale_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_returns_returned_type
  ON returns (returned_at DESC, return_type);

CREATE TABLE IF NOT EXISTS return_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_id UUID NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  qty NUMERIC(14, 3) NOT NULL,
  unit_price NUMERIC(14, 2) NOT NULL,
  line_total NUMERIC(14, 2) NOT NULL,
  unit_cost NUMERIC(14, 2),
  item_condition TEXT NOT NULL DEFAULT 'unknown',
  restock_decision TEXT NOT NULL DEFAULT 'restock',
  CONSTRAINT chk_return_items_qty CHECK (qty > 0),
  CONSTRAINT chk_return_items_condition CHECK (
    item_condition IN ('sellable', 'damaged', 'defective', 'unknown')
  ),
  CONSTRAINT chk_return_items_restock_decision CHECK (
    restock_decision IN ('restock', 'write_off', 'no_stock_effect')
  )
);

CREATE INDEX IF NOT EXISTS idx_return_items_return
  ON return_items (return_id);

CREATE INDEX IF NOT EXISTS idx_return_items_product
  ON return_items (product_id);

-- ============================================================================
-- 7. CONTOUR В (INVENTORY): BALANCES, SNAPSHOTS, LEDGER, ADJUSTMENTS, DISCREPANCIES (8 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS inventory_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  physical_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  ledger_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  reserved_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  pending_external_outflow_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  external_synced_at TIMESTAMPTZ,
  external_sync_status TEXT NOT NULL DEFAULT 'unknown',
  external_sync_note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_inventory_balances_warehouse_product UNIQUE (warehouse_id, product_id),
  CONSTRAINT chk_inventory_balances_reserved_nonneg CHECK (reserved_qty >= 0),
  CONSTRAINT chk_inventory_balances_pending_nonneg CHECK (pending_external_outflow_qty >= 0),
  CONSTRAINT chk_inventory_balances_sync_status CHECK (
    external_sync_status IN ('ok', 'missing_in_payload', 'invalid_payload', 'stale', 'unknown')
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_balances_warehouse_physical
  ON inventory_balances (warehouse_id, physical_qty);

CREATE INDEX IF NOT EXISTS idx_inventory_balances_reservation_conflict
  ON inventory_balances (warehouse_id)
  WHERE (reserved_qty + pending_external_outflow_qty) > physical_qty;

CREATE INDEX IF NOT EXISTS idx_inventory_balances_ledger_diff
  ON inventory_balances (warehouse_id)
  WHERE physical_qty <> ledger_qty;

CREATE INDEX IF NOT EXISTS idx_inventory_balances_sync_issues
  ON inventory_balances (warehouse_id, external_sync_status)
  WHERE external_sync_status <> 'ok';

CREATE TABLE IF NOT EXISTS stock_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress',
  source TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  source_pagination_completed BOOLEAN NOT NULL DEFAULT FALSE,
  is_complete BOOLEAN NOT NULL DEFAULT FALSE,
  is_active_baseline BOOLEAN NOT NULL DEFAULT FALSE,
  expected_items_count INTEGER,
  processed_items_count INTEGER NOT NULL DEFAULT 0,
  valid_items_count INTEGER NOT NULL DEFAULT 0,
  unknown_stock_items_count INTEGER NOT NULL DEFAULT 0,
  missing_items_count INTEGER NOT NULL DEFAULT 0,
  error_items_count INTEGER NOT NULL DEFAULT 0,
  sync_run_id UUID REFERENCES sync_runs(id),
  created_by_user_id UUID REFERENCES users(id),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_stock_snapshots_type CHECK (
    snapshot_type IN ('initial_cloudshop', 'periodic_checkpoint', 'transition_cutover')
  ),
  CONSTRAINT chk_stock_snapshots_status CHECK (
    status IN ('in_progress', 'completed', 'completed_with_errors', 'cancelled')
  ),
  CONSTRAINT chk_stock_snapshots_source CHECK (source IN ('cloudshop', 'erp')),
  CONSTRAINT chk_stock_snapshots_counts_nonneg CHECK (
    processed_items_count >= 0
    AND valid_items_count >= 0
    AND unknown_stock_items_count >= 0
    AND missing_items_count >= 0
    AND error_items_count >= 0
    AND (expected_items_count IS NULL OR expected_items_count >= 0)
  ),
  CONSTRAINT chk_stock_snapshots_counts_sum CHECK (
    processed_items_count =
      valid_items_count + unknown_stock_items_count + missing_items_count + error_items_count
  ),
  CONSTRAINT chk_stock_snapshots_completed_at CHECK (
    (status = 'in_progress' AND completed_at IS NULL)
    OR (status <> 'in_progress' AND completed_at IS NOT NULL)
  ),
  CONSTRAINT chk_stock_snapshots_completeness CHECK (
    NOT is_complete
    OR (
      status = 'completed'
      AND source_pagination_completed = TRUE
      AND missing_items_count = 0
      AND error_items_count = 0
      AND (expected_items_count IS NULL OR processed_items_count = expected_items_count)
      AND (snapshot_type <> 'transition_cutover' OR unknown_stock_items_count = 0)
    )
  ),
  CONSTRAINT chk_stock_snapshots_active_baseline CHECK (
    NOT is_active_baseline
    OR (
      status = 'completed'
      AND is_complete = TRUE
      AND snapshot_type IN ('initial_cloudshop', 'transition_cutover')
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_snapshots_single_active_baseline
  ON stock_snapshots ((1))
  WHERE is_active_baseline = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_snapshots_single_complete_initial
  ON stock_snapshots (snapshot_type)
  WHERE snapshot_type = 'initial_cloudshop' AND status = 'completed' AND is_complete = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_snapshots_single_in_progress_per_type
  ON stock_snapshots (snapshot_type)
  WHERE status = 'in_progress';

CREATE INDEX IF NOT EXISTS idx_stock_snapshots_type_status_started
  ON stock_snapshots (snapshot_type, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_snapshots_sync_run
  ON stock_snapshots (sync_run_id)
  WHERE sync_run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS stock_snapshot_warehouses (
  snapshot_id UUID NOT NULL REFERENCES stock_snapshots(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, warehouse_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_snapshot_warehouses_warehouse
  ON stock_snapshot_warehouses (warehouse_id);

CREATE TABLE IF NOT EXISTS stock_snapshot_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id UUID NOT NULL REFERENCES stock_snapshots(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL,
  product_id UUID NOT NULL REFERENCES products(id),
  qty NUMERIC(14, 3),
  capture_status TEXT NOT NULL DEFAULT 'ok',
  unit_cost NUMERIC(14, 2),
  raw_payload_id UUID REFERENCES cloudshop_raw_records(id),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_stock_snapshot_items_scope
    FOREIGN KEY (snapshot_id, warehouse_id)
    REFERENCES stock_snapshot_warehouses(snapshot_id, warehouse_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_stock_snapshot_items_capture_status CHECK (
    capture_status IN (
      'ok',
      'stock_unknown',
      'missing_warehouse_in_payload',
      'missing_product_in_payload',
      'invalid_payload'
    )
  ),
  CONSTRAINT chk_stock_snapshot_items_qty_by_status CHECK (
    (capture_status = 'ok' AND qty IS NOT NULL)
    OR (capture_status <> 'ok' AND qty IS NULL)
  ),
  CONSTRAINT uq_stock_snapshot_items_unique UNIQUE (snapshot_id, warehouse_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_snapshot_items_snapshot_status
  ON stock_snapshot_items (snapshot_id, capture_status);

CREATE INDEX IF NOT EXISTS idx_stock_snapshot_items_warehouse_product
  ON stock_snapshot_items (warehouse_id, product_id, snapshot_id);

-- Immutability and counter-verification triggers for stock_snapshots family
CREATE OR REPLACE FUNCTION fn_stock_snapshots_protect_finalized()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_total_count INTEGER;
  v_valid_count INTEGER;
  v_unknown_count INTEGER;
  v_missing_count INTEGER;
  v_error_count INTEGER;
  v_has_warehouses BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Physical DELETE on stock_snapshots is forbidden; cancel an in_progress snapshot instead';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'in_progress'
      OR NEW.is_complete = TRUE
      OR NEW.is_active_baseline = TRUE
      OR NEW.completed_at IS NOT NULL
    THEN
      RAISE EXCEPTION 'Direct INSERT into stock_snapshots in a finalized/complete/active state is forbidden; create as in_progress first';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF OLD.status = 'in_progress' THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Changing stock_snapshots.id is forbidden';
    END IF;

    IF NEW.status = 'in_progress' THEN
      RETURN NEW;
    END IF;

    -- Transitioning from in_progress to completed / completed_with_errors / cancelled
    SELECT
      COUNT(*)::INTEGER,
      COUNT(*) FILTER (WHERE capture_status = 'ok')::INTEGER,
      COUNT(*) FILTER (WHERE capture_status = 'stock_unknown')::INTEGER,
      COUNT(*) FILTER (WHERE capture_status IN ('missing_warehouse_in_payload', 'missing_product_in_payload'))::INTEGER,
      COUNT(*) FILTER (WHERE capture_status = 'invalid_payload')::INTEGER
    INTO
      v_total_count,
      v_valid_count,
      v_unknown_count,
      v_missing_count,
      v_error_count
    FROM stock_snapshot_items
    WHERE snapshot_id = NEW.id;

    IF NEW.processed_items_count <> v_total_count
      OR NEW.valid_items_count <> v_valid_count
      OR NEW.unknown_stock_items_count <> v_unknown_count
      OR NEW.missing_items_count <> v_missing_count
      OR NEW.error_items_count <> v_error_count
    THEN
      RAISE EXCEPTION
        'stock_snapshots counters (%/%/%/%/%) do not match actual stock_snapshot_items counts (%/%/%/%/%)',
        NEW.processed_items_count,
        NEW.valid_items_count,
        NEW.unknown_stock_items_count,
        NEW.missing_items_count,
        NEW.error_items_count,
        v_total_count,
        v_valid_count,
        v_unknown_count,
        v_missing_count,
        v_error_count;
    END IF;

    IF NEW.status = 'completed' OR NEW.is_complete = TRUE THEN
      SELECT EXISTS (
        SELECT 1
        FROM stock_snapshot_warehouses
        WHERE snapshot_id = NEW.id
      ) INTO v_has_warehouses;

      IF NOT v_has_warehouses THEN
        RAISE EXCEPTION 'Cannot finalize stock_snapshots % as completed/complete without at least one warehouse in stock_snapshot_warehouses', NEW.id;
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  -- Finalized snapshot (OLD.status IN ('completed', 'completed_with_errors', 'cancelled')):
  -- Only controlled toggling of is_active_baseline (+ updated_at) on completed & complete baseline snapshots is allowed.
  IF OLD.status = 'completed'
    AND OLD.is_complete = TRUE
    AND OLD.snapshot_type IN ('initial_cloudshop', 'transition_cutover')
    AND NEW.is_active_baseline IS DISTINCT FROM OLD.is_active_baseline
    AND NEW.id IS NOT DISTINCT FROM OLD.id
    AND NEW.snapshot_type IS NOT DISTINCT FROM OLD.snapshot_type
    AND NEW.status IS NOT DISTINCT FROM OLD.status
    AND NEW.source IS NOT DISTINCT FROM OLD.source
    AND NEW.started_at IS NOT DISTINCT FROM OLD.started_at
    AND NEW.completed_at IS NOT DISTINCT FROM OLD.completed_at
    AND NEW.source_pagination_completed IS NOT DISTINCT FROM OLD.source_pagination_completed
    AND NEW.is_complete IS NOT DISTINCT FROM OLD.is_complete
    AND NEW.expected_items_count IS NOT DISTINCT FROM OLD.expected_items_count
    AND NEW.processed_items_count IS NOT DISTINCT FROM OLD.processed_items_count
    AND NEW.valid_items_count IS NOT DISTINCT FROM OLD.valid_items_count
    AND NEW.unknown_stock_items_count IS NOT DISTINCT FROM OLD.unknown_stock_items_count
    AND NEW.missing_items_count IS NOT DISTINCT FROM OLD.missing_items_count
    AND NEW.error_items_count IS NOT DISTINCT FROM OLD.error_items_count
    AND NEW.sync_run_id IS NOT DISTINCT FROM OLD.sync_run_id
    AND NEW.created_by_user_id IS NOT DISTINCT FROM OLD.created_by_user_id
    AND NEW.note IS NOT DISTINCT FROM OLD.note
    AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Finalized stock_snapshots % (status=%) is immutable; only is_active_baseline toggle is allowed on completed complete baseline snapshots', OLD.id, OLD.status;
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_snapshots_protect_finalized ON stock_snapshots;
CREATE TRIGGER trg_stock_snapshots_protect_finalized
  BEFORE INSERT OR UPDATE OR DELETE ON stock_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION fn_stock_snapshots_protect_finalized();

CREATE OR REPLACE FUNCTION fn_stock_snapshot_children_protect_finalized()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_snapshot_id UUID;
  v_status TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id THEN
    RAISE EXCEPTION 'Changing snapshot_id on % is forbidden', TG_TABLE_NAME;
  END IF;

  v_snapshot_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.snapshot_id ELSE NEW.snapshot_id END;

  SELECT status
  INTO v_status
  FROM stock_snapshots
  WHERE id = v_snapshot_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent stock_snapshots % does not exist', v_snapshot_id;
  END IF;

  IF v_status <> 'in_progress' THEN
    RAISE EXCEPTION 'Cannot % rows in % when parent stock_snapshots % has status %', TG_OP, TG_TABLE_NAME, v_snapshot_id, v_status;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_snapshot_warehouses_protect_finalized ON stock_snapshot_warehouses;
CREATE TRIGGER trg_stock_snapshot_warehouses_protect_finalized
  BEFORE INSERT OR UPDATE OR DELETE ON stock_snapshot_warehouses
  FOR EACH ROW
  EXECUTE FUNCTION fn_stock_snapshot_children_protect_finalized();

DROP TRIGGER IF EXISTS trg_stock_snapshot_items_protect_finalized ON stock_snapshot_items;
CREATE TRIGGER trg_stock_snapshot_items_protect_finalized
  BEFORE INSERT OR UPDATE OR DELETE ON stock_snapshot_items
  FOR EACH ROW
  EXECUTE FUNCTION fn_stock_snapshot_children_protect_finalized();

CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  movement_type TEXT NOT NULL,
  qty_delta NUMERIC(14, 3) NOT NULL,
  unit_cost NUMERIC(14, 2),
  cost_source TEXT NOT NULL DEFAULT 'unknown',
  unit_price NUMERIC(14, 2),
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  document_type TEXT NOT NULL,
  document_id UUID NOT NULL,
  document_item_id UUID,
  source TEXT NOT NULL,
  external_id TEXT,
  external_key_kind TEXT,
  raw_payload_id UUID REFERENCES cloudshop_raw_records(id),
  external_qty_before NUMERIC(14, 3),
  external_qty_after NUMERIC(14, 3),
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_stock_movements_type CHECK (
    movement_type IN (
      'purchase_receipt',
      'sale',
      'customer_return',
      'supplier_return',
      'write_off',
      'adjustment',
      'inventory_count_diff',
      'transfer_out',
      'transfer_in'
    )
  ),
  CONSTRAINT chk_stock_movements_qty_nonzero CHECK (qty_delta <> 0),
  CONSTRAINT chk_stock_movements_cost_source CHECK (
    cost_source IN ('cloudshop_movement', 'purchase_doc', 'erp_calculated', 'estimated', 'unknown')
  ),
  CONSTRAINT chk_stock_movements_document_type CHECK (
    document_type IN ('sale', 'purchase_receipt', 'return', 'stock_adjustment', 'inventory_count', 'stock_transfer')
  ),
  CONSTRAINT chk_stock_movements_source CHECK (source IN ('cloudshop', 'erp')),
  CONSTRAINT chk_stock_movements_external_key_kind CHECK (
    external_key_kind IS NULL OR external_key_kind IN ('native_movement_id', 'composite_fingerprint')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_source_ext
  ON stock_movements (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_erp_doc_item
  ON stock_movements (document_type, document_id, document_item_id, movement_type)
  WHERE source = 'erp' AND document_item_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_chrono
  ON stock_movements (product_id, warehouse_id, occurred_at ASC, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_document
  ON stock_movements (document_type, document_id);

CREATE INDEX IF NOT EXISTS idx_stock_movements_occurred_type
  ON stock_movements (occurred_at DESC, movement_type);

CREATE TABLE IF NOT EXISTS stock_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_number TEXT NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  adjustment_kind TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  occurred_at TIMESTAMPTZ NOT NULL,
  posted_at TIMESTAMPTZ,
  source TEXT NOT NULL,
  external_id TEXT,
  raw_payload_id UUID REFERENCES cloudshop_raw_records(id),
  created_by_user_id UUID REFERENCES users(id),
  posted_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_stock_adjustments_kind CHECK (
    adjustment_kind IN ('write_off', 'surplus', 'correction', 'cloudshop_change')
  ),
  CONSTRAINT chk_stock_adjustments_status CHECK (status IN ('draft', 'pending_review', 'posted', 'cancelled')),
  CONSTRAINT chk_stock_adjustments_source CHECK (source IN ('cloudshop', 'erp'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_adjustments_source_ext
  ON stock_adjustments (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_adjustments_warehouse_occurred
  ON stock_adjustments (warehouse_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS stock_adjustment_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  adjustment_id UUID NOT NULL REFERENCES stock_adjustments(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  qty_delta NUMERIC(14, 3) NOT NULL,
  unit_cost NUMERIC(14, 2),
  note TEXT
);

CREATE INDEX IF NOT EXISTS idx_stock_adjustment_items_adjustment
  ON stock_adjustment_items (adjustment_id);

CREATE INDEX IF NOT EXISTS idx_stock_adjustment_items_product
  ON stock_adjustment_items (product_id);

CREATE TABLE IF NOT EXISTS inventory_discrepancies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stream TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  expected_qty NUMERIC(14, 3) NOT NULL,
  actual_qty NUMERIC(14, 3) NOT NULL,
  deficit_qty NUMERIC(14, 3) NOT NULL,
  related_movement_id UUID REFERENCES stock_movements(id),
  related_order_id UUID,
  related_reservation_id UUID,
  probable_cause TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  assigned_user_id UUID REFERENCES users(id),
  resolution_note TEXT,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  CONSTRAINT chk_inventory_discrepancies_stream CHECK (
    stream IN ('reservation_conflict', 'ledger_reconciliation', 'inventory_audit')
  ),
  CONSTRAINT chk_inventory_discrepancies_severity CHECK (severity IN ('critical', 'warning', 'info')),
  CONSTRAINT chk_inventory_discrepancies_status CHECK (
    status IN ('open', 'in_review', 'resolved', 'ignored')
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_discrepancies_stream_status
  ON inventory_discrepancies (stream, status, detected_at DESC);

CREATE INDEX IF NOT EXISTS idx_inventory_discrepancies_open_product
  ON inventory_discrepancies (product_id, warehouse_id)
  WHERE status IN ('open', 'in_review');

-- ============================================================================
-- 8. CONTOUR К: MEDIA & FILES (3 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS media_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256 CHAR(64) NOT NULL UNIQUE,
  storage_driver TEXT NOT NULL,
  bucket TEXT,
  object_key TEXT NOT NULL UNIQUE,
  public_url TEXT,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  original_filename TEXT,
  uploaded_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_media_files_driver CHECK (storage_driver IN ('local', 's3')),
  CONSTRAINT chk_media_files_size_positive CHECK (size_bytes > 0)
);

CREATE TABLE IF NOT EXISTS product_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  media_file_id UUID REFERENCES media_files(id) ON DELETE RESTRICT,
  source TEXT NOT NULL,
  source_url TEXT,
  mirror_status TEXT NOT NULL DEFAULT 'pending',
  mirror_attempts SMALLINT NOT NULL DEFAULT 0,
  mirror_error TEXT,
  last_checked_at TIMESTAMPTZ,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_images_source CHECK (source IN ('cloudshop', 'erp')),
  CONSTRAINT chk_product_images_mirror_status CHECK (
    mirror_status IN ('pending', 'synced', 'failed', 'local_only')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_images_product_source_url
  ON product_images (product_id, source_url)
  WHERE source_url IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_product_images_product_sort
  ON product_images (product_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_product_images_mirror_queue
  ON product_images (mirror_status, last_checked_at)
  WHERE mirror_status IN ('pending', 'failed');

CREATE TABLE IF NOT EXISTS document_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  media_file_id UUID NOT NULL REFERENCES media_files(id) ON DELETE RESTRICT,
  attachment_kind TEXT,
  uploaded_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_document_attachments_entity_type CHECK (
    entity_type IN (
      'purchase_receipt',
      'purchase_order',
      'sale',
      'return',
      'stock_adjustment',
      'payment',
      'supplier',
      'online_order'
    )
  ),
  CONSTRAINT chk_document_attachments_kind CHECK (
    attachment_kind IS NULL OR attachment_kind IN ('invoice_scan', 'contract', 'photo', 'other')
  )
);

CREATE INDEX IF NOT EXISTS idx_document_attachments_entity
  ON document_attachments (entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_document_attachments_media
  ON document_attachments (media_file_id);

-- ============================================================================
-- 9. CONTOUR Л: ANALYTICS & INTERNAL NOTES (3 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS analytics_calc_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  metric_family TEXT NOT NULL,
  formula_version TEXT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  store_timezone TEXT NOT NULL,
  source_tables JSONB NOT NULL,
  history_days_available INTEGER NOT NULL DEFAULT 0,
  completeness_pct NUMERIC(5, 2),
  reliability_status TEXT NOT NULL,
  missing_cost_rows_count INTEGER NOT NULL DEFAULT 0,
  open_discrepancies_count INTEGER NOT NULL DEFAULT 0,
  limitations_note TEXT,
  status TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  CONSTRAINT chk_analytics_calc_runs_family CHECK (
    metric_family IN (
      'daily_sales',
      'abc_xyz',
      'stock_forecast',
      'seasonality',
      'demand_dynamics',
      'customer_metrics',
      'product_relations'
    )
  ),
  CONSTRAINT chk_analytics_calc_runs_reliability CHECK (
    reliability_status IN ('reliable', 'partial_history', 'insufficient_data')
  ),
  CONSTRAINT chk_analytics_calc_runs_status CHECK (status IN ('running', 'completed', 'failed'))
);

CREATE INDEX IF NOT EXISTS idx_analytics_calc_runs_family_started
  ON analytics_calc_runs (metric_family, started_at DESC);

CREATE TABLE IF NOT EXISTS analytics_daily_product_metrics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  metric_date DATE NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  qty_sold NUMERIC(14, 3) NOT NULL DEFAULT 0,
  revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  discounts NUMERIC(14, 2) NOT NULL DEFAULT 0,
  cogs NUMERIC(14, 2),
  gross_profit NUMERIC(14, 2),
  qty_returned NUMERIC(14, 3) NOT NULL DEFAULT 0,
  end_of_day_stock NUMERIC(14, 3),
  cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  calc_run_id UUID NOT NULL REFERENCES analytics_calc_runs(id),
  CONSTRAINT uq_analytics_daily_product_metrics_key UNIQUE (metric_date, warehouse_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_analytics_daily_product_metrics_warehouse_date
  ON analytics_daily_product_metrics (warehouse_id, metric_date DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_daily_product_metrics_product_date
  ON analytics_daily_product_metrics (product_id, metric_date DESC);

CREATE TABLE IF NOT EXISTS internal_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  author_user_id UUID NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_internal_notes_entity
  ON internal_notes (entity_type, entity_id, created_at DESC);

-- ============================================================================
-- 10. UNIFIED DOCUMENTS REGISTRY VIEW (Stage 1)
-- ============================================================================

CREATE OR REPLACE VIEW v_documents_registry AS
SELECT
  'purchase_receipt'::text AS doc_type,
  pr.id AS doc_id,
  pr.receipt_number AS doc_number,
  pr.received_at AS doc_date,
  pr.status AS status,
  pr.warehouse_id AS warehouse_id,
  CASE WHEN pr.supplier_id IS NOT NULL THEN 'supplier'::text ELSE NULL::text END AS counterparty_type,
  pr.supplier_id AS counterparty_id,
  pr.total_amount AS total_amount,
  pr.source AS source,
  pr.created_by_user_id AS created_by_user_id
FROM purchase_receipts pr
UNION ALL
SELECT
  'sale'::text AS doc_type,
  s.id AS doc_id,
  s.sale_number AS doc_number,
  s.sold_at AS doc_date,
  s.status AS status,
  s.warehouse_id AS warehouse_id,
  CASE WHEN s.customer_id IS NOT NULL THEN 'customer'::text ELSE NULL::text END AS counterparty_type,
  s.customer_id AS counterparty_id,
  s.total_amount AS total_amount,
  s.source AS source,
  s.actor_user_id AS created_by_user_id
FROM sales s
UNION ALL
SELECT
  'return'::text AS doc_type,
  r.id AS doc_id,
  r.return_number AS doc_number,
  r.returned_at AS doc_date,
  r.status AS status,
  r.warehouse_id AS warehouse_id,
  CASE
    WHEN r.return_type = 'customer_return' AND r.customer_id IS NOT NULL THEN 'customer'::text
    WHEN r.return_type = 'supplier_return' AND r.supplier_id IS NOT NULL THEN 'supplier'::text
    ELSE NULL::text
  END AS counterparty_type,
  CASE
    WHEN r.return_type = 'customer_return' THEN r.customer_id
    WHEN r.return_type = 'supplier_return' THEN r.supplier_id
    ELSE NULL::uuid
  END AS counterparty_id,
  r.total_amount AS total_amount,
  r.source AS source,
  r.created_by_user_id AS created_by_user_id
FROM returns r
UNION ALL
SELECT
  'stock_adjustment'::text AS doc_type,
  sa.id AS doc_id,
  sa.document_number AS doc_number,
  sa.occurred_at AS doc_date,
  sa.status AS status,
  sa.warehouse_id AS warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  NULL::numeric(14, 2) AS total_amount,
  sa.source AS source,
  sa.created_by_user_id AS created_by_user_id
FROM stock_adjustments sa;
