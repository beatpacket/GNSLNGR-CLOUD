import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Compass, RefreshCw } from 'lucide-react';
import {
  ABC_CLASSES,
  type AnalyticsMarginResponse,
  type CatalogCategoryOption,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  IconBadge,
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
  formatDec,
  formatInt,
  formatMoney,
  formatPct,
  reliabilityTone,
} from './analyticsFormatters.ts';

interface MarginTabProps {
  categories: CatalogCategoryOption[];
  canViewSales: boolean;
  canViewPurchases: boolean;
  onOpenProduct: (productId: string) => void;
  onNavigate: (path: string) => void;
}

export function MarginTab({
  categories,
  canViewSales,
  canViewPurchases,
  onOpenProduct,
  onNavigate,
}: MarginTabProps) {
  const [categoryId, setCategoryId] = useState('');
  const [abcRevenueClass, setAbcRevenueClass] = useState<'A' | 'B' | 'C' | ''>('');
  const [factualReliability, setFactualReliability] = useState<
    'reliable' | 'partial' | 'insufficient_data' | ''
  >('');
  const [estimatedReliability, setEstimatedReliability] = useState<
    'estimated' | 'insufficient_data' | ''
  >('');
  const [search, setSearch] = useState('');
  const [includeExcluded, setIncludeExcluded] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sortBy, setSortBy] = useState('grossRevenue');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AnalyticsMarginResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getAnalyticsMargin({
        categoryId: categoryId || undefined,
        abcRevenueClass: abcRevenueClass || undefined,
        factualReliability: factualReliability || undefined,
        estimatedReliability: estimatedReliability || undefined,
        search: search.trim() || undefined,
        includeExcluded,
        includeArchived,
        sortBy,
        sortDir: 'desc',
        page,
        pageSize: 30,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить отчёт по маржинальности');
    } finally {
      setLoading(false);
    }
  }, [
    categoryId,
    abcRevenueClass,
    factualReliability,
    estimatedReliability,
    search,
    includeExcluded,
    includeArchived,
    sortBy,
    page,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-5">
      {data && (
        <SurfaceCard padding="sm" tone="amber">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[12px] text-[var(--text-secondary)]">
              <StatusText tone="warn">Не является бухгалтерским P&L</StatusText> · {data.disclaimer}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {canViewSales && (
                <Button size="sm" variant="secondary" onClick={() => onNavigate('/sales')}>
                  Продажи 2A
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              )}
              {canViewPurchases && (
                <Button size="sm" variant="secondary" onClick={() => onNavigate('/purchases')}>
                  Закупки 2A
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              )}
            </div>
          </div>
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      {data && (
        <>
          {/* Two Strictly Separated Contours */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SurfaceCard>
              <SectionTitle
                icon={
                  <IconBadge tone="green">
                    <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </IconBadge>
                }
                title="Контур 1: Фактическая маржа (sale_items.unit_cost)"
                meta={`Покрытие выручки: ${formatPct(data.totals.factual.costCoverageRevenuePct, 1)}`}
              />
              {data.costVisible ? (
                <ListContainer className="mt-2">
                  <KeyValueRow
                    label="Достоверность"
                    value={
                      <StatusText tone={reliabilityTone(data.totals.factual.reliabilityStatus)}>
                        {data.totals.factual.reliabilityStatus}
                      </StatusText>
                    }
                    meta={`Покрытие кол-ва: ${formatPct(data.totals.factual.costCoverageQtyPct, 1)}`}
                  />
                  <KeyValueRow
                    label="Покрытая выручка"
                    value={<span className="font-mono tabular-nums">{formatMoney(data.totals.factual.coveredRevenue)}</span>}
                  />
                  <KeyValueRow
                    label="Фактическая себестоимость"
                    value={<span className="font-mono tabular-nums">{formatMoney(data.totals.factual.cogs)}</span>}
                  />
                  <KeyValueRow
                    label="Фактическая валовая прибыль"
                    value={<span className="font-mono tabular-nums font-medium">{formatMoney(data.totals.factual.grossProfit)}</span>}
                  />
                  <KeyValueRow
                    label="Маржа % / Наценка %"
                    value={
                      <span className="font-mono tabular-nums font-medium">
                        {formatPct(data.totals.factual.marginPct, 2)} / {formatPct(data.totals.factual.markupPct, 2)}
                      </span>
                    }
                  />
                </ListContainer>
              ) : (
                <p className="mt-3 text-[13px] text-[var(--text-muted)]">
                  Скрыто: требуются права purchases.read или finance.read.
                </p>
              )}
            </SurfaceCard>

            <SurfaceCard>
              <SectionTitle
                icon={
                  <IconBadge tone="amber">
                    <Compass className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </IconBadge>
                }
                title="Контур 2: Ориентировочная маржа (estimated_not_accounting)"
                meta={`Покрытие выручки: ${formatPct(data.totals.estimated.costCoverageRevenuePct, 1)}`}
              />
              {data.costVisible ? (
                <ListContainer className="mt-2">
                  <KeyValueRow
                    label="Тег контура"
                    value={<StatusText tone="warn">estimated_not_accounting</StatusText>}
                    meta="Ближайшая предшеств. закупка"
                  />
                  <KeyValueRow
                    label="Покрытая выручка"
                    value={<span className="font-mono tabular-nums">{formatMoney(data.totals.estimated.coveredRevenue)}</span>}
                  />
                  <KeyValueRow
                    label="Оценочная С/С (продажи / возвр.)"
                    value={
                      <span className="font-mono tabular-nums">
                        {formatMoney(data.totals.estimated.cogs)} / {formatMoney(data.totals.estimated.returnsCogs)}
                      </span>
                    }
                  />
                  <KeyValueRow
                    label="Оценочная валовая прибыль"
                    value={<span className="font-mono tabular-nums font-medium">{formatMoney(data.totals.estimated.grossProfit)}</span>}
                  />
                  <KeyValueRow
                    label="Оценочная маржа % / Наценка %"
                    value={
                      <span className="font-mono tabular-nums font-medium">
                        {formatPct(data.totals.estimated.marginPct, 2)} / {formatPct(data.totals.estimated.markupPct, 2)}
                      </span>
                    }
                  />
                </ListContainer>
              ) : (
                <p className="mt-3 text-[13px] text-[var(--text-muted)]">
                  Скрыто: требуются права purchases.read или finance.read.
                </p>
              )}
            </SurfaceCard>
          </div>

          {/* Overlap validation & Coverage distribution */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SurfaceCard>
              <SectionTitle title="Валидация смещения (пересечение факт vs оценка)" />
              {data.overlapValidation && data.costVisible ? (
                <div className="mt-2 space-y-1 text-[13px]">
                  <div className="tabular-nums">
                    Строк пересечения: <strong>{formatInt(data.overlapValidation.overlapRowsCount)}</strong> · Факт маржа:{' '}
                    <strong>{formatPct(data.overlapValidation.factualMarginPct, 2)}</strong> · Оценка:{' '}
                    <strong>{formatPct(data.overlapValidation.estimatedMarginPct, 2)}</strong> · Расхождение:{' '}
                    <strong>{data.overlapValidation.biasPp ?? 'н/д'} п.п.</strong>
                  </div>
                  <p className="text-[12px] text-[var(--text-muted)]">{data.overlapValidation.note}</p>
                </div>
              ) : (
                <p className="mt-2 text-[12px] text-[var(--text-muted)]">
                  {data.costVisible ? 'Нет пересекающихся строк.' : 'Скрыто по правам роли.'}
                </p>
              )}
            </SurfaceCard>

            <SurfaceCard>
              <SectionTitle title="Распределение SKU по покрытию фактической себестоимостью" />
              <div className="mt-2 grid grid-cols-4 gap-2 text-[12px] tabular-nums">
                <div>
                  <div className="text-[var(--text-muted)]">0%</div>
                  <div className="text-[16px] font-medium">{formatInt(data.skuCoverageDistribution.factualZeroPct)}</div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">1–49%</div>
                  <div className="text-[16px] font-medium">{formatInt(data.skuCoverageDistribution.factual1to49Pct)}</div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">50–79%</div>
                  <div className="text-[16px] font-medium">{formatInt(data.skuCoverageDistribution.factual50to79Pct)}</div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">≥ 80% (надёжн.)</div>
                  <div className="text-[16px] font-medium">{formatInt(data.skuCoverageDistribution.factualReliable80Plus)}</div>
                </div>
              </div>
            </SurfaceCard>
          </div>

          {/* By Category */}
          <SurfaceCard>
            <SectionTitle title="Маржинальность по категориям (факт и ориентировочная отдельно)" />
            <div className="mt-2">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Категория</TableHeadCell>
                    <TableHeadCell align="right">SKU</TableHeadCell>
                    <TableHeadCell align="right">Net выручка</TableHeadCell>
                    <TableHeadCell align="right">Факт покр.</TableHeadCell>
                    <TableHeadCell align="right">Факт маржа %</TableHeadCell>
                    <TableHeadCell align="right">Ориент. покр.</TableHeadCell>
                    <TableHeadCell align="right">Ориент. маржа %</TableHeadCell>
                  </>
                }
              >
                {data.byCategory.slice(0, 20).map((cat) => (
                  <TableRow key={cat.categoryId ?? 'none'}>
                    <TableCell emphasis>{cat.categoryName}</TableCell>
                    <TableCell align="right" tabular>{formatInt(cat.skuCount)}</TableCell>
                    <TableCell align="right" tabular>{formatMoney(cat.netRevenue)}</TableCell>
                    <TableCell align="right" tabular tone="secondary">{formatPct(cat.factualCostCoveragePct, 1)}</TableCell>
                    <TableCell align="right" tabular emphasis>
                      {data.costVisible ? formatPct(cat.factualMarginPct, 1) : 'Скрыто'}
                    </TableCell>
                    <TableCell align="right" tabular tone="secondary">{formatPct(cat.estimatedCostCoveragePct, 1)}</TableCell>
                    <TableCell align="right" tabular>
                      {data.costVisible ? formatPct(cat.estimatedMarginPct, 1) : 'Скрыто'}
                    </TableCell>
                  </TableRow>
                ))}
              </DataTable>
            </div>
          </SurfaceCard>
        </>
      )}

      {/* SKU Margin Filters & Table */}
      <SurfaceCard padding="sm" variant="subtle">
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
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
          <FieldSelect
            label="ABC"
            size="sm"
            value={abcRevenueClass}
            onChange={(e) => {
              setAbcRevenueClass(e.target.value as 'A' | 'B' | 'C' | '');
              setPage(1);
            }}
          >
            <option value="">Все ABC</option>
            {ABC_CLASSES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Надёжность факт."
            size="sm"
            value={factualReliability}
            onChange={(e) => {
              setFactualReliability(
                e.target.value as 'reliable' | 'partial' | 'insufficient_data' | '',
              );
              setPage(1);
            }}
          >
            <option value="">Любая</option>
            <option value="reliable">Надёжно (≥ 80%)</option>
            <option value="partial">Частично</option>
            <option value="insufficient_data">Недостаточно данных</option>
          </FieldSelect>
          <FieldSelect
            label="Надёжность ориент."
            size="sm"
            value={estimatedReliability}
            onChange={(e) => {
              setEstimatedReliability(e.target.value as 'estimated' | 'insufficient_data' | '');
              setPage(1);
            }}
          >
            <option value="">Любая</option>
            <option value="estimated">Есть оценка</option>
            <option value="insufficient_data">Нет закупок</option>
          </FieldSelect>
          <div className="flex items-center justify-between gap-2">
            <FieldSelect size="sm" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="grossRevenue">Сорт: Gross выручка</option>
              <option value="factualGrossProfit">Сорт: Факт прибыль</option>
              <option value="estimatedGrossProfit">Сорт: Ориент. прибыль</option>
              <option value="factualMarginPct">Сорт: Факт маржа %</option>
              <option value="gmroiEstimated">Сорт: GMROI</option>
            </FieldSelect>
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </div>
        <div className="mt-2 flex items-center gap-4 text-[12px] text-[var(--text-secondary)]">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeExcluded}
              onChange={(e) => {
                setIncludeExcluded(e.target.checked);
                setPage(1);
              }}
            />
            Вкл. исключённые (Услуги/Ремонт)
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => {
                setIncludeArchived(e.target.checked);
                setPage(1);
              }}
            />
            Архив
          </label>
        </div>
      </SurfaceCard>

      <section className="space-y-2.5">
        <SectionTitle
          title="Маржинальность по товарам"
          meta={
            data
              ? `Всего SKU: ${formatInt(data.pagination.total)} · Стр. ${data.pagination.page} из ${data.pagination.totalPages}`
              : undefined
          }
        />
        <DataTable
          headers={
            <>
              <TableHeadCell>Товар / Категория</TableHeadCell>
              <TableHeadCell align="right">Net выручка</TableHeadCell>
              <TableHeadCell align="right">Факт покр.</TableHeadCell>
              <TableHeadCell align="right">Факт приб. / маржа</TableHeadCell>
              <TableHeadCell align="right">Ориент. покр.</TableHeadCell>
              <TableHeadCell align="right">Ориент. приб. / маржа</TableHeadCell>
              <TableHeadCell align="right">GMROI (факт / ор.)</TableHeadCell>
              {(canViewSales || canViewPurchases) && (
                <TableHeadCell align="right">Первичка</TableHeadCell>
              )}
            </>
          }
        >
          {!data || data.items.length === 0 ? (
            <TableEmptyRow colSpan={canViewSales || canViewPurchases ? 8 : 7}>
              Нет позиций по выбранным фильтрам
            </TableEmptyRow>
          ) : (
            data.items.map((item) => (
              <TableRow key={`${item.productId}:${item.warehouseId}`}>
                <TableCell>
                  <button
                    type="button"
                    onClick={() => onOpenProduct(item.productId)}
                    className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[200px] truncate block"
                    title={item.productName}
                  >
                      {item.productName}
                    </button>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {item.categoryName ?? '—'} · ABC {item.abcRevenueClass ?? '—'}
                    </div>
                  </TableCell>
                  <TableCell align="right" tabular emphasis>{formatMoney(item.netRevenue)}</TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {formatPct(item.factual.costCoverageRevenuePct, 1)}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {data.costVisible ? (
                      <>
                        <div>{formatMoney(item.factual.grossProfit)}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {formatPct(item.factual.marginPct, 1)} (нац. {formatPct(item.factual.markupPct, 1)})
                        </div>
                      </>
                    ) : (
                      'Скрыто'
                    )}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {formatPct(item.estimated.costCoverageRevenuePct, 1)}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {data.costVisible ? (
                      <>
                        <div>{formatMoney(item.estimated.grossProfit)}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {formatPct(item.estimated.marginPct, 1)}
                        </div>
                      </>
                    ) : (
                      'Скрыто'
                    )}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {data.costVisible
                      ? `${formatDec(item.gmroiFactual, 2)} / ${formatDec(item.gmroiEstimated, 2)}`
                      : 'Скрыто'}
                  </TableCell>
                  {(canViewSales || canViewPurchases) && (
                    <TableCell align="right">
                      <div className="inline-flex items-center gap-1">
                        {canViewSales && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => onNavigate(`/sales?product=${item.productId}`)}
                          >
                            Продажи
                          </Button>
                        )}
                        {canViewPurchases && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => onNavigate(`/purchases?product=${item.productId}`)}
                          >
                            Закупки
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))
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
