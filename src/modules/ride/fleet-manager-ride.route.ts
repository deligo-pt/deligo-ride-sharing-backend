import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireActiveFleetMember } from '../../middlewares/operator';

/**
 * Part 13 §13.3 — Fleet Manager ride monitoring.
 *
 * The route proves an ACTIVE Operator membership; `resolveRideOperator` additionally enforces the
 * DRIVER_VIEW permission granted by the Operator owner, and the response is PII-masked.
 */
const router: Router = Router();

router.use(authenticate, authorize('FLEET_MANAGER'), requireActiveFleetMember);

router.get('/', validateRequest(RideValidation.listRides), RideController.listRides);
router.get('/:rideId', validateRequest(RideValidation.adminRide), RideController.getRideByRideId);

export const fleetManagerRideRouter = router;
