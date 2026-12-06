import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { OperatorController } from './operator.controller';
import { OperatorValidation } from './operator.validation';

const router: Router = Router();

router.get(
  '/onboarding/status',
  authenticate,
  authorize('TVDE_OPERATOR'),
  OperatorController.getOnboardingStatus,
);

router.patch(
  '/onboarding/business',
  authenticate,
  authorize('TVDE_OPERATOR'),
  validateRequest(OperatorValidation.businessDetails),
  OperatorController.updateBusinessDetails,
);

// IMT licence dates can be recorded or renewed even after the onboarding profile is locked, so an
// approved Operator can always satisfy the association-activation requirement.
router.patch(
  '/licence',
  authenticate,
  authorize('TVDE_OPERATOR'),
  validateRequest(OperatorValidation.licenceDates),
  OperatorController.updateLicenceDates,
);

router.patch(
  '/onboarding/location',
  authenticate,
  authorize('TVDE_OPERATOR'),
  validateRequest(OperatorValidation.locationDetails),
  OperatorController.updateLocationDetails,
);

router.patch(
  '/onboarding/bank',
  authenticate,
  authorize('TVDE_OPERATOR'),
  validateRequest(OperatorValidation.bankDetails),
  OperatorController.updateBankDetails,
);

router.patch(
  '/onboarding/documents',
  authenticate,
  authorize('TVDE_OPERATOR'),
  validateRequest(OperatorValidation.documents),
  OperatorController.updateDocuments,
);

router.post(
  '/onboarding/submit',
  authenticate,
  authorize('TVDE_OPERATOR'),
  validateRequest(OperatorValidation.submit),
  OperatorController.submitOnboarding,
);

export const operatorRouter = router;
