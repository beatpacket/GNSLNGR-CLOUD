import { type SQL, sql } from 'drizzle-orm';
import type {
  DocumentDetailDiscrepancy,
  DocumentDetailItemLine,
  DocumentDetailMovement,
  DocumentDetailResponse,
  DocumentRegistryListItem,
  DocumentScope,
  DocumentSortBy,
  DocumentStatus,
  DocumentType,
  DocumentTypeSummaryItem,
  InventoryDiscrepancySeverity,
  InventoryDiscrepancyStatus,
  InventoryDiscrepancyStream,
  SortDirection,
  StockMovementType,
} from '../../../shared/types.ts';
import { db } from '../infrastructure/database/pool.ts';
import { escapeLikePattern } from './products.repository.ts';

const STORE_TIMEZONE = 'Europe/Samara';

export interface DocumentAccessFilter {
  allowSales: boolean;
  allowPurchases: boolean;
  allowAdjustments: boolean;
  scope: DocumentScope;
}

export interface ListDocumentsParams {
  access: DocumentAccessFilter;
  q?: string;
  docType: DocumentType | 'all';
  status: DocumentStatus | 'all';
  warehouseId?: string;
  productId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy: DocumentSortBy;
  sortDir: SortDirection;
  page: number;
  pageSize: number;
}

export interface DocumentDetailRawRecord {
  detail: DocumentDetailResponse;
  returnType: 'customer_return' | 'supplier_return' | null;
}

function toInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date().toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function toNumericString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function toSource(value: unknown): 'cloudshop' | 'erp' {
  return value === 'erp' ? 'erp' : 'cloudshop';
}

function toDocumentStatus(value: unknown): DocumentStatus {
  if (
    value === 'draft' ||
    value === 'pending_review' ||
    value === 'posted' ||
    value === 'cancelled' ||
    value === 'open' ||
    value === 'partial' ||
    value === 'completed' ||
    value === 'closed_short'
  ) {
    return value;
  }
  return 'posted';
}

/**
 * Builds a parameterized SQL predicate restricting v_documents_registry rows
 * to document types permitted by the caller's RBAC permissions and active scope.
 */
function buildAccessCondition(access: DocumentAccessFilter): SQL | null {
  const branches: SQL[] = [];

  if (access.scope === 'all' || access.scope === 'sales') {
    if (access.allowSales) {
      branches.push(sql`v.doc_type = 'sale'`);
      branches.push(sql`(v.doc_type = 'return' AND r.return_type = 'customer_return')`);
    }
  }

  if (access.scope === 'all' || access.scope === 'purchases') {
    if (access.allowPurchases) {
      branches.push(sql`v.doc_type = 'purchase_order'`);
      branches.push(sql`v.doc_type = 'purchase_receipt'`);
      branches.push(sql`(v.doc_type = 'return' AND r.return_type = 'supplier_return')`);
    }
  }

  if (access.scope === 'all' && access.allowAdjustments) {
    branches.push(sql`v.doc_type = 'stock_adjustment'`);
    branches.push(sql`v.doc_type = 'stock_transfer'`);
    branches.push(sql`v.doc_type = 'inventory_count'`);
  }

  if (branches.length === 0) {
    return null;
  }

  return sql`(${sql.join(branches, sql` OR `)})`;
}

export async function getDocumentsSummaryData(
  access: DocumentAccessFilter,
): Promise<{
  totalCount: number;
  byType: DocumentTypeSummaryItem[];
  statuses: Array<{ status: DocumentStatus; count: number }>;
  warehouses: Array<{ id: string; name: string }>;
}> {
  const accessCondition = buildAccessCondition(access);
  if (!accessCondition) {
    return {
      totalCount: 0,
      byType: [],
      statuses: [],
      warehouses: [],
    };
  }

  const [byTypeResult, statusesResult, warehousesResult] = await Promise.all([
    db.execute(sql`
      SELECT
        v.doc_type,
        COUNT(*)::int AS cnt,
        CASE
          WHEN v.doc_type IN ('stock_adjustment', 'inventory_count') THEN NULL
          ELSE COALESCE(SUM(v.total_amount), 0)::text
        END AS total_amount,
        MIN(v.doc_date) AS min_date,
        MAX(v.doc_date) AS max_date
      FROM v_documents_registry v
      LEFT JOIN returns r ON v.doc_type = 'return' AND r.id = v.doc_id
      WHERE ${accessCondition}
      GROUP BY v.doc_type
      ORDER BY cnt DESC
    `),
    db.execute(sql`
      SELECT
        v.status,
        COUNT(*)::int AS cnt
      FROM v_documents_registry v
      LEFT JOIN returns r ON v.doc_type = 'return' AND r.id = v.doc_id
      WHERE ${accessCondition}
      GROUP BY v.status
      ORDER BY cnt DESC
    `),
    db.execute(sql`
      SELECT DISTINCT
        w.id,
        w.name
      FROM v_documents_registry v
      LEFT JOIN returns r ON v.doc_type = 'return' AND r.id = v.doc_id
      INNER JOIN warehouses w ON w.id = v.warehouse_id
      WHERE ${accessCondition}
      ORDER BY w.name ASC
    `),
  ]);

  const byType: DocumentTypeSummaryItem[] = byTypeResult.rows.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      docType: String(r['doc_type']) as DocumentType,
      count: toInt(r['cnt']),
      totalAmount: toNumericString(r['total_amount']),
      minDate: toNullableIso(r['min_date']),
      maxDate: toNullableIso(r['max_date']),
    };
  });

  const statuses = statusesResult.rows.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      status: toDocumentStatus(r['status']),
      count: toInt(r['cnt']),
    };
  });

  const warehouses = warehousesResult.rows.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      id: String(r['id']),
      name: String(r['name']),
    };
  });

  const totalCount = byType.reduce((acc, item) => acc + item.count, 0);

  return {
    totalCount,
    byType,
    statuses,
    warehouses,
  };
}

export async function listDocumentsRegistry(
  params: ListDocumentsParams,
): Promise<{ items: DocumentRegistryListItem[]; total: number }> {
  const accessCondition = buildAccessCondition(params.access);
  if (!accessCondition) {
    return { items: [], total: 0 };
  }

  const conditions: SQL[] = [accessCondition];

  if (params.docType !== 'all') {
    conditions.push(sql`v.doc_type = ${params.docType}`);
  }

  if (params.status !== 'all') {
    conditions.push(sql`v.status = ${params.status}`);
  }

  if (params.warehouseId) {
    conditions.push(sql`v.warehouse_id = ${params.warehouseId}::uuid`);
  }

  if (params.productId) {
    conditions.push(
      sql`(
        (v.doc_type = 'sale' AND EXISTS (
          SELECT 1 FROM sale_items si WHERE si.sale_id = v.doc_id AND si.product_id = ${params.productId}::uuid
        ))
        OR (v.doc_type = 'purchase_order' AND EXISTS (
          SELECT 1 FROM purchase_order_items poi WHERE poi.purchase_order_id = v.doc_id AND poi.product_id = ${params.productId}::uuid
        ))
        OR (v.doc_type = 'purchase_receipt' AND EXISTS (
          SELECT 1 FROM purchase_receipt_items pri WHERE pri.receipt_id = v.doc_id AND pri.product_id = ${params.productId}::uuid
        ))
        OR (v.doc_type = 'return' AND EXISTS (
          SELECT 1 FROM return_items ri WHERE ri.return_id = v.doc_id AND ri.product_id = ${params.productId}::uuid
        ))
        OR (v.doc_type = 'stock_adjustment' AND EXISTS (
          SELECT 1 FROM stock_adjustment_items sai WHERE sai.adjustment_id = v.doc_id AND sai.product_id = ${params.productId}::uuid
        ))
        OR (v.doc_type = 'stock_transfer' AND EXISTS (
          SELECT 1 FROM stock_transfer_items sti WHERE sti.transfer_id = v.doc_id AND sti.product_id = ${params.productId}::uuid
        ))
        OR (v.doc_type = 'inventory_count' AND EXISTS (
          SELECT 1 FROM inventory_count_items ici WHERE ici.count_id = v.doc_id AND ici.product_id = ${params.productId}::uuid
        ))
      )`,
    );
  }

  if (params.dateFrom) {
    conditions.push(
      sql`v.doc_date >= (${params.dateFrom}::date::timestamp AT TIME ZONE ${STORE_TIMEZONE})`,
    );
  }

  if (params.dateTo) {
    conditions.push(
      sql`v.doc_date < ((${params.dateTo}::date + INTERVAL '1 day')::timestamp AT TIME ZONE ${STORE_TIMEZONE})`,
    );
  }

  if (params.q) {
    const pattern = `%${escapeLikePattern(params.q)}%`;
    conditions.push(
      sql`(
        v.doc_number ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(c.full_name, '') ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(sup.name, '') ILIKE ${pattern} ESCAPE '\\'
      )`,
    );
  }

  const whereClause = sql.join(conditions, sql` AND `);

  let orderByClause: SQL;
  const dirAsc = params.sortDir === 'asc';
  switch (params.sortBy) {
    case 'doc_number':
      orderByClause = dirAsc
        ? sql`v.doc_number ASC, v.doc_date DESC, v.doc_id ASC`
        : sql`v.doc_number DESC, v.doc_date DESC, v.doc_id DESC`;
      break;
    case 'total_amount':
      orderByClause = dirAsc
        ? sql`v.total_amount ASC NULLS LAST, v.doc_date DESC, v.doc_id ASC`
        : sql`v.total_amount DESC NULLS LAST, v.doc_date DESC, v.doc_id DESC`;
      break;
    case 'doc_date':
    default:
      orderByClause = dirAsc
        ? sql`v.doc_date ASC, v.doc_id ASC`
        : sql`v.doc_date DESC, v.doc_id DESC`;
      break;
  }

  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rowsRes] = await Promise.all([
    db.execute(sql`
      SELECT COUNT(*)::int AS total
      FROM v_documents_registry v
      LEFT JOIN returns r ON v.doc_type = 'return' AND r.id = v.doc_id
      LEFT JOIN customers c ON v.counterparty_type = 'customer' AND c.id = v.counterparty_id
      LEFT JOIN suppliers sup ON v.counterparty_type = 'supplier' AND sup.id = v.counterparty_id
      WHERE ${whereClause}
    `),
    db.execute(sql`
      SELECT
        v.doc_type,
        v.doc_id,
        v.doc_number,
        v.doc_date,
        v.status,
        v.warehouse_id,
        w.name AS warehouse_name,
        v.counterparty_type,
        v.counterparty_id,
        CASE
          WHEN v.counterparty_type = 'customer' THEN c.full_name
          WHEN v.counterparty_type = 'supplier' THEN sup.name
          ELSE NULL
        END AS counterparty_name,
        v.total_amount,
        v.source,
        r.return_type AS return_subtype
      FROM v_documents_registry v
      LEFT JOIN returns r ON v.doc_type = 'return' AND r.id = v.doc_id
      LEFT JOIN warehouses w ON w.id = v.warehouse_id
      LEFT JOIN customers c ON v.counterparty_type = 'customer' AND c.id = v.counterparty_id
      LEFT JOIN suppliers sup ON v.counterparty_type = 'supplier' AND sup.id = v.counterparty_id
      WHERE ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT ${params.pageSize}
      OFFSET ${offset}
    `),
  ]);

  const total = toInt((countRes.rows[0] as Record<string, unknown> | undefined)?.['total']);

  // Batch-enrich current page only (O(pageSize)) with line counts and type-specific attributes
  const saleIds: string[] = [];
  const purchaseOrderIds: string[] = [];
  const purchaseIds: string[] = [];
  const returnIds: string[] = [];
  const adjustmentIds: string[] = [];
  const transferIds: string[] = [];
  const countIds: string[] = [];

  for (const raw of rowsRes.rows) {
    const r = raw as Record<string, unknown>;
    const docType = String(r['doc_type']) as DocumentType;
    const docId = String(r['doc_id']);
    if (docType === 'sale') saleIds.push(docId);
    else if (docType === 'purchase_order') purchaseOrderIds.push(docId);
    else if (docType === 'purchase_receipt') purchaseIds.push(docId);
    else if (docType === 'return') returnIds.push(docId);
    else if (docType === 'stock_adjustment') adjustmentIds.push(docId);
    else if (docType === 'stock_transfer') transferIds.push(docId);
    else if (docType === 'inventory_count') countIds.push(docId);
  }

  const saleMetaMap = new Map<
    string,
    { channel: string; paymentMethodSummary: string | null; costCompleteness: string; itemsCount: number }
  >();
  const purchaseOrderCountMap = new Map<string, number>();
  const purchaseCountMap = new Map<string, number>();
  const returnCountMap = new Map<string, number>();
  const adjustmentMetaMap = new Map<string, { adjustmentKind: string; itemsCount: number }>();
  const transferCountMap = new Map<string, number>();
  const countItemsMap = new Map<string, number>();

  const enrichTasks: Array<Promise<void>> = [];

  if (saleIds.length > 0) {
    const idsSql = sql.join(
      saleIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    enrichTasks.push(
      db
        .execute(sql`
          SELECT
            s.id,
            s.channel,
            s.payment_method_summary,
            s.cost_completeness,
            COUNT(si.id)::int AS items_count
          FROM sales s
          LEFT JOIN sale_items si ON si.sale_id = s.id
          WHERE s.id IN (${idsSql})
          GROUP BY s.id, s.channel, s.payment_method_summary, s.cost_completeness
        `)
        .then((res) => {
          for (const raw of res.rows) {
            const r = raw as Record<string, unknown>;
            saleMetaMap.set(String(r['id']), {
              channel: String(r['channel']),
              paymentMethodSummary: toNullableString(r['payment_method_summary']),
              costCompleteness: String(r['cost_completeness']),
              itemsCount: toInt(r['items_count']),
            });
          }
        }),
    );
  }

  if (purchaseOrderIds.length > 0) {
    const idsSql = sql.join(
      purchaseOrderIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    enrichTasks.push(
      db
        .execute(sql`
          SELECT
            poi.purchase_order_id AS id,
            COUNT(*)::int AS items_count
          FROM purchase_order_items poi
          WHERE poi.purchase_order_id IN (${idsSql})
          GROUP BY poi.purchase_order_id
        `)
        .then((res) => {
          for (const raw of res.rows) {
            const r = raw as Record<string, unknown>;
            purchaseOrderCountMap.set(String(r['id']), toInt(r['items_count']));
          }
        }),
    );
  }

  if (purchaseIds.length > 0) {
    const idsSql = sql.join(
      purchaseIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    enrichTasks.push(
      db
        .execute(sql`
          SELECT
            pri.receipt_id AS id,
            COUNT(*)::int AS items_count
          FROM purchase_receipt_items pri
          WHERE pri.receipt_id IN (${idsSql})
          GROUP BY pri.receipt_id
        `)
        .then((res) => {
          for (const raw of res.rows) {
            const r = raw as Record<string, unknown>;
            purchaseCountMap.set(String(r['id']), toInt(r['items_count']));
          }
        }),
    );
  }

  if (returnIds.length > 0) {
    const idsSql = sql.join(
      returnIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    enrichTasks.push(
      db
        .execute(sql`
          SELECT
            ri.return_id AS id,
            COUNT(*)::int AS items_count
          FROM return_items ri
          WHERE ri.return_id IN (${idsSql})
          GROUP BY ri.return_id
        `)
        .then((res) => {
          for (const raw of res.rows) {
            const r = raw as Record<string, unknown>;
            returnCountMap.set(String(r['id']), toInt(r['items_count']));
          }
        }),
    );
  }

  if (adjustmentIds.length > 0) {
    const idsSql = sql.join(
      adjustmentIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    enrichTasks.push(
      db
        .execute(sql`
          SELECT
            sa.id,
            sa.adjustment_kind,
            COUNT(sai.id)::int AS items_count
          FROM stock_adjustments sa
          LEFT JOIN stock_adjustment_items sai ON sai.adjustment_id = sa.id
          WHERE sa.id IN (${idsSql})
          GROUP BY sa.id, sa.adjustment_kind
        `)
        .then((res) => {
          for (const raw of res.rows) {
            const r = raw as Record<string, unknown>;
            adjustmentMetaMap.set(String(r['id']), {
              adjustmentKind: String(r['adjustment_kind']),
              itemsCount: toInt(r['items_count']),
            });
          }
        }),
    );
  }

  if (transferIds.length > 0) {
    const idsSql = sql.join(
      transferIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    enrichTasks.push(
      db
        .execute(sql`
          SELECT sti.transfer_id AS id, COUNT(*)::int AS items_count
          FROM stock_transfer_items sti
          WHERE sti.transfer_id IN (${idsSql})
          GROUP BY sti.transfer_id
        `)
        .then((res) => {
          for (const raw of res.rows) {
            const r = raw as Record<string, unknown>;
            transferCountMap.set(String(r['id']), toInt(r['items_count']));
          }
        }),
    );
  }

  if (countIds.length > 0) {
    const idsSql = sql.join(
      countIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    enrichTasks.push(
      db
        .execute(sql`
          SELECT ici.count_id AS id, COUNT(*)::int AS items_count
          FROM inventory_count_items ici
          WHERE ici.count_id IN (${idsSql})
          GROUP BY ici.count_id
        `)
        .then((res) => {
          for (const raw of res.rows) {
            const r = raw as Record<string, unknown>;
            countItemsMap.set(String(r['id']), toInt(r['items_count']));
          }
        }),
    );
  }

  await Promise.all(enrichTasks);

  const items: DocumentRegistryListItem[] = rowsRes.rows.map((raw) => {
    const r = raw as Record<string, unknown>;
    const docType = String(r['doc_type']) as DocumentType;
    const docId = String(r['doc_id']);
    const cpTypeRaw = toNullableString(r['counterparty_type']);
    const counterpartyType =
      cpTypeRaw === 'customer' || cpTypeRaw === 'supplier' ? cpTypeRaw : null;

    let subtype: string | null = null;
    let paymentMethodSummary: string | null = null;
    let costCompleteness: 'full' | 'partial' | 'missing' | null = null;
    let itemsCount = 0;

    if (docType === 'sale') {
      const meta = saleMetaMap.get(docId);
      subtype = meta?.channel ?? null;
      paymentMethodSummary = meta?.paymentMethodSummary ?? null;
      const cc = meta?.costCompleteness;
      costCompleteness = cc === 'full' || cc === 'partial' || cc === 'missing' ? cc : null;
      itemsCount = meta?.itemsCount ?? 0;
    } else if (docType === 'purchase_order') {
      itemsCount = purchaseOrderCountMap.get(docId) ?? 0;
    } else if (docType === 'purchase_receipt') {
      itemsCount = purchaseCountMap.get(docId) ?? 0;
    } else if (docType === 'return') {
      subtype = toNullableString(r['return_subtype']);
      itemsCount = returnCountMap.get(docId) ?? 0;
    } else if (docType === 'stock_adjustment') {
      const meta = adjustmentMetaMap.get(docId);
      subtype = meta?.adjustmentKind ?? null;
      itemsCount = meta?.itemsCount ?? 0;
    } else if (docType === 'stock_transfer') {
      itemsCount = transferCountMap.get(docId) ?? 0;
    } else if (docType === 'inventory_count') {
      itemsCount = countItemsMap.get(docId) ?? 0;
    }

    return {
      docType,
      docId,
      docNumber: String(r['doc_number']),
      docDate: toIso(r['doc_date']),
      status: toDocumentStatus(r['status']),
      warehouseId: toNullableString(r['warehouse_id']),
      warehouseName: toNullableString(r['warehouse_name']),
      counterpartyType,
      counterpartyId: toNullableString(r['counterparty_id']),
      counterpartyName: toNullableString(r['counterparty_name']),
      totalAmount: toNumericString(r['total_amount']),
      source: toSource(r['source']),
      subtype,
      paymentMethodSummary,
      costCompleteness,
      itemsCount,
    };
  });

  return { items, total };
}

async function loadDocumentMovementsAndDiscrepancies(
  docType: DocumentType,
  docId: string,
): Promise<{
  movements: DocumentDetailMovement[];
  discrepancies: DocumentDetailDiscrepancy[];
}> {
  const movRes = await db.execute(sql`
    SELECT
      sm.id,
      sm.occurred_at,
      sm.warehouse_id,
      w.name AS warehouse_name,
      sm.product_id,
      p.name AS product_name,
      p.unit AS product_unit,
      ib.id AS balance_id,
      sm.movement_type,
      sm.qty_delta,
      sm.unit_price,
      sm.unit_cost,
      sm.cost_source,
      sm.external_qty_before,
      sm.external_qty_after
    FROM stock_movements sm
    INNER JOIN warehouses w ON w.id = sm.warehouse_id
    INNER JOIN products p ON p.id = sm.product_id
    LEFT JOIN inventory_balances ib
      ON ib.warehouse_id = sm.warehouse_id AND ib.product_id = sm.product_id
    WHERE sm.document_type = ${docType}
      AND sm.document_id = ${docId}::uuid
    ORDER BY sm.occurred_at ASC, sm.created_at ASC, sm.id ASC
    LIMIT 200
  `);

  const movements: DocumentDetailMovement[] = movRes.rows.map((raw) => {
    const r = raw as Record<string, unknown>;
    const qtyDelta = String(r['qty_delta']);
    const direction: 'in' | 'out' = Number.parseFloat(qtyDelta) > 0 ? 'in' : 'out';
    return {
      id: String(r['id']),
      occurredAt: toIso(r['occurred_at']),
      warehouseId: String(r['warehouse_id']),
      warehouseName: String(r['warehouse_name']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      productUnit: String(r['product_unit'] || 'шт'),
      balanceId: toNullableString(r['balance_id']),
      movementType: String(r['movement_type']) as StockMovementType,
      direction,
      qtyDelta,
      unitPrice: toNumericString(r['unit_price']),
      unitCost: toNumericString(r['unit_cost']),
      costSource: toNullableString(r['cost_source']),
      externalQtyBefore: toNumericString(r['external_qty_before']),
      externalQtyAfter: toNumericString(r['external_qty_after']),
    };
  });

  if (movements.length === 0) {
    return { movements, discrepancies: [] };
  }

  const movementIdsSql = sql.join(
    movements.map((m) => sql`${m.id}::uuid`),
    sql`, `,
  );

  const discRes = await db.execute(sql`
    SELECT
      d.id,
      d.product_id,
      p.name AS product_name,
      ib.id AS balance_id,
      d.stream,
      d.severity,
      d.status,
      d.probable_cause,
      d.expected_qty,
      d.actual_qty,
      d.deficit_qty,
      d.detected_at
    FROM inventory_discrepancies d
    INNER JOIN products p ON p.id = d.product_id
    LEFT JOIN inventory_balances ib
      ON ib.warehouse_id = d.warehouse_id AND ib.product_id = d.product_id
    WHERE d.related_movement_id IN (${movementIdsSql})
    ORDER BY d.detected_at DESC, d.id DESC
    LIMIT 100
  `);

  const discrepancies: DocumentDetailDiscrepancy[] = discRes.rows.map((raw) => {
    const r = raw as Record<string, unknown>;
    return {
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      balanceId: toNullableString(r['balance_id']),
      stream: String(r['stream']) as InventoryDiscrepancyStream,
      severity: String(r['severity']) as InventoryDiscrepancySeverity,
      status: String(r['status']) as InventoryDiscrepancyStatus,
      probableCause: toNullableString(r['probable_cause']),
      expectedQty: String(r['expected_qty']),
      actualQty: String(r['actual_qty']),
      deficitQty: String(r['deficit_qty']),
      detectedAt: toIso(r['detected_at']),
    };
  });

  return { movements, discrepancies };
}

export async function getDocumentDetailRaw(
  docType: DocumentType,
  docId: string,
): Promise<DocumentDetailRawRecord | null> {
  if (docType === 'sale') {
    const [headRes, itemsRes, stockData] = await Promise.all([
      db.execute(sql`
        SELECT
          s.id,
          s.sale_number,
          s.channel,
          s.status,
          s.sold_at,
          s.posted_at,
          s.subtotal_amount,
          s.discount_amount,
          s.total_amount,
          s.total_cost,
          s.cost_completeness,
          s.payment_method_summary,
          s.external_financial_status,
          s.external_reflection_status,
          s.note,
          s.source,
          w.id AS warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          c.id AS customer_id,
          c.full_name AS customer_name,
          c.phone_normalized AS customer_phone,
          c.email AS customer_email
        FROM sales s
        LEFT JOIN warehouses w ON w.id = s.warehouse_id
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.id = ${docId}::uuid
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          si.id,
          si.product_id,
          COALESCE(p.name, si.product_name_snapshot) AS product_name,
          COALESCE(p.sku, si.sku_snapshot) AS sku,
          p.external_code,
          p.unit,
          p.is_active AS product_is_active,
          si.qty,
          si.unit_price,
          si.discount_amount,
          si.line_total,
          si.unit_cost,
          si.cost_source
        FROM sale_items si
        LEFT JOIN products p ON p.id = si.product_id
        WHERE si.sale_id = ${docId}::uuid
        ORDER BY si.id ASC
      `),
      loadDocumentMovementsAndDiscrepancies('sale', docId),
    ]);

    const h = headRes.rows[0] as Record<string, unknown> | undefined;
    if (!h) return null;

    const costCompRaw = String(h['cost_completeness']);
    const costCompleteness: 'full' | 'partial' | 'missing' =
      costCompRaw === 'full' || costCompRaw === 'partial' ? costCompRaw : 'missing';
    const totalAmount = toNumericString(h['total_amount']);
    const totalCost = toNumericString(h['total_cost']);
    const grossMargin =
      costCompleteness === 'full' && totalAmount !== null && totalCost !== null
        ? (Number.parseFloat(totalAmount) - Number.parseFloat(totalCost)).toFixed(2)
        : null;

    const items: DocumentDetailItemLine[] = itemsRes.rows.map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r['id']),
        productId: toNullableString(r['product_id']),
        productName: String(r['product_name']),
        sku: toNullableString(r['sku']),
        externalCode: toNullableString(r['external_code']),
        unit: toNullableString(r['unit']),
        productIsActive:
          typeof r['product_is_active'] === 'boolean' ? r['product_is_active'] : null,
        qty: String(r['qty']),
        unitPrice: toNumericString(r['unit_price']),
        discountAmount: toNumericString(r['discount_amount']),
        allocatedExtraCost: null,
        lineTotal: toNumericString(r['line_total']),
        unitCost: toNumericString(r['unit_cost']),
        costSource: toNullableString(r['cost_source']),
        supplierSku: null,
        itemCondition: null,
        restockDecision: null,
        note: null,
      };
    });

    const channelRaw = String(h['channel']);
    const channel: 'retail_pos' | 'online_store' =
      channelRaw === 'online_store' ? 'online_store' : 'retail_pos';

    return {
      returnType: null,
      detail: {
        docType: 'sale',
        docId: String(h['id']),
        docNumber: String(h['sale_number']),
        docDate: toIso(h['sold_at']),
        postedAt: toNullableIso(h['posted_at']),
        status: toDocumentStatus(h['status']),
        source: toSource(h['source']),
        warehouse: h['warehouse_id']
          ? {
              id: String(h['warehouse_id']),
              code: String(h['warehouse_code']),
              name: String(h['warehouse_name']),
            }
          : null,
        counterparty: h['customer_id']
          ? {
              type: 'customer',
              id: String(h['customer_id']),
              name: String(h['customer_name']),
              phone: toNullableString(h['customer_phone']),
              email: toNullableString(h['customer_email']),
              inn: null,
            }
          : null,
        amounts: {
          subtotalAmount: toNumericString(h['subtotal_amount']),
          discountAmount: toNumericString(h['discount_amount']),
          extraCostsAmount: null,
          totalAmount,
          totalCost,
          grossMargin,
        },
        details: {
          channel,
          paymentMethodSummary: toNullableString(h['payment_method_summary']),
          costCompleteness,
          externalFinancialStatus: toNullableString(h['external_financial_status']),
          externalReflectionStatus: toNullableString(h['external_reflection_status']),
          returnType: null,
          reasonCode: null,
          reasonNote: null,
          adjustmentKind: null,
          note: toNullableString(h['note']),
          linkedDocument: null,
        },
        items,
        movements: stockData.movements,
        discrepancies: stockData.discrepancies,
        limitations: [],
        costVisible: true,
        movementsVisible: true,
        customerContactsVisible: true,
      },
    };
  }

  if (docType === 'purchase_order') {
    const [headRes, itemsRes] = await Promise.all([
      db.execute(sql`
        SELECT
          po.id,
          po.order_number,
          po.status,
          po.order_date,
          po.opened_at,
          po.total_amount,
          po.comment,
          po.source,
          w.id AS warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          sup.id AS supplier_id,
          sup.name AS supplier_name,
          sup.phone AS supplier_phone,
          sup.email AS supplier_email,
          sup.inn AS supplier_inn
        FROM purchase_orders po
        LEFT JOIN warehouses w ON w.id = po.warehouse_id
        LEFT JOIN suppliers sup ON sup.id = po.supplier_id
        WHERE po.id = ${docId}::uuid
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          poi.id,
          poi.product_id,
          p.name AS product_name,
          p.sku,
          p.external_code,
          p.unit,
          p.is_active AS product_is_active,
          poi.ordered_qty,
          poi.received_qty,
          poi.unit_price,
          poi.line_total,
          poi.supplier_sku,
          poi.note
        FROM purchase_order_items poi
        INNER JOIN products p ON p.id = poi.product_id
        WHERE poi.purchase_order_id = ${docId}::uuid
        ORDER BY poi.id ASC
      `),
    ]);

    const h = headRes.rows[0] as Record<string, unknown> | undefined;
    if (!h) return null;

    const items: DocumentDetailItemLine[] = itemsRes.rows.map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r['id']),
        productId: String(r['product_id']),
        productName: String(r['product_name']),
        sku: toNullableString(r['sku']),
        externalCode: toNullableString(r['external_code']),
        unit: toNullableString(r['unit']),
        productIsActive:
          typeof r['product_is_active'] === 'boolean' ? r['product_is_active'] : null,
        qty: String(r['ordered_qty']),
        unitPrice: toNumericString(r['unit_price']),
        discountAmount: null,
        allocatedExtraCost: null,
        lineTotal: toNumericString(r['line_total']),
        unitCost: null,
        costSource: null,
        supplierSku: toNullableString(r['supplier_sku']),
        itemCondition: null,
        restockDecision: null,
        note: toNullableString(r['note']) ?? `Принято: ${String(r['received_qty'])}`,
      };
    });

    return {
      returnType: null,
      detail: {
        docType: 'purchase_order',
        docId: String(h['id']),
        docNumber: String(h['order_number']),
        docDate: toIso(h['order_date']),
        postedAt: toNullableIso(h['opened_at']),
        status: toDocumentStatus(h['status']),
        source: toSource(h['source']),
        warehouse: h['warehouse_id']
          ? {
              id: String(h['warehouse_id']),
              code: String(h['warehouse_code']),
              name: String(h['warehouse_name']),
            }
          : null,
        counterparty: h['supplier_id']
          ? {
              type: 'supplier',
              id: String(h['supplier_id']),
              name: String(h['supplier_name']),
              phone: toNullableString(h['supplier_phone']),
              email: toNullableString(h['supplier_email']),
              inn: toNullableString(h['supplier_inn']),
            }
          : null,
        amounts: {
          subtotalAmount: toNumericString(h['total_amount']),
          discountAmount: null,
          extraCostsAmount: null,
          totalAmount: toNumericString(h['total_amount']),
          totalCost: null,
          grossMargin: null,
        },
        details: {
          channel: null,
          paymentMethodSummary: null,
          costCompleteness: null,
          externalFinancialStatus: null,
          externalReflectionStatus: null,
          returnType: null,
          reasonCode: null,
          reasonNote: null,
          adjustmentKind: null,
          note: toNullableString(h['comment']),
          linkedDocument: null,
        },
        items,
        movements: [],
        discrepancies: [],
        limitations: [],
        costVisible: true,
        movementsVisible: true,
        customerContactsVisible: true,
      },
    };
  }

  if (docType === 'purchase_receipt') {
    const [headRes, itemsRes, stockData] = await Promise.all([
      db.execute(sql`
        SELECT
          pr.id,
          pr.receipt_number,
          pr.status,
          pr.received_at,
          pr.posted_at,
          pr.subtotal_amount,
          pr.discount_amount,
          pr.extra_costs_amount,
          pr.total_amount,
          pr.external_financial_status,
          pr.note,
          pr.source,
          w.id AS warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          sup.id AS supplier_id,
          sup.name AS supplier_name,
          sup.phone AS supplier_phone,
          sup.email AS supplier_email,
          sup.inn AS supplier_inn
        FROM purchase_receipts pr
        LEFT JOIN warehouses w ON w.id = pr.warehouse_id
        LEFT JOIN suppliers sup ON sup.id = pr.supplier_id
        WHERE pr.id = ${docId}::uuid
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          pri.id,
          pri.product_id,
          p.name AS product_name,
          p.sku,
          p.external_code,
          p.unit,
          p.is_active AS product_is_active,
          pri.qty,
          pri.unit_price,
          pri.allocated_extra_cost,
          pri.line_total,
          pri.supplier_sku
        FROM purchase_receipt_items pri
        INNER JOIN products p ON p.id = pri.product_id
        WHERE pri.receipt_id = ${docId}::uuid
        ORDER BY pri.id ASC
      `),
      loadDocumentMovementsAndDiscrepancies('purchase_receipt', docId),
    ]);

    const h = headRes.rows[0] as Record<string, unknown> | undefined;
    if (!h) return null;

    const items: DocumentDetailItemLine[] = itemsRes.rows.map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r['id']),
        productId: String(r['product_id']),
        productName: String(r['product_name']),
        sku: toNullableString(r['sku']),
        externalCode: toNullableString(r['external_code']),
        unit: toNullableString(r['unit']),
        productIsActive:
          typeof r['product_is_active'] === 'boolean' ? r['product_is_active'] : null,
        qty: String(r['qty']),
        unitPrice: toNumericString(r['unit_price']),
        discountAmount: null,
        allocatedExtraCost: toNumericString(r['allocated_extra_cost']),
        lineTotal: toNumericString(r['line_total']),
        unitCost: null,
        costSource: null,
        supplierSku: toNullableString(r['supplier_sku']),
        itemCondition: null,
        restockDecision: null,
        note: null,
      };
    });

    return {
      returnType: null,
      detail: {
        docType: 'purchase_receipt',
        docId: String(h['id']),
        docNumber: String(h['receipt_number']),
        docDate: toIso(h['received_at']),
        postedAt: toNullableIso(h['posted_at']),
        status: toDocumentStatus(h['status']),
        source: toSource(h['source']),
        warehouse: h['warehouse_id']
          ? {
              id: String(h['warehouse_id']),
              code: String(h['warehouse_code']),
              name: String(h['warehouse_name']),
            }
          : null,
        counterparty: h['supplier_id']
          ? {
              type: 'supplier',
              id: String(h['supplier_id']),
              name: String(h['supplier_name']),
              phone: toNullableString(h['supplier_phone']),
              email: toNullableString(h['supplier_email']),
              inn: toNullableString(h['supplier_inn']),
            }
          : null,
        amounts: {
          subtotalAmount: toNumericString(h['subtotal_amount']),
          discountAmount: toNumericString(h['discount_amount']),
          extraCostsAmount: toNumericString(h['extra_costs_amount']),
          totalAmount: toNumericString(h['total_amount']),
          totalCost: null,
          grossMargin: null,
        },
        details: {
          channel: null,
          paymentMethodSummary: null,
          costCompleteness: null,
          externalFinancialStatus: toNullableString(h['external_financial_status']),
          externalReflectionStatus: null,
          returnType: null,
          reasonCode: null,
          reasonNote: null,
          adjustmentKind: null,
          note: toNullableString(h['note']),
          linkedDocument: null,
        },
        items,
        movements: stockData.movements,
        discrepancies: stockData.discrepancies,
        limitations: [],
        costVisible: true,
        movementsVisible: true,
        customerContactsVisible: true,
      },
    };
  }

  if (docType === 'return') {
    const [headRes, itemsRes, stockData] = await Promise.all([
      db.execute(sql`
        SELECT
          r.id,
          r.return_number,
          r.return_type,
          r.status,
          r.returned_at,
          r.posted_at,
          r.total_amount,
          r.reason_code,
          r.reason_note,
          r.source,
          r.original_sale_id,
          os.sale_number AS original_sale_number,
          r.original_purchase_receipt_id,
          opr.receipt_number AS original_purchase_number,
          w.id AS warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          c.id AS customer_id,
          c.full_name AS customer_name,
          c.phone_normalized AS customer_phone,
          c.email AS customer_email,
          sup.id AS supplier_id,
          sup.name AS supplier_name,
          sup.phone AS supplier_phone,
          sup.email AS supplier_email,
          sup.inn AS supplier_inn
        FROM returns r
        LEFT JOIN warehouses w ON w.id = r.warehouse_id
        LEFT JOIN customers c ON c.id = r.customer_id
        LEFT JOIN suppliers sup ON sup.id = r.supplier_id
        LEFT JOIN sales os ON os.id = r.original_sale_id
        LEFT JOIN purchase_receipts opr ON opr.id = r.original_purchase_receipt_id
        WHERE r.id = ${docId}::uuid
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          ri.id,
          ri.product_id,
          p.name AS product_name,
          p.sku,
          p.external_code,
          p.unit,
          p.is_active AS product_is_active,
          ri.qty,
          ri.unit_price,
          ri.line_total,
          ri.unit_cost,
          ri.item_condition,
          ri.restock_decision
        FROM return_items ri
        INNER JOIN products p ON p.id = ri.product_id
        WHERE ri.return_id = ${docId}::uuid
        ORDER BY ri.id ASC
      `),
      loadDocumentMovementsAndDiscrepancies('return', docId),
    ]);

    const h = headRes.rows[0] as Record<string, unknown> | undefined;
    if (!h) return null;

    const returnType: 'customer_return' | 'supplier_return' =
      h['return_type'] === 'supplier_return' ? 'supplier_return' : 'customer_return';

    const counterparty =
      returnType === 'customer_return' && h['customer_id']
        ? {
            type: 'customer' as const,
            id: String(h['customer_id']),
            name: String(h['customer_name']),
            phone: toNullableString(h['customer_phone']),
            email: toNullableString(h['customer_email']),
            inn: null,
          }
        : returnType === 'supplier_return' && h['supplier_id']
          ? {
              type: 'supplier' as const,
              id: String(h['supplier_id']),
              name: String(h['supplier_name']),
              phone: toNullableString(h['supplier_phone']),
              email: toNullableString(h['supplier_email']),
              inn: toNullableString(h['supplier_inn']),
            }
          : null;

    const linkedDocument = h['original_sale_id']
      ? {
          docType: 'sale' as const,
          docId: String(h['original_sale_id']),
          docNumber: toNullableString(h['original_sale_number']),
        }
      : h['original_purchase_receipt_id']
        ? {
            docType: 'purchase_receipt' as const,
            docId: String(h['original_purchase_receipt_id']),
            docNumber: toNullableString(h['original_purchase_number']),
          }
        : null;

    const items: DocumentDetailItemLine[] = itemsRes.rows.map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r['id']),
        productId: String(r['product_id']),
        productName: String(r['product_name']),
        sku: toNullableString(r['sku']),
        externalCode: toNullableString(r['external_code']),
        unit: toNullableString(r['unit']),
        productIsActive:
          typeof r['product_is_active'] === 'boolean' ? r['product_is_active'] : null,
        qty: String(r['qty']),
        unitPrice: toNumericString(r['unit_price']),
        discountAmount: null,
        allocatedExtraCost: null,
        lineTotal: toNumericString(r['line_total']),
        unitCost: toNumericString(r['unit_cost']),
        costSource: null,
        supplierSku: null,
        itemCondition: toNullableString(r['item_condition']),
        restockDecision: toNullableString(r['restock_decision']),
        note: null,
      };
    });

    return {
      returnType,
      detail: {
        docType: 'return',
        docId: String(h['id']),
        docNumber: String(h['return_number']),
        docDate: toIso(h['returned_at']),
        postedAt: toNullableIso(h['posted_at']),
        status: toDocumentStatus(h['status']),
        source: toSource(h['source']),
        warehouse: h['warehouse_id']
          ? {
              id: String(h['warehouse_id']),
              code: String(h['warehouse_code']),
              name: String(h['warehouse_name']),
            }
          : null,
        counterparty,
        amounts: {
          subtotalAmount: null,
          discountAmount: null,
          extraCostsAmount: null,
          totalAmount: toNumericString(h['total_amount']),
          totalCost: null,
          grossMargin: null,
        },
        details: {
          channel: null,
          paymentMethodSummary: null,
          costCompleteness: null,
          externalFinancialStatus: null,
          externalReflectionStatus: null,
          returnType,
          reasonCode: toNullableString(h['reason_code']),
          reasonNote: toNullableString(h['reason_note']),
          adjustmentKind: null,
          note: null,
          linkedDocument,
        },
        items,
        movements: stockData.movements,
        discrepancies: stockData.discrepancies,
        limitations: [],
        costVisible: true,
        movementsVisible: true,
        customerContactsVisible: true,
      },
    };
  }

  if (docType === 'stock_transfer') {
    const [headRes, itemsRes, stockData] = await Promise.all([
      db.execute(sql`
        SELECT
          st.id,
          st.document_number,
          st.status,
          st.reason,
          st.note,
          st.transferred_at,
          st.posted_at,
          st.total_cost,
          st.cost_completeness,
          st.source,
          wf.id AS warehouse_id,
          wf.code AS warehouse_code,
          wf.name AS warehouse_name,
          wt.name AS to_warehouse_name
        FROM stock_transfers st
        LEFT JOIN warehouses wf ON wf.id = st.from_warehouse_id
        LEFT JOIN warehouses wt ON wt.id = st.to_warehouse_id
        WHERE st.id = ${docId}::uuid
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          sti.id,
          sti.product_id,
          p.name AS product_name,
          p.sku,
          p.external_code,
          p.unit,
          p.is_active AS product_is_active,
          sti.qty,
          sti.unit_cost,
          sti.total_cost,
          sti.note
        FROM stock_transfer_items sti
        INNER JOIN products p ON p.id = sti.product_id
        WHERE sti.transfer_id = ${docId}::uuid
        ORDER BY sti.id ASC
      `),
      loadDocumentMovementsAndDiscrepancies('stock_transfer', docId),
    ]);

    const h = headRes.rows[0] as Record<string, unknown> | undefined;
    if (!h) return null;

    const ccRaw = String(h['cost_completeness'] ?? 'missing');
    const costCompleteness: 'full' | 'partial' | 'missing' =
      ccRaw === 'complete' ? 'full' : ccRaw === 'partial' ? 'partial' : 'missing';

    const items: DocumentDetailItemLine[] = itemsRes.rows.map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r['id']),
        productId: String(r['product_id']),
        productName: String(r['product_name']),
        sku: toNullableString(r['sku']),
        externalCode: toNullableString(r['external_code']),
        unit: toNullableString(r['unit']),
        productIsActive:
          typeof r['product_is_active'] === 'boolean' ? r['product_is_active'] : null,
        qty: String(r['qty']),
        unitPrice: null,
        discountAmount: null,
        allocatedExtraCost: null,
        lineTotal: toNumericString(r['total_cost']),
        unitCost: toNumericString(r['unit_cost']),
        costSource: r['unit_cost'] !== null ? 'erp_calculated' : 'unknown',
        supplierSku: null,
        itemCondition: null,
        restockDecision: null,
        note: toNullableString(r['note']),
      };
    });

    const routeNote = h['to_warehouse_name']
      ? `Склад-получатель: ${String(h['to_warehouse_name'])}${h['note'] ? ` · ${String(h['note'])}` : ''}`
      : toNullableString(h['note']);

    return {
      returnType: null,
      detail: {
        docType: 'stock_transfer',
        docId: String(h['id']),
        docNumber: String(h['document_number']),
        docDate: toIso(h['transferred_at']),
        postedAt: toNullableIso(h['posted_at']),
        status: toDocumentStatus(h['status']),
        source: toSource(h['source']),
        warehouse: h['warehouse_id']
          ? {
              id: String(h['warehouse_id']),
              code: String(h['warehouse_code']),
              name: String(h['warehouse_name']),
            }
          : null,
        counterparty: null,
        amounts: {
          subtotalAmount: null,
          discountAmount: null,
          extraCostsAmount: null,
          totalAmount: null,
          totalCost: toNumericString(h['total_cost']),
          grossMargin: null,
        },
        details: {
          channel: null,
          paymentMethodSummary: null,
          costCompleteness,
          externalFinancialStatus: null,
          externalReflectionStatus: null,
          returnType: null,
          reasonCode: null,
          reasonNote: toNullableString(h['reason']),
          adjustmentKind: null,
          note: routeNote,
          linkedDocument: null,
        },
        items,
        movements: stockData.movements,
        discrepancies: stockData.discrepancies,
        limitations: [],
        costVisible: true,
        movementsVisible: true,
        customerContactsVisible: true,
      },
    };
  }

  if (docType === 'inventory_count') {
    const [headRes, itemsRes, stockData] = await Promise.all([
      db.execute(sql`
        SELECT
          ic.id,
          ic.document_number,
          ic.status,
          ic.reason,
          ic.note,
          ic.counted_at,
          ic.posted_at,
          ic.source,
          w.id AS warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM inventory_counts ic
        LEFT JOIN warehouses w ON w.id = ic.warehouse_id
        WHERE ic.id = ${docId}::uuid
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          ici.id,
          ici.product_id,
          p.name AS product_name,
          p.sku,
          p.external_code,
          p.unit,
          p.is_active AS product_is_active,
          COALESCE(ici.diff_qty, ici.counted_qty, 0) AS qty,
          ici.unit_cost,
          ici.cost_source,
          ici.total_cost,
          ici.note
        FROM inventory_count_items ici
        INNER JOIN products p ON p.id = ici.product_id
        WHERE ici.count_id = ${docId}::uuid
        ORDER BY ici.id ASC
      `),
      loadDocumentMovementsAndDiscrepancies('inventory_count', docId),
    ]);

    const h = headRes.rows[0] as Record<string, unknown> | undefined;
    if (!h) return null;

    const items: DocumentDetailItemLine[] = itemsRes.rows.map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r['id']),
        productId: String(r['product_id']),
        productName: String(r['product_name']),
        sku: toNullableString(r['sku']),
        externalCode: toNullableString(r['external_code']),
        unit: toNullableString(r['unit']),
        productIsActive:
          typeof r['product_is_active'] === 'boolean' ? r['product_is_active'] : null,
        qty: String(r['qty']),
        unitPrice: null,
        discountAmount: null,
        allocatedExtraCost: null,
        lineTotal: toNumericString(r['total_cost']),
        unitCost: toNumericString(r['unit_cost']),
        costSource: toNullableString(r['cost_source']),
        supplierSku: null,
        itemCondition: null,
        restockDecision: null,
        note: toNullableString(r['note']),
      };
    });

    return {
      returnType: null,
      detail: {
        docType: 'inventory_count',
        docId: String(h['id']),
        docNumber: String(h['document_number']),
        docDate: toIso(h['counted_at']),
        postedAt: toNullableIso(h['posted_at']),
        status: toDocumentStatus(h['status']),
        source: toSource(h['source']),
        warehouse: h['warehouse_id']
          ? {
              id: String(h['warehouse_id']),
              code: String(h['warehouse_code']),
              name: String(h['warehouse_name']),
            }
          : null,
        counterparty: null,
        amounts: {
          subtotalAmount: null,
          discountAmount: null,
          extraCostsAmount: null,
          totalAmount: null,
          totalCost: null,
          grossMargin: null,
        },
        details: {
          channel: null,
          paymentMethodSummary: null,
          costCompleteness: null,
          externalFinancialStatus: null,
          externalReflectionStatus: null,
          returnType: null,
          reasonCode: null,
          reasonNote: toNullableString(h['reason']),
          adjustmentKind: null,
          note: toNullableString(h['note']),
          linkedDocument: null,
        },
        items,
        movements: stockData.movements,
        discrepancies: stockData.discrepancies,
        limitations: [],
        costVisible: true,
        movementsVisible: true,
        customerContactsVisible: true,
      },
    };
  }

  // stock_adjustment
  const [headRes, itemsRes, stockData] = await Promise.all([
    db.execute(sql`
      SELECT
        sa.id,
        sa.document_number,
        sa.adjustment_kind,
        sa.status,
        sa.reason,
        sa.occurred_at,
        sa.posted_at,
        sa.source,
        w.id AS warehouse_id,
        w.code AS warehouse_code,
        w.name AS warehouse_name
      FROM stock_adjustments sa
      LEFT JOIN warehouses w ON w.id = sa.warehouse_id
      WHERE sa.id = ${docId}::uuid
      LIMIT 1
    `),
    db.execute(sql`
      SELECT
        sai.id,
        sai.product_id,
        p.name AS product_name,
        p.sku,
        p.external_code,
        p.unit,
        p.is_active AS product_is_active,
        sai.qty_delta,
        sai.unit_cost,
        sai.note
      FROM stock_adjustment_items sai
      INNER JOIN products p ON p.id = sai.product_id
      WHERE sai.adjustment_id = ${docId}::uuid
      ORDER BY sai.id ASC
    `),
    loadDocumentMovementsAndDiscrepancies('stock_adjustment', docId),
  ]);

  const h = headRes.rows[0] as Record<string, unknown> | undefined;
  if (!h) return null;

  const items: DocumentDetailItemLine[] = itemsRes.rows.map((raw) => {
    const r = raw as Record<string, unknown>;
    return {
      id: String(r['id']),
      productId: String(r['product_id']),
      productName: String(r['product_name']),
      sku: toNullableString(r['sku']),
      externalCode: toNullableString(r['external_code']),
      unit: toNullableString(r['unit']),
      productIsActive:
        typeof r['product_is_active'] === 'boolean' ? r['product_is_active'] : null,
      qty: String(r['qty_delta']),
      unitPrice: null,
      discountAmount: null,
      allocatedExtraCost: null,
      lineTotal: null,
      unitCost: toNumericString(r['unit_cost']),
      costSource: null,
      supplierSku: null,
      itemCondition: null,
      restockDecision: null,
      note: toNullableString(r['note']),
    };
  });

  return {
    returnType: null,
    detail: {
      docType: 'stock_adjustment',
      docId: String(h['id']),
      docNumber: String(h['document_number']),
      docDate: toIso(h['occurred_at']),
      postedAt: toNullableIso(h['posted_at']),
      status: toDocumentStatus(h['status']),
      source: toSource(h['source']),
      warehouse: h['warehouse_id']
        ? {
            id: String(h['warehouse_id']),
            code: String(h['warehouse_code']),
            name: String(h['warehouse_name']),
          }
        : null,
      counterparty: null,
      amounts: {
        subtotalAmount: null,
        discountAmount: null,
        extraCostsAmount: null,
        totalAmount: null,
        totalCost: null,
        grossMargin: null,
      },
      details: {
        channel: null,
        paymentMethodSummary: null,
        costCompleteness: null,
        externalFinancialStatus: null,
        externalReflectionStatus: null,
        returnType: null,
        reasonCode: null,
        reasonNote: toNullableString(h['reason']),
        adjustmentKind: toNullableString(h['adjustment_kind']),
        note: toNullableString(h['reason']),
        linkedDocument: null,
      },
      items,
      movements: stockData.movements,
      discrepancies: stockData.discrepancies,
      limitations: [],
      costVisible: true,
      movementsVisible: true,
      customerContactsVisible: true,
    },
  };
}
