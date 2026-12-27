import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import { appConfig, validateRuntimeConfig } from './infrastructure/config/env.ts';
import { closePool } from './infrastructure/database/pool.ts';
import { logger } from './infrastructure/logging/logger.ts';
import { errorHandlerMiddleware } from './api/middleware/error-handler.ts';
import { requestContextMiddleware } from './api/middleware/request-context.ts';
import { analyticsRouter } from './api/routes/analytics.routes.ts';
import { authRouter } from './api/routes/auth.routes.ts';
import { catalogDictionariesRouter } from './api/routes/catalog-dictionaries.routes.ts';
import { customersRouter } from './api/routes/customers.routes.ts';
import { documentsRouter } from './api/routes/documents.routes.ts';
import { financeRouter } from './api/routes/finance.routes.ts';
import { healthRouter } from './api/routes/health.routes.ts';
import { integrationsRouter } from './api/routes/integrations.routes.ts';
import { inventoryRouter } from './api/routes/inventory.routes.ts';
import { missedDemandRouter } from './api/routes/missed-demand.routes.ts';
import { posRouter } from './api/routes/pos.routes.ts';
import { productsRouter } from './api/routes/products.routes.ts';
import { purchasingRouter } from './api/routes/purchasing.routes.ts';
import { returnsRouter } from './api/routes/returns.routes.ts';
import { salesRouter } from './api/routes/sales.routes.ts';
import { suppliersRouter } from './api/routes/suppliers.routes.ts';
import { systemRouter } from './api/routes/system.routes.ts';
import { taxesRouter } from './api/routes/taxes.routes.ts';
import { warehouseRouter } from './api/routes/warehouse.routes.ts';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.ts';
import { eventsRouter } from './modules/events/events.routes.ts';
import { notificationsRouter } from './modules/notifications/notifications.routes.ts';
import { startWorkerLoop, type WorkerRuntimeHandle } from './worker.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

export async function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(requestContextMiddleware);
  app.use('/api/purchases/receipts/recognize', express.json({ limit: '16mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Healthcheck endpoints (no auth required for PaaS liveness/readiness probes)
  app.use(healthRouter);

  // Versioned / grouped REST API routes
  app.use('/api/auth', authRouter);
  app.use('/api/system', systemRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/catalog', catalogDictionariesRouter);
  app.use('/api/inventory', inventoryRouter);
  app.use('/api/warehouse', warehouseRouter);
  app.use('/api/documents', documentsRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/suppliers', suppliersRouter);
  app.use('/api/purchases', purchasingRouter);
  app.use('/api/sales', salesRouter);
  app.use('/api/returns', returnsRouter);
  app.use('/api/integrations', integrationsRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/missed-demand', missedDemandRouter);
  app.use('/api/taxes', taxesRouter);
  app.use('/api/v1/pos', posRouter);
  app.use('/api/finance', financeRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/events', eventsRouter);
  app.use('/api/notifications', notificationsRouter);

  // Explicit JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Запрошенный API-маршрут не найден',
      },
    });
  });

  if (appConfig.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: projectRoot,
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(projectRoot, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.use(errorHandlerMiddleware);
  return app;
}

export async function startServer() {
  const { warnings } = validateRuntimeConfig(appConfig);
  for (const warning of warnings) {
    logger.warn('Configuration warning', { warning });
  }

  const app = await createApp();

  let embeddedWorker: WorkerRuntimeHandle | null = null;
  if (appConfig.runEmbeddedWorker) {
    embeddedWorker = startWorkerLoop({
      workerId: `${appConfig.worker.id}-embedded`,
      enableHealthHttp: false,
    });
  }

  const server = app.listen(appConfig.port, '0.0.0.0', () => {
    logger.info('GUNSLINGER ERP HTTP server listening', {
      port: appConfig.port,
      nodeEnv: appConfig.nodeEnv,
      embeddedWorker: appConfig.runEmbeddedWorker,
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down HTTP server', { signal });
    if (embeddedWorker) {
      await embeddedWorker.stop();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePool();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  return server;
}
