import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireOperatorScope } from '../../middlewares/operatorScope';
import { validateRequest } from '../../middlewares/validateRequest';
import { locationReadRateLimiter } from '../../middlewares/rateLimiter';
import { LocationController } from './location.controller';
import { LocationValidation } from './location.validation';

/** Mounted at /fleet-manager/drivers. Requires active membership + DRIVER_VIEW permission. */
const router: Router = Router();

router.use(
  authenticate,
  authorize('FLEET_MANAGER'),
  requireOperatorScope({ permission: 'DRIVER_VIEW' }),
  locationReadRateLimiter,
);

router.get(
  '/locations',
  validateRequest(LocationValidation.listLocations),
  LocationController.operatorListLocations,
);
router.get(
  '/:driverId/location',
  validateRequest(LocationValidation.driverLocation),
  LocationController.operatorGetLocation,
);

export const fleetManagerLocationRouter = router;
