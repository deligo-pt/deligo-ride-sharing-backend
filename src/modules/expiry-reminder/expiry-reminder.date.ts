/**
 * Part 11, Step 5.1: Europe/Lisbon calendar-date arithmetic for expiry reminders.
 *
 * Everything here is pure and deterministic: the instant to evaluate is always an argument, the
 * system clock is never read, and the process-local timezone is never consulted (no
 * `getDate()`/`setHours()`, no `Date.parse` of local strings).
 *
 * Date representation. A Lisbon calendar date is a strict `YYYY-MM-DD` string (`LisbonDate`). It
 * sorts and compares correctly as text, maps 1:1 to a PostgreSQL `date`, and cannot be confused
 * with an instant. Differences between dates are computed from a proleptic-Gregorian day count
 * (integer arithmetic), so a 23- or 25-hour DST day can never produce an off-by-one.
 *
 * Database instants. The expiry columns are `TIMESTAMP(3)` WITHOUT time zone holding UTC, which
 * Prisma returns as a `Date` at that UTC instant. The equivalent SQL for a Lisbon date is
 *   ("expiresAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Lisbon'   -- then ::date
 * The inner `AT TIME ZONE 'UTC'` labels the naive value as UTC (giving a timestamptz); the outer
 * converts that instant to Lisbon wall-clock time. Omitting the inner step would read the stored
 * UTC value as if it were already Lisbon time, which is wrong during summer time.
 */
import {
  DELIVERY_WINDOW_END_HOUR,
  DELIVERY_WINDOW_START_HOUR,
  EXPIRY_REMINDER_MAX_DAYS_AHEAD,
  EXPIRY_REMINDER_MILESTONES,
  EXPIRY_REMINDER_TIME_ZONE,
  type ExpiryReminderMilestone,
} from './expiry-reminder.constant';

/** A calendar date in Europe/Lisbon, formatted `YYYY-MM-DD`. Create it with the functions below. */
export type LisbonDate = string & { readonly __brand: 'LisbonDate' };

/** A Lisbon wall-clock reading of an instant. */
export interface LisbonDateTime {
  date: LisbonDate;
  /** 0-23 */
  hour: number;
  /** 0-59 */
  minute: number;
  /** 0-59 */
  second: number;
}

// Built once: constructing an Intl.DateTimeFormat is comparatively expensive. `hourCycle: 'h23'`
// keeps midnight as 00, not 24, and numeric parts avoid any locale-dependent text parsing.
const lisbonFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: EXPIRY_REMINDER_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

const LISBON_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

const assertValidInstant = (instant: Date): void => {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) {
    throw new TypeError('instant must be a valid Date');
  }
};

// ---- civil-day arithmetic (integer only; no Date, no timezone) -----------------------------------

/** Days from 1970-01-01 to the given proleptic-Gregorian civil date (H. Hinnant's algorithm). */
const daysFromCivil = (year: number, month: number, day: number): number => {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
};

/** Inverse of `daysFromCivil`. */
const civilFromDays = (days: number): { year: number; month: number; day: number } => {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) /
      365,
  );
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const mp = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
  return { year, month, day };
};

const toDayNumber = (date: LisbonDate): number => {
  const [, y, m, d] = LISBON_DATE_PATTERN.exec(date) as RegExpExecArray;
  return daysFromCivil(Number(y), Number(m), Number(d));
};

const fromDayNumber = (days: number): LisbonDate => {
  const { year, month, day } = civilFromDays(days);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` as LisbonDate;
};

// ---- public API ----------------------------------------------------------------------------------

/**
 * Validates a `YYYY-MM-DD` string as a real calendar date (rejects 2030-02-30, 2030-13-01,
 * 2030-1-5, trailing text, ...) and returns it as a `LisbonDate`. Throws `RangeError` otherwise.
 */
export const parseLisbonDate = (value: string): LisbonDate => {
  const match = typeof value === 'string' ? LISBON_DATE_PATTERN.exec(value) : null;
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    // Round-trip through the day count: an impossible date (2030-02-30, month 13, day 00) comes
    // back as a different one. Year 0000 is rejected so every date is a normal 4-digit year.
    if (year >= 1 && fromDayNumber(daysFromCivil(year, month, day)) === value) {
      return value as LisbonDate;
    }
  }
  throw new RangeError(`Invalid Lisbon calendar date: ${JSON.stringify(value)}`);
};

/** The Europe/Lisbon wall-clock date and time of an instant. */
export const toLisbonDateTime = (instant: Date): LisbonDateTime => {
  assertValidInstant(instant);
  const parts: Record<string, number> = {};
  for (const part of lisbonFormatter.formatToParts(instant)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    date: `${pad(parts.year, 4)}-${pad(parts.month, 2)}-${pad(parts.day, 2)}` as LisbonDate,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
};

/** The Europe/Lisbon calendar date on which an instant falls. */
export const toLisbonDate = (instant: Date): LisbonDate => toLisbonDateTime(instant).date;

/** "Today" in Europe/Lisbon for an injected `now`. This module never reads the system clock. */
export const getLisbonToday = (now: Date): LisbonDate => toLisbonDate(now);

/** The Lisbon date `days` after `date` (negative `days` go back). */
export const addLisbonDays = (date: LisbonDate, days: number): LisbonDate => {
  if (!Number.isInteger(days)) throw new RangeError('days must be an integer');
  return fromDayNumber(toDayNumber(date) + days);
};

/**
 * Whole calendar days from `from` to `to` (positive when `to` is later). Both are Lisbon civil
 * dates, so DST changes and month/year boundaries cannot skew the result.
 */
export const calendarDaysBetween = (from: LisbonDate, to: LisbonDate): number =>
  toDayNumber(to) - toDayNumber(from);

/**
 * Calendar days left until the Lisbon expiry date: 0 on the expiry date itself, negative once it
 * has passed. `expiresAt` and `now` are instants; both are first converted to Lisbon dates.
 */
export const daysUntilExpiry = (expiresAt: Date, now: Date): number =>
  calendarDaysBetween(getLisbonToday(now), toLisbonDate(expiresAt));

/**
 * The single reminder milestone that applies to a document with `daysRemaining` days left, or
 * `null` when none does (already past, or more than 30 days away). It is the smallest milestone
 * that covers the document, so a document that missed earlier milestones gets only the current
 * one (bucket catch-up), never one reminder per missed milestone.
 */
export const getReminderMilestone = (daysRemaining: number): ExpiryReminderMilestone | null => {
  if (!Number.isInteger(daysRemaining)) throw new RangeError('daysRemaining must be an integer');
  if (daysRemaining < 0) return null;
  for (const milestone of EXPIRY_REMINDER_MILESTONES) {
    if (daysRemaining <= milestone) return milestone;
  }
  return null;
};

export interface ExpiryReminderEvaluation {
  expiryDate: LisbonDate;
  today: LisbonDate;
  daysRemaining: number;
  milestone: ExpiryReminderMilestone | null;
}

/** Lisbon expiry date, days remaining and applicable milestone for an expiry instant. */
export const evaluateExpiryReminder = (expiresAt: Date, now: Date): ExpiryReminderEvaluation => {
  const today = getLisbonToday(now);
  const expiryDate = toLisbonDate(expiresAt);
  const daysRemaining = calendarDaysBetween(today, expiryDate);
  return { expiryDate, today, daysRemaining, milestone: getReminderMilestone(daysRemaining) };
};

/** True when Lisbon local time is in [08:00, 21:00). Follows Lisbon DST automatically. */
export const isInsideDeliveryWindow = (instant: Date): boolean => {
  const { hour } = toLisbonDateTime(instant);
  return hour >= DELIVERY_WINDOW_START_HOUR && hour < DELIVERY_WINDOW_END_HOUR;
};

/**
 * The instant at which `hour:00` Lisbon wall-clock time occurs on a Lisbon date. Lisbon's UTC
 * offset is only ever +00:00 or +01:00, so the instant is one of two candidates; the one whose
 * Lisbon reading matches is returned. Only used for the delivery-window start, which is never in a
 * DST gap or overlap (those are 01:00-02:00), so exactly one candidate matches.
 */
const lisbonHourToInstant = (date: LisbonDate, hour: number): Date => {
  const [, y, m, d] = LISBON_DATE_PATTERN.exec(date) as RegExpExecArray;
  const utcGuess = Date.UTC(Number(y), Number(m) - 1, Number(d), hour);
  for (const offsetHours of [0, 1]) {
    const candidate = new Date(utcGuess - offsetHours * 3_600_000);
    const local = toLisbonDateTime(candidate);
    if (local.date === date && local.hour === hour && local.minute === 0 && local.second === 0) {
      return candidate;
    }
  }
  throw new Error(`No ${hour}:00 Europe/Lisbon instant exists on ${date}`);
};

/**
 * The earliest instant at or after `instant` that is inside the delivery window: `instant` itself
 * when already inside; otherwise 08:00 Lisbon the same day (before the window) or the next
 * Lisbon day (at/after 21:00). Returns a new `Date`.
 */
export const getNextDeliveryTime = (instant: Date): Date => {
  const local = toLisbonDateTime(instant);
  if (local.hour >= DELIVERY_WINDOW_START_HOUR && local.hour < DELIVERY_WINDOW_END_HOUR) {
    return new Date(instant.getTime());
  }
  const targetDate =
    local.hour < DELIVERY_WINDOW_START_HOUR ? local.date : addLisbonDays(local.date, 1);
  return lisbonHourToInstant(targetDate, DELIVERY_WINDOW_START_HOUR);
};

/**
 * The instant at which a Lisbon calendar date begins (00:00 Europe/Lisbon). Midnight is never in a
 * DST gap or overlap (those are 01:00-02:00), so it exists exactly once. The day before a
 * summer-time date starts at 23:00 UTC.
 */
export const getLisbonDayStart = (date: LisbonDate): Date => lisbonHourToInstant(date, 0);

/** Half-open instant range [from, to): `from` is included, `to` is not. */
export interface ReminderExpiryWindow {
  from: Date;
  to: Date;
}

/**
 * The instants whose Lisbon date is today through today + 30 days: exactly the expiries that can
 * have a reminder milestone. Expressed as plain instant bounds so a query can range-scan an
 * indexed expiry column instead of converting every row.
 */
export const getReminderExpiryWindow = (now: Date): ReminderExpiryWindow => {
  const today = getLisbonToday(now);
  return {
    from: getLisbonDayStart(today),
    to: getLisbonDayStart(addLisbonDays(today, EXPIRY_REMINDER_MAX_DAYS_AHEAD + 1)),
  };
};
