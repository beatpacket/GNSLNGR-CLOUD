import {
  UNMET_DEMAND_DISCLAIMER,
  UNMET_DEMAND_WRITE_ROLES,
  type CreateUnmetDemandBody,
  type ListUnmetDemandQuery,
  type SummaryUnmetDemandQuery,
  type UnmetDemandEntryDto,
  type UnmetDemandListResponse,
  type UnmetDemandSummaryResponse,
} from '../../../shared/analytics-stage2b46.ts';
import type { RoleCode } from '../../../shared/rbac.ts';
import type { AuthUser } from '../../../shared/types.ts';
import { writeAuditLog } from '../repositories/audit.repository.ts';
import {
  insertUnmetDemandEntry,
  listActiveWarehousesForMissedDemand,
  queryUnmetDemandEntries,
  queryUnmetDemandMetricRows,
  resolveAutoMetadataForCreate,
} from '../repositories/missed-demand.repository.ts';
import { AppError } from './auth.service.ts';
import { computeUnmetDemandMetrics } from './missed-demand-calculator.ts';

export function hasUnmetDemandWriteRole(
  roles: ReadonlyArray<RoleCode | { code: RoleCode }>,
): boolean {
  return roles.some((role) => {
    const code = typeof role === 'string' ? role : role.code;
    return UNMET_DEMAND_WRITE_ROLES.includes(code);
  });
}

export function hasUnmetDemandReadAccess(user: Pick<AuthUser, 'permissions'>): boolean {
  return user.permissions.includes('sales.read') || user.permissions.includes('analytics.read');
}

export async function recordMissedDemandEntry(input: {
  body: CreateUnmetDemandBody;
  actor: AuthUser;
  requestId?: string | null;
}): Promise<UnmetDemandEntryDto> {
  const resolved = await resolveAutoMetadataForCreate(input.body);
  if (resolved.invalidReferenceMessage) {
    throw new AppError(404, 'NOT_FOUND', resolved.invalidReferenceMessage);
  }

  const created = await insertUnmetDemandEntry({
    warehouseId: resolved.warehouseId,
    productId: resolved.productId,
    categoryId: resolved.categoryId,
    freeTextQuery: input.body.freeTextQuery ?? null,
    requestedQty: input.body.requestedQty ?? null,
    reasonCode: input.body.reasonCode ?? null,
    analogOutcome: input.body.analogOutcome ?? null,
    offeredProductId: resolved.offeredProductId,
    channel: resolved.channel,
    comment: input.body.comment ?? null,
    estimatedUnitPrice: input.body.estimatedUnitPrice ?? null,
    createdByUserId: input.actor.id,
  });

  await writeAuditLog({
    actorUserId: input.actor.id,
    source: 'api',
    action: 'missed_demand.entry_created',
    entityType: 'unmet_demand_entry',
    entityId: created.id,
    newValues: {
      warehouseId: created.warehouseId,
      productId: created.productId,
      categoryId: created.categoryId,
      freeTextQuery: created.freeTextQuery,
      requestedQty: created.requestedQty,
      reasonCode: created.reasonCode,
      analogOutcome: created.analogOutcome,
      offeredProductId: created.offeredProductId,
      channel: created.channel,
      estimatedUnitPrice: created.estimatedUnitPrice,
      isComplete: created.isComplete,
    },
    result: 'success',
    requestId: input.requestId,
  });

  return created;
}

export async function getMissedDemandList(
  query: ListUnmetDemandQuery,
  actor: AuthUser,
): Promise<UnmetDemandListResponse> {
  const [{ items, total }, warehousesMeta] = await Promise.all([
    queryUnmetDemandEntries(query),
    listActiveWarehousesForMissedDemand(),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
    warehouses: warehousesMeta.warehouses,
    defaultWarehouseId: warehousesMeta.defaultWarehouseId,
    canCreate: hasUnmetDemandWriteRole(actor.roles),
  };
}

export async function getMissedDemandSummary(
  query: SummaryUnmetDemandQuery,
  actor: AuthUser,
): Promise<UnmetDemandSummaryResponse> {
  const [{ rows, stockByProductId }, warehousesMeta] = await Promise.all([
    queryUnmetDemandMetricRows(query),
    listActiveWarehousesForMissedDemand(),
  ]);

  const summary = computeUnmetDemandMetrics(rows, stockByProductId);

  const noteParts: string[] = [UNMET_DEMAND_DISCLAIMER];
  if (summary.estimatedLostRevenue.unpricedEntriesCount > 0) {
    noteParts.push(
      `Без подтверждённой цены осталось записей: ${summary.estimatedLostRevenue.unpricedEntriesCount} (неизвестная цена не подменяется нулём).`,
    );
  }
  if (summary.estimatedLostRevenue.assumedDefaultQtyEntriesCount > 0) {
    noteParts.push(
      `Для записей без указанного количества (${summary.estimatedLostRevenue.assumedDefaultQtyEntriesCount}) в оценке упущенной выручки принято 1 ед. за обращение.`,
    );
  }

  return {
    summary,
    warehouses: warehousesMeta.warehouses,
    defaultWarehouseId: warehousesMeta.defaultWarehouseId,
    canCreate: hasUnmetDemandWriteRole(actor.roles),
    limitationsNote: noteParts.join(' '),
  };
}
