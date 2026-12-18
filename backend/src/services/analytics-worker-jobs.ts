import { logger } from '../infrastructure/logging/logger.ts';
import type { ClaimedJob } from '../infrastructure/queue/job-queue.ts';
import {
  ANALYTICS_DAILY_JOB_TYPE,
  markCalcRunFailed,
  markCalcRunRunning,
  rebuildDailyMetricsForRun,
} from '../repositories/analytics.repository.ts';
import { writeAuditLog } from '../repositories/audit.repository.ts';

type AnalyticsJobHandler = (
  job: ClaimedJob,
  workerId: string,
) => Promise<Record<string, unknown>>;

export function createAnalyticsJobHandlers(): Record<string, AnalyticsJobHandler> {
  return {
    [ANALYTICS_DAILY_JOB_TYPE]: async (job, workerId) => {
      const calcRunId =
        typeof job.payload['calcRunId'] === 'string' && job.payload['calcRunId'].trim()
          ? job.payload['calcRunId'].trim()
          : null;

      if (!calcRunId) {
        throw new Error('analytics.rebuild_daily payload missing calcRunId');
      }

      const windowStart =
        typeof job.payload['windowStart'] === 'string' && job.payload['windowStart'].trim()
          ? job.payload['windowStart'].trim()
          : null;
      const windowEnd =
        typeof job.payload['windowEnd'] === 'string' && job.payload['windowEnd'].trim()
          ? job.payload['windowEnd'].trim()
          : null;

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
  };
}
