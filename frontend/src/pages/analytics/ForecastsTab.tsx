import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import {
  DEMAND_SEGMENTS,
  FORECAST_ENTITY_LEVELS,
  FORECAST_MODELS,
  OVERRIDABLE_FORECAST_MODELS,
  type AnalyticsForecastsResponse,
  type CatalogCategoryOption,
  type DemandSegment,
  type ForecastEntityLevel,
  type ForecastItemDto,
  type ForecastModel,
  type OverridableForecastModel,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SectionTitle,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  FORECAST_MODEL_SHORT_RU,
  RELIABILITY_LABELS_RU,
  formatDec,
  formatInt,
  formatPct,
  formatQty,
  reliabilityTone,
} from './analyticsFormatters.ts';

type AccuracyMetricKey = 'wape' | 'mase' | 'bias' | 'pinball';

interface ForecastsTabProps {
  categories: CatalogCategoryOption[];
  isOwnerOrAdmin: boolean;
  onOpenProduct: (productId: string) => void;
}

export function ForecastsTab({
  categories,
  isOwnerOrAdmin,
  onOpenProduct,
}: ForecastsTabProps) {
  const [entityLevel, setEntityLevel] = useState<ForecastEntityLevel | ''>('');
  const [horizonMonths, setHorizonMonths] = useState<1 | 2 | 3>(1);
  const [model, setModel] = useState<ForecastModel | ''>('');
  const [demandSegment, setDemandSegment] = useState<DemandSegment | ''>('');
  const [categoryId, setCategoryId] = useState('');
  const [onlyOverridden, setOnlyOverridden] = useState(false);
  const [onlyFallback, setOnlyFallback] = useState(false);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('pointForecastQty');
  const [accuracyMetric, setAccuracyMetric] = useState<AccuracyMetricKey>('wape');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AnalyticsForecastsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Expert override state
  const [overrideTarget, setOverrideTarget] = useState<ForecastItemDto | null>(null);
  const [overrideModel, setOverrideModel] = useState<OverridableForecastModel>('sba');
  const [overrideReason, setOverrideReason] = useState('');
  const [savingOverride, setSavingOverride] = useState(false);
  const [overrideMsg, setOverrideMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getAnalyticsForecasts({
        entityLevel: entityLevel || undefined,
        horizonMonths,
        model: model || undefined,
        demandSegment: demandSegment || undefined,
        categoryId: categoryId || undefined,
        onlyOverridden,
        onlyFallback,
        search: search.trim() || undefined,
        sortBy,
        sortDir: 'desc',
        page,
        pageSize: 30,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить прогнозы спроса');
    } finally {
      setLoading(false);
    }
  }, [
    entityLevel,
    horizonMonths,
    model,
    demandSegment,
    categoryId,
    onlyOverridden,
    onlyFallback,
    search,
    sortBy,
    page,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleApplyOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideTarget) return;
    setSavingOverride(true);
    setOverrideMsg(null);
    try {
      const res = await apiClient.overrideAnalyticsForecastModel({
        entityLevel: overrideTarget.entityLevel,
        entityId: overrideTarget.entityId,
        horizonMonths: overrideTarget.horizonMonths as 1 | 2 | 3,
        model: overrideModel,
        reason: overrideReason.trim(),
      });
      setOverrideMsg(
        `Модель для «${overrideTarget.entityName}» переопределена на ${FORECAST_MODEL_SHORT_RU[res.override.overrideModel]}`,
      );
      setOverrideTarget(null);
      setOverrideReason('');
      await load();
    } catch (err) {
      setOverrideMsg(err instanceof Error ? err.message : 'Ошибка переопределения модели');
    } finally {
      setSavingOverride(false);
    }
  };

  const renderMetricValue = (item: ForecastItemDto) => {
    if (accuracyMetric === 'wape') return formatPct(item.backtestWape, 1);
    if (accuracyMetric === 'mase') return formatDec(item.backtestMase, 2);
    if (accuracyMetric === 'bias') return formatPct(item.backtestBias, 1);
    return formatDec(item.backtestPinball, 3);
  };

  return (
    <div className="space-y-5">
      {data && (
        <SurfaceCard padding="sm" tone="amber">
          <div className="text-[12px] text-[var(--text-secondary)]">
            <StatusText tone="warn">Консультативно (без авто-заказа)</StatusText> · {data.disclaimer}
          </div>
        </SurfaceCard>
      )}

      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Строк прогноза</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.totalForecastRows)}
            </div>
            <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
              Магазин: {formatInt(data.summary.storeRows)} · Категории: {formatInt(data.summary.categoryRows)} · SKU: {formatInt(data.summary.productRows)}
            </div>
          </SurfaceCard>
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">S0 (без стат. прогноза)</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.s0NullForecastCount)}
            </div>
            <div className="mt-1 text-[11px] text-[var(--text-muted)]">
              Строго NULL вместо выдуманного нуля
            </div>
          </SurfaceCard>
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Экспертные override / Fallback</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.overriddenCount)} / {formatInt(data.summary.fallbackTriggeredCount)}
            </div>
            <div className="mt-1 text-[11px] text-[var(--text-muted)]">
              Приоритет эксперта и защита от смещения
            </div>
          </SurfaceCard>
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Метрика точности (без MAPE)</div>
            <div className="mt-2">
              <SegmentedTabs
                size="sm"
                value={accuracyMetric}
                onChange={setAccuracyMetric}
                options={[
                  { id: 'wape', label: 'WAPE' },
                  { id: 'mase', label: 'MASE' },
                  { id: 'bias', label: 'Bias' },
                  { id: 'pinball', label: 'Pinball' },
                ]}
              />
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* Filters */}
      <SurfaceCard padding="sm" variant="subtle">
        <div className="grid grid-cols-1 md:grid-cols-4 lg:grid-cols-7 gap-3 items-end">
          <FieldInput
            label="Поиск"
            size="sm"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="SKU, категория..."
          />
          <FieldSelect
            label="Уровень"
            size="sm"
            value={entityLevel}
            onChange={(e) => {
              setEntityLevel(e.target.value as ForecastEntityLevel | '');
              setPage(1);
            }}
          >
            <option value="">Все уровни</option>
            {FORECAST_ENTITY_LEVELS.map((lvl) => (
              <option key={lvl} value={lvl}>
                {lvl === 'store' ? 'Магазин' : lvl === 'category' ? 'Категория' : 'Товар (SKU)'}
              </option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Горизонт"
            size="sm"
            value={String(horizonMonths)}
            onChange={(e) => {
              setHorizonMonths(Number(e.target.value) as 1 | 2 | 3);
              setPage(1);
            }}
          >
            <option value="1">1 месяц</option>
            <option value="2">2 месяца</option>
            <option value="3">3 месяца</option>
          </FieldSelect>
          <FieldSelect
            label="Модель"
            size="sm"
            value={model}
            onChange={(e) => {
              setModel(e.target.value as ForecastModel | '');
              setPage(1);
            }}
          >
            <option value="">Все модели</option>
            {FORECAST_MODELS.map((m) => (
              <option key={m} value={m}>{FORECAST_MODEL_SHORT_RU[m]}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Сегмент"
            size="sm"
            value={demandSegment}
            onChange={(e) => {
              setDemandSegment(e.target.value as DemandSegment | '');
              setPage(1);
            }}
          >
            <option value="">Все сегменты</option>
            {DEMAND_SEGMENTS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Категория"
            size="sm"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Все категории</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </FieldSelect>
          <FieldSelect size="sm" label="Сортировка" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            <option value="pointForecastQty">Прогноз шт.</option>
            <option value="backtestWape">WAPE</option>
            <option value="backtestMase">MASE</option>
            <option value="recommendedReorderQty">К заказу</option>
          </FieldSelect>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-[12px] text-[var(--text-secondary)]">
          <div className="flex items-center gap-4">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyOverridden}
                onChange={(e) => {
                  setOnlyOverridden(e.target.checked);
                  setPage(1);
                }}
              />
              Только экспертные override
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyFallback}
                onChange={(e) => {
                  setOnlyFallback(e.target.checked);
                  setPage(1);
                }}
              />
              Только сработавший fallback
            </label>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>
      </SurfaceCard>

      {overrideMsg && (
        <SurfaceCard padding="sm">
          <span className="text-[12px] text-[var(--text-secondary)]">{overrideMsg}</span>
        </SurfaceCard>
      )}

      {overrideTarget && isOwnerOrAdmin && (
        <SurfaceCard>
          <SectionTitle
            title={`Переопределить модель для «${overrideTarget.entityName}» (${overrideTarget.horizonMonths} мес.)`}
            action={
              <Button size="sm" variant="ghost" onClick={() => setOverrideTarget(null)}>
                Отмена
              </Button>
            }
          />
          <form onSubmit={handleApplyOverride} className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <FieldSelect
              label="Выбранная модель"
              size="sm"
              value={overrideModel}
              onChange={(e) => setOverrideModel(e.target.value as OverridableForecastModel)}
            >
              {OVERRIDABLE_FORECAST_MODELS.map((m) => (
                <option key={m} value={m}>{FORECAST_MODEL_SHORT_RU[m]}</option>
              ))}
            </FieldSelect>
            <FieldInput
              label="Причина переопределения (обязательно)"
              size="sm"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Напр.: учёт предзаказов или сезонного сдвига"
              required
              minLength={3}
            />
            <Button type="submit" size="sm" variant="primary" disabled={savingOverride}>
              {savingOverride ? 'Сохраняем...' : 'Применить override'}
            </Button>
          </form>
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      <section className="space-y-2.5">
        <SectionTitle
          title="Прогнозы и сравнение моделей"
          meta={
            data
              ? `Всего: ${formatInt(data.pagination.total)} · Стр. ${data.pagination.page} из ${data.pagination.totalPages}`
              : undefined
          }
        />
        <DataTable
            headers={
              <>
                <TableHeadCell>Сущность / Уровень</TableHeadCell>
                <TableHeadCell>Сегм.</TableHeadCell>
                <TableHeadCell>Модель</TableHeadCell>
                <TableHeadCell align="right">Прогноз шт.</TableHeadCell>
                <TableHeadCell align="right">Naive</TableHeadCell>
                <TableHeadCell align="right">q80 / q90 / q95</TableHeadCell>
                <TableHeadCell align="right">{accuracyMetric.toUpperCase()}</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell>Действия</TableHeadCell>
              </>
            }
          >
            {!data || data.items.length === 0 ? (
              <TableEmptyRow colSpan={9}>Нет прогнозов по выбранным фильтрам</TableEmptyRow>
            ) : (
              data.items.map((item) => {
                const isExpanded = expandedId === item.id;
                return (
                  <React.Fragment key={item.id}>
                    <TableRow>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : item.id)}
                            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                            title="Сравнить альтернативные модели"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            )}
                          </button>
                          <div>
                            {item.entityLevel === 'product' ? (
                              <button
                                type="button"
                                onClick={() => onOpenProduct(item.entityId)}
                                className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[195px] truncate block"
                                title={item.entityName}
                              >
                                {item.entityName}
                              </button>
                            ) : (
                              <span className="font-medium text-[var(--text-primary)]">{item.entityName}</span>
                            )}
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {item.entityLevel === 'store'
                                ? 'Магазин'
                                : item.entityLevel === 'category'
                                  ? 'Категория'
                                  : item.categoryName ?? 'SKU'}{' '}
                              · h={item.horizonMonths}м
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell tone="secondary">{item.demandSegment ?? '—'}</TableCell>
                      <TableCell>
                        <span>{item.modelUsed ? FORECAST_MODEL_SHORT_RU[item.modelUsed] : 'н/д'}</span>
                        {item.modelOverriddenByExpert && (
                          <div className="text-[11px] text-[var(--status-warn)]">эксперт</div>
                        )}
                        {item.fallbackTriggered && (
                          <div className="text-[11px] text-[var(--text-muted)]">fallback</div>
                        )}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>{formatQty(item.pointForecastQty)}</TableCell>
                      <TableCell align="right" tabular tone="secondary">{formatQty(item.baselineForecastQty)}</TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {formatQty(item.q80Qty)} / {formatQty(item.q90Qty)} / {formatQty(item.q95Qty)}
                      </TableCell>
                      <TableCell align="right" tabular>{renderMetricValue(item)}</TableCell>
                      <TableCell>
                        <StatusText tone={reliabilityTone(item.reliabilityStatus)}>
                          {RELIABILITY_LABELS_RU[item.reliabilityStatus]}
                        </StatusText>
                      </TableCell>
                      <TableCell>
                        {isOwnerOrAdmin ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setOverrideTarget(item);
                              const curr = item.modelUsed;
                              if (
                                curr &&
                                OVERRIDABLE_FORECAST_MODELS.includes(curr as OverridableForecastModel)
                              ) {
                                setOverrideModel(curr as OverridableForecastModel);
                              }
                            }}
                          >
                            Модель
                          </Button>
                        ) : (
                          <span className="text-[11px] text-[var(--text-muted)]">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                    {isExpanded && (
                      <tr>
                        <td colSpan={9} className="bg-[var(--bg-subtle)] p-3">
                          <div className="text-[12px] font-medium mb-2 text-[var(--text-primary)]">
                            Сравнение альтернативных моделей для «{item.entityName}»
                          </div>
                          {item.alternatives.length === 0 ? (
                            <div className="text-[12px] text-[var(--text-muted)]">Нет альтернативных моделей.</div>
                          ) : (
                            <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--divider)] bg-[var(--bg-elevated)]">
                              <table className="erp-table w-full text-left text-[12px] border-collapse">
                                <thead>
                                  <tr className="bg-[var(--table-header-bg)] border-b border-[var(--border-subtle)] text-[var(--text-secondary)]">
                                    <th className="py-1.5 pr-3 font-medium">Модель</th>
                                    <th className="py-1.5 px-2 font-medium">Допуск</th>
                                    <th className="py-1.5 px-2 text-right font-medium">Прогноз</th>
                                    <th className="py-1.5 px-2 text-right font-medium">q80 / q90 / q95</th>
                                    <th className="py-1.5 px-2 text-right font-medium">WAPE %</th>
                                    <th className="py-1.5 px-2 text-right font-medium">MASE</th>
                                    <th className="py-1.5 px-2 text-right font-medium">Bias %</th>
                                    <th className="py-1.5 pl-2 text-right font-medium">Pinball q90</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[var(--divider)] tabular-nums">
                                  {item.alternatives.map((alt) => (
                                    <tr key={alt.model}>
                                      <td className="py-1 pr-3 font-medium">
                                        {alt.labelRu}
                                        {alt.isRecommended ? ' (рек.)' : ''}
                                      </td>
                                      <td className="py-1 px-2 text-[var(--text-secondary)]">
                                        {alt.eligible ? 'Да' : alt.eligibilityNote ?? 'Нет'}
                                      </td>
                                      <td className="py-1 px-2 text-right">{formatQty(alt.pointForecastQty)}</td>
                                      <td className="py-1 px-2 text-right">
                                        {formatQty(alt.q80Qty)} / {formatQty(alt.q90Qty)} / {formatQty(alt.q95Qty)}
                                      </td>
                                      <td className="py-1 px-2 text-right">{formatPct(alt.backtestWape, 1)}</td>
                                      <td className="py-1 px-2 text-right">{formatDec(alt.backtestMase, 2)}</td>
                                      <td className="py-1 px-2 text-right">{formatPct(alt.backtestBias, 1)}</td>
                                      <td className="py-1 pl-2 text-right">{formatDec(alt.backtestPinballQ90, 3)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
        </DataTable>

        {data && data.pagination.totalPages > 1 && (
          <div className="pt-1 flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span className="tabular-nums">
              Страница {data.pagination.page} из {data.pagination.totalPages}
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Назад
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Далее
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
