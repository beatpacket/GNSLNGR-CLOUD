import React, { useCallback, useEffect, useState } from 'react';
import { Check, Eye, Plus, XCircle } from 'lucide-react';
import type {
  AcquiringFeeStatus,
  FinancePaymentMethod,
  FinancialAccountDto,
  FinancialCategoryDto,
  FinancialCounterpartyType,
  PaymentDetailDto,
  PaymentDirection,
  PaymentDto,
  PaymentStatus,
  PosBridgeTransactionDto,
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
  ACQUIRING_FEE_STATUS_LABELS,
  PAYMENT_DIRECTION_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  createIdempotencyKey,
  formatDateTimeShort,
  formatMoneyRu,
  paymentStatusTone,
  todayIsoDate,
} from './financeFormatters.ts';

interface FinancePaymentsTabProps {
  dateFrom: string;
  dateTo: string;
  canWrite: boolean;
  canPost: boolean;
  onDataChanged: () => void;
}

export function FinancePaymentsTab({
  dateFrom,
  dateTo,
  canWrite,
  canPost,
  onDataChanged,
}: FinancePaymentsTabProps) {
  const [payments, setPayments] = useState<PaymentDto[]>([]);
  const [total, setTotal] = useState(0);
  const [accounts, setAccounts] = useState<FinancialAccountDto[]>([]);
  const [categories, setCategories] = useState<FinancialCategoryDto[]>([]);
  const [posBridge, setPosBridge] = useState<PosBridgeTransactionDto[]>([]);

  // Filters
  const [directionFilter, setDirectionFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [accountFilter, setAccountFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form
  const [showCreate, setShowCreate] = useState(false);
  const [direction, setDirection] = useState<PaymentDirection>('inflow');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<FinancePaymentMethod>('bank_transfer');
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayIsoDate());
  const [categoryId, setCategoryId] = useState('');
  const [counterpartyType, setCounterpartyType] = useState<string>('');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [purpose, setPurpose] = useState('');
  const [acquiringFeeStatus, setAcquiringFeeStatus] = useState<AcquiringFeeStatus>('not_applicable');
  const [grossAmount, setGrossAmount] = useState('');
  const [acquiringFeeAmount, setAcquiringFeeAmount] = useState('');
  const [posTxId, setPosTxId] = useState('');
  const [postImmediately, setPostImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Detail & cancel modal
  const [selectedDetail, setSelectedDetail] = useState<PaymentDetailDto | null>(null);
  const [cancelTarget, setCancelTarget] = useState<PaymentDto | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [payRes, accRes, catRes, posRes] = await Promise.all([
        apiClient.listFinancePayments({
          dateFrom,
          dateTo,
          direction: (directionFilter || undefined) as PaymentDirection | undefined,
          status: (statusFilter || undefined) as PaymentStatus | undefined,
          accountId: accountFilter || undefined,
          search: search || undefined,
          pageSize: 100,
        }),
        apiClient.listFinanceAccounts(),
        apiClient.listFinanceCategories(),
        apiClient.listFinancePosBridge({ onlyUnsettled: true, limit: 30 }).catch(() => ({
          items: [] as PosBridgeTransactionDto[],
        })),
      ]);
      setPayments(payRes.items);
      setTotal(payRes.total);
      setAccounts(accRes.items);
      setCategories(catRes.items);
      setPosBridge(posRes.items);
      if (!accountId && accRes.items.length > 0) {
        setAccountId(accRes.items[0]!.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить реестр платежей');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, directionFilter, statusFilter, accountFilter, search, accountId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSelectPosTx = (txId: string) => {
    setPosTxId(txId);
    const found = posBridge.find((x) => x.posTransactionId === txId);
    if (!found) return;
    setDirection(found.documentType === 'sale' ? 'inflow' : 'outflow');
    setPaymentMethod(found.paymentMethod);
    setAmount(found.amount);
    setPurpose(
      `POS ${found.documentType === 'sale' ? 'продажа' : 'возврат'} ${found.documentNumber ?? found.documentId.slice(0, 8)} (${found.cashRegisterName})`,
    );
    if (found.paymentMethod === 'card' || found.paymentMethod === 'sbp') {
      setGrossAmount(found.amount);
      setAcquiringFeeStatus('unknown');
    } else {
      setAcquiringFeeStatus('not_applicable');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.createFinancePayment({
        direction,
        accountId,
        toAccountId: direction === 'internal_transfer' ? toAccountId || null : null,
        paymentMethod,
        amount: amount.trim(),
        grossAmount: acquiringFeeStatus !== 'not_applicable' && grossAmount.trim() ? grossAmount.trim() : null,
        acquiringFeeAmount:
          acquiringFeeStatus === 'factual' || (acquiringFeeStatus === 'estimated_not_accounting' && acquiringFeeAmount.trim())
            ? acquiringFeeAmount.trim()
            : null,
        acquiringFeeStatus,
        posPaymentTransactionId: posTxId || null,
        paymentDate: new Date(`${paymentDate}T12:00:00.000Z`).toISOString(),
        counterpartyType:
          direction !== 'internal_transfer' && counterpartyType
            ? (counterpartyType as FinancialCounterpartyType)
            : null,
        counterpartyNameSnapshot:
          direction !== 'internal_transfer' && counterpartyName.trim()
            ? counterpartyName.trim()
            : null,
        categoryId: direction !== 'internal_transfer' && categoryId ? categoryId : null,
        purpose: purpose.trim() || null,
        idempotencyKey: createIdempotencyKey('pm'),
        postImmediately: canPost && postImmediately,
      });
      setNotice(
        `Платёж ${res.payment.paymentNumber} ${res.payment.status === 'posted' ? 'проведён' : 'создан как черновик'}.`,
      );
      setShowCreate(false);
      setAmount('');
      setGrossAmount('');
      setAcquiringFeeAmount('');
      setAcquiringFeeStatus('not_applicable');
      setPosTxId('');
      setPurpose('');
      setCounterpartyName('');
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания платежа');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePost = async (p: PaymentDto) => {
    setError(null);
    try {
      const updated = await apiClient.postFinancePayment(p.id, p.version);
      setNotice(`Платёж ${updated.paymentNumber} проведён.`);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка проведения платежа');
    }
  };

  const handleCancelConfirm = async () => {
    if (!cancelTarget) return;
    setSubmitting(true);
    setError(null);
    try {
      const updated = await apiClient.cancelFinancePayment(cancelTarget.id, {
        expectedVersion: cancelTarget.version,
        reason: cancelReason.trim(),
      });
      setNotice(`Платёж ${updated.paymentNumber} отменён с восстановлением остатков и сторно разнесений.`);
      setCancelTarget(null);
      setCancelReason('');
      if (selectedDetail?.id === updated.id) setSelectedDetail(updated);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка отмены платежа');
    } finally {
      setSubmitting(false);
    }
  };

  const openDetail = async (id: string) => {
    try {
      const d = await apiClient.getFinancePaymentDetail(id);
      setSelectedDetail(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить детали платежа');
    }
  };

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Реестр платежей и перемещений"
        meta={`Всего в выборке: ${total}`}
        action={
          canWrite && (
            <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
              <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              {showCreate ? 'Скрыть форму' : 'Новый платёж'}
            </Button>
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

      {/* Filter bar */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
        <FieldInput
          size="sm"
          placeholder="Поиск по номеру, контрагенту, назначению..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <FieldSelect
          size="sm"
          value={directionFilter}
          onChange={(e) => setDirectionFilter(e.target.value)}
        >
          <option value="">Все направления</option>
          <option value="inflow">Поступление</option>
          <option value="outflow">Выплата</option>
          <option value="internal_transfer">Внутренний перевод</option>
        </FieldSelect>
        <FieldSelect
          size="sm"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">Все статусы</option>
          <option value="posted">Проведён</option>
          <option value="draft">Черновик</option>
          <option value="cancelled">Отменён</option>
        </FieldSelect>
        <FieldSelect
          size="sm"
          value={accountFilter}
          onChange={(e) => setAccountFilter(e.target.value)}
        >
          <option value="">Все счета</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </FieldSelect>
      </div>

      {/* Create Payment Form */}
      {showCreate && canWrite && (
        <SurfaceCard variant="elevated">
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <FieldSelect
                label="Направление"
                value={direction}
                onChange={(e) => setDirection(e.target.value as PaymentDirection)}
              >
                <option value="inflow">Поступление</option>
                <option value="outflow">Выплата</option>
                <option value="internal_transfer">Внутренний перевод (BR-054)</option>
              </FieldSelect>
              <FieldSelect
                label={direction === 'internal_transfer' ? 'Со счёта' : 'Денежный счёт'}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                required
              >
                <option value="">Выберите счёт</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({formatMoneyRu(a.currentBalance)})
                  </option>
                ))}
              </FieldSelect>
              {direction === 'internal_transfer' ? (
                <FieldSelect
                  label="На счёт"
                  value={toAccountId}
                  onChange={(e) => setToAccountId(e.target.value)}
                  required
                >
                  <option value="">Выберите счёт-получатель</option>
                  {accounts
                    .filter((a) => a.id !== accountId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </FieldSelect>
              ) : (
                <FieldSelect
                  label="Финансовая статья"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                >
                  <option value="">Без статьи</option>
                  {categories
                    .filter((c) => (direction === 'inflow' ? c.kind === 'income' : c.kind === 'expense'))
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </FieldSelect>
              )}
              <FieldInput
                label="Дата платежа"
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                required
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <FieldSelect
                label="Способ оплаты"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as FinancePaymentMethod)}
              >
                <option value="cash">Наличные</option>
                <option value="card">Карта / эквайринг</option>
                <option value="sbp">СБП</option>
                <option value="bank_transfer">Банковский перевод</option>
                <option value="other">Прочее</option>
              </FieldSelect>
              <FieldInput
                label="Сумма зачисления / выплаты (net, ₽)"
                placeholder="10000.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
              {direction !== 'internal_transfer' && (
                <>
                  <FieldSelect
                    label="Тип контрагента"
                    value={counterpartyType}
                    onChange={(e) => setCounterpartyType(e.target.value)}
                  >
                    <option value="">Не указан</option>
                    <option value="customer">Покупатель</option>
                    <option value="supplier">Поставщик</option>
                    <option value="other">Прочий</option>
                  </FieldSelect>
                  <FieldInput
                    label="Контрагент"
                    placeholder="Название поставщика или покупателя"
                    value={counterpartyName}
                    onChange={(e) => setCounterpartyName(e.target.value)}
                  />
                </>
              )}
            </div>

            {/* POS Bridge selector (optional) */}
            {posBridge.length > 0 && direction !== 'internal_transfer' && (
              <FieldSelect
                label="Привязать к кассовой транзакции POS Stage 4B (опционально)"
                value={posTxId}
                onChange={(e) => handleSelectPosTx(e.target.value)}
              >
                <option value="">Не привязывать к POS-транзакции</option>
                {posBridge.map((t) => (
                  <option key={t.posTransactionId} value={t.posTransactionId}>
                    {t.documentNumber ?? t.documentId.slice(0, 8)} · {PAYMENT_METHOD_LABELS[t.paymentMethod]} ·{' '}
                    {formatMoneyRu(t.amount)} · {t.cashRegisterName}
                  </option>
                ))}
              </FieldSelect>
            )}

            {/* Acquiring Fee Block (BR-055) */}
            {direction === 'inflow' && (paymentMethod === 'card' || paymentMethod === 'sbp') && (
              <SurfaceCard padding="sm" variant="subtle" className="space-y-3">
                <p className="text-[12px] font-medium text-[var(--text-primary)]">
                  Эквайринг и сверка комиссии (BR-055)
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <FieldSelect
                    label="Статус комиссии"
                    value={acquiringFeeStatus}
                    onChange={(e) => setAcquiringFeeStatus(e.target.value as AcquiringFeeStatus)}
                  >
                    <option value="not_applicable">Без учёта комиссии</option>
                    <option value="factual">Фактическая (из выписки банка)</option>
                    <option value="estimated_not_accounting">Оценка по тарифу (не бухг.)</option>
                    <option value="unknown">Комиссия пока неизвестна</option>
                  </FieldSelect>
                  <FieldInput
                    label="Сумма по чеку (gross, ₽)"
                    placeholder="10250.00"
                    value={grossAmount}
                    onChange={(e) => setGrossAmount(e.target.value)}
                    disabled={acquiringFeeStatus === 'not_applicable'}
                  />
                  <FieldInput
                    label="Комиссия банка (₽)"
                    placeholder="250.00"
                    value={acquiringFeeAmount}
                    onChange={(e) => setAcquiringFeeAmount(e.target.value)}
                    disabled={
                      acquiringFeeStatus === 'not_applicable' || acquiringFeeStatus === 'unknown'
                    }
                  />
                </div>
              </SurfaceCard>
            )}

            <FieldInput
              label="Назначение / комментарий"
              placeholder="Оплата по накладной / инкассация в банк / зачисление эквайринга"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              {canPost ? (
                <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={postImmediately}
                    onChange={(e) => setPostImmediately(e.target.checked)}
                  />
                  Провести платёж сразу (обновит остаток счёта и войдёт в ДДС)
                </label>
              ) : (
                <span className="text-[12px] text-[var(--text-muted)]">
                  Платёж будет сохранён как черновик (нет права finance.payments.post).
                </span>
              )}
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>
                  Отмена
                </Button>
                <Button type="submit" variant="primary" disabled={submitting}>
                  {submitting ? 'Сохранение...' : 'Сохранить платёж'}
                </Button>
              </div>
            </div>
          </form>
        </SurfaceCard>
      )}

      {/* Cancel confirmation bar */}
      {cancelTarget && (
        <SurfaceCard variant="elevated" tone="rose" className="space-y-3">
          <p className="text-[13px] font-medium text-[var(--status-error)]">
            Отмена платежа {cancelTarget.paymentNumber} ({formatMoneyRu(cancelTarget.amount)})
          </p>
          <p className="text-[12px] text-[var(--text-secondary)]">
            Платёж не удаляется — статус станет «Отменён», остатки счетов будут скорректированы, активные разнесения и управленческие записи сторнированы.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[240px]">
              <FieldInput
                label="Причина отмены"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Ошибочное зачисление / дубль выписки"
              />
            </div>
            <Button
              variant="primary"
              size="sm"
              disabled={submitting || cancelReason.trim().length < 3}
              onClick={handleCancelConfirm}
            >
              Подтвердить отмену
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setCancelTarget(null);
                setCancelReason('');
              }}
            >
              Закрыть
            </Button>
          </div>
        </SurfaceCard>
      )}

      {/* Payments Table */}
      <DataTable
        headers={
          <>
            <TableHeadCell>Номер и дата</TableHeadCell>
            <TableHeadCell>Направление</TableHeadCell>
            <TableHeadCell>Счёт</TableHeadCell>
            <TableHeadCell>Контрагент / статья</TableHeadCell>
            <TableHeadCell align="right">Сумма (net)</TableHeadCell>
            <TableHeadCell align="right">Не разнесено</TableHeadCell>
            <TableHeadCell>Статус</TableHeadCell>
            <TableHeadCell align="right">Действия</TableHeadCell>
          </>
        }
      >
        {loading ? (
          <TableEmptyRow colSpan={8}>Загрузка платежей...</TableEmptyRow>
        ) : payments.length === 0 ? (
          <TableEmptyRow colSpan={8}>
            За выбранный период платежей не найдено.
          </TableEmptyRow>
        ) : (
          payments.map((p) => (
            <TableRow key={p.id}>
              <TableCell emphasis>
                <div>{p.paymentNumber}</div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  {formatDateTimeShort(p.paymentDate)}
                </div>
              </TableCell>
              <TableCell tone="secondary">
                <div>{PAYMENT_DIRECTION_LABELS[p.direction]}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {PAYMENT_METHOD_LABELS[p.paymentMethod]}
                </div>
              </TableCell>
              <TableCell tone="secondary">
                <div>{p.accountName}</div>
                {p.toAccountName && (
                  <div className="text-[11px] text-[var(--text-muted)]">→ {p.toAccountName}</div>
                )}
              </TableCell>
              <TableCell tone="secondary">
                <div>{p.counterpartyName ?? p.purpose ?? '—'}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {[
                    p.categoryName,
                    p.acquiringFeeStatus !== 'not_applicable'
                      ? `${ACQUIRING_FEE_STATUS_LABELS[p.acquiringFeeStatus]}${p.acquiringFeeAmount ? ` (${formatMoneyRu(p.acquiringFeeAmount)})` : ''}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </div>
              </TableCell>
              <TableCell align="right" tabular emphasis>
                {p.direction === 'inflow'
                  ? formatMoneyRu(p.amount, true)
                  : p.direction === 'outflow'
                    ? `−${formatMoneyRu(p.amount)}`
                    : formatMoneyRu(p.amount)}
              </TableCell>
              <TableCell align="right" tabular tone="secondary">
                {p.direction === 'internal_transfer' ? '—' : formatMoneyRu(p.unallocatedAmount)}
              </TableCell>
              <TableCell>
                <StatusText tone={paymentStatusTone(p.status)}>
                  {PAYMENT_STATUS_LABELS[p.status]}
                </StatusText>
              </TableCell>
              <TableCell align="right">
                <div className="inline-flex items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => void openDetail(p.id)}>
                    <Eye className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </Button>
                  {canPost && (p.status === 'draft' || p.status === 'pending_review') && (
                    <Button size="sm" variant="secondary" onClick={() => void handlePost(p)}>
                      <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      Провести
                    </Button>
                  )}
                  {canPost && p.status !== 'cancelled' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setCancelTarget(p);
                        setCancelReason('');
                      }}
                    >
                      <XCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))
        )}
      </DataTable>

      {/* Detail Drawer Card */}
      {selectedDetail && (
        <SurfaceCard variant="elevated" className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                Детали платежа {selectedDetail.paymentNumber}
              </h3>
              <p className="text-[12px] text-[var(--text-muted)]">
                {PAYMENT_DIRECTION_LABELS[selectedDetail.direction]} · {selectedDetail.accountName}
                {selectedDetail.toAccountName ? ` → ${selectedDetail.toAccountName}` : ''}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setSelectedDetail(null)}>
              Закрыть
            </Button>
          </div>
          <Divider />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[12.5px]">
            <div>
              <div className="text-[var(--text-muted)]">Сумма (net)</div>
              <div className="font-medium tabular-nums">{formatMoneyRu(selectedDetail.amount)}</div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">Разнесено / остаток</div>
              <div className="tabular-nums">
                {formatMoneyRu(selectedDetail.allocatedAmount)} /{' '}
                {formatMoneyRu(selectedDetail.unallocatedAmount)}
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">Эквайринг (BR-055)</div>
              <div className="tabular-nums">
                {ACQUIRING_FEE_STATUS_LABELS[selectedDetail.acquiringFeeStatus]}
                {selectedDetail.acquiringFeeAmount
                  ? ` · ${formatMoneyRu(selectedDetail.acquiringFeeAmount)}`
                  : ''}
              </div>
            </div>
            <div>
              <div className="text-[var(--text-muted)]">Расхождение эквайринга</div>
              <div className="tabular-nums">
                {selectedDetail.acquiringDiscrepancyAmount
                  ? formatMoneyRu(selectedDetail.acquiringDiscrepancyAmount, true)
                  : '—'}
              </div>
            </div>
          </div>
          {selectedDetail.allocations.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <p className="text-[12px] font-medium text-[var(--text-secondary)]">
                История разнесений по обязательствам
              </p>
              {selectedDetail.allocations.map((al) => (
                <div
                  key={al.id}
                  className="flex items-center justify-between text-[12px] py-1 border-t border-[var(--divider)]"
                >
                  <span>
                    {al.obligationNumber} · {al.counterpartyName ?? '—'}
                  </span>
                  <span className="tabular-nums">
                    {formatMoneyRu(al.allocatedAmount)} ·{' '}
                    {al.status === 'active' ? 'Активно' : `Сторно (${al.reverseReason ?? ''})`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      )}
    </div>
  );
}
