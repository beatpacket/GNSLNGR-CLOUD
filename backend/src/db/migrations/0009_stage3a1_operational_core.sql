-- ============================================================================
-- GNSL CLOUD — Migration 0009: Stage 3A.1 Operational Core
-- Strictly additive schema migration:
--   1. stock_movements: reversal linkage (is_reversal, reversal_of_movement_id),
--      pre-cutover test marker (is_pre_cutover_test), single-reversal unique index,
--      fixed ERP doc-item unique index excluding reversals, immutability trigger.
--   2. document_sequences: atomic monotonic document numbering per doc_type.
--   3. Document tables (purchase_receipts, sales, returns, stock_adjustments):
--      additive lifecycle metadata (posted_by_user_id, cancelled_at,
--      cancelled_by_user_id, cancel_reason, is_pre_cutover_test).
-- Zero modifications to existing historical source = 'cloudshop' rows.
-- ============================================================================

-- 1. stock_movements: reversal & pre-cutover test tagging
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reversal_of_movement_id UUID REFERENCES stock_movements(id),
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS chk_stock_movements_reversal_consistency,
  ADD CONSTRAINT chk_stock_movements_reversal_consistency CHECK (
    (is_reversal = FALSE AND reversal_of_movement_id IS NULL)
    OR (is_reversal = TRUE AND reversal_of_movement_id IS NOT NULL)
  );

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS chk_stock_movements_no_self_reversal,
  ADD CONSTRAINT chk_stock_movements_no_self_reversal CHECK (
    reversal_of_movement_id IS NULL OR reversal_of_movement_id <> id
  );

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS chk_stock_movements_pre_cutover_erp_only,
  ADD CONSTRAINT chk_stock_movements_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

DROP INDEX IF EXISTS uq_stock_movements_erp_doc_item;
CREATE UNIQUE INDEX uq_stock_movements_erp_doc_item
  ON stock_movements (document_type, document_id, document_item_id, movement_type)
  WHERE source = 'erp' AND document_item_id IS NOT NULL AND is_reversal = FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_single_reversal
  ON stock_movements (reversal_of_movement_id)
  WHERE reversal_of_movement_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_movements_pre_cutover_test
  ON stock_movements (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- Ledger immutability guard (BR-005 / BR-011):
-- Updates on stock_movements are always forbidden; reversals must be inserted
-- as compensating rows. Deletes are forbidden except for ERP pre-cutover test cleanup.
CREATE OR REPLACE FUNCTION fn_stock_movements_protect_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'stock_movements is append-only; use compensating reversal movements instead of UPDATE';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.source = 'erp' AND OLD.is_pre_cutover_test = TRUE THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'stock_movements rows cannot be deleted (only ERP pre-cutover test rows may be cleaned up)';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_movements_protect_immutable ON stock_movements;
CREATE TRIGGER trg_stock_movements_protect_immutable
  BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW
  EXECUTE FUNCTION fn_stock_movements_protect_immutable();

-- 2. document_sequences: atomic document numbering per document type
CREATE TABLE IF NOT EXISTS document_sequences (
  doc_type TEXT PRIMARY KEY,
  prefix TEXT NOT NULL,
  last_number BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_document_sequences_doc_type CHECK (
    doc_type IN (
      'purchase_receipt',
      'sale',
      'return',
      'stock_adjustment',
      'stock_transfer',
      'inventory_count',
      'purchase_order'
    )
  ),
  CONSTRAINT chk_document_sequences_prefix_nonempty CHECK (length(trim(prefix)) > 0),
  CONSTRAINT chk_document_sequences_last_number_nonneg CHECK (last_number >= 0)
);

INSERT INTO document_sequences (doc_type, prefix, last_number)
VALUES
  ('purchase_receipt', 'PR', 0),
  ('sale', 'SL', 0),
  ('return', 'RT', 0),
  ('stock_adjustment', 'SA', 0),
  ('stock_transfer', 'TR', 0),
  ('inventory_count', 'IC', 0),
  ('purchase_order', 'PO', 0)
ON CONFLICT (doc_type) DO NOTHING;

-- 3. Additive operational lifecycle columns on existing document tables
-- 3a. purchase_receipts
ALTER TABLE purchase_receipts
  ADD COLUMN IF NOT EXISTS posted_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE purchase_receipts
  DROP CONSTRAINT IF EXISTS chk_purchase_receipts_cancelled_consistency,
  ADD CONSTRAINT chk_purchase_receipts_cancelled_consistency CHECK (
    source <> 'erp'
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  );

ALTER TABLE purchase_receipts
  DROP CONSTRAINT IF EXISTS chk_purchase_receipts_pre_cutover_erp_only,
  ADD CONSTRAINT chk_purchase_receipts_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

CREATE INDEX IF NOT EXISTS idx_purchase_receipts_pre_cutover_test
  ON purchase_receipts (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- 3b. sales
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS posted_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE sales
  DROP CONSTRAINT IF EXISTS chk_sales_cancelled_consistency,
  ADD CONSTRAINT chk_sales_cancelled_consistency CHECK (
    source <> 'erp'
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  );

ALTER TABLE sales
  DROP CONSTRAINT IF EXISTS chk_sales_pre_cutover_erp_only,
  ADD CONSTRAINT chk_sales_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

CREATE INDEX IF NOT EXISTS idx_sales_pre_cutover_test
  ON sales (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- 3c. returns
ALTER TABLE returns
  ADD COLUMN IF NOT EXISTS posted_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE returns
  DROP CONSTRAINT IF EXISTS chk_returns_cancelled_consistency,
  ADD CONSTRAINT chk_returns_cancelled_consistency CHECK (
    source <> 'erp'
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  );

ALTER TABLE returns
  DROP CONSTRAINT IF EXISTS chk_returns_pre_cutover_erp_only,
  ADD CONSTRAINT chk_returns_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

CREATE INDEX IF NOT EXISTS idx_returns_pre_cutover_test
  ON returns (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;

-- 3d. stock_adjustments (posted_by_user_id already exists from 0002)
ALTER TABLE stock_adjustments
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE stock_adjustments
  DROP CONSTRAINT IF EXISTS chk_stock_adjustments_cancelled_consistency,
  ADD CONSTRAINT chk_stock_adjustments_cancelled_consistency CHECK (
    source <> 'erp'
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL)
    OR (status <> 'cancelled' AND cancelled_at IS NULL)
  );

ALTER TABLE stock_adjustments
  DROP CONSTRAINT IF EXISTS chk_stock_adjustments_pre_cutover_erp_only,
  ADD CONSTRAINT chk_stock_adjustments_pre_cutover_erp_only CHECK (
    NOT is_pre_cutover_test OR source = 'erp'
  );

CREATE INDEX IF NOT EXISTS idx_stock_adjustments_pre_cutover_test
  ON stock_adjustments (id)
  WHERE source = 'erp' AND is_pre_cutover_test = TRUE;
