-- ============================================================================
-- GNSL CLOUD — Migration 0010: Stage 3A.2 FIFO Cost Layers & BR-022 Queue
-- Strictly additive schema migration:
--   1. inventory_cost_layers: FIFO inbound cost batches per (warehouse, product).
--   2. inventory_cost_allocations: exact FIFO allocations & reversal audit link.
--   3. inventory_negative_stock_queue: BR-022 deferred cost settlement queue
--      when operational outflow exceeds open FIFO layers (never blocks retail POS).
-- Zero modifications to existing historical source = 'cloudshop' rows.
-- ============================================================================

-- 1. inventory_cost_layers
CREATE TABLE IF NOT EXISTS inventory_cost_layers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  source_movement_id UUID NOT NULL REFERENCES stock_movements(id),
  document_type TEXT NOT NULL,
  document_id UUID NOT NULL,
  layer_kind TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  original_qty NUMERIC(14, 3) NOT NULL,
  remaining_qty NUMERIC(14, 3) NOT NULL,
  unit_cost NUMERIC(14, 2) NOT NULL,
  cost_source TEXT NOT NULL DEFAULT 'purchase_doc',
  is_closed BOOLEAN NOT NULL DEFAULT FALSE,
  is_voided BOOLEAN NOT NULL DEFAULT FALSE,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_inventory_cost_layers_doc_type CHECK (
    document_type IN (
      'purchase_receipt',
      'return',
      'stock_adjustment',
      'inventory_count',
      'stock_transfer'
    )
  ),
  CONSTRAINT chk_inventory_cost_layers_kind CHECK (
    layer_kind IN (
      'purchase_receipt',
      'opening_baseline',
      'customer_return',
      'surplus_adjustment',
      'transfer_in'
    )
  ),
  CONSTRAINT chk_inventory_cost_layers_cost_source CHECK (
    cost_source IN ('cloudshop_movement', 'purchase_doc', 'erp_calculated', 'estimated', 'unknown')
  ),
  CONSTRAINT chk_inventory_cost_layers_qty_bounds CHECK (
    original_qty > 0 AND remaining_qty >= 0 AND remaining_qty <= original_qty
  ),
  CONSTRAINT chk_inventory_cost_layers_unit_cost_nonneg CHECK (unit_cost >= 0),
  CONSTRAINT chk_inventory_cost_layers_closed_consistency CHECK (
    (is_closed = TRUE AND remaining_qty = 0) OR (is_closed = FALSE AND remaining_qty >= 0)
  ),
  CONSTRAINT chk_inventory_cost_layers_voided_closed CHECK (
    NOT is_voided OR (is_closed = TRUE AND remaining_qty = 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_cost_layers_source_movement
  ON inventory_cost_layers (source_movement_id);

CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_fifo_open
  ON inventory_cost_layers (warehouse_id, product_id, received_at ASC, created_at ASC, id ASC)
  WHERE remaining_qty > 0 AND is_voided = FALSE;

CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_document
  ON inventory_cost_layers (document_type, document_id);

CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_pre_cutover_test
  ON inventory_cost_layers (id)
  WHERE is_pre_cutover_test = TRUE;

-- 2. inventory_cost_allocations
CREATE TABLE IF NOT EXISTS inventory_cost_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cost_layer_id UUID NOT NULL REFERENCES inventory_cost_layers(id),
  outflow_movement_id UUID NOT NULL REFERENCES stock_movements(id),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  allocated_qty NUMERIC(14, 3) NOT NULL,
  unit_cost NUMERIC(14, 2) NOT NULL,
  total_cost NUMERIC(14, 2) NOT NULL,
  is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
  reversed_by_movement_id UUID REFERENCES stock_movements(id),
  reversed_at TIMESTAMPTZ,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_inventory_cost_allocations_qty_pos CHECK (allocated_qty > 0),
  CONSTRAINT chk_inventory_cost_allocations_cost_nonneg CHECK (unit_cost >= 0 AND total_cost >= 0),
  CONSTRAINT chk_inventory_cost_allocations_reversal_consistency CHECK (
    (is_reversed = FALSE AND reversed_by_movement_id IS NULL AND reversed_at IS NULL)
    OR (is_reversed = TRUE AND reversed_by_movement_id IS NOT NULL AND reversed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_cost_allocations_outflow
  ON inventory_cost_allocations (outflow_movement_id);

CREATE INDEX IF NOT EXISTS idx_inventory_cost_allocations_layer
  ON inventory_cost_allocations (cost_layer_id);

CREATE INDEX IF NOT EXISTS idx_inventory_cost_allocations_pre_cutover_test
  ON inventory_cost_allocations (id)
  WHERE is_pre_cutover_test = TRUE;

-- 3. inventory_negative_stock_queue (BR-022 deferred cost settlement)
CREATE TABLE IF NOT EXISTS inventory_negative_stock_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  outflow_movement_id UUID NOT NULL REFERENCES stock_movements(id),
  document_type TEXT NOT NULL,
  document_id UUID NOT NULL,
  document_item_id UUID,
  occurred_at TIMESTAMPTZ NOT NULL,
  shortage_qty NUMERIC(14, 3) NOT NULL,
  settled_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  settled_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_neg_queue_doc_type CHECK (
    document_type IN ('sale', 'return', 'stock_adjustment', 'inventory_count', 'stock_transfer')
  ),
  CONSTRAINT chk_neg_queue_qty_bounds CHECK (
    shortage_qty > 0 AND settled_qty >= 0 AND settled_qty <= shortage_qty
  ),
  CONSTRAINT chk_neg_queue_status CHECK (
    status IN ('open', 'partially_settled', 'settled', 'cancelled')
  ),
  CONSTRAINT chk_neg_queue_status_consistency CHECK (
    (status = 'open' AND settled_qty = 0 AND settled_at IS NULL AND cancelled_at IS NULL)
    OR (status = 'partially_settled' AND settled_qty > 0 AND settled_qty < shortage_qty AND settled_at IS NULL AND cancelled_at IS NULL)
    OR (status = 'settled' AND settled_qty = shortage_qty AND settled_at IS NOT NULL AND cancelled_at IS NULL)
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_neg_queue_outflow_movement
  ON inventory_negative_stock_queue (outflow_movement_id);

CREATE INDEX IF NOT EXISTS idx_neg_queue_open_fifo
  ON inventory_negative_stock_queue (warehouse_id, product_id, occurred_at ASC, created_at ASC, id ASC)
  WHERE status IN ('open', 'partially_settled');

CREATE INDEX IF NOT EXISTS idx_neg_queue_pre_cutover_test
  ON inventory_negative_stock_queue (id)
  WHERE is_pre_cutover_test = TRUE;
