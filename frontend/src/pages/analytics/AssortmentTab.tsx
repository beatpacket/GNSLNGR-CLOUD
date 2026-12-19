import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  ABC_CLASSES,
  DEMAND_PATTERNS,
  DEMAND_SEGMENTS,
  STRATEGIC_ROLES,
  XYZ_CLASSES,
  type AbcClass,
  type AnalyticsAssortmentResponse,
  type CatalogCategoryOption,
  type DemandPattern,
  type DemandSegment,
  type StrategicRole,
  type XyzClass,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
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
  RELIABILITY_LABELS_RU,
  STRATEGIC_ROLE_LABELS_RU,
  XYZ_REASON_LABELS_RU,
  formatDec,
  formatInt,
  formatMoney,
  formatPct,
  formatQty,
  reliabilityTone,
} from './analyticsFormatters.ts';

interface AssortmentTabProps {
  categories: CatalogCategoryOption[];
  isOwnerOrAdmin: boolean;
  onOpenProduct: (productId: string) => void;
}

export function AssortmentTab({
  categories,
  isOwnerOrAdmin,
  onOpenProduct,
}: AssortmentTabProps) {
  const [abc, setAbc] = useState<AbcClass | ''>('');
  const [xyz, setXyz] = useState<XyzClass | 'unclassified' | ''>('');
  const [demandPattern, setDemandPattern] = useState<DemandPattern | ''>('');
  const [demandSegment, setDemandSegment] = useState<DemandSegment | ''>('');
  const [strategicRole, setStrategicRole] = useState<StrategicRole | ''>('');
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');
  const [includeExcluded, setIncludeExcluded] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sortBy, setSortBy] = useState('netRevenue');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AnalyticsAssortmentResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingRoleId, setUpdatingRoleId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getAnalyticsAssortment({
        abc: abc || undefined,
        xyz: xyz || undefined,
        demandPattern: demandPattern || undefined,
        demandSegment: demandSegment || undefined,
        strategicRole: strategicRole || undefined,
        categoryId: categoryId || undefined,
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
      setError(err instanceof Error ? err.message : 'Не удалось загрузить матрицу ассортимента');
    } finally {
      setLoading(false);
    }
  }, [
    abc,
    xyz,
    demandPattern,
    demandSegment,
    strategicRole,
    categoryId,
    search,
    includeExcluded,
    includeArchived,
    sortBy,
    page,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleQuickRoleChange = async (
    productId: string,
    newRole: StrategicRole,
    suggestedRole: StrategicRole | null,
  ) => {
    setUpdatingRoleId(productId);
    setActionMessage(null);
    try {
      await apiClient.updateProductStrategicRole(productId, {
        newRole,
        changeSource:
          suggestedRole === newRole ? 'algorithm_suggestion_accepted' : 'manual_expert',
        suggestedRole,
        reasonCode: 'assortment_matrix_inline',
        comment: null,
      });
      setActionMessage(`Стратегическая роль обновлена на «${STRATEGIC_ROLE_LABELS_RU[newRole]}»`);
      await load();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Не удалось обновить роль');
    } finally {
      setUpdatingRoleId(null);
    }
  };

  return (
    <div className="space-y-5">
      <SurfaceCard padding="sm" tone="lavender">
        <div className="text-[12px] text-[var(--text-secondary)]">
          <StatusText tone="info">Диагностический срез (BR-067)</StatusText> · Классы ABC и XYZ не
          являются автоматическими командами на вывод товара или закупку. Защищённые стратегические роли,
          нишевые позиции, новинки и длинный хвост сохраняются в ассортименте.
        </div>
      </SurfaceCard>

      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Охват ассортимента (12 мес.)</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.eligibleProductsCount)} SKU
            </div>
            <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
              Выручка: {formatMoney(data.summary.eligibleNetRevenue)} · Исключено:{' '}
              {formatInt(data.summary.excludedProductsCount)} ({formatMoney(data.summary.excludedNetRevenue)})
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Длинный хвост (Long Tail, класс C)</div>
            <div className="mt-1 text-[20px] font-semibold tracking-[-0.015em] tabular-nums">
              {formatInt(data.summary.longTailContribution.abcCCount)} SKU
            </div>
            <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
              Выручка C: {formatMoney(data.summary.longTailContribution.abcCNetRevenue)} (
              {formatPct(data.summary.longTailContribution.abcCSharePct, 1)}) · В чеках ≥ 2 поз.:{' '}
              {formatInt(data.summary.longTailContribution.abcCInMultiItemChecksCount)}
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <div className="text-[12px] text-[var(--text-muted)]">Стратегические роли</div>
            <div className="mt-1 text-[13px] text-[var(--text-primary)] tabular-nums">
              Ядро: {formatInt(data.summary.strategicRoleCounts.core)} · Стратег.:{' '}
              {formatInt(data.summary.strategicRoleCounts.strategic)} · Хвост:{' '}
              {formatInt(data.summary.strategicRoleCounts.long_tail)} · Сопут.:{' '}
              {formatInt(data.summary.strategicRoleCounts.complementary)}
            </div>
            <div className="mt-1 text-[12px] text-[var(--text-secondary)] tabular-nums">
              Сезон.: {formatInt(data.summary.strategicRoleCounts.seasonal)} · Эксперим.:{' '}
              {formatInt(data.summary.strategicRoleCounts.experimental)} · Обычн.:{' '}
              {formatInt(data.summary.strategicRoleCounts.standard)}
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* Interactive ABC x XYZ Matrix */}
      {data && (
        <SurfaceCard>
          <SectionTitle
            title="Матрица ABC × XYZ (клик по ячейке фильтрует таблицу)"
            action={
              abc || xyz ? (
                <button
                  type="button"
                  onClick={() => {
                    setAbc('');
                    setXyz('');
                    setPage(1);
                  }}
                  className="text-[12px] underline cursor-pointer"
                >
                  Сбросить выбор матрицы
                </button>
              ) : undefined
            }
          />
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-[var(--divider)] text-[var(--text-muted)]">
                  <th className="py-1.5 pr-3 font-normal">ABC \ XYZ</th>
                  <th className="py-1.5 px-3 font-normal">X (стабильный)</th>
                  <th className="py-1.5 px-3 font-normal">Y (умеренный)</th>
                  <th className="py-1.5 px-3 font-normal">Z (высоковар.)</th>
                  <th className="py-1.5 pl-3 font-normal">Без XYZ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)]">
                {ABC_CLASSES.map((abcCode) => (
                  <tr key={abcCode}>
                    <td className="py-2 pr-3 font-medium text-[var(--text-primary)]">Класс {abcCode}</td>
                    {(['X', 'Y', 'Z', null] as const).map((xyzCode) => {
                      const cell = data.summary.matrixAbcXyz.find(
                        (m) => m.abc === abcCode && m.xyz === xyzCode,
                      );
                      const isSelected =
                        abc === abcCode &&
                        (xyzCode === null ? xyz === 'unclassified' : xyz === xyzCode);
                      return (
                        <td key={xyzCode ?? 'unclassified'} className="py-1.5 px-2">
                          <button
                            type="button"
                            onClick={() => {
                              setAbc(abcCode);
                              setXyz(xyzCode ?? 'unclassified');
                              setPage(1);
                            }}
                            className={`w-full text-left p-2.5 rounded-[var(--radius-sm)] transition-colors duration-100 cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--accent-blue-bg)] border border-transparent'
                                : 'bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover-subtle)]'
                            }`}
                          >
                            <div className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                              {formatInt(cell?.count ?? 0)} SKU
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                              {formatMoney(cell?.netRevenue ?? 0)}
                            </div>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SurfaceCard>
      )}

      {/* Filters */}
      <SurfaceCard padding="sm" variant="subtle">
        <div className="grid grid-cols-1 md:grid-cols-4 lg:grid-cols-7 gap-3 items-end">
          <FieldInput
            label="Поиск SKU / названия"
            size="sm"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Название или артикул..."
          />
          <FieldSelect
            label="ABC"
            size="sm"
            value={abc}
            onChange={(e) => {
              setAbc(e.target.value as AbcClass | '');
              setPage(1);
            }}
          >
            <option value="">Все ABC</option>
            {ABC_CLASSES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="XYZ"
            size="sm"
            value={xyz}
            onChange={(e) => {
              setXyz(e.target.value as XyzClass | 'unclassified' | '');
              setPage(1);
            }}
          >
            <option value="">Все XYZ</option>
            {XYZ_CLASSES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
            <option value="unclassified">Без XYZ</option>
          </FieldSelect>
          <FieldSelect
            label="Паттерн спроса"
            size="sm"
            value={demandPattern}
            onChange={(e) => {
              setDemandPattern(e.target.value as DemandPattern | '');
              setPage(1);
            }}
          >
            <option value="">Все паттерны</option>
            {DEMAND_PATTERNS.map((p) => (
              <option key={p} value={p}>{DEMAND_PATTERN_LABELS_RU[p]}</option>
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
              <option key={s} value={s}>{DEMAND_SEGMENT_LABELS_RU[s]}</option>
            ))}
          </FieldSelect>
          <FieldSelect
            label="Роль"
            size="sm"
            value={strategicRole}
            onChange={(e) => {
              setStrategicRole(e.target.value as StrategicRole | '');
              setPage(1);
            }}
          >
            <option value="">Все роли</option>
            {STRATEGIC_ROLES.map((r) => (
              <option key={r} value={r}>{STRATEGIC_ROLE_LABELS_RU[r]}</option>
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
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.name}</option>
            ))}
          </FieldSelect>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--text-secondary)]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeExcluded}
                onChange={(e) => {
                  setIncludeExcluded(e.target.checked);
                  setPage(1);
                }}
              />
              Показать исключённые (Услуги/Ремонт)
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
              Включая архивные SKU
            </label>
            <FieldSelect
              size="sm"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="netRevenue">Сорт: Net выручка</option>
              <option value="netQty">Сорт: Net кол-во</option>
              <option value="totalChecksCount">Сорт: Чеков</option>
              <option value="multiItemChecksShare">Сорт: Доля совместных чеков</option>
              <option value="adi">Сорт: ADI</option>
            </FieldSelect>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>
      </SurfaceCard>

      {actionMessage && (
        <SurfaceCard padding="sm">
          <span className="text-[12px] text-[var(--text-secondary)]">{actionMessage}</span>
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      <section className="space-y-2.5">
        <SectionTitle
          title="Реестр SKU по матрице ABC/XYZ"
          meta={
            data
              ? `Всего: ${formatInt(data.pagination.total)} · Стр. ${data.pagination.page} из ${data.pagination.totalPages}`
              : undefined
          }
        />
        <DataTable
          headers={
            <>
              <TableHeadCell>Товар / Категория</TableHeadCell>
              <TableHeadCell>ABC</TableHeadCell>
              <TableHeadCell>XYZ</TableHeadCell>
              <TableHeadCell>Спрос</TableHeadCell>
              <TableHeadCell align="right">Net выручка</TableHeadCell>
              <TableHeadCell align="right">Доля</TableHeadCell>
              <TableHeadCell align="right">Чеки</TableHeadCell>
              <TableHeadCell>Роль</TableHeadCell>
              <TableHeadCell>Надёжность</TableHeadCell>
            </>
          }
        >
          {!data || data.items.length === 0 ? (
            <TableEmptyRow colSpan={9}>Нет позиций по заданным фильтрам</TableEmptyRow>
          ) : (
            data.items.map((item) => (
              <TableRow key={item.productId}>
                <TableCell>
                  <button
                    type="button"
                    onClick={() => onOpenProduct(item.productId)}
                    className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[205px] truncate block"
                    title={item.productName}
                  >
                    {item.productName}
                  </button>
                  <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[205px]">
                    {item.sku ? `${item.sku} · ` : ''}{item.categoryName ?? 'Без категории'}
                  </div>
                </TableCell>
                <TableCell tabular>
                  {item.abcRevenueClass ?? '—'} / {item.abcProfitClass ?? '—'}
                </TableCell>
                <TableCell>
                  <span title={XYZ_REASON_LABELS_RU[item.xyzReason]}>
                    {item.xyzClass ?? '—'}{' '}
                    <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      {item.cvOosAdjusted ? `(${formatDec(item.cvOosAdjusted, 2)})` : ''}
                    </span>
                  </span>
                </TableCell>
                <TableCell tone="secondary">
                  {item.demandPattern} · {item.demandSegment}
                </TableCell>
                <TableCell align="right" tabular emphasis>{formatMoney(item.netRevenue)}</TableCell>
                <TableCell align="right" tabular tone="secondary">{formatPct(item.revenueSharePct, 2)}</TableCell>
                <TableCell align="right" tabular>{formatInt(item.totalChecksCount)}</TableCell>
                <TableCell>
                  {isOwnerOrAdmin ? (
                    <select
                      value={item.strategicRole}
                      disabled={updatingRoleId === item.productId}
                      onChange={(e) =>
                        void handleQuickRoleChange(
                          item.productId,
                          e.target.value as StrategicRole,
                          item.suggestedStrategicRole,
                        )
                      }
                      className="h-7 px-2 max-w-[126px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12px] text-[var(--text-primary)] cursor-pointer"
                    >
                      {STRATEGIC_ROLES.map((r) => (
                        <option key={r} value={r}>{STRATEGIC_ROLE_LABELS_RU[r]}</option>
                      ))}
                    </select>
                  ) : (
                    <span>{STRATEGIC_ROLE_LABELS_RU[item.strategicRole]}</span>
                  )}
                  {item.suggestedStrategicRole && item.suggestedStrategicRole !== item.strategicRole && (
                    <div
                      className="text-[11px] text-[var(--text-muted)] max-w-[136px] truncate"
                      title={`Предлож.: ${STRATEGIC_ROLE_LABELS_RU[item.suggestedStrategicRole]}`}
                    >
                      Предлож.: {STRATEGIC_ROLE_LABELS_RU[item.suggestedStrategicRole]}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  <StatusText tone={reliabilityTone(item.reliabilityStatus)}>
                    {RELIABILITY_LABELS_RU[item.reliabilityStatus]}
                  </StatusText>
                </TableCell>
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
              <Button
                size="sm"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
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
