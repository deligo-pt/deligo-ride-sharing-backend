import { Request, Response, Router } from 'express';
import { createRateLimiter } from '../../middlewares/rateLimiter';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { ConfigProvider } from './config.provider';

/** Client configuration (Global Settings spec §7.1). Public settings only; no authentication. */
const getPublicConfig = catchAsync(async (req: Request, res: Response) => {
  const snapshot = await ConfigProvider.getPublicSnapshot();
  const etag = `"${snapshot.etag}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'public, max-age=60');
  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Public configuration',
    data: snapshot,
  });
});

const router: Router = Router();

router.get(
  '/public',
  createRateLimiter({ name: 'config-public', windowSeconds: 60, max: 120, onRedisFailure: 'open' }),
  getPublicConfig,
);

export const configRouter = router;
