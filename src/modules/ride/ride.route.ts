import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { LocationController } from '../location/location.controller';
import { LocationValidation } from '../location/location.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authenticateRideCancel, authorize } from '../../middlewares/auth';
import { rideRateLimiter } from '../../middlewares/rateLimiter';
import { adminRoute } from '../../middlewares/protect';
import { requirePermissionForAdmins } from '../../middlewares/adminPermission';
import { requireCustomerFor } from '../customer/customer.middleware';
import { PricingFareController } from '../pricing/pricing.fare.controller';

const router: Router = Router();

/** Booking and quoting need an ACTIVE Customer (Customer Management spec 3.6). */
const activeCustomer = requireCustomerFor('REQUEST_RIDE');

// Part 13 canonical creation endpoint. `/request` below is the pre-Part-13 name and stays as an
// alias so existing clients keep working.
router.post(
  '/',
  authenticate,
  authorize('CUSTOMER'),
  activeCustomer,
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
  activeCustomer,
  validateRequest(RideValidation.searchRide),
  RideController.searchRide,
);

router.post(
  '/estimate',
  authenticate,
  authorize('CUSTOMER'),
  activeCustomer,
  rideRateLimiter,
  validateRequest(RideValidation.estimateFare),
  RideController.estimateFare,
);

router.post(
  '/request',
  authenticate,
  authorize('CUSTOMER'),
  activeCustomer,
  rideRateLimiter,
  validateRequest(RideValidation.requestRide),
  RideController.requestRide,
);

router.post(
  '/recurring',
  authenticate,
  authorize('CUSTOMER'),
  activeCustomer,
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
  authenticateRideCancel,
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
  '/:rideId/fare',
  authenticate,
  authorize('CUSTOMER', 'DRIVER', 'ADMIN'),
  requirePermissionForAdmins('admin:ride:view'),
  validateRequest({ params: RideValidation.adminRide.params }),
  PricingFareController.getRideFare,
);

router.get(
  '/:rideId/tracking',
  authenticate,
  authorize('CUSTOMER'),
  validateRequest(LocationValidation.rideTracking),
  LocationController.customerTracking,
);

router.get(
  '/:rideId/tracking/status',
  authenticate,
  authorize('CUSTOMER'),
  validateRequest(LocationValidation.rideTracking),
  LocationController.customerTrackingStatus,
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
