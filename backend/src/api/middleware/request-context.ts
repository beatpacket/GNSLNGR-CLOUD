import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { logger } from '../../infrastructure/logging/logger.ts';

export interface RequestWithContext extends Request {
  requestId?: string;
}

export function requestContextMiddleware(
  req: RequestWithContext,
  res: Response,
  next: NextFunction,
): void {
  const incomingId = req.header('x-request-id');
  const requestId =
    incomingId && /^[a-zA-Z0-9._-]{4,64}$/.test(incomingId)
      ? incomingId
      : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/health/')) {
      logger.info('HTTP request completed', {
        requestId,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt,
      });
    }
  });

  next();
}
