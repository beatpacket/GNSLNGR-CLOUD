import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDownCircle, ArrowUpCircle, Clock, Lock, Unlock } from 'lucide-react';
import type { CashRegisterDto, CashShiftDto } from '../../../../shared/index.ts';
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
  formatDateTimeRu,
  formatDurationMinutes,
  formatMoneyRu,
  makeIdempotencyKey,
  SHIFT_KKT_STATE_META,
  SHIFT_RECONCILIATION_META,
} from './posFormatters.ts';

interface PosShiftsTabProps {
  registers: CashRegisterDto[];
  selectedRegister: CashRegisterDto | null;
  activeShift: CashShiftDto | null;
  canManageShift: boolean;
  onShiftChanged: () => Promise<void>;
}

export function PosShiftsTab({
  registers,
  selectedRegister,
  activeShift,
  canManageShift,
  onShiftChanged,
}: PosShiftsTabProps) {
  const [shifts, setShifts] = useState<CashShiftDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Open shift form
  const [openRegisterId, setOpenRegisterId] = useState(selectedRegister?.id ?? '');
  const [openingCash, setOpeningCash] = useState('0.00');
  const [openingShift, setOpeningShift] = useState(false);

  // Cash in / cash out form
  const [opType, setOpType] = useState<'cash_in' | 'cash_out'>('cash_in');
  const [opAmount, setOpAmount] = useState('');
  const [opReason, setOpReason] = useState('');
  const [submittingOp, setSubmittingOp] = useState(false);

  // Close shift form
  const [actualCash, setActualCash] = useState('');
  const [closingNote, setClosingNote] = useState('');
  const [closingShift, setClosingShift] = useState(false);

  useEffect(() => {
    if (selectedRegister && !openRegisterId) {
      setOpenRegisterId(selectedRegister.id);
    }
  }, [selectedRegister, openRegisterId]);

  const loadShifts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.listPosShifts({ limit: 40 });
      setShifts(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить историю смен');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShifts();
  }, [loadShifts]);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetRegisterId = openRegisterId || selectedRegister?.id;
    if (!targetRegisterId) {
      setError('Выберите кассу для открытия смены.');
      return;
    }
    setOpeningShift(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.openPosShift({
        cashRegisterId: targetRegisterId,
        openingCash: (Number.parseFloat(openingCash.replace(',', '.')) || 0).toFixed(2),
        maxDurationHours: 24,
        idempotencyKey: makeIdempotencyKey(`shift-open-${targetRegisterId}`),
      });
      setNotice(
        res.kktNotice ??
          `Кассовая смена №${res.shift.shiftNumber} открыта.`,
      );
      setOpeningCash('0.00');
      await onShiftChanged();
      await loadShifts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка открытия смены');
    } finally {
      setOpeningShift(false);
    }
  };

  const handleAddCashOp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    const amt = Number.parseFloat(opAmount.replace(',', '.'));
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('Укажите корректную сумму операции (> 0).');
      return;
    }
    setSubmittingOp(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.addPosShiftOperation(activeShift.id, {
        operationType: opType,
        amount: amt.toFixed(2),
        reason: opReason.trim(),
        idempotencyKey: makeIdempotencyKey(`shift-op-${activeShift.id}`),
      });
      setOpAmount('');
      setOpReason('');
      setNotice(
        opType === 'cash_in'
          ? `Внесение ${formatMoneyRu(amt)} зафиксировано.`
          : `Изъятие ${formatMoneyRu(amt)} зафиксировано.`,
      );
      await onShiftChanged();
      await loadShifts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка кассовой операции');
    } finally {
      setSubmittingOp(false);
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    const cashVal = Number.parseFloat(actualCash.replace(',', '.'));
    if (!Number.isFinite(cashVal) || cashVal < 0) {
      setError('Укажите фактическую сумму наличных в кассе (>= 0).');
      return;
    }
    setClosingShift(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.closePosShift(activeShift.id, {
        actualCash: cashVal.toFixed(2),
        closingNote: closingNote.trim() || null,
        expectedVersion: activeShift.version,
      });
      setNotice(
        res.kktNotice ??
          `Смена №${res.shift.shiftNumber} закрыта. Расхождение наличных: ${formatMoneyRu(res.shift.cashDiff)}.`,
      );
      setActualCash('');
      setClosingNote('');
      await onShiftChanged();
      await loadShifts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка закрытия смены');
    } finally {
      setClosingShift(false);
    }
  };

  return (
    <div className="space-y-4">
      {notice && (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="text-[12.5px] text-[var(--text-primary)]">{notice}</div>
        </SurfaceCard>
      )}
      {error && (
        <div className="p-3 rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] text-[var(--status-error)] text-[12.5px]">
          {error}
        </div>
      )}

      {/* Active Shift Card OR Open Shift Card */}
      {activeShift ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <SurfaceCard variant="elevated" className="lg:col-span-7 space-y-4">
            <SectionTitle
              title={`Открытая смена №${activeShift.shiftNumber}`}
              meta={`${activeShift.cashRegisterName ?? '—'} · открыта ${formatDateTimeRu(activeShift.openedAt)}`}
              action={
                <div className="flex items-center gap-1.5">
                  <StatusText tone={activeShift.isDurationExceeded ? 'error' : 'ok'}>
                    <Clock className="w-3 h-3 inline mr-1" strokeWidth={ICON_STROKE} />
                    {formatDurationMinutes(activeShift.durationMinutes)} / {activeShift.maxDurationHours} ч
                  </StatusText>
                  <StatusText tone={SHIFT_KKT_STATE_META[activeShift.kktShiftState].tone}>
                    {SHIFT_KKT_STATE_META[activeShift.kktShiftState].label}
                  </StatusText>
                </div>
              }
            />

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
              <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]/60">
                <div className="text-[11.5px] text-[var(--text-muted)]">Остаток на начало</div>
                <div className="text-[15px] font-semibold mt-0.5">
                  {formatMoneyRu(activeShift.openingCash)}
                </div>
              </div>
              <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]/60">
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  Продажи ({activeShift.totals.salesCount})
                </div>
                <div className="text-[15px] font-semibold mt-0.5">
                  {formatMoneyRu(activeShift.totals.salesTotal)}
                </div>
              </div>
              <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]/60">
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  Возвраты ({activeShift.totals.returnsCount})
                </div>
                <div className="text-[15px] font-semibold mt-0.5">
                  {formatMoneyRu(activeShift.totals.returnsTotal)}
                </div>
              </div>
              <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]/60">
                <div className="text-[11.5px] text-[var(--text-muted)]">Ожидаемо наличных</div>
                <div className="text-[15px] font-semibold mt-0.5">
                  {formatMoneyRu(activeShift.totals.computedExpectedCash)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-[12.5px] tabular-nums text-[var(--text-secondary)]">
              <div>Наличные продажи: {formatMoneyRu(activeShift.totals.cashSalesTotal)}</div>
              <div>Карта: {formatMoneyRu(activeShift.totals.cardSalesTotal)}</div>
              <div>СБП: {formatMoneyRu(activeShift.totals.sbpSalesTotal)}</div>
              <div>Внесения: {formatMoneyRu(activeShift.totals.cashInTotal)}</div>
              <div>Изъятия: {formatMoneyRu(activeShift.totals.cashOutTotal)}</div>
              <div>
                Чеков фискализировано: {activeShift.totals.fiscalizedReceiptsCount}
                {activeShift.totals.unresolvedFiscalCount > 0 && (
                  <span className="text-[var(--status-warn)] ml-1">
                    (сверка: {activeShift.totals.unresolvedFiscalCount})
                  </span>
                )}
              </div>
            </div>

            {canManageShift && (
              <>
                <Divider />
                <form onSubmit={handleAddCashOp} className="space-y-2.5">
                  <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                    Внесение / изъятие наличных
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <div className="sm:col-span-3">
                      <FieldSelect
                        size="sm"
                        value={opType}
                        onChange={(e) => setOpType(e.target.value as 'cash_in' | 'cash_out')}
                      >
                        <option value="cash_in">Внесение</option>
                        <option value="cash_out">Изъятие</option>
                      </FieldSelect>
                    </div>
                    <div className="sm:col-span-3">
                      <FieldInput
                        size="sm"
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={opAmount}
                        onChange={(e) => setOpAmount(e.target.value)}
                        placeholder="Сумма ₽"
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <FieldInput
                        size="sm"
                        required
                        value={opReason}
                        onChange={(e) => setOpReason(e.target.value)}
                        placeholder="Причина (например: размен, инкассация)"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Button
                        type="submit"
                        variant="secondary"
                        size="sm"
                        className="w-full"
                        disabled={submittingOp}
                      >
                        {opType === 'cash_in' ? (
                          <ArrowDownCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        ) : (
                          <ArrowUpCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        )}
                        Записать
                      </Button>
                    </div>
                  </div>
                </form>
              </>
            )}
          </SurfaceCard>

          {canManageShift && (
            <SurfaceCard variant="elevated" className="lg:col-span-5 space-y-3">
              <SectionTitle
                title="Закрытие смены"
                icon={<Lock className="w-4 h-4 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />}
              />
              <p className="text-[12px] text-[var(--text-secondary)]">
                Пересчитайте наличные в денежном ящике. Система автоматически сравнит итог с
                расчётной суммой ({formatMoneyRu(activeShift.totals.computedExpectedCash)}) и
                попытается закрыть смену на ККТ.
              </p>
              <form onSubmit={handleCloseShift} className="space-y-3">
                <FieldInput
                  label="Фактические наличные в кассе (₽)"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={actualCash}
                  onChange={(e) => setActualCash(e.target.value)}
                  placeholder={activeShift.totals.computedExpectedCash}
                />
                <FieldInput
                  label="Комментарий закрытия (необязательно)"
                  value={closingNote}
                  onChange={(e) => setClosingNote(e.target.value)}
                  placeholder="Причина расхождения или заметка кассира"
                />
                <Button
                  type="submit"
                  variant="primary"
                  className="w-full"
                  disabled={closingShift}
                >
                  {closingShift ? 'Закрытие смены...' : 'Закрыть кассовую смену'}
                </Button>
              </form>
            </SurfaceCard>
          )}
        </div>
      ) : (
        <SurfaceCard variant="elevated" className="space-y-3 max-w-xl">
          <SectionTitle
            title="Открытие новой кассовой смены"
            icon={<Unlock className="w-4 h-4 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />}
          />
          {!canManageShift ? (
            <p className="text-[13px] text-[var(--text-secondary)]">
              У вашей роли нет права `pos.shift.manage` для открытия кассовой смены.
            </p>
          ) : registers.length === 0 ? (
            <p className="text-[13px] text-[var(--text-secondary)]">
              Нет доступных касс. Сначала создайте кассу в разделе «ККТ и сверка».
            </p>
          ) : (
            <form onSubmit={handleOpenShift} className="space-y-3">
              <FieldSelect
                label="Касса"
                value={openRegisterId || selectedRegister?.id || ''}
                onChange={(e) => setOpenRegisterId(e.target.value)}
              >
                {registers
                  .filter((r) => r.isActive)
                  .map((reg) => (
                    <option key={reg.id} value={reg.id}>
                      {reg.name} ({reg.code}) — {reg.warehouseName ?? '—'}
                    </option>
                  ))}
              </FieldSelect>
              <FieldInput
                label="Наличные в кассе на начало смены (₽)"
                type="number"
                step="0.01"
                min="0"
                required
                value={openingCash}
                onChange={(e) => setOpeningCash(e.target.value)}
              />
              <Button type="submit" variant="primary" disabled={openingShift}>
                {openingShift ? 'Открытие смены...' : 'Открыть смену'}
              </Button>
            </form>
          )}
        </SurfaceCard>
      )}

      {/* Shifts History */}
      <SurfaceCard variant="elevated" padding="sm" className="space-y-2.5">
        <SectionTitle title="История кассовых смен" meta={`${shifts.length} записей`} />
        <DataTable
          headers={
            <>
              <TableHeadCell>Смена</TableHeadCell>
              <TableHeadCell>Касса</TableHeadCell>
              <TableHeadCell>Открыта / Закрыта</TableHeadCell>
              <TableHeadCell>Кассир</TableHeadCell>
              <TableHeadCell align="right">Продажи</TableHeadCell>
              <TableHeadCell align="right">Наличные (расх.)</TableHeadCell>
              <TableHeadCell>ККТ / Сверка</TableHeadCell>
              <TableHeadCell>Статус</TableHeadCell>
            </>
          }
        >
          {loading && shifts.length === 0 ? (
            <TableEmptyRow colSpan={8}>Загрузка смен...</TableEmptyRow>
          ) : shifts.length === 0 ? (
            <TableEmptyRow colSpan={8}>Кассовые смены ещё не открывались.</TableEmptyRow>
          ) : (
            shifts.map((s) => (
              <TableRow key={s.id}>
                <TableCell emphasis tabular>
                  №{s.shiftNumber}
                </TableCell>
                <TableCell tone="secondary">{s.cashRegisterName ?? '—'}</TableCell>
                <TableCell tone="secondary" tabular>
                  <div>{formatDateTimeRu(s.openedAt)}</div>
                  {s.closedAt && (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {formatDateTimeRu(s.closedAt)}
                    </div>
                  )}
                </TableCell>
                <TableCell tone="secondary">{s.openedByName ?? '—'}</TableCell>
                <TableCell align="right" tabular>
                  {formatMoneyRu(s.totals.salesTotal)}
                </TableCell>
                <TableCell align="right" tabular>
                  {s.actualCash !== null ? (
                    <div>
                      <span>{formatMoneyRu(s.actualCash)}</span>
                      {s.cashDiff && Number.parseFloat(s.cashDiff) !== 0 && (
                        <div className="text-[11px] text-[var(--status-warn)]">
                          {formatMoneyRu(s.cashDiff)}
                        </div>
                      )}
                    </div>
                  ) : (
                    <span className="text-[var(--text-muted)]">
                      ~{formatMoneyRu(s.totals.computedExpectedCash)}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    <StatusText tone={SHIFT_KKT_STATE_META[s.kktShiftState].tone}>
                      {SHIFT_KKT_STATE_META[s.kktShiftState].label}
                    </StatusText>
                    <StatusText tone={SHIFT_RECONCILIATION_META[s.reconciliationStatus].tone}>
                      {SHIFT_RECONCILIATION_META[s.reconciliationStatus].label}
                    </StatusText>
                  </div>
                </TableCell>
                <TableCell>
                  <StatusText tone={s.status === 'open' ? 'ok' : 'neutral'}>
                    {s.status === 'open' ? 'Открыта' : 'Закрыта'}
                  </StatusText>
                </TableCell>
              </TableRow>
            ))
          )}
        </DataTable>
      </SurfaceCard>
    </div>
  );
}
