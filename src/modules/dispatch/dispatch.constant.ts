import type { DriverEligibilityStatus } from '@prisma/client';

export const NON_DISPATCHABLE_STATUSES: readonly DriverEligibilityStatus[] = [
  'NOT_ELIGIBLE',
  'TEMPORARILY_BLOCKED',
  'ELIGIBILITY_REVIEW',
];

export const isNonDispatchableStatus = (status: DriverEligibilityStatus): boolean =>
  NON_DISPATCHABLE_STATUSES.includes(status);

export const isDispatchableStatus = (status: DriverEligibilityStatus): boolean =>
  !isNonDispatchableStatus(status);

export const isRestrictionTransition = (
  previous: DriverEligibilityStatus | null,
  next: DriverEligibilityStatus,
): boolean => isNonDispatchableStatus(next) && (previous === null || previous === 'ELIGIBLE');

export const isRestorationTransition = (
  previous: DriverEligibilityStatus | null,
  next: DriverEligibilityStatus,
): boolean => next === 'ELIGIBLE' && previous !== null && previous !== 'ELIGIBLE';
