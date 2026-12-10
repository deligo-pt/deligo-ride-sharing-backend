import type { DriverEligibilityStatus } from '@prisma/client';

/**
 * Part 10 — Dispatch Integration constants. The centralized Driver Eligibility service is the
 * single source of truth for whether a Driver may be dispatched; these constants describe the
 * boundary between "dispatchable" and "not dispatchable" that dispatch, availability and Redis
 * synchronisation all share.
 */

/** Statuses that must never be offered a ride or enter Redis availability. */
export const NON_DISPATCHABLE_STATUSES: readonly DriverEligibilityStatus[] = [
  'NOT_ELIGIBLE',
  'TEMPORARILY_BLOCKED',
  'ELIGIBILITY_REVIEW',
];

export const isNonDispatchableStatus = (status: DriverEligibilityStatus): boolean =>
  NON_DISPATCHABLE_STATUSES.includes(status);

export const isDispatchableStatus = (status: DriverEligibilityStatus): boolean =>
  !isNonDispatchableStatus(status);

/**
 * A restriction transition: standing eligibility is now non-dispatchable and was previously
 * dispatchable (or never recorded). The `previous === null` case covers a Driver whose very first
 * calculation turns out to be ineligible but who may still hold a stale Redis entry.
 */
export const isRestrictionTransition = (
  previous: DriverEligibilityStatus | null,
  next: DriverEligibilityStatus,
): boolean => isNonDispatchableStatus(next) && (previous === null || previous === 'ELIGIBLE');

/**
 * A restoration transition: standing eligibility returned to ELIGIBLE. This NEVER puts the Driver
 * back online — restoration only clears the restriction; the Driver must go online themselves.
 */
export const isRestorationTransition = (
  previous: DriverEligibilityStatus | null,
  next: DriverEligibilityStatus,
): boolean => next === 'ELIGIBLE' && previous !== null && previous !== 'ELIGIBLE';
