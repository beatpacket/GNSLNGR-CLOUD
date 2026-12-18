import type {
  DocumentStatus,
  SupplierListItem,
  SupplierOperationHistoryItem,
  SuppliersQueryInput,
} from '../../../shared/index.ts';
import { pool } from '../infrastructure/database/pool.ts';

/**
 * Verified historical CloudShop generic placeholder supplier ID.
 * Accounts for 2,228 of 2,349 historical receipts and 2 supplier returns.
 */
export const CLOUDSHOP_GENERIC_SUPPLIER_EXTERNAL_ID = '5d29ab510bd70c0fae06f8ec';

export function isGenericSourceSupplierRecord(supplier: {
  source: string;
  externalId: string | null;
  name: string;
}): boolean {
  if (supplier.externalId === CLOUDSHOP_GENERIC_SUPPLIER_EXTERNAL_ID) {
    return true;
  }
  return supplier.source === 'cloudshop' && supplier.name.trim().toLowerCase() === 'поставщик';
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export interface SuppliersSummaryRaw {
  totalSuppliers: number;
  activeSuppliers: number;
  inactiveSuppliers: number;
  genericSourceSuppliersCount: number;
  withReceiptsCount: number;
  totalReceiptsCount: number;
  genericSupplierReceiptsCount: number;
  identifiedSupplierReceiptsCount: number;
  totalSupplierReturnsCount: number;
}

export interface SupplierDetailRow {
  id: string;
  name: string;
  inn: string | null;
  kpp: string | null;
  phone: string | null;
  email: string | null;
  contacts: Record<string, unknown> | null;
  notes: string | null;
  isActive: boolean;
  source: string;
  externalId: string | null;
  isGenericSourceSupplier: boolean;
  createdAt: string;
  updatedAt: string;
  receiptsCount: number;
  returnsCount: number;
  receiptsTotal: string | null;
  firstReceiptAt: string | null;
  lastReceiptAt: string | null;
}

const GENERIC_SQL_PREDICATE = `(s.external_id = '${CLOUDSHOP_GENERIC_SUPPLIER_EXTERNAL_ID}' OR (s.source = 'cloudshop' AND lower(btrim(s.name)) = 'поставщик'))`;

export async function getSuppliersSummaryRepo(): Promise<SuppliersSummaryRaw> {
  const [supAgg, docAgg] = await Promise.all([
    pool.query<{
      total_suppliers: number;
      active_suppliers: number;
      inactive_suppliers: number;
      generic_suppliers: number;
      with_receipts: number;
    }>(`
      WITH rec_sup AS (
        SELECT DISTINCT supplier_id
        FROM purchase_receipts
        WHERE supplier_id IS NOT NULL
      )
      SELECT
        count(*)::int AS total_suppliers,
        count(*) FILTER (WHERE s.is_active = true)::int AS active_suppliers,
        count(*) FILTER (WHERE s.is_active = false)::int AS inactive_suppliers,
        count(*) FILTER (WHERE ${GENERIC_SQL_PREDICATE})::int AS generic_suppliers,
        count(*) FILTER (WHERE rs.supplier_id IS NOT NULL)::int AS with_receipts
      FROM suppliers s
      LEFT JOIN rec_sup rs ON rs.supplier_id = s.id
    `),
    pool.query<{
      total_receipts: number;
      generic_receipts: number;
      identified_receipts: number;
      supplier_returns: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM purchase_receipts) AS total_receipts,
        (
          SELECT count(*)::int
          FROM purchase_receipts pr
          JOIN suppliers s ON s.id = pr.supplier_id
          WHERE ${GENERIC_SQL_PREDICATE}
        ) AS generic_receipts,
        (
          SELECT count(*)::int
          FROM purchase_receipts pr
          JOIN suppliers s ON s.id = pr.supplier_id
          WHERE NOT ${GENERIC_SQL_PREDICATE}
        ) AS identified_receipts,
        (
          SELECT count(*)::int
          FROM returns
          WHERE return_type = 'supplier_return'
        ) AS supplier_returns
    `),
  ]);

  const sRow = supAgg.rows[0];
  const dRow = docAgg.rows[0];

  return {
    totalSuppliers: Number(sRow?.total_suppliers ?? 0),
    activeSuppliers: Number(sRow?.active_suppliers ?? 0),
    inactiveSuppliers: Number(sRow?.inactive_suppliers ?? 0),
    genericSourceSuppliersCount: Number(sRow?.generic_suppliers ?? 0),
    withReceiptsCount: Number(sRow?.with_receipts ?? 0),
    totalReceiptsCount: Number(dRow?.total_receipts ?? 0),
    genericSupplierReceiptsCount: Number(dRow?.generic_receipts ?? 0),
    identifiedSupplierReceiptsCount: Number(dRow?.identified_receipts ?? 0),
    totalSupplierReturnsCount: Number(dRow?.supplier_returns ?? 0),
  };
}

export async function listSuppliersRepo(
  query: SuppliersQueryInput,
): Promise<{ items: SupplierListItem[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.status === 'active') {
    conditions.push('s.is_active = true');
  } else if (query.status === 'inactive') {
    conditions.push('s.is_active = false');
  }

  if (query.origin === 'generic_source') {
    conditions.push(GENERIC_SQL_PREDICATE);
  } else if (query.origin === 'identified') {
    conditions.push(`NOT ${GENERIC_SQL_PREDICATE}`);
  }

  if (query.q) {
    params.push(`%${escapeLike(query.q)}%`);
    const pIdx = params.length;
    conditions.push(`(
      s.name ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(s.inn, '') ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(s.phone, '') ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(s.email, '') ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(s.external_id, '') ILIKE $${pIdx} ESCAPE '\\'
    )`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const dir = query.sortDir === 'asc' ? 'ASC' : 'DESC';

  const orderByClause = (() => {
    switch (query.sortBy) {
      case 'name':
        return `lower(s.name) ${dir}, s.id ASC`;
      case 'receipts_total':
        return `pa.receipts_total ${dir} NULLS LAST, lower(s.name) ASC`;
      case 'last_receipt_at':
        return `pa.last_receipt_at ${dir} NULLS LAST, lower(s.name) ASC`;
      case 'updated_at':
        return `s.updated_at ${dir}, lower(s.name) ASC`;
      case 'receipts_count':
      default:
        return `COALESCE(pa.receipts_count, 0) ${dir}, pa.receipts_total DESC NULLS LAST, lower(s.name) ASC`;
    }
  })();

  const baseCte = `
    WITH purchases_agg AS (
      SELECT
        supplier_id,
        count(*)::int AS receipts_count,
        SUM(total_amount)::numeric(14, 2) AS receipts_total,
        MAX(received_at) AS last_receipt_at
      FROM purchase_receipts
      WHERE supplier_id IS NOT NULL
      GROUP BY supplier_id
    ),
    returns_agg AS (
      SELECT
        supplier_id,
        count(*)::int AS returns_count
      FROM returns
      WHERE supplier_id IS NOT NULL
        AND return_type = 'supplier_return'
      GROUP BY supplier_id
    )
  `;

  const countRes = await pool.query<{ total: number }>(
    `
      ${baseCte}
      SELECT count(*)::int AS total
      FROM suppliers s
      LEFT JOIN purchases_agg pa ON pa.supplier_id = s.id
      ${whereClause}
    `,
    params,
  );

  const total = Number(countRes.rows[0]?.total ?? 0);
  const offset = (query.page - 1) * query.pageSize;

  const listParams = [...params, query.pageSize, offset];
  const limitParam = listParams.length - 1;
  const offsetParam = listParams.length;

  const rowsRes = await pool.query<{
    id: string;
    name: string;
    inn: string | null;
    kpp: string | null;
    phone: string | null;
    email: string | null;
    is_active: boolean;
    source: string;
    external_id: string | null;
    receipts_count: number;
    returns_count: number;
    receipts_total: string | null;
    last_receipt_at: Date | string | null;
    updated_at: Date | string;
  }>(
    `
      ${baseCte}
      SELECT
        s.id,
        s.name,
        s.inn,
        s.kpp,
        s.phone,
        s.email,
        s.is_active,
        s.source,
        s.external_id,
        COALESCE(pa.receipts_count, 0)::int AS receipts_count,
        COALESCE(ra.returns_count, 0)::int AS returns_count,
        pa.receipts_total::text AS receipts_total,
        pa.last_receipt_at,
        s.updated_at
      FROM suppliers s
      LEFT JOIN purchases_agg pa ON pa.supplier_id = s.id
      LEFT JOIN returns_agg ra ON ra.supplier_id = s.id
      ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT $${limitParam}
      OFFSET $${offsetParam}
    `,
    listParams,
  );

  const items: SupplierListItem[] = rowsRes.rows.map((row) => ({
    id: row.id,
    name: row.name,
    inn: row.inn,
    kpp: row.kpp,
    phone: row.phone,
    email: row.email,
    isActive: row.is_active,
    source: row.source,
    externalId: row.external_id,
    isGenericSourceSupplier: isGenericSourceSupplierRecord({
      source: row.source,
      externalId: row.external_id,
      name: row.name,
    }),
    receiptsCount: Number(row.receipts_count ?? 0),
    returnsCount: Number(row.returns_count ?? 0),
    receiptsTotal: row.receipts_total,
    lastReceiptAt: toNullableIso(row.last_receipt_at),
    updatedAt: toIso(row.updated_at),
  }));

  return { items, total };
}

export async function getSupplierDetailByIdRepo(id: string): Promise<{
  supplier: SupplierDetailRow;
  operations: SupplierOperationHistoryItem[];
  operationsTotal: number;
} | null> {
  const supRes = await pool.query<{
    id: string;
    name: string;
    inn: string | null;
    kpp: string | null;
    phone: string | null;
    email: string | null;
    contacts: Record<string, unknown> | null;
    notes: string | null;
    is_active: boolean;
    source: string;
    external_id: string | null;
    created_at: Date | string;
    updated_at: Date | string;
    receipts_count: number;
    returns_count: number;
    receipts_total: string | null;
    first_receipt_at: Date | string | null;
    last_receipt_at: Date | string | null;
  }>(
    `
      SELECT
        s.id,
        s.name,
        s.inn,
        s.kpp,
        s.phone,
        s.email,
        s.contacts,
        s.notes,
        s.is_active,
        s.source,
        s.external_id,
        s.created_at,
        s.updated_at,
        (SELECT count(*)::int FROM purchase_receipts pr WHERE pr.supplier_id = s.id) AS receipts_count,
        (
          SELECT count(*)::int
          FROM returns r
          WHERE r.supplier_id = s.id AND r.return_type = 'supplier_return'
        ) AS returns_count,
        (
          SELECT SUM(pr.total_amount)::numeric(14, 2)::text
          FROM purchase_receipts pr
          WHERE pr.supplier_id = s.id
        ) AS receipts_total,
        (SELECT MIN(pr.received_at) FROM purchase_receipts pr WHERE pr.supplier_id = s.id) AS first_receipt_at,
        (SELECT MAX(pr.received_at) FROM purchase_receipts pr WHERE pr.supplier_id = s.id) AS last_receipt_at
      FROM suppliers s
      WHERE s.id = $1
      LIMIT 1
    `,
    [id],
  );

  const row = supRes.rows[0];
  if (!row) return null;

  const [operationsRes, operationsCountRes] = await Promise.all([
    pool.query<{
      doc_type: 'purchase_receipt' | 'return';
      doc_id: string;
      doc_number: string;
      doc_date: Date | string;
      status: DocumentStatus;
      warehouse_name: string | null;
      total_amount: string;
      items_count: number;
    }>(
      `
        SELECT *
        FROM (
          SELECT
            'purchase_receipt'::text AS doc_type,
            pr.id AS doc_id,
            pr.receipt_number AS doc_number,
            pr.received_at AS doc_date,
            pr.status,
            w.name AS warehouse_name,
            pr.total_amount::text AS total_amount,
            (SELECT count(*)::int FROM purchase_receipt_items pri WHERE pri.receipt_id = pr.id) AS items_count
          FROM purchase_receipts pr
          LEFT JOIN warehouses w ON w.id = pr.warehouse_id
          WHERE pr.supplier_id = $1

          UNION ALL

          SELECT
            'return'::text AS doc_type,
            r.id AS doc_id,
            r.return_number AS doc_number,
            r.returned_at AS doc_date,
            r.status,
            w.name AS warehouse_name,
            r.total_amount::text AS total_amount,
            (SELECT count(*)::int FROM return_items ri WHERE ri.return_id = r.id) AS items_count
          FROM returns r
          LEFT JOIN warehouses w ON w.id = r.warehouse_id
          WHERE r.supplier_id = $1
            AND r.return_type = 'supplier_return'
        ) ops
        ORDER BY ops.doc_date DESC, ops.doc_id DESC
        LIMIT 50
      `,
      [id],
    ),
    pool.query<{ total: number }>(
      `
        SELECT (
          (SELECT count(*)::int FROM purchase_receipts WHERE supplier_id = $1)
          + (SELECT count(*)::int FROM returns WHERE supplier_id = $1 AND return_type = 'supplier_return')
        )::int AS total
      `,
      [id],
    ),
  ]);

  const isGeneric = isGenericSourceSupplierRecord({
    source: row.source,
    externalId: row.external_id,
    name: row.name,
  });

  return {
    supplier: {
      id: row.id,
      name: row.name,
      inn: row.inn,
      kpp: row.kpp,
      phone: row.phone,
      email: row.email,
      contacts:
        row.contacts && typeof row.contacts === 'object' && !Array.isArray(row.contacts)
          ? row.contacts
          : null,
      notes: row.notes,
      isActive: row.is_active,
      source: row.source,
      externalId: row.external_id,
      isGenericSourceSupplier: isGeneric,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      receiptsCount: Number(row.receipts_count ?? 0),
      returnsCount: Number(row.returns_count ?? 0),
      receiptsTotal: row.receipts_total,
      firstReceiptAt: toNullableIso(row.first_receipt_at),
      lastReceiptAt: toNullableIso(row.last_receipt_at),
    },
    operations: operationsRes.rows.map((op) => ({
      docType: op.doc_type,
      docId: op.doc_id,
      docNumber: op.doc_number,
      docDate: toIso(op.doc_date),
      status: op.status,
      warehouseName: op.warehouse_name,
      totalAmount: op.total_amount,
      itemsCount: Number(op.items_count ?? 0),
    })),
    operationsTotal: Number(operationsCountRes.rows[0]?.total ?? 0),
  };
}
