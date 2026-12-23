import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  computeReturnLinePricing,
  computeReturnTotal,
  type ReturnDetailDto,
  type ReturnItemCondition,
  type ReturnReasonCode,
  type ReturnRefundMethodSummary,
  type ReturnRestockDecision,
  type ReturnSaleSearchItemDto,
  type ReturnableSaleDetailDto,
  type SalesCustomerSearchItemDto,
  type SalesProductSearchItemDto,
  type WarehouseRecordDto,
} from '../../../../shared/index.ts';
import {
  Button,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SegmentedTabs,
  StatusText,
} from '../../components/ui/Primitives.tsx';
import { ApiClientError, apiClient } from '../../services/api.ts';

interface ReturnEditorModalProps {
  mode: 'create' | 'edit';
  initial?: ReturnDetailDto | null;
  initialSaleId?: string | null;
  warehouses: WarehouseRecordDto[];
  canReturnWithoutSale: boolean;
  canOverridePrice: boolean;
  onClose: () => void;
  onSaved: (doc: ReturnDetailDto) => void;
  onReloadRequested?: () => void;
}

interface DraftReturnLine {
  localId: string;
  selected: boolean;
  originalSaleItemId: string | null;
  productId: string;
  productName: string;
  sku: string | null;
  unit: string;
  soldQty: string | null;
  remainingQty: string | null;
  remainingRefundableAmount: string | null;
  defaultUnitPrice: string | null;
  qty: string;
  unitPrice: string;
  itemCondition: ReturnItemCondition;
  restockDecision: ReturnRestockDecision;
  note: string;
}

const MONEY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatMoney(val: string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number.parseFloat(val);
  return Number.isFinite(n) ? `${MONEY_FMT.format(n)} ₽` : '—';
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function toDatetimeLocalValue(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ReturnEditorModal({
  mode,
  initial,
  initialSaleId,
  warehouses,
  canReturnWithoutSale,
  canOverridePrice,
  onClose,
  onSaved,
  onReloadRequested,
}: ReturnEditorModalProps) {
  const activeWarehouses = useMemo(() => warehouses.filter((w) => w.isActive), [warehouses]);
  const idempotencyKeyRef = useRef<string>(mode === 'create' ? generateId('ret') : '');

  const initialLinkMode: 'with_sale' | 'without_sale' =
    mode === 'edit'
      ? initial?.originalSaleId
        ? 'with_sale'
        : 'without_sale'
      : 'with_sale';

  const [linkMode, setLinkMode] = useState<'with_sale' | 'without_sale'>(initialLinkMode);
  const [warehouseId, setWarehouseId] = useState<string>(
    initial?.warehouseId ?? activeWarehouses[0]?.id ?? warehouses[0]?.id ?? '',
  );
  const [refundMethod, setRefundMethod] = useState<string>(
    initial?.refundMethodSummary ?? 'card',
  );
  const [reasonCode, setReasonCode] = useState<string>(initial?.reasonCode ?? '');
  const [reasonNote, setReasonNote] = useState<string>(initial?.reasonNote ?? '');
  const [returnedAtLocal, setReturnedAtLocal] = useState<string>(
    toDatetimeLocalValue(initial?.returnedAt),
  );

  // Linked sale lookup
  const [saleQuery, setSaleQuery] = useState('');
  const [saleResults, setSaleResults] = useState<ReturnSaleSearchItemDto[]>([]);
  const [saleSearching, setSaleSearching] = useState(false);
  const [showSaleDropdown, setShowSaleDropdown] = useState(false);
  const [selectedSale, setSelectedSale] = useState<ReturnableSaleDetailDto | null>(null);
  const [loadingSale, setLoadingSale] = useState(false);

  // Customer picker (used in without_sale mode)
  const [selectedCustomer, setSelectedCustomer] = useState<SalesCustomerSearchItemDto | null>(
    initial?.customer
      ? {
          id: initial.customer.id,
          fullName: initial.customer.fullName,
          phone: initial.customer.phone,
          email: initial.customer.email,
          personalDiscountPct: null,
        }
      : null,
  );
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<SalesCustomerSearchItemDto[]>([]);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);

  // Product picker (used in without_sale mode)
  const [productQuery, setProductQuery] = useState('');
  const [productResults, setProductResults] = useState<SalesProductSearchItemDto[]>([]);
  const [productSearching, setProductSearching] = useState(false);
  const [showProductDropdown, setShowProductDropdown] = useState(false);

  const [lines, setLines] = useState<DraftReturnLine[]>(() => {
    if (mode !== 'edit' || !initial || initial.originalSaleId) return [];
    return initial.items.map((item) => ({
      localId: item.id || generateId('line'),
      selected: true,
      originalSaleItemId: null,
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      unit: item.unit ?? 'шт',
      soldQty: null,
      remainingQty: null,
      remainingRefundableAmount: null,
      defaultUnitPrice: item.unitPrice,
      qty: item.qty,
      unitPrice: item.unitPrice,
      itemCondition: item.itemCondition,
      restockDecision: item.restockDecision,
      note: item.note ?? '',
    }));
  });

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);

  const loadReturnableSale = async (saleId: string, existingDraft?: ReturnDetailDto | null) => {
    setLoadingSale(true);
    setError(null);
    try {
      const data = await apiClient.getReturnableSaleDetail(
        saleId,
        existingDraft ? existingDraft.id : null,
      );
      setSelectedSale(data);
      setWarehouseId(data.warehouseId);
      setSelectedCustomer(
        data.customer
          ? {
              id: data.customer.id,
              fullName: data.customer.fullName,
              phone: null,
              email: null,
              personalDiscountPct: null,
            }
          : null,
      );

      const existingMap = new Map(
        (existingDraft?.items ?? [])
          .filter((i) => Boolean(i.originalSaleItemId))
          .map((i) => [i.originalSaleItemId!, i]),
      );

      setLines(
        data.items
          .filter((i) => Boolean(i.productId))
          .map((item) => {
            const draftItem = existingMap.get(item.saleItemId);
            const hasRemaining = Number.parseFloat(item.remainingQty) > 0;
            return {
              localId: draftItem?.id ?? item.saleItemId,
              selected: Boolean(draftItem),
              originalSaleItemId: item.saleItemId,
              productId: item.productId!,
              productName: item.productName,
              sku: item.sku,
              unit: item.unit ?? 'шт',
              soldQty: item.soldQty,
              remainingQty: item.remainingQty,
              remainingRefundableAmount: item.remainingRefundableAmount,
              defaultUnitPrice: item.effectiveUnitPrice,
              qty: draftItem ? draftItem.qty : hasRemaining ? item.remainingQty : '0',
              unitPrice: draftItem ? draftItem.unitPrice : item.effectiveUnitPrice,
              itemCondition: draftItem ? draftItem.itemCondition : 'sellable',
              restockDecision: draftItem ? draftItem.restockDecision : 'restock',
              note: draftItem?.note ?? '',
            };
          }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить исходную продажу.');
    } finally {
      setLoadingSale(false);
    }
  };

  useEffect(() => {
    const targetSaleId = mode === 'edit' ? initial?.originalSaleId : initialSaleId;
    if (targetSaleId) {
      setLinkMode('with_sale');
      void loadReturnableSale(targetSaleId, mode === 'edit' ? initial : null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, initial?.id, initial?.originalSaleId, initialSaleId]);

  useEffect(() => {
    if (!showSaleDropdown || linkMode !== 'with_sale') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSaleSearching(true);
      try {
        const res = await apiClient.searchSalesForReturn({ q: saleQuery, limit: 12 });
        if (!cancelled) setSaleResults(res.items);
      } catch {
        if (!cancelled) setSaleResults([]);
      } finally {
        if (!cancelled) setSaleSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [saleQuery, showSaleDropdown, linkMode]);

  useEffect(() => {
    if (!showCustomerDropdown || linkMode !== 'without_sale') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiClient.searchSalesCustomers({ q: customerQuery, limit: 10 });
        if (!cancelled) setCustomerResults(res.items);
      } catch {
        if (!cancelled) setCustomerResults([]);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerQuery, showCustomerDropdown, linkMode]);

  useEffect(() => {
    if (!showProductDropdown || linkMode !== 'without_sale') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setProductSearching(true);
      try {
        const res = await apiClient.searchSalesProducts({
          q: productQuery,
          warehouseId: warehouseId || undefined,
          limit: 15,
        });
        if (!cancelled) setProductResults(res.items);
      } catch {
        if (!cancelled) setProductResults([]);
      } finally {
        if (!cancelled) setProductSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [productQuery, warehouseId, showProductDropdown, linkMode]);

  const handleModeChange = (next: 'with_sale' | 'without_sale') => {
    if (mode === 'edit') return;
    setLinkMode(next);
    setSelectedSale(null);
    setLines([]);
    setError(null);
  };

  const handleAddUnlinkedProduct = (p: SalesProductSearchItemDto) => {
    setShowProductDropdown(false);
    setProductQuery('');
    setLines((prev) => [
      ...prev,
      {
        localId: generateId('line'),
        selected: true,
        originalSaleItemId: null,
        productId: p.id,
        productName: p.name,
        sku: p.sku,
        unit: p.unit || 'шт',
        soldQty: null,
        remainingQty: null,
        remainingRefundableAmount: null,
        defaultUnitPrice: p.retailPrice,
        qty: '1',
        unitPrice: p.retailPrice,
        itemCondition: 'sellable',
        restockDecision: 'restock',
        note: '',
      },
    ]);
  };

  const updateLine = (localId: string, patch: Partial<DraftReturnLine>) => {
    setLines((prev) => prev.map((l) => (l.localId === localId ? { ...l, ...patch } : l)));
  };

  const removeLine = (localId: string) => {
    setLines((prev) => prev.filter((l) => l.localId !== localId));
  };

  const activeLines = useMemo(() => lines.filter((l) => l.selected), [lines]);

  const preview = useMemo(() => {
    const calcByLocalId = new Map<
      string,
      { ok: true; lineTotal: string; requiresOverride: boolean } | { ok: false; error: string }
    >();
    const validForSum: Array<{ lineTotal: string }> = [];

    for (const line of activeLines) {
      try {
        const isExactRem =
          linkMode === 'with_sale' &&
          line.remainingQty !== null &&
          Number.parseFloat(line.qty) === Number.parseFloat(line.remainingQty);

        if (
          linkMode === 'with_sale' &&
          line.remainingQty !== null &&
          Number.parseFloat(line.qty) > Number.parseFloat(line.remainingQty)
        ) {
          throw new Error(`Превышает доступный остаток (${line.remainingQty})`);
        }

        const res = computeReturnLinePricing({
          qty: line.qty,
          defaultUnitPrice: line.defaultUnitPrice,
          manualUnitPrice: line.unitPrice,
          exactRemainingAmount: line.remainingRefundableAmount,
          isReturningExactRemaining: isExactRem,
        });
        calcByLocalId.set(line.localId, {
          ok: true,
          lineTotal: res.lineTotal,
          requiresOverride: res.requiresPriceOverride,
        });
        validForSum.push({ lineTotal: res.lineTotal });
      } catch (err) {
        calcByLocalId.set(line.localId, {
          ok: false,
          error: err instanceof Error ? err.message : 'Ошибка расчёта',
        });
      }
    }

    const total = computeReturnTotal(validForSum);
    return { calcByLocalId, total };
  }, [activeLines, linkMode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setVersionConflict(false);

    if (linkMode === 'with_sale' && !selectedSale) {
      setError('Выберите исходную проведённую продажу.');
      return;
    }
    if (linkMode === 'without_sale') {
      if (!canReturnWithoutSale) {
        setError('У вашей роли нет права sales.return_without_sale (E.2).');
        return;
      }
      if (!reasonNote.trim()) {
        setError('Для возврата без исходной продажи обязательно укажите причину.');
        return;
      }
      if (!warehouseId) {
        setError('Выберите склад приёма возврата.');
        return;
      }
    }
    if (activeLines.length === 0) {
      setError('Выберите хотя бы одну позицию для возврата.');
      return;
    }

    for (const line of activeLines) {
      const calc = preview.calcByLocalId.get(line.localId);
      if (!calc || !calc.ok) {
        setError(`Проверьте позицию «${line.productName}».`);
        return;
      }
      if (calc.requiresOverride && !canOverridePrice) {
        setError('Изменение цены возврата требует права sales.price_override (E.1).');
        return;
      }
    }

    const payloadItems = activeLines.map((l) => {
      const calc = preview.calcByLocalId.get(l.localId);
      return {
        originalSaleItemId: linkMode === 'with_sale' ? l.originalSaleItemId : null,
        productId: l.productId,
        qty: l.qty.trim(),
        unitPrice: calc && calc.ok && calc.requiresOverride ? l.unitPrice.trim() : null,
        itemCondition: l.itemCondition,
        restockDecision: l.restockDecision,
        note: l.note.trim() || null,
      };
    });

    const returnedAtIso = returnedAtLocal ? new Date(returnedAtLocal).toISOString() : undefined;

    setSubmitting(true);
    try {
      if (mode === 'create') {
        const res = await apiClient.createReturn({
          originalSaleId: linkMode === 'with_sale' ? selectedSale!.saleId : null,
          warehouseId: linkMode === 'with_sale' ? selectedSale!.warehouseId : warehouseId,
          customerId: selectedCustomer?.id ?? null,
          returnedAt: returnedAtIso,
          refundMethodSummary: (refundMethod || null) as ReturnRefundMethodSummary | null,
          reasonCode: (reasonCode || null) as ReturnReasonCode | null,
          reasonNote: reasonNote.trim() || null,
          idempotencyKey: idempotencyKeyRef.current,
          items: payloadItems,
        });
        onSaved(res.returnDoc);
      } else if (initial) {
        const updated = await apiClient.updateReturn(initial.id, {
          expectedVersion: initial.version,
          warehouseId: linkMode === 'with_sale' ? initial.warehouseId : warehouseId,
          customerId: selectedCustomer?.id ?? null,
          returnedAt: returnedAtIso,
          refundMethodSummary: (refundMethod || null) as ReturnRefundMethodSummary | null,
          reasonCode: (reasonCode || null) as ReturnReasonCode | null,
          reasonNote: reasonNote.trim() || null,
          items: payloadItems,
        });
        onSaved(updated);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DOCUMENT_VERSION_CONFLICT') {
        setVersionConflict(true);
      }
      setError(err instanceof Error ? err.message : 'Не удалось сохранить возврат.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="return-editor-title"
    >
      <div className="w-full max-w-5xl rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--divider)] shrink-0">
          <div className="min-w-0">
            <h2
              id="return-editor-title"
              className="text-[16px] font-semibold text-[var(--text-primary)] truncate"
            >
              {mode === 'create'
                ? 'Новый возврат покупателя (ERP)'
                : `Редактирование возврата ${initial?.returnNumber ?? ''}`}
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              Позиции со статусом «На склад» восстанавливают остаток и создают партию FIFO.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--status-error)] flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
                <span>{error}</span>
              </span>
              {versionConflict && onReloadRequested && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    onReloadRequested();
                    onClose();
                  }}
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Обновить данные
                </Button>
              )}
            </div>
          )}

          {/* Mode toggle (only on create) */}
          {mode === 'create' && canReturnWithoutSale && (
            <SegmentedTabs
              value={linkMode}
              onChange={handleModeChange}
              options={[
                { id: 'with_sale', label: 'По исходной продаже' },
                { id: 'without_sale', label: 'Без исходной продажи (E.2)' },
              ]}
            />
          )}

          {/* Linked sale selector */}
          {linkMode === 'with_sale' ? (
            <div className="space-y-2">
              <label className="block text-[12px] text-[var(--text-secondary)]">
                Исходная проведённая продажа *
              </label>
              {selectedSale ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Link2 className="w-4 h-4 text-[var(--accent-blue-text)] shrink-0" strokeWidth={ICON_STROKE} />
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
                        {selectedSale.saleNumber}{' '}
                        <span className="text-[11.5px] font-normal text-[var(--text-muted)]">
                          ({selectedSale.source === 'cloudshop' ? 'CloudShop' : 'ERP'})
                        </span>
                      </div>
                      <div className="text-[11.5px] text-[var(--text-muted)]">
                        Склад: {selectedSale.warehouseName}
                        {selectedSale.customer ? ` · Покупатель: ${selectedSale.customer.fullName}` : ''}
                        {' · '}Сумма: {formatMoney(selectedSale.totalAmount)}
                      </div>
                    </div>
                  </div>
                  {mode === 'create' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelectedSale(null);
                        setLines([]);
                      }}
                    >
                      Сменить продажу
                    </Button>
                  )}
                </div>
              ) : (
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                    strokeWidth={ICON_STROKE}
                  />
                  <input
                    type="text"
                    value={saleQuery}
                    onFocus={() => setShowSaleDropdown(true)}
                    onChange={(e) => {
                      setSaleQuery(e.target.value);
                      setShowSaleDropdown(true);
                    }}
                    placeholder="Поиск проведённой продажи по номеру или покупателю..."
                    className="w-full h-[var(--control-height-md)] pl-8 pr-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                  {showSaleDropdown && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-60 overflow-y-auto">
                      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
                        <span>{saleSearching ? 'Поиск...' : 'Проведённые продажи'}</span>
                        <button
                          type="button"
                          className="cursor-pointer hover:text-[var(--text-primary)]"
                          onClick={() => setShowSaleDropdown(false)}
                        >
                          Закрыть
                        </button>
                      </div>
                      {saleResults.length === 0 ? (
                        <div className="px-3 py-3 text-[12px] text-[var(--text-muted)]">
                          Продажи не найдены
                        </div>
                      ) : (
                        saleResults.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setShowSaleDropdown(false);
                              setSaleQuery('');
                              void loadReturnableSale(s.id, null);
                            }}
                            className="w-full px-3 py-2 text-left hover:bg-[var(--bg-hover)] flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                          >
                            <div>
                              <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
                                {s.saleNumber}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                {s.warehouseName}
                                {s.customerName ? ` · ${s.customerName}` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 text-[12px] tabular-nums">
                              {!s.hasReturnableItems && (
                                <StatusText tone="neutral">Возвращено</StatusText>
                              )}
                              <span className="font-medium text-[var(--text-primary)]">
                                {formatMoney(s.totalAmount)}
                              </span>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}
              {loadingSale && (
                <p className="text-[12px] text-[var(--text-muted)]">Загрузка позиций продажи...</p>
              )}
            </div>
          ) : (
            <div className="rounded-[var(--radius-sm)] bg-[var(--accent-amber-bg)] px-3 py-2 text-[12px] text-[var(--text-primary)] flex items-start gap-2">
              <Unlink className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
              <span>
                Возврат без исходной продажи (решение E.2). Причина возврата обязательна.
                Себестоимость таких партий фиксируется честно как неизвестная (NULL, BR-033).
              </span>
            </div>
          )}

          {/* Header metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <FieldSelect
              id="ret-warehouse"
              label="Склад приёма *"
              value={warehouseId}
              disabled={linkMode === 'with_sale'}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id} disabled={!w.isActive}>
                  {w.name}
                </option>
              ))}
            </FieldSelect>

            <FieldSelect
              id="ret-refund-method"
              label="Способ возврата средств"
              value={refundMethod}
              onChange={(e) => setRefundMethod(e.target.value)}
            >
              <option value="card">Карта</option>
              <option value="cash">Наличные</option>
              <option value="sbp">СБП</option>
              <option value="mixed">Смешанный</option>
              <option value="unknown">Не указан</option>
            </FieldSelect>

            <FieldSelect
              id="ret-reason-code"
              label="Причина возврата"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value)}
            >
              <option value="">Не указана</option>
              <option value="defective">Брак / неисправность</option>
              <option value="wrong_size">Не подошёл размер / модель</option>
              <option value="not_as_described">Не соответствует описанию</option>
              <option value="changed_mind">Передумал</option>
              <option value="damaged_in_transit">Повреждён при доставке</option>
              <option value="warranty">Гарантийный случай</option>
              <option value="other">Другое</option>
            </FieldSelect>

            <FieldInput
              id="ret-returned-at"
              label="Дата и время возврата"
              type="datetime-local"
              value={returnedAtLocal}
              onChange={(e) => setReturnedAtLocal(e.target.value)}
            />
          </div>

          <FieldInput
            id="ret-reason-note"
            label={
              linkMode === 'without_sale'
                ? 'Подробная причина возврата (обязательно) *'
                : 'Комментарий / причина возврата'
            }
            value={reasonNote}
            onChange={(e) => setReasonNote(e.target.value)}
            placeholder="Опишите причину возврата или состояние товара..."
          />

          {/* Customer & product pickers for without_sale mode */}
          {linkMode === 'without_sale' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              <div className="space-y-1 relative">
                <label className="block text-[12px] text-[var(--text-secondary)]">
                  Покупатель (необязательно)
                </label>
                {selectedCustomer ? (
                  <div className="flex items-center justify-between gap-2 h-[var(--control-height-md)] px-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[13px]">
                    <span className="truncate">{selectedCustomer.fullName}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedCustomer(null)}
                      className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      Убрать
                    </button>
                  </div>
                ) : (
                  <>
                    <input
                      type="text"
                      value={customerQuery}
                      onFocus={() => setShowCustomerDropdown(true)}
                      onChange={(e) => {
                        setCustomerQuery(e.target.value);
                        setShowCustomerDropdown(true);
                      }}
                      placeholder="Поиск покупателя..."
                      className="w-full h-[var(--control-height-md)] px-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[13px] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                    {showCustomerDropdown && (
                      <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-48 overflow-y-auto">
                        {customerResults.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setSelectedCustomer(c);
                              setShowCustomerDropdown(false);
                            }}
                            className="w-full px-3 py-2 text-left text-[13px] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            {c.fullName}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="space-y-1 relative">
                <label className="block text-[12px] text-[var(--text-secondary)]">
                  Добавить товар
                </label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                    strokeWidth={ICON_STROKE}
                  />
                  <input
                    type="text"
                    value={productQuery}
                    onFocus={() => setShowProductDropdown(true)}
                    onChange={(e) => {
                      setProductQuery(e.target.value);
                      setShowProductDropdown(true);
                    }}
                    placeholder="Название, SKU или штрихкод..."
                    className="w-full h-[var(--control-height-md)] pl-8 pr-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[13px] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                </div>
                {showProductDropdown && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-56 overflow-y-auto">
                    <div className="flex justify-between px-3 py-1 border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
                      <span>{productSearching ? 'Поиск...' : 'Товары'}</span>
                      <button type="button" onClick={() => setShowProductDropdown(false)} className="cursor-pointer">
                        Закрыть
                      </button>
                    </div>
                    {productResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleAddUnlinkedProduct(p)}
                        className="w-full px-3 py-2 text-left hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[13px] truncate">{p.name}</div>
                          <div className="text-[11px] text-[var(--text-muted)]">{p.sku || 'Без SKU'}</div>
                        </div>
                        <div className="flex items-center gap-1.5 text-[12px] tabular-nums shrink-0">
                          <span>{formatMoney(p.retailPrice)}</span>
                          <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Return lines table */}
          <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[var(--table-header-bg)] text-[11.5px] text-[var(--text-secondary)]">
                  {linkMode === 'with_sale' && <th className="py-2 px-2 w-9" />}
                  <th className="py-2 px-2.5 font-medium">Товар</th>
                  <th className="py-2 px-2 font-medium w-24 text-right">Кол-во</th>
                  <th className="py-2 px-2 font-medium w-24 text-right">Цена (₽)</th>
                  <th className="py-2 px-2 font-medium w-32">Состояние</th>
                  <th className="py-2 px-2 font-medium w-36">Решение по складу</th>
                  <th className="py-2 px-2 font-medium w-24 text-right">Сумма</th>
                  {linkMode === 'without_sale' && <th className="py-2 px-2 w-9" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)] bg-[var(--bg-elevated)]">
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 px-4 text-center text-[12px] text-[var(--text-muted)]">
                      {linkMode === 'with_sale'
                        ? 'Выберите исходную продажу выше, чтобы увидеть доступные к возврату позиции.'
                        : 'Добавьте возвращаемый товар через поиск выше.'}
                    </td>
                  </tr>
                ) : (
                  lines.map((line) => {
                    const calc = preview.calcByLocalId.get(line.localId);
                    const noRemaining =
                      linkMode === 'with_sale' &&
                      line.remainingQty !== null &&
                      Number.parseFloat(line.remainingQty) <= 0 &&
                      !line.selected;
                    return (
                      <tr key={line.localId} className={noRemaining ? 'opacity-50' : ''}>
                        {linkMode === 'with_sale' && (
                          <td className="py-2.5 px-2 text-center">
                            <input
                              type="checkbox"
                              checked={line.selected}
                              disabled={noRemaining}
                              onChange={(e) =>
                                updateLine(line.localId, { selected: e.target.checked })
                              }
                            />
                          </td>
                        )}
                        <td className="py-2.5 px-2.5">
                          <div className="text-[13px] font-medium text-[var(--text-primary)]">
                            {line.productName}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {line.sku ? `SKU: ${line.sku}` : 'Без SKU'}
                            {line.soldQty !== null && ` · Продано: ${line.soldQty}`}
                            {line.remainingQty !== null && ` · Доступно: ${line.remainingQty}`}
                          </div>
                          {line.selected && calc && !calc.ok && (
                            <div className="text-[11px] text-[var(--status-error)] mt-0.5">
                              {calc.error}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-2">
                          <input
                            type="text"
                            inputMode="decimal"
                            disabled={!line.selected}
                            value={line.qty}
                            onChange={(e) => updateLine(line.localId, { qty: e.target.value })}
                            className="w-full h-8 px-2 text-right tabular-nums rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12.5px] disabled:opacity-50"
                          />
                        </td>
                        <td className="py-2.5 px-2">
                          <input
                            type="text"
                            inputMode="decimal"
                            disabled={
                              !line.selected || (!canOverridePrice && line.defaultUnitPrice !== null)
                            }
                            value={line.unitPrice}
                            onChange={(e) => updateLine(line.localId, { unitPrice: e.target.value })}
                            className="w-full h-8 px-2 text-right tabular-nums rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12.5px] disabled:opacity-50"
                          />
                        </td>
                        <td className="py-2.5 px-2">
                          <FieldSelect
                            size="sm"
                            disabled={!line.selected}
                            value={line.itemCondition}
                            onChange={(e) =>
                              updateLine(line.localId, {
                                itemCondition: e.target.value as ReturnItemCondition,
                              })
                            }
                          >
                            <option value="sellable">Годный</option>
                            <option value="damaged">Повреждён</option>
                            <option value="defective">Брак</option>
                            <option value="unknown">Не указано</option>
                          </FieldSelect>
                        </td>
                        <td className="py-2.5 px-2">
                          <FieldSelect
                            size="sm"
                            disabled={!line.selected}
                            value={line.restockDecision}
                            onChange={(e) =>
                              updateLine(line.localId, {
                                restockDecision: e.target.value as ReturnRestockDecision,
                              })
                            }
                          >
                            <option value="restock">На склад (FIFO)</option>
                            <option value="write_off">Списание</option>
                            <option value="no_stock_effect">Без движения</option>
                          </FieldSelect>
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-[13px] font-medium">
                          {line.selected && calc?.ok ? formatMoney(calc.lineTotal) : '—'}
                        </td>
                        {linkMode === 'without_sale' && (
                          <td className="py-2.5 px-2 text-right">
                            <button
                              type="button"
                              aria-label="Удалить"
                              onClick={() => removeLine(line.localId)}
                              className="p-1 text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Totals & actions */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-[var(--divider)]">
            <div className="text-[14px] font-semibold text-[var(--text-primary)] tabular-nums">
              Итого к возврату: {formatMoney(preview.total)} ({activeLines.length} поз.)
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
                Отмена
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={submitting || activeLines.length === 0}
              >
                {submitting
                  ? 'Сохранение...'
                  : mode === 'create'
                    ? 'Создать черновик'
                    : 'Сохранить изменения'}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
