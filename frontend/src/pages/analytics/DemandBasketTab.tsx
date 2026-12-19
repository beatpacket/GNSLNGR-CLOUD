import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  DEMAND_PATTERNS,
  DEMAND_SEGMENTS,
  type AnalyticsAssortmentResponse,
  type AnalyticsBasketPairsResponse,
  type AnalyticsBasketSummaryResponse,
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
  formatDec,
  formatInt,
  formatMoney,
  formatPct,
  formatQty,
} from './analyticsFormatters.ts';

interface DemandBasketTabProps {
  onOpenProduct: (productId: string) => void;
}

export function DemandBasketTab({ onOpenProduct }: DemandBasketTabProps) {
  const [assortmentSummary, setAssortmentSummary] = useState<AnalyticsAssortmentResponse | null>(null);
  const [basketSummary, setBasketSummary] = useState<AnalyticsBasketSummaryResponse | null>(null);
  const [pairs, setPairs] = useState<AnalyticsBasketPairsResponse | null>(null);

  const [preset, setPreset] = useState<'jager' | undefined>(undefined);
  const [companionOos, setCompanionOos] = useState<'true' | 'false' | 'unknown' | ''>('');
  const [hideLowSupport, setHideLowSupport] = useState(true);
  const [minCoChecks, setMinCoChecks] = useState('2');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('coPurchaseChecksCount');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);

  const loadMeta = useCallback(async () => {
    setMetaError(null);
    try {
      const [aRes, bRes] = await Promise.all([
        apiClient.getAnalyticsAssortment({ pageSize: 1 }),
        apiClient.getAnalyticsBasketSummary(),
      ]);
      setAssortmentSummary(aRes);
      setBasketSummary(bRes);
    } catch (err) {
      setMetaError(
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить сводку структуры спроса и совместных покупок',
      );
    }
  }, []);

  const loadPairs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const parsedMin = Number(minCoChecks);
      const res = await apiClient.getAnalyticsBasketPairs({
        preset,
        companionOos: companionOos || undefined,
        hideLowSupport,
        minCoChecks: Number.isFinite(parsedMin) && parsedMin >= 1 ? parsedMin : undefined,
        search: search.trim() || undefined,
        sortBy,
        sortDir: 'desc',
        page,
        pageSize: 30,
      });
      setPairs(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить товарные связи');
    } finally {
      setLoading(false);
    }
  }, [preset, companionOos, hideLowSupport, minCoChecks, search, sortBy, page]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadPairs();
  }, [loadPairs]);

  return (
    <div className="space-y-5">
      {metaError && (
        <SurfaceCard padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusText tone="error">{metaError}</StatusText>
            <Button size="sm" variant="secondary" onClick={() => void loadMeta()}>
              Повторить
            </Button>
          </div>
        </SurfaceCard>
      )}

      {/* Syntetos-Boylan Demand Structure */}
      {assortmentSummary && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <SurfaceCard>
            <SectionTitle title="Паттерны спроса (Syntetos–Boylan: ADI / CV²)" />
            <div className="mt-2">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Паттерн</TableHeadCell>
                    <TableHeadCell align="right">SKU</TableHeadCell>
                  </>
                }
              >
                {DEMAND_PATTERNS.map((pattern) => (
                  <TableRow key={pattern}>
                    <TableCell>{DEMAND_PATTERN_LABELS_RU[pattern]}</TableCell>
                    <TableCell align="right" tabular emphasis>
                      {formatInt(assortmentSummary.summary.demandPatternCounts[pattern])}
                    </TableCell>
                  </TableRow>
                ))}
              </DataTable>
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle title="Сегменты прогнозирования (S0–S4)" />
            <div className="mt-2">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Сегмент</TableHeadCell>
                    <TableHeadCell align="right">SKU</TableHeadCell>
                  </>
                }
              >
                {DEMAND_SEGMENTS.map((seg) => (
                  <TableRow key={seg}>
                    <TableCell>{DEMAND_SEGMENT_LABELS_RU[seg]}</TableCell>
                    <TableCell align="right" tabular emphasis>
                      {formatInt(assortmentSummary.summary.demandSegmentCounts[seg])}
                    </TableCell>
                  </TableRow>
                ))}
              </DataTable>
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* Permanent non-compatibility disclaimer */}
      <SurfaceCard padding="sm" tone="amber">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusText tone="warn">
            {basketSummary?.compatibilityDisclaimer ??
              'Статистически покупают вместе (stat_bought_together). НЕ является технической совместимостью или взаимозаменяемостью товаров.'}
          </StatusText>
          {basketSummary && (
            <span className="text-[12px] text-[var(--text-secondary)] tabular-nums">
              Чеков ≥ 2 поз.: {formatInt(basketSummary.stats.totalMultiItemChecks)} из{' '}
              {formatInt(basketSummary.stats.totalCleanChecks)} (
              {formatPct(basketSummary.stats.multiItemChecksSharePct, 1)}) · Пар:{' '}
              {formatInt(basketSummary.stats.directedPairsCount)} · Сопут. OOS:{' '}
              {formatInt(basketSummary.stats.oosCompanionsPairsCount)}
            </span>
          )}
        </div>
      </SurfaceCard>

      {/* Market Basket Filters + Preset Jager */}
      <SurfaceCard padding="sm" variant="subtle">
        <div className="flex flex-wrap items-end gap-3 justify-between">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 flex-1">
            <FieldInput
              label="Поиск якоря или сопут."
              size="sm"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Егерь, пули, насос..."
            />
            <FieldSelect
              label="Наличие сопутствующего"
              size="sm"
              value={companionOos}
              onChange={(e) => {
                setCompanionOos(e.target.value as 'true' | 'false' | 'unknown' | '');
                setPage(1);
              }}
            >
              <option value="">Любое</option>
              <option value="true">Сопутствующий OOS (нет в наличии)</option>
              <option value="false">Сопутствующий в наличии</option>
              <option value="unknown">Остаток неизвестен</option>
            </FieldSelect>
            <FieldInput
              label="Мин. совместных чеков"
              size="sm"
              type="number"
              min={1}
              value={minCoChecks}
              onChange={(e) => {
                setMinCoChecks(e.target.value);
                setPage(1);
              }}
            />
            <FieldSelect
              label="Сортировка"
              size="sm"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="coPurchaseChecksCount">По совместным чекам</option>
              <option value="confidence">По Confidence</option>
              <option value="lift">По Lift</option>
              <option value="companionRevenueTotal">По выручке сопутствующего</option>
            </FieldSelect>
            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={hideLowSupport}
                  onChange={(e) => {
                    setHideLowSupport(e.target.checked);
                    setPage(1);
                  }}
                />
                Скрыть low support
              </label>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant={preset === 'jager' ? 'primary' : 'secondary'}
              onClick={() => {
                setPreset((p) => (p === 'jager' ? undefined : 'jager'));
                setPage(1);
              }}
            >
              Винтовки «Егерь» и аналоги
              {basketSummary ? ` (${formatInt(basketSummary.stats.jagerDirectedPairsCount)})` : ''}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void loadMeta();
                void loadPairs();
              }}
              disabled={loading}
            >
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </div>
      </SurfaceCard>

      {error && (
        <SurfaceCard>
          <StatusText tone="error">{error}</StatusText>
        </SurfaceCard>
      )}

      <SurfaceCard>
        <SectionTitle
          title="Товарные связи (Market Basket: stat_bought_together)"
          meta={
            pairs
              ? `Найдено связей: ${formatInt(pairs.pagination.total)} · Стр. ${pairs.pagination.page} из ${pairs.pagination.totalPages}`
              : undefined
          }
        />
        <div className="mt-2">
          <DataTable
            headers={
              <>
                <TableHeadCell>Якорный товар</TableHeadCell>
                <TableHeadCell>Сопутствующий товар</TableHeadCell>
                <TableHeadCell align="right">Вместе чеков</TableHeadCell>
                <TableHeadCell align="right">Confidence</TableHeadCell>
                <TableHeadCell align="right">Lift</TableHeadCell>
                <TableHeadCell align="right">Выручка сопут.</TableHeadCell>
                <TableHeadCell>Наличие сопут.</TableHeadCell>
              </>
            }
          >
            {!pairs || pairs.items.length === 0 ? (
              <TableEmptyRow colSpan={7}>Нет товарных пар по выбранным фильтрам</TableEmptyRow>
            ) : (
              pairs.items.map((pair) => (
                <TableRow key={`${pair.anchorProductId}:${pair.companionProductId}`}>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => onOpenProduct(pair.anchorProductId)}
                      className="text-left font-medium text-[var(--text-primary)] hover:underline cursor-pointer max-w-[230px] truncate block"
                      title={pair.anchorProductName}
                    >
                      {pair.anchorProductName}
                    </button>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {pair.anchorCategoryName ?? '—'} · чек.: {formatInt(pair.anchorChecksCount)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => onOpenProduct(pair.companionProductId)}
                      className="text-left text-[var(--text-primary)] hover:underline cursor-pointer max-w-[230px] truncate block"
                      title={pair.companionProductName}
                    >
                      {pair.companionProductName}
                    </button>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {pair.companionCategoryName ?? '—'}
                      {pair.lowSupportFlag ? ' · low_support' : ''}
                    </div>
                  </TableCell>
                  <TableCell align="right" tabular emphasis>{formatInt(pair.coPurchaseChecksCount)}</TableCell>
                  <TableCell align="right" tabular>{formatPct(Number(pair.confidence) * 100, 1)}</TableCell>
                  <TableCell align="right" tabular>{formatDec(pair.lift, 2)}</TableCell>
                  <TableCell align="right" tabular>{formatMoney(pair.companionRevenueTotal)}</TableCell>
                  <TableCell>
                    {pair.companionInStockNow === true ? (
                      <StatusText tone="ok">В наличии ({formatQty(pair.companionCurrentQty)})</StatusText>
                    ) : pair.companionInStockNow === false ? (
                      <StatusText tone="error">Нет в наличии (OOS)</StatusText>
                    ) : (
                      <StatusText tone="neutral">н/д</StatusText>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </div>

        {pairs && pairs.pagination.totalPages > 1 && (
          <div className="mt-3 flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span className="tabular-nums">
              Страница {pairs.pagination.page} из {pairs.pagination.totalPages}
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
                disabled={page >= pairs.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Далее
              </Button>
            </div>
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
