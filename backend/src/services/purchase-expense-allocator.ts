import type { ExpenseAllocationMethod } from '../../../shared/purchasing-stage3d.ts';
import { AppError } from './auth.service.ts';
import {
  formatScaledDecimal,
  multiplyQtyByUnitCostCents,
  parseScaledDecimal,
} from './fifo-cost.service.ts';

export interface AllocatorExpenseLineInput {
  amount: string;
  counterpartyType: 'goods_supplier' | 'separate_carrier' | 'other';
  includeInSupplierPayable?: boolean;
}

export interface AllocatorItemLineInput {
  qty: string;
  unitPrice: string | null;
  manualAllocatedExtraCost?: string | null;
}

export interface AllocatedItemLineResult {
  index: number;
  qtyMilli: bigint;
  qtyStr: string;
  baseUnitPriceCents: bigint | null;
  baseUnitPriceStr: string | null;
  goodsLineTotalCents: bigint | null;
  goodsLineTotalStr: string | null;
  allocatedExtraCostCents: bigint;
  allocatedExtraCostStr: string;
  allocatedExtraUnitCostCents: bigint;
  allocatedExtraUnitCostStr: string;
  landedLineTotalCents: bigint | null;
  landedLineTotalStr: string | null;
  landedUnitCostCents: bigint | null;
  landedUnitCostStr: string | null;
}

export interface ExpenseAllocationComputation {
  method: ExpenseAllocationMethod;
  goodsSubtotalCents: bigint;
  goodsSubtotalStr: string;
  discountCents: bigint;
  discountStr: string;
  totalExpensesCents: bigint;
  totalExpensesStr: string;
  supplierOwnedExpensesCents: bigint;
  supplierOwnedExpensesStr: string;
  separateCarrierExpensesCents: bigint;
  separateCarrierExpensesStr: string;
  supplierPayableAmountCents: bigint;
  supplierPayableAmountStr: string;
  totalLandedCostCents: bigint;
  totalLandedCostStr: string;
  lines: AllocatedItemLineResult[];
}

/**
 * Exact BigInt fixed-point unit cost division:
 * `roundHalfUp(amountCents * 1000 / qtyMilli)`.
 */
function divideCentsByQtyMilli(amountCents: bigint, qtyMilli: bigint): bigint {
  if (qtyMilli <= 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Количество в строке должно быть больше нуля.');
  }
  return (amountCents * 1000n + qtyMilli / 2n) / qtyMilli;
}

/**
 * Proportional fixed-point allocation with exact cent reconciliation (`BR-029`).
 *
 * 1. Each line gets `floor(totalCents * weight_i / sumWeights)`.
 * 2. Exact penny remainder `rem = totalCents - sum(floor_i)` (always `0 <= rem < n`)
 *    is distributed +1 cent deterministically to lines sorted by:
 *    - largest fractional remainder descending,
 *    - then largest weight descending,
 *    - then highest index (last line) descending.
 * 3. Invariant guaranteed: `sum(allocated_i) === totalCents`.
 */
function allocateProportionallyExact(totalCents: bigint, weights: bigint[]): bigint[] {
  if (weights.length === 0) return [];
  if (totalCents === 0n) return weights.map(() => 0n);

  const totalWeight = weights.reduce((acc, w) => acc + w, 0n);
  if (totalWeight <= 0n) {
    throw new AppError(
      400,
      'EXPENSE_ALLOCATION_ZERO_BASE',
      'Невозможно распределить доп. расходы пропорционально: база распределения равна 0. Выберите способ «По количеству» или «Вручную».',
    );
  }

  const baseShares: bigint[] = [];
  const remainders: Array<{ index: number; rem: bigint; weight: bigint }> = [];
  let sumBase = 0n;

  for (let i = 0; i < weights.length; i += 1) {
    const w = weights[i]!;
    const numerator = totalCents * w;
    const share = numerator / totalWeight;
    const rem = numerator % totalWeight;
    baseShares.push(share);
    remainders.push({ index: i, rem, weight: w });
    sumBase += share;
  }

  let pennyDiff = totalCents - sumBase;
  if (pennyDiff > 0n) {
    // Deterministic ranking: largest fractional remainder, then largest weight, then last line
    remainders.sort((a, b) => {
      if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
      if (b.weight !== a.weight) return b.weight > a.weight ? 1 : -1;
      return b.index - a.index;
    });

    for (let k = 0; k < remainders.length && pennyDiff > 0n; k += 1) {
      const target = remainders[k]!;
      baseShares[target.index] = baseShares[target.index]! + 1n;
      pennyDiff -= 1n;
    }
  }

  return baseShares;
}

/**
 * Computes exact additional expense allocation & FIFO landed cost per receipt line (`BR-029`).
 *
 * - Default method: `by_value` (proportional to line goods value `qty * unit_price`).
 * - Override methods: `by_quantity` (proportional to `qty`), `manual` (exact user-entered sums).
 * - Separates goods supplier payable vs. separate carrier expenses so separate logistics
 *   costs are capitalized into FIFO without inflating debt to the goods supplier.
 */
export function computePurchaseReceiptExpenseAllocation(params: {
  method: ExpenseAllocationMethod;
  items: AllocatorItemLineInput[];
  expenses: AllocatorExpenseLineInput[];
  discountAmount?: string | null;
}): ExpenseAllocationComputation {
  if (params.items.length === 0) {
    throw new AppError(400, 'EMPTY_DOCUMENT', 'Документ поступления должен содержать хотя бы одну строку.');
  }

  const discountCents = params.discountAmount
    ? parseScaledDecimal(params.discountAmount, 2, 'discountAmount')
    : 0n;
  if (discountCents < 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Скидка не может быть отрицательной.');
  }

  let totalExpensesCents = 0n;
  let supplierOwnedExpensesCents = 0n;
  let separateCarrierExpensesCents = 0n;

  for (const exp of params.expenses) {
    const cents = parseScaledDecimal(exp.amount, 2, 'expense.amount');
    if (cents < 0n) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Сумма дополнительного расхода не может быть отрицательной.');
    }
    totalExpensesCents += cents;

    const belongsToGoodsSupplier =
      exp.counterpartyType === 'goods_supplier' && exp.includeInSupplierPayable !== false;
    if (belongsToGoodsSupplier) {
      supplierOwnedExpensesCents += cents;
    } else {
      separateCarrierExpensesCents += cents;
    }
  }

  const parsedItems = params.items.map((item, idx) => {
    const qtyMilli = parseScaledDecimal(item.qty, 3, `items[${idx}].qty`);
    if (qtyMilli <= 0n) {
      throw new AppError(400, 'VALIDATION_ERROR', `Строка ${idx + 1}: количество должно быть больше 0.`);
    }

    const hasPrice = item.unitPrice !== null && item.unitPrice !== undefined && item.unitPrice.trim() !== '';
    const baseUnitPriceCents = hasPrice
      ? parseScaledDecimal(item.unitPrice!, 2, `items[${idx}].unitPrice`)
      : null;
    if (baseUnitPriceCents !== null && baseUnitPriceCents < 0n) {
      throw new AppError(400, 'VALIDATION_ERROR', `Строка ${idx + 1}: цена не может быть отрицательной.`);
    }

    const goodsLineTotalCents =
      baseUnitPriceCents !== null ? multiplyQtyByUnitCostCents(qtyMilli, baseUnitPriceCents) : null;

    const manualExtraCents =
      item.manualAllocatedExtraCost !== null &&
      item.manualAllocatedExtraCost !== undefined &&
      item.manualAllocatedExtraCost.trim() !== ''
        ? parseScaledDecimal(item.manualAllocatedExtraCost, 2, `items[${idx}].manualAllocatedExtraCost`)
        : 0n;
    if (manualExtraCents < 0n) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Строка ${idx + 1}: распределённый доп. расход не может быть отрицательным.`,
      );
    }

    return {
      index: idx,
      qtyMilli,
      baseUnitPriceCents,
      goodsLineTotalCents,
      manualExtraCents,
    };
  });

  const goodsSubtotalCents = parsedItems.reduce(
    (acc, line) => acc + (line.goodsLineTotalCents ?? 0n),
    0n,
  );

  if (discountCents > goodsSubtotalCents) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Скидка по документу не может превышать сумму товаров.',
    );
  }

  let allocatedCentsPerLine: bigint[];

  if (params.method === 'manual') {
    allocatedCentsPerLine = parsedItems.map((l) => l.manualExtraCents);
    const manualSum = allocatedCentsPerLine.reduce((acc, v) => acc + v, 0n);

    // If user entered header expenses, sum of manual allocations MUST match exact totalExpensesCents.
    // If no header expenses were supplied, manual line extra costs become the effective total.
    if (params.expenses.length > 0 && manualSum !== totalExpensesCents) {
      throw new AppError(
        400,
        'EXPENSE_ALLOCATION_SUM_MISMATCH',
        `Сумма ручного распределения доп. расходов (${formatScaledDecimal(manualSum, 2)} ₽) должна точно совпадать с итогом доп. расходов документа (${formatScaledDecimal(totalExpensesCents, 2)} ₽).`,
        {
          manualAllocatedSum: formatScaledDecimal(manualSum, 2),
          documentExpensesTotal: formatScaledDecimal(totalExpensesCents, 2),
        },
      );
    }
    if (params.expenses.length === 0 && manualSum > 0n) {
      totalExpensesCents = manualSum;
      supplierOwnedExpensesCents = manualSum;
    }
  } else if (params.method === 'by_quantity') {
    allocatedCentsPerLine = allocateProportionallyExact(
      totalExpensesCents,
      parsedItems.map((l) => l.qtyMilli),
    );
  } else {
    // Default: by_value (BR-029)
    allocatedCentsPerLine = allocateProportionallyExact(
      totalExpensesCents,
      parsedItems.map((l) => l.goodsLineTotalCents ?? 0n),
    );
  }

  const lines: AllocatedItemLineResult[] = parsedItems.map((line, i) => {
    const allocatedExtraCostCents = allocatedCentsPerLine[i] ?? 0n;
    const allocatedExtraUnitCostCents =
      allocatedExtraCostCents > 0n ? divideCentsByQtyMilli(allocatedExtraCostCents, line.qtyMilli) : 0n;

    const landedLineTotalCents =
      line.goodsLineTotalCents !== null ? line.goodsLineTotalCents + allocatedExtraCostCents : null;

    const landedUnitCostCents =
      line.baseUnitPriceCents !== null && landedLineTotalCents !== null
        ? divideCentsByQtyMilli(landedLineTotalCents, line.qtyMilli)
        : null;

    return {
      index: i,
      qtyMilli: line.qtyMilli,
      qtyStr: formatScaledDecimal(line.qtyMilli, 3),
      baseUnitPriceCents: line.baseUnitPriceCents,
      baseUnitPriceStr:
        line.baseUnitPriceCents !== null ? formatScaledDecimal(line.baseUnitPriceCents, 2) : null,
      goodsLineTotalCents: line.goodsLineTotalCents,
      goodsLineTotalStr:
        line.goodsLineTotalCents !== null ? formatScaledDecimal(line.goodsLineTotalCents, 2) : null,
      allocatedExtraCostCents,
      allocatedExtraCostStr: formatScaledDecimal(allocatedExtraCostCents, 2),
      allocatedExtraUnitCostCents,
      allocatedExtraUnitCostStr: formatScaledDecimal(allocatedExtraUnitCostCents, 2),
      landedLineTotalCents,
      landedLineTotalStr:
        landedLineTotalCents !== null ? formatScaledDecimal(landedLineTotalCents, 2) : null,
      landedUnitCostCents,
      landedUnitCostStr:
        landedUnitCostCents !== null ? formatScaledDecimal(landedUnitCostCents, 2) : null,
    };
  });

  const netGoodsCents = goodsSubtotalCents - discountCents;
  const supplierPayableAmountCents = netGoodsCents + supplierOwnedExpensesCents;
  const totalLandedCostCents = netGoodsCents + totalExpensesCents;

  return {
    method: params.method,
    goodsSubtotalCents,
    goodsSubtotalStr: formatScaledDecimal(goodsSubtotalCents, 2),
    discountCents,
    discountStr: formatScaledDecimal(discountCents, 2),
    totalExpensesCents,
    totalExpensesStr: formatScaledDecimal(totalExpensesCents, 2),
    supplierOwnedExpensesCents,
    supplierOwnedExpensesStr: formatScaledDecimal(supplierOwnedExpensesCents, 2),
    separateCarrierExpensesCents,
    separateCarrierExpensesStr: formatScaledDecimal(separateCarrierExpensesCents, 2),
    supplierPayableAmountCents,
    supplierPayableAmountStr: formatScaledDecimal(supplierPayableAmountCents, 2),
    totalLandedCostCents,
    totalLandedCostStr: formatScaledDecimal(totalLandedCostCents, 2),
    lines,
  };
}
