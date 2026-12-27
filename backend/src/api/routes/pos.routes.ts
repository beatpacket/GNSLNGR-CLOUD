import { Router } from 'express';
import { z } from 'zod';
import {
  salesCustomerSearchQuerySchema,
  salesProductSearchQuerySchema,
} from '../../../../shared/index.ts';
import {
  closeCashShiftSchema,
  createCashRegisterSchema,
  createCashShiftOperationSchema,
  createKktRegistrationSchema,
  fiscalizeExistingDocumentSchema,
  POS_OPERATION_FISCAL_FILTERS,
  posCheckoutReturnSchema,
  posCheckoutSaleSchema,
  reconcileFiscalAttemptSchema,
  retryFiscalReceiptSchema,
  updateCashRegisterSchema,
  updateKktRegistrationSchema,
  openCashShiftSchema,
} from '../../../../shared/pos-stage4b.ts';
import {
  addCashShiftOperationService,
  closeCashShiftService,
  getCashShiftDetailService,
  listCashShiftsService,
  openCashShiftService,
} from '../../modules/pos/cash-shift.service.ts';
import {
  getFiscalReceiptDetailService,
  listFiscalReceiptsService,
  queryFiscalAttemptStatusService,
  reconcileFiscalAttemptService,
  retryFiscalReceiptService,
} from '../../modules/pos/fiscal-orchestrator.service.ts';
import {
  checkKktHealthService,
  createCashRegisterService,
  createKktRegistrationService,
  listCashRegistersService,
  listKktRegistrationsService,
  type PosActorContext,
  updateCashRegisterService,
  updateKktRegistrationService,
} from '../../modules/pos/kkt-management.service.ts';
import {
  fiscalizeExistingDocumentService,
  getPosWorkspaceContextService,
  listPosOperationsService,
  posCheckoutReturnService,
  posCheckoutSaleService,
} from '../../modules/pos/pos-operations.service.ts';
import { AppError } from '../../services/auth.service.ts';
import { getPosRelatedProductsRepo } from '../../repositories/sales.repository.ts';
import { getReturnableSaleDetailService } from '../../services/returns-operational.service.ts';
import {
  searchSalesCustomersService,
  searchSalesProductsService,
} from '../../services/sales-operational.service.ts';
import {
  type AuthenticatedRequest,
  requireAuth,
  requirePermission,
} from '../middleware/auth.middleware.ts';

/* ============================================================================
 * Stage 4B — Unified POS & KKT / Fiscalization REST API (/api/v1/pos/*)
 * ============================================================================ */

const uuidParamSchema = z.string().uuid('Ожидается корректный UUID');

function buildActor(req: AuthenticatedRequest): PosActorContext {
  const user = req.authUser;
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Требуется аутентификация');
  }
  return {
    userId: user.id,
    fullName: user.fullName,
    roles: user.roles.map((r) => r.code),
    permissions: user.permissions,
    auditSource: 'api',
    requestId: req.requestId ?? null,
  };
}

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные входные данные POS/ККТ', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

function parseUuidParam(raw: unknown, name: string): string {
  const parsed = uuidParamSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', `Некорректный параметр ${name}`);
  }
  return parsed.data;
}

export const posRouter = Router();

// Every POS/KKT route requires valid server session
posRouter.use(requireAuth);

// 1. Workspace Context & Catalog/Customer Search (reuses existing Stage 4A.3/4A.4 catalog search)
posRouter.get('/context', async (req, res, next) => {
  try {
    const cashRegisterId =
      typeof req.query.cashRegisterId === 'string' && req.query.cashRegisterId
        ? parseUuidParam(req.query.cashRegisterId, 'cashRegisterId')
        : undefined;
    const data = await getPosWorkspaceContextService(buildActor(req), cashRegisterId);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

posRouter.get('/products/search', requirePermission('pos.operate'), async (req, res, next) => {
  try {
    const query = salesProductSearchQuerySchema.parse(req.query);
    const actor = buildActor(req);
    const items = await searchSalesProductsService(actor, query);
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.get('/products/related', requirePermission('pos.operate'), async (req, res, next) => {
  try {
    const warehouseId =
      typeof req.query.warehouseId === 'string' && req.query.warehouseId
        ? parseUuidParam(req.query.warehouseId, 'warehouseId')
        : undefined;
    const rawIds = typeof req.query.productIds === 'string' ? req.query.productIds : '';
    const anchorProductIds = rawIds
      .split(',')
      .map((s) => s.trim())
      .filter((s) => uuidParamSchema.safeParse(s).success)
      .slice(0, 12);
    const limit =
      typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit)
        ? Math.min(Math.max(Number(req.query.limit), 1), 16)
        : 8;
    const items = await getPosRelatedProductsRepo({
      anchorProductIds,
      warehouseId,
      limit,
    });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.get('/customers/search', requirePermission('pos.operate'), async (req, res, next) => {
  try {
    const query = salesCustomerSearchQuerySchema.parse(req.query);
    const actor = buildActor(req);
    const items = await searchSalesCustomersService(actor, query);
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.get(
  '/sales/:saleId/returnable',
  requirePermission('pos.operate'),
  async (req, res, next) => {
    try {
      const saleId = parseUuidParam(req.params.saleId, 'saleId');
      const actor = buildActor(req);
      const detail = await getReturnableSaleDetailService(actor, saleId);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  },
);

// 2. Cash Registers Management
posRouter.get('/registers', async (req, res, next) => {
  try {
    const items = await listCashRegistersService(buildActor(req));
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.post('/registers', requirePermission('pos.kkt.manage'), async (req, res, next) => {
  try {
    const body = parseBody(createCashRegisterSchema, req.body);
    const register = await createCashRegisterService(buildActor(req), body);
    res.status(201).json({ register });
  } catch (err) {
    next(err);
  }
});

posRouter.patch('/registers/:id', requirePermission('pos.kkt.manage'), async (req, res, next) => {
  try {
    const id = parseUuidParam(req.params.id, 'id');
    const body = parseBody(updateCashRegisterSchema, req.body);
    const register = await updateCashRegisterService(buildActor(req), id, body);
    res.json({ register });
  } catch (err) {
    next(err);
  }
});

// 3. KKT Registrations Management (pos.kkt.manage for mutations, pos.fiscal.read for reads)
posRouter.get('/kkt-registrations', async (req, res, next) => {
  try {
    const cashRegisterId =
      typeof req.query.cashRegisterId === 'string' && req.query.cashRegisterId
        ? parseUuidParam(req.query.cashRegisterId, 'cashRegisterId')
        : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const items = await listKktRegistrationsService(buildActor(req), { cashRegisterId, status });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.post(
  '/kkt-registrations',
  requirePermission('pos.kkt.manage'),
  async (req, res, next) => {
    try {
      const body = parseBody(createKktRegistrationSchema, req.body);
      const registration = await createKktRegistrationService(buildActor(req), body);
      res.status(201).json({ registration });
    } catch (err) {
      next(err);
    }
  },
);

posRouter.patch(
  '/kkt-registrations/:id',
  requirePermission('pos.kkt.manage'),
  async (req, res, next) => {
    try {
      const id = parseUuidParam(req.params.id, 'id');
      const body = parseBody(updateKktRegistrationSchema, req.body);
      const registration = await updateKktRegistrationService(buildActor(req), id, body);
      res.json({ registration });
    } catch (err) {
      next(err);
    }
  },
);

posRouter.post('/kkt-registrations/:id/health-check', async (req, res, next) => {
  try {
    const id = parseUuidParam(req.params.id, 'id');
    const result = await checkKktHealthService(buildActor(req), id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// 4. Cash Shifts Lifecycle
posRouter.get('/shifts', async (req, res, next) => {
  try {
    const cashRegisterId =
      typeof req.query.cashRegisterId === 'string' && req.query.cashRegisterId
        ? parseUuidParam(req.query.cashRegisterId, 'cashRegisterId')
        : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const limit =
      typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit)
        ? Math.min(Number(req.query.limit), 100)
        : 50;
    const items = await listCashShiftsService(buildActor(req), { cashRegisterId, status, limit });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.get('/shifts/:id', async (req, res, next) => {
  try {
    const id = parseUuidParam(req.params.id, 'id');
    const shift = await getCashShiftDetailService(buildActor(req), id);
    res.json({ shift });
  } catch (err) {
    next(err);
  }
});

posRouter.post('/shifts/open', requirePermission('pos.shift.manage'), async (req, res, next) => {
  try {
    const body = parseBody(openCashShiftSchema, req.body);
    const result = await openCashShiftService(buildActor(req), body);
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});

posRouter.post(
  '/shifts/:id/operations',
  requirePermission('pos.shift.manage'),
  async (req, res, next) => {
    try {
      const id = parseUuidParam(req.params.id, 'id');
      const body = parseBody(createCashShiftOperationSchema, req.body);
      const result = await addCashShiftOperationService(buildActor(req), id, body);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  },
);

posRouter.post(
  '/shifts/:id/close',
  requirePermission('pos.shift.manage'),
  async (req, res, next) => {
    try {
      const id = parseUuidParam(req.params.id, 'id');
      const body = parseBody(closeCashShiftSchema, req.body);
      const result = await closeCashShiftService(buildActor(req), id, body);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

// 5. POS Operations (Checkout Sale, Checkout Return, Fiscalize Existing, Search Operations by Fiscal Status)
posRouter.get('/operations', async (req, res, next) => {
  try {
    const rawFilter = typeof req.query.fiscalFilter === 'string' ? req.query.fiscalFilter : 'all';
    const fiscalFilter = (POS_OPERATION_FISCAL_FILTERS as readonly string[]).includes(rawFilter)
      ? (rawFilter as (typeof POS_OPERATION_FISCAL_FILTERS)[number])
      : 'all';
    const rawDocType = typeof req.query.documentType === 'string' ? req.query.documentType : 'all';
    const documentType =
      rawDocType === 'sale' || rawDocType === 'return' ? rawDocType : 'all';
    const cashShiftId =
      typeof req.query.cashShiftId === 'string' && req.query.cashShiftId
        ? parseUuidParam(req.query.cashShiftId, 'cashShiftId')
        : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const limit =
      typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit)
        ? Math.min(Number(req.query.limit), 200)
        : 60;

    const items = await listPosOperationsService(buildActor(req), {
      fiscalFilter,
      documentType,
      cashShiftId,
      search,
      limit,
    });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.post(
  '/checkout/sale',
  requirePermission('pos.operate'),
  async (req, res, next) => {
    try {
      const body = parseBody(posCheckoutSaleSchema, req.body);
      const result = await posCheckoutSaleService(buildActor(req), body);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  },
);

posRouter.post(
  '/checkout/return',
  requirePermission('pos.operate'),
  async (req, res, next) => {
    try {
      const body = parseBody(posCheckoutReturnSchema, req.body);
      const result = await posCheckoutReturnService(buildActor(req), body);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  },
);

posRouter.post('/fiscal/dispatch', async (req, res, next) => {
  try {
    const body = parseBody(fiscalizeExistingDocumentSchema, req.body);
    const result = await fiscalizeExistingDocumentService(buildActor(req), body);
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});

// 6. Fiscal Receipts, Attempts, Unknown-Outcome Reconciliation & Safe Retry
posRouter.get('/fiscal/receipts', async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const documentType =
      typeof req.query.documentType === 'string' ? req.query.documentType : undefined;
    const cashShiftId =
      typeof req.query.cashShiftId === 'string' && req.query.cashShiftId
        ? parseUuidParam(req.query.cashShiftId, 'cashShiftId')
        : undefined;
    const onlyReconciliationQueue = req.query.onlyReconciliationQueue === 'true';
    const limit =
      typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit)
        ? Math.min(Number(req.query.limit), 200)
        : 100;
    const items = await listFiscalReceiptsService(buildActor(req), {
      status,
      documentType,
      cashShiftId,
      onlyReconciliationQueue,
      limit,
    });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

posRouter.get('/fiscal/receipts/:id', async (req, res, next) => {
  try {
    const id = parseUuidParam(req.params.id, 'id');
    const receipt = await getFiscalReceiptDetailService(buildActor(req), id);
    res.json({ receipt });
  } catch (err) {
    next(err);
  }
});

posRouter.post('/fiscal/receipts/:id/retry', async (req, res, next) => {
  try {
    const id = parseUuidParam(req.params.id, 'id');
    const body = parseBody(retryFiscalReceiptSchema, req.body);
    const result = await retryFiscalReceiptService(buildActor(req), id, body);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

posRouter.post(
  '/fiscal/attempts/:id/reconcile',
  requirePermission('pos.fiscal.reconcile'),
  async (req, res, next) => {
    try {
      const id = parseUuidParam(req.params.id, 'id');
      const body = parseBody(reconcileFiscalAttemptSchema, req.body);
      const receipt = await reconcileFiscalAttemptService(buildActor(req), id, body);
      res.json({ receipt });
    } catch (err) {
      next(err);
    }
  },
);

posRouter.post('/fiscal/attempts/:id/query-status', async (req, res, next) => {
  try {
    const id = parseUuidParam(req.params.id, 'id');
    const result = await queryFiscalAttemptStatusService(buildActor(req), id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
