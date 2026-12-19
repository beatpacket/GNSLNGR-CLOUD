import {
  NAV_SECTIONS,
  type AnalyticsMetricFamily,
  type AnalyticsReliabilityStatus,
  type DemandPattern,
  type DemandSegment,
  type ExpertDecision,
  type FeedbackReasonCode,
  type ForecastModel,
  type LeadTimeScenarioDays,
  type PermissionCode,
  type RecommendationType,
  type RfmSegment,
  type SalesTimeBucket,
  type StockHealthReasonCode,
  type StockHealthStatus,
  type StrategicRole,
  type XyzReason,
} from '../../../../shared/index.ts';

export const STORE_TZ = 'Europe/Samara';

export type AnalyticsTabId =
  | 'overview'
  | 'sales'
  | 'assortment'
  | 'demand-basket'
  | 'inventory-health'
  | 'margin'
  | 'economics-rfm'
  | 'forecasts'
  | 'recommendations'
  | 'missed-demand'
  | 'methodology';

export const ANALYTICS_TABS: Array<{
  id: AnalyticsTabId;
  label: string;
  description: string;
}> = [
  {
    id: 'overview',
    label: 'Обзор',
    description: 'Ключевые показатели по продажам, складу, марже, прогнозам и качеству данных.',
  },
  {
    id: 'sales',
    label: 'Продажи',
    description: 'Чистая и валовая выручка (Вариант А), возвраты, чеки и динамика по периодам.',
  },
  {
    id: 'assortment',
    label: 'ABC/XYZ',
    description: 'Ассортиментная матрица по выручке и стабильности спроса, длинный хвост и роли SKU.',
  },
  {
    id: 'demand-basket',
    label: 'Связи',
    description: 'Характер спроса по SKU и анализ совместных покупок в одном чеке.',
  },
  {
    id: 'inventory-health',
    label: 'Запасы',
    description: 'Здоровье склада (BR-066), риск дефицита, Out-of-Stock и неликвидные остатки.',
  },
  {
    id: 'margin',
    label: 'Маржа',
    description: 'Двухконтурная маржинальность: фактическая по известной себестоимости и ориентировочная.',
  },
  {
    id: 'economics-rfm',
    label: 'Экономика и RFM',
    description: 'Экономика складских запасов и RFM-сегментация персонифицированных покупателей.',
  },
  {
    id: 'forecasts',
    label: 'Прогнозы',
    description: 'Конфигурируемое прогнозирование спроса с бэктестом WAPE по магазину, категориям и SKU.',
  },
  {
    id: 'recommendations',
    label: 'Пополнение',
    description: 'Консультативные рекомендации по закупке, сценарный ROP и фиксация решений.',
  },
  {
    id: 'missed-demand',
    label: 'Упущ. спрос',
    description: 'Аналитика зафиксированных отказов, причин упущенного спроса и принятия аналогов.',
  },
  {
    id: 'methodology',
    label: 'Методика',
    description: 'Методика расчётов, 6 сверок CloudShop ↔ ERP, 8 инвариантов и ограничения данных.',
  },
];

const INT_FORMATTER = new Intl.NumberFormat('ru-RU');

export function formatInt(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'н/д';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 'н/д';
  return INT_FORMATTER.format(Math.round(num));
}

export function formatMoney(
  value: number | string | null | undefined,
  hiddenLabel = 'н/д',
): string {
  if (value === null || value === undefined || value === '') return hiddenLabel;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return hiddenLabel;
  return `${num.toLocaleString('ru-RU', {
    minimumFractionDigits: Math.abs(num % 1) < 0.005 ? 0 : 2,
    maximumFractionDigits: 2,
  })} ₽`;
}

export function formatQty(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'н/д';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 'н/д';
  return num.toLocaleString('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

export function formatPct(
  value: number | string | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || value === '') return 'н/д';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 'н/д';
  return `${num.toLocaleString('ru-RU', {
    minimumFractionDigits: decimals === 0 ? 0 : 1,
    maximumFractionDigits: decimals,
  })} %`;
}

export function formatDec(
  value: number | string | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || value === '') return 'н/д';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 'н/д';
  return num.toLocaleString('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

export function formatDateTime(iso: string | null | undefined): string {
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

export function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return 'н/д';
  try {
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const [y, m, d] = iso.split('-');
      return `${d}.${m}.${y}`;
    }
    return new Date(iso).toLocaleDateString('ru-RU', {
      timeZone: STORE_TZ,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function getBucketEndDate(bucketStart: string, bucket: SalesTimeBucket): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bucketStart);
  if (!match) return bucketStart;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  if (Number.isNaN(date.getTime())) return bucketStart;

  if (bucket === 'day') {
    return bucketStart;
  }
  if (bucket === 'week') {
    date.setUTCDate(date.getUTCDate() + 6);
  } else if (bucket === 'month') {
    date.setUTCMonth(date.getUTCMonth() + 1, 0);
  } else if (bucket === 'year') {
    date.setUTCFullYear(date.getUTCFullYear() + 1, 0, 0);
  }
  return date.toISOString().slice(0, 10);
}

export const RELIABILITY_LABELS_RU: Record<AnalyticsReliabilityStatus, string> = {
  reliable: 'Подтверждено',
  partial_history: 'Частично',
  insufficient_data: 'Недостаточно данных',
};

export function formatReliabilityLabel(
  status: AnalyticsReliabilityStatus | string | null | undefined,
): string {
  switch (status) {
    case 'reliable':
    case 'confirmed':
      return 'Подтверждено';
    case 'calculated':
      return 'Рассчитано';
    case 'estimated':
      return 'Оценено';
    case 'partial':
    case 'partial_history':
      return 'Частично';
    case 'insufficient_data':
      return 'Недостаточно данных';
    case 'unknown':
    default:
      return 'Неизвестно';
  }
}

export function reliabilityTone(
  status: AnalyticsReliabilityStatus | string | null | undefined,
): 'ok' | 'info' | 'warn' | 'error' | 'neutral' {
  if (status === 'reliable' || status === 'confirmed') return 'ok';
  if (status === 'calculated') return 'info';
  if (status === 'partial_history' || status === 'partial' || status === 'estimated') return 'warn';
  if (status === 'insufficient_data' || status === 'unknown') return 'error';
  return 'neutral';
}

export function canAccessRoutePath(
  path: string | null | undefined,
  hasPermission: (permission: PermissionCode) => boolean,
): boolean {
  if (!path) return false;
  const rawPath = path.split('?')[0]?.replace(/\/+$/, '') || '/';
  const section = NAV_SECTIONS.find((s) => s.path === rawPath);
  if (!section) return false;
  return hasPermission(section.permission);
}

export const STRATEGIC_ROLE_LABELS_RU: Record<StrategicRole, string> = {
  core: 'Ядро (Core)',
  strategic: 'Стратегический',
  long_tail: 'Длинный хвост',
  complementary: 'Сопутствующий',
  seasonal: 'Сезонный',
  experimental: 'Экспериментальный',
  standard: 'Обычный',
};

export const DEMAND_PATTERN_LABELS_RU: Record<DemandPattern, string> = {
  smooth: 'Ровный (Smooth)',
  erratic: 'Неровный (Erratic)',
  intermittent: 'Прерывистый (Intermittent)',
  lumpy: 'Импульсный (Lumpy)',
  ultra_rare: 'Ультраредкий',
  no_sales: 'Без продаж',
};

export const DEMAND_SEGMENT_LABELS_RU: Record<DemandSegment, string> = {
  S0: 'S0 — Недостаточно данных',
  S1: 'S1 — Ультраредкий / Штучный',
  S2: 'S2 — Прерывистый / Сезонный',
  S3: 'S3 — Переходный (3–5 мес.)',
  S4: 'S4 — Регулярный (≥ 6 мес.)',
};

export const XYZ_REASON_LABELS_RU: Record<XyzReason, string> = {
  computed: 'Рассчитано',
  zero_sales_with_stock: '0 продаж при наличии остатка',
  no_sales_in_window: 'Нет продаж в окне',
  insufficient_valid_months: 'Мало валидных месяцев (с остатком)',
  insufficient_active_months: 'Мало месяцев активности (< 3)',
  zero_mean_demand: 'Нулевой средний спрос',
  excluded_from_assortment: 'Исключён из ассортиментной аналитики',
};

export const STOCK_HEALTH_REASON_LABELS_RU: Record<StockHealthReasonCode, string> = {
  stock_unknown: 'Остаток неизвестен (stock_unknown)',
  negative_balance: 'Отрицательный остаток',
  physical_vs_ledger_mismatch: 'Расхождение физ. остатка и журнала',
  multi_warehouse_incomplete: 'Неполные данные по складам',
  missing_balance: 'Нет записи остатка по складу',
  oos_recent_demand_180d: 'Нет в наличии (OOS) при спросе за 180 дн.',
  critical_doc_le_14d: 'Запас ≤ 14 дней (DOC)',
  low_doc_le_45d: 'Низкий запас ≤ 45 дней (DOC)',
  new_arrival_protected: 'Новинка под защитой (≤ 90 дн.)',
  dead_no_sale_365d_no_move_180d: 'Нет продаж ≥ 365 дн. и движений ≥ 180 дн.',
  slow_no_sale_180d: 'Нет продаж ≥ 180 дн.',
  slow_rare_demand: 'Редкий/медленный спрос',
  excess_doc_gt_270d: 'Запас > 270 дней (DOC)',
  oos_6_12m_watch: 'Нулевой остаток, последний спрос 6–12 мес. назад',
  zero_stock_no_recent_demand: 'Нулевой остаток без недавнего спроса',
  balanced_stock: 'Сбалансированный запас',
};

export function stockHealthTone(
  status: StockHealthStatus | null | undefined,
): 'ok' | 'warn' | 'error' | 'neutral' {
  if (status === 'optimal') return 'ok';
  if (status === 'low' || status === 'excess' || status === 'slow_moving') return 'warn';
  if (status === 'deficit' || status === 'dead_stock' || status === 'insufficient_data') {
    return 'error';
  }
  return 'neutral';
}

export const FORECAST_MODEL_SHORT_RU: Record<ForecastModel, string> = {
  add_hw: 'AddHW',
  sba: 'SBA',
  tsb: 'TSB',
  ma3: 'MA3',
  s1_policy: '(S-1, S)',
  naive: 'Naive',
  none: 'Недоступен',
};

export const EXPERT_DECISION_LABELS_RU: Record<ExpertDecision, string> = {
  accept: 'Принять',
  modify: 'Скорректировать',
  reject: 'Отклонить',
  defer: 'Отложить',
};

export const FEEDBACK_REASON_LABELS_RU: Record<FeedbackReasonCode, string> = {
  strategic_long_tail: 'Стратегический / длинный хвост',
  supplier_constraint: 'Ограничение поставщика',
  seasonality_override: 'Сезонная корректировка',
  model_error: 'Неточность модели',
  price_change: 'Изменение цены',
  cashflow_limit: 'Бюджетное ограничение',
  data_issue: 'Проблема исходных данных',
  other: 'Другое',
};

export const METRIC_FAMILY_LABELS_RU: Record<AnalyticsMetricFamily, string> = {
  daily_sales: 'Дневные витрины продаж и остатков',
  abc_xyz: 'Ассортимент ABC/XYZ, Stock Health, Маржа и Экономика',
  product_relations: 'Товарные связи (stat_bought_together)',
  customer_metrics: 'RFM-аналитика покупателей',
  stock_forecast: 'Прогнозы спроса и рекомендации ROP',
  seasonality: 'Сезонность',
  demand_dynamics: 'Динамика спроса',
};

export const LEAD_TIME_LABEL_RU: Record<LeadTimeScenarioDays, string> = {
  7: '7 дней (быстрая поставка)',
  14: '14 дней (базовый сценарий)',
  30: '30 дней (длинный цикл)',
};
