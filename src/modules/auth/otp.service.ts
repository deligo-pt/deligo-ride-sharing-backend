/**
 * One-time-code primitives shared by sign-in, signup, password reset and contact verification:
 * the Redis session store, the guess limit, single use, send limits and delivery.
 */
import crypto from 'crypto';
import { config } from '../../config';
import { redis } from '../../utils/redis';
import { sendEmail } from '../../utils/email.service';
import { sendBulkGateSms } from '../../utils/bulkgate';
import { isDevTestRecipient } from '../../utils/devTestRecipient';
import { sha256Hex } from '../../utils/hash';
import {
  AppError,
  BadRequestError,
  InvalidOtpError,
  OtpAttemptsExhaustedError,
  RateLimitError,
} from '../../utils/errors';
import type { OtpFlowType, OtpMessage, OtpSessionStore } from './auth.interface';
import {
  DEFAULT_LANGUAGE,
  DEV_TEST_OTP,
  MAX_OTP_ATTEMPTS,
  OTP_TTL_SECONDS,
  passwordResetSessionKey,
} from './auth.constant';

const otpSessionKey = (authSessionId: string): string => `auth:session:${authSessionId}`;
const otpAttemptsKey = (authSessionId: string): string => `auth:otp:attempts:${authSessionId}`;

/** Sign-in, signup and contact verification sessions. */
const SIGN_IN_STORE: OtpSessionStore = {
  sessionKey: otpSessionKey,
  attemptsKey: otpAttemptsKey,
  attemptsTtlSeconds: config.otp.signupSessionTtlSeconds,
  lockedMessage: 'Too many invalid attempts. Session terminated for security.',
};

/** Kept under their own keys, so no sign-in route can read or use a reset session. */
const PASSWORD_RESET_STORE: OtpSessionStore = {
  sessionKey: passwordResetSessionKey,
  attemptsKey: (resetSessionId) => `pwd_reset:attempts:${resetSessionId}`,
  attemptsTtlSeconds: OTP_TTL_SECONDS,
  lockedMessage: 'Too many invalid attempts. Password reset session terminated.',
};

// The TTL is applied whenever it is missing, so a counter can never become permanent.
const RESERVE_OTP_ATTEMPT_LUA = `
local count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
`;

// Deletes the session only if it is still exactly what was verified.
const CONSUME_OTP_SESSION_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/**
 * Claims one of the session's guesses BEFORE the code is looked at, so parallel requests cannot all
 * be checked against the same unused counter. Nothing resets the counter; it expires by itself.
 */
const reserveOtpAttempt = async (
  sessionId: string,
  store: OtpSessionStore = SIGN_IN_STORE,
): Promise<number> => {
  const attempts = Number(
    await redis.eval(
      RESERVE_OTP_ATTEMPT_LUA,
      1,
      store.attemptsKey(sessionId),
      String(store.attemptsTtlSeconds),
    ),
  );

  if (attempts > MAX_OTP_ATTEMPTS) {
    await redis.del(store.sessionKey(sessionId));
    throw new OtpAttemptsExhaustedError(store.lockedMessage);
  }

  return attempts;
};

const isOtpMatch = (otp: string, expectedHash: string): boolean => {
  const inputHash = sha256Hex(otp);

  return (
    inputHash.length === expectedHash.length &&
    crypto.timingSafeEqual(Buffer.from(inputHash), Buffer.from(expectedHash))
  );
};

const rejectWrongOtp = async (
  sessionId: string,
  attempts: number,
  store: OtpSessionStore = SIGN_IN_STORE,
): Promise<never> => {
  if (attempts >= MAX_OTP_ATTEMPTS) {
    await redis.del(store.sessionKey(sessionId));
    throw new OtpAttemptsExhaustedError(store.lockedMessage);
  }

  throw new InvalidOtpError(MAX_OTP_ATTEMPTS - attempts);
};

/** Single use: of any number of parallel correct submissions, at most one gets past this. */
const consumeOtpSession = async (
  sessionId: string,
  verifiedData: string,
  store: OtpSessionStore = SIGN_IN_STORE,
): Promise<void> => {
  const consumed = await redis.eval(
    CONSUME_OTP_SESSION_LUA,
    1,
    store.sessionKey(sessionId),
    verifiedData,
  );

  if (consumed !== 1) {
    throw new BadRequestError('Verification session already used.');
  }
};

/** Fails closed: a session without a flow type is rejected too. */
const assertOtpFlow = (session: { flowType?: OtpFlowType }, expected: OtpFlowType): void => {
  if (session.flowType !== expected) {
    throw new BadRequestError(
      'This verification session cannot be used here. Request a new code from this sign-in or signup flow.',
      undefined,
      'OTP_FLOW_MISMATCH',
    );
  }
};

const maskTarget = (
  channel: 'EMAIL' | 'PHONE',
  email?: string | null,
  phone?: string | null,
): string => {
  if (channel === 'EMAIL' && email) {
    const [localPart, domain] = email.split('@');
    if (!domain) return email;
    if (localPart.length <= 2) return `${localPart[0]}***@${domain}`;
    return `${localPart[0]}***${localPart[localPart.length - 1]}@${domain}`;
  }
  if (channel === 'PHONE' && phone) {
    if (phone.length <= 4) return '***' + phone;
    return phone.slice(0, 3) + '***' + phone.slice(-2);
  }
  return '***';
};

const OTP_COOLDOWN_SECONDS = 60;
const OTP_MAX_PER_HOUR = 5;

const enforceOtpHourlyLimit = async (identifier: string): Promise<void> => {
  const hourlyKey = `otp:hourly:${identifier}`;
  const hourlyCount = await redis.incr(hourlyKey);
  if (hourlyCount === 1) {
    await redis.expire(hourlyKey, 3600);
  }
  if (hourlyCount > OTP_MAX_PER_HOUR) {
    throw new RateLimitError('Too many OTP requests. Please try again after an hour.');
  }
};

/**
 * The cooldown for a contact, then the hourly limits: the requesting account's if given, and the
 * contact's. A request refused by the cooldown counts toward neither. The cooldown is claimed in one
 * step, so of several simultaneous requests only one gets past it.
 */
const enforceOtpRateLimit = async (
  identifier: string,
  accountIdentifier?: string,
): Promise<void> => {
  const cooldownKey = `otp:cooldown:${identifier}`;

  if (!(await redis.set(cooldownKey, '1', 'EX', OTP_COOLDOWN_SECONDS, 'NX'))) {
    throw new RateLimitError('Please wait before requesting another verification code.');
  }

  try {
    if (accountIdentifier) await enforceOtpHourlyLimit(accountIdentifier);
    await enforceOtpHourlyLimit(identifier);
  } catch (error) {
    await redis.del(cooldownKey);
    throw error;
  }
};

/** Used for sign-in, signup and password reset codes. */
const ACCOUNT_OTP_MESSAGE: OtpMessage = {
  subject: 'Deligo Verification Code',
  template: 'otp-verification',
  language: DEFAULT_LANGUAGE,
  sms: (code, expiryMinutes) =>
    `Your Deligo verification code is: ${code}. Valid for ${expiryMinutes} minutes.`,
};

const dispatchOtp = async (
  channel: 'EMAIL' | 'PHONE',
  otp: string,
  targetEmail?: string | null,
  targetPhone?: string | null,
  message: OtpMessage = ACCOUNT_OTP_MESSAGE,
): Promise<void> => {
  const expiryMinutes = Math.max(1, Math.round(config.otp.expiresInSeconds / 60));

  if (channel === 'EMAIL') {
    if (!targetEmail) {
      throw new BadRequestError('Email address is required to send OTP');
    }

    const result = await sendEmail({
      to: targetEmail,
      subject: message.subject,
      template: message.template,
      data: {
        otpCode: otp,
        expiryMinutes,
        preferredLanguage: message.language,
      },
    });

    if (!result.success) {
      throw new AppError(
        result.error ? `Failed to send OTP email: ${result.error}` : 'Failed to send OTP email',
        502,
        'OTP_EMAIL_DELIVERY_FAILED',
      );
    }

    return;
  }

  if (channel === 'PHONE') {
    if (!targetPhone) {
      throw new BadRequestError('Phone number is required to send OTP');
    }

    await sendBulkGateSms(targetPhone, message.sms(otp, expiryMinutes));
  }
};

/** A random code, or the fixed development code for a reserved test contact. */
const createCustomerOtp = (contact: string): { rawOtp: string; isDevOtp: boolean } => {
  const isDevOtp = isDevTestRecipient(contact);

  return {
    rawOtp: isDevOtp ? DEV_TEST_OTP : crypto.randomInt(100000, 1000000).toString(),
    isDevOtp,
  };
};

const logDevOtp = (contact: string): void => {
  console.info(
    `\n🔑 [DEV OTP] Sign-in code for ${contact}: ${DEV_TEST_OTP}  (development only, no email or SMS sent)\n`,
  );
};

export const OtpService = {
  PASSWORD_RESET_STORE,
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
};
