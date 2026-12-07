import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { VehicleController } from './vehicle.controller';
import { VehicleValidation } from './vehicle.validation';

/**
 * Operator / Fleet Manager vehicle management, mounted at /operator/vehicles.
 * The Operator is resolved from the authenticated membership; no operatorId is accepted.
 */
const operatorVehicleRouter: Router = Router();

operatorVehicleRouter.get(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(VehicleValidation.operatorList),
  VehicleController.listOperatorVehicles,
);

operatorVehicleRouter.post(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(VehicleValidation.create),
  VehicleController.createVehicle,
);

operatorVehicleRouter.get(
  '/:id',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(VehicleValidation.id),
  VehicleController.getOperatorVehicle,
);

operatorVehicleRouter.patch(
  '/:id',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(VehicleValidation.update),
  VehicleController.updateOperatorVehicle,
);

operatorVehicleRouter.post(
  '/:id/photos',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(VehicleValidation.addPhotos),
  VehicleController.addVehiclePhotos,
);

/**
 * Driver read-only endpoint and Admin vehicle review routes, mounted at /vehicles.
 * Driver vehicle mutations are intentionally removed in Part 7.
 */
const vehicleRouter: Router = Router();

vehicleRouter.get('/me', authenticate, authorize('DRIVER'), VehicleController.getMyVehicle);

vehicleRouter.get(
  '/',
  authenticate,
  authorize('ADMIN'),
  validateRequest(VehicleValidation.list),
  VehicleController.listAllVehicles,
);

vehicleRouter.get(
  '/:id',
  authenticate,
  authorize('ADMIN'),
  validateRequest(VehicleValidation.id),
  VehicleController.getVehicleById,
);

vehicleRouter.patch(
  '/:id/review',
  authenticate,
  authorize('ADMIN'),
  validateRequest(VehicleValidation.review),
  VehicleController.reviewVehicle,
);

export { operatorVehicleRouter, vehicleRouter };
