/**
 * Part 11 (automated expiry reminders), Step 5.1: the approved, fixed parameters.
 * Pure constants only: nothing here reads the clock, the environment or the database.
 */

/** Every reminder date and delivery window is evaluated in this zone, never the server's. */
export const EXPIRY_REMINDER_TIME_ZONE = 'Europe/Lisbon';

/**
 * Days before the Lisbon expiry date at which a reminder is due; 0 is the expiry date itself.
 * Ascending, because the milestone for a document is the smallest entry that still covers it.
 */
export const EXPIRY_REMINDER_MILESTONES = [0, 1, 7, 15, 30] as const;

export type ExpiryReminderMilestone = (typeof EXPIRY_REMINDER_MILESTONES)[number];

/** Delivery window in Lisbon local time: 08:00 inclusive to 21:00 exclusive. */
export const DELIVERY_WINDOW_START_HOUR = 8;
export const DELIVERY_WINDOW_END_HOUR = 21;

/** The furthest milestone: documents expiring more than this many Lisbon days away get no reminder. */
export const EXPIRY_REMINDER_MAX_DAYS_AHEAD = Math.max(...EXPIRY_REMINDER_MILESTONES);
