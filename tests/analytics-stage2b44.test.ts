import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  ESTIMATED_MARGIN_TAG,
  RFM_SEGMENTS,
  analyticsMarginQuerySchema,
  analyticsRfmCustomersQuerySchema,
} from '../shared/analytics-stage2b44.ts';
import {
  classifyRfmCustomer,
  computeDualContourMargin,
} from '../backend/src/services/margin-rfm-calculator.ts';
import {
  getAnalyticsInventoryEconomics,
  getAnalyticsMargin,
  getAnalyticsRfmSummary,
} from '../backend/src/services/analytics-stage2b42.service.ts';
import { pool } from '../backend/src/infrastructure/database/pool.ts';

after(async () => {
  await pool.end();
});

test('1. Unknown cost is never replaced with 0 in factual or estimated contours', () => {
  const res = computeDualContourMargin({
    grossRevenue: 10000,
    grossQty: 5,
    factualCoveredRevenue: 0,
    factualCoveredQty: 0,
    factualCogs: 0,
    hasAnyFactualCost: false,
    estimatedGrossCoveredRevenue: 0,
    estimatedGrossCoveredQty: 0,
    estimatedGrossCogs: 0,
    estimatedReturnsCoveredAmount: 0,
    estimatedReturnsCogs: 0,
    hasAnyEstimatedCost: false,
    stockValuePurchase: 5000,
  });

  assert.equal(res.factualGrossProfit, null);
  assert.equal(res.factualMarginPct, null);
  assert.equal(res.factualMarkupPct, null);
  assert.equal(res.factualReliability, 'insufficient_data');
  assert.equal(res.estimatedCogsNet, null);
  assert.equal(res.estimatedGrossProfit, null);
  assert.equal(res.estimatedMarginPct, null);
  assert.equal(res.estimatedMarkupPct, null);
  assert.equal(res.estimatedTag, null);
  assert.equal(res.estimatedReliability, 'insufficient_data');
  assert.equal(res.gmroiFactual, null);
  assert.equal(res.gmroiEstimated, null);
});

test('2. Factual and estimated contours stay separate; MarginPct and MarkupPct are distinct', () => {
  // Covered rev = 1000, COGS = 600 => GP = 400
  // MarginPct = 400/1000 = 40.00%, MarkupPct = 400/600 = 66.67%
  const res = computeDualContourMargin({
    grossRevenue: 1000,
    grossQty: 10,
    factualCoveredRevenue: 1000,
    factualCoveredQty: 10,
    factualCogs: 600,
    hasAnyFactualCost: true,
    estimatedGrossCoveredRevenue: 1000,
    estimatedGrossCoveredQty: 10,
    estimatedGrossCogs: 700,
    estimatedReturnsCoveredAmount: 0,
    estimatedReturnsCogs: 0,
    hasAnyEstimatedCost: true,
    stockValuePurchase: 200,
  });

  assert.equal(res.factualReliability, 'reliable');
  assert.equal(res.factualGrossProfit, 400);
  assert.equal(res.factualMarginPct, 40);
  assert.equal(res.factualMarkupPct, 66.67);
  assert.notEqual(res.factualMarginPct, res.factualMarkupPct);

  assert.equal(res.estimatedReliability, 'estimated');
  assert.equal(res.estimatedTag, ESTIMATED_MARGIN_TAG);
  assert.equal(res.estimatedGrossProfit, 300);
  assert.equal(res.estimatedMarginPct, 30);
  assert.equal(res.estimatedMarkupPct, 42.86);
  assert.notEqual(res.estimatedMarginPct, res.factualMarginPct);
  assert.equal(res.gmroiFactual, 2);
  assert.equal(res.gmroiEstimated, 1.5);
});

test('2b. Partial factual coverage (<80%) yields partial reliability and suppresses gmroi_factual', () => {
  const res = computeDualContourMargin({
    grossRevenue: 1000,
    grossQty: 10,
    factualCoveredRevenue: 500,
    factualCoveredQty: 5,
    factualCogs: 300,
    hasAnyFactualCost: true,
    estimatedGrossCoveredRevenue: 900,
    estimatedGrossCoveredQty: 9,
    estimatedGrossCogs: 540,
    estimatedReturnsCoveredAmount: 0,
    estimatedReturnsCogs: 0,
    hasAnyEstimatedCost: true,
    stockValuePurchase: 1000,
  });

  assert.equal(res.factualCostCoveragePct, 50);
  assert.equal(res.factualQtyCoveragePct, 50);
  assert.equal(res.factualReliability, 'partial');
  assert.equal(res.gmroiFactual, null);
  assert.equal(res.estimatedCostCoveragePct, 90);
  assert.equal(res.gmroiEstimated, 0.36);
});

test('3. Live PG causality check: estimated margin never uses purchase prices after sale date', async () => {
  const pubRes = await pool.query<{ id: string; window_start: string; window_end: string; params_snapshot: Record<string, unknown> }>(
    `SELECT id, window_start::text, window_end::text, params_snapshot
     FROM analytics_calc_runs WHERE metric_family = 'abc_xyz' AND is_published = true LIMIT 1`,
  );
  assert.equal(pubRes.rows.length, 1);
  const run = pubRes.rows[0]!;

  // Count sale items in window that have ONLY a future purchase receipt (received_at > sold_at)
  const futureOnlyRes = await pool.query<{
    future_only_cnt: number;
    future_only_product_id: string | null;
    warehouse_id: string | null;
  }>(
    `
      WITH si_w AS (
        SELECT s.warehouse_id, si.product_id, s.sold_at
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        WHERE s.status = 'posted'
          AND si.product_id IS NOT NULL
          AND (s.sold_at AT TIME ZONE 'Europe/Moscow')::date BETWEEN $1::date AND $2::date
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents ed
            WHERE ed.is_active = true
              AND ((ed.exclusion_level = 'document' AND ed.entity_type = 'sale' AND ed.document_id = s.id)
                OR (ed.exclusion_level = 'document_item' AND ed.entity_type = 'sale_item' AND ed.document_item_id = si.id))
          )
      ),
      per_sku AS (
        SELECT
          warehouse_id,
          product_id,
          COUNT(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM purchase_receipt_items pri JOIN purchase_receipts pr ON pr.id = pri.receipt_id
            WHERE pr.status = 'posted' AND pri.product_id = si_w.product_id AND pri.unit_price > 0 AND pr.received_at <= si_w.sold_at
          ))::int AS prior_cnt,
          COUNT(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM purchase_receipt_items pri JOIN purchase_receipts pr ON pr.id = pri.receipt_id
            WHERE pr.status = 'posted' AND pri.product_id = si_w.product_id AND pri.unit_price > 0 AND pr.received_at > si_w.sold_at
          ))::int AS future_cnt
        FROM si_w
        GROUP BY warehouse_id, product_id
      )
      SELECT
        COUNT(*) FILTER (WHERE prior_cnt = 0 AND future_cnt > 0)::int AS future_only_cnt,
        (ARRAY_AGG(product_id::text) FILTER (WHERE prior_cnt = 0 AND future_cnt > 0))[1] AS future_only_product_id,
        (ARRAY_AGG(warehouse_id::text) FILTER (WHERE prior_cnt = 0 AND future_cnt > 0))[1] AS warehouse_id
      FROM per_sku
    `,
    [run.window_start, run.window_end],
  );

  const row = futureOnlyRes.rows[0]!;
  if (row.future_only_cnt > 0 && row.future_only_product_id && row.warehouse_id) {
    const snapRes = await pool.query<{
      estimated_cogs_by_purchase: string | null;
      estimated_margin_pct: string | null;
      estimated_cost_coverage_pct: string;
    }>(
      `SELECT estimated_cogs_by_purchase::text, estimated_margin_pct::text, estimated_cost_coverage_pct::text
       FROM analytics_assortment_snapshots
       WHERE calc_run_id = $1 AND warehouse_id = $2::uuid AND product_id = $3::uuid`,
      [run.id, row.warehouse_id, row.future_only_product_id],
    );
    const snap = snapRes.rows[0]!;
    assert.equal(snap.estimated_cost_coverage_pct, '0.00');
    assert.equal(snap.estimated_cogs_by_purchase, null);
    assert.equal(snap.estimated_margin_pct, null);
  }

  // Also confirm overlapValidation exists and matches causal comparison
  const ov = run.params_snapshot['overlapValidation'] as {
    overlapRowsCount: number;
    factualMarginPct: string;
    estimatedMarginPct: string;
    biasPp: string;
  };
  assert.ok(ov.overlapRowsCount > 1000);
  assert.equal(ov.factualMarginPct, '34.57');
  assert.equal(ov.estimatedMarginPct, '34.25');
  assert.equal(ov.biasPp, '-0.32');
});

test('4. Returns are never double-counted in estimated contour', () => {
  const res = computeDualContourMargin({
    grossRevenue: 10000,
    grossQty: 2,
    factualCoveredRevenue: 0,
    factualCoveredQty: 0,
    factualCogs: 0,
    hasAnyFactualCost: false,
    estimatedGrossCoveredRevenue: 10000,
    estimatedGrossCoveredQty: 2,
    estimatedGrossCogs: 6000,
    estimatedReturnsCoveredAmount: 5000,
    estimatedReturnsCogs: 3000,
    hasAnyEstimatedCost: true,
    stockValuePurchase: null,
  });

  assert.equal(res.estimatedCoveredRevenue, 5000);
  assert.equal(res.estimatedReturnsCogs, 3000);
  assert.equal(res.estimatedCogsNet, 3000);
  assert.equal(res.estimatedGrossProfit, 2000);
  assert.equal(res.estimatedMarginPct, 40);
  assert.equal(res.estimatedMarkupPct, 66.67);
});

test('5. Inventory economics reconciles 100% with Stage 2B.4.3 stock valuation and health buckets', async () => {
  const pubRes = await pool.query<{ id: string }>(
    `SELECT id FROM analytics_calc_runs WHERE metric_family = 'abc_xyz' AND is_published = true LIMIT 1`,
  );
  const runId = pubRes.rows[0]!.id;

  const directRes = await pool.query<{
    total_purch: string;
    total_retail: string;
    dead_val: string;
    slow_val: string;
    excess_val: string;
    missing_cost_cnt: number;
  }>(
    `SELECT
       COALESCE(SUM(stock_value_purchase), 0)::numeric(14,2)::text AS total_purch,
       COALESCE(SUM(stock_value_retail), 0)::numeric(14,2)::text AS total_retail,
       COALESCE(SUM(stock_value_purchase) FILTER (WHERE stock_health = 'dead_stock'), 0)::numeric(14,2)::text AS dead_val,
       COALESCE(SUM(stock_value_purchase) FILTER (WHERE stock_health = 'slow_moving'), 0)::numeric(14,2)::text AS slow_val,
       COALESCE(SUM(stock_value_purchase) FILTER (WHERE stock_health = 'excess'), 0)::numeric(14,2)::text AS excess_val,
       COUNT(*) FILTER (WHERE current_physical_qty > 0 AND stock_sync_status IN ('ok','partial_gap') AND stock_value_purchase IS NULL)::int AS missing_cost_cnt
     FROM analytics_assortment_snapshots
     WHERE calc_run_id = $1 AND is_active_at_snapshot = true`,
    [runId],
  );
  const d = directRes.rows[0]!;

  const econ = await getAnalyticsInventoryEconomics(['analytics.read', 'purchases.read']);
  assert.equal(econ.reusesStage2b43RunId, runId);
  assert.equal(econ.valuationCoverage.isPartialValuation, true);
  assert.equal(econ.valuationCoverage.totalKnownPurchaseValue, d.total_purch);
  assert.equal(econ.valuationCoverage.totalKnownRetailValue, d.total_retail);
  assert.equal(econ.valuationCoverage.missingPurchasePriceCount, d.missing_cost_cnt);
  assert.equal(econ.frozenCapital.deadStockValuePurchase, d.dead_val);
  assert.equal(econ.frozenCapital.slowMovingValuePurchase, d.slow_val);
  assert.equal(econ.frozenCapital.excessValuePurchase, d.excess_val);
  assert.equal(
    econ.frozenCapital.totalDeadAndSlowPurchaseValue,
    (Number(d.dead_val) + Number(d.slow_val)).toFixed(2),
  );
  assert.equal(econ.byStockHealth.length, 7);
  assert.equal(econ.byAbc.length, 4);
});

test('6. RFM Profile A classification: F=0 => NULL, top-down order, no quantiles on F', () => {
  const f0 = classifyRfmCustomer({
    purchasesCount: 0,
    netSpent: 0,
    recencyDays: null,
    daysSinceFirstPurchase: null,
  });
  assert.equal(f0.rfmSegment, null);
  assert.equal(f0.avgCheck, null);
  assert.equal(f0.rScore, null);
  assert.equal(f0.fScore, null);
  assert.equal(f0.mScore, null);

  assert.equal(
    classifyRfmCustomer({ purchasesCount: 5, netSpent: 100000, recencyDays: 800, daysSinceFirstPurchase: 1200 }).rfmSegment,
    'lost',
  );
  assert.equal(
    classifyRfmCustomer({ purchasesCount: 5, netSpent: 100000, recencyDays: 400, daysSinceFirstPurchase: 900 }).rfmSegment,
    'inactive',
  );
  assert.equal(
    classifyRfmCustomer({ purchasesCount: 2, netSpent: 50000, recencyDays: 10, daysSinceFirstPurchase: 45 }).rfmSegment,
    'new',
  );
  assert.equal(
    classifyRfmCustomer({ purchasesCount: 2, netSpent: 26000, recencyDays: 120, daysSinceFirstPurchase: 200 }).rfmSegment,
    'valuable',
  );
  assert.equal(
    classifyRfmCustomer({ purchasesCount: 1, netSpent: 45000, recencyDays: 120, daysSinceFirstPurchase: 120 }).rfmSegment,
    'valuable',
  );
  assert.equal(
    classifyRfmCustomer({ purchasesCount: 2, netSpent: 12000, recencyDays: 120, daysSinceFirstPurchase: 200 }).rfmSegment,
    'loyal',
  );
  assert.equal(
    classifyRfmCustomer({ purchasesCount: 1, netSpent: 5000, recencyDays: 120, daysSinceFirstPurchase: 120 }).rfmSegment,
    'one_time',
  );
  assert.equal(RFM_SEGMENTS.length, 6);
});

test('7 & 8. Live RFM partial_history banner, zero-purchase NULLs, and exact revenue reconciliation', async () => {
  const summary = await getAnalyticsRfmSummary();
  assert.equal(summary.partialHistoryBanner.reliabilityStatus, 'partial_history');
  assert.equal(summary.reconciliation.diffGrossRub, '0.00');

  const identPlusAnon =
    Number(summary.reconciliation.identifiedGrossRevenue) +
    Number(summary.reconciliation.anonymousGrossRevenue);
  assert.equal(identPlusAnon.toFixed(2), summary.reconciliation.totalCleanGrossRevenue);
  assert.equal(
    summary.reconciliation.identifiedChecksCount + summary.reconciliation.anonymousChecksCount,
    summary.reconciliation.totalCleanChecksCount,
  );
  assert.equal(summary.customersOverview.mergedCustomersExcluded, 0);

  // Confirm DB has zero merged customers in customer_metrics and all F=0 rows have NULL segment/avg_check/scores
  const checkRes = await pool.query<{
    merged_in_metrics: number;
    bad_f0: number;
    seg_sum: number;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE c.merged_into_customer_id IS NOT NULL)::int AS merged_in_metrics,
       COUNT(*) FILTER (WHERE cm.purchases_count = 0 AND (cm.rfm_segment IS NOT NULL OR cm.avg_check IS NOT NULL OR cm.r_score IS NOT NULL OR cm.f_score IS NOT NULL OR cm.m_score IS NOT NULL))::int AS bad_f0,
       COUNT(*) FILTER (WHERE cm.rfm_segment IS NOT NULL)::int AS seg_sum
     FROM customer_metrics cm
     JOIN customers c ON c.id = cm.customer_id
     WHERE cm.calc_run_id = $1`,
    [summary.meta.calcRunId],
  );
  const c = checkRes.rows[0]!;
  assert.equal(c.merged_in_metrics, 0);
  assert.equal(c.bad_f0, 0);
  assert.equal(c.seg_sum, summary.customersOverview.activeCustomersWithPurchases);
  assert.equal(
    summary.segments.reduce((s, x) => s + x.customersCount, 0),
    summary.customersOverview.activeCustomersWithPurchases,
  );
  assert.ok(summary.segments.every((s) => s.diagnosticOnly === true));
});

test('9. Strict RBAC masking: analytics.read alone hides cost, COGS, profit, margin, markup, GMROI, overlapValidation, and purchase valuation', async () => {
  const marginMasked = await getAnalyticsMargin(
    analyticsMarginQuerySchema.parse({ page: 1, pageSize: 10, sortBy: 'factualMarginPct' }),
    ['analytics.read'],
  );
  assert.equal(marginMasked.costVisible, false);
  assert.equal(marginMasked.overlapValidation, null);
  assert.equal(marginMasked.totals.factual.cogs, null);
  assert.equal(marginMasked.totals.factual.grossProfit, null);
  assert.equal(marginMasked.totals.factual.marginPct, null);
  assert.equal(marginMasked.totals.factual.markupPct, null);
  assert.equal(marginMasked.totals.estimated.cogs, null);
  assert.equal(marginMasked.totals.estimated.grossProfit, null);
  assert.equal(marginMasked.totals.estimated.marginPct, null);
  assert.equal(marginMasked.totals.estimated.markupPct, null);
  for (const item of marginMasked.items) {
    assert.equal(item.factual.cogs, null);
    assert.equal(item.factual.marginPct, null);
    assert.equal(item.estimated.cogs, null);
    assert.equal(item.estimated.marginPct, null);
    assert.equal(item.gmroiFactual, null);
    assert.equal(item.gmroiEstimated, null);
  }

  const econMasked = await getAnalyticsInventoryEconomics(['analytics.read']);
  assert.equal(econMasked.costVisible, false);
  assert.equal(econMasked.valuationCoverage.totalKnownPurchaseValue, null);
  assert.equal(econMasked.frozenCapital.deadStockValuePurchase, null);
  assert.equal(econMasked.frozenCapital.slowMovingValuePurchase, null);
  assert.equal(econMasked.frozenCapital.excessValuePurchase, null);
  assert.equal(econMasked.frozenCapital.totalDeadAndSlowPurchaseValue, null);
  assert.equal(econMasked.velocityComparison.stockToAnnualSalesRatioPurchase, null);
  assert.equal(econMasked.velocityComparison.weightedGmroiEstimated, null);
  for (const b of econMasked.byStockHealth) {
    assert.equal(b.stockValuePurchase, null);
    assert.equal(b.shareOfKnownPurchaseValuePct, null);
  }
  for (const b of econMasked.byAbc) {
    assert.equal(b.stockValuePurchase, null);
    assert.equal(b.shareOfKnownPurchaseValuePct, null);
  }

  // With purchases.read cost data becomes visible
  const marginVisible = await getAnalyticsMargin(
    analyticsMarginQuerySchema.parse({ page: 1, pageSize: 5 }),
    ['analytics.read', 'purchases.read'],
  );
  assert.equal(marginVisible.costVisible, true);
  assert.ok(marginVisible.overlapValidation !== null);
  assert.ok(marginVisible.totals.factual.marginPct !== null);
  assert.ok(marginVisible.totals.estimated.marginPct !== null);
  assert.equal(marginVisible.totals.estimated.tag, ESTIMATED_MARGIN_TAG);
  assert.equal(marginVisible.totals.factual.isAccountingProfit, false);
  assert.equal(marginVisible.totals.estimated.isAccountingProfit, false);
  assert.equal(analyticsRfmCustomersQuerySchema.parse({}).pageSize, 50);
});

test('10. Reproducibility: latest two completed runs of abc_xyz and customer_metrics have 0 row diff', async () => {
  const abcRuns = await pool.query<{ id: string }>(
    `SELECT id FROM analytics_calc_runs WHERE metric_family = 'abc_xyz' AND status = 'completed' ORDER BY finished_at DESC LIMIT 2`,
  );
  assert.equal(abcRuns.rows.length, 2);
  const abcDiff = await pool.query<{ a_minus_b: number; b_minus_a: number }>(
    `WITH a AS (
       SELECT warehouse_id, product_id, known_cost_qty, qty_cost_coverage_pct, factual_margin_pct, factual_markup_pct, factual_margin_reliability,
         estimated_covered_revenue, estimated_covered_qty, estimated_cogs_by_purchase, estimated_returns_cogs, estimated_gross_profit_by_purchase,
         estimated_cost_coverage_pct, estimated_qty_cost_coverage_pct, estimated_margin_pct, estimated_markup_pct, estimated_margin_tag, estimated_margin_reliability,
         gmroi_factual, gmroi_estimated
       FROM analytics_assortment_snapshots WHERE calc_run_id = $1
     ), b AS (
       SELECT warehouse_id, product_id, known_cost_qty, qty_cost_coverage_pct, factual_margin_pct, factual_markup_pct, factual_margin_reliability,
         estimated_covered_revenue, estimated_covered_qty, estimated_cogs_by_purchase, estimated_returns_cogs, estimated_gross_profit_by_purchase,
         estimated_cost_coverage_pct, estimated_qty_cost_coverage_pct, estimated_margin_pct, estimated_markup_pct, estimated_margin_tag, estimated_margin_reliability,
         gmroi_factual, gmroi_estimated
       FROM analytics_assortment_snapshots WHERE calc_run_id = $2
     )
     SELECT
       (SELECT COUNT(*)::int FROM (SELECT * FROM a EXCEPT SELECT * FROM b) x) AS a_minus_b,
       (SELECT COUNT(*)::int FROM (SELECT * FROM b EXCEPT SELECT * FROM a) y) AS b_minus_a`,
    [abcRuns.rows[0]!.id, abcRuns.rows[1]!.id],
  );
  assert.equal(abcDiff.rows[0]!.a_minus_b, 0);
  assert.equal(abcDiff.rows[0]!.b_minus_a, 0);

  const rfmRuns = await pool.query<{ id: string }>(
    `SELECT id FROM analytics_calc_runs WHERE metric_family = 'customer_metrics' AND status = 'completed' ORDER BY finished_at DESC LIMIT 2`,
  );
  assert.equal(rfmRuns.rows.length, 2);
  const rfmDiff = await pool.query<{ a_minus_b: number; b_minus_a: number }>(
    `WITH a AS (
       SELECT customer_id, recency_days, purchases_count, gross_spent, returns_count, returns_amount, net_spent, avg_check, r_score, f_score, m_score, rfm_segment
       FROM customer_metrics WHERE calc_run_id = $1
     ), b AS (
       SELECT customer_id, recency_days, purchases_count, gross_spent, returns_count, returns_amount, net_spent, avg_check, r_score, f_score, m_score, rfm_segment
       FROM customer_metrics WHERE calc_run_id = $2
     )
     SELECT
       (SELECT COUNT(*)::int FROM (SELECT * FROM a EXCEPT SELECT * FROM b) x) AS a_minus_b,
       (SELECT COUNT(*)::int FROM (SELECT * FROM b EXCEPT SELECT * FROM a) y) AS b_minus_a`,
    [rfmRuns.rows[0]!.id, rfmRuns.rows[1]!.id],
  );
  assert.equal(rfmDiff.rows[0]!.a_minus_b, 0);
  assert.equal(rfmDiff.rows[0]!.b_minus_a, 0);
});
