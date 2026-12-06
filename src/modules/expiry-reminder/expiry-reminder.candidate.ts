/**
 * Part 11, Step 5.3: the normalized shape every expiry source is reduced to, and the pure
 * function that builds it. A candidate says "this logical document expires on this Lisbon date and
 * the milestone due today is M"; it carries no contact details, document URLs or personal data,
 * and does not say who is told (recipient resolution is a later step).
 */
import type { ExpiryReminderDocumentKind, ExpiryReminderSourceType } from '@prisma/client';
import type { ExpiryReminderMilestone } from './expiry-reminder.constant';
import { evaluateExpiryReminder, type LisbonDate } from './expiry-reminder.date';

export interface ExpiryCandidate {
  sourceType: ExpiryReminderSourceType;
  /** DriverProfile.id for DRIVER_DOCUMENT, TvdeOperator.id for the two Operator sources. */
  ownerId: string;
  documentKind: ExpiryReminderDocumentKind;
  /** The stored UTC expiry instant. */
  expiryInstant: Date;
  /** The expiry date in Europe/Lisbon: the identity of the reminder, not the instant. */
  expiryLocalDate: LisbonDate;
  /** The document row holding the expiry (tracing only); null for OPERATOR_LICENCE. */
  sourceRowId: string | null;
  /** The one milestone due now (bucket catch-up): 30, 15, 7, 1 or 0. */
  milestone: ExpiryReminderMilestone;
  /** Lisbon calendar days from today to the expiry date; 0 on the expiry date. */
  daysRemaining: number;
}

export type ExpirySourceRecord = Pick<
  ExpiryCandidate,
  'sourceType' | 'ownerId' | 'documentKind' | 'expiryInstant' | 'sourceRowId'
>;

/**
 * The candidate for a source record on `now`, or `null` when no milestone applies (the Lisbon
 * expiry date is in the past or more than 30 days away). Pure: `now` is injected.
 */
export const buildExpiryCandidate = (
  record: ExpirySourceRecord,
  now: Date,
): ExpiryCandidate | null => {
  const { expiryDate, daysRemaining, milestone } = evaluateExpiryReminder(
    record.expiryInstant,
    now,
  );
  if (milestone === null) return null;
  return {
    sourceType: record.sourceType,
    ownerId: record.ownerId,
    documentKind: record.documentKind,
    expiryInstant: record.expiryInstant,
    expiryLocalDate: expiryDate,
    sourceRowId: record.sourceRowId,
    milestone,
    daysRemaining,
  };
};
