import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GitMerge,
  Info,
  Mail,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import {
  canManageCustomerLifecycle,
  type CustomerActivityFilter,
  type CustomerContactFilter,
  type CustomerDetailResponse,
  type CustomerSortBy,
  type CustomersListResponse,
  type CustomersSummaryResponse,
  type CustomerStatusFilter,
  type DocumentStatus,
  type SortDirection,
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
import { CustomerFormModal } from './customers/CustomerFormModal.tsx';
import { CustomerMergeModal } from './customers/CustomerMergeModal.tsx';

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
const DATE_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

function formatInt(val: number): string {
  return INT_FMT.format(val);
}

function formatMoney(val: string | null): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = Number.parseFloat(val);
  if (!Number.isFinite(num)) return '—';
  return `${MONEY_FMT.format(num)} ₽`;
}

function formatQty(val: string): string {
  const num = Number.parseFloat(val);
  return Number.isFinite(num) ? QTY_FMT.format(num) : val;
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
  if (source === 'storefront') return 'Интернет-магазин';
  return source;
}

function genderLabel(gender: 'male' | 'female' | 'other' | null): string {
  if (gender === 'male') return 'Мужской';
  if (gender === 'female') return 'Женский';
  if (gender === 'other') return 'Другой';
  return 'Не указан';
}

function docStatusInfo(status: DocumentStatus): {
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

function paymentLabel(method: string | null): string {
  if (!method) return '—';
  const m = method.toLowerCase();
  if (m === 'cash') return 'Наличные';
  if (m === 'card') return 'Карта';
  if (m === 'mixed') return 'Смешанная';
  if (m === 'online') return 'Онлайн';
  if (m === 'bank_transfer') return 'Безнал';
  return method;
}

function readCustomerParamFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('customer');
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
          ? 'Покупатели не найдены'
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

function customerStatusInfo(item: {
  isActive: boolean;
  mergedIntoCustomerId: string | null;
}): { label: string; tone: 'ok' | 'warn' | 'neutral' } {
  if (item.mergedIntoCustomerId) {
    return { label: 'Объединён', tone: 'warn' };
  }
  if (!item.isActive) {
    return { label: 'В архиве', tone: 'neutral' };
  }
  return { label: 'Активный', tone: 'ok' };
}

function CustomerDetailView({
  customerId,
  onBack,
  onOpenCustomer,
  onNavigate,
  onChanged,
}: {
  customerId: string;
  onBack: () => void;
  onOpenCustomer: (id: string) => void;
  onNavigate: (path: string) => void;
  onChanged: () => void;
}) {
  const { user, hasPermission } = useAuth();
  const [detail, setDetail] = useState<CustomerDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [lifecycleConfirm, setLifecycleConfirm] = useState<'archive' | 'restore' | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState('');
  const [lifecycleSubmitting, setLifecycleSubmitting] = useState(false);

  const canOpenDocuments = hasPermission('documents.read') || hasPermission('sales.read');
  const canOpenProducts = hasPermission('products.read');
  const canWrite = hasPermission('customers.write');
  const canManageLifecycle = canWrite && canManageCustomerLifecycle(user?.roles);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionError(null);
    try {
      const data = await apiClient.getCustomerDetail(customerId);
      setDetail(data);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 404) {
        setError('Карточка покупателя не найдена в базе данных.');
      } else if (err instanceof ApiClientError && err.status === 403) {
        setError('У вашей текущей роли недостаточно прав для просмотра покупателя.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить карточку покупателя');
      }
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку покупателей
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

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку покупателей
        </Button>
        <SurfaceCard>
          <div className="space-y-3">
            <p className="text-[13px] text-[var(--status-error)]">
              {error || 'Покупатель не найден'}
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

  const openDocument = (docType: 'sale' | 'return', docId: string) => {
    if (!canOpenDocuments) return;
    onNavigate(`/documents?type=${encodeURIComponent(docType)}&id=${encodeURIComponent(docId)}`);
  };

  const handleLifecycleConfirm = async () => {
    if (!lifecycleConfirm) return;
    setLifecycleSubmitting(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated =
        lifecycleConfirm === 'archive'
          ? await apiClient.archiveCustomer(detail.id, {
              expectedVersion: detail.version,
              reason: lifecycleReason.trim() || null,
            })
          : await apiClient.restoreCustomer(detail.id, {
              expectedVersion: detail.version,
              reason: lifecycleReason.trim() || null,
            });
      setDetail(updated);
      setLifecycleConfirm(null);
      setLifecycleReason('');
      setActionNotice(
        lifecycleConfirm === 'archive'
          ? 'Карточка покупателя переведена в архив.'
          : 'Карточка покупателя восстановлена из архива.',
      );
      onChanged();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Не удалось изменить статус покупателя',
      );
    } finally {
      setLifecycleSubmitting(false);
    }
  };

  const statusInfo = customerStatusInfo(detail);
  const isMerged = Boolean(detail.mergedIntoCustomerId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку покупателей
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && !isMerged && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setActionNotice(null);
                setActionError(null);
                setEditOpen(true);
              }}
            >
              <Pencil className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Редактировать
            </Button>
          )}
          {canManageLifecycle && !isMerged && (
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setActionNotice(null);
                  setActionError(null);
                  setMergeOpen(true);
                }}
              >
                <GitMerge className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Объединить
              </Button>
              {detail.isActive ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setActionError(null);
                    setLifecycleReason('');
                    setLifecycleConfirm('archive');
                  }}
                >
                  <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  В архив
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setActionError(null);
                    setLifecycleReason('');
                    setLifecycleConfirm('restore');
                  }}
                >
                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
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

      {actionNotice && (
        <SurfaceCard padding="sm" tone="green">
          <div className="text-[12px] text-[var(--text-primary)]">{actionNotice}</div>
        </SurfaceCard>
      )}

      {isMerged && detail.mergedIntoCustomerId && (
        <SurfaceCard padding="sm" tone="amber">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-primary)]">
            <span>
              Карточка объединена в{' '}
              <strong>{detail.mergedIntoCustomerName || 'целевого покупателя'}</strong>. Новые
              продажи и редактирование выполняются в целевой карточке.
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onOpenCustomer(detail.mergedIntoCustomerId!)}
            >
              Открыть целевую карточку
            </Button>
          </div>
        </SurfaceCard>
      )}

      {lifecycleConfirm && (
        <SurfaceCard padding="sm" tone="neutral" className="border border-[var(--border-strong)]">
          <div className="space-y-3">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {lifecycleConfirm === 'archive'
                ? 'Перевести покупателя в архив?'
                : 'Восстановить покупателя из архива?'}
            </div>
            <p className="text-[12px] text-[var(--text-secondary)]">
              {lifecycleConfirm === 'archive'
                ? 'Запись не удаляется. Исторические продажи, возвраты и аналитические расчёты сохраняются. Карточка будет скрыта из обычного списка активных покупателей.'
                : 'Карточка снова появится в списке активных покупателей без изменения истории документов.'}
            </p>
            <FieldInput
              size="sm"
              label="Комментарий (необязательно)"
              value={lifecycleReason}
              onChange={(e) => setLifecycleReason(e.target.value)}
              placeholder="Причина изменения статуса..."
            />
            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={lifecycleSubmitting}
                onClick={() => setLifecycleConfirm(null)}
              >
                Отмена
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={lifecycleSubmitting}
                onClick={() => void handleLifecycleConfirm()}
              >
                {lifecycleSubmitting
                  ? 'Сохранение...'
                  : lifecycleConfirm === 'archive'
                    ? 'Подтвердить архивацию'
                    : 'Восстановить'}
              </Button>
            </div>
          </div>
        </SurfaceCard>
      )}

      {/* Main Profile Header */}
      <SurfaceCard>
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--text-muted)]">
              <span>Покупатель</span>
              <span aria-hidden="true">·</span>
              <StatusText tone={statusInfo.tone}>{statusInfo.label}</StatusText>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel(detail.source)}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">v{detail.version}</span>
              {detail.mergedFromCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    Объединено карточек: {formatInt(detail.mergedFromCount)}
                  </span>
                </>
              )}
            </div>
            <h1 className="text-[18px] leading-6 font-medium text-[var(--text-primary)] break-words">
              {detail.fullName}
            </h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Phone className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                {detail.contactsVisible ? detail.phone || 'Телефон не указан' : 'Скрыто ролью'}
              </span>
              <span className="inline-flex items-center gap-1.5 break-all">
                <Mail className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                {detail.contactsVisible ? detail.email || 'Email не указан' : 'Скрыто ролью'}
              </span>
            </div>
          </div>

          <div className="md:text-right shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-[var(--divider)]">
            <div className="text-[11px] text-[var(--text-muted)]">Сумма покупок</div>
            <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
              {detail.salesHistoryVisible ? formatMoney(detail.stats.salesTotal) : '—'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums mt-0.5">
              Продаж: {formatInt(detail.stats.salesCount)}
              {detail.stats.returnsCount > 0
                ? ` · Возвратов: ${formatInt(detail.stats.returnsCount)}`
                : ''}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5 pt-4 border-t border-[var(--divider)]">
          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Средний чек</div>
            <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
              {detail.salesHistoryVisible ? formatMoney(detail.stats.averageCheck) : '—'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              Последняя покупка: {formatDate(detail.stats.lastSaleAt)}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Скидка и бонусы</div>
            <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
              Скидка: {detail.discountPercent ? `${detail.discountPercent}%` : 'не задана'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              Бонусы: {formatMoney(detail.bonusBalance)}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Дополнительные данные</div>
            <div className="text-[13px] text-[var(--text-primary)]">
              Пол: {genderLabel(detail.gender)}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              День рождения: {detail.birthday ? formatDate(detail.birthday) : 'не указан'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Внешние связки</div>
            {detail.externalLinks.length > 0 ? (
              <div className="space-y-0.5">
                {detail.externalLinks.map((link) => (
                  <div
                    key={`${link.source}-${link.externalId}`}
                    className="text-[12px] text-[var(--text-secondary)] tabular-nums break-all"
                  >
                    {link.source}: {link.externalId}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[13px] text-[var(--text-secondary)]">Нет внешних привязок</div>
            )}
          </div>
        </div>

        {detail.notes && (
          <div className="mt-4 pt-3 border-t border-[var(--divider)]">
            <div className="text-[11px] text-[var(--text-muted)] mb-1">Заметка из карточки</div>
            <p className="text-[13px] text-[var(--text-secondary)] whitespace-pre-wrap">
              {detail.notes}
            </p>
          </div>
        )}
      </SurfaceCard>

      {/* Limitations */}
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

      {/* Operations History */}
      {detail.salesHistoryVisible && (
        <section className="space-y-3">
          <SectionTitle
            title="История операций"
            meta={`Всего ${formatInt(detail.operationsTotal)} · показано ${formatInt(detail.operations.length)}`}
          />

          <SurfaceCard padding="sm">
            {/* Desktop Table */}
            <div className="hidden md:block">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Документ</TableHeadCell>
                    <TableHeadCell>Дата</TableHeadCell>
                    <TableHeadCell>Статус</TableHeadCell>
                    <TableHeadCell>Оплата</TableHeadCell>
                    <TableHeadCell align="right">Позиций</TableHeadCell>
                    <TableHeadCell align="right">Сумма</TableHeadCell>
                  </>
                }
              >
                {detail.operations.length === 0 ? (
                  <TableEmptyRow colSpan={6}>
                    Привязанных продаж и возвратов для этого покупателя нет.
                  </TableEmptyRow>
                ) : (
                  detail.operations.map((op) => {
                    const st = docStatusInfo(op.status);
                    return (
                      <TableRow
                        key={`${op.docType}-${op.docId}`}
                        className={canOpenDocuments ? 'cursor-pointer' : ''}
                      >
                        <TableCell emphasis>
                          {canOpenDocuments ? (
                            <button
                              type="button"
                              onClick={() => openDocument(op.docType, op.docId)}
                              className="inline-flex items-center gap-1.5 text-left hover:underline cursor-pointer"
                            >
                              <span>
                                {op.docType === 'sale' ? 'Продажа' : 'Возврат'} № {op.docNumber}
                              </span>
                              <ExternalLink
                                className="w-3 h-3 text-[var(--text-muted)]"
                                strokeWidth={ICON_STROKE}
                              />
                            </button>
                          ) : (
                            <span>
                              {op.docType === 'sale' ? 'Продажа' : 'Возврат'} № {op.docNumber}
                            </span>
                          )}
                        </TableCell>
                        <TableCell tone="secondary" tabular>
                          {formatDateTime(op.docDate)}
                        </TableCell>
                        <TableCell>
                          <StatusText tone={st.tone}>{st.label}</StatusText>
                        </TableCell>
                        <TableCell tone="secondary">
                          {paymentLabel(op.paymentMethodSummary)}
                        </TableCell>
                        <TableCell align="right" tone="secondary" tabular>
                          {formatInt(op.itemsCount)}
                        </TableCell>
                        <TableCell align="right" emphasis tabular>
                          {formatMoney(op.totalAmount)}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </DataTable>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-[var(--divider)]">
              {detail.operations.length === 0 ? (
                <div className="py-4 text-[12px] text-[var(--text-muted)]">
                  Привязанных продаж и возвратов для этого покупателя нет.
                </div>
              ) : (
                detail.operations.map((op) => {
                  const st = docStatusInfo(op.status);
                  return (
                    <button
                      key={`${op.docType}-${op.docId}`}
                      type="button"
                      disabled={!canOpenDocuments}
                      onClick={() => openDocument(op.docType, op.docId)}
                      className="w-full text-left py-2.5 space-y-1 disabled:cursor-default cursor-pointer"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {op.docType === 'sale' ? 'Продажа' : 'Возврат'} № {op.docNumber}
                        </span>
                        <span className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                          {formatMoney(op.totalAmount)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
                        <span className="tabular-nums">{formatDateTime(op.docDate)}</span>
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </SurfaceCard>
        </section>
      )}

      {/* Purchased Products */}
      {detail.salesHistoryVisible && detail.purchasedProducts.length > 0 && (
        <section className="space-y-3">
          <SectionTitle
            title="Приобретённые товары"
            meta={`Топ ${formatInt(detail.purchasedProducts.length)} позиций по сумме покупок`}
          />

          <SurfaceCard padding="sm">
            <div className="hidden md:block">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Товар</TableHeadCell>
                    <TableHeadCell align="right">Покупок</TableHeadCell>
                    <TableHeadCell align="right">Количество</TableHeadCell>
                    <TableHeadCell align="right">Сумма</TableHeadCell>
                    <TableHeadCell align="right">Последняя дата</TableHeadCell>
                  </>
                }
              >
                {detail.purchasedProducts.map((item) => (
                  <TableRow key={item.productId}>
                    <TableCell className="max-w-[360px] truncate">
                      {canOpenProducts ? (
                        <button
                          type="button"
                          onClick={() =>
                            onNavigate(`/products?product=${encodeURIComponent(item.productId)}`)
                          }
                          className="text-left hover:underline truncate max-w-[340px] inline-flex items-center gap-1 cursor-pointer"
                          title={item.productName}
                        >
                          <span className="truncate">{item.productName}</span>
                          {!item.productIsActive && (
                            <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                              (архив)
                            </span>
                          )}
                        </button>
                      ) : (
                        <span className="truncate" title={item.productName}>
                          {item.productName}
                        </span>
                      )}
                    </TableCell>
                    <TableCell align="right" tone="secondary" tabular>
                      {formatInt(item.purchasesCount)}
                    </TableCell>
                    <TableCell align="right" tone="secondary" tabular>
                      {formatQty(item.totalQty)} {item.unit}
                    </TableCell>
                    <TableCell align="right" emphasis tabular>
                      {formatMoney(item.totalAmount)}
                    </TableCell>
                    <TableCell align="right" tone="muted" tabular>
                      {formatDate(item.lastPurchasedAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </DataTable>
            </div>

            <div className="md:hidden divide-y divide-[var(--divider)]">
              {detail.purchasedProducts.map((item) => (
                <div key={item.productId} className="py-2.5 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[13px] font-medium text-[var(--text-primary)] line-clamp-2">
                      {item.productName}
                    </span>
                    <span className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                      {formatMoney(item.totalAmount)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)] tabular-nums">
                    <span>
                      {formatQty(item.totalQty)} {item.unit} · {formatInt(item.purchasesCount)} чек.
                    </span>
                    <span>{formatDate(item.lastPurchasedAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          </SurfaceCard>
        </section>
      )}

      {editOpen && (
        <CustomerFormModal
          mode="edit"
          initial={detail}
          onClose={() => setEditOpen(false)}
          onReloadRequested={() => void load()}
          onSaved={(saved) => {
            setDetail(saved);
            setEditOpen(false);
            setActionNotice('Изменения карточки покупателя сохранены.');
            onChanged();
          }}
        />
      )}

      {mergeOpen && (
        <CustomerMergeModal
          sourceCustomer={detail}
          onClose={() => setMergeOpen(false)}
          onMerged={(result) => {
            setMergeOpen(false);
            onChanged();
            onOpenCustomer(result.targetCustomerId);
          }}
        />
      )}
    </div>
  );
}

export function CustomersPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('customers.write');

  const [selectedId, setSelectedId] = useState<string | null>(() => readCustomerParamFromUrl());
  const [createOpen, setCreateOpen] = useState(false);
  const [summary, setSummary] = useState<CustomersSummaryResponse | null>(null);
  const [listData, setListData] = useState<CustomersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<CustomerStatusFilter>('active');
  const [activityFilter, setActivityFilter] = useState<CustomerActivityFilter>('all');
  const [contactFilter, setContactFilter] = useState<CustomerContactFilter>('all');
  const [sortBy, setSortBy] = useState<CustomerSortBy>('sales_count');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    const onPopState = () => {
      setSelectedId(readCustomerParamFromUrl());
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
      const data = await apiClient.getCustomersSummary();
      setSummary(data);
    } catch {
      // handled via main error state if list also fails
    }
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getCustomers({
        q: appliedQuery || undefined,
        status: statusFilter,
        activity: activityFilter,
        contacts: contactFilter,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      setListData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить список покупателей');
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, statusFilter, activityFilter, contactFilter, sortBy, sortDir, page, pageSize]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    if (!selectedId) {
      void loadList();
    }
  }, [selectedId, loadList]);

  const openCustomer = (id: string) => {
    const nextUrl = `/customers?customer=${encodeURIComponent(id)}`;
    window.history.pushState({}, '', nextUrl);
    setSelectedId(id);
  };

  const closeCustomer = () => {
    window.history.pushState({}, '', '/customers');
    setSelectedId(null);
  };

  const resetFilters = () => {
    setSearchInput('');
    setAppliedQuery('');
    setStatusFilter('active');
    setActivityFilter('all');
    setContactFilter('all');
    setSortBy('sales_count');
    setSortDir('desc');
    setPage(1);
  };

  if (selectedId) {
    return (
      <CustomerDetailView
        customerId={selectedId}
        onBack={closeCustomer}
        onOpenCustomer={openCustomer}
        onNavigate={onNavigate}
        onChanged={() => {
          void loadSummary();
        }}
      />
    );
  }

  const hasActiveFilters =
    Boolean(appliedQuery) ||
    statusFilter !== 'active' ||
    activityFilter !== 'all' ||
    contactFilter !== 'all';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Покупатели"
        meta={summary ? `${formatInt(summary.activeCustomers)} активных` : undefined}
        description="Управление карточками покупателей, поиск дубликатов, архивирование, объединение и история покупок."
        action={
          <div className="flex items-center gap-2">
            {canWrite && (
              <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Новый покупатель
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

      {/* Summary KPI Row */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">Активные карточки</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
              {formatInt(summary.activeCustomers)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              Архив: {formatInt(summary.archivedCustomers)} · Объед.:{' '}
              {formatInt(summary.mergedCustomers)}
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">С историей покупок</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
              {formatInt(summary.withSalesCount)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              Без покупок: {formatInt(summary.withoutSalesCount)}
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">Привязанные продажи</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
              {formatInt(summary.linkedSalesCount)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              из {formatInt(summary.totalSalesCount)} чеков
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] text-[var(--text-muted)]">Обезличенные продажи</div>
            <div className="text-[20px] leading-7 font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
              {formatInt(summary.anonymousSalesCount)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              Без карточки (customer_id = NULL)
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* Honest context note */}
      {summary && summary.anonymousSalesCount > 0 && (
        <SurfaceCard padding="sm" tone="blue">
          <div className="flex items-start gap-2.5 text-[12px] text-[var(--text-secondary)]">
            <Info
              className="w-4 h-4 text-[var(--accent-blue-text)] shrink-0 mt-0.5"
              strokeWidth={ICON_STROKE}
            />
            <p>
              В базе показано {formatInt(summary.totalCustomers)} реальных карточек покупателей.{' '}
              {formatInt(summary.anonymousSalesCount)} розничных продаж из CloudShop не имеют
              привязки к конкретному клиенту и намеренно хранятся обезличенно — фиктивные карточки
              не создаются, автоматическое объединение покупателей не выполняется.
            </p>
          </div>
        </SurfaceCard>
      )}

      {/* Filters & List */}
      <SurfaceCard>
        <div className="space-y-3 pb-4 border-b border-[var(--divider)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedTabs<CustomerStatusFilter>
              size="sm"
              value={statusFilter}
              onChange={(next) => {
                setStatusFilter(next);
                setPage(1);
              }}
              options={[
                { id: 'active', label: 'Активные' },
                { id: 'archived', label: 'Архив' },
                { id: 'merged', label: 'Объединённые' },
                { id: 'all', label: 'Все' },
              ]}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            <div className="md:col-span-5 relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                placeholder="Поиск по имени, телефону, email или внешнему ID..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            <div className="md:col-span-2">
              <FieldSelect
                size="sm"
                aria-label="Активность покупок"
                value={activityFilter}
                onChange={(e) => {
                  setActivityFilter(e.target.value as CustomerActivityFilter);
                  setPage(1);
                }}
              >
                <option value="all">Все по покупкам</option>
                <option value="with_sales">С покупками</option>
                <option value="without_sales">Без покупок</option>
              </FieldSelect>
            </div>

            <div className="md:col-span-2">
              <FieldSelect
                size="sm"
                aria-label="Наличие контактов"
                value={contactFilter}
                onChange={(e) => {
                  setContactFilter(e.target.value as CustomerContactFilter);
                  setPage(1);
                }}
              >
                <option value="all">Все контакты</option>
                <option value="with_contacts">Есть телефон/email</option>
                <option value="missing_contacts">Без контактов</option>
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
                      CustomerSortBy,
                      SortDirection,
                    ];
                    setSortBy(nextBy);
                    setSortDir(nextDir);
                    setPage(1);
                  }}
                >
                  <option value="sales_count:desc">Больше покупок</option>
                  <option value="sales_total:desc">Сумма покупок ↓</option>
                  <option value="last_sale_at:desc">Последняя покупка ↓</option>
                  <option value="full_name:asc">Имя А–Я</option>
                  <option value="full_name:desc">Имя Я–А</option>
                  <option value="updated_at:desc">Недавно обновлённые</option>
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

        {/* Desktop Table */}
        <div className="hidden md:block pt-2">
          <DataTable
            headers={
              <>
                <TableHeadCell>Покупатель</TableHeadCell>
                <TableHeadCell>Телефон</TableHeadCell>
                <TableHeadCell>Email</TableHeadCell>
                <TableHeadCell align="right">Покупок</TableHeadCell>
                <TableHeadCell align="right">Сумма</TableHeadCell>
                <TableHeadCell align="right">Последняя покупка</TableHeadCell>
              </>
            }
          >
            {loading ? (
              <TableEmptyRow colSpan={6}>Загрузка покупателей...</TableEmptyRow>
            ) : !listData || listData.items.length === 0 ? (
              <TableEmptyRow colSpan={6}>
                По заданным фильтрам покупатели не найдены.
              </TableEmptyRow>
            ) : (
              listData.items.map((item) => {
                const st = customerStatusInfo(item);
                return (
                <TableRow
                  key={item.id}
                  className="cursor-pointer"
                >
                  <TableCell emphasis className="max-w-[260px]">
                    <button
                      type="button"
                      onClick={() => openCustomer(item.id)}
                      className="text-left hover:underline truncate max-w-[240px] block cursor-pointer"
                      title={item.fullName}
                    >
                      {item.fullName}
                    </button>
                    {(statusFilter !== 'active' || !item.isActive || item.mergedIntoCustomerId) && (
                      <div className="mt-0.5 text-[11px]">
                        <StatusText tone={st.tone}>{st.label}</StatusText>
                      </div>
                    )}
                  </TableCell>
                  <TableCell tone="secondary" tabular>
                    {listData.contactsVisible ? item.phone || '—' : 'Скрыто'}
                  </TableCell>
                  <TableCell tone="secondary" className="max-w-[210px] truncate">
                    {listData.contactsVisible ? item.email || '—' : 'Скрыто'}
                  </TableCell>
                  <TableCell align="right" tabular>
                    {formatInt(item.salesCount)}
                  </TableCell>
                  <TableCell align="right" emphasis tabular>
                    {formatMoney(item.salesTotal)}
                  </TableCell>
                  <TableCell align="right" tone="muted" tabular>
                    {formatDate(item.lastSaleAt)}
                  </TableCell>
                </TableRow>
                );
              })
            )}
          </DataTable>
        </div>

        {/* Mobile Stacked Cards */}
        <div className="md:hidden divide-y divide-[var(--divider)]">
          {loading ? (
            <div className="py-6 text-[13px] text-[var(--text-muted)]">Загрузка покупателей...</div>
          ) : !listData || listData.items.length === 0 ? (
            <div className="py-6 text-[13px] text-[var(--text-muted)]">
              По заданным фильтрам покупатели не найдены.
            </div>
          ) : (
            listData.items.map((item) => {
              const st = customerStatusInfo(item);
              return (
              <button
                key={item.id}
                type="button"
                onClick={() => openCustomer(item.id)}
                className="w-full text-left py-3 space-y-1.5 cursor-pointer"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                    {item.fullName}
                  </span>
                  <span className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                    {formatMoney(item.salesTotal)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
                  <span className="tabular-nums truncate">
                    {listData.contactsVisible
                      ? item.phone || item.email || 'Контакты не указаны'
                      : 'Контакты скрыты'}
                  </span>
                  <span className="text-[var(--text-muted)] tabular-nums shrink-0">
                    Покупок: {formatInt(item.salesCount)}
                    {item.lastSaleAt ? ` · ${formatDate(item.lastSaleAt)}` : ''}
                  </span>
                </div>
                {(statusFilter !== 'active' || !item.isActive || item.mergedIntoCustomerId) && (
                  <div className="text-[11px]">
                    <StatusText tone={st.tone}>{st.label}</StatusText>
                  </div>
                )}
              </button>
              );
            })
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

      {createOpen && (
        <CustomerFormModal
          mode="create"
          onClose={() => setCreateOpen(false)}
          onSaved={(saved) => {
            setCreateOpen(false);
            void loadSummary();
            void loadList();
            openCustomer(saved.id);
          }}
        />
      )}
    </div>
  );
}
