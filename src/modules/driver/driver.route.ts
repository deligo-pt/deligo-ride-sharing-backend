import { Router } from 'express';
import { authenticate, authorize, authenticateOnboarding } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverController } from './driver.controller';
import { DriverValidation } from './driver.validation';
import { EligibilityController } from '../eligibility/eligibility.controller';
import { EligibilityValidation } from '../eligibility/eligibility.validation';
import { requireStepUp } from '../../middlewares/stepUp';
import { DriverAccountController } from './driver-account.controller';
import { DriverAccountValidation } from './driver-account.validation';

const router: Router = Router();

router.get('/me', authenticateOnboarding, authorize('DRIVER'), DriverController.getMyDashboard);

router.get('/me/eligibility', authenticateOnboarding, authorize('DRIVER'), DriverController.getMyEligibility);

router.get(
  '/me/eligibility/history',
  authenticateOnboarding,
  authorize('DRIVER'),
  validateRequest(EligibilityValidation.driverHistory),
  EligibilityController.driverHistory,
);

router.get(
  '/me/history',
  authenticateOnboarding,
  authorize('DRIVER'),
  validateRequest(DriverValidation.tripHistory),
  DriverController.getTripHistory,
);

// The Driver's own account standing (Part 4 addendum §4A). A suspended Driver can still read it.
router.get('/me/account', authenticateOnboarding, authorize('DRIVER'), DriverAccountController.getMine);

router.get(
  '/me/account/deactivation-preview',
  authenticate,
  authorize('DRIVER'),
  DriverAccountController.deactivationPreview,
);

router.post(
  '/me/account/deactivate',
  authenticate,
  authorize('DRIVER'),
  requireStepUp('ACCOUNT_SECURITY_CHANGE'),
  validateRequest({ body: DriverAccountValidation.selfChange }),
  DriverAccountController.deactivateMine,
);

router.post(
  '/me/account/reactivate',
  authenticate,
  authorize('DRIVER'),
  requireStepUp('ACCOUNT_SECURITY_CHANGE'),
  validateRequest({ body: DriverAccountValidation.selfChange }),
  DriverAccountController.reactivateMine,
);

export const driverRouter = router;
