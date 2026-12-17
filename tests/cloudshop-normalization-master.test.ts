import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../backend/src/db/schema/index.ts';
import { ensureSystemRbacAndSettings } from '../backend/src/db/seed-rbac.ts';
import {
  buildPostgresSslOption,
  parsePostgresSslMode,
} from '../backend/src/infrastructure/database/ssl.ts';
import { computePayloadHash } from '../backend/src/integrations/cloudshop/canonical-json.ts';
import { CloudShopCatalogNormalizerService } from '../backend/src/integrations/cloudshop/catalog-normalizer.service.ts';
import {
  computeStockMovementFingerprint,
  matchInventoryMovementsToSaleLines,
  normalizePhone,
  normalizeProductUnit,
  parsePaymentMethodSummary,
  toMoneyString,
  toQtyString,
} from '../backend/src/integrations/cloudshop/normalization.parsers.ts';
import { CloudShopNormalizationRepository } from '../backend/src/repositories/cloudshop-normalization.repository.ts';

dotenv.config();

const TEST_CUSTOMER_PHONE = '+7 (916) 555-44-33';
const TEST_CUSTOMER_EMAIL = 'private.buyer@example.org';

let testPool: Pool | null = null;
let testDb: ReturnType<typeof drizzle<typeof schema>> | null = null;
let normRepo: CloudShopNormalizationRepository | null = null;

function requirePool(): Pool {
  assert.ok(testPool, 'Test PostgreSQL pool not initialized');
  return testPool;
}

function requireDb(): ReturnType<typeof drizzle<typeof schema>> {
  assert.ok(testDb, 'Test Drizzle DB not initialized');
  return testDb;
}

function requireRepo(): CloudShopNormalizationRepository {
  assert.ok(normRepo, 'CloudShopNormalizationRepository not initialized');
  return normRepo;
}

async function cleanBlock1Data(): Promise<void> {
  const pool = requirePool();
  await pool.query(`DELETE FROM cloudshop_import_results`);
  await pool.query(`DELETE FROM product_price_history`);
  await pool.query(`DELETE FROM product_images`);
  await pool.query(`DELETE FROM product_tag_links`);
  await pool.query(`DELETE FROM product_tags`);
  await pool.query(`DELETE FROM product_barcodes`);
  await pool.query(`DELETE FROM product_external_links`);
  await pool.query(`DELETE FROM products`);
  await pool.query(`DELETE FROM categories`);
  await pool.query(`DELETE FROM warehouses`);
  await pool.query(`DELETE FROM customer_external_links`);
  await pool.query(`DELETE FROM customers`);
  await pool.query(`DELETE FROM cloudshop_raw_records`);
  await pool.query(`DELETE FROM sync_cursors WHERE integration = 'cloudshop'`);
  await pool.query(`DELETE FROM sync_runs WHERE integration = 'cloudshop'`);
}

async function seedRawRecord(input: {
  syncRunId: string;
  entityType: string;
  externalId: string;
  rawPayload: Record<string, unknown>;
  externalUpdatedAt?: Date | null;
  receivedAt?: Date;
}): Promise<string> {
  const pool = requirePool();
  const payloadHash = computePayloadHash(input.rawPayload);
  const res = await pool.query<{ id: string }>(
    `INSERT INTO cloudshop_raw_records (
      source, entity_type, external_id, payload_hash, raw_payload, external_updated_at, sync_run_id, received_at
    ) VALUES ('cloudshop', $1, $2, $3, $4::jsonb, $5, $6, $7)
    RETURNING id`,
    [
      input.entityType,
      input.externalId,
      payloadHash,
      JSON.stringify(input.rawPayload),
      input.externalUpdatedAt ?? null,
      input.syncRunId,
      input.receivedAt ?? new Date(),
    ],
  );
  return res.rows[0]!.id;
}

async function createSeedSyncRun(syncType = 'initial_catalog'): Promise<string> {
  const pool = requirePool();
  const res = await pool.query<{ id: string }>(
    `INSERT INTO sync_runs (integration, sync_type, status) VALUES ('cloudshop', $1, 'completed') RETURNING id`,
    [syncType],
  );
  return res.rows[0]!.id;
}

describe('Task 1.4 Block 1 — Normalization Parsers (Unit)', () => {
  test('1. Exact decimal/money/qty parsers, unit normalization, phone normalization, fingerprint, payment map, and cost matcher', () => {
    assert.equal(toMoneyString(1250.5), '1250.50');
    assert.equal(toMoneyString('227.835'), '227.84');
    assert.equal(toMoneyString(-10), '-10.00');
    assert.equal(toQtyString('-1'), '-1.000');
    assert.equal(toQtyString(142.615), '142.615');

    assert.equal(normalizeProductUnit('шт'), 'pcs');
    assert.equal(normalizeProductUnit('ШТ'), 'pcs');
    assert.equal(normalizeProductUnit(''), 'pcs');
    assert.equal(normalizeProductUnit('кг'), 'кг');

    assert.equal(normalizePhone('8 (916) 555-44-33'), '+79165554433');
    assert.equal(normalizePhone('+7 916 555 44 33'), '+79165554433');

    const fp1 = computeStockMovementFingerprint({
      docType: 'sale',
      externalDocId: 'sale_1',
      lineIndex: 0,
      externalProductId: 'prod_1',
      qtyDelta: '-1',
    });
    const fp2 = computeStockMovementFingerprint({
      docType: 'sale',
      externalDocId: 'sale_1',
      lineIndex: 0,
      externalProductId: 'prod_1',
      qtyDelta: '-1.000',
    });
    assert.equal(fp1, fp2);
    assert.equal(fp1.length, 64);

    // Payment method mapping without guessing unmapped non-cash accounts
    const unmapped = parsePaymentMethodSummary(
      [{ cash: false, _store: 'acc_sber' }],
      {},
    );
    assert.equal(unmapped.summary, 'unknown');
    assert.equal(unmapped.warnings[0]?.code, 'unmapped_payment_account');

    const mappedMixed = parsePaymentMethodSummary(
      [
        { cash: true, _store: 'store_main' },
        { cash: false, _store: 'acc_sber' },
      ],
      { acc_sber: 'card' },
    );
    assert.equal(mappedMixed.summary, 'mixed');
    assert.equal(mappedMixed.warnings.length, 0);

    // Cost matching: unambiguous 1:1 vs ambiguous multi-line with diverging cost
    const ambiguous = matchInventoryMovementsToSaleLines(
      [
        { lineIndex: 0, absQty: '1.000', unitPrice: '500.00' },
        { lineIndex: 1, absQty: '1.000', unitPrice: '500.00' },
      ],
      [
        { qty: -1, price: 500, cost: 200 },
        { qty: -1, price: 500, cost: 350 },
      ],
    );
    assert.equal(ambiguous.get(0)?.unitCost, '200.00'); // exact positional 1:1 fast path
    assert.equal(ambiguous.get(1)?.unitCost, '350.00');

    const partialAmbiguous = matchInventoryMovementsToSaleLines(
      [
        { lineIndex: 0, absQty: '1.000', unitPrice: '500.00' },
        { lineIndex: 1, absQty: '1.000', unitPrice: '500.00' },
      ],
      [{ qty: -1, price: 500, cost: 200 }],
    );
    assert.equal(partialAmbiguous.get(0)?.unitCost, null);
    assert.equal(partialAmbiguous.get(0)?.costSource, 'unknown');
    assert.equal(partialAmbiguous.get(0)?.warnings[0]?.code, 'ambiguous_inventory_movement_cost');
  });

  test('Regression: parsePaymentMethodSummary extracts payment account from _store -> legacy_order._store -> legacy_order.store on real CloudShop orders[]', () => {
    const realCashOrder = {
      id: '6b23c8dc0c549b566c3ffba1',
      number: 36549,
      type: 'debit',
      status: true,
      sum: '255870.00',
      date: '2026-12-17T11:32:07+00:00',
      cash: true,
      legacy_order: {
        _store: '5d29ab510bd70c0fae06f8eb',
        store: '5d29ab510bd70c0fae06f8eb',
        cash: true,
        type: 'debit',
        meta: null,
      },
    };

    const realNonCashSbpOrder = {
      id: '6b23c2b908c9e6484f0309ef',
      number: 36547,
      type: 'debit',
      status: true,
      sum: '4190.00',
      date: '2026-12-17T11:08:37+00:00',
      cash: false,
      legacy_order: {
        _store: '5d29ab510bd70c0fae06f8ee',
        store: '5d29ab510bd70c0fae06f8ee',
        cash: false,
        type: 'debit',
        meta: {
          transactionKey: '1797505717571',
          paymentMethod: 'sberbank',
          result: { operation_type: 'payment', status: true },
        },
      },
    };

    const realNonCashCardOrder = {
      id: '6b23c2b908c9e6484f0309f0',
      number: 36548,
      type: 'debit',
      status: true,
      sum: '2500.00',
      date: '2026-12-17T11:10:00+00:00',
      cash: false,
      legacy_order: {
        _store: '5d29ab510bd70c0fae06f8ee',
        store: '5d29ab510bd70c0fae06f8ee',
        cash: false,
        type: 'debit',
        meta: null,
      },
    };

    // 1. Real cash: true order (physical shop) resolves to 'cash' without warnings
    const cashRes = parsePaymentMethodSummary([realCashOrder], {});
    assert.equal(cashRes.summary, 'cash');
    assert.equal(cashRes.warnings.length, 0);

    // 2a. Approved rule: active 5d29ab510bd70c0fae06f8ee order with meta.paymentMethod="sberbank" -> 'sbp' (overrides general 'card' map)
    const mappedSbp = parsePaymentMethodSummary([realNonCashSbpOrder], {
      '5d29ab510bd70c0fae06f8ee': 'card',
    });
    assert.equal(mappedSbp.summary, 'sbp');
    assert.equal(mappedSbp.warnings.length, 0);

    // 2b. Real cash: false order without sberbank meta resolves cleanly to mapped 'card'
    const mappedNonCash = parsePaymentMethodSummary([realNonCashCardOrder], {
      '5d29ab510bd70c0fae06f8ee': 'card',
    });
    assert.equal(mappedNonCash.summary, 'card');
    assert.equal(mappedNonCash.warnings.length, 0);

    // 3. Real cash: false order without sberbank and with empty map reports unmapped_payment_account (not ambiguous)
    const unmappedNonCash = parsePaymentMethodSummary([realNonCashCardOrder], {});
    assert.equal(unmappedNonCash.summary, 'unknown');
    assert.equal(unmappedNonCash.warnings.length, 1);
    assert.equal(unmappedNonCash.warnings[0]?.code, 'unmapped_payment_account');
    assert.deepEqual(unmappedNonCash.warnings[0]?.meta, {
      unmappedStoreIds: ['5d29ab510bd70c0fae06f8ee'],
    });

    // 4. Real mixed sale (cash + mapped non-cash via legacy_order._store) resolves to 'mixed'
    const mixedRes = parsePaymentMethodSummary([realCashOrder, realNonCashCardOrder], {
      '5d29ab510bd70c0fae06f8ee': 'card',
    });
    assert.equal(mixedRes.summary, 'mixed');
    assert.equal(mixedRes.warnings.length, 0);

    // 5. Fallback priority: rawOrder._store > legacy_order._store > legacy_order.store
    const priorityTopWins = parsePaymentMethodSummary(
      [
        {
          cash: false,
          _store: 'acc_top',
          legacy_order: { _store: 'acc_legacy_underscore', store: 'acc_legacy_plain' },
        },
      ],
      { acc_top: 'sbp', acc_legacy_underscore: 'card', acc_legacy_plain: 'cash' },
    );
    assert.equal(priorityTopWins.summary, 'sbp');

    const priorityLegacyUnderscoreWins = parsePaymentMethodSummary(
      [
        {
          cash: false,
          legacy_order: { _store: 'acc_legacy_underscore', store: 'acc_legacy_plain' },
        },
      ],
      { acc_legacy_underscore: 'card', acc_legacy_plain: 'sbp' },
    );
    assert.equal(priorityLegacyUnderscoreWins.summary, 'card');

    const priorityLegacyStoreFallback = parsePaymentMethodSummary(
      [
        {
          cash: false,
          legacy_order: { store: 'acc_legacy_plain' },
        },
      ],
      { acc_legacy_plain: 'sbp' },
    );
    assert.equal(priorityLegacyStoreFallback.summary, 'sbp');
    assert.equal(priorityLegacyStoreFallback.warnings.length, 0);

    // 6. cash: null without mapped account remains unknown + ambiguous_payment_method
    const nullCashRes = parsePaymentMethodSummary(
      [{ cash: null, legacy_order: { _store: 'unmapped_acc' } }],
      {},
    );
    assert.equal(nullCashRes.summary, 'unknown');
    assert.equal(nullCashRes.warnings[0]?.code, 'ambiguous_payment_method');
  });
});

describe('Task 1.4 Block 1 — Master Data Normalization (PostgreSQL Integration)', () => {
  before(async () => {
    const expectedTestDb = process.env['STAGE1_TEST_DB_NAME']?.trim();
    if (!expectedTestDb) {
      throw new Error(
        'Refusing to run Task 1.4 Block 1 DB tests: STAGE1_TEST_DB_NAME environment variable is not set.',
      );
    }

    const host = process.env['SQL_HOST'];
    const database = process.env['SQL_DB_NAME'];
    const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
    const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];
    const rawPort = process.env['SQL_PORT'];
    const port = rawPort ? Number.parseInt(rawPort, 10) : undefined;

    assert.ok(host && database && user, 'PostgreSQL connection env vars must be configured');

    testPool = new Pool({
      host,
      ...(port && Number.isFinite(port) ? { port } : {}),
      database,
      user,
      password,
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
    const actualDbName = dbCheck.rows[0]?.db_name;
    if (actualDbName !== expectedTestDb) {
      await testPool.end();
      testPool = null;
      throw new Error(
        `Refusing to run Task 1.4 Block 1 tests: connected DB "${actualDbName}" !== STAGE1_TEST_DB_NAME="${expectedTestDb}"`,
      );
    }

    testDb = drizzle(testPool, { schema });
    normRepo = new CloudShopNormalizationRepository({ database: testDb, pgPool: testPool });
    await ensureSystemRbacAndSettings(testDb);
    await cleanBlock1Data();
  });

  beforeEach(async () => {
    await cleanBlock1Data();
    // Ensure default cloudshop_sync_enabled=false to verify normalization works independently of external polling
    await requireDb()
      .update(schema.systemSettings)
      .set({ value: false })
      .where(eq(schema.systemSettings.key, 'cloudshop_sync_enabled'));
  });

  after(async () => {
    if (testPool) {
      await cleanBlock1Data();
      await testPool.end();
      testPool = null;
    }
  });

  test('2. Warehouses allowlist filtering, deterministic code, single default, and two-pass category tree with cycle & missing parent protection', async () => {
    const runId = await createSeedSyncRun();
    const baseTime = new Date('2026-12-13T10:00:00.000Z');

    // Stores: 1 allowlisted physical store + acquiring + cash register
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'store',
      externalId: '5d29ab510bd70c0fae06f8eb',
      rawPayload: {
        id: '5d29ab510bd70c0fae06f8eb',
        uuid: 'wh-uuid-1',
        name: 'Стрелковый клуб ГАНСЛИНГЕР',
        address: 'ул. Примерная, 1',
      },
      receivedAt: new Date(baseTime.getTime() + 1000),
    });
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'store',
      externalId: '5d29ab510bd70c0fae06f8ee',
      rawPayload: {
        id: '5d29ab510bd70c0fae06f8ee',
        name: 'Эквайринг Сбербанк',
      },
      receivedAt: new Date(baseTime.getTime() + 2000),
    });
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'store',
      externalId: '5d29ab510bd70c0fae06f8f0',
      rawPayload: {
        id: '5d29ab510bd70c0fae06f8f0',
        name: 'Касса №1',
      },
      receivedAt: new Date(baseTime.getTime() + 3000),
    });

    // Categories: child BEFORE parent, self-cycle, missing parent, and invalid empty name
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'category',
      externalId: 'cat_child',
      rawPayload: { id: 'cat_child', name: 'Складные ножи', parent_id: 'cat_root' },
      receivedAt: new Date(baseTime.getTime() + 4000),
    });
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'category',
      externalId: 'cat_root',
      rawPayload: { id: 'cat_root', name: 'Ножи', parent_id: null },
      receivedAt: new Date(baseTime.getTime() + 5000),
    });
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'category',
      externalId: 'cat_orphan',
      rawPayload: { id: 'cat_orphan', name: 'Сиротская', parent_id: 'cat_nonexistent' },
      receivedAt: new Date(baseTime.getTime() + 6000),
    });
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'category',
      externalId: 'cat_cycle',
      rawPayload: { id: 'cat_cycle', name: 'Цикл', parent_id: 'cat_cycle' },
      receivedAt: new Date(baseTime.getTime() + 7000),
    });
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'category',
      externalId: 'cat_bad',
      rawPayload: { id: 'cat_bad', name: '   ' },
      receivedAt: new Date(baseTime.getTime() + 8000),
    });

    const service = new CloudShopCatalogNormalizerService({ repository: requireRepo() });
    const storeRes = await service.normalizeStores();
    assert.equal(storeRes.scanned, 3);
    assert.equal(storeRes.processed, 1);
    assert.equal(storeRes.skippedUnchanged, 2);

    const whRows = await requireDb().select().from(schema.warehouses);
    assert.equal(whRows.length, 1);
    assert.equal(whRows[0]!.code, 'cloudshop_5d29ab510bd70c0fae06f8eb');
    assert.equal(whRows[0]!.isDefault, true);

    const catRes = await service.normalizeCategories();
    assert.equal(catRes.scanned, 5);
    assert.equal(catRes.processed, 2); // cat_child + cat_root
    assert.equal(catRes.warnings, 2); // cat_orphan + cat_cycle
    assert.equal(catRes.failed, 1); // cat_bad

    const catRows = await requireDb().select().from(schema.categories);
    const byExt = new Map(catRows.map((c) => [c.externalId, c]));
    assert.equal(byExt.get('cat_child')?.parentId, byExt.get('cat_root')?.id);
    assert.equal(byExt.get('cat_orphan')?.parentId, null);
    assert.equal(byExt.get('cat_cycle')?.parentId, null);
  });

  test('3. Products: tags (preserving ERP tags), barcodes, non-unique SKU warnings, price history idempotency, image metadata, stale rollback protection & product_deleted', async () => {
    const runId = await createSeedSyncRun();
    const baseTime = new Date('2026-12-13T11:00:00.000Z');

    await seedRawRecord({
      syncRunId: runId,
      entityType: 'category',
      externalId: 'cat_1',
      rawPayload: { id: 'cat_1', name: 'Оптика' },
      receivedAt: new Date(baseTime.getTime() + 1000),
    });

    // Product 1 v1 (price 1500)
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product',
      externalId: 'prod_1',
      externalUpdatedAt: new Date('2026-12-10T10:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 2000),
      rawPayload: {
        id: 'prod_1',
        options: { uuid: 'u1', name: 'Прицел Альфа', description: 'Описание 1' },
        sku: 'SHARED-SKU',
        code: '00001001',
        barcode: '4600000000001',
        unit: 'ШТ',
        price: 1500,
        discount: 0,
        category_id: 'cat_1',
        tags: ['Оптика', 'Хит'],
        img: ['https://pic.cloudshop.ru/v2/p1_a.jpg', 'https://pic.cloudshop.ru/v2/p1_b.jpg'],
      },
    });

    // Product 2 shares the EXACT same SKU and barcode -> must NOT merge or fail (BR-007/008)
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product',
      externalId: 'prod_2',
      externalUpdatedAt: new Date('2026-12-10T11:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 3000),
      rawPayload: {
        id: 'prod_2',
        options: { name: 'Прицел Бета' },
        sku: 'SHARED-SKU',
        code: '00001002',
        barcode: '4600000000001',
        unit: '',
        price: 0, // zero retail price -> warning
        category_id: 'cat_missing', // missing category -> warning
      },
    });

    // Product 3 invalid negative price -> failed without stopping batch
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product',
      externalId: 'prod_neg',
      receivedAt: new Date(baseTime.getTime() + 4000),
      rawPayload: {
        id: 'prod_neg',
        options: { name: 'Ошибочный товар' },
        price: -50,
      },
    });

    const service = new CloudShopCatalogNormalizerService({ repository: requireRepo() });
    await service.normalizeCategories();
    const res1 = await service.normalizeProducts();
    assert.equal(res1.scanned, 3);
    assert.equal(res1.processed, 1);
    assert.equal(res1.warnings, 1); // prod_2 has duplicate_sku, duplicate_barcode, zero_retail_price, category_not_found
    assert.equal(res1.failed, 1); // prod_neg

    // Verify prod_1 has 2 images (mirror_status='pending', media_file_id=null), 2 tags, 1 retail price history
    const p1Link = await requireDb()
      .select()
      .from(schema.productExternalLinks)
      .where(eq(schema.productExternalLinks.externalId, 'prod_1'));
    assert.equal(p1Link.length, 1);
    const p1Id = p1Link[0]!.productId;

    // Attach an internal ERP tag to prod_1 — subsequent CloudShop updates must preserve it!
    const erpTag = await requireDb()
      .insert(schema.productTags)
      .values({ name: 'Внутренняя метка ERP', source: 'erp' })
      .returning({ id: schema.productTags.id });
    await requireDb()
      .insert(schema.productTagLinks)
      .values({ productId: p1Id, tagId: erpTag[0]!.id });

    // Seed prod_1 v2: same price (1500) -> 0 new price history; tag 'Хит' removed
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product',
      externalId: 'prod_1',
      externalUpdatedAt: new Date('2026-12-11T10:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 5000),
      rawPayload: {
        id: 'prod_1',
        options: { uuid: 'u1', name: 'Прицел Альфа Обновлённый', description: 'Описание 2' },
        sku: 'SHARED-SKU',
        code: '00001001',
        barcode: '4600000000001',
        unit: 'шт',
        price: 1500,
        category_id: 'cat_1',
        tags: ['Оптика'],
        img: ['https://pic.cloudshop.ru/v2/p1_a.jpg'],
      },
    });
    // Seed prod_1 v3: price changed to 1790 -> +1 retail price history
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product',
      externalId: 'prod_1',
      externalUpdatedAt: new Date('2026-12-12T10:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 6000),
      rawPayload: {
        id: 'prod_1',
        options: { uuid: 'u1', name: 'Прицел Альфа Обновлённый', description: 'Описание 2' },
        sku: 'SHARED-SKU',
        code: '00001001',
        barcode: '4600000000001',
        unit: 'шт',
        price: 1790,
        category_id: 'cat_1',
        tags: ['Оптика'],
      },
    });
    // Seed stale prod_1 version (older external_updated_at) -> MUST NOT roll back name or price!
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product',
      externalId: 'prod_1',
      externalUpdatedAt: new Date('2026-12-09T10:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 7000),
      rawPayload: {
        id: 'prod_1',
        options: { name: 'Устаревшее название' },
        price: 999,
      },
    });

    await service.normalizeProducts();

    const p1Row = (
      await requireDb().select().from(schema.products).where(eq(schema.products.id, p1Id))
    )[0]!;
    assert.equal(p1Row.name, 'Прицел Альфа Обновлённый');
    assert.equal(p1Row.retailPrice, '1790.00');
    assert.equal(p1Row.externalCode, '00001001');
    assert.equal(p1Row.unit, 'pcs');

    // Exactly 2 retail price history rows (1500.00 and 1790.00)
    const phRows = await requireDb()
      .select()
      .from(schema.productPriceHistory)
      .where(eq(schema.productPriceHistory.productId, p1Id));
    assert.equal(phRows.length, 2);

    // ERP tag preserved + CloudShop tag 'Оптика' kept + 'Хит' removed
    const linkedTags = await requireDb()
      .select({ name: schema.productTags.name, source: schema.productTags.source })
      .from(schema.productTagLinks)
      .innerJoin(schema.productTags, eq(schema.productTagLinks.tagId, schema.productTags.id))
      .where(eq(schema.productTagLinks.productId, p1Id));
    assert.equal(linkedTags.length, 2);
    assert.ok(linkedTags.some((t) => t.source === 'erp' && t.name === 'Внутренняя метка ERP'));
    assert.ok(linkedTags.some((t) => t.source === 'cloudshop' && t.name === 'Оптика'));

    // Images registered with mirror_status='pending', mediaFileId=null
    const imgRows = await requireDb()
      .select()
      .from(schema.productImages)
      .where(eq(schema.productImages.productId, p1Id));
    assert.equal(imgRows.length, 2);
    assert.ok(imgRows.every((img) => img.mirrorStatus === 'pending' && img.mediaFileId === null));

    // Deleted product tests:
    // 1) Stale delete event for prod_1 (2026-12-08 < 2026-12-12) must NOT archive prod_1
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product_deleted',
      externalId: 'prod_1',
      externalUpdatedAt: new Date('2026-12-08T10:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 8000),
      rawPayload: { id: 'prod_1', options: { name: 'Прицел Альфа' } },
    });
    // 2) Valid newer delete event for prod_2 -> archives prod_2 preserving links
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product_deleted',
      externalId: 'prod_2',
      externalUpdatedAt: new Date('2026-12-12T12:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 9000),
      rawPayload: { id: 'prod_2', options: { name: 'Прицел Бета' } },
    });
    // 3) Historical deleted product never seen in active catalog -> creates archived card
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'product_deleted',
      externalId: 'prod_hist_del',
      externalUpdatedAt: new Date('2025-05-01T10:00:00.000Z'),
      receivedAt: new Date(baseTime.getTime() + 10000),
      rawPayload: { id: 'prod_hist_del', options: { name: 'Архивный нож 2025' }, code: '00000100' },
    });

    const delRes = await service.normalizeDeletedProducts();
    assert.equal(delRes.scanned, 3);
    assert.equal(delRes.skippedUnchanged, 1); // stale delete for prod_1
    assert.equal(delRes.processed, 2); // prod_2 + prod_hist_del

    const p1AfterDel = (
      await requireDb().select().from(schema.products).where(eq(schema.products.id, p1Id))
    )[0]!;
    assert.equal(p1AfterDel.isDeletedExternally, false);
    assert.equal(p1AfterDel.isActive, true);

    const p2Link = await requireDb()
      .select()
      .from(schema.productExternalLinks)
      .where(eq(schema.productExternalLinks.externalId, 'prod_2'));
    const p2AfterDel = (
      await requireDb()
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, p2Link[0]!.productId))
    )[0]!;
    assert.equal(p2AfterDel.isDeletedExternally, true);
    assert.equal(p2AfterDel.isActive, false);
    assert.ok(p2AfterDel.archivedAt !== null);

    // Reprocess stream idempotency: reset cursor & replay -> 0 duplicate products, 0 duplicate price history!
    const reconcileRunId = await requireRepo().createReconcileSyncRun();
    await requireRepo().resetNormalizationCursor('normalize_products', '1.4.0', reconcileRunId);
    await service.normalizeProducts({ reconcileSyncRunId: reconcileRunId, forceReprocess: true });
    const phAfterReprocess = await requireDb()
      .select()
      .from(schema.productPriceHistory)
      .where(eq(schema.productPriceHistory.productId, p1Id));
    assert.equal(phAfterReprocess.length, 2);
  });

  test('4. Customers: skips system anonymous ID, ignores non-unique customer.uuid, prevents auto-merge on duplicate phone/email, and leaks zero PII', async () => {
    const runId = await createSeedSyncRun('customers');
    const baseTime = new Date('2026-12-13T12:00:00.000Z');

    // System retail buyer -> skipped
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'customer',
      externalId: '5d29ab510bd70c0fae06f8ed',
      receivedAt: new Date(baseTime.getTime() + 1000),
      rawPayload: { id: '5d29ab510bd70c0fae06f8ed', name: 'Розничный покупатель' },
    });
    // Two distinct customers sharing the EXACT same non-unique owner `uuid`, phone, and email!
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'customer',
      externalId: 'cust_1',
      receivedAt: new Date(baseTime.getTime() + 2000),
      rawPayload: {
        id: 'cust_1',
        uuid: '5d29ab4f0bd70c0fae06f8e9',
        name: 'Иван Петров',
        emails: [TEST_CUSTOMER_EMAIL],
        billing: { phone: [TEST_CUSTOMER_PHONE] },
        sex: 'male',
        birthday: '1990-05-15',
        discount: 5,
        loyalty: { bonus_balance: 150.5 },
      },
    });
    await seedRawRecord({
      syncRunId: runId,
      entityType: 'customer',
      externalId: 'cust_2',
      receivedAt: new Date(baseTime.getTime() + 3000),
      rawPayload: {
        id: 'cust_2',
        uuid: '5d29ab4f0bd70c0fae06f8e9', // same uuid!
        name: 'Иван Петров Дубль',
        emails: [TEST_CUSTOMER_EMAIL],
        billing: { phone: [TEST_CUSTOMER_PHONE] },
      },
    });

    const service = new CloudShopCatalogNormalizerService({ repository: requireRepo() });
    const res = await service.normalizeCustomers();
    assert.equal(res.scanned, 3);
    assert.equal(res.skippedUnchanged, 1); // system retail buyer
    assert.equal(res.processed, 1); // cust_1
    assert.equal(res.warnings, 1); // cust_2 gets potential_duplicate_phone & potential_duplicate_email

    const custRows = await requireDb().select().from(schema.customers);
    assert.equal(custRows.length, 2); // NOT auto-merged!

    // Verify ZERO PII in cloudshop_import_results warnings or error_message
    const importResults = await requireDb().select().from(schema.cloudshopImportResults);
    const serialized = JSON.stringify(importResults);
    assert.equal(serialized.includes(TEST_CUSTOMER_EMAIL), false);
    assert.equal(serialized.includes(TEST_CUSTOMER_PHONE), false);
    assert.equal(serialized.includes('+79165554433'), false);
  });
});
