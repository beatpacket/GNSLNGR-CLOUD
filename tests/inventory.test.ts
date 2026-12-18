import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_ROLE_PERMISSIONS,
  inventoryBalancesQuerySchema,
  inventoryDiscrepanciesQuerySchema,
  inventoryMovementsQuerySchema,
  type InventoryBalanceListItem,
  type InventoryDiscrepancyItem,
  type InventoryMovementItem,
  type InventorySummaryResponse,
} from '../shared/index.ts';
import { inventoryRouter } from '../backend/src/api/routes/inventory.routes.ts';
import { requirePermission } from '../backend/src/api/middleware/auth.middleware.ts';
import type { InventoryBalanceDetailRepoRecord } from '../backend/src/repositories/inventory.repository.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  getInventoryBalanceDetail,
  getInventoryBalancesList,
  getInventoryDiscrepanciesList,
  getInventoryMovementsList,
  getInventorySummary,
  type InventoryServiceDeps,
} from '../backend/src/services/inventory.service.ts';

const WAREHOUSE_ID = '263cbdad-4bae-4efc-833a-d89c47050552';
const PRODUCT_ID = '11111111-1111-4111-8111-111111111111';
const BALANCE_ID = '22222222-2222-4222-8222-222222222222';
const SNAPSHOT_ID = '7c533ec2-e063-4edf-89a1-c094b77d84fd';
const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const MOVEMENT_ID = '44444444-4444-4444-8444-444444444444';
const DISCREPANCY_ID = '55555555-5555-4555-8555-555555555555';

function sampleMovement(): InventoryMovementItem {
  return {
    id: MOVEMENT_ID,
    occurredAt: '2026-12-17T15:00:00.000Z',
    receivedAt: '2026-12-17T15:01:00.000Z',
    warehouseId: WAREHOUSE_ID,
    warehouseName: 'Стрелковый клуб "ГАНСЛИНГЕР"',
    productId: PRODUCT_ID,
    productName: 'Крага Centershot 33 см',
    productSku: 'CR-33',
    productExternalCode: '00691',
    productUnit: 'pcs',
    movementType: 'sale',
    direction: 'out',
    qtyDelta: '-1.000',
    unitPrice: '1950.00',
    unitCost: '950.00',
    costSource: 'cloudshop_movement',
    documentType: 'sale',
    documentId: DOCUMENT_ID,
    documentNumber: 'S-1001',
    documentDate: '2026-12-17T15:00:00.000Z',
    documentStatus: 'posted',
    source: 'cloudshop',
    externalId: 'ext-mov-1',
    externalKeyKind: 'native_movement_id',
    externalQtyBefore: '5.000',
    externalQtyAfter: '4.000',
  };
}

function sampleDiscrepancy(): InventoryDiscrepancyItem {
  return {
    id: DISCREPANCY_ID,
    stream: 'ledger_reconciliation',
    severity: 'warning',
    status: 'open',
    probableCause: 'movement_chain_gap',
    warehouseId: WAREHOUSE_ID,
    warehouseName: 'Стрелковый клуб "ГАНСЛИНГЕР"',
    productId: PRODUCT_ID,
    productName: 'Крага Centershot 33 см',
    productSku: 'CR-33',
    productExternalCode: '00691',
    productUnit: 'pcs',
    productIsActive: true,
    productIsDeletedExternally: false,
    expectedQty: '6.000',
    actualQty: '7.000',
    deficitQty: '-1.000',
    detectedAt: '2026-12-18T10:19:33.000Z',
    resolvedAt: null,
    resolutionNote: null,
    relatedMovement: {
      id: MOVEMENT_ID,
      occurredAt: '2026-12-17T15:00:00.000Z',
      movementType: 'sale',
      qtyDelta: '-1.000',
      externalQtyBefore: '7.000',
      externalQtyAfter: '6.000',
      source: 'cloudshop',
      externalId: 'ext-mov-1',
      documentType: 'sale',
      documentId: DOCUMENT_ID,
      documentNumber: 'S-1001',
    },
    relatedOrderId: null,
    relatedReservationId: null,
  };
}

function createStubDeps(overrides: Partial<InventoryServiceDeps> = {}): InventoryServiceDeps {
  const sampleUnknownBalance: InventoryBalanceListItem = {
    id: BALANCE_ID,
    warehouseId: WAREHOUSE_ID,
    warehouseName: 'Стрелковый клуб "ГАНСЛИНГЕР"',
    productId: PRODUCT_ID,
    productName: 'Доска разделочная Victorinox',
    sku: null,
    externalCode: '00999',
    primaryBarcode: '2000999000001',
    unit: 'pcs',
    productIsActive: true,
    productIsDeletedExternally: false,
    physicalQty: null,
    ledgerQty: null,
    diffQty: null,
    reservedQty: '0.000',
    pendingExternalOutflowQty: '0.000',
    isStockUnknown: true,
    externalSyncStatus: 'unknown',
    externalSyncNote: 'CloudShop returned stock: [] without resolved detailed store map',
    externalSyncedAt: '2026-12-17T14:42:59.023Z',
    updatedAt: '2026-12-17T14:42:59.023Z',
    openDiscrepanciesCount: 0,
  };

  const sampleSummary: InventorySummaryResponse = {
    warehouses: [
      {
        id: WAREHOUSE_ID,
        code: 'cloudshop_main',
        name: 'Стрелковый клуб "ГАНСЛИНГЕР"',
        address: null,
        isDefault: true,
        isActive: true,
        source: 'cloudshop',
        externalId: '5d29ab510bd70c0fae06f8eb',
        balancesCount: 3886,
        physicalQtyTotal: '13345.000',
        ledgerQtyTotal: '13342.000',
        unknownStockCount: 41,
        negativeStockCount: 8,
        mismatchCount: 3,
      },
    ],
    totals: {
      balancesCount: 3886,
      inStockCount: 1321,
      zeroStockCount: 2516,
      negativeStockCount: 8,
      unknownStockCount: 41,
      mismatchCount: 3,
      physicalQtyTotal: '13345.000',
      ledgerQtyTotal: '13342.000',
      reservedQtyTotal: '0.000',
      pendingExternalOutflowQtyTotal: '0.000',
      movementsCount: 72490,
      openDiscrepanciesCount: 1161,
      openChainGapsCount: 1158,
      openBalanceMismatchesCount: 3,
    },
    activeBaseline: {
      id: SNAPSHOT_ID,
      snapshotType: 'initial_cloudshop',
      status: 'completed',
      source: 'cloudshop',
      startedAt: '2026-12-17T14:42:33.579Z',
      completedAt: '2026-12-17T14:42:59.023Z',
      sourcePaginationCompleted: true,
      isComplete: true,
      isActiveBaseline: true,
      expectedItemsCount: 3886,
      processedItemsCount: 3886,
      validItemsCount: 3845,
      unknownStockItemsCount: 41,
      missingItemsCount: 0,
      errorItemsCount: 0,
      note: 'Stage 1.7 initial CloudShop stock snapshot',
      warehouses: [{ id: WAREHOUSE_ID, name: 'Стрелковый клуб "ГАНСЛИНГЕР"' }],
    },
    snapshots: [],
    lastReconciliationAt: '2026-12-18T10:19:33.000Z',
    movementTypeCounts: [{ movementType: 'sale', count: 50694 }],
    discrepancyCauseCounts: [
      { probableCause: 'movement_chain_gap', openCount: 1158, totalCount: 1158 },
      { probableCause: 'physical_vs_ledger_mismatch', openCount: 3, totalCount: 3 },
    ],
  };

  const sampleDetail: InventoryBalanceDetailRepoRecord = {
    id: BALANCE_ID,
    warehouse: {
      id: WAREHOUSE_ID,
      code: 'cloudshop_main',
      name: 'Стрелковый клуб "ГАНСЛИНГЕР"',
      source: 'cloudshop',
      externalId: '5d29ab510bd70c0fae06f8eb',
    },
    product: {
      id: PRODUCT_ID,
      name: 'Крага Centershot 33 см',
      sku: 'CR-33',
      externalCode: '00691',
      pluCode: null,
      primaryBarcode: '2000691000004',
      unit: 'pcs',
      categoryName: 'Аксессуары',
      isActive: true,
      isDeletedExternally: false,
    },
    physicalQty: '27.000',
    ledgerQty: '26.000',
    diffQty: '1.000',
    reservedQty: '0.000',
    pendingExternalOutflowQty: '0.000',
    isStockUnknown: false,
    externalSyncStatus: 'ok',
    externalSyncNote: null,
    externalSyncedAt: '2026-12-17T14:42:59.023Z',
    updatedAt: '2026-12-17T14:42:59.023Z',
    baselineItem: {
      snapshotId: SNAPSHOT_ID,
      snapshotType: 'initial_cloudshop',
      snapshotSource: 'cloudshop',
      snapshotCompletedAt: '2026-12-17T14:42:59.023Z',
      captureStatus: 'ok',
      qty: '27.000',
      unitCost: '950.00',
      note: null,
    },
    postBaselineSummary: {
      movementsCount: 1,
      netQtyDelta: '-1.000',
      firstOccurredAt: '2026-12-17T15:00:00.000Z',
      lastOccurredAt: '2026-12-17T15:00:00.000Z',
    },
    recentMovements: [sampleMovement()],
    movementsTotal: 1,
    discrepancies: [sampleDiscrepancy()],
    discrepanciesTotal: 1,
  };

  return {
    getInventorySummaryData: async () => sampleSummary,
    listInventoryBalances: async () => ({ items: [sampleUnknownBalance], total: 41 }),
    getInventoryBalanceById: async () => sampleDetail,
    listInventoryMovements: async () => ({ items: [sampleMovement()], total: 1 }),
    listInventoryDiscrepancies: async () => ({ items: [sampleDiscrepancy()], total: 1158 }),
    ...overrides,
  };
}

describe('Inventory query validation contracts (Stage 2A.3)', () => {
  it('applies safe defaults and enforces pageSize <= 100 for balances, movements, and discrepancies', () => {
    const balDefaults = inventoryBalancesQuerySchema.parse({});
    assert.equal(balDefaults.stockState, 'all');
    assert.equal(balDefaults.onlyWithDiscrepancies, false);
    assert.equal(balDefaults.sortBy, 'name');
    assert.equal(balDefaults.sortDir, 'asc');
    assert.equal(balDefaults.page, 1);
    assert.equal(balDefaults.pageSize, 25);

    const balCustom = inventoryBalancesQuerySchema.parse({
      q: '  Крага  ',
      warehouseId: WAREHOUSE_ID,
      stockState: 'negative',
      onlyWithDiscrepancies: 'true',
      sortBy: 'diff_qty',
      sortDir: 'desc',
      page: '2',
      pageSize: '50',
    });
    assert.equal(balCustom.q, 'Крага');
    assert.equal(balCustom.onlyWithDiscrepancies, true);
    assert.equal(balCustom.stockState, 'negative');
    assert.equal(balCustom.page, 2);
    assert.equal(balCustom.pageSize, 50);

    assert.equal(inventoryBalancesQuerySchema.safeParse({ pageSize: '500' }).success, false);
    assert.equal(
      inventoryBalancesQuerySchema.safeParse({ warehouseId: 'not-a-uuid' }).success,
      false,
    );

    const movDefaults = inventoryMovementsQuerySchema.parse({});
    assert.equal(movDefaults.direction, 'all');
    assert.equal(movDefaults.sortBy, 'occurred_at');
    assert.equal(movDefaults.sortDir, 'desc');
    assert.equal(movDefaults.pageSize, 25);

    // Date range validation
    assert.equal(
      inventoryMovementsQuerySchema.safeParse({
        dateFrom: '2026-12-18',
        dateTo: '2026-12-01',
      }).success,
      false,
    );
    assert.equal(
      inventoryMovementsQuerySchema.safeParse({ dateFrom: '2026-02-31' }).success,
      false,
    );
    assert.equal(
      inventoryMovementsQuerySchema.safeParse({
        dateFrom: '2026-01-01',
        dateTo: '2026-12-18',
        direction: 'out',
        movementType: 'sale',
      }).success,
      true,
    );

    const discDefaults = inventoryDiscrepanciesQuerySchema.parse({});
    assert.equal(discDefaults.status, 'all');
    assert.equal(discDefaults.stream, 'all');
    assert.equal(discDefaults.severity, 'all');
    assert.equal(discDefaults.probableCause, undefined);

    assert.equal(
      inventoryDiscrepanciesQuerySchema.safeParse({ probableCause: 'movement_chain_gap' }).success,
      true,
    );
    assert.equal(
      inventoryDiscrepanciesQuerySchema.safeParse({ probableCause: "bad'; DROP TABLE" }).success,
      false,
    );
  });
});

describe('Inventory service behavior, unknown handling & RBAC (Stage 2A.3)', () => {
  it('returns summary, balances pagination, and preserves stock_unknown as null quantities (never 0)', async () => {
    const deps = createStubDeps();
    const summary = await getInventorySummary(deps);
    assert.equal(summary.totals.unknownStockCount, 41);
    assert.equal(summary.totals.physicalQtyTotal, '13345.000');
    assert.equal(summary.totals.ledgerQtyTotal, '13342.000');
    assert.equal(summary.activeBaseline?.snapshotType, 'initial_cloudshop');

    const query = inventoryBalancesQuerySchema.parse({
      stockState: 'unknown',
      page: 1,
      pageSize: 25,
    });
    const list = await getInventoryBalancesList(query, deps);
    assert.equal(list.pagination.total, 41);
    assert.equal(list.pagination.totalPages, 2);
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0]?.isStockUnknown, true);
    assert.equal(list.items[0]?.physicalQty, null);
    assert.equal(list.items[0]?.ledgerQty, null);
    assert.equal(list.items[0]?.diffQty, null);
  });

  it('masks movement and baseline unitCost for seller role while allowing owner and warehouse', async () => {
    const deps = createStubDeps();
    const movQuery = inventoryMovementsQuerySchema.parse({ direction: 'out' });

    const ownerMovements = await getInventoryMovementsList(
      movQuery,
      DEFAULT_ROLE_PERMISSIONS.owner,
      deps,
    );
    assert.equal(ownerMovements.costVisible, true);
    assert.equal(ownerMovements.items[0]?.unitCost, '950.00');
    assert.equal(ownerMovements.items[0]?.costSource, 'cloudshop_movement');

    const warehouseMovements = await getInventoryMovementsList(
      movQuery,
      DEFAULT_ROLE_PERMISSIONS.warehouse,
      deps,
    );
    assert.equal(warehouseMovements.costVisible, true);
    assert.equal(warehouseMovements.items[0]?.unitCost, '950.00');

    const sellerMovements = await getInventoryMovementsList(
      movQuery,
      DEFAULT_ROLE_PERMISSIONS.seller,
      deps,
    );
    assert.equal(sellerMovements.costVisible, false);
    assert.equal(sellerMovements.items[0]?.unitCost, null);
    assert.equal(sellerMovements.items[0]?.costSource, null);

    const sellerDetail = await getInventoryBalanceDetail(
      BALANCE_ID,
      DEFAULT_ROLE_PERMISSIONS.seller,
      deps,
    );
    assert.equal(sellerDetail.costVisible, false);
    assert.equal(sellerDetail.baselineItem?.unitCost, null);
    assert.equal(sellerDetail.recentMovements[0]?.unitCost, null);

    const ownerDetail = await getInventoryBalanceDetail(
      BALANCE_ID,
      DEFAULT_ROLE_PERMISSIONS.owner,
      deps,
    );
    assert.equal(ownerDetail.costVisible, true);
    assert.equal(ownerDetail.baselineItem?.unitCost, '950.00');
    assert.equal(ownerDetail.recentMovements[0]?.unitCost, '950.00');
  });

  it('returns 400 on invalid balance UUID and 404 when balance does not exist', async () => {
    await assert.rejects(
      () => getInventoryBalanceDetail('bad-id', DEFAULT_ROLE_PERMISSIONS.owner, createStubDeps()),
      (err: unknown) =>
        err instanceof AppError && err.statusCode === 400 && err.code === 'INVALID_BALANCE_ID',
    );

    await assert.rejects(
      () =>
        getInventoryBalanceDetail(BALANCE_ID, DEFAULT_ROLE_PERMISSIONS.owner, {
          ...createStubDeps(),
          getInventoryBalanceById: async () => null,
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 404 &&
        err.code === 'INVENTORY_BALANCE_NOT_FOUND',
    );
  });

  it('propagates discrepancy filters and calculates pagination cleanly', async () => {
    let capturedCause: string | undefined;
    const deps = createStubDeps({
      listInventoryDiscrepancies: async (params) => {
        capturedCause = params.probableCause;
        return { items: [sampleDiscrepancy()], total: 1158 };
      },
    });

    const query = inventoryDiscrepanciesQuerySchema.parse({
      status: 'open',
      probableCause: 'movement_chain_gap',
      page: 2,
      pageSize: 50,
    });
    const res = await getInventoryDiscrepanciesList(query, deps);
    assert.equal(capturedCause, 'movement_chain_gap');
    assert.equal(res.pagination.total, 1158);
    assert.equal(res.pagination.totalPages, 24);
    assert.equal(res.applied.probableCause, 'movement_chain_gap');
    assert.equal(res.items[0]?.relatedMovement?.documentNumber, 'S-1001');
  });

  it('enforces strict READ-ONLY routes, auth guard, and inventory.read RBAC permission', async () => {
    // Finance role does NOT have inventory.read; owner/admin/manager/seller/warehouse do
    assert.equal(DEFAULT_ROLE_PERMISSIONS.finance.includes('inventory.read'), false);
    assert.equal(DEFAULT_ROLE_PERMISSIONS.owner.includes('inventory.read'), true);
    assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.includes('inventory.read'), true);
    assert.equal(DEFAULT_ROLE_PERMISSIONS.manager.includes('inventory.read'), true);
    assert.equal(DEFAULT_ROLE_PERMISSIONS.warehouse.includes('inventory.read'), true);
    assert.equal(DEFAULT_ROLE_PERMISSIONS.seller.includes('inventory.read'), true);

    // requirePermission rejects unauthenticated requests with 401 without touching DB
    const guard = requirePermission('inventory.read');
    let unauthErr: unknown = null;
    await guard({} as never, {} as never, (err?: unknown) => {
      unauthErr = err ?? null;
    });
    assert.ok(unauthErr instanceof AppError);
    assert.equal(unauthErr.statusCode, 401);
    assert.equal(unauthErr.code, 'UNAUTHORIZED');

    // requirePermission passes authorized warehouse user cleanly
    let allowedErr: unknown = 'not-called';
    await guard(
      { authUser: { permissions: [...DEFAULT_ROLE_PERMISSIONS.warehouse] } } as never,
      {} as never,
      (err?: unknown) => {
        allowedErr = err ?? null;
      },
    );
    assert.equal(allowedErr, null);

    // Router mounts requireAuth + permission middleware and registers strictly 5 GET-only routes
    const stack = (
      inventoryRouter as unknown as {
        stack: Array<{
          name?: string;
          route?: { path: string; methods: Record<string, boolean> };
        }>;
      }
    ).stack;
    const middlewares = stack.filter((layer) => !layer.route);
    assert.ok(middlewares.length >= 2);
    assert.equal(middlewares[0]?.name, 'requireAuth');

    const routes = stack.filter((layer) => Boolean(layer.route)).map((layer) => layer.route!);
    assert.equal(routes.length, 5);
    assert.deepEqual(
      routes.map((r) => r.path),
      ['/summary', '/balances', '/balances/:id', '/movements', '/discrepancies'],
    );
    for (const route of routes) {
      assert.deepEqual(Object.keys(route.methods), ['get']);
    }
  });
});
