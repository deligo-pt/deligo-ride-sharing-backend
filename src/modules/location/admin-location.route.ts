import { Router } from 'express';
import { adminRoute } from '../../middlewares/protect';
import { validateRequest } from '../../middlewares/validateRequest';
import { LocationController } from './location.controller';
import { LocationValidation } from './location.validation';

/** Mounted at /admin. */
const router: Router = Router();

router.get(
  '/drivers/locations',
  ...adminRoute('admin:driver-location:view'),
  validateRequest(LocationValidation.listLocations),
  LocationController.adminListLocations,
);

router.get(
  '/drivers/:driverId/location/history',
  ...adminRoute('admin:driver-location:history-view'),
  validateRequest(LocationValidation.listHistory),
  LocationController.adminGetHistory,
);

router.get(
  '/location/monitoring',
  ...adminRoute('admin:location:monitoring-view'),
  LocationController.adminMonitoring,
);

router.get(
  '/location/geofences',
  ...adminRoute('admin:geofence:view'),
  validateRequest(LocationValidation.listGeofences),
  LocationController.adminListGeofences,
);
router.post(
  '/location/geofences',
  ...adminRoute('admin:geofence:manage'),
  validateRequest(LocationValidation.createGeofence),
  LocationController.adminCreateGeofence,
);
router.patch(
  '/location/geofences/:geofenceId',
  ...adminRoute('admin:geofence:manage'),
  validateRequest(LocationValidation.updateGeofence),
  LocationController.adminUpdateGeofence,
);

export const adminLocationRouter = router;
