import type {
  PermissionCode,
  SupplierDetailResponse,
  SuppliersListResponse,
  SuppliersQueryInput,
  SuppliersSummaryResponse,
} from '../../../shared/index.ts';
import {
  getSupplierDetailByIdRepo,
  getSuppliersSummaryRepo,
  listSuppliersRepo,
} from '../repositories/suppliers.repository.ts';
import { AppError } from './auth.service.ts';
import { canViewCostPrices } from './products.service.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SuppliersServiceDeps {
  getSuppliersSummaryRepo: typeof getSuppliersSummaryRepo;
  listSuppliersRepo: typeof listSuppliersRepo;
  getSupplierDetailByIdRepo: typeof getSupplierDetailByIdRepo;
}

export async function getSuppliersSummary(
  permissions: readonly PermissionCode[],
  deps?: Partial<SuppliersServiceDeps>,
): Promise<SuppliersSummaryResponse> {
  const repo = deps?.getSuppliersSummaryRepo ?? getSuppliersSummaryRepo;
  const raw = await repo();
  const costVisible = canViewCostPrices(permissions);

  return {
    ...raw,
    costVisible,
  };
}

export async function getSuppliersList(
  query: SuppliersQueryInput,
  permissions: readonly PermissionCode[],
  deps?: Partial<SuppliersServiceDeps>,
): Promise<SuppliersListResponse> {
  const repo = deps?.listSuppliersRepo ?? listSuppliersRepo;
  const costVisible = canViewCostPrices(permissions);

  const effectiveQuery: SuppliersQueryInput =
    !costVisible && query.sortBy === 'receipts_total'
      ? { ...query, sortBy: 'receipts_count' }
      : query;

  const { items, total } = await repo(effectiveQuery);
  const totalPages = total === 0 ? 0 : Math.ceil(total / effectiveQuery.pageSize);

  return {
    items: items.map((item) => ({
      ...item,
      receiptsTotal: costVisible ? item.receiptsTotal : null,
    })),
    pagination: {
      page: effectiveQuery.page,
      pageSize: effectiveQuery.pageSize,
      total,
      totalPages,
    },
    applied: {
      q: effectiveQuery.q ?? null,
      status: effectiveQuery.status,
      origin: effectiveQuery.origin,
      sortBy: effectiveQuery.sortBy,
      sortDir: effectiveQuery.sortDir,
    },
    costVisible,
  };
}

export async function getSupplierDetail(
  id: string,
  permissions: readonly PermissionCode[],
  deps?: Partial<SuppliersServiceDeps>,
): Promise<SupplierDetailResponse> {
  if (!UUID_REGEX.test(id)) {
    throw new AppError(400, 'INVALID_ID', 'Некорректный идентификатор поставщика');
  }

  const repo = deps?.getSupplierDetailByIdRepo ?? getSupplierDetailByIdRepo;
  const result = await repo(id);
  if (!result) {
    throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Поставщик не найден');
  }

  const costVisible = canViewCostPrices(permissions);
  const s = result.supplier;

  const limitations: string[] = [];
  if (s.isGenericSourceSupplier) {
    limitations.push(
      'Это обобщённый (технический) поставщик из исторического импорта CloudShop. Он использовался как значение по умолчанию в документах поступления и не означает реального идентифицированного контрагента.',
    );
  }
  if (!s.inn && !s.kpp && !s.phone && !s.email) {
    limitations.push('Реквизиты (ИНН/КПП) и контакты поставщика не заполнены в источнике.');
  }
  if (result.operationsTotal > result.operations.length) {
    limitations.push(
      `Показаны последние ${result.operations.length} из ${result.operationsTotal} документов по поставщику.`,
    );
  }
  if (!costVisible) {
    limitations.push('Суммы закупок скрыты для вашей текущей роли.');
  }

  return {
    id: s.id,
    name: s.name,
    inn: s.inn,
    kpp: s.kpp,
    phone: s.phone,
    email: s.email,
    contacts: s.contacts,
    notes: s.notes,
    isActive: s.isActive,
    source: s.source,
    externalId: s.externalId,
    isGenericSourceSupplier: s.isGenericSourceSupplier,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    stats: {
      receiptsCount: s.receiptsCount,
      returnsCount: s.returnsCount,
      receiptsTotal: costVisible ? s.receiptsTotal : null,
      firstReceiptAt: s.firstReceiptAt,
      lastReceiptAt: s.lastReceiptAt,
    },
    operations: result.operations.map((op) => ({
      ...op,
      totalAmount: costVisible ? op.totalAmount : null,
    })),
    operationsTotal: result.operationsTotal,
    limitations,
    costVisible,
  };
}
