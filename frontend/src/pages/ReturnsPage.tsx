import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  History,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  XCircle,
} from 'lucide-react';
import {
  type ReturnDetailDto,
  type ReturnItemCondition,
  type ReturnRestockDecision,
  type ReturnSortBy,
  type ReturnSource,
  type ReturnStatus,
  type ReturnsListResponse,
  type ReturnsSummaryResponse,
  type SortDirection,
  type WarehouseRecordDto,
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
import { apiClient } from '../services/api.ts';
import { ReturnEditorModal } from './returns/ReturnEditorModal.tsx';

const INT_FMT = new Intl.NumberFormat('ru-RU');
const MONEY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const QTY_FMT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
});
const DATE_TIME_FMT = new Intl.DateTimeFormat('ru-RU', {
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
  const n = Number.parseFloat(val);
  return Number.isFinite(n) ? `${MONEY_FMT.format(n)} ₽` : '—';
}

function formatQty(val: string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number.parseFloat(val);
  return Number.isFinite(n) ? QTY_FMT.format(n) : val;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE_TIME_FMT.format(d);
}

function statusInfo(status: ReturnStatus): {
  label: string;
  tone: 'ok' | 'info' | 'warn' | 'error' | 'neutral';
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

function conditionLabel(c: ReturnItemCondition): string {
  switch (c) {
    case 'sellable':
      return 'Годный';
    case 'damaged':
      return 'Повреждён';
    case 'defective':
      return 'Брак';
    default:
      return 'Не указано';
  }
}

function restockLabel(d: ReturnRestockDecision): string {
  switch (d) {
    case 'restock':
      return 'На склад (FIFO)';
    case 'write_off':
      return 'Списание';
    case 'no_stock_effect':
      return 'Без движения';
  }
}

function refundMethodLabel(m: string | null): string {
  if (!m) return '—';
  switch (m) {
    case 'cash':
      return 'Наличные';
    case 'card':
      return 'Карта';
    case 'sbp':
      return 'СБП';
    case 'mixed':
      return 'Смешанный';
    default:
      return 'Не указан';
  }
}

function readUrlParam(name: string): string | null {
  const params = new URLSearchParams(window.location.search);
  const v = params.get(name);
  return v && v.trim().length > 0 ? v.trim() : null;
}

function clearActionQueryParam(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('action')) return;
  url.searchParams.delete('action');
  const search = url.searchParams.toString();
  window.history.replaceState({}, '', `${url.pathname}${search ? `?${search}` : ''}${url.hash}`);
}

function ReturnDetailView({
  returnId,
  warehouses,
  onBack,
  onOpenReturn,
  onNavigate,
  onChanged,
}: {
  returnId: string;
  warehouses: WarehouseRecordDto[];
  onBack: () => void;
  onOpenReturn: (id: string) => void;
  onNavigate: (path: string) => void;
  onChanged: () => void;
}) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('sales.write');
  const canPost = hasPermission('sales.post');
  const canCancelPerm = hasPermission('sales.cancel');
  const canReturnWithoutSale = hasPermission('sales.return_without_sale');
  const canOverridePrice = hasPermission('sales.price_override');

  const [detail, setDetail] = useState<ReturnDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getReturnDetail(returnId);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить возврат.');
    } finally {
      setLoading(false);
    }
  }, [returnId]);

  useEffect(() => {
    setCancelOpen(false);
    setCancelReason('');
    setActionError(null);
    setActionNotice(null);
    void loadDetail();
  }, [loadDetail]);

  const handleSubmitForReview = async () => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiClient.submitReturnForReview(detail.id, {
        expectedVersion: detail.version,
      });
      setDetail(updated);
      setActionNotice('Возврат отправлен на проверку.');
      onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ошибка перевода на проверку.');
    } finally {
      setBusy(false);
    }
  };

  const handleReturnToDraft = async () => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiClient.returnReturnToDraft(detail.id, {
        expectedVersion: detail.version,
      });
      setDetail(updated);
      setActionNotice('Возврат возвращён в черновик.');
      onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ошибка возврата в черновик.');
    } finally {
      setBusy(false);
    }
  };

  const handlePost = async () => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await apiClient.postReturn(detail.id, {
        expectedVersion: detail.version,
      });
      setDetail(res.returnDoc);
      setActionNotice(
        res.settledQueueCount > 0
          ? `Возврат проведён: оприходовано позиций ${res.restockedLinesCount}, погашено дефицитов BR-022: ${res.settledQueueCount}.`
          : `Возврат проведён: оприходовано позиций на склад ${res.restockedLinesCount}.`,
      );
      onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось провести возврат.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    if (!cancelReason.trim()) {
      setActionError('Укажите причину отмены возврата.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiClient.cancelReturn(detail.id, {
        expectedVersion: detail.version,
        cancelReason: cancelReason.trim(),
      });
      setDetail(updated);
      setCancelOpen(false);
      setCancelReason('');
      setActionNotice('Возврат отменён. Складские движения и партии FIFO откатаны (E.4).');
      onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось отменить возврат.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    try {
      const copied = await apiClient.copyReturn(detail.id);
      onChanged();
      onOpenReturn(copied.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось скопировать возврат.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку возвратов
        </Button>
        <SurfaceCard>
          <p className="text-[13px] text-[var(--text-muted)]">Загрузка карточки возврата...</p>
        </SurfaceCard>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку возвратов
        </Button>
        <SurfaceCard>
          <p className="text-[13px] text-[var(--status-error)]">{error || 'Возврат не найден.'}</p>
        </SurfaceCard>
      </div>
    );
  }

  const st = statusInfo(detail.status);
  const isErp = detail.source === 'erp';
  const canEdit = isErp && canWrite && (detail.status === 'draft' || detail.status === 'pending_review');
  const canSubmit = isErp && canWrite && detail.status === 'draft';
  const canReturnDraft = isErp && canWrite && detail.status === 'pending_review';
  const canPostHere = isErp && canPost && (detail.status === 'draft' || detail.status === 'pending_review');
  const canCancelHere =
    isErp &&
    detail.status !== 'cancelled' &&
    (detail.status === 'posted' ? canCancelPerm : canWrite || canCancelPerm);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку возвратов
        </Button>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onNavigate(`/documents?type=return&id=${encodeURIComponent(detail.id)}`)}
          >
            <ExternalLink className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            В реестре документов
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void loadDetail()} disabled={busy}>
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            Обновить
          </Button>
        </div>
      </div>

      <SurfaceCard className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[20px] font-semibold text-[var(--text-primary)] tabular-nums">
                Возврат {detail.returnNumber}
              </h1>
              <StatusText tone={st.tone}>{st.label}</StatusText>
              <StatusText tone={isErp ? 'info' : 'neutral'}>
                {isErp ? 'ERP' : 'CloudShop'}
              </StatusText>
              {!detail.originalSaleId && (
                <StatusText tone="warn">Без исходной продажи</StatusText>
              )}
              {detail.isPreCutoverTest && (
                <StatusText tone="warn">Тестовый документ</StatusText>
              )}
            </div>
            <p className="text-[12.5px] text-[var(--text-muted)] tabular-nums">
              Дата: {formatDateTime(detail.returnedAt)} · Версия: v{detail.version}
              {detail.postedAt ? ` · Проведён: ${formatDateTime(detail.postedAt)}` : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <Button size="sm" variant="secondary" onClick={() => setEditOpen(true)} disabled={busy}>
                <Pencil className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Редактировать
              </Button>
            )}
            {canSubmit && (
              <Button size="sm" variant="secondary" onClick={() => void handleSubmitForReview()} disabled={busy}>
                <Send className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                На проверку
              </Button>
            )}
            {canReturnDraft && (
              <Button size="sm" variant="secondary" onClick={() => void handleReturnToDraft()} disabled={busy}>
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                В черновик
              </Button>
            )}
            {canPostHere && (
              <Button size="sm" variant="primary" onClick={() => void handlePost()} disabled={busy}>
                <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Провести
              </Button>
            )}
            {canCancelHere && (
              <Button size="sm" variant="secondary" onClick={() => setCancelOpen((v) => !v)} disabled={busy}>
                <XCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Отменить
              </Button>
            )}
            {canWrite && (detail.originalSaleId || canReturnWithoutSale) && (
              <Button size="sm" variant="secondary" onClick={() => void handleCopy()} disabled={busy}>
                <Copy className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Копировать
              </Button>
            )}
          </div>
        </div>

        {!isErp && (
          <div className="rounded-[var(--radius-sm)] bg-[var(--accent-blue-bg)] px-3 py-2 text-[12px] text-[var(--accent-blue-text)] flex items-start gap-2">
            <Info className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
            <span>Исторический возврат CloudShop доступен только для чтения.</span>
          </div>
        )}

        {actionNotice && (
          <div className="rounded-[var(--radius-sm)] bg-[var(--accent-green-bg)] px-3 py-2 text-[12.5px] text-[var(--status-ok)]">
            {actionNotice}
          </div>
        )}

        {actionError && (
          <div className="rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] px-3 py-2 text-[12.5px] text-[var(--status-error)] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
            <span>{actionError}</span>
          </div>
        )}

        {cancelOpen && (
          <form
            onSubmit={handleCancelConfirm}
            className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] p-4 space-y-3"
          >
            <p className="text-[13px] font-medium text-[var(--text-primary)]">
              Отмена возврата {detail.returnNumber}
            </p>
            <p className="text-[12px] text-[var(--text-secondary)]">
              {detail.status === 'posted'
                ? 'Будут созданы сторнирующие движения и откатан FIFO-слой. Если партия уже списана последующими продажами, отмена будет отклонена (COST_LAYER_ALREADY_CONSUMED, E.4).'
                : 'Документ будет переведён в статус «Отменён» без физического удаления (BR-076).'}
            </p>
            <FieldInput
              id="ret-cancel-reason"
              label="Причина отмены *"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Укажите причину отмены..."
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="secondary" type="button" onClick={() => setCancelOpen(false)}>
                Закрыть
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={busy}>
                Подтвердить отмену
              </Button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5 pt-3 border-t border-[var(--divider)]">
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Склад</div>
            <div className="text-[13px] font-medium">{detail.warehouseName}</div>
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Исходная продажа</div>
            {detail.originalSaleId ? (
              <button
                type="button"
                onClick={() => onNavigate(`/sales?sale=${encodeURIComponent(detail.originalSaleId!)}`)}
                className="text-[13px] font-medium text-[var(--accent-blue-text)] hover:underline cursor-pointer tabular-nums"
              >
                {detail.originalSaleNumber ?? detail.originalSaleId}
              </button>
            ) : (
              <div className="text-[13px] text-[var(--status-warn)]">Без исходной продажи</div>
            )}
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Покупатель</div>
            {detail.customer ? (
              <button
                type="button"
                onClick={() => onNavigate(`/customers?customer=${encodeURIComponent(detail.customer!.id)}`)}
                className="text-[13px] font-medium text-[var(--accent-blue-text)] hover:underline cursor-pointer"
              >
                {detail.customer.fullName}
              </button>
            ) : (
              <div className="text-[13px] text-[var(--text-secondary)]">Не указан</div>
            )}
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Возврат средств</div>
            <div className="text-[13px]">{refundMethodLabel(detail.refundMethodSummary)}</div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-3 border-t border-[var(--divider)]">
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Сумма возврата</div>
            <div className="text-[16px] font-semibold tabular-nums">{formatMoney(detail.totalAmount)}</div>
          </div>
          {detail.costVisible && (
            <div>
              <div className="text-[11.5px] text-[var(--text-muted)]">Восстановленная себестоимость</div>
              <div className="text-[14px] font-medium tabular-nums">
                {detail.totalCost !== null ? formatMoney(detail.totalCost) : '—'}
              </div>
            </div>
          )}
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Создал / Провёл</div>
            <div className="text-[12.5px]">
              {detail.actorName || '—'}
              {detail.postedByName ? ` / ${detail.postedByName}` : ''}
            </div>
          </div>
        </div>

        {(detail.reasonNote || detail.cancelReason) && (
          <div className="space-y-1 pt-3 border-t border-[var(--divider)] text-[12.5px]">
            {detail.reasonNote && (
              <div className="text-[var(--text-secondary)]">
                <span className="text-[var(--text-muted)]">Причина: </span>
                {detail.reasonNote}
              </div>
            )}
            {detail.cancelReason && (
              <div className="text-[var(--status-error)]">
                Причина отмены: {detail.cancelReason}
                {detail.cancelledAt ? ` (${formatDateTime(detail.cancelledAt)})` : ''}
              </div>
            )}
          </div>
        )}
      </SurfaceCard>

      {/* Items table */}
      <SurfaceCard className="space-y-3">
        <SectionTitle title="Позиции возврата" meta={`${detail.items.length} поз.`} />
        <DataTable
          headers={
            <>
              <TableHeadCell>Товар</TableHeadCell>
              <TableHeadCell align="right">Кол-во</TableHeadCell>
              <TableHeadCell align="right">Цена</TableHeadCell>
              <TableHeadCell align="right">Сумма</TableHeadCell>
              <TableHeadCell>Состояние</TableHeadCell>
              <TableHeadCell>Решение</TableHeadCell>
              {detail.costVisible && <TableHeadCell align="right">Себест. ед.</TableHeadCell>}
            </>
          }
        >
          {detail.items.map((item) => (
            <TableRow key={item.id}>
              <TableCell className="whitespace-normal min-w-[190px]">
                <button
                  type="button"
                  onClick={() => onNavigate(`/products?product=${encodeURIComponent(item.productId)}`)}
                  className="font-medium text-left hover:text-[var(--accent-blue-text)] hover:underline cursor-pointer"
                >
                  {item.productName}
                </button>
                {item.sku && (
                  <div className="text-[11px] text-[var(--text-muted)]">SKU: {item.sku}</div>
                )}
              </TableCell>
              <TableCell align="right" tabular>{formatQty(item.qty)}</TableCell>
              <TableCell align="right" tabular>{formatMoney(item.unitPrice)}</TableCell>
              <TableCell align="right" tabular emphasis>{formatMoney(item.lineTotal)}</TableCell>
              <TableCell>
                <StatusText tone={item.itemCondition === 'sellable' ? 'ok' : 'warn'}>
                  {conditionLabel(item.itemCondition)}
                </StatusText>
              </TableCell>
              <TableCell>
                <StatusText tone={item.restockDecision === 'restock' ? 'info' : 'neutral'}>
                  {restockLabel(item.restockDecision)}
                </StatusText>
              </TableCell>
              {detail.costVisible && (
                <TableCell align="right" tabular tone="secondary">
                  {item.unitCost !== null ? formatMoney(item.unitCost) : '—'}
                </TableCell>
              )}
            </TableRow>
          ))}
        </DataTable>
      </SurfaceCard>

      {/* Stock movements & FIFO layers */}
      {detail.movementsVisible && (detail.movements.length > 0 || detail.costLayers.length > 0) && (
        <SurfaceCard className="space-y-4">
          <SectionTitle title="Складские движения и партии FIFO" />
          {detail.movements.length > 0 && (
            <DataTable
              headers={
                <>
                  <TableHeadCell>Дата</TableHeadCell>
                  <TableHeadCell>Товар</TableHeadCell>
                  <TableHeadCell>Тип</TableHeadCell>
                  <TableHeadCell align="right">Дельта</TableHeadCell>
                  {detail.costVisible && <TableHeadCell align="right">Себест. ед.</TableHeadCell>}
                </>
              }
            >
              {detail.movements.map((m) => (
                <TableRow key={m.id}>
                  <TableCell tabular tone="muted">{formatDateTime(m.occurredAt)}</TableCell>
                  <TableCell>{m.productName}</TableCell>
                  <TableCell>
                    <StatusText tone={m.isReversal ? 'warn' : 'info'}>
                      {m.isReversal ? `${m.movementType} (сторно)` : m.movementType}
                    </StatusText>
                  </TableCell>
                  <TableCell align="right" tabular emphasis>{formatQty(m.qtyDelta)}</TableCell>
                  {detail.costVisible && (
                    <TableCell align="right" tabular tone="secondary">
                      {m.unitCost !== null ? formatMoney(m.unitCost) : '—'}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </DataTable>
          )}
          {detail.costLayers.length > 0 && (
            <DataTable
              headers={
                <>
                  <TableHeadCell>Партия FIFO</TableHeadCell>
                  <TableHeadCell align="right">Нач. кол-во</TableHeadCell>
                  <TableHeadCell align="right">Остаток</TableHeadCell>
                  {detail.costVisible && <TableHeadCell align="right">Себест. ед.</TableHeadCell>}
                  <TableHeadCell>Статус</TableHeadCell>
                </>
              }
            >
              {detail.costLayers.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>{l.productName}</TableCell>
                  <TableCell align="right" tabular>{formatQty(l.originalQty)}</TableCell>
                  <TableCell align="right" tabular>{formatQty(l.remainingQty)}</TableCell>
                  {detail.costVisible && (
                    <TableCell align="right" tabular tone="secondary">
                      {l.unitCost !== null ? formatMoney(l.unitCost) : '—'}
                    </TableCell>
                  )}
                  <TableCell>
                    <StatusText tone={l.isVoided ? 'error' : l.isClosed ? 'neutral' : 'ok'}>
                      {l.isVoided ? 'Аннулирована' : l.isClosed ? 'Закрыта' : 'Активна'}
                    </StatusText>
                  </TableCell>
                </TableRow>
              ))}
            </DataTable>
          )}
        </SurfaceCard>
      )}

      {detail.auditLogs.length > 0 && (
        <SurfaceCard className="space-y-3">
          <SectionTitle
            title="История операций"
            icon={<History className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />}
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Время</TableHeadCell>
                <TableHeadCell>Действие</TableHeadCell>
                <TableHeadCell>Пользователь</TableHeadCell>
                <TableHeadCell>Результат</TableHeadCell>
              </>
            }
          >
            {detail.auditLogs.map((a) => (
              <TableRow key={a.id}>
                <TableCell tabular tone="muted">{formatDateTime(a.createdAt)}</TableCell>
                <TableCell emphasis>{a.action}</TableCell>
                <TableCell tone="secondary">{a.actorName || '—'}</TableCell>
                <TableCell>
                  <StatusText tone={a.result === 'success' ? 'ok' : 'error'}>
                    {a.result}
                  </StatusText>
                </TableCell>
              </TableRow>
            ))}
          </DataTable>
        </SurfaceCard>
      )}

      {editOpen && (
        <ReturnEditorModal
          mode="edit"
          initial={detail}
          warehouses={warehouses}
          canReturnWithoutSale={canReturnWithoutSale}
          canOverridePrice={canOverridePrice}
          onClose={() => setEditOpen(false)}
          onSaved={(updated) => {
            setDetail(updated);
            setEditOpen(false);
            setActionNotice('Черновик возврата сохранён.');
            onChanged();
          }}
          onReloadRequested={() => void loadDetail()}
        />
      )}
    </div>
  );
}

export function ReturnsPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('sales.write');
  const canReturnWithoutSale = hasPermission('sales.return_without_sale');
  const canOverridePrice = hasPermission('sales.price_override');

  const initialSaleId = readUrlParam('saleId');
  const [selectedReturnId, setSelectedReturnId] = useState<string | null>(() =>
    readUrlParam('return'),
  );
  const [summary, setSummary] = useState<ReturnsSummaryResponse | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseRecordDto[]>([]);
  const [list, setList] = useState<ReturnsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [status, setStatus] = useState<'all' | ReturnStatus>('all');
  const [source, setSource] = useState<'all' | ReturnSource>('all');
  const [linked, setLinked] = useState<'all' | 'with_sale' | 'without_sale'>('all');
  const [warehouseId, setWarehouseId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<ReturnSortBy>('returned_at');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [initialActionNew] = useState<boolean>(() => readUrlParam('action') === 'new');
  const [createOpen, setCreateOpen] = useState<boolean>(
    () => Boolean(initialSaleId) || (readUrlParam('action') === 'new' && canWrite),
  );

  useEffect(() => {
    if (initialActionNew) {
      clearActionQueryParam();
    }
  }, [initialActionNew]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(q);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  const loadMeta = useCallback(async () => {
    try {
      const [sumRes, whRes] = await Promise.all([
        apiClient.getReturnsSummary(),
        apiClient.getReturnsWarehouses(),
      ]);
      setSummary(sumRes);
      setWarehouses(whRes.items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить сводку возвратов (проверьте применение миграции 0014).',
      );
    }
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getReturnsList({
        q: debouncedQ || undefined,
        status,
        source,
        linked,
        warehouseId: warehouseId || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      setList(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить список возвратов.');
    } finally {
      setLoading(false);
    }
  }, [debouncedQ, status, source, linked, warehouseId, dateFrom, dateTo, sortBy, sortDir, page, pageSize]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openReturn = (id: string) => {
    setSelectedReturnId(id);
    window.history.pushState({}, '', `/returns?return=${encodeURIComponent(id)}`);
  };

  const closeReturn = () => {
    setSelectedReturnId(null);
    window.history.pushState({}, '', '/returns');
  };

  if (selectedReturnId) {
    return (
      <ReturnDetailView
        returnId={selectedReturnId}
        warehouses={warehouses}
        onBack={closeReturn}
        onOpenReturn={openReturn}
        onNavigate={onNavigate}
        onChanged={() => {
          void loadMeta();
          void loadList();
        }}
      />
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Возвраты"
        meta={summary ? `${formatInt(summary.totalReturns)} док.` : undefined}
        action={
          <div className="flex items-center gap-2">
            <Button size="md" variant="ghost" onClick={() => onNavigate('/sales')}>
              <ArrowLeft className="w-4 h-4" strokeWidth={ICON_STROKE} />
              Продажи
            </Button>
            <Button
              size="md"
              variant="secondary"
              title="Обновить"
              aria-label="Обновить"
              onClick={() => {
                void loadMeta();
                void loadList();
              }}
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={ICON_STROKE}
              />
            </Button>
            {canWrite && (
              <Button size="md" variant="primary" onClick={() => setCreateOpen(true)}>
                <Plus className="w-4 h-4" strokeWidth={2} />
                Новый возврат
              </Button>
            )}
          </div>
        }
      />

      {error && (
        <SurfaceCard tone="rose" padding="sm">
          <div className="flex items-start gap-2 text-[12.5px] text-[var(--status-error)]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
            <span>{error}</span>
          </div>
        </SurfaceCard>
      )}

      {summary && (
        <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 sm:divide-x divide-[var(--divider)]">
          <div className="px-4 py-3">
            <div className="text-[11px] text-[var(--text-muted)]">Всего возвратов</div>
            <div className="text-[18px] font-semibold tabular-nums mt-0.5">
              {formatInt(summary.totalReturns)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              ERP: {formatInt(summary.erpReturns)} · CloudShop: {formatInt(summary.cloudshopReturns)}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[11px] text-[var(--text-muted)]">Черновики</div>
            <div className="text-[18px] font-semibold tabular-nums mt-0.5">
              {formatInt(summary.draftCount)}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[11px] text-[var(--text-muted)]">На проверке</div>
            <div className="text-[18px] font-semibold tabular-nums text-[var(--status-warn)] mt-0.5">
              {formatInt(summary.pendingReviewCount)}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[11px] text-[var(--text-muted)]">Проведено</div>
            <div className="text-[18px] font-semibold tabular-nums text-[var(--status-ok)] mt-0.5">
              {formatInt(summary.postedCount)}
            </div>
          </div>
          <div className="px-4 py-3 col-span-2 lg:col-span-1">
            <div className="text-[11px] text-[var(--text-muted)]">Сумма возвратов</div>
            <div className="text-[18px] font-semibold tabular-nums mt-0.5">
              {formatMoney(summary.postedRefundTotal)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              ERP: {formatMoney(summary.erpPostedRefundTotal)}
            </div>
          </div>
        </div>
      )}

      <SurfaceCard className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedTabs
            value={status}
            onChange={(next) => {
              setStatus(next);
              setPage(1);
            }}
            options={[
              { id: 'all', label: 'Все' },
              { id: 'draft', label: 'Черновики' },
              { id: 'pending_review', label: 'На проверке' },
              { id: 'posted', label: 'Проведённые' },
              { id: 'cancelled', label: 'Отменённые' },
            ]}
          />
          <SegmentedTabs
            size="sm"
            value={source}
            onChange={(next) => {
              setSource(next);
              setPage(1);
            }}
            options={[
              { id: 'all', label: 'Все источники' },
              { id: 'erp', label: 'ERP' },
              { id: 'cloudshop', label: 'CloudShop' },
            ]}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div className="relative lg:col-span-2">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
              strokeWidth={ICON_STROKE}
            />
            <FieldInput
              size="sm"
              className="pl-8"
              placeholder="Номер возврата, продажи или покупатель..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <FieldSelect
            size="sm"
            value={linked}
            onChange={(e) => {
              setLinked(e.target.value as 'all' | 'with_sale' | 'without_sale');
              setPage(1);
            }}
          >
            <option value="all">Все типы</option>
            <option value="with_sale">По продаже</option>
            <option value="without_sale">Без продажи</option>
          </FieldSelect>
          <FieldSelect
            size="sm"
            value={warehouseId}
            onChange={(e) => {
              setWarehouseId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Все склады</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </FieldSelect>
          <FieldInput
            size="sm"
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
          />
          <FieldInput
            size="sm"
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <div className="flex justify-end">
          <div className="w-40">
            <FieldSelect
              size="sm"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [f, d] = e.target.value.split(':') as [ReturnSortBy, SortDirection];
                setSortBy(f);
                setSortDir(d);
              }}
            >
              <option value="returned_at:desc">Дата: новые</option>
              <option value="returned_at:asc">Дата: старые</option>
              <option value="total_amount:desc">Сумма: убыв.</option>
              <option value="total_amount:asc">Сумма: возр.</option>
            </FieldSelect>
          </div>
        </div>

        <DataTable
          headers={
            <>
              <TableHeadCell>Номер</TableHeadCell>
              <TableHeadCell>Дата</TableHeadCell>
              <TableHeadCell>Продажа</TableHeadCell>
              <TableHeadCell>Источник</TableHeadCell>
              <TableHeadCell>Покупатель</TableHeadCell>
              <TableHeadCell align="right">Сумма</TableHeadCell>
              <TableHeadCell>Статус</TableHeadCell>
            </>
          }
        >
          {loading ? (
            <TableEmptyRow colSpan={7}>Загрузка возвратов...</TableEmptyRow>
          ) : !list || list.items.length === 0 ? (
            <TableEmptyRow colSpan={7}>Возвраты не найдены.</TableEmptyRow>
          ) : (
            list.items.map((item) => {
              const st = statusInfo(item.status);
              return (
                <TableRow key={item.id}>
                  <TableCell emphasis>
                    <button
                      type="button"
                      onClick={() => openReturn(item.id)}
                      className="text-left hover:text-[var(--accent-blue-text)] hover:underline cursor-pointer tabular-nums"
                    >
                      {item.returnNumber}
                    </button>
                  </TableCell>
                  <TableCell tabular tone="secondary">{formatDateTime(item.returnedAt)}</TableCell>
                  <TableCell tabular tone="secondary">
                    {item.originalSaleNumber || (
                      <span className="text-[var(--status-warn)]">Без продажи</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusText tone={item.source === 'erp' ? 'info' : 'neutral'}>
                      {item.source === 'erp' ? 'ERP' : 'CloudShop'}
                    </StatusText>
                  </TableCell>
                  <TableCell className="max-w-[180px] truncate">
                    {item.customerName || '—'}
                  </TableCell>
                  <TableCell align="right" tabular emphasis>{formatMoney(item.totalAmount)}</TableCell>
                  <TableCell>
                    <StatusText tone={st.tone}>{st.label}</StatusText>
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </DataTable>

        {list && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--divider)]">
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              Всего: {formatInt(list.pagination.total)}
            </div>
            <div className="flex items-center gap-2">
              <div className="w-[116px]">
                <FieldSelect
                  size="sm"
                  value={String(pageSize)}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                >
                  <option value="25">25 на стр.</option>
                  <option value="50">50 на стр.</option>
                  <option value="100">100 на стр.</option>
                </FieldSelect>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </Button>
              <span className="text-[12px] tabular-nums">
                {list.pagination.page} / {list.pagination.totalPages}
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= list.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </Button>
            </div>
          </div>
        )}
      </SurfaceCard>

      {createOpen && (
        <ReturnEditorModal
          mode="create"
          initialSaleId={initialSaleId}
          warehouses={warehouses}
          canReturnWithoutSale={canReturnWithoutSale}
          canOverridePrice={canOverridePrice}
          onClose={() => setCreateOpen(false)}
          onSaved={(created) => {
            setCreateOpen(false);
            void loadMeta();
            void loadList();
            openReturn(created.id);
          }}
        />
      )}
    </div>
  );
}
