import { sql } from 'drizzle-orm';
import type {
  CashflowGranularity,
  CashflowReportDto,
  FinanceOverviewDto,
  FinancialAccountType,
  FinancialCounterpartyType,
  FinancialEntryType,
  FinancialValuationStatus,
  ManagementProfitLossDto,
  PaymentDirection,
} from '../../../../shared/finance-stage4c.ts';
import { db } from '../../infrastructure/database/pool.ts';
import { canViewCostPrices } from '../../services/products.service.ts';
import {
  buildCashflowReport,
  buildManagementProfitLoss,
  formatCentsToMoney,
  parseMoneyToCents,
  type CashflowAccountInput,
  type CashflowPaymentInput,
  type PnlManagementEntryInput,
  type PnlReturnFactInput,
  type PnlSaleFactInput,
} from './finance-math.ts';
import {
  computeOverdueInfoForTimezone,
  formatDateBucketInTimezone,
  getDefaultFinanceDateRangeForTimezone,
  resolveStoreDateRangeUtcBounds,
  resolveStoreTimezone,
} from './finance-timezone.ts';
import {
  isIsoDateString,
  normalizeSqlRows,
  type FinanceActorContext,
} from './finance.types.ts';

/* ============================================================================
 * Stage 4C — Cash Flow (ДДС), Management P&L & Finance Overview Services
 * Strictly accounting_scope = 'management' (BR-050, BR-054, BR-055, BR-057, BR-058).
 * ============================================================================ */

export interface CashflowQueryFilters {
  dateFrom?: string;
  dateTo?: string;
  granularity?: CashflowGranularity;
  accountId?: string;
  categoryId?: string;
  counterpartyType?: FinancialCounterpartyType;
  direction?: PaymentDirection;
}

export async function getCashflowReportService(
  filters: CashflowQueryFilters = {},
): Promise<CashflowReportDto> {
  const timezone = await resolveStoreTimezone(db);
  const def = getDefaultFinanceDateRangeForTimezone(timezone);
  const dateFrom = isIsoDateString(filters.dateFrom) ? filters.dateFrom : def.dateFrom;
  const dateTo = isIsoDateString(filters.dateTo) ? filters.dateTo : def.dateTo;
  const granularity: CashflowGranularity = filters.granularity === 'month' ? 'month' : 'day';

  // Compute exact UTC boundaries for [dateFrom 00:00:00, dateTo+1 00:00:00) in store timezone via Postgres AT TIME ZONE
  const bounds = await resolveStoreDateRangeUtcBounds(db, timezone, dateFrom, dateTo);
  const startUtc = bounds.startUtc!;
  const endUtc = bounds.endUtcExclusive!;

  // 1. Load accounts (filtered by accountId if specified)
  const accConds = [sql`1 = 1`];
  if (filters.accountId) {
    accConds.push(sql`fa.id = ${filters.accountId}::uuid`);
  }
  const accRows = normalizeSqlRows<{
    id: string;
    name: string;
    account_type: FinancialAccountType;
    opening_balance: string;
  }>(
    await db.execute(sql`
      SELECT id, name, account_type, opening_balance::text AS opening_balance
      FROM financial_accounts fa
      WHERE ${sql.join(accConds, sql` AND `)}
      ORDER BY fa.is_active DESC, fa.account_type ASC, fa.name ASC
    `),
  );

  const accounts: CashflowAccountInput[] = accRows.map((a) => ({
    id: a.id,
    name: a.name,
    accountType: a.account_type,
    openingBalanceCents: parseMoneyToCents(a.opening_balance, 'opening_balance'),
  }));

  // 2. Prior posted payments strictly before startUtc (to compute true opening balance at dateFrom)
  const priorRows = normalizeSqlRows<{
    id: string;
    direction: PaymentDirection;
    status: 'posted';
    account_id: string;
    to_account_id: string | null;
    amount: string;
    payment_date: string | Date;
    category_id: string | null;
    category_code: string | null;
    category_name: string | null;
  }>(
    await db.execute(sql`
      SELECT
        p.id,
        p.direction,
        p.status,
        p.account_id,
        p.to_account_id,
        p.amount::text AS amount,
        p.payment_date,
        p.category_id,
        fc.code AS category_code,
        fc.name AS category_name
      FROM payments p
      LEFT JOIN financial_categories fc ON fc.id = p.category_id
      WHERE p.status = 'posted'
        AND p.payment_date < ${startUtc}::timestamptz
    `),
  );

  const priorPostedPayments: CashflowPaymentInput[] = priorRows.map((p) => ({
    id: p.id,
    direction: p.direction,
    status: 'posted',
    accountId: p.account_id,
    toAccountId: p.to_account_id,
    amountCents: parseMoneyToCents(p.amount, 'amount'),
    paymentDateIso: new Date(p.payment_date).toISOString(),
    bucketKey: formatDateBucketInTimezone(p.payment_date, timezone, granularity),
    categoryId: p.category_id,
    categoryCode: p.category_code,
    categoryName: p.category_name,
  }));

  // 3. Period posted payments strictly inside [startUtc, endUtc)
  const periodConds = [
    sql`p.status = 'posted'`,
    sql`p.payment_date >= ${startUtc}::timestamptz`,
    sql`p.payment_date < ${endUtc}::timestamptz`,
  ];
  if (filters.accountId) {
    periodConds.push(
      sql`(p.account_id = ${filters.accountId}::uuid OR p.to_account_id = ${filters.accountId}::uuid)`,
    );
  }
  if (filters.categoryId) {
    periodConds.push(sql`p.category_id = ${filters.categoryId}::uuid`);
  }
  if (filters.counterpartyType) {
    periodConds.push(sql`p.counterparty_type = ${filters.counterpartyType}`);
  }
  if (filters.direction) {
    periodConds.push(sql`p.direction = ${filters.direction}`);
  }

  const periodRows = normalizeSqlRows<{
    id: string;
    direction: PaymentDirection;
    status: 'posted';
    account_id: string;
    to_account_id: string | null;
    amount: string;
    payment_date: string | Date;
    category_id: string | null;
    category_code: string | null;
    category_name: string | null;
  }>(
    await db.execute(sql`
      SELECT
        p.id,
        p.direction,
        p.status,
        p.account_id,
        p.to_account_id,
        p.amount::text AS amount,
        p.payment_date,
        p.category_id,
        fc.code AS category_code,
        fc.name AS category_name
      FROM payments p
      LEFT JOIN financial_categories fc ON fc.id = p.category_id
      WHERE ${sql.join(periodConds, sql` AND `)}
      ORDER BY p.payment_date ASC
    `),
  );

  const periodPostedPayments: CashflowPaymentInput[] = periodRows.map((p) => ({
    id: p.id,
    direction: p.direction,
    status: 'posted',
    accountId: p.account_id,
    toAccountId: p.to_account_id,
    amountCents: parseMoneyToCents(p.amount, 'amount'),
    paymentDateIso: new Date(p.payment_date).toISOString(),
    bucketKey: formatDateBucketInTimezone(p.payment_date, timezone, granularity),
    categoryId: p.category_id,
    categoryCode: p.category_code,
    categoryName: p.category_name,
  }));

  return buildCashflowReport({
    dateFrom,
    dateTo,
    granularity,
    currency: 'RUB',
    accounts,
    priorPostedPayments,
    periodPostedPayments,
  });
}

/* -------------------------------------------------------------------------- */
/* Management P&L Service (strictly accounting_scope = 'management')          */
/* -------------------------------------------------------------------------- */

export interface ProfitLossQueryFilters {
  dateFrom?: string;
  dateTo?: string;
  source?: 'all' | 'erp' | 'cloudshop';
}

export async function getManagementProfitLossService(
  actor: FinanceActorContext,
  filters: ProfitLossQueryFilters = {},
): Promise<ManagementProfitLossDto> {
  const timezone = await resolveStoreTimezone(db);
  const def = getDefaultFinanceDateRangeForTimezone(timezone);
  const dateFrom = isIsoDateString(filters.dateFrom) ? filters.dateFrom : def.dateFrom;
  const dateTo = isIsoDateString(filters.dateTo) ? filters.dateTo : def.dateTo;
  const sourceFilter = filters.source === 'erp' || filters.source === 'cloudshop' ? filters.source : 'all';
  const costVisible = canViewCostPrices(actor.permissions);

  const bounds = await resolveStoreDateRangeUtcBounds(db, timezone, dateFrom, dateTo);
  const startUtc = bounds.startUtc!;
  const endUtc = bounds.endUtcExclusive!;

  // 1. Posted sales in period (reuses existing FIFO total_cost & cost_completeness; NULL stays NULL)
  const saleConds = [
    sql`s.status = 'posted'`,
    sql`s.sold_at >= ${startUtc}::timestamptz`,
    sql`s.sold_at < ${endUtc}::timestamptz`,
  ];
  if (sourceFilter !== 'all') {
    saleConds.push(sql`s.source = ${sourceFilter}`);
  }

  const saleRows = normalizeSqlRows<{
    id: string;
    source: 'erp' | 'cloudshop';
    total_amount: string;
    total_cost: string | null;
    cost_completeness: 'full' | 'partial' | 'missing';
  }>(
    await db.execute(sql`
      SELECT
        s.id,
        s.source,
        s.total_amount::text AS total_amount,
        s.total_cost::text AS total_cost,
        s.cost_completeness
      FROM sales s
      WHERE ${sql.join(saleConds, sql` AND `)}
    `),
  );

  const salesFacts: PnlSaleFactInput[] = saleRows.map((s) => ({
    id: s.id,
    source: s.source,
    totalAmountCents: parseMoneyToCents(s.total_amount, 'sale.total_amount'),
    totalCostCents: s.total_cost !== null ? parseMoneyToCents(s.total_cost, 'sale.total_cost') : null,
    costCompleteness: s.cost_completeness,
  }));

  // 2. Posted customer returns in period
  const retConds = [
    sql`r.status = 'posted'`,
    sql`r.return_type = 'customer_return'`,
    sql`r.returned_at >= ${startUtc}::timestamptz`,
    sql`r.returned_at < ${endUtc}::timestamptz`,
  ];
  if (sourceFilter !== 'all') {
    retConds.push(sql`r.source = ${sourceFilter}`);
  }

  const retRows = normalizeSqlRows<{
    id: string;
    source: 'erp' | 'cloudshop';
    total_amount: string;
    total_cost: string | null;
    cost_completeness: 'full' | 'partial' | 'missing';
  }>(
    await db.execute(sql`
      SELECT
        r.id,
        r.source,
        r.total_amount::text AS total_amount,
        r.total_cost::text AS total_cost,
        r.cost_completeness
      FROM returns r
      WHERE ${sql.join(retConds, sql` AND `)}
    `),
  );

  const returnFacts: PnlReturnFactInput[] = retRows.map((r) => ({
    id: r.id,
    source: r.source,
    totalAmountCents: parseMoneyToCents(r.total_amount, 'return.total_amount'),
    totalCostCents: r.total_cost !== null ? parseMoneyToCents(r.total_cost, 'return.total_cost') : null,
    costCompleteness: r.cost_completeness,
  }));

  // 3. Management entries (strictly accounting_scope = 'management')
  const entryConds = [
    sql`fe.accounting_scope = 'management'`,
    sql`fe.entry_date >= ${startUtc}::timestamptz`,
    sql`fe.entry_date < ${endUtc}::timestamptz`,
  ];
  if (sourceFilter !== 'all') {
    entryConds.push(sql`fe.source = ${sourceFilter}`);
  }

  const entryRows = normalizeSqlRows<{
    id: string;
    entry_type: FinancialEntryType;
    valuation_status: FinancialValuationStatus;
    amount: string;
    category_id: string | null;
    category_name: string | null;
  }>(
    await db.execute(sql`
      SELECT
        fe.id,
        fe.entry_type,
        fe.valuation_status,
        fe.amount::text AS amount,
        fe.category_id,
        fc.name AS category_name
      FROM financial_entries fe
      LEFT JOIN financial_categories fc ON fc.id = fe.category_id
      WHERE ${sql.join(entryConds, sql` AND `)}
    `),
  );

  const managementEntries: PnlManagementEntryInput[] = entryRows.map((e) => ({
    id: e.id,
    entryType: e.entry_type,
    valuationStatus: e.valuation_status,
    amountCents: parseMoneyToCents(e.amount, 'entry.amount'),
    categoryId: e.category_id,
    categoryName: e.category_name,
  }));

  return buildManagementProfitLoss({
    dateFrom,
    dateTo,
    currency: 'RUB',
    costVisible,
    salesFacts,
    returnFacts,
    managementEntries,
  });
}

/* -------------------------------------------------------------------------- */
/* Finance Overview (Executive Summary Tab)                                   */
/* -------------------------------------------------------------------------- */

export async function getFinanceOverviewService(
  actor: FinanceActorContext,
  filters: { dateFrom?: string; dateTo?: string } = {},
): Promise<FinanceOverviewDto> {
  const timezone = await resolveStoreTimezone(db);
  const def = getDefaultFinanceDateRangeForTimezone(timezone);
  const dateFrom = isIsoDateString(filters.dateFrom) ? filters.dateFrom : def.dateFrom;
  const dateTo = isIsoDateString(filters.dateTo) ? filters.dateTo : def.dateTo;

  const [accountsRows, cashflow, pnl, obligationsRows, unsettledPosRows] = await Promise.all([
    db.execute(sql`
      SELECT id, name, account_type, current_balance::text AS current_balance
      FROM financial_accounts
      WHERE is_active = TRUE
      ORDER BY account_type ASC, name ASC
    `),
    getCashflowReportService({ dateFrom, dateTo, granularity: 'day' }),
    getManagementProfitLossService(actor, { dateFrom, dateTo, source: 'all' }),
    db.execute(sql`
      SELECT
        obligation_type,
        amount_total::text AS amount_total,
        amount_settled::text AS amount_settled,
        due_date,
        status
      FROM financial_obligations
      WHERE status IN ('open', 'partially_settled')
    `),
    db
      .execute(sql`
        SELECT COUNT(*)::text AS cnt
        FROM pos_payment_transactions ptx
        LEFT JOIN payments p
          ON p.pos_payment_transaction_id = ptx.id
         AND p.status <> 'cancelled'
        WHERE p.id IS NULL
      `)
      .catch(() => ({ rows: [{ cnt: '0' }] })),
  ]);

  const activeAccounts = normalizeSqlRows<{
    id: string;
    name: string;
    account_type: FinancialAccountType;
    current_balance: string;
  }>(accountsRows);

  let totalCashCents = 0n;
  const accountsSummary = activeAccounts.map((a) => {
    const bal = parseMoneyToCents(a.current_balance, 'current_balance');
    totalCashCents += bal;
    return {
      id: a.id,
      name: a.name,
      accountType: a.account_type,
      currentBalance: formatCentsToMoney(bal),
    };
  });

  const openObls = normalizeSqlRows<{
    obligation_type: string;
    amount_total: string;
    amount_settled: string;
    due_date: string | Date | null;
    status: string;
  }>(obligationsRows);

  let receivablesCents = 0n;
  let payablesCents = 0n;
  let prepaymentsCents = 0n;
  let overdueReceivablesCents = 0n;
  let overduePayablesCents = 0n;
  let overdueCount = 0;

  const now = new Date();

  for (const o of openObls) {
    const rem =
      parseMoneyToCents(o.amount_total, 'amount_total') -
      parseMoneyToCents(o.amount_settled, 'amount_settled');
    if (rem <= 0n) continue;

    const dueStr = o.due_date
      ? o.due_date instanceof Date
        ? o.due_date.toISOString().slice(0, 10)
        : String(o.due_date).slice(0, 10)
      : null;
    const { isOverdue } = computeOverdueInfoForTimezone(dueStr, o.status, timezone, now);

    if (
      o.obligation_type === 'customer_receivable' ||
      o.obligation_type === 'supplier_refund_receivable'
    ) {
      receivablesCents += rem;
      if (isOverdue) {
        overdueReceivablesCents += rem;
        overdueCount += 1;
      }
    } else if (
      o.obligation_type === 'supplier_payable' ||
      o.obligation_type === 'third_party_expense_payable' ||
      o.obligation_type === 'customer_refund_payable'
    ) {
      payablesCents += rem;
      if (isOverdue) {
        overduePayablesCents += rem;
        overdueCount += 1;
      }
    } else if (o.obligation_type === 'customer_prepayment') {
      prepaymentsCents += rem;
    }
  }

  const unsettledPosTxCount = Number(
    normalizeSqlRows<{ cnt: string }>(unsettledPosRows)[0]?.cnt ?? 0,
  );

  return {
    dateFrom,
    dateTo,
    currency: 'RUB',
    costVisible: pnl.costVisible,
    totalCashBalance: formatCentsToMoney(totalCashCents),
    accountsCount: accountsSummary.length,
    accountsSummary,
    periodInflow: cashflow.totalInflow,
    periodOutflow: cashflow.totalOutflow,
    periodNetCashflow: cashflow.netCashflow,
    receivablesTotal: formatCentsToMoney(receivablesCents),
    payablesTotal: formatCentsToMoney(payablesCents),
    customerPrepaymentsTotal: formatCentsToMoney(prepaymentsCents),
    overdueReceivablesTotal: formatCentsToMoney(overdueReceivablesCents),
    overduePayablesTotal: formatCentsToMoney(overduePayablesCents),
    overdueCount,
    periodNetRevenue: pnl.netRevenue,
    periodFactualCogs: pnl.factualFifoCogs,
    periodGrossProfit: pnl.grossProfit,
    periodGrossMarginPct: pnl.grossMarginPct,
    periodAcquiringFeesFactual: pnl.acquiringFeesFactual,
    periodAcquiringFeesEstimated: pnl.acquiringFeesEstimated,
    periodOperatingExpenses: pnl.operatingExpenses,
    unsettledPosTxCount,
    hasIncompleteCost: pnl.costCoverage.hasIncompleteCost,
    taxNotice: pnl.taxNotice,
  };
}
