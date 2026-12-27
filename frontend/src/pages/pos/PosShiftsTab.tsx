import React, { useCallback, useEffect, useState } from 'react';
import { Clock, RefreshCw, Store } from 'lucide-react';
import type { CashRegisterDto, CashShiftDto } from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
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
  formatDateTimeRu,
  formatDurationMinutes,
  formatMoneyRu,
  SHIFT_KKT_STATE_META,
  SHIFT_RECONCILIATION_META,
} from './posFormatters.ts';

interface PosShiftsTabProps {
  registers: CashRegisterDto[];
  selectedRegister: CashRegisterDto | null;
  activeShift: CashShiftDto | null;
  onOpenTerminal?: () => void;
}

export function PosShiftsTab({
  registers,
  selectedRegister,
  activeShift,
  onOpenTerminal,
}: PosShiftsTabProps) {
  const [shifts, setShifts] = useState<CashShiftDto[]>([]);
  const [registerFilter, setRegisterFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadShifts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.listPosShifts({
        cashRegisterId: registerFilter || undefined,
        status: statusFilter === 'all' ? undefined : statusFilter,
        limit: 80,
      });
      setShifts(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить список смен');
    } finally {
      setLoading(false);
    }
  }, [registerFilter, statusFilter]);

  useEffect(() => {
    void loadShifts();
  }, [loadShifts]);

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] text-[var(--status-error)] text-[12.5px]">
          {error}
        </div>
      )}

      {/* Read-only summary of current active shift (operational actions live in POS Terminal) */}
      {activeShift ? (
        <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
          <SectionTitle
            title={`Активная смена №${activeShift.shiftNumber}`}
            meta={`${activeShift.cashRegisterName ?? selectedRegister?.name ?? '—'} · открыта ${formatDateTimeRu(activeShift.openedAt)}`}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <StatusText tone={activeShift.isDurationExceeded ? 'error' : 'ok'}>
                  <Clock className="w-3 h-3 inline mr-1" strokeWidth={ICON_STROKE} />
                  {formatDurationMinutes(activeShift.durationMinutes)} / {activeShift.maxDurationHours} ч
                </StatusText>
                <StatusText tone={SHIFT_KKT_STATE_META[activeShift.kktShiftState].tone}>
                  {SHIFT_KKT_STATE_META[activeShift.kktShiftState].label}
                </StatusText>
                {onOpenTerminal && (
                  <Button variant="secondary" size="sm" onClick={onOpenTerminal}>
                    <Store className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Управлять в терминале
                  </Button>
                )}
              </div>
            }
          />
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
            <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]/60">
              <div className="text-[11.5px] text-[var(--text-muted)]">Начало смены</div>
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
        </SurfaceCard>
      ) : (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[13px] text-[var(--text-secondary)]">
              Сейчас открытой смены нет. Открытие и закрытие смен выполняются непосредственно в
              кассовом терминале.
            </div>
            {onOpenTerminal && (
              <Button variant="secondary" size="sm" onClick={onOpenTerminal}>
                <Store className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Перейти в терминал
              </Button>
            )}
          </div>
        </SurfaceCard>
      )}

      {/* Shifts History & Filters */}
      <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionTitle title="Список кассовых смен" meta={`${shifts.length} записей`} />
          <div className="flex flex-wrap items-center gap-2">
            {registers.length > 0 && (
              <div className="w-48">
                <FieldSelect
                  size="sm"
                  value={registerFilter}
                  onChange={(e) => setRegisterFilter(e.target.value)}
                >
                  <option value="">Все кассы</option>
                  {registers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.code})
                    </option>
                  ))}
                </FieldSelect>
              </div>
            )}
            <div className="w-36">
              <FieldSelect
                size="sm"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">Все статусы</option>
                <option value="open">Открытые</option>
                <option value="closed">Закрытые</option>
              </FieldSelect>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void loadShifts()} disabled={loading}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Обновить
            </Button>
          </div>
        </div>

        <DataTable
          headers={
            <>
              <TableHeadCell>Смена</TableHeadCell>
              <TableHeadCell>Касса</TableHeadCell>
              <TableHeadCell>Открыта / Закрыта</TableHeadCell>
              <TableHeadCell>Кассир</TableHeadCell>
              <TableHeadCell align="right">Продажи</TableHeadCell>
              <TableHeadCell align="right">Возвраты</TableHeadCell>
              <TableHeadCell align="right">Наличные (расх.)</TableHeadCell>
              <TableHeadCell>ККТ / Сверка</TableHeadCell>
              <TableHeadCell>Статус</TableHeadCell>
            </>
          }
        >
          {loading && shifts.length === 0 ? (
            <TableEmptyRow colSpan={9}>Загрузка смен...</TableEmptyRow>
          ) : shifts.length === 0 ? (
            <TableEmptyRow colSpan={9}>Кассовые смены ещё не открывались.</TableEmptyRow>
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
                <TableCell align="right" tabular tone="secondary">
                  {formatMoneyRu(s.totals.returnsTotal)}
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
