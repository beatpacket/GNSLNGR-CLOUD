import { Router } from 'express';
import {
  archiveCustomerSchema,
  checkCustomerDuplicatesSchema,
  createCustomerSchema,
  CUSTOMER_LIFECYCLE_ROLES,
  customersQuerySchema,
  mergeCustomerExecuteSchema,
  mergeCustomerPreviewSchema,
  restoreCustomerSchema,
  updateCustomerSchema,
} from '../../../../shared/index.ts';
import {
  archiveCustomerService,
  checkCustomerDuplicatesService,
  createCustomerService,
  executeCustomerMergeService,
  previewCustomerMergeService,
  restoreCustomerService,
  updateCustomerService,
  type CustomerActorContext,
} from '../../services/customers-operational.service.ts';
import {
  getCustomerDetail,
  getCustomersList,
  getCustomersSummary,
} from '../../services/customers.service.ts';
import {
  requireAnyRole,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

function buildActor(req: AuthenticatedRequest): CustomerActorContext {
  return {
    userId: req.authUser!.id,
    roles: req.authUser!.roles,
    permissions: req.authUser!.permissions,
    auditSource: 'api',
    requestId: req.requestId ?? null,
  };
}

export const customersRouter = Router();

customersRouter.use(requireAuth);
customersRouter.use(requirePermission('customers.read'));

customersRouter.get(
  '/summary',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const summary = await getCustomersSummary(req.authUser!.permissions);
    res.json(summary);
  }),
);

customersRouter.post(
  '/check-duplicates',
  requirePermission('customers.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = checkCustomerDuplicatesSchema.parse(req.body ?? {});
    const result = await checkCustomerDuplicatesService(buildActor(req), body);
    res.json(result);
  }),
);

customersRouter.post(
  '/merge/preview',
  requirePermission('customers.write'),
  requireAnyRole(CUSTOMER_LIFECYCLE_ROLES),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = mergeCustomerPreviewSchema.parse(req.body ?? {});
    const preview = await previewCustomerMergeService(buildActor(req), body);
    res.json(preview);
  }),
);

customersRouter.post(
  '/merge',
  requirePermission('customers.write'),
  requireAnyRole(CUSTOMER_LIFECYCLE_ROLES),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = mergeCustomerExecuteSchema.parse(req.body ?? {});
    const result = await executeCustomerMergeService(buildActor(req), body);
    res.json(result);
  }),
);

customersRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = customersQuerySchema.parse(req.query);
    const result = await getCustomersList(query, req.authUser!.permissions);
    res.json(result);
  }),
);

customersRouter.post(
  '/',
  requirePermission('customers.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createCustomerSchema.parse(req.body ?? {});
    const created = await createCustomerService(buildActor(req), body);
    res.status(201).json(created);
  }),
);

customersRouter.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getCustomerDetail(
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);

customersRouter.patch(
  '/:id',
  requirePermission('customers.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = updateCustomerSchema.parse(req.body ?? {});
    const updated = await updateCustomerService(
      buildActor(req),
      String(req.params['id'] || ''),
      body,
    );
    res.json(updated);
  }),
);

customersRouter.post(
  '/:id/archive',
  requirePermission('customers.write'),
  requireAnyRole(CUSTOMER_LIFECYCLE_ROLES),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = archiveCustomerSchema.parse(req.body ?? {});
    const updated = await archiveCustomerService(
      buildActor(req),
      String(req.params['id'] || ''),
      body,
    );
    res.json(updated);
  }),
);

customersRouter.post(
  '/:id/restore',
  requirePermission('customers.write'),
  requireAnyRole(CUSTOMER_LIFECYCLE_ROLES),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = restoreCustomerSchema.parse(req.body ?? {});
    const updated = await restoreCustomerService(
      buildActor(req),
      String(req.params['id'] || ''),
      body,
    );
    res.json(updated);
  }),
);
