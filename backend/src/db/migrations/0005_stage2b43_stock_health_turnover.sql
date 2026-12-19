-- Stage 2B.4.3: Stock Health (BR-066, Profile A), OOS metrics, ADS_oos, InStockRatio, DOC/MOS, Turnover, Frozen Capital.
-- Strictly additive migration. Does NOT modify 0001/0002/0003/0004, primary documents, raw layer, or CloudShop flags.

ALTER TABLE analytics_assortment_snapshots
  ADD COLUMN IF NOT EXISTS stock_health TEXT,
  ADD COLUMN IF NOT EXISTS health_reason_code TEXT,
  ADD COLUMN IF NOT EXISTS health_reason_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS is_new_arrival_protected BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS current_physical_qty NUMERIC(14, 3),
  ADD COLUMN IF NOT EXISTS current_reserved_qty NUMERIC(14, 3),
  ADD COLUMN IF NOT EXISTS current_available_qty NUMERIC(14, 3),
  ADD COLUMN IF NOT EXISTS stock_sync_status TEXT,
  ADD COLUMN IF NOT EXISTS in_stock_days INTEGER,
  ADD COLUMN IF NOT EXISTS oos_days INTEGER,
  ADD COLUMN IF NOT EXISTS unknown_stock_days INTEGER,
  ADD COLUMN IF NOT EXISTS in_stock_ratio NUMERIC(6, 4),
  ADD COLUMN IF NOT EXISTS avg_daily_sales_oos NUMERIC(14, 4),
  ADD COLUMN IF NOT EXISTS avg_confirmed_stock NUMERIC(14, 3),
  ADD COLUMN IF NOT EXISTS days_of_stock_left NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS months_of_stock_coverage NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS turnover_days NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS last_sale_date DATE,
  ADD COLUMN IF NOT EXISTS last_movement_date DATE,
  ADD COLUMN IF NOT EXISTS last_inflow_date DATE,
  ADD COLUMN IF NOT EXISTS days_without_sales INTEGER,
  ADD COLUMN IF NOT EXISTS days_without_movements INTEGER,
  ADD COLUMN IF NOT EXISTS days_since_last_inflow INTEGER,
  ADD COLUMN IF NOT EXISTS sold_180d_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stock_value_purchase NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS stock_value_purchase_source TEXT,
  ADD COLUMN IF NOT EXISTS stock_value_retail NUMERIC(14, 2);

ALTER TABLE analytics_assortment_snapshots
  DROP CONSTRAINT IF EXISTS chk_analytics_assortment_stock_health;

ALTER TABLE analytics_assortment_snapshots
  ADD CONSTRAINT chk_analytics_assortment_stock_health
  CHECK (
    stock_health IS NULL OR stock_health IN (
      'insufficient_data',
      'deficit',
      'low',
      'optimal',
      'excess',
      'slow_moving',
      'dead_stock'
    )
  );

ALTER TABLE analytics_assortment_snapshots
  DROP CONSTRAINT IF EXISTS chk_analytics_assortment_stock_val_source;

ALTER TABLE analytics_assortment_snapshots
  ADD CONSTRAINT chk_analytics_assortment_stock_val_source
  CHECK (
    stock_value_purchase_source IS NULL OR stock_value_purchase_source IN (
      'products.last_purchase_price',
      'products.last_cost',
      'missing'
    )
  );

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_stock_health
  ON analytics_assortment_snapshots (calc_run_id, stock_health);

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_health_reason
  ON analytics_assortment_snapshots (calc_run_id, health_reason_code);

-- Idempotently seed Stage 2B.4.3 Profile A thresholds (D-04, BR-066) in system_settings.
INSERT INTO system_settings (key, value, description)
VALUES
  (
    'analytics.stock_health_thresholds',
    '{"profile": "A", "newArrivalDays": 90, "deficitDocDays": 14, "deficitSalesWindowDays": 180, "lowDocDays": 45, "slowNoSaleDays": 180, "deadNoSaleDays": 365, "deadNoMoveDays": 180, "excessDocDays": 270, "minInStockDaysForAds": 14, "minActiveMonthsForExcess": 3}'::jsonb,
    'Пороги классификации stock_health Профиля A (нишевая специализированная розница, D-04, BR-066)'
  ),
  (
    'analytics.stock_health_formula_version',
    '"stage2b43_v1"'::jsonb,
    'Версия формулы расчёта stock_health, OOS, ADS_oos, DOC/MOS и оборачиваемости Stage 2B.4.3'
  )
ON CONFLICT (key) DO NOTHING;

INSERT INTO schema_migrations (filename)
VALUES ('0005_stage2b43_stock_health_turnover.sql')
ON CONFLICT (filename) DO NOTHING;
