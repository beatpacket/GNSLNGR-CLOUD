import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  SUPPORTED_DOCUMENT_TYPES,
  type DocumentDetailResponse,
  type DocumentRegistryListItem,
  type DocumentScope,
  type DocumentSortBy,
  type DocumentsListResponse,
  type DocumentsSummaryResponse,
  type DocumentStatus,
  type DocumentType,
  type SortDirection,
} from '../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  PageHeader,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import { useAuth } from '../app/AuthContext.tsx';
import { apiClient, ApiClientError } from '../services/api.ts';

/* -------------------------------------------------------------------------- */
/* Formatting & Human-Readable Labels                                         */
/* -------------------------------------------------------------------------- */

const INT_FMT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const MONEY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const QTY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
});
const DATETIME_FMT = new Intl.DateTimeFormat('ru-RU', {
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

function formatInt(n: number): string {
  return INT_FMT.format(n);
}

function formatMoney(raw: string | null): string {
  if (raw === null || raw === '') return '—';
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return raw;
  return `${MONEY_FMT.format(num)} ₽`;
}

function formatQty(raw: string | null, unit?: string | null): string {
  if (raw === null || raw === '') return '—';
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return raw;
  const formatted = QTY_FMT.format(num);
  return unit ? `${formatted} ${unit}` : formatted;
}

function formatSignedQty(raw: string | null, unit?: string | null): string {
  if (raw === null || raw === '') return '—';
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return raw;
  const sign = num > 0 ? '+' : '';
  const formatted = `${sign}${QTY_FMT.format(num)}`;
  return unit ? `${formatted} ${unit}` : formatted;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return DATETIME_FMT.format(d);
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return DATE_FMT.format(d);
}

export function buildDocumentUrl(
  docType: string,
  docId: string,
  basePath = '/documents',
): string | null {
  if (!(SUPPORTED_DOCUMENT_TYPES as readonly string[]).includes(docType)) {
    return null;
  }
  const params = new URLSearchParams();
  params.set('type', docType);
  params.set('id', docId);
  return `${basePath}?${params.toString()}`;
}

function docTypeLabel(docType: DocumentType, subtype?: string | null): string {
  if (docType === 'sale') return 'Продажа';
  if (docType === 'purchase_order') return 'Заказ поставщику';
  if (docType === 'purchase_receipt') return 'Поступление';
  if (docType === 'stock_adjustment') return 'Корректировка';
  if (docType === 'stock_transfer') return 'Перемещение';
  if (docType === 'inventory_count') return 'Инвентаризация';
  if (docType === 'return') {
    if (subtype === 'supplier_return') return 'Возврат поставщику';
    if (subtype === 'customer_return') return 'Возврат от покупателя';
    return 'Возврат';
  }
  return docType;
}

function docTypePluralLabel(docType: DocumentType): string {
  switch (docType) {
    case 'sale':
      return 'Продажи';
    case 'purchase_order':
      return 'Заказы поставщикам';
    case 'purchase_receipt':
      return 'Поступления';
    case 'return':
      return 'Возвраты';
    case 'stock_adjustment':
      return 'Корректировки';
    case 'stock_transfer':
      return 'Перемещения';
    case 'inventory_count':
      return 'Инвентаризации';
  }
}

function statusInfo(status: DocumentStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'posted':
      return { label: 'Проведён', tone: 'ok' };
    case 'completed':
      return { label: 'Выполнен', tone: 'ok' };
    case 'open':
      return { label: 'Открыт', tone: 'neutral' };
    case 'partial':
      return { label: 'Частично принят', tone: 'warn' };
    case 'closed_short':
      return { label: 'Закрыт с недопоставкой', tone: 'warn' };
    case 'pending_review':
      return { label: 'На проверке', tone: 'warn' };
    case 'draft':
      return { label: 'Черновик', tone: 'neutral' };
    case 'cancelled':
      return { label: 'Отменён', tone: 'error' };
  }
}

function paymentMethodLabel(code: string | null): string {
  switch (code) {
    case 'cash':
      return 'Наличные';
    case 'card':
      return 'Банковская карта';
    case 'sbp':
      return 'СБП';
    case 'mixed':
      return 'Смешанная оплата';
    case 'unknown':
      return 'Не уточнён';
    default:
      return 'Не указан';
  }
}

function channelLabel(channel: 'retail_pos' | 'online_store' | null): string {
  if (channel === 'retail_pos') return 'Розничный магазин';
  if (channel === 'online_store') return 'Интернет-магазин';
  return '—';
}

function costCompletenessLabel(
  value: 'full' | 'partial' | 'missing' | null,
): { label: string; tone: 'ok' | 'warn' | 'neutral' } {
  switch (value) {
    case 'full':
      return { label: 'Полная', tone: 'ok' };
    case 'partial':
      return { label: 'Частичная', tone: 'warn' };
    case 'missing':
      return { label: 'Нет в источнике', tone: 'neutral' };
    default:
      return { label: '—', tone: 'neutral' };
  }
}

function adjustmentKindLabel(kind: string | null): string {
  switch (kind) {
    case 'write_off':
      return 'Списание';
    case 'surplus':
      return 'Оприходование излишков';
    case 'correction':
      return 'Корректировка остатка';
    case 'cloudshop_change':
      return 'Изменение остатка (CloudShop)';
    default:
      return 'Складская корректировка';
  }
}

function movementTypeLabel(type: string): string {
  switch (type) {
    case 'sale':
      return 'Продажа';
    case 'purchase_receipt':
      return 'Поступление';
    case 'customer_return':
      return 'Возврат от покупателя';
    case 'supplier_return':
      return 'Возврат поставщику';
    case 'write_off':
      return 'Списание';
    case 'adjustment':
      return 'Корректировка';
    case 'inventory_count_diff':
      return 'Инвентаризация';
    case 'transfer_in':
      return 'Перемещение (приход)';
    case 'transfer_out':
      return 'Перемещение (расход)';
    default:
      return type;
  }
}

function itemConditionLabel(cond: string | null): string {
  switch (cond) {
    case 'sellable':
      return 'Годен к продаже';
    case 'damaged':
      return 'Повреждён';
    case 'defective':
      return 'Брак';
    default:
      return 'Не указано';
  }
}

function restockDecisionLabel(dec: string | null): string {
  switch (dec) {
    case 'restock':
      return 'Возвращён на склад';
    case 'write_off':
      return 'Списан';
    case 'no_stock_effect':
      return 'Без влияния на склад';
    default:
      return '—';
  }
}

function sourceLabel(source: 'cloudshop' | 'erp'): string {
  return source === 'cloudshop' ? 'CloudShop (история)' : 'GUNSLINGER ERP';
}

function parseSelectedDocumentFromUrl(): { docType: DocumentType; docId: string } | null {
  const params = new URLSearchParams(window.location.search);
  const rawType = params.get('type') || '';
  const rawId = params.get('id') || '';
  if ((SUPPORTED_DOCUMENT_TYPES as readonly string[]).includes(rawType) && rawId.trim().length > 0) {
    return { docType: rawType as DocumentType, docId: rawId.trim() };
  }
  return null;
}

function parseDocumentListFiltersFromUrl(): {
  docType: DocumentType | 'all';
  productId: string;
  dateFrom: string;
  dateTo: string;
  warehouseId: string;
} {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawDocType = params.get('docType') || 'all';
    const docType: DocumentType | 'all' = (SUPPORTED_DOCUMENT_TYPES as readonly string[]).includes(
      rawDocType,
    )
      ? (rawDocType as DocumentType)
      : 'all';
    return {
      docType,
      productId: params.get('product')?.trim() || '',
      dateFrom: params.get('from')?.trim() || '',
      dateTo: params.get('to')?.trim() || '',
      warehouseId: params.get('warehouseId')?.trim() || '',
    };
  } catch {
    return { docType: 'all', productId: '', dateFrom: '', dateTo: '', warehouseId: '' };
  }
}

function scopeConfig(scope: DocumentScope): {
  title: string;
  description: string;
  basePath: string;
} {
  if (scope === 'sales') {
    return {
      title: 'Продажи',
      description: 'Розничные продажи и возвраты покупателей из базы ERP (только чтение).',
      basePath: '/sales',
    };
  }
  if (scope === 'purchases') {
    return {
      title: 'Закупки',
      description: 'Поступления товара от поставщиков и возвраты поставщикам (только чтение).',
      basePath: '/purchases',
    };
  }
  return {
    title: 'Документы',
    description:
      'Единый реестр хозяйственных операций: продажи, поступления, возвраты и складские корректировки (только чтение).',
    basePath: '/documents',
  };
}

/* -------------------------------------------------------------------------- */
/* Pagination Bar                                                             */
/* -------------------------------------------------------------------------- */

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
          ? 'Ничего не найдено'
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
            aria-label="Предыдущая страница"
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
            aria-label="Следующая страница"
          >
            <span className="hidden sm:inline">Вперёд</span>
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          </Button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Operation Detail Card                                                      */
/* -------------------------------------------------------------------------- */

function DocumentDetailView({
  docType,
  docId,
  backLabel,
  onBack,
  onNavigate,
  onOpenRelatedDocument,
}: {
  docType: DocumentType;
  docId: string;
  backLabel: string;
  onBack: () => void;
  onNavigate: (path: string) => void;
  onOpenRelatedDocument: (nextType: DocumentType, nextId: string) => void;
}) {
  const { hasPermission } = useAuth();
  const [detail, setDetail] = useState<DocumentDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getDocumentDetail(docType, docId);
      setDetail(data);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setError('У вашей роли недостаточно прав для просмотра этого типа документа.');
      } else if (err instanceof ApiClientError && err.status === 404) {
        setError('Документ не найден в базе данных.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить карточку документа');
      }
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [docType, docId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          {backLabel}
        </Button>
        <SurfaceCard>
          <div className="space-y-3 animate-pulse">
            <div className="h-5 w-64 rounded bg-[var(--bg-subtle)]" />
            <div className="h-4 w-48 rounded bg-[var(--bg-subtle)]" />
            <div className="h-24 w-full rounded bg-[var(--bg-subtle)]" />
          </div>
        </SurfaceCard>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          {backLabel}
        </Button>
        <SurfaceCard>
          <div className="space-y-3">
            <p className="text-[13px] text-[var(--status-error)]">
              {error || 'Документ не найден'}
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

  const st = statusInfo(detail.status);
  const typeTitle = docTypeLabel(detail.docType, detail.details.returnType);
  const isAdjustment = detail.docType === 'stock_adjustment';
  const isSale = detail.docType === 'sale';
  const isPurchase = detail.docType === 'purchase_receipt';
  const isReturn = detail.docType === 'return';

  const hasDiscount =
    detail.amounts.discountAmount !== null && Number.parseFloat(detail.amounts.discountAmount) > 0;
  const hasExtraCosts =
    detail.amounts.extraCostsAmount !== null &&
    Number.parseFloat(detail.amounts.extraCostsAmount) > 0;

  const totalQtySum = detail.items.reduce((acc, item) => {
    const val = Number.parseFloat(item.qty);
    return Number.isFinite(val) ? acc + val : acc;
  }, 0);

  return (
    <div className="space-y-6">
      {/* Top breadcrumb & actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          {backLabel}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Обновить
        </Button>
      </div>

      {/* Main Document Header */}
      <SurfaceCard>
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--text-muted)]">
              <span>{typeTitle}</span>
              <span aria-hidden="true">·</span>
              <StatusText tone={st.tone}>{st.label}</StatusText>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel(detail.source)}</span>
            </div>
            <h1 className="text-[18px] leading-6 font-medium text-[var(--text-primary)] break-all">
              № {detail.docNumber}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--text-secondary)]">
              <span className="tabular-nums">Дата операции: {formatDateTime(detail.docDate)}</span>
              {detail.warehouse && (
                <>
                  <span aria-hidden="true" className="text-[var(--text-muted)]">
                    ·
                  </span>
                  <span>Склад: {detail.warehouse.name}</span>
                </>
              )}
            </div>
          </div>

          {/* Primary Amount / Total Quantity Block */}
          <div className="md:text-right shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-[var(--divider)]">
            {!isAdjustment ? (
              <>
                <div className="text-[11px] text-[var(--text-muted)]">Итоговая сумма</div>
                <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
                  {formatMoney(detail.amounts.totalAmount)}
                </div>
                <div className="text-[12px] text-[var(--text-muted)] tabular-nums mt-0.5">
                  Позиций: {formatInt(detail.items.length)} · Единиц: {QTY_FMT.format(totalQtySum)}
                </div>
              </>
            ) : (
              <>
                <div className="text-[11px] text-[var(--text-muted)]">Итог изменения остатка</div>
                <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
                  {formatSignedQty(String(totalQtySum))}
                </div>
                <div className="text-[12px] text-[var(--text-muted)] tabular-nums mt-0.5">
                  Позиций: {formatInt(detail.items.length)}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Key Operation Parameters Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5 pt-4 border-t border-[var(--divider)]">
          {/* Counterparty */}
          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">
              {isPurchase || detail.details.returnType === 'supplier_return'
                ? 'Поставщик'
                : isAdjustment
                  ? 'Тип корректировки'
                  : 'Покупатель'}
            </div>
            {isAdjustment ? (
              <div className="text-[13px] font-medium text-[var(--text-primary)]">
                {adjustmentKindLabel(detail.details.adjustmentKind)}
              </div>
            ) : detail.counterparty ? (
              <div>
                {detail.counterparty.type === 'customer' && hasPermission('customers.read') ? (
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate(
                        `/customers?customer=${encodeURIComponent(detail.counterparty!.id)}`,
                      )
                    }
                    className="text-[13px] font-medium text-[var(--text-primary)] hover:underline inline-flex items-center gap-1 text-left cursor-pointer"
                  >
                    <span>{detail.counterparty.name}</span>
                    <ExternalLink
                      className="w-3 h-3 text-[var(--text-muted)] shrink-0"
                      strokeWidth={ICON_STROKE}
                    />
                  </button>
                ) : detail.counterparty.type === 'supplier' && hasPermission('purchases.read') ? (
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate(
                        `/suppliers?supplier=${encodeURIComponent(detail.counterparty!.id)}`,
                      )
                    }
                    className="text-[13px] font-medium text-[var(--text-primary)] hover:underline inline-flex items-center gap-1 text-left cursor-pointer"
                  >
                    <span>{detail.counterparty.name}</span>
                    <ExternalLink
                      className="w-3 h-3 text-[var(--text-muted)] shrink-0"
                      strokeWidth={ICON_STROKE}
                    />
                  </button>
                ) : (
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    {detail.counterparty.name}
                  </div>
                )}
                {(detail.counterparty.phone ||
                  detail.counterparty.email ||
                  detail.counterparty.inn) && (
                  <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
                    {[
                      detail.counterparty.phone,
                      detail.counterparty.email,
                      detail.counterparty.inn ? `ИНН ${detail.counterparty.inn}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
              </div>
            ) : (
              <div className="text-[13px] text-[var(--text-secondary)]">
                {isSale || detail.details.returnType === 'customer_return'
                  ? 'Розничный покупатель (без карточки)'
                  : 'Не указан'}
              </div>
            )}
          </div>

          {/* Payment / Financial / Reason */}
          {isSale && (
            <div className="space-y-0.5">
              <div className="text-[11px] text-[var(--text-muted)]">Оплата и канал</div>
              <div className="text-[13px] font-medium text-[var(--text-primary)]">
                {paymentMethodLabel(detail.details.paymentMethodSummary)}
              </div>
              <div className="text-[12px] text-[var(--text-muted)]">
                {channelLabel(detail.details.channel)}
                {hasDiscount ? ` · Скидка ${formatMoney(detail.amounts.discountAmount)}` : ''}
              </div>
            </div>
          )}

          {isPurchase && (
            <div className="space-y-0.5">
              <div className="text-[11px] text-[var(--text-muted)]">Сумма и условия</div>
              <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
                Товары: {formatMoney(detail.amounts.subtotalAmount)}
              </div>
              <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
                {hasDiscount ? `Скидка: ${formatMoney(detail.amounts.discountAmount)}` : 'Без скидки'}
                {hasExtraCosts
                  ? ` · Доп. расходы: ${formatMoney(detail.amounts.extraCostsAmount)}`
                  : ''}
              </div>
            </div>
          )}

          {isReturn && (
            <div className="space-y-0.5">
              <div className="text-[11px] text-[var(--text-muted)]">Связанный документ</div>
              {detail.details.linkedDocument ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenRelatedDocument(
                      detail.details.linkedDocument!.docType,
                      detail.details.linkedDocument!.docId,
                    )
                  }
                  className="text-[13px] font-medium text-[var(--text-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  {docTypeLabel(detail.details.linkedDocument.docType)}{' '}
                  {detail.details.linkedDocument.docNumber
                    ? `№ ${detail.details.linkedDocument.docNumber}`
                    : 'Открыть'}
                  <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                </button>
              ) : (
                <div className="text-[13px] text-[var(--text-secondary)]">Не указан в источнике</div>
              )}
              {detail.details.reasonNote && (
                <div className="text-[12px] text-[var(--text-muted)]">
                  Причина: {detail.details.reasonNote}
                </div>
              )}
            </div>
          )}

          {isAdjustment && (
            <div className="space-y-0.5">
              <div className="text-[11px] text-[var(--text-muted)]">Комментарий / причина</div>
              <div className="text-[13px] text-[var(--text-primary)]">
                {detail.details.note || 'Не указана'}
              </div>
            </div>
          )}

          {/* Cost & Margin (only for sale when costVisible) */}
          {isSale && detail.costVisible && (
            <div className="space-y-0.5">
              <div className="text-[11px] text-[var(--text-muted)]">Себестоимость и маржа</div>
              <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
                {detail.amounts.totalCost !== null
                  ? formatMoney(detail.amounts.totalCost)
                  : 'Нет данных'}
                {detail.amounts.grossMargin !== null && (
                  <span className="text-[var(--status-ok)] font-normal">
                    {' '}
                    · маржа {formatMoney(detail.amounts.grossMargin)}
                  </span>
                )}
              </div>
              <div className="text-[12px] text-[var(--text-muted)]">
                Полнота: {costCompletenessLabel(detail.details.costCompleteness).label}
              </div>
            </div>
          )}

          {/* Posting date */}
          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Проведение</div>
            <div className="text-[13px] text-[var(--text-primary)] tabular-nums">
              {detail.postedAt ? formatDateTime(detail.postedAt) : formatDateTime(detail.docDate)}
            </div>
            {detail.details.note && !isAdjustment && (
              <div className="text-[12px] text-[var(--text-muted)] truncate" title={detail.details.note}>
                {detail.details.note}
              </div>
            )}
          </div>
        </div>
      </SurfaceCard>

      {/* Honest Data Limitations */}
      {detail.limitations.length > 0 && (
        <SurfaceCard padding="sm" className="bg-[var(--bg-subtle)]">
          <div className="space-y-1">
            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
              Особенности данных источника
            </div>
            <ul className="space-y-0.5 text-[12px] text-[var(--text-muted)]">
              {detail.limitations.map((note, idx) => (
                <li key={idx}>• {note}</li>
              ))}
            </ul>
          </div>
        </SurfaceCard>
      )}

      {/* Line Items */}
      <div className="space-y-3">
        <SectionTitle
          title="Состав операции"
          meta={`${formatInt(detail.items.length)} поз.`}
        />

        {detail.items.length === 0 ? (
          <SurfaceCard padding="sm">
            <p className="text-[13px] text-[var(--text-muted)]">
              В этом документе нет товарных строк.
            </p>
          </SurfaceCard>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Товар</TableHeadCell>
                    <TableHeadCell align="right">Количество</TableHeadCell>
                    {!isAdjustment && <TableHeadCell align="right">Цена</TableHeadCell>}
                    {isSale && <TableHeadCell align="right">Скидка</TableHeadCell>}
                    {!isAdjustment && <TableHeadCell align="right">Сумма</TableHeadCell>}
                    {detail.costVisible && !isPurchase && (
                      <TableHeadCell align="right">Себестоимость</TableHeadCell>
                    )}
                    {isReturn && <TableHeadCell>Состояние / решение</TableHeadCell>}
                    {isAdjustment && <TableHeadCell>Примечание</TableHeadCell>}
                  </>
                }
              >
                {detail.items.map((item) => {
                  const unit = item.unit || 'шт';
                  return (
                    <TableRow key={item.id}>
                      <td className="py-2 pr-4 max-w-[380px]">
                        {item.productId ? (
                          <button
                            type="button"
                            onClick={() =>
                              onNavigate(`/products?product=${encodeURIComponent(item.productId!)}`)
                            }
                            className="text-left group cursor-pointer"
                          >
                            <div className="text-[13px] font-medium text-[var(--text-primary)] group-hover:underline whitespace-normal">
                              {item.productName}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              {[
                                item.sku ? `арт. ${item.sku}` : null,
                                item.externalCode ? `код ${item.externalCode}` : null,
                                item.supplierSku ? `арт. пост. ${item.supplierSku}` : null,
                                item.productIsActive === false ? 'Архивный товар' : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || 'Перейти к карточке товара'}
                            </div>
                          </button>
                        ) : (
                          <div>
                            <div className="text-[13px] font-medium text-[var(--text-primary)] whitespace-normal">
                              {item.productName}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              Товар без ссылки на каталог
                            </div>
                          </div>
                        )}
                      </td>
                      <TableCell align="right" tabular emphasis>
                        {isAdjustment ? (
                          <span
                            className={
                              Number.parseFloat(item.qty) > 0
                                ? 'text-[var(--status-ok)]'
                                : 'text-[var(--text-primary)]'
                            }
                          >
                            {formatSignedQty(item.qty, unit)}
                          </span>
                        ) : (
                          formatQty(item.qty, unit)
                        )}
                      </TableCell>
                      {!isAdjustment && (
                        <TableCell align="right" tone="secondary" tabular>
                          {formatMoney(item.unitPrice)}
                        </TableCell>
                      )}
                      {isSale && (
                        <TableCell align="right" tone="muted" tabular>
                          {item.discountAmount && Number.parseFloat(item.discountAmount) > 0
                            ? formatMoney(item.discountAmount)
                            : '—'}
                        </TableCell>
                      )}
                      {!isAdjustment && (
                        <TableCell align="right" tabular emphasis>
                          {formatMoney(item.lineTotal)}
                        </TableCell>
                      )}
                      {detail.costVisible && !isPurchase && (
                        <TableCell align="right" tone="muted" tabular>
                          {item.unitCost !== null ? formatMoney(item.unitCost) : '—'}
                        </TableCell>
                      )}
                      {isReturn && (
                        <TableCell tone="secondary">
                          {itemConditionLabel(item.itemCondition)} ·{' '}
                          {restockDecisionLabel(item.restockDecision)}
                        </TableCell>
                      )}
                      {isAdjustment && (
                        <TableCell tone="muted" className="whitespace-normal max-w-[220px]">
                          {item.note || '—'}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </DataTable>
            </div>

            {/* Mobile Stacked List */}
            <div className="md:hidden divide-y divide-[var(--divider)] border-t border-b border-[var(--divider)]">
              {detail.items.map((item) => {
                const unit = item.unit || 'шт';
                return (
                  <div key={item.id} className="py-3 space-y-1.5">
                    <div className="flex items-start justify-between gap-3">
                      {item.productId ? (
                        <button
                          type="button"
                          onClick={() =>
                            onNavigate(`/products?product=${encodeURIComponent(item.productId!)}`)
                          }
                          className="text-left text-[13px] font-medium text-[var(--text-primary)] hover:underline cursor-pointer"
                        >
                          {item.productName}
                        </button>
                      ) : (
                        <div className="text-[13px] font-medium text-[var(--text-primary)]">
                          {item.productName}
                        </div>
                      )}
                      <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                        {isAdjustment
                          ? formatSignedQty(item.qty, unit)
                          : formatMoney(item.lineTotal)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[var(--text-muted)] tabular-nums">
                      {!isAdjustment && (
                        <span>
                          {formatQty(item.qty, unit)} × {formatMoney(item.unitPrice)}
                        </span>
                      )}
                      {item.externalCode && <span>· код {item.externalCode}</span>}
                      {detail.costVisible && !isPurchase && item.unitCost !== null && (
                        <span>· себ. {formatMoney(item.unitCost)}</span>
                      )}
                      {isReturn && (
                        <span>· {restockDecisionLabel(item.restockDecision)}</span>
                      )}
                      {item.productIsActive === false && <span>· Архив</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Linked Stock Movements */}
      {detail.movementsVisible && (
        <div className="space-y-3">
          <SectionTitle
            title="Складские движения по документу"
            meta={`${formatInt(detail.movements.length)} записей`}
          />

          {detail.movements.length === 0 ? (
            <SurfaceCard padding="sm">
              <p className="text-[13px] text-[var(--text-muted)]">
                Складские движения по этому документу не сформированы.
              </p>
            </SurfaceCard>
          ) : (
            <>
              <div className="hidden md:block">
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Дата</TableHeadCell>
                      <TableHeadCell>Товар</TableHeadCell>
                      <TableHeadCell>Операция</TableHeadCell>
                      <TableHeadCell align="right">Изменение</TableHeadCell>
                      <TableHeadCell align="right">Остаток (до → после)</TableHeadCell>
                      <TableHeadCell align="right">Складская карточка</TableHeadCell>
                    </>
                  }
                >
                  {detail.movements.map((mov) => (
                    <TableRow key={mov.id}>
                      <TableCell tone="secondary" tabular>
                        {formatDateTime(mov.occurredAt)}
                      </TableCell>
                      <td className="py-2 pr-4 max-w-[300px]">
                        <button
                          type="button"
                          onClick={() =>
                            onNavigate(`/products?product=${encodeURIComponent(mov.productId)}`)
                          }
                          className="text-left text-[13px] text-[var(--text-primary)] hover:underline whitespace-normal cursor-pointer"
                        >
                          {mov.productName}
                        </button>
                      </td>
                      <TableCell tone="secondary">
                        {movementTypeLabel(mov.movementType)}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        <span
                          className={
                            mov.direction === 'in'
                              ? 'text-[var(--status-ok)]'
                              : 'text-[var(--text-primary)]'
                          }
                        >
                          {formatSignedQty(mov.qtyDelta, mov.productUnit)}
                        </span>
                      </TableCell>
                      <TableCell align="right" tone="muted" tabular>
                        {mov.externalQtyBefore !== null || mov.externalQtyAfter !== null
                          ? `${formatQty(mov.externalQtyBefore)} → ${formatQty(mov.externalQtyAfter)}`
                          : '—'}
                      </TableCell>
                      <TableCell align="right">
                        {mov.balanceId ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              onNavigate(
                                `/inventory?balance=${encodeURIComponent(mov.balanceId!)}`,
                              )
                            }
                          >
                            Остаток
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              onNavigate(
                                `/inventory?tab=movements&product=${encodeURIComponent(mov.productId)}`,
                              )
                            }
                          >
                            Движения
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </div>

              <div className="md:hidden divide-y divide-[var(--divider)] border-t border-b border-[var(--divider)]">
                {detail.movements.map((mov) => (
                  <div key={mov.id} className="py-3 space-y-1.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="text-[13px] font-medium text-[var(--text-primary)]">
                        {mov.productName}
                      </div>
                      <span
                        className={`text-[13px] font-medium tabular-nums shrink-0 ${
                          mov.direction === 'in'
                            ? 'text-[var(--status-ok)]'
                            : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {formatSignedQty(mov.qtyDelta, mov.productUnit)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        {movementTypeLabel(mov.movementType)} · {formatDateTime(mov.occurredAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate(
                            mov.balanceId
                              ? `/inventory?balance=${encodeURIComponent(mov.balanceId)}`
                              : `/inventory?tab=movements&product=${encodeURIComponent(mov.productId)}`,
                          )
                        }
                        className="text-[var(--text-primary)] hover:underline cursor-pointer"
                      >
                        {mov.balanceId ? 'Открыть остаток →' : 'К движениям →'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Linked Discrepancies (only if any) */}
      {detail.movementsVisible && detail.discrepancies.length > 0 && (
        <div className="space-y-3">
          <SectionTitle
            title="Связанные расхождения сверки"
            meta={`${formatInt(detail.discrepancies.length)} записей`}
          />
          <SurfaceCard padding="sm">
            <div className="divide-y divide-[var(--divider)]">
              {detail.discrepancies.map((disc) => (
                <div
                  key={disc.id}
                  className="py-2.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
                      <AlertTriangle
                        className="w-3.5 h-3.5 text-[var(--status-warn)] shrink-0"
                        strokeWidth={ICON_STROKE}
                      />
                      <span className="truncate">{disc.productName}</span>
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
                      Ожидалось {formatQty(disc.expectedQty)} · Факт {formatQty(disc.actualQty)} ·
                      Отклонение {formatSignedQty(disc.deficitQty)}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      onNavigate(
                        disc.balanceId
                          ? `/inventory?balance=${encodeURIComponent(disc.balanceId)}`
                          : `/inventory?tab=discrepancies&product=${encodeURIComponent(disc.productId)}`,
                      )
                    }
                  >
                    Открыть на складе
                  </Button>
                </div>
              ))}
            </div>
          </SurfaceCard>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main Documents Registry Page                                               */
/* -------------------------------------------------------------------------- */

export function DocumentsPage({
  scope = 'all',
  onNavigate,
}: {
  scope?: DocumentScope;
  onNavigate: (path: string) => void;
}) {
  const config = useMemo(() => scopeConfig(scope), [scope]);

  const [selectedDoc, setSelectedDoc] = useState<{
    docType: DocumentType;
    docId: string;
  } | null>(() => parseSelectedDocumentFromUrl());

  // Summary & list state
  const [summary, setSummary] = useState<DocumentsSummaryResponse | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);

  const [listData, setListData] = useState<DocumentsListResponse | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const initialFilters = useMemo(() => parseDocumentListFiltersFromUrl(), []);

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [docType, setDocType] = useState<DocumentType | 'all'>(initialFilters.docType);
  const [status, setStatus] = useState<DocumentStatus | 'all'>('all');
  const [warehouseId, setWarehouseId] = useState(initialFilters.warehouseId);
  const [productId, setProductId] = useState(initialFilters.productId);
  const [dateFrom, setDateFrom] = useState(initialFilters.dateFrom);
  const [dateTo, setDateTo] = useState(initialFilters.dateTo);
  const [sortBy, setSortBy] = useState<DocumentSortBy>('doc_date');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Sync filters when switching between /documents, /sales, /purchases
  useEffect(() => {
    const next = parseDocumentListFiltersFromUrl();
    setDocType(next.docType);
    setStatus('all');
    setWarehouseId(next.warehouseId);
    setProductId(next.productId);
    setDateFrom(next.dateFrom);
    setDateTo(next.dateTo);
    setPage(1);
    setSelectedDoc(parseSelectedDocumentFromUrl());
  }, [scope]);

  // Listen to browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      const next = parseDocumentListFiltersFromUrl();
      setSelectedDoc(parseSelectedDocumentFromUrl());
      setDocType(next.docType);
      setWarehouseId(next.warehouseId);
      setProductId(next.productId);
      setDateFrom(next.dateFrom);
      setDateTo(next.dateTo);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Debounce search input
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 260);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const dateRangeInvalid = Boolean(dateFrom && dateTo && dateFrom > dateTo);

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    try {
      const data = await apiClient.getDocumentsSummary(scope);
      setSummary(data);
    } catch {
      setSummary(null);
    } finally {
      setSummaryLoading(false);
    }
  }, [scope]);

  const loadList = useCallback(async () => {
    if (dateRangeInvalid) return;
    setListLoading(true);
    setListError(null);
    try {
      const data = await apiClient.getDocuments({
        scope,
        q: debouncedQuery || undefined,
        docType,
        status,
        warehouseId: warehouseId || undefined,
        productId: productId || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      setListData(data);
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Не удалось загрузить реестр документов');
      setListData(null);
    } finally {
      setListLoading(false);
    }
  }, [
    scope,
    debouncedQuery,
    docType,
    status,
    warehouseId,
    productId,
    dateFrom,
    dateTo,
    dateRangeInvalid,
    sortBy,
    sortDir,
    page,
    pageSize,
  ]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    if (!selectedDoc) {
      void loadList();
    }
  }, [selectedDoc, loadList]);

  const openDocument = useCallback(
    (nextType: DocumentType, nextId: string) => {
      const url = buildDocumentUrl(nextType, nextId, config.basePath);
      if (url) {
        window.history.pushState({}, '', url);
      }
      setSelectedDoc({ docType: nextType, docId: nextId });
    },
    [config.basePath],
  );

  const closeDocument = useCallback(() => {
    window.history.pushState({}, '', config.basePath);
    setSelectedDoc(null);
  }, [config.basePath]);

  const resetFilters = useCallback(() => {
    setSearchInput('');
    setDebouncedQuery('');
    setDocType('all');
    setStatus('all');
    setWarehouseId('');
    setProductId('');
    setDateFrom('');
    setDateTo('');
    setSortBy('doc_date');
    setSortDir('desc');
    setPage(1);
    window.history.replaceState({}, '', config.basePath);
  }, [config.basePath]);

  const hasActiveFilters = Boolean(
    debouncedQuery ||
      docType !== 'all' ||
      status !== 'all' ||
      warehouseId ||
      productId ||
      dateFrom ||
      dateTo,
  );

  // Render Operation Detail Card when ?type=...&id=... is active
  if (selectedDoc) {
    return (
      <DocumentDetailView
        docType={selectedDoc.docType}
        docId={selectedDoc.docId}
        backLabel={`К списку: ${config.title}`}
        onBack={closeDocument}
        onNavigate={onNavigate}
        onOpenRelatedDocument={openDocument}
      />
    );
  }

  const allowedTypes = summary?.allowedDocTypes ?? listData?.allowedDocTypes ?? [];
  const summaryMap = new Map(summary?.byType.map((entry) => [entry.docType, entry]) ?? []);

  return (
    <div className="space-y-6">
      <PageHeader
        title={config.title}
        meta={summary ? `${formatInt(summary.totalCount)} док.` : undefined}
        description={config.description}
        action={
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
        }
      />

      {/* Summary Strip by Document Type (acts as quick type selector) */}
      {!summaryLoading && summary && summary.byType.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {summary.byType.map((entry) => {
            const active = docType === entry.docType;
            return (
              <button
                key={entry.docType}
                type="button"
                onClick={() => {
                  setDocType((prev) => (prev === entry.docType ? 'all' : entry.docType));
                  setPage(1);
                }}
                className={`text-left rounded-[var(--radius-md)] p-3.5 transition-colors duration-100 cursor-pointer ${
                  active
                    ? 'bg-[var(--accent-blue-bg)]'
                    : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                <div className={`text-[12px] font-medium ${active ? 'text-[var(--accent-blue-text)]' : 'text-[var(--text-secondary)]'}`}>
                  {docTypePluralLabel(entry.docType)}
                </div>
                <div className="text-[20px] leading-7 font-semibold text-[var(--text-primary)] tabular-nums mt-0.5">
                  {formatInt(entry.count)}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums mt-1 truncate">
                  {entry.totalAmount !== null
                    ? formatMoney(entry.totalAmount)
                    : 'Количественный учёт'}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Filters Toolbar */}
      <div className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="md:col-span-4 relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
              strokeWidth={ICON_STROKE}
              aria-hidden="true"
            />
            <FieldInput
              type="search"
              placeholder="Поиск по номеру документа или контрагенту..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="pl-8"
              aria-label="Поиск по номеру документа или контрагенту"
            />
          </div>

          {allowedTypes.length > 1 && (
            <div className="md:col-span-2">
              <FieldSelect
                aria-label="Тип документа"
                value={docType}
                onChange={(e) => {
                  setDocType(e.target.value as DocumentType | 'all');
                  setPage(1);
                }}
              >
                <option value="all">Все типы ({formatInt(summary?.totalCount ?? 0)})</option>
                {allowedTypes.map((t) => {
                  const cnt = summaryMap.get(t)?.count;
                  return (
                    <option key={t} value={t}>
                      {docTypePluralLabel(t)}
                      {cnt !== undefined ? ` (${formatInt(cnt)})` : ''}
                    </option>
                  );
                })}
              </FieldSelect>
            </div>
          )}

          <div className="md:col-span-2">
            <FieldSelect
              aria-label="Статус документа"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as DocumentStatus | 'all');
                setPage(1);
              }}
            >
              <option value="all">Все статусы</option>
              <option value="posted">Проведён</option>
              <option value="pending_review">На проверке</option>
              <option value="draft">Черновик</option>
              <option value="cancelled">Отменён</option>
            </FieldSelect>
          </div>

          <div className="grid grid-cols-2 gap-2 md:col-span-4">
            <FieldInput
              type="date"
              aria-label="Дата с"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
            />
            <FieldInput
              type="date"
              aria-label="Дата по"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>

        {/* Secondary sort & warehouse row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {summary && summary.warehouses.length > 1 && (
              <div className="w-48">
                <FieldSelect
                  size="sm"
                  aria-label="Склад"
                  value={warehouseId}
                  onChange={(e) => {
                    setWarehouseId(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Все склады</option>
                  {summary.warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </FieldSelect>
              </div>
            )}

            <div className="w-44">
              <FieldSelect
                size="sm"
                aria-label="Сортировка"
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as DocumentSortBy);
                  setPage(1);
                }}
              >
                <option value="doc_date">По дате</option>
                <option value="total_amount">По сумме</option>
                <option value="doc_number">По номеру</option>
              </FieldSelect>
            </div>

            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
                setPage(1);
              }}
            >
              {sortDir === 'desc' ? (
                <>
                  <ArrowDown className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Сначала новые
                </>
              ) : (
                <>
                  <ArrowUp className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Сначала ранние
                </>
              )}
            </Button>

            {hasActiveFilters && (
              <Button size="sm" variant="ghost" onClick={resetFilters}>
                <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Сбросить
              </Button>
            )}
          </div>

          {listData && (
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              Найдено: {formatInt(listData.pagination.total)}
            </div>
          )}
        </div>

        {productId && (
          <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] text-[12px]">
            <span className="text-[var(--text-secondary)]">
              Фильтр по позиции товара (ID: <span className="font-mono">{productId.slice(0, 8)}</span>)
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setProductId('');
                setPage(1);
              }}
            >
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Сбросить товар
            </Button>
          </div>
        )}

        {dateRangeInvalid && (
          <p className="text-[12px] text-[var(--status-error)]">
            Дата начала периода не может быть позже даты окончания.
          </p>
        )}
      </div>

      {/* Error State */}
      {listError && (
        <SurfaceCard padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[13px] text-[var(--status-error)]">{listError}</span>
            <Button size="sm" variant="secondary" onClick={() => void loadList()}>
              Повторить
            </Button>
          </div>
        </SurfaceCard>
      )}

      {/* Documents List — Desktop Table + Mobile Cards */}
      {!listError && (
        <div className="space-y-3">
          {/* Desktop Table */}
          <div className="hidden md:block">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Дата</TableHeadCell>
                  <TableHeadCell>Операция и номер</TableHeadCell>
                  <TableHeadCell>Контрагент / Склад</TableHeadCell>
                  <TableHeadCell align="right">Позиций</TableHeadCell>
                  <TableHeadCell align="right">Сумма</TableHeadCell>
                  <TableHeadCell align="right">Статус</TableHeadCell>
                </>
              }
            >
              {listLoading ? (
                Array.from({ length: 8 }).map((_, idx) => (
                  <tr key={idx} className="h-[44px]">
                    <td colSpan={6} className="py-2">
                      <div className="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : !listData || listData.items.length === 0 ? (
                <TableEmptyRow colSpan={6}>
                  По заданным параметрам документы не найдены.
                </TableEmptyRow>
              ) : (
                listData.items.map((doc: DocumentRegistryListItem) => {
                  const st = statusInfo(doc.status);
                  const label = docTypeLabel(doc.docType, doc.subtype);
                  return (
                    <TableRow
                      key={`${doc.docType}:${doc.docId}`}
                      className="cursor-pointer"
                    >
                      <TableCell tone="secondary" tabular>
                        <button
                          type="button"
                          onClick={() => openDocument(doc.docType, doc.docId)}
                          className="text-left w-full cursor-pointer"
                        >
                          {formatDateTime(doc.docDate)}
                        </button>
                      </TableCell>
                      <td className="py-2 pr-4">
                        <button
                          type="button"
                          onClick={() => openDocument(doc.docType, doc.docId)}
                          className="text-left group cursor-pointer"
                        >
                          <div className="text-[13px] font-medium text-[var(--text-primary)] group-hover:underline">
                            {label}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            № {doc.docNumber}
                            {doc.paymentMethodSummary
                              ? ` · ${paymentMethodLabel(doc.paymentMethodSummary)}`
                              : ''}
                          </div>
                        </button>
                      </td>
                      <td className="py-2 pr-4 max-w-[260px]">
                        <button
                          type="button"
                          onClick={() => openDocument(doc.docType, doc.docId)}
                          className="text-left w-full cursor-pointer"
                        >
                          <div className="text-[13px] text-[var(--text-primary)] truncate">
                            {doc.counterpartyName ||
                              (doc.docType === 'sale'
                                ? 'Розничный покупатель'
                                : doc.warehouseName || '—')}
                          </div>
                          {doc.warehouseName && (
                            <div className="text-[11px] text-[var(--text-muted)] truncate">
                              {doc.warehouseName}
                            </div>
                          )}
                        </button>
                      </td>
                      <TableCell align="right" tone="secondary" tabular>
                        {formatInt(doc.itemsCount)}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        {doc.totalAmount !== null ? (
                          formatMoney(doc.totalAmount)
                        ) : (
                          <span className="text-[var(--text-muted)] font-normal">—</span>
                        )}
                      </TableCell>
                      <TableCell align="right">
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </div>

          {/* Mobile Stacked Cards (zero horizontal overflow, all key fields visible immediately) */}
          <div className="md:hidden divide-y divide-[var(--divider)] border-t border-b border-[var(--divider)]">
            {listLoading ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="py-3 space-y-2 animate-pulse">
                  <div className="h-4 w-3/4 rounded bg-[var(--bg-subtle)]" />
                  <div className="h-3 w-1/2 rounded bg-[var(--bg-subtle)]" />
                </div>
              ))
            ) : !listData || listData.items.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-[var(--text-muted)]">
                По заданным параметрам документы не найдены.
              </div>
            ) : (
              listData.items.map((doc) => {
                const st = statusInfo(doc.status);
                const label = docTypeLabel(doc.docType, doc.subtype);
                return (
                  <button
                    key={`${doc.docType}:${doc.docId}`}
                    type="button"
                    onClick={() => openDocument(doc.docType, doc.docId)}
                    className="w-full text-left py-3 px-1 hover:bg-[var(--bg-subtle)] transition-colors duration-100 cursor-pointer space-y-1"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                        {label}
                      </div>
                      <div className="text-[14px] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                        {doc.totalAmount !== null ? formatMoney(doc.totalAmount) : 'Без суммы'}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
                      <span className="truncate">
                        {doc.counterpartyName ||
                          (doc.docType === 'sale'
                            ? 'Розничный покупатель'
                            : doc.warehouseName || '—')}
                      </span>
                      <span className="tabular-nums text-[var(--text-muted)] shrink-0">
                        {formatDate(doc.docDate)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                      <span className="truncate max-w-[190px]">№ {doc.docNumber}</span>
                      <span>·</span>
                      <span>{formatInt(doc.itemsCount)} поз.</span>
                      {doc.paymentMethodSummary && (
                        <>
                          <span>·</span>
                          <span>{paymentMethodLabel(doc.paymentMethodSummary)}</span>
                        </>
                      )}
                      <span>·</span>
                      <span
                        className={
                          st.tone === 'ok'
                            ? 'text-[var(--status-ok)]'
                            : st.tone === 'warn'
                              ? 'text-[var(--status-warn)]'
                              : st.tone === 'error'
                                ? 'text-[var(--status-error)]'
                                : ''
                        }
                      >
                        {st.label}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {listData && (
            <PaginationBar
              page={listData.pagination.page}
              totalPages={listData.pagination.totalPages}
              pageSize={pageSize}
              total={listData.pagination.total}
              onPageChange={(next) => setPage(next)}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
