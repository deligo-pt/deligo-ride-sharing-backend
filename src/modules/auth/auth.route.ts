import { Router } from 'express';
import {
  authenticate,
  authenticateOnboarding,
  authorize,
  optionalAuthenticate,
} from '../../middlewares/auth';
import { deprecatedRoute } from '../../middlewares/deprecated';
import {
  accountSecurityRateLimiter,
  authRateLimiter,
  passwordResetVerifyRateLimiter,
  refreshRateLimiter,
} from '../../middlewares/rateLimiter';
import { requireJsonBody } from '../../middlewares/requireJsonBody';
import { validateRequest } from '../../middlewares/validateRequest';
import { AuthController } from './auth.controller';
import { MfaController } from './mfa.controller';
import { AuthValidation } from './auth.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.use(requireJsonBody);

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
  '/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.sharedLogin,
);

// The second step of an administrator sign-in.
router.post(
  '/login/mfa',
  authRateLimiter,
  validateRequest(AuthValidation.mfaLogin),
  MfaController.completeLogin,
);

// A fresh second factor for one kind of sensitive action (`X-Step-Up-Token`).
router.post(
  '/step-up',
  authenticate,
  authorize('ADMIN'),
  accountSecurityRateLimiter,
  validateRequest(AuthValidation.stepUp),
  MfaController.stepUp,
);

router.post(
  '/verify-otp',
  authRateLimiter,
  validateRequest(AuthValidation.CustomerAuthVerifySchema),
  AuthController.sharedVerifyOtp,
);

router.post(
  '/forgot-password',
  authRateLimiter,
  validateRequest(AuthValidation.ForgetPassword),
  AuthController.sharedForgotPassword,
);

router.post(
  '/reset-password',
  passwordResetVerifyRateLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.sharedResetPassword,
);

// `/refresh` is the shared name; `/refresh-token` is the original and is kept as is.
for (const path of ['/refresh', '/refresh-token']) {
  router.post(
    path,
    refreshRateLimiter,
    validateRequest(AuthValidation.refreshToken),
    AuthController.refreshToken,
  );
}

// UNIVERSAL

router.post(
  '/logout',
  optionalAuthenticate,
  validateRequest(AuthValidation.logout),
  AuthController.logout,
);

// SESSION AND PASSWORD MANAGEMENT (any signed-in role)

router.get('/sessions', authenticateOnboarding, AuthController.listSessions);

router.delete(
  '/sessions/:sessionId',
  authenticateOnboarding,
  accountSecurityRateLimiter,
  validateRequest(AuthValidation.sessionIdParam),
  AuthController.revokeSession,
);

router.post('/logout-all', authenticateOnboarding, accountSecurityRateLimiter, AuthController.logoutAll);

router.post(
  '/change-password',
  authenticateOnboarding,
  accountSecurityRateLimiter,
  validateRequest(AuthValidation.changePassword),
  AuthController.changePassword,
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

router.post(
  '/driver/forget-password',
  authRateLimiter,
  validateRequest(AuthValidation.ForgetPassword),
  AuthController.requestDriverPasswordReset,
);

router.post(
  '/driver/reset-password',
  passwordResetVerifyRateLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.resetDriverPassword,
);

// OPERATOR ENDPOINTS (a TVDE_OPERATOR signs up, then completes onboarding under /operator)

router.post(
  '/operator/signup',
  authRateLimiter,
  validateRequest(AuthValidation.emailOnlySignup),
  AuthController.operatorInitiateSignup,
);

router.post(
  '/operator/resend-otp',
  authRateLimiter,
  validateRequest(AuthValidation.resendOtp),
  AuthController.operatorResendOtp,
);

router.post(
  '/operator/verify-otp',
  authRateLimiter,
  validateRequest(AuthValidation.verifyOtp),
  AuthController.operatorVerifyOtp,
);

router.post(
  '/operator/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.operatorLogin,
);

const operatorAlias = (name: string): ReturnType<typeof deprecatedRoute> =>
  deprecatedRoute(`/api/v1/auth/operator/${name}`);

router.post(
  '/fleet-manager/signup',
  operatorAlias('signup'),
  authRateLimiter,
  validateRequest(AuthValidation.emailOnlySignup),
  AuthController.operatorInitiateSignup,
);

router.post(
  '/fleet-manager/resend-otp',
  operatorAlias('resend-otp'),
  authRateLimiter,
  validateRequest(AuthValidation.resendOtp),
  AuthController.operatorResendOtp,
);

router.post(
  '/fleet-manager/verify-otp',
  operatorAlias('verify-otp'),
  authRateLimiter,
  validateRequest(AuthValidation.verifyOtp),
  AuthController.operatorVerifyOtp,
);

// FLEET MANAGER ENDPOINTS (accounts are created when an Operator appoints the manager)
// The login also accepts Operators for now (deprecated, answered with a Deprecation header).

router.post(
  '/fleet-manager/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.fleetManagerLogin,
);

router.post(
  '/fleet-manager/forget-password',
  authRateLimiter,
  validateRequest(AuthValidation.ForgetPassword),
  AuthController.requestFleetManagerPasswordReset,
);

router.post(
  '/fleet-manager/reset-password',
  passwordResetVerifyRateLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.resetFleetManagerPassword,
);

router.post(
  '/operator/forget-password',
  authRateLimiter,
  validateRequest(AuthValidation.ForgetPassword),
  AuthController.requestOperatorPasswordReset,
);

router.post(
  '/operator/reset-password',
  passwordResetVerifyRateLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.resetOperatorPassword,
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
  ...adminRoute('admin:user:create-admin'),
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
  AuthController.requestAdminPasswordReset,
);

router.post(
  '/admin/reset-password',
  passwordResetVerifyRateLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.resetAdminPassword,
);

export const authRouter = router;
