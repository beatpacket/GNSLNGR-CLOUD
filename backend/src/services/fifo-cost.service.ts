import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { AppError } from './auth.service.ts';
import type { ReversalAuditSource } from './stock-reversal.service.ts';

export type CostLayerDocumentType =
  | 'purchase_receipt'
  | 'return'
  | 'stock_adjustment'
  | 'inventory_count'
  | 'stock_transfer';

export type CostLayerKind =
  | 'purchase_receipt'
  | 'opening_baseline'
  | 'customer_return'
  | 'surplus_adjustment'
  | 'transfer_in';

export type CostSourceType =
  | 'cloudshop_movement'
  | 'purchase_doc'
  | 'erp_calculated'
  | 'estimated'
  | 'unknown';

export type OutflowDocumentType =
  | 'sale'
  | 'return'
  | 'stock_adjustment'
  | 'inventory_count'
  | 'stock_transfer';

export type CostCompletenessStatus = 'full' | 'partial' | 'missing';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECIMAL_REGEX = /^-?\d+(?:\.\d+)?$/;

function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректный идентификатор ${fieldName}.`);
  }
}

function normalizeSqlRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

/**
 * Exact fixed-point BigInt helpers (no JS float drift for qty 14,3 or money 14,2).
 */
export function parseScaledDecimal(raw: string, scale: 2 | 3, fieldName: string): bigint {
  const trimmed = raw.trim();
  if (!DECIMAL_REGEX.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректное числовое значение поля ${fieldName}: ${raw}`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  if (fracPart.length > scale) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Поле ${fieldName} превышает допустимую точность (${scale} знаков после запятой).`,
    );
  }
  const paddedFrac = fracPart.padEnd(scale, '0');
  const combined = BigInt(`${intPart}${paddedFrac}`);
  return negative ? -combined : combined;
}

export function formatScaledDecimal(value: bigint, scale: 2 | 3): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const divisor = scale === 3 ? 1000n : 100n;
  const intPart = abs / divisor;
  const fracPart = (abs % divisor).toString().padStart(scale, '0');
  return `${negative ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export function multiplyQtyByUnitCostCents(qtyMilli: bigint, unitCostCents: bigint): bigint {
  // qtyMilli = qty * 1000, unitCostCents = unitCost * 100 -> product / 1000 = cents (half-up)
  return (qtyMilli * unitCostCents + 500n) / 1000n;
}

export function computeWeightedUnitCostCents(
  totalCostCents: bigint,
  allocatedQtyMilli: bigint,
): bigint {
  if (allocatedQtyMilli <= 0n) return 0n;
  return (totalCostCents * 1000n + allocatedQtyMilli / 2n) / allocatedQtyMilli;
}

export function classifyCostCompleteness(
  requestedQtyMilli: bigint,
  allocatedQtyMilli: bigint,
): CostCompletenessStatus {
  if (allocatedQtyMilli <= 0n) return 'missing';
  if (allocatedQtyMilli >= requestedQtyMilli) return 'full';
  return 'partial';
}

export interface CreateCostLayerInput {
  warehouseId: string;
  productId: string;
  sourceMovementId: string;
  documentType: CostLayerDocumentType;
  documentId: string;
  layerKind: CostLayerKind;
  receivedAt: Date;
  qty: string;
  unitCost: string | null;
  baseUnitCost?: string | null;
  extraUnitCost?: string | null;
  costSource?: CostSourceType;
  sourceCostLayerId?: string | null;
  sourceAllocationId?: string | null;
  isPreCutoverTest: boolean;
  actorUserId?: string | null;
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
}

export interface SettledNegativeStockEntry {
  queueId: string;
  outflowMovementId: string;
  allocationId: string;
  settledQty: string;
  unitCost: string | null;
  totalCost: string | null;
  newStatus: 'partially_settled' | 'settled';
}

export interface CreateCostLayerResult {
  layerId: string;
  originalQty: string;
  remainingQty: string;
  unitCost: string | null;
  costSource: CostSourceType;
  isClosed: boolean;
  settledDeficits: SettledNegativeStockEntry[];
  settlementAuditLogId: string | null;
}

interface LockedNegQueueRow {
  id: string;
  outflow_movement_id: string;
  shortage_qty: string;
  settled_qty: string;
  is_pre_cutover_test: boolean;
}

interface SettleQueueFromLayerInput {
  layerId: string;
  warehouseId: string;
  productId: string;
  availableQtyMilli: bigint;
  unitCostCents: bigint | null;
  isPreCutoverTest: boolean;
  actorUserId?: string | null;
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
  trigger: 'layer_created' | 'outflow_reversed';
}

interface SettleQueueFromLayerResult {
  remainingQtyMilli: bigint;
  settledDeficits: SettledNegativeStockEntry[];
  settlementAuditLogId: string | null;
}

/**
 * Settles open / partially_settled BR-022 negative-stock queue rows in strict chronological
 * FIFO order using available quantity from a single locked cost layer.
 * Records `settled_queue_id` on each inserted allocation for exact BR-022 provenance.
 */
async function settleOpenNegativeQueueFromLayerInTx(
  tx: DbExecutor,
  input: SettleQueueFromLayerInput,
): Promise<SettleQueueFromLayerResult> {
  if (input.availableQtyMilli <= 0n) {
    return {
      remainingQtyMilli: input.availableQtyMilli,
      settledDeficits: [],
      settlementAuditLogId: null,
    };
  }

  const unitCostStr =
    input.unitCostCents !== null ? formatScaledDecimal(input.unitCostCents, 2) : null;

  const openDeficitsRes = await tx.execute(sql`
    SELECT
      id,
      outflow_movement_id,
      shortage_qty::text AS shortage_qty,
      settled_qty::text AS settled_qty,
      is_pre_cutover_test
    FROM inventory_negative_stock_queue
    WHERE warehouse_id = ${input.warehouseId}::uuid
      AND product_id = ${input.productId}::uuid
      AND status IN ('open', 'partially_settled')
    ORDER BY occurred_at ASC, created_at ASC, id ASC
    FOR UPDATE
  `);
  const openDeficits = normalizeSqlRows<LockedNegQueueRow>(openDeficitsRes);

  let remainingLayerMilli = input.availableQtyMilli;
  const settledDeficits: SettledNegativeStockEntry[] = [];

  for (const deficit of openDeficits) {
    if (remainingLayerMilli <= 0n) break;

    const shortageMilli = parseScaledDecimal(deficit.shortage_qty, 3, 'shortage_qty');
    const alreadySettledMilli = parseScaledDecimal(deficit.settled_qty, 3, 'settled_qty');
    const neededMilli = shortageMilli - alreadySettledMilli;
    if (neededMilli <= 0n) continue;

    const settleMilli = remainingLayerMilli < neededMilli ? remainingLayerMilli : neededMilli;
    const totalCostCents =
      input.unitCostCents !== null
        ? multiplyQtyByUnitCostCents(settleMilli, input.unitCostCents)
        : null;
    const settleQtyStr = formatScaledDecimal(settleMilli, 3);
    const totalCostStr = totalCostCents !== null ? formatScaledDecimal(totalCostCents, 2) : null;

    const allocRes = await tx.execute(sql`
      INSERT INTO inventory_cost_allocations (
        cost_layer_id,
        outflow_movement_id,
        warehouse_id,
        product_id,
        allocated_qty,
        unit_cost,
        total_cost,
        settled_queue_id,
        is_reversed,
        is_pre_cutover_test
      )
      VALUES (
        ${input.layerId}::uuid,
        ${deficit.outflow_movement_id}::uuid,
        ${input.warehouseId}::uuid,
        ${input.productId}::uuid,
        ${settleQtyStr}::numeric(14,3),
        ${unitCostStr !== null ? sql`${unitCostStr}::numeric(14,2)` : sql`NULL`},
        ${totalCostStr !== null ? sql`${totalCostStr}::numeric(14,2)` : sql`NULL`},
        ${deficit.id}::uuid,
        FALSE,
        ${input.isPreCutoverTest || deficit.is_pre_cutover_test}
      )
      RETURNING id
    `);
    const allocRow = normalizeSqlRows<{ id: string }>(allocRes)[0];
    if (!allocRow) {
      throw new AppError(500, 'FIFO_ALLOCATION_FAILED', 'Не удалось записать FIFO-распределение дефицита.');
    }

    const nextSettledMilli = alreadySettledMilli + settleMilli;
    const isFullySettled = nextSettledMilli >= shortageMilli;
    const nextStatus: 'partially_settled' | 'settled' = isFullySettled
      ? 'settled'
      : 'partially_settled';
    const nextSettledStr = formatScaledDecimal(nextSettledMilli, 3);

    await tx.execute(sql`
      UPDATE inventory_negative_stock_queue
      SET
        settled_qty = ${nextSettledStr}::numeric(14,3),
        status = ${nextStatus},
        settled_at = ${isFullySettled ? sql`now()` : sql`NULL`},
        updated_at = now()
      WHERE id = ${deficit.id}::uuid
    `);

    remainingLayerMilli -= settleMilli;
    settledDeficits.push({
      queueId: deficit.id,
      outflowMovementId: deficit.outflow_movement_id,
      allocationId: allocRow.id,
      settledQty: settleQtyStr,
      unitCost: unitCostStr,
      totalCost: totalCostStr,
      newStatus: nextStatus,
    });
  }

  let settlementAuditLogId: string | null = null;
  if (settledDeficits.length > 0) {
    const isClosed = remainingLayerMilli === 0n;
    const finalRemainingStr = formatScaledDecimal(remainingLayerMilli, 3);

    await tx.execute(sql`
      UPDATE inventory_cost_layers
      SET
        remaining_qty = ${finalRemainingStr}::numeric(14,3),
        is_closed = ${isClosed},
        updated_at = now()
      WHERE id = ${input.layerId}::uuid
    `);

    const audit = await writeAuditLogStrict(
      {
        actorUserId: input.actorUserId ?? null,
        source: input.auditSource ?? 'api',
        action: 'fifo.negative_stock_settled',
        entityType: 'inventory_cost_layer',
        entityId: input.layerId,
        newValues: {
          trigger: input.trigger,
          warehouseId: input.warehouseId,
          productId: input.productId,
          settledCount: settledDeficits.length,
          settledQueueIds: settledDeficits.map((s) => s.queueId),
          remainingLayerQty: finalRemainingStr,
        },
        result: 'success',
        requestId: input.requestId ?? null,
      },
      tx,
    );
    settlementAuditLogId = audit.id;
  }

  return {
    remainingQtyMilli: remainingLayerMilli,
    settledDeficits,
    settlementAuditLogId,
  };
}

/**
 * Creates a FIFO inbound cost layer inside `tx` and immediately settles any open
 * BR-022 negative-stock queue entries for `(warehouseId, productId)` in chronological FIFO order.
 */
export async function createCostLayerAndSettleDeficitsInTx(
  tx: DbExecutor,
  input: CreateCostLayerInput,
): Promise<CreateCostLayerResult> {
  assertUuid(input.warehouseId, 'warehouseId');
  assertUuid(input.productId, 'productId');
  assertUuid(input.sourceMovementId, 'sourceMovementId');
  assertUuid(input.documentId, 'documentId');
  if (input.actorUserId) {
    assertUuid(input.actorUserId, 'actorUserId');
  }
  if (input.sourceCostLayerId) {
    assertUuid(input.sourceCostLayerId, 'sourceCostLayerId');
  }
  if (input.sourceAllocationId) {
    assertUuid(input.sourceAllocationId, 'sourceAllocationId');
  }

  const originalQtyMilli = parseScaledDecimal(input.qty, 3, 'qty');
  if (originalQtyMilli <= 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Количество партии FIFO должно быть больше нуля.');
  }

  const unitCostCents =
    input.unitCost !== null ? parseScaledDecimal(input.unitCost, 2, 'unitCost') : null;
  if (unitCostCents !== null && unitCostCents < 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Себестоимость партии FIFO не может быть отрицательной.');
  }

  const originalQtyStr = formatScaledDecimal(originalQtyMilli, 3);
  const unitCostStr = unitCostCents !== null ? formatScaledDecimal(unitCostCents, 2) : null;
  const baseUnitCostCents =
    input.baseUnitCost !== undefined && input.baseUnitCost !== null
      ? parseScaledDecimal(input.baseUnitCost, 2, 'baseUnitCost')
      : unitCostCents;
  const extraUnitCostCents =
    input.extraUnitCost !== undefined && input.extraUnitCost !== null
      ? parseScaledDecimal(input.extraUnitCost, 2, 'extraUnitCost')
      : 0n;
  const baseUnitCostStr =
    baseUnitCostCents !== null ? formatScaledDecimal(baseUnitCostCents, 2) : null;
  const extraUnitCostStr = formatScaledDecimal(extraUnitCostCents, 2);
  const effectiveCostSource: CostSourceType =
    unitCostStr === null ? 'unknown' : (input.costSource ?? 'purchase_doc');
  const receivedAtIso = input.receivedAt.toISOString();

  // 1. Insert the new cost layer
  const insertedLayerRes = await tx.execute(sql`
    INSERT INTO inventory_cost_layers (
      warehouse_id,
      product_id,
      source_movement_id,
      document_type,
      document_id,
      layer_kind,
      received_at,
      original_qty,
      remaining_qty,
      unit_cost,
      base_unit_cost,
      extra_unit_cost,
      cost_source,
      source_cost_layer_id,
      source_allocation_id,
      is_closed,
      is_voided,
      is_pre_cutover_test
    )
    VALUES (
      ${input.warehouseId}::uuid,
      ${input.productId}::uuid,
      ${input.sourceMovementId}::uuid,
      ${input.documentType},
      ${input.documentId}::uuid,
      ${input.layerKind},
      ${receivedAtIso}::timestamptz,
      ${originalQtyStr}::numeric(14,3),
      ${originalQtyStr}::numeric(14,3),
      ${unitCostStr !== null ? sql`${unitCostStr}::numeric(14,2)` : sql`NULL`},
      ${baseUnitCostStr !== null ? sql`${baseUnitCostStr}::numeric(14,2)` : sql`NULL`},
      ${extraUnitCostStr}::numeric(14,2),
      ${effectiveCostSource},
      ${input.sourceCostLayerId ? sql`${input.sourceCostLayerId}::uuid` : sql`NULL`},
      ${input.sourceAllocationId ? sql`${input.sourceAllocationId}::uuid` : sql`NULL`},
      FALSE,
      FALSE,
      ${input.isPreCutoverTest}
    )
    RETURNING id
  `);
  const layerRow = normalizeSqlRows<{ id: string }>(insertedLayerRes)[0];
  if (!layerRow) {
    throw new AppError(500, 'COST_LAYER_INSERT_FAILED', 'Не удалось создать партию себестоимости FIFO.');
  }

  // 2. Settle any open BR-022 negative-stock queue entries FIFO
  const settlement = await settleOpenNegativeQueueFromLayerInTx(tx, {
    layerId: layerRow.id,
    warehouseId: input.warehouseId,
    productId: input.productId,
    availableQtyMilli: originalQtyMilli,
    unitCostCents,
    isPreCutoverTest: input.isPreCutoverTest,
    actorUserId: input.actorUserId ?? null,
    auditSource: input.auditSource ?? 'api',
    requestId: input.requestId ?? null,
    trigger: 'layer_created',
  });

  const isClosed = settlement.remainingQtyMilli === 0n;
  const finalRemainingStr = formatScaledDecimal(settlement.remainingQtyMilli, 3);

  return {
    layerId: layerRow.id,
    originalQty: originalQtyStr,
    remainingQty: finalRemainingStr,
    unitCost: unitCostStr,
    costSource: effectiveCostSource,
    isClosed,
    settledDeficits: settlement.settledDeficits,
    settlementAuditLogId: settlement.settlementAuditLogId,
  };
}

export interface ConsumeFifoInput {
  warehouseId: string;
  productId: string;
  outflowMovementId: string;
  documentType: OutflowDocumentType;
  documentId: string;
  documentItemId?: string | null;
  occurredAt: Date;
  qty: string;
  isPreCutoverTest: boolean;
}

export interface FifoAllocationRecord {
  allocationId: string;
  costLayerId: string;
  allocatedQty: string;
  unitCost: string | null;
  totalCost: string | null;
  costSource?: CostSourceType;
  sourceReceivedAt?: Date | null;
}

export interface ConsumeFifoResult {
  requestedQty: string;
  allocatedQty: string;
  shortageQty: string;
  totalAllocatedCost: string;
  weightedUnitCost: string | null;
  costCompleteness: CostCompletenessStatus;
  allocations: FifoAllocationRecord[];
  negativeQueueEntryId: string | null;
}

interface LockedCostLayerRow {
  id: string;
  remaining_qty: string;
  unit_cost: string | null;
  cost_source?: CostSourceType;
  received_at?: string;
}

/**
 * Consumes open FIFO cost layers for an outbound ERP movement inside `tx`.
 * Implements BR-022: if requested quantity exceeds open layers, consumes all
 * available layers and enqueues the exact shortage in `inventory_negative_stock_queue`
 * without blocking the sale or write-off.
 */
export async function consumeFifoCostLayersInTx(
  tx: DbExecutor,
  input: ConsumeFifoInput,
): Promise<ConsumeFifoResult> {
  assertUuid(input.warehouseId, 'warehouseId');
  assertUuid(input.productId, 'productId');
  assertUuid(input.outflowMovementId, 'outflowMovementId');
  assertUuid(input.documentId, 'documentId');
  if (input.documentItemId) {
    assertUuid(input.documentItemId, 'documentItemId');
  }

  const requestedQtyMilli = parseScaledDecimal(input.qty, 3, 'qty');
  if (requestedQtyMilli <= 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Количество списания по FIFO должно быть больше нуля.');
  }

  // Lock open layers strictly in FIFO order
  const openLayersRes = await tx.execute(sql`
    SELECT
      id,
      remaining_qty::text AS remaining_qty,
      unit_cost::text AS unit_cost,
      cost_source,
      received_at::text AS received_at
    FROM inventory_cost_layers
    WHERE warehouse_id = ${input.warehouseId}::uuid
      AND product_id = ${input.productId}::uuid
      AND remaining_qty > 0
      AND is_voided = FALSE
    ORDER BY received_at ASC, created_at ASC, id ASC
    FOR UPDATE
  `);
  const openLayers = normalizeSqlRows<LockedCostLayerRow>(openLayersRes);

  let remainingNeededMilli = requestedQtyMilli;
  let totalAllocatedMilli = 0n;
  let knownCostAllocatedMilli = 0n;
  let totalAllocatedCostCents = 0n;
  const allocations: FifoAllocationRecord[] = [];

  for (const layer of openLayers) {
    if (remainingNeededMilli <= 0n) break;

    const layerAvailMilli = parseScaledDecimal(layer.remaining_qty, 3, 'remaining_qty');
    if (layerAvailMilli <= 0n) continue;

    const unitCostCents =
      layer.unit_cost !== null ? parseScaledDecimal(layer.unit_cost, 2, 'unit_cost') : null;
    const takeMilli = remainingNeededMilli < layerAvailMilli ? remainingNeededMilli : layerAvailMilli;
    const allocTotalCostCents =
      unitCostCents !== null ? multiplyQtyByUnitCostCents(takeMilli, unitCostCents) : null;

    const takeQtyStr = formatScaledDecimal(takeMilli, 3);
    const unitCostStr = unitCostCents !== null ? formatScaledDecimal(unitCostCents, 2) : null;
    const allocTotalCostStr =
      allocTotalCostCents !== null ? formatScaledDecimal(allocTotalCostCents, 2) : null;
    const nextLayerRemMilli = layerAvailMilli - takeMilli;
    const nextLayerRemStr = formatScaledDecimal(nextLayerRemMilli, 3);
    const layerClosed = nextLayerRemMilli === 0n;

    await tx.execute(sql`
      UPDATE inventory_cost_layers
      SET
        remaining_qty = ${nextLayerRemStr}::numeric(14,3),
        is_closed = ${layerClosed},
        updated_at = now()
      WHERE id = ${layer.id}::uuid
    `);

    const allocInsertRes = await tx.execute(sql`
      INSERT INTO inventory_cost_allocations (
        cost_layer_id,
        outflow_movement_id,
        warehouse_id,
        product_id,
        allocated_qty,
        unit_cost,
        total_cost,
        settled_queue_id,
        is_reversed,
        is_pre_cutover_test
      )
      VALUES (
        ${layer.id}::uuid,
        ${input.outflowMovementId}::uuid,
        ${input.warehouseId}::uuid,
        ${input.productId}::uuid,
        ${takeQtyStr}::numeric(14,3),
        ${unitCostStr !== null ? sql`${unitCostStr}::numeric(14,2)` : sql`NULL`},
        ${allocTotalCostStr !== null ? sql`${allocTotalCostStr}::numeric(14,2)` : sql`NULL`},
        NULL,
        FALSE,
        ${input.isPreCutoverTest}
      )
      RETURNING id
    `);
    const allocRow = normalizeSqlRows<{ id: string }>(allocInsertRes)[0];
    if (!allocRow) {
      throw new AppError(500, 'FIFO_ALLOCATION_FAILED', 'Не удалось записать FIFO-распределение расхода.');
    }

    allocations.push({
      allocationId: allocRow.id,
      costLayerId: layer.id,
      allocatedQty: takeQtyStr,
      unitCost: unitCostStr,
      totalCost: allocTotalCostStr,
      costSource: layer.cost_source ?? (unitCostStr === null ? 'unknown' : 'purchase_doc'),
      sourceReceivedAt: layer.received_at ? new Date(layer.received_at) : null,
    });

    remainingNeededMilli -= takeMilli;
    totalAllocatedMilli += takeMilli;
    if (allocTotalCostCents !== null) {
      knownCostAllocatedMilli += takeMilli;
      totalAllocatedCostCents += allocTotalCostCents;
    }
  }

  // BR-022: Enqueue uncovered shortage instead of blocking the sale / outflow
  let negativeQueueEntryId: string | null = null;
  if (remainingNeededMilli > 0n) {
    const shortageStr = formatScaledDecimal(remainingNeededMilli, 3);
    const occurredAtIso = input.occurredAt.toISOString();

    const queueRes = await tx.execute(sql`
      INSERT INTO inventory_negative_stock_queue (
        warehouse_id,
        product_id,
        outflow_movement_id,
        document_type,
        document_id,
        document_item_id,
        occurred_at,
        shortage_qty,
        settled_qty,
        status,
        is_pre_cutover_test
      )
      VALUES (
        ${input.warehouseId}::uuid,
        ${input.productId}::uuid,
        ${input.outflowMovementId}::uuid,
        ${input.documentType},
        ${input.documentId}::uuid,
        ${input.documentItemId ? sql`${input.documentItemId}::uuid` : sql`NULL`},
        ${occurredAtIso}::timestamptz,
        ${shortageStr}::numeric(14,3),
        0,
        'open',
        ${input.isPreCutoverTest}
      )
      RETURNING id
    `);
    const queueRow = normalizeSqlRows<{ id: string }>(queueRes)[0];
    if (!queueRow) {
      throw new AppError(
        500,
        'NEGATIVE_STOCK_QUEUE_FAILED',
        'Не удалось зафиксировать дефицит себестоимости в очереди BR-022.',
      );
    }
    negativeQueueEntryId = queueRow.id;
  }

  const costCompleteness = classifyCostCompleteness(requestedQtyMilli, knownCostAllocatedMilli);
  const weightedUnitCost =
    knownCostAllocatedMilli > 0n
      ? formatScaledDecimal(
          computeWeightedUnitCostCents(totalAllocatedCostCents, knownCostAllocatedMilli),
          2,
        )
      : null;

  return {
    requestedQty: formatScaledDecimal(requestedQtyMilli, 3),
    allocatedQty: formatScaledDecimal(totalAllocatedMilli, 3),
    shortageQty: formatScaledDecimal(remainingNeededMilli, 3),
    totalAllocatedCost: formatScaledDecimal(totalAllocatedCostCents, 2),
    weightedUnitCost,
    costCompleteness,
    allocations,
    negativeQueueEntryId,
  };
}

export interface ReverseOutflowCostAllocationsResult {
  reversedAllocationsCount: number;
  restoredQty: string;
  cancelledQueueEntryId: string | null;
  settledDeficits: SettledNegativeStockEntry[];
}

/**
 * Reverses all FIFO cost allocations and cancels any open BR-022 negative-stock
 * queue record belonging to an outflow movement being reversed/cancelled.
 * After restoring `remaining_qty` on originating non-voided FIFO layers, immediately
 * settles any remaining open/partially_settled BR-022 negative-stock queue rows for the
 * same `(warehouse_id, product_id)` strictly in FIFO layer and chronological queue order.
 * Never mutates posted `sale_items.unit_cost`. Idempotent on repeated calls.
 */
export async function reverseOutflowCostAllocationsInTx(
  tx: DbExecutor,
  input: {
    originalOutflowMovementId: string;
    reversalMovementId: string;
    actorUserId?: string | null;
    auditSource?: ReversalAuditSource;
    requestId?: string | null;
  },
): Promise<ReverseOutflowCostAllocationsResult> {
  assertUuid(input.originalOutflowMovementId, 'originalOutflowMovementId');
  assertUuid(input.reversalMovementId, 'reversalMovementId');
  if (input.actorUserId) {
    assertUuid(input.actorUserId, 'actorUserId');
  }

  // 1. Cancel any pending BR-022 queue entry for this outflow BEFORE re-settling
  const cancelQueueRes = await tx.execute(sql`
    UPDATE inventory_negative_stock_queue
    SET
      status = 'cancelled',
      cancelled_at = now(),
      updated_at = now()
    WHERE outflow_movement_id = ${input.originalOutflowMovementId}::uuid
      AND status <> 'cancelled'
    RETURNING id
  `);
  const cancelledQueueRow = normalizeSqlRows<{ id: string }>(cancelQueueRes)[0];

  // 2. Lock active allocations in deterministic layer order to avoid deadlocks
  const allocsRes = await tx.execute(sql`
    SELECT
      id,
      cost_layer_id,
      allocated_qty::text AS allocated_qty
    FROM inventory_cost_allocations
    WHERE outflow_movement_id = ${input.originalOutflowMovementId}::uuid
      AND is_reversed = FALSE
    ORDER BY cost_layer_id ASC, id ASC
    FOR UPDATE
  `);
  const allocs = normalizeSqlRows<{
    id: string;
    cost_layer_id: string;
    allocated_qty: string;
  }>(allocsRes);

  let totalRestoredMilli = 0n;
  const restoredLayerIdSet = new Set<string>();

  for (const alloc of allocs) {
    const qtyMilli = parseScaledDecimal(alloc.allocated_qty, 3, 'allocated_qty');
    const qtyStr = formatScaledDecimal(qtyMilli, 3);

    // Lock and restore originating non-voided cost layer
    const layerRes = await tx.execute(sql`
      SELECT id, is_voided
      FROM inventory_cost_layers
      WHERE id = ${alloc.cost_layer_id}::uuid
      FOR UPDATE
    `);
    const layerRow = normalizeSqlRows<{ id: string; is_voided: boolean }>(layerRes)[0];

    if (layerRow && !layerRow.is_voided) {
      await tx.execute(sql`
        UPDATE inventory_cost_layers
        SET
          remaining_qty = remaining_qty + (${qtyStr}::numeric(14,3)),
          is_closed = FALSE,
          updated_at = now()
        WHERE id = ${alloc.cost_layer_id}::uuid
      `);
      restoredLayerIdSet.add(alloc.cost_layer_id);
    }

    await tx.execute(sql`
      UPDATE inventory_cost_allocations
      SET
        is_reversed = TRUE,
        reversed_by_movement_id = ${input.reversalMovementId}::uuid,
        reversed_at = now()
      WHERE id = ${alloc.id}::uuid
    `);

    totalRestoredMilli += qtyMilli;
  }

  // 3. Re-settle open BR-022 negative-stock queue rows using restored layers in strict FIFO order
  const settledDeficits: SettledNegativeStockEntry[] = [];
  const restoredLayerIds = Array.from(restoredLayerIdSet);
  if (restoredLayerIds.length > 0) {
    const restoredLayersRes = await tx.execute(sql`
      SELECT
        id,
        warehouse_id,
        product_id,
        remaining_qty::text AS remaining_qty,
        unit_cost::text AS unit_cost,
        is_pre_cutover_test
      FROM inventory_cost_layers
      WHERE id IN (${sql.join(
        restoredLayerIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        AND is_voided = FALSE
        AND remaining_qty > 0
      ORDER BY received_at ASC, created_at ASC, id ASC
      FOR UPDATE
    `);
    const restoredLayers = normalizeSqlRows<{
      id: string;
      warehouse_id: string;
      product_id: string;
      remaining_qty: string;
      unit_cost: string | null;
      is_pre_cutover_test: boolean;
    }>(restoredLayersRes);

    for (const layer of restoredLayers) {
      const availMilli = parseScaledDecimal(layer.remaining_qty, 3, 'remaining_qty');
      if (availMilli <= 0n) continue;
      const unitCostCents =
        layer.unit_cost !== null ? parseScaledDecimal(layer.unit_cost, 2, 'unit_cost') : null;

      const settlement = await settleOpenNegativeQueueFromLayerInTx(tx, {
        layerId: layer.id,
        warehouseId: layer.warehouse_id,
        productId: layer.product_id,
        availableQtyMilli: availMilli,
        unitCostCents,
        isPreCutoverTest: layer.is_pre_cutover_test,
        actorUserId: input.actorUserId ?? null,
        auditSource: input.auditSource ?? 'api',
        requestId: input.requestId ?? null,
        trigger: 'outflow_reversed',
      });
      settledDeficits.push(...settlement.settledDeficits);
    }
  }

  return {
    reversedAllocationsCount: allocs.length,
    restoredQty: formatScaledDecimal(totalRestoredMilli, 3),
    cancelledQueueEntryId: cancelledQueueRow?.id ?? null,
    settledDeficits,
  };
}

export interface VoidInboundCostLayerInput {
  sourceMovementId: string;
  reversalMovementId?: string | null;
  allowNegativeQueueSettlementRollback?: boolean;
  actorUserId?: string | null;
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
}

export interface RolledBackQueueSettlementEntry {
  queueId: string;
  rolledBackQty: string;
  newSettledQty: string;
  newStatus: 'open' | 'partially_settled';
}

export interface VoidedCostLayerResult {
  layerId: string;
  voidedQty: string;
  rolledBackSettlements?: RolledBackQueueSettlementEntry[];
}

interface LockedInboundLayerForVoidRow {
  id: string;
  warehouse_id: string;
  product_id: string;
  layer_kind: CostLayerKind;
  original_qty: string;
  remaining_qty: string;
  is_voided: boolean;
}

interface LockedLayerAllocationRow {
  id: string;
  outflow_movement_id: string;
  allocated_qty: string;
  settled_queue_id: string | null;
}

interface PlannedLayerRollback {
  layer: LockedInboundLayerForVoidRow;
  allocationIds: string[];
  queueRollbacks: Array<{
    queueId: string;
    rollbackMilli: bigint;
    nextSettledMilli: bigint;
    nextStatus: 'open' | 'partially_settled';
  }>;
}

/**
 * Internal Policy 4A validator & executor for voiding one or more locked inbound cost layers.
 * - If a layer is untouched (`remaining_qty == original_qty`), voids it directly.
 * - If a layer has active allocations:
 *   - When `allowNegativeQueueSettlementRollback` is enabled (default `true` for `customer_return`
 *     layers, `false` for all other layer kinds) AND EVERY active allocation on the layer is a
 *     BR-022 negative-stock queue settlement (`settled_queue_id IS NOT NULL`) with no subsequent
 *     outflow consumption, atomically rolls back those queue settlements (`settled_qty`, `status`,
 *     `settled_at`), marks the allocations `is_reversed = TRUE`, voids the layer, and writes
 *     a strict audit log entry.
 *   - Otherwise (any subsequent outflow consumption or non-return layer), rejects with
 *     HTTP 409 `COST_LAYER_ALREADY_CONSUMED` before mutating anything.
 */
async function validateAndVoidInboundLayersInTx(
  tx: DbExecutor,
  activeLayers: LockedInboundLayerForVoidRow[],
  input: VoidInboundCostLayerInput,
  conflictMessage: string,
): Promise<VoidedCostLayerResult[]> {
  if (activeLayers.length === 0) {
    return [];
  }

  if (input.reversalMovementId) {
    assertUuid(input.reversalMovementId, 'reversalMovementId');
  }
  if (input.actorUserId) {
    assertUuid(input.actorUserId, 'actorUserId');
  }

  // Phase 1: Validate all active layers & lock all involved allocations/queue rows before any mutation
  const plans: PlannedLayerRollback[] = [];
  const queueDeltaById = new Map<string, bigint>();
  const layerQueueDeltas = new Map<string, Map<string, bigint>>();
  const layerAllocIds = new Map<string, string[]>();

  for (const layer of activeLayers) {
    const origMilli = parseScaledDecimal(layer.original_qty, 3, 'original_qty');
    const remMilli = parseScaledDecimal(layer.remaining_qty, 3, 'remaining_qty');

    if (remMilli >= origMilli) {
      layerAllocIds.set(layer.id, []);
      layerQueueDeltas.set(layer.id, new Map());
      continue;
    }

    const consumedMilli = origMilli - remMilli;
    const consumedStr = formatScaledDecimal(consumedMilli, 3);
    const canRollbackSettlement =
      input.allowNegativeQueueSettlementRollback ?? layer.layer_kind === 'customer_return';

    if (!canRollbackSettlement) {
      throw new AppError(409, 'COST_LAYER_ALREADY_CONSUMED', `${conflictMessage} (${consumedStr}).`, {
        layerId: layer.id,
        originalQty: layer.original_qty,
        remainingQty: layer.remaining_qty,
        consumedQty: consumedStr,
      });
    }

    const activeAllocsRes = await tx.execute(sql`
      SELECT
        id,
        outflow_movement_id,
        allocated_qty::text AS allocated_qty,
        settled_queue_id
      FROM inventory_cost_allocations
      WHERE cost_layer_id = ${layer.id}::uuid
        AND is_reversed = FALSE
      ORDER BY id ASC
      FOR UPDATE
    `);
    const activeAllocs = normalizeSqlRows<LockedLayerAllocationRow>(activeAllocsRes);

    let sumAllocMilli = 0n;
    const perLayerQueueMap = new Map<string, bigint>();
    let hasNonSettlementConsumption = false;

    for (const alloc of activeAllocs) {
      const allocMilli = parseScaledDecimal(alloc.allocated_qty, 3, 'allocated_qty');
      sumAllocMilli += allocMilli;
      if (!alloc.settled_queue_id) {
        hasNonSettlementConsumption = true;
      } else {
        perLayerQueueMap.set(
          alloc.settled_queue_id,
          (perLayerQueueMap.get(alloc.settled_queue_id) ?? 0n) + allocMilli,
        );
      }
    }

    if (activeAllocs.length === 0 || hasNonSettlementConsumption || sumAllocMilli !== consumedMilli) {
      throw new AppError(
        409,
        'COST_LAYER_ALREADY_CONSUMED',
        `Невозможно отменить возврат: часть партии (${consumedStr}) уже списана последующими расходными операциями FIFO.`,
        {
          layerId: layer.id,
          originalQty: layer.original_qty,
          remainingQty: layer.remaining_qty,
          consumedQty: consumedStr,
        },
      );
    }

    if (!input.reversalMovementId) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Для безопасного отката закрытия очереди BR-022 при отмене возврата требуется reversalMovementId.',
        { layerId: layer.id },
      );
    }

    layerAllocIds.set(
      layer.id,
      activeAllocs.map((a) => a.id),
    );
    layerQueueDeltas.set(layer.id, perLayerQueueMap);
    for (const [qId, deltaMilli] of perLayerQueueMap.entries()) {
      queueDeltaById.set(qId, (queueDeltaById.get(qId) ?? 0n) + deltaMilli);
    }
  }

  // Lock all affected negative-stock queue rows deterministically and verify rollback safety
  const queueStateById = new Map<string, { settledMilli: bigint; shortageMilli: bigint }>();
  const sortedQueueIds = Array.from(queueDeltaById.keys()).sort();
  if (sortedQueueIds.length > 0) {
    const queueRowsRes = await tx.execute(sql`
      SELECT
        id,
        shortage_qty::text AS shortage_qty,
        settled_qty::text AS settled_qty,
        status
      FROM inventory_negative_stock_queue
      WHERE id IN (${sql.join(
        sortedQueueIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      ORDER BY id ASC
      FOR UPDATE
    `);
    const queueRows = normalizeSqlRows<{
      id: string;
      shortage_qty: string;
      settled_qty: string;
      status: string;
    }>(queueRowsRes);

    const queueRowMap = new Map(queueRows.map((r) => [r.id, r]));
    for (const qId of sortedQueueIds) {
      const qRow = queueRowMap.get(qId);
      const totalRollbackMilli = queueDeltaById.get(qId) ?? 0n;
      if (!qRow || (qRow.status !== 'partially_settled' && qRow.status !== 'settled')) {
        throw new AppError(
          409,
          'COST_LAYER_ALREADY_CONSUMED',
          'Невозможно откатить закрытие очереди отрицательного остатка BR-022: состояние записи очереди изменилось.',
          { queueId: qId, status: qRow?.status ?? null },
        );
      }
      const shortageMilli = parseScaledDecimal(qRow.shortage_qty, 3, 'shortage_qty');
      const settledMilli = parseScaledDecimal(qRow.settled_qty, 3, 'settled_qty');
      if (settledMilli < totalRollbackMilli) {
        throw new AppError(
          409,
          'COST_LAYER_ALREADY_CONSUMED',
          'Невозможно откатить закрытие очереди отрицательного остатка BR-022: недостаточно закрытого количества.',
          { queueId: qId, settledQty: qRow.settled_qty },
        );
      }
      queueStateById.set(qId, { settledMilli, shortageMilli });
    }
  }

  // Build exact rollback plans per layer
  for (const layer of activeLayers) {
    const allocationIds = layerAllocIds.get(layer.id) ?? [];
    const perLayerQueueMap = layerQueueDeltas.get(layer.id) ?? new Map<string, bigint>();
    const queueRollbacks: PlannedLayerRollback['queueRollbacks'] = [];

    for (const qId of Array.from(perLayerQueueMap.keys()).sort()) {
      const rollbackMilli = perLayerQueueMap.get(qId)!;
      const state = queueStateById.get(qId)!;
      const nextSettledMilli = state.settledMilli - rollbackMilli;
      state.settledMilli = nextSettledMilli;
      const nextStatus: 'open' | 'partially_settled' =
        nextSettledMilli === 0n ? 'open' : 'partially_settled';
      queueRollbacks.push({
        queueId: qId,
        rollbackMilli,
        nextSettledMilli,
        nextStatus,
      });
    }

    plans.push({
      layer,
      allocationIds,
      queueRollbacks,
    });
  }

  // Phase 2: Execute validated rollbacks and void all layers atomically
  const voided: VoidedCostLayerResult[] = [];
  for (const plan of plans) {
    const rolledBackSettlements: RolledBackQueueSettlementEntry[] = [];

    for (const qr of plan.queueRollbacks) {
      const nextSettledStr = formatScaledDecimal(qr.nextSettledMilli, 3);
      await tx.execute(sql`
        UPDATE inventory_negative_stock_queue
        SET
          settled_qty = ${nextSettledStr}::numeric(14,3),
          status = ${qr.nextStatus},
          settled_at = NULL,
          updated_at = now()
        WHERE id = ${qr.queueId}::uuid
      `);
      rolledBackSettlements.push({
        queueId: qr.queueId,
        rolledBackQty: formatScaledDecimal(qr.rollbackMilli, 3),
        newSettledQty: nextSettledStr,
        newStatus: qr.nextStatus,
      });
    }

    if (plan.allocationIds.length > 0 && input.reversalMovementId) {
      await tx.execute(sql`
        UPDATE inventory_cost_allocations
        SET
          is_reversed = TRUE,
          reversed_by_movement_id = ${input.reversalMovementId}::uuid,
          reversed_at = now()
        WHERE id IN (${sql.join(
          plan.allocationIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      `);
    }

    await tx.execute(sql`
      UPDATE inventory_cost_layers
      SET
        remaining_qty = 0,
        is_closed = TRUE,
        is_voided = TRUE,
        updated_at = now()
      WHERE id = ${plan.layer.id}::uuid
    `);

    if (rolledBackSettlements.length > 0) {
      await writeAuditLogStrict(
        {
          actorUserId: input.actorUserId ?? null,
          source: input.auditSource ?? 'api',
          action: 'fifo.return_settlement_rolled_back',
          entityType: 'inventory_cost_layer',
          entityId: plan.layer.id,
          newValues: {
            warehouseId: plan.layer.warehouse_id,
            productId: plan.layer.product_id,
            layerKind: plan.layer.layer_kind,
            sourceMovementId: input.sourceMovementId,
            reversalMovementId: input.reversalMovementId ?? null,
            rolledBackAllocationIds: plan.allocationIds,
            rolledBackSettlements,
          },
          result: 'success',
          requestId: input.requestId ?? null,
        },
        tx,
      );
    }

    voided.push({
      layerId: plan.layer.id,
      voidedQty: plan.layer.original_qty,
      ...(rolledBackSettlements.length > 0 ? { rolledBackSettlements } : {}),
    });
  }

  return voided;
}

/**
 * Voids an inbound FIFO cost layer when its originating receipt/inbound movement is cancelled.
 * Rejects with 409 COST_LAYER_ALREADY_CONSUMED if any quantity from the layer is consumed
 * by subsequent outflows. For `customer_return` layers (Policy 4A), safely rolls back
 * BR-022 negative-stock queue settlements when no subsequent outflow consumed the layer.
 */
export async function voidInboundCostLayerInTx(
  tx: DbExecutor,
  input: VoidInboundCostLayerInput,
): Promise<VoidedCostLayerResult | null> {
  assertUuid(input.sourceMovementId, 'sourceMovementId');

  const layerRes = await tx.execute(sql`
    SELECT
      id,
      warehouse_id,
      product_id,
      layer_kind,
      original_qty::text AS original_qty,
      remaining_qty::text AS remaining_qty,
      is_voided
    FROM inventory_cost_layers
    WHERE source_movement_id = ${input.sourceMovementId}::uuid
    FOR UPDATE
  `);
  const layer = normalizeSqlRows<LockedInboundLayerForVoidRow>(layerRes)[0];

  if (!layer || layer.is_voided) {
    return null;
  }

  const voided = await validateAndVoidInboundLayersInTx(
    tx,
    [layer],
    input,
    'Невозможно отменить поступление: часть партии уже списана в расходах FIFO',
  );
  return voided[0] ?? null;
}

/**
 * Plural-safe inbound cost layer voider for movements that may have generated
 * multiple FIFO layers (such as inter-warehouse transfer_in preserving multiple
 * source batches) or customer returns (Policy 4A safe BR-022 rollback).
 * Rejects with 409 COST_LAYER_ALREADY_CONSUMED if ANY layer has been consumed
 * by subsequent outflow operations.
 */
export async function voidInboundCostLayersByMovementInTx(
  tx: DbExecutor,
  input: VoidInboundCostLayerInput,
): Promise<VoidedCostLayerResult[]> {
  assertUuid(input.sourceMovementId, 'sourceMovementId');

  const layersRes = await tx.execute(sql`
    SELECT
      id,
      warehouse_id,
      product_id,
      layer_kind,
      original_qty::text AS original_qty,
      remaining_qty::text AS remaining_qty,
      is_voided
    FROM inventory_cost_layers
    WHERE source_movement_id = ${input.sourceMovementId}::uuid
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
  `);
  const layers = normalizeSqlRows<LockedInboundLayerForVoidRow>(layersRes);
  const activeLayers = layers.filter((l) => !l.is_voided);

  return validateAndVoidInboundLayersInTx(
    tx,
    activeLayers,
    input,
    'Невозможно отменить поступление или перемещение: часть партии уже списана в расходах FIFO',
  );
}

export interface TransferFifoInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  productId: string;
  outflowMovementId: string;
  inflowMovementId: string;
  documentId: string;
  documentItemId?: string | null;
  transferredAt: Date;
  qty: string;
  isPreCutoverTest: boolean;
  actorUserId?: string | null;
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
}

export interface TransferFifoResult {
  consumption: ConsumeFifoResult;
  createdLayers: CreateCostLayerResult[];
}

/**
 * Transfers FIFO cost layers from `fromWarehouseId` to `toWarehouseId` inside `tx`.
 * Preserves each consumed source layer's original `unit_cost`, `cost_source`,
 * `received_at`, `source_cost_layer_id`, and `source_allocation_id`.
 * If `fromWarehouseId` had a BR-022 shortage, creates a matching unknown-cost
 * (`unit_cost = NULL`) layer on `toWarehouseId` without fabricating 0.00 cost.
 */
export async function transferFifoCostLayersInTx(
  tx: DbExecutor,
  input: TransferFifoInput,
): Promise<TransferFifoResult> {
  const consumption = await consumeFifoCostLayersInTx(tx, {
    warehouseId: input.fromWarehouseId,
    productId: input.productId,
    outflowMovementId: input.outflowMovementId,
    documentType: 'stock_transfer',
    documentId: input.documentId,
    documentItemId: input.documentItemId ?? null,
    occurredAt: input.transferredAt,
    qty: input.qty,
    isPreCutoverTest: input.isPreCutoverTest,
  });

  const createdLayers: CreateCostLayerResult[] = [];
  for (const alloc of consumption.allocations) {
    const created = await createCostLayerAndSettleDeficitsInTx(tx, {
      warehouseId: input.toWarehouseId,
      productId: input.productId,
      sourceMovementId: input.inflowMovementId,
      documentType: 'stock_transfer',
      documentId: input.documentId,
      layerKind: 'transfer_in',
      receivedAt: alloc.sourceReceivedAt ?? input.transferredAt,
      qty: alloc.allocatedQty,
      unitCost: alloc.unitCost,
      costSource: alloc.costSource ?? (alloc.unitCost === null ? 'unknown' : 'erp_calculated'),
      sourceCostLayerId: alloc.costLayerId,
      sourceAllocationId: alloc.allocationId,
      isPreCutoverTest: input.isPreCutoverTest,
      actorUserId: input.actorUserId ?? null,
      auditSource: input.auditSource ?? 'api',
      requestId: input.requestId ?? null,
    });
    createdLayers.push(created);
  }

  // Honest unknown-cost transfer layer for any BR-022 shortage quantity on source warehouse
  const shortageMilli = parseScaledDecimal(consumption.shortageQty, 3, 'shortageQty');
  if (shortageMilli > 0n) {
    const shortageLayer = await createCostLayerAndSettleDeficitsInTx(tx, {
      warehouseId: input.toWarehouseId,
      productId: input.productId,
      sourceMovementId: input.inflowMovementId,
      documentType: 'stock_transfer',
      documentId: input.documentId,
      layerKind: 'transfer_in',
      receivedAt: input.transferredAt,
      qty: consumption.shortageQty,
      unitCost: null,
      costSource: 'unknown',
      sourceCostLayerId: null,
      sourceAllocationId: null,
      isPreCutoverTest: input.isPreCutoverTest,
      actorUserId: input.actorUserId ?? null,
      auditSource: input.auditSource ?? 'api',
      requestId: input.requestId ?? null,
    });
    createdLayers.push(shortageLayer);
  }

  return {
    consumption,
    createdLayers,
  };
}

