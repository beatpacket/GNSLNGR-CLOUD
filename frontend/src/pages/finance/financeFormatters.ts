import type {
  AcquiringFeeStatus,
  FinancePaymentMethod,
  FinancialAccountType,
  FinancialCategoryGroup,
  FinancialCategoryKind,
  FinancialCounterpartyType,
  FinancialEntryType,
  FinancialObligationStatus,
  FinancialObligationType,
  FinancialValuationStatus,
  PaymentDirection,
  PaymentStatus,
} from '../../../../shared/finance-stage4c.ts';

export type FinanceTabId =
  | 'overview'
  | 'accounts'
  | 'payments'
  | 'cashflow'
  | 'obligations'
  | 'profit-loss'
  | 'categories';

export const ACCOUNT_TYPE_LABELS: Record<FinancialAccountType, string> = {
  cash_register: 'Наличная касса',
  bank_account: 'Расчётный счёт',
  acquiring_transit: 'Транзитный эквайринг',
  other: 'Прочий счёт',
};

export const PAYMENT_DIRECTION_LABELS: Record<PaymentDirection, string> = {
  inflow: 'Поступление',
  outflow: 'Выплата',
  internal_transfer: 'Внутренний перевод',
};

export const PAYMENT_METHOD_LABELS: Record<FinancePaymentMethod, string> = {
  cash: 'Наличные',
  card: 'Карта / терминал',
  sbp: 'СБП',
  bank_transfer: 'Банковский перевод',
  other: 'Прочее',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  draft: 'Черновик',
  pending_review: 'На проверке',
  posted: 'Проведён',
  cancelled: 'Отменён',
};

export const ACQUIRING_FEE_STATUS_LABELS: Record<AcquiringFeeStatus, string> = {
  not_applicable: 'Без эквайринга',
  factual: 'Фактическая комиссия',
  estimated_not_accounting: 'Оценка (не бухг.)',
  unknown: 'Неизвестна',
};

export const OBLIGATION_TYPE_LABELS: Record<FinancialObligationType, string> = {
  supplier_payable: 'Долг поставщику',
  third_party_expense_payable: 'Долг за доп. расходы',
  customer_receivable: 'Долг покупателя',
  customer_prepayment: 'Аванс покупателя',
  customer_refund_payable: 'Возврат покупателю',
  supplier_refund_receivable: 'Возврат от поставщика',
};

export const OBLIGATION_STATUS_LABELS: Record<FinancialObligationStatus, string> = {
  open: 'Открыто',
  partially_settled: 'Частично погашено',
  settled: 'Погашено',
  cancelled: 'Отменено',
};

export const COUNTERPARTY_TYPE_LABELS: Record<FinancialCounterpartyType, string> = {
  supplier: 'Поставщик',
  customer: 'Покупатель',
  other: 'Прочий контрагент',
};

export const CATEGORY_KIND_LABELS: Record<FinancialCategoryKind, string> = {
  income: 'Доход / Поступление',
  expense: 'Расход / Выплата',
};

export const CATEGORY_GROUP_LABELS: Record<FinancialCategoryGroup, string> = {
  operating_income: 'Операционные доходы',
  operating_expense: 'Операционные расходы',
  acquiring_fee: 'Комиссии эквайринга',
  other_income: 'Прочие доходы',
  other_expense: 'Прочие расходы',
  settlement: 'Взаиморасчёты',
};

export const ENTRY_TYPE_LABELS: Record<FinancialEntryType, string> = {
  revenue: 'Выручка',
  refund_adjustment: 'Корректировка (возврат)',
  cogs: 'Себестоимость (FIFO)',
  cogs_refund: 'Восстановление с/с',
  acquiring_fee: 'Комиссия эквайринга',
  operating_expense: 'Операционный расход',
  other_income: 'Прочий доход',
  other_expense: 'Прочий расход',
};

export const VALUATION_STATUS_LABELS: Record<FinancialValuationStatus, string> = {
  factual: 'Факт',
  incomplete_cost: 'Неполная с/с',
  estimated_not_accounting: 'Оценка',
};

export function paymentStatusTone(status: PaymentStatus): 'ok' | 'info' | 'warn' | 'error' | 'neutral' {
  switch (status) {
    case 'posted':
      return 'ok';
    case 'pending_review':
      return 'warn';
    case 'cancelled':
      return 'error';
    default:
      return 'neutral';
  }
}

export function obligationStatusTone(
  status: FinancialObligationStatus,
  isOverdue = false,
): 'ok' | 'info' | 'warn' | 'error' | 'neutral' {
  if (isOverdue && (status === 'open' || status === 'partially_settled')) return 'error';
  switch (status) {
    case 'settled':
      return 'ok';
    case 'partially_settled':
      return 'info';
    case 'open':
      return 'warn';
    case 'cancelled':
      return 'neutral';
  }
}

export function formatMoneyRu(raw: string | number | null | undefined, showPlus = false): string {
  if (raw === null || raw === undefined || raw === '') return '—';
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return String(raw);
  const formatted = new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(num));
  const sign = num < 0 ? '−' : showPlus && num > 0 ? '+' : '';
  return `${sign}${formatted} ₽`;
}

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

export function formatDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function defaultMonthDateRange(): { dateFrom: string; dateTo: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return {
    dateFrom: `${y}-${m}-01`,
    dateTo: `${y}-${m}-${d}`,
  };
}

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function createIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}
