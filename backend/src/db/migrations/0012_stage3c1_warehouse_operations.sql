-- ============================================================================
-- GNSL CLOUD — Migration 0012: Stage 3C.1 Operational Warehouse ERP Contour
-- Strictly additive & idempotent PostgreSQL migration:
--   1. warehouses: pre-cutover test tagging for safe ERP tests.
--   2. purchase_receipts / purchase_receipt_items: operational metadata,
--      idempotency_key, copy linkage, and explicit unknown cost (NULL, never 0).
--   3. stock_adjustments / stock_adjustment_items: operational metadata,
--      idempotency_key, negative-stock confirmation (BR-022), expected/target qty.
--   4. inventory_cost_layers / inventory_cost_allocations: allow NULL unit_cost
--      for cost_source = 'unknown' (never fabricate 0.00), and support multi-layer
--      transfer lineage (source_cost_layer_id, source_allocation_id).
--   5. stock_transfers & stock_transfer_items: inter-warehouse transfers.
--   6. inventory_counts & inventory_count_items: physical inventory counts with
--      explicit stock_unknown vs 0 separation.
--   7. inventory_discrepancies: related_document linkage & pre-cutover tagging.
--   8. document_attachments: extend entity_type for stock_transfer & inventory_count.
--   9. v_documents_registry: include stock_transfers & inventory_counts.
-- Zero modifications to existing historical source = 'cloudshop' rows.
-- ============================================================================

-- 1. warehouses: pre-cutover test tagging
ALTER TABLE warehouses
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE warehouses
  DROP CONSTRAINT IF EXISTS chk_warehouses_pre_cutover_erp_only,
  ADD CONSTRAINT chk_warehouses_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

CREATE INDEX IF NOT EXISTS idx_warehouses_pre_cutover_test
  ON warehouses (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- 2. purchase_receipts & purchase_receipt_items: operational metadata & unknown cost
ALTER TABLE purchase_receipts
  ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'RUB',
  ADD COLUMN IF NOT EXISTS reason TEXT,
  ADD COLUMN IF NOT EXISTS external_reference TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS copied_from_id UUID REFERENCES purchase_receipts(id),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_receipts_idempotency_key
  ON purchase_receipts (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE purchase_receipt_items
  ALTER COLUMN unit_price DROP NOT NULL,
  ALTER COLUMN line_total DROP NOT NULL;

ALTER TABLE purchase_receipt_items
  ADD COLUMN IF NOT EXISTS cost_source TEXT NOT NULL DEFAULT 'purchase_doc',
  ADD COLUMN IF NOT EXISTS note TEXT;

ALTER TABLE purchase_receipt_items
  DROP CONSTRAINT IF EXISTS chk_purchase_receipt_items_unit_price,
  ADD CONSTRAINT chk_purchase_receipt_items_unit_price CHECK (
    unit_price IS NULL OR unit_price >= 0
  );

ALTER TABLE purchase_receipt_items
  DROP CONSTRAINT IF EXISTS chk_purchase_receipt_items_cost_source,
  ADD CONSTRAINT chk_purchase_receipt_items_cost_source CHECK (
    cost_source IN ('purchase_doc', 'estimated', 'unknown')
  );

ALTER TABLE purchase_receipt_items
  DROP CONSTRAINT IF EXISTS chk_purchase_receipt_items_cost_consistency,
  ADD CONSTRAINT chk_purchase_receipt_items_cost_consistency CHECK (
    (cost_source = 'unknown' AND unit_price IS NULL AND line_total IS NULL)
    OR (cost_source <> 'unknown' AND unit_price IS NOT NULL AND unit_price >= 0)
  );

-- 3. stock_adjustments & stock_adjustment_items: operational metadata & BR-022
ALTER TABLE stock_adjustments
  ADD COLUMN IF NOT EXISTS note TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS copied_from_id UUID REFERENCES stock_adjustments(id),
  ADD COLUMN IF NOT EXISTS negative_stock_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS negative_stock_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS negative_stock_confirmed_by_user_id UUID REFERENCES users(id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_adjustments_idempotency_key
  ON stock_adjustments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE stock_adjustment_items
  ADD COLUMN IF NOT EXISTS expected_qty NUMERIC(14, 3),
  ADD COLUMN IF NOT EXISTS target_qty NUMERIC(14, 3),
  ADD COLUMN IF NOT EXISTS cost_source TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS total_cost NUMERIC(14, 2);

ALTER TABLE stock_adjustment_items
  DROP CONSTRAINT IF EXISTS chk_stock_adjustment_items_cost_source,
  ADD CONSTRAINT chk_stock_adjustment_items_cost_source CHECK (
    cost_source IN ('purchase_doc', 'erp_calculated', 'estimated', 'unknown')
  );

ALTER TABLE stock_adjustment_items
  DROP CONSTRAINT IF EXISTS chk_stock_adjustment_items_unit_cost_nonneg,
  ADD CONSTRAINT chk_stock_adjustment_items_unit_cost_nonneg CHECK (
    unit_cost IS NULL OR unit_cost >= 0
  );

ALTER TABLE stock_adjustment_items
  DROP CONSTRAINT IF EXISTS chk_stock_adjustment_items_total_cost_nonneg,
  ADD CONSTRAINT chk_stock_adjustment_items_total_cost_nonneg CHECK (
    total_cost IS NULL OR total_cost >= 0
  );

-- 4. FIFO tables: honest NULL unknown cost + multi-layer transfer lineage
ALTER TABLE inventory_cost_layers
  ALTER COLUMN unit_cost DROP NOT NULL;

ALTER TABLE inventory_cost_layers
  ADD COLUMN IF NOT EXISTS source_cost_layer_id UUID REFERENCES inventory_cost_layers(id),
  ADD COLUMN IF NOT EXISTS source_allocation_id UUID REFERENCES inventory_cost_allocations(id);

ALTER TABLE inventory_cost_layers
  DROP CONSTRAINT IF EXISTS chk_inventory_cost_layers_unit_cost_nonneg,
  ADD CONSTRAINT chk_inventory_cost_layers_unit_cost_nonneg CHECK (
    unit_cost IS NULL OR unit_cost >= 0
  );

ALTER TABLE inventory_cost_layers
  DROP CONSTRAINT IF EXISTS chk_inventory_cost_layers_unknown_cost_consistency,
  ADD CONSTRAINT chk_inventory_cost_layers_unknown_cost_consistency CHECK (
    (unit_cost IS NULL AND cost_source = 'unknown')
    OR (unit_cost IS NOT NULL AND unit_cost >= 0)
  );

DROP INDEX IF EXISTS uq_inventory_cost_layers_source_movement;

CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_cost_layers_source_movement_single
  ON inventory_cost_layers (source_movement_id)
  WHERE source_allocation_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_cost_layers_source_movement_alloc
  ON inventory_cost_layers (source_movement_id, source_allocation_id)
  WHERE source_allocation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_source_layer
  ON inventory_cost_layers (source_cost_layer_id)
  WHERE source_cost_layer_id IS NOT NULL;

ALTER TABLE inventory_cost_allocations
  ALTER COLUMN unit_cost DROP NOT NULL,
  ALTER COLUMN total_cost DROP NOT NULL;

ALTER TABLE inventory_cost_allocations
  DROP CONSTRAINT IF EXISTS chk_inventory_cost_allocations_cost_nonneg,
  ADD CONSTRAINT chk_inventory_cost_allocations_cost_nonneg CHECK (
    (unit_cost IS NULL OR unit_cost >= 0)
    AND (total_cost IS NULL OR total_cost >= 0)
  );

-- 5. stock_transfers & stock_transfer_items
CREATE TABLE IF NOT EXISTS stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_number TEXT NOT NULL,
  from_warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  to_warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL DEFAULT 'draft',
  transferred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_at TIMESTAMPTZ,
  posted_by_user_id UUID REFERENCES users(id),
  cancelled_at TIMESTAMPTZ,
  cancelled_by_user_id UUID REFERENCES users(id),
  cancel_reason TEXT,
  reason TEXT,
  note TEXT,
  total_cost NUMERIC(14, 2),
  cost_completeness TEXT NOT NULL DEFAULT 'missing',
  idempotency_key TEXT,
  copied_from_id UUID REFERENCES stock_transfers(id),
  negative_stock_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  negative_stock_confirmed_at TIMESTAMPTZ,
  negative_stock_confirmed_by_user_id UUID REFERENCES users(id),
  source TEXT NOT NULL DEFAULT 'erp',
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_stock_transfers_diff_warehouses CHECK (from_warehouse_id <> to_warehouse_id),
  CONSTRAINT chk_stock_transfers_status CHECK (status IN ('draft', 'pending_review', 'posted', 'cancelled')),
  CONSTRAINT chk_stock_transfers_cost_completeness CHECK (cost_completeness IN ('complete', 'partial', 'missing')),
  CONSTRAINT chk_stock_transfers_total_cost_nonneg CHECK (total_cost IS NULL OR total_cost >= 0),
  CONSTRAINT chk_stock_transfers_source CHECK (source = 'erp'),
  CONSTRAINT chk_stock_transfers_cancelled_consistency CHECK (
    (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  ),
  CONSTRAINT chk_stock_transfers_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_transfers_idempotency_key
  ON stock_transfers (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_transfers_from_date
  ON stock_transfers (from_warehouse_id, transferred_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_to_date
  ON stock_transfers (to_warehouse_id, transferred_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_status_date
  ON stock_transfers (status, transferred_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_pre_cutover_test
  ON stock_transfers (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id UUID NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  qty NUMERIC(14, 3) NOT NULL,
  unit_cost NUMERIC(14, 2),
  total_cost NUMERIC(14, 2),
  cost_completeness TEXT NOT NULL DEFAULT 'missing',
  note TEXT,
  CONSTRAINT uq_stock_transfer_items_transfer_product UNIQUE (transfer_id, product_id),
  CONSTRAINT chk_stock_transfer_items_qty_pos CHECK (qty > 0),
  CONSTRAINT chk_stock_transfer_items_unit_cost_nonneg CHECK (unit_cost IS NULL OR unit_cost >= 0),
  CONSTRAINT chk_stock_transfer_items_total_cost_nonneg CHECK (total_cost IS NULL OR total_cost >= 0),
  CONSTRAINT chk_stock_transfer_items_cost_completeness CHECK (cost_completeness IN ('complete', 'partial', 'missing'))
);

CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer
  ON stock_transfer_items (transfer_id);

CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_product
  ON stock_transfer_items (product_id);

-- 6. inventory_counts & inventory_count_items
CREATE TABLE IF NOT EXISTS inventory_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_number TEXT NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL DEFAULT 'draft',
  counted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_at TIMESTAMPTZ,
  posted_by_user_id UUID REFERENCES users(id),
  cancelled_at TIMESTAMPTZ,
  cancelled_by_user_id UUID REFERENCES users(id),
  cancel_reason TEXT,
  reason TEXT,
  note TEXT,
  idempotency_key TEXT,
  copied_from_id UUID REFERENCES inventory_counts(id),
  negative_stock_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  negative_stock_confirmed_at TIMESTAMPTZ,
  negative_stock_confirmed_by_user_id UUID REFERENCES users(id),
  source TEXT NOT NULL DEFAULT 'erp',
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_inventory_counts_status CHECK (status IN ('draft', 'pending_review', 'posted', 'cancelled')),
  CONSTRAINT chk_inventory_counts_source CHECK (source = 'erp'),
  CONSTRAINT chk_inventory_counts_cancelled_consistency CHECK (
    (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  ),
  CONSTRAINT chk_inventory_counts_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_counts_idempotency_key
  ON inventory_counts (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_counts_warehouse_date
  ON inventory_counts (warehouse_id, counted_at DESC);

CREATE INDEX IF NOT EXISTS idx_inventory_counts_status_date
  ON inventory_counts (status, counted_at DESC);

CREATE INDEX IF NOT EXISTS idx_inventory_counts_pre_cutover_test
  ON inventory_counts (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

CREATE TABLE IF NOT EXISTS inventory_count_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id UUID NOT NULL REFERENCES inventory_counts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  expected_qty NUMERIC(14, 3),
  expected_is_unknown BOOLEAN NOT NULL DEFAULT FALSE,
  counted_qty NUMERIC(14, 3),
  diff_qty NUMERIC(14, 3),
  unit_cost NUMERIC(14, 2),
  cost_source TEXT NOT NULL DEFAULT 'unknown',
  total_cost NUMERIC(14, 2),
  note TEXT,
  CONSTRAINT uq_inventory_count_items_count_product UNIQUE (count_id, product_id),
  CONSTRAINT chk_inventory_count_items_counted_nonneg CHECK (counted_qty IS NULL OR counted_qty >= 0),
  CONSTRAINT chk_inventory_count_items_expected_unknown CHECK (
    (expected_is_unknown = TRUE AND expected_qty IS NULL)
    OR (expected_is_unknown = FALSE)
  ),
  CONSTRAINT chk_inventory_count_items_cost_source CHECK (
    cost_source IN ('purchase_doc', 'erp_calculated', 'estimated', 'unknown')
  ),
  CONSTRAINT chk_inventory_count_items_unit_cost_nonneg CHECK (unit_cost IS NULL OR unit_cost >= 0),
  CONSTRAINT chk_inventory_count_items_total_cost_nonneg CHECK (total_cost IS NULL OR total_cost >= 0)
);

CREATE INDEX IF NOT EXISTS idx_inventory_count_items_count
  ON inventory_count_items (count_id);

CREATE INDEX IF NOT EXISTS idx_inventory_count_items_product
  ON inventory_count_items (product_id);

-- 7. inventory_discrepancies: document linkage & pre-cutover tagging
ALTER TABLE inventory_discrepancies
  ADD COLUMN IF NOT EXISTS related_document_type TEXT,
  ADD COLUMN IF NOT EXISTS related_document_id UUID,
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE inventory_discrepancies
  DROP CONSTRAINT IF EXISTS chk_inventory_discrepancies_related_doc_type,
  ADD CONSTRAINT chk_inventory_discrepancies_related_doc_type CHECK (
    related_document_type IS NULL
    OR related_document_type IN ('purchase_receipt', 'stock_adjustment', 'stock_transfer', 'inventory_count', 'sale', 'return')
  );

CREATE INDEX IF NOT EXISTS idx_inventory_discrepancies_related_doc
  ON inventory_discrepancies (related_document_type, related_document_id)
  WHERE related_document_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_discrepancies_pre_cutover_test
  ON inventory_discrepancies (id)
  WHERE is_pre_cutover_test = TRUE;

-- 8. document_attachments: extend entity_type
ALTER TABLE document_attachments
  DROP CONSTRAINT IF EXISTS chk_document_attachments_entity_type,
  ADD CONSTRAINT chk_document_attachments_entity_type CHECK (
    entity_type IN (
      'purchase_receipt',
      'purchase_order',
      'sale',
      'return',
      'stock_adjustment',
      'stock_transfer',
      'inventory_count',
      'payment',
      'supplier',
      'online_order'
    )
  );

-- 9. v_documents_registry: add stock_transfers & inventory_counts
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
FROM stock_adjustments sa
UNION ALL
SELECT
  'stock_transfer'::text AS doc_type,
  st.id AS doc_id,
  st.document_number AS doc_number,
  st.transferred_at AS doc_date,
  st.status AS status,
  st.from_warehouse_id AS warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  st.total_cost AS total_amount,
  st.source AS source,
  st.created_by_user_id AS created_by_user_id
FROM stock_transfers st
UNION ALL
SELECT
  'inventory_count'::text AS doc_type,
  ic.id AS doc_id,
  ic.document_number AS doc_number,
  ic.counted_at AS doc_date,
  ic.status AS status,
  ic.warehouse_id AS warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  NULL::numeric(14, 2) AS total_amount,
  ic.source AS source,
  ic.created_by_user_id AS created_by_user_id
FROM inventory_counts ic;
