import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireApprovedOperator } from '../../middlewares/operator';
import { PricingFareController } from '../pricing/pricing.fare.controller';

/** Part 13 §13.3 — TVDE Operator ride monitoring, scoped to the Operator's own Drivers. */
const router: Router = Router();

router.use(authenticate, authorize('TVDE_OPERATOR'), requireApprovedOperator);

router.get('/', validateRequest(RideValidation.listRides), RideController.listRides);
router.get(
  '/:rideId/fare',
  validateRequest(RideValidation.adminRide),
  PricingFareController.getRideFare,
);
router.get('/:rideId', validateRequest(RideValidation.adminRide), RideController.getRideByRideId);

export const operatorRideRouter = router;
