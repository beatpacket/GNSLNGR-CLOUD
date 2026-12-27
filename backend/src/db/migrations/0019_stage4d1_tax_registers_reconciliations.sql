-- =============================================================================
-- Migration 0019: Stage 4D.1 — Independent RF Tax Registers, Reconciliations
--                 and Non-KKT NPD Journal (Contour N.2)
--
-- Scope & Invariants:
--   - Creates 7 tables: tax_periods, tax_events, tax_calculation_runs,
--     tax_registers, tax_register_entries, tax_reconciliations,
--     npd_income_receipts.
--   - Uses migration slot 0019 (0018 is already occupied by Stage 4C.2
--     dashboard/events/notifications).
--   - Strictly does NOT mutate warehouse, FIFO, sales, returns, POS, or
--     management finance tables (accounting_scope = 'management').
--   - Does NOT insert any synthetic taxpayer profile, historical CloudShop
--     tax events, or fake NPD receipts.
--   - RBAC permissions tax.recalculate, tax.export, tax.period.lock are
--     already seeded by migration 0015.
--   - Safe to re-run (idempotent DDL where applicable).
--
-- Rollback (manual, ONLY on non-production before any real tax records):
--   DROP TABLE IF EXISTS tax_reconciliations;
--   DROP TABLE IF EXISTS tax_register_entries;
--   DROP TABLE IF EXISTS tax_registers;
--   DROP TABLE IF EXISTS tax_calculation_runs;
--   DROP TABLE IF EXISTS tax_events;
--   DROP TABLE IF EXISTS npd_income_receipts;
--   DROP TABLE IF EXISTS tax_periods;
--   DELETE FROM schema_migrations WHERE filename = '0019_stage4d1_tax_registers_reconciliations.sql';
-- =============================================================================

-- 1. tax_periods
CREATE TABLE IF NOT EXISTS tax_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  period_type TEXT NOT NULL,
  period_code TEXT NOT NULL,
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  locked_by_user_id UUID NULL REFERENCES users(id),
  locked_at TIMESTAMPTZ NULL,
  reopen_reason TEXT NULL,
  created_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_tax_periods_profile_type_code UNIQUE (taxpayer_profile_id, period_type, period_code),
  CONSTRAINT chk_tax_periods_type CHECK (
    period_type IN ('month', 'quarter', 'half_year', 'nine_months', 'year')
  ),
  CONSTRAINT chk_tax_periods_code_nonempty CHECK (length(trim(period_code)) > 0),
  CONSTRAINT chk_tax_periods_dates CHECK (date_to >= date_from),
  CONSTRAINT chk_tax_periods_status CHECK (status IN ('open', 'closed', 'locked'))
);

CREATE INDEX IF NOT EXISTS idx_tax_periods_profile_dates
  ON tax_periods (taxpayer_profile_id, date_from DESC, date_to DESC);

-- 2. npd_income_receipts (strictly non-KKT route under 422-FZ / BR-110)
CREATE TABLE IF NOT EXISTS npd_income_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  source_document_type TEXT NOT NULL,
  source_document_id UUID NOT NULL,
  counterparty_type TEXT NOT NULL,
  operation_amount NUMERIC(14, 2) NOT NULL,
  payment_date DATE NOT NULL,
  applied_rate_pct NUMERIC(5, 2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_manual_registration',
  external_receipt_uuid TEXT NULL,
  registered_at TIMESTAMPTZ NULL,
  cancelled_reason TEXT NULL,
  note TEXT NULL,
  created_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_npd_income_receipts_doc_type CHECK (
    source_document_type IN ('sale', 'return')
  ),
  CONSTRAINT chk_npd_income_receipts_counterparty CHECK (
    counterparty_type IN ('individual', 'legal_entity', 'ip')
  ),
  CONSTRAINT chk_npd_income_receipts_amount_pos CHECK (operation_amount > 0),
  CONSTRAINT chk_npd_income_receipts_rate CHECK (applied_rate_pct IN (4.00, 6.00)),
  CONSTRAINT chk_npd_income_receipts_status CHECK (
    status IN (
      'pending_manual_registration',
      'registered_externally',
      'cancelled_externally',
      'blocked_resale'
    )
  ),
  CONSTRAINT chk_npd_income_receipts_external_uuid CHECK (
    status <> 'registered_externally' OR (external_receipt_uuid IS NOT NULL AND length(trim(external_receipt_uuid)) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_npd_income_receipts_source_active
  ON npd_income_receipts (source_document_type, source_document_id)
  WHERE status <> 'cancelled_externally';

CREATE INDEX IF NOT EXISTS idx_npd_income_receipts_profile_payment_date
  ON npd_income_receipts (taxpayer_profile_id, payment_date DESC, status);

-- 3. tax_events (append-only ledger of tax facts; 3 distinct dates per BR-105)
CREATE TABLE IF NOT EXISTS tax_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  operation_date TIMESTAMPTZ NOT NULL,
  payment_date TIMESTAMPTZ NULL,
  recognition_date DATE NULL,
  amount NUMERIC(14, 2) NOT NULL,
  vat_amount NUMERIC(14, 2) NULL,
  tax_regime_id UUID NOT NULL REFERENCES tax_regimes(id) ON DELETE RESTRICT,
  tax_regime_version_id UUID NOT NULL REFERENCES tax_regime_versions(id) ON DELETE RESTRICT,
  tax_vat_profile_id UUID NULL REFERENCES tax_vat_profiles(id) ON DELETE RESTRICT,
  patent_id UUID NULL REFERENCES tax_patents(id) ON DELETE RESTRICT,
  activity_type_id UUID NULL REFERENCES tax_activity_types(id) ON DELETE RESTRICT,
  source_document_type TEXT NOT NULL,
  source_document_id UUID NOT NULL,
  source_line_id UUID NULL,
  fiscal_receipt_id UUID NULL REFERENCES fiscal_receipts(id) ON DELETE RESTRICT,
  npd_income_receipt_id UUID NULL REFERENCES npd_income_receipts(id) ON DELETE RESTRICT,
  rule_resolution_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_of_event_id UUID NULL REFERENCES tax_events(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  source_origin TEXT NOT NULL DEFAULT 'erp',
  created_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_events_type CHECK (
    event_type IN (
      'income',
      'income_reversal',
      'prepayment_income',
      'expense_goods_resale',
      'expense_other',
      'expense_acquiring_fee',
      'expense_reversal',
      'non_deductible_writeoff',
      'patent_event'
    )
  ),
  CONSTRAINT chk_tax_events_origin CHECK (source_origin IN ('erp', 'manual_adjustment')),
  CONSTRAINT chk_tax_events_no_self_reversal CHECK (
    reversal_of_event_id IS NULL OR reversal_of_event_id <> id
  ),
  CONSTRAINT chk_tax_events_fiscal_or_npd_exclusive CHECK (
    NOT (fiscal_receipt_id IS NOT NULL AND npd_income_receipt_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_tax_events_profile_recognition_regime
  ON tax_events (taxpayer_profile_id, recognition_date, tax_regime_id);

CREATE INDEX IF NOT EXISTS idx_tax_events_source_doc
  ON tax_events (source_document_type, source_document_id);

-- 4. tax_calculation_runs (versioned calculation snapshots per tax period)
CREATE TABLE IF NOT EXISTS tax_calculation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  taxpayer_profile_id UUID NOT NULL REFERENCES taxpayer_profiles(id) ON DELETE RESTRICT,
  tax_period_id UUID NOT NULL REFERENCES tax_periods(id) ON DELETE RESTRICT,
  run_kind TEXT NOT NULL DEFAULT 'regular',
  status TEXT NOT NULL DEFAULT 'completed',
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  supersedes_run_id UUID NULL REFERENCES tax_calculation_runs(id) ON DELETE RESTRICT,
  input_watermark_at TIMESTAMPTZ NOT NULL,
  summary_json JSONB NULL,
  reason TEXT NULL,
  triggered_by_user_id UUID NULL REFERENCES users(id),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ NULL,
  error_message TEXT NULL,
  CONSTRAINT chk_tax_calculation_runs_kind CHECK (
    run_kind IN ('regular', 'recalculation', 'correction', 'patent_loss_recalc')
  ),
  CONSTRAINT chk_tax_calculation_runs_status CHECK (
    status IN ('queued', 'running', 'completed', 'failed')
  ),
  CONSTRAINT chk_tax_calculation_runs_no_self_supersede CHECK (
    supersedes_run_id IS NULL OR supersedes_run_id <> id
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_tax_calculation_runs_current_per_period
  ON tax_calculation_runs (tax_period_id)
  WHERE is_current = TRUE;

CREATE INDEX IF NOT EXISTS idx_tax_calculation_runs_period_started
  ON tax_calculation_runs (tax_period_id, started_at DESC);

-- 5. tax_registers (immutable header snapshot per calculation run)
CREATE TABLE IF NOT EXISTS tax_registers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_period_id UUID NOT NULL REFERENCES tax_periods(id) ON DELETE RESTRICT,
  calculation_run_id UUID NOT NULL REFERENCES tax_calculation_runs(id) ON DELETE RESTRICT,
  register_type TEXT NOT NULL,
  tax_regime_id UUID NULL REFERENCES tax_regimes(id) ON DELETE RESTRICT,
  totals_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  format_version TEXT NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_registers_type CHECK (
    register_type IN (
      'kudir_usn',
      'kud_psn',
      'separate_accounting',
      'resale_pending_expenses',
      'kudir_osno_v2',
      'kudir_eshn_v2',
      'vat_sales_book_v2',
      'vat_purchases_book_v2'
    )
  ),
  CONSTRAINT chk_tax_registers_format_nonempty CHECK (length(trim(format_version)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_tax_registers_period_type_run
  ON tax_registers (tax_period_id, register_type, calculation_run_id);

-- 6. tax_register_entries (line-level traceability to source documents)
CREATE TABLE IF NOT EXISTS tax_register_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_register_id UUID NOT NULL REFERENCES tax_registers(id) ON DELETE RESTRICT,
  tax_event_id UUID NULL REFERENCES tax_events(id) ON DELETE RESTRICT,
  entry_seq INTEGER NOT NULL,
  entry_date DATE NOT NULL,
  doc_basis_text TEXT NOT NULL,
  description TEXT NOT NULL,
  income_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  expense_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  pending_expense_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  allocation_share_pct NUMERIC(7, 4) NULL,
  deductibility_status TEXT NOT NULL,
  meta_json JSONB NULL,
  CONSTRAINT uq_tax_register_entries_register_seq UNIQUE (tax_register_id, entry_seq),
  CONSTRAINT chk_tax_register_entries_seq_pos CHECK (entry_seq >= 1),
  CONSTRAINT chk_tax_register_entries_deductibility CHECK (
    deductibility_status IN ('deductible', 'non_deductible', 'pending', 'allocated')
  )
);

CREATE INDEX IF NOT EXISTS idx_tax_register_entries_register_date
  ON tax_register_entries (tax_register_id, entry_date);

-- 7. tax_reconciliations (ERP <-> KKT/OFD <-> bank / limits / unknown outcomes)
CREATE TABLE IF NOT EXISTS tax_reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_period_id UUID NOT NULL REFERENCES tax_periods(id) ON DELETE RESTRICT,
  reconciliation_type TEXT NOT NULL,
  status TEXT NOT NULL,
  expected_amount NUMERIC(14, 2) NULL,
  actual_amount NUMERIC(14, 2) NULL,
  diff_amount NUMERIC(14, 2) NULL,
  details_json JSONB NULL,
  resolved_by_user_id UUID NULL REFERENCES users(id),
  resolved_at TIMESTAMPTZ NULL,
  resolution_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tax_reconciliations_type CHECK (
    reconciliation_type IN (
      'erp_vs_kkt_ofd',
      'erp_vs_bank',
      'income_limits',
      'patent_threshold',
      'separate_accounting_shares',
      'unknown_fiscal_outcomes'
    )
  ),
  CONSTRAINT chk_tax_reconciliations_status CHECK (
    status IN ('matched', 'warning', 'discrepancy', 'resolved')
  )
);

CREATE INDEX IF NOT EXISTS idx_tax_reconciliations_period_status_type
  ON tax_reconciliations (tax_period_id, status, reconciliation_type);

-- Immutability triggers (append-only tax_events and tax_register_entries)
CREATE OR REPLACE FUNCTION fn_tax_events_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'tax_events is append-only: % is forbidden (use reversal events)', TG_OP
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_tax_events_immutable ON tax_events;
CREATE TRIGGER trg_tax_events_immutable
  BEFORE UPDATE OR DELETE ON tax_events
  FOR EACH ROW
  EXECUTE FUNCTION fn_tax_events_immutable();

CREATE OR REPLACE FUNCTION fn_tax_register_entries_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'tax_register_entries is immutable: % is forbidden (create a new calculation run)', TG_OP
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_tax_register_entries_immutable ON tax_register_entries;
CREATE TRIGGER trg_tax_register_entries_immutable
  BEFORE UPDATE OR DELETE ON tax_register_entries
  FOR EACH ROW
  EXECUTE FUNCTION fn_tax_register_entries_immutable();
