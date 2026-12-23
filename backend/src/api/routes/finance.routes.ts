import { Router } from 'express';
import { z } from 'zod';
import {
  archiveFinancialAccountSchema,
  cancelObligationSchema,
  cancelPaymentSchema,
  CASHFLOW_GRANULARITIES,
  createFinancialAccountSchema,
  createFinancialCategorySchema,
  createManagementEntrySchema,
  createObligationSchema,
  createPaymentAllocationSchema,
  createPaymentSchema,
  FINANCIAL_ACCOUNT_TYPES,
  FINANCIAL_CATEGORY_KINDS,
  FINANCIAL_COUNTERPARTY_TYPES,
  FINANCIAL_ENTRY_TYPES,
  FINANCIAL_VALUATION_STATUSES,
  OBLIGATION_STATUSES,
  OBLIGATION_TYPES,
  PAYMENT_DIRECTIONS,
  PAYMENT_STATUSES,
  postPaymentSchema,
  reverseManagementEntrySchema,
  reversePaymentAllocationSchema,
  syncFinanceFromDocsSchema,
  updateFinancialAccountSchema,
  updateFinancialCategorySchema,
} from '../../../../shared/finance-stage4c.ts';
import {
  archiveFinancialAccountService,
  archiveFinancialCategoryService,
  createFinancialAccountService,
  createFinancialCategoryService,
  listFinancialAccountsService,
  listFinancialCategoriesService,
  restoreFinancialAccountService,
  updateFinancialAccountService,
  updateFinancialCategoryService,
} from '../../modules/finance/accounts-categories.service.ts';
import type { FinanceActorContext } from '../../modules/finance/finance.types.ts';
import {
  cancelObligationService,
  createManagementEntryService,
  createObligationService,
  getObligationDetailService,
  listFinancialEntriesService,
  listObligationsService,
  reverseManagementEntryService,
  syncManagementEntriesFromPostedDocsService,
  syncObligationsFromPostedDocumentsService,
} from '../../modules/finance/obligations-entries.service.ts';
import {
  cancelPaymentService,
  createPaymentAllocationService,
  createPaymentService,
  getPaymentDetailService,
  listPaymentAllocationsService,
  listPaymentsService,
  listPosBridgeTransactionsService,
  postPaymentService,
  reversePaymentAllocationService,
} from '../../modules/finance/payments-allocations.service.ts';
import {
  getCashflowReportService,
  getFinanceOverviewService,
  getManagementProfitLossService,
} from '../../modules/finance/reports.service.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  type AuthenticatedRequest,
  requireAuth,
  requirePermission,
} from '../middleware/auth.middleware.ts';

/* ============================================================================
 * Stage 4C — Financial Management REST API (/api/finance/*)
 * Operational Management Accounting (strictly accounting_scope = 'management').
 * Zero DELETE endpoints on financial documents — only archive/cancel/reverse.
 * ============================================================================ */

export const financeRouter = Router();

const uuidParamSchema = z.string().uuid('Некорректный UUID идентификатор');
const expectedVersionOnlySchema = z.object({
  expectedVersion: z.number().int().min(1),
});

function extractActor(req: AuthenticatedRequest): FinanceActorContext {
  const user = req.authUser;
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Требуется авторизация.');
  }
  return {
    userId: user.id,
    fullName: user.fullName,
    roles: user.roles.map((r) => r.code),
    permissions: user.permissions,
    auditSource: 'web_ui',
    requestId: req.requestId ?? null,
  };
}

function parseUuid(raw: unknown): string {
  const res = uuidParamSchema.safeParse(raw);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Некорректный UUID параметр.');
  }
  return res.data;
}

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const res = schema.safeParse(raw);
  if (!res.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      res.error.issues[0]?.message ?? 'Некорректные входные данные.',
    );
  }
  return res.data;
}

function queryStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function queryBool(val: unknown): boolean | undefined {
  if (val === 'true' || val === '1') return true;
  if (val === 'false' || val === '0') return false;
  return undefined;
}

function queryInt(val: unknown): number | undefined {
  if (typeof val !== 'string' || val.trim() === '') return undefined;
  const n = Number(val);
  return Number.isInteger(n) ? n : undefined;
}

/* -------------------------------------------------------------------------- */
/* 1. Overview & Reports                                                      */
/* -------------------------------------------------------------------------- */

financeRouter.get(
  '/overview',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const data = await getFinanceOverviewService(actor, {
        dateFrom: queryStr(req.query.dateFrom),
        dateTo: queryStr(req.query.dateTo),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.get(
  '/cashflow',
  requireAuth,
  requirePermission('finance.reports.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const granRaw = queryStr(req.query.granularity);
      const granularity =
        granRaw && (CASHFLOW_GRANULARITIES as readonly string[]).includes(granRaw)
          ? (granRaw as (typeof CASHFLOW_GRANULARITIES)[number])
          : 'day';
      const dirRaw = queryStr(req.query.direction);
      const direction =
        dirRaw && (PAYMENT_DIRECTIONS as readonly string[]).includes(dirRaw)
          ? (dirRaw as (typeof PAYMENT_DIRECTIONS)[number])
          : undefined;
      const cpRaw = queryStr(req.query.counterpartyType);
      const counterpartyType =
        cpRaw && (FINANCIAL_COUNTERPARTY_TYPES as readonly string[]).includes(cpRaw)
          ? (cpRaw as (typeof FINANCIAL_COUNTERPARTY_TYPES)[number])
          : undefined;
      const accountId = queryStr(req.query.accountId);
      const categoryId = queryStr(req.query.categoryId);

      const data = await getCashflowReportService({
        dateFrom: queryStr(req.query.dateFrom),
        dateTo: queryStr(req.query.dateTo),
        granularity,
        accountId: accountId ? parseUuid(accountId) : undefined,
        categoryId: categoryId ? parseUuid(categoryId) : undefined,
        counterpartyType,
        direction,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.get(
  '/profit-loss',
  requireAuth,
  requirePermission('finance.reports.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const srcRaw = queryStr(req.query.source);
      const source =
        srcRaw === 'erp' || srcRaw === 'cloudshop' || srcRaw === 'all' ? srcRaw : 'all';
      const data = await getManagementProfitLossService(actor, {
        dateFrom: queryStr(req.query.dateFrom),
        dateTo: queryStr(req.query.dateTo),
        source,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  },
);

/* -------------------------------------------------------------------------- */
/* 2. Financial Accounts                                                      */
/* -------------------------------------------------------------------------- */

financeRouter.get(
  '/accounts',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const typeRaw = queryStr(req.query.accountType);
      const accountType =
        typeRaw && (FINANCIAL_ACCOUNT_TYPES as readonly string[]).includes(typeRaw)
          ? (typeRaw as (typeof FINANCIAL_ACCOUNT_TYPES)[number])
          : undefined;
      const items = await listFinancialAccountsService({
        includeArchived: queryBool(req.query.includeArchived) ?? false,
        accountType,
      });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/accounts',
  requireAuth,
  requirePermission('finance.accounts.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(createFinancialAccountSchema, req.body);
      const account = await createFinancialAccountService(actor, input);
      res.status(201).json(account);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.patch(
  '/accounts/:id',
  requireAuth,
  requirePermission('finance.accounts.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const accountId = parseUuid(req.params.id);
      const input = parseBody(updateFinancialAccountSchema, req.body);
      const account = await updateFinancialAccountService(actor, accountId, input);
      res.json(account);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/accounts/:id/archive',
  requireAuth,
  requirePermission('finance.accounts.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const accountId = parseUuid(req.params.id);
      const input = parseBody(archiveFinancialAccountSchema, req.body);
      const account = await archiveFinancialAccountService(actor, accountId, input);
      res.json(account);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/accounts/:id/restore',
  requireAuth,
  requirePermission('finance.accounts.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const accountId = parseUuid(req.params.id);
      const input = parseBody(expectedVersionOnlySchema, req.body);
      const account = await restoreFinancialAccountService(actor, accountId, input.expectedVersion);
      res.json(account);
    } catch (err) {
      next(err);
    }
  },
);

/* -------------------------------------------------------------------------- */
/* 3. Financial Categories                                                    */
/* -------------------------------------------------------------------------- */

financeRouter.get(
  '/categories',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const kindRaw = queryStr(req.query.kind);
      const kind =
        kindRaw && (FINANCIAL_CATEGORY_KINDS as readonly string[]).includes(kindRaw)
          ? (kindRaw as (typeof FINANCIAL_CATEGORY_KINDS)[number])
          : undefined;
      const items = await listFinancialCategoriesService({
        includeArchived: queryBool(req.query.includeArchived) ?? false,
        kind,
      });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/categories',
  requireAuth,
  requirePermission('finance.accounts.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(createFinancialCategorySchema, req.body);
      const category = await createFinancialCategoryService(actor, input);
      res.status(201).json(category);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.patch(
  '/categories/:id',
  requireAuth,
  requirePermission('finance.accounts.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const categoryId = parseUuid(req.params.id);
      const input = parseBody(updateFinancialCategorySchema, req.body);
      const category = await updateFinancialCategoryService(actor, categoryId, input);
      res.json(category);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/categories/:id/archive',
  requireAuth,
  requirePermission('finance.accounts.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const categoryId = parseUuid(req.params.id);
      const input = parseBody(expectedVersionOnlySchema, req.body);
      const category = await archiveFinancialCategoryService(
        actor,
        categoryId,
        input.expectedVersion,
      );
      res.json(category);
    } catch (err) {
      next(err);
    }
  },
);

/* -------------------------------------------------------------------------- */
/* 4. Payments & POS Bridge                                                   */
/* -------------------------------------------------------------------------- */

financeRouter.get(
  '/pos-bridge',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const items = await listPosBridgeTransactionsService({
        onlyUnsettled: queryBool(req.query.onlyUnsettled) ?? false,
        limit: queryInt(req.query.limit),
      });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.get(
  '/payments',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const dirRaw = queryStr(req.query.direction);
      const direction =
        dirRaw && (PAYMENT_DIRECTIONS as readonly string[]).includes(dirRaw)
          ? (dirRaw as (typeof PAYMENT_DIRECTIONS)[number])
          : undefined;
      const statusRaw = queryStr(req.query.status);
      const status =
        statusRaw && (PAYMENT_STATUSES as readonly string[]).includes(statusRaw)
          ? (statusRaw as (typeof PAYMENT_STATUSES)[number])
          : undefined;
      const accountId = queryStr(req.query.accountId);
      const categoryId = queryStr(req.query.categoryId);

      const data = await listPaymentsService({
        page: queryInt(req.query.page),
        pageSize: queryInt(req.query.pageSize),
        direction,
        status,
        accountId: accountId ? parseUuid(accountId) : undefined,
        categoryId: categoryId ? parseUuid(categoryId) : undefined,
        dateFrom: queryStr(req.query.dateFrom),
        dateTo: queryStr(req.query.dateTo),
        search: queryStr(req.query.search),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.get(
  '/payments/:id',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const paymentId = parseUuid(req.params.id);
      const detail = await getPaymentDetailService(paymentId);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/payments',
  requireAuth,
  requirePermission('finance.write'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(createPaymentSchema, req.body);
      const result = await createPaymentService(actor, input);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/payments/:id/post',
  requireAuth,
  requirePermission('finance.payments.post'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const paymentId = parseUuid(req.params.id);
      const input = parseBody(postPaymentSchema, req.body);
      const detail = await postPaymentService(actor, paymentId, input);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/payments/:id/cancel',
  requireAuth,
  requirePermission('finance.payments.post'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const paymentId = parseUuid(req.params.id);
      const input = parseBody(cancelPaymentSchema, req.body);
      const detail = await cancelPaymentService(actor, paymentId, input);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  },
);

/* -------------------------------------------------------------------------- */
/* 5. Payment Allocations                                                     */
/* -------------------------------------------------------------------------- */

financeRouter.get(
  '/allocations',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const paymentId = queryStr(req.query.paymentId);
      const obligationId = queryStr(req.query.obligationId);
      const items = await listPaymentAllocationsService({
        paymentId: paymentId ? parseUuid(paymentId) : undefined,
        obligationId: obligationId ? parseUuid(obligationId) : undefined,
        includeReversed: queryBool(req.query.includeReversed) ?? false,
      });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/allocations',
  requireAuth,
  requirePermission('finance.allocations.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(createPaymentAllocationSchema, req.body);
      const allocation = await createPaymentAllocationService(actor, input);
      res.status(201).json(allocation);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/allocations/:id/reverse',
  requireAuth,
  requirePermission('finance.allocations.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const allocationId = parseUuid(req.params.id);
      const input = parseBody(reversePaymentAllocationSchema, req.body);
      const allocation = await reversePaymentAllocationService(actor, allocationId, input);
      res.json(allocation);
    } catch (err) {
      next(err);
    }
  },
);

/* -------------------------------------------------------------------------- */
/* 6. Financial Obligations (AR / AP / Prepayments / Refunds)                 */
/* -------------------------------------------------------------------------- */

financeRouter.get(
  '/obligations',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const typeRaw = queryStr(req.query.obligationType);
      const obligationType =
        typeRaw && (OBLIGATION_TYPES as readonly string[]).includes(typeRaw)
          ? (typeRaw as (typeof OBLIGATION_TYPES)[number])
          : undefined;
      const cpRaw = queryStr(req.query.counterpartyType);
      const counterpartyType =
        cpRaw && (FINANCIAL_COUNTERPARTY_TYPES as readonly string[]).includes(cpRaw)
          ? (cpRaw as (typeof FINANCIAL_COUNTERPARTY_TYPES)[number])
          : undefined;
      const statusRaw = queryStr(req.query.status);
      const status =
        statusRaw && (OBLIGATION_STATUSES as readonly string[]).includes(statusRaw)
          ? (statusRaw as (typeof OBLIGATION_STATUSES)[number])
          : undefined;
      const counterpartyId = queryStr(req.query.counterpartyId);

      const data = await listObligationsService({
        obligationType,
        counterpartyType,
        counterpartyId: counterpartyId ? parseUuid(counterpartyId) : undefined,
        status,
        overdueOnly: queryBool(req.query.overdueOnly) ?? false,
        search: queryStr(req.query.search),
        page: queryInt(req.query.page),
        pageSize: queryInt(req.query.pageSize),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.get(
  '/obligations/:id',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const obligationId = parseUuid(req.params.id);
      const detail = await getObligationDetailService(obligationId);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/obligations',
  requireAuth,
  requirePermission('finance.allocations.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(createObligationSchema, req.body);
      const obligation = await createObligationService(input, actor);
      res.status(201).json(obligation);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/obligations/:id/cancel',
  requireAuth,
  requirePermission('finance.allocations.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const obligationId = parseUuid(req.params.id);
      const input = parseBody(cancelObligationSchema, req.body);
      const obligation = await cancelObligationService(obligationId, input, actor);
      res.json(obligation);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/obligations/sync',
  requireAuth,
  requirePermission('finance.allocations.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(syncFinanceFromDocsSchema, req.body ?? {});
      const result = await syncObligationsFromPostedDocumentsService(input, actor);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

/* -------------------------------------------------------------------------- */
/* 7. Management Financial Entries (Append-Only)                              */
/* -------------------------------------------------------------------------- */

financeRouter.get(
  '/entries',
  requireAuth,
  requirePermission('finance.read'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const typeRaw = queryStr(req.query.entryType);
      const entryType =
        typeRaw && (FINANCIAL_ENTRY_TYPES as readonly string[]).includes(typeRaw)
          ? (typeRaw as (typeof FINANCIAL_ENTRY_TYPES)[number])
          : undefined;
      const valRaw = queryStr(req.query.valuationStatus);
      const valuationStatus =
        valRaw && (FINANCIAL_VALUATION_STATUSES as readonly string[]).includes(valRaw)
          ? (valRaw as (typeof FINANCIAL_VALUATION_STATUSES)[number])
          : undefined;
      const srcRaw = queryStr(req.query.source);
      const source = srcRaw === 'erp' || srcRaw === 'cloudshop' ? srcRaw : undefined;

      const data = await listFinancialEntriesService({
        entryType,
        valuationStatus,
        source,
        dateFrom: queryStr(req.query.dateFrom),
        dateTo: queryStr(req.query.dateTo),
        page: queryInt(req.query.page),
        pageSize: queryInt(req.query.pageSize),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/entries',
  requireAuth,
  requirePermission('finance.write'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(createManagementEntrySchema, req.body);
      const entry = await createManagementEntryService(input, actor);
      res.status(201).json(entry);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/entries/:id/reverse',
  requireAuth,
  requirePermission('finance.write'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const entryId = parseUuid(req.params.id);
      const input = parseBody(reverseManagementEntrySchema, req.body);
      const reversal = await reverseManagementEntryService(entryId, input, actor);
      res.status(201).json(reversal);
    } catch (err) {
      next(err);
    }
  },
);

financeRouter.post(
  '/entries/sync',
  requireAuth,
  requirePermission('finance.write'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const actor = extractActor(req);
      const input = parseBody(syncFinanceFromDocsSchema, req.body ?? {});
      const result = await syncManagementEntriesFromPostedDocsService(input, actor);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);
