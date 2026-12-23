import React, { useEffect, useState } from 'react';
import { ShieldAlert, ShieldCheck, X } from 'lucide-react';
import {
  PSN_RESTRICTED_CATEGORIES,
  TAX_CLASSIFICATION_STATUSES,
  TAX_PATENT_STATUSES,
  TAX_VAT_MODES,
  VERIFICATION_STATUSES,
  type PreFiscalValidationLogDto,
  type PsnRestrictedCategory,
  type TaxActivityTypeDto,
  type TaxClassificationStatus,
  type TaxPatentDto,
  type TaxPatentStatus,
  type TaxpayerProfileDto,
  type TaxRegimeDto,
  type TaxRegimeVersionDto,
  type TaxVatMode,
  type VerificationStatus,
} from '../../../../shared/index.ts';
import {
  Button,
  Divider,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  StatusText,
  SurfaceCard,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

export type TaxDrawerMode =
  | { kind: 'profile' }
  | { kind: 'assignment' }
  | { kind: 'vat_profile' }
  | { kind: 'regime_version' }
  | { kind: 'activity' }
  | { kind: 'patent' }
  | { kind: 'product_attribute' }
  | { kind: 'validation_log'; log: PreFiscalValidationLogDto }
  | null;

interface TaxSlideOverDrawerProps {
  mode: TaxDrawerMode;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  canConfigure: boolean;
  profile: TaxpayerProfileDto | null;
  regimes: TaxRegimeDto[];
  regimeVersions: TaxRegimeVersionDto[];
  activities: TaxActivityTypeDto[];
  patents: TaxPatentDto[];
  warehouses: Array<{ id: string; name: string; code: string | null }>;
  categories: Array<{ id: string; name: string; code: string | null }>;
}

const VAT_MODE_LABELS: Record<TaxVatMode, string> = {
  exempt: 'Освобождение от НДС (без НДС)',
  special_5: 'УСН специальная ставка 5%',
  special_7: 'УСН специальная ставка 7%',
  general: 'Общая ставка НДС (20% / 22% / 10% / 0%)',
};

const PSN_RESTRICTED_LABELS: Record<PsnRestrictedCategory, string> = {
  shoes: 'Обувь (подлежит маркировке — запрещена на ПСН)',
  natural_fur: 'Изделия из натурального меха (запрещены на ПСН)',
  marked_medicines: 'Маркированные лекарства (запрещены на ПСН)',
  excisable_goods: 'Подакцизные товары (запрещены на ПСН)',
};

const CLASSIFICATION_LABELS: Record<TaxClassificationStatus, string> = {
  unclassified: 'Не классифицирован (unclassified)',
  confirmed: 'Подтверждён (confirmed)',
  needs_review: 'Требует проверки (needs_review)',
};

const PATENT_STATUS_LABELS: Record<TaxPatentStatus, string> = {
  active: 'Действует (active)',
  expired: 'Истёк срок (expired)',
  lost_right: 'Утрачено право (lost_right)',
  cancelled: 'Аннулирован (cancelled)',
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function TaxSlideOverDrawer({
  mode,
  onClose,
  onSaved,
  canConfigure,
  profile,
  regimes,
  regimeVersions,
  activities,
  patents,
  warehouses,
  categories,
}: TaxSlideOverDrawerProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Profile form state
  const [displayName, setDisplayName] = useState('');
  const [innMasked, setInnMasked] = useState('');
  const [regionCode, setRegionCode] = useState('');
  const [municipalityCode, setMunicipalityCode] = useState('');
  const [taxAccountingStartDate, setTaxAccountingStartDate] = useState('');
  const [employeesCount, setEmployeesCount] = useState('');
  const [fixedAssetsValue, setFixedAssetsValue] = useState('');

  // Assignment form state
  const [assignRegimeId, setAssignRegimeId] = useState('');
  const [assignVersionId, setAssignVersionId] = useState('');
  const [assignActivityId, setAssignActivityId] = useState('');
  const [assignWarehouseId, setAssignWarehouseId] = useState('');
  const [assignPatentId, setAssignPatentId] = useState('');
  const [assignIsPrimary, setAssignIsPrimary] = useState(true);
  const [assignPriority, setAssignPriority] = useState('100');
  const [assignFrom, setAssignFrom] = useState(todayIso());
  const [assignTo, setAssignTo] = useState('');

  // VAT profile form state
  const [vatMode, setVatMode] = useState<TaxVatMode>('exempt');
  const [vatRatePct, setVatRatePct] = useState('');
  const [vatTag1199, setVatTag1199] = useState('6');
  const [vatAllowsDeduction, setVatAllowsDeduction] = useState(false);
  const [vatFrom, setVatFrom] = useState(todayIso());
  const [vatTo, setVatTo] = useState('');
  const [vatLegalBasis, setVatLegalBasis] = useState('ст. 145 НК РФ (в ред. ФЗ № 228-ФЗ)');
  const [vatVerification, setVatVerification] = useState<VerificationStatus>('verified');
  const [vatReason, setVatReason] = useState('');

  // Regime version form state
  const [verRegimeId, setVerRegimeId] = useState('');
  const [verRegionCode, setVerRegionCode] = useState('');
  const [verFrom, setVerFrom] = useState(todayIso());
  const [verTo, setVerTo] = useState('');
  const [verBaseRate, setVerBaseRate] = useState('');
  const [verMinTaxRate, setVerMinTaxRate] = useState('');
  const [verLegalBasis, setVerLegalBasis] = useState('');
  const [verSourceRef, setVerSourceRef] = useState('НК РФ / ФЗ РФ');
  const [verStatus, setVerStatus] = useState<VerificationStatus>('verified');
  const [verLimitsJsonText, setVerLimitsJsonText] = useState('{}');

  // Activity form state
  const [actCode, setActCode] = useState('');
  const [actName, setActName] = useState('');
  const [actOkved, setActOkved] = useState('');
  const [actRegion, setActRegion] = useState('');
  const [actMunicipality, setActMunicipality] = useState('');
  const [actIsResale, setActIsResale] = useState(true);
  const [actIsPsnEligible, setActIsPsnEligible] = useState(true);

  // Patent form state
  const [patActivityId, setPatActivityId] = useState('');
  const [patWarehouseId, setPatWarehouseId] = useState('');
  const [patNumber, setPatNumber] = useState('');
  const [patRegion, setPatRegion] = useState('');
  const [patMunicipality, setPatMunicipality] = useState('');
  const [patAddress, setPatAddress] = useState('');
  const [patObjectKind, setPatObjectKind] = useState('Магазин / стационарная торговая сеть');
  const [patValidFrom, setPatValidFrom] = useState(todayIso());
  const [patValidTo, setPatValidTo] = useState('');
  const [patPotentialIncome, setPatPotentialIncome] = useState('0.00');
  const [patCost, setPatCost] = useState('0.00');
  const [patStatus, setPatStatus] = useState<TaxPatentStatus>('active');
  const [patLostRightAt, setPatLostRightAt] = useState('');
  const [patNote, setPatNote] = useState('');

  // Product tax attribute form state (explicit 1212 without DEFAULT 1!)
  const [attrScope, setAttrScope] = useState<'category' | 'product'>('category');
  const [attrCategoryId, setAttrCategoryId] = useState('');
  const [attrProductId, setAttrProductId] = useState('');
  const [attrTag1212, setAttrTag1212] = useState('');
  const [attrClassStatus, setAttrClassStatus] = useState<TaxClassificationStatus>('unclassified');
  const [attrVatOverridePct, setAttrVatOverridePct] = useState('');
  const [attrVatTag1199, setAttrVatTag1199] = useState('');
  const [attrIsExcisable, setAttrIsExcisable] = useState<'null' | 'true' | 'false'>('false');
  const [attrMarkingCategory, setAttrMarkingCategory] = useState('');
  const [attrPsnRestricted, setAttrPsnRestricted] = useState<string>('');
  const [attrUnit2108, setAttrUnit2108] = useState('0');
  const [attrActivityId, setAttrActivityId] = useState('');
  const [attrFrom, setAttrFrom] = useState(todayIso());
  const [attrTo, setAttrTo] = useState('');
  const [attrReason, setAttrReason] = useState('');

  // NEEDS_REVIEW confirmation state
  const [confirmReason, setConfirmReason] = useState('');
  const [confirmSuccessMsg, setConfirmSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setConfirmReason('');
    setConfirmSuccessMsg(null);
    if (!mode) return;

    if (mode.kind === 'profile') {
      setDisplayName(profile?.displayName ?? '');
      setInnMasked(profile?.innMaskedOrEncrypted ?? '');
      setRegionCode(profile?.regionCode ?? '');
      setMunicipalityCode(profile?.municipalityCode ?? '');
      setTaxAccountingStartDate(profile?.taxAccountingStartDate ?? todayIso());
      setEmployeesCount(
        profile?.employeesCountDeclared !== null && profile?.employeesCountDeclared !== undefined
          ? String(profile.employeesCountDeclared)
          : '',
      );
      setFixedAssetsValue(profile?.fixedAssetsValue ?? '');
    } else if (mode.kind === 'assignment') {
      const firstRegime = regimes[0]?.id ?? '';
      setAssignRegimeId(firstRegime);
      const matchingVer = regimeVersions.find((v) => v.taxRegimeId === firstRegime)?.id ?? '';
      setAssignVersionId(matchingVer);
      setAssignActivityId('');
      setAssignWarehouseId('');
      setAssignPatentId('');
      setAssignIsPrimary(true);
      setAssignPriority('100');
      setAssignFrom(todayIso());
      setAssignTo('');
    } else if (mode.kind === 'regime_version') {
      setVerRegimeId(regimes[0]?.id ?? '');
      setVerRegionCode('');
      setVerFrom(todayIso());
      setVerTo('');
      setVerBaseRate('');
      setVerMinTaxRate('');
      setVerLegalBasis('');
      setVerSourceRef('НК РФ / ФЗ РФ');
      setVerStatus('verified');
      setVerLimitsJsonText('{}');
    } else if (mode.kind === 'activity') {
      setActCode('');
      setActName('');
      setActOkved('');
      setActRegion(profile?.regionCode ?? '');
      setActMunicipality(profile?.municipalityCode ?? '');
      setActIsResale(true);
      setActIsPsnEligible(true);
    } else if (mode.kind === 'patent') {
      const psnAct = activities.find((a) => a.isPsnEligible)?.id ?? activities[0]?.id ?? '';
      setPatActivityId(psnAct);
      setPatWarehouseId(warehouses[0]?.id ?? '');
      setPatNumber('');
      setPatRegion(profile?.regionCode ?? '');
      setPatMunicipality(profile?.municipalityCode ?? '');
      setPatAddress('');
      setPatObjectKind('Магазин / стационарная торговая сеть');
      setPatValidFrom(todayIso());
      setPatValidTo(`${new Date().getFullYear()}-12-31`);
      setPatPotentialIncome('0.00');
      setPatCost('0.00');
      setPatStatus('active');
      setPatLostRightAt('');
      setPatNote('');
    } else if (mode.kind === 'product_attribute') {
      setAttrScope('category');
      setAttrCategoryId(categories[0]?.id ?? '');
      setAttrProductId('');
      setAttrTag1212('');
      setAttrClassStatus('unclassified');
      setAttrVatOverridePct('');
      setAttrVatTag1199('');
      setAttrIsExcisable('false');
      setAttrMarkingCategory('');
      setAttrPsnRestricted('');
      setAttrUnit2108('0');
      setAttrActivityId('');
      setAttrFrom(todayIso());
      setAttrTo('');
      setAttrReason('');
    }
  }, [mode, profile, regimes, regimeVersions, activities, warehouses, categories]);

  if (!mode) return null;

  const filteredVersionsForAssign = regimeVersions.filter(
    (v) => v.taxRegimeId === assignRegimeId,
  );
  const selectedAssignRegime = regimes.find((r) => r.id === assignRegimeId);

  const handleCloseBackdrop = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  const handleSubmitProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.upsertTaxpayerProfile({
        legalForm: 'ip',
        displayName: displayName.trim(),
        innMaskedOrEncrypted: innMasked.trim() || null,
        regionCode: regionCode.trim() || null,
        municipalityCode: municipalityCode.trim() || null,
        taxAccountingStartDate: taxAccountingStartDate.trim() || null,
        employeesCountDeclared: employeesCount.trim() ? Number(employeesCount) : null,
        fixedAssetsValue: fixedAssetsValue.trim() || null,
        expectedVersion: profile?.version,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения профиля ИП');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createTaxRegimeAssignment({
        taxRegimeId: assignRegimeId,
        taxRegimeVersionId: assignVersionId,
        activityTypeId: assignActivityId || null,
        warehouseId: assignWarehouseId || null,
        patentId: assignPatentId || null,
        isPrimary: assignIsPrimary,
        priority: Number(assignPriority) || 100,
        effectiveFrom: assignFrom,
        effectiveTo: assignTo.trim() || null,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка назначения налогового режима');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitVatProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createTaxVatProfile({
        vatMode,
        defaultVatRatePct: vatRatePct.trim() || null,
        defaultFfdTag1199: Number(vatTag1199),
        allowsInputVatDeduction: vatAllowsDeduction,
        effectiveFrom: vatFrom,
        effectiveTo: vatTo.trim() || null,
        legalBasis: vatLegalBasis.trim() || null,
        verificationStatus: vatVerification,
        reason: vatReason.trim() || null,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания профиля НДС');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitRegimeVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      let parsedLimits: Record<string, unknown> = {};
      if (verLimitsJsonText.trim()) {
        parsedLimits = JSON.parse(verLimitsJsonText) as Record<string, unknown>;
      }
      await apiClient.createTaxRegimeVersion({
        taxRegimeId: verRegimeId,
        regionCode: verRegionCode.trim() || null,
        effectiveFrom: verFrom,
        effectiveTo: verTo.trim() || null,
        baseRatePct: verBaseRate.trim() || null,
        minTaxRatePct: verMinTaxRate.trim() || null,
        limitsJson: parsedLimits,
        legalBasis: verLegalBasis.trim(),
        sourceRef: verSourceRef.trim() || 'НК РФ / ФЗ РФ',
        verificationStatus: verStatus,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания нормативной версии');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createTaxActivityType({
        code: actCode.trim(),
        name: actName.trim(),
        okvedCode: actOkved.trim() || null,
        regionCode: actRegion.trim() || null,
        municipalityCode: actMunicipality.trim() || null,
        isResaleTrade: actIsResale,
        isPsnEligible: actIsPsnEligible,
        isActive: true,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания вида деятельности');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitPatent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createTaxPatent({
        activityTypeId: patActivityId,
        warehouseId: patWarehouseId || null,
        patentNumber: patNumber.trim(),
        regionCode: patRegion.trim(),
        municipalityCode: patMunicipality.trim() || null,
        objectAddress: patAddress.trim() || null,
        objectKind: patObjectKind.trim() || null,
        validFrom: patValidFrom,
        validTo: patValidTo,
        potentialIncome: patPotentialIncome.trim(),
        patentCost: patCost.trim(),
        status: patStatus,
        lostRightAt: patStatus === 'lost_right' ? patLostRightAt.trim() : null,
        note: patNote.trim() || null,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания патента');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitProductAttr = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createProductTaxAttribute({
        productId: attrScope === 'product' ? attrProductId.trim() : null,
        categoryId: attrScope === 'category' ? attrCategoryId : null,
        taxVatRateOverridePct: attrVatOverridePct.trim() || null,
        ffdVatTag1199Override: attrVatTag1199.trim() ? Number(attrVatTag1199) : null,
        ffdPaymentSubject1212: attrTag1212.trim() ? Number(attrTag1212) : null,
        classificationStatus: attrClassStatus,
        isExcisable: attrIsExcisable === 'null' ? null : attrIsExcisable === 'true',
        markingCategory: attrMarkingCategory.trim() || null,
        psnRestrictedCategory: (attrPsnRestricted || null) as PsnRestrictedCategory | null,
        measureUnitFfd2108: attrUnit2108.trim() !== '' ? Number(attrUnit2108) : null,
        activityTypeId: attrActivityId || null,
        effectiveFrom: attrFrom,
        effectiveTo: attrTo.trim() || null,
        reason: attrReason.trim() || null,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения налогового атрибута');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReview = async (logId: string) => {
    setSubmitting(true);
    setError(null);
    setConfirmSuccessMsg(null);
    try {
      await apiClient.confirmNeedsReviewValidation(logId, { reason: confirmReason.trim() });
      setConfirmSuccessMsg(
        'Подтверждение NEEDS_REVIEW зафиксировано отдельной append-only записью и записано в аудит.',
      );
      setConfirmReason('');
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка подтверждения NEEDS_REVIEW');
    } finally {
      setSubmitting(false);
    }
  };

  const titleByKind: Record<NonNullable<TaxDrawerMode>['kind'], string> = {
    profile: profile ? `Профиль ИП (версия ${profile.version})` : 'Создать профиль ИП',
    assignment: 'Назначить налоговый режим',
    vat_profile: 'Новый профиль НДС',
    regime_version: 'Новая нормативная версия режима',
    activity: 'Новый вид деятельности',
    patent: 'Новый патент (ПСН)',
    product_attribute: 'Налоговый атрибут товара / категории (тег 1212)',
    validation_log: 'Протокол Pre-Fiscal Validation Gate (15 проверок)',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      onClick={handleCloseBackdrop}
      role="dialog"
      aria-modal="true"
      aria-label={titleByKind[mode.kind]}
    >
      <div className="w-full max-w-[640px] h-full bg-[var(--bg-elevated)] border-l border-[var(--border-subtle)] flex flex-col shadow-xl">
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-[var(--divider)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold text-[var(--text-primary)] truncate">
              {titleByKind[mode.kind]}
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              Все изменения сохраняются транзакционно с обязательной записью в audit_logs
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Закрыть панель">
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </Button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {error && (
            <SurfaceCard tone="rose" padding="sm">
              <p className="text-[12.5px] text-[var(--status-error)] font-medium">{error}</p>
            </SurfaceCard>
          )}

          {mode.kind === 'profile' && (
            <form id="tax-profile-form" onSubmit={handleSubmitProfile} className="space-y-3.5">
              <FieldInput
                label="Наименование ИП *"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="ИП Иванов Иван Иванович"
                required
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Маскированный ИНН (опционально)"
                  value={innMasked}
                  onChange={(e) => setInnMasked(e.target.value)}
                  placeholder="6315******12"
                />
                <FieldInput
                  label="Дата начала налогового учёта в ERP"
                  type="date"
                  value={taxAccountingStartDate}
                  onChange={(e) => setTaxAccountingStartDate(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Код субъекта РФ (2 цифры)"
                  value={regionCode}
                  onChange={(e) => setRegionCode(e.target.value)}
                  placeholder="63"
                  maxLength={2}
                  hint="Используется для региональных ставок, ПСН и АУСН"
                />
                <FieldInput
                  label="Код МО / территории"
                  value={municipalityCode}
                  onChange={(e) => setMunicipalityCode(e.target.value)}
                  placeholder="63701000"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Численность сотрудников (для лимитов)"
                  type="number"
                  min={0}
                  value={employeesCount}
                  onChange={(e) => setEmployeesCount(e.target.value)}
                  placeholder="0"
                />
                <FieldInput
                  label="Остаточная стоимость ОС (₽)"
                  value={fixedAssetsValue}
                  onChange={(e) => setFixedAssetsValue(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              {profile && (
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  Оптимистичная блокировка: ожидаемая версия записи — v{profile.version}.
                </p>
              )}
            </form>
          )}

          {mode.kind === 'assignment' && (
            <form id="tax-assignment-form" onSubmit={handleSubmitAssignment} className="space-y-3.5">
              <FieldSelect
                label="Налоговый режим *"
                value={assignRegimeId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setAssignRegimeId(nextId);
                  const firstVer = regimeVersions.find((v) => v.taxRegimeId === nextId)?.id ?? '';
                  setAssignVersionId(firstVer);
                }}
                required
              >
                {regimes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.code}){r.isMonoRegime ? ' — монорежим' : ''}
                  </option>
                ))}
              </FieldSelect>

              <FieldSelect
                label="Нормативная версия режима *"
                value={assignVersionId}
                onChange={(e) => setAssignVersionId(e.target.value)}
                required
              >
                {filteredVersionsForAssign.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} · с {v.effectiveFrom}
                    {v.effectiveTo ? ` по ${v.effectiveTo}` : ''} · {v.regionCode ?? 'Федеральная'}{' '}
                    {v.baseRatePct ? `(${v.baseRatePct}%)` : ''}
                  </option>
                ))}
              </FieldSelect>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Действует с *"
                  type="date"
                  value={assignFrom}
                  onChange={(e) => setAssignFrom(e.target.value)}
                  required
                />
                <FieldInput
                  label="Действует по (пусто = бессрочно)"
                  type="date"
                  value={assignTo}
                  onChange={(e) => setAssignTo(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldSelect
                  label="Вид деятельности (опционально)"
                  value={assignActivityId}
                  onChange={(e) => setAssignActivityId(e.target.value)}
                >
                  <option value="">Весь ИП / без привязки</option>
                  {activities.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.code})
                    </option>
                  ))}
                </FieldSelect>

                <FieldSelect
                  label="Склад / точка (опционально)"
                  value={assignWarehouseId}
                  onChange={(e) => setAssignWarehouseId(e.target.value)}
                >
                  <option value="">Все точки</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </FieldSelect>
              </div>

              {selectedAssignRegime?.code === 'psn' && (
                <FieldSelect
                  label="Патент (для ПСН)"
                  value={assignPatentId}
                  onChange={(e) => setAssignPatentId(e.target.value)}
                >
                  <option value="">Выберите патент</option>
                  {patents.map((p) => (
                    <option key={p.id} value={p.id}>
                      № {p.patentNumber} ({p.validFrom}..{p.validTo}, {p.status})
                    </option>
                  ))}
                </FieldSelect>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <FieldInput
                  label="Приоритет разрешения (меньше = выше)"
                  type="number"
                  min={1}
                  max={1000}
                  value={assignPriority}
                  onChange={(e) => setAssignPriority(e.target.value)}
                />
                <label className="flex items-center gap-2 text-[13px] text-[var(--text-primary)] pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={assignIsPrimary}
                    onChange={(e) => setAssignIsPrimary(e.target.checked)}
                  />
                  Основной режим (is_primary)
                </label>
              </div>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                Сервер проверяет законность совмещения режимов по BR-102 (АУСН и НПД несовместимы ни
                с одним другим режимом).
              </p>
            </form>
          )}

          {mode.kind === 'vat_profile' && (
            <form id="tax-vat-form" onSubmit={handleSubmitVatProfile} className="space-y-3.5">
              <FieldSelect
                label="Режим НДС *"
                value={vatMode}
                onChange={(e) => {
                  const next = e.target.value as TaxVatMode;
                  setVatMode(next);
                  if (next === 'exempt') {
                    setVatRatePct('');
                    setVatTag1199('6');
                    setVatAllowsDeduction(false);
                  } else if (next === 'special_5') {
                    setVatRatePct('5.000');
                    setVatTag1199('7');
                    setVatAllowsDeduction(false);
                  } else if (next === 'special_7') {
                    setVatRatePct('7.000');
                    setVatTag1199('8');
                    setVatAllowsDeduction(false);
                  } else {
                    setVatRatePct('22.000');
                    setVatTag1199('11');
                    setVatAllowsDeduction(true);
                  }
                }}
              >
                {TAX_VAT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {VAT_MODE_LABELS[m]}
                  </option>
                ))}
              </FieldSelect>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Ставка НДС по умолчанию (%)"
                  value={vatRatePct}
                  onChange={(e) => setVatRatePct(e.target.value)}
                  placeholder="Пусто для Без НДС, либо 5 / 7 / 20 / 22"
                />
                <FieldSelect
                  label="Код ставки НДС ФФД (тег 1199) *"
                  value={vatTag1199}
                  onChange={(e) => setVatTag1199(e.target.value)}
                >
                  <option value="6">6 — Без НДС</option>
                  <option value="7">7 — НДС 5% (с 01.01.2025)</option>
                  <option value="8">8 — НДС 7% (с 01.01.2025)</option>
                  <option value="11">11 — НДС 22% (с 05.01.2026)</option>
                  <option value="1">1 — НДС 20% (до 31.12.2025)</option>
                  <option value="2">2 — НДС 10%</option>
                  <option value="5">5 — НДС 0%</option>
                </FieldSelect>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Действует с *"
                  type="date"
                  value={vatFrom}
                  onChange={(e) => setVatFrom(e.target.value)}
                  required
                />
                <FieldInput
                  label="Действует по (не пересекается с др.)"
                  type="date"
                  value={vatTo}
                  onChange={(e) => setVatTo(e.target.value)}
                />
              </div>

              <FieldInput
                label="Правовое основание"
                value={vatLegalBasis}
                onChange={(e) => setVatLegalBasis(e.target.value)}
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <FieldSelect
                  label="Статус верификации"
                  value={vatVerification}
                  onChange={(e) => setVatVerification(e.target.value as VerificationStatus)}
                >
                  {VERIFICATION_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </FieldSelect>
                <label className="flex items-center gap-2 text-[13px] text-[var(--text-primary)] pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={vatAllowsDeduction}
                    onChange={(e) => setVatAllowsDeduction(e.target.checked)}
                  />
                  Право на вычет входящего НДС
                </label>
              </div>

              <FieldInput
                label="Комментарий / причина"
                value={vatReason}
                onChange={(e) => setVatReason(e.target.value)}
                placeholder="Например: доходы ниже порога ст. 145 НК РФ"
              />
            </form>
          )}

          {mode.kind === 'regime_version' && (
            <form id="tax-version-form" onSubmit={handleSubmitRegimeVersion} className="space-y-3.5">
              <FieldSelect
                label="Налоговый режим *"
                value={verRegimeId}
                onChange={(e) => setVerRegimeId(e.target.value)}
                required
              >
                {regimes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.code})
                  </option>
                ))}
              </FieldSelect>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <FieldInput
                  label="Регион (пусто = РФ)"
                  value={verRegionCode}
                  onChange={(e) => setVerRegionCode(e.target.value)}
                  maxLength={2}
                  placeholder="63"
                />
                <FieldInput
                  label="Действует с *"
                  type="date"
                  value={verFrom}
                  onChange={(e) => setVerFrom(e.target.value)}
                  required
                />
                <FieldInput
                  label="Действует по"
                  type="date"
                  value={verTo}
                  onChange={(e) => setVerTo(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Базовая ставка (%)"
                  value={verBaseRate}
                  onChange={(e) => setVerBaseRate(e.target.value)}
                  placeholder="6.000"
                />
                <FieldInput
                  label="Минимальный налог (%)"
                  value={verMinTaxRate}
                  onChange={(e) => setVerMinTaxRate(e.target.value)}
                  placeholder="1.000"
                />
              </div>
              <FieldInput
                label="Правовое основание *"
                value={verLegalBasis}
                onChange={(e) => setVerLegalBasis(e.target.value)}
                placeholder="Закон Самарской области / ст. 346.20 НК РФ"
                required
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Источник нормы *"
                  value={verSourceRef}
                  onChange={(e) => setVerSourceRef(e.target.value)}
                  required
                />
                <FieldSelect
                  label="Статус верификации"
                  value={verStatus}
                  onChange={(e) => setVerStatus(e.target.value as VerificationStatus)}
                >
                  {VERIFICATION_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </FieldSelect>
              </div>
              <div className="space-y-1">
                <label className="block text-[12px] text-[var(--text-secondary)]">
                  Лимиты и пороги (JSON)
                </label>
                <textarea
                  value={verLimitsJsonText}
                  onChange={(e) => setVerLimitsJsonText(e.target.value)}
                  rows={4}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] p-2.5 text-[12px] font-mono text-[var(--text-primary)]"
                />
              </div>
            </form>
          )}

          {mode.kind === 'activity' && (
            <form id="tax-activity-form" onSubmit={handleSubmitActivity} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Код *"
                  value={actCode}
                  onChange={(e) => setActCode(e.target.value)}
                  placeholder="RETAIL_STORE"
                  required
                />
                <FieldInput
                  label="ОКВЭД"
                  value={actOkved}
                  onChange={(e) => setActOkved(e.target.value)}
                  placeholder="47.78"
                />
              </div>
              <FieldInput
                label="Название вида деятельности *"
                value={actName}
                onChange={(e) => setActName(e.target.value)}
                placeholder="Розничная торговля в стационарном магазине"
                required
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Код региона (2 цифры)"
                  value={actRegion}
                  onChange={(e) => setActRegion(e.target.value)}
                  maxLength={2}
                />
                <FieldInput
                  label="Код МО / территории"
                  value={actMunicipality}
                  onChange={(e) => setActMunicipality(e.target.value)}
                />
              </div>
              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-[13px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={actIsResale}
                    onChange={(e) => setActIsResale(e.target.checked)}
                  />
                  Перепродажа товаров (is_resale_trade — запрещено для НПД по 422-ФЗ)
                </label>
                <label className="flex items-center gap-2 text-[13px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={actIsPsnEligible}
                    onChange={(e) => setActIsPsnEligible(e.target.checked)}
                  />
                  Допустимо для ПСН (is_psn_eligible)
                </label>
              </div>
            </form>
          )}

          {mode.kind === 'patent' && (
            <form id="tax-patent-form" onSubmit={handleSubmitPatent} className="space-y-3.5">
              <FieldSelect
                label="Вид деятельности (допустимый для ПСН) *"
                value={patActivityId}
                onChange={(e) => setPatActivityId(e.target.value)}
                required
              >
                <option value="">Выберите вид деятельности</option>
                {activities.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.code}){a.isPsnEligible ? '' : ' [НЕ для ПСН]'}
                  </option>
                ))}
              </FieldSelect>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Номер патента *"
                  value={patNumber}
                  onChange={(e) => setPatNumber(e.target.value)}
                  placeholder="6315260001234"
                  required
                />
                <FieldSelect
                  label="Склад / торговая точка"
                  value={patWarehouseId}
                  onChange={(e) => setPatWarehouseId(e.target.value)}
                >
                  <option value="">Без привязки к складу</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </FieldSelect>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Код региона РФ *"
                  value={patRegion}
                  onChange={(e) => setPatRegion(e.target.value)}
                  maxLength={2}
                  required
                />
                <FieldInput
                  label="Код МО / территории"
                  value={patMunicipality}
                  onChange={(e) => setPatMunicipality(e.target.value)}
                />
              </div>
              <FieldInput
                label="Адрес объекта торговли"
                value={patAddress}
                onChange={(e) => setPatAddress(e.target.value)}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Действует с *"
                  type="date"
                  value={patValidFrom}
                  onChange={(e) => setPatValidFrom(e.target.value)}
                  required
                />
                <FieldInput
                  label="Действует по *"
                  type="date"
                  value={patValidTo}
                  onChange={(e) => setPatValidTo(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Потенциальный доход (₽) *"
                  value={patPotentialIncome}
                  onChange={(e) => setPatPotentialIncome(e.target.value)}
                  required
                />
                <FieldInput
                  label="Стоимость патента (₽) *"
                  value={patCost}
                  onChange={(e) => setPatCost(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldSelect
                  label="Статус патента"
                  value={patStatus}
                  onChange={(e) => setPatStatus(e.target.value as TaxPatentStatus)}
                >
                  {TAX_PATENT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {PATENT_STATUS_LABELS[s]}
                    </option>
                  ))}
                </FieldSelect>
                {patStatus === 'lost_right' && (
                  <FieldInput
                    label="Дата утраты права *"
                    type="date"
                    value={patLostRightAt}
                    onChange={(e) => setPatLostRightAt(e.target.value)}
                    required
                  />
                )}
              </div>
              <FieldInput
                label="Примечание"
                value={patNote}
                onChange={(e) => setPatNote(e.target.value)}
              />
            </form>
          )}

          {mode.kind === 'product_attribute' && (
            <form id="tax-attr-form" onSubmit={handleSubmitProductAttr} className="space-y-3.5">
              <SurfaceCard tone="amber" padding="sm">
                <p className="text-[12px] text-[var(--status-warn)]">
                  Тег 1212 (признак предмета расчёта) НЕ имеет DEFAULT 1. Статус{' '}
                  <strong>confirmed</strong> допустим только при явно выбранном коде 1212. Тег
                  1214 на товаре не хранится — он вычисляется из состояния операции.
                </p>
              </SurfaceCard>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldSelect
                  label="Область применения *"
                  value={attrScope}
                  onChange={(e) => setAttrScope(e.target.value as 'category' | 'product')}
                >
                  <option value="category">Категория товаров</option>
                  <option value="product">Конкретный товар (UUID)</option>
                </FieldSelect>
                {attrScope === 'category' ? (
                  <FieldSelect
                    label="Категория *"
                    value={attrCategoryId}
                    onChange={(e) => setAttrCategoryId(e.target.value)}
                    required
                  >
                    <option value="">Выберите категорию</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </FieldSelect>
                ) : (
                  <FieldInput
                    label="UUID товара *"
                    value={attrProductId}
                    onChange={(e) => setAttrProductId(e.target.value)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    required
                  />
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldSelect
                  label="Признак предмета расчёта (тег 1212)"
                  value={attrTag1212}
                  onChange={(e) => setAttrTag1212(e.target.value)}
                >
                  <option value="">Не задан (NULL — блокирует чек)</option>
                  <option value="1">1 — Товар (неподакцизный, без маркировки)</option>
                  <option value="2">2 — Подакцизный товар (без маркировки)</option>
                  <option value="3">3 — Работа</option>
                  <option value="4">4 — Услуга</option>
                  <option value="10">10 — Платёж</option>
                  <option value="30">30 — Подакцизный маркированный товар (немаркир. ед.)</option>
                  <option value="31">31 — Подакцизный маркированный товар с КМ (ФФД 1.2)</option>
                  <option value="32">32 — Маркированный товар без КМ (ФФД 1.2)</option>
                  <option value="33">33 — Маркированный товар с КМ (ФФД 1.2)</option>
                </FieldSelect>

                <FieldSelect
                  label="Статус классификации *"
                  value={attrClassStatus}
                  onChange={(e) => setAttrClassStatus(e.target.value as TaxClassificationStatus)}
                >
                  {TAX_CLASSIFICATION_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {CLASSIFICATION_LABELS[s]}
                    </option>
                  ))}
                </FieldSelect>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <FieldSelect
                  label="Подакцизный товар"
                  value={attrIsExcisable}
                  onChange={(e) => setAttrIsExcisable(e.target.value as 'null' | 'true' | 'false')}
                >
                  <option value="false">Нет</option>
                  <option value="true">Да (подакцизный)</option>
                  <option value="null">Не указано</option>
                </FieldSelect>

                <FieldInput
                  label="Категория маркировки"
                  value={attrMarkingCategory}
                  onChange={(e) => setAttrMarkingCategory(e.target.value)}
                  placeholder="shoes / apparel / ..."
                />

                <FieldSelect
                  label="Ед. измерения (тег 2108)"
                  value={attrUnit2108}
                  onChange={(e) => setAttrUnit2108(e.target.value)}
                >
                  <option value="0">0 — шт / ед.</option>
                  <option value="10">10 — г</option>
                  <option value="11">11 — кг</option>
                  <option value="41">41 — л</option>
                  <option value="22">22 — м</option>
                  <option value="255">255 — иная мера</option>
                  <option value="">Не задана</option>
                </FieldSelect>
              </div>

              <FieldSelect
                label="Ограничение ПСН (ст. 346.43 п. 3 НК РФ)"
                value={attrPsnRestricted}
                onChange={(e) => setAttrPsnRestricted(e.target.value)}
              >
                <option value="">Нет запрета для ПСН</option>
                {PSN_RESTRICTED_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {PSN_RESTRICTED_LABELS[c]}
                  </option>
                ))}
              </FieldSelect>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Переопределение ставки НДС (%)"
                  value={attrVatOverridePct}
                  onChange={(e) => setAttrVatOverridePct(e.target.value)}
                  placeholder="Например: 10.000"
                />
                <FieldInput
                  label="Переопределение тега 1199 (1–12)"
                  type="number"
                  min={1}
                  max={12}
                  value={attrVatTag1199}
                  onChange={(e) => setAttrVatTag1199(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldInput
                  label="Действует с *"
                  type="date"
                  value={attrFrom}
                  onChange={(e) => setAttrFrom(e.target.value)}
                  required
                />
                <FieldInput
                  label="Действует по"
                  type="date"
                  value={attrTo}
                  onChange={(e) => setAttrTo(e.target.value)}
                />
              </div>

              <FieldInput
                label="Основание / комментарий"
                value={attrReason}
                onChange={(e) => setAttrReason(e.target.value)}
              />
            </form>
          )}

          {mode.kind === 'validation_log' && (
            <div className="space-y-4">
              <SurfaceCard
                tone={
                  mode.log.decision === 'PASS'
                    ? 'green'
                    : mode.log.decision === 'NEEDS_REVIEW'
                      ? 'amber'
                      : 'rose'
                }
                padding="sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {mode.log.decision === 'PASS' ? (
                      <ShieldCheck className="w-4 h-4 text-[var(--status-ok)]" strokeWidth={ICON_STROKE} />
                    ) : (
                      <ShieldAlert
                        className={`w-4 h-4 ${
                          mode.log.decision === 'NEEDS_REVIEW'
                            ? 'text-[var(--status-warn)]'
                            : 'text-[var(--status-error)]'
                        }`}
                        strokeWidth={ICON_STROKE}
                      />
                    )}
                    <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      Решение Pre-Fiscal Gate: {mode.log.decision}
                    </span>
                  </div>
                  <StatusText
                    tone={
                      mode.log.decision === 'PASS'
                        ? 'ok'
                        : mode.log.decision === 'NEEDS_REVIEW'
                          ? 'warn'
                          : 'error'
                    }
                  >
                    {mode.log.decision}
                  </StatusText>
                </div>
                <p className="text-[12px] text-[var(--text-secondary)] mt-1">
                  ID расчёта: <span className="font-mono">{mode.log.calculationId}</span> · Hash:{' '}
                  <span className="font-mono">{mode.log.inputHash.slice(0, 16)}…</span>
                </p>
              </SurfaceCard>

              <ListContainer>
                <KeyValueRow label="Тип документа" value={mode.log.documentType} />
                <KeyValueRow label="Document ID" value={<span className="font-mono text-[12px]">{mode.log.documentId}</span>} />
                <KeyValueRow label="Инициатор" value={mode.log.actorName ?? mode.log.initiatorType} />
                <KeyValueRow label="Создано" value={new Date(mode.log.createdAt).toLocaleString('ru-RU')} />
                {mode.log.overriddenByUserId && (
                  <KeyValueRow
                    label="Подтвердил NEEDS_REVIEW"
                    value={`${mode.log.overriddenByName ?? mode.log.overriddenByUserId}: ${mode.log.overrideReason ?? ''}`}
                  />
                )}
              </ListContainer>

              <Divider />

              <div className="space-y-2">
                <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                  Все 15 обязательных проверок (BR-109)
                </h3>
                <div className="space-y-1.5">
                  {mode.log.checks.map((c) => (
                    <div
                      key={c.checkNumber}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-hairline)] p-2.5 bg-[var(--bg-surface)]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                          {c.checkNumber}. {c.title}
                        </span>
                        <StatusText
                          tone={
                            c.status === 'PASS'
                              ? 'ok'
                              : c.status === 'NEEDS_REVIEW'
                                ? 'warn'
                                : 'error'
                          }
                        >
                          {c.status}
                        </StatusText>
                      </div>
                      <p className="text-[12px] text-[var(--text-secondary)] mt-1">{c.message}</p>
                      {c.legalBasis && (
                        <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                          Норма: {c.legalBasis}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {mode.log.decision === 'BLOCKED' && (
                <SurfaceCard tone="rose" padding="sm">
                  <p className="text-[12px] text-[var(--status-error)]">
                    Статус <strong>BLOCKED</strong> принципиально не подлежит обходу или
                    принудительному подтверждению (fail-closed, BR-109). Устраните причины
                    блокировки в настройках и повторите проверку.
                  </p>
                </SurfaceCard>
              )}

              {mode.log.decision === 'NEEDS_REVIEW' && !mode.log.overriddenByUserId && (
                <SurfaceCard tone="amber" padding="sm" className="space-y-3">
                  <p className="text-[12.5px] font-medium text-[var(--text-primary)]">
                    Подтверждение статуса NEEDS_REVIEW (требуется право tax.configure)
                  </p>
                  {confirmSuccessMsg && (
                    <p className="text-[12px] text-[var(--status-ok)] font-medium">
                      {confirmSuccessMsg}
                    </p>
                  )}
                  {canConfigure ? (
                    <>
                      <FieldInput
                        label="Обоснование решения (минимум 5 символов) *"
                        value={confirmReason}
                        onChange={(e) => setConfirmReason(e.target.value)}
                        placeholder="Подтверждено бухгалтером: переходное окно 01–04.01.2026..."
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={submitting || confirmReason.trim().length < 5}
                        onClick={() => void handleConfirmReview(mode.log.id)}
                      >
                        {submitting ? 'Сохранение...' : 'Зафиксировать подтверждение NEEDS_REVIEW'}
                      </Button>
                    </>
                  ) : (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      У вашей роли нет права <span className="font-mono">tax.configure</span>.
                      Подтвердить NEEDS_REVIEW может только Владелец или Администратор.
                    </p>
                  )}
                </SurfaceCard>
              )}
            </div>
          )}
        </div>

        {/* Drawer Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--divider)] flex items-center justify-end gap-2 bg-[var(--bg-surface)]">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Закрыть
          </Button>
          {mode.kind !== 'validation_log' && canConfigure && (
            <Button
              variant="primary"
              type="submit"
              form={
                mode.kind === 'profile'
                  ? 'tax-profile-form'
                  : mode.kind === 'assignment'
                    ? 'tax-assignment-form'
                    : mode.kind === 'vat_profile'
                      ? 'tax-vat-form'
                      : mode.kind === 'regime_version'
                        ? 'tax-version-form'
                        : mode.kind === 'activity'
                          ? 'tax-activity-form'
                          : mode.kind === 'patent'
                            ? 'tax-patent-form'
                            : 'tax-attr-form'
              }
              disabled={submitting}
            >
              {submitting ? 'Сохранение...' : 'Сохранить'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
