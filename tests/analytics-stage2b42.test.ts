import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BASKET_COMPATIBILITY_DISCLAIMER,
  BASKET_RELATION_NATURE,
  analyticsAssortmentQuerySchema,
  analyticsBasketPairsQuerySchema,
  analyticsSalesSummaryQuerySchema,
  analyticsSalesTimeseriesQuerySchema,
  analyticsStage2b42RecalculateBodySchema,
  updateStrategicRoleBodySchema,
} from '../shared/analytics-stage2b42.ts';
import { pool } from '../backend/src/infrastructure/database/pool.ts';
import {
  getAnalyticsAssortment,
  getAnalyticsBasketPairs,
  getAnalyticsBasketSummary,
  getAnalyticsSalesSummary,
  getAnalyticsSalesTimeseries,
  getProductStrategicRoleHistory,
  updateProductStrategicRole,
} from '../backend/src/services/analytics-stage2b42.service.ts';
import { resolveCanonicalFullMonthsWindow } from '../backend/src/repositories/analytics-stage2b42.repository.ts';

describe('Stage 2B.4.2 — Validation Schemas & Window Helper', () => {
  it('validates sales, assortment, basket, and strategic_role schemas strictly', () => {
    assert.throws(() =>
      analyticsSalesSummaryQuerySchema.parse({ from: '2026-06-01', to: '2026-05-01' }),
    );
    assert.equal(analyticsSalesTimeseriesQuerySchema.parse({}).bucket, 'month');
    assert.throws(() => analyticsAssortmentQuerySchema.parse({ pageSize: 250 }));
    assert.equal(analyticsBasketPairsQuerySchema.parse({ preset: 'jager' }).preset, 'jager');
    assert.throws(() => analyticsStage2b42RecalculateBodySchema.parse({ unknown: 1 }));
    assert.throws(() =>
      updateStrategicRoleBodySchema.parse({
        newRole: 'invalid_role',
        reasonCode: 'expert_decision',
      }),
    );
    assert.throws(() =>
      updateStrategicRoleBodySchema.parse({
        newRole: 'core',
        reasonCode: 'ok',
        extraField: true,
      }),
    );
  });

  it('computes canonical 12 full calendar months strictly preceding partial current month', () => {
    const win = resolveCanonicalFullMonthsWindow('2026-12-17', 12);
    assert.equal(win.windowStart, '2025-12-01');
    assert.equal(win.windowEnd, '2026-11-30');
    assert.equal(win.months.length, 12);
    assert.equal(win.months[0]!.key, '2025-12');
    assert.equal(win.months[11]!.key, '2026-11');
    const totalDays = win.months.reduce((s, m) => s + m.days, 0);
    assert.equal(totalDays, 365);
  });
});

describe('Stage 2B.4.2 — Sales APIs & Variant A Reconciliation', () => {
  it('reconciles sales summary totals exactly against primary posted revenue minus returns', async () => {
    const summary = await getAnalyticsSalesSummary(
      analyticsSalesSummaryQuerySchema.parse({ comparePrevious: 'true' }),
    );
    assert.equal(summary.totals.grossRevenue, '303152310.52');
    assert.equal(summary.totals.returnsAmount, '7834842.47');
    assert.equal(summary.totals.netRevenue, '295317468.05');

    // Variant A: eligible + excluded == total net revenue (0.00 diff).
    const eligible = Number(summary.totals.assortmentEligibleNetRevenue);
    const excluded = Number(summary.totals.excludedAssortmentNetRevenue);
    const total = Number(summary.totals.netRevenue);
    assert.ok(excluded > 0, 'Expected Repair service revenue in excludedAssortmentNetRevenue');
    assert.equal((eligible + excluded).toFixed(2), total.toFixed(2));
    assert.ok(summary.previousPeriod !== null);
  });

  it('aggregates sales timeseries consistently across yearly and monthly buckets', async () => {
    const yearly = await getAnalyticsSalesTimeseries(
      analyticsSalesTimeseriesQuerySchema.parse({ bucket: 'year' }),
    );
    assert.ok(yearly.points.length >= 7);
    const sumYearlyNet = yearly.points.reduce((s, p) => s + Number(p.netRevenue), 0);
    assert.equal(sumYearlyNet.toFixed(2), '295317468.05');

    const monthly = await getAnalyticsSalesTimeseries(
      analyticsSalesTimeseriesQuerySchema.parse({
        from: '2025-12-01',
        to: '2026-11-30',
        bucket: 'month',
      }),
    );
    assert.equal(monthly.points.length, 12);
  });
});

describe('Stage 2B.4.2 — Assortment Snapshots (ABC/XYZ/Syntetos-Boylan/Variant A)', () => {
  it('satisfies all ABC, XYZ, Syntetos-Boylan, profit-coverage, and Variant A invariants', async () => {
    const res = await getAnalyticsAssortment(
      analyticsAssortmentQuerySchema.parse({ page: 1, pageSize: 20 }),
    );
    assert.equal(res.meta.windowStart, '2025-12-01');
    assert.equal(res.meta.windowEnd, '2026-11-30');
    assert.equal(res.summary.excludedProductsCount, 1);
    assert.ok(res.summary.abcCounts.A > 0 && res.summary.abcCounts.B > 0 && res.summary.abcCounts.C > 0);
    assert.ok(res.summary.xyzCounts.X > 0 && res.summary.xyzCounts.Y > 0 && res.summary.xyzCounts.Z > 0);

    const checkRes = await pool.query<{
      bad_zero_sales_xyz: number;
      bad_sb_ge2: number;
      bad_adi_lt_1: number;
      bad_profit_low_cov: number;
      bad_excl_classified: number;
      repair_excluded: number;
      pcp_acc_kept: number;
    }>(
      `
        SELECT
          COUNT(*) FILTER (WHERE xyz_reason = 'zero_sales_with_stock' AND xyz_class IS NOT NULL)::int AS bad_zero_sales_xyz,
          COUNT(*) FILTER (WHERE active_months_count >= 2 AND demand_pattern NOT IN ('smooth','erratic','intermittent','lumpy'))::int AS bad_sb_ge2,
          COUNT(*) FILTER (WHERE adi IS NOT NULL AND adi < 1.0)::int AS bad_adi_lt_1,
          COUNT(*) FILTER (WHERE cost_coverage_pct < 80 AND abc_profit_class IS NOT NULL)::int AS bad_profit_low_cov,
          COUNT(*) FILTER (WHERE is_excluded_from_assortment_analytics = true AND (abc_revenue_class IS NOT NULL OR xyz_class IS NOT NULL))::int AS bad_excl_classified,
          COUNT(*) FILTER (WHERE product_id = '422c0fbe-253a-48cc-904a-5b7c55553ebd' AND is_excluded_from_assortment_analytics = true)::int AS repair_excluded,
          COUNT(*) FILTER (
            WHERE is_excluded_from_assortment_analytics = false
              AND is_active_at_snapshot = true
              AND product_id IN (SELECT id FROM products WHERE category_id = 'f1ec78d7-e67b-4907-8a2f-3ce6dbd1553e')
          )::int AS pcp_acc_kept
        FROM analytics_assortment_snapshots
        WHERE calc_run_id = $1
      `,
      [res.meta.calcRunId],
    );
    const c = checkRes.rows[0]!;
    assert.equal(c.bad_zero_sales_xyz, 0);
    assert.equal(c.bad_sb_ge2, 0);
    assert.equal(c.bad_adi_lt_1, 0);
    assert.equal(c.bad_profit_low_cov, 0);
    assert.equal(c.bad_excl_classified, 0);
    assert.equal(c.repair_excluded, 1);
    assert.equal(c.pcp_acc_kept, 67);
  });
});

describe('Stage 2B.4.2 — Basket Analysis (stat_bought_together) & OOS Companions', () => {
  it('enforces stat_bought_together tagging, excludes Repair/#7274, and preserves NULL unknown stock', async () => {
    const summary = await getAnalyticsBasketSummary();
    assert.equal(summary.relationNature, BASKET_RELATION_NATURE);
    assert.equal(summary.compatibilityDisclaimer, BASKET_COMPATIBILITY_DISCLAIMER);
    assert.equal(summary.stats.totalCleanChecks, 25646);
    assert.equal(summary.stats.totalMultiItemChecks, 10520);
    assert.equal(summary.stats.directedPairsCount, 11754);
    assert.ok(summary.stats.oosCompanionsPairsCount > 0);
    assert.ok(summary.stats.unknownStockCompanionsPairsCount > 0);
    assert.ok(summary.stats.jagerDirectedPairsCount > 0);

    // Verify mathematical formulas on top pair
    const topRes = await getAnalyticsBasketPairs(
      analyticsBasketPairsQuerySchema.parse({ sortBy: 'coPurchaseChecksCount', pageSize: 5 }),
    );
    assert.equal(topRes.items.length, 5);
    const top = topRes.items[0]!;
    assert.equal(top.relationNature, 'stat_bought_together');
    const expSupport = top.coPurchaseChecksCount / top.totalBasketChecksCount;
    const expConf = top.coPurchaseChecksCount / top.anchorChecksCount;
    const expLift =
      (top.coPurchaseChecksCount * top.totalBasketChecksCount) /
      (top.anchorChecksCount * top.companionChecksCount);
    assert.ok(Math.abs(Number(top.support) - expSupport) < 1e-4);
    assert.ok(Math.abs(Number(top.confidence) - expConf) < 1e-4);
    assert.ok(Math.abs(Number(top.lift) - expLift) < 1e-2);

    // Verify Jaeger preset + unknown stock stays NULL
    const jagerOos = await getAnalyticsBasketPairs(
      analyticsBasketPairsQuerySchema.parse({ preset: 'jager', companionOos: 'true', pageSize: 5 }),
    );
    assert.ok(jagerOos.items.length > 0);
    for (const item of jagerOos.items) {
      assert.equal(item.companionInStockNow, false);
      assert.equal(item.relationNature, 'stat_bought_together');
    }

    const unknownStock = await getAnalyticsBasketPairs(
      analyticsBasketPairsQuerySchema.parse({ companionOos: 'unknown', pageSize: 3 }),
    );
    assert.ok(unknownStock.items.length > 0);
    for (const item of unknownStock.items) {
      assert.equal(item.companionInStockNow, null);
      assert.equal(item.companionCurrentQty, null);
    }
  });
});

describe('Stage 2B.4.2 — Manual strategic_role Workflow & Audit History', () => {
  it('updates strategic_role, records history + audit log, and restores original state cleanly', async () => {
    const ownerRes = await pool.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.code = 'owner' LIMIT 1`,
    );
    const ownerId = ownerRes.rows[0]!.id;

    const prodRes = await pool.query<{ id: string; strategic_role: string }>(
      `SELECT id, strategic_role FROM products WHERE is_active = true AND is_deleted_externally = false AND strategic_role = 'standard' ORDER BY created_at ASC LIMIT 1`,
    );
    const targetProductId = prodRes.rows[0]!.id;
    const origRole = prodRes.rows[0]!.strategic_role as 'standard';
    let historyEntryId: string | null = null;

    try {
      const updated = await updateProductStrategicRole({
        productId: targetProductId,
        body: {
          newRole: 'strategic',
          changeSource: 'algorithm_suggestion_accepted',
          suggestedRole: 'strategic',
          reasonCode: 'stage2b42_test_check',
          comment: 'Synthetic roundtrip test — will be reverted',
        },
        actorUserId: ownerId,
        requestId: 'test-stage2b42-role',
      });
      historyEntryId = updated.historyEntry.id;
      assert.equal(updated.oldRole, origRole);
      assert.equal(updated.newRole, 'strategic');
      assert.equal(updated.isProtectedRole, true);

      const history = await getProductStrategicRoleHistory(targetProductId);
      assert.ok(history.items.some((h) => h.id === historyEntryId));

      const auditRes = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM audit_logs WHERE request_id = 'test-stage2b42-role' AND action = 'product.strategic_role_updated'`,
      );
      assert.equal(auditRes.rows[0]!.cnt, 1);
    } finally {
      // Restore original product strategic_role & published snapshot row, remove synthetic history/audit rows.
      await pool.query(`UPDATE products SET strategic_role = $2 WHERE id = $1`, [
        targetProductId,
        origRole,
      ]);
      await pool.query(
        `UPDATE analytics_assortment_snapshots SET strategic_role = $2, is_protected_role = false WHERE product_id = $1`,
        [targetProductId, origRole],
      );
      if (historyEntryId) {
        await pool.query(`DELETE FROM product_strategic_role_history WHERE id = $1`, [
          historyEntryId,
        ]);
      }
      await pool.query(`DELETE FROM audit_logs WHERE request_id = 'test-stage2b42-role'`);
    }
  });
});

// Ensure pool closes cleanly when node:test finishes.
process.once('beforeExit', () => {
  if (!pool.ended) {
    void pool.end();
  }
});
