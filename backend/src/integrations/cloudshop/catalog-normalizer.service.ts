import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  categories,
  customerExternalLinks,
  customers,
  productBarcodes,
  productExternalLinks,
  productImages,
  productPriceHistory,
  productTagLinks,
  productTags,
  products,
  warehouses,
} from '../../db/schema/index.ts';
import type { DbExecutor } from '../../infrastructure/database/pool.ts';
import { logger } from '../../infrastructure/logging/logger.ts';
import { CloudShopNormalizationRepository } from '../../repositories/cloudshop-normalization.repository.ts';
import { parseCloudShopDateTime } from './canonical-json.ts';
import {
  compareDecimalStrings,
  extractProductDimensionsCm,
  extractUniqueTagNames,
  extractValidImageUrls,
  isPlainObject,
  normalizeCustomerGender,
  normalizeDateOnly,
  normalizeEmail,
  normalizePhone,
  normalizeProductUnit,
  readTrimmedString,
  toMoneyString,
  toWeightKgString,
} from './normalization.parsers.ts';
import {
  CLOUDSHOP_NORMALIZER_VERSION,
  type CloudShopImportProcessingStatus,
  type CloudShopNormalizationSettings,
  type CloudShopNormalizationStreamName,
  type ImportResultWriteInput,
  type MasterDataNormalizationResult,
  type NormalizationKeysetCursor,
  type NormalizationStreamRunResult,
  type NormalizationWarning,
  type RawRecordRow,
} from './normalization.types.ts';
import type { CloudShopRawEntityType } from './raw-ingestion.types.ts';

const DEFAULT_BATCH_SIZE = 200;
const BULK_INSERT_CHUNK_SIZE = 500;

export interface CloudShopCatalogNormalizerOptions {
  repository?: CloudShopNormalizationRepository;
  now?: () => Date;
}

export interface NormalizeStreamOptions {
  batchSize?: number;
  maxBatches?: number;
  reconcileSyncRunId?: string | null;
  forceReprocess?: boolean;
}

interface SingleRecordOutcome {
  status: CloudShopImportProcessingStatus;
  targetEntityType?: string | null;
  targetEntityId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  warnings?: NormalizationWarning[];
}

interface StreamRunContext {
  resolveSyncRunId: (r: RawRecordRow) => string;
  forceReprocess: boolean;
  applyOutcome: (outcome: SingleRecordOutcome) => void;
}

interface ParsedProductRecord {
  raw: RawRecordRow;
  name: string;
  retailPrice: string;
  retailDiscount: string;
  baseWarnings: NormalizationWarning[];
  rawUpdatedAt: Date | null;
  description: string | null | undefined;
  externalUuid: string | null;
  sku: string | null | undefined;
  externalCode: string | null | undefined;
  primaryBarcode: string | null | undefined;
  pluCode: string | null | undefined;
  unit: string;
  weightKg: string | null | undefined;
  dimensionsCm: ReturnType<typeof extractProductDimensionsCm> | undefined;
  hasCategoryIdField: boolean;
  categoryExternalId: string | null;
  externalMeta: Record<string, unknown>;
  hasTagsArray: boolean;
  tagNames: string[];
  hasImgArray: boolean;
  imageUrls: string[];
}

type ParseProductResult =
  | {
      ok: false;
      errorCode: string;
      errorMessage: string;
    }
  | {
      ok: true;
      data: ParsedProductRecord;
    };

interface ParsedCustomerRecord {
  raw: RawRecordRow;
  fullName: string;
  phoneNormalized: string | null;
  email: string | null;
  gender: ReturnType<typeof normalizeCustomerGender>;
  birthday: string | null;
  personalDiscountPct: string | null;
  loyaltyBonusBalance: string;
  externalUuid: string | null;
}

type ParseCustomerResult =
  | {
      kind: 'system_skip';
      warnings: NormalizationWarning[];
    }
  | {
      kind: 'invalid';
      errorCode: string;
      errorMessage: string;
    }
  | {
      kind: 'valid';
      data: ParsedCustomerRecord;
    };

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (items.length <= chunkSize) return items.length > 0 ? [items] : [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

function resolveRawUpdatedAt(
  raw: RawRecordRow,
  accountTimezoneOffsetSeconds: number,
): Date | null {
  if (raw.externalUpdatedAt) return raw.externalUpdatedAt;
  const rawUpdated =
    raw.rawPayload['updated_at'] ??
    raw.rawPayload['published_at'] ??
    raw.rawPayload['date_modified'] ??
    raw.rawPayload['date_created'];
  return parseCloudShopDateTime(rawUpdated, accountTimezoneOffsetSeconds);
}

function isStrictlyOlder(candidate: Date | null, existing: Date | null): boolean {
  if (!candidate || !existing) return false;
  return candidate.getTime() < existing.getTime();
}

function extractFirstContact(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const str = readTrimmedString(item);
      if (str) return str;
    }
    return null;
  }
  return readTrimmedString(value);
}

function parseProductRawRecord(
  raw: RawRecordRow,
  settings: CloudShopNormalizationSettings,
): ParseProductResult {
  const payload = raw.rawPayload;
  const optionsObj = isPlainObject(payload['options']) ? payload['options'] : null;

  const name = readTrimmedString(optionsObj?.['name'] ?? payload['name']);
  if (!name) {
    return {
      ok: false,
      errorCode: 'missing_product_name',
      errorMessage: `Product external_id=${raw.externalId} has empty options.name`,
    };
  }

  const retailPriceRaw = payload['price'];
  const retailPrice =
    retailPriceRaw === undefined || retailPriceRaw === null
      ? '0.00'
      : toMoneyString(retailPriceRaw);
  if (retailPrice === null) {
    return {
      ok: false,
      errorCode: 'invalid_retail_price',
      errorMessage: `Product external_id=${raw.externalId} has non-numeric retail price`,
    };
  }

  if (compareDecimalStrings(retailPrice, '0.00', 2) < 0) {
    return {
      ok: false,
      errorCode: 'negative_price',
      errorMessage: `Product external_id=${raw.externalId} has negative retail price (${retailPrice})`,
    };
  }

  const baseWarnings: NormalizationWarning[] = [];
  if (retailPriceRaw === undefined) {
    baseWarnings.push({
      code: 'missing_field',
      message: 'Field price is absent in raw product payload; defaulted to 0.00',
      meta: { field: 'price' },
    });
  }
  if (compareDecimalStrings(retailPrice, '0.00', 2) === 0) {
    baseWarnings.push({
      code: 'zero_retail_price',
      message: 'Product retail price is 0.00 (BR-011 quality warning)',
    });
  }

  let retailDiscount = '0.00';
  if (payload['discount'] !== undefined && payload['discount'] !== null) {
    const parsedDiscount = toMoneyString(payload['discount']);
    if (parsedDiscount === null || compareDecimalStrings(parsedDiscount, '0.00', 2) < 0) {
      baseWarnings.push({
        code: 'invalid_retail_discount',
        message: 'Product retail discount is invalid or negative; clamped to 0.00',
      });
    } else {
      retailDiscount = parsedDiscount;
    }
  }

  const rawUpdatedAt = resolveRawUpdatedAt(raw, settings.accountTimezoneOffsetSeconds);
  const description =
    optionsObj && 'description' in optionsObj
      ? readTrimmedString(optionsObj['description'])
      : 'description' in payload
        ? readTrimmedString(payload['description'])
        : undefined;
  const externalUuid = readTrimmedString(optionsObj?.['uuid'] ?? payload['uuid']);
  const sku = 'sku' in payload ? readTrimmedString(payload['sku']) : undefined;
  const externalCode = 'code' in payload ? readTrimmedString(payload['code']) : undefined;
  const primaryBarcode = 'barcode' in payload ? readTrimmedString(payload['barcode']) : undefined;
  const pluCode = 'plu_code' in payload ? readTrimmedString(payload['plu_code']) : undefined;
  const unit = normalizeProductUnit(payload['unit']);
  const weightKg =
    'weight' in payload
      ? payload['weight'] === null
        ? null
        : toWeightKgString(payload['weight'])
      : undefined;
  const dimensionsCm =
    'dimensions' in payload ? extractProductDimensionsCm(payload['dimensions']) : undefined;
  const hasCategoryIdField = 'category_id' in payload;
  const categoryExternalId = readTrimmedString(payload['category_id']);

  const externalMeta: Record<string, unknown> = {};
  if ('is_variable' in payload) externalMeta['is_variable'] = payload['is_variable'];
  if (payload['variation'] !== undefined && payload['variation'] !== null) {
    externalMeta['variation'] = payload['variation'];
  }
  if (Array.isArray(payload['components']) && payload['components'].length > 0) {
    externalMeta['components'] = payload['components'];
  }
  if (Array.isArray(payload['packs']) && payload['packs'].length > 0) {
    externalMeta['packs'] = payload['packs'];
  }
  if (Array.isArray(payload['store_prices']) && payload['store_prices'].length > 0) {
    externalMeta['store_prices'] = payload['store_prices'];
  }

  const hasTagsArray = 'tags' in payload && Array.isArray(payload['tags']);
  const tagNames = hasTagsArray ? extractUniqueTagNames(payload['tags']) : [];

  const hasImgArray = 'img' in payload && Array.isArray(payload['img']);
  const imageUrls = hasImgArray ? extractValidImageUrls(payload['img']) : [];

  return {
    ok: true,
    data: {
      raw,
      name,
      retailPrice,
      retailDiscount,
      baseWarnings,
      rawUpdatedAt,
      description,
      externalUuid,
      sku,
      externalCode,
      primaryBarcode,
      pluCode,
      unit,
      weightKg,
      dimensionsCm,
      hasCategoryIdField,
      categoryExternalId,
      externalMeta,
      hasTagsArray,
      tagNames,
      hasImgArray,
      imageUrls,
    },
  };
}

function parseCustomerRawRecord(
  raw: RawRecordRow,
  systemIds: ReadonlySet<string>,
): ParseCustomerResult {
  if (systemIds.has(raw.externalId)) {
    return {
      kind: 'system_skip',
      warnings: [
        {
          code: 'system_anonymous_customer',
          message:
            'CloudShop customer external_id is configured as anonymous retail customer; skipped per BR-059/BR-060',
          meta: { externalId: raw.externalId },
        },
      ],
    };
  }

  const payload = raw.rawPayload;
  const billing = isPlainObject(payload['billing']) ? payload['billing'] : null;
  const loyalty = isPlainObject(payload['loyalty']) ? payload['loyalty'] : null;

  const fullName = readTrimmedString(payload['name'] ?? billing?.['name']);
  if (!fullName) {
    return {
      kind: 'invalid',
      errorCode: 'missing_customer_name',
      errorMessage: `Customer external_id=${raw.externalId} has empty name`,
    };
  }

  const rawPhone =
    extractFirstContact(billing?.['phone']) ??
    extractFirstContact(payload['phones']) ??
    extractFirstContact(payload['phone']);
  const phoneNormalized = normalizePhone(rawPhone);

  const rawEmail =
    extractFirstContact(payload['emails']) ??
    extractFirstContact(billing?.['email']) ??
    extractFirstContact(payload['email']);
  const email = normalizeEmail(rawEmail);

  const gender = normalizeCustomerGender(payload['sex'] ?? payload['gender']);
  const birthday = normalizeDateOnly(payload['birthday']);

  let personalDiscountPct: string | null = null;
  if (payload['discount'] !== undefined && payload['discount'] !== null) {
    const disc = toMoneyString(payload['discount']);
    if (
      disc !== null &&
      compareDecimalStrings(disc, '0.00', 2) >= 0 &&
      compareDecimalStrings(disc, '100.00', 2) <= 0
    ) {
      personalDiscountPct = disc;
    }
  }

  const parsedBonus = loyalty ? toMoneyString(loyalty['bonus_balance']) : null;
  const loyaltyBonusBalance = parsedBonus ?? '0.00';

  // NOTE: customer.uuid in CloudShop is NOT unique (owner ID repeats across customers);
  // store strictly as informational attribute on customer_external_links, NEVER as a matching key!
  const externalUuid = readTrimmedString(payload['uuid']);

  return {
    kind: 'valid',
    data: {
      raw,
      fullName,
      phoneNormalized,
      email,
      gender,
      birthday,
      personalDiscountPct,
      loyaltyBonusBalance,
      externalUuid,
    },
  };
}

/**
 * Block 1 of Stage 1 Task 1.4:
 * Normalizes CloudShop raw records (`store`, `category`, `product`, `product_deleted`, `customer`)
 * strictly from PostgreSQL `cloudshop_raw_records` into ERP master tables without any external HTTP calls.
 */
export class CloudShopCatalogNormalizerService {
  private readonly repo: CloudShopNormalizationRepository;
  private readonly now: () => Date;

  constructor(options: CloudShopCatalogNormalizerOptions = {}) {
    this.repo = options.repository ?? new CloudShopNormalizationRepository();
    this.now = options.now ?? (() => new Date());
  }

  public async normalizeAllMasterData(
    options?: NormalizeStreamOptions,
  ): Promise<MasterDataNormalizationResult> {
    const stores = await this.normalizeStores(options);
    const categoriesRes = await this.normalizeCategories(options);
    const productsRes = await this.normalizeProducts(options);
    const productsDeleted = await this.normalizeDeletedProducts(options);
    const customersRes = await this.normalizeCustomers(options);

    return {
      stores,
      categories: categoriesRes,
      products: productsRes,
      productsDeleted,
      customers: customersRes,
      hasMore:
        stores.hasMore ||
        categoriesRes.hasMore ||
        productsRes.hasMore ||
        productsDeleted.hasMore ||
        customersRes.hasMore,
    };
  }

  public async normalizeStores(
    options?: NormalizeStreamOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runStreamLoop('normalize_stores', 'store', options, async (batch, settings, runCtx) => {
      for (const raw of batch) {
        const outcome = await this.processStoreRecord(raw, settings, runCtx);
        runCtx.applyOutcome(outcome);
      }
    });
  }

  public async normalizeCategories(
    options?: NormalizeStreamOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runStreamLoop(
      'normalize_categories',
      'category',
      options,
      async (batch, _settings, runCtx) => {
        await this.processCategoriesBatch(batch, runCtx);
      },
    );
  }

  public async normalizeProducts(
    options?: NormalizeStreamOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runStreamLoop('normalize_products', 'product', options, async (batch, settings, runCtx) => {
      await this.processProductsBatch(batch, settings, runCtx);
    });
  }

  public async normalizeDeletedProducts(
    options?: NormalizeStreamOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runStreamLoop(
      'normalize_products_deleted',
      'product_deleted',
      options,
      async (batch, settings, runCtx) => {
        await this.processDeletedProductsBatch(batch, settings, runCtx);
      },
    );
  }

  public async normalizeCustomers(
    options?: NormalizeStreamOptions,
  ): Promise<NormalizationStreamRunResult> {
    return this.runStreamLoop(
      'normalize_customers',
      'customer',
      options,
      async (batch, settings, runCtx) => {
        await this.processCustomersBatch(batch, settings, runCtx);
      },
    );
  }

  /**
   * Direct single-record dispatcher used by `reprocessFailed` for Block 1 entity types.
   */
  public async normalizeSingleRawRecord(
    raw: RawRecordRow,
    settings: CloudShopNormalizationSettings,
    syncRunId: string,
    forceReprocess = true,
  ): Promise<CloudShopImportProcessingStatus> {
    const runCtx = {
      resolveSyncRunId: () => syncRunId,
      forceReprocess,
      applyOutcome: () => {},
    };

    switch (raw.entityType) {
      case 'store':
        return (await this.processStoreRecord(raw, settings, runCtx)).status;
      case 'category': {
        const outcome = await this.processSingleCategoryRecord(raw, runCtx);
        return outcome.status;
      }
      case 'product':
        return (await this.processProductRecord(raw, settings, runCtx)).status;
      case 'product_deleted':
        return (await this.processDeletedProductRecord(raw, settings, runCtx)).status;
      case 'customer':
        return (await this.processCustomerRecord(raw, settings, runCtx)).status;
      default:
        throw new Error(`Unsupported Block 1 entityType "${raw.entityType}"`);
    }
  }

  // ---------------------------------------------------------------------------
  // Batch processors (preloading + bulk writes with automatic per-record fallback)
  // ---------------------------------------------------------------------------

  private async processCategoriesBatch(
    batch: RawRecordRow[],
    runCtx: StreamRunContext,
  ): Promise<void> {
    if (batch.length === 0) return;

    interface ValidCategoryInput {
      raw: RawRecordRow;
      name: string;
      externalUuid: string | null;
      parentExternalId: string | null;
    }

    const invalidInputs: ImportResultWriteInput[] = [];
    const validItems: ValidCategoryInput[] = [];

    for (const raw of batch) {
      const name = readTrimmedString(raw.rawPayload['name']);
      if (!name) {
        invalidInputs.push({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'category',
          processingStatus: 'failed',
          errorCode: 'missing_category_name',
          errorMessage: `Category external_id=${raw.externalId} has empty name`,
        });
        runCtx.applyOutcome({
          status: 'failed',
          targetEntityType: 'category',
          errorCode: 'missing_category_name',
        });
        continue;
      }

      validItems.push({
        raw,
        name,
        externalUuid: readTrimmedString(raw.rawPayload['uuid']),
        parentExternalId: readTrimmedString(
          raw.rawPayload['parent_id'] ?? raw.rawPayload['_parent'],
        ),
      });
    }

    if (invalidInputs.length > 0) {
      await this.repo.recordImportResultsBatch(invalidInputs);
    }

    if (validItems.length === 0) return;

    // Fast path: two-pass batch transaction with full preload of CloudShop categories.
    // Falls back to strict per-record processing on any unexpected DB error.
    try {
      const outcomes = await this.repo.database.transaction(async (tx) => {
        const existingRows = await tx
          .select({
            id: categories.id,
            externalId: categories.externalId,
            name: categories.name,
            externalUuid: categories.externalUuid,
            parentId: categories.parentId,
          })
          .from(categories)
          .where(eq(categories.source, 'cloudshop'));

        const byExternalId = new Map<
          string,
          { id: string; name: string; externalUuid: string | null; parentId: string | null }
        >();
        const parentById = new Map<string, string | null>();
        for (const row of existingRows) {
          parentById.set(row.id, row.parentId ?? null);
          if (row.externalId) {
            byExternalId.set(row.externalId, {
              id: row.id,
              name: row.name,
              externalUuid: row.externalUuid ?? null,
              parentId: row.parentId ?? null,
            });
          }
        }

        const now = this.now();
        // Pass 1: identify brand-new unique externalIds to bulk-insert first
        const toBulkInsert: ValidCategoryInput[] = [];
        const queuedInsertExtIds = new Set<string>();
        for (const item of validItems) {
          if (!byExternalId.has(item.raw.externalId) && !queuedInsertExtIds.has(item.raw.externalId)) {
            toBulkInsert.push(item);
            queuedInsertExtIds.add(item.raw.externalId);
          }
        }

        const bulkInsertedIds = new Map<string, string>();
        for (const chunk of chunkArray(toBulkInsert, BULK_INSERT_CHUNK_SIZE)) {
          const inserted = await tx
            .insert(categories)
            .values(
              chunk.map((item) => ({
                name: item.name,
                source: 'cloudshop',
                externalId: item.raw.externalId,
                externalUuid: item.externalUuid,
                isActive: true,
                createdAt: now,
                updatedAt: now,
              })),
            )
            .returning({ id: categories.id, externalId: categories.externalId });

          for (const row of inserted) {
            if (row.externalId) {
              bulkInsertedIds.set(row.externalId, row.id);
            }
          }
        }

        const pass1Results: Array<{
          raw: RawRecordRow;
          categoryId: string;
          parentExternalId: string | null;
          changed: boolean;
        }> = [];

        const insertedApplied = new Set<string>();
        for (const item of validItems) {
          const bulkId = bulkInsertedIds.get(item.raw.externalId);
          if (bulkId && !insertedApplied.has(item.raw.externalId)) {
            insertedApplied.add(item.raw.externalId);
            byExternalId.set(item.raw.externalId, {
              id: bulkId,
              name: item.name,
              externalUuid: item.externalUuid,
              parentId: null,
            });
            parentById.set(bulkId, null);
            pass1Results.push({
              raw: item.raw,
              categoryId: bulkId,
              parentExternalId: item.parentExternalId,
              changed: true,
            });
            continue;
          }

          const prev = byExternalId.get(item.raw.externalId)!;
          const changed =
            prev.name !== item.name || (prev.externalUuid ?? null) !== (item.externalUuid ?? null);
          if (changed) {
            await tx
              .update(categories)
              .set({
                name: item.name,
                externalUuid: item.externalUuid,
                updatedAt: now,
              })
              .where(eq(categories.id, prev.id));
            prev.name = item.name;
            prev.externalUuid = item.externalUuid;
          }
          pass1Results.push({
            raw: item.raw,
            categoryId: prev.id,
            parentExternalId: item.parentExternalId,
            changed,
          });
        }

        // Pass 2: resolve parent_id links sequentially in memory with identical cycle detection
        const wouldCreateCycleInMemory = (categoryId: string, candidateParentId: string): boolean => {
          let cursor: string | null = candidateParentId;
          const visited = new Set<string>([categoryId]);
          let guard = 0;
          while (cursor && guard < 128) {
            if (visited.has(cursor)) return true;
            visited.add(cursor);
            cursor = parentById.get(cursor) ?? null;
            guard += 1;
          }
          return guard >= 128;
        };

        const parentUpdates = new Map<string, string | null>();
        const importInputs: ImportResultWriteInput[] = [];
        const batchOutcomes: SingleRecordOutcome[] = [];

        for (const item of pass1Results) {
          const { raw, categoryId, parentExternalId } = item;
          const warnings: NormalizationWarning[] = [];
          let nextParentId: string | null = null;

          if (parentExternalId) {
            if (parentExternalId === raw.externalId) {
              warnings.push({
                code: 'category_cycle_detected',
                message: 'Category references itself as parent; parent_id set to NULL',
                meta: { externalId: raw.externalId },
              });
            } else {
              const parentEntry = byExternalId.get(parentExternalId);
              if (!parentEntry) {
                warnings.push({
                  code: 'parent_category_not_found',
                  message: 'Parent category external_id was not found; parent_id set to NULL',
                  meta: { parentExternalId },
                });
              } else if (wouldCreateCycleInMemory(categoryId, parentEntry.id)) {
                warnings.push({
                  code: 'category_cycle_detected',
                  message: 'Circular category ancestry detected; parent_id set to NULL',
                  meta: { parentExternalId },
                });
              } else {
                nextParentId = parentEntry.id;
              }
            }
          }

          const currentParentId = parentById.get(categoryId) ?? null;
          const parentChanged = currentParentId !== nextParentId;
          if (parentChanged) {
            parentById.set(categoryId, nextParentId);
            parentUpdates.set(categoryId, nextParentId);
          }

          const changed = item.changed || parentChanged;
          const status: CloudShopImportProcessingStatus =
            warnings.length > 0 ? 'warning' : changed ? 'processed' : 'skipped_unchanged';

          importInputs.push({
            rawRecordId: raw.id,
            syncRunId: runCtx.resolveSyncRunId(raw),
            targetEntityType: 'category',
            targetEntityId: categoryId,
            processingStatus: status,
            warnings,
          });
          batchOutcomes.push({
            status,
            targetEntityType: 'category',
            targetEntityId: categoryId,
            warnings,
          });
        }

        const updateEntries = Array.from(parentUpdates.entries());
        const updateNow = this.now();
        for (const chunk of chunkArray(updateEntries, BULK_INSERT_CHUNK_SIZE)) {
          const valuesSql = sql.join(
            chunk.map(([id, pid]) => sql`(${id}::uuid, ${pid}::uuid)`),
            sql`, `,
          );
          await tx.execute(sql`
            UPDATE categories AS c
            SET parent_id = v.parent_id, updated_at = ${updateNow}
            FROM (VALUES ${valuesSql}) AS v(id, parent_id)
            WHERE c.id = v.id
          `);
        }

        await this.repo.recordImportResultsBatch(importInputs, tx);
        return batchOutcomes;
      });

      for (const outcome of outcomes) {
        runCtx.applyOutcome(outcome);
      }
      return;
    } catch (bulkErr) {
      logger.warn(
        'CloudShop categories bulk batch failed; falling back to per-record normalization',
        { batchSize: validItems.length, error: bulkErr },
      );
    }

    // Strict two-pass per-record fallback for full error isolation
    await this.processCategoriesPerRecordFallback(
      validItems.map((v) => v.raw),
      runCtx,
    );
  }

  private async processCategoriesPerRecordFallback(
    batch: RawRecordRow[],
    runCtx: StreamRunContext,
  ): Promise<void> {
    const pass1Results = new Map<
      string,
      {
        raw: RawRecordRow;
        categoryId: string;
        parentExternalId: string | null;
        changed: boolean;
        warnings: NormalizationWarning[];
      }
    >();

    for (const raw of batch) {
      const name = readTrimmedString(raw.rawPayload['name']);
      if (!name) {
        const outcome: SingleRecordOutcome = {
          status: 'failed',
          targetEntityType: 'category',
          errorCode: 'missing_category_name',
          errorMessage: `Category external_id=${raw.externalId} has empty name`,
        };
        await this.repo.recordImportResult({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'category',
          processingStatus: outcome.status,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        });
        runCtx.applyOutcome(outcome);
        continue;
      }

      const externalUuid = readTrimmedString(raw.rawPayload['uuid']);
      const parentExternalId = readTrimmedString(
        raw.rawPayload['parent_id'] ?? raw.rawPayload['_parent'],
      );

      try {
        const upserted = await this.repo.database.transaction(async (tx) => {
          const existing = await tx
            .select()
            .from(categories)
            .where(
              and(eq(categories.source, 'cloudshop'), eq(categories.externalId, raw.externalId)),
            )
            .limit(1);

          const now = this.now();
          if (!existing[0]) {
            const inserted = await tx
              .insert(categories)
              .values({
                name,
                source: 'cloudshop',
                externalId: raw.externalId,
                externalUuid,
                isActive: true,
                createdAt: now,
                updatedAt: now,
              })
              .returning({ id: categories.id });
            return { categoryId: inserted[0]!.id, changed: true };
          }

          const prev = existing[0];
          const changed =
            prev.name !== name || (prev.externalUuid ?? null) !== (externalUuid ?? null);
          if (changed) {
            await tx
              .update(categories)
              .set({
                name,
                externalUuid,
                updatedAt: now,
              })
              .where(eq(categories.id, prev.id));
          }
          return { categoryId: prev.id, changed };
        });

        pass1Results.set(raw.id, {
          raw,
          categoryId: upserted.categoryId,
          parentExternalId,
          changed: upserted.changed,
          warnings: [],
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.repo.recordImportResult({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'category',
          processingStatus: 'failed',
          errorCode: 'category_upsert_error',
          errorMessage: msg,
        });
        runCtx.applyOutcome({ status: 'failed' });
      }
    }

    for (const item of pass1Results.values()) {
      const { raw, categoryId, parentExternalId } = item;
      try {
        const outcome = await this.repo.database.transaction(async (tx) => {
          const warnings: NormalizationWarning[] = [...item.warnings];
          let nextParentId: string | null = null;

          if (parentExternalId) {
            if (parentExternalId === raw.externalId) {
              warnings.push({
                code: 'category_cycle_detected',
                message: 'Category references itself as parent; parent_id set to NULL',
                meta: { externalId: raw.externalId },
              });
            } else {
              const parentRow = await tx
                .select({ id: categories.id })
                .from(categories)
                .where(
                  and(
                    eq(categories.source, 'cloudshop'),
                    eq(categories.externalId, parentExternalId),
                  ),
                )
                .limit(1);

              if (!parentRow[0]) {
                warnings.push({
                  code: 'parent_category_not_found',
                  message: 'Parent category external_id was not found; parent_id set to NULL',
                  meta: { parentExternalId },
                });
              } else {
                const candidateParentId = parentRow[0].id;
                const createsCycle = await this.wouldCreateCategoryCycle(
                  tx,
                  categoryId,
                  candidateParentId,
                );
                if (createsCycle) {
                  warnings.push({
                    code: 'category_cycle_detected',
                    message: 'Circular category ancestry detected; parent_id set to NULL',
                    meta: { parentExternalId },
                  });
                } else {
                  nextParentId = candidateParentId;
                }
              }
            }
          }

          const currentRow = await tx
            .select({ parentId: categories.parentId })
            .from(categories)
            .where(eq(categories.id, categoryId))
            .limit(1);

          const parentChanged = (currentRow[0]?.parentId ?? null) !== nextParentId;
          if (parentChanged) {
            await tx
              .update(categories)
              .set({ parentId: nextParentId, updatedAt: this.now() })
              .where(eq(categories.id, categoryId));
          }

          const changed = item.changed || parentChanged;
          const status: CloudShopImportProcessingStatus =
            warnings.length > 0 ? 'warning' : changed ? 'processed' : 'skipped_unchanged';

          await this.repo.recordImportResult(
            {
              rawRecordId: raw.id,
              syncRunId: runCtx.resolveSyncRunId(raw),
              targetEntityType: 'category',
              targetEntityId: categoryId,
              processingStatus: status,
              warnings,
            },
            tx,
          );

          return {
            status,
            targetEntityType: 'category',
            targetEntityId: categoryId,
            warnings,
          } satisfies SingleRecordOutcome;
        });

        runCtx.applyOutcome(outcome);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.repo.recordImportResult({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'category',
          targetEntityId: categoryId,
          processingStatus: 'failed',
          errorCode: 'category_parent_link_error',
          errorMessage: msg,
        });
        runCtx.applyOutcome({ status: 'failed' });
      }
    }
  }

  private async processProductsBatch(
    batch: RawRecordRow[],
    settings: CloudShopNormalizationSettings,
    runCtx: StreamRunContext,
  ): Promise<void> {
    if (batch.length === 0) return;

    const invalidInputs: ImportResultWriteInput[] = [];
    const validItems: ParsedProductRecord[] = [];

    for (const raw of batch) {
      const parsed = parseProductRawRecord(raw, settings);
      if (!parsed.ok) {
        invalidInputs.push({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'product',
          processingStatus: 'failed',
          errorCode: parsed.errorCode,
          errorMessage: parsed.errorMessage,
        });
        runCtx.applyOutcome({
          status: 'failed',
          targetEntityType: 'product',
          errorCode: parsed.errorCode,
        });
      } else {
        validItems.push(parsed.data);
      }
    }

    if (invalidInputs.length > 0) {
      await this.repo.recordImportResultsBatch(invalidInputs);
    }

    if (validItems.length === 0) return;

    // Preload categories and existing product links for the entire batch in 2 parallel queries
    const distinctExternalIds = Array.from(new Set(validItems.map((v) => v.raw.externalId)));
    const distinctCategoryExtIds = Array.from(
      new Set(
        validItems
          .filter((v) => v.hasCategoryIdField && v.categoryExternalId)
          .map((v) => v.categoryExternalId!),
      ),
    );

    const [existingLinkRows, categoryRows] = await Promise.all([
      this.repo.database
        .select({
          externalId: productExternalLinks.externalId,
          productId: productExternalLinks.productId,
          lastRawRecordId: products.lastRawRecordId,
        })
        .from(productExternalLinks)
        .innerJoin(products, eq(productExternalLinks.productId, products.id))
        .where(
          and(
            eq(productExternalLinks.source, 'cloudshop'),
            inArray(productExternalLinks.externalId, distinctExternalIds),
          ),
        ),
      distinctCategoryExtIds.length > 0
        ? this.repo.database
            .select({ id: categories.id, externalId: categories.externalId })
            .from(categories)
            .where(
              and(
                eq(categories.source, 'cloudshop'),
                inArray(categories.externalId, distinctCategoryExtIds),
              ),
            )
        : Promise.resolve([]),
    ]);

    const existingByExternalId = new Map<
      string,
      { productId: string; lastRawRecordId: string | null }
    >();
    for (const row of existingLinkRows) {
      existingByExternalId.set(row.externalId, {
        productId: row.productId,
        lastRawRecordId: row.lastRawRecordId ?? null,
      });
    }

    const categoryIdByExternalId = new Map<string, string>();
    for (const row of categoryRows) {
      if (row.externalId) {
        categoryIdByExternalId.set(row.externalId, row.id);
      }
    }

    // Partition in exact batch order into contiguous brand-new unique runs vs existing/duplicate items.
    // Contiguous partitioning guarantees 100% identical sequential semantics for duplicate SKU/barcode
    // detection and multi-version updates of the same external_id within a batch.
    const seenInBatch = new Set<string>();
    let pendingNewRun: ParsedProductRecord[] = [];
    let pendingUnchangedSkips: ImportResultWriteInput[] = [];

    const flushNewRun = async () => {
      if (pendingNewRun.length === 0) return;
      const run = pendingNewRun;
      pendingNewRun = [];
      await this.processNewProductsBulkWithFallback(
        run,
        categoryIdByExternalId,
        settings,
        runCtx,
      );
    };

    const flushUnchangedSkips = async () => {
      if (pendingUnchangedSkips.length === 0) return;
      const skips = pendingUnchangedSkips;
      pendingUnchangedSkips = [];
      await this.repo.recordImportResultsBatch(skips);
      for (const s of skips) {
        runCtx.applyOutcome({
          status: 'skipped_unchanged',
          targetEntityType: 'product',
          targetEntityId: s.targetEntityId ?? null,
        });
      }
    };

    for (const item of validItems) {
      const extId = item.raw.externalId;
      const existing = existingByExternalId.get(extId);
      const alreadySeen = seenInBatch.has(extId);
      seenInBatch.add(extId);

      if (!existing && !alreadySeen) {
        await flushUnchangedSkips();
        pendingNewRun.push(item);
        continue;
      }

      await flushNewRun();

      if (
        existing &&
        !alreadySeen &&
        !runCtx.forceReprocess &&
        existing.lastRawRecordId === item.raw.id
      ) {
        pendingUnchangedSkips.push({
          rawRecordId: item.raw.id,
          syncRunId: runCtx.resolveSyncRunId(item.raw),
          targetEntityType: 'product',
          targetEntityId: existing.productId,
          processingStatus: 'skipped_unchanged',
        });
        continue;
      }

      await flushUnchangedSkips();
      const outcome = await this.processProductRecord(
        item.raw,
        settings,
        runCtx,
        categoryIdByExternalId,
      );
      runCtx.applyOutcome(outcome);
    }

    await flushNewRun();
    await flushUnchangedSkips();
  }

  private async processNewProductsBulkWithFallback(
    items: ParsedProductRecord[],
    categoryIdByExternalId: ReadonlyMap<string, string>,
    settings: CloudShopNormalizationSettings,
    runCtx: StreamRunContext,
  ): Promise<void> {
    if (items.length === 0) return;

    try {
      const outcomes = await this.repo.database.transaction(async (tx) => {
        const now = this.now();

        // 1. Collect all distinct CloudShop tags, SKUs, and primary barcodes across the batch
        const uniqueTagsByLower = new Map<string, string>();
        const distinctLowerSkus = new Set<string>();
        const distinctBarcodes = new Set<string>();

        for (const item of items) {
          if (item.hasTagsArray) {
            for (const tagName of item.tagNames) {
              const lower = tagName.toLowerCase();
              if (!uniqueTagsByLower.has(lower)) {
                uniqueTagsByLower.set(lower, tagName);
              }
            }
          }
          if (item.sku) {
            distinctLowerSkus.add(item.sku.toLowerCase());
          }
          if (item.primaryBarcode) {
            distinctBarcodes.add(item.primaryBarcode);
          }
        }

        // 2. Bulk upsert + resolve all distinct CloudShop tags (max 2 RTTs total for entire batch)
        const tagIdByLowerName = new Map<string, string>();
        if (uniqueTagsByLower.size > 0) {
          const tagValues = Array.from(uniqueTagsByLower.values()).map((name) => ({
            name,
            source: 'cloudshop',
          }));
          for (const chunk of chunkArray(tagValues, BULK_INSERT_CHUNK_SIZE)) {
            await tx.insert(productTags).values(chunk).onConflictDoNothing();
          }

          const lowerList = Array.from(uniqueTagsByLower.keys());
          for (const chunk of chunkArray(lowerList, BULK_INSERT_CHUNK_SIZE)) {
            const tagRows = await tx
              .select({ id: productTags.id, name: productTags.name })
              .from(productTags)
              .where(
                and(
                  eq(productTags.source, 'cloudshop'),
                  sql`lower(${productTags.name}) IN (${sql.join(
                    chunk.map((n) => sql`${n}`),
                    sql`, `,
                  )})`,
                ),
              );
            for (const row of tagRows) {
              tagIdByLowerName.set(row.name.toLowerCase(), row.id);
            }
          }
        }

        // 3. Preload existing DB SKU and barcode owners for BR-007/BR-008 duplicate warnings
        const skuOwnersMap = new Map<string, string[]>();
        if (distinctLowerSkus.size > 0) {
          const skuList = Array.from(distinctLowerSkus);
          for (const chunk of chunkArray(skuList, BULK_INSERT_CHUNK_SIZE)) {
            const rows = await tx
              .select({
                id: products.id,
                lowerSku: sql<string>`lower(${products.sku})`,
              })
              .from(products)
              .where(
                sql`lower(${products.sku}) IN (${sql.join(
                  chunk.map((s) => sql`${s}`),
                  sql`, `,
                )})`,
              );
            for (const row of rows) {
              if (!row.lowerSku) continue;
              const arr = skuOwnersMap.get(row.lowerSku);
              if (arr) {
                if (arr.length < 10) arr.push(row.id);
              } else {
                skuOwnersMap.set(row.lowerSku, [row.id]);
              }
            }
          }
        }

        const barcodeOwnersMap = new Map<string, string[]>();
        if (distinctBarcodes.size > 0) {
          const barcodeList = Array.from(distinctBarcodes);
          for (const chunk of chunkArray(barcodeList, BULK_INSERT_CHUNK_SIZE)) {
            const rows = await tx
              .select({
                productId: productBarcodes.productId,
                barcode: productBarcodes.barcode,
              })
              .from(productBarcodes)
              .where(inArray(productBarcodes.barcode, chunk));
            for (const row of rows) {
              const arr = barcodeOwnersMap.get(row.barcode);
              if (arr) {
                if (arr.length < 10) arr.push(row.productId);
              } else {
                barcodeOwnersMap.set(row.barcode, [row.productId]);
              }
            }
          }
        }

        // 4. Resolve category warnings and build product insert rows
        const prepared = items.map((item) => {
          const warnings: NormalizationWarning[] = [...item.baseWarnings];
          let resolvedCategoryId: string | null = null;

          if (item.hasCategoryIdField && item.categoryExternalId) {
            const catId = categoryIdByExternalId.get(item.categoryExternalId);
            if (catId) {
              resolvedCategoryId = catId;
            } else {
              warnings.push({
                code: 'category_not_found',
                message: 'Product category_id was not found in ERP categories; saved without category',
                meta: { categoryExternalId: item.categoryExternalId },
              });
            }
          }

          return {
            item,
            warnings,
            resolvedCategoryId,
            nextDescription: item.description ?? null,
            nextSku: item.sku ?? null,
            nextExternalCode: item.externalCode ?? null,
            nextPrimaryBarcode: item.primaryBarcode ?? null,
            nextPluCode: item.pluCode ?? null,
            nextWeightKg: item.weightKg ?? null,
            nextDimensionsCm: item.dimensionsCm ?? null,
            nextExternalMeta:
              Object.keys(item.externalMeta).length > 0 ? item.externalMeta : null,
          };
        });

        // 5. Bulk insert `products`
        const productIdByRawId = new Map<string, string>();
        for (const chunk of chunkArray(prepared, BULK_INSERT_CHUNK_SIZE)) {
          const inserted = await tx
            .insert(products)
            .values(
              chunk.map((p) => ({
                categoryId: p.resolvedCategoryId,
                name: p.item.name,
                description: p.nextDescription,
                sku: p.nextSku,
                primaryBarcode: p.nextPrimaryBarcode,
                externalCode: p.nextExternalCode,
                pluCode: p.nextPluCode,
                unit: p.item.unit,
                weightKg: p.nextWeightKg,
                dimensionsCm: p.nextDimensionsCm,
                retailPrice: p.item.retailPrice,
                retailDiscount: p.item.retailDiscount,
                isActive: true,
                isDeletedExternally: false,
                source: 'cloudshop',
                externalMeta: p.nextExternalMeta,
                lastRawRecordId: p.item.raw.id,
                externalUpdatedAt: p.item.rawUpdatedAt,
                archivedAt: null,
                createdAt: now,
                updatedAt: now,
              })),
            )
            .returning({ id: products.id, lastRawRecordId: products.lastRawRecordId });

          for (const row of inserted) {
            if (row.lastRawRecordId) {
              productIdByRawId.set(row.lastRawRecordId, row.id);
            }
          }
        }

        // 6. Build all dependent bulk rows
        const externalLinkRows: Array<typeof productExternalLinks.$inferInsert> = [];
        const barcodeRows: Array<typeof productBarcodes.$inferInsert> = [];
        const tagLinkRows: Array<typeof productTagLinks.$inferInsert> = [];
        const imageRows: Array<typeof productImages.$inferInsert> = [];
        const priceHistoryRows: Array<typeof productPriceHistory.$inferInsert> = [];
        const importResultInputs: ImportResultWriteInput[] = [];
        const batchOutcomes: SingleRecordOutcome[] = [];

        for (const p of prepared) {
          const productId = productIdByRawId.get(p.item.raw.id);
          if (!productId) {
            throw new Error(`Missing inserted product ID for raw_record_id=${p.item.raw.id}`);
          }

          externalLinkRows.push({
            productId,
            source: 'cloudshop',
            externalId: p.item.raw.externalId,
            externalUuid: p.item.externalUuid,
          });

          if (p.nextPrimaryBarcode) {
            barcodeRows.push({
              productId,
              barcode: p.nextPrimaryBarcode,
              isPrimary: true,
              source: 'cloudshop',
            });
          }

          if (p.item.hasTagsArray && p.item.tagNames.length > 0) {
            const seenTagIds = new Set<string>();
            for (const tagName of p.item.tagNames) {
              const tagId = tagIdByLowerName.get(tagName.toLowerCase());
              if (tagId && !seenTagIds.has(tagId)) {
                seenTagIds.add(tagId);
                tagLinkRows.push({ productId, tagId });
              }
            }
          }

          if (p.item.hasImgArray && p.item.imageUrls.length > 0) {
            for (let idx = 0; idx < p.item.imageUrls.length; idx += 1) {
              imageRows.push({
                productId,
                mediaFileId: null,
                source: 'cloudshop',
                sourceUrl: p.item.imageUrls[idx]!,
                mirrorStatus: 'pending',
                mirrorAttempts: 0,
                sortOrder: idx,
                isPrimary: idx === 0,
              });
            }
          }

          priceHistoryRows.push({
            productId,
            warehouseId: null,
            priceType: 'retail',
            price: p.item.retailPrice,
            currency: settings.defaultCurrency,
            effectiveFrom: p.item.rawUpdatedAt ?? p.item.raw.receivedAt,
            source: 'cloudshop_catalog',
          });

          // Sequential duplicate SKU / barcode checks matching exact per-record ordering (BR-007/BR-008)
          if (p.nextSku) {
            const lowerSku = p.nextSku.toLowerCase();
            const owners = skuOwnersMap.get(lowerSku);
            if (owners) {
              const conflicts = owners.filter((id) => id !== productId).slice(0, 5);
              if (conflicts.length > 0) {
                p.warnings.push({
                  code: 'duplicate_sku',
                  message: 'SKU matches other ERP product(s); kept separate per BR-007/BR-008',
                  meta: { conflictingProductIds: conflicts },
                });
              }
              if (owners.length < 10) owners.push(productId);
            } else {
              skuOwnersMap.set(lowerSku, [productId]);
            }
          }

          if (p.nextPrimaryBarcode) {
            const owners = barcodeOwnersMap.get(p.nextPrimaryBarcode);
            if (owners) {
              const conflicts = owners.filter((id) => id !== productId).slice(0, 5);
              if (conflicts.length > 0) {
                p.warnings.push({
                  code: 'duplicate_barcode',
                  message: 'Barcode matches other ERP product(s); kept separate per BR-007/BR-008',
                  meta: { conflictingProductIds: conflicts },
                });
              }
              if (owners.length < 10) owners.push(productId);
            } else {
              barcodeOwnersMap.set(p.nextPrimaryBarcode, [productId]);
            }
          }

          const status: CloudShopImportProcessingStatus =
            p.warnings.length > 0 ? 'warning' : 'processed';

          importResultInputs.push({
            rawRecordId: p.item.raw.id,
            syncRunId: runCtx.resolveSyncRunId(p.item.raw),
            targetEntityType: 'product',
            targetEntityId: productId,
            processingStatus: status,
            warnings: p.warnings,
          });
          batchOutcomes.push({
            status,
            targetEntityType: 'product',
            targetEntityId: productId,
            warnings: p.warnings,
          });
        }

        // 7. Execute bulk writes for all dependent tables
        for (const chunk of chunkArray(externalLinkRows, BULK_INSERT_CHUNK_SIZE)) {
          await tx
            .insert(productExternalLinks)
            .values(chunk)
            .onConflictDoUpdate({
              target: [productExternalLinks.source, productExternalLinks.externalId],
              set: { externalUuid: sql`excluded.external_uuid` },
            });
        }

        for (const chunk of chunkArray(barcodeRows, BULK_INSERT_CHUNK_SIZE)) {
          await tx
            .insert(productBarcodes)
            .values(chunk)
            .onConflictDoUpdate({
              target: [productBarcodes.productId, productBarcodes.barcode],
              set: { isPrimary: true },
            });
        }

        for (const chunk of chunkArray(tagLinkRows, BULK_INSERT_CHUNK_SIZE)) {
          await tx.insert(productTagLinks).values(chunk).onConflictDoNothing();
        }

        for (const chunk of chunkArray(imageRows, BULK_INSERT_CHUNK_SIZE)) {
          await tx.insert(productImages).values(chunk).onConflictDoNothing();
        }

        for (const chunk of chunkArray(priceHistoryRows, BULK_INSERT_CHUNK_SIZE)) {
          await tx.insert(productPriceHistory).values(chunk);
        }

        await this.repo.recordImportResultsBatch(importResultInputs, tx);
        return batchOutcomes;
      });

      for (const outcome of outcomes) {
        runCtx.applyOutcome(outcome);
      }
      return;
    } catch (bulkErr) {
      logger.warn(
        'CloudShop products bulk batch failed; falling back to per-record normalization',
        { batchSize: items.length, error: bulkErr },
      );
    }

    // Strict per-record fallback guarantees single-record error isolation
    for (const item of items) {
      const outcome = await this.processProductRecord(
        item.raw,
        settings,
        runCtx,
        categoryIdByExternalId,
      );
      runCtx.applyOutcome(outcome);
    }
  }

  private async processDeletedProductsBatch(
    batch: RawRecordRow[],
    settings: CloudShopNormalizationSettings,
    runCtx: StreamRunContext,
  ): Promise<void> {
    if (batch.length === 0) return;

    const distinctExternalIds = Array.from(new Set(batch.map((r) => r.externalId)));
    const existingRows = await this.repo.database
      .select({
        externalId: productExternalLinks.externalId,
        productId: productExternalLinks.productId,
        isDeletedExternally: products.isDeletedExternally,
        isActive: products.isActive,
        archivedAt: products.archivedAt,
        lastRawRecordId: products.lastRawRecordId,
      })
      .from(productExternalLinks)
      .innerJoin(products, eq(productExternalLinks.productId, products.id))
      .where(
        and(
          eq(productExternalLinks.source, 'cloudshop'),
          inArray(productExternalLinks.externalId, distinctExternalIds),
        ),
      );

    const existingByExternalId = new Map(existingRows.map((r) => [r.externalId, r]));
    const seenInBatch = new Set<string>();
    let pendingNewRun: RawRecordRow[] = [];
    let pendingUnchangedSkips: ImportResultWriteInput[] = [];

    const flushNewRun = async () => {
      if (pendingNewRun.length === 0) return;
      const run = pendingNewRun;
      pendingNewRun = [];
      await this.processNewDeletedProductsBulkWithFallback(run, settings, runCtx);
    };

    const flushUnchangedSkips = async () => {
      if (pendingUnchangedSkips.length === 0) return;
      const skips = pendingUnchangedSkips;
      pendingUnchangedSkips = [];
      await this.repo.recordImportResultsBatch(skips);
      for (const s of skips) {
        runCtx.applyOutcome({
          status: 'skipped_unchanged',
          targetEntityType: 'product',
          targetEntityId: s.targetEntityId ?? null,
        });
      }
    };

    for (const raw of batch) {
      const existing = existingByExternalId.get(raw.externalId);
      const alreadySeen = seenInBatch.has(raw.externalId);
      seenInBatch.add(raw.externalId);

      if (!existing && !alreadySeen) {
        await flushUnchangedSkips();
        pendingNewRun.push(raw);
        continue;
      }

      await flushNewRun();

      if (
        existing &&
        !alreadySeen &&
        existing.isDeletedExternally &&
        !existing.isActive &&
        existing.archivedAt !== null &&
        !runCtx.forceReprocess &&
        existing.lastRawRecordId === raw.id
      ) {
        pendingUnchangedSkips.push({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'product',
          targetEntityId: existing.productId,
          processingStatus: 'skipped_unchanged',
        });
        continue;
      }

      await flushUnchangedSkips();
      const outcome = await this.processDeletedProductRecord(raw, settings, runCtx);
      runCtx.applyOutcome(outcome);
    }

    await flushNewRun();
    await flushUnchangedSkips();
  }

  private async processNewDeletedProductsBulkWithFallback(
    items: RawRecordRow[],
    settings: CloudShopNormalizationSettings,
    runCtx: StreamRunContext,
  ): Promise<void> {
    if (items.length === 0) return;

    try {
      const outcomes = await this.repo.database.transaction(async (tx) => {
        const now = this.now();
        const prepared = items.map((raw) => {
          const payload = raw.rawPayload;
          const optionsObj = isPlainObject(payload['options']) ? payload['options'] : null;
          const rawUpdatedAt = resolveRawUpdatedAt(raw, settings.accountTimezoneOffsetSeconds);
          const archivedAt = rawUpdatedAt ?? raw.receivedAt;
          const fallbackName =
            readTrimmedString(optionsObj?.['name'] ?? payload['name']) ??
            `Удалённый товар CloudShop (${raw.externalId})`;
          const parsedPrice = toMoneyString(payload['price']);
          const retailPrice =
            parsedPrice !== null && compareDecimalStrings(parsedPrice, '0.00', 2) >= 0
              ? parsedPrice
              : '0.00';

          return {
            raw,
            fallbackName,
            description: readTrimmedString(optionsObj?.['description'] ?? payload['description']),
            sku: readTrimmedString(payload['sku']),
            primaryBarcode: readTrimmedString(payload['barcode']),
            externalCode: readTrimmedString(payload['code']),
            pluCode: readTrimmedString(payload['plu_code']),
            unit: normalizeProductUnit(payload['unit']),
            retailPrice,
            rawUpdatedAt,
            archivedAt,
            externalUuid: readTrimmedString(optionsObj?.['uuid'] ?? payload['uuid']),
          };
        });

        const productIdByRawId = new Map<string, string>();
        for (const chunk of chunkArray(prepared, BULK_INSERT_CHUNK_SIZE)) {
          const inserted = await tx
            .insert(products)
            .values(
              chunk.map((p) => ({
                name: p.fallbackName,
                description: p.description,
                sku: p.sku,
                primaryBarcode: p.primaryBarcode,
                externalCode: p.externalCode,
                pluCode: p.pluCode,
                unit: p.unit,
                retailPrice: p.retailPrice,
                retailDiscount: '0.00',
                isActive: false,
                isDeletedExternally: true,
                source: 'cloudshop',
                lastRawRecordId: p.raw.id,
                externalUpdatedAt: p.rawUpdatedAt,
                archivedAt: p.archivedAt,
                createdAt: now,
                updatedAt: now,
              })),
            )
            .returning({ id: products.id, lastRawRecordId: products.lastRawRecordId });

          for (const row of inserted) {
            if (row.lastRawRecordId) {
              productIdByRawId.set(row.lastRawRecordId, row.id);
            }
          }
        }

        const linkRows: Array<typeof productExternalLinks.$inferInsert> = [];
        const importInputs: ImportResultWriteInput[] = [];
        const batchOutcomes: SingleRecordOutcome[] = [];

        for (const p of prepared) {
          const productId = productIdByRawId.get(p.raw.id);
          if (!productId) {
            throw new Error(`Missing inserted deleted product ID for raw_record_id=${p.raw.id}`);
          }
          linkRows.push({
            productId,
            source: 'cloudshop',
            externalId: p.raw.externalId,
            externalUuid: p.externalUuid,
          });
          importInputs.push({
            rawRecordId: p.raw.id,
            syncRunId: runCtx.resolveSyncRunId(p.raw),
            targetEntityType: 'product',
            targetEntityId: productId,
            processingStatus: 'processed',
          });
          batchOutcomes.push({
            status: 'processed',
            targetEntityType: 'product',
            targetEntityId: productId,
          });
        }

        for (const chunk of chunkArray(linkRows, BULK_INSERT_CHUNK_SIZE)) {
          await tx.insert(productExternalLinks).values(chunk).onConflictDoNothing();
        }
        await this.repo.recordImportResultsBatch(importInputs, tx);
        return batchOutcomes;
      });

      for (const outcome of outcomes) {
        runCtx.applyOutcome(outcome);
      }
      return;
    } catch (bulkErr) {
      logger.warn(
        'CloudShop deleted products bulk batch failed; falling back to per-record normalization',
        { batchSize: items.length, error: bulkErr },
      );
    }

    for (const raw of items) {
      const outcome = await this.processDeletedProductRecord(raw, settings, runCtx);
      runCtx.applyOutcome(outcome);
    }
  }

  private async processCustomersBatch(
    batch: RawRecordRow[],
    settings: CloudShopNormalizationSettings,
    runCtx: StreamRunContext,
  ): Promise<void> {
    if (batch.length === 0) return;

    const systemIds = new Set(settings.systemCustomerIds);
    const immediateResultInputs: ImportResultWriteInput[] = [];
    const validItems: ParsedCustomerRecord[] = [];

    for (const raw of batch) {
      const parsed = parseCustomerRawRecord(raw, systemIds);
      if (parsed.kind === 'system_skip') {
        immediateResultInputs.push({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'customer',
          processingStatus: 'skipped_unchanged',
          warnings: parsed.warnings,
        });
        runCtx.applyOutcome({
          status: 'skipped_unchanged',
          targetEntityType: 'customer',
          warnings: parsed.warnings,
        });
      } else if (parsed.kind === 'invalid') {
        immediateResultInputs.push({
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'customer',
          processingStatus: 'failed',
          errorCode: parsed.errorCode,
          errorMessage: parsed.errorMessage,
        });
        runCtx.applyOutcome({
          status: 'failed',
          targetEntityType: 'customer',
          errorCode: parsed.errorCode,
        });
      } else {
        validItems.push(parsed.data);
      }
    }

    if (immediateResultInputs.length > 0) {
      await this.repo.recordImportResultsBatch(immediateResultInputs);
    }

    if (validItems.length === 0) return;

    const distinctExternalIds = Array.from(new Set(validItems.map((v) => v.raw.externalId)));
    const existingRows = await this.repo.database
      .select({
        externalId: customerExternalLinks.externalId,
        customerId: customerExternalLinks.customerId,
        lastRawRecordId: customers.lastRawRecordId,
        mergedIntoCustomerId: customers.mergedIntoCustomerId,
      })
      .from(customerExternalLinks)
      .innerJoin(customers, eq(customerExternalLinks.customerId, customers.id))
      .where(
        and(
          eq(customerExternalLinks.source, 'cloudshop'),
          inArray(customerExternalLinks.externalId, distinctExternalIds),
        ),
      );

    const existingByExternalId = new Map(existingRows.map((r) => [r.externalId, r]));
    const seenInBatch = new Set<string>();
    let pendingNewRun: ParsedCustomerRecord[] = [];
    let pendingUnchangedSkips: ImportResultWriteInput[] = [];

    const flushNewRun = async () => {
      if (pendingNewRun.length === 0) return;
      const run = pendingNewRun;
      pendingNewRun = [];
      await this.processNewCustomersBulkWithFallback(run, settings, runCtx);
    };

    const flushUnchangedSkips = async () => {
      if (pendingUnchangedSkips.length === 0) return;
      const skips = pendingUnchangedSkips;
      pendingUnchangedSkips = [];
      await this.repo.recordImportResultsBatch(skips);
      for (const s of skips) {
        runCtx.applyOutcome({
          status: 'skipped_unchanged',
          targetEntityType: 'customer',
          targetEntityId: s.targetEntityId ?? null,
        });
      }
    };

    for (const item of validItems) {
      const extId = item.raw.externalId;
      const existing = existingByExternalId.get(extId);
      const alreadySeen = seenInBatch.has(extId);
      seenInBatch.add(extId);

      if (!existing && !alreadySeen) {
        await flushUnchangedSkips();
        pendingNewRun.push(item);
        continue;
      }

      await flushNewRun();

      if (
        existing &&
        !alreadySeen &&
        !existing.mergedIntoCustomerId &&
        !runCtx.forceReprocess &&
        existing.lastRawRecordId === item.raw.id
      ) {
        pendingUnchangedSkips.push({
          rawRecordId: item.raw.id,
          syncRunId: runCtx.resolveSyncRunId(item.raw),
          targetEntityType: 'customer',
          targetEntityId: existing.customerId,
          processingStatus: 'skipped_unchanged',
        });
        continue;
      }

      await flushUnchangedSkips();
      const outcome = await this.processCustomerRecord(item.raw, settings, runCtx);
      runCtx.applyOutcome(outcome);
    }

    await flushNewRun();
    await flushUnchangedSkips();
  }

  private async processNewCustomersBulkWithFallback(
    items: ParsedCustomerRecord[],
    settings: CloudShopNormalizationSettings,
    runCtx: StreamRunContext,
  ): Promise<void> {
    if (items.length === 0) return;

    try {
      const outcomes = await this.repo.database.transaction(async (tx) => {
        const now = this.now();

        const distinctPhones = new Set<string>();
        const distinctLowerEmails = new Set<string>();
        for (const item of items) {
          if (item.phoneNormalized) distinctPhones.add(item.phoneNormalized);
          if (item.email) distinctLowerEmails.add(item.email.toLowerCase());
        }

        // Preload existing active customer phones & emails for BR-062 duplicate warnings (zero auto-merge, zero PII)
        const phoneOwnersMap = new Map<string, string[]>();
        if (distinctPhones.size > 0) {
          const phoneList = Array.from(distinctPhones);
          for (const chunk of chunkArray(phoneList, BULK_INSERT_CHUNK_SIZE)) {
            const rows = await tx
              .select({
                id: customers.id,
                phoneNormalized: customers.phoneNormalized,
              })
              .from(customers)
              .where(
                and(
                  inArray(customers.phoneNormalized, chunk),
                  isNull(customers.mergedIntoCustomerId),
                ),
              );
            for (const row of rows) {
              if (!row.phoneNormalized) continue;
              const arr = phoneOwnersMap.get(row.phoneNormalized);
              if (arr) {
                if (arr.length < 10) arr.push(row.id);
              } else {
                phoneOwnersMap.set(row.phoneNormalized, [row.id]);
              }
            }
          }
        }

        const emailOwnersMap = new Map<string, string[]>();
        if (distinctLowerEmails.size > 0) {
          const emailList = Array.from(distinctLowerEmails);
          for (const chunk of chunkArray(emailList, BULK_INSERT_CHUNK_SIZE)) {
            const rows = await tx
              .select({
                id: customers.id,
                lowerEmail: sql<string>`lower(${customers.email})`,
              })
              .from(customers)
              .where(
                and(
                  sql`lower(${customers.email}) IN (${sql.join(
                    chunk.map((e) => sql`${e}`),
                    sql`, `,
                  )})`,
                  isNull(customers.mergedIntoCustomerId),
                ),
              );
            for (const row of rows) {
              if (!row.lowerEmail) continue;
              const arr = emailOwnersMap.get(row.lowerEmail);
              if (arr) {
                if (arr.length < 10) arr.push(row.id);
              } else {
                emailOwnersMap.set(row.lowerEmail, [row.id]);
              }
            }
          }
        }

        const customerIdByRawId = new Map<string, string>();
        for (const chunk of chunkArray(items, BULK_INSERT_CHUNK_SIZE)) {
          const inserted = await tx
            .insert(customers)
            .values(
              chunk.map((item) => ({
                fullName: item.fullName,
                phoneNormalized: item.phoneNormalized,
                email: item.email,
                gender: item.gender,
                birthday: item.birthday,
                personalDiscountPct: item.personalDiscountPct,
                loyaltyBonusBalance: item.loyaltyBonusBalance,
                isActive: true,
                source: 'cloudshop',
                lastRawRecordId: item.raw.id,
                createdAt: now,
                updatedAt: now,
              })),
            )
            .returning({ id: customers.id, lastRawRecordId: customers.lastRawRecordId });

          for (const row of inserted) {
            if (row.lastRawRecordId) {
              customerIdByRawId.set(row.lastRawRecordId, row.id);
            }
          }
        }

        const linkRows: Array<typeof customerExternalLinks.$inferInsert> = [];
        const importInputs: ImportResultWriteInput[] = [];
        const batchOutcomes: SingleRecordOutcome[] = [];

        for (const item of items) {
          const customerId = customerIdByRawId.get(item.raw.id);
          if (!customerId) {
            throw new Error(`Missing inserted customer ID for raw_record_id=${item.raw.id}`);
          }

          linkRows.push({
            customerId,
            source: 'cloudshop',
            externalId: item.raw.externalId,
            externalUuid: item.externalUuid,
          });

          const warnings: NormalizationWarning[] = [];
          if (item.phoneNormalized) {
            const owners = phoneOwnersMap.get(item.phoneNormalized);
            if (owners) {
              const conflicts = owners.filter((id) => id !== customerId).slice(0, 5);
              if (conflicts.length > 0) {
                warnings.push({
                  code: 'potential_duplicate_phone',
                  message:
                    'Normalized phone matches another active customer profile; kept separate per BR-062',
                  meta: { conflictingCustomerIds: conflicts },
                });
              }
              if (owners.length < 10) owners.push(customerId);
            } else {
              phoneOwnersMap.set(item.phoneNormalized, [customerId]);
            }
          }

          if (item.email) {
            const lowerEmail = item.email.toLowerCase();
            const owners = emailOwnersMap.get(lowerEmail);
            if (owners) {
              const conflicts = owners.filter((id) => id !== customerId).slice(0, 5);
              if (conflicts.length > 0) {
                warnings.push({
                  code: 'potential_duplicate_email',
                  message:
                    'Email matches another active customer profile; kept separate per BR-062',
                  meta: { conflictingCustomerIds: conflicts },
                });
              }
              if (owners.length < 10) owners.push(customerId);
            } else {
              emailOwnersMap.set(lowerEmail, [customerId]);
            }
          }

          const status: CloudShopImportProcessingStatus =
            warnings.length > 0 ? 'warning' : 'processed';

          importInputs.push({
            rawRecordId: item.raw.id,
            syncRunId: runCtx.resolveSyncRunId(item.raw),
            targetEntityType: 'customer',
            targetEntityId: customerId,
            processingStatus: status,
            warnings,
          });
          batchOutcomes.push({
            status,
            targetEntityType: 'customer',
            targetEntityId: customerId,
            warnings,
          });
        }

        for (const chunk of chunkArray(linkRows, BULK_INSERT_CHUNK_SIZE)) {
          await tx.insert(customerExternalLinks).values(chunk).onConflictDoNothing();
        }
        await this.repo.recordImportResultsBatch(importInputs, tx);
        return batchOutcomes;
      });

      for (const outcome of outcomes) {
        runCtx.applyOutcome(outcome);
      }
      return;
    } catch (bulkErr) {
      logger.warn(
        'CloudShop customers bulk batch failed; falling back to per-record normalization',
        { batchSize: items.length, error: bulkErr },
      );
    }

    for (const item of items) {
      const outcome = await this.processCustomerRecord(item.raw, settings, runCtx);
      runCtx.applyOutcome(outcome);
    }
  }

  // ---------------------------------------------------------------------------
  // Internal single-record processors (used for updates, reprocessFailed & fallback)
  // ---------------------------------------------------------------------------

  private async processStoreRecord(
    raw: RawRecordRow,
    settings: CloudShopNormalizationSettings,
    runCtx: { resolveSyncRunId: (r: RawRecordRow) => string; forceReprocess: boolean },
  ): Promise<SingleRecordOutcome> {
    const allowlist = new Set(settings.warehouseAllowlist);
    if (!allowlist.has(raw.externalId)) {
      const warnings: NormalizationWarning[] = [
        {
          code: 'filtered_by_warehouse_allowlist',
          message:
            'CloudShop store external_id is not in cloudshop_warehouse_allowlist (excluded as financial account / register / inactive store)',
          meta: { externalId: raw.externalId },
        },
      ];
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'warehouse',
        processingStatus: 'skipped_unchanged',
        warnings,
      });
      return { status: 'skipped_unchanged', targetEntityType: 'warehouse', warnings };
    }

    const name = readTrimmedString(raw.rawPayload['name']);
    if (!name) {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'warehouse',
        processingStatus: 'failed',
        errorCode: 'missing_warehouse_name',
        errorMessage: `Store external_id=${raw.externalId} has empty name`,
      });
      return {
        status: 'failed',
        targetEntityType: 'warehouse',
        errorCode: 'missing_warehouse_name',
      };
    }

    const address = readTrimmedString(raw.rawPayload['address']);
    const externalUuid = readTrimmedString(raw.rawPayload['uuid']);
    const deterministicCode = `cloudshop_${raw.externalId}`;

    try {
      return await this.repo.database.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(warehouses)
          .where(and(eq(warehouses.source, 'cloudshop'), eq(warehouses.externalId, raw.externalId)))
          .limit(1);

        if (!existing[0]) {
          // Set is_default = TRUE ONLY if no default warehouse exists AND allowlist has exactly 1 warehouse
          let shouldBeDefault = false;
          if (settings.warehouseAllowlist.length === 1) {
            const existingDefault = await tx
              .select({ id: warehouses.id })
              .from(warehouses)
              .where(eq(warehouses.isDefault, true))
              .limit(1);
            shouldBeDefault = existingDefault.length === 0;
          }

          const inserted = await tx
            .insert(warehouses)
            .values({
              code: deterministicCode,
              name,
              address,
              isDefault: shouldBeDefault,
              isActive: true,
              source: 'cloudshop',
              externalId: raw.externalId,
              externalUuid,
            })
            .returning({ id: warehouses.id });

          const warehouseId = inserted[0]!.id;
          await this.repo.recordImportResult(
            {
              rawRecordId: raw.id,
              syncRunId: runCtx.resolveSyncRunId(raw),
              targetEntityType: 'warehouse',
              targetEntityId: warehouseId,
              processingStatus: 'processed',
            },
            tx,
          );
          return {
            status: 'processed',
            targetEntityType: 'warehouse',
            targetEntityId: warehouseId,
          } satisfies SingleRecordOutcome;
        }

        const prev = existing[0];
        const changed =
          prev.name !== name ||
          (prev.address ?? null) !== (address ?? null) ||
          (prev.externalUuid ?? null) !== (externalUuid ?? null);

        if (changed) {
          await tx
            .update(warehouses)
            .set({
              name,
              address,
              externalUuid,
            })
            .where(eq(warehouses.id, prev.id));
        }

        const status: CloudShopImportProcessingStatus = changed ? 'processed' : 'skipped_unchanged';
        await this.repo.recordImportResult(
          {
            rawRecordId: raw.id,
            syncRunId: runCtx.resolveSyncRunId(raw),
            targetEntityType: 'warehouse',
            targetEntityId: prev.id,
            processingStatus: status,
          },
          tx,
        );
        return {
          status,
          targetEntityType: 'warehouse',
          targetEntityId: prev.id,
        } satisfies SingleRecordOutcome;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'warehouse',
        processingStatus: 'failed',
        errorCode: 'warehouse_upsert_error',
        errorMessage: msg,
      });
      return { status: 'failed', errorCode: 'warehouse_upsert_error', errorMessage: msg };
    }
  }

  private async processSingleCategoryRecord(
    raw: RawRecordRow,
    runCtx: { resolveSyncRunId: (r: RawRecordRow) => string; forceReprocess: boolean },
  ): Promise<SingleRecordOutcome> {
    const name = readTrimmedString(raw.rawPayload['name']);
    if (!name) {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'category',
        processingStatus: 'failed',
        errorCode: 'missing_category_name',
        errorMessage: `Category external_id=${raw.externalId} has empty name`,
      });
      return { status: 'failed', errorCode: 'missing_category_name' };
    }

    const externalUuid = readTrimmedString(raw.rawPayload['uuid']);
    const parentExternalId = readTrimmedString(
      raw.rawPayload['parent_id'] ?? raw.rawPayload['_parent'],
    );

    return this.repo.database.transaction(async (tx) => {
      const warnings: NormalizationWarning[] = [];
      const existing = await tx
        .select()
        .from(categories)
        .where(and(eq(categories.source, 'cloudshop'), eq(categories.externalId, raw.externalId)))
        .limit(1);

      const now = this.now();
      let categoryId: string;
      let changed = false;

      if (!existing[0]) {
        const inserted = await tx
          .insert(categories)
          .values({
            name,
            source: 'cloudshop',
            externalId: raw.externalId,
            externalUuid,
            isActive: true,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: categories.id });
        categoryId = inserted[0]!.id;
        changed = true;
      } else {
        categoryId = existing[0].id;
        if (
          existing[0].name !== name ||
          (existing[0].externalUuid ?? null) !== (externalUuid ?? null)
        ) {
          await tx
            .update(categories)
            .set({ name, externalUuid, updatedAt: now })
            .where(eq(categories.id, categoryId));
          changed = true;
        }
      }

      let nextParentId: string | null = null;
      if (parentExternalId) {
        if (parentExternalId === raw.externalId) {
          warnings.push({
            code: 'category_cycle_detected',
            message: 'Category references itself as parent; parent_id set to NULL',
          });
        } else {
          const parentRow = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(
              and(eq(categories.source, 'cloudshop'), eq(categories.externalId, parentExternalId)),
            )
            .limit(1);
          if (!parentRow[0]) {
            warnings.push({
              code: 'parent_category_not_found',
              message: 'Parent category external_id was not found; parent_id set to NULL',
              meta: { parentExternalId },
            });
          } else if (await this.wouldCreateCategoryCycle(tx, categoryId, parentRow[0].id)) {
            warnings.push({
              code: 'category_cycle_detected',
              message: 'Circular category ancestry detected; parent_id set to NULL',
              meta: { parentExternalId },
            });
          } else {
            nextParentId = parentRow[0].id;
          }
        }
      }

      const currentParent = existing[0]?.parentId ?? null;
      if (currentParent !== nextParentId) {
        await tx
          .update(categories)
          .set({ parentId: nextParentId, updatedAt: now })
          .where(eq(categories.id, categoryId));
        changed = true;
      }

      const status: CloudShopImportProcessingStatus =
        warnings.length > 0 ? 'warning' : changed ? 'processed' : 'skipped_unchanged';
      await this.repo.recordImportResult(
        {
          rawRecordId: raw.id,
          syncRunId: runCtx.resolveSyncRunId(raw),
          targetEntityType: 'category',
          targetEntityId: categoryId,
          processingStatus: status,
          warnings,
        },
        tx,
      );
      return { status, targetEntityType: 'category', targetEntityId: categoryId, warnings };
    });
  }

  private async wouldCreateCategoryCycle(
    tx: DbExecutor,
    categoryId: string,
    candidateParentId: string,
  ): Promise<boolean> {
    let cursor: string | null = candidateParentId;
    const visited = new Set<string>([categoryId]);
    let guard = 0;

    while (cursor && guard < 128) {
      if (visited.has(cursor)) return true;
      visited.add(cursor);
      const row = await tx
        .select({ parentId: categories.parentId })
        .from(categories)
        .where(eq(categories.id, cursor))
        .limit(1);
      cursor = row[0]?.parentId ?? null;
      guard += 1;
    }

    return guard >= 128;
  }

  private async processProductRecord(
    raw: RawRecordRow,
    settings: CloudShopNormalizationSettings,
    runCtx: { resolveSyncRunId: (r: RawRecordRow) => string; forceReprocess: boolean },
    preloadedCategoryMap?: ReadonlyMap<string, string>,
  ): Promise<SingleRecordOutcome> {
    const parsed = parseProductRawRecord(raw, settings);
    if (!parsed.ok) {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'product',
        processingStatus: 'failed',
        errorCode: parsed.errorCode,
        errorMessage: parsed.errorMessage,
      });
      return { status: 'failed', targetEntityType: 'product', errorCode: parsed.errorCode };
    }

    const {
      name,
      retailPrice,
      retailDiscount,
      rawUpdatedAt,
      description,
      externalUuid,
      sku,
      externalCode,
      primaryBarcode,
      pluCode,
      unit,
      weightKg,
      dimensionsCm,
      hasCategoryIdField,
      categoryExternalId,
      externalMeta,
      hasTagsArray,
      tagNames,
      hasImgArray,
      imageUrls,
    } = parsed.data;
    const warnings: NormalizationWarning[] = [...parsed.data.baseWarnings];

    try {
      return await this.repo.database.transaction(async (tx) => {
        // Resolve existing product strictly by `(source='cloudshop', external_id)`
        const existingLink = await tx
          .select({ productId: productExternalLinks.productId })
          .from(productExternalLinks)
          .where(
            and(
              eq(productExternalLinks.source, 'cloudshop'),
              eq(productExternalLinks.externalId, raw.externalId),
            ),
          )
          .limit(1);

        const existingProduct = existingLink[0]
          ? (
              await tx
                .select()
                .from(products)
                .where(eq(products.id, existingLink[0].productId))
                .limit(1)
            )[0] ?? null
          : null;

        // Freshness / anti-rollback guard: never overwrite newer data with an older raw version
        if (existingProduct) {
          if (!runCtx.forceReprocess && existingProduct.lastRawRecordId === raw.id) {
            await this.repo.recordImportResult(
              {
                rawRecordId: raw.id,
                syncRunId: runCtx.resolveSyncRunId(raw),
                targetEntityType: 'product',
                targetEntityId: existingProduct.id,
                processingStatus: 'skipped_unchanged',
              },
              tx,
            );
            return {
              status: 'skipped_unchanged',
              targetEntityType: 'product',
              targetEntityId: existingProduct.id,
            } satisfies SingleRecordOutcome;
          }

          if (isStrictlyOlder(rawUpdatedAt, existingProduct.externalUpdatedAt)) {
            const staleWarn: NormalizationWarning[] = [
              {
                code: 'stale_raw_version',
                message:
                  'Raw product version has older external_updated_at than current ERP product; skipped to prevent rollback',
              },
            ];
            await this.repo.recordImportResult(
              {
                rawRecordId: raw.id,
                syncRunId: runCtx.resolveSyncRunId(raw),
                targetEntityType: 'product',
                targetEntityId: existingProduct.id,
                processingStatus: 'skipped_unchanged',
                warnings: staleWarn,
              },
              tx,
            );
            return {
              status: 'skipped_unchanged',
              targetEntityType: 'product',
              targetEntityId: existingProduct.id,
              warnings: staleWarn,
            } satisfies SingleRecordOutcome;
          }
        }

        // Resolve category_id if provided (missing category is allowed with warning per BR-009)
        let resolvedCategoryId: string | null = existingProduct?.categoryId ?? null;
        if (hasCategoryIdField) {
          if (!categoryExternalId) {
            resolvedCategoryId = null;
          } else if (preloadedCategoryMap) {
            const cachedCatId = preloadedCategoryMap.get(categoryExternalId);
            if (cachedCatId) {
              resolvedCategoryId = cachedCatId;
            } else {
              resolvedCategoryId = null;
              warnings.push({
                code: 'category_not_found',
                message: 'Product category_id was not found in ERP categories; saved without category',
                meta: { categoryExternalId },
              });
            }
          } else {
            const catRow = await tx
              .select({ id: categories.id })
              .from(categories)
              .where(
                and(
                  eq(categories.source, 'cloudshop'),
                  eq(categories.externalId, categoryExternalId),
                ),
              )
              .limit(1);
            if (catRow[0]) {
              resolvedCategoryId = catRow[0].id;
            } else {
              resolvedCategoryId = null;
              warnings.push({
                code: 'category_not_found',
                message: 'Product category_id was not found in ERP categories; saved without category',
                meta: { categoryExternalId },
              });
            }
          }
        }

        const now = this.now();
        let productId: string;
        let productChanged = false;

        const nextDescription =
          description !== undefined ? description : (existingProduct?.description ?? null);
        const nextSku = sku !== undefined ? sku : (existingProduct?.sku ?? null);
        const nextExternalCode =
          externalCode !== undefined ? externalCode : (existingProduct?.externalCode ?? null);
        const nextPrimaryBarcode =
          primaryBarcode !== undefined ? primaryBarcode : (existingProduct?.primaryBarcode ?? null);
        const nextPluCode = pluCode !== undefined ? pluCode : (existingProduct?.pluCode ?? null);
        const nextWeightKg = weightKg !== undefined ? weightKg : (existingProduct?.weightKg ?? null);
        const nextDimensionsCm =
          dimensionsCm !== undefined ? dimensionsCm : (existingProduct?.dimensionsCm ?? null);
        const nextExternalMeta =
          Object.keys(externalMeta).length > 0 ? externalMeta : (existingProduct?.externalMeta ?? null);

        if (!existingProduct) {
          const inserted = await tx
            .insert(products)
            .values({
              categoryId: resolvedCategoryId,
              name,
              description: nextDescription,
              sku: nextSku,
              primaryBarcode: nextPrimaryBarcode,
              externalCode: nextExternalCode,
              pluCode: nextPluCode,
              unit,
              weightKg: nextWeightKg,
              dimensionsCm: nextDimensionsCm,
              retailPrice,
              retailDiscount,
              isActive: true,
              isDeletedExternally: false,
              source: 'cloudshop',
              externalMeta: nextExternalMeta,
              lastRawRecordId: raw.id,
              externalUpdatedAt: rawUpdatedAt,
              archivedAt: null,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: products.id });

          productId = inserted[0]!.id;
          productChanged = true;

          await tx
            .insert(productExternalLinks)
            .values({
              productId,
              source: 'cloudshop',
              externalId: raw.externalId,
              externalUuid,
            })
            .onConflictDoUpdate({
              target: [productExternalLinks.source, productExternalLinks.externalId],
              set: { externalUuid },
            });
        } else {
          productId = existingProduct.id;
          const shouldReactivate =
            existingProduct.isDeletedExternally &&
            (!existingProduct.externalUpdatedAt ||
              !rawUpdatedAt ||
              rawUpdatedAt.getTime() >= existingProduct.externalUpdatedAt.getTime());

          const priceChanged =
            compareDecimalStrings(existingProduct.retailPrice, retailPrice, 2) !== 0 ||
            compareDecimalStrings(existingProduct.retailDiscount, retailDiscount, 2) !== 0;

          productChanged =
            shouldReactivate ||
            priceChanged ||
            existingProduct.name !== name ||
            (existingProduct.description ?? null) !== nextDescription ||
            (existingProduct.categoryId ?? null) !== resolvedCategoryId ||
            (existingProduct.sku ?? null) !== nextSku ||
            (existingProduct.primaryBarcode ?? null) !== nextPrimaryBarcode ||
            (existingProduct.externalCode ?? null) !== nextExternalCode ||
            (existingProduct.pluCode ?? null) !== nextPluCode ||
            existingProduct.unit !== unit ||
            (existingProduct.weightKg ?? null) !== nextWeightKg ||
            JSON.stringify(existingProduct.dimensionsCm ?? null) !==
              JSON.stringify(nextDimensionsCm) ||
            JSON.stringify(existingProduct.externalMeta ?? null) !==
              JSON.stringify(nextExternalMeta);

          await tx
            .update(products)
            .set({
              categoryId: resolvedCategoryId,
              name,
              description: nextDescription,
              sku: nextSku,
              primaryBarcode: nextPrimaryBarcode,
              externalCode: nextExternalCode,
              pluCode: nextPluCode,
              unit,
              weightKg: nextWeightKg,
              dimensionsCm: nextDimensionsCm,
              retailPrice,
              retailDiscount,
              ...(shouldReactivate
                ? { isDeletedExternally: false, isActive: true, archivedAt: null }
                : {}),
              externalMeta: nextExternalMeta,
              lastRawRecordId: raw.id,
              externalUpdatedAt: rawUpdatedAt ?? existingProduct.externalUpdatedAt,
              updatedAt: now,
            })
            .where(eq(products.id, productId));

          if (externalUuid) {
            await tx
              .update(productExternalLinks)
              .set({ externalUuid })
              .where(
                and(
                  eq(productExternalLinks.source, 'cloudshop'),
                  eq(productExternalLinks.externalId, raw.externalId),
                ),
              );
          }
        }

        // Sync primary barcode into `product_barcodes` (UNIQUE per product_id + barcode)
        if (nextPrimaryBarcode) {
          await tx
            .update(productBarcodes)
            .set({ isPrimary: false })
            .where(
              and(
                eq(productBarcodes.productId, productId),
                eq(productBarcodes.source, 'cloudshop'),
                ne(productBarcodes.barcode, nextPrimaryBarcode),
              ),
            );
          await tx
            .insert(productBarcodes)
            .values({
              productId,
              barcode: nextPrimaryBarcode,
              isPrimary: true,
              source: 'cloudshop',
            })
            .onConflictDoUpdate({
              target: [productBarcodes.productId, productBarcodes.barcode],
              set: { isPrimary: true },
            });
        }

        // Check non-unique SKU / barcode duplicates across OTHER products (BR-007, BR-008: never merge or fail!)
        if (nextSku) {
          const dupSkuRows = await tx
            .select({ id: products.id })
            .from(products)
            .where(
              and(
                ne(products.id, productId),
                sql`lower(${products.sku}) = lower(${nextSku})`,
              ),
            )
            .limit(5);
          if (dupSkuRows.length > 0) {
            warnings.push({
              code: 'duplicate_sku',
              message: 'SKU matches other ERP product(s); kept separate per BR-007/BR-008',
              meta: { conflictingProductIds: dupSkuRows.map((r) => r.id) },
            });
          }
        }
        if (nextPrimaryBarcode) {
          const dupBarcodeRows = await tx
            .select({ productId: productBarcodes.productId })
            .from(productBarcodes)
            .where(
              and(
                ne(productBarcodes.productId, productId),
                eq(productBarcodes.barcode, nextPrimaryBarcode),
              ),
            )
            .limit(5);
          if (dupBarcodeRows.length > 0) {
            warnings.push({
              code: 'duplicate_barcode',
              message: 'Barcode matches other ERP product(s); kept separate per BR-007/BR-008',
              meta: { conflictingProductIds: dupBarcodeRows.map((r) => r.productId) },
            });
          }
        }

        // Sync CloudShop tags ONLY when `tags` array is present (preserve `source='erp'` tags!)
        let tagsChanged = false;
        if (hasTagsArray) {
          tagsChanged = await this.syncCloudShopProductTags(tx, productId, tagNames);
        }

        // Append retail price history ONLY if price actually changed from latest retail entry (BR-012)
        const priceHistoryInserted = await this.appendRetailPriceHistoryIfChanged(tx, {
          productId,
          retailPrice,
          currency: settings.defaultCurrency,
          effectiveFrom: rawUpdatedAt ?? raw.receivedAt,
        });

        // Register CloudShop image URL metadata ONLY (mirror_status='pending', media_file_id=NULL, zero HTTP!)
        let imagesChanged = false;
        if (hasImgArray) {
          imagesChanged = await this.syncProductImagesMetadata(tx, productId, imageUrls);
        }

        const anyChanged = productChanged || tagsChanged || priceHistoryInserted || imagesChanged;
        const status: CloudShopImportProcessingStatus =
          warnings.length > 0 ? 'warning' : anyChanged ? 'processed' : 'skipped_unchanged';

        await this.repo.recordImportResult(
          {
            rawRecordId: raw.id,
            syncRunId: runCtx.resolveSyncRunId(raw),
            targetEntityType: 'product',
            targetEntityId: productId,
            processingStatus: status,
            warnings,
          },
          tx,
        );

        return {
          status,
          targetEntityType: 'product',
          targetEntityId: productId,
          warnings,
        } satisfies SingleRecordOutcome;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'product',
        processingStatus: 'failed',
        errorCode: 'product_upsert_error',
        errorMessage: msg,
      });
      return { status: 'failed', errorCode: 'product_upsert_error', errorMessage: msg };
    }
  }

  private async syncCloudShopProductTags(
    tx: DbExecutor,
    productId: string,
    tagNames: string[],
  ): Promise<boolean> {
    const desiredTagIds: string[] = [];

    if (tagNames.length > 0) {
      for (const name of tagNames) {
        await tx
          .insert(productTags)
          .values({ name, source: 'cloudshop' })
          .onConflictDoNothing();
      }

      const lowerNames = tagNames.map((t) => t.toLowerCase());
      const tagRows = await tx
        .select({ id: productTags.id, name: productTags.name })
        .from(productTags)
        .where(
          and(
            eq(productTags.source, 'cloudshop'),
            sql`lower(${productTags.name}) IN (${sql.join(
              lowerNames.map((n) => sql`${n}`),
              sql`, `,
            )})`,
          ),
        );

      for (const row of tagRows) {
        desiredTagIds.push(row.id);
      }
    }

    // Fetch existing links belonging ONLY to CloudShop tags
    const existingCloudShopLinks = await tx
      .select({ tagId: productTagLinks.tagId })
      .from(productTagLinks)
      .innerJoin(productTags, eq(productTagLinks.tagId, productTags.id))
      .where(and(eq(productTagLinks.productId, productId), eq(productTags.source, 'cloudshop')));

    const existingSet = new Set(existingCloudShopLinks.map((r) => r.tagId));
    const desiredSet = new Set(desiredTagIds);

    let changed = false;
    for (const tagId of desiredSet) {
      if (!existingSet.has(tagId)) {
        await tx
          .insert(productTagLinks)
          .values({ productId, tagId })
          .onConflictDoNothing();
        changed = true;
      }
    }

    const toRemove = Array.from(existingSet).filter((id) => !desiredSet.has(id));
    if (toRemove.length > 0) {
      await tx
        .delete(productTagLinks)
        .where(
          and(
            eq(productTagLinks.productId, productId),
            inArray(productTagLinks.tagId, toRemove),
          ),
        );
      changed = true;
    }

    return changed;
  }

  private async appendRetailPriceHistoryIfChanged(
    tx: DbExecutor,
    input: {
      productId: string;
      retailPrice: string;
      currency: string;
      effectiveFrom: Date;
    },
  ): Promise<boolean> {
    const latest = await tx
      .select({
        price: productPriceHistory.price,
        effectiveFrom: productPriceHistory.effectiveFrom,
      })
      .from(productPriceHistory)
      .where(
        and(
          eq(productPriceHistory.productId, input.productId),
          eq(productPriceHistory.priceType, 'retail'),
          isNull(productPriceHistory.warehouseId),
        ),
      )
      .orderBy(
        desc(productPriceHistory.effectiveFrom),
        desc(productPriceHistory.createdAt),
        desc(productPriceHistory.id),
      )
      .limit(1);

    if (latest[0] && compareDecimalStrings(latest[0].price, input.retailPrice, 2) === 0) {
      return false;
    }

    await tx.insert(productPriceHistory).values({
      productId: input.productId,
      warehouseId: null,
      priceType: 'retail',
      price: input.retailPrice,
      currency: input.currency,
      effectiveFrom: input.effectiveFrom,
      source: 'cloudshop_catalog',
    });
    return true;
  }

  private async syncProductImagesMetadata(
    tx: DbExecutor,
    productId: string,
    imageUrls: string[],
  ): Promise<boolean> {
    if (imageUrls.length === 0) return false;

    const existingRows = await tx
      .select({
        id: productImages.id,
        sourceUrl: productImages.sourceUrl,
        sortOrder: productImages.sortOrder,
        isPrimary: productImages.isPrimary,
      })
      .from(productImages)
      .where(and(eq(productImages.productId, productId), eq(productImages.source, 'cloudshop')));

    const existingByUrl = new Map(
      existingRows.filter((r) => r.sourceUrl).map((r) => [r.sourceUrl!, r]),
    );

    let changed = false;
    for (let idx = 0; idx < imageUrls.length; idx += 1) {
      const url = imageUrls[idx]!;
      const isPrimary = idx === 0;
      const existing = existingByUrl.get(url);

      if (!existing) {
        await tx
          .insert(productImages)
          .values({
            productId,
            mediaFileId: null,
            source: 'cloudshop',
            sourceUrl: url,
            mirrorStatus: 'pending',
            mirrorAttempts: 0,
            sortOrder: idx,
            isPrimary,
          })
          .onConflictDoNothing();
        changed = true;
      } else if (existing.sortOrder !== idx || existing.isPrimary !== isPrimary) {
        await tx
          .update(productImages)
          .set({ sortOrder: idx, isPrimary })
          .where(eq(productImages.id, existing.id));
        changed = true;
      }
    }

    return changed;
  }

  private async processDeletedProductRecord(
    raw: RawRecordRow,
    settings: CloudShopNormalizationSettings,
    runCtx: { resolveSyncRunId: (r: RawRecordRow) => string; forceReprocess: boolean },
  ): Promise<SingleRecordOutcome> {
    const payload = raw.rawPayload;
    const optionsObj = isPlainObject(payload['options']) ? payload['options'] : null;
    const rawUpdatedAt = resolveRawUpdatedAt(raw, settings.accountTimezoneOffsetSeconds);
    const archivedAt = rawUpdatedAt ?? raw.receivedAt;

    try {
      return await this.repo.database.transaction(async (tx) => {
        const existingLink = await tx
          .select({ productId: productExternalLinks.productId })
          .from(productExternalLinks)
          .where(
            and(
              eq(productExternalLinks.source, 'cloudshop'),
              eq(productExternalLinks.externalId, raw.externalId),
            ),
          )
          .limit(1);

        const existingProduct = existingLink[0]
          ? (
              await tx
                .select()
                .from(products)
                .where(eq(products.id, existingLink[0].productId))
                .limit(1)
            )[0] ?? null
          : null;

        const now = this.now();

        if (existingProduct) {
          // Stale deletion event MUST NOT archive a newer active product card
          if (
            !existingProduct.isDeletedExternally &&
            isStrictlyOlder(rawUpdatedAt, existingProduct.externalUpdatedAt)
          ) {
            const warnings: NormalizationWarning[] = [
              {
                code: 'stale_deleted_event',
                message:
                  'Deleted product event is older than current active ERP product; skipped without archiving',
              },
            ];
            await this.repo.recordImportResult(
              {
                rawRecordId: raw.id,
                syncRunId: runCtx.resolveSyncRunId(raw),
                targetEntityType: 'product',
                targetEntityId: existingProduct.id,
                processingStatus: 'skipped_unchanged',
                warnings,
              },
              tx,
            );
            return {
              status: 'skipped_unchanged',
              targetEntityType: 'product',
              targetEntityId: existingProduct.id,
              warnings,
            } satisfies SingleRecordOutcome;
          }

          if (
            existingProduct.isDeletedExternally &&
            !existingProduct.isActive &&
            existingProduct.archivedAt !== null &&
            !runCtx.forceReprocess &&
            existingProduct.lastRawRecordId === raw.id
          ) {
            await this.repo.recordImportResult(
              {
                rawRecordId: raw.id,
                syncRunId: runCtx.resolveSyncRunId(raw),
                targetEntityType: 'product',
                targetEntityId: existingProduct.id,
                processingStatus: 'skipped_unchanged',
              },
              tx,
            );
            return {
              status: 'skipped_unchanged',
              targetEntityType: 'product',
              targetEntityId: existingProduct.id,
            } satisfies SingleRecordOutcome;
          }

          const changed = !existingProduct.isDeletedExternally || existingProduct.isActive;
          await tx
            .update(products)
            .set({
              isDeletedExternally: true,
              isActive: false,
              archivedAt: existingProduct.archivedAt ?? archivedAt,
              lastRawRecordId: raw.id,
              externalUpdatedAt: rawUpdatedAt ?? existingProduct.externalUpdatedAt,
              updatedAt: now,
            })
            .where(eq(products.id, existingProduct.id));

          const status: CloudShopImportProcessingStatus = changed
            ? 'processed'
            : 'skipped_unchanged';
          await this.repo.recordImportResult(
            {
              rawRecordId: raw.id,
              syncRunId: runCtx.resolveSyncRunId(raw),
              targetEntityType: 'product',
              targetEntityId: existingProduct.id,
              processingStatus: status,
            },
            tx,
          );
          return {
            status,
            targetEntityType: 'product',
            targetEntityId: existingProduct.id,
          } satisfies SingleRecordOutcome;
        }

        // Historical deleted product not yet in ERP catalog -> create archived card so historical documents can link
        const fallbackName =
          readTrimmedString(optionsObj?.['name'] ?? payload['name']) ??
          `Удалённый товар CloudShop (${raw.externalId})`;
        const parsedPrice = toMoneyString(payload['price']);
        const retailPrice =
          parsedPrice !== null && compareDecimalStrings(parsedPrice, '0.00', 2) >= 0
            ? parsedPrice
            : '0.00';

        const inserted = await tx
          .insert(products)
          .values({
            name: fallbackName,
            description: readTrimmedString(optionsObj?.['description'] ?? payload['description']),
            sku: readTrimmedString(payload['sku']),
            primaryBarcode: readTrimmedString(payload['barcode']),
            externalCode: readTrimmedString(payload['code']),
            pluCode: readTrimmedString(payload['plu_code']),
            unit: normalizeProductUnit(payload['unit']),
            retailPrice,
            retailDiscount: '0.00',
            isActive: false,
            isDeletedExternally: true,
            source: 'cloudshop',
            lastRawRecordId: raw.id,
            externalUpdatedAt: rawUpdatedAt,
            archivedAt,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: products.id });

        const productId = inserted[0]!.id;
        await tx
          .insert(productExternalLinks)
          .values({
            productId,
            source: 'cloudshop',
            externalId: raw.externalId,
            externalUuid: readTrimmedString(optionsObj?.['uuid'] ?? payload['uuid']),
          })
          .onConflictDoNothing();

        await this.repo.recordImportResult(
          {
            rawRecordId: raw.id,
            syncRunId: runCtx.resolveSyncRunId(raw),
            targetEntityType: 'product',
            targetEntityId: productId,
            processingStatus: 'processed',
          },
          tx,
        );
        return {
          status: 'processed',
          targetEntityType: 'product',
          targetEntityId: productId,
        } satisfies SingleRecordOutcome;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'product',
        processingStatus: 'failed',
        errorCode: 'product_deleted_upsert_error',
        errorMessage: msg,
      });
      return { status: 'failed', errorCode: 'product_deleted_upsert_error', errorMessage: msg };
    }
  }

  private async processCustomerRecord(
    raw: RawRecordRow,
    settings: CloudShopNormalizationSettings,
    runCtx: { resolveSyncRunId: (r: RawRecordRow) => string; forceReprocess: boolean },
  ): Promise<SingleRecordOutcome> {
    const parsed = parseCustomerRawRecord(raw, new Set(settings.systemCustomerIds));
    if (parsed.kind === 'system_skip') {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'customer',
        processingStatus: 'skipped_unchanged',
        warnings: parsed.warnings,
      });
      return { status: 'skipped_unchanged', targetEntityType: 'customer', warnings: parsed.warnings };
    }

    if (parsed.kind === 'invalid') {
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'customer',
        processingStatus: 'failed',
        errorCode: parsed.errorCode,
        errorMessage: parsed.errorMessage,
      });
      return { status: 'failed', targetEntityType: 'customer', errorCode: parsed.errorCode };
    }

    const {
      fullName,
      phoneNormalized,
      email,
      gender,
      birthday,
      personalDiscountPct,
      loyaltyBonusBalance,
      externalUuid,
    } = parsed.data;

    try {
      return await this.repo.database.transaction(async (tx) => {
        const warnings: NormalizationWarning[] = [];

        // Match strictly by `(source='cloudshop', external_id = customer.id)`
        const existingLink = await tx
          .select({ customerId: customerExternalLinks.customerId })
          .from(customerExternalLinks)
          .where(
            and(
              eq(customerExternalLinks.source, 'cloudshop'),
              eq(customerExternalLinks.externalId, raw.externalId),
            ),
          )
          .limit(1);

        let targetCustomerId: string | null = existingLink[0]?.customerId ?? null;
        if (targetCustomerId) {
          targetCustomerId = await this.resolveSurvivingCustomerId(tx, targetCustomerId);
        }

        const existingCustomer = targetCustomerId
          ? (
              await tx
                .select()
                .from(customers)
                .where(eq(customers.id, targetCustomerId))
                .limit(1)
            )[0] ?? null
          : null;

        const now = this.now();
        let customerId: string;
        let changed = false;

        if (!existingCustomer) {
          const inserted = await tx
            .insert(customers)
            .values({
              fullName,
              phoneNormalized,
              email,
              gender,
              birthday,
              personalDiscountPct,
              loyaltyBonusBalance,
              isActive: true,
              source: 'cloudshop',
              lastRawRecordId: raw.id,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: customers.id });

          customerId = inserted[0]!.id;
          changed = true;

          await tx
            .insert(customerExternalLinks)
            .values({
              customerId,
              source: 'cloudshop',
              externalId: raw.externalId,
              externalUuid,
            })
            .onConflictDoNothing();
        } else {
          customerId = existingCustomer.id;
          if (!runCtx.forceReprocess && existingCustomer.lastRawRecordId === raw.id) {
            await this.repo.recordImportResult(
              {
                rawRecordId: raw.id,
                syncRunId: runCtx.resolveSyncRunId(raw),
                targetEntityType: 'customer',
                targetEntityId: customerId,
                processingStatus: 'skipped_unchanged',
              },
              tx,
            );
            return {
              status: 'skipped_unchanged',
              targetEntityType: 'customer',
              targetEntityId: customerId,
            } satisfies SingleRecordOutcome;
          }

          changed =
            existingCustomer.fullName !== fullName ||
            (existingCustomer.phoneNormalized ?? null) !== phoneNormalized ||
            (existingCustomer.email ?? null) !== email ||
            (existingCustomer.gender ?? null) !== gender ||
            (existingCustomer.birthday ?? null) !== birthday ||
            (existingCustomer.personalDiscountPct ?? null) !== personalDiscountPct ||
            compareDecimalStrings(existingCustomer.loyaltyBonusBalance, loyaltyBonusBalance, 2) !== 0;

          await tx
            .update(customers)
            .set({
              fullName,
              phoneNormalized,
              email,
              gender,
              birthday,
              personalDiscountPct,
              loyaltyBonusBalance,
              lastRawRecordId: raw.id,
              updatedAt: now,
            })
            .where(eq(customers.id, customerId));
        }

        // Detect potential duplicate phone/email WITHOUT auto-merging (BR-062) and WITHOUT logging PII (BR-063)
        if (phoneNormalized) {
          const dupPhone = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(
              and(
                ne(customers.id, customerId),
                eq(customers.phoneNormalized, phoneNormalized),
                isNull(customers.mergedIntoCustomerId),
              ),
            )
            .limit(5);
          if (dupPhone.length > 0) {
            warnings.push({
              code: 'potential_duplicate_phone',
              message:
                'Normalized phone matches another active customer profile; kept separate per BR-062',
              meta: { conflictingCustomerIds: dupPhone.map((r) => r.id) },
            });
          }
        }
        if (email) {
          const dupEmail = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(
              and(
                ne(customers.id, customerId),
                sql`lower(${customers.email}) = lower(${email})`,
                isNull(customers.mergedIntoCustomerId),
              ),
            )
            .limit(5);
          if (dupEmail.length > 0) {
            warnings.push({
              code: 'potential_duplicate_email',
              message: 'Email matches another active customer profile; kept separate per BR-062',
              meta: { conflictingCustomerIds: dupEmail.map((r) => r.id) },
            });
          }
        }

        const status: CloudShopImportProcessingStatus =
          warnings.length > 0 ? 'warning' : changed ? 'processed' : 'skipped_unchanged';

        await this.repo.recordImportResult(
          {
            rawRecordId: raw.id,
            syncRunId: runCtx.resolveSyncRunId(raw),
            targetEntityType: 'customer',
            targetEntityId: customerId,
            processingStatus: status,
            warnings,
          },
          tx,
        );

        return {
          status,
          targetEntityType: 'customer',
          targetEntityId: customerId,
          warnings,
        } satisfies SingleRecordOutcome;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.recordImportResult({
        rawRecordId: raw.id,
        syncRunId: runCtx.resolveSyncRunId(raw),
        targetEntityType: 'customer',
        processingStatus: 'failed',
        errorCode: 'customer_upsert_error',
        errorMessage: msg,
      });
      return { status: 'failed', errorCode: 'customer_upsert_error', errorMessage: msg };
    }
  }

  private async resolveSurvivingCustomerId(tx: DbExecutor, customerId: string): Promise<string> {
    let current = customerId;
    const visited = new Set<string>();
    while (!visited.has(current)) {
      visited.add(current);
      const row = await tx
        .select({ mergedIntoCustomerId: customers.mergedIntoCustomerId })
        .from(customers)
        .where(eq(customers.id, current))
        .limit(1);
      const next = row[0]?.mergedIntoCustomerId ?? null;
      if (!next) return current;
      current = next;
    }
    return current;
  }

  // ---------------------------------------------------------------------------
  // Shared cursor-based batch runner with session advisory lock
  // ---------------------------------------------------------------------------

  private async runStreamLoop(
    streamName: CloudShopNormalizationStreamName,
    entityType: CloudShopRawEntityType,
    options: NormalizeStreamOptions | undefined,
    processor: (
      batch: RawRecordRow[],
      settings: CloudShopNormalizationSettings,
      runCtx: {
        resolveSyncRunId: (r: RawRecordRow) => string;
        forceReprocess: boolean;
        applyOutcome: (outcome: SingleRecordOutcome) => void;
      },
    ) => Promise<void>,
  ): Promise<NormalizationStreamRunResult> {
    const batchSize = Math.max(1, Math.min(1000, options?.batchSize ?? DEFAULT_BATCH_SIZE));
    const maxBatches = Math.max(1, options?.maxBatches ?? 10);
    const reconcileSyncRunId = options?.reconcileSyncRunId ?? null;
    const forceReprocess = options?.forceReprocess === true;

    const lockRes = await this.repo.withNormalizationLock(streamName, async () => {
      const settings = await this.repo.loadNormalizationSettings();
      const prevMeta = await this.repo.getNormalizationCursor(streamName);

      let cursor: NormalizationKeysetCursor | null =
        prevMeta?.lastProcessedReceivedAtIso && prevMeta.lastProcessedRawId
          ? {
              receivedAtIso: prevMeta.lastProcessedReceivedAtIso,
              rawRecordId: prevMeta.lastProcessedRawId,
            }
          : null;

      let scanned = 0;
      let processed = 0;
      let skippedUnchanged = 0;
      let warnings = 0;
      let failed = 0;
      let hasMore = false;

      const applyOutcome = (outcome: SingleRecordOutcome) => {
        if (outcome.status === 'processed') processed += 1;
        else if (outcome.status === 'skipped_unchanged') skippedUnchanged += 1;
        else if (outcome.status === 'warning') warnings += 1;
        else if (outcome.status === 'failed') failed += 1;
      };

      const runCtx = {
        resolveSyncRunId: (r: RawRecordRow) => reconcileSyncRunId ?? r.syncRunId,
        forceReprocess,
        applyOutcome,
      };

      for (let b = 0; b < maxBatches; b += 1) {
        const page = await this.repo.fetchRawRecordsBatch(entityType, cursor, batchSize);
        if (page.records.length === 0) {
          hasMore = false;
          break;
        }

        scanned += page.records.length;
        await processor(page.records, settings, runCtx);

        const lastRecord = page.records[page.records.length - 1]!;
        cursor = {
          receivedAtIso: lastRecord.receivedAtIso ?? lastRecord.receivedAt.toISOString(),
          rawRecordId: lastRecord.id,
        };
        hasMore = page.hasMore;

        await this.repo.saveNormalizationCursor(
          streamName,
          {
            normalizerVersion: CLOUDSHOP_NORMALIZER_VERSION,
            lastProcessedReceivedAtIso: cursor.receivedAtIso,
            lastProcessedRawId: cursor.rawRecordId,
            lastRunAtIso: this.now().toISOString(),
            lastReconcileSyncRunId: reconcileSyncRunId ?? prevMeta?.lastReconcileSyncRunId ?? null,
            totalProcessed: (prevMeta?.totalProcessed ?? 0) + processed,
            totalSkipped: (prevMeta?.totalSkipped ?? 0) + skippedUnchanged,
            totalWarnings: (prevMeta?.totalWarnings ?? 0) + warnings,
            totalFailed: (prevMeta?.totalFailed ?? 0) + failed,
          },
          this.now(),
        );

        if (!hasMore) break;
      }

      logger.info('Completed CloudShop master data normalization stream run', {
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
      } satisfies NormalizationStreamRunResult;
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
}
