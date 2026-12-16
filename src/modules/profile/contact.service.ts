/**
 * Adding a missing email or phone to a signed-in customer, or a missing phone to a driver. Both are
 * sign-in identifiers, so each is saved only after a code sent to it comes back. A verified one
 * cannot be replaced here: otherwise anyone holding a session could move the account to contacts of
 * their own.
 */
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { redis } from '../../utils/redis';
import { sha256Hex } from '../../utils/hash';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from '../../utils/errors';
import { AuthService } from '../auth/auth.service';
import { OtpService } from '../auth/otp.service';
import { CONTACT_OTP_MESSAGES, VERIFIED_CONTACT_MESSAGE } from './profile.constant';
import type { RequestContactOtpInput, VerifyContactOtpInput } from './profile.validation';
import type { ContactOtpRedisSession, ContactType } from './profile.interface';

/** The signed-in request: who is asking, and through which login session. */
interface Requester {
  userId: string;
  sessionId?: string;
}

const CONTACTS = {
  EMAIL: { field: 'email', verifiedFlag: 'isEmailVerified', label: 'email address' },
  PHONE: { field: 'phone', verifiedFlag: 'isPhoneVerified', label: 'phone number' },
} as const;

const takenError = (type: ContactType): ConflictError =>
  new ConflictError(`This ${CONTACTS[type].label} is already in use by another account`);

const sessionNotFound = (): NotFoundError =>
  new NotFoundError('Verification session', {
    message: 'Verification session expired or not found. Please request a new code.',
  });

/**
 * Returns the id of an account holding the contact without ever having proven it, whose claim may
 * be removed. Throws if the contact cannot be taken. Soft-deleted accounts still occupy the unique
 * column, so they block it too.
 */
const findReleasableHolder = async (
  db: TransactionClient | typeof prisma,
  type: ContactType,
  value: string,
  userId: string,
): Promise<string | null> => {
  const where: Prisma.UserWhereInput = {
    [CONTACTS[type].field]: value,
    id: { not: userId },
  };
  const select = { id: true, role: true, isEmailVerified: true, isPhoneVerified: true } as const;
  // The soft-delete extension hides deleted rows unless they are asked for by name.
  const live = await db.user.findFirst({ where: { ...where, isDeleted: false }, select });

  if (!live) {
    const deleted = await db.user.findFirst({
      where: { ...where, isDeleted: true },
      select: { id: true },
    });
    if (deleted) throw takenError(type);
    return null;
  }

  // Staff and drivers sign in with their email, so an unverified one is still theirs to keep.
  const isEssential = type === 'EMAIL' && live.role !== 'CUSTOMER';
  if (live[CONTACTS[type].verifiedFlag] || isEssential) throw takenError(type);

  return live.id;
};

/** A customer may add a contact only while that kind of contact is unverified. */
const assertContactCanBeAdded = (
  user: { isEmailVerified: boolean; isPhoneVerified: boolean },
  type: ContactType,
): void => {
  if (user[CONTACTS[type].verifiedFlag]) {
    throw new ConflictError(VERIFIED_CONTACT_MESSAGE);
  }
};

const requestContactOtp = async (
  { userId }: Requester,
  input: RequestContactOtpInput,
): Promise<{
  authSessionId: string;
  channel: ContactType;
  maskedTarget: string;
  expiresIn: number;
}> => {
  const type = input.type;
  const value = input.type === 'EMAIL' ? input.email : input.phone;

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { isEmailVerified: true, isPhoneVerified: true, preferredLanguage: true },
  });
  // Before anything else: nothing is looked up, counted or sent for a refused replacement.
  assertContactCanBeAdded(user, type);
  await findReleasableHolder(prisma, type, value, userId);

  // Per account as well as per contact: otherwise one account could message any number of targets.
  await OtpService.enforceOtpRateLimit(value, `contact-user:${userId}`);

  const { rawOtp, isDevOtp } = OtpService.createCustomerOtp(value);
  const authSessionId = crypto.randomUUID();
  const session: ContactOtpRedisSession = {
    flowType: 'CONTACT_VERIFY',
    userId,
    type,
    value,
    otp: {
      codeHash: sha256Hex(rawOtp),
      expiresAt: Date.now() + config.otp.expiresInSeconds * 1000,
    },
  };

  const redisKey = OtpService.otpSessionKey(authSessionId);
  await redis.set(redisKey, JSON.stringify(session), 'EX', config.otp.signupSessionTtlSeconds);

  const email = type === 'EMAIL' ? value : null;
  const phone = type === 'PHONE' ? value : null;
  if (isDevOtp) {
    OtpService.logDevOtp(value);
  } else {
    try {
      const message = CONTACT_OTP_MESSAGES[user.preferredLanguage ?? 'EN'];
      await OtpService.dispatchOtp(type, rawOtp, email, phone, message);
    } catch (error) {
      await redis.del(redisKey, `otp:cooldown:${value}`);
      throw error;
    }
  }

  return {
    authSessionId,
    channel: type,
    maskedTarget: OtpService.maskTarget(type, email, phone),
    expiresIn: config.otp.expiresInSeconds,
  };
};

/** Reads a contact session, and only for the account that created it. */
const readOwnSession = async (
  authSessionId: string,
  userId: string,
): Promise<{ raw: string; session: ContactOtpRedisSession }> => {
  const raw = await redis.get(OtpService.otpSessionKey(authSessionId));
  if (!raw) throw sessionNotFound();

  const session = JSON.parse(raw) as ContactOtpRedisSession;
  OtpService.assertOtpFlow(session, 'CONTACT_VERIFY');
  // Same answer as a missing session, so it reveals nothing about someone else's.
  if (session.userId !== userId) throw sessionNotFound();

  return { raw, session };
};

const saveVerifiedContact = async (
  { userId, sessionId }: Requester,
  type: ContactType,
  value: string,
): Promise<string | null> =>
  prisma.$transaction(async (tx) => {
    // The lock that global revocation takes. If the login session was revoked after this request
    // was authenticated (for example because the email's real owner claimed the account), nothing
    // may be changed through it.
    await AuthService.lockUserSessions(tx, userId);
    const login = await tx.session.findFirst({
      where: { id: sessionId ?? '', userId },
      select: { revokedReason: true },
    });
    if (!login || (login.revokedReason && login.revokedReason !== 'ROTATED')) {
      throw new UnauthorizedError('Session has been revoked. Please sign in again.');
    }

    // Checked again under the lock, which is a lock on this user's row: since the code was
    // requested, another code or an SMS or email sign-in may have verified this kind of contact.
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { isEmailVerified: true, isPhoneVerified: true },
    });
    assertContactCanBeAdded(user, type);

    const { field, verifiedFlag } = CONTACTS[type];
    const holderId = await findReleasableHolder(tx, type, value, userId);
    if (holderId) {
      const released = await tx.user.updateMany({
        where: { id: holderId, [field]: value, [verifiedFlag]: false },
        data: { [field]: null },
      });
      // The holder verified or dropped it in the meantime.
      if (released.count === 0) throw takenError(type);
    }

    await tx.user.update({
      where: { id: userId },
      data: { [field]: value, [verifiedFlag]: true },
    });
    // Keeps the sign-up record in step with the account.
    await tx.account.updateMany({
      where: { userId, provider: 'CREDENTIALS' },
      data: { [field]: value },
    });

    return holderId;
  });

const verifyContactOtp = async (
  requester: Requester,
  input: VerifyContactOtpInput,
): Promise<void> => {
  // Checked first so that nobody else can use up the owner's guesses. No code is compared here.
  await readOwnSession(input.authSessionId, requester.userId);

  const attempts = await OtpService.reserveOtpAttempt(input.authSessionId);
  const { raw, session } = await readOwnSession(input.authSessionId, requester.userId);

  if (Date.now() > session.otp.expiresAt) {
    await redis.del(OtpService.otpSessionKey(input.authSessionId));
    throw new BadRequestError('Verification code has expired. Please request a new one.');
  }

  if (!OtpService.isOtpMatch(input.otp, session.otp.codeHash)) {
    return OtpService.rejectWrongOtp(input.authSessionId, attempts);
  }

  await OtpService.consumeOtpSession(input.authSessionId, raw);

  let releasedFrom: string | null;
  try {
    releasedFrom = await saveVerifiedContact(requester, session.type, session.value);
  } catch (err) {
    // Two accounts verifying one contact at once: the unique index lets only one through.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw takenError(session.type);
    }
    throw err;
  }

  if (releasedFrom) {
    console.warn(
      `[PROFILE] Removed an unverified ${CONTACTS[session.type].label} from user ${releasedFrom}: user ${requester.userId} proved ownership.`,
    );
  }
};

export const ContactService = {
  requestContactOtp,
  verifyContactOtp,
};
