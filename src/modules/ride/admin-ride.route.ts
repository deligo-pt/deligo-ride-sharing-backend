import { Router } from 'express';
import { RideController } from './ride.controller';
import { RideValidation } from './ride.validation';
import { validateRequest } from '../../middlewares/validateRequest';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireAdminPermission } from '../../middlewares/adminPermission';
import { PricingFareController } from '../pricing/pricing.fare.controller';
import { PricingAdjustmentController } from '../pricing/pricing.adjustment.controller';
import {
  CreateFareAdjustmentSchema,
  FareAdjustmentItemParamSchema,
  FareAdjustmentRideParamSchema,
  ListFareAdjustmentsQuerySchema,
} from '../pricing/pricing.adjustment.validation';

/** Part 13 §13.4 — Admin / Super Admin ride management. Every privileged write is audited. */
const router: Router = Router();

router.use(authenticate, authorize('ADMIN', 'SUPER_ADMIN'));

router.get(
  '/',
  requireAdminPermission('admin:ride:view'),
  validateRequest(RideValidation.listRides),
  RideController.listRides,
);
router.get('/metrics', requireAdminPermission('admin:ride:view'), RideController.adminRideMetrics);
router.get(
  '/:rideId/fare',
  requireAdminPermission('admin:ride:view'),
  validateRequest(RideValidation.adminRide),
  PricingFareController.getRideFare,
);
router.post(
  '/:rideId/fare-adjustments',
  requireAdminPermission('admin:fare-adjustment:create'),
  validateRequest({ params: FareAdjustmentRideParamSchema, body: CreateFareAdjustmentSchema }),
  PricingAdjustmentController.createAdjustment,
);
router.get(
  '/:rideId/fare-adjustments',
  requireAdminPermission('admin:ride:view'),
  validateRequest({ params: FareAdjustmentRideParamSchema, query: ListFareAdjustmentsQuerySchema }),
  PricingAdjustmentController.listAdjustments,
);
router.get(
  '/:rideId/fare-adjustments/:adjustmentId',
  requireAdminPermission('admin:ride:view'),
  validateRequest({ params: FareAdjustmentItemParamSchema }),
  PricingAdjustmentController.getAdjustment,
);
router.get(
  '/:rideId',
  requireAdminPermission('admin:ride:view'),
  validateRequest(RideValidation.adminRide),
  RideController.getRideByRideId,
);
router.get(
  '/:rideId/history',
  requireAdminPermission('admin:ride:view'),
  validateRequest(RideValidation.adminRide),
  RideController.getRideHistoryByRideId,
);
router.post(
  '/:rideId/cancel',
  requireAdminPermission('admin:ride:cancel'),
  validateRequest(RideValidation.adminCancelRideByRideId),
  RideController.adminCancelRideByRideId,
);
router.post(
  '/:rideId/terminate',
  requireAdminPermission('admin:ride:terminate'),
  validateRequest(RideValidation.terminateRide),
  RideController.adminTerminateRide,
);
router.post(
  '/:rideId/reassign',
  requireAdminPermission('admin:dispatch:reassign'),
  validateRequest(RideValidation.adminReassignRide),
  RideController.adminReassignRide,
);

export const adminRideRouter = router;
