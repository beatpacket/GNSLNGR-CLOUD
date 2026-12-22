import type {
  NegativeStockShortageItemDto,
  WarehouseDocStatus,
  WarehouseDocType,
  WarehouseOperationKind,
} from '../../../../shared/index.ts';
import { ApiClientError } from '../../services/api.ts';

const STORE_TZ = 'Europe/Samara';
const INT_FORMATTER = new Intl.NumberFormat('ru-RU');

export function formatWhInt(value: number): string {
  return INT_FORMATTER.format(value);
}

export function formatWhQty(value: string | number | null | undefined, unitSuffix = ''): string {
  if (value === null || value === undefined || String(value).trim() === '') return 'н/д';
  const trimmed = String(value).trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracRaw = ''] = unsigned.split('.');
  const fracClean = fracRaw.replace(/0+$/, '');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const sign = negative ? '−' : '';
  const body = fracClean ? `${sign}${formattedInt},${fracClean}` : `${sign}${formattedInt}`;
  return unitSuffix ? `${body} ${unitSuffix}` : body;
}

export function formatWhSignedQty(value: string | number | null | undefined, unitSuffix = ''): string {
  if (value === null || value === undefined || String(value).trim() === '') return 'н/д';
  const trimmed = String(value).trim();
  const num = Number(trimmed);
  if (Number.isFinite(num) && num === 0) {
    return unitSuffix ? `0 ${unitSuffix}` : '0';
  }
  const formatted = formatWhQty(trimmed, unitSuffix);
  return trimmed.startsWith('-') ? formatted : `+${formatted}`;
}

export function formatWhMoney(value: string | number | null | undefined): string {
  if (value === null || value === undefined || String(value).trim() === '') return 'н/д';
  const trimmed = String(value).trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracRaw = ''] = unsigned.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const fracTwo = (fracRaw + '00').slice(0, 2);
  const sign = negative ? '−' : '';
  return fracTwo === '00' ? `${sign}${formattedInt} ₽` : `${sign}${formattedInt},${fracTwo} ₽`;
}

export function formatWhDateTime(iso: string | null | undefined): string {
  if (!iso) return 'н/д';
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      timeZone: STORE_TZ,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function formatWhUnit(unit: string): string {
  const normalized = unit.trim().toLowerCase();
  if (normalized === 'pcs' || normalized === 'шт' || normalized === 'шт.') return 'шт.';
  if (normalized === 'kg' || normalized === 'кг') return 'кг';
  if (normalized === 'l' || normalized === 'л') return 'л';
  if (normalized === 'm' || normalized === 'м') return 'м';
  return unit;
}

export function operationKindLabel(kind: WarehouseOperationKind): string {
  switch (kind) {
    case 'receipt':
      return 'Приёмка';
    case 'write_off':
      return 'Списание';
    case 'adjustment':
      return 'Корректировка';
    case 'transfer':
      return 'Перемещение';
    case 'inventory_count':
      return 'Инвентаризация';
  }
}

export function warehouseDocTypeLabel(docType: WarehouseDocType, adjustmentKind?: string | null): string {
  if (docType === 'purchase_receipt') return 'Приёмка';
  if (docType === 'stock_transfer') return 'Перемещение';
  if (docType === 'inventory_count') return 'Инвентаризация';
  if (adjustmentKind === 'write_off') return 'Списание';
  if (adjustmentKind === 'surplus') return 'Оприходование';
  return 'Корректировка';
}

export function docStatusMeta(status: WarehouseDocStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'posted':
      return { label: 'Проведён', tone: 'ok' };
    case 'pending_review':
      return { label: 'На проверке', tone: 'warn' };
    case 'draft':
      return { label: 'Черновик', tone: 'neutral' };
    case 'cancelled':
      return { label: 'Отменён', tone: 'error' };
  }
}

export function costSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case 'purchase_doc':
      return 'Документ приёмки';
    case 'erp_calculated':
      return 'FIFO расчёт ERP';
    case 'estimated':
      return 'Оценочная';
    case 'unknown':
      return 'Неизвестна (unknown)';
    case 'cloudshop_import':
      return 'Импорт CloudShop';
    default:
      return source ?? 'н/д';
  }
}

export function movementTypeLabelRu(type: string): string {
  switch (type) {
    case 'purchase_receipt':
      return 'Приёмка';
    case 'write_off':
      return 'Списание';
    case 'adjustment':
      return 'Корректировка';
    case 'inventory_count_diff':
      return 'Инвентаризация';
    case 'transfer_out':
      return 'Перемещение (расход)';
    case 'transfer_in':
      return 'Перемещение (приход)';
    case 'sale':
      return 'Продажа';
    case 'customer_return':
      return 'Возврат покупателя';
    case 'supplier_return':
      return 'Возврат поставщику';
    default:
      return type;
  }
}

export function extractNegativeStockShortages(err: unknown): NegativeStockShortageItemDto[] | null {
  if (!(err instanceof ApiClientError)) return null;
  if (err.status !== 409 || err.code !== 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') return null;
  const details = err.details as { shortages?: unknown } | undefined;
  if (!details || !Array.isArray(details.shortages)) return null;
  return details.shortages as NegativeStockShortageItemDto[];
}

export function makeClientIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
