import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  CreditCard,
  Minus,
  Plus,
  QrCode,
  Search,
  ShoppingCart,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type {
  CashRegisterDto,
  CashShiftDto,
  PosCheckoutResultDto,
  PosPaymentMethod,
  SalesCustomerSearchItemDto,
  SalesProductSearchItemDto,
} from '../../../../shared/index.ts';
import {
  Button,
  Divider,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SectionTitle,
  StatusText,
  SurfaceCard,
} from '../../components/ui/Primitives.tsx';
import { apiClient, ApiClientError } from '../../services/api.ts';
import {
  FISCAL_STATUS_META,
  formatDurationMinutes,
  formatMoneyRu,
  makeIdempotencyKey,
  PAYMENT_METHOD_LABELS,
} from './posFormatters.ts';

interface CartLine {
  productId: string;
  name: string;
  sku: string | null;
  primaryBarcode: string | null;
  unit: string;
  unitPrice: number;
  qty: number;
  availableQty: number | null;
  isStockUnknown: boolean;
}

interface PaymentLegDraft {
  id: string;
  paymentMethod: PosPaymentMethod;
  amount: string;
}

interface PosCashierTabProps {
  selectedRegister: CashRegisterDto | null;
  activeShift: CashShiftDto | null;
  canManageShift: boolean;
  onGoToShifts: () => void;
  onCheckoutCompleted: () => Promise<void>;
}

export function PosCashierTab({
  selectedRegister,
  activeShift,
  canManageShift,
  onGoToShifts,
  onCheckoutCompleted,
}: PosCashierTabProps) {
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<SalesProductSearchItemDto[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState<string | null>(null);

  const [cart, setCart] = useState<CartLine[]>([]);

  // Customer search
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<SalesCustomerSearchItemDto[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<SalesCustomerSearchItemDto | null>(null);
  const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);

  // Payment state
  const [paymentMode, setPaymentMode] = useState<'single' | 'mixed'>('single');
  const [singleMethod, setSingleMethod] = useState<PosPaymentMethod>('cash');
  const [cashTendered, setCashTendered] = useState('');
  const [mixedLegs, setMixedLegs] = useState<PaymentLegDraft[]>([
    { id: 'leg-1', paymentMethod: 'cash', amount: '' },
    { id: 'leg-2', paymentMethod: 'card', amount: '' },
  ]);

  // Additional fiscal receipt inputs
  const [electronicContact, setElectronicContact] = useState('');
  const [note, setNote] = useState('');
  const [confirmNegativeStock, setConfirmNegativeStock] = useState(false);

  // Submission & outcome
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<PosCheckoutResultDto | null>(null);
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState<string>(() =>
    makeIdempotencyKey('pos-sale'),
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const warehouseId = activeShift?.warehouseId ?? selectedRegister?.warehouseId ?? null;

  const loadProducts = useCallback(
    async (q: string) => {
      if (!warehouseId) {
        setProducts([]);
        return;
      }
      setProductsLoading(true);
      setProductsError(null);
      try {
        const res = await apiClient.searchPosProducts({ warehouseId, q, limit: 30 });
        setProducts(res.items);
      } catch (err) {
        setProductsError(
          err instanceof Error ? err.message : 'Не удалось загрузить каталог товаров для POS',
        );
      } finally {
        setProductsLoading(false);
      }
    },
    [warehouseId],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadProducts(query);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, loadProducts]);

  useEffect(() => {
    if (!customerQuery.trim()) {
      setCustomerResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiClient.searchPosCustomers({ q: customerQuery, limit: 8 });
        setCustomerResults(res.items);
      } catch {
        setCustomerResults([]);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [customerQuery]);

  const addProductToCart = useCallback((product: SalesProductSearchItemDto) => {
    const unitPrice = Number.parseFloat(product.retailPrice) || 0;
    const availableQty =
      product.physicalQty !== null ? Number.parseFloat(product.physicalQty) : null;

    setCart((prev) => {
      const existing = prev.find((line) => line.productId === product.id);
      if (existing) {
        return prev.map((line) =>
          line.productId === product.id ? { ...line, qty: line.qty + 1 } : line,
        );
      }
      return [
        ...prev,
        {
          productId: product.id,
          name: product.name,
          sku: product.sku,
          primaryBarcode: product.primaryBarcode,
          unit: product.unit,
          unitPrice,
          qty: 1,
          availableQty,
          isStockUnknown: product.isStockUnknown,
        },
      ];
    });
    setCheckoutError(null);
    setPendingIdempotencyKey(makeIdempotencyKey('pos-sale'));
  }, []);

  const updateLineQty = useCallback((productId: string, nextQty: number) => {
    if (nextQty <= 0) {
      setCart((prev) => prev.filter((line) => line.productId !== productId));
    } else {
      setCart((prev) =>
        prev.map((line) =>
          line.productId === productId ? { ...line, qty: Number(nextQty.toFixed(3)) } : line,
        ),
      );
    }
    setPendingIdempotencyKey(makeIdempotencyKey('pos-sale'));
  }, []);

  const removeLine = useCallback((productId: string) => {
    setCart((prev) => prev.filter((line) => line.productId !== productId));
    setPendingIdempotencyKey(makeIdempotencyKey('pos-sale'));
  }, []);

  const clearCart = useCallback(() => {
    setCart([]);
    setSelectedCustomer(null);
    setCustomerQuery('');
    setCashTendered('');
    setElectronicContact('');
    setNote('');
    setConfirmNegativeStock(false);
    setCheckoutError(null);
    setPendingIdempotencyKey(makeIdempotencyKey('pos-sale'));
  }, []);

  const cartSubtotal = useMemo(() => {
    const cents = cart.reduce(
      (acc, line) => acc + Math.round(line.qty * Math.round(line.unitPrice * 100)),
      0,
    );
    return cents / 100;
  }, [cart]);

  const discountPct = useMemo(() => {
    if (!selectedCustomer?.personalDiscountPct) return 0;
    const parsed = Number.parseFloat(selectedCustomer.personalDiscountPct);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 100) : 0;
  }, [selectedCustomer]);

  const cartTotal = useMemo(() => {
    const grossCents = cart.reduce((acc, line) => {
      const lineGross = Math.round(line.qty * Math.round(line.unitPrice * 100));
      const disc = Math.round((lineGross * Math.round(discountPct * 100)) / 10000);
      return acc + (lineGross - disc);
    }, 0);
    return grossCents / 100;
  }, [cart, discountPct]);

  const mixedLegsSum = useMemo(() => {
    return mixedLegs.reduce((acc, leg) => {
      const n = Number.parseFloat(leg.amount.replace(',', '.'));
      return acc + (Number.isFinite(n) && n > 0 ? n : 0);
    }, 0);
  }, [mixedLegs]);

  const cashChange = useMemo(() => {
    if (paymentMode !== 'single' || singleMethod !== 'cash') return null;
    const tendered = Number.parseFloat(cashTendered.replace(',', '.'));
    if (!Number.isFinite(tendered) || tendered <= 0) return null;
    return tendered - cartTotal;
  }, [paymentMode, singleMethod, cashTendered, cartTotal]);

  const hasShortageInCart = useMemo(() => {
    return cart.some(
      (line) =>
        line.isStockUnknown ||
        (line.availableQty !== null && line.qty > line.availableQty),
    );
  }, [cart]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && query.trim()) {
      const exactBarcode = products.find(
        (p) =>
          p.primaryBarcode?.toLowerCase() === query.trim().toLowerCase() ||
          p.sku?.toLowerCase() === query.trim().toLowerCase(),
      );
      if (exactBarcode) {
        e.preventDefault();
        addProductToCart(exactBarcode);
        setQuery('');
      } else if (products.length === 1) {
        e.preventDefault();
        addProductToCart(products[0]!);
        setQuery('');
      }
    }
  };

  const handleCheckout = async () => {
    if (!activeShift) {
      setCheckoutError('Сначала откройте кассовую смену на выбранной кассе.');
      return;
    }
    if (activeShift.isDurationExceeded) {
      setCheckoutError('Длительность смены превысила 24 часа. Закройте смену и откройте новую.');
      return;
    }
    if (cart.length === 0) {
      setCheckoutError('Добавьте хотя бы один товар в чек.');
      return;
    }

    const payments =
      paymentMode === 'single'
        ? [{ paymentMethod: singleMethod, amount: cartTotal.toFixed(2) }]
        : mixedLegs
            .filter((leg) => Number.parseFloat(leg.amount.replace(',', '.')) > 0)
            .map((leg) => ({
              paymentMethod: leg.paymentMethod,
              amount: Number.parseFloat(leg.amount.replace(',', '.')).toFixed(2),
            }));

    if (payments.length === 0) {
      setCheckoutError('Укажите суммы оплаты.');
      return;
    }

    if (paymentMode === 'mixed' && Math.abs(mixedLegsSum - cartTotal) > 0.009) {
      setCheckoutError(
        `Сумма смешанной оплаты (${formatMoneyRu(mixedLegsSum)}) не совпадает с итогом чека (${formatMoneyRu(cartTotal)}).`,
      );
      return;
    }

    setSubmitting(true);
    setCheckoutError(null);
    try {
      const result = await apiClient.checkoutPosSale({
        cashShiftId: activeShift.id,
        customerId: selectedCustomer?.id ?? null,
        payments,
        lines: cart.map((line) => ({
          productId: line.productId,
          qty: line.qty.toString(),
          unitPrice: line.unitPrice.toFixed(2),
        })),
        settlementState: 'full_settlement',
        counterpartyType: 'individual',
        electronicReceiptContact: electronicContact.trim() || null,
        requiresElectronicReceipt: Boolean(electronicContact.trim()),
        confirmNegativeStock,
        note: note.trim() || null,
        idempotencyKey: pendingIdempotencyKey,
      });

      setLastResult(result);
      clearCart();
      await onCheckoutCompleted();
      searchInputRef.current?.focus();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setCheckoutError(err.message);
      } else {
        setCheckoutError(err instanceof Error ? err.message : 'Ошибка оформления продажи');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!selectedRegister) {
    return (
      <SurfaceCard variant="elevated">
        <div className="py-6 space-y-2">
          <h3 className="text-[15px] font-medium text-[var(--text-primary)]">
            Касса не настроена
          </h3>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-xl">
            В системе пока нет активных кассовых рабочих мест (`cash_registers`). Администратор
            должен создать кассу и привязать её к складу в разделе «ККТ и сверка».
          </p>
        </div>
      </SurfaceCard>
    );
  }

  return (
    <div className="space-y-4">
      {/* Shift readiness banner */}
      {!activeShift ? (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-[13px]">
              <AlertTriangle className="w-4 h-4 text-[var(--status-warn)] shrink-0" strokeWidth={ICON_STROKE} />
              <div>
                <span className="font-medium text-[var(--text-primary)]">
                  Кассовая смена закрыта
                </span>
                <span className="text-[var(--text-secondary)] ml-2">
                  Оформление продаж и возвратов на кассе «{selectedRegister.name}» доступно только
                  при открытой смене.
                </span>
              </div>
            </div>
            {canManageShift && (
              <Button variant="primary" size="sm" onClick={onGoToShifts}>
                Открыть смену
              </Button>
            )}
          </div>
        </SurfaceCard>
      ) : activeShift.isDurationExceeded ? (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-[13px]">
              <AlertTriangle className="w-4 h-4 text-[var(--status-error)] shrink-0" strokeWidth={ICON_STROKE} />
              <div>
                <span className="font-medium text-[var(--status-error)]">
                  Смена №{activeShift.shiftNumber} превысила лимит 24 часа (
                  {formatDurationMinutes(activeShift.durationMinutes)})
                </span>
                <span className="text-[var(--text-secondary)] ml-2">
                  По 54-ФЗ новые продажи заблокированы до закрытия текущей смены.
                </span>
              </div>
            </div>
            {canManageShift && (
              <Button variant="primary" size="sm" onClick={onGoToShifts}>
                Перейти к закрытию смены
              </Button>
            )}
          </div>
        </SurfaceCard>
      ) : null}

      {/* Latest checkout dual-status result banner */}
      {lastResult && (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[var(--status-ok)] shrink-0" strokeWidth={ICON_STROKE} />
                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                  Продажа {lastResult.documentNumber} проведена в ERP ({formatMoneyRu(lastResult.totalAmount)})
                </span>
                <StatusText tone={FISCAL_STATUS_META[lastResult.fiscalStatus].tone}>
                  ККТ: {FISCAL_STATUS_META[lastResult.fiscalStatus].label}
                </StatusText>
              </div>
              {lastResult.fiscalReceipt?.fnNumber && lastResult.fiscalReceipt?.fdNumber ? (
                <div className="text-[12px] text-[var(--text-secondary)] tabular-nums">
                  ФН {lastResult.fiscalReceipt.fnNumber} · ФД {lastResult.fiscalReceipt.fdNumber} ·
                  ФПД {lastResult.fiscalReceipt.fpdCode ?? '—'}
                </div>
              ) : null}
              {lastResult.fiscalNotice && (
                <p className="text-[12px] text-[var(--text-secondary)]">{lastResult.fiscalNotice}</p>
              )}
              {lastResult.preFiscalValidation?.checks.some((c) => c.status === 'BLOCKED') ? (
                <div className="text-[12px] text-[var(--status-error)] space-y-0.5">
                  {lastResult.preFiscalValidation.checks
                    .filter((c) => c.status === 'BLOCKED')
                    .map((check) => (
                      <div key={check.code}>• {check.message}</div>
                    ))}
                </div>
              ) : null}
            </div>
            <Button variant="ghost" size="sm" onClick={() => setLastResult(null)}>
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </SurfaceCard>
      )}

      {/* Main 2-column Cashier Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left: Fast Product Search & Quick Add */}
        <div className="xl:col-span-7 space-y-3">
          <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search
                  className="w-4 h-4 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  strokeWidth={ICON_STROKE}
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Поиск по названию, SKU или сканирование штрихкода (Enter)..."
                  className="w-full h-9 pl-8 pr-8 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </button>
                )}
              </div>
              <span className="text-[12px] text-[var(--text-muted)] whitespace-nowrap">
                Склад: {selectedRegister.warehouseName ?? '—'}
              </span>
            </div>

            {productsError && (
              <div className="text-[12px] text-[var(--status-error)]">{productsError}</div>
            )}

            <div className="divide-y divide-[var(--divider)] max-h-[540px] overflow-y-auto -mx-3.5 px-3.5">
              {productsLoading && products.length === 0 ? (
                <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                  Поиск товаров...
                </div>
              ) : products.length === 0 ? (
                <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                  Товары не найдены. Введите название, SKU или штрихкод.
                </div>
              ) : (
                products.map((product) => {
                  const stockNum =
                    product.physicalQty !== null ? Number.parseFloat(product.physicalQty) : null;
                  const outOfStock = stockNum !== null && stockNum <= 0;
                  return (
                    <button
                      key={product.id}
                      type="button"
                      onClick={() => addProductToCart(product)}
                      className="w-full py-2.5 px-2 -mx-2 rounded-[var(--radius-sm)] flex items-center justify-between gap-3 text-left hover:bg-[var(--table-row-hover)] transition-colors duration-100 cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {product.name}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)] flex flex-wrap items-center gap-2 mt-0.5 tabular-nums">
                          {product.sku && <span>SKU: {product.sku}</span>}
                          {product.primaryBarcode && <span>ШК: {product.primaryBarcode}</span>}
                          <span>Ед.: {product.unit}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right tabular-nums">
                          <div className="text-[13px] font-medium text-[var(--text-primary)]">
                            {formatMoneyRu(product.retailPrice)}
                          </div>
                          <div
                            className={`text-[11.5px] ${
                              product.isStockUnknown
                                ? 'text-[var(--status-warn)]'
                                : outOfStock
                                  ? 'text-[var(--status-error)]'
                                  : 'text-[var(--text-muted)]'
                            }`}
                          >
                            {product.isStockUnknown
                              ? 'Остаток неизвестен'
                              : `Остаток: ${product.physicalQty ?? '0'} ${product.unit}`}
                          </div>
                        </div>
                        <span className="inline-flex items-center justify-center w-7 h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                          <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </SurfaceCard>
        </div>

        {/* Right: Active Cart & Payment Terminal */}
        <div className="xl:col-span-5 space-y-3">
          <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
            <SectionTitle
              title="Текущий чек"
              meta={cart.length > 0 ? `${cart.length} поз.` : 'Пусто'}
              icon={<ShoppingCart className="w-4 h-4 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />}
              action={
                cart.length > 0 ? (
                  <Button variant="ghost" size="sm" onClick={clearCart}>
                    Очистить
                  </Button>
                ) : null
              }
            />

            {/* Customer picker */}
            <div className="relative">
              {selectedCustomer ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[12.5px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <User className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" strokeWidth={ICON_STROKE} />
                    <span className="font-medium text-[var(--text-primary)] truncate">
                      {selectedCustomer.fullName}
                    </span>
                    {discountPct > 0 && (
                      <StatusText tone="info">Скидка {discountPct}%</StatusText>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCustomer(null);
                      setCustomerQuery('');
                    }}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </button>
                </div>
              ) : (
                <div>
                  <FieldInput
                    size="sm"
                    value={customerQuery}
                    onFocus={() => setCustomerDropdownOpen(true)}
                    onBlur={() => window.setTimeout(() => setCustomerDropdownOpen(false), 180)}
                    onChange={(e) => {
                      setCustomerQuery(e.target.value);
                      setCustomerDropdownOpen(true);
                    }}
                    placeholder="Покупатель (необязательно): имя, телефон или email..."
                  />
                  {customerDropdownOpen && customerResults.length > 0 && (
                    <div className="absolute z-20 left-0 right-0 mt-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] max-h-48 overflow-y-auto p-1">
                      {customerResults.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onMouseDown={() => {
                            setSelectedCustomer(c);
                            setCustomerQuery('');
                            setCustomerDropdownOpen(false);
                          }}
                          className="w-full px-2 py-1.5 rounded-[var(--radius-xs)] text-left text-[12.5px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <span className="truncate text-[var(--text-primary)]">{c.fullName}</span>
                          <span className="text-[11.5px] text-[var(--text-muted)] shrink-0 tabular-nums">
                            {c.phone ?? c.email ?? ''}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <Divider />

            {/* Cart lines */}
            {cart.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                Выберите товары слева или отсканируйте штрихкод
              </div>
            ) : (
              <div className="divide-y divide-[var(--divider)] max-h-[260px] overflow-y-auto">
                {cart.map((line) => {
                  const lineTotal =
                    line.qty * line.unitPrice * (1 - discountPct / 100);
                  const isShort =
                    line.isStockUnknown ||
                    (line.availableQty !== null && line.qty > line.availableQty);
                  return (
                    <div key={line.productId} className="py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                          {line.name}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)] tabular-nums flex items-center gap-2">
                          <span>{formatMoneyRu(line.unitPrice)} / {line.unit}</span>
                          {isShort && (
                            <span className="text-[var(--status-warn)]">• Нехватка остатка</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateLineQty(line.productId, line.qty - 1)}
                          className="w-6 h-6 rounded-[var(--radius-xs)] border border-[var(--border-subtle)] flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <Minus className="w-3 h-3" strokeWidth={ICON_STROKE} />
                        </button>
                        <span className="w-8 text-center text-[12.5px] tabular-nums font-medium">
                          {line.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateLineQty(line.productId, line.qty + 1)}
                          className="w-6 h-6 rounded-[var(--radius-xs)] border border-[var(--border-subtle)] flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <Plus className="w-3 h-3" strokeWidth={ICON_STROKE} />
                        </button>
                        <span className="w-20 text-right text-[12.5px] font-medium tabular-nums">
                          {formatMoneyRu(lineTotal)}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeLine(line.productId)}
                          className="p-1 text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <Divider />

            {/* Totals */}
            <div className="space-y-1 text-[13px] tabular-nums">
              {discountPct > 0 && (
                <div className="flex justify-between text-[var(--text-secondary)]">
                  <span>Сумма без скидки</span>
                  <span>{formatMoneyRu(cartSubtotal)}</span>
                </div>
              )}
              <div className="flex justify-between items-baseline">
                <span className="text-[13px] font-medium text-[var(--text-primary)]">К оплате</span>
                <span className="text-[20px] font-semibold text-[var(--text-primary)]">
                  {formatMoneyRu(cartTotal)}
                </span>
              </div>
            </div>

            {/* Payment method selector */}
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-[var(--text-secondary)]">Способ оплаты</span>
                <button
                  type="button"
                  onClick={() => {
                    if (paymentMode === 'single') {
                      setPaymentMode('mixed');
                      setMixedLegs([
                        { id: 'leg-1', paymentMethod: 'cash', amount: cartTotal > 0 ? cartTotal.toFixed(2) : '' },
                        { id: 'leg-2', paymentMethod: 'card', amount: '' },
                      ]);
                    } else {
                      setPaymentMode('single');
                    }
                  }}
                  className="text-[12px] text-[var(--accent-blue-text)] hover:underline cursor-pointer"
                >
                  {paymentMode === 'single' ? 'Смешанная оплата' : 'Один способ оплаты'}
                </button>
              </div>

              {paymentMode === 'single' ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'cash', label: 'Наличные', Icon: Banknote },
                        { id: 'card', label: 'Карта', Icon: CreditCard },
                        { id: 'sbp', label: 'СБП', Icon: QrCode },
                      ] as const
                    ).map(({ id, label, Icon }) => {
                      const active = singleMethod === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setSingleMethod(id)}
                          className={`h-9 px-2 rounded-[var(--radius-sm)] border text-[12.5px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                            active
                              ? 'border-[var(--border-strong)] bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover-subtle)]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {singleMethod === 'cash' && cartTotal > 0 && (
                    <div className="flex items-center gap-2">
                      <FieldInput
                        size="sm"
                        type="number"
                        step="0.01"
                        min="0"
                        value={cashTendered}
                        onChange={(e) => setCashTendered(e.target.value)}
                        placeholder="Получено наличными (для расчёта сдачи)"
                      />
                      {cashChange !== null && (
                        <span
                          className={`text-[12px] whitespace-nowrap tabular-nums font-medium ${
                            cashChange >= 0 ? 'text-[var(--status-ok)]' : 'text-[var(--status-error)]'
                          }`}
                        >
                          Сдача: {formatMoneyRu(cashChange)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {mixedLegs.map((leg, idx) => (
                    <div key={leg.id} className="grid grid-cols-12 gap-2 items-center">
                      <div className="col-span-5">
                        <FieldSelect
                          size="sm"
                          value={leg.paymentMethod}
                          onChange={(e) =>
                            setMixedLegs((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, paymentMethod: e.target.value as PosPaymentMethod }
                                  : item,
                              ),
                            )
                          }
                        >
                          {(['cash', 'card', 'sbp'] as const).map((m) => (
                            <option key={m} value={m}>
                              {PAYMENT_METHOD_LABELS[m]}
                            </option>
                          ))}
                        </FieldSelect>
                      </div>
                      <div className="col-span-6">
                        <FieldInput
                          size="sm"
                          type="number"
                          step="0.01"
                          min="0"
                          value={leg.amount}
                          onChange={(e) =>
                            setMixedLegs((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, amount: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder="0.00"
                        />
                      </div>
                      <div className="col-span-1 text-right">
                        {mixedLegs.length > 2 && (
                          <button
                            type="button"
                            onClick={() =>
                              setMixedLegs((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between text-[12px] tabular-nums">
                    <button
                      type="button"
                      onClick={() =>
                        setMixedLegs((prev) => [
                          ...prev,
                          { id: `leg-${Date.now()}`, paymentMethod: 'sbp', amount: '' },
                        ])
                      }
                      className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      + Добавить часть оплаты
                    </button>
                    <span
                      className={
                        Math.abs(mixedLegsSum - cartTotal) < 0.01
                          ? 'text-[var(--status-ok)]'
                          : 'text-[var(--status-warn)]'
                      }
                    >
                      Внесено: {formatMoneyRu(mixedLegsSum)} / {formatMoneyRu(cartTotal)}
                    </span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <FieldInput
                  size="sm"
                  value={electronicContact}
                  onChange={(e) => setElectronicContact(e.target.value)}
                  placeholder="Email / тел. для электронного чека"
                />
                <FieldInput
                  size="sm"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Комментарий к чеку"
                />
              </div>

              {hasShortageInCart && (
                <label className="flex items-center gap-2 text-[12px] text-[var(--status-warn)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmNegativeStock}
                    onChange={(e) => setConfirmNegativeStock(e.target.checked)}
                  />
                  Подтвердить продажу при нехватке/неизвестном остатке на складе
                </label>
              )}

              {checkoutError && (
                <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] text-[var(--status-error)] text-[12px]">
                  {checkoutError}
                </div>
              )}

              <Button
                variant="primary"
                className="w-full h-10 text-[13.5px]"
                disabled={
                  submitting ||
                  cart.length === 0 ||
                  !activeShift ||
                  activeShift.isDurationExceeded
                }
                onClick={handleCheckout}
              >
                {submitting
                  ? 'Проведение и фискализация...'
                  : `Провести продажу · ${formatMoneyRu(cartTotal)}`}
              </Button>
            </div>
          </SurfaceCard>
        </div>
      </div>
    </div>
  );
}
