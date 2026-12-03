import type { Request, Response } from 'express';
import type { UserRole } from '@prisma/client';
import { markDeprecated } from '../../middlewares/deprecated';
import { AuthService } from './auth.service';
import {
  AppleLoginInput,
  ChangePasswordInput,
  CreateAdminInput,
  CustomerAuthRequestInput,
  CustomerAuthVerifyInput,
  EmailOnlySignupInput,
  FacebookLoginInput,
  GoogleLoginInput,
  LoginInput,
  LogoutInput,
  RefreshTokenInput,
  ResendOtpInput,
  SetAdminPasswordInput,
  VerifyOtpInput,
} from './auth.validation';
import {
  clearPortalRefreshCookie,
  clearRefreshTokenCookie,
  readPortalHint,
  readRefreshCookie,
  requirePasswordPortal,
  getClientInfo,
  setRefreshTokenCookie,
  tokensForClient,
  tokensWithoutRefresh,
} from './auth.util';
import {
  DEFAULT_SESSION_DAYS,
  PORTAL_LOGIN_ROLES,
  PORTAL_RECOVERY_SCOPES,
  REMEMBER_ME_SESSION_DAYS,
} from './auth.constant';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { SignInFlowType, ResetPasswordPayload, RecoveryScope } from './auth.interface';

export const requestCustomerAuthOtp = catchAsync(async (req: Request, res: Response) => {
  const result = await AuthService.requestCustomerAuthOtp(req.body as CustomerAuthRequestInput);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Verification code sent successfully',
    data: result,
  });
});

export const verifyCustomerAuthOtp = catchAsync(async (req: Request, res: Response) => {
  const clientInfo = {
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || 'unknown',
  };

  const result = await AuthService.verifyCustomerAuthOtp(
    req.body as CustomerAuthVerifyInput,
    clientInfo,
  );

  setRefreshTokenCookie(res, result.tokens.refreshToken, DEFAULT_SESSION_DAYS, result.user.role);

  sendResponse(res, {
    statusCode: result.isNewUser ? 201 : 200,
    success: true,
    message: result.isNewUser
      ? 'Account created and verified successfully'
      : 'Logged in successfully',
    data: {
      user: result.user,
      tokens: tokensForClient(req, result.tokens),
      isNewUser: result.isNewUser,
    },
  });
});

const resendOtpFor = (flowType: SignInFlowType): ReturnType<typeof catchAsync> =>
  catchAsync(async (req, res) => {
    const result = await AuthService.resendSignupOtp(req.body as ResendOtpInput, flowType);

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Verification code resent successfully',
      data: result,
    });
  });

const verifySignupOtpFor = (flowType: 'DRIVER' | 'OPERATOR'): ReturnType<typeof catchAsync> =>
  catchAsync(async (req, res) => {
    const result = await AuthService.verifySignupOtp(
      req.body as VerifyOtpInput,
      getClientInfo(req),
      flowType,
    );

    setRefreshTokenCookie(res, result.tokens.refreshToken, 1, result.user.role);

    sendResponse(res, {
      statusCode: 201,
      success: true,
      message: 'Account verified and created successfully',
      data: {
        user: result.user,
        tokens: tokensForClient(req, result.tokens),
      },
    });
  });

const googleLogin = catchAsync(async (req, res) => {
  const input = req.body as GoogleLoginInput;
  const result = await AuthService.googleLogin(input, getClientInfo(req));

  setRefreshTokenCookie(
    res,
    result.tokens.refreshToken,
    input.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS,
    result.user.role,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Logged in with Google successfully',
    data: {
      user: result.user,
      tokens: tokensForClient(req, result.tokens),
    },
  });
});

const facebookLogin = catchAsync(async (req, res) => {
  const input = req.body as FacebookLoginInput;
  const result = await AuthService.facebookLogin(input, getClientInfo(req));

  setRefreshTokenCookie(
    res,
    result.tokens.refreshToken,
    input.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS,
    result.user.role,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Logged in with Facebook successfully',
    data: {
      user: result.user,
      tokens: tokensForClient(req, result.tokens),
    },
  });
});

const appleLogin = catchAsync(async (req, res) => {
  const input = req.body as AppleLoginInput;
  const result = await AuthService.appleLogin(input, getClientInfo(req));

  setRefreshTokenCookie(
    res,
    result.tokens.refreshToken,
    input.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS,
    result.user.role,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Logged in with Apple successfully',
    data: {
      user: result.user,
      tokens: tokensForClient(req, result.tokens),
    },
  });
});

const refreshToken = catchAsync(async (req, res) => {
  const body = req.body as RefreshTokenInput;
  const fromCookie = body.refreshToken ? undefined : readRefreshCookie(req);
  const token = body.refreshToken || fromCookie?.token;
  const isCookieSession = !body.refreshToken;

  const { tokens, rememberMe, role } = await AuthService.refreshAccessToken(
    token || '',
    fromCookie?.portal,
  );

  setRefreshTokenCookie(
    res,
    tokens.refreshToken,
    rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS,
    role,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Token refreshed successfully',
    data: {
      tokens: isCookieSession ? tokensWithoutRefresh(tokens) : tokensForClient(req, tokens),
    },
  });
});

const logout = catchAsync(async (req, res) => {
  const body = req.body as LogoutInput;
  const fromCookie = body.refreshToken ? undefined : readRefreshCookie(req);

  const result = await AuthService.logoutUser({
    sessionId: req.user?.sessionId,
    jti: req.user?.jti,
    userId: req.user?.id,
    refreshToken: body.refreshToken || fromCookie?.token,
    fcmToken: body.fcmToken,
    clearFcmToken: body.clearFcmToken,
  });

  if (req.user) clearRefreshTokenCookie(res, req.user.role);
  else if (fromCookie?.portal) clearPortalRefreshCookie(res, fromCookie.portal);
  else clearRefreshTokenCookie(res);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Logged out successfully',
    data: result,
  });
});

const listSessions = catchAsync(async (req, res) => {
  const sessions = await AuthService.listSessions(req.user!.id, req.user!.sessionId);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Sessions retrieved successfully',
    data: { sessions },
  });
});

const revokeSession = catchAsync(async (req, res) => {
  const { sessionId } = req.params as { sessionId: string };
  const result = await AuthService.revokeOwnSession(req.user!.id, sessionId);

  // Revoking the session this very request belongs to is a logout: drop its cookie too.
  if (sessionId === req.user!.sessionId) clearRefreshTokenCookie(res, req.user!.role);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Session revoked successfully',
    data: result,
  });
});

const logoutAll = catchAsync(async (req, res) => {
  const result = await AuthService.logoutAllSessions(req.user!.id);
  clearRefreshTokenCookie(res, req.user!.role);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Signed out of all devices',
    data: result,
  });
});

const changePassword = catchAsync(async (req, res) => {
  const result = await AuthService.changePassword(req.user!.id, req.body as ChangePasswordInput);
  clearRefreshTokenCookie(res, req.user!.role);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Password changed successfully',
    data: result,
  });
});

const driverInitiateSignup = catchAsync(async (req, res) => {
  const result = await AuthService.initiateSignup(req.body as EmailOnlySignupInput, 'DRIVER');

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Verification code sent successfully',
    data: result,
  });
});

const driverLogin = catchAsync(async (req, res) => {
  const input = req.body as LoginInput;
  const result = await AuthService.login(input, getClientInfo(req), ['DRIVER']);

  setRefreshTokenCookie(
    res,
    result.tokens.refreshToken,
    input.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS,
    result.user.role,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Logged in successfully',
    data: {
      user: result.user,
      tokens: tokensForClient(req, result.tokens),
    },
  });
});

const requestPasswordResetFor = (scope: RecoveryScope): ReturnType<typeof catchAsync> =>
  catchAsync(async (req, res) => {
    const result = await AuthService.requestPasswordResetOtp(
      req.body as ResetPasswordPayload,
      scope,
    );

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Password reset code sent successfully',
      data: {
        result,
      },
    });
  });

const resetPasswordFor = (scope: RecoveryScope): ReturnType<typeof catchAsync> =>
  catchAsync(async (req, res) => {
    const result = await AuthService.resetPassword(
      req.body as { resetSessionId: string; otp: string; password: string },
      scope,
    );

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Password reset successfully',
      data: result,
    });
  });

// POST /auth/forgot-password and /auth/reset-password: shared by every role with a password. The
// portal (required) only narrows which accounts the route will act on; a reset session is stamped
// with the scope of the account's own role and can only be finished within the same portal.
const sharedForgotPassword = catchAsync(async (req, res) => {
  const portal = requirePasswordPortal(req);
  const result = await AuthService.requestPasswordResetOtp(
    req.body as ResetPasswordPayload,
    PORTAL_RECOVERY_SCOPES[portal],
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Password reset code sent successfully',
    data: { result },
  });
});

const sharedResetPassword = catchAsync(async (req, res) => {
  const portal = requirePasswordPortal(req);
  const result = await AuthService.resetPassword(
    req.body as { resetSessionId: string; otp: string; password: string },
    PORTAL_RECOVERY_SCOPES[portal],
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Password reset successfully',
    data: result,
  });
});

// POST /auth/verify-otp: one verification for Customer sign-in/signup and Driver/Operator signup.
// The flow is read from the server-side OTP session, so the response is exactly what the matching
// per-role route returns (plus `isNewUser` for every flow).
const sharedVerifyOtp = catchAsync(async (req, res) => {
  const result = await AuthService.verifyOtp(
    req.body as CustomerAuthVerifyInput,
    getClientInfo(req),
    readPortalHint(req),
  );

  setRefreshTokenCookie(res, result.tokens.refreshToken, DEFAULT_SESSION_DAYS, result.user.role);

  const customer = result.flowType === 'CUSTOMER';
  sendResponse(res, {
    statusCode: customer && !result.isNewUser ? 200 : 201,
    success: true,
    message: !customer
      ? 'Account verified and created successfully'
      : result.isNewUser
        ? 'Account created and verified successfully'
        : 'Logged in successfully',
    data: {
      user: result.user,
      tokens: tokensForClient(req, result.tokens),
      isNewUser: result.isNewUser,
    },
  });
});

const operatorInitiateSignup = catchAsync(async (req, res) => {
  const result = await AuthService.initiateSignup(
    req.body as EmailOnlySignupInput,
    'TVDE_OPERATOR',
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Verification code sent successfully',
    data: result,
  });
});

type LoginRoles = Parameters<typeof AuthService.login>[2];

const loginAs = (
  roles: LoginRoles | ((req: Request) => LoginRoles),
  deprecation?: { forRole: UserRole; successor: string },
): ReturnType<typeof catchAsync> =>
  catchAsync(async (req, res) => {
    const input = req.body as LoginInput;
    const result = await AuthService.login(
      input,
      getClientInfo(req),
      typeof roles === 'function' ? roles(req) : roles,
    );

    if (deprecation && result.user.role === deprecation.forRole) {
      markDeprecated(res, deprecation.successor);
    }

    setRefreshTokenCookie(
      res,
      result.tokens.refreshToken,
      input.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS,
      result.user.role,
    );

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Logged in successfully',
      data: {
        user: result.user,
        tokens: tokensForClient(req, result.tokens),
      },
    });
  });

const operatorLogin = loginAs(['TVDE_OPERATOR']);

// POST /auth/login: the shared password login. The allowed roles come from the portal the caller
// names in X-Auth-Portal (required); the role that signs in is whatever the database says.
const sharedLogin = loginAs((req) => PORTAL_LOGIN_ROLES[requirePasswordPortal(req)]);

// Fleet Managers are appointed by an Operator, so there is no self-service signup for them.
// This path also still serves Operators, which is what "fleet manager" used to mean (deprecated):
// they should use /auth/operator/login.
const fleetManagerLogin = loginAs(['FLEET_MANAGER', 'TVDE_OPERATOR'], {
  forRole: 'TVDE_OPERATOR',
  successor: '/api/v1/auth/operator/login',
});

const adminLogin = catchAsync(async (req, res) => {
  const input = req.body as LoginInput;
  const result = await AuthService.login(input, getClientInfo(req), ['ADMIN', 'SUPER_ADMIN']);

  setRefreshTokenCookie(
    res,
    result.tokens.refreshToken,
    input.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS,
    result.user.role,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Logged in successfully',
    data: {
      user: result.user,
      tokens: tokensForClient(req, result.tokens),
    },
  });
});

const createAdmin = catchAsync(async (req, res) => {
  const creator = { id: req.user!.id, role: req.user!.role };
  const result = await AuthService.createAdmin(req.body as CreateAdminInput, creator);

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Admin invitation sent successfully',
    data: result,
  });
});

const resendAdminInvite = catchAsync(async (req, res) => {
  const result = await AuthService.resendAdminInvite(req.body as { email: string });

  // The same answer whatever the address is; see AuthService.resendAdminInvite.
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: result.message,
    data: result,
  });
});

const setAdminPassword = catchAsync(async (req, res) => {
  const result = await AuthService.setAdminPassword(req.body as SetAdminPasswordInput);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Admin password set successfully',
    data: result,
  });
});

export const AuthController = {
  requestCustomerAuthOtp,
  verifyCustomerAuthOtp,
  customerResendOtp: resendOtpFor('CUSTOMER'),
  driverResendOtp: resendOtpFor('DRIVER'),
  operatorResendOtp: resendOtpFor('OPERATOR'),
  driverVerifyOtp: verifySignupOtpFor('DRIVER'),
  operatorVerifyOtp: verifySignupOtpFor('OPERATOR'),
  googleLogin,
  facebookLogin,
  appleLogin,
  refreshToken,
  logout,
  driverInitiateSignup,
  driverLogin,
  sharedLogin,
  sharedVerifyOtp,
  sharedForgotPassword,
  sharedResetPassword,
  requestAdminPasswordReset: requestPasswordResetFor('ADMIN'),
  resetAdminPassword: resetPasswordFor('ADMIN'),
  requestDriverPasswordReset: requestPasswordResetFor('DRIVER'),
  resetDriverPassword: resetPasswordFor('DRIVER'),
  requestOperatorPasswordReset: requestPasswordResetFor('OPERATOR'),
  resetOperatorPassword: resetPasswordFor('OPERATOR'),
  requestFleetManagerPasswordReset: requestPasswordResetFor('FLEET_MANAGER'),
  resetFleetManagerPassword: resetPasswordFor('FLEET_MANAGER'),
  changePassword,
  listSessions,
  revokeSession,
  logoutAll,
  operatorInitiateSignup,
  operatorLogin,
  fleetManagerLogin,
  adminLogin,
  createAdmin,
  resendAdminInvite,
  setAdminPassword,
};
