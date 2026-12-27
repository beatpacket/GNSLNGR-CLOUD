import type {
  CashShiftKktState,
  CashShiftReconciliationStatus,
  FiscalAttemptState,
  FiscalReceiptKind,
  FiscalReceiptStatus,
  KktAdapterType,
  KktConnectionMode,
  KktHealthStatus,
  KktRegistrationStatus,
  PosPaymentMethod,
} from '../../../../shared/index.ts';

export type UiTone = 'ok' | 'info' | 'warn' | 'error' | 'neutral';

export const SNO_BITMASK_OPTIONS = [
  { bit: 1, code: 'OSN', label: 'ОСН (бит 1)' },
  { bit: 2, code: 'USN_INCOME', label: 'УСН Доходы (бит 2)' },
  { bit: 4, code: 'USN_INCOME_EXPENSE', label: 'УСН Доходы−Расходы (бит 4)' },
  { bit: 16, code: 'ESHN', label: 'ЕСХН (бит 16)' },
  { bit: 32, code: 'PSN', label: 'ПСН (бит 32)' },
] as const;

export function formatSnoMaskLabels(mask: number): string {
  const active = SNO_BITMASK_OPTIONS.filter((item) => (mask & item.bit) !== 0).map(
    (item) => item.code,
  );
  return active.length > 0 ? `${active.join(', ')} (маска ${mask})` : `Не задано (${mask})`;
}

export function formatMoneyRu(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '0,00 ₽';
  const num = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(num)) return '0,00 ₽';
  return `${num.toLocaleString('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₽`;
}

export function formatDateTimeRu(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDurationMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} мин`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
}

const UNIT_RU_MAP: Record<string, string> = {
  pcs: 'шт.',
  pc: 'шт.',
  piece: 'шт.',
  pieces: 'шт.',
  unit: 'шт.',
  ea: 'шт.',
  'шт': 'шт.',
  'шт.': 'шт.',
  kg: 'кг',
  g: 'г',
  gr: 'г',
  l: 'л',
  ml: 'мл',
  m: 'м',
  cm: 'см',
  mm: 'мм',
  pack: 'уп.',
  pkg: 'уп.',
  set: 'компл.',
  kit: 'компл.',
  box: 'кор.',
  pair: 'пар',
};

export function formatUnitRu(unit: string | null | undefined): string {
  if (!unit) return 'шт.';
  const clean = unit.trim();
  if (!clean) return 'шт.';
  return UNIT_RU_MAP[clean.toLowerCase()] ?? clean;
}

export function formatQtyUnit(
  qty: string | number | null | undefined,
  unit: string | null | undefined,
): string {
  const num =
    typeof qty === 'number'
      ? qty
      : qty !== null && qty !== undefined && qty !== ''
        ? Number.parseFloat(qty)
        : 0;
  const safeNum = Number.isFinite(num) ? num : 0;
  const formattedQty = safeNum.toLocaleString('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
  return `${formattedQty} ${formatUnitRu(unit)}`;
}

export function makeIdempotencyKey(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}:${randomPart}`;
}

export const PAYMENT_METHOD_LABELS: Record<PosPaymentMethod, string> = {
  cash: 'Наличные',
  card: 'Карта',
  sbp: 'СБП',
};

export const FISCAL_STATUS_META: Record<
  FiscalReceiptStatus | 'not_started',
  { label: string; tone: UiTone }
> = {
  not_started: { label: 'Без ККТ', tone: 'neutral' },
  not_required: { label: 'Не требуется (НПД / не ККТ)', tone: 'info' },
  blocked_validation: { label: 'Заблокирована проверкой', tone: 'error' },
  pending: { label: 'Ожидает отправки', tone: 'info' },
  processing: { label: 'Отправляется в ККТ', tone: 'info' },
  unknown_outcome: { label: 'Неизвестный исход (сверка)', tone: 'warn' },
  requires_reconciliation: { label: 'Требует сверки ФН/ОФД', tone: 'warn' },
  fiscalized: { label: 'Фискализирована', tone: 'ok' },
  failed: { label: 'Ошибка фискализации', tone: 'error' },
  failed_before_dispatch: { label: 'Не отправлено в ККТ', tone: 'error' },
};

export const ATTEMPT_STATE_META: Record<FiscalAttemptState, { label: string; tone: UiTone }> = {
  pending: { label: 'Ожидает', tone: 'neutral' },
  processing: { label: 'В работе', tone: 'info' },
  sent_awaiting_ack: { label: 'Отправлена, ждёт ответ', tone: 'warn' },
  confirmed: { label: 'Подтверждена ККТ', tone: 'ok' },
  failed_before_dispatch: { label: 'Сбой до отправки', tone: 'error' },
  rejected_before_fd: { label: 'Отклонена до ФД', tone: 'error' },
  unknown_outcome: { label: 'unknown_outcome', tone: 'warn' },
  requires_reconciliation: { label: 'Требует сверки', tone: 'warn' },
  reconciled_confirmed: { label: 'Сверена: чек есть в ФН', tone: 'ok' },
  reconciled_not_fiscalized: { label: 'Сверена: чека нет в ФН', tone: 'info' },
};

export const RECEIPT_KIND_LABELS: Record<FiscalReceiptKind, string> = {
  sell: 'Приход (продажа)',
  sell_refund: 'Возврат прихода',
  non_fiscal_slip: 'Нефискальный чек',
  correction: 'Чек коррекции',
};

export const KKT_STATUS_META: Record<KktRegistrationStatus, { label: string; tone: UiTone }> = {
  active: { label: 'Активна', tone: 'ok' },
  unverified: { label: 'Не верифицирована', tone: 'warn' },
  re_registration_required: { label: 'Нужна перерегистрация', tone: 'error' },
  expired: { label: 'Срок ФН истёк', tone: 'error' },
  suspended: { label: 'Приостановлена', tone: 'neutral' },
};

export const KKT_HEALTH_META: Record<KktHealthStatus, { label: string; tone: UiTone }> = {
  online: { label: 'На связи', tone: 'ok' },
  offline: { label: 'Не в сети', tone: 'error' },
  error: { label: 'Ошибка устройства', tone: 'error' },
  not_configured: { label: 'Драйвер не настроен', tone: 'warn' },
  unknown: { label: 'Не проверялась', tone: 'neutral' },
};

export const KKT_ADAPTER_LABELS: Record<KktAdapterType, string> = {
  unconfigured: 'Не настроен (безопасная заглушка)',
  atol_web_v5_planned: 'АТОЛ Web-сервер v5 (требует драйвер)',
  shtrih_m_planned: 'ШТРИХ-М (требует драйвер)',
  evotor_planned: 'Эвотор (требует драйвер)',
  custom_bridge_planned: 'Локальный Windows/LAN мост',
};

export const KKT_CONNECTION_MODE_LABELS: Record<KktConnectionMode, string> = {
  unconfigured: 'Не подключена',
  local_usb: 'Локальный USB/COM',
  lan_tcp: 'Локальная сеть (LAN/TCP)',
  cloud_kkt: 'Облачная ККТ',
  windows_bridge: 'Windows POS Bridge',
};

export const SHIFT_KKT_STATE_META: Record<CashShiftKktState, { label: string; tone: UiTone }> = {
  opened_on_kkt: { label: 'Открыта на ККТ', tone: 'ok' },
  closed_on_kkt: { label: 'Закрыта на ККТ', tone: 'ok' },
  not_verified: { label: 'Без ККТ', tone: 'neutral' },
  kkt_unavailable: { label: 'ККТ недоступна', tone: 'error' },
  mismatch: { label: 'Расхождение с ККТ', tone: 'error' },
};

export const SHIFT_RECONCILIATION_META: Record<
  CashShiftReconciliationStatus,
  { label: string; tone: UiTone }
> = {
  matched: { label: 'Сверено', tone: 'ok' },
  not_reconciled: { label: 'Без сверки ККТ', tone: 'neutral' },
  discrepancy: { label: 'Расхождение', tone: 'warn' },
  kkt_unavailable: { label: 'ККТ недоступна', tone: 'error' },
};

export const OPERATIONAL_STATUS_LABELS: Record<string, string> = {
  posted: 'Проведена',
  cancelled: 'Отменена',
  draft: 'Черновик',
  pending_review: 'На проверке',
};

export function formatFiscalModeLabel(fiscalMode: string, hasActiveKkt: boolean): string {
  if (hasActiveKkt) return 'Фискализация через ККТ';
  if (fiscalMode === 'adapter_active') return 'Строгий режим ККТ';
  return 'Без ККТ (операционный режим)';
}

export function isUnresolvedAttempt(state: FiscalAttemptState): boolean {
  return (
    state === 'sent_awaiting_ack' ||
    state === 'unknown_outcome' ||
    state === 'requires_reconciliation'
  );
}
