import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { locationReadRateLimiter, locationUpdateRateLimiter } from '../../middlewares/rateLimiter';
import { LocationController } from './location.controller';
import { LocationValidation } from './location.validation';

/** Mounted at /driver/location. */
const router: Router = Router();

router.use(authenticate, authorize('DRIVER'));

router.post(
  '/',
  locationUpdateRateLimiter,
  validateRequest(LocationValidation.updateLocation),
  LocationController.submitDriverLocation,
);

router.get('/current', locationReadRateLimiter, LocationController.getDriverCurrentLocation);

router.get('/status', locationReadRateLimiter, LocationController.getDriverTrackingStatus);

router.patch(
  '/tracking',
  validateRequest(LocationValidation.trackingPreference),
  LocationController.updateDriverTrackingPreference,
);

export const driverLocationRouter = router;
