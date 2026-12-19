import type {
  InventoryBalanceDetailResponse,
  InventoryBalancesListResponse,
  InventoryBalancesQueryInput,
  InventoryDiscrepanciesListResponse,
  InventoryDiscrepanciesQueryInput,
  InventoryMovementItem,
  InventoryMovementsListResponse,
  InventoryMovementsQueryInput,
  InventorySummaryResponse,
  PermissionCode,
} from '../../../shared/index.ts';
import {
  getInventoryBalanceById,
  getInventorySummaryData,
  listInventoryBalances,
  listInventoryDiscrepancies,
  listInventoryMovements,
} from '../repositories/inventory.repository.ts';
import { AppError } from './auth.service.ts';
import { canViewCostPrices } from './products.service.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InventoryServiceDeps {
  getInventorySummaryData: typeof getInventorySummaryData;
  listInventoryBalances: typeof listInventoryBalances;
  getInventoryBalanceById: typeof getInventoryBalanceById;
  listInventoryMovements: typeof listInventoryMovements;
  listInventoryDiscrepancies: typeof listInventoryDiscrepancies;
}

function maskMovementCost(
  item: InventoryMovementItem,
  costVisible: boolean,
): InventoryMovementItem {
  if (costVisible) return item;
  return {
    ...item,
    unitCost: null,
    costSource: null,
  };
}

export async function getInventorySummary(
  deps?: Partial<InventoryServiceDeps>,
): Promise<InventorySummaryResponse> {
  const fn = deps?.getInventorySummaryData ?? getInventorySummaryData;
  return fn();
}

export async function getInventoryBalancesList(
  query: InventoryBalancesQueryInput,
  deps?: Partial<InventoryServiceDeps>,
): Promise<InventoryBalancesListResponse> {
  const listFn = deps?.listInventoryBalances ?? listInventoryBalances;

  const { items, total } = await listFn({
    q: query.q,
    warehouseId: query.warehouseId,
    productId: query.productId,
    stockState: query.stockState,
    onlyWithDiscrepancies: query.onlyWithDiscrepancies,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });

  const totalPages = total > 0 ? Math.ceil(total / query.pageSize) : 0;

  return {
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    applied: {
      q: query.q ?? null,
      warehouseId: query.warehouseId ?? null,
      productId: query.productId ?? null,
      stockState: query.stockState,
      onlyWithDiscrepancies: query.onlyWithDiscrepancies,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}

export async function getInventoryBalanceDetail(
  balanceId: string,
  permissions: readonly PermissionCode[],
  deps?: Partial<InventoryServiceDeps>,
): Promise<InventoryBalanceDetailResponse> {
  const cleanId = balanceId.trim();
  if (!UUID_REGEX.test(cleanId)) {
    throw new AppError(400, 'INVALID_BALANCE_ID', 'Некорректный идентификатор складского остатка');
  }

  const getByIdFn = deps?.getInventoryBalanceById ?? getInventoryBalanceById;
  const record = await getByIdFn(cleanId);

  if (!record) {
    throw new AppError(404, 'INVENTORY_BALANCE_NOT_FOUND', 'Складской остаток не найден');
  }

  const costVisible = canViewCostPrices(permissions);

  return {
    ...record,
    baselineItem: record.baselineItem
      ? {
          ...record.baselineItem,
          unitCost: costVisible ? record.baselineItem.unitCost : null,
        }
      : null,
    recentMovements: record.recentMovements.map((m) => maskMovementCost(m, costVisible)),
    costVisible,
  };
}

export async function getInventoryMovementsList(
  query: InventoryMovementsQueryInput,
  permissions: readonly PermissionCode[],
  deps?: Partial<InventoryServiceDeps>,
): Promise<InventoryMovementsListResponse> {
  const listFn = deps?.listInventoryMovements ?? listInventoryMovements;
  const costVisible = canViewCostPrices(permissions);

  const { items, total } = await listFn({
    q: query.q,
    warehouseId: query.warehouseId,
    productId: query.productId,
    movementType: query.movementType,
    direction: query.direction,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });

  const maskedItems = items.map((m) => maskMovementCost(m, costVisible));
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
      warehouseId: query.warehouseId ?? null,
      productId: query.productId ?? null,
      movementType: query.movementType ?? null,
      direction: query.direction,
      dateFrom: query.dateFrom ?? null,
      dateTo: query.dateTo ?? null,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
    costVisible,
  };
}

export async function getInventoryDiscrepanciesList(
  query: InventoryDiscrepanciesQueryInput,
  deps?: Partial<InventoryServiceDeps>,
): Promise<InventoryDiscrepanciesListResponse> {
  const listFn = deps?.listInventoryDiscrepancies ?? listInventoryDiscrepancies;

  const { items, total } = await listFn({
    q: query.q,
    warehouseId: query.warehouseId,
    productId: query.productId,
    status: query.status,
    stream: query.stream,
    severity: query.severity,
    probableCause: query.probableCause,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });

  const totalPages = total > 0 ? Math.ceil(total / query.pageSize) : 0;

  return {
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    applied: {
      q: query.q ?? null,
      warehouseId: query.warehouseId ?? null,
      productId: query.productId ?? null,
      status: query.status,
      stream: query.stream,
      severity: query.severity,
      probableCause: query.probableCause ?? null,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
  };
}
