import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Plus, Search, X } from 'lucide-react';
import type {
  WarehouseDocStatus,
  WarehouseDocType,
  WarehouseDocumentListItemDto,
  WarehouseFifoOverviewDto,
  WarehouseOperationKind,
  WarehouseRecordDto,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  docStatusMeta,
  formatWhDateTime,
  formatWhInt,
  formatWhMoney,
  formatWhQty,
  warehouseDocTypeLabel,
} from './warehouse-ui-helpers.ts';

type OperationFilter = 'all' | WarehouseOperationKind;

interface WarehouseDocumentsTabProps {
  warehouses: WarehouseRecordDto[];
  refreshToken: number;
  onCreateOperation: (kind: WarehouseOperationKind) => void;
  onOpenDocument: (docType: WarehouseDocType, id: string) => void;
  onCopiedDocument: (docType: WarehouseDocType, id: string) => void;
}

export function WarehouseDocumentsTab({
  warehouses,
  refreshToken,
  onCreateOperation,
  onOpenDocument,
  onCopiedDocument,
}: WarehouseDocumentsTabProps) {
  const { hasPermission } = useAuth();
  const canCreateReceipt = hasPermission('purchases.write');
  const canCreateInventoryDoc = hasPermission('inventory.write');

  const [operationFilter, setOperationFilter] = useState<OperationFilter>('all');
  const [statusFilter, setStatusFilter] = useState<WarehouseDocStatus | 'all'>('all');
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'erp' | 'cloudshop'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);

  const [items, setItems] = useState<WarehouseDocumentListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [costVisible, setCostVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fifoOverview, setFifoOverview] = useState<WarehouseFifoOverviewDto | null>(null);
  const [copyBusyId, setCopyBusyId] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 260);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [docsRes, fifoRes] = await Promise.all([
        apiClient.getWarehouseDocuments({
          operationKind: operationFilter === 'all' ? undefined : operationFilter,
          status: statusFilter === 'all' ? undefined : statusFilter,
          warehouseId: warehouseFilter || undefined,
          source: sourceFilter === 'all' ? undefined : sourceFilter,
          search: debouncedSearch || undefined,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          page,
          limit,
        }),
        apiClient.getWarehouseFifoOverview(warehouseFilter || undefined),
      ]);
      setItems(docsRes.items);
      setTotal(docsRes.total);
      setCostVisible(docsRes.costVisible);
      setFifoOverview(fifoRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить реестр документов склада');
    } finally {
      setLoading(false);
    }
  }, [
    operationFilter,
    statusFilter,
    warehouseFilter,
    sourceFilter,
    debouncedSearch,
    dateFrom,
    dateTo,
    page,
    limit,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshToken]);

  const handleCopy = async (doc: WarehouseDocumentListItemDto) => {
    setCopyBusyId(doc.id);
    try {
      const copied = await apiClient.copyWarehouseDocument(doc.docType, doc.id);
      onCopiedDocument(copied.docType, copied.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось скопировать документ');
    } finally {
      setCopyBusyId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="space-y-4">
      {/* Compact FIFO & BR-022 strip */}
      {fifoOverview && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <SurfaceCard padding="sm">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">Открытые партии FIFO</div>
            <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-[var(--text-primary)]">
              {formatWhInt(fifoOverview.openLayersCount)} слоёв · {formatWhQty(fifoOverview.openLayersQty, 'шт.')}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              {fifoOverview.unknownCostLayersCount > 0
                ? `Без себестоимости (unknown): ${formatWhInt(fifoOverview.unknownCostLayersCount)}`
                : 'Все открытые партии с ценой'}
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">Оценка FIFO по открытым партиям</div>
            <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-[var(--text-primary)]">
              {fifoOverview.costVisible
                ? fifoOverview.openLayersTotalValue !== null
                  ? formatWhMoney(fifoOverview.openLayersTotalValue)
                  : 'н/д'
                : 'Скрыто (RBAC)'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              Только по партиям с известной ценой
            </div>
          </SurfaceCard>

          <SurfaceCard padding="sm">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">Очередь дефицита BR-022</div>
            <div className="mt-0.5 text-[16px] font-semibold tabular-nums">
              <span
                className={
                  fifoOverview.openNegativeQueueCount > 0
                    ? 'text-[var(--status-warn)]'
                    : 'text-[var(--status-ok)]'
                }
              >
                {formatWhInt(fifoOverview.openNegativeQueueCount)} поз. ·{' '}
                {formatWhQty(fifoOverview.openNegativeQueueQty, 'шт.')}
              </span>
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              Погашается автоматически при следующей приёмке
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* Sub-navigation + Quick Create */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<OperationFilter>
          size="sm"
          value={operationFilter}
          onChange={(next) => {
            setOperationFilter(next);
            setPage(1);
          }}
          options={[
            { id: 'all', label: 'Все операции' },
            { id: 'receipt', label: 'Приёмка' },
            { id: 'write_off', label: 'Списание' },
            { id: 'adjustment', label: 'Корректировка' },
            { id: 'transfer', label: 'Перемещение' },
            { id: 'inventory_count', label: 'Инвентаризация' },
          ]}
        />

        <div className="flex flex-wrap items-center gap-1.5">
          {canCreateReceipt && (
            <Button size="sm" variant="primary" onClick={() => onCreateOperation('receipt')}>
              <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Приёмка
            </Button>
          )}
          {canCreateInventoryDoc && (
            <>
              <Button size="sm" variant="secondary" onClick={() => onCreateOperation('write_off')}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Списание
              </Button>
              <Button size="sm" variant="secondary" onClick={() => onCreateOperation('adjustment')}>
                Корректировка
              </Button>
              <Button size="sm" variant="secondary" onClick={() => onCreateOperation('transfer')}>
                Перемещение
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onCreateOperation('inventory_count')}
              >
                Инвентаризация
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Filters bar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
            strokeWidth={ICON_STROKE}
          />
          <FieldInput
            aria-label="Поиск по номеру, причине, накладной"
            placeholder="Поиск по номеру, причине, комментарию..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="pl-8 pr-8"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </button>
          )}
        </div>

        <FieldSelect
          aria-label="Статус документа"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as WarehouseDocStatus | 'all');
            setPage(1);
          }}
          className="w-[155px]"
        >
          <option value="all">Все статусы</option>
          <option value="draft">Черновики</option>
          <option value="pending_review">На проверке</option>
          <option value="posted">Проведённые</option>
          <option value="cancelled">Отменённые</option>
        </FieldSelect>

        {warehouses.length > 0 && (
          <FieldSelect
            aria-label="Склад"
            value={warehouseFilter}
            onChange={(e) => {
              setWarehouseFilter(e.target.value);
              setPage(1);
            }}
            className="w-[190px]"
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
          aria-label="Источник"
          value={sourceFilter}
          onChange={(e) => {
            setSourceFilter(e.target.value as 'all' | 'erp' | 'cloudshop');
            setPage(1);
          }}
          className="w-[150px]"
        >
          <option value="all">Все источники</option>
          <option value="erp">Только ERP</option>
          <option value="cloudshop">CloudShop</option>
        </FieldSelect>

        <FieldInput
          type="date"
          aria-label="Дата с"
          value={dateFrom}
          onChange={(e) => {
            setDateFrom(e.target.value);
            setPage(1);
          }}
          className="w-[140px]"
        />
        <FieldInput
          type="date"
          aria-label="Дата по"
          value={dateTo}
          onChange={(e) => {
            setDateTo(e.target.value);
            setPage(1);
          }}
          className="w-[140px]"
        />
      </div>

      {error && (
        <SurfaceCard padding="sm" tone="rose">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] text-[var(--status-error)]">{error}</span>
            <Button size="sm" onClick={() => void loadData()}>
              Повторить
            </Button>
          </div>
        </SurfaceCard>
      )}

      {/* Registry Table */}
      <DataTable
        headers={
          <>
            <TableHeadCell>Документ</TableHeadCell>
            <TableHeadCell>Дата</TableHeadCell>
            <TableHeadCell>Склад / Направление</TableHeadCell>
            <TableHeadCell align="right">Поз. / Кол-во</TableHeadCell>
            {costVisible && <TableHeadCell align="right">Сумма</TableHeadCell>}
            <TableHeadCell>Статус</TableHeadCell>
            <TableHeadCell align="right">Действия</TableHeadCell>
          </>
        }
      >
        {loading && items.length === 0 ? (
          [0, 1, 2, 3, 4].map((idx) => (
            <TableRow key={idx}>
              <td colSpan={costVisible ? 7 : 6} className="py-2">
                <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
              </td>
            </TableRow>
          ))
        ) : items.length === 0 ? (
          <TableEmptyRow colSpan={costVisible ? 7 : 6}>
            Складские документы по выбранным фильтрам не найдены.
          </TableEmptyRow>
        ) : (
          items.map((doc) => {
            const st = docStatusMeta(doc.status);
            const canCopyThis =
              doc.docType === 'purchase_receipt' ? canCreateReceipt : canCreateInventoryDoc;
            return (
              <TableRow key={`${doc.docType}-${doc.id}`}>
                <td className="py-2 px-2 max-w-[260px]">
                  <button
                    type="button"
                    onClick={() => onOpenDocument(doc.docType, doc.id)}
                    className="text-left group cursor-pointer w-full"
                  >
                    <div className="text-[13px] font-medium text-[var(--text-primary)] group-hover:underline truncate">
                      {warehouseDocTypeLabel(doc.docType, doc.adjustmentKind)} № {doc.documentNumber}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate">
                      {doc.supplierName
                        ? doc.supplierName
                        : doc.reason
                          ? doc.reason
                          : doc.source === 'erp'
                            ? 'GNSL ERP'
                            : 'CloudShop'}
                      {doc.negativeStockConfirmed ? ' · BR-022 минус' : ''}
                    </div>
                  </button>
                </td>
                <TableCell tone="secondary" tabular>
                  {formatWhDateTime(doc.docDate)}
                </TableCell>
                <TableCell tone="secondary" className="max-w-[220px] truncate">
                  {doc.toWarehouseName
                    ? `${doc.warehouseName} → ${doc.toWarehouseName}`
                    : doc.warehouseName}
                </TableCell>
                <TableCell align="right" tabular tone="secondary">
                  {formatWhInt(doc.itemsCount)} поз. · {formatWhQty(doc.totalQtyAbs)}
                </TableCell>
                {costVisible && (
                  <TableCell align="right" tabular emphasis>
                    {doc.totalAmount !== null ? formatWhMoney(doc.totalAmount) : '—'}
                  </TableCell>
                )}
                <TableCell>
                  <StatusText tone={st.tone}>{st.label}</StatusText>
                </TableCell>
                <TableCell align="right">
                  <div className="inline-flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onOpenDocument(doc.docType, doc.id)}
                    >
                      Открыть
                    </Button>
                    {canCopyThis && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={copyBusyId === doc.id}
                        onClick={() => void handleCopy(doc)}
                        title="Копировать документ в новый черновик"
                      >
                        <Copy className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            );
          })
        )}
      </DataTable>

      {/* Pagination */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--divider)]">
        <div className="flex items-center gap-3 text-[12px] text-[var(--text-muted)] tabular-nums">
          <span>
            {total > 0
              ? `Показано ${formatWhInt((page - 1) * limit + 1)}–${formatWhInt(
                  Math.min(page * limit, total),
                )} из ${formatWhInt(total)}`
              : 'Записей не найдено'}
          </span>
          <FieldSelect
            aria-label="Строк на странице"
            size="sm"
            value={String(limit)}
            onChange={(e) => {
              setLimit(Number(e.target.value));
              setPage(1);
            }}
            className="w-[74px]"
          >
            <option value="25">25</option>
            <option value="50">50</option>
            <option value="100">100</option>
          </FieldSelect>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          </Button>
          <span className="text-[12px] text-[var(--text-secondary)] tabular-nums px-2">
            {page} / {totalPages}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          </Button>
        </div>
      </div>
    </div>
  );
}
