-- ============================================================================
-- Migration 0017: Stage 4C — Financial Management (Operational Management Accounting)
-- Contour Ж: financial_accounts, financial_categories, financial_obligations,
--            payments, payment_allocations, financial_entries
-- Strict scope: accounting_scope = 'management' ONLY (no tax registers / КУДиР / РСБУ).
-- Additive & idempotent. Does NOT touch migrations 0001–0016 or historical CloudShop rows.
-- ============================================================================

-- 1. financial_accounts (денежные счета организации — БЕЗ фиктивных счетов!)
CREATE TABLE IF NOT EXISTS financial_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  opening_balance_date DATE NULL,
  opening_balance_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  linked_cash_register_id UUID NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
  bank_name TEXT NULL,
  account_number_last4 TEXT NULL,
  acquiring_fee_rate_pct NUMERIC(5, 2) NULL,
  acquiring_fee_fixed NUMERIC(14, 2) NULL,
  notes TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID NULL REFERENCES users(id),
  updated_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_financial_accounts_code_nonempty CHECK (length(trim(code)) > 0),
  CONSTRAINT chk_financial_accounts_name_nonempty CHECK (length(trim(name)) > 0),
  CONSTRAINT chk_financial_accounts_type CHECK (
    account_type IN ('cash_register', 'bank_account', 'acquiring_transit', 'other')
  ),
  CONSTRAINT chk_financial_accounts_currency_len CHECK (length(trim(currency)) = 3),
  CONSTRAINT chk_financial_accounts_opening_date_required CHECK (
    opening_balance = 0 OR (opening_balance_confirmed = TRUE AND opening_balance_date IS NOT NULL)
  ),
  CONSTRAINT chk_financial_accounts_acquiring_rate CHECK (
    acquiring_fee_rate_pct IS NULL OR (acquiring_fee_rate_pct >= 0 AND acquiring_fee_rate_pct <= 100)
  ),
  CONSTRAINT chk_financial_accounts_acquiring_fixed CHECK (
    acquiring_fee_fixed IS NULL OR acquiring_fee_fixed >= 0
  ),
  CONSTRAINT chk_financial_accounts_last4 CHECK (
    account_number_last4 IS NULL OR account_number_last4 ~ '^[0-9]{4}$'
  ),
  CONSTRAINT chk_financial_accounts_archive_consistency CHECK (
    (is_active = TRUE AND archived_at IS NULL) OR (is_active = FALSE AND archived_at IS NOT NULL)
  ),
  CONSTRAINT chk_financial_accounts_version_pos CHECK (version >= 1)
);

CREATE INDEX IF NOT EXISTS idx_financial_accounts_active_type
  ON financial_accounts (is_active, account_type, name);

CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_accounts_linked_cash_register
  ON financial_accounts (linked_cash_register_id)
  WHERE linked_cash_register_id IS NOT NULL AND is_active = TRUE;

-- Additive FK from Stage 4B cash_registers.default_cash_account_id -> financial_accounts(id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_cash_registers_default_cash_account_id'
  ) THEN
    ALTER TABLE cash_registers
      ADD CONSTRAINT fk_cash_registers_default_cash_account_id
      FOREIGN KEY (default_cash_account_id) REFERENCES financial_accounts(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- 2. financial_categories (справочник финансовых статей)
CREATE TABLE IF NOT EXISTS financial_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID NULL REFERENCES financial_categories(id) ON DELETE RESTRICT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  category_group TEXT NOT NULL,
  is_operating BOOLEAN NOT NULL DEFAULT TRUE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID NULL REFERENCES users(id),
  updated_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_financial_categories_code_nonempty CHECK (length(trim(code)) > 0),
  CONSTRAINT chk_financial_categories_name_nonempty CHECK (length(trim(name)) > 0),
  CONSTRAINT chk_financial_categories_kind CHECK (kind IN ('income', 'expense')),
  CONSTRAINT chk_financial_categories_group CHECK (
    category_group IN (
      'operating_income',
      'operating_expense',
      'acquiring_fee',
      'other_income',
      'other_expense',
      'settlement'
    )
  ),
  CONSTRAINT chk_financial_categories_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id),
  CONSTRAINT chk_financial_categories_archive_consistency CHECK (
    (is_active = TRUE AND archived_at IS NULL) OR (is_active = FALSE AND archived_at IS NOT NULL)
  ),
  CONSTRAINT chk_financial_categories_version_pos CHECK (version >= 1)
);

CREATE INDEX IF NOT EXISTS idx_financial_categories_kind_active
  ON financial_categories (kind, is_active, name);

-- 3. financial_obligations (дебиторская и кредиторская задолженность, предоплаты, возвраты)
CREATE TABLE IF NOT EXISTS financial_obligations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  obligation_number TEXT NOT NULL UNIQUE,
  obligation_type TEXT NOT NULL,
  counterparty_type TEXT NOT NULL,
  counterparty_id UUID NULL,
  counterparty_name_snapshot TEXT NULL,
  source_document_type TEXT NOT NULL,
  source_document_id UUID NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  amount_total NUMERIC(14, 2) NOT NULL,
  amount_settled NUMERIC(14, 2) NOT NULL DEFAULT 0,
  occurred_at TIMESTAMPTZ NOT NULL,
  due_date DATE NULL,
  status TEXT NOT NULL DEFAULT 'open',
  source TEXT NOT NULL DEFAULT 'erp',
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  comment TEXT NULL,
  idempotency_key TEXT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID NULL REFERENCES users(id),
  updated_by_user_id UUID NULL REFERENCES users(id),
  cancelled_at TIMESTAMPTZ NULL,
  cancelled_by_user_id UUID NULL REFERENCES users(id),
  cancel_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_financial_obligations_type CHECK (
    obligation_type IN (
      'supplier_payable',
      'third_party_expense_payable',
      'customer_receivable',
      'customer_prepayment',
      'customer_refund_payable',
      'supplier_refund_receivable'
    )
  ),
  CONSTRAINT chk_financial_obligations_counterparty_type CHECK (
    counterparty_type IN ('supplier', 'customer', 'other')
  ),
  CONSTRAINT chk_financial_obligations_source_doc_type CHECK (
    source_document_type IN ('purchase_receipt', 'sale', 'return', 'online_order', 'manual')
  ),
  CONSTRAINT chk_financial_obligations_amount_total_pos CHECK (amount_total > 0),
  CONSTRAINT chk_financial_obligations_amount_settled_bounds CHECK (
    amount_settled >= 0 AND amount_settled <= amount_total
  ),
  CONSTRAINT chk_financial_obligations_status CHECK (
    status IN ('open', 'partially_settled', 'settled', 'cancelled')
  ),
  CONSTRAINT chk_financial_obligations_source CHECK (source IN ('erp', 'cloudshop')),
  CONSTRAINT chk_financial_obligations_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  ),
  CONSTRAINT chk_financial_obligations_cancelled_consistency CHECK (
    (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  ),
  CONSTRAINT chk_financial_obligations_version_pos CHECK (version >= 1)
);

-- Prevent duplicate active obligations for the same source document & type
CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_obligations_source_doc_type_active
  ON financial_obligations (source_document_type, source_document_id, obligation_type)
  WHERE source_document_id IS NOT NULL AND status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_financial_obligations_counterparty_status
  ON financial_obligations (counterparty_type, counterparty_id, status);

CREATE INDEX IF NOT EXISTS idx_financial_obligations_overdue
  ON financial_obligations (due_date)
  WHERE status IN ('open', 'partially_settled') AND due_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_financial_obligations_occurred_desc
  ON financial_obligations (occurred_at DESC, status);

-- 4. payments (фактические денежные операции: приход, расход, внутреннее перемещение)
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_number TEXT NOT NULL UNIQUE,
  direction TEXT NOT NULL,
  account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  to_account_id UUID NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  payment_method TEXT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  amount NUMERIC(14, 2) NOT NULL,
  gross_amount NUMERIC(14, 2) NULL,
  acquiring_fee_amount NUMERIC(14, 2) NULL,
  acquiring_fee_status TEXT NOT NULL DEFAULT 'not_applicable',
  acquiring_fee_rate_pct NUMERIC(5, 2) NULL,
  acquiring_discrepancy_amount NUMERIC(14, 2) NULL,
  pos_payment_transaction_id UUID NULL REFERENCES pos_payment_transactions(id) ON DELETE RESTRICT,
  cash_shift_id UUID NULL REFERENCES cash_shifts(id) ON DELETE RESTRICT,
  payment_date TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  counterparty_type TEXT NULL,
  counterparty_id UUID NULL,
  counterparty_name_snapshot TEXT NULL,
  category_id UUID NULL REFERENCES financial_categories(id) ON DELETE RESTRICT,
  purpose TEXT NULL,
  source_document_type TEXT NULL,
  source_document_id UUID NULL,
  idempotency_key TEXT NULL UNIQUE,
  comment TEXT NULL,
  source TEXT NOT NULL DEFAULT 'erp',
  external_id TEXT NULL,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_of_payment_id UUID NULL REFERENCES payments(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id UUID NULL REFERENCES users(id),
  posted_by_user_id UUID NULL REFERENCES users(id),
  posted_at TIMESTAMPTZ NULL,
  cancelled_by_user_id UUID NULL REFERENCES users(id),
  cancelled_at TIMESTAMPTZ NULL,
  cancel_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_payments_direction CHECK (
    direction IN ('inflow', 'outflow', 'internal_transfer')
  ),
  CONSTRAINT chk_payments_transfer_accounts CHECK (
    (direction = 'internal_transfer' AND to_account_id IS NOT NULL AND to_account_id <> account_id)
    OR (direction <> 'internal_transfer' AND to_account_id IS NULL)
  ),
  CONSTRAINT chk_payments_method CHECK (
    payment_method IN ('cash', 'card', 'sbp', 'bank_transfer', 'other')
  ),
  CONSTRAINT chk_payments_amount_pos CHECK (amount > 0),
  CONSTRAINT chk_payments_gross_amount_pos CHECK (gross_amount IS NULL OR gross_amount > 0),
  CONSTRAINT chk_payments_acquiring_fee_nonneg CHECK (
    acquiring_fee_amount IS NULL OR acquiring_fee_amount >= 0
  ),
  CONSTRAINT chk_payments_acquiring_fee_status CHECK (
    acquiring_fee_status IN ('not_applicable', 'factual', 'estimated_not_accounting', 'unknown')
  ),
  CONSTRAINT chk_payments_acquiring_fee_rate CHECK (
    acquiring_fee_rate_pct IS NULL OR (acquiring_fee_rate_pct >= 0 AND acquiring_fee_rate_pct <= 100)
  ),
  CONSTRAINT chk_payments_status CHECK (
    status IN ('draft', 'pending_review', 'posted', 'cancelled')
  ),
  CONSTRAINT chk_payments_counterparty_type CHECK (
    counterparty_type IS NULL OR counterparty_type IN ('supplier', 'customer', 'other')
  ),
  CONSTRAINT chk_payments_source CHECK (source IN ('erp', 'cloudshop')),
  CONSTRAINT chk_payments_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  ),
  CONSTRAINT chk_payments_cancelled_consistency CHECK (
    (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  ),
  CONSTRAINT chk_payments_version_pos CHECK (version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_source_external_id
  ON payments (source, external_id)
  WHERE external_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_pos_tx_active
  ON payments (pos_payment_transaction_id)
  WHERE pos_payment_transaction_id IS NOT NULL AND status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_payments_account_date_desc
  ON payments (account_id, payment_date DESC);

CREATE INDEX IF NOT EXISTS idx_payments_to_account_date_desc
  ON payments (to_account_id, payment_date DESC)
  WHERE to_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_date_direction_status
  ON payments (payment_date DESC, direction, status);

CREATE INDEX IF NOT EXISTS idx_payments_counterparty
  ON payments (counterparty_type, counterparty_id)
  WHERE counterparty_id IS NOT NULL;

-- Additive FK from Stage 4B cash_shift_operations.payment_id -> payments(id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_cash_shift_operations_payment_id'
  ) THEN
    ALTER TABLE cash_shift_operations
      ADD CONSTRAINT fk_cash_shift_operations_payment_id
      FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- 5. payment_allocations (разнесение платежей по обязательствам)
CREATE TABLE IF NOT EXISTS payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  obligation_id UUID NOT NULL REFERENCES financial_obligations(id) ON DELETE RESTRICT,
  allocated_amount NUMERIC(14, 2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  reversed_at TIMESTAMPTZ NULL,
  reversed_by_user_id UUID NULL REFERENCES users(id),
  reverse_reason TEXT NULL,
  created_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_payment_allocations_amount_pos CHECK (allocated_amount > 0),
  CONSTRAINT chk_payment_allocations_status CHECK (status IN ('active', 'reversed')),
  CONSTRAINT chk_payment_allocations_reversed_consistency CHECK (
    (status = 'reversed' AND reversed_at IS NOT NULL)
    OR (status = 'active' AND reversed_at IS NULL)
  )
);

-- One active allocation per (payment, obligation) pair; reversed allocations remain for audit
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_allocations_active_pair
  ON payment_allocations (payment_id, obligation_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_payment_allocations_obligation
  ON payment_allocations (obligation_id, status);

CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment
  ON payment_allocations (payment_id, status);

-- 6. financial_entries (строго управленческие начисления: accounting_scope = 'management')
CREATE TABLE IF NOT EXISTS financial_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date TIMESTAMPTZ NOT NULL,
  accounting_scope TEXT NOT NULL DEFAULT 'management',
  entry_type TEXT NOT NULL,
  valuation_status TEXT NOT NULL DEFAULT 'factual',
  category_id UUID NULL REFERENCES financial_categories(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  source_document_type TEXT NOT NULL,
  source_document_id UUID NOT NULL,
  source TEXT NOT NULL DEFAULT 'erp',
  is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_of_entry_id UUID NULL REFERENCES financial_entries(id) ON DELETE RESTRICT,
  is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE,
  meta JSONB NULL,
  comment TEXT NULL,
  idempotency_key TEXT NULL UNIQUE,
  created_by_user_id UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_financial_entries_scope_management CHECK (accounting_scope = 'management'),
  CONSTRAINT chk_financial_entries_type CHECK (
    entry_type IN (
      'revenue',
      'refund_adjustment',
      'cogs',
      'cogs_refund',
      'acquiring_fee',
      'operating_expense',
      'other_income',
      'other_expense'
    )
  ),
  CONSTRAINT chk_financial_entries_valuation CHECK (
    valuation_status IN ('factual', 'incomplete_cost', 'estimated_not_accounting')
  ),
  CONSTRAINT chk_financial_entries_source_doc_type CHECK (
    source_document_type IN ('sale', 'return', 'payment', 'pos_payment_transaction', 'manual')
  ),
  CONSTRAINT chk_financial_entries_source CHECK (source IN ('erp', 'cloudshop')),
  CONSTRAINT chk_financial_entries_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  ),
  CONSTRAINT chk_financial_entries_reversal_ref CHECK (
    (is_reversal = TRUE AND reversal_of_entry_id IS NOT NULL)
    OR (is_reversal = FALSE AND reversal_of_entry_id IS NULL)
  )
);

-- Idempotent recognition per source document + entry type (non-reversal)
CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_entries_source_doc_type_non_reversal
  ON financial_entries (source_document_type, source_document_id, entry_type)
  WHERE is_reversal = FALSE AND source_document_type <> 'manual';

CREATE INDEX IF NOT EXISTS idx_financial_entries_scope_date_type
  ON financial_entries (accounting_scope, entry_date DESC, entry_type);

CREATE INDEX IF NOT EXISTS idx_financial_entries_source_doc
  ON financial_entries (source_document_type, source_document_id);

-- ============================================================================
-- 7. Immutability & Audit Protection Triggers (BR-003, BR-050, BR-058)
-- ============================================================================

-- 7.1 Protect posted/cancelled payments from physical deletion
CREATE OR REPLACE FUNCTION fn_payments_protect_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('posted', 'cancelled') THEN
      RAISE EXCEPTION 'Physical DELETE of posted or cancelled payment (%) is forbidden (BR-003)', OLD.id
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'posted' AND NEW.status = 'posted' THEN
      IF OLD.amount <> NEW.amount
         OR OLD.direction <> NEW.direction
         OR OLD.account_id <> NEW.account_id
         OR COALESCE(OLD.to_account_id::text, '') <> COALESCE(NEW.to_account_id::text, '')
         OR OLD.payment_date <> NEW.payment_date THEN
        RAISE EXCEPTION 'Cannot mutate core financial fields of posted payment (%) (BR-003)', OLD.id
          USING ERRCODE = '55000';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payments_protect_immutable ON payments;
CREATE TRIGGER trg_payments_protect_immutable
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW
  EXECUTE FUNCTION fn_payments_protect_immutable();

-- 7.2 Forbid physical deletion of payment_allocations (use status = 'reversed')
CREATE OR REPLACE FUNCTION fn_payment_allocations_no_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Physical DELETE of payment_allocations (%) is forbidden; use reversal instead', OLD.id
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_allocations_no_delete ON payment_allocations;
CREATE TRIGGER trg_payment_allocations_no_delete
  BEFORE DELETE ON payment_allocations
  FOR EACH ROW
  EXECUTE FUNCTION fn_payment_allocations_no_delete();

-- 7.3 Strict immutability (append-only) for financial_entries
CREATE OR REPLACE FUNCTION fn_financial_entries_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'financial_entries (%) is append-only; use an explicit reversal entry instead (BR-003)', OLD.id
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_financial_entries_immutable ON financial_entries;
CREATE TRIGGER trg_financial_entries_immutable
  BEFORE UPDATE OR DELETE ON financial_entries
  FOR EACH ROW
  EXECUTE FUNCTION fn_financial_entries_immutable();

-- ============================================================================
-- 8. Extend `v_documents_registry` to include `payments`
-- ============================================================================

CREATE OR REPLACE VIEW v_documents_registry AS
SELECT
  'purchase_receipt'::text AS doc_type,
  pr.id AS doc_id,
  pr.receipt_number AS doc_number,
  pr.received_at AS doc_date,
  pr.status,
  pr.warehouse_id,
  CASE
    WHEN pr.supplier_id IS NOT NULL THEN 'supplier'::text
    ELSE NULL::text
  END AS counterparty_type,
  pr.supplier_id AS counterparty_id,
  pr.total_amount,
  pr.source,
  pr.created_by_user_id
FROM purchase_receipts pr
UNION ALL
SELECT
  'purchase_order'::text AS doc_type,
  po.id AS doc_id,
  po.order_number AS doc_number,
  po.order_date AS doc_date,
  po.status,
  po.warehouse_id,
  'supplier'::text AS counterparty_type,
  po.supplier_id AS counterparty_id,
  po.total_amount,
  po.source,
  po.created_by_user_id
FROM purchase_orders po
UNION ALL
SELECT
  'sale'::text AS doc_type,
  s.id AS doc_id,
  s.sale_number AS doc_number,
  s.sold_at AS doc_date,
  s.status,
  s.warehouse_id,
  CASE
    WHEN s.customer_id IS NOT NULL THEN 'customer'::text
    ELSE NULL::text
  END AS counterparty_type,
  s.customer_id AS counterparty_id,
  s.total_amount,
  s.source,
  s.actor_user_id AS created_by_user_id
FROM sales s
UNION ALL
SELECT
  'return'::text AS doc_type,
  r.id AS doc_id,
  r.return_number AS doc_number,
  r.returned_at AS doc_date,
  r.status,
  r.warehouse_id,
  CASE
    WHEN r.return_type = 'customer_return'::text AND r.customer_id IS NOT NULL THEN 'customer'::text
    WHEN r.return_type = 'supplier_return'::text AND r.supplier_id IS NOT NULL THEN 'supplier'::text
    ELSE NULL::text
  END AS counterparty_type,
  CASE
    WHEN r.return_type = 'customer_return'::text THEN r.customer_id
    WHEN r.return_type = 'supplier_return'::text THEN r.supplier_id
    ELSE NULL::uuid
  END AS counterparty_id,
  r.total_amount,
  r.source,
  r.created_by_user_id
FROM returns r
UNION ALL
SELECT
  'stock_adjustment'::text AS doc_type,
  sa.id AS doc_id,
  sa.document_number AS doc_number,
  sa.occurred_at AS doc_date,
  sa.status,
  sa.warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  NULL::numeric(14,2) AS total_amount,
  sa.source,
  sa.created_by_user_id
FROM stock_adjustments sa
UNION ALL
SELECT
  'stock_transfer'::text AS doc_type,
  st.id AS doc_id,
  st.document_number AS doc_number,
  st.transferred_at AS doc_date,
  st.status,
  st.from_warehouse_id AS warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  st.total_cost AS total_amount,
  st.source,
  st.created_by_user_id
FROM stock_transfers st
UNION ALL
SELECT
  'inventory_count'::text AS doc_type,
  ic.id AS doc_id,
  ic.document_number AS doc_number,
  ic.counted_at AS doc_date,
  ic.status,
  ic.warehouse_id,
  NULL::text AS counterparty_type,
  NULL::uuid AS counterparty_id,
  NULL::numeric(14,2) AS total_amount,
  ic.source,
  ic.created_by_user_id
FROM inventory_counts ic
UNION ALL
SELECT
  'payment'::text AS doc_type,
  p.id AS doc_id,
  p.payment_number AS doc_number,
  p.payment_date AS doc_date,
  p.status,
  NULL::uuid AS warehouse_id,
  p.counterparty_type,
  p.counterparty_id,
  p.amount AS total_amount,
  p.source,
  p.created_by_user_id
FROM payments p;

-- ============================================================================
-- 8b. Extend `document_sequences` for Stage 4C (`payment`, `financial_obligation`)
-- ============================================================================

ALTER TABLE document_sequences
  DROP CONSTRAINT IF EXISTS chk_document_sequences_doc_type;

ALTER TABLE document_sequences
  ADD CONSTRAINT chk_document_sequences_doc_type CHECK (
    doc_type IN (
      'purchase_receipt',
      'sale',
      'return',
      'stock_adjustment',
      'stock_transfer',
      'inventory_count',
      'purchase_order',
      'payment',
      'financial_obligation'
    )
  );

INSERT INTO document_sequences (doc_type, prefix, last_number, updated_at)
VALUES
  ('payment', 'PM', 0, now()),
  ('financial_obligation', 'OB', 0, now())
ON CONFLICT (doc_type) DO NOTHING;

-- ============================================================================
-- 9. System Financial Categories Seed (standard chart — NO fake accounts/payments)
-- ============================================================================

INSERT INTO financial_categories (code, name, kind, category_group, is_operating, is_system)
VALUES
  ('sales_inflow', 'Оплата от покупателей (розница и заказы)', 'income', 'settlement', TRUE, TRUE),
  ('customer_prepayment_in', 'Предоплата от покупателей', 'income', 'settlement', FALSE, TRUE),
  ('supplier_refund_in', 'Возврат средств от поставщиков', 'income', 'settlement', FALSE, TRUE),
  ('other_income', 'Прочие управленческие поступления', 'income', 'other_income', FALSE, TRUE),
  ('supplier_payment_out', 'Оплата поставщикам за товар', 'expense', 'settlement', FALSE, TRUE),
  ('customer_refund_out', 'Возврат денег покупателям', 'expense', 'settlement', TRUE, TRUE),
  ('acquiring_fee', 'Комиссия эквайринга и платёжных систем', 'expense', 'acquiring_fee', TRUE, TRUE),
  ('rent_expense', 'Аренда помещения и торговой точки', 'expense', 'operating_expense', TRUE, TRUE),
  ('utilities_expense', 'Коммунальные услуги и связь', 'expense', 'operating_expense', TRUE, TRUE),
  ('logistics_expense', 'Доставка и логистика (операционные)', 'expense', 'operating_expense', TRUE, TRUE),
  ('marketing_expense', 'Маркетинг и реклама', 'expense', 'operating_expense', TRUE, TRUE),
  ('bank_service_fee', 'Банковское обслуживание (РКО)', 'expense', 'operating_expense', TRUE, TRUE),
  ('other_operating_expense', 'Прочие операционные расходы', 'expense', 'operating_expense', TRUE, TRUE),
  ('other_expense', 'Прочие внеоперационные расходы', 'expense', 'other_expense', FALSE, TRUE)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- 10. RBAC Permissions for Stage 4C (+4 fine-grained finance.* permissions -> 42 total)
-- ============================================================================

INSERT INTO permissions (code, module, description)
VALUES
  ('finance.accounts.manage', 'finance', 'Создание, редактирование и архивирование денежных счетов и финансовых статей'),
  ('finance.payments.post', 'finance', 'Проведение, отмена платежей и внутренние переводы между счетами'),
  ('finance.allocations.manage', 'finance', 'Разнесение платежей по обязательствам и управление взаиморасчётами'),
  ('finance.reports.read', 'finance', 'Просмотр отчётов ДДС, управленческого P&L и валовой маржи')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code IN (
  'finance.accounts.manage',
  'finance.payments.post',
  'finance.allocations.manage',
  'finance.reports.read'
)
WHERE r.code IN ('owner', 'admin', 'finance')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code IN ('finance.read', 'finance.reports.read')
WHERE r.code = 'manager'
ON CONFLICT DO NOTHING;

-- ============================================================================
-- Rollback reference (manual execution only):
--   DROP TRIGGER IF EXISTS trg_financial_entries_immutable ON financial_entries;
--   DROP FUNCTION IF EXISTS fn_financial_entries_immutable();
--   DROP TRIGGER IF EXISTS trg_payment_allocations_no_delete ON payment_allocations;
--   DROP FUNCTION IF EXISTS fn_payment_allocations_no_delete();
--   DROP TRIGGER IF EXISTS trg_payments_protect_immutable ON payments;
--   DROP FUNCTION IF EXISTS fn_payments_protect_immutable();
--   ALTER TABLE cash_shift_operations DROP CONSTRAINT IF EXISTS fk_cash_shift_operations_payment_id;
--   ALTER TABLE cash_registers DROP CONSTRAINT IF EXISTS fk_cash_registers_default_cash_account_id;
--   DROP TABLE IF EXISTS financial_entries, payment_allocations, payments, financial_obligations, financial_categories, financial_accounts;
-- ============================================================================
