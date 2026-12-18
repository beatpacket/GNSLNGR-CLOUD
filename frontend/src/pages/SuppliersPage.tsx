import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Info,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import type {
  DocumentStatus,
  SortDirection,
  SupplierDetailResponse,
  SupplierOriginFilter,
  SupplierSortBy,
  SuppliersListResponse,
  SuppliersSummaryResponse,
  SupplierStatusFilter,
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
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import { ApiClientError, apiClient } from '../services/api.ts';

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

function formatMoney(val: string | null): string {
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
  const [detail, setDetail] = useState<SupplierDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canOpenDocuments = hasPermission('documents.read') || hasPermission('purchases.read');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getSupplierDetail(supplierId);
      setDetail(data);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 404) {
        setError('Карточка поставщика не найдена в базе данных.');
      } else if (err instanceof ApiClientError && err.status === 403) {
        setError('У вашей текущей роли недостаточно прав для просмотра поставщика.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить карточку поставщика');
      }
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [supplierId]);

  useEffect(() => {
    void load();
  }, [load]);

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

  if (error || !detail) {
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
    onNavigate(`/documents?type=${encodeURIComponent(docType)}&id=${encodeURIComponent(docId)}`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          К списку поставщиков
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Обновить
        </Button>
      </div>

      {/* Prominent generic-supplier disclosure */}
      {detail.isGenericSourceSupplier && (
        <SurfaceCard padding="sm" className="border-[var(--status-warn)] bg-[var(--bg-subtle)]">
          <div className="flex items-start gap-2.5 text-[12px] text-[var(--text-primary)]">
            <AlertTriangle
              className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5"
              strokeWidth={ICON_STROKE}
            />
            <div className="space-y-0.5">
              <div className="font-medium">Обобщённый поставщик из исторического источника</div>
              <p className="text-[var(--text-secondary)]">
                Эта запись перенесена из CloudShop как техническое значение по умолчанию
                («Поставщик»). Привязанные к ней поступления не позволяют определить реального
                контрагента без первичных документов.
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
              <StatusText tone={detail.isActive ? 'ok' : 'neutral'}>
                {detail.isActive ? 'Активный' : 'Неактивный'}
              </StatusText>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel(detail.source)}</span>
              {detail.isGenericSourceSupplier && (
                <>
                  <span aria-hidden="true">·</span>
                  <StatusText tone="warn">Обобщённая запись источника</StatusText>
                </>
              )}
            </div>
            <h1 className="text-[18px] leading-6 font-medium text-[var(--text-primary)] break-words">
              {detail.name}
            </h1>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              Внешний ID: {detail.externalId || 'не указан'}
            </div>
          </div>

          <div className="md:text-right shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-[var(--divider)]">
            <div className="text-[11px] text-[var(--text-muted)]">Сумма поступлений</div>
            <div className="text-[22px] leading-7 font-medium text-[var(--text-primary)] tabular-nums">
              {detail.costVisible ? formatMoney(detail.stats.receiptsTotal) : 'Скрыто ролью'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums mt-0.5">
              Поступлений: {formatInt(detail.stats.receiptsCount)}
              {detail.stats.returnsCount > 0
                ? ` · Возвратов: ${formatInt(detail.stats.returnsCount)}`
                : ''}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5 pt-4 border-t border-[var(--divider)]">
          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Реквизиты</div>
            <div className="text-[13px] text-[var(--text-primary)] tabular-nums">
              ИНН: {detail.inn || 'не указан'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              КПП: {detail.kpp || 'не указан'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Контакты</div>
            <div className="text-[13px] text-[var(--text-primary)] tabular-nums">
              Телефон: {detail.phone || 'не указан'}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] break-all">
              Email: {detail.email || 'не указан'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Период поставок</div>
            <div className="text-[13px] text-[var(--text-primary)] tabular-nums">
              Первая: {formatDate(detail.stats.firstReceiptAt)}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
              Последняя: {formatDate(detail.stats.lastReceiptAt)}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--text-muted)]">Примечание</div>
            <div className="text-[13px] text-[var(--text-secondary)]">
              {detail.notes || 'Нет заметок'}
            </div>
          </div>
        </div>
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
      <section className="space-y-3">
        <SectionTitle
          title="Поступления и возвраты поставщику"
          meta={`Всего ${formatInt(detail.operationsTotal)} · показано ${formatInt(detail.operations.length)}`}
        />

        <SurfaceCard padding="sm">
          <div className="hidden md:block">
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
                              {op.docType === 'purchase_receipt'
                                ? 'Поступление'
                                : 'Возврат поставщику'}{' '}
                              № {op.docNumber}
                            </span>
                            <ExternalLink
                              className="w-3 h-3 text-[var(--text-muted)]"
                              strokeWidth={ICON_STROKE}
                            />
                          </button>
                        ) : (
                          <span>
                            {op.docType === 'purchase_receipt'
                              ? 'Поступление'
                              : 'Возврат поставщику'}{' '}
                            № {op.docNumber}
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
          </div>

          <div className="md:hidden divide-y divide-[var(--divider)]">
            {detail.operations.length === 0 ? (
              <div className="py-4 text-[12px] text-[var(--text-muted)]">
                Документы поступлений и возвратов по этому поставщику отсутствуют.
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
                        {op.docType === 'purchase_receipt' ? 'Поступление' : 'Возврат'} №{' '}
                        {op.docNumber}
                      </span>
                      <span className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                        {detail.costVisible ? formatMoney(op.totalAmount) : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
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
    </div>
  );
}

export function SuppliersPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [selectedId, setSelectedId] = useState<string | null>(() => readSupplierParamFromUrl());
  const [summary, setSummary] = useState<SuppliersSummaryResponse | null>(null);
  const [listData, setListData] = useState<SuppliersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
        description="Справочник поставщиков и история поступлений товара из базы ERP (только чтение)."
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

      {/* Honest historical data limitation banner */}
      {summary && summary.genericSupplierReceiptsCount > 0 && (
        <SurfaceCard padding="sm" className="bg-[var(--bg-subtle)]">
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
              техническая запись источника — реальные названия поставщиков не додумываются.
            </p>
          </div>
        </SurfaceCard>
      )}

      <SurfaceCard>
        <div className="space-y-3 pb-4 border-b border-[var(--divider)]">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            <div className="md:col-span-5 relative">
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

            <div className="md:col-span-4 flex items-center gap-2">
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

        {/* Desktop Table */}
        <div className="hidden md:block pt-2">
          <DataTable
            headers={
              <>
                <TableHeadCell>Поставщик</TableHeadCell>
                <TableHeadCell>Тип записи</TableHeadCell>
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
                      {item.isGenericSourceSupplier ? (
                        <StatusText tone="warn">Обобщённый (CloudShop)</StatusText>
                      ) : (
                        <StatusText tone="neutral">Именованный</StatusText>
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

        {/* Mobile Cards */}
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
                  {item.isGenericSourceSupplier ? (
                    <StatusText tone="warn">Обобщённый (CloudShop)</StatusText>
                  ) : (
                    <span className="text-[var(--text-muted)]">Именованный</span>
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
    </div>
  );
}
