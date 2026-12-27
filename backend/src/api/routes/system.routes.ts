import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import {
  enqueueTestJobSchema,
  updateSettingSchema,
} from '../../../../shared/index.ts';
import { writeAuditLog } from '../../repositories/audit.repository.ts';
import { AppError, revokeSessionsForUser } from '../../services/auth.service.ts';
import {
  enqueueInternalTestJob,
  getAuditLogs,
  getEmployeesDirectory,
  getRecentBackgroundJobs,
  getSettingsList,
  getSystemOverview,
  updateSettingByKey,
} from '../../services/system.service.ts';
import { generateAnalyticsSummaryExport } from '../../services/system-analytics-export.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

const REPORTS_BASE_DIR = path.resolve(process.cwd(), 'backend/reports');

const ALLOWED_ACADEMIC_REPORTS = new Map<
  string,
  { fileName: string; downloadName: string }
>([
  [
    'nir-3-semestr',
    {
      fileName: 'NIR_3_semestr_Markelov_Gunslinger.docx',
      downloadName: 'Otchet_NIR_3_semestr_Markelov_Gunslinger.docx',
    },
  ],
  [
    'ptp-3-semestr',
    {
      fileName: 'PTP_3_semestr_Markelov_Gunslinger.docx',
      downloadName: 'Otchet_PTP_3_semestr_Markelov_Gunslinger.docx',
    },
  ],
]);

export const systemRouter = Router();

systemRouter.use(requireAuth);

systemRouter.get(
  '/overview',
  requirePermission('dashboard.read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const overview = await getSystemOverview(req.authUser!.permissions);
    res.json(overview);
  }),
);

systemRouter.get(
  '/settings',
  requirePermission('settings.read'),
  asyncHandler(async (_req, res) => {
    const items = await getSettingsList();
    res.json({ items });
  }),
);

systemRouter.patch(
  '/settings/:key',
  requirePermission('settings.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = updateSettingSchema.parse(req.body);
    const updated = await updateSettingByKey({
      key: String(req.params['key'] || ''),
      value: parsed.value,
      description: parsed.description,
      actorUserId: req.authUser!.id,
      requestId: req.requestId,
    });
    res.json({ item: updated });
  }),
);

systemRouter.get(
  '/audit',
  requirePermission('audit.read'),
  asyncHandler(async (req, res) => {
    const rawLimit = Number.parseInt(String(req.query['limit'] ?? '30'), 10);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
    const items = await getAuditLogs(limit);
    res.json({ items });
  }),
);

systemRouter.get(
  '/employees',
  requirePermission('employees.read'),
  asyncHandler(async (_req, res) => {
    const items = await getEmployeesDirectory();
    res.json({ items });
  }),
);

systemRouter.post(
  '/employees/:id/revoke-sessions',
  requirePermission('employees.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const targetUserId = String(req.params['id'] || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
      throw new AppError(400, 'INVALID_USER_ID', 'Некорректный идентификатор сотрудника');
    }
    const result = await revokeSessionsForUser({
      targetUserId,
      actorUserId: req.authUser!.id,
      requestId: req.requestId,
    });
    res.json({ ok: true, revokedCount: result.revokedCount });
  }),
);

systemRouter.get(
  '/jobs',
  requirePermission('settings.read'),
  asyncHandler(async (req, res) => {
    const rawLimit = Number.parseInt(String(req.query['limit'] ?? '25'), 10);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 25;
    const items = await getRecentBackgroundJobs(limit);
    res.json({ items });
  }),
);

systemRouter.post(
  '/jobs/test',
  requirePermission('settings.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = enqueueTestJobSchema.parse(req.body ?? {});
    const created = await enqueueInternalTestJob({
      note: parsed.note,
      actorUserId: req.authUser!.id,
      requestId: req.requestId,
    });
    res.status(201).json(created);
  }),
);

systemRouter.get(
  '/analytics-summary-export',
  requirePermission('settings.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const payload = await generateAnalyticsSummaryExport({
      actorUserId: req.authUser!.id,
      requestId: req.requestId,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  }),
);

systemRouter.get(
  '/reports/:reportId',
  requirePermission('settings.manage'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const reportId = String(req.params['reportId'] || '').trim();
    const entry = ALLOWED_ACADEMIC_REPORTS.get(reportId);
    if (!entry) {
      throw new AppError(404, 'REPORT_NOT_FOUND', 'Отчёт не найден');
    }

    const resolvedPath = path.resolve(REPORTS_BASE_DIR, entry.fileName);
    if (!resolvedPath.startsWith(REPORTS_BASE_DIR + path.sep)) {
      throw new AppError(403, 'INVALID_REPORT_PATH', 'Недопустимый путь к отчёту');
    }

    let fileBuffer: Buffer;
    try {
      fileBuffer = await fs.readFile(resolvedPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        throw new AppError(404, 'REPORT_FILE_MISSING', 'Файл отчёта отсутствует на сервере');
      }
      throw error;
    }

    await writeAuditLog({
      actorUserId: req.authUser!.id,
      source: 'web_ui',
      action: 'system.download_report',
      entityType: 'system_report',
      entityId: null,
      newValues: { reportId, downloadName: entry.downloadName },
      result: 'success',
      requestId: req.requestId,
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${entry.downloadName}"`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(fileBuffer);
  }),
);
