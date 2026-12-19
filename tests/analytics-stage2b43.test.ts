import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import {
  DEFAULT_STOCK_HEALTH_THRESHOLDS,
  MOS_DAYS_DIVISOR,
  STOCK_HEALTH_STATUSES,
  analyticsInventoryHealthQuerySchema,
} from '../shared/analytics-stage2b43.ts';
import {
  aggregateMultiWarehouseBalances,
  classifyStockHealth,
  computeOosAndCoverageMetrics,
  type StockHealthClassificationInput,
} from '../backend/src/services/stock-health-classifier.ts';
import {
  reconstructDailyStockMetrics,
  sanitizeHealthReasonDetails,
  type DayBoundarySlice,
} from '../backend/src/repositories/analytics-stage2b43.repository.ts';
import {
  canViewInventoryCostPrices,
  getAnalyticsInventoryHealth,
} from '../backend/src/services/analytics-stage2b42.service.ts';
import { pool } from '../backend/src/infrastructure/database/pool.ts';

after(async () => {
  await pool.end();
});

function baseInput(
  overrides: Partial<StockHealthClassificationInput> = {},
): StockHealthClassificationInput {
  return {
    stockSyncStatus: 'ok',
    physicalQty: 10,
    availableQty: 10,
    sold180dQty: 5,
    sold365dQty: 12,
    activeMonths12m: 6,
    adsOos: 0.1,
    doc: 100,
    mos: Number((100 / MOS_DAYS_DIVISOR).toFixed(2)),
    daysWithoutSales: 10,
    daysWithoutMovements: 10,
    daysSinceLastInflow: 120,
    strategicRole: 'standard',
    isProtectedRole: false,
    thresholds: DEFAULT_STOCK_HEALTH_THRESHOLDS,
    ...overrides,
  };
}

test('1. All 7 canonical BR-066 statuses are reachable and no 8th status exists', () => {
  const seen = new Set<string>();
  seen.add(classifyStockHealth(baseInput({ stockSyncStatus: 'unknown', physicalQty: null, availableQty: null })).stockHealth);
  seen.add(classifyStockHealth(baseInput({ availableQty: 0, sold180dQty: 3 })).stockHealth);
  seen.add(classifyStockHealth(baseInput({ doc: 30, adsOos: 0.33 })).stockHealth);
  seen.add(classifyStockHealth(baseInput({ doc: 100 })).stockHealth);
  seen.add(classifyStockHealth(baseInput({ doc: 320, activeMonths12m: 4, daysWithoutSales: 20 })).stockHealth);
  seen.add(classifyStockHealth(baseInput({ daysWithoutSales: 220, daysWithoutMovements: 10, sold180dQty: 0, adsOos: 0, doc: null, mos: null })).stockHealth);
  seen.add(classifyStockHealth(baseInput({ daysWithoutSales: 400, daysWithoutMovements: 200, sold180dQty: 0, sold365dQty: 0, adsOos: 0, doc: null, mos: null })).stockHealth);

  assert.equal(seen.size, 7);
  for (const s of seen) {
    assert.ok((STOCK_HEALTH_STATUSES as readonly string[]).includes(s), `Unexpected status: ${s}`);
  }
});

test('2. Priority: deficit (DOC <= 14d) overrides low (14 < DOC <= 45d)', () => {
  const d14 = classifyStockHealth(baseInput({ doc: 14, adsOos: 0.5, availableQty: 7 }));
  assert.equal(d14.stockHealth, 'deficit');
  assert.equal(d14.reasonCode, 'critical_doc_le_14d');

  const d1401 = classifyStockHealth(baseInput({ doc: 14.01, adsOos: 0.5, availableQty: 7 }));
  assert.equal(d1401.stockHealth, 'low');
  assert.equal(d1401.reasonCode, 'low_doc_le_45d');

  const d45 = classifyStockHealth(baseInput({ doc: 45, adsOos: 0.2, availableQty: 9 }));
  assert.equal(d45.stockHealth, 'low');
});

test('3. New arrival protection (<= 90d) maps to optimal with isNewArrivalProtected=true (not an 8th status)', () => {
  const fresh = classifyStockHealth(
    baseInput({
      daysSinceLastInflow: 90,
      daysWithoutSales: null,
      daysWithoutMovements: 90,
      sold180dQty: 0,
      sold365dQty: 0,
      adsOos: null,
      doc: null,
      mos: null,
      activeMonths12m: 0,
    }),
  );
  assert.equal(fresh.stockHealth, 'optimal');
  assert.equal(fresh.reasonCode, 'new_arrival_protected');
  assert.equal(fresh.isNewArrivalProtected, true);

  // Higher priority deficit still wins over new arrival protection
  const freshDeficit = classifyStockHealth(
    baseInput({
      daysSinceLastInflow: 10,
      doc: 5,
      adsOos: 1,
      availableQty: 5,
    }),
  );
  assert.equal(freshDeficit.stockHealth, 'deficit');
  assert.equal(freshDeficit.isNewArrivalProtected, false);
});

test('4. dead_stock requires >= 365d without sales AND >= 180d without movements', () => {
  const dead = classifyStockHealth(
    baseInput({
      daysWithoutSales: 365,
      daysWithoutMovements: 180,
      daysSinceLastInflow: 400,
      sold180dQty: 0,
      sold365dQty: 0,
      adsOos: 0,
      doc: null,
      mos: null,
      activeMonths12m: 0,
    }),
  );
  assert.equal(dead.stockHealth, 'dead_stock');
  assert.equal(dead.reasonCode, 'dead_no_sale_365d_no_move_180d');
  assert.equal(dead.details['diagnosticOnly'], true);
  assert.equal(dead.details['autoActionAllowed'], false);
});

test('5. slow_moving is distinct from dead_stock', () => {
  // No sale for 400d, but movement occurred 30d ago => NOT dead_stock, MUST be slow_moving
  const movedRecently = classifyStockHealth(
    baseInput({
      daysWithoutSales: 400,
      daysWithoutMovements: 30,
      daysSinceLastInflow: 150,
      sold180dQty: 0,
      sold365dQty: 0,
      adsOos: 0,
      doc: null,
      mos: null,
      activeMonths12m: 0,
    }),
  );
  assert.equal(movedRecently.stockHealth, 'slow_moving');
  assert.equal(movedRecently.reasonCode, 'slow_no_sale_180d');

  // Rare demand (<= 2 active months) with high DOC => slow_moving, not excess
  const rareDemand = classifyStockHealth(
    baseInput({
      daysWithoutSales: 60,
      daysWithoutMovements: 60,
      activeMonths12m: 2,
      doc: 350,
    }),
  );
  assert.equal(rareDemand.stockHealth, 'slow_moving');
  assert.equal(rareDemand.reasonCode, 'slow_rare_demand');
});

test('6. excess requires confirmed live demand (>= 3 active months) and DOC > 270d', () => {
  const excess = classifyStockHealth(
    baseInput({
      activeMonths12m: 3,
      doc: 270.01,
      daysWithoutSales: 20,
      daysWithoutMovements: 20,
    }),
  );
  assert.equal(excess.stockHealth, 'excess');
  assert.equal(excess.reasonCode, 'excess_doc_gt_270d');

  // Boundary DOC = 270 stays optimal
  const boundary = classifyStockHealth(
    baseInput({
      activeMonths12m: 3,
      doc: 270,
      daysWithoutSales: 20,
      daysWithoutMovements: 20,
    }),
  );
  assert.equal(boundary.stockHealth, 'optimal');
});

test('7-9. stock_unknown, negative balance, and physical_vs_ledger_mismatch map to insufficient_data', () => {
  const unk = classifyStockHealth(
    baseInput({ stockSyncStatus: 'unknown', physicalQty: null, availableQty: null }),
  );
  assert.equal(unk.stockHealth, 'insufficient_data');
  assert.equal(unk.reasonCode, 'stock_unknown');

  const neg = classifyStockHealth(
    baseInput({ stockSyncStatus: 'negative', physicalQty: -2, availableQty: -2 }),
  );
  assert.equal(neg.stockHealth, 'insufficient_data');
  assert.equal(neg.reasonCode, 'negative_balance');

  const mm = classifyStockHealth(
    baseInput({ stockSyncStatus: 'physical_vs_ledger_mismatch', physicalQty: 5, availableQty: 5 }),
  );
  assert.equal(mm.stockHealth, 'insufficient_data');
  assert.equal(mm.reasonCode, 'physical_vs_ledger_mismatch');
});

test('10-12. movement_chain_gap, OOS day, and unknown day reconstruction invariants', () => {
  const baseDayMs = Date.parse('2026-11-01T00:00:00Z');
  const dayMs = 86_400_000;
  // 5 days:
  // Day 0 (Nov 1): gap cutoff at Day 1 start -> unknown
  // Day 1 (Nov 2): gap cutoff inside Day 1 -> unknown
  // Day 2 (Nov 3): qty = 0 (confirmed OOS) -> oosDays (NOT inStockDays!)
  // Day 3 (Nov 4): qty = 5 (confirmed in-stock), sold 2 -> inStockDays
  // Day 4 (Nov 5): qty = 3 (confirmed in-stock), sold 1 -> inStockDays
  const days: DayBoundarySlice[] = [0, 1, 2, 3, 4].map((i) => ({
    date: `2026-11-0${i + 1}`,
    startMs: baseDayMs + i * dayMs,
    endMsExclusive: baseDayMs + (i + 1) * dayMs,
  }));

  const movesDesc = [
    { tsMs: baseDayMs + 4 * dayMs, delta: -2 }, // 5 -> 3 at Nov 5 00:00
    { tsMs: baseDayMs + 3 * dayMs, delta: 5 },  // 0 -> 5 at Nov 4 00:00
  ];
  const dailyNetQty = new Map<string, number>([
    ['2026-11-03', 10], // anomalous sale on OOS day must NOT pollute ADS_oos
    ['2026-11-04', 2],
    ['2026-11-05', 1],
  ]);

  const res = reconstructDailyStockMetrics({
    stockSyncStatus: 'ok',
    anchorQty: 3,
    anchorUpdatedAtMs: baseDayMs + 5 * dayMs,
    baselineMs: baseDayMs + 5 * dayMs,
    gapCutoffMs: baseDayMs + 1 * dayMs + 3600_000, // inside Day 1
    movesDesc,
    days,
    dailyNetQtyByDate: dailyNetQty,
  });

  assert.equal(res.unknownStockDays, 2);
  assert.equal(res.oosDays, 1);
  assert.equal(res.inStockDays, 2);
  assert.equal(res.unknownStockDays + res.oosDays! + res.inStockDays!, 5);
  assert.equal(res.netQtyInConfirmedInStockDays, 3); // 2 + 1 only!
});

test('13-15. Division by zero, ADS_oos = 0, and insufficient history (< 14 in-stock days)', () => {
  // Zero days
  const zeroDays = computeOosAndCoverageMetrics({
    stockSyncStatus: 'ok',
    availableQty: 10,
    inStockDays: 0,
    oosDays: 0,
    unknownStockDays: 365,
    netQtyInConfirmedInStockDays: 0,
    sumConfirmedStockQtyDays: 0,
    minInStockDaysForAds: 14,
  });
  assert.equal(zeroDays.inStockRatio, null);
  assert.equal(zeroDays.adsOos, null);
  assert.equal(zeroDays.daysOfStockLeft, null);
  assert.equal(zeroDays.monthsOfStockCoverage, null);
  assert.equal(zeroDays.turnoverDays, null);

  // ADS_oos = 0 with enough confirmed in-stock days => DOC/MOS/turnoverDays MUST be null (never Infinity)
  const zeroAds = computeOosAndCoverageMetrics({
    stockSyncStatus: 'ok',
    availableQty: 10,
    inStockDays: 100,
    oosDays: 0,
    unknownStockDays: 0,
    netQtyInConfirmedInStockDays: 0,
    sumConfirmedStockQtyDays: 1000,
    minInStockDaysForAds: 14,
  });
  assert.equal(zeroAds.inStockRatio, 1);
  assert.equal(zeroAds.adsOos, 0);
  assert.equal(zeroAds.daysOfStockLeft, null);
  assert.equal(zeroAds.monthsOfStockCoverage, null);
  assert.equal(zeroAds.turnoverDays, null);

  // Insufficient history (13 in-stock days < 14)
  const shortHist = computeOosAndCoverageMetrics({
    stockSyncStatus: 'ok',
    availableQty: 10,
    inStockDays: 13,
    oosDays: 0,
    unknownStockDays: 0,
    netQtyInConfirmedInStockDays: 5,
    sumConfirmedStockQtyDays: 130,
    minInStockDaysForAds: 14,
  });
  assert.equal(shortHist.adsOos, null);
  assert.equal(shortHist.daysOfStockLeft, null);

  // Valid confirmed OOS exclusion from ADS_oos denominator
  const oosAdjusted = computeOosAndCoverageMetrics({
    stockSyncStatus: 'ok',
    availableQty: 10,
    inStockDays: 20,
    oosDays: 80,
    unknownStockDays: 0,
    netQtyInConfirmedInStockDays: 10,
    sumConfirmedStockQtyDays: 200,
    minInStockDaysForAds: 14,
  });
  assert.equal(oosAdjusted.inStockRatio, 0.2);
  assert.equal(oosAdjusted.adsOos, 0.5); // 10 / 20, NOT 10 / 100
  assert.equal(oosAdjusted.daysOfStockLeft, 20); // 10 / 0.5
  assert.equal(oosAdjusted.monthsOfStockCoverage, Number((20 / MOS_DAYS_DIVISOR).toFixed(2)));
  assert.equal(oosAdjusted.turnoverDays, 20); // avgStock(2) * 100 / 10 = 20
});

test('16. Protected strategic roles are flagged and never auto-delisted', () => {
  const protectedDead = classifyStockHealth(
    baseInput({
      strategicRole: 'strategic',
      isProtectedRole: true,
      daysWithoutSales: 500,
      daysWithoutMovements: 300,
      daysSinceLastInflow: 600,
      sold180dQty: 0,
      sold365dQty: 0,
      adsOos: 0,
      doc: null,
      mos: null,
      activeMonths12m: 0,
    }),
  );
  assert.equal(protectedDead.stockHealth, 'dead_stock');
  assert.equal(protectedDead.details['isProtectedRole'], true);
  assert.equal(protectedDead.details['autoActionAllowed'], false);
  assert.ok(typeof protectedDead.details['protectedRoleNotice'] === 'string');
});

test('17. Multi-warehouse aggregation never leaks incomplete sum when any warehouse is unreliable', () => {
  const complete = aggregateMultiWarehouseBalances([
    { warehouseId: 'w1', externalSyncStatus: 'ok', physicalQty: 7, reservedQty: 2, hasOpenPhysicalVsLedgerMismatch: false },
    { warehouseId: 'w2', externalSyncStatus: 'ok', physicalQty: 5, reservedQty: 1, hasOpenPhysicalVsLedgerMismatch: false },
  ]);
  assert.equal(complete.stockSyncStatus, 'ok');
  assert.equal(complete.physicalQty, 12);
  assert.equal(complete.reservedQty, 3);
  assert.equal(complete.availableQty, 9);

  const incomplete = aggregateMultiWarehouseBalances([
    { warehouseId: 'w1', externalSyncStatus: 'ok', physicalQty: 7, reservedQty: 0, hasOpenPhysicalVsLedgerMismatch: false },
    { warehouseId: 'w2', externalSyncStatus: 'unknown', physicalQty: 0, reservedQty: 0, hasOpenPhysicalVsLedgerMismatch: false },
  ]);
  assert.equal(incomplete.stockSyncStatus, 'multi_warehouse_incomplete');
  assert.equal(incomplete.physicalQty, null);
  assert.equal(incomplete.availableQty, null);

  const classified = classifyStockHealth(
    baseInput({
      stockSyncStatus: incomplete.stockSyncStatus,
      physicalQty: incomplete.physicalQty,
      availableQty: incomplete.availableQty,
    }),
  );
  assert.equal(classified.stockHealth, 'insufficient_data');
  assert.equal(classified.reasonCode, 'multi_warehouse_incomplete');
});

test('18. RBAC cost-price masking strips purchase prices when purchases.read/finance.read are absent', () => {
  assert.equal(canViewInventoryCostPrices(['analytics.read']), false);
  assert.equal(canViewInventoryCostPrices(['products.read', 'inventory.read', 'sales.read']), false);
  assert.equal(canViewInventoryCostPrices(['analytics.read', 'purchases.read']), true);
  assert.equal(canViewInventoryCostPrices(['analytics.read', 'finance.read']), true);

  const rawDetails = { priorityStep: 5, unitPurchasePrice: 15900, unitRetailPrice: 24900 };
  assert.equal(sanitizeHealthReasonDetails(rawDetails, false)['unitPurchasePrice'], null);
  assert.equal(sanitizeHealthReasonDetails(rawDetails, false)['unitRetailPrice'], 24900);
  assert.equal(sanitizeHealthReasonDetails(rawDetails, true)['unitPurchasePrice'], 15900);
});

test('Live PostgreSQL invariants and service cost masking on published Stage 2B.4.3 run', async () => {
  const pubRes = await pool.query<{ id: string }>(
    `SELECT id FROM analytics_calc_runs WHERE metric_family = 'abc_xyz' AND is_published = true LIMIT 1`,
  );
  assert.equal(pubRes.rows.length, 1);
  const runId = pubRes.rows[0]!.id;

  const invRes = await pool.query<{
    total_active: number;
    total_insuff: number;
    insuff_unknown: number;
    insuff_neg: number;
    insuff_mismatch: number;
    bad_status: number;
    bad_insuff_cov: number;
    bad_zero_ads_doc: number;
    bad_missing_cost: number;
    bad_day_sum: number;
    bad_dead_sale: number;
    bad_dead_move: number;
    bad_dead_fresh: number;
    bad_2019_07_23: number;
  }>(
    `
      SELECT
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true)::int AS total_active,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND stock_health = 'insufficient_data')::int AS total_insuff,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND health_reason_code = 'stock_unknown')::int AS insuff_unknown,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND health_reason_code = 'negative_balance')::int AS insuff_neg,
        COUNT(*) FILTER (WHERE is_active_at_snapshot = true AND health_reason_code = 'physical_vs_ledger_mismatch')::int AS insuff_mismatch,
        COUNT(*) FILTER (WHERE stock_health NOT IN ('insufficient_data','deficit','low','optimal','excess','slow_moving','dead_stock'))::int AS bad_status,
        COUNT(*) FILTER (WHERE stock_health = 'insufficient_data' AND (days_of_stock_left IS NOT NULL OR months_of_stock_coverage IS NOT NULL))::int AS bad_insuff_cov,
        COUNT(*) FILTER (WHERE (avg_daily_sales_oos IS NULL OR avg_daily_sales_oos = 0) AND (days_of_stock_left IS NOT NULL OR months_of_stock_coverage IS NOT NULL))::int AS bad_zero_ads_doc,
        COUNT(*) FILTER (WHERE stock_value_purchase_source = 'missing' AND stock_value_purchase IS NOT NULL)::int AS bad_missing_cost,
        COUNT(*) FILTER (WHERE (in_stock_days IS NOT NULL AND oos_days IS NOT NULL) AND (in_stock_days + oos_days + unknown_stock_days) <> total_days_in_window)::int AS bad_day_sum,
        COUNT(*) FILTER (WHERE stock_health = 'dead_stock' AND days_without_sales < 365)::int AS bad_dead_sale,
        COUNT(*) FILTER (WHERE stock_health = 'dead_stock' AND days_without_movements < 180)::int AS bad_dead_move,
        COUNT(*) FILTER (WHERE stock_health = 'dead_stock' AND is_new_arrival_protected = true)::int AS bad_dead_fresh,
        COUNT(*) FILTER (WHERE last_movement_date = DATE '2019-07-23')::int AS bad_2019_07_23
      FROM analytics_assortment_snapshots
      WHERE calc_run_id = $1
    `,
    [runId],
  );
  const inv = invRes.rows[0]!;
  assert.equal(inv.total_active, 3886);
  assert.equal(inv.total_insuff, 52);
  assert.equal(inv.insuff_unknown, 41);
  assert.equal(inv.insuff_neg, 8);
  assert.equal(inv.insuff_mismatch, 3);
  assert.equal(inv.bad_status, 0);
  assert.equal(inv.bad_insuff_cov, 0);
  assert.equal(inv.bad_zero_ads_doc, 0);
  assert.equal(inv.bad_missing_cost, 0);
  assert.equal(inv.bad_day_sum, 0);
  assert.equal(inv.bad_dead_sale, 0);
  assert.equal(inv.bad_dead_move, 0);
  assert.equal(inv.bad_dead_fresh, 0);
  assert.equal(inv.bad_2019_07_23, 0);

  // Service check with costVisible=true vs costVisible=false
  const q = analyticsInventoryHealthQuerySchema.parse({
    stockHealth: 'dead_stock',
    sortBy: 'stockValuePurchase',
    pageSize: 5,
  });
  const ownerResp = await getAnalyticsInventoryHealth(q, ['analytics.read', 'purchases.read', 'finance.read']);
  assert.equal(ownerResp.costVisible, true);
  assert.ok(ownerResp.summary.valuationCoverage.totalKnownPurchaseValue !== null);
  assert.equal(ownerResp.summary.byStatus.length, 7);

  const restrictedResp = await getAnalyticsInventoryHealth(q, ['analytics.read']);
  assert.equal(restrictedResp.costVisible, false);
  assert.equal(restrictedResp.summary.valuationCoverage.totalKnownPurchaseValue, null);
  for (const st of restrictedResp.summary.byStatus) {
    assert.equal(st.stockValuePurchase, null);
  }
  for (const item of restrictedResp.items) {
    assert.equal(item.stockValuePurchase, null);
    assert.equal(item.stockValuePurchaseSource, null);
    assert.equal(item.healthReasonDetails['unitPurchasePrice'], null);
  }
});
