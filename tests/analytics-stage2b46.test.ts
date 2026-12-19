import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  DEFAULT_ROLE_PERMISSIONS,
  NAV_SECTIONS,
} from '../shared/rbac.ts';
import type { AuthUser } from '../shared/types.ts';
import {
  UNMET_DEMAND_WRITE_ROLES,
  createUnmetDemandBodySchema,
  listUnmetDemandQuerySchema,
} from '../shared/analytics-stage2b46.ts';
import {
  buildStockContext,
  computeUnmetDemandMetrics,
  isEntryComplete,
  resolveEffectiveUnitPrice,
  type UnmetDemandMetricSourceRow,
} from '../backend/src/services/missed-demand-calculator.ts';
import {
  getMissedDemandList,
  getMissedDemandSummary,
  hasUnmetDemandReadAccess,
  hasUnmetDemandWriteRole,
  recordMissedDemandEntry,
} from '../backend/src/services/missed-demand.service.ts';
import type { QueryResultRow } from 'pg';
import { pool } from '../backend/src/infrastructure/database/pool.ts';

async function querySql<T extends QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await pool.query<T>(text, params);
  return result.rows;
}

after(async () => {
  await pool.end();
});

test('1. D-09 Zod schema accepts empty {}, undefined, and blank strings with zero mandatory fields', () => {
  const emptyObj = createUnmetDemandBodySchema.parse({});
  assert.equal(emptyObj.productId, null);
  assert.equal(emptyObj.freeTextQuery, null);
  assert.equal(emptyObj.categoryId, null);
  assert.equal(emptyObj.requestedQty, null);
  assert.equal(emptyObj.reasonCode, null);
  assert.equal(emptyObj.analogOutcome, null);
  assert.equal(emptyObj.channel, null);
  assert.equal(emptyObj.estimatedUnitPrice, null);

  const undefinedBody = createUnmetDemandBodySchema.parse(undefined);
  assert.equal(undefinedBody.productId, null);

  const blankStrings = createUnmetDemandBodySchema.parse({
    productId: '',
    categoryId: '  ',
    freeTextQuery: '   ',
    requestedQty: '',
    reasonCode: '',
    analogOutcome: '',
    offeredProductId: '',
    channel: '',
    comment: '  ',
    estimatedUnitPrice: '',
  });
  assert.equal(blankStrings.productId, null);
  assert.equal(blankStrings.freeTextQuery, null);
  assert.equal(blankStrings.requestedQty, null);
  assert.equal(blankStrings.estimatedUnitPrice, null);

  const commaDecimal = createUnmetDemandBodySchema.parse({
    requestedQty: '2,5',
    estimatedUnitPrice: '1990,50',
  });
  assert.equal(commaDecimal.requestedQty, 2.5);
  assert.equal(commaDecimal.estimatedUnitPrice, 1990.5);

  const listDefaults = listUnmetDemandQuerySchema.parse({});
  assert.equal(listDefaults.page, 1);
  assert.equal(listDefaults.pageSize, 25);
});

test('2. Pure calculator accurately separates UnmetRequestsCount, AnalogAcceptanceRate, and EstimatedLostRevenue', () => {
  const rows: UnmetDemandMetricSourceRow[] = [
    // Empty 1-click entry (incomplete, no reason, no price)
    {
      id: '00000000-0000-0000-0000-000000000001',
      warehouseId: 'wh-1',
      productId: null,
      productName: null,
      productSku: null,
      productRetailPrice: null,
      categoryId: null,
      categoryName: null,
      freeTextQuery: null,
      requestedQty: null,
      reasonCode: null,
      analogOutcome: null,
      offeredProductId: null,
      channel: 'retail_store',
      comment: null,
      estimatedUnitPrice: null,
    },
    // Catalog product accepted analog -> MUST be excluded from EstimatedLostRevenue
    {
      id: '00000000-0000-0000-0000-000000000002',
      warehouseId: 'wh-1',
      productId: 'prod-1',
      productName: 'Товар А',
      productSku: 'SKU-A',
      productRetailPrice: 5000,
      categoryId: 'cat-1',
      categoryName: 'Оптика',
      freeTextQuery: null,
      requestedQty: 2,
      reasonCode: 'out_of_stock',
      analogOutcome: 'accepted',
      offeredProductId: 'prod-2',
      channel: 'retail_store',
      comment: null,
      estimatedUnitPrice: null,
    },
    // Catalog product rejected analog -> included in revenue (2 * 3000 = 6000)
    {
      id: '00000000-0000-0000-0000-000000000003',
      warehouseId: 'wh-1',
      productId: 'prod-3',
      productName: 'Товар Б',
      productSku: 'SKU-B',
      productRetailPrice: 3000,
      categoryId: 'cat-1',
      categoryName: 'Оптика',
      freeTextQuery: null,
      requestedQty: 2,
      reasonCode: 'out_of_stock',
      analogOutcome: 'rejected',
      offeredProductId: 'prod-2',
      channel: 'phone',
      comment: null,
      estimatedUnitPrice: null,
    },
    // Free-text query with explicit estimated price and NULL qty -> assumes qty=1 (1 * 1500 = 1500)
    {
      id: '00000000-0000-0000-0000-000000000004',
      warehouseId: 'wh-1',
      productId: null,
      productName: null,
      productSku: null,
      productRetailPrice: null,
      categoryId: 'cat-2',
      categoryName: 'Аксессуары',
      freeTextQuery: 'Ремень тактический',
      requestedQty: null,
      reasonCode: 'not_in_assortment',
      analogOutcome: 'not_offered',
      offeredProductId: null,
      channel: 'online_chat',
      comment: null,
      estimatedUnitPrice: 1500,
    },
    // Product with unknown/0 price and 'unknown' analog outcome -> excluded from AnalogAcceptanceRate denominator & NOT treated as 0 revenue
    {
      id: '00000000-0000-0000-0000-000000000005',
      warehouseId: 'wh-1',
      productId: 'prod-4',
      productName: 'Товар без цены',
      productSku: 'SKU-C',
      productRetailPrice: 0,
      categoryId: null,
      categoryName: null,
      freeTextQuery: null,
      requestedQty: 3,
      reasonCode: 'waiting_delivery',
      analogOutcome: 'unknown',
      offeredProductId: null,
      channel: 'retail_store',
      comment: null,
      estimatedUnitPrice: null,
    },
  ];

  const metrics = computeUnmetDemandMetrics(rows);

  assert.equal(metrics.unmetRequestsCount.total, 5);
  assert.equal(metrics.unmetRequestsCount.completeEntriesCount, 4);
  assert.equal(metrics.unmetRequestsCount.incompleteEntriesCount, 1);
  assert.equal(metrics.unmetRequestsCount.withoutReasonCount, 1);
  assert.equal(metrics.unmetRequestsCount.withoutProductCount, 2);
  assert.equal(metrics.unmetRequestsCount.withCatalogProductCount, 3);
  assert.equal(metrics.unmetRequestsCount.withFreeTextCount, 1);

  // AnalogAcceptanceRate: 1 accepted / (1 accepted + 1 rejected) = 50%; unknown/not_offered/null excluded from denominator
  assert.equal(metrics.analogAcceptanceRate.acceptedCount, 1);
  assert.equal(metrics.analogAcceptanceRate.rejectedCount, 1);
  assert.equal(metrics.analogAcceptanceRate.decidedCount, 2);
  assert.equal(metrics.analogAcceptanceRate.notOfferedCount, 1);
  assert.equal(metrics.analogAcceptanceRate.unknownOutcomeCount, 2);
  assert.equal(metrics.analogAcceptanceRate.acceptanceRatePct, 50);

  // EstimatedLostRevenue: 6000 + 1500 = 7500; accepted analog (10000) excluded; unknown/0 price not turned into 0
  assert.equal(metrics.estimatedLostRevenue.amountRub, 7500);
  assert.equal(metrics.estimatedLostRevenue.tag, 'estimated_not_revenue');
  assert.equal(metrics.estimatedLostRevenue.excludedAcceptedAnalogCount, 1);
  assert.equal(metrics.estimatedLostRevenue.pricedEntriesCount, 2);
  assert.equal(metrics.estimatedLostRevenue.unpricedEntriesCount, 2);
  assert.equal(metrics.estimatedLostRevenue.assumedDefaultQtyEntriesCount, 1);
  assert.equal(metrics.estimatedLostRevenue.coveragePct, 50);
});

test('3. Unknown price never turns into zero when all non-accepted entries lack price', () => {
  assert.equal(resolveEffectiveUnitPrice(null, 0), null);
  assert.equal(resolveEffectiveUnitPrice(null, -10), null);
  assert.equal(resolveEffectiveUnitPrice(1200, 900), 1200);

  const metrics = computeUnmetDemandMetrics([
    {
      id: '1',
      warehouseId: null,
      productId: null,
      productName: null,
      productSku: null,
      productRetailPrice: null,
      categoryId: null,
      categoryName: null,
      freeTextQuery: 'Редкий товар без цены',
      requestedQty: 2,
      reasonCode: 'not_in_assortment',
      analogOutcome: null,
      offeredProductId: null,
      channel: 'retail_store',
      comment: null,
      estimatedUnitPrice: null,
    },
  ]);

  assert.equal(metrics.estimatedLostRevenue.amountRub, null);
  assert.equal(metrics.estimatedLostRevenue.unpricedEntriesCount, 1);
  assert.equal(metrics.analogAcceptanceRate.acceptanceRatePct, null);
  assert.equal(isEntryComplete({
    productId: null,
    categoryId: null,
    freeTextQuery: null,
    reasonCode: null,
    offeredProductId: null,
    comment: null,
  }), false);
});

test('4. buildStockContext preserves NULL when inventory syncStatus is unknown or missing', () => {
  const missing = buildStockContext([]);
  assert.equal(missing.isUnknown, true);
  assert.equal(missing.totalAvailableQty, null);

  const unknown = buildStockContext([
    {
      warehouseId: 'wh-1',
      warehouseName: 'Склад 1',
      physicalQty: '0.000',
      reservedQty: '0.000',
      externalSyncStatus: 'unknown',
    },
  ]);
  assert.equal(unknown.isUnknown, true);
  assert.equal(unknown.totalPhysicalQty, null);
  assert.equal(unknown.totalAvailableQty, null);

  const known = buildStockContext([
    {
      warehouseId: 'wh-1',
      warehouseName: 'Склад 1',
      physicalQty: '5.000',
      reservedQty: '2.000',
      externalSyncStatus: 'synced',
    },
  ]);
  assert.equal(known.isUnknown, false);
  assert.equal(known.totalPhysicalQty, '5.000');
  assert.equal(known.totalReservedQty, '2.000');
  assert.equal(known.totalAvailableQty, '3.000');
});

test('5. RBAC enforces D-09 write roles (seller/manager/admin/owner) and read access without parallel auth', () => {
  assert.deepEqual(UNMET_DEMAND_WRITE_ROLES, ['seller', 'manager', 'admin', 'owner']);

  const navSection = NAV_SECTIONS.find((s) => s.id === 'missed-demand');
  assert.ok(navSection);
  assert.equal(navSection.path, '/missed-demand');
  assert.equal(navSection.permission, 'sales.read');

  for (const allowedRole of ['seller', 'manager', 'admin', 'owner'] as const) {
    assert.equal(hasUnmetDemandWriteRole([allowedRole]), true);
    assert.equal(
      hasUnmetDemandReadAccess({ permissions: [...DEFAULT_ROLE_PERMISSIONS[allowedRole]] }),
      true,
    );
  }

  assert.equal(hasUnmetDemandWriteRole(['warehouse']), false);
  assert.equal(hasUnmetDemandWriteRole(['finance']), false);
  assert.equal(
    hasUnmetDemandReadAccess({ permissions: [...DEFAULT_ROLE_PERMISSIONS.warehouse] }),
    false,
  );
  assert.equal(
    hasUnmetDemandReadAccess({ permissions: [...DEFAULT_ROLE_PERMISSIONS.finance] }),
    true,
  );
});

test('6. Live PostgreSQL round-trip: D-09 empty creation, auto-metadata, catalog link, audit_logs, and cleanup', async () => {
  const usersRows = await querySql<{ id: string; email: string; full_name: string }>(
    `SELECT id, email, full_name FROM users WHERE is_active = true ORDER BY created_at ASC LIMIT 1`,
  );
  assert.ok(usersRows.length > 0, 'Expected at least 1 active user in PostgreSQL');
  const actorRow = usersRows[0]!;
  const actor: AuthUser = {
    id: actorRow.id,
    email: actorRow.email,
    fullName: actorRow.full_name,
    phone: null,
    isActive: true,
    roles: [{ code: 'seller', name: 'Продавец' }],
    permissions: [...DEFAULT_ROLE_PERMISSIONS.seller],
    lastLoginAt: null,
  };

  const productRows = await querySql<{
    id: string;
    category_id: string | null;
    retail_price: string;
  }>(
    `SELECT id, category_id, retail_price::text AS retail_price
       FROM products
      WHERE is_active = true AND category_id IS NOT NULL AND retail_price > 0
      LIMIT 1`,
  );
  assert.ok(productRows.length > 0, 'Expected a priced active catalog product with category');
  const sampleProduct = productRows[0]!;

  const createdIds: string[] = [];

  try {
    // a) Completely empty body `{}` (D-09 1-click)
    const emptyCreated = await recordMissedDemandEntry({
      body: createUnmetDemandBodySchema.parse({}),
      actor,
      requestId: 'test-2b46-empty',
    });
    createdIds.push(emptyCreated.id);

    assert.equal(emptyCreated.createdByUserId, actor.id);
    assert.ok(emptyCreated.warehouseId, 'Auto warehouse_id should be resolved');
    assert.equal(emptyCreated.channel, 'retail_store');
    assert.equal(emptyCreated.productId, null);
    assert.equal(emptyCreated.freeTextQuery, null);
    assert.equal(emptyCreated.isComplete, false);

    // b) Product entry without categoryId -> backend auto-derives categoryId from product
    const productCreated = await recordMissedDemandEntry({
      body: createUnmetDemandBodySchema.parse({
        productId: sampleProduct.id,
        requestedQty: 2,
        reasonCode: 'out_of_stock',
        analogOutcome: 'rejected',
      }),
      actor,
      requestId: 'test-2b46-product',
    });
    createdIds.push(productCreated.id);

    assert.equal(productCreated.categoryId, sampleProduct.category_id);
    assert.ok(productCreated.productStock !== null);
    const expectedLineRev = Math.round(2 * Number(sampleProduct.retail_price) * 100) / 100;
    assert.equal(productCreated.estimatedLineLostRevenue, expectedLineRev);

    // c) Free-text + accepted analog -> excluded from estimated lost revenue
    const acceptedAnalogCreated = await recordMissedDemandEntry({
      body: createUnmetDemandBodySchema.parse({
        productId: sampleProduct.id,
        requestedQty: 1,
        reasonCode: 'out_of_stock',
        analogOutcome: 'accepted',
        channel: 'phone',
      }),
      actor,
      requestId: 'test-2b46-accepted',
    });
    createdIds.push(acceptedAnalogCreated.id);
    assert.equal(acceptedAnalogCreated.estimatedLineLostRevenue, null);

    // d) Free-text only entry
    const freeTextCreated = await recordMissedDemandEntry({
      body: createUnmetDemandBodySchema.parse({
        freeTextQuery: 'Тестовый свободный запрос 2B.4.6',
        estimatedUnitPrice: 2500,
      }),
      actor,
      requestId: 'test-2b46-freetext',
    });
    createdIds.push(freeTextCreated.id);
    assert.equal(freeTextCreated.estimatedLineLostRevenue, 2500);

    // Check list & summary queries
    const listRes = await getMissedDemandList(
      listUnmetDemandQuerySchema.parse({ page: 1, pageSize: 20 }),
      actor,
    );
    const listedIds = new Set(listRes.items.map((item) => item.id));
    for (const id of createdIds) {
      assert.ok(listedIds.has(id), `Expected created entry ${id} in list response`);
    }

    const summaryRes = await getMissedDemandSummary({ productId: sampleProduct.id }, actor);
    assert.ok(summaryRes.summary.unmetRequestsCount.total >= 2);
    assert.ok(summaryRes.summary.analogAcceptanceRate.acceptedCount >= 1);
    assert.ok(summaryRes.summary.analogAcceptanceRate.rejectedCount >= 1);

    // Check audit_logs written
    const auditRows = await querySql<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM audit_logs
        WHERE action = 'missed_demand.entry_created'
          AND entity_id = ANY($1::uuid[])`,
      [createdIds],
    );
    assert.equal(Number(auditRows[0]?.count ?? '0'), createdIds.length);
  } finally {
    if (createdIds.length > 0) {
      await querySql(
        `DELETE FROM audit_logs WHERE entity_type = 'unmet_demand_entry' AND entity_id = ANY($1::uuid[])`,
        [createdIds],
      );
      await querySql(`DELETE FROM unmet_demand_entries WHERE id = ANY($1::uuid[])`, [createdIds]);
    }
  }
});

test('7. CloudShop safety flags remain READ ONLY (false) and schema_migrations includes 0008', async () => {
  const settings = await querySql<{ key: string; value: unknown }>(
    `SELECT key, value
       FROM system_settings
      WHERE key IN ('cloudshop_sync_enabled', 'cloudshop_mirror_images_enabled')`,
  );
  assert.equal(settings.length, 2);
  for (const row of settings) {
    assert.equal(row.value, false, `${row.key} must remain false`);
  }

  const migRows = await querySql<{ filename: string }>(
    `SELECT filename FROM schema_migrations WHERE filename = '0008_stage2b46_unmet_demand.sql'`,
  );
  assert.equal(migRows.length, 1);
});
