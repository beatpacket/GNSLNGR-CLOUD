import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import {
  inventoryBalances,
  productExternalLinks,
  products,
  stockMovements,
  stockSnapshotItems,
  stockSnapshots,
  stockSnapshotWarehouses,
  warehouses,
} from '../../db/schema/index.ts';
import type { DbExecutor } from '../../infrastructure/database/pool.ts';
import { logger } from '../../infrastructure/logging/logger.ts';
import { CloudShopNormalizationRepository } from '../../repositories/cloudshop-normalization.repository.ts';
import { parseCloudShopDateTime } from './canonical-json.ts';
import {
  addDecimalStrings,
  compareDecimalStrings,
  isPlainObject,
  toMoneyString,
  toQtyString,
} from './normalization.parsers.ts';
import {
  CLOUDSHOP_NORMALIZER_VERSION,
  type CloudShopImportProcessingStatus,
  type CloudShopNormalizationSettings,
  type ImportResultWriteInput,
  type NormalizationKeysetCursor,
  type NormalizationStreamRunResult,
  type NormalizationWarning,
  type RawRecordRow,
  type StockSnapshotBuildResult,
} from './normalization.types.ts';

const DEFAULT_BATCH_SIZE = 200;
const BULK_CHUNK_SIZE = 500;

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (items.length <= chunkSize) return items.length > 0 ? [items] : [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export type StockSnapshotType =
  | 'initial_cloudshop'
  | 'periodic_checkpoint'
  | 'transition_cutover';

export type SnapshotCaptureStatus =
  | 'ok'
  | 'stock_unknown'
  | 'missing_warehouse_in_payload'
  | 'missing_product_in_payload'
  | 'invalid_payload';

export type InventorySyncStatus =
  | 'ok'
  | 'missing_in_payload'
  | 'invalid_payload'
  | 'stale'
  | 'unknown';

export interface CloudShopStockNormalizerOptions {
  repository?: CloudShopNormalizationRepository;
  now?: () => Date;
}

export interface NormalizeStocksOptions {
  batchSize?: number;
  maxBatches?: number;
  reconcileSyncRunId?: string | null;
  forceReprocess?: boolean;
}

export interface BuildStockSnapshotOptions {
  snapshotType: StockSnapshotType;
  batchSize?: number;
  syncRunId?: string | null;
  createdByUserId?: string | null;
  note?: string | null;
  /**
   * Optional override for tests or controlled runs; by default read from
   * `sync_cursors` (`products_full` -> `cursor_meta.paginationCompleted`).
   */
  sourcePaginationCompletedOverride?: boolean;
  /**
   * Optional explicit timestamp for snapshot completion (used for deterministic tests).
   */
  completedAtOverride?: Date;
}

interface TargetWarehouseRow {
  id: string;
  externalId: string;
  name: string;
}

interface ParsedWarehouseStockState {
  warehouseId: string;
  warehouseExternalId: string;
  captureStatus: SnapshotCaptureStatus;
  externalSyncStatus: InventorySyncStatus;
  qty: string | null;
  note: string | null;
  warnings: NormalizationWarning[];
}

function mapRawRowFromSql(row: {
  id: string;
  source: string;
  entity_type: string;
  external_id: string;
  payload_hash: string;
  raw_payload: unknown;
  external_updated_at: Date | string | null;
  sync_run_id: string;
  received_at: Date | string;
}): RawRecordRow {
  return {
    id: row.id,
    source: row.source,
    entityType: 'product',
    externalId: row.external_id,
    payloadHash: row.payload_hash.trim(),
    rawPayload: isPlainObject(row.raw_payload) ? row.raw_payload : {},
    externalUpdatedAt: row.external_updated_at ? new Date(row.external_updated_at) : null,
    syncRunId: row.sync_run_id,
    receivedAt: new Date(row.received_at),
  };
}

function resolveRawUpdatedAt(
  raw: RawRecordRow,
  accountTimezoneOffsetSeconds: number,
): Date | null {
  if (raw.externalUpdatedAt) return raw.externalUpdatedAt;
  const candidate =
    raw.rawPayload['updated_at'] ??
    raw.rawPayload['published_at'] ??
    raw.rawPayload['date_modified'] ??
    raw.rawPayload['date_created'];
  return parseCloudShopDateTime(candidate, accountTimezoneOffsetSeconds);
}

/**
 * Evaluates a CloudShop `product.stock` field for all allowlisted target warehouses.
 * Enforces BR-087 and Decision Б-1:
 * - `stock: []`, `null`, `undefined`, `{}` -> `stock_unknown` (`qty = NULL`, never substituted with `0`);
 * - Non-empty array / primitive -> `invalid_payload` (`qty = NULL`);
 * - Plain object with keys: strictly filters to allowlisted warehouses (ignoring cash/acquiring keys);
 *   - valid numeric value (including `0` and negative e.g. `-1`) -> `ok` (negative preserves value + emits `negative_stock` warning);
 *   - `null`/`undefined` for target warehouse -> `stock_unknown`;
 *   - non-numeric value for target warehouse -> `invalid_payload`;
 *   - missing target warehouse key in non-empty object -> `missing_warehouse_in_payload`.
 */
export function evaluateProductStockForWarehouses(
  rawPayload: Record<string, unknown>,
  targetWarehouses: TargetWarehouseRow[],
): ParsedWarehouseStockState[] {
  const hasStockField = Object.prototype.hasOwnProperty.call(rawPayload, 'stock');
  const rawStock = rawPayload['stock'];

  if (!hasStockField || rawStock === null || rawStock === undefined) {
    return targetWarehouses.map((wh) => ({
      warehouseId: wh.id,
      warehouseExternalId: wh.externalId,
      captureStatus: 'stock_unknown',
      externalSyncStatus: 'unknown',
      qty: null,
      note: 'CloudShop stock field is null or omitted',
      warnings: [
        {
          code: 'stock_unknown',
          message: 'Product stock is null or omitted in CloudShop payload; preserved as unknown',
          meta: { warehouseExternalId: wh.externalId },
        },
      ],
    }));
  }

  if (Array.isArray(rawStock)) {
    if (rawStock.length === 0) {
      return targetWarehouses.map((wh) => ({
        warehouseId: wh.id,
        warehouseExternalId: wh.externalId,
        captureStatus: 'stock_unknown',
        externalSyncStatus: 'unknown',
        qty: null,
        note: 'CloudShop returned stock: [] without resolved detailed store map',
        warnings: [
          {
            code: 'stock_unknown',
            message: 'Product stock is empty array [] in CloudShop payload; never substituted with 0',
            meta: { warehouseExternalId: wh.externalId },
          },
        ],
      }));
    }

    return targetWarehouses.map((wh) => ({
      warehouseId: wh.id,
      warehouseExternalId: wh.externalId,
      captureStatus: 'invalid_payload',
      externalSyncStatus: 'invalid_payload',
      qty: null,
      note: 'CloudShop stock is a non-empty array instead of store map object',
      warnings: [
        {
          code: 'invalid_stock_payload',
          message: 'CloudShop product.stock is a non-empty array',
          meta: { warehouseExternalId: wh.externalId },
        },
      ],
    }));
  }

  if (!isPlainObject(rawStock)) {
    return targetWarehouses.map((wh) => ({
      warehouseId: wh.id,
      warehouseExternalId: wh.externalId,
      captureStatus: 'invalid_payload',
      externalSyncStatus: 'invalid_payload',
      qty: null,
      note: `CloudShop stock has invalid JSON type: ${typeof rawStock}`,
      warnings: [
        {
          code: 'invalid_stock_payload',
          message: `CloudShop product.stock has unsupported type ${typeof rawStock}`,
          meta: { warehouseExternalId: wh.externalId },
        },
      ],
    }));
  }

  const keys = Object.keys(rawStock);
  if (keys.length === 0) {
    return targetWarehouses.map((wh) => ({
      warehouseId: wh.id,
      warehouseExternalId: wh.externalId,
      captureStatus: 'stock_unknown',
      externalSyncStatus: 'unknown',
      qty: null,
      note: 'CloudShop stock object is empty {}',
      warnings: [
        {
          code: 'stock_unknown',
          message: 'Product stock object is empty {}; preserved as unknown',
          meta: { warehouseExternalId: wh.externalId },
        },
      ],
    }));
  }

  return targetWarehouses.map((wh) => {
    if (!Object.prototype.hasOwnProperty.call(rawStock, wh.externalId)) {
      return {
        warehouseId: wh.id,
        warehouseExternalId: wh.externalId,
        captureStatus: 'missing_warehouse_in_payload',
        externalSyncStatus: 'missing_in_payload',
        qty: null,
        note: `Warehouse ${wh.externalId} is missing in CloudShop product.stock map`,
        warnings: [
          {
            code: 'missing_warehouse_in_payload',
            message: 'Allowlisted warehouse key missing in CloudShop product.stock object',
            meta: { warehouseExternalId: wh.externalId },
          },
        ],
      };
    }

    const rawQty = rawStock[wh.externalId];
    if (rawQty === null || rawQty === undefined) {
      return {
        warehouseId: wh.id,
        warehouseExternalId: wh.externalId,
        captureStatus: 'stock_unknown',
        externalSyncStatus: 'unknown',
        qty: null,
        note: `Warehouse ${wh.externalId} has null/undefined stock in CloudShop payload`,
        warnings: [
          {
            code: 'stock_unknown',
            message: 'Warehouse stock value is null in CloudShop payload',
            meta: { warehouseExternalId: wh.externalId },
          },
        ],
      };
    }

    const qtyStr = toQtyString(rawQty);
    if (qtyStr === null) {
      return {
        warehouseId: wh.id,
        warehouseExternalId: wh.externalId,
        captureStatus: 'invalid_payload',
        externalSyncStatus: 'invalid_payload',
        qty: null,
        note: `Warehouse ${wh.externalId} has non-numeric stock value`,
        warnings: [
          {
            code: 'invalid_stock_payload',
            message: 'Warehouse stock value cannot be parsed as decimal',
            meta: { warehouseExternalId: wh.externalId },
          },
        ],
      };
    }

    const warnings: NormalizationWarning[] = [];
    let note: string | null = null;
    if (compareDecimalStrings(qtyStr, '0.000', 3) < 0) {
      note = `Negative CloudShop physical stock preserved: ${qtyStr}`;
      warnings.push({
        code: 'negative_stock',
        message: `Negative physical stock (${qtyStr}) preserved from CloudShop`,
        meta: { warehouseExternalId: wh.externalId, qty: qtyStr },
      });
    }

    return {
      warehouseId: wh.id,
      warehouseExternalId: wh.externalId,
      captureStatus: 'ok',
      externalSyncStatus: 'ok',
      qty: qtyStr,
      note,
      warnings,
    };
  });
}

/**
 * Block 2 of Stage 1 Task 1.4:
 * Normalizes CloudShop physical stock balances (`inventory_balances`) and builds immutable
 * point-in-time `stock_snapshots` (`initial_cloudshop`, `periodic_checkpoint`, `transition_cutover`)
 * strictly from PostgreSQL `cloudshop_raw_records` with zero external HTTP calls.
 */
export class CloudShopStockNormalizerService {
  private readonly repo: CloudShopNormalizationRepository;
  private readonly now: () => Date;

  constructor(options: CloudShopStockNormalizerOptions = {}) {
    this.repo = options.repository ?? new CloudShopNormalizationRepository();
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Incremental stock balance normalization from `cloudshop_raw_records` (`entity_type = 'product'`),
   * tracked by `sync_cursors` stream `normalize_stocks` using keyset pagination in batches of 200.
   */
  public async normalizeStocksIncremental(
    options?: NormalizeStocksOptions,
  ): Promise<NormalizationStreamRunResult> {
    const batchSize = Math.max(1, Math.min(options?.batchSize ?? DEFAULT_BATCH_SIZE, 1000));
    const maxBatches = Math.max(1, options?.maxBatches ?? 1);
    const reconcileSyncRunId = options?.reconcileSyncRunId ?? null;
    const forceReprocess = options?.forceReprocess === true;

    const lockRes = await this.repo.withNormalizationLock('normalize_stocks', async () => {
      const settings = await this.repo.loadNormalizationSettings();
      const targetWarehouses = await this.loadAllowlistedActiveWarehouses(settings);
      const existingCursor = await this.repo.getNormalizationCursor('normalize_stocks');

      let cursor: NormalizationKeysetCursor | null =
        existingCursor?.lastProcessedReceivedAtIso && existingCursor?.lastProcessedRawId
          ? {
              receivedAtIso: existingCursor.lastProcessedReceivedAtIso,
              rawRecordId: existingCursor.lastProcessedRawId,
            }
          : null;

      let scanned = 0;
      let processed = 0;
      let skippedUnchanged = 0;
      let warnings = 0;
      let failed = 0;
      let hasMore = false;

      for (let batchIdx = 0; batchIdx < maxBatches; batchIdx += 1) {
        const fetched = await this.repo.fetchRawRecordsBatch('product', cursor, batchSize);
        if (fetched.records.length === 0) {
          hasMore = false;
          break;
        }

        // Resolve canonical latest raw record per external_id (preferring detailed GET /product/{id}
        // object-shaped stock when received at the same or newer external_updated_at).
        const externalIds = fetched.records.map((r) => r.externalId);
        const [canonicalMap, productLinksMap] = await Promise.all([
          this.fetchCanonicalProductRawMap(externalIds),
          this.loadProductLinksByExternalIds(externalIds),
        ]);

        const uniqueExternalIdsInBatch = new Set(externalIds).size === externalIds.length;
        if (uniqueExternalIdsInBatch && targetWarehouses.length > 0) {
          const batchCounts = await this.processStocksBatchUniqueWithFallback(fetched.records, {
            settings,
            targetWarehouses,
            canonicalMap,
            productLinksMap,
            reconcileSyncRunId,
            forceReprocess,
          });
          scanned += batchCounts.scanned;
          processed += batchCounts.processed;
          skippedUnchanged += batchCounts.skippedUnchanged;
          warnings += batchCounts.warnings;
          failed += batchCounts.failed;
        } else {
          for (const raw of fetched.records) {
            scanned += 1;
            const status = await this.processSingleStockRawRecord(raw, {
              settings,
              targetWarehouses,
              canonicalRaw: canonicalMap.get(raw.externalId) ?? raw,
              productLink: productLinksMap.get(raw.externalId) ?? null,
              reconcileSyncRunId,
              forceReprocess,
            });

            if (status === 'processed') processed += 1;
            else if (status === 'skipped_unchanged') skippedUnchanged += 1;
            else if (status === 'warning') warnings += 1;
            else failed += 1;
          }
        }

        const lastRecord = fetched.records[fetched.records.length - 1]!;
        cursor = {
          receivedAtIso: lastRecord.receivedAtIso ?? lastRecord.receivedAt.toISOString(),
          rawRecordId: lastRecord.id,
        };
        hasMore = fetched.hasMore;

        const currentMeta = await this.repo.getNormalizationCursor('normalize_stocks');
        await this.repo.saveNormalizationCursor(
          'normalize_stocks',
          {
            normalizerVersion: CLOUDSHOP_NORMALIZER_VERSION,
            lastProcessedReceivedAtIso: cursor.receivedAtIso,
            lastProcessedRawId: cursor.rawRecordId,
            lastRunAtIso: this.now().toISOString(),
            lastReconcileSyncRunId:
              reconcileSyncRunId ?? currentMeta?.lastReconcileSyncRunId ?? null,
            totalProcessed: (currentMeta?.totalProcessed ?? 0) + processed,
            totalSkipped: (currentMeta?.totalSkipped ?? 0) + skippedUnchanged,
            totalWarnings: (currentMeta?.totalWarnings ?? 0) + warnings,
            totalFailed: (currentMeta?.totalFailed ?? 0) + failed,
          },
          this.now(),
        );

        if (!hasMore) break;
      }

      return {
        streamName: 'normalize_stocks' as const,
        entityType: 'product' as const,
        scanned,
        processed,
        skippedUnchanged,
        warnings,
        failed,
        hasMore,
        reconcileSyncRunId,
        cursor,
      };
    });

    if (!lockRes.acquired) {
      return {
        streamName: 'normalize_stocks',
        entityType: 'product',
        skippedLocked: true,
        scanned: 0,
        processed: 0,
        skippedUnchanged: 0,
        warnings: 0,
        failed: 0,
        hasMore: false,
        reconcileSyncRunId,
        cursor: null,
      };
    }

    return lockRes.value;
  }

  /**
   * Reprocesses a single `product` raw record's stock balances (used by `reprocess_failed`).
   */
  public async normalizeSingleStockRawRecord(
    raw: RawRecordRow,
    reconcileSyncRunId: string,
  ): Promise<CloudShopImportProcessingStatus> {
    const settings = await this.repo.loadNormalizationSettings();
    const targetWarehouses = await this.loadAllowlistedActiveWarehouses(settings);
    const canonicalMap = await this.fetchCanonicalProductRawMap([raw.externalId]);
    const productLinksMap = await this.loadProductLinksByExternalIds([raw.externalId]);

    return this.processSingleStockRawRecord(raw, {
      settings,
      targetWarehouses,
      canonicalRaw: canonicalMap.get(raw.externalId) ?? raw,
      productLink: productLinksMap.get(raw.externalId) ?? null,
      reconcileSyncRunId,
      forceReprocess: true,
    });
  }

  /**
   * Builds an immutable `stock_snapshots` record (`initial_cloudshop`, `periodic_checkpoint`, or
   * `transition_cutover`) covering all allowlisted active CloudShop warehouses and all active
   * non-deleted CloudShop products, strictly respecting Decision Б-1 and migration 0002 triggers.
   */
  public async buildStockSnapshot(
    options: BuildStockSnapshotOptions,
  ): Promise<StockSnapshotBuildResult> {
    const batchSize = Math.max(1, Math.min(options.batchSize ?? DEFAULT_BATCH_SIZE, 1000));
    const lockKey = `stock_snapshot_${options.snapshotType}`;

    const lockRes = await this.repo.withNormalizationLock(lockKey, async () => {
      // Idempotency guard for `initial_cloudshop`: migration 0002 enforces at most one complete
      // initial_cloudshop snapshot (`uq_stock_snapshots_single_complete_initial`).
      if (options.snapshotType === 'initial_cloudshop') {
        const existingInitial = await this.repo.database
          .select()
          .from(stockSnapshots)
          .where(
            and(
              eq(stockSnapshots.snapshotType, 'initial_cloudshop'),
              eq(stockSnapshots.status, 'completed'),
              eq(stockSnapshots.isComplete, true),
            ),
          )
          .limit(1);

        if (existingInitial[0]) {
          const snap = existingInitial[0];
          const whCountRows = await this.repo.database.execute<{ cnt: string }>(sql`
            SELECT COUNT(*)::text AS cnt
            FROM stock_snapshot_warehouses
            WHERE snapshot_id = ${snap.id}
          `);
          return {
            snapshotId: snap.id,
            snapshotType: 'initial_cloudshop' as const,
            status: 'completed' as const,
            isComplete: snap.isComplete,
            isActiveBaseline: snap.isActiveBaseline,
            sourcePaginationCompleted: snap.sourcePaginationCompleted,
            warehousesCount: Number(whCountRows.rows[0]?.cnt ?? 0),
            processedItemsCount: snap.processedItemsCount,
            validItemsCount: snap.validItemsCount,
            unknownStockItemsCount: snap.unknownStockItemsCount,
            missingItemsCount: snap.missingItemsCount,
            errorItemsCount: snap.errorItemsCount,
          };
        }
      }

      const settings = await this.repo.loadNormalizationSettings();
      const targetWarehouses = await this.loadAllowlistedActiveWarehouses(settings);
      const paginationInfo = await this.repo.getIngestionStreamPaginationInfo('products_full');
      const sourcePaginationCompleted =
        options.sourcePaginationCompletedOverride !== undefined
          ? options.sourcePaginationCompletedOverride
          : paginationInfo.paginationCompleted;

      // Cancel any abandoned `in_progress` snapshot of the same type cleanly with exact DB counts
      // before creating a new `in_progress` snapshot (required by uq_stock_snapshots_single_in_progress_per_type).
      await this.cancelStaleInProgressSnapshots(options.snapshotType);

      // Count active non-deleted CloudShop products to set `expected_items_count`
      const activeProductsCountRes = await this.repo.database.execute<{ cnt: string }>(sql`
        SELECT COUNT(*)::text AS cnt
        FROM products p
        INNER JOIN product_external_links pel
          ON pel.product_id = p.id
         AND pel.source = 'cloudshop'
        WHERE p.is_active = TRUE
          AND p.is_deleted_externally = FALSE
          AND p.archived_at IS NULL
      `);
      const activeProductsCount = Number(activeProductsCountRes.rows[0]?.cnt ?? 0);
      const expectedItemsCount = activeProductsCount * targetWarehouses.length;

      // Step 1: Create snapshot strictly as `in_progress` (enforced by trg_stock_snapshots_protect_finalized)
      const insertedSnapshots = await this.repo.database
        .insert(stockSnapshots)
        .values({
          snapshotType: options.snapshotType,
          status: 'in_progress',
          source: 'cloudshop',
          startedAt: this.now(),
          completedAt: null,
          sourcePaginationCompleted,
          isComplete: false,
          isActiveBaseline: false,
          expectedItemsCount,
          processedItemsCount: 0,
          validItemsCount: 0,
          unknownStockItemsCount: 0,
          missingItemsCount: 0,
          errorItemsCount: 0,
          syncRunId: options.syncRunId ?? paginationInfo.lastSyncRunId ?? null,
          createdByUserId: options.createdByUserId ?? null,
          note: options.note ?? null,
        })
        .returning({ id: stockSnapshots.id });

      const snapshotId = insertedSnapshots[0]!.id;

      // If there are no allowlisted warehouses, we cannot complete the snapshot (trigger requires >= 1 warehouse)
      if (targetWarehouses.length === 0) {
        const completedAt = options.completedAtOverride ?? this.now();
        await this.repo.database
          .update(stockSnapshots)
          .set({
            status: 'completed_with_errors',
            completedAt,
            isComplete: false,
            isActiveBaseline: false,
            note:
              options.note ??
              'No active allowlisted CloudShop warehouses configured; snapshot cannot be completed',
            updatedAt: completedAt,
          })
          .where(eq(stockSnapshots.id, snapshotId));

        return {
          snapshotId,
          snapshotType: options.snapshotType,
          status: 'completed_with_errors' as const,
          isComplete: false,
          isActiveBaseline: false,
          sourcePaginationCompleted,
          warehousesCount: 0,
          processedItemsCount: 0,
          validItemsCount: 0,
          unknownStockItemsCount: 0,
          missingItemsCount: 0,
          errorItemsCount: 0,
        };
      }

      // Step 2: Insert snapshot warehouses BEFORE items (composite FK fk_stock_snapshot_items_scope)
      await this.repo.database
        .insert(stockSnapshotWarehouses)
        .values(
          targetWarehouses.map((wh) => ({
            snapshotId,
            warehouseId: wh.id,
          })),
        )
        .onConflictDoNothing();

      // Step 3: Stream active non-deleted CloudShop products in keyset batches (ORDER BY p.id ASC)
      let lastProductId: string | null = null;
      let processedItemsCount = 0;
      let validItemsCount = 0;
      let unknownStockItemsCount = 0;
      let missingItemsCount = 0;
      let errorItemsCount = 0;

      while (true) {
        const productRows = await this.fetchActiveCloudShopProductsBatch(lastProductId, batchSize);
        if (productRows.length === 0) break;

        const externalIds = productRows.map((p) => p.externalId);
        const canonicalMap = await this.fetchCanonicalProductRawMap(externalIds);

        const snapshotItemRows: Array<typeof stockSnapshotItems.$inferInsert> = [];
        const balanceInputs: Array<{
          warehouseId: string;
          productId: string;
          qty: string | null;
          externalSyncStatus: InventorySyncStatus;
          syncedAt: Date | null;
          note: string | null;
        }> = [];
        let batchProcessed = 0;
        let batchValid = 0;
        let batchUnknown = 0;
        let batchMissing = 0;
        let batchError = 0;

        for (const prod of productRows) {
          const raw = canonicalMap.get(prod.externalId);

          if (!raw) {
            // Product exists in ERP catalog without a raw record in cloudshop_raw_records
            for (const wh of targetWarehouses) {
              snapshotItemRows.push({
                snapshotId,
                warehouseId: wh.id,
                productId: prod.productId,
                qty: null,
                captureStatus: 'missing_product_in_payload',
                unitCost: prod.lastCost,
                rawPayloadId: null,
                note: `No cloudshop_raw_records row found for external_id=${prod.externalId}`,
              });

              balanceInputs.push({
                warehouseId: wh.id,
                productId: prod.productId,
                qty: null,
                externalSyncStatus: 'missing_in_payload',
                syncedAt: null,
                note: `Missing product payload in CloudShop snapshot ${snapshotId}`,
              });

              batchProcessed += 1;
              batchMissing += 1;
            }
            continue;
          }

          const evaluated = evaluateProductStockForWarehouses(raw.rawPayload, targetWarehouses);
          const rawSyncedAt =
            resolveRawUpdatedAt(raw, settings.accountTimezoneOffsetSeconds) ?? raw.receivedAt;
          const unitCost =
            prod.lastCost ??
            toMoneyString(raw.rawPayload['cost']) ??
            toMoneyString(raw.rawPayload['purchase']);

          for (const state of evaluated) {
            snapshotItemRows.push({
              snapshotId,
              warehouseId: state.warehouseId,
              productId: prod.productId,
              qty: state.captureStatus === 'ok' ? state.qty : null,
              captureStatus: state.captureStatus,
              unitCost,
              rawPayloadId: raw.id,
              note: state.note,
            });

            balanceInputs.push({
              warehouseId: state.warehouseId,
              productId: prod.productId,
              qty: state.captureStatus === 'ok' ? state.qty : null,
              externalSyncStatus: state.externalSyncStatus,
              syncedAt: state.captureStatus === 'ok' ? rawSyncedAt : null,
              note: state.note,
            });

            batchProcessed += 1;
            if (state.captureStatus === 'ok') {
              batchValid += 1;
            } else if (state.captureStatus === 'stock_unknown') {
              batchUnknown += 1;
            } else if (
              state.captureStatus === 'missing_warehouse_in_payload' ||
              state.captureStatus === 'missing_product_in_payload'
            ) {
              batchMissing += 1;
            } else {
              batchError += 1;
            }
          }
        }

        await this.repo.database.transaction(async (tx) => {
          for (const chunk of chunkArray(snapshotItemRows, BULK_CHUNK_SIZE)) {
            await tx.insert(stockSnapshotItems).values(chunk);
          }
          await this.upsertInventoryBalancesBatchSafe(tx, balanceInputs);
        });

        processedItemsCount += batchProcessed;
        validItemsCount += batchValid;
        unknownStockItemsCount += batchUnknown;
        missingItemsCount += batchMissing;
        errorItemsCount += batchError;

        lastProductId = productRows[productRows.length - 1]!.productId;
        if (productRows.length < batchSize) break;
      }

      // Step 4: Evaluate completeness & baseline activation strictly per Decision Б-1
      // - `initial_cloudshop`: complete when sourcePaginationCompleted && missing === 0 && error === 0
      //   && processed === expected (unknown_stock_items_count > 0 is ALLOWED).
      // - `transition_cutover`: complete ONLY when above holds AND unknown_stock_items_count === 0.
      // - `periodic_checkpoint`: complete when above holds, NEVER activates as baseline.
      const baseConditionsMet =
        sourcePaginationCompleted &&
        missingItemsCount === 0 &&
        errorItemsCount === 0 &&
        processedItemsCount === expectedItemsCount;

      const isComplete =
        options.snapshotType === 'transition_cutover'
          ? baseConditionsMet && unknownStockItemsCount === 0
          : baseConditionsMet;

      const finalStatus: 'completed' | 'completed_with_errors' = isComplete
        ? 'completed'
        : 'completed_with_errors';

      const shouldActivateBaseline =
        isComplete &&
        (options.snapshotType === 'initial_cloudshop' ||
          options.snapshotType === 'transition_cutover');

      const completedAt = options.completedAtOverride ?? this.now();

      await this.repo.database.transaction(async (tx) => {
        // Deactivate any previous active baseline before activating the new one
        // (required by uq_stock_snapshots_single_active_baseline)
        if (shouldActivateBaseline) {
          await tx
            .update(stockSnapshots)
            .set({
              isActiveBaseline: false,
              updatedAt: completedAt,
            })
            .where(eq(stockSnapshots.isActiveBaseline, true));
        }

        await tx
          .update(stockSnapshots)
          .set({
            status: finalStatus,
            completedAt,
            sourcePaginationCompleted,
            isComplete,
            isActiveBaseline: shouldActivateBaseline,
            expectedItemsCount,
            processedItemsCount,
            validItemsCount,
            unknownStockItemsCount,
            missingItemsCount,
            errorItemsCount,
            updatedAt: completedAt,
          })
          .where(eq(stockSnapshots.id, snapshotId));

        // When a baseline becomes active, align `inventory_balances.ledger_qty` with
        // baseline_qty + SUM(stock_movements.qty_delta WHERE occurred_at > completedAt)
        if (shouldActivateBaseline) {
          await this.syncLedgerBalancesFromActiveBaseline(tx, snapshotId, completedAt);
        }
      });

      logger.info('CloudShop stock snapshot finalized', {
        snapshotId,
        snapshotType: options.snapshotType,
        status: finalStatus,
        isComplete,
        isActiveBaseline: shouldActivateBaseline,
        processedItemsCount,
        validItemsCount,
        unknownStockItemsCount,
        missingItemsCount,
        errorItemsCount,
      });

      return {
        snapshotId,
        snapshotType: options.snapshotType,
        status: finalStatus,
        isComplete,
        isActiveBaseline: shouldActivateBaseline,
        sourcePaginationCompleted,
        warehousesCount: targetWarehouses.length,
        processedItemsCount,
        validItemsCount,
        unknownStockItemsCount,
        missingItemsCount,
        errorItemsCount,
      };
    });

    if (!lockRes.acquired) {
      return {
        snapshotId: '',
        snapshotType: options.snapshotType,
        status: 'cancelled',
        isComplete: false,
        isActiveBaseline: false,
        sourcePaginationCompleted: false,
        warehousesCount: 0,
        processedItemsCount: 0,
        validItemsCount: 0,
        unknownStockItemsCount: 0,
        missingItemsCount: 0,
        errorItemsCount: 0,
        skippedLocked: true,
      };
    }

    return lockRes.value;
  }

  /**
   * Aligns `inventory_balances.ledger_qty` with the newly activated baseline snapshot:
   * `ledger_qty = baseline_item.qty + COALESCE(SUM(stock_movements.qty_delta WHERE occurred_at > baseline.completed_at), 0)`.
   * Historical pre-baseline movements (`occurred_at <= completedAt`) are intentionally excluded to prevent double-counting.
   */
  private async syncLedgerBalancesFromActiveBaseline(
    tx: DbExecutor,
    snapshotId: string,
    baselineCompletedAt: Date,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE inventory_balances ib
      SET
        ledger_qty = ssi.qty + COALESCE(post_mov.delta_sum, 0),
        updated_at = ${baselineCompletedAt}
      FROM stock_snapshot_items ssi
      LEFT JOIN (
        SELECT
          warehouse_id,
          product_id,
          SUM(qty_delta) AS delta_sum
        FROM stock_movements
        WHERE occurred_at > ${baselineCompletedAt}
        GROUP BY warehouse_id, product_id
      ) post_mov
        ON post_mov.warehouse_id = ssi.warehouse_id
       AND post_mov.product_id = ssi.product_id
      WHERE ssi.snapshot_id = ${snapshotId}
        AND ssi.capture_status = 'ok'
        AND ssi.qty IS NOT NULL
        AND ib.warehouse_id = ssi.warehouse_id
        AND ib.product_id = ssi.product_id
    `);
  }

  private async processStocksBatchUniqueWithFallback(
    batch: RawRecordRow[],
    ctx: {
      settings: CloudShopNormalizationSettings;
      targetWarehouses: TargetWarehouseRow[];
      canonicalMap: ReadonlyMap<string, RawRecordRow>;
      productLinksMap: ReadonlyMap<
        string,
        { productId: string; isActive: boolean; isDeletedExternally: boolean }
      >;
      reconcileSyncRunId: string | null;
      forceReprocess: boolean;
    },
  ): Promise<{
    scanned: number;
    processed: number;
    skippedUnchanged: number;
    warnings: number;
    failed: number;
  }> {
    const balanceInputs: Array<{
      warehouseId: string;
      productId: string;
      qty: string | null;
      externalSyncStatus: InventorySyncStatus;
      syncedAt: Date | null;
      note: string | null;
    }> = [];
    const importInputs: ImportResultWriteInput[] = [];

    let processed = 0;
    let skippedUnchanged = 0;
    let warnings = 0;
    let failed = 0;

    for (const raw of batch) {
      const syncRunId = ctx.reconcileSyncRunId ?? raw.syncRunId;
      const productLink = ctx.productLinksMap.get(raw.externalId) ?? null;
      const canonicalRaw = ctx.canonicalMap.get(raw.externalId) ?? raw;

      if (!productLink) {
        importInputs.push({
          rawRecordId: raw.id,
          syncRunId,
          targetEntityType: 'inventory_balance',
          targetEntityId: null,
          processingStatus: 'failed',
          errorCode: 'product_not_found',
          errorMessage: `Product with CloudShop external_id=${raw.externalId} has not been normalized yet`,
        });
        failed += 1;
        continue;
      }

      const rawUpdatedAt = resolveRawUpdatedAt(raw, ctx.settings.accountTimezoneOffsetSeconds);
      const canonicalUpdatedAt = resolveRawUpdatedAt(
        canonicalRaw,
        ctx.settings.accountTimezoneOffsetSeconds,
      );

      if (
        canonicalRaw.id !== raw.id &&
        rawUpdatedAt &&
        canonicalUpdatedAt &&
        rawUpdatedAt.getTime() < canonicalUpdatedAt.getTime()
      ) {
        importInputs.push({
          rawRecordId: raw.id,
          syncRunId,
          targetEntityType: 'inventory_balance',
          targetEntityId: productLink.productId,
          processingStatus: 'skipped_unchanged',
          warnings: [
            {
              code: 'stale_stock_raw_record',
              message: 'Skipped older product raw record in favor of newer canonical stock payload',
              meta: { canonicalRawId: canonicalRaw.id },
            },
          ],
        });
        skippedUnchanged += 1;
        continue;
      }

      const effectiveRaw = canonicalRaw;
      const effectiveSyncedAt =
        resolveRawUpdatedAt(effectiveRaw, ctx.settings.accountTimezoneOffsetSeconds) ??
        effectiveRaw.receivedAt;
      const evaluated = evaluateProductStockForWarehouses(
        effectiveRaw.rawPayload,
        ctx.targetWarehouses,
      );

      const allWarnings: NormalizationWarning[] = [];
      let hasInvalidPayload = false;
      let hasMissingWarehouse = false;
      let hasUnknownStock = false;

      for (const state of evaluated) {
        balanceInputs.push({
          warehouseId: state.warehouseId,
          productId: productLink.productId,
          qty: state.captureStatus === 'ok' ? state.qty : null,
          externalSyncStatus: state.externalSyncStatus,
          syncedAt: state.captureStatus === 'ok' ? effectiveSyncedAt : null,
          note: state.note,
        });

        allWarnings.push(...state.warnings);
        if (state.captureStatus === 'invalid_payload') hasInvalidPayload = true;
        if (state.captureStatus === 'missing_warehouse_in_payload') hasMissingWarehouse = true;
        if (state.captureStatus === 'stock_unknown') hasUnknownStock = true;
      }

      if (effectiveRaw.id !== raw.id) {
        allWarnings.push({
          code: 'resolved_via_detailed_raw_version',
          message: 'Resolved stock using detailed CloudShop product raw payload at latest timestamp',
          meta: { canonicalRawId: effectiveRaw.id },
        });
      }

      const processingStatus: CloudShopImportProcessingStatus =
        hasInvalidPayload || hasMissingWarehouse || hasUnknownStock || allWarnings.length > 0
          ? 'warning'
          : 'processed';

      importInputs.push({
        rawRecordId: raw.id,
        syncRunId,
        targetEntityType: 'inventory_balance',
        targetEntityId: productLink.productId,
        processingStatus,
        warnings: allWarnings.length > 0 ? allWarnings : null,
      });

      if (processingStatus === 'warning') warnings += 1;
      else processed += 1;
    }

    try {
      await this.repo.database.transaction(async (tx) => {
        await this.upsertInventoryBalancesBatchSafe(tx, balanceInputs);
        await this.repo.recordImportResultsBatch(importInputs, tx);
      });
      return {
        scanned: batch.length,
        processed,
        skippedUnchanged,
        warnings,
        failed,
      };
    } catch (bulkErr) {
      logger.warn('CloudShop stock bulk batch failed; falling back to per-record normalization', {
        batchSize: batch.length,
        error: bulkErr,
      });
    }

    let fbProcessed = 0;
    let fbSkipped = 0;
    let fbWarnings = 0;
    let fbFailed = 0;
    for (const raw of batch) {
      const status = await this.processSingleStockRawRecord(raw, {
        settings: ctx.settings,
        targetWarehouses: ctx.targetWarehouses,
        canonicalRaw: ctx.canonicalMap.get(raw.externalId) ?? raw,
        productLink: ctx.productLinksMap.get(raw.externalId) ?? null,
        reconcileSyncRunId: ctx.reconcileSyncRunId,
        forceReprocess: ctx.forceReprocess,
      });
      if (status === 'processed') fbProcessed += 1;
      else if (status === 'skipped_unchanged') fbSkipped += 1;
      else if (status === 'warning') fbWarnings += 1;
      else fbFailed += 1;
    }

    return {
      scanned: batch.length,
      processed: fbProcessed,
      skippedUnchanged: fbSkipped,
      warnings: fbWarnings,
      failed: fbFailed,
    };
  }

  private async processSingleStockRawRecord(
    raw: RawRecordRow,
    ctx: {
      settings: CloudShopNormalizationSettings;
      targetWarehouses: TargetWarehouseRow[];
      canonicalRaw: RawRecordRow;
      productLink: { productId: string; isActive: boolean; isDeletedExternally: boolean } | null;
      reconcileSyncRunId: string | null;
      forceReprocess: boolean;
    },
  ): Promise<CloudShopImportProcessingStatus> {
    const syncRunId = ctx.reconcileSyncRunId ?? raw.syncRunId;

    if (ctx.targetWarehouses.length === 0) {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId,
        targetEntityType: 'inventory_balance',
        targetEntityId: null,
        processingStatus: 'failed',
        errorCode: 'no_allowlisted_warehouses',
        errorMessage: 'No active allowlisted CloudShop warehouses found in ERP',
      });
      return 'failed';
    }

    if (!ctx.productLink) {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId,
        targetEntityType: 'inventory_balance',
        targetEntityId: null,
        processingStatus: 'failed',
        errorCode: 'product_not_found',
        errorMessage: `Product with CloudShop external_id=${raw.externalId} has not been normalized yet`,
      });
      return 'failed';
    }

    // If a strictly newer canonical version exists for this external_id, skip applying stale stock
    const rawUpdatedAt = resolveRawUpdatedAt(raw, ctx.settings.accountTimezoneOffsetSeconds);
    const canonicalUpdatedAt = resolveRawUpdatedAt(
      ctx.canonicalRaw,
      ctx.settings.accountTimezoneOffsetSeconds,
    );

    if (
      ctx.canonicalRaw.id !== raw.id &&
      rawUpdatedAt &&
      canonicalUpdatedAt &&
      rawUpdatedAt.getTime() < canonicalUpdatedAt.getTime()
    ) {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId,
        targetEntityType: 'inventory_balance',
        targetEntityId: ctx.productLink.productId,
        processingStatus: 'skipped_unchanged',
        warnings: [
          {
            code: 'stale_stock_raw_record',
            message: 'Skipped older product raw record in favor of newer canonical stock payload',
            meta: { canonicalRawId: ctx.canonicalRaw.id },
          },
        ],
      });
      return 'skipped_unchanged';
    }

    // If current raw has stock: [] / null, and a detailed GET /product/{id} raw record exists at the
    // same (or newer) external_updated_at, use the canonical detailed stock map without overwriting with unknown!
    const effectiveRaw = ctx.canonicalRaw;
    const effectiveSyncedAt =
      resolveRawUpdatedAt(effectiveRaw, ctx.settings.accountTimezoneOffsetSeconds) ??
      effectiveRaw.receivedAt;

    const evaluated = evaluateProductStockForWarehouses(
      effectiveRaw.rawPayload,
      ctx.targetWarehouses,
    );

    const allWarnings: NormalizationWarning[] = [];
    let hasInvalidPayload = false;
    let hasMissingWarehouse = false;
    let hasUnknownStock = false;

    await this.repo.database.transaction(async (tx) => {
      for (const state of evaluated) {
        await this.upsertInventoryBalanceSafe(tx, {
          warehouseId: state.warehouseId,
          productId: ctx.productLink!.productId,
          qty: state.captureStatus === 'ok' ? state.qty : null,
          externalSyncStatus: state.externalSyncStatus,
          syncedAt: state.captureStatus === 'ok' ? effectiveSyncedAt : null,
          note: state.note,
        });

        allWarnings.push(...state.warnings);
        if (state.captureStatus === 'invalid_payload') hasInvalidPayload = true;
        if (state.captureStatus === 'missing_warehouse_in_payload') hasMissingWarehouse = true;
        if (state.captureStatus === 'stock_unknown') hasUnknownStock = true;
      }
    });

    if (effectiveRaw.id !== raw.id) {
      allWarnings.push({
        code: 'resolved_via_detailed_raw_version',
        message: 'Resolved stock using detailed CloudShop product raw payload at latest timestamp',
        meta: { canonicalRawId: effectiveRaw.id },
      });
    }

    const processingStatus: CloudShopImportProcessingStatus =
      hasInvalidPayload || hasMissingWarehouse || hasUnknownStock || allWarnings.length > 0
        ? 'warning'
        : 'processed';

    await this.repo.recordImportResult({
      rawRecordId: raw.id,
      syncRunId,
      targetEntityType: 'inventory_balance',
      targetEntityId: ctx.productLink.productId,
      processingStatus,
      warnings: allWarnings.length > 0 ? allWarnings : null,
    });

    return processingStatus;
  }

  /**
   * Anti-zeroing upsert into `inventory_balances`:
   * - When `externalSyncStatus === 'ok'` and `qty !== null`: updates `physical_qty`, `external_sync_status = 'ok'`, `external_synced_at`.
   * - When `externalSyncStatus !== 'ok'` (`unknown`, `missing_in_payload`, `invalid_payload`):
   *   - If row exists: preserves previously confirmed `physical_qty` and `external_synced_at`, updates ONLY `external_sync_status`, `external_sync_note`, `updated_at`.
   *   - If row does not exist: inserts row with default `physical_qty = '0.000'`, `external_synced_at = NULL`, `external_sync_status = input.externalSyncStatus`.
   */
  private async upsertInventoryBalanceSafe(
    tx: DbExecutor,
    input: {
      warehouseId: string;
      productId: string;
      qty: string | null;
      externalSyncStatus: InventorySyncStatus;
      syncedAt: Date | null;
      note: string | null;
    },
  ): Promise<void> {
    const now = this.now();

    if (input.externalSyncStatus === 'ok' && input.qty !== null) {
      await tx
        .insert(inventoryBalances)
        .values({
          warehouseId: input.warehouseId,
          productId: input.productId,
          physicalQty: input.qty,
          ledgerQty: '0.000',
          reservedQty: '0.000',
          pendingExternalOutflowQty: '0.000',
          externalSyncedAt: input.syncedAt ?? now,
          externalSyncStatus: 'ok',
          externalSyncNote: input.note,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [inventoryBalances.warehouseId, inventoryBalances.productId],
          set: {
            physicalQty: input.qty,
            externalSyncedAt: input.syncedAt ?? now,
            externalSyncStatus: 'ok',
            externalSyncNote: input.note,
            updatedAt: now,
          },
        });
      return;
    }

    // Non-ok status: NEVER overwrite an existing `physical_qty` or `external_synced_at`!
    await tx
      .insert(inventoryBalances)
      .values({
        warehouseId: input.warehouseId,
        productId: input.productId,
        physicalQty: '0.000',
        ledgerQty: '0.000',
        reservedQty: '0.000',
        pendingExternalOutflowQty: '0.000',
        externalSyncedAt: null,
        externalSyncStatus: input.externalSyncStatus,
        externalSyncNote: input.note,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [inventoryBalances.warehouseId, inventoryBalances.productId],
        set: {
          externalSyncStatus: input.externalSyncStatus,
          externalSyncNote: input.note,
          updatedAt: now,
        },
      });
  }

  /**
   * Batch version of `upsertInventoryBalanceSafe` with identical anti-zeroing semantics:
   * - `ok` rows update `physical_qty`, `external_synced_at`, `external_sync_status = 'ok'`, `external_sync_note`;
   * - non-`ok` rows NEVER overwrite existing `physical_qty` or `external_synced_at`.
   */
  private async upsertInventoryBalancesBatchSafe(
    tx: DbExecutor,
    inputs: Array<{
      warehouseId: string;
      productId: string;
      qty: string | null;
      externalSyncStatus: InventorySyncStatus;
      syncedAt: Date | null;
      note: string | null;
    }>,
  ): Promise<void> {
    if (inputs.length === 0) return;

    const now = this.now();
    const okRows: Array<typeof inventoryBalances.$inferInsert> = [];
    const nonOkRows: Array<typeof inventoryBalances.$inferInsert> = [];

    for (const input of inputs) {
      if (input.externalSyncStatus === 'ok' && input.qty !== null) {
        okRows.push({
          warehouseId: input.warehouseId,
          productId: input.productId,
          physicalQty: input.qty,
          ledgerQty: '0.000',
          reservedQty: '0.000',
          pendingExternalOutflowQty: '0.000',
          externalSyncedAt: input.syncedAt ?? now,
          externalSyncStatus: 'ok',
          externalSyncNote: input.note,
          updatedAt: now,
        });
      } else {
        nonOkRows.push({
          warehouseId: input.warehouseId,
          productId: input.productId,
          physicalQty: '0.000',
          ledgerQty: '0.000',
          reservedQty: '0.000',
          pendingExternalOutflowQty: '0.000',
          externalSyncedAt: null,
          externalSyncStatus: input.externalSyncStatus,
          externalSyncNote: input.note,
          updatedAt: now,
        });
      }
    }

    for (const chunk of chunkArray(okRows, BULK_CHUNK_SIZE)) {
      await tx
        .insert(inventoryBalances)
        .values(chunk)
        .onConflictDoUpdate({
          target: [inventoryBalances.warehouseId, inventoryBalances.productId],
          set: {
            physicalQty: sql`excluded.physical_qty`,
            externalSyncedAt: sql`excluded.external_synced_at`,
            externalSyncStatus: 'ok',
            externalSyncNote: sql`excluded.external_sync_note`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }

    for (const chunk of chunkArray(nonOkRows, BULK_CHUNK_SIZE)) {
      await tx
        .insert(inventoryBalances)
        .values(chunk)
        .onConflictDoUpdate({
          target: [inventoryBalances.warehouseId, inventoryBalances.productId],
          set: {
            externalSyncStatus: sql`excluded.external_sync_status`,
            externalSyncNote: sql`excluded.external_sync_note`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }
  }

  /**
   * Loads active CloudShop warehouses filtered strictly by `cloudshop_warehouse_allowlist`
   * when configured.
   */
  private async loadAllowlistedActiveWarehouses(
    settings: CloudShopNormalizationSettings,
  ): Promise<TargetWarehouseRow[]> {
    const conditions = [eq(warehouses.source, 'cloudshop'), eq(warehouses.isActive, true)];
    if (settings.warehouseAllowlist.length > 0) {
      conditions.push(inArray(warehouses.externalId, settings.warehouseAllowlist));
    }

    const rows = await this.repo.database
      .select({
        id: warehouses.id,
        externalId: warehouses.externalId,
        name: warehouses.name,
      })
      .from(warehouses)
      .where(and(...conditions))
      .orderBy(asc(warehouses.id));

    return rows
      .filter((r): r is { id: string; externalId: string; name: string } => r.externalId !== null)
      .map((r) => ({ id: r.id, externalId: r.externalId, name: r.name }));
  }

  /**
   * Fetches canonical latest `product` raw records for a batch of `external_id`s.
   * Ordering priority:
   * 1. `external_updated_at DESC NULLS LAST` (never reverts to an older timestamp);
   * 2. At the SAME `external_updated_at`, prefers a detailed JSON object `stock: { ... }`
   *    (from point `GET /product/{id}`) over `stock: []` or `stock: null` (from `GET /product` list);
   * 3. `received_at DESC, id DESC`.
   */
  private async fetchCanonicalProductRawMap(
    externalIds: string[],
  ): Promise<Map<string, RawRecordRow>> {
    const result = new Map<string, RawRecordRow>();
    if (externalIds.length === 0) return result;

    const uniqueIds = Array.from(new Set(externalIds));
    const idParams = sql.join(
      uniqueIds.map((id) => sql`${id}`),
      sql`, `,
    );

    const res = await this.repo.database.execute<{
      id: string;
      source: string;
      entity_type: string;
      external_id: string;
      payload_hash: string;
      raw_payload: unknown;
      external_updated_at: Date | string | null;
      sync_run_id: string;
      received_at: Date | string;
    }>(sql`
      SELECT DISTINCT ON (external_id)
        id,
        source,
        entity_type,
        external_id,
        payload_hash,
        raw_payload,
        external_updated_at,
        sync_run_id,
        received_at
      FROM cloudshop_raw_records
      WHERE source = 'cloudshop'
        AND entity_type = 'product'
        AND external_id IN (${idParams})
      ORDER BY
        external_id,
        external_updated_at DESC NULLS LAST,
        CASE WHEN jsonb_typeof(raw_payload->'stock') = 'object' THEN 0 ELSE 1 END ASC,
        received_at DESC,
        id DESC
    `);

    for (const row of res.rows) {
      result.set(row.external_id, mapRawRowFromSql(row));
    }
    return result;
  }

  private async loadProductLinksByExternalIds(
    externalIds: string[],
  ): Promise<Map<string, { productId: string; isActive: boolean; isDeletedExternally: boolean }>> {
    const map = new Map<
      string,
      { productId: string; isActive: boolean; isDeletedExternally: boolean }
    >();
    if (externalIds.length === 0) return map;

    const uniqueIds = Array.from(new Set(externalIds));
    const rows = await this.repo.database
      .select({
        externalId: productExternalLinks.externalId,
        productId: products.id,
        isActive: products.isActive,
        isDeletedExternally: products.isDeletedExternally,
      })
      .from(productExternalLinks)
      .innerJoin(products, eq(products.id, productExternalLinks.productId))
      .where(
        and(
          eq(productExternalLinks.source, 'cloudshop'),
          inArray(productExternalLinks.externalId, uniqueIds),
        ),
      );

    for (const row of rows) {
      map.set(row.externalId, {
        productId: row.productId,
        isActive: row.isActive,
        isDeletedExternally: row.isDeletedExternally,
      });
    }
    return map;
  }

  private async fetchActiveCloudShopProductsBatch(
    afterProductId: string | null,
    limit: number,
  ): Promise<Array<{ productId: string; externalId: string; lastCost: string | null }>> {
    const baseConditions = [
      eq(productExternalLinks.source, 'cloudshop'),
      eq(products.isActive, true),
      eq(products.isDeletedExternally, false),
      sql`${products.archivedAt} IS NULL`,
    ];

    if (afterProductId) {
      baseConditions.push(gt(products.id, afterProductId));
    }

    const rows = await this.repo.database
      .select({
        productId: products.id,
        externalId: productExternalLinks.externalId,
        lastCost: products.lastCost,
      })
      .from(products)
      .innerJoin(productExternalLinks, eq(productExternalLinks.productId, products.id))
      .where(and(...baseConditions))
      .orderBy(asc(products.id))
      .limit(limit);

    return rows;
  }

  /**
   * Cancels any abandoned `in_progress` snapshots of a given type with exact DB item counts
   * so `trg_stock_snapshots_protect_finalized` accepts the cancellation transition cleanly.
   */
  private async cancelStaleInProgressSnapshots(snapshotType: StockSnapshotType): Promise<void> {
    const staleRows = await this.repo.database
      .select({ id: stockSnapshots.id })
      .from(stockSnapshots)
      .where(
        and(
          eq(stockSnapshots.snapshotType, snapshotType),
          eq(stockSnapshots.status, 'in_progress'),
        ),
      );

    for (const stale of staleRows) {
      const countsRes = await this.repo.database.execute<{
        total_cnt: number;
        valid_cnt: number;
        unknown_cnt: number;
        missing_cnt: number;
        error_cnt: number;
      }>(sql`
        SELECT
          COUNT(*)::integer AS total_cnt,
          COUNT(*) FILTER (WHERE capture_status = 'ok')::integer AS valid_cnt,
          COUNT(*) FILTER (WHERE capture_status = 'stock_unknown')::integer AS unknown_cnt,
          COUNT(*) FILTER (WHERE capture_status IN ('missing_warehouse_in_payload', 'missing_product_in_payload'))::integer AS missing_cnt,
          COUNT(*) FILTER (WHERE capture_status = 'invalid_payload')::integer AS error_cnt
        FROM stock_snapshot_items
        WHERE snapshot_id = ${stale.id}
      `);
      const c = countsRes.rows[0]!;
      const now = this.now();

      await this.repo.database
        .update(stockSnapshots)
        .set({
          status: 'cancelled',
          completedAt: now,
          isComplete: false,
          isActiveBaseline: false,
          processedItemsCount: c.total_cnt,
          validItemsCount: c.valid_cnt,
          unknownStockItemsCount: c.unknown_cnt,
          missingItemsCount: c.missing_cnt,
          errorItemsCount: c.error_cnt,
          note: 'Cancelled stale in_progress snapshot before starting a new snapshot run',
          updatedAt: now,
        })
        .where(eq(stockSnapshots.id, stale.id));
    }
  }
}

export function computeExpectedLedgerQty(baselineQty: string, movementDeltas: string[]): string {
  return addDecimalStrings([baselineQty, ...movementDeltas], 3);
}
