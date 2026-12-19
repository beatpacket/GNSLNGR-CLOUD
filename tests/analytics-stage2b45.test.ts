import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  DEFAULT_FORECAST_BOOTSTRAP_SEED,
  DEFAULT_FORECAST_PARAMS,
  DEFAULT_SERVICE_LEVEL_MATRIX,
  FORECAST_BOOTSTRAP_ALGORITHM_VERSION,
  STORE_TOTAL_ENTITY_ID,
  analyticsForecastsQuerySchema,
  analyticsRecommendationsQuerySchema,
  forecastModelOverrideBodySchema,
  recommendationFeedbackBodySchema,
} from '../shared/analytics-stage2b45.ts';
import {
  buildRecommendationCard7Point,
  computeMarkovBootstrapQuantiles,
  computeRopScenarios,
  forecastAddHw,
  forecastEntitySeries,
  forecastMa3,
  forecastS1Policy,
  forecastSba,
  forecastTsb,
  resolveServiceLevelTarget,
} from '../backend/src/services/demand-forecast-engine.ts';
import { getFullCalendarMonths } from '../backend/src/repositories/analytics-stage2b45.repository.ts';
import {
  getAnalyticsForecasts,
  getAnalyticsRecommendations,
} from '../backend/src/services/analytics-stage2b42.service.ts';
import { pool } from '../backend/src/infrastructure/database/pool.ts';

after(async () => {
  await pool.end();
});

test('1. getFullCalendarMonths excludes partial boundary months', () => {
  const months = getFullCalendarMonths('2019-07-13', '2026-12-17');
  assert.equal(months[0], '2019-08');
  assert.equal(months[months.length - 1], '2026-11');
  assert.equal(months.length, 88);

  const exact = getFullCalendarMonths('2025-01-01', '2025-03-31');
  assert.deepEqual(exact, ['2025-01', '2025-02', '2025-03']);
});

test('2. Individual models enforce minimum history requirements and non-negativity', () => {
  assert.equal(forecastMa3([1, 2], 1), null);
  assert.equal(forecastMa3([2, 4, 6], 1), 4);
  assert.equal(forecastSba([0, 1, 0, 2, 0], 1), null);
  assert.equal(forecastTsb([0, 0, 1, 0, 2, 0], 1), null);
  assert.equal(forecastAddHw(new Array(20).fill(5), 1), null);
  assert.ok((forecastAddHw(new Array(30).fill(10), 1) ?? -1) >= 0);
  assert.equal(forecastS1Policy([0, 0, 1, 0], 1), 0.25);
});

test('3. S0 strictly produces NULL forecast, NULL quantiles, NULL ROP, NULL Q_rec', () => {
  const fc = forecastEntitySeries({
    entityLevel: 'product',
    entityId: '00000000-0000-0000-0000-000000000001',
    horizonMonths: 1,
    monthlySeries: new Array(24).fill(0),
    demandSegment: 'S0',
  });
  assert.equal(fc.modelRecommended, 'none');
  assert.equal(fc.modelUsed, 'none');
  assert.equal(fc.pointForecastQty, null);
  assert.equal(fc.q80Qty, null);
  assert.equal(fc.q90Qty, null);
  assert.equal(fc.q95Qty, null);
  assert.equal(fc.reliabilityStatus, 'insufficient_data');
  assert.equal(fc.explanation['mapeUsed'], false);

  const rop = computeRopScenarios({
    productId: '00000000-0000-0000-0000-000000000001',
    demandSegment: 'S0',
    stockHealth: 'optimal',
    stockSyncStatus: 'ok',
    currentPhysicalQty: 5,
    currentAvailableQty: 5,
    hasCriticalOpenDiscrepancy: false,
    pointForecast1mQty: fc.pointForecastQty,
    monthlySeries: new Array(24).fill(0),
    categoryId: null,
    strategicRole: 'standard',
    abcRevenueClass: 'C',
  });
  assert.equal(rop.ropBlocked, true);
  assert.equal(rop.ropBlockReason, 's0_no_forecast');
  assert.equal(rop.safetyStockQty, null);
  assert.equal(rop.reorderPointQty, null);
  assert.equal(rop.recommendedReorderQty, null);
  assert.equal(rop.ropScenarios.length, 0);
});

test('4. S1 uses s1_policy and retains naive baseline + alternatives', () => {
  const series = [0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0];
  const fc = forecastEntitySeries({
    entityLevel: 'product',
    entityId: '00000000-0000-0000-0000-000000000002',
    horizonMonths: 1,
    monthlySeries: series,
    demandSegment: 'S1',
  });
  assert.equal(fc.modelRecommended, 's1_policy');
  assert.equal(fc.modelUsed, 's1_policy');
  assert.equal(fc.baselineModel, 'naive');
  assert.ok(fc.alternatives.length >= 3);
  assert.equal(fc.explanation['mapeUsed'], false);
});

test('5. S2 triggers fallback to ma3 when SBA/TSB fail bias or WAPE check', () => {
  // Short noisy S2 series where SBA/TSB cannot beat MA3
  const series = [0, 0, 0, 0, 0, 5, 0, 1, 0, 0, 4, 0, 0, 0, 3, 0, 2, 0];
  const fc = forecastEntitySeries({
    entityLevel: 'product',
    entityId: '00000000-0000-0000-0000-000000000003',
    horizonMonths: 1,
    monthlySeries: series,
    demandSegment: 'S2',
    paramsConfig: { ...DEFAULT_FORECAST_PARAMS, s2FallbackBiasLimitPct: 1 },
  });
  assert.equal(fc.modelRecommended, 'ma3');
  assert.equal(fc.fallbackTriggered, true);
  assert.ok(fc.fallbackReason && fc.fallbackReason.includes('MA3'));
});

test('6. Markov Bootstrap is strictly deterministic and monotone (q80 <= q90 <= q95)', () => {
  const series = [0, 3, 0, 0, 5, 2, 0, 1, 0, 4, 0, 0, 2, 0, 6, 0, 1, 0];
  const run1 = computeMarkovBootstrapQuantiles({
    series,
    pointForecast: 1.5,
    horizonMonths: 1,
    seedKey: 'product:test-seed:h1',
    baseSeed: DEFAULT_FORECAST_BOOTSTRAP_SEED,
    iterations: 400,
  });
  const run2 = computeMarkovBootstrapQuantiles({
    series,
    pointForecast: 1.5,
    horizonMonths: 1,
    seedKey: 'product:test-seed:h1',
    baseSeed: DEFAULT_FORECAST_BOOTSTRAP_SEED,
    iterations: 400,
  });
  assert.deepEqual(run1, run2);
  assert.ok(run1.q80 >= 0);
  assert.ok(run1.q90 >= run1.q80);
  assert.ok(run1.q95 >= run1.q90);
  assert.equal(FORECAST_BOOTSTRAP_ALGORITHM_VERSION, 'markov_bootstrap_v1');
});

test('7. Service level matrix respects priority: category > strategic_role > ABC > default', () => {
  const customMatrix = {
    ...DEFAULT_SERVICE_LEVEL_MATRIX,
    byCategoryId: { 'cat-1': { alpha: 0.95 as const, quantile: 'q95' as const } },
  };
  const byCat = resolveServiceLevelTarget({
    matrix: customMatrix,
    categoryId: 'cat-1',
    strategicRole: 'long_tail',
    abcRevenueClass: 'C',
  });
  assert.equal(byCat.alpha, 0.95);
  assert.equal(byCat.quantile, 'q95');

  const byRole = resolveServiceLevelTarget({
    matrix: customMatrix,
    categoryId: 'cat-other',
    strategicRole: 'core',
    abcRevenueClass: 'C',
  });
  assert.equal(byRole.alpha, 0.95);

  const byAbc = resolveServiceLevelTarget({
    matrix: customMatrix,
    categoryId: null,
    strategicRole: 'standard',
    abcRevenueClass: 'B',
  });
  assert.equal(byAbc.alpha, 0.9);
  assert.equal(byAbc.quantile, 'q90');

  const def = resolveServiceLevelTarget({
    matrix: customMatrix,
    categoryId: null,
    strategicRole: 'standard',
    abcRevenueClass: null,
  });
  assert.equal(def.alpha, 0.8);
  assert.equal(def.quantile, 'q80');
});

test('8. ROP blocks strictly on physical_vs_ledger_mismatch, negative_balance, stock_unknown (ahead of S0)', () => {
  const base = {
    productId: '00000000-0000-0000-0000-000000000008',
    demandSegment: 'S0',
    stockHealth: 'insufficient_data' as const,
    stockSyncStatus: 'ok',
    currentPhysicalQty: 5 as number | null,
    currentAvailableQty: 5 as number | null,
    hasCriticalOpenDiscrepancy: false,
    pointForecast1mQty: null as number | null,
    monthlySeries: new Array(12).fill(0),
    categoryId: null,
    strategicRole: 'standard',
    abcRevenueClass: 'C',
  };

  const mismatch = computeRopScenarios({ ...base, stockSyncStatus: 'physical_vs_ledger_mismatch' });
  assert.equal(mismatch.ropBlocked, true);
  assert.equal(mismatch.ropBlockReason, 'physical_vs_ledger_mismatch');
  assert.equal(mismatch.reorderPointQty, null);

  const neg = computeRopScenarios({ ...base, stockSyncStatus: 'negative', currentPhysicalQty: -2 });
  assert.equal(neg.ropBlocked, true);
  assert.equal(neg.ropBlockReason, 'negative_balance');
  assert.equal(neg.recommendedReorderQty, null);

  const unk = computeRopScenarios({
    ...base,
    stockSyncStatus: 'unknown',
    currentPhysicalQty: null,
    currentAvailableQty: null,
  });
  assert.equal(unk.ropBlocked, true);
  assert.equal(unk.ropBlockReason, 'stock_unknown');
  assert.equal(unk.safetyStockQty, null);
});

test('9. Scenario ROP returns 7/14/30d with assumedLeadTime=true, onOrderQty=0, moq=null, packMultiple=null', () => {
  const rop = computeRopScenarios({
    productId: '00000000-0000-0000-0000-000000000009',
    demandSegment: 'S4',
    stockHealth: 'deficit',
    stockSyncStatus: 'ok',
    currentPhysicalQty: 0,
    currentAvailableQty: 0,
    hasCriticalOpenDiscrepancy: false,
    pointForecast1mQty: 30,
    monthlySeries: [28, 30, 32, 29, 31, 30, 27, 33, 30, 29, 31, 30],
    categoryId: null,
    strategicRole: 'core',
    abcRevenueClass: 'A',
  });
  assert.equal(rop.ropBlocked, false);
  assert.equal(rop.ropScenarios.length, 3);
  assert.deepEqual(
    rop.ropScenarios.map((s) => s.leadTimeDays),
    [7, 14, 30],
  );
  for (const sc of rop.ropScenarios) {
    assert.equal(sc.assumedLeadTime, true);
    assert.equal(sc.reliabilityStatus, 'partial_history');
    assert.equal(sc.onOrderQty, 0);
    assert.equal(sc.moq, null);
    assert.equal(sc.packMultiple, null);
    assert.ok(Number(sc.reorderPointQty) >= Number(sc.expectedDemandL));
  }
  // Longer lead time => higher or equal ROP
  assert.ok(Number(rop.ropScenarios[2]!.reorderPointQty) >= Number(rop.ropScenarios[1]!.reorderPointQty));
  assert.ok(Number(rop.ropScenarios[1]!.reorderPointQty) >= Number(rop.ropScenarios[0]!.reorderPointQty));
});

test('10. 7-point recommendation card protects long_tail from auto-delisting and emits fix_data for integrity blockers', () => {
  const protectedCard = buildRecommendationCard7Point({
    windowStart: '2019-08-01',
    windowEnd: '2026-11-30',
    formulaVersion: 'stage2b45_v1',
    historyMonthsUsed: 88,
    inStockDays: 300,
    oosDays: 0,
    adsOos: '0.01',
    demandSegment: 'S1',
    abcRevenueClass: 'C',
    strategicRole: 'long_tail',
    isProtectedRole: true,
    stockHealth: 'dead_stock',
    currentAvailableQty: '2.000',
    stockSyncStatus: 'ok',
    costCoveragePct: '80.00',
    modelRecommended: 's1_policy',
    modelUsed: 's1_policy',
    rop: {
      ropBlocked: false,
      ropBlockReason: null,
      serviceLevelTarget: 0.8,
      serviceLevelQuantile: 'q80',
      serviceLevelReason: 'role',
      safetyStockQty: 0,
      reorderPointQty: 1,
      recommendedReorderQty: 0,
      ropScenarios: [],
    },
  });
  assert.equal(protectedCard.recType, 'protect_long_tail');
  assert.ok(protectedCard.card !== null);
  assert.equal(protectedCard.card.supportingFacts.assumedLeadTime, true);
  assert.deepEqual(protectedCard.card.expertActions, ['accept', 'modify', 'reject', 'defer']);

  const fixCard = buildRecommendationCard7Point({
    windowStart: '2019-08-01',
    windowEnd: '2026-11-30',
    formulaVersion: 'stage2b45_v1',
    historyMonthsUsed: 88,
    inStockDays: null,
    oosDays: null,
    adsOos: null,
    demandSegment: 'S0',
    abcRevenueClass: 'C',
    strategicRole: 'standard',
    isProtectedRole: false,
    stockHealth: 'insufficient_data',
    currentAvailableQty: null,
    stockSyncStatus: 'unknown',
    costCoveragePct: null,
    modelRecommended: 'none',
    modelUsed: 'none',
    rop: {
      ropBlocked: true,
      ropBlockReason: 'stock_unknown',
      serviceLevelTarget: 0.8,
      serviceLevelQuantile: 'q80',
      serviceLevelReason: 'default',
      safetyStockQty: null,
      reorderPointQty: null,
      recommendedReorderQty: null,
      ropScenarios: [],
    },
  });
  assert.equal(fixCard.recType, 'fix_data');
  assert.equal(fixCard.priority, 10);
});

test('11. Zod schemas validate overrides, feedback (modify requires expertQty), and leadTimeDays', () => {
  assert.throws(() =>
    forecastModelOverrideBodySchema.parse({
      entityLevel: 'store',
      entityId: STORE_TOTAL_ENTITY_ID,
      horizonMonths: 1,
      model: 'ma3',
      reason: 'x', // < 3 chars
    }),
  );
  assert.throws(() =>
    recommendationFeedbackBodySchema.parse({
      expertDecision: 'modify',
      reasonCode: 'supplier_constraint',
      // missing expertQty!
    }),
  );
  const okFeedback = recommendationFeedbackBodySchema.parse({
    expertDecision: 'modify',
    expertQty: 5,
    reasonCode: 'supplier_constraint',
    comment: 'MOQ поставщика',
  });
  assert.equal(okFeedback.expertQty, 5);
  assert.throws(() => analyticsRecommendationsQuerySchema.parse({ leadTimeDays: 21 }));
  assert.equal(analyticsForecastsQuerySchema.parse({}).pageSize, 50);
});

test('12. Live DB published stock_forecast run satisfies S0, quantile monotonicity, and no-MAPE invariants', async () => {
  const runRes = await pool.query<{ id: string }>(
    `SELECT id FROM analytics_calc_runs WHERE metric_family = 'stock_forecast' AND is_published = true LIMIT 1`,
  );
  assert.equal(runRes.rows.length, 1);
  const runId = runRes.rows[0]!.id;

  const invRes = await pool.query<{
    total_rows: number;
    store_rows: number;
    s0_bad: number;
    mono_bad: number;
    blocked_bad: number;
    assumed_false: number;
    fix_data_count: number;
  }>(
    `
      SELECT
        count(*)::int AS total_rows,
        count(*) FILTER (WHERE entity_level = 'store')::int AS store_rows,
        count(*) FILTER (WHERE demand_segment = 'S0' AND (point_forecast_qty IS NOT NULL OR q80_qty IS NOT NULL OR reorder_point_qty IS NOT NULL OR recommended_reorder_qty IS NOT NULL))::int AS s0_bad,
        count(*) FILTER (WHERE q80_qty IS NOT NULL AND (q90_qty < q80_qty OR q95_qty < q90_qty OR q80_qty < 0))::int AS mono_bad,
        count(*) FILTER (WHERE rop_blocked = true AND (safety_stock_qty IS NOT NULL OR reorder_point_qty IS NOT NULL OR recommended_reorder_qty IS NOT NULL))::int AS blocked_bad,
        count(*) FILTER (WHERE assumed_lead_time = false)::int AS assumed_false,
        count(*) FILTER (WHERE entity_level = 'product' AND horizon_months = 1 AND recommendation_type = 'fix_data')::int AS fix_data_count
      FROM analytics_demand_forecasts
      WHERE calc_run_id = $1
    `,
    [runId],
  );
  const inv = invRes.rows[0]!;
  assert.equal(inv.store_rows, 3);
  assert.ok(inv.total_rows > 10000);
  assert.equal(inv.s0_bad, 0);
  assert.equal(inv.mono_bad, 0);
  assert.equal(inv.blocked_bad, 0);
  assert.equal(inv.assumed_false, 0);
  assert.equal(inv.fix_data_count, 52);
});

test('13. Service-layer RBAC masks purchase cost and margin when purchases.read/finance.read are absent', async () => {
  const noCost = await getAnalyticsRecommendations(
    analyticsRecommendationsQuerySchema.parse({ recType: 'replenish', pageSize: 10 }),
    ['analytics.read'],
  );
  assert.equal(noCost.costVisible, false);
  assert.ok(noCost.items.length > 0);
  for (const item of noCost.items) {
    assert.equal(item.stockValuePurchase, null);
    assert.equal(item.estimatedMarginPct, null);
  }

  const fcResp = await getAnalyticsForecasts(
    analyticsForecastsQuerySchema.parse({ entityLevel: 'store', horizonMonths: 1 }),
    ['analytics.read'],
  );
  assert.equal(fcResp.costVisible, false);
  assert.equal(fcResp.items.length, 1);
  assert.equal(fcResp.items[0]!.entityId, STORE_TOTAL_ENTITY_ID);
});

test('14. Append-only override and feedback DB constraints reject invalid values', async () => {
  const ownerRes = await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE email = 'beatpacket@gmail.com' LIMIT 1`,
  );
  const ownerId = ownerRes.rows[0]!.id;

  await assert.rejects(() =>
    pool.query(
      `INSERT INTO analytics_forecast_model_overrides (entity_level, entity_id, horizon_months, override_model, reason, overridden_by_user_id)
       VALUES ('store', 'STORE_TOTAL', 1, 'ma3', 'x', $1)`,
      [ownerId],
    ),
  );
});

test('15. CloudShop remains strictly read-only (sync flags false)', async () => {
  const res = await pool.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM system_settings WHERE key IN ('cloudshop_sync_enabled', 'cloudshop_mirror_images_enabled') ORDER BY key`,
  );
  assert.equal(res.rows.length, 2);
  for (const row of res.rows) {
    assert.equal(row.value, false);
  }
});
