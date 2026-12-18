import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  analyticsRecalculateBodySchema,
  createAnalyticsExclusionBodySchema,
  revokeAnalyticsExclusionBodySchema,
} from '../shared/analytics.ts';
import { pool } from '../backend/src/infrastructure/database/pool.ts';
import {
  createQueuedDailyCalcRunAndJob,
  getLatestPublishedCalcRun,
  markCalcRunFailed,
  markCalcRunRunning,
  rebuildDailyMetricsForRun,
} from '../backend/src/repositories/analytics.repository.ts';

describe('Stage 2B.4.1 Analytics Foundation — Validation & Schemas', () => {
  it('validates recalculate body strictly and rejects reversed date range', () => {
    const ok = analyticsRecalculateBodySchema.parse({
      windowStart: '2026-01-01',
      windowEnd: '2026-01-31',
      reason: 'manual_check',
    });
    assert.equal(ok.windowStart, '2026-01-01');

    assert.throws(() =>
      analyticsRecalculateBodySchema.parse({
        windowStart: '2026-02-01',
        windowEnd: '2026-01-31',
      }),
    );

    assert.throws(() =>
      analyticsRecalculateBodySchema.parse({
        windowStart: '2026-02-30',
      }),
    );

    assert.throws(() =>
      analyticsRecalculateBodySchema.parse({
        unknownField: true,
      }),
    );
  });

  it('enforces exclusion level, entityType, and target key consistency', () => {
    const smId = '23f460cf-96be-41b3-bf50-cc7bb5204065';
    const docId = '15a93b1f-4034-4561-8fd6-1d50f379e48b';

    assert.doesNotThrow(() =>
      createAnalyticsExclusionBodySchema.parse({
        exclusionLevel: 'stock_movement',
        entityType: 'stock_movement',
        stockMovementId: smId,
        exclusionScope: 'stock_and_analytics',
        reason: 'anomaly',
      }),
    );

    assert.doesNotThrow(() =>
      createAnalyticsExclusionBodySchema.parse({
        exclusionLevel: 'document',
        entityType: 'sale',
        documentId: docId,
        exclusionScope: 'analytics_only',
        reason: 'test_order',
      }),
    );

    // Mismatched entityType for stock_movement level
    assert.throws(() =>
      createAnalyticsExclusionBodySchema.parse({
        exclusionLevel: 'stock_movement',
        entityType: 'sale',
        stockMovementId: smId,
        exclusionScope: 'stock_and_analytics',
        reason: 'bad_combo',
      }),
    );

    // Missing documentId for document level
    assert.throws(() =>
      createAnalyticsExclusionBodySchema.parse({
        exclusionLevel: 'document',
        entityType: 'sale',
        exclusionScope: 'analytics_only',
        reason: 'missing_id',
      }),
    );

    assert.doesNotThrow(() =>
      revokeAnalyticsExclusionBodySchema.parse({ revokeNote: 'restored_by_owner' }),
    );
  });
});

describe('Stage 2B.4.1 Analytics Foundation — Timezone, Data Quality & Exclusions', () => {
  it('applies Europe/Samara (UTC+4) midnight boundary correctly', async () => {
    const res = await pool.query<{ day_before: string; day_after: string }>(`
      SELECT
        ('2026-06-15T19:59:59Z'::timestamptz AT TIME ZONE 'Europe/Samara')::date::text AS day_before,
        ('2026-06-15T20:00:00Z'::timestamptz AT TIME ZONE 'Europe/Samara')::date::text AS day_after
    `);
    assert.equal(res.rows[0]?.day_before, '2026-06-15');
    assert.equal(res.rows[0]?.day_after, '2026-06-16');
  });

  it('keeps starter exclusions active while preserving raw & primary records', async () => {
    const exclRes = await pool.query<{
      exclusion_level: string;
      entity_type: string;
      stock_movement_id: string | null;
      document_id: string | null;
      exclusion_scope: string;
      reason: string;
      is_active: boolean;
    }>(`
      SELECT exclusion_level, entity_type, stock_movement_id, document_id, exclusion_scope, reason, is_active
      FROM analytics_excluded_documents
      WHERE is_active = true
      ORDER BY reason, exclusion_level
    `);

    const smIds = new Set(exclRes.rows.map((r) => r.stock_movement_id).filter(Boolean));
    assert.ok(smIds.has('23f460cf-96be-41b3-bf50-cc7bb5204065'));
    assert.ok(smIds.has('767ad304-45e8-4301-a4d8-22c3d5b03573'));

    const anomalyRows = exclRes.rows.filter((r) => r.reason === 'historical_anomaly_2019_07_23');
    assert.equal(anomalyRows.length, 2);
    assert.ok(anomalyRows.every((r) => r.exclusion_scope === 'stock_and_analytics'));

    const order7274 = exclRes.rows.find(
      (r) => r.document_id === '15a93b1f-4034-4561-8fd6-1d50f379e48b',
    );
    assert.ok(order7274);
    assert.equal(order7274.exclusion_scope, 'analytics_only');
    assert.equal(order7274.reason, 'test_order_woocommerce');

    // Primary sale #7274, its item, stock movement, and raw record must still exist untouched.
    const primaryRes = await pool.query<{
      sales_cnt: number;
      items_cnt: number;
      sm_cnt: number;
      raw_cnt: number;
    }>(`
      SELECT
        (SELECT COUNT(*)::int FROM sales WHERE id = '15a93b1f-4034-4561-8fd6-1d50f379e48b') AS sales_cnt,
        (SELECT COUNT(*)::int FROM sale_items WHERE sale_id = '15a93b1f-4034-4561-8fd6-1d50f379e48b') AS items_cnt,
        (SELECT COUNT(*)::int FROM stock_movements WHERE document_id = '15a93b1f-4034-4561-8fd6-1d50f379e48b') AS sm_cnt,
        (SELECT COUNT(*)::int FROM cloudshop_raw_records WHERE external_id = '5ddffe5b0bd70c1ce45322d8') AS raw_cnt
    `);
    assert.equal(primaryRes.rows[0]?.sales_cnt, 1);
    assert.equal(primaryRes.rows[0]?.items_cnt, 1);
    assert.equal(primaryRes.rows[0]?.sm_cnt, 1);
    assert.ok((primaryRes.rows[0]?.raw_cnt ?? 0) >= 1);
  });

  it('deduplicates active queued rebuild jobs by dedup_key', async () => {
    const testWindowStart = '2026-12-01';
    const testWindowEnd = '2026-12-02';
    const first = await createQueuedDailyCalcRunAndJob({
      windowStart: testWindowStart,
      windowEnd: testWindowEnd,
      requestedByUserId: null,
      reason: 'test_dedup_1',
    });
    try {
      const second = await createQueuedDailyCalcRunAndJob({
        windowStart: testWindowStart,
        windowEnd: testWindowEnd,
        requestedByUserId: null,
        reason: 'test_dedup_2',
      });
      assert.equal(first.deduplicated, false);
      assert.equal(second.deduplicated, true);
      assert.equal(second.jobId, first.jobId);
      assert.equal(second.run.id, first.run.id);
    } finally {
      await pool.query(`DELETE FROM analytics_calc_runs WHERE id = $1`, [first.run.id]);
      await pool.query(`DELETE FROM background_jobs WHERE id = $1`, [first.jobId]);
    }
  });

  it('preserves previous published run when a newer run fails, and blocks stale older run from overwriting newer published run', async () => {
    const publishedBefore = await getLatestPublishedCalcRun('daily_sales');
    assert.ok(publishedBefore, 'Expected a published daily_sales run to exist before concurrency tests');

    // 1. Failing run must leave publishedBefore completely untouched.
    const failing = await createQueuedDailyCalcRunAndJob({
      windowStart: '2026-12-10',
      windowEnd: '2026-12-10',
      requestedByUserId: null,
      reason: 'test_fail_isolation',
    });
    const prevRunAfterFail = await (async () => {
      try {
        await markCalcRunRunning(failing.run.id);
        await markCalcRunFailed(failing.run.id, 'synthetic test failure');
        return await getLatestPublishedCalcRun('daily_sales');
      } finally {
        await pool.query(`DELETE FROM analytics_calc_runs WHERE id = $1`, [failing.run.id]);
        await pool.query(`DELETE FROM background_jobs WHERE id = $1`, [failing.jobId]);
      }
    })();
    assert.equal(prevRunAfterFail?.id, publishedBefore.id);
    assert.equal(prevRunAfterFail?.isPublished, true);

    // 2. Older request_seq run completing after a newer published run must NOT overwrite it.
    const olderRunRes = await pool.query<{ id: string }>(
      `
        INSERT INTO analytics_calc_runs (
          metric_family,
          formula_version,
          period_start,
          period_end,
          window_start,
          window_end,
          store_timezone,
          source_tables,
          reliability_status,
          status,
          is_published,
          request_seq
        )
        VALUES (
          'daily_sales',
          'stage2b41_v1',
          '2026-12-10T00:00:00Z',
          '2026-12-10T23:59:59Z',
          '2026-12-10'::date,
          '2026-12-10'::date,
          'Europe/Samara',
          '["sales"]'::jsonb,
          'partial_history',
          'running',
          false,
          $1
        )
        RETURNING id
      `,
      [Math.max(1, publishedBefore.requestSeq - 1)],
    );
    const olderRunId = olderRunRes.rows[0]!.id;
    try {
      const olderResult = await rebuildDailyMetricsForRun({
        calcRunId: olderRunId,
        windowStart: '2026-12-10',
        windowEnd: '2026-12-10',
      });
      assert.equal(olderResult.published, false);
      assert.equal(olderResult.superseded, true);
      assert.match(olderResult.run.limitationsNote ?? '', /superseded_before_publish/);

      const publishedAfter = await getLatestPublishedCalcRun('daily_sales');
      assert.equal(publishedAfter?.id, publishedBefore.id);
      assert.equal(publishedAfter?.isPublished, true);
    } finally {
      await pool.query(`DELETE FROM analytics_daily_product_metrics WHERE calc_run_id = $1`, [
        olderRunId,
      ]);
      await pool.query(`DELETE FROM analytics_daily_sales_metrics WHERE calc_run_id = $1`, [
        olderRunId,
      ]);
      await pool.query(`DELETE FROM analytics_calc_runs WHERE id = $1`, [olderRunId]);
    }
  });

  it('satisfies full-history revenue invariant (0.00 RUB diff), Variant A retention, NULL unit_cost discipline, and unknown/gap stock stops', async () => {
    const published = await getLatestPublishedCalcRun('daily_sales');
    assert.ok(published, 'Expected a published daily_sales run');
    assert.equal(published.status, 'completed');
    assert.equal(published.isPublished, true);

    const invRes = await pool.query<{
      primary_gross: string;
      primary_returns: string;
      primary_net: string;
      prod_gross: string;
      prod_returns: string;
      prod_net: string;
      sales_gross: string;
      sales_returns: string;
      sales_net: string;
      null_cost_nonzero_cogs: number;
      unknown_bal_confirmed: number;
      unconfirmed_with_stock_or_oos: number;
      repair_rows: number;
      repair_unflagged_rows: number;
      repair_revenue: string;
      order_7274_excluded_count: number;
      product_7274_date_check: string;
    }>(
      `
        SELECT
          (
            SELECT ROUND(SUM(si.line_total), 2)::text
            FROM sale_items si
            JOIN sales s ON s.id = si.sale_id
            WHERE s.status = 'posted'
              AND s.id <> '15a93b1f-4034-4561-8fd6-1d50f379e48b'
          ) AS primary_gross,
          (
            SELECT ROUND(SUM(ri.line_total), 2)::text
            FROM return_items ri
            JOIN returns r ON r.id = ri.return_id
            WHERE r.status = 'posted' AND r.return_type = 'customer_return'
          ) AS primary_returns,
          (
            SELECT ROUND(
              (SELECT SUM(si.line_total) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.status = 'posted' AND s.id <> '15a93b1f-4034-4561-8fd6-1d50f379e48b')
              - (SELECT SUM(ri.line_total) FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE r.status = 'posted' AND r.return_type = 'customer_return'),
              2
            )::text
          ) AS primary_net,
          (SELECT ROUND(SUM(revenue), 2)::text FROM analytics_daily_product_metrics WHERE calc_run_id = $1) AS prod_gross,
          (SELECT ROUND(SUM(returns_amount), 2)::text FROM analytics_daily_product_metrics WHERE calc_run_id = $1) AS prod_returns,
          (SELECT ROUND(SUM(net_revenue), 2)::text FROM analytics_daily_product_metrics WHERE calc_run_id = $1) AS prod_net,
          (SELECT ROUND(SUM(gross_revenue), 2)::text FROM analytics_daily_sales_metrics WHERE calc_run_id = $1) AS sales_gross,
          (SELECT ROUND(SUM(returns_amount), 2)::text FROM analytics_daily_sales_metrics WHERE calc_run_id = $1) AS sales_returns,
          (SELECT ROUND(SUM(net_revenue), 2)::text FROM analytics_daily_sales_metrics WHERE calc_run_id = $1) AS sales_net,
          (
            SELECT COUNT(*)::int
            FROM analytics_daily_product_metrics
            WHERE calc_run_id = $1
              AND missing_cost_rows_count > 0
              AND known_cost_revenue = 0
              AND (cogs IS NOT NULL OR gross_profit IS NOT NULL)
          ) AS null_cost_nonzero_cogs,
          (
            SELECT COUNT(*)::int
            FROM analytics_daily_product_metrics m
            LEFT JOIN inventory_balances ib
              ON ib.warehouse_id = m.warehouse_id AND ib.product_id = m.product_id
            WHERE m.calc_run_id = $1
              AND m.stock_confirmed = true
              AND (ib.id IS NULL OR ib.external_sync_status = 'unknown' OR ib.physical_qty IS NULL)
          ) AS unknown_bal_confirmed,
          (
            SELECT COUNT(*)::int
            FROM analytics_daily_product_metrics
            WHERE calc_run_id = $1
              AND stock_confirmed = false
              AND (end_of_day_stock IS NOT NULL OR is_oos_day IS NOT NULL)
          ) AS unconfirmed_with_stock_or_oos,
          (
            SELECT COUNT(*)::int
            FROM analytics_daily_product_metrics
            WHERE calc_run_id = $1
              AND product_id = '422c0fbe-253a-48cc-904a-5b7c55553ebd'
          ) AS repair_rows,
          (
            SELECT COUNT(*)::int
            FROM analytics_daily_product_metrics
            WHERE calc_run_id = $1
              AND product_id = '422c0fbe-253a-48cc-904a-5b7c55553ebd'
              AND is_excluded_from_assortment_analytics = false
          ) AS repair_unflagged_rows,
          (
            SELECT ROUND(COALESCE(SUM(revenue), 0), 2)::text
            FROM analytics_daily_product_metrics
            WHERE calc_run_id = $1
              AND product_id = '422c0fbe-253a-48cc-904a-5b7c55553ebd'
          ) AS repair_revenue,
          (
            SELECT COALESCE(SUM(excluded_documents_count), 0)::int
            FROM analytics_daily_sales_metrics
            WHERE calc_run_id = $1
          ) AS order_7274_excluded_count,
          (
            SELECT COALESCE(SUM(revenue), 0)::text
            FROM analytics_daily_product_metrics
            WHERE calc_run_id = $1
              AND product_id = 'ea131c56-57c0-4882-81ba-105aecb7339c'
              AND metric_date = '2019-11-28'::date
          ) AS product_7274_date_check
      `,
      [published.id],
    );

    const row = invRes.rows[0]!;
    // Exact 0.00 RUB revenue reconciliation across both marts
    assert.equal(row.prod_gross, row.primary_gross);
    assert.equal(row.prod_returns, row.primary_returns);
    assert.equal(row.prod_net, row.primary_net);
    assert.equal(row.sales_gross, row.primary_gross);
    assert.equal(row.sales_returns, row.primary_returns);
    assert.equal(row.sales_net, row.primary_net);

    // Cost discipline: missing unit_cost never produces fake 0 COGS or gross_profit
    assert.equal(row.null_cost_nonzero_cogs, 0);

    // Stock discipline: unknown/missing balances never confirmed, unconfirmed never has EOD/OOS
    assert.equal(row.unknown_bal_confirmed, 0);
    assert.equal(row.unconfirmed_with_stock_or_oos, 0);

    // Variant A: "Ремонт" retained in daily mart & flagged for assortment exclusion
    assert.ok(row.repair_rows > 0);
    assert.equal(row.repair_unflagged_rows, 0);
    assert.ok(Number(row.repair_revenue) > 0);

    // #7274 explicitly counted in excluded_documents_count
    assert.equal(row.order_7274_excluded_count, 1);
  });

  it('supports soft revoke constraint consistency without hard delete', async () => {
    const tempId = crypto.randomUUID();
    const saleRes = await pool.query<{ id: string }>(
      `
        SELECT id FROM sales
        WHERE id <> '15a93b1f-4034-4561-8fd6-1d50f379e48b'
        ORDER BY sold_at ASC
        LIMIT 1
      `,
    );
    const sampleSaleId = saleRes.rows[0]!.id;
    const ownerRes = await pool.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`);
    const actorUserId = ownerRes.rows[0]!.id;

    try {
      await pool.query(
        `
          INSERT INTO analytics_excluded_documents (
            id, exclusion_level, document_id, entity_type, exclusion_scope, reason, is_active, excluded_by_user_id
          )
          VALUES ($1, 'document', $2, 'sale', 'analytics_only', 'test_soft_revoke', true, $3)
        `,
        [tempId, sampleSaleId, actorUserId],
      );

      // Soft revoke
      const rev = await pool.query<{ is_active: boolean; revoked_at: Date | null }>(
        `
          UPDATE analytics_excluded_documents
          SET is_active = false, revoked_at = now(), revoked_by_user_id = $2, revoke_note = 'unit_test'
          WHERE id = $1
          RETURNING is_active, revoked_at
        `,
        [tempId, actorUserId],
      );
      assert.equal(rev.rows[0]?.is_active, false);
      assert.ok(rev.rows[0]?.revoked_at);

      // Inconsistent revoke state must be rejected by DB CHECK constraint
      await assert.rejects(() =>
        pool.query(`UPDATE analytics_excluded_documents SET is_active = true WHERE id = $1`, [
          tempId,
        ]),
      );
    } finally {
      await pool.query(`DELETE FROM analytics_excluded_documents WHERE id = $1`, [tempId]);
    }
  });
});
