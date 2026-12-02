import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { Prisma, type SessionRevocationReason } from '@prisma/client';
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
  // SignInFlowType,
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
  createCustomerOtp,
  logDevOtp,
  dispatchOtp,
  PASSWORD_RESET_STORE,
} = OtpService;

const SIGNUP_SESSION_NOT_FOUND = 'Signup session expired or not found. Please restart signup.';

/** The message is passed whole: as a resource name, NotFoundError would append "not found". */
const otpSessionNotFound = (message: string): NotFoundError =>
  new NotFoundError('Verification session', { message });

export const googleAuthClient = new OAuth2Client();
const APPLE_JWKS = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

/** Every signed-in customer needs these rows. ON CONFLICT DO NOTHING keeps parallel logins safe. */
const ensureCustomerRecords = async (userId: string): Promise<void> => {
  await prisma.$transaction([
    prisma.customerProfile.createMany({ data: [{ userId }], skipDuplicates: true }),
    prisma.wallet.createMany({
      data: [{ userId, balance: 0, currency: 'USD' }],
      skipDuplicates: true,
    }),
  ]);
};

/**
 * Serialises session changes per user. Without it, a rotation running at the same moment as a global
 * revocation could insert a new session that the revocation never sees.
 */
const lockUserSessions = async (tx: TransactionClient, userId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
};

/**
 * Includes sessions that were already rotated: once everything is revoked, replaying an old token
 * must not sign the user out again.
 */
const revokeSessionRows = async (tx: TransactionClient, userId: string): Promise<void> => {
  await tx.session.updateMany({
    where: { userId, OR: [{ isRevoked: false }, { revokedReason: 'ROTATED' }] },
    data: { isRevoked: true, revokedReason: 'REVOKED' },
  });
};

/** The parts of a global revocation that live outside the database. Call after it has committed. */
const endUserAccess = async (userId: string): Promise<void> => {
  try {
    await revokeUserAccessTokens(userId);
  } catch (err) {
    console.error(`[AUTH] Failed to write revoked:user marker for ${userId}:`, err);
  }

  disconnectUserSockets(userId);
};

/**
 * The first proof of who owns an account's email. Whoever set the account up before never proved it
 * (for example a social login with an unverified email), so every way they had back in is removed:
 * linked sign-in methods, sessions, push token and phone number. Returns false, changing nothing, if
 * the email was already verified. The caller must call `endUserAccess` after the commit.
 */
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
  /** Re-checks, under the session lock, that the sign-in method used is still allowed. */
  assertStillAllowed?: (tx: TransactionClient) => Promise<void>,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  // The single place every login goes through, so no customer path can skip it.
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
    if (assertStillAllowed) {
      await lockUserSessions(tx, user.id);
      await assertStillAllowed(tx);
    }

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
    console.error('[AuthService] Failed to send welcome email:', err);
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
  // Normalized before it becomes part of any lookup or Redis key.
  const contactNumber = input.contactNumber
    ? (normalizePortuguesePhone(input.contactNumber) ?? input.contactNumber.trim())
    : undefined;
  const channel: 'EMAIL' | 'PHONE' = email ? 'EMAIL' : 'PHONE';
  const identifier = (email ?? contactNumber)!;

  // A phone number only identifies an account once ownership of it has been proven.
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

  // After every check on the input, so that a mistyped referral code starts no cooldown.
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

export const resendCustomerAuthOtp = async (
  input: ResendOtpInput,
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

  const session = JSON.parse(rawData) as CustomerAuthRedisSession;
  assertOtpFlow(session, 'CUSTOMER');

  if (
    (input.email !== undefined && input.email !== session.payload.email) ||
    (input.contactNumber !== undefined &&
      input.contactNumber !== session.payload.contactNumber)
  ) {
    throw new BadRequestError('The provided contact does not match this verification session');
  }

  const now = Date.now();
  const elapsed = now - session.lastSentAt;

  if (elapsed < OTP_RESEND_COOLDOWN_MS) {
    const remainingSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
    throw new RateLimitError(`Please wait ${remainingSeconds} seconds before requesting a new OTP`);
  }

  if (session.resendCount >= MAX_OTP_RESENDS) {
    throw new RateLimitError(
      'Maximum OTP resend limit reached for this session. Please request a new code.',
    );
  }

  const identifier = session.payload.email ?? session.payload.contactNumber;
  if (!identifier) {
    throw new BadRequestError('Verification session is missing a contact');
  }
  await enforceOtpHourlyLimit(identifier);

  const { rawOtp, isDevOtp } = createCustomerOtp(identifier);
  session.otp = {
    codeHash: hashSha256(rawOtp),
    channel: session.otp.channel,
    expiresAt: now + config.otp.expiresInSeconds * 1000,
  };
  session.resendCount += 1;
  session.lastSentAt = now;

  const ttl = await redis.ttl(redisKey);
  const stored = await redis.set(
    redisKey,
    JSON.stringify(session),
    'EX',
    ttl > 0 ? ttl : config.otp.signupSessionTtlSeconds,
    'XX',
  );
  if (!stored) {
    throw otpSessionNotFound(SIGNUP_SESSION_NOT_FOUND);
  }

  if (isDevOtp) {
    logDevOtp(identifier);
  } else {
    await dispatchOtp(
      session.otp.channel,
      rawOtp,
      session.payload.email ?? null,
      session.payload.contactNumber ?? null,
    );
  }

  return {
    authSessionId: input.authSessionId,
    channel: session.otp.channel,
    maskedTarget: maskTarget(
      session.otp.channel,
      session.payload.email,
      session.payload.contactNumber,
    ),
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

  // Contact match check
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

  // FLOW 1: EXISTING USER -> LOGIN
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

    // Re-checked at verification time: the account must still own the contact the code went to.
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

    // Only what this code proved: spreading the earlier row would undo what a claim removed.
    const updatedUser = await prisma.user.update({
      where: { id: existingUser.id },
      data: session.otp.channel === 'EMAIL' ? { isEmailVerified: true } : { isPhoneVerified: true },
    });

    const authResult = await issueSessionAndTokens(updatedUser, false, clientInfo);
    return { ...authResult, isNewUser: false };
  }

  // FLOW 2: NEW USER -> REGISTER + LOGIN
  const ownReferralCode = await generateUniqueReferralCode();

  let createdUser;
  let releasedPhoneFromUserId: string | undefined;
  try {
    createdUser = await prisma.$transaction(async (tx) => {
      // The code just proved who holds this number, so drop any unverified claim to it. The other
      // account is otherwise left untouched. A verified holder still causes the unique conflict.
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
  role: 'DRIVER' | 'FLEET_MANAGER' | 'TVDE_OPERATOR' = 'DRIVER',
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
    // flowType: role,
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

  await dispatchOtp(channel, rawOtp, email ?? null);

  return {
    authSessionId,
    channel,
    maskedTarget: maskTarget(channel, email),
    expiresIn: config.otp.expiresInSeconds,
  };
};

/** A client-supplied email / contactNumber (optional) must belong to the signup session. */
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
  // flowType: SignInFlowType,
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
  // assertOtpFlow(session, flowType);
  assertSessionContact(session, input);
  const targetChannel = session.otp.channel;

  const now = Date.now();
  const elapsed = now - session.lastSentAt;

  if (elapsed < OTP_RESEND_COOLDOWN_MS) {
    const remainingSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
    throw new RateLimitError(`Please wait ${remainingSeconds} seconds before requesting a new OTP`);
  }

  if (session.resendCount >= MAX_OTP_RESENDS) {
    throw new RateLimitError(
      'Maximum OTP resend limit reached for this session. Please restart registration.',
    );
  }

  const identifier = session.payload.email ?? session.payload.contactNumber;
  if (!identifier) {
    throw new BadRequestError('Signup session is missing a contact');
  }
  await enforceOtpHourlyLimit(identifier);

  // This service also serves driver and fleet signup; only customer sign-in gets the fixed code.
  const { rawOtp, isDevOtp } = {
    rawOtp: crypto.randomInt(100000, 1000000).toString(),
    isDevOtp: false,
  };
  const codeHash = hashSha256(rawOtp);

  session.otp = {
    codeHash,
    channel: targetChannel,
    expiresAt: now + config.otp.expiresInSeconds * 1000,
  };
  session.resendCount += 1;
  session.lastSentAt = now;

  // XX: never bring back a session that was used or locked while this request was running.
  // The failed-attempt counter is deliberately kept, so resending does not grant new guesses.
  const ttl = await redis.ttl(redisKey);
  const stored = await redis.set(
    redisKey,
    JSON.stringify(session),
    'EX',
    ttl > 0 ? ttl : config.otp.signupSessionTtlSeconds,
    'XX',
  );
  if (!stored) {
    throw otpSessionNotFound(SIGNUP_SESSION_NOT_FOUND);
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
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const attempts = await reserveOtpAttempt(input.authSessionId);

  const rawData = await redis.get(otpSessionKey(input.authSessionId));

  if (!rawData) {
    throw otpSessionNotFound(SIGNUP_SESSION_NOT_FOUND);
  }

  const session = JSON.parse(rawData) as SignupRedisSession;
  // assertOtpFlow(session, flowType);
  assertSessionContact(session, input);

  if (Date.now() > session.otp.expiresAt) {
    throw new BadRequestError('Verification code has expired. Please request a new one.');
  }

  if (!isOtpMatch(input.otp, session.otp.codeHash)) {
    return rejectWrongOtp(input.authSessionId, attempts);
  }

  await consumeOtpSession(input.authSessionId, rawData);

  const role = session.payload.role;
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
      } else if (role === 'TVDE_OPERATOR') {
        await tx.tvdeOperator.create({
          data: { userId: user.id },
        });
      } else {
        await tx.fleetManagerProfile.create({
          data: {
            userId: user.id,
            verificationStatus: 'PENDING_VERIFICATION',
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

const login = async (
  input: LoginInput,
  clientInfo: ClientInfo,
  allowedRoles?: ('DRIVER' | 'ADMIN' | 'FLEET_MANAGER' | 'TVDE_OPERATOR')[],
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

  if (user.status === 'SUSPENDED') {
    throw new ForbiddenError('Your account has been suspended. Please contact customer support.');
  }
  if (user.status === 'DEACTIVATED') {
    throw new ForbiddenError('Your account has been deactivated.');
  }

  return issueSessionAndTokens(user, Boolean(input.rememberMe), clientInfo);
};

const GENERIC_RESPONSE = {
  message: 'If an account exists with this email, an OTP has been sent. Please check your email.',
  expiresIn: OTP_TTL_SECONDS,
};

export const requestPasswordResetOtp = async (
  input: ResetPasswordPayload,
): Promise<{
  resetSessionId: string;
  channel: 'EMAIL';
  maskedTarget: string;
  expiresIn: number;
  maxAttempts?: number;
  message: string;
}> => {
  const normalizedEmail = input.email?.trim().toLowerCase();
  const channel = 'EMAIL';

  await enforceOtpRateLimit(normalizedEmail);

  const existingUser = await prisma.user.findFirst({
    where: { email: normalizedEmail },
    select: { id: true, status: true, role: true },
  });

  if (!existingUser || existingUser.role === 'CUSTOMER' || existingUser.status !== 'ACTIVE') {
    return {
      resetSessionId: crypto.randomUUID(),
      channel,
      maskedTarget: maskTarget(channel, normalizedEmail),
      ...GENERIC_RESPONSE,
    };
  }

  const otp = crypto.randomInt(100000, 999999).toString();
  const resetSessionId = crypto.randomUUID();
  const sessionKey = passwordResetSessionKey(resetSessionId);

  const sessionData: ResetOtpSession = {
    userId: existingUser.id,
    otpHash: crypto.createHash('sha256').update(otp).digest('hex'),
    channel,
    target: normalizedEmail,
  };

  await redis.set(sessionKey, JSON.stringify(sessionData), 'EX', OTP_TTL_SECONDS);

  try {
    await dispatchOtp(channel, otp, normalizedEmail);
  } catch (error) {
    await redis.del(sessionKey, `otp:cooldown:${normalizedEmail}`);
    throw error;
  }

  return {
    resetSessionId,
    channel,
    maskedTarget: maskTarget(channel, normalizedEmail),
    expiresIn: OTP_TTL_SECONDS,
    maxAttempts: MAX_OTP_ATTEMPTS,
    message: GENERIC_RESPONSE.message,
  };
};

const resetPassword = async (input: {
  resetSessionId: string;
  otp: string;
  password: string;
}): Promise<{ message: string }> => {
  const { resetSessionId } = input;
  // Before the code is looked at, so that parallel requests each use up a guess of their own.
  const attempts = await reserveOtpAttempt(resetSessionId, PASSWORD_RESET_STORE);

  const rawSession = await redis.get(passwordResetSessionKey(resetSessionId));

  if (!rawSession) {
    throw new BadRequestError('Invalid or expired password reset session');
  }

  const session = JSON.parse(rawSession) as ResetOtpSession;

  if (!isOtpMatch(input.otp, session.otpHash)) {
    return rejectWrongOtp(resetSessionId, attempts, PASSWORD_RESET_STORE);
  }

  // Used up before anything changes: of several correct submissions, only one sets a password.
  await consumeOtpSession(resetSessionId, rawSession, PASSWORD_RESET_STORE);

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user || user.isDeleted || user.email !== session.target) {
    throw new BadRequestError('Password reset account is no longer available');
  }

  const passwordHash = await bcrypt.hash(input.password, config.bcrypt.saltRounds);
  await prisma.account.upsert({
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

  await revokeAllUserSessions(user.id);

  return { message: 'Password reset successfully. You can now log in.' };
};

const handleSocialAuth = async (
  profile: SocialUserProfile,
  options: SocialAuthOptions,
  clientInfo: ClientInfo,
): Promise<{ user: SanitizedUser; tokens: AuthTokens }> => {
  const rememberMe = options.rememberMe ?? true;
  const link = { provider: profile.provider, providerAccountId: profile.providerAccountId };

  // The link may be removed (see claimUnverifiedEmail) while this sign-in is still in progress.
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

    if (user.status === 'SUSPENDED') {
      throw new ForbiddenError('Your account has been suspended. Please contact customer support.');
    }
    if (user.status === 'DEACTIVATED') {
      throw new ForbiddenError('Your account has been deactivated.');
    }

    // A link created while the email was unverified can itself be the first proof of ownership.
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
        // First, so that links made without proof are gone before the verified one is added.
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

  // An unverified email never gives access to the account that already uses it.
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

/**
 * Only a token that was already exchanged for a new one points to theft. A logged-out or revoked
 * token is simply refused, leaving the user's other devices signed in.
 */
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
): Promise<{ tokens: AuthTokens; rememberMe: boolean }> => {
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

  if (session.user.status !== 'ACTIVE' || session.user.isDeleted) {
    throw new ForbiddenError('User account is suspended or inactive');
  }

  try {
    jwt.verify(refreshToken, config.jwt.refreshSecret);
  } catch {
    throw new UnauthorizedError('Invalid refresh token signature');
  }

  // Also repairs customers whose long-lived session means they rarely sign in again.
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

    // Only the first of several callers using one token matches.
    const revoked = await tx.session.updateMany({
      where: { id: session.id, isRevoked: false },
      data: { isRevoked: true, revokedReason: 'ROTATED' },
    });

    if (revoked.count === 0) {
      // Something ended the session after it was read above; what did decides what happens next.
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
    // Outside the transaction on purpose: throwing inside it would roll the revocation back.
    return rejectRevokedSession(
      session.userId,
      rotation.reason,
      'Session revoked due to concurrent token reuse',
    );
  }

  return {
    rememberMe: session.rememberMe,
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

/** The login session a refresh token belongs to, or null if this server never issued the token. */
const findRefreshTokenSession = async (
  refreshToken: string,
): Promise<{ id: string; userId: string } | null> => {
  try {
    // An expired token may still be used to log out.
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
  /** From a verified access token, when the request carried one. */
  sessionId?: string;
  jti?: string;
  exp?: number;
  userId?: string;
  refreshToken?: string;
  /** This device's FCM token: clears only that token. */
  fcmToken?: string;
  /** Default true. false keeps the user's push token (e.g. "sign out of this browser only"). */
  clearFcmToken?: boolean;
}): Promise<{ message: string }> => {
  const tokenSession = options.refreshToken
    ? await findRefreshTokenSession(options.refreshToken)
    : null;

  // The two credentials can name different sessions: an access token from before the last refresh
  // belongs to the previous one. Both end, so neither can leave the other signed in.
  const sessionIds = [
    ...new Set([options.sessionId, tokenSession?.id].filter((id): id is string => Boolean(id))),
  ];
  const ownerIds = new Set(
    [options.userId, tokenSession?.userId].filter((id): id is string => Boolean(id)),
  );

  if (sessionIds.length > 0) {
    // Live sessions only: relabelling a ROTATED one would hide later reuse of its token.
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

const createAdmin = async (
  input: CreateAdminInput,
  creator: { id: string; role: string },
): Promise<{ user: SanitizedUser; message: string }> => {
  if (input.role === 'SUPER_ADMIN') {
    const creatorUser = await prisma.user.findUnique({
      where: { id: creator.id },
      include: { adminProfile: true },
    });

    const isSuperAdmin = creatorUser?.adminProfile?.accessLabel === 'SUPER_ADMIN';

    if (!isSuperAdmin) {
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
        role: 'ADMIN',
        status: 'PENDING_VERIFICATION',
        isEmailVerified: false,
        referralCode,
        referrerId: creator.id,
      },
    });

    await tx.adminProfile.create({
      data: {
        userId: user.id,
        accessLabel: input.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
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
          `Failed to deliver invitation email: ${emailResult.error || 'Unknown email service error'}`,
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
      `Failed to deliver invitation email: ${errMsg}`,
      500,
      'EMAIL_DELIVERY_FAILED',
    );
  }

  return {
    user: sanitizeUser(createdAdmin),
    message: 'Admin created. Invitation link sent to email.',
  };
};

const resendAdminInvite = async (input: { email: string }): Promise<{ message: string }> => {
  const normalizedEmail = input.email.trim().toLowerCase();

  const adminUser = await prisma.user.findFirst({
    where: {
      email: normalizedEmail,
      isDeleted: false,
    },
    include: {
      adminProfile: true,
      account: {
        where: {
          provider: 'CREDENTIALS',
          isDeleted: false,
        },
      },
    },
  });

  if (!adminUser || adminUser.role !== 'ADMIN') {
    throw new NotFoundError('Admin account', {
      message: 'Pending admin account not found for this email',
    });
  }

  const credentialsAccount = adminUser.account[0];
  const hasPassword = Boolean(credentialsAccount?.passwordHash);

  if (hasPassword || adminUser.status !== 'PENDING_VERIFICATION') {
    throw new BadRequestError('Password is already set or this admin account is already active');
  }

  const roleLabel = adminUser.adminProfile?.accessLabel === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN';

  // Optional: remove previous invite keys for this userId if you index/scan them,
  // or issue a fresh token in Redis with full TTL:
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSha256(rawToken);
  const redisKey = `admin:invite:${tokenHash}`;

  const payload = JSON.stringify({
    userId: adminUser.id,
    email: adminUser.email,
    role: roleLabel,
  });

  await redis.set(redisKey, payload, 'EX', INVITE_TOKEN_TTL_SECONDS);

  const adminUrl = config.frontend.adminUrl;
  const inviteUrl = `${adminUrl.replace(/\/+$/, '')}/set-password?token=${rawToken}`;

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
      console.error(
        `[adminAuth] Failed to resend invitation email | userId=${adminUser.id}: ${redactContacts(emailResult.error ?? 'unknown error')}`,
      );
      if (config.isProduction) {
        await redis.del(redisKey);
        throw new AppError(
          `Failed to deliver invitation email: ${emailResult.error || 'Unknown email service error'}`,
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
      `[adminAuth] Exception during admin invitation resend: ${redactContacts(errMsg)}`,
    );
    await redis.del(redisKey);
    throw new AppError(
      `Failed to deliver invitation email: ${errMsg}`,
      500,
      'EMAIL_DELIVERY_FAILED',
    );
  }

  return {
    message: 'Invitation link resent to email.',
  };
};

const setAdminPassword = async (input: SetAdminPasswordInput): Promise<{ message: string }> => {
  const tokenHash = hashSha256(input.token.trim());
  const redisKey = `admin:invite:${tokenHash}`;
  const rawData = await redis.get(redisKey);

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

  const passwordHash = await bcrypt.hash(input.password, config.bcrypt.saltRounds);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        status: 'ACTIVE',
        isEmailVerified: true,
      },
    });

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

  await redis.del(redisKey);
  await revokeAllUserSessions(user.id);

  return { message: 'Password set successfully. You can now log in.' };
};

export const AuthService = {
  hashSha256,
  sanitizeUser,
  generateUniqueReferralCode,
  verifyGoogleIdToken,
  requestCustomerAuthOtp,
  resendCustomerAuthOtp,
  verifyCustomerAuthOtp,
  initiateSignup,
  resendSignupOtp,
  verifySignupOtp,
  login,
  requestPasswordResetOtp,
  resetPassword,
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
