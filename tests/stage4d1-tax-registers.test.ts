import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createManualTaxEventSchema,
  createNpdIncomeReceiptSchema,
  createTaxPeriodSchema,
  lockOrReopenTaxPeriodSchema,
} from '../shared/taxes-stage4d.ts';
import {
  allocateSharedExpenseByIncome,
  buildTaxRegistersAndSummary,
  escapeCsvCell,
  formatTaxRegisterCsv,
  formatTaxRegisterJson,
  resolveNpdReceiptRule,
  resolveRecognitionDate,
} from '../backend/src/modules/taxes/tax-registers-engine.ts';

test('Stage 4D.1 — migration 0019 defines all 7 Contour N.2 tables, triggers and no synthetic data', () => {
  const sqlText = readFileSync(
    resolve('backend/src/db/migrations/0019_stage4d1_tax_registers_reconciliations.sql'),
    'utf8',
  );
  const expectedTables = [
    'tax_periods',
    'tax_events',
    'tax_calculation_runs',
    'tax_registers',
    'tax_register_entries',
    'tax_reconciliations',
    'npd_income_receipts',
  ];
  for (const tbl of expectedTables) {
    assert.match(sqlText, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`), `missing ${tbl}`);
  }
  assert.match(sqlText, /trg_tax_events_immutable/);
  assert.match(sqlText, /trg_tax_register_entries_immutable/);
  assert.match(sqlText, /uq_tax_calculation_runs_current_per_period/);
  assert.match(sqlText, /uq_npd_income_receipts_source_active/);
  assert.match(sqlText, /chk_tax_events_fiscal_or_npd_exclusive/);
  // Must NOT seed fake taxpayer profiles or fake CloudShop tax events
  assert.doesNotMatch(sqlText, /INSERT INTO taxpayer_profiles/i);
  assert.doesNotMatch(sqlText, /INSERT INTO tax_events/i);
});

test('Stage 4D.1 — taxesRouter exposes no DELETE routes and protects Stage 4D endpoints with RBAC', () => {
  const routesText = readFileSync(resolve('backend/src/api/routes/taxes.routes.ts'), 'utf8');
  assert.doesNotMatch(routesText, /taxesRouter\.delete\(/);
  assert.match(routesText, /requirePermission\('tax\.period\.lock'\)/);
  assert.match(routesText, /requirePermission\('tax\.recalculate'\)/);
  assert.match(routesText, /requirePermission\('tax\.export'\)/);
  assert.match(routesText, /\/npd-receipts/);
  assert.match(routesText, /\/reconciliations\/run/);
  assert.match(routesText, /\/registers\/:id\/export/);
});

test('Stage 4D.1 — BR-105 triple condition and cash-basis recognition dates', () => {
  const unpaidIncome = resolveRecognitionDate({
    eventType: 'income',
    operationDate: '2026-06-01T10:00:00Z',
    paymentDate: null,
  });
  assert.equal(unpaidIncome.recognitionDate, null);
  assert.equal(unpaidIncome.status, 'pending');

  const paidIncome = resolveRecognitionDate({
    eventType: 'income',
    operationDate: '2026-06-01T10:00:00Z',
    paymentDate: '2026-06-03T12:00:00Z',
  });
  assert.equal(paidIncome.recognitionDate, '2026-06-03');
  assert.equal(paidIncome.status, 'deductible');

  // Missing sale => pending
  const notSold = resolveRecognitionDate({
    eventType: 'expense_goods_resale',
    operationDate: '2026-06-01T10:00:00Z',
    paymentDate: '2026-06-02T10:00:00Z',
    resaleReceived: true,
    resalePaid: true,
    resaleSold: false,
  });
  assert.equal(notSold.status, 'pending');
  assert.equal(notSold.recognitionDate, null);

  // All 3 satisfied => latest date recognized
  const allThree = resolveRecognitionDate({
    eventType: 'expense_goods_resale',
    operationDate: '2026-06-10T10:00:00Z',
    paymentDate: '2026-06-05T10:00:00Z',
    resaleReceived: true,
    resalePaid: true,
    resaleSold: true,
  });
  assert.equal(allThree.status, 'deductible');
  assert.equal(allThree.recognitionDate, '2026-06-10');
});

test('Stage 4D.1 — BR-106 separate accounting proportional allocation preserves exact kopek sum', () => {
  const result = allocateSharedExpenseByIncome({
    sharedExpenseKopeks: 100_00n, // 100.00 RUB split 3 ways equally
    regimeIncomes: [
      { regimeCode: 'usn', regimeId: 'r1', incomeKopeks: 10_000_00n },
      { regimeCode: 'psn', regimeId: 'r2', incomeKopeks: 10_000_00n },
      { regimeCode: 'other', regimeId: 'r3', incomeKopeks: 10_000_00n },
    ],
  });
  const totalAllocated = result.reduce((acc, r) => acc + r.allocatedKopeks, 0n);
  assert.equal(totalAllocated, 100_00n);
  assert.equal(result.filter((r) => r.allocatedKopeks === 33_34n).length, 1);
  assert.equal(result.filter((r) => r.allocatedKopeks === 33_33n).length, 2);
});

test('Stage 4D.1 — KUDIR USN, KUD PSN, prepayment refund reversal (346.17) and independent dual thresholds', () => {
  const built = buildTaxRegistersAndSummary({
    taxYear: 2026,
    dateFrom: '2026-01-01',
    dateTo: '2026-12-31',
    priorYearCombinedUsnPsnIncomeKopeks: 20_000_000_00n, // exact boundary == NOT exceeded
    sharedExpenseKopeks: 100_000_00n,
    events: [
      {
        id: 'ev-1',
        eventType: 'income',
        operationDate: '2026-02-01T10:00:00Z',
        paymentDate: '2026-02-01T10:00:00Z',
        recognitionDate: '2026-02-01',
        amount: '15000000.00',
        vatAmount: '0.00',
        taxRegimeId: 'reg-usn',
        taxRegimeCode: 'usn_income_expense',
        sourceDocumentType: 'sale',
        sourceDocumentId: '00000000-0000-4000-8000-000000000010',
        isReversal: false,
      },
      {
        id: 'ev-2',
        eventType: 'income_reversal',
        operationDate: '2026-03-01T10:00:00Z',
        paymentDate: '2026-03-01T10:00:00Z',
        recognitionDate: '2026-03-01',
        amount: '500000.00',
        vatAmount: '0.00',
        taxRegimeId: 'reg-usn',
        taxRegimeCode: 'usn_income_expense',
        sourceDocumentType: 'return',
        sourceDocumentId: '00000000-0000-4000-8000-000000000011',
        isReversal: true,
      },
      {
        id: 'ev-3',
        eventType: 'income',
        operationDate: '2026-04-01T10:00:00Z',
        paymentDate: '2026-04-01T10:00:00Z',
        recognitionDate: '2026-04-01',
        amount: '5500000.00',
        vatAmount: '0.00',
        taxRegimeId: 'reg-psn',
        taxRegimeCode: 'psn',
        sourceDocumentType: 'sale',
        sourceDocumentId: '00000000-0000-4000-8000-000000000012',
        isReversal: false,
      },
      {
        id: 'ev-4',
        eventType: 'expense_goods_resale',
        operationDate: '2026-04-10T10:00:00Z',
        paymentDate: '2026-04-10T10:00:00Z',
        recognitionDate: '2026-04-10',
        amount: '250000.00',
        vatAmount: '0.00',
        taxRegimeId: 'reg-usn',
        taxRegimeCode: 'usn_income_expense',
        sourceDocumentType: 'purchase_receipt',
        sourceDocumentId: '00000000-0000-4000-8000-000000000013',
        isReversal: false,
        resaleMeta: { goodsReceived: true, goodsPaid: true, goodsSold: false },
      },
    ],
  });

  // USN net income = 15,000,000 - 500,000 = 14,500,000; PSN = 5,500,000; Combined = 20,000,000 (exact boundary)
  assert.equal(built.summary.usnIncomeTotal, '14500000.00');
  assert.equal(built.summary.psnIncomeTotal, '5500000.00');
  assert.equal(built.summary.combinedUsnPsnIncomeTotal, '20000000.00');
  assert.equal(built.summary.usnPendingExpenseTotal, '250000.00');
  assert.equal(built.summary.thresholds.usnVatExemption.exceeded, false);
  assert.equal(built.summary.thresholds.psnLossOfRightCurrentYear.exceeded, false);
  assert.equal(built.summary.thresholds.psnLossOfRightPriorYear?.exceeded, false);

  // Separate accounting split: 14.5M / 20M = 72.5% -> 72,500.00 of 100,000.00 shared expense
  const usnShare = built.summary.separateAccountingShares.find((s) => s.regimeCode === 'usn');
  assert.equal(usnShare?.sharePct, '72.5000');
  assert.equal(usnShare?.allocatedSharedExpense, '72500.00');
  assert.equal(built.summary.usnExpenseTotal, '72500.00');
  assert.equal(built.summary.usnTaxBase, '14427500.00');
});

test('Stage 4D.1 — NPD rules (4%/6%, resale block under 422-FZ) and CSV/JSON export safety', () => {
  assert.deepEqual(
    resolveNpdReceiptRule({ counterpartyType: 'individual', isResaleGoods: false }).ratePct,
    '4.00',
  );
  assert.deepEqual(
    resolveNpdReceiptRule({ counterpartyType: 'legal_entity', isResaleGoods: false }).ratePct,
    '6.00',
  );
  assert.equal(
    resolveNpdReceiptRule({ counterpartyType: 'individual', isResaleGoods: true }).initialStatus,
    'blocked_resale',
  );

  // Formula-injection neutralization while preserving negative money strings
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('-120.50'), '-120.50');

  const csv = formatTaxRegisterCsv({
    registerType: 'kudir_usn',
    formatVersion: 'ea-7-3-816-2024',
    periodCode: '2026-Q1',
    entries: [
      {
        entrySeq: 1,
        entryDate: '2026-02-01',
        docBasisText: 'Чек №1; копия',
        description: '=cmd',
        incomeAmount: '1500.00',
        expenseAmount: '0.00',
        pendingExpenseAmount: '0.00',
        allocationSharePct: null,
        deductibilityStatus: 'deductible',
      },
    ],
  });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /"Чек №1; копия"/);
  assert.match(csv, /'=cmd/);

  const json = formatTaxRegisterJson({
    registerType: 'kudir_usn',
    formatVersion: 'ea-7-3-816-2024',
    periodCode: '2026-Q1',
    dateFrom: '2026-01-01',
    dateTo: '2026-03-31',
    totals: { incomeTotal: '1500.00' },
    entries: [],
  });
  assert.equal(JSON.parse(json).registerType, 'kudir_usn');
});

test('Stage 4D.1 — Zod contracts validate periods, manual events and NPD payloads', () => {
  assert.throws(() =>
    createTaxPeriodSchema.parse({
      periodType: 'quarter',
      periodCode: '2026-Q1',
      dateFrom: '2026-03-31',
      dateTo: '2026-01-01',
    }),
  );
  assert.ok(
    lockOrReopenTaxPeriodSchema.parse({ action: 'reopen', reason: 'Исправление ошибки' }),
  );
  assert.ok(
    createNpdIncomeReceiptSchema.parse({
      sourceDocumentType: 'sale',
      sourceDocumentId: '00000000-0000-4000-8000-000000000001',
      counterpartyType: 'ip',
      operationAmount: '500.00',
      paymentDate: '2026-05-01',
    }),
  );
  assert.ok(
    createManualTaxEventSchema.parse({
      eventType: 'income_reversal',
      operationDate: '2026-05-01T10:00:00Z',
      amount: '100.00',
      taxRegimeId: '00000000-0000-4000-8000-000000000001',
      taxRegimeVersionId: '00000000-0000-4000-8000-000000000002',
      sourceDocumentId: '00000000-0000-4000-8000-000000000003',
      reason: 'Возврат аванса покупателю',
      idempotencyKey: 'manual-rev-1',
    }),
  );
});
