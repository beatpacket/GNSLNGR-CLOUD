-- Stage 2B.4.1: Analytics foundation, versioned daily marts, and non-destructive exclusions.
-- Strictly additive migration. Does NOT modify 0001/0002, primary documents, raw layer, or CloudShop flags.

-- 1. Extend analytics_calc_runs for queued state, run versioning, atomic publish, and full auditability.
ALTER TABLE analytics_calc_runs
  DROP CONSTRAINT IF EXISTS chk_analytics_calc_runs_status;

ALTER TABLE analytics_calc_runs
  ADD CONSTRAINT chk_analytics_calc_runs_status
  CHECK (status IN ('queued', 'running', 'completed', 'failed'));

ALTER TABLE analytics_calc_runs
  ADD COLUMN IF NOT EXISTS window_start DATE,
  ADD COLUMN IF NOT EXISTS window_end DATE,
  ADD COLUMN IF NOT EXISTS params_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS exclusions_applied JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS requested_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS background_job_id UUID REFERENCES background_jobs(id),
  ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS request_seq BIGSERIAL NOT NULL,
  ADD COLUMN IF NOT EXISTS rows_product_metrics INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rows_sales_metrics INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS error_message TEXT,
  ADD COLUMN IF NOT EXISTS queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS uq_analytics_calc_runs_published_family
  ON analytics_calc_runs (metric_family)
  WHERE is_published = true;

CREATE INDEX IF NOT EXISTS idx_analytics_calc_runs_request_seq
  ON analytics_calc_runs (metric_family, request_seq DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_calc_runs_status_queued
  ON analytics_calc_runs (status, queued_at DESC);

-- 2. Version analytics_daily_product_metrics by calc_run_id and add quality/OOS/Variant-A flags.
ALTER TABLE analytics_daily_product_metrics
  DROP CONSTRAINT IF EXISTS uq_analytics_daily_product_metrics_key;

ALTER TABLE analytics_daily_product_metrics
  ADD CONSTRAINT uq_analytics_daily_product_metrics_run_key
  UNIQUE (calc_run_id, metric_date, warehouse_id, product_id);

ALTER TABLE analytics_daily_product_metrics
  ADD COLUMN IF NOT EXISTS returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS known_cost_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS missing_cost_rows_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS checks_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stock_confirmed BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_oos_day BOOLEAN,
  ADD COLUMN IF NOT EXISTS is_excluded_from_assortment_analytics BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_analytics_daily_product_metrics_run_wh_date
  ON analytics_daily_product_metrics (calc_run_id, warehouse_id, metric_date DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_daily_product_metrics_run_prod_date
  ON analytics_daily_product_metrics (calc_run_id, product_id, metric_date DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_daily_product_metrics_run_assort_date
  ON analytics_daily_product_metrics (calc_run_id, is_excluded_from_assortment_analytics, metric_date DESC);

-- 3. Create versioned analytics_daily_sales_metrics mart.
CREATE TABLE IF NOT EXISTS analytics_daily_sales_metrics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calc_run_id UUID NOT NULL REFERENCES analytics_calc_runs(id),
  metric_date DATE NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  channel TEXT NOT NULL,
  checks_count INTEGER NOT NULL DEFAULT 0,
  returns_count INTEGER NOT NULL DEFAULT 0,
  gross_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  net_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  discounts NUMERIC(14, 2) NOT NULL DEFAULT 0,
  qty_sold NUMERIC(14, 3) NOT NULL DEFAULT 0,
  qty_returned NUMERIC(14, 3) NOT NULL DEFAULT 0,
  net_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  avg_check NUMERIC(14, 2),
  known_cost_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  known_cogs NUMERIC(14, 2),
  cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  missing_cost_rows_count INTEGER NOT NULL DEFAULT 0,
  excluded_documents_count INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT uq_analytics_daily_sales_metrics_run_key
    UNIQUE (calc_run_id, metric_date, warehouse_id, channel)
);

CREATE INDEX IF NOT EXISTS idx_analytics_daily_sales_metrics_run_wh_date
  ON analytics_daily_sales_metrics (calc_run_id, warehouse_id, metric_date DESC);

-- 4. Create non-destructive analytics_excluded_documents registry with soft revoke.
CREATE TABLE IF NOT EXISTS analytics_excluded_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exclusion_level TEXT NOT NULL,
  stock_movement_id UUID REFERENCES stock_movements(id),
  document_item_id UUID,
  document_id UUID,
  entity_type TEXT NOT NULL,
  external_id TEXT,
  exclusion_scope TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  excluded_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by_user_id UUID REFERENCES users(id),
  revoked_at TIMESTAMPTZ,
  revoke_note TEXT,
  CONSTRAINT chk_analytics_excluded_level
    CHECK (exclusion_level IN ('stock_movement', 'document_item', 'document')),
  CONSTRAINT chk_analytics_excluded_entity_type
    CHECK (entity_type IN ('stock_movement', 'sale', 'sale_item', 'return', 'return_item', 'purchase_receipt', 'stock_adjustment')),
  CONSTRAINT chk_analytics_excluded_scope
    CHECK (exclusion_scope IN ('stock_and_analytics', 'analytics_only')),
  CONSTRAINT chk_analytics_excluded_target
    CHECK (
      (exclusion_level = 'stock_movement' AND stock_movement_id IS NOT NULL)
      OR (exclusion_level = 'document_item' AND document_item_id IS NOT NULL)
      OR (exclusion_level = 'document' AND document_id IS NOT NULL)
    ),
  CONSTRAINT chk_analytics_excluded_revoke_consistency
    CHECK (
      (is_active = true AND revoked_at IS NULL)
      OR (is_active = false AND revoked_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_analytics_excluded_active_sm
  ON analytics_excluded_documents (stock_movement_id)
  WHERE is_active = true AND exclusion_level = 'stock_movement';

CREATE UNIQUE INDEX IF NOT EXISTS uq_analytics_excluded_active_item
  ON analytics_excluded_documents (entity_type, document_item_id)
  WHERE is_active = true AND exclusion_level = 'document_item';

CREATE UNIQUE INDEX IF NOT EXISTS uq_analytics_excluded_active_doc
  ON analytics_excluded_documents (entity_type, document_id)
  WHERE is_active = true AND exclusion_level = 'document';

CREATE INDEX IF NOT EXISTS idx_analytics_excluded_active_scope
  ON analytics_excluded_documents (is_active, exclusion_scope, exclusion_level);

-- 5. Idempotently seed starter exclusions (guarded so empty test DBs also apply cleanly).
INSERT INTO analytics_excluded_documents (
  exclusion_level,
  stock_movement_id,
  entity_type,
  external_id,
  exclusion_scope,
  reason,
  note,
  is_active
)
SELECT
  'stock_movement',
  sm.id,
  'stock_movement',
  sm.external_id,
  'stock_and_analytics',
  'historical_anomaly_2019_07_23',
  'Пара компенсирующих корректировок 23.07.2019 (+1 000 000 013.000 / -999 999 998.000, BR-071)',
  true
FROM stock_movements sm
WHERE sm.id IN (
  '23f460cf-96be-41b3-bf50-cc7bb5204065',
  '767ad304-45e8-4301-a4d8-22c3d5b03573'
)
ON CONFLICT DO NOTHING;

INSERT INTO analytics_excluded_documents (
  exclusion_level,
  document_id,
  entity_type,
  external_id,
  exclusion_scope,
  reason,
  note,
  is_active
)
SELECT
  'document',
  s.id,
  'sale',
  s.external_id,
  'analytics_only',
  'test_order_woocommerce',
  'Тестовый заказ #7274 (CS-SALE-5ddffe5b0bd70c1ce45322d8): total_amount=0.00, строка line_total=765.00',
  true
FROM sales s
WHERE s.id = '15a93b1f-4034-4561-8fd6-1d50f379e48b'
ON CONFLICT DO NOTHING;

-- 6. Idempotently seed analytics configuration keys (Variant A assortment exclusion filter).
INSERT INTO system_settings (key, value, description)
VALUES
  (
    'analytics.excluded_assortment_category_ids',
    '[]'::jsonb,
    'UUID категорий, исключаемых из ассортиментной аналитики Stage 2B.4.2+ без удаления из дневных фактов (Variant A, D-01)'
  ),
  (
    'analytics.excluded_assortment_tag_ids',
    '[]'::jsonb,
    'UUID тегов, исключаемых из ассортиментной аналитики Stage 2B.4.2+ без удаления из дневных фактов (Variant A, D-01)'
  ),
  (
    'analytics.excluded_assortment_product_ids',
    '["422c0fbe-253a-48cc-904a-5b7c55553ebd"]'::jsonb,
    'UUID позиций-услуг, исключаемых из ассортиментной аналитики Stage 2B.4.2+ (по умолчанию: Ремонт 422c0fbe-253a-48cc-904a-5b7c55553ebd). Факты сохраняются в дневных витринах (Variant A, D-01)'
  ),
  (
    'analytics.daily_formula_version',
    '"stage2b41_v1"'::jsonb,
    'Текущая версия формулы расчёта дневных аналитических витрин Stage 2B.4.1'
  )
ON CONFLICT (key) DO NOTHING;
