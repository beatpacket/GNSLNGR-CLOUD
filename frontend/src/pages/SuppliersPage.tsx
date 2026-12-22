import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Edit3,
  ExternalLink,
  Info,
  PackagePlus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  DocumentStatus,
  PurchaseOrderStatus,
  SortDirection,
  SupplierDetailResponse,
  SupplierOperationalDetailDto,
  SupplierOriginFilter,
  SupplierSortBy,
  SuppliersListResponse,
  SuppliersSummaryResponse,
  SupplierStatusFilter,
  WarehouseProductSearchItemDto,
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
import { ApiClientError, apiClient } from '../services/api.ts';
import { SupplierFormModal } from './purchases/SupplierFormModal.tsx';

const INT_FMT = new Intl.NumberFormat('ru-RU');
const MONEY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const DATE_TIME_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const DATE_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

function formatInt(val: number): string {
  return INT_FMT.format(val);
}

function formatMoney(val: string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = Number.parseFloat(val);
  if (!Number.isFinite(num)) return '—';
  return `${MONEY_FMT.format(num)} ₽`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE_TIME_FMT.format(d);
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : DATE_FMT.format(d);
}

function sourceLabel(source: string): string {
  if (source === 'cloudshop') return 'CloudShop (история)';
  if (source === 'erp') return 'ERP';
  return source;
}

function docStatusInfo(status: DocumentStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'posted':
    case 'completed':
      return { label: status === 'completed' ? 'Выполнен' : 'Проведён', tone: 'ok' };
    case 'partial':
      return { label: 'Частично принят', tone: 'warn' };
    case 'closed_short':
      return { label: 'С недопоставкой', tone: 'warn' };
    case 'pending_review':
      return { label: 'На проверке', tone: 'warn' };
    case 'cancelled':
      return { label: 'Отменён', tone: 'error' };
    case 'open':
      return { label: 'Открыт', tone: 'neutral' };
    case 'draft':
    default:
      return { label: 'Черновик', tone: 'neutral' };
  }
}

function poStatusInfo(status: PurchaseOrderStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  return docStatusInfo(status);
}

function readSupplierParamFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('supplier');
  return raw && raw.trim().length > 0 ? raw.trim() : null;
}

function PaginationBar({
  page,
  totalPages,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  totalPages: number;
  pageSize: number;
  total: number;
  onPageChange: (next: number) => void;
  onPageSizeChange: (nextSize: number) => void;
}) {
  const safeTotalPages = Math.max(totalPages, 1);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--divider)]">
      <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
        {total === 0
          ? 'Поставщики не найдены'
          : `Показано ${formatInt(from)}–${formatInt(to)} из ${formatInt(total)}`}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-[116px]">
          <FieldSelect
            size="sm"
            aria-label="Строк на странице"
            value={String(pageSize)}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            <option value="25">25 на стр.</option>
            <option value="50">50 на стр.</option>
            <option value="100">100 на стр.</option>
          </FieldSelect>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="secondary"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            <span className="hidden sm:inline">Назад</span>
          </Button>
          <span className="px-2 text-[12px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
            {formatInt(page)} / {formatInt(safeTotalPages)}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={page >= safeTotalPages}
            onClick={() => onPageChange(page + 1)}
          >
            <span className="hidden sm:inline">Вперёд</span>
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          </Button>
        </div>
      </div>
    </div>
  );
}

type SupplierDetailTab = 'products' | 'orders' | 'operations' | 'prices';

function SupplierDetailView({
  supplierId,
  onBack,
  onNavigate,
}: {
  supplierId: string;
  onBack: () => void;
  onNavigate: (path: string) => void;
}) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('purchases.write');
  const canOpenDocuments = hasPermission('documents.read') || hasPermission('purchases.read');

  const [detail, setDetail] = useState<SupplierDetailResponse | null>(null);
  const [opDetail, setOpDetail] = useState<SupplierOperationalDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const [detailTab, setDetailTab] = useState<SupplierDetailTab>('products');
  const [showEditModal, setShowEditModal] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  // Add product link state
  const [defaultWarehouseId, setDefaultWarehouseId] = useState<string | null>(null);
  const [linkSearch, setLinkSearch] = useState('');
  const [linkHits, setLinkHits] = useState<WarehouseProductSearchItemDto[]>([]);
  const [selectedLinkProduct, setSelectedLinkProduct] = useState<WarehouseProductSearchItemDto | null>(null);
  const [linkSku, setLinkSku] = useState('');
  const [linkPrice, setLinkPrice] = useState('');
  const [linkLeadDays, setLinkLeadDays] = useState('');
  const [linkMoq, setLinkMoq] = useState('');
  const [linkPreferred, setLinkPreferred] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionError(null);
    try {
      const [legacyData, operationalData] = await Promise.all([
        apiClient.getSupplierDetail(supplierId),
        apiClient.getSupplierOperationalDetail(supplierId),
      ]);
      setDetail(legacyData);
      setOpDetail(operationalData);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 404) {
        setError('Карточка поставщика не найдена в базе данных.');
      } else if (err instanceof ApiClientError && err.status === 403) {
        setError('У вашей текущей роли недостаточно прав для просмотра поставщика.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить карточку поставщика');
      }
      setDetail(null);
      setOpDetail(null);
    } finally {
      setLoading(false);
    }
  }, [supplierId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canWrite) return;
    apiClient
      .getWarehouses()
      .then((res) => setDefaultWarehouseId(res.items[0]?.id ?? null))
      .catch(() => {});
  }, [canWrite]);

  useEffect(() => {
    if (!defaultWarehouseId || linkSearch.trim().length < 2) {
      setLinkHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiClient.searchWarehouseProducts({
          warehouseId: defaultWarehouseId,
          q: linkSearch.trim(),
          limit: 10,
        });
        setLinkHits(res.items);
      } catch {
        setLinkHits([]);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [defaultWarehouseId, linkSearch]);

  const handleArchiveOrRestore = async (archive: boolean) => {
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = archive
        ? await apiClient.archiveSupplier(supplierId)
        : await apiClient.restoreSupplier(supplierId);
      setOpDetail(updated);
      setConfirmArchive(false);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось изменить статус поставщика');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveProductLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLinkProduct) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await apiClient.upsertSupplierProductLink(supplierId, {
        productId: selectedLinkProduct.id,
        supplierSku: linkSku.trim() || null,
        lastPurchasePrice: linkPrice.trim() || null,
        leadTimeDays: linkLeadDays.trim() ? Number.parseInt(linkLeadDays.trim(), 10) : null,
        moq: linkMoq.trim() || null,
        isPreferred: linkPreferred,
      });
      setSelectedLinkProduct(null);
      setLinkSearch('');
      setLinkSku('');
      setLinkPrice('');
      setLinkLeadDays('');
      setLinkMoq('');
      setLinkPreferred(false);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось сохранить привязку товара');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteProductLink = async (productId: string) => {
    setActionBusy(true);
    setActionError(null);
    try {
      await apiClient.deleteSupplierProductLink(supplierId, productId);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось удалить привязку товара');
    } finally {
      setActionBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку поставщиков
        </Button>
        <SurfaceCard>
          <div className="space-y-3 animate-pulse">
            <div className="h-5 w-60 rounded bg-[var(--bg-subtle)]" />
            <div className="h-4 w-44 rounded bg-[var(--bg-subtle)]" />
            <div className="h-24 w-full rounded bg-[var(--bg-subtle)]" />
          </div>
        </SurfaceCard>
      </div>
    );
  }

  if (error || !detail || !opDetail) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку поставщиков
        </Button>
        <SurfaceCard>
          <div className="space-y-3">
            <p className="text-[13px] text-[var(--status-error)]">
              {error || 'Поставщик не найден'}
            </p>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Повторить
            </Button>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  const openDocument = (docType: 'purchase_receipt' | 'return', docId: string) => {
    if (!canOpenDocuments) return;
    if (docType === 'purchase_receipt') {
      onNavigate(`/purchases?tab=receipts&receipt=${encodeURIComponent(docId)}`);
    } else {
      onNavigate(`/documents?type=${encodeURIComponent(docType)}&id=${encodeURIComponent(docId)}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку поставщиков
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <>
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  onNavigate(`/purchases?tab=orders&newOrderSupplier=${encodeURIComponent(opDetail.id)}`)
                }
              >
                <PackagePlus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Создать заказ
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setShowEditModal(true)}>
                <Edit3 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Редактировать
              </Button>
              {opDetail.isActive ? (
                confirmArchive ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={actionBusy}
                      onClick={() => void handleArchiveOrRestore(true)}
                    >
                      Подтвердить архив
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmArchive(false)}>
                      Отмена
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={actionBusy}
                    onClick={() => setConfirmArchive(true)}
                  >
                    <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    В архив
                  </Button>
                )
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={actionBusy}
                  onClick={() => void handleArchiveOrRestore(false)}
                >
                  Восстановить
                </Button>
              )}
            </>
          )}
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>
      </div>

      {actionError && (
        <SurfaceCard padding="sm" tone="rose">
          <div className="text-[12px] text-[var(--status-error)]">{actionError}</div>
        </SurfaceCard>
      )}

      {opDetail.isGenericSourceSupplier && (
        <SurfaceCard padding="sm" tone="amber">
          <div className="flex items-start gap-2.5 text-[12px] text-[var(--text-primary)]">
            <AlertTriangle
              className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5"
              strokeWidth={ICON_STROKE}
            />
            <div className="space-y-0.5">
              <div className="font-medium">Обобщённый поставщик из исторического источника</div>
              <p className="text-[var(--text-secondary)]">
                Эта запись перенесена из CloudShop как техническое значение по умолчанию («Поставщик»).
                Её название и исторические связи защищены от переименования и слияния.
              </p>
            </div>
          </div>
        </SurfaceCard>
      )}

      {/* Main Profile Header */}
      <SurfaceCard>
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--text-muted)]">
              <span>Поставщик</span>
              <span aria-hidden="true">·</span>
              <StatusText tone={opDetail.isActive ? 'ok' : 'neutral'}>
                {opDetail.isActive ? 'Активный' : 'В архиве'}
              </StatusText>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel(opDetail.source)}</span>
            </div>
            <h1 className="text-[18px] leading-6 font-medium text-[var(--text-primary)] break-words">
              {opDetail.name}
            </h1>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              {opDetail.externalId ? `Внешний ID: ${opDetail.externalId}` : 'Создан в ERP'}
            </div>
          </div>

          <div className="md:text-right shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-[var(--divider)]">
            <div className="text-[11px] text-[var(--text-muted)]">Сумма поступлений</div>
            <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
              {opDetail.costVisible ? formatMoney(opDetail.stats.receiptsTotal) : 'Скрыто ролью'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums mt-0.5">
              Заказов: {formatInt(opDetail.stats.ordersCount)} · Поступлений:{' '}
              {formatInt(opDetail.stats.receiptsCount)}
              {opDetail.stats.returnsCount > 0
                ? ` · Возвратов: ${formatInt(opDetail.stats.returnsCount)}`
                : ''}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5 pt-4 border-t border-[var(--divider)]">
          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Реквизиты</div>
            <div className="text-[13px] text-[var(--text-primary)] tabular-nums">
              ИНН: {opDetail.inn || 'не указан'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              КПП: {opDetail.kpp || 'не указан'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Контакты и адрес</div>
            <div className="text-[13px] text-[var(--text-primary)] tabular-nums">
              {opDetail.phone || 'Телефон не указан'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] break-all">
              {opDetail.email || 'Email не указан'}
            </div>
            {opDetail.address && (
              <div className="text-[12px] text-[var(--text-secondary)]">{opDetail.address}</div>
            )}
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Условия сотрудничества</div>
            <div className="text-[13px] text-[var(--text-primary)]">
              {opDetail.paymentTerms || 'Условия не указаны'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              План. срок:{' '}
              {opDetail.defaultLeadTimeDays !== null ? `${opDetail.defaultLeadTimeDays} дн.` : '—'}
              {opDetail.minOrderAmount ? ` · Мин. заказ: ${formatMoney(opDetail.minOrderAmount)}` : ''}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Примечание</div>
            <div className="text-[13px] text-[var(--text-secondary)]">
              {opDetail.notes || 'Нет заметок'}
            </div>
          </div>
        </div>
      </SurfaceCard>

      {/* Reliability KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Выполнение заказов</div>
          <div className="text-[18px] font-medium tabular-nums mt-0.5">
            {opDetail.reliability.fulfillmentRatePct !== null
              ? `${opDetail.reliability.fulfillmentRatePct}%`
              : '—'}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            Принято {opDetail.reliability.receivedQtyTotal} из {opDetail.reliability.orderedQtyTotal}
          </div>
        </SurfaceCard>

        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Поставки в срок</div>
          <div className="text-[18px] font-medium tabular-nums mt-0.5">
            {opDetail.reliability.onTimeRatePct !== null
              ? `${opDetail.reliability.onTimeRatePct}%`
              : '—'}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            В срок: {opDetail.reliability.onTimeDeliveriesCount} · Опозданий:{' '}
            {opDetail.reliability.lateDeliveriesCount}
          </div>
        </SurfaceCard>

        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Срок поставки план / факт</div>
          <div className="text-[18px] font-medium tabular-nums mt-0.5">
            {opDetail.reliability.plannedLeadTimeAvgDays !== null
              ? `${opDetail.reliability.plannedLeadTimeAvgDays}`
              : '—'}{' '}
            /{' '}
            {opDetail.reliability.actualLeadTimeAvgDays !== null
              ? `${opDetail.reliability.actualLeadTimeAvgDays} дн.`
              : '—'}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Среднее по заказам ERP</div>
        </SurfaceCard>

        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Отклонения поставок</div>
          <div className="text-[18px] font-medium tabular-nums mt-0.5">
            {opDetail.reliability.shortDeliveryOrdersCount} /{' '}
            {opDetail.reliability.overDeliveryReceiptsCount}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Недопоставок / перепоставок
          </div>
        </SurfaceCard>
      </div>

      {detail.limitations.length > 0 && (
        <SurfaceCard padding="sm" className="bg-[var(--bg-subtle)]">
          <div className="flex items-start gap-2.5">
            <Info
              className="w-4 h-4 text-[var(--text-muted)] shrink-0 mt-0.5"
              strokeWidth={ICON_STROKE}
            />
            <div className="space-y-1 text-[12px] text-[var(--text-secondary)]">
              {detail.limitations.map((msg, idx) => (
                <p key={idx}>{msg}</p>
              ))}
            </div>
          </div>
        </SurfaceCard>
      )}

      {/* Detail Tabs */}
      <SegmentedTabs<SupplierDetailTab>
        value={detailTab}
        onChange={setDetailTab}
        options={[
          { id: 'products', label: `Товары (${opDetail.products.length})` },
          { id: 'orders', label: `Заказы (${opDetail.recentOrders.length})` },
          { id: 'operations', label: `Поступления (${detail.operationsTotal})` },
          { id: 'prices', label: `История цен (${opDetail.recentPriceHistory.length})` },
        ]}
      />

      {/* TAB: Supplier Catalog (product_suppliers) */}
      {detailTab === 'products' && (
        <div className="space-y-4">
          {canWrite && (
            <SurfaceCard padding="sm">
              <form onSubmit={(e) => void handleSaveProductLink(e)} className="space-y-3">
                <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                  Привязать товар к поставщику (прайс / артикул / MOQ / срок)
                </div>
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                  <div className="md:col-span-4 relative">
                    <FieldInput
                      size="sm"
                      label="Товар"
                      value={selectedLinkProduct ? selectedLinkProduct.name : linkSearch}
                      onChange={(e) => {
                        setSelectedLinkProduct(null);
                        setLinkSearch(e.target.value);
                      }}
                      placeholder="Поиск товара (от 2 символов)..."
                    />
                    {!selectedLinkProduct && linkHits.length > 0 && (
                      <div className="absolute z-20 left-0 right-0 mt-1 max-h-52 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg divide-y divide-[var(--divider)]">
                        {linkHits.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => {
                              setSelectedLinkProduct(p);
                              setLinkPrice(p.purchasePrice ?? '');
                              setLinkHits([]);
                            }}
                            className="w-full text-left px-3 py-2 text-[12px] hover:bg-[var(--bg-hover-subtle)] cursor-pointer"
                          >
                            <div className="font-medium text-[var(--text-primary)]">{p.name}</div>
                            {p.sku && <div className="text-[11px] text-[var(--text-muted)]">{p.sku}</div>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="md:col-span-2">
                    <FieldInput
                      size="sm"
                      label="Арт. поставщика"
                      value={linkSku}
                      onChange={(e) => setLinkSku(e.target.value)}
                      placeholder="SUP-001"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <FieldInput
                      size="sm"
                      label="Цена закупки (₽)"
                      value={linkPrice}
                      onChange={(e) => setLinkPrice(e.target.value)}
                      placeholder="500.00"
                    />
                  </div>
                  <div className="md:col-span-1">
                    <FieldInput
                      size="sm"
                      label="Срок (дн)"
                      value={linkLeadDays}
                      onChange={(e) => setLinkLeadDays(e.target.value)}
                      placeholder="7"
                    />
                  </div>
                  <div className="md:col-span-1">
                    <FieldInput
                      size="sm"
                      label="MOQ"
                      value={linkMoq}
                      onChange={(e) => setLinkMoq(e.target.value)}
                      placeholder="1"
                    />
                  </div>
                  <div className="md:col-span-2 flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={linkPreferred}
                        onChange={(e) => setLinkPreferred(e.target.checked)}
                      />
                      Основной
                    </label>
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      disabled={!selectedLinkProduct || actionBusy}
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      Добавить
                    </Button>
                  </div>
                </div>
              </form>
            </SurfaceCard>
          )}

          <SurfaceCard padding="sm">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Товар</TableHeadCell>
                  <TableHeadCell>Арт. поставщика</TableHeadCell>
                  <TableHeadCell align="right">Посл. закуп</TableHeadCell>
                  <TableHeadCell align="right">Срок / MOQ</TableHeadCell>
                  <TableHeadCell>Приоритет</TableHeadCell>
                  {canWrite && <TableHeadCell align="right">Действие</TableHeadCell>}
                </>
              }
            >
              {opDetail.products.length === 0 ? (
                <TableEmptyRow colSpan={canWrite ? 6 : 5}>
                  Товары поставщика ещё не привязаны. Они также обновляются автоматически при проведении поступлений.
                </TableEmptyRow>
              ) : (
                opDetail.products.map((link) => (
                  <TableRow key={link.id}>
                    <TableCell emphasis>
                      <div>{link.productName}</div>
                      {link.productSku && (
                        <div className="text-[11px] text-[var(--text-muted)]">{link.productSku}</div>
                      )}
                    </TableCell>
                    <TableCell tone="secondary">{link.supplierSku || '—'}</TableCell>
                    <TableCell align="right" emphasis tabular>
                      {opDetail.costVisible ? formatMoney(link.lastPurchasePrice) : '—'}
                      {link.lastPurchaseAt && (
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {formatDate(link.lastPurchaseAt)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell align="right" tone="secondary" tabular>
                      {link.leadTimeDays !== null ? `${link.leadTimeDays} дн.` : '—'}
                      {link.moq ? ` · MOQ ${link.moq}` : ''}
                    </TableCell>
                    <TableCell>
                      {link.isPreferred ? (
                        <span className="inline-flex items-center gap-1 text-[12px] text-[var(--status-ok)]">
                          <Star className="w-3 h-3" strokeWidth={ICON_STROKE} />
                          Основной
                        </span>
                      ) : (
                        <span className="text-[12px] text-[var(--text-muted)]">Резервный</span>
                      )}
                    </TableCell>
                    {canWrite && (
                      <TableCell align="right">
                        <button
                          type="button"
                          onClick={() => void handleDeleteProductLink(link.productId)}
                          className="p-1 rounded hover:bg-[var(--accent-rose-bg)] text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                          title="Удалить привязку"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        </button>
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </DataTable>
          </SurfaceCard>
        </div>
      )}

      {/* TAB: Orders */}
      {detailTab === 'orders' && (
        <SurfaceCard padding="sm">
          <DataTable
            headers={
              <>
                <TableHeadCell>Номер заказа</TableHeadCell>
                <TableHeadCell>Дата / Ожидается</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell align="right">Принято / Заказано</TableHeadCell>
                <TableHeadCell align="right">Сумма</TableHeadCell>
              </>
            }
          >
            {opDetail.recentOrders.length === 0 ? (
              <TableEmptyRow colSpan={5}>Заказы этому поставщику ещё не создавались.</TableEmptyRow>
            ) : (
              opDetail.recentOrders.map((ord) => {
                const st = poStatusInfo(ord.status);
                return (
                  <TableRow key={ord.id} className="cursor-pointer">
                    <TableCell emphasis>
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate(`/purchases?tab=orders&order=${encodeURIComponent(ord.id)}`)
                        }
                        className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                      >
                        <span>{ord.orderNumber}</span>
                        <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                      </button>
                    </TableCell>
                    <TableCell tone="secondary" tabular>
                      {formatDate(ord.orderDate)}
                      {ord.expectedDeliveryAt ? ` · план ${formatDate(ord.expectedDeliveryAt)}` : ''}
                    </TableCell>
                    <TableCell>
                      <StatusText tone={st.tone}>{st.label}</StatusText>
                    </TableCell>
                    <TableCell align="right" tabular>
                      {ord.receivedQtyTotal} / {ord.orderedQtyTotal}
                    </TableCell>
                    <TableCell align="right" emphasis tabular>
                      {opDetail.costVisible ? formatMoney(ord.totalAmount) : '—'}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>
        </SurfaceCard>
      )}

      {/* TAB: Operations History */}
      {detailTab === 'operations' && (
        <section className="space-y-3">
          <SectionTitle
            title="Поступления и возвраты поставщику"
            meta={`Всего ${formatInt(detail.operationsTotal)} · показано ${formatInt(detail.operations.length)}`}
          />
          <SurfaceCard padding="sm">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Документ</TableHeadCell>
                  <TableHeadCell>Дата</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                  <TableHeadCell>Склад</TableHeadCell>
                  <TableHeadCell align="right">Позиций</TableHeadCell>
                  <TableHeadCell align="right">Сумма</TableHeadCell>
                </>
              }
            >
              {detail.operations.length === 0 ? (
                <TableEmptyRow colSpan={6}>
                  Документы поступлений и возвратов по этому поставщику отсутствуют.
                </TableEmptyRow>
              ) : (
                detail.operations.map((op) => {
                  const st = docStatusInfo(op.status);
                  return (
                    <TableRow key={`${op.docType}-${op.docId}`}>
                      <TableCell emphasis>
                        {canOpenDocuments ? (
                          <button
                            type="button"
                            onClick={() => openDocument(op.docType, op.docId)}
                            className="inline-flex items-center gap-1.5 text-left hover:underline cursor-pointer"
                          >
                            <span>
                              {op.docType === 'purchase_receipt' ? 'Поступление' : 'Возврат'} №{' '}
                              {op.docNumber}
                            </span>
                            <ExternalLink
                              className="w-3 h-3 text-[var(--text-muted)]"
                              strokeWidth={ICON_STROKE}
                            />
                          </button>
                        ) : (
                          <span>
                            {op.docType === 'purchase_receipt' ? 'Поступление' : 'Возврат'} №{' '}
                            {op.docNumber}
                          </span>
                        )}
                      </TableCell>
                      <TableCell tone="secondary" tabular>
                        {formatDateTime(op.docDate)}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </TableCell>
                      <TableCell tone="secondary">{op.warehouseName || '—'}</TableCell>
                      <TableCell align="right" tone="secondary" tabular>
                        {formatInt(op.itemsCount)}
                      </TableCell>
                      <TableCell align="right" emphasis tabular>
                        {detail.costVisible ? formatMoney(op.totalAmount) : '—'}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </SurfaceCard>
        </section>
      )}

      {/* TAB: Purchase Price History */}
      {detailTab === 'prices' && (
        <SurfaceCard padding="sm">
          <DataTable
            headers={
              <>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell>Поступление / Дата</TableHeadCell>
                <TableHeadCell align="right">Кол-во</TableHeadCell>
                <TableHeadCell align="right">Баз. цена</TableHeadCell>
                <TableHeadCell align="right">Доп. расх. / ед.</TableHeadCell>
                <TableHeadCell align="right">FIFO себест.</TableHeadCell>
              </>
            }
          >
            {opDetail.recentPriceHistory.length === 0 ? (
              <TableEmptyRow colSpan={6}>История закупочных цен по этому поставщику отсутствует.</TableEmptyRow>
            ) : (
              opDetail.recentPriceHistory.map((pt) => (
                <TableRow key={pt.id}>
                  <TableCell emphasis>
                    <div>{pt.productName}</div>
                    {pt.productSku && (
                      <div className="text-[11px] text-[var(--text-muted)]">{pt.productSku}</div>
                    )}
                  </TableCell>
                  <TableCell tone="secondary">
                    <button
                      type="button"
                      onClick={() => openDocument('purchase_receipt', pt.receiptId)}
                      className="hover:underline cursor-pointer"
                    >
                      {pt.receiptNumber} · {formatDate(pt.receivedAt)}
                    </button>
                  </TableCell>
                  <TableCell align="right" tabular>
                    {pt.qty}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {opDetail.costVisible ? formatMoney(pt.baseUnitPrice) : '—'}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {opDetail.costVisible ? formatMoney(pt.allocatedExtraUnitCost) : '—'}
                  </TableCell>
                  <TableCell align="right" emphasis tabular>
                    {opDetail.costVisible ? formatMoney(pt.landedUnitCost) : '—'}
                  </TableCell>
                </TableRow>
              ))
            )}
          </DataTable>
        </SurfaceCard>
      )}

      {showEditModal && (
        <SupplierFormModal
          mode="edit"
          initial={opDetail}
          onClose={() => setShowEditModal(false)}
          onSaved={(saved) => {
            setShowEditModal(false);
            setOpDetail(saved);
            void load();
          }}
        />
      )}
    </div>
  );
}

export function SuppliersPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('purchases.write');

  const [selectedId, setSelectedId] = useState<string | null>(() => readSupplierParamFromUrl());
  const [summary, setSummary] = useState<SuppliersSummaryResponse | null>(null);
  const [listData, setListData] = useState<SuppliersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<SupplierStatusFilter>('all');
  const [originFilter, setOriginFilter] = useState<SupplierOriginFilter>('all');
  const [sortBy, setSortBy] = useState<SupplierSortBy>('receipts_count');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    const onPopState = () => {
      setSelectedId(readSupplierParamFromUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedQuery((prev) => {
        if (prev !== searchInput.trim()) {
          setPage(1);
          return searchInput.trim();
        }
        return prev;
      });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadSummary = useCallback(async () => {
    try {
      const data = await apiClient.getSuppliersSummary();
      setSummary(data);
    } catch {
      // surfaced if main list fails
    }
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getSuppliers({
        q: appliedQuery || undefined,
        status: statusFilter,
        origin: originFilter,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      setListData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить список поставщиков');
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, statusFilter, originFilter, sortBy, sortDir, page, pageSize]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    if (!selectedId) {
      void loadList();
    }
  }, [selectedId, loadList]);

  const openSupplier = (id: string) => {
    window.history.pushState({}, '', `/suppliers?supplier=${encodeURIComponent(id)}`);
    setSelectedId(id);
  };

  const closeSupplier = () => {
    window.history.pushState({}, '', '/suppliers');
    setSelectedId(null);
  };

  const resetFilters = () => {
    setSearchInput('');
    setAppliedQuery('');
    setStatusFilter('all');
    setOriginFilter('all');
    setSortBy('receipts_count');
    setSortDir('desc');
    setPage(1);
  };

  if (selectedId) {
    return (
      <SupplierDetailView
        supplierId={selectedId}
        onBack={closeSupplier}
        onNavigate={onNavigate}
      />
    );
  }

  const hasActiveFilters =
    Boolean(appliedQuery) || statusFilter !== 'all' || originFilter !== 'all';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Поставщики"
        meta={summary ? `${formatInt(summary.totalSuppliers)} записей` : undefined}
        description="Операционный справочник поставщиков: реквизиты, условия работы, каталог товаров поставщика, заказы, поступления и аналитика надёжности."
        action={
          <div className="flex items-center gap-2">
            {canWrite && (
              <Button size="sm" variant="primary" onClick={() => setShowCreateModal(true)}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Новый поставщик
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void loadSummary();
                void loadList();
              }}
            >
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Обновить
            </Button>
          </div>
        }
      />

      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">Всего поставщиков</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
              {formatInt(summary.totalSuppliers)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              Именованных: {formatInt(summary.totalSuppliers - summary.genericSourceSuppliersCount)}{' '}
              · Обобщённых: {formatInt(summary.genericSourceSuppliersCount)}
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">Всего поступлений</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
              {formatInt(summary.totalReceiptsCount)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              Возвратов поставщикам: {formatInt(summary.totalSupplierReturnsCount)}
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">По именованным поставщикам</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
              {formatInt(summary.identifiedSupplierReceiptsCount)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              Поступлений с реальным названием
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">На обобщённого «Поставщик»</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--status-warn)] tabular-nums mt-0.5">
              {formatInt(summary.genericSupplierReceiptsCount)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              Техническое значение CloudShop
            </div>
          </SurfaceCard>
        </div>
      )}

      {summary && summary.genericSupplierReceiptsCount > 0 && (
        <SurfaceCard padding="sm" tone="amber">
          <div className="flex items-start gap-2.5 text-[12px] text-[var(--text-secondary)]">
            <AlertTriangle
              className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5"
              strokeWidth={ICON_STROKE}
            />
            <p>
              В историческом импорте CloudShop{' '}
              <span className="font-medium text-[var(--text-primary)] tabular-nums">
                {formatInt(summary.genericSupplierReceiptsCount)} из{' '}
                {formatInt(summary.totalReceiptsCount)}
              </span>{' '}
              поступлений были оформлены на обобщённую запись «Поставщик». Она явно помечена как
              техническая запись источника и сохраняется без автослияния.
            </p>
          </div>
        </SurfaceCard>
      )}

      <SurfaceCard>
        <div className="space-y-3 pb-4 border-b border-[var(--divider)]">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            <div className="md:col-span-4 relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                placeholder="Поиск по названию, ИНН, контактам или ID..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            <div className="md:col-span-2">
              <FieldSelect
                size="sm"
                aria-label="Статус поставщика"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as SupplierStatusFilter);
                  setPage(1);
                }}
              >
                <option value="all">Все статусы</option>
                <option value="active">Активные</option>
                <option value="inactive">В архиве</option>
              </FieldSelect>
            </div>

            <div className="md:col-span-3">
              <FieldSelect
                size="sm"
                aria-label="Тип записи поставщика"
                value={originFilter}
                onChange={(e) => {
                  setOriginFilter(e.target.value as SupplierOriginFilter);
                  setPage(1);
                }}
              >
                <option value="all">Все поставщики</option>
                <option value="identified">Только именованные</option>
                <option value="generic_source">Только обобщённый (CloudShop)</option>
              </FieldSelect>
            </div>

            <div className="md:col-span-3 flex items-center gap-2">
              <div className="flex-1">
                <FieldSelect
                  size="sm"
                  aria-label="Сортировка"
                  value={`${sortBy}:${sortDir}`}
                  onChange={(e) => {
                    const [nextBy, nextDir] = e.target.value.split(':') as [
                      SupplierSortBy,
                      SortDirection,
                    ];
                    setSortBy(nextBy);
                    setSortDir(nextDir);
                    setPage(1);
                  }}
                >
                  <option value="receipts_count:desc">Больше поступлений</option>
                  {(!listData || listData.costVisible) && (
                    <option value="receipts_total:desc">Сумма поступлений ↓</option>
                  )}
                  <option value="last_receipt_at:desc">Последнее поступление ↓</option>
                  <option value="name:asc">Название А–Я</option>
                  <option value="name:desc">Название Я–А</option>
                </FieldSelect>
              </div>
              {hasActiveFilters && (
                <Button size="sm" variant="ghost" onClick={resetFilters} title="Сбросить фильтры">
                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </Button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="py-4 text-[13px] text-[var(--status-error)]">{error}</div>
        )}

        <div className="hidden md:block pt-2">
          <DataTable
            headers={
              <>
                <TableHeadCell>Поставщик</TableHeadCell>
                <TableHeadCell>Статус / Тип</TableHeadCell>
                <TableHeadCell>Реквизиты / контакты</TableHeadCell>
                <TableHeadCell align="right">Поступлений</TableHeadCell>
                <TableHeadCell align="right">Сумма</TableHeadCell>
                <TableHeadCell align="right">Последнее поступление</TableHeadCell>
              </>
            }
          >
            {loading ? (
              <TableEmptyRow colSpan={6}>Загрузка поставщиков...</TableEmptyRow>
            ) : !listData || listData.items.length === 0 ? (
              <TableEmptyRow colSpan={6}>
                По заданным фильтрам поставщики не найдены.
              </TableEmptyRow>
            ) : (
              listData.items.map((item) => {
                const contactLine = [
                  item.inn ? `ИНН ${item.inn}` : null,
                  item.phone,
                  item.email,
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <TableRow key={item.id} className="cursor-pointer">
                    <TableCell emphasis className="max-w-[260px] truncate">
                      <button
                        type="button"
                        onClick={() => openSupplier(item.id)}
                        className="text-left hover:underline truncate max-w-[240px] block cursor-pointer"
                        title={item.name}
                      >
                        {item.name}
                      </button>
                    </TableCell>
                    <TableCell>
                      {!item.isActive ? (
                        <StatusText tone="neutral">В архиве</StatusText>
                      ) : item.isGenericSourceSupplier ? (
                        <StatusText tone="warn">Обобщённый (CloudShop)</StatusText>
                      ) : (
                        <StatusText tone="ok">Активный</StatusText>
                      )}
                    </TableCell>
                    <TableCell tone="secondary" className="max-w-[220px] truncate">
                      {contactLine || 'Не заполнены'}
                    </TableCell>
                    <TableCell align="right" tabular>
                      {formatInt(item.receiptsCount)}
                      {item.returnsCount > 0 ? ` / возвр. ${formatInt(item.returnsCount)}` : ''}
                    </TableCell>
                    <TableCell align="right" emphasis tabular>
                      {listData.costVisible ? formatMoney(item.receiptsTotal) : '—'}
                    </TableCell>
                    <TableCell align="right" tone="muted" tabular>
                      {formatDate(item.lastReceiptAt)}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>
        </div>

        <div className="md:hidden divide-y divide-[var(--divider)]">
          {loading ? (
            <div className="py-6 text-[13px] text-[var(--text-muted)]">Загрузка поставщиков...</div>
          ) : !listData || listData.items.length === 0 ? (
            <div className="py-6 text-[13px] text-[var(--text-muted)]">
              По заданным фильтрам поставщики не найдены.
            </div>
          ) : (
            listData.items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openSupplier(item.id)}
                className="w-full text-left py-3 space-y-1.5 cursor-pointer"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                    {item.name}
                  </span>
                  <span className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                    {listData.costVisible ? formatMoney(item.receiptsTotal) : '—'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  {!item.isActive ? (
                    <StatusText tone="neutral">В архиве</StatusText>
                  ) : item.isGenericSourceSupplier ? (
                    <StatusText tone="warn">Обобщённый (CloudShop)</StatusText>
                  ) : (
                    <StatusText tone="ok">Активный</StatusText>
                  )}
                  <span className="text-[var(--text-muted)] tabular-nums">
                    Поступлений: {formatInt(item.receiptsCount)}
                    {item.lastReceiptAt ? ` · ${formatDate(item.lastReceiptAt)}` : ''}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        {listData && (
          <PaginationBar
            page={listData.pagination.page}
            totalPages={listData.pagination.totalPages}
            pageSize={listData.pagination.pageSize}
            total={listData.pagination.total}
            onPageChange={setPage}
            onPageSizeChange={(next) => {
              setPageSize(next);
              setPage(1);
            }}
          />
        )}
      </SurfaceCard>

      {showCreateModal && (
        <SupplierFormModal
          mode="create"
          onClose={() => setShowCreateModal(false)}
          onSaved={(created) => {
            setShowCreateModal(false);
            void loadSummary();
            openSupplier(created.id);
          }}
        />
      )}
    </div>
  );
}
