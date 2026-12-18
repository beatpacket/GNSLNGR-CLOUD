import type {
  AnalyticsCalcRunDto,
  AnalyticsExcludedDocumentDto,
  AnalyticsExclusionsQuery,
  AnalyticsRecalculateBody,
  AnalyticsRecalculateResponse,
  AnalyticsRunsQuery,
  CreateAnalyticsExclusionBody,
} from '../../../shared/analytics.ts';
import {
  createQueuedDailyCalcRunAndJob,
  getAnalyticsExclusionById,
  insertAnalyticsExclusion,
  listAnalyticsCalcRuns,
  listAnalyticsExclusions,
  revokeAnalyticsExclusionById,
  targetEntityExistsForExclusion,
} from '../repositories/analytics.repository.ts';
import { writeAuditLog } from '../repositories/audit.repository.ts';
import { AppError } from './auth.service.ts';

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === '23505') return true;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object' && (cause as { code?: unknown }).code === '23505') {
    return true;
  }
  return false;
}

export async function getAnalyticsRuns(
  query: AnalyticsRunsQuery,
): Promise<{ items: AnalyticsCalcRunDto[] }> {
  const items = await listAnalyticsCalcRuns(query);
  return { items };
}

export async function requestAnalyticsRecalculation(params: {
  body: AnalyticsRecalculateBody;
  actorUserId: string;
  requestId?: string;
}): Promise<AnalyticsRecalculateResponse> {
  const result = await createQueuedDailyCalcRunAndJob({
    windowStart: params.body.windowStart,
    windowEnd: params.body.windowEnd,
    requestedByUserId: params.actorUserId,
    reason: params.body.reason,
  });

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: result.deduplicated
      ? 'analytics.recalculate_deduplicated'
      : 'analytics.recalculate_requested',
    entityType: 'analytics_calc_run',
    entityId: result.run.id,
    newValues: {
      jobId: result.jobId,
      deduplicated: result.deduplicated,
      windowStart: params.body.windowStart ?? null,
      windowEnd: params.body.windowEnd ?? null,
      reason: params.body.reason ?? null,
      requestSeq: result.run.requestSeq,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return result;
}

export async function getAnalyticsExclusions(
  query: AnalyticsExclusionsQuery,
): Promise<{ items: AnalyticsExcludedDocumentDto[] }> {
  const items = await listAnalyticsExclusions(query);
  return { items };
}

export async function createAnalyticsExclusion(params: {
  body: CreateAnalyticsExclusionBody;
  actorUserId: string;
  requestId?: string;
}): Promise<AnalyticsExcludedDocumentDto> {
  const targetCheck = await targetEntityExistsForExclusion(params.body);
  if (!targetCheck.exists) {
    throw new AppError(
      404,
      'EXCLUSION_TARGET_NOT_FOUND',
      'Указанная сущность для аналитического исключения не найдена',
    );
  }

  let created: AnalyticsExcludedDocumentDto;
  try {
    created = await insertAnalyticsExclusion(
      params.body,
      params.actorUserId,
      targetCheck.resolvedExternalId,
    );
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new AppError(
        409,
        'EXCLUSION_ALREADY_ACTIVE',
        'Для этой сущности уже существует активное аналитическое исключение',
      );
    }
    throw err;
  }

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: 'analytics.exclusion_created',
    entityType: 'analytics_excluded_document',
    entityId: created.id,
    newValues: {
      exclusionLevel: created.exclusionLevel,
      entityType: created.entityType,
      stockMovementId: created.stockMovementId,
      documentItemId: created.documentItemId,
      documentId: created.documentId,
      externalId: created.externalId,
      exclusionScope: created.exclusionScope,
      reason: created.reason,
      note: created.note,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return created;
}

export async function revokeAnalyticsExclusion(params: {
  id: string;
  actorUserId: string;
  revokeNote?: string;
  requestId?: string;
}): Promise<AnalyticsExcludedDocumentDto> {
  const existing = await getAnalyticsExclusionById(params.id);
  if (!existing) {
    throw new AppError(
      404,
      'EXCLUSION_NOT_FOUND',
      'Аналитическое исключение не найдено',
    );
  }
  if (!existing.isActive) {
    throw new AppError(
      409,
      'EXCLUSION_ALREADY_REVOKED',
      'Аналитическое исключение уже отозвано',
    );
  }

  const revoked = await revokeAnalyticsExclusionById(
    params.id,
    params.actorUserId,
    params.revokeNote,
  );
  if (!revoked) {
    throw new AppError(
      409,
      'EXCLUSION_ALREADY_REVOKED',
      'Аналитическое исключение уже отозвано',
    );
  }

  await writeAuditLog({
    actorUserId: params.actorUserId,
    source: 'api',
    action: 'analytics.exclusion_revoked',
    entityType: 'analytics_excluded_document',
    entityId: revoked.id,
    oldValues: {
      isActive: true,
      revokedAt: null,
      revokedByUserId: null,
    },
    newValues: {
      isActive: false,
      revokedAt: revoked.revokedAt,
      revokedByUserId: revoked.revokedByUserId,
      revokeNote: revoked.revokeNote,
    },
    result: 'success',
    requestId: params.requestId,
  });

  return revoked;
}
