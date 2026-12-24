import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { Prisma, type SessionRevocationReason, type UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { callProvider } from '../../infrastructure/providers/provider.client';
import { redis } from '../../utils/redis';
import { sendEmail } from '../../utils/email.service';
import { isDevTestRecipient } from '../../utils/devTestRecipient';
import { sha256Hex as hashSha256 } from '../../utils/hash';
import { OtpService } from './otp.service';
import { WALLET_CURRENCY } from '../wallet/wallet.constant';
import { ReferralService } from '../referral/referral.service';
import { CUSTOM_REFERRAL_CODE_PATTERN } from '../referral/referral.constant';
import { normalizePortuguesePhone } from '../../utils/phone';
import { disconnectSessionSockets, disconnectUserSockets } from '../../sockets/socket.control';
import {
  revokeSessionAccessTokens,
  setSuspendedRideCancelSessions,
  revokeUserAccessTokens,
} from '../../utils/revocation';
import { OAuth2Client } from 'google-auth-library';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  UnauthorizedError,
  AppError,
} from '../../utils/errors';
import { redactContacts } from '../../utils/redact';
import { isAdminRole } from '../../utils/roles';
import { hashPassword, needsRehash, padFailedCheck, verifyPassword } from '../../utils/password';
import { adminSessionEndsAt, adminSessionProblem } from '../../utils/admin-session';
import { MfaService, passwordStamp, type LoginMfaStep } from './mfa.service';
import { AdminAuditService } from '../admin/admin-audit.service';
import { ADMIN_ACCOUNT_RESOURCE } from '../admin/admin-audit.projection';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import { AdminProfileProvisioner } from '../admin/admin-profile.provisioner';
import {
  assertAccountMaySignIn,
  mayRecoverPassword,
  portalForRole,
  type Portal,
} from '../../utils/accountStatus';
import {
  LoginInput,
  ResendOtpInput,
  VerifyOtpInput,
  GoogleLoginInput,
  FacebookLoginInput,
  AppleLoginInput,
  CreateAdminInput,
  SetAdminPasswordInput,
  CustomerAuthRequestInput,
  CustomerAuthVerifyInput,
} from './auth.validation';
import type {
  SignupInput,
  SignupRedisSession,
  ClientInfo,
  AuthTokens,
  SanitizedUser,
  SocialUserProfile,
  SocialAuthOptions,
  GooglePayload,
  ResetPasswordPayload,
  ResetOtpSession,
  RecoveryScope,
  SessionSummary,
  SignInFlowType,
} from './auth.interface';
import {
  DUMMY_HASH,
  EXTERNAL_API_TIMEOUT_MS,
  MAX_OTP_RESENDS,
  OTP_RESEND_COOLDOWN_MS,
  INVITE_TOKEN_TTL_SECONDS,
  DEFAULT_SESSION_DAYS,
  REMEMBER_ME_SESSION_DAYS,
  ACCESS_TOKEN_TTL_SECONDS,
  OTP_TTL_SECONDS,
  MAX_OTP_ATTEMPTS,
  passwordResetSessionKey,
  passwordResetLatestKey,
  RECOVERY_SCOPE_OF_ROLE,
  REFERRAL_CODE_ALPHABET,
  REFERRAL_CODE_PREFIX,
  REFERRAL_CODE_RANDOM_LENGTH,
  REFERRAL_CODE_PATTERN,
  DEV_REFERRAL_CODE_PATTERN,
  NON_REFERRER_ROLES,
  REFERRAL_CODE_GENERATION_ATTEMPTS,
} from './auth.constant';
import { CustomerProvisioner } from '../customer/customer.provisioner';
import { generateReferenceCode, retryOnReferenceCollision } from '../../utils/referenceCode';
import { ProfileReference } from '../profile/profile.reference';

const {
  otpSessionKey,
  reserveOtpAttempt,
  isOtpMatch,
  rejectWrongOtp,
  consumeOtpSession,
  assertOtpFlow,
  maskTarget,
  enforceOtpHourlyLimit,
  enforceOtpRateLimit,
  releaseOtpSend,
  refundOtpHourlyLimit,
  resendOtpAtomically,
  createCustomerOtp,
  logDevOtp,
  dispatchOtp,
  PASSWORD_RESET_STORE,
} = OtpService;

const SIGNUP_SESSION_NOT_FOUND = 'Signup session expired or not found. Please restart signup.';

const otpSessionNotFound = (message: string): NotFoundError =>
  new NotFoundError('Verification session', { message });

const asScopeList = (scope: RecoveryScope | readonly RecoveryScope[]): readonly RecoveryScope[] =>
  typeof scope === 'string' ? [scope] : scope;

const recoveryScopeOf = (role: string): RecoveryScope | undefined =>
  (RECOVERY_SCOPE_OF_ROLE as Record<string, RecoveryScope | undefined>)[role];

const assertFleetManagerMembership = async (
  db: TransactionClient | typeof prisma,
  user: { id: string; role: string },
): Promise<void> => {
  if (user.role !== 'FLEET_MANAGER') return;
  const membership = await db.operatorMember.findFirst({
    where: { userId: user.id, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!membership) {
    throw new ForbiddenError('This account is not authorized to sign in to this app.');
  }
};

export const googleAuthClient = new OAuth2Client();
const APPLE_JWKS = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

const ensureCustomerRecords = async (userId: string): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    await CustomerProvisioner.createIfMissing(tx, userId);
    await tx.wallet.createMany({
      data: [{ userId, balance: 0, currency: WALLET_CURRENCY }],
      skipDuplicates: true,
    });
  });
};

const lockUserSessions = async (tx: TransactionClient, userId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
};

/** A signed-out device must stop receiving pushes; a signed-in one registers its FID again. */
const clearFid = async (tx: TransactionClient, userId: string): Promise<void> => {
  await tx.user.updateMany({ where: { id: userId, fid: { not: null } }, data: { fid: null } });
};

const revokeSessionRows = async (tx: TransactionClient, userId: string): Promise<void> => {
  await tx.session.updateMany({
    where: { userId, OR: [{ isRevoked: false }, { revokedReason: 'ROTATED' }] },
    data: { isRevoked: true, revokedReason: 'REVOKED' },
  });
  await clearFid(tx, userId);
};

const endUserAccess = async (
  userId: string,
  rideCancelSessionIds: readonly string[] = [],
): Promise<void> => {
  try {
    await revokeUserAccessTokens(userId);
  } catch (err) {
    console.error(`[AUTH] Failed to write revoked:user marker for ${userId}:`, err);
  }

  try {
    // Any revocation withdraws an earlier allowance unless it names the sessions again.
    await setSuspendedRideCancelSessions(userId, rideCancelSessionIds);
  } catch (err) {
    console.error(`[AUTH] Failed to set the ride-cancel allowance for ${userId}:`, err);
  }

  disconnectUserSockets(userId);
};

const claimUnverifiedEmail = async (
  tx: TransactionClient,
  userId: string,
  provingLink?: { provider: SocialUserProfile['provider']; providerAccountId: string },
): Promise<boolean> => {
  await lockUserSessions(tx, userId);

  const claimed = await tx.user.updateMany({
    where: { id: userId, isEmailVerified: false },
    data: { isEmailVerified: true, phone: null, isPhoneVerified: false },
  });
  if (claimed.count === 0) {
    return false;
  }

  await tx.account.updateMany({
    where: { userId, isDeleted: false, ...(provingLink && { NOT: provingLink }) },
    data: { isDeleted: true, deletedAt: new Date() },
  });
  await revokeSessionRows(tx, userId);

  return true;
};

const logEmailClaim = (userId: string): void => {
  console.warn(
    `[AUTH] Email ownership of user ${userId} proven for the first time: earlier sign-in methods, sessions, push FID and phone were removed.`,
  );
};

const signJwt = (payload: object, secret: string, expiresIn: string | number): string => {
  const options: jwt.SignOptions = {
    expiresIn: expiresIn as unknown as jwt.SignOptions['expiresIn'],
  };
  return jwt.sign(payload, secret, options);
};

const sanitizeUser = (user: {
  id: string;
  email: string | null;
  phone: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string;
  status: string;
  profilePicture: string | null;
  preferredLanguage: string | null;
  referralCode: string;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  createdAt: Date;
}): SanitizedUser => {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    status: user.status,
    profilePicture: user.profilePicture,
    preferredLanguage: user.preferredLanguage,
    referralCode: user.referralCode,
    isEmailVerified: user.isEmailVerified,
    isPhoneVerified: user.isPhoneVerified,
    createdAt: user.createdAt,
  };
};

const INVALID_REFERRAL_CODE_MESSAGE = 'Invalid referral code provided';

const normalizeReferralCode = (code: string | null | undefined): string =>
  (code ?? '').trim().toUpperCase();

const isIssuedCodeFormat = (code: string): boolean =>
  REFERRAL_CODE_PATTERN.test(code) ||
  (!config.isProduction && DEV_REFERRAL_CODE_PATTERN.test(code));

const isCustomCodeFormat = (code: string): boolean => CUSTOM_REFERRAL_CODE_PATTERN.test(code);

const resolveReferrer = async (
  code: string | null | undefined,
  { tx }: { tx?: TransactionClient } = {},
): Promise<string | null> => {
  const normalized = normalizeReferralCode(code);
  const matches: Prisma.UserWhereInput[] = [];
  if (isIssuedCodeFormat(normalized)) matches.push({ referralCode: normalized });
  if (isCustomCodeFormat(normalized)) matches.push({ customReferralCode: normalized });
  if (matches.length === 0) return null;

  const db: TransactionClient = tx ?? prisma;
  const referrer = await db.user.findFirst({
    where: {
      OR: matches,
      status: 'ACTIVE',
      isDeleted: false,
      role: { notIn: [...NON_REFERRER_ROLES] },
    },
    select: { id: true },
  });
  return referrer?.id ?? null;
};

const requireReferrer = async (
  code: string,
  options: { tx?: TransactionClient } = {},
): Promise<string> => {
  const referrerId = await resolveReferrer(code, options);
  if (!referrerId) throw new BadRequestError(INVALID_REFERRAL_CODE_MESSAGE);
  return referrerId;
};

const referrerForNewAccount = async (
  code: string | null | undefined,
  tx: TransactionClient,
): Promise<string | null> => {
  if (!code) return null;
  const referrerId = await resolveReferrer(code, { tx });
  if (!referrerId) {
    console.warn('[AUTH] The referrer is no longer eligible; the account was created without one.');
  }
  return referrerId;
};

const recordReferral = async (
  tx: TransactionClient,
  referrerId: string | null,
  referee: { id: string; role: UserRole },
  code: string | null | undefined,
): Promise<void> => {
  if (!referrerId) return;
  await ReferralService.createForNewUser(tx, {
    referrerId,
    refereeId: referee.id,
    refereeRole: referee.role,
    codeUsed: normalizeReferralCode(code),
  });
};

const randomReferralCode = (): string => {
  let code = REFERRAL_CODE_PREFIX;
  for (let i = 0; i < REFERRAL_CODE_RANDOM_LENGTH; i++) {
    code += REFERRAL_CODE_ALPHABET[crypto.randomInt(0, REFERRAL_CODE_ALPHABET.length)];
  }
  return code;
};

const referralCodeTaken = async (code: string): Promise<boolean> => {
  const rows = await prisma.$queryRaw<{ taken: number }[]>`
    SELECT 1 AS taken FROM "users" WHERE "referralCode" = ${code} LIMIT 1`;
  return rows.length > 0;
};

const generateUniqueReferralCode = async (): Promise<string> => {
  for (let attempt = 0; attempt < REFERRAL_CODE_GENERATION_ATTEMPTS; attempt++) {
    const code = randomReferralCode();
    if (!(await referralCodeTaken(code))) return code;
  }
  throw new Error('Could not generate a unique referral code.');
};

const isReferralCodeCollision = (err: unknown): boolean => {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  const meta = err.meta as { target?: unknown; modelName?: unknown } | undefined;
  const target = meta?.target;
  if (Array.isArray(target)) return target.includes('referralCode');
  if (typeof target === 'string') return target.includes('referralCode');
  return JSON.stringify(err.meta ?? {}).includes('referralCode');
};

export const createWithUniqueReferralCode = async <T>(
  create: (referralCode: string) => Promise<T>,
): Promise<T> => {
  for (let attempt = 0; attempt < REFERRAL_CODE_GENERATION_ATTEMPTS; attempt++) {
    const referralCode = await generateUniqueReferralCode();
    try {
      return await create(referralCode);
    } catch (err) {
      if (!isReferralCodeCollision(err)) throw err;
    }
  }
  throw new Error('Could not create a unique referral code.');
};

export const issueSessionAndTokens = async (
  user: {
    id: string;
    email: string | null;
    phone: string | null;
    firstName: string | null;
    lastName: string | null;
    role: string;
    status: string;
    profilePicture: string | null;
    preferredLanguage: string | null;
    referralCode: string;
    isEmailVerified: boolean;
    isPhoneVerified: boolean;
    createdAt: Date;
  },
  rememberMe: boolean,
  clientInfo: ClientInfo,
  assertStillAllowed?: (tx: TransactionClient) => Promise<void>,
  mfaVerifiedAt?: Date,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const isAdmin = isAdminRole(user.role);
  if (isAdmin && !mfaVerifiedAt && config.security.adminMfaEnabled) {
    throw new ForbiddenError('This account is not authorized to sign in to this app.');
  }

  if (user.role === 'CUSTOMER') {
    await ensureCustomerRecords(user.id);
  }

  // "Remember me" does not apply to administrators: their sessions have a fixed short lifetime.
  const remember = Boolean(rememberMe) && !isAdmin;
  const durationDays = remember ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS;
  const refreshExpiresInStr = remember
    ? config.jwt.refreshExpiresInRemember || '30d'
    : config.jwt.refreshExpiresInDefault || '1d';
  const authenticatedAt = new Date();
  const expiresAt = isAdmin
    ? adminSessionEndsAt(authenticatedAt)
    : new Date(authenticatedAt.getTime() + durationDays * 24 * 60 * 60 * 1000);

  const sessionId = crypto.randomUUID();
  const jti = crypto.randomUUID();

  const accessToken = signJwt(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      sessionId,
      jti,
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    config.jwt.accessExpiresIn || '15m',
  );

  const refreshToken = signJwt(
    {
      sub: user.id,
      sessionId,
      jti: crypto.randomUUID(),
    },
    config.jwt.refreshSecret,
    refreshExpiresInStr,
  );

  const tokenHash = hashSha256(refreshToken);

  await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, user.id);
    const standing = await tx.user.findUnique({
      where: { id: user.id },
      select: { role: true, status: true, isDeleted: true },
    });
    assertAccountMaySignIn(standing);
    if (standing?.role !== user.role) {
      throw new UnauthorizedError('Your access has changed. Please sign in again.');
    }
    if (assertStillAllowed) await assertStillAllowed(tx);

    await tx.session.create({
      data: {
        id: sessionId,
        userId: user.id,
        tokenHash,
        rememberMe: remember,
        authenticatedAt,
        lastActiveAt: authenticatedAt,
        mfaVerifiedAt: mfaVerifiedAt ?? null,
        userAgent: clientInfo.userAgent || null,
        ipAddress: clientInfo.ipAddress || null,
        expiresAt,
        isRevoked: false,
      },
    });
  });

  return {
    user: { ...sanitizeUser(user), referenceCode: await ProfileReference.findReferenceCode(user) },
    tokens: {
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    },
  };
};

const sendWelcomeEmailAsync = (user: {
  email: string | null;
  firstName: string | null;
  referralCode: string;
  preferredLanguage: string | null;
}): void => {
  if (!user.email || isDevTestRecipient(user.email)) return;

  void sendEmail({
    to: user.email,
    subject: user.preferredLanguage === 'PT' ? 'Bem-vindo ao Deligo!' : 'Welcome to Deligo!',
    template: 'welcome',
    data: {
      name: user.firstName,
      referralCode: user.referralCode,
      preferredLanguage: user.preferredLanguage,
    },
  }).catch((err: unknown) => {
    console.error(
      '[AuthService] Failed to send welcome email:',
      redactContacts(err instanceof Error ? err.message : String(err)),
    );
  });
};

const verifyGoogleIdToken = async (idToken: string): Promise<GooglePayload> => {
  try {
    const audiences = config.google.audiences;
    if (!audiences || audiences.length === 0) {
      throw new UnauthorizedError('Google authentication audiences are not configured');
    }

    const ticket = await callProvider(
      { provider: 'GOOGLE', operation: 'verify-token', timeoutMs: EXTERNAL_API_TIMEOUT_MS },
      () =>
        googleAuthClient.verifyIdToken({
          idToken,
          audience: audiences.length === 1 ? audiences[0] : audiences,
        }),
    );

    const payload = ticket.getPayload();
    if (!payload || !payload.sub || !payload.email || payload.email_verified !== true) {
      throw new UnauthorizedError(
        'Google account email is not verified or token payload is incomplete',
      );
    }

    return {
      sub: payload.sub,
      email: payload.email.toLowerCase().trim(),
      email_verified: payload.email_verified,
      name: payload.name,
      given_name: payload.given_name,
      family_name: payload.family_name,
      picture: payload.picture,
    };
  } catch (err: unknown) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : 'Google token verification failed';
    throw new UnauthorizedError(`Invalid Google ID token: ${message}`);
  }
};

type AuthFlow = 'LOGIN' | 'SIGNUP';

interface CustomerAuthRedisSession {
  flowType: 'CUSTOMER';
  flow: AuthFlow;
  userId: string | null;
  payload: {
    email?: string;
    contactNumber?: string;
    referralCode: string | null;
    role: 'CUSTOMER';
  };
  otp: {
    codeHash: string;
    channel: 'EMAIL' | 'PHONE';
    expiresAt: number;
  };
  resendCount: number;
  lastSentAt: number;
}

export const requestCustomerAuthOtp = async (
  input: CustomerAuthRequestInput,
): Promise<{
  authSessionId: string;
  channel: 'EMAIL' | 'PHONE';
  maskedTarget: string;
  expiresIn: number;
}> => {
  const email = input.email?.trim().toLowerCase();
  const contactNumber = input.contactNumber
    ? (normalizePortuguesePhone(input.contactNumber) ?? input.contactNumber.trim())
    : undefined;
  const channel: 'EMAIL' | 'PHONE' = email ? 'EMAIL' : 'PHONE';
  const identifier = (email ?? contactNumber)!;

  const referralCode = input.referralCode ? normalizeReferralCode(input.referralCode) : null;
  if (referralCode) await requireReferrer(referralCode);

  const existingUser = await prisma.user.findFirst({
    where: email
      ? { email, isDeleted: false }
      : { phone: contactNumber, isPhoneVerified: true, isDeleted: false },
    select: { id: true, role: true, status: true },
  });

  await enforceOtpRateLimit(identifier);

  const { rawOtp, isDevOtp } = createCustomerOtp(identifier);
  const codeHash = hashSha256(rawOtp);
  const authSessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + config.otp.expiresInSeconds * 1000;

  const sessionData: CustomerAuthRedisSession = {
    flowType: 'CUSTOMER',
    flow: existingUser ? 'LOGIN' : 'SIGNUP',
    userId: existingUser?.id ?? null,
    payload: {
      email,
      contactNumber,
      referralCode: existingUser ? null : referralCode,
      role: 'CUSTOMER',
    },
    otp: {
      codeHash,
      channel,
      expiresAt,
    },
    resendCount: 0,
    lastSentAt: now,
  };

  const redisKey = otpSessionKey(authSessionId);
  await redis.set(redisKey, JSON.stringify(sessionData), 'EX', config.otp.signupSessionTtlSeconds);

  if (isDevOtp) {
    logDevOtp(identifier);
  } else {
    try {
      await dispatchOtp(channel, rawOtp, email ?? null, contactNumber ?? null);
    } catch (error) {
      await redis.del(redisKey, `otp:cooldown:${identifier}`);
      throw error;
    }
  }

  return {
    authSessionId,
    channel,
    maskedTarget: maskTarget(channel, email, contactNumber),
    expiresIn: config.otp.expiresInSeconds,
  };
};

export const verifyCustomerAuthOtp = async (
  input: CustomerAuthVerifyInput,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens; isNewUser: boolean }> => {
  const attempts = await reserveOtpAttempt(input.authSessionId);

  const redisKey = otpSessionKey(input.authSessionId);
  const rawData = await redis.get(redisKey);

  if (!rawData) {
    throw otpSessionNotFound(
      'Verification session expired or not found. Please request a new OTP.',
    );
  }

  const session = JSON.parse(rawData) as CustomerAuthRedisSession;
  assertOtpFlow(session, 'CUSTOMER');

  if (session.otp.channel === 'EMAIL' && session.payload.email !== input.email) {
    throw new BadRequestError('Email does not match the verification session');
  }
  if (session.otp.channel === 'PHONE' && session.payload.contactNumber !== input.contactNumber) {
    throw new BadRequestError('Phone number does not match the verification session');
  }

  if (Date.now() > session.otp.expiresAt) {
    await redis.del(redisKey);
    throw new BadRequestError('Verification code has expired. Please request a new one.');
  }

  if (!isOtpMatch(input.otp, session.otp.codeHash)) {
    return rejectWrongOtp(input.authSessionId, attempts);
  }

  await consumeOtpSession(input.authSessionId, rawData);

  if (session.flow === 'LOGIN' && session.userId) {
    const existingUser = await prisma.user.findUnique({
      where: { id: session.userId },
    });

    if (!existingUser || existingUser.isDeleted || existingUser.status !== 'ACTIVE') {
      throw new ForbiddenError('User account is inactive or unavailable.');
    }

    if (existingUser.role !== 'CUSTOMER') {
      throw new ForbiddenError('This account is not registered as a customer.');
    }

    const stillOwnsContact =
      session.otp.channel === 'PHONE'
        ? existingUser.isPhoneVerified && existingUser.phone === session.payload.contactNumber
        : existingUser.email === session.payload.email;

    if (!stillOwnsContact) {
      throw new ForbiddenError(
        'This sign-in request is no longer valid. Please request a new code.',
      );
    }

    if (session.otp.channel === 'EMAIL' && !existingUser.isEmailVerified) {
      if (await prisma.$transaction((tx) => claimUnverifiedEmail(tx, existingUser.id))) {
        await endUserAccess(existingUser.id);
        logEmailClaim(existingUser.id);
      }
    }

    const updatedUser = await prisma.user.update({
      where: { id: existingUser.id },
      data: session.otp.channel === 'EMAIL' ? { isEmailVerified: true } : { isPhoneVerified: true },
    });

    const authResult = await issueSessionAndTokens(updatedUser, false, clientInfo);
    return { ...authResult, isNewUser: false };
  }

  let createdUser;
  let releasedPhoneFromUserId: string | undefined;
  try {
    createdUser = await createWithUniqueReferralCode((ownReferralCode) =>
      prisma.$transaction(async (tx) => {
        releasedPhoneFromUserId = undefined;
        const referrerId = await referrerForNewAccount(session.payload.referralCode, tx);

        if (session.otp.channel === 'PHONE' && session.payload.contactNumber) {
          const claim = { phone: session.payload.contactNumber, isPhoneVerified: false };
          const holder = await tx.user.findFirst({ where: claim, select: { id: true } });
          if (holder) {
            await tx.user.updateMany({ where: { id: holder.id, ...claim }, data: { phone: null } });
            releasedPhoneFromUserId = holder.id;
          }
        }

        const user = await tx.user.create({
          data: {
            email: session.payload.email ?? null,
            phone: session.payload.contactNumber ?? null,
            firstName: null,
            lastName: null,
            role: 'CUSTOMER',
            status: 'ACTIVE',
            referralCode: ownReferralCode,
            referrerId,
            isEmailVerified: session.otp.channel === 'EMAIL',
            isPhoneVerified: session.otp.channel === 'PHONE',
          },
        });
        await recordReferral(tx, referrerId, user, session.payload.referralCode);

        await tx.account.create({
          data: {
            userId: user.id,
            provider: 'CREDENTIALS',
            providerAccountId: user.id,
            email: session.payload.email ?? null,
            phone: session.payload.contactNumber ?? null,
            passwordHash: null,
          },
        });

        await CustomerProvisioner.provision(tx, user.id);

        await tx.wallet.create({
          data: {
            userId: user.id,
            balance: 0,
            currency: WALLET_CURRENCY,
          },
        });

        return user;
      }),
    );
  } catch (err: unknown) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = (err.meta?.target as string[])?.join(', ') || 'field';
      throw new ConflictError(`A user with this ${target} already exists`);
    }
    throw err;
  }

  if (releasedPhoneFromUserId) {
    console.warn(
      `[AUTH] Removed an unverified phone number from user ${releasedPhoneFromUserId}: another person proved ownership by SMS.`,
    );
  }

  if (createdUser.email) {
    sendWelcomeEmailAsync(createdUser);
  }

  const authResult = await issueSessionAndTokens(createdUser, false, clientInfo);
  return { ...authResult, isNewUser: true };
};

/**
 * Tells the owner of an address that someone tried to register it again. It fails the way sending a
 * code fails, so a delivery problem does not reveal which of the two e-mails was being sent.
 */
const sendAccountExistsNotice = async (email: string): Promise<void> => {
  if (isDevTestRecipient(email)) return;
  const result = await sendEmail({
    to: email,
    subject: 'You already have a Deligo account',
    template: 'account-exists',
    data: {},
  });
  if (!result.success) {
    throw new AppError(
      'We could not send the verification code. Please try again shortly.',
      502,
      'OTP_EMAIL_DELIVERY_FAILED',
    );
  }
};

const initiateSignup = async (
  input: SignupInput,
  role: 'DRIVER' | 'TVDE_OPERATOR' = 'DRIVER',
): Promise<{
  authSessionId: string;
  channel: 'EMAIL';
  maskedTarget: string;
  expiresIn: number;
}> => {
  const email = input.email;
  const channel = 'EMAIL';

  // The answer never says whether the address already has an account (Authentication spec 3.4).
  // Both cases do the same work and return the same shape; for an existing account the session is a
  // decoy no code can satisfy, and the address's owner is told by e-mail instead.
  await enforceOtpRateLimit(email);
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });

  const referralCode = input.referralCode ? normalizeReferralCode(input.referralCode) : null;
  if (referralCode) await requireReferrer(referralCode);

  const passwordHash = await hashPassword(input.password);
  const { rawOtp, isDevOtp } = createCustomerOtp(email);
  const codeHash = hashSha256(rawOtp);
  const authSessionId = crypto.randomUUID();

  const now = Date.now();
  const expiresAt = now + config.otp.expiresInSeconds * 1000;

  const sessionData: SignupRedisSession = {
    flowType: role === 'TVDE_OPERATOR' ? 'OPERATOR' : 'DRIVER',
    payload: {
      email,
      passwordHash,
      referralCode,
      role,
    },
    otp: {
      codeHash,
      channel,
      expiresAt,
    },
    resendCount: 0,
    lastSentAt: now,
    ...(existing && { decoy: true }),
  };

  const redisKey = otpSessionKey(authSessionId);
  await redis.set(redisKey, JSON.stringify(sessionData), 'EX', config.otp.signupSessionTtlSeconds);

  try {
    if (existing) {
      await sendAccountExistsNotice(email);
    } else if (isDevOtp) {
      logDevOtp(email);
    } else {
      await dispatchOtp(channel, rawOtp, email ?? null);
    }
  } catch (error) {
    await redis.del(redisKey);
    await releaseOtpSend(email).catch(() => undefined);
    throw error;
  }

  return {
    authSessionId,
    channel,
    maskedTarget: maskTarget(channel, email),
    expiresIn: config.otp.expiresInSeconds,
  };
};

const assertSessionContact = (
  session: SignupRedisSession,
  provided: { email?: string; contactNumber?: string },
): void => {
  if (
    (provided.email !== undefined && provided.email !== session.payload.email) ||
    (provided.contactNumber !== undefined &&
      provided.contactNumber !== session.payload.contactNumber)
  ) {
    throw new BadRequestError('The provided contact does not match this signup session');
  }
};

const resendSignupOtp = async (
  input: ResendOtpInput,
  flowType: SignInFlowType,
): Promise<{
  authSessionId: string;
  channel: 'EMAIL' | 'PHONE';
  maskedTarget: string;
  expiresIn: number;
}> => {
  const redisKey = otpSessionKey(input.authSessionId);
  const rawData = await redis.get(redisKey);

  if (!rawData) {
    throw otpSessionNotFound(SIGNUP_SESSION_NOT_FOUND);
  }

  const session = JSON.parse(rawData) as SignupRedisSession;
  assertOtpFlow(session, flowType);
  assertSessionContact(session, input);
  const targetChannel = session.otp.channel;

  const identifier = session.payload.email ?? session.payload.contactNumber;
  if (!identifier) {
    throw new BadRequestError('Signup session is missing a contact');
  }

  await enforceOtpHourlyLimit(identifier);

  const { rawOtp, isDevOtp } = createCustomerOtp(identifier);

  const outcome = await resendOtpAtomically(
    input.authSessionId,
    {
      codeHash: hashSha256(rawOtp),
      expiresAt: Date.now() + config.otp.expiresInSeconds * 1000,
    },
    {
      cooldownMs: OTP_RESEND_COOLDOWN_MS,
      maxResends: MAX_OTP_RESENDS,
      fallbackTtlSeconds: config.otp.signupSessionTtlSeconds,
    },
  );

  if (outcome.status !== 'RESENT') {
    await refundOtpHourlyLimit(identifier).catch(() => undefined);
    if (outcome.status === 'NO_SESSION') throw otpSessionNotFound(SIGNUP_SESSION_NOT_FOUND);
    if (outcome.status === 'COOLING_DOWN') {
      throw new RateLimitError(
        `Please wait ${outcome.secondsLeft} seconds before requesting a new OTP`,
      );
    }
    throw new RateLimitError(
      'Maximum OTP resend limit reached for this session. Please restart registration.',
    );
  }

  if (session.decoy) {
    await sendAccountExistsNotice(identifier);
  } else if (isDevOtp) {
    logDevOtp(identifier);
  } else {
    await dispatchOtp(
      targetChannel,
      rawOtp,
      session.payload.email ?? null,
      session.payload.contactNumber ?? null,
    );
  }

  return {
    authSessionId: input.authSessionId,
    channel: targetChannel as 'EMAIL',
    maskedTarget: maskTarget(targetChannel, session.payload.email, session.payload.contactNumber),
    expiresIn: config.otp.expiresInSeconds,
  };
};

const verifySignupOtp = async (
  input: VerifyOtpInput,
  clientInfo: ClientInfo,
  flowType: 'DRIVER' | 'OPERATOR',
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const attempts = await reserveOtpAttempt(input.authSessionId);

  const rawData = await redis.get(otpSessionKey(input.authSessionId));

  if (!rawData) {
    throw otpSessionNotFound(SIGNUP_SESSION_NOT_FOUND);
  }

  const session = JSON.parse(rawData) as SignupRedisSession;
  assertOtpFlow(session, flowType);
  assertSessionContact(session, input);

  if (Date.now() > session.otp.expiresAt) {
    throw new BadRequestError('Verification code has expired. Please request a new one.');
  }

  if (session.decoy || !isOtpMatch(input.otp, session.otp.codeHash)) {
    return rejectWrongOtp(input.authSessionId, attempts);
  }

  await consumeOtpSession(input.authSessionId, rawData);

  const role = flowType === 'OPERATOR' ? 'TVDE_OPERATOR' : 'DRIVER';
  let createdUser;
  try {
    createdUser = await retryOnReferenceCollision(() =>
      createWithUniqueReferralCode((ownReferralCode) =>
        prisma.$transaction(async (tx) => {
          const referrerId = await referrerForNewAccount(session.payload.referralCode, tx);
          const user = await tx.user.create({
            data: {
              email: session.payload.email ?? null,
              phone: session.payload.contactNumber ?? null,
              firstName: null,
              lastName: null,
              role,
              status: 'PENDING_VERIFICATION',
              referralCode: ownReferralCode,
              referrerId,
              isEmailVerified: session.otp.channel === 'EMAIL',
              isPhoneVerified: session.otp.channel === 'PHONE',
            },
          });
          await recordReferral(tx, referrerId, user, session.payload.referralCode);

          await tx.account.create({
            data: {
              userId: user.id,
              provider: 'CREDENTIALS',
              providerAccountId: user.id,
              email: session.payload.email ?? null,
              phone: session.payload.contactNumber ?? null,
              passwordHash: session.payload.passwordHash ?? null,
            },
          });

          if (role === 'DRIVER') {
            await tx.driverProfile.create({
              data: {
                userId: user.id,
                driverReference: generateReferenceCode('driver'),
                kycStatus: 'NOT_SUBMITTED',
                isAvailable: false,
              },
            });
          } else {
            await tx.tvdeOperator.create({
              data: {
                userId: user.id,
                operatorReference: generateReferenceCode('operator'),
                status: 'DRAFT',
              },
            });
          }

          await tx.wallet.create({
            data: {
              userId: user.id,
              balance: 0,
              currency: WALLET_CURRENCY,
            },
          });

          return user;
        }),
      ),
    );
  } catch (err: unknown) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = (err.meta?.target as string[])?.join(', ') || 'field';
      throw new ConflictError(`A user with this ${target} already exists`);
    }
    throw err;
  }

  sendWelcomeEmailAsync(createdUser);

  return issueSessionAndTokens(createdUser, false, clientInfo);
};

const FLOW_PORTAL = { CUSTOMER: 'customer', DRIVER: 'driver', OPERATOR: 'operator' } as const;

const verifyOtp = async (
  input: CustomerAuthVerifyInput,
  clientInfo: ClientInfo,
  portal?: Portal,
): Promise<{
  flowType: SignInFlowType;
  user: SanitizedUser;
  tokens: AuthTokens;
  isNewUser: boolean;
}> => {
  const raw = await redis.get(otpSessionKey(input.authSessionId));
  let flowType: SignInFlowType = 'CUSTOMER';
  if (raw) {
    const peeked = (JSON.parse(raw) as { flowType?: string }).flowType;
    if (peeked === 'DRIVER' || peeked === 'OPERATOR' || peeked === 'CUSTOMER') {
      flowType = peeked;
      if (portal && portal !== FLOW_PORTAL[flowType]) {
        throw new ForbiddenError('This verification session belongs to a different app.');
      }
    }
  }

  if (flowType === 'CUSTOMER') {
    const result = await verifyCustomerAuthOtp(input, clientInfo);
    return { flowType, ...result };
  }

  if (!input.email) {
    throw new BadRequestError('Email is required to verify this code.');
  }
  const result = await verifySignupOtp(
    {
      authSessionId: input.authSessionId,
      email: input.email,
      otp: input.otp,
      includeRefreshToken: input.includeRefreshToken,
    },
    clientInfo,
    flowType,
  );
  return { flowType, ...result, isNewUser: true };
};

/** A finished sign-in, or (administrators) the second-factor step that still has to happen. */
export type LoginResult =
  | { user: SanitizedUser; tokens: AuthTokens; mfa?: undefined }
  | { user?: undefined; tokens?: undefined; mfa: LoginMfaStep };

/**
 * Replaces a legacy or weak hash with Argon2id while the plain password is at hand. Best effort: a
 * failure leaves the old hash, which still verifies. Returns the hash the account now holds for
 * this password.
 */
const upgradePasswordHash = async (
  accountId: string,
  password: string,
  verifiedHash: string,
): Promise<string> => {
  if (!needsRehash(verifiedHash)) return verifiedHash;
  try {
    const upgraded = await hashPassword(password);
    const { count } = await prisma.account.updateMany({
      where: { id: accountId, passwordHash: verifiedHash },
      data: { passwordHash: upgraded },
    });
    if (count === 1) return upgraded;

    // Another sign-in upgraded it first, or the password was changed. Only the former still matches.
    const current = await prisma.account.findUnique({
      where: { id: accountId },
      select: { passwordHash: true },
    });
    if (current?.passwordHash && (await verifyPassword(password, current.passwordHash))) {
      return current.passwordHash;
    }
  } catch (err) {
    console.error(
      `[AUTH] Password hash upgrade failed (account=${accountId}):`,
      redactContacts(err instanceof Error ? err.message : String(err)),
    );
  }
  return verifiedHash;
};

const login = async (
  input: LoginInput,
  clientInfo: ClientInfo,
  allowedRoles?: readonly (
    'DRIVER' | 'ADMIN' | 'SUPER_ADMIN' | 'TVDE_OPERATOR' | 'FLEET_MANAGER'
  )[],
): Promise<LoginResult> => {
  const startedAt = Date.now();
  const user = await prisma.user.findFirst({
    where: {
      email: input.email,
      isDeleted: false,
    },
    include: {
      account: {
        where: { isDeleted: false },
      },
    },
  });

  const credentialsAccount = user?.account.find((acc) => acc.provider === 'CREDENTIALS');
  const storedHash = credentialsAccount?.passwordHash;
  const passwordMatch = await verifyPassword(input.password, storedHash || DUMMY_HASH);
  if (!user || !credentialsAccount || !storedHash || !passwordMatch) {
    await padFailedCheck(startedAt);
    throw new UnauthorizedError('Invalid credentials');
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.some((role) => role === user.role)) {
    throw new ForbiddenError('This account is not authorized to sign in to this app.');
  }

  assertAccountMaySignIn(user);

  const verifiedHash = await upgradePasswordHash(credentialsAccount.id, input.password, storedHash);

  if (isAdminRole(user.role) && config.security.adminMfaEnabled) {
    return {
      mfa: await MfaService.beginLogin({
        userId: user.id,
        passwordStamp: passwordStamp(verifiedHash),
      }),
    };
  }

  return issueSessionAndTokens(user, Boolean(input.rememberMe), clientInfo, async (tx) => {
    const current = await tx.account.findUnique({
      where: { id: credentialsAccount.id },
      select: { passwordHash: true, isDeleted: true },
    });
    if (!current || current.isDeleted || current.passwordHash !== verifiedHash) {
      throw new UnauthorizedError('Invalid credentials');
    }

    await assertFleetManagerMembership(tx, user);
  });
};

const GENERIC_RESET_MESSAGE =
  'If an account exists with this email, an OTP has been sent. Please check your email.';

type PasswordResetStarted = {
  resetSessionId: string;
  channel: 'EMAIL';
  maskedTarget: string;
  expiresIn: number;
  maxAttempts: number;
  message: string;
};

export const requestPasswordResetOtp = async (
  input: ResetPasswordPayload,
  allowedScopes: RecoveryScope | readonly RecoveryScope[],
): Promise<PasswordResetStarted> => {
  const scopes = asScopeList(allowedScopes);
  const normalizedEmail = input.email?.trim().toLowerCase();
  const channel = 'EMAIL';

  await enforceOtpRateLimit(normalizedEmail);

  const response = (resetSessionId: string): PasswordResetStarted => ({
    resetSessionId,
    channel,
    maskedTarget: maskTarget(channel, normalizedEmail),
    expiresIn: OTP_TTL_SECONDS,
    maxAttempts: MAX_OTP_ATTEMPTS,
    message: GENERIC_RESET_MESSAGE,
  });

  const candidate = await prisma.user.findFirst({
    where: { email: normalizedEmail, isDeleted: false },
    select: {
      id: true,
      role: true,
      status: true,
      isDeleted: true,
      account: {
        where: { provider: 'CREDENTIALS', isDeleted: false },
        select: { passwordHash: true },
      },
    },
  });

  const scope = candidate ? recoveryScopeOf(candidate.role) : undefined;

  const eligible =
    candidate !== null &&
    scope !== undefined &&
    scopes.includes(scope) &&
    mayRecoverPassword(candidate) &&
    candidate.account.some((a) => Boolean(a.passwordHash));

  if (!eligible || !candidate || !scope) {
    console.info(
      `[AUTH] Password reset requested for no eligible account (scope=${scopes.join('|')}).`,
    );
    return response(crypto.randomUUID());
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const resetSessionId = crypto.randomUUID();
  const sessionKey = passwordResetSessionKey(resetSessionId);

  const sessionData: ResetOtpSession = {
    userId: candidate.id,
    otpHash: hashSha256(otp),
    channel,
    target: normalizedEmail,
    scope,
  };

  await redis.set(sessionKey, JSON.stringify(sessionData), 'EX', OTP_TTL_SECONDS);

  const previous = await redis.set(
    passwordResetLatestKey(candidate.id),
    resetSessionId,
    'EX',
    OTP_TTL_SECONDS,
    'GET',
  );
  if (previous && previous !== resetSessionId) {
    await redis.del(passwordResetSessionKey(previous));
  }

  void dispatchOtp(channel, otp, normalizedEmail).catch(async () => {
    console.error(`[AUTH] Password reset code could not be delivered (user=${candidate.id}).`);
    await redis.del(sessionKey).catch(() => undefined);
    await releaseOtpSend(normalizedEmail).catch(() => undefined);
  });

  return response(resetSessionId);
};

const resetPassword = async (
  input: { resetSessionId: string; otp: string; password: string },
  allowedScopes: RecoveryScope | readonly RecoveryScope[],
): Promise<{ message: string }> => {
  const scopes = asScopeList(allowedScopes);
  const { resetSessionId } = input;
  const attempts = await reserveOtpAttempt(resetSessionId, PASSWORD_RESET_STORE);

  const rawSession = await redis.get(passwordResetSessionKey(resetSessionId));

  const session = rawSession ? (JSON.parse(rawSession) as ResetOtpSession) : null;
  if (!rawSession || !session || !session.scope || !scopes.includes(session.scope)) {
    throw new BadRequestError('Invalid or expired password reset session');
  }
  const sessionScope = session.scope;

  if (!isOtpMatch(input.otp, session.otpHash)) {
    return rejectWrongOtp(resetSessionId, attempts, PASSWORD_RESET_STORE);
  }

  await consumeOtpSession(resetSessionId, rawSession, PASSWORD_RESET_STORE);

  const passwordHash = await hashPassword(input.password);

  await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, session.userId);

    const user = await tx.user.findUnique({
      where: { id: session.userId },
      select: { id: true, email: true, role: true, status: true, isDeleted: true },
    });
    if (
      !user ||
      user.email !== session.target ||
      recoveryScopeOf(user.role) !== sessionScope ||
      !mayRecoverPassword(user)
    ) {
      throw new BadRequestError('Password reset account is no longer available');
    }

    const updated = await tx.account.updateMany({
      where: {
        userId: user.id,
        provider: 'CREDENTIALS',
        isDeleted: false,
        passwordHash: { not: null },
      },
      data: { passwordHash },
    });
    if (updated.count === 0) {
      throw new BadRequestError('Password reset account is no longer available');
    }

    await revokeSessionRows(tx, user.id);
  });

  await redis.del(passwordResetLatestKey(session.userId)).catch(() => undefined);
  await endUserAccess(session.userId);

  return { message: 'Password reset successfully. You can now log in.' };
};

const changePassword = async (
  userId: string,
  input: { currentPassword: string; newPassword: string },
): Promise<{ message: string }> => {
  const account = await prisma.account.findFirst({
    where: { userId, provider: 'CREDENTIALS', isDeleted: false, user: { isDeleted: false } },
    select: { id: true, passwordHash: true },
  });

  if (!account?.passwordHash) {
    await verifyPassword(input.currentPassword, DUMMY_HASH);
    throw new BadRequestError(
      'This account has no password. It signs in with a verification code or a social account.',
      undefined,
      'NO_PASSWORD',
    );
  }

  if (!(await verifyPassword(input.currentPassword, account.passwordHash))) {
    throw new UnauthorizedError('Current password is incorrect');
  }
  if (input.currentPassword === input.newPassword) {
    throw new BadRequestError('The new password must be different from the current one');
  }

  const passwordHash = await hashPassword(input.newPassword);
  const verifiedHash = account.passwordHash;

  await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);

    const changed = await tx.account.updateMany({
      where: { id: account.id, passwordHash: verifiedHash },
      data: { passwordHash },
    });
    if (changed.count === 0) {
      throw new ConflictError('Your password was changed by another request. Please try again.');
    }
    await revokeSessionRows(tx, userId);
  });

  await endUserAccess(userId);

  return { message: 'Password changed. Please sign in again on every device.' };
};

const socialLinkRequired = (): AppError =>
  new AppError(
    'An account with this email already exists. Sign in with an email code or the method you used before.',
    409,
    'AUTH_SOCIAL_LINK_REQUIRED',
  );

const handleSocialAuth = async (
  profile: SocialUserProfile,
  options: SocialAuthOptions,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const rememberMe = options.rememberMe ?? true;
  const link = { provider: profile.provider, providerAccountId: profile.providerAccountId };

  const signInThroughLink = (
    user: Parameters<typeof issueSessionAndTokens>[0],
  ): Promise<{ user: SanitizedUser; tokens: AuthTokens }> =>
    issueSessionAndTokens(user, rememberMe, clientInfo, async (tx) => {
      const active = await tx.account.findFirst({
        where: { ...link, userId: user.id, isDeleted: false },
        select: { id: true },
      });
      if (!active) {
        throw new UnauthorizedError(
          `This ${profile.provider} login is no longer linked to the account`,
        );
      }
    });

  const existingAccount = await prisma.account.findUnique({
    where: {
      provider_providerAccountId: {
        provider: profile.provider,
        providerAccountId: profile.providerAccountId,
      },
    },
    include: {
      user: true,
    },
  });

  if (existingAccount && !existingAccount.isDeleted) {
    const user = existingAccount.user;
    if (!user || user.isDeleted) {
      throw new UnauthorizedError(
        `User account associated with this ${profile.provider} login has been deleted`,
      );
    }

    if (user.role !== 'CUSTOMER') {
      throw new ForbiddenError('Social login is not allowed for this account.');
    }
    assertAccountMaySignIn(user);

    if (
      user.role === 'CUSTOMER' &&
      !user.isEmailVerified &&
      profile.isEmailVerified &&
      profile.email === user.email &&
      (await prisma.$transaction((tx) => claimUnverifiedEmail(tx, user.id, link)))
    ) {
      await endUserAccess(user.id);
      logEmailClaim(user.id);
      return signInThroughLink(await prisma.user.findUniqueOrThrow({ where: { id: user.id } }));
    }

    return signInThroughLink(user);
  }

  // A provider e-mail that matches an existing account is never enough to link to it (Authentication
  // spec 4.2): the account's owner has to sign in with a method it already has. The answer is the
  // same whatever kind of account it is.
  if (profile.email) {
    const emailOwner = await prisma.user.findUnique({
      where: { email: profile.email },
      select: { id: true },
    });
    if (emailOwner) throw socialLinkRequired();
  }

  const firstName = profile.firstName || 'User';
  const lastName = profile.lastName || '';

  let newUser;
  try {
    newUser = await createWithUniqueReferralCode((ownReferralCode) =>
      prisma.$transaction(async (tx) => {
        const referrerId = options.referralCode
          ? await requireReferrer(options.referralCode, { tx })
          : null;

        const user = await tx.user.create({
          data: {
            email: profile.email || null,
            firstName,
            lastName,
            profilePicture: profile.profilePicture || null,
            preferredLanguage: options.preferredLanguage || 'EN',
            role: 'CUSTOMER',
            status: 'ACTIVE',
            referralCode: ownReferralCode,
            referrerId,
            isEmailVerified: profile.isEmailVerified,
            isPhoneVerified: false,
          },
        });
        await recordReferral(tx, referrerId, user, options.referralCode);

        await tx.account.upsert({
          where: {
            provider_providerAccountId: {
              provider: profile.provider,
              providerAccountId: profile.providerAccountId,
            },
          },
          create: {
            userId: user.id,
            provider: profile.provider,
            providerAccountId: profile.providerAccountId,
            email: profile.email || null,
          },
          update: {
            userId: user.id,
            email: profile.email || null,
            isDeleted: false,
            deletedAt: null,
          },
        });

        await CustomerProvisioner.provision(tx, user.id);

        await tx.wallet.create({
          data: {
            userId: user.id,
            balance: 0,
            currency: WALLET_CURRENCY,
          },
        });

        return user;
      }),
    );
  } catch (err: unknown) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = (err.meta?.target as string[])?.join(', ') || 'field';
      throw new ConflictError(`A user with this ${target} already exists`);
    }
    throw err;
  }

  sendWelcomeEmailAsync(newUser);

  return signInThroughLink(newUser);
};

const googleLogin = async (
  input: GoogleLoginInput,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const googlePayload = await verifyGoogleIdToken(input.idToken);
  const firstName =
    googlePayload.given_name || (googlePayload.name ? googlePayload.name.split(' ')[0] : 'User');
  const lastName =
    googlePayload.family_name ||
    (googlePayload.name && googlePayload.name.split(' ').length > 1
      ? googlePayload.name.split(' ').slice(1).join(' ')
      : '');

  return handleSocialAuth(
    {
      provider: 'GOOGLE',
      providerAccountId: googlePayload.sub,
      email: googlePayload.email,
      isEmailVerified: googlePayload.email_verified,
      firstName,
      lastName,
      profilePicture: googlePayload.picture || null,
    },
    {
      referralCode: input.referralCode,
      preferredLanguage: input.preferredLanguage,
      rememberMe: input.rememberMe,
    },
    clientInfo,
  );
};

const facebookLogin = async (
  input: FacebookLoginInput,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const appId = config.facebook.appId;
  const appSecret = config.facebook.appSecret;

  if (!appId || !appSecret) {
    throw new BadRequestError('Facebook authentication is not configured on the server');
  }

  const appAccessToken = `${appId}|${appSecret}`;
  const debugUrl = `https://graph.facebook.com/v21.0/debug_token?input_token=${encodeURIComponent(
    input.accessToken,
  )}&access_token=${encodeURIComponent(appAccessToken)}`;

  let debugRes: globalThis.Response;
  try {
    debugRes = await callProvider({ provider: 'FACEBOOK', operation: 'debug-token' }, () =>
      fetch(debugUrl, { signal: AbortSignal.timeout(EXTERNAL_API_TIMEOUT_MS) }),
    );
  } catch (err: unknown) {
    throw new UnauthorizedError(
      `Failed to reach Facebook verification service: ${err instanceof Error ? err.message : 'Network error'}`,
    );
  }

  const debugData = (await debugRes.json().catch(() => ({}))) as {
    data?: {
      is_valid?: boolean;
      app_id?: string;
      user_id?: string;
      error?: { message?: string };
    };
    error?: { message?: string };
  };

  if (!debugRes.ok || !debugData?.data?.is_valid || debugData.data.app_id !== appId) {
    const errorMsg =
      debugData?.data?.error?.message ||
      debugData?.error?.message ||
      'Facebook access token is invalid or does not belong to this application';
    throw new UnauthorizedError(`Facebook token verification failed: ${errorMsg}`);
  }

  const facebookUserId = debugData.data.user_id;
  if (!facebookUserId) {
    throw new UnauthorizedError('Facebook token did not yield a valid user ID');
  }

  const meUrl = `https://graph.facebook.com/v21.0/me?fields=id,email,first_name,last_name,picture.type(large)&access_token=${encodeURIComponent(
    input.accessToken,
  )}`;

  let meRes: globalThis.Response;
  try {
    meRes = await callProvider({ provider: 'FACEBOOK', operation: 'profile' }, () =>
      fetch(meUrl, { signal: AbortSignal.timeout(EXTERNAL_API_TIMEOUT_MS) }),
    );
  } catch (err: unknown) {
    throw new UnauthorizedError(
      `Failed to fetch Facebook user profile: ${err instanceof Error ? err.message : 'Network error'}`,
    );
  }

  const meData = (await meRes.json().catch(() => ({}))) as {
    id?: string;
    email?: string;
    first_name?: string;
    last_name?: string;
    picture?: {
      data?: {
        url?: string;
      };
    };
    error?: { message?: string };
  };

  if (!meRes.ok || !meData?.id) {
    const errorMsg = meData?.error?.message || 'Unable to retrieve Facebook user profile';
    throw new UnauthorizedError(`Failed to fetch Facebook user profile: ${errorMsg}`);
  }

  const email = meData.email ? meData.email.toLowerCase().trim() : null;
  const isEmailVerified = false;

  return handleSocialAuth(
    {
      provider: 'FACEBOOK',
      providerAccountId: meData.id,
      email,
      isEmailVerified,
      firstName: meData.first_name || null,
      lastName: meData.last_name || null,
      profilePicture: meData.picture?.data?.url || null,
    },
    {
      referralCode: input.referralCode,
      preferredLanguage: input.preferredLanguage,
      rememberMe: input.rememberMe,
    },
    clientInfo,
  );
};

const appleLogin = async (
  input: AppleLoginInput,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  let sub: string;
  let email: string | null = null;
  let isEmailVerified = false;
  const firstName = input.user?.firstName || null;
  const lastName = input.user?.lastName || null;

  try {
    const audiences = config.apple.audiences;
    if (!audiences || audiences.length === 0) {
      throw new UnauthorizedError('Apple authentication audiences are not configured');
    }

    const { payload } = await callProvider({ provider: 'APPLE', operation: 'verify-token' }, () =>
      jwtVerify(input.idToken, APPLE_JWKS, {
        issuer: 'https://appleid.apple.com',
        audience: audiences.length === 1 ? audiences[0] : audiences,
      }),
    );

    if (!payload.sub) {
      throw new UnauthorizedError('Apple ID token is missing the "sub" claim');
    }

    sub = payload.sub;

    if (typeof payload.email === 'string' && payload.email.length > 0) {
      email = payload.email.toLowerCase().trim();
      isEmailVerified = payload.email_verified === true || payload.email_verified === 'true';
    }
  } catch (err: unknown) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    throw new UnauthorizedError(
      `Invalid Apple ID token: ${err instanceof Error ? err.message : 'verification failed'}`,
    );
  }

  return handleSocialAuth(
    {
      provider: 'APPLE',
      providerAccountId: sub,
      email,
      isEmailVerified,
      firstName,
      lastName,
      profilePicture: null,
    },
    {
      referralCode: input.referralCode,
      preferredLanguage: input.preferredLanguage,
      rememberMe: input.rememberMe,
    },
    clientInfo,
  );
};

const rejectRevokedSession = async (
  userId: string,
  // eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents
  reason: SessionRevocationReason | null,
  reuseMessage: string,
): Promise<never> => {
  if (reason === 'ROTATED') {
    await revokeAllUserSessions(userId);
    throw new UnauthorizedError(reuseMessage);
  }

  throw new UnauthorizedError(
    reason === 'LOGGED_OUT'
      ? 'This session was logged out. Please sign in again.'
      : 'Session has been revoked. Please sign in again.',
  );
};

const refreshAccessToken = async (
  refreshToken: string,
  expectedPortal?: Portal,
): Promise<{ tokens: AuthTokens; rememberMe: boolean; role: UserRole }> => {
  if (!refreshToken) {
    throw new UnauthorizedError('Refresh token is required');
  }

  const tokenHash = hashSha256(refreshToken);

  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!session) {
    throw new UnauthorizedError('Invalid refresh token');
  }

  if (session.isRevoked) {
    return rejectRevokedSession(
      session.userId,
      session.revokedReason,
      'Session revoked due to detected token reuse security violation',
    );
  }

  if (session.expiresAt.getTime() <= Date.now()) {
    throw new UnauthorizedError('Refresh token has expired. Please sign in again.');
  }

  assertAccountMaySignIn(session.user);

  try {
    const claims = jwt.verify(refreshToken, config.jwt.refreshSecret, {
      algorithms: ['HS256'],
    }) as { sub?: string; sessionId?: string };
    if (claims.sub !== session.userId || claims.sessionId !== session.id) {
      throw new Error('token does not belong to this session');
    }
  } catch {
    throw new UnauthorizedError('Invalid refresh token signature');
  }

  if (expectedPortal && portalForRole(session.user.role) !== expectedPortal) {
    throw new UnauthorizedError('Invalid refresh token');
  }

  const isAdmin = isAdminRole(session.user.role);
  if (isAdmin && adminSessionProblem(session)) {
    throw new UnauthorizedError('Your session has expired. Please sign in again.');
  }

  if (session.user.role === 'CUSTOMER') {
    await ensureCustomerRecords(session.userId);
  }

  const durationDays = session.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS;
  const slidingExpiry = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);
  // Rotating the token never extends an administrator's sign-in.
  const newExpiresAt = isAdmin ? adminSessionEndsAt(session.authenticatedAt) : slidingExpiry;
  const refreshExpiresInStr = session.rememberMe
    ? config.jwt.refreshExpiresInRemember || '30d'
    : config.jwt.refreshExpiresInDefault || '1d';

  const newSessionId = crypto.randomUUID();
  const jti = crypto.randomUUID();

  const newAccessToken = signJwt(
    {
      sub: session.user.id,
      email: session.user.email,
      role: session.user.role,
      sessionId: newSessionId,
      jti,
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    config.jwt.accessExpiresIn || '15m',
  );

  const newRefreshToken = signJwt(
    {
      sub: session.user.id,
      sessionId: newSessionId,
      jti: crypto.randomUUID(),
    },
    config.jwt.refreshSecret,
    refreshExpiresInStr,
  );

  const newTokenHash = hashSha256(newRefreshToken);

  const rotation = await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, session.userId);

    const standing = await tx.user.findUnique({
      where: { id: session.userId },
      select: { role: true, status: true, isDeleted: true },
    });
    assertAccountMaySignIn(standing);
    if (standing?.role !== session.user.role) {
      throw new UnauthorizedError('Your access has changed. Please sign in again.');
    }
    await assertFleetManagerMembership(tx, session.user).catch(() => {
      throw new UnauthorizedError('Your access has changed. Please sign in again.');
    });

    const revoked = await tx.session.updateMany({
      where: { id: session.id, isRevoked: false },
      data: { isRevoked: true, revokedReason: 'ROTATED' },
    });

    if (revoked.count === 0) {
      const current = await tx.session.findUnique({
        where: { id: session.id },
        select: { revokedReason: true },
      });
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      return { rotated: false as const, reason: current?.revokedReason ?? null };
    }

    await tx.session.create({
      data: {
        id: newSessionId,
        userId: session.userId,
        tokenHash: newTokenHash,
        rememberMe: session.rememberMe,
        userAgent: session.userAgent,
        ipAddress: session.ipAddress,
        authenticatedAt: session.authenticatedAt,
        mfaVerifiedAt: session.mfaVerifiedAt,
        // A background refresh is not activity, so it does not restart the admin idle clock.
        lastActiveAt: isAdmin ? session.lastActiveAt : new Date(),
        expiresAt: newExpiresAt,
        isRevoked: false,
      },
    });

    return { rotated: true as const };
  });

  if (!rotation.rotated) {
    return rejectRevokedSession(
      session.userId,
      rotation.reason,
      'Session revoked due to concurrent token reuse',
    );
  }

  return {
    rememberMe: session.rememberMe,
    role: session.user.role,
    tokens: {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    },
  };
};

const revokeAllUserSessions = async (
  userId: string,
  /** Set by a suspension: the sessions live now keep one ability, cancelling a ride (ADR-005). */
  options: { keepRideCancel?: boolean } = {},
): Promise<void> => {
  const live = await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    const sessions = options.keepRideCancel
      ? await tx.session.findMany({
          where: {
            userId,
            expiresAt: { gt: new Date() },
            OR: [{ isRevoked: false }, { revokedReason: 'ROTATED' }],
          },
          select: { id: true },
        })
      : [];
    await revokeSessionRows(tx, userId);
    return sessions.map((session) => session.id);
  });

  await endUserAccess(userId, live);
};

const findRefreshTokenSession = async (
  refreshToken: string,
): Promise<{ id: string; userId: string } | null> => {
  try {
    jwt.verify(refreshToken, config.jwt.refreshSecret, { ignoreExpiration: true });
  } catch {
    return null;
  }

  return prisma.session.findUnique({
    where: { tokenHash: hashSha256(refreshToken) },
    select: { id: true, userId: true },
  });
};

const logoutUser = async (options: {
  sessionId?: string;
  jti?: string;
  exp?: number;
  userId?: string;
  refreshToken?: string;
  fid?: string;
  clearFid?: boolean;
}): Promise<{ message: string }> => {
  const tokenSession = options.refreshToken
    ? await findRefreshTokenSession(options.refreshToken)
    : null;

  const sessionIds = [
    ...new Set([options.sessionId, tokenSession?.id].filter((id): id is string => Boolean(id))),
  ];
  const ownerIds = new Set(
    [options.userId, tokenSession?.userId].filter((id): id is string => Boolean(id)),
  );

  if (sessionIds.length > 0) {
    await prisma.session.updateMany({
      where: { id: { in: sessionIds }, isRevoked: false },
      data: { isRevoked: true, revokedReason: 'LOGGED_OUT' },
    });
  }

  if (options.clearFid !== false) {
    for (const ownerId of ownerIds) {
      try {
        await prisma.user.updateMany({
          where: { id: ownerId, ...(options.fid && { fid: options.fid }) },
          data: { fid: null },
        });
      } catch (err) {
        console.error(`[AUTH] Failed to clear the FID on logout for ${ownerId}:`, err);
      }
    }
  }

  for (const sessionId of sessionIds) {
    try {
      await revokeSessionAccessTokens(sessionId);
    } catch (err) {
      console.error(`[AUTH] Failed to write revoked:session marker for ${sessionId}:`, err);
    }
    disconnectSessionSockets(sessionId);
  }

  if (options.jti) {
    const nowSec = Math.floor(Date.now() / 1000);
    const remainingSec = options.exp ? Math.max(1, options.exp - nowSec) : ACCESS_TOKEN_TTL_SECONDS;
    await redis.set(`blacklist:token:${options.jti}`, 'revoked', 'EX', remainingSec);
  }

  return { message: 'Successfully logged out' };
};

const listSessions = async (
  userId: string,
  currentSessionId: string | undefined,
): Promise<SessionSummary[]> => {
  const rows = await prisma.session.findMany({
    where: { userId, isRevoked: false, expiresAt: { gt: new Date() } },
    select: {
      id: true,
      userAgent: true,
      ipAddress: true,
      rememberMe: true,
      createdAt: true,
      expiresAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  return rows.map((row) => ({ ...row, isCurrent: row.id === currentSessionId }));
};

const revokeOwnSession = async (
  userId: string,
  sessionId: string,
): Promise<{ message: string }> => {
  const revoked = await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    const result = await tx.session.updateMany({
      where: { id: sessionId, userId, isRevoked: false, expiresAt: { gt: new Date() } },
      data: { isRevoked: true, revokedReason: 'REVOKED' },
    });
    // The FID is not tied to a session, so it may belong to the revoked device.
    if (result.count > 0) await clearFid(tx, userId);
    return result;
  });

  if (revoked.count === 0) {
    throw new NotFoundError('Session');
  }

  try {
    await revokeSessionAccessTokens(sessionId);
  } catch (err) {
    console.error(`[AUTH] Failed to write revoked:session marker for ${sessionId}:`, err);
  }
  disconnectSessionSockets(sessionId);

  return { message: 'Session revoked' };
};

/** Ends every session of the account except `keepSessionId`, with its access tokens and sockets. */
const revokeOtherSessions = async (userId: string, keepSessionId: string): Promise<void> => {
  const others = await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    const rows = await tx.session.findMany({
      where: {
        userId,
        id: { not: keepSessionId },
        OR: [{ isRevoked: false }, { revokedReason: 'ROTATED' }],
      },
      select: { id: true },
    });
    await tx.session.updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: { isRevoked: true, revokedReason: 'REVOKED' },
    });
    await clearFid(tx, userId);
    return rows;
  });

  for (const { id } of others) {
    try {
      await revokeSessionAccessTokens(id);
    } catch (err) {
      console.error(`[AUTH] Failed to write revoked:session marker for ${id}:`, err);
    }
    disconnectSessionSockets(id);
  }
};

const logoutAllSessions = async (userId: string): Promise<{ message: string }> => {
  await revokeAllUserSessions(userId);

  return { message: 'Signed out of all devices' };
};

const createAdmin = async (
  input: CreateAdminInput,
  actor: AdminActionContext,
): Promise<{ user: SanitizedUser; message: string }> => {
  const creator = { id: actor.userId };
  if (input.role === 'SUPER_ADMIN') {
    const creatorUser = await prisma.user.findUnique({
      where: { id: creator.id },
      select: { role: true },
    });

    if (creatorUser?.role !== 'SUPER_ADMIN') {
      throw new ForbiddenError('Only a SUPER_ADMIN can create another SUPER_ADMIN');
    }
  }

  const existingUser = await prisma.user.findFirst({
    where: { email: input.email, isDeleted: false },
  });
  if (existingUser) {
    throw new ConflictError('A user with this email address already exists');
  }

  const createdAdmin = await createWithUniqueReferralCode((referralCode) =>
    prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          role: input.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
          status: 'PENDING_VERIFICATION',
          isEmailVerified: false,
          referralCode,
          createdById: creator.id,
        },
      });

      await AdminProfileProvisioner.ensure(tx, {
        userId: user.id,
        role: input.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
        displayName: [input.firstName, input.lastName].filter(Boolean).join(' ') || null,
        createdByUserId: creator.id,
        onboardingStatus: 'INVITED',
      });

      await AdminAuditService.record(tx, {
        ...adminAuditContext(actor),
        module: 'auth',
        eventType: 'admin.account.created',
        action: 'CREATE',
        resourceType: ADMIN_ACCOUNT_RESOURCE,
        resourceId: user.id,
        targetUserId: user.id,
        permissionCode: 'admin:user:create-admin',
        reason: input.reason,
        after: { role: user.role, status: user.status, onboardingStatus: 'INVITED' },
      });

      return user;
    }),
  );

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSha256(rawToken);
  const redisKey = `admin:invite:${tokenHash}`;

  const payload = JSON.stringify({
    userId: createdAdmin.id,
    email: createdAdmin.email,
    role: input.role,
  });

  await redis.set(redisKey, payload, 'EX', INVITE_TOKEN_TTL_SECONDS);

  const adminUrl = config.frontend.adminUrl;
  const inviteUrl = `${adminUrl.replace(/\/+$/, '')}/set-password?token=${rawToken}`;

  try {
    const emailResult = await sendEmail({
      to: createdAdmin.email!,
      subject: 'You have been invited as an Administrator on Deligo',
      template: 'admin-invite',
      data: {
        name: createdAdmin.firstName,
        inviteUrl,
        role: input.role,
        expiresInHours: 24,
      },
    });

    if (!emailResult.success) {
      console.error(
        `[adminAuth] Failed to dispatch invitation email | userId=${createdAdmin.id}: ${redactContacts(emailResult.error ?? 'unknown error')}`,
      );
      if (config.isProduction) {
        await redis.del(redisKey);
        throw new AppError(
          'Failed to deliver the invitation email. Please try again shortly.',
          500,
          'EMAIL_DELIVERY_FAILED',
        );
      }
    }
  } catch (err: unknown) {
    if (err instanceof AppError) {
      throw err;
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(
      `[adminAuth] Exception during admin invitation email dispatch: ${redactContacts(errMsg)}`,
    );
    await redis.del(redisKey);
    throw new AppError(
      'Failed to deliver the invitation email. Please try again shortly.',
      500,
      'EMAIL_DELIVERY_FAILED',
    );
  }

  return {
    user: sanitizeUser(createdAdmin),
    message: 'Admin created. Invitation link sent to email.',
  };
};

const GENERIC_INVITE_MESSAGE =
  'If a pending administrator account exists for this email, an invitation has been sent.';

const resendAdminInvite = async (input: { email: string }): Promise<{ message: string }> => {
  const normalizedEmail = input.email.trim().toLowerCase();

  await enforceOtpRateLimit(`admin-invite:${normalizedEmail}`);

  const adminUser = await prisma.user.findFirst({
    where: {
      email: normalizedEmail,
      isDeleted: false,
      role: { in: ['ADMIN', 'SUPER_ADMIN'] },
      status: 'PENDING_VERIFICATION',
    },
    include: {
      account: { where: { provider: 'CREDENTIALS', isDeleted: false } },
    },
  });

  const eligible = adminUser !== null && !adminUser.account.some((a) => Boolean(a.passwordHash));
  if (!adminUser || !eligible) {
    console.info('[adminAuth] Invitation resend requested for no eligible account.');
    return { message: GENERIC_INVITE_MESSAGE };
  }

  const roleLabel = adminUser.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN';

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSha256(rawToken);
  const redisKey = `admin:invite:${tokenHash}`;

  await redis.set(
    redisKey,
    JSON.stringify({ userId: adminUser.id, email: adminUser.email, role: roleLabel }),
    'EX',
    INVITE_TOKEN_TTL_SECONDS,
  );

  const inviteUrl = `${config.frontend.adminUrl.replace(/\/+$/, '')}/set-password?token=${rawToken}`;

  void (async (): Promise<void> => {
    try {
      const emailResult = await sendEmail({
        to: adminUser.email!,
        subject: 'You have been invited as an Administrator on Deligo',
        template: 'admin-invite',
        data: {
          name: adminUser.firstName,
          inviteUrl,
          role: roleLabel,
          expiresInHours: 24,
        },
      });
      if (!emailResult.success) {
        throw new Error(emailResult.error ?? 'unknown error');
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(
        `[adminAuth] Failed to resend invitation email | userId=${adminUser.id}: ${redactContacts(errMsg)}`,
      );
      if (config.isProduction) {
        await redis.del(redisKey).catch(() => undefined);
        await releaseOtpSend(`admin-invite:${normalizedEmail}`).catch(() => undefined);
      }
    }
  })();

  return { message: GENERIC_INVITE_MESSAGE };
};

const setAdminPassword = async (input: SetAdminPasswordInput): Promise<{ message: string }> => {
  const tokenHash = hashSha256(input.token.trim());
  const redisKey = `admin:invite:${tokenHash}`;
  const rawData = await redis.getdel(redisKey);

  if (!rawData) {
    throw new BadRequestError('Invalid or expired invitation link');
  }

  const inviteData = JSON.parse(rawData) as { userId: string; email: string };

  const user = await prisma.user.findUnique({
    where: { id: inviteData.userId },
  });

  if (!user || user.isDeleted) {
    throw new BadRequestError('Admin user account not found or has been deleted');
  }

  if (user.status !== 'PENDING_VERIFICATION' || !isAdminRole(user.role)) {
    throw new BadRequestError('Invalid or expired invitation link');
  }

  const passwordHash = await hashPassword(input.password);

  await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, user.id);
    const activated = await tx.user.updateMany({
      where: { id: user.id, status: 'PENDING_VERIFICATION', isDeleted: false },
      data: {
        status: 'ACTIVE',
        isEmailVerified: true,
      },
    });
    if (activated.count === 0) {
      throw new BadRequestError('Invalid or expired invitation link');
    }

    await tx.account.upsert({
      where: {
        provider_providerAccountId: {
          provider: 'CREDENTIALS',
          providerAccountId: user.id,
        },
      },
      create: {
        userId: user.id,
        provider: 'CREDENTIALS',
        providerAccountId: user.id,
        email: user.email,
        passwordHash,
      },
      update: {
        passwordHash,
        isDeleted: false,
        deletedAt: null,
      },
    });

    // The password is set; the account can sign in once its second factor is enrolled.
    await tx.adminProfile.updateMany({
      where: { userId: user.id, onboardingStatus: 'INVITED' },
      data: { onboardingStatus: 'MFA_PENDING', onboardingStatusChangedAt: new Date() },
    });

    await AdminAuditService.record(tx, {
      actor: { type: user.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN', userId: user.id },
      module: 'auth',
      eventType: 'admin.account.activated',
      action: 'STATUS_CHANGE',
      resourceType: ADMIN_ACCOUNT_RESOURCE,
      resourceId: user.id,
      targetUserId: user.id,
      before: { status: user.status },
      after: { status: 'ACTIVE', onboardingStatus: 'MFA_PENDING' },
    });
  });

  await revokeAllUserSessions(user.id);

  return { message: 'Password set successfully. You can now log in.' };
};

export const AuthService = {
  hashSha256,
  sanitizeUser,
  generateUniqueReferralCode,
  resolveReferrer,
  verifyGoogleIdToken,
  requestCustomerAuthOtp,
  verifyCustomerAuthOtp,
  initiateSignup,
  resendSignupOtp,
  verifySignupOtp,
  verifyOtp,
  login,
  requestPasswordResetOtp,
  resetPassword,
  changePassword,
  listSessions,
  revokeOwnSession,
  logoutAllSessions,
  handleSocialAuth,
  googleLogin,
  facebookLogin,
  appleLogin,
  refreshAccessToken,
  revokeAllUserSessions,
  revokeOtherSessions,
  lockUserSessions,
  logoutUser,
  createAdmin,
  resendAdminInvite,
  setAdminPassword,
};
