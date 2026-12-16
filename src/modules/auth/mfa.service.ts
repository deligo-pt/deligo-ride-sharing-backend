import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import redisClient from '../../utils/redis-client';
import { decryptValue, encryptValue } from '../../utils/data-protection';
import { sha256Hex } from '../../utils/hash';
import { base32Encode, generateTotpSecret, matchTotp, otpauthUrl } from '../../utils/totp';
import { AppError, ConflictError, RateLimitError, UnauthorizedError } from '../../utils/errors';

/**
 * The second factor (Authentication spec 4.8). This module owns the stored credential, the recovery
 * codes, the short-lived tokens of a half-finished sign-in and the check of a code. It never creates
 * a session: `AuthService` does that once a factor is proven.
 */

export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
export const MFA_ENROLLMENT_TTL_SECONDS = 10 * 60;
export const MFA_MAX_ATTEMPTS = 5;
const MFA_ATTEMPT_WINDOW_SECONDS = 15 * 60;
const RECOVERY_CODE_COUNT = 10;

export type MfaTokenPurpose = 'challenge' | 'enrollment';

/** What a password proved, waiting for the second factor. */
export interface PendingSignIn {
  userId: string;
  /** Fingerprint of the password hash that was verified: a password change voids the sign-in. */
  passwordStamp: string;
}

export type LoginMfaStep =
  | { mfaRequired: true; mfaChallengeToken: string; methods: ['TOTP'] }
  | { mfaRequired: true; mfaEnrollmentToken: string; enrollmentRequired: true };

export type MfaProof = { code: string } | { recoveryCode: string };

export const passwordStamp = (passwordHash: string): string => sha256Hex(passwordHash);

const tokenKey = (purpose: MfaTokenPurpose, token: string): string =>
  `auth:mfa-${purpose}:${sha256Hex(token)}`;
const attemptsKey = (userId: string): string => `auth:mfa-attempts:${userId}`;

const invalidToken = (): UnauthorizedError =>
  new UnauthorizedError('This verification has expired. Please sign in again.');

const invalidCode = (): AppError =>
  new AppError('The verification code is not valid.', 401, 'AUTH_MFA_INVALID');

const issueToken = async (
  purpose: MfaTokenPurpose,
  pending: PendingSignIn,
  ttlSeconds: number,
): Promise<string> => {
  const token = crypto.randomBytes(32).toString('base64url');
  await redisClient.set(tokenKey(purpose, token), JSON.stringify(pending), 'EX', ttlSeconds);
  return token;
};

const readToken = async (purpose: MfaTokenPurpose, token: string): Promise<PendingSignIn> => {
  const raw = await redisClient.get(tokenKey(purpose, token));
  if (!raw) throw invalidToken();
  return JSON.parse(raw) as PendingSignIn;
};

/** Single use: of two requests that both proved the factor, only one gets the session. */
const consumeToken = async (purpose: MfaTokenPurpose, token: string): Promise<void> => {
  if ((await redisClient.del(tokenKey(purpose, token))) !== 1) throw invalidToken();
};

const activeCredential = (db: TransactionClient | typeof prisma, userId: string) =>
  db.mfaCredential.findFirst({ where: { userId, status: 'ACTIVE', method: 'TOTP' } });

/** The answer to a correct administrator password: which step comes next. */
const beginLogin = async (pending: PendingSignIn): Promise<LoginMfaStep> => {
  if (await activeCredential(prisma, pending.userId)) {
    return {
      mfaRequired: true,
      mfaChallengeToken: await issueToken('challenge', pending, MFA_CHALLENGE_TTL_SECONDS),
      methods: ['TOTP'],
    };
  }
  return {
    mfaRequired: true,
    mfaEnrollmentToken: await issueToken('enrollment', pending, MFA_ENROLLMENT_TTL_SECONDS),
    enrollmentRequired: true,
  };
};

/**
 * Counts the attempt before the code is checked, so parallel guesses cannot share one allowance.
 * The count is per account, across every token. A Redis failure propagates (fail closed).
 */
const reserveAttempt = async (userId: string): Promise<void> => {
  const key = attemptsKey(userId);
  const results = await redisClient
    .multi()
    .set(key, 0, 'EX', MFA_ATTEMPT_WINDOW_SECONDS, 'NX')
    .incr(key)
    .exec();
  const count = Number(results?.[1]?.[1]);
  if (!Number.isFinite(count)) throw new Error('MFA attempt counter is unavailable');
  if (count > MFA_MAX_ATTEMPTS) {
    throw new RateLimitError('Too many verification attempts. Please try again later.');
  }
};

const clearAttempts = async (userId: string): Promise<void> => {
  await redisClient.del(attemptsKey(userId));
};

const normalizeRecoveryCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase();

const hashRecoveryCode = (code: string): string => sha256Hex(normalizeRecoveryCode(code));

/** 80 bits each, shown once, in groups of four so they can be copied by hand. */
const newRecoveryCode = (): string =>
  base32Encode(crypto.randomBytes(10))
    .match(/.{1,4}/g)!
    .join('-');

/** Proves a factor the account already has. Each TOTP time step and each recovery code works once. */
const proveFactor = async (userId: string, proof: MfaProof): Promise<void> => {
  await reserveAttempt(userId);

  if ('recoveryCode' in proof) {
    const used = await prisma.mfaRecoveryCode.updateMany({
      where: { userId, codeHash: hashRecoveryCode(proof.recoveryCode), usedAt: null },
      data: { usedAt: new Date() },
    });
    if (used.count !== 1) throw invalidCode();
  } else {
    const credential = await activeCredential(prisma, userId);
    if (!credential) throw invalidCode();
    const step = matchTotp(
      decryptValue(credential.secretEncrypted),
      proof.code,
      credential.lastUsedStep,
    );
    if (step === null) throw invalidCode();
    const claimed = await prisma.mfaCredential.updateMany({
      where: {
        id: credential.id,
        status: 'ACTIVE',
        OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }],
      },
      data: { lastUsedStep: step, lastUsedAt: new Date() },
    });
    if (claimed.count !== 1) throw invalidCode();
  }

  await clearAttempts(userId);
};

/** Starts (or restarts) enrolment. The factor in use, if any, keeps working until the new one does. */
const startEnrollment = async (
  userId: string,
  accountName: string,
): Promise<{ method: 'TOTP'; secret: string; otpauthUrl: string }> => {
  const secret = generateTotpSecret();
  try {
    await prisma.$transaction([
      prisma.mfaCredential.deleteMany({ where: { userId, status: 'PENDING' } }),
      prisma.mfaCredential.create({
        data: { userId, method: 'TOTP', secretEncrypted: encryptValue(secret) },
      }),
    ]);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictError('Another enrolment was started. Please try again.');
    }
    throw error;
  }
  return { method: 'TOTP', secret, otpauthUrl: otpauthUrl(secret, accountName) };
};

/** The pending factor and the step of the code that proves it. Throws when there is none. */
const checkEnrollmentCode = async (
  userId: string,
  code: string,
): Promise<{ credentialId: string; step: number }> => {
  await reserveAttempt(userId);
  const pending = await prisma.mfaCredential.findFirst({ where: { userId, status: 'PENDING' } });
  if (!pending) {
    throw new AppError('Start the authenticator setup first.', 409, 'AUTH_MFA_SETUP_NOT_STARTED');
  }
  const step = matchTotp(decryptValue(pending.secretEncrypted), code, null);
  if (step === null) throw invalidCode();
  await clearAttempts(userId);
  return { credentialId: pending.id, step };
};

/**
 * Makes the proven factor the account's factor and replaces the recovery codes. The codes are
 * returned once and only their hashes are stored.
 */
const activate = async (
  tx: TransactionClient,
  userId: string,
  proven: { credentialId: string; step: number },
): Promise<{ recoveryCodes: string[]; replaced: boolean }> => {
  const revoked = await tx.mfaCredential.updateMany({
    where: { userId, status: 'ACTIVE' },
    data: { status: 'REVOKED', revokedAt: new Date() },
  });
  const activated = await tx.mfaCredential.updateMany({
    where: { id: proven.credentialId, userId, status: 'PENDING' },
    data: {
      status: 'ACTIVE',
      verifiedAt: new Date(),
      lastUsedAt: new Date(),
      lastUsedStep: proven.step,
    },
  });
  if (activated.count !== 1) {
    throw new ConflictError('This enrolment was already completed or restarted.');
  }

  const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
  await tx.mfaRecoveryCode.createMany({
    data: recoveryCodes.map((code) => ({ userId, codeHash: hashRecoveryCode(code) })),
  });

  return { recoveryCodes, replaced: revoked.count > 0 };
};

export const MfaService = {
  beginLogin,
  readToken,
  consumeToken,
  proveFactor,
  startEnrollment,
  checkEnrollmentCode,
  activate,
};
