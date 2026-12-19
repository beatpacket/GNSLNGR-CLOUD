import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DEFAULT_ROLE_PERMISSIONS, NAV_SECTIONS } from '../shared/rbac.ts';
import { pool } from '../backend/src/infrastructure/database/pool.ts';
import { AppError } from '../backend/src/services/auth.service.ts';
import {
  getAnalyticsMethodologyStatus,
  getAnalyticsProductBreakdown,
  getAnalyticsReconciliation,
} from '../backend/src/services/analytics-stage2b47.service.ts';
import { getDocumentsList } from '../backend/src/services/documents.service.ts';
import { getInventoryBalancesList } from '../backend/src/services/inventory.service.ts';
import {
  canAccessRoutePath,
  formatReliabilityLabel,
  reliabilityTone,
} from '../frontend/src/pages/analytics/analyticsFormatters.ts';

after(async () => {
  await pool.end();
});

test('1. RBAC & NAV_SECTIONS expose /analytics for Stage 2B.4 with analytics.read guard', () => {
  const section = NAV_SECTIONS.find((s) => s.id === 'analytics');
  assert.ok(section, 'NAV_SECTIONS must include analytics');
  assert.equal(section.path, '/analytics');
  assert.equal(section.permission, 'analytics.read');
  assert.equal(section.stageLabel, 'Этап 2B.4');

  assert.ok(DEFAULT_ROLE_PERMISSIONS.owner.includes('analytics.read'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.admin.includes('analytics.read'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.manager.includes('analytics.read'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.finance.includes('analytics.read'));
  assert.equal(DEFAULT_ROLE_PERMISSIONS.seller.includes('analytics.read'), false);
});

test('2. GET /api/analytics/reconciliation returns all 6 live CloudShop <-> ERP checks and respects audit toggle', async () => {
  const normal = await getAnalyticsReconciliation(false);
  const audit = await getAnalyticsReconciliation(true);

  assert.equal(normal.auditIncludeExcluded, false);
  assert.equal(audit.auditIncludeExcluded, true);
  assert.ok(normal.activeExclusionsCount >= 1);
  assert.ok(normal.dailyRunId);
  assert.ok(normal.rfmRunId);

  assert.equal(normal.checks.length, 6);
  const ids = normal.checks.map((c) => c.id);
  assert.deepEqual(ids, [
    'doc_coverage',
    'sales_header_vs_lines',
    'daily_metrics_vs_primary',
    'inventory_physical_vs_ledger',
    'customers_identified_vs_total',
    'anomaly_2019_07_23',
  ]);

  for (const chk of normal.checks) {
    assert.ok(chk.expectedValue.length > 0, `Check ${chk.id} must include expectedValue`);
    assert.ok(chk.actualValue.length > 0, `Check ${chk.id} must include actualValue`);
    assert.ok(chk.delta.length > 0, `Check ${chk.id} must include delta`);
    assert.ok(chk.lastCheckedAt, `Check ${chk.id} must include lastCheckedAt`);
  }

  const headerLinesCheck = normal.checks.find((c) => c.id === 'sales_header_vs_lines')!;
  const docs7274Metric = headerLinesCheck.metrics.find((m) => m.label.includes('#7274'))!;
  assert.ok(docs7274Metric.value.includes('765'), `Expected #7274 delta in metric: ${docs7274Metric.value}`);
  assert.ok(docs7274Metric.value.includes('0,08'), `Expected #20095 delta in metric: ${docs7274Metric.value}`);

  const dailyCheck = normal.checks.find((c) => c.id === 'daily_metrics_vs_primary')!;
  assert.equal(dailyCheck.status, 'ok');

  const anomalyNormal = normal.checks.find((c) => c.id === 'anomaly_2019_07_23')!;
  const anomalyAudit = audit.checks.find((c) => c.id === 'anomaly_2019_07_23')!;
  assert.equal(anomalyNormal.status, 'ok');
  assert.equal(anomalyAudit.status, 'warn');

  // Verify all 8 mandatory analytical invariants (§13.2)
  assert.equal(normal.invariants.length, 8);
  assert.deepEqual(
    normal.invariants.map((i) => i.id),
    [
      'inv_revenue_exact',
      'inv_timezone_samara',
      'inv_no_null_to_zero',
      'inv_anomaly_2019_07_23',
      'inv_customers_partition',
      'inv_zero_denominator_and_s0',
      'inv_reproducibility',
      'inv_rbac_masking',
    ],
  );
  for (const inv of normal.invariants) {
    assert.equal(inv.status, 'ok', `Expected invariant ${inv.id} to be ok, got ${inv.status}: ${inv.summaryRu}`);
    assert.ok(inv.expectedValue.length > 0);
    assert.ok(inv.actualValue.length > 0);
    assert.ok(inv.delta.length > 0);
    assert.ok(inv.lastCheckedAt);
  }

  // Unified perimeter check: Check 5 and Invariant 5 must agree on sale_items.line_total in both modes
  const custCheckNormal = normal.checks.find((c) => c.id === 'customers_identified_vs_total')!;
  const custInvNormal = normal.invariants.find((i) => i.id === 'inv_customers_partition')!;
  const custCheckAudit = audit.checks.find((c) => c.id === 'customers_identified_vs_total')!;
  const custInvAudit = audit.invariants.find((i) => i.id === 'inv_customers_partition')!;

  const extractFirstRub = (s: string) => s.match(/[\d\s\u00a0]+,\d{2}\s?₽/)?.[0]?.replace(/\s+/g, ' ') ?? '';
  assert.equal(
    extractFirstRub(custCheckNormal.expectedValue),
    extractFirstRub(custInvNormal.expectedValue),
    `Normal mode Check 5 (${custCheckNormal.expectedValue}) and Invariant 5 (${custInvNormal.expectedValue}) must share identical perimeter`,
  );
  assert.equal(
    extractFirstRub(custCheckAudit.expectedValue),
    extractFirstRub(custInvAudit.expectedValue),
    `Audit mode Check 5 (${custCheckAudit.expectedValue}) and Invariant 5 (${custInvAudit.expectedValue}) must share identical perimeter`,
  );
  assert.notEqual(
    extractFirstRub(custCheckNormal.expectedValue),
    extractFirstRub(custCheckAudit.expectedValue),
    'Audit mode must surface excluded #7274 (+765.00 RUB) difference explicitly',
  );
  const headerMetricNormal = custCheckNormal.metrics.find((m) =>
    m.label.includes('sales.total_amount'),
  )!;
  assert.ok(
    headerMetricNormal.value.includes('0,08'),
    `Expected explicit #20095 +0,08 RUB header delta in Check 5: ${headerMetricNormal.value}`,
  );
});

test('3. GET /api/analytics/methodology-status returns 5 UI levels, componentwise M-15, named exclusions, 5 runs, backtest without MAPE, and 10 limitations', async () => {
  const status = await getAnalyticsMethodologyStatus();

  assert.equal(status.reliabilityGlossary.length, 5);
  assert.deepEqual(
    status.reliabilityGlossary.map((g) => g.level),
    ['confirmed', 'calculated', 'estimated', 'partial', 'unknown'],
  );

  assert.ok(status.nsiCompleteness.activeProductsCount > 0);
  assert.ok(status.nsiCompleteness.archivedProductsCount > 0);
  assert.ok(status.nsiCompleteness.compositeScoreForbiddenNote.length > 10);
  assert.ok(status.nsiCompleteness.dimensions.length >= 6);
  for (const dim of status.nsiCompleteness.dimensions) {
    assert.ok(dim.filledCount <= dim.totalCount);
  }

  assert.ok(
    status.activeSettings.excludedAssortment.products.some((p) =>
      p.name.toLowerCase().includes('ремонт'),
    ),
    'Excluded products must include named Ремонт product',
  );

  assert.equal(status.publishedRuns.length, 5);
  for (const pr of status.publishedRuns) {
    assert.ok(pr.run, `Expected published run for ${pr.metricFamily}`);
    assert.equal(pr.run?.isPublished, true);
  }

  assert.ok(status.backtestSummary.mapeForbiddenNote.toUpperCase().includes('MAPE'));
  assert.ok(status.backtestSummary.rows.length > 0);

  assert.equal(status.historicalLimitations.length, 10);
  assert.deepEqual(
    status.historicalLimitations.map((l) => l.number),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  );
});

test('4. GET /api/analytics/products/:id/breakdown enforces costVisible RBAC, drill-down links, and 404 on unknown UUID', async () => {
  const sampleRes = await pool.query<{ product_id: string }>(`
    SELECT s.product_id
    FROM analytics_assortment_snapshots s
    JOIN analytics_calc_runs r ON r.id = s.calc_run_id
    JOIN products p ON p.id = s.product_id
    WHERE r.metric_family = 'abc_xyz'
      AND r.is_published = true
      AND p.is_active = true
      AND s.is_excluded_from_assortment_analytics = false
      AND s.net_revenue > 0
    ORDER BY s.net_revenue DESC
    LIMIT 1
  `);
  assert.ok(sampleRes.rows.length === 1);
  const productId = sampleRes.rows[0]!.product_id;

  const ownerBreakdown = await getAnalyticsProductBreakdown(
    productId,
    DEFAULT_ROLE_PERMISSIONS.owner,
  );
  assert.equal(ownerBreakdown.costVisible, true);
  assert.equal(ownerBreakdown.product.id, productId);
  assert.ok(ownerBreakdown.assortmentSnapshot);
  assert.ok(ownerBreakdown.monthlySeries.length > 0);
  assert.ok(ownerBreakdown.drillDownLinks.productCard.includes(productId));
  assert.ok(ownerBreakdown.drillDownLinks.inventoryMovements.includes(productId));
  assert.ok(ownerBreakdown.drillDownLinks.documents.includes(productId));
  assert.equal(ownerBreakdown.drillDownLinks.salesDocuments, `/sales?product=${productId}`);
  assert.equal(ownerBreakdown.drillDownLinks.purchaseDocuments, `/purchases?product=${productId}`);
  assert.ok(ownerBreakdown.drillDownLinks.missedDemand.includes(productId));
  for (const fc of ownerBreakdown.forecasts) {
    assert.equal(fc.assumedLeadTime, true);
  }

  const sellerBreakdown = await getAnalyticsProductBreakdown(
    productId,
    DEFAULT_ROLE_PERMISSIONS.seller,
  );
  assert.equal(sellerBreakdown.costVisible, false);
  assert.equal(sellerBreakdown.drillDownLinks.purchaseDocuments, null);
  assert.equal(sellerBreakdown.product.lastPurchasePrice, null);
  assert.equal(sellerBreakdown.product.lastCost, null);
  assert.ok(sellerBreakdown.assortmentSnapshot);
  assert.equal(sellerBreakdown.assortmentSnapshot.factual.cogs, null);
  assert.equal(sellerBreakdown.assortmentSnapshot.factual.grossProfit, null);
  assert.equal(sellerBreakdown.assortmentSnapshot.factual.marginPct, null);
  assert.equal(sellerBreakdown.assortmentSnapshot.estimated.cogs, null);
  assert.equal(sellerBreakdown.assortmentSnapshot.gmroiFactual, null);
  assert.equal(sellerBreakdown.assortmentSnapshot.gmroiEstimated, null);

  await assert.rejects(
    () =>
      getAnalyticsProductBreakdown(
        '00000000-0000-4000-8000-000000000099',
        DEFAULT_ROLE_PERMISSIONS.owner,
      ),
    (err: unknown) =>
      err instanceof AppError && err.statusCode === 404 && err.code === 'PRODUCT_NOT_FOUND',
  );
});

test('5. Stage 2A cross-module drill-down filters (?productId) return matching documents and inventory balances', async () => {
  const sampleRes = await pool.query<{ product_id: string }>(`
    SELECT si.product_id
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    JOIN inventory_balances ib ON ib.product_id = si.product_id
    LIMIT 1
  `);
  assert.ok(sampleRes.rows.length === 1);
  const productId = sampleRes.rows[0]!.product_id;

  const docs = await getDocumentsList(
    {
      q: undefined,
      scope: 'all',
      docType: 'all',
      status: 'all',
      warehouseId: undefined,
      productId,
      dateFrom: undefined,
      dateTo: undefined,
      sortBy: 'doc_date',
      sortDir: 'desc',
      page: 1,
      pageSize: 10,
    },
    DEFAULT_ROLE_PERMISSIONS.owner,
  );
  assert.ok(docs.pagination.total >= 1);
  assert.equal(docs.applied.productId, productId);

  const balances = await getInventoryBalancesList({
    q: undefined,
    warehouseId: undefined,
    productId,
    stockState: 'all',
    onlyWithDiscrepancies: false,
    sortBy: 'updated_at',
    sortDir: 'desc',
    page: 1,
    pageSize: 10,
  });
  assert.ok(balances.pagination.total >= 1);
  assert.equal(balances.applied.productId, productId);
  for (const row of balances.items) {
    assert.equal(row.productId, productId);
  }
});

test('6. UI helpers: 5-level reliability color mapping and RBAC drill-down path guards', () => {
  // All 5 UI reliability levels have explicit semantic tones (no confirmed/unknown gray fallback)
  assert.equal(reliabilityTone('confirmed'), 'ok');
  assert.equal(reliabilityTone('reliable'), 'ok');
  assert.equal(reliabilityTone('calculated'), 'info');
  assert.equal(reliabilityTone('estimated'), 'warn');
  assert.equal(reliabilityTone('partial'), 'warn');
  assert.equal(reliabilityTone('partial_history'), 'warn');
  assert.equal(reliabilityTone('unknown'), 'error');
  assert.equal(reliabilityTone('insufficient_data'), 'error');

  assert.equal(formatReliabilityLabel('confirmed'), 'Подтверждено');
  assert.equal(formatReliabilityLabel('calculated'), 'Рассчитано');
  assert.equal(formatReliabilityLabel('estimated'), 'Оценено');
  assert.equal(formatReliabilityLabel('partial_history'), 'Частично');
  assert.equal(formatReliabilityLabel('unknown'), 'Неизвестно');

  // Role-based drill-down path gating matches NAV_SECTIONS
  const can = (role: keyof typeof DEFAULT_ROLE_PERMISSIONS, path: string) =>
    canAccessRoutePath(path, (perm) => DEFAULT_ROLE_PERMISSIONS[role].includes(perm));

  assert.equal(can('owner', '/inventory'), true);
  assert.equal(can('owner', '/missed-demand'), true);
  assert.equal(can('owner', '/documents'), true);
  assert.equal(can('owner', '/products'), true);

  assert.equal(can('finance', '/inventory'), false);
  assert.equal(can('finance', '/products'), false);
  assert.equal(can('finance', '/missed-demand'), true);
  assert.equal(can('finance', '/sales'), true);
  assert.equal(can('finance', '/documents'), true);
  assert.equal(can('finance', '/employees'), false);

  assert.equal(can('warehouse', '/inventory?tab=discrepancies'), true);
  assert.equal(can('warehouse', '/products'), true);
  assert.equal(can('warehouse', '/sales'), false);
  assert.equal(can('warehouse', '/missed-demand'), false);
  assert.equal(can('warehouse', '/documents'), true);

  assert.equal(can('seller', '/missed-demand'), true);
  assert.equal(can('seller', '/purchases'), false);
  assert.equal(can('seller', '/documents'), true);
  assert.equal(can('seller', '/analytics'), false);

  assert.equal(can('manager', '/inventory'), true);
  assert.equal(can('manager', '/missed-demand'), true);
  assert.equal(can('manager', '/finance'), false);
  assert.equal(can('manager', '/employees'), true);
  assert.equal(can('admin', '/employees'), true);
  assert.equal(can('owner', '/nonexistent-route'), false);
});
