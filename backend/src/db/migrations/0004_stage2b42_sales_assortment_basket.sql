-- Stage 2B.4.2: Sales APIs, Assortment (ABC/XYZ/Syntetos-Boylan/strategic_role), and Basket Analysis.
-- Strictly additive migration. Does NOT modify 0001/0002/0003, primary sales/returns/movements, raw layer, or CloudShop flags.

-- 1. Add strategic_role column to products (default 'standard', 7 approved codes per D-07).
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS strategic_role TEXT NOT NULL DEFAULT 'standard';

ALTER TABLE products
  DROP CONSTRAINT IF EXISTS chk_products_strategic_role;

ALTER TABLE products
  ADD CONSTRAINT chk_products_strategic_role
  CHECK (strategic_role IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard'));

CREATE INDEX IF NOT EXISTS idx_products_strategic_role
  ON products (strategic_role)
  WHERE is_active = true AND is_deleted_externally = false;

-- 2. Create immutable history log for strategic_role changes (principle "Expert + algorithm").
CREATE TABLE IF NOT EXISTS product_strategic_role_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  old_role TEXT NOT NULL,
  new_role TEXT NOT NULL,
  change_source TEXT NOT NULL,
  suggested_role TEXT,
  reason_code TEXT NOT NULL,
  comment TEXT,
  changed_by_user_id UUID NOT NULL REFERENCES users(id),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_strategic_role_history_old
    CHECK (old_role IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')),
  CONSTRAINT chk_product_strategic_role_history_new
    CHECK (new_role IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')),
  CONSTRAINT chk_product_strategic_role_history_suggested
    CHECK (suggested_role IS NULL OR suggested_role IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')),
  CONSTRAINT chk_product_strategic_role_history_source
    CHECK (change_source IN ('manual_expert', 'algorithm_suggestion_accepted'))
);

CREATE INDEX IF NOT EXISTS idx_product_strategic_role_history_prod_time
  ON product_strategic_role_history (product_id, changed_at DESC);

-- 3. Create versioned analytics_assortment_snapshots table (canonical 12 full calendar months, Variant A compliant).
CREATE TABLE IF NOT EXISTS analytics_assortment_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calc_run_id UUID NOT NULL REFERENCES analytics_calc_runs(id) ON DELETE CASCADE,
  snapshot_date DATE NOT NULL,
  window_start DATE NOT NULL,
  window_end DATE NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  is_active_at_snapshot BOOLEAN NOT NULL DEFAULT true,
  is_excluded_from_assortment_analytics BOOLEAN NOT NULL DEFAULT false,
  gross_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  net_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  revenue_share_pct NUMERIC(7, 4) NOT NULL DEFAULT 0,
  cumulative_revenue_share_pct NUMERIC(7, 4) NOT NULL DEFAULT 0,
  qty_sold NUMERIC(14, 3) NOT NULL DEFAULT 0,
  qty_returned NUMERIC(14, 3) NOT NULL DEFAULT 0,
  net_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  known_cost_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  known_cogs NUMERIC(14, 2),
  known_gross_profit NUMERIC(14, 2),
  cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  abc_revenue_class CHAR(1),
  abc_profit_class CHAR(1),
  xyz_class CHAR(1),
  xyz_reason TEXT NOT NULL,
  cv_oos_adjusted NUMERIC(10, 4),
  adi NUMERIC(10, 4),
  cv2 NUMERIC(10, 4),
  zero_rate NUMERIC(6, 4) NOT NULL DEFAULT 1,
  demand_pattern TEXT NOT NULL,
  demand_segment TEXT NOT NULL,
  valid_months_count SMALLINT NOT NULL DEFAULT 0,
  active_months_count SMALLINT NOT NULL DEFAULT 0,
  active_valid_months_count SMALLINT NOT NULL DEFAULT 0,
  in_stock_days_in_window SMALLINT,
  total_days_in_window SMALLINT NOT NULL DEFAULT 365,
  total_checks_count INTEGER NOT NULL DEFAULT 0,
  multi_item_checks_count INTEGER NOT NULL DEFAULT 0,
  multi_item_checks_share NUMERIC(6, 4) NOT NULL DEFAULT 0,
  total_checks_share_pct NUMERIC(7, 4) NOT NULL DEFAULT 0,
  strategic_role TEXT NOT NULL DEFAULT 'standard',
  is_protected_role BOOLEAN NOT NULL DEFAULT false,
  suggested_strategic_role TEXT,
  suggested_role_reason TEXT,
  reliability_status TEXT NOT NULL,
  metrics_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT uq_analytics_assortment_snapshots_run_key
    UNIQUE (calc_run_id, warehouse_id, product_id),
  CONSTRAINT chk_analytics_assortment_abc_rev
    CHECK (abc_revenue_class IS NULL OR abc_revenue_class IN ('A', 'B', 'C')),
  CONSTRAINT chk_analytics_assortment_abc_profit
    CHECK (abc_profit_class IS NULL OR abc_profit_class IN ('A', 'B', 'C')),
  CONSTRAINT chk_analytics_assortment_xyz
    CHECK (xyz_class IS NULL OR xyz_class IN ('X', 'Y', 'Z')),
  CONSTRAINT chk_analytics_assortment_pattern
    CHECK (demand_pattern IN ('smooth', 'erratic', 'intermittent', 'lumpy', 'ultra_rare', 'no_sales')),
  CONSTRAINT chk_analytics_assortment_segment
    CHECK (demand_segment IN ('S0', 'S1', 'S2', 'S3', 'S4')),
  CONSTRAINT chk_analytics_assortment_role
    CHECK (strategic_role IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')),
  CONSTRAINT chk_analytics_assortment_suggested_role
    CHECK (suggested_strategic_role IS NULL OR suggested_strategic_role IN ('core', 'strategic', 'long_tail', 'complementary', 'seasonal', 'experimental', 'standard')),
  CONSTRAINT chk_analytics_assortment_reliability
    CHECK (reliability_status IN ('reliable', 'partial_history', 'insufficient_data'))
);

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_abc_xyz
  ON analytics_assortment_snapshots (calc_run_id, abc_revenue_class, xyz_class);

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_role
  ON analytics_assortment_snapshots (calc_run_id, strategic_role);

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_pattern
  ON analytics_assortment_snapshots (calc_run_id, demand_pattern);

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_product
  ON analytics_assortment_snapshots (calc_run_id, product_id);

-- 4. Create versioned analytics_basket_pairs table (stat_bought_together ONLY — never technical compatibility).
CREATE TABLE IF NOT EXISTS analytics_basket_pairs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calc_run_id UUID NOT NULL REFERENCES analytics_calc_runs(id) ON DELETE CASCADE,
  window_start DATE NOT NULL,
  window_end DATE NOT NULL,
  anchor_product_id UUID NOT NULL REFERENCES products(id),
  companion_product_id UUID NOT NULL REFERENCES products(id),
  co_purchase_checks_count INTEGER NOT NULL,
  anchor_checks_count INTEGER NOT NULL,
  companion_checks_count INTEGER NOT NULL,
  total_basket_checks_count INTEGER NOT NULL,
  support NUMERIC(10, 6) NOT NULL,
  confidence NUMERIC(10, 6) NOT NULL,
  reverse_confidence NUMERIC(10, 6) NOT NULL,
  lift NUMERIC(12, 4) NOT NULL,
  companion_revenue_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
  avg_companion_revenue_per_anchor NUMERIC(14, 2) NOT NULL DEFAULT 0,
  anchor_in_stock_now BOOLEAN,
  companion_in_stock_now BOOLEAN,
  companion_current_qty NUMERIC(14, 3),
  relation_nature TEXT NOT NULL DEFAULT 'stat_bought_together',
  low_support_flag BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT uq_analytics_basket_pairs_run_key
    UNIQUE (calc_run_id, anchor_product_id, companion_product_id),
  CONSTRAINT chk_analytics_basket_distinct_products
    CHECK (anchor_product_id <> companion_product_id),
  CONSTRAINT chk_analytics_basket_relation_nature
    CHECK (relation_nature = 'stat_bought_together'),
  CONSTRAINT chk_analytics_basket_positive_counts
    CHECK (co_purchase_checks_count > 0 AND anchor_checks_count >= co_purchase_checks_count AND companion_checks_count >= co_purchase_checks_count)
);

CREATE INDEX IF NOT EXISTS idx_analytics_basket_pairs_run_anchor
  ON analytics_basket_pairs (calc_run_id, anchor_product_id, co_purchase_checks_count DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_basket_pairs_run_companion
  ON analytics_basket_pairs (calc_run_id, companion_product_id);

CREATE INDEX IF NOT EXISTS idx_analytics_basket_pairs_run_oos_lift
  ON analytics_basket_pairs (calc_run_id, companion_in_stock_now, lift DESC);

-- 5. Idempotently seed Stage 2B.4.2 configuration keys in system_settings.
INSERT INTO system_settings (key, value, description)
VALUES
  (
    'analytics.abc_window_months',
    '12'::jsonb,
    'Каноническое окно полных календарных месяцев для ABC/XYZ и Syntetos-Boylan (D-01, D-02)'
  ),
  (
    'analytics.abc_thresholds',
    '{"a": 80, "b": 95, "minProfitCostCoveragePct": 80}'::jsonb,
    'Пороги кумулятивной доли ABC по выручке (%) и минимальное покрытие себестоимостью для abc_profit_class (D-01)'
  ),
  (
    'analytics.xyz_thresholds',
    '{"windowMonths": 12, "xy": 0.65, "yz": 1.2, "minValidMonths": 6, "minActiveMonths": 3, "minMonthInStockRatio": 0.5}'::jsonb,
    'Пороги OOS-отфильтрованного XYZ на 12 полных календарных месяцах (D-02)'
  ),
  (
    'analytics.basket_params',
    '{"windowMonths": null, "minCoChecks": 2, "minLift": 1.0, "lowSupportThreshold": 3}'::jsonb,
    'Параметры расчёта совместных покупок stat_bought_together (null = вся доступная история без #7274 и assortment-исключений)'
  ),
  (
    'analytics.protected_strategic_roles',
    '["core", "strategic", "long_tail", "complementary", "seasonal"]'::jsonb,
    'Стратегические роли, защищённые от автоматических ассортиментных решений (D-07)'
  ),
  (
    'analytics.assortment_formula_version',
    '"stage2b42_v1"'::jsonb,
    'Версия формулы расчёта ассортиментных снимков ABC/XYZ/Syntetos-Boylan Stage 2B.4.2'
  ),
  (
    'analytics.basket_formula_version',
    '"stage2b42_v1"'::jsonb,
    'Версия формулы расчёта совместных покупок stat_bought_together Stage 2B.4.2'
  )
ON CONFLICT (key) DO NOTHING;
