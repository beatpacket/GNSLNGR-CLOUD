import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import {
  EXPERT_DECISIONS,
  FEEDBACK_REASON_CODES,
  LEAD_TIME_SCENARIOS,
  RECOMMENDATION_TYPES,
  RECOMMENDATION_TYPE_LABELS_RU,
  STOCK_HEALTH_LABELS_RU,
  STOCK_HEALTH_STATUSES,
  type AnalyticsRecommendationsResponse,
  type CatalogCategoryOption,
  type ExpertDecision,
  type FeedbackReasonCode,
  type LeadTimeScenarioDays,
  type RecommendationFeedbackDto,
  type RecommendationItemDto,
  type RecommendationType,
  type StockHealthStatus,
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
  type AnalyticsTabId,
  EXPERT_DECISION_LABELS_RU,
  FEEDBACK_REASON_LABELS_RU,
  FORECAST_MODEL_SHORT_RU,
  RELIABILITY_LABELS_RU,
  formatDateTime,
  formatInt,
  formatPct,
  formatQty,
  reliabilityTone,
  stockHealthTone,
} from './analyticsFormatters.ts';

interface RecommendationsTabProps {
  categories: CatalogCategoryOption[];
  isOwnerOrAdmin: boolean;
  canViewInventory: boolean;
  onOpenProduct: (productId: string) => void;
  onSelectTab: (tab: AnalyticsTabId) => void;
  onNavigate: (path: string) => void;
}

export function RecommendationsTab({
  categories,
  isOwnerOrAdmin,
  canViewInventory,
  onOpenProduct,
  onSelectTab,
  onNavigate,
}: RecommendationsTabProps) {
  const [leadTimeDays, setLeadTimeDays] = useState<LeadTimeScenarioDays>(14);
  const [recType, setRecType] = useState<RecommendationType | ''>('');
  const [categoryId, setCategoryId] = useState('');
  const [stockHealth, setStockHealth] = useState<StockHealthStatus | ''>('');
  const [onlyActionable, setOnlyActionable] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AnalyticsRecommendationsResponse | null>(null);
  const [history, setHistory] = useState<RecommendationFeedbackDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Feedback form state
  const [feedbackTarget, setFeedbackTarget] = useState<RecommendationItemDto | null>(null);
  const [decision, setDecision] = useState<ExpertDecision>('accept');
  const [expertQty, setExpertQty] = useState('');
  const [reasonCode, setReasonCode] = useState<FeedbackReasonCode>('strategic_long_tail');
  const [comment, setComment] = useState('');
  const [savingFeedback, setSavingFeedback] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, histRes] = await Promise.all([
        apiClient.getAnalyticsRecommendations({
          leadTimeDays,
          recType: recType || undefined,
          categoryId: categoryId || undefined,
          stockHealth: stockHealth || undefined,
          onlyActionable,
          search: search.trim() || undefined,
          page,
          pageSize: 30,
        }),
        apiClient.getRecommendationFeedbackHistory({ limit: 15 }),
      ]);
      setData(res);
      setHistory(histRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить рекомендации по пополнению');
    } finally {
      setLoading(false);
    }
  }, [leadTimeDays, recType, categoryId, stockHealth, onlyActionable, search, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feedbackTarget) return;
    setSavingFeedback(true);
    setFeedbackMsg(null);
    try {
      const parsedQty =
        decision === 'modify' && expertQty.trim() !== '' ? Number(expertQty) : null;
      await apiClient.submitRecommendationFeedback(feedbackTarget.id, {
        expertDecision: decision,
        expertQty: parsedQty,
        reasonCode,
        comment: comment.trim() ? comment.trim() : null,
      });
      setFeedbackMsg(`Отзыв эксперта по «${feedbackTarget.productName}» сохранён`);
      setFeedbackTarget(null);
      setExpertQty('');
      setComment('');
      await load();
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : 'Ошибка сохранения отзыва');
    } finally {
      setSavingFeedback(false);
    }
  };

  return (
    <div className="space-y-5">
      {data && (
        <SurfaceCard padding="sm" tone="amber">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[12px] text-[var(--text-secondary)]">
              <StatusText tone="warn">Консультативно (BR-072)</StatusText> · {data.disclaimer}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[12px] text-[var(--text-muted)]">Сценарий Lead Time:</span>
              <SegmentedTabs
                size="sm"
                value={String(leadTimeDays) as '7' | '14' | '30'}
                onChange={(val) => {
                  setLeadTimeDays(Number(val) as LeadTimeScenarioDays);
                  setPage(1);
                }}
                options={LEAD_TIME_SCENARIOS.map((d) => ({
                  id: String(d) as '7' | '14' | '30',
                  label: `${d} дн.`,
                }))}
              />
            </div>
          </div>
        </SurfaceCard>
      )}

      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Всего рекомендаций</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.totalRecommendations)}
            </div>
          </SurfaceCard>
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Суммарно к пополнению ({leadTimeDays}д)</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatQty(data.summary.estimatedReplenishQtyTotal)} шт.
            </div>
            <div className="mt-1 text-[11px] text-[var(--text-muted)]">OnOrder = 0 · MOQ = null</div>
          </SurfaceCard>
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Заблокировано (данные/неизв.)</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.blockedRopCount)}
            </div>
          </SurfaceCard>
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">С отзывом эксперта</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.withExpertFeedbackCount)}
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* Filters */}
      <SurfaceCard padding="sm" variant="subtle">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <FieldInput
            label="Поиск SKU / товара"
            size="sm"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Поиск..."
          />
          <FieldSelect
            label="Тип рекомендации"
            size="sm"
            value={recType}
            onChange={(e) => {
              setRecType(e.target.value as RecommendationType | '');
              setPage(1);
            }}
          >
            <option value="">Все типы</option>
            {RECOMMENDATION_TYPES.map((rt) => (
              <option key={rt} value={rt}>{RECOMMENDATION_TYPE_LABELS_RU[rt]}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Статус склада"
            size="sm"
            value={stockHealth}
            onChange={(e) => {
              setStockHealth(e.target.value as StockHealthStatus | '');
              setPage(1);
            }}
          >
            <option value="">Все статусы</option>
            {STOCK_HEALTH_STATUSES.map((st) => (
              <option key={st} value={st}>{STOCK_HEALTH_LABELS_RU[st]}</option>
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
          <div className="flex items-center justify-between gap-2 pb-1">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={onlyActionable}
                onChange={(e) => {
                  setOnlyActionable(e.target.checked);
                  setPage(1);
                }}
              />
              Только к действию
            </label>
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </div>
      </SurfaceCard>

      {feedbackMsg && (
        <SurfaceCard padding="sm">
          <span className="text-[12px] text-[var(--text-secondary)]">{feedbackMsg}</span>
        </SurfaceCard>
      )}

      {feedbackTarget && isOwnerOrAdmin && (
        <SurfaceCard>
          <SectionTitle
            title={`Решение эксперта по «${feedbackTarget.productName}»`}
            action={
              <Button size="sm" variant="ghost" onClick={() => setFeedbackTarget(null)}>
                Отмена
              </Button>
            }
          />
          <form onSubmit={handleSubmitFeedback} className="mt-3 grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <FieldSelect
              label="Решение"
              size="sm"
              value={decision}
              onChange={(e) => setDecision(e.target.value as ExpertDecision)}
            >
              {EXPERT_DECISIONS.map((d) => (
                <option key={d} value={d}>{EXPERT_DECISION_LABELS_RU[d]}</option>
              ))}
            </FieldSelect>
            <FieldInput
              label="Количество (если modify)"
              size="sm"
              type="number"
              step="1"
              min="0"
              disabled={decision !== 'modify'}
              value={expertQty}
              onChange={(e) => setExpertQty(e.target.value)}
              required={decision === 'modify'}
            />
            <FieldSelect
              label="Причина"
              size="sm"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as FeedbackReasonCode)}
            >
              {FEEDBACK_REASON_CODES.map((rc) => (
                <option key={rc} value={rc}>{FEEDBACK_REASON_LABELS_RU[rc]}</option>
              ))}
            </FieldSelect>
            <FieldInput
              label="Комментарий"
              size="sm"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Пояснение решения..."
            />
            <Button type="submit" size="sm" variant="primary" disabled={savingFeedback}>
              {savingFeedback ? 'Сохраняем...' : 'Сохранить отзыв'}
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
          title={`Консультативные рекомендации (Lead Time ${leadTimeDays} дн.)`}
          meta={
            data
              ? `Всего: ${formatInt(data.pagination.total)} · Стр. ${data.pagination.page} из ${data.pagination.totalPages}`
              : undefined
          }
        />
        <DataTable
            headers={
              <>
                <TableHeadCell>Товар / Карточка (7 п.)</TableHeadCell>
                <TableHeadCell>Рекомендация / Склад</TableHeadCell>
                <TableHeadCell align="right">Факт: доступно</TableHeadCell>
                <TableHeadCell align="right">Расчёт: прогноз 1м</TableHeadCell>
                <TableHeadCell align="right">Сценарий: ROP / SS ({leadTimeDays}д)</TableHeadCell>
                <TableHeadCell align="right">Сценарий: к заказу</TableHeadCell>
                <TableHeadCell>Эксперт</TableHeadCell>
              </>
            }
          >
            {!data || data.items.length === 0 ? (
              <TableEmptyRow colSpan={7}>Нет рекомендаций по заданным фильтрам</TableEmptyRow>
            ) : (
              data.items.map((item) => {
                const isExpanded = expandedId === item.id;
                const sc = item.selectedScenario;
                return (
                  <React.Fragment key={item.id}>
                    <TableRow>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : item.id)}
                            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                            title="Показать 7-пунктную консультативную карточку"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            )}
                          </button>
                          <div>
                            <button
                              type="button"
                              onClick={() => onOpenProduct(item.productId)}
                              className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[200px] truncate block"
                              title={item.productName}
                            >
                              {item.productName}
                            </button>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {item.categoryName ?? '—'} · ABC {item.abcRevenueClass ?? '—'} ·{' '}
                              {item.modelUsed ? FORECAST_MODEL_SHORT_RU[item.modelUsed] : '—'}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-[var(--text-primary)]">{item.recTypeLabelRu}</div>
                        <StatusText tone={stockHealthTone(item.stockHealth)}>
                          {item.stockHealth ? STOCK_HEALTH_LABELS_RU[item.stockHealth] : 'н/д'}
                        </StatusText>
                      </TableCell>
                      <TableCell align="right" tabular>
                        {item.currentAvailableQty !== null ? formatQty(item.currentAvailableQty) : 'н/д'}
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {formatQty(item.pointForecast1mQty)}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {item.ropBlocked || !sc ? (
                          <div className="text-right">
                            <StatusText tone="warn">Заблокировано</StatusText>
                            {item.ropBlockReason && (
                              <div className="text-[11px] text-[var(--text-muted)] max-w-[160px] truncate ml-auto" title={item.ropBlockReason}>
                                {item.ropBlockReason}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span>
                            {formatQty(sc.reorderPointQty)} / {formatQty(sc.safetyStockQty)}
                          </span>
                        )}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        {item.ropBlocked || !sc ? (
                          <span className="text-[var(--text-muted)]">—</span>
                        ) : (
                          formatQty(sc.recommendedReorderQty)
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          {item.latestFeedback ? (
                            <span className="text-[12px] text-[var(--text-secondary)]">
                              {EXPERT_DECISION_LABELS_RU[item.latestFeedback.expertDecision]}
                              {item.latestFeedback.expertQty ? ` (${formatQty(item.latestFeedback.expertQty)})` : ''}
                            </span>
                          ) : (
                            <span className="text-[11px] text-[var(--text-muted)]">Нет оценки</span>
                          )}
                          {isOwnerOrAdmin && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setFeedbackTarget(item);
                                setDecision('accept');
                                setExpertQty(sc?.recommendedReorderQty ?? '');
                              }}
                            >
                              Оценить
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                    {isExpanded && (
                      <tr>
                        <td colSpan={7} className="bg-[var(--bg-subtle)] p-4">
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-[12px]">
                            <div className="space-y-1.5">
                              <div className="font-medium text-[var(--text-primary)]">
                                1–2. Суть и причина рекомендации
                              </div>
                              <p className="text-[var(--text-primary)]">{item.card.summary}</p>
                              <p className="text-[var(--text-secondary)]">{item.card.reason}</p>
                              {item.ropBlocked && item.ropBlockReason && (
                                <p className="text-[var(--status-warn)]">
                                  Блокировка ROP: {item.ropBlockReason}
                                </p>
                              )}
                              <div className="font-medium text-[var(--text-primary)] pt-1">
                                3. Опорные факты (подтверждённые данные)
                              </div>
                              <p className="text-[var(--text-secondary)] tabular-nums">
                                Сегмент: {item.card.supportingFacts.demandSegment ?? 'н/д'} · Роль:{' '}
                                {item.card.supportingFacts.strategicRole}
                                {item.card.supportingFacts.isProtectedRole ? ' (защищена)' : ''} · Дней в наличии:{' '}
                                {item.card.supportingFacts.inStockDays ?? 'н/д'} · OOS:{' '}
                                {item.card.supportingFacts.oosDays ?? 'н/д'} · Покрытие с/с:{' '}
                                {formatPct(item.card.supportingFacts.costCoveragePct, 1)}
                              </p>
                            </div>
                            <div className="space-y-1.5">
                              <div className="font-medium text-[var(--text-primary)]">
                                4–5. Сценарные допущения, риски и надёжность
                              </div>
                              <p className="text-[var(--text-secondary)]">
                                Сценарий Lead Time: {leadTimeDays} дн. (assumed_lead_time = true · OnOrder = 0 · MOQ = null)
                              </p>
                              <p className="text-[var(--text-secondary)]">{item.card.expectedEffectAndRisks.riskNote}</p>
                              <p className="text-[var(--text-secondary)]">
                                Надёжность:{' '}
                                <StatusText tone={reliabilityTone(item.card.reliabilityAndLimitations.reliabilityStatus)}>
                                  {RELIABILITY_LABELS_RU[item.card.reliabilityAndLimitations.reliabilityStatus]}
                                </StatusText>{' '}
                                · {item.card.reliabilityAndLimitations.limitationsNote}
                              </p>
                              {item.card.reliabilityAndLimitations.unknownFactors.length > 0 && (
                                <p className="text-[var(--text-muted)]">
                                  Неизвестные факторы: {item.card.reliabilityAndLimitations.unknownFactors.join(', ')}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="mt-3 pt-2.5 border-t border-[var(--divider)] flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => onOpenProduct(item.productId)}
                            >
                              Разрез товара
                              <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => onSelectTab('forecasts')}
                            >
                              Перейти к прогнозу
                              <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                            </Button>
                            {canViewInventory && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => onNavigate(`/inventory?product=${item.productId}`)}
                              >
                                Остатки склада 2A
                                <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => onSelectTab('methodology')}
                            >
                              Методика и ограничения
                              <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                            </Button>
                          </div>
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

      {/* Recent feedback history */}
      {history.length > 0 && (
        <SurfaceCard>
          <SectionTitle title="Недавний журнал решений эксперта (BR-072)" />
          <div className="mt-2 space-y-2 text-[12px]">
            {history.map((h) => (
              <div
                key={h.id}
                className="flex flex-wrap items-center justify-between gap-2 py-1.5 border-b border-[var(--divider)] last:border-b-0"
              >
                <div>
                  <span className="font-medium text-[var(--text-primary)]">
                    {EXPERT_DECISION_LABELS_RU[h.expertDecision]}
                  </span>
                  {h.expertQty && <span className="tabular-nums"> · {formatQty(h.expertQty)} шт.</span>}
                  <span className="text-[var(--text-secondary)]">
                    {' '}· {FEEDBACK_REASON_LABELS_RU[h.reasonCode]}
                    {h.comment ? ` · ${h.comment}` : ''}
                  </span>
                </div>
                <span className="text-[var(--text-muted)] tabular-nums">{formatDateTime(h.decidedAt)}</span>
              </div>
            ))}
          </div>
        </SurfaceCard>
      )}
    </div>
  );
}
