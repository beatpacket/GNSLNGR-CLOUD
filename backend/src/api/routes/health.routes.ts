import { Router } from 'express';
import {
  APP_VERSION,
  type HealthLiveResponse,
  type HealthReadyResponse,
} from '../../../../shared/index.ts';
import { checkDatabaseHealth } from '../../infrastructure/database/pool.ts';
import { getWorkerHealthSnapshot } from '../../infrastructure/queue/job-queue.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const healthRouter = Router();

healthRouter.get('/health/live', (_req, res) => {
  const payload: HealthLiveResponse = {
    status: 'ok',
    service: 'gunslinger-erp-api',
    version: APP_VERSION,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
  };
  res.status(200).json(payload);
});

healthRouter.get(
  '/health/ready',
  asyncHandler(async (_req, res) => {
    const dbStatus = await checkDatabaseHealth();
    const payload: HealthReadyResponse = {
      status: dbStatus.connected ? 'ready' : 'not_ready',
      database: dbStatus,
      timestamp: new Date().toISOString(),
    };
    res.status(dbStatus.connected ? 200 : 503).json(payload);
  }),
);

// Independent worker status endpoint (per 04_ARCHITECTURE.md §17.4: worker downtime never fails /health/ready)
healthRouter.get(
  '/health/worker',
  asyncHandler(async (_req, res) => {
    const snapshot = await getWorkerHealthSnapshot();
    res.status(200).json(snapshot);
  }),
);
