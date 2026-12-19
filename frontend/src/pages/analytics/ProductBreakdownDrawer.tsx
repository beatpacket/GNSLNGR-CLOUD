import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw, X } from 'lucide-react';
import {
  STRATEGIC_ROLES,
  STOCK_HEALTH_LABELS_RU,
  type AnalyticsProductBreakdownResponse,
  type LeadTimeScenarioDays,
  type StrategicRole,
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
  DEMAND_PATTERN_LABELS_RU,
  DEMAND_SEGMENT_LABELS_RU,
  FORECAST_MODEL_SHORT_RU,
  RELIABILITY_LABELS_RU,
  STOCK_HEALTH_REASON_LABELS_RU,
  STRATEGIC_ROLE_LABELS_RU,
  XYZ_REASON_LABELS_RU,
  formatDateOnly,
  formatDateTime,
  formatDec,
  formatInt,
  formatMoney,
  formatPct,
  formatQty,
  reliabilityTone,
  stockHealthTone,
} from './analyticsFormatters.ts';

interface ProductBreakdownDrawerProps {
  productId: string | null;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onSelectProduct: (productId: string) => void;
  isOwnerOrAdmin: boolean;
  canViewProducts: boolean;
  canViewInventory: boolean;
  canViewDocuments: boolean;
  canViewSales: boolean;
  canViewPurchases: boolean;
  onRoleUpdated?: () => void;
}

export function ProductBreakdownDrawer({
  productId,
  onClose,
  onNavigate,
  onSelectProduct,
  isOwnerOrAdmin,
  canViewProducts,
  canViewInventory,
  canViewDocuments,
  canViewSales,
  canViewPurchases,
  onRoleUpdated,
}: ProductBreakdownDrawerProps) {
  const [data, setData] = useState<AnalyticsProductBreakdownResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedLeadTime, setSelectedLeadTime] = useState<LeadTimeScenarioDays>(14);

  // Strategic role edit state (owner/admin only)
  const [editingRole, setEditingRole] = useState(false);
  const [newRole, setNewRole] = useState<StrategicRole>('standard');
  const [reasonCode, setReasonCode] = useState('manual_review');
  const [comment, setComment] = useState('');
  const [savingRole, setSavingRole] = useState(false);
  const [roleSaveMsg, setRoleSaveMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!productId) {
      setData(null);
      return;
    }
    setLoading(true);
    setError(null);
    setRoleSaveMsg(null);
    try {
      const res = await apiClient.getAnalyticsProductBreakdown(productId);
      setData(res);
      setNewRole(res.product.strategicRole);
      setEditingRole(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить разрез товара');
    } finally {
      setLoading(false);
    }
  }, [productId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!productId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [productId, onClose]);

  if (!productId) {
    return null;
  }

  const handleSaveRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    setSavingRole(true);
    setRoleSaveMsg(null);
    try {
      await apiClient.updateProductStrategicRole(data.product.id, {
        newRole,
        changeSource:
          data.assortmentSnapshot?.suggestedStrategicRole === newRole
            ? 'algorithm_suggestion_accepted'
            : 'manual_expert',
        suggestedRole: data.assortmentSnapshot?.suggestedStrategicRole ?? null,
        reasonCode: reasonCode.trim() || 'manual_review',
        comment: comment.trim() ? comment.trim() : null,
      });
      setRoleSaveMsg('Стратегическая роль обновлена');
      setEditingRole(false);
      await load();
      onRoleUpdated?.();
    } catch (err) {
      setRoleSaveMsg(err instanceof Error ? err.message : 'Не удалось обновить роль');
    } finally {
      setSavingRole(false);
    }
  };

  const snap = data?.assortmentSnapshot ?? null;
  const h1Forecast = data?.forecasts.find((f) => f.horizonMonths === 1) ?? data?.forecasts[0] ?? null;
  const activeScenario =
    h1Forecast?.ropScenarios.find((s) => s.leadTimeDays === selectedLeadTime) ??
    h1Forecast?.ropScenarios[0] ??
    null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label="Сквозной разрез товара"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-full overflow-y-auto bg-[var(--bg-canvas)] border-l border-[var(--border-subtle)] p-5 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 pb-3 border-b border-[var(--divider)]">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)]">
              <span>Сквозной разрез SKU</span>
              {data?.product.sku && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Артикул: {data.product.sku}</span>
                </>
              )}
              {data?.product.categoryName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{data.product.categoryName}</span>
                </>
              )}
            </div>
            <h2 className="text-[18px] leading-6 font-medium text-[var(--text-primary)]">
              {data ? data.product.name : 'Загрузка карточки товара...'}
            </h2>
            {data && (
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                <span>
                  Роль: <strong>{STRATEGIC_ROLE_LABELS_RU[data.product.strategicRole]}</strong>
                </span>
                {data.product.isProtectedRole && (
                  <>
                    <span aria-hidden="true">·</span>
                    <StatusText tone="ok">Защищённая роль</StatusText>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{data.product.isActive ? 'Активен' : 'В архиве'}</span>
                {data.product.isExcludedFromAssortmentAnalytics && (
                  <>
                    <span aria-hidden="true">·</span>
                    <StatusText tone="warn">Исключён из ассортиментной аналитики</StatusText>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Обновить
            </Button>
            <Button variant="ghost" size="sm" onClick={onClose} aria-label="Закрыть панель">
              <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
              Закрыть
            </Button>
          </div>
        </div>

        {loading && !data && (
          <SurfaceCard>
            <p className="text-[13px] text-[var(--text-secondary)]">
              Загружаем остатки, маржу, прогноз и историю по SKU...
            </p>
          </SurfaceCard>
        )}

        {error && (
          <SurfaceCard>
            <StatusText tone="error">{error}</StatusText>
          </SurfaceCard>
        )}

        {data && (
          <>
            {/* Drill-down links to Stage 2A operational screens (RBAC-gated) */}
            <div className="flex flex-wrap items-center gap-2">
              {canViewProducts && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigate(data.drillDownLinks.productCard)}
                >
                  Карточка товара
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              )}
              {canViewInventory && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigate(data.drillDownLinks.inventoryMovements)}
                  >
                    Движения склада
                    <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigate(data.drillDownLinks.inventoryDiscrepancies)}
                  >
                    Расхождения ({formatInt(data.liveStock.openDiscrepanciesCount)})
                    <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                </>
              )}
              {canViewDocuments && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigate(data.drillDownLinks.documents)}
                >
                  Документы
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              )}
              {canViewSales && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigate(data.drillDownLinks.salesDocuments)}
                  >
                    Чеки продаж
                    <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigate(data.drillDownLinks.missedDemand)}
                  >
                    Упущенный спрос ({formatInt(data.unmetDemand.totalRequestsCount)})
                    <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                </>
              )}
              {canViewPurchases && data.drillDownLinks.purchaseDocuments && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigate(data.drillDownLinks.purchaseDocuments!)}
                >
                  Закупки
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              )}
            </div>

            {/* Key prices & live warehouse stock */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <SurfaceCard>
                <SectionTitle
                  title="Базовые учётные параметры"
                  meta={`Ед.: ${data.product.unit}`}
                />
                <ListContainer className="mt-2">
                  <KeyValueRow
                    label="Розничная цена"
                    value={
                      <span className="font-mono tabular-nums">
                        {formatMoney(data.product.retailPrice)}
                      </span>
                    }
                  />
                  <KeyValueRow
                    label="Последняя закупочная"
                    value={
                      data.costVisible ? (
                        <span className="font-mono tabular-nums">
                          {formatMoney(data.product.lastPurchasePrice)}
                        </span>
                      ) : (
                        <StatusText tone="neutral">
                          Скрыто (нет purchases.read / finance.read)
                        </StatusText>
                      )
                    }
                  />
                  <KeyValueRow
                    label="Последняя с/с (CloudShop)"
                    value={
                      data.costVisible ? (
                        <span className="font-mono tabular-nums">
                          {formatMoney(data.product.lastCost)}
                        </span>
                      ) : (
                        <StatusText tone="neutral">Скрыто по правам роли</StatusText>
                      )
                    }
                  />
                  <KeyValueRow
                    label="Штрихкод / Код"
                    value={
                      <span className="font-mono tabular-nums">
                        {data.product.primaryBarcode || data.product.externalCode || 'н/д'}
                      </span>
                    }
                  />
                </ListContainer>
              </SurfaceCard>

              <SurfaceCard>
                <SectionTitle
                  title="Живые остатки по складам"
                  meta={`Открытых расхождений: ${formatInt(data.liveStock.openDiscrepanciesCount)}`}
                />
                <div className="mt-2">
                  <DataTable
                    headers={
                      <>
                        <TableHeadCell>Склад</TableHeadCell>
                        <TableHeadCell align="right">Физ.</TableHeadCell>
                        <TableHeadCell align="right">Журнал</TableHeadCell>
                        <TableHeadCell align="right">Доступно</TableHeadCell>
                        <TableHeadCell>Статус</TableHeadCell>
                      </>
                    }
                  >
                    {data.liveStock.warehouses.length === 0 ? (
                      <TableEmptyRow colSpan={5}>Нет записей остатков по складам</TableEmptyRow>
                    ) : (
                      data.liveStock.warehouses.map((w) => (
                        <TableRow key={w.warehouseId}>
                          <TableCell>{w.warehouseName}</TableCell>
                          <TableCell align="right" tabular>
                            {w.isStockUnknown ? 'н/д' : formatQty(w.physicalQty)}
                          </TableCell>
                          <TableCell align="right" tabular tone="secondary">
                            {formatQty(w.ledgerQty)}
                          </TableCell>
                          <TableCell align="right" tabular emphasis>
                            {w.isStockUnknown ? 'н/д' : formatQty(w.availableQty)}
                          </TableCell>
                          <TableCell tone="secondary">
                            {w.isStockUnknown ? 'stock_unknown' : w.externalSyncStatus}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </DataTable>
                </div>
              </SurfaceCard>
            </div>

            {/* Assortment & Stock Health */}
            <SurfaceCard>
              <SectionTitle
                title="Ассортимент, спрос и здоровье запаса"
                meta={
                  snap
                    ? `${RELIABILITY_LABELS_RU[snap.reliabilityStatus]} · ${formatDateOnly(data.assortmentMeta?.windowStart)}–${formatDateOnly(data.assortmentMeta?.windowEnd)}`
                    : 'Нет опубликованного снимка'
                }
              />
              {snap ? (
                <div className="mt-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  <ListContainer>
                    <KeyValueRow
                      label="ABC (выручка / прибыль)"
                      value={
                        <span className="font-mono tabular-nums font-medium">
                          {snap.abcRevenueClass ?? 'н/д'} / {snap.abcProfitClass ?? 'н/д'}
                        </span>
                      }
                    />
                    <KeyValueRow
                      label="XYZ / причина"
                      value={`${snap.xyzClass ?? 'н/д'} · ${XYZ_REASON_LABELS_RU[snap.xyzReason]}`}
                    />
                    <KeyValueRow
                      label="Паттерн / Сегмент"
                      value={`${DEMAND_PATTERN_LABELS_RU[snap.demandPattern]} · ${DEMAND_SEGMENT_LABELS_RU[snap.demandSegment]}`}
                    />
                    <KeyValueRow
                      label="ADI / CV² / ZeroRate"
                      value={
                        <span className="font-mono tabular-nums">
                          {formatDec(snap.adi)} / {formatDec(snap.cv2)} / {formatPct(Number(snap.zeroRate) * 100, 1)}
                        </span>
                      }
                    />
                  </ListContainer>

                  <ListContainer>
                    <KeyValueRow
                      label="Net Выручка (12 мес.)"
                      value={
                        <span className="font-mono tabular-nums font-medium">
                          {formatMoney(snap.netRevenue)}
                        </span>
                      }
                    />
                    <KeyValueRow
                      label="Net Кол-во / Чеков"
                      value={
                        <span className="font-mono tabular-nums">
                          {formatQty(snap.netQty)} · {formatInt(snap.totalChecksCount)} чек.
                        </span>
                      }
                    />
                    <KeyValueRow
                      label="Доля в чеках ≥ 2 поз."
                      value={
                        <span className="font-mono tabular-nums">
                          {formatPct(snap.multiItemChecksShare, 1)} ({formatInt(snap.multiItemChecksCount)})
                        </span>
                      }
                    />
                    <KeyValueRow
                      label="Последняя продажа"
                      value={
                        <span className="font-mono tabular-nums">
                          {formatDateOnly(snap.lastSaleDate)} ({snap.daysWithoutSales !== null ? `${formatInt(snap.daysWithoutSales)} дн.` : 'н/д'})
                        </span>
                      }
                    />
                  </ListContainer>

                  <ListContainer>
                    <KeyValueRow
                      label="Статус Stock Health"
                      value={
                        <StatusText tone={stockHealthTone(snap.stockHealth)}>
                          {snap.stockHealth
                            ? STOCK_HEALTH_LABELS_RU[snap.stockHealth]
                            : 'н/д'}
                        </StatusText>
                      }
                    />
                    <KeyValueRow
                      label="Причина статуса"
                      value={
                        snap.healthReasonCode
                          ? STOCK_HEALTH_REASON_LABELS_RU[snap.healthReasonCode]
                          : 'н/д'
                      }
                    />
                    <KeyValueRow
                      label="InStockRatio / ADS_oos"
                      value={
                        <span className="font-mono tabular-nums">
                          {snap.inStockRatio !== null ? formatPct(Number(snap.inStockRatio) * 100, 1) : 'н/д'} · {formatDec(snap.avgDailySalesOos, 3)}/дн.
                        </span>
                      }
                    />
                    <KeyValueRow
                      label="DOC / MOS / Оборот"
                      value={
                        <span className="font-mono tabular-nums">
                          {formatDec(snap.daysOfStockLeft, 1)} дн. / {formatDec(snap.monthsOfStockCoverage, 2)} мес. / {formatDec(snap.turnoverDays, 1)} дн.
                        </span>
                      }
                    />
                  </ListContainer>
                </div>
              ) : (
                <p className="mt-2 text-[13px] text-[var(--text-muted)]">
                  Товар не вошёл в последний опубликованный снимок ассортимента.
                </p>
              )}
            </SurfaceCard>

            {/* Dual-contour Margin (never mixed) */}
            {snap && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <SurfaceCard>
                  <SectionTitle
                    title="Контур 1: Фактическая маржа (sale_items.unit_cost)"
                    meta={`Покрытие выручки: ${formatPct(snap.factual.costCoverageRevenuePct, 1)}`}
                  />
                  {data.costVisible ? (
                    <ListContainer className="mt-2">
                      <KeyValueRow
                        label="Статус достоверности"
                        value={
                          <StatusText tone={reliabilityTone(snap.factual.reliabilityStatus)}>
                            {snap.factual.reliabilityStatus ?? 'н/д'}
                          </StatusText>
                        }
                      />
                      <KeyValueRow
                        label="Покрытая выручка / С/С"
                        value={
                          <span className="font-mono tabular-nums">
                            {formatMoney(snap.factual.coveredRevenue)} / {formatMoney(snap.factual.cogs)}
                          </span>
                        }
                      />
                      <KeyValueRow
                        label="Валовая прибыль (факт)"
                        value={
                          <span className="font-mono tabular-nums font-medium">
                            {formatMoney(snap.factual.grossProfit)}
                          </span>
                        }
                      />
                      <KeyValueRow
                        label="Маржа % / Наценка % / GMROI"
                        value={
                          <span className="font-mono tabular-nums">
                            {formatPct(snap.factual.marginPct, 1)} / {formatPct(snap.factual.markupPct, 1)} / {formatDec(snap.gmroiFactual, 2)}
                          </span>
                        }
                      />
                    </ListContainer>
                  ) : (
                    <p className="mt-2 text-[13px] text-[var(--text-muted)]">
                      Себестоимость и маржинальность скрыты: требуются права purchases.read или finance.read.
                    </p>
                  )}
                </SurfaceCard>

                <SurfaceCard>
                  <SectionTitle
                    title="Контур 2: Ориентировочная маржа (estimated_not_accounting)"
                    meta={`Покрытие выручки: ${formatPct(snap.estimated.costCoverageRevenuePct, 1)}`}
                  />
                  {data.costVisible ? (
                    <ListContainer className="mt-2">
                      <KeyValueRow
                        label="Статус контура"
                        value={
                          <StatusText tone="warn">
                            Оценочно · не для бухучёта
                          </StatusText>
                        }
                      />
                      <KeyValueRow
                        label="Покрытая выручка / С/С закупок"
                        value={
                          <span className="font-mono tabular-nums">
                            {formatMoney(snap.estimated.coveredRevenue)} / {formatMoney(snap.estimated.cogs)}
                          </span>
                        }
                      />
                      <KeyValueRow
                        label="Оценочная прибыль"
                        value={
                          <span className="font-mono tabular-nums font-medium">
                            {formatMoney(snap.estimated.grossProfit)}
                          </span>
                        }
                      />
                      <KeyValueRow
                        label="Маржа % / Наценка % / GMROI"
                        value={
                          <span className="font-mono tabular-nums">
                            {formatPct(snap.estimated.marginPct, 1)} / {formatPct(snap.estimated.markupPct, 1)} / {formatDec(snap.gmroiEstimated, 2)}
                          </span>
                        }
                      />
                    </ListContainer>
                  ) : (
                    <p className="mt-2 text-[13px] text-[var(--text-muted)]">
                      Оценочная маржа скрыта по правам роли.
                    </p>
                  )}
                </SurfaceCard>
              </div>
            )}

            {/* Monthly 12-24m Series */}
            <SurfaceCard>
              <SectionTitle
                title="Помесячная динамика продаж и OOS (до 24 мес.)"
                meta={`Месяцев в истории: ${formatInt(data.monthlySeries.length)}`}
              />
              {data.monthlySeries.length > 0 && (() => {
                const maxRev = Math.max(
                  ...data.monthlySeries.map((m) => Math.max(0, Number(m.netRevenue) || 0)),
                  1,
                );
                return (
                  <div className="mt-3 space-y-3">
                    <div className="h-24 flex items-end gap-1 border-b border-[var(--divider)] pb-1">
                      {data.monthlySeries.map((pt) => {
                        const rev = Math.max(0, Number(pt.netRevenue) || 0);
                        const hPct = Math.max(2, Math.round((rev / maxRev) * 100));
                        return (
                          <div
                            key={pt.month}
                            title={`${pt.month}: ${formatMoney(pt.netRevenue)}, ${formatQty(pt.netQty)} шт., OOS ${pt.oosDays} дн.`}
                            className="flex-1 flex flex-col justify-end h-full min-w-[6px]"
                          >
                            <div
                              className="w-full rounded-t-[2px] bg-[var(--text-primary)] opacity-80"
                              style={{ height: `${hPct}%` }}
                            />
                          </div>
                        );
                      })}
                    </div>
                    <DataTable
                      headers={
                        <>
                          <TableHeadCell>Месяц</TableHeadCell>
                          <TableHeadCell align="right">Net шт.</TableHeadCell>
                          <TableHeadCell align="right">Net выручка</TableHeadCell>
                          <TableHeadCell align="right">Чеков</TableHeadCell>
                          <TableHeadCell align="right">В наличии дн.</TableHeadCell>
                          <TableHeadCell align="right">OOS дн.</TableHeadCell>
                          <TableHeadCell align="right">Ср. остаток</TableHeadCell>
                        </>
                      }
                    >
                      {data.monthlySeries.slice(-12).reverse().map((m) => (
                        <TableRow key={m.month}>
                          <TableCell tabular>{m.month}</TableCell>
                          <TableCell align="right" tabular>{formatQty(m.netQty)}</TableCell>
                          <TableCell align="right" tabular emphasis>{formatMoney(m.netRevenue)}</TableCell>
                          <TableCell align="right" tabular>{formatInt(m.checksCount)}</TableCell>
                          <TableCell align="right" tabular>{formatInt(m.inStockDays)}</TableCell>
                          <TableCell align="right" tabular tone={m.oosDays > 0 ? 'primary' : 'muted'}>
                            {formatInt(m.oosDays)}
                          </TableCell>
                          <TableCell align="right" tabular tone="secondary">
                            {formatQty(m.avgEndOfDayStock)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </DataTable>
                  </div>
                );
              })()}
              {data.monthlySeries.length === 0 && (
                <p className="mt-2 text-[13px] text-[var(--text-muted)]">
                  За последние 24 месяца нет зафиксированных продаж или дневной истории по SKU.
                </p>
              )}
            </SurfaceCard>

            {/* Forecast & ROP Scenarios */}
            <SurfaceCard>
              <SectionTitle
                title="Прогноз спроса и сценарный ROP"
                meta="Консультативно · assumed_lead_time = true · OnOrder = 0 · MOQ = null"
                action={
                  <div className="flex items-center gap-1">
                    {([7, 14, 30] as LeadTimeScenarioDays[]).map((lt) => (
                      <Button
                        key={lt}
                        size="sm"
                        variant={selectedLeadTime === lt ? 'primary' : 'secondary'}
                        onClick={() => setSelectedLeadTime(lt)}
                      >
                        {lt} дн.
                      </Button>
                    ))}
                  </div>
                }
              />
              {data.forecasts.length === 0 ? (
                <p className="mt-2 text-[13px] text-[var(--text-muted)]">
                  Для данного SKU нет опубликованных прогнозов в текущем прогоне.
                </p>
              ) : (
                <div className="mt-3 space-y-4">
                  <DataTable
                    headers={
                      <>
                        <TableHeadCell>Горизонт</TableHeadCell>
                        <TableHeadCell>Модель</TableHeadCell>
                        <TableHeadCell align="right">Прогноз шт.</TableHeadCell>
                        <TableHeadCell align="right">Naive</TableHeadCell>
                        <TableHeadCell align="right">q80 / q90 / q95</TableHeadCell>
                        <TableHeadCell align="right">WAPE %</TableHeadCell>
                        <TableHeadCell align="right">MASE</TableHeadCell>
                        <TableHeadCell>Статус</TableHeadCell>
                      </>
                    }
                  >
                    {data.forecasts.map((fc) => (
                      <TableRow key={fc.id}>
                        <TableCell tabular>{fc.horizonMonths} мес.</TableCell>
                        <TableCell>
                          {fc.modelUsed ? FORECAST_MODEL_SHORT_RU[fc.modelUsed] : 'н/д'}
                          {fc.modelOverriddenByExpert ? ' (эксперт)' : ''}
                          {fc.fallbackTriggered ? ' (fallback)' : ''}
                        </TableCell>
                        <TableCell align="right" tabular emphasis>
                          {formatQty(fc.pointForecastQty)}
                        </TableCell>
                        <TableCell align="right" tabular tone="secondary">
                          {formatQty(fc.baselineForecastQty)}
                        </TableCell>
                        <TableCell align="right" tabular tone="secondary">
                          {formatQty(fc.q80Qty)} / {formatQty(fc.q90Qty)} / {formatQty(fc.q95Qty)}
                        </TableCell>
                        <TableCell align="right" tabular>
                          {formatPct(fc.backtestWape, 1)}
                        </TableCell>
                        <TableCell align="right" tabular>
                          {formatDec(fc.backtestMase, 2)}
                        </TableCell>
                        <TableCell>
                          <StatusText tone={reliabilityTone(fc.reliabilityStatus)}>
                            {RELIABILITY_LABELS_RU[fc.reliabilityStatus]}
                          </StatusText>
                        </TableCell>
                      </TableRow>
                    ))}
                  </DataTable>

                  {activeScenario && (
                    <div className="pt-3 border-t border-[var(--divider)]">
                      <div className="text-[12px] text-[var(--text-secondary)] mb-2">
                        Сценарий Lead Time {activeScenario.leadTimeDays} дн. (условный срок доставки, целевой уровень сервиса{' '}
                        {Math.round(activeScenario.serviceLevelAlpha * 100)}%, квантиль {activeScenario.serviceLevelQuantile}):
                      </div>
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-[13px]">
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Спрос за L</div>
                          <div className="font-mono tabular-nums font-medium">{formatQty(activeScenario.expectedDemandL)}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Страховой запас (SS)</div>
                          <div className="font-mono tabular-nums font-medium">{formatQty(activeScenario.safetyStockQty)}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Точка заказа (ROP)</div>
                          <div className="font-mono tabular-nums font-medium">{formatQty(activeScenario.reorderPointQty)}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Доступно сейчас</div>
                          <div className="font-mono tabular-nums">{formatQty(activeScenario.availableQty)}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">К заказу (сцен.)</div>
                          <div className="font-mono tabular-nums font-medium">{formatQty(activeScenario.recommendedReorderQty)}</div>
                        </div>
                      </div>
                    </div>
                  )}

                  {h1Forecast?.recommendationCard && (
                    <div className="pt-3 border-t border-[var(--divider)] text-[13px] space-y-1">
                      <div className="font-medium text-[var(--text-primary)]">
                        Рекомендация: {h1Forecast.recommendationCard.decisionTypeLabelRu}
                      </div>
                      <p className="text-[var(--text-secondary)]">{h1Forecast.recommendationCard.summary}</p>
                      <p className="text-[12px] text-[var(--text-muted)]">{h1Forecast.recommendationCard.reason}</p>
                    </div>
                  )}
                </div>
              )}
            </SurfaceCard>

            {/* Basket Companions (stat_bought_together) */}
            <SurfaceCard>
              <SectionTitle
                title="Совместные покупки (stat_bought_together)"
                meta={`Найдено связей: ${formatInt(data.basketCompanions.length)}`}
              />
              <p className="mt-2 text-[12px] text-[var(--text-muted)]">{data.basketDisclaimer}</p>
              <div className="mt-2">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Сопутствующий товар</TableHeadCell>
                      <TableHeadCell align="right">Чеков вместе</TableHeadCell>
                      <TableHeadCell align="right">Confidence</TableHeadCell>
                      <TableHeadCell align="right">Lift</TableHeadCell>
                      <TableHeadCell>Наличие</TableHeadCell>
                    </>
                  }
                >
                  {data.basketCompanions.length === 0 ? (
                    <TableEmptyRow colSpan={5}>Статистически значимых совместных покупок не найдено</TableEmptyRow>
                  ) : (
                    data.basketCompanions.map((comp) => (
                      <TableRow key={comp.companionProductId}>
                        <TableCell>
                          <button
                            type="button"
                            onClick={() => onSelectProduct(comp.companionProductId)}
                            className="text-left text-[var(--text-primary)] hover:underline cursor-pointer"
                          >
                            {comp.companionProductName}
                          </button>
                        </TableCell>
                        <TableCell align="right" tabular>{formatInt(comp.coPurchaseChecksCount)}</TableCell>
                        <TableCell align="right" tabular>
                          {formatPct(Number(comp.confidence) * 100, 1)}
                        </TableCell>
                        <TableCell align="right" tabular>{formatDec(comp.lift, 2)}</TableCell>
                        <TableCell>
                          {comp.companionInStockNow === true ? (
                            <StatusText tone="ok">В наличии ({formatQty(comp.companionCurrentQty)})</StatusText>
                          ) : comp.companionInStockNow === false ? (
                            <StatusText tone="error">Нет (OOS)</StatusText>
                          ) : (
                            <StatusText tone="neutral">н/д</StatusText>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </DataTable>
              </div>
            </SurfaceCard>

            {/* Strategic Role Audit & Edit + Unmet Demand */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <SurfaceCard>
                <SectionTitle
                  title="Стратегическая роль и история изменений"
                  action={
                    isOwnerOrAdmin ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setEditingRole((prev) => !prev)}
                      >
                        {editingRole ? 'Отмена' : 'Изменить роль'}
                      </Button>
                    ) : null
                  }
                />
                {roleSaveMsg && (
                  <p className="mt-2 text-[12px] text-[var(--text-secondary)]">{roleSaveMsg}</p>
                )}
                {editingRole && isOwnerOrAdmin && (
                  <form onSubmit={handleSaveRole} className="mt-3 space-y-2 pb-3 border-b border-[var(--divider)]">
                    <FieldSelect
                      label="Новая роль"
                      size="sm"
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as StrategicRole)}
                    >
                      {STRATEGIC_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {STRATEGIC_ROLE_LABELS_RU[r]}
                        </option>
                      ))}
                    </FieldSelect>
                    <FieldInput
                      label="Код причины"
                      size="sm"
                      value={reasonCode}
                      onChange={(e) => setReasonCode(e.target.value)}
                      required
                    />
                    <FieldInput
                      label="Комментарий эксперта"
                      size="sm"
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      placeholder="Обоснование изменения роли"
                    />
                    <Button type="submit" size="sm" variant="primary" disabled={savingRole}>
                      {savingRole ? 'Сохраняем...' : 'Сохранить роль'}
                    </Button>
                  </form>
                )}
                <div className="mt-2 space-y-2 text-[12px]">
                  {data.roleHistory.length === 0 ? (
                    <p className="text-[var(--text-muted)]">Изменений стратегической роли не зафиксировано.</p>
                  ) : (
                    data.roleHistory.map((h) => (
                      <div key={h.id} className="py-1.5 border-b border-[var(--divider)] last:border-b-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--text-primary)]">
                            {STRATEGIC_ROLE_LABELS_RU[h.oldRole]} → {STRATEGIC_ROLE_LABELS_RU[h.newRole]}
                          </span>
                          <span className="text-[var(--text-muted)] tabular-nums">
                            {formatDateTime(h.changedAt)}
                          </span>
                        </div>
                        <div className="text-[var(--text-secondary)]">
                          {h.reasonCode} {h.comment ? `· ${h.comment}` : ''} {h.changedByName ? `· ${h.changedByName}` : ''}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </SurfaceCard>

              <SurfaceCard>
                <SectionTitle
                  title="Недавние обращения упущенного спроса"
                  meta={`Всего по SKU: ${formatInt(data.unmetDemand.totalRequestsCount)}`}
                />
                <div className="mt-2 space-y-2 text-[12px]">
                  {data.unmetDemand.recentEntries.length === 0 ? (
                    <p className="text-[var(--text-muted)]">Фиксаций упущенного спроса по товару нет.</p>
                  ) : (
                    data.unmetDemand.recentEntries.map((u) => (
                      <div key={u.id} className="py-1.5 border-b border-[var(--divider)] last:border-b-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--text-primary)]">
                            {u.reasonCode ?? 'Без причины'} · Запрос: {formatQty(u.requestedQty)}
                          </span>
                          <span className="text-[var(--text-muted)] tabular-nums">
                            {formatDateTime(u.createdAt)}
                          </span>
                        </div>
                        {u.comment && (
                          <div className="text-[var(--text-secondary)]">{u.comment}</div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </SurfaceCard>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
