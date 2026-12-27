import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCcw, Search, X } from 'lucide-react';
import type {
  CashShiftDto,
  FiscalReceiptDto,
  PosCheckoutResultDto,
  PosOperationFiscalFilter,
  PosOperationListItemDto,
  PosPaymentMethod,
  ReturnableSaleDetailDto,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  Divider,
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
import { apiClient, ApiClientError } from '../../services/api.ts';
import {
  ATTEMPT_STATE_META,
  FISCAL_STATUS_META,
  formatDateTimeRu,
  formatMoneyRu,
  makeIdempotencyKey,
  OPERATIONAL_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  RECEIPT_KIND_LABELS,
} from './posFormatters.ts';

interface PosOperationsTabProps {
  activeShift: CashShiftDto | null;
  hasActiveKkt: boolean;
  canOperatePos: boolean;
  canReadFiscal: boolean;
  onDataChanged: () => Promise<void>;
}

const FISCAL_FILTER_OPTIONS: Array<{ value: PosOperationFiscalFilter; label: string }> = [
  { value: 'all', label: 'Все фискальные статусы' },
  { value: 'fiscalized', label: 'Фискализированы' },
  { value: 'not_started', label: 'Без ККТ' },
  { value: 'failed', label: 'Ошибки фискализации' },
  { value: 'unknown_outcome', label: 'Неизвестный исход' },
  { value: 'requires_reconciliation', label: 'Требуют сверки' },
  { value: 'blocked_validation', label: 'Заблокированы проверкой' },
  { value: 'not_required', label: 'Не требуется (НПД)' },
];

export function PosOperationsTab({
  activeShift,
  hasActiveKkt,
  canOperatePos,
  canReadFiscal,
  onDataChanged,
}: PosOperationsTabProps) {
  const [fiscalFilter, setFiscalFilter] = useState<PosOperationFiscalFilter>('all');
  const [docTypeFilter, setDocTypeFilter] = useState<'all' | 'sale' | 'return'>('all');
  const [onlyCurrentShift, setOnlyCurrentShift] = useState<boolean>(() => Boolean(activeShift));
  const [expandedDocKey, setExpandedDocKey] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<PosOperationListItemDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Return modal/drawer state
  const [returnableSale, setReturnableSale] = useState<ReturnableSaleDetailDto | null>(null);
  const [returnLoading, setReturnLoading] = useState(false);
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({});
  const [returnRestockDecisions, setReturnRestockDecisions] = useState<
    Record<string, 'restock' | 'write_off' | 'no_stock_effect'>
  >({});
  const [refundMethod, setRefundMethod] = useState<PosPaymentMethod>('cash');
  const [returnReasonCode, setReturnReasonCode] = useState<
    'defective' | 'wrong_size' | 'not_as_described' | 'changed_mind' | 'damaged_in_transit' | 'warranty' | 'other'
  >('changed_mind');
  const [returnReasonNote, setReturnReasonNote] = useState('');
  const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnResult, setReturnResult] = useState<PosCheckoutResultDto | null>(null);

  // Fiscal receipt detail drawer
  const [inspectedReceipt, setInspectedReceipt] = useState<FiscalReceiptDto | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [dispatchingDocId, setDispatchingDocId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const loadOperations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.listPosOperations({
        fiscalFilter,
        documentType: docTypeFilter,
        cashShiftId: onlyCurrentShift && activeShift ? activeShift.id : undefined,
        search,
        limit: 80,
      });
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить POS-операции');
    } finally {
      setLoading(false);
    }
  }, [fiscalFilter, docTypeFilter, onlyCurrentShift, activeShift, search]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadOperations();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [loadOperations]);

  const openReturnDrawer = async (saleId: string) => {
    setReturnError(null);
    setReturnResult(null);
    setReturnLoading(true);
    try {
      const detail = await apiClient.getPosReturnableSale(saleId);
      setReturnableSale(detail);
      const qtyInit: Record<string, string> = {};
      const restockInit: Record<string, 'restock' | 'write_off' | 'no_stock_effect'> = {};
      for (const item of detail.items) {
        qtyInit[item.saleItemId] = Number.parseFloat(item.remainingQty) > 0 ? item.remainingQty : '0';
        restockInit[item.saleItemId] = 'restock';
      }
      setReturnQuantities(qtyInit);
      setReturnRestockDecisions(restockInit);
      setReturnReasonNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить позиции продажи для возврата');
    } finally {
      setReturnLoading(false);
    }
  };

  const selectedReturnTotal = useMemo(() => {
    if (!returnableSale) return 0;
    let total = 0;
    for (const item of returnableSale.items) {
      const q = Number.parseFloat((returnQuantities[item.saleItemId] ?? '0').replace(',', '.'));
      if (Number.isFinite(q) && q > 0) {
        total += q * (Number.parseFloat(item.effectiveUnitPrice) || 0);
      }
    }
    return total;
  }, [returnableSale, returnQuantities]);

  const submitReturn = async () => {
    if (!returnableSale) return;
    if (!activeShift) {
      setReturnError('Для оформления возврата через POS откройте кассовую смену.');
      return;
    }

    const lines = returnableSale.items
      .map((item) => {
        const qtyNum = Number.parseFloat((returnQuantities[item.saleItemId] ?? '0').replace(',', '.'));
        if (!Number.isFinite(qtyNum) || qtyNum <= 0 || !item.productId) return null;
        return {
          originalSaleItemId: item.saleItemId,
          productId: item.productId,
          qty: qtyNum.toString(),
          unitPrice: item.effectiveUnitPrice,
          itemCondition: 'sellable' as const,
          restockDecision: returnRestockDecisions[item.saleItemId] ?? 'restock',
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (lines.length === 0) {
      setReturnError('Укажите количество больше 0 хотя бы для одной возвращаемой позиции.');
      return;
    }

    setReturnSubmitting(true);
    setReturnError(null);
    try {
      const result = await apiClient.checkoutPosReturn({
        cashShiftId: activeShift.id,
        originalSaleId: returnableSale.saleId,
        customerId: returnableSale.customer?.id ?? null,
        refundPayments: [
          {
            paymentMethod: refundMethod,
            amount: selectedReturnTotal.toFixed(2),
          },
        ],
        lines,
        reasonCode: returnReasonCode,
        reasonNote: returnReasonNote.trim() || null,
        requiresElectronicReceipt: false,
        idempotencyKey: makeIdempotencyKey(`pos-return-${returnableSale.saleId}`),
      });
      setReturnResult(result);
      setReturnableSale(null);
      await loadOperations();
      await onDataChanged();
    } catch (err) {
      setReturnError(
        err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка возврата',
      );
    } finally {
      setReturnSubmitting(false);
    }
  };

  const inspectReceipt = async (receiptId: string) => {
    setInspectLoading(true);
    try {
      const res = await apiClient.getFiscalReceiptDetail(receiptId);
      setInspectedReceipt(res.receipt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить фискальный чек');
    } finally {
      setInspectLoading(false);
    }
  };

  const dispatchExistingDocument = async (row: PosOperationListItemDto) => {
    if (!activeShift) {
      setError('Откройте кассовую смену для отправки чека в ККТ.');
      return;
    }
    setDispatchingDocId(row.documentId);
    setActionMessage(null);
    setError(null);
    try {
      const res = await apiClient.dispatchPosFiscal({
        documentType: row.documentType,
        documentId: row.documentId,
        cashShiftId: activeShift.id,
        settlementState: 'full_settlement',
        requiresElectronicReceipt: false,
        idempotencyKey: makeIdempotencyKey(`fiscal-dispatch-${row.documentId}`),
      });
      setActionMessage(
        res.fiscalNotice ??
          `Статус фискализации ${row.documentNumber}: ${FISCAL_STATUS_META[res.receipt.fiscalStatus].label}`,
      );
      await loadOperations();
      await onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось запустить фискализацию документа');
    } finally {
      setDispatchingDocId(null);
    }
  };

  return (
    <div className="space-y-4">
      {returnResult && (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[var(--text-primary)]">
                  Возврат {returnResult.documentNumber} проведён ({formatMoneyRu(returnResult.totalAmount)})
                </span>
                <StatusText tone={FISCAL_STATUS_META[returnResult.fiscalStatus].tone}>
                  {FISCAL_STATUS_META[returnResult.fiscalStatus].label}
                </StatusText>
              </div>
              {returnResult.fiscalNotice && (
                <p className="text-[12px] text-[var(--text-secondary)]">
                  {returnResult.fiscalNotice}
                </p>
              )}
            </div>
            <Button variant="ghost" size="sm" onClick={() => setReturnResult(null)}>
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </SurfaceCard>
      )}

      {actionMessage && (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="flex items-center justify-between gap-3 text-[12.5px] text-[var(--text-primary)]">
            <span>{actionMessage}</span>
            <Button variant="ghost" size="sm" onClick={() => setActionMessage(null)}>
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </SurfaceCard>
      )}

      {error && (
        <div className="p-3 rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] text-[var(--status-error)] text-[12.5px]">
          {error}
        </div>
      )}

      {/* Filters */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-[200px] relative">
            <Search
              className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={ICON_STROKE}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Товар, номер чека или покупатель..."
              className="w-full h-9 pl-8 pr-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[13px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>
          {activeShift && (
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[#F5F6F8] p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setOnlyCurrentShift(true)}
                className={`h-8 px-3 rounded-md text-[12.5px] font-medium transition-colors cursor-pointer ${
                  onlyCurrentShift
                    ? 'bg-white text-[#111315] shadow-sm'
                    : 'text-[#6B7280] hover:text-[#111315]'
                }`}
              >
                Смена №{activeShift.shiftNumber}
              </button>
              <button
                type="button"
                onClick={() => setOnlyCurrentShift(false)}
                className={`h-8 px-3 rounded-md text-[12.5px] font-medium transition-colors cursor-pointer ${
                  !onlyCurrentShift
                    ? 'bg-white text-[#111315] shadow-sm'
                    : 'text-[#6B7280] hover:text-[#111315]'
                }`}
              >
                Все
              </button>
            </div>
          )}
          <div className="w-[152px] shrink-0">
            <FieldSelect
              size="sm"
              value={docTypeFilter}
              onChange={(e) => setDocTypeFilter(e.target.value as 'all' | 'sale' | 'return')}
            >
              <option value="all">Все операции</option>
              <option value="sale">Продажи</option>
              <option value="return">Возвраты</option>
            </FieldSelect>
          </div>
          {(hasActiveKkt || fiscalFilter !== 'all') && (
            <div className="w-[176px] shrink-0">
              <FieldSelect
                size="sm"
                value={fiscalFilter}
                onChange={(e) => setFiscalFilter(e.target.value as PosOperationFiscalFilter)}
              >
                {FISCAL_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </FieldSelect>
            </div>
          )}
          <Button variant="secondary" size="sm" onClick={() => void loadOperations()}>
            Обновить
          </Button>
        </div>

        {/* Summary strip */}
        {!loading && items.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[12px] text-[var(--text-muted)] tabular-nums">
            <span>
              {onlyCurrentShift && activeShift ? `За смену №${activeShift.shiftNumber}` : 'Найдено'}:{' '}
              <strong className="text-[var(--text-primary)] font-semibold">{items.length}</strong> опер.
            </span>
            <span>
              Продажи:{' '}
              <strong className="text-[var(--text-primary)] font-semibold">
                {formatMoneyRu(
                  items
                    .filter((x) => x.documentType === 'sale')
                    .reduce((acc, x) => acc + (Number.parseFloat(x.totalAmount) || 0), 0),
                )}
              </strong>
              {items.some((x) => x.documentType === 'return') && (
                <>
                  {' · '}Возвраты:{' '}
                  <strong className="text-rose-600 font-semibold">
                    −
                    {formatMoneyRu(
                      items
                        .filter((x) => x.documentType === 'return')
                        .reduce((acc, x) => acc + (Number.parseFloat(x.totalAmount) || 0), 0),
                    )}
                  </strong>
                </>
              )}
            </span>
          </div>
        )}
      </div>

      {/* Clean full-width operations list (zero horizontal scroll, shows sold products) */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-white divide-y divide-[#F1F2F4] overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="py-10 text-center text-[13px] text-[var(--text-muted)]">
            Загрузка операций...
          </div>
        ) : items.length === 0 ? (
          <div className="py-10 text-center text-[13px] text-[var(--text-muted)] space-y-2">
            <div>
              {onlyCurrentShift && activeShift
                ? `В смене №${activeShift.shiftNumber} продаж и возвратов пока нет.`
                : 'Операции по выбранному фильтру не найдены.'}
            </div>
            {onlyCurrentShift && activeShift && (
              <button
                type="button"
                onClick={() => setOnlyCurrentShift(false)}
                className="text-[12.5px] font-medium text-sky-600 hover:underline cursor-pointer"
              >
                Показать все операции
              </button>
            )}
          </div>
        ) : (
          items.map((row) => {
            const docKey = `${row.documentType}-${row.documentId}`;
            const isExpanded = expandedDocKey === docKey;
            const fMeta = FISCAL_STATUS_META[row.fiscalStatus];
            const rowItems = row.itemsPreview ?? [];
            const totalItemsCount = row.itemsCount ?? rowItems.length;
            const payLabel =
              row.paymentMethodSummary && row.paymentMethodSummary in PAYMENT_METHOD_LABELS
                ? PAYMENT_METHOD_LABELS[row.paymentMethodSummary as PosPaymentMethod]
                : row.paymentMethodSummary === 'mixed'
                  ? 'Раздельная'
                  : null;
            const showFiscalBadge =
              hasActiveKkt ||
              row.fiscalStatus === 'failed' ||
              row.fiscalStatus === 'failed_before_dispatch' ||
              row.fiscalStatus === 'unknown_outcome' ||
              row.fiscalStatus === 'fiscalized';
            const showCustomer = Boolean(row.customerName && row.customerName.trim().length > 0);
            const fmtQty = (raw: string) => {
              const n = Number.parseFloat(raw);
              if (!Number.isFinite(n)) return raw;
              return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, '');
            };

            return (
              <div key={docKey} className="hover:bg-[#FAFBFD] transition-colors">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setExpandedDocKey((prev) => (prev === docKey ? null : docKey))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setExpandedDocKey((prev) => (prev === docKey ? null : docKey));
                    }
                  }}
                  className="px-4 py-3 space-y-2 cursor-pointer"
                >
                  {/* Top row: metadata left | total + actions right */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] min-w-0">
                      <StatusText tone={row.documentType === 'sale' ? 'ok' : 'info'}>
                        {row.documentType === 'sale' ? 'Продажа' : 'Возврат'}
                      </StatusText>
                      <span className="font-semibold text-[#111315] tabular-nums">
                        {row.documentNumber}
                      </span>
                      <span className="text-[var(--text-muted)] tabular-nums">
                        {formatDateTimeRu(row.documentDate)}
                      </span>
                      {payLabel && (
                        <span className="text-[#4B5563]">· {payLabel}</span>
                      )}
                      {showCustomer && (
                        <span
                          className="text-[#4B5563] truncate max-w-[180px]"
                          title={row.customerName ?? undefined}
                        >
                          · {row.customerName}
                        </span>
                      )}
                      {showFiscalBadge && (
                        <StatusText tone={fMeta.tone}>{fMeta.label}</StatusText>
                      )}
                    </div>

                    <div
                      className="flex items-center gap-2 shrink-0 ml-auto"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div
                        className={`text-[15px] font-bold tabular-nums whitespace-nowrap ${
                          row.documentType === 'return' ? 'text-rose-600' : 'text-[#111315]'
                        }`}
                      >
                        {row.documentType === 'return' ? '−' : ''}
                        {formatMoneyRu(row.totalAmount)}
                      </div>
                      {row.documentType === 'sale' &&
                        row.operationalStatus === 'posted' &&
                        canOperatePos && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={returnLoading}
                            onClick={() => void openReturnDrawer(row.documentId)}
                          >
                            <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            Возврат
                          </Button>
                        )}
                      {row.fiscalReceiptId && canReadFiscal && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={inspectLoading}
                          onClick={() => void inspectReceipt(row.fiscalReceiptId!)}
                        >
                          Чек
                        </Button>
                      )}
                      {hasActiveKkt &&
                        row.fiscalStatus === 'not_started' &&
                        row.operationalStatus === 'posted' &&
                        activeShift && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={dispatchingDocId === row.documentId}
                            onClick={() => void dispatchExistingDocument(row)}
                          >
                            Фискализировать
                          </Button>
                        )}
                    </div>
                  </div>

                  {/* Bottom row: full-width sold products list aligned right under the total */}
                  {rowItems.length > 0 ? (
                    <div className="pt-1 border-t border-[#F3F4F6] text-[13px] leading-[1.45] text-[#1F2937] space-y-0.5">
                      {(isExpanded ? rowItems : rowItems.slice(0, 2)).map((it, idx) => (
                        <div key={idx} className="flex items-baseline justify-between gap-4">
                          <span className={isExpanded ? 'min-w-0' : 'min-w-0 truncate'}>
                            {it.productName}{' '}
                            <span className="text-[#6B7280] tabular-nums whitespace-nowrap">
                              × {fmtQty(it.qty)}
                            </span>
                          </span>
                          <span className="text-[12.5px] text-[#6B7280] tabular-nums shrink-0 whitespace-nowrap">
                            {formatMoneyRu(it.lineTotal)}
                          </span>
                        </div>
                      ))}
                      {!isExpanded && totalItemsCount > 2 && (
                        <div className="text-[11.5px] text-sky-600 font-medium pt-0.5">
                          + ещё {totalItemsCount - 2} поз. (нажмите, чтобы раскрыть)
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Позиции не указаны
                    </div>
                  )}

                  {row.latestErrorMessage && (
                    <div className="text-[11.5px] text-[var(--status-error)]">
                      {row.latestErrorMessage}
                    </div>
                  )}
                  {isExpanded && row.fnNumber && row.fdNumber && (
                    <div className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                      ФН {row.fnNumber} · ФД {row.fdNumber} · ФПД {row.fpdCode ?? '—'}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Return Checkout Drawer */}
      {returnableSale && (
        <SurfaceCard variant="elevated" className="space-y-3 border-[var(--border-strong)]">
          <SectionTitle
            title={`Оформление возврата по продаже ${returnableSale.saleNumber}`}
            meta={`Исходная сумма: ${formatMoneyRu(returnableSale.totalAmount)}`}
            action={
              <Button variant="ghost" size="sm" onClick={() => setReturnableSale(null)}>
                <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
              </Button>
            }
          />
          <p className="text-[12px] text-[var(--text-secondary)]">
            {hasActiveKkt
              ? 'Возврат использует зафиксированные налоговые параметры исходной продажи. Допускается полный и частичный возврат в пределах оставшегося количества и суммы.'
              : 'Возврат вернёт товар на склад и зафиксирует возврат средств по текущей смене в режиме без ККТ. Допускается полный и частичный возврат.'}
          </p>

          <DataTable
            headers={
              <>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell align="right">Продано</TableHeadCell>
                <TableHeadCell align="right">Доступно к возврату</TableHeadCell>
                <TableHeadCell align="right">Цена</TableHeadCell>
                <TableHeadCell align="right">К возврату</TableHeadCell>
                <TableHeadCell>Действие со складом</TableHeadCell>
              </>
            }
          >
            {returnableSale.items.map((item) => {
              const rem = Number.parseFloat(item.remainingQty) || 0;
              return (
                <TableRow key={item.saleItemId}>
                  <TableCell emphasis>
                    <div className="truncate max-w-[240px]">{item.productName}</div>
                    {item.sku && (
                      <div className="text-[11px] text-[var(--text-muted)]">{item.sku}</div>
                    )}
                  </TableCell>
                  <TableCell align="right" tabular tone="secondary">
                    {item.soldQty}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {item.remainingQty}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {formatMoneyRu(item.effectiveUnitPrice)}
                  </TableCell>
                  <TableCell align="right">
                    <input
                      type="number"
                      step="1"
                      min="0"
                      max={rem}
                      disabled={rem <= 0}
                      value={returnQuantities[item.saleItemId] ?? '0'}
                      onChange={(e) =>
                        setReturnQuantities((prev) => ({
                          ...prev,
                          [item.saleItemId]: e.target.value,
                        }))
                      }
                      className="w-20 h-7 px-2 text-right rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12px] tabular-nums"
                    />
                  </TableCell>
                  <TableCell>
                    <FieldSelect
                      size="sm"
                      value={returnRestockDecisions[item.saleItemId] ?? 'restock'}
                      onChange={(e) =>
                        setReturnRestockDecisions((prev) => ({
                          ...prev,
                          [item.saleItemId]: e.target.value as
                            | 'restock'
                            | 'write_off'
                            | 'no_stock_effect',
                        }))
                      }
                    >
                      <option value="restock">Вернуть на склад</option>
                      <option value="write_off">Списать (брак)</option>
                      <option value="no_stock_effect">Без движения склада</option>
                    </FieldSelect>
                  </TableCell>
                </TableRow>
              );
            })}
          </DataTable>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <FieldSelect
              label="Способ возврата средств"
              size="sm"
              value={refundMethod}
              onChange={(e) => setRefundMethod(e.target.value as PosPaymentMethod)}
            >
              {(['cash', 'card', 'sbp'] as const).map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              label="Причина возврата"
              size="sm"
              value={returnReasonCode}
              onChange={(e) =>
                setReturnReasonCode(
                  e.target.value as typeof returnReasonCode,
                )
              }
            >
              <option value="changed_mind">Не подошёл / передумал</option>
              <option value="defective">Брак / дефект</option>
              <option value="wrong_size">Неверный размер</option>
              <option value="not_as_described">Не соответствует описанию</option>
              <option value="warranty">Гарантийный случай</option>
              <option value="other">Иная причина</option>
            </FieldSelect>
            <FieldInput
              label="Комментарий"
              size="sm"
              value={returnReasonNote}
              onChange={(e) => setReturnReasonNote(e.target.value)}
              placeholder="Детали возврата"
            />
          </div>

          {returnError && (
            <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] text-[var(--status-error)] text-[12px]">
              {returnError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-[14px] font-medium tabular-nums">
              Итого к возврату: {formatMoneyRu(selectedReturnTotal)}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setReturnableSale(null)}>
                Отмена
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={returnSubmitting || selectedReturnTotal <= 0 || !activeShift}
                onClick={submitReturn}
              >
                {returnSubmitting
                  ? 'Проведение возврата...'
                  : hasActiveKkt
                    ? 'Провести возврат и фискализировать'
                    : 'Провести возврат'}
              </Button>
            </div>
          </div>
        </SurfaceCard>
      )}

      {/* Fiscal Receipt Inspector */}
      {inspectedReceipt && (
        <SurfaceCard variant="elevated" className="space-y-3 border-[var(--border-strong)]">
          <SectionTitle
            title={`Фискальный чек (${RECEIPT_KIND_LABELS[inspectedReceipt.receiptKind]})`}
            meta={`Документ: ${inspectedReceipt.documentNumber ?? inspectedReceipt.documentId}`}
            action={
              <Button variant="ghost" size="sm" onClick={() => setInspectedReceipt(null)}>
                <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
              </Button>
            }
          />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[12.5px]">
            <div>
              <div className="text-[var(--text-muted)]">Статус</div>
              <div className="mt-0.5">
                <StatusText tone={FISCAL_STATUS_META[inspectedReceipt.fiscalStatus].tone}>
                  {FISCAL_STATUS_META[inspectedReceipt.fiscalStatus].label}
                </StatusText>
              </div>
            </div>
            <div className="tabular-nums">
              <div className="text-[var(--text-muted)]">Сумма</div>
              <div className="font-medium mt-0.5">{formatMoneyRu(inspectedReceipt.totalAmount)}</div>
            </div>
            <div className="tabular-nums">
              <div className="text-[var(--text-muted)]">ФН / ФД / ФПД</div>
              <div className="mt-0.5">
                {inspectedReceipt.fnNumber
                  ? `${inspectedReceipt.fnNumber} / ${inspectedReceipt.fdNumber ?? '—'} / ${inspectedReceipt.fpdCode ?? '—'}`
                  : 'Не присвоены'}
              </div>
            </div>
            <div className="tabular-nums">
              <div className="text-[var(--text-muted)]">РНМ ККТ</div>
              <div className="mt-0.5">{inspectedReceipt.kktRnm ?? '—'}</div>
            </div>
          </div>
          <Divider />
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
              Попытки отправки (Transactional Outbox: {inspectedReceipt.attempts.length})
            </div>
            {inspectedReceipt.attempts.length === 0 ? (
              <div className="text-[12px] text-[var(--text-muted)]">
                Отправка в ККТ не выполнялась.
              </div>
            ) : (
              inspectedReceipt.attempts.map((a) => (
                <div
                  key={a.id}
                  className="p-2 rounded-[var(--radius-sm)] border border-[var(--border-hairline)] text-[12px] flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium tabular-nums">Попытка #{a.attemptNo}</span>
                    <StatusText tone={ATTEMPT_STATE_META[a.dispatchState].tone}>
                      {ATTEMPT_STATE_META[a.dispatchState].label}
                    </StatusText>
                    <span className="text-[var(--text-muted)]">{a.adapterType}</span>
                  </div>
                  <div className="text-[var(--text-secondary)]">
                    {a.errorMessage ?? a.reconciliationNote ?? formatDateTimeRu(a.createdAt)}
                  </div>
                </div>
              ))
            )}
          </div>
        </SurfaceCard>
      )}
    </div>
  );
}
