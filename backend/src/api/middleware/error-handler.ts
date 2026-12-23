import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorEnvelope } from '../../../../shared/types.ts';
import {
  DatabaseError,
  extractMissingSchemaInfo,
  isTransientDatabaseConnectionError,
} from '../../infrastructure/database/pool.ts';
import { logger } from '../../infrastructure/logging/logger.ts';
import { AppError } from '../../services/auth.service.ts';
import type { RequestWithContext } from './request-context.ts';

export function errorHandlerMiddleware(
  err: unknown,
  req: RequestWithContext,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = req.requestId;

  if (err instanceof ZodError) {
    const body: ApiErrorEnvelope = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Некорректные входные данные',
        details: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
        requestId,
      },
    };
    res.status(400).json(body);
    return;
  }

  if (err instanceof AppError) {
    if (
      err.statusCode === 429 &&
      typeof err.details === 'object' &&
      err.details !== null &&
      'retryAfterSeconds' in err.details &&
      typeof (err.details as { retryAfterSeconds?: unknown }).retryAfterSeconds === 'number'
    ) {
      res.setHeader(
        'Retry-After',
        String((err.details as { retryAfterSeconds: number }).retryAfterSeconds),
      );
    }
    const body: ApiErrorEnvelope = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
        requestId,
      },
    };
    res.status(err.statusCode).json(body);
    return;
  }

  if (isTransientDatabaseConnectionError(err)) {
    logger.warn('Transient database connection error returned as 503', {
      requestId,
      method: req.method,
      path: req.path,
      error: err,
    });
    res.setHeader('Retry-After', '2');
    const body: ApiErrorEnvelope = {
      error: {
        code: 'DATABASE_UNAVAILABLE',
        message: 'База данных временно недоступна при восстановлении соединения. Повторите попытку через пару секунд.',
        requestId,
      },
    };
    res.status(503).json(body);
    return;
  }

  const missingSchema = extractMissingSchemaInfo(err);
  if (missingSchema) {
    logger.warn('Database schema migration required for requested endpoint', {
      requestId,
      method: req.method,
      path: req.path,
      pgCode: missingSchema.pgCode,
    });
    const body: ApiErrorEnvelope = {
      error: {
        code: 'SCHEMA_MIGRATION_REQUIRED',
        message:
          'Схема подключённой базы данных не обновлена для этого раздела (миграции Stage 4B/4C не применены). Подключите целевую Neon PostgreSQL и выполните npm run db:migrate && npm run db:seed-rbac.',
        requestId,
      },
    };
    res.status(412).json(body);
    return;
  }

  if (err instanceof DatabaseError) {
    logger.error('Sanitized database error returned to client', {
      requestId,
      code: err.code,
      error: err,
    });
    const body: ApiErrorEnvelope = {
      error: {
        code: err.code,
        message: err.message,
        requestId,
      },
    };
    res.status(503).json(body);
    return;
  }

  logger.error('Unhandled server error', {
    requestId,
    method: req.method,
    path: req.path,
    error: err,
  });

  const body: ApiErrorEnvelope = {
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Внутренняя ошибка сервера. Повторите попытку позже.',
      requestId,
    },
  };
  res.status(500).json(body);
}

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res, next).catch(next);
  };
}
