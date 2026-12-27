import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Minus,
  Package,
  PackageMinus,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { SalesProductSearchItemDto, WarehouseRecordDto } from '../../../../shared/index.ts';
import { apiClient } from '../../services/api.ts';
import { ICON_STROKE } from '../ui/Primitives.tsx';

interface WriteOffLine {
  productId: string;
  name: string;
  sku: string | null;
  unit: string;
  imageUrl: string | null;
  availableQty: number | null;
  isStockUnknown: boolean;
  qty: number;
}

const REASON_PRESETS = [
  'Хознужды магазина',
  'Витрина / демо',
  'Брак / порча',
  'Ремонт / мастерская',
] as const;

function formatUnitRu(unit: string | null | undefined): string {
  const u = (unit ?? '').trim().toLowerCase();
  if (!u || u === 'pcs' || u === 'pc' || u === 'шт' || u === 'шт.') return 'шт.';
  return unit ?? 'шт.';
}

function formatQtyCompact(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
}

export interface StoreWriteOffModalProps {
  open: boolean;
  onClose: () => void;
  onCompleted?: () => void;
  initialWarehouses?: WarehouseRecordDto[];
}

export function StoreWriteOffModal({
  open,
  onClose,
  onCompleted,
  initialWarehouses,
}: StoreWriteOffModalProps) {
  const [warehouses, setWarehouses] = useState<WarehouseRecordDto[]>(initialWarehouses ?? []);
  const [warehouseId, setWarehouseId] = useState<string>('');
  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState<SalesProductSearchItemDto[]>([]);
  const [searching, setSearching] = useState(false);

  const [lines, setLines] = useState<WriteOffLine[]>([]);
  const [reason, setReason] = useState<string>('Хознужды магазина');
  const [note, setNote] = useState('');
  const [confirmNegativeStock, setConfirmNegativeStock] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completedDocNumber, setCompletedDocNumber] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Sync provided warehouses or load them when modal opens
  useEffect(() => {
    if (!open) return;
    setError(null);
    setCompletedDocNumber(null);

    const activeProvided = (initialWarehouses ?? []).filter((w) => w.isActive);
    if (activeProvided.length > 0) {
      setWarehouses(activeProvided);
      setWarehouseId((prev) =>
        prev && activeProvided.some((w) => w.id === prev) ? prev : activeProvided[0]!.id,
      );
      return;
    }

    let cancelled = false;
    apiClient
      .getWarehouses()
      .then((res) => {
        if (cancelled) return;
        const active = res.items.filter((w) => w.isActive);
        const list = active.length > 0 ? active : res.items;
        setWarehouses(list);
        if (list.length > 0) {
          setWarehouseId((prev) => (prev && list.some((w) => w.id === prev) ? prev : list[0]!.id));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Не удалось загрузить склады');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, initialWarehouses]);

  // Autofocus search input when opened
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 50);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, submitting, onClose]);

  // Instant forgiving search via POS search endpoint
  useEffect(() => {
    if (!open || !warehouseId) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiClient.searchPosProducts({
          warehouseId,
          q: searchText.trim() || undefined,
          limit: 12,
        });
        if (!cancelled) {
          setSearchResults(res.items);
        }
      } catch {
        if (!cancelled) {
          setSearchResults([]);
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, warehouseId, searchText]);

  const hasShortage = useMemo(
    () =>
      lines.some(
        (l) =>
          l.isStockUnknown ||
          l.availableQty === null ||
          l.qty > l.availableQty,
      ),
    [lines],
  );

  const totalUnits = useMemo(
    () => lines.reduce((sum, l) => sum + l.qty, 0),
    [lines],
  );

  if (!open) return null;

  const addProduct = (item: SalesProductSearchItemDto) => {
    setError(null);
    setCompletedDocNumber(null);
    const rawQty = item.physicalQty ?? item.ledgerQty;
    const avail = rawQty !== null && rawQty !== undefined ? Number.parseFloat(rawQty) : null;
    setLines((prev) => {
      const existing = prev.find((l) => l.productId === item.id);
      if (existing) {
        return prev.map((l) =>
          l.productId === item.id ? { ...l, qty: l.qty + 1 } : l,
        );
      }
      return [
        ...prev,
        {
          productId: item.id,
          name: item.name,
          sku: item.sku,
          unit: item.unit,
          imageUrl: item.primaryImageUrl ?? null,
          availableQty: Number.isFinite(avail ?? NaN) ? avail : null,
          isStockUnknown: item.isStockUnknown,
          qty: 1,
        },
      ];
    });
  };

  const updateLineQty = (productId: string, nextQty: number) => {
    if (!Number.isFinite(nextQty)) return;
    if (nextQty <= 0) {
      setLines((prev) => prev.filter((l) => l.productId !== productId));
      return;
    }
    setLines((prev) =>
      prev.map((l) => (l.productId === productId ? { ...l, qty: nextQty } : l)),
    );
  };

  const removeLine = (productId: string) => {
    setLines((prev) => prev.filter((l) => l.productId !== productId));
  };

  const resetForm = () => {
    setLines([]);
    setSearchText('');
    setNote('');
    setConfirmNegativeStock(false);
    setError(null);
    setCompletedDocNumber(null);
    window.setTimeout(() => searchInputRef.current?.focus(), 40);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!warehouseId) {
      setError('Выберите склад для списания.');
      return;
    }
    if (lines.length === 0) {
      setError('Добавьте хотя бы один товар для списания.');
      return;
    }
    if (hasShortage && !confirmNegativeStock) {
      setError('По части позиций остаток меньше списываемого. Подтвердите списание в минус.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const created = await apiClient.createWarehouseAdjustment({
        warehouseId,
        adjustmentKind: 'write_off',
        reason: reason.trim() || 'Списание для нужд магазина',
        note: note.trim() || undefined,
        items: lines.map((l) => ({
          productId: l.productId,
          qtyDelta: (-Math.abs(l.qty)).toFixed(3),
        })),
      });

      const posted = await apiClient.postWarehouseDocument(
        'stock_adjustment',
        created.id,
        { confirmNegativeStock: hasShortage ? true : confirmNegativeStock },
      );

      setCompletedDocNumber(posted.document.documentNumber);
      setLines([]);
      setNote('');
      setConfirmNegativeStock(false);
      onCompleted?.();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось провести списание со склада.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="store-writeoff-title"
    >
      <div
        className="fixed inset-0 bg-[var(--bg-backdrop)]"
        onClick={() => !submitting && onClose()}
        aria-hidden="true"
      />

      <div className="relative z-10 w-full max-w-[640px] max-h-[90vh] flex flex-col rounded-[14px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#181b21] shadow-[var(--shadow-popover)] overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#eef0f3] dark:border-[#252a33] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-[8px] bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 inline-flex items-center justify-center shrink-0">
              <PackageMinus className="w-4 h-4" strokeWidth={ICON_STROKE} />
            </span>
            <div className="min-w-0">
              <h2
                id="store-writeoff-title"
                className="text-[15px] font-semibold text-[#15171a] dark:text-[#f2f4f7] leading-tight"
              >
                Списание товаров для нужд магазина
              </h2>
              <p className="text-[12px] text-[#7a828c] dark:text-[#868e99]">
                Найдите товар, укажите количество и сразу спишите со склада
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Закрыть"
            className="w-8 h-8 rounded-[8px] inline-flex items-center justify-center text-[#8a9197] hover:text-[#15171a] dark:hover:text-white hover:bg-[#f3f4f6] dark:hover:bg-[#232730] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {completedDocNumber && (
              <div className="rounded-[10px] border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-[13px] text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" strokeWidth={ICON_STROKE} />
                  <span>
                    Списание проведено · документ{' '}
                    <strong className="font-semibold">{completedDocNumber}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-[12px] font-medium text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer shrink-0"
                >
                  Списать ещё
                </button>
              </div>
            )}

            {error && (
              <div className="rounded-[10px] border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-rose-700 dark:text-rose-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
                <span>{error}</span>
              </div>
            )}

            {/* Warehouse selector (only if >1 warehouse) */}
            {warehouses.length > 1 && (
              <div className="flex items-center gap-2.5">
                <label
                  htmlFor="writeoff-warehouse"
                  className="text-[12px] font-medium text-[#5c636c] dark:text-[#9aa1aa] shrink-0"
                >
                  Склад:
                </label>
                <select
                  id="writeoff-warehouse"
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                  className="h-9 flex-1 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] px-2.5 text-[13px] text-[#15171a] dark:text-[#eef0f3]"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Product Search */}
            <div className="space-y-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8a9197]"
                  strokeWidth={ICON_STROKE}
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Поиск товара по названию, артикулу или штрихкоду..."
                  className="w-full h-11 pl-10 pr-9 rounded-[10px] border border-[#d6dae0] dark:border-[#2e3440] bg-[#fafbfc] dark:bg-[#14171c] text-[14px] text-[#15171a] dark:text-[#eef0f3] placeholder:text-[#9aa1aa] focus:bg-white dark:focus:bg-[#181b21] focus:border-[#17191d] dark:focus:border-[#eef0f3] focus:outline-none transition-colors"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText('')}
                    aria-label="Очистить поиск"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full inline-flex items-center justify-center text-[#8a9197] hover:text-[#15171a] dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </button>
                )}
              </div>

              {/* Quick search results list */}
              <div className="rounded-[10px] border border-[#eceef0] dark:border-[#252a33] divide-y divide-[#f2f3f5] dark:divide-[#22262e] max-h-[210px] overflow-y-auto bg-white dark:bg-[#15181e]">
                {searching && searchResults.length === 0 ? (
                  <div className="py-5 text-center text-[12px] text-[#8a9197]">
                    Поиск товаров…
                  </div>
                ) : searchResults.length === 0 ? (
                  <div className="py-5 text-center text-[12px] text-[#8a9197]">
                    {searchText.trim()
                      ? `По запросу «${searchText.trim()}» ничего не найдено`
                      : 'Начните вводить название или артикул товара'}
                  </div>
                ) : (
                  searchResults.map((item) => {
                    const addedLine = lines.find((l) => l.productId === item.id);
                    const rawQty = item.physicalQty ?? item.ledgerQty;
                    const availNum =
                      rawQty !== null && rawQty !== undefined ? Number.parseFloat(rawQty) : null;
                    const unitRu = formatUnitRu(item.unit);

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => addProduct(item)}
                        className="w-full px-3 py-2 flex items-center gap-3 text-left hover:bg-[#f6f7f9] dark:hover:bg-[#1f232b] transition-colors cursor-pointer"
                      >
                        {item.primaryImageUrl ? (
                          <img
                            src={item.primaryImageUrl}
                            alt=""
                            className="w-9 h-9 rounded-[6px] object-cover bg-[#f4f5f7] dark:bg-[#232730] shrink-0"
                          />
                        ) : (
                          <span className="w-9 h-9 rounded-[6px] bg-[#f4f5f7] dark:bg-[#232730] text-[#9aa1aa] inline-flex items-center justify-center shrink-0">
                            <Package className="w-4 h-4" strokeWidth={ICON_STROKE} />
                          </span>
                        )}

                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium text-[#15171a] dark:text-[#eef0f3] truncate">
                            {item.name}
                          </div>
                          <div className="text-[11.5px] text-[#7a828c] dark:text-[#868e99] flex items-center gap-2 tabular-nums">
                            {item.sku && <span>{item.sku}</span>}
                            <span>
                              Остаток:{' '}
                              <strong
                                className={
                                  availNum !== null && availNum > 0
                                    ? 'font-medium text-[#2e3338] dark:text-[#d6dae1]'
                                    : 'font-medium text-rose-600 dark:text-rose-400'
                                }
                              >
                                {item.isStockUnknown
                                  ? 'неизвестен'
                                  : `${formatQtyCompact(availNum)} ${unitRu}`}
                              </strong>
                            </span>
                          </div>
                        </div>

                        <span
                          className={`h-8 px-2.5 rounded-[7px] inline-flex items-center gap-1 text-[12px] font-medium shrink-0 ${
                            addedLine
                              ? 'bg-[#17191d] dark:bg-[#eef0f3] text-white dark:text-[#15171a]'
                              : 'bg-[#f2f3f5] dark:bg-[#232730] text-[#1f2326] dark:text-[#eef0f3]'
                          }`}
                        >
                          <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                          {addedLine ? `${addedLine.qty} ${unitRu}` : 'Выбрать'}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Selected lines to write off */}
            {lines.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[12px] font-medium text-[#5c636c] dark:text-[#9aa1aa]">
                  <span>Выбрано к списанию ({lines.length})</span>
                  <button
                    type="button"
                    onClick={() => setLines([])}
                    className="text-[11.5px] text-[#8a9197] hover:text-rose-600 cursor-pointer"
                  >
                    Очистить список
                  </button>
                </div>

                <div className="rounded-[10px] border border-[#e3e6ea] dark:border-[#2a2f39] divide-y divide-[#eef0f3] dark:divide-[#252a33] bg-[#fafbfc] dark:bg-[#14171c]">
                  {lines.map((line) => {
                    const unitRu = formatUnitRu(line.unit);
                    const afterQty =
                      line.availableQty !== null ? line.availableQty - line.qty : null;
                    const over =
                      line.isStockUnknown ||
                      afterQty === null ||
                      afterQty < 0;

                    return (
                      <div
                        key={line.productId}
                        className="px-3 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-[#15171a] dark:text-[#eef0f3] truncate">
                            {line.name}
                          </div>
                          <div className="text-[11.5px] text-[#7a828c] dark:text-[#868e99] tabular-nums">
                            {line.availableQty !== null
                              ? `Остаток: ${formatQtyCompact(line.availableQty)} → ${formatQtyCompact(afterQty)} ${unitRu}`
                              : 'Остаток неизвестен'}
                            {over && (
                              <span className="ml-2 text-amber-600 dark:text-amber-400 font-medium">
                                уйдёт в минус
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => updateLineQty(line.productId, line.qty - 1)}
                            aria-label="Уменьшить количество"
                            className="w-9 h-9 rounded-[8px] border border-[#d6dae0] dark:border-[#2e3440] bg-white dark:bg-[#1c1f26] hover:bg-[#f2f3f5] dark:hover:bg-[#262b35] inline-flex items-center justify-center text-[#15171a] dark:text-[#eef0f3] cursor-pointer"
                          >
                            <Minus className="w-4 h-4" strokeWidth={2} />
                          </button>
                          <input
                            type="number"
                            min={1}
                            step="any"
                            value={line.qty}
                            onChange={(e) => {
                              const parsed = Number.parseFloat(e.target.value);
                              if (Number.isFinite(parsed) && parsed > 0) {
                                updateLineQty(line.productId, parsed);
                              }
                            }}
                            aria-label="Количество к списанию"
                            className="w-16 h-9 text-center rounded-[8px] border border-[#d6dae0] dark:border-[#2e3440] bg-white dark:bg-[#1c1f26] text-[14px] font-semibold tabular-nums text-[#15171a] dark:text-[#eef0f3]"
                          />
                          <button
                            type="button"
                            onClick={() => updateLineQty(line.productId, line.qty + 1)}
                            aria-label="Увеличить количество"
                            className="w-9 h-9 rounded-[8px] border border-[#d6dae0] dark:border-[#2e3440] bg-white dark:bg-[#1c1f26] hover:bg-[#f2f3f5] dark:hover:bg-[#262b35] inline-flex items-center justify-center text-[#15171a] dark:text-[#eef0f3] cursor-pointer"
                          >
                            <Plus className="w-4 h-4" strokeWidth={2} />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeLine(line.productId)}
                            aria-label="Убрать позицию"
                            className="w-9 h-9 rounded-[8px] inline-flex items-center justify-center text-[#8a9197] hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" strokeWidth={ICON_STROKE} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Reason presets + optional comment */}
            <div className="space-y-2.5 pt-1">
              <div className="text-[12px] font-medium text-[#5c636c] dark:text-[#9aa1aa]">
                Причина списания
              </div>
              <div className="flex flex-wrap gap-1.5">
                {REASON_PRESETS.map((preset) => {
                  const active = reason === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setReason(preset)}
                      className={`h-8 px-3 rounded-[8px] text-[12px] font-medium border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#17191d] dark:bg-[#eef0f3] text-white dark:text-[#15171a] border-transparent'
                          : 'bg-white dark:bg-[#14171c] text-[#4a4f55] dark:text-[#c5cad2] border-[#e3e6ea] dark:border-[#2a2f39] hover:border-[#b8bec7]'
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Комментарий (необязательно), например: для тира / витрины"
                className="w-full h-9 px-3 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[12.5px] text-[#15171a] dark:text-[#eef0f3] placeholder:text-[#9aa1aa] focus:border-[#17191d] dark:focus:border-[#eef0f3] focus:outline-none"
              />
            </div>

            {hasShortage && (
              <label className="flex items-center gap-2.5 p-3 rounded-[10px] bg-amber-50 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmNegativeStock}
                  onChange={(e) => setConfirmNegativeStock(e.target.checked)}
                  className="w-4 h-4 rounded accent-amber-600"
                />
                <span className="text-[12.5px] font-medium text-amber-800 dark:text-amber-200">
                  Подтвердить списание при нехватке или неизвестном остатке
                </span>
              </label>
            )}
          </div>

          {/* Footer */}
          <div className="px-5 py-3.5 border-t border-[#eef0f3] dark:border-[#252a33] bg-[#fafbfc] dark:bg-[#15181e] flex items-center justify-between gap-3 shrink-0">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="h-10 px-4 rounded-[9px] border border-[#d6dae0] dark:border-[#2e3440] bg-white dark:bg-[#1c1f26] text-[13px] font-medium text-[#4a4f55] dark:text-[#c5cad2] hover:bg-[#f2f3f5] dark:hover:bg-[#262b35] cursor-pointer"
            >
              Закрыть
            </button>

            <button
              type="submit"
              disabled={submitting || lines.length === 0}
              className="h-10 px-5 rounded-[9px] bg-[#17191d] dark:bg-[#eef0f3] text-white dark:text-[#15171a] text-[13.5px] font-semibold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-2 cursor-pointer transition-opacity"
            >
              <PackageMinus className="w-4 h-4" strokeWidth={2} />
              <span>
                {submitting
                  ? 'Списываем…'
                  : lines.length > 0
                    ? `Списать (${formatQtyCompact(totalUnits)} ед.)`
                    : 'Списать со склада'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
