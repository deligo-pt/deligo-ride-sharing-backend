import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { AdminDispatchController } from './dispatch.controller';
import {
  AdminDispatchRideActionSchema,
  DispatchRideIdParamSchema,
  DispatchSessionIdParamSchema,
  ListDispatchSessionsQuerySchema,
} from './dispatch.validation';
import { requireAdminPermission } from '../../middlewares/adminPermission';

const router: Router = Router();

router.use(authenticate, authorize('ADMIN', 'SUPER_ADMIN'));

router.get(
  '/sessions',
  requireAdminPermission('admin:dispatch:view'),
  validateRequest({ query: ListDispatchSessionsQuerySchema }),
  AdminDispatchController.listAdminSessions,
);
router.get(
  '/sessions/:sessionId',
  requireAdminPermission('admin:dispatch:view'),
  validateRequest({ params: DispatchSessionIdParamSchema }),
  AdminDispatchController.getAdminSession,
);
router.get(
  '/rides/:rideId/attempts',
  requireAdminPermission('admin:dispatch:view'),
  validateRequest({ params: DispatchRideIdParamSchema }),
  AdminDispatchController.getAdminRideAttempts,
);
router.post(
  '/rides/:rideId/retry',
  requireAdminPermission('admin:dispatch:retry'),
  validateRequest({
    params: DispatchRideIdParamSchema,
    body: AdminDispatchRideActionSchema.default({ reason: undefined }),
  }),
  AdminDispatchController.retryAdminRideDispatch,
);
router.post(
  '/rides/:rideId/cancel',
  requireAdminPermission('admin:dispatch:stop'),
  validateRequest({
    params: DispatchRideIdParamSchema,
    body: AdminDispatchRideActionSchema.default({ reason: undefined }),
  }),
  AdminDispatchController.cancelAdminRideDispatch,
);

export const adminDispatchRouter = router;
