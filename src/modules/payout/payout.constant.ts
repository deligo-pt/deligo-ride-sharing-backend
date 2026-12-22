import type { DriverPayoutStatus } from '@prisma/client';

export const PAYOUT_REFERENCE_PREFIX = 'PAY';
export const PAYOUT_ATTEMPT_REFERENCE_PREFIX = 'PAT';

export const PAYOUT_EVENT_NAMES = {
  REQUESTED: 'payout.requested',
  APPROVED: 'payout.approved',
  REJECTED: 'payout.rejected',
  SUCCEEDED: 'payout.succeeded',
  FAILED: 'payout.failed',
} as const;

export const PAYOUT_TRANSITIONS: Record<DriverPayoutStatus, readonly DriverPayoutStatus[]> = {
  REQUESTED: ['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'],
  PENDING_REVIEW: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['PROCESSING', 'PENDING_REVIEW', 'REJECTED', 'CANCELLED'],
  PROCESSING: ['SUCCEEDED', 'FAILED', 'REQUIRES_REVIEW'],
  REQUIRES_REVIEW: ['PROCESSING', 'SUCCEEDED', 'FAILED'],
  /** A retry of the same transfer, after its funds were reserved again. */
  FAILED: ['APPROVED'],
  /** Only when the bank returned a completed transfer, through an approved override. */
  SUCCEEDED: ['FAILED'],
  REJECTED: [],
  CANCELLED: [],
};

/** Not sent to a provider yet, so it can still be stopped. */
export const UNSENT_PAYOUT_STATUSES: DriverPayoutStatus[] = [
  'REQUESTED',
  'PENDING_REVIEW',
  'APPROVED',
];
export const IN_FLIGHT_PAYOUT_STATUSES: DriverPayoutStatus[] = ['PROCESSING', 'REQUIRES_REVIEW'];
export const OPEN_PAYOUT_STATUSES: DriverPayoutStatus[] = [
  ...UNSENT_PAYOUT_STATUSES,
  ...IN_FLIGHT_PAYOUT_STATUSES,
];

/** Marks a payout whose completed transfer came back. The provider would replay it, so it is not retried. */
export const TRANSFER_RETURNED = 'TRANSFER_RETURNED';
