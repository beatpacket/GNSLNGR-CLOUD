import {
  ANALYTICS_ASSORTMENT_JOB_TYPE,
  ANALYTICS_BASKET_JOB_TYPE,
} from '../../../shared/analytics-stage2b42.ts';
import { ANALYTICS_RFM_JOB_TYPE } from '../../../shared/analytics-stage2b44.ts';
import { ANALYTICS_FORECAST_JOB_TYPE } from '../../../shared/analytics-stage2b45.ts';
import { logger } from '../infrastructure/logging/logger.ts';
import type { ClaimedJob } from '../infrastructure/queue/job-queue.ts';
import {
  ANALYTICS_DAILY_JOB_TYPE,
  markCalcRunFailed,
  markCalcRunRunning,
  rebuildDailyMetricsForRun,
} from '../repositories/analytics.repository.ts';
import {
  rebuildAssortmentSnapshotForRun,
  rebuildBasketPairsForRun,
} from '../repositories/analytics-stage2b42.repository.ts';
import { rebuildRfmMetricsForRun } from '../repositories/analytics-stage2b44.repository.ts';
import { rebuildForecastsForRun } from '../repositories/analytics-stage2b45.repository.ts';
import { writeAuditLog } from '../repositories/audit.repository.ts';

type AnalyticsJobHandler = (
  job: ClaimedJob,
  workerId: string,
) => Promise<Record<string, unknown>>;

function parseJobPayloadStrings(job: ClaimedJob): {
  calcRunId: string | null;
  windowStart: string | null;
  windowEnd: string | null;
} {
  return {
    calcRunId:
      typeof job.payload['calcRunId'] === 'string' && job.payload['calcRunId'].trim()
        ? job.payload['calcRunId'].trim()
        : null,
    windowStart:
      typeof job.payload['windowStart'] === 'string' && job.payload['windowStart'].trim()
        ? job.payload['windowStart'].trim()
        : null,
    windowEnd:
      typeof job.payload['windowEnd'] === 'string' && job.payload['windowEnd'].trim()
        ? job.payload['windowEnd'].trim()
        : null,
  };
}

export function createAnalyticsJobHandlers(): Record<string, AnalyticsJobHandler> {
  return {
    [ANALYTICS_DAILY_JOB_TYPE]: async (job, workerId) => {
      const { calcRunId, windowStart, windowEnd } = parseJobPayloadStrings(job);
      if (!calcRunId) {
        throw new Error('analytics.rebuild_daily payload missing calcRunId');
      }

      await markCalcRunRunning(calcRunId);

      try {
        const result = await rebuildDailyMetricsForRun({
          calcRunId,
          windowStart,
          windowEnd,
        });

        await writeAuditLog({
          source: 'worker',
          action: result.published
            ? 'analytics.calc_run_published'
            : 'analytics.calc_run_completed_superseded',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            published: result.published,
            superseded: result.superseded,
            windowStart: result.windowStart,
            windowEnd: result.windowEnd,
            rowsProductMetrics: result.rowsProductMetrics,
            rowsSalesMetrics: result.rowsSalesMetrics,
            missingCostRowsCount: result.missingCostRowsCount,
            openDiscrepanciesCount: result.openDiscrepanciesCount,
            exclusionsAppliedCount: result.exclusionsAppliedCount,
          },
          result: 'success',
        });

        return {
          ok: true,
          calcRunId,
          workerId,
          published: result.published,
          superseded: result.superseded,
          windowStart: result.windowStart,
          windowEnd: result.windowEnd,
          rowsProductMetrics: result.rowsProductMetrics,
          rowsSalesMetrics: result.rowsSalesMetrics,
          exclusionsAppliedCount: result.exclusionsAppliedCount,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          await markCalcRunFailed(calcRunId, message);
        } catch (markErr) {
          logger.error('Failed to mark analytics calc run as failed', {
            calcRunId,
            error: markErr,
          });
        }

        await writeAuditLog({
          source: 'worker',
          action: 'analytics.calc_run_failed',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            error: message.slice(0, 1000),
          },
          result: 'error',
        });

        throw err;
      }
    },

    [ANALYTICS_ASSORTMENT_JOB_TYPE]: async (job, workerId) => {
      const { calcRunId, windowStart, windowEnd } = parseJobPayloadStrings(job);
      if (!calcRunId) {
        throw new Error('analytics.rebuild_assortment payload missing calcRunId');
      }

      await markCalcRunRunning(calcRunId);

      try {
        const result = await rebuildAssortmentSnapshotForRun({
          calcRunId,
          windowStart,
          windowEnd,
        });

        await writeAuditLog({
          source: 'worker',
          action: result.published
            ? 'analytics.assortment_run_published'
            : 'analytics.assortment_run_completed_superseded',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            published: result.published,
            superseded: result.superseded,
            windowStart: result.windowStart,
            windowEnd: result.windowEnd,
            totalProducts: result.totalProducts,
            eligibleProducts: result.eligibleProducts,
            excludedProducts: result.excludedProducts,
            openDiscrepanciesCount: result.openDiscrepanciesCount,
          },
          result: 'success',
        });

        return {
          ok: true,
          calcRunId,
          workerId,
          published: result.published,
          superseded: result.superseded,
          windowStart: result.windowStart,
          windowEnd: result.windowEnd,
          totalProducts: result.totalProducts,
          eligibleProducts: result.eligibleProducts,
          excludedProducts: result.excludedProducts,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          await markCalcRunFailed(calcRunId, message);
        } catch (markErr) {
          logger.error('Failed to mark assortment calc run as failed', {
            calcRunId,
            error: markErr,
          });
        }

        await writeAuditLog({
          source: 'worker',
          action: 'analytics.assortment_run_failed',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            error: message.slice(0, 1000),
          },
          result: 'error',
        });

        throw err;
      }
    },

    [ANALYTICS_BASKET_JOB_TYPE]: async (job, workerId) => {
      const { calcRunId, windowStart, windowEnd } = parseJobPayloadStrings(job);
      if (!calcRunId) {
        throw new Error('analytics.rebuild_basket payload missing calcRunId');
      }

      await markCalcRunRunning(calcRunId);

      try {
        const result = await rebuildBasketPairsForRun({
          calcRunId,
          windowStart,
          windowEnd,
        });

        await writeAuditLog({
          source: 'worker',
          action: result.published
            ? 'analytics.basket_run_published'
            : 'analytics.basket_run_completed_superseded',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            published: result.published,
            superseded: result.superseded,
            windowStart: result.windowStart,
            windowEnd: result.windowEnd,
            directedPairsCount: result.directedPairsCount,
            totalCleanChecks: result.totalCleanChecks,
            totalMultiItemChecks: result.totalMultiItemChecks,
            exclusionsAppliedCount: result.exclusionsAppliedCount,
          },
          result: 'success',
        });

        return {
          ok: true,
          calcRunId,
          workerId,
          published: result.published,
          superseded: result.superseded,
          windowStart: result.windowStart,
          windowEnd: result.windowEnd,
          directedPairsCount: result.directedPairsCount,
          totalCleanChecks: result.totalCleanChecks,
          totalMultiItemChecks: result.totalMultiItemChecks,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          await markCalcRunFailed(calcRunId, message);
        } catch (markErr) {
          logger.error('Failed to mark basket calc run as failed', {
            calcRunId,
            error: markErr,
          });
        }

        await writeAuditLog({
          source: 'worker',
          action: 'analytics.basket_run_failed',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            error: message.slice(0, 1000),
          },
          result: 'error',
        });

        throw err;
      }
    },

    [ANALYTICS_RFM_JOB_TYPE]: async (job, workerId) => {
      const { calcRunId } = parseJobPayloadStrings(job);
      if (!calcRunId) {
        throw new Error('analytics.rebuild_rfm payload missing calcRunId');
      }

      await markCalcRunRunning(calcRunId);

      try {
        const result = await rebuildRfmMetricsForRun({ calcRunId });

        await writeAuditLog({
          source: 'worker',
          action: result.published
            ? 'analytics.rfm_run_published'
            : 'analytics.rfm_run_completed_superseded',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            published: result.published,
            superseded: result.superseded,
            totalUnmergedCustomers: result.totalUnmergedCustomers,
            activeCustomers: result.activeCustomers,
            zeroPurchaseCustomers: result.zeroPurchaseCustomers,
            identifiedRevenueShareOfGrossPct: result.identifiedRevenueShareOfGrossPct,
          },
          result: 'success',
        });

        return {
          ok: true,
          calcRunId,
          workerId,
          published: result.published,
          superseded: result.superseded,
          totalUnmergedCustomers: result.totalUnmergedCustomers,
          activeCustomers: result.activeCustomers,
          zeroPurchaseCustomers: result.zeroPurchaseCustomers,
          identifiedRevenueShareOfGrossPct: result.identifiedRevenueShareOfGrossPct,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          await markCalcRunFailed(calcRunId, message);
        } catch (markErr) {
          logger.error('Failed to mark RFM calc run as failed', {
            calcRunId,
            error: markErr,
          });
        }

        await writeAuditLog({
          source: 'worker',
          action: 'analytics.rfm_run_failed',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            error: message.slice(0, 1000),
          },
          result: 'error',
        });

        throw err;
      }
    },

    [ANALYTICS_FORECAST_JOB_TYPE]: async (job, workerId) => {
      const { calcRunId } = parseJobPayloadStrings(job);
      if (!calcRunId) {
        throw new Error('analytics.rebuild_forecasts payload missing calcRunId');
      }

      await markCalcRunRunning(calcRunId);

      try {
        const result = await rebuildForecastsForRun({ calcRunId });

        await writeAuditLog({
          source: 'worker',
          action: result.published
            ? 'analytics.forecast_run_published'
            : 'analytics.forecast_run_completed_superseded',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            published: result.published,
            superseded: result.superseded,
            windowStart: result.windowStart,
            windowEnd: result.windowEnd,
            fullMonthsCount: result.fullMonthsCount,
            storeRows: result.storeRows,
            categoryRows: result.categoryRows,
            productRows: result.productRows,
            totalRows: result.totalRows,
            s0NullCount: result.s0NullCount,
            fallbackTriggeredCount: result.fallbackTriggeredCount,
            blockedRopCount: result.blockedRopCount,
            overriddenCount: result.overriddenCount,
          },
          result: 'success',
        });

        return {
          ok: true,
          calcRunId,
          workerId,
          published: result.published,
          superseded: result.superseded,
          totalRows: result.totalRows,
          s0NullCount: result.s0NullCount,
          fallbackTriggeredCount: result.fallbackTriggeredCount,
          blockedRopCount: result.blockedRopCount,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          await markCalcRunFailed(calcRunId, message);
        } catch (markErr) {
          logger.error('Failed to mark forecast calc run as failed', {
            calcRunId,
            error: markErr,
          });
        }

        await writeAuditLog({
          source: 'worker',
          action: 'analytics.forecast_run_failed',
          entityType: 'analytics_calc_run',
          entityId: calcRunId,
          newValues: {
            workerId,
            jobId: job.id,
            error: message.slice(0, 1000),
          },
          result: 'error',
        });

        throw err;
      }
    },
  };
}

