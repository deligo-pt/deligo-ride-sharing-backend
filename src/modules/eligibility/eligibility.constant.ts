import type { DriverEligibilityOverrideKind } from '@prisma/client';

/**
 * Standing reason codes an administrator may suppress with an EXEMPTION override.
 *
 * This is deliberately a narrow allow-list: identity, account, KYC, association and assignment
 * blockers are never exemptible. A documentary or date gap can be temporarily overridden while it
 * is resolved, and the override itself is audited.
 */
export const EXEMPTIBLE_REASON_CODES = [
  'DRIVER_DOCUMENT_EXPIRED',
  'DRIVER_DOCUMENT_EXPIRY_MISSING',
  'VEHICLE_DOCUMENT_EXPIRED',
  'VEHICLE_DOCUMENT_EXPIRY_MISSING',
  'OPERATOR_LICENCE_EXPIRY_MISSING',
] as const;

export type ExemptibleReasonCode = (typeof EXEMPTIBLE_REASON_CODES)[number];

export const OVERRIDE_KINDS: DriverEligibilityOverrideKind[] = ['BLOCK', 'EXEMPTION'];

export const ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH = 3;
export const ELIGIBILITY_OVERRIDE_REASON_MAX_LENGTH = 1000;
export const ELIGIBILITY_OVERRIDE_NOTE_MAX_LENGTH = 2000;

export const ELIGIBILITY_PAGE_DEFAULT = 20;
export const ELIGIBILITY_PAGE_MAX = 100;
