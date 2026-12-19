-- Stage 2B.4.4: Dual-contour margin analytics, inventory economics (GMROI), and RFM customer_metrics.
-- Strictly additive migration. Does NOT alter historical data or migrations 0001-0005.

-- 1. Extend analytics_assortment_snapshots with dual-contour margin & GMROI columns (zero duplicate marts).
ALTER TABLE analytics_assortment_snapshots
  ADD COLUMN IF NOT EXISTS known_cost_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qty_cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS factual_margin_pct NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS factual_markup_pct NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS factual_margin_reliability TEXT,
  ADD COLUMN IF NOT EXISTS estimated_covered_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estimated_covered_qty NUMERIC(14, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estimated_cogs_by_purchase NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS estimated_returns_cogs NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS estimated_gross_profit_by_purchase NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS estimated_cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estimated_qty_cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estimated_margin_pct NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS estimated_markup_pct NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS estimated_margin_tag TEXT,
  ADD COLUMN IF NOT EXISTS estimated_margin_reliability TEXT,
  ADD COLUMN IF NOT EXISTS gmroi_factual NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS gmroi_estimated NUMERIC(10, 2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_analytics_assortment_factual_margin_rel'
  ) THEN
    ALTER TABLE analytics_assortment_snapshots
      ADD CONSTRAINT chk_analytics_assortment_factual_margin_rel
      CHECK (
        factual_margin_reliability IS NULL
        OR factual_margin_reliability IN ('reliable', 'partial', 'insufficient_data')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_analytics_assortment_estimated_margin_tag'
  ) THEN
    ALTER TABLE analytics_assortment_snapshots
      ADD CONSTRAINT chk_analytics_assortment_estimated_margin_tag
      CHECK (
        estimated_margin_tag IS NULL
        OR estimated_margin_tag = 'estimated_not_accounting'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_analytics_assortment_estimated_margin_rel'
  ) THEN
    ALTER TABLE analytics_assortment_snapshots
      ADD CONSTRAINT chk_analytics_assortment_estimated_margin_rel
      CHECK (
        estimated_margin_reliability IS NULL
        OR estimated_margin_reliability IN ('estimated', 'insufficient_data')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_factual_rel
  ON analytics_assortment_snapshots (calc_run_id, factual_margin_reliability);

CREATE INDEX IF NOT EXISTS idx_analytics_assortment_run_est_rel
  ON analytics_assortment_snapshots (calc_run_id, estimated_margin_reliability);

-- 2. Create customer_metrics table (versioned by calc_run_id) for RFM segmentation (Block 7, D-06).
CREATE TABLE IF NOT EXISTS customer_metrics (
  calc_run_id UUID NOT NULL REFERENCES analytics_calc_runs(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  first_purchase_at TIMESTAMPTZ,
  last_purchase_at TIMESTAMPTZ,
  recency_days INTEGER,
  purchases_count INTEGER NOT NULL DEFAULT 0,
  gross_spent NUMERIC(14, 2) NOT NULL DEFAULT 0,
  returns_count INTEGER NOT NULL DEFAULT 0,
  returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  net_spent NUMERIC(14, 2) NOT NULL DEFAULT 0,
  avg_check NUMERIC(14, 2),
  r_score SMALLINT,
  f_score SMALLINT,
  m_score SMALLINT,
  rfm_segment TEXT,
  reliability_status TEXT NOT NULL,
  limitations_note TEXT,
  PRIMARY KEY (calc_run_id, customer_id),
  CONSTRAINT chk_customer_metrics_rfm_segment CHECK (
    rfm_segment IS NULL
    OR rfm_segment IN ('valuable', 'loyal', 'new', 'one_time', 'inactive', 'lost')
  ),
  CONSTRAINT chk_customer_metrics_reliability CHECK (
    reliability_status IN ('reliable', 'partial_history', 'insufficient_data')
  ),
  CONSTRAINT chk_customer_metrics_scores CHECK (
    (r_score IS NULL OR (r_score BETWEEN 1 AND 5))
    AND (f_score IS NULL OR (f_score BETWEEN 1 AND 5))
    AND (m_score IS NULL OR (m_score BETWEEN 1 AND 5))
  ),
  CONSTRAINT chk_customer_metrics_f0_nulls CHECK (
    purchases_count > 0
    OR (rfm_segment IS NULL AND avg_check IS NULL AND r_score IS NULL AND f_score IS NULL AND m_score IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_customer_metrics_run_segment
  ON customer_metrics (calc_run_id, rfm_segment);

CREATE INDEX IF NOT EXISTS idx_customer_metrics_run_net_spent
  ON customer_metrics (calc_run_id, net_spent DESC);

CREATE INDEX IF NOT EXISTS idx_customer_metrics_run_recency
  ON customer_metrics (calc_run_id, recency_days ASC);

-- 3. Seed configurable thresholds & formula versions in system_settings (D-05, D-06).
INSERT INTO system_settings (key, value, description)
VALUES
  (
    'analytics.margin_formula_version',
    '"stage2b44_v1"'::jsonb,
    'Версия формул двухконтурной маржинальности и экономики запасов (Stage 2B.4.4)'
  ),
  (
    'analytics.reliability_thresholds',
    '{"reliableCoveragePct": 80, "displayMinCoveragePct": 1}'::jsonb,
    'Пороги покрытия фактической себестоимостью для классификации достоверности маржи (D-05)'
  ),
  (
    'analytics.rfm_formula_version',
    '"stage2b44_v1"'::jsonb,
    'Версия формул сегментации RFM по идентифицированным клиентам (Stage 2B.4.4)'
  ),
  (
    'analytics.rfm_thresholds',
    '{"profile": "A", "tNewDays": 90, "tInactiveDays": 365, "tLostDays": 730, "fLoyalMin": 2, "mValuableWithF2": 25000, "mValuableSingle": 40000}'::jsonb,
    'Пороги RFM-сегментации Профиль A для нишевого магазина (D-06); квантили по F запрещены'
  )
ON CONFLICT (key) DO NOTHING;
