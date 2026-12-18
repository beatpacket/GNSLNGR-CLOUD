import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_ROLE_PERMISSIONS } from '../shared/rbac.ts';
import {
  getSystemOverview,
  parseBooleanSetting,
  parseStringSetting,
  resolveCloudShopOverviewMeta,
  resolveWorkerOverviewMode,
  type SystemOverviewDeps,
} from '../backend/src/services/system.service.ts';

function createStubDeps(overrides?: Partial<SystemOverviewDeps>): SystemOverviewDeps {
  return {
    checkDatabaseHealth: async () => ({ connected: true, latencyMs: 14 }),
    getWorkerHealthSnapshot: async () => ({
      status: 'offline',
      activeWorkers: 0,
      workers: [
        {
          workerId: 'gunslinger-worker-stage1a',
          hostname: 'dev-host',
          status: 'stopped',
          activeJobsCount: 0,
          startedAt: '2026-12-18T10:19:00.000Z',
          lastHeartbeatAt: '2026-12-18T10:19:40.000Z',
          isOnline: false,
        },
      ],
      queue: { pending: 0, running: 0, completed: 123, failed: 0, deadLetter: 0 },
      timestamp: '2026-12-18T11:00:00.000Z',
    }),
    getFoundationCounts: async () => ({
      users: 2,
      roles: 6,
      auditLogs: 12,
      settings: 10,
    }),
    getSystemSettingsByKeys: async () =>
      new Map<string, unknown>([
        ['cloudshop_sync_enabled', false],
        ['cloudshop_mirror_images_enabled', false],
        ['erp_accounting_mode', 'cloudshop_transition'],
        ['store_timezone', 'Europe/Samara'],
      ]),
    getCloudShopOverviewStats: async () => ({
      lastSyncAt: '2026-12-17T18:30:00.000Z',
      lastImportStatus: 'completed',
      rawRecordsCount: 42065,
      syncRunsTotal: 94,
      cursorsTotal: 23,
      cursorsPending: 0,
      importResultsTotal: 46625,
      importWarningsCount: 1785,
      importFailedCount: 2,
    }),
    getStorageMediaStats: async () => ({
      mediaFilesCount: 0,
      productImagesTotal: 3908,
      productImagesPendingMirror: 3908,
    }),
    getCatalogOverviewStats: async ({ includeCustomers, includeSuppliers }) => ({
      productsTotal: 6574,
      productsActive: 3886,
      productsArchived: 2688,
      categoriesCount: 182,
      tagsCount: 41,
      customersCount: includeCustomers ? 824 : null,
      suppliersCount: includeSuppliers ? 26 : null,
    }),
    getInventoryOverviewStats: async () => ({
      warehousesCount: 1,
      balancesCount: 3886,
      physicalQtyTotal: '13345.000',
      ledgerQtyTotal: '13342.000',
      unknownStockCount: 41,
      negativeStockCount: 8,
      movementsCount: 72490,
      openDiscrepanciesCount: 1161,
      openChainGapsCount: 1158,
      openBalanceMismatchesCount: 3,
      activeBaseline: {
        id: '7c533ec2-e063-4edf-89a1-c094b77d84fd',
        snapshotType: 'initial_cloudshop',
        completedAt: '2026-12-17T14:42:59.023Z',
        validItemsCount: 3845,
        unknownStockItemsCount: 41,
      },
      lastReconciliationAt: '2026-12-18T10:19:38.945Z',
    }),
    getDocumentsOverviewStats: async () => ({
      totalCount: 33686,
      salesCount: 26697,
      purchaseReceiptsCount: 2349,
      returnsCount: 451,
      stockAdjustmentsCount: 4189,
      earliestDocumentAt: '2019-07-01T08:00:00.000Z',
      latestDocumentAt: '2026-12-17T14:55:00.000Z',
      salesCostFullCount: 5291,
      salesCostPartialCount: 297,
      salesCostMissingCount: 21109,
    }),
    getStorageAdapter: () =>
      ({
        driver: 'local',
        label: 'Локальное хранилище',
      }) as ReturnType<SystemOverviewDeps['getStorageAdapter']>,
    config: {
      nodeEnv: 'development',
      runEmbeddedWorker: false,
      cloudshopTokenConfigured: true,
    },
    ...overrides,
  };
}

describe('System Overview status resolvers (Stage 2A.1)', () => {
  it('never reports not_configured when CloudShop historical data is loaded', () => {
    const meta = resolveCloudShopOverviewMeta({
      syncEnabled: false,
      tokenConfigured: false,
      rawRecordsCount: 42065,
      syncRunsTotal: 94,
    });

    assert.equal(meta.status, 'historical_readonly');
    assert.match(meta.label, /исторических данных/i);
    assert.match(meta.label, /отключена/i);
    assert.match(meta.mode, /READ ONLY/);
  });

  it('distinguishes sync_enabled, configured_idle, and not_configured accurately', () => {
    assert.equal(
      resolveCloudShopOverviewMeta({
        syncEnabled: true,
        tokenConfigured: true,
        rawRecordsCount: 10,
        syncRunsTotal: 1,
      }).status,
      'sync_enabled',
    );

    assert.equal(
      resolveCloudShopOverviewMeta({
        syncEnabled: false,
        tokenConfigured: true,
        rawRecordsCount: 0,
        syncRunsTotal: 0,
      }).status,
      'configured_idle',
    );

    assert.equal(
      resolveCloudShopOverviewMeta({
        syncEnabled: false,
        tokenConfigured: false,
        rawRecordsCount: 0,
        syncRunsTotal: 0,
      }).status,
      'not_configured',
    );
  });

  it('treats RUN_EMBEDDED_WORKER=false with 0 active workers as external_idle, not offline error', () => {
    assert.equal(
      resolveWorkerOverviewMode({ activeWorkers: 0, embeddedWorkerEnabled: false }),
      'external_idle',
    );
    assert.equal(
      resolveWorkerOverviewMode({ activeWorkers: 0, embeddedWorkerEnabled: true }),
      'offline',
    );
    assert.equal(
      resolveWorkerOverviewMode({ activeWorkers: 1, embeddedWorkerEnabled: false }),
      'online',
    );
  });

  it('parses system_settings booleans and strings safely without inventing values', () => {
    assert.equal(parseBooleanSetting(true, false), true);
    assert.equal(parseBooleanSetting(false, true), false);
    assert.equal(parseBooleanSetting('true', false), true);
    assert.equal(parseBooleanSetting('0', true), false);
    assert.equal(parseBooleanSetting(null, false), false);
    assert.equal(parseStringSetting(' Europe/Samara ', 'UTC'), 'Europe/Samara');
    assert.equal(parseStringSetting('   ', 'Europe/Samara'), 'Europe/Samara');
    assert.equal(parseStringSetting(null, 'cloudshop_transition'), 'cloudshop_transition');
  });
});

describe('getSystemOverview aggregation and RBAC filtering (Stage 2A.1)', () => {
  it('returns complete factual overview for owner role with exact numeric strings', async () => {
    const overview = await getSystemOverview(DEFAULT_ROLE_PERMISSIONS.owner, createStubDeps());

    assert.equal(overview.storeTimezone, 'Europe/Samara');
    assert.equal(overview.accountingMode, 'cloudshop_transition');
    assert.equal(overview.cloudshop.status, 'historical_readonly');
    assert.equal(overview.cloudshop.readOnly, true);
    assert.equal(overview.cloudshop.syncEnabled, false);
    assert.equal(overview.cloudshop.rawRecordsCount, 42065);
    assert.equal(overview.cloudshop.importFailedCount, 2);

    assert.equal(overview.worker.mode, 'external_idle');
    assert.equal(overview.worker.embeddedWorkerEnabled, false);
    assert.equal(overview.worker.queueCompleted, 123);
    assert.equal(overview.worker.lastWorkerId, 'gunslinger-worker-stage1a');

    assert.deepEqual(overview.catalog, {
      productsTotal: 6574,
      productsActive: 3886,
      productsArchived: 2688,
      categoriesCount: 182,
      tagsCount: 41,
      customersCount: 824,
      suppliersCount: 26,
    });
    assert.equal(overview.inventory?.physicalQtyTotal, '13345.000');
    assert.equal(overview.inventory?.ledgerQtyTotal, '13342.000');
    assert.equal(overview.inventory?.unknownStockCount, 41);
    assert.equal(overview.inventory?.openDiscrepanciesCount, 1161);
    assert.equal(overview.documents?.totalCount, 33686);
  });

  it('enforces RBAC: skips restricted queries and returns null for unauthorized sections', async () => {
    let catalogQueried = false;
    let inventoryQueried = false;
    let documentsQueried = false;

    const deps = createStubDeps({
      getCatalogOverviewStats: async (opts) => {
        catalogQueried = true;
        return createStubDeps().getCatalogOverviewStats(opts);
      },
      getInventoryOverviewStats: async () => {
        inventoryQueried = true;
        return createStubDeps().getInventoryOverviewStats();
      },
      getDocumentsOverviewStats: async () => {
        documentsQueried = true;
        return createStubDeps().getDocumentsOverviewStats();
      },
    });

    // finance role has documents/sales/purchases read, but NOT products.read or inventory.read
    const financeOverview = await getSystemOverview(DEFAULT_ROLE_PERMISSIONS.finance, deps);
    assert.equal(catalogQueried, false);
    assert.equal(inventoryQueried, false);
    assert.equal(documentsQueried, true);
    assert.equal(financeOverview.catalog, null);
    assert.equal(financeOverview.inventory, null);
    assert.notEqual(financeOverview.documents, null);

    // warehouse role has products.read & purchases.read, but NOT customers.read
    const warehouseOverview = await getSystemOverview(
      DEFAULT_ROLE_PERMISSIONS.warehouse,
      createStubDeps(),
    );
    assert.equal(warehouseOverview.catalog?.customersCount, null);
    assert.equal(warehouseOverview.catalog?.suppliersCount, 26);

    // seller role has products.read & customers.read, but NOT purchases.read
    const sellerOverview = await getSystemOverview(
      DEFAULT_ROLE_PERMISSIONS.seller,
      createStubDeps(),
    );
    assert.equal(sellerOverview.catalog?.customersCount, 824);
    assert.equal(sellerOverview.catalog?.suppliersCount, null);

    // minimal dashboard-only permission hides domain blocks cleanly
    const minimalOverview = await getSystemOverview(['dashboard.read'], createStubDeps());
    assert.equal(minimalOverview.catalog, null);
    assert.equal(minimalOverview.inventory, null);
    assert.equal(minimalOverview.documents, null);
    assert.equal(minimalOverview.database.connected, true);
  });

  it('preserves null totals instead of fabricating zeros when inventory has no confirmed balances', async () => {
    const overview = await getSystemOverview(
      DEFAULT_ROLE_PERMISSIONS.owner,
      createStubDeps({
        getInventoryOverviewStats: async () => ({
          warehousesCount: 1,
          balancesCount: 0,
          physicalQtyTotal: null,
          ledgerQtyTotal: null,
          unknownStockCount: 0,
          negativeStockCount: 0,
          movementsCount: 0,
          openDiscrepanciesCount: 0,
          openChainGapsCount: 0,
          openBalanceMismatchesCount: 0,
          activeBaseline: null,
          lastReconciliationAt: null,
        }),
      }),
    );

    assert.equal(overview.inventory?.physicalQtyTotal, null);
    assert.equal(overview.inventory?.ledgerQtyTotal, null);
    assert.equal(overview.inventory?.activeBaseline, null);
    assert.equal(overview.inventory?.lastReconciliationAt, null);
  });
});
