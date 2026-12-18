import { Router } from 'express';
import {
  documentsRegistryQuerySchema,
  documentSummaryQuerySchema,
} from '../../../../shared/index.ts';
import {
  getDocumentDetail,
  getDocumentsList,
  getDocumentsSummary,
} from '../../services/documents.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const documentsRouter = Router();

documentsRouter.use(requireAuth);
documentsRouter.use(requirePermission('documents.read'));

documentsRouter.get(
  '/summary',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = documentSummaryQuerySchema.parse(req.query);
    const summary = await getDocumentsSummary(query.scope, req.authUser!.permissions);
    res.json(summary);
  }),
);

documentsRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = documentsRegistryQuerySchema.parse(req.query);
    const result = await getDocumentsList(query, req.authUser!.permissions);
    res.json(result);
  }),
);

documentsRouter.get(
  '/:docType/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getDocumentDetail(
      String(req.params['docType'] || ''),
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);
