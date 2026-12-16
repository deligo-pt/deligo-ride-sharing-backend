import { Router, type RequestHandler } from 'express';
import { authenticate, authorize, authenticateOnboarding } from '../../middlewares/auth';
import { contactRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { ForbiddenError } from '../../utils/errors';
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

// Customers add either contact. Drivers, who sign in by email, add only the phone number that
// going online requires. Fleet managers and admins have neither.
const driverPhoneOnly: RequestHandler = (req, _res, next) => {
  const { type } = (req.body ?? {}) as { type?: unknown };
  if (req.user?.role === 'DRIVER' && type !== 'PHONE') {
    next(new ForbiddenError('Drivers can only add a phone number here.'));
    return;
  }
  next();
};

router.post(
  '/me/contact/request-otp',
  authenticate,
  authorize('CUSTOMER', 'DRIVER'),
  driverPhoneOnly,
  contactRateLimiter,
  validateRequest(ProfileValidation.requestContactOtp),
  ProfileController.requestContactOtp,
);

router.post(
  '/me/contact/verify-otp',
  authenticate,
  authorize('CUSTOMER', 'DRIVER'),
  contactRateLimiter,
  validateRequest(ProfileValidation.verifyContactOtp),
  ProfileController.verifyContactOtp,
);

export const profileRouter = router;
