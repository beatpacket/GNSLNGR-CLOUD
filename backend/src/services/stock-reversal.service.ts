import { sql } from 'drizzle-orm';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { AppError } from './auth.service.ts';

export type ReversalAuditSource = 'web_ui' | 'api' | 'worker' | 'storefront_api';

export interface ReverseMovementAuditContext {
  actorUserId: string;
  reason: string;
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
  occurredAt?: Date;
}

export interface ReverseSingleMovementInput extends ReverseMovementAuditContext {
  movementId: string;
}

export interface ReverseDocumentMovementsInput extends ReverseMovementAuditContext {
  documentType:
    | 'sale'
    | 'purchase_receipt'
    | 'return'
    | 'stock_adjustment'
    | 'inventory_count'
    | 'stock_transfer';
  documentId: string;
  allowEmpty?: boolean;
}

export interface ReversedMovementEntry {
  originalMovementId: string;
  reversalMovementId: string;
  warehouseId: string;
  productId: string;
  movementType: string;
  originalQtyDelta: string;
  reversalQtyDelta: string;
  isPreCutoverTest: boolean;
}

export interface ReversedDocumentMovementsResult {
  documentType: string;
  documentId: string;
  reversals: ReversedMovementEntry[];
  auditLogId: string | null;
}

interface LockedStockMovementRow {
  id: string;
  warehouse_id: string;
  product_id: string;
  movement_type: string;
  qty_delta: string;
  unit_cost: string | null;
  cost_source: string;
  unit_price: string | null;
  document_type: string;
  document_id: string;
  document_item_id: string | null;
  source: string;
  is_reversal: boolean;
  reversal_of_movement_id: string | null;
  is_pre_cutover_test: boolean;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректный идентификатор ${fieldName}.`);
  }
}

function assertReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      400,
      'REVERSAL_REASON_REQUIRED',
      'Для сторнирования складского движения требуется указать причину.',
    );
  }
  return trimmed;
}

function extractPgErrorDetails(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let i = 0; i < 6 && current && typeof current === 'object'; i += 1) {
    const obj = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof obj.code === 'string') {
      return {
        code: obj.code,
        ...(typeof obj.constraint === 'string' ? { constraint: obj.constraint } : {}),
      };
    }
    current = obj.cause;
  }
  return {};
}

function normalizeSqlRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) {
    return result as T[];
  }
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

/**
 * Core internal routine: locks inventory_balances deterministically, inserts compensating
 * reversal rows into stock_movements, and atomically updates physical_qty & ledger_qty
 * using exact PostgreSQL NUMERIC(14,3) arithmetic.
 */
async function executeMovementsReversalInTx(
  tx: DbExecutor,
  lockedOriginals: LockedStockMovementRow[],
  context: {
    actorUserId: string;
    reason: string;
    occurredAt: Date;
  },
): Promise<ReversedMovementEntry[]> {
  // 1. Validate every locked row before mutating anything
  for (const orig of lockedOriginals) {
    if (orig.source !== 'erp') {
      throw new AppError(
        409,
        'HISTORICAL_MOVEMENT_IMMUTABLE',
        'Исторические движения CloudShop неизменяемы и не могут быть сторнированы.',
        { movementId: orig.id, source: orig.source },
      );
    }
    if (orig.is_reversal) {
      throw new AppError(
        409,
        'CANNOT_REVERSE_REVERSAL',
        'Нельзя сторнировать уже сторнирующее складское движение.',
        { movementId: orig.id, reversalOfMovementId: orig.reversal_of_movement_id },
      );
    }
  }

  // 2. Check for existing reversals (pre-check before INSERT; DB unique index is the final guard)
  const originalIds = lockedOriginals.map((row) => row.id);
  const existingReversalsResult = await tx.execute(sql`
    SELECT reversal_of_movement_id
    FROM stock_movements
    WHERE reversal_of_movement_id IN (${sql.join(
      originalIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
  `);
  const existingReversals = normalizeSqlRows<{ reversal_of_movement_id: string }>(
    existingReversalsResult,
  );
  if (existingReversals.length > 0) {
    throw new AppError(
      409,
      'MOVEMENT_ALREADY_REVERSED',
      'Одно или несколько складских движений уже были сторнированы ранее.',
      {
        alreadyReversedMovementIds: existingReversals.map((r) => r.reversal_of_movement_id),
      },
    );
  }

  // 3. Deterministically ensure & lock inventory_balances rows (warehouse_id ASC, product_id ASC)
  const balanceKeySet = new Set<string>();
  const balancePairs: Array<{ warehouseId: string; productId: string }> = [];
  for (const row of lockedOriginals) {
    const key = `${row.warehouse_id}::${row.product_id}`;
    if (!balanceKeySet.has(key)) {
      balanceKeySet.add(key);
      balancePairs.push({ warehouseId: row.warehouse_id, productId: row.product_id });
    }
  }
  balancePairs.sort((a, b) => {
    const wCmp = a.warehouseId.localeCompare(b.warehouseId);
    return wCmp !== 0 ? wCmp : a.productId.localeCompare(b.productId);
  });

  for (const pair of balancePairs) {
    await tx.execute(sql`
      INSERT INTO inventory_balances (
        warehouse_id,
        product_id,
        physical_qty,
        ledger_qty,
        reserved_qty,
        pending_external_outflow_qty,
        external_sync_status,
        updated_at
      )
      VALUES (
        ${pair.warehouseId}::uuid,
        ${pair.productId}::uuid,
        0,
        0,
        0,
        0,
        'ok',
        now()
      )
      ON CONFLICT (warehouse_id, product_id) DO NOTHING
    `);

    await tx.execute(sql`
      SELECT id
      FROM inventory_balances
      WHERE warehouse_id = ${pair.warehouseId}::uuid
        AND product_id = ${pair.productId}::uuid
      FOR UPDATE
    `);
  }

  // 4. Insert compensating reversal movements and apply exact SQL NUMERIC delta to inventory_balances
  const reversals: ReversedMovementEntry[] = [];
  const occurredAtIso = context.occurredAt.toISOString();

  for (const orig of lockedOriginals) {
    let insertedRows: Array<{ id: string; qty_delta: string }>;
    try {
      const insertRes = await tx.execute(sql`
        INSERT INTO stock_movements (
          warehouse_id,
          product_id,
          movement_type,
          qty_delta,
          unit_cost,
          cost_source,
          unit_price,
          occurred_at,
          document_type,
          document_id,
          document_item_id,
          source,
          is_reversal,
          reversal_of_movement_id,
          is_pre_cutover_test,
          created_by_user_id
        )
        VALUES (
          ${orig.warehouse_id}::uuid,
          ${orig.product_id}::uuid,
          ${orig.movement_type},
          -(${orig.qty_delta}::numeric(14,3)),
          ${orig.unit_cost !== null ? sql`${orig.unit_cost}::numeric(14,2)` : sql`NULL`},
          ${orig.cost_source},
          ${orig.unit_price !== null ? sql`${orig.unit_price}::numeric(14,2)` : sql`NULL`},
          ${occurredAtIso}::timestamptz,
          ${orig.document_type},
          ${orig.document_id}::uuid,
          ${orig.document_item_id !== null ? sql`${orig.document_item_id}::uuid` : sql`NULL`},
          'erp',
          TRUE,
          ${orig.id}::uuid,
          ${orig.is_pre_cutover_test},
          ${context.actorUserId}::uuid
        )
        RETURNING id, qty_delta::text AS qty_delta
      `);
      insertedRows = normalizeSqlRows<{ id: string; qty_delta: string }>(insertRes);
    } catch (error) {
      const pg = extractPgErrorDetails(error);
      if (pg.code === '23505' && pg.constraint === 'uq_stock_movements_single_reversal') {
        throw new AppError(
          409,
          'MOVEMENT_ALREADY_REVERSED',
          'Складское движение уже было сторнировано параллельной операцией.',
          { movementId: orig.id },
        );
      }
      throw error;
    }

    const inserted = insertedRows[0];
    if (!inserted) {
      throw new AppError(
        500,
        'REVERSAL_INSERT_FAILED',
        'Не удалось создать сторнирующее складское движение.',
      );
    }

    // Apply exact compensating delta (-orig.qty_delta) to both physical_qty and ledger_qty
    await tx.execute(sql`
      UPDATE inventory_balances
      SET
        physical_qty = physical_qty + (${inserted.qty_delta}::numeric(14,3)),
        ledger_qty = ledger_qty + (${inserted.qty_delta}::numeric(14,3)),
        updated_at = now()
      WHERE warehouse_id = ${orig.warehouse_id}::uuid
        AND product_id = ${orig.product_id}::uuid
    `);

    reversals.push({
      originalMovementId: orig.id,
      reversalMovementId: inserted.id,
      warehouseId: orig.warehouse_id,
      productId: orig.product_id,
      movementType: orig.movement_type,
      originalQtyDelta: orig.qty_delta,
      reversalQtyDelta: inserted.qty_delta,
      isPreCutoverTest: orig.is_pre_cutover_test,
    });
  }

  return reversals;
}

/**
 * Reverses a single ERP stock movement inside an existing transaction (`tx`).
 * Writes a mandatory strict audit log entry inside the same transaction.
 */
export async function reverseErpMovementInTx(
  tx: DbExecutor,
  input: ReverseSingleMovementInput,
): Promise<ReversedMovementEntry & { auditLogId: string }> {
  assertUuid(input.movementId, 'movementId');
  assertUuid(input.actorUserId, 'actorUserId');
  const reason = assertReason(input.reason);
  const occurredAt = input.occurredAt ?? new Date();

  const lockedResult = await tx.execute(sql`
    SELECT
      id,
      warehouse_id,
      product_id,
      movement_type,
      qty_delta::text AS qty_delta,
      unit_cost::text AS unit_cost,
      cost_source,
      unit_price::text AS unit_price,
      document_type,
      document_id,
      document_item_id,
      source,
      is_reversal,
      reversal_of_movement_id,
      is_pre_cutover_test
    FROM stock_movements
    WHERE id = ${input.movementId}::uuid
    FOR UPDATE
  `);
  const lockedRows = normalizeSqlRows<LockedStockMovementRow>(lockedResult);
  const original = lockedRows[0];

  if (!original) {
    throw new AppError(404, 'STOCK_MOVEMENT_NOT_FOUND', 'Складское движение не найдено.', {
      movementId: input.movementId,
    });
  }

  const reversals = await executeMovementsReversalInTx(tx, [original], {
    actorUserId: input.actorUserId,
    reason,
    occurredAt,
  });
  const reversal = reversals[0];

  const audit = await writeAuditLogStrict(
    {
      actorUserId: input.actorUserId,
      source: input.auditSource ?? 'api',
      action: 'stock_movement.reversed',
      entityType: 'stock_movement',
      entityId: reversal.reversalMovementId,
      oldValues: {
        originalMovementId: reversal.originalMovementId,
        warehouseId: reversal.warehouseId,
        productId: reversal.productId,
        qtyDelta: reversal.originalQtyDelta,
      },
      newValues: {
        reversalMovementId: reversal.reversalMovementId,
        reversalQtyDelta: reversal.reversalQtyDelta,
        reason,
      },
      result: 'success',
      requestId: input.requestId ?? null,
    },
    tx,
  );

  return {
    ...reversal,
    auditLogId: audit.id,
  };
}

/**
 * Reverses all non-reversal ERP stock movements linked to a posted document
 * inside an existing transaction (`tx`). Writes a mandatory strict audit log.
 */
export async function reverseDocumentMovementsInTx(
  tx: DbExecutor,
  input: ReverseDocumentMovementsInput,
): Promise<ReversedDocumentMovementsResult> {
  assertUuid(input.documentId, 'documentId');
  assertUuid(input.actorUserId, 'actorUserId');
  const reason = assertReason(input.reason);
  const occurredAt = input.occurredAt ?? new Date();

  const lockedResult = await tx.execute(sql`
    SELECT
      id,
      warehouse_id,
      product_id,
      movement_type,
      qty_delta::text AS qty_delta,
      unit_cost::text AS unit_cost,
      cost_source,
      unit_price::text AS unit_price,
      document_type,
      document_id,
      document_item_id,
      source,
      is_reversal,
      reversal_of_movement_id,
      is_pre_cutover_test
    FROM stock_movements
    WHERE document_type = ${input.documentType}
      AND document_id = ${input.documentId}::uuid
      AND is_reversal = FALSE
    ORDER BY warehouse_id ASC, product_id ASC, id ASC
    FOR UPDATE
  `);
  const lockedOriginals = normalizeSqlRows<LockedStockMovementRow>(lockedResult);

  if (lockedOriginals.length === 0) {
    if (input.allowEmpty) {
      return {
        documentType: input.documentType,
        documentId: input.documentId,
        reversals: [],
        auditLogId: null,
      };
    }
    throw new AppError(
      409,
      'DOCUMENT_HAS_NO_MOVEMENTS',
      'У проведённого документа отсутствуют исходные складские движения для сторнирования.',
      { documentType: input.documentType, documentId: input.documentId },
    );
  }

  const reversals = await executeMovementsReversalInTx(tx, lockedOriginals, {
    actorUserId: input.actorUserId,
    reason,
    occurredAt,
  });

  const audit = await writeAuditLogStrict(
    {
      actorUserId: input.actorUserId,
      source: input.auditSource ?? 'api',
      action: 'stock_movement.document_reversed',
      entityType: input.documentType,
      entityId: input.documentId,
      oldValues: {
        originalMovementIds: reversals.map((r) => r.originalMovementId),
      },
      newValues: {
        reversalMovementIds: reversals.map((r) => r.reversalMovementId),
        reversalsCount: reversals.length,
        reason,
      },
      result: 'success',
      requestId: input.requestId ?? null,
    },
    tx,
  );

  return {
    documentType: input.documentType,
    documentId: input.documentId,
    reversals,
    auditLogId: audit.id,
  };
}

/**
 * Convenience transactional wrapper for reversing a single ERP movement.
 */
export async function reverseErpMovement(
  input: ReverseSingleMovementInput,
): Promise<ReversedMovementEntry & { auditLogId: string }> {
  return withTransaction((tx) => reverseErpMovementInTx(tx, input));
}
