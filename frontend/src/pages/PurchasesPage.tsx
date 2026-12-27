import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  ExternalLink,
  PackagePlus,
  Plus,
  RefreshCw,
  Search,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ExpenseAllocationMethod,
  OverDeliveryWarningItemDto,
  PurchaseExpenseType,
  PurchaseOrderDetailDto,
  PurchaseOrderListItemDto,
  PurchaseOrderStatus,
  PurchaseReceiptDetailDto,
  PurchaseReceiptListItemDto,
  PurchasingAnalyticsOverviewDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../shared/index.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  PageHeader,
  SectionTitle,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import {
  PeriodSwitcher,
  getPeriodDateRange,
  type PeriodKey,
} from '../components/ui/PeriodSwitcher.tsx';
import { ApiClientError, apiClient } from '../services/api.ts';
import { PurchaseOrderFormModal } from './purchases/PurchaseOrderFormModal.tsx';
import { PurchaseReceiptFormModal } from './purchases/PurchaseReceiptFormModal.tsx';

type PurchasesTab = 'orders' | 'receipts' | 'analytics';

const INT_FMT = new Intl.NumberFormat('ru-RU');
const MONEY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const DATE_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const DATETIME_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatInt(val: number): string {
  return INT_FMT.format(val);
}

function formatMoney(val: string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = Number.parseFloat(val);
  if (!Number.isFinite(num)) return val;
  return `${MONEY_FMT.format(num)} ₽`;
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : DATE_FMT.format(d);
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : DATETIME_FMT.format(d);
}

function poStatusInfo(status: PurchaseOrderStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'completed':
      return { label: 'Выполнен', tone: 'ok' };
    case 'open':
      return { label: 'Открыт', tone: 'neutral' };
    case 'partial':
      return { label: 'Частично принят', tone: 'warn' };
    case 'closed_short':
      return { label: 'Закрыт с недопоставкой', tone: 'warn' };
    case 'cancelled':
      return { label: 'Отменён', tone: 'error' };
    case 'draft':
    default:
      return { label: 'Черновик', tone: 'neutral' };
  }
}

function receiptStatusInfo(status: 'draft' | 'pending_review' | 'posted' | 'cancelled'): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'posted':
      return { label: 'Проведён', tone: 'ok' };
    case 'pending_review':
      return { label: 'На проверке', tone: 'warn' };
    case 'cancelled':
      return { label: 'Отменён', tone: 'error' };
    case 'draft':
    default:
      return { label: 'Черновик', tone: 'neutral' };
  }
}

const ALLOCATION_METHOD_LABEL: Record<ExpenseAllocationMethod, string> = {
  by_value: 'По стоимости товаров (BR-029)',
  by_quantity: 'По количеству',
  manual: 'Ручное распределение',
};

const EXPENSE_TYPE_LABEL: Record<PurchaseExpenseType, string> = {
  delivery: 'Доставка',
  transport: 'Транспорт / ТК',
  packaging: 'Упаковка / тара',
  customs: 'Таможня',
  other: 'Прочие',
};

function readInitialUrlState(): {
  tab: PurchasesTab;
  orderId: string | null;
  receiptId: string | null;
  newOrderSupplierId: string | null;
  openNewReceipt: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const rawTab = params.get('tab');
  const orderId = params.get('order');
  const receiptId = params.get('receipt') || (params.get('type') === 'purchase_receipt' ? params.get('id') : null);
  const newOrderSupplierId = params.get('newOrderSupplier');
  const openNewReceipt = params.get('action') === 'new-receipt';

  let tab: PurchasesTab = 'orders';
  if (rawTab === 'receipts' || receiptId || openNewReceipt) tab = 'receipts';
  else if (rawTab === 'analytics') tab = 'analytics';
  else if (rawTab === 'orders' || orderId) tab = 'orders';

  return {
    tab,
    orderId: orderId?.trim() || null,
    receiptId: receiptId?.trim() || null,
    newOrderSupplierId: newOrderSupplierId?.trim() || null,
    openNewReceipt,
  };
}

function clearActionQueryParam(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('action')) return;
  url.searchParams.delete('action');
  const search = url.searchParams.toString();
  window.history.replaceState({}, '', `${url.pathname}${search ? `?${search}` : ''}${url.hash}`);
}

/* -------------------------------------------------------------------------- */
/* Reason Modal (Close Short / Cancel Order / Cancel Receipt)                 */
/* -------------------------------------------------------------------------- */

function ReasonModal({
  title,
  description,
  label,
  confirmLabel,
  placeholder,
  onClose,
  onConfirm,
}: {
  title: string;
  description: string;
  label: string;
  confirmLabel: string;
  placeholder: string;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setErr('Укажите причину (минимум 3 символа).');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onConfirm(reason.trim());
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Ошибка выполнения операции');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--divider)]">
          <h3 className="text-[14px] font-medium text-[var(--text-primary)]">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover-subtle)] text-[var(--text-muted)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3">
          <p className="text-[12px] text-[var(--text-secondary)]">{description}</p>
          {err && <div className="text-[12px] text-[var(--status-error)]">{err}</div>}
          <FieldInput
            label={label}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={placeholder}
            autoFocus
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" size="sm" variant="secondary" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={busy}>
              {busy ? 'Выполнение...' : confirmLabel}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main PurchasesPage Component                                               */
/* -------------------------------------------------------------------------- */

export function PurchasesPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('purchases.write');
  const canPost = hasPermission('purchases.post');
  const canCancel = hasPermission('purchases.cancel');

  const initialUrl = readInitialUrlState();
  const [activeTab, setActiveTab] = useState<PurchasesTab>(initialUrl.tab);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(initialUrl.orderId);
  const [selectedReceiptId, setSelectedReceiptId] = useState<string | null>(initialUrl.receiptId);

  // Reference dictionaries
  const [warehouses, setWarehouses] = useState<WarehouseRecordDto[]>([]);
  const [suppliers, setSuppliers] = useState<WarehouseSupplierOptionDto[]>([]);

  // Period filter state (defaults to week)
  const initialPeriodRange = React.useMemo(() => getPeriodDateRange('week'), []);
  const [period, setPeriod] = useState<PeriodKey>('week');
  const [dateFrom, setDateFrom] = useState(initialPeriodRange.dateFrom);
  const [dateTo, setDateTo] = useState(initialPeriodRange.dateTo);

  // Orders list state
  const [ordersData, setOrdersData] = useState<{
    items: PurchaseOrderListItemDto[];
    total: number;
    page: number;
    limit: number;
    costVisible: boolean;
    totalAmountSum: string | null;
  } | null>(null);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersQ, setOrdersQ] = useState('');
  const [ordersStatus, setOrdersStatus] = useState<PurchaseOrderStatus | 'all'>('all');
  const [ordersPage, setOrdersPage] = useState(1);

  // Order detail state
  const [orderDetail, setOrderDetail] = useState<PurchaseOrderDetailDto | null>(null);
  const [orderDetailLoading, setOrderDetailLoading] = useState(false);

  // Receipts list state
  const [receiptsData, setReceiptsData] = useState<{
    items: PurchaseReceiptListItemDto[];
    total: number;
    page: number;
    limit: number;
    costVisible: boolean;
    totalAmountSum: string | null;
  } | null>(null);
  const [receiptsLoading, setReceiptsLoading] = useState(false);
  const [receiptsQ, setReceiptsQ] = useState('');
  const [receiptsStatus, setReceiptsStatus] = useState<'all' | 'draft' | 'pending_review' | 'posted' | 'cancelled'>('all');
  const [receiptsSource, setReceiptsSource] = useState<'all' | 'erp' | 'cloudshop'>('all');
  const [receiptsPage, setReceiptsPage] = useState(1);

  // Receipt detail state
  const [receiptDetail, setReceiptDetail] = useState<PurchaseReceiptDetailDto | null>(null);
  const [receiptDetailLoading, setReceiptDetailLoading] = useState(false);

  // Analytics state
  const [analytics, setAnalytics] = useState<PurchasingAnalyticsOverviewDto | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);

  // Global notice / error
  const [pageError, setPageError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Modals
  const [orderModal, setOrderModal] = useState<{
    mode: 'create' | 'edit';
    initial?: PurchaseOrderDetailDto | null;
    presetSupplierId?: string | null;
  } | null>(
    initialUrl.newOrderSupplierId
      ? { mode: 'create', presetSupplierId: initialUrl.newOrderSupplierId }
      : null,
  );
  const [receiptModal, setReceiptModal] = useState<{
    mode: 'create' | 'edit';
    initial?: PurchaseReceiptDetailDto | null;
    fromOrder?: PurchaseOrderDetailDto | null;
  } | null>(() => (initialUrl.openNewReceipt && canWrite ? { mode: 'create' } : null));

  useEffect(() => {
    if (initialUrl.openNewReceipt) {
      clearActionQueryParam();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [closeShortOrderId, setCloseShortOrderId] = useState<string | null>(null);
  const [cancelOrderId, setCancelOrderId] = useState<string | null>(null);
  const [cancelReceiptId, setCancelReceiptId] = useState<string | null>(null);

  // BR-027 Over-delivery confirmation dialog
  const [overDeliveryPrompt, setOverDeliveryPrompt] = useState<{
    receiptId: string;
    items: OverDeliveryWarningItemDto[];
    note: string;
  } | null>(null);

  // Load reference lookups once
  useEffect(() => {
    Promise.all([apiClient.getWarehouses(), apiClient.getWarehouseSuppliers()])
      .then(([wh, sup]) => {
        setWarehouses(wh.items);
        setSuppliers(sup.items);
      })
      .catch(() => {
        // handled silently if role has limited inventory.read
      });
  }, []);

  const loadOrders = useCallback(async () => {
    setOrdersLoading(true);
    setPageError(null);
    try {
      const data = await apiClient.listPurchaseOrders({
        q: ordersQ.trim() || undefined,
        status: ordersStatus,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        page: ordersPage,
        limit: 25,
      });
      setOrdersData(data);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось загрузить заказы поставщикам');
    } finally {
      setOrdersLoading(false);
    }
  }, [ordersQ, ordersStatus, dateFrom, dateTo, ordersPage]);

  const loadOrderDetail = useCallback(async (id: string) => {
    setOrderDetailLoading(true);
    setPageError(null);
    try {
      const data = await apiClient.getPurchaseOrderDetail(id);
      setOrderDetail(data);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось загрузить заказ');
      setOrderDetail(null);
    } finally {
      setOrderDetailLoading(false);
    }
  }, []);

  const loadReceipts = useCallback(async () => {
    setReceiptsLoading(true);
    setPageError(null);
    try {
      const data = await apiClient.listPurchaseReceipts({
        q: receiptsQ.trim() || undefined,
        status: receiptsStatus,
        source: receiptsSource,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        page: receiptsPage,
        limit: 25,
      });
      setReceiptsData(data);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось загрузить поступления');
    } finally {
      setReceiptsLoading(false);
    }
  }, [receiptsQ, receiptsStatus, receiptsSource, dateFrom, dateTo, receiptsPage]);

  const loadReceiptDetail = useCallback(async (id: string) => {
    setReceiptDetailLoading(true);
    setPageError(null);
    try {
      const data = await apiClient.getPurchaseReceiptDetail(id);
      setReceiptDetail(data);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось загрузить поступление');
      setReceiptDetail(null);
    } finally {
      setReceiptDetailLoading(false);
    }
  }, []);

  const loadAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    setPageError(null);
    try {
      const data = await apiClient.getPurchasingAnalyticsOverview();
      setAnalytics(data);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось загрузить аналитику закупок');
    } finally {
      setAnalyticsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedOrderId) {
      void loadOrderDetail(selectedOrderId);
    } else if (selectedReceiptId) {
      void loadReceiptDetail(selectedReceiptId);
    } else if (activeTab === 'orders') {
      void loadOrders();
    } else if (activeTab === 'receipts') {
      void loadReceipts();
    } else if (activeTab === 'analytics') {
      void loadAnalytics();
    }
  }, [
    activeTab,
    selectedOrderId,
    selectedReceiptId,
    loadOrders,
    loadOrderDetail,
    loadReceipts,
    loadReceiptDetail,
    loadAnalytics,
  ]);

  const openOrder = (id: string) => {
    setSelectedReceiptId(null);
    setSelectedOrderId(id);
    setActiveTab('orders');
    window.history.pushState({}, '', `/purchases?tab=orders&order=${encodeURIComponent(id)}`);
  };

  const openReceipt = (id: string) => {
    setSelectedOrderId(null);
    setSelectedReceiptId(id);
    setActiveTab('receipts');
    window.history.pushState({}, '', `/purchases?tab=receipts&receipt=${encodeURIComponent(id)}`);
  };

  const switchTab = (next: PurchasesTab) => {
    setSelectedOrderId(null);
    setSelectedReceiptId(null);
    setActiveTab(next);
    window.history.pushState({}, '', `/purchases?tab=${next}`);
  };

  /* ---------------- Order Actions ---------------- */

  const handleOpenOrderStatus = async (id: string) => {
    setActionBusy(true);
    setPageError(null);
    try {
      const updated = await apiClient.openPurchaseOrder(id);
      setOrderDetail(updated);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось открыть заказ');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCopyOrder = async (id: string) => {
    setActionBusy(true);
    setPageError(null);
    try {
      const copied = await apiClient.copyPurchaseOrder(id);
      openOrder(copied.id);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось скопировать заказ');
    } finally {
      setActionBusy(false);
    }
  };

  /* ---------------- Receipt Actions ---------------- */

  const handleCopyReceipt = async (id: string) => {
    setActionBusy(true);
    setPageError(null);
    try {
      const copied = await apiClient.copyPurchaseReceipt(id);
      openReceipt(copied.id);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Не удалось скопировать поступление');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePostReceipt = async (
    id: string,
    confirmOverDelivery = false,
    overDeliveryNote?: string,
  ) => {
    setActionBusy(true);
    setPageError(null);
    try {
      const res = await apiClient.postPurchaseReceipt(id, {
        confirmOverDelivery,
        overDeliveryNote: overDeliveryNote?.trim() || null,
      });
      setOverDeliveryPrompt(null);
      setReceiptDetail(res.document);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409 && err.code === 'OVER_DELIVERY_CONFIRMATION_REQUIRED') {
        const details = err.details as Record<string, unknown> | undefined;
        const items = Array.isArray(details?.['overDeliveries'])
          ? (details['overDeliveries'] as OverDeliveryWarningItemDto[])
          : [];
        setOverDeliveryPrompt({ receiptId: id, items, note: '' });
      } else {
        setPageError(err instanceof Error ? err.message : 'Не удалось провести поступление');
      }
    } finally {
      setActionBusy(false);
    }
  };

  /* -------------------------------------------------------------------------- */
  /* Render: Order Detail View                                                  */
  /* -------------------------------------------------------------------------- */

  if (selectedOrderId) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => switchTab('orders')}>
            <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            К заказам поставщикам
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void loadOrderDetail(selectedOrderId)}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>

        {pageError && (
          <SurfaceCard padding="sm" tone="rose">
            <div className="text-[12px] text-[var(--status-error)]">{pageError}</div>
          </SurfaceCard>
        )}

        {orderDetailLoading || !orderDetail ? (
          <SurfaceCard>
            <div className="py-6 text-[13px] text-[var(--text-muted)]">
              {orderDetailLoading ? 'Загрузка заказа...' : 'Заказ не найден.'}
            </div>
          </SurfaceCard>
        ) : (
          <>
            <SurfaceCard>
              <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <span>Заказ поставщику</span>
                    <span>·</span>
                    <StatusText tone={poStatusInfo(orderDetail.status).tone}>
                      {poStatusInfo(orderDetail.status).label}
                    </StatusText>
                    <span>·</span>
                    <span className="tabular-nums">от {formatDate(orderDetail.orderDate)}</span>
                  </div>
                  <h1 className="text-[18px] leading-6 font-medium text-[var(--text-primary)]">
                    {orderDetail.orderNumber}
                  </h1>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate(`/suppliers?supplier=${encodeURIComponent(orderDetail.supplierId)}`)
                      }
                      className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                    >
                      <span>Поставщик: {orderDetail.supplierName}</span>
                      <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                    </button>
                    <span>Склад: {orderDetail.warehouseName}</span>
                    <span>Ожидается: {formatDate(orderDetail.expectedDeliveryAt)}</span>
                  </div>
                  {orderDetail.comment && (
                    <p className="text-[12px] text-[var(--text-secondary)] pt-1">{orderDetail.comment}</p>
                  )}
                  {orderDetail.closeShortReason && (
                    <div className="text-[12px] text-[var(--status-warn)] pt-1">
                      Причина закрытия с недопоставкой: {orderDetail.closeShortReason}
                    </div>
                  )}
                  {orderDetail.cancelReason && (
                    <div className="text-[12px] text-[var(--status-error)] pt-1">
                      Причина отмены: {orderDetail.cancelReason}
                    </div>
                  )}
                </div>

                <div className="flex flex-col items-start lg:items-end gap-2.5 shrink-0">
                  <div className="lg:text-right">
                    <div className="text-[11px] text-[var(--text-muted)]">Сумма заказа</div>
                    <div className="text-[20px] font-medium tabular-nums">
                      {orderDetail.costVisible ? formatMoney(orderDetail.totalAmount) : 'Скрыто ролью'}
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
                      Принято: {orderDetail.receivedQtyTotal} из {orderDetail.orderedQtyTotal} ({orderDetail.fulfillmentPct}%)
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canWrite && orderDetail.status === 'draft' && (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setOrderModal({ mode: 'edit', initial: orderDetail })}
                          disabled={actionBusy}
                        >
                          <Edit3 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          Редактировать
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => void handleOpenOrderStatus(orderDetail.id)}
                          disabled={actionBusy}
                        >
                          <Send className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          Открыть заказ
                        </Button>
                      </>
                    )}
                    {canWrite && (orderDetail.status === 'open' || orderDetail.status === 'partial') && (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => setReceiptModal({ mode: 'create', fromOrder: orderDetail })}
                          disabled={actionBusy}
                        >
                          <PackagePlus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          Создать поступление по заказу
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setCloseShortOrderId(orderDetail.id)}
                          disabled={actionBusy}
                        >
                          Закрыть с недопоставкой
                        </Button>
                      </>
                    )}
                    {canWrite && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleCopyOrder(orderDetail.id)}
                        disabled={actionBusy}
                      >
                        <Copy className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        Копировать
                      </Button>
                    )}
                    {canCancel && (orderDetail.status === 'draft' || orderDetail.status === 'open') && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setCancelOrderId(orderDetail.id)}
                        disabled={actionBusy}
                      >
                        <XCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        Отменить
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </SurfaceCard>

            {/* Order Items */}
            <section className="space-y-3">
              <SectionTitle title="Позиции заказа" meta={`${orderDetail.items.length} поз.`} />
              <SurfaceCard padding="sm">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Товар</TableHeadCell>
                      <TableHeadCell align="right">Заказано</TableHeadCell>
                      <TableHeadCell align="right">Принято</TableHeadCell>
                      <TableHeadCell align="right">Остаток к приёмке</TableHeadCell>
                      <TableHeadCell align="right">Цена за ед.</TableHeadCell>
                      <TableHeadCell align="right">Сумма</TableHeadCell>
                    </>
                  }
                >
                  {orderDetail.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell emphasis>
                        <div>{item.productName}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {item.productSku ? `Арт. ${item.productSku}` : ''}
                          {item.supplierSku ? ` · Арт. пост.: ${item.supplierSku}` : ''}
                        </div>
                      </TableCell>
                      <TableCell align="right" tabular>
                        {item.orderedQty} {item.productUnit}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {item.receivedQty} {item.productUnit}
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {item.remainingQty} {item.productUnit}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {orderDetail.costVisible ? formatMoney(item.unitPrice) : '—'}
                      </TableCell>
                      <TableCell align="right" emphasis tabular>
                        {orderDetail.costVisible ? formatMoney(item.lineTotal) : '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </SurfaceCard>
            </section>

            {/* Linked Receipts */}
            <section className="space-y-3">
              <SectionTitle title="Поступления по заказу" meta={`${orderDetail.receipts.length} док.`} />
              <SurfaceCard padding="sm">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Документ</TableHeadCell>
                      <TableHeadCell>Дата</TableHeadCell>
                      <TableHeadCell>Статус</TableHeadCell>
                      <TableHeadCell align="right">Позиций</TableHeadCell>
                      <TableHeadCell align="right">Доп. расходы</TableHeadCell>
                      <TableHeadCell align="right">Итого</TableHeadCell>
                    </>
                  }
                >
                  {orderDetail.receipts.length === 0 ? (
                    <TableEmptyRow colSpan={6}>
                      По этому заказу ещё не оформлено ни одного поступления.
                    </TableEmptyRow>
                  ) : (
                    orderDetail.receipts.map((rec) => {
                      const st = receiptStatusInfo(rec.status);
                      return (
                        <TableRow key={rec.id} className="cursor-pointer">
                          <TableCell emphasis>
                            <button
                              type="button"
                              onClick={() => openReceipt(rec.id)}
                              className="inline-flex items-center gap-1.5 hover:underline cursor-pointer"
                            >
                              <span>{rec.receiptNumber}</span>
                              {rec.overDeliveryConfirmed && (
                                <StatusText tone="warn">перепоставка</StatusText>
                              )}
                            </button>
                          </TableCell>
                          <TableCell tone="secondary" tabular>
                            {formatDateTime(rec.receivedAt)}
                          </TableCell>
                          <TableCell>
                            <StatusText tone={st.tone}>{st.label}</StatusText>
                          </TableCell>
                          <TableCell align="right" tabular>
                            {rec.itemsCount}
                          </TableCell>
                          <TableCell align="right" tabular tone="secondary">
                            {orderDetail.costVisible ? formatMoney(rec.extraCostsAmount) : '—'}
                          </TableCell>
                          <TableCell align="right" emphasis tabular>
                            {orderDetail.costVisible ? formatMoney(rec.totalAmount) : '—'}
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </DataTable>
              </SurfaceCard>
            </section>
          </>
        )}

        {/* Modals */}
        {orderModal && (
          <PurchaseOrderFormModal
            mode={orderModal.mode}
            initial={orderModal.initial}
            presetSupplierId={orderModal.presetSupplierId}
            warehouses={warehouses}
            suppliers={suppliers}
            onClose={() => setOrderModal(null)}
            onSaved={(saved) => {
              setOrderModal(null);
              setOrderDetail(saved);
              setSelectedOrderId(saved.id);
            }}
          />
        )}

        {receiptModal && (
          <PurchaseReceiptFormModal
            mode={receiptModal.mode}
            initial={receiptModal.initial}
            fromOrder={receiptModal.fromOrder}
            warehouses={warehouses}
            suppliers={suppliers}
            onClose={() => setReceiptModal(null)}
            onSaved={(saved) => {
              setReceiptModal(null);
              openReceipt(saved.id);
            }}
          />
        )}

        {closeShortOrderId && (
          <ReasonModal
            title="Закрыть заказ с недопоставкой"
            description="Исходное заказанное количество сохраняется без изменений, статус заказа станет «Закрыт с недопоставкой» и попадёт в аналитику надёжности поставщика."
            label="Причина недопоставки *"
            confirmLabel="Закрыть с недопоставкой"
            placeholder="Поставщик не сможет допоставить остаток..."
            onClose={() => setCloseShortOrderId(null)}
            onConfirm={async (reason) => {
              const updated = await apiClient.closeShortPurchaseOrder(closeShortOrderId, { reason });
              setCloseShortOrderId(null);
              setOrderDetail(updated);
            }}
          />
        )}

        {cancelOrderId && (
          <ReasonModal
            title="Отменить заказ поставщику"
            description="Отмена возможна только если по заказу нет проведённых поступлений."
            label="Причина отмены *"
            confirmLabel="Отменить заказ"
            placeholder="Изменение ассортимента / отказ поставщика..."
            onClose={() => setCancelOrderId(null)}
            onConfirm={async (cancelReason) => {
              const updated = await apiClient.cancelPurchaseOrder(cancelOrderId, { cancelReason });
              setCancelOrderId(null);
              setOrderDetail(updated);
            }}
          />
        )}
      </div>
    );
  }

  /* -------------------------------------------------------------------------- */
  /* Render: Receipt Detail View                                                */
  /* -------------------------------------------------------------------------- */

  if (selectedReceiptId) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => switchTab('receipts')}>
            <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            К списку поступлений
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void loadReceiptDetail(selectedReceiptId)}
          >
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>

        {pageError && (
          <SurfaceCard padding="sm" tone="rose">
            <div className="text-[12px] text-[var(--status-error)]">{pageError}</div>
          </SurfaceCard>
        )}

        {receiptDetailLoading || !receiptDetail ? (
          <SurfaceCard>
            <div className="py-6 text-[13px] text-[var(--text-muted)]">
              {receiptDetailLoading ? 'Загрузка поступления...' : 'Документ поступления не найден.'}
            </div>
          </SurfaceCard>
        ) : (
          <>
            <SurfaceCard>
              <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <span>Поступление товара</span>
                    <span>·</span>
                    <StatusText tone={receiptStatusInfo(receiptDetail.status).tone}>
                      {receiptStatusInfo(receiptDetail.status).label}
                    </StatusText>
                    <span>·</span>
                    <span>{receiptDetail.source === 'erp' ? 'ERP' : 'CloudShop (история)'}</span>
                    {receiptDetail.overDeliveryConfirmed && (
                      <>
                        <span>·</span>
                        <StatusText tone="warn">Подтверждена перепоставка (BR-027)</StatusText>
                      </>
                    )}
                  </div>
                  <h1 className="text-[18px] leading-6 font-medium text-[var(--text-primary)]">
                    {receiptDetail.receiptNumber}
                  </h1>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
                    {receiptDetail.supplierId && (
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate(`/suppliers?supplier=${encodeURIComponent(receiptDetail.supplierId!)}`)
                        }
                        className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                      >
                        <span>Поставщик: {receiptDetail.supplierName}</span>
                        <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                      </button>
                    )}
                    {receiptDetail.purchaseOrderId && (
                      <button
                        type="button"
                        onClick={() => openOrder(receiptDetail.purchaseOrderId!)}
                        className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                      >
                        <span>Заказ: {receiptDetail.purchaseOrderNumber}</span>
                        <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                      </button>
                    )}
                    <span>Склад: {receiptDetail.warehouseName}</span>
                    {receiptDetail.invoiceNumber && (
                      <span>
                        Накладная: {receiptDetail.invoiceNumber}
                        {receiptDetail.invoiceDate ? ` от ${formatDate(receiptDetail.invoiceDate)}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Метод доп. расходов: {ALLOCATION_METHOD_LABEL[receiptDetail.expenseAllocationMethod]}
                    {receiptDetail.postedAt ? ` · Проведён: ${formatDateTime(receiptDetail.postedAt)}` : ''}
                  </div>
                  {receiptDetail.cancelReason && (
                    <div className="text-[12px] text-[var(--status-error)]">
                      Причина отмены: {receiptDetail.cancelReason}
                    </div>
                  )}
                </div>

                <div className="flex flex-col items-start lg:items-end gap-2.5 shrink-0">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-left lg:text-right">
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">Товары (база)</div>
                      <div className="text-[14px] font-medium tabular-nums">
                        {receiptDetail.costVisible ? formatMoney(receiptDetail.subtotalAmount) : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">Доп. расходы</div>
                      <div className="text-[14px] font-medium tabular-nums">
                        {receiptDetail.costVisible ? formatMoney(receiptDetail.extraCostsAmount) : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">Полная FIFO-сумма</div>
                      <div className="text-[15px] font-medium tabular-nums text-[var(--text-primary)]">
                        {receiptDetail.costVisible ? formatMoney(receiptDetail.totalAmount) : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">К оплате поставщику</div>
                      <div className="text-[14px] font-medium tabular-nums">
                        {receiptDetail.costVisible ? formatMoney(receiptDetail.supplierPayableAmount) : '—'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {receiptDetail.source === 'erp' && canWrite && receiptDetail.status === 'draft' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setReceiptModal({ mode: 'edit', initial: receiptDetail })}
                        disabled={actionBusy}
                      >
                        <Edit3 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        Редактировать
                      </Button>
                    )}
                    {receiptDetail.source === 'erp' &&
                      canPost &&
                      (receiptDetail.status === 'draft' || receiptDetail.status === 'pending_review') && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => void handlePostReceipt(receiptDetail.id, false)}
                          disabled={actionBusy}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          Провести поступление
                        </Button>
                      )}
                    {canWrite && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleCopyReceipt(receiptDetail.id)}
                        disabled={actionBusy}
                      >
                        <Copy className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        Копировать
                      </Button>
                    )}
                    {receiptDetail.source === 'erp' &&
                      canCancel &&
                      receiptDetail.status !== 'cancelled' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setCancelReceiptId(receiptDetail.id)}
                          disabled={actionBusy}
                        >
                          <XCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          Отменить (сторно)
                        </Button>
                      )}
                  </div>
                </div>
              </div>
            </SurfaceCard>

            {/* Additional Expenses Breakdown */}
            {receiptDetail.expenses.length > 0 && (
              <section className="space-y-3">
                <SectionTitle
                  title="Дополнительные расходы документа"
                  meta={`${receiptDetail.expenses.length} строк · перевозчикам отдельно: ${formatMoney(receiptDetail.separateCarrierExpensesAmount)}`}
                />
                <SurfaceCard padding="sm">
                  <DataTable
                    headers={
                      <>
                        <TableHeadCell>Вид расхода</TableHeadCell>
                        <TableHeadCell>Контрагент</TableHeadCell>
                        <TableHeadCell>Описание</TableHeadCell>
                        <TableHeadCell>В долг поставщику</TableHeadCell>
                        <TableHeadCell align="right">Сумма</TableHeadCell>
                      </>
                    }
                  >
                    {receiptDetail.expenses.map((exp) => (
                      <TableRow key={exp.id}>
                        <TableCell emphasis>{EXPENSE_TYPE_LABEL[exp.expenseType]}</TableCell>
                        <TableCell tone="secondary">
                          {exp.counterpartyType === 'goods_supplier'
                            ? 'Поставщик товара'
                            : exp.carrierName || exp.carrierSupplierName || 'Отдельный перевозчик'}
                        </TableCell>
                        <TableCell tone="secondary">{exp.description || '—'}</TableCell>
                        <TableCell>
                          <StatusText tone={exp.includeInSupplierPayable ? 'ok' : 'neutral'}>
                            {exp.includeInSupplierPayable ? 'Да' : 'Нет (отд. контрагент)'}
                          </StatusText>
                        </TableCell>
                        <TableCell align="right" emphasis tabular>
                          {receiptDetail.costVisible ? formatMoney(exp.amount) : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </DataTable>
                </SurfaceCard>
              </section>
            )}

            {/* Receipt Items with Base vs Extra vs Landed FIFO Cost */}
            <section className="space-y-3">
              <SectionTitle title="Позиции поступления и себестоимость FIFO" meta={`${receiptDetail.items.length} поз.`} />
              <SurfaceCard padding="sm">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Товар</TableHeadCell>
                      <TableHeadCell align="right">Кол-во</TableHeadCell>
                      <TableHeadCell align="right">Баз. цена</TableHeadCell>
                      <TableHeadCell align="right">Доп. расх. (строка)</TableHeadCell>
                      <TableHeadCell align="right">Доп. расх. / ед.</TableHeadCell>
                      <TableHeadCell align="right">Полная FIFO / ед.</TableHeadCell>
                      <TableHeadCell align="right">Итого FIFO</TableHeadCell>
                    </>
                  }
                >
                  {receiptDetail.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell emphasis>
                        <div>{item.productName}</div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                          {item.productSku && <span>{item.productSku}</span>}
                          {Number.parseFloat(item.overDeliveryQty) > 0 && (
                            <StatusText tone="warn">Перепоставка +{item.overDeliveryQty}</StatusText>
                          )}
                          {item.isExtraToOrder && <StatusText tone="warn">Вне заказа</StatusText>}
                        </div>
                      </TableCell>
                      <TableCell align="right" tabular>
                        {item.qty} {item.productUnit}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {receiptDetail.costVisible ? formatMoney(item.unitPrice) : '—'}
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {receiptDetail.costVisible ? formatMoney(item.allocatedExtraCost) : '—'}
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {receiptDetail.costVisible ? formatMoney(item.allocatedExtraUnitCost) : '—'}
                      </TableCell>
                      <TableCell align="right" emphasis tabular>
                        {receiptDetail.costVisible ? formatMoney(item.landedUnitCost) : '—'}
                      </TableCell>
                      <TableCell align="right" emphasis tabular>
                        {receiptDetail.costVisible ? formatMoney(item.landedLineTotal) : '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </SurfaceCard>
            </section>

            {/* FIFO Cost Layers Created */}
            {receiptDetail.fifoLayers.length > 0 && (
              <section className="space-y-3">
                <SectionTitle
                  title="Сформированные партии FIFO (inventory_cost_layers)"
                  meta={`${receiptDetail.fifoLayers.length} партий`}
                />
                <SurfaceCard padding="sm">
                  <DataTable
                    headers={
                      <>
                        <TableHeadCell>Товар</TableHeadCell>
                        <TableHeadCell align="right">Исходно</TableHeadCell>
                        <TableHeadCell align="right">Остаток в партии</TableHeadCell>
                        <TableHeadCell align="right">Баз. цена</TableHeadCell>
                        <TableHeadCell align="right">Доп. / ед.</TableHeadCell>
                        <TableHeadCell align="right">Себест. FIFO</TableHeadCell>
                        <TableHeadCell>Статус</TableHeadCell>
                      </>
                    }
                  >
                    {receiptDetail.fifoLayers.map((layer) => (
                      <TableRow key={layer.id}>
                        <TableCell emphasis>{layer.productName}</TableCell>
                        <TableCell align="right" tabular>
                          {layer.originalQty}
                        </TableCell>
                        <TableCell align="right" tabular>
                          {layer.remainingQty}
                        </TableCell>
                        <TableCell align="right" tabular tone="secondary">
                          {receiptDetail.costVisible ? formatMoney(layer.baseUnitCost) : '—'}
                        </TableCell>
                        <TableCell align="right" tabular tone="secondary">
                          {receiptDetail.costVisible ? formatMoney(layer.extraUnitCost) : '—'}
                        </TableCell>
                        <TableCell align="right" emphasis tabular>
                          {receiptDetail.costVisible ? formatMoney(layer.unitCost) : '—'}
                        </TableCell>
                        <TableCell>
                          <StatusText
                            tone={layer.isVoided ? 'error' : layer.isClosed ? 'neutral' : 'ok'}
                          >
                            {layer.isVoided
                              ? 'Аннулирована'
                              : layer.isClosed
                                ? 'Израсходована'
                                : 'Активна'}
                          </StatusText>
                        </TableCell>
                      </TableRow>
                    ))}
                  </DataTable>
                </SurfaceCard>
              </section>
            )}
          </>
        )}

        {/* Edit Receipt Modal */}
        {receiptModal && (
          <PurchaseReceiptFormModal
            mode={receiptModal.mode}
            initial={receiptModal.initial}
            fromOrder={receiptModal.fromOrder}
            warehouses={warehouses}
            suppliers={suppliers}
            onClose={() => setReceiptModal(null)}
            onSaved={(saved) => {
              setReceiptModal(null);
              setReceiptDetail(saved);
              setSelectedReceiptId(saved.id);
            }}
          />
        )}

        {/* Cancel Receipt Modal */}
        {cancelReceiptId && (
          <ReasonModal
            title="Отменить поступление (сторно)"
            description="При отмене проведённого поступления создаются сторнирующие движения, аннулируются неизрасходованные FIFO-слои и пересчитывается выполнение связанного заказа."
            label="Причина отмены *"
            confirmLabel="Отменить поступление"
            placeholder="Ошибка в накладной / неверное количество..."
            onClose={() => setCancelReceiptId(null)}
            onConfirm={async (cancelReason) => {
              const updated = await apiClient.cancelPurchaseReceipt(cancelReceiptId, { cancelReason });
              setCancelReceiptId(null);
              setReceiptDetail(updated);
            }}
          />
        )}

        {/* BR-027 Over-delivery Confirmation Modal */}
        {overDeliveryPrompt && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
            <div className="w-full max-w-2xl rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--divider)]">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-[var(--status-warn)]" strokeWidth={ICON_STROKE} />
                  <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
                    Подтверждение перепоставки / позиций сверх заказа (BR-027)
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setOverDeliveryPrompt(null)}
                  className="p-1 rounded hover:bg-[var(--bg-hover-subtle)] text-[var(--text-muted)] cursor-pointer"
                >
                  <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
                </button>
              </div>
              <div className="p-5 space-y-4">
                <p className="text-[12px] text-[var(--text-secondary)]">
                  Количество в поступлении превышает заказ поставщику или содержит товар, которого нет в заказе.
                  При подтверждении документ будет проведён, а расхождения автоматически зафиксируются в журнале расхождений и аудите.
                </p>

                <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] overflow-hidden">
                  <table className="w-full text-left border-collapse text-[12px]">
                    <thead>
                      <tr className="bg-[var(--bg-subtle)] border-b border-[var(--divider)] text-[var(--text-muted)]">
                        <th className="py-2 px-3 font-medium">Товар</th>
                        <th className="py-2 px-2 font-medium text-right">Заказано</th>
                        <th className="py-2 px-2 font-medium text-right">Поступает</th>
                        <th className="py-2 px-2 font-medium text-right">Превышение</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--divider)]">
                      {overDeliveryPrompt.items.map((item, i) => (
                        <tr key={`${item.productId}-${i}`}>
                          <td className="py-2 px-3">
                            <div className="font-medium text-[var(--text-primary)]">{item.productName}</div>
                            {item.isExtraToOrder && (
                              <StatusText tone="warn">Товар отсутствует в заказе</StatusText>
                            )}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">
                            {item.orderedQty ?? '0.000'}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">{item.incomingQty}</td>
                          <td className="py-2 px-2 text-right font-medium text-[var(--status-warn)] tabular-nums">
                            +{item.overDeliveryQty}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <FieldInput
                  label="Комментарий к перепоставке (необязательно)"
                  value={overDeliveryPrompt.note}
                  onChange={(e) =>
                    setOverDeliveryPrompt((prev) => (prev ? { ...prev, note: e.target.value } : null))
                  }
                  placeholder="Согласовано с менеджером поставщика..."
                />

                <div className="flex justify-end gap-2 pt-2 border-t border-[var(--divider)]">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setOverDeliveryPrompt(null)}
                    disabled={actionBusy}
                  >
                    Вернуться в черновик
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={actionBusy}
                    onClick={() =>
                      void handlePostReceipt(
                        overDeliveryPrompt.receiptId,
                        true,
                        overDeliveryPrompt.note,
                      )
                    }
                  >
                    {actionBusy ? 'Проведение...' : 'Подтвердить перепоставку и провести'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  /* -------------------------------------------------------------------------- */
  /* Render: Main Tabbed Purchases Workspace                                    */
  /* -------------------------------------------------------------------------- */

  return (
    <div className="space-y-5">
      <PageHeader
        title="Закупки"
        action={
          <div className="flex flex-wrap items-center gap-2.5">
            <PeriodSwitcher
              value={period}
              dateFrom={dateFrom}
              dateTo={dateTo}
              ariaLabel="Период закупок"
              onChange={(nextPeriod, range) => {
                setPeriod(nextPeriod);
                setDateFrom(range.dateFrom);
                setDateTo(range.dateTo);
                setOrdersPage(1);
                setReceiptsPage(1);
              }}
              onCustomRangeChange={(range) => {
                setPeriod('custom');
                setDateFrom(range.dateFrom);
                setDateTo(range.dateTo);
                setOrdersPage(1);
                setReceiptsPage(1);
              }}
            />
            {canWrite && (
              <div className="flex items-center gap-2">
                <Button
                  size="md"
                  variant="secondary"
                  onClick={() => setReceiptModal({ mode: 'create' })}
                >
                  <PackagePlus className="w-4 h-4" strokeWidth={ICON_STROKE} />
                  Поступление
                </Button>
                <Button
                  size="md"
                  variant="primary"
                  onClick={() => setOrderModal({ mode: 'create' })}
                >
                  <Plus className="w-4 h-4" strokeWidth={2} />
                  Новый заказ
                </Button>
              </div>
            )}
          </div>
        }
      />

      {activeTab === 'orders' && ordersData && (
        <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] grid grid-cols-2 divide-x divide-[var(--divider)]">
          <div className="px-4 py-3 flex flex-col justify-center">
            <div className="text-[11px] text-[var(--text-muted)]">Сумма заказов</div>
            <div className="text-[24px] leading-tight font-semibold tabular-nums text-[var(--text-primary)] mt-0.5">
              {ordersData.costVisible ? formatMoney(ordersData.totalAmountSum) : '—'}
            </div>
          </div>
          <div className="px-4 py-3 flex flex-col justify-center">
            <div className="text-[11px] text-[var(--text-muted)]">Всего заказов</div>
            <div className="text-[18px] leading-tight font-medium tabular-nums text-[var(--text-secondary)] mt-0.5">
              {formatInt(ordersData.total)}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'receipts' && receiptsData && (
        <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] grid grid-cols-2 divide-x divide-[var(--divider)]">
          <div className="px-4 py-3 flex flex-col justify-center">
            <div className="text-[11px] text-[var(--text-muted)]">Сумма поступлений</div>
            <div className="text-[24px] leading-tight font-semibold tabular-nums text-[var(--text-primary)] mt-0.5">
              {receiptsData.costVisible ? formatMoney(receiptsData.totalAmountSum) : '—'}
            </div>
          </div>
          <div className="px-4 py-3 flex flex-col justify-center">
            <div className="text-[11px] text-[var(--text-muted)]">Всего поступлений</div>
            <div className="text-[18px] leading-tight font-medium tabular-nums text-[var(--text-secondary)] mt-0.5">
              {formatInt(receiptsData.total)}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<PurchasesTab>
          value={activeTab}
          onChange={switchTab}
          options={[
            { id: 'orders', label: 'Заказы' },
            { id: 'receipts', label: 'Поступления' },
            { id: 'analytics', label: 'Аналитика и цены' },
          ]}
        />
        <Button
          size="sm"
          variant="secondary"
          title="Обновить"
          aria-label="Обновить"
          onClick={() => {
            if (activeTab === 'orders') void loadOrders();
            else if (activeTab === 'receipts') void loadReceipts();
            else void loadAnalytics();
          }}
        >
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
        </Button>
      </div>

      {pageError && (
        <SurfaceCard padding="sm" tone="rose">
          <div className="text-[12px] text-[var(--status-error)]">{pageError}</div>
        </SurfaceCard>
      )}

      {/* TAB 1: Purchase Orders */}
      {activeTab === 'orders' && (
        <SurfaceCard>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pb-4 border-b border-[var(--divider)]">
            <div className="md:col-span-6 relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                placeholder="Поиск по номеру заказа, поставщику или комментарию..."
                value={ordersQ}
                onChange={(e) => {
                  setOrdersQ(e.target.value);
                  setOrdersPage(1);
                }}
              />
            </div>
            <div className="md:col-span-4">
              <FieldSelect
                size="sm"
                value={ordersStatus}
                onChange={(e) => {
                  setOrdersStatus(e.target.value as PurchaseOrderStatus | 'all');
                  setOrdersPage(1);
                }}
              >
                <option value="all">Все статусы заказов</option>
                <option value="draft">Черновики</option>
                <option value="open">Открытые</option>
                <option value="partial">Частично принятые</option>
                <option value="completed">Выполненные</option>
                <option value="closed_short">Закрытые с недопоставкой</option>
                <option value="cancelled">Отменённые</option>
              </FieldSelect>
            </div>
          </div>

          <div className="pt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Номер заказа</TableHeadCell>
                  <TableHeadCell>Поставщик</TableHeadCell>
                  <TableHeadCell>Дата / Ожидается</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell align="right">Выполнение (принято / заказано)</TableHeadCell>
                  <TableHeadCell align="right">Сумма</TableHeadCell>
                </>
              }
            >
              {ordersLoading ? (
                <TableEmptyRow colSpan={6}>Загрузка заказов...</TableEmptyRow>
              ) : !ordersData || ordersData.items.length === 0 ? (
                <TableEmptyRow colSpan={6}>
                  Заказы поставщикам пока не созданы. Нажмите «Новый заказ поставщику», чтобы оформить закупку.
                </TableEmptyRow>
              ) : (
                ordersData.items.map((ord) => {
                  const st = poStatusInfo(ord.status);
                  return (
                    <TableRow key={ord.id} className="cursor-pointer">
                      <TableCell emphasis>
                        <button
                          type="button"
                          onClick={() => openOrder(ord.id)}
                          className="hover:underline text-left cursor-pointer"
                        >
                          {ord.orderNumber}
                        </button>
                        <div className="text-[11px] text-[var(--text-muted)]">{ord.warehouseName}</div>
                      </TableCell>
                      <TableCell>{ord.supplierName}</TableCell>
                      <TableCell tone="secondary" tabular>
                        <div>{formatDate(ord.orderDate)}</div>
                        {ord.expectedDeliveryAt && (
                          <div className="text-[11px] text-[var(--text-muted)]">
                            План: {formatDate(ord.expectedDeliveryAt)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </TableCell>
                      <TableCell align="right" tabular>
                        {ord.receivedQtyTotal} / {ord.orderedQtyTotal}
                        <div className="text-[11px] text-[var(--text-muted)]">
                          Поступлений: {ord.receiptsCount}
                        </div>
                      </TableCell>
                      <TableCell align="right" emphasis tabular>
                        {ordersData.costVisible ? formatMoney(ord.totalAmount) : '—'}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </div>

          {ordersData && ordersData.total > ordersData.limit && (
            <div className="flex items-center justify-between pt-3 border-t border-[var(--divider)] text-[12px] text-[var(--text-muted)]">
              <span>Всего заказов: {formatInt(ordersData.total)}</span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={ordersPage <= 1}
                  onClick={() => setOrdersPage((p) => p - 1)}
                >
                  <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
                <span className="px-2 tabular-nums">
                  {ordersPage} / {Math.ceil(ordersData.total / ordersData.limit)}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={ordersPage >= Math.ceil(ordersData.total / ordersData.limit)}
                  onClick={() => setOrdersPage((p) => p + 1)}
                >
                  <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              </div>
            </div>
          )}
        </SurfaceCard>
      )}

      {/* TAB 2: Purchase Receipts */}
      {activeTab === 'receipts' && (
        <SurfaceCard>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pb-4 border-b border-[var(--divider)]">
            <div className="md:col-span-5 relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                placeholder="Номер поступления, накладная, заказ или поставщик..."
                value={receiptsQ}
                onChange={(e) => {
                  setReceiptsQ(e.target.value);
                  setReceiptsPage(1);
                }}
              />
            </div>
            <div className="md:col-span-3">
              <FieldSelect
                size="sm"
                value={receiptsStatus}
                onChange={(e) => {
                  setReceiptsStatus(
                    e.target.value as 'all' | 'draft' | 'pending_review' | 'posted' | 'cancelled',
                  );
                  setReceiptsPage(1);
                }}
              >
                <option value="all">Все статусы</option>
                <option value="draft">Черновики</option>
                <option value="posted">Проведённые</option>
                <option value="cancelled">Отменённые</option>
              </FieldSelect>
            </div>
            <div className="md:col-span-4">
              <FieldSelect
                size="sm"
                value={receiptsSource}
                onChange={(e) => {
                  setReceiptsSource(e.target.value as 'all' | 'erp' | 'cloudshop');
                  setReceiptsPage(1);
                }}
              >
                <option value="all">Все источники (ERP + CloudShop)</option>
                <option value="erp">Только операционные ERP</option>
                <option value="cloudshop">Исторические CloudShop</option>
              </FieldSelect>
            </div>
          </div>

          <div className="pt-2">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Документ</TableHeadCell>
                  <TableHeadCell>Поставщик / Заказ</TableHeadCell>
                  <TableHeadCell>Дата</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell align="right">Доп. расходы</TableHeadCell>
                  <TableHeadCell align="right">Итого FIFO</TableHeadCell>
                </>
              }
            >
              {receiptsLoading ? (
                <TableEmptyRow colSpan={6}>Загрузка поступлений...</TableEmptyRow>
              ) : !receiptsData || receiptsData.items.length === 0 ? (
                <TableEmptyRow colSpan={6}>Поступления по заданным фильтрам не найдены.</TableEmptyRow>
              ) : (
                receiptsData.items.map((rec) => {
                  const st = receiptStatusInfo(rec.status);
                  return (
                    <TableRow key={rec.id} className="cursor-pointer">
                      <TableCell emphasis>
                        <button
                          type="button"
                          onClick={() => openReceipt(rec.id)}
                          className="hover:underline text-left cursor-pointer"
                        >
                          {rec.receiptNumber}
                        </button>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {rec.source === 'erp' ? 'ERP' : 'CloudShop'}
                          {rec.invoiceNumber ? ` · УПД ${rec.invoiceNumber}` : ''}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div>{rec.supplierName || 'Без поставщика'}</div>
                        {rec.purchaseOrderNumber && (
                          <div className="text-[11px] text-[var(--text-muted)]">
                            Заказ {rec.purchaseOrderNumber}
                          </div>
                        )}
                      </TableCell>
                      <TableCell tone="secondary" tabular>
                        {formatDateTime(rec.receivedAt)}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {receiptsData.costVisible ? formatMoney(rec.extraCostsAmount) : '—'}
                      </TableCell>
                      <TableCell align="right" emphasis tabular>
                        {receiptsData.costVisible ? formatMoney(rec.totalAmount) : '—'}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </div>

          {receiptsData && receiptsData.total > receiptsData.limit && (
            <div className="flex items-center justify-between pt-3 border-t border-[var(--divider)] text-[12px] text-[var(--text-muted)]">
              <span>Всего поступлений: {formatInt(receiptsData.total)}</span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={receiptsPage <= 1}
                  onClick={() => setReceiptsPage((p) => p - 1)}
                >
                  <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
                <span className="px-2 tabular-nums">
                  {receiptsPage} / {Math.ceil(receiptsData.total / receiptsData.limit)}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={receiptsPage >= Math.ceil(receiptsData.total / receiptsData.limit)}
                  onClick={() => setReceiptsPage((p) => p + 1)}
                >
                  <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              </div>
            </div>
          )}
        </SurfaceCard>
      )}

      {/* TAB 3: Purchasing Analytics & Price History */}
      {activeTab === 'analytics' && (
        <div className="space-y-6">
          {analyticsLoading || !analytics ? (
            <SurfaceCard>
              <div className="py-6 text-[13px] text-[var(--text-muted)]">
                {analyticsLoading ? 'Расчёт аналитики закупок...' : 'Данные недоступны.'}
              </div>
            </SurfaceCard>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <SurfaceCard padding="sm">
                  <div className="text-[11px] text-[var(--text-muted)]">Активные поставщики</div>
                  <div className="text-[20px] font-medium tabular-nums mt-0.5">
                    {formatInt(analytics.summary.activeSuppliersCount)}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    Заказов всего: {formatInt(analytics.summary.ordersTotal)}
                  </div>
                </SurfaceCard>

                <SurfaceCard padding="sm">
                  <div className="text-[11px] text-[var(--text-muted)]">Заказы в работе</div>
                  <div className="text-[20px] font-medium tabular-nums mt-0.5">
                    {formatInt(analytics.summary.ordersOpenOrPartial)}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    С недопоставкой: {formatInt(analytics.summary.ordersClosedShort)}
                  </div>
                </SurfaceCard>

                <SurfaceCard padding="sm">
                  <div className="text-[11px] text-[var(--text-muted)]">Поступления ERP / CloudShop</div>
                  <div className="text-[20px] font-medium tabular-nums mt-0.5">
                    {formatInt(analytics.summary.erpReceiptsPostedCount)} /{' '}
                    {formatInt(analytics.summary.historicalCloudshopReceiptsCount)}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Проведённые документы
                  </div>
                </SurfaceCard>

                <SurfaceCard padding="sm">
                  <div className="text-[11px] text-[var(--text-muted)]">Доп. расходы ERP (FIFO)</div>
                  <div className="text-[20px] font-medium tabular-nums mt-0.5">
                    {analytics.costVisible ? formatMoney(analytics.summary.erpExtraExpensesTotal) : '—'}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {analytics.summary.extraExpensesSharePct !== null
                      ? `${analytics.summary.extraExpensesSharePct}% к стоимости товаров`
                      : 'По операциям ERP'}
                  </div>
                </SurfaceCard>
              </div>

              <section className="space-y-3">
                <SectionTitle
                  title="Надёжность и сроки поставки поставщиков"
                  meta={`${analytics.supplierReliability.length} поставщиков`}
                />
                <SurfaceCard padding="sm">
                  <DataTable
                    headers={
                      <>
                        <TableHeadCell>Поставщик</TableHeadCell>
                        <TableHeadCell align="right">Заказов (вып. / недопост.)</TableHeadCell>
                        <TableHeadCell align="right">Выполнение %</TableHeadCell>
                        <TableHeadCell align="right">Срок план / факт (дн.)</TableHeadCell>
                        <TableHeadCell align="right">В срок %</TableHeadCell>
                        <TableHeadCell align="right">Поступлений / Сумма</TableHeadCell>
                      </>
                    }
                  >
                    {analytics.supplierReliability.length === 0 ? (
                      <TableEmptyRow colSpan={6}>Нет данных по поставщикам.</TableEmptyRow>
                    ) : (
                      analytics.supplierReliability.map((row) => (
                        <TableRow key={row.supplierId}>
                          <TableCell emphasis>
                            <button
                              type="button"
                              onClick={() =>
                                onNavigate(`/suppliers?supplier=${encodeURIComponent(row.supplierId)}`)
                              }
                              className="hover:underline text-left cursor-pointer"
                            >
                              {row.supplierName}
                            </button>
                          </TableCell>
                          <TableCell align="right" tabular>
                            {row.ordersTotal} ({row.ordersCompleted} / {row.ordersClosedShort})
                          </TableCell>
                          <TableCell align="right" tabular>
                            {row.fulfillmentRatePct !== null ? `${row.fulfillmentRatePct}%` : '—'}
                          </TableCell>
                          <TableCell align="right" tabular tone="secondary">
                            {row.plannedLeadTimeAvgDays !== null ? row.plannedLeadTimeAvgDays : '—'} /{' '}
                            {row.actualLeadTimeAvgDays !== null ? row.actualLeadTimeAvgDays : '—'}
                          </TableCell>
                          <TableCell align="right" tabular>
                            {row.onTimeRatePct !== null ? `${row.onTimeRatePct}%` : '—'}
                          </TableCell>
                          <TableCell align="right" tabular>
                            {formatInt(row.receiptsCount)} ·{' '}
                            {analytics.costVisible ? formatMoney(row.receiptsTotal) : '—'}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </DataTable>
                </SurfaceCard>
              </section>

              <section className="space-y-3">
                <SectionTitle
                  title="Динамика закупочных цен и полной FIFO-себестоимости"
                  meta={`Последние ${analytics.recentPurchasePriceDynamics.length} записей`}
                />
                <SurfaceCard padding="sm">
                  <DataTable
                    headers={
                      <>
                        <TableHeadCell>Товар</TableHeadCell>
                        <TableHeadCell>Поставщик / Поступление</TableHeadCell>
                        <TableHeadCell align="right">Баз. закупка</TableHeadCell>
                        <TableHeadCell align="right">Доп. / ед.</TableHeadCell>
                        <TableHeadCell align="right">FIFO за ед.</TableHeadCell>
                        <TableHeadCell align="right">Розница</TableHeadCell>
                        <TableHeadCell align="right">Δ цены</TableHeadCell>
                      </>
                    }
                  >
                    {analytics.recentPurchasePriceDynamics.length === 0 ? (
                      <TableEmptyRow colSpan={7}>Нет данных по динамике закупочных цен.</TableEmptyRow>
                    ) : (
                      analytics.recentPurchasePriceDynamics.map((pt, idx) => (
                        <TableRow key={`${pt.receiptId}-${pt.productId}-${idx}`}>
                          <TableCell emphasis>
                            <div>{pt.productName}</div>
                            {pt.productSku && (
                              <div className="text-[11px] text-[var(--text-muted)]">{pt.productSku}</div>
                            )}
                          </TableCell>
                          <TableCell tone="secondary">
                            <div>{pt.supplierName || '—'}</div>
                            <button
                              type="button"
                              onClick={() => openReceipt(pt.receiptId)}
                              className="text-[11px] hover:underline cursor-pointer"
                            >
                              {pt.receiptNumber} · {formatDate(pt.receivedAt)}
                            </button>
                          </TableCell>
                          <TableCell align="right" tabular>
                            {analytics.costVisible ? formatMoney(pt.baseUnitPrice) : '—'}
                          </TableCell>
                          <TableCell align="right" tabular tone="secondary">
                            {analytics.costVisible ? formatMoney(pt.extraUnitCost) : '—'}
                          </TableCell>
                          <TableCell align="right" emphasis tabular>
                            {analytics.costVisible ? formatMoney(pt.landedUnitCost) : '—'}
                          </TableCell>
                          <TableCell align="right" tabular>
                            {formatMoney(pt.retailPrice)}
                          </TableCell>
                          <TableCell align="right" tabular>
                            {pt.priceDeltaPct !== null ? (
                              <StatusText
                                tone={pt.priceDeltaPct > 0 ? 'warn' : pt.priceDeltaPct < 0 ? 'ok' : 'neutral'}
                              >
                                {pt.priceDeltaPct > 0 ? '+' : ''}
                                {pt.priceDeltaPct}%
                              </StatusText>
                            ) : (
                              '—'
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </DataTable>
                </SurfaceCard>
              </section>
            </>
          )}
        </div>
      )}

      {/* Creation Modals */}
      {orderModal && (
        <PurchaseOrderFormModal
          mode={orderModal.mode}
          initial={orderModal.initial}
          presetSupplierId={orderModal.presetSupplierId}
          warehouses={warehouses}
          suppliers={suppliers}
          onClose={() => setOrderModal(null)}
          onSaved={(saved) => {
            setOrderModal(null);
            openOrder(saved.id);
          }}
        />
      )}

      {receiptModal && (
        <PurchaseReceiptFormModal
          mode={receiptModal.mode}
          initial={receiptModal.initial}
          fromOrder={receiptModal.fromOrder}
          warehouses={warehouses}
          suppliers={suppliers}
          onClose={() => setReceiptModal(null)}
          onSaved={(saved) => {
            setReceiptModal(null);
            openReceipt(saved.id);
          }}
        />
      )}
    </div>
  );
}
