import crypto from 'crypto';
import { config } from '../../config';
import { redis } from '../../utils/redis';
import { sendEmail } from '../../utils/email.service';
import { sendBulkGateSms } from '../../utils/bulkgate';
import { formatOtpSms } from '../../utils/otpSms';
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

const SIGN_IN_STORE: OtpSessionStore = {
  sessionKey: otpSessionKey,
  attemptsKey: otpAttemptsKey,
  attemptsTtlSeconds: config.otp.signupSessionTtlSeconds,
  lockedMessage: 'Too many invalid attempts. Session terminated for security.',
};

const PASSWORD_RESET_STORE: OtpSessionStore = {
  sessionKey: passwordResetSessionKey,
  attemptsKey: (resetSessionId) => `pwd_reset:attempts:${resetSessionId}`,
  attemptsTtlSeconds: OTP_TTL_SECONDS,
  lockedMessage: 'Too many invalid attempts. Password reset session terminated.',
};

const RESERVE_OTP_ATTEMPT_LUA = `
local count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
`;

const CONSUME_OTP_SESSION_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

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
const OTP_HOUR_SECONDS = 3600;

const cooldownKey = (identifier: string): string => `otp:cooldown:${identifier}`;
const hourlyKey = (identifier: string): string => `otp:hourly:${identifier}`;

const RESERVE_OTP_SEND_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 1 end
for i = 2, #KEYS do
  if tonumber(redis.call('GET', KEYS[i]) or '0') >= tonumber(ARGV[3]) then return 2 end
end
redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
for i = 2, #KEYS do
  if redis.call('INCR', KEYS[i]) == 1 then redis.call('EXPIRE', KEYS[i], ARGV[2]) end
end
return 0
`;

const RESERVE_HOURLY_LUA = `
for i = 1, #KEYS do
  if tonumber(redis.call('GET', KEYS[i]) or '0') >= tonumber(ARGV[2]) then return 2 end
end
for i = 1, #KEYS do
  if redis.call('INCR', KEYS[i]) == 1 then redis.call('EXPIRE', KEYS[i], ARGV[1]) end
end
return 0
`;

const QUOTA_MESSAGES = {
  1: 'Please wait before requesting another verification code.',
  2: 'Too many OTP requests. Please try again after an hour.',
} as const;

const enforceOtpHourlyLimit = async (identifier: string): Promise<void> => {
  const result = Number(
    await redis.eval(
      RESERVE_HOURLY_LUA,
      1,
      hourlyKey(identifier),
      String(OTP_HOUR_SECONDS),
      String(OTP_MAX_PER_HOUR),
    ),
  );
  if (result !== 0) throw new RateLimitError(QUOTA_MESSAGES[2]);
};

const refundOtpHourlyLimit = async (identifier: string): Promise<void> => {
  const key = hourlyKey(identifier);
  if ((await redis.decr(key)) <= 0) await redis.del(key);
};

const enforceOtpRateLimit = async (
  identifier: string,
  accountIdentifier?: string,
): Promise<void> => {
  const keys = [cooldownKey(identifier), hourlyKey(identifier)];
  if (accountIdentifier) keys.push(hourlyKey(accountIdentifier));

  const result = Number(
    await redis.eval(
      RESERVE_OTP_SEND_LUA,
      keys.length,
      ...keys,
      String(OTP_COOLDOWN_SECONDS),
      String(OTP_HOUR_SECONDS),
      String(OTP_MAX_PER_HOUR),
    ),
  );

  if (result === 1 || result === 2) throw new RateLimitError(QUOTA_MESSAGES[result]);
};

const releaseOtpSend = async (identifier: string, accountIdentifier?: string): Promise<void> => {
  await redis.del(cooldownKey(identifier));
  await refundOtpHourlyLimit(identifier).catch(() => undefined);
  if (accountIdentifier) await refundOtpHourlyLimit(accountIdentifier).catch(() => undefined);
};

const RESEND_OTP_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {0} end
local session = cjson.decode(raw)
local now = tonumber(ARGV[1])
local elapsed = now - tonumber(session.lastSentAt)
if elapsed < tonumber(ARGV[2]) then
  return {1, math.ceil((tonumber(ARGV[2]) - elapsed) / 1000)}
end
if tonumber(session.resendCount) >= tonumber(ARGV[3]) then return {2} end
session.otp.codeHash = ARGV[4]
session.otp.expiresAt = tonumber(ARGV[5])
session.resendCount = tonumber(session.resendCount) + 1
session.lastSentAt = now
local ttl = redis.call('TTL', KEYS[1])
if ttl <= 0 then ttl = tonumber(ARGV[6]) end
redis.call('SET', KEYS[1], cjson.encode(session), 'EX', ttl)
return {3}
`;

type ResendOutcome =
  | { status: 'NO_SESSION' }
  | { status: 'COOLING_DOWN'; secondsLeft: number }
  | { status: 'LIMIT_REACHED' }
  | { status: 'RESENT' };

const resendOtpAtomically = async (
  sessionId: string,
  next: { codeHash: string; expiresAt: number },
  limits: { cooldownMs: number; maxResends: number; fallbackTtlSeconds: number },
): Promise<ResendOutcome> => {
  const [code, secondsLeft] = (await redis.eval(
    RESEND_OTP_LUA,
    1,
    otpSessionKey(sessionId),
    String(Date.now()),
    String(limits.cooldownMs),
    String(limits.maxResends),
    next.codeHash,
    String(next.expiresAt),
    String(limits.fallbackTtlSeconds),
  )) as [number, number | undefined];

  switch (code) {
    case 1:
      return { status: 'COOLING_DOWN', secondsLeft: secondsLeft ?? 1 };
    case 2:
      return { status: 'LIMIT_REACHED' };
    case 3:
      return { status: 'RESENT' };
    default:
      return { status: 'NO_SESSION' };
  }
};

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
        'We could not send the verification code. Please try again shortly.',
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

    const body = message.sms(otp, expiryMinutes);
    await sendBulkGateSms(targetPhone, formatOtpSms(body, otp, config.smsAutofill));
  }
};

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
  releaseOtpSend,
  refundOtpHourlyLimit,
  resendOtpAtomically,
  createCustomerOtp,
  logDevOtp,
  dispatchOtp,
};
