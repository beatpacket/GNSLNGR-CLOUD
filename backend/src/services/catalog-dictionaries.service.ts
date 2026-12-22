import type {
  AttributeListQuery,
  BrandItem,
  BrandListQuery,
  CatalogCategoryAdminItem,
  CategoryListQuery,
  CreateAttributeBody,
  CreateBrandBody,
  CreateCategoryBody,
  PermissionCode,
  ProductAttributeItem,
  UpdateAttributeBody,
  UpdateBrandBody,
  UpdateCategoryBody,
} from '../../../shared/index.ts';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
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
} from '../repositories/catalog-dictionaries.repository.ts';
import { AppError } from './auth.service.ts';
import { resolveIsPreCutoverTestInTx } from './document-lifecycle.service.ts';

const CYRILLIC_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh',
  з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function slugifyCatalogLabel(input: string): string {
  const lower = input.trim().toLowerCase();
  let transliterated = '';
  for (const ch of lower) {
    transliterated += CYRILLIC_MAP[ch] ?? ch;
  }
  const slug = transliterated
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 120);
  return slug || 'item';
}

export function mergeErpManagedFields(
  existing: readonly string[],
  newlyManaged: readonly string[],
): string[] {
  const set = new Set<string>(existing);
  for (const field of newlyManaged) {
    set.add(field);
  }
  return Array.from(set).sort();
}

export function assertNoCategoryCycle(
  categoryId: string,
  targetParentId: string | null,
  parentMap: ReadonlyMap<string, string | null>,
): void {
  if (!targetParentId) return;
  if (targetParentId === categoryId) {
    throw new AppError(
      400,
      'CATEGORY_CYCLE_DETECTED',
      'Категория не может быть родительской сама для себя.',
    );
  }

  let cursor: string | null = targetParentId;
  const visited = new Set<string>([categoryId]);
  let guard = 0;
  while (cursor && guard < 100) {
    if (visited.has(cursor)) {
      throw new AppError(
        400,
        'CATEGORY_CYCLE_DETECTED',
        'Обнаружен цикл в иерархии категорий. Выберите другого родителя.',
      );
    }
    visited.add(cursor);
    cursor = parentMap.get(cursor) ?? null;
    guard += 1;
  }
}

function extractPgErrorCode(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let i = 0; i < 6 && current && typeof current === 'object'; i += 1) {
    const obj = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof obj.code === 'string') {
      return {
        code: obj.code,
        ...(typeof obj.constraint === 'string' ? { constraint: obj.constraint } : {}),
      };
    }
    current = obj.cause;
  }
  return {};
}

function mapUniqueConflict(error: unknown, fallbackMessage: string): never {
  const pg = extractPgErrorCode(error);
  if (pg.code === '23505') {
    throw new AppError(409, 'DUPLICATE_ENTITY', fallbackMessage, {
      ...(pg.constraint ? { constraint: pg.constraint } : {}),
    });
  }
  throw error;
}

function assertCatalogWritePermission(permissions: readonly PermissionCode[]): void {
  if (!permissions.includes('products.write')) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Недостаточно прав для изменения справочников каталога (требуется products.write).',
      { requiredPermission: 'products.write' },
    );
  }
}

export interface CatalogActorContext {
  actorUserId: string;
  userPermissions: readonly PermissionCode[];
  requestId?: string | null;
}

export interface CatalogDictionariesDeps {
  withTransaction: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  resolveIsPreCutoverTestInTx: typeof resolveIsPreCutoverTestInTx;
  writeAuditLogStrict: typeof writeAuditLogStrict;
  listBrands: typeof listBrands;
  findBrandById: typeof findBrandById;
  insertBrandInTx: typeof insertBrandInTx;
  updateBrandInTx: typeof updateBrandInTx;
  listCategoriesAdmin: typeof listCategoriesAdmin;
  findCategoryById: typeof findCategoryById;
  getCategoryParentMap: typeof getCategoryParentMap;
  insertCategoryInTx: typeof insertCategoryInTx;
  updateCategoryInTx: typeof updateCategoryInTx;
  listProductAttributes: typeof listProductAttributes;
  findAttributeById: typeof findAttributeById;
  insertAttributeInTx: typeof insertAttributeInTx;
  updateAttributeInTx: typeof updateAttributeInTx;
}

const defaultDeps: CatalogDictionariesDeps = {
  withTransaction,
  resolveIsPreCutoverTestInTx,
  writeAuditLogStrict,
  listBrands,
  findBrandById,
  insertBrandInTx,
  updateBrandInTx,
  listCategoriesAdmin,
  findCategoryById,
  getCategoryParentMap,
  insertCategoryInTx,
  updateCategoryInTx,
  listProductAttributes,
  findAttributeById,
  insertAttributeInTx,
  updateAttributeInTx,
};

// ---------------------------------------------------------------------------
// Brands Service
// ---------------------------------------------------------------------------

export async function getCatalogBrands(
  query: BrandListQuery,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<{ items: BrandItem[] }> {
  const items = await deps.listBrands(query);
  return { items };
}

export async function createCatalogBrand(
  body: CreateBrandBody,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<BrandItem> {
  assertCatalogWritePermission(actor.userPermissions);

  const slug = body.slug ?? slugifyCatalogLabel(body.name);

  try {
    return await deps.withTransaction(async (tx) => {
      const isPreCutoverTest = await deps.resolveIsPreCutoverTestInTx(tx);
      const created = await deps.insertBrandInTx(tx, {
        name: body.name,
        slug,
        description: body.description ?? null,
        country: body.country ?? null,
        websiteUrl: body.websiteUrl ?? null,
        isActive: body.isActive ?? true,
        isPreCutoverTest,
        createdByUserId: actor.actorUserId,
      });

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.brand.created',
          entityType: 'brand',
          entityId: created.id,
          newValues: { name: created.name, slug: created.slug, isActive: created.isActive },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return created;
    });
  } catch (error) {
    mapUniqueConflict(error, 'Бренд с таким названием или slug уже существует.');
  }
}

export async function updateCatalogBrand(
  id: string,
  body: UpdateBrandBody,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<BrandItem> {
  assertCatalogWritePermission(actor.userPermissions);

  try {
    return await deps.withTransaction(async (tx) => {
      const existing = await deps.findBrandById(id, tx);
      if (!existing) {
        throw new AppError(404, 'BRAND_NOT_FOUND', 'Бренд не найден.');
      }

      const nextName = body.name ?? existing.name;
      const nextSlug = body.slug ?? existing.slug;
      const nextDescription =
        body.description !== undefined ? body.description : existing.description;
      const nextCountry = body.country !== undefined ? body.country : existing.country;
      const nextWebsite = body.websiteUrl !== undefined ? body.websiteUrl : existing.websiteUrl;
      const nextActive = body.isActive !== undefined ? body.isActive : existing.isActive;

      const updated = await deps.updateBrandInTx(tx, id, {
        name: nextName,
        slug: nextSlug,
        description: nextDescription,
        country: nextCountry,
        websiteUrl: nextWebsite,
        isActive: nextActive,
      });
      if (!updated) {
        throw new AppError(404, 'BRAND_NOT_FOUND', 'Бренд не найден.');
      }

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.brand.updated',
          entityType: 'brand',
          entityId: updated.id,
          oldValues: { name: existing.name, slug: existing.slug, isActive: existing.isActive },
          newValues: { name: updated.name, slug: updated.slug, isActive: updated.isActive },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return updated;
    });
  } catch (error) {
    mapUniqueConflict(error, 'Бренд с таким названием или slug уже существует.');
  }
}

export async function archiveCatalogBrand(
  id: string,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<BrandItem> {
  return updateCatalogBrand(id, { isActive: false }, actor, deps);
}

// ---------------------------------------------------------------------------
// Categories Service
// ---------------------------------------------------------------------------

export async function getCatalogCategoriesAdmin(
  query: CategoryListQuery,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<{ items: CatalogCategoryAdminItem[] }> {
  const items = await deps.listCategoriesAdmin(query);
  return { items };
}

export async function createCatalogCategory(
  body: CreateCategoryBody,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<CatalogCategoryAdminItem> {
  assertCatalogWritePermission(actor.userPermissions);

  try {
    return await deps.withTransaction(async (tx) => {
      if (body.parentId) {
        const parent = await deps.findCategoryById(body.parentId, tx);
        if (!parent) {
          throw new AppError(404, 'PARENT_CATEGORY_NOT_FOUND', 'Родительская категория не найдена.');
        }
      }

      const isPreCutoverTest = await deps.resolveIsPreCutoverTestInTx(tx);
      const slug = body.slug ?? slugifyCatalogLabel(body.name);

      const created = await deps.insertCategoryInTx(tx, {
        name: body.name,
        parentId: body.parentId ?? null,
        slug,
        sortOrder: body.sortOrder ?? 0,
        isActive: body.isActive ?? true,
        isPreCutoverTest,
      });

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.category.created',
          entityType: 'category',
          entityId: created.id,
          newValues: {
            name: created.name,
            parentId: created.parentId,
            slug: created.slug,
            sortOrder: created.sortOrder,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return created;
    });
  } catch (error) {
    mapUniqueConflict(error, 'Категория с таким slug уже существует.');
  }
}

export async function updateCatalogCategory(
  id: string,
  body: UpdateCategoryBody,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<CatalogCategoryAdminItem> {
  assertCatalogWritePermission(actor.userPermissions);

  try {
    return await deps.withTransaction(async (tx) => {
      const existing = await deps.findCategoryById(id, tx);
      if (!existing) {
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Категория не найдена.');
      }

      const nextParentId = body.parentId !== undefined ? body.parentId : existing.parentId;
      if (nextParentId !== existing.parentId && nextParentId !== null) {
        const parent = await deps.findCategoryById(nextParentId, tx);
        if (!parent) {
          throw new AppError(404, 'PARENT_CATEGORY_NOT_FOUND', 'Родительская категория не найдена.');
        }
        const parentMap = await deps.getCategoryParentMap(tx);
        assertNoCategoryCycle(id, nextParentId, parentMap);
      }

      const nextActive = body.isActive !== undefined ? body.isActive : existing.isActive;
      if (!nextActive && existing.childrenCount > 0) {
        throw new AppError(
          409,
          'CATEGORY_HAS_ACTIVE_CHILDREN',
          'Невозможно архивировать категорию, пока у неё есть активные подкатегории.',
          { childrenCount: existing.childrenCount },
        );
      }

      const changedFields: string[] = [];
      if (body.name !== undefined && body.name !== existing.name) changedFields.push('name');
      if (body.parentId !== undefined && body.parentId !== existing.parentId) {
        changedFields.push('parent_id');
      }
      if (body.slug !== undefined && body.slug !== existing.slug) changedFields.push('slug');
      if (body.sortOrder !== undefined && body.sortOrder !== existing.sortOrder) {
        changedFields.push('sort_order');
      }
      if (body.isActive !== undefined && body.isActive !== existing.isActive) {
        changedFields.push('is_active');
      }

      const nextManagedFields = mergeErpManagedFields(existing.erpManagedFields, changedFields);

      const updated = await deps.updateCategoryInTx(tx, id, {
        name: body.name ?? existing.name,
        parentId: nextParentId,
        slug: body.slug !== undefined ? body.slug : existing.slug,
        sortOrder: body.sortOrder ?? existing.sortOrder,
        isActive: nextActive,
        erpManagedFields: nextManagedFields,
      });
      if (!updated) {
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Категория не найдена.');
      }

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.category.updated',
          entityType: 'category',
          entityId: updated.id,
          oldValues: {
            name: existing.name,
            parentId: existing.parentId,
            isActive: existing.isActive,
          },
          newValues: {
            name: updated.name,
            parentId: updated.parentId,
            isActive: updated.isActive,
            erpManagedFields: updated.erpManagedFields,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return updated;
    });
  } catch (error) {
    mapUniqueConflict(error, 'Категория с таким slug уже существует.');
  }
}

export async function archiveCatalogCategory(
  id: string,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<CatalogCategoryAdminItem> {
  return updateCatalogCategory(id, { isActive: false }, actor, deps);
}

// ---------------------------------------------------------------------------
// Product Attributes Service
// ---------------------------------------------------------------------------

export async function getCatalogAttributes(
  query: AttributeListQuery,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<{ items: ProductAttributeItem[] }> {
  const items = await deps.listProductAttributes(query);
  return { items };
}

export async function createCatalogAttribute(
  body: CreateAttributeBody,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<ProductAttributeItem> {
  assertCatalogWritePermission(actor.userPermissions);

  try {
    return await deps.withTransaction(async (tx) => {
      if (body.categoryId) {
        const category = await deps.findCategoryById(body.categoryId, tx);
        if (!category) {
          throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Указанная категория не найдена.');
        }
      }

      const isPreCutoverTest = await deps.resolveIsPreCutoverTestInTx(tx);
      const created = await deps.insertAttributeInTx(tx, {
        code: body.code,
        name: body.name,
        categoryId: body.categoryId ?? null,
        dataType: body.dataType,
        unit: body.unit ?? null,
        enumOptions: body.dataType === 'enum' ? (body.enumOptions ?? null) : null,
        isVariantAxis: body.isVariantAxis ?? false,
        isRequired: body.isRequired ?? false,
        isFilterable: body.isFilterable ?? true,
        sortOrder: body.sortOrder ?? 0,
        isActive: body.isActive ?? true,
        isPreCutoverTest,
        createdByUserId: actor.actorUserId,
      });

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.attribute.created',
          entityType: 'product_attribute',
          entityId: created.id,
          newValues: {
            code: created.code,
            name: created.name,
            dataType: created.dataType,
            categoryId: created.categoryId,
            isVariantAxis: created.isVariantAxis,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return created;
    });
  } catch (error) {
    mapUniqueConflict(error, 'Характеристика с таким кодом уже существует.');
  }
}

export async function updateCatalogAttribute(
  id: string,
  body: UpdateAttributeBody,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<ProductAttributeItem> {
  assertCatalogWritePermission(actor.userPermissions);

  return deps.withTransaction(async (tx) => {
    const existing = await deps.findAttributeById(id, tx);
    if (!existing) {
      throw new AppError(404, 'ATTRIBUTE_NOT_FOUND', 'Характеристика не найдена.');
    }

    const nextCategoryId = body.categoryId !== undefined ? body.categoryId : existing.categoryId;
    if (nextCategoryId !== existing.categoryId && nextCategoryId !== null) {
      const category = await deps.findCategoryById(nextCategoryId, tx);
      if (!category) {
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Указанная категория не найдена.');
      }
    }

    let nextEnumOptions = existing.enumOptions;
    if (body.enumOptions !== undefined) {
      if (existing.dataType !== 'enum') {
        if (body.enumOptions !== null && body.enumOptions.length > 0) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Список enumOptions допустим только для характеристик типа enum.',
          );
        }
        nextEnumOptions = null;
      } else {
        if (!body.enumOptions || body.enumOptions.length === 0) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Характеристика типа enum должна содержать хотя бы один вариант значения.',
          );
        }
        nextEnumOptions = body.enumOptions;
      }
    }

    const updated = await deps.updateAttributeInTx(tx, id, {
      name: body.name ?? existing.name,
      categoryId: nextCategoryId,
      unit: body.unit !== undefined ? body.unit : existing.unit,
      enumOptions: nextEnumOptions,
      isVariantAxis:
        body.isVariantAxis !== undefined ? body.isVariantAxis : existing.isVariantAxis,
      isRequired: body.isRequired !== undefined ? body.isRequired : existing.isRequired,
      isFilterable: body.isFilterable !== undefined ? body.isFilterable : existing.isFilterable,
      sortOrder: body.sortOrder ?? existing.sortOrder,
      isActive: body.isActive !== undefined ? body.isActive : existing.isActive,
    });
    if (!updated) {
      throw new AppError(404, 'ATTRIBUTE_NOT_FOUND', 'Характеристика не найдена.');
    }

    await deps.writeAuditLogStrict(
      {
        actorUserId: actor.actorUserId,
        source: 'api',
        action: 'catalog.attribute.updated',
        entityType: 'product_attribute',
        entityId: updated.id,
        oldValues: {
          name: existing.name,
          categoryId: existing.categoryId,
          isVariantAxis: existing.isVariantAxis,
          isActive: existing.isActive,
        },
        newValues: {
          name: updated.name,
          categoryId: updated.categoryId,
          isVariantAxis: updated.isVariantAxis,
          isActive: updated.isActive,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return updated;
  });
}

export async function archiveCatalogAttribute(
  id: string,
  actor: CatalogActorContext,
  deps: CatalogDictionariesDeps = defaultDeps,
): Promise<ProductAttributeItem> {
  return updateCatalogAttribute(id, { isActive: false }, actor, deps);
}
