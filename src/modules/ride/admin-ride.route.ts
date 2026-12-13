import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authorize } from '../../middlewares/auth';

/** Part 13 §13.4 — Admin / Super Admin ride management. Every privileged write is audited. */
const router: Router = Router();

router.use(authenticate, authorize('ADMIN', 'SUPER_ADMIN'));

router.get('/', validateRequest(RideValidation.listRides), RideController.listRides);
router.get('/metrics', RideController.adminRideMetrics);
router.get('/:rideId', validateRequest(RideValidation.adminRide), RideController.getRideByRideId);
router.get(
  '/:rideId/history',
  validateRequest(RideValidation.adminRide),
  RideController.getRideHistoryByRideId,
);
router.post(
  '/:rideId/cancel',
  validateRequest(RideValidation.adminCancelRideByRideId),
  RideController.adminCancelRideByRideId,
);
router.post(
  '/:rideId/reassign',
  validateRequest(RideValidation.adminReassignRide),
  RideController.adminReassignRide,
);

export const adminRideRouter = router;
