-- Stage 2B.4.5: Configurable demand forecasting, scenario ROP/Safety Stock, model overrides,
-- and advisory recommendation feedback journal (Block 8, D-03, D-08).
-- Strictly additive migration. Does NOT alter historical data or migrations 0001-0006.

-- 1. analytics_demand_forecasts (versioned by calc_run_id)
CREATE TABLE IF NOT EXISTS analytics_demand_forecasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calc_run_id UUID NOT NULL REFERENCES analytics_calc_runs(id) ON DELETE CASCADE,
  entity_level TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  horizon_months SMALLINT NOT NULL,
  demand_segment TEXT,
  model_recommended TEXT,
  model_used TEXT,
  model_overridden_by_expert BOOLEAN NOT NULL DEFAULT false,
  model_override_reason TEXT,
  fallback_triggered BOOLEAN NOT NULL DEFAULT false,
  fallback_reason TEXT,
  point_forecast_qty NUMERIC(14, 3),
  baseline_forecast_qty NUMERIC(14, 3),
  baseline_model TEXT,
  q80_qty NUMERIC(14, 3),
  q90_qty NUMERIC(14, 3),
  q95_qty NUMERIC(14, 3),
  backtest_wape NUMERIC(10, 4),
  backtest_mase NUMERIC(10, 4),
  backtest_bias NUMERIC(10, 4),
  backtest_pinball NUMERIC(10, 4),
  alternatives_comparison_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  reliability_status TEXT NOT NULL,
  explanation_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Scenario ROP & Safety Stock (product-level, assumed_lead_time = true until Stage 4)
  rop_blocked BOOLEAN NOT NULL DEFAULT false,
  rop_block_reason TEXT,
  assumed_lead_time BOOLEAN NOT NULL DEFAULT true,
  service_level_target NUMERIC(4, 2),
  service_level_quantile TEXT,
  service_level_reason TEXT,
  safety_stock_qty NUMERIC(14, 3),
  reorder_point_qty NUMERIC(14, 3),
  recommended_reorder_qty NUMERIC(14, 3),
  rop_scenarios_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommendation_type TEXT,
  recommendation_priority SMALLINT NOT NULL DEFAULT 100,
  recommendation_card_json JSONB,
  bootstrap_seed INTEGER,
  bootstrap_algorithm_version TEXT,
  history_months_used SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_analytics_demand_forecasts_run_key
    UNIQUE (calc_run_id, entity_level, entity_id, horizon_months),
  CONSTRAINT chk_analytics_demand_forecasts_level
    CHECK (entity_level IN ('store', 'category', 'product')),
  CONSTRAINT chk_analytics_demand_forecasts_horizon
    CHECK (horizon_months IN (1, 2, 3)),
  CONSTRAINT chk_analytics_demand_forecasts_segment
    CHECK (demand_segment IS NULL OR demand_segment IN ('S0', 'S1', 'S2', 'S3', 'S4')),
  CONSTRAINT chk_analytics_demand_forecasts_model_rec
    CHECK (
      model_recommended IS NULL
      OR model_recommended IN ('add_hw', 'sba', 'tsb', 'ma3', 's1_policy', 'naive', 'none')
    ),
  CONSTRAINT chk_analytics_demand_forecasts_model_used
    CHECK (
      model_used IS NULL
      OR model_used IN ('add_hw', 'sba', 'tsb', 'ma3', 's1_policy', 'naive', 'none')
    ),
  CONSTRAINT chk_analytics_demand_forecasts_reliability
    CHECK (reliability_status IN ('reliable', 'partial_history', 'insufficient_data')),
  CONSTRAINT chk_analytics_demand_forecasts_sl_quantile
    CHECK (service_level_quantile IS NULL OR service_level_quantile IN ('q80', 'q90', 'q95')),
  CONSTRAINT chk_analytics_demand_forecasts_rec_type
    CHECK (
      recommendation_type IS NULL
      OR recommendation_type IN (
        'replenish',
        'monitor_low',
        'protect_long_tail',
        'audit_dead_slow',
        'audit_excess',
        'fix_data'
      )
    ),
  CONSTRAINT chk_analytics_demand_forecasts_s0_nulls
    CHECK (
      demand_segment <> 'S0'
      OR (
        point_forecast_qty IS NULL
        AND q80_qty IS NULL
        AND q90_qty IS NULL
        AND q95_qty IS NULL
        AND reorder_point_qty IS NULL
        AND recommended_reorder_qty IS NULL
      )
    ),
  CONSTRAINT chk_analytics_demand_forecasts_blocked_nulls
    CHECK (
      rop_blocked = false
      OR (safety_stock_qty IS NULL AND reorder_point_qty IS NULL AND recommended_reorder_qty IS NULL)
    ),
  CONSTRAINT chk_analytics_demand_forecasts_quantiles_mono
    CHECK (
      q80_qty IS NULL
      OR q90_qty IS NULL
      OR q95_qty IS NULL
      OR (q80_qty >= 0 AND q90_qty >= q80_qty AND q95_qty >= q90_qty)
    )
);

CREATE INDEX IF NOT EXISTS idx_analytics_demand_forecasts_run_level_h
  ON analytics_demand_forecasts (calc_run_id, entity_level, horizon_months);

CREATE INDEX IF NOT EXISTS idx_analytics_demand_forecasts_run_rec
  ON analytics_demand_forecasts (calc_run_id, recommendation_type, recommendation_priority);

CREATE INDEX IF NOT EXISTS idx_analytics_demand_forecasts_run_entity
  ON analytics_demand_forecasts (calc_run_id, entity_id);

CREATE INDEX IF NOT EXISTS idx_analytics_demand_forecasts_run_model
  ON analytics_demand_forecasts (calc_run_id, model_used);

-- 2. analytics_forecast_model_overrides (append-only immutable expert override history)
CREATE TABLE IF NOT EXISTS analytics_forecast_model_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_level TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  horizon_months SMALLINT NOT NULL,
  previous_model TEXT,
  override_model TEXT NOT NULL,
  reason TEXT NOT NULL,
  overridden_by_user_id UUID NOT NULL REFERENCES users(id),
  overridden_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_active BOOLEAN NOT NULL DEFAULT true,
  revoked_at TIMESTAMPTZ,
  CONSTRAINT chk_forecast_model_override_level
    CHECK (entity_level IN ('store', 'category', 'product')),
  CONSTRAINT chk_forecast_model_override_horizon
    CHECK (horizon_months IN (1, 2, 3)),
  CONSTRAINT chk_forecast_model_override_model
    CHECK (override_model IN ('add_hw', 'sba', 'tsb', 'ma3', 's1_policy', 'naive')),
  CONSTRAINT chk_forecast_model_override_reason_len
    CHECK (length(btrim(reason)) >= 3),
  CONSTRAINT chk_forecast_model_override_active_revoked
    CHECK ((is_active = true AND revoked_at IS NULL) OR (is_active = false AND revoked_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_forecast_model_override
  ON analytics_forecast_model_overrides (entity_level, entity_id, horizon_months)
  WHERE (is_active = true);

CREATE INDEX IF NOT EXISTS idx_forecast_model_override_entity
  ON analytics_forecast_model_overrides (entity_level, entity_id, overridden_at DESC);

-- 3. analytics_recommendation_feedback (append-only immutable expert decision journal)
CREATE TABLE IF NOT EXISTS analytics_recommendation_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calc_run_id UUID NOT NULL REFERENCES analytics_calc_runs(id) ON DELETE CASCADE,
  forecast_id UUID REFERENCES analytics_demand_forecasts(id) ON DELETE SET NULL,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  rec_type TEXT NOT NULL,
  recommended_action_json JSONB NOT NULL,
  expert_decision TEXT NOT NULL,
  expert_qty NUMERIC(14, 3),
  reason_code TEXT NOT NULL,
  comment TEXT,
  decided_by_user_id UUID NOT NULL REFERENCES users(id),
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  post_eval_json JSONB,
  CONSTRAINT chk_rec_feedback_decision
    CHECK (expert_decision IN ('accept', 'modify', 'reject', 'defer')),
  CONSTRAINT chk_rec_feedback_reason
    CHECK (
      reason_code IN (
        'strategic_long_tail',
        'supplier_constraint',
        'seasonality_override',
        'model_error',
        'price_change',
        'cashflow_limit',
        'data_issue',
        'other'
      )
    ),
  CONSTRAINT chk_rec_feedback_expert_qty_nonneg
    CHECK (expert_qty IS NULL OR expert_qty >= 0)
);

CREATE INDEX IF NOT EXISTS idx_rec_feedback_run_product
  ON analytics_recommendation_feedback (calc_run_id, product_id, decided_at DESC);

CREATE INDEX IF NOT EXISTS idx_rec_feedback_product_time
  ON analytics_recommendation_feedback (product_id, decided_at DESC);

CREATE INDEX IF NOT EXISTS idx_rec_feedback_forecast
  ON analytics_recommendation_feedback (forecast_id);

-- 4. Seed configurable Stage 2B.4.5 parameters in system_settings (D-03, D-08)
INSERT INTO system_settings (key, value, description)
VALUES
  (
    'analytics.forecast_formula_version',
    '"stage2b45_v1"'::jsonb,
    'Версия формул прогнозирования спроса, сценарного ROP и рекомендаций (Stage 2B.4.5)'
  ),
  (
    'analytics.forecast_params',
    '{
      "bootstrapSeed": 20261218,
      "bootstrapIterations": 400,
      "bootstrapAlgorithmVersion": "markov_bootstrap_v1",
      "backtestCutoffs": 6,
      "minMonthsForAddHw": 24,
      "minMonthsForSbaTsb": 6,
      "minNonZeroForSbaTsb": 3,
      "minMonthsForMa3": 3,
      "s2FallbackBiasLimitPct": 25,
      "defaultHorizonMonths": 1,
      "defaultLeadTimeDays": 14,
      "scenarioLeadTimeDays": [7, 14, 30],
      "excessDocDays": 270
    }'::jsonb,
    'Конфигурация моделей прогноза, backtesting, Markov Bootstrap и сценарных сроков поставки (D-03, D-08)'
  ),
  (
    'analytics.service_level_matrix',
    '{
      "default": {"alpha": 0.80, "quantile": "q80"},
      "byRole": {
        "core": {"alpha": 0.95, "quantile": "q95"},
        "strategic": {"alpha": 0.95, "quantile": "q95"},
        "seasonal": {"alpha": 0.90, "quantile": "q90"},
        "long_tail": {"alpha": 0.80, "quantile": "q80"},
        "complementary": {"alpha": 0.80, "quantile": "q80"}
      },
      "byAbc": {
        "A": {"alpha": 0.95, "quantile": "q95"},
        "B": {"alpha": 0.90, "quantile": "q90"},
        "C": {"alpha": 0.80, "quantile": "q80"}
      },
      "byCategoryId": {}
    }'::jsonb,
    'Матрица целевых уровней сервиса (alpha / квантиль спроса) по категориям, стратегическим ролям и ABC (D-08)'
  )
ON CONFLICT (key) DO NOTHING;
