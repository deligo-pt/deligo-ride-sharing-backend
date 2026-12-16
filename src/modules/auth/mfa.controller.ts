import type { Request } from 'express';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { STEP_UP_HEADER } from '../../utils/step-up';
import { getClientInfo, setRefreshTokenCookie, tokensForClient } from './auth.util';
import { MfaFlow, type EnrollmentSubject } from './mfa.flow';
import type { MfaLoginInput, MfaSetupInput, MfaVerifyInput, StepUpInput } from './auth.validation';

const subjectOf = (req: Request, enrollmentToken: string | undefined): EnrollmentSubject => {
  if (enrollmentToken) return { enrollmentToken };
  const raw = req.headers[STEP_UP_HEADER];
  return {
    userId: req.user!.id,
    sessionId: req.user!.sessionId!,
    stepUpToken: Array.isArray(raw) ? raw[0] : raw,
  };
};

const completeLogin = catchAsync(async (req, res) => {
  const result = await MfaFlow.completeLogin(req.body as MfaLoginInput, getClientInfo(req));
  setRefreshTokenCookie(res, result.tokens.refreshToken, 1, result.user.role);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Logged in successfully',
    data: { user: result.user, tokens: tokensForClient(req, result.tokens) },
  });
});

const setup = catchAsync(async (req, res) => {
  const body = req.body as MfaSetupInput;
  const result = await MfaFlow.setup(subjectOf(req, body.mfaEnrollmentToken));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Add this account to your authenticator app, then confirm with a code',
    data: result,
  });
});

const verify = catchAsync(async (req, res) => {
  const body = req.body as MfaVerifyInput;
  const result = await MfaFlow.verifyEnrollment(
    subjectOf(req, body.mfaEnrollmentToken),
    body.code,
    getClientInfo(req),
    { requestId: req.requestId ?? null, correlationId: req.correlationId || undefined },
  );

  const { session } = result;
  if (session) {
    setRefreshTokenCookie(res, session.tokens.refreshToken, 1, session.user.role);
  }
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Authenticator set up. Store your recovery codes somewhere safe.',
    data: {
      recoveryCodes: result.recoveryCodes,
      ...(session && { user: session.user, tokens: tokensForClient(req, session.tokens) }),
    },
  });
});

const stepUp = catchAsync(async (req, res) => {
  const body = req.body as StepUpInput;
  const result = await MfaFlow.stepUp(
    { userId: req.user!.id, sessionId: req.user!.sessionId! },
    body,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Identity verified',
    data: result,
  });
});

export const MfaController = { completeLogin, setup, verify, stepUp };
