import { Router, type Request, type Response } from 'express';
import { config } from '../../config';
import { errorResponse } from '../../types/api.types';
import { sendResponse } from '../../utils/sendResponse';
import { HealthService, type HealthReport } from './health.service';

const noStore = (res: Response): void => {
  res.setHeader('Cache-Control', 'no-store');
};

const alive = (_req: Request, res: Response): void => {
  noStore(res);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Service is healthy',
    data: {
      status: 'ok',
      environment: config.env,
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    },
  });
};

const sendReport = (req: Request, res: Response, report: HealthReport): void => {
  noStore(res);
  if (report.status !== 'unavailable') {
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: report.status === 'ready' ? 'Service is ready' : 'Service is ready but degraded',
      data: report,
    });
    return;
  }
  // Answered here and not through the error handler, which would write to the database.
  const down = report.dependencies.filter(({ critical, status }) => critical && status === 'DOWN');
  res.status(503).json({
    ...errorResponse(503, 'Service is not ready', 'SERVICE_NOT_READY', {
      requestId: req.requestId,
      errorSources: down.map(({ dependency }) => ({ path: dependency, message: 'DOWN' })),
    }),
    data: report,
  });
};

/** Health endpoints (Part 22 §23). They sit outside `/api/v1`, its rate limiter and sign-in. */
export const healthRouter: Router = Router();

/** Kept for clients that use the original address; the same answer as `/health/live`. */
healthRouter.get('/', alive);
healthRouter.get('/live', alive);
healthRouter.get('/ready', async (req, res) => {
  sendReport(req, res, await HealthService.readiness());
});
healthRouter.get('/dependencies', async (req, res) => {
  sendReport(req, res, await HealthService.dependencies());
});
