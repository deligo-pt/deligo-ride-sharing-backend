import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireOperatorScope } from '../../middlewares/operatorScope';
import { validateRequest } from '../../middlewares/validateRequest';
import { locationReadRateLimiter } from '../../middlewares/rateLimiter';
import { LocationController } from './location.controller';
import { LocationValidation } from './location.validation';

/** Mounted at /operator/drivers (TVDE Operator own Drivers only). */
const router: Router = Router();

// Applied per route, never with router.use: this router sits in front of the association routes, so
// router-wide middleware would also run for `GET /operator/drivers`, which Fleet Managers may call.
const operatorLocationGuards = [
  authenticate,
  authorize('TVDE_OPERATOR'),
  requireOperatorScope(),
  locationReadRateLimiter,
];

router.get(
  '/locations',
  ...operatorLocationGuards,
  validateRequest(LocationValidation.listLocations),
  LocationController.operatorListLocations,
);
router.get(
  '/:driverId/location',
  ...operatorLocationGuards,
  validateRequest(LocationValidation.driverLocation),
  LocationController.operatorGetLocation,
);

export const operatorLocationRouter = router;
