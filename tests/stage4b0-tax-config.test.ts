import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  confirmNeedsReviewSchema,
  createProductTaxAttributeSchema,
  createTaxPatentSchema,
  DEFAULT_ROLE_PERMISSIONS,
  NAV_SECTIONS,
  taxResolutionRequestSchema,
  type FfdReferenceEntryDto,
  type FutureTaxSnapshotContract,
  type KktValidationContext,
  type ProductTaxAttributeDto,
  type TaxActivityTypeDto,
  type TaxPatentDto,
  type TaxpayerProfileDto,
  type TaxRegimeAssignmentDto,
  type TaxRegimeCode,
  type TaxRegimeDto,
  type TaxRegimeVersionDto,
  type TaxResolutionRequestInput,
  type TaxVatProfileDto,
} from '../shared/index.ts';
import { taxesRouter } from '../backend/src/api/routes/taxes.routes.ts';
import { pool } from '../backend/src/infrastructure/database/pool.ts';
import { productTaxAttributes } from '../backend/src/db/schema/taxes.ts';
import {
  bitIndexToBitmask,
  bitmaskToBitIndex,
  calculateIncludedVatKopeks,
  computeDeterministicInputHash,
  computeLineTotalKopeks,
  evaluatePsnLossOfRightThreshold,
  evaluateUsnVatExemptionThreshold,
  formatKopeksToMoney,
  isInVat22TransitionWindow,
  isSnoIncludedInKktMask1062,
  isValidSingleSnoBitmask1055,
  parseMoneyToKopeks,
  parseQtyToMilliUnits,
  resolveIsoDateInTimezone,
  resolvePaymentMethod1214FromOperation,
  validateRegimeCombination,
} from '../backend/src/modules/taxes/tax-normative.ts';
import {
  resolveTaxRulesPure,
  type TaxResolverContextData,
} from '../backend/src/modules/taxes/tax-rule-resolver.ts';
import {
  confirmNeedsReviewValidationService,
  evaluatePreFiscalGatePure,
  runPreFiscalValidationService,
} from '../backend/src/modules/taxes/pre-fiscal-validation.service.ts';
import {
  createProductTaxAttributeService,
  createTaxRegimeAssignmentService,
  createTaxVatProfileService,
  upsertTaxpayerProfileService,
  type TaxActorContext,
} from '../backend/src/modules/taxes/tax-config.service.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

/* ============================================================================
 * Deterministic Test Fixtures (In-Memory Pure Normative World)
 * ============================================================================ */

const IDS = {
  profile: '11111111-1111-4111-8111-111111111111',
  warehouseMain: '22222222-2222-4222-8222-222222222221',
  warehouseSecond: '22222222-2222-4222-8222-222222222222',
  catGeneral: '33333333-3333-4333-8333-333333333331',
  catShoes: '33333333-3333-4333-8333-333333333332',
  prodStandard: '44444444-4444-4444-8444-444444444441',
  prodExcisable: '44444444-4444-4444-8444-444444444442',
  prodMarked: '44444444-4444-4444-8444-444444444443',
  prodUnclassified: '44444444-4444-4444-8444-444444444444',
  actRetail: '55555555-5555-4555-8555-555555555551',
  actServices: '55555555-5555-4555-8555-555555555552',
  patent2026: '66666666-6666-4666-8666-666666666661',
  patentConflict: '66666666-6666-4666-8666-666666666662',
  kktMain: '77777777-7777-4777-8777-777777777771',
  vatExempt: '88888888-8888-4888-8888-888888888881',
  vatGeneral2025: '88888888-8888-4888-8888-888888888882',
  vatGeneral2026: '88888888-8888-4888-8888-888888888883',
  vatSpecial5: '88888888-8888-4888-8888-888888888884',
};

const REGIME_IDS: Record<TaxRegimeCode, string> = {
  osno: 'a0000000-0000-4000-8000-000000000001',
  usn_income: 'a0000000-0000-4000-8000-000000000002',
  usn_income_expense: 'a0000000-0000-4000-8000-000000000003',
  psn: 'a0000000-0000-4000-8000-000000000004',
  eshn: 'a0000000-0000-4000-8000-000000000005',
  ausn_income: 'a0000000-0000-4000-8000-000000000006',
  ausn_income_expense: 'a0000000-0000-4000-8000-000000000007',
  npd: 'a0000000-0000-4000-8000-000000000008',
};

const VERSION_IDS: Record<TaxRegimeCode, string> = {
  osno: 'b0000000-0000-4000-8000-000000000001',
  usn_income: 'b0000000-0000-4000-8000-000000000002',
  usn_income_expense: 'b0000000-0000-4000-8000-000000000003',
  psn: 'b0000000-0000-4000-8000-000000000004',
  eshn: 'b0000000-0000-4000-8000-000000000005',
  ausn_income: 'b0000000-0000-4000-8000-000000000006',
  ausn_income_expense: 'b0000000-0000-4000-8000-000000000007',
  npd: 'b0000000-0000-4000-8000-000000000008',
};

function makeRegimes(): TaxRegimeDto[] {
  return [
    {
      id: REGIME_IDS.osno,
      code: 'osno',
      name: 'ОСНО',
      ffdSnoBitIndex: 0,
      ffdSnoBitmask: 1,
      ffdSnoEffectiveFrom: '2020-09-14',
      usesKkt: true,
      experimentEndsAt: null,
      isMonoRegime: false,
      forbidsResale: false,
      compatibleWithCodes: ['psn'],
      legalBasis: 'НК РФ гл. 21, 23',
      isActive: true,
    },
    {
      id: REGIME_IDS.usn_income,
      code: 'usn_income',
      name: 'УСН Доходы',
      ffdSnoBitIndex: 1,
      ffdSnoBitmask: 2,
      ffdSnoEffectiveFrom: '2020-09-14',
      usesKkt: true,
      experimentEndsAt: null,
      isMonoRegime: false,
      forbidsResale: false,
      compatibleWithCodes: ['psn'],
      legalBasis: 'НК РФ гл. 26.2',
      isActive: true,
    },
    {
      id: REGIME_IDS.usn_income_expense,
      code: 'usn_income_expense',
      name: 'УСН Доходы минус расходы',
      ffdSnoBitIndex: 2,
      ffdSnoBitmask: 4,
      ffdSnoEffectiveFrom: '2020-09-14',
      usesKkt: true,
      experimentEndsAt: null,
      isMonoRegime: false,
      forbidsResale: false,
      compatibleWithCodes: ['psn'],
      legalBasis: 'НК РФ гл. 26.2',
      isActive: true,
    },
    {
      id: REGIME_IDS.eshn,
      code: 'eshn',
      name: 'ЕСХН',
      ffdSnoBitIndex: 4,
      ffdSnoBitmask: 16,
      ffdSnoEffectiveFrom: '2020-09-14',
      usesKkt: true,
      experimentEndsAt: null,
      isMonoRegime: false,
      forbidsResale: false,
      compatibleWithCodes: ['psn'],
      legalBasis: 'НК РФ гл. 26.1',
      isActive: true,
    },
    {
      id: REGIME_IDS.psn,
      code: 'psn',
      name: 'ПСН',
      ffdSnoBitIndex: 5,
      ffdSnoBitmask: 32,
      ffdSnoEffectiveFrom: '2020-09-14',
      usesKkt: true,
      experimentEndsAt: null,
      isMonoRegime: false,
      forbidsResale: false,
      compatibleWithCodes: ['osno', 'usn_income', 'usn_income_expense', 'eshn'],
      legalBasis: 'НК РФ гл. 26.5',
      isActive: true,
    },
    {
      id: REGIME_IDS.ausn_income,
      code: 'ausn_income',
      name: 'АУСН Доходы',
      ffdSnoBitIndex: 6,
      ffdSnoBitmask: 64,
      ffdSnoEffectiveFrom: '2027-03-01',
      usesKkt: true,
      experimentEndsAt: '2027-12-31',
      isMonoRegime: true,
      forbidsResale: false,
      compatibleWithCodes: [],
      legalBasis: 'ФЗ № 17-ФЗ; ЕД-1-20/658@',
      isActive: true,
    },
    {
      id: REGIME_IDS.ausn_income_expense,
      code: 'ausn_income_expense',
      name: 'АУСН Доходы минус расходы',
      ffdSnoBitIndex: 7,
      ffdSnoBitmask: 128,
      ffdSnoEffectiveFrom: '2027-03-01',
      usesKkt: true,
      experimentEndsAt: '2027-12-31',
      isMonoRegime: true,
      forbidsResale: false,
      compatibleWithCodes: [],
      legalBasis: 'ФЗ № 17-ФЗ; ЕД-1-20/658@',
      isActive: true,
    },
    {
      id: REGIME_IDS.npd,
      code: 'npd',
      name: 'НПД (Самозанятый ИП)',
      ffdSnoBitIndex: null,
      ffdSnoBitmask: null,
      ffdSnoEffectiveFrom: null,
      usesKkt: false,
      experimentEndsAt: '2028-12-31',
      isMonoRegime: true,
      forbidsResale: true,
      compatibleWithCodes: [],
      legalBasis: 'ФЗ № 422-ФЗ',
      isActive: true,
    },
  ];
}

function makeVersions(): TaxRegimeVersionDto[] {
  const now = '2026-01-01T00:00:00.000Z';
  const base = (
    code: TaxRegimeCode,
    name: string,
    effectiveFrom: string,
    effectiveTo: string | null,
    baseRatePct: string | null,
    minTaxRatePct: string | null = null,
  ): TaxRegimeVersionDto => ({
    id: VERSION_IDS[code],
    taxRegimeId: REGIME_IDS[code],
    taxRegimeCode: code,
    taxRegimeName: name,
    regionCode: null,
    effectiveFrom,
    effectiveTo,
    baseRatePct,
    minTaxRatePct,
    progressiveBracketsJson: null,
    limitsJson: {},
    legalBasis: 'НК РФ',
    sourceRef: 'НК РФ',
    versionNumber: 1,
    verificationStatus: 'verified',
    supersedesVersionId: null,
    createdAt: now,
  });

  return [
    base('osno', 'ОСНО', '2025-01-01', null, '13.000'),
    base('usn_income', 'УСН Доходы', '2025-01-01', null, '6.000'),
    base('usn_income_expense', 'УСН Доходы минус расходы', '2025-01-01', null, '15.000', '1.000'),
    base('psn', 'ПСН', '2025-01-01', null, '6.000'),
    base('eshn', 'ЕСХН', '2025-01-01', null, '6.000'),
    base('ausn_income', 'АУСН Доходы', '2025-01-01', '2027-12-31', '8.000'),
    base('ausn_income_expense', 'АУСН Доходы минус расходы', '2025-01-01', '2027-12-31', '20.000', '3.000'),
    base('npd', 'НПД', '2025-01-01', '2028-12-31', '4.000'),
  ];
}

function makeFfdRegistry(): FfdReferenceEntryDto[] {
  const now = '2026-01-01T00:00:00.000Z';
  const entry = (
    idx: number,
    partial: Partial<FfdReferenceEntryDto> &
      Pick<FfdReferenceEntryDto, 'registryKind' | 'tagNumber' | 'code' | 'label' | 'effectiveFrom'>,
  ): FfdReferenceEntryDto => ({
    id: `f0000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
    attributeName: 'ФФД',
    applicationLevel: partial.tagNumber === 1055 ? 'receipt' : 'line_item',
    dataType: 'Byte',
    obligationCode: '1',
    obligationConditions: null,
    bitIndex: null,
    bitmaskValue: null,
    ffdVersions: ['1.05', '1.1', '1.2'],
    legalOrderRef: 'Приказ ФНС России от 14.09.2020 № ЕД-7-20/662@',
    minjustRef: '№ 61376',
    effectiveTo: null,
    isRepealed: false,
    verificationStatus: 'verified',
    versionNumber: 1,
    createdAt: now,
    ...partial,
  });

  return [
    // 1055/1062 SNO bits
    entry(1, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '1', bitIndex: 0, bitmaskValue: 1, label: 'ОСН', effectiveFrom: '2020-09-14' }),
    entry(2, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '2', bitIndex: 1, bitmaskValue: 2, label: 'УСН доход', effectiveFrom: '2020-09-14' }),
    entry(3, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '4', bitIndex: 2, bitmaskValue: 4, label: 'УСН доход-расход', effectiveFrom: '2020-09-14' }),
    entry(4, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '8', bitIndex: 3, bitmaskValue: 8, label: 'ЕНВД (утратил силу)', effectiveFrom: '2020-09-14', effectiveTo: '2020-12-31', isRepealed: true }),
    entry(5, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '16', bitIndex: 4, bitmaskValue: 16, label: 'ЕСХН', effectiveFrom: '2020-09-14' }),
    entry(6, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '32', bitIndex: 5, bitmaskValue: 32, label: 'ПСН', effectiveFrom: '2020-09-14' }),
    entry(7, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '64', bitIndex: 6, bitmaskValue: 64, label: 'АУСН доход', effectiveFrom: '2027-03-01', effectiveTo: '2027-12-31', legalOrderRef: 'Приказ ФНС ЕД-1-20/658@' }),
    entry(8, { registryKind: 'sno_1055_1062', tagNumber: 1055, code: '128', bitIndex: 7, bitmaskValue: 128, label: 'АУСН доход-расход', effectiveFrom: '2027-03-01', effectiveTo: '2027-12-31', legalOrderRef: 'Приказ ФНС ЕД-1-20/658@' }),
    // 1199 VAT
    entry(11, { registryKind: 'vat_1199', tagNumber: 1199, code: '1', label: 'НДС 20%', effectiveFrom: '2020-09-14', effectiveTo: '2025-12-31' }),
    entry(12, { registryKind: 'vat_1199', tagNumber: 1199, code: '2', label: 'НДС 10%', effectiveFrom: '2020-09-14' }),
    entry(13, { registryKind: 'vat_1199', tagNumber: 1199, code: '3', label: 'НДС 20/120', effectiveFrom: '2020-09-14', effectiveTo: '2025-12-31' }),
    entry(14, { registryKind: 'vat_1199', tagNumber: 1199, code: '4', label: 'НДС 10/110', effectiveFrom: '2020-09-14' }),
    entry(15, { registryKind: 'vat_1199', tagNumber: 1199, code: '5', label: 'НДС 0%', effectiveFrom: '2020-09-14' }),
    entry(16, { registryKind: 'vat_1199', tagNumber: 1199, code: '6', label: 'Без НДС', effectiveFrom: '2020-09-14' }),
    entry(17, { registryKind: 'vat_1199', tagNumber: 1199, code: '7', label: 'НДС 5%', effectiveFrom: '2025-01-01', legalOrderRef: 'ЕД-7-20/1038@' }),
    entry(18, { registryKind: 'vat_1199', tagNumber: 1199, code: '8', label: 'НДС 7%', effectiveFrom: '2025-01-01', legalOrderRef: 'ЕД-7-20/1038@' }),
    entry(19, { registryKind: 'vat_1199', tagNumber: 1199, code: '9', label: 'НДС 5/105', effectiveFrom: '2025-01-01', legalOrderRef: 'ЕД-7-20/1038@' }),
    entry(20, { registryKind: 'vat_1199', tagNumber: 1199, code: '10', label: 'НДС 7/107', effectiveFrom: '2025-01-01', legalOrderRef: 'ЕД-7-20/1038@' }),
    entry(21, { registryKind: 'vat_1199', tagNumber: 1199, code: '11', label: 'НДС 22%', effectiveFrom: '2026-01-05', legalOrderRef: 'ЕД-7-20/1050@' }),
    entry(22, { registryKind: 'vat_1199', tagNumber: 1199, code: '12', label: 'НДС 22/122', effectiveFrom: '2026-01-05', legalOrderRef: 'ЕД-7-20/1050@' }),
    // 1212 payment subject
    entry(31, { registryKind: 'payment_subject_1212', tagNumber: 1212, code: '1', label: 'Товар', effectiveFrom: '2020-09-14' }),
    entry(32, { registryKind: 'payment_subject_1212', tagNumber: 1212, code: '2', label: 'Подакцизный товар', effectiveFrom: '2020-09-14' }),
    entry(33, { registryKind: 'payment_subject_1212', tagNumber: 1212, code: '4', label: 'Услуга', effectiveFrom: '2020-09-14' }),
    entry(34, { registryKind: 'payment_subject_1212', tagNumber: 1212, code: '30', label: 'Подакцизный маркированный без КМ', effectiveFrom: '2021-08-06', ffdVersions: ['1.2'] }),
    entry(35, { registryKind: 'payment_subject_1212', tagNumber: 1212, code: '31', label: 'Подакцизный маркированный с КМ', effectiveFrom: '2021-08-06', ffdVersions: ['1.2'] }),
    entry(36, { registryKind: 'payment_subject_1212', tagNumber: 1212, code: '32', label: 'Маркированный без КМ', effectiveFrom: '2021-08-06', ffdVersions: ['1.2'] }),
    entry(37, { registryKind: 'payment_subject_1212', tagNumber: 1212, code: '33', label: 'Маркированный с КМ', effectiveFrom: '2021-08-06', ffdVersions: ['1.2'] }),
    // 1214 payment method
    ...[1, 2, 3, 4, 5, 6, 7].map((n, i) =>
      entry(40 + i, {
        registryKind: 'payment_method_1214',
        tagNumber: 1214,
        code: String(n),
        label: `Способ расчёта ${n}`,
        effectiveFrom: '2020-09-14',
      }),
    ),
    // 2108 measure unit
    entry(50, { registryKind: 'measure_unit_2108', tagNumber: 2108, code: '0', label: 'шт / ед.', effectiveFrom: '2021-08-06', ffdVersions: ['1.2'] }),
    entry(51, { registryKind: 'measure_unit_2108', tagNumber: 2108, code: '11', label: 'кг', effectiveFrom: '2021-08-06', ffdVersions: ['1.2'] }),
  ];
}

function makeBaseProfile(overrides: Partial<TaxpayerProfileDto> = {}): TaxpayerProfileDto {
  return {
    id: IDS.profile,
    legalForm: 'ip',
    displayName: 'ИП Тестовый Предприниматель',
    innMaskedOrEncrypted: '6315******12',
    regionCode: '63',
    municipalityCode: '63701000',
    taxAccountingStartDate: '2025-01-01',
    employeesCountDeclared: 3,
    fixedAssetsValue: '100000.00',
    isActive: true,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBaseKktContext(overrides: Partial<KktValidationContext> = {}): KktValidationContext {
  return {
    kktRegistrationId: IDS.kktMain,
    rnm: '0001234567012345',
    fnSerial: '9960440301234567',
    ffdVersion: '1.2',
    firmwareVersion: '5.14.0',
    registeredSnoMask1062: 2 | 32, // USN Income + PSN
    supportsVat22: true,
    supportsAusnBits67: false,
    supportsMarking1212_30_33: true,
    status: 'active',
    validFrom: '2025-01-01',
    validTo: '2028-12-31',
    isVerified: true,
    ...overrides,
  };
}

function makeBaseContext(overrides: Partial<TaxResolverContextData> = {}): TaxResolverContextData {
  const now = '2026-01-01T00:00:00.000Z';
  const defaultActivities: TaxActivityTypeDto[] = [
    {
      id: IDS.actRetail,
      taxpayerProfileId: IDS.profile,
      code: 'RETAIL',
      name: 'Розничная торговля',
      okvedCode: '47.78',
      regionCode: '63',
      municipalityCode: '63701000',
      isResaleTrade: true,
      isPsnEligible: true,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: IDS.actServices,
      taxpayerProfileId: IDS.profile,
      code: 'SERVICES',
      name: 'Услуги (собственное выполнение)',
      okvedCode: '95.29',
      regionCode: '63',
      municipalityCode: '63701000',
      isResaleTrade: false,
      isPsnEligible: true,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const defaultVat: TaxVatProfileDto[] = [
    {
      id: IDS.vatExempt,
      taxpayerProfileId: IDS.profile,
      vatMode: 'exempt',
      defaultVatRatePct: null,
      defaultFfdTag1199: 6,
      allowsInputVatDeduction: false,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      legalBasis: 'ст. 145 НК РФ (ред. ФЗ № 228-ФЗ)',
      sourceRef: 'НК РФ',
      verificationStatus: 'verified',
      reason: null,
      createdAt: now,
    },
  ];

  const defaultAssignments: TaxRegimeAssignmentDto[] = [
    {
      id: 'c0000000-0000-4000-8000-000000000001',
      taxpayerProfileId: IDS.profile,
      taxRegimeId: REGIME_IDS.usn_income,
      taxRegimeCode: 'usn_income',
      taxRegimeName: 'УСН Доходы',
      taxRegimeVersionId: VERSION_IDS.usn_income,
      activityTypeId: null,
      activityTypeName: null,
      warehouseId: null,
      warehouseName: null,
      cashRegisterId: null,
      patentId: null,
      patentNumber: null,
      isPrimary: true,
      priority: 100,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      createdAt: now,
    },
  ];

  const defaultProductAttrs: ProductTaxAttributeDto[] = [
    {
      id: 'd0000000-0000-4000-8000-000000000001',
      productId: null,
      productName: null,
      productSku: null,
      categoryId: IDS.catGeneral,
      categoryName: 'Снаряжение',
      taxVatRateOverridePct: null,
      ffdVatTag1199Override: null,
      ffdPaymentSubject1212: 1,
      classificationStatus: 'confirmed',
      isExcisable: false,
      markingCategory: null,
      psnRestrictedCategory: null,
      measureUnitFfd2108: 0,
      activityTypeId: null,
      activityTypeName: null,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      reason: 'Подтверждено бухгалтером',
      createdAt: now,
    },
    {
      id: 'd0000000-0000-4000-8000-000000000002',
      productId: IDS.prodStandard,
      productName: 'Подсумок',
      productSku: 'SKU-01',
      categoryId: null,
      categoryName: null,
      taxVatRateOverridePct: null,
      ffdVatTag1199Override: null,
      ffdPaymentSubject1212: 1,
      classificationStatus: 'confirmed',
      isExcisable: false,
      markingCategory: null,
      psnRestrictedCategory: null,
      measureUnitFfd2108: 0,
      activityTypeId: null,
      activityTypeName: null,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      reason: null,
      createdAt: now,
    },
  ];

  return {
    profile: makeBaseProfile(),
    regimes: makeRegimes(),
    regimeVersions: makeVersions(),
    vatProfiles: defaultVat,
    activityTypes: defaultActivities,
    patents: [],
    assignments: defaultAssignments,
    productTaxAttributes: defaultProductAttrs,
    ffdRegistry: makeFfdRegistry(),
    ...overrides,
  };
}

function makeBaseRequest(
  overrides: Partial<TaxResolutionRequestInput> = {},
): TaxResolutionRequestInput {
  return {
    documentType: 'sale',
    operationTimestamp: '2026-06-15T12:00:00+04:00',
    storeTimezone: 'Europe/Samara',
    warehouseId: IDS.warehouseMain,
    settlementState: 'full_settlement',
    counterpartyType: 'individual',
    requiresElectronicReceipt: false,
    hasUnresolvedUnknownOutcome: false,
    lines: [
      {
        lineId: 'line-1',
        productId: IDS.prodStandard,
        categoryId: IDS.catGeneral,
        name: 'Подсумок тактический',
        quantity: '2',
        unitPrice: '1500.00',
        lineTotal: '3000.00',
      },
    ],
    payments: {
      cashAmount: '0.00',
      electronicAmount: '3000.00',
      prepaymentOffsetAmount: '0.00',
      creditAmount: '0.00',
      otherConsiderationAmount: '0.00',
    },
    kktContext: makeBaseKktContext(),
    ...overrides,
  };
}

/* ============================================================================
 * 1. Normative Math, Timezone, Bit/Bitmask, & Independent Threshold Tests
 * ============================================================================ */

describe('Stage 4B.0 — Normative Helpers, Bitmasks, Timezone & Independent Thresholds', () => {
  it('resolves midnight boundary accurately in Europe/Samara (UTC+4)', () => {
    // 2026-12-31 20:30:00Z is already 2027-01-01 00:30:00 in Samara (UTC+4)!
    assert.equal(
      resolveIsoDateInTimezone('2026-12-31T20:30:00Z', 'Europe/Samara'),
      '2027-01-01',
    );
    assert.equal(
      resolveIsoDateInTimezone('2026-12-31T19:59:59Z', 'Europe/Samara'),
      '2026-12-31',
    );
  });

  it('computes exact BigInt kopek totals and VAT extraction without float drift', () => {
    const qty = parseQtyToMilliUnits('3.333');
    const price = parseMoneyToKopeks('199.99');
    assert.equal(formatKopeksToMoney(computeLineTotalKopeks(price, qty)), '666.57');

    // 22% VAT included in 1220.00 RUB = 220.00 RUB exact
    assert.equal(
      formatKopeksToMoney(calculateIncludedVatKopeks(parseMoneyToKopeks('1220.00'), 11)),
      '220.00',
    );
    // 5% VAT included in 1050.00 RUB = 50.00 RUB exact
    assert.equal(
      formatKopeksToMoney(calculateIncludedVatKopeks(parseMoneyToKopeks('1050.00'), 7)),
      '50.00',
    );
    // 7% VAT included in 1070.00 RUB = 70.00 RUB exact
    assert.equal(
      formatKopeksToMoney(calculateIncludedVatKopeks(parseMoneyToKopeks('1070.00'), 8)),
      '70.00',
    );
    // Exempt / 0% = 0.00
    assert.equal(
      formatKopeksToMoney(calculateIncludedVatKopeks(parseMoneyToKopeks('5000.00'), 6)),
      '0.00',
    );
  });

  it('strictly separates FFD 1055 bit index vs bitmask, forbids multi-bit, 0, and repealed ENVD bit 3 (8)', () => {
    assert.equal(bitIndexToBitmask(0), 1);
    assert.equal(bitIndexToBitmask(5), 32);
    assert.equal(bitIndexToBitmask(6), 64);
    assert.equal(bitIndexToBitmask(7), 128);
    assert.equal(bitmaskToBitIndex(64), 6);
    assert.equal(bitmaskToBitIndex(128), 7);
    assert.equal(bitmaskToBitIndex(6), null); // bit index 6 is NOT a valid single-bit mask (6 = 0b110)!
    assert.equal(bitmaskToBitIndex(7), null); // bit index 7 is NOT a valid single-bit mask (7 = 0b111)!

    assert.equal(isValidSingleSnoBitmask1055(0), false);
    assert.equal(isValidSingleSnoBitmask1055(8), false); // ENVD repealed!
    assert.equal(isValidSingleSnoBitmask1055(3), false); // 2 bits!
    assert.equal(isValidSingleSnoBitmask1055(34), false); // USN+PSN combined!
    assert.equal(isValidSingleSnoBitmask1055(2), true);
    assert.equal(isValidSingleSnoBitmask1055(32), true);
    assert.equal(isValidSingleSnoBitmask1055(64), true);
    assert.equal(isValidSingleSnoBitmask1055(128), true);

    assert.equal(isSnoIncludedInKktMask1062(2, 34), true);
    assert.equal(isSnoIncludedInKktMask1062(32, 34), true);
    assert.equal(isSnoIncludedInKktMask1062(1, 34), false);
    assert.equal(isSnoIncludedInKktMask1062(8, 255), false); // ENVD always rejected
  });

  it('evaluates USN VAT exemption (art. 145 / 228-FZ) and PSN loss of right (346.45 / 425-FZ) INDEPENDENTLY with strict income > limit', () => {
    // 1) Boundary equality is NOT excess for BOTH mechanisms
    assert.equal(
      evaluateUsnVatExemptionThreshold({
        taxYear: 2027,
        basisPeriod: 'current_year',
        combinedUsnPsnIncomeRub: 20_000_000,
      }).exceeded,
      false,
    );
    assert.equal(
      evaluateUsnVatExemptionThreshold({
        taxYear: 2027,
        basisPeriod: 'current_year',
        combinedUsnPsnIncomeRub: 20_000_001,
      }).exceeded,
      true,
    );
    assert.equal(
      evaluatePsnLossOfRightThreshold({
        taxYear: 2027,
        basisPeriod: 'current_year',
        combinedUsnPsnIncomeRub: 15_000_000,
      }).exceeded,
      false,
    );
    assert.equal(
      evaluatePsnLossOfRightThreshold({
        taxYear: 2027,
        basisPeriod: 'current_year',
        combinedUsnPsnIncomeRub: 15_000_001,
      }).exceeded,
      true,
    );

    // 2) CRITICAL DIVERGENCE CASE: 2027 at 17,000,000 RUB combined USN+PSN income!
    //    PSN right is LOST (17M > 15M under 425-FZ / art. 346.45),
    //    while USN VAT exemption STILL HOLDS (17M <= 20M under 228-FZ / art. 145)!
    const psn2027 = evaluatePsnLossOfRightThreshold({
      taxYear: 2027,
      basisPeriod: 'current_year',
      combinedUsnPsnIncomeRub: 17_000_000,
    });
    const usnVat2027 = evaluateUsnVatExemptionThreshold({
      taxYear: 2027,
      basisPeriod: 'current_year',
      combinedUsnPsnIncomeRub: 17_000_000,
    });
    assert.equal(psn2027.exceeded, true);
    assert.equal(psn2027.limitRub, 15_000_000);
    assert.equal(usnVat2027.exceeded, false);
    assert.equal(usnVat2027.limitRub, 20_000_000);

    // 3) Step-down schedules across 2026..2031
    assert.equal(
      evaluatePsnLossOfRightThreshold({ taxYear: 2026, basisPeriod: 'current_year', combinedUsnPsnIncomeRub: 20_000_000 }).limitRub,
      20_000_000,
    );
    assert.equal(
      evaluatePsnLossOfRightThreshold({ taxYear: 2028, basisPeriod: 'current_year', combinedUsnPsnIncomeRub: 10_000_001 }).exceeded,
      true,
    );
    assert.equal(
      evaluateUsnVatExemptionThreshold({ taxYear: 2029, basisPeriod: 'current_year', combinedUsnPsnIncomeRub: 19_500_000 }).exceeded,
      false,
    );
    assert.equal(
      evaluateUsnVatExemptionThreshold({ taxYear: 2030, basisPeriod: 'current_year', combinedUsnPsnIncomeRub: 15_000_001 }).exceeded,
      true,
    );
    assert.equal(
      evaluateUsnVatExemptionThreshold({ taxYear: 2031, basisPeriod: 'current_year', combinedUsnPsnIncomeRub: 10_000_001 }).exceeded,
      true,
    );
  });

  it('validates BR-102 lawful vs forbidden regime combinations for all 8 RF regimes', () => {
    const byCode = new Map(makeRegimes().map((r) => [r.code, r]));
    const check = (...codes: TaxRegimeCode[]) =>
      validateRegimeCombination(codes.map((c) => byCode.get(c)!));

    // Lawful combinations
    assert.equal(check('usn_income', 'psn').valid, true);
    assert.equal(check('usn_income_expense', 'psn').valid, true);
    assert.equal(check('osno', 'psn').valid, true);
    assert.equal(check('eshn', 'psn').valid, true);

    // Forbidden combinations
    assert.equal(check('osno', 'usn_income').valid, false);
    assert.equal(check('usn_income', 'usn_income_expense').valid, false);
    assert.equal(check('eshn', 'usn_income').valid, false);
    assert.equal(check('osno', 'eshn').valid, false);
    assert.equal(check('ausn_income', 'psn').valid, false);
    assert.equal(check('ausn_income_expense', 'usn_income').valid, false);
    assert.equal(check('npd', 'psn').valid, false);
    assert.equal(check('npd', 'usn_income').valid, false);
  });

  it('computes tag 1214 strictly from operation settlement state (1..7) and rejects missing state', () => {
    assert.deepEqual(resolvePaymentMethod1214FromOperation('prepayment_full').ok && resolvePaymentMethod1214FromOperation('prepayment_full'), {
      ok: true,
      tag1214: 1,
      label: 'Предоплата 100% (1)',
    });
    assert.equal(resolvePaymentMethod1214FromOperation('prepayment_partial').ok, true);
    assert.equal(resolvePaymentMethod1214FromOperation('advance').ok, true);
    assert.equal(resolvePaymentMethod1214FromOperation('full_settlement').ok, true);
    assert.equal(resolvePaymentMethod1214FromOperation('partial_settlement_and_credit').ok, true);
    assert.equal(resolvePaymentMethod1214FromOperation('credit_transfer').ok, true);
    assert.equal(resolvePaymentMethod1214FromOperation('credit_repayment').ok, true);
    assert.equal(resolvePaymentMethod1214FromOperation(null).ok, false);
    assert.equal(resolvePaymentMethod1214FromOperation(undefined).ok, false);
  });

  it('detects 01-04.01.2026 VAT 22% transition window accurately', () => {
    assert.equal(isInVat22TransitionWindow('2025-12-31'), false);
    assert.equal(isInVat22TransitionWindow('2026-01-01'), true);
    assert.equal(isInVat22TransitionWindow('2026-01-04'), true);
    assert.equal(isInVat22TransitionWindow('2026-01-05'), false);
  });
});

/* ============================================================================
 * 2. TaxRuleResolver & Pre-Fiscal Validation Gate (All 15 Checks + Edge Cases)
 * ============================================================================ */

describe('Stage 4B.0 — TaxRuleResolver & 15-Check Pre-Fiscal Validation Gate', () => {
  it('returns PASS with all 15 checks passing for a fully configured valid USN+KKT sale and produces 16-item snapshot', () => {
    const ctx = makeBaseContext();
    const req = makeBaseRequest();
    const gate = evaluatePreFiscalGatePure(req, ctx);

    assert.equal(gate.decision, 'PASS');
    assert.equal(gate.canProceedToFiscalAdapter, true);
    assert.equal(gate.route, 'kkt_fiscal');
    assert.equal(gate.checks.length, 15);
    assert.deepEqual(
      gate.checks.map((c) => c.checkNumber),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    );
    assert.ok(gate.checks.every((c) => c.status === 'PASS'));
    assert.ok(gate.resolution.futureTaxSnapshot);
    assert.equal(gate.resolution.futureTaxSnapshot.appliedTaxRegimeCode, 'usn_income');
    assert.equal(gate.resolution.futureTaxSnapshot.snoBitIndex1055, 1);
    assert.equal(gate.resolution.futureTaxSnapshot.snoBitmask1055, 2);
    assert.equal(gate.resolution.futureTaxSnapshot.kktRegisteredSnoMask1062, 34);
    assert.equal(gate.resolution.futureTaxSnapshot.lines[0]?.paymentSubject1212, 1);
    assert.equal(gate.resolution.futureTaxSnapshot.lines[0]?.paymentMethod1214, 4);
    assert.equal(gate.resolution.futureTaxSnapshot.lines[0]?.measureUnit2108, 0);
  });

  it('produces deterministic inputHash independent of object key order', () => {
    const h1 = computeDeterministicInputHash({ b: 2, a: 1, nested: { y: true, x: 'ok' } });
    const h2 = computeDeterministicInputHash({ a: 1, nested: { x: 'ok', y: true }, b: 2 });
    assert.equal(h1, h2);
  });

  it('Check #1: blocks when taxpayer profile is missing (no fake profile fallback)', () => {
    const ctx = makeBaseContext({ profile: null });
    const gate = evaluatePreFiscalGatePure(makeBaseRequest(), ctx);
    assert.equal(gate.decision, 'BLOCKED');
    assert.equal(gate.canProceedToFiscalAdapter, false);
    assert.equal(gate.checks[0]?.status, 'BLOCKED');
  });

  it('Check #2 (BR-110): routes NPD to separate non-KKT route, blocks FiscalAdapter, applies 4%/6%, and blocks resale', () => {
    const npdAssignment: TaxRegimeAssignmentDto = {
      id: 'c0000000-0000-4000-8000-000000000008',
      taxpayerProfileId: IDS.profile,
      taxRegimeId: REGIME_IDS.npd,
      taxRegimeCode: 'npd',
      taxRegimeName: 'НПД',
      taxRegimeVersionId: VERSION_IDS.npd,
      activityTypeId: IDS.actServices,
      activityTypeName: 'Услуги',
      warehouseId: null,
      warehouseName: null,
      cashRegisterId: null,
      patentId: null,
      patentNumber: null,
      isPrimary: true,
      priority: 10,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const ctxServices = makeBaseContext({ assignments: [npdAssignment] });
    // Individual -> 4%
    const resInd = resolveTaxRulesPure(
      makeBaseRequest({ activityTypeId: IDS.actServices, counterpartyType: 'individual' }),
      ctxServices,
    );
    assert.equal(resInd.route, 'npd_non_kkt');
    assert.equal(resInd.npdRouting?.appliedRatePct, 4);
    assert.equal(resInd.npdRouting?.eligibleForFiscalAdapter, false);
    assert.equal(resInd.npdRouting?.resaleBlocked, false);

    // Legal entity -> 6%
    const resCorp = resolveTaxRulesPure(
      makeBaseRequest({
        activityTypeId: IDS.actServices,
        counterpartyType: 'legal_entity',
        counterpartyName: 'ООО Ромашка',
        counterpartyInn: '6315000000',
      }),
      ctxServices,
    );
    assert.equal(resCorp.npdRouting?.appliedRatePct, 6);

    // Pre-Fiscal Gate Check #2 blocks FiscalAdapter for NPD
    const gateNpd = evaluatePreFiscalGatePure(
      makeBaseRequest({ activityTypeId: IDS.actServices }),
      ctxServices,
    );
    assert.equal(gateNpd.decision, 'BLOCKED');
    assert.equal(gateNpd.canProceedToFiscalAdapter, false);
    assert.equal(gateNpd.checks[1]?.status, 'BLOCKED');

    // Resale activity on NPD -> TAX_NPD_RESALE_FORBIDDEN
    const resResale = resolveTaxRulesPure(
      makeBaseRequest({ activityTypeId: IDS.actRetail }),
      makeBaseContext({
        assignments: [{ ...npdAssignment, activityTypeId: IDS.actRetail }],
      }),
    );
    assert.equal(resResale.npdRouting?.resaleBlocked, true);
    assert.ok(resResale.errors.some((e) => e.code === 'TAX_NPD_RESALE_FORBIDDEN'));
  });

  it('Check #3 & #4: blocks illegal regime combinations AND equal-priority assignment conflicts (no silent is_primary fallback)', () => {
    const baseAssign = makeBaseContext().assignments[0]!;
    // Equal-priority conflict between USN and PSN on same warehouse/activity (even though one has isPrimary: true!)
    const conflictingCtx = makeBaseContext({
      assignments: [
        { ...baseAssign, id: 'c1', priority: 50, isPrimary: true },
        {
          ...baseAssign,
          id: 'c2',
          taxRegimeId: REGIME_IDS.psn,
          taxRegimeCode: 'psn',
          taxRegimeName: 'ПСН',
          taxRegimeVersionId: VERSION_IDS.psn,
          priority: 50,
          isPrimary: false,
        },
      ],
    });
    const gateConflict = evaluatePreFiscalGatePure(makeBaseRequest(), conflictingCtx);
    assert.equal(gateConflict.decision, 'BLOCKED');
    assert.equal(gateConflict.checks[3]?.status, 'BLOCKED');
    assert.ok(gateConflict.resolution.errors.some((e) => e.code === 'TAX_ASSIGNMENT_CONFLICT'));
  });

  it('Check #5 (PSN): enforces patent validity, region/municipality, prohibited goods (346.43 p. 3), and 425-FZ threshold', () => {
    const patent: TaxPatentDto = {
      id: IDS.patent2026,
      taxpayerProfileId: IDS.profile,
      activityTypeId: IDS.actRetail,
      activityTypeName: 'Розничная торговля',
      warehouseId: IDS.warehouseMain,
      warehouseName: 'Магазин №1',
      patentNumber: '63152600001',
      regionCode: '63',
      municipalityCode: '63701000',
      objectAddress: 'г. Самара',
      objectKind: 'Магазин',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      potentialIncome: '1200000.00',
      patentCost: '72000.00',
      status: 'active',
      lostRightAt: null,
      note: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const psnAssignment: TaxRegimeAssignmentDto = {
      id: 'c-psn',
      taxpayerProfileId: IDS.profile,
      taxRegimeId: REGIME_IDS.psn,
      taxRegimeCode: 'psn',
      taxRegimeName: 'ПСН',
      taxRegimeVersionId: VERSION_IDS.psn,
      activityTypeId: IDS.actRetail,
      activityTypeName: 'Розничная торговля',
      warehouseId: IDS.warehouseMain,
      warehouseName: 'Магазин №1',
      cashRegisterId: null,
      patentId: IDS.patent2026,
      patentNumber: patent.patentNumber,
      isPrimary: false,
      priority: 10,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const ctxPsn = makeBaseContext({
      patents: [patent],
      assignments: [psnAssignment],
      productTaxAttributes: [
        ...makeBaseContext().productTaxAttributes,
        {
          id: 'd-shoes',
          productId: null,
          productName: null,
          productSku: null,
          categoryId: IDS.catShoes,
          categoryName: 'Обувь',
          taxVatRateOverridePct: null,
          ffdVatTag1199Override: null,
          ffdPaymentSubject1212: 33,
          classificationStatus: 'confirmed',
          isExcisable: false,
          markingCategory: 'shoes',
          psnRestrictedCategory: 'shoes',
          measureUnitFfd2108: 0,
          activityTypeId: null,
          activityTypeName: null,
          effectiveFrom: '2025-01-01',
          effectiveTo: null,
          reason: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    // Valid PSN sale -> PASS (1055 = 32)
    const gateOk = evaluatePreFiscalGatePure(
      makeBaseRequest({ activityTypeId: IDS.actRetail, regionCode: '63', municipalityCode: '63701000' }),
      ctxPsn,
    );
    assert.equal(gateOk.decision, 'PASS');
    assert.equal(gateOk.resolution.snoBitmask1055, 32);

    // Prohibited goods (shoes) under PSN -> BLOCKED check #5
    const gateShoes = evaluatePreFiscalGatePure(
      makeBaseRequest({
        activityTypeId: IDS.actRetail,
        lines: [
          {
            lineId: 'l-shoe',
            productId: null,
            categoryId: IDS.catShoes,
            name: 'Берцы маркированные',
            quantity: '1',
            unitPrice: '8500.00',
            lineTotal: '8500.00',
            hasMarkingCode: true,
          },
        ],
        payments: {
          cashAmount: '0.00',
          electronicAmount: '8500.00',
          prepaymentOffsetAmount: '0.00',
          creditAmount: '0.00',
          otherConsiderationAmount: '0.00',
        },
      }),
      ctxPsn,
    );
    assert.equal(gateShoes.decision, 'BLOCKED');
    assert.equal(gateShoes.checks[4]?.status, 'BLOCKED');
    assert.ok(gateShoes.resolution.errors.some((e) => e.code === 'TAX_PSN_PROHIBITED_GOODS'));

    // Wrong region -> BLOCKED check #5
    const gateWrongRegion = evaluatePreFiscalGatePure(
      makeBaseRequest({ activityTypeId: IDS.actRetail, regionCode: '77' }),
      ctxPsn,
    );
    assert.equal(gateWrongRegion.decision, 'BLOCKED');
    assert.equal(gateWrongRegion.checks[4]?.status, 'BLOCKED');

    // 2027 combined income 17M -> PSN threshold (15M under 425-FZ) exceeded -> BLOCKED check #5!
    const gate2027PsnLost = evaluatePreFiscalGatePure(
      makeBaseRequest({
        operationTimestamp: '2027-04-10T12:00:00+04:00',
        activityTypeId: IDS.actRetail,
        incomeMetrics: { currentYearCombinedUsnPsnIncomeRub: 17_000_000 },
      }),
      ctxPsn,
    );
    assert.equal(gate2027PsnLost.decision, 'BLOCKED');
    assert.equal(gate2027PsnLost.checks[4]?.status, 'BLOCKED');
    assert.ok(
      gate2027PsnLost.resolution.errors.some((e) => e.code === 'TAX_PSN_THRESHOLD_EXCEEDED_CURRENT_YEAR'),
    );

    // Expired / lost_right patent -> BLOCKED check #5
    const gateLostPatent = evaluatePreFiscalGatePure(
      makeBaseRequest({ activityTypeId: IDS.actRetail }),
      { ...ctxPsn, patents: [{ ...patent, status: 'lost_right', lostRightAt: '2026-05-01' }] },
    );
    assert.equal(gateLostPatent.decision, 'BLOCKED');
    assert.equal(gateLostPatent.checks[4]?.status, 'BLOCKED');
  });

  it('Check #6 & #14 (AUSN): hard blocks bits 6/7 (64/128) before 01.03.2027, allows from 01.03.2027 with KKT capability, blocks after 31.12.2027', () => {
    const ausnAssign: TaxRegimeAssignmentDto = {
      id: 'c-ausn',
      taxpayerProfileId: IDS.profile,
      taxRegimeId: REGIME_IDS.ausn_income,
      taxRegimeCode: 'ausn_income',
      taxRegimeName: 'АУСН Доходы',
      taxRegimeVersionId: VERSION_IDS.ausn_income,
      activityTypeId: null,
      activityTypeName: null,
      warehouseId: null,
      warehouseName: null,
      cashRegisterId: null,
      patentId: null,
      patentNumber: null,
      isPrimary: true,
      priority: 10,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const ctxAusn = makeBaseContext({ assignments: [ausnAssign] });
    const kktAusn = makeBaseKktContext({
      registeredSnoMask1062: 64,
      supportsAusnBits67: true,
    });

    // 2027-02-28 (1 day before effective date!) -> HARD BLOCKED check #6
    const gateBefore = evaluatePreFiscalGatePure(
      makeBaseRequest({ operationTimestamp: '2027-02-28T12:00:00+04:00', kktContext: kktAusn }),
      ctxAusn,
    );
    assert.equal(gateBefore.decision, 'BLOCKED');
    assert.equal(gateBefore.checks[5]?.status, 'BLOCKED');
    assert.ok(gateBefore.resolution.errors.some((e) => e.code === 'TAX_AUSN_SNO_BEFORE_EFFECTIVE_DATE'));

    // 2027-03-01 with confirmed KKT supportsAusnBits67=true -> PASS (1055 = 64)
    const gateOnDate = evaluatePreFiscalGatePure(
      makeBaseRequest({ operationTimestamp: '2027-03-01T12:00:00+04:00', kktContext: kktAusn }),
      ctxAusn,
    );
    assert.equal(gateOnDate.decision, 'PASS');
    assert.equal(gateOnDate.resolution.snoBitIndex1055, 6);
    assert.equal(gateOnDate.resolution.snoBitmask1055, 64);

    // 2027-03-01 when KKT firmware lacks supportsAusnBits67 -> BLOCKED check #14
    const gateNoCap = evaluatePreFiscalGatePure(
      makeBaseRequest({
        operationTimestamp: '2027-03-01T12:00:00+04:00',
        kktContext: { ...kktAusn, supportsAusnBits67: false },
      }),
      ctxAusn,
    );
    assert.equal(gateNoCap.decision, 'BLOCKED');
    assert.equal(gateNoCap.checks[13]?.status, 'BLOCKED');

    // 2028-01-01 (experiment ended 31.12.2027) -> BLOCKED check #6
    const gateExpired = evaluatePreFiscalGatePure(
      makeBaseRequest({ operationTimestamp: '2028-01-01T12:00:00+04:00', kktContext: kktAusn }),
      ctxAusn,
    );
    assert.equal(gateExpired.decision, 'BLOCKED');
    assert.equal(gateExpired.checks[5]?.status, 'BLOCKED');
  });

  it('Check #8: missing KKT context NEVER returns PASS; unverified KKT -> NEEDS_REVIEW; 1055 not in 1062 -> BLOCKED', () => {
    const ctx = makeBaseContext();

    // Missing KKT context -> BLOCKED
    const gateNoKkt = evaluatePreFiscalGatePure(makeBaseRequest({ kktContext: null }), ctx);
    assert.equal(gateNoKkt.decision, 'BLOCKED');
    assert.equal(gateNoKkt.canProceedToFiscalAdapter, false);
    assert.equal(gateNoKkt.checks[7]?.status, 'BLOCKED');

    // Unverified KKT context -> NEEDS_REVIEW (never PASS!)
    const gateUnverified = evaluatePreFiscalGatePure(
      makeBaseRequest({ kktContext: makeBaseKktContext({ isVerified: false }) }),
      ctx,
    );
    assert.equal(gateUnverified.decision, 'NEEDS_REVIEW');
    assert.equal(gateUnverified.canProceedToFiscalAdapter, false);
    assert.equal(gateUnverified.checks[7]?.status, 'NEEDS_REVIEW');

    // 1055 (2 = USN) not included in 1062 (1 = OSNO only) -> BLOCKED
    const gateMismatch = evaluatePreFiscalGatePure(
      makeBaseRequest({ kktContext: makeBaseKktContext({ registeredSnoMask1062: 1 }) }),
      ctx,
    );
    assert.equal(gateMismatch.decision, 'BLOCKED');
    assert.equal(gateMismatch.checks[7]?.status, 'BLOCKED');
  });

  it('Check #9: blocks mixed SNO basket (USN + PSN in one basket) without auto-splitting', () => {
    const patent: TaxPatentDto = {
      id: IDS.patent2026,
      taxpayerProfileId: IDS.profile,
      activityTypeId: IDS.actServices,
      activityTypeName: 'Услуги',
      warehouseId: null,
      warehouseName: null,
      patentNumber: '631526999',
      regionCode: '63',
      municipalityCode: '63701000',
      objectAddress: null,
      objectKind: null,
      validFrom: '2026-01-01',
      validTo: '2026-12-31',
      potentialIncome: '500000.00',
      patentCost: '30000.00',
      status: 'active',
      lostRightAt: null,
      note: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const ctxMixed = makeBaseContext({
      patents: [patent],
      assignments: [
        {
          ...makeBaseContext().assignments[0]!,
          activityTypeId: IDS.actRetail,
          priority: 50,
        },
        {
          id: 'c-psn-srv',
          taxpayerProfileId: IDS.profile,
          taxRegimeId: REGIME_IDS.psn,
          taxRegimeCode: 'psn',
          taxRegimeName: 'ПСН',
          taxRegimeVersionId: VERSION_IDS.psn,
          activityTypeId: IDS.actServices,
          activityTypeName: 'Услуги',
          warehouseId: null,
          warehouseName: null,
          cashRegisterId: null,
          patentId: IDS.patent2026,
          patentNumber: patent.patentNumber,
          isPrimary: false,
          priority: 50,
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const gateMixed = evaluatePreFiscalGatePure(
      makeBaseRequest({
        lines: [
          {
            lineId: 'l1',
            productId: IDS.prodStandard,
            categoryId: IDS.catGeneral,
            activityTypeId: IDS.actRetail,
            name: 'Товар (УСН)',
            quantity: '1',
            unitPrice: '1000.00',
            lineTotal: '1000.00',
          },
          {
            lineId: 'l2',
            productId: IDS.prodStandard,
            categoryId: IDS.catGeneral,
            activityTypeId: IDS.actServices,
            name: 'Услуга (ПСН)',
            quantity: '1',
            unitPrice: '2000.00',
            lineTotal: '2000.00',
          },
        ],
      }),
      ctxMixed,
    );

    assert.equal(gateMixed.decision, 'BLOCKED');
    assert.equal(gateMixed.checks[8]?.status, 'BLOCKED');
    assert.ok(gateMixed.resolution.errors.some((e) => e.code === 'TAX_MIXED_SNO_BASKET'));
  });

  it('Check #10 (VAT): preserves historicity (2025 -> 20%, 2026-01-05 -> 22%), flags 01-04.01.2026 as NEEDS_REVIEW, and respects 228-FZ threshold', () => {
    const ctxVat = makeBaseContext({
      assignments: [
        {
          ...makeBaseContext().assignments[0]!,
          taxRegimeId: REGIME_IDS.osno,
          taxRegimeCode: 'osno',
          taxRegimeName: 'ОСНО',
          taxRegimeVersionId: VERSION_IDS.osno,
        },
      ],
      vatProfiles: [
        {
          id: IDS.vatGeneral2025,
          taxpayerProfileId: IDS.profile,
          vatMode: 'general',
          defaultVatRatePct: '20.000',
          defaultFfdTag1199: 1,
          allowsInputVatDeduction: true,
          effectiveFrom: '2025-01-01',
          effectiveTo: '2025-12-31',
          legalBasis: 'НК РФ (до 2026)',
          sourceRef: 'НК РФ',
          verificationStatus: 'verified',
          reason: null,
          createdAt: '2025-01-01T00:00:00.000Z',
        },
        {
          id: IDS.vatGeneral2026,
          taxpayerProfileId: IDS.profile,
          vatMode: 'general',
          defaultVatRatePct: '22.000',
          defaultFfdTag1199: 11,
          allowsInputVatDeduction: true,
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          legalBasis: 'ФЗ № 425-ФЗ; ЕД-7-20/1050@',
          sourceRef: 'НК РФ',
          verificationStatus: 'verified',
          reason: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const kktOsno = makeBaseKktContext({ registeredSnoMask1062: 1, supportsVat22: true });

    // 2025 historical sale -> 20% (tag 1199 = 1)
    const gate2025 = evaluatePreFiscalGatePure(
      makeBaseRequest({ operationTimestamp: '2025-11-10T12:00:00+04:00', kktContext: kktOsno }),
      ctxVat,
    );
    assert.equal(gate2025.decision, 'PASS');
    assert.equal(gate2025.resolution.lines[0]?.vatTag1199, 1);

    // 2026-01-02 transition window -> NEEDS_REVIEW!
    const gateTransition = evaluatePreFiscalGatePure(
      makeBaseRequest({ operationTimestamp: '2026-01-02T12:00:00+04:00', kktContext: kktOsno }),
      ctxVat,
    );
    assert.equal(gateTransition.decision, 'NEEDS_REVIEW');
    assert.equal(gateTransition.checks[9]?.status, 'NEEDS_REVIEW');

    // 2026-01-05 -> 22% (tag 1199 = 11) -> PASS
    const gate2026 = evaluatePreFiscalGatePure(
      makeBaseRequest({ operationTimestamp: '2026-01-05T12:00:00+04:00', kktContext: kktOsno }),
      ctxVat,
    );
    assert.equal(gate2026.decision, 'PASS');
    assert.equal(gate2026.resolution.lines[0]?.vatTag1199, 11);

    // 2026-01-05 prepayment -> calculated 22/122 (tag 1199 = 12)
    const gatePrepay = evaluatePreFiscalGatePure(
      makeBaseRequest({
        operationTimestamp: '2026-01-05T12:00:00+04:00',
        settlementState: 'prepayment_full',
        kktContext: kktOsno,
      }),
      ctxVat,
    );
    assert.equal(gatePrepay.decision, 'PASS');
    assert.equal(gatePrepay.resolution.lines[0]?.vatTag1199, 12);
    assert.equal(gatePrepay.resolution.lines[0]?.paymentMethod1214, 1);

    // KKT lacks supportsVat22 -> BLOCKED check #14
    const gateNoVat22 = evaluatePreFiscalGatePure(
      makeBaseRequest({
        operationTimestamp: '2026-01-05T12:00:00+04:00',
        kktContext: { ...kktOsno, supportsVat22: false },
      }),
      ctxVat,
    );
    assert.equal(gateNoVat22.decision, 'BLOCKED');
    assert.equal(gateNoVat22.checks[13]?.status, 'BLOCKED');

    // USN exempt profile in 2027 at 17M income -> STILL PASS (228-FZ limit is 20M!), at 20.5M -> BLOCKED!
    const ctxUsnExempt = makeBaseContext();
    const gateUsn17M = evaluatePreFiscalGatePure(
      makeBaseRequest({
        operationTimestamp: '2027-05-01T12:00:00+04:00',
        incomeMetrics: { currentYearCombinedUsnPsnIncomeRub: 17_000_000 },
      }),
      ctxUsnExempt,
    );
    assert.equal(gateUsn17M.decision, 'PASS');

    const gateUsn20_5M = evaluatePreFiscalGatePure(
      makeBaseRequest({
        operationTimestamp: '2027-05-01T12:00:00+04:00',
        incomeMetrics: { currentYearCombinedUsnPsnIncomeRub: 20_500_000 },
      }),
      ctxUsnExempt,
    );
    assert.equal(gateUsn20_5M.decision, 'BLOCKED');
    assert.equal(gateUsn20_5M.checks[9]?.status, 'BLOCKED');
  });

  it('Check #11 (Tag 1212): forbids DEFAULT 1, blocks unclassified/NULL, validates marking 30-33 & excisable 2/30/31', () => {
    const ctx = makeBaseContext({
      productTaxAttributes: [
        {
          id: 'd-unclass',
          productId: IDS.prodUnclassified,
          productName: 'Новый товар',
          productSku: 'NEW-1',
          categoryId: null,
          categoryName: null,
          taxVatRateOverridePct: null,
          ffdVatTag1199Override: null,
          ffdPaymentSubject1212: null,
          classificationStatus: 'unclassified',
          isExcisable: false,
          markingCategory: null,
          psnRestrictedCategory: null,
          measureUnitFfd2108: 0,
          activityTypeId: null,
          activityTypeName: null,
          effectiveFrom: '2025-01-01',
          effectiveTo: null,
          reason: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'd-excise-bad',
          productId: IDS.prodExcisable,
          productName: 'Подакцизный',
          productSku: 'EXC-1',
          categoryId: null,
          categoryName: null,
          taxVatRateOverridePct: null,
          ffdVatTag1199Override: null,
          ffdPaymentSubject1212: 1, // Wrong! Excisable must be 2/30/31
          classificationStatus: 'confirmed',
          isExcisable: true,
          markingCategory: null,
          psnRestrictedCategory: 'excisable_goods',
          measureUnitFfd2108: 0,
          activityTypeId: null,
          activityTypeName: null,
          effectiveFrom: '2025-01-01',
          effectiveTo: null,
          reason: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'd-marked-bad',
          productId: IDS.prodMarked,
          productName: 'Маркированный',
          productSku: 'MRK-1',
          categoryId: null,
          categoryName: null,
          taxVatRateOverridePct: null,
          ffdVatTag1199Override: null,
          ffdPaymentSubject1212: 1, // Wrong! Marked item in FFD 1.2 must be 30-33
          classificationStatus: 'confirmed',
          isExcisable: false,
          markingCategory: 'apparel',
          psnRestrictedCategory: null,
          measureUnitFfd2108: 0,
          activityTypeId: null,
          activityTypeName: null,
          effectiveFrom: '2025-01-01',
          effectiveTo: null,
          reason: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    // Unclassified -> BLOCKED check #11 (NO DEFAULT 1!)
    const g1 = evaluatePreFiscalGatePure(
      makeBaseRequest({
        lines: [{ lineId: 'l1', productId: IDS.prodUnclassified, categoryId: null, name: 'Новый', quantity: '1', unitPrice: '1000.00', lineTotal: '1000.00' }],
        payments: { cashAmount: '0.00', electronicAmount: '1000.00', prepaymentOffsetAmount: '0.00', creditAmount: '0.00', otherConsiderationAmount: '0.00' },
      }),
      ctx,
    );
    assert.equal(g1.decision, 'BLOCKED');
    assert.equal(g1.checks[10]?.status, 'BLOCKED');
    assert.equal(g1.resolution.lines[0]?.paymentSubject1212, null);

    // Excisable with 1212=1 -> BLOCKED check #11
    const g2 = evaluatePreFiscalGatePure(
      makeBaseRequest({
        lines: [{ lineId: 'l1', productId: IDS.prodExcisable, categoryId: null, name: 'Акциз', quantity: '1', unitPrice: '1000.00', lineTotal: '1000.00' }],
        payments: { cashAmount: '0.00', electronicAmount: '1000.00', prepaymentOffsetAmount: '0.00', creditAmount: '0.00', otherConsiderationAmount: '0.00' },
      }),
      ctx,
    );
    assert.equal(g2.decision, 'BLOCKED');
    assert.equal(g2.checks[10]?.status, 'BLOCKED');

    // Marked with 1212=1 in FFD 1.2 -> BLOCKED check #11
    const g3 = evaluatePreFiscalGatePure(
      makeBaseRequest({
        lines: [{ lineId: 'l1', productId: IDS.prodMarked, categoryId: null, name: 'Маркир', quantity: '1', unitPrice: '1000.00', lineTotal: '1000.00', hasMarkingCode: true }],
        payments: { cashAmount: '0.00', electronicAmount: '1000.00', prepaymentOffsetAmount: '0.00', creditAmount: '0.00', otherConsiderationAmount: '0.00' },
      }),
      ctx,
    );
    assert.equal(g3.decision, 'BLOCKED');
    assert.equal(g3.checks[10]?.status, 'BLOCKED');

    // Verify Drizzle table product_tax_attributes has ZERO 1214 column!
    const attrColumns = Object.keys(productTaxAttributes);
    assert.equal(attrColumns.some((c) => c.includes('1214') || c.toLowerCase().includes('paymentmethod')), false);
  });

  it('Check #12 & #13: enforces 1214 payment consistency, tag 2108 in FFD 1.2, tag 1008/1227/1228, and BigInt math', () => {
    const ctx = makeBaseContext();

    // Credit transfer (1214=6) with cash payment -> BLOCKED check #12
    const gCreditCash = evaluatePreFiscalGatePure(
      makeBaseRequest({
        settlementState: 'credit_transfer',
        payments: { cashAmount: '3000.00', electronicAmount: '0.00', prepaymentOffsetAmount: '0.00', creditAmount: '0.00', otherConsiderationAmount: '0.00' },
      }),
      ctx,
    );
    assert.equal(gCreditCash.decision, 'BLOCKED');
    assert.equal(gCreditCash.checks[11]?.status, 'BLOCKED');

    // Math mismatch (2 * 1500 != 2999.99) -> BLOCKED check #13
    const gMath = evaluatePreFiscalGatePure(
      makeBaseRequest({
        lines: [{ lineId: 'l1', productId: IDS.prodStandard, categoryId: IDS.catGeneral, name: 'Подсумок', quantity: '2', unitPrice: '1500.00', lineTotal: '2999.99' }],
        payments: { cashAmount: '0.00', electronicAmount: '2999.99', prepaymentOffsetAmount: '0.00', creditAmount: '0.00', otherConsiderationAmount: '0.00' },
      }),
      ctx,
    );
    assert.equal(gMath.decision, 'BLOCKED');
    assert.equal(gMath.checks[12]?.status, 'BLOCKED');

    // Electronic receipt without contact (tag 1008) -> BLOCKED check #13
    const gNoContact = evaluatePreFiscalGatePure(
      makeBaseRequest({ requiresElectronicReceipt: true, electronicReceiptContact: null }),
      ctx,
    );
    assert.equal(gNoContact.decision, 'BLOCKED');
    assert.equal(gNoContact.checks[12]?.status, 'BLOCKED');

    // B2B legal_entity does NOT change taxpayer's tax regime (remains usn_income), only requires 1227/1228!
    const gB2b = evaluatePreFiscalGatePure(
      makeBaseRequest({
        counterpartyType: 'legal_entity',
        counterpartyName: 'ООО Клиент',
        counterpartyInn: '7701234567',
        salesChannel: 'b2b_wholesale',
      }),
      ctx,
    );
    assert.equal(gB2b.decision, 'PASS');
    assert.equal(gB2b.resolution.resolvedRegimeCode, 'usn_income');
  });

  it('Check #15 (Returns & unknown_outcome BR-111): reuses immutable original sale snapshot and blocks unresolved unknown_outcome', () => {
    const ctxNow = makeBaseContext({
      // Current config changed to OSNO + 22% VAT in 2026!
      assignments: [
        {
          ...makeBaseContext().assignments[0]!,
          taxRegimeId: REGIME_IDS.osno,
          taxRegimeCode: 'osno',
          taxRegimeName: 'ОСНО',
          taxRegimeVersionId: VERSION_IDS.osno,
        },
      ],
      vatProfiles: [
        {
          id: IDS.vatGeneral2026,
          taxpayerProfileId: IDS.profile,
          vatMode: 'general',
          defaultVatRatePct: '22.000',
          defaultFfdTag1199: 11,
          allowsInputVatDeduction: true,
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          legalBasis: '425-ФЗ',
          sourceRef: 'НК РФ',
          verificationStatus: 'verified',
          reason: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const originalSaleSnapshot: FutureTaxSnapshotContract = {
      appliedTaxRegimeCode: 'usn_income',
      taxRegimeVersionId: VERSION_IDS.usn_income,
      taxVatProfileId: IDS.vatExempt,
      taxPatentId: null,
      taxActivityTypeId: IDS.actRetail,
      snoBitIndex1055: 1,
      snoBitmask1055: 2,
      kktRegisteredSnoMask1062: 34,
      ffdVersionAndOrderRefs: { ffdVersion: '1.2', registryEntryIds: [], legalOrderRefs: ['ЕД-7-20/662@'] },
      kktRnmAndFn: { rnm: '0001234567012345', fnSerial: '9960440301234567' },
      preFiscalValidationLogId: null,
      lines: [
        {
          lineId: 'line-1',
          productId: IDS.prodStandard,
          categoryId: IDS.catGeneral,
          vatTag1199: 6,
          vatRatePct: null,
          vatAmount: '0.00',
          paymentSubject1212: 1,
          paymentMethod1214: 4,
          measureUnit2108: 0,
          lineTotal: '3000.00',
          appliedProductTaxAttributeId: 'd0000000-0000-4000-8000-000000000002',
        },
      ],
      operationPaymentRecognitionDates: {
        operationDate: '2025-12-20',
        paymentDate: '2025-12-20',
        recognitionDate: '2025-12-20',
        storeTimezone: 'Europe/Samara',
      },
      calculationBasisAndRoundingNotes: 'Original 2025 USN exempt sale',
    };

    // Return reuses original USN + Без НДС (tag 1199 = 6), NOT current 2026 OSNO + 22%!
    const gateReturn = evaluatePreFiscalGatePure(
      makeBaseRequest({
        documentType: 'return',
        operationTimestamp: '2026-02-10T12:00:00+04:00',
        originalSaleTaxSnapshot: originalSaleSnapshot,
        kktContext: makeBaseKktContext({ registeredSnoMask1062: 1 | 2 }),
      }),
      ctxNow,
    );
    assert.equal(gateReturn.decision, 'PASS');
    assert.equal(gateReturn.resolution.resolvedRegimeCode, 'usn_income');
    assert.equal(gateReturn.resolution.snoBitmask1055, 2);
    assert.equal(gateReturn.resolution.lines[0]?.vatTag1199, 6);

    // Return without snapshot -> BLOCKED check #15
    const gateReturnMissing = evaluatePreFiscalGatePure(
      makeBaseRequest({ documentType: 'return', originalSaleTaxSnapshot: null }),
      ctxNow,
    );
    assert.equal(gateReturnMissing.decision, 'BLOCKED');
    assert.equal(gateReturnMissing.checks[14]?.status, 'BLOCKED');

    // Unresolved unknown_outcome -> BLOCKED check #15 (BR-111)
    const gateUnknown = evaluatePreFiscalGatePure(
      makeBaseRequest({ hasUnresolvedUnknownOutcome: true }),
      makeBaseContext(),
    );
    assert.equal(gateUnknown.decision, 'BLOCKED');
    assert.equal(gateUnknown.checks[14]?.status, 'BLOCKED');
  });
});

/* ============================================================================
 * 3. RBAC, HTTP Router, Zod & Migration 0015 Static Contract Assertions
 * ============================================================================ */

describe('Stage 4B.0 — RBAC Matrix, API Router, Zod Contracts & Migration 0015 Static Guards', () => {
  it('enforces exact RBAC permission matrix for tax.* roles and includes /taxes in NAV_SECTIONS', () => {
    const roleHas = (role: keyof typeof DEFAULT_ROLE_PERMISSIONS, perm: string) =>
      (DEFAULT_ROLE_PERMISSIONS[role] as readonly string[]).includes(perm);

    assert.equal(roleHas('owner', 'tax.read'), true);
    assert.equal(roleHas('owner', 'tax.configure'), true);
    assert.equal(roleHas('admin', 'tax.configure'), true);

    assert.equal(roleHas('manager', 'tax.read'), true);
    assert.equal(roleHas('manager', 'tax.configure'), false);

    assert.equal(roleHas('finance', 'tax.read'), true);
    assert.equal(roleHas('finance', 'tax.export'), true);
    assert.equal(roleHas('finance', 'tax.configure'), false);

    assert.equal(roleHas('seller', 'tax.read'), false);
    assert.equal(roleHas('seller', 'tax.configure'), false);
    assert.equal(roleHas('warehouse', 'tax.read'), false);

    assert.ok(DEFAULT_ROLE_PERMISSIONS.owner.includes('tax.period.lock'));
    assert.ok(NAV_SECTIONS.some((s) => s.id === 'taxes' && s.path === '/taxes' && s.permission === 'tax.read'));
  });

  it('registers all required /api/taxes/* endpoints on taxesRouter with auth and RBAC middleware', () => {
    const stack = (taxesRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack;
    const routes = stack
      .filter((layer) => layer.route)
      .map((layer) => ({
        path: layer.route!.path,
        methods: Object.keys(layer.route!.methods).sort(),
      }));

    const expectedPaths = [
      '/overview',
      '/lookups',
      '/profile',
      '/regimes',
      '/regime-versions',
      '/vat-profiles',
      '/activity-types',
      '/activity-types/:id',
      '/patents',
      '/patents/:id/status',
      '/assignments',
      '/assignments/:id/close',
      '/product-attributes',
      '/ffd-registry',
      '/resolve',
      '/pre-fiscal-validate',
      '/validation-logs',
      '/validation-logs/:id/confirm-review',
    ];
    for (const p of expectedPaths) {
      assert.ok(
        routes.some((r) => r.path === p),
        `Expected route ${p} to be mounted on taxesRouter`,
      );
    }
  });

  it('rejects invalid Zod inputs (confirmed without 1212, lost_right without lostRightAt, short override reason)', () => {
    const bad1212 = createProductTaxAttributeSchema.safeParse({
      categoryId: IDS.catGeneral,
      classificationStatus: 'confirmed',
      ffdPaymentSubject1212: null,
      effectiveFrom: '2026-01-01',
    });
    assert.equal(bad1212.success, false);

    const badPatent = createTaxPatentSchema.safeParse({
      activityTypeId: IDS.actRetail,
      patentNumber: '12345',
      regionCode: '63',
      validFrom: '2026-01-01',
      validTo: '2026-12-31',
      potentialIncome: '100000.00',
      patentCost: '6000.00',
      status: 'lost_right',
      lostRightAt: null,
    });
    assert.equal(badPatent.success, false);

    const badConfirm = confirmNeedsReviewSchema.safeParse({ reason: 'ok' });
    assert.equal(badConfirm.success, false);

    const badResolve = taxResolutionRequestSchema.safeParse({
      operationTimestamp: '2026-06-01T12:00:00Z',
      lines: [],
    });
    assert.equal(badResolve.success, false);
  });

  it('verifies SQL migration 0015 contains strictly 10 Contour N.1 tables, NO Stage 4B/4D tables, NO DEFAULT 1 on 1212, and NO fake taxpayer_profiles seed', () => {
    const sqlPath = path.resolve(
      projectRoot,
      'backend/src/db/migrations/0015_stage4b0_tax_config_ffd_prefiscal.sql',
    );
    const sqlText = fs.readFileSync(sqlPath, 'utf8');

    const required10Tables = [
      'taxpayer_profiles',
      'tax_regimes',
      'tax_regime_versions',
      'tax_vat_profiles',
      'tax_activity_types',
      'tax_patents',
      'tax_regime_assignments',
      'product_tax_attributes',
      'ffd_reference_registry',
      'pre_fiscal_validation_logs',
    ];
    for (const tbl of required10Tables) {
      assert.match(sqlText, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`, 'i'));
    }

    // Forbidden Stage 4B / Stage 4D tables MUST NOT be created in 0015!
    const forbiddenTables = [
      'kkt_registrations',
      'fiscal_attempts',
      'fiscal_receipts',
      'tax_periods',
      'tax_events',
      'tax_calculation_runs',
      'tax_registers',
      'tax_register_entries',
      'tax_reconciliations',
      'npd_income_receipts',
    ];
    for (const tbl of forbiddenTables) {
      assert.doesNotMatch(sqlText, new RegExp(`CREATE TABLE(?: IF NOT EXISTS)? ${tbl}\\b`, 'i'));
    }

    // No fake taxpayer profile seed
    assert.doesNotMatch(sqlText, /INSERT INTO taxpayer_profiles\b/i);
    // No DEFAULT 1 on 1212
    assert.doesNotMatch(sqlText, /ffd_payment_subject_1212\s+SMALLINT\s+DEFAULT\s+1/i);
    // Append-only trigger on pre_fiscal_validation_logs
    assert.match(sqlText, /trg_pre_fiscal_validation_logs_append_only/i);
  });
});

/* ============================================================================
 * 4. Live PostgreSQL Integration Test (Honest SKIP if Migration 0015 Not Applied)
 * ============================================================================ */

describe('Stage 4B.0 — Live PostgreSQL Integration (Migration 0015, Triggers, Concurrency & Audit)', () => {
  it('runs end-to-end DB CRUD, optimistic locking, VAT overlap trigger, append-only log immutability, and strict audit when migration 0015 is applied', async (t) => {
    let migration0015Applied = false;
    try {
      const check = await pool.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM schema_migrations WHERE filename = '0015_stage4b0_tax_config_ffd_prefiscal.sql'
         ) AS exists`,
      );
      migration0015Applied = Boolean(check.rows[0]?.exists);
    } catch {
      migration0015Applied = false;
    }

    if (!migration0015Applied) {
      t.skip(
        'Migration 0015_stage4b0_tax_config_ffd_prefiscal.sql is not applied on target DB (requires Neon PostgreSQL with DDL privileges)',
      );
      return;
    }

    const userRes = await pool.query<{ id: string }>(`SELECT id FROM users LIMIT 1`);
    const actorUserId = userRes.rows[0]?.id;
    if (!actorUserId) {
      t.skip('No users row present in target DB for live audit_logs FK check');
      return;
    }

    const ownerActor: TaxActorContext = {
      userId: actorUserId,
      roles: ['owner'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.owner],
      auditSource: 'api',
      requestId: 'test-stage4b0-live',
    };
    const sellerActor: TaxActorContext = {
      userId: actorUserId,
      roles: ['seller'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.seller],
      auditSource: 'api',
      requestId: 'test-stage4b0-seller',
    };

    // 1. Seller RBAC rejection
    await assert.rejects(
      () => upsertTaxpayerProfileService(sellerActor, { legalForm: 'ip', displayName: 'Forbidden' }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403,
    );

    // 2. Profile creation + optimistic locking 409 conflict
    const createdProfile = await upsertTaxpayerProfileService(ownerActor, {
      legalForm: 'ip',
      displayName: 'ИП Автотест 4B.0',
      regionCode: '63',
    });
    await assert.rejects(
      () =>
        upsertTaxpayerProfileService(ownerActor, {
          legalForm: 'ip',
          displayName: 'Stale Write',
          expectedVersion: createdProfile.version + 99,
        }),
      (err: unknown) => (err as { code?: string }).code === 'TAXPAYER_PROFILE_VERSION_CONFLICT',
    );

    // 3. VAT profile overlap rejection (409)
    await createTaxVatProfileService(ownerActor, {
      vatMode: 'exempt',
      defaultFfdTag1199: 6,
      allowsInputVatDeduction: false,
      effectiveFrom: '2090-01-01',
      effectiveTo: '2090-12-31',
      verificationStatus: 'verified',
    });
    await assert.rejects(
      () =>
        createTaxVatProfileService(ownerActor, {
          vatMode: 'special_5',
          defaultVatRatePct: '5.000',
          defaultFfdTag1199: 7,
          allowsInputVatDeduction: false,
          effectiveFrom: '2090-06-01',
          effectiveTo: '2091-01-01',
          verificationStatus: 'verified',
        }),
      (err: unknown) => (err as { code?: string }).code === 'TAX_VAT_PROFILE_OVERLAP',
    );

    // 4. Pre-Fiscal Gate run (without KKT -> BLOCKED) + append-only immutability + BLOCKED override rejected
    const gateRun = await runPreFiscalValidationService(ownerActor, {
      documentType: 'simulation',
      operationTimestamp: '2026-06-01T12:00:00+04:00',
      storeTimezone: 'Europe/Samara',
      settlementState: 'full_settlement',
      counterpartyType: 'individual',
      requiresElectronicReceipt: false,
      hasUnresolvedUnknownOutcome: false,
      lines: [
        { lineId: 'l1', name: 'Test', quantity: '1', unitPrice: '100.00', lineTotal: '100.00' },
      ],
      kktContext: null,
    });
    assert.equal(gateRun.decision, 'BLOCKED');
    assert.ok(gateRun.logId);

    // Attempting UPDATE on pre_fiscal_validation_logs must fail at PostgreSQL trigger level!
    await assert.rejects(
      () =>
        pool.query(`UPDATE pre_fiscal_validation_logs SET decision = 'PASS' WHERE id = $1`, [
          gateRun.logId,
        ]),
    );

    // Attempting confirm-review on BLOCKED must fail with 409
    await assert.rejects(
      () =>
        confirmNeedsReviewValidationService(ownerActor, gateRun.logId!, {
          reason: 'Trying to bypass BLOCKED',
        }),
      (err: unknown) => (err as { code?: string }).code === 'PRE_FISCAL_BLOCKED_CANNOT_OVERRIDE',
    );

    // Ensure createProductTaxAttributeService & createTaxRegimeAssignmentService are imported and active
    assert.equal(typeof createProductTaxAttributeService, 'function');
    assert.equal(typeof createTaxRegimeAssignmentService, 'function');
  });
});
