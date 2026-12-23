import { asc, desc, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { products } from './catalog.ts';
import { cloudshopRawRecords, syncRuns } from './sync.ts';

export const warehouses = pgTable(
  'warehouses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    address: text('address'),
    isDefault: boolean('is_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    source: text('source').notNull(),
    externalId: text('external_id'),
    externalUuid: text('external_uuid'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_warehouses_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    uniqueIndex('uq_warehouses_source_external_id')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    uniqueIndex('uq_warehouses_single_default')
      .on(table.isDefault)
      .where(sql`${table.isDefault} = TRUE`),
  ],
);

export const inventoryBalances = pgTable(
  'inventory_balances',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    physicalQty: numeric('physical_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    ledgerQty: numeric('ledger_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    reservedQty: numeric('reserved_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    pendingExternalOutflowQty: numeric('pending_external_outflow_qty', {
      precision: 14,
      scale: 3,
    })
      .notNull()
      .default('0'),
    externalSyncedAt: timestamp('external_synced_at', { withTimezone: true }),
    externalSyncStatus: text('external_sync_status').notNull().default('unknown'),
    externalSyncNote: text('external_sync_note'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_inventory_balances_warehouse_product').on(table.warehouseId, table.productId),
    check('chk_inventory_balances_reserved_nonneg', sql`${table.reservedQty} >= 0`),
    check(
      'chk_inventory_balances_pending_nonneg',
      sql`${table.pendingExternalOutflowQty} >= 0`,
    ),
    check(
      'chk_inventory_balances_sync_status',
      sql`${table.externalSyncStatus} IN ('ok', 'missing_in_payload', 'invalid_payload', 'stale', 'unknown')`,
    ),
    index('idx_inventory_balances_warehouse_physical').on(table.warehouseId, table.physicalQty),
    index('idx_inventory_balances_reservation_conflict')
      .on(table.warehouseId)
      .where(sql`(${table.reservedQty} + ${table.pendingExternalOutflowQty}) > ${table.physicalQty}`),
    index('idx_inventory_balances_ledger_diff')
      .on(table.warehouseId)
      .where(sql`${table.physicalQty} <> ${table.ledgerQty}`),
    index('idx_inventory_balances_sync_issues')
      .on(table.warehouseId, table.externalSyncStatus)
      .where(sql`${table.externalSyncStatus} <> 'ok'`),
  ],
);

export const stockSnapshots = pgTable(
  'stock_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    snapshotType: text('snapshot_type').notNull(),
    status: text('status').notNull().default('in_progress'),
    source: text('source').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    sourcePaginationCompleted: boolean('source_pagination_completed').notNull().default(false),
    isComplete: boolean('is_complete').notNull().default(false),
    isActiveBaseline: boolean('is_active_baseline').notNull().default(false),
    expectedItemsCount: integer('expected_items_count'),
    processedItemsCount: integer('processed_items_count').notNull().default(0),
    validItemsCount: integer('valid_items_count').notNull().default(0),
    unknownStockItemsCount: integer('unknown_stock_items_count').notNull().default(0),
    missingItemsCount: integer('missing_items_count').notNull().default(0),
    errorItemsCount: integer('error_items_count').notNull().default(0),
    syncRunId: uuid('sync_run_id').references(() => syncRuns.id),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_stock_snapshots_type',
      sql`${table.snapshotType} IN ('initial_cloudshop', 'periodic_checkpoint', 'transition_cutover')`,
    ),
    check(
      'chk_stock_snapshots_status',
      sql`${table.status} IN ('in_progress', 'completed', 'completed_with_errors', 'cancelled')`,
    ),
    check('chk_stock_snapshots_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_stock_snapshots_counts_nonneg',
      sql`${table.processedItemsCount} >= 0 AND ${table.validItemsCount} >= 0 AND ${table.unknownStockItemsCount} >= 0 AND ${table.missingItemsCount} >= 0 AND ${table.errorItemsCount} >= 0 AND (${table.expectedItemsCount} IS NULL OR ${table.expectedItemsCount} >= 0)`,
    ),
    check(
      'chk_stock_snapshots_counts_sum',
      sql`${table.processedItemsCount} = ${table.validItemsCount} + ${table.unknownStockItemsCount} + ${table.missingItemsCount} + ${table.errorItemsCount}`,
    ),
    check(
      'chk_stock_snapshots_completed_at',
      sql`(${table.status} = 'in_progress' AND ${table.completedAt} IS NULL) OR (${table.status} <> 'in_progress' AND ${table.completedAt} IS NOT NULL)`,
    ),
    check(
      'chk_stock_snapshots_completeness',
      sql`NOT ${table.isComplete} OR (${table.status} = 'completed' AND ${table.sourcePaginationCompleted} = TRUE AND ${table.missingItemsCount} = 0 AND ${table.errorItemsCount} = 0 AND (${table.expectedItemsCount} IS NULL OR ${table.processedItemsCount} = ${table.expectedItemsCount}) AND (${table.snapshotType} <> 'transition_cutover' OR ${table.unknownStockItemsCount} = 0))`,
    ),
    check(
      'chk_stock_snapshots_active_baseline',
      sql`NOT ${table.isActiveBaseline} OR (${table.status} = 'completed' AND ${table.isComplete} = TRUE AND ${table.snapshotType} IN ('initial_cloudshop', 'transition_cutover'))`,
    ),
    uniqueIndex('uq_stock_snapshots_single_active_baseline')
      .on(sql`(1)`)
      .where(sql`${table.isActiveBaseline} = TRUE`),
    uniqueIndex('uq_stock_snapshots_single_complete_initial')
      .on(table.snapshotType)
      .where(
        sql`${table.snapshotType} = 'initial_cloudshop' AND ${table.status} = 'completed' AND ${table.isComplete} = TRUE`,
      ),
    uniqueIndex('uq_stock_snapshots_single_in_progress_per_type')
      .on(table.snapshotType)
      .where(sql`${table.status} = 'in_progress'`),
    index('idx_stock_snapshots_type_status_started').on(
      table.snapshotType,
      table.status,
      desc(table.startedAt),
    ),
    index('idx_stock_snapshots_sync_run')
      .on(table.syncRunId)
      .where(sql`${table.syncRunId} IS NOT NULL`),
  ],
);

export const stockSnapshotWarehouses = pgTable(
  'stock_snapshot_warehouses',
  {
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => stockSnapshots.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.warehouseId] }),
    index('idx_stock_snapshot_warehouses_warehouse').on(table.warehouseId),
  ],
);

export const stockSnapshotItems = pgTable(
  'stock_snapshot_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => stockSnapshots.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    qty: numeric('qty', { precision: 14, scale: 3 }),
    captureStatus: text('capture_status').notNull().default('ok'),
    unitCost: numeric('unit_cost', { precision: 14, scale: 2 }),
    rawPayloadId: uuid('raw_payload_id').references(() => cloudshopRawRecords.id),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'fk_stock_snapshot_items_scope',
      columns: [table.snapshotId, table.warehouseId],
      foreignColumns: [stockSnapshotWarehouses.snapshotId, stockSnapshotWarehouses.warehouseId],
    }).onDelete('restrict'),
    check(
      'chk_stock_snapshot_items_capture_status',
      sql`${table.captureStatus} IN ('ok', 'stock_unknown', 'missing_warehouse_in_payload', 'missing_product_in_payload', 'invalid_payload')`,
    ),
    check(
      'chk_stock_snapshot_items_qty_by_status',
      sql`(${table.captureStatus} = 'ok' AND ${table.qty} IS NOT NULL) OR (${table.captureStatus} <> 'ok' AND ${table.qty} IS NULL)`,
    ),
    unique('uq_stock_snapshot_items_unique').on(
      table.snapshotId,
      table.warehouseId,
      table.productId,
    ),
    index('idx_stock_snapshot_items_snapshot_status').on(table.snapshotId, table.captureStatus),
    index('idx_stock_snapshot_items_warehouse_product').on(
      table.warehouseId,
      table.productId,
      table.snapshotId,
    ),
  ],
);

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    movementType: text('movement_type').notNull(),
    qtyDelta: numeric('qty_delta', { precision: 14, scale: 3 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 14, scale: 2 }),
    costSource: text('cost_source').notNull().default('unknown'),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    documentType: text('document_type').notNull(),
    documentId: uuid('document_id').notNull(),
    documentItemId: uuid('document_item_id'),
    source: text('source').notNull(),
    externalId: text('external_id'),
    externalKeyKind: text('external_key_kind'),
    rawPayloadId: uuid('raw_payload_id').references(() => cloudshopRawRecords.id),
    externalQtyBefore: numeric('external_qty_before', { precision: 14, scale: 3 }),
    externalQtyAfter: numeric('external_qty_after', { precision: 14, scale: 3 }),
    isReversal: boolean('is_reversal').notNull().default(false),
    reversalOfMovementId: uuid('reversal_of_movement_id').references(
      (): AnyPgColumn => stockMovements.id,
    ),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_stock_movements_type',
      sql`${table.movementType} IN ('purchase_receipt', 'sale', 'customer_return', 'supplier_return', 'write_off', 'adjustment', 'inventory_count_diff', 'transfer_out', 'transfer_in')`,
    ),
    check('chk_stock_movements_qty_nonzero', sql`${table.qtyDelta} <> 0`),
    check(
      'chk_stock_movements_cost_source',
      sql`${table.costSource} IN ('cloudshop_movement', 'purchase_doc', 'erp_calculated', 'estimated', 'unknown')`,
    ),
    check(
      'chk_stock_movements_document_type',
      sql`${table.documentType} IN ('sale', 'purchase_receipt', 'return', 'stock_adjustment', 'inventory_count', 'stock_transfer')`,
    ),
    check('chk_stock_movements_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_stock_movements_external_key_kind',
      sql`${table.externalKeyKind} IS NULL OR ${table.externalKeyKind} IN ('native_movement_id', 'composite_fingerprint')`,
    ),
    check(
      'chk_stock_movements_reversal_consistency',
      sql`(${table.isReversal} = FALSE AND ${table.reversalOfMovementId} IS NULL) OR (${table.isReversal} = TRUE AND ${table.reversalOfMovementId} IS NOT NULL)`,
    ),
    check(
      'chk_stock_movements_no_self_reversal',
      sql`${table.reversalOfMovementId} IS NULL OR ${table.reversalOfMovementId} <> ${table.id}`,
    ),
    check(
      'chk_stock_movements_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    uniqueIndex('uq_stock_movements_source_ext')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    uniqueIndex('uq_stock_movements_erp_doc_item')
      .on(table.documentType, table.documentId, table.documentItemId, table.movementType)
      .where(
        sql`${table.source} = 'erp' AND ${table.documentItemId} IS NOT NULL AND ${table.isReversal} = FALSE`,
      ),
    uniqueIndex('uq_stock_movements_single_reversal')
      .on(table.reversalOfMovementId)
      .where(sql`${table.reversalOfMovementId} IS NOT NULL`),
    index('idx_stock_movements_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
    index('idx_stock_movements_product_chrono').on(
      table.productId,
      table.warehouseId,
      asc(table.occurredAt),
      asc(table.createdAt),
      asc(table.id),
    ),
    index('idx_stock_movements_document').on(table.documentType, table.documentId),
    index('idx_stock_movements_occurred_type').on(desc(table.occurredAt), table.movementType),
  ],
);

export const stockAdjustments = pgTable(
  'stock_adjustments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentNumber: text('document_number').notNull(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    adjustmentKind: text('adjustment_kind').notNull(),
    status: text('status').notNull(),
    reason: text('reason'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    source: text('source').notNull(),
    externalId: text('external_id'),
    rawPayloadId: uuid('raw_payload_id').references(() => cloudshopRawRecords.id),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
    cancelReason: text('cancel_reason'),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_stock_adjustments_kind',
      sql`${table.adjustmentKind} IN ('write_off', 'surplus', 'correction', 'cloudshop_change')`,
    ),
    check(
      'chk_stock_adjustments_status',
      sql`${table.status} IN ('draft', 'pending_review', 'posted', 'cancelled')`,
    ),
    check('chk_stock_adjustments_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_stock_adjustments_cancelled_consistency',
      sql`${table.source} <> 'erp' OR (${table.status} = 'cancelled' AND ${table.cancelledAt} IS NOT NULL) OR (${table.status} <> 'cancelled' AND ${table.cancelledAt} IS NULL)`,
    ),
    check(
      'chk_stock_adjustments_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    uniqueIndex('uq_stock_adjustments_source_ext')
      .on(table.source, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    index('idx_stock_adjustments_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
    index('idx_stock_adjustments_warehouse_occurred').on(
      table.warehouseId,
      desc(table.occurredAt),
    ),
  ],
);

export const stockAdjustmentItems = pgTable(
  'stock_adjustment_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    adjustmentId: uuid('adjustment_id')
      .notNull()
      .references(() => stockAdjustments.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    qtyDelta: numeric('qty_delta', { precision: 14, scale: 3 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 14, scale: 2 }),
    note: text('note'),
  },
  (table) => [
    index('idx_stock_adjustment_items_adjustment').on(table.adjustmentId),
    index('idx_stock_adjustment_items_product').on(table.productId),
  ],
);

export const inventoryDiscrepancies = pgTable(
  'inventory_discrepancies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    stream: text('stream').notNull(),
    severity: text('severity').notNull().default('warning'),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    expectedQty: numeric('expected_qty', { precision: 14, scale: 3 }).notNull(),
    actualQty: numeric('actual_qty', { precision: 14, scale: 3 }).notNull(),
    deficitQty: numeric('deficit_qty', { precision: 14, scale: 3 }).notNull(),
    relatedMovementId: uuid('related_movement_id').references(() => stockMovements.id),
    relatedOrderId: uuid('related_order_id'),
    relatedReservationId: uuid('related_reservation_id'),
    probableCause: text('probable_cause'),
    status: text('status').notNull().default('open'),
    assignedUserId: uuid('assigned_user_id').references(() => users.id),
    resolutionNote: text('resolution_note'),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'chk_inventory_discrepancies_stream',
      sql`${table.stream} IN ('reservation_conflict', 'ledger_reconciliation', 'inventory_audit')`,
    ),
    check(
      'chk_inventory_discrepancies_severity',
      sql`${table.severity} IN ('critical', 'warning', 'info')`,
    ),
    check(
      'chk_inventory_discrepancies_status',
      sql`${table.status} IN ('open', 'in_review', 'resolved', 'ignored')`,
    ),
    index('idx_inventory_discrepancies_stream_status').on(
      table.stream,
      table.status,
      desc(table.detectedAt),
    ),
    index('idx_inventory_discrepancies_open_product')
      .on(table.productId, table.warehouseId)
      .where(sql`${table.status} IN ('open', 'in_review')`),
  ],
);

export const inventoryCostLayers = pgTable(
  'inventory_cost_layers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    sourceMovementId: uuid('source_movement_id')
      .notNull()
      .references(() => stockMovements.id),
    documentType: text('document_type').notNull(),
    documentId: uuid('document_id').notNull(),
    layerKind: text('layer_kind').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    originalQty: numeric('original_qty', { precision: 14, scale: 3 }).notNull(),
    remainingQty: numeric('remaining_qty', { precision: 14, scale: 3 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 14, scale: 2 }).notNull(),
    costSource: text('cost_source').notNull().default('purchase_doc'),
    isClosed: boolean('is_closed').notNull().default(false),
    isVoided: boolean('is_voided').notNull().default(false),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_inventory_cost_layers_doc_type',
      sql`${table.documentType} IN ('purchase_receipt', 'return', 'stock_adjustment', 'inventory_count', 'stock_transfer')`,
    ),
    check(
      'chk_inventory_cost_layers_kind',
      sql`${table.layerKind} IN ('purchase_receipt', 'opening_baseline', 'customer_return', 'surplus_adjustment', 'transfer_in')`,
    ),
    check(
      'chk_inventory_cost_layers_cost_source',
      sql`${table.costSource} IN ('cloudshop_movement', 'purchase_doc', 'erp_calculated', 'estimated', 'unknown')`,
    ),
    check(
      'chk_inventory_cost_layers_qty_bounds',
      sql`${table.originalQty} > 0 AND ${table.remainingQty} >= 0 AND ${table.remainingQty} <= ${table.originalQty}`,
    ),
    check('chk_inventory_cost_layers_unit_cost_nonneg', sql`${table.unitCost} >= 0`),
    check(
      'chk_inventory_cost_layers_closed_consistency',
      sql`(${table.isClosed} = TRUE AND ${table.remainingQty} = 0) OR (${table.isClosed} = FALSE AND ${table.remainingQty} >= 0)`,
    ),
    check(
      'chk_inventory_cost_layers_voided_closed',
      sql`NOT ${table.isVoided} OR (${table.isClosed} = TRUE AND ${table.remainingQty} = 0)`,
    ),
    uniqueIndex('uq_inventory_cost_layers_source_movement').on(table.sourceMovementId),
    index('idx_inventory_cost_layers_fifo_open')
      .on(
        table.warehouseId,
        table.productId,
        asc(table.receivedAt),
        asc(table.createdAt),
        asc(table.id),
      )
      .where(sql`${table.remainingQty} > 0 AND ${table.isVoided} = FALSE`),
    index('idx_inventory_cost_layers_document').on(table.documentType, table.documentId),
    index('idx_inventory_cost_layers_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.isPreCutoverTest} = TRUE`),
  ],
);

export const inventoryCostAllocations = pgTable(
  'inventory_cost_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    costLayerId: uuid('cost_layer_id')
      .notNull()
      .references(() => inventoryCostLayers.id),
    outflowMovementId: uuid('outflow_movement_id')
      .notNull()
      .references(() => stockMovements.id),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    allocatedQty: numeric('allocated_qty', { precision: 14, scale: 3 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 14, scale: 2 }).notNull(),
    totalCost: numeric('total_cost', { precision: 14, scale: 2 }).notNull(),
    settledQueueId: uuid('settled_queue_id').references(
      (): AnyPgColumn => inventoryNegativeStockQueue.id,
      { onDelete: 'set null' },
    ),
    isReversed: boolean('is_reversed').notNull().default(false),
    reversedByMovementId: uuid('reversed_by_movement_id').references(() => stockMovements.id),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_inventory_cost_allocations_qty_pos', sql`${table.allocatedQty} > 0`),
    check(
      'chk_inventory_cost_allocations_cost_nonneg',
      sql`${table.unitCost} >= 0 AND ${table.totalCost} >= 0`,
    ),
    check(
      'chk_inventory_cost_allocations_reversal_consistency',
      sql`(${table.isReversed} = FALSE AND ${table.reversedByMovementId} IS NULL AND ${table.reversedAt} IS NULL) OR (${table.isReversed} = TRUE AND ${table.reversedByMovementId} IS NOT NULL AND ${table.reversedAt} IS NOT NULL)`,
    ),
    index('idx_inventory_cost_allocations_outflow').on(table.outflowMovementId),
    index('idx_inventory_cost_allocations_layer').on(table.costLayerId),
    index('idx_inventory_cost_allocations_settled_queue')
      .on(table.settledQueueId)
      .where(sql`${table.settledQueueId} IS NOT NULL`),
    index('idx_inventory_cost_allocations_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.isPreCutoverTest} = TRUE`),
  ],
);

export const inventoryNegativeStockQueue = pgTable(
  'inventory_negative_stock_queue',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    outflowMovementId: uuid('outflow_movement_id')
      .notNull()
      .references(() => stockMovements.id),
    documentType: text('document_type').notNull(),
    documentId: uuid('document_id').notNull(),
    documentItemId: uuid('document_item_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    shortageQty: numeric('shortage_qty', { precision: 14, scale: 3 }).notNull(),
    settledQty: numeric('settled_qty', { precision: 14, scale: 3 }).notNull().default('0'),
    status: text('status').notNull().default('open'),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_neg_queue_doc_type',
      sql`${table.documentType} IN ('sale', 'return', 'stock_adjustment', 'inventory_count', 'stock_transfer')`,
    ),
    check(
      'chk_neg_queue_qty_bounds',
      sql`${table.shortageQty} > 0 AND ${table.settledQty} >= 0 AND ${table.settledQty} <= ${table.shortageQty}`,
    ),
    check(
      'chk_neg_queue_status',
      sql`${table.status} IN ('open', 'partially_settled', 'settled', 'cancelled')`,
    ),
    check(
      'chk_neg_queue_status_consistency',
      sql`(${table.status} = 'open' AND ${table.settledQty} = 0 AND ${table.settledAt} IS NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'partially_settled' AND ${table.settledQty} > 0 AND ${table.settledQty} < ${table.shortageQty} AND ${table.settledAt} IS NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'settled' AND ${table.settledQty} = ${table.shortageQty} AND ${table.settledAt} IS NOT NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'cancelled' AND ${table.cancelledAt} IS NOT NULL)`,
    ),
    uniqueIndex('uq_neg_queue_outflow_movement').on(table.outflowMovementId),
    index('idx_neg_queue_open_fifo')
      .on(
        table.warehouseId,
        table.productId,
        asc(table.occurredAt),
        asc(table.createdAt),
        asc(table.id),
      )
      .where(sql`${table.status} IN ('open', 'partially_settled')`),
    index('idx_neg_queue_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.isPreCutoverTest} = TRUE`),
  ],
);
