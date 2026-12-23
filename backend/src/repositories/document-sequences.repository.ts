import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../infrastructure/database/pool.ts';
import { AppError } from '../services/auth.service.ts';

export const DOCUMENT_SEQUENCE_TYPES = [
  'purchase_receipt',
  'sale',
  'return',
  'stock_adjustment',
  'stock_transfer',
  'inventory_count',
  'purchase_order',
  'payment',
  'financial_obligation',
] as const;

export type DocumentSequenceDocType = (typeof DOCUMENT_SEQUENCE_TYPES)[number];

export const DEFAULT_DOCUMENT_PREFIXES: Record<DocumentSequenceDocType, string> = {
  purchase_receipt: 'PR',
  sale: 'SL',
  return: 'RT',
  stock_adjustment: 'SA',
  stock_transfer: 'TR',
  inventory_count: 'IC',
  purchase_order: 'PO',
  payment: 'PM',
  financial_obligation: 'OB',
};

export interface AllocatedDocumentNumber {
  docType: DocumentSequenceDocType;
  prefix: string;
  sequenceNumber: number;
  documentNumber: string;
}

export function formatDocumentNumber(prefix: string, sequenceNumber: number): string {
  const padded = String(sequenceNumber).padStart(6, '0');
  return `${prefix}-${padded}`;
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
 * Atomically increments and returns the next sequential document number
 * inside the caller's PostgreSQL transaction (`tx`).
 */
export async function allocateNextDocumentNumber(
  tx: DbExecutor,
  docType: DocumentSequenceDocType,
): Promise<AllocatedDocumentNumber> {
  const defaultPrefix = DEFAULT_DOCUMENT_PREFIXES[docType];
  if (!defaultPrefix) {
    throw new AppError(400, 'INVALID_DOCUMENT_TYPE', `Неподдерживаемый тип документа: ${String(docType)}`);
  }

  const res = await tx.execute(sql`
    INSERT INTO document_sequences (doc_type, prefix, last_number, updated_at)
    VALUES (${docType}, ${defaultPrefix}, 1, now())
    ON CONFLICT (doc_type) DO UPDATE
      SET last_number = document_sequences.last_number + 1,
          updated_at = now()
    RETURNING doc_type, prefix, last_number::text AS last_number
  `);

  const rows = normalizeSqlRows<{
    doc_type: DocumentSequenceDocType;
    prefix: string;
    last_number: string;
  }>(res);
  const row = rows[0];
  if (!row) {
    throw new AppError(
      500,
      'SEQUENCE_ALLOCATION_FAILED',
      `Не удалось выделить номер документа для типа ${docType}.`,
    );
  }

  const sequenceNumber = Number(row.last_number);
  return {
    docType: row.doc_type,
    prefix: row.prefix,
    sequenceNumber,
    documentNumber: formatDocumentNumber(row.prefix, sequenceNumber),
  };
}
