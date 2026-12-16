import type { DriverEligibilityStatus } from '@prisma/client';

/**
 * THE central vocabulary for Part 9 eligibility reasons. Other modules should import these codes
 * instead of inventing their own strings.
 */
export type CanonicalEligibilityScope =
  | 'ACCOUNT'
  | 'REGISTRATION'
  | 'QUALIFICATION'
  | 'DOCUMENTS'
  | 'OPERATOR'
  | 'CONTRACT'
  | 'ASSOCIATION'
  | 'VEHICLE'
  | 'ASSIGNMENT'
  | 'COMPLIANCE';

export type CanonicalEligibilitySeverity = 'BLOCKING' | 'REVIEW' | 'TEMPORARY';

export interface CanonicalEligibilityReason {
  code: CanonicalEligibilityReasonCode;
  scope: CanonicalEligibilityScope;
  message: string;
  severity: CanonicalEligibilitySeverity;
}

export const CANONICAL_REASONS = {
  USER_ACCOUNT_INACTIVE: {
    scope: 'ACCOUNT',
    severity: 'BLOCKING',
    message: 'The user account is not active',
  },
  PROFILE_REVERIFICATION_REQUIRED: {
    scope: 'COMPLIANCE',
    severity: 'REVIEW',
    message: 'Changed profile details are awaiting reverification',
  },
  DRIVER_ACCOUNT_INACTIVE: {
    scope: 'ACCOUNT',
    severity: 'BLOCKING',
    message: 'The Driver account is not active',
  },
  REGISTRATION_INCOMPLETE: {
    scope: 'REGISTRATION',
    severity: 'REVIEW',
    message: 'Driver registration is not complete',
  },
  PERSONAL_INFORMATION_MISSING: {
    scope: 'REGISTRATION',
    severity: 'REVIEW',
    message: 'Required personal information is missing',
  },
  IDENTITY_DOCUMENT_NOT_VERIFIED: {
    scope: 'DOCUMENTS',
    severity: 'REVIEW',
    message: 'The identity document is not verified',
  },
  DRIVING_LICENCE_EXPIRED: {
    scope: 'QUALIFICATION',
    severity: 'BLOCKING',
    message: 'The driving licence is missing or expired',
  },
  GROUP_2_QUALIFICATION_INVALID: {
    scope: 'QUALIFICATION',
    severity: 'BLOCKING',
    message: 'The Group 2 professional qualification is not valid',
  },
  CMTVDE_CERTIFICATE_INVALID: {
    scope: 'QUALIFICATION',
    severity: 'BLOCKING',
    message: 'The CMTVDE/CMT certificate is missing or invalid',
  },
  IMT_REGISTRATION_INVALID: {
    scope: 'QUALIFICATION',
    severity: 'BLOCKING',
    message: 'The IMT TVDE registration is missing or expired',
  },
  CRIMINAL_RECORD_CHECK_REQUIRED: {
    scope: 'COMPLIANCE',
    severity: 'REVIEW',
    message: 'A criminal-record or equivalent check is required',
  },
  OPERATOR_NOT_APPROVED: {
    scope: 'OPERATOR',
    severity: 'BLOCKING',
    message: 'The Operator is not approved',
  },
  OPERATOR_LICENCE_EXPIRED: {
    scope: 'OPERATOR',
    severity: 'BLOCKING',
    message: 'The Operator IMT TVDE licence has expired',
  },
  OPERATOR_SUSPENDED: {
    scope: 'OPERATOR',
    severity: 'BLOCKING',
    message: 'The Operator is suspended',
  },
  DRIVER_OPERATOR_ASSOCIATION_INACTIVE: {
    scope: 'ASSOCIATION',
    severity: 'BLOCKING',
    message: 'The Driver has no active association with an Operator',
  },
  CONTRACT_MISSING: {
    scope: 'CONTRACT',
    severity: 'BLOCKING',
    message: 'The required contractual relationship is missing',
  },
  CONTRACT_EXPIRED: {
    scope: 'CONTRACT',
    severity: 'BLOCKING',
    message: 'The contractual relationship has expired or ended',
  },
  VEHICLE_NOT_APPROVED: {
    scope: 'VEHICLE',
    severity: 'BLOCKING',
    message: 'The assigned Vehicle is not approved',
  },
  VEHICLE_DOCUMENT_EXPIRED: {
    scope: 'VEHICLE',
    severity: 'BLOCKING',
    message: 'A required Vehicle document is missing or expired',
  },
  VEHICLE_INSURANCE_EXPIRED: {
    scope: 'VEHICLE',
    severity: 'BLOCKING',
    message: 'The Vehicle insurance has expired',
  },
  VEHICLE_INSPECTION_EXPIRED: {
    scope: 'VEHICLE',
    severity: 'BLOCKING',
    message: 'The Vehicle periodic inspection has expired',
  },
  DRIVER_VEHICLE_ASSIGNMENT_MISSING: {
    scope: 'ASSIGNMENT',
    severity: 'BLOCKING',
    message: 'The Driver has no active Vehicle assignment',
  },
  DRIVER_VEHICLE_ASSIGNMENT_INVALID: {
    scope: 'ASSIGNMENT',
    severity: 'BLOCKING',
    message: 'The Driver-Vehicle assignment is not operationally valid',
  },
  COMPLIANCE_RESTRICTION_ACTIVE: {
    scope: 'COMPLIANCE',
    severity: 'BLOCKING',
    message: 'An active compliance or operational restriction applies',
  },
  ELIGIBILITY_DATA_UNAVAILABLE: {
    scope: 'COMPLIANCE',
    severity: 'BLOCKING',
    message: 'Eligibility could not be calculated because required data is unavailable',
  },
} as const satisfies Record<
  string,
  { scope: CanonicalEligibilityScope; severity: CanonicalEligibilitySeverity; message: string }
>;

export type CanonicalEligibilityReasonCode = keyof typeof CANONICAL_REASONS;

const SEVERITY_RANK: Record<CanonicalEligibilitySeverity, number> = {
  REVIEW: 1,
  BLOCKING: 2,
  TEMPORARY: 3,
};

export const canonicalReason = (
  code: CanonicalEligibilityReasonCode,
  options: { severity?: CanonicalEligibilitySeverity; detail?: string } = {},
): CanonicalEligibilityReason => {
  const definition = CANONICAL_REASONS[code];
  return {
    code,
    scope: definition.scope,
    severity: options.severity ?? definition.severity,
    message: options.detail ? `${definition.message}: ${options.detail}` : definition.message,
  };
};

/** Higher severity wins when the same canonical code is produced by multiple checks. */
export const addCanonicalReason = (
  target: Map<CanonicalEligibilityReasonCode, CanonicalEligibilityReason>,
  reason: CanonicalEligibilityReason,
): void => {
  const existing = target.get(reason.code);
  if (!existing || SEVERITY_RANK[reason.severity] > SEVERITY_RANK[existing.severity]) {
    target.set(reason.code, reason);
  }
};

export const canonicalStatusFor = (
  reasons: readonly CanonicalEligibilityReason[],
): DriverEligibilityStatus => {
  if (reasons.some((reason) => reason.severity === 'TEMPORARY')) return 'TEMPORARILY_BLOCKED';
  if (reasons.some((reason) => reason.severity === 'BLOCKING')) return 'NOT_ELIGIBLE';
  if (reasons.length > 0) return 'ELIGIBILITY_REVIEW';
  return 'ELIGIBLE';
};

/**
 * Legacy Part 2 codes remain the detailed engine output. This map supplies a canonical code for
 * every standing legacy reason so status and reasonCodes are never empty for an ineligible Driver.
 * Request-context codes are intentionally absent: they do not change standing eligibility.
 */
/** Canonical reasons an EXEMPTION must also suppress for each allow-listed legacy code. */
export const EXEMPTION_CANONICAL_REMOVALS: Readonly<
  Record<string, CanonicalEligibilityReasonCode[]>
> = {
  DRIVER_DOCUMENT_EXPIRED: ['IDENTITY_DOCUMENT_NOT_VERIFIED', 'DRIVING_LICENCE_EXPIRED'],
  DRIVER_DOCUMENT_EXPIRY_MISSING: ['IDENTITY_DOCUMENT_NOT_VERIFIED', 'DRIVING_LICENCE_EXPIRED'],
  VEHICLE_DOCUMENT_EXPIRED: [
    'VEHICLE_DOCUMENT_EXPIRED',
    'VEHICLE_INSURANCE_EXPIRED',
    'VEHICLE_INSPECTION_EXPIRED',
  ],
  VEHICLE_DOCUMENT_EXPIRY_MISSING: [
    'VEHICLE_DOCUMENT_EXPIRED',
    'VEHICLE_INSURANCE_EXPIRED',
    'VEHICLE_INSPECTION_EXPIRED',
  ],
  OPERATOR_LICENCE_EXPIRY_MISSING: ['OPERATOR_LICENCE_EXPIRED', 'OPERATOR_NOT_APPROVED'],
};

export const LEGACY_TO_CANONICAL: Readonly<Record<string, CanonicalEligibilityReasonCode[]>> = {
  USER_NOT_FOUND: ['USER_ACCOUNT_INACTIVE'],
  USER_NOT_DRIVER: ['DRIVER_ACCOUNT_INACTIVE'],
  USER_NOT_ACTIVE: ['USER_ACCOUNT_INACTIVE'],
  USER_SUSPENDED: ['USER_ACCOUNT_INACTIVE'],
  DRIVER_ACCOUNT_NOT_ACTIVE: ['DRIVER_ACCOUNT_INACTIVE'],
  DRIVER_REVERIFICATION_REQUIRED: ['PROFILE_REVERIFICATION_REQUIRED'],
  DRIVER_PROFILE_MISSING: ['REGISTRATION_INCOMPLETE'],
  DRIVER_PROFILE_DELETED: ['REGISTRATION_INCOMPLETE'],
  DRIVER_SUSPENDED: ['COMPLIANCE_RESTRICTION_ACTIVE'],
  DRIVER_BLOCKED: ['COMPLIANCE_RESTRICTION_ACTIVE'],
  DRIVER_MANUALLY_BLOCKED: ['COMPLIANCE_RESTRICTION_ACTIVE'],
  KYC_NOT_APPROVED: ['IDENTITY_DOCUMENT_NOT_VERIFIED'],
  DRIVER_DOCUMENTS_MISSING: ['IDENTITY_DOCUMENT_NOT_VERIFIED'],
  DRIVER_DOCUMENTS_PENDING: ['IDENTITY_DOCUMENT_NOT_VERIFIED'],
  DRIVER_DOCUMENTS_REJECTED: ['IDENTITY_DOCUMENT_NOT_VERIFIED'],
  DRIVER_DOCUMENT_EXPIRED: ['IDENTITY_DOCUMENT_NOT_VERIFIED'],
  DRIVER_DOCUMENT_EXPIRY_MISSING: ['IDENTITY_DOCUMENT_NOT_VERIFIED'],
  OPERATOR_ASSOCIATION_MISSING: ['DRIVER_OPERATOR_ASSOCIATION_INACTIVE'],
  OPERATOR_ASSOCIATION_PENDING: ['DRIVER_OPERATOR_ASSOCIATION_INACTIVE'],
  OPERATOR_ASSOCIATION_REJECTED: ['DRIVER_OPERATOR_ASSOCIATION_INACTIVE'],
  OPERATOR_ASSOCIATION_SUSPENDED: ['DRIVER_OPERATOR_ASSOCIATION_INACTIVE'],
  OPERATOR_ASSOCIATION_TERMINATION_REQUESTED: ['DRIVER_OPERATOR_ASSOCIATION_INACTIVE'],
  OPERATOR_ASSOCIATION_TERMINATED: ['DRIVER_OPERATOR_ASSOCIATION_INACTIVE'],
  OPERATOR_NOT_APPROVED: ['OPERATOR_NOT_APPROVED'],
  OPERATOR_SUSPENDED: ['OPERATOR_SUSPENDED'],
  OPERATOR_LICENCE_MISSING: ['OPERATOR_NOT_APPROVED'],
  OPERATOR_LICENCE_EXPIRED: ['OPERATOR_LICENCE_EXPIRED'],
  OPERATOR_LICENCE_EXPIRY_MISSING: ['OPERATOR_NOT_APPROVED'],
  VEHICLE_ASSIGNMENT_MISSING: ['DRIVER_VEHICLE_ASSIGNMENT_MISSING'],
  VEHICLE_ASSIGNMENT_NOT_ACTIVE: ['DRIVER_VEHICLE_ASSIGNMENT_INVALID'],
  ASSIGNMENT_CONFLICT: ['DRIVER_VEHICLE_ASSIGNMENT_INVALID'],
  VEHICLE_NOT_APPROVED: ['VEHICLE_NOT_APPROVED'],
  VEHICLE_SUSPENDED: ['VEHICLE_NOT_APPROVED'],
  VEHICLE_EXPIRED: ['VEHICLE_NOT_APPROVED'],
  VEHICLE_DEACTIVATED: ['VEHICLE_NOT_APPROVED'],
  VEHICLE_OPERATOR_MISMATCH: ['DRIVER_VEHICLE_ASSIGNMENT_INVALID'],
  VEHICLE_DOCUMENT_MISSING: ['VEHICLE_DOCUMENT_EXPIRED'],
  VEHICLE_DOCUMENT_PENDING: ['VEHICLE_DOCUMENT_EXPIRED'],
  VEHICLE_DOCUMENT_REJECTED: ['VEHICLE_DOCUMENT_EXPIRED'],
  VEHICLE_DOCUMENT_EXPIRED: ['VEHICLE_DOCUMENT_EXPIRED'],
  VEHICLE_DOCUMENT_EXPIRY_MISSING: ['VEHICLE_DOCUMENT_EXPIRED'],
};
