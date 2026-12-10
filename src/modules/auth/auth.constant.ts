export const DEFAULT_LANGUAGE = 'EN' as const;
export const DUMMY_HASH = '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBPj4J/HS.iK8.';
export const EXTERNAL_API_TIMEOUT_MS = 5000;
export const MAX_OTP_ATTEMPTS = 5;
export const MAX_OTP_RESENDS = 3;
export const OTP_RESEND_COOLDOWN_MS = 60_000;
export const DEV_TEST_OTP = '123456';
export const INVITE_TOKEN_TTL_SECONDS = 86400;

export const REFERRAL_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const REFERRAL_CODE_PREFIX = 'DL';
export const REFERRAL_CODE_RANDOM_LENGTH = 6;
export const REFERRAL_CODE_MAX_LENGTH = 20;
export const REFERRAL_CODE_PATTERN = /^DL[0-9A-Z]{6}$/;
export const DEV_REFERRAL_CODE_PATTERN = /^DEV-[0-9A-Z]{1,12}$/;
export const NON_REFERRER_ROLES = ['ADMIN', 'SUPER_ADMIN'] as const;
export const REFERRAL_CODE_GENERATION_ATTEMPTS = 10;

export const DEFAULT_SESSION_DAYS = 1;
export const REMEMBER_ME_SESSION_DAYS = 30;
export const ACCESS_TOKEN_TTL_SECONDS = 900;

export const REFRESH_COOKIE_NAME = 'refreshToken';
export const PORTAL_COOKIE_PREFIX = 'rt_';
export const PORTAL_HEADER = 'x-auth-portal';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

export const MOBILE_PLATFORMS = new Set(['mobile', 'android', 'ios']);

export const NATIVE_APP_USER_AGENT = /\b(okhttp|dart|cfnetwork|expo|reactnative)\b/i;

export const OTP_TTL_SECONDS = 300;
export const passwordResetSessionKey = (resetSessionId: string): string =>
  `pwd_reset:session:${resetSessionId}`;
export const passwordResetLatestKey = (userId: string): string => `pwd_reset:latest:${userId}`;
export const COOLDOWN_SECONDS = 60;
export const HOURLY_LIMIT = 5;

export const RECOVERY_SCOPE_ROLES = {
  DRIVER: ['DRIVER'],
  OPERATOR: ['TVDE_OPERATOR'],
  FLEET_MANAGER: ['FLEET_MANAGER'],
  ADMIN: ['ADMIN', 'SUPER_ADMIN'],
} as const satisfies Record<string, readonly string[]>;

export const PORTAL_LOGIN_ROLES = {
  driver: ['DRIVER'],
  operator: ['TVDE_OPERATOR', 'FLEET_MANAGER'],
  admin: ['ADMIN', 'SUPER_ADMIN'],
} as const;

export const PORTAL_RECOVERY_SCOPES = {
  driver: ['DRIVER'],
  operator: ['OPERATOR', 'FLEET_MANAGER'],
  admin: ['ADMIN'],
} as const;

export const RECOVERY_SCOPE_OF_ROLE = {
  DRIVER: 'DRIVER',
  TVDE_OPERATOR: 'OPERATOR',
  FLEET_MANAGER: 'FLEET_MANAGER',
  ADMIN: 'ADMIN',
  SUPER_ADMIN: 'ADMIN',
} as const;
