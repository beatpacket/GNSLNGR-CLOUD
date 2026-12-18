import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  cloudshopRawRecords,
  customerExternalLinks,
  customers,
  inventoryBalances,
  inventoryDiscrepancies,
  productExternalLinks,
  productPriceHistory,
  products,
  purchaseReceiptItems,
  purchaseReceipts,
  returnItems,
  returns,
  saleItems,
  sales,
  stockAdjustmentItems,
  stockAdjustments,
  stockMovements,
  stockSnapshots,
  suppliers,
  warehouses,
} from '../../db/schema/index.ts';
import type { DbExecutor } from '../../infrastructure/database/pool.ts';
import { logger } from '../../infrastructure/logging/logger.ts';
import { CloudShopNormalizationRepository } from '../../repositories/cloudshop-normalization.repository.ts';
import { parseCloudShopDateTime } from './canonical-json.ts';
import {
  absDecimalString,
  addDecimalStrings,
  compareDecimalStrings,
  computeStockMovementFingerprint,
  isPlainObject,
  matchInventoryMovementsToSaleLines,
  multiplyQtyAndMoney,
  negateDecimalString,
  parsePaymentMethodSummary,
  readTrimmedString,
  subtractDecimalStrings,
  toMoneyString,
  toQtyString,
} from './normalization.parsers.ts';
import {
  CLOUDSHOP_NORMALIZER_VERSION,
  type CloudShopImportProcessingStatus,
  type CloudShopNormalizationSettings,
  type CloudShopNormalizationStreamName,
  type DocumentsNormalizationResult,
  type ImportResultWriteInput,
  type LedgerReconciliationResult,
  type NormalizationKeysetCursor,
  type NormalizationStreamRunResult,
  type NormalizationWarning,
  type RawRecordRow,
} from './normalization.types.ts';
import type { CloudShopRawEntityType } from './raw-ingestion.types.ts';

const DEFAULT_BATCH_SIZE = 200;
const BULK_CHUNK_SIZE = 250;

export interface CloudShopDocumentNormalizerOptions {
  repository?: CloudShopNormalizationRepository;
  now?: () => Date;
}

export interface NormalizeDocumentsOptions {
  batchSize?: number;
  maxBatches?: number;
  reconcileSyncRunId?: string | null;
}

interface ActiveBaselineInfo {
  snapshotId: string;
  completedAt: Date;
}

interface NormalizedDocOutcome {
  status: CloudShopImportProcessingStatus;
  targetEntityType?: string | null;
  targetEntityId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  warnings?: NormalizationWarning[];
}

interface ParsedRawLineItem {
  lineIndex: number;
  externalProductId: string | null;
  productName: string;
  productSku: string | null;
  productType: string | null;
  signedQty: string;
  absQty: string;
  unitPrice: string;
  discountAmount: string;
  lineTotal: string;
}

function extractDocumentOccurredAt(
  payload: Record<string, unknown>,
  raw: RawRecordRow,
  accountTimezoneOffsetSeconds: number,
): Date {
  const timeline = isPlainObject(payload['timeline']) ? payload['timeline'] : null;
  const candidates = [
    timeline?.['processed_at'],
    timeline?.['created_at'],
    payload['processed_at'],
    payload['date'],
    payload['created_at'],
    timeline?.['updated_at'],
    payload['updated_at'],
  ];
  for (const candidate of candidates) {
    const parsed = parseCloudShopDateTime(candidate, accountTimezoneOffsetSeconds);
    if (parsed) return parsed;
  }
  return raw.externalUpdatedAt ?? raw.receivedAt;
}

function extractDocumentStatus(
  payload: Record<string, unknown>,
): 'draft' | 'pending_review' | 'posted' | 'cancelled' {
  if (payload['deleted'] === true) return 'cancelled';
  const rawStatus = readTrimmedString(payload['status'])?.toLowerCase();
  if (!rawStatus) return 'posted';
  if (rawStatus === 'completed' || rawStatus === 'posted' || rawStatus === 'done') return 'posted';
  if (rawStatus === 'cancelled' || rawStatus === 'canceled' || rawStatus === 'deleted') {
    return 'cancelled';
  }
  if (rawStatus === 'draft') return 'draft';
  if (rawStatus === 'pending' || rawStatus === 'pending_review') return 'pending_review';
  return 'posted';
}

function extractStoreExternalId(payload: Record<string, unknown>): string | null {
  const refs = isPlainObject(payload['references']) ? payload['references'] : null;
  const fromRefs = readTrimmedString(refs?.['store']);
  if (fromRefs) return fromRefs;
  return (
    readTrimmedString(payload['_store']) ??
    readTrimmedString(payload['store_id']) ??
    (isPlainObject(payload['store'])
      ? readTrimmedString(payload['store']['id'] ?? payload['store']['_id'])
      : readTrimmedString(payload['store']))
  );
}

function extractRawLineItems(payload: Record<string, unknown>): ParsedRawLineItem[] {
  const rawLines = Array.isArray(payload['line_items'])
    ? payload['line_items']
    : Array.isArray(payload['positions'])
      ? payload['positions']
      : [];

  const parsed: ParsedRawLineItem[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const item = rawLines[i];
    if (!isPlainObject(item)) continue;

    const legacy = isPlainObject(item['legacy_line']) ? item['legacy_line'] : null;
    const legacyProd = legacy && isPlainObject(legacy['product']) ? legacy['product'] : null;

    const externalProductId =
      readTrimmedString(item['id']) ??
      readTrimmedString(item['product_id']) ??
      readTrimmedString(item['_id']) ??
      readTrimmedString(legacy?.['_id']) ??
      readTrimmedString(legacyProd?.['id']);

    const signedQty =
      toQtyString(item['quantity'] ?? item['qty'] ?? legacy?.['qty']) ?? '0.000';
    const absQty = absDecimalString(signedQty, 3);
    const unitPrice = toMoneyString(item['price'] ?? legacy?.['price']) ?? '0.00';
    const discountAmount = toMoneyString(item['discount'] ?? legacy?.['discount']) ?? '0.00';
    const rawTotal = toMoneyString(item['total_price'] ?? item['sum'] ?? legacy?.['sum']);
    const lineTotal =
      rawTotal !== null ? absDecimalString(rawTotal, 2) : multiplyQtyAndMoney(absQty, unitPrice);

    const productName =
      readTrimmedString(item['name']) ??
      readTrimmedString(legacyProd?.['name']) ??
      externalProductId ??
      `Line #${i + 1}`;
    const productSku =
      readTrimmedString(item['sku']) ??
      readTrimmedString(legacyProd?.['sku']) ??
      readTrimmedString(legacyProd?.['code']);
    const productType = readTrimmedString(legacyProd?.['type'])?.toLowerCase() ?? null;

    parsed.push({
      lineIndex: i,
      externalProductId,
      productName,
      productSku,
      productType,
      signedQty,
      absQty,
      unitPrice,
      discountAmount,
      lineTotal,
    });
  }

  return parsed;
}

function isNonInventoryLineType(productType: string | null): boolean {
  if (!productType) return false;
  return (
    productType === 'service' ||
    productType === 'services' ||
    productType === 'non_inventory' ||
    productType === 'work'
  );
}

/**
 * CloudShop `/sales` endpoint also returns customer return documents tagged with `tags = "return_sales"`
 * (which overlap 1:1 with the dedicated `return_sale` stream). Those records MUST be skipped in
 * `normalize_sales` so they are never written into `sales` or negative `sale` stock movements.
 */
export function isReturnSalePayload(payload: Record<string, unknown>): boolean {
  const rawTags = payload['tags'];
  if (typeof rawTags === 'string') {
    return rawTags.trim().toLowerCase() === 'return_sales';
  }
  if (Array.isArray(rawTags)) {
    return rawTags.some(
      (tag) => typeof tag === 'string' && tag.trim().toLowerCase() === 'return_sales',
    );
  }
  return false;
}

function readObjectOrRefId(value: unknown): string | null {
  if (isPlainObject(value)) {
    return readTrimmedString(value['$id'] ?? value['id'] ?? value['_id']);
  }
  return readTrimmedString(value);
}

function isStoreParty(
  partyObj: Record<string, unknown>,
  storeExtId: string | null,
): boolean {
  const extId = readTrimmedString(partyObj['id'] ?? partyObj['_id']);
  if (storeExtId && extId === storeExtId) return true;
  const kind = readTrimmedString(partyObj['kind'])?.toLowerCase();
  const type = readTrimmedString(partyObj['type'])?.toLowerCase();
  const tags = readTrimmedString(partyObj['tags'])?.toLowerCase();
  if (kind === 'stores' || type === 'stores' || tags === 'stores') return true;
  const legacy = isPlainObject(partyObj['legacy_party']) ? partyObj['legacy_party'] : null;
  const legacyType = readTrimmedString(legacy?.['type'])?.toLowerCase();
  return legacyType === 'stores';
}

function extractSaleCustomerExternalId(
  payload: Record<string, unknown>,
  storeExtId: string | null,
): string | null {
  const customerObj = isPlainObject(payload['customer']) ? payload['customer'] : null;
  if (customerObj && !isStoreParty(customerObj, storeExtId)) {
    const fromCustomer = readTrimmedString(customerObj['id'] ?? customerObj['_id']);
    if (fromCustomer) return fromCustomer;
  }
  const refs = isPlainObject(payload['references']) ? payload['references'] : null;
  const fromRef = readObjectOrRefId(refs?.['contragent_ref']);
  if (fromRef && (!storeExtId || fromRef !== storeExtId)) {
    return fromRef;
  }
  return null;
}

/**
 * In CloudShop API v4 `return_sale`, `payload.customer` holds the STORE receiving the return,
 * while the returning buyer is in `payload.source` (with `kind: "clients"`).
 */
function extractReturnCustomerExternalId(
  payload: Record<string, unknown>,
  storeExtId: string | null,
): string | null {
  const sourceObj = isPlainObject(payload['source']) ? payload['source'] : null;
  if (!sourceObj || isStoreParty(sourceObj, storeExtId)) {
    return null;
  }
  return readTrimmedString(sourceObj['id'] ?? sourceObj['_id']);
}

interface ParsedSupplierParty {
  extId: string;
  name: string | null;
}

/**
 * Extracts supplier identity while guarding against accidentally turning a store party into a supplier.
 */
function extractSupplierPartyInfo(
  rawParty: unknown,
  storeExtId: string | null,
): ParsedSupplierParty | null {
  if (!isPlainObject(rawParty)) return null;
  if (isStoreParty(rawParty, storeExtId)) return null;
  const extId = readTrimmedString(rawParty['id'] ?? rawParty['_id']);
  if (!extId) return null;
  const name = readTrimmedString(rawParty['name']);
  return { extId, name };
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (items.length === 0) return [];
  if (items.length <= chunkSize) return [items];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Splits a batch into ordered waves where every `externalId` appears at most once per wave.
 * For typical batches (all distinct externalIds) this returns a single wave `[records]`;
 * when duplicate raw versions of the same document arrive in the same batch, later versions
 * execute in subsequent waves after earlier versions have persisted, preserving exact sequential semantics.
 */
function partitionRecordsByUniqueExternalId(records: RawRecordRow[]): RawRecordRow[][] {
  const waves: RawRecordRow[][] = [];
  let currentWave: RawRecordRow[] = [];
  let seen = new Set<string>();

  for (const raw of records) {
    if (seen.has(raw.externalId)) {
      waves.push(currentWave);
      currentWave = [raw];
      seen = new Set([raw.externalId]);
    } else {
      currentWave.push(raw);
      seen.add(raw.externalId);
    }
  }
  if (currentWave.length > 0) {
    waves.push(currentWave);
  }
  return waves;
}

interface ExistingDocRow {
  id: string;
  externalId: string;
  status: string;
  rawPayloadId: string | null;
}

interface BatchWaveContext {
  settings: CloudShopNormalizationSettings;
  activeBaseline: ActiveBaselineInfo | null;
  warehousesByExternalId: Map<string, string>;
  resolveSyncRunId: (raw: RawRecordRow) => string;
}

interface BulkStockMovementInput {
  warehouseId: string;
  productId: string;
  movementType:
    | 'purchase_receipt'
    | 'sale'
    | 'customer_return'
    | 'supplier_return'
    | 'write_off'
    | 'adjustment';
  qtyDelta: string;
  unitCost: string | null;
  costSource: 'cloudshop_movement' | 'purchase_doc' | 'unknown';
  unitPrice: string | null;
  occurredAt: Date;
  documentType: 'sale' | 'purchase_receipt' | 'return' | 'stock_adjustment';
  documentId: string;
  documentItemId: string;
  externalId: string;
  rawPayloadId: string;
  externalQtyBefore: string | null;
  externalQtyAfter: string | null;
}

interface BulkPriceHistoryInput {
  productId: string;
  priceType: 'purchase' | 'cost';
  price: string;
  currency: string;
  effectiveFrom: Date;
  sourceDocumentType: 'purchase_receipt' | 'sale';
  sourceDocumentId: string;
  isFromExistingDoc: boolean;
}

/**
 * Block 3 of Stage 1 Task 1.4:
 * Normalizes CloudShop documents (`purchase`, `sale`, `return_sale`, `return_purchase`, `stock_change`),
 * creates idempotent `stock_movements` (`composite_fingerprint`), populates `product_price_history`
 * (purchase & cost), protects already-`posted` documents from payload overwrites (`BR-003`/`BR-086`),
 * updates `inventory_balances.ledger_qty` strictly relative to the active baseline snapshot,
 * and reconciles `external_qty_before -> external_qty_after` chains & physical/ledger mismatches
 * into `inventory_discrepancies`.
 *
 * Strictly READ ONLY on `cloudshop_raw_records` and zero external HTTP calls.
 */
export class CloudShopDocumentNormalizerService {
  private readonly repo: CloudShopNormalizationRepository;
  private readonly now: () => Date;

  constructor(options: CloudShopDocumentNormalizerOptions = {}) {
    this.repo = options.repository ?? new CloudShopNormalizationRepository();
    this.now = options.now ?? (() => new Date());
  }

  public async normalizeAllDocuments(
    options?: NormalizeDocumentsOptions,
  ): Promise<DocumentsNormalizationResult> {
    const purchases = await this.normalizePurchases(options);
    const salesRes = await this.normalizeSales(options);
    const returnSales = await this.normalizeReturnSales(options);
    const returnPurchases = await this.normalizeReturnPurchases(options);
    const stockChanges = await this.normalizeStockChanges(options);

    return {
      purchases,
      sales: salesRes,
      returnSales,
      returnPurchases,
      stockChanges,
      hasMore:
        purchases.hasMore ||
        salesRes.hasMore ||
        returnSales.hasMore ||
        returnPurchases.hasMore ||
        stockChanges.hasMore,
    };
  }

  public async normalizePurchases(
    options?: NormalizeDocumentsOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runDocumentStream(
      'normalize_purchases',
      'purchase',
      options,
      (wave, waveCtx) => this.processPurchasesWave(wave, waveCtx),
      (raw, ctx) => this.processPurchaseRecord(raw, ctx),
    );
  }

  public async normalizeSales(
    options?: NormalizeDocumentsOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runDocumentStream(
      'normalize_sales',
      'sale',
      options,
      (wave, waveCtx) => this.processSalesWave(wave, waveCtx),
      (raw, ctx) => this.processSaleRecord(raw, ctx),
    );
  }

  public async normalizeReturnSales(
    options?: NormalizeDocumentsOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runDocumentStream(
      'normalize_return_sales',
      'return_sale',
      options,
      (wave, waveCtx) => this.processReturnsWave(wave, 'customer_return', waveCtx),
      (raw, ctx) => this.processReturnRecord(raw, 'customer_return', ctx),
    );
  }

  public async normalizeReturnPurchases(
    options?: NormalizeDocumentsOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runDocumentStream(
      'normalize_return_purchases',
      'return_purchase',
      options,
      (wave, waveCtx) => this.processReturnsWave(wave, 'supplier_return', waveCtx),
      (raw, ctx) => this.processReturnRecord(raw, 'supplier_return', ctx),
    );
  }

  public async normalizeStockChanges(
    options?: NormalizeDocumentsOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runDocumentStream(
      'normalize_stock_changes',
      'stock_change',
      options,
      (wave, waveCtx) => this.processStockChangesWave(wave, waveCtx),
      (raw, ctx) => this.processStockChangeRecord(raw, ctx),
    );
  }

  /**
   * Reprocesses a single document raw record (used by `reprocess_failed` orchestrator).
   */
  public async normalizeSingleDocumentRawRecord(
    raw: RawRecordRow,
    reconcileSyncRunId: string,
  ): Promise<CloudShopImportProcessingStatus> {
    const settings = await this.repo.loadNormalizationSettings();
    const activeBaseline = await this.getActiveBaselineInfo();
    const ctx = { settings, activeBaseline, syncRunId: reconcileSyncRunId };

    let outcome: NormalizedDocOutcome;
    if (raw.entityType === 'purchase') {
      outcome = await this.processPurchaseRecord(raw, ctx);
    } else if (raw.entityType === 'sale') {
      outcome = await this.processSaleRecord(raw, ctx);
    } else if (raw.entityType === 'return_sale') {
      outcome = await this.processReturnRecord(raw, 'customer_return', ctx);
    } else if (raw.entityType === 'return_purchase') {
      outcome = await this.processReturnRecord(raw, 'supplier_return', ctx);
    } else if (raw.entityType === 'stock_change') {
      outcome = await this.processStockChangeRecord(raw, ctx);
    } else {
      outcome = {
        status: 'failed',
        errorCode: 'unsupported_document_entity_type',
        errorMessage: `Unsupported document entity_type: ${raw.entityType}`,
      };
    }

    await this.repo.recordImportResult({
      rawRecordId: raw.id,
      syncRunId: reconcileSyncRunId,
      targetEntityType: outcome.targetEntityType ?? null,
      targetEntityId: outcome.targetEntityId ?? null,
      processingStatus: outcome.status,
      errorCode: outcome.errorCode ?? null,
      errorMessage: outcome.errorMessage ?? null,
      warnings: outcome.warnings ?? null,
    });

    return outcome.status;
  }

  /**
   * Reconciles:
   * 1. `inventory_balances.ledger_qty` deterministically from `active_baseline + SUM(stock_movements WHERE occurred_at > baseline.completed_at)`;
   * 2. Chronological `external_qty_before -> external_qty_after` chain continuity across `stock_movements` (`BR-088`),
   *    auto-resolving chain gap discrepancies when backdated intermediate movements fill the gap;
   * 3. `physical_qty` vs `ledger_qty` discrepancies for balances with `external_sync_status = 'ok'`.
   */
  public async reconcileLedgerAndMovements(): Promise<LedgerReconciliationResult> {
    const lockRes = await this.repo.withNormalizationLock('reconcile_ledger', async () => {
      const now = this.now();

      const result = await this.repo.database.transaction(async (tx) => {
        const activeBaseline = await this.getActiveBaselineInfo(tx);

        let ledgerBalancesUpdated = 0;
        let checkedPairs = 0;
        let chainDiscrepanciesCreated = 0;
        let balanceDiscrepanciesCreated = 0;
        let discrepanciesResolved = 0;

        // Step 1: Deterministic recalculation of ledger_qty relative to active baseline
        if (activeBaseline) {
          const updateRes = await tx.execute<{ updated_id: string }>(sql`
            WITH expected_ledger AS (
              SELECT
                ssi.warehouse_id,
                ssi.product_id,
                (ssi.qty + COALESCE(post_mov.delta_sum, 0))::numeric(14, 3) AS expected_qty
              FROM stock_snapshot_items ssi
              LEFT JOIN (
                SELECT
                  warehouse_id,
                  product_id,
                  SUM(qty_delta) AS delta_sum
                FROM stock_movements
                WHERE occurred_at > ${activeBaseline.completedAt}
                GROUP BY warehouse_id, product_id
              ) post_mov
                ON post_mov.warehouse_id = ssi.warehouse_id
               AND post_mov.product_id = ssi.product_id
              WHERE ssi.snapshot_id = ${activeBaseline.snapshotId}
                AND ssi.capture_status = 'ok'
                AND ssi.qty IS NOT NULL
            )
            UPDATE inventory_balances ib
            SET
              ledger_qty = el.expected_qty,
              updated_at = ${now}
            FROM expected_ledger el
            WHERE ib.warehouse_id = el.warehouse_id
              AND ib.product_id = el.product_id
              AND ib.ledger_qty IS DISTINCT FROM el.expected_qty
            RETURNING ib.id AS updated_id
          `);
          ledgerBalancesUpdated = updateRes.rows.length;
        }

        // Step 2: Chronological `external_qty_before -> external_qty_after` chain check (BR-088)
        // Fetch all movements for all pairs that have at least one external_qty anchor in one query.
        const chainMovementsRes = await tx.execute<{
          id: string;
          warehouse_id: string;
          product_id: string;
          qty_delta: string;
          external_qty_before: string | null;
          external_qty_after: string | null;
        }>(sql`
          WITH target_pairs AS (
            SELECT DISTINCT warehouse_id, product_id
            FROM stock_movements
            WHERE external_qty_before IS NOT NULL
               OR external_qty_after IS NOT NULL
          )
          SELECT
            sm.id,
            sm.warehouse_id,
            sm.product_id,
            sm.qty_delta,
            sm.external_qty_before,
            sm.external_qty_after
          FROM stock_movements sm
          INNER JOIN target_pairs tp
            ON tp.warehouse_id = sm.warehouse_id
           AND tp.product_id = sm.product_id
          ORDER BY
            sm.warehouse_id ASC,
            sm.product_id ASC,
            sm.occurred_at ASC,
            sm.created_at ASC,
            sm.id ASC
        `);

        type ChainIssue = {
          warehouseId: string;
          productId: string;
          expectedQty: string;
          actualQty: string;
          deficitQty: string;
          probableCause: string;
        };

        const checkedPairKeys = new Set<string>();
        const brokenByPair = new Map<string, Map<string, ChainIssue>>();

        let currentPairKey: string | null = null;
        let runningExpectedAfter: string | null = null;
        let currentBrokenMap: Map<string, ChainIssue> | null = null;

        for (const mov of chainMovementsRes.rows) {
          const pairKey = `${mov.warehouse_id}:${mov.product_id}`;
          if (pairKey !== currentPairKey) {
            currentPairKey = pairKey;
            checkedPairs += 1;
            checkedPairKeys.add(pairKey);
            runningExpectedAfter = null;
            currentBrokenMap = null;
          }

          const delta = toQtyString(mov.qty_delta) ?? '0.000';
          const extBefore =
            mov.external_qty_before !== null ? toQtyString(mov.external_qty_before) : null;
          const extAfter =
            mov.external_qty_after !== null ? toQtyString(mov.external_qty_after) : null;

          if (extBefore !== null && runningExpectedAfter !== null) {
            if (compareDecimalStrings(runningExpectedAfter, extBefore, 3) !== 0) {
              const deficit = subtractDecimalStrings(runningExpectedAfter, extBefore, 3);
              if (!currentBrokenMap) {
                currentBrokenMap = new Map<string, ChainIssue>();
                brokenByPair.set(pairKey, currentBrokenMap);
              }
              currentBrokenMap.set(mov.id, {
                warehouseId: mov.warehouse_id,
                productId: mov.product_id,
                expectedQty: runningExpectedAfter,
                actualQty: extBefore,
                deficitQty: deficit,
                probableCause: 'movement_chain_gap',
              });
            }
          }

          if (extBefore !== null && extAfter !== null) {
            const expectedInternalAfter = addDecimalStrings([extBefore, delta], 3);
            if (
              compareDecimalStrings(expectedInternalAfter, extAfter, 3) !== 0 &&
              (!currentBrokenMap || !currentBrokenMap.has(mov.id))
            ) {
              const deficit = subtractDecimalStrings(expectedInternalAfter, extAfter, 3);
              if (!currentBrokenMap) {
                currentBrokenMap = new Map<string, ChainIssue>();
                brokenByPair.set(pairKey, currentBrokenMap);
              }
              currentBrokenMap.set(mov.id, {
                warehouseId: mov.warehouse_id,
                productId: mov.product_id,
                expectedQty: expectedInternalAfter,
                actualQty: extAfter,
                deficitQty: deficit,
                probableCause: 'movement_internal_qty_mismatch',
              });
            }
            runningExpectedAfter = extAfter;
          } else if (extAfter !== null) {
            runningExpectedAfter = extAfter;
          } else if (runningExpectedAfter !== null) {
            // Intermediate document without external_qty_before/after (e.g. purchase/return/change):
            // advance running expected balance by its qty_delta!
            runningExpectedAfter = addDecimalStrings([runningExpectedAfter, delta], 3);
          }
        }

        if (checkedPairs > 0) {
          const existingOpenChain = await tx
            .select({
              id: inventoryDiscrepancies.id,
              warehouseId: inventoryDiscrepancies.warehouseId,
              productId: inventoryDiscrepancies.productId,
              relatedMovementId: inventoryDiscrepancies.relatedMovementId,
              expectedQty: inventoryDiscrepancies.expectedQty,
              actualQty: inventoryDiscrepancies.actualQty,
            })
            .from(inventoryDiscrepancies)
            .where(
              and(
                eq(inventoryDiscrepancies.stream, 'ledger_reconciliation'),
                inArray(inventoryDiscrepancies.status, ['open', 'in_review']),
                sql`${inventoryDiscrepancies.relatedMovementId} IS NOT NULL`,
              ),
            );

          type ExistingOpenChainRow = (typeof existingOpenChain)[number];
          const openChainByPair = new Map<string, Map<string, ExistingOpenChainRow>>();
          for (const disc of existingOpenChain) {
            if (!disc.relatedMovementId) continue;
            const pairKey = `${disc.warehouseId}:${disc.productId}`;
            if (!checkedPairKeys.has(pairKey)) continue;
            let pairMap = openChainByPair.get(pairKey);
            if (!pairMap) {
              pairMap = new Map<string, ExistingOpenChainRow>();
              openChainByPair.set(pairKey, pairMap);
            }
            pairMap.set(disc.relatedMovementId, disc);
          }

          const chainToInsert: Array<typeof inventoryDiscrepancies.$inferInsert> = [];
          const chainToUpdate: Array<{
            id: string;
            expectedQty: string;
            actualQty: string;
            deficitQty: string;
          }> = [];
          const chainIdsToResolve: string[] = [];

          for (const pairKey of checkedPairKeys) {
            const brokenMovementIds = brokenByPair.get(pairKey);
            const openByMovId = openChainByPair.get(pairKey);

            if (brokenMovementIds) {
              for (const [movId, issue] of brokenMovementIds.entries()) {
                const existing = openByMovId?.get(movId);
                if (!existing) {
                  chainToInsert.push({
                    stream: 'ledger_reconciliation',
                    severity: 'warning',
                    warehouseId: issue.warehouseId,
                    productId: issue.productId,
                    expectedQty: issue.expectedQty,
                    actualQty: issue.actualQty,
                    deficitQty: issue.deficitQty,
                    relatedMovementId: movId,
                    probableCause: issue.probableCause,
                    status: 'open',
                    detectedAt: now,
                  });
                } else if (
                  existing.expectedQty !== issue.expectedQty ||
                  existing.actualQty !== issue.actualQty
                ) {
                  chainToUpdate.push({
                    id: existing.id,
                    expectedQty: issue.expectedQty,
                    actualQty: issue.actualQty,
                    deficitQty: issue.deficitQty,
                  });
                }
              }
            }

            if (openByMovId) {
              for (const [movId, existing] of openByMovId.entries()) {
                if (!brokenMovementIds?.has(movId)) {
                  chainIdsToResolve.push(existing.id);
                }
              }
            }
          }

          for (let i = 0; i < chainToInsert.length; i += BULK_CHUNK_SIZE) {
            await tx
              .insert(inventoryDiscrepancies)
              .values(chainToInsert.slice(i, i + BULK_CHUNK_SIZE));
          }
          chainDiscrepanciesCreated = chainToInsert.length;

          await this.updateDiscrepancyQuantitiesBatch(tx, chainToUpdate);

          for (let i = 0; i < chainIdsToResolve.length; i += BULK_CHUNK_SIZE) {
            await tx
              .update(inventoryDiscrepancies)
              .set({
                status: 'resolved',
                resolvedAt: now,
                resolutionNote: 'Movement chain continuity restored during ledger reconciliation',
              })
              .where(inArray(inventoryDiscrepancies.id, chainIdsToResolve.slice(i, i + BULK_CHUNK_SIZE)));
          }
          discrepanciesResolved += chainIdsToResolve.length;
        }

        // Step 3: Compare physical_qty vs ledger_qty for balances with external_sync_status = 'ok'
        if (activeBaseline) {
          const balances = await tx
            .select({
              warehouseId: inventoryBalances.warehouseId,
              productId: inventoryBalances.productId,
              physicalQty: inventoryBalances.physicalQty,
              ledgerQty: inventoryBalances.ledgerQty,
            })
            .from(inventoryBalances)
            .where(eq(inventoryBalances.externalSyncStatus, 'ok'));

          if (balances.length > 0) {
            const existingOpenBalance = await tx
              .select({
                id: inventoryDiscrepancies.id,
                warehouseId: inventoryDiscrepancies.warehouseId,
                productId: inventoryDiscrepancies.productId,
                expectedQty: inventoryDiscrepancies.expectedQty,
                actualQty: inventoryDiscrepancies.actualQty,
              })
              .from(inventoryDiscrepancies)
              .where(
                and(
                  eq(inventoryDiscrepancies.stream, 'ledger_reconciliation'),
                  isNull(inventoryDiscrepancies.relatedMovementId),
                  eq(inventoryDiscrepancies.probableCause, 'physical_vs_ledger_mismatch'),
                  inArray(inventoryDiscrepancies.status, ['open', 'in_review']),
                ),
              );

            const openBalanceByPair = new Map<string, (typeof existingOpenBalance)[number]>();
            for (const disc of existingOpenBalance) {
              const pairKey = `${disc.warehouseId}:${disc.productId}`;
              if (!openBalanceByPair.has(pairKey)) {
                openBalanceByPair.set(pairKey, disc);
              }
            }

            const balanceToInsert: Array<typeof inventoryDiscrepancies.$inferInsert> = [];
            const balanceToUpdate: Array<{
              id: string;
              expectedQty: string;
              actualQty: string;
              deficitQty: string;
            }> = [];
            const balanceIdsToResolve: string[] = [];

            for (const bal of balances) {
              const phys = toQtyString(bal.physicalQty) ?? '0.000';
              const ledger = toQtyString(bal.ledgerQty) ?? '0.000';
              const isMismatch = compareDecimalStrings(phys, ledger, 3) !== 0;
              const existing = openBalanceByPair.get(`${bal.warehouseId}:${bal.productId}`);

              if (isMismatch) {
                const deficit = subtractDecimalStrings(ledger, phys, 3);
                if (!existing) {
                  balanceToInsert.push({
                    stream: 'ledger_reconciliation',
                    severity: 'warning',
                    warehouseId: bal.warehouseId,
                    productId: bal.productId,
                    expectedQty: ledger,
                    actualQty: phys,
                    deficitQty: deficit,
                    relatedMovementId: null,
                    probableCause: 'physical_vs_ledger_mismatch',
                    status: 'open',
                    detectedAt: now,
                  });
                } else if (existing.expectedQty !== ledger || existing.actualQty !== phys) {
                  balanceToUpdate.push({
                    id: existing.id,
                    expectedQty: ledger,
                    actualQty: phys,
                    deficitQty: deficit,
                  });
                }
              } else if (existing) {
                balanceIdsToResolve.push(existing.id);
              }
            }

            for (let i = 0; i < balanceToInsert.length; i += BULK_CHUNK_SIZE) {
              await tx
                .insert(inventoryDiscrepancies)
                .values(balanceToInsert.slice(i, i + BULK_CHUNK_SIZE));
            }
            balanceDiscrepanciesCreated = balanceToInsert.length;

            await this.updateDiscrepancyQuantitiesBatch(tx, balanceToUpdate);

            for (let i = 0; i < balanceIdsToResolve.length; i += BULK_CHUNK_SIZE) {
              await tx
                .update(inventoryDiscrepancies)
                .set({
                  status: 'resolved',
                  resolvedAt: now,
                  resolutionNote: 'Physical and ledger quantities matched during reconciliation',
                })
                .where(
                  inArray(inventoryDiscrepancies.id, balanceIdsToResolve.slice(i, i + BULK_CHUNK_SIZE)),
                );
            }
            discrepanciesResolved += balanceIdsToResolve.length;
          }
        }

        return {
          checkedPairs,
          ledgerBalancesUpdated,
          chainDiscrepanciesCreated,
          balanceDiscrepanciesCreated,
          discrepanciesResolved,
        };
      });

      logger.info('Completed CloudShop ledger and movement chain reconciliation', {
        checkedPairs: result.checkedPairs,
        ledgerBalancesUpdated: result.ledgerBalancesUpdated,
        chainDiscrepanciesCreated: result.chainDiscrepanciesCreated,
        balanceDiscrepanciesCreated: result.balanceDiscrepanciesCreated,
        discrepanciesResolved: result.discrepanciesResolved,
      });

      return result;
    });

    if (!lockRes.acquired) {
      return {
        checkedPairs: 0,
        ledgerBalancesUpdated: 0,
        chainDiscrepanciesCreated: 0,
        balanceDiscrepanciesCreated: 0,
        discrepanciesResolved: 0,
        skippedLocked: true,
      };
    }

    return lockRes.value;
  }

  private async runDocumentStream(
    streamName: CloudShopNormalizationStreamName,
    entityType: CloudShopRawEntityType,
    options: NormalizeDocumentsOptions | undefined,
    batchWaveHandler: (
      wave: RawRecordRow[],
      waveCtx: BatchWaveContext,
    ) => Promise<NormalizedDocOutcome[]>,
    fallbackSingleHandler: (
      raw: RawRecordRow,
      ctx: {
        settings: CloudShopNormalizationSettings;
        activeBaseline: ActiveBaselineInfo | null;
        syncRunId: string;
      },
    ) => Promise<NormalizedDocOutcome>,
  ): Promise<NormalizationStreamRunResult> {
    const batchSize = Math.max(1, Math.min(options?.batchSize ?? DEFAULT_BATCH_SIZE, 1000));
    const maxBatches = Math.max(1, options?.maxBatches ?? 1);
    const reconcileSyncRunId = options?.reconcileSyncRunId ?? null;

    const lockRes = await this.repo.withNormalizationLock(streamName, async () => {
      const settings = await this.repo.loadNormalizationSettings();
      const activeBaseline = await this.getActiveBaselineInfo();
      const existingCursor = await this.repo.getNormalizationCursor(streamName);
      const warehousesByExternalId = await this.loadCloudShopWarehousesMap(this.repo.database);

      let cursor: NormalizationKeysetCursor | null =
        existingCursor?.lastProcessedReceivedAtIso && existingCursor?.lastProcessedRawId
          ? {
              receivedAtIso: existingCursor.lastProcessedReceivedAtIso,
              rawRecordId: existingCursor.lastProcessedRawId,
            }
          : null;

      let cumulativeMetaProcessed = existingCursor?.totalProcessed ?? 0;
      let cumulativeMetaSkipped = existingCursor?.totalSkipped ?? 0;
      let cumulativeMetaWarnings = existingCursor?.totalWarnings ?? 0;
      let cumulativeMetaFailed = existingCursor?.totalFailed ?? 0;
      const lastReconcileId =
        reconcileSyncRunId ?? existingCursor?.lastReconcileSyncRunId ?? null;

      let scanned = 0;
      let processed = 0;
      let skippedUnchanged = 0;
      let warnings = 0;
      let failed = 0;
      let hasMore = false;

      const resolveSyncRunId = (raw: RawRecordRow): string => reconcileSyncRunId ?? raw.syncRunId;

      for (let batchIdx = 0; batchIdx < maxBatches; batchIdx += 1) {
        const fetched = await this.repo.fetchRawRecordsBatch(entityType, cursor, batchSize);
        if (fetched.records.length === 0) {
          hasMore = false;
          break;
        }

        let batchProcessed = 0;
        let batchSkipped = 0;
        let batchWarnings = 0;
        let batchFailed = 0;

        const applyOutcome = (outcome: NormalizedDocOutcome): void => {
          scanned += 1;
          if (outcome.status === 'processed') {
            processed += 1;
            batchProcessed += 1;
          } else if (outcome.status === 'skipped_unchanged') {
            skippedUnchanged += 1;
            batchSkipped += 1;
          } else if (outcome.status === 'warning') {
            warnings += 1;
            batchWarnings += 1;
          } else {
            failed += 1;
            batchFailed += 1;
          }
        };

        const waves = partitionRecordsByUniqueExternalId(fetched.records);
        for (const wave of waves) {
          try {
            const waveOutcomes = await batchWaveHandler(wave, {
              settings,
              activeBaseline,
              warehousesByExternalId,
              resolveSyncRunId,
            });
            for (const outcome of waveOutcomes) {
              applyOutcome(outcome);
            }
          } catch (bulkErr) {
            logger.warn(
              'CloudShop document bulk wave failed; falling back to per-record normalization for error isolation',
              {
                streamName,
                entityType,
                waveSize: wave.length,
                error: bulkErr instanceof Error ? bulkErr.message : String(bulkErr),
              },
            );

            for (const raw of wave) {
              const syncRunId = resolveSyncRunId(raw);
              let outcome: NormalizedDocOutcome;
              try {
                outcome = await fallbackSingleHandler(raw, {
                  settings,
                  activeBaseline,
                  syncRunId,
                });
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                logger.error('Unexpected error normalizing CloudShop document raw record', {
                  streamName,
                  rawRecordId: raw.id,
                  externalId: raw.externalId,
                  error: msg,
                });
                outcome = {
                  status: 'failed',
                  errorCode: 'unexpected_normalization_error',
                  errorMessage: msg,
                };
              }

              await this.repo.recordImportResult({
                rawRecordId: raw.id,
                syncRunId,
                targetEntityType: outcome.targetEntityType ?? null,
                targetEntityId: outcome.targetEntityId ?? null,
                processingStatus: outcome.status,
                errorCode: outcome.errorCode ?? null,
                errorMessage: outcome.errorMessage ?? null,
                warnings: outcome.warnings ?? null,
              });

              applyOutcome(outcome);
            }
          }
        }

        const lastRecord = fetched.records[fetched.records.length - 1]!;
        cursor = {
          receivedAtIso: lastRecord.receivedAtIso ?? lastRecord.receivedAt.toISOString(),
          rawRecordId: lastRecord.id,
        };
        hasMore = fetched.hasMore;

        cumulativeMetaProcessed += batchProcessed;
        cumulativeMetaSkipped += batchSkipped;
        cumulativeMetaWarnings += batchWarnings;
        cumulativeMetaFailed += batchFailed;

        await this.repo.saveNormalizationCursor(
          streamName,
          {
            normalizerVersion: CLOUDSHOP_NORMALIZER_VERSION,
            lastProcessedReceivedAtIso: cursor.receivedAtIso,
            lastProcessedRawId: cursor.rawRecordId,
            lastRunAtIso: this.now().toISOString(),
            lastReconcileSyncRunId: lastReconcileId,
            totalProcessed: cumulativeMetaProcessed,
            totalSkipped: cumulativeMetaSkipped,
            totalWarnings: cumulativeMetaWarnings,
            totalFailed: cumulativeMetaFailed,
          },
          this.now(),
        );

        if (!hasMore) break;
      }

      logger.info('Completed CloudShop document normalization stream run', {
        streamName,
        entityType,
        scanned,
        processed,
        skippedUnchanged,
        warnings,
        failed,
        hasMore,
      });

      return {
        streamName,
        entityType,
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
        streamName,
        entityType,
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

  private async processPurchaseRecord(
    raw: RawRecordRow,
    ctx: { settings: CloudShopNormalizationSettings; activeBaseline: ActiveBaselineInfo | null },
  ): Promise<NormalizedDocOutcome> {
    const payload = raw.rawPayload;
    const warnings: NormalizationWarning[] = [];

    // 1. Check existing document & immutability of posted documents (BR-003 / BR-086)
    const existing = await this.repo.database
      .select({
        id: purchaseReceipts.id,
        status: purchaseReceipts.status,
        rawPayloadId: purchaseReceipts.rawPayloadId,
      })
      .from(purchaseReceipts)
      .where(
        and(
          eq(purchaseReceipts.source, 'cloudshop'),
          eq(purchaseReceipts.externalId, raw.externalId),
        ),
      )
      .limit(1);

    if (existing[0]) {
      const guard = await this.checkPostedDocumentImmutability(
        'purchase_receipt',
        existing[0].id,
        existing[0].status,
        existing[0].rawPayloadId,
        raw,
      );
      if (guard) return guard;
    }

    // 2. Resolve warehouse with allowlist protection
    const whResult = await this.resolveDocumentWarehouse(payload, ctx.settings);
    if ('outcome' in whResult) return whResult.outcome;

    // 3. Parse lines & resolve all products (purchase_receipt_items.product_id is NOT NULL)
    const lines = extractRawLineItems(payload).filter(
      (line) => compareDecimalStrings(line.absQty, '0.000', 3) > 0,
    );
    const productMap = await this.resolveProductMap(lines.map((l) => l.externalProductId));

    for (const line of lines) {
      if (!line.externalProductId || !productMap.has(line.externalProductId)) {
        return {
          status: 'failed',
          targetEntityType: 'purchase_receipt',
          errorCode: 'product_not_found',
          errorMessage: `Purchase ${raw.externalId} references unnormalized product external_id=${line.externalProductId ?? '<missing>'}`,
        };
      }
    }

    const occurredAt = extractDocumentOccurredAt(
      payload,
      raw,
      ctx.settings.accountTimezoneOffsetSeconds,
    );
    const status = extractDocumentStatus(payload);
    const receiptNumber =
      readTrimmedString(payload['number']) ?? `CS-PR-${raw.externalId}`;
    const externalUuid = readTrimmedString(payload['uuid']);
    const externalFinancialStatus = readTrimmedString(payload['financial_status']);
    const note = readTrimmedString(payload['note']);
    const discountAmount = toMoneyString(payload['discount']) ?? '0.00';
    const computedSubtotal =
      lines.length > 0 ? addDecimalStrings(lines.map((l) => l.lineTotal), 2) : '0.00';
    const totalAmount = toMoneyString(payload['total_price']) ?? computedSubtotal;

    const receiptId = await this.repo.database.transaction(async (tx) => {
      const supplierId = await this.upsertSupplierFromPayload(
        tx,
        payload['source'],
        whResult.storeExtId,
      );

      let docId: string;
      if (existing[0]) {
        docId = existing[0].id;
        await tx
          .update(purchaseReceipts)
          .set({
            receiptNumber,
            supplierId,
            warehouseId: whResult.warehouseId,
            status,
            receivedAt: occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            subtotalAmount: computedSubtotal,
            discountAmount,
            totalAmount,
            externalFinancialStatus,
            note,
            externalUuid,
            rawPayloadId: raw.id,
          })
          .where(eq(purchaseReceipts.id, docId));
        await tx.delete(purchaseReceiptItems).where(eq(purchaseReceiptItems.receiptId, docId));
      } else {
        const inserted = await tx
          .insert(purchaseReceipts)
          .values({
            receiptNumber,
            supplierId,
            warehouseId: whResult.warehouseId,
            status,
            receivedAt: occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            subtotalAmount: computedSubtotal,
            discountAmount,
            extraCostsAmount: '0.00',
            totalAmount,
            externalFinancialStatus,
            note,
            source: 'cloudshop',
            externalId: raw.externalId,
            externalUuid,
            rawPayloadId: raw.id,
          })
          .returning({ id: purchaseReceipts.id });
        docId = inserted[0]!.id;
      }

      for (const line of lines) {
        const productId = productMap.get(line.externalProductId!)!;
        const unitPrice =
          compareDecimalStrings(line.unitPrice, '0.00', 2) >= 0 ? line.unitPrice : '0.00';
        const insertedItem = await tx
          .insert(purchaseReceiptItems)
          .values({
            receiptId: docId,
            productId,
            qty: line.absQty,
            unitPrice,
            allocatedExtraCost: '0.00',
            lineTotal: line.lineTotal,
          })
          .returning({ id: purchaseReceiptItems.id });

        if (status === 'posted') {
          const fingerprint = computeStockMovementFingerprint({
            docType: 'purchase_receipt',
            externalDocId: raw.externalId,
            lineIndex: line.lineIndex,
            externalProductId: line.externalProductId!,
            qtyDelta: line.absQty,
          });

          await this.insertStockMovementAndSyncLedger(tx, {
            warehouseId: whResult.warehouseId,
            productId,
            movementType: 'purchase_receipt',
            qtyDelta: line.absQty,
            unitCost: unitPrice,
            costSource: 'purchase_doc',
            unitPrice,
            occurredAt,
            documentType: 'purchase_receipt',
            documentId: docId,
            documentItemId: insertedItem[0]!.id,
            externalId: fingerprint,
            rawPayloadId: raw.id,
            externalQtyBefore: null,
            externalQtyAfter: null,
            activeBaseline: ctx.activeBaseline,
          });

          // Record purchase price history (deduped by product + purchase + purchase_receipt + docId)
          if (compareDecimalStrings(unitPrice, '0.00', 2) > 0) {
            await this.recordDocumentPriceHistoryIfAbsent(tx, {
              productId,
              priceType: 'purchase',
              price: unitPrice,
              currency: ctx.settings.defaultCurrency,
              effectiveFrom: occurredAt,
              sourceDocumentType: 'purchase_receipt',
              sourceDocumentId: docId,
            });
            await this.updateProductLastPriceIfNewer(tx, productId, 'purchase', unitPrice, occurredAt);
          }
        }
      }

      return docId;
    });

    if (lines.length === 0) {
      warnings.push({
        code: 'empty_document_lines',
        message: 'Purchase receipt has no positive line items',
      });
    }

    return {
      status: warnings.length > 0 ? 'warning' : 'processed',
      targetEntityType: 'purchase_receipt',
      targetEntityId: receiptId,
      warnings,
    };
  }

  private async processSaleRecord(
    raw: RawRecordRow,
    ctx: { settings: CloudShopNormalizationSettings; activeBaseline: ActiveBaselineInfo | null },
  ): Promise<NormalizedDocOutcome> {
    const payload = raw.rawPayload;
    const warnings: NormalizationWarning[] = [];

    // 0. Skip customer return documents returned by CloudShop `/sales` endpoint (`tags = "return_sales"`).
    // They are normalized exclusively by the `return_sale` stream and must NEVER enter `sales` or create sale movements.
    if (isReturnSalePayload(payload)) {
      return {
        status: 'skipped_unchanged',
        targetEntityType: 'sale',
        targetEntityId: null,
        errorCode: 'return_sale_in_sales_stream',
        errorMessage:
          'Skipped raw sale record with tags=return_sales; customer returns are normalized exclusively by the return_sale stream',
      };
    }

    // 1. Immutability check for already-posted sale
    const existing = await this.repo.database
      .select({
        id: sales.id,
        status: sales.status,
        rawPayloadId: sales.rawPayloadId,
      })
      .from(sales)
      .where(and(eq(sales.source, 'cloudshop'), eq(sales.externalId, raw.externalId)))
      .limit(1);

    if (existing[0]) {
      const guard = await this.checkPostedDocumentImmutability(
        'sale',
        existing[0].id,
        existing[0].status,
        existing[0].rawPayloadId,
        raw,
      );
      if (guard) return guard;
    }

    // 2. Warehouse resolution with allowlist guard
    const whResult = await this.resolveDocumentWarehouse(payload, ctx.settings);
    if ('outcome' in whResult) return whResult.outcome;

    // 3. Parse lines & resolve products (BR-091: service lines may be unlinked; inventory lines MUST exist)
    const lines = extractRawLineItems(payload).filter(
      (line) => compareDecimalStrings(line.absQty, '0.000', 3) > 0,
    );
    const productMap = await this.resolveProductMap(lines.map((l) => l.externalProductId));

    for (const line of lines) {
      const hasLink = line.externalProductId ? productMap.has(line.externalProductId) : false;
      if (!hasLink && !isNonInventoryLineType(line.productType)) {
        return {
          status: 'failed',
          targetEntityType: 'sale',
          errorCode: 'product_not_found',
          errorMessage: `Sale ${raw.externalId} references unnormalized inventory product external_id=${line.externalProductId ?? '<missing>'}`,
        };
      }
    }

    // 4. Customer resolution with anonymous retail system customer filter (BR-059 / BR-060)
    const customerId = await this.resolveCustomerIdByExternalId(
      extractSaleCustomerExternalId(payload, whResult.storeExtId),
      ctx.settings,
      warnings,
    );

    // 5. Payment method summary strictly from orders[] + cloudshop_payment_account_map
    const paymentParsed = parsePaymentMethodSummary(
      payload['orders'],
      ctx.settings.paymentAccountMap,
    );
    warnings.push(...paymentParsed.warnings);

    // 6. Deterministic cost & qty_before/qty_after matching from inventory_movements[]
    const inventoryLineCandidates = lines
      .filter((line) => line.externalProductId && productMap.has(line.externalProductId))
      .map((line) => ({
        lineIndex: line.lineIndex,
        absQty: line.absQty,
        unitPrice: line.unitPrice,
      }));
    const movementMatches = matchInventoryMovementsToSaleLines(
      inventoryLineCandidates,
      payload['inventory_movements'],
    );

    let inventoryLinesCount = 0;
    let knownCostLinesCount = 0;
    const lineCostTotals: string[] = [];

    for (const line of lines) {
      const isInventory = Boolean(line.externalProductId && productMap.has(line.externalProductId));
      if (!isInventory) {
        warnings.push({
          code: 'unlinked_service_line_item',
          message: `Non-inventory line "${line.productName}" saved with product_id = NULL`,
          meta: { lineIndex: line.lineIndex, productType: line.productType },
        });
        continue;
      }

      inventoryLinesCount += 1;
      const matched = movementMatches.get(line.lineIndex);
      if (matched) {
        warnings.push(...matched.warnings);
        if (matched.unitCost !== null && matched.costSource === 'cloudshop_movement') {
          knownCostLinesCount += 1;
          lineCostTotals.push(multiplyQtyAndMoney(line.absQty, matched.unitCost));
        }
      }
    }

    let costCompleteness: 'full' | 'partial' | 'missing' = 'missing';
    let totalCost: string | null = null;
    if (inventoryLinesCount > 0 && knownCostLinesCount === inventoryLinesCount) {
      costCompleteness = 'full';
      totalCost = addDecimalStrings(lineCostTotals, 2);
    } else if (knownCostLinesCount > 0) {
      costCompleteness = 'partial';
      totalCost = null;
    }

    const occurredAt = extractDocumentOccurredAt(
      payload,
      raw,
      ctx.settings.accountTimezoneOffsetSeconds,
    );
    const status = extractDocumentStatus(payload);
    const saleNumber = readTrimmedString(payload['number']) ?? `CS-SALE-${raw.externalId}`;
    const externalUuid = readTrimmedString(payload['uuid']);
    const externalFinancialStatus = readTrimmedString(payload['financial_status']);
    const note = readTrimmedString(payload['note']);
    const discountAmount = toMoneyString(payload['discount']) ?? '0.00';
    const computedSubtotal =
      lines.length > 0 ? addDecimalStrings(lines.map((l) => l.lineTotal), 2) : '0.00';
    const totalAmount = toMoneyString(payload['total_price']) ?? computedSubtotal;

    const saleId = await this.repo.database.transaction(async (tx) => {
      let docId: string;
      if (existing[0]) {
        docId = existing[0].id;
        await tx
          .update(sales)
          .set({
            saleNumber,
            channel: 'retail_pos',
            warehouseId: whResult.warehouseId,
            customerId,
            status,
            soldAt: occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            subtotalAmount: computedSubtotal,
            discountAmount,
            totalAmount,
            totalCost,
            costCompleteness,
            paymentMethodSummary: paymentParsed.summary,
            externalFinancialStatus,
            note,
            externalUuid,
            rawPayloadId: raw.id,
          })
          .where(eq(sales.id, docId));
        await tx.delete(saleItems).where(eq(saleItems.saleId, docId));
      } else {
        const inserted = await tx
          .insert(sales)
          .values({
            saleNumber,
            channel: 'retail_pos',
            warehouseId: whResult.warehouseId,
            customerId,
            status,
            soldAt: occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            subtotalAmount: computedSubtotal,
            discountAmount,
            totalAmount,
            totalCost,
            costCompleteness,
            paymentMethodSummary: paymentParsed.summary,
            externalFinancialStatus,
            externalReflectionStatus: 'not_applicable',
            note,
            source: 'cloudshop',
            externalId: raw.externalId,
            externalUuid,
            rawPayloadId: raw.id,
          })
          .returning({ id: sales.id });
        docId = inserted[0]!.id;
      }

      for (const line of lines) {
        const productId = line.externalProductId
          ? (productMap.get(line.externalProductId) ?? null)
          : null;
        const matched = movementMatches.get(line.lineIndex);
        const unitCost = matched?.unitCost ?? null;
        const costSource = matched?.costSource ?? 'unknown';

        const insertedItem = await tx
          .insert(saleItems)
          .values({
            saleId: docId,
            productId,
            productNameSnapshot: line.productName,
            skuSnapshot: line.productSku,
            qty: line.absQty,
            unitPrice: line.unitPrice,
            discountAmount: line.discountAmount,
            lineTotal: line.lineTotal,
            unitCost,
            costSource,
          })
          .returning({ id: saleItems.id });

        if (status === 'posted' && productId !== null && line.externalProductId) {
          const qtyDelta = negateDecimalString(line.absQty, 3);
          const fingerprint = computeStockMovementFingerprint({
            docType: 'sale',
            externalDocId: raw.externalId,
            lineIndex: line.lineIndex,
            externalProductId: line.externalProductId,
            qtyDelta,
          });

          await this.insertStockMovementAndSyncLedger(tx, {
            warehouseId: whResult.warehouseId,
            productId,
            movementType: 'sale',
            qtyDelta,
            unitCost,
            costSource,
            unitPrice: line.unitPrice,
            occurredAt,
            documentType: 'sale',
            documentId: docId,
            documentItemId: insertedItem[0]!.id,
            externalId: fingerprint,
            rawPayloadId: raw.id,
            externalQtyBefore: matched?.externalQtyBefore ?? null,
            externalQtyAfter: matched?.externalQtyAfter ?? null,
            activeBaseline: ctx.activeBaseline,
          });

          if (unitCost !== null && costSource === 'cloudshop_movement') {
            await this.recordDocumentPriceHistoryIfAbsent(tx, {
              productId,
              priceType: 'cost',
              price: unitCost,
              currency: ctx.settings.defaultCurrency,
              effectiveFrom: occurredAt,
              sourceDocumentType: 'sale',
              sourceDocumentId: docId,
            });
            await this.updateProductLastPriceIfNewer(tx, productId, 'cost', unitCost, occurredAt);
          }
        }
      }

      return docId;
    });

    return {
      status: warnings.length > 0 ? 'warning' : 'processed',
      targetEntityType: 'sale',
      targetEntityId: saleId,
      warnings,
    };
  }

  private async processReturnRecord(
    raw: RawRecordRow,
    returnType: 'customer_return' | 'supplier_return',
    ctx: { settings: CloudShopNormalizationSettings; activeBaseline: ActiveBaselineInfo | null },
  ): Promise<NormalizedDocOutcome> {
    const payload = raw.rawPayload;
    const warnings: NormalizationWarning[] = [];

    const existing = await this.repo.database
      .select({
        id: returns.id,
        status: returns.status,
        rawPayloadId: returns.rawPayloadId,
      })
      .from(returns)
      .where(and(eq(returns.source, 'cloudshop'), eq(returns.externalId, raw.externalId)))
      .limit(1);

    if (existing[0]) {
      const guard = await this.checkPostedDocumentImmutability(
        'return',
        existing[0].id,
        existing[0].status,
        existing[0].rawPayloadId,
        raw,
      );
      if (guard) return guard;
    }

    const whResult = await this.resolveDocumentWarehouse(payload, ctx.settings);
    if ('outcome' in whResult) return whResult.outcome;

    const lines = extractRawLineItems(payload).filter(
      (line) => compareDecimalStrings(line.absQty, '0.000', 3) > 0,
    );
    const productMap = await this.resolveProductMap(lines.map((l) => l.externalProductId));

    for (const line of lines) {
      if (!line.externalProductId || !productMap.has(line.externalProductId)) {
        return {
          status: 'failed',
          targetEntityType: 'return',
          errorCode: 'product_not_found',
          errorMessage: `Return ${raw.externalId} references unnormalized product external_id=${line.externalProductId ?? '<missing>'}`,
        };
      }
    }

    const customerId =
      returnType === 'customer_return'
        ? await this.resolveCustomerIdByExternalId(
            extractReturnCustomerExternalId(payload, whResult.storeExtId),
            ctx.settings,
            warnings,
          )
        : null;

    const occurredAt = extractDocumentOccurredAt(
      payload,
      raw,
      ctx.settings.accountTimezoneOffsetSeconds,
    );
    const status = extractDocumentStatus(payload);
    const returnNumber =
      readTrimmedString(payload['number']) ??
      `${returnType === 'customer_return' ? 'CS-RET-S' : 'CS-RET-P'}-${raw.externalId}`;
    const reasonNote = readTrimmedString(payload['note']);
    const computedTotal =
      lines.length > 0 ? addDecimalStrings(lines.map((l) => l.lineTotal), 2) : '0.00';
    const totalAmount =
      toMoneyString(payload['total_price']) !== null
        ? absDecimalString(toMoneyString(payload['total_price'])!, 2)
        : computedTotal;

    const returnId = await this.repo.database.transaction(async (tx) => {
      // In CloudShop API v4 `return_purchase`, `payload.source` is OUR store and `payload.destination` is the supplier.
      const supplierId =
        returnType === 'supplier_return'
          ? await this.upsertSupplierFromPayload(tx, payload['destination'], whResult.storeExtId)
          : null;

      let docId: string;
      if (existing[0]) {
        docId = existing[0].id;
        await tx
          .update(returns)
          .set({
            returnNumber,
            returnType,
            warehouseId: whResult.warehouseId,
            originalSaleId: null,
            originalPurchaseReceiptId: null,
            customerId,
            supplierId,
            status,
            returnedAt: occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            totalAmount,
            reasonNote,
            rawPayloadId: raw.id,
          })
          .where(eq(returns.id, docId));
        await tx.delete(returnItems).where(eq(returnItems.returnId, docId));
      } else {
        const inserted = await tx
          .insert(returns)
          .values({
            returnNumber,
            returnType,
            warehouseId: whResult.warehouseId,
            originalSaleId: null,
            originalPurchaseReceiptId: null,
            customerId,
            supplierId,
            status,
            returnedAt: occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            totalAmount,
            reasonCode: null,
            reasonNote,
            source: 'cloudshop',
            externalId: raw.externalId,
            rawPayloadId: raw.id,
          })
          .returning({ id: returns.id });
        docId = inserted[0]!.id;
      }

      for (const line of lines) {
        const productId = productMap.get(line.externalProductId!)!;
        const insertedItem = await tx
          .insert(returnItems)
          .values({
            returnId: docId,
            productId,
            qty: line.absQty,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal,
            unitCost: null,
            itemCondition: 'unknown',
            restockDecision: 'restock',
          })
          .returning({ id: returnItems.id });

        if (status === 'posted') {
          const qtyDelta =
            returnType === 'customer_return'
              ? line.absQty
              : negateDecimalString(line.absQty, 3);
          const fingerprint = computeStockMovementFingerprint({
            docType: returnType === 'customer_return' ? 'return_sale' : 'return_purchase',
            externalDocId: raw.externalId,
            lineIndex: line.lineIndex,
            externalProductId: line.externalProductId!,
            qtyDelta,
          });

          await this.insertStockMovementAndSyncLedger(tx, {
            warehouseId: whResult.warehouseId,
            productId,
            movementType: returnType,
            qtyDelta,
            unitCost: null,
            costSource: 'unknown',
            unitPrice: line.unitPrice,
            occurredAt,
            documentType: 'return',
            documentId: docId,
            documentItemId: insertedItem[0]!.id,
            externalId: fingerprint,
            rawPayloadId: raw.id,
            externalQtyBefore: null,
            externalQtyAfter: null,
            activeBaseline: ctx.activeBaseline,
          });
        }
      }

      return docId;
    });

    return {
      status: warnings.length > 0 ? 'warning' : 'processed',
      targetEntityType: 'return',
      targetEntityId: returnId,
      warnings,
    };
  }

  private async processStockChangeRecord(
    raw: RawRecordRow,
    ctx: { settings: CloudShopNormalizationSettings; activeBaseline: ActiveBaselineInfo | null },
  ): Promise<NormalizedDocOutcome> {
    const payload = raw.rawPayload;
    const warnings: NormalizationWarning[] = [];

    const existing = await this.repo.database
      .select({
        id: stockAdjustments.id,
        status: stockAdjustments.status,
        rawPayloadId: stockAdjustments.rawPayloadId,
      })
      .from(stockAdjustments)
      .where(
        and(
          eq(stockAdjustments.source, 'cloudshop'),
          eq(stockAdjustments.externalId, raw.externalId),
        ),
      )
      .limit(1);

    if (existing[0]) {
      const guard = await this.checkPostedDocumentImmutability(
        'stock_adjustment',
        existing[0].id,
        existing[0].status,
        existing[0].rawPayloadId,
        raw,
      );
      if (guard) return guard;
    }

    const whResult = await this.resolveDocumentWarehouse(payload, ctx.settings);
    if ('outcome' in whResult) return whResult.outcome;

    const allLines = extractRawLineItems(payload);
    const nonZeroLines: ParsedRawLineItem[] = [];
    for (const line of allLines) {
      if (compareDecimalStrings(line.signedQty, '0.000', 3) === 0) {
        warnings.push({
          code: 'zero_qty_stock_change_line',
          message: 'Skipped stock_change line with qty_delta = 0',
          meta: { lineIndex: line.lineIndex },
        });
      } else {
        nonZeroLines.push(line);
      }
    }

    const productMap = await this.resolveProductMap(nonZeroLines.map((l) => l.externalProductId));
    for (const line of nonZeroLines) {
      if (!line.externalProductId || !productMap.has(line.externalProductId)) {
        return {
          status: 'failed',
          targetEntityType: 'stock_adjustment',
          errorCode: 'product_not_found',
          errorMessage: `Stock adjustment ${raw.externalId} references unnormalized product external_id=${line.externalProductId ?? '<missing>'}`,
        };
      }
    }

    const occurredAt = extractDocumentOccurredAt(
      payload,
      raw,
      ctx.settings.accountTimezoneOffsetSeconds,
    );
    const status = extractDocumentStatus(payload);
    const documentNumber = readTrimmedString(payload['number']) ?? `CS-ADJ-${raw.externalId}`;
    const reason = readTrimmedString(payload['note']);

    const adjustmentId = await this.repo.database.transaction(async (tx) => {
      let docId: string;
      if (existing[0]) {
        docId = existing[0].id;
        await tx
          .update(stockAdjustments)
          .set({
            documentNumber,
            warehouseId: whResult.warehouseId,
            adjustmentKind: 'cloudshop_change',
            status,
            reason,
            occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            rawPayloadId: raw.id,
            updatedAt: this.now(),
          })
          .where(eq(stockAdjustments.id, docId));
        await tx
          .delete(stockAdjustmentItems)
          .where(eq(stockAdjustmentItems.adjustmentId, docId));
      } else {
        const inserted = await tx
          .insert(stockAdjustments)
          .values({
            documentNumber,
            warehouseId: whResult.warehouseId,
            adjustmentKind: 'cloudshop_change',
            status,
            reason,
            occurredAt,
            postedAt: status === 'posted' ? occurredAt : null,
            source: 'cloudshop',
            externalId: raw.externalId,
            rawPayloadId: raw.id,
          })
          .returning({ id: stockAdjustments.id });
        docId = inserted[0]!.id;
      }

      for (const line of nonZeroLines) {
        const productId = productMap.get(line.externalProductId!)!;
        const unitCost =
          compareDecimalStrings(line.unitPrice, '0.00', 2) > 0 ? line.unitPrice : null;

        const insertedItem = await tx
          .insert(stockAdjustmentItems)
          .values({
            adjustmentId: docId,
            productId,
            qtyDelta: line.signedQty,
            unitCost,
          })
          .returning({ id: stockAdjustmentItems.id });

        if (status === 'posted') {
          const isPositive = compareDecimalStrings(line.signedQty, '0.000', 3) > 0;
          const fingerprint = computeStockMovementFingerprint({
            docType: 'stock_change',
            externalDocId: raw.externalId,
            lineIndex: line.lineIndex,
            externalProductId: line.externalProductId!,
            qtyDelta: line.signedQty,
          });

          await this.insertStockMovementAndSyncLedger(tx, {
            warehouseId: whResult.warehouseId,
            productId,
            movementType: isPositive ? 'adjustment' : 'write_off',
            qtyDelta: line.signedQty,
            unitCost,
            costSource: 'unknown',
            unitPrice: null,
            occurredAt,
            documentType: 'stock_adjustment',
            documentId: docId,
            documentItemId: insertedItem[0]!.id,
            externalId: fingerprint,
            rawPayloadId: raw.id,
            externalQtyBefore: null,
            externalQtyAfter: null,
            activeBaseline: ctx.activeBaseline,
          });
        }
      }

      return docId;
    });

    return {
      status: warnings.length > 0 ? 'warning' : 'processed',
      targetEntityType: 'stock_adjustment',
      targetEntityId: adjustmentId,
      warnings,
    };
  }

  /**
   * Enforces BR-003 / BR-086: already-`posted` documents are NEVER overwritten!
   * - Same payload_hash (or same raw_payload_id) -> `skipped_unchanged`.
   * - Different payload_hash -> `warning` (`posted_document_payload_changed`) without touching the posted document.
   */
  private async checkPostedDocumentImmutability(
    targetEntityType: string,
    existingId: string,
    existingStatus: string,
    existingRawPayloadId: string | null,
    incomingRaw: RawRecordRow,
  ): Promise<NormalizedDocOutcome | null> {
    if (existingStatus !== 'posted') return null;

    if (existingRawPayloadId === incomingRaw.id) {
      return {
        status: 'skipped_unchanged',
        targetEntityType,
        targetEntityId: existingId,
      };
    }

    if (existingRawPayloadId) {
      const prevRawRows = await this.repo.database
        .select({ payloadHash: cloudshopRawRecords.payloadHash })
        .from(cloudshopRawRecords)
        .where(eq(cloudshopRawRecords.id, existingRawPayloadId))
        .limit(1);

      const prevHash = prevRawRows[0]?.payloadHash.trim();
      if (prevHash && prevHash === incomingRaw.payloadHash) {
        return {
          status: 'skipped_unchanged',
          targetEntityType,
          targetEntityId: existingId,
        };
      }
    }

    return {
      status: 'warning',
      targetEntityType,
      targetEntityId: existingId,
      errorCode: 'posted_document_payload_changed',
      errorMessage: `Posted ${targetEntityType} (${existingId}) received a modified CloudShop payload; preserved immutable posted document per BR-003/BR-086`,
      warnings: [
        {
          code: 'posted_document_payload_changed',
          message: 'Incoming CloudShop raw payload differs from already-posted document; ignored to preserve immutability',
          meta: {
            existingDocumentId: existingId,
            previousRawPayloadId: existingRawPayloadId,
            incomingRawPayloadId: incomingRaw.id,
          },
        },
      ],
    };
  }

  private async resolveDocumentWarehouse(
    payload: Record<string, unknown>,
    settings: CloudShopNormalizationSettings,
  ): Promise<{ warehouseId: string; storeExtId: string } | { outcome: NormalizedDocOutcome }> {
    const storeExtId = extractStoreExternalId(payload);
    if (!storeExtId) {
      return {
        outcome: {
          status: 'failed',
          errorCode: 'missing_warehouse_reference',
          errorMessage: 'CloudShop document payload has no store reference',
        },
      };
    }

    if (
      settings.warehouseAllowlist.length > 0 &&
      !settings.warehouseAllowlist.includes(storeExtId)
    ) {
      return {
        outcome: {
          status: 'warning',
          errorCode: 'warehouse_not_in_allowlist',
          errorMessage: `Document references store ${storeExtId} outside cloudshop_warehouse_allowlist; skipped`,
          warnings: [
            {
              code: 'warehouse_not_in_allowlist',
              message: `Skipped document for non-allowlisted store ${storeExtId}`,
              meta: { storeExternalId: storeExtId },
            },
          ],
        },
      };
    }

    const whRows = await this.repo.database
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(eq(warehouses.source, 'cloudshop'), eq(warehouses.externalId, storeExtId)))
      .limit(1);

    if (!whRows[0]) {
      return {
        outcome: {
          status: 'failed',
          errorCode: 'warehouse_not_found',
          errorMessage: `Allowlisted CloudShop warehouse external_id=${storeExtId} is not yet normalized`,
        },
      };
    }

    return { warehouseId: whRows[0].id, storeExtId };
  }

  private resolveDocumentWarehouseInMemory(
    payload: Record<string, unknown>,
    settings: CloudShopNormalizationSettings,
    warehousesByExternalId: Map<string, string>,
  ): { warehouseId: string; storeExtId: string } | { outcome: NormalizedDocOutcome } {
    const storeExtId = extractStoreExternalId(payload);
    if (!storeExtId) {
      return {
        outcome: {
          status: 'failed',
          errorCode: 'missing_warehouse_reference',
          errorMessage: 'CloudShop document payload has no store reference',
        },
      };
    }

    if (
      settings.warehouseAllowlist.length > 0 &&
      !settings.warehouseAllowlist.includes(storeExtId)
    ) {
      return {
        outcome: {
          status: 'warning',
          errorCode: 'warehouse_not_in_allowlist',
          errorMessage: `Document references store ${storeExtId} outside cloudshop_warehouse_allowlist; skipped`,
          warnings: [
            {
              code: 'warehouse_not_in_allowlist',
              message: `Skipped document for non-allowlisted store ${storeExtId}`,
              meta: { storeExternalId: storeExtId },
            },
          ],
        },
      };
    }

    const warehouseId = warehousesByExternalId.get(storeExtId);
    if (!warehouseId) {
      return {
        outcome: {
          status: 'failed',
          errorCode: 'warehouse_not_found',
          errorMessage: `Allowlisted CloudShop warehouse external_id=${storeExtId} is not yet normalized`,
        },
      };
    }

    return { warehouseId, storeExtId };
  }

  private async resolveProductMap(
    externalIds: Array<string | null>,
    executor: DbExecutor = this.repo.database,
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const clean = Array.from(
      new Set(externalIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    );
    if (clean.length === 0) return map;

    for (const chunk of chunkArray(clean, BULK_CHUNK_SIZE)) {
      const rows = await executor
        .select({
          externalId: productExternalLinks.externalId,
          productId: productExternalLinks.productId,
        })
        .from(productExternalLinks)
        .where(
          and(
            eq(productExternalLinks.source, 'cloudshop'),
            inArray(productExternalLinks.externalId, chunk),
          ),
        );

      for (const row of rows) {
        map.set(row.externalId, row.productId);
      }
    }
    return map;
  }

  private async resolveCustomerIdByExternalId(
    customerExtId: string | null,
    settings: CloudShopNormalizationSettings,
    warnings: NormalizationWarning[],
  ): Promise<string | null> {
    if (!customerExtId) return null;

    // Anonymous retail buyer system profile -> strictly NULL (BR-059 / BR-060)
    if (settings.systemCustomerIds.includes(customerExtId)) {
      return null;
    }

    const linkRows = await this.repo.database
      .select({
        customerId: customerExternalLinks.customerId,
        mergedIntoId: customers.mergedIntoCustomerId,
      })
      .from(customerExternalLinks)
      .innerJoin(customers, eq(customers.id, customerExternalLinks.customerId))
      .where(
        and(
          eq(customerExternalLinks.source, 'cloudshop'),
          eq(customerExternalLinks.externalId, customerExtId),
        ),
      )
      .limit(1);

    if (!linkRows[0]) {
      warnings.push({
        code: 'customer_not_found_on_document',
        message: 'Document customer external_id not found in ERP; saved with customer_id = NULL',
        meta: { customerExternalId: customerExtId },
      });
      return null;
    }

    // Follow merged_into_customer_id if the customer card was merged
    let currentId = linkRows[0].mergedIntoId ?? linkRows[0].customerId;
    for (let depth = 0; depth < 5; depth += 1) {
      const next = await this.repo.database
        .select({ mergedIntoId: customers.mergedIntoCustomerId })
        .from(customers)
        .where(eq(customers.id, currentId))
        .limit(1);
      if (!next[0]?.mergedIntoId) break;
      currentId = next[0].mergedIntoId;
    }

    return currentId;
  }

  private async upsertSupplierFromPayload(
    tx: DbExecutor,
    rawSource: unknown,
    storeExtId: string | null,
  ): Promise<string | null> {
    const parsed = extractSupplierPartyInfo(rawSource, storeExtId);
    if (!parsed) return null;

    const existing = await tx
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(and(eq(suppliers.source, 'cloudshop'), eq(suppliers.externalId, parsed.extId)))
      .limit(1);

    if (existing[0]) {
      if (parsed.name && existing[0].name !== parsed.name) {
        await tx
          .update(suppliers)
          .set({ name: parsed.name, updatedAt: this.now() })
          .where(eq(suppliers.id, existing[0].id));
      }
      return existing[0].id;
    }

    const inserted = await tx
      .insert(suppliers)
      .values({
        name: parsed.name ?? `CloudShop Supplier ${parsed.extId}`,
        source: 'cloudshop',
        externalId: parsed.extId,
        isActive: true,
      })
      .returning({ id: suppliers.id });

    return inserted[0]!.id;
  }

  /**
   * Inserts a movement idempotently using `composite_fingerprint`.
   * Increments `inventory_balances.ledger_qty` in the SAME transaction ONLY when:
   * 1. A new `stock_movements` row was actually inserted (`ON CONFLICT DO NOTHING RETURNING id`);
   * 2. An active baseline snapshot exists AND `occurredAt > activeBaseline.completedAt`
   *    (preventing double-counting of historical pre-baseline movements!).
   */
  private async insertStockMovementAndSyncLedger(
    tx: DbExecutor,
    input: {
      warehouseId: string;
      productId: string;
      movementType:
        | 'purchase_receipt'
        | 'sale'
        | 'customer_return'
        | 'supplier_return'
        | 'write_off'
        | 'adjustment';
      qtyDelta: string;
      unitCost: string | null;
      costSource: 'cloudshop_movement' | 'purchase_doc' | 'unknown';
      unitPrice: string | null;
      occurredAt: Date;
      documentType: 'sale' | 'purchase_receipt' | 'return' | 'stock_adjustment';
      documentId: string;
      documentItemId: string;
      externalId: string;
      rawPayloadId: string;
      externalQtyBefore: string | null;
      externalQtyAfter: string | null;
      activeBaseline: ActiveBaselineInfo | null;
    },
  ): Promise<boolean> {
    const inserted = await tx.execute<{ id: string }>(sql`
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
        external_id,
        external_key_kind,
        raw_payload_id,
        external_qty_before,
        external_qty_after
      ) VALUES (
        ${input.warehouseId},
        ${input.productId},
        ${input.movementType},
        ${input.qtyDelta}::numeric(14, 3),
        ${input.unitCost},
        ${input.costSource},
        ${input.unitPrice},
        ${input.occurredAt},
        ${input.documentType},
        ${input.documentId},
        ${input.documentItemId},
        'cloudshop',
        ${input.externalId},
        'composite_fingerprint',
        ${input.rawPayloadId},
        ${input.externalQtyBefore},
        ${input.externalQtyAfter}
      )
      ON CONFLICT (source, external_id) WHERE external_id IS NOT NULL DO NOTHING
      RETURNING id
    `);

    const wasInserted = inserted.rows.length > 0;
    if (!wasInserted) return false;

    if (
      input.activeBaseline &&
      input.occurredAt.getTime() > input.activeBaseline.completedAt.getTime()
    ) {
      const now = this.now();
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
        ) VALUES (
          ${input.warehouseId},
          ${input.productId},
          0,
          ${input.qtyDelta}::numeric(14, 3),
          0,
          0,
          'unknown',
          ${now}
        )
        ON CONFLICT (warehouse_id, product_id) DO UPDATE
        SET
          ledger_qty = inventory_balances.ledger_qty + ${input.qtyDelta}::numeric(14, 3),
          updated_at = ${now}
      `);
    }

    return true;
  }

  private async recordDocumentPriceHistoryIfAbsent(
    tx: DbExecutor,
    input: {
      productId: string;
      priceType: 'purchase' | 'cost';
      price: string;
      currency: string;
      effectiveFrom: Date;
      sourceDocumentType: string;
      sourceDocumentId: string;
    },
  ): Promise<void> {
    const existing = await tx
      .select({ id: productPriceHistory.id })
      .from(productPriceHistory)
      .where(
        and(
          eq(productPriceHistory.productId, input.productId),
          eq(productPriceHistory.priceType, input.priceType),
          eq(productPriceHistory.sourceDocumentType, input.sourceDocumentType),
          eq(productPriceHistory.sourceDocumentId, input.sourceDocumentId),
        ),
      )
      .limit(1);

    if (existing[0]) return;

    await tx.insert(productPriceHistory).values({
      productId: input.productId,
      priceType: input.priceType,
      price: input.price,
      currency: input.currency,
      effectiveFrom: input.effectiveFrom,
      source: input.priceType === 'purchase' ? 'cloudshop_purchase' : 'cloudshop_movement',
      sourceDocumentType: input.sourceDocumentType,
      sourceDocumentId: input.sourceDocumentId,
    });
  }

  private async updateProductLastPriceIfNewer(
    tx: DbExecutor,
    productId: string,
    priceKind: 'purchase' | 'cost',
    price: string,
    occurredAt: Date,
  ): Promise<void> {
    const latestHistory = await tx
      .select({ effectiveFrom: productPriceHistory.effectiveFrom })
      .from(productPriceHistory)
      .where(
        and(
          eq(productPriceHistory.productId, productId),
          eq(productPriceHistory.priceType, priceKind),
        ),
      )
      .orderBy(desc(productPriceHistory.effectiveFrom))
      .limit(1);

    if (
      latestHistory[0] &&
      occurredAt.getTime() < latestHistory[0].effectiveFrom.getTime()
    ) {
      return;
    }

    if (priceKind === 'purchase') {
      await tx
        .update(products)
        .set({ lastPurchasePrice: price, updatedAt: this.now() })
        .where(eq(products.id, productId));
    } else {
      await tx
        .update(products)
        .set({ lastCost: price, updatedAt: this.now() })
        .where(eq(products.id, productId));
    }
  }

  private async loadCloudShopWarehousesMap(executor: DbExecutor): Promise<Map<string, string>> {
    const rows = await executor
      .select({ id: warehouses.id, externalId: warehouses.externalId })
      .from(warehouses)
      .where(and(eq(warehouses.source, 'cloudshop'), sql`${warehouses.externalId} IS NOT NULL`));

    const map = new Map<string, string>();
    for (const row of rows) {
      if (row.externalId) {
        map.set(row.externalId, row.id);
      }
    }
    return map;
  }

  private async loadBatchPrevRawHashes(
    tx: DbExecutor,
    rawIds: string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const uniqueIds = Array.from(new Set(rawIds));
    if (uniqueIds.length === 0) return map;

    for (const chunk of chunkArray(uniqueIds, BULK_CHUNK_SIZE)) {
      const rows = await tx
        .select({ id: cloudshopRawRecords.id, payloadHash: cloudshopRawRecords.payloadHash })
        .from(cloudshopRawRecords)
        .where(inArray(cloudshopRawRecords.id, chunk));
      for (const row of rows) {
        map.set(row.id, row.payloadHash.trim());
      }
    }
    return map;
  }

  private checkPostedDocumentImmutabilityInMemory(
    targetEntityType: string,
    existing: ExistingDocRow | undefined,
    incomingRaw: RawRecordRow,
    prevRawHashes: Map<string, string>,
  ): NormalizedDocOutcome | null {
    if (!existing || existing.status !== 'posted') return null;

    if (existing.rawPayloadId === incomingRaw.id) {
      return {
        status: 'skipped_unchanged',
        targetEntityType,
        targetEntityId: existing.id,
      };
    }

    if (existing.rawPayloadId) {
      const prevHash = prevRawHashes.get(existing.rawPayloadId);
      if (prevHash && prevHash === incomingRaw.payloadHash) {
        return {
          status: 'skipped_unchanged',
          targetEntityType,
          targetEntityId: existing.id,
        };
      }
    }

    return {
      status: 'warning',
      targetEntityType,
      targetEntityId: existing.id,
      errorCode: 'posted_document_payload_changed',
      errorMessage: `Posted ${targetEntityType} (${existing.id}) received a modified CloudShop payload; preserved immutable posted document per BR-003/BR-086`,
      warnings: [
        {
          code: 'posted_document_payload_changed',
          message:
            'Incoming CloudShop raw payload differs from already-posted document; ignored to preserve immutability',
          meta: {
            existingDocumentId: existing.id,
            previousRawPayloadId: existing.rawPayloadId,
            incomingRawPayloadId: incomingRaw.id,
          },
        },
      ],
    };
  }

  private async loadBatchCustomers(
    tx: DbExecutor,
    externalIds: string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const uniqueIds = Array.from(new Set(externalIds));
    if (uniqueIds.length === 0) return map;

    const initialEntries: Array<{ externalId: string; targetId: string }> = [];
    const idsToCheckMerge = new Set<string>();

    for (const chunk of chunkArray(uniqueIds, BULK_CHUNK_SIZE)) {
      const rows = await tx
        .select({
          externalId: customerExternalLinks.externalId,
          customerId: customerExternalLinks.customerId,
          mergedIntoId: customers.mergedIntoCustomerId,
        })
        .from(customerExternalLinks)
        .innerJoin(customers, eq(customers.id, customerExternalLinks.customerId))
        .where(
          and(
            eq(customerExternalLinks.source, 'cloudshop'),
            inArray(customerExternalLinks.externalId, chunk),
          ),
        );

      for (const row of rows) {
        const nextId = row.mergedIntoId ?? row.customerId;
        initialEntries.push({ externalId: row.externalId, targetId: nextId });
        if (row.mergedIntoId) {
          idsToCheckMerge.add(row.mergedIntoId);
        }
      }
    }

    // Follow merged_into_customer_id chain in batch (up to 5 hops, 0 extra queries if no merges)
    const mergeRedirects = new Map<string, string>();
    let frontier = Array.from(idsToCheckMerge);
    for (let depth = 0; depth < 5 && frontier.length > 0; depth += 1) {
      const nextFrontier: string[] = [];
      for (const chunk of chunkArray(frontier, BULK_CHUNK_SIZE)) {
        const rows = await tx
          .select({ id: customers.id, mergedIntoId: customers.mergedIntoCustomerId })
          .from(customers)
          .where(inArray(customers.id, chunk));
        for (const row of rows) {
          if (row.mergedIntoId) {
            mergeRedirects.set(row.id, row.mergedIntoId);
            if (!mergeRedirects.has(row.mergedIntoId)) {
              nextFrontier.push(row.mergedIntoId);
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    for (const entry of initialEntries) {
      let currentId = entry.targetId;
      for (let depth = 0; depth < 5; depth += 1) {
        const redirect = mergeRedirects.get(currentId);
        if (!redirect) break;
        currentId = redirect;
      }
      map.set(entry.externalId, currentId);
    }

    return map;
  }

  private async bulkSyncSuppliers(
    tx: DbExecutor,
    partiesByExtId: Map<string, ParsedSupplierParty>,
  ): Promise<Map<string, string>> {
    const idByExt = new Map<string, string>();
    const extIds = Array.from(partiesByExtId.keys());
    if (extIds.length === 0) return idByExt;

    const existingByExt = new Map<string, { id: string; name: string }>();
    for (const chunk of chunkArray(extIds, BULK_CHUNK_SIZE)) {
      const rows = await tx
        .select({ id: suppliers.id, externalId: suppliers.externalId, name: suppliers.name })
        .from(suppliers)
        .where(and(eq(suppliers.source, 'cloudshop'), inArray(suppliers.externalId, chunk)));
      for (const row of rows) {
        if (row.externalId) {
          existingByExt.set(row.externalId, { id: row.id, name: row.name });
          idByExt.set(row.externalId, row.id);
        }
      }
    }

    const toInsert: Array<{ name: string; source: string; externalId: string; isActive: boolean }> =
      [];
    const toUpdateName: Array<{ id: string; name: string }> = [];

    for (const [extId, party] of partiesByExtId.entries()) {
      const existing = existingByExt.get(extId);
      if (!existing) {
        toInsert.push({
          name: party.name ?? `CloudShop Supplier ${extId}`,
          source: 'cloudshop',
          externalId: extId,
          isActive: true,
        });
      } else if (party.name && existing.name !== party.name) {
        toUpdateName.push({ id: existing.id, name: party.name });
      }
    }

    for (const chunk of chunkArray(toInsert, BULK_CHUNK_SIZE)) {
      const inserted = await tx
        .insert(suppliers)
        .values(chunk)
        .returning({ id: suppliers.id, externalId: suppliers.externalId });
      for (const row of inserted) {
        if (row.externalId) {
          idByExt.set(row.externalId, row.id);
        }
      }
    }

    if (toUpdateName.length > 0) {
      const now = this.now();
      for (const chunk of chunkArray(toUpdateName, BULK_CHUNK_SIZE)) {
        const valuesSql = sql.join(
          chunk.map((u) => sql`(${u.id}::uuid, ${u.name}::text)`),
          sql`, `,
        );
        await tx.execute(sql`
          UPDATE suppliers AS s
          SET name = v.name, updated_at = ${now}
          FROM (VALUES ${valuesSql}) AS v(id, name)
          WHERE s.id = v.id
        `);
      }
    }

    return idByExt;
  }

  private async bulkInsertStockMovementsAndSyncLedger(
    tx: DbExecutor,
    movements: BulkStockMovementInput[],
    activeBaseline: ActiveBaselineInfo | null,
  ): Promise<void> {
    if (movements.length === 0) return;

    const postBaselineDeltas = new Map<
      string,
      { warehouseId: string; productId: string; deltas: string[] }
    >();
    const baselineMs = activeBaseline ? activeBaseline.completedAt.getTime() : null;

    for (const chunk of chunkArray(movements, BULK_CHUNK_SIZE)) {
      const valuesSql = sql.join(
        chunk.map(
          (m) => sql`(
            ${m.warehouseId}::uuid,
            ${m.productId}::uuid,
            ${m.movementType}::text,
            ${m.qtyDelta}::numeric(14, 3),
            ${m.unitCost}::numeric(14, 2),
            ${m.costSource}::text,
            ${m.unitPrice}::numeric(14, 2),
            ${m.occurredAt}::timestamptz,
            ${m.documentType}::text,
            ${m.documentId}::uuid,
            ${m.documentItemId}::uuid,
            'cloudshop',
            ${m.externalId}::text,
            'composite_fingerprint',
            ${m.rawPayloadId}::uuid,
            ${m.externalQtyBefore}::numeric(14, 3),
            ${m.externalQtyAfter}::numeric(14, 3)
          )`,
        ),
        sql`, `,
      );

      const inserted = await tx.execute<{
        warehouse_id: string;
        product_id: string;
        qty_delta: string;
        occurred_at: Date | string;
      }>(sql`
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
          external_id,
          external_key_kind,
          raw_payload_id,
          external_qty_before,
          external_qty_after
        ) VALUES ${valuesSql}
        ON CONFLICT (source, external_id) WHERE external_id IS NOT NULL DO NOTHING
        RETURNING warehouse_id, product_id, qty_delta::text AS qty_delta, occurred_at
      `);

      if (baselineMs !== null) {
        for (const row of inserted.rows) {
          const occurredMs = new Date(row.occurred_at).getTime();
          if (occurredMs > baselineMs) {
            const key = `${row.warehouse_id}|${row.product_id}`;
            const entry = postBaselineDeltas.get(key) ?? {
              warehouseId: row.warehouse_id,
              productId: row.product_id,
              deltas: [],
            };
            entry.deltas.push(row.qty_delta);
            postBaselineDeltas.set(key, entry);
          }
        }
      }
    }

    if (postBaselineDeltas.size > 0) {
      const now = this.now();
      const aggregated = Array.from(postBaselineDeltas.values()).map((entry) => ({
        warehouseId: entry.warehouseId,
        productId: entry.productId,
        netDelta: addDecimalStrings(entry.deltas, 3),
      }));

      for (const chunk of chunkArray(aggregated, BULK_CHUNK_SIZE)) {
        const valuesSql = sql.join(
          chunk.map(
            (b) => sql`(
              ${b.warehouseId}::uuid,
              ${b.productId}::uuid,
              0::numeric(14, 3),
              ${b.netDelta}::numeric(14, 3),
              0::numeric(14, 3),
              0::numeric(14, 3),
              'unknown'::text,
              ${now}::timestamptz
            )`,
          ),
          sql`, `,
        );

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
          ) VALUES ${valuesSql}
          ON CONFLICT (warehouse_id, product_id) DO UPDATE
          SET
            ledger_qty = inventory_balances.ledger_qty + EXCLUDED.ledger_qty,
            updated_at = EXCLUDED.updated_at
        `);
      }
    }
  }

  private async bulkSyncDocumentPriceHistoryAndLastPrice(
    tx: DbExecutor,
    entries: BulkPriceHistoryInput[],
    priceKind: 'purchase' | 'cost',
    sourceDocumentType: 'purchase_receipt' | 'sale',
  ): Promise<void> {
    if (entries.length === 0) return;

    // 1. Deduplicate history inserts per (productId, priceType, sourceDocumentType, sourceDocumentId) keeping first line
    const dedupHistory = new Map<string, BulkPriceHistoryInput>();
    const existingDocIdsToCheck = new Set<string>();
    const latestCandidateByProduct = new Map<string, { price: string; occurredAt: Date }>();

    for (const entry of entries) {
      const histKey = `${entry.productId}|${entry.sourceDocumentId}`;
      if (!dedupHistory.has(histKey)) {
        dedupHistory.set(histKey, entry);
        if (entry.isFromExistingDoc) {
          existingDocIdsToCheck.add(entry.sourceDocumentId);
        }
      }

      const prevLatest = latestCandidateByProduct.get(entry.productId);
      if (!prevLatest || entry.effectiveFrom.getTime() >= prevLatest.occurredAt.getTime()) {
        latestCandidateByProduct.set(entry.productId, {
          price: entry.price,
          occurredAt: entry.effectiveFrom,
        });
      }
    }

    const alreadyRecordedKeys = new Set<string>();
    if (existingDocIdsToCheck.size > 0) {
      for (const chunk of chunkArray(Array.from(existingDocIdsToCheck), BULK_CHUNK_SIZE)) {
        const rows = await tx
          .select({
            productId: productPriceHistory.productId,
            sourceDocumentId: productPriceHistory.sourceDocumentId,
          })
          .from(productPriceHistory)
          .where(
            and(
              eq(productPriceHistory.priceType, priceKind),
              eq(productPriceHistory.sourceDocumentType, sourceDocumentType),
              inArray(productPriceHistory.sourceDocumentId, chunk),
            ),
          );
        for (const row of rows) {
          if (row.sourceDocumentId) {
            alreadyRecordedKeys.add(`${row.productId}|${row.sourceDocumentId}`);
          }
        }
      }
    }

    const historyToInsert: Array<{
      productId: string;
      priceType: 'purchase' | 'cost';
      price: string;
      currency: string;
      effectiveFrom: Date;
      source: string;
      sourceDocumentType: string;
      sourceDocumentId: string;
    }> = [];

    for (const [key, entry] of dedupHistory.entries()) {
      if (alreadyRecordedKeys.has(key)) continue;
      historyToInsert.push({
        productId: entry.productId,
        priceType: priceKind,
        price: entry.price,
        currency: entry.currency,
        effectiveFrom: entry.effectiveFrom,
        source: priceKind === 'purchase' ? 'cloudshop_purchase' : 'cloudshop_movement',
        sourceDocumentType,
        sourceDocumentId: entry.sourceDocumentId,
      });
    }

    for (const chunk of chunkArray(historyToInsert, BULK_CHUNK_SIZE)) {
      await tx.insert(productPriceHistory).values(chunk);
    }

    // 2. Compare candidate timestamps against MAX(effective_from) in product_price_history and bulk-update products
    const productIds = Array.from(latestCandidateByProduct.keys());
    const maxEffByProduct = new Map<string, number>();

    for (const chunk of chunkArray(productIds, BULK_CHUNK_SIZE)) {
      const idParams = sql.join(
        chunk.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const rows = await tx.execute<{
        product_id: string;
        max_eff: Date | string;
      }>(sql`
        SELECT product_id, MAX(effective_from) AS max_eff
        FROM product_price_history
        WHERE product_id IN (${idParams})
          AND price_type = ${priceKind}
        GROUP BY product_id
      `);
      for (const row of rows.rows) {
        maxEffByProduct.set(row.product_id, new Date(row.max_eff).getTime());
      }
    }

    const productsToUpdate: Array<{ productId: string; price: string }> = [];
    for (const [productId, candidate] of latestCandidateByProduct.entries()) {
      const maxEffMs = maxEffByProduct.get(productId);
      if (maxEffMs === undefined || candidate.occurredAt.getTime() >= maxEffMs) {
        productsToUpdate.push({ productId, price: candidate.price });
      }
    }

    if (productsToUpdate.length > 0) {
      const now = this.now();
      for (const chunk of chunkArray(productsToUpdate, BULK_CHUNK_SIZE)) {
        const valuesSql = sql.join(
          chunk.map((u) => sql`(${u.productId}::uuid, ${u.price}::numeric(14, 2))`),
          sql`, `,
        );
        if (priceKind === 'purchase') {
          await tx.execute(sql`
            UPDATE products AS p
            SET last_purchase_price = v.price, updated_at = ${now}
            FROM (VALUES ${valuesSql}) AS v(id, price)
            WHERE p.id = v.id
          `);
        } else {
          await tx.execute(sql`
            UPDATE products AS p
            SET last_cost = v.price, updated_at = ${now}
            FROM (VALUES ${valuesSql}) AS v(id, price)
            WHERE p.id = v.id
          `);
        }
      }
    }
  }

  private async processPurchasesWave(
    wave: RawRecordRow[],
    ctx: BatchWaveContext,
  ): Promise<NormalizedDocOutcome[]> {
    return this.repo.database.transaction(async (tx) => {
      const extIds = wave.map((r) => r.externalId);
      const existingByExt = new Map<string, ExistingDocRow>();
      for (const chunk of chunkArray(extIds, BULK_CHUNK_SIZE)) {
        const rows = await tx
          .select({
            id: purchaseReceipts.id,
            externalId: purchaseReceipts.externalId,
            status: purchaseReceipts.status,
            rawPayloadId: purchaseReceipts.rawPayloadId,
          })
          .from(purchaseReceipts)
          .where(
            and(
              eq(purchaseReceipts.source, 'cloudshop'),
              inArray(purchaseReceipts.externalId, chunk),
            ),
          );
        for (const row of rows) {
          if (row.externalId) {
            existingByExt.set(row.externalId, {
              id: row.id,
              externalId: row.externalId,
              status: row.status,
              rawPayloadId: row.rawPayloadId,
            });
          }
        }
      }

      const prevRawIdsToCheck: string[] = [];
      for (const raw of wave) {
        const existing = existingByExt.get(raw.externalId);
        if (
          existing &&
          existing.status === 'posted' &&
          existing.rawPayloadId &&
          existing.rawPayloadId !== raw.id
        ) {
          prevRawIdsToCheck.push(existing.rawPayloadId);
        }
      }
      const prevRawHashes = await this.loadBatchPrevRawHashes(tx, prevRawIdsToCheck);

      // First pass: check immutability & warehouse, collect needed product external IDs
      const outcomes: Array<NormalizedDocOutcome | null> = new Array(wave.length).fill(null);
      const parsedCandidates: Array<{
        index: number;
        raw: RawRecordRow;
        existing: ExistingDocRow | undefined;
        warehouseId: string;
        storeExtId: string;
        lines: ParsedRawLineItem[];
      }> = [];
      const neededProductExtIds: Array<string | null> = [];

      for (let i = 0; i < wave.length; i += 1) {
        const raw = wave[i]!;
        const existing = existingByExt.get(raw.externalId);
        const guard = this.checkPostedDocumentImmutabilityInMemory(
          'purchase_receipt',
          existing,
          raw,
          prevRawHashes,
        );
        if (guard) {
          outcomes[i] = guard;
          continue;
        }

        const whResult = this.resolveDocumentWarehouseInMemory(
          raw.rawPayload,
          ctx.settings,
          ctx.warehousesByExternalId,
        );
        if ('outcome' in whResult) {
          outcomes[i] = whResult.outcome;
          continue;
        }

        const lines = extractRawLineItems(raw.rawPayload).filter(
          (line) => compareDecimalStrings(line.absQty, '0.000', 3) > 0,
        );
        for (const line of lines) {
          neededProductExtIds.push(line.externalProductId);
        }
        parsedCandidates.push({
          index: i,
          raw,
          existing,
          warehouseId: whResult.warehouseId,
          storeExtId: whResult.storeExtId,
          lines,
        });
      }

      const productMap = await this.resolveProductMap(neededProductExtIds, tx);

      // Second pass: validate products & prepare supplier/header/item payloads
      const supplierParties = new Map<string, ParsedSupplierParty>();
      const readyDocs: Array<{
        index: number;
        raw: RawRecordRow;
        docId: string;
        isExisting: boolean;
        warehouseId: string;
        supplierExtId: string | null;
        receiptNumber: string;
        status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
        occurredAt: Date;
        computedSubtotal: string;
        discountAmount: string;
        totalAmount: string;
        externalFinancialStatus: string | null;
        note: string | null;
        externalUuid: string | null;
        lines: ParsedRawLineItem[];
        warnings: NormalizationWarning[];
      }> = [];

      for (const cand of parsedCandidates) {
        let missingProductExtId: string | null | undefined;
        for (const line of cand.lines) {
          if (!line.externalProductId || !productMap.has(line.externalProductId)) {
            missingProductExtId = line.externalProductId;
            break;
          }
        }
        if (missingProductExtId !== undefined) {
          outcomes[cand.index] = {
            status: 'failed',
            targetEntityType: 'purchase_receipt',
            errorCode: 'product_not_found',
            errorMessage: `Purchase ${cand.raw.externalId} references unnormalized product external_id=${missingProductExtId ?? '<missing>'}`,
          };
          continue;
        }

        const payload = cand.raw.rawPayload;
        const supplierParty = extractSupplierPartyInfo(payload['source'], cand.storeExtId);
        if (supplierParty) {
          const prev = supplierParties.get(supplierParty.extId);
          supplierParties.set(supplierParty.extId, {
            extId: supplierParty.extId,
            name: supplierParty.name ?? prev?.name ?? null,
          });
        }

        const occurredAt = extractDocumentOccurredAt(
          payload,
          cand.raw,
          ctx.settings.accountTimezoneOffsetSeconds,
        );
        const status = extractDocumentStatus(payload);
        const receiptNumber =
          readTrimmedString(payload['number']) ?? `CS-PR-${cand.raw.externalId}`;
        const externalUuid = readTrimmedString(payload['uuid']);
        const externalFinancialStatus = readTrimmedString(payload['financial_status']);
        const note = readTrimmedString(payload['note']);
        const discountAmount = toMoneyString(payload['discount']) ?? '0.00';
        const computedSubtotal =
          cand.lines.length > 0 ? addDecimalStrings(cand.lines.map((l) => l.lineTotal), 2) : '0.00';
        const totalAmount = toMoneyString(payload['total_price']) ?? computedSubtotal;
        const warnings: NormalizationWarning[] = [];
        if (cand.lines.length === 0) {
          warnings.push({
            code: 'empty_document_lines',
            message: 'Purchase receipt has no positive line items',
          });
        }

        readyDocs.push({
          index: cand.index,
          raw: cand.raw,
          docId: cand.existing ? cand.existing.id : crypto.randomUUID(),
          isExisting: Boolean(cand.existing),
          warehouseId: cand.warehouseId,
          supplierExtId: supplierParty?.extId ?? null,
          receiptNumber,
          status,
          occurredAt,
          computedSubtotal,
          discountAmount,
          totalAmount,
          externalFinancialStatus,
          note,
          externalUuid,
          lines: cand.lines,
          warnings,
        });
      }

      const supplierIdByExt = await this.bulkSyncSuppliers(tx, supplierParties);

      // Insert new headers in bulk & update rare non-posted existing headers
      const newHeaderRows: Array<typeof purchaseReceipts.$inferInsert> = [];
      const existingDocIdsToReplaceItems: string[] = [];

      for (const doc of readyDocs) {
        const supplierId = doc.supplierExtId ? (supplierIdByExt.get(doc.supplierExtId) ?? null) : null;
        if (doc.isExisting) {
          existingDocIdsToReplaceItems.push(doc.docId);
          await tx
            .update(purchaseReceipts)
            .set({
              receiptNumber: doc.receiptNumber,
              supplierId,
              warehouseId: doc.warehouseId,
              status: doc.status,
              receivedAt: doc.occurredAt,
              postedAt: doc.status === 'posted' ? doc.occurredAt : null,
              subtotalAmount: doc.computedSubtotal,
              discountAmount: doc.discountAmount,
              totalAmount: doc.totalAmount,
              externalFinancialStatus: doc.externalFinancialStatus,
              note: doc.note,
              externalUuid: doc.externalUuid,
              rawPayloadId: doc.raw.id,
            })
            .where(eq(purchaseReceipts.id, doc.docId));
        } else {
          newHeaderRows.push({
            id: doc.docId,
            receiptNumber: doc.receiptNumber,
            supplierId,
            warehouseId: doc.warehouseId,
            status: doc.status,
            receivedAt: doc.occurredAt,
            postedAt: doc.status === 'posted' ? doc.occurredAt : null,
            subtotalAmount: doc.computedSubtotal,
            discountAmount: doc.discountAmount,
            extraCostsAmount: '0.00',
            totalAmount: doc.totalAmount,
            externalFinancialStatus: doc.externalFinancialStatus,
            note: doc.note,
            source: 'cloudshop',
            externalId: doc.raw.externalId,
            externalUuid: doc.externalUuid,
            rawPayloadId: doc.raw.id,
          });
        }
      }

      for (const chunk of chunkArray(newHeaderRows, BULK_CHUNK_SIZE)) {
        await tx.insert(purchaseReceipts).values(chunk);
      }
      if (existingDocIdsToReplaceItems.length > 0) {
        for (const chunk of chunkArray(existingDocIdsToReplaceItems, BULK_CHUNK_SIZE)) {
          await tx
            .delete(purchaseReceiptItems)
            .where(inArray(purchaseReceiptItems.receiptId, chunk));
        }
      }

      // Build bulk items, stock movements, and price history
      const itemRows: Array<typeof purchaseReceiptItems.$inferInsert> = [];
      const movementRows: BulkStockMovementInput[] = [];
      const priceHistoryRows: BulkPriceHistoryInput[] = [];

      for (const doc of readyDocs) {
        for (const line of doc.lines) {
          const productId = productMap.get(line.externalProductId!)!;
          const unitPrice =
            compareDecimalStrings(line.unitPrice, '0.00', 2) >= 0 ? line.unitPrice : '0.00';
          const itemId = crypto.randomUUID();
          itemRows.push({
            id: itemId,
            receiptId: doc.docId,
            productId,
            qty: line.absQty,
            unitPrice,
            allocatedExtraCost: '0.00',
            lineTotal: line.lineTotal,
          });

          if (doc.status === 'posted') {
            const fingerprint = computeStockMovementFingerprint({
              docType: 'purchase_receipt',
              externalDocId: doc.raw.externalId,
              lineIndex: line.lineIndex,
              externalProductId: line.externalProductId!,
              qtyDelta: line.absQty,
            });
            movementRows.push({
              warehouseId: doc.warehouseId,
              productId,
              movementType: 'purchase_receipt',
              qtyDelta: line.absQty,
              unitCost: unitPrice,
              costSource: 'purchase_doc',
              unitPrice,
              occurredAt: doc.occurredAt,
              documentType: 'purchase_receipt',
              documentId: doc.docId,
              documentItemId: itemId,
              externalId: fingerprint,
              rawPayloadId: doc.raw.id,
              externalQtyBefore: null,
              externalQtyAfter: null,
            });

            if (compareDecimalStrings(unitPrice, '0.00', 2) > 0) {
              priceHistoryRows.push({
                productId,
                priceType: 'purchase',
                price: unitPrice,
                currency: ctx.settings.defaultCurrency,
                effectiveFrom: doc.occurredAt,
                sourceDocumentType: 'purchase_receipt',
                sourceDocumentId: doc.docId,
                isFromExistingDoc: doc.isExisting,
              });
            }
          }
        }

        outcomes[doc.index] = {
          status: doc.warnings.length > 0 ? 'warning' : 'processed',
          targetEntityType: 'purchase_receipt',
          targetEntityId: doc.docId,
          warnings: doc.warnings,
        };
      }

      for (const chunk of chunkArray(itemRows, BULK_CHUNK_SIZE)) {
        await tx.insert(purchaseReceiptItems).values(chunk);
      }

      await this.bulkInsertStockMovementsAndSyncLedger(tx, movementRows, ctx.activeBaseline);
      await this.bulkSyncDocumentPriceHistoryAndLastPrice(
        tx,
        priceHistoryRows,
        'purchase',
        'purchase_receipt',
      );

      const finalizedOutcomes = outcomes.map((o) => o!);
      const importInputs: ImportResultWriteInput[] = wave.map((raw, idx) => {
        const outcome = finalizedOutcomes[idx]!;
        return {
          rawRecordId: raw.id,
          syncRunId: ctx.resolveSyncRunId(raw),
          targetEntityType: outcome.targetEntityType ?? null,
          targetEntityId: outcome.targetEntityId ?? null,
          processingStatus: outcome.status,
          errorCode: outcome.errorCode ?? null,
          errorMessage: outcome.errorMessage ?? null,
          warnings: outcome.warnings ?? null,
        };
      });
      await this.repo.recordImportResultsBatch(importInputs, tx);

      return finalizedOutcomes;
    });
  }

  private async processSalesWave(
    wave: RawRecordRow[],
    ctx: BatchWaveContext,
  ): Promise<NormalizedDocOutcome[]> {
    return this.repo.database.transaction(async (tx) => {
      const outcomes: Array<NormalizedDocOutcome | null> = new Array(wave.length).fill(null);

      // Step 0: Filter out `tags === 'return_sales'` records BEFORE any DB lookups
      const nonReturnSales: Array<{ index: number; raw: RawRecordRow }> = [];
      for (let i = 0; i < wave.length; i += 1) {
        const raw = wave[i]!;
        if (isReturnSalePayload(raw.rawPayload)) {
          outcomes[i] = {
            status: 'skipped_unchanged',
            targetEntityType: 'sale',
            targetEntityId: null,
            errorCode: 'return_sale_in_sales_stream',
            errorMessage:
              'Skipped raw sale record with tags=return_sales; customer returns are normalized exclusively by the return_sale stream',
          };
        } else {
          nonReturnSales.push({ index: i, raw });
        }
      }

      if (nonReturnSales.length === 0) {
        const finalized = outcomes.map((o) => o!);
        await this.repo.recordImportResultsBatch(
          wave.map((raw, idx) => {
            const outcome = finalized[idx]!;
            return {
              rawRecordId: raw.id,
              syncRunId: ctx.resolveSyncRunId(raw),
              targetEntityType: outcome.targetEntityType ?? null,
              targetEntityId: outcome.targetEntityId ?? null,
              processingStatus: outcome.status,
              errorCode: outcome.errorCode ?? null,
              errorMessage: outcome.errorMessage ?? null,
              warnings: outcome.warnings ?? null,
            };
          }),
          tx,
        );
        return finalized;
      }

      const extIds = nonReturnSales.map((entry) => entry.raw.externalId);
      const existingByExt = new Map<string, ExistingDocRow>();
      for (const chunk of chunkArray(extIds, BULK_CHUNK_SIZE)) {
        const rows = await tx
          .select({
            id: sales.id,
            externalId: sales.externalId,
            status: sales.status,
            rawPayloadId: sales.rawPayloadId,
          })
          .from(sales)
          .where(and(eq(sales.source, 'cloudshop'), inArray(sales.externalId, chunk)));
        for (const row of rows) {
          if (row.externalId) {
            existingByExt.set(row.externalId, {
              id: row.id,
              externalId: row.externalId,
              status: row.status,
              rawPayloadId: row.rawPayloadId,
            });
          }
        }
      }

      const prevRawIdsToCheck: string[] = [];
      for (const entry of nonReturnSales) {
        const existing = existingByExt.get(entry.raw.externalId);
        if (
          existing &&
          existing.status === 'posted' &&
          existing.rawPayloadId &&
          existing.rawPayloadId !== entry.raw.id
        ) {
          prevRawIdsToCheck.push(existing.rawPayloadId);
        }
      }
      const prevRawHashes = await this.loadBatchPrevRawHashes(tx, prevRawIdsToCheck);

      const systemCustomerSet = new Set(ctx.settings.systemCustomerIds);
      const parsedCandidates: Array<{
        index: number;
        raw: RawRecordRow;
        existing: ExistingDocRow | undefined;
        warehouseId: string;
        storeExtId: string;
        lines: ParsedRawLineItem[];
        customerExtId: string | null;
      }> = [];
      const neededProductExtIds: Array<string | null> = [];
      const neededCustomerExtIds: string[] = [];

      for (const entry of nonReturnSales) {
        const existing = existingByExt.get(entry.raw.externalId);
        const guard = this.checkPostedDocumentImmutabilityInMemory(
          'sale',
          existing,
          entry.raw,
          prevRawHashes,
        );
        if (guard) {
          outcomes[entry.index] = guard;
          continue;
        }

        const whResult = this.resolveDocumentWarehouseInMemory(
          entry.raw.rawPayload,
          ctx.settings,
          ctx.warehousesByExternalId,
        );
        if ('outcome' in whResult) {
          outcomes[entry.index] = whResult.outcome;
          continue;
        }

        const lines = extractRawLineItems(entry.raw.rawPayload).filter(
          (line) => compareDecimalStrings(line.absQty, '0.000', 3) > 0,
        );
        for (const line of lines) {
          neededProductExtIds.push(line.externalProductId);
        }

        const customerExtId = extractSaleCustomerExternalId(
          entry.raw.rawPayload,
          whResult.storeExtId,
        );
        if (customerExtId && !systemCustomerSet.has(customerExtId)) {
          neededCustomerExtIds.push(customerExtId);
        }

        parsedCandidates.push({
          index: entry.index,
          raw: entry.raw,
          existing,
          warehouseId: whResult.warehouseId,
          storeExtId: whResult.storeExtId,
          lines,
          customerExtId,
        });
      }

      const productMap = await this.resolveProductMap(neededProductExtIds, tx);
      const customerMap = await this.loadBatchCustomers(tx, neededCustomerExtIds);

      const readyDocs: Array<{
        index: number;
        raw: RawRecordRow;
        docId: string;
        isExisting: boolean;
        warehouseId: string;
        customerId: string | null;
        saleNumber: string;
        status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
        occurredAt: Date;
        computedSubtotal: string;
        discountAmount: string;
        totalAmount: string;
        totalCost: string | null;
        costCompleteness: 'full' | 'partial' | 'missing';
        paymentMethodSummary: ReturnType<typeof parsePaymentMethodSummary>['summary'];
        externalFinancialStatus: string | null;
        note: string | null;
        externalUuid: string | null;
        lines: ParsedRawLineItem[];
        movementMatches: ReturnType<typeof matchInventoryMovementsToSaleLines>;
        warnings: NormalizationWarning[];
      }> = [];

      for (const cand of parsedCandidates) {
        let missingInvProductExtId: string | null | undefined;
        for (const line of cand.lines) {
          const hasLink = line.externalProductId ? productMap.has(line.externalProductId) : false;
          if (!hasLink && !isNonInventoryLineType(line.productType)) {
            missingInvProductExtId = line.externalProductId;
            break;
          }
        }
        if (missingInvProductExtId !== undefined) {
          outcomes[cand.index] = {
            status: 'failed',
            targetEntityType: 'sale',
            errorCode: 'product_not_found',
            errorMessage: `Sale ${cand.raw.externalId} references unnormalized inventory product external_id=${missingInvProductExtId ?? '<missing>'}`,
          };
          continue;
        }

        const payload = cand.raw.rawPayload;
        const warnings: NormalizationWarning[] = [];

        let customerId: string | null = null;
        if (cand.customerExtId && !systemCustomerSet.has(cand.customerExtId)) {
          const resolved = customerMap.get(cand.customerExtId);
          if (resolved) {
            customerId = resolved;
          } else {
            warnings.push({
              code: 'customer_not_found_on_document',
              message:
                'Document customer external_id not found in ERP; saved with customer_id = NULL',
              meta: { customerExternalId: cand.customerExtId },
            });
          }
        }

        const paymentParsed = parsePaymentMethodSummary(
          payload['orders'],
          ctx.settings.paymentAccountMap,
        );
        warnings.push(...paymentParsed.warnings);

        const inventoryLineCandidates = cand.lines
          .filter((line) => line.externalProductId && productMap.has(line.externalProductId))
          .map((line) => ({
            lineIndex: line.lineIndex,
            absQty: line.absQty,
            unitPrice: line.unitPrice,
          }));
        const movementMatches = matchInventoryMovementsToSaleLines(
          inventoryLineCandidates,
          payload['inventory_movements'],
        );

        let inventoryLinesCount = 0;
        let knownCostLinesCount = 0;
        const lineCostTotals: string[] = [];

        for (const line of cand.lines) {
          const isInventory = Boolean(
            line.externalProductId && productMap.has(line.externalProductId),
          );
          if (!isInventory) {
            warnings.push({
              code: 'unlinked_service_line_item',
              message: `Non-inventory line "${line.productName}" saved with product_id = NULL`,
              meta: { lineIndex: line.lineIndex, productType: line.productType },
            });
            continue;
          }

          inventoryLinesCount += 1;
          const matched = movementMatches.get(line.lineIndex);
          if (matched) {
            warnings.push(...matched.warnings);
            if (matched.unitCost !== null && matched.costSource === 'cloudshop_movement') {
              knownCostLinesCount += 1;
              lineCostTotals.push(multiplyQtyAndMoney(line.absQty, matched.unitCost));
            }
          }
        }

        let costCompleteness: 'full' | 'partial' | 'missing' = 'missing';
        let totalCost: string | null = null;
        if (inventoryLinesCount > 0 && knownCostLinesCount === inventoryLinesCount) {
          costCompleteness = 'full';
          totalCost = addDecimalStrings(lineCostTotals, 2);
        } else if (knownCostLinesCount > 0) {
          costCompleteness = 'partial';
          totalCost = null;
        }

        const occurredAt = extractDocumentOccurredAt(
          payload,
          cand.raw,
          ctx.settings.accountTimezoneOffsetSeconds,
        );
        const status = extractDocumentStatus(payload);
        const saleNumber = readTrimmedString(payload['number']) ?? `CS-SALE-${cand.raw.externalId}`;
        const externalUuid = readTrimmedString(payload['uuid']);
        const externalFinancialStatus = readTrimmedString(payload['financial_status']);
        const note = readTrimmedString(payload['note']);
        const discountAmount = toMoneyString(payload['discount']) ?? '0.00';
        const computedSubtotal =
          cand.lines.length > 0 ? addDecimalStrings(cand.lines.map((l) => l.lineTotal), 2) : '0.00';
        const totalAmount = toMoneyString(payload['total_price']) ?? computedSubtotal;

        readyDocs.push({
          index: cand.index,
          raw: cand.raw,
          docId: cand.existing ? cand.existing.id : crypto.randomUUID(),
          isExisting: Boolean(cand.existing),
          warehouseId: cand.warehouseId,
          customerId,
          saleNumber,
          status,
          occurredAt,
          computedSubtotal,
          discountAmount,
          totalAmount,
          totalCost,
          costCompleteness,
          paymentMethodSummary: paymentParsed.summary,
          externalFinancialStatus,
          note,
          externalUuid,
          lines: cand.lines,
          movementMatches,
          warnings,
        });
      }

      const newHeaderRows: Array<typeof sales.$inferInsert> = [];
      const existingDocIdsToReplaceItems: string[] = [];

      for (const doc of readyDocs) {
        if (doc.isExisting) {
          existingDocIdsToReplaceItems.push(doc.docId);
          await tx
            .update(sales)
            .set({
              saleNumber: doc.saleNumber,
              channel: 'retail_pos',
              warehouseId: doc.warehouseId,
              customerId: doc.customerId,
              status: doc.status,
              soldAt: doc.occurredAt,
              postedAt: doc.status === 'posted' ? doc.occurredAt : null,
              subtotalAmount: doc.computedSubtotal,
              discountAmount: doc.discountAmount,
              totalAmount: doc.totalAmount,
              totalCost: doc.totalCost,
              costCompleteness: doc.costCompleteness,
              paymentMethodSummary: doc.paymentMethodSummary,
              externalFinancialStatus: doc.externalFinancialStatus,
              note: doc.note,
              externalUuid: doc.externalUuid,
              rawPayloadId: doc.raw.id,
            })
            .where(eq(sales.id, doc.docId));
        } else {
          newHeaderRows.push({
            id: doc.docId,
            saleNumber: doc.saleNumber,
            channel: 'retail_pos',
            warehouseId: doc.warehouseId,
            customerId: doc.customerId,
            status: doc.status,
            soldAt: doc.occurredAt,
            postedAt: doc.status === 'posted' ? doc.occurredAt : null,
            subtotalAmount: doc.computedSubtotal,
            discountAmount: doc.discountAmount,
            totalAmount: doc.totalAmount,
            totalCost: doc.totalCost,
            costCompleteness: doc.costCompleteness,
            paymentMethodSummary: doc.paymentMethodSummary,
            externalFinancialStatus: doc.externalFinancialStatus,
            externalReflectionStatus: 'not_applicable',
            note: doc.note,
            source: 'cloudshop',
            externalId: doc.raw.externalId,
            externalUuid: doc.externalUuid,
            rawPayloadId: doc.raw.id,
          });
        }
      }

      for (const chunk of chunkArray(newHeaderRows, BULK_CHUNK_SIZE)) {
        await tx.insert(sales).values(chunk);
      }
      if (existingDocIdsToReplaceItems.length > 0) {
        for (const chunk of chunkArray(existingDocIdsToReplaceItems, BULK_CHUNK_SIZE)) {
          await tx.delete(saleItems).where(inArray(saleItems.saleId, chunk));
        }
      }

      const itemRows: Array<typeof saleItems.$inferInsert> = [];
      const movementRows: BulkStockMovementInput[] = [];
      const priceHistoryRows: BulkPriceHistoryInput[] = [];

      for (const doc of readyDocs) {
        for (const line of doc.lines) {
          const productId = line.externalProductId
            ? (productMap.get(line.externalProductId) ?? null)
            : null;
          const matched = doc.movementMatches.get(line.lineIndex);
          const unitCost = matched?.unitCost ?? null;
          const costSource = matched?.costSource ?? 'unknown';
          const itemId = crypto.randomUUID();

          itemRows.push({
            id: itemId,
            saleId: doc.docId,
            productId,
            productNameSnapshot: line.productName,
            skuSnapshot: line.productSku,
            qty: line.absQty,
            unitPrice: line.unitPrice,
            discountAmount: line.discountAmount,
            lineTotal: line.lineTotal,
            unitCost,
            costSource,
          });

          if (doc.status === 'posted' && productId !== null && line.externalProductId) {
            const qtyDelta = negateDecimalString(line.absQty, 3);
            const fingerprint = computeStockMovementFingerprint({
              docType: 'sale',
              externalDocId: doc.raw.externalId,
              lineIndex: line.lineIndex,
              externalProductId: line.externalProductId,
              qtyDelta,
            });

            movementRows.push({
              warehouseId: doc.warehouseId,
              productId,
              movementType: 'sale',
              qtyDelta,
              unitCost,
              costSource,
              unitPrice: line.unitPrice,
              occurredAt: doc.occurredAt,
              documentType: 'sale',
              documentId: doc.docId,
              documentItemId: itemId,
              externalId: fingerprint,
              rawPayloadId: doc.raw.id,
              externalQtyBefore: matched?.externalQtyBefore ?? null,
              externalQtyAfter: matched?.externalQtyAfter ?? null,
            });

            if (unitCost !== null && costSource === 'cloudshop_movement') {
              priceHistoryRows.push({
                productId,
                priceType: 'cost',
                price: unitCost,
                currency: ctx.settings.defaultCurrency,
                effectiveFrom: doc.occurredAt,
                sourceDocumentType: 'sale',
                sourceDocumentId: doc.docId,
                isFromExistingDoc: doc.isExisting,
              });
            }
          }
        }

        outcomes[doc.index] = {
          status: doc.warnings.length > 0 ? 'warning' : 'processed',
          targetEntityType: 'sale',
          targetEntityId: doc.docId,
          warnings: doc.warnings,
        };
      }

      for (const chunk of chunkArray(itemRows, BULK_CHUNK_SIZE)) {
        await tx.insert(saleItems).values(chunk);
      }

      await this.bulkInsertStockMovementsAndSyncLedger(tx, movementRows, ctx.activeBaseline);
      await this.bulkSyncDocumentPriceHistoryAndLastPrice(tx, priceHistoryRows, 'cost', 'sale');

      const finalizedOutcomes = outcomes.map((o) => o!);
      const importInputs: ImportResultWriteInput[] = wave.map((raw, idx) => {
        const outcome = finalizedOutcomes[idx]!;
        return {
          rawRecordId: raw.id,
          syncRunId: ctx.resolveSyncRunId(raw),
          targetEntityType: outcome.targetEntityType ?? null,
          targetEntityId: outcome.targetEntityId ?? null,
          processingStatus: outcome.status,
          errorCode: outcome.errorCode ?? null,
          errorMessage: outcome.errorMessage ?? null,
          warnings: outcome.warnings ?? null,
        };
      });
      await this.repo.recordImportResultsBatch(importInputs, tx);

      return finalizedOutcomes;
    });
  }

  private async processReturnsWave(
    wave: RawRecordRow[],
    returnType: 'customer_return' | 'supplier_return',
    ctx: BatchWaveContext,
  ): Promise<NormalizedDocOutcome[]> {
    return this.repo.database.transaction(async (tx) => {
      const extIds = wave.map((r) => r.externalId);
      const existingByExt = new Map<string, ExistingDocRow>();
      for (const chunk of chunkArray(extIds, BULK_CHUNK_SIZE)) {
        const rows = await tx
          .select({
            id: returns.id,
            externalId: returns.externalId,
            status: returns.status,
            rawPayloadId: returns.rawPayloadId,
          })
          .from(returns)
          .where(and(eq(returns.source, 'cloudshop'), inArray(returns.externalId, chunk)));
        for (const row of rows) {
          if (row.externalId) {
            existingByExt.set(row.externalId, {
              id: row.id,
              externalId: row.externalId,
              status: row.status,
              rawPayloadId: row.rawPayloadId,
            });
          }
        }
      }

      const prevRawIdsToCheck: string[] = [];
      for (const raw of wave) {
        const existing = existingByExt.get(raw.externalId);
        if (
          existing &&
          existing.status === 'posted' &&
          existing.rawPayloadId &&
          existing.rawPayloadId !== raw.id
        ) {
          prevRawIdsToCheck.push(existing.rawPayloadId);
        }
      }
      const prevRawHashes = await this.loadBatchPrevRawHashes(tx, prevRawIdsToCheck);

      const systemCustomerSet = new Set(ctx.settings.systemCustomerIds);
      const outcomes: Array<NormalizedDocOutcome | null> = new Array(wave.length).fill(null);
      const parsedCandidates: Array<{
        index: number;
        raw: RawRecordRow;
        existing: ExistingDocRow | undefined;
        warehouseId: string;
        storeExtId: string;
        lines: ParsedRawLineItem[];
        customerExtId: string | null;
      }> = [];
      const neededProductExtIds: Array<string | null> = [];
      const neededCustomerExtIds: string[] = [];

      for (let i = 0; i < wave.length; i += 1) {
        const raw = wave[i]!;
        const existing = existingByExt.get(raw.externalId);
        const guard = this.checkPostedDocumentImmutabilityInMemory(
          'return',
          existing,
          raw,
          prevRawHashes,
        );
        if (guard) {
          outcomes[i] = guard;
          continue;
        }

        const whResult = this.resolveDocumentWarehouseInMemory(
          raw.rawPayload,
          ctx.settings,
          ctx.warehousesByExternalId,
        );
        if ('outcome' in whResult) {
          outcomes[i] = whResult.outcome;
          continue;
        }

        const lines = extractRawLineItems(raw.rawPayload).filter(
          (line) => compareDecimalStrings(line.absQty, '0.000', 3) > 0,
        );
        for (const line of lines) {
          neededProductExtIds.push(line.externalProductId);
        }

        const customerExtId =
          returnType === 'customer_return'
            ? extractReturnCustomerExternalId(raw.rawPayload, whResult.storeExtId)
            : null;
        if (customerExtId && !systemCustomerSet.has(customerExtId)) {
          neededCustomerExtIds.push(customerExtId);
        }

        parsedCandidates.push({
          index: i,
          raw,
          existing,
          warehouseId: whResult.warehouseId,
          storeExtId: whResult.storeExtId,
          lines,
          customerExtId,
        });
      }

      const productMap = await this.resolveProductMap(neededProductExtIds, tx);
      const customerMap =
        returnType === 'customer_return'
          ? await this.loadBatchCustomers(tx, neededCustomerExtIds)
          : new Map<string, string>();

      const supplierParties = new Map<string, ParsedSupplierParty>();
      const readyDocs: Array<{
        index: number;
        raw: RawRecordRow;
        docId: string;
        isExisting: boolean;
        warehouseId: string;
        customerId: string | null;
        supplierExtId: string | null;
        returnNumber: string;
        status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
        occurredAt: Date;
        totalAmount: string;
        reasonNote: string | null;
        lines: ParsedRawLineItem[];
        warnings: NormalizationWarning[];
      }> = [];

      for (const cand of parsedCandidates) {
        let missingProductExtId: string | null | undefined;
        for (const line of cand.lines) {
          if (!line.externalProductId || !productMap.has(line.externalProductId)) {
            missingProductExtId = line.externalProductId;
            break;
          }
        }
        if (missingProductExtId !== undefined) {
          outcomes[cand.index] = {
            status: 'failed',
            targetEntityType: 'return',
            errorCode: 'product_not_found',
            errorMessage: `Return ${cand.raw.externalId} references unnormalized product external_id=${missingProductExtId ?? '<missing>'}`,
          };
          continue;
        }

        const payload = cand.raw.rawPayload;
        const warnings: NormalizationWarning[] = [];

        let customerId: string | null = null;
        if (
          returnType === 'customer_return' &&
          cand.customerExtId &&
          !systemCustomerSet.has(cand.customerExtId)
        ) {
          const resolved = customerMap.get(cand.customerExtId);
          if (resolved) {
            customerId = resolved;
          } else {
            warnings.push({
              code: 'customer_not_found_on_document',
              message:
                'Document customer external_id not found in ERP; saved with customer_id = NULL',
              meta: { customerExternalId: cand.customerExtId },
            });
          }
        }

        let supplierExtId: string | null = null;
        if (returnType === 'supplier_return') {
          const supplierParty = extractSupplierPartyInfo(payload['destination'], cand.storeExtId);
          if (supplierParty) {
            supplierExtId = supplierParty.extId;
            const prev = supplierParties.get(supplierParty.extId);
            supplierParties.set(supplierParty.extId, {
              extId: supplierParty.extId,
              name: supplierParty.name ?? prev?.name ?? null,
            });
          }
        }

        const occurredAt = extractDocumentOccurredAt(
          payload,
          cand.raw,
          ctx.settings.accountTimezoneOffsetSeconds,
        );
        const status = extractDocumentStatus(payload);
        const returnNumber =
          readTrimmedString(payload['number']) ??
          `${returnType === 'customer_return' ? 'CS-RET-S' : 'CS-RET-P'}-${cand.raw.externalId}`;
        const reasonNote = readTrimmedString(payload['note']);
        const computedTotal =
          cand.lines.length > 0 ? addDecimalStrings(cand.lines.map((l) => l.lineTotal), 2) : '0.00';
        const totalAmount =
          toMoneyString(payload['total_price']) !== null
            ? absDecimalString(toMoneyString(payload['total_price'])!, 2)
            : computedTotal;

        readyDocs.push({
          index: cand.index,
          raw: cand.raw,
          docId: cand.existing ? cand.existing.id : crypto.randomUUID(),
          isExisting: Boolean(cand.existing),
          warehouseId: cand.warehouseId,
          customerId,
          supplierExtId,
          returnNumber,
          status,
          occurredAt,
          totalAmount,
          reasonNote,
          lines: cand.lines,
          warnings,
        });
      }

      const supplierIdByExt =
        returnType === 'supplier_return'
          ? await this.bulkSyncSuppliers(tx, supplierParties)
          : new Map<string, string>();

      const newHeaderRows: Array<typeof returns.$inferInsert> = [];
      const existingDocIdsToReplaceItems: string[] = [];

      for (const doc of readyDocs) {
        const supplierId = doc.supplierExtId ? (supplierIdByExt.get(doc.supplierExtId) ?? null) : null;
        if (doc.isExisting) {
          existingDocIdsToReplaceItems.push(doc.docId);
          await tx
            .update(returns)
            .set({
              returnNumber: doc.returnNumber,
              returnType,
              warehouseId: doc.warehouseId,
              originalSaleId: null,
              originalPurchaseReceiptId: null,
              customerId: doc.customerId,
              supplierId,
              status: doc.status,
              returnedAt: doc.occurredAt,
              postedAt: doc.status === 'posted' ? doc.occurredAt : null,
              totalAmount: doc.totalAmount,
              reasonNote: doc.reasonNote,
              rawPayloadId: doc.raw.id,
            })
            .where(eq(returns.id, doc.docId));
        } else {
          newHeaderRows.push({
            id: doc.docId,
            returnNumber: doc.returnNumber,
            returnType,
            warehouseId: doc.warehouseId,
            originalSaleId: null,
            originalPurchaseReceiptId: null,
            customerId: doc.customerId,
            supplierId,
            status: doc.status,
            returnedAt: doc.occurredAt,
            postedAt: doc.status === 'posted' ? doc.occurredAt : null,
            totalAmount: doc.totalAmount,
            reasonCode: null,
            reasonNote: doc.reasonNote,
            source: 'cloudshop',
            externalId: doc.raw.externalId,
            rawPayloadId: doc.raw.id,
          });
        }
      }

      for (const chunk of chunkArray(newHeaderRows, BULK_CHUNK_SIZE)) {
        await tx.insert(returns).values(chunk);
      }
      if (existingDocIdsToReplaceItems.length > 0) {
        for (const chunk of chunkArray(existingDocIdsToReplaceItems, BULK_CHUNK_SIZE)) {
          await tx.delete(returnItems).where(inArray(returnItems.returnId, chunk));
        }
      }

      const itemRows: Array<typeof returnItems.$inferInsert> = [];
      const movementRows: BulkStockMovementInput[] = [];

      for (const doc of readyDocs) {
        for (const line of doc.lines) {
          const productId = productMap.get(line.externalProductId!)!;
          const itemId = crypto.randomUUID();
          itemRows.push({
            id: itemId,
            returnId: doc.docId,
            productId,
            qty: line.absQty,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal,
            unitCost: null,
            itemCondition: 'unknown',
            restockDecision: 'restock',
          });

          if (doc.status === 'posted') {
            const qtyDelta =
              returnType === 'customer_return'
                ? line.absQty
                : negateDecimalString(line.absQty, 3);
            const fingerprint = computeStockMovementFingerprint({
              docType: returnType === 'customer_return' ? 'return_sale' : 'return_purchase',
              externalDocId: doc.raw.externalId,
              lineIndex: line.lineIndex,
              externalProductId: line.externalProductId!,
              qtyDelta,
            });
            movementRows.push({
              warehouseId: doc.warehouseId,
              productId,
              movementType: returnType,
              qtyDelta,
              unitCost: null,
              costSource: 'unknown',
              unitPrice: line.unitPrice,
              occurredAt: doc.occurredAt,
              documentType: 'return',
              documentId: doc.docId,
              documentItemId: itemId,
              externalId: fingerprint,
              rawPayloadId: doc.raw.id,
              externalQtyBefore: null,
              externalQtyAfter: null,
            });
          }
        }

        outcomes[doc.index] = {
          status: doc.warnings.length > 0 ? 'warning' : 'processed',
          targetEntityType: 'return',
          targetEntityId: doc.docId,
          warnings: doc.warnings,
        };
      }

      for (const chunk of chunkArray(itemRows, BULK_CHUNK_SIZE)) {
        await tx.insert(returnItems).values(chunk);
      }

      await this.bulkInsertStockMovementsAndSyncLedger(tx, movementRows, ctx.activeBaseline);

      const finalizedOutcomes = outcomes.map((o) => o!);
      const importInputs: ImportResultWriteInput[] = wave.map((raw, idx) => {
        const outcome = finalizedOutcomes[idx]!;
        return {
          rawRecordId: raw.id,
          syncRunId: ctx.resolveSyncRunId(raw),
          targetEntityType: outcome.targetEntityType ?? null,
          targetEntityId: outcome.targetEntityId ?? null,
          processingStatus: outcome.status,
          errorCode: outcome.errorCode ?? null,
          errorMessage: outcome.errorMessage ?? null,
          warnings: outcome.warnings ?? null,
        };
      });
      await this.repo.recordImportResultsBatch(importInputs, tx);

      return finalizedOutcomes;
    });
  }

  private async processStockChangesWave(
    wave: RawRecordRow[],
    ctx: BatchWaveContext,
  ): Promise<NormalizedDocOutcome[]> {
    return this.repo.database.transaction(async (tx) => {
      const extIds = wave.map((r) => r.externalId);
      const existingByExt = new Map<string, ExistingDocRow>();
      for (const chunk of chunkArray(extIds, BULK_CHUNK_SIZE)) {
        const rows = await tx
          .select({
            id: stockAdjustments.id,
            externalId: stockAdjustments.externalId,
            status: stockAdjustments.status,
            rawPayloadId: stockAdjustments.rawPayloadId,
          })
          .from(stockAdjustments)
          .where(
            and(
              eq(stockAdjustments.source, 'cloudshop'),
              inArray(stockAdjustments.externalId, chunk),
            ),
          );
        for (const row of rows) {
          if (row.externalId) {
            existingByExt.set(row.externalId, {
              id: row.id,
              externalId: row.externalId,
              status: row.status,
              rawPayloadId: row.rawPayloadId,
            });
          }
        }
      }

      const prevRawIdsToCheck: string[] = [];
      for (const raw of wave) {
        const existing = existingByExt.get(raw.externalId);
        if (
          existing &&
          existing.status === 'posted' &&
          existing.rawPayloadId &&
          existing.rawPayloadId !== raw.id
        ) {
          prevRawIdsToCheck.push(existing.rawPayloadId);
        }
      }
      const prevRawHashes = await this.loadBatchPrevRawHashes(tx, prevRawIdsToCheck);

      const outcomes: Array<NormalizedDocOutcome | null> = new Array(wave.length).fill(null);
      const parsedCandidates: Array<{
        index: number;
        raw: RawRecordRow;
        existing: ExistingDocRow | undefined;
        warehouseId: string;
        nonZeroLines: ParsedRawLineItem[];
        warnings: NormalizationWarning[];
      }> = [];
      const neededProductExtIds: Array<string | null> = [];

      for (let i = 0; i < wave.length; i += 1) {
        const raw = wave[i]!;
        const existing = existingByExt.get(raw.externalId);
        const guard = this.checkPostedDocumentImmutabilityInMemory(
          'stock_adjustment',
          existing,
          raw,
          prevRawHashes,
        );
        if (guard) {
          outcomes[i] = guard;
          continue;
        }

        const whResult = this.resolveDocumentWarehouseInMemory(
          raw.rawPayload,
          ctx.settings,
          ctx.warehousesByExternalId,
        );
        if ('outcome' in whResult) {
          outcomes[i] = whResult.outcome;
          continue;
        }

        const allLines = extractRawLineItems(raw.rawPayload);
        const nonZeroLines: ParsedRawLineItem[] = [];
        const warnings: NormalizationWarning[] = [];
        for (const line of allLines) {
          if (compareDecimalStrings(line.signedQty, '0.000', 3) === 0) {
            warnings.push({
              code: 'zero_qty_stock_change_line',
              message: 'Skipped stock_change line with qty_delta = 0',
              meta: { lineIndex: line.lineIndex },
            });
          } else {
            nonZeroLines.push(line);
            neededProductExtIds.push(line.externalProductId);
          }
        }

        parsedCandidates.push({
          index: i,
          raw,
          existing,
          warehouseId: whResult.warehouseId,
          nonZeroLines,
          warnings,
        });
      }

      const productMap = await this.resolveProductMap(neededProductExtIds, tx);

      const readyDocs: Array<{
        index: number;
        raw: RawRecordRow;
        docId: string;
        isExisting: boolean;
        warehouseId: string;
        documentNumber: string;
        status: 'draft' | 'pending_review' | 'posted' | 'cancelled';
        reason: string | null;
        occurredAt: Date;
        nonZeroLines: ParsedRawLineItem[];
        warnings: NormalizationWarning[];
      }> = [];

      for (const cand of parsedCandidates) {
        let missingProductExtId: string | null | undefined;
        for (const line of cand.nonZeroLines) {
          if (!line.externalProductId || !productMap.has(line.externalProductId)) {
            missingProductExtId = line.externalProductId;
            break;
          }
        }
        if (missingProductExtId !== undefined) {
          outcomes[cand.index] = {
            status: 'failed',
            targetEntityType: 'stock_adjustment',
            errorCode: 'product_not_found',
            errorMessage: `Stock adjustment ${cand.raw.externalId} references unnormalized product external_id=${missingProductExtId ?? '<missing>'}`,
          };
          continue;
        }

        const payload = cand.raw.rawPayload;
        const occurredAt = extractDocumentOccurredAt(
          payload,
          cand.raw,
          ctx.settings.accountTimezoneOffsetSeconds,
        );
        const status = extractDocumentStatus(payload);
        const documentNumber =
          readTrimmedString(payload['number']) ?? `CS-ADJ-${cand.raw.externalId}`;
        const reason = readTrimmedString(payload['note']);

        readyDocs.push({
          index: cand.index,
          raw: cand.raw,
          docId: cand.existing ? cand.existing.id : crypto.randomUUID(),
          isExisting: Boolean(cand.existing),
          warehouseId: cand.warehouseId,
          documentNumber,
          status,
          reason,
          occurredAt,
          nonZeroLines: cand.nonZeroLines,
          warnings: cand.warnings,
        });
      }

      const newHeaderRows: Array<typeof stockAdjustments.$inferInsert> = [];
      const existingDocIdsToReplaceItems: string[] = [];

      for (const doc of readyDocs) {
        if (doc.isExisting) {
          existingDocIdsToReplaceItems.push(doc.docId);
          await tx
            .update(stockAdjustments)
            .set({
              documentNumber: doc.documentNumber,
              warehouseId: doc.warehouseId,
              adjustmentKind: 'cloudshop_change',
              status: doc.status,
              reason: doc.reason,
              occurredAt: doc.occurredAt,
              postedAt: doc.status === 'posted' ? doc.occurredAt : null,
              rawPayloadId: doc.raw.id,
              updatedAt: this.now(),
            })
            .where(eq(stockAdjustments.id, doc.docId));
        } else {
          newHeaderRows.push({
            id: doc.docId,
            documentNumber: doc.documentNumber,
            warehouseId: doc.warehouseId,
            adjustmentKind: 'cloudshop_change',
            status: doc.status,
            reason: doc.reason,
            occurredAt: doc.occurredAt,
            postedAt: doc.status === 'posted' ? doc.occurredAt : null,
            source: 'cloudshop',
            externalId: doc.raw.externalId,
            rawPayloadId: doc.raw.id,
          });
        }
      }

      for (const chunk of chunkArray(newHeaderRows, BULK_CHUNK_SIZE)) {
        await tx.insert(stockAdjustments).values(chunk);
      }
      if (existingDocIdsToReplaceItems.length > 0) {
        for (const chunk of chunkArray(existingDocIdsToReplaceItems, BULK_CHUNK_SIZE)) {
          await tx
            .delete(stockAdjustmentItems)
            .where(inArray(stockAdjustmentItems.adjustmentId, chunk));
        }
      }

      const itemRows: Array<typeof stockAdjustmentItems.$inferInsert> = [];
      const movementRows: BulkStockMovementInput[] = [];

      for (const doc of readyDocs) {
        for (const line of doc.nonZeroLines) {
          const productId = productMap.get(line.externalProductId!)!;
          const unitCost =
            compareDecimalStrings(line.unitPrice, '0.00', 2) > 0 ? line.unitPrice : null;
          const itemId = crypto.randomUUID();
          itemRows.push({
            id: itemId,
            adjustmentId: doc.docId,
            productId,
            qtyDelta: line.signedQty,
            unitCost,
          });

          if (doc.status === 'posted') {
            const isPositive = compareDecimalStrings(line.signedQty, '0.000', 3) > 0;
            const fingerprint = computeStockMovementFingerprint({
              docType: 'stock_change',
              externalDocId: doc.raw.externalId,
              lineIndex: line.lineIndex,
              externalProductId: line.externalProductId!,
              qtyDelta: line.signedQty,
            });
            movementRows.push({
              warehouseId: doc.warehouseId,
              productId,
              movementType: isPositive ? 'adjustment' : 'write_off',
              qtyDelta: line.signedQty,
              unitCost,
              costSource: 'unknown',
              unitPrice: null,
              occurredAt: doc.occurredAt,
              documentType: 'stock_adjustment',
              documentId: doc.docId,
              documentItemId: itemId,
              externalId: fingerprint,
              rawPayloadId: doc.raw.id,
              externalQtyBefore: null,
              externalQtyAfter: null,
            });
          }
        }

        outcomes[doc.index] = {
          status: doc.warnings.length > 0 ? 'warning' : 'processed',
          targetEntityType: 'stock_adjustment',
          targetEntityId: doc.docId,
          warnings: doc.warnings,
        };
      }

      for (const chunk of chunkArray(itemRows, BULK_CHUNK_SIZE)) {
        await tx.insert(stockAdjustmentItems).values(chunk);
      }

      await this.bulkInsertStockMovementsAndSyncLedger(tx, movementRows, ctx.activeBaseline);

      const finalizedOutcomes = outcomes.map((o) => o!);
      const importInputs: ImportResultWriteInput[] = wave.map((raw, idx) => {
        const outcome = finalizedOutcomes[idx]!;
        return {
          rawRecordId: raw.id,
          syncRunId: ctx.resolveSyncRunId(raw),
          targetEntityType: outcome.targetEntityType ?? null,
          targetEntityId: outcome.targetEntityId ?? null,
          processingStatus: outcome.status,
          errorCode: outcome.errorCode ?? null,
          errorMessage: outcome.errorMessage ?? null,
          warnings: outcome.warnings ?? null,
        };
      });
      await this.repo.recordImportResultsBatch(importInputs, tx);

      return finalizedOutcomes;
    });
  }

  private async updateDiscrepancyQuantitiesBatch(
    executor: DbExecutor,
    updates: Array<{
      id: string;
      expectedQty: string;
      actualQty: string;
      deficitQty: string;
    }>,
  ): Promise<void> {
    for (let i = 0; i < updates.length; i += BULK_CHUNK_SIZE) {
      const chunk = updates.slice(i, i + BULK_CHUNK_SIZE);
      const valuesSql = sql.join(
        chunk.map(
          (row) =>
            sql`(${row.id}::uuid, ${row.expectedQty}::numeric(14, 3), ${row.actualQty}::numeric(14, 3), ${row.deficitQty}::numeric(14, 3))`,
        ),
        sql`, `,
      );

      await executor.execute(sql`
        UPDATE inventory_discrepancies AS d
        SET
          expected_qty = v.expected_qty,
          actual_qty = v.actual_qty,
          deficit_qty = v.deficit_qty
        FROM (VALUES ${valuesSql}) AS v(id, expected_qty, actual_qty, deficit_qty)
        WHERE d.id = v.id
          AND (
            d.expected_qty IS DISTINCT FROM v.expected_qty
            OR d.actual_qty IS DISTINCT FROM v.actual_qty
            OR d.deficit_qty IS DISTINCT FROM v.deficit_qty
          )
      `);
    }
  }

  private async getActiveBaselineInfo(
    executor: DbExecutor = this.repo.database,
  ): Promise<ActiveBaselineInfo | null> {
    const rows = await executor
      .select({
        id: stockSnapshots.id,
        completedAt: stockSnapshots.completedAt,
      })
      .from(stockSnapshots)
      .where(eq(stockSnapshots.isActiveBaseline, true))
      .limit(1);

    const row = rows[0];
    if (!row || !row.completedAt) return null;
    return { snapshotId: row.id, completedAt: row.completedAt };
  }
}
