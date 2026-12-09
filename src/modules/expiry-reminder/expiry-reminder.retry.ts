/**
 * Part 11, retry reliability: when a failed reminder is tried again, and what a failure code means.
 * Pure: the failure instant and the randomness are arguments.
 *
 * Attempts. `attempts` counts delivery attempts INCLUDING the first, so there are at most
 * `MAX_DELIVERY_ATTEMPTS` (8) of them: one initial attempt and seven retries. `RETRY_DELAYS_MS[n-1]`
 * is the wait after failed attempt n. Two kinds of failure consume no attempt: a provider
 * configuration hold and an exhausted daily quota.
 *
 * Every time returned is inside the Lisbon delivery window and is the EARLIEST the retry may happen;
 * it is picked up by the next reconcile tick (every 15 minutes).
 */
import {
  addLisbonDays,
  getLisbonDayStart,
  getLisbonToday,
  getNextDeliveryTime,
} from './expiry-reminder.date';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const MAX_DELIVERY_ATTEMPTS = 8;
export const RETRY_DELAYS_MS: readonly number[] = [
  5 * MINUTE,
  15 * MINUTE,
  HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  24 * HOUR,
];
/** A delay varies by at most this fraction either way (a provider's Retry-After only upwards). */
export const RETRY_JITTER_RATIO = 0.2;
/** Retries moved to a window opening are spread over this long after it. */
export const WINDOW_SPREAD_MS = HOUR;
/** How often a row held for a configuration problem is tried again. */
export const HOLD_RECHECK_MS = HOUR;
/** A row still failing on configuration this long after its hold began is given up. */
export const MAX_HOLD_MS = 72 * HOUR;
/** No reminder outlives 31 days, so a longer Retry-After would change nothing. */
export const MAX_RETRY_AFTER_MS = 31 * 24 * HOUR;

// ---- failure codes --------------------------------------------------------------------------

/** Our provider setup or plan is at fault: hold the row, consume no attempt. */
export const HOLD_CODES: ReadonlySet<string> = new Set([
  'PUSH_PROVIDER_AUTH',
  'EMAIL_PROVIDER_CONFIG',
  'EMAIL_QUOTA_EXCEEDED', // the monthly quota
]);
export const DAILY_QUOTA_CODE = 'EMAIL_DAILY_QUOTA_EXCEEDED';
export const RATE_LIMIT_CODES: ReadonlySet<string> = new Set([
  'EMAIL_RATE_LIMITED',
  'PUSH_RATE_LIMITED',
]);
/** Failures of a Push call after which FCM may already hold the message. */
export const UNCERTAIN_PUSH_CODES: ReadonlySet<string> = new Set([
  'PROVIDER_TIMEOUT',
  'SENDER_ERROR',
  'PUSH_NETWORK_ERROR',
  'PUSH_UNKNOWN_ERROR',
]);
/** Failures of an Email call after which Resend may already have accepted the message. */
export const UNCERTAIN_EMAIL_CODES: ReadonlySet<string> = new Set([
  'PROVIDER_TIMEOUT',
  'SENDER_ERROR',
  'EMAIL_PROVIDER_UNAVAILABLE', // 5xx, or no HTTP answer
  'EMAIL_UNKNOWN_ERROR',
  'EMAIL_IDEMPOTENCY_IN_PROGRESS',
]);

// ---- times ----------------------------------------------------------------------------------

/** `random` is in [0, 1), so the result is within ±RETRY_JITTER_RATIO of `delayMs`. */
export const withJitter = (delayMs: number, random: () => number): number =>
  Math.round(delayMs * (1 - RETRY_JITTER_RATIO + 2 * RETRY_JITTER_RATIO * random()));

/** `earliest` itself when inside the window; otherwise a spread-out time after the next opening. */
const intoWindow = (earliest: Date, random: () => number): Date => {
  const slot = getNextDeliveryTime(earliest);
  if (slot.getTime() === earliest.getTime()) return slot;
  return new Date(slot.getTime() + Math.floor(random() * WINDOW_SPREAD_MS));
};

/** The provider's wait, never shortened, stretched a little so that rows do not return together. */
const requestedWait = (retryAfterMs: number | undefined, random: () => number): number => {
  if (retryAfterMs === undefined || !(retryAfterMs > 0)) return 0;
  const wait = Math.min(retryAfterMs, MAX_RETRY_AFTER_MS);
  return wait + Math.floor(wait * RETRY_JITTER_RATIO * random());
};

/** After failed attempt number `attempts` (1 to 7). */
export const nextRetryAt = (
  failedAt: Date,
  attempts: number,
  retryAfterMs: number | undefined,
  random: () => number,
): Date => {
  const index = Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1;
  const wait = Math.max(
    withJitter(RETRY_DELAYS_MS[index], random),
    requestedWait(retryAfterMs, random),
  );
  return intoWindow(new Date(failedAt.getTime() + wait), random);
};

/** Daily quota: not before the window of the next Lisbon day (or later, if the provider says so). */
export const quotaRetryAt = (
  failedAt: Date,
  retryAfterMs: number | undefined,
  random: () => number,
): Date => {
  const tomorrow = getLisbonDayStart(addLisbonDays(getLisbonToday(failedAt), 1));
  const nextDay = intoWindow(tomorrow, random);
  const requested = new Date(failedAt.getTime() + requestedWait(retryAfterMs, random));
  return requested > nextDay ? intoWindow(requested, random) : nextDay;
};

export const holdRecheckAt = (failedAt: Date, random: () => number): Date =>
  intoWindow(new Date(failedAt.getTime() + withJitter(HOLD_RECHECK_MS, random)), random);
