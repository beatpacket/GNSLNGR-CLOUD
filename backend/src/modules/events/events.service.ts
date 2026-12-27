import { sql } from 'drizzle-orm';
import type { AuthUser } from '../../../../shared/index.ts';
import {
  describeDiscrepancyDeltaRu,
  formatQtyRu,
  getDiscrepancyStreamLabel,
  type DashboardEventBucket,
  type DashboardEventCategoryId,
  type DashboardEventDto,
  type DashboardEventSeverity,
  type DashboardEventSource,
  type DashboardEventsResponse,
} from '../../../../shared/dashboard.ts';
import { db } from '../../infrastructure/database/pool.ts';
import { writeAuditLog } from '../../repositories/audit.repository.ts';
import { AVAILABLE_PRODUCT_PHOTO_EXISTS_SQL } from '../../repositories/products.repository.ts';
import { AppError } from '../../services/auth.service.ts';
import { hasUnmetDemandReadAccess } from '../../services/missed-demand.service.ts';
import {
  formatCalendarDateInTimezone,
  resolveStoreTimezone,
} from '../finance/finance-timezone.ts';
import { normalizeSqlRows } from '../finance/finance.types.ts';

function addDaysIso(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
  return Number.isNaN(ms) ? isoDate : new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function formatClock(dateVal: string | Date, timezone: string): string {
  const d = dateVal instanceof Date ? dateVal : new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function formatDateLabel(isoDate: string, todayIso: string): string {
  if (isoDate === todayIso) return 'Сегодня';
  if (isoDate === addDaysIso(todayIso, -1)) return 'Вчера';
  const [, mm, dd] = isoDate.split('-');
  return dd && mm ? `${dd}.${mm}` : isoDate;
}

function formatRubLabel(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  return `${new Intl.NumberFormat('ru-RU').format(Math.round(num))} ₽`;
}

export interface RawDiscrepancyRow {
  id: string;
  stream: string;
  severity: string;
  status: string;
  warehouse_id: string | null;
  warehouse_name: string | null;
  expected_qty: string;
  actual_qty: string;
  deficit_qty: string;
  probable_cause: string | null;
  related_movement_id: string | null;
  related_document_type: string | null;
  related_document_id: string | null;
  detected_at: string | Date;
  product_name: string | null;
  owner_name: string | null;
}

function humanizeProbableCause(cause: string | null): string | null {
  if (!cause) return null;
  switch (cause) {
    case 'physical_vs_ledger_mismatch':
      return 'Расхождение между данными сверки и учётными движениями';
    case 'movement_chain_gap':
    case 'movement_chain_broken':
      return 'Разрыв цепочки складских движений';
    case 'stock_unknown_confirmed_zero':
      return 'Инвентаризацией подтверждён нулевой остаток';
    case 'inventory_count_diff':
      return 'Отклонение при ручной инвентаризации';
    default:
      return cause;
  }
}

export function buildDiscrepancyEvents(params: {
  rows: RawDiscrepancyRow[];
  grouped: boolean;
  timezone: string;
  todayDate: string;
}): Array<
  Omit<DashboardEventDto, 'clockTime' | 'dateLabel' | 'overdue' | 'deferredUntilDate'> & {
    isDueOverdue: boolean;
  }
> {
  const { rows, grouped, timezone, todayDate } = params;
  const out: Array<
    Omit<DashboardEventDto, 'clockTime' | 'dateLabel' | 'overdue' | 'deferredUntilDate'> & {
      isDueOverdue: boolean;
    }
  > = [];

  const toIndividual = (r: RawDiscrepancyRow) => {
    const completed = r.status === 'resolved' || r.status === 'ignored';
    const localDay = formatCalendarDateInTimezone(r.detected_at, timezone);
    const delta = describeDiscrepancyDeltaRu(
      r.stream,
      r.deficit_qty,
      r.expected_qty,
      r.actual_qty,
    );
    const causeText = humanizeProbableCause(r.probable_cause);
    const warehouseNote = r.warehouse_name ? `Склад: ${r.warehouse_name}. ` : '';
    const detectionNote =
      r.stream === 'ledger_reconciliation'
        ? ` Дата обнаружения сверкой: ${formatDateLabel(localDay, todayDate)}.`
        : '';
    // Per Iteration 1 spec: NEVER mark ledger_reconciliation overdue solely because detected_at < today!
    const isDueOverdue =
      !completed && r.stream !== 'ledger_reconciliation' && r.severity === 'critical';

    const targetParams = new URLSearchParams({
      tab: 'discrepancies',
      stream: r.stream,
    });
    if (r.warehouse_id) targetParams.set('warehouseId', r.warehouse_id);
    if (!completed) targetParams.set('status', 'open');

    return {
      eventKey: `inventory_discrepancies:${r.id}`,
      source: 'inventory_discrepancies' as const,
      sourceEntityId: r.id,
      categoryId: 'inventory' as const,
      categoryLabel: delta.categoryLabel,
      severity: (
        r.severity === 'critical'
          ? 'critical'
          : r.severity === 'warning'
            ? 'warning'
            : 'info'
      ) as DashboardEventSeverity,
      title: `${delta.categoryLabel}: ${r.product_name ?? 'Товар'}`,
      detail: `${warehouseNote}${causeText ? `${causeText}. ` : ''}${delta.explanation}${detectionNote}`,
      valueLabel: delta.valueLabel,
      occurredAt: new Date(r.detected_at).toISOString(),
      dueDate: r.stream === 'ledger_reconciliation' ? null : localDay,
      ownerName: r.owner_name,
      statusLabel: completed
        ? r.status === 'ignored'
          ? 'Проигнорировано'
          : 'Закрыто'
        : r.status === 'in_review'
          ? 'В работе'
          : 'Открыто',
      targetPath: `/inventory?${targetParams.toString()}`,
      targetLabel: delta.targetLabel,
      completed,
      isDueOverdue,
      isGrouped: false,
      groupMeta: {
        stream: r.stream as 'ledger_reconciliation' | 'reservation_conflict' | 'inventory_audit',
        warehouseId: r.warehouse_id,
        warehouseName: r.warehouse_name,
        probableCause: r.probable_cause,
        relatedDocumentId: r.related_document_id,
      },
    };
  };

  if (!grouped) {
    return rows.map(toIndividual);
  }

  // Group ONLY open/in_review records according to strict Iteration 1 safety rules:
  // 1. ledger_reconciliation: group ONLY when warehouse_id AND non-empty probable_cause exist
  // 2. inventory_audit: group ONLY when related_document_id exists (NEVER by warehouse+date)
  // 3. reservation_conflict: group by warehouse_id ONLY when > 5 open items exist on that warehouse
  const ledgerBuckets = new Map<string, RawDiscrepancyRow[]>();
  const auditBuckets = new Map<string, RawDiscrepancyRow[]>();
  const reservationBuckets = new Map<string, RawDiscrepancyRow[]>();
  const ungrouped: RawDiscrepancyRow[] = [];

  for (const r of rows) {
    const isOpen = r.status === 'open' || r.status === 'in_review';
    if (!isOpen) {
      ungrouped.push(r);
      continue;
    }

    if (r.stream === 'ledger_reconciliation') {
      const cause = r.probable_cause?.trim() ?? '';
      if (r.warehouse_id && cause.length > 0) {
        const key = `${r.warehouse_id}::${cause}`;
        const list = ledgerBuckets.get(key) ?? [];
        list.push(r);
        ledgerBuckets.set(key, list);
      } else {
        ungrouped.push(r);
      }
    } else if (r.stream === 'inventory_audit') {
      if (r.related_document_id) {
        const list = auditBuckets.get(r.related_document_id) ?? [];
        list.push(r);
        auditBuckets.set(r.related_document_id, list);
      } else {
        ungrouped.push(r);
      }
    } else if (r.stream === 'reservation_conflict') {
      if (r.warehouse_id) {
        const list = reservationBuckets.get(r.warehouse_id) ?? [];
        list.push(r);
        reservationBuckets.set(r.warehouse_id, list);
      } else {
        ungrouped.push(r);
      }
    } else {
      ungrouped.push(r);
    }
  }

  for (const r of ungrouped) {
    out.push(toIndividual(r));
  }

  // Emit ledger_reconciliation groups
  for (const list of ledgerBuckets.values()) {
    if (list.length < 2) {
      out.push(toIndividual(list[0]!));
      continue;
    }
    const sample = list[0]!;
    const cause = sample.probable_cause!.trim();
    const warehouseId = sample.warehouse_id!;
    const warehouseName = sample.warehouse_name;
    const criticalCount = list.filter((r) => r.severity === 'critical').length;
    const latestMs = Math.max(...list.map((r) => new Date(r.detected_at).getTime()));
    const latestIso = new Date(latestMs).toISOString();
    const latestDay = formatCalendarDateInTimezone(latestIso, timezone);
    const targetParams = new URLSearchParams({
      tab: 'discrepancies',
      stream: 'ledger_reconciliation',
      warehouseId,
      status: 'open',
      probableCause: cause,
    });
    const causeText = humanizeProbableCause(cause);
    out.push({
      eventKey: `group:ledger_reconciliation:${warehouseId}:${cause}`,
      source: 'inventory_discrepancies',
      sourceEntityId: sample.id,
      categoryId: 'inventory',
      categoryLabel: getDiscrepancyStreamLabel('ledger_reconciliation'),
      severity: criticalCount > 0 ? 'critical' : 'warning',
      title: `Сверка учёта: ${list.length} поз. требуют проверки`,
      detail: `${warehouseName ? `Склад: ${warehouseName}. ` : ''}${causeText ? `${causeText}. ` : ''}${criticalCount > 0 ? `Критичных: ${criticalCount}. ` : ''}Последняя проверка: ${formatDateLabel(latestDay, todayDate)}. Историческая дата возникновения недоступна.`,
      valueLabel: `${list.length} поз.`,
      occurredAt: latestIso,
      dueDate: null,
      ownerName: null,
      statusLabel: criticalCount > 0 ? `Критичных: ${criticalCount}` : 'На проверке',
      targetPath: `/inventory?${targetParams.toString()}`,
      targetLabel: 'Открыть список сверки',
      completed: false,
      // Never mark batch reconciliation overdue solely due to detected_at < today
      isDueOverdue: false,
      isGrouped: true,
      groupCount: list.length,
      criticalCount,
      groupMeta: {
        stream: 'ledger_reconciliation',
        warehouseId,
        warehouseName,
        probableCause: cause,
      },
    });
  }

  // Emit inventory_audit groups (ONLY those with related_document_id)
  for (const [docId, list] of auditBuckets.entries()) {
    if (list.length < 2) {
      out.push(toIndividual(list[0]!));
      continue;
    }
    const sample = list[0]!;
    const criticalCount = list.filter((r) => r.severity === 'critical').length;
    const latestMs = Math.max(...list.map((r) => new Date(r.detected_at).getTime()));
    const latestIso = new Date(latestMs).toISOString();
    const targetParams = new URLSearchParams({
      tab: 'discrepancies',
      stream: 'inventory_audit',
      status: 'open',
    });
    if (sample.warehouse_id) targetParams.set('warehouseId', sample.warehouse_id);
    out.push({
      eventKey: `group:inventory_audit:${docId}`,
      source: 'inventory_discrepancies',
      sourceEntityId: docId,
      categoryId: 'inventory',
      categoryLabel: getDiscrepancyStreamLabel('inventory_audit'),
      severity: criticalCount > 0 ? 'critical' : 'warning',
      title: `Инвентаризация: ${list.length} расхожд.`,
      detail: `${sample.warehouse_name ? `Склад: ${sample.warehouse_name}. ` : ''}Зафиксированы отклонения по документу инвентаризации${criticalCount > 0 ? ` (критичных: ${criticalCount})` : ''}.`,
      valueLabel: `${list.length} поз.`,
      occurredAt: latestIso,
      dueDate: null,
      ownerName: sample.owner_name,
      statusLabel: 'Открыто',
      targetPath: `/inventory?${targetParams.toString()}`,
      targetLabel: 'Открыть расхождения инвентаризации',
      completed: false,
      isDueOverdue: criticalCount > 0,
      isGrouped: true,
      groupCount: list.length,
      criticalCount,
      groupMeta: {
        stream: 'inventory_audit',
        warehouseId: sample.warehouse_id,
        warehouseName: sample.warehouse_name,
        relatedDocumentId: docId,
      },
    });
  }

  // Emit reservation_conflict items (group ONLY if > 5 open items per warehouse)
  for (const [warehouseId, list] of reservationBuckets.entries()) {
    if (list.length <= 5) {
      for (const r of list) out.push(toIndividual(r));
      continue;
    }
    const sample = list[0]!;
    const criticalCount = list.filter((r) => r.severity === 'critical').length;
    const latestMs = Math.max(...list.map((r) => new Date(r.detected_at).getTime()));
    const latestIso = new Date(latestMs).toISOString();
    const targetParams = new URLSearchParams({
      tab: 'discrepancies',
      stream: 'reservation_conflict',
      warehouseId,
      status: 'open',
    });
    out.push({
      eventKey: `group:reservation_conflict:${warehouseId}`,
      source: 'inventory_discrepancies',
      sourceEntityId: sample.id,
      categoryId: 'inventory',
      categoryLabel: getDiscrepancyStreamLabel('reservation_conflict'),
      severity: criticalCount > 0 ? 'critical' : 'warning',
      title: `Конфликты резервов: ${list.length} поз.`,
      detail: `${sample.warehouse_name ? `Склад: ${sample.warehouse_name}. ` : ''}Не хватает свободного остатка для резервов${criticalCount > 0 ? ` (критичных: ${criticalCount})` : ''}.`,
      valueLabel: `${list.length} поз.`,
      occurredAt: latestIso,
      dueDate: null,
      ownerName: null,
      statusLabel: 'Требует внимания',
      targetPath: `/inventory?${targetParams.toString()}`,
      targetLabel: 'Открыть конфликты резервов',
      completed: false,
      isDueOverdue: criticalCount > 0,
      isGrouped: true,
      groupCount: list.length,
      criticalCount,
      groupMeta: {
        stream: 'reservation_conflict',
        warehouseId,
        warehouseName: sample.warehouse_name,
      },
    });
  }

  return out;
}

export async function collectAuthorizedEvents(params: {
  actor: AuthUser;
  timezone: string;
  todayDate: string;
  perSourceLimit?: number;
  includeAudit?: boolean;
  grouped?: boolean;
}): Promise<DashboardEventDto[]> {
  const { actor, timezone, todayDate } = params;
  const limit = Math.min(Math.max(params.perSourceLimit ?? 40, 10), 100);
  const includeAudit = params.includeAudit === true;
  const grouped = params.grouped !== false;
  const perms = new Set(actor.permissions);

  const canPurchases = perms.has('purchases.read');
  const canSales = perms.has('sales.read');
  const canInventory = perms.has('inventory.read');
  const canProducts = perms.has('products.read');
  const canPos =
    perms.has('pos.operate') ||
    perms.has('pos.fiscal.read') ||
    perms.has('pos.kkt.manage') ||
    perms.has('pos.fiscal.reconcile');
  const canFinance = perms.has('finance.read');
  const canMissedDemand = hasUnmetDemandReadAccess(actor);
  const canAudit = perms.has('audit.read') || perms.has('settings.read');

  // For discrepancies in grouped mode, load all open items (up to 1000 safety cap) + recent closed items
  // so summary card counts reflect real totals rather than being truncated at LIMIT 50.
  const openDiscrepLimit = grouped ? 1000 : limit;

  const [
    overridesRes,
    poRes,
    prRes,
    salesRes,
    returnsRes,
    openDiscrepRes,
    closedDiscrepRes,
    negQueueRes,
    fiscalRes,
    shiftsRes,
    obligationsRes,
    missedRes,
    missingPhotosRes,
    auditRes,
  ] = await Promise.all([
    db.execute(sql`
      SELECT event_key, deferred_until_date
      FROM dashboard_event_overrides
      WHERE user_id = ${actor.id}
    `),
    canPurchases
      ? db.execute(sql`
          SELECT
            po.id,
            po.order_number,
            po.status,
            po.total_amount::text AS total_amount,
            po.order_date,
            po.expected_delivery_at,
            po.updated_at,
            s.name AS supplier_name,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM purchase_orders po
          LEFT JOIN suppliers s ON s.id = po.supplier_id
          LEFT JOIN users u ON u.id = po.created_by_user_id
          WHERE po.is_pre_cutover_test = FALSE
            AND po.status IN ('open', 'partial', 'completed', 'closed_short')
          ORDER BY po.updated_at DESC
          LIMIT ${limit}
        `)
      : Promise.resolve(null),
    canPurchases
      ? db.execute(sql`
          SELECT
            pr.id,
            pr.receipt_number,
            pr.status,
            pr.total_amount::text AS total_amount,
            pr.received_at,
            s.name AS supplier_name,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM purchase_receipts pr
          LEFT JOIN suppliers s ON s.id = pr.supplier_id
          LEFT JOIN users u ON u.id = pr.created_by_user_id
          WHERE pr.is_pre_cutover_test = FALSE
            AND pr.status IN ('draft', 'pending_review', 'posted')
          ORDER BY pr.received_at DESC
          LIMIT ${limit}
        `)
      : Promise.resolve(null),
    canSales
      ? db.execute(sql`
          SELECT
            s.id,
            s.sale_number,
            s.status,
            s.total_amount::text AS total_amount,
            s.sold_at,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM sales s
          LEFT JOIN users u ON u.id = s.actor_user_id
          WHERE s.is_pre_cutover_test = FALSE
            AND s.source = 'erp'
            AND s.status IN ('draft', 'pending_review', 'posted')
          ORDER BY s.sold_at DESC
          LIMIT ${limit}
        `)
      : Promise.resolve(null),
    canSales
      ? db.execute(sql`
          SELECT
            r.id,
            r.return_number,
            r.return_type,
            r.status,
            r.total_amount::text AS total_amount,
            r.returned_at,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM returns r
          LEFT JOIN users u ON u.id = r.created_by_user_id
          WHERE r.is_pre_cutover_test = FALSE
            AND r.status IN ('draft', 'pending_review', 'posted')
          ORDER BY r.returned_at DESC
          LIMIT ${limit}
        `)
      : Promise.resolve(null),
    canInventory
      ? db.execute(sql`
          SELECT
            d.id,
            d.stream,
            d.severity,
            d.status,
            d.warehouse_id,
            w.name AS warehouse_name,
            d.expected_qty::text AS expected_qty,
            d.actual_qty::text AS actual_qty,
            d.deficit_qty::text AS deficit_qty,
            d.probable_cause,
            d.related_movement_id,
            d.related_document_type,
            d.related_document_id,
            d.detected_at,
            p.name AS product_name,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM inventory_discrepancies d
          LEFT JOIN warehouses w ON w.id = d.warehouse_id
          LEFT JOIN products p ON p.id = d.product_id
          LEFT JOIN users u ON u.id = d.assigned_user_id
          WHERE d.is_pre_cutover_test = FALSE
            AND d.status IN ('open', 'in_review')
          ORDER BY d.detected_at DESC
          LIMIT ${openDiscrepLimit}
        `)
      : Promise.resolve(null),
    canInventory
      ? db.execute(sql`
          SELECT
            d.id,
            d.stream,
            d.severity,
            d.status,
            d.warehouse_id,
            w.name AS warehouse_name,
            d.expected_qty::text AS expected_qty,
            d.actual_qty::text AS actual_qty,
            d.deficit_qty::text AS deficit_qty,
            d.probable_cause,
            d.related_movement_id,
            d.related_document_type,
            d.related_document_id,
            COALESCE(d.resolved_at, d.detected_at) AS detected_at,
            p.name AS product_name,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM inventory_discrepancies d
          LEFT JOIN warehouses w ON w.id = d.warehouse_id
          LEFT JOIN products p ON p.id = d.product_id
          LEFT JOIN users u ON u.id = d.assigned_user_id
          WHERE d.is_pre_cutover_test = FALSE
            AND d.status IN ('resolved', 'ignored')
          ORDER BY COALESCE(d.resolved_at, d.detected_at) DESC
          LIMIT ${Math.min(limit, 30)}
        `)
      : Promise.resolve(null),
    canInventory
      ? db.execute(sql`
          SELECT
            nq.id,
            nq.document_type,
            nq.document_id,
            nq.status,
            nq.shortage_qty::text AS shortage_qty,
            nq.settled_qty::text AS settled_qty,
            nq.occurred_at,
            p.name AS product_name
          FROM inventory_negative_stock_queue nq
          LEFT JOIN products p ON p.id = nq.product_id
          WHERE nq.is_pre_cutover_test = FALSE
            AND nq.status IN ('open', 'partially_settled', 'settled')
          ORDER BY nq.occurred_at DESC
          LIMIT ${limit}
        `)
      : Promise.resolve(null),
    canPos
      ? db.execute(sql`
          SELECT
            fa.id,
            fa.fiscal_receipt_id,
            fa.dispatch_state,
            fa.error_code,
            fa.error_message,
            fa.created_at,
            fr.document_type,
            fr.document_id,
            fr.total_amount::text AS total_amount
          FROM fiscal_attempts fa
          INNER JOIN fiscal_receipts fr ON fr.id = fa.fiscal_receipt_id
          WHERE fa.dispatch_state IN (
            'unknown_outcome', 'requires_reconciliation', 'failed_before_dispatch', 'rejected_before_fd', 'confirmed', 'reconciled_confirmed', 'reconciled_not_fiscalized'
          )
          ORDER BY fa.created_at DESC
          LIMIT ${limit}
        `)
      : Promise.resolve(null),
    canPos
      ? db.execute(sql`
          SELECT
            cs.id,
            cs.shift_number,
            cs.status,
            cs.opened_at,
            cs.closed_at,
            cs.max_duration_hours,
            cr.name AS register_name,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM cash_shifts cs
          INNER JOIN cash_registers cr ON cr.id = cs.cash_register_id
          LEFT JOIN users u ON u.id = cs.opened_by_user_id
          ORDER BY cs.opened_at DESC
          LIMIT 20
        `)
      : Promise.resolve(null),
    canFinance
      ? db.execute(sql`
          SELECT
            fo.id,
            fo.obligation_number,
            fo.obligation_type,
            fo.counterparty_name_snapshot,
            fo.amount_total::text AS amount_total,
            fo.amount_settled::text AS amount_settled,
            fo.due_date,
            fo.occurred_at,
            fo.status
          FROM financial_obligations fo
          WHERE fo.is_pre_cutover_test = FALSE
            AND fo.status IN ('open', 'partially_settled', 'settled')
          ORDER BY fo.occurred_at DESC
          LIMIT ${limit}
        `)
      : Promise.resolve(null),
    canMissedDemand
      ? db.execute(sql`
          SELECT
            um.id,
            um.free_text_query,
            um.requested_qty::text AS requested_qty,
            um.reason_code,
            um.comment,
            um.created_at,
            p.name AS product_name,
            COALESCE(u.full_name, u.email) AS owner_name
          FROM unmet_demand_entries um
          LEFT JOIN products p ON p.id = um.product_id
          LEFT JOIN users u ON u.id = um.created_by_user_id
          ORDER BY um.created_at DESC
          LIMIT 25
        `)
      : Promise.resolve(null),
    canProducts
      ? db.execute(sql`
          SELECT
            count(*)::text AS total_missing,
            count(*) FILTER (WHERE COALESCE(bal.total_qty, 0) > 0)::text AS in_stock_missing,
            count(*) FILTER (
              WHERE EXISTS (
                SELECT 1
                FROM product_images pi_p
                WHERE pi_p.product_id = p.id
                  AND pi_p.mirror_status = 'pending'
              )
            )::text AS pending_missing,
            count(*) FILTER (
              WHERE EXISTS (
                SELECT 1
                FROM product_images pi_f
                WHERE pi_f.product_id = p.id
                  AND pi_f.mirror_status = 'failed'
              )
            )::text AS failed_missing
          FROM products p
          LEFT JOIN (
            SELECT ib.product_id, SUM(ib.physical_qty) AS total_qty
            FROM inventory_balances ib
            INNER JOIN warehouses w ON w.id = ib.warehouse_id AND w.is_active = TRUE
            GROUP BY ib.product_id
          ) bal ON bal.product_id = p.id
          WHERE p.is_active = TRUE
            AND p.is_deleted_externally = FALSE
            AND NOT (${AVAILABLE_PRODUCT_PHOTO_EXISTS_SQL})
        `)
      : Promise.resolve(null),
    includeAudit && canAudit
      ? db.execute(sql`
          SELECT
            al.id,
            al.action,
            al.entity_type,
            al.entity_id,
            al.result,
            al.created_at,
            COALESCE(u.full_name, u.email) AS actor_name
          FROM audit_logs al
          LEFT JOIN users u ON u.id = al.actor_user_id
          WHERE al.result IN ('denied', 'error')
             OR al.action LIKE '%.cancel%'
             OR al.action LIKE 'dashboard.org_settings%'
             OR al.action LIKE 'pos.fiscal.reconcile%'
          ORDER BY al.created_at DESC
          LIMIT 30
        `)
      : Promise.resolve(null),
  ]);

  const deferredMap = new Map<string, string>();
  for (const ov of normalizeSqlRows<{ event_key: string; deferred_until_date: string | Date }>(overridesRes)) {
    const dStr =
      ov.deferred_until_date instanceof Date
        ? ov.deferred_until_date.toISOString().slice(0, 10)
        : String(ov.deferred_until_date).slice(0, 10);
    deferredMap.set(ov.event_key, dStr);
  }

  const events: DashboardEventDto[] = [];
  const seenKeys = new Set<string>();

  const pushEvent = (
    raw: Omit<DashboardEventDto, 'clockTime' | 'dateLabel' | 'overdue' | 'deferredUntilDate'> & {
      isDueOverdue: boolean;
    },
  ) => {
    if (seenKeys.has(raw.eventKey)) return;
    seenKeys.add(raw.eventKey);
    const localDay = formatCalendarDateInTimezone(raw.occurredAt, timezone);
    const deferredUntil = deferredMap.get(raw.eventKey) ?? null;
    const isDeferredInFuture = deferredUntil !== null && deferredUntil > todayDate;
    events.push({
      eventKey: raw.eventKey,
      source: raw.source,
      sourceEntityId: raw.sourceEntityId,
      categoryId: raw.categoryId,
      categoryLabel: raw.categoryLabel,
      severity: raw.severity,
      title: raw.title,
      detail: raw.detail,
      valueLabel: raw.valueLabel,
      occurredAt: raw.occurredAt,
      clockTime: formatClock(raw.occurredAt, timezone),
      dateLabel: isDeferredInFuture ? 'Завтра' : formatDateLabel(localDay, todayDate),
      dueDate: raw.dueDate,
      ownerName: raw.ownerName,
      statusLabel: raw.statusLabel,
      targetPath: raw.targetPath,
      targetLabel: raw.targetLabel,
      completed: raw.completed,
      overdue: !raw.completed && raw.isDueOverdue && !isDeferredInFuture,
      deferredUntilDate: isDeferredInFuture ? deferredUntil : null,
      isGrouped: raw.isGrouped,
      groupCount: raw.groupCount,
      criticalCount: raw.criticalCount,
      inStockCount: raw.inStockCount,
      pendingCount: raw.pendingCount,
      groupMeta: raw.groupMeta,
    });
  };

  // 1. Purchase Orders
  if (poRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      order_number: string;
      status: string;
      total_amount: string;
      order_date: string | Date;
      expected_delivery_at: string | Date | null;
      updated_at: string | Date;
      supplier_name: string | null;
      owner_name: string | null;
    }>(poRes)) {
      const completed = r.status === 'completed' || r.status === 'closed_short';
      const dueIso = r.expected_delivery_at
        ? formatCalendarDateInTimezone(r.expected_delivery_at, timezone)
        : null;
      const isDueOverdue = Boolean(dueIso && dueIso < todayDate && !completed);
      pushEvent({
        eventKey: `purchase_orders:${r.id}:${r.status}`,
        source: 'purchase_orders',
        sourceEntityId: r.id,
        categoryId: 'purchases',
        categoryLabel: 'Поставщик',
        severity: isDueOverdue ? 'warning' : 'info',
        title: `Заказ ${r.order_number}${r.supplier_name ? ` · ${r.supplier_name}` : ''}`,
        detail: completed
          ? `Заказ поставщику завершён (статус: ${r.status}).`
          : `Ожидается поступление от поставщика${dueIso ? ` (план: ${dueIso})` : ''}.`,
        valueLabel: formatRubLabel(r.total_amount),
        occurredAt: new Date(r.updated_at).toISOString(),
        dueDate: dueIso,
        ownerName: r.owner_name,
        statusLabel:
          r.status === 'open'
            ? 'Открыт'
            : r.status === 'partial'
              ? 'Частично'
              : r.status === 'completed'
                ? 'Завершён'
                : 'Закрыт не полностью',
        targetPath: `/purchases?tab=orders&order=${r.id}`,
        targetLabel: 'Открыть заказ поставщику',
        completed,
        isDueOverdue,
      });
    }
  }

  // 2. Purchase Receipts
  if (prRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      receipt_number: string;
      status: string;
      total_amount: string;
      received_at: string | Date;
      supplier_name: string | null;
      owner_name: string | null;
    }>(prRes)) {
      const completed = r.status === 'posted';
      pushEvent({
        eventKey: `purchase_receipts:${r.id}:${r.status}`,
        source: 'purchase_receipts',
        sourceEntityId: r.id,
        categoryId: 'purchases',
        categoryLabel: 'Приёмка',
        severity: 'info',
        title: `Приёмка ${r.receipt_number}${r.supplier_name ? ` · ${r.supplier_name}` : ''}`,
        detail: completed
          ? 'Поступление проведено, остатки и FIFO-слои обновлены.'
          : 'Черновик/проверка поступления товара от поставщика.',
        valueLabel: formatRubLabel(r.total_amount),
        occurredAt: new Date(r.received_at).toISOString(),
        dueDate: null,
        ownerName: r.owner_name,
        statusLabel: completed ? 'Проведено' : r.status === 'draft' ? 'Черновик' : 'На проверке',
        targetPath: `/purchases?tab=receipts&receipt=${r.id}`,
        targetLabel: 'Открыть приёмку',
        completed,
        isDueOverdue: false,
      });
    }
  }

  // 3. ERP Sales
  if (salesRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      sale_number: string;
      status: string;
      total_amount: string;
      sold_at: string | Date;
      owner_name: string | null;
    }>(salesRes)) {
      const completed = r.status === 'posted';
      pushEvent({
        eventKey: `sales:${r.id}:${r.status}`,
        source: 'sales',
        sourceEntityId: r.id,
        categoryId: 'sales',
        categoryLabel: 'Продажа',
        severity: 'info',
        title: `Продажа ${r.sale_number}`,
        detail: completed ? 'Розничная продажа проведена.' : 'Незавершённая продажа (черновик/проверка).',
        valueLabel: formatRubLabel(r.total_amount),
        occurredAt: new Date(r.sold_at).toISOString(),
        dueDate: null,
        ownerName: r.owner_name,
        statusLabel: completed ? 'Проведено' : r.status === 'draft' ? 'Черновик' : 'На проверке',
        targetPath: `/sales?sale=${r.id}`,
        targetLabel: 'Открыть продажу',
        completed,
        isDueOverdue: false,
      });
    }
  }

  // 4. Returns
  if (returnsRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      return_number: string;
      return_type: string;
      status: string;
      total_amount: string;
      returned_at: string | Date;
      owner_name: string | null;
    }>(returnsRes)) {
      const completed = r.status === 'posted';
      pushEvent({
        eventKey: `returns:${r.id}:${r.status}`,
        source: 'returns',
        sourceEntityId: r.id,
        categoryId: 'returns',
        categoryLabel: 'Возврат',
        severity: completed ? 'info' : 'warning',
        title: `Возврат ${r.return_number}`,
        detail: completed
          ? 'Возврат проведён, складские движения выполнены.'
          : 'Возврат ожидает проверки и проведения.',
        valueLabel: formatRubLabel(r.total_amount),
        occurredAt: new Date(r.returned_at).toISOString(),
        dueDate: null,
        ownerName: r.owner_name,
        statusLabel: completed ? 'Проведён' : r.status === 'draft' ? 'Черновик' : 'На проверке',
        targetPath: `/returns?return=${r.id}`,
        targetLabel: 'Открыть возврат',
        completed,
        isDueOverdue: false,
      });
    }
  }

  // 5. Inventory Discrepancies (separated streams, lossless formatting, safe grouping)
  const discrepancyRows: RawDiscrepancyRow[] = [
    ...normalizeSqlRows<RawDiscrepancyRow>(openDiscrepRes),
    ...normalizeSqlRows<RawDiscrepancyRow>(closedDiscrepRes),
  ];
  if (discrepancyRows.length > 0) {
    for (const ev of buildDiscrepancyEvents({
      rows: discrepancyRows,
      grouped,
      timezone,
      todayDate,
    })) {
      pushEvent(ev);
    }
  }

  // 6. Negative Stock Queue (lossless decimal formatting)
  if (negQueueRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      document_type: string;
      document_id: string;
      status: string;
      shortage_qty: string;
      settled_qty: string;
      occurred_at: string | Date;
      product_name: string | null;
    }>(negQueueRes)) {
      const completed = r.status === 'settled';
      const localDay = formatCalendarDateInTimezone(r.occurred_at, timezone);
      const isDueOverdue = !completed && localDay < todayDate;
      const shortageText = formatQtyRu(r.shortage_qty, { abs: true });
      const settledText = formatQtyRu(r.settled_qty, { abs: true });
      pushEvent({
        eventKey: `inventory_negative_stock_queue:${r.id}`,
        source: 'inventory_negative_stock_queue',
        sourceEntityId: r.id,
        categoryId: 'inventory',
        categoryLabel: 'Склад',
        severity: completed ? 'info' : 'warning',
        title: `Нехватка FIFO: ${r.product_name ?? 'Товар'}`,
        detail: `Документ ${r.document_type}. Нехватка: ${shortageText}, закрыто: ${settledText}.`,
        valueLabel: `−${shortageText}`,
        occurredAt: new Date(r.occurred_at).toISOString(),
        dueDate: localDay,
        ownerName: null,
        statusLabel: completed ? 'Погашено' : 'Ожидает прихода',
        targetPath: '/inventory?tab=balances',
        targetLabel: 'Открыть склад',
        completed,
        isDueOverdue,
      });
    }
  }

  // 7. Fiscal Attempts
  if (fiscalRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      fiscal_receipt_id: string;
      dispatch_state: string;
      error_code: string | null;
      error_message: string | null;
      created_at: string | Date;
      document_type: string;
      document_id: string;
      total_amount: string;
    }>(fiscalRes)) {
      const completed =
        r.dispatch_state === 'confirmed' ||
        r.dispatch_state === 'reconciled_confirmed' ||
        r.dispatch_state === 'reconciled_not_fiscalized';
      const isCritical =
        r.dispatch_state === 'unknown_outcome' ||
        r.dispatch_state === 'requires_reconciliation';
      pushEvent({
        eventKey: `fiscal_attempts:${r.id}`,
        source: 'fiscal_attempts',
        sourceEntityId: r.id,
        categoryId: 'pos',
        categoryLabel: 'ККТ',
        severity: completed ? 'info' : isCritical ? 'critical' : 'warning',
        title: isCritical
          ? 'Чек требует сверки с ОФД'
          : completed
            ? r.dispatch_state === 'reconciled_not_fiscalized'
              ? 'Сверка: не фискализирован'
              : 'Фискализация подтверждена'
            : `Ошибка ККТ${r.error_code ? ` (${r.error_code})` : ''}`,
        detail: r.error_message ?? `Статус попытки: ${r.dispatch_state}.`,
        valueLabel: formatRubLabel(r.total_amount),
        occurredAt: new Date(r.created_at).toISOString(),
        dueDate: null,
        ownerName: null,
        statusLabel: isCritical
          ? 'Сверка'
          : r.dispatch_state === 'reconciled_not_fiscalized'
            ? 'Сверено'
            : completed
              ? 'Фискализирован'
              : 'Ошибка',
        targetPath: '/pos/admin',
        targetLabel: 'Открыть админку ККТ',
        completed,
        isDueOverdue: isCritical,
      });
    }
  }

  // 8. Cash Shifts
  if (shiftsRes) {
    const nowMs = Date.now();
    for (const r of normalizeSqlRows<{
      id: string;
      shift_number: number;
      status: string;
      opened_at: string | Date;
      closed_at: string | Date | null;
      max_duration_hours: number;
      register_name: string;
      owner_name: string | null;
    }>(shiftsRes)) {
      const openedAtMs = new Date(r.opened_at).getTime();
      const maxHours = Number(r.max_duration_hours || 24);
      const isExpiredOpen = r.status === 'open' && nowMs - openedAtMs > maxHours * 3_600_000;
      const completed = r.status === 'closed';
      pushEvent({
        eventKey: `cash_shifts:${r.id}:${r.status}`,
        source: 'cash_shifts',
        sourceEntityId: r.id,
        categoryId: 'pos',
        categoryLabel: 'Касса',
        severity: isExpiredOpen ? 'critical' : 'info',
        title: completed
          ? `Смена №${r.shift_number} закрыта`
          : `Смена №${r.shift_number} открыта${isExpiredOpen ? ' (>24 ч)' : ''}`,
        detail: `Касса: ${r.register_name}.`,
        valueLabel: null,
        occurredAt: new Date(completed && r.closed_at ? r.closed_at : r.opened_at).toISOString(),
        dueDate: null,
        ownerName: r.owner_name,
        statusLabel: completed ? 'Закрыта' : isExpiredOpen ? 'Превышение 24 ч' : 'Открыта',
        targetPath: '/pos?tab=shifts',
        targetLabel: 'Открыть смены',
        completed,
        isDueOverdue: isExpiredOpen,
      });
    }
  }

  // 9. Financial Obligations
  if (obligationsRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      obligation_number: string;
      obligation_type: string;
      counterparty_name_snapshot: string | null;
      amount_total: string;
      amount_settled: string;
      due_date: string | Date | null;
      occurred_at: string | Date;
      status: string;
    }>(obligationsRes)) {
      const completed = r.status === 'settled';
      const dueStr = r.due_date
        ? r.due_date instanceof Date
          ? r.due_date.toISOString().slice(0, 10)
          : String(r.due_date).slice(0, 10)
        : null;
      const isDueOverdue = Boolean(dueStr && dueStr < todayDate && !completed);
      const isReceivable =
        r.obligation_type === 'customer_receivable' ||
        r.obligation_type === 'supplier_refund_receivable';
      pushEvent({
        eventKey: `financial_obligations:${r.id}:${r.status}`,
        source: 'financial_obligations',
        sourceEntityId: r.id,
        categoryId: 'finance',
        categoryLabel: 'Финансы',
        severity: isDueOverdue ? 'critical' : 'info',
        title: `${isReceivable ? 'Дебиторка' : 'Обязательство'} ${r.obligation_number}${r.counterparty_name_snapshot ? ` · ${r.counterparty_name_snapshot}` : ''}`,
        detail: `Всего: ${r.amount_total} ₽, оплачено: ${r.amount_settled} ₽${dueStr ? `, срок: ${dueStr}` : ''}.`,
        valueLabel: formatRubLabel(Number(r.amount_total) - Number(r.amount_settled)),
        occurredAt: new Date(r.occurred_at).toISOString(),
        dueDate: dueStr,
        ownerName: null,
        statusLabel: completed
          ? 'Погашено'
          : isDueOverdue
            ? 'Просрочено'
            : r.status === 'partially_settled'
              ? 'Частично'
              : 'Открыто',
        targetPath: '/finance?tab=settlements',
        targetLabel: 'Открыть взаиморасчёты',
        completed,
        isDueOverdue,
      });
    }
  }

  // 10. Unmet Demand (lossless decimal formatting)
  if (missedRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      free_text_query: string | null;
      requested_qty: string | null;
      reason_code: string | null;
      comment: string | null;
      created_at: string | Date;
      product_name: string | null;
      owner_name: string | null;
    }>(missedRes)) {
      pushEvent({
        eventKey: `unmet_demand_entries:${r.id}`,
        source: 'unmet_demand_entries',
        sourceEntityId: r.id,
        categoryId: 'missed_demand',
        categoryLabel: 'Спрос',
        severity: 'info',
        title: `Упущенный спрос: ${r.product_name ?? r.free_text_query ?? 'Запрос клиента'}`,
        detail: r.comment ?? `Причина: ${r.reason_code ?? 'не указана'}.`,
        valueLabel: r.requested_qty ? formatQtyRu(r.requested_qty, { abs: true }) : null,
        occurredAt: new Date(r.created_at).toISOString(),
        dueDate: null,
        ownerName: r.owner_name,
        statusLabel: 'Зафиксировано',
        targetPath: '/missed-demand',
        targetLabel: 'Открыть упущенный спрос',
        completed: false,
        isDueOverdue: false,
      });
    }
  }

  // 11. Active Catalog Products Without Available Photo (single summary card)
  // NOTE (Iteration 1 limitation): `product_images` stores only `created_at` and hard-deletes
  // removed rows, so there is no trustworthy timestamp for "photo removed from existing product".
  if (missingPhotosRes) {
    const row = normalizeSqlRows<{
      total_missing: string;
      in_stock_missing: string;
      pending_missing: string;
      failed_missing: string;
    }>(missingPhotosRes)[0];
    const totalMissing = Number.parseInt(row?.total_missing ?? '0', 10) || 0;
    const inStockMissing = Number.parseInt(row?.in_stock_missing ?? '0', 10) || 0;
    const pendingMissing = Number.parseInt(row?.pending_missing ?? '0', 10) || 0;
    const failedMissing = Number.parseInt(row?.failed_missing ?? '0', 10) || 0;

    if (totalMissing > 0) {
      const detailParts: string[] = [
        `Активных товаров без доступного фото: ${totalMissing}.`,
        `В наличии: ${inStockMissing}.`,
      ];
      if (pendingMissing > 0) detailParts.push(`Без рабочей ссылки (ожидают локальной копии): ${pendingMissing}.`);
      if (failedMissing > 0) detailParts.push(`Ошибка загрузки: ${failedMissing}.`);
      detailParts.push('Приоритет списка: наличие → класс A/B → остальные.');

      pushEvent({
        eventKey: 'group:missing_photos:active',
        source: 'catalog_missing_photos',
        sourceEntityId: 'missing_photos',
        categoryId: 'catalog',
        categoryLabel: 'Каталог',
        severity: inStockMissing > 0 ? 'warning' : 'info',
        title: `Товары без фото: ${totalMissing}`,
        detail: detailParts.join(' '),
        valueLabel: `${totalMissing} поз.`,
        occurredAt: new Date().toISOString(),
        dueDate: null,
        ownerName: null,
        statusLabel: inStockMissing > 0 ? `В наличии: ${inStockMissing}` : 'Нужно фото',
        targetPath: '/products?photo=missing',
        targetLabel: 'Открыть товары без фото',
        completed: false,
        isDueOverdue: false,
        isGrouped: true,
        groupCount: totalMissing,
        inStockCount: inStockMissing,
        pendingCount: pendingMissing,
      });
    }
  }

  // 12. Technical Audit Logs — ONLY when explicitly requested (includeAudit=true) AND permitted.
  // Never shown on the home dashboard.
  if (auditRes) {
    for (const r of normalizeSqlRows<{
      id: string;
      action: string;
      entity_type: string;
      entity_id: string | null;
      result: string;
      created_at: string | Date;
      actor_name: string | null;
    }>(auditRes)) {
      pushEvent({
        eventKey: `audit_logs:${r.id}`,
        source: 'audit_logs',
        sourceEntityId: r.entity_id ?? r.id,
        categoryId: 'audit',
        categoryLabel: 'Аудит',
        severity: r.result === 'error' ? 'critical' : r.result === 'denied' ? 'warning' : 'info',
        title: `Тех. событие: ${r.action}`,
        detail: `Объект: ${r.entity_type}. Результат: ${r.result}.`,
        valueLabel: null,
        occurredAt: new Date(r.created_at).toISOString(),
        dueDate: null,
        ownerName: r.actor_name,
        statusLabel: r.result === 'denied' ? 'Отказ' : r.result === 'error' ? 'Ошибка' : 'Выполнено',
        targetPath: '/settings',
        targetLabel: 'Открыть журнал аудита',
        completed: r.result === 'success',
        isDueOverdue: false,
      });
    }
  }

  events.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    const sevRank = (s: DashboardEventSeverity) => (s === 'critical' ? 0 : s === 'warning' ? 1 : 2);
    if (!a.completed && !b.completed && sevRank(a.severity) !== sevRank(b.severity)) {
      return sevRank(a.severity) - sevRank(b.severity);
    }
    return a.occurredAt < b.occurredAt ? 1 : a.occurredAt > b.occurredAt ? -1 : 0;
  });

  return events;
}

export async function listDashboardEventsService(params: {
  actor: AuthUser;
  bucket: DashboardEventBucket;
  category?: DashboardEventCategoryId;
  source?: DashboardEventSource;
  severity?: DashboardEventSeverity;
  search?: string;
  from?: string;
  to?: string;
  includeAudit?: boolean;
  grouped?: boolean;
  limit: number;
  offset: number;
}): Promise<DashboardEventsResponse> {
  const perms = new Set(params.actor.permissions);
  const canAudit = perms.has('audit.read') || perms.has('settings.read');
  const includeAudit = params.includeAudit === true;
  const grouped = params.grouped !== false;

  // Fail closed when user explicitly requests audit_logs without permission
  if ((params.source === 'audit_logs' || params.category === 'audit') && includeAudit && !canAudit) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра технического аудита');
  }

  const timezone = await resolveStoreTimezone(db);
  const todayDate = formatCalendarDateInTimezone(new Date(), timezone);
  const allEvents = await collectAuthorizedEvents({
    actor: params.actor,
    timezone,
    todayDate,
    perSourceLimit: 50,
    includeAudit: includeAudit && canAudit,
    grouped,
  });

  // Base filters (category, source, severity, search, dates)
  const searchLower = params.search?.trim().toLowerCase() ?? '';
  const baseFiltered = allEvents.filter((ev) => {
    if (params.category && ev.categoryId !== params.category) return false;
    if (params.source && ev.source !== params.source) return false;
    if (params.severity && ev.severity !== params.severity) return false;
    if (params.from || params.to) {
      const day = formatCalendarDateInTimezone(ev.occurredAt, timezone);
      if (params.from && day < params.from) return false;
      if (params.to && day > params.to) return false;
    }
    if (searchLower) {
      const hay = `${ev.title} ${ev.detail} ${ev.categoryLabel} ${ev.ownerName ?? ''}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  const counts = {
    active: baseFiltered.filter((e) => !e.completed).length,
    overdue: baseFiltered.filter((e) => !e.completed && e.overdue).length,
    completed: baseFiltered.filter((e) => e.completed).length,
    all: baseFiltered.length,
  };

  const bucketFiltered = baseFiltered.filter((ev) => {
    if (params.bucket === 'active') return !ev.completed;
    if (params.bucket === 'overdue') return !ev.completed && ev.overdue;
    if (params.bucket === 'completed') return ev.completed;
    return true;
  });

  const sliced = bucketFiltered.slice(params.offset, params.offset + params.limit);

  return {
    timezone,
    todayDate,
    grouped,
    includeAudit: includeAudit && canAudit,
    items: sliced,
    counts,
    limit: params.limit,
    offset: params.offset,
    hasMore: params.offset + params.limit < bucketFiltered.length,
  };
}

function parseEventKeyParts(eventKey: string): { sourceEntityType: string; sourceEntityId: string | null } {
  const parts = eventKey.split(':');
  const sourceEntityType = parts[0] === 'group' ? `group_${parts[1] ?? 'event'}` : (parts[0] ?? 'event');
  const maybeUuid = parts[1];
  const isUuid =
    typeof maybeUuid === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(maybeUuid);
  return { sourceEntityType, sourceEntityId: isUuid ? maybeUuid : null };
}

export async function deferEventToTomorrowService(params: {
  actor: AuthUser;
  eventKey: string;
  reason?: string;
  requestId?: string | null;
}): Promise<{ eventKey: string; deferredUntilDate: string }> {
  if (!params.eventKey || params.eventKey.length < 3 || params.eventKey.length > 240) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Некорректный ключ события');
  }

  const timezone = await resolveStoreTimezone(db);
  const today = formatCalendarDateInTimezone(new Date(), timezone);
  const tomorrow = addDaysIso(today, 1);
  const { sourceEntityType, sourceEntityId } = parseEventKeyParts(params.eventKey);

  // Strictly personal reminder — NEVER mutates source document due_date!
  await db.execute(sql`
    INSERT INTO dashboard_event_overrides (
      user_id, event_key, source_entity_type, source_entity_id,
      deferred_until_date, snooze_reason, created_at, updated_at
    )
    VALUES (
      ${params.actor.id},
      ${params.eventKey},
      ${sourceEntityType},
      ${sourceEntityId},
      ${tomorrow}::date,
      ${params.reason ?? null},
      now(),
      now()
    )
    ON CONFLICT (user_id, event_key) DO UPDATE SET
      deferred_until_date = EXCLUDED.deferred_until_date,
      snooze_reason = EXCLUDED.snooze_reason,
      updated_at = now()
  `);

  await writeAuditLog({
    actorUserId: params.actor.id,
    source: 'api',
    action: 'dashboard.event.defer_tomorrow',
    entityType: 'dashboard_event_overrides',
    entityId: sourceEntityId,
    newValues: { eventKey: params.eventKey, deferredUntilDate: tomorrow, reason: params.reason ?? null },
    result: 'success',
    requestId: params.requestId,
  });

  return { eventKey: params.eventKey, deferredUntilDate: tomorrow };
}

export async function clearEventDeferService(params: {
  actor: AuthUser;
  eventKey: string;
  requestId?: string | null;
}): Promise<{ eventKey: string; cleared: true }> {
  await db.execute(sql`
    DELETE FROM dashboard_event_overrides
    WHERE user_id = ${params.actor.id}
      AND event_key = ${params.eventKey}
  `);

  await writeAuditLog({
    actorUserId: params.actor.id,
    source: 'api',
    action: 'dashboard.event.clear_defer',
    entityType: 'dashboard_event_overrides',
    newValues: { eventKey: params.eventKey },
    result: 'success',
    requestId: params.requestId,
  });

  return { eventKey: params.eventKey, cleared: true };
}
