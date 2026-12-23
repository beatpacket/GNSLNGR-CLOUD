import type {
  CustomerDetailResponse,
  CustomersListResponse,
  CustomersQueryInput,
  CustomersSummaryResponse,
  PermissionCode,
} from '../../../shared/index.ts';
import {
  getCustomerDetailByIdRepo,
  getCustomersSummaryRepo,
  listCustomersRepo,
} from '../repositories/customers.repository.ts';
import { AppError } from './auth.service.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CustomersServiceDeps {
  getCustomersSummaryRepo: typeof getCustomersSummaryRepo;
  listCustomersRepo: typeof listCustomersRepo;
  getCustomerDetailByIdRepo: typeof getCustomerDetailByIdRepo;
}

export function canViewCustomerContacts(permissions: readonly PermissionCode[]): boolean {
  return permissions.includes('customers.read');
}

export function canViewCustomerSalesHistory(permissions: readonly PermissionCode[]): boolean {
  return permissions.includes('sales.read');
}

export async function getCustomersSummary(
  permissions: readonly PermissionCode[],
  deps?: Partial<CustomersServiceDeps>,
): Promise<CustomersSummaryResponse> {
  const repo = deps?.getCustomersSummaryRepo ?? getCustomersSummaryRepo;
  const raw = await repo();
  const contactsVisible = canViewCustomerContacts(permissions);

  return {
    totalCustomers: raw.totalCustomers,
    activeCustomers: raw.activeCustomers,
    archivedCustomers: raw.archivedCustomers,
    mergedCustomers: raw.mergedCustomers,
    inactiveCustomers: raw.inactiveCustomers,
    withPhoneCount: raw.withPhoneCount,
    withEmailCount: raw.withEmailCount,
    withSalesCount: raw.withSalesCount,
    withoutSalesCount: raw.withoutSalesCount,
    linkedSalesCount: raw.linkedSalesCount,
    anonymousSalesCount: raw.anonymousSalesCount,
    totalSalesCount: raw.totalSalesCount,
    contactsVisible,
  };
}

export async function getCustomersList(
  query: CustomersQueryInput,
  permissions: readonly PermissionCode[],
  deps?: Partial<CustomersServiceDeps>,
): Promise<CustomersListResponse> {
  const repo = deps?.listCustomersRepo ?? listCustomersRepo;
  const contactsVisible = canViewCustomerContacts(permissions);
  const salesHistoryVisible = canViewCustomerSalesHistory(permissions);

  const { items, total } = await repo(query);
  const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);

  return {
    items: items.map((item) => ({
      ...item,
      phone: contactsVisible ? item.phone : null,
      email: contactsVisible ? item.email : null,
      salesTotal: salesHistoryVisible ? item.salesTotal : null,
    })),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    applied: {
      q: query.q ?? null,
      status: query.status,
      activity: query.activity,
      contacts: query.contacts,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
    contactsVisible,
  };
}

export async function getCustomerDetail(
  id: string,
  permissions: readonly PermissionCode[],
  deps?: Partial<CustomersServiceDeps>,
): Promise<CustomerDetailResponse> {
  if (!UUID_REGEX.test(id)) {
    throw new AppError(400, 'INVALID_ID', 'Некорректный идентификатор покупателя');
  }

  const repo = deps?.getCustomerDetailByIdRepo ?? getCustomerDetailByIdRepo;
  const result = await repo(id);
  if (!result) {
    throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Покупатель не найден');
  }

  const contactsVisible = canViewCustomerContacts(permissions);
  const salesHistoryVisible = canViewCustomerSalesHistory(permissions);
  const c = result.customer;

  let averageCheck: string | null = null;
  if (salesHistoryVisible && c.salesCount > 0 && c.salesTotal !== null) {
    const totalNum = Number.parseFloat(c.salesTotal);
    if (Number.isFinite(totalNum)) {
      averageCheck = (totalNum / c.salesCount).toFixed(2);
    }
  }

  const limitations: string[] = [];
  if (!c.phone && !c.email) {
    limitations.push('Контактные данные (телефон и email) отсутствуют в источнике.');
  } else if (!c.phone) {
    limitations.push('Телефон покупателя не указан в источнике.');
  } else if (!c.email) {
    limitations.push('Email покупателя не указан в источнике.');
  }

  if (c.salesCount === 0) {
    limitations.push(
      'У этого покупателя нет привязанных продаж. Обезличенные розничные чеки (без выбора покупателя в CloudShop) хранятся отдельно и не привязываются автоматически.',
    );
  }
  if (salesHistoryVisible && result.operationsTotal > result.operations.length) {
    limitations.push(
      `Показаны последние ${result.operations.length} из ${result.operationsTotal} операций покупателя.`,
    );
  }
  if (!salesHistoryVisible) {
    limitations.push('У вашей текущей роли нет прав на просмотр истории продаж покупателя.');
  }

  if (c.mergedIntoCustomerId) {
    limitations.push(
      'Эта карточка объединена с другим покупателем. Все продажи, возвраты и внешние связки перенесены в целевую карточку.',
    );
  } else if (!c.isActive) {
    limitations.push(
      'Карточка покупателя находится в архиве. Исторические документы и аналитические показатели сохранены.',
    );
  }

  return {
    id: c.id,
    fullName: c.fullName,
    phone: contactsVisible ? c.phone : null,
    email: contactsVisible ? c.email : null,
    gender: c.gender,
    birthday: c.birthday,
    discountPercent: c.discountPercent,
    bonusBalance: c.bonusBalance,
    customerGroupCode: c.customerGroupCode,
    notes: c.notes,
    isActive: c.isActive,
    archivedAt: c.archivedAt,
    mergedIntoCustomerId: c.mergedIntoCustomerId,
    mergedIntoCustomerName: c.mergedIntoCustomerName,
    mergedFromCount: c.mergedFromCount,
    version: c.version,
    erpManagedFields: c.erpManagedFields,
    source: c.source,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    externalLinks: result.externalLinks,
    stats: {
      salesCount: c.salesCount,
      returnsCount: c.returnsCount,
      salesTotal: salesHistoryVisible ? c.salesTotal : null,
      averageCheck,
      firstSaleAt: salesHistoryVisible ? c.firstSaleAt : null,
      lastSaleAt: salesHistoryVisible ? c.lastSaleAt : null,
    },
    operations: salesHistoryVisible ? result.operations : [],
    operationsTotal: salesHistoryVisible ? result.operationsTotal : 0,
    purchasedProducts: salesHistoryVisible ? result.purchasedProducts : [],
    limitations,
    contactsVisible,
    salesHistoryVisible,
  };
}
