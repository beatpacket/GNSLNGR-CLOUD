import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import type {
  DashboardEventDto,
  DashboardKpiFinanceDto,
  DashboardKpiSuppliesDto,
} from '../../../../shared/dashboard.ts';
import type {
  AnalyticsAssortmentResponse,
  AnalyticsForecastsResponse,
  AnalyticsInventoryHealthResponse,
  AnalyticsRecommendationsResponse,
  UnmetDemandSummaryResponse,
} from '../../../../shared/index.ts';
import { ICON_STROKE } from '../ui/Primitives.tsx';

const INT_RU = new Intl.NumberFormat('ru-RU');

function num(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function fmtPlain(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(n)) return '—';
  return INT_RU.format(Math.round(n));
}

function fmtMoney(value: number | string | null | undefined): string {
  const p = fmtPlain(value);
  return p === '—' ? '—' : `${p} ₽`;
}

function fmtCompactRub(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace('.', ',')} млн ₽`;
  if (abs >= 10_000) return `${Math.round(value / 1_000)} тыс. ₽`;
  return `${INT_RU.format(Math.round(value))} ₽`;
}

export interface ControlAnalyticsWidgetsProps {
  visibility: {
    overdue: boolean;
    replenishment: boolean;
    stockRisk: boolean;
    missedDemand: boolean;
    financeDebts: boolean;
    discrepanciesKkt: boolean;
    abcFocus: boolean;
    forecastMonth: boolean;
    deadStock: boolean;
  };
  costVisible: boolean;
  allEvents: DashboardEventDto[];
  suppliesKpi: DashboardKpiSuppliesDto | null;
  financeKpi: DashboardKpiFinanceDto | null;
  recsSummary: AnalyticsRecommendationsResponse | null;
  healthSummary: AnalyticsInventoryHealthResponse | null;
  missedSummary: UnmetDemandSummaryResponse | null;
  assortmentSummary: AnalyticsAssortmentResponse | null;
  forecastSummary: AnalyticsForecastsResponse | null;
  onNavigate: (path: string) => void;
}

interface WidgetCardDef {
  id: string;
  title: string;
  accentDot: string;
  value: string;
  unit?: string;
  valueTone?: 'default' | 'danger' | 'warn' | 'good';
  subtitle: string;
  path: string;
  actionLabel: string;
  hintWhat: string;
  hintSource: string;
  hintAction: string;
  visual?: React.ReactNode;
  footerItems: Array<{ label: string; value: string; tone?: 'default' | 'danger' | 'warn' | 'good' }>;
}

export function ControlAnalyticsWidgets({
  visibility,
  costVisible,
  allEvents,
  suppliesKpi,
  financeKpi,
  recsSummary,
  healthSummary,
  missedSummary,
  assortmentSummary,
  forecastSummary,
  onNavigate,
}: ControlAnalyticsWidgetsProps) {
  const [openHintId, setOpenHintId] = useState<string | null>(null);
  const gridRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!openHintId) return;
    const onOutside = (e: MouseEvent) => {
      if (gridRef.current && !gridRef.current.contains(e.target as Node)) {
        setOpenHintId(null);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenHintId(null);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [openHintId]);

  const cards: WidgetCardDef[] = [];

  // 1. Контроль и просрочки
  if (visibility.overdue) {
    const overdueCnt = allEvents.filter((e) => !e.completed && e.overdue).length;
    const invIssues = allEvents.filter((e) => !e.completed && e.categoryId === 'inventory').length;
    const posIssues = allEvents.filter((e) => !e.completed && e.categoryId === 'pos').length;
    const finOverdue = financeKpi?.overdueCount ?? 0;
    const totalActive = allEvents.filter((e) => !e.completed).length;

    cards.push({
      id: 'control_overdue',
      title: 'Контроль и просрочки',
      accentDot: overdueCnt > 0 ? 'bg-rose-500' : 'bg-emerald-500',
      value: fmtPlain(overdueCnt),
      unit: overdueCnt === 0 ? 'всё в срок' : 'просрочено',
      valueTone: overdueCnt > 0 ? 'danger' : 'good',
      subtitle: `Всего активных дел в системе: ${fmtPlain(totalActive)}`,
      path: overdueCnt > 0 ? '/events?bucket=overdue' : '/events',
      actionLabel: 'Открыть события',
      hintWhat: 'Показывает задачи и документы, у которых уже прошёл плановый срок (поставки, оплаты, проверки).',
      hintSource: 'Собирается из просроченных событий всех разделов (склад, касса, закупки и финансы).',
      hintAction: 'Если число больше 0 — нажмите на карточку, чтобы разобрать просроченные позиции или перенести напоминание.',
      footerItems: [
        { label: 'Склад', value: fmtPlain(invIssues), tone: invIssues > 0 ? 'warn' : 'default' },
        { label: 'Касса/ККТ', value: fmtPlain(posIssues), tone: posIssues > 0 ? 'danger' : 'default' },
        { label: 'Долги', value: fmtPlain(finOverdue), tone: finOverdue > 0 ? 'danger' : 'default' },
      ],
    });
  }

  // 2. Пополнение и заказы
  if (visibility.replenishment) {
    const toOrderCount = recsSummary?.summary.totalRecommendations ?? null;
    const openOrders = suppliesKpi?.openOrdersCount ?? 0;
    const partialOrders = suppliesKpi?.partialOrdersCount ?? 0;
    const inTransitCount = openOrders + partialOrders;
    const inTransitSum = suppliesKpi ? num(suppliesKpi.totalRemainingAmount) : 0;

    cards.push({
      id: 'control_replenishment',
      title: 'Пополнение',
      accentDot: toOrderCount && toOrderCount > 0 ? 'bg-sky-500' : 'bg-[#b5bbc3]',
      value: toOrderCount !== null ? fmtPlain(toOrderCount) : '—',
      unit: 'товаров к заказу',
      valueTone: 'default',
      subtitle: inTransitCount > 0 ? `Уже в пути: ${inTransitCount} заказ.` : 'Активных заказов поставщикам нет',
      path: '/analytics?tab=recommendations',
      actionLabel: 'К списку закупки',
      hintWhat: 'Сколько товаров аналитика советует дозаказать, чтобы они не закончились на полке.',
      hintSource: 'Расчёт по скорости продаж, текущему остатку и открытым заказам поставщикам.',
      hintAction: 'Нажмите на карточку, чтобы посмотреть список SKU, рекомендуемое количество и принять решение.',
      footerItems: [
        { label: 'Заказов в пути', value: fmtPlain(inTransitCount) },
        { label: 'Сумма в пути', value: inTransitSum > 0 ? fmtCompactRub(inTransitSum) : '0 ₽' },
      ],
    });
  }

  // 3. Дефицит и здоровье склада
  if (visibility.stockRisk) {
    const byStatus = healthSummary?.summary.byStatus ?? [];
    const deficit = byStatus.find((s) => s.status === 'deficit')?.skuCount ?? 0;
    const low = byStatus.find((s) => s.status === 'low')?.skuCount ?? 0;
    const optimal = byStatus.find((s) => s.status === 'optimal')?.skuCount ?? 0;
    const unknown = byStatus.find((s) => s.status === 'insufficient_data')?.skuCount ?? 0;
    const barTotal = Math.max(deficit + low + optimal + unknown, 1);

    cards.push({
      id: 'control_stock_risk',
      title: 'Дефицит склада',
      accentDot: deficit > 0 ? 'bg-amber-500' : 'bg-emerald-500',
      value: healthSummary ? fmtPlain(deficit) : '—',
      unit: 'SKU в дефиците',
      valueTone: deficit > 0 ? 'warn' : 'good',
      subtitle: `Низкий запас: ${fmtPlain(low)} · В норме: ${fmtPlain(optimal)}`,
      path: '/analytics?tab=inventory-health',
      actionLabel: 'Здоровье склада',
      hintWhat: 'Показывает товары, которые уже заканчиваются или могут скоро уйти в ноль, и общую картину по складу.',
      hintSource: 'Раздел аналитики «Запасы»: сравнивает текущий остаток с реальной скоростью продаж.',
      hintAction: 'Следите за красной и жёлтой частями полоски: сначала пополняйте товары в дефиците.',
      visual: healthSummary ? (
        <div className="w-full h-2 rounded-full bg-[#eef0f3] dark:bg-[#252a33] overflow-hidden flex gap-[1px]" aria-hidden="true">
          {deficit > 0 && (
            <div className="h-full bg-rose-500" style={{ width: `${Math.max(4, (deficit / barTotal) * 100)}%` }} />
          )}
          {low > 0 && (
            <div className="h-full bg-amber-400" style={{ width: `${Math.max(4, (low / barTotal) * 100)}%` }} />
          )}
          {optimal > 0 && (
            <div className="h-full bg-emerald-500" style={{ width: `${Math.max(4, (optimal / barTotal) * 100)}%` }} />
          )}
          {unknown > 0 && (
            <div className="h-full bg-[#cbd0d8] dark:bg-[#49505c]" style={{ width: `${Math.max(3, (unknown / barTotal) * 100)}%` }} />
          )}
        </div>
      ) : null,
      footerItems: [
        { label: 'В норме', value: fmtPlain(optimal), tone: 'good' },
        { label: 'Низкий', value: fmtPlain(low), tone: low > 0 ? 'warn' : 'default' },
        { label: 'Неизв.', value: fmtPlain(unknown) },
      ],
    });
  }

  // 4. Финансовые долги (AR/AP)
  if (visibility.financeDebts && financeKpi) {
    const ar = num(financeKpi.receivablesTotal);
    const ap = num(financeKpi.payablesTotal);
    const overdueAr = num(financeKpi.overdueReceivablesTotal);
    const overdueAp = num(financeKpi.overduePayablesTotal);
    const totalDebt = Math.max(ar + ap, 1);
    const netBalance = ar - ap;

    cards.push({
      id: 'control_finance_debts',
      title: 'Финансовые долги',
      accentDot: financeKpi.overdueCount > 0 ? 'bg-rose-500' : 'bg-violet-500',
      value: fmtPlain(Math.abs(netBalance)),
      unit: netBalance >= 0 ? '₽ в вашу пользу' : '₽ должны мы',
      valueTone: netBalance >= 0 ? 'default' : 'warn',
      subtitle:
        financeKpi.overdueCount > 0
          ? `Просрочено обязательств: ${financeKpi.overdueCount}`
          : `Открытых расчётов: ${financeKpi.openObligationsCount}`,
      path: '/finance',
      actionLabel: 'Открыть финансы',
      hintWhat: 'Показывает разницу между тем, сколько денег должны магазину (покупатели/поставщики) и сколько должен магазин.',
      hintSource: 'Все неоплаченные и частично оплаченные обязательства в разделе «Финансы».',
      hintAction: 'Если есть просрочка — перейдите в «Финансы», чтобы напомнить о долге или закрыть оплату поставщику.',
      visual:
        ar > 0 || ap > 0 ? (
          <div className="space-y-1">
            <div className="w-full h-2 rounded-full bg-[#eef0f3] dark:bg-[#252a33] overflow-hidden flex gap-[1px]" aria-hidden="true">
              {ar > 0 && (
                <div className="h-full bg-emerald-500" style={{ width: `${(ar / totalDebt) * 100}%` }} />
              )}
              {ap > 0 && (
                <div className="h-full bg-rose-400" style={{ width: `${(ap / totalDebt) * 100}%` }} />
              )}
            </div>
            <div className="flex justify-between text-[10px] text-[#8a9197] tabular-nums">
              <span>нам: {fmtCompactRub(ar)}</span>
              <span>мы: {fmtCompactRub(ap)}</span>
            </div>
          </div>
        ) : null,
      footerItems: [
        { label: 'Просроч. нам', value: fmtCompactRub(overdueAr), tone: overdueAr > 0 ? 'warn' : 'default' },
        { label: 'Просроч. мы', value: fmtCompactRub(overdueAp), tone: overdueAp > 0 ? 'danger' : 'default' },
      ],
    });
  }

  // 5. Несхождения и касса
  if (visibility.discrepanciesKkt) {
    const discCount = allEvents.filter(
      (e) =>
        !e.completed &&
        (e.source === 'inventory_discrepancies' || e.source === 'inventory_negative_stock_queue'),
    ).length;
    const kktErrors = allEvents.filter(
      (e) => !e.completed && (e.source === 'fiscal_attempts' || e.source === 'cash_shifts'),
    ).length;
    const totalIssues = discCount + kktErrors;

    cards.push({
      id: 'control_discrepancies_kkt',
      title: 'Несхождения и касса',
      accentDot: totalIssues > 0 ? 'bg-orange-500' : 'bg-emerald-500',
      value: fmtPlain(totalIssues),
      unit: totalIssues === 0 ? 'расхождений нет' : 'требуют внимания',
      valueTone: totalIssues > 0 ? 'warn' : 'good',
      subtitle:
        totalIssues === 0
          ? 'Остатки и кассовые чеки сходятся'
          : `Склад: ${discCount} · Касса/ККТ: ${kktErrors}`,
      path: discCount > 0 ? '/inventory' : kktErrors > 0 ? '/pos/fiscal' : '/events',
      actionLabel: discCount > 0 ? 'Сверить склад' : 'Проверить кассу',
      hintWhat: 'Сигнализирует о минусах и нестыковках на складе (учёт ≠ факт) и проблемах с пробитием или отправкой чеков ККТ.',
      hintSource: 'Очередь расхождений склада, минусовые остатки и журнал фискальных попыток кассы.',
      hintAction: 'Проверьте позиции в списке, чтобы вовремя провести корректировку или повторно сверить чек.',
      footerItems: [
        { label: 'Расхождений склада', value: fmtPlain(discCount), tone: discCount > 0 ? 'warn' : 'default' },
        { label: 'Ошибок ККТ/смен', value: fmtPlain(kktErrors), tone: kktErrors > 0 ? 'danger' : 'default' },
      ],
    });
  }

  // 6. Упущенный спрос
  if (visibility.missedDemand) {
    const totalReq = missedSummary?.summary.unmetRequestsCount.total ?? null;
    const lostRev = missedSummary?.summary.estimatedLostRevenue.amountRub ?? null;

    cards.push({
      id: 'control_missed_demand',
      title: 'Упущенный спрос',
      accentDot: totalReq && totalReq > 0 ? 'bg-amber-500' : 'bg-[#b5bbc3]',
      value: lostRev !== null ? fmtPlain(lostRev) : '—',
      unit: '₽ возможных потерь',
      valueTone: 'default',
      subtitle:
        totalReq !== null ? `Зафиксировано отказов: ${fmtPlain(totalReq)}` : 'Пока нет записей отказов',
      path: '/analytics?tab=missed-demand',
      actionLabel: 'Посмотреть отказы',
      hintWhat: 'Сколько денег магазин мог заработать, если бы нужные товары были в наличии, когда их спрашивали покупатели.',
      hintSource: 'Записи, которые продавцы вносят через кнопку «Упущенный спрос» на главной или в кассе.',
      hintAction: 'Частые отказы по одному товару — прямой сигнал добавить его в ближайшую закупку.',
      footerItems: [
        { label: 'Записей отказов', value: totalReq !== null ? fmtPlain(totalReq) : '—' },
        { label: 'Оценка потерь', value: lostRev !== null ? fmtMoney(lostRev) : '—' },
      ],
    });
  }

  // 7. ABC-фокус (товары A/B/C)
  if (visibility.abcFocus) {
    const abc = assortmentSummary?.summary.abcCounts;
    const aCount = abc?.A ?? 0;
    const bCount = abc?.B ?? 0;
    const cCount = abc?.C ?? 0;
    const totalAbc = Math.max(aCount + bCount + cCount, 1);
    const cSharePct = assortmentSummary?.summary.longTailContribution.abcCSharePct ?? null;
    const aRevNum = assortmentSummary
      ? assortmentSummary.summary.matrixAbcXyz
          .filter((m) => m.abc === 'A')
          .reduce((acc, m) => acc + num(m.netRevenue), 0)
      : 0;
    const eligRevNum = assortmentSummary ? num(assortmentSummary.summary.eligibleNetRevenue) : 0;
    const aSharePct = eligRevNum > 0 ? Math.round((aRevNum / eligRevNum) * 100) : null;

    cards.push({
      id: 'control_abc_focus',
      title: 'ABC-фокус (хиты)',
      accentDot: 'bg-indigo-500',
      value: assortmentSummary ? fmtPlain(aCount) : '—',
      unit: 'товаров класса A',
      valueTone: 'default',
      subtitle:
        aSharePct !== null
          ? `Дают ~${aSharePct}% всей выручки магазина`
          : 'Главные товары, которые кормят бизнес',
      path: '/analytics?tab=assortment',
      actionLabel: 'Открыть ABC/XYZ',
      hintWhat: 'Делит весь ассортимент на 3 группы: A — главные хиты (~80% выручки), B — середняки (~15%), C — редкий хвост (~5%).',
      hintSource: 'Аналитика продаж за расчётное окно (раздел «ABC/XYZ»).',
      hintAction: 'Товары группы A нельзя допускать до пустой полки — контролируйте их остаток в первую очередь.',
      visual: assortmentSummary ? (
        <div className="space-y-1">
          <div className="w-full h-2 rounded-full bg-[#eef0f3] dark:bg-[#252a33] overflow-hidden flex gap-[1px]" aria-hidden="true">
            {aCount > 0 && (
              <div className="h-full bg-indigo-500" style={{ width: `${Math.max(4, (aCount / totalAbc) * 100)}%` }} />
            )}
            {bCount > 0 && (
              <div className="h-full bg-sky-400" style={{ width: `${Math.max(4, (bCount / totalAbc) * 100)}%` }} />
            )}
            {cCount > 0 && (
              <div className="h-full bg-[#cbd0d8] dark:bg-[#49505c]" style={{ width: `${Math.max(4, (cCount / totalAbc) * 100)}%` }} />
            )}
          </div>
          <div className="flex justify-between text-[10px] text-[#8a9197] tabular-nums">
            <span>A: {aCount}</span>
            <span>B: {bCount}</span>
            <span>C: {cCount}</span>
          </div>
        </div>
      ) : null,
      footerItems: [
        { label: 'Вклад A', value: aSharePct !== null ? `${aSharePct}%` : '—' },
        { label: 'Доля C (хвост)', value: cSharePct !== null ? `${Math.round(num(cSharePct))}%` : '—' },
      ],
    });
  }

  // 8. Прогноз на месяц
  if (visibility.forecastMonth) {
    const storeRow = forecastSummary?.items[0] ?? null;
    const forecastQty = storeRow?.pointForecastQty ?? null;
    const wapeNum = storeRow?.backtestWape !== null && storeRow?.backtestWape !== undefined ? num(storeRow.backtestWape) : null;
    const accuracyPct = wapeNum !== null ? Math.max(0, Math.round(100 - wapeNum)) : null;
    const upperQty = storeRow?.q80Qty ?? storeRow?.q90Qty ?? null;

    cards.push({
      id: 'control_forecast_month',
      title: 'Прогноз на месяц',
      accentDot: 'bg-cyan-500',
      value: forecastQty !== null ? fmtPlain(forecastQty) : '—',
      unit: 'шт. ожидается',
      valueTone: 'default',
      subtitle:
        accuracyPct !== null
          ? `Точность по истории: ~${accuracyPct}%`
          : 'Прогноз общего объёма продаж магазина',
      path: '/analytics?tab=forecasts',
      actionLabel: 'Смотреть прогноз',
      hintWhat: 'Сколько всего единиц товара магазин предположительно продаст в ближайший месяц, опираясь на прошлые продажи.',
      hintSource: 'Математическая модель прогноза с проверкой на прошлых месяцах (вкладка «Прогнозы»).',
      hintAction: 'Используйте как ориентир для бюджета закупок и оценки, идёт ли магазин выше или ниже обычного темпа.',
      footerItems: [
        { label: 'С запасом (q80)', value: upperQty !== null ? `${fmtPlain(upperQty)} шт.` : '—' },
        { label: 'История', value: storeRow ? `${storeRow.historyMonthsUsed} мес.` : '—' },
      ],
    });
  }

  // 9. Неликвид и замороженные деньги
  if (visibility.deadStock) {
    const byStatus = healthSummary?.summary.byStatus ?? [];
    const deadRow = byStatus.find((s) => s.status === 'dead_stock');
    const slowRow = byStatus.find((s) => s.status === 'slow_moving');
    const excessRow = byStatus.find((s) => s.status === 'excess');

    const usePurchase =
      costVisible &&
      ((deadRow?.stockValuePurchase !== null && deadRow?.stockValuePurchase !== undefined) ||
        (slowRow?.stockValuePurchase !== null && slowRow?.stockValuePurchase !== undefined));

    const deadVal = usePurchase ? num(deadRow?.stockValuePurchase) : num(deadRow?.stockValueRetail);
    const slowVal = usePurchase ? num(slowRow?.stockValuePurchase) : num(slowRow?.stockValueRetail);
    const frozenTotal = deadVal + slowVal;
    const frozenSkuCount = (deadRow?.skuCount ?? 0) + (slowRow?.skuCount ?? 0);
    const splitBase = Math.max(deadVal + slowVal, 1);

    cards.push({
      id: 'control_dead_stock',
      title: 'Неликвид и заморожено',
      accentDot: frozenTotal > 0 ? 'bg-rose-400' : 'bg-emerald-500',
      value: healthSummary ? fmtPlain(frozenTotal) : '—',
      unit: usePurchase ? '₽ в закупке' : '₽ в рознице',
      valueTone: deadVal > 0 ? 'warn' : 'default',
      subtitle: `${fmtPlain(frozenSkuCount)} SKU продаются медленно или лежат без движения`,
      path: '/analytics?tab=inventory-health',
      actionLabel: 'Разобрать остатки',
      hintWhat: 'Сколько денег сейчас «лежит на полке» в товарах, которые почти не продаются (медленные и потенциальный неликвид).',
      hintSource: `Статусы «Неликвид» и «Медленно оборачиваемый» из вкладки «Запасы» (${usePurchase ? 'оценка по закупке' : 'оценка по розничной цене'}).`,
      hintAction: 'Эти товары — первые кандидаты на распродажу, скидку или акцию, чтобы вернуть живые деньги в оборот.',
      visual:
        healthSummary && frozenTotal > 0 ? (
          <div className="space-y-1">
            <div className="w-full h-2 rounded-full bg-[#eef0f3] dark:bg-[#252a33] overflow-hidden flex gap-[1px]" aria-hidden="true">
              {deadVal > 0 && (
                <div className="h-full bg-rose-500" style={{ width: `${Math.max(4, (deadVal / splitBase) * 100)}%` }} />
              )}
              {slowVal > 0 && (
                <div className="h-full bg-amber-400" style={{ width: `${Math.max(4, (slowVal / splitBase) * 100)}%` }} />
              )}
            </div>
            <div className="flex justify-between text-[10px] text-[#8a9197] tabular-nums">
              <span>неликвид: {fmtCompactRub(deadVal)}</span>
              <span>медлен.: {fmtCompactRub(slowVal)}</span>
            </div>
          </div>
        ) : null,
      footerItems: [
        { label: 'Неликвид', value: `${fmtPlain(deadRow?.skuCount ?? 0)} SKU`, tone: (deadRow?.skuCount ?? 0) > 0 ? 'danger' : 'default' },
        { label: 'Медленные', value: `${fmtPlain(slowRow?.skuCount ?? 0)} SKU` },
        { label: 'Избыток', value: `${fmtPlain(excessRow?.skuCount ?? 0)} SKU` },
      ],
    });
  }

  if (cards.length === 0) return null;

  const valueToneClass = (tone?: WidgetCardDef['valueTone']) => {
    switch (tone) {
      case 'danger':
        return 'text-rose-600 dark:text-rose-400';
      case 'warn':
        return 'text-amber-600 dark:text-amber-400';
      case 'good':
        return 'text-emerald-600 dark:text-emerald-400';
      default:
        return 'text-[#15171a] dark:text-[#f2f4f7]';
    }
  };

  return (
    <section
      ref={gridRef}
      aria-label="Контроль и аналитика"
      className={`grid grid-cols-1 gap-3 ${
        cards.length === 1
          ? 'sm:grid-cols-1'
          : cards.length === 2
            ? 'sm:grid-cols-2'
            : cards.length === 4
              ? 'sm:grid-cols-2 xl:grid-cols-4'
              : 'sm:grid-cols-2 lg:grid-cols-3'
      }`}
    >
      {cards.map((card) => {
        const isHintOpen = openHintId === card.id;
        return (
          <div
            key={card.id}
            role="button"
            tabIndex={0}
            onClick={() => onNavigate(card.path)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onNavigate(card.path);
              }
            }}
            className={`relative rounded-[12px] bg-white dark:bg-[#181b21] border border-[#eceef0] dark:border-[#22262e] hover:border-[#cdd2da] dark:hover:border-[#363d49] p-4 text-left transition-colors cursor-pointer flex flex-col gap-3 min-w-0 group ${
              isHintOpen ? 'z-30' : 'z-0'
            }`}
          >
            {/* Header row with circular hint button */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full shrink-0 ${card.accentDot}`} aria-hidden="true" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#555b62] dark:text-[#a2aab5] truncate">
                  {card.title}
                </span>
              </div>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenHintId((prev) => (prev === card.id ? null : card.id));
                }}
                aria-label={`Подсказка: ${card.title}`}
                aria-expanded={isHintOpen}
                title="Пояснение показателя"
                className={`w-[22px] h-[22px] rounded-full border inline-flex items-center justify-center text-[11px] font-semibold leading-none transition-colors cursor-pointer shrink-0 ${
                  isHintOpen
                    ? 'border-[#17191d] bg-[#17191d] text-white dark:border-[#eef0f3] dark:bg-[#eef0f3] dark:text-[#15171a]'
                    : 'border-[#d6dae0] dark:border-[#343a46] bg-[#fafbfc] dark:bg-[#1f232b] text-[#6b7278] dark:text-[#8e96a1] hover:border-[#17191d] hover:text-[#17191d] dark:hover:border-[#eef0f3] dark:hover:text-[#eef0f3]'
                }`}
              >
                ?
              </button>
            </div>

            {/* Hint Popover */}
            {isHintOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-11 right-3 left-3 sm:left-auto sm:w-[276px] z-40 rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#1a1d22] shadow-[var(--shadow-popover)] p-3 text-left space-y-2"
              >
                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#eef0f3] dark:border-[#252a33]">
                  <span className="text-[11.5px] font-semibold text-[#15171a] dark:text-[#f2f4f7]">
                    {card.title}
                  </span>
                  <button
                    type="button"
                    onClick={() => setOpenHintId(null)}
                    aria-label="Закрыть подсказку"
                    className="text-[#9aa1aa] hover:text-[#15171a] dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </button>
                </div>
                <div className="space-y-1.5 text-[11.5px] leading-[1.45] text-[#4a4f55] dark:text-[#c5cad2]">
                  <p>
                    <span className="font-medium text-[#15171a] dark:text-[#eef0f3]">Что это: </span>
                    {card.hintWhat}
                  </p>
                  <p>
                    <span className="font-medium text-[#15171a] dark:text-[#eef0f3]">Откуда данные: </span>
                    {card.hintSource}
                  </p>
                  <p>
                    <span className="font-medium text-[#15171a] dark:text-[#eef0f3]">Что делать: </span>
                    {card.hintAction}
                  </p>
                </div>
              </div>
            )}

            {/* Main metric */}
            <div className="space-y-1">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span
                  className={`font-display-num text-[26px] leading-none font-bold tracking-[-0.03em] tabular-nums ${valueToneClass(card.valueTone)}`}
                >
                  {card.value}
                </span>
                {card.unit && (
                  <span className="text-[12px] text-[#7c828a] dark:text-[#868e99]">
                    {card.unit}
                  </span>
                )}
              </div>
              <div className="text-[11.5px] text-[#6b7278] dark:text-[#8e96a1] leading-snug">
                {card.subtitle}
              </div>
            </div>

            {/* Optional mini visual bar */}
            {card.visual && <div className="pt-0.5">{card.visual}</div>}

            {/* Footer metrics + action link */}
            <div className="mt-auto pt-2.5 border-t border-[#f2f3f5] dark:border-[#232730] flex items-center justify-between gap-2">
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[#6b7278] dark:text-[#8e96a1] tabular-nums min-w-0">
                {card.footerItems.map((item) => (
                  <span key={item.label} className="whitespace-nowrap">
                    {item.label}:{' '}
                    <strong className={`font-semibold ${valueToneClass(item.tone)}`}>
                      {item.value}
                    </strong>
                  </span>
                ))}
              </div>
              <span
                title={card.actionLabel}
                className="text-[#9aa1aa] group-hover:text-[#15171a] dark:group-hover:text-white transition-colors shrink-0"
              >
                <ArrowRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </span>
            </div>
          </div>
        );
      })}
    </section>
  );
}
