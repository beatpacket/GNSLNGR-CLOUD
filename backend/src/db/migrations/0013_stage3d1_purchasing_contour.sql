-- Stage 3D.1 — Full Purchasing Contour ERP (Suppliers, Purchase Orders, Purchase Receipts, FIFO Additional Expenses)
-- Additive, idempotent migration on live Neon PostgreSQL 18.7.
-- Preserves all historical CloudShop records (`source = 'cloudshop'`).

-- ============================================================================
-- 1. Extend `suppliers` with operational purchasing fields & archive support
-- ============================================================================

ALTER TABLE suppliers
  ADD COLUMN IF NOT EXISTS address TEXT NULL,
  ADD COLUMN IF NOT EXISTS payment_terms TEXT NULL,
  ADD COLUMN IF NOT EXISTS default_lead_time_days INTEGER NULL,
  ADD COLUMN IF NOT EXISTS min_order_amount NUMERIC(14,2) NULL,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_suppliers_default_lead_time_days'
  ) THEN
    ALTER TABLE suppliers
      ADD CONSTRAINT chk_suppliers_default_lead_time_days
      CHECK (default_lead_time_days IS NULL OR (default_lead_time_days >= 0 AND default_lead_time_days <= 365));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_suppliers_min_order_amount'
  ) THEN
    ALTER TABLE suppliers
      ADD CONSTRAINT chk_suppliers_min_order_amount
      CHECK (min_order_amount IS NULL OR min_order_amount >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_suppliers_pre_cutover_erp_only'
  ) THEN
    ALTER TABLE suppliers
      ADD CONSTRAINT chk_suppliers_pre_cutover_erp_only
      CHECK (NOT is_pre_cutover_test OR source = 'erp');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_suppliers_active_name
  ON suppliers (is_active, name);

-- ============================================================================
-- 2. Create `product_suppliers` (Product <-> Supplier catalog & terms)
-- ============================================================================

CREATE TABLE IF NOT EXISTS product_suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  supplier_sku TEXT NULL,
  last_purchase_price NUMERIC(14,2) NULL CHECK (last_purchase_price IS NULL OR last_purchase_price >= 0),
  last_purchase_at TIMESTAMPTZ NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  lead_time_days INTEGER NULL CHECK (lead_time_days IS NULL OR (lead_time_days >= 0 AND lead_time_days <= 365)),
  moq NUMERIC(14,3) NULL CHECK (moq IS NULL OR moq > 0),
  pack_multiple NUMERIC(14,3) NULL CHECK (pack_multiple IS NULL OR pack_multiple > 0),
  is_preferred BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT NULL,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_product_suppliers_product_supplier UNIQUE (product_id, supplier_id)
);

CREATE INDEX IF NOT EXISTS idx_product_suppliers_supplier_id
  ON product_suppliers (supplier_id);

CREATE INDEX IF NOT EXISTS idx_product_suppliers_product_id
  ON product_suppliers (product_id);

-- ============================================================================
-- 3. Create `purchase_orders` & `purchase_order_items`
-- ============================================================================

CREATE TABLE IF NOT EXISTS purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL UNIQUE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'open', 'partial', 'completed', 'closed_short', 'cancelled')),
  order_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  expected_delivery_at TIMESTAMPTZ NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  comment TEXT NULL,
  opened_at TIMESTAMPTZ NULL,
  opened_by_user_id UUID NULL REFERENCES users(id),
  closed_at TIMESTAMPTZ NULL,
  closed_by_user_id UUID NULL REFERENCES users(id),
  close_short_reason TEXT NULL,
  cancelled_at TIMESTAMPTZ NULL,
  cancelled_by_user_id UUID NULL REFERENCES users(id),
  cancel_reason TEXT NULL,
  copied_from_id UUID NULL REFERENCES purchase_orders(id),
  idempotency_key TEXT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'erp' CHECK (source IN ('erp')),
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_purchase_orders_cancelled_consistency
    CHECK (
      (status = 'cancelled' AND cancelled_at IS NOT NULL)
      OR (status <> 'cancelled' AND cancelled_at IS NULL)
    ),
  CONSTRAINT chk_purchase_orders_closed_short_consistency
    CHECK (
      (status = 'closed_short' AND closed_at IS NOT NULL)
      OR (status <> 'closed_short')
    )
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier_date
  ON purchase_orders (supplier_id, order_date DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_status_date
  ON purchase_orders (status, order_date DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_warehouse_id
  ON purchase_orders (warehouse_id);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  ordered_qty NUMERIC(14,3) NOT NULL CHECK (ordered_qty > 0),
  received_qty NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  line_total NUMERIC(14,2) NOT NULL CHECK (line_total >= 0),
  supplier_sku TEXT NULL,
  note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_purchase_order_items_order_id
  ON purchase_order_items (order_id);

CREATE INDEX IF NOT EXISTS idx_purchase_order_items_product_id
  ON purchase_order_items (product_id);

-- ============================================================================
-- 4. Create `purchase_receipt_expenses` (Additional expenses included in FIFO)
-- ============================================================================

CREATE TABLE IF NOT EXISTS purchase_receipt_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id UUID NOT NULL REFERENCES purchase_receipts(id) ON DELETE CASCADE,
  expense_type TEXT NOT NULL
    CHECK (expense_type IN ('delivery', 'transport', 'packaging', 'customs', 'other')),
  description TEXT NULL,
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  counterparty_type TEXT NOT NULL DEFAULT 'goods_supplier'
    CHECK (counterparty_type IN ('goods_supplier', 'separate_carrier', 'other')),
  carrier_supplier_id UUID NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  carrier_name TEXT NULL,
  include_in_supplier_payable BOOLEAN NOT NULL DEFAULT TRUE,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_purchase_receipt_expenses_carrier_payable
    CHECK (
      counterparty_type = 'goods_supplier' OR include_in_supplier_payable = FALSE
    )
);

CREATE INDEX IF NOT EXISTS idx_purchase_receipt_expenses_receipt_id
  ON purchase_receipt_expenses (receipt_id);

-- ============================================================================
-- 5. Extend `purchase_receipts` & `purchase_receipt_items`
-- ============================================================================

ALTER TABLE purchase_receipts
  ADD COLUMN IF NOT EXISTS invoice_number TEXT NULL,
  ADD COLUMN IF NOT EXISTS invoice_date DATE NULL,
  ADD COLUMN IF NOT EXISTS expense_allocation_method TEXT NOT NULL DEFAULT 'by_value',
  ADD COLUMN IF NOT EXISTS supplier_payable_amount NUMERIC(14,2) NULL,
  ADD COLUMN IF NOT EXISTS over_delivery_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS over_delivery_confirmed_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS over_delivery_confirmed_by_user_id UUID NULL REFERENCES users(id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_purchase_receipts_purchase_order_id'
  ) THEN
    ALTER TABLE purchase_receipts
      ADD CONSTRAINT fk_purchase_receipts_purchase_order_id
      FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_purchase_receipts_expense_allocation_method'
  ) THEN
    ALTER TABLE purchase_receipts
      ADD CONSTRAINT chk_purchase_receipts_expense_allocation_method
      CHECK (expense_allocation_method IN ('by_value', 'by_quantity', 'manual'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_purchase_receipts_supplier_payable_amount'
  ) THEN
    ALTER TABLE purchase_receipts
      ADD CONSTRAINT chk_purchase_receipts_supplier_payable_amount
      CHECK (supplier_payable_amount IS NULL OR supplier_payable_amount >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_purchase_receipts_purchase_order_id
  ON purchase_receipts (purchase_order_id)
  WHERE purchase_order_id IS NOT NULL;

ALTER TABLE purchase_receipt_items
  ADD COLUMN IF NOT EXISTS ordered_qty_snapshot NUMERIC(14,3) NULL,
  ADD COLUMN IF NOT EXISTS allocated_extra_unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS landed_unit_cost NUMERIC(14,2) NULL,
  ADD COLUMN IF NOT EXISTS landed_line_total NUMERIC(14,2) NULL,
  ADD COLUMN IF NOT EXISTS is_extra_to_order BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS over_delivery_qty NUMERIC(14,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discrepancy_note TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_purchase_receipt_items_purchase_order_item_id'
  ) THEN
    ALTER TABLE purchase_receipt_items
      ADD CONSTRAINT fk_purchase_receipt_items_purchase_order_item_id
      FOREIGN KEY (purchase_order_item_id) REFERENCES purchase_order_items(id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_purchase_receipt_items_extra_unit_cost'
  ) THEN
    ALTER TABLE purchase_receipt_items
      ADD CONSTRAINT chk_purchase_receipt_items_extra_unit_cost
      CHECK (allocated_extra_unit_cost >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_purchase_receipt_items_landed_unit_cost'
  ) THEN
    ALTER TABLE purchase_receipt_items
      ADD CONSTRAINT chk_purchase_receipt_items_landed_unit_cost
      CHECK (landed_unit_cost IS NULL OR landed_unit_cost >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_purchase_receipt_items_landed_line_total'
  ) THEN
    ALTER TABLE purchase_receipt_items
      ADD CONSTRAINT chk_purchase_receipt_items_landed_line_total
      CHECK (landed_line_total IS NULL OR landed_line_total >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_purchase_receipt_items_over_delivery_qty'
  ) THEN
    ALTER TABLE purchase_receipt_items
      ADD CONSTRAINT chk_purchase_receipt_items_over_delivery_qty
      CHECK (over_delivery_qty >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_purchase_receipt_items_po_item_id
  ON purchase_receipt_items (purchase_order_item_id)
  WHERE purchase_order_item_id IS NOT NULL;

-- ============================================================================
-- 6. Extend `inventory_cost_layers` (separate base & extra cost tracking)
--    and `product_price_history` (pre-cutover test tagging)
-- ============================================================================

ALTER TABLE inventory_cost_layers
  ADD COLUMN IF NOT EXISTS base_unit_cost NUMERIC(14,2) NULL,
  ADD COLUMN IF NOT EXISTS extra_unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_cost_layers_base_unit_cost'
  ) THEN
    ALTER TABLE inventory_cost_layers
      ADD CONSTRAINT chk_inventory_cost_layers_base_unit_cost
      CHECK (base_unit_cost IS NULL OR base_unit_cost >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_cost_layers_extra_unit_cost'
  ) THEN
    ALTER TABLE inventory_cost_layers
      ADD CONSTRAINT chk_inventory_cost_layers_extra_unit_cost
      CHECK (extra_unit_cost >= 0);
  END IF;
END $$;

ALTER TABLE product_price_history
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_product_price_history_purchase_lookup
  ON product_price_history (product_id, price_type, effective_from DESC);

-- Ensure `purchase_order` sequence row exists
INSERT INTO document_sequences (doc_type, prefix, last_number, updated_at)
VALUES ('purchase_order', 'PO', 0, now())
ON CONFLICT (doc_type) DO NOTHING;

-- ============================================================================
-- 7. Update `v_documents_registry` to include `purchase_order`
-- ============================================================================

CREATE OR REPLACE VIEW v_documents_registry AS
SELECT
  'purchase_receipt'::text AS doc_type,
  pr.id AS doc_id,
  pr.receipt_number AS doc_number,
  pr.received_at AS doc_date,
  pr.status,
  pr.warehouse_id,
  CASE
    WHEN pr.supplier_id IS NOT NULL THEN 'supplier'::text
    ELSE NULL::text
  END AS counterparty_type,
  pr.supplier_id AS counterparty_id,
  pr.total_amount,
  pr.source,
  pr.created_by_user_id
FROM purchase_receipts pr
UNION ALL
SELECT
  'purchase_order'::text AS doc_type,
  po.id AS doc_id,
  po.order_number AS doc_number,
  po.order_date AS doc_date,
  po.status,
  po.warehouse_id,
  'supplier'::text AS counterparty_type,
  po.supplier_id AS counterparty_id,
  po.total_amount,
  po.source,
  po.created_by_user_id
FROM purchase_orders po
UNION ALL
SELECT
  'sale'::text AS doc_type,
  s.id AS doc_id,
  s.sale_number AS doc_number,
  s.sold_at AS doc_date,
  s.status,
  s.warehouse_id,
  CASE
    WHEN s.customer_id IS NOT NULL THEN 'customer'::text
    ELSE NULL::text
  END AS counterparty_type,
  s.customer_id AS counterparty_id,
  s.total_amount,
  s.source,
  s.actor_user_id AS created_by_user_id
FROM sales s
UNION ALL
SELECT
  'return'::text AS doc_type,
  r.id AS doc_id,
  r.return_number AS doc_number,
  r.returned_at AS doc_date,
  r.status,
  r.warehouse_id,
  CASE
    WHEN r.return_type = 'customer_return'::text AND r.customer_id IS NOT NULL THEN 'customer'::text
    WHEN r.return_type = 'supplier_return'::text AND r.supplier_id IS NOT NULL THEN 'supplier'::text
    ELSE NULL::text
  END AS counterparty_type,
  CASE
    WHEN r.return_type = 'customer_return'::text THEN r.customer_id
    WHEN r.return_type = 'supplier_return'::text THEN r.supplier_id
    ELSE NULL::uuid
  END AS counterparty_id,
  r.total_amount,
  r.source,
  r.created_by_user_id
FROM returns r
UNION ALL
SELECT
  'stock_adjustment'::text AS doc_type,
  sa.id AS doc_id,
  sa.document_number AS doc_number,
  sa.occurred_at AS doc_date,
  sa.status,
  sa.warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  NULL::numeric(14,2) AS total_amount,
  sa.source,
  sa.created_by_user_id
FROM stock_adjustments sa
UNION ALL
SELECT
  'stock_transfer'::text AS doc_type,
  st.id AS doc_id,
  st.document_number AS doc_number,
  st.transferred_at AS doc_date,
  st.status,
  st.from_warehouse_id AS warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  st.total_cost AS total_amount,
  st.source,
  st.created_by_user_id
FROM stock_transfers st
UNION ALL
SELECT
  'inventory_count'::text AS doc_type,
  ic.id AS doc_id,
  ic.document_number AS doc_number,
  ic.counted_at AS doc_date,
  ic.status,
  ic.warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  NULL::numeric(14,2) AS total_amount,
  ic.source,
  ic.created_by_user_id
FROM inventory_counts ic;
