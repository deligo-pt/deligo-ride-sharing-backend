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

const router: Router = Router();

router.use(authenticate, authorize('ADMIN', 'SUPER_ADMIN'));

router.get(
  '/sessions',
  validateRequest({ query: ListDispatchSessionsQuerySchema }),
  AdminDispatchController.listAdminSessions,
);
router.get(
  '/sessions/:sessionId',
  validateRequest({ params: DispatchSessionIdParamSchema }),
  AdminDispatchController.getAdminSession,
);
router.get(
  '/rides/:rideId/attempts',
  validateRequest({ params: DispatchRideIdParamSchema }),
  AdminDispatchController.getAdminRideAttempts,
);
router.post(
  '/rides/:rideId/retry',
  validateRequest({
    params: DispatchRideIdParamSchema,
    body: AdminDispatchRideActionSchema.default({ reason: undefined }),
  }),
  AdminDispatchController.retryAdminRideDispatch,
);
router.post(
  '/rides/:rideId/cancel',
  validateRequest({
    params: DispatchRideIdParamSchema,
    body: AdminDispatchRideActionSchema.default({ reason: undefined }),
  }),
  AdminDispatchController.cancelAdminRideDispatch,
);

export const adminDispatchRouter = router;
