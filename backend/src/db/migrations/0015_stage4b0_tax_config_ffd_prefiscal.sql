-- ============================================================================
-- GNSL CLOUD — Migration 0015: Stage 4B.0 Tax Configuration, FFD Reference
-- Registry, and Pre-Fiscal Validation Gate (10 Contour N.1 entities + RBAC)
-- ============================================================================
-- Strictly additive & idempotent migration.
-- Zero modifications to migrations 0001–0014 or historical CloudShop/Stage 4A rows.
--
-- Scope boundaries strictly enforced:
--   - Creates ONLY the 10 Stage 4B.0 tables:
--       1. taxpayer_profiles
--       2. tax_regimes
--       3. tax_regime_versions
--       4. tax_vat_profiles
--       5. tax_activity_types
--       6. tax_patents
--       7. tax_regime_assignments
--       8. product_tax_attributes
--       9. ffd_reference_registry
--      10. pre_fiscal_validation_logs
--   - Does NOT create kkt_registrations, fiscal_attempts (Stage 4B) or
--     tax_periods / tax_events / npd_income_receipts (Stage 4D).
--   - Does NOT seed any fake taxpayer_profiles record.
--   - Does NOT set DEFAULT 1 on product_tax_attributes.ffd_payment_subject_1212.
--   - Does NOT add tag 1214 to product_tax_attributes.
--
-- Rollback plan (manual, only before production fiscal data exists):
--   DROP TABLE IF EXISTS pre_fiscal_validation_logs CASCADE;
--   DROP TABLE IF EXISTS product_tax_attributes CASCADE;
--   DROP TABLE IF EXISTS tax_regime_assignments CASCADE;
--   DROP TABLE IF EXISTS tax_patents CASCADE;
--   DROP TABLE IF EXISTS tax_activity_types CASCADE;
--   DROP TABLE IF EXISTS tax_vat_profiles CASCADE;
--   DROP TABLE IF EXISTS tax_regime_versions CASCADE;
--   DROP TABLE IF EXISTS ffd_reference_registry CASCADE;
--   DROP TABLE IF EXISTS tax_regimes CASCADE;
--   DROP TABLE IF EXISTS taxpayer_profiles CASCADE;
--   DROP FUNCTION IF EXISTS trg_tax_block_update_delete();
--   DROP FUNCTION IF EXISTS trg_tax_regime_versions_protect();
--   DROP FUNCTION IF EXISTS trg_tax_ffd_registry_protect();
--   DROP FUNCTION IF EXISTS trg_tax_vat_profiles_check_overlap();
--   DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'tax.%');
--   DELETE FROM permissions WHERE code LIKE 'tax.%';
--   DELETE FROM schema_migrations WHERE filename = '0015_stage4b0_tax_config_ffd_prefiscal.sql';
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. taxpayer_profiles
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS taxpayer_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_form TEXT NOT NULL DEFAULT 'ip',
  display_name TEXT NOT NULL,
  inn_masked_or_encrypted TEXT,
  region_code TEXT,
  municipality_code TEXT,
  tax_accounting_start_date DATE,
  employees_count_declared INTEGER,
  fixed_assets_value NUMERIC(14, 2),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID REFERENCES users(id),
  updated_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_taxpayer_profiles_legal_form CHECK (legal_form = 'ip'),
  CONSTRAINT chk_taxpayer_profiles_display_name CHECK (length(trim(display_name)) > 0),
  CONSTRAINT chk_taxpayer_profiles_employees_nonneg CHECK (
    employees_count_declared IS NULL OR employees_count_declared >= 0
  ),
  CONSTRAINT chk_taxpayer_profiles_fixed_assets_nonneg CHECK (
    fixed_assets_value IS NULL OR fixed_assets_value >= 0
  ),
  CONSTRAINT chk_taxpayer_profiles_version_pos CHECK (version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_taxpayer_profiles_single_active
  ON taxpayer_profiles (is_active)
  WHERE is_active = TRUE;

-- ----------------------------------------------------------------------------
-- 2. tax_regimes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_regimes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  ffd_sno_bit_index SMALLINT,
  ffd_sno_bitmask SMALLINT,
  ffd_sno_effective_from DATE,
  uses_kkt BOOLEAN NOT NULL,
  experiment_ends_at DATE,
  is_mono_regime BOOLEAN NOT NULL DEFAULT FALSE,
  forbids_resale BOOLEAN NOT NULL DEFAULT FALSE,
  compatible_with_codes TEXT[] NOT NULL DEFAULT '{}',
  legal_basis TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_regimes_code CHECK (
    code IN (
      'osno',
      'usn_income',
      'usn_income_expense',
      'psn',
      'eshn',
      'ausn_income',
      'ausn_income_expense',
      'npd'
    )
  ),
  CONSTRAINT chk_tax_regimes_bit_index CHECK (
    ffd_sno_bit_index IS NULL
    OR (ffd_sno_bit_index BETWEEN 0 AND 7 AND ffd_sno_bit_index <> 3)
  ),
  CONSTRAINT chk_tax_regimes_bitmask CHECK (
    ffd_sno_bitmask IS NULL
    OR ffd_sno_bitmask IN (1, 2, 4, 16, 32, 64, 128)
  ),
  CONSTRAINT chk_tax_regimes_bit_mask_match CHECK (
    (ffd_sno_bit_index IS NULL AND ffd_sno_bitmask IS NULL)
    OR (
      ffd_sno_bit_index IS NOT NULL
      AND ffd_sno_bitmask IS NOT NULL
      AND ffd_sno_bitmask = (1 << ffd_sno_bit_index)
    )
  ),
  CONSTRAINT chk_tax_regimes_kkt_consistency CHECK (
    (code = 'npd' AND uses_kkt = FALSE AND ffd_sno_bit_index IS NULL AND ffd_sno_bitmask IS NULL)
    OR (code <> 'npd' AND uses_kkt = TRUE AND ffd_sno_bit_index IS NOT NULL AND ffd_sno_bitmask IS NOT NULL)
  )
);

-- ----------------------------------------------------------------------------
-- 3. tax_regime_versions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_regime_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_regime_id UUID NOT NULL REFERENCES tax_regimes(id) ON DELETE RESTRICT,
  region_code TEXT,
  effective_from DATE NOT NULL,
  effective_to DATE,
  base_rate_pct NUMERIC(6, 3),
  min_tax_rate_pct NUMERIC(6, 3),
  progressive_brackets_json JSONB,
  limits_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  legal_basis TEXT NOT NULL,
  source_ref TEXT NOT NULL DEFAULT 'НК РФ / ФЗ РФ',
  version_number INTEGER NOT NULL DEFAULT 1,
  verification_status TEXT NOT NULL DEFAULT 'verified',
  supersedes_version_id UUID REFERENCES tax_regime_versions(id) ON DELETE RESTRICT,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_regime_versions_dates CHECK (
    effective_to IS NULL OR effective_to >= effective_from
  ),
  CONSTRAINT chk_tax_regime_versions_rates_nonneg CHECK (
    (base_rate_pct IS NULL OR (base_rate_pct >= 0 AND base_rate_pct <= 100))
    AND (min_tax_rate_pct IS NULL OR (min_tax_rate_pct >= 0 AND min_tax_rate_pct <= 100))
  ),
  CONSTRAINT chk_tax_regime_versions_ver_pos CHECK (version_number >= 1),
  CONSTRAINT chk_tax_regime_versions_verification_status CHECK (
    verification_status IN ('verified', 'unverified', 'needs_review')
  ),
  CONSTRAINT chk_tax_regime_versions_legal_basis CHECK (length(trim(legal_basis)) > 0),
  CONSTRAINT chk_tax_regime_versions_no_self_supersede CHECK (
    supersedes_version_id IS NULL OR supersedes_version_id <> id
  )
);

CREATE INDEX IF NOT EXISTS idx_tax_regime_versions_lookup
  ON tax_regime_versions (tax_regime_id, region_code, effective_from DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_tax_regime_versions_identity
  ON tax_regime_versions (
    tax_regime_id,
    COALESCE(region_code, '__FEDERAL__'),
    effective_from,
    version_number
  );

-- Protect historical normative versions: DELETE forbidden; core fields immutable.
-- Only closing effective_to (setting end date when superseding) is permitted.
CREATE OR REPLACE FUNCTION trg_tax_regime_versions_protect()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'tax_regime_versions is append-only: DELETE is forbidden (create a superseding version instead)';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.tax_regime_id IS DISTINCT FROM NEW.tax_regime_id
      OR OLD.region_code IS DISTINCT FROM NEW.region_code
      OR OLD.effective_from IS DISTINCT FROM NEW.effective_from
      OR OLD.base_rate_pct IS DISTINCT FROM NEW.base_rate_pct
      OR OLD.min_tax_rate_pct IS DISTINCT FROM NEW.min_tax_rate_pct
      OR OLD.progressive_brackets_json IS DISTINCT FROM NEW.progressive_brackets_json
      OR OLD.limits_json IS DISTINCT FROM NEW.limits_json
      OR OLD.legal_basis IS DISTINCT FROM NEW.legal_basis
      OR OLD.source_ref IS DISTINCT FROM NEW.source_ref
      OR OLD.version_number IS DISTINCT FROM NEW.version_number
      OR OLD.supersedes_version_id IS DISTINCT FROM NEW.supersedes_version_id
    THEN
      RAISE EXCEPTION 'tax_regime_versions core parameters are immutable: create a new version with supersedes_version_id';
    END IF;
    IF OLD.effective_to IS NOT NULL AND OLD.effective_to IS DISTINCT FROM NEW.effective_to THEN
      RAISE EXCEPTION 'tax_regime_versions.effective_to cannot be overwritten once set';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tax_regime_versions_immutable ON tax_regime_versions;
CREATE TRIGGER trg_tax_regime_versions_immutable
  BEFORE UPDATE OR DELETE ON tax_regime_versions
  FOR EACH ROW
  EXECUTE FUNCTION trg_tax_regime_versions_protect();

-- ----------------------------------------------------------------------------
-- 4. tax_vat_profiles
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_vat_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  vat_mode TEXT NOT NULL,
  default_vat_rate_pct NUMERIC(6, 3),
  default_ffd_tag_1199 SMALLINT NOT NULL,
  allows_input_vat_deduction BOOLEAN NOT NULL DEFAULT FALSE,
  effective_from DATE NOT NULL,
  effective_to DATE,
  legal_basis TEXT,
  source_ref TEXT,
  verification_status TEXT NOT NULL DEFAULT 'verified',
  reason TEXT,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_vat_profiles_mode CHECK (
    vat_mode IN ('exempt', 'special_5', 'special_7', 'general')
  ),
  CONSTRAINT chk_tax_vat_profiles_rate CHECK (
    default_vat_rate_pct IS NULL OR (default_vat_rate_pct >= 0 AND default_vat_rate_pct <= 100)
  ),
  CONSTRAINT chk_tax_vat_profiles_tag_1199 CHECK (default_ffd_tag_1199 BETWEEN 1 AND 12),
  CONSTRAINT chk_tax_vat_profiles_dates CHECK (
    effective_to IS NULL OR effective_to >= effective_from
  ),
  CONSTRAINT chk_tax_vat_profiles_verification CHECK (
    verification_status IN ('verified', 'unverified', 'needs_review')
  )
);

CREATE INDEX IF NOT EXISTS idx_tax_vat_profiles_lookup
  ON tax_vat_profiles (taxpayer_profile_id, effective_from DESC);

CREATE OR REPLACE FUNCTION trg_tax_vat_profiles_check_overlap()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM tax_vat_profiles existing
    WHERE existing.taxpayer_profile_id = NEW.taxpayer_profile_id
      AND existing.id <> NEW.id
      AND existing.effective_from <= COALESCE(NEW.effective_to, DATE '9999-12-31')
      AND COALESCE(existing.effective_to, DATE '9999-12-31') >= NEW.effective_from
  ) THEN
    RAISE EXCEPTION 'Overlapping tax_vat_profiles period for taxpayer_profile_id=%', NEW.taxpayer_profile_id
      USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tax_vat_profiles_no_overlap ON tax_vat_profiles;
CREATE TRIGGER trg_tax_vat_profiles_no_overlap
  BEFORE INSERT OR UPDATE ON tax_vat_profiles
  FOR EACH ROW
  EXECUTE FUNCTION trg_tax_vat_profiles_check_overlap();

-- ----------------------------------------------------------------------------
-- 5. tax_activity_types
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_activity_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  okved_code TEXT,
  region_code TEXT,
  municipality_code TEXT,
  is_resale_trade BOOLEAN NOT NULL DEFAULT FALSE,
  is_psn_eligible BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_tax_activity_types_profile_code UNIQUE (taxpayer_profile_id, code),
  CONSTRAINT chk_tax_activity_types_code_nonempty CHECK (length(trim(code)) > 0),
  CONSTRAINT chk_tax_activity_types_name_nonempty CHECK (length(trim(name)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_tax_activity_types_profile_active
  ON tax_activity_types (taxpayer_profile_id, is_active);

-- ----------------------------------------------------------------------------
-- 6. tax_patents
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_patents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  activity_type_id UUID NOT NULL REFERENCES tax_activity_types(id) ON DELETE RESTRICT,
  warehouse_id UUID REFERENCES warehouses(id) ON DELETE RESTRICT,
  patent_number TEXT NOT NULL,
  region_code TEXT NOT NULL,
  municipality_code TEXT,
  object_address TEXT,
  object_kind TEXT,
  valid_from DATE NOT NULL,
  valid_to DATE NOT NULL,
  potential_income NUMERIC(14, 2) NOT NULL,
  patent_cost NUMERIC(14, 2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  lost_right_at DATE,
  note TEXT,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_patents_number_nonempty CHECK (length(trim(patent_number)) > 0),
  CONSTRAINT chk_tax_patents_region_nonempty CHECK (length(trim(region_code)) > 0),
  CONSTRAINT chk_tax_patents_dates CHECK (valid_to >= valid_from),
  CONSTRAINT chk_tax_patents_amounts_nonneg CHECK (potential_income >= 0 AND patent_cost >= 0),
  CONSTRAINT chk_tax_patents_status CHECK (status IN ('active', 'expired', 'lost_right', 'cancelled')),
  CONSTRAINT chk_tax_patents_lost_right_consistency CHECK (
    (status = 'lost_right' AND lost_right_at IS NOT NULL)
    OR (status <> 'lost_right' AND lost_right_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_tax_patents_lookup
  ON tax_patents (taxpayer_profile_id, status, valid_from, valid_to);

-- ----------------------------------------------------------------------------
-- 7. tax_regime_assignments
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_regime_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  tax_regime_id UUID NOT NULL REFERENCES tax_regimes(id) ON DELETE RESTRICT,
  tax_regime_version_id UUID NOT NULL REFERENCES tax_regime_versions(id) ON DELETE RESTRICT,
  activity_type_id UUID REFERENCES tax_activity_types(id) ON DELETE RESTRICT,
  warehouse_id UUID REFERENCES warehouses(id) ON DELETE RESTRICT,
  cash_register_id UUID, -- Stage 4B will link to cash_registers
  patent_id UUID REFERENCES tax_patents(id) ON DELETE RESTRICT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  priority SMALLINT NOT NULL DEFAULT 100,
  effective_from DATE NOT NULL,
  effective_to DATE,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_regime_assignments_dates CHECK (
    effective_to IS NULL OR effective_to >= effective_from
  ),
  CONSTRAINT chk_tax_regime_assignments_priority CHECK (priority BETWEEN 1 AND 1000)
);

CREATE INDEX IF NOT EXISTS idx_tax_regime_assignments_resolve
  ON tax_regime_assignments (taxpayer_profile_id, warehouse_id, activity_type_id, effective_from);

-- ----------------------------------------------------------------------------
-- 8. product_tax_attributes
--    CRITICAL: NO DEFAULT on ffd_payment_subject_1212!
--    CRITICAL: NO tag 1214 column here!
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS product_tax_attributes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID REFERENCES products(id) ON DELETE RESTRICT,
  category_id UUID REFERENCES categories(id) ON DELETE RESTRICT,
  tax_vat_rate_override_pct NUMERIC(6, 3),
  ffd_vat_tag_1199_override SMALLINT,
  ffd_payment_subject_1212 SMALLINT,
  classification_status TEXT NOT NULL DEFAULT 'unclassified',
  is_excisable BOOLEAN,
  marking_category TEXT,
  psn_restricted_category TEXT,
  measure_unit_ffd_2108 SMALLINT,
  activity_type_id UUID REFERENCES tax_activity_types(id) ON DELETE RESTRICT,
  effective_from DATE NOT NULL,
  effective_to DATE,
  reason TEXT,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_tax_attributes_target_xor CHECK (
    ((CASE WHEN product_id IS NOT NULL THEN 1 ELSE 0 END)
      + (CASE WHEN category_id IS NOT NULL THEN 1 ELSE 0 END)) = 1
  ),
  CONSTRAINT chk_product_tax_attributes_vat_pct CHECK (
    tax_vat_rate_override_pct IS NULL
    OR (tax_vat_rate_override_pct >= 0 AND tax_vat_rate_override_pct <= 100)
  ),
  CONSTRAINT chk_product_tax_attributes_tag_1199 CHECK (
    ffd_vat_tag_1199_override IS NULL OR (ffd_vat_tag_1199_override BETWEEN 1 AND 12)
  ),
  CONSTRAINT chk_product_tax_attributes_tag_1212 CHECK (
    ffd_payment_subject_1212 IS NULL OR (ffd_payment_subject_1212 BETWEEN 1 AND 33)
  ),
  CONSTRAINT chk_product_tax_attributes_classification_status CHECK (
    classification_status IN ('unclassified', 'confirmed', 'needs_review')
  ),
  CONSTRAINT chk_product_tax_attributes_confirmed_requires_1212 CHECK (
    classification_status <> 'confirmed' OR ffd_payment_subject_1212 IS NOT NULL
  ),
  CONSTRAINT chk_product_tax_attributes_psn_restricted CHECK (
    psn_restricted_category IS NULL
    OR psn_restricted_category IN ('shoes', 'natural_fur', 'marked_medicines', 'excisable_goods')
  ),
  CONSTRAINT chk_product_tax_attributes_unit_2108 CHECK (
    measure_unit_ffd_2108 IS NULL OR measure_unit_ffd_2108 >= 0
  ),
  CONSTRAINT chk_product_tax_attributes_dates CHECK (
    effective_to IS NULL OR effective_to >= effective_from
  )
);

CREATE INDEX IF NOT EXISTS idx_product_tax_attributes_product
  ON product_tax_attributes (product_id, effective_from DESC)
  WHERE product_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_product_tax_attributes_category
  ON product_tax_attributes (category_id, effective_from DESC)
  WHERE category_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 9. ffd_reference_registry
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ffd_reference_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  registry_kind TEXT NOT NULL,
  tag_number SMALLINT NOT NULL,
  attribute_name TEXT NOT NULL,
  application_level TEXT NOT NULL,
  data_type TEXT NOT NULL,
  obligation_code TEXT NOT NULL,
  obligation_conditions TEXT,
  code TEXT NOT NULL,
  bit_index SMALLINT,
  bitmask_value SMALLINT,
  ffd_versions TEXT[] NOT NULL,
  label TEXT NOT NULL,
  legal_order_ref TEXT NOT NULL,
  minjust_ref TEXT,
  effective_from DATE NOT NULL,
  effective_to DATE,
  is_repealed BOOLEAN NOT NULL DEFAULT FALSE,
  verification_status TEXT NOT NULL DEFAULT 'verified',
  version_number INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_ffd_reference_registry_identity UNIQUE (registry_kind, code, effective_from),
  CONSTRAINT chk_ffd_reference_registry_kind CHECK (
    registry_kind IN (
      'sno_1055_1062',
      'vat_1199',
      'payment_subject_1212',
      'payment_method_1214',
      'measure_unit_2108'
    )
  ),
  CONSTRAINT chk_ffd_reference_registry_tag_num CHECK (
    tag_number IN (1055, 1062, 1199, 1212, 1214, 2108)
  ),
  CONSTRAINT chk_ffd_reference_registry_level CHECK (
    application_level IN ('receipt', 'line_item', 'kkt_registration')
  ),
  CONSTRAINT chk_ffd_reference_registry_dates CHECK (
    effective_to IS NULL OR effective_to >= effective_from
  ),
  CONSTRAINT chk_ffd_reference_registry_verification CHECK (
    verification_status IN ('verified', 'unverified', 'needs_review')
  ),
  CONSTRAINT chk_ffd_reference_registry_ver_pos CHECK (version_number >= 1),
  CONSTRAINT chk_ffd_reference_registry_bit_mask CHECK (
    (bit_index IS NULL AND bitmask_value IS NULL)
    OR (bit_index IS NOT NULL AND bitmask_value IS NOT NULL AND bitmask_value = (1 << bit_index))
  )
);

CREATE INDEX IF NOT EXISTS idx_ffd_reference_registry_lookup
  ON ffd_reference_registry (registry_kind, code, effective_from DESC);

CREATE OR REPLACE FUNCTION trg_tax_ffd_registry_protect()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ffd_reference_registry is append-only: DELETE is forbidden';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.registry_kind IS DISTINCT FROM NEW.registry_kind
      OR OLD.tag_number IS DISTINCT FROM NEW.tag_number
      OR OLD.code IS DISTINCT FROM NEW.code
      OR OLD.bit_index IS DISTINCT FROM NEW.bit_index
      OR OLD.bitmask_value IS DISTINCT FROM NEW.bitmask_value
      OR OLD.effective_from IS DISTINCT FROM NEW.effective_from
      OR OLD.legal_order_ref IS DISTINCT FROM NEW.legal_order_ref
    THEN
      RAISE EXCEPTION 'ffd_reference_registry core columns are immutable: add a new versioned row instead';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ffd_reference_registry_immutable ON ffd_reference_registry;
CREATE TRIGGER trg_ffd_reference_registry_immutable
  BEFORE UPDATE OR DELETE ON ffd_reference_registry
  FOR EACH ROW
  EXECUTE FUNCTION trg_tax_ffd_registry_protect();

-- ----------------------------------------------------------------------------
-- 10. pre_fiscal_validation_logs (STRICT APPEND-ONLY)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pre_fiscal_validation_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calculation_id UUID NOT NULL DEFAULT gen_random_uuid(),
  idempotency_key TEXT,
  document_type TEXT NOT NULL,
  document_id UUID NOT NULL,
  cash_register_id UUID,
  kkt_registration_id UUID,
  decision TEXT NOT NULL,
  checks_json JSONB NOT NULL,
  blocking_codes TEXT[] NOT NULL DEFAULT '{}',
  warning_codes TEXT[] NOT NULL DEFAULT '{}',
  rule_version_ids_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved_snapshot_json JSONB,
  input_hash TEXT NOT NULL,
  actor_user_id UUID REFERENCES users(id),
  initiator_type TEXT NOT NULL DEFAULT 'user',
  parent_log_id UUID REFERENCES pre_fiscal_validation_logs(id) ON DELETE RESTRICT,
  overridden_by_user_id UUID REFERENCES users(id),
  override_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_pre_fiscal_logs_doc_type CHECK (
    document_type IN (
      'sale',
      'return',
      'prepayment',
      'credit_transfer',
      'credit_repayment',
      'correction',
      'simulation'
    )
  ),
  CONSTRAINT chk_pre_fiscal_logs_decision CHECK (
    decision IN ('PASS', 'BLOCKED', 'NEEDS_REVIEW')
  ),
  CONSTRAINT chk_pre_fiscal_logs_initiator CHECK (
    initiator_type IN ('user', 'system')
  ),
  CONSTRAINT chk_pre_fiscal_logs_blocked_no_override CHECK (
    decision <> 'BLOCKED' OR overridden_by_user_id IS NULL
  ),
  CONSTRAINT chk_pre_fiscal_logs_override_reason CHECK (
    overridden_by_user_id IS NULL
    OR (override_reason IS NOT NULL AND length(trim(override_reason)) >= 5)
  ),
  CONSTRAINT chk_pre_fiscal_logs_checks_array CHECK (
    jsonb_typeof(checks_json) = 'array'
  )
);

CREATE INDEX IF NOT EXISTS idx_pre_fiscal_validation_logs_doc
  ON pre_fiscal_validation_logs (document_type, document_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pre_fiscal_validation_logs_idempotency
  ON pre_fiscal_validation_logs (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE OR REPLACE FUNCTION trg_tax_block_update_delete()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'pre_fiscal_validation_logs is strictly append-only: % is forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pre_fiscal_validation_logs_append_only ON pre_fiscal_validation_logs;
CREATE TRIGGER trg_pre_fiscal_validation_logs_append_only
  BEFORE UPDATE OR DELETE ON pre_fiscal_validation_logs
  FOR EACH ROW
  EXECUTE FUNCTION trg_tax_block_update_delete();

-- ============================================================================
-- SEED 1: Normative Tax Regimes (8 RF regimes — NO customer choice seeded!)
-- ============================================================================
INSERT INTO tax_regimes (
  code, name, ffd_sno_bit_index, ffd_sno_bitmask, ffd_sno_effective_from,
  uses_kkt, experiment_ends_at, is_mono_regime, forbids_resale,
  compatible_with_codes, legal_basis
) VALUES
  (
    'osno',
    'ОСНО (Общая система налогообложения)',
    0, 1, DATE '2018-01-01',
    TRUE, NULL, FALSE, FALSE,
    ARRAY['psn'],
    'гл. 21, гл. 23 НК РФ; Приказ ФНС ЕД-7-20/662@ Табл. 6 (бит 0, маска 1)'
  ),
  (
    'usn_income',
    'УСН «Доходы»',
    1, 2, DATE '2018-01-01',
    TRUE, NULL, FALSE, FALSE,
    ARRAY['psn'],
    'гл. 26.2 НК РФ; Приказ ФНС ЕД-7-20/662@ Табл. 6 (бит 1, маска 2)'
  ),
  (
    'usn_income_expense',
    'УСН «Доходы минус расходы»',
    2, 4, DATE '2018-01-01',
    TRUE, NULL, FALSE, FALSE,
    ARRAY['psn'],
    'гл. 26.2 НК РФ; Приказ ФНС ЕД-7-20/662@ Табл. 6 (бит 2, маска 4)'
  ),
  (
    'eshn',
    'ЕСХН (Единый сельскохозяйственный налог)',
    4, 16, DATE '2018-01-01',
    TRUE, NULL, FALSE, FALSE,
    ARRAY['psn'],
    'гл. 26.1 НК РФ; Приказ ФНС ЕД-7-20/662@ Табл. 6 (бит 4, маска 16)'
  ),
  (
    'psn',
    'ПСН (Патентная система налогообложения)',
    5, 32, DATE '2018-01-01',
    TRUE, NULL, FALSE, FALSE,
    ARRAY['osno', 'usn_income', 'usn_income_expense', 'eshn'],
    'гл. 26.5 НК РФ; Приказ ФНС ЕД-7-20/662@ Табл. 6 (бит 5, маска 32)'
  ),
  (
    'ausn_income',
    'АУСН «Доходы»',
    6, 64, DATE '2027-03-01',
    TRUE, DATE '2027-12-31', TRUE, FALSE,
    ARRAY[]::TEXT[],
    'ФЗ от 25.02.2022 № 17-ФЗ; Приказ ФНС ЕД-1-20/658@ от 04.09.2026 (бит 6, маска 64 с 01.03.2027)'
  ),
  (
    'ausn_income_expense',
    'АУСН «Доходы минус расходы»',
    7, 128, DATE '2027-03-01',
    TRUE, DATE '2027-12-31', TRUE, FALSE,
    ARRAY[]::TEXT[],
    'ФЗ от 25.02.2022 № 17-ФЗ; Приказ ФНС ЕД-1-20/658@ от 04.09.2026 (бит 7, маска 128 с 01.03.2027)'
  ),
  (
    'npd',
    'НПД (Налог на профессиональный доход)',
    NULL, NULL, NULL,
    FALSE, DATE '2028-12-31', TRUE, TRUE,
    ARRAY[]::TEXT[],
    'ФЗ от 27.11.2018 № 422-ФЗ (ККТ не применяется, перепродажа запрещена п. 2 ч. 2 ст. 4)'
  )
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- SEED 2: Federal Normative Tax Regime Versions (verified 2025–2031+)
-- Explicitly separates USN VAT exemption (ст. 145 НК РФ / 228-ФЗ) and
-- PSN loss-of-right thresholds (п. 6 ст. 346.45 НК РФ / 425-ФЗ)!
-- ============================================================================
WITH regime_ids AS (
  SELECT id, code FROM tax_regimes
)
INSERT INTO tax_regime_versions (
  tax_regime_id, region_code, effective_from, effective_to,
  base_rate_pct, min_tax_rate_pct, progressive_brackets_json, limits_json,
  legal_basis, source_ref, version_number, verification_status
)
SELECT * FROM (
  -- ОСНО (с 01.01.2025 — 5-ступенчатая шкала НДФЛ 176-ФЗ; НДС 20% в 2025, 22% с 01.01.2026 по 425-ФЗ)
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'osno'),
    NULL::TEXT,
    DATE '2025-01-01',
    DATE '2025-12-31',
    13.000::NUMERIC(6,3),
    NULL::NUMERIC(6,3),
    '[
      {"upToRub": 2400000, "ratePct": 13},
      {"upToRub": 5000000, "ratePct": 15},
      {"upToRub": 20000000, "ratePct": 18},
      {"upToRub": 50000000, "ratePct": 20},
      {"upToRub": null, "ratePct": 22}
    ]'::jsonb,
    '{"defaultGeneralVatRatePct": 20, "vatLegalBasis": "гл. 21 НК РФ"}'::jsonb,
    'гл. 21, гл. 23 НК РФ; ФЗ от 12.07.2024 № 176-ФЗ (5-ступенчатая шкала НДФЛ)',
    'НК РФ / 176-ФЗ',
    1,
    'verified'
  UNION ALL
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'osno'),
    NULL::TEXT,
    DATE '2026-01-01',
    NULL::DATE,
    13.000::NUMERIC(6,3),
    NULL::NUMERIC(6,3),
    '[
      {"upToRub": 2400000, "ratePct": 13},
      {"upToRub": 5000000, "ratePct": 15},
      {"upToRub": 20000000, "ratePct": 18},
      {"upToRub": 50000000, "ratePct": 20},
      {"upToRub": null, "ratePct": 22}
    ]'::jsonb,
    '{"defaultGeneralVatRatePct": 22, "vatLegalBasis": "ФЗ от 28.11.2025 № 425-ФЗ (НДС 22% с 01.01.2026); Приказ ФНС ЕД-7-20/1050@ (с 05.01.2026)"}'::jsonb,
    'гл. 21, гл. 23 НК РФ; ФЗ от 28.11.2025 № 425-ФЗ (базовая ставка НДС 22% с 01.01.2026)',
    'НК РФ / 425-ФЗ',
    1,
    'verified'
  UNION ALL
  -- УСН «Доходы» (с 01.01.2026 с учётом дефляторов МЭР № 734/732 и ст. 145 НК РФ ред. 228-ФЗ от 04.07.2026)
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'usn_income'),
    NULL::TEXT,
    DATE '2026-01-01',
    NULL::DATE,
    6.000::NUMERIC(6,3),
    NULL::NUMERIC(6,3),
    NULL::jsonb,
    '{
      "usnGeneralLimits": {
        "baseIncomeLimitRub": 450000000,
        "baseFixedAssetsLimitRub": 200000000,
        "maxEmployees": 130,
        "deflators": {
          "2026": {"value": 1.090, "incomeLimitRub": 490500000, "fixedAssetsLimitRub": 218000000, "legalBasis": "Приказ Минэкономразвития № 734"},
          "2027": {"value": 1.153, "incomeLimitRub": 518850000, "fixedAssetsLimitRub": 230600000, "legalBasis": "Приказ Минэкономразвития № 732"}
        },
        "legalBasis": "гл. 26.2 НК РФ; ст. 346.12, 346.13 НК РФ"
      },
      "usnVatExemptionMechanism": {
        "legalBasis": "ст. 145 НК РФ (п. 1 и п. 5) в ред. ФЗ от 04.07.2026 № 228-ФЗ (действует с 04.07.2026)",
        "boundaryRule": "strictly_greater_than",
        "aggregatesWithPsn": true,
        "priorYearThresholdsRub": {
          "2025": 20000000,
          "2026": 20000000,
          "2027": 20000000,
          "2028": 20000000,
          "2029": 15000000,
          "2030_and_later": 10000000
        },
        "currentYearLossThresholdsRub": {
          "2026": 20000000,
          "2027": 20000000,
          "2028": 20000000,
          "2029": 20000000,
          "2030": 15000000,
          "2031_and_later": 10000000
        },
        "specialVat5LimitBaseRub": 250000000,
        "specialVat7LimitBaseRub": 450000000
      }
    }'::jsonb,
    'гл. 26.2 НК РФ; ст. 145 НК РФ в ред. ФЗ № 228-ФЗ от 04.07.2026; Приказы МЭР № 734 и № 732',
    'НК РФ / 228-ФЗ / МЭР № 734, 732',
    1,
    'verified'
  UNION ALL
  -- УСН «Доходы минус расходы»
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'usn_income_expense'),
    NULL::TEXT,
    DATE '2026-01-01',
    NULL::DATE,
    15.000::NUMERIC(6,3),
    1.000::NUMERIC(6,3),
    NULL::jsonb,
    '{
      "usnGeneralLimits": {
        "baseIncomeLimitRub": 450000000,
        "baseFixedAssetsLimitRub": 200000000,
        "maxEmployees": 130,
        "deflators": {
          "2026": {"value": 1.090, "incomeLimitRub": 490500000, "fixedAssetsLimitRub": 218000000, "legalBasis": "Приказ Минэкономразвития № 734"},
          "2027": {"value": 1.153, "incomeLimitRub": 518850000, "fixedAssetsLimitRub": 230600000, "legalBasis": "Приказ Минэкономразвития № 732"}
        },
        "legalBasis": "гл. 26.2 НК РФ; ст. 346.12, 346.13, 346.18 НК РФ (минимальный налог 1%)"
      },
      "usnVatExemptionMechanism": {
        "legalBasis": "ст. 145 НК РФ (п. 1 и п. 5) в ред. ФЗ от 04.07.2026 № 228-ФЗ (действует с 04.07.2026)",
        "boundaryRule": "strictly_greater_than",
        "aggregatesWithPsn": true,
        "priorYearThresholdsRub": {
          "2025": 20000000,
          "2026": 20000000,
          "2027": 20000000,
          "2028": 20000000,
          "2029": 15000000,
          "2030_and_later": 10000000
        },
        "currentYearLossThresholdsRub": {
          "2026": 20000000,
          "2027": 20000000,
          "2028": 20000000,
          "2029": 20000000,
          "2030": 15000000,
          "2031_and_later": 10000000
        },
        "specialVat5LimitBaseRub": 250000000,
        "specialVat7LimitBaseRub": 450000000
      }
    }'::jsonb,
    'гл. 26.2 НК РФ; ст. 145 НК РФ в ред. ФЗ № 228-ФЗ от 04.07.2026; Приказы МЭР № 734 и № 732',
    'НК РФ / 228-ФЗ / МЭР № 734, 732',
    1,
    'verified'
  UNION ALL
  -- ПСН (самостоятельные пороги утраты права по п. 6 ст. 346.45 НК РФ в ред. 425-ФЗ — 228-ФЗ их НЕ менял!)
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'psn'),
    NULL::TEXT,
    DATE '2026-01-01',
    NULL::DATE,
    6.000::NUMERIC(6,3),
    NULL::NUMERIC(6,3),
    NULL::jsonb,
    '{
      "psnLossOfRightMechanism": {
        "legalBasis": "подп. 1 п. 6 ст. 346.45 НК РФ в ред. ФЗ от 28.11.2025 № 425-ФЗ (действует с 01.01.2026; ФЗ № 228-ФЗ эти пороги НЕ изменял)",
        "boundaryRule": "strictly_greater_than",
        "aggregatesWithUsn": true,
        "checksPriorYearFor2026": true,
        "thresholdsByYearRub": {
          "2026": 20000000,
          "2027": 15000000,
          "2028_and_later": 10000000
        },
        "maxEmployees": 15,
        "prohibitedGoodsLegalBasis": "п. 3 ст. 346.43 НК РФ (обувь, натуральный мех, маркированные лекарства, подакцизные товары)"
      }
    }'::jsonb,
    'гл. 26.5 НК РФ; подп. 1 п. 6 ст. 346.45 НК РФ в ред. ФЗ № 425-ФЗ от 28.11.2025 (20/15/10 млн ₽)',
    'НК РФ / 425-ФЗ',
    1,
    'verified'
  UNION ALL
  -- ЕСХН
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'eshn'),
    NULL::TEXT,
    DATE '2025-01-01',
    NULL::DATE,
    6.000::NUMERIC(6,3),
    NULL::NUMERIC(6,3),
    NULL::jsonb,
    '{
      "agriculturalShareMinPct": 70,
      "vatExemptionLimitRub": 60000000,
      "legalBasis": "гл. 26.1 НК РФ; ст. 145 НК РФ (освобождение от НДС при ЕСХН до 60 млн ₽)"
    }'::jsonb,
    'гл. 26.1 НК РФ; ст. 145 НК РФ',
    'НК РФ',
    1,
    'verified'
  UNION ALL
  -- АУСН «Доходы» (17-ФЗ, эксперимент до 31.12.2027, тег 1055=64 с 01.03.2027)
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'ausn_income'),
    NULL::TEXT,
    DATE '2025-01-01',
    DATE '2027-12-31',
    8.000::NUMERIC(6,3),
    NULL::NUMERIC(6,3),
    NULL::jsonb,
    '{
      "maxAnnualIncomeRub": 60000000,
      "maxEmployees": 5,
      "maxFixedAssetsRub": 150000000,
      "experimentEndsAt": "2027-12-31",
      "ffdSnoEffectiveFrom": "2027-03-01",
      "lockInMonths": 12,
      "legalBasis": "ФЗ от 25.02.2022 № 17-ФЗ; Приказ ФНС ЕД-1-20/658@ (применение бита 6 / маски 64 с 01.03.2027)"
    }'::jsonb,
    'ФЗ от 25.02.2022 № 17-ФЗ (эксперимент до 31.12.2027); Приказ ФНС ЕД-1-20/658@',
    '17-ФЗ / ЕД-1-20/658@',
    1,
    'verified'
  UNION ALL
  -- АУСН «Доходы минус расходы»
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'ausn_income_expense'),
    NULL::TEXT,
    DATE '2025-01-01',
    DATE '2027-12-31',
    20.000::NUMERIC(6,3),
    3.000::NUMERIC(6,3),
    NULL::jsonb,
    '{
      "maxAnnualIncomeRub": 60000000,
      "maxEmployees": 5,
      "maxFixedAssetsRub": 150000000,
      "experimentEndsAt": "2027-12-31",
      "ffdSnoEffectiveFrom": "2027-03-01",
      "lockInMonths": 12,
      "legalBasis": "ФЗ от 25.02.2022 № 17-ФЗ; Приказ ФНС ЕД-1-20/658@ (применение бита 7 / маски 128 с 01.03.2027)"
    }'::jsonb,
    'ФЗ от 25.02.2022 № 17-ФЗ (эксперимент до 31.12.2027); Приказ ФНС ЕД-1-20/658@',
    '17-ФЗ / ЕД-1-20/658@',
    1,
    'verified'
  UNION ALL
  -- НПД (422-ФЗ, без ККТ, запрет перепродажи)
  SELECT
    (SELECT id FROM regime_ids WHERE code = 'npd'),
    NULL::TEXT,
    DATE '2019-01-01',
    DATE '2028-12-31',
    4.000::NUMERIC(6,3),
    NULL::NUMERIC(6,3),
    NULL::jsonb,
    '{
      "maxAnnualIncomeRub": 2400000,
      "individualRatePct": 4,
      "businessRatePct": 6,
      "maxEmployees": 0,
      "forbidsResale": true,
      "usesKkt": false,
      "experimentEndsAt": "2028-12-31",
      "legalBasis": "ФЗ от 27.11.2018 № 422-ФЗ (ст. 2, ст. 4 п. 2 ч. 2, ст. 10, ст. 14)"
    }'::jsonb,
    'ФЗ от 27.11.2018 № 422-ФЗ (НПД — без ККТ, запрет перепродажи)',
    '422-ФЗ',
    1,
    'verified'
) AS seed_versions
ON CONFLICT (tax_regime_id, COALESCE(region_code, '__FEDERAL__'), effective_from, version_number)
DO NOTHING;

-- ============================================================================
-- SEED 3: FFD Reference Registry (Verified FNS Orders)
--   - ЕД-7-20/662@ (14.09.2020): Base FFD 1.05 / 1.1 / 1.2
--   - ЕД-7-20/1038@ (15.11.2024, Минюст № 80578, с 01.01.2025): 1199 = 7, 8, 9, 10
--   - ЕД-7-20/236@ (26.03.2025, Минюст № 82489, с 01.09.2025): безнал/онлайн
--   - ЕД-7-20/1050@ (08.12.2025, Минюст № 84771, с 05.01.2026): 1199 = 11, 12
--   - ЕД-1-20/658@ (04.09.2026, Минюст № 88899, с 01.03.2027): 1055/1062 биты 6/7 (маски 64/128)
-- ============================================================================
INSERT INTO ffd_reference_registry (
  registry_kind, tag_number, attribute_name, application_level, data_type,
  obligation_code, obligation_conditions, code, bit_index, bitmask_value,
  ffd_versions, label, legal_order_ref, minjust_ref, effective_from, effective_to,
  is_repealed, verification_status, version_number
) VALUES
  -- Таблица 6: СНО (1055 — 1 бит на чек; 1062 — маска зарегистрированных СНО ККТ)
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Ровно один бит = 1; должен входить в маску тега 1062 ККТ', '1', 0, 1, ARRAY['1.05','1.1','1.2'], 'ОСН (бит 0 → маска 1)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 6)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Ровно один бит = 1; должен входить в маску тега 1062 ККТ', '2', 1, 2, ARRAY['1.05','1.1','1.2'], 'УСН доход (бит 1 → маска 2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 6)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Ровно один бит = 1; должен входить в маску тега 1062 ККТ', '4', 2, 4, ARRAY['1.05','1.1','1.2'], 'УСН доход − расход (бит 2 → маска 4)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 6)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Упразднён (ЕНВД отменён с 01.01.2021) — использование запрещено', '8', 3, 8, ARRAY['1.05','1.1','1.2'], 'ЕНВД (бит 3 → маска 8, ОТМЕНЁН)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 6); ФЗ № 97-ФЗ', 'Минюст № 61361', DATE '2020-12-21', DATE '2020-12-31', TRUE, 'verified', 1),
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Ровно один бит = 1; должен входить в маску тега 1062 ККТ', '16', 4, 16, ARRAY['1.05','1.1','1.2'], 'ЕСХН (бит 4 → маска 16)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 6)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Ровно один бит = 1; должен входить в маску тега 1062 ККТ', '32', 5, 32, ARRAY['1.05','1.1','1.2'], 'ПСН / Патент (бит 5 → маска 32)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 6)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Строго с 01.03.2027 (до этой даты бит 6 зарезервирован = 0 и заблокирован)', '64', 6, 64, ARRAY['1.05','1.1','1.2'], 'АУСН доход (бит 6 → маска 64, с 01.03.2027)', 'Приказ ФНС от 04.09.2026 № ЕД-1-20/658@ (Табл. 6)', 'Минюст № 88899', DATE '2027-03-01', DATE '2027-12-31', FALSE, 'verified', 1),
  ('sno_1055_1062', 1055, 'Применяемая система налогообложения', 'receipt', 'Byte', 'O', 'Строго с 01.03.2027 (до этой даты бит 7 зарезервирован = 0 и заблокирован)', '128', 7, 128, ARRAY['1.05','1.1','1.2'], 'АУСН доход − расход (бит 7 → маска 128, с 01.03.2027)', 'Приказ ФНС от 04.09.2026 № ЕД-1-20/658@ (Табл. 6)', 'Минюст № 88899', DATE '2027-03-01', DATE '2027-12-31', FALSE, 'verified', 1),

  -- Тег 1199: Ставка НДС (коды значений ФФД ≠ процентам!)
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Общая ставка 20% (до перехода на 22% по 425-ФЗ с 01.01.2026)', '1', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС 20% (код 1)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@', 'Минюст № 61361', DATE '2020-12-21', DATE '2025-12-31', FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Льготная ставка 10%', '2', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС 10% (код 2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Расчётная ставка 20/120 (авансы до 2026)', '3', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС расч. 20/120 (код 3)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@', 'Минюст № 61361', DATE '2020-12-21', DATE '2025-12-31', FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Расчётная ставка 10/110 (авансы)', '4', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС расч. 10/110 (код 4)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Ставка НДС 0%', '5', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС 0% (код 5)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Без НДС (освобождение ст. 145 НК РФ, ПСН, АУСН)', '6', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Без НДС (код 6)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Специальная ставка НДС 5% для УСН (без вычета входящего НДС)', '7', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС 5% (код 7, с 01.01.2025)', 'Приказ ФНС от 15.11.2024 № ЕД-7-20/1038@', 'Минюст № 80578', DATE '2025-01-01', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Специальная ставка НДС 7% для УСН (без вычета входящего НДС)', '8', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС 7% (код 8, с 01.01.2025)', 'Приказ ФНС от 15.11.2024 № ЕД-7-20/1038@', 'Минюст № 80578', DATE '2025-01-01', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Расчётная ставка НДС 5/105 для УСН (авансы/предоплаты)', '9', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС расч. 5/105 (код 9, с 01.01.2025)', 'Приказ ФНС от 15.11.2024 № ЕД-7-20/1038@', 'Минюст № 80578', DATE '2025-01-01', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Расчётная ставка НДС 7/107 для УСН (авансы/предоплаты)', '10', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС расч. 7/107 (код 10, с 01.01.2025)', 'Приказ ФНС от 15.11.2024 № ЕД-7-20/1038@', 'Минюст № 80578', DATE '2025-01-01', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Общая ставка НДС 22% (425-ФЗ с 01.01.2026; приказ ЕД-7-20/1050@ вступил 05.01.2026; окно 01–04.01.2026 требует NEEDS_REVIEW)', '11', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС 22% (код 11, с 05.01.2026)', 'Приказ ФНС от 08.12.2025 № ЕД-7-20/1050@; ФЗ № 425-ФЗ', 'Минюст № 84771', DATE '2026-01-05', NULL, FALSE, 'verified', 1),
  ('vat_1199', 1199, 'Ставка НДС', 'line_item', 'Uint8', 'O', 'Расчётная ставка НДС 22/122 (авансы; приказ ЕД-7-20/1050@ вступил 05.01.2026; окно 01–04.01.2026 требует NEEDS_REVIEW)', '12', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'НДС расч. 22/122 (код 12, с 05.01.2026)', 'Приказ ФНС от 08.12.2025 № ЕД-7-20/1050@; ФЗ № 425-ФЗ', 'Минюст № 84771', DATE '2026-01-05', NULL, FALSE, 'verified', 1),

  -- Тег 1212: Признак предмета расчёта (Таблица 101 ФФД; НИКАКОГО DEFAULT 1!)
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Немаркированный неподакцизный товар (требует явного classification_status = confirmed)', '1', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Товар (код 1)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Подакцизный товар без маркировки (запрещён на ПСН)', '2', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Подакцизный товар (код 2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Выполнение работы', '3', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Работа (код 3)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Оказание услуги (доставка, сервис и т.д.)', '4', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Услуга (код 4)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Аванс / платёж без детализации предмета расчёта', '10', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Платёж / аванс (код 10)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Подакцизный маркированный товар без кода маркировки (ФФД 1.2)', '30', NULL, NULL, ARRAY['1.2'], 'Подакцизный маркированный товар без КМ (код 30, ФФД 1.2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Подакцизный маркированный товар с кодом маркировки (ФФД 1.2)', '31', NULL, NULL, ARRAY['1.2'], 'Подакцизный маркированный товар с КМ (код 31, ФФД 1.2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Маркированный товар без кода маркировки (ФФД 1.2)', '32', NULL, NULL, ARRAY['1.2'], 'Маркированный товар без КМ (код 32, ФФД 1.2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),
  ('payment_subject_1212', 1212, 'Признак предмета расчёта', 'line_item', 'Uint8', 'O', 'Маркированный товар с кодом маркировки (ФФД 1.2)', '33', NULL, NULL, ARRAY['1.2'], 'Маркированный товар с КМ (код 33, ФФД 1.2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 101)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),

  -- Тег 1214: Признак способа расчёта (Таблица 28/100 ФФД; вычисляется ТОЛЬКО из операции, НЕ из товара!)
  ('payment_method_1214', 1214, 'Признак способа расчёта', 'line_item', 'Uint8', 'O', 'Полная 100% предоплата до момента передачи предмета расчёта', '1', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Предоплата 100% (код 1)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 28/100)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_method_1214', 1214, 'Признак способа расчёта', 'line_item', 'Uint8', 'O', 'Частичная предоплата до передачи предмета расчёта', '2', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Частичная предоплата (код 2)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 28/100)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_method_1214', 1214, 'Признак способа расчёта', 'line_item', 'Uint8', 'O', 'Аванс (предмет расчёта заранее не определён)', '3', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Аванс (код 3)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 28/100)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_method_1214', 1214, 'Признак способа расчёта', 'line_item', 'Uint8', 'O', 'Полная оплата, в том числе с учётом аванса/предоплаты в момент передачи', '4', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Полный расчёт (код 4)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 28/100)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_method_1214', 1214, 'Признак способа расчёта', 'line_item', 'Uint8', 'O', 'Частичная оплата в момент передачи и последующая оплата в кредит', '5', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Частичный расчёт и кредит (код 5)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 28/100)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_method_1214', 1214, 'Признак способа расчёта', 'line_item', 'Uint8', 'O', 'Передача предмета расчёта без оплаты с последующей оплатой в кредит', '6', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Передача в кредит (код 6)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 28/100)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),
  ('payment_method_1214', 1214, 'Признак способа расчёта', 'line_item', 'Uint8', 'O', 'Оплата предмета расчёта после его передачи с оплатой в кредит', '7', NULL, NULL, ARRAY['1.05','1.1','1.2'], 'Оплата кредита (код 7)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 28/100)', 'Минюст № 61361', DATE '2020-12-21', NULL, FALSE, 'verified', 1),

  -- Тег 2108: Мера количества предмета расчёта (Таблица 110 ФФД 1.2)
  ('measure_unit_2108', 2108, 'Мера количества предмета расчёта', 'line_item', 'Uint8', 'O', 'Обязателен в ФФД 1.2 (шт. / единица)', '0', NULL, NULL, ARRAY['1.2'], 'Штуки / единицы (код 0)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 110)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),
  ('measure_unit_2108', 2108, 'Мера количества предмета расчёта', 'line_item', 'Uint8', 'O', 'Граммы (ФФД 1.2)', '10', NULL, NULL, ARRAY['1.2'], 'Грамм (код 10)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 110)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),
  ('measure_unit_2108', 2108, 'Мера количества предмета расчёта', 'line_item', 'Uint8', 'O', 'Килограммы (ФФД 1.2)', '11', NULL, NULL, ARRAY['1.2'], 'Килограмм (код 11)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 110)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),
  ('measure_unit_2108', 2108, 'Мера количества предмета расчёта', 'line_item', 'Uint8', 'O', 'Литры (ФФД 1.2)', '41', NULL, NULL, ARRAY['1.2'], 'Литр (код 41)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 110)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1),
  ('measure_unit_2108', 2108, 'Мера количества предмета расчёта', 'line_item', 'Uint8', 'O', 'Иные единицы измерения (ФФД 1.2)', '255', NULL, NULL, ARRAY['1.2'], 'Иные единицы измерения (код 255)', 'Приказ ФНС от 14.09.2020 № ЕД-7-20/662@ (Табл. 110)', 'Минюст № 61361', DATE '2021-08-06', NULL, FALSE, 'verified', 1)
ON CONFLICT (registry_kind, code, effective_from) DO NOTHING;

-- ============================================================================
-- SEED 4: RBAC Permissions for Tax Contour (Stage 4B.0 + target 4D codes)
-- ============================================================================
INSERT INTO permissions (code, module, description) VALUES
  ('tax.read', 'taxes', 'Просмотр налогового профиля, режимов, справочника ФФД и журнала Pre-Fiscal Validation'),
  ('tax.configure', 'taxes', 'Настройка налогового профиля ИП, режимов, ставок, патентов, атрибутов ФФД и подтверждение NEEDS_REVIEW'),
  ('tax.recalculate', 'taxes', 'Запуск пересчёта налоговых регистров и корректировок (Stage 4D)'),
  ('tax.export', 'taxes', 'Экспорт налоговых регистров и сверки бухгалтеру (Stage 4D)'),
  ('tax.period.lock', 'taxes', 'Закрытие и аудируемая разблокировка налоговых периодов (Stage 4D)')
ON CONFLICT (code) DO NOTHING;

-- owner & admin receive all tax.* permissions; manager receives tax.read; finance receives tax.read + tax.export; seller/warehouse receive NONE
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON (
  (r.code IN ('owner', 'admin') AND p.code IN ('tax.read', 'tax.configure', 'tax.recalculate', 'tax.export', 'tax.period.lock'))
  OR (r.code = 'manager' AND p.code = 'tax.read')
  OR (r.code = 'finance' AND p.code IN ('tax.read', 'tax.export'))
)
ON CONFLICT DO NOTHING;
