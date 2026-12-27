import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Unlock,
} from 'lucide-react';
import type {
  NpdCounterpartyType,
  NpdIncomeReceiptDto,
  TaxPeriodDto,
  TaxPeriodType,
  TaxReconciliationDto,
  TaxRegisterDto,
  TaxRegisterEntryDto,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';
import {
  Button,
  DataTable,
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

const PERIOD_TYPE_LABELS: Record<TaxPeriodType, string> = {
  month: 'Месяц',
  quarter: 'Квартал',
  half_year: 'Полугодие',
  nine_months: '9 месяцев',
  year: 'Год',
};

const PERIOD_STATUS_META: Record<
  TaxPeriodDto['status'],
  { label: string; tone: 'ok' | 'warn' | 'error' | 'neutral' }
> = {
  open: { label: 'Открыт', tone: 'ok' },
  closed: { label: 'Закрыт', tone: 'warn' },
  locked: { label: 'Заблокирован', tone: 'error' },
};

const REGISTER_LABELS: Record<string, string> = {
  kudir_usn: 'КУДиР УСН',
  kud_psn: 'КУД ПСН',
  separate_accounting: 'Раздельный учёт (п. 8 ст. 346.18)',
  resale_pending_expenses: 'Отложенные расходы (BR-105)',
};

const RECON_LABELS: Record<string, string> = {
  erp_vs_kkt_ofd: 'ERP ↔ ККТ / ОФД',
  erp_vs_bank: 'ERP ↔ Платежи (4C)',
  income_limits: 'Лимиты доходов (УСН)',
  patent_threshold: 'Порог ПСН (425-ФЗ)',
  separate_accounting_shares: 'Доли раздельного учёта',
  unknown_fiscal_outcomes: 'Неопределённые чеки (BR-111)',
};

const RECON_STATUS_META: Record<
  TaxReconciliationDto['status'],
  { label: string; tone: 'ok' | 'warn' | 'error' | 'neutral' }
> = {
  matched: { label: 'Совпало', tone: 'ok' },
  warning: { label: 'Внимание', tone: 'warn' },
  discrepancy: { label: 'Расхождение', tone: 'error' },
  resolved: { label: 'Разобрано', tone: 'neutral' },
};

const NPD_STATUS_META: Record<
  NpdIncomeReceiptDto['status'],
  { label: string; tone: 'ok' | 'warn' | 'error' | 'neutral' }
> = {
  pending_manual_registration: { label: 'Ждёт чека в «Мой налог»', tone: 'warn' },
  registered_externally: { label: 'Чек зарегистрирован', tone: 'ok' },
  cancelled_externally: { label: 'Аннулирован', tone: 'neutral' },
  blocked_resale: { label: 'Заблокировано (перепродажа)', tone: 'error' },
};

function MigrationHintBanner({ message }: { message: string }) {
  return (
    <SurfaceCard tone="amber" padding="sm">
      <div className="space-y-1">
        <p className="text-[13px] font-medium text-[var(--status-warn)]">
          Не удалось загрузить данные Stage 4D.1
        </p>
        <p className="text-[12.5px] text-[var(--text-secondary)]">{message}</p>
        <p className="text-[11.5px] text-[var(--text-muted)]">
          Если в активной Neon ещё не применена миграция{' '}
          <span className="font-mono">0019_stage4d1_tax_registers_reconciliations.sql</span>,
          примените её в Neon SQL Editor и обновите страницу.
        </p>
      </div>
    </SurfaceCard>
  );
}

function triggerFileDownload(text: string, contentType: string, filename: string): void {
  const blob = new Blob([text], { type: contentType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/* ============================================================================
 * TAB: REGISTERS & TAX PERIODS
 * ============================================================================ */

export function TaxRegistersPanel() {
  const { hasPermission } = useAuth();
  const canConfigure = hasPermission('tax.configure');
  const canRecalculate = hasPermission('tax.recalculate');
  const canExport = hasPermission('tax.export');
  const canLock = hasPermission('tax.period.lock');

  const [periods, setPeriods] = useState<TaxPeriodDto[]>([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>('');
  const [registers, setRegisters] = useState<TaxRegisterDto[]>([]);
  const [selectedRegister, setSelectedRegister] = useState<TaxRegisterDto | null>(null);
  const [entries, setEntries] = useState<TaxRegisterEntryDto[]>([]);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newType, setNewType] = useState<TaxPeriodType>('quarter');
  const [newCode, setNewCode] = useState('2026-Q1');
  const [newFrom, setNewFrom] = useState('2026-01-01');
  const [newTo, setNewTo] = useState('2026-03-31');
  const [reopenPeriodId, setReopenPeriodId] = useState<string | null>(null);
  const [reopenReason, setReopenReason] = useState('');

  const loadPeriods = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.listTaxPeriods();
      setPeriods(res.items);
      if (res.items.length > 0 && !selectedPeriodId) {
        setSelectedPeriodId(res.items[0]!.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки периодов');
    } finally {
      setLoading(false);
    }
  }, [selectedPeriodId]);

  const loadRegisters = useCallback(async (periodId: string) => {
    if (!periodId) {
      setRegisters([]);
      return;
    }
    try {
      const res = await apiClient.listTaxRegisters(periodId);
      setRegisters(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки регистров');
    }
  }, []);

  useEffect(() => {
    void loadPeriods();
  }, [loadPeriods]);

  useEffect(() => {
    setSelectedRegister(null);
    setEntries([]);
    if (selectedPeriodId) void loadRegisters(selectedPeriodId);
  }, [selectedPeriodId, loadRegisters]);

  const handleCreatePeriod = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.createTaxPeriod({
        periodType: newType,
        periodCode: newCode.trim(),
        dateFrom: newFrom,
        dateTo: newTo,
      });
      await loadPeriods();
      setSelectedPeriodId(res.item.id);
      setNotice(`Создан период ${res.item.periodCode}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать период');
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (periodId: string, action: 'close' | 'lock' | 'reopen') => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.transitionTaxPeriod(periodId, {
        action,
        reason: action === 'reopen' ? reopenReason.trim() : undefined,
      });
      setReopenPeriodId(null);
      setReopenReason('');
      await loadPeriods();
      setNotice('Статус налогового периода обновлён.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка смены статуса периода');
    } finally {
      setBusy(false);
    }
  };

  const handleIngestAndCalculate = async (kind: 'ingest' | 'calc') => {
    if (!selectedPeriodId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (kind === 'ingest') {
        const res = await apiClient.ingestTaxEvents({ taxPeriodId: selectedPeriodId });
        setNotice(`Загрузка событий ERP завершена: добавлено ${res.inserted}, пропущено (уже в учёте) ${res.skipped}.`);
      } else {
        const res = await apiClient.runTaxCalculation({ taxPeriodId: selectedPeriodId, runKind: 'regular' });
        setRegisters(res.registers);
        setNotice(`Расчёт завершён. Сформировано регистров: ${res.registers.length}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка операции');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenEntries = async (reg: TaxRegisterDto) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.getTaxRegisterEntries(reg.id);
      setSelectedRegister(res.register);
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить строки регистра');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (reg: TaxRegisterDto, format: 'csv' | 'json') => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.exportTaxRegister(reg.id, format);
      triggerFileDownload(
        res.text,
        res.contentType,
        res.filename ?? `${reg.registerType}.${format}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось выгрузить регистр');
    } finally {
      setBusy(false);
    }
  };

  const selectedPeriod = periods.find((p) => p.id === selectedPeriodId) ?? null;

  return (
    <div className="space-y-5">
      {error && <MigrationHintBanner message={error} />}
      {notice && (
        <SurfaceCard tone="green" padding="sm">
          <div className="flex items-center gap-2 text-[12.5px] text-[var(--status-ok)]">
            <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={ICON_STROKE} />
            <span>{notice}</span>
          </div>
        </SurfaceCard>
      )}

      {canConfigure && (
        <SurfaceCard>
          <SectionTitle title="Новый налоговый период" />
          <form onSubmit={handleCreatePeriod} className="mt-3 grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">Тип</label>
              <FieldSelect value={newType} onChange={(e) => setNewType(e.target.value as TaxPeriodType)}>
                {Object.entries(PERIOD_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </FieldSelect>
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">Код</label>
              <FieldInput value={newCode} onChange={(e) => setNewCode(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">С</label>
              <FieldInput type="date" value={newFrom} onChange={(e) => setNewFrom(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">По</label>
              <FieldInput type="date" value={newTo} onChange={(e) => setNewTo(e.target.value)} required />
            </div>
            <Button type="submit" size="sm" disabled={busy}>
              <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Создать период
            </Button>
          </form>
        </SurfaceCard>
      )}

      <SurfaceCard>
        <SectionTitle
          title="Налоговые периоды"
          action={
            <Button variant="secondary" size="sm" onClick={() => void loadPeriods()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={ICON_STROKE} />
              Обновить
            </Button>
          }
        />
        <div className="mt-3">
          <DataTable
            headers={
              <>
                <TableHeadCell>Код</TableHeadCell>
                <TableHeadCell>Тип</TableHeadCell>
                <TableHeadCell>Интервал</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell align="right">Действия</TableHeadCell>
              </>
            }
          >
            {periods.length === 0 ? (
              <TableEmptyRow colSpan={5}>
                Периоды ещё не созданы (история CloudShop автоматически не загружается).
              </TableEmptyRow>
            ) : (
              periods.map((p) => {
                const st = PERIOD_STATUS_META[p.status];
                const isSelected = p.id === selectedPeriodId;
                return (
                  <TableRow key={p.id}>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => setSelectedPeriodId(p.id)}
                        className={`text-left font-mono text-[13px] cursor-pointer ${
                          isSelected ? 'font-semibold underline text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {p.periodCode}
                      </button>
                    </TableCell>
                    <TableCell tone="secondary">{PERIOD_TYPE_LABELS[p.periodType]}</TableCell>
                    <TableCell tabular tone="secondary">
                      {p.dateFrom} — {p.dateTo}
                    </TableCell>
                    <TableCell>
                      <StatusText tone={st.tone}>{st.label}</StatusText>
                    </TableCell>
                    <TableCell align="right">
                      {canLock && (
                        <div className="inline-flex items-center gap-1.5">
                          {p.status !== 'locked' && (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleTransition(p.id, 'lock')}
                            >
                              <Lock className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                              Заблокировать
                            </Button>
                          )}
                          {p.status !== 'open' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                setReopenPeriodId(p.id);
                                setReopenReason('');
                              }}
                            >
                              <Unlock className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                              Открыть
                            </Button>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>

          {reopenPeriodId && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
              <FieldInput
                placeholder="Обязательная причина разблокировки (BR-103)"
                value={reopenReason}
                onChange={(e) => setReopenReason(e.target.value)}
                className="flex-1 min-w-[220px]"
              />
              <Button
                size="sm"
                disabled={busy || reopenReason.trim().length < 3}
                onClick={() => void handleTransition(reopenPeriodId, 'reopen')}
              >
                Подтвердить
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setReopenPeriodId(null)}>
                Отмена
              </Button>
            </div>
          )}
        </div>
      </SurfaceCard>

      {selectedPeriod && (
        <SurfaceCard>
          <SectionTitle
            title={`Регистры периода ${selectedPeriod.periodCode}`}
            action={
              canRecalculate && selectedPeriod.status !== 'locked' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleIngestAndCalculate('ingest')}
                  >
                    <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Загрузить события ERP
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleIngestAndCalculate('calc')}
                  >
                    <Play className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Рассчитать КУДиР / КУД
                  </Button>
                </div>
              ) : undefined
            }
          />
          <div className="mt-3">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Регистр</TableHeadCell>
                  <TableHeadCell>Формат</TableHeadCell>
                  <TableHeadCell align="right">Итоги</TableHeadCell>
                  <TableHeadCell align="right">Действия</TableHeadCell>
                </>
              }
            >
              {registers.length === 0 ? (
                <TableEmptyRow colSpan={4}>
                  За текущий период расчёт ещё не запускался. Нажмите «Рассчитать КУДиР / КУД».
                </TableEmptyRow>
              ) : (
                registers.map((r) => {
                  const totals = r.totalsJson as Record<string, string | number | undefined>;
                  const summaryText =
                    totals['incomeTotal'] !== undefined
                      ? `Доход: ${totals['incomeTotal']} ₽${totals['expenseTotal'] ? ` · Расход: ${totals['expenseTotal']} ₽` : ''}`
                      : totals['pendingExpenseTotal'] !== undefined
                        ? `Отложено: ${totals['pendingExpenseTotal']} ₽`
                        : `Записей: ${totals['entriesCount'] ?? 0}`;
                  return (
                    <TableRow key={r.id}>
                      <TableCell>{REGISTER_LABELS[r.registerType] ?? r.registerType}</TableCell>
                      <TableCell tone="secondary" className="font-mono text-[12px]">
                        {r.formatVersion}
                      </TableCell>
                      <TableCell align="right" tabular tone="secondary">
                        {summaryText}
                      </TableCell>
                      <TableCell align="right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button variant="ghost" size="sm" onClick={() => void handleOpenEntries(r)}>
                            Строки
                          </Button>
                          {canExport && (
                            <>
                              <Button variant="secondary" size="sm" onClick={() => void handleExport(r, 'csv')}>
                                <Download className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                                CSV
                              </Button>
                              <Button variant="secondary" size="sm" onClick={() => void handleExport(r, 'json')}>
                                JSON
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </DataTable>
          </div>
        </SurfaceCard>
      )}

      {selectedRegister && (
        <SurfaceCard>
          <SectionTitle
            title={`Строки: ${REGISTER_LABELS[selectedRegister.registerType] ?? selectedRegister.registerType}`}
            action={
              <Button variant="ghost" size="sm" onClick={() => setSelectedRegister(null)}>
                Скрыть
              </Button>
            }
          />
          <div className="mt-3">
            <DataTable
              headers={
                <>
                  <TableHeadCell>№</TableHeadCell>
                  <TableHeadCell>Дата</TableHeadCell>
                  <TableHeadCell>Основание</TableHeadCell>
                  <TableHeadCell align="right">Доход</TableHeadCell>
                  <TableHeadCell align="right">Расход</TableHeadCell>
                  <TableHeadCell align="right">Отложено</TableHeadCell>
                </>
              }
            >
              {entries.length === 0 ? (
                <TableEmptyRow colSpan={6}>В этом регистре пока нет записей.</TableEmptyRow>
              ) : (
                entries.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell tabular>{e.entrySeq}</TableCell>
                    <TableCell tabular tone="secondary">{e.entryDate}</TableCell>
                    <TableCell tone="secondary">{e.docBasisText}</TableCell>
                    <TableCell align="right" tabular>{e.incomeAmount}</TableCell>
                    <TableCell align="right" tabular>{e.expenseAmount}</TableCell>
                    <TableCell align="right" tabular tone="secondary">{e.pendingExpenseAmount}</TableCell>
                  </TableRow>
                ))
              )}
            </DataTable>
          </div>
        </SurfaceCard>
      )}
    </div>
  );
}

/* ============================================================================
 * TAB: RECONCILIATIONS
 * ============================================================================ */

export function TaxReconciliationsPanel() {
  const { hasPermission } = useAuth();
  const canRecalculate = hasPermission('tax.recalculate');
  const canConfigure = hasPermission('tax.configure');

  const [periods, setPeriods] = useState<TaxPeriodDto[]>([]);
  const [periodId, setPeriodId] = useState('');
  const [items, setItems] = useState<TaxReconciliationDto[]>([]);
  const [resolveId, setResolveId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const pRes = await apiClient.listTaxPeriods();
      setPeriods(pRes.items);
      const nextId = periodId || pRes.items[0]?.id || '';
      if (nextId && !periodId) setPeriodId(nextId);
      if (nextId) {
        const rRes = await apiClient.listTaxReconciliations(nextId);
        setItems(rRes.items);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки сверок');
    }
  }, [periodId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRun = async () => {
    if (!periodId) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.runTaxReconciliations(periodId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось выполнить сверку');
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async () => {
    if (!resolveId || note.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.resolveTaxReconciliation(resolveId, note.trim());
      setResolveId(null);
      setNote('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось закрыть расхождение');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {error && <MigrationHintBanner message={error} />}
      <SurfaceCard>
        <SectionTitle
          title="Налоговые сверки"
          action={
            <div className="flex flex-wrap items-center gap-2">
              {periods.length > 0 && (
                <FieldSelect value={periodId} onChange={(e) => setPeriodId(e.target.value)} className="w-40">
                  {periods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.periodCode}
                    </option>
                  ))}
                </FieldSelect>
              )}
              {canRecalculate && periodId && (
                <Button size="sm" disabled={busy} onClick={() => void handleRun()}>
                  <Play className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Запустить сверку
                </Button>
              )}
            </div>
          }
        />
        <div className="mt-3">
          <DataTable
            headers={
              <>
                <TableHeadCell>Проверка</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell align="right">Ожидалось</TableHeadCell>
                <TableHeadCell align="right">Факт</TableHeadCell>
                <TableHeadCell align="right">Разница</TableHeadCell>
                <TableHeadCell align="right">Действие</TableHeadCell>
              </>
            }
          >
            {items.length === 0 ? (
              <TableEmptyRow colSpan={6}>
                Создайте налоговый период и запустите сверку ERP ↔ ККТ/ОФД ↔ Платежи.
              </TableEmptyRow>
            ) : (
              items.map((r) => {
                const st = RECON_STATUS_META[r.status];
                return (
                  <TableRow key={r.id}>
                    <TableCell>{RECON_LABELS[r.reconciliationType] ?? r.reconciliationType}</TableCell>
                    <TableCell><StatusText tone={st.tone}>{st.label}</StatusText></TableCell>
                    <TableCell align="right" tabular tone="secondary">{r.expectedAmount ?? '—'}</TableCell>
                    <TableCell align="right" tabular tone="secondary">{r.actualAmount ?? '—'}</TableCell>
                    <TableCell align="right" tabular>{r.diffAmount ?? '—'}</TableCell>
                    <TableCell align="right">
                      {canConfigure && r.status !== 'matched' && r.status !== 'resolved' ? (
                        <Button variant="secondary" size="sm" onClick={() => { setResolveId(r.id); setNote(''); }}>
                          Закрыть
                        </Button>
                      ) : (
                        <span className="text-[11.5px] text-[var(--text-muted)]">
                          {r.resolutionNote ?? '—'}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>

          {resolveId && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
              <FieldInput
                placeholder="Комментарий по разбору сверки"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="flex-1 min-w-[220px]"
              />
              <Button size="sm" disabled={busy || note.trim().length < 3} onClick={() => void handleResolve()}>
                Сохранить
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setResolveId(null)}>
                Отмена
              </Button>
            </div>
          )}
        </div>
      </SurfaceCard>
    </div>
  );
}

/* ============================================================================
 * TAB: SEPARATE NON-KKT NPD JOURNAL (422-FZ, BR-110)
 * ============================================================================ */

export function TaxNpdJournalPanel() {
  const { hasPermission } = useAuth();
  const canConfigure = hasPermission('tax.configure');

  const [items, setItems] = useState<NpdIncomeReceiptDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [docType, setDocType] = useState<'sale' | 'return'>('sale');
  const [docId, setDocId] = useState('');
  const [counterparty, setCounterparty] = useState<NpdCounterpartyType>('individual');
  const [amount, setAmount] = useState('');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [isResale, setIsResale] = useState(false);

  const [regId, setRegId] = useState<string | null>(null);
  const [extUuid, setExtUuid] = useState('');
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiClient.listNpdReceipts();
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки журнала НПД');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiClient.createNpdReceipt({
        sourceDocumentType: docType,
        sourceDocumentId: docId.trim(),
        counterpartyType: counterparty,
        operationAmount: amount.trim(),
        paymentDate: payDate,
        isResaleGoods: isResale,
      });
      setDocId('');
      setAmount('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать запись НПД');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <SurfaceCard variant="subtle" padding="sm">
        <p className="text-[12px] text-[var(--text-secondary)]">
          <strong>Отдельный не-ККТ маршрут НПД (422-ФЗ, BR-110):</strong> операции НПД не
          передаются в ККТ и <code>FiscalAdapter</code>. Чек формируется вручную в приложении
          «Мой налог», после чего здесь фиксируется его внешний UUID. Перепродажа чужих товаров
          автоматически блокируется.
        </p>
      </SurfaceCard>

      {error && <MigrationHintBanner message={error} />}

      {canConfigure && (
        <SurfaceCard>
          <SectionTitle title="Добавить операцию в журнал НПД" />
          <form onSubmit={handleCreate} className="mt-3 grid grid-cols-1 sm:grid-cols-6 gap-3 items-end">
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">Документ</label>
              <FieldSelect value={docType} onChange={(e) => setDocType(e.target.value as 'sale' | 'return')}>
                <option value="sale">Продажа</option>
                <option value="return">Возврат</option>
              </FieldSelect>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="text-[11.5px] text-[var(--text-muted)]">UUID документа</label>
              <FieldInput value={docId} onChange={(e) => setDocId(e.target.value)} placeholder="xxxxxxxx-xxxx-..." required />
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">Покупатель</label>
              <FieldSelect value={counterparty} onChange={(e) => setCounterparty(e.target.value as NpdCounterpartyType)}>
                <option value="individual">Физлицо (4%)</option>
                <option value="legal_entity">Юрлицо (6%)</option>
                <option value="ip">ИП (6%)</option>
              </FieldSelect>
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">Сумма (₽)</label>
              <FieldInput value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1500.00" required />
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">Дата оплаты</label>
              <FieldInput type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required />
            </div>
            <label className="sm:col-span-4 flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <input type="checkbox" checked={isResale} onChange={(e) => setIsResale(e.target.checked)} />
              Перепродажа чужого товара (будет заблокировано по 422-ФЗ)
            </label>
            <div className="sm:col-span-2 flex justify-end">
              <Button type="submit" size="sm" disabled={busy}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Добавить запись
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      <SurfaceCard>
        <SectionTitle title="Журнал НПД" />
        <div className="mt-3">
          <DataTable
            headers={
              <>
                <TableHeadCell>Дата</TableHeadCell>
                <TableHeadCell>Тип / Контрагент</TableHeadCell>
                <TableHeadCell align="right">Сумма</TableHeadCell>
                <TableHeadCell align="right">Ставка</TableHeadCell>
                <TableHeadCell>Статус / UUID чека</TableHeadCell>
                <TableHeadCell align="right">Действия</TableHeadCell>
              </>
            }
          >
            {items.length === 0 ? (
              <TableEmptyRow colSpan={6}>Записи НПД отсутствуют.</TableEmptyRow>
            ) : (
              items.map((item) => {
                const st = NPD_STATUS_META[item.status];
                return (
                  <TableRow key={item.id}>
                    <TableCell tabular tone="secondary">{item.paymentDate}</TableCell>
                    <TableCell tone="secondary">
                      {item.sourceDocumentType === 'sale' ? 'Продажа' : 'Возврат'} ·{' '}
                      {item.counterpartyType === 'individual' ? 'Физлицо' : item.counterpartyType === 'ip' ? 'ИП' : 'Юрлицо'}
                    </TableCell>
                    <TableCell align="right" tabular>{item.operationAmount}</TableCell>
                    <TableCell align="right" tabular tone="secondary">{item.appliedRatePct}%</TableCell>
                    <TableCell>
                      <StatusText tone={st.tone}>{st.label}</StatusText>
                      {item.externalReceiptUuid && (
                        <div className="text-[11px] font-mono text-[var(--text-muted)]">
                          {item.externalReceiptUuid}
                        </div>
                      )}
                    </TableCell>
                    <TableCell align="right">
                      {canConfigure && item.status === 'pending_manual_registration' && (
                        <div className="inline-flex items-center gap-1.5">
                          <Button variant="secondary" size="sm" onClick={() => { setRegId(item.id); setExtUuid(''); }}>
                            UUID чека
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => { setCancelId(item.id); setCancelReason(''); }}>
                            Отмена
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>

          {regId && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
              <FieldInput
                placeholder="UUID/номер чека из «Мой налог»"
                value={extUuid}
                onChange={(e) => setExtUuid(e.target.value)}
                className="flex-1 min-w-[220px]"
              />
              <Button
                size="sm"
                disabled={busy || extUuid.trim().length < 3}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiClient.registerNpdReceiptExternal(regId, { externalReceiptUuid: extUuid.trim() });
                    setRegId(null);
                    setExtUuid('');
                    await load();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Ошибка сохранения UUID');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Подтвердить
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setRegId(null)}>Отмена</Button>
            </div>
          )}

          {cancelId && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
              <FieldInput
                placeholder="Причина аннулирования чека"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="flex-1 min-w-[220px]"
              />
              <Button
                size="sm"
                disabled={busy || cancelReason.trim().length < 3}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiClient.cancelNpdReceiptExternal(cancelId, cancelReason.trim());
                    setCancelId(null);
                    setCancelReason('');
                    await load();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Ошибка аннулирования');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Аннулировать
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCancelId(null)}>Отмена</Button>
            </div>
          )}
        </div>
      </SurfaceCard>
    </div>
  );
}
