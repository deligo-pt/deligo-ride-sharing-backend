/** The program config is a single row with this id (a CHECK in the database enforces it). */
export const REFERRAL_CONFIG_ID = 'default';

/**
 * What the program does when its config row is missing (it is created by the migration, so this only
 * matters in a database that was emptied by hand): rewards off, nothing paid, a 30-day window.
 */
export const REFERRAL_CONFIG_FALLBACK = {
  isEnabled: false,
  referrerRewardAmount: '0.00',
  refereeRewardAmount: '0.00',
  minQualifyingFare: '0.00',
  qualificationWindowDays: 30,
  maxRewardsPerReferrer: 20,
  rewardCapWindowDays: 30,
} as const;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** `Referral.voidReason` values the reward step writes. */
export const VOID_REASON = {
  REFERRER_NOT_ACTIVE: 'REFERRER_NOT_ACTIVE',
  REFEREE_NOT_ACTIVE: 'REFEREE_NOT_ACTIVE',
  REFERRER_CAP_REACHED: 'REFERRER_CAP_REACHED',
  NOTHING_TO_PAY: 'NOTHING_TO_PAY',
} as const;

/** How many QUALIFIED referrals one sweep pays at most. The next sweep takes the rest. */
export const SWEEP_BATCH_SIZE = 100;

/**
 * Custom (vanity) codes an admin can assign: 4 to 20 characters of A-Z, 0-9 and hyphen, starting
 * and ending with a letter or digit (the database enforces the same shape with a CHECK).
 */
export const CUSTOM_REFERRAL_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,18}[A-Z0-9]$/;
export const CUSTOM_REFERRAL_CODE_MIN_LENGTH = 4;
export const CUSTOM_REFERRAL_CODE_MAX_LENGTH = 20;

/**
 * A custom code may not start with any of these: "DL" is the generated-code space, "DEV-" is the
 * development-only space, and the rest would look official in a message or a screenshot.
 */
export const RESERVED_REFERRAL_CODE_PREFIXES = ['DL', 'DEV-', 'TEST-', 'ADMIN', 'SUPPORT'] as const;

/** A single reward above this is refused when the program is configured: it is a typo, not a plan. */
export const REFERRAL_REWARD_MAX_AMOUNT = '500.00';

/** `Referral.voidReason` written when an admin voids a referral (the note is in the admin event). */
export const ADMIN_VOID_REASON = 'ADMIN_VOIDED';
