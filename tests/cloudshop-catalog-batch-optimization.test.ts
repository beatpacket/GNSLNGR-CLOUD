import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import dotenv from 'dotenv';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../backend/src/db/schema/index.ts';
import type { AppDatabase } from '../backend/src/infrastructure/database/pool.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';
import { computePayloadHash } from '../backend/src/integrations/cloudshop/canonical-json.ts';
import { CloudShopCatalogNormalizerService } from '../backend/src/integrations/cloudshop/catalog-normalizer.service.ts';
import { CloudShopNormalizationRepository } from '../backend/src/repositories/cloudshop-normalization.repository.ts';

dotenv.config();

class TestRollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_TEST_TRANSACTION');
  }
}

let testPool: Pool | null = null;
let testDb: AppDatabase | null = null;

function requirePool(): Pool {
  assert.ok(testPool, 'Test PostgreSQL pool not initialized');
  return testPool;
}

function requireDb(): AppDatabase {
  assert.ok(testDb, 'Test Drizzle DB not initialized');
  return testDb;
}

const TEST_EPOCH_CURSOR = '2098-12-31T00:00:00.000Z';
const TEST_BASE_TS_MS = Date.parse('2099-01-01T00:00:00.000Z');
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

async function withIsolatedRolledBackDb(
  fn: (ctx: {
    txDb: AppDatabase;
    repo: CloudShopNormalizationRepository;
    syncRunId: string;
    prefix: string;
  }) => Promise<void>,
): Promise<void> {
  const db = requireDb();
  const pool = requirePool();
  const prefix = `opt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  try {
    await db.transaction(async (tx) => {
      const txDb = tx as unknown as AppDatabase;
      const repo = new CloudShopNormalizationRepository({ database: txDb, pgPool: pool });

      // Position normalization cursors at year 2098 so tests strictly read ONLY freshly seeded 2099 rows
      // without ever modifying or scanning pre-existing committed records in the database.
      const streams = [
        'normalize_categories',
        'normalize_products',
        'normalize_products_deleted',
        'normalize_customers',
      ] as const;

      for (const streamName of streams) {
        await repo.saveNormalizationCursor(streamName, {
          normalizerVersion: '1.4.0',
          lastProcessedReceivedAtIso: TEST_EPOCH_CURSOR,
          lastProcessedRawId: ZERO_UUID,
          lastRunAtIso: TEST_EPOCH_CURSOR,
          totalProcessed: 0,
          totalSkipped: 0,
          totalWarnings: 0,
          totalFailed: 0,
        });
      }

      await txDb
        .update(schema.systemSettings)
        .set({ value: [`${prefix}_sys_anon`] })
        .where(eq(schema.systemSettings.key, 'cloudshop_system_customer_ids'));

      const runRes = await txDb.execute<{ id: string }>(sql`
        INSERT INTO sync_runs (integration, sync_type, status, records_fetched, records_upserted, records_failed)
        VALUES ('cloudshop', 'initial_catalog', 'completed', 0, 0, 0)
        RETURNING id
      `);
      const syncRunId = runRes.rows[0]!.id;

      await fn({ txDb, repo, syncRunId, prefix });
      throw new TestRollbackSentinel();
    });
  } catch (err) {
    if (err instanceof TestRollbackSentinel) return;
    throw err;
  }
}

async function seedRaw(
  txDb: AppDatabase,
  input: {
    syncRunId: string;
    entityType: string;
    externalId: string;
    rawPayload: Record<string, unknown>;
    offsetMs: number;
    externalUpdatedAt?: Date | null;
  },
): Promise<string> {
  const payloadHash = computePayloadHash(input.rawPayload);
  const receivedAt = new Date(TEST_BASE_TS_MS + input.offsetMs);
  const res = await txDb.execute<{ id: string }>(sql`
    INSERT INTO cloudshop_raw_records (
      source, entity_type, external_id, payload_hash, raw_payload, external_updated_at, sync_run_id, received_at
    ) VALUES (
      'cloudshop',
      ${input.entityType},
      ${input.externalId},
      ${payloadHash},
      ${JSON.stringify(input.rawPayload)}::jsonb,
      ${input.externalUpdatedAt ?? null},
      ${input.syncRunId},
      ${receivedAt}
    )
    RETURNING id
  `);
  return res.rows[0]!.id;
}

describe('CloudShop Catalog Normalizer Batch Optimization (Rolled-Back Isolation)', () => {
  before(async () => {
    const expectedDbName = process.env['STAGE1_TEST_DB_NAME']?.trim();
    assert.ok(
      expectedDbName,
      'STAGE1_TEST_DB_NAME env variable must be set to prevent accidental execution on a non-test database',
    );

    const host = process.env['SQL_HOST'] ?? '127.0.0.1';
    const rawPort = process.env['SQL_PORT'];
    const port = rawPort ? Number.parseInt(rawPort, 10) : undefined;
    const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'] || 'postgres';
    const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'] || '';
    const database = process.env['SQL_DB_NAME'] ?? expectedDbName;

    testPool = new Pool({
      host,
      ...(port && Number.isFinite(port) ? { port } : {}),
      user,
      password,
      database,
      ssl: buildPostgresSslOption({
        mode: parsePostgresSslMode(process.env['SQL_SSL_MODE']),
        caCert: process.env['SQL_SSL_CA_CERT'] || undefined,
        caFile: process.env['SQL_SSL_CA_FILE'] || undefined,
        allowSelfSigned: process.env['SQL_SSL_ALLOW_SELF_SIGNED'] === 'true',
      }),
      max: 6,
    });

    const dbCheck = await testPool.query<{ db_name: string }>(
      'SELECT current_database() AS db_name',
    );
    assert.equal(dbCheck.rows[0]?.db_name, expectedDbName);
    testDb = drizzle(testPool, { schema });
  });

  after(async () => {
    if (testPool) {
      await testPool.end();
      testPool = null;
      testDb = null;
    }
  });

  test('Batch categories: child-before-parent, cycle detection, missing parent, invalid isolation, and idempotent re-run', async () => {
    await withIsolatedRolledBackDb(async ({ txDb, repo, syncRunId, prefix }) => {
      const catChild = `${prefix}_cat_child`;
      const catParent = `${prefix}_cat_parent`;
      const catSelf = `${prefix}_cat_self`;
      const catCycA = `${prefix}_cat_cyc_a`;
      const catCycB = `${prefix}_cat_cyc_b`;
      const catOrphan = `${prefix}_cat_orphan`;
      const catInvalid = `${prefix}_cat_invalid`;

      // Child appears BEFORE parent in batch
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catChild,
        rawPayload: { name: 'Пистолеты', parent_id: catParent },
        offsetMs: 100,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catParent,
        rawPayload: { name: 'Страйкбол', parent_id: null },
        offsetMs: 200,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catSelf,
        rawPayload: { name: 'Самоцикл', parent_id: catSelf },
        offsetMs: 300,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catCycA,
        rawPayload: { name: 'Цикл A', parent_id: catCycB },
        offsetMs: 400,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catCycB,
        rawPayload: { name: 'Цикл B', parent_id: catCycA },
        offsetMs: 500,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catOrphan,
        rawPayload: { name: 'Без родителя', parent_id: `${prefix}_missing` },
        offsetMs: 600,
      });
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catInvalid,
        rawPayload: { name: '   ' },
        offsetMs: 700,
      });

      const normalizer = new CloudShopCatalogNormalizerService({ repository: repo });
      const res1 = await normalizer.normalizeCategories({ batchSize: 50, maxBatches: 1 });

      assert.equal(res1.scanned, 7);
      assert.equal(res1.processed, 3); // child, parent, cycA (linked to cycB first)
      assert.equal(res1.warnings, 3); // self-cycle, cycB (breaks A->B->A cycle), orphan
      assert.equal(res1.failed, 1); // invalid empty name

      const savedCats = await txDb
        .select()
        .from(schema.categories)
        .where(
          inArray(schema.categories.externalId, [
            catChild,
            catParent,
            catSelf,
            catCycA,
            catCycB,
            catOrphan,
          ]),
        );
      const byExt = new Map(savedCats.map((c) => [c.externalId!, c]));

      assert.equal(byExt.get(catChild)!.parentId, byExt.get(catParent)!.id);
      assert.equal(byExt.get(catParent)!.parentId, null);
      assert.equal(byExt.get(catSelf)!.parentId, null);
      assert.equal(byExt.get(catCycA)!.parentId, byExt.get(catCycB)!.id);
      assert.equal(byExt.get(catCycB)!.parentId, null);
      assert.equal(byExt.get(catOrphan)!.parentId, null);

      // Re-run from epoch cursor: valid non-warning categories should be skipped_unchanged
      await repo.saveNormalizationCursor('normalize_categories', {
        normalizerVersion: '1.4.0',
        lastProcessedReceivedAtIso: TEST_EPOCH_CURSOR,
        lastProcessedRawId: ZERO_UUID,
        lastRunAtIso: TEST_EPOCH_CURSOR,
      });
      const res2 = await normalizer.normalizeCategories({ batchSize: 50, maxBatches: 1 });
      assert.equal(res2.scanned, 7);
      assert.equal(res2.processed, 0);
      assert.equal(res2.skippedUnchanged, 3);
      assert.equal(res2.warnings, 3);
      assert.equal(res2.failed, 1);
    });
  });

  test('Batch products: tags, barcodes, images, price history, intra-batch duplicate SKU/barcode, error isolation, stale protection, and ERP tag preservation', async () => {
    await withIsolatedRolledBackDb(async ({ txDb, repo, syncRunId, prefix }) => {
      const catExt = `${prefix}_cat_main`;
      await seedRaw(txDb, {
        syncRunId,
        entityType: 'category',
        externalId: catExt,
        rawPayload: { name: 'Приводы' },
        offsetMs: 50,
      });

      const normalizer = new CloudShopCatalogNormalizerService({ repository: repo });
      await normalizer.normalizeCategories({ batchSize: 50, maxBatches: 1 });

      const sharedSku = `${prefix}_SKU_DUP`;
      const sharedBarcode = `${prefix}_BC_DUP`;
      const tag1 = `${prefix}_TagAlpha`;
      const tag2 = `${prefix}_TagBeta`;

      const p1RawId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: `${prefix}_p1`,
        rawPayload: {
          options: { name: 'Товар 1', description: 'Описание 1', uuid: `${prefix}_u1` },
          category_id: catExt,
          sku: sharedSku,
          barcode: sharedBarcode,
          price: 1500,
          discount: 100,
          unit: 'шт',
          tags: [tag1, tag2, tag1.toLowerCase()],
          img: ['https://example.com/p1_a.jpg', 'https://example.com/p1_b.jpg'],
        },
        externalUpdatedAt: new Date('2026-06-01T10:00:00Z'),
        offsetMs: 100,
      });

      // Product 2 shares SAME SKU & barcode as Product 1 -> MUST emit duplicate_sku & duplicate_barcode warnings referencing p1
      const p2RawId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: `${prefix}_p2`,
        rawPayload: {
          options: { name: 'Товар 2' },
          category_id: `${prefix}_missing_cat`,
          sku: sharedSku.toLowerCase(),
          barcode: sharedBarcode,
          price: 0,
          tags: [tag1.toUpperCase()],
        },
        externalUpdatedAt: new Date('2026-06-01T11:00:00Z'),
        offsetMs: 200,
      });

      // Invalid records in the SAME batch MUST fail cleanly without affecting p1/p2
      const pInvalidNameId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: `${prefix}_p_bad_name`,
        rawPayload: { options: { name: '' }, price: 100 },
        offsetMs: 300,
      });
      const pNegPriceId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: `${prefix}_p_neg_price`,
        rawPayload: { options: { name: 'Негативный' }, price: -50 },
        offsetMs: 400,
      });

      // Second version of p1 in the SAME batch (older timestamp -> must be rejected as stale_raw_version!)
      const p1StaleRawId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: `${prefix}_p1`,
        rawPayload: {
          options: { name: 'Устаревшее имя' },
          price: 999,
        },
        externalUpdatedAt: new Date('2025-01-01T00:00:00Z'),
        offsetMs: 500,
      });

      const res1 = await normalizer.normalizeProducts({ batchSize: 50, maxBatches: 1 });
      assert.equal(res1.scanned, 5);
      assert.equal(res1.processed, 1); // p1
      assert.equal(res1.warnings, 1); // p2 (category_not_found, zero_retail_price, duplicate_sku, duplicate_barcode)
      assert.equal(res1.skippedUnchanged, 1); // p1StaleRawId
      assert.equal(res1.failed, 2); // bad_name + neg_price

      // Verify p1 entity & dependent tables
      const p1Link = await txDb
        .select()
        .from(schema.productExternalLinks)
        .where(
          and(
            eq(schema.productExternalLinks.source, 'cloudshop'),
            eq(schema.productExternalLinks.externalId, `${prefix}_p1`),
          ),
        );
      assert.equal(p1Link.length, 1);
      const p1Id = p1Link[0]!.productId;

      const p1Row = (
        await txDb.select().from(schema.products).where(eq(schema.products.id, p1Id))
      )[0]!;
      assert.equal(p1Row.name, 'Товар 1'); // stale update did NOT overwrite!
      assert.equal(p1Row.retailPrice, '1500.00');
      assert.equal(p1Row.retailDiscount, '100.00');

      const p1Images = await txDb
        .select()
        .from(schema.productImages)
        .where(eq(schema.productImages.productId, p1Id));
      assert.equal(p1Images.length, 2);
      assert.ok(p1Images.every((img) => img.mirrorStatus === 'pending' && img.mediaFileId === null));

      const p1Prices = await txDb
        .select()
        .from(schema.productPriceHistory)
        .where(eq(schema.productPriceHistory.productId, p1Id));
      assert.equal(p1Prices.length, 1);
      assert.equal(p1Prices[0]!.price, '1500.00');

      // Verify p2 warnings include duplicate_sku, duplicate_barcode (referencing p1Id), category_not_found, zero_retail_price
      const p2ImportRes = await repo.getLatestImportResult(p2RawId);
      assert.equal(p2ImportRes?.processingStatus, 'warning');
      const warnCodes = ((p2ImportRes?.warnings as Array<{ code: string; meta?: Record<string, unknown> }>) ?? []).map(
        (w) => w.code,
      );
      assert.ok(warnCodes.includes('category_not_found'));
      assert.ok(warnCodes.includes('zero_retail_price'));
      assert.ok(warnCodes.includes('duplicate_sku'));
      assert.ok(warnCodes.includes('duplicate_barcode'));

      const dupBarcodeWarn = (
        p2ImportRes?.warnings as Array<{ code: string; meta?: { conflictingProductIds?: string[] } }>
      ).find((w) => w.code === 'duplicate_barcode');
      assert.deepEqual(dupBarcodeWarn?.meta?.conflictingProductIds, [p1Id]);

      // Verify invalid records recorded exact error codes
      assert.equal((await repo.getLatestImportResult(pInvalidNameId))?.errorCode, 'missing_product_name');
      assert.equal((await repo.getLatestImportResult(pNegPriceId))?.errorCode, 'negative_price');
      assert.equal((await repo.getLatestImportResult(p1StaleRawId))?.processingStatus, 'skipped_unchanged');

      // Attach an ERP-managed tag to p1, then feed a newer CloudShop update with different tags -> ERP tag MUST survive!
      const erpTag = (
        await txDb
          .insert(schema.productTags)
          .values({ name: `${prefix}_ErpOnlyTag`, source: 'erp' })
          .returning({ id: schema.productTags.id })
      )[0]!;
      await txDb.insert(schema.productTagLinks).values({ productId: p1Id, tagId: erpTag.id });

      await seedRaw(txDb, {
        syncRunId,
        entityType: 'product',
        externalId: `${prefix}_p1`,
        rawPayload: {
          options: { name: 'Товар 1 Обновлённый' },
          price: 1500, // unchanged price -> must NOT append duplicate price history!
          tags: [tag2],
        },
        externalUpdatedAt: new Date('2026-06-02T10:00:00Z'),
        offsetMs: 600,
      });

      const resUpdate = await normalizer.normalizeProducts({ batchSize: 50, maxBatches: 1 });
      assert.equal(resUpdate.scanned, 1);
      // p1 still shares SKU & barcode with p2 -> warning status per BR-007/BR-008
      assert.equal(resUpdate.warnings, 1);
      assert.equal(resUpdate.failed, 0);

      const p1UpdatedRow = (
        await txDb.select().from(schema.products).where(eq(schema.products.id, p1Id))
      )[0]!;
      assert.equal(p1UpdatedRow.name, 'Товар 1 Обновлённый');

      const p1PricesAfter = await txDb
        .select()
        .from(schema.productPriceHistory)
        .where(eq(schema.productPriceHistory.productId, p1Id));
      assert.equal(p1PricesAfter.length, 1);

      const p1TagsAfter = await txDb
        .select({ source: schema.productTags.source, name: schema.productTags.name })
        .from(schema.productTagLinks)
        .innerJoin(schema.productTags, eq(schema.productTagLinks.tagId, schema.productTags.id))
        .where(eq(schema.productTagLinks.productId, p1Id));
      assert.equal(p1TagsAfter.length, 2);
      assert.ok(p1TagsAfter.some((t) => t.source === 'erp' && t.name === `${prefix}_ErpOnlyTag`));
      assert.ok(p1TagsAfter.some((t) => t.source === 'cloudshop' && t.name === tag2));

      // Verify p1RawId itself is NOT corrupted
      assert.ok(p1RawId);
    });
  });

  test('Batch customers: system skip, invalid isolation, duplicate phone/email warnings without auto-merge or PII leak, and idempotent re-run', async () => {
    await withIsolatedRolledBackDb(async ({ txDb, repo, syncRunId, prefix }) => {
      const sharedPhone = '+7 (999) 123-45-67';
      const sharedEmail = `${prefix}.dup@example.com`;
      const sharedOwnerUuid = `${prefix}_repeated_owner_uuid`;

      const sysRawId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'customer',
        externalId: `${prefix}_sys_anon`,
        rawPayload: { name: 'Розничный покупатель' },
        offsetMs: 100,
      });
      const badRawId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'customer',
        externalId: `${prefix}_c_bad`,
        rawPayload: { name: '  ' },
        offsetMs: 200,
      });
      const c1RawId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'customer',
        externalId: `${prefix}_c1`,
        rawPayload: {
          name: 'Иван Петров',
          uuid: sharedOwnerUuid,
          billing: { phone: [sharedPhone] },
          emails: [sharedEmail.toUpperCase()],
          discount: 5,
          loyalty: { bonus_balance: 250.5 },
        },
        offsetMs: 300,
      });
      const c2RawId = await seedRaw(txDb, {
        syncRunId,
        entityType: 'customer',
        externalId: `${prefix}_c2`,
        rawPayload: {
          name: 'Петр Иванов',
          uuid: sharedOwnerUuid, // repeated owner UUID must NOT collide or merge!
          phone: '8-999-123-45-67', // normalizes to same +79991234567
          email: sharedEmail,
        },
        offsetMs: 400,
      });

      const normalizer = new CloudShopCatalogNormalizerService({ repository: repo });
      const res1 = await normalizer.normalizeCustomers({ batchSize: 50, maxBatches: 1 });

      assert.equal(res1.scanned, 4);
      assert.equal(res1.skippedUnchanged, 1); // system anonymous customer
      assert.equal(res1.failed, 1); // empty name
      assert.equal(res1.processed, 1); // c1
      assert.equal(res1.warnings, 1); // c2 (duplicate phone + email)

      const links = await txDb
        .select()
        .from(schema.customerExternalLinks)
        .where(
          and(
            eq(schema.customerExternalLinks.source, 'cloudshop'),
            inArray(schema.customerExternalLinks.externalId, [`${prefix}_c1`, `${prefix}_c2`]),
          ),
        );
      assert.equal(links.length, 2);
      const c1Id = links.find((l) => l.externalId === `${prefix}_c1`)!.customerId;
      const c2Id = links.find((l) => l.externalId === `${prefix}_c2`)!.customerId;
      assert.notEqual(c1Id, c2Id); // MUST NOT auto-merge (BR-062)

      const c2Result = await repo.getLatestImportResult(c2RawId);
      assert.equal(c2Result?.processingStatus, 'warning');
      const serializedWarnings = JSON.stringify(c2Result?.warnings ?? []);
      // BR-063: zero PII in warning payload
      assert.ok(!serializedWarnings.includes('9991234567'));
      assert.ok(!serializedWarnings.includes(sharedEmail));
      assert.ok(serializedWarnings.includes('potential_duplicate_phone'));
      assert.ok(serializedWarnings.includes('potential_duplicate_email'));
      assert.ok(serializedWarnings.includes(c1Id));

      assert.equal((await repo.getLatestImportResult(sysRawId))?.processingStatus, 'skipped_unchanged');
      assert.equal((await repo.getLatestImportResult(badRawId))?.errorCode, 'missing_customer_name');
      assert.equal((await repo.getLatestImportResult(c1RawId))?.processingStatus, 'processed');

      // Re-run from epoch cursor -> c1 & c2 unchanged fast-skip path
      await repo.saveNormalizationCursor('normalize_customers', {
        normalizerVersion: '1.4.0',
        lastProcessedReceivedAtIso: TEST_EPOCH_CURSOR,
        lastProcessedRawId: ZERO_UUID,
        lastRunAtIso: TEST_EPOCH_CURSOR,
      });
      const res2 = await normalizer.normalizeCustomers({ batchSize: 50, maxBatches: 1 });
      assert.equal(res2.scanned, 4);
      assert.equal(res2.processed, 0);
      assert.equal(res2.skippedUnchanged, 3); // sys_anon + c1 + c2 unchanged
      assert.equal(res2.failed, 1);
    });
  });

  test('Batch products scales in O(1) SQL roundtrips per batch instead of O(N) per record', async () => {
    await withIsolatedRolledBackDb(async ({ txDb, repo, syncRunId, prefix }) => {
      const batchCount = 25;
      for (let i = 0; i < batchCount; i += 1) {
        await seedRaw(txDb, {
          syncRunId,
          entityType: 'product',
          externalId: `${prefix}_perf_${i}`,
          rawPayload: {
            options: { name: `Товар перф ${i}` },
            sku: `${prefix}_PSKU_${i}`,
            barcode: `${prefix}_PBC_${i}`,
            price: 100 + i,
            tags: [`${prefix}_PerfTagA`, `${prefix}_PerfTagB`],
            img: [`https://example.com/${prefix}_${i}.jpg`],
          },
          offsetMs: 100 + i * 10,
        });
      }

      // Count underlying SQL statements executed on txDb during normalizeProducts
      let queryCount = 0;
      const originalExecute = txDb.execute.bind(txDb);
      const txSession = (txDb as unknown as { session?: { prepareQuery?: (...args: unknown[]) => unknown } }).session;
      const originalPrepare = txSession?.prepareQuery?.bind(txSession);
      if (txSession && originalPrepare) {
        txSession.prepareQuery = (...args: unknown[]) => {
          queryCount += 1;
          return originalPrepare(...args);
        };
      }
      assert.ok(originalExecute);

      const normalizer = new CloudShopCatalogNormalizerService({ repository: repo });
      const res = await normalizer.normalizeProducts({ batchSize: 50, maxBatches: 1 });

      assert.equal(res.scanned, batchCount);
      assert.equal(res.processed, batchCount);
      assert.equal(res.failed, 0);

      // Previously 25 products took ~425 SQL statements; batched should be ~22 statements total
      // (including settings, cursor, fetchRaw, preload, bulk inserts, saveCursor).
      assert.ok(
        queryCount > 0 && queryCount <= 35,
        `Expected O(1) batched SQL queries (<= 35) for ${batchCount} products, got ${queryCount}`,
      );
    });
  });

  test('Keyset pagination preserves PostgreSQL microsecond precision across multi-batch runs', async () => {
    await withIsolatedRolledBackDb(async ({ txDb, repo, syncRunId, prefix }) => {
      // Seed 5 products with the EXACT same PostgreSQL microsecond timestamp (.123456Z)
      for (let i = 0; i < 5; i += 1) {
        const payload = { options: { name: `Micro ${i}` }, price: 50 + i };
        const hash = computePayloadHash(payload);
        await txDb.execute(sql`
          INSERT INTO cloudshop_raw_records (
            source, entity_type, external_id, payload_hash, raw_payload, sync_run_id, received_at
          ) VALUES (
            'cloudshop',
            'product',
            ${`${prefix}_us_${i}`},
            ${hash},
            ${JSON.stringify(payload)}::jsonb,
            ${syncRunId},
            '2099-01-01T00:00:01.123456Z'::timestamptz
          )
        `);
      }

      const normalizer = new CloudShopCatalogNormalizerService({ repository: repo });

      // Page 1: batchSize=2, maxBatches=1 -> scans 2, hasMore=true, saves microsecond cursor
      const p1 = await normalizer.normalizeProducts({ batchSize: 2, maxBatches: 1 });
      assert.equal(p1.scanned, 2);
      assert.equal(p1.processed, 2);
      assert.equal(p1.hasMore, true);
      assert.ok(p1.cursor?.receivedAtIso.includes('.123456Z'));

      // Page 2: batchSize=2, maxBatches=1 -> MUST advance to next 2 (NOT re-scan page 1!)
      const p2 = await normalizer.normalizeProducts({ batchSize: 2, maxBatches: 1 });
      assert.equal(p2.scanned, 2);
      assert.equal(p2.processed, 2);
      assert.equal(p2.hasMore, true);

      // Page 3: batchSize=2, maxBatches=1 -> scans final 1, hasMore=false
      const p3 = await normalizer.normalizeProducts({ batchSize: 2, maxBatches: 1 });
      assert.equal(p3.scanned, 1);
      assert.equal(p3.processed, 1);
      assert.equal(p3.hasMore, false);

      // Page 4: no more rows
      const p4 = await normalizer.normalizeProducts({ batchSize: 2, maxBatches: 1 });
      assert.equal(p4.scanned, 0);
      assert.equal(p4.hasMore, false);
    });
  });
});
