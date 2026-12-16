import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authorize } from '../../middlewares/auth';
import { rideRateLimiter } from '../../middlewares/rateLimiter';
import { adminRoute } from '../../middlewares/protect';
import { requirePermissionForAdmins } from '../../middlewares/adminPermission';

const router: Router = Router();

// Part 13 canonical creation endpoint. `/request` below is the pre-Part-13 name and stays as an
// alias so existing clients keep working.
router.post(
  '/',
  authenticate,
  authorize('CUSTOMER'),
  rideRateLimiter,
  validateRequest(RideValidation.createRide),
  RideController.createRide,
);

router.get(
  '/',
  authenticate,
  authorize('CUSTOMER', 'DRIVER', 'ADMIN'),
  requirePermissionForAdmins('admin:ride:view'),
  validateRequest(RideValidation.listRides),
  RideController.listRides,
);

router.patch(
  '/location',
  authenticate,
  authorize('DRIVER'),
  validateRequest(RideValidation.updateLocation),
  RideController.updateLocation,
);

router.post(
  '/search',
  authenticate,
  authorize('CUSTOMER'),
  validateRequest(RideValidation.searchRide),
  RideController.searchRide,
);

router.post(
  '/estimate',
  authenticate,
  authorize('CUSTOMER'),
  rideRateLimiter,
  validateRequest(RideValidation.estimateFare),
  RideController.estimateFare,
);

router.post(
  '/request',
  authenticate,
  authorize('CUSTOMER'),
  rideRateLimiter,
  validateRequest(RideValidation.requestRide),
  RideController.requestRide,
);

router.post(
  '/recurring',
  authenticate,
  authorize('CUSTOMER'),
  validateRequest(RideValidation.createRecurringProfile),
  RideController.createRecurringProfile,
);

router.get(
  '/recurring',
  authenticate,
  authorize('CUSTOMER'),
  RideController.getMyRecurringProfiles,
);

router.post(
  '/recurring/evaluate',
  ...adminRoute('admin:dispatch:retry'),
  RideController.triggerRecurringEvaluate,
);

router.delete(
  '/recurring/:id',
  authenticate,
  authorize('CUSTOMER'),
  RideController.deactivateRecurringProfile,
);

router.patch('/:id/accept', authenticate, authorize('DRIVER'), RideController.acceptRide);

router.patch(
  '/:id/status',
  authenticate,
  authorize('DRIVER'),
  validateRequest(RideValidation.updateRideStatus),
  RideController.updateRideStatus,
);

router.post(
  '/:id/cancel',
  authenticate,
  authorize('CUSTOMER', 'DRIVER'),
  validateRequest(RideValidation.cancelRide),
  RideController.cancelRide,
);

router.patch(
  '/:id/admin-cancel',
  ...adminRoute('admin:ride:cancel'),
  validateRequest(RideValidation.adminCancelRide),
  RideController.adminCancelRide,
);

router.post('/:id/share', authenticate, authorize('CUSTOMER', 'DRIVER'), RideController.shareRide);

router.get(
  '/:id/tracking',
  authenticate,
  authorize('CUSTOMER'),
  validateRequest(RideValidation.getRide),
  RideController.rideTracking,
);

router.get(
  '/:id',
  authenticate,
  authorize('CUSTOMER', 'DRIVER', 'ADMIN'),
  requirePermissionForAdmins('admin:ride:view'),
  validateRequest(RideValidation.getRide),
  RideController.getRide,
);

export const rideRouter = router;
