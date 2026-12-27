import type {
  CatalogFiltersResponse,
  CatalogProductDetailResponse,
  CatalogProductsListResponse,
  CatalogProductsQueryInput,
  PermissionCode,
} from '../../../shared/index.ts';
import {
  getCatalogFiltersMetadata,
  getCatalogProductById,
  listCatalogProducts,
} from '../repositories/products.repository.ts';
import { AppError } from './auth.service.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function canViewCostPrices(permissions?: readonly PermissionCode[]): boolean {
  if (!permissions) return false;
  return (
    permissions.includes('purchases.read') ||
    permissions.includes('finance.read') ||
    permissions.includes('analytics.read')
  );
}

export interface ProductsServiceDeps {
  getCatalogFiltersMetadata: typeof getCatalogFiltersMetadata;
  listCatalogProducts: typeof listCatalogProducts;
  getCatalogProductById: typeof getCatalogProductById;
}

export async function getCatalogFilters(
  deps?: Partial<ProductsServiceDeps>,
): Promise<CatalogFiltersResponse> {
  const fn = deps?.getCatalogFiltersMetadata ?? getCatalogFiltersMetadata;
  return fn();
}

export async function getCatalogProductsList(
  query: CatalogProductsQueryInput,
  permissions: readonly PermissionCode[],
  deps?: Partial<ProductsServiceDeps>,
): Promise<CatalogProductsListResponse> {
  const listFn = deps?.listCatalogProducts ?? listCatalogProducts;
  const costVisible = canViewCostPrices(permissions);

  const { items, total } = await listFn({
    q: query.q,
    status: query.status,
    categoryId: query.categoryId,
    tagId: query.tagId,
    photo: query.photo,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });

  const maskedItems = costVisible
    ? items
    : items.map((item) => ({
        ...item,
        lastPurchasePrice: null,
        lastCost: null,
      }));

  const totalPages = total > 0 ? Math.ceil(total / query.pageSize) : 0;

  return {
    items: maskedItems,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    applied: {
      q: query.q ?? null,
      status: query.status,
      categoryId: query.categoryId ?? null,
      tagId: query.tagId ?? null,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
    costVisible,
  };
}

export async function getCatalogProductDetail(
  productId: string,
  permissions: readonly PermissionCode[],
  deps?: Partial<ProductsServiceDeps>,
): Promise<CatalogProductDetailResponse> {
  const cleanId = productId.trim();
  if (!UUID_REGEX.test(cleanId)) {
    throw new AppError(400, 'INVALID_PRODUCT_ID', 'Некорректный идентификатор товара');
  }

  const costVisible = canViewCostPrices(permissions);
  const getByIdFn = deps?.getCatalogProductById ?? getCatalogProductById;
  const record = await getByIdFn(cleanId, { includeCostPriceTypes: costVisible });

  if (!record) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден');
  }

  return {
    ...record,
    lastPurchasePrice: costVisible ? record.lastPurchasePrice : null,
    lastCost: costVisible ? record.lastCost : null,
    priceHistory: costVisible
      ? record.priceHistory
      : record.priceHistory.filter(
          (entry) => entry.priceType === 'retail' || entry.priceType === 'storefront',
        ),
    costVisible,
  };
}
