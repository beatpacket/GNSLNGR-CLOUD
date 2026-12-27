import { Router } from 'express';
import { z } from 'zod';
import {
  closeTaxRegimeAssignmentSchema,
  confirmNeedsReviewSchema,
  createFfdReferenceEntrySchema,
  createProductTaxAttributeSchema,
  createTaxActivityTypeSchema,
  createTaxPatentSchema,
  createTaxRegimeAssignmentSchema,
  createTaxRegimeVersionSchema,
  createTaxVatProfileSchema,
  FFD_REGISTRY_KINDS,
  PRE_FISCAL_DECISIONS,
  TAX_CLASSIFICATION_STATUSES,
  taxResolutionRequestSchema,
  updateTaxActivityTypeSchema,
  updateTaxPatentStatusSchema,
  createManualTaxEventSchema,
  createNpdIncomeReceiptSchema,
  createTaxPeriodSchema,
  ingestTaxEventsSchema,
  lockOrReopenTaxPeriodSchema,
  markNpdReceiptCancelledSchema,
  markNpdReceiptRegisteredSchema,
  resolveTaxReconciliationSchema,
  runTaxCalculationSchema,
  upsertTaxpayerProfileSchema,
} from '../../../../shared/index.ts';
import {
  confirmNeedsReviewValidationService,
  listPreFiscalValidationLogsService,
  previewTaxResolutionService,
  runPreFiscalValidationService,
} from '../../modules/taxes/pre-fiscal-validation.service.ts';
import {
  closeTaxRegimeAssignmentService,
  createFfdReferenceEntryService,
  createProductTaxAttributeService,
  createTaxActivityTypeService,
  createTaxPatentService,
  createTaxRegimeAssignmentService,
  createTaxRegimeVersionService,
  createTaxVatProfileService,
  getTaxOverviewService,
  getTaxpayerProfileService,
  listFfdReferenceRegistryService,
  listProductTaxAttributesService,
  listTaxActivityTypesService,
  listTaxLookupsService,
  listTaxPatentsService,
  listTaxRegimeAssignmentsService,
  listTaxRegimesService,
  listTaxRegimeVersionsService,
  listTaxVatProfilesService,
  type TaxActorContext,
  updateTaxActivityTypeService,
  updateTaxPatentStatusService,
  upsertTaxpayerProfileService,
} from '../../modules/taxes/tax-config.service.ts';
import {
  createManualTaxEventService,
  createNpdReceiptService,
  createTaxPeriodService,
  exportTaxRegisterService,
  getTaxRegisterEntriesService,
  ingestTaxEventsFromErpService,
  listNpdReceiptsService,
  listTaxEventsService,
  listTaxPeriodsService,
  listTaxReconciliationsService,
  listTaxRegistersService,
  markNpdReceiptCancelledService,
  markNpdReceiptRegisteredService,
  resolveTaxReconciliationService,
  runTaxCalculationService,
  runTaxReconciliationsService,
  transitionTaxPeriodStatusService,
} from '../../modules/taxes/tax-registers.service.ts';
import {
  type AuthenticatedRequest,
  requireAuth,
  requirePermission,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

/* ============================================================================
 * Stage 4B.0 — Modular REST API Router (/api/taxes/*)
 * Thin HTTP layer: auth, server-side RBAC, Zod input validation, service call.
 * ============================================================================ */

const uuidParamSchema = z.string().uuid('Ожидается корректный UUID');

const overviewQuerySchema = z.object({
  asOfDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата должна быть в формате YYYY-MM-DD')
    .optional(),
});

const regimeVersionsQuerySchema = z.object({
  taxRegimeId: z.string().uuid().optional(),
});

const productAttributesQuerySchema = z.object({
  classificationStatus: z.enum(TAX_CLASSIFICATION_STATUSES).optional(),
  productId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
});

const ffdRegistryQuerySchema = z.object({
  registryKind: z.enum(FFD_REGISTRY_KINDS).optional(),
  tagNumber: z.coerce.number().int().min(1000).max(9999).optional(),
});

const validationLogsQuerySchema = z.object({
  decision: z.enum(PRE_FISCAL_DECISIONS).optional(),
  documentId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

function buildTaxActor(req: AuthenticatedRequest): TaxActorContext {
  const user = req.authUser!;
  return {
    userId: user.id,
    roles: user.roles.map((r) => r.code),
    permissions: user.permissions,
    auditSource: 'web_ui',
    requestId: req.requestId ?? null,
  };
}

export const taxesRouter = Router();

taxesRouter.use(requireAuth);
taxesRouter.use(requirePermission('tax.read'));

// 1. Overview & Lookups
taxesRouter.get(
  '/overview',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = overviewQuerySchema.parse(req.query);
    const overview = await getTaxOverviewService(buildTaxActor(req), query.asOfDate);
    res.json(overview);
  }),
);

taxesRouter.get(
  '/lookups',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const lookups = await listTaxLookupsService(buildTaxActor(req));
    res.json(lookups);
  }),
);

// 2. Taxpayer Profile (IP)
taxesRouter.get(
  '/profile',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const profile = await getTaxpayerProfileService(buildTaxActor(req));
    res.json({ profile });
  }),
);

taxesRouter.put(
  '/profile',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = upsertTaxpayerProfileSchema.parse(req.body ?? {});
    const profile = await upsertTaxpayerProfileService(buildTaxActor(req), body);
    res.json({ profile });
  }),
);

// 3. Tax Regimes & Normative Versions
taxesRouter.get(
  '/regimes',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listTaxRegimesService(buildTaxActor(req));
    res.json({ items });
  }),
);

taxesRouter.get(
  '/regime-versions',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = regimeVersionsQuerySchema.parse(req.query);
    const items = await listTaxRegimeVersionsService(buildTaxActor(req), query);
    res.json({ items });
  }),
);

taxesRouter.post(
  '/regime-versions',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createTaxRegimeVersionSchema.parse(req.body ?? {});
    const item = await createTaxRegimeVersionService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

// 4. VAT Profiles
taxesRouter.get(
  '/vat-profiles',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listTaxVatProfilesService(buildTaxActor(req));
    res.json({ items });
  }),
);

taxesRouter.post(
  '/vat-profiles',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createTaxVatProfileSchema.parse(req.body ?? {});
    const item = await createTaxVatProfileService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

// 5. Activity Types
taxesRouter.get(
  '/activity-types',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listTaxActivityTypesService(buildTaxActor(req));
    res.json({ items });
  }),
);

taxesRouter.post(
  '/activity-types',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createTaxActivityTypeSchema.parse(req.body ?? {});
    const item = await createTaxActivityTypeService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

taxesRouter.patch(
  '/activity-types/:id',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = updateTaxActivityTypeSchema.parse(req.body ?? {});
    const item = await updateTaxActivityTypeService(buildTaxActor(req), id, body);
    res.json({ item });
  }),
);

// 6. Patents (PSN)
taxesRouter.get(
  '/patents',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listTaxPatentsService(buildTaxActor(req));
    res.json({ items });
  }),
);

taxesRouter.post(
  '/patents',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createTaxPatentSchema.parse(req.body ?? {});
    const item = await createTaxPatentService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

taxesRouter.patch(
  '/patents/:id/status',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = updateTaxPatentStatusSchema.parse(req.body ?? {});
    const item = await updateTaxPatentStatusService(buildTaxActor(req), id, body);
    res.json({ item });
  }),
);

// 7. Regime Assignments
taxesRouter.get(
  '/assignments',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listTaxRegimeAssignmentsService(buildTaxActor(req));
    res.json({ items });
  }),
);

taxesRouter.post(
  '/assignments',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createTaxRegimeAssignmentSchema.parse(req.body ?? {});
    const item = await createTaxRegimeAssignmentService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

taxesRouter.post(
  '/assignments/:id/close',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = closeTaxRegimeAssignmentSchema.parse(req.body ?? {});
    const result = await closeTaxRegimeAssignmentService(buildTaxActor(req), id, body.effectiveTo);
    res.json(result);
  }),
);

// 8. Product Tax Attributes (tag 1212 without DEFAULT 1; no 1214)
taxesRouter.get(
  '/product-attributes',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = productAttributesQuerySchema.parse(req.query);
    const items = await listProductTaxAttributesService(buildTaxActor(req), query);
    res.json({ items });
  }),
);

taxesRouter.post(
  '/product-attributes',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createProductTaxAttributeSchema.parse(req.body ?? {});
    const item = await createProductTaxAttributeService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

// 9. FFD Reference Registry
taxesRouter.get(
  '/ffd-registry',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = ffdRegistryQuerySchema.parse(req.query);
    const items = await listFfdReferenceRegistryService(buildTaxActor(req), query);
    res.json({ items });
  }),
);

taxesRouter.post(
  '/ffd-registry',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createFfdReferenceEntrySchema.parse(req.body ?? {});
    const item = await createFfdReferenceEntryService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

// 10. TaxRuleResolver Preview & Pre-Fiscal Validation Gate + Append-Only Logs
taxesRouter.post(
  '/resolve',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = taxResolutionRequestSchema.parse(req.body ?? {});
    const result = await previewTaxResolutionService(buildTaxActor(req), body);
    res.json(result);
  }),
);

taxesRouter.post(
  '/pre-fiscal-validate',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = taxResolutionRequestSchema.parse(req.body ?? {});
    const result = await runPreFiscalValidationService(buildTaxActor(req), body);
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  }),
);

taxesRouter.get(
  '/validation-logs',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = validationLogsQuerySchema.parse(req.query);
    const items = await listPreFiscalValidationLogsService(buildTaxActor(req), query);
    res.json({ items });
  }),
);

taxesRouter.post(
  '/validation-logs/:id/confirm-review',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = confirmNeedsReviewSchema.parse(req.body ?? {});
    const item = await confirmNeedsReviewValidationService(buildTaxActor(req), id, body);
    res.status(201).json({ item });
  }),
);

// ============================================================================
// Stage 4D.1 — Tax Periods, Events, Calculation Runs, Registers, Exports,
//              Reconciliations & Separate Non-KKT NPD Journal (no DELETE)
// ============================================================================

const taxEventsQuerySchema = z.object({
  dateFrom: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dateTo: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const exportFormatSchema = z.enum(['csv', 'json']).default('csv');

// 11. Tax Periods
taxesRouter.get(
  '/periods',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listTaxPeriodsService(buildTaxActor(req));
    res.json({ items });
  }),
);

taxesRouter.post(
  '/periods',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createTaxPeriodSchema.parse(req.body ?? {});
    const item = await createTaxPeriodService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

taxesRouter.post(
  '/periods/:id/transition',
  requirePermission('tax.period.lock'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = lockOrReopenTaxPeriodSchema.parse(req.body ?? {});
    const item = await transitionTaxPeriodStatusService(buildTaxActor(req), id, body);
    res.json({ item });
  }),
);

// 12. Append-Only Tax Events
taxesRouter.get(
  '/events',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = taxEventsQuerySchema.parse(req.query);
    const items = await listTaxEventsService(buildTaxActor(req), query);
    res.json({ items });
  }),
);

taxesRouter.post(
  '/events/manual',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createManualTaxEventSchema.parse(req.body ?? {});
    const result = await createManualTaxEventService(buildTaxActor(req), body);
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  }),
);

taxesRouter.post(
  '/events/ingest',
  requirePermission('tax.recalculate'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = ingestTaxEventsSchema.parse(req.body ?? {});
    const result = await ingestTaxEventsFromErpService(buildTaxActor(req), body);
    res.json(result);
  }),
);

// 13. Versioned Calculations, Registers & Exports
taxesRouter.post(
  '/calculations/run',
  requirePermission('tax.recalculate'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = runTaxCalculationSchema.parse(req.body ?? {});
    const result = await runTaxCalculationService(buildTaxActor(req), body);
    res.status(201).json(result);
  }),
);

taxesRouter.get(
  '/periods/:id/registers',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const items = await listTaxRegistersService(buildTaxActor(req), id);
    res.json({ items });
  }),
);

taxesRouter.get(
  '/registers/:id/entries',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const result = await getTaxRegisterEntriesService(buildTaxActor(req), id);
    res.json(result);
  }),
);

taxesRouter.get(
  '/registers/:id/export',
  requirePermission('tax.export'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const format = exportFormatSchema.parse(req.query['format']);
    const exported = await exportTaxRegisterService(buildTaxActor(req), id, format);
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.send(exported.body);
  }),
);

// 14. Reconciliations
taxesRouter.get(
  '/periods/:id/reconciliations',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const items = await listTaxReconciliationsService(buildTaxActor(req), id);
    res.json({ items });
  }),
);

taxesRouter.post(
  '/periods/:id/reconciliations/run',
  requirePermission('tax.recalculate'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const items = await runTaxReconciliationsService(buildTaxActor(req), id);
    res.status(201).json({ items });
  }),
);

taxesRouter.post(
  '/reconciliations/:id/resolve',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = resolveTaxReconciliationSchema.parse(req.body ?? {});
    const item = await resolveTaxReconciliationService(buildTaxActor(req), id, body.resolutionNote);
    res.json({ item });
  }),
);

// 15. Separate Non-KKT NPD Journal (422-FZ, BR-110)
taxesRouter.get(
  '/npd-receipts',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const items = await listNpdReceiptsService(buildTaxActor(req));
    res.json({ items });
  }),
);

taxesRouter.post(
  '/npd-receipts',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createNpdIncomeReceiptSchema.parse(req.body ?? {});
    const item = await createNpdReceiptService(buildTaxActor(req), body);
    res.status(201).json({ item });
  }),
);

taxesRouter.post(
  '/npd-receipts/:id/register',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = markNpdReceiptRegisteredSchema.parse(req.body ?? {});
    const item = await markNpdReceiptRegisteredService(buildTaxActor(req), id, body);
    res.json({ item });
  }),
);

taxesRouter.post(
  '/npd-receipts/:id/cancel',
  requirePermission('tax.configure'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const id = uuidParamSchema.parse(req.params['id']);
    const body = markNpdReceiptCancelledSchema.parse(req.body ?? {});
    const item = await markNpdReceiptCancelledService(buildTaxActor(req), id, body.cancelledReason);
    res.json({ item });
  }),
);
