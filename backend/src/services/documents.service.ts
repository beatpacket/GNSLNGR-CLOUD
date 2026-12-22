import {
  SUPPORTED_DOCUMENT_TYPES,
  type DocumentDetailResponse,
  type DocumentScope,
  type DocumentsListResponse,
  type DocumentsRegistryQueryInput,
  type DocumentsSummaryResponse,
  type DocumentType,
  type PermissionCode,
} from '../../../shared/index.ts';
import {
  type DocumentAccessFilter,
  getDocumentDetailRaw,
  getDocumentsSummaryData,
  listDocumentsRegistry,
} from '../repositories/documents.repository.ts';
import { AppError } from './auth.service.ts';
import { canViewCostPrices } from './products.service.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DocumentsServiceDeps {
  getDocumentsSummaryData: typeof getDocumentsSummaryData;
  listDocumentsRegistry: typeof listDocumentsRegistry;
  getDocumentDetailRaw: typeof getDocumentDetailRaw;
}

export function resolveAllowedDocTypes(
  permissions: readonly PermissionCode[],
  scope: DocumentScope = 'all',
): DocumentType[] {
  const allowSales = permissions.includes('sales.read');
  const allowPurchases = permissions.includes('purchases.read');
  const allowAdjustments = permissions.includes('inventory.read');

  const allowed: DocumentType[] = [];
  if ((scope === 'all' || scope === 'sales') && allowSales) {
    allowed.push('sale');
  }
  if ((scope === 'all' || scope === 'purchases') && allowPurchases) {
    allowed.push('purchase_order', 'purchase_receipt');
  }
  if (
    (scope === 'all' && (allowSales || allowPurchases)) ||
    (scope === 'sales' && allowSales) ||
    (scope === 'purchases' && allowPurchases)
  ) {
    allowed.push('return');
  }
  if (scope === 'all' && allowAdjustments) {
    allowed.push('stock_adjustment', 'stock_transfer', 'inventory_count');
  }
  return allowed;
}

function buildAccessFilter(
  permissions: readonly PermissionCode[],
  scope: DocumentScope,
): DocumentAccessFilter {
  return {
    allowSales: permissions.includes('sales.read'),
    allowPurchases: permissions.includes('purchases.read'),
    allowAdjustments: permissions.includes('inventory.read'),
    scope,
  };
}

function assertDocumentType(rawType: string): DocumentType {
  const clean = rawType.trim();
  if ((SUPPORTED_DOCUMENT_TYPES as readonly string[]).includes(clean)) {
    return clean as DocumentType;
  }
  throw new AppError(
    400,
    'INVALID_DOCUMENT_TYPE',
    'Неподдерживаемый тип документа (допустимы: sale, purchase_order, purchase_receipt, return, stock_adjustment, stock_transfer, inventory_count)',
  );
}

function buildLimitations(
  detail: DocumentDetailResponse,
  costVisible: boolean,
  movementsVisible: boolean,
): string[] {
  const notes: string[] = [];

  if (detail.docType === 'sale') {
    if (!detail.counterparty) {
      notes.push('Розничная продажа оформлена без привязки к персональной карточке покупателя.');
    }
    if (costVisible && detail.details.costCompleteness === 'missing') {
      notes.push('Себестоимость для этой продажи отсутствует в исторических данных CloudShop.');
    } else if (costVisible && detail.details.costCompleteness === 'partial') {
      notes.push(
        'Себестоимость доступна только по части позиций — итоговая маржа документа не рассчитывается.',
      );
    }
    if (!detail.details.paymentMethodSummary) {
      notes.push('Способ оплаты в источнике не указан.');
    }
  } else if (detail.docType === 'purchase_order') {
    notes.push(
      'Заказ поставщику не создаёт складских движений и FIFO-слоёв — остатки изменяются только проведёнными документами поступления.',
    );
  } else if (detail.docType === 'purchase_receipt') {
    if (!detail.counterparty) {
      notes.push('Поставщик в документе не указан.');
    }
  } else if (detail.docType === 'return') {
    if (!detail.details.linkedDocument) {
      notes.push(
        'В исторических данных CloudShop отсутствует прямая привязка возврата к исходному документу.',
      );
    }
    if (!detail.counterparty) {
      notes.push(
        detail.details.returnType === 'supplier_return'
          ? 'Поставщик в возврате не указан.'
          : 'Возврат оформлен без привязки к персональной карточке покупателя.',
      );
    }
  } else if (detail.docType === 'stock_adjustment') {
    notes.push(
      'Складская корректировка отражает изменение остатков по количеству; денежный итог документа в источнике не ведётся.',
    );
  } else if (detail.docType === 'stock_transfer') {
    notes.push(
      'Перемещение переносит товар и его исходные партии себестоимости FIFO между складами.',
    );
  } else if (detail.docType === 'inventory_count') {
    notes.push(
      'Инвентаризация фиксирует фактические остатки склада и формирует движения по выявленным расхождениям.',
    );
  }

  if (movementsVisible && detail.movements.length === 0 && detail.docType !== 'purchase_order') {
    notes.push(
      'Складские движения по этому документу отсутствуют в регистре ERP (возможен документ по складу вне allowlist или операция без изменения остатка).',
    );
  }

  return notes;
}

export async function getDocumentsSummary(
  scope: DocumentScope,
  permissions: readonly PermissionCode[],
  deps?: Partial<DocumentsServiceDeps>,
): Promise<DocumentsSummaryResponse> {
  const access = buildAccessFilter(permissions, scope);
  const allowedDocTypes = resolveAllowedDocTypes(permissions, scope);
  const costVisible = canViewCostPrices(permissions);

  const fn = deps?.getDocumentsSummaryData ?? getDocumentsSummaryData;
  const raw = await fn(access);

  return {
    totalCount: raw.totalCount,
    allowedDocTypes,
    byType: raw.byType,
    statuses: raw.statuses,
    warehouses: raw.warehouses,
    costVisible,
  };
}

export async function getDocumentsList(
  query: DocumentsRegistryQueryInput,
  permissions: readonly PermissionCode[],
  deps?: Partial<DocumentsServiceDeps>,
): Promise<DocumentsListResponse> {
  const access = buildAccessFilter(permissions, query.scope);
  const allowedDocTypes = resolveAllowedDocTypes(permissions, query.scope);
  const costVisible = canViewCostPrices(permissions);

  // If caller requests a docType outside their permissions/scope, return an honest empty page
  if (query.docType !== 'all' && !allowedDocTypes.includes(query.docType)) {
    return {
      items: [],
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total: 0,
        totalPages: 0,
      },
      applied: {
        q: query.q ?? null,
        scope: query.scope,
        docType: query.docType,
        status: query.status,
        warehouseId: query.warehouseId ?? null,
        productId: query.productId ?? null,
        dateFrom: query.dateFrom ?? null,
        dateTo: query.dateTo ?? null,
        sortBy: query.sortBy,
        sortDir: query.sortDir,
      },
      allowedDocTypes,
      costVisible,
    };
  }

  const listFn = deps?.listDocumentsRegistry ?? listDocumentsRegistry;
  const { items, total } = await listFn({
    access,
    q: query.q,
    docType: query.docType,
    status: query.status,
    warehouseId: query.warehouseId,
    productId: query.productId,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });

  const maskedItems = costVisible
    ? items
    : items.map((item) => ({
        ...item,
        costCompleteness: null,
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
      scope: query.scope,
      docType: query.docType,
      status: query.status,
      warehouseId: query.warehouseId ?? null,
      productId: query.productId ?? null,
      dateFrom: query.dateFrom ?? null,
      dateTo: query.dateTo ?? null,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
    },
    allowedDocTypes,
    costVisible,
  };
}

export async function getDocumentDetail(
  rawDocType: string,
  rawDocId: string,
  permissions: readonly PermissionCode[],
  deps?: Partial<DocumentsServiceDeps>,
): Promise<DocumentDetailResponse> {
  const docType = assertDocumentType(rawDocType);
  const cleanId = rawDocId.trim();
  if (!UUID_REGEX.test(cleanId)) {
    throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Некорректный идентификатор документа');
  }

  // Pre-check permissions before hitting DB for deterministic document types
  if (docType === 'sale' && !permissions.includes('sales.read')) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра продаж');
  }
  if (
    (docType === 'purchase_receipt' || docType === 'purchase_order') &&
    !permissions.includes('purchases.read')
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра поступлений и закупок');
  }
  if (
    (docType === 'stock_adjustment' ||
      docType === 'stock_transfer' ||
      docType === 'inventory_count') &&
    !permissions.includes('inventory.read')
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра складских документов');
  }
  if (
    docType === 'return' &&
    !permissions.includes('sales.read') &&
    !permissions.includes('purchases.read')
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра возвратов');
  }

  const fetchFn = deps?.getDocumentDetailRaw ?? getDocumentDetailRaw;
  const raw = await fetchFn(docType, cleanId);
  if (!raw) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Документ не найден');
  }

  // Enforce subtype permission on returns (customer_return vs supplier_return)
  if (docType === 'return') {
    if (raw.returnType === 'customer_return' && !permissions.includes('sales.read')) {
      throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра возвратов покупателей');
    }
    if (raw.returnType === 'supplier_return' && !permissions.includes('purchases.read')) {
      throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра возвратов поставщикам');
    }
  }

  const costVisible = canViewCostPrices(permissions);
  const movementsVisible = permissions.includes('inventory.read');
  const customerContactsVisible = permissions.includes('customers.read');

  const d = raw.detail;

  const maskedCounterparty = d.counterparty
    ? d.counterparty.type === 'customer' && !customerContactsVisible
      ? {
          ...d.counterparty,
          phone: null,
          email: null,
        }
      : d.counterparty
    : null;

  const maskedItems = d.items.map((item) => ({
    ...item,
    unitCost: costVisible ? item.unitCost : null,
    costSource: costVisible ? item.costSource : null,
  }));

  const maskedMovements = movementsVisible
    ? d.movements.map((mov) => ({
        ...mov,
        unitCost: costVisible ? mov.unitCost : null,
        costSource: costVisible ? mov.costSource : null,
      }))
    : [];

  const maskedDiscrepancies = movementsVisible ? d.discrepancies : [];

  const result: DocumentDetailResponse = {
    ...d,
    counterparty: maskedCounterparty,
    amounts: {
      ...d.amounts,
      totalCost: costVisible ? d.amounts.totalCost : null,
      grossMargin: costVisible ? d.amounts.grossMargin : null,
    },
    details: {
      ...d.details,
      costCompleteness: costVisible ? d.details.costCompleteness : null,
    },
    items: maskedItems,
    movements: maskedMovements,
    discrepancies: maskedDiscrepancies,
    limitations: [],
    costVisible,
    movementsVisible,
    customerContactsVisible,
  };

  result.limitations = buildLimitations(result, costVisible, movementsVisible);
  return result;
}
