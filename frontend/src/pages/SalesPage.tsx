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
  type SaleChannel,
  type SaleDetailDto,
  type SaleNegativeStockWarningDto,
  type SaleSortBy,
  type SalesListResponse,
  type SalesSummaryResponse,
  type SaleSource,
  type SaleStatus,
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
import {
  PeriodSwitcher,
  detectPeriodFromDates,
  getPeriodDateRange,
  type PeriodKey,
} from '../components/ui/PeriodSwitcher.tsx';
import { ApiClientError, apiClient } from '../services/api.ts';
import { SaleEditorModal } from './sales/SaleEditorModal.tsx';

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
  const num = Number.parseFloat(val);
  if (!Number.isFinite(num)) return '—';
  return `${MONEY_FMT.format(num)} ₽`;
}

function formatQty(val: string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = Number.parseFloat(val);
  return Number.isFinite(num) ? QTY_FMT.format(num) : val;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE_TIME_FMT.format(d);
}

function statusInfo(status: SaleStatus): {
  label: string;
  tone: 'ok' | 'info' | 'warn' | 'error' | 'neutral';
} {
  switch (status) {
    case 'posted':
      return { label: 'Проведена', tone: 'ok' };
    case 'pending_review':
      return { label: 'На проверке', tone: 'warn' };
    case 'cancelled':
      return { label: 'Отменена', tone: 'error' };
    case 'draft':
    default:
      return { label: 'Черновик', tone: 'neutral' };
  }
}

function channelLabel(channel: SaleChannel): string {
  return channel === 'online_store' ? 'Интернет-магазин' : 'Розница (касса)';
}

function sourceLabel(source: SaleSource): string {
  return source === 'cloudshop' ? 'CloudShop' : 'ERP';
}

function paymentLabel(method: string | null): string {
  if (!method) return '—';
  switch (method) {
    case 'cash':
      return 'Наличные';
    case 'card':
      return 'Карта';
    case 'sbp':
      return 'СБП';
    case 'mixed':
      return 'Смешанная';
    case 'unknown':
      return 'Не указана';
    default:
      return method;
  }
}

function completenessLabel(c: 'full' | 'partial' | 'missing' | null): string {
  if (c === 'full') return 'Полная (FIFO)';
  if (c === 'partial') return 'Частичная (FIFO)';
  if (c === 'missing') return 'Не рассчитана';
  return '—';
}

function readUrlParam(name: string): string | null {
  const params = new URLSearchParams(window.location.search);
  const v = params.get(name);
  return v && v.trim().length > 0 ? v.trim() : null;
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
          ? 'Продажи не найдены'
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

function extractShortagesFromError(err: ApiClientError): SaleNegativeStockWarningDto[] {
  const details = err.details as { shortages?: unknown } | undefined;
  if (details && Array.isArray(details.shortages)) {
    return details.shortages as SaleNegativeStockWarningDto[];
  }
  return [];
}

function SaleDetailView({
  saleId,
  warehouses,
  onBack,
  onOpenSale,
  onNavigate,
  onChanged,
}: {
  saleId: string;
  warehouses: WarehouseRecordDto[];
  onBack: () => void;
  onOpenSale: (id: string) => void;
  onNavigate: (path: string) => void;
  onChanged: () => void;
}) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('sales.write');
  const canPost = hasPermission('sales.post');
  const canCancelPerm = hasPermission('sales.cancel');
  const canOverridePrice = hasPermission('sales.price_override');

  const [detail, setDetail] = useState<SaleDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editOpen, setEditOpen] = useState(false);

  // Inline BR-022 negative stock confirmation panel
  const [shortages, setShortages] = useState<SaleNegativeStockWarningDto[] | null>(null);
  const [negativeReason, setNegativeReason] = useState('');

  // Inline cancel panel
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getSaleDetail(saleId);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить продажу.');
    } finally {
      setLoading(false);
    }
  }, [saleId]);

  useEffect(() => {
    setShortages(null);
    setCancelOpen(false);
    setCancelReason('');
    setNegativeReason('');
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
      const updated = await apiClient.submitSaleForReview(detail.id, {
        expectedVersion: detail.version,
      });
      setDetail(updated);
      setActionNotice('Продажа отправлена на проверку.');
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
      const updated = await apiClient.returnSaleToDraft(detail.id, {
        expectedVersion: detail.version,
      });
      setDetail(updated);
      setActionNotice('Продажа возвращена в черновик.');
      onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ошибка возврата в черновик.');
    } finally {
      setBusy(false);
    }
  };

  const handlePost = async (confirmNegative: boolean) => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await apiClient.postSale(detail.id, {
        expectedVersion: detail.version,
        confirmNegativeStock: confirmNegative,
        negativeStockReason: confirmNegative ? negativeReason.trim() || undefined : undefined,
      });
      setDetail(res.sale);
      setShortages(null);
      setNegativeReason('');
      setActionNotice(
        res.negativeStockConfirmed
          ? `Продажа проведена с подтверждённым уходом в минус (${res.shortagesCount} поз.).`
          : 'Продажа успешно проведена, складские остатки и FIFO обновлены.',
      );
      onChanged();
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        err.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED'
      ) {
        const list = extractShortagesFromError(err);
        setShortages(list);
      } else {
        setActionError(err instanceof Error ? err.message : 'Не удалось провести продажу.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancelConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const reason = cancelReason.trim();
    if (!reason) {
      setActionError('Укажите причину отмены продажи.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiClient.cancelSale(detail.id, {
        expectedVersion: detail.version,
        cancelReason: reason,
      });
      setDetail(updated);
      setCancelOpen(false);
      setCancelReason('');
      setActionNotice('Продажа отменена. Складские движения и FIFO скорректированы.');
      onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось отменить продажу.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    try {
      const copied = await apiClient.copySale(detail.id);
      onChanged();
      onOpenSale(copied.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось скопировать продажу.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку продаж
        </Button>
        <SurfaceCard>
          <p className="text-[13px] text-[var(--text-muted)]">Загрузка карточки продажи...</p>
        </SurfaceCard>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку продаж
        </Button>
        <SurfaceCard>
          <p className="text-[13px] text-[var(--status-error)]">
            {error || 'Продажа не найдена.'}
          </p>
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
  const isCashOnlySale = detail.paymentMethodSummary === 'cash';
  const cancelBlockedByPayment = detail.status === 'posted' && !isCashOnlySale;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку продаж
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onNavigate(`/documents?type=sale&id=${encodeURIComponent(detail.id)}`)}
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

      {/* Header card */}
      <SurfaceCard className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[20px] font-semibold text-[var(--text-primary)] tabular-nums">
                Продажа {detail.saleNumber}
              </h1>
              <StatusText tone={st.tone}>{st.label}</StatusText>
              <StatusText tone={isErp ? 'info' : 'neutral'}>
                {sourceLabel(detail.source)}
              </StatusText>
              <StatusText tone="neutral">{channelLabel(detail.channel)}</StatusText>
              {detail.isPreCutoverTest && (
                <StatusText tone="warn">Тестовый документ</StatusText>
              )}
            </div>
            <p className="text-[12.5px] text-[var(--text-muted)] tabular-nums">
              Дата продажи: {formatDateTime(detail.soldAt)} · Версия: v{detail.version}
              {detail.postedAt ? ` · Проведена: ${formatDateTime(detail.postedAt)}` : ''}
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
              <Button size="sm" variant="primary" onClick={() => void handlePost(false)} disabled={busy}>
                <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Провести
              </Button>
            )}
            {canCancelHere && (
              <Button
                size="sm"
                variant="secondary"
                className={cancelBlockedByPayment ? 'opacity-65' : ''}
                title={
                  cancelBlockedByPayment
                    ? 'Отмена возможна только при оплате наличными'
                    : undefined
                }
                onClick={() => {
                  if (cancelBlockedByPayment) {
                    setCancelOpen(false);
                    setShortages(null);
                    setActionNotice(null);
                    const isCardOrBank =
                      detail.paymentMethodSummary === 'card' ||
                      detail.paymentMethodSummary === 'sbp' ||
                      detail.paymentMethodSummary === 'mixed';
                    setActionError(
                      isCardOrBank
                        ? 'Отмена продажи заблокирована: оплата картой или безналичным способом уже передана в банк. Используйте кнопку «Оформить возврат».'
                        : 'Отмена проведённой продажи возможна только при оплате наличными. Для этой продажи используйте кнопку «Оформить возврат».',
                    );
                    return;
                  }
                  setActionError(null);
                  setCancelOpen((v) => !v);
                  setShortages(null);
                }}
                disabled={busy}
              >
                <XCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Отменить
              </Button>
            )}
            {canWrite && detail.status === 'posted' && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onNavigate(`/returns?saleId=${encodeURIComponent(detail.id)}`)}
                disabled={busy}
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Оформить возврат
              </Button>
            )}
            {canWrite && (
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
            <span>
              Исторический документ CloudShop. Изменение, проведение и отмена недоступны —
              запись доступна только для чтения и копирования в новый черновик ERP.
            </span>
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

        {/* Inline BR-022 negative stock confirmation panel */}
        {shortages && (
          <div className="rounded-[var(--radius-sm)] border border-[var(--status-warn)]/40 bg-[var(--accent-amber-bg)] p-4 space-y-3">
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5"
                strokeWidth={ICON_STROKE}
              />
              <div className="space-y-0.5">
                <p className="text-[13px] font-medium text-[var(--text-primary)]">
                  Недостаточно остатков на складе (BR-022)
                </p>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  Продажу можно провести с явным подтверждением ухода в минус. Фактический
                  отрицательный остаток и очередь себестоимости будут зафиксированы в учёте.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead>
                  <tr className="bg-[var(--table-header-bg)] text-[var(--text-secondary)]">
                    <th className="py-1.5 px-2.5 font-medium">Товар</th>
                    <th className="py-1.5 px-2 font-medium text-right">Текущий остаток</th>
                    <th className="py-1.5 px-2 font-medium text-right">Списание</th>
                    <th className="py-1.5 px-2 font-medium text-right">Будет после</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--divider)]">
                  {shortages.map((s) => (
                    <tr key={s.productId}>
                      <td className="py-1.5 px-2.5">
                        <div className="font-medium text-[var(--text-primary)]">
                          {s.productName}
                        </div>
                        {s.sku && (
                          <div className="text-[11px] text-[var(--text-muted)]">SKU: {s.sku}</div>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums">
                        {s.isUnknownStock ? (
                          <StatusText tone="warn">Неизвестен</StatusText>
                        ) : (
                          formatQty(s.currentPhysicalQty)
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums">
                        {formatQty(s.requestedQty)}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums font-medium text-[var(--status-error)]">
                        {formatQty(s.projectedQty)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <FieldInput
              id="negative-stock-reason"
              label="Комментарий к подтверждению (необязательно)"
              value={negativeReason}
              onChange={(e) => setNegativeReason(e.target.value)}
              placeholder="Например: поставка ожидается в течение дня, товар физически на витрине"
            />

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setShortages(null)}
                disabled={busy}
              >
                Отмена
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handlePost(true)}
                disabled={busy}
              >
                Подтвердить и провести в минус
              </Button>
            </div>
          </div>
        )}

        {/* Inline cancel confirmation panel */}
        {cancelOpen && (
          <form
            onSubmit={handleCancelConfirm}
            className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] p-4 space-y-3"
          >
            <div className="space-y-0.5">
              <p className="text-[13px] font-medium text-[var(--text-primary)]">
                Отмена продажи {detail.saleNumber}
              </p>
              <p className="text-[12px] text-[var(--text-secondary)]">
                {detail.status === 'posted'
                  ? 'Будут созданы сторнирующие складские движения и восстановлены FIFO-слои (Инвариант 5.1).'
                  : 'Документ будет переведён в статус «Отменена» без удаления из истории (BR-076).'}
              </p>
            </div>
            <FieldInput
              id="sale-cancel-reason"
              label="Причина отмены *"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Укажите обязательную причину отмены..."
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                type="button"
                onClick={() => setCancelOpen(false)}
                disabled={busy}
              >
                Закрыть
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={busy}>
                Подтвердить отмену
              </Button>
            </div>
          </form>
        )}

        {/* Summary metrics & metadata */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5 pt-3 border-t border-[var(--divider)]">
          <div className="space-y-0.5">
            <div className="text-[11.5px] text-[var(--text-muted)]">Склад</div>
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {detail.warehouseName}
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-[11.5px] text-[var(--text-muted)]">Покупатель</div>
            {detail.customer ? (
              <div>
                <button
                  type="button"
                  onClick={() =>
                    onNavigate(`/customers?customer=${encodeURIComponent(detail.customer!.id)}`)
                  }
                  className="text-[13px] font-medium text-[var(--accent-blue-text)] hover:underline cursor-pointer text-left"
                >
                  {detail.customer.fullName}
                </button>
                {detail.customerContactsVisible &&
                  (detail.customer.phone || detail.customer.email) && (
                    <div className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                      {detail.customer.phone || detail.customer.email}
                    </div>
                  )}
              </div>
            ) : (
              <div className="text-[13px] text-[var(--text-secondary)]">Розничный покупатель</div>
            )}
          </div>
          <div className="space-y-0.5">
            <div className="text-[11.5px] text-[var(--text-muted)]">Оплата</div>
            <div className="text-[13px] text-[var(--text-primary)]">
              {paymentLabel(detail.paymentMethodSummary)}
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-[11.5px] text-[var(--text-muted)]">Создал / Провёл</div>
            <div className="text-[12.5px] text-[var(--text-primary)]">
              {detail.actorName || '—'}
              {detail.postedByName ? ` / ${detail.postedByName}` : ''}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-[var(--divider)]">
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Подытог</div>
            <div className="text-[14px] font-medium tabular-nums text-[var(--text-primary)]">
              {formatMoney(detail.subtotalAmount)}
            </div>
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Скидка</div>
            <div className="text-[14px] font-medium tabular-nums text-[var(--text-primary)]">
              {formatMoney(detail.discountAmount)}
            </div>
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--text-muted)]">Итого</div>
            <div className="text-[16px] font-semibold tabular-nums text-[var(--text-primary)]">
              {formatMoney(detail.totalAmount)}
            </div>
          </div>
          {detail.costVisible && (
            <div>
              <div className="text-[11.5px] text-[var(--text-muted)]">
                Себестоимость ({completenessLabel(detail.costCompleteness)})
              </div>
              <div className="text-[14px] font-medium tabular-nums text-[var(--text-primary)]">
                {detail.totalCost !== null ? formatMoney(detail.totalCost) : '—'}
              </div>
              {detail.grossMargin !== null && (
                <div className="text-[11.5px] text-[var(--status-ok)] tabular-nums">
                  Маржа: {formatMoney(detail.grossMargin)}
                </div>
              )}
            </div>
          )}
        </div>

        {(detail.note || detail.cancelReason || detail.copiedFromId) && (
          <div className="space-y-1.5 pt-3 border-t border-[var(--divider)] text-[12.5px]">
            {detail.copiedFromId && (
              <div className="text-[var(--text-secondary)]">
                Скопировано из продажи:{' '}
                <button
                  type="button"
                  onClick={() => onOpenSale(detail.copiedFromId!)}
                  className="text-[var(--accent-blue-text)] hover:underline cursor-pointer"
                >
                  открыть исходный документ
                </button>
              </div>
            )}
            {detail.note && (
              <div className="text-[var(--text-secondary)]">
                <span className="text-[var(--text-muted)]">Комментарий: </span>
                {detail.note}
              </div>
            )}
            {detail.cancelReason && (
              <div className="text-[var(--status-error)]">
                Причина отмены: {detail.cancelReason}
                {detail.cancelledAt ? ` (${formatDateTime(detail.cancelledAt)})` : ''}
                {detail.cancelledByName ? ` · ${detail.cancelledByName}` : ''}
              </div>
            )}
          </div>
        )}
      </SurfaceCard>

      {/* Items table */}
      <SurfaceCard className="space-y-3">
        <SectionTitle title="Позиции продажи" meta={`${detail.items.length} поз.`} />
        <DataTable
          headers={
            <>
              <TableHeadCell>Товар</TableHeadCell>
              <TableHeadCell align="right">Кол-во</TableHeadCell>
              <TableHeadCell align="right">Баз. цена</TableHeadCell>
              <TableHeadCell align="right">Цена</TableHeadCell>
              <TableHeadCell align="right">Скидка</TableHeadCell>
              <TableHeadCell align="right">Сумма</TableHeadCell>
              {detail.costVisible && <TableHeadCell align="right">Себест. ед.</TableHeadCell>}
            </>
          }
        >
          {detail.items.length === 0 ? (
            <TableEmptyRow colSpan={detail.costVisible ? 7 : 6}>Позиции отсутствуют</TableEmptyRow>
          ) : (
            detail.items.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="whitespace-normal min-w-[200px]">
                  {item.productId ? (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate(`/products?product=${encodeURIComponent(item.productId!)}`)
                      }
                      className="font-medium text-[var(--text-primary)] hover:text-[var(--accent-blue-text)] hover:underline cursor-pointer text-left"
                    >
                      {item.productName}
                    </button>
                  ) : (
                    <span className="font-medium text-[var(--text-primary)]">
                      {item.productName}
                    </span>
                  )}
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {item.sku ? `SKU: ${item.sku}` : 'Без SKU'}
                    {item.priceOverrideReason ? ` · Коррект.: ${item.priceOverrideReason}` : ''}
                  </div>
                </TableCell>
                <TableCell align="right" tabular>
                  {formatQty(item.qty)} {item.unit ?? ''}
                </TableCell>
                <TableCell align="right" tabular tone="muted">
                  {formatMoney(item.baseUnitPrice)}
                </TableCell>
                <TableCell align="right" tabular>
                  {formatMoney(item.unitPrice)}
                </TableCell>
                <TableCell align="right" tabular tone="secondary">
                  {Number.parseFloat(item.discountAmount || '0') > 0
                    ? `−${formatMoney(item.discountAmount)}${item.discountPercent ? ` (${item.discountPercent}%)` : ''}`
                    : '—'}
                </TableCell>
                <TableCell align="right" tabular emphasis>
                  {formatMoney(item.lineTotal)}
                </TableCell>
                {detail.costVisible && (
                  <TableCell align="right" tabular tone="secondary">
                    {item.unitCost !== null ? formatMoney(item.unitCost) : '—'}
                    {item.costSource && (
                      <div className="text-[10.5px] text-[var(--text-muted)]">
                        {item.costSource}
                      </div>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))
          )}
        </DataTable>
      </SurfaceCard>

      {/* Linked returns */}
      {detail.linkedReturns.length > 0 && (
        <SurfaceCard className="space-y-3">
          <SectionTitle
            title="Связанные возвраты"
            meta={`${detail.linkedReturns.length}`}
          />
          <DataTable
            headers={
              <>
                <TableHeadCell>Номер</TableHeadCell>
                <TableHeadCell>Дата</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell align="right">Сумма</TableHeadCell>
              </>
            }
          >
            {detail.linkedReturns.map((ret) => (
              <TableRow key={ret.id}>
                <TableCell emphasis>{ret.returnNumber}</TableCell>
                <TableCell tabular tone="secondary">
                  {formatDateTime(ret.returnedAt)}
                </TableCell>
                <TableCell>
                  <StatusText tone="neutral">{ret.status}</StatusText>
                </TableCell>
                <TableCell align="right" tabular>
                  {formatMoney(ret.totalAmount)}
                </TableCell>
              </TableRow>
            ))}
          </DataTable>
        </SurfaceCard>
      )}

      {/* Movements & FIFO allocations */}
      {detail.movementsVisible &&
        (detail.movements.length > 0 ||
          detail.fifoAllocations.length > 0 ||
          detail.negativeQueueEntries.length > 0) && (
          <SurfaceCard className="space-y-4">
            <SectionTitle title="Складские движения и FIFO" />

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
                    <TableCell tabular tone="muted">
                      {formatDateTime(m.occurredAt)}
                    </TableCell>
                    <TableCell>{m.productName}</TableCell>
                    <TableCell>
                      <StatusText tone={m.isReversal ? 'warn' : 'info'}>
                        {m.isReversal ? `${m.movementType} (сторно)` : m.movementType}
                      </StatusText>
                    </TableCell>
                    <TableCell align="right" tabular emphasis>
                      {formatQty(m.qtyDelta)}
                    </TableCell>
                    {detail.costVisible && (
                      <TableCell align="right" tabular tone="secondary">
                        {m.unitCost !== null ? formatMoney(m.unitCost) : '—'}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </DataTable>
            )}

            {detail.negativeQueueEntries.length > 0 && (
              <div className="space-y-2">
                <div className="text-[12.5px] font-medium text-[var(--status-warn)]">
                  Очередь непокрытых отрицательных остатков (BR-022)
                </div>
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Товар</TableHeadCell>
                      <TableHeadCell align="right">Нехватка</TableHeadCell>
                      <TableHeadCell align="right">Погашено</TableHeadCell>
                      <TableHeadCell>Статус</TableHeadCell>
                    </>
                  }
                >
                  {detail.negativeQueueEntries.map((q) => (
                    <TableRow key={q.id}>
                      <TableCell>{q.productName}</TableCell>
                      <TableCell align="right" tabular>
                        {formatQty(q.shortageQty)}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {formatQty(q.settledQty)}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={q.status === 'settled' ? 'ok' : 'warn'}>
                          {q.status}
                        </StatusText>
                      </TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </div>
            )}
          </SurfaceCard>
        )}

      {/* Audit log */}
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
                <TableCell tabular tone="muted">
                  {formatDateTime(a.createdAt)}
                </TableCell>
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
        <SaleEditorModal
          mode="edit"
          initial={detail}
          warehouses={warehouses}
          canOverridePrice={canOverridePrice}
          onClose={() => setEditOpen(false)}
          onSaved={(updated) => {
            setDetail(updated);
            setEditOpen(false);
            setActionNotice('Черновик продажи сохранён.');
            onChanged();
          }}
          onReloadRequested={() => void loadDetail()}
        />
      )}
    </div>
  );
}

export function SalesPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('sales.write');
  const canOverridePrice = hasPermission('sales.price_override');

  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(() =>
    readUrlParam('sale'),
  );
  const [summary, setSummary] = useState<SalesSummaryResponse | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseRecordDto[]>([]);
  const [list, setList] = useState<SalesListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [status, setStatus] = useState<'all' | SaleStatus>('all');
  const [channel, setChannel] = useState<'all' | SaleChannel>(() => {
    const ch = readUrlParam('channel');
    return ch === 'retail_pos' || ch === 'online_store' ? ch : 'all';
  });
  const [warehouseId, setWarehouseId] = useState('');
  const [customerIdFilter] = useState<string | undefined>(() => readUrlParam('customer') ?? undefined);
  const initialDateState = React.useMemo(() => {
    const urlFrom = readUrlParam('from') ?? '';
    const urlTo = readUrlParam('to') ?? '';
    if (urlFrom || urlTo) {
      return {
        period: detectPeriodFromDates(urlFrom, urlTo),
        dateFrom: urlFrom,
        dateTo: urlTo,
      };
    }
    const range = getPeriodDateRange('week');
    return {
      period: 'week' as PeriodKey,
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
    };
  }, []);
  const [period, setPeriod] = useState<PeriodKey>(initialDateState.period);
  const [dateFrom, setDateFrom] = useState(initialDateState.dateFrom);
  const [dateTo, setDateTo] = useState(initialDateState.dateTo);
  const [sortBy, setSortBy] = useState<SaleSortBy>('sold_at');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [createOpen, setCreateOpen] = useState<boolean>(
    () => readUrlParam('action') === 'new' && canWrite,
  );

  useEffect(() => {
    if (readUrlParam('action') === 'new') {
      const params = new URLSearchParams(window.location.search);
      params.delete('action');
      const qs = params.toString();
      window.history.replaceState({}, '', `/sales${qs ? `?${qs}` : ''}`);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(q);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  const loadWarehouses = useCallback(async () => {
    try {
      const whRes = await apiClient.getSalesWarehouses();
      setWarehouses(whRes.items);
      if (whRes.items.length === 1) {
        setWarehouseId(whRes.items[0].id);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить список складов.',
      );
    }
  }, []);

  const loadSummary = useCallback(async () => {
    try {
      const sumRes = await apiClient.getSalesSummary({
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        warehouseId: warehouseId || undefined,
      });
      setSummary(sumRes);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить сводку продаж (проверьте применение миграции 0014).',
      );
    }
  }, [dateFrom, dateTo, warehouseId]);

  const loadMeta = useCallback(async () => {
    await Promise.all([loadSummary(), loadWarehouses()]);
  }, [loadSummary, loadWarehouses]);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getSalesList({
        q: debouncedQ || undefined,
        status,
        channel,
        warehouseId: warehouseId || undefined,
        customerId: customerIdFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      setList(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить список продаж.',
      );
    } finally {
      setLoading(false);
    }
  }, [debouncedQ, status, channel, warehouseId, customerIdFilter, dateFrom, dateTo, sortBy, sortDir, page, pageSize]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openSale = (id: string) => {
    setSelectedSaleId(id);
    const params = new URLSearchParams(window.location.search);
    params.set('sale', id);
    window.history.pushState({}, '', `/sales?${params.toString()}`);
  };

  const closeSale = () => {
    setSelectedSaleId(null);
    const params = new URLSearchParams(window.location.search);
    params.delete('sale');
    const qs = params.toString();
    window.history.pushState({}, '', `/sales${qs ? `?${qs}` : ''}`);
  };

  if (selectedSaleId) {
    return (
      <SaleDetailView
        saleId={selectedSaleId}
        warehouses={warehouses}
        onBack={closeSale}
        onOpenSale={openSale}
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
        title="Продажи"
        meta={summary ? `${formatInt(summary.totalSales)} док.` : undefined}
        action={
          <div className="flex flex-wrap items-center gap-2.5">
            <PeriodSwitcher
              value={period}
              dateFrom={dateFrom}
              dateTo={dateTo}
              ariaLabel="Период продаж"
              onChange={(nextPeriod, range) => {
                setPeriod(nextPeriod);
                setDateFrom(range.dateFrom);
                setDateTo(range.dateTo);
                setPage(1);
              }}
              onCustomRangeChange={(range) => {
                setPeriod('custom');
                setDateFrom(range.dateFrom);
                setDateTo(range.dateTo);
                setPage(1);
              }}
            />
            <div className="flex items-center gap-2">
              <Button size="md" variant="secondary" onClick={() => onNavigate('/returns')}>
                <RotateCcw className="w-4 h-4" strokeWidth={ICON_STROKE} />
                Возвраты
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
                  Новая продажа
                </Button>
              )}
            </div>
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

      {/* Unified sleek summary strip */}
      {summary && (
        <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] grid grid-cols-2 divide-x divide-[var(--divider)]">
          <div className="px-4 py-3 flex flex-col justify-center">
            <div className="text-[11px] text-[var(--text-muted)]">Выручка</div>
            <div className="text-[24px] leading-tight font-semibold tabular-nums text-[var(--text-primary)] mt-0.5">
              {formatMoney(summary.postedRevenueTotal)}
            </div>
          </div>
          <div className="px-4 py-3 flex flex-col justify-center">
            <div className="text-[11px] text-[var(--text-muted)]">Всего продаж</div>
            <div className="text-[18px] leading-tight font-medium tabular-nums text-[var(--text-secondary)] mt-0.5">
              {formatInt(summary.totalSales)}
            </div>
          </div>
        </div>
      )}

      {/* Filters & table */}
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
              placeholder="Номер продажи, товар, покупатель..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>

          <FieldSelect
            size="sm"
            aria-label="Канал продажи"
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value as 'all' | SaleChannel);
              setPage(1);
            }}
          >
            <option value="all">Все каналы</option>
            <option value="retail_pos">Розница (касса)</option>
            <option value="online_store">Интернет-магазин</option>
          </FieldSelect>

          {warehouses.length > 1 ? (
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
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </FieldSelect>
          ) : warehouses.length === 1 ? (
            <div
              className="h-[var(--control-height-sm)] px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[12px] text-[var(--text-secondary)] flex items-center truncate"
              title={warehouses[0].name}
            >
              {warehouses[0].name}
            </div>
          ) : (
            <div className="h-[var(--control-height-sm)] px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[12px] text-[var(--text-muted)] flex items-center">
              Склад не задан
            </div>
          )}

          <FieldInput
            size="sm"
            type="date"
            aria-label="Дата с"
            value={dateFrom}
            onChange={(e) => {
              const next = e.target.value;
              setDateFrom(next);
              setPeriod(detectPeriodFromDates(next, dateTo));
              setPage(1);
            }}
          />

          <FieldInput
            size="sm"
            type="date"
            aria-label="Дата по"
            value={dateTo}
            onChange={(e) => {
              const next = e.target.value;
              setDateTo(next);
              setPeriod(detectPeriodFromDates(dateFrom, next));
              setPage(1);
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <div className="w-40">
            <FieldSelect
              size="sm"
              aria-label="Сортировка"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [field, dir] = e.target.value.split(':') as [SaleSortBy, SortDirection];
                setSortBy(field);
                setSortDir(dir);
              }}
            >
              <option value="sold_at:desc">Дата: новые</option>
              <option value="sold_at:asc">Дата: старые</option>
              <option value="total_amount:desc">Сумма: убыв.</option>
              <option value="total_amount:asc">Сумма: возр.</option>
              <option value="sale_number:desc">Номер: убыв.</option>
              <option value="sale_number:asc">Номер: возр.</option>
            </FieldSelect>
          </div>
        </div>

        <DataTable
          headers={
            <>
              <TableHeadCell className="w-[96px]">Номер</TableHeadCell>
              <TableHeadCell className="w-[74px]">Дата</TableHeadCell>
              <TableHeadCell>Товары</TableHeadCell>
              <TableHeadCell className="w-[104px]">Покупатель</TableHeadCell>
              <TableHeadCell align="right" className="w-[104px]">Сумма</TableHeadCell>
              {list?.costVisible && (
                <TableHeadCell align="right" className="w-[96px]">Себест.</TableHeadCell>
              )}
              <TableHeadCell className="w-[100px]">Статус</TableHeadCell>
            </>
          }
        >
          {loading ? (
            <TableEmptyRow colSpan={list?.costVisible ? 7 : 6}>Загрузка продаж...</TableEmptyRow>
          ) : !list || list.items.length === 0 ? (
            <TableEmptyRow colSpan={list?.costVisible ? 7 : 6}>
              Продажи по заданным фильтрам не найдены.
            </TableEmptyRow>
          ) : (
            list.items.map((item, index) => {
              const st = statusInfo(item.status);
              const preview = item.itemsPreview ?? [];
              const fmtQty = (raw: string) => {
                const n = Number.parseFloat(raw);
                if (!Number.isFinite(n)) return raw;
                return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, '');
              };
              const shortSaleNumber =
                item.saleNumber.startsWith('CS-SALE-') && item.saleNumber.length > 14
                  ? `CS-…${item.saleNumber.slice(-6)}`
                  : item.saleNumber;
              const dateObj = new Date(item.soldAt);
              const dayKey = Number.isNaN(dateObj.getTime())
                ? String(item.soldAt).slice(0, 10)
                : `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
              const prevItem = index > 0 ? list.items[index - 1] : null;
              const prevDateObj = prevItem ? new Date(prevItem.soldAt) : null;
              const prevDayKey = !prevItem
                ? dayKey
                : !prevDateObj || Number.isNaN(prevDateObj.getTime())
                  ? String(prevItem.soldAt).slice(0, 10)
                  : `${prevDateObj.getFullYear()}-${String(prevDateObj.getMonth() + 1).padStart(2, '0')}-${String(prevDateObj.getDate()).padStart(2, '0')}`;
              const isNewDay = sortBy === 'sold_at' && index > 0 && dayKey !== prevDayKey;
              const shortDate = Number.isNaN(dateObj.getTime())
                ? formatDateTime(item.soldAt)
                : dateObj.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
              const shortTime = Number.isNaN(dateObj.getTime())
                ? ''
                : dateObj.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
              const colCount = list.costVisible ? 7 : 6;
              return (
                <React.Fragment key={item.id}>
                  {isNewDay && (
                    <tr aria-hidden="true">
                      <td
                        colSpan={colCount}
                        className="h-2 bg-[#f1f3f5] dark:bg-[#14171c] p-0"
                      />
                    </tr>
                  )}
                  <TableRow
                    onClick={() => openSale(item.id)}
                    className="cursor-pointer"
                  >
                    <TableCell emphasis className="whitespace-nowrap">
                      <span
                        title={item.saleNumber}
                        className="text-[11.5px] tabular-nums font-medium text-[var(--text-primary)]"
                      >
                        {shortSaleNumber}
                      </span>
                    </TableCell>
                    <TableCell tabular tone="secondary" className="whitespace-nowrap">
                      <div className="text-[11px] leading-[1.25]">{shortDate}</div>
                      {shortTime && (
                        <div className="text-[10.5px] leading-[1.2] text-[var(--text-muted)]">
                          {shortTime}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="min-w-0 max-w-[340px]">
                      {preview.length > 0 ? (
                        <div className="space-y-0.5 text-[12.5px] leading-[1.35] min-w-0">
                          {preview.slice(0, 2).map((it, idx) => (
                            <div key={idx} className="truncate text-[var(--text-primary)]" title={it.productName}>
                              {it.productName}{' '}
                              <span className="text-[var(--text-muted)] tabular-nums">
                                × {fmtQty(it.qty)}
                              </span>
                            </div>
                          ))}
                          {item.itemsCount > 2 && (
                            <div className="text-[11px] text-[var(--text-muted)]">
                              + ещё {item.itemsCount - 2} поз.
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                          {item.itemsCount > 0 ? `${item.itemsCount} поз.` : '—'}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="max-w-[110px] truncate text-[12.5px]" tone="secondary">
                      {item.customerName || 'Розница'}
                    </TableCell>
                    <TableCell align="right" tabular emphasis className="whitespace-nowrap text-[12.5px]">
                      {formatMoney(item.totalAmount)}
                    </TableCell>
                    {list.costVisible && (
                      <TableCell align="right" tabular tone="secondary" className="whitespace-nowrap text-[12px]">
                        {item.totalCost !== null ? formatMoney(item.totalCost) : '—'}
                      </TableCell>
                    )}
                    <TableCell className="whitespace-nowrap">
                      <StatusText tone={st.tone}>{st.label}</StatusText>
                    </TableCell>
                  </TableRow>
                </React.Fragment>
              );
            })
          )}
        </DataTable>

        {list && (
          <PaginationBar
            page={list.pagination.page}
            totalPages={list.pagination.totalPages}
            pageSize={list.pagination.pageSize}
            total={list.pagination.total}
            onPageChange={setPage}
            onPageSizeChange={(next) => {
              setPageSize(next);
              setPage(1);
            }}
          />
        )}
      </SurfaceCard>

      {createOpen && (
        <SaleEditorModal
          mode="create"
          warehouses={warehouses}
          canOverridePrice={canOverridePrice}
          onClose={() => setCreateOpen(false)}
          onSaved={(created) => {
            setCreateOpen(false);
            void loadMeta();
            void loadList();
            openSale(created.id);
          }}
        />
      )}
    </div>
  );
}
