import {
  moneyToCents,
  type AddProductBarcodeBody,
  type CreateOperationalProductBody,
  type CreateProductVariantBody,
  type PermissionCode,
  type ProductAttributeValueInput,
  type ProductOperationalProfile,
  type SetProductAttributesBody,
  type UpdateOperationalProductBody,
  type UpdateProductPriceBody,
  type UpdateProductPriceResponse,
} from '../../../shared/index.ts';
import { type DbExecutor, withTransaction } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import {
  findBrandById,
  findCategoryById,
} from '../repositories/catalog-dictionaries.repository.ts';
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
  type ProductBarcodeRow,
} from '../repositories/products-operational.repository.ts';
import { AppError } from './auth.service.ts';
import { mergeErpManagedFields, type CatalogActorContext } from './catalog-dictionaries.service.ts';
import { resolveIsPreCutoverTestInTx } from './document-lifecycle.service.ts';
import { canViewCostPrices } from './products.service.ts';

function assertProductWritePermission(permissions: readonly PermissionCode[]): void {
  if (!permissions.includes('products.write')) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Недостаточно прав для изменения товаров каталога (требуется products.write).',
      { requiredPermission: 'products.write' },
    );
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

function mapProductUniqueConflict(error: unknown, fallbackMessage: string, code = 'DUPLICATE_ENTITY'): never {
  const pg = extractPgErrorCode(error);
  if (pg.code === '23505') {
    throw new AppError(409, code, fallbackMessage, {
      ...(pg.constraint ? { constraint: pg.constraint } : {}),
    });
  }
  throw error;
}

export function canonicalizeVariantAttributes(
  attrs: Record<string, string> | null | undefined,
): string | null {
  if (!attrs) return null;
  const entries = Object.entries(attrs)
    .map(([k, v]) => [k.trim().toLowerCase(), v.trim().toLowerCase()] as const)
    .filter(([k, v]) => k.length > 0 && v.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return null;
  return entries.map(([k, v]) => `${k}=${v}`).join('|');
}

export type ValidatedAttributeMutation =
  | { mode: 'delete'; attributeId: string }
  | {
      mode: 'upsert';
      attributeId: string;
      valueText: string | null;
      valueNumber: string | null;
      valueBoolean: boolean | null;
    };

export function validateTypedAttributeValue(
  def: AttributeDefinitionRow,
  productCategoryId: string | null,
  rawValue: string | number | boolean | null,
): ValidatedAttributeMutation {
  if (!def.isActive) {
    throw new AppError(
      400,
      'ATTRIBUTE_INACTIVE',
      `Характеристика «${def.name}» архивирована и недоступна для редактирования.`,
      { attributeId: def.id },
    );
  }

  if (def.categoryId !== null && def.categoryId !== productCategoryId) {
    throw new AppError(
      400,
      'ATTRIBUTE_CATEGORY_MISMATCH',
      `Характеристика «${def.name}» привязана к другой категории и не применима к этому товару.`,
      { attributeId: def.id, attributeCategoryId: def.categoryId, productCategoryId },
    );
  }

  if (rawValue === null) {
    return { mode: 'delete', attributeId: def.id };
  }

  switch (def.dataType) {
    case 'string': {
      if (typeof rawValue !== 'string') {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Для текстовой характеристики «${def.name}» ожидается строка.`,
          { attributeId: def.id },
        );
      }
      const trimmed = rawValue.trim();
      if (trimmed.length === 0) {
        return { mode: 'delete', attributeId: def.id };
      }
      return {
        mode: 'upsert',
        attributeId: def.id,
        valueText: trimmed,
        valueNumber: null,
        valueBoolean: null,
      };
    }

    case 'number': {
      let numStr: string;
      if (typeof rawValue === 'number') {
        if (!Number.isFinite(rawValue)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            `Для числовой характеристики «${def.name}» передано некорректное число.`,
            { attributeId: def.id },
          );
        }
        numStr = String(rawValue);
      } else if (typeof rawValue === 'string') {
        const cleaned = rawValue.trim().replace(',', '.');
        if (cleaned.length === 0) {
          return { mode: 'delete', attributeId: def.id };
        }
        if (!/^-?\d{1,10}(?:\.\d{1,4})?$/.test(cleaned)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            `Для числовой характеристики «${def.name}» ожидается число (до 4 знаков после запятой).`,
            { attributeId: def.id },
          );
        }
        numStr = cleaned;
      } else {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Для числовой характеристики «${def.name}» ожидается числовое значение.`,
          { attributeId: def.id },
        );
      }
      return {
        mode: 'upsert',
        attributeId: def.id,
        valueText: null,
        valueNumber: numStr,
        valueBoolean: null,
      };
    }

    case 'boolean': {
      if (typeof rawValue !== 'boolean') {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Для логической характеристики «${def.name}» ожидается true или false.`,
          { attributeId: def.id },
        );
      }
      return {
        mode: 'upsert',
        attributeId: def.id,
        valueText: null,
        valueNumber: null,
        valueBoolean: rawValue,
      };
    }

    case 'enum': {
      if (typeof rawValue !== 'string') {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Для списочной характеристики «${def.name}» ожидается строковое значение из допустимого списка.`,
          { attributeId: def.id },
        );
      }
      const trimmed = rawValue.trim();
      if (trimmed.length === 0) {
        return { mode: 'delete', attributeId: def.id };
      }
      const options = def.enumOptions ?? [];
      const canonical = options.find((opt) => opt.toLowerCase() === trimmed.toLowerCase());
      if (!canonical) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Значение «${trimmed}» недопустимо для характеристики «${def.name}».`,
          { attributeId: def.id, allowedOptions: options },
        );
      }
      return {
        mode: 'upsert',
        attributeId: def.id,
        valueText: canonical,
        valueNumber: null,
        valueBoolean: null,
      };
    }
  }
}

export interface ProductsOperationalDeps {
  withTransaction: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  resolveIsPreCutoverTestInTx: typeof resolveIsPreCutoverTestInTx;
  writeAuditLogStrict: typeof writeAuditLogStrict;
  findCategoryById: typeof findCategoryById;
  findBrandById: typeof findBrandById;
  findOperationalProductRowById: typeof findOperationalProductRowById;
  getProductOperationalProfileData: typeof getProductOperationalProfileData;
  countChildVariantsInTx: typeof countChildVariantsInTx;
  findSiblingVariantAttributesInTx: typeof findSiblingVariantAttributesInTx;
  findProductAttributesByIdsInTx: typeof findProductAttributesByIdsInTx;
  insertOperationalProductInTx: typeof insertOperationalProductInTx;
  updateOperationalProductInTx: typeof updateOperationalProductInTx;
  upsertProductAttributeValueInTx: typeof upsertProductAttributeValueInTx;
  deleteProductAttributeValueInTx: typeof deleteProductAttributeValueInTx;
  updateProductManagedFieldsInTx: typeof updateProductManagedFieldsInTx;
  listProductBarcodesInTx: typeof listProductBarcodesInTx;
  clearPrimaryBarcodesInTx: typeof clearPrimaryBarcodesInTx;
  insertProductBarcodeInTx: typeof insertProductBarcodeInTx;
  setBarcodePrimaryFlagInTx: typeof setBarcodePrimaryFlagInTx;
  deleteProductBarcodeInTx: typeof deleteProductBarcodeInTx;
  syncProductPrimaryBarcodeColumnInTx: typeof syncProductPrimaryBarcodeColumnInTx;
  insertPriceHistoryEntryInTx: typeof insertPriceHistoryEntryInTx;
  updateProductRetailPriceInTx: typeof updateProductRetailPriceInTx;
}

const defaultDeps: ProductsOperationalDeps = {
  withTransaction,
  resolveIsPreCutoverTestInTx,
  writeAuditLogStrict,
  findCategoryById,
  findBrandById,
  findOperationalProductRowById,
  getProductOperationalProfileData,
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

async function applyAttributeValuesInTx(
  tx: DbExecutor,
  productId: string,
  productCategoryId: string | null,
  values: readonly ProductAttributeValueInput[],
  actorUserId: string,
  deps: ProductsOperationalDeps,
): Promise<number> {
  if (values.length === 0) return 0;

  const ids = values.map((v) => v.attributeId);
  const defs = await deps.findProductAttributesByIdsInTx(tx, ids);
  const defById = new Map(defs.map((d) => [d.id, d]));

  const mutations: ValidatedAttributeMutation[] = [];
  for (const item of values) {
    const def = defById.get(item.attributeId);
    if (!def) {
      throw new AppError(
        404,
        'ATTRIBUTE_NOT_FOUND',
        `Характеристика с id=${item.attributeId} не найдена.`,
        { attributeId: item.attributeId },
      );
    }
    mutations.push(validateTypedAttributeValue(def, productCategoryId, item.value));
  }

  for (const m of mutations) {
    if (m.mode === 'delete') {
      await deps.deleteProductAttributeValueInTx(tx, productId, m.attributeId);
    } else {
      await deps.upsertProductAttributeValueInTx(tx, {
        productId,
        attributeId: m.attributeId,
        valueText: m.valueText,
        valueNumber: m.valueNumber,
        valueBoolean: m.valueBoolean,
        updatedByUserId: actorUserId,
      });
    }
  }

  return mutations.length;
}

async function assertUniqueVariantCombinationInTx(
  tx: DbExecutor,
  parentProductId: string,
  variantAttributes: Record<string, string> | null | undefined,
  excludeProductId: string | null,
  deps: ProductsOperationalDeps,
): Promise<void> {
  const targetSig = canonicalizeVariantAttributes(variantAttributes);
  if (!targetSig) return;

  const siblings = await deps.findSiblingVariantAttributesInTx(
    tx,
    parentProductId,
    excludeProductId,
  );
  for (const sib of siblings) {
    if (canonicalizeVariantAttributes(sib.variantAttributes) === targetSig) {
      throw new AppError(
        409,
        'DUPLICATE_VARIANT_COMBINATION',
        'У данного родительского товара уже существует модификация с таким же набором осей.',
        { conflictingVariantId: sib.id },
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Read Operational Profile
// ---------------------------------------------------------------------------

export async function getOperationalProductProfile(
  productId: string,
  permissions: readonly PermissionCode[],
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductOperationalProfile> {
  const costVisible = canViewCostPrices(permissions);
  const profile = await deps.getProductOperationalProfileData(productId, {
    includeCostPriceTypes: costVisible,
  });
  if (!profile) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
  }
  return profile;
}

// ---------------------------------------------------------------------------
// Create Product
// ---------------------------------------------------------------------------

export async function createOperationalProduct(
  body: CreateOperationalProductBody,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductOperationalProfile> {
  assertProductWritePermission(actor.userPermissions);
  const costVisible = canViewCostPrices(actor.userPermissions);

  try {
    return await deps.withTransaction(async (tx) => {
      if (body.categoryId) {
        const cat = await deps.findCategoryById(body.categoryId, tx);
        if (!cat) {
          throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Указанная категория не найдена.');
        }
      }

      if (body.brandId) {
        const brand = await deps.findBrandById(body.brandId, tx);
        if (!brand) {
          throw new AppError(404, 'BRAND_NOT_FOUND', 'Указанный бренд не найден.');
        }
      }

      const productKind = body.productKind ?? 'simple';
      const parentProductId = body.parentProductId ?? null;
      if (productKind === 'variant') {
        if (!parentProductId) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Для модификации обязательно укажите parentProductId.',
          );
        }
        const parent = await deps.findOperationalProductRowById(parentProductId, tx);
        if (!parent) {
          throw new AppError(404, 'PARENT_PRODUCT_NOT_FOUND', 'Родительский товар не найден.');
        }
        if (parent.productKind !== 'parent_template') {
          throw new AppError(
            400,
            'INVALID_PARENT_PRODUCT_KIND',
            'Модификации можно создавать только внутри товара с типом parent_template.',
          );
        }
        await assertUniqueVariantCombinationInTx(
          tx,
          parentProductId,
          body.variantAttributes ?? null,
          null,
          deps,
        );
      }

      const isPreCutoverTest = await deps.resolveIsPreCutoverTestInTx(tx);
      const retailPrice = body.retailPrice ?? '0.00';
      const retailDiscount = body.retailDiscount ?? '0.00';

      const created = await deps.insertOperationalProductInTx(tx, {
        name: body.name,
        description: body.description ?? null,
        categoryId: body.categoryId ?? null,
        brandId: body.brandId ?? null,
        productKind,
        parentProductId,
        variantAttributes: productKind === 'variant' ? (body.variantAttributes ?? null) : null,
        sku: body.sku ?? null,
        pluCode: body.pluCode ?? null,
        primaryBarcode: body.primaryBarcode ?? null,
        unit: body.unit ?? 'pcs',
        weightKg: body.weightKg ?? null,
        dimensionsCm: body.dimensionsCm ?? null,
        retailPrice,
        retailDiscount,
        isActive: body.isActive ?? true,
        isPreCutoverTest,
      });

      if (body.primaryBarcode) {
        await deps.insertProductBarcodeInTx(tx, {
          productId: created.id,
          barcode: body.primaryBarcode,
          barcodeType: body.barcodeType ?? null,
          isPrimary: true,
        });
      }

      if (moneyToCents(retailPrice) > 0n) {
        await deps.insertPriceHistoryEntryInTx(tx, {
          productId: created.id,
          priceType: 'retail',
          price: retailPrice,
          effectiveFrom: new Date(),
          changedByUserId: actor.actorUserId,
          reason: body.priceReason ?? 'Начальная розничная цена при создании товара',
        });
      }

      if (body.attributeValues && body.attributeValues.length > 0) {
        await applyAttributeValuesInTx(
          tx,
          created.id,
          created.categoryId,
          body.attributeValues,
          actor.actorUserId,
          deps,
        );
      }

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.product.created',
          entityType: 'product',
          entityId: created.id,
          newValues: {
            name: created.name,
            sku: created.sku,
            productKind: created.productKind,
            parentProductId: created.parentProductId,
            categoryId: created.categoryId,
            brandId: created.brandId,
            retailPrice: created.retailPrice,
            isPreCutoverTest: created.isPreCutoverTest,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      const profile = await deps.getProductOperationalProfileData(
        created.id,
        { includeCostPriceTypes: costVisible },
        tx,
      );
      if (!profile) {
        throw new AppError(500, 'INTERNAL_ERROR', 'Не удалось загрузить созданный товар.');
      }
      return profile;
    });
  } catch (error) {
    mapProductUniqueConflict(error, 'Товар с таким штрихкодом или уникальным ключом уже существует.');
  }
}

// ---------------------------------------------------------------------------
// Update Product
// ---------------------------------------------------------------------------

export async function updateOperationalProduct(
  id: string,
  body: UpdateOperationalProductBody,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductOperationalProfile> {
  assertProductWritePermission(actor.userPermissions);
  const costVisible = canViewCostPrices(actor.userPermissions);

  return deps.withTransaction(async (tx) => {
    const existing = await deps.findOperationalProductRowById(id, tx);
    if (!existing) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }

    const nextCategoryId = body.categoryId !== undefined ? body.categoryId : existing.categoryId;
    if (nextCategoryId !== existing.categoryId && nextCategoryId !== null) {
      const cat = await deps.findCategoryById(nextCategoryId, tx);
      if (!cat) {
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Указанная категория не найдена.');
      }
    }

    const nextBrandId = body.brandId !== undefined ? body.brandId : existing.brandId;
    if (nextBrandId !== existing.brandId && nextBrandId !== null) {
      const brand = await deps.findBrandById(nextBrandId, tx);
      if (!brand) {
        throw new AppError(404, 'BRAND_NOT_FOUND', 'Указанный бренд не найден.');
      }
    }

    const nextKind = body.productKind ?? existing.productKind;
    const nextParentId =
      body.parentProductId !== undefined ? body.parentProductId : existing.parentProductId;
    const nextVariantAttrs =
      body.variantAttributes !== undefined ? body.variantAttributes : existing.variantAttributes;
    const nextIsActive = body.isActive !== undefined ? body.isActive : existing.isActive;

    // Guard: cannot change parent_template with existing child variants to another kind
    if (existing.productKind === 'parent_template' && nextKind !== 'parent_template') {
      const childCount = await deps.countChildVariantsInTx(tx, id, false);
      if (childCount > 0) {
        throw new AppError(
          409,
          'PRODUCT_HAS_VARIANTS',
          'Нельзя изменить тип родительского товара, пока к нему привязаны модификации.',
          { variantsCount: childCount },
        );
      }
    }

    // Guard: cannot archive parent_template while active child variants exist
    if (existing.productKind === 'parent_template' && existing.isActive && !nextIsActive) {
      const activeChildren = await deps.countChildVariantsInTx(tx, id, true);
      if (activeChildren > 0) {
        throw new AppError(
          409,
          'PRODUCT_HAS_ACTIVE_VARIANTS',
          'Невозможно архивировать родительский товар, пока у него есть активные модификации.',
          { activeVariantsCount: activeChildren },
        );
      }
    }

    // Guard: variant <-> parentProductId consistency
    if (nextKind === 'variant') {
      if (!nextParentId) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Для модификации (variant) обязательно должен быть указан parentProductId.',
        );
      }
      if (nextParentId === id) {
        throw new AppError(
          400,
          'PRODUCT_SELF_PARENT',
          'Товар не может быть родительским сам для себя.',
        );
      }
      const parent = await deps.findOperationalProductRowById(nextParentId, tx);
      if (!parent) {
        throw new AppError(404, 'PARENT_PRODUCT_NOT_FOUND', 'Родительский товар не найден.');
      }
      if (parent.productKind !== 'parent_template') {
        throw new AppError(
          400,
          'INVALID_PARENT_PRODUCT_KIND',
          'Родительский товар модификации должен иметь тип parent_template.',
        );
      }
      await assertUniqueVariantCombinationInTx(tx, nextParentId, nextVariantAttrs, id, deps);
    } else if (nextParentId !== null) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Поле parentProductId должно быть null для товаров типов simple и parent_template.',
      );
    }

    const changedFields: string[] = [];
    if (body.name !== undefined && body.name !== existing.name) changedFields.push('name');
    if (body.description !== undefined && body.description !== existing.description) {
      changedFields.push('description');
    }
    if (body.categoryId !== undefined && body.categoryId !== existing.categoryId) {
      changedFields.push('category_id');
    }
    if (body.brandId !== undefined && body.brandId !== existing.brandId) {
      changedFields.push('brand_id');
    }
    if (body.productKind !== undefined && body.productKind !== existing.productKind) {
      changedFields.push('product_kind');
    }
    if (body.parentProductId !== undefined && body.parentProductId !== existing.parentProductId) {
      changedFields.push('parent_product_id');
    }
    if (body.variantAttributes !== undefined) changedFields.push('variant_attributes');
    if (body.sku !== undefined && body.sku !== existing.sku) changedFields.push('sku');
    if (body.pluCode !== undefined && body.pluCode !== existing.pluCode) {
      changedFields.push('plu_code');
    }
    if (body.unit !== undefined && body.unit !== existing.unit) changedFields.push('unit');
    if (body.weightKg !== undefined && body.weightKg !== existing.weightKg) {
      changedFields.push('weight_kg');
    }
    if (body.dimensionsCm !== undefined) changedFields.push('dimensions_cm');
    if (body.isActive !== undefined && body.isActive !== existing.isActive) {
      changedFields.push('is_active');
    }

    const nextManagedFields = mergeErpManagedFields(existing.erpManagedFields, changedFields);

    const updated = await deps.updateOperationalProductInTx(tx, id, {
      name: body.name ?? existing.name,
      description: body.description !== undefined ? body.description : existing.description,
      categoryId: nextCategoryId,
      brandId: nextBrandId,
      productKind: nextKind,
      parentProductId: nextKind === 'variant' ? nextParentId : null,
      variantAttributes: nextKind === 'variant' ? nextVariantAttrs : null,
      sku: body.sku !== undefined ? body.sku : existing.sku,
      pluCode: body.pluCode !== undefined ? body.pluCode : existing.pluCode,
      unit: body.unit ?? existing.unit,
      weightKg: body.weightKg !== undefined ? body.weightKg : existing.weightKg,
      dimensionsCm: body.dimensionsCm !== undefined ? body.dimensionsCm : existing.dimensionsCm,
      isActive: nextIsActive,
      erpManagedFields: nextManagedFields,
    });
    if (!updated) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }

    await deps.writeAuditLogStrict(
      {
        actorUserId: actor.actorUserId,
        source: 'api',
        action: 'catalog.product.updated',
        entityType: 'product',
        entityId: updated.id,
        oldValues: {
          name: existing.name,
          sku: existing.sku,
          categoryId: existing.categoryId,
          brandId: existing.brandId,
          productKind: existing.productKind,
          isActive: existing.isActive,
        },
        newValues: {
          name: updated.name,
          sku: updated.sku,
          categoryId: updated.categoryId,
          brandId: updated.brandId,
          productKind: updated.productKind,
          isActive: updated.isActive,
          erpManagedFields: updated.erpManagedFields,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    const profile = await deps.getProductOperationalProfileData(
      updated.id,
      { includeCostPriceTypes: costVisible },
      tx,
    );
    if (!profile) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }
    return profile;
  });
}

export async function archiveOperationalProduct(
  id: string,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductOperationalProfile> {
  return updateOperationalProduct(id, { isActive: false }, actor, deps);
}

export async function restoreOperationalProduct(
  id: string,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductOperationalProfile> {
  return updateOperationalProduct(id, { isActive: true }, actor, deps);
}

// ---------------------------------------------------------------------------
// Create Variant Under Parent Template
// ---------------------------------------------------------------------------

export async function createProductVariant(
  parentProductId: string,
  body: CreateProductVariantBody,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductOperationalProfile> {
  assertProductWritePermission(actor.userPermissions);
  const costVisible = canViewCostPrices(actor.userPermissions);

  try {
    return await deps.withTransaction(async (tx) => {
      const parent = await deps.findOperationalProductRowById(parentProductId, tx);
      if (!parent) {
        throw new AppError(404, 'PARENT_PRODUCT_NOT_FOUND', 'Родительский товар не найден.');
      }
      if (parent.productKind !== 'parent_template') {
        throw new AppError(
          400,
          'INVALID_PARENT_PRODUCT_KIND',
          'Добавлять модификации можно только к товару с типом parent_template.',
        );
      }

      await assertUniqueVariantCombinationInTx(
        tx,
        parent.id,
        body.variantAttributes ?? null,
        null,
        deps,
      );

      const effectiveRetailPrice = body.retailPrice ?? parent.retailPrice;
      const effectiveRetailDiscount = body.retailDiscount ?? '0.00';
      if (moneyToCents(effectiveRetailDiscount) > moneyToCents(effectiveRetailPrice)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Скидка модификации не может превышать розничную цену.',
        );
      }

      const isPreCutoverTest = await deps.resolveIsPreCutoverTestInTx(tx);
      const created = await deps.insertOperationalProductInTx(tx, {
        name: body.name,
        description: null,
        categoryId: parent.categoryId,
        brandId: parent.brandId,
        productKind: 'variant',
        parentProductId: parent.id,
        variantAttributes: body.variantAttributes ?? null,
        sku: body.sku ?? null,
        pluCode: body.pluCode ?? null,
        primaryBarcode: body.primaryBarcode ?? null,
        unit: body.unit ?? parent.unit,
        weightKg: body.weightKg ?? parent.weightKg,
        dimensionsCm: body.dimensionsCm ?? parent.dimensionsCm,
        retailPrice: effectiveRetailPrice,
        retailDiscount: effectiveRetailDiscount,
        isActive: body.isActive ?? true,
        isPreCutoverTest,
      });

      if (body.primaryBarcode) {
        await deps.insertProductBarcodeInTx(tx, {
          productId: created.id,
          barcode: body.primaryBarcode,
          barcodeType: body.barcodeType ?? null,
          isPrimary: true,
        });
      }

      if (moneyToCents(effectiveRetailPrice) > 0n) {
        await deps.insertPriceHistoryEntryInTx(tx, {
          productId: created.id,
          priceType: 'retail',
          price: effectiveRetailPrice,
          effectiveFrom: new Date(),
          changedByUserId: actor.actorUserId,
          reason: body.priceReason ?? 'Начальная розничная цена при создании модификации',
        });
      }

      if (body.attributeValues && body.attributeValues.length > 0) {
        await applyAttributeValuesInTx(
          tx,
          created.id,
          created.categoryId,
          body.attributeValues,
          actor.actorUserId,
          deps,
        );
      }

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.product.variant_created',
          entityType: 'product',
          entityId: created.id,
          newValues: {
            parentProductId: parent.id,
            name: created.name,
            sku: created.sku,
            variantAttributes: created.variantAttributes,
            retailPrice: created.retailPrice,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      const profile = await deps.getProductOperationalProfileData(
        created.id,
        { includeCostPriceTypes: costVisible },
        tx,
      );
      if (!profile) {
        throw new AppError(500, 'INTERNAL_ERROR', 'Не удалось загрузить созданную модификацию.');
      }
      return profile;
    });
  } catch (error) {
    mapProductUniqueConflict(error, 'Модификация с таким штрихкодом уже существует.');
  }
}

// ---------------------------------------------------------------------------
// Attribute Values
// ---------------------------------------------------------------------------

export async function setProductAttributeValues(
  productId: string,
  body: SetProductAttributesBody,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductOperationalProfile> {
  assertProductWritePermission(actor.userPermissions);
  const costVisible = canViewCostPrices(actor.userPermissions);

  return deps.withTransaction(async (tx) => {
    const product = await deps.findOperationalProductRowById(productId, tx);
    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }

    const appliedCount = await applyAttributeValuesInTx(
      tx,
      productId,
      product.categoryId,
      body.values,
      actor.actorUserId,
      deps,
    );

    const nextManagedFields = mergeErpManagedFields(product.erpManagedFields, ['attributes']);
    await deps.updateProductManagedFieldsInTx(tx, productId, nextManagedFields);

    await deps.writeAuditLogStrict(
      {
        actorUserId: actor.actorUserId,
        source: 'api',
        action: 'catalog.product.attributes_updated',
        entityType: 'product',
        entityId: productId,
        newValues: {
          updatedAttributesCount: appliedCount,
          attributeIds: body.values.map((v) => v.attributeId),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    const profile = await deps.getProductOperationalProfileData(
      productId,
      { includeCostPriceTypes: costVisible },
      tx,
    );
    if (!profile) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }
    return profile;
  });
}

// ---------------------------------------------------------------------------
// Barcodes CRUD
// ---------------------------------------------------------------------------

export async function addProductBarcode(
  productId: string,
  body: AddProductBarcodeBody,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductBarcodeRow[]> {
  assertProductWritePermission(actor.userPermissions);

  try {
    return await deps.withTransaction(async (tx) => {
      const product = await deps.findOperationalProductRowById(productId, tx);
      if (!product) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
      }

      const existingBarcodes = await deps.listProductBarcodesInTx(tx, productId);
      const shouldBePrimary = body.isPrimary || existingBarcodes.length === 0;

      if (shouldBePrimary) {
        await deps.clearPrimaryBarcodesInTx(tx, productId);
      }

      const created = await deps.insertProductBarcodeInTx(tx, {
        productId,
        barcode: body.barcode,
        barcodeType: body.barcodeType ?? null,
        isPrimary: shouldBePrimary,
      });

      if (shouldBePrimary) {
        const nextManaged = mergeErpManagedFields(product.erpManagedFields, ['primary_barcode']);
        await deps.syncProductPrimaryBarcodeColumnInTx(tx, productId, created.barcode, nextManaged);
      }

      await deps.writeAuditLogStrict(
        {
          actorUserId: actor.actorUserId,
          source: 'api',
          action: 'catalog.product.barcode_added',
          entityType: 'product',
          entityId: productId,
          newValues: {
            barcodeId: created.id,
            barcode: created.barcode,
            barcodeType: created.barcodeType,
            isPrimary: created.isPrimary,
          },
          result: 'success',
          requestId: actor.requestId ?? null,
        },
        tx,
      );

      return deps.listProductBarcodesInTx(tx, productId);
    });
  } catch (error) {
    mapProductUniqueConflict(
      error,
      'Такой штрихкод уже привязан к этому товару.',
      'DUPLICATE_BARCODE',
    );
  }
}

export async function setPrimaryProductBarcode(
  productId: string,
  barcodeId: string,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductBarcodeRow[]> {
  assertProductWritePermission(actor.userPermissions);

  return deps.withTransaction(async (tx) => {
    const product = await deps.findOperationalProductRowById(productId, tx);
    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }

    const barcodes = await deps.listProductBarcodesInTx(tx, productId);
    const target = barcodes.find((b) => b.id === barcodeId);
    if (!target) {
      throw new AppError(404, 'BARCODE_NOT_FOUND', 'Штрихкод не найден у данного товара.');
    }

    await deps.clearPrimaryBarcodesInTx(tx, productId);
    await deps.setBarcodePrimaryFlagInTx(tx, barcodeId, true);

    const nextManaged = mergeErpManagedFields(product.erpManagedFields, ['primary_barcode']);
    await deps.syncProductPrimaryBarcodeColumnInTx(tx, productId, target.barcode, nextManaged);

    await deps.writeAuditLogStrict(
      {
        actorUserId: actor.actorUserId,
        source: 'api',
        action: 'catalog.product.primary_barcode_changed',
        entityType: 'product',
        entityId: productId,
        oldValues: { primaryBarcode: product.primaryBarcode },
        newValues: { primaryBarcode: target.barcode, barcodeId },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return deps.listProductBarcodesInTx(tx, productId);
  });
}

export async function deleteProductBarcode(
  productId: string,
  barcodeId: string,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<ProductBarcodeRow[]> {
  assertProductWritePermission(actor.userPermissions);

  return deps.withTransaction(async (tx) => {
    const product = await deps.findOperationalProductRowById(productId, tx);
    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }

    const barcodes = await deps.listProductBarcodesInTx(tx, productId);
    const target = barcodes.find((b) => b.id === barcodeId);
    if (!target) {
      throw new AppError(404, 'BARCODE_NOT_FOUND', 'Штрихкод не найден у данного товара.');
    }

    await deps.deleteProductBarcodeInTx(tx, productId, barcodeId);
    const remaining = await deps.listProductBarcodesInTx(tx, productId);

    if (target.isPrimary) {
      const nextPrimary = remaining[0] ?? null;
      if (nextPrimary) {
        await deps.setBarcodePrimaryFlagInTx(tx, nextPrimary.id, true);
      }
      const nextManaged = mergeErpManagedFields(product.erpManagedFields, ['primary_barcode']);
      await deps.syncProductPrimaryBarcodeColumnInTx(
        tx,
        productId,
        nextPrimary ? nextPrimary.barcode : null,
        nextManaged,
      );
    }

    await deps.writeAuditLogStrict(
      {
        actorUserId: actor.actorUserId,
        source: 'api',
        action: 'catalog.product.barcode_deleted',
        entityType: 'product',
        entityId: productId,
        oldValues: { barcodeId: target.id, barcode: target.barcode, wasPrimary: target.isPrimary },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return deps.listProductBarcodesInTx(tx, productId);
  });
}

// ---------------------------------------------------------------------------
// Retail & Storefront Price Management (Mandatory product_price_history)
// ---------------------------------------------------------------------------

export async function updateProductRetailPrice(
  productId: string,
  body: UpdateProductPriceBody,
  actor: CatalogActorContext,
  deps: ProductsOperationalDeps = defaultDeps,
): Promise<UpdateProductPriceResponse> {
  assertProductWritePermission(actor.userPermissions);

  return deps.withTransaction(async (tx) => {
    const product = await deps.findOperationalProductRowById(productId, tx);
    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден.');
    }

    const priceType = body.priceType ?? 'retail';
    const nextRetailPrice = priceType === 'retail' ? body.price : product.retailPrice;
    const nextRetailDiscount =
      body.retailDiscount !== undefined ? body.retailDiscount : product.retailDiscount;

    if (
      priceType === 'retail' &&
      moneyToCents(nextRetailDiscount) > moneyToCents(nextRetailPrice)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Текущая скидка превышает новую розничную цену. Укажите корректный retailDiscount.',
        { currentRetailDiscount: product.retailDiscount, newPrice: body.price },
      );
    }

    const effectiveFrom = body.effectiveFrom ? new Date(body.effectiveFrom) : new Date();
    const historyEntry = await deps.insertPriceHistoryEntryInTx(tx, {
      productId,
      priceType,
      price: body.price,
      effectiveFrom,
      changedByUserId: actor.actorUserId,
      reason: body.reason,
    });

    if (priceType === 'retail') {
      const managedFieldsToAdd = ['retail_price'];
      if (body.retailDiscount !== undefined) managedFieldsToAdd.push('retail_discount');
      const nextManaged = mergeErpManagedFields(product.erpManagedFields, managedFieldsToAdd);
      await deps.updateProductRetailPriceInTx(
        tx,
        productId,
        nextRetailPrice,
        nextRetailDiscount,
        nextManaged,
      );
    }

    await deps.writeAuditLogStrict(
      {
        actorUserId: actor.actorUserId,
        source: 'api',
        action: 'catalog.product.price_changed',
        entityType: 'product',
        entityId: productId,
        oldValues: {
          retailPrice: product.retailPrice,
          retailDiscount: product.retailDiscount,
        },
        newValues: {
          priceType,
          price: body.price,
          retailPrice: nextRetailPrice,
          retailDiscount: nextRetailDiscount,
          reason: body.reason,
          historyEntryId: historyEntry.id,
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return {
      productId,
      priceType,
      previousRetailPrice: product.retailPrice,
      retailPrice: nextRetailPrice,
      retailDiscount: nextRetailDiscount,
      historyEntry,
    };
  });
}
