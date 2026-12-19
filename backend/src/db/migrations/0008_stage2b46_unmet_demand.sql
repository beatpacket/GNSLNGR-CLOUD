-- Stage 2B.4.6: Unmet demand registration & missed demand analytics (D-09: zero mandatory manual fields)
-- Additive migration on top of 0001..0007. Preserves all existing data & CloudShop READ ONLY settings.

CREATE TABLE IF NOT EXISTS unmet_demand_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  free_text_query TEXT,
  requested_qty NUMERIC(14, 3),
  reason_code TEXT,
  analog_outcome TEXT,
  offered_product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  channel TEXT,
  comment TEXT,
  estimated_unit_price NUMERIC(14, 2),
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_unmet_demand_requested_qty_positive
    CHECK (requested_qty IS NULL OR requested_qty > 0),
  CONSTRAINT chk_unmet_demand_reason_code
    CHECK (
      reason_code IS NULL OR reason_code IN (
        'out_of_stock',
        'not_in_assortment',
        'price_too_high',
        'wrong_specs',
        'waiting_delivery',
        'other'
      )
    ),
  CONSTRAINT chk_unmet_demand_analog_outcome
    CHECK (
      analog_outcome IS NULL OR analog_outcome IN (
        'accepted',
        'rejected',
        'not_offered',
        'unknown'
      )
    ),
  CONSTRAINT chk_unmet_demand_channel
    CHECK (
      channel IS NULL OR channel IN (
        'retail_store',
        'phone',
        'online_chat',
        'site_search',
        'site_notify',
        'other'
      )
    ),
  CONSTRAINT chk_unmet_demand_estimated_unit_price_positive
    CHECK (estimated_unit_price IS NULL OR estimated_unit_price > 0)
);

CREATE INDEX IF NOT EXISTS idx_unmet_demand_created_at
  ON unmet_demand_entries (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_unmet_demand_product_created
  ON unmet_demand_entries (product_id, created_at DESC)
  WHERE product_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unmet_demand_category_created
  ON unmet_demand_entries (category_id, created_at DESC)
  WHERE category_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unmet_demand_warehouse_created
  ON unmet_demand_entries (warehouse_id, created_at DESC)
  WHERE warehouse_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unmet_demand_reason_code
  ON unmet_demand_entries (reason_code)
  WHERE reason_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unmet_demand_analog_outcome
  ON unmet_demand_entries (analog_outcome)
  WHERE analog_outcome IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unmet_demand_channel
  ON unmet_demand_entries (channel)
  WHERE channel IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unmet_demand_free_text_trgm
  ON unmet_demand_entries USING gin (free_text_query gin_trgm_ops)
  WHERE free_text_query IS NOT NULL;
