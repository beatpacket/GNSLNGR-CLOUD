import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Banknote,
  Barcode,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  Package,
  Plus,
  QrCode,
  Receipt,
  RotateCcw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Unlock,
  User,
  Wallet,
  X,
} from 'lucide-react';
import type {
  PosCheckoutResultDto,
  PosPaymentMethod,
  PosRelatedProductItemDto,
  PosWorkspaceContextResponse,
  SalesCustomerSearchItemDto,
  SalesProductSearchItemDto,
  WarehouseRecordDto,
} from '../../../shared/index.ts';
import { useAuth } from '../app/AuthContext.tsx';
import { apiClient, ApiClientError } from '../services/api.ts';
import { PosOperationsTab } from './pos/PosOperationsTab.tsx';
import {
  FISCAL_STATUS_META,
  formatDateTimeRu,
  formatDurationMinutes,
  formatMoneyRu,
  formatQtyUnit,
  formatUnitRu,
  makeIdempotencyKey,
  PAYMENT_METHOD_LABELS,
} from './pos/posFormatters.ts';

const TERMINAL_DRAFT_STORAGE_KEY = 'gunslinger_pos_terminal_draft_v1';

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
  primaryImageUrl: string | null;
  categoryName: string | null;
}

interface PaymentLegDraft {
  id: string;
  paymentMethod: PosPaymentMethod;
  amount: string;
}

interface StoredTerminalDraft {
  cart: CartLine[];
  selectedCustomer: SalesCustomerSearchItemDto | null;
  singleMethod: PosPaymentMethod;
  paymentMode: 'single' | 'mixed';
}

function readStoredDraft(): StoredTerminalDraft {
  try {
    const raw = sessionStorage.getItem(TERMINAL_DRAFT_STORAGE_KEY);
    if (!raw) {
      return { cart: [], selectedCustomer: null, singleMethod: 'cash', paymentMode: 'single' };
    }
    const parsed = JSON.parse(raw) as Partial<StoredTerminalDraft>;
    return {
      cart: Array.isArray(parsed.cart) ? parsed.cart : [],
      selectedCustomer: parsed.selectedCustomer ?? null,
      singleMethod:
        parsed.singleMethod === 'card' || parsed.singleMethod === 'sbp'
          ? parsed.singleMethod
          : 'cash',
      paymentMode: parsed.paymentMode === 'mixed' ? 'mixed' : 'single',
    };
  } catch {
    return { cart: [], selectedCustomer: null, singleMethod: 'cash', paymentMode: 'single' };
  }
}

function ProductThumb({
  imageUrl,
  name,
  categoryName,
  size = 'md',
}: {
  imageUrl?: string | null;
  name: string;
  categoryName?: string | null;
  size?: 'sm' | 'md' | 'card';
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [imageUrl]);

  const initials = useMemo(() => {
    const words = name.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '•';
    if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
    return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase();
  }, [name]);

  if (size === 'card') {
    return (
      <div className="relative w-full aspect-[4/3] rounded-lg bg-[#F5F6F8] overflow-hidden flex items-center justify-center shrink-0">
        {imageUrl && !failed ? (
          <img
            src={imageUrl}
            alt={name}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-1 px-3 text-center select-none">
            <span className="text-[18px] font-semibold tracking-[-0.02em] text-[#9CA3AF]">
              {initials}
            </span>
            {categoryName && (
              <span className="text-[10.5px] text-[#9CA3AF] truncate max-w-full">
                {categoryName}
              </span>
            )}
          </div>
        )}
      </div>
    );
  }

  const dim = size === 'sm' ? 'w-10 h-10 rounded-lg text-[11px]' : 'w-12 h-12 rounded-lg text-[12px]';
  return (
    <div
      className={`${dim} bg-[#F5F6F8] overflow-hidden flex items-center justify-center shrink-0`}
    >
      {imageUrl && !failed ? (
        <img
          src={imageUrl}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <span className="font-semibold text-[#9CA3AF] select-none">{initials}</span>
      )}
    </div>
  );
}

function KeyCap({ children, inverted = false }: { children: React.ReactNode; inverted?: boolean }) {
  return (
    <kbd
      className={`inline-flex items-center justify-center px-1.5 h-[20px] rounded text-[10.5px] font-medium font-[JetBrains_Mono,monospace] tracking-tight shrink-0 ${
        inverted
          ? 'bg-white/15 text-white/90 border border-white/20'
          : 'bg-[#F3F4F6] text-[#6B7280] border border-[#E5E7EB]'
      }`}
    >
      {children}
    </kbd>
  );
}

interface PosTerminalPageProps {
  onNavigate: (path: string) => void;
  standalone?: boolean;
}

export function PosTerminalPage({ onNavigate, standalone = false }: PosTerminalPageProps) {
  const { hasPermission } = useAuth();
  const canOperatePos = hasPermission('pos.operate');
  const canManageShift = hasPermission('pos.shift.manage');
  const canManageKkt = hasPermission('pos.kkt.manage');
  const canReadFiscal = hasPermission('pos.fiscal.read');

  // Context & registers
  const [selectedRegisterId, setSelectedRegisterId] = useState('');
  const [context, setContext] = useState<PosWorkspaceContextResponse | null>(null);
  const [contextLoading, setContextLoading] = useState(true);
  const [contextError, setContextError] = useState<string | null>(null);

  // First-time launch state (when no cash_registers exist yet)
  const [warehouses, setWarehouses] = useState<WarehouseRecordDto[]>([]);
  const [setupWarehouseId, setSetupWarehouseId] = useState('');
  const [setupRegisterName, setSetupRegisterName] = useState('Основная касса');
  const [openingCash, setOpeningCash] = useState('0');
  const [openingCashTouched, setOpeningCashTouched] = useState(false);
  const [openingShiftBusy, setOpeningShiftBusy] = useState(false);
  const [openingShiftError, setOpeningShiftError] = useState<string | null>(null);

  // Catalog search & related items
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<SalesProductSearchItemDto[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const searchSeqRef = useRef(0);
  const [relatedProducts, setRelatedProducts] = useState<PosRelatedProductItemDto[]>([]);
  const [relatedLoading, setRelatedLoading] = useState(false);

  // Persistent receipt draft
  const initialDraft = useMemo(() => readStoredDraft(), []);
  const [cart, setCart] = useState<CartLine[]>(initialDraft.cart);
  const [selectedCustomer, setSelectedCustomer] = useState<SalesCustomerSearchItemDto | null>(
    initialDraft.selectedCustomer,
  );
  const [paymentMode, setPaymentMode] = useState<'single' | 'mixed'>(initialDraft.paymentMode);
  const [singleMethod, setSingleMethod] = useState<PosPaymentMethod>(initialDraft.singleMethod);

  // Customer picker
  const [customerOpen, setCustomerOpen] = useState(false);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<SalesCustomerSearchItemDto[]>([]);

  // Payment details
  const [cashTendered, setCashTendered] = useState('');
  const [mixedLegs, setMixedLegs] = useState<PaymentLegDraft[]>([
    { id: 'leg-1', paymentMethod: 'cash', amount: '' },
    { id: 'leg-2', paymentMethod: 'card', amount: '' },
  ]);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [electronicContact, setElectronicContact] = useState('');
  const [note, setNote] = useState('');
  const [confirmNegativeStock, setConfirmNegativeStock] = useState(false);

  // Checkout state
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{
    result: PosCheckoutResultDto;
    changeDue: number | null;
  } | null>(null);
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState<string>(() =>
    makeIdempotencyKey('pos-sale'),
  );
  const [justAddedId, setJustAddedId] = useState<string | null>(null);

  // Terminal drawers & fullscreen
  const [drawer, setDrawer] = useState<'none' | 'shift' | 'operations'>('none');
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Shift drawer controls
  const [cashOpType, setCashOpType] = useState<'cash_in' | 'cash_out'>('cash_in');
  const [cashOpAmount, setCashOpAmount] = useState('');
  const [cashOpReason, setCashOpReason] = useState('');
  const [cashOpBusy, setCashOpBusy] = useState(false);
  const [actualCash, setActualCash] = useState('');
  const [closingNote, setClosingNote] = useState('');
  const [closingBusy, setClosingBusy] = useState(false);
  const [shiftDrawerNotice, setShiftDrawerNotice] = useState<string | null>(null);
  const [shiftDrawerError, setShiftDrawerError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const customerInputRef = useRef<HTMLInputElement | null>(null);

  // Persist active cart across ERP navigation so cashier never loses an open receipt
  useEffect(() => {
    try {
      const payload: StoredTerminalDraft = {
        cart,
        selectedCustomer,
        singleMethod,
        paymentMode,
      };
      sessionStorage.setItem(TERMINAL_DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [cart, selectedCustomer, singleMethod, paymentMode]);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore fullscreen restrictions inside iframe
    }
  }, []);

  const loadContext = useCallback(async () => {
    setContextLoading(true);
    setContextError(null);
    try {
      const data = await apiClient.getPosContext(selectedRegisterId || undefined);
      setContext(data);
      if (!selectedRegisterId && data.registers.length > 0) {
        const activeOne = data.registers.find((r) => r.openShiftId) ?? data.registers[0]!;
        setSelectedRegisterId(activeOne.id);
      }
    } catch (err) {
      setContextError(
        err instanceof Error ? err.message : 'Не удалось загрузить состояние кассового терминала',
      );
    } finally {
      setContextLoading(false);
    }
  }, [selectedRegisterId]);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  const selectedRegister = useMemo(() => {
    if (!context) return null;
    return (
      context.registers.find((r) => r.id === selectedRegisterId) ?? context.registers[0] ?? null
    );
  }, [context, selectedRegisterId]);

  const activeShift = context?.activeShift ?? null;
  const hasActiveKkt = Boolean(selectedRegister?.activeKktRegistration);
  const warehouseId = activeShift?.warehouseId ?? selectedRegister?.warehouseId ?? null;
  const lastClosedShift = context?.lastClosedShift ?? null;
  const prevShiftCashStr =
    lastClosedShift?.actualCash ??
    lastClosedShift?.expectedCash ??
    lastClosedShift?.totals?.computedExpectedCash ??
    null;

  // Prefill opening cash from previous closed shift once loaded (if cashier hasn't typed a custom value)
  useEffect(() => {
    if (activeShift || openingCashTouched || !prevShiftCashStr) return;
    const num = Number.parseFloat(prevShiftCashStr);
    if (Number.isFinite(num) && num >= 0) {
      setOpeningCash(Number.isInteger(num) ? String(num) : num.toFixed(2));
    }
  }, [activeShift, openingCashTouched, prevShiftCashStr]);

  // Load warehouses if no register exists yet
  useEffect(() => {
    if (!context || context.registers.length > 0) return;
    let cancelled = false;
    apiClient
      .getWarehouses()
      .then((res) => {
        if (cancelled) return;
        setWarehouses(res.items);
        if (res.items.length > 0) {
          setSetupWarehouseId((prev) => prev || res.items[0]!.id);
        }
      })
      .catch(() => {
        if (!cancelled) setWarehouses([]);
      });
    return () => {
      cancelled = true;
    };
  }, [context]);

  // Search products when shift is open (race-safe & ultra-responsive)
  const loadProducts = useCallback(
    async (q: string) => {
      const seq = ++searchSeqRef.current;
      if (!warehouseId || !activeShift) {
        setProducts([]);
        setHighlightedIndex(0);
        return;
      }
      setProductsLoading(true);
      try {
        const res = await apiClient.searchPosProducts({ warehouseId, q, limit: 24 });
        if (seq !== searchSeqRef.current) return;
        setProducts(res.items);
        setHighlightedIndex(0);
      } catch {
        if (seq !== searchSeqRef.current) return;
        setProducts([]);
        setHighlightedIndex(0);
      } finally {
        if (seq === searchSeqRef.current) {
          setProductsLoading(false);
        }
      }
    },
    [warehouseId, activeShift],
  );

  useEffect(() => {
    if (!activeShift) return;
    const timer = window.setTimeout(() => {
      void loadProducts(query);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [query, loadProducts, activeShift]);

  // Load instant companion / related products whenever cart changes
  const cartProductIdsKey = useMemo(
    () => cart.map((line) => line.productId).join(','),
    [cart],
  );

  useEffect(() => {
    if (!warehouseId || !activeShift) {
      setRelatedProducts([]);
      return;
    }
    let cancelled = false;
    setRelatedLoading(true);
    const ids = cartProductIdsKey ? cartProductIdsKey.split(',').filter(Boolean) : [];
    apiClient
      .getPosRelatedProducts({ warehouseId, productIds: ids, limit: 8 })
      .then((res) => {
        if (!cancelled) setRelatedProducts(res.items);
      })
      .catch(() => {
        if (!cancelled) setRelatedProducts([]);
      })
      .finally(() => {
        if (!cancelled) setRelatedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [warehouseId, activeShift, cartProductIdsKey]);

  // Customer search
  useEffect(() => {
    if (!customerOpen) return;
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiClient.searchPosCustomers({ q: customerQuery, limit: 8 });
        setCustomerResults(res.items);
      } catch {
        setCustomerResults([]);
      }
    }, 160);
    return () => window.clearTimeout(timer);
  }, [customerQuery, customerOpen]);

  // Focus search input automatically when shift opens
  useEffect(() => {
    if (activeShift && drawer === 'none') {
      const t = window.setTimeout(() => searchInputRef.current?.focus(), 60);
      return () => window.clearTimeout(t);
    }
  }, [activeShift, drawer]);

  // Cart helpers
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
          primaryImageUrl: product.primaryImageUrl ?? null,
          categoryName: product.categoryName ?? null,
        },
      ];
    });
    setCheckoutError(null);
    setPendingIdempotencyKey(makeIdempotencyKey('pos-sale'));
    setJustAddedId(product.id);
    window.setTimeout(() => {
      setJustAddedId((curr) => (curr === product.id ? null : curr));
    }, 550);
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
    setCustomerOpen(false);
    setCashTendered('');
    setElectronicContact('');
    setNote('');
    setExtrasOpen(false);
    setConfirmNegativeStock(false);
    setCheckoutError(null);
    setPendingIdempotencyKey(makeIdempotencyKey('pos-sale'));
  }, []);

  // Pricing math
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

  const totalItemsQty = useMemo(
    () => cart.reduce((acc, line) => acc + line.qty, 0),
    [cart],
  );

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

  // Open shift (and auto-create register if none exists yet)
  const handleOpenShiftFlow = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setOpeningShiftBusy(true);
    setOpeningShiftError(null);
    try {
      let targetRegisterId = selectedRegister?.id ?? '';

      if (!targetRegisterId) {
        if (!canManageKkt) {
          throw new Error('Попросите администратора создать рабочее место кассы.');
        }
        if (!setupWarehouseId) {
          throw new Error('Выберите склад для кассового терминала.');
        }
        const created = await apiClient.createPosRegister({
          warehouseId: setupWarehouseId,
          code: 'POS-01',
          name: setupRegisterName.trim() || 'Основная касса',
          isActive: true,
        });
        targetRegisterId = created.register.id;
        setSelectedRegisterId(targetRegisterId);
      }

      const openingVal = Math.max(0, Number.parseFloat(openingCash.replace(',', '.')) || 0);
      await apiClient.openPosShift({
        cashRegisterId: targetRegisterId,
        openingCash: openingVal.toFixed(2),
        maxDurationHours: 24,
        idempotencyKey: makeIdempotencyKey(`shift-open-${targetRegisterId}`),
      });

      setOpeningCash('0');
      await loadContext();
    } catch (err) {
      setOpeningShiftError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Не удалось открыть кассовую смену',
      );
    } finally {
      setOpeningShiftBusy(false);
    }
  };

  // Checkout sale
  const handleCheckout = useCallback(async () => {
    if (!activeShift) return;
    if (activeShift.isDurationExceeded) {
      setCheckoutError('Смена превысила лимит 24 часа. Закройте смену (F9) и откройте новую.');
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
        `Сумма оплаты (${formatMoneyRu(mixedLegsSum)}) не совпадает с итогом (${formatMoneyRu(cartTotal)}).`,
      );
      return;
    }

    const changeSnapshot = cashChange !== null && cashChange >= 0 ? cashChange : null;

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

      setLastResult({ result, changeDue: changeSnapshot });
      clearCart();
      await loadContext();
      await loadProducts('');
      setQuery('');
      searchInputRef.current?.focus();
    } catch (err) {
      setCheckoutError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Ошибка проведения продажи',
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    activeShift,
    cart,
    paymentMode,
    singleMethod,
    cartTotal,
    mixedLegs,
    mixedLegsSum,
    cashChange,
    selectedCustomer,
    electronicContact,
    confirmNegativeStock,
    note,
    pendingIdempotencyKey,
    clearCart,
    loadContext,
    loadProducts,
  ]);

  // Shift drawer actions
  const handleAddCashOp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    const amt = Number.parseFloat(cashOpAmount.replace(',', '.'));
    if (!Number.isFinite(amt) || amt <= 0) {
      setShiftDrawerError('Укажите сумму больше 0.');
      return;
    }
    setCashOpBusy(true);
    setShiftDrawerError(null);
    setShiftDrawerNotice(null);
    try {
      await apiClient.addPosShiftOperation(activeShift.id, {
        operationType: cashOpType,
        amount: amt.toFixed(2),
        reason: cashOpReason.trim() || (cashOpType === 'cash_in' ? 'Внесение в кассу' : 'Инкассация / изъятие'),
        idempotencyKey: makeIdempotencyKey(`shift-op-${activeShift.id}`),
      });
      setCashOpAmount('');
      setCashOpReason('');
      setShiftDrawerNotice(
        cashOpType === 'cash_in'
          ? `Внесение ${formatMoneyRu(amt)} зафиксировано.`
          : `Изъятие ${formatMoneyRu(amt)} зафиксировано.`,
      );
      await loadContext();
    } catch (err) {
      setShiftDrawerError(
        err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка операции',
      );
    } finally {
      setCashOpBusy(false);
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    const val = Number.parseFloat((actualCash || activeShift.totals.computedExpectedCash).replace(',', '.'));
    if (!Number.isFinite(val) || val < 0) {
      setShiftDrawerError('Укажите корректную сумму наличных в ящике.');
      return;
    }
    setClosingBusy(true);
    setShiftDrawerError(null);
    setShiftDrawerNotice(null);
    try {
      await apiClient.closePosShift(activeShift.id, {
        actualCash: val.toFixed(2),
        closingNote: closingNote.trim() || null,
        expectedVersion: activeShift.version,
      });
      setActualCash('');
      setClosingNote('');
      setDrawer('none');
      clearCart();
      await loadContext();
    } catch (err) {
      setShiftDrawerError(
        err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка закрытия смены',
      );
    } finally {
      setClosingBusy(false);
    }
  };

  // Global keyboard shortcuts for fast cashier workflow
  useEffect(() => {
    if (!activeShift) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (drawer !== 'none') {
          e.preventDefault();
          setDrawer('none');
          return;
        }
        if (customerOpen) {
          e.preventDefault();
          setCustomerOpen(false);
          return;
        }
        if (query) {
          e.preventDefault();
          setQuery('');
          return;
        }
      }
      if (e.key === 'F2') {
        e.preventDefault();
        setDrawer('none');
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'F4') {
        e.preventDefault();
        setDrawer('none');
        setCustomerOpen((prev) => !prev);
        window.setTimeout(() => customerInputRef.current?.focus(), 40);
      } else if (e.key === 'F5') {
        e.preventDefault();
        setPaymentMode('single');
        setSingleMethod('cash');
      } else if (e.key === 'F6') {
        e.preventDefault();
        setPaymentMode('single');
        setSingleMethod('card');
      } else if (e.key === 'F7') {
        e.preventDefault();
        setPaymentMode('single');
        setSingleMethod('sbp');
      } else if (e.key === 'F8') {
        e.preventDefault();
        setDrawer((prev) => (prev === 'operations' ? 'none' : 'operations'));
      } else if (e.key === 'F9') {
        e.preventDefault();
        setShiftDrawerError(null);
        setShiftDrawerNotice(null);
        setDrawer((prev) => (prev === 'shift' ? 'none' : 'shift'));
      } else if (e.key === 'F10') {
        e.preventDefault();
        setPaymentMode((prev) => {
          if (prev === 'single') {
            setMixedLegs([
              { id: 'leg-1', paymentMethod: 'cash', amount: cartTotal > 0 ? cartTotal.toFixed(2) : '' },
              { id: 'leg-2', paymentMethod: 'card', amount: '' },
            ]);
            return 'mixed';
          }
          return 'single';
        });
      } else if ((e.ctrlKey && e.key === 'Enter') || e.key === 'F12') {
        if (drawer === 'none' && cart.length > 0 && !submitting) {
          e.preventDefault();
          void handleCheckout();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeShift, drawer, customerOpen, query, cart.length, submitting, cartTotal, handleCheckout]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!query.trim()) return;

    if (e.key === 'ArrowDown' && products.length > 0) {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.min(products.length - 1, prev + 1));
      return;
    }
    if (e.key === 'ArrowUp' && products.length > 0) {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    if (e.key === 'Enter') {
      const normalized = query.trim().toLowerCase();
      const exactMatch = products.find(
        (p) =>
          p.primaryBarcode?.toLowerCase() === normalized ||
          p.sku?.toLowerCase() === normalized,
      );
      if (exactMatch) {
        e.preventDefault();
        addProductToCart(exactMatch);
        setQuery('');
      } else if (products.length > 0) {
        e.preventDefault();
        const chosen = products[highlightedIndex] ?? products[0];
        if (chosen) {
          addProductToCart(chosen);
          setQuery('');
        }
      }
    }
  };

  const todayFormatted = useMemo(() => {
    return new Date().toLocaleDateString('ru-RU', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
  }, []);

  const quickCashPresets = useMemo(() => {
    if (cartTotal <= 0) return [];
    const set = new Set<number>();
    const ceil100 = Math.ceil(cartTotal / 100) * 100;
    const ceil500 = Math.ceil(cartTotal / 500) * 500;
    const ceil1000 = Math.ceil(cartTotal / 1000) * 1000;
    const ceil5000 = Math.ceil(cartTotal / 5000) * 5000;
    for (const v of [ceil100, ceil500, ceil1000, ceil5000]) {
      if (v > cartTotal && set.size < 3) set.add(v);
    }
    return Array.from(set);
  }, [cartTotal]);

  if (!canOperatePos) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-white text-[#111315] font-[Manrope,sans-serif] p-8">
        <div className="max-w-md text-center space-y-3">
          <h1 className="text-[22px] font-semibold tracking-tight">Доступ к терминалу ограничен</h1>
          <p className="text-[14px] text-[#6B7280]">
            У вашей текущей роли нет прав для работы за кассовым терминалом.
          </p>
        </div>
      </div>
    );
  }

  if (contextLoading && !context) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-white text-[#6B7280] font-[Manrope,sans-serif] text-[14px]">
        Загрузка кассового терминала...
      </div>
    );
  }

  /* ==========================================================================
   * SCREEN 1: CLEAN WHITE SHIFT OPENING SCREEN (when no shift is open yet)
   * ========================================================================== */
  if (!activeShift) {
    const needsRegisterSetup = !selectedRegister;
    const prevCashNum = prevShiftCashStr ? Number.parseFloat(prevShiftCashStr) : 0;
    const hasPrevCash = Number.isFinite(prevCashNum) && prevCashNum > 0;
    const prevCashPresetValue = hasPrevCash
      ? Number.isInteger(prevCashNum)
        ? String(prevCashNum)
        : prevCashNum.toFixed(2)
      : null;
    const openingPresets = prevCashPresetValue
      ? Array.from(new Set([prevCashPresetValue, '0', '2000', '5000']))
      : ['0', '2000', '5000', '10000'];
    return (
      <div className="h-full w-full flex flex-col bg-white text-[#111315] font-[Manrope,sans-serif] overflow-y-auto">
        {/* Quiet top utility bar (single-line safe on mobile and desktop) */}
        <header className="h-[54px] px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-[#EAECEF] shrink-0 overflow-hidden">
          <div className="flex items-center gap-2 text-[13px] text-[#6B7280] min-w-0 flex-1">
            <span className="font-semibold text-[#111315] whitespace-nowrap shrink-0">
              <span className="sm:hidden">Касса</span>
              <span className="hidden sm:inline">Кассовый терминал</span>
            </span>
            <span aria-hidden="true" className="shrink-0">·</span>
            <span className="truncate min-w-0">
              {selectedRegister ? selectedRegister.name : 'Первый запуск'}
              {selectedRegister?.warehouseName && (
                <span className="hidden md:inline"> ({selectedRegister.warehouseName})</span>
              )}
            </span>
            <span aria-hidden="true" className="hidden sm:inline shrink-0">·</span>
            <span className="hidden sm:inline whitespace-nowrap shrink-0">
              {hasActiveKkt
                ? selectedRegister?.activeKktRegistration?.modelName ?? 'ККТ активна'
                : 'Без ККТ'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('/pos/settings')}
              title="Настройки кассы"
              aria-label="Настройки кассы"
              className="h-9 px-2.5 sm:px-3 rounded-lg text-[13px] font-medium text-[#4B5563] hover:text-[#111315] hover:bg-[#F3F4F6] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Settings2 className="w-4 h-4 shrink-0" strokeWidth={1.7} />
              <span className="hidden sm:inline">Настройки кассы</span>
            </button>
            {!standalone && (
              <a
                href="/pos?standalone=1"
                target="_blank"
                rel="noopener noreferrer"
                title="Открыть терминал в отдельном окне"
                className="hidden md:inline-flex h-9 px-3 rounded-lg text-[13px] font-medium text-[#4B5563] hover:text-[#111315] hover:bg-[#F3F4F6] items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <ExternalLink className="w-4 h-4 shrink-0" strokeWidth={1.7} />
                <span>Отдельное окно</span>
              </a>
            )}
          </div>
        </header>

        {/* Centered luxury opening canvas */}
        <div className="flex-1 flex items-center justify-center px-6 py-12">
          <form
            onSubmit={handleOpenShiftFlow}
            className="w-full max-w-[460px] space-y-7"
          >
            <div className="space-y-2.5 text-center">
              <div className="text-[13px] text-[#6B7280] capitalize">
                {todayFormatted}
                {selectedRegister ? ` · ${selectedRegister.name}` : ''}
              </div>
              <h1 className="text-[32px] leading-[1.15] font-semibold tracking-[-0.03em] text-[#111315] text-balance">
                {needsRegisterSetup ? 'Запуск кассового терминала' : 'Открыть кассовую смену'}
              </h1>
              <p className="text-[14px] leading-relaxed text-[#6B7280]">
                {hasActiveKkt
                  ? 'Смена откроется на терминале с подключённой ККТ.'
                  : 'Смена откроется сразу в режиме без ККТ — профиль ИП и фискализацию можно подключить позже.'}
              </p>
            </div>

            {contextError && (
              <div className="p-3.5 rounded-xl bg-[#FEF2F2] text-[#DC2626] text-[13px]">
                {contextError}
              </div>
            )}

            <div className="space-y-4">
              {needsRegisterSetup && canManageKkt && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-[12px] font-medium text-[#4B5563]">
                      Склад продаж
                    </label>
                    <select
                      value={setupWarehouseId}
                      onChange={(e) => setSetupWarehouseId(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-[#DCE0E5] bg-white text-[14px] text-[#111315] focus:border-[#111315] focus:outline-none"
                    >
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-[12px] font-medium text-[#4B5563]">
                      Название кассы
                    </label>
                    <input
                      type="text"
                      value={setupRegisterName}
                      onChange={(e) => setSetupRegisterName(e.target.value)}
                      placeholder="Основная касса"
                      className="w-full h-11 px-3.5 rounded-xl border border-[#DCE0E5] bg-white text-[14px] text-[#111315] focus:border-[#111315] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {!needsRegisterSetup && context && context.registers.length > 1 && (
                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium text-[#4B5563]">
                    Кассовое место
                  </label>
                  <select
                    value={selectedRegister?.id ?? ''}
                    onChange={(e) => {
                      setOpeningCashTouched(false);
                      setSelectedRegisterId(e.target.value);
                    }}
                    className="w-full h-11 px-3 rounded-xl border border-[#DCE0E5] bg-white text-[14px] text-[#111315] focus:border-[#111315] focus:outline-none"
                  >
                    {context.registers
                      .filter((r) => r.isActive)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} · {r.warehouseName ?? '—'}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {canManageShift && (
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <label className="block text-[12px] font-medium text-[#4B5563]">
                      Наличные в денежном ящике на начало смены (₽)
                    </label>
                  </div>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={openingCash}
                    onChange={(e) => {
                      setOpeningCashTouched(true);
                      setOpeningCash(e.target.value);
                    }}
                    className="w-full h-12 px-4 rounded-xl border border-[#DCE0E5] bg-white text-[18px] font-semibold tabular-nums text-[#111315] focus:border-[#111315] focus:outline-none"
                  />
                  {lastClosedShift && (
                    <div className="text-[12px] text-[#6B7280] leading-snug">
                      Остаток после прошлой смены №{lastClosedShift.shiftNumber}
                      {lastClosedShift.closedAt
                        ? ` (${formatDateTimeRu(lastClosedShift.closedAt)})`
                        : ''}
                      :{' '}
                      <span className="font-semibold text-[#111315] tabular-nums">
                        {formatMoneyRu(prevShiftCashStr ?? '0')}
                      </span>
                      {hasPrevCash ? ' — подставлен автоматически.' : ' (касса была обнулена).'}
                    </div>
                  )}
                  <div className="grid grid-cols-4 gap-2">
                    {openingPresets.map((preset) => {
                      const isCarryOver = prevCashPresetValue !== null && preset === prevCashPresetValue;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            setOpeningCashTouched(true);
                            setOpeningCash(preset);
                          }}
                          title={isCarryOver ? 'Остаток с прошлой смены' : undefined}
                          className={`h-9 px-1 rounded-lg border text-[12px] sm:text-[12.5px] font-medium tabular-nums transition-colors cursor-pointer whitespace-nowrap overflow-hidden text-ellipsis ${
                            openingCash === preset
                              ? 'border-[#111315] bg-[#111315] text-white'
                              : 'border-[#E5E7EB] bg-[#F9FAFB] text-[#374151] hover:border-[#111315]'
                          }`}
                        >
                          {Number(preset).toLocaleString('ru-RU')} ₽
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {openingShiftError && (
              <div className="p-3.5 rounded-xl bg-[#FEF2F2] text-[#DC2626] text-[13px]">
                {openingShiftError}
              </div>
            )}

            {canManageShift ? (
              <button
                type="submit"
                disabled={openingShiftBusy || (needsRegisterSetup && warehouses.length === 0)}
                className="w-full h-14 px-6 rounded-xl bg-[#111315] hover:bg-[#1F2326] disabled:bg-[#E5E7EB] disabled:text-[#9CA3AF] text-white text-[15.5px] font-semibold inline-flex items-center justify-center gap-3 transition-colors cursor-pointer"
              >
                <Unlock className="w-4 h-4" strokeWidth={2} />
                <span>{openingShiftBusy ? 'Открытие смены...' : 'Открыть смену'}</span>
                <KeyCap inverted>Enter</KeyCap>
              </button>
            ) : (
              <div className="p-4 rounded-xl bg-[#F9FAFB] border border-[#EAECEF] text-center text-[13.5px] text-[#4B5563]">
                Попросите старшего кассира или администратора открыть кассовую смену.
              </div>
            )}

            {needsRegisterSetup && canManageKkt && warehouses.length === 0 && (
              <p className="text-center text-[13px] text-[#6B7280]">
                В системе пока нет складов. Создайте склад в разделе «Склад», затем вернитесь сюда.
              </p>
            )}
          </form>
        </div>
      </div>
    );
  }

  /* ==========================================================================
   * SCREEN 2: ACTIVE LUXURY MINIMALIST WHITE POS TERMINAL
   * ========================================================================== */
  const hasQuery = query.trim().length > 0;
  const relatedHeading =
    cart.length > 0 && relatedProducts.some((p) => p.relationSource === 'bought_together')
      ? 'С этим часто покупают'
      : cart.length > 0
        ? 'Что предложить к чеку'
        : 'Быстрый выбор с фото';

  return (
    <div className="h-full w-full flex flex-col bg-white text-[#111315] font-[Manrope,sans-serif] overflow-hidden relative">
      {/* Minimal Crisp Top Bar */}
      <header className="h-[54px] px-4 sm:px-5 lg:px-6 flex items-center justify-between gap-3 border-b border-[#EAECEF] bg-white shrink-0 overflow-hidden">
        <div className="flex items-center gap-2 text-[13px] text-[#6B7280] min-w-0 flex-1">
          <span className="font-semibold text-[#111315] whitespace-nowrap shrink-0">
            {selectedRegister?.name ?? 'Касса'}
          </span>
          <span aria-hidden="true" className="hidden md:inline shrink-0">·</span>
          <span className="hidden md:inline truncate min-w-0">{selectedRegister?.warehouseName ?? '—'}</span>
          <span aria-hidden="true" className="hidden sm:inline shrink-0">·</span>
          <span
            className={`hidden sm:inline tabular-nums whitespace-nowrap shrink-0 ${
              activeShift.isDurationExceeded ? 'text-[#DC2626] font-medium' : 'text-[#111315] font-medium'
            }`}
          >
            Смена №{activeShift.shiftNumber} · {formatDurationMinutes(activeShift.durationMinutes)}
          </span>
          {activeShift.openedByName && (
            <>
              <span aria-hidden="true" className="hidden lg:inline">·</span>
              <span
                className="hidden lg:inline-flex items-center gap-1.5 text-[#374151] whitespace-nowrap truncate max-w-[200px]"
                title={`Ответственный за смену: ${activeShift.openedByName}`}
              >
                <User className="w-3.5 h-3.5 text-[#6B7280] shrink-0" strokeWidth={1.8} />
                <span className="truncate">{activeShift.openedByName}</span>
              </span>
            </>
          )}
          <span aria-hidden="true" className="hidden xl:inline">·</span>
          <span className="hidden xl:inline whitespace-nowrap text-[#6B7280]">
            {hasActiveKkt
              ? selectedRegister?.activeKktRegistration?.modelName ?? 'ККТ активна'
              : 'Без ККТ'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setDrawer((prev) => (prev === 'operations' ? 'none' : 'operations'))}
            className={`h-9 px-3 rounded-lg text-[12.5px] font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              drawer === 'operations'
                ? 'bg-[#111315] text-white'
                : 'text-[#374151] hover:bg-[#F3F4F6] hover:text-[#111315]'
            }`}
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.8} />
            <span className="hidden sm:inline">Продажи смены</span>
            <KeyCap inverted={drawer === 'operations'}>F8</KeyCap>
          </button>

          <button
            type="button"
            onClick={() => {
              setShiftDrawerError(null);
              setShiftDrawerNotice(null);
              setDrawer((prev) => (prev === 'shift' ? 'none' : 'shift'));
            }}
            className={`h-9 px-3 rounded-lg text-[12.5px] font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              drawer === 'shift'
                ? 'bg-[#111315] text-white'
                : activeShift.isDurationExceeded
                  ? 'bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]'
                  : 'text-[#374151] hover:bg-[#F3F4F6] hover:text-[#111315]'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" strokeWidth={1.8} />
            <span className="hidden sm:inline">Смена и касса</span>
            <KeyCap inverted={drawer === 'shift'}>F9</KeyCap>
          </button>

          {!standalone && (
            <a
              href="/pos?standalone=1"
              target="_blank"
              rel="noopener noreferrer"
              title="Открыть в отдельном окне"
              aria-label="Открыть в отдельном окне"
              className="h-9 w-9 rounded-lg text-[#6B7280] hover:text-[#111315] hover:bg-[#F3F4F6] inline-flex items-center justify-center transition-colors"
            >
              <ExternalLink className="w-4 h-4" strokeWidth={1.8} />
            </a>
          )}

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            title={isFullscreen ? 'Выйти из полноэкранного режима' : 'Во весь экран'}
            aria-label={isFullscreen ? 'Выйти из полноэкранного режима' : 'Во весь экран'}
            className="h-9 w-9 rounded-lg text-[#6B7280] hover:text-[#111315] hover:bg-[#F3F4F6] inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" strokeWidth={1.8} />
            ) : (
              <Maximize2 className="w-4 h-4" strokeWidth={1.8} />
            )}
          </button>
        </div>
      </header>

      {/* Main 2-Column Terminal Split */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* LEFT COLUMN: Search + Instant Companion Visual Shelf + Catalog */}
        <section className="flex-1 min-w-0 flex flex-col bg-white overflow-hidden">
          {/* Hero Barcode & Search Bar */}
          <div className="px-5 lg:px-7 pt-5 pb-4 shrink-0">
            <div className="relative flex items-center h-[54px] rounded-2xl border border-[#DCE0E5] bg-[#FAFBFD] focus-within:bg-white focus-within:border-[#111315] focus-within:shadow-[0_0_0_3px_rgba(17,19,21,0.06)] transition-all">
              <div className="pl-4 pr-2.5 text-[#6B7280] flex items-center gap-1.5 pointer-events-none">
                <Barcode className="w-[19px] h-[19px]" strokeWidth={1.7} />
              </div>
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Сканируйте штрихкод или введите название, артикул товара..."
                className="flex-1 h-full bg-transparent text-[15px] text-[#111315] placeholder:text-[#9CA3AF] focus:outline-none"
              />
              <div className="pr-3.5 flex items-center gap-2">
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Очистить поиск"
                    className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#6B7280] hover:bg-[#ECEEF2] hover:text-[#111315] cursor-pointer"
                  >
                    <X className="w-4 h-4" strokeWidth={1.8} />
                  </button>
                )}
                <KeyCap>F2</KeyCap>
              </div>
            </div>
          </div>

          {/* Scrollable Visual Catalog & Related Products */}
          <div className="flex-1 overflow-y-auto px-5 lg:px-7 pb-7 space-y-7">
            {/* Search Results (shown first when user is actively searching) */}
            {hasQuery && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-[13px] font-semibold text-[#111315]">
                    Результаты поиска
                  </h2>
                  <span className="text-[12px] text-[#6B7280] tabular-nums">
                    {productsLoading ? 'Поиск...' : `${products.length} товаров`}
                  </span>
                </div>

                {productsLoading && products.length === 0 ? (
                  <div className="py-10 text-center text-[13.5px] text-[#9CA3AF]">
                    Ищем по каталогу и штрихкодам...
                  </div>
                ) : products.length === 0 ? (
                  <div className="py-10 text-center text-[13.5px] text-[#9CA3AF]">
                    По запросу «{query}» ничего не найдено
                  </div>
                ) : (
                  <div
                    className={`divide-y divide-[#F0F2F5] border-t border-b border-[#F0F2F5] transition-opacity duration-150 ${
                      productsLoading ? 'opacity-60' : 'opacity-100'
                    }`}
                  >
                    {products.map((product, idx) => {
                      const stockNum =
                        product.physicalQty !== null ? Number.parseFloat(product.physicalQty) : null;
                      const outOfStock = stockNum !== null && stockNum <= 0;
                      const flash = justAddedId === product.id;
                      const isHighlighted = idx === highlightedIndex;
                      return (
                        <button
                          key={product.id}
                          type="button"
                          onMouseEnter={() => setHighlightedIndex(idx)}
                          onClick={() => addProductToCart(product)}
                          className={`w-full py-3 px-2.5 -mx-2.5 rounded-xl flex items-center justify-between gap-4 text-left transition-colors cursor-pointer ${
                            flash
                              ? 'bg-[#ECFDF5]'
                              : isHighlighted
                                ? 'bg-[#F3F4F6]'
                                : 'hover:bg-[#F7F8FA]'
                          }`}
                        >
                          <div className="flex items-center gap-3.5 min-w-0 flex-1">
                            <ProductThumb
                              imageUrl={product.primaryImageUrl}
                              name={product.name}
                              categoryName={product.categoryName}
                              size="md"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-[14.5px] font-medium text-[#111315] truncate">
                                {product.name}
                              </div>
                              <div className="text-[12px] text-[#6B7280] flex flex-wrap items-center gap-x-2 mt-0.5 tabular-nums">
                                {product.sku && <span>Арт. {product.sku}</span>}
                                {product.primaryBarcode && (
                                  <span className="font-[JetBrains_Mono,monospace] text-[11px]">
                                    {product.primaryBarcode}
                                  </span>
                                )}
                                <span
                                  className={
                                    product.isStockUnknown
                                      ? 'text-[#B45309]'
                                      : outOfStock
                                        ? 'text-[#DC2626]'
                                        : 'text-[#6B7280]'
                                  }
                                >
                                  {product.isStockUnknown
                                    ? 'Остаток неизвестен'
                                    : `В наличии: ${formatQtyUnit(product.physicalQty ?? '0', product.unit)}`}
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-3.5 shrink-0">
                            <span className="text-[15.5px] font-semibold text-[#111315] tabular-nums whitespace-nowrap">
                              {formatMoneyRu(product.retailPrice)}
                            </span>
                            <span
                              className={`w-9 h-9 rounded-xl border inline-flex items-center justify-center transition-colors ${
                                isHighlighted
                                  ? 'border-[#111315] bg-[#111315] text-white'
                                  : 'border-[#E5E7EB] bg-white text-[#111315]'
                              }`}
                            >
                              <Plus className="w-4 h-4" strokeWidth={2} />
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Instant Companion / Related Visual Cards Shelf */}
            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#059669]" strokeWidth={1.8} />
                  <h2 className="text-[14px] font-semibold text-[#111315]">
                    {relatedHeading}
                  </h2>
                </div>
                <span className="text-[12px] text-[#9CA3AF]">
                  {cart.length > 0
                    ? 'Подобрано под текущий чек — нажмите для добавления'
                    : 'Нажмите на карточку, чтобы добавить в чек'}
                </span>
              </div>

              {relatedLoading && relatedProducts.length === 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3.5">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="space-y-2 animate-pulse">
                      <div className="w-full aspect-[4/3] rounded-lg bg-[#F3F4F6]" />
                      <div className="h-3.5 w-3/4 rounded bg-[#F3F4F6]" />
                      <div className="h-3.5 w-1/3 rounded bg-[#F3F4F6]" />
                    </div>
                  ))}
                </div>
              ) : relatedProducts.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3.5">
                  {relatedProducts.map((item) => {
                    const stockNum =
                      item.physicalQty !== null ? Number.parseFloat(item.physicalQty) : null;
                    const outOfStock = stockNum !== null && stockNum <= 0;
                    const flash = justAddedId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => addProductToCart(item)}
                        className={`group text-left p-2.5 rounded-xl border transition-all duration-150 cursor-pointer flex flex-col gap-2.5 ${
                          flash
                            ? 'border-[#059669] bg-[#ECFDF5]'
                            : 'border-[#EAECEF] bg-white hover:border-[#111315]'
                        }`}
                      >
                        <ProductThumb
                          imageUrl={item.primaryImageUrl}
                          name={item.name}
                          categoryName={item.categoryName}
                          size="card"
                        />
                        <div className="flex-1 flex flex-col justify-between gap-2 min-w-0">
                          <div className="text-[13px] font-medium leading-snug text-[#111315] line-clamp-2">
                            {item.name}
                          </div>
                          <div className="flex items-end justify-between gap-2 pt-0.5">
                            <div>
                              <div className="text-[14.5px] font-semibold text-[#111315] tabular-nums">
                                {formatMoneyRu(item.retailPrice)}
                              </div>
                              <div
                                className={`text-[11px] tabular-nums ${
                                  outOfStock ? 'text-[#DC2626]' : 'text-[#9CA3AF]'
                                }`}
                              >
                                {item.isStockUnknown
                                  ? 'Остаток ?'
                                  : formatQtyUnit(item.physicalQty ?? '0', item.unit)}
                              </div>
                            </div>
                            <span className="w-7 h-7 rounded-lg bg-[#F3F4F6] group-hover:bg-[#111315] group-hover:text-white text-[#111315] inline-flex items-center justify-center transition-colors shrink-0">
                              <Plus className="w-3.5 h-3.5" strokeWidth={2.2} />
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {/* Full Quick-Pick Catalog List (when search query is empty) */}
            {!hasQuery && products.length > 0 && (
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between">
                  <h2 className="text-[13.5px] font-semibold text-[#111315]">
                    Каталог склада
                  </h2>
                  <span className="text-[12px] text-[#9CA3AF] tabular-nums">
                    Показано {products.length} позиций
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {products.map((product) => {
                    const stockNum =
                      product.physicalQty !== null ? Number.parseFloat(product.physicalQty) : null;
                    const outOfStock = stockNum !== null && stockNum <= 0;
                    const flash = justAddedId === product.id;
                    return (
                      <button
                        key={product.id}
                        type="button"
                        onClick={() => addProductToCart(product)}
                        className={`p-2.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                          flash
                            ? 'border-[#059669] bg-[#ECFDF5]'
                            : 'border-[#F0F2F5] bg-white hover:border-[#D1D5DB] hover:bg-[#FAFBFD]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <ProductThumb
                            imageUrl={product.primaryImageUrl}
                            name={product.name}
                            categoryName={product.categoryName}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium text-[#111315] truncate">
                              {product.name}
                            </div>
                            <div className="text-[11.5px] text-[#9CA3AF] truncate tabular-nums">
                              {product.sku ? `${product.sku} · ` : ''}
                              <span className={outOfStock ? 'text-[#DC2626]' : ''}>
                                {product.isStockUnknown
                                  ? 'Остаток ?'
                                  : formatQtyUnit(product.physicalQty ?? '0', product.unit)}
                              </span>
                            </div>
                          </div>
                        </div>
                        <span className="text-[13.5px] font-semibold text-[#111315] tabular-nums shrink-0">
                          {formatMoneyRu(product.retailPrice)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: RECEIPT & PAYMENT TERMINAL */}
        <aside className="w-full lg:w-[490px] xl:w-[540px] shrink-0 flex flex-col bg-[#F9FAFB] border-t lg:border-t-0 lg:border-l border-[#EAECEF] overflow-hidden">
          {/* Receipt Header */}
          <div className="px-6 py-3.5 flex items-center justify-between gap-3 border-b border-[#EAECEF] bg-white shrink-0">
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#111315]">
                Чек
              </h2>
              <span className="text-[13.5px] text-[#6B7280] tabular-nums">
                {cart.length > 0 ? `${cart.length} поз. · ${totalItemsQty} шт.` : 'Пустой'}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {selectedCustomer ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCustomer(null);
                    setCustomerQuery('');
                  }}
                  title="Убрать покупателя"
                  className="h-10 px-3.5 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] text-[13.5px] font-medium inline-flex items-center gap-2 cursor-pointer max-w-[220px]"
                >
                  <User className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                  <span className="truncate">{selectedCustomer.fullName}</span>
                  {discountPct > 0 && <span className="shrink-0 font-semibold">−{discountPct}%</span>}
                  <X className="w-4 h-4 shrink-0" strokeWidth={2} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setCustomerOpen((prev) => !prev);
                    window.setTimeout(() => customerInputRef.current?.focus(), 40);
                  }}
                  className="h-10 px-3.5 rounded-xl border border-[#DCE0E5] bg-white hover:border-[#111315] text-[13.5px] font-medium text-[#111315] inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <User className="w-4 h-4" strokeWidth={1.9} />
                  <span>Клиент</span>
                  <KeyCap>F4</KeyCap>
                </button>
              )}

              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={clearCart}
                  title="Очистить чек"
                  aria-label="Очистить чек"
                  className="h-10 w-10 rounded-xl border border-[#EAECEF] bg-white text-[#6B7280] hover:border-[#FCA5A5] hover:text-[#DC2626] hover:bg-[#FEF2F2] inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.9} />
                </button>
              )}
            </div>
          </div>

          {/* Inline Customer Search Popover */}
          {customerOpen && !selectedCustomer && (
            <div className="px-6 py-3 bg-white border-b border-[#EAECEF] space-y-2 shrink-0">
              <div className="relative flex items-center">
                <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 pointer-events-none" strokeWidth={1.8} />
                <input
                  ref={customerInputRef}
                  type="text"
                  value={customerQuery}
                  onChange={(e) => setCustomerQuery(e.target.value)}
                  placeholder="Имя, телефон или email покупателя..."
                  className="w-full h-10 pl-9 pr-8 rounded-xl border border-[#DCE0E5] bg-[#FAFBFD] text-[13px] text-[#111315] focus:bg-white focus:border-[#111315] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setCustomerOpen(false)}
                  className="absolute right-2.5 text-[#9CA3AF] hover:text-[#111315] cursor-pointer"
                >
                  <X className="w-4 h-4" strokeWidth={1.8} />
                </button>
              </div>
              {customerResults.length > 0 && (
                <div className="max-h-40 overflow-y-auto divide-y divide-[#F3F4F6] border border-[#EAECEF] rounded-xl bg-white">
                  {customerResults.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCustomer(c);
                        setCustomerQuery('');
                        setCustomerOpen(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-[#F7F8FA] flex items-center justify-between gap-2 text-[12.5px] cursor-pointer"
                    >
                      <span className="font-medium text-[#111315] truncate">{c.fullName}</span>
                      <span className="text-[#6B7280] tabular-nums shrink-0">
                        {c.personalDiscountPct && Number(c.personalDiscountPct) > 0
                          ? `Скидка ${c.personalDiscountPct}%`
                          : c.phone ?? ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Last Sale Success Banner */}
          {lastResult && (
            <div className="mx-5 mt-3.5 p-3.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-start justify-between gap-3 shrink-0">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[#065F46]">
                  <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={2} />
                  <span>
                    Чек {lastResult.result.documentNumber} ·{' '}
                    {formatMoneyRu(lastResult.result.totalAmount)}
                  </span>
                </div>
                {lastResult.changeDue !== null && lastResult.changeDue > 0 && (
                  <div className="text-[13px] font-semibold text-[#047857] tabular-nums">
                    Сдача клиенту: {formatMoneyRu(lastResult.changeDue)}
                  </div>
                )}
                <div className="text-[12px] text-[#047857]/90">
                  {FISCAL_STATUS_META[lastResult.result.fiscalStatus].label}
                  {lastResult.result.fiscalReceipt?.fdNumber
                    ? ` · ФД ${lastResult.result.fiscalReceipt.fdNumber}`
                    : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLastResult(null)}
                className="text-[#059669] hover:text-[#065F46] cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>
          )}

          {/* Receipt Lines */}
          <div className="flex-1 overflow-y-auto px-6 py-2">
            {cart.length === 0 ? (
              <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center px-4 space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-white border border-[#EAECEF] flex items-center justify-center text-[#9CA3AF]">
                  <Receipt className="w-5 h-5" strokeWidth={1.6} />
                </div>
                <div className="space-y-1">
                  <div className="text-[14px] font-medium text-[#374151]">
                    Чек готов к работе
                  </div>
                  <p className="text-[12.5px] text-[#9CA3AF] max-w-[260px]">
                    Отсканируйте штрихкод или нажмите на любой товар слева
                  </p>
                </div>
                <div className="pt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[11.5px] text-[#9CA3AF]">
                  <span className="inline-flex items-center gap-1"><KeyCap>F2</KeyCap> Поиск</span>
                  <span className="inline-flex items-center gap-1"><KeyCap>F5</KeyCap> Наличные</span>
                  <span className="inline-flex items-center gap-1"><KeyCap>F6</KeyCap> Карта</span>
                  <span className="inline-flex items-center gap-1"><KeyCap>F7</KeyCap> СБП</span>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[#EAECEF]">
                {cart.map((line) => {
                  const lineTotal = line.qty * line.unitPrice * (1 - discountPct / 100);
                  const isShort =
                    line.isStockUnknown ||
                    (line.availableQty !== null && line.qty > line.availableQty);
                  return (
                    <div key={line.productId} className="py-4 flex items-center gap-3">
                      <ProductThumb
                        imageUrl={line.primaryImageUrl}
                        name={line.name}
                        categoryName={line.categoryName}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[14.5px] font-medium text-[#111315] leading-snug truncate">
                          {line.name}
                        </div>
                        <div className="text-[13px] text-[#6B7280] tabular-nums flex items-center gap-2 mt-0.5">
                          <span>
                            {formatMoneyRu(line.unitPrice)} / {formatUnitRu(line.unit)}
                          </span>
                          {isShort && (
                            <span className="text-[#B45309] font-medium">Нехватка</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateLineQty(line.productId, line.qty - 1)}
                          aria-label={`Уменьшить количество ${line.name}`}
                          className="w-10 h-10 rounded-xl border border-[#D1D5DB] bg-white hover:border-[#111315] hover:bg-[#F9FAFB] active:scale-[0.97] inline-flex items-center justify-center text-[#111315] transition-all cursor-pointer"
                        >
                          <Minus className="w-[18px] h-[18px]" strokeWidth={2.2} />
                        </button>
                        <span className="min-w-[32px] text-center text-[15.5px] font-semibold tabular-nums text-[#111315]">
                          {line.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateLineQty(line.productId, line.qty + 1)}
                          aria-label={`Увеличить количество ${line.name}`}
                          className="w-10 h-10 rounded-xl border border-[#D1D5DB] bg-white hover:border-[#111315] hover:bg-[#F9FAFB] active:scale-[0.97] inline-flex items-center justify-center text-[#111315] transition-all cursor-pointer"
                        >
                          <Plus className="w-[18px] h-[18px]" strokeWidth={2.2} />
                        </button>
                      </div>
                      <div className="min-w-[104px] text-right shrink-0 whitespace-nowrap">
                        <div className="text-[15.5px] font-semibold text-[#111315] tabular-nums whitespace-nowrap">
                          {formatMoneyRu(lineTotal)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeLine(line.productId)}
                        aria-label={`Удалить ${line.name}`}
                        title="Удалить позицию"
                        className="w-10 h-10 rounded-xl bg-[#F3F4F6] hover:bg-[#FEF2F2] border border-transparent hover:border-[#FECACA] text-[#6B7280] hover:text-[#DC2626] inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
                      >
                        <X className="w-[18px] h-[18px]" strokeWidth={2.2} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Pinned Payment & Total Footer */}
          <div className="px-6 pt-4 pb-5 bg-white border-t border-[#EAECEF] space-y-4 shrink-0">
            {/* Large Dominant Total */}
            <div className="space-y-1">
              {discountPct > 0 && (
                <div className="flex items-center justify-between text-[13.5px] text-[#6B7280] tabular-nums">
                  <span>Без скидки ({discountPct}%)</span>
                  <span className="line-through">{formatMoneyRu(cartSubtotal)}</span>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-[15px] font-medium text-[#6B7280]">Итого к оплате</span>
                <span className="text-[38px] leading-none font-bold tracking-[-0.03em] text-[#111315] tabular-nums">
                  {formatMoneyRu(cartTotal)}
                </span>
              </div>
            </div>

            {/* Payment Method Controls */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-[#6B7280]">Способ оплаты</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExtrasOpen((prev) => !prev)}
                    className={`h-9 px-3 rounded-lg border text-[13px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      extrasOpen
                        ? 'border-[#111315] bg-[#111315] text-white'
                        : 'border-[#E5E7EB] bg-[#FAFBFD] text-[#374151] hover:border-[#111315] hover:text-[#111315]'
                    }`}
                  >
                    {extrasOpen ? 'Скрыть доп. поля' : 'Комментарий / чек'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (paymentMode === 'single') {
                        setPaymentMode('mixed');
                        setMixedLegs([
                          {
                            id: 'leg-1',
                            paymentMethod: 'cash',
                            amount: cartTotal > 0 ? cartTotal.toFixed(2) : '',
                          },
                          { id: 'leg-2', paymentMethod: 'card', amount: '' },
                        ]);
                      } else {
                        setPaymentMode('single');
                      }
                    }}
                    className={`h-9 px-3 rounded-lg border text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                      paymentMode === 'mixed'
                        ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#DCE0E5] bg-white text-[#2563EB] hover:border-[#2563EB]'
                    }`}
                  >
                    <span>{paymentMode === 'single' ? 'Смешанная' : 'Один способ'}</span>
                    <KeyCap>F10</KeyCap>
                  </button>
                </div>
              </div>

              {paymentMode === 'single' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2.5">
                    {(
                      [
                        { id: 'cash', label: 'Наличные', key: 'F5', Icon: Banknote },
                        { id: 'card', label: 'Карта', key: 'F6', Icon: CreditCard },
                        { id: 'sbp', label: 'СБП', key: 'F7', Icon: QrCode },
                      ] as const
                    ).map(({ id, label, key, Icon }) => {
                      const active = singleMethod === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setSingleMethod(id)}
                          className={`h-[66px] px-3 rounded-xl border flex flex-col items-center justify-center gap-1 transition-all duration-150 cursor-pointer ${
                            active
                              ? 'border-[#111315] bg-[#111315] text-white'
                              : 'border-[#D1D5DB] bg-white text-[#111315] hover:border-[#111315]'
                          }`}
                        >
                          <div className="flex items-center gap-2 text-[14.5px] font-semibold whitespace-nowrap">
                            <Icon className="w-[18px] h-[18px] shrink-0" strokeWidth={1.9} />
                            <span>{label}</span>
                          </div>
                          <span
                            className={`text-[11px] font-[JetBrains_Mono,monospace] ${
                              active ? 'text-white/75' : 'text-[#9CA3AF]'
                            }`}
                          >
                            {key}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Cash tendered & change helper */}
                  {singleMethod === 'cash' && cartTotal > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2.5">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={cashTendered}
                          onChange={(e) => setCashTendered(e.target.value)}
                          placeholder="Получено наличными, ₽"
                          className="flex-1 h-12 px-4 rounded-xl border border-[#D1D5DB] bg-[#FAFBFD] text-[16px] font-semibold tabular-nums text-[#111315] placeholder:font-normal placeholder:text-[#9CA3AF] focus:bg-white focus:border-[#111315] focus:outline-none"
                        />
                        {cashChange !== null && (
                          <div
                            className={`px-4 h-12 rounded-xl flex items-center text-[15px] font-bold tabular-nums whitespace-nowrap ${
                              cashChange >= 0
                                ? 'bg-[#ECFDF5] text-[#059669] border border-[#A7F3D0]'
                                : 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]'
                            }`}
                          >
                            Сдача: {formatMoneyRu(cashChange)}
                          </div>
                        )}
                      </div>
                      {quickCashPresets.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setCashTendered(cartTotal.toFixed(2))}
                            className="h-10 px-4 rounded-xl border border-[#DCE0E5] bg-[#F9FAFB] hover:border-[#111315] hover:bg-white text-[13.5px] font-semibold text-[#111315] transition-colors cursor-pointer"
                          >
                            Без сдачи
                          </button>
                          {quickCashPresets.map((v) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => setCashTendered(String(v))}
                              className="h-10 px-4 rounded-xl border border-[#DCE0E5] bg-[#F9FAFB] hover:border-[#111315] hover:bg-white text-[13.5px] font-semibold tabular-nums text-[#111315] transition-colors cursor-pointer"
                            >
                              {v.toLocaleString('ru-RU')} ₽
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {mixedLegs.map((leg, idx) => {
                    const otherSum = mixedLegs.reduce((acc, item, i) => {
                      if (i === idx) return acc;
                      const v = Number(item.amount.replace(',', '.'));
                      return Number.isFinite(v) && v > 0 ? acc + v : acc;
                    }, 0);
                    const suggestedRemainder = Math.max(
                      0,
                      Math.round((cartTotal - otherSum) * 100) / 100,
                    );
                    const isEmpty = leg.amount.trim() === '';
                    const highlightRemainder = isEmpty && otherSum > 0 && suggestedRemainder > 0;
                    const fillValue = Number.isInteger(suggestedRemainder)
                      ? String(suggestedRemainder)
                      : suggestedRemainder.toFixed(2);

                    return (
                      <div key={leg.id} className="grid grid-cols-12 gap-2 items-center">
                        <select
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
                          className="col-span-5 h-11 px-3 rounded-xl border border-[#D1D5DB] bg-white text-[14px] text-[#111315]"
                        >
                          {(['cash', 'card', 'sbp'] as const).map((m) => (
                            <option key={m} value={m}>
                              {PAYMENT_METHOD_LABELS[m]}
                            </option>
                          ))}
                        </select>
                        <div className="relative col-span-6">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={leg.amount}
                            onChange={(e) => {
                              setMixedLegs((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, amount: e.target.value } : item,
                                ),
                              );
                            }}
                            placeholder={highlightRemainder ? 'Остаток' : '0.00'}
                            className={`w-full h-11 px-3.5 rounded-xl border text-[15px] font-medium tabular-nums transition-colors focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${
                              highlightRemainder
                                ? 'pr-[104px] border-amber-400 bg-amber-50/75 text-[#111315] placeholder:text-amber-700/80 focus:border-amber-500 focus:bg-amber-50'
                                : 'border-[#D1D5DB] bg-white text-[#111315] focus:border-[#111315]'
                            }`}
                          />
                          {highlightRemainder && (
                            <button
                              type="button"
                              onClick={() => {
                                setMixedLegs((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, amount: fillValue } : item,
                                  ),
                                );
                              }}
                              title="Подставить остаток суммы"
                              className="absolute right-1.5 top-1/2 -translate-y-1/2 h-8 px-2.5 rounded-lg bg-amber-200/85 hover:bg-amber-300 text-amber-950 text-[12px] font-semibold tabular-nums whitespace-nowrap transition-colors cursor-pointer"
                            >
                              {formatMoneyRu(suggestedRemainder)}
                            </button>
                          )}
                        </div>
                        <div className="col-span-1 flex justify-end">
                          {mixedLegs.length > 2 && (
                            <button
                              type="button"
                              onClick={() =>
                                setMixedLegs((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="w-9 h-9 rounded-lg hover:bg-[#FEF2F2] text-[#6B7280] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
                            >
                              <X className="w-4 h-4" strokeWidth={2} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  <div className="flex items-center justify-between gap-2 text-[13px] tabular-nums">
                    <button
                      type="button"
                      onClick={() =>
                        setMixedLegs((prev) => [
                          ...prev,
                          { id: `leg-${Date.now()}`, paymentMethod: 'sbp', amount: '' },
                        ])
                      }
                      className="h-9 px-3 rounded-lg border border-[#DCE0E5] bg-[#FAFBFD] hover:border-[#111315] text-[#111315] font-medium cursor-pointer shrink-0"
                    >
                      + Добавить часть
                    </button>
                    {(() => {
                      const diff = Math.round((cartTotal - mixedLegsSum) * 100) / 100;
                      if (Math.abs(diff) < 0.01) {
                        return (
                          <span className="text-[#059669] font-semibold text-right">
                            {formatMoneyRu(mixedLegsSum)} / {formatMoneyRu(cartTotal)}
                          </span>
                        );
                      }
                      if (diff > 0) {
                        return (
                          <span className="text-[#B45309] font-semibold text-right">
                            Остаток: {formatMoneyRu(diff)}
                          </span>
                        );
                      }
                      return (
                        <span className="text-[#DC2626] font-semibold text-right">
                          Переплата: {formatMoneyRu(Math.abs(diff))}
                        </span>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>

            {/* Optional Note & Electronic Receipt */}
            {extrasOpen && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={electronicContact}
                  onChange={(e) => setElectronicContact(e.target.value)}
                  placeholder="Email / тел. для чека"
                  className="h-11 px-3.5 rounded-xl border border-[#D1D5DB] bg-[#FAFBFD] text-[14px] text-[#111315] focus:bg-white focus:border-[#111315] focus:outline-none"
                />
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Комментарий к чеку"
                  className="h-11 px-3.5 rounded-xl border border-[#D1D5DB] bg-[#FAFBFD] text-[14px] text-[#111315] focus:bg-white focus:border-[#111315] focus:outline-none"
                />
              </div>
            )}

            {/* Shortage confirmation — large tactile touch bar */}
            {hasShortageInCart && (
              <label className="p-3.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7]/70 flex items-center gap-3 text-[13.5px] font-medium text-[#92400E] transition-colors cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={confirmNegativeStock}
                  onChange={(e) => setConfirmNegativeStock(e.target.checked)}
                  className="w-5 h-5 rounded accent-[#D97706] shrink-0 cursor-pointer"
                />
                <span>Подтвердить продажу при нехватке / неизвестном остатке</span>
              </label>
            )}

            {checkoutError && (
              <div className="p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[13.5px] font-medium leading-snug">
                {checkoutError}
              </div>
            )}

            {/* Primary Dominant Pay CTA */}
            <button
              type="button"
              disabled={submitting || cart.length === 0 || activeShift.isDurationExceeded}
              onClick={() => void handleCheckout()}
              className="w-full h-[60px] px-5 rounded-xl bg-[#059669] hover:bg-[#047857] disabled:bg-[#E5E7EB] disabled:text-[#9CA3AF] text-white text-[17px] font-semibold flex items-center justify-between gap-3 transition-colors cursor-pointer"
            >
              <span className="truncate">
                {submitting
                  ? hasActiveKkt
                    ? 'Проведение и фискализация...'
                    : 'Проведение продажи...'
                  : hasActiveKkt
                    ? `Оплатить и пробить чек · ${formatMoneyRu(cartTotal)}`
                    : `Принять оплату · ${formatMoneyRu(cartTotal)}`}
              </span>
              <KeyCap inverted={cart.length > 0 && !submitting}>Ctrl+↵</KeyCap>
            </button>
          </div>
        </aside>
      </div>

      {/* ========================================================================
       * SLIDE-OVER DRAWER 1: SHIFT & CASH MANAGEMENT (F9)
       * ======================================================================== */}
      {drawer === 'shift' && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-black/25"
            onClick={() => setDrawer('none')}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-[500px] h-full bg-white border-l border-[#EAECEF] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-6 py-4 flex items-start justify-between gap-3 border-b border-[#EAECEF] shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-[17px] font-semibold text-[#111315]">
                    Смена №{activeShift.shiftNumber}
                  </h3>
                  <span className="text-[12px] font-medium text-[#059669] bg-[#ECFDF5] px-2 py-0.5 rounded-md">
                    Открыта
                  </span>
                </div>
                <div className="text-[13px] text-[#6B7280] mt-0.5 tabular-nums">
                  {formatDateTimeRu(activeShift.openedAt)} ·{' '}
                  {formatDurationMinutes(activeShift.durationMinutes)}
                </div>
                {activeShift.openedByName && (
                  <div className="inline-flex items-center gap-1.5 text-[13px] text-[#374151] mt-1">
                    <User className="w-3.5 h-3.5 text-[#6B7280] shrink-0" strokeWidth={1.8} />
                    <span className="text-[#6B7280]">Ответственный:</span>
                    <span className="font-medium text-[#111315] truncate">
                      {activeShift.openedByName}
                    </span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDrawer('none')}
                aria-label="Закрыть панель смены"
                className="w-10 h-10 rounded-xl bg-[#F3F4F6] text-[#374151] hover:bg-[#E5E7EB] hover:text-[#111315] inline-flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" strokeWidth={2} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {shiftDrawerNotice && (
                <div className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46] text-[14px] font-medium">
                  {shiftDrawerNotice}
                </div>
              )}
              {shiftDrawerError && (
                <div className="p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[14px] font-medium">
                  {shiftDrawerError}
                </div>
              )}

              {/* Live shift KPIs */}
              <div className="grid grid-cols-2 gap-3 tabular-nums">
                <div className="p-4 rounded-xl bg-[#F9FAFB] border border-[#F0F2F5]">
                  <div className="text-[13px] text-[#6B7280]">
                    Продажи ({activeShift.totals.salesCount})
                  </div>
                  <div className="text-[22px] font-bold text-[#111315] mt-1">
                    {formatMoneyRu(activeShift.totals.salesTotal)}
                  </div>
                  <div className="text-[11.5px] text-[#9CA3AF] mt-1">
                    Все способы оплаты
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#F9FAFB] border border-[#F0F2F5]">
                  <div className="text-[13px] text-[#6B7280]">Наличных в ящике</div>
                  <div className="text-[22px] font-bold text-[#111315] mt-1">
                    {formatMoneyRu(activeShift.totals.computedExpectedCash)}
                  </div>
                  {(Number.parseFloat(activeShift.totals.cashInTotal) > 0 ||
                    Number.parseFloat(activeShift.totals.cashOutTotal) > 0) && (
                    <div className="text-[11.5px] text-[#6B7280] mt-1 space-x-2">
                      {Number.parseFloat(activeShift.totals.cashInTotal) > 0 && (
                        <span className="text-[#059669]">
                          +{formatMoneyRu(activeShift.totals.cashInTotal)}
                        </span>
                      )}
                      {Number.parseFloat(activeShift.totals.cashOutTotal) > 0 && (
                        <span className="text-[#DC2626]">
                          −{formatMoneyRu(activeShift.totals.cashOutTotal)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="p-4 rounded-xl bg-[#F9FAFB] border border-[#F0F2F5]">
                  <div className="text-[13px] text-[#6B7280]">
                    Возвраты ({activeShift.totals.returnsCount})
                  </div>
                  <div className="text-[18px] font-semibold text-[#111315] mt-1">
                    {formatMoneyRu(activeShift.totals.returnsTotal)}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#F9FAFB] border border-[#F0F2F5]">
                  <div className="text-[13px] text-[#6B7280]">На начало смены</div>
                  <div className="text-[18px] font-semibold text-[#111315] mt-1">
                    {formatMoneyRu(activeShift.openingCash)}
                  </div>
                </div>
              </div>

              {/* Payment method breakdown tiles */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium text-[#6B7280]">
                  Продажи по способам оплаты
                </div>
                <div className="grid grid-cols-3 gap-2.5 tabular-nums">
                  <div className="p-3 rounded-xl border border-[#EAECEF] bg-white">
                    <div className="text-[12px] text-[#6B7280]">Наличные</div>
                    <div className="text-[15px] font-semibold text-[#111315] mt-0.5 whitespace-nowrap">
                      {formatMoneyRu(activeShift.totals.cashSalesTotal)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl border border-[#EAECEF] bg-white">
                    <div className="text-[12px] text-[#6B7280]">Карта</div>
                    <div className="text-[15px] font-semibold text-[#111315] mt-0.5 whitespace-nowrap">
                      {formatMoneyRu(activeShift.totals.cardSalesTotal)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl border border-[#EAECEF] bg-white">
                    <div className="text-[12px] text-[#6B7280]">СБП</div>
                    <div className="text-[15px] font-semibold text-[#111315] mt-0.5 whitespace-nowrap">
                      {formatMoneyRu(activeShift.totals.sbpSalesTotal)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Cash in / cash out — large tactile action tiles */}
              {canManageShift && (
                <form onSubmit={handleAddCashOp} className="space-y-3.5 pt-5 border-t border-[#EAECEF]">
                  <h4 className="text-[15px] font-semibold text-[#111315]">
                    Внесение и изъятие наличных
                  </h4>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setCashOpType('cash_in')}
                      className={`h-[68px] px-4 rounded-xl border-2 flex flex-col items-center justify-center gap-1.5 text-[14.5px] font-semibold transition-all cursor-pointer ${
                        cashOpType === 'cash_in'
                          ? 'border-[#111315] bg-[#111315] text-white'
                          : 'border-[#DCE0E5] bg-[#FAFBFD] text-[#111315] hover:border-[#111315] hover:bg-white'
                      }`}
                    >
                      <ArrowDownCircle className="w-5 h-5" strokeWidth={1.9} />
                      <span>Внесение</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCashOpType('cash_out')}
                      className={`h-[68px] px-4 rounded-xl border-2 flex flex-col items-center justify-center gap-1.5 text-[14.5px] font-semibold transition-all cursor-pointer ${
                        cashOpType === 'cash_out'
                          ? 'border-[#111315] bg-[#111315] text-white'
                          : 'border-[#DCE0E5] bg-[#FAFBFD] text-[#111315] hover:border-[#111315] hover:bg-white'
                      }`}
                    >
                      <ArrowUpCircle className="w-5 h-5" strokeWidth={1.9} />
                      <span>Изъятие</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={cashOpAmount}
                      onChange={(e) => setCashOpAmount(e.target.value)}
                      placeholder="Сумма, ₽"
                      className="h-12 px-4 rounded-xl border border-[#D1D5DB] text-[15.5px] font-semibold tabular-nums text-[#111315] placeholder:font-normal focus:border-[#111315] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={cashOpReason}
                      onChange={(e) => setCashOpReason(e.target.value)}
                      placeholder="Размен / инкассация"
                      className="h-12 px-4 rounded-xl border border-[#D1D5DB] text-[14.5px] text-[#111315] focus:border-[#111315] focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={cashOpBusy}
                    className="w-full h-12 rounded-xl border-2 border-[#111315] bg-white text-[#111315] hover:bg-[#111315] hover:text-white text-[14.5px] font-semibold transition-colors cursor-pointer"
                  >
                    {cashOpBusy ? 'Сохранение...' : 'Зафиксировать операцию'}
                  </button>
                </form>
              )}

              {/* Close shift */}
              {canManageShift && (
                <form onSubmit={handleCloseShift} className="space-y-3.5 pt-5 border-t border-[#EAECEF]">
                  <h4 className="text-[15px] font-semibold text-[#111315]">Закрытие смены</h4>
                  <p className="text-[14px] text-[#6B7280]">
                    Расчётный остаток наличных:{' '}
                    <span className="font-semibold text-[#111315] tabular-nums">
                      {formatMoneyRu(activeShift.totals.computedExpectedCash)}
                    </span>
                  </p>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={actualCash}
                    onChange={(e) => setActualCash(e.target.value)}
                    placeholder={`Фактические наличные (${activeShift.totals.computedExpectedCash} ₽)`}
                    className="w-full h-12 px-4 rounded-xl border border-[#D1D5DB] text-[15.5px] font-semibold tabular-nums text-[#111315] placeholder:font-normal focus:border-[#111315] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={closingNote}
                    onChange={(e) => setClosingNote(e.target.value)}
                    placeholder="Комментарий к закрытию (необязательно)"
                    className="w-full h-12 px-4 rounded-xl border border-[#D1D5DB] text-[14.5px] text-[#111315] focus:border-[#111315] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={closingBusy}
                    className="w-full h-[56px] rounded-xl bg-[#111315] hover:bg-[#1F2326] text-white text-[15.5px] font-semibold inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
                  >
                    <Lock className="w-[18px] h-[18px]" strokeWidth={1.9} />
                    {closingBusy ? 'Закрытие смены...' : 'Закрыть кассовую смену'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================
       * SLIDE-OVER DRAWER 2: OPERATIONS & RETURNS (F8)
       * ======================================================================== */}
      {drawer === 'operations' && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-black/25"
            onClick={() => setDrawer('none')}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-[960px] h-full bg-white border-l border-[#EAECEF] flex flex-col overflow-hidden shadow-2xl">
            <div className="h-[56px] px-6 flex items-center justify-between border-b border-[#EAECEF] shrink-0">
              <div className="flex items-center gap-2.5">
                <Package className="w-4 h-4 text-[#6B7280]" strokeWidth={1.8} />
                <h3 className="text-[15.5px] font-semibold text-[#111315]">
                  Продажи смены и возвраты
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDrawer('none')}
                className="w-8 h-8 rounded-lg text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111315] inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6">
              <PosOperationsTab
                activeShift={activeShift}
                hasActiveKkt={hasActiveKkt}
                canOperatePos={canOperatePos}
                canReadFiscal={canReadFiscal}
                onDataChanged={loadContext}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
