import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  DEFAULT_ROLE_PERMISSIONS,
  catalogDictionaryIdParamSchema,
  createAttributeBodySchema,
  createBrandBodySchema,
  createCategoryBodySchema,
  updateAttributeBodySchema,
  updateBrandBodySchema,
  type BrandItem,
  type CatalogCategoryAdminItem,
  type ProductAttributeItem,
} from '../shared/index.ts';
import { catalogDictionariesRouter } from '../backend/src/api/routes/catalog-dictionaries.routes.ts';
import {
  closePool,
  db,
  withTransaction,
  type DbExecutor,
} from '../backend/src/infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../backend/src/repositories/audit.repository.ts';
import {
  findAttributeById,
  findBrandById,
  findCategoryById,
  getCategoryParentMap,
  insertAttributeInTx,
  insertBrandInTx,
  insertCategoryInTx,
  listBrands,
  listCategoriesAdmin,
  listProductAttributes,
  updateAttributeInTx,
  updateBrandInTx,
  updateCategoryInTx,
} from '../backend/src/repositories/catalog-dictionaries.repository.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  archiveCatalogBrand,
  archiveCatalogCategory,
  assertNoCategoryCycle,
  createCatalogAttribute,
  createCatalogBrand,
  createCatalogCategory,
  mergeErpManagedFields,
  slugifyCatalogLabel,
  updateCatalogAttribute,
  updateCatalogBrand,
  updateCatalogCategory,
  type CatalogDictionariesDeps,
} from '../backend/src/services/catalog-dictionaries.service.ts';
import { resolveIsPreCutoverTestInTx } from '../backend/src/services/document-lifecycle.service.ts';

const UUID_ACTOR = '00000000-0000-4000-8000-000000000001';
const UUID_A = '00000000-0000-4000-8000-000000000010';
const UUID_B = '00000000-0000-4000-8000-000000000020';
const UUID_C = '00000000-0000-4000-8000-000000000030';
const UUID_ATTR = '00000000-0000-4000-8000-000000000040';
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

function makeBaseDeps(overrides: Partial<CatalogDictionariesDeps> = {}): {
  deps: CatalogDictionariesDeps;
  auditEvents: Array<{ action: string; entityType: string; entityId?: string | null; newValues?: unknown }>;
} {
  const auditEvents: Array<{
    action: string;
    entityType: string;
    entityId?: string | null;
    newValues?: unknown;
  }> = [];

  const dummyTx = {} as DbExecutor;
  const deps: CatalogDictionariesDeps = {
    withTransaction: async (fn) => fn(dummyTx),
    resolveIsPreCutoverTestInTx: async () => true,
    writeAuditLogStrict: async (entry) => {
      auditEvents.push({
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        newValues: entry.newValues,
      });
      return { id: '00000000-0000-4000-8000-000000000099' };
    },
    listBrands: async () => [],
    findBrandById: async () => null,
    insertBrandInTx: async (_tx, input) => ({
      id: UUID_A,
      name: input.name,
      slug: input.slug,
      description: input.description,
      country: input.country,
      websiteUrl: input.websiteUrl,
      isActive: input.isActive,
      source: 'erp',
      isPreCutoverTest: input.isPreCutoverTest,
      productsCount: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    }),
    updateBrandInTx: async (_tx, id, input) => ({
      id,
      name: input.name,
      slug: input.slug,
      description: input.description,
      country: input.country,
      websiteUrl: input.websiteUrl,
      isActive: input.isActive,
      source: 'erp',
      isPreCutoverTest: true,
      productsCount: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    }),
    listCategoriesAdmin: async () => [],
    findCategoryById: async () => null,
    getCategoryParentMap: async () => new Map(),
    insertCategoryInTx: async (_tx, input) => ({
      id: UUID_A,
      parentId: input.parentId,
      parentName: null,
      name: input.name,
      slug: input.slug,
      sortOrder: input.sortOrder,
      isActive: input.isActive,
      source: 'erp',
      erpManagedFields: [],
      isPreCutoverTest: input.isPreCutoverTest,
      productsCount: 0,
      childrenCount: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    }),
    updateCategoryInTx: async (_tx, id, input) => ({
      id,
      parentId: input.parentId,
      parentName: null,
      name: input.name,
      slug: input.slug,
      sortOrder: input.sortOrder,
      isActive: input.isActive,
      source: 'cloudshop',
      erpManagedFields: input.erpManagedFields,
      isPreCutoverTest: false,
      productsCount: 4,
      childrenCount: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    }),
    listProductAttributes: async () => [],
    findAttributeById: async () => null,
    insertAttributeInTx: async (_tx, input) => ({
      id: UUID_ATTR,
      code: input.code,
      name: input.name,
      categoryId: input.categoryId,
      categoryName: null,
      dataType: input.dataType,
      unit: input.unit,
      enumOptions: input.enumOptions,
      isVariantAxis: input.isVariantAxis,
      isRequired: input.isRequired,
      isFilterable: input.isFilterable,
      sortOrder: input.sortOrder,
      isActive: input.isActive,
      isPreCutoverTest: input.isPreCutoverTest,
      valuesCount: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    }),
    updateAttributeInTx: async (_tx, id, input) => ({
      id,
      code: 'color',
      name: input.name,
      categoryId: input.categoryId,
      categoryName: null,
      dataType: 'enum',
      unit: input.unit,
      enumOptions: input.enumOptions,
      isVariantAxis: input.isVariantAxis,
      isRequired: input.isRequired,
      isFilterable: input.isFilterable,
      sortOrder: input.sortOrder,
      isActive: input.isActive,
      isPreCutoverTest: true,
      valuesCount: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    }),
    ...overrides,
  };

  return { deps, auditEvents };
}

after(async () => {
  await closePool();
});

// ---------------------------------------------------------------------------
// 1. Helpers & Zod Contract Validation
// ---------------------------------------------------------------------------

test('slugifyCatalogLabel transliterates Cyrillic, collapses separators, and falls back safely', () => {
  assert.equal(slugifyCatalogLabel('Кроссовки Nike Air Max 90!'), 'krossovki-nike-air-max-90');
  assert.equal(slugifyCatalogLabel('  Щётка / Ёлочка  '), 'schyotka-yolochka');
  assert.equal(slugifyCatalogLabel('   !!!   '), 'item');
});

test('mergeErpManagedFields deduplicates and sorts managed field names', () => {
  assert.deepEqual(
    mergeErpManagedFields(['sort_order', 'name'], ['name', 'parent_id']),
    ['name', 'parent_id', 'sort_order'],
  );
});

test('assertNoCategoryCycle rejects self-parenting and multi-hop cycles while allowing valid hierarchy', () => {
  const parentMap = new Map<string, string | null>([
    [UUID_A, null],
    [UUID_B, UUID_A],
    [UUID_C, UUID_B],
  ]);

  assert.throws(
    () => assertNoCategoryCycle(UUID_A, UUID_A, parentMap),
    (err: unknown) => err instanceof AppError && err.statusCode === 400 && err.code === 'CATEGORY_CYCLE_DETECTED',
  );

  // Moving A under C creates A -> C -> B -> A cycle
  assert.throws(
    () => assertNoCategoryCycle(UUID_A, UUID_C, parentMap),
    (err: unknown) => err instanceof AppError && err.statusCode === 400 && err.code === 'CATEGORY_CYCLE_DETECTED',
  );

  // Moving C directly under A or root is valid
  assert.doesNotThrow(() => assertNoCategoryCycle(UUID_C, UUID_A, parentMap));
  assert.doesNotThrow(() => assertNoCategoryCycle(UUID_C, null, parentMap));
});

test('Zod contracts enforce safe website URLs, strict enumOptions rules, and UUID params', () => {
  assert.equal(
    createBrandBodySchema.safeParse({ name: 'Nike', websiteUrl: 'javascript:alert(1)' }).success,
    false,
  );
  assert.equal(
    createBrandBodySchema.safeParse({ name: 'Nike', websiteUrl: 'data:text/html,<h1>x</h1>' }).success,
    false,
  );
  const validBrand = createBrandBodySchema.parse({
    name: '  New Balance  ',
    websiteUrl: 'https://newbalance.com',
    country: 'USA',
  });
  assert.equal(validBrand.name, 'New Balance');
  assert.equal(validBrand.websiteUrl, 'https://newbalance.com');

  assert.equal(updateBrandBodySchema.safeParse({}).success, false);
  assert.equal(catalogDictionaryIdParamSchema.safeParse({ id: 'not-a-uuid' }).success, false);
  assert.equal(catalogDictionaryIdParamSchema.safeParse({ id: UUID_A }).success, true);

  // Attribute enum validation & case-insensitive deduplication
  assert.equal(
    createAttributeBodySchema.safeParse({
      code: 'size',
      name: 'Размер',
      dataType: 'enum',
      enumOptions: [],
    }).success,
    false,
  );
  assert.equal(
    createAttributeBodySchema.safeParse({
      code: 'weight',
      name: 'Вес',
      dataType: 'number',
      enumOptions: ['100g'],
    }).success,
    false,
  );
  assert.equal(
    createAttributeBodySchema.safeParse({
      code: '123_invalid',
      name: 'Плохой код',
      dataType: 'string',
    }).success,
    false,
  );

  const parsedEnumAttr = createAttributeBodySchema.parse({
    code: 'COLOR',
    name: 'Цвет',
    dataType: 'enum',
    enumOptions: ['Черный', 'черный', 'Белый'],
    isVariantAxis: true,
  });
  assert.equal(parsedEnumAttr.code, 'color');
  assert.deepEqual(parsedEnumAttr.enumOptions, ['Черный', 'Белый']);
  assert.equal(updateAttributeBodySchema.safeParse({}).success, false);
  assert.equal(createCategoryBodySchema.safeParse({ name: 'Обувь' }).success, true);
});

// ---------------------------------------------------------------------------
// 2. Service RBAC, Business Rules, & Strict Audit
// ---------------------------------------------------------------------------

test('RBAC: seller and finance cannot mutate brands, categories, or attributes (403 FORBIDDEN)', async () => {
  const { deps } = makeBaseDeps();
  const forbiddenRoles = [
    { name: 'seller', perms: DEFAULT_ROLE_PERMISSIONS.seller },
    { name: 'finance', perms: DEFAULT_ROLE_PERMISSIONS.finance },
  ];

  for (const role of forbiddenRoles) {
    const actor = { actorUserId: UUID_ACTOR, userPermissions: role.perms };
    await assert.rejects(
      () => createCatalogBrand({ name: 'Puma', isActive: true }, actor, deps),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
      `${role.name} must not create brands`,
    );
    await assert.rejects(
      () => createCatalogCategory({ name: 'Одежда', sortOrder: 0, isActive: true }, actor, deps),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
      `${role.name} must not create categories`,
    );
    await assert.rejects(
      () =>
        createCatalogAttribute(
          {
            code: 'color',
            name: 'Цвет',
            dataType: 'string',
            isVariantAxis: false,
            isRequired: false,
            isFilterable: true,
            sortOrder: 0,
            isActive: true,
          },
          actor,
          deps,
        ),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
      `${role.name} must not create attributes`,
    );
  }
});

test('Brands service: manager creates/updates/archives brand with strict audit and maps PG 23505 to 409', async () => {
  const existingBrand: BrandItem = {
    id: UUID_A,
    name: 'Асикс',
    slug: 'asiks',
    description: null,
    country: 'Japan',
    websiteUrl: null,
    isActive: true,
    source: 'erp',
    isPreCutoverTest: true,
    productsCount: 0,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };

  const { deps, auditEvents } = makeBaseDeps({
    findBrandById: async () => existingBrand,
  });

  const managerActor = {
    actorUserId: UUID_ACTOR,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.manager,
    requestId: 'req-brand-1',
  };

  const created = await createCatalogBrand(
    { name: 'Асикс', country: 'Japan', isActive: true },
    managerActor,
    deps,
  );
  assert.equal(created.slug, 'asiks');
  assert.equal(created.isPreCutoverTest, true);

  const updated = await updateCatalogBrand(UUID_A, { name: 'ASICS' }, managerActor, deps);
  assert.equal(updated.name, 'ASICS');

  const archived = await archiveCatalogBrand(UUID_A, managerActor, deps);
  assert.equal(archived.isActive, false);

  assert.deepEqual(
    auditEvents.map((e) => e.action),
    ['catalog.brand.created', 'catalog.brand.updated', 'catalog.brand.updated'],
  );

  // Duplicate conflict -> 409 DUPLICATE_ENTITY
  const { deps: dupDeps } = makeBaseDeps({
    insertBrandInTx: async () => {
      const pgErr = new Error('duplicate key') as Error & { code: string; constraint: string };
      pgErr.code = '23505';
      pgErr.constraint = 'idx_brands_slug_unique';
      throw pgErr;
    },
  });

  await assert.rejects(
    () => createCatalogBrand({ name: 'ASICS', isActive: true }, managerActor, dupDeps),
    (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === 'DUPLICATE_ENTITY',
  );
});

test('Categories service: tracks erpManagedFields on CloudShop edits and blocks archiving category with active children', async () => {
  const cloudshopCategory: CatalogCategoryAdminItem = {
    id: UUID_A,
    parentId: null,
    parentName: null,
    name: 'Кроссовки',
    slug: 'krossovki',
    sortOrder: 10,
    isActive: true,
    source: 'cloudshop',
    erpManagedFields: [],
    isPreCutoverTest: false,
    productsCount: 15,
    childrenCount: 2,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };

  const { deps, auditEvents } = makeBaseDeps({
    findCategoryById: async (id) => (id === UUID_A ? cloudshopCategory : null),
  });
  const adminActor = {
    actorUserId: UUID_ACTOR,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.admin,
  };

  // Editing name appends 'name' into erpManagedFields
  const renamed = await updateCatalogCategory(
    UUID_A,
    { name: 'Беговые кроссовки', sortOrder: 20 },
    adminActor,
    deps,
  );
  assert.deepEqual(renamed.erpManagedFields, ['name', 'sort_order']);
  assert.equal(auditEvents[0]?.action, 'catalog.category.updated');

  // Archiving category with active children returns 409 CATEGORY_HAS_ACTIVE_CHILDREN
  await assert.rejects(
    () => archiveCatalogCategory(UUID_A, adminActor, deps),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 409 && err.code === 'CATEGORY_HAS_ACTIVE_CHILDREN',
  );
});

test('Attributes service: validates enumOptions consistency on update and logs strict audit', async () => {
  const stringAttr: ProductAttributeItem = {
    id: UUID_ATTR,
    code: 'material',
    name: 'Материал',
    categoryId: null,
    categoryName: null,
    dataType: 'string',
    unit: null,
    enumOptions: null,
    isVariantAxis: false,
    isRequired: false,
    isFilterable: true,
    sortOrder: 0,
    isActive: true,
    isPreCutoverTest: true,
    valuesCount: 0,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };

  const enumAttr: ProductAttributeItem = {
    ...stringAttr,
    id: UUID_B,
    code: 'size',
    name: 'Размер',
    dataType: 'enum',
    enumOptions: ['40', '41', '42'],
    isVariantAxis: true,
  };

  const { deps, auditEvents } = makeBaseDeps({
    findAttributeById: async (id) => {
      if (id === UUID_ATTR) return stringAttr;
      if (id === UUID_B) return enumAttr;
      return null;
    },
  });
  const ownerActor = {
    actorUserId: UUID_ACTOR,
    userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
  };

  // Non-enum rejects non-empty enumOptions
  await assert.rejects(
    () => updateCatalogAttribute(UUID_ATTR, { enumOptions: ['Кожа'] }, ownerActor, deps),
    (err: unknown) => err instanceof AppError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  // Enum rejects empty enumOptions
  await assert.rejects(
    () => updateCatalogAttribute(UUID_B, { enumOptions: [] }, ownerActor, deps),
    (err: unknown) => err instanceof AppError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );

  // Valid enum update succeeds with strict audit
  const updated = await updateCatalogAttribute(
    UUID_B,
    { enumOptions: ['40', '41', '42', '43'] },
    ownerActor,
    deps,
  );
  assert.deepEqual(updated.enumOptions, ['40', '41', '42', '43']);
  assert.equal(auditEvents[0]?.action, 'catalog.attribute.updated');
});

// ---------------------------------------------------------------------------
// 3. Express Router Auth & RBAC Wiring Guard
// ---------------------------------------------------------------------------

test('catalogDictionariesRouter mounts requireAuth + products.read and guards every mutating route with products.write', () => {
  const stack = (
    catalogDictionariesRouter as unknown as {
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

  // Router-level middleware: requireAuth + requirePermission('products.read')
  const middlewareLayers = stack.filter((layer) => !layer.route);
  assert.ok(middlewareLayers.length >= 2, 'Expected requireAuth and requirePermission router middlewares');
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

  const expectedReadRoutes = ['GET /brands', 'GET /categories', 'GET /attributes'];
  const expectedWriteRoutes = [
    'POST /brands',
    'PATCH /brands/:id',
    'DELETE /brands/:id',
    'POST /categories',
    'PATCH /categories/:id',
    'DELETE /categories/:id',
    'POST /attributes',
    'PATCH /attributes/:id',
    'DELETE /attributes/:id',
  ];

  for (const r of expectedReadRoutes) {
    assert.ok(routeMap.has(r), `Missing read route ${r}`);
  }
  for (const r of expectedWriteRoutes) {
    const handlersCount = routeMap.get(r) ?? 0;
    assert.ok(
      handlersCount >= 2,
      `Mutating route ${r} must include requirePermission('products.write') before handler (found ${handlersCount})`,
    );
  }
});

// ---------------------------------------------------------------------------
// 4. Migration 0011-Gated Live PostgreSQL Integration Test (Rolled Back)
// ---------------------------------------------------------------------------

test(
  'Stage 3B.1 PG integration (rolled back): brands, categories, and attributes CRUD + strict audit when migration 0011 is applied',
  async (t) => {
    const schemaCheck = normalizeRows<{ ready: boolean }>(
      await db.execute(sql`
        SELECT (
          to_regclass('public.brands') IS NOT NULL
          AND to_regclass('public.product_attributes') IS NOT NULL
          AND to_regclass('public.product_attribute_values') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'categories' AND column_name = 'erp_managed_fields'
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
            VALUES ('stage3b1-test@example.local', 'not-a-real-hash', 'Stage 3B.1 Test', TRUE)
            RETURNING id
          `),
        )[0];
      }

      const txDeps: CatalogDictionariesDeps = {
        withTransaction: async (fn) => fn(tx),
        resolveIsPreCutoverTestInTx,
        writeAuditLogStrict,
        listBrands: (q) => listBrands(q, tx),
        findBrandById: (id) => findBrandById(id, tx),
        insertBrandInTx,
        updateBrandInTx,
        listCategoriesAdmin: (q) => listCategoriesAdmin(q, tx),
        findCategoryById: (id) => findCategoryById(id, tx),
        getCategoryParentMap,
        insertCategoryInTx,
        updateCategoryInTx,
        listProductAttributes: (q) => listProductAttributes(q, tx),
        findAttributeById: (id) => findAttributeById(id, tx),
        insertAttributeInTx,
        updateAttributeInTx,
      };

      const ownerActor = {
        actorUserId: usr.id,
        userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
      };

      const brand = await createCatalogBrand(
        { name: 'Тестовый Бренд 3B1', country: 'Russia', isActive: true },
        ownerActor,
        txDeps,
      );
      assert.equal(brand.source, 'erp');

      const rootCat = await createCatalogCategory(
        { name: 'Тест Категория 3B1', sortOrder: 1, isActive: true },
        ownerActor,
        txDeps,
      );
      const childCat = await createCatalogCategory(
        { name: 'Тест Подкатегория 3B1', parentId: rootCat.id, sortOrder: 2, isActive: true },
        ownerActor,
        txDeps,
      );

      // Cycle detection on real DB hierarchy
      await assert.rejects(
        () => updateCatalogCategory(rootCat.id, { parentId: childCat.id }, ownerActor, txDeps),
        (err: unknown) => err instanceof AppError && err.code === 'CATEGORY_CYCLE_DETECTED',
      );

      const attr = await createCatalogAttribute(
        {
          code: 'stage3b1_size',
          name: 'Размер 3B1',
          categoryId: rootCat.id,
          dataType: 'enum',
          enumOptions: ['S', 'M', 'L'],
          isVariantAxis: true,
          isRequired: false,
          isFilterable: true,
          sortOrder: 1,
          isActive: true,
        },
        ownerActor,
        txDeps,
      );
      assert.equal(attr.categoryId, rootCat.id);
      assert.deepEqual(attr.enumOptions, ['S', 'M', 'L']);

      // Verify strict audit records exist in audit_logs inside this transaction
      const auditCount = normalizeRows<{ cnt: string }>(
        await tx.execute(sql`
          SELECT count(*)::text AS cnt
          FROM audit_logs
          WHERE entity_id IN (${brand.id}::uuid, ${rootCat.id}::uuid, ${childCat.id}::uuid, ${attr.id}::uuid)
        `),
      )[0];
      assert.equal(Number(auditCount?.cnt ?? 0), 4);
    });
  },
);
