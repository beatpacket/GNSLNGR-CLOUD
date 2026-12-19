import type {
  CreateUnmetDemandBody,
  ListUnmetDemandQuery,
  SummaryUnmetDemandQuery,
  UnmetDemandAnalogOutcome,
  UnmetDemandChannel,
  UnmetDemandEntryDto,
  UnmetDemandReasonCode,
  UnmetDemandStockContextDto,
  UnmetDemandWarehouseOption,
} from '../../../shared/analytics-stage2b46.ts';
import type { QueryResultRow } from 'pg';
import { pool } from '../infrastructure/database/pool.ts';
import {
  buildStockContext,
  computeLineEstimatedLostRevenue,
  isEntryComplete,
  resolveEffectiveUnitPrice,
  type RawInventoryBalanceSnapshotRow,
  type UnmetDemandMetricSourceRow,
} from '../services/missed-demand-calculator.ts';

async function querySql<T extends QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await pool.query<T>(text, params);
  return result.rows;
}

interface JoinedEntryRow {
  id: string;
  warehouse_id: string | null;
  warehouse_name: string | null;
  product_id: string | null;
  product_name: string | null;
  product_sku: string | null;
  product_retail_price: string | null;
  category_id: string | null;
  category_name: string | null;
  free_text_query: string | null;
  requested_qty: string | null;
  reason_code: UnmetDemandReasonCode | null;
  analog_outcome: UnmetDemandAnalogOutcome | null;
  offered_product_id: string | null;
  offered_product_name: string | null;
  offered_product_sku: string | null;
  channel: UnmetDemandChannel | null;
  comment: string | null;
  estimated_unit_price: string | null;
  created_by_user_id: string;
  created_by_name: string | null;
  created_at: Date;
}

interface FilterWhereClause {
  whereSql: string;
  params: unknown[];
}

function buildFilterWhere(
  query: Pick<
    ListUnmetDemandQuery,
    | 'from'
    | 'to'
    | 'productId'
    | 'categoryId'
    | 'warehouseId'
    | 'reasonCode'
    | 'analogOutcome'
    | 'channel'
    | 'search'
  > & { onlyIncomplete?: boolean },
): FilterWhereClause {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.from) {
    params.push(query.from);
    conditions.push(`(u.created_at AT TIME ZONE 'Europe/Samara')::date >= $${params.length}::date`);
  }
  if (query.to) {
    params.push(query.to);
    conditions.push(`(u.created_at AT TIME ZONE 'Europe/Samara')::date <= $${params.length}::date`);
  }
  if (query.productId) {
    params.push(query.productId);
    conditions.push(`u.product_id = $${params.length}::uuid`);
  }
  if (query.categoryId) {
    params.push(query.categoryId);
    conditions.push(`u.category_id = $${params.length}::uuid`);
  }
  if (query.warehouseId) {
    params.push(query.warehouseId);
    conditions.push(`u.warehouse_id = $${params.length}::uuid`);
  }
  if (query.reasonCode) {
    params.push(query.reasonCode);
    conditions.push(`u.reason_code = $${params.length}`);
  }
  if (query.analogOutcome) {
    params.push(query.analogOutcome);
    conditions.push(`u.analog_outcome = $${params.length}`);
  }
  if (query.channel) {
    params.push(query.channel);
    conditions.push(`u.channel = $${params.length}`);
  }
  if (query.onlyIncomplete) {
    conditions.push(
      `(u.product_id IS NULL AND u.category_id IS NULL AND NULLIF(btrim(COALESCE(u.free_text_query, '')), '') IS NULL AND u.reason_code IS NULL AND u.offered_product_id IS NULL AND NULLIF(btrim(COALESCE(u.comment, '')), '') IS NULL)`,
    );
  }
  if (query.search && query.search.trim().length > 0) {
    const pattern = `%${query.search.trim()}%`;
    params.push(pattern);
    const idx = params.length;
    conditions.push(
      `(u.free_text_query ILIKE $${idx} OR u.comment ILIKE $${idx} OR p.name ILIKE $${idx} OR p.sku ILIKE $${idx} OR op.name ILIKE $${idx} OR c.name ILIKE $${idx})`,
    );
  }

  return {
    whereSql: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

function parsePositiveNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export async function listActiveWarehousesForMissedDemand(): Promise<{
  warehouses: UnmetDemandWarehouseOption[];
  defaultWarehouseId: string | null;
}> {
  const rows = await querySql<{
    id: string;
    name: string;
    is_default: boolean;
  }>(
    `SELECT id, name, is_default
       FROM warehouses
      WHERE is_active = true
      ORDER BY is_default DESC, created_at ASC`,
  );

  const warehouses = rows.map((row) => ({
    id: row.id,
    name: row.name,
    isDefault: row.is_default,
  }));

  const defaultRow = warehouses.find((w) => w.isDefault) ?? (warehouses.length === 1 ? warehouses[0] : null);
  return {
    warehouses,
    defaultWarehouseId: defaultRow?.id ?? null,
  };
}

export async function resolveAutoMetadataForCreate(input: CreateUnmetDemandBody): Promise<{
  warehouseId: string | null;
  productId: string | null;
  categoryId: string | null;
  offeredProductId: string | null;
  channel: UnmetDemandChannel;
  invalidReferenceMessage: string | null;
}> {
  let warehouseId = input.warehouseId ?? null;
  const productId = input.productId ?? null;
  let categoryId = input.categoryId ?? null;
  const offeredProductId = input.offeredProductId ?? null;
  const channel: UnmetDemandChannel = input.channel ?? 'retail_store';

  if (warehouseId) {
    const whRows = await querySql<{ id: string }>(
      `SELECT id FROM warehouses WHERE id = $1::uuid LIMIT 1`,
      [warehouseId],
    );
    if (whRows.length === 0) {
      return {
        warehouseId: null,
        productId,
        categoryId,
        offeredProductId,
        channel,
        invalidReferenceMessage: 'Указанный склад не найден',
      };
    }
  } else {
    const activeWh = await listActiveWarehousesForMissedDemand();
    warehouseId = activeWh.defaultWarehouseId;
  }

  if (productId) {
    const prodRows = await querySql<{ id: string; category_id: string | null }>(
      `SELECT id, category_id FROM products WHERE id = $1::uuid LIMIT 1`,
      [productId],
    );
    if (prodRows.length === 0) {
      return {
        warehouseId,
        productId,
        categoryId,
        offeredProductId,
        channel,
        invalidReferenceMessage: 'Указанный товар не найден в каталоге',
      };
    }
    if (!categoryId && prodRows[0]?.category_id) {
      categoryId = prodRows[0].category_id;
    }
  }

  if (categoryId) {
    const catRows = await querySql<{ id: string }>(
      `SELECT id FROM categories WHERE id = $1::uuid LIMIT 1`,
      [categoryId],
    );
    if (catRows.length === 0) {
      return {
        warehouseId,
        productId,
        categoryId,
        offeredProductId,
        channel,
        invalidReferenceMessage: 'Указанная категория не найдена',
      };
    }
  }

  if (offeredProductId) {
    const offRows = await querySql<{ id: string }>(
      `SELECT id FROM products WHERE id = $1::uuid LIMIT 1`,
      [offeredProductId],
    );
    if (offRows.length === 0) {
      return {
        warehouseId,
        productId,
        categoryId,
        offeredProductId,
        channel,
        invalidReferenceMessage: 'Указанный товар-аналог не найден в каталоге',
      };
    }
  }

  return {
    warehouseId,
    productId,
    categoryId,
    offeredProductId,
    channel,
    invalidReferenceMessage: null,
  };
}

export async function loadStockContextByProductIds(
  productIds: readonly string[],
): Promise<Map<string, UnmetDemandStockContextDto>> {
  const uniqueIds = [...new Set(productIds.filter((id) => id.length > 0))];
  const map = new Map<string, UnmetDemandStockContextDto>();
  if (uniqueIds.length === 0) return map;

  const rows = await querySql<{
    product_id: string;
    warehouse_id: string;
    warehouse_name: string;
    physical_qty: string | null;
    reserved_qty: string | null;
    external_sync_status: string | null;
  }>(
    `SELECT
        ib.product_id,
        ib.warehouse_id,
        w.name AS warehouse_name,
        ib.physical_qty::text AS physical_qty,
        ib.reserved_qty::text AS reserved_qty,
        ib.external_sync_status
       FROM inventory_balances ib
       INNER JOIN warehouses w ON w.id = ib.warehouse_id
      WHERE ib.product_id = ANY($1::uuid[])
        AND w.is_active = true
      ORDER BY w.is_default DESC, w.name ASC`,
    [uniqueIds],
  );

  const grouped = new Map<string, RawInventoryBalanceSnapshotRow[]>();
  for (const row of rows) {
    const arr = grouped.get(row.product_id) ?? [];
    arr.push({
      warehouseId: row.warehouse_id,
      warehouseName: row.warehouse_name,
      physicalQty: row.physical_qty,
      reservedQty: row.reserved_qty,
      externalSyncStatus: row.external_sync_status,
    });
    grouped.set(row.product_id, arr);
  }

  for (const productId of uniqueIds) {
    map.set(productId, buildStockContext(grouped.get(productId) ?? []));
  }

  return map;
}

function mapJoinedRowToDto(
  row: JoinedEntryRow,
  stockByProductId: ReadonlyMap<string, UnmetDemandStockContextDto>,
): UnmetDemandEntryDto {
  const estimatedPriceNum = parsePositiveNumber(row.estimated_unit_price);
  const retailPriceNum = parsePositiveNumber(row.product_retail_price);
  const effectivePriceNum = resolveEffectiveUnitPrice(estimatedPriceNum, retailPriceNum);
  const requestedQtyNum = parsePositiveNumber(row.requested_qty);

  const lineRevenue = computeLineEstimatedLostRevenue({
    analogOutcome: row.analog_outcome,
    requestedQty: requestedQtyNum,
    effectiveUnitPrice: effectivePriceNum,
  });

  const complete = isEntryComplete({
    productId: row.product_id,
    categoryId: row.category_id,
    freeTextQuery: row.free_text_query,
    reasonCode: row.reason_code,
    offeredProductId: row.offered_product_id,
    comment: row.comment,
  });

  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    productId: row.product_id,
    productName: row.product_name,
    productSku: row.product_sku,
    productRetailPrice: retailPriceNum !== null ? retailPriceNum.toFixed(2) : null,
    productStock: row.product_id ? (stockByProductId.get(row.product_id) ?? buildStockContext([])) : null,
    categoryId: row.category_id,
    categoryName: row.category_name,
    freeTextQuery: row.free_text_query,
    requestedQty: row.requested_qty,
    reasonCode: row.reason_code,
    analogOutcome: row.analog_outcome,
    offeredProductId: row.offered_product_id,
    offeredProductName: row.offered_product_name,
    offeredProductSku: row.offered_product_sku,
    channel: row.channel,
    comment: row.comment,
    estimatedUnitPrice: row.estimated_unit_price,
    effectiveUnitPrice: effectivePriceNum !== null ? effectivePriceNum.toFixed(2) : null,
    estimatedLineLostRevenue: lineRevenue.amountRub,
    isComplete: complete,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: row.created_at.toISOString(),
  };
}

export async function insertUnmetDemandEntry(input: {
  warehouseId: string | null;
  productId: string | null;
  categoryId: string | null;
  freeTextQuery: string | null;
  requestedQty: number | null;
  reasonCode: UnmetDemandReasonCode | null;
  analogOutcome: UnmetDemandAnalogOutcome | null;
  offeredProductId: string | null;
  channel: UnmetDemandChannel;
  comment: string | null;
  estimatedUnitPrice: number | null;
  createdByUserId: string;
}): Promise<UnmetDemandEntryDto> {
  const inserted = await querySql<{ id: string }>(
    `INSERT INTO unmet_demand_entries (
        warehouse_id,
        product_id,
        category_id,
        free_text_query,
        requested_qty,
        reason_code,
        analog_outcome,
        offered_product_id,
        channel,
        comment,
        estimated_unit_price,
        created_by_user_id
      )
      VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::numeric, $6, $7, $8::uuid, $9, $10, $11::numeric, $12::uuid)
      RETURNING id`,
    [
      input.warehouseId,
      input.productId,
      input.categoryId,
      input.freeTextQuery,
      input.requestedQty !== null ? input.requestedQty.toFixed(3) : null,
      input.reasonCode,
      input.analogOutcome,
      input.offeredProductId,
      input.channel,
      input.comment,
      input.estimatedUnitPrice !== null ? input.estimatedUnitPrice.toFixed(2) : null,
      input.createdByUserId,
    ],
  );

  const createdId = inserted[0]!.id;
  const entry = await findUnmetDemandEntryById(createdId);
  if (!entry) {
    throw new Error(`Inserted unmet_demand_entry ${createdId} could not be reloaded`);
  }
  return entry;
}

export async function findUnmetDemandEntryById(id: string): Promise<UnmetDemandEntryDto | null> {
  const rows = await querySql<JoinedEntryRow>(
    `SELECT
        u.id,
        u.warehouse_id,
        w.name AS warehouse_name,
        u.product_id,
        p.name AS product_name,
        p.sku AS product_sku,
        p.retail_price::text AS product_retail_price,
        u.category_id,
        c.name AS category_name,
        u.free_text_query,
        u.requested_qty::text AS requested_qty,
        u.reason_code,
        u.analog_outcome,
        u.offered_product_id,
        op.name AS offered_product_name,
        op.sku AS offered_product_sku,
        u.channel,
        u.comment,
        u.estimated_unit_price::text AS estimated_unit_price,
        u.created_by_user_id,
        usr.full_name AS created_by_name,
        u.created_at
       FROM unmet_demand_entries u
       LEFT JOIN warehouses w ON w.id = u.warehouse_id
       LEFT JOIN products p ON p.id = u.product_id
       LEFT JOIN products op ON op.id = u.offered_product_id
       LEFT JOIN categories c ON c.id = u.category_id
       LEFT JOIN users usr ON usr.id = u.created_by_user_id
      WHERE u.id = $1::uuid
      LIMIT 1`,
    [id],
  );

  const row = rows[0];
  if (!row) return null;

  const stockMap = row.product_id
    ? await loadStockContextByProductIds([row.product_id])
    : new Map<string, UnmetDemandStockContextDto>();

  return mapJoinedRowToDto(row, stockMap);
}

export async function queryUnmetDemandEntries(query: ListUnmetDemandQuery): Promise<{
  items: UnmetDemandEntryDto[];
  total: number;
}> {
  const { whereSql, params } = buildFilterWhere(query);

  const countRows = await querySql<{ total_count: string }>(
    `SELECT count(*)::text AS total_count
       FROM unmet_demand_entries u
       LEFT JOIN products p ON p.id = u.product_id
       LEFT JOIN products op ON op.id = u.offered_product_id
       LEFT JOIN categories c ON c.id = u.category_id
       ${whereSql}`,
    params,
  );
  const total = Number(countRows[0]?.total_count ?? '0');

  const offset = (query.page - 1) * query.pageSize;
  const pagedParams = [...params, query.pageSize, offset];

  const rows = await querySql<JoinedEntryRow>(
    `SELECT
        u.id,
        u.warehouse_id,
        w.name AS warehouse_name,
        u.product_id,
        p.name AS product_name,
        p.sku AS product_sku,
        p.retail_price::text AS product_retail_price,
        u.category_id,
        c.name AS category_name,
        u.free_text_query,
        u.requested_qty::text AS requested_qty,
        u.reason_code,
        u.analog_outcome,
        u.offered_product_id,
        op.name AS offered_product_name,
        op.sku AS offered_product_sku,
        u.channel,
        u.comment,
        u.estimated_unit_price::text AS estimated_unit_price,
        u.created_by_user_id,
        usr.full_name AS created_by_name,
        u.created_at
       FROM unmet_demand_entries u
       LEFT JOIN warehouses w ON w.id = u.warehouse_id
       LEFT JOIN products p ON p.id = u.product_id
       LEFT JOIN products op ON op.id = u.offered_product_id
       LEFT JOIN categories c ON c.id = u.category_id
       LEFT JOIN users usr ON usr.id = u.created_by_user_id
       ${whereSql}
      ORDER BY u.created_at DESC, u.id DESC
      LIMIT $${pagedParams.length - 1}
      OFFSET $${pagedParams.length}`,
    pagedParams,
  );

  const productIds = rows
    .map((r) => r.product_id)
    .filter((id): id is string => Boolean(id));
  const stockMap = await loadStockContextByProductIds(productIds);

  return {
    items: rows.map((row) => mapJoinedRowToDto(row, stockMap)),
    total,
  };
}

export async function queryUnmetDemandMetricRows(
  query: SummaryUnmetDemandQuery,
): Promise<{
  rows: UnmetDemandMetricSourceRow[];
  stockByProductId: Map<string, UnmetDemandStockContextDto>;
}> {
  const { whereSql, params } = buildFilterWhere(query);

  const dbRows = await querySql<{
    id: string;
    warehouse_id: string | null;
    product_id: string | null;
    product_name: string | null;
    product_sku: string | null;
    product_retail_price: string | null;
    category_id: string | null;
    category_name: string | null;
    free_text_query: string | null;
    requested_qty: string | null;
    reason_code: UnmetDemandReasonCode | null;
    analog_outcome: UnmetDemandAnalogOutcome | null;
    offered_product_id: string | null;
    channel: UnmetDemandChannel | null;
    comment: string | null;
    estimated_unit_price: string | null;
  }>(
    `SELECT
        u.id,
        u.warehouse_id,
        u.product_id,
        p.name AS product_name,
        p.sku AS product_sku,
        p.retail_price::text AS product_retail_price,
        u.category_id,
        c.name AS category_name,
        u.free_text_query,
        u.requested_qty::text AS requested_qty,
        u.reason_code,
        u.analog_outcome,
        u.offered_product_id,
        u.channel,
        u.comment,
        u.estimated_unit_price::text AS estimated_unit_price
       FROM unmet_demand_entries u
       LEFT JOIN products p ON p.id = u.product_id
       LEFT JOIN products op ON op.id = u.offered_product_id
       LEFT JOIN categories c ON c.id = u.category_id
       ${whereSql}`,
    params,
  );

  const rows: UnmetDemandMetricSourceRow[] = dbRows.map((row) => ({
    id: row.id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    productName: row.product_name,
    productSku: row.product_sku,
    productRetailPrice: parsePositiveNumber(row.product_retail_price),
    categoryId: row.category_id,
    categoryName: row.category_name,
    freeTextQuery: row.free_text_query,
    requestedQty: parsePositiveNumber(row.requested_qty),
    reasonCode: row.reason_code,
    analogOutcome: row.analog_outcome,
    offeredProductId: row.offered_product_id,
    channel: row.channel,
    comment: row.comment,
    estimatedUnitPrice: parsePositiveNumber(row.estimated_unit_price),
  }));

  const productIds = rows
    .map((r) => r.productId)
    .filter((id): id is string => Boolean(id));
  const stockByProductId = await loadStockContextByProductIds(productIds);

  return { rows, stockByProductId };
}
