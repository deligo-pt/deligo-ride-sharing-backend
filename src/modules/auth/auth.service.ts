import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { Prisma, type SessionRevocationReason, type UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { redis } from '../../utils/redis';
import { sendEmail } from '../../utils/email.service';
import { isDevTestRecipient } from '../../utils/devTestRecipient';
import { sha256Hex as hashSha256 } from '../../utils/hash';
import { OtpService } from './otp.service';
import { normalizePortuguesePhone } from '../../utils/phone';
import { disconnectSessionSockets, disconnectUserSockets } from '../../sockets/socket.control';
import { revokeSessionAccessTokens, revokeUserAccessTokens } from '../../utils/revocation';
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
} from './auth.constant';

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

/** The recovery scope of a role; undefined for a role that has no password to recover (CUSTOMER). */
const recoveryScopeOf = (role: string): RecoveryScope | undefined =>
  (RECOVERY_SCOPE_OF_ROLE as Record<string, RecoveryScope | undefined>)[role];

/**
 * A Fleet Manager works for an Operator only through an ACTIVE membership. Without one (none ever
 * created, PENDING, SUSPENDED or REMOVED) the account may not hold a session in the operator
 * portal. The caller gets the same answer as for any other account that may not use this app, so
 * the response says nothing about memberships.
 */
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
  await prisma.$transaction([
    prisma.customerProfile.createMany({ data: [{ userId }], skipDuplicates: true }),
    prisma.wallet.createMany({
      data: [{ userId, balance: 0, currency: 'USD' }],
      skipDuplicates: true,
    }),
  ]);
};

const lockUserSessions = async (tx: TransactionClient, userId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
};

const revokeSessionRows = async (tx: TransactionClient, userId: string): Promise<void> => {
  await tx.session.updateMany({
    where: { userId, OR: [{ isRevoked: false }, { revokedReason: 'ROTATED' }] },
    data: { isRevoked: true, revokedReason: 'REVOKED' },
  });
};

const endUserAccess = async (userId: string): Promise<void> => {
  try {
    await revokeUserAccessTokens(userId);
  } catch (err) {
    console.error(`[AUTH] Failed to write revoked:user marker for ${userId}:`, err);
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
    data: { isEmailVerified: true, phone: null, isPhoneVerified: false, fcmToken: null },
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
    `[AUTH] Email ownership of user ${userId} proven for the first time: earlier sign-in methods, sessions, push token and phone were removed.`,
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

const generateUniqueReferralCode = async (): Promise<string> => {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (let attempt = 0; attempt < 5; attempt++) {
    let code = 'DL';
    for (let i = 0; i < 6; i++) {
      code += chars[crypto.randomInt(0, chars.length)];
    }
    const existing = await prisma.user.findUnique({ where: { referralCode: code } });
    if (!existing) {
      return code;
    }
  }
  return `DL${Date.now().toString(36).toUpperCase().slice(-6)}`;
};

const issueSessionAndTokens = async (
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
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  if (user.role === 'CUSTOMER') {
    await ensureCustomerRecords(user.id);
  }

  const durationDays = rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS;
  const refreshExpiresInStr = rememberMe
    ? config.jwt.refreshExpiresInRemember || '30d'
    : config.jwt.refreshExpiresInDefault || '1d';
  const expiresAt = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);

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
    // The same row lock that suspension, password change and "log out everywhere" take. Whatever
    // was decided about this account before the lock is decided again under it, so a login that
    // raced with one of those cannot end up with a live session.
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
        rememberMe: Boolean(rememberMe),
        userAgent: clientInfo.userAgent || null,
        ipAddress: clientInfo.ipAddress || null,
        expiresAt,
        isRevoked: false,
      },
    });
  });

  return {
    user: sanitizeUser(user),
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

    const ticket = await googleAuthClient.verifyIdToken({
      idToken,
      audience: audiences.length === 1 ? audiences[0] : audiences,
    });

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
    referrerId: string | null;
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

  const existingUser = await prisma.user.findFirst({
    where: email
      ? { email, isDeleted: false }
      : { phone: contactNumber, isPhoneVerified: true, isDeleted: false },
    select: { id: true, role: true, status: true },
  });

  let referrerId: string | null = null;
  if (!existingUser && input.referralCode) {
    const code = input.referralCode.trim().toUpperCase();
    const referrer = await prisma.user.findUnique({
      where: { referralCode: code },
      select: { id: true, isDeleted: true },
    });
    if (!referrer || referrer.isDeleted) {
      throw new BadRequestError('Invalid referral code provided');
    }
    referrerId = referrer.id;
  }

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
      referralCode: !existingUser ? input.referralCode?.trim().toUpperCase() || null : null,
      referrerId,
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

  const ownReferralCode = await generateUniqueReferralCode();

  let createdUser;
  let releasedPhoneFromUserId: string | undefined;
  try {
    createdUser = await prisma.$transaction(async (tx) => {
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
          referrerId: session.payload.referrerId,
          isEmailVerified: session.otp.channel === 'EMAIL',
          isPhoneVerified: session.otp.channel === 'PHONE',
        },
      });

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

      await tx.customerProfile.create({
        data: { userId: user.id },
      });

      await tx.wallet.create({
        data: {
          userId: user.id,
          balance: 0,
          currency: 'USD',
        },
      });

      return user;
    });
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

  const existing = await prisma.user.findFirst({ where: { email, isDeleted: false } });
  if (existing) {
    throw new ConflictError('A user with this email address already exists');
  }

  // The same cooldown and hourly quota every other flow uses for this address, so signup cannot be
  // used to send an unlimited number of codes to it.
  await enforceOtpRateLimit(email);

  let referrerId: string | null = null;
  if (input.referralCode) {
    const code = input.referralCode.trim().toUpperCase();
    const referrer = await prisma.user.findUnique({
      where: { referralCode: code },
    });
    if (!referrer || referrer.isDeleted) {
      throw new BadRequestError('Invalid referral code provided');
    }
    referrerId = referrer.id;
  }

  const passwordHash = await bcrypt.hash(input.password, config.bcrypt.saltRounds);
  const rawOtp = crypto.randomInt(100000, 1000000).toString();
  const codeHash = hashSha256(rawOtp);
  const authSessionId = crypto.randomUUID();

  const now = Date.now();
  const expiresAt = now + config.otp.expiresInSeconds * 1000;

  const sessionData: SignupRedisSession = {
    flowType: role === 'TVDE_OPERATOR' ? 'OPERATOR' : 'DRIVER',
    payload: {
      email,
      passwordHash,
      referralCode: input.referralCode?.trim().toUpperCase() || null,
      referrerId,
      role,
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

  try {
    await dispatchOtp(channel, rawOtp, email ?? null);
  } catch (error) {
    // Nothing was delivered: drop the session (it holds the password hash) and give the quota back.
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

  // Spend the shared hourly quota first; give it back if the session refuses the resend, so a
  // refused attempt does not eat into the allowance.
  await enforceOtpHourlyLimit(identifier);

  const { rawOtp, isDevOtp } =
    session.flowType === 'CUSTOMER'
      ? createCustomerOtp(identifier)
      : { rawOtp: crypto.randomInt(100000, 1000000).toString(), isDevOtp: false };

  // Cooldown, resend count and the replacement of the code are one atomic step in Redis. Two
  // simultaneous resends cannot both pass, and only the winner's code is ever stored.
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

  if (isDevOtp) {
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

  if (!isOtpMatch(input.otp, session.otp.codeHash)) {
    return rejectWrongOtp(input.authSessionId, attempts);
  }

  await consumeOtpSession(input.authSessionId, rawData);

  const role = flowType === 'OPERATOR' ? 'TVDE_OPERATOR' : 'DRIVER';
  const ownReferralCode = await generateUniqueReferralCode();

  let createdUser;
  try {
    createdUser = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: session.payload.email ?? null,
          phone: session.payload.contactNumber ?? null,
          firstName: null,
          lastName: null,
          role,
          status: 'PENDING_VERIFICATION',
          referralCode: ownReferralCode,
          referrerId: session.payload.referrerId,
          isEmailVerified: session.otp.channel === 'EMAIL',
          isPhoneVerified: session.otp.channel === 'PHONE',
        },
      });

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
            kycStatus: 'NOT_SUBMITTED',
            isAvailable: false,
          },
        });
      } else {
        await tx.tvdeOperator.create({
          data: {
            userId: user.id,
            status: 'DRAFT',
          },
        });
      }

      await tx.wallet.create({
        data: {
          userId: user.id,
          balance: 0,
          currency: 'USD',
        },
      });

      return user;
    });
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

/**
 * The one OTP verification for every sign-in and signup flow. Which flow a code belongs to is
 * read from the server-side session it was issued for, never from the request: a Driver signup
 * code can only ever finish a Driver signup, a Customer code only a Customer sign-in, and a code
 * from any other purpose (password reset, contact verification) is refused by the flow check in
 * the verifier it is routed to. An `X-Auth-Portal` hint, when sent, must agree with the session's
 * flow, and is checked before the code is looked at or consumed.
 */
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
  // A read-only peek. Everything that matters (attempt budget, flow, contact, expiry, single use)
  // is enforced again by the verifier below, which is the same code the per-role routes run.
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

const login = async (
  input: LoginInput,
  clientInfo: ClientInfo,
  allowedRoles?: readonly (
    'DRIVER' | 'ADMIN' | 'SUPER_ADMIN' | 'TVDE_OPERATOR' | 'FLEET_MANAGER'
  )[],
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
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

  if (!user) {
    await bcrypt.compare(input.password, DUMMY_HASH);
    throw new UnauthorizedError('Invalid credentials');
  }

  const credentialsAccount = user.account.find((acc) => acc.provider === 'CREDENTIALS');

  if (!credentialsAccount || !credentialsAccount.passwordHash) {
    await bcrypt.compare(input.password, DUMMY_HASH);
    throw new UnauthorizedError('Invalid credentials');
  }

  const passwordMatch = await bcrypt.compare(input.password, credentialsAccount.passwordHash);
  if (!passwordMatch) {
    throw new UnauthorizedError('Invalid credentials');
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.some((role) => role === user.role)) {
    throw new ForbiddenError('This account is not authorized to sign in to this app.');
  }

  assertAccountMaySignIn(user);

  const verifiedHash = credentialsAccount.passwordHash;
  return issueSessionAndTokens(user, Boolean(input.rememberMe), clientInfo, async (tx) => {
    // A password reset or change that committed after the check above has revoked every session
    // and replaced the password; this login must not create a new one from the old password.
    const current = await tx.account.findUnique({
      where: { id: credentialsAccount.id },
      select: { passwordHash: true, isDeleted: true },
    });
    if (!current || current.isDeleted || current.passwordHash !== verifiedHash) {
      throw new UnauthorizedError('Invalid credentials');
    }
    // Decided under the same lock as the session insert, so a membership that was suspended or
    // removed an instant ago cannot still produce a session.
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

/**
 * Starts a password reset for the roles of one recovery scope.
 *
 * The response is identical whether or not a reset really started, so it cannot be used to find
 * out which addresses have accounts: same fields, same status, same masking of the caller's own
 * input, and the code is delivered in the background so the response time does not depend on it.
 * A reset starts only for an existing account of a role in `scope`, in good standing, that has a
 * password. Everything else (unknown address, a customer, a suspended account, a social-only
 * account) gets the same answer and no code. Customers sign in with a code and have no password.
 * A failed delivery is logged and the caller can ask again after the cooldown; it is not reported
 * to the caller because that would reveal that the account exists.
 */
export const requestPasswordResetOtp = async (
  input: ResetPasswordPayload,
  allowedScopes: RecoveryScope | readonly RecoveryScope[],
): Promise<PasswordResetStarted> => {
  const scopes = asScopeList(allowedScopes);
  const normalizedEmail = input.email?.trim().toLowerCase();
  const channel = 'EMAIL';

  // Counted for every address, existing or not, so the limits themselves reveal nothing.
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

  // The scope comes from the account's own role in the database, never from the request: the
  // caller's portal only decides which scopes are acceptable here.
  const scope = candidate ? recoveryScopeOf(candidate.role) : undefined;

  const eligible =
    candidate !== null &&
    scope !== undefined &&
    scopes.includes(scope) &&
    mayRecoverPassword(candidate) &&
    candidate.account.some((a) => Boolean(a.passwordHash));

  if (!eligible || !candidate || !scope) {
    // A throwaway id: finishing it fails exactly like an expired session.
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

  // One live reset per account: a new request retires the previous session and its code.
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

  // A session started on another route family looks exactly like a missing one.
  const session = rawSession ? (JSON.parse(rawSession) as ResetOtpSession) : null;
  if (!rawSession || !session || !session.scope || !scopes.includes(session.scope)) {
    throw new BadRequestError('Invalid or expired password reset session');
  }
  const sessionScope = session.scope;

  if (!isOtpMatch(input.otp, session.otpHash)) {
    return rejectWrongOtp(resetSessionId, attempts, PASSWORD_RESET_STORE);
  }

  await consumeOtpSession(resetSessionId, rawSession, PASSWORD_RESET_STORE);

  const passwordHash = await bcrypt.hash(input.password, config.bcrypt.saltRounds);

  await prisma.$transaction(async (tx) => {
    // The same lock logins, suspensions and "log out everywhere" take.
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

    // Only an existing password is replaced: a reset never gives a social-only account a password.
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

/**
 * Changes the password of the signed-in user and signs them out everywhere, this device included.
 * The current password is required, and guessing it is limited per user by the route's limiter.
 */
const changePassword = async (
  userId: string,
  input: { currentPassword: string; newPassword: string },
): Promise<{ message: string }> => {
  const account = await prisma.account.findFirst({
    where: { userId, provider: 'CREDENTIALS', isDeleted: false, user: { isDeleted: false } },
    select: { id: true, passwordHash: true },
  });

  if (!account?.passwordHash) {
    // Customers (and social-only accounts) have no password to change.
    await bcrypt.compare(input.currentPassword, DUMMY_HASH);
    throw new BadRequestError(
      'This account has no password. It signs in with a verification code or a social account.',
      undefined,
      'NO_PASSWORD',
    );
  }

  if (!(await bcrypt.compare(input.currentPassword, account.passwordHash))) {
    throw new UnauthorizedError('Current password is incorrect');
  }
  if (input.currentPassword === input.newPassword) {
    throw new BadRequestError('The new password must be different from the current one');
  }

  const passwordHash = await bcrypt.hash(input.newPassword, config.bcrypt.saltRounds);
  const verifiedHash = account.passwordHash;

  await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    // Two simultaneous changes: only the one that still sees the password it verified wins.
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

  if (profile.email && profile.isEmailVerified) {
    const existingUserByEmail = await prisma.user.findFirst({
      where: {
        email: profile.email,
        isDeleted: false,
      },
      include: {
        account: {
          where: { isDeleted: false },
        },
      },
    });

    if (existingUserByEmail) {
      if (existingUserByEmail.role !== 'CUSTOMER') {
        throw new ForbiddenError('Social login is not allowed for this account.');
      }

      if (existingUserByEmail.status === 'SUSPENDED') {
        throw new ForbiddenError(
          'Your account has been suspended. Please contact customer support.',
        );
      }
      if (existingUserByEmail.status === 'DEACTIVATED') {
        throw new ForbiddenError('Your account has been deactivated.');
      }

      const { updatedUser, claimed } = await prisma.$transaction(async (tx) => {
        const claimed = await claimUnverifiedEmail(tx, existingUserByEmail.id);

        await tx.account.upsert({
          where: {
            provider_providerAccountId: link,
          },
          create: {
            userId: existingUserByEmail.id,
            ...link,
            email: profile.email,
          },
          update: {
            userId: existingUserByEmail.id,
            email: profile.email,
            isDeleted: false,
            deletedAt: null,
          },
        });

        const userUpdates: Prisma.UserUpdateInput = {};

        if (existingUserByEmail.status === 'PENDING_VERIFICATION') {
          userUpdates.status = 'ACTIVE';
        }

        if (!existingUserByEmail.profilePicture && profile.profilePicture) {
          userUpdates.profilePicture = profile.profilePicture;
        }

        return {
          claimed,
          updatedUser: await tx.user.update({
            where: { id: existingUserByEmail.id },
            data: userUpdates,
          }),
        };
      });

      if (claimed) {
        await endUserAccess(updatedUser.id);
        logEmailClaim(updatedUser.id);
      }

      return signInThroughLink(updatedUser);
    }
  }

  if (profile.email && !profile.isEmailVerified) {
    const emailOwner = await prisma.user.findUnique({
      where: { email: profile.email },
      select: { id: true },
    });
    if (emailOwner) {
      throw new ConflictError(
        'An account with this email already exists. Sign in with an email code, Google or Apple instead.',
      );
    }
  }

  let referrerId: string | null = null;
  if (options.referralCode) {
    const code = options.referralCode.trim().toUpperCase();
    const referrer = await prisma.user.findUnique({
      where: { referralCode: code },
    });
    if (!referrer || referrer.isDeleted) {
      throw new BadRequestError('Invalid referral code provided');
    }
    referrerId = referrer.id;
  }

  const ownReferralCode = await generateUniqueReferralCode();
  const firstName = profile.firstName || 'User';
  const lastName = profile.lastName || '';

  let newUser;
  try {
    newUser = await prisma.$transaction(async (tx) => {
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

      await tx.customerProfile.create({
        data: { userId: user.id },
      });

      await tx.wallet.create({
        data: {
          userId: user.id,
          balance: 0,
          currency: 'USD',
        },
      });

      return user;
    });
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
    debugRes = await fetch(debugUrl, {
      signal: AbortSignal.timeout(EXTERNAL_API_TIMEOUT_MS),
    });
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
    meRes = await fetch(meUrl, {
      signal: AbortSignal.timeout(EXTERNAL_API_TIMEOUT_MS),
    });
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

    const { payload } = await jwtVerify(input.idToken, APPLE_JWKS, {
      issuer: 'https://appleid.apple.com',
      audience: audiences.length === 1 ? audiences[0] : audiences,
    });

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
  /** Set when the token came from a portal cookie: the token must belong to that portal's roles. */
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

  // The same policy as signing in, so a refresh cannot outlive a suspension or work for an
  // account that was never allowed a session.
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

  // A token from the customer portal's cookie is never turned into an admin or driver session.
  if (expectedPortal && portalForRole(session.user.role) !== expectedPortal) {
    throw new UnauthorizedError('Invalid refresh token');
  }

  if (session.user.role === 'CUSTOMER') {
    await ensureCustomerRecords(session.userId);
  }

  const durationDays = session.rememberMe ? REMEMBER_ME_SESSION_DAYS : DEFAULT_SESSION_DAYS;
  const newExpiresAt = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);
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

    // Decided again under the lock: a suspension, role change or deletion that committed since the
    // check above must stop this rotation, and rolls it back.
    const standing = await tx.user.findUnique({
      where: { id: session.userId },
      select: { role: true, status: true, isDeleted: true },
    });
    assertAccountMaySignIn(standing);
    if (standing?.role !== session.user.role) {
      throw new UnauthorizedError('Your access has changed. Please sign in again.');
    }
    // A Fleet Manager whose membership ended cannot keep a session alive by refreshing it.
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

const revokeAllUserSessions = async (userId: string): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    await revokeSessionRows(tx, userId);
  });

  await endUserAccess(userId);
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
  fcmToken?: string;
  clearFcmToken?: boolean;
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

  if (options.clearFcmToken !== false) {
    for (const ownerId of ownerIds) {
      try {
        await prisma.user.updateMany({
          where: { id: ownerId, ...(options.fcmToken && { fcmToken: options.fcmToken }) },
          data: { fcmToken: null },
        });
      } catch (err) {
        console.error(`[AUTH] Failed to clear fcmToken on logout for ${ownerId}:`, err);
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

/** The signed-in user's live sessions. Tokens and token hashes are never part of the answer. */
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

/**
 * Revokes one of the user's own sessions. Ownership is part of the query itself, so a session id
 * that belongs to someone else matches nothing and is indistinguishable from one that does not exist.
 */
const revokeOwnSession = async (
  userId: string,
  sessionId: string,
): Promise<{ message: string }> => {
  const revoked = await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    return tx.session.updateMany({
      where: { id: sessionId, userId, isRevoked: false, expiresAt: { gt: new Date() } },
      data: { isRevoked: true, revokedReason: 'REVOKED' },
    });
  });

  if (revoked.count === 0) {
    throw new NotFoundError('Session');
  }

  // The database row is what the access-token check consults on every request, so a failure to
  // write this Redis marker only costs speed: the revocation is already enforced.
  try {
    await revokeSessionAccessTokens(sessionId);
  } catch (err) {
    console.error(`[AUTH] Failed to write revoked:session marker for ${sessionId}:`, err);
  }
  disconnectSessionSockets(sessionId);

  return { message: 'Session revoked' };
};

/** Signs the user out of every device: all sessions, all access tokens, all refresh tokens. */
const logoutAllSessions = async (userId: string): Promise<{ message: string }> => {
  await revokeAllUserSessions(userId);

  try {
    await prisma.user.updateMany({ where: { id: userId }, data: { fcmToken: null } });
  } catch (err) {
    console.error(`[AUTH] Failed to clear fcmToken on logout-all for ${userId}:`, err);
  }

  return { message: 'Signed out of all devices' };
};

const createAdmin = async (
  input: CreateAdminInput,
  creator: { id: string; role: string },
): Promise<{ user: SanitizedUser; message: string }> => {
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

  const referralCode = await generateUniqueReferralCode();

  const createdAdmin = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        role: input.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
        status: 'PENDING_VERIFICATION',
        isEmailVerified: false,
        referralCode,
        referrerId: creator.id,
      },
    });

    await tx.adminProfile.create({
      data: {
        userId: user.id,
        // SUPER_ADMIN is a role, so it carries no access label.
        accessLabel: input.role === 'SUPER_ADMIN' ? null : 'SUPPORT',
      },
    });

    return user;
  });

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

/**
 * Re-sends an administrator invitation. The route is public, so the answer is identical for an
 * unknown address, a non-admin account, an admin who is already active and an admin who is still
 * waiting for the invitation: same status, same body, no error for any of them. Only the last one
 * gets an e-mail. Every address is counted against the same cooldown and hourly quota (a separate
 * namespace from sign-in codes), so repeated requests cannot flood an inbox and the limits
 * themselves reveal nothing. A failed delivery is logged, not reported, for the same reason.
 */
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

  // In the background, so the response time does not depend on delivery.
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
      // Outside production the mail service only logs, so the link stays usable for local work.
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
  // Read and removed in one step: an invitation link works once, even if used twice at once.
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

  // An invitation can only activate an account that is still waiting for it. It must never lift
  // a suspension or deactivation that was applied after the invitation was sent.
  if (user.status !== 'PENDING_VERIFICATION' || !isAdminRole(user.role)) {
    throw new BadRequestError('Invalid or expired invitation link');
  }

  const passwordHash = await bcrypt.hash(input.password, config.bcrypt.saltRounds);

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
  });

  await revokeAllUserSessions(user.id);

  return { message: 'Password set successfully. You can now log in.' };
};

export const AuthService = {
  hashSha256,
  sanitizeUser,
  generateUniqueReferralCode,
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
  lockUserSessions,
  logoutUser,
  createAdmin,
  resendAdminInvite,
  setAdminPassword,
};
