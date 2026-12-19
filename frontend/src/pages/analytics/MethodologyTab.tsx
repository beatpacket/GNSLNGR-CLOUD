import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import {
  ANALYTICS_EXCLUSION_ENTITY_TYPES,
  ANALYTICS_EXCLUSION_LEVELS,
  ANALYTICS_EXCLUSION_SCOPES,
  type AnalyticsCalcRunDto,
  type AnalyticsExcludedDocumentDto,
  type AnalyticsExclusionEntityType,
  type AnalyticsExclusionLevel,
  type AnalyticsExclusionScope,
  type AnalyticsMethodologyStatusResponse,
  type AnalyticsReconciliationResponse,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  METRIC_FAMILY_LABELS_RU,
  RELIABILITY_LABELS_RU,
  formatDateOnly,
  formatDateTime,
  formatDec,
  formatInt,
  formatPct,
  reliabilityTone,
} from './analyticsFormatters.ts';

interface MethodologyTabProps {
  isOwnerOrAdmin: boolean;
  canAccessPath: (path: string | null | undefined) => boolean;
  onNavigate: (path: string) => void;
}

export function MethodologyTab({
  isOwnerOrAdmin,
  canAccessPath,
  onNavigate,
}: MethodologyTabProps) {
  const [auditIncludeExcluded, setAuditIncludeExcluded] = useState(false);
  const [recon, setRecon] = useState<AnalyticsReconciliationResponse | null>(null);
  const [statusData, setStatusData] = useState<AnalyticsMethodologyStatusResponse | null>(null);
  const [runs, setRuns] = useState<AnalyticsCalcRunDto[]>([]);
  const [exclusions, setExclusions] = useState<AnalyticsExcludedDocumentDto[]>([]);
  const [showRevoked, setShowRevoked] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [busyFamily, setBusyFamily] = useState<string | null>(null);

  // Exclusion create form (owner/admin only)
  const [showCreateExcl, setShowCreateExcl] = useState(false);
  const [exLevel, setExLevel] = useState<AnalyticsExclusionLevel>('document');
  const [exEntityType, setExEntityType] = useState<AnalyticsExclusionEntityType>('sale');
  const [exScope, setExScope] = useState<AnalyticsExclusionScope>('analytics_only');
  const [exTargetId, setExTargetId] = useState('');
  const [exReason, setExReason] = useState('');
  const [exNote, setExNote] = useState('');
  const [savingExcl, setSavingExcl] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rRes, mRes, runsRes, exRes] = await Promise.all([
        apiClient.getAnalyticsReconciliation(auditIncludeExcluded),
        apiClient.getAnalyticsMethodologyStatus(),
        apiClient.getAnalyticsRuns({ limit: 25 }),
        apiClient.getAnalyticsExclusions({ includeRevoked: showRevoked, limit: 100 }),
      ]);
      setRecon(rRes);
      setStatusData(mRes);
      setRuns(runsRes.items);
      setExclusions(exRes.items);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось загрузить отчёт качества данных и методики',
      );
    } finally {
      setLoading(false);
    }
  }, [auditIncludeExcluded, showRevoked]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRecalculate = async (
    family: 'daily_sales' | 'abc_xyz' | 'product_relations' | 'customer_metrics' | 'stock_forecast',
  ) => {
    setBusyFamily(family);
    setActionMsg(null);
    try {
      let res;
      if (family === 'daily_sales') {
        res = await apiClient.recalculateAnalyticsDaily({ reason: 'Запуск из UI методики' });
      } else if (family === 'abc_xyz') {
        res = await apiClient.recalculateAnalyticsAssortment({ reason: 'Запуск из UI методики' });
      } else if (family === 'product_relations') {
        res = await apiClient.recalculateAnalyticsBasket({ reason: 'Запуск из UI методики' });
      } else if (family === 'customer_metrics') {
        res = await apiClient.recalculateAnalyticsRfm({ reason: 'Запуск из UI методики' });
      } else {
        res = await apiClient.recalculateAnalyticsForecasts({ reason: 'Запуск из UI методики' });
      }
      setActionMsg(
        `Пересчёт «${METRIC_FAMILY_LABELS_RU[family]}» поставлен в очередь (run ${res.run.id}${res.deduplicated ? ', дедупликация' : ''})`,
      );
      await loadAll();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Не удалось запустить пересчёт');
    } finally {
      setBusyFamily(null);
    }
  };

  const handleCreateExclusion = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingExcl(true);
    setActionMsg(null);
    try {
      const targetUuid = exTargetId.trim();
      await apiClient.createAnalyticsExclusion({
        exclusionLevel: exLevel,
        entityType: exEntityType,
        exclusionScope: exScope,
        stockMovementId: exLevel === 'stock_movement' ? targetUuid : undefined,
        documentItemId: exLevel === 'document_item' ? targetUuid : undefined,
        documentId: exLevel === 'document' ? targetUuid : undefined,
        reason: exReason.trim(),
        note: exNote.trim() || undefined,
      });
      setActionMsg('Аналитическое исключение добавлено в реестр');
      setShowCreateExcl(false);
      setExTargetId('');
      setExReason('');
      setExNote('');
      await loadAll();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Не удалось создать исключение');
    } finally {
      setSavingExcl(false);
    }
  };

  const handleRevokeExclusion = async (id: string) => {
    setActionMsg(null);
    try {
      await apiClient.revokeAnalyticsExclusion(id, 'Отозвано через раздел Методика');
      setActionMsg('Исключение отозвано');
      await loadAll();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Не удалось отозвать исключение');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-[12px] text-[var(--text-secondary)]">
          Контроль качества данных, 6 контрольных сверок CloudShop ↔ ERP, 8 аналитических инвариантов (§13.2), полнота НСИ (M-15) и история ограничений (§12.1)
        </div>
        <Button size="sm" variant="secondary" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Обновить проверки
        </Button>
      </div>

      {actionMsg && (
        <SurfaceCard padding="sm">
          <span className="text-[12px] text-[var(--text-secondary)]">{actionMsg}</span>
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      {/* 1. Six Reconciliation Checks */}
      {recon && (
        <SurfaceCard>
          <SectionTitle
            title="1. Шесть обязательных контрольных сверок CloudShop ↔ ERP"
            meta={`Активных исключений: ${formatInt(recon.activeExclusionsCount)} · Проверено: ${formatDateTime(recon.generatedAt)}`}
            action={
              <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={auditIncludeExcluded}
                  onChange={(e) => setAuditIncludeExcluded(e.target.checked)}
                />
                Аудит: учитывать исключённые документы
              </label>
            }
          />
          <div className="mt-3 grid grid-cols-1 lg:grid-cols-2 gap-4">
            {recon.checks.map((chk) => (
              <div
                key={chk.id}
                className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      {chk.number}. {chk.title}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-muted)]">{chk.formula}</div>
                  </div>
                  <StatusText
                    tone={
                      chk.status === 'ok'
                        ? 'ok'
                        : chk.status === 'warn'
                          ? 'warn'
                          : chk.status === 'not_checked'
                            ? 'neutral'
                            : 'error'
                    }
                  >
                    {chk.status === 'ok'
                      ? 'PASS'
                      : chk.status === 'warn'
                        ? 'Внимание'
                        : chk.status === 'not_checked'
                          ? 'Не проверено'
                          : 'Сбой'}
                  </StatusText>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 py-1.5 border-y border-[var(--divider)] text-[11px] tabular-nums">
                  <div>
                    <div className="text-[var(--text-muted)]">Ожидаемое</div>
                    <div className="text-[var(--text-primary)]">{chk.expectedValue}</div>
                  </div>
                  <div>
                    <div className="text-[var(--text-muted)]">Фактическое</div>
                    <div className="text-[var(--text-primary)]">{chk.actualValue}</div>
                  </div>
                  <div>
                    <div className="text-[var(--text-muted)]">Расхождение</div>
                    <div className="font-medium text-[var(--text-primary)]">{chk.delta}</div>
                  </div>
                </div>

                <p className="text-[12px] font-medium text-[var(--text-primary)]">{chk.summaryRu}</p>
                <p className="text-[12px] text-[var(--text-secondary)]">{chk.explanationRu}</p>

                <div className="pt-1 space-y-1 text-[12px] tabular-nums">
                  {chk.metrics.map((m) => (
                    <div key={m.label} className="flex justify-between gap-2">
                      <span className="text-[var(--text-muted)]">{m.label}</span>
                      <span
                        className={
                          m.tone === 'error'
                            ? 'font-medium text-[var(--status-error)]'
                            : m.tone === 'warn'
                              ? 'font-medium text-[var(--status-warn)]'
                              : m.tone === 'ok'
                                ? 'font-medium text-[var(--status-ok)]'
                                : 'text-[var(--text-primary)]'
                        }
                      >
                        {m.value}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    Проверка: {chk.lastCheckedAt ? formatDateTime(chk.lastCheckedAt) : 'Не проверено'}
                  </span>
                  {chk.drillDownPath && chk.drillDownLabel && canAccessPath(chk.drillDownPath) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onNavigate(chk.drillDownPath!)}
                    >
                      {chk.drillDownLabel}
                      <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </SurfaceCard>
      )}

      {/* 2. Eight Analytical Invariants (§13.2) */}
      {recon && recon.invariants.length > 0 && (
        <SurfaceCard>
          <SectionTitle
            title="2. Восемь обязательных аналитических инвариантов (разд. 13.2)"
            meta={`Подтверждено: ${formatInt(recon.invariants.filter((i) => i.status === 'ok').length)} из ${formatInt(recon.invariants.length)}`}
          />
          <div className="mt-3">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Инвариант</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell>Ожидаемое</TableHeadCell>
                  <TableHeadCell>Фактическое</TableHeadCell>
                  <TableHeadCell>Расхождение</TableHeadCell>
                  <TableHeadCell>Проверка</TableHeadCell>
                </>
              }
            >
              {recon.invariants.map((inv) => (
                <TableRow key={inv.id}>
                  <TableCell className="!whitespace-normal max-w-[300px]">
                    <div className="font-medium text-[var(--text-primary)]">
                      {inv.number}. {inv.title}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      {inv.summaryRu}
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusText
                      tone={
                        inv.status === 'ok'
                          ? 'ok'
                          : inv.status === 'warn'
                            ? 'warn'
                            : inv.status === 'not_checked'
                              ? 'neutral'
                              : 'error'
                      }
                    >
                      {inv.status === 'ok'
                        ? 'PASS'
                        : inv.status === 'warn'
                          ? 'Внимание'
                          : inv.status === 'not_checked'
                            ? 'Не проверено'
                            : 'Сбой'}
                    </StatusText>
                  </TableCell>
                  <TableCell className="!whitespace-normal text-[12px] tabular-nums text-[var(--text-secondary)]">
                    {inv.expectedValue}
                  </TableCell>
                  <TableCell className="!whitespace-normal text-[12px] tabular-nums text-[var(--text-primary)]">
                    {inv.actualValue}
                  </TableCell>
                  <TableCell tabular emphasis>
                    {inv.delta}
                  </TableCell>
                  <TableCell tabular tone="secondary">
                    {inv.lastCheckedAt ? formatDateTime(inv.lastCheckedAt) : 'Не проверено'}
                  </TableCell>
                </TableRow>
              ))}
            </DataTable>
          </div>
        </SurfaceCard>
      )}

      {/* 3. Five UI Reliability Levels */}
      {statusData && (
        <SurfaceCard>
          <SectionTitle title="3. Глоссарий статусов достоверности UI (5 уровней)" />
          <div className="mt-3">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Уровень</TableHeadCell>
                  <TableHeadCell>Смысл показателя</TableHeadCell>
                  <TableHeadCell>Примеры в ERP</TableHeadCell>
                </>
              }
            >
              {statusData.reliabilityGlossary.map((g) => (
                <TableRow key={g.level}>
                  <TableCell>
                    <StatusText tone={reliabilityTone(g.level)}>{g.labelRu}</StatusText>
                  </TableCell>
                  <TableCell className="!whitespace-normal text-[12px] text-[var(--text-secondary)]">
                    {g.descriptionRu}
                  </TableCell>
                  <TableCell className="!whitespace-normal text-[12px] text-[var(--text-muted)]">
                    {g.examplesRu}
                  </TableCell>
                </TableRow>
              ))}
            </DataTable>
          </div>
        </SurfaceCard>
      )}

      {/* 4. Componentwise NSI Completeness M-15 */}
      {statusData && (
        <SurfaceCard>
          <SectionTitle
            title="4. Покомпонентная полнота справочников и НСИ (M-15)"
            meta={`Активных SKU: ${formatInt(statusData.nsiCompleteness.activeProductsCount)} · Архивных: ${formatInt(statusData.nsiCompleteness.archivedProductsCount)}`}
          />
          <p className="mt-2 text-[12px] text-[var(--text-muted)]">
            {statusData.nsiCompleteness.compositeScoreForbiddenNote}
          </p>
          <div className="mt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Показатель НСИ</TableHeadCell>
                  <TableHeadCell align="right">Заполнено / Всего</TableHeadCell>
                  <TableHeadCell align="right">Полнота %</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell>Комментарий и переход</TableHeadCell>
                </>
              }
            >
              {statusData.nsiCompleteness.dimensions.map((dim) => (
                <TableRow key={dim.key}>
                  <TableCell emphasis>{dim.labelRu}</TableCell>
                  <TableCell align="right" tabular>
                    {formatInt(dim.filledCount)} / {formatInt(dim.totalCount)}
                  </TableCell>
                  <TableCell align="right" tabular emphasis>{formatPct(dim.completenessPct, 1)}</TableCell>
                  <TableCell>
                    <StatusText
                      tone={dim.status === 'ok' ? 'ok' : dim.status === 'warn' ? 'warn' : 'error'}
                    >
                      {dim.status === 'ok' ? 'Норма' : dim.status === 'warn' ? 'Частично' : 'Критично'}
                    </StatusText>
                  </TableCell>
                  <TableCell className="!whitespace-normal text-[12px] text-[var(--text-secondary)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>{dim.note}</span>
                      {dim.drillDownPath && canAccessPath(dim.drillDownPath) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onNavigate(dim.drillDownPath!)}
                        >
                          Открыть
                          <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </DataTable>
          </div>
        </SurfaceCard>
      )}

      {/* 5. Active Settings & Excluded Assortment */}
      {statusData && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <SurfaceCard>
            <SectionTitle title="5. Действующие пороги и формулы (system_settings)" />
            <ListContainer className="mt-2">
              <KeyValueRow
                label="Часовой пояс / Формула"
                value={`${statusData.activeSettings.storeTimezone} · v${statusData.activeSettings.dailyFormulaVersion}`}
              />
              <KeyValueRow
                label="Окно ABC/XYZ"
                value={`${formatInt(statusData.activeSettings.abcWindowMonths)} мес.`}
              />
              <KeyValueRow
                label="Защищённые роли"
                value={statusData.activeSettings.protectedStrategicRoles.join(', ')}
              />
              <KeyValueRow
                label="Пороги Stock Health"
                value={`DOC деф. ≤ ${String(statusData.activeSettings.stockHealthThresholds['deficitDocDays'] ?? 14)}д · низк. ≤ ${String(statusData.activeSettings.stockHealthThresholds['lowDocDays'] ?? 45)}д · изб. > ${String(statusData.activeSettings.stockHealthThresholds['excessDocDays'] ?? 270)}д`}
              />
              <KeyValueRow
                label="Пороги прогноза / Seed"
                value={`Cutoffs: ${String(statusData.activeSettings.forecastParams['backtestCutoffs'] ?? 6)} · Bootstrap seed: ${String(statusData.activeSettings.forecastParams['bootstrapSeed'] ?? '')}`}
              />
            </ListContainer>
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle title="Исключённый из ассортиментной аналитики контур" />
            <p className="mt-2 text-[12px] text-[var(--text-secondary)]">
              {statusData.activeSettings.excludedAssortment.note}
            </p>
            <ListContainer className="mt-2">
              <KeyValueRow
                label="Категории"
                value={
                  statusData.activeSettings.excludedAssortment.categories.length === 0
                    ? 'Нет'
                    : statusData.activeSettings.excludedAssortment.categories
                        .map((c) => `${c.name}${c.extra ? ` (${c.extra})` : ''}`)
                        .join(', ')
                }
              />
              <KeyValueRow
                label="Отдельные товары"
                value={
                  statusData.activeSettings.excludedAssortment.products.length === 0
                    ? 'Нет'
                    : statusData.activeSettings.excludedAssortment.products
                        .map((p) => p.name)
                        .join(', ')
                }
              />
              <KeyValueRow
                label="Теги"
                value={
                  statusData.activeSettings.excludedAssortment.tags.length === 0
                    ? 'Нет'
                    : statusData.activeSettings.excludedAssortment.tags.map((t) => t.name).join(', ')
                }
              />
            </ListContainer>
          </SurfaceCard>
        </div>
      )}

      {/* 6. Published Calc Runs & Recalculate Controls */}
      {statusData && (
        <SurfaceCard>
          <SectionTitle title="6. Опубликованные расчётные витрины и запуск пересчёта" />
          <div className="mt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Контур</TableHeadCell>
                  <TableHeadCell>Версия</TableHeadCell>
                  <TableHeadCell>Окно</TableHeadCell>
                  <TableHeadCell align="right">Строк</TableHeadCell>
                  <TableHeadCell>Статус / Опубликован</TableHeadCell>
                  <TableHeadCell>Действие</TableHeadCell>
                </>
              }
            >
              {statusData.publishedRuns.map((pr) => (
                <TableRow key={pr.metricFamily}>
                  <TableCell emphasis>{pr.labelRu}</TableCell>
                  <TableCell tabular tone="secondary">{pr.run?.formulaVersion ?? '—'}</TableCell>
                  <TableCell tabular tone="secondary">
                    {pr.run ? `${formatDateOnly(pr.run.windowStart ?? pr.run.periodStart)}–${formatDateOnly(pr.run.windowEnd ?? pr.run.periodEnd)}` : '—'}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {pr.run
                      ? `${formatInt(pr.run.rowsProductMetrics)} / ${formatInt(pr.run.rowsSalesMetrics)}`
                      : '0'}
                  </TableCell>
                  <TableCell>
                    {pr.run ? (
                      <div className="text-[12px]">
                        <StatusText tone={reliabilityTone(pr.run.reliabilityStatus)}>
                          {RELIABILITY_LABELS_RU[pr.run.reliabilityStatus]}
                        </StatusText>{' '}
                        <span className="text-[var(--text-muted)] tabular-nums">
                          · {formatDateTime(pr.run.publishedAt ?? pr.run.finishedAt)}
                        </span>
                      </div>
                    ) : (
                      <StatusText tone="error">Нет прогона</StatusText>
                    )}
                  </TableCell>
                  <TableCell>
                    {isOwnerOrAdmin &&
                    (pr.metricFamily === 'daily_sales' ||
                      pr.metricFamily === 'abc_xyz' ||
                      pr.metricFamily === 'product_relations' ||
                      pr.metricFamily === 'customer_metrics' ||
                      pr.metricFamily === 'stock_forecast') ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyFamily === pr.metricFamily}
                        onClick={() =>
                          void handleRecalculate(
                            pr.metricFamily as
                              | 'daily_sales'
                              | 'abc_xyz'
                              | 'product_relations'
                              | 'customer_metrics'
                              | 'stock_forecast',
                          )
                        }
                      >
                        {busyFamily === pr.metricFamily ? 'Запуск...' : 'Пересчитать'}
                      </Button>
                    ) : (
                      <span className="text-[11px] text-[var(--text-muted)]">Только просмотр</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </DataTable>
          </div>
          {runs.length > 0 && (
            <div className="mt-3 pt-3 border-t border-[var(--divider)] text-[12px] text-[var(--text-muted)]">
              Последних прогонов в журнале `analytics_calc_runs`: {formatInt(runs.length)} (последний:{' '}
              {METRIC_FAMILY_LABELS_RU[runs[0]!.metricFamily]} · {runs[0]!.status} ·{' '}
              {formatDateTime(runs[0]!.createdAt)})
            </div>
          )}
        </SurfaceCard>
      )}

      {/* 7. Backtest Accuracy Summary */}
      {statusData && (
        <SurfaceCard>
          <SectionTitle
            title="7. Качество прогнозирования (rolling-origin backtest)"
            meta={statusData.backtestSummary.mapeForbiddenNote}
          />
          {statusData.backtestSummary.storeHeadline && (
            <div className="mt-2 text-[13px] tabular-nums">
              Магазин целиком (1 мес.): модель{' '}
              <strong>{statusData.backtestSummary.storeHeadline.modelUsed ?? 'н/д'}</strong> · прогноз{' '}
              <strong>{formatDec(statusData.backtestSummary.storeHeadline.pointForecast1mQty, 1)}</strong> шт. (Naive:{' '}
              {formatDec(statusData.backtestSummary.storeHeadline.baselineForecast1mQty, 1)}) · WAPE{' '}
              <strong>{formatPct(statusData.backtestSummary.storeHeadline.wapePct, 1)}</strong> · MASE{' '}
              <strong>{formatDec(statusData.backtestSummary.storeHeadline.mase, 2)}</strong> · Bias{' '}
              <strong>{formatPct(statusData.backtestSummary.storeHeadline.biasPct, 1)}</strong>
            </div>
          )}
          <div className="mt-3">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Уровень</TableHeadCell>
                  <TableHeadCell>Группа</TableHeadCell>
                  <TableHeadCell align="right">Строк</TableHeadCell>
                  <TableHeadCell align="right">Ср. WAPE %</TableHeadCell>
                  <TableHeadCell align="right">Ср. MASE</TableHeadCell>
                  <TableHeadCell align="right">Ср. Bias %</TableHeadCell>
                  <TableHeadCell align="right">Ср. Pinball</TableHeadCell>
                </>
              }
            >
              {statusData.backtestSummary.rows.map((row, idx) => (
                <TableRow key={`${row.entityLevel}:${row.groupLabel}:${idx}`}>
                  <TableCell tone="secondary">{row.entityLevel}</TableCell>
                  <TableCell emphasis>{row.groupLabel}</TableCell>
                  <TableCell align="right" tabular>{formatInt(row.rowsCount)}</TableCell>
                  <TableCell align="right" tabular>{formatPct(row.avgWapePct, 1)}</TableCell>
                  <TableCell align="right" tabular>{formatDec(row.avgMase, 2)}</TableCell>
                  <TableCell align="right" tabular>{formatPct(row.avgBiasPct, 1)}</TableCell>
                  <TableCell align="right" tabular tone="secondary">{formatDec(row.avgPinball, 3)}</TableCell>
                </TableRow>
              ))}
            </DataTable>
          </div>
        </SurfaceCard>
      )}

      {/* 8. Exclusions Registry */}
      <SurfaceCard>
        <SectionTitle
          title="8. Реестр аналитических исключений (analytics_excluded_documents)"
          meta={`Записей: ${formatInt(exclusions.length)}`}
          action={
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showRevoked}
                  onChange={(e) => setShowRevoked(e.target.checked)}
                />
                Показать отозванные
              </label>
              {isOwnerOrAdmin && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setShowCreateExcl((prev) => !prev)}
                >
                  {showCreateExcl ? 'Скрыть форму' : 'Добавить исключение'}
                </Button>
              )}
            </div>
          }
        />

        {showCreateExcl && isOwnerOrAdmin && (
          <form onSubmit={handleCreateExclusion} className="mt-3 pb-4 border-b border-[var(--divider)] grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <FieldSelect
              label="Уровень"
              size="sm"
              value={exLevel}
              onChange={(e) => {
                const lvl = e.target.value as AnalyticsExclusionLevel;
                setExLevel(lvl);
                if (lvl === 'stock_movement') setExEntityType('stock_movement');
                else if (lvl === 'document_item') setExEntityType('sale_item');
                else setExEntityType('sale');
              }}
            >
              {ANALYTICS_EXCLUSION_LEVELS.map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
            </FieldSelect>
            <FieldSelect
              label="Тип сущности"
              size="sm"
              value={exEntityType}
              onChange={(e) => setExEntityType(e.target.value as AnalyticsExclusionEntityType)}
            >
              {ANALYTICS_EXCLUSION_ENTITY_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </FieldSelect>
            <FieldSelect
              label="Область действия"
              size="sm"
              value={exScope}
              onChange={(e) => setExScope(e.target.value as AnalyticsExclusionScope)}
            >
              {ANALYTICS_EXCLUSION_SCOPES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </FieldSelect>
            <FieldInput
              label="UUID документа / строки / движения"
              size="sm"
              value={exTargetId}
              onChange={(e) => setExTargetId(e.target.value)}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              required
            />
            <FieldInput
              label="Причина"
              size="sm"
              value={exReason}
              onChange={(e) => setExReason(e.target.value)}
              required
            />
            <div className="flex items-end gap-2">
              <FieldInput
                label="Примечание"
                size="sm"
                value={exNote}
                onChange={(e) => setExNote(e.target.value)}
              />
              <Button type="submit" size="sm" variant="primary" disabled={savingExcl}>
                {savingExcl ? 'Сохраняем...' : 'Создать'}
              </Button>
            </div>
          </form>
        )}

        <div className="mt-2">
          <DataTable
            headers={
              <>
                <TableHeadCell>Уровень / Сущность</TableHeadCell>
                <TableHeadCell>Область</TableHeadCell>
                <TableHeadCell>Внешний ID / Причина</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell>Действие</TableHeadCell>
              </>
            }
          >
            {exclusions.length === 0 ? (
              <TableEmptyRow colSpan={5}>Нет исключений в выбранном фильтре</TableEmptyRow>
            ) : (
              exclusions.map((ex) => (
                <TableRow key={ex.id}>
                  <TableCell>
                    {ex.exclusionLevel} · <span className="text-[var(--text-secondary)]">{ex.entityType}</span>
                  </TableCell>
                  <TableCell tone="secondary">{ex.exclusionScope}</TableCell>
                  <TableCell className="!whitespace-normal text-[12px]">
                    <div className="font-medium text-[var(--text-primary)]">{ex.reason}</div>
                    <div className="text-[var(--text-muted)]">
                      {ex.externalId ? `#${ex.externalId} · ` : ''}{ex.note ?? ''}
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusText tone={ex.isActive ? 'ok' : 'neutral'}>
                      {ex.isActive ? 'Активно' : 'Отозвано'}
                    </StatusText>
                  </TableCell>
                  <TableCell>
                    {ex.isActive && isOwnerOrAdmin ? (
                      <Button size="sm" variant="ghost" onClick={() => void handleRevokeExclusion(ex.id)}>
                        Отозвать
                      </Button>
                    ) : (
                      <span className="text-[11px] text-[var(--text-muted)]">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </div>
      </SurfaceCard>

      {/* 9. 10 Historical Limitations (§12.1) */}
      {statusData && (
        <SurfaceCard>
          <SectionTitle title="9. Зафиксированные ограничения исторических данных (раздел 12.1)" />
          <div className="mt-3 space-y-2">
            {statusData.historicalLimitations.map((lim) => (
              <div
                key={lim.number}
                className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    {lim.number}. {lim.title}
                  </div>
                  <div className="text-[12px] font-mono tabular-nums text-[var(--text-secondary)]">
                    {lim.liveMetricLabel}: <strong>{lim.liveMetricValue}</strong>
                  </div>
                </div>
                <p className="mt-1 text-[12px] text-[var(--text-secondary)]">{lim.factSummary}</p>
                <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">{lim.impactRu}</p>
              </div>
            ))}
          </div>
        </SurfaceCard>
      )}
    </div>
  );
}
