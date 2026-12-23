import { createHash } from 'node:crypto';
import type {
  FiscalReceiptKind,
  KktAdapterType,
  KktConnectionConfig,
  KktHealthStatus,
  KktRegistrationDto,
} from '../../../../shared/pos-stage4b.ts';
import type {
  FutureTaxSnapshotContract,
  KktValidationContext,
  PaymentBreakdownInput,
  PreFiscalValidationResultDto,
} from '../../../../shared/taxes-stage4b0.ts';
import { AppError } from '../../services/auth.service.ts';
import { computeDeterministicInputHash } from '../taxes/tax-normative.ts';

/* ============================================================================
 * Stage 4B — Vendor-Agnostic FiscalAdapter & PaymentTerminalAdapter Contracts
 *
 * Key invariants:
 *   - Strictly isolated from POS / Sales / Returns business logic.
 *   - Accepts ONLY a pre-validated FiscalDocumentPayload built from a passed
 *     (or authorized NEEDS_REVIEW-confirmed) Stage 4B.0 Pre-Fiscal Validation.
 *   - NEVER fabricates vendor protocols or pretends an unconfigured adapter
 *     successfully fiscalized a receipt.
 *   - NEVER promises mathematical exactly-once delivery on physical KKT I/O;
 *     every ambiguous/timeout outcome MUST return 'unknown_outcome' (BR-111).
 * ============================================================================ */

export interface FiscalDocumentLinePayload {
  lineId: string;
  name: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  vatTag1199: number;
  vatRatePct: string | null;
  vatAmount: string;
  paymentSubject1212: number;
  paymentMethod1214: number;
  measureUnit2108: number | null;
  markingCode: string | null;
}

export interface FiscalDocumentPayload {
  schemaVersion: 'gnsl_ffd_payload_v1';
  attemptIdempotencyKey: string;
  documentType: 'sale' | 'return';
  documentId: string;
  documentNumber: string;
  receiptKind: Exclude<FiscalReceiptKind, 'non_fiscal_slip'>;
  operationTimestamp: string;
  storeTimezone: string;
  cashRegisterId: string;
  kktRegistrationId: string;
  kktRnm: string;
  fnSerial: string;
  ffdVersion: '1.05' | '1.1' | '1.2';
  /** Tag 1055: single SNO bitmask (exactly one bit: 1,2,4,8,16,32,64,128) */
  snoBitmask1055: number;
  snoBitIndex1055: number;
  /** Tag 1062: KKT registered SNO bitmask for cross-verification */
  kktRegisteredSnoMask1062: number;
  cashierName: string | null;
  settlementAddress: string | null;
  settlementPlace: string | null;
  electronicReceiptContact: string | null;
  totalAmount: string;
  totalVatAmount: string;
  payments: PaymentBreakdownInput;
  lines: FiscalDocumentLinePayload[];
  preFiscalValidationLogId: string;
  originalFiscalReceiptId: string | null;
  correctionBasis: Record<string, unknown> | null;
  taxSnapshot: FutureTaxSnapshotContract;
}

export interface FiscalAdapterDeviceTarget {
  kktRegistrationId: string;
  cashRegisterId: string;
  rnm: string;
  serialNumber: string;
  fnSerial: string;
  vendorName: string;
  modelName: string;
  adapterType: KktAdapterType;
  connectionMode: string;
  connectionConfig: KktConnectionConfig;
  ffdVersion: '1.05' | '1.1' | '1.2';
}

export interface FiscalDeviceHealthResult {
  status: KktHealthStatus;
  reachable: boolean;
  shiftOpenOnKkt: boolean | null;
  kktShiftNumber: number | null;
  firmwareVersion: string | null;
  message: string;
  checkedAt: string;
  rawResponse?: Record<string, unknown>;
}

export interface FiscalShiftOpenResult {
  outcome: 'opened_on_kkt' | 'kkt_unavailable' | 'rejected';
  kktShiftNumber: number | null;
  message: string;
  rawResponse?: Record<string, unknown>;
}

export interface FiscalShiftCloseResult {
  outcome: 'closed_on_kkt' | 'kkt_unavailable' | 'rejected';
  kktShiftNumber: number | null;
  reportJson: Record<string, unknown> | null;
  message: string;
  rawResponse?: Record<string, unknown>;
}

export type FiscalDispatchOutcome =
  | {
      outcome: 'confirmed';
      fnNumber: string;
      fdNumber: string;
      fpdCode: string;
      ofdUrl: string | null;
      fiscalDocumentDatetime: string;
      rawResponse: Record<string, unknown>;
    }
  | {
      /** Proved failure BEFORE KKT could create a fiscal document (safe to retry after fix) */
      outcome: 'failed_before_dispatch' | 'rejected_before_fd';
      errorCode: string;
      errorMessage: string;
      rawResponse: Record<string, unknown> | null;
    }
  | {
      /** Sent over wire or ambiguous/timeout response — NEVER auto-retry (BR-111) */
      outcome: 'unknown_outcome';
      errorCode: string;
      errorMessage: string;
      rawResponse: Record<string, unknown> | null;
    };

export interface FiscalStatusQueryResult {
  supported: boolean;
  found: boolean | null;
  fnNumber?: string | null;
  fdNumber?: string | null;
  fpdCode?: string | null;
  ofdUrl?: string | null;
  fiscalDocumentDatetime?: string | null;
  message: string;
  rawResponse?: Record<string, unknown> | null;
}

export interface FiscalAdapter {
  readonly adapterType: string;
  readonly supportsStatusQuery: boolean;
  checkDeviceHealth(target: FiscalAdapterDeviceTarget): Promise<FiscalDeviceHealthResult>;
  openKktShift(
    target: FiscalAdapterDeviceTarget,
    cashierName: string | null,
  ): Promise<FiscalShiftOpenResult>;
  closeKktShift(
    target: FiscalAdapterDeviceTarget,
    cashierName: string | null,
  ): Promise<FiscalShiftCloseResult>;
  dispatchFiscalDocument(
    target: FiscalAdapterDeviceTarget,
    payload: FiscalDocumentPayload,
  ): Promise<FiscalDispatchOutcome>;
  queryDocumentStatus?(
    target: FiscalAdapterDeviceTarget,
    attemptIdempotencyKey: string,
    requestSha256: string,
  ): Promise<FiscalStatusQueryResult>;
}

/**
 * Vendor-agnostic acquiring terminal interface (Stage 4B boundary for card/SBP terminals).
 */
export interface PaymentTerminalAdapter {
  readonly providerType: string;
  authorizePayment(input: {
    amount: string;
    method: 'card' | 'sbp';
    idempotencyKey: string;
  }): Promise<{
    status: 'confirmed' | 'failed' | 'not_configured';
    externalTxId: string | null;
    message: string;
  }>;
}

/**
 * Default honest adapter when no vendor SDK/driver/credentials are connected.
 * NEVER fabricates a fiscalized receipt or pretends the KKT shift opened/closed.
 */
export class UnconfiguredVendorFiscalAdapter implements FiscalAdapter {
  readonly adapterType: string;
  readonly supportsStatusQuery = false;

  constructor(adapterType: string = 'unconfigured') {
    this.adapterType = adapterType;
  }

  async checkDeviceHealth(target: FiscalAdapterDeviceTarget): Promise<FiscalDeviceHealthResult> {
    return {
      status: 'not_configured',
      reachable: false,
      shiftOpenOnKkt: null,
      kktShiftNumber: null,
      firmwareVersion: null,
      message: `Адаптер ККТ (${target.vendorName} ${target.modelName}, протокол "${target.adapterType}") не подключён к физическому драйверу или облачному API производителя. Требуется подключение сертифицированного драйвера и учётных данных.`,
      checkedAt: new Date().toISOString(),
    };
  }

  async openKktShift(target: FiscalAdapterDeviceTarget): Promise<FiscalShiftOpenResult> {
    return {
      outcome: 'kkt_unavailable',
      kktShiftNumber: null,
      message: `Смена открыта в ERP, но драйвер ККТ "${target.adapterType}" (${target.rnm}) не подключён — состояние смены на физической ККТ не подтверждено.`,
    };
  }

  async closeKktShift(target: FiscalAdapterDeviceTarget): Promise<FiscalShiftCloseResult> {
    return {
      outcome: 'kkt_unavailable',
      kktShiftNumber: null,
      reportJson: null,
      message: `Смена закрыта в ERP, но драйвер ККТ "${target.adapterType}" (${target.rnm}) не подключён — Z-отчёт с физической ККТ не получен.`,
    };
  }

  async dispatchFiscalDocument(
    target: FiscalAdapterDeviceTarget,
  ): Promise<FiscalDispatchOutcome> {
    return {
      outcome: 'failed_before_dispatch',
      errorCode: 'KKT_ADAPTER_NOT_CONFIGURED',
      errorMessage: `Фискальный драйвер для ККТ ${target.vendorName} ${target.modelName} (РНМ ${target.rnm}, адаптер "${target.adapterType}") не настроен. Запрос в ККТ не отправлялся — повторите после подключения реального адаптера.`,
      rawResponse: null,
    };
  }
}

/**
 * Runtime registry of FiscalAdapter implementations.
 * By default resolves every adapterType to UnconfiguredVendorFiscalAdapter
 * until a certified vendor adapter is explicitly registered.
 */
export class FiscalAdapterRegistry {
  private readonly adapters = new Map<string, FiscalAdapter>();

  register(adapterType: string, adapter: FiscalAdapter): void {
    this.adapters.set(adapterType, adapter);
  }

  unregister(adapterType: string): void {
    this.adapters.delete(adapterType);
  }

  resolve(adapterType: string): FiscalAdapter {
    return this.adapters.get(adapterType) ?? new UnconfiguredVendorFiscalAdapter(adapterType);
  }
}

export const defaultFiscalAdapterRegistry = new FiscalAdapterRegistry();

/**
 * Pure builder & hard gate guard: builds a canonical FiscalDocumentPayload + SHA-256 hash.
 * Throws 422/409 if Pre-Fiscal Validation did not pass (or if NPD route was passed).
 */
export function buildFiscalDocumentPayload(params: {
  attemptIdempotencyKey: string;
  documentType: 'sale' | 'return';
  documentId: string;
  documentNumber: string;
  receiptKind: Exclude<FiscalReceiptKind, 'non_fiscal_slip'>;
  operationTimestamp: string;
  storeTimezone: string;
  cashRegisterId: string;
  kkt: KktValidationContext;
  cashierName: string | null;
  settlementAddress: string | null;
  settlementPlace: string | null;
  electronicReceiptContact: string | null;
  payments: PaymentBreakdownInput;
  lineInputs: Array<{
    lineId: string;
    name: string;
    quantity: string;
    unitPrice: string;
    markingCode?: string | null;
  }>;
  validation: PreFiscalValidationResultDto;
  confirmedNeedsReviewLogId?: string | null;
  originalFiscalReceiptId?: string | null;
  correctionBasis?: Record<string, unknown> | null;
}): { payload: FiscalDocumentPayload; requestSha256: string } {
  const { validation, kkt } = params;

  // Hard guard 1: NPD must NEVER enter FiscalAdapter (BR-110)
  if (validation.route === 'npd_non_kkt' || validation.resolution.resolvedRegimeCode === 'npd') {
    throw new AppError(
      422,
      'NPD_KKT_FORBIDDEN',
      'Операции режима НПД (422-ФЗ) запрещено направлять в FiscalAdapter и ККТ (BR-110).',
    );
  }

  // Hard guard 2: BLOCKED can NEVER be bypassed (BR-109)
  if (validation.decision === 'BLOCKED') {
    throw new AppError(
      422,
      'PRE_FISCAL_BLOCKED',
      `Фискализация заблокирована Pre-Fiscal Validation Gate (${validation.blockingCodes.join(', ')}).`,
      { blockingCodes: validation.blockingCodes, preFiscalLogId: validation.logId },
    );
  }

  // Hard guard 3: NEEDS_REVIEW requires explicit authorized confirmation logId
  if (validation.decision === 'NEEDS_REVIEW' && !params.confirmedNeedsReviewLogId) {
    throw new AppError(
      409,
      'PRE_FISCAL_NEEDS_REVIEW',
      `Требуется подтверждение NEEDS_REVIEW уполномоченным сотрудником (tax.configure): ${validation.warningCodes.join(', ')}.`,
      { warningCodes: validation.warningCodes, preFiscalLogId: validation.logId },
    );
  }

  if (validation.decision !== 'PASS' && !params.confirmedNeedsReviewLogId) {
    throw new AppError(
      422,
      'PRE_FISCAL_NOT_PASSED',
      'Невозможно сформировать фискальный документ без пройденной Pre-Fiscal Validation.',
    );
  }

  const snapshot = validation.resolution.futureTaxSnapshot;
  if (!snapshot) {
    throw new AppError(
      422,
      'MISSING_TAX_SNAPSHOT',
      'Отсутствует налоговый снимок (tax_snapshot_json) от TaxRuleResolver.',
    );
  }

  if (!kkt.kktRegistrationId || !kkt.rnm || !kkt.fnSerial) {
    throw new AppError(
      422,
      'KKT_REGISTRATION_INCOMPLETE',
      'Отсутствуют обязательные реквизиты регистрации ККТ (ID, РНМ, ФН).',
    );
  }

  if (
    validation.resolution.snoBitmask1055 === null ||
    validation.resolution.snoBitIndex1055 === null
  ) {
    throw new AppError(
      422,
      'SNO_1055_MISSING',
      'Не определён одиночный код СНО (тег 1055) для передачи в ККТ.',
    );
  }

  const logId = params.confirmedNeedsReviewLogId ?? validation.logId;
  if (!logId) {
    throw new AppError(
      422,
      'PRE_FISCAL_LOG_ID_MISSING',
      'Отсутствует идентификатор записи журнала Pre-Fiscal Validation (BR-109).',
    );
  }

  const lineMetaMap = new Map(params.lineInputs.map((l) => [l.lineId, l]));
  const lines: FiscalDocumentLinePayload[] = validation.resolution.lines.map((rl) => {
    const src = lineMetaMap.get(rl.lineId);
    if (
      rl.vatTag1199 === null ||
      rl.paymentSubject1212 === null ||
      rl.paymentMethod1214 === null
    ) {
      throw new AppError(
        422,
        'MISSING_MANDATORY_LINE_FFD_TAGS',
        `В строке "${rl.lineId}" отсутствуют обязательные теги ФФД (1199/1212/1214) — подстановка по умолчанию запрещена.`,
      );
    }
    return {
      lineId: rl.lineId,
      name: src?.name ?? rl.lineId,
      quantity: src?.quantity ?? '1.000',
      unitPrice: src?.unitPrice ?? rl.lineTotal,
      lineTotal: rl.lineTotal,
      vatTag1199: rl.vatTag1199,
      vatRatePct: rl.vatRatePct,
      vatAmount: rl.vatAmount,
      paymentSubject1212: rl.paymentSubject1212,
      paymentMethod1214: rl.paymentMethod1214,
      measureUnit2108: rl.measureUnit2108,
      markingCode: src?.markingCode ?? null,
    };
  });

  const payload: FiscalDocumentPayload = {
    schemaVersion: 'gnsl_ffd_payload_v1',
    attemptIdempotencyKey: params.attemptIdempotencyKey,
    documentType: params.documentType,
    documentId: params.documentId,
    documentNumber: params.documentNumber,
    receiptKind: params.receiptKind,
    operationTimestamp: params.operationTimestamp,
    storeTimezone: params.storeTimezone,
    cashRegisterId: params.cashRegisterId,
    kktRegistrationId: kkt.kktRegistrationId,
    kktRnm: kkt.rnm,
    fnSerial: kkt.fnSerial,
    ffdVersion: kkt.ffdVersion,
    snoBitmask1055: validation.resolution.snoBitmask1055,
    snoBitIndex1055: validation.resolution.snoBitIndex1055,
    kktRegisteredSnoMask1062: kkt.registeredSnoMask1062,
    cashierName: params.cashierName,
    settlementAddress: params.settlementAddress,
    settlementPlace: params.settlementPlace,
    electronicReceiptContact: params.electronicReceiptContact,
    totalAmount: validation.resolution.totalAmount,
    totalVatAmount: validation.resolution.totalVatAmount,
    payments: params.payments,
    lines,
    preFiscalValidationLogId: logId,
    originalFiscalReceiptId: params.originalFiscalReceiptId ?? null,
    correctionBasis: params.correctionBasis ?? null,
    taxSnapshot: {
      ...snapshot,
      preFiscalValidationLogId: logId,
    },
  };

  const canonicalHash = computeDeterministicInputHash(payload);
  const requestSha256 =
    canonicalHash.length === 64
      ? canonicalHash
      : createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return { payload, requestSha256 };
}

/**
 * Converts a stored KKT registration DTO into Stage 4B.0 KktValidationContext.
 */
export function toKktValidationContext(reg: KktRegistrationDto): KktValidationContext {
  const mappedStatus: KktValidationContext['status'] =
    reg.status === 'active'
      ? 'active'
      : reg.status === 'expired'
        ? 'expired'
        : reg.status === 'suspended' || reg.status === 're_registration_required'
          ? 'suspended'
          : 'unverified';

  return {
    kktRegistrationId: reg.id,
    rnm: reg.rnm,
    fnSerial: reg.fnSerial,
    ffdVersion: reg.ffdVersion,
    firmwareVersion: reg.firmwareVersion,
    registeredSnoMask1062: reg.registeredSnoMask1062,
    supportsVat22: reg.supportsVat22,
    supportsAusnBits67: reg.supportsAusnBits,
    supportsMarking1212_30_33: reg.supportsMarking,
    status: mappedStatus,
    validFrom: reg.validFrom,
    validTo: reg.validTo,
    isVerified: Boolean(reg.verifiedAt),
  };
}

export function toFiscalAdapterTarget(reg: KktRegistrationDto): FiscalAdapterDeviceTarget {
  return {
    kktRegistrationId: reg.id,
    cashRegisterId: reg.cashRegisterId,
    rnm: reg.rnm,
    serialNumber: reg.serialNumber,
    fnSerial: reg.fnSerial,
    vendorName: reg.vendorName,
    modelName: reg.modelName,
    adapterType: reg.adapterType,
    connectionMode: reg.connectionMode,
    connectionConfig: reg.connectionConfig,
    ffdVersion: reg.ffdVersion,
  };
}

const SENSITIVE_KEY_RE = /(secret|password|passwd|token|apikey|api_key|private|pin|credential)/i;

/**
 * Recursively strips any accidental secret-looking values before writing audit logs or returning DTOs.
 */
export function sanitizeKktPayloadForAudit<T>(input: T): T {
  if (input === null || input === undefined || typeof input !== 'object') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeKktPayloadForAudit(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    // secretEnvVarName is an env variable NAME (not a secret value), keep it; redact raw secret fields
    if (k !== 'secretEnvVarName' && SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeKktPayloadForAudit(v);
    }
  }
  return out as T;
}
