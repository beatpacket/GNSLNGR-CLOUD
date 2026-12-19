import {
  DEFAULT_MARGIN_RELIABILITY_THRESHOLDS,
  DEFAULT_RFM_THRESHOLDS,
  ESTIMATED_MARGIN_TAG,
  type MarginReliabilityThresholds,
  type RfmSegment,
  type RfmThresholds,
} from '../../../shared/analytics-stage2b44.ts';

function round(val: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

export interface DualMarginInput {
  grossRevenue: number;
  grossQty: number;
  // Contour 1: strictly factual sale_items.unit_cost > 0
  factualCoveredRevenue: number;
  factualCoveredQty: number;
  factualCogs: number;
  hasAnyFactualCost: boolean;
  // Contour 2: strictly causal purchase_receipt_items.unit_price (received_at <= sold_at)
  estimatedGrossCoveredRevenue: number;
  estimatedGrossCoveredQty: number;
  estimatedGrossCogs: number;
  estimatedReturnsCoveredAmount: number;
  estimatedReturnsCogs: number;
  hasAnyEstimatedCost: boolean;
  // Current inventory economics inputs (reused from Stage 2B.4.3)
  stockValuePurchase: number | null;
  thresholds?: MarginReliabilityThresholds;
}

export interface DualMarginResult {
  factualCostCoveragePct: number;
  factualQtyCoveragePct: number;
  factualGrossProfit: number | null;
  factualMarginPct: number | null;
  factualMarkupPct: number | null;
  factualReliability: 'reliable' | 'partial' | 'insufficient_data';
  estimatedCoveredRevenue: number;
  estimatedCoveredQty: number;
  estimatedCogsNet: number | null;
  estimatedReturnsCogs: number | null;
  estimatedGrossProfit: number | null;
  estimatedCostCoveragePct: number;
  estimatedQtyCoveragePct: number;
  estimatedMarginPct: number | null;
  estimatedMarkupPct: number | null;
  estimatedTag: typeof ESTIMATED_MARGIN_TAG | null;
  estimatedReliability: 'estimated' | 'insufficient_data';
  gmroiFactual: number | null;
  gmroiEstimated: number | null;
}

/**
 * Computes two STRICTLY SEPARATE margin contours:
 * 1. Factual margin (sale_items.unit_cost only; NULL cost excluded, never replaced by 0).
 * 2. Estimated margin (nearest strictly prior purchase_receipt_items.unit_price <= sold_at;
 *    tagged 'estimated_not_accounting', never mixed with factual).
 * MarginPct and MarkupPct are kept strictly distinct.
 */
export function computeDualContourMargin(input: DualMarginInput): DualMarginResult {
  const th = input.thresholds ?? DEFAULT_MARGIN_RELIABILITY_THRESHOLDS;

  const grossRev = Math.max(0, input.grossRevenue);
  const grossQty = Math.max(0, input.grossQty);

  // --- Contour 1: Factual ---
  const factCovPct =
    grossRev > 0 ? Math.min(100, round((input.factualCoveredRevenue / grossRev) * 100, 2)) : 0;
  const factQtyPct =
    grossQty > 0 ? Math.min(100, round((input.factualCoveredQty / grossQty) * 100, 2)) : 0;

  const factualReliability: 'reliable' | 'partial' | 'insufficient_data' =
    !input.hasAnyFactualCost || grossRev <= 0 || factCovPct < th.displayMinCoveragePct
      ? 'insufficient_data'
      : factCovPct >= th.reliableCoveragePct
        ? 'reliable'
        : 'partial';

  const factualGrossProfit =
    input.hasAnyFactualCost ? round(input.factualCoveredRevenue - input.factualCogs, 2) : null;

  const factualMarginPct =
    factualReliability !== 'insufficient_data' &&
    factualGrossProfit !== null &&
    input.factualCoveredRevenue > 0
      ? round((factualGrossProfit / input.factualCoveredRevenue) * 100, 2)
      : null;

  const factualMarkupPct =
    factualReliability !== 'insufficient_data' &&
    factualGrossProfit !== null &&
    input.factualCogs > 0
      ? round((factualGrossProfit / input.factualCogs) * 100, 2)
      : null;

  // --- Contour 2: Estimated (strictly prior purchase price only) ---
  const estCovRevGross = Math.max(0, input.estimatedGrossCoveredRevenue);
  const estCovQty = Math.max(0, input.estimatedGrossCoveredQty);
  const estCovPct = grossRev > 0 ? Math.min(100, round((estCovRevGross / grossRev) * 100, 2)) : 0;
  const estQtyPct = grossQty > 0 ? Math.min(100, round((estCovQty / grossQty) * 100, 2)) : 0;

  const estCovNetRev = round(estCovRevGross - Math.max(0, input.estimatedReturnsCoveredAmount), 2);
  const estReturnsCogs = input.hasAnyEstimatedCost
    ? round(Math.max(0, input.estimatedReturnsCogs), 2)
    : null;
  const estCogsNet = input.hasAnyEstimatedCost
    ? round(input.estimatedGrossCogs - Math.max(0, input.estimatedReturnsCogs), 2)
    : null;

  const estimatedReliability: 'estimated' | 'insufficient_data' =
    !input.hasAnyEstimatedCost || grossRev <= 0 || estCovPct < th.displayMinCoveragePct
      ? 'insufficient_data'
      : 'estimated';

  const estGrossProfit =
    input.hasAnyEstimatedCost && estCogsNet !== null ? round(estCovNetRev - estCogsNet, 2) : null;

  const estMarginPct =
    estimatedReliability === 'estimated' && estGrossProfit !== null && estCovNetRev > 0
      ? round((estGrossProfit / estCovNetRev) * 100, 2)
      : null;

  const estMarkupPct =
    estimatedReliability === 'estimated' && estGrossProfit !== null && estCogsNet !== null && estCogsNet > 0
      ? round((estGrossProfit / estCogsNet) * 100, 2)
      : null;

  // --- GMROI (only when stock purchase value > 0 AND coverage >= reliableCoveragePct) ---
  const stockVal = input.stockValuePurchase;
  const hasStockVal = stockVal !== null && Number.isFinite(stockVal) && stockVal > 0;

  const gmroiFactual =
    hasStockVal &&
    factualReliability === 'reliable' &&
    factualGrossProfit !== null
      ? round(factualGrossProfit / stockVal, 2)
      : null;

  const gmroiEstimated =
    hasStockVal &&
    estimatedReliability === 'estimated' &&
    estCovPct >= th.reliableCoveragePct &&
    estGrossProfit !== null
      ? round(estGrossProfit / stockVal, 2)
      : null;

  return {
    factualCostCoveragePct: factCovPct,
    factualQtyCoveragePct: factQtyPct,
    factualGrossProfit,
    factualMarginPct,
    factualMarkupPct,
    factualReliability,
    estimatedCoveredRevenue: estCovNetRev,
    estimatedCoveredQty: round(estCovQty, 3),
    estimatedCogsNet: estCogsNet,
    estimatedReturnsCogs: estReturnsCogs,
    estimatedGrossProfit: estGrossProfit,
    estimatedCostCoveragePct: estCovPct,
    estimatedQtyCoveragePct: estQtyPct,
    estimatedMarginPct: estMarginPct,
    estimatedMarkupPct: estMarkupPct,
    estimatedTag: estimatedReliability === 'estimated' ? ESTIMATED_MARGIN_TAG : null,
    estimatedReliability,
    gmroiFactual,
    gmroiEstimated,
  };
}

export interface RfmCustomerClassificationInput {
  purchasesCount: number;
  netSpent: number;
  recencyDays: number | null;
  daysSinceFirstPurchase: number | null;
  thresholds?: RfmThresholds;
}

export interface RfmCustomerClassificationResult {
  avgCheck: number | null;
  rScore: number | null;
  fScore: number | null;
  mScore: number | null;
  rfmSegment: RfmSegment | null;
}

/**
 * Classifies an identified customer using approved Decision D-06 Profile A absolute thresholds.
 * Strictly enforces:
 * - F = 0 => avgCheck = NULL, scores = NULL, rfmSegment = NULL.
 * - NO quantiles on F (absolute counts only).
 * - Top-down mutually exclusive order: lost -> inactive -> new -> valuable -> loyal -> one_time.
 */
export function classifyRfmCustomer(
  input: RfmCustomerClassificationInput,
): RfmCustomerClassificationResult {
  if (input.purchasesCount <= 0 || input.recencyDays === null) {
    return {
      avgCheck: null,
      rScore: null,
      fScore: null,
      mScore: null,
      rfmSegment: null,
    };
  }

  const t = input.thresholds ?? DEFAULT_RFM_THRESHOLDS;
  const f = input.purchasesCount;
  const r = Math.max(0, input.recencyDays);
  const firstDays =
    input.daysSinceFirstPurchase !== null ? Math.max(0, input.daysSinceFirstPurchase) : r;
  const m = input.netSpent;
  const avgCheck = round(m / f, 2);

  // Absolute scores (1..5), ZERO quantiles on F per D-06.
  const rScore =
    r <= t.tNewDays ? 5 : r <= 180 ? 4 : r <= t.tInactiveDays ? 3 : r <= t.tLostDays ? 2 : 1;
  const fScore = f >= 5 ? 5 : f === 4 ? 4 : f === 3 ? 3 : f === 2 ? 2 : 1;
  const mScore =
    m >= t.mValuableSingle
      ? 5
      : m >= t.mValuableWithF2
        ? 4
        : m >= 10000
          ? 3
          : m >= 3500
            ? 2
            : 1;

  let rfmSegment: RfmSegment;
  if (r > t.tLostDays) {
    rfmSegment = 'lost';
  } else if (r > t.tInactiveDays) {
    rfmSegment = 'inactive';
  } else if (firstDays <= t.tNewDays) {
    rfmSegment = 'new';
  } else if ((f >= t.fLoyalMin && m >= t.mValuableWithF2) || m >= t.mValuableSingle) {
    rfmSegment = 'valuable';
  } else if (f >= t.fLoyalMin) {
    rfmSegment = 'loyal';
  } else {
    rfmSegment = 'one_time';
  }

  return {
    avgCheck,
    rScore,
    fScore,
    mScore,
    rfmSegment,
  };
}
