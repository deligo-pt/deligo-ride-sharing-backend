import { Router } from 'express';
import { authorize, authenticateOnboarding } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverController } from './driver.controller';
import { DriverValidation } from './driver.validation';
import { EligibilityController } from '../eligibility/eligibility.controller';
import { EligibilityValidation } from '../eligibility/eligibility.validation';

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

export const driverRouter = router;
