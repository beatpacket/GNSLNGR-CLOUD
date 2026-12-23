import { sql } from 'drizzle-orm';
import type { PermissionCode } from '../../../shared/rbac.ts';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { AppError } from './auth.service.ts';
import {
  type ReversalAuditSource,
  type ReversedMovementEntry,
  reverseDocumentMovementsInTx,
} from './stock-reversal.service.ts';

export const DOCUMENT_LIFECYCLE_STATUSES = [
  'draft',
  'pending_review',
  'posted',
  'cancelled',
] as const;

export type DocumentLifecycleStatus = (typeof DOCUMENT_LIFECYCLE_STATUSES)[number];

export type OperationalDocumentType =
  | 'purchase_receipt'
  | 'sale'
  | 'return'
  | 'stock_adjustment'
  | 'stock_transfer'
  | 'inventory_count';

export type DocumentLifecycleAction = 'write' | 'post' | 'cancel';
export type ReturnDocumentKind = 'customer_return' | 'supplier_return';

export const ALLOWED_DOCUMENT_TRANSITIONS: Record<
  DocumentLifecycleStatus,
  readonly DocumentLifecycleStatus[]
> = {
  draft: ['pending_review', 'posted', 'cancelled'],
  pending_review: ['draft', 'posted', 'cancelled'],
  posted: ['cancelled'],
  cancelled: [],
};

export function canTransitionDocumentStatus(
  fromStatus: DocumentLifecycleStatus,
  toStatus: DocumentLifecycleStatus,
): boolean {
  return ALLOWED_DOCUMENT_TRANSITIONS[fromStatus].includes(toStatus);
}

export function assertValidDocumentTransition(
  fromStatus: DocumentLifecycleStatus,
  toStatus: DocumentLifecycleStatus,
): void {
  if (fromStatus === 'cancelled') {
    throw new AppError(
      409,
      'DOCUMENT_ALREADY_CANCELLED',
      'Документ уже отменён и не может быть переведён в другой статус.',
      { fromStatus, toStatus },
    );
  }
  if (fromStatus === 'posted' && toStatus === 'posted') {
    throw new AppError(
      409,
      'DOCUMENT_ALREADY_POSTED',
      'Документ уже проведён. Повторное проведение запрещено.',
      { fromStatus, toStatus },
    );
  }
  if (!canTransitionDocumentStatus(fromStatus, toStatus)) {
    throw new AppError(
      409,
      'INVALID_DOCUMENT_TRANSITION',
      `Недопустимый переход статуса документа: ${fromStatus} -> ${toStatus}.`,
      { fromStatus, toStatus },
    );
  }
}

export function resolveRequiredDocumentPermission(
  docType: OperationalDocumentType,
  action: DocumentLifecycleAction,
  returnType?: ReturnDocumentKind | null,
): PermissionCode {
  switch (docType) {
    case 'sale':
      return `sales.${action}` as PermissionCode;
    case 'purchase_receipt':
      return `purchases.${action}` as PermissionCode;
    case 'stock_adjustment':
    case 'stock_transfer':
    case 'inventory_count':
      return `inventory.${action}` as PermissionCode;
    case 'return': {
      const domain = returnType === 'supplier_return' ? 'purchases' : 'sales';
      return `${domain}.${action}` as PermissionCode;
    }
  }
}

export function assertDocumentActionPermission(
  userPermissions: readonly PermissionCode[],
  docType: OperationalDocumentType,
  action: DocumentLifecycleAction,
  returnType?: ReturnDocumentKind | null,
): PermissionCode {
  const required = resolveRequiredDocumentPermission(docType, action, returnType);
  if (!userPermissions.includes(required)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      `Недостаточно прав для выполнения операции (${required}).`,
      { requiredPermission: required, docType, action },
    );
  }
  return required;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректный идентификатор ${fieldName}.`);
  }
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

interface LockedDocumentHeader {
  id: string;
  document_number: string;
  status: DocumentLifecycleStatus;
  source: string;
  return_type: ReturnDocumentKind | null;
  is_pre_cutover_test: boolean;
  version: number | null;
}

export function assertExpectedDocumentVersion(
  actualVersion: number,
  expectedVersion: number | undefined,
  docType: OperationalDocumentType,
  documentId: string,
): void {
  if (expectedVersion !== undefined && actualVersion !== expectedVersion) {
    throw new AppError(
      409,
      'DOCUMENT_VERSION_CONFLICT',
      'Документ был изменён другой операцией. Обновите данные и повторите действие.',
      {
        docType,
        documentId,
        expectedVersion,
        currentVersion: actualVersion,
      },
    );
  }
}

async function lockDocumentHeaderForUpdate(
  tx: DbExecutor,
  docType: OperationalDocumentType,
  docId: string,
): Promise<LockedDocumentHeader> {
  assertUuid(docId, 'documentId');

  let result: unknown;
  switch (docType) {
    case 'purchase_receipt':
      result = await tx.execute(sql`
        SELECT
          id,
          receipt_number AS document_number,
          status,
          source,
          NULL::text AS return_type,
          is_pre_cutover_test,
          NULL::integer AS version
        FROM purchase_receipts
        WHERE id = ${docId}::uuid
        FOR UPDATE
      `);
      break;
    case 'sale':
      result = await tx.execute(sql`
        SELECT
          id,
          sale_number AS document_number,
          status,
          source,
          NULL::text AS return_type,
          is_pre_cutover_test,
          version
        FROM sales
        WHERE id = ${docId}::uuid
        FOR UPDATE
      `);
      break;
    case 'return':
      result = await tx.execute(sql`
        SELECT
          id,
          return_number AS document_number,
          status,
          source,
          return_type,
          is_pre_cutover_test,
          version
        FROM returns
        WHERE id = ${docId}::uuid
        FOR UPDATE
      `);
      break;
    case 'stock_adjustment':
      result = await tx.execute(sql`
        SELECT
          id,
          document_number,
          status,
          source,
          NULL::text AS return_type,
          is_pre_cutover_test,
          NULL::integer AS version
        FROM stock_adjustments
        WHERE id = ${docId}::uuid
        FOR UPDATE
      `);
      break;
    case 'stock_transfer':
      result = await tx.execute(sql`
        SELECT
          id,
          document_number,
          status,
          source,
          NULL::text AS return_type,
          is_pre_cutover_test,
          NULL::integer AS version
        FROM stock_transfers
        WHERE id = ${docId}::uuid
        FOR UPDATE
      `);
      break;
    case 'inventory_count':
      result = await tx.execute(sql`
        SELECT
          id,
          document_number,
          status,
          source,
          NULL::text AS return_type,
          is_pre_cutover_test,
          NULL::integer AS version
        FROM inventory_counts
        WHERE id = ${docId}::uuid
        FOR UPDATE
      `);
      break;
  }

  const row = normalizeSqlRows<LockedDocumentHeader>(result)[0];
  if (!row) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ не найден.', { docType, docId });
  }
  return {
    ...row,
    version: row.version !== null && row.version !== undefined ? Number(row.version) : null,
  };
}

function assertErpMutableDocument(header: LockedDocumentHeader, docType: OperationalDocumentType): void {
  if (header.source !== 'erp') {
    throw new AppError(
      409,
      'HISTORICAL_DOCUMENT_IMMUTABLE',
      'Исторические документы CloudShop защищены от изменения и отмены.',
      { docType, documentId: header.id, source: header.source },
    );
  }
}

/**
 * Resolves whether newly created ERP operational documents and movements
 * should be tagged as pre-cutover test data (`erp_accounting_mode !== 'erp_master'`).
 */
export async function resolveIsPreCutoverTestInTx(tx: DbExecutor): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT value
    FROM system_settings
    WHERE key = 'erp_accounting_mode'
    LIMIT 1
  `);
  const row = normalizeSqlRows<{ value: unknown }>(res)[0];
  const mode = typeof row?.value === 'string' ? row.value : null;
  return mode !== 'erp_master';
}

export interface DocumentActorContext {
  actorUserId: string;
  userPermissions: readonly PermissionCode[];
  auditSource?: ReversalAuditSource;
  requestId?: string | null;
}

export interface SimpleDocumentTransitionInput extends DocumentActorContext {
  docType: OperationalDocumentType;
  documentId: string;
  expectedVersion?: number;
  note?: string;
}

export interface DocumentTransitionResult {
  docType: OperationalDocumentType;
  documentId: string;
  documentNumber: string;
  previousStatus: DocumentLifecycleStatus;
  newStatus: DocumentLifecycleStatus;
  version?: number;
  auditLogId: string;
}

async function updateSimpleDocumentStatusInTx(
  tx: DbExecutor,
  docType: OperationalDocumentType,
  documentId: string,
  newStatus: 'draft' | 'pending_review',
): Promise<void> {
  switch (docType) {
    case 'purchase_receipt':
      await tx.execute(sql`
        UPDATE purchase_receipts
        SET status = ${newStatus}
        WHERE id = ${documentId}::uuid
      `);
      break;
    case 'sale':
      await tx.execute(sql`
        UPDATE sales
        SET status = ${newStatus}, version = version + 1, updated_at = now()
        WHERE id = ${documentId}::uuid
      `);
      break;
    case 'return':
      await tx.execute(sql`
        UPDATE returns
        SET status = ${newStatus}, version = version + 1, updated_at = now()
        WHERE id = ${documentId}::uuid
      `);
      break;
    case 'stock_adjustment':
      await tx.execute(sql`
        UPDATE stock_adjustments
        SET status = ${newStatus}, updated_at = now()
        WHERE id = ${documentId}::uuid
      `);
      break;
    case 'stock_transfer':
      await tx.execute(sql`
        UPDATE stock_transfers
        SET status = ${newStatus}, updated_at = now()
        WHERE id = ${documentId}::uuid
      `);
      break;
    case 'inventory_count':
      await tx.execute(sql`
        UPDATE inventory_counts
        SET status = ${newStatus}, updated_at = now()
        WHERE id = ${documentId}::uuid
      `);
      break;
  }
}

/**
 * Transitions an ERP draft document to `pending_review` inside `tx` with strict audit.
 */
export async function submitErpDocumentForReviewInTx(
  tx: DbExecutor,
  input: SimpleDocumentTransitionInput,
): Promise<DocumentTransitionResult> {
  assertUuid(input.actorUserId, 'actorUserId');
  const header = await lockDocumentHeaderForUpdate(tx, input.docType, input.documentId);
  assertDocumentActionPermission(input.userPermissions, input.docType, 'write', header.return_type);
  assertErpMutableDocument(header, input.docType);
  if (header.version !== null) {
    assertExpectedDocumentVersion(header.version, input.expectedVersion, input.docType, header.id);
  }
  assertValidDocumentTransition(header.status, 'pending_review');

  await updateSimpleDocumentStatusInTx(tx, input.docType, header.id, 'pending_review');
  const nextVersion = header.version !== null ? header.version + 1 : undefined;

  const audit = await writeAuditLogStrict(
    {
      actorUserId: input.actorUserId,
      source: input.auditSource ?? 'api',
      action: 'document.submitted_for_review',
      entityType: input.docType,
      entityId: header.id,
      oldValues: {
        status: header.status,
        ...(header.version !== null ? { version: header.version } : {}),
      },
      newValues: {
        status: 'pending_review',
        ...(nextVersion !== undefined ? { version: nextVersion } : {}),
        ...(input.note ? { note: input.note } : {}),
      },
      result: 'success',
      requestId: input.requestId ?? null,
    },
    tx,
  );

  return {
    docType: input.docType,
    documentId: header.id,
    documentNumber: header.document_number,
    previousStatus: header.status,
    newStatus: 'pending_review',
    ...(nextVersion !== undefined ? { version: nextVersion } : {}),
    auditLogId: audit.id,
  };
}

/**
 * Returns an ERP `pending_review` document back to `draft` inside `tx` with strict audit.
 */
export async function returnErpDocumentToDraftInTx(
  tx: DbExecutor,
  input: SimpleDocumentTransitionInput,
): Promise<DocumentTransitionResult> {
  assertUuid(input.actorUserId, 'actorUserId');
  const header = await lockDocumentHeaderForUpdate(tx, input.docType, input.documentId);
  assertDocumentActionPermission(input.userPermissions, input.docType, 'write', header.return_type);
  assertErpMutableDocument(header, input.docType);
  if (header.version !== null) {
    assertExpectedDocumentVersion(header.version, input.expectedVersion, input.docType, header.id);
  }
  assertValidDocumentTransition(header.status, 'draft');

  await updateSimpleDocumentStatusInTx(tx, input.docType, header.id, 'draft');
  const nextVersion = header.version !== null ? header.version + 1 : undefined;

  const audit = await writeAuditLogStrict(
    {
      actorUserId: input.actorUserId,
      source: input.auditSource ?? 'api',
      action: 'document.returned_to_draft',
      entityType: input.docType,
      entityId: header.id,
      oldValues: {
        status: header.status,
        ...(header.version !== null ? { version: header.version } : {}),
      },
      newValues: {
        status: 'draft',
        ...(nextVersion !== undefined ? { version: nextVersion } : {}),
        ...(input.note ? { note: input.note } : {}),
      },
      result: 'success',
      requestId: input.requestId ?? null,
    },
    tx,
  );

  return {
    docType: input.docType,
    documentId: header.id,
    documentNumber: header.document_number,
    previousStatus: header.status,
    newStatus: 'draft',
    ...(nextVersion !== undefined ? { version: nextVersion } : {}),
    auditLogId: audit.id,
  };
}

export interface MarkDocumentPostedInput extends DocumentActorContext {
  docType: OperationalDocumentType;
  documentId: string;
  expectedVersion?: number;
  postedAt?: Date;
}

/**
 * Transitions a `draft` or `pending_review` ERP document to `posted` inside the caller's
 * posting transaction (which is responsible for creating the document's stock_movements
 * and updating inventory_balances atomically).
 */
export async function markErpDocumentPostedInTx(
  tx: DbExecutor,
  input: MarkDocumentPostedInput,
): Promise<DocumentTransitionResult & { postedAt: Date }> {
  assertUuid(input.actorUserId, 'actorUserId');
  const header = await lockDocumentHeaderForUpdate(tx, input.docType, input.documentId);
  assertDocumentActionPermission(input.userPermissions, input.docType, 'post', header.return_type);
  assertErpMutableDocument(header, input.docType);
  if (header.version !== null) {
    assertExpectedDocumentVersion(header.version, input.expectedVersion, input.docType, header.id);
  }
  assertValidDocumentTransition(header.status, 'posted');

  const postedAt = input.postedAt ?? new Date();
  const postedAtIso = postedAt.toISOString();

  switch (input.docType) {
    case 'purchase_receipt':
      await tx.execute(sql`
        UPDATE purchase_receipts
        SET status = 'posted', posted_at = ${postedAtIso}::timestamptz, posted_by_user_id = ${input.actorUserId}::uuid
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'sale':
      await tx.execute(sql`
        UPDATE sales
        SET status = 'posted', posted_at = ${postedAtIso}::timestamptz, posted_by_user_id = ${input.actorUserId}::uuid, version = version + 1, updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'return':
      await tx.execute(sql`
        UPDATE returns
        SET status = 'posted', posted_at = ${postedAtIso}::timestamptz, posted_by_user_id = ${input.actorUserId}::uuid, version = version + 1, updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'stock_adjustment':
      await tx.execute(sql`
        UPDATE stock_adjustments
        SET status = 'posted', posted_at = ${postedAtIso}::timestamptz, posted_by_user_id = ${input.actorUserId}::uuid, updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'stock_transfer':
      await tx.execute(sql`
        UPDATE stock_transfers
        SET status = 'posted', posted_at = ${postedAtIso}::timestamptz, posted_by_user_id = ${input.actorUserId}::uuid, updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'inventory_count':
      await tx.execute(sql`
        UPDATE inventory_counts
        SET status = 'posted', posted_at = ${postedAtIso}::timestamptz, posted_by_user_id = ${input.actorUserId}::uuid, updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
  }

  const nextVersion = header.version !== null ? header.version + 1 : undefined;

  const audit = await writeAuditLogStrict(
    {
      actorUserId: input.actorUserId,
      source: input.auditSource ?? 'api',
      action: 'document.posted',
      entityType: input.docType,
      entityId: header.id,
      oldValues: {
        status: header.status,
        ...(header.version !== null ? { version: header.version } : {}),
      },
      newValues: {
        status: 'posted',
        postedAt: postedAtIso,
        documentNumber: header.document_number,
        ...(nextVersion !== undefined ? { version: nextVersion } : {}),
      },
      result: 'success',
      requestId: input.requestId ?? null,
    },
    tx,
  );

  return {
    docType: input.docType,
    documentId: header.id,
    documentNumber: header.document_number,
    previousStatus: header.status,
    newStatus: 'posted',
    ...(nextVersion !== undefined ? { version: nextVersion } : {}),
    postedAt,
    auditLogId: audit.id,
  };
}

export interface CancelDocumentInput extends DocumentActorContext {
  docType: OperationalDocumentType;
  documentId: string;
  expectedVersion?: number;
  cancelReason: string;
  cancelledAt?: Date;
  allowNoMovementsOnPosted?: boolean;
}

export interface CancelDocumentResult extends DocumentTransitionResult {
  cancelledAt: Date;
  cancelReason: string;
  reversals: ReversedMovementEntry[];
}

/**
 * Cancels an ERP document (`draft`, `pending_review`, or `posted`) inside `tx`.
 * - For `posted` documents: requires explicit `*.cancel` RBAC permission and atomically
 *   reverses all linked ERP stock movements + restores `inventory_balances`.
 * - For unposted documents (`draft`/`pending_review`): allows either `*.write` or `*.cancel`.
 * - Strictly forbids cancelling historical CloudShop documents (`source !== 'erp'`).
 * - Writes mandatory strict audit log inside the same transaction.
 */
export async function cancelErpDocumentInTx(
  tx: DbExecutor,
  input: CancelDocumentInput,
): Promise<CancelDocumentResult> {
  assertUuid(input.actorUserId, 'actorUserId');
  const cancelReason = input.cancelReason.trim();
  if (cancelReason.length === 0) {
    throw new AppError(
      400,
      'CANCEL_REASON_REQUIRED',
      'Для отмены документа необходимо указать причину отмены.',
    );
  }

  const header = await lockDocumentHeaderForUpdate(tx, input.docType, input.documentId);

  if (header.status === 'posted') {
    assertDocumentActionPermission(input.userPermissions, input.docType, 'cancel', header.return_type);
  } else {
    const cancelPerm = resolveRequiredDocumentPermission(input.docType, 'cancel', header.return_type);
    const writePerm = resolveRequiredDocumentPermission(input.docType, 'write', header.return_type);
    if (!input.userPermissions.includes(cancelPerm) && !input.userPermissions.includes(writePerm)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        `Недостаточно прав для отмены документа (${writePerm} или ${cancelPerm}).`,
        { requiredPermissions: [writePerm, cancelPerm], docType: input.docType },
      );
    }
  }

  assertErpMutableDocument(header, input.docType);
  if (header.version !== null) {
    assertExpectedDocumentVersion(header.version, input.expectedVersion, input.docType, header.id);
  }
  assertValidDocumentTransition(header.status, 'cancelled');

  const cancelledAt = input.cancelledAt ?? new Date();
  const cancelledAtIso = cancelledAt.toISOString();

  let reversals: ReversedMovementEntry[] = [];
  if (header.status === 'posted') {
    const reversalResult = await reverseDocumentMovementsInTx(tx, {
      documentType: input.docType,
      documentId: header.id,
      actorUserId: input.actorUserId,
      reason: cancelReason,
      auditSource: input.auditSource ?? 'api',
      requestId: input.requestId ?? null,
      occurredAt: cancelledAt,
      allowEmpty: input.allowNoMovementsOnPosted ?? false,
    });
    reversals = reversalResult.reversals;
  }

  switch (input.docType) {
    case 'purchase_receipt':
      await tx.execute(sql`
        UPDATE purchase_receipts
        SET
          status = 'cancelled',
          cancelled_at = ${cancelledAtIso}::timestamptz,
          cancelled_by_user_id = ${input.actorUserId}::uuid,
          cancel_reason = ${cancelReason}
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'sale':
      await tx.execute(sql`
        UPDATE sales
        SET
          status = 'cancelled',
          cancelled_at = ${cancelledAtIso}::timestamptz,
          cancelled_by_user_id = ${input.actorUserId}::uuid,
          cancel_reason = ${cancelReason},
          version = version + 1,
          updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'return':
      await tx.execute(sql`
        UPDATE returns
        SET
          status = 'cancelled',
          cancelled_at = ${cancelledAtIso}::timestamptz,
          cancelled_by_user_id = ${input.actorUserId}::uuid,
          cancel_reason = ${cancelReason},
          version = version + 1,
          updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'stock_adjustment':
      await tx.execute(sql`
        UPDATE stock_adjustments
        SET
          status = 'cancelled',
          cancelled_at = ${cancelledAtIso}::timestamptz,
          cancelled_by_user_id = ${input.actorUserId}::uuid,
          cancel_reason = ${cancelReason},
          updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'stock_transfer':
      await tx.execute(sql`
        UPDATE stock_transfers
        SET
          status = 'cancelled',
          cancelled_at = ${cancelledAtIso}::timestamptz,
          cancelled_by_user_id = ${input.actorUserId}::uuid,
          cancel_reason = ${cancelReason},
          updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
    case 'inventory_count':
      await tx.execute(sql`
        UPDATE inventory_counts
        SET
          status = 'cancelled',
          cancelled_at = ${cancelledAtIso}::timestamptz,
          cancelled_by_user_id = ${input.actorUserId}::uuid,
          cancel_reason = ${cancelReason},
          updated_at = now()
        WHERE id = ${header.id}::uuid
      `);
      break;
  }

  const nextVersion = header.version !== null ? header.version + 1 : undefined;

  const audit = await writeAuditLogStrict(
    {
      actorUserId: input.actorUserId,
      source: input.auditSource ?? 'api',
      action: 'document.cancelled',
      entityType: input.docType,
      entityId: header.id,
      oldValues: {
        status: header.status,
        documentNumber: header.document_number,
        ...(header.version !== null ? { version: header.version } : {}),
      },
      newValues: {
        status: 'cancelled',
        cancelledAt: cancelledAtIso,
        cancelReason,
        ...(nextVersion !== undefined ? { version: nextVersion } : {}),
        reversalsCount: reversals.length,
        reversalMovementIds: reversals.map((r) => r.reversalMovementId),
      },
      result: 'success',
      requestId: input.requestId ?? null,
    },
    tx,
  );

  return {
    docType: input.docType,
    documentId: header.id,
    documentNumber: header.document_number,
    previousStatus: header.status,
    newStatus: 'cancelled',
    ...(nextVersion !== undefined ? { version: nextVersion } : {}),
    cancelledAt,
    cancelReason,
    reversals,
    auditLogId: audit.id,
  };
}

/**
 * Convenience transactional wrapper for cancelling an ERP document.
 */
export async function cancelErpDocument(
  input: CancelDocumentInput,
): Promise<CancelDocumentResult> {
  return withTransaction((tx) => cancelErpDocumentInTx(tx, input));
}
