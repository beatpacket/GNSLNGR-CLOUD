import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import {
  computeSaleLinePricing,
  computeSaleTotals,
  type SaleChannel,
  type SaleDetailDto,
  type SalePaymentMethodSummary,
  type SalesCustomerSearchItemDto,
  type SalesProductSearchItemDto,
  type WarehouseRecordDto,
} from '../../../../shared/index.ts';
import {
  Button,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  StatusText,
} from '../../components/ui/Primitives.tsx';
import { ApiClientError, apiClient } from '../../services/api.ts';

interface SaleEditorModalProps {
  mode: 'create' | 'edit';
  initial?: SaleDetailDto | null;
  warehouses: WarehouseRecordDto[];
  canOverridePrice: boolean;
  onClose: () => void;
  onSaved: (sale: SaleDetailDto) => void;
  onReloadRequested?: () => void;
}

interface DraftLineState {
  localId: string;
  productId: string;
  productName: string;
  sku: string | null;
  unit: string;
  catalogRetailPrice: string | null;
  physicalQty: string | null;
  isStockUnknown: boolean;
  qty: string;
  unitPrice: string;
  discountPercent: string;
  priceOverrideReason: string;
  note: string;
  touchedDiscount: boolean;
}

const MONEY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatMoney(val: string): string {
  const n = Number.parseFloat(val);
  return Number.isFinite(n) ? `${MONEY_FMT.format(n)} ₽` : '—';
}

function generateLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `line-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sale-${crypto.randomUUID()}`;
  }
  return `sale-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function toDatetimeLocalValue(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SaleEditorModal({
  mode,
  initial,
  warehouses,
  canOverridePrice,
  onClose,
  onSaved,
  onReloadRequested,
}: SaleEditorModalProps) {
  const activeWarehouses = useMemo(
    () => warehouses.filter((w) => w.isActive),
    [warehouses],
  );

  const idempotencyKeyRef = useRef<string>(
    mode === 'create' ? generateIdempotencyKey() : '',
  );

  const [warehouseId, setWarehouseId] = useState<string>(
    initial?.warehouseId ?? activeWarehouses[0]?.id ?? warehouses[0]?.id ?? '',
  );
  const [channel, setChannel] = useState<SaleChannel>(initial?.channel ?? 'retail_pos');
  const [paymentMethod, setPaymentMethod] = useState<string>(
    initial?.paymentMethodSummary ?? 'card',
  );
  const [soldAtLocal, setSoldAtLocal] = useState<string>(
    toDatetimeLocalValue(initial?.soldAt),
  );
  const [note, setNote] = useState<string>(initial?.note ?? '');

  // Document-level discount (E.1 override gated)
  const initialDocDiscount = useMemo(() => {
    if (!initial) return '';
    try {
      const lineDiscountSum = initial.items.reduce((acc, item) => {
        return acc + Number.parseFloat(item.discountAmount || '0');
      }, 0);
      const totalDiscount = Number.parseFloat(initial.discountAmount || '0');
      const diff = totalDiscount - lineDiscountSum;
      return diff > 0.005 ? diff.toFixed(2) : '';
    } catch {
      return '';
    }
  }, [initial]);

  const [documentDiscountAmount, setDocumentDiscountAmount] = useState<string>(initialDocDiscount);
  const [documentDiscountReason, setDocumentDiscountReason] = useState<string>('');

  // Attached customer state
  const [selectedCustomer, setSelectedCustomer] = useState<SalesCustomerSearchItemDto | null>(
    initial?.customer
      ? {
          id: initial.customer.id,
          fullName: initial.customer.fullName,
          phone: initial.customer.phone,
          email: initial.customer.email,
          personalDiscountPct: initial.customer.personalDiscountPct,
        }
      : null,
  );
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<SalesCustomerSearchItemDto[]>([]);
  const [customerSearching, setCustomerSearching] = useState(false);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);

  // Product search state
  const [productQuery, setProductQuery] = useState('');
  const [productResults, setProductResults] = useState<SalesProductSearchItemDto[]>([]);
  const [productSearching, setProductSearching] = useState(false);
  const [showProductDropdown, setShowProductDropdown] = useState(false);

  // Lines state
  const [lines, setLines] = useState<DraftLineState[]>(() => {
    if (!initial) return [];
    return initial.items
      .filter((item) => Boolean(item.productId))
      .map((item) => ({
        localId: item.id || generateLocalId(),
        productId: item.productId!,
        productName: item.productName,
        sku: item.sku,
        unit: item.unit ?? 'шт',
        catalogRetailPrice: item.baseUnitPrice ?? item.unitPrice,
        physicalQty: null,
        isStockUnknown: false,
        qty: item.qty,
        unitPrice: item.unitPrice,
        discountPercent: item.discountPercent ?? '0.00',
        priceOverrideReason: item.priceOverrideReason ?? '',
        note: item.note ?? '',
        touchedDiscount: true,
      }));
  });

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);

  const personalDiscountPct = selectedCustomer?.personalDiscountPct ?? null;

  // Debounced customer lookup
  useEffect(() => {
    if (!showCustomerDropdown) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setCustomerSearching(true);
      try {
        const res = await apiClient.searchSalesCustomers({ q: customerQuery, limit: 10 });
        if (!cancelled) {
          setCustomerResults(res.items);
        }
      } catch {
        if (!cancelled) setCustomerResults([]);
      } finally {
        if (!cancelled) setCustomerSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerQuery, showCustomerDropdown]);

  // Debounced product lookup
  useEffect(() => {
    if (!showProductDropdown) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setProductSearching(true);
      try {
        const res = await apiClient.searchSalesProducts({
          q: productQuery,
          warehouseId: warehouseId || undefined,
          limit: 15,
        });
        if (!cancelled) {
          setProductResults(res.items);
        }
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
  }, [productQuery, warehouseId, showProductDropdown]);

  const handleSelectCustomer = (customer: SalesCustomerSearchItemDto) => {
    setSelectedCustomer(customer);
    setShowCustomerDropdown(false);
    setCustomerQuery('');
    const nextPct = customer.personalDiscountPct ?? '0.00';
    setLines((prev) =>
      prev.map((line) => (line.touchedDiscount ? line : { ...line, discountPercent: nextPct })),
    );
  };

  const handleClearCustomer = () => {
    setSelectedCustomer(null);
    setLines((prev) =>
      prev.map((line) => (line.touchedDiscount ? line : { ...line, discountPercent: '0.00' })),
    );
  };

  const handleAddProduct = (product: SalesProductSearchItemDto) => {
    setShowProductDropdown(false);
    setProductQuery('');
    setLines((prev) => {
      const existingIdx = prev.findIndex((l) => l.productId === product.id);
      if (existingIdx >= 0) {
        return prev.map((line, idx) => {
          if (idx !== existingIdx) return line;
          const current = Number.parseFloat(line.qty || '0');
          const nextQty = Number.isFinite(current) ? (current + 1).toString() : '1';
          return { ...line, qty: nextQty };
        });
      }
      return [
        ...prev,
        {
          localId: generateLocalId(),
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          unit: product.unit || 'шт',
          catalogRetailPrice: product.retailPrice,
          physicalQty: product.physicalQty,
          isStockUnknown: product.isStockUnknown,
          qty: '1',
          unitPrice: product.retailPrice,
          discountPercent: personalDiscountPct ?? '0.00',
          priceOverrideReason: '',
          note: '',
          touchedDiscount: false,
        },
      ];
    });
  };

  const updateLine = (localId: string, patch: Partial<DraftLineState>) => {
    setLines((prev) => prev.map((l) => (l.localId === localId ? { ...l, ...patch } : l)));
  };

  const removeLine = (localId: string) => {
    setLines((prev) => prev.filter((l) => l.localId !== localId));
  };

  // Authoritative fixed-point BigInt live preview
  const preview = useMemo(() => {
    const lineResults = lines.map((line) => {
      try {
        const res = computeSaleLinePricing({
          qty: line.qty,
          catalogRetailPrice: line.catalogRetailPrice,
          manualUnitPrice: line.unitPrice,
          discountPercent: line.discountPercent || '0',
          customerPersonalDiscountPct: personalDiscountPct,
          priceOverrideReason: line.priceOverrideReason || null,
        });
        return { ok: true as const, res, error: null as string | null };
      } catch (err) {
        return {
          ok: false as const,
          res: null,
          error: err instanceof Error ? err.message : 'Ошибка расчёта строки',
        };
      }
    });

    const validLines = lineResults
      .filter((r): r is { ok: true; res: NonNullable<typeof r.res>; error: null } => r.ok && r.res !== null)
      .map((r) => r.res);

    let totals: ReturnType<typeof computeSaleTotals> | null = null;
    let totalsError: string | null = null;
    try {
      totals = computeSaleTotals(validLines, documentDiscountAmount.trim() || null);
    } catch (err) {
      totalsError = err instanceof Error ? err.message : 'Некорректная скидка на документ';
    }

    const hasDocDiscount =
      documentDiscountAmount.trim() !== '' && Number.parseFloat(documentDiscountAmount) > 0;
    const anyOverrideRequired =
      lineResults.some((r) => r.ok && r.res.requiresPriceOverride) || hasDocDiscount;

    return { lineResults, totals, totalsError, anyOverrideRequired, hasDocDiscount };
  }, [lines, personalDiscountPct, documentDiscountAmount]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setVersionConflict(false);

    if (!warehouseId) {
      setError('Выберите склад отгрузки.');
      return;
    }
    if (lines.length === 0) {
      setError('Добавьте хотя бы одну товарную позицию.');
      return;
    }
    if (preview.lineResults.some((r) => !r.ok)) {
      setError('Проверьте корректность количества, цены и скидки в позициях.');
      return;
    }
    if (preview.totalsError) {
      setError(preview.totalsError);
      return;
    }
    if (preview.anyOverrideRequired && !canOverridePrice) {
      setError(
        'У вашей роли нет права sales.price_override для ручного изменения цены или скидки сверх персональной скидки покупателя (E.1).',
      );
      return;
    }

    const soldAtIso = soldAtLocal ? new Date(soldAtLocal).toISOString() : undefined;

    const payloadItems = lines.map((line, idx) => {
      const calc = preview.lineResults[idx]?.res;
      return {
        productId: line.productId,
        qty: line.qty.trim(),
        unitPrice:
          calc && (calc.overrideReasons.includes('manual_unit_price') || calc.overrideReasons.includes('missing_catalog_price'))
            ? line.unitPrice.trim()
            : null,
        discountPercent: line.discountPercent.trim() || '0',
        priceOverrideReason: line.priceOverrideReason.trim() || null,
        note: line.note.trim() || null,
      };
    });

    setSubmitting(true);
    try {
      if (mode === 'create') {
        const result = await apiClient.createSale({
          warehouseId,
          customerId: selectedCustomer?.id ?? null,
          channel,
          soldAt: soldAtIso,
          paymentMethodSummary: (paymentMethod || null) as SalePaymentMethodSummary | null,
          documentDiscountAmount: documentDiscountAmount.trim() || null,
          documentDiscountReason: documentDiscountReason.trim() || null,
          note: note.trim() || null,
          idempotencyKey: idempotencyKeyRef.current,
          items: payloadItems,
        });
        onSaved(result.sale);
      } else if (initial) {
        const updated = await apiClient.updateSale(initial.id, {
          expectedVersion: initial.version,
          warehouseId,
          customerId: selectedCustomer?.id ?? null,
          channel,
          soldAt: soldAtIso,
          paymentMethodSummary: (paymentMethod || null) as SalePaymentMethodSummary | null,
          documentDiscountAmount: documentDiscountAmount.trim() || null,
          documentDiscountReason: documentDiscountReason.trim() || null,
          note: note.trim() || null,
          items: payloadItems,
        });
        onSaved(updated);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DOCUMENT_VERSION_CONFLICT') {
        setVersionConflict(true);
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Не удалось сохранить продажу.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sale-editor-title"
    >
      <div className="w-full max-w-5xl rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--divider)] shrink-0">
          <div className="min-w-0">
            <h2
              id="sale-editor-title"
              className="text-[16px] font-semibold text-[var(--text-primary)] truncate"
            >
              {mode === 'create'
                ? 'Новая продажа (ERP)'
                : `Редактирование продажи ${initial?.saleNumber ?? ''}`}
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              {canOverridePrice
                ? 'Цены из каталога с правом ручной корректировки (sales.price_override).'
                : 'Цены из каталога. Доступна только персональная скидка прикреплённого покупателя (E.1).'}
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

          {/* Document Header Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <FieldSelect
              id="sale-warehouse"
              label="Склад отгрузки *"
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              {warehouses.length === 0 && <option value="">Нет доступных складов</option>}
              {warehouses.map((w) => (
                <option key={w.id} value={w.id} disabled={!w.isActive}>
                  {w.name}
                  {!w.isActive ? ' (неактивен)' : ''}
                </option>
              ))}
            </FieldSelect>

            <FieldSelect
              id="sale-channel"
              label="Канал продажи"
              value={channel}
              onChange={(e) => setChannel(e.target.value as SaleChannel)}
            >
              <option value="retail_pos">Розница (касса)</option>
              <option value="online_store">Интернет-магазин</option>
            </FieldSelect>

            <FieldSelect
              id="sale-payment"
              label="Способ оплаты (сводно)"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
            >
              <option value="card">Карта</option>
              <option value="cash">Наличные</option>
              <option value="sbp">СБП</option>
              <option value="mixed">Смешанная</option>
              <option value="unknown">Не указан</option>
            </FieldSelect>

            <FieldInput
              id="sale-sold-at"
              label="Дата и время продажи"
              type="datetime-local"
              value={soldAtLocal}
              onChange={(e) => setSoldAtLocal(e.target.value)}
            />
          </div>

          {/* Customer picker */}
          <div className="space-y-1.5">
            <label className="block text-[12px] text-[var(--text-secondary)]">
              Покупатель (необязательно — для анонимной продажи оставьте пустым)
            </label>
            {selectedCustomer ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <UserCheck
                    className="w-4 h-4 text-[var(--accent-green-text)] shrink-0"
                    strokeWidth={ICON_STROKE}
                  />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                      {selectedCustomer.fullName}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                      {selectedCustomer.phone || selectedCustomer.email || 'Без контактов'}
                      {selectedCustomer.personalDiscountPct &&
                      Number.parseFloat(selectedCustomer.personalDiscountPct) > 0
                        ? ` · Персональная скидка: ${selectedCustomer.personalDiscountPct}%`
                        : ''}
                    </div>
                  </div>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={handleClearCustomer}>
                  Убрать
                </Button>
              </div>
            ) : (
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                  strokeWidth={ICON_STROKE}
                />
                <input
                  type="text"
                  value={customerQuery}
                  onFocus={() => setShowCustomerDropdown(true)}
                  onChange={(e) => {
                    setCustomerQuery(e.target.value);
                    setShowCustomerDropdown(true);
                  }}
                  placeholder="Поиск активного покупателя по имени, телефону или email..."
                  className="w-full h-[var(--control-height-md)] pl-8 pr-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
                {showCustomerDropdown && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-56 overflow-y-auto">
                    <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
                      <span>{customerSearching ? 'Поиск...' : 'Активные покупатели'}</span>
                      <button
                        type="button"
                        className="hover:text-[var(--text-primary)] cursor-pointer"
                        onClick={() => setShowCustomerDropdown(false)}
                      >
                        Закрыть
                      </button>
                    </div>
                    {customerResults.length === 0 ? (
                      <div className="px-3 py-3 text-[12px] text-[var(--text-muted)]">
                        {customerSearching ? 'Загрузка...' : 'Покупатели не найдены'}
                      </div>
                    ) : (
                      customerResults.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => handleSelectCustomer(c)}
                          className="w-full px-3 py-2 text-left hover:bg-[var(--bg-hover)] flex items-center justify-between gap-3 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] text-[var(--text-primary)] truncate">
                              {c.fullName}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              {c.phone || c.email || 'Без контактов'}
                            </div>
                          </div>
                          {c.personalDiscountPct && Number.parseFloat(c.personalDiscountPct) > 0 && (
                            <StatusText tone="ok">−{c.personalDiscountPct}%</StatusText>
                          )}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Product picker */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                Позиции продажи ({lines.length})
              </label>
            </div>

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
                placeholder="Добавить товар по названию, SKU или штрихкоду..."
                className="w-full h-[var(--control-height-md)] pl-8 pr-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
              {showProductDropdown && (
                <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-64 overflow-y-auto">
                  <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
                    <span>{productSearching ? 'Поиск товаров...' : 'Активные складские позиции'}</span>
                    <button
                      type="button"
                      className="hover:text-[var(--text-primary)] cursor-pointer"
                      onClick={() => setShowProductDropdown(false)}
                    >
                      Закрыть
                    </button>
                  </div>
                  {productResults.length === 0 ? (
                    <div className="px-3 py-3 text-[12px] text-[var(--text-muted)]">
                      {productSearching ? 'Загрузка...' : 'Товары не найдены'}
                    </div>
                  ) : (
                    productResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleAddProduct(p)}
                        className="w-full px-3 py-2 text-left hover:bg-[var(--bg-hover)] flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[13px] text-[var(--text-primary)] truncate">
                            {p.name}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {p.sku ? `SKU: ${p.sku}` : 'Без SKU'}
                            {p.primaryBarcode ? ` · ШК: ${p.primaryBarcode}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 text-[12px] tabular-nums">
                          {p.isStockUnknown ? (
                            <StatusText tone="warn">Остаток неизвестен</StatusText>
                          ) : (
                            <span
                              className={
                                p.physicalQty !== null && Number.parseFloat(p.physicalQty) <= 0
                                  ? 'text-[var(--status-warn)]'
                                  : 'text-[var(--text-muted)]'
                              }
                            >
                              Ост: {p.physicalQty ?? '0'} {p.unit}
                            </span>
                          )}
                          <span className="font-medium text-[var(--text-primary)]">
                            {formatMoney(p.retailPrice)}
                          </span>
                          <Plus className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Lines Table */}
            <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)]">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[var(--table-header-bg)] text-[11.5px] text-[var(--text-secondary)]">
                    <th className="py-2 px-2.5 font-medium">Товар</th>
                    <th className="py-2 px-2 font-medium w-24 text-right">Кол-во</th>
                    <th className="py-2 px-2 font-medium w-28 text-right">Цена (₽)</th>
                    <th className="py-2 px-2 font-medium w-24 text-right">Скидка %</th>
                    <th className="py-2 px-2 font-medium w-28 text-right">Сумма</th>
                    <th className="py-2 px-2 font-medium w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--divider)] bg-[var(--bg-elevated)]">
                  {lines.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 px-4 text-center text-[12px] text-[var(--text-muted)]">
                        Выберите товар через поиск выше, чтобы добавить позицию в чек.
                      </td>
                    </tr>
                  ) : (
                    lines.map((line, idx) => {
                      const calc = preview.lineResults[idx];
                      const needsOverride = calc?.ok && calc.res.requiresPriceOverride;
                      const overrideBlocked = needsOverride && !canOverridePrice;
                      return (
                        <tr key={line.localId} className="align-top">
                          <td className="py-2.5 px-2.5">
                            <div className="text-[13px] font-medium text-[var(--text-primary)]">
                              {line.productName}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] tabular-nums flex flex-wrap items-center gap-2 mt-0.5">
                              {line.sku && <span>SKU: {line.sku}</span>}
                              {line.catalogRetailPrice !== null && (
                                <span>Каталог: {formatMoney(line.catalogRetailPrice)}</span>
                              )}
                              {line.isStockUnknown ? (
                                <span className="text-[var(--status-warn)]">Остаток неизвестен</span>
                              ) : line.physicalQty !== null ? (
                                <span>
                                  Ост: {line.physicalQty} {line.unit}
                                </span>
                              ) : null}
                            </div>
                            {needsOverride && (
                              <div className="mt-1.5 space-y-1">
                                <span
                                  className={`text-[11px] font-medium ${
                                    overrideBlocked
                                      ? 'text-[var(--status-error)]'
                                      : 'text-[var(--status-warn)]'
                                  }`}
                                >
                                  {overrideBlocked
                                    ? 'Требуется право sales.price_override'
                                    : 'Корректировка цены/скидки (E.1)'}
                                </span>
                                {canOverridePrice && (
                                  <input
                                    type="text"
                                    value={line.priceOverrideReason}
                                    onChange={(e) =>
                                      updateLine(line.localId, {
                                        priceOverrideReason: e.target.value,
                                      })
                                    }
                                    placeholder="Причина корректировки цены/скидки..."
                                    className="w-full h-7 px-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[11.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                                  />
                                )}
                              </div>
                            )}
                            {calc && !calc.ok && (
                              <div className="mt-1 text-[11px] text-[var(--status-error)]">
                                {calc.error}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-2">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={line.qty}
                              onChange={(e) => updateLine(line.localId, { qty: e.target.value })}
                              className="w-full h-8 px-2 text-right tabular-nums rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                            />
                          </td>
                          <td className="py-2.5 px-2">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={line.unitPrice}
                              disabled={!canOverridePrice && line.catalogRetailPrice !== null}
                              onChange={(e) =>
                                updateLine(line.localId, { unitPrice: e.target.value })
                              }
                              className="w-full h-8 px-2 text-right tabular-nums rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12.5px] text-[var(--text-primary)] disabled:opacity-60 focus:border-[var(--border-strong)] focus:outline-none"
                            />
                          </td>
                          <td className="py-2.5 px-2">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={line.discountPercent}
                              disabled={!canOverridePrice && !personalDiscountPct}
                              onChange={(e) =>
                                updateLine(line.localId, {
                                  discountPercent: e.target.value,
                                  touchedDiscount: true,
                                })
                              }
                              className="w-full h-8 px-2 text-right tabular-nums rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12.5px] text-[var(--text-primary)] disabled:opacity-60 focus:border-[var(--border-strong)] focus:outline-none"
                            />
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums text-[13px] font-medium text-[var(--text-primary)]">
                            {calc?.ok ? formatMoney(calc.res.lineTotal) : '—'}
                            {calc?.ok && Number.parseFloat(calc.res.discountAmount) > 0 && (
                              <div className="text-[10.5px] font-normal text-[var(--text-muted)]">
                                −{formatMoney(calc.res.discountAmount)}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-right">
                            <button
                              type="button"
                              aria-label="Удалить позицию"
                              onClick={() => removeLine(line.localId)}
                              className="p-1.5 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-[var(--accent-rose-bg)] hover:text-[var(--status-error)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Document discount & note + Totals */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2 border-t border-[var(--divider)]">
            <div className="space-y-3">
              {canOverridePrice && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <FieldInput
                    id="sale-doc-discount"
                    label="Скидка на документ (₽)"
                    inputMode="decimal"
                    value={documentDiscountAmount}
                    onChange={(e) => setDocumentDiscountAmount(e.target.value)}
                    placeholder="0.00"
                  />
                  <FieldInput
                    id="sale-doc-discount-reason"
                    label="Причина скидки на документ"
                    value={documentDiscountReason}
                    onChange={(e) => setDocumentDiscountReason(e.target.value)}
                    placeholder="Например: согласовано с менеджером"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label
                  htmlFor="sale-note"
                  className="block text-[12px] text-[var(--text-secondary)]"
                >
                  Комментарий к продаже
                </label>
                <textarea
                  id="sale-note"
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Внутренний комментарий или заметка для кассира..."
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
              </div>
            </div>

            <div className="rounded-[var(--radius-sm)] bg-[var(--bg-surface)] p-4 space-y-2 text-[13px]">
              <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                <span>Подытог без скидок</span>
                <span className="tabular-nums">
                  {preview.totals ? formatMoney(preview.totals.subtotalAmount) : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                <span>Скидки по позициям</span>
                <span className="tabular-nums">
                  {preview.totals ? `−${formatMoney(preview.totals.lineDiscountTotal)}` : '—'}
                </span>
              </div>
              {preview.hasDocDiscount && (
                <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                  <span>Скидка на документ</span>
                  <span className="tabular-nums">
                    {preview.totals
                      ? `−${formatMoney(preview.totals.documentDiscountAmount)}`
                      : '—'}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-2 pt-2 border-t border-[var(--divider)] text-[15px] font-semibold text-[var(--text-primary)]">
                <span>Итого к оплате</span>
                <span className="tabular-nums">
                  {preview.totals ? formatMoney(preview.totals.totalAmount) : '—'}
                </span>
              </div>
              {preview.totalsError && (
                <div className="text-[11.5px] text-[var(--status-error)] pt-1">
                  {preview.totalsError}
                </div>
              )}
            </div>
          </div>

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-[var(--divider)]">
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              Отмена
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || lines.length === 0}
            >
              {submitting
                ? 'Сохранение...'
                : mode === 'create'
                  ? 'Создать черновик'
                  : 'Сохранить изменения'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
