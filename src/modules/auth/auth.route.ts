import { Router } from 'express';
import { authenticate, optionalAuthenticate, requireRole } from '../../middlewares/auth';
import { authRateLimiter, passwordResetVerifyRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { AuthController } from './auth.controller';
import { AuthValidation } from './auth.validation';

const router: Router = Router();

// CUSTOMER ENDPOINTS

router.post(
  '/customer/request-otp',
  authRateLimiter,
  validateRequest(AuthValidation.CustomerAuthRequestSchema),
  AuthController.requestCustomerAuthOtp,
);

router.post(
  '/customer/verify-otp',
  authRateLimiter,
  validateRequest(AuthValidation.CustomerAuthVerifySchema),
  AuthController.verifyCustomerAuthOtp,
);

router.post(
  '/customer/resend-otp',
  authRateLimiter,
  validateRequest(AuthValidation.resendOtp),
  AuthController.customerResendOtp,
);

router.post(
  '/google',
  authRateLimiter,
  validateRequest(AuthValidation.googleLogin),
  AuthController.googleLogin,
);
router.post(
  '/facebook',
  authRateLimiter,
  validateRequest(AuthValidation.facebookLogin),
  AuthController.facebookLogin,
);
router.post(
  '/apple',
  authRateLimiter,
  validateRequest(AuthValidation.appleLogin),
  AuthController.appleLogin,
);
router.post(
  '/refresh-token',
  validateRequest(AuthValidation.refreshToken),
  AuthController.refreshToken,
);

// UNIVERSAL

router.post(
  '/logout',
  optionalAuthenticate,
  validateRequest(AuthValidation.logout),
  AuthController.logout,
);

// DRIVER ENDPOINTS

router.post(
  '/driver/signup',
  authRateLimiter,
  validateRequest(AuthValidation.emailOnlySignup),
  AuthController.driverInitiateSignup,
);

router.post(
  '/driver/resend-otp',
  authRateLimiter,
  validateRequest(AuthValidation.resendOtp),
  AuthController.driverResendOtp,
);

router.post(
  '/driver/verify-otp',
  authRateLimiter,
  validateRequest(AuthValidation.verifyOtp),
  AuthController.driverVerifyOtp,
);

router.post(
  '/driver/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.driverLogin,
);

// router.post(
//   '/driver/forget-password',
//   authRateLimiter,
//   validateRequest(AuthValidation.ForgetPassword),
//   AuthController.requestPasswordResetOtp,
// );

// router.post(
//   '/driver/reset-password',
//   authRateLimiter,
//   validateRequest(AuthValidation.resetPassword),
//   AuthController.resetPassword,
// );

// FLEET MANAGER ENDPOINTS

router.post(
  '/fleet-manager/signup',
  authRateLimiter,
  validateRequest(AuthValidation.emailOnlySignup),
  AuthController.fleetInitiateSignup,
);

router.post(
  '/fleet-manager/resend-otp',
  authRateLimiter,
  validateRequest(AuthValidation.resendOtp),
  AuthController.fleetResendOtp,
);

router.post(
  '/fleet-manager/verify-otp',
  authRateLimiter,
  validateRequest(AuthValidation.verifyOtp),
  AuthController.fleetVerifyOtp,
);

router.post(
  '/fleet-manager/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.fleetLogin,
);

// router.post(
//   '/fleet-manager/forget-password',
//   authRateLimiter,
//   validateRequest(AuthValidation.ForgetPassword),
//   AuthController.requestPasswordResetOtp,
// );

// router.post(
//   '/fleet-manager/reset-password',
//   authRateLimiter,
//   validateRequest(AuthValidation.resetPassword),
//   AuthController.resetPassword,
// );

// TVDE OPERATORS ENDPOINTS

router.post(
  '/tvde-operator/signup',
  authRateLimiter,
  validateRequest(AuthValidation.emailOnlySignup),
  AuthController.tvdeInitiateSignup,
);

router.post(
  '/tvde-operator/resend-otp',
  authRateLimiter,
  validateRequest(AuthValidation.resendOtp),
  AuthController.tvdeResendOtp,
);

router.post(
  '/tvde-operator/verify-otp',
  authRateLimiter,
  validateRequest(AuthValidation.verifyOtp),
  AuthController.tvdeVerifyOtp,
);

router.post(
  '/tvde-operator/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.tvdeLogin,
);

// ADMIN ENDPOINTS

router.post(
  '/admin/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.adminLogin,
);

router.post(
  '/admin/create',
  authRateLimiter,
  authenticate,
  requireRole('ADMIN', 'SUPER_ADMIN'),
  validateRequest(AuthValidation.createAdmin),
  AuthController.createAdmin,
);

router.post(
  '/admin/set-password',
  authRateLimiter,
  validateRequest(AuthValidation.setAdminPassword),
  AuthController.setAdminPassword,
);

router.post(
  '/admin/resend-invite',
  authRateLimiter,
  validateRequest(AuthValidation.resendAdminInvite),
  AuthController.resendAdminInvite,
);

router.post(
  '/admin/forget-password',
  authRateLimiter,
  validateRequest(AuthValidation.ForgetPassword),
  AuthController.requestPasswordResetOtp,
);

router.post(
  '/admin/reset-password',
  passwordResetVerifyRateLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.resetPassword,
);

export const authRouter = router;
