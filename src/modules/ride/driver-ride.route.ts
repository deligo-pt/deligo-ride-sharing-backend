import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authorize } from '../../middlewares/auth';

/**
 * Part 13 §13.2 — Driver Ride APIs.
 *
 * Offer acceptance/rejection remains a Dispatch (Part 14) concern and is exposed by the existing
 * `PATCH /rides/:rideId/accept` compatibility route.
 */
const router: Router = Router();

router.use(authenticate, authorize('DRIVER'));

router.get('/current', RideController.driverCurrentRide);
router.get('/history', validateRequest(RideValidation.listRides), RideController.driverRideHistory);

router.post(
  '/:rideId/arriving',
  validateRequest(RideValidation.driverRideAction),
  RideController.driverArriving,
);

router.post(
  '/:rideId/arrived',
  validateRequest(RideValidation.driverRideAction),
  RideController.driverArrived,
);

router.post(
  '/:rideId/start',
  validateRequest(RideValidation.driverRideAction),
  RideController.driverStart,
);

router.post(
  '/:rideId/complete',
  validateRequest(RideValidation.completeRide),
  RideController.driverComplete,
);

router.post(
  '/:rideId/cancel',
  validateRequest(RideValidation.cancelRide),
  RideController.driverCancelRide,
);

export const driverRideRouter = router;
