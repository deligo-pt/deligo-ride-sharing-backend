import { Router } from 'express';
import { authenticate, authorize, authenticateOnboarding } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { KycController } from './kyc.controller';
import { KycValidation } from './kyc.validation';
import { adminRoute } from '../../middlewares/protect';
import { requireAdminPermissionBy } from '../../middlewares/adminPermission';
import { KycPermissions } from './kyc.permissions';
import {
  OperatorDocumentAdminController,
  OperatorDocumentAdminValidation,
} from '../operator/operator.documents.admin';
import { AppError } from '../../utils/errors';

const router: Router = Router();

router.get('/requirements', KycController.getKycRequirements);

router.get('/status', authenticateOnboarding, authorize('DRIVER'), KycController.getKycStatus);

// Retired: it took public URLs. Driver documents go through /driver-documents (private storage).
router.post('/documents', () => {
  throw new AppError(
    'This endpoint was retired. Upload with POST /driver-documents/uploads, then POST /driver-documents.',
    410,
    'ENDPOINT_RETIRED',
  );
});

router.get('/documents/me', authenticateOnboarding, authorize('DRIVER'), KycController.getMyDocuments);

router.get(
  '/documents/pending',
  ...adminRoute('admin:driver-document:view'),
  KycController.getPendingDocuments,
);
router.get('/documents/all', ...adminRoute('admin:driver-document:view'), KycController.getAllDocuments);
router.patch(
  '/documents/:id/review',
  ...adminRoute('admin:driver-document:verify'),
  validateRequest(KycValidation.reviewDocument),
  KycController.reviewDocument,
);

router.get('/profiles/pending', ...adminRoute('admin:driver-document:view'), KycController.getPendingProfiles);
router.patch(
  '/profiles/:driverProfileId/review',
  ...adminRoute('admin:driver-document:verify'),
  validateRequest(KycValidation.reviewProfile),
  KycController.reviewProfile,
);

router.get(
  '/pending',
  ...adminRoute('admin:driver-document:view'),
  validateRequest(KycValidation.getPendingKyc),
  KycController.getPendingKyc,
);

router.patch(
  '/:id/accept-user',
  authenticate,
  authorize('ADMIN'),
  requireAdminPermissionBy(
    KycPermissions.accept.declared,
    KycPermissions.accept.pick,
  ),
  validateRequest(KycValidation.acceptUser),
  KycController.acceptUser,
);

router.patch(
  '/:id/reject-user',
  authenticate,
  authorize('ADMIN'),
  requireAdminPermissionBy(
    KycPermissions.reject.declared,
    KycPermissions.reject.pick,
  ),
  validateRequest(KycValidation.rejectUser),
  KycController.rejectUser,
);

router.patch(
  '/:id/block-user',
  authenticate,
  authorize('ADMIN'),
  requireAdminPermissionBy(
    KycPermissions.block.declared,
    KycPermissions.block.pick,
  ),
  validateRequest(KycValidation.blockUser),
  KycController.blockUser,
);

router.patch(
  '/:id/unblock-user',
  authenticate,
  authorize('ADMIN'),
  requireAdminPermissionBy(
    KycPermissions.unblock.declared,
    KycPermissions.unblock.pick,
  ),
  validateRequest(KycValidation.unblockUser),
  KycController.unblockUser,
);

router.get(
  '/operators/licence-renewals',
  ...adminRoute('admin:operator:view'),
  validateRequest(KycValidation.listLicenceRenewals),
  KycController.listLicenceRenewals,
);

router.patch(
  '/operators/licence-renewals/:requestId/review',
  ...adminRoute('admin:operator:approve'),
  validateRequest(KycValidation.reviewLicenceRenewal),
  KycController.reviewLicenceRenewal,
);

router.patch(
  '/operators/:id/licence-expiry',
  ...adminRoute('admin:operator:approve'),
  validateRequest(KycValidation.setOperatorLicenceExpiry),
  KycController.setOperatorLicenceExpiry,
);

router.get(
  '/operators/documents/:documentId/download-url',
  ...adminRoute('admin:operator:review'),
  validateRequest(OperatorDocumentAdminValidation.document),
  OperatorDocumentAdminController.document,
);

router.get(
  '/operators/licence-renewals/:requestId/download-url',
  ...adminRoute('admin:operator:review'),
  validateRequest(OperatorDocumentAdminValidation.renewal),
  OperatorDocumentAdminController.renewal,
);

router.get(
  '/operators/:id/signature/download-url',
  ...adminRoute('admin:operator:review'),
  validateRequest(OperatorDocumentAdminValidation.signature),
  OperatorDocumentAdminController.signature,
);

export const kycRouter = router;
