import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Plus, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type {
  CashRegisterDto,
  FiscalAttemptDto,
  FiscalReceiptDto,
  KktAdapterType,
  KktConnectionMode,
  KktRegistrationDto,
  KktRegistrationStatus,
  WarehouseRecordDto,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  Divider,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SectionTitle,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient, ApiClientError } from '../../services/api.ts';
import {
  ATTEMPT_STATE_META,
  FISCAL_STATUS_META,
  formatDateTimeRu,
  formatMoneyRu,
  formatSnoMaskLabels,
  isUnresolvedAttempt,
  KKT_ADAPTER_LABELS,
  KKT_CONNECTION_MODE_LABELS,
  KKT_HEALTH_META,
  KKT_STATUS_META,
  makeIdempotencyKey,
  RECEIPT_KIND_LABELS,
  SNO_BITMASK_OPTIONS,
} from './posFormatters.ts';

type AdminSubTab = 'registers' | 'reconciliation' | 'log';

interface PosKktAdminTabProps {
  registers: CashRegisterDto[];
  canManageKkt: boolean;
  canReconcileFiscal: boolean;
  onAdminChanged: () => Promise<void>;
}

export function PosKktAdminTab({
  registers,
  canManageKkt,
  canReconcileFiscal,
  onAdminChanged,
}: PosKktAdminTabProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>('registers');
  const [warehouses, setWarehouses] = useState<WarehouseRecordDto[]>([]);
  const [registrations, setRegistrations] = useState<KktRegistrationDto[]>([]);
  const [reconciliationQueue, setReconciliationQueue] = useState<FiscalReceiptDto[]>([]);
  const [fiscalLog, setFiscalLog] = useState<FiscalReceiptDto[]>([]);
  const [logStatusFilter, setLogStatusFilter] = useState<string>('all');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create Cash Register form
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [regWarehouseId, setRegWarehouseId] = useState('');
  const [regCode, setRegCode] = useState('');
  const [regName, setRegName] = useState('');
  const [regLocation, setRegLocation] = useState('');
  const [savingRegister, setSavingRegister] = useState(false);

  // Create KKT Registration form
  const [showKktForm, setShowKktForm] = useState(false);
  const [kktCashRegisterId, setKktCashRegisterId] = useState('');
  const [kktRnm, setKktRnm] = useState('');
  const [kktSerial, setKktSerial] = useState('');
  const [kktFnSerial, setKktFnSerial] = useState('');
  const [kktVendor, setKktVendor] = useState('');
  const [kktModel, setKktModel] = useState('');
  const [kktAdapterType, setKktAdapterType] = useState<KktAdapterType>('unconfigured');
  const [kktConnMode, setKktConnMode] = useState<KktConnectionMode>('unconfigured');
  const [kktHost, setKktHost] = useState('');
  const [kktPort, setKktPort] = useState('');
  const [kktSecretEnv, setKktSecretEnv] = useState('');
  const [kktOfdName, setKktOfdName] = useState('');
  const [kktFfdVersion, setKktFfdVersion] = useState<'1.05' | '1.1' | '1.2'>('1.2');
  const [kktFirmware, setKktFirmware] = useState('');
  const [kktSnoMask, setKktSnoMask] = useState<number>(2);
  const [kktSupportsVat22, setKktSupportsVat22] = useState(false);
  const [kktSupportsAusnBits, setKktSupportsAusnBits] = useState(false);
  const [kktSupportsMarking, setKktSupportsMarking] = useState(false);
  const [kktValidFrom, setKktValidFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [kktValidTo, setKktValidTo] = useState('');
  const [kktStatus, setKktStatus] = useState<KktRegistrationStatus>('unverified');
  const [kktMarkVerified, setKktMarkVerified] = useState(false);
  const [savingKkt, setSavingKkt] = useState(false);

  const [checkingHealthId, setCheckingHealthId] = useState<string | null>(null);

  // Reconciliation modal/form state
  const [reconcilingTarget, setReconcilingTarget] = useState<{
    receipt: FiscalReceiptDto;
    attempt: FiscalAttemptDto;
  } | null>(null);
  const [recOutcome, setRecOutcome] = useState<'confirmed_fiscalized' | 'confirmed_not_fiscalized'>(
    'confirmed_not_fiscalized',
  );
  const [recSource, setRecSource] = useState<
    'fn_archive' | 'ofd_portal' | 'kkt_status_query' | 'paper_receipt'
  >('fn_archive');
  const [recFn, setRecFn] = useState('');
  const [recFd, setRecFd] = useState('');
  const [recFpd, setRecFpd] = useState('');
  const [recOfdUrl, setRecOfdUrl] = useState('');
  const [recNote, setRecNote] = useState('');
  const [submittingRec, setSubmittingRec] = useState(false);
  const [busyAttemptId, setBusyAttemptId] = useState<string | null>(null);
  const [retryingReceiptId, setRetryingReceiptId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [whRes, kktRes, queueRes, logRes] = await Promise.all([
        apiClient.getWarehouses().catch(() => ({ items: [] as WarehouseRecordDto[] })),
        apiClient.listKktRegistrations(),
        apiClient.listFiscalReceipts({ onlyReconciliationQueue: true, limit: 100 }),
        apiClient.listFiscalReceipts({
          status: logStatusFilter === 'all' ? undefined : logStatusFilter,
          limit: 100,
        }),
      ]);
      setWarehouses(whRes.items);
      if (whRes.items.length > 0 && !regWarehouseId) {
        setRegWarehouseId(whRes.items[0]!.id);
      }
      setRegistrations(kktRes.items);
      setReconciliationQueue(queueRes.items);
      setFiscalLog(logRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить данные админки ККТ');
    } finally {
      setLoading(false);
    }
  }, [logStatusFilter, regWarehouseId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleSnoBit = (bit: number) => {
    setKktSnoMask((prev) => prev ^ bit);
  };

  const handleCreateRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRegister(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.createPosRegister({
        warehouseId: regWarehouseId,
        code: regCode.trim(),
        name: regName.trim(),
        locationAddress: regLocation.trim() || null,
        isActive: true,
      });
      setRegCode('');
      setRegName('');
      setRegLocation('');
      setShowRegisterForm(false);
      setNotice('Касса успешно создана.');
      await onAdminChanged();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка создания кассы');
    } finally {
      setSavingRegister(false);
    }
  };

  const handleCreateKkt = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingKkt(true);
    setError(null);
    setNotice(null);
    try {
      const parsedPort = kktPort.trim() ? Number.parseInt(kktPort.trim(), 10) : null;
      await apiClient.createKktRegistration({
        cashRegisterId: kktCashRegisterId || registers[0]?.id || '',
        rnm: kktRnm.trim(),
        serialNumber: kktSerial.trim(),
        fnSerial: kktFnSerial.trim(),
        vendorName: kktVendor.trim(),
        modelName: kktModel.trim(),
        adapterType: kktAdapterType,
        connectionMode: kktConnMode,
        connectionConfig: {
          endpointHost: kktHost.trim() || null,
          endpointPort: parsedPort && Number.isFinite(parsedPort) ? parsedPort : null,
          timeoutMs: 15000,
          secretEnvVarName: kktSecretEnv.trim() || null,
          ofdName: kktOfdName.trim() || null,
        },
        ffdVersion: kktFfdVersion,
        firmwareVersion: kktFirmware.trim() || null,
        registeredSnoMask1062: kktSnoMask,
        supportsVat22: kktSupportsVat22,
        supportsAusnBits: kktSupportsAusnBits,
        supportsMarking: kktSupportsMarking,
        validFrom: kktValidFrom,
        validTo: kktValidTo.trim() || null,
        status: kktStatus,
        markVerified: kktMarkVerified,
      });
      setShowKktForm(false);
      setNotice('Регистрация ККТ сохранена.');
      await onAdminChanged();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка сохранения ККТ');
    } finally {
      setSavingKkt(false);
    }
  };

  const handleHealthCheck = async (registrationId: string) => {
    setCheckingHealthId(registrationId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.checkKktHealth(registrationId);
      setNotice(`Проверка ККТ: [${res.health.status}] ${res.health.message}`);
      await loadAll();
      await onAdminChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка проверки связи с ККТ');
    } finally {
      setCheckingHealthId(null);
    }
  };

  const handleQueryAttemptStatus = async (attemptId: string) => {
    setBusyAttemptId(attemptId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.queryFiscalAttemptStatus(attemptId);
      setNotice(`Запрос статуса ККТ: [${res.queriedState}] ${res.message}`);
      await loadAll();
      await onAdminChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка запроса статуса попытки');
    } finally {
      setBusyAttemptId(null);
    }
  };

  const handleSubmitReconciliation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reconcilingTarget) return;
    setSubmittingRec(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.reconcileFiscalAttempt(reconcilingTarget.attempt.id, {
        outcome: recOutcome,
        reconciliationNote: recNote.trim(),
        fnNumber: recOutcome === 'confirmed_fiscalized' ? recFn.trim() : null,
        fdNumber: recOutcome === 'confirmed_fiscalized' ? recFd.trim() : null,
        fpdCode: recOutcome === 'confirmed_fiscalized' ? recFpd.trim() : null,
        ofdUrl: recOutcome === 'confirmed_fiscalized' && recOfdUrl.trim() ? recOfdUrl.trim() : null,
        verificationSource: recSource,
      });
      setNotice(
        recOutcome === 'confirmed_fiscalized'
          ? 'Сверка завершена: чек подтверждён в ФН/ОФД и переведён в статус «Фискализирована».'
          : 'Сверка завершена: подтверждено отсутствие чека в ФН. Теперь разрешён безопасный повтор.',
      );
      setReconcilingTarget(null);
      setRecFn('');
      setRecFd('');
      setRecFpd('');
      setRecOfdUrl('');
      setRecNote('');
      await loadAll();
      await onAdminChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Ошибка сверки попытки');
    } finally {
      setSubmittingRec(false);
    }
  };

  const handleSafeRetry = async (receiptId: string) => {
    setRetryingReceiptId(receiptId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.retryFiscalReceipt(receiptId, {
        idempotencyKey: makeIdempotencyKey(`safe-retry-${receiptId}`),
      });
      setNotice(
        res.fiscalNotice ??
          `Безопасный повтор выполнен: статус ${FISCAL_STATUS_META[res.receipt.fiscalStatus].label}`,
      );
      await loadAll();
      await onAdminChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Повторная фискализация отклонена');
    } finally {
      setRetryingReceiptId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<AdminSubTab>
          value={subTab}
          onChange={setSubTab}
          options={[
            { id: 'registers', label: `Кассы и ККТ (${registers.length})` },
            {
              id: 'reconciliation',
              label: `Очередь сверки (${reconciliationQueue.length})`,
            },
            { id: 'log', label: `Журнал чеков и ошибок (${fiscalLog.length})` },
          ]}
        />
        <Button variant="secondary" size="sm" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          Обновить
        </Button>
      </div>

      {notice && (
        <SurfaceCard variant="elevated" padding="sm">
          <div className="flex items-center justify-between gap-3 text-[12.5px]">
            <span>{notice}</span>
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </SurfaceCard>
      )}
      {error && (
        <div className="p-3 rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] text-[var(--status-error)] text-[12.5px]">
          {error}
        </div>
      )}

      {/* SUBTAB 1: Cash Registers & KKT Registrations */}
      {subTab === 'registers' && (
        <div className="space-y-4">
          <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
            <SectionTitle
              title="Кассовые рабочие места (cash_registers)"
              meta={`${registers.length} касс`}
              action={
                canManageKkt ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setShowRegisterForm((v) => !v)}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Добавить кассу
                  </Button>
                ) : null
              }
            />

            {showRegisterForm && canManageKkt && (
              <form
                onSubmit={handleCreateRegister}
                className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 space-y-3"
              >
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                  <FieldSelect
                    label="Склад / точка продаж"
                    size="sm"
                    value={regWarehouseId}
                    onChange={(e) => setRegWarehouseId(e.target.value)}
                    required
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldInput
                    label="Код кассы"
                    size="sm"
                    required
                    value={regCode}
                    onChange={(e) => setRegCode(e.target.value)}
                    placeholder="POS-01"
                  />
                  <FieldInput
                    label="Название кассы"
                    size="sm"
                    required
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="Основная касса зала"
                  />
                  <FieldInput
                    label="Адрес / место расчётов"
                    size="sm"
                    value={regLocation}
                    onChange={(e) => setRegLocation(e.target.value)}
                    placeholder="г. Москва, ул. ..."
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setShowRegisterForm(false)}>
                    Отмена
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={savingRegister}>
                    {savingRegister ? 'Сохранение...' : 'Создать кассу'}
                  </Button>
                </div>
              </form>
            )}

            <DataTable
              headers={
                <>
                  <TableHeadCell>Код</TableHeadCell>
                  <TableHeadCell>Название</TableHeadCell>
                  <TableHeadCell>Склад</TableHeadCell>
                  <TableHeadCell>Активная ККТ</TableHeadCell>
                  <TableHeadCell>Смена</TableHeadCell>
                  <TableHeadCell>Статус</TableHeadCell>
                </>
              }
            >
              {registers.length === 0 ? (
                <TableEmptyRow colSpan={6}>
                  Кассы не созданы. Создайте первую кассу без фиктивных данных.
                </TableEmptyRow>
              ) : (
                registers.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell emphasis tabular>
                      {r.code}
                    </TableCell>
                    <TableCell>{r.name}</TableCell>
                    <TableCell tone="secondary">{r.warehouseName ?? '—'}</TableCell>
                    <TableCell tone="secondary">
                      {r.activeKktRegistration ? (
                        <div className="flex items-center gap-1.5">
                          <span className="tabular-nums">
                            РНМ {r.activeKktRegistration.rnm}
                          </span>
                          <StatusText
                            tone={KKT_HEALTH_META[r.activeKktRegistration.lastHealthStatus].tone}
                          >
                            {KKT_HEALTH_META[r.activeKktRegistration.lastHealthStatus].label}
                          </StatusText>
                        </div>
                      ) : (
                        <span className="text-[var(--text-muted)]">Не привязана</span>
                      )}
                    </TableCell>
                    <TableCell tone="secondary">
                      {r.openShiftId ? (
                        <StatusText tone="ok">Открыта №{r.openShiftNumber}</StatusText>
                      ) : (
                        <span className="text-[var(--text-muted)]">Закрыта</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusText tone={r.isActive ? 'ok' : 'neutral'}>
                        {r.isActive ? 'Активна' : 'Архив'}
                      </StatusText>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </DataTable>
          </SurfaceCard>

          {/* KKT Registrations */}
          <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
            <SectionTitle
              title="Регистрации ККТ и параметры ФН/ФФД (kkt_registrations)"
              meta={`${registrations.length} записей`}
              action={
                canManageKkt && registers.length > 0 ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      if (!kktCashRegisterId && registers[0]) {
                        setKktCashRegisterId(registers[0].id);
                      }
                      setShowKktForm((v) => !v);
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Зарегистрировать ККТ
                  </Button>
                ) : null
              }
            />

            {showKktForm && canManageKkt && (
              <form
                onSubmit={handleCreateKkt}
                className="p-3.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 space-y-3"
              >
                <div className="text-[12px] text-[var(--text-secondary)]">
                  Указывайте только реальные регистрационные параметры ККТ и ФН. Секреты/пароли в
                  БД не хранятся — задаётся только имя серверной переменной окружения (
                  <code>secretEnvVarName</code>).
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <FieldSelect
                    label="Касса"
                    size="sm"
                    value={kktCashRegisterId || registers[0]?.id || ''}
                    onChange={(e) => setKktCashRegisterId(e.target.value)}
                    required
                  >
                    {registers.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.code})
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldInput
                    label="РНМ ККТ (тег 1037)"
                    size="sm"
                    required
                    value={kktRnm}
                    onChange={(e) => setKktRnm(e.target.value)}
                    placeholder="0000000000000000"
                  />
                  <FieldInput
                    label="Заводской номер ККТ"
                    size="sm"
                    required
                    value={kktSerial}
                    onChange={(e) => setKktSerial(e.target.value)}
                    placeholder="00106300000000"
                  />
                  <FieldInput
                    label="Номер ФН"
                    size="sm"
                    required
                    value={kktFnSerial}
                    onChange={(e) => setKktFnSerial(e.target.value)}
                    placeholder="9999078900000000"
                  />
                  <FieldInput
                    label="Производитель ККТ"
                    size="sm"
                    required
                    value={kktVendor}
                    onChange={(e) => setKktVendor(e.target.value)}
                    placeholder="АТОЛ / ШТРИХ-М / Эвотор"
                  />
                  <FieldInput
                    label="Модель ККТ"
                    size="sm"
                    required
                    value={kktModel}
                    onChange={(e) => setKktModel(e.target.value)}
                    placeholder="АТОЛ 30Ф"
                  />
                  <FieldSelect
                    label="Адаптер ККТ"
                    size="sm"
                    value={kktAdapterType}
                    onChange={(e) => setKktAdapterType(e.target.value as KktAdapterType)}
                  >
                    {(Object.keys(KKT_ADAPTER_LABELS) as KktAdapterType[]).map((k) => (
                      <option key={k} value={k}>
                        {KKT_ADAPTER_LABELS[k]}
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldSelect
                    label="Режим подключения"
                    size="sm"
                    value={kktConnMode}
                    onChange={(e) => setKktConnMode(e.target.value as KktConnectionMode)}
                  >
                    {(Object.keys(KKT_CONNECTION_MODE_LABELS) as KktConnectionMode[]).map((k) => (
                      <option key={k} value={k}>
                        {KKT_CONNECTION_MODE_LABELS[k]}
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldSelect
                    label="Версия ФФД"
                    size="sm"
                    value={kktFfdVersion}
                    onChange={(e) => setKktFfdVersion(e.target.value as '1.05' | '1.1' | '1.2')}
                  >
                    <option value="1.2">ФФД 1.2</option>
                    <option value="1.1">ФФД 1.1</option>
                    <option value="1.05">ФФД 1.05</option>
                  </FieldSelect>
                  <FieldInput
                    label="Хост / IP (необязательно)"
                    size="sm"
                    value={kktHost}
                    onChange={(e) => setKktHost(e.target.value)}
                    placeholder="192.168.1.50"
                  />
                  <FieldInput
                    label="Порт"
                    size="sm"
                    type="number"
                    value={kktPort}
                    onChange={(e) => setKktPort(e.target.value)}
                    placeholder="16732"
                  />
                  <FieldInput
                    label="Имя env-переменной секрета"
                    size="sm"
                    value={kktSecretEnv}
                    onChange={(e) => setKktSecretEnv(e.target.value)}
                    placeholder="KKT_MAIN_TOKEN"
                  />
                  <FieldInput
                    label="ОФД (название)"
                    size="sm"
                    value={kktOfdName}
                    onChange={(e) => setKktOfdName(e.target.value)}
                    placeholder="Платформа ОФД"
                  />
                  <FieldInput
                    label="Версия прошивки"
                    size="sm"
                    value={kktFirmware}
                    onChange={(e) => setKktFirmware(e.target.value)}
                    placeholder="5.12.0"
                  />
                  <FieldSelect
                    label="Статус регистрации"
                    size="sm"
                    value={kktStatus}
                    onChange={(e) => setKktStatus(e.target.value as KktRegistrationStatus)}
                  >
                    {(Object.keys(KKT_STATUS_META) as KktRegistrationStatus[]).map((s) => (
                      <option key={s} value={s}>
                        {KKT_STATUS_META[s].label}
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldInput
                    label="Действует с"
                    size="sm"
                    type="date"
                    required
                    value={kktValidFrom}
                    onChange={(e) => setKktValidFrom(e.target.value)}
                  />
                  <FieldInput
                    label="Срок ФН до"
                    size="sm"
                    type="date"
                    value={kktValidTo}
                    onChange={(e) => setKktValidTo(e.target.value)}
                  />
                </div>

                {/* SNO 1062 bitmask selector */}
                <div className="space-y-1.5">
                  <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                    Зарегистрированные в ККТ СНО (тег 1062, битовая маска = {kktSnoMask})
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {SNO_BITMASK_OPTIONS.map((opt) => (
                      <label
                        key={opt.bit}
                        className="flex items-center gap-1.5 text-[12px] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={(kktSnoMask & opt.bit) !== 0}
                          onChange={() => toggleSnoBit(opt.bit)}
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap gap-4 text-[12px]">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={kktSupportsVat22}
                      onChange={(e) => setKktSupportsVat22(e.target.checked)}
                    />
                    Прошивка поддерживает НДС 22%
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={kktSupportsMarking}
                      onChange={(e) => setKktSupportsMarking(e.target.checked)}
                    />
                    Поддержка маркировки (ФФД 1.2)
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={kktSupportsAusnBits}
                      onChange={(e) => setKktSupportsAusnBits(e.target.checked)}
                    />
                    Поддержка бита АУСН (доступно с 01.03.2027)
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={kktMarkVerified}
                      onChange={(e) => setKktMarkVerified(e.target.checked)}
                    />
                    Подтвердить верификацию карточки регистрации ККТ
                  </label>
                </div>

                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setShowKktForm(false)}>
                    Отмена
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={savingKkt}>
                    {savingKkt ? 'Сохранение...' : 'Сохранить регистрацию ККТ'}
                  </Button>
                </div>
              </form>
            )}

            <DataTable
              headers={
                <>
                  <TableHeadCell>Касса / Модель</TableHeadCell>
                  <TableHeadCell>РНМ / ФН</TableHeadCell>
                  <TableHeadCell>ФФД / СНО (1062)</TableHeadCell>
                  <TableHeadCell>Адаптер / Режим</TableHeadCell>
                  <TableHeadCell>Статус / Связь</TableHeadCell>
                  <TableHeadCell align="right">Проверка</TableHeadCell>
                </>
              }
            >
              {registrations.length === 0 ? (
                <TableEmptyRow colSpan={6}>
                  Регистрации ККТ отсутствуют. Без активной и верифицированной ККТ фискализация
                  блокируется fail-closed.
                </TableEmptyRow>
              ) : (
                registrations.map((reg) => (
                  <TableRow key={reg.id}>
                    <TableCell emphasis>
                      <div>{reg.cashRegisterName ?? '—'}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {reg.vendorName} {reg.modelName}
                      </div>
                    </TableCell>
                    <TableCell tone="secondary" tabular>
                      <div>РНМ: {reg.rnm}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        ФН: {reg.fnSerial}
                      </div>
                    </TableCell>
                    <TableCell tone="secondary">
                      <div>ФФД {reg.ffdVersion}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {formatSnoMaskLabels(reg.registeredSnoMask1062)}
                      </div>
                    </TableCell>
                    <TableCell tone="secondary">
                      <div>{KKT_ADAPTER_LABELS[reg.adapterType]}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {KKT_CONNECTION_MODE_LABELS[reg.connectionMode]}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <StatusText tone={KKT_STATUS_META[reg.status].tone}>
                          {KKT_STATUS_META[reg.status].label}
                        </StatusText>
                        <StatusText tone={KKT_HEALTH_META[reg.lastHealthStatus].tone}>
                          {KKT_HEALTH_META[reg.lastHealthStatus].label}
                        </StatusText>
                      </div>
                      {reg.lastHealthMessage && (
                        <div className="text-[11px] text-[var(--text-muted)] max-w-[230px] truncate" title={reg.lastHealthMessage}>
                          {reg.lastHealthMessage}
                        </div>
                      )}
                    </TableCell>
                    <TableCell align="right">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={checkingHealthId === reg.id}
                        onClick={() => void handleHealthCheck(reg.id)}
                      >
                        <Activity className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        Проверить связь
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </DataTable>
          </SurfaceCard>
        </div>
      )}

      {/* SUBTAB 2: Unknown-Outcome & Reconciliation Queue (BR-111) */}
      {subTab === 'reconciliation' && (
        <div className="space-y-4">
          <SurfaceCard variant="elevated" padding="sm">
            <div className="flex items-start gap-2.5 text-[12.5px]">
              <ShieldAlert className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
              <div className="space-y-1">
                <div className="font-medium text-[var(--text-primary)]">
                  Правило BR-111: Запрет слепого повтора при unknown_outcome
                </div>
                <p className="text-[var(--text-secondary)]">
                  Если команда была отправлена в ККТ, но ответ не получен (таймаут / обрыв связи),
                  повторная отправка заблокирована на уровне сервиса и БД до завершения протокольной
                  или операторской сверки по ФН/ОФД. Это исключает двойную фискализацию.
                </p>
              </div>
            </div>
          </SurfaceCard>

          <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
            <SectionTitle
              title="Очередь сверки фискальных операций"
              meta={`${reconciliationQueue.length} чеков`}
            />

            {reconciliationQueue.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                Очередь сверки пуста — нет чеков со статусами unknown_outcome или
                requires_reconciliation.
              </div>
            ) : (
              <div className="space-y-3">
                {reconciliationQueue.map((receipt) => {
                  const unresolvedAttempt = receipt.attempts.find((a) =>
                    isUnresolvedAttempt(a.dispatchState),
                  );
                  return (
                    <div
                      key={receipt.id}
                      className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[13px] tabular-nums">
                            {receipt.documentNumber ?? receipt.documentId}
                          </span>
                          <StatusText tone={FISCAL_STATUS_META[receipt.fiscalStatus].tone}>
                            {FISCAL_STATUS_META[receipt.fiscalStatus].label}
                          </StatusText>
                          <span className="text-[12.5px] text-[var(--text-secondary)] tabular-nums">
                            {RECEIPT_KIND_LABELS[receipt.receiptKind]} · {formatMoneyRu(receipt.totalAmount)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {unresolvedAttempt && (
                            <>
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busyAttemptId === unresolvedAttempt.id}
                                onClick={() => void handleQueryAttemptStatus(unresolvedAttempt.id)}
                              >
                                Запросить статус ККТ
                              </Button>
                              {canReconcileFiscal && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  onClick={() =>
                                    setReconcilingTarget({ receipt, attempt: unresolvedAttempt })
                                  }
                                >
                                  Сверить по ФН/ОФД
                                </Button>
                              )}
                            </>
                          )}
                          {!unresolvedAttempt && (
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={retryingReceiptId === receipt.id}
                              onClick={() => void handleSafeRetry(receipt.id)}
                            >
                              Безопасный повтор
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="space-y-1">
                        {receipt.attempts.map((a) => (
                          <div
                            key={a.id}
                            className="text-[12px] text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-subtle)]/50 px-2.5 py-1.5 rounded-[var(--radius-xs)]"
                          >
                            <div className="flex items-center gap-2">
                              <span className="tabular-nums font-medium">#{a.attemptNo}</span>
                              <StatusText tone={ATTEMPT_STATE_META[a.dispatchState].tone}>
                                {ATTEMPT_STATE_META[a.dispatchState].label}
                              </StatusText>
                              <span className="text-[var(--text-muted)]">
                                key: {a.idempotencyKey.slice(0, 28)}
                              </span>
                            </div>
                            <span>{a.errorMessage ?? formatDateTimeRu(a.createdAt)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </SurfaceCard>

          {/* Operator Reconciliation Form */}
          {reconcilingTarget && canReconcileFiscal && (
            <SurfaceCard variant="elevated" className="space-y-3 border-[var(--border-strong)]">
              <SectionTitle
                title={`Операторская сверка попытки #${reconcilingTarget.attempt.attemptNo}`}
                meta={`Документ ${reconcilingTarget.receipt.documentNumber ?? reconcilingTarget.receipt.documentId} · ${formatMoneyRu(reconcilingTarget.receipt.totalAmount)}`}
                action={
                  <Button variant="ghost" size="sm" onClick={() => setReconcilingTarget(null)}>
                    <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
                  </Button>
                }
              />
              <form onSubmit={handleSubmitReconciliation} className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <FieldSelect
                    label="Результат проверки по ФН / ОФД"
                    size="sm"
                    value={recOutcome}
                    onChange={(e) =>
                      setRecOutcome(
                        e.target.value as 'confirmed_fiscalized' | 'confirmed_not_fiscalized',
                      )
                    }
                  >
                    <option value="confirmed_not_fiscalized">
                      Чек НЕ сформирован в ФН (разрешить безопасный повтор)
                    </option>
                    <option value="confirmed_fiscalized">
                      Чек ЕСТЬ в ФН/ОФД (подтвердить реквизиты ФН/ФД/ФПД)
                    </option>
                  </FieldSelect>
                  <FieldSelect
                    label="Источник подтверждения"
                    size="sm"
                    value={recSource}
                    onChange={(e) =>
                      setRecSource(
                        e.target.value as
                          | 'fn_archive'
                          | 'ofd_portal'
                          | 'kkt_status_query'
                          | 'paper_receipt',
                      )
                    }
                  >
                    <option value="fn_archive">Архив ФН на ККТ</option>
                    <option value="ofd_portal">Личный кабинет ОФД</option>
                    <option value="kkt_status_query">Протокольный запрос ККТ</option>
                    <option value="paper_receipt">Бумажный чек ККТ</option>
                  </FieldSelect>
                </div>

                {recOutcome === 'confirmed_fiscalized' && (
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                    <FieldInput
                      label="Номер ФН"
                      size="sm"
                      required
                      value={recFn}
                      onChange={(e) => setRecFn(e.target.value)}
                    />
                    <FieldInput
                      label="Номер ФД"
                      size="sm"
                      required
                      value={recFd}
                      onChange={(e) => setRecFd(e.target.value)}
                    />
                    <FieldInput
                      label="ФПД (фискальный признак)"
                      size="sm"
                      required
                      value={recFpd}
                      onChange={(e) => setRecFpd(e.target.value)}
                    />
                    <FieldInput
                      label="URL ОФД (необязательно)"
                      size="sm"
                      value={recOfdUrl}
                      onChange={(e) => setRecOfdUrl(e.target.value)}
                      placeholder="https://..."
                    />
                  </div>
                )}

                <FieldInput
                  label="Основание и комментарий сверки (обязательно)"
                  size="sm"
                  required
                  value={recNote}
                  onChange={(e) => setRecNote(e.target.value)}
                  placeholder="Например: Проверено в ЛК ОФД и архиве ФН, документ №... не найден"
                />

                <div className="flex justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setReconcilingTarget(null)}>
                    Отмена
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={submittingRec}>
                    {submittingRec ? 'Сохранение сверки...' : 'Зафиксировать результат сверки'}
                  </Button>
                </div>
              </form>
            </SurfaceCard>
          )}
        </div>
      )}

      {/* SUBTAB 3: Fiscal Receipts & Error Log */}
      {subTab === 'log' && (
        <SurfaceCard variant="elevated" padding="sm" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionTitle title="Журнал фискальных чеков и ошибок" meta={`${fiscalLog.length} чеков`} />
            <div className="w-60">
              <FieldSelect
                size="sm"
                value={logStatusFilter}
                onChange={(e) => setLogStatusFilter(e.target.value)}
              >
                <option value="all">Все статусы</option>
                <option value="fiscalized">Фискализированы</option>
                <option value="failed_before_dispatch">Не отправлены в ККТ</option>
                <option value="failed">Ошибка фискализации</option>
                <option value="blocked_validation">Заблокированы проверкой</option>
                <option value="unknown_outcome">unknown_outcome</option>
                <option value="requires_reconciliation">Требуют сверки</option>
                <option value="not_required">Не требуется (НПД)</option>
              </FieldSelect>
            </div>
          </div>

          <DataTable
            headers={
              <>
                <TableHeadCell>Документ</TableHeadCell>
                <TableHeadCell>Вид чека</TableHeadCell>
                <TableHeadCell align="right">Сумма</TableHeadCell>
                <TableHeadCell>Статус</TableHeadCell>
                <TableHeadCell>ФН / ФД / ФПД</TableHeadCell>
                <TableHeadCell>Последняя попытка / Ошибка</TableHeadCell>
                <TableHeadCell align="right">Повтор</TableHeadCell>
              </>
            }
          >
            {fiscalLog.length === 0 ? (
              <TableEmptyRow colSpan={7}>Фискальные записи не найдены.</TableEmptyRow>
            ) : (
              fiscalLog.map((rec) => {
                const latest = rec.attempts[0] ?? null;
                const hasUnresolved = rec.attempts.some((a) => isUnresolvedAttempt(a.dispatchState));
                const canRetry =
                  !hasUnresolved &&
                  rec.fiscalStatus !== 'fiscalized' &&
                  rec.fiscalStatus !== 'not_required' &&
                  rec.fiscalStatus !== 'blocked_validation';
                return (
                  <TableRow key={rec.id}>
                    <TableCell emphasis tabular>
                      {rec.documentNumber ?? rec.documentId.slice(0, 8)}
                    </TableCell>
                    <TableCell tone="secondary">{RECEIPT_KIND_LABELS[rec.receiptKind]}</TableCell>
                    <TableCell align="right" tabular>
                      {formatMoneyRu(rec.totalAmount)}
                    </TableCell>
                    <TableCell>
                      <StatusText tone={FISCAL_STATUS_META[rec.fiscalStatus].tone}>
                        {FISCAL_STATUS_META[rec.fiscalStatus].label}
                      </StatusText>
                    </TableCell>
                    <TableCell tone="muted" tabular>
                      {rec.fnNumber && rec.fdNumber
                        ? `${rec.fnNumber.slice(-6)} / ${rec.fdNumber} / ${rec.fpdCode ?? '—'}`
                        : '—'}
                    </TableCell>
                    <TableCell tone="secondary">
                      {latest ? (
                        <div className="max-w-[260px] truncate" title={latest.errorMessage ?? ''}>
                          #{latest.attemptNo} [{ATTEMPT_STATE_META[latest.dispatchState].label}]{' '}
                          {latest.errorMessage ?? ''}
                        </div>
                      ) : (
                        <span className="text-[var(--text-muted)]">Нет попыток</span>
                      )}
                    </TableCell>
                    <TableCell align="right">
                      {hasUnresolved ? (
                        <span className="text-[11.5px] text-[var(--status-warn)] inline-flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" strokeWidth={ICON_STROKE} />
                          Нужна сверка
                        </span>
                      ) : canRetry ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={retryingReceiptId === rec.id}
                          onClick={() => void handleSafeRetry(rec.id)}
                        >
                          Повторить
                        </Button>
                      ) : (
                        <span className="text-[11.5px] text-[var(--text-muted)]">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>
        </SurfaceCard>
      )}
    </div>
  );
}
