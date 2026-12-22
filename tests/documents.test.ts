import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ROLE_PERMISSIONS,
  documentsRegistryQuerySchema,
  documentSummaryQuerySchema,
  type DocumentDetailResponse,
  type DocumentRegistryListItem,
} from '../shared/index.ts';
import { requirePermission, type AuthenticatedRequest } from '../backend/src/api/middleware/auth.middleware.ts';
import { documentsRouter } from '../backend/src/api/routes/documents.routes.ts';
import type { DocumentDetailRawRecord } from '../backend/src/repositories/documents.repository.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  getDocumentDetail,
  getDocumentsList,
  getDocumentsSummary,
  resolveAllowedDocTypes,
} from '../backend/src/services/documents.service.ts';
import { buildDocumentUrl } from '../frontend/src/pages/DocumentsPage.tsx';

const VALID_UUID_1 = '11111111-1111-4111-8111-111111111111';
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222';
const VALID_UUID_3 = '33333333-3333-4333-8333-333333333333';
const VALID_UUID_4 = '44444444-4444-4444-8444-444444444444';

function makeSaleRaw(overrides: Partial<DocumentDetailResponse> = {}): DocumentDetailRawRecord {
  return {
    returnType: null,
    detail: {
      docType: 'sale',
      docId: VALID_UUID_1,
      docNumber: 'CS-SALE-001',
      docDate: '2026-12-17T12:00:00.000Z',
      postedAt: '2026-12-17T12:00:00.000Z',
      status: 'posted',
      source: 'cloudshop',
      warehouse: { id: VALID_UUID_2, code: 'MAIN', name: 'Gunslinger' },
      counterparty: {
        type: 'customer',
        id: VALID_UUID_3,
        name: 'Иван Петров',
        phone: '+79991112233',
        email: 'ivan@example.com',
        inn: null,
      },
      amounts: {
        subtotalAmount: '10000.00',
        discountAmount: '500.00',
        extraCostsAmount: null,
        totalAmount: '9500.00',
        totalCost: '6000.00',
        grossMargin: '3500.00',
      },
      details: {
        channel: 'retail_pos',
        paymentMethodSummary: 'card',
        costCompleteness: 'full',
        externalFinancialStatus: 'paid',
        externalReflectionStatus: 'not_applicable',
        returnType: null,
        reasonCode: null,
        reasonNote: null,
        adjustmentKind: null,
        note: null,
        linkedDocument: null,
      },
      items: [
        {
          id: VALID_UUID_4,
          productId: VALID_UUID_3,
          productName: 'Прицел оптический 4x32',
          sku: 'OPT-432',
          externalCode: '00432',
          unit: 'шт',
          productIsActive: true,
          qty: '1.000',
          unitPrice: '10000.00',
          discountAmount: '500.00',
          allocatedExtraCost: null,
          lineTotal: '9500.00',
          unitCost: '6000.00',
          costSource: 'cloudshop_movement',
          supplierSku: null,
          itemCondition: null,
          restockDecision: null,
          note: null,
        },
      ],
      movements: [
        {
          id: VALID_UUID_4,
          occurredAt: '2026-12-17T12:00:00.000Z',
          warehouseId: VALID_UUID_2,
          warehouseName: 'Gunslinger',
          productId: VALID_UUID_3,
          productName: 'Прицел оптический 4x32',
          productUnit: 'шт',
          balanceId: VALID_UUID_2,
          movementType: 'sale',
          direction: 'out',
          qtyDelta: '-1.000',
          unitPrice: '9500.00',
          unitCost: '6000.00',
          costSource: 'cloudshop_movement',
          externalQtyBefore: '5.000',
          externalQtyAfter: '4.000',
        },
      ],
      discrepancies: [],
      limitations: [],
      costVisible: true,
      movementsVisible: true,
      customerContactsVisible: true,
      ...overrides,
    },
  };
}

test('documents query contracts validate defaults, bounds, and date order', () => {
  const parsed = documentsRegistryQuerySchema.parse({});
  assert.equal(parsed.scope, 'all');
  assert.equal(parsed.docType, 'all');
  assert.equal(parsed.status, 'all');
  assert.equal(parsed.sortBy, 'doc_date');
  assert.equal(parsed.sortDir, 'desc');
  assert.equal(parsed.page, 1);
  assert.equal(parsed.pageSize, 25);

  assert.throws(() => documentsRegistryQuerySchema.parse({ pageSize: 101 }));
  assert.throws(() =>
    documentsRegistryQuerySchema.parse({ dateFrom: '2026-12-20', dateTo: '2026-12-10' }),
  );
  assert.throws(() => documentsRegistryQuerySchema.parse({ docType: 'invoice' }));
  assert.throws(() => documentsRegistryQuerySchema.parse({ warehouseId: 'not-a-uuid' }));

  const summaryQuery = documentSummaryQuerySchema.parse({ scope: 'purchases' });
  assert.equal(summaryQuery.scope, 'purchases');
});

test('resolveAllowedDocTypes respects RBAC permissions and route scopes', () => {
  assert.deepEqual(resolveAllowedDocTypes(DEFAULT_ROLE_PERMISSIONS.owner, 'all'), [
    'sale',
    'purchase_order',
    'purchase_receipt',
    'return',
    'stock_adjustment',
    'stock_transfer',
    'inventory_count',
  ]);
  assert.deepEqual(resolveAllowedDocTypes(DEFAULT_ROLE_PERMISSIONS.seller, 'all'), [
    'sale',
    'return',
    'stock_adjustment',
    'stock_transfer',
    'inventory_count',
  ]);
  assert.deepEqual(resolveAllowedDocTypes(DEFAULT_ROLE_PERMISSIONS.warehouse, 'all'), [
    'purchase_order',
    'purchase_receipt',
    'return',
    'stock_adjustment',
    'stock_transfer',
    'inventory_count',
  ]);
  assert.deepEqual(resolveAllowedDocTypes(DEFAULT_ROLE_PERMISSIONS.finance, 'all'), [
    'sale',
    'purchase_order',
    'purchase_receipt',
    'return',
  ]);
  assert.deepEqual(resolveAllowedDocTypes(DEFAULT_ROLE_PERMISSIONS.owner, 'sales'), [
    'sale',
    'return',
  ]);
  assert.deepEqual(resolveAllowedDocTypes(DEFAULT_ROLE_PERMISSIONS.owner, 'purchases'), [
    'purchase_order',
    'purchase_receipt',
    'return',
  ]);
});

test('getDocumentsList handles pagination, filters, and masks costCompleteness for seller', async () => {
  const sampleItem: DocumentRegistryListItem = {
    docType: 'sale',
    docId: VALID_UUID_1,
    docNumber: 'CS-SALE-100',
    docDate: '2026-12-17T10:00:00.000Z',
    status: 'posted',
    warehouseId: VALID_UUID_2,
    warehouseName: 'Gunslinger',
    counterpartyType: null,
    counterpartyId: null,
    counterpartyName: null,
    totalAmount: '4500.00',
    source: 'cloudshop',
    subtype: 'retail_pos',
    paymentMethodSummary: 'cash',
    costCompleteness: 'full',
    itemsCount: 2,
  };

  let capturedQ: string | undefined;
  const sellerResult = await getDocumentsList(
    documentsRegistryQuerySchema.parse({ q: 'CS-SALE', page: 2, pageSize: 25 }),
    DEFAULT_ROLE_PERMISSIONS.seller,
    {
      listDocumentsRegistry: async (params) => {
        capturedQ = params.q;
        assert.equal(params.access.allowSales, true);
        assert.equal(params.access.allowPurchases, false);
        return { items: [sampleItem], total: 60 };
      },
    },
  );

  assert.equal(capturedQ, 'CS-SALE');
  assert.equal(sellerResult.costVisible, false);
  assert.equal(sellerResult.items[0]?.costCompleteness, null);
  assert.equal(sellerResult.pagination.total, 60);
  assert.equal(sellerResult.pagination.totalPages, 3);

  // Seller asking directly for purchase_receipt gets empty result without leaking data
  let repoCalled = false;
  const blockedList = await getDocumentsList(
    documentsRegistryQuerySchema.parse({ docType: 'purchase_receipt' }),
    DEFAULT_ROLE_PERMISSIONS.seller,
    {
      listDocumentsRegistry: async () => {
        repoCalled = true;
        return { items: [], total: 0 };
      },
    },
  );
  assert.equal(repoCalled, false);
  assert.equal(blockedList.items.length, 0);
  assert.equal(blockedList.pagination.total, 0);
});

test('getDocumentDetail enforces per-type RBAC, cost masking, and customer contact masking', async () => {
  const saleRaw = makeSaleRaw();

  // Owner sees full cost, margin, movements, and customer contacts
  const ownerDetail = await getDocumentDetail('sale', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.owner, {
    getDocumentDetailRaw: async () => saleRaw,
  });
  assert.equal(ownerDetail.costVisible, true);
  assert.equal(ownerDetail.movementsVisible, true);
  assert.equal(ownerDetail.customerContactsVisible, true);
  assert.equal(ownerDetail.amounts.totalCost, '6000.00');
  assert.equal(ownerDetail.amounts.grossMargin, '3500.00');
  assert.equal(ownerDetail.items[0]?.unitCost, '6000.00');
  assert.equal(ownerDetail.movements[0]?.unitCost, '6000.00');
  assert.equal(ownerDetail.counterparty?.phone, '+79991112233');

  // Seller sees retail prices & movements, but cost/margin/unitCost are strictly masked to null
  const sellerDetail = await getDocumentDetail('sale', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.seller, {
    getDocumentDetailRaw: async () => saleRaw,
  });
  assert.equal(sellerDetail.costVisible, false);
  assert.equal(sellerDetail.amounts.totalAmount, '9500.00');
  assert.equal(sellerDetail.amounts.totalCost, null);
  assert.equal(sellerDetail.amounts.grossMargin, null);
  assert.equal(sellerDetail.details.costCompleteness, null);
  assert.equal(sellerDetail.items[0]?.unitCost, null);
  assert.equal(sellerDetail.items[0]?.costSource, null);
  assert.equal(sellerDetail.movements[0]?.unitCost, null);
  assert.equal(sellerDetail.movements[0]?.costSource, null);

  // Finance sees cost/margin, but has no inventory.read (movements masked) and no customers.read (PII masked)
  const financeDetail = await getDocumentDetail('sale', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.finance, {
    getDocumentDetailRaw: async () => saleRaw,
  });
  assert.equal(financeDetail.costVisible, true);
  assert.equal(financeDetail.movementsVisible, false);
  assert.equal(financeDetail.customerContactsVisible, false);
  assert.equal(financeDetail.movements.length, 0);
  assert.equal(financeDetail.counterparty?.name, 'Иван Петров');
  assert.equal(financeDetail.counterparty?.phone, null);
  assert.equal(financeDetail.counterparty?.email, null);

  // Seller forbidden from purchase_receipt and supplier_return
  await assert.rejects(
    () => getDocumentDetail('purchase_receipt', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.seller),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () =>
      getDocumentDetail('return', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.seller, {
        getDocumentDetailRaw: async () => ({
          returnType: 'supplier_return',
          detail: {
            ...saleRaw.detail,
            docType: 'return',
            details: { ...saleRaw.detail.details, returnType: 'supplier_return' },
          },
        }),
      }),
    (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );

  // Warehouse forbidden from sale and customer_return
  await assert.rejects(
    () => getDocumentDetail('sale', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.warehouse),
    (err: unknown) => err instanceof AppError && err.statusCode === 403,
  );

  // Finance forbidden from stock_adjustment
  await assert.rejects(
    () => getDocumentDetail('stock_adjustment', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.finance),
    (err: unknown) => err instanceof AppError && err.statusCode === 403,
  );
});

test('getDocumentDetail reports honest limitations for incomplete data and validates identifiers', async () => {
  // Missing customer, missing cost, no movements on sale
  const incompleteSale = makeSaleRaw({
    counterparty: null,
    amounts: {
      subtotalAmount: '1200.00',
      discountAmount: '0.00',
      extraCostsAmount: null,
      totalAmount: '1200.00',
      totalCost: null,
      grossMargin: null,
    },
    details: {
      channel: 'retail_pos',
      paymentMethodSummary: null,
      costCompleteness: 'missing',
      externalFinancialStatus: null,
      externalReflectionStatus: 'not_applicable',
      returnType: null,
      reasonCode: null,
      reasonNote: null,
      adjustmentKind: null,
      note: null,
      linkedDocument: null,
    },
    movements: [],
  });

  const detail = await getDocumentDetail('sale', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.owner, {
    getDocumentDetailRaw: async () => incompleteSale,
  });
  assert.ok(detail.limitations.some((l) => l.includes('покупателя')));
  assert.ok(detail.limitations.some((l) => l.includes('Себестоимость')));
  assert.ok(detail.limitations.some((l) => l.includes('Складские движения')));

  // Stock adjustment explains lack of monetary total
  const adjDetail = await getDocumentDetail(
    'stock_adjustment',
    VALID_UUID_1,
    DEFAULT_ROLE_PERMISSIONS.warehouse,
    {
      getDocumentDetailRaw: async () => ({
        returnType: null,
        detail: {
          ...incompleteSale.detail,
          docType: 'stock_adjustment',
          amounts: {
            subtotalAmount: null,
            discountAmount: null,
            extraCostsAmount: null,
            totalAmount: null,
            totalCost: null,
            grossMargin: null,
          },
          details: {
            ...incompleteSale.detail.details,
            costCompleteness: null,
            adjustmentKind: 'cloudshop_change',
          },
          movements: incompleteSale.detail.movements,
        },
      }),
    },
  );
  assert.equal(adjDetail.amounts.totalAmount, null);
  assert.ok(adjDetail.limitations.some((l) => l.includes('денежный итог')));

  // Validation & 404 errors
  await assert.rejects(
    () => getDocumentDetail('unknown_type', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.owner),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 400 && err.code === 'INVALID_DOCUMENT_TYPE',
  );
  await assert.rejects(
    () => getDocumentDetail('sale', 'bad-id', DEFAULT_ROLE_PERMISSIONS.owner),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 400 && err.code === 'INVALID_DOCUMENT_ID',
  );
  await assert.rejects(
    () =>
      getDocumentDetail('sale', VALID_UUID_1, DEFAULT_ROLE_PERMISSIONS.owner, {
        getDocumentDetailRaw: async () => null,
      }),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 404 && err.code === 'DOCUMENT_NOT_FOUND',
  );
});

test('getDocumentsSummary aggregates permitted types and buildDocumentUrl builds canonical links', async () => {
  const summary = await getDocumentsSummary('all', DEFAULT_ROLE_PERMISSIONS.owner, {
    getDocumentsSummaryData: async () => ({
      totalCount: 33686,
      byType: [
        {
          docType: 'sale',
          count: 26697,
          totalAmount: '303152310.60',
          minDate: '2019-07-14T16:10:21.000Z',
          maxDate: '2026-12-17T14:50:55.000Z',
        },
      ],
      statuses: [{ status: 'posted', count: 33686 }],
      warehouses: [{ id: VALID_UUID_2, name: 'Gunslinger' }],
    }),
  });
  assert.equal(summary.totalCount, 33686);
  assert.equal(summary.costVisible, true);

  assert.equal(
    buildDocumentUrl('sale', VALID_UUID_1),
    `/documents?type=sale&id=${VALID_UUID_1}`,
  );
  assert.equal(
    buildDocumentUrl('purchase_receipt', VALID_UUID_2, '/purchases'),
    `/purchases?type=purchase_receipt&id=${VALID_UUID_2}`,
  );
  assert.equal(
    buildDocumentUrl('inventory_count', VALID_UUID_1),
    `/documents?type=inventory_count&id=${VALID_UUID_1}`,
  );
  assert.equal(
    buildDocumentUrl('stock_transfer', VALID_UUID_1),
    `/documents?type=stock_transfer&id=${VALID_UUID_1}`,
  );
  assert.equal(buildDocumentUrl('unknown_type', VALID_UUID_1), null);
});

test('documentsRouter exposes strictly GET-only routes and requires authentication/documents.read', async () => {
  const stack = (
    documentsRouter as unknown as {
      stack: Array<{
        route?: { path: string; methods: Record<string, boolean> };
      }>;
    }
  ).stack;

  const routes = stack
    .filter((layer) => Boolean(layer.route))
    .map((layer) => ({
      path: layer.route!.path,
      methods: Object.keys(layer.route!.methods).filter((m) => layer.route!.methods[m]),
    }));

  assert.deepEqual(routes, [
    { path: '/summary', methods: ['get'] },
    { path: '/', methods: ['get'] },
    { path: '/:docType/:id', methods: ['get'] },
  ]);

  // Verify middleware rejects unauthenticated caller with 401 before touching DB
  const guard = requirePermission('documents.read');
  const fakeReq = {} as AuthenticatedRequest;
  const fakeRes = {} as never;
  let capturedErr: unknown = null;
  await guard(fakeReq, fakeRes, (err?: unknown) => {
    capturedErr = err ?? null;
  });
  assert.ok(capturedErr instanceof AppError);
  assert.equal(capturedErr.statusCode, 401);
});
