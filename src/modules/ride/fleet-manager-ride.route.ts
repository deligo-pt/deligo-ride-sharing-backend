import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireOperatorScope } from '../../middlewares/operatorScope';
import { PricingFareController } from '../pricing/pricing.fare.controller';

/**
 * Part 13 §13.3 — Fleet Manager ride monitoring.
 *
 * Layer 3 proves an ACTIVE membership of the target Operator (`X-Operator-Id` when there are
 * several); `resolveRideOperator` additionally enforces the DRIVER_VIEW permission granted by the
 * Operator owner, and the response is PII-masked.
 */
const router: Router = Router();

router.use(authenticate, authorize('FLEET_MANAGER'), requireOperatorScope());

router.get('/', validateRequest(RideValidation.listRides), RideController.listRides);
router.get(
  '/:rideId/fare',
  validateRequest(RideValidation.adminRide),
  PricingFareController.getRideFare,
);
router.get('/:rideId', validateRequest(RideValidation.adminRide), RideController.getRideByRideId);

export const fleetManagerRideRouter = router;
