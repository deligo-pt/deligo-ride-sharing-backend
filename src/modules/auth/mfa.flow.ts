/**
 * Everything a second factor completes: finishing an administrator sign-in, enrolling or replacing
 * the authenticator, and step-up. `MfaService` checks the codes; sessions come from `AuthService`.
 */
import { Prisma, type UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { isAdminRole } from '../../utils/roles';
import { assertAccountMaySignIn } from '../../utils/accountStatus';
import { StepUpService } from '../../utils/step-up';
import { AccessDeniedError, UnauthorizedError } from '../../utils/errors';
import type { StepUpScope } from '../../types/auth-context';
import { AdminAuditService } from '../admin/admin-audit.service';
import { ADMIN_ACCOUNT_RESOURCE } from '../admin/admin-audit.projection';
import { issueSessionAndTokens, AuthService } from './auth.service';
import { MfaService, passwordStamp, type MfaProof, type PendingSignIn } from './mfa.service';
import type { AuthTokens, ClientInfo, SanitizedUser } from './auth.interface';

const STEP_UP_TTL_SECONDS = 5 * 60;

export interface RequestTrace {
  requestId?: string | null;
  correlationId?: string;
}

/** Who is enrolling: a half-finished sign-in (its token), or a signed-in administrator. */
export type EnrollmentSubject =
  { enrollmentToken: string } | { userId: string; sessionId: string; stepUpToken?: string };

const signInUser = async (pending: PendingSignIn) => {
  const user = await prisma.user.findFirst({
    where: { id: pending.userId, isDeleted: false },
    include: { account: { where: { provider: 'CREDENTIALS', isDeleted: false } } },
  });
  const account = user?.account[0];
  if (
    !user ||
    !isAdminRole(user.role) ||
    !account?.passwordHash ||
    passwordStamp(account.passwordHash) !== pending.passwordStamp
  ) {
    throw new UnauthorizedError('This verification has expired. Please sign in again.');
  }
  assertAccountMaySignIn(user);
  return { user, accountId: account.id };
};

const openAdminSession = (
  { user, accountId }: Awaited<ReturnType<typeof signInUser>>,
  pending: PendingSignIn,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> =>
  issueSessionAndTokens(
    user,
    false,
    clientInfo,
    async (tx: TransactionClient) => {
      const current = await tx.account.findUnique({
        where: { id: accountId },
        select: { passwordHash: true, isDeleted: true },
      });
      if (
        !current?.passwordHash ||
        current.isDeleted ||
        passwordStamp(current.passwordHash) !== pending.passwordStamp
      ) {
        throw new UnauthorizedError('Invalid credentials');
      }
    },
    new Date(),
  );

/** `POST /auth/login/mfa`. */
const completeLogin = async (
  input: { mfaChallengeToken: string } & MfaProof,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const pending = await MfaService.readToken('challenge', input.mfaChallengeToken);
  const signIn = await signInUser(pending);
  await MfaService.proveFactor(pending.userId, input);
  await MfaService.consumeToken('challenge', input.mfaChallengeToken);
  return openAdminSession(signIn, pending, clientInfo);
};

const enrollmentUserId = async (subject: EnrollmentSubject): Promise<string> =>
  'enrollmentToken' in subject
    ? (await MfaService.readToken('enrollment', subject.enrollmentToken)).userId
    : subject.userId;

/** Replacing a working factor from a session needs a fresh proof of the old one. */
const assertMayReplace = async (subject: EnrollmentSubject): Promise<void> => {
  const userId = await enrollmentUserId(subject);
  const active = await prisma.mfaCredential.count({ where: { userId, status: 'ACTIVE' } });
  if (active === 0) return;
  if ('enrollmentToken' in subject) {
    // The token was issued because there was no factor; one exists now.
    throw new UnauthorizedError('This verification has expired. Please sign in again.');
  }
  if (!subject.stepUpToken) {
    throw new AccessDeniedError('AUTH_STEP_UP_REQUIRED', 'Please verify your identity again.');
  }
  const proof = await StepUpService.verify({
    token: subject.stepUpToken,
    userId: subject.userId,
    sessionId: subject.sessionId,
    scopes: ['ACCOUNT_SECURITY_CHANGE'],
  });
  if (!proof) {
    throw new AccessDeniedError('AUTH_STEP_UP_INVALID', 'Your verification is no longer valid.');
  }
};

/** `POST /security/mfa/setup`. */
const setup = async (subject: EnrollmentSubject) => {
  await assertMayReplace(subject);
  const userId = await enrollmentUserId(subject);
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true },
  });
  return MfaService.startEnrollment(userId, user.email ?? userId);
};

/**
 * `POST /security/mfa/verify`: activates the new factor. Signing in with it completes the sign-in;
 * replacing a factor ends every other session.
 */
const verifyEnrollment = async (
  subject: EnrollmentSubject,
  code: string,
  clientInfo: ClientInfo,
  trace: RequestTrace,
): Promise<{
  recoveryCodes: string[];
  session?: { user: SanitizedUser; tokens: AuthTokens };
}> => {
  const pending =
    'enrollmentToken' in subject
      ? await MfaService.readToken('enrollment', subject.enrollmentToken)
      : null;
  const signIn = pending ? await signInUser(pending) : null;
  const userId = await enrollmentUserId(subject);
  const proven = await MfaService.checkEnrollmentCode(userId, code);
  if ('enrollmentToken' in subject) {
    await MfaService.consumeToken('enrollment', subject.enrollmentToken);
  }

  const { recoveryCodes } = await prisma.$transaction(async (tx) => {
    const activated = await MfaService.activate(tx, userId, proven);
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
    const role = user.role as Extract<UserRole, 'ADMIN' | 'SUPER_ADMIN'>;

    await tx.adminProfile.updateMany({
      where: { userId, onboardingStatus: { not: 'ACTIVATED' } },
      data: {
        onboardingStatus: 'ACTIVATED',
        onboardingStatusChangedAt: new Date(),
        activatedAt: new Date(),
      },
    });

    const change = activated.replaced ? 'RESET' : 'ENABLED';
    await AdminAuditService.record(tx, {
      actor: {
        type: role,
        userId,
        sessionId: 'sessionId' in subject ? subject.sessionId : null,
      },
      module: 'auth',
      eventType: activated.replaced ? 'auth.mfa.replaced' : 'auth.mfa.enabled',
      action: 'UPDATE',
      resourceType: ADMIN_ACCOUNT_RESOURCE,
      resourceId: userId,
      targetUserId: userId,
      requestId: trace.requestId ?? null,
      correlationId: trace.correlationId,
    });
    await enqueueOutboxEvent(tx, {
      eventName: 'auth.mfa.changed',
      aggregateType: 'USER',
      aggregateId: userId,
      actorType: 'USER',
      actorId: userId,
      correlationId: trace.correlationId ?? null,
      payload: { userId, change } satisfies Prisma.InputJsonObject,
    });
    return activated;
  });

  if ('sessionId' in subject) {
    await AuthService.revokeOtherSessions(subject.userId, subject.sessionId);
  }

  return {
    recoveryCodes,
    ...(signIn && pending && { session: await openAdminSession(signIn, pending, clientInfo) }),
  };
};

/** `POST /auth/step-up`: a fresh second factor for one kind of sensitive action. */
const stepUp = async (
  caller: { userId: string; sessionId: string },
  input: { scope: StepUpScope; code: string },
): Promise<{ stepUpToken: string; expiresIn: number }> => {
  await MfaService.proveFactor(caller.userId, { code: input.code });
  const stepUpToken = await StepUpService.issue({
    userId: caller.userId,
    sessionId: caller.sessionId,
    scope: input.scope,
    ttlSeconds: STEP_UP_TTL_SECONDS,
  });
  return { stepUpToken, expiresIn: STEP_UP_TTL_SECONDS };
};

export const MfaFlow = { completeLogin, setup, verifyEnrollment, stepUp };
