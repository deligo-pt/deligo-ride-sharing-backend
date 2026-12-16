import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import {
  driverDocumentDownloadRateLimiter,
  driverDocumentUploadRateLimiter,
} from '../../middlewares/rateLimiter';
import { privateDocumentUploadMiddleware } from '../../middlewares/uploadMiddleware';
import { VehicleController } from './vehicle.controller';
import { VehicleValidation } from './vehicle.validation';
import { adminRoute } from '../../middlewares/protect';
import { scopeFleetManager } from '../../middlewares/operatorScope';

/**
 * Operator / Fleet Manager vehicle management, mounted at /operator/vehicles.
 * The Operator is resolved from the authenticated membership; no operatorId is accepted.
 */
const operatorVehicleRouter: Router = Router();

operatorVehicleRouter.get(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.operatorList),
  VehicleController.listOperatorVehicles,
);

operatorVehicleRouter.post(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.create),
  VehicleController.createVehicle,
);

// Documents are uploaded to private storage first; the requests then name the storageKey.
operatorVehicleRouter.post(
  '/documents/uploads',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  driverDocumentUploadRateLimiter,
  privateDocumentUploadMiddleware.single('file'),
  VehicleController.uploadDocumentFile,
);

operatorVehicleRouter.get(
  '/:id/documents/:documentId/download-url',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  driverDocumentDownloadRateLimiter,
  validateRequest(VehicleValidation.documentId),
  VehicleController.getDocumentDownloadUrl,
);

operatorVehicleRouter.get(
  '/:id',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.id),
  VehicleController.getOperatorVehicle,
);

operatorVehicleRouter.patch(
  '/:id',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.update),
  VehicleController.updateOperatorVehicle,
);

operatorVehicleRouter.post(
  '/:id/photos',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.addPhotos),
  VehicleController.addVehiclePhotos,
);

operatorVehicleRouter.post(
  '/:id/submit',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.id),
  VehicleController.submitVehicle,
);

operatorVehicleRouter.post(
  '/:id/documents',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.document),
  VehicleController.addVehicleDocument,
);

operatorVehicleRouter.get(
  '/:id/documents',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.id),
  VehicleController.listVehicleDocuments,
);

operatorVehicleRouter.patch(
  '/:id/suspend',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.suspend),
  VehicleController.suspendVehicle,
);

operatorVehicleRouter.patch(
  '/:id/deactivate',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(VehicleValidation.deactivate),
  VehicleController.deactivateVehicle,
);

/**
 * Driver read-only endpoint and Admin vehicle review routes, mounted at /vehicles.
 * Driver vehicle mutations are intentionally removed in Part 7.
 */
const vehicleRouter: Router = Router();

// The catalogue has no code for the Vehicle lifecycle actions (suspend, reinstate, deactivate,
// reactivate), so they take the Vehicle reviewer's code.
vehicleRouter.get('/me', authenticate, authorize('DRIVER'), VehicleController.getMyVehicle);

vehicleRouter.get(
  '/',
  ...adminRoute('admin:vehicle:view'),
  validateRequest(VehicleValidation.list),
  VehicleController.listAllVehicles,
);

vehicleRouter.get(
  '/:id',
  ...adminRoute('admin:vehicle:view'),
  validateRequest(VehicleValidation.id),
  VehicleController.getVehicleById,
);

vehicleRouter.get(
  '/:id/documents/:documentId/download-url',
  ...adminRoute('admin:vehicle-document:download'),
  driverDocumentDownloadRateLimiter,
  validateRequest(VehicleValidation.adminDocumentDownload),
  VehicleController.getAdminDocumentDownloadUrl,
);

vehicleRouter.patch(
  '/:id/review',
  ...adminRoute('admin:vehicle-document:verify'),
  validateRequest(VehicleValidation.review),
  VehicleController.reviewVehicle,
);

vehicleRouter.patch(
  '/:id/documents/:documentId/review',
  ...adminRoute('admin:vehicle-document:verify'),
  validateRequest(VehicleValidation.documentReview),
  VehicleController.reviewVehicleDocument,
);

vehicleRouter.patch(
  '/:id/suspend',
  ...adminRoute('admin:vehicle-document:verify'),
  validateRequest(VehicleValidation.suspend),
  VehicleController.suspendVehicle,
);

vehicleRouter.patch(
  '/:id/deactivate',
  ...adminRoute('admin:vehicle-document:verify'),
  validateRequest(VehicleValidation.deactivate),
  VehicleController.deactivateVehicle,
);

vehicleRouter.patch(
  '/:id/reinstate',
  ...adminRoute('admin:vehicle-document:verify'),
  validateRequest(VehicleValidation.reinstate),
  VehicleController.reinstateVehicle,
);

vehicleRouter.patch(
  '/:id/reactivate',
  ...adminRoute('admin:vehicle-document:verify'),
  validateRequest(VehicleValidation.reactivate),
  VehicleController.reactivateVehicle,
);

export { operatorVehicleRouter, vehicleRouter };
