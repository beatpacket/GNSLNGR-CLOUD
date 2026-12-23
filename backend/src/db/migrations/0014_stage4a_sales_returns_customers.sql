-- ============================================================================
-- GNSL CLOUD — Migration 0014: Stage 4A.1 Sales, Returns, Customers & RBAC
-- Strictly additive & idempotent schema migration.
-- Zero modifications to existing historical source = 'cloudshop' rows.
-- ============================================================================

-- 1. sales: idempotency, optimistic version lock, updated_at, copy link, non-negative checks
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS copied_from_id UUID REFERENCES sales(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_idempotency_key
  ON sales (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_version_pos') THEN
    ALTER TABLE sales ADD CONSTRAINT chk_sales_version_pos CHECK (version >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_subtotal_nonneg') THEN
    ALTER TABLE sales ADD CONSTRAINT chk_sales_subtotal_nonneg CHECK (subtotal_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_discount_nonneg') THEN
    ALTER TABLE sales ADD CONSTRAINT chk_sales_discount_nonneg CHECK (discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_total_amount_nonneg') THEN
    ALTER TABLE sales ADD CONSTRAINT chk_sales_total_amount_nonneg CHECK (total_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_total_cost_nonneg') THEN
    ALTER TABLE sales ADD CONSTRAINT chk_sales_total_cost_nonneg CHECK (total_cost IS NULL OR total_cost >= 0);
  END IF;
END $$;

-- 2. sale_items: manual price override / discount fields, note, non-negative & bounds checks
ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS base_unit_price NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5, 2),
  ADD COLUMN IF NOT EXISTS price_override_reason TEXT,
  ADD COLUMN IF NOT EXISTS note TEXT;

DO $$
BEGIN
  -- Historical CloudShop contains 1 legacy row with negative unit_price; NOT VALID enforces >= 0 on all new/updated rows without touching historical data.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_unit_price_nonneg') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_unit_price_nonneg CHECK (unit_price >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_discount_nonneg') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_discount_nonneg CHECK (discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_line_total_nonneg') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_line_total_nonneg CHECK (line_total >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_unit_cost_nonneg') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_unit_cost_nonneg CHECK (unit_cost IS NULL OR unit_cost >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_base_unit_price_nonneg') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_base_unit_price_nonneg CHECK (base_unit_price IS NULL OR base_unit_price >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_discount_percent_bounds') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_discount_percent_bounds CHECK (
      discount_percent IS NULL OR (discount_percent >= 0 AND discount_percent <= 100)
    );
  END IF;
END $$;

-- 3. returns: idempotency, version, updated_at, copy link, cash_shift_id, refund_method_summary, cost fields
ALTER TABLE returns
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS copied_from_id UUID REFERENCES returns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cash_shift_id UUID,
  ADD COLUMN IF NOT EXISTS refund_method_summary TEXT,
  ADD COLUMN IF NOT EXISTS total_cost NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS cost_completeness TEXT NOT NULL DEFAULT 'missing';

CREATE UNIQUE INDEX IF NOT EXISTS uq_returns_idempotency_key
  ON returns (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_returns_version_pos') THEN
    ALTER TABLE returns ADD CONSTRAINT chk_returns_version_pos CHECK (version >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_returns_total_amount_nonneg') THEN
    ALTER TABLE returns ADD CONSTRAINT chk_returns_total_amount_nonneg CHECK (total_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_returns_total_cost_nonneg') THEN
    ALTER TABLE returns ADD CONSTRAINT chk_returns_total_cost_nonneg CHECK (total_cost IS NULL OR total_cost >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_returns_cost_completeness') THEN
    ALTER TABLE returns ADD CONSTRAINT chk_returns_cost_completeness CHECK (
      cost_completeness IN ('full', 'partial', 'missing')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_returns_refund_method_summary') THEN
    ALTER TABLE returns ADD CONSTRAINT chk_returns_refund_method_summary CHECK (
      refund_method_summary IS NULL OR refund_method_summary IN ('cash', 'card', 'sbp', 'mixed', 'unknown')
    );
  END IF;
END $$;

-- 4. return_items: link to original sale item, snapshots, cost_source, note, non-negative checks
ALTER TABLE return_items
  ADD COLUMN IF NOT EXISTS original_sale_item_id UUID REFERENCES sale_items(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS product_name_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS sku_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS cost_source TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS note TEXT;

CREATE INDEX IF NOT EXISTS idx_return_items_original_sale_item
  ON return_items (original_sale_item_id)
  WHERE original_sale_item_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_return_items_unit_price_nonneg') THEN
    ALTER TABLE return_items ADD CONSTRAINT chk_return_items_unit_price_nonneg CHECK (unit_price >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_return_items_line_total_nonneg') THEN
    ALTER TABLE return_items ADD CONSTRAINT chk_return_items_line_total_nonneg CHECK (line_total >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_return_items_unit_cost_nonneg') THEN
    ALTER TABLE return_items ADD CONSTRAINT chk_return_items_unit_cost_nonneg CHECK (unit_cost IS NULL OR unit_cost >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_return_items_cost_source') THEN
    ALTER TABLE return_items ADD CONSTRAINT chk_return_items_cost_source CHECK (
      cost_source IN ('cloudshop_movement', 'erp_calculated', 'estimated', 'unknown')
    );
  END IF;
END $$;

-- 5. customers: pre-cutover test flag, version, created_by_user_id, erp_managed_fields, checks & partial index
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS erp_managed_fields TEXT[] NOT NULL DEFAULT ARRAY[]::text[];

CREATE INDEX IF NOT EXISTS idx_customers_pre_cutover_test
  ON customers (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_customers_pre_cutover_erp_only') THEN
    ALTER TABLE customers ADD CONSTRAINT chk_customers_pre_cutover_erp_only CHECK (
      NOT is_pre_cutover_test OR source = 'erp'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_customers_personal_discount_pct') THEN
    ALTER TABLE customers ADD CONSTRAINT chk_customers_personal_discount_pct CHECK (
      personal_discount_pct IS NULL OR (personal_discount_pct >= 0 AND personal_discount_pct <= 100)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_customers_version_pos') THEN
    ALTER TABLE customers ADD CONSTRAINT chk_customers_version_pos CHECK (version >= 1);
  END IF;
END $$;

-- 6. inventory_cost_allocations: explicit BR-022 settlement provenance link (for safe Policy 4A return rollback)
ALTER TABLE inventory_cost_allocations
  ADD COLUMN IF NOT EXISTS settled_queue_id UUID REFERENCES inventory_negative_stock_queue(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_cost_allocations_settled_queue
  ON inventory_cost_allocations (settled_queue_id)
  WHERE settled_queue_id IS NOT NULL;

-- 7. RBAC: Stage 4A permissions and default role assignments (idempotent)
INSERT INTO permissions (code, module, description)
VALUES
  ('customers.write', 'customers', 'Создание и редактирование карточек покупателей'),
  ('sales.price_override', 'sales', 'Ручное изменение цены и произвольная скидка в продажах'),
  ('sales.return_without_sale', 'sales', 'Оформление возврата покупателя без исходной продажи')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code = 'customers.write'
WHERE r.code IN ('owner', 'admin', 'manager', 'seller')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code IN ('sales.price_override', 'sales.return_without_sale')
WHERE r.code IN ('owner', 'admin', 'manager')
ON CONFLICT (role_id, permission_id) DO NOTHING;
