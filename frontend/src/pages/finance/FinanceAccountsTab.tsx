import React, { useCallback, useEffect, useState } from 'react';
import { Archive, Plus, RotateCcw } from 'lucide-react';
import type {
  FinancialAccountDto,
  FinancialAccountType,
} from '../../../../shared/finance-stage4c.ts';
import type { CashRegisterDto } from '../../../../shared/pos-stage4b.ts';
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
import {
  ACCOUNT_TYPE_LABELS,
  formatDateShort,
  formatMoneyRu,
  todayIsoDate,
} from './financeFormatters.ts';

interface FinanceAccountsTabProps {
  canManage: boolean;
  onDataChanged: () => void;
}

export function FinanceAccountsTab({ canManage, onDataChanged }: FinanceAccountsTabProps) {
  const [accounts, setAccounts] = useState<FinancialAccountDto[]>([]);
  const [cashRegisters, setCashRegisters] = useState<CashRegisterDto[]>([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form state
  const [showForm, setShowForm] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState<FinancialAccountType>('cash_register');
  const [openingBalance, setOpeningBalance] = useState('0.00');
  const [openingBalanceDate, setOpeningBalanceDate] = useState(todayIsoDate());
  const [openingBalanceConfirmed, setOpeningBalanceConfirmed] = useState(false);
  const [linkedCashRegisterId, setLinkedCashRegisterId] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountNumberLast4, setAccountNumberLast4] = useState('');
  const [acquiringFeeRatePct, setAcquiringFeeRatePct] = useState('');
  const [acquiringFeeFixed, setAcquiringFeeFixed] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Archive inline prompt
  const [archivingAccount, setArchivingAccount] = useState<FinancialAccountDto | null>(null);
  const [archiveReason, setArchiveReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [accRes, regRes] = await Promise.all([
        apiClient.listFinanceAccounts({ includeArchived }),
        apiClient.listPosRegisters().catch(() => ({ items: [] as CashRegisterDto[] })),
      ]);
      setAccounts(accRes.items);
      setCashRegisters(regRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить денежные счета');
    } finally {
      setLoading(false);
    }
  }, [includeArchived]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const hasOpening = Number(openingBalance || '0') !== 0;
      await apiClient.createFinanceAccount({
        code: code.trim(),
        name: name.trim(),
        accountType,
        currency: 'RUB',
        openingBalance: openingBalance.trim() || '0.00',
        openingBalanceDate: hasOpening ? openingBalanceDate : null,
        openingBalanceConfirmed: hasOpening ? openingBalanceConfirmed : false,
        linkedCashRegisterId:
          accountType === 'cash_register' && linkedCashRegisterId ? linkedCashRegisterId : null,
        bankName: bankName.trim() || null,
        accountNumberLast4: accountNumberLast4.trim() || null,
        acquiringFeeRatePct: acquiringFeeRatePct.trim() || null,
        acquiringFeeFixed: acquiringFeeFixed.trim() || null,
        notes: notes.trim() || null,
      });
      setNotice(`Счёт «${name.trim()}» создан.`);
      setShowForm(false);
      setCode('');
      setName('');
      setOpeningBalance('0.00');
      setOpeningBalanceConfirmed(false);
      setLinkedCashRegisterId('');
      setBankName('');
      setAccountNumberLast4('');
      setAcquiringFeeRatePct('');
      setAcquiringFeeFixed('');
      setNotes('');
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания счёта');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchiveConfirm = async () => {
    if (!archivingAccount) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.archiveFinanceAccount(archivingAccount.id, {
        expectedVersion: archivingAccount.version,
        reason: archiveReason.trim(),
      });
      setNotice(`Счёт «${archivingAccount.name}» архивирован.`);
      setArchivingAccount(null);
      setArchiveReason('');
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось архивировать счёт');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestore = async (acc: FinancialAccountDto) => {
    setError(null);
    try {
      await apiClient.restoreFinanceAccount(acc.id, acc.version);
      setNotice(`Счёт «${acc.name}» восстановлен.`);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось восстановить счёт');
    }
  };

  const nonZeroOpening = Number(openingBalance || '0') !== 0;

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Денежные счета и кассы"
        meta={`Записей: ${accounts.length}`}
        action={
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
              />
              Показать архивные
            </label>
            {canManage && (
              <Button variant="primary" size="sm" onClick={() => setShowForm((v) => !v)}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                {showForm ? 'Скрыть форму' : 'Новый счёт'}
              </Button>
            )}
          </div>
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

      {showForm && canManage && (
        <SurfaceCard variant="elevated">
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <FieldInput
                label="Код счёта"
                placeholder="cash_main / bank_tinkoff"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
              />
              <FieldInput
                label="Название счёта"
                placeholder="Касса магазина / Расчётный счёт ИП"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
              <FieldSelect
                label="Тип счёта"
                value={accountType}
                onChange={(e) => setAccountType(e.target.value as FinancialAccountType)}
              >
                <option value="cash_register">Наличная касса</option>
                <option value="bank_account">Расчётный счёт</option>
                <option value="acquiring_transit">Транзитный эквайринг</option>
                <option value="other">Прочий счёт</option>
              </FieldSelect>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <FieldInput
                label="Начальный остаток (₽)"
                value={openingBalance}
                onChange={(e) => setOpeningBalance(e.target.value)}
                hint="Оставляйте 0.00, если нет подтверждённого остатка."
              />
              <FieldInput
                label="Дата начального остатка"
                type="date"
                value={openingBalanceDate}
                onChange={(e) => setOpeningBalanceDate(e.target.value)}
                disabled={!nonZeroOpening}
              />
              {accountType === 'cash_register' ? (
                <FieldSelect
                  label="Привязка к POS-кассе (Stage 4B)"
                  value={linkedCashRegisterId}
                  onChange={(e) => setLinkedCashRegisterId(e.target.value)}
                >
                  <option value="">Без привязки</option>
                  {cashRegisters.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.code})
                    </option>
                  ))}
                </FieldSelect>
              ) : (
                <FieldInput
                  label="Банк"
                  placeholder="Например, Т-Банк / Сбер"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                />
              )}
            </div>

            {nonZeroOpening && (
              <label className="flex items-center gap-2 text-[12.5px] text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={openingBalanceConfirmed}
                  onChange={(e) => setOpeningBalanceConfirmed(e.target.checked)}
                />
                Подтверждаю, что ненулевой начальный остаток проверен по фактической кассе или выписке банка
              </label>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <FieldInput
                label="Последние 4 цифры счёта"
                placeholder="1234"
                maxLength={4}
                value={accountNumberLast4}
                onChange={(e) => setAccountNumberLast4(e.target.value)}
              />
              <FieldInput
                label="Ориентир. комиссия эквайринга (%)"
                placeholder="2.20"
                value={acquiringFeeRatePct}
                onChange={(e) => setAcquiringFeeRatePct(e.target.value)}
                hint="Только для оценки, не подменяет факт"
              />
              <FieldInput
                label="Фикс. комиссия (₽)"
                placeholder="0.00"
                value={acquiringFeeFixed}
                onChange={(e) => setAcquiringFeeFixed(e.target.value)}
              />
              <FieldInput
                label="Комментарий"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setShowForm(false)}>
                Отмена
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Сохранение...' : 'Создать счёт'}
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {archivingAccount && (
        <SurfaceCard variant="elevated" tone="amber" className="space-y-3">
          <p className="text-[13px] font-medium text-[var(--text-primary)]">
            Архивирование счёта «{archivingAccount.name}»
          </p>
          <p className="text-[12px] text-[var(--text-secondary)]">
            Счёт не удаляется из базы — история платежей сохраняется. Для архивирования укажите причину.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[240px]">
              <FieldInput
                label="Причина архивирования"
                value={archiveReason}
                onChange={(e) => setArchiveReason(e.target.value)}
                placeholder="Закрыт расчётный счёт / смена эквайера"
              />
            </div>
            <Button
              variant="primary"
              size="sm"
              disabled={submitting || archiveReason.trim().length < 2}
              onClick={handleArchiveConfirm}
            >
              Архивировать
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setArchivingAccount(null);
                setArchiveReason('');
              }}
            >
              Отмена
            </Button>
          </div>
        </SurfaceCard>
      )}

      <DataTable
        headers={
          <>
            <TableHeadCell>Код и название</TableHeadCell>
            <TableHeadCell>Тип</TableHeadCell>
            <TableHeadCell>Связи / реквизиты</TableHeadCell>
            <TableHeadCell align="right">Нач. остаток</TableHeadCell>
            <TableHeadCell align="right">Текущий остаток</TableHeadCell>
            <TableHeadCell>Статус</TableHeadCell>
            {canManage && <TableHeadCell align="right">Действия</TableHeadCell>}
          </>
        }
      >
        {loading ? (
          <TableEmptyRow colSpan={canManage ? 7 : 6}>Загрузка счетов...</TableEmptyRow>
        ) : accounts.length === 0 ? (
          <TableEmptyRow colSpan={canManage ? 7 : 6}>
            Денежные счета не заведены. Нажмите «Новый счёт», чтобы добавить наличную кассу, расчётный счёт или транзитный эквайринг.
          </TableEmptyRow>
        ) : (
          accounts.map((acc) => (
            <TableRow key={acc.id}>
              <TableCell emphasis>
                <div>{acc.name}</div>
                <div className="text-[11px] text-[var(--text-muted)]">{acc.code}</div>
              </TableCell>
              <TableCell tone="secondary">{ACCOUNT_TYPE_LABELS[acc.accountType]}</TableCell>
              <TableCell tone="secondary">
                <div className="text-[12px]">
                  {[
                    acc.linkedCashRegisterName ? `POS: ${acc.linkedCashRegisterName}` : null,
                    acc.bankName,
                    acc.accountNumberLast4 ? `••${acc.accountNumberLast4}` : null,
                    acc.acquiringFeeRatePct ? `Тариф ~${acc.acquiringFeeRatePct}%` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </div>
              </TableCell>
              <TableCell align="right" tabular tone="secondary">
                <div>{formatMoneyRu(acc.openingBalance)}</div>
                {acc.openingBalanceDate && (
                  <div className="text-[11px] text-[var(--text-muted)]">
                    на {formatDateShort(acc.openingBalanceDate)}
                  </div>
                )}
              </TableCell>
              <TableCell align="right" tabular emphasis>
                {formatMoneyRu(acc.currentBalance)}
              </TableCell>
              <TableCell>
                <StatusText tone={acc.isActive ? 'ok' : 'neutral'}>
                  {acc.isActive ? 'Активен' : 'Архив'}
                </StatusText>
              </TableCell>
              {canManage && (
                <TableCell align="right">
                  {acc.isActive ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setArchivingAccount(acc);
                        setArchiveReason('');
                      }}
                    >
                      <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      В архив
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => void handleRestore(acc)}>
                      <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      Восстановить
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))
        )}
      </DataTable>
    </div>
  );
}
