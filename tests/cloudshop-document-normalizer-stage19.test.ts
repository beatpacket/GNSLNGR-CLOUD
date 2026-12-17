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
import {
  CloudShopDocumentNormalizerService,
  isReturnSalePayload,
} from '../backend/src/integrations/cloudshop/document-normalizer.service.ts';
import {
  CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
  extractOrderLegacyPaymentMethod,
  parsePaymentMethodSummary,
} from '../backend/src/integrations/cloudshop/normalization.parsers.ts';
import { CloudShopNormalizationRepository } from '../backend/src/repositories/cloudshop-normalization.repository.ts';

dotenv.config();

// ============================================================================
// PART 1 — PURE UNIT TESTS (Zero DB dependencies)
// ============================================================================

describe('Stage 1.9 Prep — Document Normalizer Pure Unit Regressions', () => {
  test('isReturnSalePayload detects tags === return_sales across string and array shapes', () => {
    assert.equal(isReturnSalePayload({ tags: 'return_sales' }), true);
    assert.equal(isReturnSalePayload({ tags: ' RETURN_SALES ' }), true);
    assert.equal(isReturnSalePayload({ tags: ['sales', 'return_sales'] }), true);
    assert.equal(isReturnSalePayload({ tags: 'sales' }), false);
    assert.equal(isReturnSalePayload({ tags: ['sales'] }), false);
    assert.equal(isReturnSalePayload({ tags: null }), false);
    assert.equal(isReturnSalePayload({}), false);
  });

  test('extractOrderLegacyPaymentMethod reads legacy_order.meta.paymentMethod without auto-guessing', () => {
    assert.equal(
      extractOrderLegacyPaymentMethod({
        cash: false,
        legacy_order: {
          _store: '5d29ab510bd70c0fae06f8ee',
          meta: { paymentMethod: 'sberbank' },
        },
      }),
      'sberbank',
    );
    assert.equal(
      extractOrderLegacyPaymentMethod({
        cash: false,
        legacy_order: { meta: { paymentMethod: '  ' } },
      }),
      null,
    );
    assert.equal(extractOrderLegacyPaymentMethod({ cash: true }), null);
  });

  test('parsePaymentMethodSummary: status === false ALWAYS resolves to unknown + inactive_payment_order even when _store is mapped', () => {
    const accountMap = { acc_mapped: 'card' as const };

    for (const cashVal of [null, false, true, undefined]) {
      const res = parsePaymentMethodSummary(
        [{ status: false, cash: cashVal, _store: 'acc_mapped', sum: 1500 }],
        accountMap,
      );
      assert.equal(res.summary, 'unknown', `Expected unknown for status=false, cash=${String(cashVal)}`);
      assert.equal(res.warnings.length, 1);
      assert.equal(res.warnings[0]?.code, 'inactive_payment_order');
    }

    // Also handles legacy_order.status === false when top-level status is omitted
    const legacyInactive = parsePaymentMethodSummary(
      [
        {
          cash: false,
          legacy_order: { status: false, _store: 'acc_mapped' },
        },
      ],
      accountMap,
    );
    assert.equal(legacyInactive.summary, 'unknown');
    assert.equal(legacyInactive.warnings[0]?.code, 'inactive_payment_order');
  });

  test('parsePaymentMethodSummary: cash === null / undefined resolves to unknown + ambiguous_payment_method BEFORE checking paymentAccountMap', () => {
    const accountMap = { acc_mapped: 'card' as const };

    const nullCashMapped = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: null,
          _store: 'acc_mapped',
          legacy_order: { _store: 'acc_mapped' },
        },
      ],
      accountMap,
    );
    assert.equal(nullCashMapped.summary, 'unknown');
    assert.equal(nullCashMapped.warnings.length, 1);
    assert.equal(nullCashMapped.warnings[0]?.code, 'ambiguous_payment_method');

    const undefinedCashMapped = parsePaymentMethodSummary(
      [{ status: true, _store: 'acc_mapped' }],
      accountMap,
    );
    assert.equal(undefinedCashMapped.summary, 'unknown');
    assert.equal(undefinedCashMapped.warnings.length, 1);
    assert.equal(undefinedCashMapped.warnings[0]?.code, 'ambiguous_payment_method');
  });

  test('parsePaymentMethodSummary: preserves mixed payments, normal cash, and explicitly mapped active non-cash orders', () => {
    const accountMap = {
      acc_terminal: 'card' as const,
      acc_sbp: 'sbp' as const,
    };

    // Normal cash
    const cashOnly = parsePaymentMethodSummary(
      [{ status: true, cash: true, _store: 'wh_main', sum: 1000 }],
      accountMap,
    );
    assert.equal(cashOnly.summary, 'cash');
    assert.equal(cashOnly.warnings.length, 0);

    // Explicitly mapped active non-cash
    const cardOnly = parsePaymentMethodSummary(
      [{ status: true, cash: false, legacy_order: { _store: 'acc_terminal' }, sum: 2500 }],
      accountMap,
    );
    assert.equal(cardOnly.summary, 'card');
    assert.equal(cardOnly.warnings.length, 0);

    // Mixed: cash + mapped card
    const mixedCashCard = parsePaymentMethodSummary(
      [
        { status: true, cash: true, _store: 'wh_main', sum: 500 },
        { status: true, cash: false, legacy_order: { _store: 'acc_terminal' }, sum: 2000 },
      ],
      accountMap,
    );
    assert.equal(mixedCashCard.summary, 'mixed');
    assert.equal(mixedCashCard.warnings.length, 0);

    // Mixed: mapped card + mapped sbp
    const mixedCardSbp = parsePaymentMethodSummary(
      [
        { status: true, cash: false, _store: 'acc_terminal', sum: 1000 },
        { status: true, cash: false, _store: 'acc_sbp', sum: 1000 },
      ],
      accountMap,
    );
    assert.equal(mixedCardSbp.summary, 'mixed');
    assert.equal(mixedCardSbp.warnings.length, 0);

    // Mixed: cash + unmapped non-cash -> mixed + unmapped_payment_account warning
    const mixedWithUnmapped = parsePaymentMethodSummary(
      [
        { status: true, cash: true, _store: 'wh_main', sum: 500 },
        { status: true, cash: false, legacy_order: { _store: '5d29ab510bd70c0fae06f8ee' }, sum: 1500 },
      ],
      {},
    );
    assert.equal(mixedWithUnmapped.summary, 'mixed');
    assert.equal(mixedWithUnmapped.warnings.length, 1);
    assert.equal(mixedWithUnmapped.warnings[0]?.code, 'unmapped_payment_account');

    // Two cash orders -> single 'cash'
    const doubleCash = parsePaymentMethodSummary(
      [
        { status: true, cash: true, sum: 300 },
        { status: true, cash: true, sum: 700 },
      ],
      accountMap,
    );
    assert.equal(doubleCash.summary, 'cash');
    assert.equal(doubleCash.warnings.length, 0);
  });

  test('parsePaymentMethodSummary: approved 5d29ab510bd70c0fae06f8ee classification rules (sberbank->sbp priority, other non-cash->card, status=false->unknown, ambiguous->unknown, mixed, cash, other accounts unaffected)', () => {
    const accountMap = {
      [CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID]: 'card' as const,
    };

    // 1. Active order with legacy_order.meta.paymentMethod="sberbank" -> 'sbp' (takes priority over general 'card' map)
    const sbpRes = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: false,
          legacy_order: {
            _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
            meta: { paymentMethod: 'sberbank' },
          },
        },
      ],
      accountMap,
    );
    assert.equal(sbpRes.summary, 'sbp');
    assert.equal(sbpRes.warnings.length, 0);

    // Case-insensitive / trimmed "SberBank" also resolves to 'sbp'
    const sbpCaseRes = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: false,
          legacy_order: {
            _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
            meta: { paymentMethod: ' Sberbank ' },
          },
        },
      ],
      accountMap,
    );
    assert.equal(sbpCaseRes.summary, 'sbp');
    assert.equal(sbpCaseRes.warnings.length, 0);

    // 2. Other active non-cash orders on 5d29ab510bd70c0fae06f8ee (meta null / missing / other value) -> 'card'
    for (const meta of [null, {}, { paymentMethod: null }, { paymentMethod: 'terminal' }]) {
      const cardRes = parsePaymentMethodSummary(
        [
          {
            status: true,
            cash: false,
            legacy_order: {
              _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
              meta,
            },
          },
        ],
        accountMap,
      );
      assert.equal(cardRes.summary, 'card');
      assert.equal(cardRes.warnings.length, 0);
    }

    // 3. Unpaid order (status=false) ALWAYS stays 'unknown' EVEN WITH explicit paymentMethod="sberbank"
    for (const cashVal of [false, null, true]) {
      const unpaidSberRes = parsePaymentMethodSummary(
        [
          {
            status: false,
            cash: cashVal,
            legacy_order: {
              _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
              status: false,
              meta: { paymentMethod: 'sberbank' },
            },
          },
        ],
        accountMap,
      );
      assert.equal(unpaidSberRes.summary, 'unknown');
      assert.equal(unpaidSberRes.warnings.length, 1);
      assert.equal(unpaidSberRes.warnings[0]?.code, 'inactive_payment_order');
    }

    // 4a. Active order with cash=null WITHOUT explicit paymentMethod stays 'unknown' + ambiguous_payment_method
    const ambiguousNoMethod = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: null,
          legacy_order: {
            _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
            meta: null,
          },
        },
      ],
      accountMap,
    );
    assert.equal(ambiguousNoMethod.summary, 'unknown');
    assert.equal(ambiguousNoMethod.warnings.length, 1);
    assert.equal(ambiguousNoMethod.warnings[0]?.code, 'ambiguous_payment_method');

    // 4b. Active order with cash=null WITH explicit paymentMethod="sberbank" classifies as 'sbp'
    const activeNullCashSber = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: null,
          legacy_order: {
            _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
            meta: { paymentMethod: 'sberbank' },
          },
        },
      ],
      accountMap,
    );
    assert.equal(activeNullCashSber.summary, 'sbp');
    assert.equal(activeNullCashSber.warnings.length, 0);

    // 5. Mixed payments involving 5d29ab510bd70c0fae06f8ee stay 'mixed'
    const mixedCardAndSbp = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: false,
          legacy_order: { _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID, meta: null },
        },
        {
          status: true,
          cash: false,
          legacy_order: { _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID, meta: { paymentMethod: 'sberbank' } },
        },
      ],
      accountMap,
    );
    assert.equal(mixedCardAndSbp.summary, 'mixed');
    assert.equal(mixedCardAndSbp.warnings.length, 0);

    const mixedCashAndSbp = parsePaymentMethodSummary(
      [
        { status: true, cash: true, legacy_order: { _store: '5d29ab510bd70c0fae06f8f0' } },
        {
          status: true,
          cash: false,
          legacy_order: { _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID, meta: { paymentMethod: 'sberbank' } },
        },
      ],
      accountMap,
    );
    assert.equal(mixedCashAndSbp.summary, 'mixed');
    assert.equal(mixedCashAndSbp.warnings.length, 0);

    // 6. Cash orders stay 'cash' unchanged (even if _store equals 5d29ab510bd70c0fae06f8ee)
    const cashUnchanged = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: true,
          legacy_order: { _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID, meta: { paymentMethod: 'sberbank' } },
        },
      ],
      accountMap,
    );
    assert.equal(cashUnchanged.summary, 'cash');
    assert.equal(cashUnchanged.warnings.length, 0);

    // 7. Other accounts are NOT affected by 5d29ab510bd70c0fae06f8ee sberbank rule
    const otherAccountUnmapped = parsePaymentMethodSummary(
      [
        {
          status: true,
          cash: false,
          legacy_order: {
            _store: 'other_acquiring_account_999',
            meta: { paymentMethod: 'sberbank' },
          },
        },
      ],
      accountMap,
    );
    assert.equal(otherAccountUnmapped.summary, 'unknown');
    assert.equal(otherAccountUnmapped.warnings.length, 1);
    assert.equal(otherAccountUnmapped.warnings[0]?.code, 'unmapped_payment_account');
    assert.deepEqual(otherAccountUnmapped.warnings[0]?.meta, {
      unmappedStoreIds: ['other_acquiring_account_999'],
    });
  });
});

// ============================================================================
// PART 2 — ROLLED-BACK ISOLATED DB TESTS (Zero committed DB mutations!)
// ============================================================================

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

interface IsolatedDocContext {
  txDb: AppDatabase;
  repo: CloudShopNormalizationRepository;
  syncRunId: string;
  prefix: string;
  warehouseId: string;
  warehouseExtId: string;
  product1Id: string;
  product1ExtId: string;
  product2Id: string;
  product2ExtId: string;
  realCustomerId: string;
  realCustomerExtId: string;
  sysCustomerExtId: string;
  baselineTs: Date;
}

async function withIsolatedRolledBackDocDb(
  fn: (ctx: IsolatedDocContext) => Promise<void>,
): Promise<void> {
  const db = requireDb();
  const pool = requirePool();
  const prefix = `s19_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  try {
    await db.transaction(async (tx) => {
      const txDb = tx as unknown as AppDatabase;
      const repo = new CloudShopNormalizationRepository({ database: txDb, pgPool: pool });

      // Position ALL document normalization cursors at year 2098 so tests NEVER touch real historical rows!
      const streams = [
        'normalize_purchases',
        'normalize_sales',
        'normalize_return_sales',
        'normalize_return_purchases',
        'normalize_stock_changes',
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

      const sysCustomerExtId = `${prefix}_sys_anon`;
      const warehouseExtId = `${prefix}_wh_main`;

      await txDb
        .update(schema.systemSettings)
        .set({ value: [sysCustomerExtId] })
        .where(eq(schema.systemSettings.key, 'cloudshop_system_customer_ids'));

      await txDb
        .update(schema.systemSettings)
        .set({ value: [warehouseExtId] })
        .where(eq(schema.systemSettings.key, 'cloudshop_warehouse_allowlist'));

      await txDb
        .update(schema.systemSettings)
        .set({
          value: {
            [CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID]: 'card',
            [`${prefix}_acc_card`]: 'card',
            [`${prefix}_acc_sbp`]: 'sbp',
          },
        })
        .where(eq(schema.systemSettings.key, 'cloudshop_payment_account_map'));

      // Seed isolated sync_run
      const runRes = await txDb.execute<{ id: string }>(sql`
        INSERT INTO sync_runs (integration, sync_type, status, records_fetched, records_upserted, records_failed)
        VALUES ('cloudshop', 'initial_catalog', 'completed', 0, 0, 0)
        RETURNING id
      `);
      const syncRunId = runRes.rows[0]!.id;

      // Seed isolated warehouse
      const whRes = await txDb
        .insert(schema.warehouses)
        .values({
          name: `Test Store ${prefix}`,
          code: `${prefix}_wh`,
          isActive: true,
          source: 'cloudshop',
          externalId: warehouseExtId,
        })
        .returning({ id: schema.warehouses.id });
      const warehouseId = whRes[0]!.id;

      // Seed 2 isolated products + external links
      const product1ExtId = `${prefix}_p1`;
      const product2ExtId = `${prefix}_p2`;
      const pRows = await txDb
        .insert(schema.products)
        .values([
          {
            name: `Holster ${prefix}`,
            sku: `${prefix}_SKU1`,
            retailPrice: '3000.00',
            isActive: true,
            source: 'cloudshop',
          },
          {
            name: `Mag ${prefix}`,
            sku: `${prefix}_SKU2`,
            retailPrice: '1500.00',
            isActive: true,
            source: 'cloudshop',
          },
        ])
        .returning({ id: schema.products.id });
      const product1Id = pRows[0]!.id;
      const product2Id = pRows[1]!.id;

      await txDb.insert(schema.productExternalLinks).values([
        { productId: product1Id, source: 'cloudshop', externalId: product1ExtId },
        { productId: product2Id, source: 'cloudshop', externalId: product2ExtId },
      ]);

      // Seed isolated real customer + external link
      const realCustomerExtId = `${prefix}_cust_real`;
      const cRows = await txDb
        .insert(schema.customers)
        .values({ fullName: `Ivan Test ${prefix}`, isActive: true, source: 'cloudshop' })
        .returning({ id: schema.customers.id });
      const realCustomerId = cRows[0]!.id;

      await txDb.insert(schema.customerExternalLinks).values({
        customerId: realCustomerId,
        source: 'cloudshop',
        externalId: realCustomerExtId,
      });

      // Seed active stock baseline in 2099-01-01T12:00:00Z with initial qty=10 for both products.
      // Insert in_progress -> attach warehouses & items -> finalize completed + active baseline (satisfies DB triggers).
      const baselineTs = new Date('2099-01-01T12:00:00.000Z');
      await txDb
        .update(schema.stockSnapshots)
        .set({ isActiveBaseline: false })
        .where(eq(schema.stockSnapshots.isActiveBaseline, true));

      const snapRows = await txDb
        .insert(schema.stockSnapshots)
        .values({
          snapshotType: 'transition_cutover',
          status: 'in_progress',
          source: 'cloudshop',
          startedAt: baselineTs,
          completedAt: null,
          sourcePaginationCompleted: false,
          isComplete: false,
          isActiveBaseline: false,
          expectedItemsCount: 2,
          processedItemsCount: 0,
          validItemsCount: 0,
          unknownStockItemsCount: 0,
          missingItemsCount: 0,
          errorItemsCount: 0,
          syncRunId,
        })
        .returning({ id: schema.stockSnapshots.id });
      const snapshotId = snapRows[0]!.id;

      await txDb.insert(schema.stockSnapshotWarehouses).values({
        snapshotId,
        warehouseId,
      });

      await txDb.insert(schema.stockSnapshotItems).values([
        { snapshotId, warehouseId, productId: product1Id, qty: '10.000', captureStatus: 'ok' },
        { snapshotId, warehouseId, productId: product2Id, qty: '10.000', captureStatus: 'ok' },
      ]);

      await txDb
        .update(schema.stockSnapshots)
        .set({
          status: 'completed',
          completedAt: baselineTs,
          sourcePaginationCompleted: true,
          isComplete: true,
          isActiveBaseline: true,
          processedItemsCount: 2,
          validItemsCount: 2,
        })
        .where(eq(schema.stockSnapshots.id, snapshotId));

      await txDb.insert(schema.inventoryBalances).values([
        { warehouseId, productId: product1Id, physicalQty: '10.000', ledgerQty: '10.000', externalSyncStatus: 'ok' },
        { warehouseId, productId: product2Id, physicalQty: '10.000', ledgerQty: '10.000', externalSyncStatus: 'ok' },
      ]);

      await fn({
        txDb,
        repo,
        syncRunId,
        prefix,
        warehouseId,
        warehouseExtId,
        product1Id,
        product1ExtId,
        product2Id,
        product2ExtId,
        realCustomerId,
        realCustomerExtId,
        sysCustomerExtId,
        baselineTs,
      });

      throw new TestRollbackSentinel();
    });
  } catch (err) {
    if (err instanceof TestRollbackSentinel) return;
    throw err;
  }
}

async function seedRawDoc(
  txDb: AppDatabase,
  input: {
    syncRunId: string;
    entityType: 'sale' | 'purchase' | 'return_sale' | 'return_purchase' | 'stock_change';
    externalId: string;
    rawPayload: Record<string, unknown>;
    offsetMs: number;
  },
): Promise<string> {
  const payloadHash = computePayloadHash(input.rawPayload);
  const receivedAt = new Date(TEST_BASE_TS_MS + input.offsetMs);
  const res = await txDb.execute<{ id: string }>(sql`
    INSERT INTO cloudshop_raw_records (
      source, entity_type, external_id, payload_hash, raw_payload, sync_run_id, received_at
    ) VALUES (
      'cloudshop',
      ${input.entityType},
      ${input.externalId},
      ${payloadHash},
      ${JSON.stringify(input.rawPayload)}::jsonb,
      ${input.syncRunId},
      ${receivedAt}
    )
    RETURNING id
  `);
  return res.rows[0]!.id;
}

describe('Stage 1.9 Prep — Document Normalizer DB Regressions & Batch Optimization (Rolled-Back Isolation)', () => {
  before(async () => {
    const expectedDbName = process.env['STAGE1_TEST_DB_NAME']?.trim();
    if (!expectedDbName) return; // Skip DB suite cleanly when STAGE1_TEST_DB_NAME is not provided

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

    const dbCheck = await testPool.query<{ db_name: string }>('SELECT current_database() AS db_name');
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

  test('Overlapping tags === return_sales in sale stream are skipped cleanly without creating sales or sale stock_movements', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withIsolatedRolledBackDocDb(async (ctx) => {
      const { txDb, repo, syncRunId, prefix, warehouseId, warehouseExtId, product1Id, product1ExtId, realCustomerExtId, baselineTs } = ctx;
      const tAfter = new Date(baselineTs.getTime() + 60_000).toISOString();

      // 3 overlapping return_sales records inside the `sale` raw stream (exact CloudShop /sales API overlap)
      const overlapIds = [`${prefix}_ov_1`, `${prefix}_ov_2`, `${prefix}_ov_3`];
      const overlapSaleRawIds: string[] = [];

      for (let i = 0; i < overlapIds.length; i += 1) {
        const extId = overlapIds[i]!;
        const rawId = await seedRawDoc(txDb, {
          syncRunId,
          entityType: 'sale',
          externalId: extId,
          offsetMs: 100 + i * 10,
          rawPayload: {
            id: extId,
            tags: 'return_sales',
            number: `RET-${i + 1}`,
            status: 'completed',
            total_price: 3000,
            timeline: { processed_at: tAfter },
            references: { store: warehouseExtId },
            // In CloudShop API v4, return_sales payloads have store in customer and buyer in source
            customer: { id: warehouseExtId, tags: 'stores' },
            source: { id: realCustomerExtId, kind: 'clients' },
            orders: [{ status: true, cash: true, sum: -3000 }],
            line_items: [{ id: product1ExtId, quantity: 1, price: 3000, total_price: 3000 }],
          },
        });
        overlapSaleRawIds.push(rawId);

        // And the SAME external_id also exists in the `return_sale` raw stream
        await seedRawDoc(txDb, {
          syncRunId,
          entityType: 'return_sale',
          externalId: extId,
          offsetMs: 200 + i * 10,
          rawPayload: {
            id: extId,
            tags: 'return_sales',
            number: `RET-${i + 1}`,
            status: 'completed',
            total_price: 3000,
            timeline: { processed_at: tAfter },
            references: { store: warehouseExtId },
            customer: { id: warehouseExtId, tags: 'stores' },
            source: { id: realCustomerExtId, kind: 'clients' },
            destination: { id: warehouseExtId, kind: 'stores' },
            line_items: [{ id: product1ExtId, quantity: 1, price: 3000, total_price: 3000 }],
          },
        });
      }

      // Plus 1 genuine sale (`tags: 'sales'`) in the same batch
      const realSaleExtId = `${prefix}_real_sale`;
      await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: realSaleExtId,
        offsetMs: 150,
        rawPayload: {
          id: realSaleExtId,
          tags: 'sales',
          number: 'S-REAL-1',
          status: 'completed',
          total_price: 3000,
          timeline: { processed_at: tAfter },
          references: { store: warehouseExtId },
          customer: { id: realCustomerExtId, kind: 'clients' },
          orders: [{ status: true, cash: true, sum: 3000 }],
          line_items: [{ id: product1ExtId, quantity: -1, price: 3000, total_price: 3000 }],
        },
      });

      const docSvc = new CloudShopDocumentNormalizerService({ repository: repo });
      const salesRes = await docSvc.normalizeSales({ batchSize: 50, maxBatches: 1 });
      const retSalesRes = await docSvc.normalizeReturnSales({ batchSize: 50, maxBatches: 1 });

      // Sales stream: 3 skipped_unchanged (return_sales), 1 processed (real sale), 0 failed
      assert.equal(salesRes.scanned, 4);
      assert.equal(salesRes.processed, 1);
      assert.equal(salesRes.skippedUnchanged, 3);
      assert.equal(salesRes.failed, 0);

      // Return_sales stream: all 3 processed cleanly
      assert.equal(retSalesRes.scanned, 3);
      assert.equal(retSalesRes.processed, 3);
      assert.equal(retSalesRes.failed, 0);

      // Verify import results on overlapping sale raw records have clean skip status & code
      for (const rawId of overlapSaleRawIds) {
        const res = await repo.getLatestImportResult(rawId);
        assert.equal(res?.processingStatus, 'skipped_unchanged');
        assert.equal(res?.errorCode, 'return_sale_in_sales_stream');
      }

      // Verify ZERO rows in `sales` for overlapping externalIds
      const overlapSalesRows = await txDb
        .select()
        .from(schema.sales)
        .where(
          and(
            eq(schema.sales.source, 'cloudshop'),
            inArray(schema.sales.externalId, overlapIds),
          ),
        );
      assert.equal(overlapSalesRows.length, 0);

      // Verify ZERO `sale` stock_movements exist for the overlapping docs, and ONLY 1 `sale` movement exists (for realSaleExtId)
      const movements = await txDb
        .select()
        .from(schema.stockMovements)
        .where(
          and(
            eq(schema.stockMovements.warehouseId, warehouseId),
            eq(schema.stockMovements.productId, product1Id),
          ),
        );
      const saleMovements = movements.filter((m) => m.movementType === 'sale');
      const returnMovements = movements.filter((m) => m.movementType === 'customer_return');
      assert.equal(saleMovements.length, 1);
      assert.equal(Number(saleMovements[0]!.qtyDelta), -1);
      assert.equal(returnMovements.length, 3);
      assert.ok(returnMovements.every((m) => Number(m.qtyDelta) === 1));

      // Initial ledger 10 - 1 (real sale) + 3 (3 customer returns) = 12
      const ledger = await txDb
        .select()
        .from(schema.inventoryBalances)
        .where(
          and(
            eq(schema.inventoryBalances.warehouseId, warehouseId),
            eq(schema.inventoryBalances.productId, product1Id),
          ),
        );
      assert.equal(Number(ledger[0]!.ledgerQty), 12);
    });
  });

  test('return_sale extracts customer from payload.source (ignoring store in payload.customer) and handles real/system/missing/unknown/store parties', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withIsolatedRolledBackDocDb(async (ctx) => {
      const {
        txDb,
        repo,
        syncRunId,
        prefix,
        warehouseExtId,
        product1ExtId,
        realCustomerId,
        realCustomerExtId,
        sysCustomerExtId,
        baselineTs,
      } = ctx;
      const tPre = new Date(baselineTs.getTime() - 60_000).toISOString();

      // 1) Real buyer in payload.source; store in payload.customer (must link realCustomerId, 0 warnings)
      const rReal = `${prefix}_rs_real`;
      const rRealRawId = await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_sale',
        externalId: rReal,
        offsetMs: 100,
        rawPayload: {
          id: rReal,
          tags: 'return_sales',
          status: 'completed',
          total_price: 3000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          source: { id: realCustomerExtId, kind: 'clients', name: 'Real Buyer' },
          destination: { id: warehouseExtId, kind: 'stores' },
          customer: { id: warehouseExtId, tags: 'stores' },
          line_items: [{ id: product1ExtId, quantity: 1, price: 3000, total_price: 3000 }],
        },
      });

      // 2) System anonymous buyer in payload.source -> NULL customer_id, 0 warnings
      const rSys = `${prefix}_rs_sys`;
      const rSysRawId = await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_sale',
        externalId: rSys,
        offsetMs: 200,
        rawPayload: {
          id: rSys,
          tags: 'return_sales',
          status: 'completed',
          total_price: 3000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          source: { id: sysCustomerExtId, kind: 'clients', name: 'Розничный покупатель' },
          customer: { id: warehouseExtId, tags: 'stores' },
          line_items: [{ id: product1ExtId, quantity: 1, price: 3000, total_price: 3000 }],
        },
      });

      // 3) Missing payload.source (while payload.customer holds store ID!) -> NULL customer_id, 0 warnings
      const rMissing = `${prefix}_rs_missing`;
      const rMissingRawId = await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_sale',
        externalId: rMissing,
        offsetMs: 300,
        rawPayload: {
          id: rMissing,
          tags: 'return_sales',
          status: 'completed',
          total_price: 3000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          customer: { id: warehouseExtId, tags: 'stores' },
          line_items: [{ id: product1ExtId, quantity: 1, price: 3000, total_price: 3000 }],
        },
      });

      // 4) Unknown non-system customer in payload.source -> NULL customer_id + customer_not_found_on_document warning
      const rUnknown = `${prefix}_rs_unknown`;
      const rUnknownRawId = await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_sale',
        externalId: rUnknown,
        offsetMs: 400,
        rawPayload: {
          id: rUnknown,
          tags: 'return_sales',
          status: 'completed',
          total_price: 3000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          source: { id: `${prefix}_ghost_buyer`, kind: 'clients', name: 'Deleted Buyer' },
          customer: { id: warehouseExtId, tags: 'stores' },
          line_items: [{ id: product1ExtId, quantity: 1, price: 3000, total_price: 3000 }],
        },
      });

      // 5) Store accidentally placed in payload.source -> NULL customer_id, 0 warnings
      const rStoreInSource = `${prefix}_rs_store_src`;
      const rStoreRawId = await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_sale',
        externalId: rStoreInSource,
        offsetMs: 500,
        rawPayload: {
          id: rStoreInSource,
          tags: 'return_sales',
          status: 'completed',
          total_price: 3000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          source: { id: warehouseExtId, kind: 'stores' },
          line_items: [{ id: product1ExtId, quantity: 1, price: 3000, total_price: 3000 }],
        },
      });

      const docSvc = new CloudShopDocumentNormalizerService({ repository: repo });
      const res = await docSvc.normalizeReturnSales({ batchSize: 50, maxBatches: 1 });

      assert.equal(res.scanned, 5);
      assert.equal(res.processed, 4); // real, sys, missing, store-in-source
      assert.equal(res.warnings, 1); // unknown ghost buyer
      assert.equal(res.failed, 0);

      const retRows = await txDb
        .select()
        .from(schema.returns)
        .where(
          and(
            eq(schema.returns.source, 'cloudshop'),
            inArray(schema.returns.externalId, [rReal, rSys, rMissing, rUnknown, rStoreInSource]),
          ),
        );
      const byExt = new Map(retRows.map((r) => [r.externalId!, r]));

      assert.equal(byExt.get(rReal)!.customerId, realCustomerId);
      assert.equal(byExt.get(rSys)!.customerId, null);
      assert.equal(byExt.get(rMissing)!.customerId, null);
      assert.equal(byExt.get(rUnknown)!.customerId, null);
      assert.equal(byExt.get(rStoreInSource)!.customerId, null);

      assert.equal((await repo.getLatestImportResult(rRealRawId))?.processingStatus, 'processed');
      assert.equal((await repo.getLatestImportResult(rSysRawId))?.processingStatus, 'processed');
      assert.equal((await repo.getLatestImportResult(rMissingRawId))?.processingStatus, 'processed');
      assert.equal((await repo.getLatestImportResult(rStoreRawId))?.processingStatus, 'processed');

      const unknownImport = await repo.getLatestImportResult(rUnknownRawId);
      assert.equal(unknownImport?.processingStatus, 'warning');
      const warnCodes = ((unknownImport?.warnings as Array<{ code: string }>) ?? []).map((w) => w.code);
      assert.ok(warnCodes.includes('customer_not_found_on_document'));
    });
  });

  test('return_purchase extracts supplier from payload.destination and NEVER creates a supplier from our store in payload.source', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withIsolatedRolledBackDocDb(async (ctx) => {
      const { txDb, repo, syncRunId, prefix, warehouseExtId, product2ExtId, baselineTs } = ctx;
      const tPre = new Date(baselineTs.getTime() - 60_000).toISOString();
      const supExtId = `${prefix}_sup_real`;

      // 1) Normal return_purchase: source = our store, destination = real supplier
      const rp1 = `${prefix}_rp_real`;
      await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_purchase',
        externalId: rp1,
        offsetMs: 100,
        rawPayload: {
          id: rp1,
          tags: 'return_purchases',
          status: 'completed',
          total_price: 2000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          source: { id: warehouseExtId, name: 'Gunslinger Store', kind: 'stores' },
          destination: { id: supExtId, name: 'Tactical Supply Co', kind: 'suppliers' },
          line_items: [{ id: product2ExtId, quantity: 2, price: 1000, total_price: 2000 }],
        },
      });

      // 2) return_purchase with missing destination (source is still our store) -> supplier_id = NULL, no fake supplier
      const rp2 = `${prefix}_rp_no_dest`;
      await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_purchase',
        externalId: rp2,
        offsetMs: 200,
        rawPayload: {
          id: rp2,
          tags: 'return_purchases',
          status: 'completed',
          total_price: 1000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          source: { id: warehouseExtId, name: 'Gunslinger Store', kind: 'stores' },
          line_items: [{ id: product2ExtId, quantity: 1, price: 1000, total_price: 1000 }],
        },
      });

      // 3) return_purchase where destination is also a store -> supplier_id = NULL, no fake store supplier
      const rp3 = `${prefix}_rp_store_dest`;
      const otherStoreExtId = `${prefix}_other_store`;
      await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'return_purchase',
        externalId: rp3,
        offsetMs: 300,
        rawPayload: {
          id: rp3,
          tags: 'return_purchases',
          status: 'completed',
          total_price: 1000,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          source: { id: warehouseExtId, kind: 'stores' },
          destination: { id: otherStoreExtId, name: 'Second Branch', kind: 'stores' },
          line_items: [{ id: product2ExtId, quantity: 1, price: 1000, total_price: 1000 }],
        },
      });

      const docSvc = new CloudShopDocumentNormalizerService({ repository: repo });
      const res = await docSvc.normalizeReturnPurchases({ batchSize: 50, maxBatches: 1 });

      assert.equal(res.scanned, 3);
      assert.equal(res.processed, 3);
      assert.equal(res.failed, 0);

      // Check created suppliers: ONLY supExtId exists; warehouseExtId and otherStoreExtId MUST NOT exist!
      const supRows = await txDb
        .select()
        .from(schema.suppliers)
        .where(
          and(
            eq(schema.suppliers.source, 'cloudshop'),
            inArray(schema.suppliers.externalId, [supExtId, warehouseExtId, otherStoreExtId]),
          ),
        );
      assert.equal(supRows.length, 1);
      assert.equal(supRows[0]!.externalId, supExtId);
      assert.equal(supRows[0]!.name, 'Tactical Supply Co');

      const retRows = await txDb
        .select()
        .from(schema.returns)
        .where(
          and(
            eq(schema.returns.source, 'cloudshop'),
            inArray(schema.returns.externalId, [rp1, rp2, rp3]),
          ),
        );
      const byExt = new Map(retRows.map((r) => [r.externalId!, r]));
      assert.equal(byExt.get(rp1)!.supplierId, supRows[0]!.id);
      assert.equal(byExt.get(rp2)!.supplierId, null);
      assert.equal(byExt.get(rp3)!.supplierId, null);
    });
  });

  test('End-to-end sales payment parsing in batch wave enforces status=false and cash=null precedence over paymentAccountMap', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withIsolatedRolledBackDocDb(async (ctx) => {
      const { txDb, repo, syncRunId, prefix, warehouseExtId, product1ExtId, sysCustomerExtId, baselineTs } = ctx;
      const tPre = new Date(baselineTs.getTime() - 60_000).toISOString();
      const mappedCardAcc = `${prefix}_acc_card`;

      const cases: Array<{
        extId: string;
        orders: Array<Record<string, unknown>>;
        expectedSummary: string;
        expectedWarningCode: string | null;
      }> = [
        {
          extId: `${prefix}_pay_inactive`,
          orders: [{ status: false, cash: null, legacy_order: { _store: mappedCardAcc }, sum: 3000 }],
          expectedSummary: 'unknown',
          expectedWarningCode: 'inactive_payment_order',
        },
        {
          extId: `${prefix}_pay_null_cash`,
          orders: [{ status: true, cash: null, legacy_order: { _store: mappedCardAcc }, sum: 3000 }],
          expectedSummary: 'unknown',
          expectedWarningCode: 'ambiguous_payment_method',
        },
        {
          extId: `${prefix}_pay_mixed`,
          orders: [
            { status: true, cash: true, _store: warehouseExtId, sum: 1000 },
            { status: true, cash: false, legacy_order: { _store: mappedCardAcc }, sum: 2000 },
          ],
          expectedSummary: 'mixed',
          expectedWarningCode: null,
        },
        {
          extId: `${prefix}_pay_cash`,
          orders: [{ status: true, cash: true, _store: warehouseExtId, sum: 3000 }],
          expectedSummary: 'cash',
          expectedWarningCode: null,
        },
        {
          extId: `${prefix}_pay_card`,
          orders: [{ status: true, cash: false, legacy_order: { _store: mappedCardAcc }, sum: 3000 }],
          expectedSummary: 'card',
          expectedWarningCode: null,
        },
        {
          extId: `${prefix}_pay_5d29_sbp`,
          orders: [
            {
              status: true,
              cash: false,
              legacy_order: {
                _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
                meta: { paymentMethod: 'sberbank' },
              },
              sum: 3000,
            },
          ],
          expectedSummary: 'sbp',
          expectedWarningCode: null,
        },
        {
          extId: `${prefix}_pay_5d29_card`,
          orders: [
            {
              status: true,
              cash: false,
              legacy_order: { _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID, meta: null },
              sum: 3000,
            },
          ],
          expectedSummary: 'card',
          expectedWarningCode: null,
        },
        {
          extId: `${prefix}_pay_5d29_unpaid_sber`,
          orders: [
            {
              status: false,
              cash: false,
              legacy_order: {
                _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
                status: false,
                meta: { paymentMethod: 'sberbank' },
              },
              sum: 3000,
            },
          ],
          expectedSummary: 'unknown',
          expectedWarningCode: 'inactive_payment_order',
        },
        {
          extId: `${prefix}_pay_5d29_mixed_card_sbp`,
          orders: [
            {
              status: true,
              cash: false,
              legacy_order: { _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID, meta: null },
              sum: 1500,
            },
            {
              status: true,
              cash: false,
              legacy_order: {
                _store: CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID,
                meta: { paymentMethod: 'sberbank' },
              },
              sum: 1500,
            },
          ],
          expectedSummary: 'mixed',
          expectedWarningCode: null,
        },
      ];

      const rawIdByExt = new Map<string, string>();
      for (let i = 0; i < cases.length; i += 1) {
        const c = cases[i]!;
        const rawId = await seedRawDoc(txDb, {
          syncRunId,
          entityType: 'sale',
          externalId: c.extId,
          offsetMs: 100 + i * 10,
          rawPayload: {
            id: c.extId,
            tags: 'sales',
            status: 'completed',
            total_price: 3000,
            timeline: { processed_at: tPre },
            references: { store: warehouseExtId },
            customer: { id: sysCustomerExtId },
            orders: c.orders,
            line_items: [{ id: product1ExtId, quantity: -1, price: 3000, total_price: 3000 }],
          },
        });
        rawIdByExt.set(c.extId, rawId);
      }

      const docSvc = new CloudShopDocumentNormalizerService({ repository: repo });
      const res = await docSvc.normalizeSales({ batchSize: 50, maxBatches: 1 });
      assert.equal(res.scanned, 9);
      assert.equal(res.processed, 6); // mixed, cash, card, 5d29_sbp, 5d29_card, 5d29_mixed_card_sbp
      assert.equal(res.warnings, 3); // inactive, null_cash, 5d29_unpaid_sber
      assert.equal(res.failed, 0);

      const saleRows = await txDb
        .select()
        .from(schema.sales)
        .where(
          and(
            eq(schema.sales.source, 'cloudshop'),
            inArray(schema.sales.externalId, cases.map((c) => c.extId)),
          ),
        );
      const byExt = new Map(saleRows.map((s) => [s.externalId!, s]));

      for (const c of cases) {
        assert.equal(byExt.get(c.extId)?.paymentMethodSummary, c.expectedSummary);
        const imp = await repo.getLatestImportResult(rawIdByExt.get(c.extId)!);
        if (c.expectedWarningCode) {
          assert.equal(imp?.processingStatus, 'warning');
          const codes = ((imp?.warnings as Array<{ code: string }>) ?? []).map((w) => w.code);
          assert.ok(codes.includes(c.expectedWarningCode));
        } else {
          assert.equal(imp?.processingStatus, 'processed');
        }
      }
    });
  });

  test('Batch optimization scales in O(1) SQL queries while preserving immutability, error isolation, pre/post baseline ledger, price history, and idempotency', async (t) => {
    if (!testDb) {
      t.skip('STAGE1_TEST_DB_NAME not set');
      return;
    }

    await withIsolatedRolledBackDocDb(async (ctx) => {
      const {
        txDb,
        repo,
        syncRunId,
        prefix,
        warehouseId,
        warehouseExtId,
        product1Id,
        product1ExtId,
        product2Id,
        product2ExtId,
        realCustomerExtId,
        baselineTs,
      } = ctx;

      const tPre = new Date(baselineTs.getTime() - 120_000).toISOString();
      const tPost = new Date(baselineTs.getTime() + 120_000).toISOString();

      // Seed 25 sales: first 15 pre-baseline (must NOT mutate ledger), next 10 post-baseline (p1 -1 each => ledger -10)
      const saleBatchCount = 25;
      for (let i = 0; i < saleBatchCount; i += 1) {
        await seedRawDoc(txDb, {
          syncRunId,
          entityType: 'sale',
          externalId: `${prefix}_bsale_${i}`,
          offsetMs: 100 + i * 10,
          rawPayload: {
            id: `${prefix}_bsale_${i}`,
            tags: 'sales',
            number: `BS-${i}`,
            status: 'completed',
            total_price: 3000,
            timeline: { processed_at: i < 15 ? tPre : tPost },
            references: { store: warehouseExtId },
            customer: { id: realCustomerExtId },
            orders: [{ status: true, cash: true, sum: 3000 }],
            line_items: [{ id: product1ExtId, quantity: -1, price: 3000, total_price: 3000 }],
            ...(i === saleBatchCount - 1
              ? {
                  inventory_movements: [
                    { qty: -1, qty_before: 10, qty_after: 9, price: 3000, cost: 1234.56 },
                  ],
                }
              : {}),
          },
        });
      }

      // Add a 26th record in the SAME batch mutating bsale_0 (triggers wave 2 + BR-003/BR-086 posted immutability!)
      const immutableMutRawId = await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: `${prefix}_bsale_0`,
        offsetMs: 500,
        rawPayload: {
          id: `${prefix}_bsale_0`,
          tags: 'sales',
          number: 'BS-0-MUTATED',
          status: 'completed',
          total_price: 99999,
          timeline: { processed_at: tPre },
          references: { store: warehouseExtId },
          customer: { id: realCustomerExtId },
          orders: [{ status: true, cash: true, sum: 99999 }],
          line_items: [{ id: product1ExtId, quantity: -1, price: 99999, total_price: 99999 }],
        },
      });

      // Add a 27th record with missing inventory product (must fail cleanly in isolation without aborting the batch)
      const missingProdRawId = await seedRawDoc(txDb, {
        syncRunId,
        entityType: 'sale',
        externalId: `${prefix}_bsale_missing_prod`,
        offsetMs: 600,
        rawPayload: {
          id: `${prefix}_bsale_missing_prod`,
          tags: 'sales',
          status: 'completed',
          total_price: 500,
          timeline: { processed_at: tPost },
          references: { store: warehouseExtId },
          orders: [{ status: true, cash: true, sum: 500 }],
          line_items: [
            {
              id: `${prefix}_deleted_sku`,
              quantity: -1,
              price: 500,
              total_price: 500,
              legacy_line: { product: { type: 'inventory' } },
            },
          ],
        },
      });

      // Seed 10 purchases (5 pre-baseline, 5 post-baseline p2 +2 each => ledger +10) with ascending purchase prices
      for (let i = 0; i < 10; i += 1) {
        const docTime = new Date(
          (i < 5 ? baselineTs.getTime() - 600_000 : baselineTs.getTime() + 60_000) + i * 10_000,
        ).toISOString();
        const unitPrice = 500 + i * 50;
        await seedRawDoc(txDb, {
          syncRunId,
          entityType: 'purchase',
          externalId: `${prefix}_bpurch_${i}`,
          offsetMs: 700 + i * 10,
          rawPayload: {
            id: `${prefix}_bpurch_${i}`,
            number: `BP-${i}`,
            status: 'completed',
            total_price: unitPrice * 2,
            timeline: { processed_at: docTime },
            references: { store: warehouseExtId },
            source: { id: `${prefix}_sup_batch`, name: 'Batch Supplier', kind: 'suppliers' },
            line_items: [{ id: product2ExtId, quantity: 2, price: unitPrice, total_price: unitPrice * 2 }],
          },
        });
      }

      // Seed 5 post-baseline stock_changes (p1 +1, p2 -1 each)
      for (let i = 0; i < 5; i += 1) {
        await seedRawDoc(txDb, {
          syncRunId,
          entityType: 'stock_change',
          externalId: `${prefix}_bchg_${i}`,
          offsetMs: 900 + i * 10,
          rawPayload: {
            id: `${prefix}_bchg_${i}`,
            number: `BC-${i}`,
            status: 'completed',
            timeline: { processed_at: tPost },
            references: { store: warehouseExtId },
            line_items: [
              { id: product1ExtId, quantity: 1, price: 1000 },
              { id: product2ExtId, quantity: -1, price: 800 },
            ],
          },
        });
      }

      // Count SQL statements executed during normalizeSales (27 records across 2 waves)
      let salesQueryCount = 0;
      const txSession = (txDb as unknown as { session?: { prepareQuery?: (...args: unknown[]) => unknown } }).session;
      const originalPrepare = txSession?.prepareQuery?.bind(txSession);
      if (txSession && originalPrepare) {
        txSession.prepareQuery = (...args: unknown[]) => {
          salesQueryCount += 1;
          return originalPrepare(...args);
        };
      }

      const docSvc = new CloudShopDocumentNormalizerService({ repository: repo });
      const salesRes = await docSvc.normalizeSales({ batchSize: 50, maxBatches: 1 });

      // Restore prepareQuery wrapper before verification queries
      if (txSession && originalPrepare) {
        txSession.prepareQuery = originalPrepare;
      }

      assert.equal(salesRes.scanned, 27);
      assert.equal(salesRes.processed, 25);
      assert.equal(salesRes.warnings, 1); // immutableMutRawId
      assert.equal(salesRes.failed, 1); // missingProdRawId

      t.diagnostic(`Measured SQL queries for 27 sales (2 waves): ${salesQueryCount}`);

      // Previously 27 sales took ~350+ SQL queries; batched across 2 waves should stay <= 45!
      assert.ok(
        salesQueryCount > 0 && salesQueryCount <= 45,
        `Expected O(1) batched SQL queries (<= 45) for 27 sales, got ${salesQueryCount}`,
      );

      // Verify immutability (BR-003/BR-086): bsale_0 kept original total_amount = 3000.00!
      const bsale0 = (
        await txDb
          .select()
          .from(schema.sales)
          .where(
            and(
              eq(schema.sales.source, 'cloudshop'),
              eq(schema.sales.externalId, `${prefix}_bsale_0`),
            ),
          )
      )[0]!;
      assert.equal(bsale0.totalAmount, '3000.00');

      const immRes = await repo.getLatestImportResult(immutableMutRawId);
      assert.equal(immRes?.processingStatus, 'warning');
      assert.ok(
        ((immRes?.warnings as Array<{ code: string }>) ?? []).some(
          (w) => w.code === 'posted_document_payload_changed',
        ),
      );
      assert.equal((await repo.getLatestImportResult(missingProdRawId))?.errorCode, 'product_not_found');

      // Run purchases and stock_changes batches
      const purchRes = await docSvc.normalizePurchases({ batchSize: 50, maxBatches: 1 });
      assert.equal(purchRes.scanned, 10);
      assert.equal(purchRes.processed, 10);
      assert.equal(purchRes.failed, 0);

      const chgRes = await docSvc.normalizeStockChanges({ batchSize: 50, maxBatches: 1 });
      assert.equal(chgRes.scanned, 5);
      assert.equal(chgRes.processed, 5);
      assert.equal(chgRes.failed, 0);

      // Verify inventory_balances.ledger_qty accuracy (only post-baseline movements mutate ledger_qty!):
      // p1: initial 10 - 10 (post-baseline sales) + 5 (post-baseline stock_changes) = 5
      // p2: initial 10 + 10 (5 post-baseline purchases * 2) - 5 (post-baseline stock_changes) = 15
      const ledgers = await txDb
        .select()
        .from(schema.inventoryBalances)
        .where(
          and(
            eq(schema.inventoryBalances.warehouseId, warehouseId),
            inArray(schema.inventoryBalances.productId, [product1Id, product2Id]),
          ),
        );
      const ledgerByProd = new Map(ledgers.map((l) => [l.productId, Number(l.ledgerQty)]));
      assert.equal(ledgerByProd.get(product1Id), 5);
      assert.equal(ledgerByProd.get(product2Id), 15);

      // Verify product1 last_cost = 1234.56 (from sale inventory_movements.cost) & price history
      const p1Row = (
        await txDb.select().from(schema.products).where(eq(schema.products.id, product1Id))
      )[0]!;
      assert.equal(p1Row.lastCost, '1234.56');

      const p1CostHist = await txDb
        .select()
        .from(schema.productPriceHistory)
        .where(
          and(
            eq(schema.productPriceHistory.productId, product1Id),
            eq(schema.productPriceHistory.priceType, 'cost'),
          ),
        );
      assert.equal(p1CostHist.length, 1);
      assert.equal(p1CostHist[0]!.price, '1234.56');

      // Verify product2 purchase price history (10 distinct ascending prices) and last_purchase_price = 950.00
      const p2Row = (
        await txDb.select().from(schema.products).where(eq(schema.products.id, product2Id))
      )[0]!;
      assert.equal(p2Row.lastPurchasePrice, '950.00');
      assert.equal(p2Row.lastCost, null);

      const p2PriceHist = await txDb
        .select()
        .from(schema.productPriceHistory)
        .where(
          and(
            eq(schema.productPriceHistory.productId, product2Id),
            eq(schema.productPriceHistory.priceType, 'purchase'),
          ),
        );
      assert.equal(p2PriceHist.length, 10);

      // Idempotent re-run from epoch cursor: all 10 purchases must be skipped_unchanged
      await repo.saveNormalizationCursor('normalize_purchases', {
        normalizerVersion: '1.4.0',
        lastProcessedReceivedAtIso: TEST_EPOCH_CURSOR,
        lastProcessedRawId: ZERO_UUID,
        lastRunAtIso: TEST_EPOCH_CURSOR,
      });
      const purchRerun = await docSvc.normalizePurchases({ batchSize: 50, maxBatches: 1 });
      assert.equal(purchRerun.scanned, 10);
      assert.equal(purchRerun.processed, 0);
      assert.equal(purchRerun.skippedUnchanged, 10);
      assert.equal(purchRerun.failed, 0);
    });
  });
});
