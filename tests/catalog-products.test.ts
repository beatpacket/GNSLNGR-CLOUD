import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { catalogProductsQuerySchema } from '../shared/contracts.ts';
import { DEFAULT_ROLE_PERMISSIONS } from '../shared/rbac.ts';
import { escapeLikePattern } from '../backend/src/repositories/products.repository.ts';
import {
  canViewCostPrices,
  getCatalogProductDetail,
  getCatalogProductsList,
  type ProductsServiceDeps,
} from '../backend/src/services/products.service.ts';
import { AppError } from '../backend/src/services/auth.service.ts';

const SAMPLE_PRODUCT_ID = 'a74f0053-d261-4ec9-a4ae-1cc5ceb83c4d';
const SAMPLE_CATEGORY_ID = '11111111-1111-4111-8111-111111111111';
const SAMPLE_TAG_ID = '22222222-2222-4222-8222-222222222222';

function createStubDeps(): ProductsServiceDeps {
  return {
    getCatalogFiltersMetadata: async () => ({
      counts: { total: 6574, active: 3886, archived: 2688, uncategorized: 12 },
      categories: [],
      tags: [],
    }),
    listCatalogProducts: async () => ({
      total: 3886,
      items: [
        {
          id: SAMPLE_PRODUCT_ID,
          name: 'Крага Centershot 33 см камуфляж',
          sku: null,
          externalCode: '00691',
          pluCode: null,
          primaryBarcode: '2000691000004',
          categoryId: SAMPLE_CATEGORY_ID,
          categoryName: 'Луки и арбалеты',
          tags: [{ id: SAMPLE_TAG_ID, name: 'Centershot' }],
          unit: 'pcs',
          retailPrice: '1610.00',
          retailDiscount: '0.00',
          lastPurchasePrice: '759.00',
          lastCost: '500.00',
          isActive: true,
          isDeletedExternally: false,
          archivedAt: null,
          updatedAt: '2026-12-17T12:00:00.000Z',
          primaryImageUrl: 'https://pic.cloudshop.ru/v2/sample.jpg',
          imagesCount: 1,
        },
      ],
    }),
    getCatalogProductById: async (_id, opts) => ({
      id: SAMPLE_PRODUCT_ID,
      name: 'Крага Centershot 33 см камуфляж',
      description: null,
      sku: null,
      externalCode: '00691',
      pluCode: null,
      primaryBarcode: '2000691000004',
      unit: 'pcs',
      weightKg: null,
      dimensionsCm: null,
      retailPrice: '1610.00',
      retailDiscount: '0.00',
      lastPurchasePrice: '759.00',
      lastCost: '500.00',
      isActive: true,
      isDeletedExternally: false,
      archivedAt: null,
      externalUpdatedAt: '2026-12-17T10:00:00.000Z',
      createdAt: '2026-12-17T10:00:00.000Z',
      updatedAt: '2026-12-17T12:00:00.000Z',
      source: 'cloudshop',
      externalMeta: { is_variable: false },
      category: {
        id: SAMPLE_CATEGORY_ID,
        name: 'Луки и арбалеты',
        path: ['Стрельба', 'Луки и арбалеты'],
      },
      tags: [{ id: SAMPLE_TAG_ID, name: 'Centershot', source: 'cloudshop' }],
      barcodes: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          barcode: '2000691000004',
          barcodeType: 'EAN13',
          isPrimary: true,
          source: 'cloudshop',
        },
      ],
      externalLinks: [
        { source: 'cloudshop', externalId: 'ext-1', externalUuid: null },
      ],
      images: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          source: 'cloudshop',
          sourceUrl: 'https://pic.cloudshop.ru/v2/sample.jpg',
          publicUrl: null,
          mirrorStatus: 'pending',
          mirrorError: null,
          isPrimary: true,
          sortOrder: 0,
        },
      ],
      priceHistory: opts.includeCostPriceTypes
        ? [
            {
              id: '55555555-5555-4555-8555-555555555555',
              priceType: 'retail',
              price: '1610.00',
              currency: 'RUB',
              effectiveFrom: '2026-12-17T10:00:00.000Z',
              source: 'cloudshop_catalog',
              sourceDocumentType: null,
            },
            {
              id: '66666666-6666-4666-8666-666666666666',
              priceType: 'purchase',
              price: '759.00',
              currency: 'RUB',
              effectiveFrom: '2026-12-10T10:00:00.000Z',
              source: 'cloudshop_purchase',
              sourceDocumentType: 'purchase_receipt',
            },
            {
              id: '77777777-7777-4777-8777-777777777777',
              priceType: 'cost',
              price: '500.00',
              currency: 'RUB',
              effectiveFrom: '2026-12-12T10:00:00.000Z',
              source: 'cloudshop_movement',
              sourceDocumentType: 'sale',
            },
          ]
        : [
            {
              id: '55555555-5555-4555-8555-555555555555',
              priceType: 'retail',
              price: '1610.00',
              currency: 'RUB',
              effectiveFrom: '2026-12-17T10:00:00.000Z',
              source: 'cloudshop_catalog',
              sourceDocumentType: null,
            },
          ],
      priceHistoryTotal: opts.includeCostPriceTypes ? 3 : 1,
    }),
  };
}

describe('Catalog query validation & SQL LIKE escaping (Stage 2A.2)', () => {
  it('applies safe defaults and enforces pageSize <= 100 server-side cap', () => {
    const parsed = catalogProductsQuerySchema.parse({});
    assert.equal(parsed.status, 'active');
    assert.equal(parsed.sortBy, 'name');
    assert.equal(parsed.sortDir, 'asc');
    assert.equal(parsed.page, 1);
    assert.equal(parsed.pageSize, 25);
    assert.equal(parsed.q, undefined);

    assert.throws(() => catalogProductsQuerySchema.parse({ pageSize: '500' }));
    assert.throws(() => catalogProductsQuerySchema.parse({ page: '0' }));
    assert.throws(() => catalogProductsQuerySchema.parse({ sortBy: 'drop_table' }));
    assert.throws(() => catalogProductsQuerySchema.parse({ categoryId: 'not-a-uuid' }));
    assert.throws(() => catalogProductsQuerySchema.parse({ tagId: 'not-a-uuid' }));

    const uncat = catalogProductsQuerySchema.parse({
      categoryId: 'uncategorized',
      status: 'archived',
      sortBy: 'retail_price',
      sortDir: 'desc',
      q: '  04510  ',
    });
    assert.equal(uncat.categoryId, 'uncategorized');
    assert.equal(uncat.status, 'archived');
    assert.equal(uncat.q, '04510');
  });

  it('escapes LIKE special characters safely', () => {
    assert.equal(escapeLikePattern('100% сталь_95\\18'), '100\\% сталь\\_95\\\\18');
  });
});

describe('Catalog service RBAC & detail behavior (Stage 2A.2)', () => {
  it('enforces cost/purchase price visibility per role', async () => {
    assert.equal(canViewCostPrices(DEFAULT_ROLE_PERMISSIONS.owner), true);
    assert.equal(canViewCostPrices(DEFAULT_ROLE_PERMISSIONS.manager), true);
    assert.equal(canViewCostPrices(DEFAULT_ROLE_PERMISSIONS.warehouse), true);
    assert.equal(canViewCostPrices(DEFAULT_ROLE_PERMISSIONS.seller), false);

    const query = catalogProductsQuerySchema.parse({});
    const ownerList = await getCatalogProductsList(
      query,
      DEFAULT_ROLE_PERMISSIONS.owner,
      createStubDeps(),
    );
    assert.equal(ownerList.costVisible, true);
    assert.equal(ownerList.items[0]?.lastPurchasePrice, '759.00');
    assert.equal(ownerList.items[0]?.lastCost, '500.00');
    assert.equal(ownerList.pagination.totalPages, Math.ceil(3886 / 25));

    const sellerList = await getCatalogProductsList(
      query,
      DEFAULT_ROLE_PERMISSIONS.seller,
      createStubDeps(),
    );
    assert.equal(sellerList.costVisible, false);
    assert.equal(sellerList.items[0]?.lastPurchasePrice, null);
    assert.equal(sellerList.items[0]?.lastCost, null);
    assert.equal(sellerList.items[0]?.retailPrice, '1610.00');
  });

  it('masks purchase/cost prices and price history entries for seller on product detail', async () => {
    const ownerDetail = await getCatalogProductDetail(
      SAMPLE_PRODUCT_ID,
      DEFAULT_ROLE_PERMISSIONS.owner,
      createStubDeps(),
    );
    assert.equal(ownerDetail.costVisible, true);
    assert.equal(ownerDetail.lastPurchasePrice, '759.00');
    assert.equal(ownerDetail.priceHistory.length, 3);

    const sellerDetail = await getCatalogProductDetail(
      SAMPLE_PRODUCT_ID,
      DEFAULT_ROLE_PERMISSIONS.seller,
      createStubDeps(),
    );
    assert.equal(sellerDetail.costVisible, false);
    assert.equal(sellerDetail.lastPurchasePrice, null);
    assert.equal(sellerDetail.lastCost, null);
    assert.equal(sellerDetail.priceHistory.length, 1);
    assert.equal(sellerDetail.priceHistory[0]?.priceType, 'retail');
  });

  it('returns 400 on invalid UUID and 404 when product is not found', async () => {
    await assert.rejects(
      () => getCatalogProductDetail('bad-id', DEFAULT_ROLE_PERMISSIONS.owner, createStubDeps()),
      (err: unknown) => err instanceof AppError && err.statusCode === 400 && err.code === 'INVALID_PRODUCT_ID',
    );

    await assert.rejects(
      () =>
        getCatalogProductDetail(SAMPLE_PRODUCT_ID, DEFAULT_ROLE_PERMISSIONS.owner, {
          ...createStubDeps(),
          getCatalogProductById: async () => null,
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 404 && err.code === 'PRODUCT_NOT_FOUND',
    );
  });
});
