import { Router } from 'express';
import {
  integrationImportResultsQuerySchema,
  integrationJobsQuerySchema,
  integrationSyncRunsQuerySchema,
} from '../../../../shared/index.ts';
import {
  getIntegrationImportResults,
  getIntegrationJobs,
  getIntegrationsOverview,
  getIntegrationSyncRuns,
} from '../../services/integrations.service.ts';
import { requireAuth, requirePermission } from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const integrationsRouter = Router();

integrationsRouter.use(requireAuth);
integrationsRouter.use(requirePermission('settings.read'));

integrationsRouter.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    const overview = await getIntegrationsOverview();
    res.json(overview);
  }),
);

integrationsRouter.get(
  '/sync-runs',
  asyncHandler(async (req, res) => {
    const query = integrationSyncRunsQuerySchema.parse(req.query);
    const result = await getIntegrationSyncRuns(query);
    res.json(result);
  }),
);

integrationsRouter.get(
  '/import-results',
  asyncHandler(async (req, res) => {
    const query = integrationImportResultsQuerySchema.parse(req.query);
    const result = await getIntegrationImportResults(query);
    res.json(result);
  }),
);

integrationsRouter.get(
  '/jobs',
  asyncHandler(async (req, res) => {
    const query = integrationJobsQuerySchema.parse(req.query);
    const result = await getIntegrationJobs(query);
    res.json(result);
  }),
);
