import assert from 'node:assert/strict';
import test from 'node:test';
import {
  customersQuerySchema,
  integrationImportResultsQuerySchema,
  integrationJobsQuerySchema,
  integrationSyncRunsQuerySchema,
  DEFAULT_ROLE_PERMISSIONS,
  suppliersQuerySchema,
} from '../shared/index.ts';
import { customersRouter } from '../backend/src/api/routes/customers.routes.ts';
import { integrationsRouter } from '../backend/src/api/routes/integrations.routes.ts';
import { suppliersRouter } from '../backend/src/api/routes/suppliers.routes.ts';
import {
  CLOUDSHOP_GENERIC_SUPPLIER_EXTERNAL_ID,
  isGenericSourceSupplierRecord,
} from '../backend/src/repositories/suppliers.repository.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  getCustomerDetail,
  getCustomersList,
  getCustomersSummary,
} from '../backend/src/services/customers.service.ts';
import {
  getIntegrationImportResults,
  getIntegrationJobs,
  getIntegrationsOverview,
  getIntegrationSyncRuns,
} from '../backend/src/services/integrations.service.ts';
import {
  getSupplierDetail,
  getSuppliersList,
  getSuppliersSummary,
} from '../backend/src/services/suppliers.service.ts';

function collectRouteMethods(router: { stack?: unknown[] }): Array<{ path: string; methods: string[] }> {
  const stack = (router.stack || []) as Array<{
    route?: { path: string; methods: Record<string, boolean> };
  }>;
  return stack
    .filter((layer) => Boolean(layer.route))
    .map((layer) => ({
      path: layer.route!.path,
      methods: Object.keys(layer.route!.methods).map((m) => m.toUpperCase()),
    }));
}

test('Stage 2A.5 read-only routers expose GET-only routes; Stage 4A.2 customers router exposes expected endpoints', () => {
  const custRoutes = collectRouteMethods(customersRouter);
  const supRoutes = collectRouteMethods(suppliersRouter);
  const intRoutes = collectRouteMethods(integrationsRouter);

  assert.equal(supRoutes.length, 3);
  assert.equal(intRoutes.length, 4);

  for (const r of [...supRoutes, ...intRoutes]) {
    assert.deepEqual(r.methods, ['GET'], `Route ${r.path} must be strictly GET-only`);
  }

  // Stage 4A.2 customers router includes GET + write/lifecycle routes
  const custSignatures = new Set(custRoutes.flatMap((r) => r.methods.map((m) => `${m} ${r.path}`)));
  for (const expected of [
    'GET /summary',
    'GET /',
    'GET /:id',
    'POST /check-duplicates',
    'POST /',
    'PATCH /:id',
    'POST /:id/archive',
    'POST /:id/restore',
    'POST /merge/preview',
    'POST /merge',
  ]) {
    assert.ok(custSignatures.has(expected), `Expected customers route ${expected}`);
  }
});

test('Zod query schemas validate filters, cap pageSize at 100, and reject invalid tokens', () => {
  const custDefault = customersQuerySchema.parse({});
  assert.equal(custDefault.page, 1);
  assert.equal(custDefault.pageSize, 25);
  assert.equal(custDefault.sortBy, 'sales_count');

  assert.throws(() => customersQuerySchema.parse({ pageSize: '500' }));
  assert.throws(() => suppliersQuerySchema.parse({ origin: 'invalid_origin' }));
  assert.throws(() => integrationSyncRunsQuerySchema.parse({ syncType: 'sales; DROP TABLE' }));
  assert.throws(() => integrationImportResultsQuerySchema.parse({ entityType: 'sale OR 1=1' }));
  assert.throws(() => integrationJobsQuerySchema.parse({ status: 'unknown_status' }));

  const imp = integrationImportResultsQuerySchema.parse({
    status: 'failed',
    entityType: 'sale',
    pageSize: '50',
  });
  assert.equal(imp.status, 'failed');
  assert.equal(imp.entityType, 'sale');
  assert.equal(imp.pageSize, 50);
});

test('Customers service enforces RBAC masking for contacts/sales and reports honest limitations', async () => {
  const sampleId = '11111111-1111-4111-8111-111111111111';

  const summary = await getCustomersSummary(DEFAULT_ROLE_PERMISSIONS.seller, {
    getCustomersSummaryRepo: async () => ({
      totalCustomers: 824,
      activeCustomers: 824,
      archivedCustomers: 0,
      mergedCustomers: 0,
      inactiveCustomers: 0,
      withPhoneCount: 814,
      withEmailCount: 813,
      withSalesCount: 310,
      withoutSalesCount: 514,
      linkedSalesCount: 950,
      anonymousSalesCount: 25747,
      totalSalesCount: 26697,
    }),
  });
  assert.equal(summary.contactsVisible, true);
  assert.equal(summary.anonymousSalesCount, 25747);

  // Defense-in-depth: role without customers.read / sales.read masks PII and totals
  const maskedList = await getCustomersList(
    customersQuerySchema.parse({ page: 1, pageSize: 25 }),
    ['products.read'],
    {
      listCustomersRepo: async () => ({
        total: 1,
        items: [
          {
            id: sampleId,
            fullName: 'Иван Петров',
            phone: '+79990001122',
            email: 'ivan@example.com',
            discountPercent: null,
            bonusBalance: '0.00',
            isActive: true,
            archivedAt: null,
            mergedIntoCustomerId: null,
            version: 1,
            source: 'cloudshop',
            externalIds: ['ext-1'],
            salesCount: 3,
            returnsCount: 0,
            salesTotal: '15000.00',
            lastSaleAt: '2026-12-01T10:00:00.000Z',
            updatedAt: '2026-12-17T13:53:00.000Z',
          },
        ],
      }),
    },
  );
  assert.equal(maskedList.contactsVisible, false);
  assert.equal(maskedList.items[0]!.phone, null);
  assert.equal(maskedList.items[0]!.email, null);
  assert.equal(maskedList.items[0]!.salesTotal, null);

  // Customer detail with missing contacts and zero sales reports honest limitations
  const detail = await getCustomerDetail(sampleId, DEFAULT_ROLE_PERMISSIONS.manager, {
    getCustomerDetailByIdRepo: async () => ({
      customer: {
        id: sampleId,
        fullName: 'Без Контактов',
        phone: null,
        email: null,
        gender: null,
        birthday: null,
        discountPercent: null,
        bonusBalance: '0.00',
        customerGroupCode: null,
        notes: null,
        isActive: true,
        archivedAt: null,
        mergedIntoCustomerId: null,
        mergedIntoCustomerName: null,
        mergedFromCount: 0,
        version: 1,
        erpManagedFields: [],
        source: 'cloudshop',
        createdAt: '2026-12-17T13:53:00.000Z',
        updatedAt: '2026-12-17T13:53:00.000Z',
        salesCount: 0,
        returnsCount: 0,
        salesTotal: null,
        firstSaleAt: null,
        lastSaleAt: null,
      },
      externalLinks: [{ source: 'cloudshop', externalId: 'ext-2', externalUuid: null }],
      operations: [],
      operationsTotal: 0,
      purchasedProducts: [],
    }),
  });
  assert.equal(detail.contactsVisible, true);
  assert.equal(detail.salesHistoryVisible, true);
  assert.equal(detail.stats.averageCheck, null);
  assert.ok(detail.limitations.some((m) => m.includes('Контактные данные')));
  assert.ok(detail.limitations.some((m) => m.includes('нет привязанных продаж')));

  // Invalid UUID throws 400 AppError
  await assert.rejects(
    () => getCustomerDetail('not-a-uuid', DEFAULT_ROLE_PERMISSIONS.owner),
    (err: unknown) => err instanceof AppError && err.statusCode === 400,
  );
});

test('Suppliers service flags generic CloudShop supplier and masks purchase sums when cost is hidden', async () => {
  const genericId = 'e9c6d259-07e6-465c-9981-a8eae54e61f9';

  assert.equal(
    isGenericSourceSupplierRecord({
      source: 'cloudshop',
      externalId: CLOUDSHOP_GENERIC_SUPPLIER_EXTERNAL_ID,
      name: 'Поставщик',
    }),
    true,
  );
  assert.equal(
    isGenericSourceSupplierRecord({
      source: 'cloudshop',
      externalId: 'other-id',
      name: 'ООО "КАРАБИН"',
    }),
    false,
  );

  // Seller role lacks purchases.read / finance.read -> cost totals must be masked and receipts_total sort degraded
  const maskedList = await getSuppliersList(
    suppliersQuerySchema.parse({ sortBy: 'receipts_total' }),
    DEFAULT_ROLE_PERMISSIONS.seller,
    {
      listSuppliersRepo: async (q) => {
        // Sorting by receipts_total must degrade to receipts_count when costVisible=false
        assert.equal(q.sortBy, 'receipts_count');
        return {
          total: 1,
          items: [
            {
              id: genericId,
              name: 'Поставщик',
              inn: null,
              kpp: null,
              phone: null,
              email: null,
              isActive: true,
              source: 'cloudshop',
              externalId: CLOUDSHOP_GENERIC_SUPPLIER_EXTERNAL_ID,
              isGenericSourceSupplier: true,
              receiptsCount: 2228,
              returnsCount: 2,
              receiptsTotal: '12345678.90',
              lastReceiptAt: '2026-12-17T10:00:00.000Z',
              updatedAt: '2026-12-17T10:00:00.000Z',
            },
          ],
        };
      },
    },
  );
  assert.equal(maskedList.costVisible, false);
  assert.equal(maskedList.items[0]!.receiptsTotal, null);
  assert.equal(maskedList.items[0]!.isGenericSourceSupplier, true);

  // Owner sees full supplier detail + explicit generic supplier limitation
  const ownerDetail = await getSupplierDetail(genericId, DEFAULT_ROLE_PERMISSIONS.owner, {
    getSupplierDetailByIdRepo: async () => ({
      supplier: {
        id: genericId,
        name: 'Поставщик',
        inn: null,
        kpp: null,
        phone: null,
        email: null,
        contacts: null,
        notes: null,
        isActive: true,
        source: 'cloudshop',
        externalId: CLOUDSHOP_GENERIC_SUPPLIER_EXTERNAL_ID,
        isGenericSourceSupplier: true,
        createdAt: '2026-12-17T10:00:00.000Z',
        updatedAt: '2026-12-17T10:00:00.000Z',
        receiptsCount: 2228,
        returnsCount: 2,
        receiptsTotal: '12345678.90',
        firstReceiptAt: '2019-07-12T00:00:00.000Z',
        lastReceiptAt: '2026-12-17T10:00:00.000Z',
      },
      operations: [
        {
          docType: 'purchase_receipt',
          docId: '22222222-2222-4222-8222-222222222222',
          docNumber: 'CS-P-1',
          docDate: '2026-12-16T10:00:00.000Z',
          status: 'posted',
          warehouseName: 'Магазин',
          totalAmount: '50000.00',
          itemsCount: 10,
        },
      ],
      operationsTotal: 2230,
    }),
  });
  assert.equal(ownerDetail.costVisible, true);
  assert.equal(ownerDetail.stats.receiptsTotal, '12345678.90');
  assert.equal(ownerDetail.operations[0]!.totalAmount, '50000.00');
  assert.ok(ownerDetail.limitations.some((m) => m.includes('обобщённый')));

  const supSummary = await getSuppliersSummary(DEFAULT_ROLE_PERMISSIONS.owner, {
    getSuppliersSummaryRepo: async () => ({
      totalSuppliers: 26,
      activeSuppliers: 26,
      inactiveSuppliers: 0,
      genericSourceSuppliersCount: 1,
      withReceiptsCount: 26,
      totalReceiptsCount: 2349,
      genericSupplierReceiptsCount: 2228,
      identifiedSupplierReceiptsCount: 121,
      totalSupplierReturnsCount: 2,
    }),
  });
  assert.equal(supSummary.genericSupplierReceiptsCount, 2228);
  assert.equal(supSummary.costVisible, true);
});

test('Integrations service separates historical load, sync mode, worker external_idle, import errors/warnings, and stock discrepancies', async () => {
  const overview = await getIntegrationsOverview({
    getIntegrationsOverviewRawRepo: async () => ({
      rawRecordsTotal: 42065,
      rawByEntityType: [{ entityType: 'sale', count: 27321 }],
      syncRunsTotal: 95,
      syncRunsCompleted: 85,
      syncRunsPartialError: 2,
      syncRunsFailed: 8,
      syncRunsRunning: 0,
      lastSyncRunAt: '2026-12-17T17:21:35.592Z',
      importResultsTotal: 46625,
      importByStatus: [
        { status: 'processed', count: 42969 },
        { status: 'warning', count: 2525 },
        { status: 'skipped_unchanged', count: 1129 },
        { status: 'failed', count: 2 },
      ],
      warningGroups: [{ entityType: 'sale', errorCode: 'warehouse_not_in_allowlist', count: 171 }],
      failedItems: [
        {
          id: 'f1',
          entityType: 'sale',
          externalId: '69c7ca001c3e747b6f7432c4',
          errorCode: 'product_not_found',
          errorMessage: 'Deleted set in source',
          processedAt: '2026-12-17T17:36:53.771Z',
        },
        {
          id: 'f2',
          entityType: 'customer',
          externalId: '684950d9e00c6509963df05a',
          errorCode: 'missing_customer_name',
          errorMessage: 'Empty name',
          processedAt: '2026-12-17T13:53:13.647Z',
        },
      ],
      cursors: [
        {
          streamName: 'documents_sales',
          category: 'ingest',
          lastSyncedAt: '2026-12-17T15:03:32.769Z',
          historyBackfillUntil: null,
          paginationCompleted: true,
          normalizerVersion: null,
          recordsFetched: 27321,
          recordsInserted: 27321,
          recordsUnchanged: 0,
          recordsFailed: 0,
          totalProcessed: null,
          totalWarnings: null,
          totalFailed: null,
          totalSkipped: null,
          updatedAt: '2026-12-17T15:03:32.769Z',
        },
        {
          streamName: 'normalize_sales',
          category: 'normalize',
          lastSyncedAt: '2026-12-17T17:46:05.770Z',
          historyBackfillUntil: null,
          paginationCompleted: null,
          normalizerVersion: '1.4.0',
          recordsFetched: null,
          recordsInserted: null,
          recordsUnchanged: null,
          recordsFailed: null,
          totalProcessed: 25459,
          totalWarnings: 1409,
          totalFailed: 1,
          totalSkipped: 452,
          updatedAt: '2026-12-17T17:46:05.770Z',
        },
      ],
      jobsByType: [
        {
          jobType: 'cloudshop.normalize.reconcile_ledger',
          status: 'completed',
          count: 1,
          lastFinishedAt: '2026-12-18T10:19:38.945Z',
        },
      ],
      mediaFilesCount: 0,
      productImagesTotal: 3908,
      productImagesByStatus: [{ status: 'pending', count: 3908 }],
      inventoryDiscrepancies: {
        openTotal: 1161,
        openChainGaps: 1158,
        openBalanceMismatches: 3,
        lastReconciliationAt: '2026-12-18T10:19:38.945Z',
      },
      dataQualityCounts: {
        anonymousSalesCount: 25747,
        totalSalesCount: 26697,
        genericSupplierReceiptsCount: 2228,
        totalReceiptsCount: 2349,
        allowlistSkippedCount: 341,
      },
    }),
    getSystemSettingsByKeys: async () =>
      new Map<string, unknown>([
        ['cloudshop_sync_enabled', false],
        ['cloudshop_mirror_images_enabled', false],
        ['erp_accounting_mode', 'cloudshop_transition'],
        ['cloudshop_warehouse_allowlist', ['5d29ab510bd70c0fae06f8eb']],
        ['cloudshop_system_customer_ids', ['5d29ab510bd70c0fae06f8ed']],
        ['stock_freshness_threshold_minutes', 15],
      ]),
    getWorkerHealthSnapshot: async () => ({
      status: 'offline',
      activeWorkers: 0,
      workers: [],
      queue: {
        pending: 0,
        running: 0,
        completed: 123,
        failed: 0,
        deadLetter: 0,
      },
      timestamp: '2026-12-18T12:00:00.000Z',
    }),
    getStorageAdapter: () => ({
      driver: 'local',
      label: 'Local filesystem',
      putObject: async () => {
        throw new Error('read-only');
      },
      getObject: async () => {
        throw new Error('read-only');
      },
      deleteObject: async () => {
        throw new Error('read-only');
      },
      exists: async () => false,
      getPublicUrl: () => '',
    }),
    config: {
      runEmbeddedWorker: false,
      cloudshopTokenConfigured: true,
    },
  });

  // Historical load is NOT active sync
  assert.equal(overview.connection.syncEnabled, false);
  assert.equal(overview.connection.status, 'historical_readonly');
  assert.equal(overview.connection.readOnly, true);

  // Worker with RUN_EMBEDDED_WORKER=false is external_idle, NOT an error/offline crash
  assert.equal(overview.workerAndJobs.mode, 'external_idle');
  assert.equal(overview.workerAndJobs.queue.completed, 123);

  // Import errors (2), warnings (2525), and inventory discrepancies (1161) are strictly separated
  assert.equal(overview.normalization.failedCount, 2);
  assert.equal(overview.normalization.warningCount, 2525);
  assert.equal(overview.inventoryDiscrepanciesSeparation.openTotal, 1161);
  assert.equal(overview.inventoryDiscrepanciesSeparation.openChainGaps, 1158);
  assert.equal(overview.inventoryDiscrepanciesSeparation.openBalanceMismatches, 3);

  // Paginated sub-endpoints calculate totalPages cleanly
  const runs = await getIntegrationSyncRuns(
    integrationSyncRunsQuerySchema.parse({ page: 1, pageSize: 25 }),
    {
      listIntegrationSyncRunsRepo: async () => ({
        items: [],
        total: 95,
        availableSyncTypes: ['sales_history'],
      }),
    },
  );
  assert.equal(runs.pagination.totalPages, 4);

  const imports = await getIntegrationImportResults(
    integrationImportResultsQuerySchema.parse({ status: 'failed', page: 1, pageSize: 25 }),
    {
      listIntegrationImportResultsRepo: async () => ({
        items: [],
        total: 2,
        availableEntityTypes: ['sale', 'customer'],
      }),
    },
  );
  assert.equal(imports.pagination.totalPages, 1);

  const jobs = await getIntegrationJobs(
    integrationJobsQuerySchema.parse({ status: 'completed', page: 1, pageSize: 25 }),
    {
      listIntegrationJobsRepo: async () => ({
        items: [],
        total: 123,
        availableJobTypes: ['cloudshop.normalize.reconcile_ledger'],
      }),
    },
  );
  assert.equal(jobs.pagination.totalPages, 5);
});
