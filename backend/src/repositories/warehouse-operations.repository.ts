import { type SQL, sql } from 'drizzle-orm';
import type {
  NegativeStockShortageItemDto,
  WarehouseAuditEntryDto,
  WarehouseDocStatus,
  WarehouseDocType,
  WarehouseDocumentDetailDto,
  WarehouseDocumentLineDto,
  WarehouseDocumentListItemDto,
  WarehouseDocumentsQuery,
  WarehouseFifoAllocationDto,
  WarehouseFifoLayerDto,
  WarehouseFifoOverviewDto,
  WarehouseLinkedMovementDto,
  WarehouseNegativeQueueItemDto,
  WarehouseOperationKind,
  WarehouseProductSearchItemDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../shared/warehouse-stage3c.ts';
import { db } from '../infrastructure/database/pool.ts';
import { escapeLikePattern } from './products.repository.ts';

const STORE_TIMEZONE = 'Europe/Samara';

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
  return new Date(0).toISOString();
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return null;
}

export function resolveOperationKind(
  docType: WarehouseDocType,
  adjustmentKind?: string | null,
): WarehouseOperationKind {
  switch (docType) {
    case 'purchase_receipt':
      return 'receipt';
    case 'stock_transfer':
      return 'transfer';
    case 'inventory_count':
      return 'inventory_count';
    case 'stock_adjustment':
      return adjustmentKind === 'write_off' ? 'write_off' : 'adjustment';
  }
}

/* -------------------------------------------------------------------------- */
/* Warehouses, Suppliers & Stockable Product Search                           */
/* -------------------------------------------------------------------------- */

export async function listWarehousesRepo(): Promise<WarehouseRecordDto[]> {
  const res = await db.execute<{
    id: string;
    code: string;
    name: string;
    address: string | null;
    is_default: boolean;
    is_active: boolean;
    source: string;
    is_pre_cutover_test: boolean;
    created_at: Date | string;
  }>(sql`
    SELECT
      id,
      code,
      name,
      address,
      is_default,
      is_active,
      source,
      is_pre_cutover_test,
      created_at
    FROM warehouses
    ORDER BY is_default DESC, is_active DESC, lower(name) ASC, id ASC
  `);

  return res.rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    address: r.address,
    isDefault: Boolean(r.is_default),
    isActive: Boolean(r.is_active),
    source: r.source as 'cloudshop' | 'erp',
    isPreCutoverTest: Boolean(r.is_pre_cutover_test),
    createdAt: toIso(r.created_at),
  }));
}

export async function listSuppliersRepo(q?: string): Promise<WarehouseSupplierOptionDto[]> {
  const like = q?.trim() ? `%${escapeLikePattern(q.trim())}%` : null;
  const whereSql = like
    ? sql`WHERE name ILIKE ${like} ESCAPE '\\' OR COALESCE(inn, '') ILIKE ${like} ESCAPE '\\'`
    : sql``;

  const res = await db.execute<{
    id: string;
    name: string;
    inn: string | null;
    is_active: boolean;
  }>(sql`
    SELECT id, name, inn, is_active
    FROM suppliers
    ${whereSql}
    ORDER BY is_active DESC, lower(name) ASC
    LIMIT 100
  `);

  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    inn: r.inn,
    isActive: Boolean(r.is_active),
  }));
}

export async function searchStockableProductsRepo(params: {
  warehouseId: string;
  q?: string;
  limit: number;
  costVisible: boolean;
}): Promise<WarehouseProductSearchItemDto[]> {
  const conditions: SQL[] = [
    sql`p.product_kind <> 'parent_template'`,
    sql`p.is_deleted_externally = FALSE`,
  ];

  if (params.q?.trim()) {
    const like = `%${escapeLikePattern(params.q.trim())}%`;
    conditions.push(sql`
      (
        p.name ILIKE ${like} ESCAPE '\\'
        OR p.sku ILIKE ${like} ESCAPE '\\'
        OR p.external_code ILIKE ${like} ESCAPE '\\'
        OR p.primary_barcode ILIKE ${like} ESCAPE '\\'
        OR EXISTS (
          SELECT 1
          FROM product_barcodes pb
          WHERE pb.product_id = p.id
            AND pb.barcode ILIKE ${like} ESCAPE '\\'
        )
      )
    `);
  }

  const whereClause = sql`WHERE ${sql.join(conditions, sql` AND `)}`;

  const res = await db.execute<{
    id: string;
    name: string;
    sku: string | null;
    primary_barcode: string | null;
    unit: string;
    product_kind: string;
    retail_price: string | null;
    purchase_price: string | null;
    physical_qty: string | null;
    ledger_qty: string | null;
    available_qty: string | null;
    external_sync_status: string | null;
  }>(sql`
    SELECT
      p.id,
      p.name,
      p.sku,
      p.primary_barcode,
      p.unit,
      p.product_kind,
      p.retail_price::text AS retail_price,
      p.last_purchase_price::text AS purchase_price,
      ib.physical_qty::text AS physical_qty,
      ib.ledger_qty::text AS ledger_qty,
      (ib.physical_qty - ib.reserved_qty - ib.pending_external_outflow_qty)::text AS available_qty,
      ib.external_sync_status
    FROM products p
    LEFT JOIN inventory_balances ib
      ON ib.product_id = p.id AND ib.warehouse_id = ${params.warehouseId}::uuid
    ${whereClause}
    ORDER BY
      (ib.external_sync_status = 'ok' AND ib.physical_qty > 0) DESC NULLS LAST,
      p.is_active DESC,
      lower(p.name) ASC
    LIMIT ${params.limit}
  `);

  return res.rows.map((r) => {
    const isUnknown = r.external_sync_status !== null && r.external_sync_status !== 'ok';
    return {
      id: r.id,
      name: r.name,
      sku: r.sku,
      barcode: r.primary_barcode,
      unit: r.unit,
      productKind: r.product_kind,
      retailPrice: r.retail_price,
      purchasePrice: params.costVisible ? r.purchase_price : null,
      costVisible: params.costVisible,
      currentLedgerQty: isUnknown ? null : r.ledger_qty,
      currentPhysicalQty: isUnknown ? null : r.physical_qty,
      currentAvailableQty: isUnknown ? null : r.available_qty,
      isStockUnknown: isUnknown,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* FIFO Overview Summary                                                      */
/* -------------------------------------------------------------------------- */

export async function getWarehouseFifoOverviewRepo(params: {
  warehouseId?: string;
  costVisible: boolean;
}): Promise<WarehouseFifoOverviewDto> {
  const whCondLayer = params.warehouseId
    ? sql`AND warehouse_id = ${params.warehouseId}::uuid`
    : sql``;
  const whCondQueue = params.warehouseId
    ? sql`AND warehouse_id = ${params.warehouseId}::uuid`
    : sql``;

  const [layersRes, queueRes] = await Promise.all([
    db.execute<{
      open_cnt: string;
      open_qty: string | null;
      open_val: string | null;
      unknown_cnt: string;
    }>(sql`
      SELECT
        count(*)::text AS open_cnt,
        COALESCE(sum(remaining_qty), 0)::text AS open_qty,
        sum(remaining_qty * unit_cost) FILTER (WHERE unit_cost IS NOT NULL)::numeric(14,2)::text AS open_val,
        count(*) FILTER (WHERE unit_cost IS NULL OR cost_source = 'unknown')::text AS unknown_cnt
      FROM inventory_cost_layers
      WHERE remaining_qty > 0
        AND is_voided = FALSE
        ${whCondLayer}
    `),
    db.execute<{
      open_cnt: string;
      open_qty: string | null;
    }>(sql`
      SELECT
        count(*)::text AS open_cnt,
        COALESCE(sum(shortage_qty - settled_qty), 0)::text AS open_qty
      FROM inventory_negative_stock_queue
      WHERE status IN ('open', 'partially_settled')
        ${whCondQueue}
    `),
  ]);

  const lr = layersRes.rows[0];
  const qr = queueRes.rows[0];

  return {
    costVisible: params.costVisible,
    openLayersCount: toInt(lr?.open_cnt),
    openLayersQty: lr?.open_qty ?? '0.000',
    openLayersTotalValue: params.costVisible ? (lr?.open_val ?? null) : null,
    unknownCostLayersCount: toInt(lr?.unknown_cnt),
    openNegativeQueueCount: toInt(qr?.open_cnt),
    openNegativeQueueQty: qr?.open_qty ?? '0.000',
  };
}

/* -------------------------------------------------------------------------- */
/* Unified Warehouse Documents Registry                                       */
/* -------------------------------------------------------------------------- */

export async function listWarehouseDocumentsRepo(
  query: WarehouseDocumentsQuery,
  options: {
    allowedDocTypes: WarehouseDocType[];
    costVisible: boolean;
  },
): Promise<{ items: WarehouseDocumentListItemDto[]; total: number }> {
  if (options.allowedDocTypes.length === 0) {
    return { items: [], total: 0 };
  }

  const conditions: SQL[] = [
    sql`d.doc_type IN (${sql.join(
      options.allowedDocTypes.map((dt) => sql`${dt}`),
      sql`, `,
    )})`,
  ];

  if (query.docType) {
    conditions.push(sql`d.doc_type = ${query.docType}`);
  }
  if (query.operationKind) {
    conditions.push(sql`d.operation_kind = ${query.operationKind}`);
  }
  if (query.status) {
    conditions.push(sql`d.status = ${query.status}`);
  }
  if (query.warehouseId) {
    conditions.push(
      sql`(d.warehouse_id = ${query.warehouseId}::uuid OR d.to_warehouse_id = ${query.warehouseId}::uuid)`,
    );
  }
  if (query.source) {
    conditions.push(sql`d.source = ${query.source}`);
  }
  if (query.dateFrom) {
    conditions.push(
      sql`d.doc_date >= ((${query.dateFrom}::date)::timestamp AT TIME ZONE ${STORE_TIMEZONE})`,
    );
  }
  if (query.dateTo) {
    conditions.push(
      sql`d.doc_date < (((${query.dateTo}::date + INTERVAL '1 day'))::timestamp AT TIME ZONE ${STORE_TIMEZONE})`,
    );
  }
  if (query.search?.trim()) {
    const like = `%${escapeLikePattern(query.search.trim())}%`;
    conditions.push(sql`
      (
        d.document_number ILIKE ${like} ESCAPE '\\'
        OR COALESCE(d.reason, '') ILIKE ${like} ESCAPE '\\'
        OR COALESCE(d.supplier_name, '') ILIKE ${like} ESCAPE '\\'
        OR d.warehouse_name ILIKE ${like} ESCAPE '\\'
        OR COALESCE(d.to_warehouse_name, '') ILIKE ${like} ESCAPE '\\'
      )
    `);
  }

  const whereClause = sql`WHERE ${sql.join(conditions, sql` AND `)}`;
  const offset = (query.page - 1) * query.limit;

  const baseCte = sql`
    WITH warehouse_docs AS (
      SELECT
        'purchase_receipt'::text AS doc_type,
        'receipt'::text AS operation_kind,
        pr.id,
        pr.receipt_number AS document_number,
        pr.status,
        pr.received_at AS doc_date,
        pr.warehouse_id,
        w.name AS warehouse_name,
        NULL::uuid AS to_warehouse_id,
        NULL::text AS to_warehouse_name,
        pr.supplier_id,
        sup.name AS supplier_name,
        NULL::text AS adjustment_kind,
        COALESCE(pr.reason, pr.note) AS reason,
        (SELECT count(*)::int FROM purchase_receipt_items pri WHERE pri.receipt_id = pr.id) AS items_count,
        COALESCE((SELECT sum(pri.qty) FROM purchase_receipt_items pri WHERE pri.receipt_id = pr.id), 0)::text AS total_qty_abs,
        pr.total_amount::text AS total_amount,
        pr.source,
        pr.is_pre_cutover_test,
        FALSE AS negative_stock_confirmed,
        u.full_name AS created_by_name,
        pr.posted_at,
        pr.cancelled_at
      FROM purchase_receipts pr
      INNER JOIN warehouses w ON w.id = pr.warehouse_id
      LEFT JOIN suppliers sup ON sup.id = pr.supplier_id
      LEFT JOIN users u ON u.id = pr.created_by_user_id

      UNION ALL

      SELECT
        'stock_adjustment'::text AS doc_type,
        CASE WHEN sa.adjustment_kind = 'write_off' THEN 'write_off'::text ELSE 'adjustment'::text END AS operation_kind,
        sa.id,
        sa.document_number,
        sa.status,
        sa.occurred_at AS doc_date,
        sa.warehouse_id,
        w.name AS warehouse_name,
        NULL::uuid AS to_warehouse_id,
        NULL::text AS to_warehouse_name,
        NULL::uuid AS supplier_id,
        NULL::text AS supplier_name,
        sa.adjustment_kind,
        sa.reason,
        (SELECT count(*)::int FROM stock_adjustment_items sai WHERE sai.adjustment_id = sa.id) AS items_count,
        COALESCE((SELECT sum(abs(sai.qty_delta)) FROM stock_adjustment_items sai WHERE sai.adjustment_id = sa.id), 0)::text AS total_qty_abs,
        (SELECT sum(sai.total_cost)::numeric(14,2)::text FROM stock_adjustment_items sai WHERE sai.adjustment_id = sa.id AND sai.total_cost IS NOT NULL) AS total_amount,
        sa.source,
        sa.is_pre_cutover_test,
        sa.negative_stock_confirmed,
        u.full_name AS created_by_name,
        sa.posted_at,
        sa.cancelled_at
      FROM stock_adjustments sa
      INNER JOIN warehouses w ON w.id = sa.warehouse_id
      LEFT JOIN users u ON u.id = sa.created_by_user_id

      UNION ALL

      SELECT
        'stock_transfer'::text AS doc_type,
        'transfer'::text AS operation_kind,
        st.id,
        st.document_number,
        st.status,
        st.transferred_at AS doc_date,
        st.from_warehouse_id AS warehouse_id,
        wf.name AS warehouse_name,
        st.to_warehouse_id,
        wt.name AS to_warehouse_name,
        NULL::uuid AS supplier_id,
        NULL::text AS supplier_name,
        NULL::text AS adjustment_kind,
        st.reason,
        (SELECT count(*)::int FROM stock_transfer_items sti WHERE sti.transfer_id = st.id) AS items_count,
        COALESCE((SELECT sum(sti.qty) FROM stock_transfer_items sti WHERE sti.transfer_id = st.id), 0)::text AS total_qty_abs,
        st.total_cost::text AS total_amount,
        st.source,
        st.is_pre_cutover_test,
        st.negative_stock_confirmed,
        u.full_name AS created_by_name,
        st.posted_at,
        st.cancelled_at
      FROM stock_transfers st
      INNER JOIN warehouses wf ON wf.id = st.from_warehouse_id
      INNER JOIN warehouses wt ON wt.id = st.to_warehouse_id
      LEFT JOIN users u ON u.id = st.created_by_user_id

      UNION ALL

      SELECT
        'inventory_count'::text AS doc_type,
        'inventory_count'::text AS operation_kind,
        ic.id,
        ic.document_number,
        ic.status,
        ic.counted_at AS doc_date,
        ic.warehouse_id,
        w.name AS warehouse_name,
        NULL::uuid AS to_warehouse_id,
        NULL::text AS to_warehouse_name,
        NULL::uuid AS supplier_id,
        NULL::text AS supplier_name,
        NULL::text AS adjustment_kind,
        ic.reason,
        (SELECT count(*)::int FROM inventory_count_items ici WHERE ici.count_id = ic.id) AS items_count,
        COALESCE((SELECT sum(abs(COALESCE(ici.diff_qty, 0))) FROM inventory_count_items ici WHERE ici.count_id = ic.id), 0)::text AS total_qty_abs,
        (SELECT sum(ici.total_cost)::numeric(14,2)::text FROM inventory_count_items ici WHERE ici.count_id = ic.id AND ici.total_cost IS NOT NULL) AS total_amount,
        ic.source,
        ic.is_pre_cutover_test,
        ic.negative_stock_confirmed,
        u.full_name AS created_by_name,
        ic.posted_at,
        ic.cancelled_at
      FROM inventory_counts ic
      INNER JOIN warehouses w ON w.id = ic.warehouse_id
      LEFT JOIN users u ON u.id = ic.created_by_user_id
    )
  `;

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: string }>(sql`
      ${baseCte}
      SELECT count(*)::text AS total
      FROM warehouse_docs d
      ${whereClause}
    `),
    db.execute<{
      doc_type: string;
      operation_kind: string;
      id: string;
      document_number: string;
      status: string;
      doc_date: Date | string;
      warehouse_id: string;
      warehouse_name: string;
      to_warehouse_id: string | null;
      to_warehouse_name: string | null;
      supplier_id: string | null;
      supplier_name: string | null;
      adjustment_kind: string | null;
      reason: string | null;
      items_count: number;
      total_qty_abs: string;
      total_amount: string | null;
      source: string;
      is_pre_cutover_test: boolean;
      negative_stock_confirmed: boolean;
      created_by_name: string | null;
      posted_at: Date | string | null;
      cancelled_at: Date | string | null;
    }>(sql`
      ${baseCte}
      SELECT d.*
      FROM warehouse_docs d
      ${whereClause}
      ORDER BY d.doc_date DESC, d.id DESC
      LIMIT ${query.limit}
      OFFSET ${offset}
    `),
  ]);

  const items: WarehouseDocumentListItemDto[] = rowsRes.rows.map((r) => ({
    docType: r.doc_type as WarehouseDocType,
    operationKind: r.operation_kind as WarehouseOperationKind,
    id: r.id,
    documentNumber: r.document_number,
    status: r.status as WarehouseDocStatus,
    docDate: toIso(r.doc_date),
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    toWarehouseId: r.to_warehouse_id,
    toWarehouseName: r.to_warehouse_name,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    adjustmentKind: r.adjustment_kind,
    reason: r.reason,
    itemsCount: toInt(r.items_count),
    totalQtyAbs: r.total_qty_abs,
    totalAmount: options.costVisible ? r.total_amount : null,
    costVisible: options.costVisible,
    source: r.source as 'cloudshop' | 'erp',
    isPreCutoverTest: Boolean(r.is_pre_cutover_test),
    negativeStockConfirmed: Boolean(r.negative_stock_confirmed),
    createdByName: r.created_by_name,
    postedAt: toIsoOrNull(r.posted_at),
    cancelledAt: toIsoOrNull(r.cancelled_at),
  }));

  return {
    items,
    total: toInt(countRes.rows[0]?.total),
  };
}

/* -------------------------------------------------------------------------- */
/* Full Warehouse Document Detail Card                                        */
/* -------------------------------------------------------------------------- */

export async function getWarehouseDocumentDetailRepo(
  docType: WarehouseDocType,
  documentId: string,
  options: { costVisible: boolean },
): Promise<WarehouseDocumentDetailDto | null> {
  const costVisible = options.costVisible;

  type DetailHeaderRow = {
    id: string;
    document_number: string;
    status: string;
    doc_date: Date | string;
    warehouse_id: string;
    warehouse_name: string;
    to_warehouse_id: string | null;
    to_warehouse_name: string | null;
    supplier_id: string | null;
    supplier_name: string | null;
    adjustment_kind: string | null;
    currency: string | null;
    extra_costs_amount: string | null;
    total_amount: string | null;
    cost_completeness: string | null;
    reason: string | null;
    external_reference: string | null;
    note: string | null;
    source: string;
    is_pre_cutover_test: boolean;
    negative_stock_confirmed: boolean;
    negative_stock_confirmed_at: Date | string | null;
    negative_stock_confirmed_by_name: string | null;
    copied_from_id: string | null;
    created_at: Date | string;
    created_by_name: string | null;
    posted_at: Date | string | null;
    posted_by_name: string | null;
    cancelled_at: Date | string | null;
    cancelled_by_name: string | null;
    cancel_reason: string | null;
  };

  let header: DetailHeaderRow | null = null;

  let items: WarehouseDocumentLineDto[] = [];

  if (docType === 'purchase_receipt') {
    const hRes = await db.execute<DetailHeaderRow>(sql`
      SELECT
        pr.id,
        pr.receipt_number AS document_number,
        pr.status,
        pr.received_at AS doc_date,
        pr.warehouse_id,
        w.name AS warehouse_name,
        NULL::uuid AS to_warehouse_id,
        NULL::text AS to_warehouse_name,
        pr.supplier_id,
        sup.name AS supplier_name,
        NULL::text AS adjustment_kind,
        pr.currency::text AS currency,
        pr.extra_costs_amount::text AS extra_costs_amount,
        pr.total_amount::text AS total_amount,
        NULL::text AS cost_completeness,
        pr.reason,
        pr.external_reference,
        pr.note,
        pr.source,
        pr.is_pre_cutover_test,
        FALSE AS negative_stock_confirmed,
        NULL::timestamptz AS negative_stock_confirmed_at,
        NULL::text AS negative_stock_confirmed_by_name,
        pr.copied_from_id,
        pr.created_at,
        uc.full_name AS created_by_name,
        pr.posted_at,
        up.full_name AS posted_by_name,
        pr.cancelled_at,
        ux.full_name AS cancelled_by_name,
        pr.cancel_reason
      FROM purchase_receipts pr
      INNER JOIN warehouses w ON w.id = pr.warehouse_id
      LEFT JOIN suppliers sup ON sup.id = pr.supplier_id
      LEFT JOIN users uc ON uc.id = pr.created_by_user_id
      LEFT JOIN users up ON up.id = pr.posted_by_user_id
      LEFT JOIN users ux ON ux.id = pr.cancelled_by_user_id
      WHERE pr.id = ${documentId}::uuid
      LIMIT 1
    `);
    header = hRes.rows[0] ?? null;
    if (!header) return null;

    const iRes = await db.execute<{
      id: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      primary_barcode: string | null;
      unit: string;
      qty: string;
      unit_price: string | null;
      allocated_extra_cost: string;
      line_total: string | null;
      cost_source: string;
      supplier_sku: string | null;
      note: string | null;
      ledger_qty: string | null;
      external_sync_status: string | null;
    }>(sql`
      SELECT
        pri.id,
        pri.product_id,
        p.name AS product_name,
        p.sku,
        p.primary_barcode,
        p.unit,
        pri.qty::text AS qty,
        pri.unit_price::text AS unit_price,
        pri.allocated_extra_cost::text AS allocated_extra_cost,
        pri.line_total::text AS line_total,
        pri.cost_source,
        pri.supplier_sku,
        pri.note,
        ib.ledger_qty::text AS ledger_qty,
        ib.external_sync_status
      FROM purchase_receipt_items pri
      INNER JOIN products p ON p.id = pri.product_id
      LEFT JOIN inventory_balances ib
        ON ib.product_id = pri.product_id AND ib.warehouse_id = ${header.warehouse_id}::uuid
      WHERE pri.receipt_id = ${documentId}::uuid
      ORDER BY pri.id ASC
    `);
    items = iRes.rows.map((r) => {
      const isUnknown = r.external_sync_status !== null && r.external_sync_status !== 'ok';
      return {
        id: r.id,
        productId: r.product_id,
        productName: r.product_name,
        sku: r.sku,
        barcode: r.primary_barcode,
        unit: r.unit,
        qty: r.qty,
        qtyDelta: r.qty,
        expectedQty: null,
        expectedIsUnknown: false,
        countedQty: null,
        diffQty: null,
        targetQty: null,
        currentLedgerQty: isUnknown ? null : r.ledger_qty,
        currentStockUnknown: isUnknown,
        unitCost: costVisible ? r.unit_price : null,
        allocatedExtraCost: costVisible ? r.allocated_extra_cost : null,
        totalCost: costVisible ? r.line_total : null,
        costSource: r.cost_source,
        costCompleteness: r.cost_source === 'unknown' ? 'missing' : 'full',
        supplierSku: r.supplier_sku,
        note: r.note,
      };
    });
  } else if (docType === 'stock_adjustment') {
    const hRes = await db.execute<DetailHeaderRow>(sql`
      SELECT
        sa.id,
        sa.document_number,
        sa.status,
        sa.occurred_at AS doc_date,
        sa.warehouse_id,
        w.name AS warehouse_name,
        NULL::uuid AS to_warehouse_id,
        NULL::text AS to_warehouse_name,
        NULL::uuid AS supplier_id,
        NULL::text AS supplier_name,
        sa.adjustment_kind,
        'RUB'::text AS currency,
        NULL::text AS extra_costs_amount,
        (SELECT sum(sai.total_cost)::numeric(14,2)::text FROM stock_adjustment_items sai WHERE sai.adjustment_id = sa.id AND sai.total_cost IS NOT NULL) AS total_amount,
        NULL::text AS cost_completeness,
        sa.reason,
        NULL::text AS external_reference,
        sa.note,
        sa.source,
        sa.is_pre_cutover_test,
        sa.negative_stock_confirmed,
        sa.negative_stock_confirmed_at,
        un.full_name AS negative_stock_confirmed_by_name,
        sa.copied_from_id,
        sa.created_at,
        uc.full_name AS created_by_name,
        sa.posted_at,
        up.full_name AS posted_by_name,
        sa.cancelled_at,
        ux.full_name AS cancelled_by_name,
        sa.cancel_reason
      FROM stock_adjustments sa
      INNER JOIN warehouses w ON w.id = sa.warehouse_id
      LEFT JOIN users uc ON uc.id = sa.created_by_user_id
      LEFT JOIN users up ON up.id = sa.posted_by_user_id
      LEFT JOIN users ux ON ux.id = sa.cancelled_by_user_id
      LEFT JOIN users un ON un.id = sa.negative_stock_confirmed_by_user_id
      WHERE sa.id = ${documentId}::uuid
      LIMIT 1
    `);
    header = hRes.rows[0] ?? null;
    if (!header) return null;

    const iRes = await db.execute<{
      id: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      primary_barcode: string | null;
      unit: string;
      qty_delta: string;
      expected_qty: string | null;
      target_qty: string | null;
      unit_cost: string | null;
      cost_source: string;
      total_cost: string | null;
      note: string | null;
      ledger_qty: string | null;
      external_sync_status: string | null;
    }>(sql`
      SELECT
        sai.id,
        sai.product_id,
        p.name AS product_name,
        p.sku,
        p.primary_barcode,
        p.unit,
        sai.qty_delta::text AS qty_delta,
        sai.expected_qty::text AS expected_qty,
        sai.target_qty::text AS target_qty,
        sai.unit_cost::text AS unit_cost,
        sai.cost_source,
        sai.total_cost::text AS total_cost,
        sai.note,
        ib.ledger_qty::text AS ledger_qty,
        ib.external_sync_status
      FROM stock_adjustment_items sai
      INNER JOIN products p ON p.id = sai.product_id
      LEFT JOIN inventory_balances ib
        ON ib.product_id = sai.product_id AND ib.warehouse_id = ${header.warehouse_id}::uuid
      WHERE sai.adjustment_id = ${documentId}::uuid
      ORDER BY sai.id ASC
    `);
    items = iRes.rows.map((r) => {
      const isUnknown = r.external_sync_status !== null && r.external_sync_status !== 'ok';
      return {
        id: r.id,
        productId: r.product_id,
        productName: r.product_name,
        sku: r.sku,
        barcode: r.primary_barcode,
        unit: r.unit,
        qty: String(Math.abs(Number(r.qty_delta))),
        qtyDelta: r.qty_delta,
        expectedQty: r.expected_qty,
        expectedIsUnknown: false,
        countedQty: null,
        diffQty: r.qty_delta,
        targetQty: r.target_qty,
        currentLedgerQty: isUnknown ? null : r.ledger_qty,
        currentStockUnknown: isUnknown,
        unitCost: costVisible ? r.unit_cost : null,
        allocatedExtraCost: null,
        totalCost: costVisible ? r.total_cost : null,
        costSource: r.cost_source,
        costCompleteness: r.unit_cost !== null ? 'full' : 'missing',
        supplierSku: null,
        note: r.note,
      };
    });
  } else if (docType === 'stock_transfer') {
    const hRes = await db.execute<DetailHeaderRow>(sql`
      SELECT
        st.id,
        st.document_number,
        st.status,
        st.transferred_at AS doc_date,
        st.from_warehouse_id AS warehouse_id,
        wf.name AS warehouse_name,
        st.to_warehouse_id,
        wt.name AS to_warehouse_name,
        NULL::uuid AS supplier_id,
        NULL::text AS supplier_name,
        NULL::text AS adjustment_kind,
        'RUB'::text AS currency,
        NULL::text AS extra_costs_amount,
        st.total_cost::text AS total_amount,
        st.cost_completeness,
        st.reason,
        NULL::text AS external_reference,
        st.note,
        st.source,
        st.is_pre_cutover_test,
        st.negative_stock_confirmed,
        st.negative_stock_confirmed_at,
        un.full_name AS negative_stock_confirmed_by_name,
        st.copied_from_id,
        st.created_at,
        uc.full_name AS created_by_name,
        st.posted_at,
        up.full_name AS posted_by_name,
        st.cancelled_at,
        ux.full_name AS cancelled_by_name,
        st.cancel_reason
      FROM stock_transfers st
      INNER JOIN warehouses wf ON wf.id = st.from_warehouse_id
      INNER JOIN warehouses wt ON wt.id = st.to_warehouse_id
      LEFT JOIN users uc ON uc.id = st.created_by_user_id
      LEFT JOIN users up ON up.id = st.posted_by_user_id
      LEFT JOIN users ux ON ux.id = st.cancelled_by_user_id
      LEFT JOIN users un ON un.id = st.negative_stock_confirmed_by_user_id
      WHERE st.id = ${documentId}::uuid
      LIMIT 1
    `);
    header = hRes.rows[0] ?? null;
    if (!header) return null;

    const iRes = await db.execute<{
      id: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      primary_barcode: string | null;
      unit: string;
      qty: string;
      unit_cost: string | null;
      total_cost: string | null;
      cost_completeness: string;
      note: string | null;
      ledger_qty: string | null;
      external_sync_status: string | null;
    }>(sql`
      SELECT
        sti.id,
        sti.product_id,
        p.name AS product_name,
        p.sku,
        p.primary_barcode,
        p.unit,
        sti.qty::text AS qty,
        sti.unit_cost::text AS unit_cost,
        sti.total_cost::text AS total_cost,
        sti.cost_completeness,
        sti.note,
        ib.ledger_qty::text AS ledger_qty,
        ib.external_sync_status
      FROM stock_transfer_items sti
      INNER JOIN products p ON p.id = sti.product_id
      LEFT JOIN inventory_balances ib
        ON ib.product_id = sti.product_id AND ib.warehouse_id = ${header.warehouse_id}::uuid
      WHERE sti.transfer_id = ${documentId}::uuid
      ORDER BY sti.id ASC
    `);
    items = iRes.rows.map((r) => {
      const isUnknown = r.external_sync_status !== null && r.external_sync_status !== 'ok';
      return {
        id: r.id,
        productId: r.product_id,
        productName: r.product_name,
        sku: r.sku,
        barcode: r.primary_barcode,
        unit: r.unit,
        qty: r.qty,
        qtyDelta: null,
        expectedQty: null,
        expectedIsUnknown: false,
        countedQty: null,
        diffQty: null,
        targetQty: null,
        currentLedgerQty: isUnknown ? null : r.ledger_qty,
        currentStockUnknown: isUnknown,
        unitCost: costVisible ? r.unit_cost : null,
        allocatedExtraCost: null,
        totalCost: costVisible ? r.total_cost : null,
        costSource: r.unit_cost !== null ? 'erp_calculated' : 'unknown',
        costCompleteness: r.cost_completeness,
        supplierSku: null,
        note: r.note,
      };
    });
  } else {
    const hRes = await db.execute<DetailHeaderRow>(sql`
      SELECT
        ic.id,
        ic.document_number,
        ic.status,
        ic.counted_at AS doc_date,
        ic.warehouse_id,
        w.name AS warehouse_name,
        NULL::uuid AS to_warehouse_id,
        NULL::text AS to_warehouse_name,
        NULL::uuid AS supplier_id,
        NULL::text AS supplier_name,
        NULL::text AS adjustment_kind,
        'RUB'::text AS currency,
        NULL::text AS extra_costs_amount,
        (SELECT sum(ici.total_cost)::numeric(14,2)::text FROM inventory_count_items ici WHERE ici.count_id = ic.id AND ici.total_cost IS NOT NULL) AS total_amount,
        NULL::text AS cost_completeness,
        ic.reason,
        NULL::text AS external_reference,
        ic.note,
        ic.source,
        ic.is_pre_cutover_test,
        ic.negative_stock_confirmed,
        ic.negative_stock_confirmed_at,
        un.full_name AS negative_stock_confirmed_by_name,
        ic.copied_from_id,
        ic.created_at,
        uc.full_name AS created_by_name,
        ic.posted_at,
        up.full_name AS posted_by_name,
        ic.cancelled_at,
        ux.full_name AS cancelled_by_name,
        ic.cancel_reason
      FROM inventory_counts ic
      INNER JOIN warehouses w ON w.id = ic.warehouse_id
      LEFT JOIN users uc ON uc.id = ic.created_by_user_id
      LEFT JOIN users up ON up.id = ic.posted_by_user_id
      LEFT JOIN users ux ON ux.id = ic.cancelled_by_user_id
      LEFT JOIN users un ON un.id = ic.negative_stock_confirmed_by_user_id
      WHERE ic.id = ${documentId}::uuid
      LIMIT 1
    `);
    header = hRes.rows[0] ?? null;
    if (!header) return null;

    const iRes = await db.execute<{
      id: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      primary_barcode: string | null;
      unit: string;
      expected_qty: string | null;
      expected_is_unknown: boolean;
      counted_qty: string | null;
      diff_qty: string | null;
      unit_cost: string | null;
      cost_source: string;
      total_cost: string | null;
      note: string | null;
      ledger_qty: string | null;
      external_sync_status: string | null;
    }>(sql`
      SELECT
        ici.id,
        ici.product_id,
        p.name AS product_name,
        p.sku,
        p.primary_barcode,
        p.unit,
        ici.expected_qty::text AS expected_qty,
        ici.expected_is_unknown,
        ici.counted_qty::text AS counted_qty,
        ici.diff_qty::text AS diff_qty,
        ici.unit_cost::text AS unit_cost,
        ici.cost_source,
        ici.total_cost::text AS total_cost,
        ici.note,
        ib.ledger_qty::text AS ledger_qty,
        ib.external_sync_status
      FROM inventory_count_items ici
      INNER JOIN products p ON p.id = ici.product_id
      LEFT JOIN inventory_balances ib
        ON ib.product_id = ici.product_id AND ib.warehouse_id = ${header.warehouse_id}::uuid
      WHERE ici.count_id = ${documentId}::uuid
      ORDER BY lower(p.name) ASC, ici.id ASC
    `);
    items = iRes.rows.map((r) => {
      const isUnknown = r.external_sync_status !== null && r.external_sync_status !== 'ok';
      return {
        id: r.id,
        productId: r.product_id,
        productName: r.product_name,
        sku: r.sku,
        barcode: r.primary_barcode,
        unit: r.unit,
        qty: r.counted_qty,
        qtyDelta: r.diff_qty,
        expectedQty: r.expected_is_unknown ? null : r.expected_qty,
        expectedIsUnknown: Boolean(r.expected_is_unknown),
        countedQty: r.counted_qty,
        diffQty: r.diff_qty,
        targetQty: r.counted_qty,
        currentLedgerQty: isUnknown ? null : r.ledger_qty,
        currentStockUnknown: isUnknown,
        unitCost: costVisible ? r.unit_cost : null,
        allocatedExtraCost: null,
        totalCost: costVisible ? r.total_cost : null,
        costSource: r.cost_source,
        costCompleteness: r.unit_cost !== null ? 'full' : 'missing',
        supplierSku: null,
        note: r.note,
      };
    });
  }

  // Fetch linked movements, FIFO layers, FIFO allocations, BR-022 queue, and audit logs in parallel
  const [movementsRes, layersRes, allocsRes, negQueueRes, auditRes] = await Promise.all([
    db.execute<{
      id: string;
      occurred_at: Date | string;
      warehouse_id: string;
      warehouse_name: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      movement_type: string;
      qty_delta: string;
      unit_cost: string | null;
      cost_source: string;
      is_reversal: boolean;
      reversal_of_movement_id: string | null;
    }>(sql`
      SELECT
        sm.id,
        sm.occurred_at,
        sm.warehouse_id,
        w.name AS warehouse_name,
        sm.product_id,
        p.name AS product_name,
        p.sku,
        sm.movement_type,
        sm.qty_delta::text AS qty_delta,
        sm.unit_cost::text AS unit_cost,
        sm.cost_source,
        sm.is_reversal,
        sm.reversal_of_movement_id
      FROM stock_movements sm
      INNER JOIN warehouses w ON w.id = sm.warehouse_id
      INNER JOIN products p ON p.id = sm.product_id
      WHERE sm.document_type = ${docType}
        AND sm.document_id = ${documentId}::uuid
      ORDER BY sm.occurred_at ASC, sm.created_at ASC, sm.id ASC
    `),
    db.execute<{
      id: string;
      warehouse_id: string;
      warehouse_name: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      source_movement_id: string;
      layer_kind: string;
      received_at: Date | string;
      original_qty: string;
      remaining_qty: string;
      unit_cost: string | null;
      cost_source: string;
      source_cost_layer_id: string | null;
      is_closed: boolean;
      is_voided: boolean;
    }>(sql`
      SELECT
        cl.id,
        cl.warehouse_id,
        w.name AS warehouse_name,
        cl.product_id,
        p.name AS product_name,
        p.sku,
        cl.source_movement_id,
        cl.layer_kind,
        cl.received_at,
        cl.original_qty::text AS original_qty,
        cl.remaining_qty::text AS remaining_qty,
        cl.unit_cost::text AS unit_cost,
        cl.cost_source,
        cl.source_cost_layer_id,
        cl.is_closed,
        cl.is_voided
      FROM inventory_cost_layers cl
      INNER JOIN warehouses w ON w.id = cl.warehouse_id
      INNER JOIN products p ON p.id = cl.product_id
      WHERE cl.document_type = ${docType}
        AND cl.document_id = ${documentId}::uuid
      ORDER BY cl.received_at ASC, cl.created_at ASC
    `),
    db.execute<{
      id: string;
      cost_layer_id: string;
      outflow_movement_id: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      allocated_qty: string;
      unit_cost: string | null;
      total_cost: string | null;
      is_reversed: boolean;
      created_at: Date | string;
    }>(sql`
      SELECT
        ca.id,
        ca.cost_layer_id,
        ca.outflow_movement_id,
        ca.product_id,
        p.name AS product_name,
        p.sku,
        ca.allocated_qty::text AS allocated_qty,
        ca.unit_cost::text AS unit_cost,
        ca.total_cost::text AS total_cost,
        ca.is_reversed,
        ca.created_at
      FROM inventory_cost_allocations ca
      INNER JOIN stock_movements sm ON sm.id = ca.outflow_movement_id
      INNER JOIN products p ON p.id = ca.product_id
      WHERE sm.document_type = ${docType}
        AND sm.document_id = ${documentId}::uuid
      ORDER BY ca.created_at ASC, ca.id ASC
    `),
    db.execute<{
      id: string;
      warehouse_id: string;
      warehouse_name: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      outflow_movement_id: string;
      shortage_qty: string;
      settled_qty: string;
      status: string;
      occurred_at: Date | string;
      settled_at: Date | string | null;
      cancelled_at: Date | string | null;
    }>(sql`
      SELECT
        q.id,
        q.warehouse_id,
        w.name AS warehouse_name,
        q.product_id,
        p.name AS product_name,
        p.sku,
        q.outflow_movement_id,
        q.shortage_qty::text AS shortage_qty,
        q.settled_qty::text AS settled_qty,
        q.status,
        q.occurred_at,
        q.settled_at,
        q.cancelled_at
      FROM inventory_negative_stock_queue q
      INNER JOIN warehouses w ON w.id = q.warehouse_id
      INNER JOIN products p ON p.id = q.product_id
      WHERE q.document_type = ${docType}
        AND q.document_id = ${documentId}::uuid
      ORDER BY q.occurred_at ASC, q.created_at ASC
    `),
    db.execute<{
      id: string;
      created_at: Date | string;
      action: string;
      actor_user_id: string | null;
      actor_name: string | null;
      source: string;
      result: string;
      old_values: Record<string, unknown> | null;
      new_values: Record<string, unknown> | null;
    }>(sql`
      SELECT
        al.id,
        al.created_at,
        al.action,
        al.actor_user_id,
        u.full_name AS actor_name,
        al.source,
        al.result,
        al.old_values,
        al.new_values
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_user_id
      WHERE al.entity_type = ${docType}
        AND al.entity_id = ${documentId}::uuid
      ORDER BY al.created_at DESC, al.id DESC
      LIMIT 50
    `),
  ]);

  const movements: WarehouseLinkedMovementDto[] = movementsRes.rows.map((r) => ({
    id: r.id,
    occurredAt: toIso(r.occurred_at),
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    productId: r.product_id,
    productName: r.product_name,
    sku: r.sku,
    movementType: r.movement_type,
    qtyDelta: r.qty_delta,
    unitCost: costVisible ? r.unit_cost : null,
    costSource: r.cost_source,
    isReversal: Boolean(r.is_reversal),
    reversalOfMovementId: r.reversal_of_movement_id,
  }));

  const fifoLayers: WarehouseFifoLayerDto[] = layersRes.rows.map((r) => ({
    id: r.id,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    productId: r.product_id,
    productName: r.product_name,
    sku: r.sku,
    sourceMovementId: r.source_movement_id,
    layerKind: r.layer_kind,
    receivedAt: toIso(r.received_at),
    originalQty: r.original_qty,
    remainingQty: r.remaining_qty,
    unitCost: costVisible ? r.unit_cost : null,
    costSource: r.cost_source,
    sourceCostLayerId: r.source_cost_layer_id,
    isClosed: Boolean(r.is_closed),
    isVoided: Boolean(r.is_voided),
  }));

  const fifoAllocations: WarehouseFifoAllocationDto[] = allocsRes.rows.map((r) => ({
    id: r.id,
    costLayerId: r.cost_layer_id,
    outflowMovementId: r.outflow_movement_id,
    productId: r.product_id,
    productName: r.product_name,
    sku: r.sku,
    allocatedQty: r.allocated_qty,
    unitCost: costVisible ? r.unit_cost : null,
    totalCost: costVisible ? r.total_cost : null,
    isReversed: Boolean(r.is_reversed),
    createdAt: toIso(r.created_at),
  }));

  const negativeStockQueue: WarehouseNegativeQueueItemDto[] = negQueueRes.rows.map((r) => ({
    id: r.id,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    productId: r.product_id,
    productName: r.product_name,
    sku: r.sku,
    outflowMovementId: r.outflow_movement_id,
    shortageQty: r.shortage_qty,
    settledQty: r.settled_qty,
    status: r.status as WarehouseNegativeQueueItemDto['status'],
    occurredAt: toIso(r.occurred_at),
    settledAt: toIsoOrNull(r.settled_at),
    cancelledAt: toIsoOrNull(r.cancelled_at),
  }));

  const auditLogs: WarehouseAuditEntryDto[] = auditRes.rows.map((r) => ({
    id: r.id,
    createdAt: toIso(r.created_at),
    action: r.action,
    actorUserId: r.actor_user_id,
    actorName: r.actor_name,
    source: r.source,
    result: r.result,
    oldValues: r.old_values,
    newValues: r.new_values,
  }));

  // Compute live BR-022 negative-stock preview for draft/pending_review outflow documents
  const negativeStockPreview: NegativeStockShortageItemDto[] = [];
  if (header.status === 'draft' || header.status === 'pending_review') {
    const outflowByProduct = new Map<string, { item: WarehouseDocumentLineDto; outQty: number }>();
    for (const item of items) {
      let outQty = 0;
      if (docType === 'stock_adjustment' && item.qtyDelta && Number(item.qtyDelta) < 0) {
        outQty = Math.abs(Number(item.qtyDelta));
      } else if (docType === 'stock_transfer' && item.qty && Number(item.qty) > 0) {
        outQty = Number(item.qty);
      }
      if (outQty > 0) {
        const existing = outflowByProduct.get(item.productId);
        if (existing) {
          existing.outQty += outQty;
        } else {
          outflowByProduct.set(item.productId, { item, outQty });
        }
      }
    }
    for (const { item, outQty } of outflowByProduct.values()) {
      const currentNum = item.currentStockUnknown
        ? null
        : Number(item.currentLedgerQty ?? '0');
      const projected = (currentNum ?? 0) - outQty;
      if (item.currentStockUnknown || projected < 0) {
        negativeStockPreview.push({
          productId: item.productId,
          productName: item.productName,
          sku: item.sku,
          warehouseId: header.warehouse_id,
          warehouseName: header.warehouse_name,
          currentQty: item.currentStockUnknown ? null : (item.currentLedgerQty ?? '0.000'),
          isStockUnknown: item.currentStockUnknown,
          requestedOutflowQty: outQty.toFixed(3),
          projectedQty: projected.toFixed(3),
        });
      }
    }
  }

  return {
    docType,
    operationKind: resolveOperationKind(docType, header.adjustment_kind),
    id: header.id,
    documentNumber: header.document_number,
    status: header.status as WarehouseDocStatus,
    docDate: toIso(header.doc_date),
    warehouseId: header.warehouse_id,
    warehouseName: header.warehouse_name,
    toWarehouseId: header.to_warehouse_id,
    toWarehouseName: header.to_warehouse_name,
    supplierId: header.supplier_id,
    supplierName: header.supplier_name,
    adjustmentKind: header.adjustment_kind,
    currency: header.currency,
    extraCostsAmount: costVisible ? header.extra_costs_amount : null,
    totalAmount: costVisible ? header.total_amount : null,
    costCompleteness: header.cost_completeness,
    reason: header.reason,
    externalReference: header.external_reference,
    note: header.note,
    source: header.source as 'cloudshop' | 'erp',
    isPreCutoverTest: Boolean(header.is_pre_cutover_test),
    negativeStockConfirmed: Boolean(header.negative_stock_confirmed),
    negativeStockConfirmedAt: toIsoOrNull(header.negative_stock_confirmed_at),
    negativeStockConfirmedByName: header.negative_stock_confirmed_by_name,
    copiedFromId: header.copied_from_id,
    createdAt: toIso(header.created_at),
    createdByName: header.created_by_name,
    postedAt: toIsoOrNull(header.posted_at),
    postedByName: header.posted_by_name,
    cancelledAt: toIsoOrNull(header.cancelled_at),
    cancelledByName: header.cancelled_by_name,
    cancelReason: header.cancel_reason,
    costVisible,
    items,
    movements,
    fifoLayers,
    fifoAllocations,
    negativeStockQueue,
    auditLogs,
    negativeStockPreview,
  };
}
