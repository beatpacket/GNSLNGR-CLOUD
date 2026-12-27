import { sql } from 'drizzle-orm';
import type { AuthUser } from '../../../../shared/index.ts';
import {
  ALL_WIDGET_IDS,
  DASHBOARD_CATEGORY_PALETTE,
  ORG_DASHBOARD_SETTINGS_KEY,
  WIDGET_REGISTRY,
  canUserViewDashboardCost,
  computeEffectiveWidgetVisibility,
  hasWidgetRbacAccess,
  type DashboardCategoryColorKey,
  type DashboardCategoryMetaDto,
  type DashboardKpiFinanceDto,
  type DashboardKpiReturnsDto,
  type DashboardKpiSuppliesDto,
  type DashboardKpiWarehouseDto,
  type DashboardPeriodKey,
  type DashboardPosReceiptItemDto,
  type DashboardPosReceiptStatus,
  type DashboardPosSummaryResponse,
  type DashboardPreferences,
  type DashboardSalesBucketDto,
  type DashboardSalesResponse,
  type DashboardSettingsResponse,
  type DashboardSummaryResponse,
  type DashboardWidgetId,
} from '../../../../shared/dashboard.ts';
import { db } from '../../infrastructure/database/pool.ts';
import { writeAuditLog } from '../../repositories/audit.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  computePercentageStr,
  formatCentsToMoney,
  parseMoneyToCents,
} from '../finance/finance-math.ts';
import {
  computeOverdueInfoForTimezone,
  formatCalendarDateInTimezone,
  resolveStoreDateRangeUtcBounds,
  resolveStoreTimezone,
} from '../finance/finance-timezone.ts';
import { normalizeSqlRows } from '../finance/finance.types.ts';

const MONTH_SHORT_RU = [
  'Янв',
  'Фев',
  'Мар',
  'Апр',
  'Май',
  'Июн',
  'Июл',
  'Авг',
  'Сен',
  'Окт',
  'Ноя',
  'Дек',
];
const MONTH_GENITIVE_RU = [
  'янв',
  'фев',
  'мар',
  'апр',
  'май',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
];
const MONTH_FULL_RU = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];

function formatClockInTz(isoOrDate: string | Date, timezone: string): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(ms)) return isoDate;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function parseBooleanMap(raw: unknown): Partial<Record<DashboardWidgetId, boolean>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const allowed = new Set<string>(ALL_WIDGET_IDS);
  const out: Partial<Record<DashboardWidgetId, boolean>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (allowed.has(k) && typeof v === 'boolean') {
      out[k as DashboardWidgetId] = v;
    }
  }
  return out;
}

function parseWidgetOrder(raw: unknown): DashboardWidgetId[] {
  if (!Array.isArray(raw)) return [...ALL_WIDGET_IDS];
  const allowed = new Set<string>(ALL_WIDGET_IDS);
  const seen = new Set<string>();
  const out: DashboardWidgetId[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && allowed.has(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item as DashboardWidgetId);
    }
  }
  for (const id of ALL_WIDGET_IDS) {
    if (!seen.has(id)) out.push(id);
  }
  return out;
}

function parsePreferences(raw: unknown): DashboardPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const prefs: DashboardPreferences = {};
  if (
    obj.defaultPeriod === 'week' ||
    obj.defaultPeriod === 'month' ||
    obj.defaultPeriod === 'year' ||
    obj.defaultPeriod === 'custom'
  ) {
    prefs.defaultPeriod = obj.defaultPeriod;
  }
  if (typeof obj.showBarLabels === 'boolean') {
    prefs.showBarLabels = obj.showBarLabels;
  }
  if (Array.isArray(obj.hiddenMetrics)) {
    const validMetrics = new Set(['gross', 'net', 'profit', 'margin', 'avg_check', 'returns']);
    prefs.hiddenMetrics = obj.hiddenMetrics.filter(
      (m): m is 'gross' | 'net' | 'profit' | 'margin' | 'avg_check' | 'returns' =>
        typeof m === 'string' && validMetrics.has(m),
    );
  }
  if (typeof obj.maxCategories === 'number' && Number.isInteger(obj.maxCategories)) {
    prefs.maxCategories = Math.min(10, Math.max(3, obj.maxCategories));
  }
  if (Array.isArray(obj.hiddenCategoryIds)) {
    prefs.hiddenCategoryIds = obj.hiddenCategoryIds
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 80)
      .slice(0, 50);
  }
  if (typeof obj.includePreCutoverTests === 'boolean') {
    prefs.includePreCutoverTests = obj.includePreCutoverTests;
  }
  if (Array.isArray(obj.hiddenQuickActions)) {
    const validActions = new Set([
      'missed-demand',
      'receive',
      'return',
      'write-off',
      'ship',
      'sale',
      'create-product',
    ]);
    prefs.hiddenQuickActions = obj.hiddenQuickActions.filter(
      (
        a,
      ): a is
        | 'missed-demand'
        | 'receive'
        | 'return'
        | 'write-off'
        | 'ship'
        | 'sale'
        | 'create-product' => typeof a === 'string' && validActions.has(a),
    );
  }
  return prefs;
}

function toCentsSafe(raw: string | number | null | undefined): bigint {
  if (raw == null) return 0n;
  const s = typeof raw === 'number' ? raw.toFixed(2) : String(raw).trim();
  if (!s) return 0n;
  // Handle possible extra decimals from SQL numeric multiplications by rounding half-up to 2dp
  const neg = s.startsWith('-');
  const unsigned = neg ? s.slice(1) : s;
  const match = unsigned.match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return 0n;
  const intPart = BigInt(match[1] ?? '0');
  const fracRaw = match[2] ?? '';
  if (fracRaw.length <= 2) {
    const cents = intPart * 100n + BigInt(fracRaw.padEnd(2, '0'));
    return neg ? -cents : cents;
  }
  const base = intPart * 100n + BigInt(fracRaw.slice(0, 2));
  const roundUp = Number(fracRaw[2]) >= 5 ? 1n : 0n;
  const cents = base + roundUp;
  return neg ? -cents : cents;
}

function formatQtyTrimmed(raw: string | number | null | undefined): string {
  const num = Number(raw ?? 0);
  if (!Number.isFinite(num)) return '0';
  return num.toFixed(3).replace(/\.?0+$/, '') || '0';
}

/* -------------------------------------------------------------------------- */
/* Settings Services (3-tier: systemDefault → orgConfig → userConfig)         */
/* -------------------------------------------------------------------------- */

export async function getDashboardSettingsService(
  actor: AuthUser,
): Promise<DashboardSettingsResponse> {
  const [userRes, orgRes] = await Promise.all([
    db.execute(sql`
      SELECT widget_visibility, widget_order, preferences, version
      FROM user_dashboard_settings
      WHERE user_id = ${actor.id}
      LIMIT 1
    `),
    db.execute(sql`
      SELECT value
      FROM system_settings
      WHERE key = ${ORG_DASHBOARD_SETTINGS_KEY}
      LIMIT 1
    `),
  ]);

  const userRow = normalizeSqlRows<{
    widget_visibility: unknown;
    widget_order: unknown;
    preferences: unknown;
    version: number;
  }>(userRes)[0];

  const orgRow = normalizeSqlRows<{ value: unknown }>(orgRes)[0];
  const orgValueObj =
    orgRow?.value && typeof orgRow.value === 'object' && !Array.isArray(orgRow.value)
      ? (orgRow.value as Record<string, unknown>)
      : {};

  const orgConfig = parseBooleanMap(orgValueObj.widgetVisibility ?? orgValueObj);
  const userConfig = parseBooleanMap(userRow?.widget_visibility);
  const widgetOrder = parseWidgetOrder(userRow?.widget_order);
  const preferences = parsePreferences(userRow?.preferences);
  const widgetVisibility = computeEffectiveWidgetVisibility({
    permissions: actor.permissions,
    orgConfig,
    userConfig,
  });

  const rbacAllowed = {} as Record<DashboardWidgetId, boolean>;
  for (const w of WIDGET_REGISTRY) {
    rbacAllowed[w.id] = hasWidgetRbacAccess(w, actor.permissions);
  }

  return {
    widgetVisibility,
    userConfig,
    orgConfig,
    widgetOrder,
    preferences,
    version: Number(userRow?.version ?? 1),
    canManageOrgDefaults: actor.permissions.includes('settings.manage'),
    rbacAllowed,
    costVisible: canUserViewDashboardCost(actor.permissions),
  };
}

export async function patchDashboardSettingsService(params: {
  actor: AuthUser;
  widgetVisibility?: Record<string, boolean>;
  widgetOrder?: DashboardWidgetId[];
  preferences?: DashboardPreferences;
  expectedVersion?: number;
  requestId?: string | null;
}): Promise<DashboardSettingsResponse> {
  const existingRows = normalizeSqlRows<{
    widget_visibility: unknown;
    widget_order: unknown;
    preferences: unknown;
    version: number;
  }>(
    await db.execute(sql`
      SELECT widget_visibility, widget_order, preferences, version
      FROM user_dashboard_settings
      WHERE user_id = ${params.actor.id}
      LIMIT 1
    `),
  );

  const existing = existingRows[0];
  if (existing && params.expectedVersion !== undefined && existing.version !== params.expectedVersion) {
    throw new AppError(
      409,
      'SETTINGS_VERSION_CONFLICT',
      'Настройки дашборда были изменены на другом устройстве. Обновите страницу и повторите сохранение.',
    );
  }

  const nextVisibility: Partial<Record<DashboardWidgetId, boolean>> = {
    ...parseBooleanMap(existing?.widget_visibility),
    ...(params.widgetVisibility ? parseBooleanMap(params.widgetVisibility) : {}),
  };
  const nextOrder = params.widgetOrder
    ? parseWidgetOrder(params.widgetOrder)
    : parseWidgetOrder(existing?.widget_order);
  const nextPrefs: DashboardPreferences = {
    ...parsePreferences(existing?.preferences),
    ...(params.preferences ?? {}),
  };
  const nextVersion = existing ? Number(existing.version) + 1 : 1;

  await db.execute(sql`
    INSERT INTO user_dashboard_settings (
      user_id, widget_visibility, widget_order, preferences, version, updated_at
    )
    VALUES (
      ${params.actor.id},
      ${JSON.stringify(nextVisibility)}::jsonb,
      ${JSON.stringify(nextOrder)}::jsonb,
      ${JSON.stringify(nextPrefs)}::jsonb,
      ${nextVersion},
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      widget_visibility = EXCLUDED.widget_visibility,
      widget_order = EXCLUDED.widget_order,
      preferences = EXCLUDED.preferences,
      version = EXCLUDED.version,
      updated_at = now()
  `);

  await writeAuditLog({
    actorUserId: params.actor.id,
    source: 'api',
    action: 'dashboard.settings.update',
    entityType: 'user_dashboard_settings',
    entityId: params.actor.id,
    newValues: {
      widgetVisibility: nextVisibility,
      preferences: nextPrefs,
      version: nextVersion,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return getDashboardSettingsService(params.actor);
}

export async function patchOrgDashboardSettingsService(params: {
  actor: AuthUser;
  widgetVisibility: Record<string, boolean>;
  requestId?: string | null;
}): Promise<DashboardSettingsResponse> {
  if (!params.actor.permissions.includes('settings.manage')) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для изменения настроек организации (settings.manage)');
  }

  const sanitized = parseBooleanMap(params.widgetVisibility);
  const existingOrg = normalizeSqlRows<{ value: unknown }>(
    await db.execute(sql`
      SELECT value FROM system_settings WHERE key = ${ORG_DASHBOARD_SETTINGS_KEY} LIMIT 1
    `),
  )[0];
  const prevMap =
    existingOrg?.value && typeof existingOrg.value === 'object' && !Array.isArray(existingOrg.value)
      ? parseBooleanMap((existingOrg.value as Record<string, unknown>).widgetVisibility ?? existingOrg.value)
      : {};
  const merged = { ...prevMap, ...sanitized };

  await db.execute(sql`
    INSERT INTO system_settings (key, value, description, updated_by_user_id, updated_at)
    VALUES (
      ${ORG_DASHBOARD_SETTINGS_KEY},
      ${JSON.stringify({ widgetVisibility: merged })}::jsonb,
      'Видимость виджетов главной страницы по умолчанию для организации (Stage 4C.2)',
      ${params.actor.id},
      now()
    )
    ON CONFLICT (key) DO UPDATE SET
      value = EXCLUDED.value,
      updated_by_user_id = EXCLUDED.updated_by_user_id,
      updated_at = now()
  `);

  await writeAuditLog({
    actorUserId: params.actor.id,
    source: 'api',
    action: 'dashboard.org_settings.update',
    entityType: 'system_settings',
    oldValues: prevMap,
    newValues: merged,
    result: 'success',
    requestId: params.requestId,
  });

  return getDashboardSettingsService(params.actor);
}

/* -------------------------------------------------------------------------- */
/* Summary KPIs (ПОСТАВКИ, СКЛАД, ВОЗВРАТЫ, ФИНАНСЫ)                          */
/* -------------------------------------------------------------------------- */

async function querySuppliesKpi(): Promise<DashboardKpiSuppliesDto> {
  const [ordersRes, itemsRes] = await Promise.all([
    db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE status = 'open')::int AS open_orders_count,
        COUNT(*) FILTER (WHERE status = 'partial')::int AS partial_orders_count
      FROM purchase_orders
      WHERE status IN ('open', 'partial')
        AND is_pre_cutover_test = FALSE
    `),
    db.execute(sql`
      SELECT
        COALESCE(SUM(GREATEST(poi.ordered_qty - poi.received_qty, 0)), 0)::text AS remaining_qty,
        COALESCE(SUM(GREATEST(poi.ordered_qty - poi.received_qty, 0) * poi.unit_price), 0)::text AS remaining_amount
      FROM purchase_order_items poi
      INNER JOIN purchase_orders po ON po.id = poi.order_id
      WHERE po.status IN ('open', 'partial')
        AND po.is_pre_cutover_test = FALSE
    `),
  ]);

  const o = normalizeSqlRows<{ open_orders_count: number; partial_orders_count: number }>(ordersRes)[0];
  const i = normalizeSqlRows<{ remaining_qty: string; remaining_amount: string }>(itemsRes)[0];

  return {
    openOrdersCount: Number(o?.open_orders_count ?? 0),
    partialOrdersCount: Number(o?.partial_orders_count ?? 0),
    totalRemainingQty: formatQtyTrimmed(i?.remaining_qty),
    totalRemainingAmount: formatCentsToMoney(toCentsSafe(i?.remaining_amount)),
  };
}

async function queryWarehouseKpi(costVisible: boolean): Promise<DashboardKpiWarehouseDto> {
  const [balanceRes, fifoRes] = await Promise.all([
    db.execute(sql`
      WITH agg AS (
        SELECT
          ib.product_id,
          SUM(ib.physical_qty) AS phys_qty,
          BOOL_OR(ib.external_sync_status <> 'ok') AS has_sync_issue
        FROM inventory_balances ib
        GROUP BY ib.product_id
      )
      SELECT
        COUNT(*) FILTER (WHERE agg.phys_qty > 0)::int AS total_sku_with_stock,
        COUNT(*) FILTER (WHERE agg.has_sync_issue)::int AS stock_unknown_count,
        COALESCE(
          SUM(
            CASE WHEN agg.phys_qty > 0 AND p.retail_price > 0
              THEN agg.phys_qty * p.retail_price
              ELSE 0
            END
          ),
          0
        )::text AS retail_valuation,
        COUNT(*) FILTER (WHERE agg.phys_qty > 0 AND p.retail_price <= 0)::int AS retail_unvalued_sku_count,
        COALESCE(SUM(CASE WHEN agg.phys_qty > 0 THEN agg.phys_qty ELSE 0 END), 0)::text AS total_phys_qty
      FROM agg
      INNER JOIN products p ON p.id = agg.product_id
    `),
    costVisible
      ? db.execute(sql`
          WITH layer_by_prod AS (
            SELECT
              product_id,
              SUM(CASE WHEN cost_source <> 'unknown' THEN remaining_qty ELSE 0 END) AS valued_qty,
              SUM(CASE WHEN cost_source <> 'unknown' THEN remaining_qty * unit_cost ELSE 0 END) AS valued_amount,
              COUNT(*) FILTER (WHERE cost_source = 'unknown' AND remaining_qty > 0)::int AS unknown_layer_count
            FROM inventory_cost_layers
            WHERE remaining_qty > 0
              AND is_voided = FALSE
              AND is_closed = FALSE
              AND is_pre_cutover_test = FALSE
            GROUP BY product_id
          ),
          phys_by_prod AS (
            SELECT product_id, SUM(physical_qty) AS phys_qty
            FROM inventory_balances
            GROUP BY product_id
            HAVING SUM(physical_qty) > 0
          )
          SELECT
            COALESCE(SUM(lbp.valued_amount), 0)::text AS fifo_valuation,
            COALESCE(SUM(lbp.valued_qty), 0)::text AS fifo_valued_qty,
            COALESCE(SUM(GREATEST(pbp.phys_qty - COALESCE(lbp.valued_qty, 0), 0)), 0)::text AS fifo_unvalued_qty,
            COUNT(*) FILTER (WHERE pbp.phys_qty > COALESCE(lbp.valued_qty, 0))::int AS fifo_unvalued_sku_count,
            COALESCE(SUM(COALESCE(lbp.unknown_layer_count, 0)), 0)::int AS unknown_cost_layer_count,
            COALESCE(
              SUM(
                COALESCE(lbp.valued_amount, 0) +
                CASE
                  WHEN pbp.phys_qty > COALESCE(lbp.valued_qty, 0)
                    AND COALESCE(NULLIF(p.last_purchase_price, 0), NULLIF(p.last_cost, 0), 0) > 0
                  THEN (pbp.phys_qty - COALESCE(lbp.valued_qty, 0))
                    * COALESCE(NULLIF(p.last_purchase_price, 0), NULLIF(p.last_cost, 0))
                  ELSE 0
                END
              ),
              0
            )::text AS estimated_purchase_valuation,
            COALESCE(
              SUM(
                CASE
                  WHEN pbp.phys_qty > COALESCE(lbp.valued_qty, 0)
                    AND COALESCE(NULLIF(p.last_purchase_price, 0), NULLIF(p.last_cost, 0), 0) > 0
                  THEN (pbp.phys_qty - COALESCE(lbp.valued_qty, 0))
                    * COALESCE(NULLIF(p.last_purchase_price, 0), NULLIF(p.last_cost, 0))
                  ELSE 0
                END
              ),
              0
            )::text AS estimated_purchase_from_ref_valuation,
            COUNT(*) FILTER (
              WHERE COALESCE(lbp.valued_qty, 0) > 0
                OR COALESCE(NULLIF(p.last_purchase_price, 0), NULLIF(p.last_cost, 0), 0) > 0
            )::int AS estimated_purchase_valued_sku_count,
            COUNT(*) FILTER (
              WHERE pbp.phys_qty > COALESCE(lbp.valued_qty, 0)
                AND COALESCE(NULLIF(p.last_purchase_price, 0), NULLIF(p.last_cost, 0), 0) <= 0
            )::int AS estimated_purchase_unvalued_sku_count
          FROM phys_by_prod pbp
          INNER JOIN products p ON p.id = pbp.product_id
          LEFT JOIN layer_by_prod lbp ON lbp.product_id = pbp.product_id
        `)
      : Promise.resolve(null),
  ]);

  const b = normalizeSqlRows<{
    total_sku_with_stock: number;
    stock_unknown_count: number;
    retail_valuation: string;
    retail_unvalued_sku_count: number;
  }>(balanceRes)[0];

  const f = fifoRes
    ? normalizeSqlRows<{
        fifo_valuation: string;
        fifo_valued_qty: string;
        fifo_unvalued_qty: string;
        fifo_unvalued_sku_count: number;
        unknown_cost_layer_count: number;
        estimated_purchase_valuation: string;
        estimated_purchase_from_ref_valuation: string;
        estimated_purchase_valued_sku_count: number;
        estimated_purchase_unvalued_sku_count: number;
      }>(fifoRes)[0]
    : undefined;

  return {
    totalSkuWithStock: Number(b?.total_sku_with_stock ?? 0),
    stockUnknownCount: Number(b?.stock_unknown_count ?? 0),
    retailValuation: formatCentsToMoney(toCentsSafe(b?.retail_valuation)),
    retailUnvaluedSkuCount: Number(b?.retail_unvalued_sku_count ?? 0),
    costVisible,
    fifoValuation: costVisible ? formatCentsToMoney(toCentsSafe(f?.fifo_valuation)) : null,
    fifoValuedQty: costVisible ? formatQtyTrimmed(f?.fifo_valued_qty) : null,
    fifoUnvaluedQty: costVisible ? formatQtyTrimmed(f?.fifo_unvalued_qty) : null,
    fifoUnvaluedSkuCount: costVisible ? Number(f?.fifo_unvalued_sku_count ?? 0) : null,
    unknownCostLayerCount: costVisible ? Number(f?.unknown_cost_layer_count ?? 0) : null,
    estimatedPurchaseValuation: costVisible
      ? formatCentsToMoney(toCentsSafe(f?.estimated_purchase_valuation))
      : null,
    estimatedPurchaseFromFifoValuation: costVisible
      ? formatCentsToMoney(toCentsSafe(f?.fifo_valuation))
      : null,
    estimatedPurchaseFromRefValuation: costVisible
      ? formatCentsToMoney(toCentsSafe(f?.estimated_purchase_from_ref_valuation))
      : null,
    estimatedPurchaseValuedSkuCount: costVisible
      ? Number(f?.estimated_purchase_valued_sku_count ?? 0)
      : null,
    estimatedPurchaseUnvaluedSkuCount: costVisible
      ? Number(f?.estimated_purchase_unvalued_sku_count ?? 0)
      : null,
  };
}

async function queryReturnsKpi(): Promise<DashboardKpiReturnsDto> {
  const res = await db.execute(sql`
    SELECT
      COUNT(*)::int AS unfinished_count,
      COUNT(*) FILTER (WHERE status = 'draft')::int AS draft_count,
      COUNT(*) FILTER (WHERE status = 'pending_review')::int AS pending_review_count,
      COALESCE(SUM(total_amount), 0)::text AS total_amount
    FROM returns
    WHERE return_type = 'customer_return'
      AND status IN ('draft', 'pending_review')
      AND is_pre_cutover_test = FALSE
  `);

  const row = normalizeSqlRows<{
    unfinished_count: number;
    draft_count: number;
    pending_review_count: number;
    total_amount: string;
  }>(res)[0];

  return {
    unfinishedCount: Number(row?.unfinished_count ?? 0),
    draftCount: Number(row?.draft_count ?? 0),
    pendingReviewCount: Number(row?.pending_review_count ?? 0),
    totalAmount: formatCentsToMoney(toCentsSafe(row?.total_amount)),
  };
}

async function queryFinanceKpi(timezone: string): Promise<DashboardKpiFinanceDto> {
  const res = await db.execute(sql`
    SELECT
      obligation_type,
      amount_total::text AS amount_total,
      amount_settled::text AS amount_settled,
      due_date,
      status
    FROM financial_obligations
    WHERE status IN ('open', 'partially_settled')
      AND is_pre_cutover_test = FALSE
  `);

  const rows = normalizeSqlRows<{
    obligation_type: string;
    amount_total: string;
    amount_settled: string;
    due_date: string | Date | null;
    status: string;
  }>(res);

  let receivablesCents = 0n;
  let payablesCents = 0n;
  let prepaymentsCents = 0n;
  let overdueReceivablesCents = 0n;
  let overduePayablesCents = 0n;
  let overdueCount = 0;
  let openObligationsCount = 0;
  const now = new Date();

  for (const o of rows) {
    const rem =
      parseMoneyToCents(o.amount_total, 'amount_total') -
      parseMoneyToCents(o.amount_settled, 'amount_settled');
    if (rem <= 0n) continue;
    openObligationsCount += 1;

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

  return {
    receivablesTotal: formatCentsToMoney(receivablesCents),
    payablesTotal: formatCentsToMoney(payablesCents),
    customerPrepaymentsTotal: formatCentsToMoney(prepaymentsCents),
    overdueReceivablesTotal: formatCentsToMoney(overdueReceivablesCents),
    overduePayablesTotal: formatCentsToMoney(overduePayablesCents),
    overdueCount,
    openObligationsCount,
  };
}

export async function getDashboardSummaryService(
  actor: AuthUser,
): Promise<DashboardSummaryResponse> {
  const timezone = await resolveStoreTimezone(db);
  const settings = await getDashboardSettingsService(actor);
  const costVisible = settings.costVisible;

  const [supplies, warehouse, returns, finance] = await Promise.all([
    settings.rbacAllowed.kpi_supplies ? querySuppliesKpi() : Promise.resolve(null),
    settings.rbacAllowed.kpi_warehouse ? queryWarehouseKpi(costVisible) : Promise.resolve(null),
    settings.rbacAllowed.kpi_returns ? queryReturnsKpi() : Promise.resolve(null),
    settings.rbacAllowed.kpi_finance ? queryFinanceKpi(timezone) : Promise.resolve(null),
  ]);

  return {
    timezone,
    generatedAt: new Date().toISOString(),
    costVisible,
    settings,
    kpis: {
      supplies,
      warehouse,
      returns,
      finance,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Sales Analytics & Category Chart (5 metrics, top-5 + Other + Uncategorized)*/
/* -------------------------------------------------------------------------- */

function buildDateRangeForPeriod(
  period: DashboardPeriodKey,
  timezone: string,
  fromParam?: string,
  toParam?: string,
): { dateFrom: string; dateTo: string; granularity: 'day' | 'month' } {
  const today = formatCalendarDateInTimezone(new Date(), timezone);
  if (period === 'week') {
    return { dateFrom: addDaysIso(today, -6), dateTo: today, granularity: 'day' };
  }
  if (period === 'month') {
    return { dateFrom: addDaysIso(today, -29), dateTo: today, granularity: 'day' };
  }
  if (period === 'year') {
    const yearStart = `${today.slice(0, 4)}-01-01`;
    return { dateFrom: yearStart, dateTo: `${today.slice(0, 4)}-12-31`, granularity: 'month' };
  }
  const safeFrom = fromParam && /^\d{4}-\d{2}-\d{2}$/.test(fromParam) ? fromParam : addDaysIso(today, -13);
  const safeTo = toParam && /^\d{4}-\d{2}-\d{2}$/.test(toParam) ? toParam : today;
  const from = safeFrom <= safeTo ? safeFrom : safeTo;
  const to = safeFrom <= safeTo ? safeTo : safeFrom;
  const spanDays = Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return { dateFrom: from, dateTo: to, granularity: spanDays > 92 ? 'month' : 'day' };
}

function enumerateBuckets(
  dateFrom: string,
  dateTo: string,
  granularity: 'day' | 'month',
): { key: string; label: string; showLabel: boolean; fullLabel: string; dateFrom: string; dateTo: string }[] {
  if (granularity === 'month') {
    const startYm = dateFrom.slice(0, 7);
    const endYm = dateTo.slice(0, 7);
    const result: { key: string; label: string; showLabel: boolean; fullLabel: string; dateFrom: string; dateTo: string }[] = [];
    let [y, m] = startYm.split('-').map(Number);
    const [endY, endM] = endYm.split('-').map(Number);
    while (y! < endY! || (y === endY && m! <= endM!)) {
      const ym = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
      const lastDay = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
      result.push({
        key: ym,
        label: MONTH_SHORT_RU[(m! - 1) % 12] ?? ym,
        showLabel: true,
        fullLabel: `${MONTH_FULL_RU[(m! - 1) % 12] ?? ym} ${y}`,
        dateFrom: `${ym}-01`,
        dateTo: `${ym}-${String(lastDay).padStart(2, '0')}`,
      });
      m! += 1;
      if (m! > 12) {
        m = 1;
        y! += 1;
      }
      if (result.length >= 36) break;
    }
    return result;
  }

  const days: string[] = [];
  let cursor = dateFrom;
  while (cursor <= dateTo && days.length < 95) {
    days.push(cursor);
    cursor = addDaysIso(cursor, 1);
  }
  const total = days.length;
  const step = total <= 10 ? 1 : total <= 18 ? 2 : total <= 35 ? 5 : 10;

  return days.map((iso, i) => {
    const [, mm, dd] = iso.split('-');
    const mIdx = Math.max(0, Math.min(11, Number(mm) - 1));
    const dayNum = Number(dd);
    return {
      key: iso,
      label: total <= 10 ? `${dd}.${mm}` : dd!,
      showLabel: i === 0 || i === total - 1 || (i + 1) % step === 0,
      fullLabel: `${dayNum} ${MONTH_GENITIVE_RU[mIdx]}`,
      dateFrom: iso,
      dateTo: iso,
    };
  });
}

export async function getDashboardSalesService(params: {
  actor: AuthUser;
  period: DashboardPeriodKey;
  from?: string;
  to?: string;
  includePreCutoverTests?: boolean;
}): Promise<DashboardSalesResponse> {
  const canRead =
    params.actor.permissions.includes('analytics.read') ||
    params.actor.permissions.includes('sales.read');
  if (!canRead) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра продаж на дашборде');
  }

  const costVisible = canUserViewDashboardCost(params.actor.permissions);
  const [timezone, userSettingsRes] = await Promise.all([
    resolveStoreTimezone(db),
    db.execute(sql`
      SELECT preferences
      FROM user_dashboard_settings
      WHERE user_id = ${params.actor.id}
      LIMIT 1
    `),
  ]);
  const userPrefsRow = normalizeSqlRows<{ preferences: unknown }>(userSettingsRes)[0];
  const userPrefs = parsePreferences(userPrefsRow?.preferences);
  const maxCats = userPrefs.maxCategories ?? 10;
  const includeTests = params.includePreCutoverTests ?? userPrefs.includePreCutoverTests ?? true;
  const saleTestFilter = includeTests ? sql`TRUE` : sql`s.is_pre_cutover_test = FALSE`;
  const returnTestFilter = includeTests ? sql`TRUE` : sql`r.is_pre_cutover_test = FALSE`;

  const range = buildDateRangeForPeriod(params.period, timezone, params.from, params.to);
  const bounds = await resolveStoreDateRangeUtcBounds(db, timezone, range.dateFrom, range.dateTo);
  const fmt = range.granularity === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';

  const [
    salesByBucketCatRes,
    returnsByBucketCatRes,
    salesHeaderRes,
    returnsHeaderRes,
    salesChannelRes,
    serviceItemsRes,
  ] = await Promise.all([
      db.execute(sql`
        SELECT
          TO_CHAR(s.sold_at AT TIME ZONE ${timezone}, ${fmt}) AS bucket_key,
          COALESCE(p.category_id::text, '__uncategorized__') AS category_id,
          COALESCE(c.name, 'Без категории') AS category_name,
          COALESCE(SUM(si.line_total), 0)::text AS gross_amount,
          COALESCE(SUM(CASE WHEN si.unit_cost IS NOT NULL AND si.cost_source <> 'unknown' THEN si.line_total ELSE 0 END), 0)::text AS covered_revenue,
          COALESCE(SUM(CASE WHEN si.unit_cost IS NOT NULL AND si.cost_source <> 'unknown' THEN si.unit_cost * si.qty ELSE 0 END), 0)::text AS known_cost,
          COUNT(*) FILTER (WHERE si.unit_cost IS NULL OR si.cost_source = 'unknown')::int AS missing_cost_rows
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        LEFT JOIN products p ON p.id = si.product_id
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE s.status = 'posted'
          AND ${saleTestFilter}
          AND s.sold_at >= ${bounds.startUtc}::timestamptz
          AND s.sold_at < ${bounds.endUtcExclusive}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document'
              AND aed.entity_type = 'sale'
              AND aed.document_id = s.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document_item'
              AND aed.entity_type = 'sale_item'
              AND aed.document_item_id = si.id
          )
        GROUP BY 1, 2, 3
      `),
      db.execute(sql`
        SELECT
          TO_CHAR(r.returned_at AT TIME ZONE ${timezone}, ${fmt}) AS bucket_key,
          COALESCE(p.category_id::text, '__uncategorized__') AS category_id,
          COALESCE(c.name, 'Без категории') AS category_name,
          COALESCE(SUM(ri.line_total), 0)::text AS returns_amount,
          COALESCE(SUM(CASE WHEN ri.unit_cost IS NOT NULL AND ri.cost_source <> 'unknown' THEN ri.unit_cost * ri.qty ELSE 0 END), 0)::text AS known_return_cost
        FROM return_items ri
        INNER JOIN returns r ON r.id = ri.return_id
        LEFT JOIN products p ON p.id = ri.product_id
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE r.status = 'posted'
          AND r.return_type = 'customer_return'
          AND ${returnTestFilter}
          AND r.returned_at >= ${bounds.startUtc}::timestamptz
          AND r.returned_at < ${bounds.endUtcExclusive}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document'
              AND aed.entity_type = 'return'
              AND aed.document_id = r.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document_item'
              AND aed.entity_type = 'return_item'
              AND aed.document_item_id = ri.id
          )
        GROUP BY 1, 2, 3
      `),
      db.execute(sql`
        SELECT
          TO_CHAR(s.sold_at AT TIME ZONE ${timezone}, ${fmt}) AS bucket_key,
          COUNT(*)::int AS checks_count,
          COALESCE(SUM(s.total_amount), 0)::text AS total_amount
        FROM sales s
        WHERE s.status = 'posted'
          AND ${saleTestFilter}
          AND s.sold_at >= ${bounds.startUtc}::timestamptz
          AND s.sold_at < ${bounds.endUtcExclusive}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document'
              AND aed.entity_type = 'sale'
              AND aed.document_id = s.id
          )
        GROUP BY 1
      `),
      db.execute(sql`
        SELECT
          TO_CHAR(r.returned_at AT TIME ZONE ${timezone}, ${fmt}) AS bucket_key,
          COALESCE(SUM(r.total_amount), 0)::text AS returns_amount
        FROM returns r
        WHERE r.status = 'posted'
          AND r.return_type = 'customer_return'
          AND ${returnTestFilter}
          AND r.returned_at >= ${bounds.startUtc}::timestamptz
          AND r.returned_at < ${bounds.endUtcExclusive}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document'
              AND aed.entity_type = 'return'
              AND aed.document_id = r.id
          )
        GROUP BY 1
      `),
      db.execute(sql`
        SELECT
          s.channel,
          CASE
            WHEN lower(COALESCE(cust.full_name, '') || ' ' || COALESCE(s.note, '')) ~ '(ozon|озон)' THEN 'ozon'
            WHEN lower(COALESCE(cust.full_name, '') || ' ' || COALESCE(s.note, '')) ~ '(wildberries|вайлдберриз|\mwb\M)' THEN 'wb'
            WHEN lower(COALESCE(cust.full_name, '') || ' ' || COALESCE(s.note, '')) ~ '(яндекс\s*маркет|yandex\s*market)' THEN 'yandex'
            ELSE 'direct'
          END AS mp_bucket,
          COUNT(*)::int AS checks_count,
          COALESCE(SUM(s.total_amount), 0)::text AS total_amount
        FROM sales s
        LEFT JOIN customers cust ON cust.id = s.customer_id
        WHERE s.status = 'posted'
          AND ${saleTestFilter}
          AND s.sold_at >= ${bounds.startUtc}::timestamptz
          AND s.sold_at < ${bounds.endUtcExclusive}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document'
              AND aed.entity_type = 'sale'
              AND aed.document_id = s.id
          )
        GROUP BY 1, 2
      `),
      db.execute(sql`
        SELECT
          s.id::text AS sale_id,
          COALESCE(s.sale_number, s.external_id, LEFT(s.id::text, 8)) AS sale_number,
          s.sold_at::text AS sold_at,
          COALESCE(p.name, 'Ремонт') AS product_name,
          si.qty::text AS qty,
          si.line_total::text AS line_total
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        LEFT JOIN products p ON p.id = si.product_id
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE s.status = 'posted'
          AND ${saleTestFilter}
          AND s.sold_at >= ${bounds.startUtc}::timestamptz
          AND s.sold_at < ${bounds.endUtcExclusive}::timestamptz
          AND (
            si.product_id = '422c0fbe-253a-48cc-904a-5b7c55553ebd'::uuid
            OR lower(COALESCE(p.name, '')) LIKE '%ремонт%'
            OR lower(COALESCE(c.name, '')) LIKE '%ремонт%'
          )
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document'
              AND aed.entity_type = 'sale'
              AND aed.document_id = s.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM analytics_excluded_documents aed
            WHERE aed.is_active = TRUE
              AND aed.exclusion_level = 'document_item'
              AND aed.entity_type = 'sale_item'
              AND aed.document_item_id = si.id
          )
        ORDER BY s.sold_at DESC
      `),
    ]);

  const saleRows = normalizeSqlRows<{
    bucket_key: string;
    category_id: string;
    category_name: string;
    gross_amount: string;
    covered_revenue: string;
    known_cost: string;
    missing_cost_rows: number;
  }>(salesByBucketCatRes);

  const returnRows = normalizeSqlRows<{
    bucket_key: string;
    category_id: string;
    category_name: string;
    returns_amount: string;
    known_return_cost: string;
  }>(returnsByBucketCatRes);

  const headerSaleRows = normalizeSqlRows<{
    bucket_key: string;
    checks_count: number;
    total_amount: string;
  }>(salesHeaderRes);

  const headerReturnRows = normalizeSqlRows<{
    bucket_key: string;
    returns_amount: string;
  }>(returnsHeaderRes);

  // Rank real categories (excluding __uncategorized__) by period gross sales
  const catGrossTotals = new Map<string, { name: string; grossCents: bigint }>();
  let totalItemGrossCents = 0n;
  let totalCoveredRevenueCents = 0n;
  let totalKnownSaleCostCents = 0n;
  let totalMissingCostRows = 0;

  for (const row of saleRows) {
    const gross = toCentsSafe(row.gross_amount);
    const cov = toCentsSafe(row.covered_revenue);
    const cost = toCentsSafe(row.known_cost);
    totalItemGrossCents += gross;
    totalCoveredRevenueCents += cov;
    totalKnownSaleCostCents += cost;
    totalMissingCostRows += Number(row.missing_cost_rows ?? 0);

    if (row.category_id !== '__uncategorized__') {
      const prev = catGrossTotals.get(row.category_id) ?? {
        name: row.category_name,
        grossCents: 0n,
      };
      prev.grossCents += gross;
      catGrossTotals.set(row.category_id, prev);
    }
  }

  let totalKnownReturnCostCents = 0n;
  for (const r of returnRows) {
    totalKnownReturnCostCents += toCentsSafe(r.known_return_cost);
  }

  const rankedRealCats = Array.from(catGrossTotals.entries())
    .sort((a, b) => (b[1].grossCents > a[1].grossCents ? 1 : b[1].grossCents < a[1].grossCents ? -1 : 0));

  const topIds = new Set(rankedRealCats.slice(0, maxCats).map(([id]) => id));
  const hasOther = rankedRealCats.length > maxCats;
  const hasUncategorized =
    saleRows.some((r) => r.category_id === '__uncategorized__') ||
    returnRows.some((r) => r.category_id === '__uncategorized__');

  const mapCategoryBucketId = (rawCatId: string): string => {
    if (rawCatId === '__uncategorized__') return '__uncategorized__';
    if (topIds.has(rawCatId)) return rawCatId;
    return '__other__';
  };

  const categoriesMeta: DashboardCategoryMetaDto[] = [];
  rankedRealCats.slice(0, maxCats).forEach(([id, info], idx) => {
    const colorKey: DashboardCategoryColorKey =
      DASHBOARD_CATEGORY_PALETTE[idx]?.key ?? 'sky';
    categoriesMeta.push({
      id,
      label: info.name,
      colorKey,
      totalGross: formatCentsToMoney(info.grossCents),
    });
  });

  if (hasOther) {
    const otherTotal = rankedRealCats
      .slice(maxCats)
      .reduce((acc, [, info]) => acc + info.grossCents, 0n);
    categoriesMeta.push({
      id: '__other__',
      label: 'Прочее',
      colorKey: 'slate',
      totalGross: formatCentsToMoney(otherTotal),
    });
  }

  if (hasUncategorized) {
    const uncatTotal = saleRows
      .filter((r) => r.category_id === '__uncategorized__')
      .reduce((acc, r) => acc + toCentsSafe(r.gross_amount), 0n);
    categoriesMeta.push({
      id: '__uncategorized__',
      label: 'Без категории',
      colorKey: 'zinc',
      totalGross: formatCentsToMoney(uncatTotal),
    });
  }

  // Bucket aggregation
  const bucketDefs = enumerateBuckets(range.dateFrom, range.dateTo, range.granularity);
  const checksByBucket = new Map<string, number>();
  const grossHeaderByBucket = new Map<string, bigint>();
  const returnsHeaderByBucket = new Map<string, bigint>();

  let totalChecksCount = 0;
  let totalHeaderGrossCents = 0n;
  let totalHeaderReturnsCents = 0n;

  for (const h of headerSaleRows) {
    const g = toCentsSafe(h.total_amount);
    const c = Number(h.checks_count ?? 0);
    checksByBucket.set(h.bucket_key, c);
    grossHeaderByBucket.set(h.bucket_key, g);
    totalChecksCount += c;
    totalHeaderGrossCents += g;
  }
  for (const r of headerReturnRows) {
    const ret = toCentsSafe(r.returns_amount);
    returnsHeaderByBucket.set(r.bucket_key, ret);
    totalHeaderReturnsCents += ret;
  }

  const catGrossByBucket = new Map<string, Map<string, bigint>>();
  const catReturnsByBucket = new Map<string, Map<string, bigint>>();

  for (const row of saleRows) {
    const targetCat = mapCategoryBucketId(row.category_id);
    const m = catGrossByBucket.get(row.bucket_key) ?? new Map<string, bigint>();
    m.set(targetCat, (m.get(targetCat) ?? 0n) + toCentsSafe(row.gross_amount));
    catGrossByBucket.set(row.bucket_key, m);
  }
  for (const row of returnRows) {
    const targetCat = mapCategoryBucketId(row.category_id);
    const m = catReturnsByBucket.get(row.bucket_key) ?? new Map<string, bigint>();
    m.set(targetCat, (m.get(targetCat) ?? 0n) + toCentsSafe(row.returns_amount));
    catReturnsByBucket.set(row.bucket_key, m);
  }

  const buckets: DashboardSalesBucketDto[] = bucketDefs.map((b) => {
    const gMap = catGrossByBucket.get(b.key) ?? new Map<string, bigint>();
    const rMap = catReturnsByBucket.get(b.key) ?? new Map<string, bigint>();
    const categoryGross: Record<string, string> = {};
    const categoryNet: Record<string, string> = {};
    for (const c of categoriesMeta) {
      const g = gMap.get(c.id) ?? 0n;
      const ret = rMap.get(c.id) ?? 0n;
      categoryGross[c.id] = formatCentsToMoney(g);
      categoryNet[c.id] = formatCentsToMoney(g - ret);
    }
    const grossB = grossHeaderByBucket.get(b.key) ?? 0n;
    const returnsB = returnsHeaderByBucket.get(b.key) ?? 0n;
    return {
      id: b.key,
      label: b.label,
      showLabel: b.showLabel,
      fullLabel: b.fullLabel,
      dateFrom: b.dateFrom,
      dateTo: b.dateTo,
      grossAmount: formatCentsToMoney(grossB),
      returnsAmount: formatCentsToMoney(returnsB),
      netAmount: formatCentsToMoney(grossB - returnsB),
      checksCount: checksByBucket.get(b.key) ?? 0,
      categoryGross,
      categoryNet,
    };
  });

  // Final metrics (NULL cost never coerced to 0!)
  const netTotalCents = totalHeaderGrossCents - totalHeaderReturnsCents;
  const avgCheckCents =
    totalChecksCount > 0 ? (totalHeaderGrossCents + BigInt(totalChecksCount) / 2n) / BigInt(totalChecksCount) : null;

  const hasKnownCostCoverage = totalCoveredRevenueCents > 0n;
  const profitCents = hasKnownCostCoverage
    ? totalCoveredRevenueCents - (totalKnownSaleCostCents - totalKnownReturnCostCents)
    : null;
  const costCoveragePct =
    totalItemGrossCents > 0n
      ? computePercentageStr(totalCoveredRevenueCents, totalItemGrossCents)
      : null;
  const marginPct =
    profitCents !== null && totalCoveredRevenueCents > 0n
      ? computePercentageStr(profitCents, totalCoveredRevenueCents)
      : null;

  // Channel & Repair Services breakdown for the selected period
  const channelRows = normalizeSqlRows<{
    channel: string;
    mp_bucket: string;
    checks_count: number;
    total_amount: string;
  }>(salesChannelRes);

  const serviceRows = normalizeSqlRows<{
    sale_id: string;
    sale_number: string;
    sold_at: string;
    product_name: string;
    qty: string;
    line_total: string;
  }>(serviceItemsRes);

  let retailAmountCents = 0n;
  let retailChecksCount = 0;
  let onlineAmountCents = 0n;
  let onlineChecksCount = 0;
  let ozonAmountCents = 0n;
  let wbAmountCents = 0n;
  let yandexAmountCents = 0n;
  let mpChecksCount = 0;

  for (const row of channelRows) {
    const cents = toCentsSafe(row.total_amount);
    const cnt = Number(row.checks_count ?? 0);
    if (row.mp_bucket === 'ozon') {
      ozonAmountCents += cents;
      mpChecksCount += cnt;
    } else if (row.mp_bucket === 'wb') {
      wbAmountCents += cents;
      mpChecksCount += cnt;
    } else if (row.mp_bucket === 'yandex') {
      yandexAmountCents += cents;
      mpChecksCount += cnt;
    } else if (row.channel === 'online_store') {
      onlineAmountCents += cents;
      onlineChecksCount += cnt;
    } else {
      retailAmountCents += cents;
      retailChecksCount += cnt;
    }
  }

  let servicesAmountCents = 0n;
  const serviceSaleIds = new Set<string>();
  for (const sRow of serviceRows) {
    servicesAmountCents += toCentsSafe(sRow.line_total);
    serviceSaleIds.add(sRow.sale_id);
  }

  const mpTotalCents = ozonAmountCents + wbAmountCents + yandexAmountCents;

  return {
    timezone,
    period: params.period,
    dateFrom: range.dateFrom,
    dateTo: range.dateTo,
    granularity: range.granularity,
    costVisible,
    exclusionsApplied: true,
    includesPreCutoverTests: includeTests,
    categories: categoriesMeta,
    buckets,
    totals: {
      grossAmount: formatCentsToMoney(totalHeaderGrossCents),
      returnsAmount: formatCentsToMoney(totalHeaderReturnsCents),
      netAmount: formatCentsToMoney(netTotalCents),
      checksCount: totalChecksCount,
      avgCheckAmount: avgCheckCents !== null ? formatCentsToMoney(avgCheckCents) : null,
      profitAmount: costVisible && profitCents !== null ? formatCentsToMoney(profitCents) : null,
      coveredRevenueAmount: costVisible ? formatCentsToMoney(totalCoveredRevenueCents) : null,
      costCoveragePct: costVisible ? costCoveragePct : null,
      missingCostRowsCount: totalMissingCostRows,
      marginPct: costVisible ? marginPct : null,
    },
    channels: {
      retail: {
        amount: formatCentsToMoney(retailAmountCents),
        checksCount: retailChecksCount,
      },
      online: {
        amount: formatCentsToMoney(onlineAmountCents),
        checksCount: onlineChecksCount,
      },
      services: {
        amount: formatCentsToMoney(servicesAmountCents),
        itemsCount: serviceRows.length,
        checksCount: serviceSaleIds.size,
        items: serviceRows.slice(0, 50).map((r) => ({
          saleId: r.sale_id,
          saleNumber: r.sale_number,
          soldAt: r.sold_at,
          productName: r.product_name,
          qty: r.qty,
          lineTotal: r.line_total,
        })),
      },
      marketplaces: {
        amount: formatCentsToMoney(mpTotalCents),
        checksCount: mpChecksCount,
        ozonAmount: formatCentsToMoney(ozonAmountCents),
        wbAmount: formatCentsToMoney(wbAmountCents),
        yandexAmount: formatCentsToMoney(yandexAmountCents),
      },
    },
  };
}

/* -------------------------------------------------------------------------- */
/* POS Cash Shift & Receipts Summary                                          */
/* -------------------------------------------------------------------------- */

function mapFiscalReceiptStatus(params: {
  documentType: 'sale' | 'return';
  fiscalStatus: string | null;
  attemptState: string | null;
  errorCode: string | null;
}): { status: DashboardPosReceiptStatus; label: string } {
  if (params.attemptState === 'unknown_outcome' || params.attemptState === 'requires_reconciliation') {
    return { status: 'unknown_outcome', label: 'Требует сверки' };
  }
  if (params.fiscalStatus === 'unknown_outcome' || params.fiscalStatus === 'requires_reconciliation') {
    return { status: 'unknown_outcome', label: 'Требует сверки' };
  }
  if (params.fiscalStatus === 'fiscalized') {
    return params.documentType === 'return'
      ? { status: 'return', label: 'Возврат (ФД)' }
      : { status: 'fiscalized', label: 'Фискализирован' };
  }
  if (
    params.errorCode ||
    params.attemptState === 'failed_before_dispatch' ||
    params.attemptState === 'rejected_before_fd' ||
    params.fiscalStatus === 'failed' ||
    params.fiscalStatus === 'failed_before_dispatch' ||
    params.fiscalStatus === 'blocked_validation'
  ) {
    return { status: 'error', label: 'Ошибка ККТ' };
  }
  if (params.fiscalStatus === 'pending' || params.fiscalStatus === 'processing') {
    return { status: 'pending', label: 'В очереди ККТ' };
  }
  if (params.documentType === 'return') {
    return { status: 'return', label: 'Возврат' };
  }
  return { status: 'not_started', label: 'Не фискализирован' };
}

export async function getDashboardPosSummaryService(
  actor: AuthUser,
): Promise<DashboardPosSummaryResponse> {
  const canReadPos =
    actor.permissions.includes('pos.operate') ||
    actor.permissions.includes('pos.fiscal.read') ||
    actor.permissions.includes('pos.kkt.manage') ||
    actor.permissions.includes('pos.fiscal.reconcile');

  if (!canReadPos) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра блока кассы');
  }

  const [timezone, userSettingsRes] = await Promise.all([
    resolveStoreTimezone(db),
    db.execute(sql`
      SELECT preferences
      FROM user_dashboard_settings
      WHERE user_id = ${actor.id}
      LIMIT 1
    `),
  ]);
  const userPrefsRow = normalizeSqlRows<{ preferences: unknown }>(userSettingsRes)[0];
  const userPrefs = parsePreferences(userPrefsRow?.preferences);
  const includeTests = userPrefs.includePreCutoverTests ?? true;
  const saleTestFilter = includeTests ? sql`TRUE` : sql`s.is_pre_cutover_test = FALSE`;
  const returnTestFilter = includeTests ? sql`TRUE` : sql`r.is_pre_cutover_test = FALSE`;

  // Prefer open shift; if none, show honestly hasOpenShift = false (and optionally latest closed shift metadata without faking active state)
  const shiftRows = normalizeSqlRows<{
    id: string;
    shift_number: number;
    register_name: string;
    cashier_name: string;
    status: 'open' | 'closed';
    opened_at: string | Date;
    closed_at: string | Date | null;
    expected_cash: string | null;
  }>(
    await db.execute(sql`
      SELECT
        cs.id,
        cs.shift_number,
        cr.name AS register_name,
        COALESCE(u.full_name, u.email, 'Сотрудник') AS cashier_name,
        cs.status,
        cs.opened_at,
        cs.closed_at,
        cs.expected_cash::text AS expected_cash
      FROM cash_shifts cs
      INNER JOIN cash_registers cr ON cr.id = cs.cash_register_id
      LEFT JOIN users u ON u.id = cs.opened_by_user_id
      ORDER BY (CASE WHEN cs.status = 'open' THEN 0 ELSE 1 END), cs.opened_at DESC
      LIMIT 1
    `),
  );

  const shiftRow = shiftRows[0];
  if (!shiftRow) {
    return {
      timezone,
      hasOpenShift: false,
      shift: null,
      receipts: [],
      totalSalesAmount: '0.00',
      totalReturnsAmount: '0.00',
      netShiftAmount: '0.00',
    };
  }

  const [salesRes, returnsRes] = await Promise.all([
    db.execute(sql`
      SELECT
        s.id,
        s.sale_number AS doc_number,
        s.sold_at AS occurred_at,
        s.total_amount::text AS total_amount,
        s.payment_method_summary,
        fr.fiscal_status,
        fa.dispatch_state AS attempt_state,
        fa.error_code
      FROM sales s
      LEFT JOIN LATERAL (
        SELECT id, fiscal_status
        FROM fiscal_receipts
        WHERE document_type = 'sale' AND document_id = s.id
        ORDER BY created_at DESC
        LIMIT 1
      ) fr ON TRUE
      LEFT JOIN LATERAL (
        SELECT dispatch_state, error_code
        FROM fiscal_attempts
        WHERE fiscal_receipt_id = fr.id
        ORDER BY attempt_no DESC
        LIMIT 1
      ) fa ON TRUE
      WHERE s.cash_shift_id = ${shiftRow.id}
        AND s.status = 'posted'
        AND ${saleTestFilter}
      ORDER BY s.sold_at DESC
      LIMIT 50
    `),
    db.execute(sql`
      SELECT
        r.id,
        r.return_number AS doc_number,
        r.returned_at AS occurred_at,
        r.total_amount::text AS total_amount,
        r.refund_method_summary AS payment_method_summary,
        fr.fiscal_status,
        fa.dispatch_state AS attempt_state,
        fa.error_code
      FROM returns r
      LEFT JOIN LATERAL (
        SELECT id, fiscal_status
        FROM fiscal_receipts
        WHERE document_type = 'return' AND document_id = r.id
        ORDER BY created_at DESC
        LIMIT 1
      ) fr ON TRUE
      LEFT JOIN LATERAL (
        SELECT dispatch_state, error_code
        FROM fiscal_attempts
        WHERE fiscal_receipt_id = fr.id
        ORDER BY attempt_no DESC
        LIMIT 1
      ) fa ON TRUE
      WHERE r.cash_shift_id = ${shiftRow.id}
        AND r.status = 'posted'
        AND ${returnTestFilter}
      ORDER BY r.returned_at DESC
      LIMIT 30
    `),
  ]);

  let totalSalesCents = 0n;
  let totalReturnsCents = 0n;
  const receipts: DashboardPosReceiptItemDto[] = [];

  for (const s of normalizeSqlRows<{
    id: string;
    doc_number: string;
    occurred_at: string | Date;
    total_amount: string;
    payment_method_summary: string | null;
    fiscal_status: string | null;
    attempt_state: string | null;
    error_code: string | null;
  }>(salesRes)) {
    const amountCents = toCentsSafe(s.total_amount);
    totalSalesCents += amountCents;
    const mapped = mapFiscalReceiptStatus({
      documentType: 'sale',
      fiscalStatus: s.fiscal_status,
      attemptState: s.attempt_state,
      errorCode: s.error_code,
    });
    const occIso = new Date(s.occurred_at).toISOString();
    receipts.push({
      id: s.id,
      documentType: 'sale',
      documentNumber: s.doc_number,
      occurredAt: occIso,
      clockTime: formatClockInTz(occIso, timezone),
      title: `Чек ${s.doc_number}`,
      totalAmount: formatCentsToMoney(amountCents),
      paymentMethod: s.payment_method_summary,
      fiscalStatus: mapped.status,
      fiscalStatusLabel: mapped.label,
      errorCode: s.error_code,
      targetPath: `/sales?sale=${s.id}`,
    });
  }

  for (const r of normalizeSqlRows<{
    id: string;
    doc_number: string;
    occurred_at: string | Date;
    total_amount: string;
    payment_method_summary: string | null;
    fiscal_status: string | null;
    attempt_state: string | null;
    error_code: string | null;
  }>(returnsRes)) {
    const amountCents = toCentsSafe(r.total_amount);
    totalReturnsCents += amountCents;
    const mapped = mapFiscalReceiptStatus({
      documentType: 'return',
      fiscalStatus: r.fiscal_status,
      attemptState: r.attempt_state,
      errorCode: r.error_code,
    });
    const occIso = new Date(r.occurred_at).toISOString();
    receipts.push({
      id: r.id,
      documentType: 'return',
      documentNumber: r.doc_number,
      occurredAt: occIso,
      clockTime: formatClockInTz(occIso, timezone),
      title: `Возврат ${r.doc_number}`,
      totalAmount: formatCentsToMoney(amountCents),
      paymentMethod: r.payment_method_summary,
      fiscalStatus: mapped.status,
      fiscalStatusLabel: mapped.label,
      errorCode: r.error_code,
      targetPath: `/returns?return=${r.id}`,
    });
  }

  receipts.sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : a.occurredAt > b.occurredAt ? -1 : 0));

  return {
    timezone,
    hasOpenShift: shiftRow.status === 'open',
    shift: {
      id: shiftRow.id,
      shiftNumber: Number(shiftRow.shift_number),
      registerName: shiftRow.register_name,
      cashierName: shiftRow.cashier_name,
      status: shiftRow.status,
      openedAt: new Date(shiftRow.opened_at).toISOString(),
      closedAt: shiftRow.closed_at ? new Date(shiftRow.closed_at).toISOString() : null,
      expectedCash: shiftRow.expected_cash ? formatCentsToMoney(toCentsSafe(shiftRow.expected_cash)) : null,
    },
    receipts,
    totalSalesAmount: formatCentsToMoney(totalSalesCents),
    totalReturnsAmount: formatCentsToMoney(totalReturnsCents),
    netShiftAmount: formatCentsToMoney(totalSalesCents - totalReturnsCents),
  };
}
