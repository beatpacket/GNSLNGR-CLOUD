import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  PackageMinus,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  WAREHOUSE_DOC_TYPES,
  type WarehouseDocType,
  type WarehouseDocumentDetailDto,
  type WarehouseOperationKind,
  type WarehouseRecordDto,
  type WarehouseSupplierOptionDto,
} from '../../../shared/index.ts';
import type {
  InventoryBalanceDetailResponse,
  InventoryBalanceListItem,
  InventoryBalanceSortBy,
  InventoryBalancesListResponse,
  InventoryDiscrepanciesListResponse,
  InventoryDiscrepancyItem,
  InventoryDiscrepancySeverity,
  InventoryDiscrepancySortBy,
  InventoryDiscrepancyStatus,
  InventoryDiscrepancyStream,
  InventoryMovementItem,
  InventoryMovementSortBy,
  InventoryMovementsListResponse,
  InventoryStockStateFilter,
  InventorySummaryResponse,
  MovementDirectionFilter,
  SortDirection,
  StockMovementType,
} from '../../../shared/types.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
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
import { apiClient } from '../services/api.ts';
import { buildDocumentUrl } from './DocumentsPage.tsx';
import { StoreWriteOffModal } from '../components/inventory/StoreWriteOffModal.tsx';
import { DiscrepancyReviewModal } from './inventory/DiscrepancyReviewModal.tsx';
import { WarehouseDocumentDetailView } from './inventory/WarehouseDocumentDetailView.tsx';
import { WarehouseDocumentEditorModal } from './inventory/WarehouseDocumentEditorModal.tsx';
import { WarehouseDocumentsTab } from './inventory/WarehouseDocumentsTab.tsx';
import { PurchaseReceiptFormModal } from './purchases/PurchaseReceiptFormModal.tsx';

type InventoryTab = 'balances' | 'documents' | 'movements' | 'discrepancies';

const INT_FORMATTER = new Intl.NumberFormat('ru-RU');
const STORE_TZ = 'Europe/Samara';

function formatInt(value: number): string {
  return INT_FORMATTER.format(value);
}

function formatQty(value: string | null | undefined, unitSuffix = ''): string {
  if (value === null || value === undefined || value.trim() === '') return 'н/д';
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracRaw = ''] = unsigned.split('.');
  const fracClean = fracRaw.replace(/0+$/, '');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const sign = negative ? '−' : '';
  const body = fracClean ? `${sign}${formattedInt},${fracClean}` : `${sign}${formattedInt}`;
  return unitSuffix ? `${body} ${unitSuffix}` : body;
}

function formatSignedQty(value: string | null | undefined, unitSuffix = ''): string {
  if (value === null || value === undefined || value.trim() === '') return 'н/д';
  const trimmed = value.trim();
  if (trimmed === '0' || trimmed === '0.000' || trimmed === '0.00') {
    return unitSuffix ? `0 ${unitSuffix}` : '0';
  }
  const formatted = formatQty(trimmed, unitSuffix);
  return trimmed.startsWith('-') ? formatted : `+${formatted}`;
}

function formatMoney(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === '') return 'н/д';
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracRaw = ''] = unsigned.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const fracTwo = (fracRaw + '00').slice(0, 2);
  const sign = negative ? '−' : '';
  return fracTwo === '00' ? `${sign}${formattedInt} ₽` : `${sign}${formattedInt},${fracTwo} ₽`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'н/д';
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      timeZone: STORE_TZ,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatUnit(unit: string): string {
  const normalized = unit.trim().toLowerCase();
  if (normalized === 'pcs' || normalized === 'шт' || normalized === 'шт.') return 'шт.';
  if (normalized === 'kg' || normalized === 'кг') return 'кг';
  if (normalized === 'l' || normalized === 'л') return 'л';
  if (normalized === 'm' || normalized === 'м') return 'м';
  return unit;
}

function isNonZeroDecimal(value: string | null | undefined): boolean {
  if (!value) return false;
  const num = Number(value);
  return Number.isFinite(num) && Math.abs(num) > 0;
}

function isNegativeDecimal(value: string | null | undefined): boolean {
  if (!value) return false;
  const num = Number(value);
  return Number.isFinite(num) && num < 0;
}

function movementTypeLabel(type: string): string {
  switch (type) {
    case 'purchase_receipt':
      return 'Поступление';
    case 'sale':
      return 'Продажа';
    case 'customer_return':
      return 'Возврат покупателя';
    case 'supplier_return':
      return 'Возврат поставщику';
    case 'write_off':
      return 'Списание';
    case 'adjustment':
      return 'Оприходование / корр.';
    case 'inventory_count_diff':
      return 'Инвентаризация';
    case 'transfer_out':
      return 'Перемещение (расход)';
    case 'transfer_in':
      return 'Перемещение (приход)';
    default:
      return type;
  }
}

function documentTypeLabel(type: string): string {
  switch (type) {
    case 'sale':
      return 'Продажа';
    case 'purchase_receipt':
      return 'Поступление';
    case 'return':
      return 'Возврат';
    case 'stock_adjustment':
      return 'Корректировка';
    case 'inventory_count':
      return 'Инвентаризация';
    case 'stock_transfer':
      return 'Перемещение';
    default:
      return type;
  }
}

function documentStatusLabel(status: string | null): string {
  switch (status) {
    case 'posted':
      return 'Проведён';
    case 'draft':
      return 'Черновик';
    case 'pending_review':
      return 'На проверке';
    case 'cancelled':
      return 'Отменён';
    default:
      return status ?? 'н/д';
  }
}

function snapshotTypeLabel(type: string): string {
  switch (type) {
    case 'initial_cloudshop':
      return 'Начальный снимок CloudShop (initial_cloudshop)';
    case 'periodic_checkpoint':
      return 'Периодическая контрольная точка';
    case 'transition_cutover':
      return 'Контрольный снимок Cutover';
    default:
      return type;
  }
}

function syncStatusLabel(status: string): { label: string; tone: 'ok' | 'warn' | 'error' | 'neutral' } {
  switch (status) {
    case 'ok':
      return { label: 'Подтверждён', tone: 'ok' };
    case 'unknown':
      return { label: 'Остаток неизвестен (stock_unknown)', tone: 'warn' };
    case 'missing_in_payload':
      return { label: 'Отсутствует в выгрузке', tone: 'warn' };
    case 'invalid_payload':
      return { label: 'Некорректные данные источника', tone: 'error' };
    case 'stale':
      return { label: 'Устаревшая сверка', tone: 'warn' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

function captureStatusLabel(status: string): { label: string; tone: 'ok' | 'warn' | 'error' | 'neutral' } {
  switch (status) {
    case 'ok':
      return { label: 'Зафиксирован (ok)', tone: 'ok' };
    case 'stock_unknown':
      return { label: 'Остаток неизвестен (stock_unknown)', tone: 'warn' };
    case 'missing_warehouse_in_payload':
      return { label: 'Нет склада в ответе', tone: 'warn' };
    case 'missing_product_in_payload':
      return { label: 'Нет товара в ответе', tone: 'warn' };
    case 'invalid_payload':
      return { label: 'Ошибка формата', tone: 'error' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

function discrepancyCauseInfo(cause: string | null): { title: string; hint: string } {
  switch (cause) {
    case 'movement_chain_gap':
      return {
        title: 'Разрыв цепочки движений',
        hint: 'Внешнее значение остатка до операции в CloudShop не совпало с остатком после предыдущей операции',
      };
    case 'physical_vs_ledger_mismatch':
      return {
        title: 'Физический vs учётный остаток',
        hint: 'Сумма снимка и последующих движений отличается от физического остатка снимка',
      };
    case 'movement_internal_qty_mismatch':
      return {
        title: 'Внутреннее расхождение строки движения',
        hint: 'Начальный остаток + дельта не равны конечному остатку в строке CloudShop',
      };
    default:
      return {
        title: cause ?? 'Причина не указана',
        hint: 'Зафиксировано складской сверкой',
      };
  }
}

function discrepancyStatusInfo(status: string): { label: string; tone: 'ok' | 'warn' | 'error' | 'neutral' } {
  switch (status) {
    case 'open':
      return { label: 'Открыто', tone: 'warn' };
    case 'in_review':
      return { label: 'На проверке', tone: 'warn' };
    case 'resolved':
      return { label: 'Решено', tone: 'ok' };
    case 'ignored':
      return { label: 'Игнорируется', tone: 'neutral' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

function discrepancyStreamLabel(stream: string): string {
  switch (stream) {
    case 'ledger_reconciliation':
      return 'Сверка учёта';
    case 'reservation_conflict':
      return 'Конфликт резерва';
    case 'inventory_audit':
      return 'Инвентаризация';
    default:
      return stream;
  }
}

function sourceLabel(source: string): string {
  if (source === 'cloudshop') return 'CloudShop';
  if (source === 'erp') return 'ERP';
  return source;
}

function readUrlState(): {
  tab: InventoryTab;
  balanceId: string | null;
  productId: string | null;
  docType: WarehouseDocType | null;
  docId: string | null;
  stream: InventoryDiscrepancyStream | 'all';
  warehouseId: string;
  discStatus: InventoryDiscrepancyStatus | 'all';
  probableCause: string;
} {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawTab = params.get('tab');
    const tab: InventoryTab =
      rawTab === 'documents' || rawTab === 'movements' || rawTab === 'discrepancies'
        ? rawTab
        : 'balances';
    const balanceId = params.get('balance');
    const productId = params.get('product');
    const rawDocType = params.get('docType');
    const docId = params.get('docId');
    const docType =
      rawDocType && (WAREHOUSE_DOC_TYPES as readonly string[]).includes(rawDocType)
        ? (rawDocType as WarehouseDocType)
        : null;
    const rawStream = params.get('stream');
    const stream: InventoryDiscrepancyStream | 'all' =
      rawStream === 'ledger_reconciliation' ||
      rawStream === 'reservation_conflict' ||
      rawStream === 'inventory_audit'
        ? rawStream
        : 'all';
    const rawStatus = params.get('status');
    const discStatus: InventoryDiscrepancyStatus | 'all' =
      rawStatus === 'open' ||
      rawStatus === 'in_review' ||
      rawStatus === 'resolved' ||
      rawStatus === 'ignored'
        ? rawStatus
        : 'all';
    const warehouseId = params.get('warehouseId')?.trim() || '';
    const probableCause = params.get('probableCause')?.trim() || 'all';
    return {
      tab,
      balanceId: balanceId && balanceId.trim().length > 0 ? balanceId.trim() : null,
      productId: productId && productId.trim().length > 0 ? productId.trim() : null,
      docType: docType && docId?.trim() ? docType : null,
      docId: docType && docId?.trim() ? docId.trim() : null,
      stream,
      warehouseId,
      discStatus,
      probableCause,
    };
  } catch {
    return {
      tab: 'balances',
      balanceId: null,
      productId: null,
      docType: null,
      docId: null,
      stream: 'all',
      warehouseId: '',
      discStatus: 'all',
      probableCause: 'all',
    };
  }
}

function writeUrlState(state: {
  tab: InventoryTab;
  balanceId: string | null;
  docType?: WarehouseDocType | null;
  docId?: string | null;
}) {
  try {
    const url = new URL(window.location.href);
    if (state.docType && state.docId) {
      url.searchParams.set('docType', state.docType);
      url.searchParams.set('docId', state.docId);
      url.searchParams.delete('balance');
      url.searchParams.delete('tab');
    } else if (state.balanceId) {
      url.searchParams.set('balance', state.balanceId);
      url.searchParams.delete('tab');
      url.searchParams.delete('docType');
      url.searchParams.delete('docId');
    } else {
      url.searchParams.delete('balance');
      url.searchParams.delete('docType');
      url.searchParams.delete('docId');
      if (state.tab === 'balances') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', state.tab);
      }
    }
    const next = `${url.pathname}${url.search}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.pushState({}, '', next);
    }
  } catch {
    // Ignore history API issues in non-browser environments
  }
}

function PaginationBar({
  page,
  totalPages,
  pageSize,
  total,
  loading,
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  totalPages: number;
  pageSize: number;
  total: number;
  loading: boolean;
  onPageChange: (next: number) => void;
  onPageSizeChange: (next: number) => void;
}) {
  const start = total > 0 ? (page - 1) * pageSize + 1 : 0;
  const end = total > 0 ? Math.min(page * pageSize, total) : 0;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--divider)]">
      <div className="flex items-center gap-3 text-[12px] text-[var(--text-muted)] tabular-nums">
        <span>
          {total > 0
            ? `Показано ${formatInt(start)}–${formatInt(end)} из ${formatInt(total)}`
            : 'Записей не найдено'}
        </span>
        <span aria-hidden="true">·</span>
        <div className="flex items-center gap-1.5">
          <span>На странице:</span>
          <FieldSelect
            aria-label="Количество строк на странице"
            size="sm"
            value={String(pageSize)}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="w-[74px]"
          >
            <option value="25">25</option>
            <option value="50">50</option>
            <option value="100">100</option>
          </FieldSelect>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-[12px] text-[var(--text-secondary)] tabular-nums">
          Стр. {formatInt(totalPages > 0 ? page : 0)} из {formatInt(totalPages)}
        </span>
        <Button
          size="sm"
          disabled={loading || page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Назад
        </Button>
        <Button
          size="sm"
          disabled={loading || totalPages === 0 || page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Вперёд
          <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
        </Button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Stock Balance Detail Card                                                  */
/* -------------------------------------------------------------------------- */

function BalanceDetailView({
  balanceId,
  canOpenProduct,
  canOpenDocument,
  onBack,
  onOpenProduct,
  onOpenDocument,
  onOpenProductMovements,
  onOpenProductDiscrepancies,
}: {
  balanceId: string;
  canOpenProduct: boolean;
  canOpenDocument: boolean;
  onBack: () => void;
  onOpenProduct: (productId: string) => void;
  onOpenDocument: (docType: string, docId: string) => void;
  onOpenProductMovements: (productId: string, productName: string, warehouseId: string) => void;
  onOpenProductDiscrepancies: (productId: string, productName: string, warehouseId: string) => void;
}) {
  const [detail, setDetail] = useState<InventoryBalanceDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getInventoryBalanceDetail(balanceId);
      setDetail(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось загрузить карточку складского остатка',
      );
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [balanceId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  if (loading) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />К списку остатков
        </Button>
        <SurfaceCard>
          <div className="space-y-3">
            <div className="h-5 w-80 rounded bg-[var(--bg-subtle)] animate-pulse" />
            <div className="h-4 w-56 rounded bg-[var(--bg-subtle)] animate-pulse" />
            <div className="h-24 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
          </div>
        </SurfaceCard>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />К списку остатков
        </Button>
        <SurfaceCard>
          <div className="space-y-2">
            <StatusText tone="error">Ошибка загрузки карточки остатка</StatusText>
            <p className="text-[13px] text-[var(--text-secondary)]">
              {error ?? 'Запись складского остатка не найдена.'}
            </p>
            <div className="pt-1">
              <Button size="sm" onClick={() => void loadDetail()}>
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Повторить
              </Button>
            </div>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  const unitLabel = formatUnit(detail.product.unit);
  const syncInfo = syncStatusLabel(detail.externalSyncStatus);
  const diffNonZero = !detail.isStockUnknown && isNonZeroDecimal(detail.diffQty);
  const physicalNegative = !detail.isStockUnknown && isNegativeDecimal(detail.physicalQty);
  const baseCapture = detail.baselineItem
    ? captureStatusLabel(detail.baselineItem.captureStatus)
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />К списку остатков
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {canOpenProduct && (
            <Button size="sm" onClick={() => onOpenProduct(detail.product.id)}>
              Карточка товара
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          )}
          <Button
            size="sm"
            onClick={() =>
              onOpenProductMovements(detail.product.id, detail.product.name, detail.warehouse.id)
            }
          >
            Все движения ({formatInt(detail.movementsTotal)})
          </Button>
          {detail.discrepanciesTotal > 0 && (
            <Button
              size="sm"
              onClick={() =>
                onOpenProductDiscrepancies(
                  detail.product.id,
                  detail.product.name,
                  detail.warehouse.id,
                )
              }
            >
              Расхождения ({formatInt(detail.discrepanciesTotal)})
            </Button>
          )}
        </div>
      </div>

      <PageHeader
        title={detail.product.name}
        meta={`Склад: ${detail.warehouse.name}`}
        description={[
          detail.product.categoryName ? `Категория: ${detail.product.categoryName}` : null,
          detail.product.sku ? `Артикул: ${detail.product.sku}` : null,
          detail.product.externalCode ? `Код CloudShop: ${detail.product.externalCode}` : null,
          detail.product.primaryBarcode ? `Штрихкод: ${detail.product.primaryBarcode}` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      />

      {/* Key metrics strip — physical vs ledger strictly separated */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Физический остаток</div>
          <div className="mt-1 text-[20px] leading-6 font-medium tabular-nums">
            {detail.isStockUnknown ? (
              <StatusText tone="warn">неизвестно</StatusText>
            ) : (
              <span className={physicalNegative ? 'text-[var(--status-error)]' : 'text-[var(--text-primary)]'}>
                {formatQty(detail.physicalQty, unitLabel)}
              </span>
            )}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">
            {detail.isStockUnknown
              ? 'Не подтверждён в источнике (не равен 0)'
              : 'По последнему снимку источника'}
          </div>
        </SurfaceCard>

        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Учётный остаток (Ledger)</div>
          <div className="mt-1 text-[20px] leading-6 font-medium tabular-nums">
            {detail.isStockUnknown ? (
              <StatusText tone="warn">неизвестно</StatusText>
            ) : (
              <span className="text-[var(--text-primary)]">
                {formatQty(detail.ledgerQty, unitLabel)}
              </span>
            )}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">
            Снимок + подтверждённые движения
          </div>
        </SurfaceCard>

        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Расхождение (физ. − учёт.)</div>
          <div className="mt-1 text-[20px] leading-6 font-medium tabular-nums">
            {detail.isStockUnknown ? (
              <span className="text-[var(--text-muted)]">н/д</span>
            ) : diffNonZero ? (
              <span className="text-[var(--status-warn)]">
                {formatSignedQty(detail.diffQty, unitLabel)}
              </span>
            ) : (
              <span className="text-[var(--status-ok)]">0 {unitLabel}</span>
            )}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">
            {diffNonZero
              ? 'Есть разница между физическим и учётным регистром'
              : detail.isStockUnknown
                ? 'Сравнение невозможно без подтверждённого остатка'
                : 'Физический и учётный остаток совпадают'}
          </div>
        </SurfaceCard>

        <SurfaceCard padding="sm">
          <div className="text-[11px] text-[var(--text-muted)]">Движения после снимка</div>
          <div className="mt-1 text-[20px] leading-6 font-medium tabular-nums text-[var(--text-primary)]">
            {detail.postBaselineSummary.movementsCount > 0
              ? formatSignedQty(detail.postBaselineSummary.netQtyDelta, unitLabel)
              : '0'}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)] tabular-nums">
            Операций после baseline: {formatInt(detail.postBaselineSummary.movementsCount)} · Всего в истории: {formatInt(detail.movementsTotal)}
          </div>
        </SurfaceCard>
      </div>

      {/* Two-column origin & reliability breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-3">
          <SectionTitle title="Достоверность и состояние остатка" />
          <ListContainer>
            <KeyValueRow
              label="Статус достоверности"
              value={<StatusText tone={syncInfo.tone}>{syncInfo.label}</StatusText>}
            />
            <KeyValueRow
              label="Склад"
              value={detail.warehouse.name}
              meta={sourceLabel(detail.warehouse.source)}
            />
            <KeyValueRow
              label="Онлайн-резерв"
              value={<span className="tabular-nums">{formatQty(detail.reservedQty, unitLabel)}</span>}
              meta="Отдельно от физического остатка"
            />
            <KeyValueRow
              label="Ожидаемый внеш. расход"
              value={
                <span className="tabular-nums">
                  {formatQty(detail.pendingExternalOutflowQty, unitLabel)}
                </span>
              }
            />
            <KeyValueRow
              label="Внешняя синхронизация"
              value={formatDateTime(detail.externalSyncedAt)}
            />
            <KeyValueRow
              label="Обновлено в ERP"
              value={formatDateTime(detail.updatedAt)}
            />
            {detail.externalSyncNote && (
              <KeyValueRow
                label="Примечание источника"
                value={
                  <span className="text-[12px] text-[var(--text-secondary)] whitespace-normal">
                    {detail.externalSyncNote}
                  </span>
                }
              />
            )}
          </ListContainer>
        </div>

        <div className="space-y-3">
          <SectionTitle title="Основание остатка (исходный снимок)" />
          {detail.baselineItem ? (
            <ListContainer>
              <KeyValueRow
                label="Тип снимка"
                value={snapshotTypeLabel(detail.baselineItem.snapshotType)}
              />
              <KeyValueRow
                label="Источник снимка"
                value={sourceLabel(detail.baselineItem.snapshotSource)}
              />
              <KeyValueRow
                label="Дата фиксации"
                value={formatDateTime(detail.baselineItem.snapshotCompletedAt)}
              />
              <KeyValueRow
                label="Статус позиции в снимке"
                value={
                  baseCapture ? (
                    <StatusText tone={baseCapture.tone}>{baseCapture.label}</StatusText>
                  ) : (
                    'н/д'
                  )
                }
              />
              <KeyValueRow
                label="Количество в снимке"
                value={
                  detail.baselineItem.captureStatus === 'ok' ? (
                    <span className="tabular-nums font-medium">
                      {formatQty(detail.baselineItem.qty, unitLabel)}
                    </span>
                  ) : (
                    <StatusText tone="warn">неизвестно (NULL)</StatusText>
                  )
                }
              />
              {detail.costVisible && (
                <KeyValueRow
                  label="Себестоимость в снимке"
                  value={
                    <span className="tabular-nums">
                      {formatMoney(detail.baselineItem.unitCost)}
                    </span>
                  }
                />
              )}
              {detail.baselineItem.note && (
                <KeyValueRow
                  label="Комментарий снимка"
                  value={
                    <span className="text-[12px] text-[var(--text-secondary)] whitespace-normal">
                      {detail.baselineItem.note}
                    </span>
                  }
                />
              )}
            </ListContainer>
          ) : (
            <p className="text-[13px] text-[var(--text-muted)] py-2">
              Для этой пары «товар + склад» нет записи в активном снимке остатков.
            </p>
          )}
        </div>
      </div>

      {/* Discrepancies for this item if present */}
      {detail.discrepanciesTotal > 0 && (
        <div className="space-y-3">
          <SectionTitle
            title="Расхождения по товару"
            meta={`${formatInt(detail.discrepanciesTotal)} записей`}
            action={
              detail.discrepanciesTotal > detail.discrepancies.length ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onOpenProductDiscrepancies(
                      detail.product.id,
                      detail.product.name,
                      detail.warehouse.id,
                    )
                  }
                >
                  Показать все
                </Button>
              ) : undefined
            }
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Тип расхождения</TableHeadCell>
                <TableHeadCell align="right">Ожидалось</TableHeadCell>
                <TableHeadCell align="right">Факт</TableHeadCell>
                <TableHeadCell align="right">Отклонение</TableHeadCell>
                <TableHeadCell>Связанное движение / документ</TableHeadCell>
                <TableHeadCell align="right">Статус</TableHeadCell>
              </>
            }
          >
            {detail.discrepancies.map((disc) => {
              const cause = discrepancyCauseInfo(disc.probableCause);
              const st = discrepancyStatusInfo(disc.status);
              return (
                <TableRow key={disc.id}>
                  <TableCell className="whitespace-normal max-w-[280px]">
                    <div className="text-[13px] text-[var(--text-primary)]">{cause.title}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {discrepancyStreamLabel(disc.stream)} · {formatDateTime(disc.detectedAt)}
                    </div>
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {formatQty(disc.expectedQty, unitLabel)}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {formatQty(disc.actualQty, unitLabel)}
                  </TableCell>
                  <TableCell align="right" tabular emphasis>
                    <span className="text-[var(--status-warn)]">
                      {formatSignedQty(disc.deficitQty, unitLabel)}
                    </span>
                  </TableCell>
                  <TableCell tone="secondary" className="whitespace-normal">
                    {disc.relatedMovement ? (
                      <div className="text-[12px]">
                        <span>
                          {movementTypeLabel(disc.relatedMovement.movementType)}{' '}
                          ({formatSignedQty(disc.relatedMovement.qtyDelta)}) ·{' '}
                          {formatDateTime(disc.relatedMovement.occurredAt)}
                        </span>
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {canOpenDocument &&
                          buildDocumentUrl(
                            disc.relatedMovement.documentType,
                            disc.relatedMovement.documentId,
                          ) ? (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenDocument(
                                  disc.relatedMovement!.documentType,
                                  disc.relatedMovement!.documentId,
                                )
                              }
                              className="text-[var(--text-primary)] hover:underline cursor-pointer"
                            >
                              {documentTypeLabel(disc.relatedMovement.documentType)}{' '}
                              {disc.relatedMovement.documentNumber
                                ? `№ ${disc.relatedMovement.documentNumber}`
                                : 'Открыть документ'}
                            </button>
                          ) : (
                            <span>
                              {documentTypeLabel(disc.relatedMovement.documentType)}{' '}
                              {disc.relatedMovement.documentNumber
                                ? `№ ${disc.relatedMovement.documentNumber}`
                                : disc.relatedMovement.documentId.slice(0, 8)}
                            </span>
                          )}
                          {disc.relatedMovement.externalQtyBefore !== null &&
                          disc.relatedMovement.externalQtyAfter !== null
                            ? ` · внеш. ${formatQty(disc.relatedMovement.externalQtyBefore)} → ${formatQty(disc.relatedMovement.externalQtyAfter)}`
                            : ''}
                        </div>
                      </div>
                    ) : (
                      <span className="text-[12px] text-[var(--text-muted)]">
                        Сверка остатка по baseline
                      </span>
                    )}
                  </TableCell>
                  <TableCell align="right">
                    <StatusText tone={st.tone}>{st.label}</StatusText>
                  </TableCell>
                </TableRow>
              );
            })}
          </DataTable>
        </div>
      )}

      {/* Recent movements for this item */}
      <div className="space-y-3">
        <SectionTitle
          title="История складских движений по товару"
          meta={`Показано ${formatInt(detail.recentMovements.length)} из ${formatInt(detail.movementsTotal)}`}
          action={
            detail.movementsTotal > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  onOpenProductMovements(
                    detail.product.id,
                    detail.product.name,
                    detail.warehouse.id,
                  )
                }
              >
                Открыть в журнале движений
              </Button>
            ) : undefined
          }
        />
        <DataTable
          headers={
            <>
              <TableHeadCell>Дата</TableHeadCell>
              <TableHeadCell>Операция</TableHeadCell>
              <TableHeadCell align="right">Изменение</TableHeadCell>
              <TableHeadCell>Документ-основание</TableHeadCell>
              <TableHeadCell>Внешняя цепочка (до → после)</TableHeadCell>
              <TableHeadCell align="right">Источник</TableHeadCell>
            </>
          }
        >
          {detail.recentMovements.length === 0 ? (
            <TableEmptyRow colSpan={6}>
              Складские движения по этому товару не зарегистрированы.
            </TableEmptyRow>
          ) : (
            detail.recentMovements.map((mov) => (
              <TableRow key={mov.id}>
                <TableCell tone="secondary" tabular>
                  {formatDateTime(mov.occurredAt)}
                </TableCell>
                <TableCell>
                  <div className="text-[13px] text-[var(--text-primary)]">
                    {movementTypeLabel(mov.movementType)}
                  </div>
                </TableCell>
                <TableCell align="right" tabular emphasis>
                  <span
                    className={
                      mov.direction === 'in'
                        ? 'text-[var(--status-ok)]'
                        : 'text-[var(--text-primary)]'
                    }
                  >
                    {formatSignedQty(mov.qtyDelta, unitLabel)}
                  </span>
                </TableCell>
                <TableCell tone="secondary">
                  {canOpenDocument && buildDocumentUrl(mov.documentType, mov.documentId) ? (
                    <button
                      type="button"
                      onClick={() => onOpenDocument(mov.documentType, mov.documentId)}
                      className="text-left group cursor-pointer"
                    >
                      <div className="text-[12px] text-[var(--text-primary)] group-hover:underline">
                        {documentTypeLabel(mov.documentType)}{' '}
                        {mov.documentNumber ? `№ ${mov.documentNumber}` : ''}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        {documentStatusLabel(mov.documentStatus)} · открыть документ
                      </div>
                    </button>
                  ) : (
                    <>
                      <div className="text-[12px] text-[var(--text-primary)]">
                        {documentTypeLabel(mov.documentType)}{' '}
                        {mov.documentNumber ? `№ ${mov.documentNumber}` : ''}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        {documentStatusLabel(mov.documentStatus)}
                      </div>
                    </>
                  )}
                </TableCell>
                <TableCell tone="muted" tabular>
                  {mov.externalQtyBefore !== null || mov.externalQtyAfter !== null
                    ? `${formatQty(mov.externalQtyBefore)} → ${formatQty(mov.externalQtyAfter)}`
                    : 'н/д'}
                </TableCell>
                <TableCell align="right" tone="muted">
                  {sourceLabel(mov.source)}
                </TableCell>
              </TableRow>
            ))
          )}
        </DataTable>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main Inventory Page                                                        */
/* -------------------------------------------------------------------------- */

export function InventoryPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { hasPermission } = useAuth();
  const canOpenProduct = hasPermission('products.read');
  const canOpenDocument = hasPermission('documents.read');
  const canCreateReceipt = hasPermission('purchases.write');
  const canWriteInventory = hasPermission('inventory.write');

  const initialUrl = useMemo(() => readUrlState(), []);
  const [activeTab, setActiveTab] = useState<InventoryTab>(initialUrl.tab);
  const [selectedBalanceId, setSelectedBalanceId] = useState<string | null>(initialUrl.balanceId);
  const [selectedWarehouseDoc, setSelectedWarehouseDoc] = useState<{
    docType: WarehouseDocType;
    id: string;
  } | null>(() =>
    initialUrl.docType && initialUrl.docId
      ? { docType: initialUrl.docType, id: initialUrl.docId }
      : null,
  );

  // Operational Stage 3C modals & warehouses state
  const [erpWarehouses, setErpWarehouses] = useState<WarehouseRecordDto[]>([]);
  const [erpSuppliers, setErpSuppliers] = useState<WarehouseSupplierOptionDto[]>([]);
  const [createReceiptOpen, setCreateReceiptOpen] = useState(false);
  const [editorState, setEditorState] = useState<{
    kind: WarehouseOperationKind;
    draft?: WarehouseDocumentDetailDto | null;
  } | null>(null);
  const [reviewDiscrepancy, setReviewDiscrepancy] = useState<InventoryDiscrepancyItem | null>(null);
  const [quickWriteOffOpen, setQuickWriteOffOpen] = useState(false);
  const [docsRefreshToken, setDocsRefreshToken] = useState(0);

  // Summary state
  const [summary, setSummary] = useState<InventorySummaryResponse | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  // Balances tab state
  const [balQuery, setBalQuery] = useState('');
  const [balDebouncedQuery, setBalDebouncedQuery] = useState('');
  const [balWarehouseId, setBalWarehouseId] = useState('');
  const [balProductFilter, setBalProductFilter] = useState<{ id: string; name: string } | null>(
    () =>
      initialUrl.tab === 'balances' && initialUrl.productId
        ? { id: initialUrl.productId, name: 'Выбранный товар' }
        : null,
  );
  const [balStockState, setBalStockState] = useState<InventoryStockStateFilter>('all');
  const [balOnlyDiscrepancies, setBalOnlyDiscrepancies] = useState(false);
  const [balSortBy, setBalSortBy] = useState<InventoryBalanceSortBy>('name');
  const [balSortDir, setBalSortDir] = useState<SortDirection>('asc');
  const [balPage, setBalPage] = useState(1);
  const [balPageSize, setBalPageSize] = useState(25);
  const [balData, setBalData] = useState<InventoryBalancesListResponse | null>(null);
  const [balLoading, setBalLoading] = useState(false);
  const [balError, setBalError] = useState<string | null>(null);

  // Movements tab state
  const [movQuery, setMovQuery] = useState('');
  const [movDebouncedQuery, setMovDebouncedQuery] = useState('');
  const [movWarehouseId, setMovWarehouseId] = useState('');
  const [movProductFilter, setMovProductFilter] = useState<{ id: string; name: string } | null>(
    () =>
      initialUrl.tab === 'movements' && initialUrl.productId
        ? { id: initialUrl.productId, name: 'Выбранный товар' }
        : null,
  );
  const [movType, setMovType] = useState<StockMovementType | ''>('');
  const [movDirection, setMovDirection] = useState<MovementDirectionFilter>('all');
  const [movDateFrom, setMovDateFrom] = useState('');
  const [movDateTo, setMovDateTo] = useState('');
  const [movSortBy, setMovSortBy] = useState<InventoryMovementSortBy>('occurred_at');
  const [movSortDir, setMovSortDir] = useState<SortDirection>('desc');
  const [movPage, setMovPage] = useState(1);
  const [movPageSize, setMovPageSize] = useState(25);
  const [movData, setMovData] = useState<InventoryMovementsListResponse | null>(null);
  const [movLoading, setMovLoading] = useState(false);
  const [movError, setMovError] = useState<string | null>(null);

  // Discrepancies tab state
  const [discQuery, setDiscQuery] = useState('');
  const [discDebouncedQuery, setDiscDebouncedQuery] = useState('');
  const [discWarehouseId, setDiscWarehouseId] = useState(() =>
    initialUrl.tab === 'discrepancies' ? initialUrl.warehouseId : '',
  );
  const [discStream, setDiscStream] = useState<InventoryDiscrepancyStream | 'all'>(() =>
    initialUrl.tab === 'discrepancies' ? initialUrl.stream : 'all',
  );
  const [discProductFilter, setDiscProductFilter] = useState<{ id: string; name: string } | null>(
    () =>
      initialUrl.tab === 'discrepancies' && initialUrl.productId
        ? { id: initialUrl.productId, name: 'Выбранный товар' }
        : null,
  );
  const [discStatus, setDiscStatus] = useState<InventoryDiscrepancyStatus | 'all'>(() =>
    initialUrl.tab === 'discrepancies' ? initialUrl.discStatus : 'all',
  );
  const [discSeverity, setDiscSeverity] = useState<InventoryDiscrepancySeverity | 'all'>('all');
  const [discCause, setDiscCause] = useState(() =>
    initialUrl.tab === 'discrepancies' ? initialUrl.probableCause : 'all',
  );
  const [discSortBy, setDiscSortBy] = useState<InventoryDiscrepancySortBy>('detected_at');
  const [discSortDir, setDiscSortDir] = useState<SortDirection>('desc');
  const [discPage, setDiscPage] = useState(1);
  const [discPageSize, setDiscPageSize] = useState(25);
  const [discData, setDiscData] = useState<InventoryDiscrepanciesListResponse | null>(null);
  const [discLoading, setDiscLoading] = useState(false);
  const [discError, setDiscError] = useState<string | null>(null);

  // Sync browser back/forward
  useEffect(() => {
    const onPopState = () => {
      const next = readUrlState();
      setActiveTab(next.tab);
      setSelectedBalanceId(next.balanceId);
      setSelectedWarehouseDoc(
        next.docType && next.docId ? { docType: next.docType, id: next.docId } : null,
      );
      const nextProd = next.productId ? { id: next.productId, name: 'Выбранный товар' } : null;
      if (next.tab === 'balances') setBalProductFilter(nextProd);
      if (next.tab === 'movements') setMovProductFilter(nextProd);
      if (next.tab === 'discrepancies') {
        setDiscProductFilter(nextProd);
        setDiscStream(next.stream);
        setDiscWarehouseId(next.warehouseId);
        setDiscStatus(next.discStatus);
        setDiscCause(next.probableCause);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const loadErpWarehouses = useCallback(async () => {
    try {
      const res = await apiClient.getWarehouses();
      setErpWarehouses(res.items);
    } catch {
      // Keep fallback from summary
    }
  }, []);

  const ensureSuppliersLoaded = useCallback(async () => {
    if (erpSuppliers.length > 0) return;
    try {
      const res = await apiClient.getWarehouseSuppliers();
      setErpSuppliers(res.items);
    } catch {
      // Non-fatal; receipt modal can still open without suppliers preloaded
    }
  }, [erpSuppliers.length]);

  const openReceiptCreator = useCallback(() => {
    void ensureSuppliersLoaded();
    setCreateReceiptOpen(true);
  }, [ensureSuppliersLoaded]);

  useEffect(() => {
    void loadErpWarehouses();
  }, [loadErpWarehouses]);

  // Debounce search inputs
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setBalDebouncedQuery(balQuery.trim());
      setBalPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [balQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setMovDebouncedQuery(movQuery.trim());
      setMovPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [movQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDiscDebouncedQuery(discQuery.trim());
      setDiscPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [discQuery]);

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const data = await apiClient.getInventorySummary();
      setSummary(data);
    } catch (err) {
      setSummaryError(
        err instanceof Error ? err.message : 'Не удалось загрузить сводку по складу',
      );
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const loadBalances = useCallback(async () => {
    setBalLoading(true);
    setBalError(null);
    try {
      const data = await apiClient.getInventoryBalances({
        q: balDebouncedQuery || undefined,
        warehouseId: balWarehouseId || undefined,
        productId: balProductFilter?.id,
        stockState: balStockState,
        onlyWithDiscrepancies: balOnlyDiscrepancies,
        sortBy: balSortBy,
        sortDir: balSortDir,
        page: balPage,
        pageSize: balPageSize,
      });
      setBalData(data);
    } catch (err) {
      setBalError(err instanceof Error ? err.message : 'Не удалось загрузить остатки');
    } finally {
      setBalLoading(false);
    }
  }, [
    balDebouncedQuery,
    balWarehouseId,
    balProductFilter,
    balStockState,
    balOnlyDiscrepancies,
    balSortBy,
    balSortDir,
    balPage,
    balPageSize,
  ]);

  const loadMovements = useCallback(async () => {
    setMovLoading(true);
    setMovError(null);
    try {
      const data = await apiClient.getInventoryMovements({
        q: movDebouncedQuery || undefined,
        warehouseId: movWarehouseId || undefined,
        productId: movProductFilter?.id,
        movementType: movType || undefined,
        direction: movDirection,
        dateFrom: movDateFrom || undefined,
        dateTo: movDateTo || undefined,
        sortBy: movSortBy,
        sortDir: movSortDir,
        page: movPage,
        pageSize: movPageSize,
      });
      setMovData(data);
    } catch (err) {
      setMovError(err instanceof Error ? err.message : 'Не удалось загрузить журнал движений');
    } finally {
      setMovLoading(false);
    }
  }, [
    movDebouncedQuery,
    movWarehouseId,
    movProductFilter,
    movType,
    movDirection,
    movDateFrom,
    movDateTo,
    movSortBy,
    movSortDir,
    movPage,
    movPageSize,
  ]);

  const loadDiscrepancies = useCallback(async () => {
    setDiscLoading(true);
    setDiscError(null);
    try {
      const data = await apiClient.getInventoryDiscrepancies({
        q: discDebouncedQuery || undefined,
        warehouseId: discWarehouseId || undefined,
        productId: discProductFilter?.id,
        stream: discStream,
        status: discStatus,
        severity: discSeverity,
        probableCause: discCause !== 'all' ? discCause : undefined,
        sortBy: discSortBy,
        sortDir: discSortDir,
        page: discPage,
        pageSize: discPageSize,
      });
      setDiscData(data);
    } catch (err) {
      setDiscError(err instanceof Error ? err.message : 'Не удалось загрузить расхождения');
    } finally {
      setDiscLoading(false);
    }
  }, [
    discDebouncedQuery,
    discWarehouseId,
    discProductFilter,
    discStream,
    discStatus,
    discSeverity,
    discCause,
    discSortBy,
    discSortDir,
    discPage,
    discPageSize,
  ]);

  useEffect(() => {
    if (selectedBalanceId) return;
    if (activeTab === 'balances') {
      void loadBalances();
    } else if (activeTab === 'movements') {
      void loadMovements();
    } else if (activeTab === 'discrepancies') {
      void loadDiscrepancies();
    }
  }, [selectedBalanceId, activeTab, loadBalances, loadMovements, loadDiscrepancies]);

  const handleSelectTab = (nextTab: InventoryTab) => {
    setSelectedBalanceId(null);
    setSelectedWarehouseDoc(null);
    setActiveTab(nextTab);
    writeUrlState({ tab: nextTab, balanceId: null });
  };

  const handleOpenBalance = (balanceId: string) => {
    setSelectedWarehouseDoc(null);
    setSelectedBalanceId(balanceId);
    writeUrlState({ tab: activeTab, balanceId });
  };

  const handleBackFromBalance = () => {
    setSelectedBalanceId(null);
    writeUrlState({ tab: activeTab, balanceId: null });
  };

  const handleOpenWarehouseDoc = (docType: WarehouseDocType, id: string) => {
    setSelectedBalanceId(null);
    setSelectedWarehouseDoc({ docType, id });
    writeUrlState({ tab: 'documents', balanceId: null, docType, docId: id });
  };

  const handleBackFromWarehouseDoc = () => {
    setSelectedWarehouseDoc(null);
    setActiveTab('documents');
    writeUrlState({ tab: 'documents', balanceId: null });
  };

  const handleOpenProductCard = (productId: string) => {
    onNavigate(`/products?product=${encodeURIComponent(productId)}`);
  };

  const handleOpenDocumentCard = (docType: string, docId: string) => {
    if ((WAREHOUSE_DOC_TYPES as readonly string[]).includes(docType)) {
      handleOpenWarehouseDoc(docType as WarehouseDocType, docId);
      return;
    }
    const url = buildDocumentUrl(docType, docId);
    if (url) {
      onNavigate(url);
    }
  };

  const handleDrillToMovements = (productId: string, productName: string, warehouseId: string) => {
    setMovProductFilter({ id: productId, name: productName });
    setMovWarehouseId(warehouseId);
    setMovPage(1);
    setSelectedBalanceId(null);
    setSelectedWarehouseDoc(null);
    setActiveTab('movements');
    writeUrlState({ tab: 'movements', balanceId: null });
  };

  const handleDrillToDiscrepancies = (
    productId: string,
    productName: string,
    warehouseId: string,
  ) => {
    setDiscProductFilter({ id: productId, name: productName });
    setDiscWarehouseId(warehouseId);
    setDiscPage(1);
    setSelectedBalanceId(null);
    setSelectedWarehouseDoc(null);
    setActiveTab('discrepancies');
    writeUrlState({ tab: 'discrepancies', balanceId: null });
  };

  const handleRefreshAll = () => {
    void loadSummary();
    void loadErpWarehouses();
    setDocsRefreshToken((n) => n + 1);
    if (!selectedBalanceId && !selectedWarehouseDoc) {
      if (activeTab === 'balances') void loadBalances();
      if (activeTab === 'movements') void loadMovements();
      if (activeTab === 'discrepancies') void loadDiscrepancies();
    }
  };

  const handleWarehouseMutation = () => {
    void loadSummary();
    void loadErpWarehouses();
    setDocsRefreshToken((n) => n + 1);
    if (activeTab === 'balances') void loadBalances();
    if (activeTab === 'movements') void loadMovements();
    if (activeTab === 'discrepancies') void loadDiscrepancies();
  };

  if (selectedWarehouseDoc) {
    return (
      <>
        <WarehouseDocumentDetailView
          docType={selectedWarehouseDoc.docType}
          documentId={selectedWarehouseDoc.id}
          onBack={handleBackFromWarehouseDoc}
          onEditDraft={(doc) =>
            setEditorState({ kind: doc.operationKind, draft: doc })
          }
          onOpenCopiedDocument={(doc) => handleOpenWarehouseDoc(doc.docType, doc.id)}
          onDocumentMutated={handleWarehouseMutation}
          onOpenProduct={canOpenProduct ? handleOpenProductCard : undefined}
        />
        {editorState && (
          <WarehouseDocumentEditorModal
            operationKind={editorState.kind}
            existingDraft={editorState.draft ?? null}
            warehouses={erpWarehouses}
            onWarehousesUpdated={setErpWarehouses}
            onClose={() => setEditorState(null)}
            onSaved={(doc) => {
              setEditorState(null);
              handleWarehouseMutation();
              handleOpenWarehouseDoc(doc.docType, doc.id);
            }}
          />
        )}
      </>
    );
  }

  if (selectedBalanceId) {
    return (
      <BalanceDetailView
        balanceId={selectedBalanceId}
        canOpenProduct={canOpenProduct}
        canOpenDocument={canOpenDocument}
        onBack={handleBackFromBalance}
        onOpenProduct={handleOpenProductCard}
        onOpenDocument={handleOpenDocumentCard}
        onOpenProductMovements={handleDrillToMovements}
        onOpenProductDiscrepancies={handleDrillToDiscrepancies}
      />
    );
  }

  const warehouses = summary?.warehouses ?? [];
  const totals = summary?.totals;
  const baseline = summary?.activeBaseline;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Склад"
        meta={
          totals
            ? `${formatInt(totals.balancesCount)} поз. · ${formatInt(totals.movementsCount)} движений`
            : undefined
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {canCreateReceipt && (
              <Button
                size="md"
                variant="primary"
                onClick={openReceiptCreator}
              >
                <Plus className="w-4 h-4" strokeWidth={2} />
                Приёмка
              </Button>
            )}
            {canWriteInventory && (
              <>
                <Button
                  size="md"
                  variant="secondary"
                  onClick={() => setQuickWriteOffOpen(true)}
                >
                  <PackageMinus className="w-4 h-4 text-amber-600 dark:text-amber-400" strokeWidth={ICON_STROKE} />
                  Списать
                </Button>
                <Button
                  size="md"
                  variant="secondary"
                  onClick={() => setEditorState({ kind: 'transfer' })}
                >
                  Перемещение
                </Button>
                <Button
                  size="md"
                  variant="secondary"
                  onClick={() => setEditorState({ kind: 'inventory_count' })}
                >
                  Инвентаризация
                </Button>
              </>
            )}
            <Button
              size="md"
              variant="secondary"
              onClick={handleRefreshAll}
              disabled={summaryLoading}
              title="Обновить данные"
              aria-label="Обновить данные"
            >
              <RefreshCw
                className={`w-4 h-4 ${summaryLoading ? 'animate-spin' : ''}`}
                strokeWidth={ICON_STROKE}
              />
            </Button>
          </div>
        }
      />

      {summaryError && (
        <SurfaceCard padding="sm">
          <div className="flex items-center justify-between gap-4">
            <div className="text-[13px] text-[var(--status-error)]">{summaryError}</div>
            <Button size="sm" onClick={() => void loadSummary()}>
              Повторить
            </Button>
          </div>
        </SurfaceCard>
      )}

      {/* Sleek single-row warehouse summary bar */}
      <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 sm:divide-x divide-[var(--divider)]">
        <div className="px-4 py-3">
          <div className="text-[11px] text-[var(--text-muted)]">Остаток на складе</div>
          <div className="mt-0.5 text-[18px] leading-6 font-semibold tabular-nums text-[var(--text-primary)]">
            {totals ? formatQty(totals.physicalQtyTotal, 'шт.') : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
            {totals
              ? `В наличии: ${formatInt(totals.inStockCount)} · Ноль: ${formatInt(totals.zeroStockCount)} · Минус: ${formatInt(totals.negativeStockCount)}`
              : 'Загрузка...'}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-[var(--text-muted)]">Учётный остаток</div>
          <div className="mt-0.5 text-[18px] leading-6 font-semibold tabular-nums text-[var(--text-primary)]">
            {totals ? formatQty(totals.ledgerQtyTotal, 'шт.') : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
            {totals
              ? `Расхождений: ${formatInt(totals.mismatchCount)}`
              : 'Загрузка...'}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-[var(--text-muted)]">Неизвестные остатки</div>
          <div className="mt-0.5 text-[18px] leading-6 font-semibold tabular-nums">
            {totals ? (
              <span
                className={
                  totals.unknownStockCount > 0
                    ? 'text-[var(--status-warn)]'
                    : 'text-[var(--text-primary)]'
                }
              >
                {formatInt(totals.unknownStockCount)} поз.
              </span>
            ) : (
              '—'
            )}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
            {baseline ? `Снимок: ${formatDateTime(baseline.completedAt)}` : 'Нет активного снимка'}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-[var(--text-muted)]">Расхождения сверки</div>
          <div className="mt-0.5 text-[18px] leading-6 font-semibold tabular-nums">
            {totals ? (
              <span
                className={
                  totals.openDiscrepanciesCount > 0
                    ? 'text-[var(--status-warn)]'
                    : 'text-[var(--status-ok)]'
                }
              >
                {formatInt(totals.openDiscrepanciesCount)}
              </span>
            ) : (
              '—'
            )}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
            {totals
              ? `Цепочки: ${formatInt(totals.openChainGapsCount)} · Баланс: ${formatInt(totals.openBalanceMismatchesCount)}`
              : 'Загрузка...'}
          </div>
        </div>
      </div>

      {/* Primary module tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<InventoryTab>
          value={activeTab}
          onChange={handleSelectTab}
          options={[
            {
              id: 'balances',
              label: totals ? `Остатки (${formatInt(totals.balancesCount)})` : 'Остатки',
            },
            {
              id: 'documents',
              label: 'Документы склада',
            },
            {
              id: 'movements',
              label: totals
                ? `Журнал движений (${formatInt(totals.movementsCount)})`
                : 'Журнал движений',
            },
            {
              id: 'discrepancies',
              label: totals
                ? `Расхождения и сверка (${formatInt(totals.openDiscrepanciesCount)})`
                : 'Расхождения и сверка',
            },
          ]}
        />
      </div>

      {/* ================================================================== */}
      {/* TAB: WAREHOUSE DOCUMENTS (STAGE 3C)                                */}
      {/* ================================================================== */}
      {activeTab === 'documents' && (
        <WarehouseDocumentsTab
          warehouses={erpWarehouses}
          refreshToken={docsRefreshToken}
          onCreateOperation={(kind) => {
            if (kind === 'receipt') {
              openReceiptCreator();
            } else {
              setEditorState({ kind });
            }
          }}
          onOpenDocument={handleOpenWarehouseDoc}
          onCopiedDocument={(docType, id) => {
            handleWarehouseMutation();
            handleOpenWarehouseDoc(docType, id);
          }}
        />
      )}

      {/* ================================================================== */}
      {/* TAB 1: INVENTORY BALANCES                                          */}
      {/* ================================================================== */}
      {activeTab === 'balances' && (
        <div className="space-y-4">
          {balProductFilter && (
            <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] text-[12px]">
              <span className="text-[var(--text-secondary)]">
                Фильтр по товару:{' '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {balData?.items[0]?.productName ?? balProductFilter.name}
                </strong>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setBalProductFilter(null);
                  setBalPage(1);
                }}
              >
                <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Сбросить товар
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                aria-label="Поиск товара по названию, артикулу, внешнему коду или штрихкоду"
                placeholder="Поиск по названию, артикулу, коду или штрихкоду..."
                value={balQuery}
                onChange={(e) => setBalQuery(e.target.value)}
                className="pl-8 pr-8"
              />
              {balQuery && (
                <button
                  type="button"
                  aria-label="Очистить поиск"
                  onClick={() => setBalQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </button>
              )}
            </div>

            {warehouses.length > 0 && (
              <FieldSelect
                aria-label="Фильтр по складу"
                value={balWarehouseId}
                onChange={(e) => {
                  setBalWarehouseId(e.target.value);
                  setBalPage(1);
                }}
                className="w-[220px]"
              >
                <option value="">Все склады ({warehouses.length})</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </FieldSelect>
            )}

            <FieldSelect
              aria-label="Сортировка остатков"
              value={balSortBy}
              onChange={(e) => {
                setBalSortBy(e.target.value as InventoryBalanceSortBy);
                setBalPage(1);
              }}
              className="w-[195px]"
            >
              <option value="name">По названию</option>
              <option value="physical_qty">По физическому остатку</option>
              <option value="ledger_qty">По учётн. остатку (Ledger)</option>
              <option value="diff_qty">По величине расхождения</option>
              <option value="updated_at">По дате обновления</option>
            </FieldSelect>

            <Button
              size="md"
              aria-label="Направление сортировки"
              onClick={() => {
                setBalSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                setBalPage(1);
              }}
            >
              {balSortDir === 'asc' ? (
                <>
                  <ArrowUp className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  По возр.
                </>
              ) : (
                <>
                  <ArrowDown className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  По убыв.
                </>
              )}
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <SegmentedTabs<InventoryStockStateFilter>
              size="sm"
              value={balStockState}
              onChange={(next) => {
                setBalStockState(next);
                setBalPage(1);
              }}
              options={[
                { id: 'all', label: 'Все' },
                {
                  id: 'in_stock',
                  label: totals ? `В наличии (${formatInt(totals.inStockCount)})` : 'В наличии',
                },
                {
                  id: 'zero',
                  label: totals ? `Нулевые (${formatInt(totals.zeroStockCount)})` : 'Нулевые',
                },
                {
                  id: 'negative',
                  label: totals
                    ? `Отрицательные (${formatInt(totals.negativeStockCount)})`
                    : 'Отрицательные',
                },
                {
                  id: 'unknown',
                  label: totals
                    ? `Неизвестные (${formatInt(totals.unknownStockCount)})`
                    : 'Неизвестные',
                },
                {
                  id: 'mismatch',
                  label: totals
                    ? `Физ. ≠ Учёт. (${formatInt(totals.mismatchCount)})`
                    : 'Физ. ≠ Учёт.',
                },
              ]}
            />

            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={balOnlyDiscrepancies}
                onChange={(e) => {
                  setBalOnlyDiscrepancies(e.target.checked);
                  setBalPage(1);
                }}
                className="rounded border-[var(--border-subtle)] cursor-pointer"
              />
              Только с открытыми расхождениями сверки
            </label>
          </div>

          {balError && (
            <SurfaceCard padding="sm">
              <div className="flex items-center justify-between gap-4">
                <span className="text-[13px] text-[var(--status-error)]">{balError}</span>
                <Button size="sm" onClick={() => void loadBalances()}>
                  Повторить
                </Button>
              </div>
            </SurfaceCard>
          )}

          <DataTable
            headers={
              <>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell>Склад</TableHeadCell>
                <TableHeadCell align="right">Физический</TableHeadCell>
                <TableHeadCell align="right">Учётный (Ledger)</TableHeadCell>
                <TableHeadCell align="right">Расхождение</TableHeadCell>
                <TableHeadCell align="right">Достоверность и сверка</TableHeadCell>
                <TableHeadCell align="right">Действия</TableHeadCell>
              </>
            }
          >
            {balLoading && !balData ? (
              [0, 1, 2, 3, 4, 5].map((idx) => (
                <TableRow key={idx}>
                  <td colSpan={7} className="py-2">
                    <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                  </td>
                </TableRow>
              ))
            ) : !balData || balData.items.length === 0 ? (
              <TableEmptyRow colSpan={7}>
                По выбранным условиям складские остатки не найдены.
              </TableEmptyRow>
            ) : (
              balData.items.map((item: InventoryBalanceListItem) => {
                const unitLabel = formatUnit(item.unit);
                const diffNonZero = !item.isStockUnknown && isNonZeroDecimal(item.diffQty);
                const negative = !item.isStockUnknown && isNegativeDecimal(item.physicalQty);
                const codes = [
                  item.sku ? `арт. ${item.sku}` : null,
                  item.externalCode ? `код ${item.externalCode}` : null,
                  item.primaryBarcode ? `ШК ${item.primaryBarcode}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <TableRow key={item.id}>
                    <td className="py-2 pr-4 max-w-[360px]">
                      <button
                        type="button"
                        onClick={() => handleOpenBalance(item.id)}
                        className="text-left group cursor-pointer w-full"
                      >
                        <div className="text-[13px] font-medium text-[var(--text-primary)] group-hover:underline truncate">
                          {item.productName}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                          {codes || 'Коды не указаны'}
                        </div>
                      </button>
                    </td>
                    <TableCell tone="secondary" className="max-w-[180px] truncate">
                      {item.warehouseName}
                    </TableCell>
                    <TableCell align="right" tabular emphasis>
                      {item.isStockUnknown ? (
                        <StatusText tone="warn">неизвестно</StatusText>
                      ) : (
                        <div className="flex flex-col items-end">
                          <span
                            className={
                              negative
                                ? 'text-[var(--status-error)]'
                                : 'text-[var(--text-primary)]'
                            }
                          >
                            {formatQty(item.physicalQty, unitLabel)}
                          </span>
                          {item.availableQty !== undefined &&
                            item.availableQty !== null &&
                            item.availableQty !== item.physicalQty && (
                              <span className="text-[11px] font-normal text-[var(--text-muted)]">
                                Дост.: {formatQty(item.availableQty, unitLabel)}
                              </span>
                            )}
                        </div>
                      )}
                    </TableCell>
                    <TableCell align="right" tabular tone="secondary">
                      {item.isStockUnknown ? (
                        <span className="text-[var(--text-muted)]">неизвестно</span>
                      ) : (
                        formatQty(item.ledgerQty, unitLabel)
                      )}
                    </TableCell>
                    <TableCell align="right" tabular>
                      {item.isStockUnknown ? (
                        <span className="text-[var(--text-muted)]">н/д</span>
                      ) : diffNonZero ? (
                        <span className="text-[var(--status-warn)] font-medium">
                          {formatSignedQty(item.diffQty, unitLabel)}
                        </span>
                      ) : (
                        <span className="text-[var(--text-muted)]">0</span>
                      )}
                    </TableCell>
                    <TableCell align="right">
                      <div className="flex flex-col items-end">
                        {item.isStockUnknown ? (
                          <StatusText tone="warn">stock_unknown</StatusText>
                        ) : negative ? (
                          <StatusText tone="error">Отрицательный</StatusText>
                        ) : diffNonZero ? (
                          <StatusText tone="warn">Физ. ≠ Учёт.</StatusText>
                        ) : (
                          <StatusText tone="ok">Подтверждён</StatusText>
                        )}
                        {item.openNegativeQueueQty && Number(item.openNegativeQueueQty) > 0 && (
                          <span className="text-[11px] text-[var(--status-error)] tabular-nums">
                            Очередь BR-022: {formatQty(item.openNegativeQueueQty, unitLabel)}
                          </span>
                        )}
                        {item.openDiscrepanciesCount > 0 && (
                          <span className="text-[11px] text-[var(--status-warn)] tabular-nums">
                            Сверка: {formatInt(item.openDiscrepanciesCount)} расх.
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell align="right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleOpenBalance(item.id)}
                        >
                          Остаток
                        </Button>
                        {canOpenProduct && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => handleOpenProductCard(item.productId)}
                            title="Открыть карточку товара"
                          >
                            Товар
                            <ArrowUpRight className="w-3 h-3" strokeWidth={ICON_STROKE} />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>

          <PaginationBar
            page={balData?.pagination.page ?? balPage}
            totalPages={balData?.pagination.totalPages ?? 0}
            pageSize={balPageSize}
            total={balData?.pagination.total ?? 0}
            loading={balLoading}
            onPageChange={setBalPage}
            onPageSizeChange={(next) => {
              setBalPageSize(next);
              setBalPage(1);
            }}
          />
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 2: STOCK MOVEMENTS LOG                                         */}
      {/* ================================================================== */}
      {activeTab === 'movements' && (
        <div className="space-y-4">
          {movProductFilter && (
            <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] text-[12px]">
              <span className="text-[var(--text-secondary)]">
                Фильтр по товару:{' '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {movProductFilter.name}
                </strong>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setMovProductFilter(null);
                  setMovPage(1);
                }}
              >
                <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Сбросить товар
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-2.5">
            <div className="relative flex-1 min-w-[230px] max-w-sm">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                aria-label="Поиск движений по товару, коду, штрихкоду или номеру документа"
                placeholder="Товар, артикул, штрихкод или № документа..."
                value={movQuery}
                onChange={(e) => setMovQuery(e.target.value)}
                className="pl-8 pr-8"
              />
              {movQuery && (
                <button
                  type="button"
                  aria-label="Очистить поиск"
                  onClick={() => setMovQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </button>
              )}
            </div>

            {warehouses.length > 0 && (
              <FieldSelect
                aria-label="Склад"
                value={movWarehouseId}
                onChange={(e) => {
                  setMovWarehouseId(e.target.value);
                  setMovPage(1);
                }}
                className="w-[200px]"
              >
                <option value="">Все склады</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </FieldSelect>
            )}

            <FieldSelect
              aria-label="Тип движения"
              value={movType}
              onChange={(e) => {
                setMovType(e.target.value as StockMovementType | '');
                setMovPage(1);
              }}
              className="w-[215px]"
            >
              <option value="">Все типы операций</option>
              {(summary?.movementTypeCounts ?? []).map((mt) => (
                <option key={mt.movementType} value={mt.movementType}>
                  {movementTypeLabel(mt.movementType)} ({formatInt(mt.count)})
                </option>
              ))}
            </FieldSelect>

            <FieldInput
              aria-label="Дата с"
              type="date"
              value={movDateFrom}
              onChange={(e) => {
                setMovDateFrom(e.target.value);
                setMovPage(1);
              }}
              className="w-[145px]"
            />

            <FieldInput
              aria-label="Дата по"
              type="date"
              value={movDateTo}
              onChange={(e) => {
                setMovDateTo(e.target.value);
                setMovPage(1);
              }}
              className="w-[145px]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <SegmentedTabs<MovementDirectionFilter>
              size="sm"
              value={movDirection}
              onChange={(next) => {
                setMovDirection(next);
                setMovPage(1);
              }}
              options={[
                { id: 'all', label: 'Все направления' },
                { id: 'in', label: 'Приход (+)' },
                { id: 'out', label: 'Расход (−)' },
              ]}
            />

            <div className="flex items-center gap-2">
              <FieldSelect
                aria-label="Сортировка движений"
                size="sm"
                value={movSortBy}
                onChange={(e) => {
                  setMovSortBy(e.target.value as InventoryMovementSortBy);
                  setMovPage(1);
                }}
                className="w-[170px]"
              >
                <option value="occurred_at">По дате операции</option>
                <option value="qty_delta">По количеству</option>
                <option value="product_name">По названию товара</option>
              </FieldSelect>

              <Button
                size="sm"
                onClick={() => {
                  setMovSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                  setMovPage(1);
                }}
              >
                {movSortDir === 'asc' ? (
                  <>
                    <ArrowUp className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Сначала старые
                  </>
                ) : (
                  <>
                    <ArrowDown className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Сначала новые
                  </>
                )}
              </Button>
            </div>
          </div>

          {movError && (
            <SurfaceCard padding="sm">
              <div className="flex items-center justify-between gap-4">
                <span className="text-[13px] text-[var(--status-error)]">{movError}</span>
                <Button size="sm" onClick={() => void loadMovements()}>
                  Повторить
                </Button>
              </div>
            </SurfaceCard>
          )}

          <DataTable
            headers={
              <>
                <TableHeadCell>Дата</TableHeadCell>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell>Склад</TableHeadCell>
                <TableHeadCell>Тип операции</TableHeadCell>
                <TableHeadCell align="right">Количество</TableHeadCell>
                <TableHeadCell>Документ-основание</TableHeadCell>
                <TableHeadCell align="right">Источник</TableHeadCell>
              </>
            }
          >
            {movLoading && !movData ? (
              [0, 1, 2, 3, 4, 5].map((idx) => (
                <TableRow key={idx}>
                  <td colSpan={7} className="py-2">
                    <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                  </td>
                </TableRow>
              ))
            ) : !movData || movData.items.length === 0 ? (
              <TableEmptyRow colSpan={7}>
                По выбранным фильтрам складские движения не найдены.
              </TableEmptyRow>
            ) : (
              movData.items.map((mov: InventoryMovementItem) => {
                const unitLabel = formatUnit(mov.productUnit);
                return (
                  <TableRow key={mov.id}>
                    <TableCell tone="secondary" tabular>
                      {formatDateTime(mov.occurredAt)}
                    </TableCell>
                    <td className="py-2 pr-4 max-w-[300px]">
                      {canOpenProduct ? (
                        <button
                          type="button"
                          onClick={() => handleOpenProductCard(mov.productId)}
                          className="text-left group cursor-pointer w-full"
                        >
                          <div className="text-[13px] text-[var(--text-primary)] group-hover:underline truncate">
                            {mov.productName}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                            {[
                              mov.productSku ? `арт. ${mov.productSku}` : null,
                              mov.productExternalCode ? `код ${mov.productExternalCode}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || mov.productId.slice(0, 8)}
                          </div>
                        </button>
                      ) : (
                        <div className="text-[13px] text-[var(--text-primary)] truncate">
                          {mov.productName}
                        </div>
                      )}
                    </td>
                    <TableCell tone="secondary" className="max-w-[160px] truncate">
                      {mov.warehouseName}
                    </TableCell>
                    <TableCell>
                      <div className="text-[13px] text-[var(--text-primary)]">
                        {movementTypeLabel(mov.movementType)}
                      </div>
                      {mov.externalQtyBefore !== null && mov.externalQtyAfter !== null && (
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          Внеш. {formatQty(mov.externalQtyBefore)} → {formatQty(mov.externalQtyAfter)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell align="right" tabular emphasis>
                      <span
                        className={
                          mov.direction === 'in'
                            ? 'text-[var(--status-ok)]'
                            : 'text-[var(--text-primary)]'
                        }
                      >
                        {formatSignedQty(mov.qtyDelta, unitLabel)}
                      </span>
                    </TableCell>
                    <TableCell tone="secondary">
                      {canOpenDocument && buildDocumentUrl(mov.documentType, mov.documentId) ? (
                        <button
                          type="button"
                          onClick={() => handleOpenDocumentCard(mov.documentType, mov.documentId)}
                          className="text-left group cursor-pointer"
                        >
                          <div className="text-[12px] text-[var(--text-primary)] group-hover:underline">
                            {documentTypeLabel(mov.documentType)}{' '}
                            {mov.documentNumber ? `№ ${mov.documentNumber}` : ''}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {documentStatusLabel(mov.documentStatus)} · открыть документ
                          </div>
                        </button>
                      ) : (
                        <>
                          <div className="text-[12px] text-[var(--text-primary)]">
                            {documentTypeLabel(mov.documentType)}{' '}
                            {mov.documentNumber ? `№ ${mov.documentNumber}` : ''}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {documentStatusLabel(mov.documentStatus)}
                          </div>
                        </>
                      )}
                    </TableCell>
                    <TableCell align="right" tone="muted">
                      <div>{sourceLabel(mov.source)}</div>
                      {movData.costVisible && mov.unitCost !== null && (
                        <div className="text-[11px] tabular-nums">
                          себ. {formatMoney(mov.unitCost)}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>

          <PaginationBar
            page={movData?.pagination.page ?? movPage}
            totalPages={movData?.pagination.totalPages ?? 0}
            pageSize={movPageSize}
            total={movData?.pagination.total ?? 0}
            loading={movLoading}
            onPageChange={setMovPage}
            onPageSizeChange={(next) => {
              setMovPageSize(next);
              setMovPage(1);
            }}
          />
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 3: DISCREPANCIES & BASELINE RECONCILIATION                     */}
      {/* ================================================================== */}
      {activeTab === 'discrepancies' && (
        <div className="space-y-5">
          {/* Active Baseline & Reconciliation overview */}
          <SurfaceCard>
            <div className="space-y-3">
              <SectionTitle
                title="Активный baseline и статус сверки"
                meta={
                  summary?.lastReconciliationAt
                    ? `Последняя сверка: ${formatDateTime(summary.lastReconciliationAt)}`
                    : 'Сверка не выполнялась'
                }
              />
              {baseline ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
                  <ListContainer>
                    <KeyValueRow
                      label="Снимок-основание"
                      value={snapshotTypeLabel(baseline.snapshotType)}
                    />
                    <KeyValueRow
                      label="Источник и дата"
                      value={`${sourceLabel(baseline.source)} · ${formatDateTime(baseline.completedAt)}`}
                    />
                    <KeyValueRow
                      label="Склады в снимке"
                      value={
                        baseline.warehouses.length > 0
                          ? baseline.warehouses.map((w) => w.name).join(', ')
                          : 'н/д'
                      }
                    />
                    {baseline.note && (
                      <KeyValueRow label="Примечание" value={baseline.note} />
                    )}
                  </ListContainer>
                  <ListContainer>
                    <KeyValueRow
                      label="Позиций обработано"
                      value={
                        <span className="tabular-nums font-medium">
                          {formatInt(baseline.processedItemsCount)}
                          {baseline.expectedItemsCount !== null
                            ? ` из ${formatInt(baseline.expectedItemsCount)}`
                            : ''}
                        </span>
                      }
                    />
                    <KeyValueRow
                      label="Подтверждённых (ok)"
                      value={
                        <span className="tabular-nums text-[var(--status-ok)] font-medium">
                          {formatInt(baseline.validItemsCount)}
                        </span>
                      }
                    />
                    <KeyValueRow
                      label="Неизвестных (stock_unknown)"
                      value={
                        <span className="tabular-nums text-[var(--status-warn)] font-medium">
                          {formatInt(baseline.unknownStockItemsCount)}
                        </span>
                      }
                      meta={`Пропущено: ${formatInt(baseline.missingItemsCount)} · Ошибок: ${formatInt(baseline.errorItemsCount)}`}
                    />
                    <KeyValueRow
                      label="Политика обработки"
                      value={
                        <span className="text-[12px] text-[var(--text-secondary)]">
                          Только просмотр — остатки и история не исправляются автоматически
                        </span>
                      }
                    />
                  </ListContainer>
                </div>
              ) : (
                <p className="text-[13px] text-[var(--text-muted)]">
                  Активный базовый снимок остатков в PostgreSQL не найден.
                </p>
              )}
            </div>
          </SurfaceCard>

          {discProductFilter && (
            <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] text-[12px]">
              <span className="text-[var(--text-secondary)]">
                Фильтр по товару:{' '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {discProductFilter.name}
                </strong>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDiscProductFilter(null);
                  setDiscPage(1);
                }}
              >
                <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Сбросить товар
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[230px] max-w-sm">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                aria-label="Поиск расхождений по товару, коду или причине"
                placeholder="Поиск по товару, артикулу, коду..."
                value={discQuery}
                onChange={(e) => setDiscQuery(e.target.value)}
                className="pl-8 pr-8"
              />
              {discQuery && (
                <button
                  type="button"
                  aria-label="Очистить поиск"
                  onClick={() => setDiscQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </button>
              )}
            </div>

            {warehouses.length > 0 && (
              <FieldSelect
                aria-label="Склад"
                value={discWarehouseId}
                onChange={(e) => {
                  setDiscWarehouseId(e.target.value);
                  setDiscPage(1);
                }}
                className="w-[200px]"
              >
                <option value="">Все склады</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </FieldSelect>
            )}

            <FieldSelect
              aria-label="Тип расхождения"
              value={discCause}
              onChange={(e) => {
                setDiscCause(e.target.value);
                setDiscPage(1);
              }}
              className="w-[245px]"
            >
              <option value="all">Все типы расхождений</option>
              {(summary?.discrepancyCauseCounts ?? []).map((c) => (
                <option key={c.probableCause} value={c.probableCause}>
                  {discrepancyCauseInfo(c.probableCause).title} ({formatInt(c.totalCount)})
                </option>
              ))}
            </FieldSelect>

            <FieldSelect
              aria-label="Статус расхождения"
              value={discStatus}
              onChange={(e) => {
                setDiscStatus(e.target.value as InventoryDiscrepancyStatus | 'all');
                setDiscPage(1);
              }}
              className="w-[155px]"
            >
              <option value="all">Все статусы</option>
              <option value="open">Открыто</option>
              <option value="in_review">На проверке</option>
              <option value="resolved">Решено</option>
              <option value="ignored">Игнорируется</option>
            </FieldSelect>

            <FieldSelect
              aria-label="Критичность"
              value={discSeverity}
              onChange={(e) => {
                setDiscSeverity(e.target.value as InventoryDiscrepancySeverity | 'all');
                setDiscPage(1);
              }}
              className="w-[155px]"
            >
              <option value="all">Любая важность</option>
              <option value="critical">Критичное</option>
              <option value="warning">Предупреждение</option>
              <option value="info">Инфо</option>
            </FieldSelect>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <FieldSelect
              aria-label="Сортировка расхождений"
              size="sm"
              value={discSortBy}
              onChange={(e) => {
                setDiscSortBy(e.target.value as InventoryDiscrepancySortBy);
                setDiscPage(1);
              }}
              className="w-[190px]"
            >
              <option value="detected_at">По дате обнаружения</option>
              <option value="deficit_abs">По величине отклонения</option>
              <option value="product_name">По названию товара</option>
              <option value="status">По статусу</option>
            </FieldSelect>

            <Button
              size="sm"
              onClick={() => {
                setDiscSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                setDiscPage(1);
              }}
            >
              {discSortDir === 'asc' ? (
                <>
                  <ArrowUp className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  По возр.
                </>
              ) : (
                <>
                  <ArrowDown className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  По убыв.
                </>
              )}
            </Button>
          </div>

          {discError && (
            <SurfaceCard padding="sm">
              <div className="flex items-center justify-between gap-4">
                <span className="text-[13px] text-[var(--status-error)]">{discError}</span>
                <Button size="sm" onClick={() => void loadDiscrepancies()}>
                  Повторить
                </Button>
              </div>
            </SurfaceCard>
          )}

          <DataTable
            headers={
              <>
                <TableHeadCell>Тип и описание</TableHeadCell>
                <TableHeadCell>Товар и склад</TableHeadCell>
                <TableHeadCell align="right">Ожидалось / Факт</TableHeadCell>
                <TableHeadCell align="right">Отклонение</TableHeadCell>
                <TableHeadCell>Связанное движение / документ</TableHeadCell>
                <TableHeadCell align="right">Статус и дата</TableHeadCell>
              </>
            }
          >
            {discLoading && !discData ? (
              [0, 1, 2, 3, 4, 5].map((idx) => (
                <TableRow key={idx}>
                  <td colSpan={6} className="py-2">
                    <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                  </td>
                </TableRow>
              ))
            ) : !discData || discData.items.length === 0 ? (
              <TableEmptyRow colSpan={6}>
                По выбранным фильтрам расхождения не найдены.
              </TableEmptyRow>
            ) : (
              discData.items.map((disc: InventoryDiscrepancyItem) => {
                const cause = discrepancyCauseInfo(disc.probableCause);
                const st = discrepancyStatusInfo(disc.status);
                const unitLabel = formatUnit(disc.productUnit);
                const isArchivedProduct =
                  !disc.productIsActive || disc.productIsDeletedExternally;

                return (
                  <TableRow key={disc.id}>
                    <td className="py-2 pr-4 max-w-[270px]">
                      <div className="text-[13px] font-medium text-[var(--text-primary)]">
                        {cause.title}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {discrepancyStreamLabel(disc.stream)}
                        {disc.resolutionNote ? ` · ${disc.resolutionNote}` : ''}
                      </div>
                    </td>
                    <td className="py-2 pr-4 max-w-[300px]">
                      {canOpenProduct ? (
                        <button
                          type="button"
                          onClick={() => handleOpenProductCard(disc.productId)}
                          className="text-left group cursor-pointer w-full"
                        >
                          <div className="text-[13px] text-[var(--text-primary)] group-hover:underline truncate">
                            {disc.productName}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] truncate">
                            {disc.warehouseName}
                            {isArchivedProduct ? ' · Архивный товар' : ''}
                          </div>
                        </button>
                      ) : (
                        <div>
                          <div className="text-[13px] text-[var(--text-primary)] truncate">
                            {disc.productName}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] truncate">
                            {disc.warehouseName}
                          </div>
                        </div>
                      )}
                    </td>
                    <TableCell align="right" tabular tone="secondary">
                      <div>Ожид.: {formatQty(disc.expectedQty, unitLabel)}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        Факт: {formatQty(disc.actualQty, unitLabel)}
                      </div>
                    </TableCell>
                    <TableCell align="right" tabular emphasis>
                      <span className="text-[var(--status-warn)]">
                        {formatSignedQty(disc.deficitQty, unitLabel)}
                      </span>
                    </TableCell>
                    <td className="py-2 pr-4 max-w-[260px]">
                      {disc.relatedMovement ? (
                        <div>
                          <div className="text-[12px] text-[var(--text-primary)]">
                            {movementTypeLabel(disc.relatedMovement.movementType)}{' '}
                            ({formatSignedQty(disc.relatedMovement.qtyDelta)})
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {formatDateTime(disc.relatedMovement.occurredAt)} ·{' '}
                            {canOpenDocument &&
                            buildDocumentUrl(
                              disc.relatedMovement.documentType,
                              disc.relatedMovement.documentId,
                            ) ? (
                              <button
                                type="button"
                                onClick={() =>
                                  handleOpenDocumentCard(
                                    disc.relatedMovement!.documentType,
                                    disc.relatedMovement!.documentId,
                                  )
                                }
                                className="text-[var(--text-primary)] hover:underline cursor-pointer"
                              >
                                {documentTypeLabel(disc.relatedMovement.documentType)}{' '}
                                {disc.relatedMovement.documentNumber
                                  ? `№ ${disc.relatedMovement.documentNumber}`
                                  : 'Открыть документ'}
                              </button>
                            ) : (
                              <span>
                                {documentTypeLabel(disc.relatedMovement.documentType)}{' '}
                                {disc.relatedMovement.documentNumber
                                  ? `№ ${disc.relatedMovement.documentNumber}`
                                  : disc.relatedMovement.documentId.slice(0, 8)}
                              </span>
                            )}
                          </div>
                          {disc.relatedMovement.externalQtyBefore !== null &&
                            disc.relatedMovement.externalQtyAfter !== null && (
                              <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                Внеш.: {formatQty(disc.relatedMovement.externalQtyBefore)} →{' '}
                                {formatQty(disc.relatedMovement.externalQtyAfter)}
                              </div>
                            )}
                        </div>
                      ) : (
                        <div className="text-[12px] text-[var(--text-muted)]">
                          Сверка physical vs ledger (baseline)
                        </div>
                      )}
                    </td>
                    <TableCell align="right">
                      <div className="flex flex-col items-end gap-1">
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {formatDateTime(disc.detectedAt)}
                        </span>
                        {canWriteInventory && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setReviewDiscrepancy(disc)}
                          >
                            Разобрать
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>

          <PaginationBar
            page={discData?.pagination.page ?? discPage}
            totalPages={discData?.pagination.totalPages ?? 0}
            pageSize={discPageSize}
            total={discData?.pagination.total ?? 0}
            loading={discLoading}
            onPageChange={setDiscPage}
            onPageSizeChange={(next) => {
              setDiscPageSize(next);
              setDiscPage(1);
            }}
          />
        </div>
      )}

      {/* Stage 3C Operational Modals */}
      {createReceiptOpen && (
        <PurchaseReceiptFormModal
          mode="create"
          warehouses={erpWarehouses}
          suppliers={erpSuppliers}
          onClose={() => setCreateReceiptOpen(false)}
          onSaved={(saved) => {
            setCreateReceiptOpen(false);
            handleWarehouseMutation();
            handleOpenWarehouseDoc('purchase_receipt', saved.id);
          }}
        />
      )}

      {editorState && (
        <WarehouseDocumentEditorModal
          operationKind={editorState.kind}
          existingDraft={editorState.draft ?? null}
          warehouses={erpWarehouses}
          onWarehousesUpdated={setErpWarehouses}
          onClose={() => setEditorState(null)}
          onSaved={(doc) => {
            setEditorState(null);
            handleWarehouseMutation();
            handleOpenWarehouseDoc(doc.docType, doc.id);
          }}
        />
      )}

      <StoreWriteOffModal
        open={quickWriteOffOpen}
        initialWarehouses={erpWarehouses}
        onClose={() => setQuickWriteOffOpen(false)}
        onCompleted={handleWarehouseMutation}
      />

      {reviewDiscrepancy && (
        <DiscrepancyReviewModal
          discrepancy={reviewDiscrepancy}
          onClose={() => setReviewDiscrepancy(null)}
          onSaved={() => {
            void loadSummary();
            void loadDiscrepancies();
          }}
        />
      )}
    </div>
  );
}
