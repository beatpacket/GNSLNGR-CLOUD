import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookmarkCheck,
  CheckCircle2,
  CornerDownRight,
  Globe,
  Package,
  PlusSquare,
  Receipt,
  RotateCcw,
  SearchX,
  Send,
  Settings,
  ShoppingBag,
  Shuffle,
  Truck,
  Undo2,
  X,
} from 'lucide-react';
import { ICON_STROKE } from '../ui/Primitives.tsx';

type PeriodKey = 'week' | 'month' | 'year' | 'custom';
type MetricMode = 'gross' | 'net' | 'full' | 'profit' | 'margin' | 'avg_check';
type GroupId = 'pcp' | 'crossbows' | 'knives' | 'optics' | 'accessories';

interface GroupMeta {
  id: GroupId;
  label: string;
  barClass: string;
  dotClass: string;
}

const PRODUCT_GROUPS: GroupMeta[] = [
  {
    id: 'pcp',
    label: 'Винтовки PCP',
    barClass: 'bg-sky-500 dark:bg-sky-400',
    dotClass: 'bg-sky-500 dark:bg-sky-400',
  },
  {
    id: 'crossbows',
    label: 'Арбалеты',
    barClass: 'bg-violet-500 dark:bg-violet-400',
    dotClass: 'bg-violet-500 dark:bg-violet-400',
  },
  {
    id: 'knives',
    label: 'Ножи',
    barClass: 'bg-emerald-500 dark:bg-emerald-400',
    dotClass: 'bg-emerald-500 dark:bg-emerald-400',
  },
  {
    id: 'optics',
    label: 'Оптика',
    barClass: 'bg-amber-500 dark:bg-amber-400',
    dotClass: 'bg-amber-500 dark:bg-amber-400',
  },
  {
    id: 'accessories',
    label: 'Аксессуары',
    barClass: 'bg-rose-400 dark:bg-rose-400',
    dotClass: 'bg-rose-400 dark:bg-rose-400',
  },
];

const ALL_GROUP_IDS: GroupId[] = ['pcp', 'crossbows', 'knives', 'optics', 'accessories'];

const METRIC_OPTIONS: { id: MetricMode; label: string; factor: number; unit: 'rub' | 'pct' }[] = [
  { id: 'gross', label: 'Валовая', factor: 1, unit: 'rub' },
  { id: 'net', label: 'Чистая', factor: 0.91, unit: 'rub' },
  { id: 'full', label: 'Полная', factor: 1.08, unit: 'rub' },
  { id: 'profit', label: 'Прибыль', factor: 0.34, unit: 'rub' },
  { id: 'margin', label: 'Маржа', factor: 0.31, unit: 'pct' },
  { id: 'avg_check', label: 'Ср. чек', factor: 0.085, unit: 'rub' },
];

const ALL_METRIC_IDS: MetricMode[] = ['gross', 'net', 'full', 'profit', 'margin', 'avg_check'];

interface ChartBucket {
  id: string;
  label: string;
  showLabel: boolean;
  fullLabel: string;
  values: Record<GroupId, number>;
}

const WEEK_BUCKETS: ChartBucket[] = [
  { id: 'w-1', label: '17.12', showLabel: true, fullLabel: '17 декабря', values: { pcp: 24000, crossbows: 12000, knives: 9000, optics: 6500, accessories: 4200 } },
  { id: 'w-2', label: '18.12', showLabel: true, fullLabel: '18 декабря', values: { pcp: 31000, crossbows: 18500, knives: 11000, optics: 8000, accessories: 5600 } },
  { id: 'w-3', label: '19.12', showLabel: true, fullLabel: '19 декабря', values: { pcp: 19000, crossbows: 9500, knives: 8400, optics: 5100, accessories: 3800 } },
  { id: 'w-4', label: '20.12', showLabel: true, fullLabel: '20 декабря', values: { pcp: 38000, crossbows: 16000, knives: 10500, optics: 9200, accessories: 6100 } },
  { id: 'w-5', label: '21.12', showLabel: true, fullLabel: '21 декабря', values: { pcp: 44000, crossbows: 21000, knives: 13500, optics: 9800, accessories: 7400 } },
  { id: 'w-6', label: '22.12', showLabel: true, fullLabel: '22 декабря', values: { pcp: 28000, crossbows: 14000, knives: 12000, optics: 6400, accessories: 5100 } },
  { id: 'w-7', label: '23.12', showLabel: true, fullLabel: '23 декабря', values: { pcp: 14000, crossbows: 7200, knives: 5400, optics: 2950, accessories: 2400 } },
];

function deterministicWave(seed: number, min: number, max: number): number {
  const raw = Math.sin(seed * 12.9898 + 4.1414) * 43758.5453;
  const frac = raw - Math.floor(raw);
  return Math.round((min + frac * (max - min)) / 100) * 100;
}

const MONTH_BUCKETS: ChartBucket[] = Array.from({ length: 30 }, (_, i) => {
  const day = i + 1;
  return {
    id: `m-${day}`,
    label: String(day).padStart(2, '0'),
    showLabel: day === 1 || day % 5 === 0 || day === 30,
    fullLabel: `${day} декабря`,
    values: {
      pcp: deterministicWave(day * 1.3, 14000, 48000),
      crossbows: deterministicWave(day * 2.1 + 7, 7000, 24000),
      knives: deterministicWave(day * 3.7 + 13, 5500, 16500),
      optics: deterministicWave(day * 4.9 + 3, 3500, 11000),
      accessories: deterministicWave(day * 6.3 + 5, 2200, 8200),
    },
  };
});

const YEAR_MONTHS = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
const YEAR_MONTHS_FULL = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

const YEAR_BUCKETS: ChartBucket[] = YEAR_MONTHS.map((shortLabel, i) => ({
  id: `y-${i + 1}`,
  label: shortLabel,
  showLabel: true,
  fullLabel: YEAR_MONTHS_FULL[i],
  values: {
    pcp: deterministicWave(i * 5.2 + 11, 580000, 1180000),
    crossbows: deterministicWave(i * 6.4 + 21, 310000, 620000),
    knives: deterministicWave(i * 7.8 + 3, 240000, 440000),
    optics: deterministicWave(i * 9.1 + 17, 170000, 360000),
    accessories: deterministicWave(i * 10.7 + 9, 110000, 240000),
  },
}));

const MONTH_SHORT_RU = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function buildCustomBuckets(startStr: string, endStr: string): ChartBucket[] {
  const start = new Date(`${startStr}T00:00:00`);
  const end = new Date(`${endStr}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return WEEK_BUCKETS;
  }
  const from = start <= end ? start : end;
  const to = start <= end ? end : start;
  const diffDays = Math.floor((to.getTime() - from.getTime()) / 86400000) + 1;
  const totalDays = Math.max(3, Math.min(60, diffDays));
  const step = totalDays <= 10 ? 1 : totalDays <= 18 ? 2 : totalDays <= 35 ? 5 : 10;

  return Array.from({ length: totalDays }, (_, i) => {
    const d = new Date(from.getTime() + i * 86400000);
    const dayNum = d.getDate();
    const monthNum = String(d.getMonth() + 1).padStart(2, '0');
    const monthLabel = MONTH_SHORT_RU[d.getMonth()];
    const seed = d.getDate() * 1.7 + d.getMonth() * 31;
    return {
      id: `c-${i}`,
      label: totalDays <= 10 ? `${String(dayNum).padStart(2, '0')}.${monthNum}` : String(dayNum).padStart(2, '0'),
      showLabel: i === 0 || i === totalDays - 1 || (i + 1) % step === 0,
      fullLabel: `${dayNum} ${monthLabel}`,
      values: {
        pcp: deterministicWave(seed + 1.1, 13000, 46000),
        crossbows: deterministicWave(seed + 4.3, 6500, 23000),
        knives: deterministicWave(seed + 8.7, 5000, 15500),
        optics: deterministicWave(seed + 12.2, 3200, 10800),
        accessories: deterministicWave(seed + 15.6, 2000, 7900),
      },
    };
  });
}

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const DEFAULT_END_DATE = '2026-12-23';
const DEFAULT_START_DATE = '2026-12-10';

const PERIOD_LABELS: Record<PeriodKey, string> = {
  week: 'Неделя',
  month: 'Месяц',
  year: 'Год',
  custom: 'Период',
};

const PERIOD_OPTIONS: PeriodKey[] = ['week', 'month', 'year', 'custom'];

const SHIFT_RECEIPT_ITEMS = [
  { id: 1, name: 'Нож складной Benchmade', amount: 4900, time: '10:14' },
  { id: 2, name: 'Ствол LW 5.5 мм', amount: 12500, time: '11:02' },
  { id: 3, name: 'Пули JSB Exact 5.52', amount: 1450, time: '11:48' },
  { id: 4, name: 'Кольца оптические 30 мм', amount: 2300, time: '12:35' },
  { id: 5, name: 'Масло оружейное 200 мл', amount: 650, time: '13:20' },
  { id: 6, name: 'Чехол для винтовки 115 см', amount: 2800, time: '14:15' },
  { id: 7, name: 'Набор для чистки 5.5', amount: 1350, time: '15:08' },
  { id: 8, name: 'Мишени бумажные (50 шт.)', amount: 925, time: '16:12' },
];

type EventCategoryId = 'product' | 'order' | 'mismatch' | 'supplier' | 'shipment' | 'return';

interface EventCategoryMeta {
  id: EventCategoryId;
  label: string;
  brickClass: string;
}

const EVENT_CATEGORIES: EventCategoryMeta[] = [
  { id: 'product', label: 'Товар', brickClass: 'bg-rose-500' },
  { id: 'order', label: 'Заказ', brickClass: 'bg-amber-500' },
  { id: 'mismatch', label: 'Пересорт', brickClass: 'bg-orange-500' },
  { id: 'supplier', label: 'Поставщик', brickClass: 'bg-sky-500' },
  { id: 'shipment', label: 'Отправка', brickClass: 'bg-violet-500' },
  { id: 'return', label: 'Возврат', brickClass: 'bg-emerald-500' },
];

interface DashboardEvent {
  id: string;
  clockTime: string;
  dateLabel: string;
  category: string;
  categoryId: EventCategoryId;
  title: string;
  valueLabel: string | null;
  detail: string;
  owner: string;
  targetPath: string;
  targetLabel: string;
  done: boolean;
  overdue?: boolean;
  deferredToTomorrow?: boolean;
}

const INITIAL_EVENTS: DashboardEvent[] = [
  {
    id: 'ev-over-1',
    clockTime: '17:20',
    dateLabel: 'Вчера',
    category: 'Отправка',
    categoryId: 'shipment',
    title: 'Оптика Vortex (СДЭК #88390)',
    valueLabel: '74 500 ₽',
    detail: 'Срок передачи курьеру истёк вчера вечером. Необходимо уточнить статус забора посылки.',
    owner: 'Соколов И.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: false,
    overdue: true,
  },
  {
    id: 'ev-over-2',
    clockTime: '14:05',
    dateLabel: 'Вчера',
    category: 'Поставщик',
    categoryId: 'supplier',
    title: 'Просрочка оплаты счёта #741',
    valueLabel: '92 000 ₽',
    detail: 'Счёт за партию чехлов не подтверждён в финансовом контуре в плановый день.',
    owner: 'Маркелов Д.',
    targetPath: '/finance',
    targetLabel: 'Открыть финансы',
    done: false,
    overdue: true,
  },
  {
    id: 'ev-over-3',
    clockTime: '11:10',
    dateLabel: '21.12',
    category: 'Товар',
    categoryId: 'product',
    title: 'Сверка остатка FX Impact M3',
    valueLabel: '−1',
    detail: 'Расхождение висит второй день. Требуется контрольный пересчёт в оружейной комнате.',
    owner: 'Гаврилов А.',
    targetPath: '/inventory',
    targetLabel: 'Открыть склад',
    done: false,
    overdue: true,
  },
  {
    id: 'ev-1',
    clockTime: '16:48',
    dateLabel: 'Сегодня',
    category: 'Товар',
    categoryId: 'product',
    title: 'Винтовка PCP FX Crown',
    valueLabel: '−1',
    detail: 'Списание по розничному чеку при нулевом системном остатке. Требуется проверка факта на полке.',
    owner: 'Гаврилов А.',
    targetPath: '/inventory',
    targetLabel: 'Открыть склад',
    done: false,
  },
  {
    id: 'ev-2',
    clockTime: '16:12',
    dateLabel: 'Сегодня',
    category: 'Заказ',
    categoryId: 'order',
    title: 'Поставка #PO-204',
    valueLabel: '285 000 ₽',
    detail: 'Заказ поставщику подтверждён и ожидает приёмки на основной склад. Позиций: 14.',
    owner: 'Маркелов Д.',
    targetPath: '/purchases',
    targetLabel: 'Открыть закупки',
    done: false,
  },
  {
    id: 'ev-3',
    clockTime: '15:39',
    dateLabel: 'Сегодня',
    category: 'Пересорт',
    categoryId: 'mismatch',
    title: 'Стеллаж В-2, пули 5.50 / 5.52',
    valueLabel: null,
    detail: 'Обнаружено расхождение между артикулами пуль 5.50 и 5.52. Требуется корректировка остатков.',
    owner: 'Соколов И.',
    targetPath: '/inventory',
    targetLabel: 'Открыть расхождения',
    done: false,
  },
  {
    id: 'ev-4',
    clockTime: '15:04',
    dateLabel: 'Сегодня',
    category: 'Поставщик',
    categoryId: 'supplier',
    title: 'Привоз оптики Vector Optics',
    valueLabel: '980 000 ₽',
    detail: 'Машина прибыла по графику. Необходимо оформить поступление и распределить доп. расходы по доставке.',
    owner: 'Маркелов Д.',
    targetPath: '/purchases',
    targetLabel: 'Перейти к приёмке',
    done: false,
  },
  {
    id: 'ev-5',
    clockTime: '14:27',
    dateLabel: 'Сегодня',
    category: 'Отправка',
    categoryId: 'shipment',
    title: 'Винтовка (СДЭК #88412)',
    valueLabel: '115 000 ₽',
    detail: 'Упакована и готова к передаче курьеру. Накладная сформирована, оплата подтверждена.',
    owner: 'Гаврилов А.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: false,
  },
  {
    id: 'ev-6',
    clockTime: '13:55',
    dateLabel: 'Сегодня',
    category: 'Заказ',
    categoryId: 'order',
    title: 'Предоплата клиента #CL-118',
    valueLabel: '25 000 ₽',
    detail: 'Клиент оставил задаток за PCP Edgun Leshiy 2. Резерв оформлен до пятницы.',
    owner: 'Гаврилов А.',
    targetPath: '/orders',
    targetLabel: 'Открыть заказы',
    done: false,
  },
  {
    id: 'ev-7',
    clockTime: '13:18',
    dateLabel: 'Сегодня',
    category: 'Товар',
    categoryId: 'product',
    title: 'Прицел Discovery HD 5-25',
    valueLabel: '+4',
    detail: 'Оприходован остаток после сверки витрины. Карточки цен синхронизированы.',
    owner: 'Соколов И.',
    targetPath: '/inventory',
    targetLabel: 'Открыть склад',
    done: false,
  },
  {
    id: 'ev-8',
    clockTime: '12:41',
    dateLabel: 'Сегодня',
    category: 'Отправка',
    categoryId: 'shipment',
    title: 'Набор пуль JSB (Почта #4491)',
    valueLabel: '6 800 ₽',
    detail: 'Заказ оплачен на сайте, ожидает взвешивания и печати ярлыка отправки.',
    owner: 'Соколов И.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: false,
  },
  {
    id: 'ev-9',
    clockTime: '12:06',
    dateLabel: 'Сегодня',
    category: 'Поставщик',
    categoryId: 'supplier',
    title: 'Счёт на ножи Kizlyar',
    valueLabel: '142 500 ₽',
    detail: 'Счёт от поставщика загружен, ожидает подтверждения оплаты в финансовом контуре.',
    owner: 'Маркелов Д.',
    targetPath: '/finance',
    targetLabel: 'Открыть финансы',
    done: false,
  },
  {
    id: 'ev-10',
    clockTime: '11:32',
    dateLabel: 'Сегодня',
    category: 'Пересорт',
    categoryId: 'mismatch',
    title: 'Кольца 25.4 мм / 30 мм',
    valueLabel: '−2 / +2',
    detail: 'В витрине перепутаны позиции низких и средних колец Vector. Требуется акт.',
    owner: 'Гаврилов А.',
    targetPath: '/inventory',
    targetLabel: 'Открыть склад',
    done: false,
  },
  {
    id: 'ev-11',
    clockTime: '10:50',
    dateLabel: 'Сегодня',
    category: 'Заказ',
    categoryId: 'order',
    title: 'Заказ с сайта #1044',
    valueLabel: '41 900 ₽',
    detail: 'Новый заказ ожидает звонка менеджера и подтверждения комплектации.',
    owner: 'Гаврилов А.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: false,
  },
  {
    id: 'ev-12',
    clockTime: '10:15',
    dateLabel: 'Сегодня',
    category: 'Товар',
    categoryId: 'product',
    title: 'Минимальный остаток: баллоны 6.8л',
    valueLabel: '1 шт.',
    detail: 'Остаток опустился ниже минимального порога. Рекомендуется дозаказать партию.',
    owner: 'Маркелов Д.',
    targetPath: '/purchases',
    targetLabel: 'Открыть закупки',
    done: false,
  },
  {
    id: 'ev-13',
    clockTime: '09:48',
    dateLabel: 'Сегодня',
    category: 'Отправка',
    categoryId: 'shipment',
    title: 'Арбалет Тактик (СДЭК #88401)',
    valueLabel: '64 500 ₽',
    detail: 'Требуется проверить комплектацию плеч и колчана перед сдачей курьеру.',
    owner: 'Соколов И.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: false,
  },
  {
    id: 'ev-14',
    clockTime: '09:12',
    dateLabel: 'Сегодня',
    category: 'Заказ',
    categoryId: 'order',
    title: 'Настройка и отстрел Ataman M2',
    valueLabel: '8 500 ₽',
    detail: 'Клиент привёз винтовку на плановую настройку плато и проверку кучности.',
    owner: 'Маркелов Д.',
    targetPath: '/services',
    targetLabel: 'Открыть услуги',
    done: false,
  },
  {
    id: 'ev-15',
    clockTime: '18:22',
    dateLabel: 'Вчера',
    category: 'Возврат',
    categoryId: 'return',
    title: 'Арбалет блочный',
    valueLabel: '59 900 ₽',
    detail: 'Возврат проведён, товар принят обратно на основной склад (restock), FIFO-слой восстановлен.',
    owner: 'Гаврилов А.',
    targetPath: '/returns',
    targetLabel: 'Открыть возвраты',
    done: true,
  },
  {
    id: 'ev-16',
    clockTime: '17:40',
    dateLabel: 'Вчера',
    category: 'Отправка',
    categoryId: 'shipment',
    title: 'Нож охотничий',
    valueLabel: '1 500 ₽',
    detail: 'Передано в доставку, трек-номер отправлен покупателю.',
    owner: 'Соколов И.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: true,
  },
  {
    id: 'ev-17',
    clockTime: '16:15',
    dateLabel: 'Вчера',
    category: 'Заказ',
    categoryId: 'order',
    title: 'Сайт #1039',
    valueLabel: '55 000 ₽',
    detail: 'Клиентский заказ с сайта полностью оплачен, собран и закрыт.',
    owner: 'Маркелов Д.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: true,
  },
  {
    id: 'ev-18',
    clockTime: '15:02',
    dateLabel: 'Вчера',
    category: 'Поставщик',
    categoryId: 'supplier',
    title: 'Приёмка пуль JSB (партия #91)',
    valueLabel: '310 000 ₽',
    detail: 'Все позиции приняты без расхождений, FIFO-партии сформированы.',
    owner: 'Соколов И.',
    targetPath: '/purchases',
    targetLabel: 'Открыть закупки',
    done: true,
  },
  {
    id: 'ev-19',
    clockTime: '13:48',
    dateLabel: 'Вчера',
    category: 'Товар',
    categoryId: 'product',
    title: 'Переоценка ножей SteelClaw',
    valueLabel: '24 поз.',
    detail: 'Обновлены розничные цены согласно прайсу поставщика на декабрь.',
    owner: 'Маркелов Д.',
    targetPath: '/products',
    targetLabel: 'Открыть товары',
    done: true,
  },
  {
    id: 'ev-20',
    clockTime: '12:20',
    dateLabel: 'Вчера',
    category: 'Отправка',
    categoryId: 'shipment',
    title: 'Чехол + оптика (СДЭК #88374)',
    valueLabel: '28 400 ₽',
    detail: 'Заказ передан курьеру и отмечен в системе как отправленный.',
    owner: 'Гаврилов А.',
    targetPath: '/site',
    targetLabel: 'Открыть раздел Сайт',
    done: true,
  },
  {
    id: 'ev-21',
    clockTime: '11:05',
    dateLabel: 'Вчера',
    category: 'Пересорт',
    categoryId: 'mismatch',
    title: 'Ремкомплекты Hatsan 125',
    valueLabel: 'Выровнено',
    detail: 'Проведена корректировка и сверка количества по стеллажу С-1.',
    owner: 'Соколов И.',
    targetPath: '/inventory',
    targetLabel: 'Открыть склад',
    done: true,
  },
  {
    id: 'ev-22',
    clockTime: '10:11',
    dateLabel: 'Вчера',
    category: 'Возврат',
    categoryId: 'return',
    title: 'ЛЦУ зелёный компактный',
    valueLabel: '3 200 ₽',
    detail: 'Возврат по гарантии оформлен, сумма возвращена на карту клиента.',
    owner: 'Гаврилов А.',
    targetPath: '/returns',
    targetLabel: 'Открыть возвраты',
    done: true,
  },
];

function renderEventCategoryIcon(categoryId: EventCategoryId) {
  switch (categoryId) {
    case 'product':
      return <Package className="w-3 h-3 text-rose-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'order':
      return <BookmarkCheck className="w-3 h-3 text-amber-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'mismatch':
      return <Shuffle className="w-3 h-3 text-orange-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'supplier':
      return <Truck className="w-3 h-3 text-sky-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'shipment':
      return <Globe className="w-3 h-3 text-violet-500 shrink-0" strokeWidth={ICON_STROKE} />;
    case 'return':
      return <Undo2 className="w-3 h-3 text-emerald-500 shrink-0" strokeWidth={ICON_STROKE} />;
  }
}

const RUB_FORMATTER = new Intl.NumberFormat('ru-RU');

function formatMoney(value: number): string {
  return `${RUB_FORMATTER.format(Math.round(value))} ₽`;
}

function formatPlain(value: number): string {
  return RUB_FORMATTER.format(Math.round(value));
}

interface HomeDashboardMockupProps {
  onNavigate: (path: string) => void;
}

export function HomeDashboardMockup({ onNavigate }: HomeDashboardMockupProps) {
  const [period, setPeriod] = useState<PeriodKey>('week');
  const [customStart, setCustomStart] = useState(DEFAULT_START_DATE);
  const [customEnd, setCustomEnd] = useState(DEFAULT_END_DATE);
  const [periodPopoverOpen, setPeriodPopoverOpen] = useState(false);

  const [metricMode, setMetricMode] = useState<MetricMode>('gross');
  const [activeGroups, setActiveGroups] = useState<Set<GroupId>>(() => new Set(ALL_GROUP_IDS));
  const [visibleGroups, setVisibleGroups] = useState<Set<GroupId>>(() => new Set(ALL_GROUP_IDS));
  const [visibleMetrics, setVisibleMetrics] = useState<Set<MetricMode>>(() => new Set(ALL_METRIC_IDS));
  const [showBarLabels, setShowBarLabels] = useState(false);
  const [chartSettingsOpen, setChartSettingsOpen] = useState(false);
  const [hoveredBucket, setHoveredBucket] = useState<number | null>(null);

  const [openKpiInfoId, setOpenKpiInfoId] = useState<string | null>(null);

  const [events, setEvents] = useState<DashboardEvent[]>(INITIAL_EVENTS);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [eventCategoryFilter, setEventCategoryFilter] = useState<EventCategoryId | null>(null);

  const [missedDemandOpen, setMissedDemandOpen] = useState(false);
  const [missedTitle, setMissedTitle] = useState('');
  const [missedCategory, setMissedCategory] = useState('Винтовки PCP');
  const [missedQty, setMissedQty] = useState('1');
  const [missedNote, setMissedNote] = useState('');

  const settingsRef = useRef<HTMLDivElement | null>(null);
  const periodRef = useRef<HTMLDivElement | null>(null);
  const kpiSectionRef = useRef<HTMLElement | null>(null);

  const currentBuckets = useMemo(() => {
    switch (period) {
      case 'week':
        return WEEK_BUCKETS;
      case 'month':
        return MONTH_BUCKETS;
      case 'year':
        return YEAR_BUCKETS;
      case 'custom':
        return buildCustomBuckets(customStart, customEnd);
    }
  }, [period, customStart, customEnd]);

  const currentMetric = useMemo(
    () => METRIC_OPTIONS.find((m) => m.id === metricMode) ?? METRIC_OPTIONS[0],
    [metricMode],
  );

  const barMultiplier = currentMetric.unit === 'pct' ? 0.34 : currentMetric.factor;

  const receiptTotal = useMemo(
    () => SHIFT_RECEIPT_ITEMS.reduce((acc, item) => acc + item.amount, 0),
    [],
  );

  const heroValue = useMemo(() => {
    if (currentMetric.unit === 'pct') {
      const shareBonus = activeGroups.size / ALL_GROUP_IDS.length;
      return Math.round((27 + shareBonus * 7) * 10) / 10;
    }
    let base = 0;
    for (const bucket of currentBuckets) {
      for (const group of PRODUCT_GROUPS) {
        if (activeGroups.has(group.id)) {
          base += bucket.values[group.id];
        }
      }
    }
    if (metricMode === 'avg_check') {
      return Math.round(base / Math.max(1, currentBuckets.length * 4.2));
    }
    return Math.round(base * currentMetric.factor);
  }, [currentBuckets, activeGroups, currentMetric, metricMode]);

  const maxBucketTotal = useMemo(() => {
    let max = 1;
    for (const bucket of currentBuckets) {
      let sum = 0;
      for (const group of PRODUCT_GROUPS) {
        if (activeGroups.has(group.id)) {
          sum += bucket.values[group.id] * barMultiplier;
        }
      }
      if (sum > max) max = sum;
    }
    return max;
  }, [currentBuckets, activeGroups, barMultiplier]);

  const displayedGroups = useMemo(
    () => PRODUCT_GROUPS.filter((g) => visibleGroups.has(g.id)),
    [visibleGroups],
  );

  const displayedMetrics = useMemo(
    () => METRIC_OPTIONS.filter((m) => visibleMetrics.has(m.id)),
    [visibleMetrics],
  );

  const filteredActiveEvents = useMemo(
    () =>
      events.filter(
        (ev) => !ev.done && (!eventCategoryFilter || ev.categoryId === eventCategoryFilter),
      ),
    [events, eventCategoryFilter],
  );

  const overdueEvents = useMemo(
    () => filteredActiveEvents.filter((ev) => ev.overdue),
    [filteredActiveEvents],
  );

  const regularActiveEvents = useMemo(
    () => filteredActiveEvents.filter((ev) => !ev.overdue),
    [filteredActiveEvents],
  );

  const doneEvents = useMemo(
    () =>
      events.filter(
        (ev) => ev.done && (!eventCategoryFilter || ev.categoryId === eventCategoryFilter),
      ),
    [events, eventCategoryFilter],
  );

  const selectedEvent = useMemo(
    () => events.find((ev) => ev.id === selectedEventId) ?? null,
    [events, selectedEventId],
  );

  useEffect(() => {
    if (!chartSettingsOpen && !periodPopoverOpen && !openKpiInfoId) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (chartSettingsOpen && settingsRef.current && !settingsRef.current.contains(target)) {
        setChartSettingsOpen(false);
      }
      if (periodPopoverOpen && periodRef.current && !periodRef.current.contains(target)) {
        setPeriodPopoverOpen(false);
      }
      if (openKpiInfoId && kpiSectionRef.current && !kpiSectionRef.current.contains(target)) {
        setOpenKpiInfoId(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [chartSettingsOpen, periodPopoverOpen, openKpiInfoId]);

  useEffect(() => {
    if (!selectedEventId && !openKpiInfoId && !chartSettingsOpen && !missedDemandOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedEventId(null);
        setOpenKpiInfoId(null);
        setChartSettingsOpen(false);
        setMissedDemandOpen(false);
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [selectedEventId, openKpiInfoId, chartSettingsOpen, missedDemandOpen]);

  const toggleGroup = (id: GroupId) => {
    setActiveGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        if (next.size === 1) {
          return new Set(ALL_GROUP_IDS);
        }
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleVisibleGroup = (id: GroupId) => {
    setVisibleGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        if (next.size === 1) return prev;
        next.delete(id);
        setActiveGroups((ag) => {
          const updated = new Set(ag);
          updated.delete(id);
          return updated.size === 0 ? new Set(next) : updated;
        });
      } else {
        next.add(id);
        setActiveGroups((ag) => {
          const updated = new Set(ag);
          updated.add(id);
          return updated;
        });
      }
      return next;
    });
  };

  const toggleVisibleMetric = (id: MetricMode) => {
    setVisibleMetrics((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        if (next.size === 1) return prev;
        next.delete(id);
        if (metricMode === id) {
          const fallback = Array.from(next)[0];
          if (fallback) setMetricMode(fallback);
        }
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleEventDone = (id: string) => {
    setEvents((prev) =>
      prev.map((ev) => (ev.id === id ? { ...ev, done: !ev.done, overdue: ev.done ? ev.overdue : false } : ev)),
    );
  };

  const deferEventToTomorrow = (id: string) => {
    setEvents((prev) =>
      prev.map((ev) =>
        ev.id === id
          ? { ...ev, overdue: false, deferredToTomorrow: true, dateLabel: 'Завтра' }
          : ev,
      ),
    );
  };

  const handleSaveMissedDemand = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = missedTitle.trim();
    if (!trimmed) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const qtyNum = Math.max(1, Number(missedQty) || 1);
    const newEvent: DashboardEvent = {
      id: `ev-missed-${Date.now()}`,
      clockTime: `${hh}:${mm}`,
      dateLabel: 'Сегодня',
      category: 'Товар',
      categoryId: 'product',
      title: `Упущенный спрос: ${trimmed}`,
      valueLabel: `${qtyNum} шт.`,
      detail: missedNote.trim()
        ? `Категория: ${missedCategory}. ${missedNote.trim()}`
        : `Категория: ${missedCategory}. Зафиксировано из быстрого окна на главной (демо-заглушка).`,
      owner: 'Маркелов Д.',
      targetPath: '/missed-demand',
      targetLabel: 'Открыть упущенный спрос',
      done: false,
    };
    setEvents((prev) => [newEvent, ...prev]);
    setMissedTitle('');
    setMissedQty('1');
    setMissedNote('');
    setMissedDemandOpen(false);
  };

  const resetFilters = () => {
    setActiveGroups(new Set(ALL_GROUP_IDS));
    setVisibleGroups(new Set(ALL_GROUP_IDS));
    setVisibleMetrics(new Set(ALL_METRIC_IDS));
    setMetricMode('gross');
    setShowBarLabels(false);
    setChartSettingsOpen(false);
  };

  const applyCustomPreset = (days: number) => {
    const end = new Date(`${DEFAULT_END_DATE}T00:00:00`);
    const start = new Date(end.getTime() - (days - 1) * 86400000);
    setCustomStart(toIsoDate(start));
    setCustomEnd(toIsoDate(end));
    setPeriod('custom');
  };

  const kpiColumns = [
    {
      id: 'orders',
      title: 'ЗАКАЗ',
      topValue: '2 500 / 60 000',
      bottomValue: '78 000',
      infoTop: 'Предоплата / сумма оплаченных заказов',
      infoBottom: 'Общая сумма всех отложенных и предоплаченных заказов',
      path: '/orders',
    },
    {
      id: 'services',
      title: 'УСЛУГИ',
      topValue: '15 000',
      bottomValue: '45 000',
      infoTop: 'Выполнено работ на сумму',
      infoBottom: 'Осталось выполнить на сумму',
      path: '/services',
    },
    {
      id: 'site',
      title: 'САЙТ',
      topValue: '85 000',
      bottomValue: '160 000',
      infoTop: 'Отправлено заказов с сайта',
      infoBottom: 'Общая сумма заказов с сайта',
      path: '/site',
    },
    {
      id: 'inventory',
      title: 'СКЛАД',
      topValue: '20 655 878',
      bottomValue: '12 687 540',
      infoTop: 'Оценка остатков в розничных ценах',
      infoBottom: 'Оценка остатков в закупочных ценах',
      path: '/inventory',
    },
  ];

  const isDenseChart = currentBuckets.length > 14;

  const renderActiveEventRow = (ev: DashboardEvent) => (
    <div
      key={ev.id}
      onClick={() => setSelectedEventId(ev.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setSelectedEventId(ev.id);
        }
      }}
      className={`w-full py-1.5 flex items-stretch text-left px-1.5 rounded-[5px] transition-colors duration-100 cursor-pointer group ${
        ev.overdue
          ? 'bg-rose-50/70 hover:bg-rose-50 dark:bg-rose-950/20 dark:hover:bg-rose-950/35'
          : 'hover:bg-[#f6f6f6] dark:hover:bg-[#1f232b]'
      }`}
    >
      <div
        className={`w-[152px] sm:w-[166px] shrink-0 pr-2.5 flex items-center gap-2 border-r ${
          ev.overdue
            ? 'border-rose-200/70 dark:border-rose-900/40'
            : 'border-[#ececee] dark:border-[#2a2f39]'
        }`}
      >
        <span
          className={`text-[10.5px] tabular-nums w-[34px] shrink-0 ${
            ev.overdue
              ? 'text-rose-500/80 dark:text-rose-400/80'
              : 'text-[#b0b5bc] dark:text-[#5d6470]'
          }`}
        >
          {ev.clockTime}
        </span>
        {renderEventCategoryIcon(ev.categoryId)}
        <span
          className={`text-[11px] font-medium truncate ${
            ev.overdue
              ? 'text-rose-800/85 dark:text-rose-200/90'
              : 'text-[#4a4f55] dark:text-[#c5cad2]'
          }`}
        >
          {ev.category}
        </span>
      </div>

      <div className="flex-1 min-w-0 pl-3 flex items-center justify-between gap-2">
        <span
          className={`text-[11.5px] truncate ${
            ev.overdue
              ? 'text-rose-950/85 dark:text-rose-100/90'
              : 'text-[#1f2326] dark:text-[#eef0f3] group-hover:text-sky-700 dark:group-hover:text-sky-300'
          }`}
        >
          {ev.title}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          {ev.deferredToTomorrow && (
            <span className="text-[10px] text-[#9aa1aa] dark:text-[#6e7580]">
              завтра
            </span>
          )}
          {ev.valueLabel && (
            <span
              className={`text-[11px] font-medium tabular-nums ${
                ev.overdue
                  ? 'text-rose-800/85 dark:text-rose-200/90'
                  : 'text-[#4a4f55] dark:text-[#c5cad2]'
              }`}
            >
              {ev.valueLabel}
            </span>
          )}
          {!ev.deferredToTomorrow && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                deferEventToTomorrow(ev.id);
              }}
              title="Перенести на завтра"
              aria-label="Перенести на завтра"
              className={`h-5 w-5 rounded-[4px] inline-flex items-center justify-center transition-opacity cursor-pointer ${
                ev.overdue
                  ? 'text-rose-500/80 hover:text-rose-700 hover:bg-rose-100/80 dark:text-rose-300/80 dark:hover:bg-rose-900/40 opacity-75 hover:opacity-100'
                  : 'text-[#9aa1aa] hover:text-[#1f2326] dark:hover:text-[#eef0f3] hover:bg-[#e8eaed] dark:hover:bg-[#2a2f39] opacity-0 group-hover:opacity-100 focus:opacity-100'
              }`}
            >
              <CornerDownRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-8 pb-6">
      {/* Upper section: Hero + Left (compact bars + borderless White Block #1) | Right (short borderless Receipt Block #2) */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_272px] gap-6 items-stretch">
        {/* Left side */}
        <div className="flex flex-col min-w-0 gap-4">
          {/* Ultra-slim oval period bar (no labels, 2/3 width of hero figure) + Bold Hero Sales Sum */}
          <div className="flex flex-col items-center text-center pt-1 pb-2">
            <div className="inline-flex flex-col items-center">
              <div className="relative w-[66.666%] min-w-[112px] mb-3.5" ref={periodRef}>
                <div
                  role="tablist"
                  aria-label="Период продаж"
                  className="w-full h-[11px] flex items-center gap-[2px] p-[2px] rounded-full bg-white dark:bg-[#1a1d22] border border-[#d6d9de] dark:border-[#2c313b]"
                >
                  {PERIOD_OPTIONS.map((key) => {
                    const isActive = period === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        aria-label={PERIOD_LABELS[key]}
                        title={PERIOD_LABELS[key]}
                        onClick={() => {
                          setPeriod(key);
                          if (key === 'custom') {
                            setPeriodPopoverOpen((prev) => (period === 'custom' ? !prev : true));
                          } else {
                            setPeriodPopoverOpen(false);
                          }
                        }}
                        className={`flex-1 h-full rounded-full transition-colors duration-150 cursor-pointer ${
                          isActive
                            ? 'bg-[#17191d] dark:bg-[#eef0f3]'
                            : 'bg-transparent hover:bg-[#e5e7eb] dark:hover:bg-[#2a2f39]'
                        }`}
                      />
                    );
                  })}
                </div>

                {periodPopoverOpen && period === 'custom' && (
                  <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2.5 z-30 w-[264px] rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-3 text-left space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[#4a4f55] dark:text-[#c5cad2]">
                        Диапазон дней ({currentBuckets.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setPeriodPopoverOpen(false)}
                        className="text-[#8a9197] hover:text-[#1f2326] dark:hover:text-[#eef0f3] cursor-pointer"
                        aria-label="Закрыть выбор периода"
                      >
                        <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1 text-[10px] text-[#8a9197]">
                        <span>От</span>
                        <input
                          type="date"
                          value={customStart}
                          max={customEnd}
                          onChange={(e) => setCustomStart(e.target.value)}
                          className="w-full h-8 px-2 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[11px] text-[#1f2326] dark:text-[#eef0f3]"
                        />
                      </label>
                      <label className="space-y-1 text-[10px] text-[#8a9197]">
                        <span>До</span>
                        <input
                          type="date"
                          value={customEnd}
                          min={customStart}
                          onChange={(e) => setCustomEnd(e.target.value)}
                          className="w-full h-8 px-2 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[11px] text-[#1f2326] dark:text-[#eef0f3]"
                        />
                      </label>
                    </div>
                    <div className="flex items-center gap-1.5 pt-0.5">
                      {[10, 14, 21].map((days) => (
                        <button
                          key={days}
                          type="button"
                          onClick={() => applyCustomPreset(days)}
                          className="flex-1 h-7 rounded-[6px] bg-[#f4f5f7] dark:bg-[#232730] hover:bg-[#e8eaef] dark:hover:bg-[#2c313b] text-[11px] text-[#2e3338] dark:text-[#d6dae1] transition-colors cursor-pointer"
                        >
                          {days} дн.
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-baseline justify-center gap-2 whitespace-nowrap">
                <span className="font-display-num text-[clamp(2rem,3.8vw,3.15rem)] leading-[0.95] font-extrabold tracking-[-0.04em] text-[#15171a] dark:text-[#f2f4f7]">
                  {currentMetric.unit === 'pct'
                    ? String(heroValue).replace('.', ',')
                    : formatPlain(heroValue)}
                </span>
                <span className="font-display-num text-[clamp(1.15rem,2vw,1.6rem)] leading-none font-semibold text-[#8a9197] dark:text-[#6e7580]">
                  {currentMetric.unit === 'pct' ? '%' : '₽'}
                </span>
              </div>
            </div>

            <div className="mt-2 text-[11px] tracking-[0.02em] text-[#8a9197] dark:text-[#6e7580]">
              {PERIOD_LABELS[period]} · {currentBuckets.length}{' '}
              {period === 'year' ? 'мес.' : 'дн.'} · {currentMetric.label}
            </div>
          </div>

          {/* Shorter stacked bars flush directly above compact borderless White Block #1 */}
          <div className="flex flex-col">
            <div
              className={`h-[94px] sm:h-[104px] px-3 sm:px-5 flex items-end justify-between relative ${
                hoveredBucket !== null ? 'z-30' : 'z-10'
              } ${isDenseChart ? 'gap-[3px] sm:gap-[5px]' : 'gap-2 sm:gap-3.5'}`}
            >
              {currentBuckets.map((bucket, idx) => {
                const total = PRODUCT_GROUPS.reduce(
                  (sum, g) =>
                    sum + (activeGroups.has(g.id) ? bucket.values[g.id] * barMultiplier : 0),
                  0,
                );
                const heightPct = Math.max(10, Math.round((total / maxBucketTotal) * 100));
                const isHovered = hoveredBucket === idx;
                const alignRight = idx > currentBuckets.length - 3;
                const alignLeft = idx < 2;

                return (
                  <div
                    key={bucket.id}
                    className="flex-1 min-w-0 h-full flex flex-col items-center justify-end relative"
                    onMouseEnter={() => setHoveredBucket(idx)}
                    onMouseLeave={() => setHoveredBucket(null)}
                  >
                    {isHovered && (
                      <div
                        className={`absolute top-full mt-2 z-30 w-[188px] rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-2.5 pointer-events-none ${
                          alignLeft
                            ? 'left-0'
                            : alignRight
                              ? 'right-0'
                              : 'left-1/2 -translate-x-1/2'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2 pb-1.5 mb-1.5 border-b border-[#eef0f3] dark:border-[#252a33]">
                          <span className="text-[11px] font-medium text-[#1f2326] dark:text-[#eef0f3]">
                            {bucket.fullLabel}
                          </span>
                          <span className="text-[11px] font-semibold tabular-nums text-[#1f2326] dark:text-[#eef0f3]">
                            {formatMoney(total)}
                          </span>
                        </div>
                        <div className="space-y-1">
                          {PRODUCT_GROUPS.filter((g) => activeGroups.has(g.id)).map((g) => (
                            <div
                              key={g.id}
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="flex items-center gap-1.5 text-[#6b7278] dark:text-[#8e96a1] truncate">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${g.dotClass}`}
                                  aria-hidden="true"
                                />
                                <span className="truncate">{g.label}</span>
                              </span>
                              <span className="tabular-nums text-[#2e3338] dark:text-[#d6dae1]">
                                {formatPlain(bucket.values[g.id] * barMultiplier)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {showBarLabels && !isDenseChart && (
                      <span className="mb-1 text-[9px] text-[#8a9197] dark:text-[#6e7580] tabular-nums whitespace-nowrap leading-none">
                        {total >= 1000000
                          ? `${(total / 1000000).toFixed(1)}м`
                          : `${Math.round(total / 1000)}к`}
                      </span>
                    )}

                    <div
                      className={`w-full rounded-t-[4px] overflow-hidden flex flex-col-reverse ${
                        isDenseChart ? 'max-w-[14px]' : 'max-w-[30px]'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    >
                      {PRODUCT_GROUPS.map((g) => {
                        if (!activeGroups.has(g.id)) return null;
                        const val = bucket.values[g.id] * barMultiplier;
                        const share = total > 0 ? (val / total) * 100 : 0;
                        return (
                          <div
                            key={g.id}
                            className={`w-full ${g.barClass} transition-opacity duration-150 ${
                              hoveredBucket !== null && !isHovered ? 'opacity-40' : 'opacity-95'
                            }`}
                            style={{ height: `${share}%` }}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* White Block #1: ~20% shorter, larger top padding on dates, NO horizontal divider, inset vertical divider, settings icon pinned top-right */}
            <div
              className={`relative rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] overflow-visible ${
                chartSettingsOpen ? 'z-40' : 'z-10'
              }`}
            >
              {/* Settings gear pinned to the top-right corner */}
              <div className="absolute top-2 right-2 z-20" ref={settingsRef}>
                <button
                  type="button"
                  onClick={() => setChartSettingsOpen((prev) => !prev)}
                  title="Настройки графика"
                  aria-label="Настройки графика"
                  aria-expanded={chartSettingsOpen}
                  className="h-6 w-6 rounded-[6px] inline-flex items-center justify-center text-[#9aa1aa] dark:text-[#6e7580] hover:text-[#1f2326] dark:hover:text-[#eef0f3] hover:bg-[#f2f3f5] dark:hover:bg-[#232730] transition-colors cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </button>

                {chartSettingsOpen && (
                  <div className="absolute right-0 top-full mt-2 w-[252px] z-40 rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-3 space-y-3 text-left">
                    <div>
                      <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8a9197] dark:text-[#6e7580] mb-1.5">
                        Категории в блоке
                      </div>
                      <div className="space-y-1">
                        {PRODUCT_GROUPS.map((g) => (
                          <label
                            key={g.id}
                            className="flex items-center justify-between gap-2 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] cursor-pointer py-0.5"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${g.dotClass}`}
                                aria-hidden="true"
                              />
                              <span className="truncate">{g.label}</span>
                            </span>
                            <input
                              type="checkbox"
                              checked={visibleGroups.has(g.id)}
                              onChange={() => toggleVisibleGroup(g.id)}
                              className="cursor-pointer"
                            />
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="border-t border-[#eef0f3] dark:border-[#252a33] pt-2.5">
                      <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#8a9197] dark:text-[#6e7580] mb-1.5">
                        Показатели справа
                      </div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                        {METRIC_OPTIONS.map((m) => (
                          <label
                            key={m.id}
                            className="flex items-center justify-between gap-1.5 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] cursor-pointer py-0.5"
                          >
                            <span className="truncate">{m.label}</span>
                            <input
                              type="checkbox"
                              checked={visibleMetrics.has(m.id)}
                              onChange={() => toggleVisibleMetric(m.id)}
                              className="cursor-pointer"
                            />
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="border-t border-[#eef0f3] dark:border-[#252a33] pt-2.5 space-y-1.5">
                      <label className="flex items-center justify-between gap-2 text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] cursor-pointer">
                        <span>Суммы над столбцами</span>
                        <input
                          type="checkbox"
                          checked={showBarLabels}
                          onChange={(e) => setShowBarLabels(e.target.checked)}
                          className="cursor-pointer"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={resetFilters}
                        className="w-full text-left px-1.5 py-1 rounded-[5px] text-[11.5px] text-[#6b7278] dark:text-[#8e96a1] hover:bg-[#f2f3f5] dark:hover:bg-[#232730] hover:text-[#1f2326] dark:hover:text-[#eef0f3] transition-colors cursor-pointer"
                      >
                        Сбросить настройки
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Date labels row with slightly larger top padding and NO horizontal divider */}
              <div
                className={`pl-3 pr-8 sm:pl-5 sm:pr-9 pt-3.5 pb-1 flex justify-between ${
                  isDenseChart ? 'gap-[3px] sm:gap-[5px]' : 'gap-2 sm:gap-3.5'
                }`}
              >
                {currentBuckets.map((b, idx) => (
                  <div
                    key={b.id}
                    className={`flex-1 min-w-0 text-center text-[10px] leading-none tabular-nums transition-colors ${
                      hoveredBucket === idx
                        ? 'text-[#1f2326] dark:text-[#eef0f3] font-semibold'
                        : 'text-[#9aa1aa] dark:text-[#6e7580]'
                    }`}
                  >
                    {b.showLabel || hoveredBucket === idx ? b.label : ''}
                  </div>
                ))}
              </div>

              <div className="flex flex-col md:flex-row md:items-stretch pb-1">
                {/* Left side: Compact product groups with colored dots */}
                <div className="flex-1 px-4 py-1.5 grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-0.5 content-center">
                  {displayedGroups.map((group) => {
                    const enabled = activeGroups.has(group.id);
                    return (
                      <button
                        key={group.id}
                        type="button"
                        onClick={() => toggleGroup(group.id)}
                        className={`flex items-center gap-1.5 text-left text-[11px] rounded-[5px] px-1.5 py-0.5 -mx-1 transition-colors cursor-pointer whitespace-nowrap min-w-0 ${
                          enabled
                            ? 'text-[#2e3338] dark:text-[#d6dae1] hover:bg-[#f6f6f6] dark:hover:bg-[#20242b]'
                            : 'text-[#9aa1aa] dark:text-[#6e7580] opacity-45 hover:opacity-80'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            enabled ? group.dotClass : 'bg-[#c5cbd3] dark:bg-[#49505c]'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{group.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Inset vertical divider — does NOT touch top or bottom edges of the block */}
                <div
                  aria-hidden="true"
                  className="hidden md:block w-px self-stretch my-2 bg-[#eaecf0] dark:bg-[#2a2f39] shrink-0"
                />

                {/* Right side: Configurable sales/financial metric switches */}
                <div className="md:w-[214px] shrink-0 px-4 pr-6 py-1.5 flex items-center">
                  <div className="w-full grid grid-cols-2 gap-x-2 gap-y-0.5 min-w-0">
                    {displayedMetrics.map((opt) => {
                      const active = metricMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setMetricMode(opt.id)}
                          className={`text-left text-[11px] px-1.5 py-0.5 rounded-[4px] transition-colors cursor-pointer whitespace-nowrap truncate ${
                            active
                              ? 'font-medium text-[#1f2326] dark:text-[#eef0f3] bg-[#f2f3f5] dark:bg-[#232730]'
                              : 'text-[#6b7278] dark:text-[#8e96a1] hover:text-[#1f2326] dark:hover:text-[#eef0f3]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* White Block #2: Receipt card — ONLY header navigates to /pos with ultra-light gray hover; list items are static */}
        <div className="relative xl:min-h-0">
          <div className="xl:absolute xl:inset-0 rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] flex flex-col overflow-hidden max-h-[260px] xl:max-h-none">
            <button
              type="button"
              onClick={() => onNavigate('/pos')}
              className="px-4 pt-3 pb-2 border-b border-dashed border-[#e5e7eb] dark:border-[#2a2f39] text-center hover:bg-[#f5f5f5] dark:hover:bg-[#1f232b] transition-colors cursor-pointer shrink-0"
            >
              <div className="flex items-center justify-center gap-1.5">
                <Receipt className="w-3.5 h-3.5 text-emerald-500 shrink-0" strokeWidth={ICON_STROKE} />
                <span className="text-[13px] font-semibold tracking-[-0.01em] text-[#1f2326] dark:text-[#eef0f3]">
                  Смена №178
                </span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-[#9aa1aa] dark:text-[#6e7580]">
                Гаврилов
              </div>
            </button>

            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-1 divide-y divide-[#f3f3f4] dark:divide-[#20242b]">
              {SHIFT_RECEIPT_ITEMS.map((item, index) => (
                <div
                  key={item.id}
                  className="w-full py-1.5 flex items-baseline justify-between gap-2 text-left"
                >
                  <span className="text-[11.5px] text-[#2e3338] dark:text-[#d6dae1] truncate min-w-0">
                    <span className="text-[#9aa1aa] dark:text-[#6e7580] tabular-nums mr-1.5">
                      {index + 1}.
                    </span>
                    {item.name}
                  </span>
                  <span className="text-[11.5px] text-[#1f2326] dark:text-[#eef0f3] tabular-nums shrink-0 font-medium">
                    {formatPlain(item.amount)}
                  </span>
                </div>
              ))}
            </div>

            <div className="px-4 py-2.5 border-t border-dashed border-[#e5e7eb] dark:border-[#2a2f39] flex items-baseline justify-between gap-2 bg-[#fcfcfc] dark:bg-[#16191f] shrink-0">
              <span className="text-[11.5px] font-medium text-[#6b7278] dark:text-[#8e96a1]">
                Итог
              </span>
              <span className="font-display-num text-[14px] font-bold tracking-[-0.03em] text-[#15171a] dark:text-[#f2f4f7]">
                {formatMoney(receiptTotal)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Middle 4-column KPI strip: slightly lighter ink, sharp square dividers, subtle hover highlight, white info card on clicking (!) */}
      <section
        ref={kpiSectionRef}
        aria-label="Ключевые показатели"
        className="py-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#e4e5e7] dark:divide-[#262b34]"
      >
        {kpiColumns.map((col) => {
          const isInfoOpen = openKpiInfoId === col.id;
          return (
            <div
              key={col.id}
              role="button"
              tabIndex={0}
              onClick={() => onNavigate(col.path)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onNavigate(col.path);
                }
              }}
              className="group relative px-4 py-5 lg:px-5 text-center cursor-pointer flex flex-col items-center justify-center hover:bg-white/30 dark:hover:bg-white/[0.015] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
            >
              {/* Clickable (!) button in top-right corner */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenKpiInfoId((prev) => (prev === col.id ? null : col.id));
                }}
                aria-label={`Пояснение: ${col.title}`}
                title="Пояснение показателя"
                className="absolute top-2 right-2 h-5 w-5 rounded-full inline-flex items-center justify-center text-[#b0b5bc] hover:text-[#4a5057] dark:text-[#5d6470] dark:hover:text-[#c5cad2] transition-colors cursor-pointer"
              >
                <AlertCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </button>

              {/* White popover card shown on click of (!) */}
              {isInfoOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute top-8 right-2 z-30 w-[232px] rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-3 text-left"
                >
                  <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[#eef0f3] dark:border-[#252a33]">
                    <span className="font-display-num text-[10.5px] font-bold text-[#32363c] dark:text-[#eef0f3]">
                      {col.title}
                    </span>
                    <button
                      type="button"
                      onClick={() => setOpenKpiInfoId(null)}
                      aria-label="Закрыть подсказку"
                      className="text-[#9aa1aa] hover:text-[#1f2326] dark:hover:text-[#eef0f3] cursor-pointer"
                    >
                      <X className="w-3 h-3" strokeWidth={ICON_STROKE} />
                    </button>
                  </div>
                  <div className="space-y-1 text-[11px] leading-[1.4] text-[#4a4f55] dark:text-[#c5cad2]">
                    <div>
                      <span className="text-[#8a9197] dark:text-[#6e7580]">Вверху:</span>{' '}
                      {col.infoTop}
                    </div>
                    <div>
                      <span className="text-[#8a9197] dark:text-[#6e7580]">Внизу:</span>{' '}
                      {col.infoBottom}
                    </div>
                  </div>
                </div>
              )}

              <div className="font-display-num text-[11px] sm:text-[12px] leading-none font-extrabold tracking-[0.03em] uppercase text-[#4e545b] group-hover:text-[#1f2326] dark:text-[#b4bcc7] dark:group-hover:text-[#eef0f3] transition-colors duration-100 mb-4">
                {col.title}
              </div>

              <div className="font-display-num text-[clamp(14px,1.45vw,19px)] leading-[0.95] font-bold tracking-[-0.03em] text-[#32363c] group-hover:text-[#0f1113] dark:text-[#dce0e6] dark:group-hover:text-white transition-colors duration-100 whitespace-nowrap">
                {col.topValue}
              </div>

              {/* Sharp square divider — rounded edges removed */}
              <div className="my-3.5 w-full flex items-center justify-center">
                <span
                  aria-hidden="true"
                  className="block h-[2px] w-16 rounded-none bg-[#3d4248] group-hover:bg-[#111315] dark:bg-[#c5cad2] dark:group-hover:bg-white transition-colors duration-100"
                />
              </div>

              <div className="font-display-num text-[clamp(13px,1.3vw,17px)] leading-[0.95] font-semibold tracking-[-0.03em] text-[#7c828a] group-hover:text-[#3d4248] dark:text-[#868e99] dark:group-hover:text-[#c5cad2] transition-colors duration-100 whitespace-nowrap">
                {col.bottomValue}
                <span className="text-[0.72em] font-semibold ml-1 opacity-75">₽</span>
              </div>
            </div>
          );
        })}
      </section>

      {/* Quick actions row directly under the middle KPI strip */}
      <section aria-label="Быстрые действия" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {(
          [
            {
              id: 'missed-demand',
              label: 'Упущенный спрос',
              icon: <SearchX className="w-4 h-4 text-amber-500 shrink-0" strokeWidth={ICON_STROKE} />,
              onClick: () => setMissedDemandOpen(true),
            },
            {
              id: 'receive',
              label: 'Приёмка товара',
              icon: <Truck className="w-4 h-4 text-sky-500 shrink-0" strokeWidth={ICON_STROKE} />,
              onClick: () => onNavigate('/purchases'),
            },
            {
              id: 'return',
              label: 'Оформление возврата',
              icon: <Undo2 className="w-4 h-4 text-rose-500 shrink-0" strokeWidth={ICON_STROKE} />,
              onClick: () => onNavigate('/returns'),
            },
            {
              id: 'ship',
              label: 'Отправка товара',
              icon: <Send className="w-4 h-4 text-violet-500 shrink-0" strokeWidth={ICON_STROKE} />,
              onClick: () => onNavigate('/site'),
            },
            {
              id: 'sale',
              label: 'Добавление продажи',
              icon: <ShoppingBag className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={ICON_STROKE} />,
              onClick: () => onNavigate('/pos'),
            },
            {
              id: 'create-product',
              label: 'Создание товара',
              icon: <PlusSquare className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" strokeWidth={ICON_STROKE} />,
              onClick: () => onNavigate('/products'),
            },
          ] as const
        ).map((action) => (
          <button
            key={action.id}
            type="button"
            onClick={action.onClick}
            className="h-[46px] px-3 rounded-[10px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] hover:bg-[#fcfcfc] dark:hover:bg-[#1f232b] transition-colors flex items-center gap-2.5 text-left cursor-pointer group min-w-0"
          >
            {action.icon}
            <span className="text-[11.5px] font-medium leading-[1.2] text-[#2e3338] dark:text-[#d6dae1] group-hover:text-[#111315] dark:group-hover:text-white line-clamp-2">
              {action.label}
            </span>
          </button>
        ))}
      </section>

      {/* White Block #3: Borderless bottom split card — СОБЫТИЕ (blue dot + colored filter bricks + overdue section) | ГОТОВО (green dot + synced filter bricks) */}
      <section className="rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#f0f1f2] dark:divide-[#252a33]">
          {/* Left: СОБЫТИЕ */}
          <div className="p-4 sm:p-5 min-w-0 flex flex-col">
            <div className="flex items-center justify-between gap-2 pb-2.5 mb-1.5 border-b border-[#f1f2f3] dark:border-[#252a33] shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-sky-500 shrink-0" aria-hidden="true" />
                <h2 className="text-[11px] font-semibold tracking-[0.09em] uppercase text-[#1f2326] dark:text-[#eef0f3] shrink-0">
                  СОБЫТИЕ
                </h2>
                {overdueEvents.length > 0 && (
                  <span className="text-[10px] font-medium text-rose-500/90 tabular-nums shrink-0">
                    +{overdueEvents.length}
                  </span>
                )}
              </div>

              {/* Colored filter bricks by event category */}
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="flex items-center gap-1" role="group" aria-label="Фильтр по разделам">
                  {EVENT_CATEGORIES.map((cat) => {
                    const isSelected = eventCategoryFilter === cat.id;
                    const isDimmed = eventCategoryFilter !== null && !isSelected;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        title={isSelected ? `Сбросить фильтр: ${cat.label}` : `Только: ${cat.label}`}
                        aria-label={`Фильтр ${cat.label}`}
                        aria-pressed={isSelected}
                        onClick={() =>
                          setEventCategoryFilter((prev) => (prev === cat.id ? null : cat.id))
                        }
                        className={`h-[12px] w-[18px] rounded-[3px] ${cat.brickClass} transition-opacity cursor-pointer ${
                          isSelected
                            ? 'ring-1 ring-offset-1 ring-[#1f2326] dark:ring-[#eef0f3] dark:ring-offset-[#181b21]'
                            : isDimmed
                              ? 'opacity-25 hover:opacity-65'
                              : 'opacity-85 hover:opacity-100'
                        }`}
                      />
                    );
                  })}
                </div>
                <span className="ml-1.5 text-[11px] text-[#9aa1aa] dark:text-[#6e7580] tabular-nums">
                  {filteredActiveEvents.length}
                </span>
              </div>
            </div>

            {filteredActiveEvents.length === 0 ? (
              <p className="py-8 text-center text-[11.5px] text-[#8a9197] dark:text-[#6e7580]">
                {eventCategoryFilter
                  ? 'В выбранном разделе активных событий нет.'
                  : 'Все события отмечены как выполненные.'}
              </p>
            ) : (
              <div className="max-h-[280px] overflow-y-auto pr-1">
                {/* Overdue events pinned on top with soft red tint and horizontal separator */}
                {overdueEvents.length > 0 && (
                  <div className="pb-2 mb-2 border-b border-rose-200/80 dark:border-rose-900/50 space-y-1">
                    <div className="px-1.5 pb-0.5 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-rose-500/80 dark:text-rose-400/80">
                      Просрочено
                    </div>
                    {overdueEvents.map(renderActiveEventRow)}
                  </div>
                )}

                <div className="divide-y divide-[#f3f3f4] dark:divide-[#22262e]">
                  {regularActiveEvents.map(renderActiveEventRow)}
                </div>
              </div>
            )}
          </div>

          {/* Right: ГОТОВО */}
          <div className="p-4 sm:p-5 min-w-0 flex flex-col">
            <div className="flex items-center justify-between gap-2 pb-2.5 mb-1.5 border-b border-[#f1f2f3] dark:border-[#252a33] shrink-0">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
                <h2 className="text-[11px] font-semibold tracking-[0.09em] uppercase text-[#1f2326] dark:text-[#eef0f3]">
                  ГОТОВО
                </h2>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="flex items-center gap-1" role="group" aria-label="Фильтр готовых по разделам">
                  {EVENT_CATEGORIES.map((cat) => {
                    const isSelected = eventCategoryFilter === cat.id;
                    const isDimmed = eventCategoryFilter !== null && !isSelected;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        title={isSelected ? `Сбросить фильтр: ${cat.label}` : `Только: ${cat.label}`}
                        aria-label={`Фильтр готовых: ${cat.label}`}
                        aria-pressed={isSelected}
                        onClick={() =>
                          setEventCategoryFilter((prev) => (prev === cat.id ? null : cat.id))
                        }
                        className={`h-[12px] w-[18px] rounded-[3px] ${cat.brickClass} transition-opacity cursor-pointer ${
                          isSelected
                            ? 'ring-1 ring-offset-1 ring-[#1f2326] dark:ring-[#eef0f3] dark:ring-offset-[#181b21]'
                            : isDimmed
                              ? 'opacity-25 hover:opacity-65'
                              : 'opacity-85 hover:opacity-100'
                        }`}
                      />
                    );
                  })}
                </div>
                <span className="ml-1.5 text-[11px] text-[#9aa1aa] dark:text-[#6e7580] tabular-nums">
                  {doneEvents.length}
                </span>
              </div>
            </div>

            {doneEvents.length === 0 ? (
              <p className="py-8 text-center text-[11.5px] text-[#8a9197] dark:text-[#6e7580]">
                {eventCategoryFilter
                  ? 'В выбранном разделе готовых событий нет.'
                  : 'Завершённых событий пока нет.'}
              </p>
            ) : (
              <div className="max-h-[280px] overflow-y-auto pr-1 divide-y divide-[#f3f3f4] dark:divide-[#22262e]">
                {doneEvents.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelectedEventId(ev.id)}
                    className="w-full py-1.5 flex items-stretch text-left hover:bg-[#f6f6f6] dark:hover:bg-[#1f232b] px-1.5 rounded-[5px] transition-colors duration-100 cursor-pointer opacity-65 hover:opacity-100"
                  >
                    <div className="w-[152px] sm:w-[166px] shrink-0 pr-2.5 flex items-center gap-2 border-r border-[#ececee] dark:border-[#2a2f39]">
                      <span className="text-[10.5px] text-[#b8bcc2] dark:text-[#555c67] tabular-nums w-[34px] shrink-0">
                        {ev.clockTime}
                      </span>
                      {renderEventCategoryIcon(ev.categoryId)}
                      <span className="text-[11px] text-[#6b7278] dark:text-[#8e96a1] line-through truncate">
                        {ev.category}
                      </span>
                    </div>
                    <div className="flex-1 min-w-0 pl-3 flex items-center justify-between gap-2.5">
                      <span className="text-[11.5px] text-[#6b7278] dark:text-[#8e96a1] line-through truncate">
                        {ev.title}
                      </span>
                      {ev.valueLabel && (
                        <span className="text-[11px] text-[#8a9197] dark:text-[#6e7580] line-through tabular-nums shrink-0">
                          {ev.valueLabel}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Slide-over detail drawer when clicking any event row */}
      {selectedEvent && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-[var(--bg-backdrop)]"
            onClick={() => setSelectedEventId(null)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-full max-w-[420px] h-full bg-white dark:bg-[#181b21] border-l border-[#e3e6ea] dark:border-[#2a2f39] shadow-[var(--shadow-popover)] flex flex-col">
            <div className="px-5 py-4 border-b border-[#eef0f3] dark:border-[#252a33] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    selectedEvent.done
                      ? 'bg-emerald-500'
                      : selectedEvent.overdue
                        ? 'bg-rose-500'
                        : 'bg-sky-500'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-[12px] font-medium text-[#1f2326] dark:text-[#eef0f3] truncate">
                  {selectedEvent.category}
                </span>
                <span className="text-[#8a9197]" aria-hidden="true">·</span>
                <span className="text-[11.5px] text-[#8a9197] dark:text-[#6e7580]">
                  {selectedEvent.done
                    ? 'Готово'
                    : selectedEvent.overdue
                      ? 'Просрочено'
                      : selectedEvent.deferredToTomorrow
                        ? 'Перенесено на завтра'
                        : 'В работе'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEventId(null)}
                aria-label="Закрыть карточку события"
                className="h-7 w-7 rounded-[6px] inline-flex items-center justify-center text-[#6b7278] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] hover:text-[#1f2326] dark:hover:text-[#eef0f3] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
              <div className="space-y-1.5">
                <h3 className="text-[18px] leading-6 font-semibold tracking-[-0.02em] text-[#1f2326] dark:text-[#eef0f3]">
                  {selectedEvent.title}
                </h3>
                {selectedEvent.valueLabel && (
                  <div className="font-display-num text-[22px] font-bold text-[#1f2326] dark:text-[#eef0f3]">
                    {selectedEvent.valueLabel}
                  </div>
                )}
              </div>

              <p className="text-[13px] leading-relaxed text-[#4a4f55] dark:text-[#c5cad2]">
                {selectedEvent.detail}
              </p>

              <div className="divide-y divide-[#eef0f3] dark:divide-[#252a33] border-y border-[#eef0f3] dark:border-[#252a33] text-[12px]">
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#8a9197] dark:text-[#6e7580]">Время</span>
                  <span className="text-[#1f2326] dark:text-[#eef0f3] tabular-nums">
                    {selectedEvent.dateLabel}, {selectedEvent.clockTime}
                  </span>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#8a9197] dark:text-[#6e7580]">Ответственный</span>
                  <span className="text-[#1f2326] dark:text-[#eef0f3]">
                    {selectedEvent.owner}
                  </span>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#8a9197] dark:text-[#6e7580]">Источник данных</span>
                  <span className="text-[#6b7278] dark:text-[#8e96a1]">
                    Демо-заглушка
                  </span>
                </div>
              </div>
            </div>

            <div className="px-5 py-4 border-t border-[#eef0f3] dark:border-[#252a33] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleEventDone(selectedEvent.id)}
                  className="h-9 px-3 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1c1f25] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] text-[12px] font-medium text-[#1f2326] dark:text-[#eef0f3] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  {selectedEvent.done ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      <span>Вернуть</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" strokeWidth={ICON_STROKE} />
                      <span>Готово</span>
                    </>
                  )}
                </button>

                {!selectedEvent.done && !selectedEvent.deferredToTomorrow && (
                  <button
                    type="button"
                    onClick={() => deferEventToTomorrow(selectedEvent.id)}
                    title="Перенести на завтра"
                    className="h-9 px-3 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1c1f25] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] text-[12px] text-[#4a4f55] dark:text-[#c5cad2] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <CornerDownRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    <span>На завтра</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  const target = selectedEvent.targetPath;
                  setSelectedEventId(null);
                  onNavigate(target);
                }}
                className="h-9 px-3.5 rounded-[6px] bg-[#1f2326] dark:bg-[#eef0f3] text-white dark:text-[#121417] hover:bg-[#14171a] dark:hover:bg-white text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <span>{selectedEvent.targetLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Quick-entry modal window for "Упущенный спрос" */}
      {missedDemandOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-[var(--bg-backdrop)]"
            onClick={() => setMissedDemandOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="missed-demand-title"
            className="relative z-10 w-full max-w-[440px] rounded-[12px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#181b21] shadow-[var(--shadow-popover)] overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#eef0f3] dark:border-[#252a33] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <SearchX className="w-4 h-4 text-amber-500 shrink-0" strokeWidth={ICON_STROKE} />
                <h3
                  id="missed-demand-title"
                  className="text-[14px] font-semibold tracking-[-0.01em] text-[#1f2326] dark:text-[#eef0f3] truncate"
                >
                  Упущенный спрос
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setMissedDemandOpen(false)}
                aria-label="Закрыть окно"
                className="h-7 w-7 rounded-[6px] inline-flex items-center justify-center text-[#6b7278] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] hover:text-[#1f2326] dark:hover:text-[#eef0f3] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
              </button>
            </div>

            <form onSubmit={handleSaveMissedDemand} className="p-5 space-y-3.5">
              <label className="block space-y-1">
                <span className="text-[11.5px] font-medium text-[#4a4f55] dark:text-[#c5cad2]">
                  Что искал клиент
                </span>
                <input
                  type="text"
                  required
                  autoFocus
                  value={missedTitle}
                  onChange={(e) => setMissedTitle(e.target.value)}
                  placeholder="Например: пули JSB 6.35 мм или чехол 125 см"
                  className="w-full h-9 px-3 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[12.5px] text-[#1f2326] dark:text-[#eef0f3] placeholder:text-[#9aa1aa]"
                />
              </label>

              <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
                <label className="block space-y-1">
                  <span className="text-[11.5px] font-medium text-[#4a4f55] dark:text-[#c5cad2]">
                    Категория
                  </span>
                  <select
                    value={missedCategory}
                    onChange={(e) => setMissedCategory(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[12.5px] text-[#1f2326] dark:text-[#eef0f3]"
                  >
                    <option>Винтовки PCP</option>
                    <option>Арбалеты</option>
                    <option>Ножи</option>
                    <option>Оптика</option>
                    <option>Аксессуары</option>
                    <option>Другое</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11.5px] font-medium text-[#4a4f55] dark:text-[#c5cad2]">
                    Кол-во
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={missedQty}
                    onChange={(e) => setMissedQty(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[12.5px] text-[#1f2326] dark:text-[#eef0f3] tabular-nums"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11.5px] font-medium text-[#4a4f55] dark:text-[#c5cad2]">
                  Комментарий (необязательно)
                </span>
                <textarea
                  rows={2}
                  value={missedNote}
                  onChange={(e) => setMissedNote(e.target.value)}
                  placeholder="Телефон клиента, пожелание по срокам или бренду"
                  className="w-full px-3 py-2 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[12.5px] text-[#1f2326] dark:text-[#eef0f3] placeholder:text-[#9aa1aa] resize-none"
                />
              </label>

              <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMissedDemandOpen(false);
                    onNavigate('/missed-demand');
                  }}
                  className="h-9 px-3 rounded-[6px] text-[12px] text-[#6b7278] dark:text-[#8e96a1] hover:text-[#1f2326] dark:hover:text-[#eef0f3] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <span>Открыть раздел</span>
                  <ArrowRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMissedDemandOpen(false)}
                    className="h-9 px-3 rounded-[6px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1c1f25] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] text-[12px] text-[#4a4f55] dark:text-[#c5cad2] transition-colors cursor-pointer"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="h-9 px-4 rounded-[6px] bg-[#1f2326] dark:bg-[#eef0f3] text-white dark:text-[#121417] hover:bg-[#14171a] dark:hover:bg-white text-[12px] font-medium transition-colors cursor-pointer"
                  >
                    Зафиксировать
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
