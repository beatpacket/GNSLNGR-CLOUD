import React, { useCallback, useEffect, useState } from 'react';
import { Link2, Plus, RefreshCw, Undo2 } from 'lucide-react';
import type {
  FinancialCounterpartyType,
  FinancialObligationDetailDto,
  FinancialObligationDto,
  FinancialObligationStatus,
  FinancialObligationType,
  PaymentDto,
} from '../../../../shared/finance-stage4c.ts';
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
import { apiClient } from '../../services/api.ts';
import {
  COUNTERPARTY_TYPE_LABELS,
  OBLIGATION_STATUS_LABELS,
  OBLIGATION_TYPE_LABELS,
  createIdempotencyKey,
  formatDateShort,
  formatMoneyRu,
  obligationStatusTone,
  todayIsoDate,
} from './financeFormatters.ts';

interface FinanceObligationsTabProps {
  canManageAllocations: boolean;
  onDataChanged: () => void;
}

export function FinanceObligationsTab({
  canManageAllocations,
  onDataChanged,
}: FinanceObligationsTabProps) {
  const [obligations, setObligations] = useState<FinancialObligationDto[]>([]);
  const [total, setTotal] = useState(0);
  const [postedPayments, setPostedPayments] = useState<PaymentDto[]>([]);

  // Filters
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create manual obligation
  const [showCreate, setShowCreate] = useState(false);
  const [obligationType, setObligationType] = useState<FinancialObligationType>('supplier_payable');
  const [counterpartyType, setCounterpartyType] = useState<FinancialCounterpartyType>('supplier');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [amountTotal, setAmountTotal] = useState('');
  const [occurredAt, setOccurredAt] = useState(todayIsoDate());
  const [dueDate, setDueDate] = useState('');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Detail & Allocation Drawer
  const [detail, setDetail] = useState<FinancialObligationDetailDto | null>(null);
  const [allocPaymentId, setAllocPaymentId] = useState('');
  const [allocAmount, setAllocAmount] = useState('');
  const [reversingAllocId, setReversingAllocId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [obRes, payRes] = await Promise.all([
        apiClient.listFinanceObligations({
          obligationType: (typeFilter || undefined) as FinancialObligationType | undefined,
          status: (statusFilter || undefined) as FinancialObligationStatus | undefined,
          overdueOnly,
          search: search || undefined,
          pageSize: 100,
        }),
        apiClient.listFinancePayments({ status: 'posted', pageSize: 100 }),
      ]);
      setObligations(obRes.items);
      setTotal(obRes.total);
      setPostedPayments(
        payRes.items.filter(
          (p) => p.direction !== 'internal_transfer' && Number(p.unallocatedAmount) > 0,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить взаиморасчёты');
    } finally {
      setLoading(false);
    }
  }, [typeFilter, statusFilter, overdueOnly, search]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.syncFinanceObligations({ limit: 200 });
      setNotice(
        `Синхронизация завершена: создано ${res.createdCount}, уже учтено ${res.skippedExistingCount}.`,
      );
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка синхронизации обязательств');
    } finally {
      setSyncing(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiClient.createFinanceObligation({
        obligationType,
        counterpartyType,
        counterpartyNameSnapshot: counterpartyName.trim(),
        sourceDocumentType: 'manual',
        amountTotal: amountTotal.trim(),
        occurredAt: new Date(`${occurredAt}T12:00:00.000Z`).toISOString(),
        dueDate: dueDate || null,
        comment: comment.trim() || null,
        idempotencyKey: createIdempotencyKey('ob'),
      });
      setNotice(`Обязательство ${created.obligationNumber} создано.`);
      setShowCreate(false);
      setCounterpartyName('');
      setAmountTotal('');
      setDueDate('');
      setComment('');
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания обязательства');
    } finally {
      setSubmitting(false);
    }
  };

  const openDetail = async (id: string) => {
    setError(null);
    try {
      const d = await apiClient.getFinanceObligationDetail(id);
      setDetail(d);
      setAllocAmount(d.amountRemaining);
      setAllocPaymentId('');
      setReversingAllocId(null);
      setReverseReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить карточку обязательства');
    }
  };

  const handleAllocate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !allocPaymentId) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createFinanceAllocation({
        paymentId: allocPaymentId,
        obligationId: detail.id,
        allocatedAmount: allocAmount.trim(),
      });
      setNotice(`Разнесение на сумму ${formatMoneyRu(allocAmount)} выполнено.`);
      await loadData();
      await openDetail(detail.id);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка разнесения платежа');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseAllocation = async (allocationId: string) => {
    if (!detail) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.reverseFinanceAllocation(allocationId, reverseReason.trim());
      setNotice('Разнесение сторнировано; остаток обязательства и платежа пересчитан.');
      setReversingAllocId(null);
      setReverseReason('');
      await loadData();
      await openDetail(detail.id);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сторнирования разнесения');
    } finally {
      setSubmitting(false);
    }
  };

  // Compatible posted payments for the opened obligation
  const compatiblePayments = detail
    ? postedPayments.filter((p) => {
        const needsInflow =
          detail.obligationType === 'customer_receivable' ||
          detail.obligationType === 'customer_prepayment' ||
          detail.obligationType === 'supplier_refund_receivable';
        return needsInflow ? p.direction === 'inflow' : p.direction === 'outflow';
      })
    : [];

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Взаиморасчёты с контрагентами"
        meta={`Записей: ${total}`}
        action={
          canManageAllocations && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={handleSync} disabled={syncing}>
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                {syncing ? 'Синхронизация...' : 'Сформировать из ERP-документов'}
              </Button>
              <Button size="sm" variant="primary" onClick={() => setShowCreate((v) => !v)}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                {showCreate ? 'Скрыть форму' : 'Новое обязательство'}
              </Button>
            </div>
          )
        }
      />

      {error && (
        <SurfaceCard padding="sm" tone="rose">
          <p className="text-[12.5px] text-[var(--status-error)]">{error}</p>
        </SurfaceCard>
      )}
      {notice && (
        <SurfaceCard padding="sm" tone="green">
          <p className="text-[12.5px] text-[var(--status-ok)]">{notice}</p>
        </SurfaceCard>
      )}

      {/* Filters */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 items-center">
        <FieldInput
          size="sm"
          placeholder="Поиск по номеру, контрагенту..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <FieldSelect
          size="sm"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
        >
          <option value="">Все типы обязательств</option>
          <option value="supplier_payable">Долг поставщику (КЗ)</option>
          <option value="third_party_expense_payable">Долг за доп. расходы (КЗ)</option>
          <option value="customer_receivable">Долг покупателя (ДЗ)</option>
          <option value="customer_prepayment">Аванс покупателя</option>
          <option value="customer_refund_payable">Возврат покупателю</option>
          <option value="supplier_refund_receivable">Возврат от поставщика</option>
        </FieldSelect>
        <FieldSelect
          size="sm"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">Все статусы</option>
          <option value="open">Открыто</option>
          <option value="partially_settled">Частично погашено</option>
          <option value="settled">Погашено</option>
          <option value="cancelled">Отменено</option>
        </FieldSelect>
        <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
          <input
            type="checkbox"
            checked={overdueOnly}
            onChange={(e) => setOverdueOnly(e.target.checked)}
          />
          Только просроченные
        </label>
      </div>

      {/* Create form */}
      {showCreate && canManageAllocations && (
        <SurfaceCard variant="elevated">
          <form onSubmit={handleCreate} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <FieldSelect
                label="Тип обязательства"
                value={obligationType}
                onChange={(e) => setObligationType(e.target.value as FinancialObligationType)}
              >
                <option value="supplier_payable">Долг поставщику (КЗ)</option>
                <option value="third_party_expense_payable">Долг стороннему подрядчику (КЗ)</option>
                <option value="customer_receivable">Долг покупателя (ДЗ)</option>
                <option value="customer_prepayment">Аванс покупателя</option>
                <option value="customer_refund_payable">Возврат покупателю</option>
                <option value="supplier_refund_receivable">Возврат от поставщика</option>
              </FieldSelect>
              <FieldSelect
                label="Тип контрагента"
                value={counterpartyType}
                onChange={(e) => setCounterpartyType(e.target.value as FinancialCounterpartyType)}
              >
                <option value="supplier">Поставщик</option>
                <option value="customer">Покупатель</option>
                <option value="other">Прочий контрагент</option>
              </FieldSelect>
              <FieldInput
                label="Контрагент"
                placeholder="ООО Поставщик / ФИО покупателя"
                value={counterpartyName}
                onChange={(e) => setCounterpartyName(e.target.value)}
                required
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <FieldInput
                label="Сумма обязательства (₽)"
                placeholder="25000.00"
                value={amountTotal}
                onChange={(e) => setAmountTotal(e.target.value)}
                required
              />
              <FieldInput
                label="Дата возникновения"
                type="date"
                value={occurredAt}
                onChange={(e) => setOccurredAt(e.target.value)}
                required
              />
              <FieldInput
                label="Срок оплаты (опционально)"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
              <FieldInput
                label="Комментарий"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>
                Отмена
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Сохранение...' : 'Создать обязательство'}
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {/* Obligations Table */}
      <DataTable
        headers={
          <>
            <TableHeadCell>Номер / документ</TableHeadCell>
            <TableHeadCell>Тип</TableHeadCell>
            <TableHeadCell>Контрагент</TableHeadCell>
            <TableHeadCell>Срок</TableHeadCell>
            <TableHeadCell align="right">Сумма</TableHeadCell>
            <TableHeadCell align="right">Погашено</TableHeadCell>
            <TableHeadCell align="right">Остаток</TableHeadCell>
            <TableHeadCell>Статус</TableHeadCell>
            <TableHeadCell align="right">Разнесение</TableHeadCell>
          </>
        }
      >
        {loading ? (
          <TableEmptyRow colSpan={9}>Загрузка обязательств...</TableEmptyRow>
        ) : obligations.length === 0 ? (
          <TableEmptyRow colSpan={9}>
            Обязательств не найдено. Нажмите «Сформировать из ERP-документов» для загрузки задолженностей из проведённых закупок, продаж и возвратов.
          </TableEmptyRow>
        ) : (
          obligations.map((o) => (
            <TableRow key={o.id}>
              <TableCell emphasis>
                <div>{o.obligationNumber}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {o.sourceDocumentNumber ?? o.sourceDocumentType}
                </div>
              </TableCell>
              <TableCell tone="secondary">{OBLIGATION_TYPE_LABELS[o.obligationType]}</TableCell>
              <TableCell>
                <div>{o.counterpartyName ?? '—'}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {COUNTERPARTY_TYPE_LABELS[o.counterpartyType]}
                </div>
              </TableCell>
              <TableCell tone="secondary" tabular>
                <div>{o.dueDate ? formatDateShort(o.dueDate) : '—'}</div>
                {o.isOverdue && (
                  <div className="text-[11px] text-[var(--status-error)]">
                    Просрочка {o.overdueDays} дн.
                  </div>
                )}
              </TableCell>
              <TableCell align="right" tabular>
                {formatMoneyRu(o.amountTotal)}
              </TableCell>
              <TableCell align="right" tabular tone="secondary">
                {formatMoneyRu(o.amountSettled)}
              </TableCell>
              <TableCell align="right" tabular emphasis>
                {formatMoneyRu(o.amountRemaining)}
              </TableCell>
              <TableCell>
                <StatusText tone={obligationStatusTone(o.status, o.isOverdue)}>
                  {o.isOverdue ? 'Просрочено' : OBLIGATION_STATUS_LABELS[o.status]}
                </StatusText>
              </TableCell>
              <TableCell align="right">
                <Button size="sm" variant="secondary" onClick={() => void openDetail(o.id)}>
                  <Link2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Открыть
                </Button>
              </TableCell>
            </TableRow>
          ))
        )}
      </DataTable>

      {/* Allocation & Detail Panel */}
      {detail && (
        <SurfaceCard variant="elevated" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                {detail.obligationNumber} · {OBLIGATION_TYPE_LABELS[detail.obligationType]}
              </h3>
              <p className="text-[12px] text-[var(--text-muted)] tabular-nums">
                {detail.counterpartyName} · Всего {formatMoneyRu(detail.amountTotal)} · Погашено{' '}
                {formatMoneyRu(detail.amountSettled)} · Остаток {formatMoneyRu(detail.amountRemaining)}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>
              Закрыть
            </Button>
          </div>

          {canManageAllocations &&
            (detail.status === 'open' || detail.status === 'partially_settled') && (
              <>
                <Divider />
                <form onSubmit={handleAllocate} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-6">
                    <FieldSelect
                      label="Проведённый платёж с нераспределённым остатком"
                      value={allocPaymentId}
                      onChange={(e) => setAllocPaymentId(e.target.value)}
                      required
                    >
                      <option value="">Выберите платёж</option>
                      {compatiblePayments.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.paymentNumber} · {p.counterpartyName ?? p.accountName} · доступно{' '}
                          {formatMoneyRu(p.unallocatedAmount)}
                        </option>
                      ))}
                    </FieldSelect>
                  </div>
                  <div className="md:col-span-3">
                    <FieldInput
                      label="Сумма разнесения (₽)"
                      value={allocAmount}
                      onChange={(e) => setAllocAmount(e.target.value)}
                      required
                    />
                  </div>
                  <div className="md:col-span-3">
                    <Button
                      type="submit"
                      variant="primary"
                      className="w-full"
                      disabled={submitting || !allocPaymentId}
                    >
                      Разнести платёж
                    </Button>
                  </div>
                </form>
              </>
            )}

          <Divider />
          <div className="space-y-2">
            <p className="text-[12px] font-medium text-[var(--text-secondary)]">
              Связанные разнесения ({detail.allocations.length})
            </p>
            {detail.allocations.length === 0 ? (
              <p className="text-[12px] text-[var(--text-muted)]">Разнесений пока нет.</p>
            ) : (
              detail.allocations.map((al) => (
                <div
                  key={al.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-1.5 border-t border-[var(--divider)] text-[12.5px]"
                >
                  <div>
                    <span className="font-medium">{al.paymentNumber}</span>{' '}
                    <span className="text-[var(--text-muted)]">
                      от {formatDateShort(al.paymentDate)}
                    </span>
                    {al.status === 'reversed' && (
                      <span className="ml-2 text-[var(--status-error)]">
                        Сторно: {al.reverseReason}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums font-medium">
                      {formatMoneyRu(al.allocatedAmount)}
                    </span>
                    {canManageAllocations && al.status === 'active' && (
                      <>
                        {reversingAllocId === al.id ? (
                          <div className="flex items-center gap-1.5">
                            <FieldInput
                              size="sm"
                              placeholder="Причина сторно"
                              value={reverseReason}
                              onChange={(e) => setReverseReason(e.target.value)}
                            />
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={submitting || reverseReason.trim().length < 3}
                              onClick={() => void handleReverseAllocation(al.id)}
                            >
                              ОК
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setReversingAllocId(al.id);
                              setReverseReason('');
                            }}
                          >
                            <Undo2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            Сторно
                          </Button>
                        )}
                      </>
                    )}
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
