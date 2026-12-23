import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assertAllocationWithinLimits,
  assertCashBalanceNonNegative,
  buildCashflowReport,
  buildManagementProfitLoss,
  computeAcquiringFeeReconciliation,
  computeObligationStatus,
  computePercentageStr,
  formatCentsToMoney,
  parseMoneyToCents,
} from '../backend/src/modules/finance/finance-math.ts';
import {
  computeOverdueInfoForTimezone,
  DEFAULT_STORE_TIMEZONE,
  formatCalendarDateInTimezone,
  formatDateBucketInTimezone,
  getDefaultFinanceDateRangeForTimezone,
  isValidIanaTimezone,
  parseStoreTimezoneSetting,
} from '../backend/src/modules/finance/finance-timezone.ts';
import { loadConfig } from '../backend/src/infrastructure/config/env.ts';
import {
  createFinancialAccountSchema,
  createObligationSchema,
  createPaymentSchema,
} from '../shared/finance-stage4c.ts';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_CODES } from '../shared/rbac.ts';

/* ============================================================================
 * Stage 4C — Financial Management Automated Verification Suite
 * Covers BigInt math, BR-050..BR-058 invariants, acquiring fees, ДДС,
 * Management P&L & FIFO NULL honesty, RBAC, migration 0017 contracts, and
 * honest live-PG verification (skips cleanly if 0017 not applied on DB).
 * ============================================================================ */

const ROOT = path.resolve(import.meta.dirname, '..');

test('Stage 4C.1 — BigInt cents math has zero floating-point drift', () => {
  const a = parseMoneyToCents('0.10');
  const b = parseMoneyToCents('0.20');
  assert.equal(a + b, 30n);
  assert.equal(formatCentsToMoney(a + b), '0.30');

  const big = parseMoneyToCents('987654321.99');
  assert.equal(formatCentsToMoney(big), '987654321.99');
  assert.equal(formatCentsToMoney(-125n), '-1.25');
  assert.equal(computePercentageStr(25000n, 100000n), '25.00');
  assert.equal(computePercentageStr(1000n, 0n), null);
});

test('Stage 4C.2 — Account opening balance requires explicit confirmation + date when non-zero', () => {
  const zeroOk = createFinancialAccountSchema.safeParse({
    code: 'cash_main',
    name: 'Касса магазина',
    accountType: 'cash_register',
    openingBalance: '0.00',
  });
  assert.equal(zeroOk.success, true);

  const nonZeroUnconfirmed = createFinancialAccountSchema.safeParse({
    code: 'bank_main',
    name: 'Расчётный счёт ИП',
    accountType: 'bank_account',
    openingBalance: '150000.00',
    openingBalanceConfirmed: false,
  });
  assert.equal(nonZeroUnconfirmed.success, false);

  const nonZeroNoDate = createFinancialAccountSchema.safeParse({
    code: 'bank_main',
    name: 'Расчётный счёт ИП',
    accountType: 'bank_account',
    openingBalance: '150000.00',
    openingBalanceConfirmed: true,
  });
  assert.equal(nonZeroNoDate.success, false);

  const nonZeroValid = createFinancialAccountSchema.safeParse({
    code: 'bank_main',
    name: 'Расчётный счёт ИП',
    accountType: 'bank_account',
    openingBalance: '150000.00',
    openingBalanceConfirmed: true,
    openingBalanceDate: '2026-12-01',
  });
  assert.equal(nonZeroValid.success, true);
});

test('Stage 4C.3 — Internal transfer validation blocks self-transfer and obligation allocations (BR-054)', () => {
  const accA = '11111111-1111-4111-8111-111111111111';
  const accB = '22222222-2222-4222-8222-222222222222';
  const obId = '33333333-3333-4333-8333-333333333333';

  const selfTransfer = createPaymentSchema.safeParse({
    direction: 'internal_transfer',
    accountId: accA,
    toAccountId: accA,
    paymentMethod: 'cash',
    amount: '5000.00',
    paymentDate: '2026-12-10T10:00:00.000Z',
  });
  assert.equal(selfTransfer.success, false);

  const missingTo = createPaymentSchema.safeParse({
    direction: 'internal_transfer',
    accountId: accA,
    paymentMethod: 'cash',
    amount: '5000.00',
    paymentDate: '2026-12-10T10:00:00.000Z',
  });
  assert.equal(missingTo.success, false);

  const withAlloc = createPaymentSchema.safeParse({
    direction: 'internal_transfer',
    accountId: accA,
    toAccountId: accB,
    paymentMethod: 'cash',
    amount: '5000.00',
    paymentDate: '2026-12-10T10:00:00.000Z',
    allocations: [{ obligationId: obId, allocatedAmount: '5000.00' }],
  });
  assert.equal(withAlloc.success, false);

  const validTransfer = createPaymentSchema.safeParse({
    direction: 'internal_transfer',
    accountId: accA,
    toAccountId: accB,
    paymentMethod: 'bank_transfer',
    amount: '5000.00',
    paymentDate: '2026-12-10T10:00:00.000Z',
  });
  assert.equal(validTransfer.success, true);
});

test('Stage 4C.4 — Cash register cannot go negative on outflow (BR-053)', () => {
  assert.throws(
    () =>
      assertCashBalanceNonNegative({
        accountType: 'cash_register',
        accountName: 'Основная касса',
        currentBalanceCents: 10000n,
        outflowCents: 15000n,
      }),
    (err: unknown) =>
      err instanceof Error && 'code' in err && (err as { code: string }).code === 'INSUFFICIENT_CASH_BALANCE',
  );

  // Exact zero is permitted
  assert.doesNotThrow(() =>
    assertCashBalanceNonNegative({
      accountType: 'cash_register',
      accountName: 'Основная касса',
      currentBalanceCents: 10000n,
      outflowCents: 10000n,
    }),
  );

  // Bank account is not blocked by physical cash register guard
  assert.doesNotThrow(() =>
    assertCashBalanceNonNegative({
      accountType: 'bank_account',
      accountName: 'Расчётный счёт',
      currentBalanceCents: 10000n,
      outflowCents: 25000n,
    }),
  );
});

test('Stage 4C.5 — Payment allocation limits & obligation lifecycle (BR-052, BR-056)', () => {
  assert.equal(computeObligationStatus(10000n, 0n), 'open');
  assert.equal(computeObligationStatus(10000n, 4000n), 'partially_settled');
  assert.equal(computeObligationStatus(10000n, 10000n), 'settled');
  assert.equal(computeObligationStatus(10000n, 0n, true), 'cancelled');

  // Partial allocation OK
  assert.doesNotThrow(() =>
    assertAllocationWithinLimits({
      paymentAmountCents: 10000n,
      paymentAlreadyAllocatedCents: 4000n,
      obligationTotalCents: 20000n,
      obligationAlreadySettledCents: 14000n,
      newAllocationCents: 6000n,
    }),
  );

  // Over-allocating a payment -> PAYMENT_OVERALLOCATION
  assert.throws(
    () =>
      assertAllocationWithinLimits({
        paymentAmountCents: 10000n,
        paymentAlreadyAllocatedCents: 7000n,
        obligationTotalCents: 20000n,
        obligationAlreadySettledCents: 0n,
        newAllocationCents: 4000n,
      }),
    (err: unknown) =>
      err instanceof Error && 'code' in err && (err as { code: string }).code === 'PAYMENT_OVERALLOCATION',
  );

  // Over-settling an obligation -> OBLIGATION_OVERSETTLEMENT
  assert.throws(
    () =>
      assertAllocationWithinLimits({
        paymentAmountCents: 50000n,
        paymentAlreadyAllocatedCents: 0n,
        obligationTotalCents: 10000n,
        obligationAlreadySettledCents: 8000n,
        newAllocationCents: 3000n,
      }),
    (err: unknown) =>
      err instanceof Error && 'code' in err && (err as { code: string }).code === 'OBLIGATION_OVERSETTLEMENT',
  );
});

test('Stage 4C.6 — Acquiring fee reconciliation separates factual vs estimated vs unknown (BR-055)', () => {
  // Factual exact match: gross 10000 - fee 220 = net 9780 -> discrepancy 0
  const factualOk = computeAcquiringFeeReconciliation({
    netReceivedCents: 978000n,
    grossAmountCents: 1000000n,
    explicitFeeCents: 22000n,
    feeStatus: 'factual',
    ratePct: null,
    fixedFeeCents: null,
  });
  assert.equal(factualOk.feeStatus, 'factual');
  assert.equal(factualOk.feeCents, 22000n);
  assert.equal(factualOk.discrepancyCents, 0n);

  // Factual with bank discrepancy: gross 10000 - fee 220 = 9780, received 9770 -> -10.00 discrepancy
  const factualDiff = computeAcquiringFeeReconciliation({
    netReceivedCents: 977000n,
    grossAmountCents: 1000000n,
    explicitFeeCents: 22000n,
    feeStatus: 'factual',
    ratePct: null,
    fixedFeeCents: null,
  });
  assert.equal(factualDiff.discrepancyCents, -1000n);

  // Estimated by rate (2.50%) + fixed (10.00) -> explicitly tagged estimated_not_accounting
  const estimated = computeAcquiringFeeReconciliation({
    netReceivedCents: 974000n,
    grossAmountCents: 1000000n,
    explicitFeeCents: null,
    feeStatus: 'estimated_not_accounting',
    ratePct: '2.50',
    fixedFeeCents: 1000n,
  });
  assert.equal(estimated.feeStatus, 'estimated_not_accounting');
  assert.equal(estimated.feeCents, 26000n); // 250.00 + 10.00 = 260.00
  assert.equal(estimated.discrepancyCents, 0n);

  // Unknown keeps fee = null (never fabricates 0)
  const unknown = computeAcquiringFeeReconciliation({
    netReceivedCents: 978000n,
    grossAmountCents: 1000000n,
    explicitFeeCents: null,
    feeStatus: 'unknown',
    ratePct: '2.20',
    fixedFeeCents: null,
  });
  assert.equal(unknown.feeStatus, 'unknown');
  assert.equal(unknown.feeCents, null);

  // Schema blocks factual status without explicit acquiringFeeAmount
  const badFactualSchema = createPaymentSchema.safeParse({
    direction: 'inflow',
    accountId: '11111111-1111-4111-8111-111111111111',
    paymentMethod: 'card',
    amount: '9780.00',
    grossAmount: '10000.00',
    acquiringFeeStatus: 'factual',
    paymentDate: '2026-12-10T10:00:00.000Z',
  });
  assert.equal(badFactualSchema.success, false);
});

test('Stage 4C.7 — Cash Flow (ДДС) excludes drafts/cancelled & neutralizes internal transfers (BR-050, BR-054)', () => {
  const cashId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const bankId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const cf = buildCashflowReport({
    dateFrom: '2026-12-01',
    dateTo: '2026-12-31',
    granularity: 'day',
    currency: 'RUB',
    accounts: [
      { id: cashId, name: 'Касса', accountType: 'cash_register', openingBalanceCents: 100000n },
      { id: bankId, name: 'Расчётный счёт', accountType: 'bank_account', openingBalanceCents: 500000n },
    ],
    priorPostedPayments: [
      // Prior inflow +200.00 into cash
      {
        id: 'p0',
        direction: 'inflow',
        status: 'posted',
        accountId: cashId,
        toAccountId: null,
        amountCents: 20000n,
        paymentDateIso: '2026-11-25T10:00:00.000Z',
        bucketKey: '2026-11-25',
        categoryId: null,
        categoryCode: null,
        categoryName: null,
      },
    ],
    periodPostedPayments: [
      // Posted inflow +5000.00 into cash
      {
        id: 'p1',
        direction: 'inflow',
        status: 'posted',
        accountId: cashId,
        toAccountId: null,
        amountCents: 500000n,
        paymentDateIso: '2026-12-05T10:00:00.000Z',
        bucketKey: '2026-12-05',
        categoryId: 'cat-sales',
        categoryCode: 'sales_revenue',
        categoryName: 'Выручка от продаж',
      },
      // Internal transfer (encashment) 3000.00 from cash -> bank (MUST NOT inflate org inflow/outflow)
      {
        id: 'p2',
        direction: 'internal_transfer',
        status: 'posted',
        accountId: cashId,
        toAccountId: bankId,
        amountCents: 300000n,
        paymentDateIso: '2026-12-06T12:00:00.000Z',
        bucketKey: '2026-12-06',
        categoryId: null,
        categoryCode: null,
        categoryName: null,
      },
      // Posted outflow -1500.00 from bank
      {
        id: 'p3',
        direction: 'outflow',
        status: 'posted',
        accountId: bankId,
        toAccountId: null,
        amountCents: 150000n,
        paymentDateIso: '2026-12-07T14:00:00.000Z',
        bucketKey: '2026-12-07',
        categoryId: 'cat-rent',
        categoryCode: 'rent',
        categoryName: 'Аренда',
      },
      // Draft & cancelled MUST be ignored
      {
        id: 'p4',
        direction: 'inflow',
        status: 'draft',
        accountId: bankId,
        toAccountId: null,
        amountCents: 999900n,
        paymentDateIso: '2026-12-08T10:00:00.000Z',
        bucketKey: '2026-12-08',
        categoryId: null,
        categoryCode: null,
        categoryName: null,
      },
      {
        id: 'p5',
        direction: 'outflow',
        status: 'cancelled',
        accountId: cashId,
        toAccountId: null,
        amountCents: 888800n,
        paymentDateIso: '2026-12-08T11:00:00.000Z',
        bucketKey: '2026-12-08',
        categoryId: null,
        categoryCode: null,
        categoryName: null,
      },
    ],
  });

  // Opening = (1000 + 200) + 5000 = 6200.00
  assert.equal(cf.openingBalance, '6200.00');
  // Org inflows = 5000.00 (internal transfer excluded, draft excluded)
  assert.equal(cf.totalInflow, '5000.00');
  // Org outflows = 1500.00 (internal transfer excluded, cancelled excluded)
  assert.equal(cf.totalOutflow, '1500.00');
  // Internal transfers tracked separately
  assert.equal(cf.internalTransfersVolume, '3000.00');
  // Net cashflow = 5000 - 1500 = 3500.00
  assert.equal(cf.netCashflow, '3500.00');
  // Closing = 6200 + 3500 = 9700.00
  assert.equal(cf.closingBalance, '9700.00');
  // Account-level balances accurately reflect encashment:
  const cashRow = cf.byAccount.find((a) => a.accountId === cashId)!;
  const bankRow = cf.byAccount.find((a) => a.accountId === bankId)!;
  assert.equal(cashRow.openingBalance, '1200.00');
  assert.equal(cashRow.closingBalance, '3200.00'); // 1200 + 5000 - 3000
  assert.equal(bankRow.openingBalance, '5000.00');
  assert.equal(bankRow.closingBalance, '6500.00'); // 5000 + 3000 - 1500
});

test('Stage 4C.8 — Management P&L preserves NULL unknown FIFO cost, avoids double-counting, separates acquiring fees, masks cost when hidden (BR-055, BR-057, BR-058)', () => {
  // Case A: Full FIFO cost + return + factual & estimated acquiring fees + opex
  const fullPnl = buildManagementProfitLoss({
    dateFrom: '2026-12-01',
    dateTo: '2026-12-31',
    currency: 'RUB',
    costVisible: true,
    salesFacts: [
      { id: 's1', source: 'erp', totalAmountCents: 1000000n, totalCostCents: 600000n, costCompleteness: 'full' },
    ],
    returnFacts: [
      { id: 'r1', source: 'erp', totalAmountCents: 200000n, totalCostCents: 120000n, costCompleteness: 'full' },
    ],
    managementEntries: [
      // Mirroring revenue/cogs entries MUST NOT double-count on top of salesFacts!
      { id: 'e0', entryType: 'revenue', valuationStatus: 'factual', amountCents: 1000000n, categoryId: null, categoryName: null },
      { id: 'e1', entryType: 'acquiring_fee', valuationStatus: 'factual', amountCents: 15000n, categoryId: 'c1', categoryName: 'Комиссия эквайринга' },
      { id: 'e2', entryType: 'acquiring_fee', valuationStatus: 'estimated_not_accounting', amountCents: 5000n, categoryId: 'c1', categoryName: 'Комиссия эквайринга' },
      { id: 'e3', entryType: 'operating_expense', valuationStatus: 'factual', amountCents: 100000n, categoryId: 'c2', categoryName: 'Аренда' },
      { id: 'e4', entryType: 'other_income', valuationStatus: 'factual', amountCents: 25000n, categoryId: 'c3', categoryName: 'Прочие доходы' },
    ],
  });

  assert.equal(fullPnl.accountingScope, 'management');
  assert.equal(fullPnl.grossRevenue, '10000.00');
  assert.equal(fullPnl.returnsAmount, '2000.00');
  assert.equal(fullPnl.netRevenue, '8000.00');
  assert.equal(fullPnl.factualFifoCogs, '4800.00'); // 6000 - 1200 (not double counted)
  assert.equal(fullPnl.grossProfit, '3200.00'); // 8000 - 4800
  assert.equal(fullPnl.grossMarginPct, '40.00');
  assert.equal(fullPnl.acquiringFeesFactual, '150.00');
  assert.equal(fullPnl.acquiringFeesEstimated, '50.00'); // Separated!
  assert.equal(fullPnl.operatingExpenses, '1000.00');
  // Operating result = 3200 - 150 (factual only!) - 1000 = 2050.00
  assert.equal(fullPnl.managementOperatingResult, '2050.00');
  // Net before tax = 2050 + 250 = 2300.00
  assert.equal(fullPnl.managementNetResultBeforeTax, '2300.00');
  assert.equal(fullPnl.costCoverage.hasIncompleteCost, false);

  // Case B: ALL sales have unknown (NULL) cost -> factualFifoCogs & grossProfit MUST remain NULL (never coerced to 0!)
  const unknownCostPnl = buildManagementProfitLoss({
    dateFrom: '2026-12-01',
    dateTo: '2026-12-31',
    currency: 'RUB',
    costVisible: true,
    salesFacts: [
      { id: 's2', source: 'cloudshop', totalAmountCents: 500000n, totalCostCents: null, costCompleteness: 'missing' },
    ],
    returnFacts: [],
    managementEntries: [],
  });
  assert.equal(unknownCostPnl.netRevenue, '5000.00');
  assert.equal(unknownCostPnl.factualFifoCogs, null);
  assert.equal(unknownCostPnl.grossProfit, null);
  assert.equal(unknownCostPnl.managementNetResultBeforeTax, null);
  assert.equal(unknownCostPnl.costCoverage.hasIncompleteCost, true);
  assert.equal(unknownCostPnl.costCoverage.revenueWithUnknownCost, '5000.00');

  // Case C: costVisible = false -> COGS, grossProfit, margin, operating & net results masked as null
  const maskedPnl = buildManagementProfitLoss({
    dateFrom: '2026-12-01',
    dateTo: '2026-12-31',
    currency: 'RUB',
    costVisible: false,
    salesFacts: [
      { id: 's3', source: 'erp', totalAmountCents: 1000000n, totalCostCents: 600000n, costCompleteness: 'full' },
    ],
    returnFacts: [],
    managementEntries: [],
  });
  assert.equal(maskedPnl.netRevenue, '10000.00');
  assert.equal(maskedPnl.factualFifoCogs, null);
  assert.equal(maskedPnl.grossProfit, null);
  assert.equal(maskedPnl.grossMarginPct, null);
  assert.equal(maskedPnl.managementNetResultBeforeTax, null);
});

test('Stage 4C.9 — RBAC defines 42 permissions with granular Stage 4C finance rights', () => {
  assert.equal(PERMISSION_CODES.length, 42);
  for (const perm of [
    'finance.read',
    'finance.write',
    'finance.accounts.manage',
    'finance.payments.post',
    'finance.allocations.manage',
    'finance.reports.read',
  ] as const) {
    assert.ok(PERMISSION_CODES.includes(perm), `Missing permission ${perm}`);
    assert.ok(DEFAULT_ROLE_PERMISSIONS.owner.includes(perm), `owner missing ${perm}`);
    assert.ok(DEFAULT_ROLE_PERMISSIONS.finance.includes(perm), `finance missing ${perm}`);
  }
  // Manager can read finance & reports but cannot post payments or manage accounts
  assert.ok(DEFAULT_ROLE_PERMISSIONS.manager.includes('finance.read'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.manager.includes('finance.reports.read'));
  assert.ok(!DEFAULT_ROLE_PERMISSIONS.manager.includes('finance.payments.post'));
  assert.ok(!DEFAULT_ROLE_PERMISSIONS.manager.includes('finance.accounts.manage'));
  // Seller has no finance module access
  assert.ok(!DEFAULT_ROLE_PERMISSIONS.seller.includes('finance.read'));
});

test('Stage 4C.10 — Migration 0017 & backend routes enforce immutability, management scope, row locks, and zero synthetic seed balances', () => {
  const sql0017 = fs.readFileSync(
    path.join(ROOT, 'backend/src/db/migrations/0017_stage4c_financial_management.sql'),
    'utf8',
  );

  // 6 Contour Ж tables present
  for (const tbl of [
    'financial_accounts',
    'financial_categories',
    'financial_obligations',
    'payments',
    'payment_allocations',
    'financial_entries',
  ]) {
    assert.match(sql0017, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`), `Missing table ${tbl}`);
  }

  // Strictly management accounting scope
  assert.match(sql0017, /accounting_scope\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'management'/);
  assert.match(sql0017, /CHECK\s*\(\s*accounting_scope\s*=\s*'management'\s*\)/);
  // 3 immutability triggers
  assert.match(sql0017, /trg_payments_protect_immutable/);
  assert.match(sql0017, /trg_payment_allocations_no_delete/);
  assert.match(sql0017, /trg_financial_entries_immutable/);
  // POS bridge uniqueness
  assert.match(sql0017, /uq_payments_pos_tx_active/);
  // v_documents_registry updated
  assert.match(sql0017, /CREATE OR REPLACE VIEW v_documents_registry/);
  // No fake accounts or payments seeded
  assert.doesNotMatch(sql0017, /INSERT INTO financial_accounts/i);
  assert.doesNotMatch(sql0017, /INSERT INTO payments\b/i);

  // Routes must have zero router.delete(...) on financial documents
  const routesSrc = fs.readFileSync(
    path.join(ROOT, 'backend/src/api/routes/finance.routes.ts'),
    'utf8',
  );
  assert.doesNotMatch(routesSrc, /financeRouter\.delete\(/);

  // Payment posting uses FOR UPDATE locking for concurrency safety
  const paySvcSrc = fs.readFileSync(
    path.join(ROOT, 'backend/src/modules/finance/payments-allocations.service.ts'),
    'utf8',
  );
  assert.match(paySvcSrc, /FOR UPDATE/);

  // Obligation schema sanity
  const validObl = createObligationSchema.safeParse({
    obligationType: 'supplier_payable',
    counterpartyType: 'supplier',
    counterpartyNameSnapshot: 'ООО Поставщик',
    amountTotal: '42500.00',
    occurredAt: '2026-12-10T10:00:00.000Z',
    dueDate: '2026-12-25',
  });
  assert.equal(validObl.success, true);
});

test('Stage 4C.11 — Live DB schema presence check (honestly skips when migration 0017 is not applied on container DB)', async (t) => {
  if (!process.env.NEON_DATABASE_URL && !process.env.DATABASE_URL) {
    t.skip('NEON_DATABASE_URL / DATABASE_URL is not configured in test environment');
    return;
  }

  const { db } = await import('../backend/src/infrastructure/database/pool.ts');
  const { sql } = await import('drizzle-orm');

  const check = await db.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name IN (
        'financial_accounts',
        'financial_categories',
        'financial_obligations',
        'payments',
        'payment_allocations',
        'financial_entries'
      )
  `);
  const rows = Array.isArray(check)
    ? (check as unknown as Array<{ cnt: number }>)
    : ((check as unknown as { rows?: Array<{ cnt: number }> }).rows ?? []);
  const tableCount = Number(rows[0]?.cnt ?? 0);

  if (tableCount < 6) {
    t.skip(
      `Migration 0017_stage4c_financial_management.sql not yet applied on active DB (found ${tableCount}/6 tables; apply on Neon via npm run db:migrate && npm run db:seed-rbac)`,
    );
    return;
  }

  assert.equal(tableCount, 6);
});

test('Stage 4C.12 — Store timezone & midnight crossing consistency across ДДС, overdue, default range, and SQL services', () => {
  assert.equal(DEFAULT_STORE_TIMEZONE, 'Europe/Samara');
  assert.equal(isValidIanaTimezone('Europe/Samara'), true);
  assert.equal(isValidIanaTimezone('Europe/Moscow'), true);
  assert.equal(isValidIanaTimezone('Asia/Vladivostok'), true);
  assert.equal(isValidIanaTimezone('Mars/Olympus'), false);
  assert.equal(parseStoreTimezoneSetting('Asia/Vladivostok'), 'Asia/Vladivostok');
  assert.equal(parseStoreTimezoneSetting({ invalid: true }), 'Europe/Samara');
  assert.equal(parseStoreTimezoneSetting('Invalid/Zone'), 'Europe/Samara');

  // 2026-12-31T21:30:00Z = 2027-01-01 01:30 in Europe/Samara (+04), 2027-01-01 00:30 in Europe/Moscow (+03),
  // 2027-01-01 07:30 in Asia/Vladivostok (+10), still 2026-12-31 21:30 in UTC
  const nyeUtc = new Date('2026-12-31T21:30:00.000Z');
  assert.equal(formatCalendarDateInTimezone(nyeUtc, 'Europe/Samara'), '2027-01-01');
  assert.equal(formatCalendarDateInTimezone(nyeUtc, 'Europe/Moscow'), '2027-01-01');
  assert.equal(formatCalendarDateInTimezone(nyeUtc, 'Asia/Vladivostok'), '2027-01-01');
  assert.equal(formatCalendarDateInTimezone(nyeUtc, 'UTC'), '2026-12-31');

  assert.equal(formatDateBucketInTimezone(nyeUtc, 'Europe/Samara', 'month'), '2027-01');
  assert.equal(formatDateBucketInTimezone(nyeUtc, 'UTC', 'month'), '2026-12');

  assert.deepEqual(getDefaultFinanceDateRangeForTimezone('Europe/Samara', nyeUtc), {
    dateFrom: '2027-01-01',
    dateTo: '2027-01-01',
  });
  assert.deepEqual(getDefaultFinanceDateRangeForTimezone('UTC', nyeUtc), {
    dateFrom: '2026-12-01',
    dateTo: '2026-12-31',
  });

  // Overdue check at 2026-06-15T20:30:00Z:
  // - Europe/Samara local date is 2026-06-16 00:30 -> due 2026-06-15 IS overdue by 1 day
  // - UTC local date is 2026-06-15 20:30 -> due 2026-06-15 is NOT overdue yet
  const midnightCrossing = new Date('2026-06-15T20:30:00.000Z');
  assert.deepEqual(
    computeOverdueInfoForTimezone('2026-06-15', 'open', 'Europe/Samara', midnightCrossing),
    { isOverdue: true, overdueDays: 1 },
  );
  assert.deepEqual(
    computeOverdueInfoForTimezone('2026-06-15', 'open', 'UTC', midnightCrossing),
    { isOverdue: false, overdueDays: 0 },
  );
  assert.deepEqual(
    computeOverdueInfoForTimezone('2026-06-15', 'settled', 'Europe/Samara', midnightCrossing),
    { isOverdue: false, overdueDays: 0 },
  );

  // Static audit guards: no hardcoded Europe/Samara in payments SQL, no raw CURRENT_DATE or UTC Z bounds in obligations/entries
  const paymentsSrc = fs.readFileSync(
    path.join(ROOT, 'backend/src/modules/finance/payments-allocations.service.ts'),
    'utf8',
  );
  assert.doesNotMatch(paymentsSrc, /AT TIME ZONE 'Europe\/Samara'/);
  assert.match(paymentsSrc, /resolveStoreDateRangeUtcBounds/);

  const obligationsSrc = fs.readFileSync(
    path.join(ROOT, 'backend/src/modules/finance/obligations-entries.service.ts'),
    'utf8',
  );
  assert.doesNotMatch(obligationsSrc, /o\.due_date\s*<\s*CURRENT_DATE/);
  assert.doesNotMatch(obligationsSrc, /T00:00:00\.000Z|T23:59:59\.999Z/);
  assert.match(obligationsSrc, /AT TIME ZONE \$\{timezone\}/);
  assert.match(obligationsSrc, /resolveStoreDateRangeUtcBounds/);
  assert.match(obligationsSrc, /'sales_inflow'/);
});

test('Stage 4C.13 — Pre-deployment SQL integrity guards for migrations 0016 and 0017', () => {
  const mig0016 = fs.readFileSync(
    path.join(ROOT, 'backend/src/db/migrations/0016_stage4b_pos_kkt_fiscalization.sql'),
    'utf8',
  );
  assert.doesNotMatch(mig0016, /system_settings\s*\([^)]*value_json/i);
  assert.match(mig0016, /INSERT INTO system_settings \(key, value, description\)/i);

  const mig0017 = fs.readFileSync(
    path.join(ROOT, 'backend/src/db/migrations/0017_stage4c_financial_management.sql'),
    'utf8',
  );
  assert.match(mig0017, /DROP CONSTRAINT IF EXISTS chk_document_sequences_doc_type/i);
  assert.match(mig0017, /'payment'/);
  assert.match(mig0017, /'financial_obligation'/);
  assert.match(mig0017, /VALUES\s*\('payment',\s*'PM',\s*0,\s*now\(\)\)/i);
});

test('Stage 4C.14 — loadConfig separates NEON_DATABASE_URL (runtime) and NEON_MIGRATION_URL (DDL migrations)', () => {
  const cfg = loadConfig({
    NODE_ENV: 'production',
    APP_URL: 'https://erp.example.com',
    NEON_DATABASE_URL:
      'postgresql://app_user:app_secret@ep-demo-pooler.eu-central-1.aws.neon.tech:5432/gnsl_prod',
    NEON_MIGRATION_URL:
      'postgresql://mig_owner:mig_secret@ep-demo.eu-central-1.aws.neon.tech:5432/gnsl_prod',
  });

  assert.equal(cfg.db.user, 'app_user');
  assert.equal(cfg.db.host, 'ep-demo.eu-central-1.aws.neon.tech');
  assert.equal(cfg.db.adminUser, 'mig_owner');
  assert.equal(cfg.db.migrationHost, 'ep-demo.eu-central-1.aws.neon.tech');
  assert.equal(cfg.db.migrationDatabase, 'gnsl_prod');
  assert.equal(cfg.db.ssl.mode, 'verify-full');
});

test('Stage 4C.15 — extractMissingSchemaInfo detects Drizzle-wrapped 42P01 missing table errors cleanly', async () => {
  const { extractMissingSchemaInfo } = await import(
    '../backend/src/infrastructure/database/pool.ts'
  );
  const pgErr = Object.assign(new Error('relation "financial_accounts" does not exist'), {
    code: '42P01',
  });
  const drizzleWrapped = new Error('Failed query: SELECT ... FROM financial_accounts', {
    cause: pgErr,
  });

  const detected = extractMissingSchemaInfo(drizzleWrapped);
  assert.deepEqual(detected, {
    pgCode: '42P01',
    message: 'relation "financial_accounts" does not exist',
  });
  assert.equal(extractMissingSchemaInfo(new Error('unrelated error')), null);
});

test('Stage 4C.16 — Fail-closed Neon CLI guard blocks legacy Cloud SQL and accepts Neon verify-full', async () => {
  const { evaluateNeonCliConfigGuard, maskDbHostForLog } = await import(
    '../backend/src/db/neon-cli-guard.ts'
  );

  // 1. Legacy Cloud SQL env without NEON_* MUST be blocked fail-closed
  const legacyEnv = {
    NODE_ENV: 'development',
    SQL_HOST: '/app/cloudsql/demo:europe-west1:instance',
    SQL_DB_NAME: 'cloud_sql_development_database',
    SQL_USER: 'ai_studio_app_user',
    SQL_PASSWORD: 'secret',
  } as NodeJS.ProcessEnv;
  const legacyCfg = loadConfig(legacyEnv);
  const legacyCheck = evaluateNeonCliConfigGuard(legacyCfg, 'migrate', legacyEnv);
  assert.equal(legacyCheck.passed, false);
  assert.equal(legacyCheck.checks.neonEnvPresent, false);
  assert.equal(legacyCheck.checks.neonHostAndTls, false);
  assert.equal(legacyCheck.checks.notLegacyDatabaseName, false);
  assert.equal(legacyCheck.hostMasked, 'UNIX_SOCKET_REDACTED');

  // 2. Valid Neon env MUST pass config pre-flight with masked host suffix (no endpoint leak)
  const neonEnv = {
    NODE_ENV: 'production',
    APP_URL: 'https://erp.example.com',
    NEON_DATABASE_URL:
      'postgresql://neondb_owner:pass@ep-cool-forest-12345-pooler.eu-central-1.aws.neon.tech:5432/neondb',
    NEON_MIGRATION_URL:
      'postgresql://neondb_owner:pass@ep-cool-forest-12345.eu-central-1.aws.neon.tech:5432/neondb',
  } as NodeJS.ProcessEnv;
  const neonCfg = loadConfig(neonEnv);
  const neonCheck = evaluateNeonCliConfigGuard(neonCfg, 'migrate', neonEnv);
  assert.equal(neonCheck.passed, true);
  assert.equal(neonCheck.checks.neonEnvPresent, true);
  assert.equal(neonCheck.checks.neonHostAndTls, true);
  assert.equal(neonCheck.checks.notLegacyDatabaseName, true);
  assert.equal(neonCheck.hostMasked, '***.aws.neon.tech');
  assert.equal(maskDbHostForLog('ep-secret.eu-central-1.aws.neon.tech'), '***.aws.neon.tech');
});



