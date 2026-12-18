import { asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { SystemSettingItem } from '../../../shared/types.ts';
import { auditLogs, roles, systemSettings, users } from '../db/schema/index.ts';
import { db } from '../infrastructure/database/pool.ts';

export async function listSystemSettings(): Promise<SystemSettingItem[]> {
  const rows = await db.select().from(systemSettings).orderBy(asc(systemSettings.key));
  return rows.map((row) => ({
    key: row.key,
    value: row.value,
    description: row.description,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function getSystemSetting(key: string) {
  const rows = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, key))
    .limit(1);
  return rows[0] ?? null;
}

export async function getSystemSettingsByKeys(
  keys: readonly string[],
): Promise<Map<string, unknown>> {
  if (keys.length === 0) return new Map();
  const rows = await db
    .select({ key: systemSettings.key, value: systemSettings.value })
    .from(systemSettings)
    .where(inArray(systemSettings.key, [...keys]));
  const map = new Map<string, unknown>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }
  return map;
}

export async function upsertSystemSetting(input: {
  key: string;
  value: unknown;
  description?: string;
  updatedByUserId: string;
}): Promise<SystemSettingItem> {
  const existing = await getSystemSetting(input.key);
  const res = await db
    .insert(systemSettings)
    .values({
      key: input.key,
      value: input.value,
      description: input.description ?? existing?.description ?? null,
      updatedByUserId: input.updatedByUserId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: input.value,
        ...(input.description !== undefined ? { description: input.description } : {}),
        updatedByUserId: input.updatedByUserId,
        updatedAt: new Date(),
      },
    })
    .returning();

  const row = res[0]!;
  return {
    key: row.key,
    value: row.value,
    description: row.description,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getFoundationCounts(): Promise<{
  users: number;
  roles: number;
  auditLogs: number;
  settings: number;
}> {
  const [usersRes, rolesRes, auditRes, settingsRes] = await Promise.all([
    db.select({ c: count() }).from(users),
    db.select({ c: count() }).from(roles),
    db.select({ c: count() }).from(auditLogs),
    db.select({ c: count() }).from(systemSettings),
  ]);

  return {
    users: Number(usersRes[0]?.c ?? 0),
    roles: Number(rolesRes[0]?.c ?? 0),
    auditLogs: Number(auditRes[0]?.c ?? 0),
    settings: Number(settingsRes[0]?.c ?? 0),
  };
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

function toInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export interface CloudShopOverviewStats {
  lastSyncAt: string | null;
  lastImportStatus: string | null;
  rawRecordsCount: number;
  syncRunsTotal: number;
  cursorsTotal: number;
  cursorsPending: number;
  importResultsTotal: number;
  importWarningsCount: number;
  importFailedCount: number;
}

export async function getCloudShopOverviewStats(): Promise<CloudShopOverviewStats> {
  const [runsRes, latestRunRes, cursorsRes, rawRes, importRes] = await Promise.all([
    db.execute<{ total: string; last_completed_at: Date | string | null }>(sql`
      SELECT
        count(*)::text AS total,
        max(COALESCE(finished_at, started_at)) FILTER (WHERE status = 'completed') AS last_completed_at
      FROM sync_runs
      WHERE integration = 'cloudshop'
    `),
    db.execute<{ status: string; finished_at: Date | string | null; started_at: Date | string | null }>(sql`
      SELECT status, finished_at, started_at
      FROM sync_runs
      WHERE integration = 'cloudshop'
      ORDER BY COALESCE(finished_at, started_at) DESC
      LIMIT 1
    `),
    db.execute<{ total: string; pending: string }>(sql`
      SELECT
        count(*)::text AS total,
        count(*) FILTER (
          WHERE COALESCE(cursor_meta->>'hasMore', 'false') = 'true'
        )::text AS pending
      FROM sync_cursors
      WHERE integration = 'cloudshop'
    `),
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM cloudshop_raw_records
    `),
    db.execute<{ total: string; warnings: string; failed: string }>(sql`
      SELECT
        count(*)::text AS total,
        count(*) FILTER (WHERE processing_status = 'warning')::text AS warnings,
        count(*) FILTER (WHERE processing_status = 'failed')::text AS failed
      FROM cloudshop_import_results
    `),
  ]);

  const runsRow = runsRes.rows[0];
  const latestRun = latestRunRes.rows[0];
  const cursorsRow = cursorsRes.rows[0];
  const rawRow = rawRes.rows[0];
  const importRow = importRes.rows[0];

  const lastSyncAt =
    toIsoOrNull(runsRow?.last_completed_at) ??
    toIsoOrNull(latestRun?.finished_at) ??
    toIsoOrNull(latestRun?.started_at);

  return {
    lastSyncAt,
    lastImportStatus: latestRun?.status ?? null,
    rawRecordsCount: toInt(rawRow?.total),
    syncRunsTotal: toInt(runsRow?.total),
    cursorsTotal: toInt(cursorsRow?.total),
    cursorsPending: toInt(cursorsRow?.pending),
    importResultsTotal: toInt(importRow?.total),
    importWarningsCount: toInt(importRow?.warnings),
    importFailedCount: toInt(importRow?.failed),
  };
}

export interface StorageMediaStats {
  mediaFilesCount: number;
  productImagesTotal: number;
  productImagesPendingMirror: number;
}

export async function getStorageMediaStats(): Promise<StorageMediaStats> {
  const [mediaRes, imagesRes] = await Promise.all([
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM media_files
    `),
    db.execute<{ total: string; pending: string }>(sql`
      SELECT
        count(*)::text AS total,
        count(*) FILTER (WHERE mirror_status = 'pending')::text AS pending
      FROM product_images
    `),
  ]);

  return {
    mediaFilesCount: toInt(mediaRes.rows[0]?.total),
    productImagesTotal: toInt(imagesRes.rows[0]?.total),
    productImagesPendingMirror: toInt(imagesRes.rows[0]?.pending),
  };
}

export interface CatalogOverviewStats {
  productsTotal: number;
  productsActive: number;
  productsArchived: number;
  categoriesCount: number;
  tagsCount: number;
  customersCount: number | null;
  suppliersCount: number | null;
}

export async function getCatalogOverviewStats(options: {
  includeCustomers: boolean;
  includeSuppliers: boolean;
}): Promise<CatalogOverviewStats> {
  const [productsRes, categoriesRes, tagsRes, customersRes, suppliersRes] = await Promise.all([
    db.execute<{ total: string; active: string; archived: string }>(sql`
      SELECT
        count(*)::text AS total,
        count(*) FILTER (WHERE is_active = TRUE AND is_deleted_externally = FALSE)::text AS active,
        count(*) FILTER (WHERE is_active = FALSE OR is_deleted_externally = TRUE)::text AS archived
      FROM products
    `),
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM categories
    `),
    db.execute<{ total: string }>(sql`
      SELECT count(*)::text AS total
      FROM product_tags
    `),
    options.includeCustomers
      ? db.execute<{ total: string }>(sql`SELECT count(*)::text AS total FROM customers`)
      : Promise.resolve(null),
    options.includeSuppliers
      ? db.execute<{ total: string }>(sql`SELECT count(*)::text AS total FROM suppliers`)
      : Promise.resolve(null),
  ]);

  return {
    productsTotal: toInt(productsRes.rows[0]?.total),
    productsActive: toInt(productsRes.rows[0]?.active),
    productsArchived: toInt(productsRes.rows[0]?.archived),
    categoriesCount: toInt(categoriesRes.rows[0]?.total),
    tagsCount: toInt(tagsRes.rows[0]?.total),
    customersCount: customersRes ? toInt(customersRes.rows[0]?.total) : null,
    suppliersCount: suppliersRes ? toInt(suppliersRes.rows[0]?.total) : null,
  };
}

export interface InventoryOverviewStats {
  warehousesCount: number;
  balancesCount: number;
  physicalQtyTotal: string | null;
  ledgerQtyTotal: string | null;
  unknownStockCount: number;
  negativeStockCount: number;
  movementsCount: number;
  openDiscrepanciesCount: number;
  openChainGapsCount: number;
  openBalanceMismatchesCount: number;
  activeBaseline: {
    id: string;
    snapshotType: string;
    completedAt: string | null;
    validItemsCount: number;
    unknownStockItemsCount: number;
  } | null;
  lastReconciliationAt: string | null;
}

export async function getInventoryOverviewStats(): Promise<InventoryOverviewStats> {
  const [warehousesRes, balancesRes, movementsRes, discrepanciesRes, baselineRes, reconcileRes] =
    await Promise.all([
      db.execute<{ total: string }>(sql`
        SELECT count(*)::text AS total
        FROM warehouses
      `),
      db.execute<{
        total: string;
        physical_sum: string | null;
        ledger_sum: string | null;
        unknown_cnt: string;
        negative_cnt: string;
      }>(sql`
        SELECT
          count(*)::text AS total,
          sum(physical_qty) FILTER (WHERE external_sync_status = 'ok')::text AS physical_sum,
          sum(ledger_qty) FILTER (WHERE external_sync_status = 'ok')::text AS ledger_sum,
          count(*) FILTER (WHERE external_sync_status <> 'ok')::text AS unknown_cnt,
          count(*) FILTER (WHERE external_sync_status = 'ok' AND physical_qty < 0)::text AS negative_cnt
        FROM inventory_balances
      `),
      db.execute<{ total: string }>(sql`
        SELECT count(*)::text AS total
        FROM stock_movements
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
        id: string;
        snapshot_type: string;
        completed_at: Date | string | null;
        valid_items_count: number;
        unknown_stock_items_count: number;
      }>(sql`
        SELECT
          id,
          snapshot_type,
          completed_at,
          valid_items_count,
          unknown_stock_items_count
        FROM stock_snapshots
        WHERE is_active_baseline = TRUE
        LIMIT 1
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

  const bal = balancesRes.rows[0];
  const disc = discrepanciesRes.rows[0];
  const base = baselineRes.rows[0];

  return {
    warehousesCount: toInt(warehousesRes.rows[0]?.total),
    balancesCount: toInt(bal?.total),
    physicalQtyTotal: bal?.physical_sum ?? null,
    ledgerQtyTotal: bal?.ledger_sum ?? null,
    unknownStockCount: toInt(bal?.unknown_cnt),
    negativeStockCount: toInt(bal?.negative_cnt),
    movementsCount: toInt(movementsRes.rows[0]?.total),
    openDiscrepanciesCount: toInt(disc?.open_total),
    openChainGapsCount: toInt(disc?.chain_gaps),
    openBalanceMismatchesCount: toInt(disc?.balance_mismatches),
    activeBaseline: base
      ? {
          id: base.id,
          snapshotType: base.snapshot_type,
          completedAt: toIsoOrNull(base.completed_at),
          validItemsCount: toInt(base.valid_items_count),
          unknownStockItemsCount: toInt(base.unknown_stock_items_count),
        }
      : null,
    lastReconciliationAt: toIsoOrNull(reconcileRes.rows[0]?.finished_at),
  };
}

export interface DocumentsOverviewStats {
  totalCount: number;
  salesCount: number;
  purchaseReceiptsCount: number;
  returnsCount: number;
  stockAdjustmentsCount: number;
  earliestDocumentAt: string | null;
  latestDocumentAt: string | null;
  salesCostFullCount: number;
  salesCostPartialCount: number;
  salesCostMissingCount: number;
}

export async function getDocumentsOverviewStats(): Promise<DocumentsOverviewStats> {
  const [salesRes, purchasesRes, returnsRes, adjustmentsRes] = await Promise.all([
    db.execute<{
      total: string;
      min_at: Date | string | null;
      max_at: Date | string | null;
      cost_full: string;
      cost_partial: string;
      cost_missing: string;
    }>(sql`
      SELECT
        count(*)::text AS total,
        min(sold_at) AS min_at,
        max(sold_at) AS max_at,
        count(*) FILTER (WHERE cost_completeness = 'full')::text AS cost_full,
        count(*) FILTER (WHERE cost_completeness = 'partial')::text AS cost_partial,
        count(*) FILTER (WHERE cost_completeness = 'missing')::text AS cost_missing
      FROM sales
    `),
    db.execute<{ total: string; min_at: Date | string | null; max_at: Date | string | null }>(sql`
      SELECT count(*)::text AS total, min(received_at) AS min_at, max(received_at) AS max_at
      FROM purchase_receipts
    `),
    db.execute<{ total: string; min_at: Date | string | null; max_at: Date | string | null }>(sql`
      SELECT count(*)::text AS total, min(returned_at) AS min_at, max(returned_at) AS max_at
      FROM returns
    `),
    db.execute<{ total: string; min_at: Date | string | null; max_at: Date | string | null }>(sql`
      SELECT count(*)::text AS total, min(occurred_at) AS min_at, max(occurred_at) AS max_at
      FROM stock_adjustments
    `),
  ]);

  const salesCount = toInt(salesRes.rows[0]?.total);
  const purchaseReceiptsCount = toInt(purchasesRes.rows[0]?.total);
  const returnsCount = toInt(returnsRes.rows[0]?.total);
  const stockAdjustmentsCount = toInt(adjustmentsRes.rows[0]?.total);

  const minCandidates = [
    toIsoOrNull(salesRes.rows[0]?.min_at),
    toIsoOrNull(purchasesRes.rows[0]?.min_at),
    toIsoOrNull(returnsRes.rows[0]?.min_at),
    toIsoOrNull(adjustmentsRes.rows[0]?.min_at),
  ].filter((v): v is string => v !== null);

  const maxCandidates = [
    toIsoOrNull(salesRes.rows[0]?.max_at),
    toIsoOrNull(purchasesRes.rows[0]?.max_at),
    toIsoOrNull(returnsRes.rows[0]?.max_at),
    toIsoOrNull(adjustmentsRes.rows[0]?.max_at),
  ].filter((v): v is string => v !== null);

  minCandidates.sort();
  maxCandidates.sort();

  return {
    totalCount: salesCount + purchaseReceiptsCount + returnsCount + stockAdjustmentsCount,
    salesCount,
    purchaseReceiptsCount,
    returnsCount,
    stockAdjustmentsCount,
    earliestDocumentAt: minCandidates[0] ?? null,
    latestDocumentAt: maxCandidates[maxCandidates.length - 1] ?? null,
    salesCostFullCount: toInt(salesRes.rows[0]?.cost_full),
    salesCostPartialCount: toInt(salesRes.rows[0]?.cost_partial),
    salesCostMissingCount: toInt(salesRes.rows[0]?.cost_missing),
  };
}
