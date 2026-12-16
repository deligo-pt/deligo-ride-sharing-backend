import { Router } from 'express';
import { authorize, authenticateOnboarding } from '../../middlewares/auth';
import {
  driverDocumentDownloadRateLimiter,
  driverDocumentUploadRateLimiter,
} from '../../middlewares/rateLimiter';
import { privateDocumentUploadMiddleware } from '../../middlewares/uploadMiddleware';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverDocumentController } from './driver-document.controller';
import { DriverDocumentValidation } from './driver-document.validation';
import { adminRoute } from '../../middlewares/protect';
import { requirePermissionForAdmins } from '../../middlewares/adminPermission';

const router: Router = Router();

router.post(
  '/uploads',
  authenticateOnboarding,
  authorize('DRIVER'),
  driverDocumentUploadRateLimiter,
  privateDocumentUploadMiddleware.single('file'),
  validateRequest(DriverDocumentValidation.upload),
  DriverDocumentController.uploadFile,
);

// ADMIN covers SUPER_ADMIN.
router.get(
  '/files/:fileId/download-url',
  authenticateOnboarding,
  authorize('DRIVER', 'ADMIN'),
  requirePermissionForAdmins('admin:driver-document:download'),
  driverDocumentDownloadRateLimiter,
  validateRequest(DriverDocumentValidation.download),
  DriverDocumentController.getDownloadUrl,
);

router.post(
  '/',
  authenticateOnboarding,
  authorize('DRIVER'),
  driverDocumentUploadRateLimiter,
  validateRequest(DriverDocumentValidation.submit),
  DriverDocumentController.submitDocument,
);

router.get('/me', authenticateOnboarding, authorize('DRIVER'), DriverDocumentController.getMyDocuments);

router.get(
  '/me/history',
  authenticateOnboarding,
  authorize('DRIVER'),
  validateRequest(DriverDocumentValidation.history),
  DriverDocumentController.getMyHistory,
);

router.get(
  '/drivers/:driverProfileId',
  ...adminRoute('admin:driver-document:view'),
  validateRequest(DriverDocumentValidation.driverRecords),
  DriverDocumentController.getDriverRecords,
);

router.patch(
  '/records/:recordId/reconcile',
  ...adminRoute('admin:driver-document:verify'),
  validateRequest(DriverDocumentValidation.reconcile),
  DriverDocumentController.reconcileRecord,
);

router.get(
  '/records/pending',
  ...adminRoute('admin:driver-document:view'),
  validateRequest(DriverDocumentValidation.pending),
  DriverDocumentController.getPendingVersions,
);

router.patch(
  '/records/:recordId/review',
  ...adminRoute('admin:driver-document:verify'),
  validateRequest(DriverDocumentValidation.review),
  DriverDocumentController.reviewVersion,
);

export const driverDocumentRouter = router;
