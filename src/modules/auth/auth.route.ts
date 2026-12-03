import { Router } from 'express';
import { authenticate, optionalAuthenticate, requireRole } from '../../middlewares/auth';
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
import { AuthValidation } from './auth.validation';

const router: Router = Router();

// Every auth request with a body must be JSON (415 otherwise), before any credential is read.
router.use(requireJsonBody);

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
// SHARED ENDPOINTS: one route for every role whose underlying flow is the same.
//
// The role is never taken from the request. Password routes need `X-Auth-Portal`
// (driver | operator | admin), which can only NARROW who the route serves; `/verify-otp` reads the
// flow from the server-side OTP session. The per-role routes below remain for backward
// compatibility and run the same service code; see docs/Auth.md.

router.post(
  '/login',
  authRateLimiter,
  validateRequest(AuthValidation.login),
  AuthController.sharedLogin,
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

router.get('/sessions', authenticate, AuthController.listSessions);

router.delete(
  '/sessions/:sessionId',
  authenticate,
  accountSecurityRateLimiter,
  validateRequest(AuthValidation.sessionIdParam),
  AuthController.revokeSession,
);

router.post('/logout-all', authenticate, accountSecurityRateLimiter, AuthController.logoutAll);

router.post(
  '/change-password',
  authenticate,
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

// DEPRECATED aliases: "fleet manager" signup was Operator signup. Same controllers, rate limiter and
// validation as the /operator/* routes above; only the Deprecation header is added.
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
  AuthController.requestAdminPasswordReset,
);

router.post(
  '/admin/reset-password',
  passwordResetVerifyRateLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.resetAdminPassword,
);

export const authRouter = router;
