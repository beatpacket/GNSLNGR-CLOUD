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
  PAYMENT_METHOD_LABELS,
  RECEIPT_KIND_LABELS,
} from './posFormatters.ts';

interface PosOperationsTabProps {
  activeShift: CashShiftDto | null;
  canOperatePos: boolean;
  canReadFiscal: boolean;
  onDataChanged: () => Promise<void>;
}

const FISCAL_FILTER_OPTIONS: Array<{ value: PosOperationFiscalFilter; label: string }> = [
  { value: 'all', label: 'Все фискальные статусы' },
  { value: 'fiscalized', label: 'Фискализированы' },
  { value: 'not_started', label: 'Без фискализации' },
  { value: 'failed', label: 'Ошибки фискализации' },
  { value: 'unknown_outcome', label: 'unknown_outcome' },
  { value: 'requires_reconciliation', label: 'Требуют сверки' },
  { value: 'blocked_validation', label: 'Заблокированы проверкой' },
  { value: 'not_required', label: 'Не требуется (НПД)' },
];

export function PosOperationsTab({
  activeShift,
  canOperatePos,
  canReadFiscal,
  onDataChanged,
}: PosOperationsTabProps) {
  const [fiscalFilter, setFiscalFilter] = useState<PosOperationFiscalFilter>('all');
  const [docTypeFilter, setDocTypeFilter] = useState<'all' | 'sale' | 'return'>('all');
  const [onlyCurrentShift, setOnlyCurrentShift] = useState(false);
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
                  Возврат {returnResult.documentNumber} проведён в ERP ({formatMoneyRu(returnResult.totalAmount)})
                </span>
                <StatusText tone={FISCAL_STATUS_META[returnResult.fiscalStatus].tone}>
                  ККТ: {FISCAL_STATUS_META[returnResult.fiscalStatus].label}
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
      <SurfaceCard variant="elevated" padding="sm">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
          <div className="md:col-span-4 relative">
            <Search
              className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={ICON_STROKE}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Номер документа, покупатель..."
              className="w-full h-[var(--control-height-sm)] pl-8 pr-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[12px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>
          <div className="md:col-span-3">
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
          <div className="md:col-span-2">
            <FieldSelect
              size="sm"
              value={docTypeFilter}
              onChange={(e) => setDocTypeFilter(e.target.value as 'all' | 'sale' | 'return')}
            >
              <option value="all">Продажи и возвраты</option>
              <option value="sale">Только продажи</option>
              <option value="return">Только возвраты</option>
            </FieldSelect>
          </div>
          <div className="md:col-span-3 flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={onlyCurrentShift}
                disabled={!activeShift}
                onChange={(e) => setOnlyCurrentShift(e.target.checked)}
              />
              Только текущая смена
            </label>
            <Button variant="secondary" size="sm" onClick={() => void loadOperations()}>
              Обновить
            </Button>
          </div>
        </div>
      </SurfaceCard>

      {/* Operations Table */}
      <SurfaceCard variant="elevated" padding="sm">
        <DataTable
          headers={
            <>
              <TableHeadCell>Документ</TableHeadCell>
              <TableHeadCell>Дата</TableHeadCell>
              <TableHeadCell>Покупатель / Склад</TableHeadCell>
              <TableHeadCell align="right">Сумма</TableHeadCell>
              <TableHeadCell>ERP статус</TableHeadCell>
              <TableHeadCell>Фискализация</TableHeadCell>
              <TableHeadCell>ФН / ФД / ФПД</TableHeadCell>
              <TableHeadCell align="right">Действия</TableHeadCell>
            </>
          }
        >
          {loading && items.length === 0 ? (
            <TableEmptyRow colSpan={8}>Загрузка операций...</TableEmptyRow>
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={8}>
              Операции по выбранному фильтру не найдены.
            </TableEmptyRow>
          ) : (
            items.map((row) => {
              const fMeta = FISCAL_STATUS_META[row.fiscalStatus];
              return (
                <TableRow key={`${row.documentType}-${row.documentId}`}>
                  <TableCell emphasis>
                    <div className="flex items-center gap-1.5">
                      <StatusText tone={row.documentType === 'sale' ? 'neutral' : 'info'}>
                        {row.documentType === 'sale' ? 'Продажа' : 'Возврат'}
                      </StatusText>
                      <span className="tabular-nums">{row.documentNumber}</span>
                    </div>
                  </TableCell>
                  <TableCell tone="secondary" tabular>
                    {formatDateTimeRu(row.documentDate)}
                  </TableCell>
                  <TableCell tone="secondary">
                    <div className="truncate max-w-[200px]">
                      {row.customerName ?? 'Розничный покупатель'}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {row.warehouseName ?? '—'}
                    </div>
                  </TableCell>
                  <TableCell align="right" emphasis tabular>
                    {formatMoneyRu(row.totalAmount)}
                  </TableCell>
                  <TableCell>
                    <StatusText tone={row.operationalStatus === 'posted' ? 'ok' : 'neutral'}>
                      {row.operationalStatus}
                    </StatusText>
                  </TableCell>
                  <TableCell>
                    <div className="space-y-0.5">
                      <StatusText tone={fMeta.tone}>{fMeta.label}</StatusText>
                      {row.latestErrorMessage && (
                        <div className="text-[11px] text-[var(--status-error)] max-w-[220px] truncate" title={row.latestErrorMessage}>
                          {row.latestErrorMessage}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell tone="muted" tabular>
                    {row.fnNumber && row.fdNumber
                      ? `ФД ${row.fdNumber} · ФПД ${row.fpdCode ?? '—'}`
                      : '—'}
                  </TableCell>
                  <TableCell align="right">
                    <div className="inline-flex items-center gap-1.5">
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
                      {row.fiscalStatus === 'not_started' &&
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
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </DataTable>
      </SurfaceCard>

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
            Возврат использует неизменяемый налоговый снимок (tax_snapshot_json) исходной продажи.
            Допускается полный и частичный возврат в пределах оставшегося количества и суммы.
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
                {returnSubmitting ? 'Проведение возврата...' : 'Провести возврат и фискализировать'}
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
