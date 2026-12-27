import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Lock,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  FFD_REGISTRY_KINDS,
  OPERATION_SETTLEMENT_STATES,
  type FfdReferenceEntryDto,
  type FfdRegistryKind,
  type OperationSettlementState,
  type PreFiscalValidationLogDto,
  type PreFiscalValidationResultDto,
  type ProductTaxAttributeDto,
  type TaxActivityTypeDto,
  type TaxConfigHealthState,
  type TaxOverviewResponse,
  type TaxPatentDto,
  type TaxRegimeAssignmentDto,
  type TaxRegimeDto,
  type TaxRegimeVersionDto,
  type TaxVatProfileDto,
} from '../../../shared/index.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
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
import { TaxSlideOverDrawer, type TaxDrawerMode } from './taxes/TaxSlideOverDrawer.tsx';
import {
  TaxNpdJournalPanel,
  TaxReconciliationsPanel,
  TaxRegistersPanel,
} from './taxes/TaxStage4dPanels.tsx';

type TaxTabId =
  | 'overview'
  | 'regimes'
  | 'activities'
  | 'products'
  | 'ffd'
  | 'prefiscal'
  | 'registers'
  | 'reconciliations'
  | 'npd';

const TAX_TABS: Array<{ id: TaxTabId; label: string }> = [
  { id: 'overview', label: 'Обзор' },
  { id: 'regimes', label: 'Режимы и НДС' },
  { id: 'activities', label: 'Деятельность и патенты' },
  { id: 'products', label: 'Товары (1212)' },
  { id: 'ffd', label: 'Справочник ФФД' },
  { id: 'prefiscal', label: 'Pre-Fiscal Gate' },
  { id: 'registers', label: 'КУДиР и периоды' },
  { id: 'reconciliations', label: 'Сверки' },
  { id: 'npd', label: 'НПД (422-ФЗ)' },
];

const HEALTH_META: Record<
  TaxConfigHealthState,
  { label: string; tone: 'ok' | 'info' | 'warn' | 'error' | 'neutral'; surface: 'green' | 'amber' | 'rose' | 'neutral'; description: string }
> = {
  not_configured: {
    label: 'Не настроен',
    tone: 'warn',
    surface: 'amber',
    description:
      'Профиль ИП или активный налоговый режим не настроены. Pre-Fiscal Gate блокирует все операции (fail-closed).',
  },
  configured: {
    label: 'Настроен',
    tone: 'ok',
    surface: 'green',
    description:
      'Налоговый профиль, режимы, НДС и подтверждённые атрибуты 1212 заполнены. Для прохождения Pre-Fiscal Gate в Stage 4B также потребуется подтверждённый KKT context.',
  },
  expired: {
    label: 'Истёк срок',
    tone: 'error',
    surface: 'rose',
    description:
      'Обнаружены истёкшие или утраченные патенты / сроки действия. Фискализация по затронутым операциям заблокирована.',
  },
  requires_review: {
    label: 'Требует проверки',
    tone: 'warn',
    surface: 'amber',
    description:
      'Есть незаполненные атрибуты 1212, неподтверждённые нормативные записи или нерассмотренные проверки NEEDS_REVIEW.',
  },
  blocked: {
    label: 'Заблокировано',
    tone: 'error',
    surface: 'rose',
    description:
      'Обнаружен критический конфликт конфигурации (незаконное совмещение режимов или пустой справочник ФФД).',
  },
};

const FFD_KIND_LABELS: Record<FfdRegistryKind, string> = {
  sno_1055_1062: 'СНО (теги 1055 / 1062)',
  vat_1199: 'Ставки НДС (тег 1199)',
  payment_subject_1212: 'Предмет расчёта (тег 1212)',
  payment_method_1214: 'Способ расчёта (тег 1214)',
  measure_unit_2108: 'Мера количества (тег 2108)',
};

const SETTLEMENT_LABELS: Record<OperationSettlementState, string> = {
  full_settlement: 'Полный расчёт (1214 = 4)',
  prepayment_full: 'Предоплата 100% (1214 = 1)',
  prepayment_partial: 'Частичная предоплата (1214 = 2)',
  advance: 'Аванс (1214 = 3)',
  partial_settlement_and_credit: 'Частичный расчёт и кредит (1214 = 5)',
  credit_transfer: 'Передача в кредит (1214 = 6)',
  credit_repayment: 'Оплата кредита (1214 = 7)',
};

function checklistTone(status: string): 'ok' | 'warn' | 'error' | 'neutral' {
  if (status === 'ok') return 'ok';
  if (status === 'warning' || status === 'missing') return 'warn';
  if (status === 'blocked' || status === 'expired') return 'error';
  return 'neutral';
}

export function TaxesPage() {
  const { hasPermission } = useAuth();
  const canConfigure = hasPermission('tax.configure');

  const [tab, setTab] = useState<TaxTabId>('overview');
  const [drawerMode, setDrawerMode] = useState<TaxDrawerMode>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const [overview, setOverview] = useState<TaxOverviewResponse | null>(null);
  const [regimes, setRegimes] = useState<TaxRegimeDto[]>([]);
  const [regimeVersions, setRegimeVersions] = useState<TaxRegimeVersionDto[]>([]);
  const [vatProfiles, setVatProfiles] = useState<TaxVatProfileDto[]>([]);
  const [assignments, setAssignments] = useState<TaxRegimeAssignmentDto[]>([]);
  const [activities, setActivities] = useState<TaxActivityTypeDto[]>([]);
  const [patents, setPatents] = useState<TaxPatentDto[]>([]);
  const [productAttrs, setProductAttrs] = useState<ProductTaxAttributeDto[]>([]);
  const [ffdEntries, setFfdEntries] = useState<FfdReferenceEntryDto[]>([]);
  const [validationLogs, setValidationLogs] = useState<PreFiscalValidationLogDto[]>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; name: string; code: string | null }>>([]);
  const [categories, setCategories] = useState<Array<{ id: string; name: string; code: string | null }>>([]);

  const [ffdFilterKind, setFfdFilterKind] = useState<FfdRegistryKind | 'all'>('all');

  // Pre-Fiscal Gate Simulator state
  const [simOpDate, setSimOpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [simSettlementState, setSimSettlementState] =
    useState<OperationSettlementState>('full_settlement');
  const [simCategoryId, setSimCategoryId] = useState('');
  const [simLineName, setSimLineName] = useState('Контрольная позиция проверки');
  const [simQty, setSimQty] = useState('1');
  const [simPrice, setSimPrice] = useState('1500.00');
  const [simIncludeKkt, setSimIncludeKkt] = useState(false);
  const [simKktMask1062, setSimKktMask1062] = useState('2');
  const [simKktFfdVersion, setSimKktFfdVersion] = useState<'1.05' | '1.1' | '1.2'>('1.2');
  const [simRunning, setSimRunning] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<PreFiscalValidationResultDto | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const [
        ov,
        regRes,
        verRes,
        vatRes,
        assignRes,
        actRes,
        patRes,
        attrRes,
        ffdRes,
        logRes,
        lookups,
      ] = await Promise.all([
        apiClient.getTaxOverview(),
        apiClient.listTaxRegimes(),
        apiClient.listTaxRegimeVersions(),
        apiClient.listTaxVatProfiles(),
        apiClient.listTaxRegimeAssignments(),
        apiClient.listTaxActivityTypes(),
        apiClient.listTaxPatents(),
        apiClient.listProductTaxAttributes(),
        apiClient.listFfdReferenceRegistry(),
        apiClient.listPreFiscalValidationLogs({ limit: 50 }),
        apiClient.getTaxLookups(),
      ]);

      setOverview(ov);
      setRegimes(regRes.items);
      setRegimeVersions(verRes.items);
      setVatProfiles(vatRes.items);
      setAssignments(assignRes.items);
      setActivities(actRes.items);
      setPatents(patRes.items);
      setProductAttrs(attrRes.items);
      setFfdEntries(ffdRes.items);
      setValidationLogs(logRes.items);
      setWarehouses(lookups.warehouses);
      setCategories(lookups.categories);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Не удалось загрузить налоговую конфигурацию. Проверьте, применена ли миграция 0015.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCloseAssignment = async (id: string) => {
    try {
      const today = new Date().toISOString().slice(0, 10);
      await apiClient.closeTaxRegimeAssignment(id, today);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка закрытия назначения режима');
    }
  };

  const handleMarkPatentExpired = async (id: string) => {
    try {
      await apiClient.updateTaxPatentStatus(id, { status: 'expired' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка обновления статуса патента');
    }
  };

  const handleRunSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    setSimRunning(true);
    setSimError(null);
    try {
      const toScaled = (raw: string, scale: number): bigint => {
        const clean = raw.trim().replace(',', '.');
        if (!/^\d+(\.\d+)?$/.test(clean)) return 0n;
        const [i = '0', f = ''] = clean.split('.');
        return BigInt(i) * 10n ** BigInt(scale) + BigInt(f.slice(0, scale).padEnd(scale, '0'));
      };
      const qtyMilli = toScaled(simQty, 3) || 1000n;
      const priceKop = toScaled(simPrice, 2);
      const totalKop = (qtyMilli * priceKop + 500n) / 1000n;
      const totalStr = `${(totalKop / 100n).toString()}.${(totalKop % 100n).toString().padStart(2, '0')}`;
      const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const result = await apiClient.runPreFiscalValidation({
        documentType: 'simulation',
        operationTimestamp: `${simOpDate}T12:00:00Z`,
        storeTimezone: browserTz,
        settlementState: simSettlementState,
        counterpartyType: 'individual',
        requiresElectronicReceipt: false,
        hasUnresolvedUnknownOutcome: false,
        lines: [
          {
            lineId: 'sim-line-1',
            categoryId: simCategoryId || null,
            name: simLineName.trim() || 'Позиция проверки',
            quantity: simQty,
            unitPrice: simPrice,
            lineTotal: totalStr,
          },
        ],
        payments: {
          cashAmount: '0.00',
          electronicAmount: totalStr,
          prepaymentOffsetAmount: '0.00',
          creditAmount: '0.00',
          otherConsiderationAmount: '0.00',
        },
        kktContext: simIncludeKkt
          ? {
              ffdVersion: simKktFfdVersion,
              registeredSnoMask1062: Number(simKktMask1062) || 0,
              supportsVat22: true,
              supportsAusnBits67: false,
              supportsMarking1212_30_33: simKktFfdVersion === '1.2',
              status: 'active',
              isVerified: true,
            }
          : null,
      });
      setSimResult(result);
      await loadAll();
    } catch (err) {
      setSimError(err instanceof Error ? err.message : 'Ошибка выполнения Pre-Fiscal Validation Gate');
    } finally {
      setSimRunning(false);
    }
  };

  if (forbidden) {
    return (
      <div className="space-y-4">
        <PageHeader
          title="Налоги и ККТ"
          description="Налоговый профиль ИП, нормативные справочники ФФД и Pre-Fiscal Validation Gate"
        />
        <SurfaceCard tone="rose">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-[var(--status-error)] shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
            <div className="space-y-1">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Доступ запрещён (403 Forbidden)
              </p>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Для просмотра раздела требуется право <span className="font-mono">tax.read</span>.
                Обратитесь к владельцу или администратору системы.
              </p>
            </div>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  const healthMeta = overview ? HEALTH_META[overview.healthState] : null;
  const filteredFfd =
    ffdFilterKind === 'all'
      ? ffdEntries
      : ffdEntries.filter((f) => f.registryKind === ffdFilterKind);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Налоги и ККТ"
        meta={overview ? `Stage 4B.0 / 4D.1 · на ${overview.asOfDate} (${overview.storeTimezone})` : 'Stage 4B.0 / 4D.1'}
        description="Конфигурация налоговых режимов ИП РФ, нормативный справочник ФФД, Pre-Fiscal Validation Gate, регистры КУДиР/КУД, сверки и журнал НПД."
        action={
          <div className="flex items-center gap-2">
            {!canConfigure && (
              <StatusText tone="neutral">Только просмотр (нет tax.configure)</StatusText>
            )}
            <Button variant="secondary" size="sm" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={ICON_STROKE}
              />
              Обновить
            </Button>
          </div>
        }
      />

      {error && (
        <SurfaceCard tone="rose" padding="sm">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[13px] font-medium text-[var(--status-error)]">
                Ошибка загрузки налогового контура
              </p>
              <p className="text-[12.5px] text-[var(--text-secondary)]">{error}</p>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                Если подключена БД без миграции 0015 (taxpayer_profiles и др.), примените миграцию{' '}
                <span className="font-mono">0015_stage4b0_tax_config_ffd_prefiscal.sql</span> и
                повторите попытку.
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void loadAll()}>
              Повторить
            </Button>
          </div>
        </SurfaceCard>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs options={TAX_TABS} value={tab} onChange={setTab} />
        {healthMeta && <StatusText tone={healthMeta.tone}>Статус: {healthMeta.label}</StatusText>}
      </div>

      {loading && !overview ? (
        <SurfaceCard>
          <p className="text-[13px] text-[var(--text-secondary)]">
            Загрузка налогового профиля, нормативных справочников ФФД и журнала проверок...
          </p>
        </SurfaceCard>
      ) : null}

      {/* =====================================================================
       * TAB 1: OVERVIEW
       * ===================================================================== */}
      {tab === 'overview' && overview && healthMeta && (
        <div className="space-y-5">
          <SurfaceCard tone={healthMeta.surface}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                {overview.healthState === 'configured' ? (
                  <ShieldCheck className="w-5 h-5 text-[var(--status-ok)] shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
                ) : (
                  <ShieldAlert
                    className={`w-5 h-5 shrink-0 mt-0.5 ${
                      overview.healthState === 'blocked' || overview.healthState === 'expired'
                        ? 'text-[var(--status-error)]'
                        : 'text-[var(--status-warn)]'
                    }`}
                    strokeWidth={ICON_STROKE}
                  />
                )}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                      Состояние налоговой конфигурации: {healthMeta.label}
                    </h2>
                    <StatusText tone={healthMeta.tone}>{overview.healthState}</StatusText>
                  </div>
                  <p className="text-[13px] text-[var(--text-secondary)]">
                    {healthMeta.description}
                  </p>
                </div>
              </div>
              {canConfigure && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setDrawerMode({ kind: 'profile' })}
                >
                  {overview.profile ? 'Редактировать профиль ИП' : 'Заполнить профиль ИП'}
                </Button>
              )}
            </div>
          </SurfaceCard>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <SurfaceCard padding="sm">
              <p className="text-[12px] text-[var(--text-muted)]">Активные режимы</p>
              <p className="text-[20px] font-semibold text-[var(--text-primary)] tabular-nums mt-1">
                {overview.activeRegimes.length}
              </p>
              <p className="text-[11.5px] text-[var(--text-secondary)] mt-0.5 truncate">
                {overview.activeRegimes.length > 0
                  ? overview.activeRegimes.map((r) => r.regimeName).join(' + ')
                  : 'Не назначены'}
              </p>
            </SurfaceCard>
            <SurfaceCard padding="sm">
              <p className="text-[12px] text-[var(--text-muted)]">Атрибуты 1212 (подтв.)</p>
              <p className="text-[20px] font-semibold text-[var(--text-primary)] tabular-nums mt-1">
                {overview.counts.productAttributesConfirmed}
              </p>
              <p className="text-[11.5px] text-[var(--text-secondary)] mt-0.5">
                Без классификации: {overview.counts.productAttributesUnclassifiedOrReview}
              </p>
            </SurfaceCard>
            <SurfaceCard padding="sm">
              <p className="text-[12px] text-[var(--text-muted)]">Справочник ФФД</p>
              <p className="text-[20px] font-semibold text-[var(--text-primary)] tabular-nums mt-1">
                {overview.counts.ffdReferenceEntries}
              </p>
              <p className="text-[11.5px] text-[var(--text-secondary)] mt-0.5">
                Версий режимов: {overview.counts.regimeVersions}
              </p>
            </SurfaceCard>
            <SurfaceCard padding="sm">
              <p className="text-[12px] text-[var(--text-muted)]">Проверки Pre-Fiscal</p>
              <p className="text-[20px] font-semibold text-[var(--text-primary)] tabular-nums mt-1">
                {overview.counts.validationLogsTotal}
              </p>
              <p className="text-[11.5px] text-[var(--text-secondary)] mt-0.5">
                BLOCKED: {overview.counts.validationLogsBlocked} · REVIEW:{' '}
                {overview.counts.validationLogsNeedsReview}
              </p>
            </SurfaceCard>
          </div>

          <SurfaceCard>
            <SectionTitle
              title="Чек-лист готовности к Stage 4B (ККТ / POS-1)"
              meta="Fail-closed контроль"
            />
            <ListContainer className="mt-2">
              {overview.checklist.map((item) => (
                <KeyValueRow
                  key={item.code}
                  label={item.label}
                  value={item.detail}
                  action={<StatusText tone={checklistTone(item.status)}>{item.status}</StatusText>}
                />
              ))}
            </ListContainer>
          </SurfaceCard>

          <SurfaceCard variant="subtle" padding="sm">
            <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
              <strong>Нормативное разграничение порогов (РФ):</strong> пороги освобождения от НДС
              при УСН (ст. 145 НК РФ, ред. ФЗ № 228-ФЗ от 04.07.2026 — 20 млн ₽ в 2026–2027, 15 млн ₽
              в 2028, 10 млн ₽ с 2029) и пороги утраты права на ПСН (подп. 1 п. 6 ст. 346.45 НК РФ,
              ред. ФЗ № 425-ФЗ — 20 млн ₽ в 2026, 15 млн ₽ в 2027, 10 млн ₽ с 2028) оцениваются
              независимо. Регистрация ККТ и фискальные чеки вынесены в раздел «Касса» (Stage 4B);
              налоговые регистры КУДиР/КУД, сверки и журнал НПД — модуль Stage 4D.1.
            </p>
          </SurfaceCard>
        </div>
      )}

      {/* =====================================================================
       * TAB 2: REGIMES & VAT
       * ===================================================================== */}
      {tab === 'regimes' && (
        <div className="space-y-5">
          <SurfaceCard>
            <SectionTitle
              title="Профиль налогоплательщика (ИП)"
              meta={overview?.profile ? `Версия v${overview.profile.version}` : 'Не заполнен'}
              action={
                canConfigure && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setDrawerMode({ kind: 'profile' })}
                  >
                    {overview?.profile ? 'Изменить профиль' : 'Создать профиль ИП'}
                  </Button>
                )
              }
            />
            {overview?.profile ? (
              <ListContainer className="mt-2">
                <KeyValueRow label="Наименование" value={overview.profile.displayName} />
                <KeyValueRow label="Форма" value="Индивидуальный предприниматель (ИП)" />
                <KeyValueRow
                  label="Регион / МО"
                  value={`${overview.profile.regionCode ?? 'Не указан'} / ${overview.profile.municipalityCode ?? '—'}`}
                />
                <KeyValueRow
                  label="ИНН (маска)"
                  value={overview.profile.innMaskedOrEncrypted ?? 'Не указан'}
                />
                <KeyValueRow
                  label="Дата начала учёта"
                  value={overview.profile.taxAccountingStartDate ?? 'Не указана'}
                />
              </ListContainer>
            ) : (
              <p className="text-[13px] text-[var(--text-muted)] mt-2">
                Профиль ИП не заполнен (фиктивные профили не создаются). Заполните профиль, чтобы
                назначить налоговые режимы.
              </p>
            )}
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle
              title="Назначения налоговых режимов"
              meta={`${assignments.length} записей`}
              action={
                canConfigure && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!overview?.profile}
                    onClick={() => setDrawerMode({ kind: 'assignment' })}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Назначить режим
                  </Button>
                )
              }
            />
            <div className="mt-3">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Режим</TableHeadCell>
                    <TableHeadCell>Область (вид / склад / патент)</TableHeadCell>
                    <TableHeadCell>Период</TableHeadCell>
                    <TableHeadCell align="right">Приоритет</TableHeadCell>
                    <TableHeadCell>Статус</TableHeadCell>
                    {canConfigure && <TableHeadCell align="right">Действия</TableHeadCell>}
                  </>
                }
              >
                {assignments.length === 0 ? (
                  <TableEmptyRow colSpan={canConfigure ? 6 : 5}>
                    Назначения налоговых режимов отсутствуют.
                  </TableEmptyRow>
                ) : (
                  assignments.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell emphasis>
                        {a.taxRegimeName}{' '}
                        {a.isPrimary && <StatusText tone="info">основной</StatusText>}
                      </TableCell>
                      <TableCell tone="secondary">
                        {[
                          a.activityTypeName,
                          a.warehouseName,
                          a.patentNumber ? `Патент №${a.patentNumber}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Весь ИП'}
                      </TableCell>
                      <TableCell tabular>
                        {a.effectiveFrom} — {a.effectiveTo ?? '∞'}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {a.priority}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={a.effectiveTo ? 'neutral' : 'ok'}>
                          {a.effectiveTo ? 'Закрыто' : 'Активно'}
                        </StatusText>
                      </TableCell>
                      {canConfigure && (
                        <TableCell align="right">
                          {!a.effectiveTo && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleCloseAssignment(a.id)}
                            >
                              Закрыть сегодня
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle
              title="Профили НДС (непересекающиеся периоды)"
              meta={`${vatProfiles.length} записей`}
              action={
                canConfigure && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!overview?.profile}
                    onClick={() => setDrawerMode({ kind: 'vat_profile' })}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Добавить профиль НДС
                  </Button>
                )
              }
            />
            <div className="mt-3">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Режим НДС</TableHeadCell>
                    <TableHeadCell align="right">Ставка %</TableHeadCell>
                    <TableHeadCell align="right">Тег 1199</TableHeadCell>
                    <TableHeadCell>Вычет вход. НДС</TableHeadCell>
                    <TableHeadCell>Период</TableHeadCell>
                    <TableHeadCell>Основание</TableHeadCell>
                  </>
                }
              >
                {vatProfiles.length === 0 ? (
                  <TableEmptyRow colSpan={6}>Профили НДС ещё не созданы.</TableEmptyRow>
                ) : (
                  vatProfiles.map((v) => (
                    <TableRow key={v.id}>
                      <TableCell emphasis>{v.vatMode}</TableCell>
                      <TableCell align="right" tabular>
                        {v.defaultVatRatePct ?? 'Без НДС'}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {v.defaultFfdTag1199}
                      </TableCell>
                      <TableCell>{v.allowsInputVatDeduction ? 'Да' : 'Нет'}</TableCell>
                      <TableCell tabular>
                        {v.effectiveFrom} — {v.effectiveTo ?? '∞'}
                      </TableCell>
                      <TableCell tone="secondary">{v.legalBasis ?? '—'}</TableCell>
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle
              title="Нормативные версии налоговых режимов"
              meta={`${regimeVersions.length} версий (append-only)`}
              action={
                canConfigure && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setDrawerMode({ kind: 'regime_version' })}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Добавить версию
                  </Button>
                )
              }
            />
            <div className="mt-3">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Режим</TableHeadCell>
                    <TableHeadCell>Регион</TableHeadCell>
                    <TableHeadCell>Период</TableHeadCell>
                    <TableHeadCell align="right">Ставка</TableHeadCell>
                    <TableHeadCell>Правовое основание</TableHeadCell>
                    <TableHeadCell>Статус</TableHeadCell>
                  </>
                }
              >
                {regimeVersions.length === 0 ? (
                  <TableEmptyRow colSpan={6}>Нормативные версии отсутствуют.</TableEmptyRow>
                ) : (
                  regimeVersions.map((v) => (
                    <TableRow key={v.id}>
                      <TableCell emphasis>
                        {v.taxRegimeName} (v{v.versionNumber})
                      </TableCell>
                      <TableCell tone="secondary">{v.regionCode ?? 'РФ (фед.)'}</TableCell>
                      <TableCell tabular>
                        {v.effectiveFrom} — {v.effectiveTo ?? '∞'}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {v.baseRatePct ? `${v.baseRatePct}%` : '—'}
                      </TableCell>
                      <TableCell tone="secondary" className="max-w-[320px] truncate">
                        {v.legalBasis}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={v.verificationStatus === 'verified' ? 'ok' : 'warn'}>
                          {v.verificationStatus}
                        </StatusText>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* =====================================================================
       * TAB 3: ACTIVITIES & PATENTS
       * ===================================================================== */}
      {tab === 'activities' && (
        <div className="space-y-5">
          <SurfaceCard>
            <SectionTitle
              title="Виды деятельности ИП"
              meta={`${activities.length} записей`}
              action={
                canConfigure && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!overview?.profile}
                    onClick={() => setDrawerMode({ kind: 'activity' })}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Добавить вид деятельности
                  </Button>
                )
              }
            />
            <div className="mt-3">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Код</TableHeadCell>
                    <TableHeadCell>Название</TableHeadCell>
                    <TableHeadCell>ОКВЭД</TableHeadCell>
                    <TableHeadCell>Перепродажа (НПД)</TableHeadCell>
                    <TableHeadCell>ПСН допустим</TableHeadCell>
                  </>
                }
              >
                {activities.length === 0 ? (
                  <TableEmptyRow colSpan={5}>Виды деятельности ещё не заведены.</TableEmptyRow>
                ) : (
                  activities.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell emphasis>{a.code}</TableCell>
                      <TableCell>{a.name}</TableCell>
                      <TableCell tone="secondary">{a.okvedCode ?? '—'}</TableCell>
                      <TableCell>
                        <StatusText tone={a.isResaleTrade ? 'warn' : 'ok'}>
                          {a.isResaleTrade ? 'Перепродажа (НПД запрещён)' : 'Не перепродажа'}
                        </StatusText>
                      </TableCell>
                      <TableCell>
                        <StatusText tone={a.isPsnEligible ? 'ok' : 'neutral'}>
                          {a.isPsnEligible ? 'Да' : 'Нет'}
                        </StatusText>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle
              title="Патенты (ПСН)"
              meta={`${patents.length} записей`}
              action={
                canConfigure && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!overview?.profile || activities.length === 0}
                    onClick={() => setDrawerMode({ kind: 'patent' })}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    Добавить патент
                  </Button>
                )
              }
            />
            <div className="mt-3">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Номер патента</TableHeadCell>
                    <TableHeadCell>Деятельность / склад</TableHeadCell>
                    <TableHeadCell>Регион / МО</TableHeadCell>
                    <TableHeadCell>Срок действия</TableHeadCell>
                    <TableHeadCell align="right">Стоимость</TableHeadCell>
                    <TableHeadCell>Статус</TableHeadCell>
                    {canConfigure && <TableHeadCell align="right">Действия</TableHeadCell>}
                  </>
                }
              >
                {patents.length === 0 ? (
                  <TableEmptyRow colSpan={canConfigure ? 7 : 6}>
                    Патенты не зарегистрированы.
                  </TableEmptyRow>
                ) : (
                  patents.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell emphasis>{p.patentNumber}</TableCell>
                      <TableCell tone="secondary">
                        {[p.activityTypeName, p.warehouseName].filter(Boolean).join(' · ') || '—'}
                      </TableCell>
                      <TableCell>
                        {p.regionCode}
                        {p.municipalityCode ? ` / ${p.municipalityCode}` : ''}
                      </TableCell>
                      <TableCell tabular>
                        {p.validFrom} — {p.validTo}
                      </TableCell>
                      <TableCell align="right" tabular>
                        {p.patentCost} ₽
                      </TableCell>
                      <TableCell>
                        <StatusText
                          tone={
                            p.status === 'active'
                              ? 'ok'
                              : p.status === 'lost_right' || p.status === 'expired'
                                ? 'error'
                                : 'neutral'
                          }
                        >
                          {p.status}
                        </StatusText>
                      </TableCell>
                      {canConfigure && (
                        <TableCell align="right">
                          {p.status === 'active' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleMarkPatentExpired(p.id)}
                            >
                              Пометить истёкшим
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* =====================================================================
       * TAB 4: PRODUCT TAX ATTRIBUTES (TAG 1212)
       * ===================================================================== */}
      {tab === 'products' && (
        <SurfaceCard>
          <SectionTitle
            title="Налоговые атрибуты товаров и категорий (тег 1212, 2108, ПСН)"
            meta={`${productAttrs.length} записей`}
            action={
              canConfigure && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setDrawerMode({ kind: 'product_attribute' })}
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Добавить атрибут
                </Button>
              )
            }
          />
          <p className="text-[12px] text-[var(--text-muted)] mt-1">
            Товарный атрибут перекрывает категорийный. По умолчанию тег 1212 = NULL (DEFAULT 1
            запрещён). Тег 1214 на товарах не хранится и вычисляется только из состояния операции.
          </p>
          <div className="mt-3">
            <DataTable
              headers={
                <>
                  <TableHeadCell>Товар / категория</TableHeadCell>
                  <TableHeadCell align="right">Тег 1212</TableHeadCell>
                  <TableHeadCell>Классификация</TableHeadCell>
                  <TableHeadCell>Акциз / маркировка</TableHeadCell>
                  <TableHeadCell>Запрет ПСН</TableHeadCell>
                  <TableHeadCell align="right">Тег 2108</TableHeadCell>
                  <TableHeadCell>Период</TableHeadCell>
                </>
              }
            >
              {productAttrs.length === 0 ? (
                <TableEmptyRow colSpan={7}>
                  Налоговые атрибуты товаров и категорий ещё не настроены. Все чеки будут
                  блокироваться проверкой №11 (BR-109).
                </TableEmptyRow>
              ) : (
                productAttrs.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell emphasis>
                      {a.productId
                        ? `Товар: ${a.productName ?? a.productId}`
                        : `Категория: ${a.categoryName ?? a.categoryId}`}
                    </TableCell>
                    <TableCell align="right" tabular>
                      {a.ffdPaymentSubject1212 ?? 'NULL'}
                    </TableCell>
                    <TableCell>
                      <StatusText
                        tone={
                          a.classificationStatus === 'confirmed'
                            ? 'ok'
                            : a.classificationStatus === 'needs_review'
                              ? 'warn'
                              : 'error'
                        }
                      >
                        {a.classificationStatus}
                      </StatusText>
                    </TableCell>
                    <TableCell tone="secondary">
                      {[
                        a.isExcisable ? 'Подакцизный' : null,
                        a.markingCategory ? `Марк.: ${a.markingCategory}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Нет'}
                    </TableCell>
                    <TableCell>
                      {a.psnRestrictedCategory ? (
                        <StatusText tone="error">{a.psnRestrictedCategory}</StatusText>
                      ) : (
                        'Нет'
                      )}
                    </TableCell>
                    <TableCell align="right" tabular>
                      {a.measureUnitFfd2108 ?? '—'}
                    </TableCell>
                    <TableCell tabular>
                      {a.effectiveFrom} — {a.effectiveTo ?? '∞'}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </DataTable>
          </div>
        </SurfaceCard>
      )}

      {/* =====================================================================
       * TAB 5: FFD REFERENCE REGISTRY
       * ===================================================================== */}
      {tab === 'ffd' && (
        <SurfaceCard>
          <SectionTitle
            title="Нормативный справочник ФФД (ffd_reference_registry)"
            meta={`${filteredFfd.length} из ${ffdEntries.length} записей`}
            action={
              <FieldSelect
                size="sm"
                value={ffdFilterKind}
                onChange={(e) => setFfdFilterKind(e.target.value as FfdRegistryKind | 'all')}
                aria-label="Фильтр справочника ФФД"
              >
                <option value="all">Все теги ФФД</option>
                {FFD_REGISTRY_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {FFD_KIND_LABELS[k]}
                  </option>
                ))}
              </FieldSelect>
            }
          />
          <p className="text-[12px] text-[var(--text-muted)] mt-1">
            Номер бита и битовая маска (2^bit) для тегов 1055/1062 разделены строго. АУСН (биты
            6/7, маски 64/128) вступает в силу с 01.03.2027 (Приказ ФНС ЕД-1-20/658@).
          </p>
          <div className="mt-3">
            <DataTable
              headers={
                <>
                  <TableHeadCell align="right">Тег</TableHeadCell>
                  <TableHeadCell>Код</TableHeadCell>
                  <TableHeadCell align="right">Бит / Маска</TableHeadCell>
                  <TableHeadCell>Наименование</TableHeadCell>
                  <TableHeadCell>Версии ФФД</TableHeadCell>
                  <TableHeadCell>Период действия</TableHeadCell>
                  <TableHeadCell>Приказ ФНС</TableHeadCell>
                </>
              }
            >
              {filteredFfd.length === 0 ? (
                <TableEmptyRow colSpan={7}>Записи справочника ФФД не найдены.</TableEmptyRow>
              ) : (
                filteredFfd.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell align="right" tabular emphasis>
                      {f.tagNumber}
                    </TableCell>
                    <TableCell tabular>{f.code}</TableCell>
                    <TableCell align="right" tabular>
                      {f.bitIndex !== null && f.bitmaskValue !== null
                        ? `бит ${f.bitIndex} → ${f.bitmaskValue}`
                        : '—'}
                    </TableCell>
                    <TableCell>
                      {f.label}{' '}
                      {f.isRepealed && <StatusText tone="error">утратил силу</StatusText>}
                    </TableCell>
                    <TableCell tone="secondary">{f.ffdVersions.join(', ')}</TableCell>
                    <TableCell tabular>
                      {f.effectiveFrom} — {f.effectiveTo ?? '∞'}
                    </TableCell>
                    <TableCell tone="muted" className="max-w-[260px] truncate">
                      {f.legalOrderRef}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </DataTable>
          </div>
        </SurfaceCard>
      )}

      {/* =====================================================================
       * TAB 6: PRE-FISCAL VALIDATION GATE & APPEND-ONLY LOGS
       * ===================================================================== */}
      {tab === 'prefiscal' && (
        <div className="space-y-5">
          <SurfaceCard>
            <SectionTitle
              title="Серверная проверка Pre-Fiscal Validation Gate (15 проверок)"
              meta="POST /api/taxes/pre-fiscal-validate"
            />
            <p className="text-[12px] text-[var(--text-muted)] mt-1">
              Выполняет полный каскад TaxRuleResolver и все 15 проверок BR-109 на сервере с записью
              результата в append-only журнал. Без подтверждённого KKT context статус PASS никогда
              не выдаётся.
            </p>
            <form onSubmit={handleRunSimulation} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <FieldInput
                  label="Дата операции *"
                  type="date"
                  value={simOpDate}
                  onChange={(e) => setSimOpDate(e.target.value)}
                  required
                />
                <FieldSelect
                  label="Состояние расчёта (для тега 1214) *"
                  value={simSettlementState}
                  onChange={(e) =>
                    setSimSettlementState(e.target.value as OperationSettlementState)
                  }
                >
                  {OPERATION_SETTLEMENT_STATES.map((s) => (
                    <option key={s} value={s}>
                      {SETTLEMENT_LABELS[s]}
                    </option>
                  ))}
                </FieldSelect>
                <FieldSelect
                  label="Категория (для 1212)"
                  value={simCategoryId}
                  onChange={(e) => setSimCategoryId(e.target.value)}
                >
                  <option value="">Без категории</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </FieldSelect>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <FieldInput
                  label="Наименование строки"
                  value={simLineName}
                  onChange={(e) => setSimLineName(e.target.value)}
                />
                <FieldInput
                  label="Количество"
                  value={simQty}
                  onChange={(e) => setSimQty(e.target.value)}
                />
                <FieldInput
                  label="Цена за единицу (₽)"
                  value={simPrice}
                  onChange={(e) => setSimPrice(e.target.value)}
                />
              </div>

              <div className="rounded-[var(--radius-sm)] border border-[var(--border-hairline)] p-3 bg-[var(--bg-subtle)]/50 space-y-2.5">
                <label className="flex items-center gap-2 text-[13px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={simIncludeKkt}
                    onChange={(e) => setSimIncludeKkt(e.target.checked)}
                  />
                  Передать тестовый KKT context (в Stage 4B поступает из таблицы kkt_registrations)
                </label>
                {simIncludeKkt && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FieldSelect
                      label="Версия ФФД ККТ"
                      value={simKktFfdVersion}
                      onChange={(e) =>
                        setSimKktFfdVersion(e.target.value as '1.05' | '1.1' | '1.2')
                      }
                    >
                      <option value="1.2">1.2</option>
                      <option value="1.1">1.1</option>
                      <option value="1.05">1.05</option>
                    </FieldSelect>
                    <FieldInput
                      label="Зарегистрированная маска СНО ККТ (тег 1062)"
                      type="number"
                      min={0}
                      max={255}
                      value={simKktMask1062}
                      onChange={(e) => setSimKktMask1062(e.target.value)}
                      hint="Напр. 2 (УСН Доходы), 32 (ПСН), 34 (УСН Доходы + ПСН)"
                    />
                  </div>
                )}
              </div>

              {simError && (
                <p className="text-[12.5px] text-[var(--status-error)]">{simError}</p>
              )}

              <div className="flex items-center justify-between gap-3">
                <Button variant="primary" type="submit" disabled={simRunning}>
                  <Play className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  {simRunning ? 'Выполнение 15 проверок...' : 'Запустить Pre-Fiscal Validation Gate'}
                </Button>
                {simResult && (
                  <div className="flex items-center gap-2">
                    <StatusText
                      tone={
                        simResult.decision === 'PASS'
                          ? 'ok'
                          : simResult.decision === 'NEEDS_REVIEW'
                            ? 'warn'
                            : 'error'
                      }
                    >
                      Последний результат: {simResult.decision}
                    </StatusText>
                    <span className="text-[12px] text-[var(--text-muted)]">
                      Блокировок: {simResult.blockingCodes.length}
                    </span>
                  </div>
                )}
              </div>
            </form>

            {simResult && (
              <div className="mt-4 pt-4 border-t border-[var(--divider)] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-medium text-[var(--text-primary)]">
                    Результат прогона ({simResult.checks.length} проверок · маршрут:{' '}
                    {simResult.route})
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)]">
                    Допуск к FiscalAdapter:{' '}
                    {simResult.canProceedToFiscalAdapter ? 'РАЗРЕШЁН' : 'ЗАБЛОКИРОВАН'}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {simResult.checks.map((c) => (
                    <div
                      key={c.checkNumber}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-hairline)] p-2.5 bg-[var(--bg-surface)] flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-[var(--text-primary)]">
                          {c.checkNumber}. {c.title}
                        </p>
                        <p className="text-[11.5px] text-[var(--text-secondary)] mt-0.5">
                          {c.message}
                        </p>
                      </div>
                      <span className="shrink-0">
                        {c.status === 'PASS' ? (
                          <CheckCircle2 className="w-4 h-4 text-[var(--status-ok)]" strokeWidth={ICON_STROKE} />
                        ) : (
                          <AlertTriangle
                            className={`w-4 h-4 ${
                              c.status === 'NEEDS_REVIEW'
                                ? 'text-[var(--status-warn)]'
                                : 'text-[var(--status-error)]'
                            }`}
                            strokeWidth={ICON_STROKE}
                          />
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </SurfaceCard>

          <SurfaceCard>
            <SectionTitle
              title="Журнал Pre-Fiscal Validation (append-only)"
              meta={`${validationLogs.length} записей`}
            />
            <div className="mt-3">
              <DataTable
                headers={
                  <>
                    <TableHeadCell>Дата / время</TableHeadCell>
                    <TableHeadCell>Тип</TableHeadCell>
                    <TableHeadCell>Решение</TableHeadCell>
                    <TableHeadCell>Блокировки / предупреждения</TableHeadCell>
                    <TableHeadCell>Инициатор</TableHeadCell>
                    <TableHeadCell align="right">Протокол</TableHeadCell>
                  </>
                }
              >
                {validationLogs.length === 0 ? (
                  <TableEmptyRow colSpan={6}>
                    Журнал Pre-Fiscal Validation пуст. Запустите проверку выше.
                  </TableEmptyRow>
                ) : (
                  validationLogs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell tabular>
                        {new Date(log.createdAt).toLocaleString('ru-RU')}
                      </TableCell>
                      <TableCell>{log.documentType}</TableCell>
                      <TableCell>
                        <StatusText
                          tone={
                            log.decision === 'PASS'
                              ? 'ok'
                              : log.decision === 'NEEDS_REVIEW'
                                ? 'warn'
                                : 'error'
                          }
                        >
                          {log.decision}
                        </StatusText>
                        {log.overriddenByUserId && (
                          <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">
                            (подтв.)
                          </span>
                        )}
                      </TableCell>
                      <TableCell tone="secondary" className="max-w-[280px] truncate">
                        {log.blockingCodes.length > 0
                          ? log.blockingCodes.join(', ')
                          : log.warningCodes.length > 0
                            ? log.warningCodes.join(', ')
                            : 'Нет замечаний'}
                      </TableCell>
                      <TableCell tone="secondary">
                        {log.actorName ?? log.initiatorType}
                      </TableCell>
                      <TableCell align="right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDrawerMode({ kind: 'validation_log', log })}
                        >
                          <Eye className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          15 проверок
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </DataTable>
            </div>
          </SurfaceCard>
        </div>
      )}

      {tab === 'registers' && <TaxRegistersPanel />}
      {tab === 'reconciliations' && <TaxReconciliationsPanel />}
      {tab === 'npd' && <TaxNpdJournalPanel />}

      <TaxSlideOverDrawer
        mode={drawerMode}
        onClose={() => setDrawerMode(null)}
        onSaved={loadAll}
        canConfigure={canConfigure}
        profile={overview?.profile ?? null}
        regimes={regimes}
        regimeVersions={regimeVersions}
        activities={activities}
        patents={patents}
        warehouses={warehouses}
        categories={categories}
      />
    </div>
  );
}
