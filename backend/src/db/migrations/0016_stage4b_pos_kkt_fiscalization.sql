-- ============================================================================
-- GNSL CLOUD — Migration 0016: Stage 4B POS, KKT Registrations, Cash Shifts,
-- Fiscal Receipts, Transactional Outbox (fiscal_attempts), and Fiscal Jobs
-- ============================================================================
-- Strictly additive & idempotent migration.
-- Zero modifications to migrations 0001–0015 or historical CloudShop/Stage 4A rows.
--
-- Scope boundaries strictly enforced:
--   - Creates the 8 Contour M tables designed in docs/05-database.md:
--       1. cash_registers
--       2. kkt_registrations
--       3. cash_shifts
--       4. cash_shift_operations
--       5. pos_payment_transactions
--       6. fiscal_receipts
--       7. fiscal_attempts
--       8. fiscal_jobs
--   - Adds nullable FK constraints from sales.cash_shift_id, returns.cash_shift_id,
--     and tax_regime_assignments.cash_register_id without altering historical rows.
--   - Seeds 5 POS/KKT RBAC permissions + role mappings and 3 system_settings flags.
--   - Does NOT create any fake cash_registers, kkt_registrations, or fiscal_receipts.
--   - Does NOT store plaintext KKT secrets or passwords in any table.
--
-- Rollback plan (manual, only before production fiscal data exists):
--   ALTER TABLE IF EXISTS tax_regime_assignments DROP CONSTRAINT IF EXISTS fk_tax_regime_assignments_cash_register;
--   ALTER TABLE IF EXISTS returns DROP CONSTRAINT IF EXISTS fk_returns_cash_shift;
--   ALTER TABLE IF EXISTS sales DROP CONSTRAINT IF EXISTS fk_sales_cash_shift;
--   DROP TABLE IF EXISTS fiscal_jobs CASCADE;
--   DROP TABLE IF EXISTS fiscal_attempts CASCADE;
--   DROP TABLE IF EXISTS fiscal_receipts CASCADE;
--   DROP TABLE IF EXISTS pos_payment_transactions CASCADE;
--   DROP TABLE IF EXISTS cash_shift_operations CASCADE;
--   DROP TABLE IF EXISTS cash_shifts CASCADE;
--   DROP TABLE IF EXISTS kkt_registrations CASCADE;
--   DROP TABLE IF EXISTS cash_registers CASCADE;
--   DROP FUNCTION IF EXISTS trg_pos_fiscal_receipts_protect_immutable();
--   DROP FUNCTION IF EXISTS trg_pos_fiscal_attempts_protect_immutable();
--   DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'pos.%');
--   DELETE FROM permissions WHERE code LIKE 'pos.%';
--   DELETE FROM system_settings WHERE key IN ('pos_web_enabled', 'pos_windows_enabled', 'pos_fiscal_mode');
--   DELETE FROM schema_migrations WHERE filename = '0016_stage4b_pos_kkt_fiscalization.sql';
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. cash_registers
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_registers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  location_address TEXT,
  default_cash_account_id UUID,
  hardware_profile JSONB,
  fiscal_device_meta JSONB,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID REFERENCES users(id),
  updated_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cash_registers_code_nonempty CHECK (length(trim(code)) > 0),
  CONSTRAINT chk_cash_registers_name_nonempty CHECK (length(trim(name)) > 0),
  CONSTRAINT chk_cash_registers_version_pos CHECK (version >= 1)
);

CREATE INDEX IF NOT EXISTS idx_cash_registers_warehouse_active
  ON cash_registers (warehouse_id, is_active);

-- ----------------------------------------------------------------------------
-- 2. kkt_registrations (tag 1062 registered SNO bitmask, FN, FFD, capabilities)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kkt_registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_register_id UUID NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
  rnm TEXT NOT NULL,
  serial_number TEXT NOT NULL,
  fn_serial TEXT NOT NULL,
  vendor_name TEXT NOT NULL,
  model_name TEXT NOT NULL,
  adapter_type TEXT NOT NULL DEFAULT 'unconfigured',
  connection_mode TEXT NOT NULL DEFAULT 'unconfigured',
  connection_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ffd_version TEXT NOT NULL,
  firmware_version TEXT,
  registered_sno_mask_1062 SMALLINT NOT NULL,
  supports_vat_22 BOOLEAN NOT NULL DEFAULT FALSE,
  supports_ausn_bits BOOLEAN NOT NULL DEFAULT FALSE,
  supports_marking BOOLEAN NOT NULL DEFAULT FALSE,
  valid_from DATE NOT NULL,
  valid_to DATE,
  status TEXT NOT NULL DEFAULT 'unverified',
  last_health_check_at TIMESTAMPTZ,
  last_health_status TEXT NOT NULL DEFAULT 'unknown',
  last_health_message TEXT,
  verified_at TIMESTAMPTZ,
  verified_by_user_id UUID REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID REFERENCES users(id),
  updated_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_kkt_registrations_rnm_nonempty CHECK (length(trim(rnm)) >= 8),
  CONSTRAINT chk_kkt_registrations_serial_nonempty CHECK (length(trim(serial_number)) >= 4),
  CONSTRAINT chk_kkt_registrations_fn_nonempty CHECK (length(trim(fn_serial)) >= 6),
  CONSTRAINT chk_kkt_registrations_ffd_version CHECK (ffd_version IN ('1.05', '1.1', '1.2')),
  CONSTRAINT chk_kkt_registrations_sno_mask_bounds CHECK (
    registered_sno_mask_1062 >= 0 AND registered_sno_mask_1062 <= 255
  ),
  CONSTRAINT chk_kkt_registrations_dates CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT chk_kkt_registrations_status CHECK (
    status IN ('active', 're_registration_required', 'expired', 'suspended', 'unverified')
  ),
  CONSTRAINT chk_kkt_registrations_adapter_type CHECK (
    adapter_type IN (
      'unconfigured',
      'atol_web_v5_planned',
      'shtrih_m_planned',
      'evotor_planned',
      'custom_bridge_planned'
    )
  ),
  CONSTRAINT chk_kkt_registrations_connection_mode CHECK (
    connection_mode IN ('unconfigured', 'local_usb', 'lan_tcp', 'cloud_kkt', 'windows_bridge')
  ),
  CONSTRAINT chk_kkt_registrations_health_status CHECK (
    last_health_status IN ('unknown', 'online', 'offline', 'error', 'not_configured')
  ),
  CONSTRAINT chk_kkt_registrations_version_pos CHECK (version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_kkt_registrations_single_active_per_register
  ON kkt_registrations (cash_register_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_kkt_registrations_register_status
  ON kkt_registrations (cash_register_id, status, valid_from DESC);

-- ----------------------------------------------------------------------------
-- 3. cash_shifts (strictly at most one open shift per cash register)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_register_id UUID NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
  kkt_registration_id UUID REFERENCES kkt_registrations(id) ON DELETE RESTRICT,
  shift_number INTEGER NOT NULL,
  kkt_shift_number INTEGER,
  kkt_shift_state TEXT NOT NULL DEFAULT 'not_verified',
  opened_by_user_id UUID NOT NULL REFERENCES users(id),
  closed_by_user_id UUID REFERENCES users(id),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  max_duration_hours SMALLINT NOT NULL DEFAULT 24,
  opening_cash NUMERIC(14, 2) NOT NULL DEFAULT 0,
  expected_cash NUMERIC(14, 2),
  actual_cash NUMERIC(14, 2),
  cash_diff NUMERIC(14, 2),
  kkt_report_json JSONB,
  reconciliation_status TEXT NOT NULL DEFAULT 'not_reconciled',
  status TEXT NOT NULL DEFAULT 'open',
  closing_note TEXT,
  idempotency_key TEXT UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cash_shifts_number_pos CHECK (shift_number >= 1),
  CONSTRAINT chk_cash_shifts_max_hours_pos CHECK (max_duration_hours >= 1 AND max_duration_hours <= 48),
  CONSTRAINT chk_cash_shifts_opening_cash_nonneg CHECK (opening_cash >= 0),
  CONSTRAINT chk_cash_shifts_actual_cash_nonneg CHECK (actual_cash IS NULL OR actual_cash >= 0),
  CONSTRAINT chk_cash_shifts_status CHECK (status IN ('open', 'closed')),
  CONSTRAINT chk_cash_shifts_closed_consistency CHECK (
    (status = 'open' AND closed_at IS NULL) OR (status = 'closed' AND closed_at IS NOT NULL)
  ),
  CONSTRAINT chk_cash_shifts_kkt_state CHECK (
    kkt_shift_state IN ('not_verified', 'opened_on_kkt', 'closed_on_kkt', 'kkt_unavailable', 'mismatch')
  ),
  CONSTRAINT chk_cash_shifts_reconciliation_status CHECK (
    reconciliation_status IN ('not_reconciled', 'matched', 'discrepancy', 'kkt_unavailable')
  ),
  CONSTRAINT chk_cash_shifts_version_pos CHECK (version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_shifts_single_open_per_register
  ON cash_shifts (cash_register_id)
  WHERE status = 'open';

CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_shifts_register_number
  ON cash_shifts (cash_register_id, shift_number);

CREATE INDEX IF NOT EXISTS idx_cash_shifts_opened_desc
  ON cash_shifts (cash_register_id, opened_at DESC);

-- ----------------------------------------------------------------------------
-- 4. cash_shift_operations (cash_in / cash_out)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_shift_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_shift_id UUID NOT NULL REFERENCES cash_shifts(id) ON DELETE RESTRICT,
  operation_type TEXT NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  reason TEXT NOT NULL,
  payment_id UUID,
  actor_user_id UUID NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cash_shift_ops_type CHECK (operation_type IN ('cash_in', 'cash_out')),
  CONSTRAINT chk_cash_shift_ops_amount_pos CHECK (amount > 0),
  CONSTRAINT chk_cash_shift_ops_reason_nonempty CHECK (length(trim(reason)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_cash_shift_ops_shift_created
  ON cash_shift_operations (cash_shift_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. pos_payment_transactions (decouples sale/return document from payment legs)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pos_payment_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_shift_id UUID NOT NULL REFERENCES cash_shifts(id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL,
  document_id UUID NOT NULL,
  payment_method TEXT NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  terminal_provider TEXT,
  external_tx_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  meta JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_pos_payment_doc_type CHECK (document_type IN ('sale', 'return')),
  CONSTRAINT chk_pos_payment_method CHECK (payment_method IN ('cash', 'card', 'sbp')),
  CONSTRAINT chk_pos_payment_amount_pos CHECK (amount > 0),
  CONSTRAINT chk_pos_payment_status CHECK (status IN ('pending', 'confirmed', 'failed', 'refunded'))
);

CREATE INDEX IF NOT EXISTS idx_pos_payments_doc
  ON pos_payment_transactions (document_type, document_id);

CREATE INDEX IF NOT EXISTS idx_pos_payments_shift
  ON pos_payment_transactions (cash_shift_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 6. fiscal_receipts (immutable 16-item tax_snapshot_json + fiscal status)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fiscal_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type TEXT NOT NULL,
  document_id UUID NOT NULL,
  original_fiscal_receipt_id UUID REFERENCES fiscal_receipts(id) ON DELETE RESTRICT,
  cash_shift_id UUID REFERENCES cash_shifts(id) ON DELETE RESTRICT,
  kkt_registration_id UUID REFERENCES kkt_registrations(id) ON DELETE RESTRICT,
  pre_fiscal_validation_log_id UUID REFERENCES pre_fiscal_validation_logs(id) ON DELETE RESTRICT,
  receipt_kind TEXT NOT NULL,
  fiscal_status TEXT NOT NULL,
  correction_basis_json JSONB,
  total_amount NUMERIC(14, 2) NOT NULL,
  fn_number TEXT,
  fd_number TEXT,
  fpd_code TEXT,
  ofd_url TEXT,
  fiscal_document_datetime TIMESTAMPTZ,
  tax_snapshot_json JSONB,
  idempotency_key TEXT UNIQUE,
  fiscalized_at TIMESTAMPTZ,
  raw_response JSONB,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_fiscal_receipts_doc_type CHECK (document_type IN ('sale', 'return')),
  CONSTRAINT chk_fiscal_receipts_kind CHECK (
    receipt_kind IN ('sell', 'sell_refund', 'non_fiscal_slip', 'correction')
  ),
  CONSTRAINT chk_fiscal_receipts_status CHECK (
    fiscal_status IN (
      'not_required',
      'blocked_validation',
      'pending',
      'processing',
      'unknown_outcome',
      'requires_reconciliation',
      'fiscalized',
      'failed',
      'failed_before_dispatch'
    )
  ),
  CONSTRAINT chk_fiscal_receipts_total_nonneg CHECK (total_amount >= 0),
  CONSTRAINT chk_fiscal_receipts_correction_basis CHECK (
    receipt_kind <> 'correction' OR correction_basis_json IS NOT NULL
  ),
  CONSTRAINT chk_fiscal_receipts_fiscalized_requisites CHECK (
    fiscal_status <> 'fiscalized' OR (
      fn_number IS NOT NULL AND fd_number IS NOT NULL AND fpd_code IS NOT NULL AND fiscalized_at IS NOT NULL
    )
  ),
  CONSTRAINT chk_fiscal_receipts_version_pos CHECK (version >= 1)
);

-- Prevents duplicate active or already-fiscalized receipts for the same ERP sale/return
CREATE UNIQUE INDEX IF NOT EXISTS uq_fiscal_receipts_active_doc_kind
  ON fiscal_receipts (document_type, document_id, receipt_kind)
  WHERE fiscal_status IN (
    'pending',
    'processing',
    'unknown_outcome',
    'requires_reconciliation',
    'fiscalized'
  );

CREATE INDEX IF NOT EXISTS idx_fiscal_receipts_doc
  ON fiscal_receipts (document_type, document_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fiscal_receipts_status
  ON fiscal_receipts (fiscal_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fiscal_receipts_shift
  ON fiscal_receipts (cash_shift_id, created_at DESC)
  WHERE cash_shift_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 7. fiscal_attempts (Transactional Outbox + BR-111 unknown_outcome protection)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fiscal_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fiscal_receipt_id UUID NOT NULL REFERENCES fiscal_receipts(id) ON DELETE RESTRICT,
  attempt_no INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_sha256 CHAR(64) NOT NULL,
  request_payload_json JSONB NOT NULL,
  adapter_type TEXT NOT NULL,
  dispatch_state TEXT NOT NULL,
  sent_at TIMESTAMPTZ,
  ack_at TIMESTAMPTZ,
  error_code TEXT,
  error_message TEXT,
  raw_response_json JSONB,
  reconciled_by_user_id UUID REFERENCES users(id),
  reconciled_at TIMESTAMPTZ,
  reconciliation_note TEXT,
  reconciliation_proof_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_fiscal_attempts_no_pos CHECK (attempt_no >= 1),
  CONSTRAINT chk_fiscal_attempts_sha256_len CHECK (length(request_sha256) = 64),
  CONSTRAINT chk_fiscal_attempts_dispatch_state CHECK (
    dispatch_state IN (
      'pending',
      'processing',
      'sent_awaiting_ack',
      'confirmed',
      'failed_before_dispatch',
      'rejected_before_fd',
      'unknown_outcome',
      'requires_reconciliation',
      'reconciled_confirmed',
      'reconciled_not_fiscalized'
    )
  ),
  CONSTRAINT chk_fiscal_attempts_reconciliation_fields CHECK (
    dispatch_state NOT IN ('reconciled_confirmed', 'reconciled_not_fiscalized')
    OR (reconciled_by_user_id IS NOT NULL AND reconciled_at IS NOT NULL AND length(trim(coalesce(reconciliation_note, ''))) >= 5)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fiscal_attempts_receipt_attempt_no
  ON fiscal_attempts (fiscal_receipt_id, attempt_no);

-- Hard PostgreSQL guard (BR-111): cannot create a second attempt while one is in-flight or unknown
CREATE UNIQUE INDEX IF NOT EXISTS uq_fiscal_attempts_single_unresolved
  ON fiscal_attempts (fiscal_receipt_id)
  WHERE dispatch_state IN (
    'pending',
    'processing',
    'sent_awaiting_ack',
    'unknown_outcome',
    'requires_reconciliation'
  );

CREATE INDEX IF NOT EXISTS idx_fiscal_attempts_state_created
  ON fiscal_attempts (dispatch_state, created_at DESC);

-- ----------------------------------------------------------------------------
-- 8. fiscal_jobs (async reconciliation / dispatch queue tracking)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fiscal_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fiscal_receipt_id UUID NOT NULL REFERENCES fiscal_receipts(id) ON DELETE RESTRICT,
  fiscal_attempt_id UUID REFERENCES fiscal_attempts(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts SMALLINT NOT NULL DEFAULT 0,
  last_error TEXT,
  next_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_fiscal_jobs_status CHECK (
    status IN ('pending', 'processing', 'completed', 'awaiting_reconciliation', 'failed_before_dispatch')
  ),
  CONSTRAINT chk_fiscal_jobs_attempts_nonneg CHECK (attempts >= 0)
);

CREATE INDEX IF NOT EXISTS idx_fiscal_jobs_status_next_run
  ON fiscal_jobs (status, next_run_at ASC NULLS FIRST);

CREATE INDEX IF NOT EXISTS idx_fiscal_jobs_receipt
  ON fiscal_jobs (fiscal_receipt_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 9. Immutability Triggers (BR-103 / BR-107 / BR-111)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_pos_fiscal_receipts_protect_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Physical deletion of fiscal_receipts is forbidden (BR-103/BR-111)';
  END IF;

  IF OLD.tax_snapshot_json IS NOT NULL AND NEW.tax_snapshot_json IS DISTINCT FROM OLD.tax_snapshot_json THEN
    RAISE EXCEPTION 'fiscal_receipts.tax_snapshot_json is immutable once recorded (BR-103/BR-107)';
  END IF;

  IF OLD.fiscal_status = 'fiscalized' THEN
    IF NEW.fiscal_status IS DISTINCT FROM OLD.fiscal_status
       OR NEW.fn_number IS DISTINCT FROM OLD.fn_number
       OR NEW.fd_number IS DISTINCT FROM OLD.fd_number
       OR NEW.fpd_code IS DISTINCT FROM OLD.fpd_code
       OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
       OR NEW.document_id IS DISTINCT FROM OLD.document_id
       OR NEW.document_type IS DISTINCT FROM OLD.document_type THEN
      RAISE EXCEPTION 'Fiscalized receipt core requisites cannot be modified (BR-107/BR-111)';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fiscal_receipts_protect_immutable ON fiscal_receipts;
CREATE TRIGGER trg_fiscal_receipts_protect_immutable
  BEFORE UPDATE OR DELETE ON fiscal_receipts
  FOR EACH ROW
  EXECUTE FUNCTION trg_pos_fiscal_receipts_protect_immutable();

CREATE OR REPLACE FUNCTION trg_pos_fiscal_attempts_protect_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Physical deletion of fiscal_attempts is forbidden (BR-111)';
  END IF;

  IF NEW.fiscal_receipt_id IS DISTINCT FROM OLD.fiscal_receipt_id
     OR NEW.attempt_no IS DISTINCT FROM OLD.attempt_no
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.request_sha256 IS DISTINCT FROM OLD.request_sha256
     OR NEW.request_payload_json IS DISTINCT FROM OLD.request_payload_json THEN
    RAISE EXCEPTION 'fiscal_attempts immutable outbox envelope cannot be altered (BR-111)';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fiscal_attempts_protect_immutable ON fiscal_attempts;
CREATE TRIGGER trg_fiscal_attempts_protect_immutable
  BEFORE UPDATE OR DELETE ON fiscal_attempts
  FOR EACH ROW
  EXECUTE FUNCTION trg_pos_fiscal_attempts_protect_immutable();

-- ----------------------------------------------------------------------------
-- 10. Additive Foreign Keys on existing nullable columns (zero data changes)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_sales_cash_shift'
  ) THEN
    ALTER TABLE sales
      ADD CONSTRAINT fk_sales_cash_shift
      FOREIGN KEY (cash_shift_id) REFERENCES cash_shifts(id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_returns_cash_shift'
  ) THEN
    ALTER TABLE returns
      ADD CONSTRAINT fk_returns_cash_shift
      FOREIGN KEY (cash_shift_id) REFERENCES cash_shifts(id) ON DELETE RESTRICT;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables WHERE table_name = 'tax_regime_assignments'
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_tax_regime_assignments_cash_register'
  ) THEN
    ALTER TABLE tax_regime_assignments
      ADD CONSTRAINT fk_tax_regime_assignments_cash_register
      FOREIGN KEY (cash_register_id) REFERENCES cash_registers(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 11. System Settings (Stage 4B POS flags — safe defaults)
-- ----------------------------------------------------------------------------
INSERT INTO system_settings (key, value_json, description)
VALUES
  ('pos_web_enabled', 'true'::jsonb, 'Включение Web POS рабочего места кассира (Stage 4B)'),
  ('pos_windows_enabled', 'false'::jsonb, 'Флаг подключения Windows POS клиента к /api/v1/pos/* (Stage 4B)'),
  ('pos_fiscal_mode', '"disabled_dev"'::jsonb, 'Режим фискализации POS: disabled_dev | adapter_active (Stage 4B)')
ON CONFLICT (key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 12. RBAC Permissions (5 new Stage 4B permissions -> 38 total)
-- ----------------------------------------------------------------------------
INSERT INTO permissions (code, module, description)
VALUES
  ('pos.operate', 'pos', 'Работа кассира в POS: корзина, поиск товаров, оформление розничной продажи и просмотр текущей смены'),
  ('pos.shift.manage', 'pos', 'Открытие и закрытие кассовых смен, внесение и изъятие наличных, сверка смены'),
  ('pos.fiscal.read', 'pos', 'Просмотр фискальных чеков, попыток фискализации, статусов ККТ и очереди сверки'),
  ('pos.kkt.manage', 'pos', 'Регистрация и настройка касс, карточек ККТ (1062/ФФД/ФН) и проверка состояния связи ККТ'),
  ('pos.fiscal.reconcile', 'pos', 'Разбор и сверка неопределённых исходов ККТ (unknown_outcome), запуск безопасного повтора')
ON CONFLICT (code) DO NOTHING;

-- owner & admin: all 5 POS/KKT permissions
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.code IN ('owner', 'admin')
  AND p.code IN (
    'pos.operate',
    'pos.shift.manage',
    'pos.fiscal.read',
    'pos.kkt.manage',
    'pos.fiscal.reconcile'
  )
ON CONFLICT DO NOTHING;

-- manager: operate, shift manage, fiscal read (NO pos.kkt.manage, NO pos.fiscal.reconcile)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.code = 'manager'
  AND p.code IN ('pos.operate', 'pos.shift.manage', 'pos.fiscal.read')
ON CONFLICT DO NOTHING;

-- seller (cashier): operate & shift manage ONLY (NO kkt.manage, NO fiscal.reconcile, NO fiscal admin)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.code = 'seller'
  AND p.code IN ('pos.operate', 'pos.shift.manage')
ON CONFLICT DO NOTHING;

-- finance: fiscal read & reconcile (NO kkt.manage, NO cashier operate)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.code = 'finance'
  AND p.code IN ('pos.fiscal.read', 'pos.fiscal.reconcile')
ON CONFLICT DO NOTHING;
