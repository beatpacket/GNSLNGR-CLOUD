import { sql } from 'drizzle-orm';
import type { PermissionCode } from '../../../shared/rbac.ts';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { AppError } from './auth.service.ts';
import type { ReversalAuditSource } from './stock-reversal.service.ts';

export const PRE_CUTOVER_CLEANUP_CONFIRMATION = 'CLEANUP_PRE_CUTOVER_TEST_DATA' as const;

export interface PreCutoverCleanupCounts {
  inventoryCostAllocations: number;
  inventoryNegativeStockQueue: number;
  inventoryCostLayers: number;
  stockMovements: number;
  returns: number;
  sales: number;
  customers: number;
  purchaseReceipts: number;
  purchaseOrders: number;
  purchaseReceiptExpenses: number;
  productSuppliers: number;
  productPriceHistory: number;
  suppliers: number;
  stockAdjustments: number;
  stockTransfers: number;
  inventoryCounts: number;
  inventoryDiscrepancies: number;
  warehouses: number;
  affectedBalancePairs: number;
}

export interface PreCutoverCleanupInput {
  actorUserId: string;
  userPermissions: readonly PermissionCode[];
  dryRun: boolean;
  confirmationPhrase?: string;
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
}

export interface PreCutoverCleanupResult {
  dryRun: boolean;
  accountingMode: string;
  counts: PreCutoverCleanupCounts;
  auditLogId: string | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSqlRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function assertCleanupAuthorization(userPermissions: readonly PermissionCode[]): void {
  if (!userPermissions.includes('settings.manage')) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Очистка пре-тестовых данных перед Днём X доступна только ролям с правом settings.manage.',
      { requiredPermission: 'settings.manage' },
    );
  }
}

async function readAccountingModeInTx(tx: DbExecutor): Promise<string> {
  const res = await tx.execute(sql`
    SELECT value
    FROM system_settings
    WHERE key = 'erp_accounting_mode'
    LIMIT 1
  `);
  const row = normalizeSqlRows<{ value: unknown }>(res)[0];
  return typeof row?.value === 'string' ? row.value : 'cloudshop_transition';
}

async function countPreCutoverRowsInTx(tx: DbExecutor): Promise<PreCutoverCleanupCounts> {
  const res = await tx.execute(sql`
    SELECT
      (SELECT count(*)::int FROM inventory_cost_allocations WHERE is_pre_cutover_test = TRUE) AS cost_allocations,
      (SELECT count(*)::int FROM inventory_negative_stock_queue WHERE is_pre_cutover_test = TRUE) AS neg_queue,
      (SELECT count(*)::int FROM inventory_cost_layers WHERE is_pre_cutover_test = TRUE) AS cost_layers,
      (SELECT count(*)::int FROM stock_movements WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS stock_movements,
      (SELECT count(*)::int FROM returns WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS returns_cnt,
      (SELECT count(*)::int FROM sales WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS sales_cnt,
      (SELECT count(*)::int FROM customers WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS customers_cnt,
      (SELECT count(*)::int FROM purchase_receipts WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS receipts_cnt,
      (SELECT count(*)::int FROM purchase_orders WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS orders_cnt,
      (SELECT count(*)::int FROM purchase_receipt_expenses WHERE is_pre_cutover_test = TRUE) AS receipt_expenses_cnt,
      (SELECT count(*)::int FROM product_suppliers WHERE is_pre_cutover_test = TRUE) AS product_suppliers_cnt,
      (SELECT count(*)::int FROM product_price_history WHERE is_pre_cutover_test = TRUE) AS price_history_cnt,
      (SELECT count(*)::int FROM suppliers WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS suppliers_cnt,
      (SELECT count(*)::int FROM stock_adjustments WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS adjustments_cnt,
      (SELECT count(*)::int FROM stock_transfers WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS transfers_cnt,
      (SELECT count(*)::int FROM inventory_counts WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS counts_cnt,
      (SELECT count(*)::int FROM inventory_discrepancies WHERE is_pre_cutover_test = TRUE) AS discrepancies_cnt,
      (SELECT count(*)::int FROM warehouses WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS warehouses_cnt,
      (
        SELECT count(*)::int
        FROM (
          SELECT warehouse_id, product_id
          FROM stock_movements
          WHERE source = 'erp' AND is_pre_cutover_test = TRUE
          GROUP BY warehouse_id, product_id
          HAVING sum(qty_delta) <> 0
        ) t
      ) AS affected_balance_pairs
  `);
  const row = normalizeSqlRows<{
    cost_allocations: number;
    neg_queue: number;
    cost_layers: number;
    stock_movements: number;
    returns_cnt: number;
    sales_cnt: number;
    customers_cnt?: number;
    receipts_cnt: number;
    orders_cnt?: number;
    receipt_expenses_cnt?: number;
    product_suppliers_cnt?: number;
    price_history_cnt?: number;
    suppliers_cnt?: number;
    adjustments_cnt: number;
    transfers_cnt?: number;
    counts_cnt?: number;
    discrepancies_cnt?: number;
    warehouses_cnt?: number;
    affected_balance_pairs: number;
  }>(res)[0];

  return {
    inventoryCostAllocations: Number(row?.cost_allocations ?? 0),
    inventoryNegativeStockQueue: Number(row?.neg_queue ?? 0),
    inventoryCostLayers: Number(row?.cost_layers ?? 0),
    stockMovements: Number(row?.stock_movements ?? 0),
    returns: Number(row?.returns_cnt ?? 0),
    sales: Number(row?.sales_cnt ?? 0),
    customers: Number(row?.customers_cnt ?? 0),
    purchaseReceipts: Number(row?.receipts_cnt ?? 0),
    purchaseOrders: Number(row?.orders_cnt ?? 0),
    purchaseReceiptExpenses: Number(row?.receipt_expenses_cnt ?? 0),
    productSuppliers: Number(row?.product_suppliers_cnt ?? 0),
    productPriceHistory: Number(row?.price_history_cnt ?? 0),
    suppliers: Number(row?.suppliers_cnt ?? 0),
    stockAdjustments: Number(row?.adjustments_cnt ?? 0),
    stockTransfers: Number(row?.transfers_cnt ?? 0),
    inventoryCounts: Number(row?.counts_cnt ?? 0),
    inventoryDiscrepancies: Number(row?.discrepancies_cnt ?? 0),
    warehouses: Number(row?.warehouses_cnt ?? 0),
    affectedBalancePairs: Number(row?.affected_balance_pairs ?? 0),
  };
}

/**
 * Safely previews or cleans up ERP pre-cutover test data (`source = 'erp' AND is_pre_cutover_test = TRUE`)
 * before Day X go-live.
 *
 * Security & data integrity guarantees:
 * - Strictly requires `settings.manage` server-side permission.
 * - Permanently blocked once `erp_accounting_mode === 'erp_master'` (409 CUTOVER_ALREADY_ACTIVE).
 * - Requires explicit confirmation phrase (`CLEANUP_PRE_CUTOVER_TEST_DATA`) when `dryRun = false`.
 * - Reverses net test `qty_delta` from `inventory_balances` atomically before deleting test movements.
 * - NEVER touches any `source = 'cloudshop'` historical records.
 * - Records mandatory strict audit entry via `writeAuditLogStrict(tx)`.
 */
export async function cleanupPreCutoverTestDataInTx(
  tx: DbExecutor,
  input: PreCutoverCleanupInput,
): Promise<PreCutoverCleanupResult> {
  assertCleanupAuthorization(input.userPermissions);
  if (!UUID_REGEX.test(input.actorUserId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Некорректный идентификатор actorUserId.');
  }

  const accountingMode = await readAccountingModeInTx(tx);
  if (accountingMode === 'erp_master') {
    throw new AppError(
      409,
      'CUTOVER_ALREADY_ACTIVE',
      'Очистка пре-тестовых данных заблокирована: система уже переведена в боевой режим erp_master.',
      { accountingMode },
    );
  }

  const counts = await countPreCutoverRowsInTx(tx);
  if (input.dryRun) {
    return {
      dryRun: true,
      accountingMode,
      counts,
      auditLogId: null,
    };
  }

  if (input.confirmationPhrase !== PRE_CUTOVER_CLEANUP_CONFIRMATION) {
    throw new AppError(
      400,
      'INVALID_CONFIRMATION_PHRASE',
      `Для запуска очистки требуется точная фраза подтверждения: ${PRE_CUTOVER_CLEANUP_CONFIRMATION}.`,
    );
  }

  // 1. Compute net qty_delta per (warehouse_id, product_id) for test ERP movements & lock balances deterministically
  const netDeltasRes = await tx.execute(sql`
    SELECT
      warehouse_id,
      product_id,
      sum(qty_delta)::text AS net_qty_delta
    FROM stock_movements
    WHERE source = 'erp' AND is_pre_cutover_test = TRUE
    GROUP BY warehouse_id, product_id
    HAVING sum(qty_delta) <> 0
    ORDER BY warehouse_id ASC, product_id ASC
  `);
  const netDeltas = normalizeSqlRows<{
    warehouse_id: string;
    product_id: string;
    net_qty_delta: string;
  }>(netDeltasRes);

  for (const delta of netDeltas) {
    await tx.execute(sql`
      SELECT id
      FROM inventory_balances
      WHERE warehouse_id = ${delta.warehouse_id}::uuid
        AND product_id = ${delta.product_id}::uuid
      FOR UPDATE
    `);

    await tx.execute(sql`
      UPDATE inventory_balances
      SET
        physical_qty = physical_qty - (${delta.net_qty_delta}::numeric(14,3)),
        ledger_qty = ledger_qty - (${delta.net_qty_delta}::numeric(14,3)),
        updated_at = now()
      WHERE warehouse_id = ${delta.warehouse_id}::uuid
        AND product_id = ${delta.product_id}::uuid
    `);
  }

  // 2. Delete ONLY tagged ERP pre-cutover test rows in strict FK-safe order
  await tx.execute(sql`DELETE FROM inventory_discrepancies WHERE is_pre_cutover_test = TRUE`);
  await tx.execute(
    sql`UPDATE inventory_cost_layers SET source_cost_layer_id = NULL WHERE is_pre_cutover_test = TRUE`,
  );
  await tx.execute(sql`
    DO $$
    DECLARE
      v_guard INT := 0;
    BEGIN
      LOOP
        DELETE FROM inventory_cost_allocations a
        WHERE a.is_pre_cutover_test = TRUE
          AND NOT EXISTS (
            SELECT 1 FROM inventory_cost_layers l
            WHERE l.source_allocation_id = a.id
          );

        DELETE FROM inventory_cost_layers l
        WHERE l.is_pre_cutover_test = TRUE
          AND l.source_allocation_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM inventory_cost_allocations a
            WHERE a.cost_layer_id = l.id
          );

        v_guard := v_guard + 1;
        EXIT WHEN v_guard >= 50 OR NOT EXISTS (
          SELECT 1 FROM inventory_cost_layers
          WHERE is_pre_cutover_test = TRUE AND source_allocation_id IS NOT NULL
        );
      END LOOP;
    END $$
  `);
  await tx.execute(sql`DELETE FROM inventory_cost_allocations WHERE is_pre_cutover_test = TRUE`);
  await tx.execute(sql`DELETE FROM inventory_negative_stock_queue WHERE is_pre_cutover_test = TRUE`);
  await tx.execute(sql`DELETE FROM inventory_cost_layers WHERE is_pre_cutover_test = TRUE`);

  // Delete reversal movements first so self-referencing FK reversal_of_movement_id is clean
  await tx.execute(sql`
    DELETE FROM stock_movements
    WHERE source = 'erp' AND is_pre_cutover_test = TRUE AND is_reversal = TRUE
  `);
  await tx.execute(sql`
    DELETE FROM stock_movements
    WHERE source = 'erp' AND is_pre_cutover_test = TRUE AND is_reversal = FALSE
  `);

  // Delete ERP pre-cutover documents (clear self-referencing copied_from_id first)
  await tx.execute(sql`DELETE FROM product_price_history WHERE is_pre_cutover_test = TRUE`);
  await tx.execute(sql`DELETE FROM purchase_receipt_expenses WHERE is_pre_cutover_test = TRUE`);
  await tx.execute(sql`
    UPDATE returns
    SET copied_from_id = NULL
    WHERE copied_from_id IN (
      SELECT id FROM returns WHERE source = 'erp' AND is_pre_cutover_test = TRUE
    )
  `);
  await tx.execute(sql`DELETE FROM returns WHERE source = 'erp' AND is_pre_cutover_test = TRUE`);
  await tx.execute(sql`
    UPDATE sales
    SET copied_from_id = NULL
    WHERE copied_from_id IN (
      SELECT id FROM sales WHERE source = 'erp' AND is_pre_cutover_test = TRUE
    )
  `);
  await tx.execute(sql`DELETE FROM sales WHERE source = 'erp' AND is_pre_cutover_test = TRUE`);
  await tx.execute(sql`
    UPDATE customers
    SET merged_into_customer_id = NULL
    WHERE merged_into_customer_id IN (
      SELECT id FROM customers WHERE source = 'erp' AND is_pre_cutover_test = TRUE
    )
  `);
  await tx.execute(sql`
    DELETE FROM customer_metrics
    WHERE customer_id IN (
      SELECT id FROM customers WHERE source = 'erp' AND is_pre_cutover_test = TRUE
    )
  `);
  await tx.execute(sql`
    DELETE FROM customer_external_links
    WHERE customer_id IN (
      SELECT id FROM customers WHERE source = 'erp' AND is_pre_cutover_test = TRUE
    )
  `);
  await tx.execute(sql`DELETE FROM customers WHERE source = 'erp' AND is_pre_cutover_test = TRUE`);
  await tx.execute(
    sql`UPDATE purchase_receipts SET copied_from_id = NULL WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`DELETE FROM purchase_receipts WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`UPDATE purchase_orders SET copied_from_id = NULL WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`DELETE FROM purchase_orders WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(sql`DELETE FROM product_suppliers WHERE is_pre_cutover_test = TRUE`);
  await tx.execute(sql`DELETE FROM suppliers WHERE source = 'erp' AND is_pre_cutover_test = TRUE`);
  await tx.execute(
    sql`UPDATE stock_adjustments SET copied_from_id = NULL WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`DELETE FROM stock_adjustments WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`UPDATE stock_transfers SET copied_from_id = NULL WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`DELETE FROM stock_transfers WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`UPDATE inventory_counts SET copied_from_id = NULL WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );
  await tx.execute(
    sql`DELETE FROM inventory_counts WHERE source = 'erp' AND is_pre_cutover_test = TRUE`,
  );

  // Clean up test ERP warehouses (and their isolated balances) if created during pre-cutover tests
  await tx.execute(sql`
    DELETE FROM inventory_balances
    WHERE warehouse_id IN (
      SELECT id FROM warehouses WHERE source = 'erp' AND is_pre_cutover_test = TRUE
    )
  `);
  await tx.execute(sql`DELETE FROM warehouses WHERE source = 'erp' AND is_pre_cutover_test = TRUE`);

  const audit = await writeAuditLogStrict(
    {
      actorUserId: input.actorUserId,
      source: input.auditSource ?? 'api',
      action: 'system.pre_cutover_test_data_cleaned',
      entityType: 'system',
      entityId: null,
      newValues: {
        accountingMode,
        deletedCounts: counts,
      },
      result: 'success',
      requestId: input.requestId ?? null,
    },
    tx,
  );

  return {
    dryRun: false,
    accountingMode,
    counts,
    auditLogId: audit.id,
  };
}

/**
 * Convenience transactional wrapper for previewing or executing pre-cutover test data cleanup.
 */
export async function cleanupPreCutoverTestData(
  input: PreCutoverCleanupInput,
): Promise<PreCutoverCleanupResult> {
  return withTransaction((tx) => cleanupPreCutoverTestDataInTx(tx, input));
}
