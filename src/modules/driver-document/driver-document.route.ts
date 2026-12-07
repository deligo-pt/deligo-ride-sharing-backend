import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import {
  driverDocumentDownloadRateLimiter,
  driverDocumentUploadRateLimiter,
} from '../../middlewares/rateLimiter';
import { privateDocumentUploadMiddleware } from '../../middlewares/uploadMiddleware';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverDocumentController } from './driver-document.controller';
import { DriverDocumentValidation } from './driver-document.validation';

const router: Router = Router();

router.post(
  '/uploads',
  authenticate,
  authorize('DRIVER'),
  driverDocumentUploadRateLimiter,
  privateDocumentUploadMiddleware.single('file'),
  validateRequest(DriverDocumentValidation.upload),
  DriverDocumentController.uploadFile,
);

// ADMIN covers SUPER_ADMIN.
router.get(
  '/files/:fileId/download-url',
  authenticate,
  authorize('DRIVER', 'ADMIN'),
  driverDocumentDownloadRateLimiter,
  validateRequest(DriverDocumentValidation.download),
  DriverDocumentController.getDownloadUrl,
);

router.post(
  '/',
  authenticate,
  authorize('DRIVER'),
  driverDocumentUploadRateLimiter,
  validateRequest(DriverDocumentValidation.submit),
  DriverDocumentController.submitDocument,
);

router.get('/me', authenticate, authorize('DRIVER'), DriverDocumentController.getMyDocuments);

router.get(
  '/me/history',
  authenticate,
  authorize('DRIVER'),
  validateRequest(DriverDocumentValidation.history),
  DriverDocumentController.getMyHistory,
);

router.get(
  '/drivers/:driverProfileId',
  authenticate,
  authorize('ADMIN'),
  validateRequest(DriverDocumentValidation.driverRecords),
  DriverDocumentController.getDriverRecords,
);

router.patch(
  '/records/:recordId/reconcile',
  authenticate,
  authorize('ADMIN'),
  validateRequest(DriverDocumentValidation.reconcile),
  DriverDocumentController.reconcileRecord,
);

router.get(
  '/records/pending',
  authenticate,
  authorize('ADMIN'),
  validateRequest(DriverDocumentValidation.pending),
  DriverDocumentController.getPendingVersions,
);

router.patch(
  '/records/:recordId/review',
  authenticate,
  authorize('ADMIN'),
  validateRequest(DriverDocumentValidation.review),
  DriverDocumentController.reviewVersion,
);

export const driverDocumentRouter = router;
