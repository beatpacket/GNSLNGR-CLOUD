import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Edit3,
  RefreshCw,
  RotateCcw,
  Send,
  XCircle,
} from 'lucide-react';
import type {
  NegativeStockShortageItemDto,
  WarehouseDocType,
  WarehouseDocumentDetailDto,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';
import {
  Button,
  DataTable,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  PageHeader,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  costSourceLabel,
  docStatusMeta,
  extractNegativeStockShortages,
  formatWhDateTime,
  formatWhMoney,
  formatWhQty,
  formatWhSignedQty,
  formatWhUnit,
  makeClientIdempotencyKey,
  movementTypeLabelRu,
  warehouseDocTypeLabel,
} from './warehouse-ui-helpers.ts';

interface WarehouseDocumentDetailViewProps {
  docType: WarehouseDocType;
  documentId: string;
  onBack: () => void;
  onEditDraft: (doc: WarehouseDocumentDetailDto) => void;
  onOpenCopiedDocument: (doc: WarehouseDocumentDetailDto) => void;
  onDocumentMutated: () => void;
  onOpenProduct?: (productId: string) => void;
}

export function WarehouseDocumentDetailView({
  docType,
  documentId,
  onBack,
  onEditDraft,
  onOpenCopiedDocument,
  onDocumentMutated,
  onOpenProduct,
}: WarehouseDocumentDetailViewProps) {
  const { hasPermission } = useAuth();
  const [detail, setDetail] = useState<WarehouseDocumentDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Inline cancel reason panel (never window.prompt/confirm)
  const [showCancelPanel, setShowCancelPanel] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  // Inline BR-022 negative-stock confirmation panel
  const [br022Shortages, setBr022Shortages] = useState<NegativeStockShortageItemDto[] | null>(null);
  const [br022Confirmed, setBr022Confirmed] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getWarehouseDocumentDetail(docType, documentId);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить документ');
    } finally {
      setLoading(false);
    }
  }, [docType, documentId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const canWrite =
    docType === 'purchase_receipt'
      ? hasPermission('purchases.write')
      : hasPermission('inventory.write');
  const canPost =
    docType === 'purchase_receipt'
      ? hasPermission('purchases.post')
      : hasPermission('inventory.post');
  const canCancel =
    docType === 'purchase_receipt'
      ? hasPermission('purchases.cancel')
      : hasPermission('inventory.cancel');

  const handleSubmitForReview = async () => {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiClient.submitWarehouseDocument(detail.docType, detail.id);
      setDetail(updated);
      setActionNotice('Документ отправлен на проверку.');
      onDocumentMutated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось отправить документ на проверку');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReturnDraft = async () => {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiClient.returnWarehouseDocumentToDraft(detail.docType, detail.id);
      setDetail(updated);
      setActionNotice('Документ возвращён в черновик.');
      onDocumentMutated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось вернуть документ в черновик');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePost = async (confirmNegativeStock = false) => {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await apiClient.postWarehouseDocument(detail.docType, detail.id, {
        confirmNegativeStock,
        idempotencyKey: makeClientIdempotencyKey(`post-${detail.id.slice(0, 8)}`),
      });
      setDetail(res.document);
      setBr022Shortages(null);
      setBr022Confirmed(false);
      setActionNotice('Документ успешно проведён. Остатки, движения и FIFO обновлены.');
      onDocumentMutated();
    } catch (err) {
      const shortages = extractNegativeStockShortages(err);
      if (shortages && shortages.length > 0) {
        setBr022Shortages(shortages);
        setBr022Confirmed(false);
        setActionError(null);
      } else {
        setActionError(err instanceof Error ? err.message : 'Не удалось провести документ');
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const reason = cancelReason.trim();
    if (reason.length < 2) {
      setActionError('Укажите причину отмены (минимум 2 символа).');
      return;
    }
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiClient.cancelWarehouseDocument(detail.docType, detail.id, {
        cancelReason: reason,
      });
      setDetail(updated);
      setShowCancelPanel(false);
      setCancelReason('');
      setActionNotice(
        detail.status === 'posted'
          ? 'Проведённый документ отменён. Выполнено сторнирование движений и FIFO.'
          : 'Черновик отменён.',
      );
      onDocumentMutated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось отменить документ');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const copied = await apiClient.copyWarehouseDocument(detail.docType, detail.id);
      onDocumentMutated();
      onOpenCopiedDocument(copied);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось скопировать документ');
    } finally {
      setActionBusy(false);
    }
  };

  if (loading && !detail) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Назад к документам склада
        </Button>
        <SurfaceCard>
          <div className="space-y-2.5">
            <div className="h-5 w-64 rounded bg-[var(--bg-subtle)] animate-pulse" />
            <div className="h-4 w-96 rounded bg-[var(--bg-subtle)] animate-pulse" />
          </div>
        </SurfaceCard>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Назад к документам склада
        </Button>
        <SurfaceCard>
          <div className="text-[13px] text-[var(--status-error)]">
            {error ?? 'Складской документ не найден.'}
          </div>
        </SurfaceCard>
      </div>
    );
  }

  const st = docStatusMeta(detail.status);
  const titleLabel = warehouseDocTypeLabel(detail.docType, detail.adjustmentKind);
  const isErp = detail.source === 'erp';
  const isEditable = isErp && detail.status === 'draft' && canWrite;
  const canSubmit = isErp && detail.status === 'draft' && canWrite;
  const canReturn = isErp && detail.status === 'pending_review' && canWrite;
  const canRunPost = isErp && (detail.status === 'draft' || detail.status === 'pending_review') && canPost;
  const canRunCancel =
    isErp &&
    ((detail.status === 'posted' && canCancel) ||
      ((detail.status === 'draft' || detail.status === 'pending_review') && canWrite));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Назад к документам склада
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <Button size="sm" variant="secondary" onClick={handleCopy} disabled={actionBusy}>
              <Copy className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Копировать
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => void loadDetail()} disabled={loading}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>
      </div>

      <PageHeader
        title={`${titleLabel} № ${detail.documentNumber}`}
        meta={`${formatWhDateTime(detail.docDate)} · ${isErp ? 'GNSL ERP' : 'CloudShop (история)'}${detail.isPreCutoverTest ? ' · Pre-Cutover тест' : ''}`}
        description={
          detail.docType === 'stock_transfer'
            ? `Перемещение: ${detail.warehouseName} → ${detail.toWarehouseName ?? 'н/д'}`
            : `Склад: ${detail.warehouseName}${detail.supplierName ? ` · Поставщик: ${detail.supplierName}` : ''}`
        }
        action={<StatusText tone={st.tone}>{st.label}</StatusText>}
      />

      {/* Lifecycle Action Bar */}
      {isErp && (isEditable || canSubmit || canReturn || canRunPost || canRunCancel) && (
        <SurfaceCard padding="sm" variant="subtle">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[12px] text-[var(--text-secondary)]">
              Жизненный цикл документа:{' '}
              <strong className="font-medium text-[var(--text-primary)]">{st.label}</strong>
              {detail.negativeStockPreview.length > 0 && detail.status !== 'posted' && detail.status !== 'cancelled' && (
                <span className="ml-2 text-[var(--status-warn)]">
                  · Внимание: по {detail.negativeStockPreview.length} поз. остаток уйдёт в минус (BR-022)
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isEditable && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onEditDraft(detail)}
                  disabled={actionBusy}
                >
                  <Edit3 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Редактировать
                </Button>
              )}
              {canSubmit && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleSubmitForReview}
                  disabled={actionBusy}
                >
                  <Send className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  На проверку
                </Button>
              )}
              {canReturn && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleReturnDraft}
                  disabled={actionBusy}
                >
                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  В черновик
                </Button>
              )}
              {canRunPost && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void handlePost(false)}
                  disabled={actionBusy}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  {actionBusy ? 'Проведение...' : 'Провести документ'}
                </Button>
              )}
              {canRunCancel && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setShowCancelPanel((prev) => !prev);
                    setActionError(null);
                  }}
                  disabled={actionBusy}
                >
                  <XCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  {detail.status === 'posted' ? 'Отменить (сторно)' : 'Отменить черновик'}
                </Button>
              )}
            </div>
          </div>
        </SurfaceCard>
      )}

      {actionNotice && (
        <SurfaceCard padding="sm" tone="green">
          <div className="text-[13px] text-[var(--status-ok)]">{actionNotice}</div>
        </SurfaceCard>
      )}

      {actionError && (
        <SurfaceCard padding="sm" tone="rose">
          <div className="text-[13px] text-[var(--status-error)]">{actionError}</div>
        </SurfaceCard>
      )}

      {/* Inline BR-022 Negative Stock Confirmation Panel */}
      {br022Shortages && br022Shortages.length > 0 && (
        <SurfaceCard padding="md" tone="amber" className="space-y-3 border border-[var(--status-warn)]/40">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
            <div className="space-y-1">
              <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                Требуется подтверждение ухода в отрицательный остаток (BR-022)
              </div>
              <p className="text-[12px] text-[var(--text-secondary)]">
                По перечисленным позициям остатка недостаточно. При подтверждении документ будет
                проведён, остаток станет отрицательным, а дефицит попадёт в очередь FIFO до следующей приёмки.
              </p>
            </div>
          </div>

          <DataTable
            headers={
              <>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell align="right">Текущий остаток</TableHeadCell>
                <TableHeadCell align="right">Расход</TableHeadCell>
                <TableHeadCell align="right">Остаток после</TableHeadCell>
              </>
            }
          >
            {br022Shortages.map((s) => (
              <TableRow key={`${s.warehouseId}-${s.productId}`}>
                <TableCell>
                  <div className="font-medium">{s.productName}</div>
                  {s.sku && <div className="text-[11px] text-[var(--text-muted)]">арт. {s.sku}</div>}
                </TableCell>
                <TableCell align="right" tabular>
                  {s.isStockUnknown ? (
                    <StatusText tone="warn">неизвестно</StatusText>
                  ) : (
                    formatWhQty(s.currentQty)
                  )}
                </TableCell>
                <TableCell align="right" tabular>
                  {formatWhQty(s.requestedOutflowQty)}
                </TableCell>
                <TableCell align="right" tabular emphasis>
                  <span className="text-[var(--status-error)]">{formatWhQty(s.projectedQty)}</span>
                </TableCell>
              </TableRow>
            ))}
          </DataTable>

          <label className="flex items-center gap-2 text-[12px] text-[var(--text-primary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={br022Confirmed}
              onChange={(e) => setBr022Confirmed(e.target.checked)}
              className="rounded border-[var(--border-subtle)] cursor-pointer"
            />
            Подтверждаю проведение документа с уходом остатка в минус (запись будет зафиксирована в аудите)
          </label>

          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setBr022Shortages(null);
                setBr022Confirmed(false);
              }}
              disabled={actionBusy}
            >
              Отмена
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!br022Confirmed || actionBusy}
              onClick={() => void handlePost(true)}
            >
              {actionBusy ? 'Проведение...' : 'Подтвердить и провести в минус'}
            </Button>
          </div>
        </SurfaceCard>
      )}

      {/* Inline Cancel Reason Form */}
      {showCancelPanel && (
        <SurfaceCard padding="md" tone="rose" className="space-y-3">
          <div className="text-[14px] font-semibold text-[var(--text-primary)]">
            {detail.status === 'posted'
              ? 'Сторнирование проведённого документа'
              : 'Отмена документа'}
          </div>
          <p className="text-[12px] text-[var(--text-secondary)]">
            {detail.status === 'posted'
              ? 'Будут созданы обратные (сторно) складские движения, восстановлены слои FIFO и записано событие в аудит. Сам документ останется в истории в статусе «Отменён».'
              : 'Документ перейдёт в статус «Отменён» с записью причины в журнал аудита.'}
          </p>
          <form onSubmit={handleCancel} className="space-y-2.5">
            <textarea
              rows={2}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Укажите причину отмены (обязательно)..."
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
              required
            />
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setShowCancelPanel(false)}
                disabled={actionBusy}
              >
                Закрыть
              </Button>
              <Button type="submit" size="sm" variant="primary" disabled={actionBusy}>
                {actionBusy ? 'Отмена...' : 'Подтвердить отмену'}
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {/* Document Header Requisites */}
      <SurfaceCard>
        <SectionTitle title="Реквизиты документа" />
        <ListContainer className="mt-2">
          <KeyValueRow label="Тип операции" value={titleLabel} meta={detail.docType} />
          <KeyValueRow label="Номер" value={detail.documentNumber} />
          <KeyValueRow label="Дата операции" value={formatWhDateTime(detail.docDate)} />
          <KeyValueRow
            label={detail.docType === 'stock_transfer' ? 'Склад-отправитель' : 'Склад'}
            value={detail.warehouseName}
          />
          {detail.toWarehouseName && (
            <KeyValueRow label="Склад-получатель" value={detail.toWarehouseName} />
          )}
          {detail.supplierName && <KeyValueRow label="Поставщик" value={detail.supplierName} />}
          {detail.externalReference && (
            <KeyValueRow label="Внешняя накладная / номер" value={detail.externalReference} />
          )}
          {detail.reason && <KeyValueRow label="Причина" value={detail.reason} />}
          {detail.note && <KeyValueRow label="Комментарий" value={detail.note} />}
          {detail.costVisible && detail.totalAmount !== null && (
            <KeyValueRow
              label="Сумма документа"
              value={formatWhMoney(detail.totalAmount)}
              meta={
                detail.extraCostsAmount && Number(detail.extraCostsAmount) > 0
                  ? `Доп. расходы: ${formatWhMoney(detail.extraCostsAmount)}`
                  : undefined
              }
            />
          )}
          {!detail.costVisible && (
            <KeyValueRow
              label="Закупочная себестоимость"
              value={<span className="text-[var(--text-muted)]">Скрыто правами роли (RBAC)</span>}
            />
          )}
          {detail.negativeStockConfirmed && (
            <KeyValueRow
              label="Уход в минус (BR-022)"
              value={<StatusText tone="warn">Подтверждён вручную</StatusText>}
              meta={`${detail.negativeStockConfirmedByName ?? ''} · ${formatWhDateTime(detail.negativeStockConfirmedAt)}`}
            />
          )}
          {detail.createdByName && (
            <KeyValueRow
              label="Создан"
              value={detail.createdByName}
              meta={formatWhDateTime(detail.createdAt)}
            />
          )}
          {detail.postedAt && (
            <KeyValueRow
              label="Проведён"
              value={detail.postedByName ?? 'Система'}
              meta={formatWhDateTime(detail.postedAt)}
            />
          )}
          {detail.cancelledAt && (
            <KeyValueRow
              label="Отменён"
              value={detail.cancelReason ?? 'Причина не указана'}
              meta={`${detail.cancelledByName ?? ''} · ${formatWhDateTime(detail.cancelledAt)}`}
            />
          )}
        </ListContainer>
      </SurfaceCard>

      {/* Document Lines */}
      <div className="space-y-3">
        <SectionTitle
          title="Позиции документа"
          meta={`${detail.items.length} поз.`}
        />
        <DataTable
          headers={
            <>
              <TableHeadCell>Товар</TableHeadCell>
              {detail.docType === 'inventory_count' ? (
                <>
                  <TableHeadCell align="right">Учётный остаток</TableHeadCell>
                  <TableHeadCell align="right">Факт</TableHeadCell>
                  <TableHeadCell align="right">Отклонение</TableHeadCell>
                </>
              ) : (
                <TableHeadCell align="right">
                  {detail.docType === 'stock_adjustment' ? 'Изменение' : 'Количество'}
                </TableHeadCell>
              )}
              {detail.costVisible && (
                <>
                  <TableHeadCell align="right">Цена / Себестоимость</TableHeadCell>
                  <TableHeadCell align="right">Сумма</TableHeadCell>
                  <TableHeadCell>Источник цены</TableHeadCell>
                </>
              )}
              <TableHeadCell>Примечание</TableHeadCell>
            </>
          }
        >
          {detail.items.length === 0 ? (
            <TableEmptyRow colSpan={detail.costVisible ? 8 : 5}>
              В документе пока нет позиций.
            </TableEmptyRow>
          ) : (
            detail.items.map((item) => {
              const unit = formatWhUnit(item.unit);
              return (
                <TableRow key={item.id}>
                  <td className="py-2 px-2 max-w-[300px]">
                    {onOpenProduct ? (
                      <button
                        type="button"
                        onClick={() => onOpenProduct(item.productId)}
                        className="text-left group cursor-pointer w-full"
                      >
                        <div className="text-[13px] font-medium text-[var(--text-primary)] group-hover:underline truncate">
                          {item.productName}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                          {[item.sku ? `арт. ${item.sku}` : null, item.barcode ? `ШК ${item.barcode}` : null]
                            .filter(Boolean)
                            .join(' · ') || 'Без артикула'}
                        </div>
                      </button>
                    ) : (
                      <div>
                        <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {item.productName}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                          {item.sku ? `арт. ${item.sku}` : 'Без артикула'}
                        </div>
                      </div>
                    )}
                  </td>

                  {detail.docType === 'inventory_count' ? (
                    <>
                      <TableCell align="right" tabular tone="secondary">
                        {item.expectedIsUnknown ? (
                          <StatusText tone="warn">неизвестно</StatusText>
                        ) : (
                          formatWhQty(item.expectedQty, unit)
                        )}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        {item.countedQty !== null ? (
                          formatWhQty(item.countedQty, unit)
                        ) : (
                          <span className="text-[var(--status-warn)]">не заполнено</span>
                        )}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        {item.diffQty !== null ? (
                          <span
                            className={
                              Number(item.diffQty) > 0
                                ? 'text-[var(--status-ok)]'
                                : Number(item.diffQty) < 0
                                  ? 'text-[var(--status-error)]'
                                  : 'text-[var(--text-muted)]'
                            }
                          >
                            {formatWhSignedQty(item.diffQty, unit)}
                          </span>
                        ) : (
                          <span className="text-[var(--text-muted)]">н/д</span>
                        )}
                      </TableCell>
                    </>
                  ) : (
                    <TableCell align="right" tabular emphasis>
                      {detail.docType === 'stock_adjustment'
                        ? formatWhSignedQty(item.qtyDelta, unit)
                        : formatWhQty(item.qty, unit)}
                    </TableCell>
                  )}

                  {detail.costVisible && (
                    <>
                      <TableCell align="right" tabular>
                        {item.costSource === 'unknown' || item.unitCost === null ? (
                          <span className="text-[var(--text-muted)]">неизвестна</span>
                        ) : (
                          formatWhMoney(item.unitCost)
                        )}
                      </TableCell>
                      <TableCell align="right" tabular emphasis>
                        {item.totalCost !== null ? formatWhMoney(item.totalCost) : 'н/д'}
                      </TableCell>
                      <TableCell tone="muted">{costSourceLabel(item.costSource)}</TableCell>
                    </>
                  )}
                  <TableCell tone="muted" className="max-w-[200px] truncate">
                    {item.note ?? '—'}
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </DataTable>
      </div>

      {/* Linked Stock Movements */}
      {detail.movements.length > 0 && (
        <div className="space-y-3">
          <SectionTitle
            title="Складские движения (Stock Ledger)"
            meta={`${detail.movements.length} записей`}
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Дата</TableHeadCell>
                <TableHeadCell>Склад</TableHeadCell>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell>Операция</TableHeadCell>
                <TableHeadCell align="right">Изменение</TableHeadCell>
                {detail.costVisible && <TableHeadCell align="right">Себестоимость ед.</TableHeadCell>}
                <TableHeadCell align="right">Признак</TableHeadCell>
              </>
            }
          >
            {detail.movements.map((m) => (
              <TableRow key={m.id}>
                <TableCell tone="secondary" tabular>
                  {formatWhDateTime(m.occurredAt)}
                </TableCell>
                <TableCell tone="secondary">{m.warehouseName}</TableCell>
                <TableCell className="max-w-[240px] truncate">{m.productName}</TableCell>
                <TableCell>{movementTypeLabelRu(m.movementType)}</TableCell>
                <TableCell align="right" tabular emphasis>
                  <span
                    className={
                      Number(m.qtyDelta) > 0
                        ? 'text-[var(--status-ok)]'
                        : 'text-[var(--text-primary)]'
                    }
                  >
                    {formatWhSignedQty(m.qtyDelta)}
                  </span>
                </TableCell>
                {detail.costVisible && (
                  <TableCell align="right" tabular tone="secondary">
                    {m.unitCost !== null ? formatWhMoney(m.unitCost) : 'неизвестна'}
                  </TableCell>
                )}
                <TableCell align="right">
                  {m.isReversal ? (
                    <StatusText tone="error">Сторно</StatusText>
                  ) : (
                    <StatusText tone="ok">Основное</StatusText>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </DataTable>
        </div>
      )}

      {/* FIFO Cost Layers & Allocations */}
      {(detail.fifoLayers.length > 0 || detail.fifoAllocations.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {detail.fifoLayers.length > 0 && (
            <div className="space-y-2.5">
              <SectionTitle title="Партии FIFO (слои прихода)" meta={`${detail.fifoLayers.length}`} />
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Товар / Склад</TableHeadCell>
                    <TableHeadCell align="right">Приход / Остаток</TableHeadCell>
                    {detail.costVisible && <TableHeadCell align="right">Себест.</TableHeadCell>}
                    <TableHeadCell align="right">Статус</TableHeadCell>
                  </>
                }
              >
                {detail.fifoLayers.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell className="max-w-[200px] truncate">
                      <div>{l.productName}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">{l.warehouseName}</div>
                    </TableCell>
                    <TableCell align="right" tabular>
                      {formatWhQty(l.originalQty)} / {formatWhQty(l.remainingQty)}
                    </TableCell>
                    {detail.costVisible && (
                      <TableCell align="right" tabular>
                        {l.unitCost !== null ? formatWhMoney(l.unitCost) : 'unknown'}
                      </TableCell>
                    )}
                    <TableCell align="right">
                      {l.isVoided ? (
                        <StatusText tone="error">Аннулирован</StatusText>
                      ) : l.isClosed ? (
                        <StatusText tone="neutral">Списан</StatusText>
                      ) : (
                        <StatusText tone="ok">Открыт</StatusText>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </DataTable>
            </div>
          )}

          {detail.fifoAllocations.length > 0 && (
            <div className="space-y-2.5">
              <SectionTitle
                title="Списания из партий FIFO"
                meta={`${detail.fifoAllocations.length}`}
              />
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Товар</TableHeadCell>
                    <TableHeadCell align="right">Кол-во</TableHeadCell>
                    {detail.costVisible && <TableHeadCell align="right">Себест. / Сумма</TableHeadCell>}
                    <TableHeadCell align="right">Статус</TableHeadCell>
                  </>
                }
              >
                {detail.fifoAllocations.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="max-w-[200px] truncate">{a.productName}</TableCell>
                    <TableCell align="right" tabular>
                      {formatWhQty(a.allocatedQty)}
                    </TableCell>
                    {detail.costVisible && (
                      <TableCell align="right" tabular>
                        {a.unitCost !== null
                          ? `${formatWhMoney(a.unitCost)} · ${formatWhMoney(a.totalCost)}`
                          : 'unknown'}
                      </TableCell>
                    )}
                    <TableCell align="right">
                      {a.isReversed ? (
                        <StatusText tone="error">Сторнировано</StatusText>
                      ) : (
                        <StatusText tone="ok">Учтено</StatusText>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </DataTable>
            </div>
          )}
        </div>
      )}

      {/* BR-022 Negative Stock Queue */}
      {detail.negativeStockQueue.length > 0 && (
        <div className="space-y-2.5">
          <SectionTitle
            title="Очередь отрицательных остатков (BR-022)"
            meta={`${detail.negativeStockQueue.length}`}
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell>Склад</TableHeadCell>
                <TableHeadCell align="right">Дефицит</TableHeadCell>
                <TableHeadCell align="right">Погашено</TableHeadCell>
                <TableHeadCell align="right">Статус</TableHeadCell>
              </>
            }
          >
            {detail.negativeStockQueue.map((nq) => (
              <TableRow key={nq.id}>
                <TableCell>{nq.productName}</TableCell>
                <TableCell tone="secondary">{nq.warehouseName}</TableCell>
                <TableCell align="right" tabular>
                  {formatWhQty(nq.shortageQty)}
                </TableCell>
                <TableCell align="right" tabular>
                  {formatWhQty(nq.settledQty)}
                </TableCell>
                <TableCell align="right">
                  <StatusText
                    tone={
                      nq.status === 'settled'
                        ? 'ok'
                        : nq.status === 'cancelled'
                          ? 'neutral'
                          : 'warn'
                    }
                  >
                    {nq.status === 'open'
                      ? 'Открыт'
                      : nq.status === 'partially_settled'
                        ? 'Частично погашен'
                        : nq.status === 'settled'
                          ? 'Погашен'
                          : 'Отменён'}
                  </StatusText>
                </TableCell>
              </TableRow>
            ))}
          </DataTable>
        </div>
      )}

      {/* Audit Timeline */}
      {detail.auditLogs.length > 0 && (
        <div className="space-y-2.5">
          <SectionTitle title="Журнал аудита документа" meta={`${detail.auditLogs.length}`} />
          <DataTable
            headers={
              <>
                <TableHeadCell>Время</TableHeadCell>
                <TableHeadCell>Событие</TableHeadCell>
                <TableHeadCell>Пользователь</TableHeadCell>
                <TableHeadCell>Источник</TableHeadCell>
                <TableHeadCell align="right">Результат</TableHeadCell>
              </>
            }
          >
            {detail.auditLogs.map((a) => (
              <TableRow key={a.id}>
                <TableCell tone="secondary" tabular>
                  {formatWhDateTime(a.createdAt)}
                </TableCell>
                <TableCell emphasis>{a.action}</TableCell>
                <TableCell tone="secondary">{a.actorName ?? 'Система'}</TableCell>
                <TableCell tone="muted">{a.source}</TableCell>
                <TableCell align="right">
                  <StatusText tone={a.result === 'success' ? 'ok' : 'error'}>
                    {a.result}
                  </StatusText>
                </TableCell>
              </TableRow>
            ))}
          </DataTable>
        </div>
      )}
    </div>
  );
}
