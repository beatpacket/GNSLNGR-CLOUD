import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  DEFAULT_ROLE_PERMISSIONS,
  addProductBarcodeBodySchema,
  createOperationalProductBodySchema,
  moneyToCents,
  setProductAttributesBodySchema,
  updateProductPriceBodySchema,
  type ProductOperationalProfile,
} from '../shared/index.ts';
import { productsRouter } from '../backend/src/api/routes/products.routes.ts';
import {
  closePool,
  db,
  withTransaction,
  type DbExecutor,
} from '../backend/src/infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../backend/src/repositories/audit.repository.ts';
import {
  findBrandById,
  findCategoryById,
  insertAttributeInTx,
} from '../backend/src/repositories/catalog-dictionaries.repository.ts';
import {
  clearPrimaryBarcodesInTx,
  countChildVariantsInTx,
  deleteProductAttributeValueInTx,
  deleteProductBarcodeInTx,
  findOperationalProductRowById,
  findProductAttributesByIdsInTx,
  findSiblingVariantAttributesInTx,
  getProductOperationalProfileData,
  insertOperationalProductInTx,
  insertPriceHistoryEntryInTx,
  insertProductBarcodeInTx,
  listProductBarcodesInTx,
  setBarcodePrimaryFlagInTx,
  syncProductPrimaryBarcodeColumnInTx,
  updateOperationalProductInTx,
  updateProductManagedFieldsInTx,
  updateProductRetailPriceInTx,
  upsertProductAttributeValueInTx,
  type AttributeDefinitionRow,
  type OperationalProductRow,
  type ProductBarcodeRow,
} from '../backend/src/repositories/products-operational.repository.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import { resolveIsPreCutoverTestInTx } from '../backend/src/services/document-lifecycle.service.ts';
import {
  addProductBarcode,
  archiveOperationalProduct,
  canonicalizeVariantAttributes,
  createOperationalProduct,
  createProductVariant,
  deleteProductBarcode,
  getOperationalProductProfile,
  restoreOperationalProduct,
  setPrimaryProductBarcode,
  setProductAttributeValues,
  updateOperationalProduct,
  updateProductRetailPrice,
  validateTypedAttributeValue,
  type ProductsOperationalDeps,
} from '../backend/src/services/products-operational.service.ts';

const UUID_ACTOR = '00000000-0000-4000-8000-000000000001';
const UUID_PROD_1 = '00000000-0000-4000-8000-000000000101';
const UUID_PROD_2 = '00000000-0000-4000-8000-000000000102';
const UUID_CAT_1 = '00000000-0000-4000-8000-000000000201';
const UUID_CAT_2 = '00000000-0000-4000-8000-000000000202';
const UUID_ATTR_1 = '00000000-0000-4000-8000-000000000301';
const UUID_BC_1 = '00000000-0000-4000-8000-000000000401';
const UUID_BC_2 = '00000000-0000-4000-8000-000000000402';
const NOW_ISO = '2026-12-20T12:00:00.000Z';

function normalizeRows<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === 'object' && 'rows' in res && Array.isArray((res as { rows: unknown }).rows)) {
    return (res as { rows: T[] }).rows;
  }
  return [];
}

class RollbackSignal extends Error {
  constructor() {
    super('ROLLBACK_SIGNAL');
  }
}

async function withRolledBackTx(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await withTransaction(async (tx) => {
      await fn(tx);
      throw new RollbackSignal();
    });
  } catch (err) {
    if (err instanceof RollbackSignal) return;
    throw err;
  }
}

function makeSampleRow(overrides: Partial<OperationalProductRow> = {}): OperationalProductRow {
  return {
    id: UUID_PROD_1,
    name: 'Кроссовки Базовые',
    description: null,
    categoryId: UUID_CAT_1,
    brandId: null,
    productKind: 'simple',
    parentProductId: null,
    variantAttributes: null,
    sku: 'SKU-001',
    externalCode: null,
    pluCode: null,
    primaryBarcode: null,
    unit: 'pcs',
    weightKg: null,
    dimensionsCm: null,
    retailPrice: '2500.00',
    retailDiscount: '0.00',
    lastPurchasePrice: '1200.00',
    lastCost: '1250.00',
    isActive: true,
    isDeletedExternally: false,
    source: 'erp',
    erpManagedFields: [],
    isPreCutoverTest: true,
    archivedAt: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function makeSampleProfile(row: OperationalProductRow, costVisible = true): ProductOperationalProfile {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    sku: row.sku,
    externalCode: row.externalCode,
    pluCode: row.pluCode,
    primaryBarcode: row.primaryBarcode,
    unit: row.unit,
    weightKg: row.weightKg,
    dimensionsCm: row.dimensionsCm,
    retailPrice: row.retailPrice,
    retailDiscount: row.retailDiscount,
    lastPurchasePrice: costVisible ? row.lastPurchasePrice : null,
    lastCost: costVisible ? row.lastCost : null,
    productKind: row.productKind,
    parentProduct: row.parentProductId
      ? { id: row.parentProductId, name: 'Родитель', sku: 'PARENT-1' }
      : null,
    variantAttributes: row.variantAttributes,
    brand: null,
    category: row.categoryId ? { id: row.categoryId, name: 'Категория' } : null,
    isActive: row.isActive,
    isDeletedExternally: row.isDeletedExternally,
    source: row.source,
    erpManagedFields: row.erpManagedFields,
    isPreCutoverTest: row.isPreCutoverTest,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    variants: [],
    attributeValues: [],
    barcodes: [],
    priceHistory: [],
    costVisible,
  };
}

function makeBaseDeps(overrides: Partial<ProductsOperationalDeps> = {}) {
  const auditEvents: Array<{ action: string; entityId?: string | null; newValues?: unknown }> = [];
  const priceHistoryInserted: Array<{ priceType: string; price: string; reason: string | null }> = [];
  let lastSyncedPrimaryBarcode: string | null | undefined = undefined;
  let lastUpdatedManagedFields: string[] | undefined = undefined;
  let lastInsertedRow: OperationalProductRow = makeSampleRow();

  const dummyTx = {} as DbExecutor;
  const deps: ProductsOperationalDeps = {
    withTransaction: async (fn) => fn(dummyTx),
    resolveIsPreCutoverTestInTx: async () => true,
    writeAuditLogStrict: async (entry) => {
      auditEvents.push({
        action: entry.action,
        entityId: entry.entityId ?? null,
        newValues: entry.newValues,
      });
      return { id: '00000000-0000-4000-8000-000000000999' };
    },
    findCategoryById: async () => null,
    findBrandById: async () => null,
    findOperationalProductRowById: async () => null,
    getProductOperationalProfileData: async (_id, opts) =>
      makeSampleProfile(lastInsertedRow, opts.includeCostPriceTypes),
    countChildVariantsInTx: async () => 0,
    findSiblingVariantAttributesInTx: async () => [],
    findProductAttributesByIdsInTx: async () => [],
    insertOperationalProductInTx: async (_tx, input) => {
      lastInsertedRow = makeSampleRow({
        id: UUID_PROD_2,
        name: input.name,
        description: input.description,
        categoryId: input.categoryId,
        brandId: input.brandId,
        productKind: input.productKind,
        parentProductId: input.parentProductId,
        variantAttributes: input.variantAttributes,
        sku: input.sku,
        pluCode: input.pluCode,
        primaryBarcode: input.primaryBarcode,
        unit: input.unit,
        retailPrice: input.retailPrice,
        retailDiscount: input.retailDiscount,
        isActive: input.isActive,
        isPreCutoverTest: input.isPreCutoverTest,
      });
      return lastInsertedRow;
    },
    updateOperationalProductInTx: async (_tx, id, input) => {
      lastUpdatedManagedFields = input.erpManagedFields;
      lastInsertedRow = makeSampleRow({
        id,
        name: input.name,
        categoryId: input.categoryId,
        brandId: input.brandId,
        productKind: input.productKind,
        parentProductId: input.parentProductId,
        variantAttributes: input.variantAttributes,
        sku: input.sku,
        unit: input.unit,
        isActive: input.isActive,
        erpManagedFields: input.erpManagedFields,
      });
      return lastInsertedRow;
    },
    upsertProductAttributeValueInTx: async () => {},
    deleteProductAttributeValueInTx: async () => {},
    updateProductManagedFieldsInTx: async (_tx, _id, fields) => {
      lastUpdatedManagedFields = fields;
    },
    listProductBarcodesInTx: async () => [],
    clearPrimaryBarcodesInTx: async () => {},
    insertProductBarcodeInTx: async (_tx, input) => ({
      id: UUID_BC_1,
      productId: input.productId,
      barcode: input.barcode,
      barcodeType: input.barcodeType,
      isPrimary: input.isPrimary,
      source: 'erp',
    }),
    setBarcodePrimaryFlagInTx: async () => {},
    deleteProductBarcodeInTx: async () => true,
    syncProductPrimaryBarcodeColumnInTx: async (_tx, _id, primaryBarcode, fields) => {
      lastSyncedPrimaryBarcode = primaryBarcode;
      lastUpdatedManagedFields = fields;
    },
    insertPriceHistoryEntryInTx: async (_tx, input) => {
      priceHistoryInserted.push({
        priceType: input.priceType,
        price: input.price,
        reason: input.reason,
      });
      return {
        id: '00000000-0000-4000-8000-000000000501',
        priceType: input.priceType,
        price: input.price,
        currency: 'RUB',
        effectiveFrom: input.effectiveFrom.toISOString(),
        source: 'erp_manual',
        sourceDocumentType: null,
        changedByUserId: input.changedByUserId,
        changedByName: null,
        reason: input.reason,
        createdAt: NOW_ISO,
      };
    },
    updateProductRetailPriceInTx: async (_tx, _id, _price, _disc, fields) => {
      lastUpdatedManagedFields = fields;
    },
    ...overrides,
  };

  return {
    deps,
    auditEvents,
    priceHistoryInserted,
    getLastSyncedPrimaryBarcode: () => lastSyncedPrimaryBarcode,
    getLastUpdatedManagedFields: () => lastUpdatedManagedFields,
  };
}

after(async () => {
  await closePool();
});

// ---------------------------------------------------------------------------
// 1. Shared Zod Contracts & Pure Business Helpers
// ---------------------------------------------------------------------------

test('Zod contracts validate money precision, productKind/parent invariants, safe variant keys, and manual price types', () => {
  assert.equal(moneyToCents('1599.90'), 159990n);
  assert.equal(moneyToCents('0'), 0n);

  // Variant without parentProductId rejected
  assert.equal(
    createOperationalProductBodySchema.safeParse({
      name: 'Футболка L',
      productKind: 'variant',
    }).success,
    false,
  );
  // Simple with parentProductId rejected
  assert.equal(
    createOperationalProductBodySchema.safeParse({
      name: 'Товар',
      productKind: 'simple',
      parentProductId: UUID_PROD_1,
    }).success,
    false,
  );
  // Discount exceeding retailPrice rejected
  assert.equal(
    createOperationalProductBodySchema.safeParse({
      name: 'Товар',
      retailPrice: '1000.00',
      retailDiscount: '1200.00',
    }).success,
    false,
  );
  // Unsafe prototype-pollution or invalid key in variantAttributes rejected
  assert.equal(
    createOperationalProductBodySchema.safeParse({
      name: 'Вариант',
      productKind: 'variant',
      parentProductId: UUID_PROD_1,
      variantAttributes: { constructor: 'evil' },
    }).success,
    false,
  );

  // Price history endpoint rejects FIFO 'cost' and 'purchase' priceTypes
  assert.equal(
    updateProductPriceBodySchema.safeParse({
      priceType: 'cost',
      price: '500.00',
      reason: 'Ручная подмена себестоимости',
    }).success,
    false,
  );
  assert.equal(
    updateProductPriceBodySchema.safeParse({
      priceType: 'retail',
      price: '1990.50',
      reason: 'Сезонная переоценка',
    }).success,
    true,
  );

  // Duplicate attributeIds in single PUT rejected
  assert.equal(
    setProductAttributesBodySchema.safeParse({
      values: [
        { attributeId: UUID_ATTR_1, value: 'Red' },
        { attributeId: UUID_ATTR_1, value: 'Blue' },
      ],
    }).success,
    false,
  );

  // Barcode format validation
  assert.equal(addProductBarcodeBodySchema.safeParse({ barcode: '12' }).success, false);
  assert.equal(addProductBarcodeBodySchema.safeParse({ barcode: '4607001234567' }).success, true);
});

test('canonicalizeVariantAttributes normalizes key order and case deterministically', () => {
  assert.equal(
    canonicalizeVariantAttributes({ size: '42', color: 'Черный' }),
    canonicalizeVariantAttributes({ COLOR: '  черный ', SIZE: '42' }),
  );
  assert.equal(canonicalizeVariantAttributes({}), null);
});

test('validateTypedAttributeValue enforces dataType, enum options, active status, and category scope', () => {
  const enumDef: AttributeDefinitionRow = {
    id: UUID_ATTR_1,
    code: 'color',
    name: 'Цвет',
    categoryId: UUID_CAT_1,
    dataType: 'enum',
    enumOptions: ['Черный', 'Белый'],
    isActive: true,
  };

  // Canonical enum match
  const matched = validateTypedAttributeValue(enumDef, UUID_CAT_1, '  черный ');
  assert.deepEqual(matched, {
    mode: 'upsert',
    attributeId: UUID_ATTR_1,
    valueText: 'Черный',
    valueNumber: null,
    valueBoolean: null,
  });

  // Invalid enum option rejected
  assert.throws(
    () => validateTypedAttributeValue(enumDef, UUID_CAT_1, 'Зеленый'),
    (err: unknown) => err instanceof AppError && err.code === 'VALIDATION_ERROR',
  );

  // Category mismatch rejected
  assert.throws(
    () => validateTypedAttributeValue(enumDef, UUID_CAT_2, 'Черный'),
    (err: unknown) => err instanceof AppError && err.code === 'ATTRIBUTE_CATEGORY_MISMATCH',
  );

  // Inactive attribute rejected
  assert.throws(
    () => validateTypedAttributeValue({ ...enumDef, isActive: false }, UUID_CAT_1, 'Черный'),
    (err: unknown) => err instanceof AppError && err.code === 'ATTRIBUTE_INACTIVE',
  );

  // Null clears value
  assert.deepEqual(validateTypedAttributeValue(enumDef, UUID_CAT_1, null), {
    mode: 'delete',
    attributeId: UUID_ATTR_1,
  });

  // Number & boolean checks
  const numDef: AttributeDefinitionRow = {
    ...enumDef,
    categoryId: null,
    dataType: 'number',
    enumOptions: null,
  };
  assert.deepEqual(validateTypedAttributeValue(numDef, UUID_CAT_2, '12,5'), {
    mode: 'upsert',
    attributeId: UUID_ATTR_1,
    valueText: null,
    valueNumber: '12.5',
    valueBoolean: null,
  });
  const boolDef: AttributeDefinitionRow = {
    ...enumDef,
    categoryId: null,
    dataType: 'boolean',
    enumOptions: null,
  };
  assert.deepEqual(validateTypedAttributeValue(boolDef, null, true), {
    mode: 'upsert',
    attributeId: UUID_ATTR_1,
    valueText: null,
    valueNumber: null,
    valueBoolean: true,
  });
});

// ---------------------------------------------------------------------------
// 2. Service RBAC, Invariants, Barcodes, Price History & Strict Audit
// ---------------------------------------------------------------------------

test('RBAC: seller and finance cannot mutate products, variants, attributes, barcodes, or prices (403 FORBIDDEN)', async () => {
  const { deps } = makeBaseDeps();
  const forbiddenRoles = [
    { name: 'seller', perms: DEFAULT_ROLE_PERMISSIONS.seller },
    { name: 'finance', perms: DEFAULT_ROLE_PERMISSIONS.finance },
  ];

  for (const role of forbiddenRoles) {
    const actor = { actorUserId: UUID_ACTOR, userPermissions: role.perms };
    await assert.rejects(
      () =>
        createOperationalProduct(
          {
            name: 'Новый товар',
            productKind: 'simple',
            unit: 'pcs',
            retailPrice: '100.00',
            retailDiscount: '0.00',
            isActive: true,
          },
          actor,
          deps,
        ),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
      `${role.name} must not create products`,
    );
    await assert.rejects(
      () => createProductVariant(UUID_PROD_1, { name: 'Var', retailDiscount: '0.00', isActive: true }, actor, deps),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () => setProductAttributeValues(UUID_PROD_1, { values: [] }, actor, deps),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () => addProductBarcode(UUID_PROD_1, { barcode: '4601234567890', isPrimary: true }, actor, deps),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        updateProductRetailPrice(
          UUID_PROD_1,
          { priceType: 'retail', price: '1500.00', reason: 'Тест' },
          actor,
          deps,
        ),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );
  }
});

test('getOperationalProductProfile masks cost fields for seller and exposes them for manager', async () => {
  const { deps } = makeBaseDeps();
  const sellerProfile = await getOperationalProductProfile(
    UUID_PROD_1,
    DEFAULT_ROLE_PERMISSIONS.seller,
    deps,
  );
  assert.equal(sellerProfile.costVisible, false);
  assert.equal(sellerProfile.lastCost, null);
  assert.equal(sellerProfile.lastPurchasePrice, null);

  const managerProfile = await getOperationalProductProfile(
    UUID_PROD_1,
    DEFAULT_ROLE_PERMISSIONS.manager,
    deps,
  );
  assert.equal(managerProfile.costVisible, true);
  assert.equal(managerProfile.lastCost, '1250.00');
});

test('Variants: enforces parent_template kind, blocks duplicate combinations, and blocks demoting/archiving parent with variants', async () => {
  const parentTemplate = makeSampleRow({
    id: UUID_PROD_1,
    name: 'Кроссовки Run',
    productKind: 'parent_template',
    retailPrice: '5990.00',
  });
  const simpleProduct = makeSampleRow({
    id: UUID_PROD_2,
    name: 'Обычный товар',
    productKind: 'simple',
  });

  const { deps, auditEvents, priceHistoryInserted } = makeBaseDeps({
    findOperationalProductRowById: async (id) => {
      if (id === UUID_PROD_1) return parentTemplate;
      if (id === UUID_PROD_2) return simpleProduct;
      return null;
    },
    findSiblingVariantAttributesInTx: async () => [
      { id: '00000000-0000-4000-8000-000000000199', variantAttributes: { size: '42', color: 'Black' } },
    ],
    countChildVariantsInTx: async () => 2,
  });

  const managerActor = {
    actorUserId: UUID_ACTOR,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.manager,
  };

  // Creating variant under simple product -> 400 INVALID_PARENT_PRODUCT_KIND
  await assert.rejects(
    () =>
      createProductVariant(
        UUID_PROD_2,
        { name: 'Вариант', retailDiscount: '0.00', isActive: true },
        managerActor,
        deps,
      ),
    (err: unknown) => err instanceof AppError && err.code === 'INVALID_PARENT_PRODUCT_KIND',
  );

  // Duplicate variant axis combination -> 409 DUPLICATE_VARIANT_COMBINATION
  await assert.rejects(
    () =>
      createProductVariant(
        UUID_PROD_1,
        {
          name: 'Кроссовки Run 42 Black',
          variantAttributes: { color: 'black', size: '42' },
          retailDiscount: '0.00',
          isActive: true,
        },
        managerActor,
        deps,
      ),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 409 && err.code === 'DUPLICATE_VARIANT_COMBINATION',
  );

  // Distinct combination succeeds, inherits parent retailPrice, logs price history + strict audit
  const createdVariant = await createProductVariant(
    UUID_PROD_1,
    {
      name: 'Кроссовки Run 43 Black',
      variantAttributes: { size: '43', color: 'Black' },
      retailDiscount: '0.00',
      isActive: true,
    },
    managerActor,
    deps,
  );
  assert.equal(createdVariant.productKind, 'variant');
  assert.equal(createdVariant.retailPrice, '5990.00');
  assert.equal(priceHistoryInserted.length, 1);
  assert.equal(auditEvents[0]?.action, 'catalog.product.variant_created');

  // Cannot demote parent_template with variants -> 409 PRODUCT_HAS_VARIANTS
  await assert.rejects(
    () => updateOperationalProduct(UUID_PROD_1, { productKind: 'simple' }, managerActor, deps),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 409 && err.code === 'PRODUCT_HAS_VARIANTS',
  );

  // Cannot archive parent_template with active variants -> 409 PRODUCT_HAS_ACTIVE_VARIANTS
  await assert.rejects(
    () => archiveOperationalProduct(UUID_PROD_1, managerActor, deps),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 409 && err.code === 'PRODUCT_HAS_ACTIVE_VARIANTS',
  );
});

test('CloudShop product edits track erpManagedFields, barcode deletion promotes next primary, and price change logs mandatory history', async () => {
  const cloudshopRow = makeSampleRow({
    id: UUID_PROD_1,
    source: 'cloudshop',
    isPreCutoverTest: false,
    retailPrice: '2000.00',
    retailDiscount: '300.00',
    primaryBarcode: '4600000000001',
    erpManagedFields: [],
  });

  let barcodesState: ProductBarcodeRow[] = [
    {
      id: UUID_BC_1,
      productId: UUID_PROD_1,
      barcode: '4600000000001',
      barcodeType: 'EAN13',
      isPrimary: true,
      source: 'cloudshop',
    },
    {
      id: UUID_BC_2,
      productId: UUID_PROD_1,
      barcode: '4600000000002',
      barcodeType: 'EAN13',
      isPrimary: false,
      source: 'erp',
    },
  ];

  const {
    deps,
    auditEvents,
    priceHistoryInserted,
    getLastSyncedPrimaryBarcode,
    getLastUpdatedManagedFields,
  } = makeBaseDeps({
    findOperationalProductRowById: async () => cloudshopRow,
    listProductBarcodesInTx: async () => barcodesState,
    deleteProductBarcodeInTx: async (_tx, _pid, bid) => {
      barcodesState = barcodesState.filter((b) => b.id !== bid);
      return true;
    },
  });

  const adminActor = {
    actorUserId: UUID_ACTOR,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.admin,
  };

  // 1. Update CloudShop name -> erpManagedFields records 'name'
  await updateOperationalProduct(UUID_PROD_1, { name: 'Обновленное имя' }, adminActor, deps);
  assert.deepEqual(getLastUpdatedManagedFields(), ['name']);

  // 2. Delete primary barcode -> promotes UUID_BC_2 and syncs primary_barcode
  await deleteProductBarcode(UUID_PROD_1, UUID_BC_1, adminActor, deps);
  assert.equal(getLastSyncedPrimaryBarcode(), '4600000000002');
  assert.deepEqual(getLastUpdatedManagedFields(), ['primary_barcode']);

  // 3. Price update below existing discount (300.00) without updating discount -> 400 VALIDATION_ERROR
  await assert.rejects(
    () =>
      updateProductRetailPrice(
        UUID_PROD_1,
        { priceType: 'retail', price: '250.00', reason: 'Слишком низкая цена' },
        adminActor,
        deps,
      ),
    (err: unknown) => err instanceof AppError && err.code === 'VALIDATION_ERROR',
  );

  // 4. Valid price update logs immutable history + audit
  const priceRes = await updateProductRetailPrice(
    UUID_PROD_1,
    { priceType: 'retail', price: '2490.00', retailDiscount: '190.00', reason: 'Переоценка Q1' },
    adminActor,
    deps,
  );
  assert.equal(priceRes.previousRetailPrice, '2000.00');
  assert.equal(priceRes.retailPrice, '2490.00');
  assert.equal(priceHistoryInserted.length, 1);
  assert.equal(priceHistoryInserted[0]?.reason, 'Переоценка Q1');
  assert.deepEqual(getLastUpdatedManagedFields(), ['retail_discount', 'retail_price']);
  assert.deepEqual(
    auditEvents.map((e) => e.action),
    [
      'catalog.product.updated',
      'catalog.product.barcode_deleted',
      'catalog.product.price_changed',
    ],
  );
});

// ---------------------------------------------------------------------------
// 3. Express Router Auth & RBAC Wiring Guard
// ---------------------------------------------------------------------------

test('productsRouter guards all Stage 3B.2 mutating routes with requirePermission(products.write)', () => {
  const stack = (
    productsRouter as unknown as {
      stack: Array<{
        name?: string;
        route?: {
          path: string;
          methods: Record<string, boolean>;
          stack: Array<{ handle: { name?: string } }>;
        };
      }>;
    }
  ).stack;

  const middlewareLayers = stack.filter((layer) => !layer.route);
  assert.ok(middlewareLayers.length >= 2);
  assert.equal(middlewareLayers[0]?.name, 'requireAuth');

  const routeMap = new Map<string, number>();
  for (const layer of stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      if (layer.route.methods[method]) {
        routeMap.set(`${method.toUpperCase()} ${layer.route.path}`, layer.route.stack.length);
      }
    }
  }

  assert.ok(routeMap.has('GET /:id/profile'), 'Missing GET /:id/profile');

  const writeRoutes = [
    'POST /',
    'PATCH /:id',
    'DELETE /:id',
    'POST /:id/restore',
    'POST /:id/variants',
    'PUT /:id/attributes',
    'POST /:id/barcodes',
    'PATCH /:id/barcodes/:barcodeId/primary',
    'DELETE /:id/barcodes/:barcodeId',
    'POST /:id/prices',
  ];

  for (const r of writeRoutes) {
    const count = routeMap.get(r) ?? 0;
    assert.ok(
      count >= 2,
      `Mutating route ${r} must have requirePermission('products.write') before handler (found ${count})`,
    );
  }
});

// ---------------------------------------------------------------------------
// 4. Migration 0011-Gated Live PostgreSQL Integration Test (Rolled Back)
// ---------------------------------------------------------------------------

test(
  'Stage 3B.2 PG integration (rolled back): product + variant + attributes + barcodes + retail price history + strict audit',
  async (t) => {
    const schemaCheck = normalizeRows<{ ready: boolean }>(
      await db.execute(sql`
        SELECT (
          to_regclass('public.brands') IS NOT NULL
          AND to_regclass('public.product_attributes') IS NOT NULL
          AND to_regclass('public.product_attribute_values') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'product_kind'
          )
        ) AS ready
      `),
    )[0];

    if (!schemaCheck?.ready) {
      t.skip(
        'Migration 0011_stage3b1_catalog_brands_attributes_variants.sql is not yet applied to target DB (requires SQL_ADMIN_USER)',
      );
      return;
    }

    await withRolledBackTx(async (tx) => {
      let usr = normalizeRows<{ id: string }>(
        await tx.execute(sql`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`),
      )[0];
      if (!usr) {
        usr = normalizeRows<{ id: string }>(
          await tx.execute(sql`
            INSERT INTO users (email, password_hash, full_name, is_active)
            VALUES ('stage3b2-test@example.local', 'not-a-real-hash', 'Stage 3B.2 Test', TRUE)
            RETURNING id
          `),
        )[0];
      }

      const txDeps: ProductsOperationalDeps = {
        withTransaction: async (fn) => fn(tx),
        resolveIsPreCutoverTestInTx,
        writeAuditLogStrict,
        findCategoryById: (id) => findCategoryById(id, tx),
        findBrandById: (id) => findBrandById(id, tx),
        findOperationalProductRowById: (id) => findOperationalProductRowById(id, tx),
        getProductOperationalProfileData: (id, opts) => getProductOperationalProfileData(id, opts, tx),
        countChildVariantsInTx,
        findSiblingVariantAttributesInTx,
        findProductAttributesByIdsInTx,
        insertOperationalProductInTx,
        updateOperationalProductInTx,
        upsertProductAttributeValueInTx,
        deleteProductAttributeValueInTx,
        updateProductManagedFieldsInTx,
        listProductBarcodesInTx,
        clearPrimaryBarcodesInTx,
        insertProductBarcodeInTx,
        setBarcodePrimaryFlagInTx,
        deleteProductBarcodeInTx,
        syncProductPrimaryBarcodeColumnInTx,
        insertPriceHistoryEntryInTx,
        updateProductRetailPriceInTx,
      };

      const ownerActor = {
        actorUserId: usr.id,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
      };

      const parent = await createOperationalProduct(
        {
          name: 'Тест Шаблон 3B2',
          productKind: 'parent_template',
          unit: 'pcs',
          retailPrice: '3500.00',
          retailDiscount: '0.00',
          isActive: true,
        },
        ownerActor,
        txDeps,
      );
      assert.equal(parent.productKind, 'parent_template');

      const variant = await createProductVariant(
        parent.id,
        {
          name: 'Тест Шаблон 3B2 — Размер M',
          variantAttributes: { size: 'M' },
          primaryBarcode: '4609990003321',
          retailDiscount: '0.00',
          isActive: true,
        },
        ownerActor,
        txDeps,
      );
      assert.equal(variant.productKind, 'variant');
      assert.equal(variant.primaryBarcode, '4609990003321');

      const priceRes = await updateProductRetailPrice(
        variant.id,
        { priceType: 'retail', price: '3990.00', reason: 'Интеграционный тест 3B2' },
        ownerActor,
        txDeps,
      );
      assert.equal(priceRes.retailPrice, '3990.00');
      assert.equal(priceRes.historyEntry.reason, 'Интеграционный тест 3B2');

      const edited = await updateOperationalProduct(
        variant.id,
        { name: 'Тест Шаблон 3B2 — Размер M (обновлён)', sku: 'TEST-3B2-M' },
        ownerActor,
        txDeps,
      );
      assert.equal(edited.sku, 'TEST-3B2-M');
      assert.ok(edited.erpManagedFields.includes('name'));
      assert.ok(edited.erpManagedFields.includes('sku'));

      const testAttr = await insertAttributeInTx(tx, {
        code: 'test_3b2_caliber',
        name: 'Калибр (тест 3B2)',
        categoryId: null,
        dataType: 'enum',
        unit: null,
        enumOptions: ['5.5', '6.35'],
        isVariantAxis: false,
        isRequired: false,
        isFilterable: true,
        sortOrder: 0,
        isActive: true,
        isPreCutoverTest: true,
        createdByUserId: usr.id,
      });

      const withAttr = await setProductAttributeValues(
        variant.id,
        { values: [{ attributeId: testAttr.id, value: '6.35' }] },
        ownerActor,
        txDeps,
      );
      assert.equal(withAttr.attributeValues.length, 1);
      assert.equal(withAttr.attributeValues[0].valueText, '6.35');

      const barcodesAfterAdd = await addProductBarcode(
        variant.id,
        { barcode: '4609990003322', barcodeType: 'EAN13', isPrimary: false },
        ownerActor,
        txDeps,
      );
      assert.equal(barcodesAfterAdd.length, 2);
      const secondBarcode = barcodesAfterAdd.find((b) => b.barcode === '4609990003322');
      assert.ok(secondBarcode);

      const barcodesAfterPrimary = await setPrimaryProductBarcode(
        variant.id,
        secondBarcode.id,
        ownerActor,
        txDeps,
      );
      assert.equal(
        barcodesAfterPrimary.find((b) => b.id === secondBarcode.id)?.isPrimary,
        true,
      );

      const barcodesAfterDelete = await deleteProductBarcode(
        variant.id,
        secondBarcode.id,
        ownerActor,
        txDeps,
      );
      assert.equal(barcodesAfterDelete.length, 1);
      assert.equal(barcodesAfterDelete[0].isPrimary, true);

      const archived = await archiveOperationalProduct(variant.id, ownerActor, txDeps);
      assert.equal(archived.isActive, false);

      const restored = await restoreOperationalProduct(variant.id, ownerActor, txDeps);
      assert.equal(restored.isActive, true);

      const auditRows = normalizeRows<{ cnt: number }>(
        await tx.execute(sql`
          SELECT count(*)::int AS cnt
          FROM audit_logs
          WHERE entity_type = 'product'
            AND entity_id IN (${parent.id}::uuid, ${variant.id}::uuid)
        `),
      );
      assert.ok((auditRows[0]?.cnt ?? 0) >= 9);
    });
  },
);
