import { type SQL, sql } from 'drizzle-orm';
import type {
  InventoryBalanceDetailResponse,
  InventoryBalanceListItem,
  InventoryBalanceSortBy,
  InventoryDiscrepancyItem,
  InventoryDiscrepancySeverity,
  InventoryDiscrepancySortBy,
  InventoryDiscrepancyStatus,
  InventoryDiscrepancyStream,
  InventoryMovementItem,
  InventoryMovementSortBy,
  InventorySnapshotSummary,
  InventoryStockStateFilter,
  InventorySummaryResponse,
  InventoryWarehouseOption,
  MovementDirectionFilter,
  SortDirection,
  StockMovementType,
} from '../../../shared/types.ts';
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

function resolveDirection(qtyDelta: string): 'in' | 'out' {
  return qtyDelta.trim().startsWith('-') ? 'out' : 'in';
}

/* -------------------------------------------------------------------------- */
/* Summary & Baseline Metadata                                                */
/* -------------------------------------------------------------------------- */

export async function getInventorySummaryData(): Promise<InventorySummaryResponse> {
  const [
    warehousesRes,
    totalsRes,
    movementsCountRes,
    movementTypesRes,
    discrepancySummaryRes,
    discrepancyCausesRes,
    snapshotsRes,
    snapshotWarehousesRes,
    reconcileRes,
  ] = await Promise.all([
    db.execute<{
      id: string;
      code: string;
      name: string;
      address: string | null;
      is_default: boolean;
      is_active: boolean;
      source: string;
      external_id: string | null;
      balances_count: string;
      physical_sum: string | null;
      ledger_sum: string | null;
      unknown_cnt: string;
      negative_cnt: string;
      mismatch_cnt: string;
    }>(sql`
      SELECT
        w.id,
        w.code,
        w.name,
        w.address,
        w.is_default,
        w.is_active,
        w.source,
        w.external_id,
        count(ib.id)::text AS balances_count,
        sum(ib.physical_qty) FILTER (WHERE ib.external_sync_status = 'ok')::text AS physical_sum,
        sum(ib.ledger_qty) FILTER (WHERE ib.external_sync_status = 'ok')::text AS ledger_sum,
        count(ib.id) FILTER (WHERE ib.external_sync_status <> 'ok')::text AS unknown_cnt,
        count(ib.id) FILTER (WHERE ib.external_sync_status = 'ok' AND ib.physical_qty < 0)::text AS negative_cnt,
        count(ib.id) FILTER (WHERE ib.external_sync_status = 'ok' AND ib.physical_qty <> ib.ledger_qty)::text AS mismatch_cnt
      FROM warehouses w
      LEFT JOIN inventory_balances ib ON ib.warehouse_id = w.id
      GROUP BY w.id, w.code, w.name, w.address, w.is_default, w.is_active, w.source, w.external_id
      ORDER BY w.is_default DESC, lower(w.name) ASC, w.id ASC
    `),
    db.execute<{
      total: string;
      in_stock: string;
      zero_stock: string;
      negative_stock: string;
      unknown_stock: string;
      mismatch_cnt: string;
      physical_sum: string | null;
      ledger_sum: string | null;
      reserved_sum: string | null;
      pending_sum: string | null;
    }>(sql`
      SELECT
        count(*)::text AS total,
        count(*) FILTER (WHERE external_sync_status = 'ok' AND physical_qty > 0)::text AS in_stock,
        count(*) FILTER (WHERE external_sync_status = 'ok' AND physical_qty = 0)::text AS zero_stock,
        count(*) FILTER (WHERE external_sync_status = 'ok' AND physical_qty < 0)::text AS negative_stock,
        count(*) FILTER (WHERE external_sync_status <> 'ok')::text AS unknown_stock,
        count(*) FILTER (WHERE external_sync_status = 'ok' AND physical_qty <> ledger_qty)::text AS mismatch_cnt,
        sum(physical_qty) FILTER (WHERE external_sync_status = 'ok')::text AS physical_sum,
        sum(ledger_qty) FILTER (WHERE external_sync_status = 'ok')::text AS ledger_sum,
        sum(reserved_qty)::text AS reserved_sum,
        sum(pending_external_outflow_qty)::text AS pending_sum
      FROM inventory_balances
    `),
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM stock_movements
    `),
    db.execute<{ movement_type: string; cnt: string }>(sql`
      SELECT movement_type, count(*)::text AS cnt
      FROM stock_movements
      GROUP BY movement_type
      ORDER BY count(*) DESC, movement_type ASC
    `),
    db.execute<{
      open_total: string;
      chain_gaps: string;
      balance_mismatches: string;
    }>(sql`
      SELECT
        count(*) FILTER (WHERE status IN ('open', 'in_review'))::text AS open_total,
        count(*) FILTER (
          WHERE status IN ('open', 'in_review') AND probable_cause = 'movement_chain_gap'
        )::text AS chain_gaps,
        count(*) FILTER (
          WHERE status IN ('open', 'in_review') AND probable_cause = 'physical_vs_ledger_mismatch'
        )::text AS balance_mismatches
      FROM inventory_discrepancies
    `),
    db.execute<{
      probable_cause: string;
      open_cnt: string;
      total_cnt: string;
    }>(sql`
      SELECT
        COALESCE(probable_cause, 'unspecified') AS probable_cause,
        count(*) FILTER (WHERE status IN ('open', 'in_review'))::text AS open_cnt,
        count(*)::text AS total_cnt
      FROM inventory_discrepancies
      GROUP BY COALESCE(probable_cause, 'unspecified')
      ORDER BY count(*) DESC, COALESCE(probable_cause, 'unspecified') ASC
    `),
    db.execute<{
      id: string;
      snapshot_type: string;
      status: string;
      source: string;
      started_at: Date | string;
      completed_at: Date | string | null;
      source_pagination_completed: boolean;
      is_complete: boolean;
      is_active_baseline: boolean;
      expected_items_count: number | null;
      processed_items_count: number;
      valid_items_count: number;
      unknown_stock_items_count: number;
      missing_items_count: number;
      error_items_count: number;
      note: string | null;
    }>(sql`
      SELECT
        id,
        snapshot_type,
        status,
        source,
        started_at,
        completed_at,
        source_pagination_completed,
        is_complete,
        is_active_baseline,
        expected_items_count,
        processed_items_count,
        valid_items_count,
        unknown_stock_items_count,
        missing_items_count,
        error_items_count,
        note
      FROM stock_snapshots
      ORDER BY is_active_baseline DESC, started_at DESC
      LIMIT 10
    `),
    db.execute<{ snapshot_id: string; warehouse_id: string; warehouse_name: string }>(sql`
      SELECT
        ssw.snapshot_id,
        w.id AS warehouse_id,
        w.name AS warehouse_name
      FROM stock_snapshot_warehouses ssw
      INNER JOIN warehouses w ON w.id = ssw.warehouse_id
      ORDER BY lower(w.name) ASC
    `),
    db.execute<{ finished_at: Date | string | null }>(sql`
      SELECT finished_at
      FROM background_jobs
      WHERE job_type = 'cloudshop.normalize.reconcile_ledger'
        AND status = 'completed'
      ORDER BY finished_at DESC NULLS LAST
      LIMIT 1
    `),
  ]);

  const warehousesBySnapshot = new Map<string, Array<{ id: string; name: string }>>();
  for (const row of snapshotWarehousesRes.rows) {
    const existing = warehousesBySnapshot.get(row.snapshot_id) ?? [];
    existing.push({ id: row.warehouse_id, name: row.warehouse_name });
    warehousesBySnapshot.set(row.snapshot_id, existing);
  }

  const snapshots: InventorySnapshotSummary[] = snapshotsRes.rows.map((row) => ({
    id: row.id,
    snapshotType: row.snapshot_type as InventorySnapshotSummary['snapshotType'],
    status: row.status as InventorySnapshotSummary['status'],
    source: row.source as InventorySnapshotSummary['source'],
    startedAt: toIso(row.started_at),
    completedAt: toIsoOrNull(row.completed_at),
    sourcePaginationCompleted: Boolean(row.source_pagination_completed),
    isComplete: Boolean(row.is_complete),
    isActiveBaseline: Boolean(row.is_active_baseline),
    expectedItemsCount: row.expected_items_count === null ? null : toInt(row.expected_items_count),
    processedItemsCount: toInt(row.processed_items_count),
    validItemsCount: toInt(row.valid_items_count),
    unknownStockItemsCount: toInt(row.unknown_stock_items_count),
    missingItemsCount: toInt(row.missing_items_count),
    errorItemsCount: toInt(row.error_items_count),
    note: row.note,
    warehouses: warehousesBySnapshot.get(row.id) ?? [],
  }));

  const activeBaseline = snapshots.find((s) => s.isActiveBaseline) ?? null;

  const warehouses: InventoryWarehouseOption[] = warehousesRes.rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address,
    isDefault: Boolean(row.is_default),
    isActive: Boolean(row.is_active),
    source: row.source,
    externalId: row.external_id,
    balancesCount: toInt(row.balances_count),
    physicalQtyTotal: row.physical_sum ?? null,
    ledgerQtyTotal: row.ledger_sum ?? null,
    unknownStockCount: toInt(row.unknown_cnt),
    negativeStockCount: toInt(row.negative_cnt),
    mismatchCount: toInt(row.mismatch_cnt),
  }));

  const totalsRow = totalsRes.rows[0];
  const discRow = discrepancySummaryRes.rows[0];

  return {
    warehouses,
    totals: {
      balancesCount: toInt(totalsRow?.total),
      inStockCount: toInt(totalsRow?.in_stock),
      zeroStockCount: toInt(totalsRow?.zero_stock),
      negativeStockCount: toInt(totalsRow?.negative_stock),
      unknownStockCount: toInt(totalsRow?.unknown_stock),
      mismatchCount: toInt(totalsRow?.mismatch_cnt),
      physicalQtyTotal: totalsRow?.physical_sum ?? null,
      ledgerQtyTotal: totalsRow?.ledger_sum ?? null,
      reservedQtyTotal: totalsRow?.reserved_sum ?? null,
      pendingExternalOutflowQtyTotal: totalsRow?.pending_sum ?? null,
      movementsCount: toInt(movementsCountRes.rows[0]?.total),
      openDiscrepanciesCount: toInt(discRow?.open_total),
      openChainGapsCount: toInt(discRow?.chain_gaps),
      openBalanceMismatchesCount: toInt(discRow?.balance_mismatches),
    },
    activeBaseline,
    snapshots,
    lastReconciliationAt: toIsoOrNull(reconcileRes.rows[0]?.finished_at),
    movementTypeCounts: movementTypesRes.rows.map((r) => ({
      movementType: r.movement_type as StockMovementType,
      count: toInt(r.cnt),
    })),
    discrepancyCauseCounts: discrepancyCausesRes.rows.map((r) => ({
      probableCause: r.probable_cause,
      openCount: toInt(r.open_cnt),
      totalCount: toInt(r.total_cnt),
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Inventory Balances List                                                    */
/* -------------------------------------------------------------------------- */

export interface ListInventoryBalancesRepoParams {
  q?: string;
  warehouseId?: string;
  productId?: string;
  stockState: InventoryStockStateFilter;
  onlyWithDiscrepancies: boolean;
  sortBy: InventoryBalanceSortBy;
  sortDir: SortDirection;
  page: number;
  pageSize: number;
}

export interface ListInventoryBalancesRepoResult {
  items: InventoryBalanceListItem[];
  total: number;
}

function buildBalancesOrderBySql(sortBy: InventoryBalanceSortBy, sortDir: SortDirection): SQL {
  const isDesc = sortDir === 'desc';
  switch (sortBy) {
    case 'physical_qty':
      return isDesc
        ? sql`(ib.external_sync_status <> 'ok') ASC, ib.physical_qty DESC, lower(p.name) ASC, ib.id ASC`
        : sql`(ib.external_sync_status <> 'ok') ASC, ib.physical_qty ASC, lower(p.name) ASC, ib.id ASC`;
    case 'ledger_qty':
      return isDesc
        ? sql`(ib.external_sync_status <> 'ok') ASC, ib.ledger_qty DESC, lower(p.name) ASC, ib.id ASC`
        : sql`(ib.external_sync_status <> 'ok') ASC, ib.ledger_qty ASC, lower(p.name) ASC, ib.id ASC`;
    case 'diff_qty':
      return isDesc
        ? sql`(ib.external_sync_status <> 'ok') ASC, abs(ib.physical_qty - ib.ledger_qty) DESC, lower(p.name) ASC, ib.id ASC`
        : sql`(ib.external_sync_status <> 'ok') ASC, abs(ib.physical_qty - ib.ledger_qty) ASC, lower(p.name) ASC, ib.id ASC`;
    case 'updated_at':
      return isDesc
        ? sql`ib.updated_at DESC, lower(p.name) ASC, ib.id ASC`
        : sql`ib.updated_at ASC, lower(p.name) ASC, ib.id ASC`;
    case 'name':
    default:
      return isDesc
        ? sql`lower(p.name) DESC, ib.id DESC`
        : sql`lower(p.name) ASC, ib.id ASC`;
  }
}

export async function listInventoryBalances(
  params: ListInventoryBalancesRepoParams,
): Promise<ListInventoryBalancesRepoResult> {
  const conditions: SQL[] = [];

  if (params.warehouseId) {
    conditions.push(sql`ib.warehouse_id = ${params.warehouseId}::uuid`);
  }

  if (params.productId) {
    conditions.push(sql`ib.product_id = ${params.productId}::uuid`);
  }

  switch (params.stockState) {
    case 'in_stock':
      conditions.push(sql`ib.external_sync_status = 'ok' AND ib.physical_qty > 0`);
      break;
    case 'zero':
      conditions.push(sql`ib.external_sync_status = 'ok' AND ib.physical_qty = 0`);
      break;
    case 'negative':
      conditions.push(sql`ib.external_sync_status = 'ok' AND ib.physical_qty < 0`);
      break;
    case 'unknown':
      conditions.push(sql`ib.external_sync_status <> 'ok'`);
      break;
    case 'mismatch':
      conditions.push(sql`ib.external_sync_status = 'ok' AND ib.physical_qty <> ib.ledger_qty`);
      break;
    case 'all':
    default:
      break;
  }

  if (params.onlyWithDiscrepancies) {
    conditions.push(sql`
      EXISTS (
        SELECT 1
        FROM inventory_discrepancies d
        WHERE d.product_id = ib.product_id
          AND d.warehouse_id = ib.warehouse_id
          AND d.status IN ('open', 'in_review')
      )
    `);
  }

  if (params.q) {
    const likePattern = `%${escapeLikePattern(params.q)}%`;
    conditions.push(sql`
      (
        p.name ILIKE ${likePattern} ESCAPE '\\'
        OR p.sku ILIKE ${likePattern} ESCAPE '\\'
        OR p.external_code ILIKE ${likePattern} ESCAPE '\\'
        OR p.plu_code ILIKE ${likePattern} ESCAPE '\\'
        OR p.primary_barcode ILIKE ${likePattern} ESCAPE '\\'
        OR EXISTS (
          SELECT 1
          FROM product_barcodes pb
          WHERE pb.product_id = p.id
            AND pb.barcode ILIKE ${likePattern} ESCAPE '\\'
        )
      )
    `);
  }

  const whereClause =
    conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;
  const orderByClause = buildBalancesOrderBySql(params.sortBy, params.sortDir);
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM inventory_balances ib
      INNER JOIN products p ON p.id = ib.product_id
      INNER JOIN warehouses w ON w.id = ib.warehouse_id
      ${whereClause}
    `),
    db.execute<{
      id: string;
      warehouse_id: string;
      warehouse_name: string;
      product_id: string;
      product_name: string;
      sku: string | null;
      external_code: string | null;
      primary_barcode: string | null;
      unit: string;
      product_is_active: boolean;
      product_is_deleted_externally: boolean;
      physical_qty: string;
      ledger_qty: string;
      diff_qty: string;
      reserved_qty: string;
      pending_external_outflow_qty: string;
      external_sync_status: string;
      external_sync_note: string | null;
      external_synced_at: Date | string | null;
      updated_at: Date | string;
    }>(sql`
      SELECT
        ib.id,
        ib.warehouse_id,
        w.name AS warehouse_name,
        ib.product_id,
        p.name AS product_name,
        p.sku,
        p.external_code,
        p.primary_barcode,
        p.unit,
        p.is_active AS product_is_active,
        p.is_deleted_externally AS product_is_deleted_externally,
        ib.physical_qty::text AS physical_qty,
        ib.ledger_qty::text AS ledger_qty,
        (ib.physical_qty - ib.ledger_qty)::text AS diff_qty,
        ib.reserved_qty::text AS reserved_qty,
        ib.pending_external_outflow_qty::text AS pending_external_outflow_qty,
        ib.external_sync_status,
        ib.external_sync_note,
        ib.external_synced_at,
        ib.updated_at
      FROM inventory_balances ib
      INNER JOIN products p ON p.id = ib.product_id
      INNER JOIN warehouses w ON w.id = ib.warehouse_id
      ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT ${params.pageSize}
      OFFSET ${offset}
    `),
  ]);

  const total = toInt(countRes.rows[0]?.total);
  const rows = rowsRes.rows;
  if (rows.length === 0) {
    return { items: [], total };
  }

  // Batch fetch open discrepancy counts ONLY for current page pairs (O(1) query)
  const productIds = Array.from(new Set(rows.map((r) => r.product_id)));
  const idListSql = sql.join(
    productIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

  const [discCountsRes, negQueueRes] = await Promise.all([
    db.execute<{
      warehouse_id: string;
      product_id: string;
      open_cnt: string;
    }>(sql`
      SELECT warehouse_id, product_id, count(*)::text AS open_cnt
      FROM inventory_discrepancies
      WHERE product_id IN (${idListSql})
        AND status IN ('open', 'in_review')
      GROUP BY warehouse_id, product_id
    `),
    db.execute<{
      warehouse_id: string;
      product_id: string;
      open_shortage_qty: string;
    }>(sql`
      SELECT warehouse_id, product_id, sum(shortage_qty - settled_qty)::text AS open_shortage_qty
      FROM inventory_negative_stock_queue
      WHERE product_id IN (${idListSql})
        AND status IN ('open', 'partially_settled')
      GROUP BY warehouse_id, product_id
    `),
  ]);

  const openDiscByPair = new Map<string, number>();
  for (const row of discCountsRes.rows) {
    openDiscByPair.set(`${row.warehouse_id}:${row.product_id}`, toInt(row.open_cnt));
  }
  const negQueueByPair = new Map<string, string>();
  for (const row of negQueueRes.rows) {
    negQueueByPair.set(`${row.warehouse_id}:${row.product_id}`, row.open_shortage_qty);
  }

  const items: InventoryBalanceListItem[] = rows.map((row) => {
    const isUnknown = row.external_sync_status !== 'ok';
    const availableNum = isUnknown
      ? null
      : Number(row.physical_qty) - Number(row.reserved_qty) - Number(row.pending_external_outflow_qty);
    return {
      id: row.id,
      warehouseId: row.warehouse_id,
      warehouseName: row.warehouse_name,
      productId: row.product_id,
      productName: row.product_name,
      sku: row.sku,
      externalCode: row.external_code,
      primaryBarcode: row.primary_barcode,
      unit: row.unit,
      productIsActive: Boolean(row.product_is_active),
      productIsDeletedExternally: Boolean(row.product_is_deleted_externally),
      // BR-087: never present stock_unknown as confirmed zero
      physicalQty: isUnknown ? null : row.physical_qty,
      ledgerQty: isUnknown ? null : row.ledger_qty,
      diffQty: isUnknown ? null : row.diff_qty,
      reservedQty: row.reserved_qty,
      pendingExternalOutflowQty: row.pending_external_outflow_qty,
      availableQty: availableNum !== null && Number.isFinite(availableNum) ? availableNum.toFixed(3) : null,
      openNegativeQueueQty: negQueueByPair.get(`${row.warehouse_id}:${row.product_id}`) ?? null,
      isStockUnknown: isUnknown,
      externalSyncStatus: row.external_sync_status as InventoryBalanceListItem['externalSyncStatus'],
      externalSyncNote: row.external_sync_note,
      externalSyncedAt: toIsoOrNull(row.external_synced_at),
      updatedAt: toIso(row.updated_at),
      openDiscrepanciesCount: openDiscByPair.get(`${row.warehouse_id}:${row.product_id}`) ?? 0,
    };
  });

  return { items, total };
}

/* -------------------------------------------------------------------------- */
/* Stock Movements List                                                       */
/* -------------------------------------------------------------------------- */

export interface ListInventoryMovementsRepoParams {
  q?: string;
  warehouseId?: string;
  productId?: string;
  movementType?: StockMovementType;
  direction: MovementDirectionFilter;
  dateFrom?: string;
  dateTo?: string;
  sortBy: InventoryMovementSortBy;
  sortDir: SortDirection;
  page: number;
  pageSize: number;
}

export interface ListInventoryMovementsRepoResult {
  items: InventoryMovementItem[];
  total: number;
}

function buildMovementsOrderBySql(sortBy: InventoryMovementSortBy, sortDir: SortDirection): SQL {
  const isDesc = sortDir === 'desc';
  switch (sortBy) {
    case 'qty_delta':
      return isDesc
        ? sql`sm.qty_delta DESC, sm.occurred_at DESC, sm.id DESC`
        : sql`sm.qty_delta ASC, sm.occurred_at DESC, sm.id DESC`;
    case 'product_name':
      return isDesc
        ? sql`lower(p.name) DESC, sm.occurred_at DESC, sm.id DESC`
        : sql`lower(p.name) ASC, sm.occurred_at DESC, sm.id DESC`;
    case 'occurred_at':
    default:
      return isDesc
        ? sql`sm.occurred_at DESC, sm.created_at DESC, sm.id DESC`
        : sql`sm.occurred_at ASC, sm.created_at ASC, sm.id ASC`;
  }
}

export async function listInventoryMovements(
  params: ListInventoryMovementsRepoParams,
): Promise<ListInventoryMovementsRepoResult> {
  const conditions: SQL[] = [];

  if (params.warehouseId) {
    conditions.push(sql`sm.warehouse_id = ${params.warehouseId}::uuid`);
  }
  if (params.productId) {
    conditions.push(sql`sm.product_id = ${params.productId}::uuid`);
  }
  if (params.movementType) {
    conditions.push(sql`sm.movement_type = ${params.movementType}`);
  }
  if (params.direction === 'in') {
    conditions.push(sql`sm.qty_delta > 0`);
  } else if (params.direction === 'out') {
    conditions.push(sql`sm.qty_delta < 0`);
  }
  if (params.dateFrom) {
    conditions.push(
      sql`sm.occurred_at >= ((${params.dateFrom}::date)::timestamp AT TIME ZONE ${STORE_TIMEZONE})`,
    );
  }
  if (params.dateTo) {
    conditions.push(
      sql`sm.occurred_at < (((${params.dateTo}::date + INTERVAL '1 day'))::timestamp AT TIME ZONE ${STORE_TIMEZONE})`,
    );
  }
  if (params.q) {
    const likePattern = `%${escapeLikePattern(params.q)}%`;
    conditions.push(sql`
      (
        p.name ILIKE ${likePattern} ESCAPE '\\'
        OR p.sku ILIKE ${likePattern} ESCAPE '\\'
        OR p.external_code ILIKE ${likePattern} ESCAPE '\\'
        OR p.primary_barcode ILIKE ${likePattern} ESCAPE '\\'
        OR sm.external_id ILIKE ${likePattern} ESCAPE '\\'
        OR v.doc_number ILIKE ${likePattern} ESCAPE '\\'
        OR EXISTS (
          SELECT 1
          FROM product_barcodes pb
          WHERE pb.product_id = p.id
            AND pb.barcode ILIKE ${likePattern} ESCAPE '\\'
        )
      )
    `);
  }

  const whereClause =
    conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;
  const orderByClause = buildMovementsOrderBySql(params.sortBy, params.sortDir);
  const offset = (params.page - 1) * params.pageSize;

  const needsRegistryJoinInCount = Boolean(params.q);

  const [countRes, rowsRes] = await Promise.all([
    needsRegistryJoinInCount
      ? db.execute<{ total: string }>(sql`
          SELECT count(*)::text AS total
          FROM stock_movements sm
          INNER JOIN products p ON p.id = sm.product_id
          INNER JOIN warehouses w ON w.id = sm.warehouse_id
          LEFT JOIN v_documents_registry v
            ON v.doc_type = sm.document_type AND v.doc_id = sm.document_id
          ${whereClause}
        `)
      : db.execute<{ total: string }>(sql`
          SELECT count(*)::text AS total
          FROM stock_movements sm
          INNER JOIN products p ON p.id = sm.product_id
          INNER JOIN warehouses w ON w.id = sm.warehouse_id
          ${whereClause}
        `),
    db.execute<{
      id: string;
      occurred_at: Date | string;
      received_at: Date | string;
      warehouse_id: string;
      warehouse_name: string;
      product_id: string;
      product_name: string;
      product_sku: string | null;
      product_external_code: string | null;
      product_unit: string;
      movement_type: string;
      qty_delta: string;
      unit_price: string | null;
      unit_cost: string | null;
      cost_source: string;
      document_type: string;
      document_id: string;
      document_number: string | null;
      document_date: Date | string | null;
      document_status: string | null;
      source: string;
      external_id: string | null;
      external_key_kind: string | null;
      external_qty_before: string | null;
      external_qty_after: string | null;
    }>(sql`
      SELECT
        sm.id,
        sm.occurred_at,
        sm.received_at,
        sm.warehouse_id,
        w.name AS warehouse_name,
        sm.product_id,
        p.name AS product_name,
        p.sku AS product_sku,
        p.external_code AS product_external_code,
        p.unit AS product_unit,
        sm.movement_type,
        sm.qty_delta::text AS qty_delta,
        sm.unit_price::text AS unit_price,
        sm.unit_cost::text AS unit_cost,
        sm.cost_source,
        sm.document_type,
        sm.document_id,
        v.doc_number AS document_number,
        v.doc_date AS document_date,
        v.status AS document_status,
        sm.source,
        sm.external_id,
        sm.external_key_kind,
        sm.external_qty_before::text AS external_qty_before,
        sm.external_qty_after::text AS external_qty_after
      FROM stock_movements sm
      INNER JOIN products p ON p.id = sm.product_id
      INNER JOIN warehouses w ON w.id = sm.warehouse_id
      LEFT JOIN v_documents_registry v
        ON v.doc_type = sm.document_type AND v.doc_id = sm.document_id
      ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT ${params.pageSize}
      OFFSET ${offset}
    `),
  ]);

  const items: InventoryMovementItem[] = rowsRes.rows.map((row) => ({
    id: row.id,
    occurredAt: toIso(row.occurred_at),
    receivedAt: toIso(row.received_at),
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    productId: row.product_id,
    productName: row.product_name,
    productSku: row.product_sku,
    productExternalCode: row.product_external_code,
    productUnit: row.product_unit,
    movementType: row.movement_type as StockMovementType,
    direction: resolveDirection(row.qty_delta),
    qtyDelta: row.qty_delta,
    unitPrice: row.unit_price,
    unitCost: row.unit_cost,
    costSource: row.cost_source,
    documentType: row.document_type,
    documentId: row.document_id,
    documentNumber: row.document_number,
    documentDate: toIsoOrNull(row.document_date),
    documentStatus: row.document_status,
    source: row.source,
    externalId: row.external_id,
    externalKeyKind: row.external_key_kind,
    externalQtyBefore: row.external_qty_before,
    externalQtyAfter: row.external_qty_after,
  }));

  return {
    items,
    total: toInt(countRes.rows[0]?.total),
  };
}

/* -------------------------------------------------------------------------- */
/* Inventory Discrepancies List                                               */
/* -------------------------------------------------------------------------- */

export interface ListInventoryDiscrepanciesRepoParams {
  q?: string;
  warehouseId?: string;
  productId?: string;
  status: InventoryDiscrepancyStatus | 'all';
  stream: InventoryDiscrepancyStream | 'all';
  severity: InventoryDiscrepancySeverity | 'all';
  probableCause?: string;
  sortBy: InventoryDiscrepancySortBy;
  sortDir: SortDirection;
  page: number;
  pageSize: number;
}

export interface ListInventoryDiscrepanciesRepoResult {
  items: InventoryDiscrepancyItem[];
  total: number;
}

function buildDiscrepanciesOrderBySql(
  sortBy: InventoryDiscrepancySortBy,
  sortDir: SortDirection,
): SQL {
  const isDesc = sortDir === 'desc';
  switch (sortBy) {
    case 'deficit_abs':
      return isDesc
        ? sql`abs(d.deficit_qty) DESC, d.detected_at DESC, d.id DESC`
        : sql`abs(d.deficit_qty) ASC, d.detected_at DESC, d.id DESC`;
    case 'product_name':
      return isDesc
        ? sql`lower(p.name) DESC, d.detected_at DESC, d.id DESC`
        : sql`lower(p.name) ASC, d.detected_at DESC, d.id DESC`;
    case 'status':
      return isDesc
        ? sql`d.status DESC, d.detected_at DESC, d.id DESC`
        : sql`d.status ASC, d.detected_at DESC, d.id DESC`;
    case 'detected_at':
    default:
      return isDesc
        ? sql`d.detected_at DESC, COALESCE(sm.occurred_at, d.detected_at) DESC, d.id DESC`
        : sql`d.detected_at ASC, COALESCE(sm.occurred_at, d.detected_at) ASC, d.id ASC`;
  }
}

export async function listInventoryDiscrepancies(
  params: ListInventoryDiscrepanciesRepoParams,
): Promise<ListInventoryDiscrepanciesRepoResult> {
  const conditions: SQL[] = [];

  if (params.warehouseId) {
    conditions.push(sql`d.warehouse_id = ${params.warehouseId}::uuid`);
  }
  if (params.productId) {
    conditions.push(sql`d.product_id = ${params.productId}::uuid`);
  }
  if (params.status !== 'all') {
    conditions.push(sql`d.status = ${params.status}`);
  }
  if (params.stream !== 'all') {
    conditions.push(sql`d.stream = ${params.stream}`);
  }
  if (params.severity !== 'all') {
    conditions.push(sql`d.severity = ${params.severity}`);
  }
  if (params.probableCause) {
    if (params.probableCause === 'unspecified') {
      conditions.push(sql`d.probable_cause IS NULL`);
    } else {
      conditions.push(sql`d.probable_cause = ${params.probableCause}`);
    }
  }
  if (params.q) {
    const likePattern = `%${escapeLikePattern(params.q)}%`;
    conditions.push(sql`
      (
        p.name ILIKE ${likePattern} ESCAPE '\\'
        OR p.sku ILIKE ${likePattern} ESCAPE '\\'
        OR p.external_code ILIKE ${likePattern} ESCAPE '\\'
        OR p.primary_barcode ILIKE ${likePattern} ESCAPE '\\'
        OR d.probable_cause ILIKE ${likePattern} ESCAPE '\\'
        OR d.resolution_note ILIKE ${likePattern} ESCAPE '\\'
        OR EXISTS (
          SELECT 1
          FROM product_barcodes pb
          WHERE pb.product_id = p.id
            AND pb.barcode ILIKE ${likePattern} ESCAPE '\\'
        )
      )
    `);
  }

  const whereClause =
    conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;
  const orderByClause = buildDiscrepanciesOrderBySql(params.sortBy, params.sortDir);
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM inventory_discrepancies d
      INNER JOIN products p ON p.id = d.product_id
      INNER JOIN warehouses w ON w.id = d.warehouse_id
      ${whereClause}
    `),
    db.execute<{
      id: string;
      stream: string;
      severity: string;
      status: string;
      probable_cause: string | null;
      warehouse_id: string;
      warehouse_name: string;
      product_id: string;
      product_name: string;
      product_sku: string | null;
      product_external_code: string | null;
      product_unit: string;
      product_is_active: boolean;
      product_is_deleted_externally: boolean;
      expected_qty: string;
      actual_qty: string;
      deficit_qty: string;
      detected_at: Date | string;
      resolved_at: Date | string | null;
      resolution_note: string | null;
      related_order_id: string | null;
      related_reservation_id: string | null;
      mov_id: string | null;
      mov_occurred_at: Date | string | null;
      mov_type: string | null;
      mov_qty_delta: string | null;
      mov_ext_qty_before: string | null;
      mov_ext_qty_after: string | null;
      mov_source: string | null;
      mov_external_id: string | null;
      mov_document_type: string | null;
      mov_document_id: string | null;
      mov_document_number: string | null;
    }>(sql`
      SELECT
        d.id,
        d.stream,
        d.severity,
        d.status,
        d.probable_cause,
        d.warehouse_id,
        w.name AS warehouse_name,
        d.product_id,
        p.name AS product_name,
        p.sku AS product_sku,
        p.external_code AS product_external_code,
        p.unit AS product_unit,
        p.is_active AS product_is_active,
        p.is_deleted_externally AS product_is_deleted_externally,
        d.expected_qty::text AS expected_qty,
        d.actual_qty::text AS actual_qty,
        d.deficit_qty::text AS deficit_qty,
        d.detected_at,
        d.resolved_at,
        d.resolution_note,
        d.related_order_id,
        d.related_reservation_id,
        sm.id AS mov_id,
        sm.occurred_at AS mov_occurred_at,
        sm.movement_type AS mov_type,
        sm.qty_delta::text AS mov_qty_delta,
        sm.external_qty_before::text AS mov_ext_qty_before,
        sm.external_qty_after::text AS mov_ext_qty_after,
        sm.source AS mov_source,
        sm.external_id AS mov_external_id,
        sm.document_type AS mov_document_type,
        sm.document_id AS mov_document_id,
        v.doc_number AS mov_document_number
      FROM inventory_discrepancies d
      INNER JOIN products p ON p.id = d.product_id
      INNER JOIN warehouses w ON w.id = d.warehouse_id
      LEFT JOIN stock_movements sm ON sm.id = d.related_movement_id
      LEFT JOIN v_documents_registry v
        ON v.doc_type = sm.document_type AND v.doc_id = sm.document_id
      ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT ${params.pageSize}
      OFFSET ${offset}
    `),
  ]);

  const items: InventoryDiscrepancyItem[] = rowsRes.rows.map((row) => ({
    id: row.id,
    stream: row.stream as InventoryDiscrepancyStream,
    severity: row.severity as InventoryDiscrepancySeverity,
    status: row.status as InventoryDiscrepancyStatus,
    probableCause: row.probable_cause,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    productId: row.product_id,
    productName: row.product_name,
    productSku: row.product_sku,
    productExternalCode: row.product_external_code,
    productUnit: row.product_unit,
    productIsActive: Boolean(row.product_is_active),
    productIsDeletedExternally: Boolean(row.product_is_deleted_externally),
    expectedQty: row.expected_qty,
    actualQty: row.actual_qty,
    deficitQty: row.deficit_qty,
    detectedAt: toIso(row.detected_at),
    resolvedAt: toIsoOrNull(row.resolved_at),
    resolutionNote: row.resolution_note,
    relatedMovement:
      row.mov_id && row.mov_occurred_at && row.mov_type && row.mov_qty_delta && row.mov_document_type && row.mov_document_id
        ? {
            id: row.mov_id,
            occurredAt: toIso(row.mov_occurred_at),
            movementType: row.mov_type as StockMovementType,
            qtyDelta: row.mov_qty_delta,
            externalQtyBefore: row.mov_ext_qty_before,
            externalQtyAfter: row.mov_ext_qty_after,
            source: row.mov_source ?? 'cloudshop',
            externalId: row.mov_external_id,
            documentType: row.mov_document_type,
            documentId: row.mov_document_id,
            documentNumber: row.mov_document_number,
          }
        : null,
    relatedOrderId: row.related_order_id,
    relatedReservationId: row.related_reservation_id,
  }));

  return {
    items,
    total: toInt(countRes.rows[0]?.total),
  };
}

/* -------------------------------------------------------------------------- */
/* Inventory Balance Detail Card                                              */
/* -------------------------------------------------------------------------- */

export type InventoryBalanceDetailRepoRecord = Omit<InventoryBalanceDetailResponse, 'costVisible'>;

export async function getInventoryBalanceById(
  balanceId: string,
): Promise<InventoryBalanceDetailRepoRecord | null> {
  const balRes = await db.execute<{
    id: string;
    warehouse_id: string;
    warehouse_code: string;
    warehouse_name: string;
    warehouse_source: string;
    warehouse_external_id: string | null;
    product_id: string;
    product_name: string;
    sku: string | null;
    external_code: string | null;
    plu_code: string | null;
    primary_barcode: string | null;
    unit: string;
    category_name: string | null;
    product_is_active: boolean;
    product_is_deleted_externally: boolean;
    physical_qty: string;
    ledger_qty: string;
    diff_qty: string;
    reserved_qty: string;
    pending_external_outflow_qty: string;
    external_sync_status: string;
    external_sync_note: string | null;
    external_synced_at: Date | string | null;
    updated_at: Date | string;
  }>(sql`
    SELECT
      ib.id,
      w.id AS warehouse_id,
      w.code AS warehouse_code,
      w.name AS warehouse_name,
      w.source AS warehouse_source,
      w.external_id AS warehouse_external_id,
      p.id AS product_id,
      p.name AS product_name,
      p.sku,
      p.external_code,
      p.plu_code,
      p.primary_barcode,
      p.unit,
      c.name AS category_name,
      p.is_active AS product_is_active,
      p.is_deleted_externally AS product_is_deleted_externally,
      ib.physical_qty::text AS physical_qty,
      ib.ledger_qty::text AS ledger_qty,
      (ib.physical_qty - ib.ledger_qty)::text AS diff_qty,
      ib.reserved_qty::text AS reserved_qty,
      ib.pending_external_outflow_qty::text AS pending_external_outflow_qty,
      ib.external_sync_status,
      ib.external_sync_note,
      ib.external_synced_at,
      ib.updated_at
    FROM inventory_balances ib
    INNER JOIN warehouses w ON w.id = ib.warehouse_id
    INNER JOIN products p ON p.id = ib.product_id
    LEFT JOIN categories c ON c.id = p.category_id
    WHERE ib.id = ${balanceId}::uuid
    LIMIT 1
  `);

  const bal = balRes.rows[0];
  if (!bal) return null;

  const [baselineItemRes, recentMovementsRes, discrepanciesRes] = await Promise.all([
    db.execute<{
      snapshot_id: string;
      snapshot_type: string;
      snapshot_source: string;
      snapshot_completed_at: Date | string | null;
      capture_status: string;
      qty: string | null;
      unit_cost: string | null;
      note: string | null;
    }>(sql`
      SELECT
        ss.id AS snapshot_id,
        ss.snapshot_type,
        ss.source AS snapshot_source,
        ss.completed_at AS snapshot_completed_at,
        ssi.capture_status,
        ssi.qty::text AS qty,
        ssi.unit_cost::text AS unit_cost,
        ssi.note
      FROM stock_snapshots ss
      INNER JOIN stock_snapshot_items ssi
        ON ssi.snapshot_id = ss.id
        AND ssi.warehouse_id = ${bal.warehouse_id}::uuid
        AND ssi.product_id = ${bal.product_id}::uuid
      WHERE ss.is_active_baseline = TRUE
      LIMIT 1
    `),
    listInventoryMovements({
      warehouseId: bal.warehouse_id,
      productId: bal.product_id,
      direction: 'all',
      sortBy: 'occurred_at',
      sortDir: 'desc',
      page: 1,
      pageSize: 25,
    }),
    listInventoryDiscrepancies({
      warehouseId: bal.warehouse_id,
      productId: bal.product_id,
      status: 'all',
      stream: 'all',
      severity: 'all',
      sortBy: 'detected_at',
      sortDir: 'desc',
      page: 1,
      pageSize: 25,
    }),
  ]);

  const baseRow = baselineItemRes.rows[0];
  const baselineCompletedAt = toIsoOrNull(baseRow?.snapshot_completed_at);

  let postBaselineSummary: InventoryBalanceDetailRepoRecord['postBaselineSummary'] = {
    movementsCount: 0,
    netQtyDelta: null,
    firstOccurredAt: null,
    lastOccurredAt: null,
  };

  if (baselineCompletedAt) {
    const postRes = await db.execute<{
      cnt: string;
      net_delta: string | null;
      first_at: Date | string | null;
      last_at: Date | string | null;
    }>(sql`
      SELECT
        count(*)::text AS cnt,
        sum(qty_delta)::text AS net_delta,
        min(occurred_at) AS first_at,
        max(occurred_at) AS last_at
      FROM stock_movements
      WHERE warehouse_id = ${bal.warehouse_id}::uuid
        AND product_id = ${bal.product_id}::uuid
        AND occurred_at > ${baselineCompletedAt}::timestamptz
    `);
    const postRow = postRes.rows[0];
    postBaselineSummary = {
      movementsCount: toInt(postRow?.cnt),
      netQtyDelta: postRow?.net_delta ?? null,
      firstOccurredAt: toIsoOrNull(postRow?.first_at),
      lastOccurredAt: toIsoOrNull(postRow?.last_at),
    };
  }

  const isUnknown = bal.external_sync_status !== 'ok';

  return {
    id: bal.id,
    warehouse: {
      id: bal.warehouse_id,
      code: bal.warehouse_code,
      name: bal.warehouse_name,
      source: bal.warehouse_source,
      externalId: bal.warehouse_external_id,
    },
    product: {
      id: bal.product_id,
      name: bal.product_name,
      sku: bal.sku,
      externalCode: bal.external_code,
      pluCode: bal.plu_code,
      primaryBarcode: bal.primary_barcode,
      unit: bal.unit,
      categoryName: bal.category_name,
      isActive: Boolean(bal.product_is_active),
      isDeletedExternally: Boolean(bal.product_is_deleted_externally),
    },
    physicalQty: isUnknown ? null : bal.physical_qty,
    ledgerQty: isUnknown ? null : bal.ledger_qty,
    diffQty: isUnknown ? null : bal.diff_qty,
    reservedQty: bal.reserved_qty,
    pendingExternalOutflowQty: bal.pending_external_outflow_qty,
    isStockUnknown: isUnknown,
    externalSyncStatus: bal.external_sync_status as InventoryBalanceDetailResponse['externalSyncStatus'],
    externalSyncNote: bal.external_sync_note,
    externalSyncedAt: toIsoOrNull(bal.external_synced_at),
    updatedAt: toIso(bal.updated_at),
    baselineItem: baseRow
      ? {
          snapshotId: baseRow.snapshot_id,
          snapshotType: baseRow.snapshot_type as NonNullable<
            InventoryBalanceDetailResponse['baselineItem']
          >['snapshotType'],
          snapshotSource: baseRow.snapshot_source as NonNullable<
            InventoryBalanceDetailResponse['baselineItem']
          >['snapshotSource'],
          snapshotCompletedAt: baselineCompletedAt,
          captureStatus: baseRow.capture_status as NonNullable<
            InventoryBalanceDetailResponse['baselineItem']
          >['captureStatus'],
          qty: baseRow.capture_status === 'ok' ? baseRow.qty : null,
          unitCost: baseRow.unit_cost,
          note: baseRow.note,
        }
      : null,
    postBaselineSummary,
    recentMovements: recentMovementsRes.items,
    movementsTotal: recentMovementsRes.total,
    discrepancies: discrepanciesRes.items,
    discrepanciesTotal: discrepanciesRes.total,
  };
}
