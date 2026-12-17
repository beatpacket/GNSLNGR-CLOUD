import crypto from 'node:crypto';
import type {
  MappedPaymentMethod,
  NormalizationWarning,
  PaymentMethodSummary,
} from './normalization.types.ts';

const DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const POW10_CACHE: Record<number, bigint> = {
  0: 1n,
  1: 10n,
  2: 100n,
  3: 1000n,
  4: 10000n,
};

function pow10(scale: number): bigint {
  const cached = POW10_CACHE[scale];
  if (cached !== undefined) return cached;
  let result = 1n;
  for (let i = 0; i < scale; i += 1) {
    result *= 10n;
  }
  return result;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses a decimal value (string or finite number) into scaled integer minor units (BigInt)
 * using half-up rounding, completely avoiding floating-point drift.
 */
export function parseDecimalToScaledBigInt(value: unknown, scale: number): bigint | null {
  if (value === null || value === undefined || typeof value === 'boolean') return null;

  let raw: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Handle scientific notation cleanly if present
    raw = value.toString();
    if (raw.includes('e') || raw.includes('E')) {
      raw = value.toFixed(scale + 2);
    }
  } else if (typeof value === 'string') {
    raw = value.trim().replace(',', '.');
  } else {
    return null;
  }

  if (!raw || !DECIMAL_PATTERN.test(raw)) return null;

  const negative = raw.startsWith('-');
  const unsigned = raw.startsWith('-') || raw.startsWith('+') ? raw.slice(1) : raw;
  const [intPartRaw = '0', fracPartRaw = ''] = unsigned.split('.');
  const intPart = intPartRaw.length > 0 ? intPartRaw : '0';

  const paddedFrac = fracPartRaw.padEnd(scale + 1, '0');
  const keptFrac = paddedFrac.slice(0, scale);
  const roundDigit = Number(paddedFrac[scale] ?? '0');

  let scaled = BigInt(intPart) * pow10(scale) + (scale > 0 ? BigInt(keptFrac) : 0n);
  if (roundDigit >= 5) {
    scaled += 1n;
  }

  return negative && scaled !== 0n ? -scaled : scaled;
}

export function formatScaledBigInt(scaled: bigint, scale: number): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  if (scale === 0) {
    return `${negative ? '-' : ''}${abs.toString()}`;
  }

  const base = pow10(scale);
  const intPart = abs / base;
  const fracPart = (abs % base).toString().padStart(scale, '0');
  return `${negative ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export function toMoneyString(value: unknown): string | null {
  const scaled = parseDecimalToScaledBigInt(value, 2);
  return scaled === null ? null : formatScaledBigInt(scaled, 2);
}

export function toQtyString(value: unknown): string | null {
  const scaled = parseDecimalToScaledBigInt(value, 3);
  return scaled === null ? null : formatScaledBigInt(scaled, 3);
}

export function toWeightKgString(value: unknown): string | null {
  const scaled = parseDecimalToScaledBigInt(value, 4);
  return scaled === null ? null : formatScaledBigInt(scaled, 4);
}

export function compareDecimalStrings(a: string, b: string, scale: number): number {
  const sa = parseDecimalToScaledBigInt(a, scale);
  const sb = parseDecimalToScaledBigInt(b, scale);
  if (sa === null || sb === null) {
    throw new TypeError(`Cannot compare non-decimal strings: "${a}" vs "${b}"`);
  }
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

export function addDecimalStrings(values: string[], scale: number): string {
  let sum = 0n;
  for (const val of values) {
    const parsed = parseDecimalToScaledBigInt(val, scale);
    if (parsed === null) {
      throw new TypeError(`Invalid decimal value "${val}"`);
    }
    sum += parsed;
  }
  return formatScaledBigInt(sum, scale);
}

export function subtractDecimalStrings(a: string, b: string, scale: number): string {
  const sa = parseDecimalToScaledBigInt(a, scale);
  const sb = parseDecimalToScaledBigInt(b, scale);
  if (sa === null || sb === null) {
    throw new TypeError(`Invalid decimal values "${a}", "${b}"`);
  }
  return formatScaledBigInt(sa - sb, scale);
}

export function absDecimalString(val: string, scale: number): string {
  const scaled = parseDecimalToScaledBigInt(val, scale);
  if (scaled === null) {
    throw new TypeError(`Invalid decimal value "${val}"`);
  }
  return formatScaledBigInt(scaled < 0n ? -scaled : scaled, scale);
}

export function negateDecimalString(val: string, scale: number): string {
  const scaled = parseDecimalToScaledBigInt(val, scale);
  if (scaled === null) {
    throw new TypeError(`Invalid decimal value "${val}"`);
  }
  return formatScaledBigInt(scaled === 0n ? 0n : -scaled, scale);
}

export function multiplyQtyAndMoney(qtyStr: string, unitMoneyStr: string): string {
  const qty = parseDecimalToScaledBigInt(qtyStr, 3);
  const money = parseDecimalToScaledBigInt(unitMoneyStr, 2);
  if (qty === null || money === null) {
    throw new TypeError(`Cannot multiply qty="${qtyStr}" and money="${unitMoneyStr}"`);
  }
  // qty (10^3) * money (10^2) = 10^5 -> divide by 10^3 with half-up rounding to get 10^2
  const product = qty * money;
  const negative = product < 0n;
  const abs = negative ? -product : product;
  const rounded = (abs + 500n) / 1000n;
  return formatScaledBigInt(negative && rounded !== 0n ? -rounded : rounded, 2);
}

export function readTrimmedString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

/**
 * Normalizes unit strings from CloudShop (`"шт"`, `"ШТ"`, `""`, `null`) without losing non-empty custom units.
 */
export function normalizeProductUnit(value: unknown): string {
  const trimmed = readTrimmedString(value);
  if (!trimmed) return 'pcs';
  const lower = trimmed.toLowerCase();
  if (lower === 'шт' || lower === 'шт.' || lower === 'pcs') {
    return 'pcs';
  }
  return lower;
}

/**
 * Normalizes a phone string into canonical digits (`+7XXXXXXXXXX` for 11-digit Russian phones,
 * or `+<digits>` / `<digits>` if valid). Returns null for empty/non-phone junk.
 */
export function normalizePhone(value: unknown): string | null {
  const raw = readTrimmedString(value);
  if (!raw) return null;

  const digits = raw.replace(/\D+/g, '');
  if (digits.length < 7 || digits.length > 15) {
    return null;
  }

  if (digits.length === 11 && (digits.startsWith('8') || digits.startsWith('7'))) {
    return `+7${digits.slice(1)}`;
  }
  if (digits.length === 10 && digits.startsWith('9')) {
    return `+7${digits}`;
  }
  return raw.startsWith('+') ? `+${digits}` : digits;
}

/**
 * Normalizes an email address (lowercase + trimmed + basic RFC sanity check).
 */
export function normalizeEmail(value: unknown): string | null {
  const raw = readTrimmedString(value);
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (!lower.includes('@') || lower.startsWith('@') || lower.endsWith('@')) {
    return null;
  }
  return lower;
}

export function normalizeCustomerGender(value: unknown): 'male' | 'female' | 'other' | null {
  const raw = readTrimmedString(value);
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'm' || lower === 'male' || lower === 'м' || lower === 'муж' || lower === 'мужской') {
    return 'male';
  }
  if (lower === 'f' || lower === 'female' || lower === 'ж' || lower === 'жен' || lower === 'женский') {
    return 'female';
  }
  if (lower === 'other' || lower === 'другой') {
    return 'other';
  }
  return null;
}

/**
 * Validates and extracts a YYYY-MM-DD date string for PostgreSQL DATE columns.
 */
export function normalizeDateOnly(value: unknown): string | null {
  const raw = readTrimmedString(value);
  if (!raw) return null;
  const datePart = raw.slice(0, 10);
  const match = DATE_ONLY_PATTERN.exec(datePart);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100) return null;

  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return datePart;
}

export function extractValidImageUrls(rawImg: unknown): string[] {
  if (!Array.isArray(rawImg)) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const item of rawImg) {
    const str = readTrimmedString(item);
    if (!str) continue;
    try {
      const parsed = new URL(str);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      if (!seen.has(str)) {
        seen.add(str);
        urls.push(str);
      }
    } catch {
      // Skip malformed URL safely
    }
  }
  return urls;
}

export function extractUniqueTagNames(rawTags: unknown): string[] {
  if (!Array.isArray(rawTags)) return [];
  const tags: string[] = [];
  const seenLower = new Set<string>();
  for (const item of rawTags) {
    const str = readTrimmedString(item);
    if (!str) continue;
    const key = str.toLowerCase();
    if (!seenLower.has(key)) {
      seenLower.add(key);
      tags.push(str);
    }
  }
  return tags;
}

export function extractProductDimensionsCm(
  rawDimensions: unknown,
): { length: number; width: number; height: number } | null {
  if (!isPlainObject(rawDimensions)) return null;
  const length = Number(rawDimensions['length']);
  const width = Number(rawDimensions['width']);
  const height = Number(rawDimensions['height']);
  if (!Number.isFinite(length) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (length <= 0 && width <= 0 && height <= 0) {
    return null;
  }
  return { length, width, height };
}

/**
 * Computes deterministic composite_fingerprint for `stock_movements.external_id`
 * per docs/08-cloudshop-api.md Section 9.1:
 * SHA-256("{doc_type}:{external_doc_id}:{line_index}:{external_product_id}:{qty_delta}")
 */
export function computeStockMovementFingerprint(input: {
  docType: 'sale' | 'purchase_receipt' | 'return_sale' | 'return_purchase' | 'stock_change';
  externalDocId: string;
  lineIndex: number;
  externalProductId: string;
  qtyDelta: string;
}): string {
  const canonicalQtyDelta = toQtyString(input.qtyDelta);
  if (!canonicalQtyDelta) {
    throw new TypeError(`Invalid qtyDelta "${input.qtyDelta}" for stock movement fingerprint`);
  }
  const canonical = `${input.docType}:${input.externalDocId}:${input.lineIndex}:${input.externalProductId}:${canonicalQtyDelta}`;
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface ParsedPaymentMethodResult {
  summary: PaymentMethodSummary | null;
  warnings: NormalizationWarning[];
}

/**
 * Extracts payment account store ID from a CloudShop document order in priority order:
 * 1. `rawOrder._store`
 * 2. `rawOrder.legacy_order._store`
 * 3. `rawOrder.legacy_order.store`
 */
function extractOrderPaymentStoreId(rawOrder: Record<string, unknown>): string | null {
  const topLevelStore = readTrimmedString(rawOrder['_store']);
  if (topLevelStore) return topLevelStore;

  const legacyOrder = rawOrder['legacy_order'];
  if (isPlainObject(legacyOrder)) {
    const legacyUnderscoreStore = readTrimmedString(legacyOrder['_store']);
    if (legacyUnderscoreStore) return legacyUnderscoreStore;

    const legacyStore = readTrimmedString(legacyOrder['store']);
    if (legacyStore) return legacyStore;
  }

  return null;
}

/**
 * Approved CloudShop non-cash acquiring account ID where active orders with
 * `legacy_order.meta.paymentMethod = "sberbank"` represent SBP transfers (`sbp`),
 * while other active non-cash orders on this account fall back to the configured
 * `cloudshop_payment_account_map` entry (`card`).
 */
export const CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID = '5d29ab510bd70c0fae06f8ee';

/**
 * Reads `legacy_order.meta.paymentMethod` (e.g. `"sberbank"`) if present as a non-empty string.
 */
export function extractOrderLegacyPaymentMethod(rawOrder: Record<string, unknown>): string | null {
  const legacyOrder = rawOrder['legacy_order'];
  if (!isPlainObject(legacyOrder)) return null;
  const meta = legacyOrder['meta'];
  if (!isPlainObject(meta)) return null;
  return readTrimmedString(meta['paymentMethod']);
}

function isOrderPaymentInactive(rawOrder: Record<string, unknown>): boolean {
  if (rawOrder['status'] === false) return true;
  if (rawOrder['status'] === undefined) {
    const legacyOrder = rawOrder['legacy_order'];
    if (isPlainObject(legacyOrder) && legacyOrder['status'] === false) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves `sales.payment_method_summary` from `orders[]` + `cloudshop_payment_account_map`:
 * 1. Inactive/unpaid orders (`status === false`) ALWAYS stay `'unknown'` (`inactive_payment_order`).
 * 2. Active cash orders (`cash === true`) ALWAYS stay `'cash'`.
 * 3. Approved rule for account `5d29ab510bd70c0fae06f8ee`: active orders with explicit
 *    `legacy_order.meta.paymentMethod = "sberbank"` classify as `'sbp'` (takes priority over
 *    general account mapping, never over `status === false` or other accounts).
 * 4. Orders with ambiguous `cash` (`cash === null`/`undefined`) without an explicit rule stay
 *    `'unknown'` (`ambiguous_payment_method`), BEFORE consulting `cloudshop_payment_account_map`.
 * 5. Active non-cash orders (`cash === false`) use `cloudshop_payment_account_map[storeId]`.
 * 6. Unmapped active non-cash orders stay `'unknown'` (`unmapped_payment_account`).
 */
export function parsePaymentMethodSummary(
  rawOrders: unknown,
  paymentAccountMap: Record<string, MappedPaymentMethod>,
): ParsedPaymentMethodResult {
  const warnings: NormalizationWarning[] = [];
  if (!Array.isArray(rawOrders) || rawOrders.length === 0) {
    warnings.push({
      code: 'missing_payment_orders',
      message: 'Document contains no orders[] entries to determine payment method',
    });
    return { summary: null, warnings };
  }

  const resolvedMethods = new Set<PaymentMethodSummary>();
  const unmappedStores = new Set<string>();
  let hasInactiveOrder = false;
  let hasAmbiguous = false;

  for (const rawOrder of rawOrders) {
    if (!isPlainObject(rawOrder)) continue;

    // 1. Check order state FIRST: inactive/unpaid orders (status === false) MUST stay 'unknown'
    // and MUST NOT be classified via legacy_order.meta.paymentMethod or cloudshop_payment_account_map.
    if (isOrderPaymentInactive(rawOrder)) {
      resolvedMethods.add('unknown');
      hasInactiveOrder = true;
      continue;
    }

    const cash = rawOrder['cash'];

    // 2. Active cash order — never alter cash classification
    if (cash === true) {
      resolvedMethods.add('cash');
      continue;
    }

    const storeId = extractOrderPaymentStoreId(rawOrder);
    const legacyPaymentMethod = extractOrderLegacyPaymentMethod(rawOrder)?.toLowerCase() ?? null;

    // 3. Approved explicit paymentMethod rule for CloudShop account 5d29ab510bd70c0fae06f8ee:
    // active order with legacy_order.meta.paymentMethod === "sberbank" -> 'sbp'
    // (priority over general account mapping, strictly scoped to this account).
    if (
      storeId === CLOUDSHOP_SBERBANK_SBP_ACCOUNT_ID &&
      legacyPaymentMethod === 'sberbank'
    ) {
      resolvedMethods.add('sbp');
      continue;
    }

    // 4. Check cash === null / undefined BEFORE cloudshop_payment_account_map:
    // ambiguous cash flag without explicit paymentMethod MUST stay 'unknown' even when _store is mapped.
    if (cash !== false) {
      resolvedMethods.add('unknown');
      hasAmbiguous = true;
      continue;
    }

    // 5. Explicit account map for active non-cash orders (cash === false)
    if (storeId && paymentAccountMap[storeId]) {
      resolvedMethods.add(paymentAccountMap[storeId]!);
      continue;
    }

    // 6. Active non-cash order (cash === false) without configured account mapping
    resolvedMethods.add('unknown');
    if (storeId) {
      unmappedStores.add(storeId);
    } else {
      hasAmbiguous = true;
    }
  }

  if (unmappedStores.size > 0) {
    warnings.push({
      code: 'unmapped_payment_account',
      message: 'Non-cash order _store is not configured in cloudshop_payment_account_map',
      meta: { unmappedStoreIds: Array.from(unmappedStores).sort() },
    });
  }
  if (hasInactiveOrder) {
    warnings.push({
      code: 'inactive_payment_order',
      message: 'Order has status=false (unpaid/inactive); payment method left unknown',
    });
  }
  if (hasAmbiguous) {
    warnings.push({
      code: 'ambiguous_payment_method',
      message: 'Order has cash=null or missing _store without payment account mapping',
    });
  }

  if (resolvedMethods.size === 0) {
    return { summary: 'unknown', warnings };
  }
  if (resolvedMethods.size === 1) {
    return { summary: Array.from(resolvedMethods)[0]!, warnings };
  }

  const concrete = Array.from(resolvedMethods).filter((m) => m !== 'unknown');
  if (concrete.length >= 2) {
    return { summary: 'mixed', warnings };
  }
  if (concrete.length === 1 && resolvedMethods.has('unknown')) {
    return { summary: 'mixed', warnings };
  }
  return { summary: 'unknown', warnings };
}

export interface SaleLineMatchCandidate {
  lineIndex: number;
  absQty: string;
  unitPrice: string;
}

export interface MatchedMovementInfo {
  unitCost: string | null;
  costSource: 'cloudshop_movement' | 'unknown';
  externalQtyBefore: string | null;
  externalQtyAfter: string | null;
  warnings: NormalizationWarning[];
}

interface ParsedRawInventoryMovement {
  index: number;
  absQty: string;
  unitPrice: string;
  cost: string | null;
  qtyBefore: string | null;
  qtyAfter: string | null;
}

/**
 * Deterministically matches `inventory_movements[]` (which have NO `product_id` in CloudShop API v4)
 * to `sale_items` by `(absQty, unitPrice)` and positional order.
 * Ambiguous matches never invent cost: they return `unitCost = null, costSource = 'unknown'` with warning.
 */
export function matchInventoryMovementsToSaleLines(
  lines: SaleLineMatchCandidate[],
  rawMovements: unknown,
): Map<number, MatchedMovementInfo> {
  const result = new Map<number, MatchedMovementInfo>();

  for (const line of lines) {
    result.set(line.lineIndex, {
      unitCost: null,
      costSource: 'unknown',
      externalQtyBefore: null,
      externalQtyAfter: null,
      warnings: [],
    });
  }

  if (!Array.isArray(rawMovements) || rawMovements.length === 0 || lines.length === 0) {
    return result;
  }

  const parsedMovements: ParsedRawInventoryMovement[] = [];
  for (let i = 0; i < rawMovements.length; i += 1) {
    const mov = rawMovements[i];
    if (!isPlainObject(mov)) continue;
    const rawQty = toQtyString(mov['qty']);
    const rawPrice = toMoneyString(mov['price']);
    if (!rawQty || !rawPrice) continue;

    parsedMovements.push({
      index: i,
      absQty: absDecimalString(rawQty, 3),
      unitPrice: rawPrice,
      cost: toMoneyString(mov['cost']),
      qtyBefore: toQtyString(mov['qty_before']),
      qtyAfter: toQtyString(mov['qty_after']),
    });
  }

  if (parsedMovements.length === 0) {
    return result;
  }

  const assignMovement = (lineIndex: number, mov: ParsedRawInventoryMovement): void => {
    const warnings: NormalizationWarning[] = [];
    let unitCost: string | null = null;
    let costSource: 'cloudshop_movement' | 'unknown' = 'unknown';

    if (mov.cost !== null) {
      const cmp = compareDecimalStrings(mov.cost, '0.00', 2);
      if (cmp > 0) {
        unitCost = mov.cost;
        costSource = 'cloudshop_movement';
      } else if (cmp === 0) {
        warnings.push({
          code: 'zero_movement_cost',
          message: 'CloudShop inventory_movements[].cost is 0; treated as unknown cost per BR-033',
          meta: { lineIndex },
        });
      } else {
        warnings.push({
          code: 'negative_movement_cost',
          message: 'CloudShop inventory_movements[].cost is negative; ignored',
          meta: { lineIndex },
        });
      }
    }

    result.set(lineIndex, {
      unitCost,
      costSource,
      externalQtyBefore: mov.qtyBefore,
      externalQtyAfter: mov.qtyAfter,
      warnings,
    });
  };

  // Fast path: exact 1:1 count and positional (absQty, unitPrice) match for every line
  if (parsedMovements.length === lines.length) {
    const allPositionallyMatch = lines.every(
      (line, idx) =>
        parsedMovements[idx]!.absQty === line.absQty &&
        parsedMovements[idx]!.unitPrice === line.unitPrice,
    );
    if (allPositionallyMatch) {
      for (let i = 0; i < lines.length; i += 1) {
        assignMovement(lines[i]!.lineIndex, parsedMovements[i]!);
      }
      return result;
    }
  }

  // Bucket matching by `(absQty, unitPrice)`
  const lineBuckets = new Map<string, SaleLineMatchCandidate[]>();
  for (const line of lines) {
    const key = `${line.absQty}|${line.unitPrice}`;
    const arr = lineBuckets.get(key) ?? [];
    arr.push(line);
    lineBuckets.set(key, arr);
  }

  const movBuckets = new Map<string, ParsedRawInventoryMovement[]>();
  for (const mov of parsedMovements) {
    const key = `${mov.absQty}|${mov.unitPrice}`;
    const arr = movBuckets.get(key) ?? [];
    arr.push(mov);
    movBuckets.set(key, arr);
  }

  for (const [key, bucketLines] of lineBuckets.entries()) {
    const bucketMovs = movBuckets.get(key);
    if (!bucketMovs || bucketMovs.length === 0) {
      continue;
    }

    if (bucketLines.length === 1 && bucketMovs.length === 1) {
      assignMovement(bucketLines[0]!.lineIndex, bucketMovs[0]!);
      continue;
    }

    // Multiple lines share the exact same (absQty, unitPrice):
    // Only assign if counts match AND all movements in bucket share the exact same cost
    // (or if there is no cost divergence to create ambiguity).
    const distinctCosts = new Set(bucketMovs.map((m) => m.cost ?? 'NULL'));
    if (bucketLines.length === bucketMovs.length && distinctCosts.size === 1) {
      for (let i = 0; i < bucketLines.length; i += 1) {
        assignMovement(bucketLines[i]!.lineIndex, bucketMovs[i]!);
      }
      continue;
    }

    // Ambiguous multi-line match: never guess cost
    for (const line of bucketLines) {
      result.set(line.lineIndex, {
        unitCost: null,
        costSource: 'unknown',
        externalQtyBefore: null,
        externalQtyAfter: null,
        warnings: [
          {
            code: 'ambiguous_inventory_movement_cost',
            message:
              'Multiple inventory_movements entries matched the same (qty, price) ambiguously; cost left unknown',
            meta: { lineIndex: line.lineIndex },
          },
        ],
      });
    }
  }

  return result;
}
