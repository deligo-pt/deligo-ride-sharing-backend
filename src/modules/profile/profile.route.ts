import { Router } from 'express';
import { authenticate, authorize, authenticateOnboarding } from '../../middlewares/auth';
import { contactRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { ProfileController } from './profile.controller';
import { ProfileValidation } from './profile.validation';

const router: Router = Router();

router.get('/me', authenticateOnboarding, ProfileController.getMyProfile);

router.patch(
  '/me',
  authenticateOnboarding,
  validateRequest((req) =>
    req.user?.role === 'DRIVER'
      ? ProfileValidation.updateMyProfile.driver
      : ProfileValidation.updateMyProfile.customer,
  ),
  ProfileController.updateMyProfile,
);

// Customers only: drivers, fleet managers and admins sign in to their accounts by email.
router.post(
  '/me/contact/request-otp',
  authenticate,
  authorize('CUSTOMER'),
  contactRateLimiter,
  validateRequest(ProfileValidation.requestContactOtp),
  ProfileController.requestContactOtp,
);

router.post(
  '/me/contact/verify-otp',
  authenticate,
  authorize('CUSTOMER'),
  contactRateLimiter,
  validateRequest(ProfileValidation.verifyContactOtp),
  ProfileController.verifyContactOtp,
);

export const profileRouter = router;
