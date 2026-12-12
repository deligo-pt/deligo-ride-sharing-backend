import type { DriverEligibilityStatus, Prisma, VehicleType } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { AppError } from '../../utils/errors';
import { ACTIVE_DRIVER_RIDE_STATUSES } from '../ride/ride.constant';
import { MANDATORY_VEHICLE_DOCUMENT_CATEGORIES } from '../vehicle/vehicle.constant';
import { EXEMPTIBLE_REASON_CODES } from '../eligibility/eligibility.constant';
import {
  EXEMPTION_CANONICAL_REMOVALS,
  LEGACY_TO_CANONICAL,
  addCanonicalReason,
  canonicalReason,
  canonicalStatusFor,
  type CanonicalEligibilityReason,
  type CanonicalEligibilityReasonCode,
} from '../eligibility/eligibility.reason';
import {
  QUALIFICATION_DOCUMENT_TYPES,
  isQualificationType,
  qualificationProblem,
  type QualificationDocumentType,
} from '../driver-document/driver-document.qualification';
import {
  clearDriverDispatchState,
  hasDriverDispatchState,
  markDriverAvailable,
} from '../dispatch/dispatch.redis';
import { recordDispatchAudit, syncEligibilityDispatchState } from '../dispatch/dispatch.audit';

/**
 * THE definition of "may this driver be dispatched / accept a ride right now?".
 *
 * Every entry point (availability switch, candidate discovery, ride request, scheduled dispatch,
 * ride acceptance) asks this service. Redis only proposes candidates; this service, reading the
 * database, decides. Registration, account activation, KYC approval, a vehicle record or an
 * assignment are each necessary and none of them is sufficient on its own.
 *
 * Eligibility only governs NEW dispatch. A ride that is already running is never touched by it:
 * revoking eligibility stops further offers, it does not cancel the current ride.
 *
 * Driver–Operator associations: the Driver needs a live association (ACTIVE, or
 * TERMINATION_REQUESTED while the termination is pending) with an APPROVED Operator that has a
 * licence number and a valid licence. SUSPENDED associations and open/rejected/terminated ones are
 * not dispatchable. A pending termination request is reported as a warning, not a blocker.
 */

type Db = TransactionClient;

export type EligibilityScope =
  | 'USER'
  | 'DRIVER'
  | 'DOCUMENTS'
  | 'OPERATOR'
  | 'VEHICLE'
  | 'ASSIGNMENT'
  | 'REQUEST'
  | 'ACTIVE_RIDE';

/** Stable, machine-readable. Clients may switch on these; never rename one. */
const REASONS = {
  USER_NOT_FOUND: { scope: 'USER', message: 'User account not found' },
  USER_NOT_DRIVER: { scope: 'USER', message: 'User is not a driver' },
  USER_NOT_ACTIVE: { scope: 'USER', message: 'User account is not active' },
  USER_SUSPENDED: { scope: 'USER', message: 'User account is suspended' },
  DRIVER_PROFILE_MISSING: { scope: 'DRIVER', message: 'Driver profile does not exist' },
  DRIVER_PROFILE_DELETED: { scope: 'DRIVER', message: 'Driver profile has been deleted' },
  DRIVER_SUSPENDED: { scope: 'DRIVER', message: 'Driver is suspended' },
  DRIVER_BLOCKED: { scope: 'DRIVER', message: 'Driver is temporarily blocked' },
  DRIVER_MANUALLY_BLOCKED: {
    scope: 'DRIVER',
    message: 'Driver eligibility is blocked by an administrator',
  },
  KYC_NOT_APPROVED: { scope: 'DRIVER', message: 'Driver KYC verification is not approved' },
  DRIVER_DOCUMENTS_MISSING: {
    scope: 'DOCUMENTS',
    message: 'Required driver documents are missing',
  },
  DRIVER_DOCUMENTS_PENDING: {
    scope: 'DOCUMENTS',
    message: 'Driver documents are awaiting review',
  },
  DRIVER_DOCUMENTS_REJECTED: { scope: 'DOCUMENTS', message: 'Driver documents were rejected' },
  DRIVER_DOCUMENT_EXPIRED: {
    scope: 'DOCUMENTS',
    message: 'A required driver document has expired',
  },
  DRIVER_DOCUMENT_EXPIRY_MISSING: {
    scope: 'DOCUMENTS',
    message: 'A driver document that must carry an expiry date has none',
  },
  OPERATOR_ASSOCIATION_MISSING: {
    scope: 'OPERATOR',
    message: 'Driver has no active association with an Operator',
  },
  OPERATOR_ASSOCIATION_PENDING: {
    scope: 'OPERATOR',
    message: 'Driver association with an Operator is not active yet',
  },
  OPERATOR_ASSOCIATION_REJECTED: {
    scope: 'OPERATOR',
    message: 'The latest Driver association request was rejected',
  },
  OPERATOR_ASSOCIATION_SUSPENDED: {
    scope: 'OPERATOR',
    message: 'Driver association with the Operator is suspended',
  },
  OPERATOR_ASSOCIATION_TERMINATION_REQUESTED: {
    scope: 'OPERATOR',
    message: 'A termination request is pending for the Driver association',
  },
  OPERATOR_ASSOCIATION_TERMINATED: {
    scope: 'OPERATOR',
    message: 'Driver association with the Operator has ended',
  },
  OPERATOR_NOT_APPROVED: { scope: 'OPERATOR', message: 'Operator is not approved' },
  OPERATOR_SUSPENDED: { scope: 'OPERATOR', message: 'Operator is suspended' },
  OPERATOR_LICENCE_MISSING: {
    scope: 'OPERATOR',
    message: 'Operator has no IMT TVDE licence number on file',
  },
  OPERATOR_LICENCE_EXPIRED: { scope: 'OPERATOR', message: 'Operator licence has expired' },
  OPERATOR_LICENCE_EXPIRY_MISSING: {
    scope: 'OPERATOR',
    message: 'Operator licence has no expiry date on file',
  },
  VEHICLE_ASSIGNMENT_MISSING: {
    scope: 'ASSIGNMENT',
    message: 'Driver has no vehicle assigned',
  },
  VEHICLE_ASSIGNMENT_NOT_ACTIVE: {
    scope: 'ASSIGNMENT',
    message: 'Vehicle assignment is not active yet',
  },
  ASSIGNMENT_CONFLICT: {
    scope: 'ASSIGNMENT',
    message: 'Driver or vehicle has conflicting active assignments',
  },
  VEHICLE_NOT_APPROVED: { scope: 'VEHICLE', message: 'Assigned vehicle is not approved' },
  VEHICLE_SUSPENDED: { scope: 'VEHICLE', message: 'Assigned vehicle is suspended' },
  VEHICLE_EXPIRED: {
    scope: 'VEHICLE',
    message: 'Assigned vehicle has expired compliance evidence',
  },
  VEHICLE_DEACTIVATED: { scope: 'VEHICLE', message: 'Assigned vehicle is deactivated' },
  VEHICLE_OPERATOR_MISMATCH: {
    scope: 'VEHICLE',
    message: "Assigned vehicle does not belong to the driver's Operator",
  },
  VEHICLE_DOCUMENT_MISSING: {
    scope: 'VEHICLE',
    message: 'Required vehicle documents are missing',
  },
  VEHICLE_DOCUMENT_PENDING: {
    scope: 'VEHICLE',
    message: 'Required vehicle documents are awaiting review',
  },
  VEHICLE_DOCUMENT_REJECTED: {
    scope: 'VEHICLE',
    message: 'A required vehicle document was rejected',
  },
  VEHICLE_DOCUMENT_EXPIRED: {
    scope: 'VEHICLE',
    message: 'A required vehicle document has expired',
  },
  VEHICLE_DOCUMENT_EXPIRY_MISSING: {
    scope: 'VEHICLE',
    message: 'A vehicle document on file has no expiry date',
  },
  VEHICLE_TYPE_MISMATCH: {
    scope: 'REQUEST',
    message: "Driver's vehicle type does not match the requested ride type",
  },
  DRIVER_HAS_ACTIVE_RIDE: {
    scope: 'ACTIVE_RIDE',
    message: 'Driver is already on an active ride',
  },
} as const satisfies Record<string, { scope: EligibilityScope; message: string }>;

export type EligibilityReasonCode = keyof typeof REASONS;

export interface EligibilityReason {
  code: EligibilityReasonCode;
  scope: EligibilityScope;
  message: string;
}

export interface AppliedEligibilityOverride {
  id: string;
  kind: 'BLOCK' | 'EXEMPTION';
  reasonCodes: string[];
  reason: string;
  expiresAt: Date | null;
}

export interface EligibilityResult {
  driverUserId: string;
  /** null when the user has no driver profile. */
  driverProfileId: string | null;
  /** May this driver be offered / accept the ride (or go online) right now? */
  eligible: boolean;
  /**
   * Eligible apart from context: ignores an active ride and a vehicle type that does not fit one
   * particular request. This is the state that is recorded in the history.
   */
  qualified: boolean;
  /** The driver's own "I am online" switch. It is an intent, never proof of eligibility. */
  isAvailable: boolean;
  reasons: EligibilityReason[];
  /**
   * Gaps that do not block dispatch under the current policy but that someone should resolve
   * (e.g. a vehicle document without an expiry date). Same codes as `reasons`.
   */
  warnings: EligibilityReason[];
  /** Active manual overrides that changed this verdict. */
  appliedOverrides: AppliedEligibilityOverride[];
  /** Part 9 canonical status. */
  status: DriverEligibilityStatus;
  /** Canonical machine-readable reason codes. */
  reasonCodes: CanonicalEligibilityReasonCode[];
  /** Structured canonical reasons. */
  canonicalReasons: CanonicalEligibilityReason[];
  /** Time this verdict was calculated. */
  calculatedAt: Date;
}

export interface EligibilityPolicy {
  /**
   * A driver needs an ACTIVE association with an APPROVED Operator, and a vehicle owned by that
   * Operator. Off only in explicit development (see config.dispatch).
   */
  requireApprovedOperator: boolean;
  /** A vehicle with no registration/insurance document on file is not dispatchable. */
  requireVehicleDocuments: boolean;
  /** A vehicle document on file without an expiry date blocks dispatch (else it is a warning). */
  requireVehicleDocumentExpiry: boolean;
  /** An Operator without a licence expiry date blocks dispatch (else it is a warning). */
  requireOperatorLicenceExpiry: boolean;
}

export interface EligibilityOptions {
  /** The vehicle type the ride asks for. Omit to skip the match (availability, general search). */
  vehicleType?: VehicleType;
  /** Do not treat an already running ride as a reason (used when asking "is the driver qualified"). */
  ignoreActiveRide?: boolean;
  policy?: Partial<EligibilityPolicy>;
  /** Evaluation time, for expiry checks. */
  now?: Date;
}

export type EligibilityTriggerName =
  | 'AVAILABILITY_REQUEST'
  | 'DISPATCH_DISCOVERY'
  | 'SCHEDULED_DISPATCH'
  | 'RIDE_ACCEPTANCE'
  | 'RIDE_CLOSED'
  | 'MANUAL_CHECK'
  | 'KYC_REVIEW'
  | 'DOCUMENT_REVIEW'
  | 'ASSOCIATION_CHANGE'
  | 'OPERATOR_CHANGE'
  | 'VEHICLE_CHANGE'
  | 'ASSIGNMENT_CHANGE'
  | 'OVERRIDE_CHANGE'
  | 'USER_STATUS_CHANGE'
  | 'REGISTRATION_CHANGE'
  | 'CONTRACT_CHANGE'
  | 'DISPATCH_CHECK'
  | 'EXPIRY_SWEEP';

/** 403 carrying the structured reasons. `errorSources` of the response lists code + message. */
export class DriverNotEligibleError extends AppError {
  public readonly result: EligibilityResult;

  constructor(result: EligibilityResult) {
    super(
      'You are not eligible to take rides right now.',
      403,
      'DRIVER_NOT_ELIGIBLE',
      // Some rules exist only in the canonical vocabulary; never answer with an empty list.
      (result.reasons.length > 0 ? result.reasons : result.canonicalReasons).map((r) => ({
        path: r.code,
        message: r.message,
      })),
    );
    this.result = result;
  }
}

const snapshotSelect = {
  id: true,
  role: true,
  status: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  isDeleted: true,
  driverProfile: {
    select: {
      id: true,
      kycStatus: true,
      isDeleted: true,
      isAvailable: true,
      licenseNumber: true,
      licenseExpiresAt: true,
      dateOfBirth: true,
      nationality: true,
      nif: true,
      imtDriverRegistrationNumber: true,
      imtRegistrationExpiresAt: true,
      criminalRecordStatus: true,
      criminalRecordValidUntil: true,
      address: { select: { id: true } },
      registration: {
        select: { status: true, submittedAt: true, completedAt: true, method: true },
      },
      documentRecords: {
        where: { isCurrent: true },
        select: {
          type: true,
          status: true,
          issuedAt: true,
          expiresAt: true,
          reconciliationRequired: true,
        },
      },
      document: {
        select: {
          verificationStatus: true,
          drivingLicenseUrl: true,
          drivingLicenseExpiresAt: true,
          nationalIdUrl: true,
          nationalIdExpiresAt: true,
          driverSelfieUrl: true,
          proofOfAddressUrl: true,
          proofOfAddressExpiresAt: true,
          taxIdUrl: true,
          taxIdExpiresAt: true,
        },
      },
      // Every status is read so the verdict can distinguish an open invitation/request, a live
      // association and a closed one. The partial unique indexes keep the live set at one row.
      operatorAssociations: {
        orderBy: { updatedAt: 'desc' },
        select: {
          status: true,
          tvdeOperatorId: true,
          contractRequired: true,
          contractStatus: true,
          contractType: true,
          contractReference: true,
          contractStartDate: true,
          contractEndDate: true,
          contractSignedAt: true,
          previousStatus: true,
          tvdeOperator: {
            select: { status: true, imtLicenceNumber: true, licenceExpiresAt: true },
          },
        },
      },
      vehicleAssignments: {
        where: { status: { in: ['ACTIVE', 'PENDING', 'SUSPENDED'] } },
        select: {
          status: true,
          vehicle: {
            select: {
              approvalStatus: true,
              vehicleType: true,
              tvdeOperatorId: true,
              registrationDocumentUrl: true,
              registrationExpiryDate: true,
              insuranceDocumentUrl: true,
              insuranceExpiryDate: true,
              inspectionDocumentUrl: true,
              inspectionExpiryDate: true,
              tvdeRegistrationNumber: true,
              tvdeRegistrationExpiryDate: true,
              tvdeRegistrationEvidenceUrl: true,
              documents: {
                where: { isCurrent: true },
                select: {
                  id: true,
                  category: true,
                  status: true,
                  expiresAt: true,
                },
              },
              assignments: { where: { status: 'ACTIVE' }, select: { driverProfileId: true } },
            },
          },
        },
      },
      rides: {
        where: { status: { in: [...ACTIVE_DRIVER_RIDE_STATUSES] }, isDeleted: false },
        select: { id: true },
        take: 1,
      },
      eligibilityOverrides: {
        where: { status: 'ACTIVE' },
        select: {
          id: true,
          kind: true,
          reasonCodes: true,
          reason: true,
          startsAt: true,
          expiresAt: true,
        },
      },
    },
  },
} as const satisfies Prisma.UserSelect;

type Snapshot = Prisma.UserGetPayload<{ select: typeof snapshotSelect }>;

const currentPolicy = (override?: Partial<EligibilityPolicy>): EligibilityPolicy => ({
  requireApprovedOperator: config.dispatch.requireApprovedOperator,
  requireVehicleDocuments: config.dispatch.requireVehicleDocuments,
  requireVehicleDocumentExpiry: config.dispatch.requireVehicleDocumentExpiry,
  requireOperatorLicenceExpiry: config.dispatch.requireOperatorLicenceExpiry,
  ...override,
});

const isExpired = (date: Date | null | undefined, now: Date): boolean =>
  date !== null && date !== undefined && date.getTime() <= now.getTime();

const reason = (code: EligibilityReasonCode, detail?: string): EligibilityReason => ({
  code,
  scope: REASONS[code].scope,
  message: detail ? `${REASONS[code].message}: ${detail}` : REASONS[code].message,
});

const STANDING_SCOPES: ReadonlySet<EligibilityScope> = new Set<EligibilityScope>([
  'USER',
  'DRIVER',
  'DOCUMENTS',
  'OPERATOR',
  'VEHICLE',
  'ASSIGNMENT',
]);

/**
 * Where an expiry date is required. This is policy EVIDENCE, not legal advice:
 *  - MANDATORY: the product already requires the date (REQUIRED_KYC_DOCUMENTS marks the driving
 *    licence `requiresExpiry: true`), so a missing date blocks dispatch.
 *  - OPTIONAL: the model has an expiry column but nothing requires it; enforced when it is set.
 *  - NOT_APPLICABLE: the document has no expiry column.
 *  - UNRESOLVED: expiry is plausible but no rule in the repository says it is required. Enforced
 *    when set; a missing date is surfaced as a warning and blocks only if the matching
 *    REQUIRE_*_EXPIRY_FOR_DISPATCH flag is turned on. Needs Portugal-qualified compliance review.
 */
export const DOCUMENT_EXPIRY_POLICY = {
  driver: {
    drivingLicence: 'MANDATORY',
    nationalId: 'OPTIONAL',
    proofOfAddress: 'OPTIONAL', // KYC asks for "not older than 3 months": a recency rule, not enforced
    taxId: 'OPTIONAL',
    selfie: 'NOT_APPLICABLE',
  },
  vehicle: { registration: 'UNRESOLVED', insurance: 'UNRESOLVED' },
  operator: { licence: 'UNRESOLVED' },
} as const;

/** Reasons that block dispatch, and gaps that are reported without blocking. */
interface Findings {
  reasons: EligibilityReason[];
  warnings: EligibilityReason[];
}

/** Records a gap as a blocking reason, or as a warning when the policy does not block on it. */
const gap = (
  findings: Findings,
  blocking: boolean,
  code: EligibilityReasonCode,
  detail?: string,
): void => {
  (blocking ? findings.reasons : findings.warnings).push(reason(code, detail));
};

const evaluateDocuments = (
  findings: Findings,
  document: NonNullable<NonNullable<Snapshot['driverProfile']>['document']> | null,
  licenseExpiresAt: Date | null,
  now: Date,
): void => {
  const { reasons } = findings;
  if (!document) {
    reasons.push(reason('DRIVER_DOCUMENTS_MISSING', 'no documents submitted'));
    return;
  }

  const missing = (
    [
      [document.drivingLicenseUrl, 'driving licence'],
      [document.nationalIdUrl, 'national ID'],
      [document.driverSelfieUrl, 'selfie'],
      [document.proofOfAddressUrl, 'proof of address'],
      [document.taxIdUrl, 'tax ID'],
    ] as const
  )
    .filter(([url]) => !url)
    .map(([, label]) => label);
  if (missing.length > 0) reasons.push(reason('DRIVER_DOCUMENTS_MISSING', missing.join(', ')));

  switch (document.verificationStatus) {
    case 'APPROVED':
      break;
    case 'PENDING':
      reasons.push(reason('DRIVER_DOCUMENTS_PENDING'));
      break;
    case 'REJECTED':
      reasons.push(reason('DRIVER_DOCUMENTS_REJECTED'));
      break;
    case 'SUSPENDED':
      reasons.push(reason('DRIVER_SUSPENDED'));
      break;
    case 'TEMPORARILY_BLOCKED':
      reasons.push(reason('DRIVER_BLOCKED'));
      break;
  }

  // The driving licence date lives on the document and (older rows) on the profile.
  const licenceDates = [document.drivingLicenseExpiresAt, licenseExpiresAt].filter(
    (date): date is Date => date !== null,
  );
  if (DOCUMENT_EXPIRY_POLICY.driver.drivingLicence === 'MANDATORY' && licenceDates.length === 0) {
    reasons.push(reason('DRIVER_DOCUMENT_EXPIRY_MISSING', 'driving licence'));
  }

  const expired = [
    ...licenceDates.map((date) => [date, 'driving licence'] as const),
    [document.nationalIdExpiresAt, 'national ID'] as const,
    [document.proofOfAddressExpiresAt, 'proof of address'] as const,
    [document.taxIdExpiresAt, 'tax ID'] as const,
  ]
    .filter(([date]) => isExpired(date, now))
    .map(([, label]) => label);
  if (expired.length > 0) {
    reasons.push(reason('DRIVER_DOCUMENT_EXPIRED', [...new Set(expired)].join(', ')));
  }
};

const evaluateOperator = (
  findings: Findings,
  associations: NonNullable<Snapshot['driverProfile']>['operatorAssociations'],
  policy: EligibilityPolicy,
  now: Date,
): string | null => {
  const { reasons } = findings;
  const live = associations.find(
    (a) =>
      a.status === 'ACTIVE' || a.status === 'SUSPENDED' || a.status === 'TERMINATION_REQUESTED',
  );

  if (!live) {
    const open = associations.some(
      (a) =>
        a.status === 'PENDING' ||
        a.status === 'INVITED' ||
        a.status === 'PENDING_ACCEPTANCE' ||
        a.status === 'PENDING_REVIEW',
    );

    if (open) {
      reasons.push(reason('OPERATOR_ASSOCIATION_PENDING'));
    } else {
      const latestClosed = associations.find(
        (a) => a.status === 'REJECTED' || a.status === 'TERMINATED',
      );
      if (latestClosed?.status === 'REJECTED') {
        reasons.push(reason('OPERATOR_ASSOCIATION_REJECTED'));
      } else if (latestClosed) {
        reasons.push(reason('OPERATOR_ASSOCIATION_TERMINATED'));
      } else {
        reasons.push(reason('OPERATOR_ASSOCIATION_MISSING'));
      }
    }
    return null;
  }

  if (live.status === 'SUSPENDED') {
    reasons.push(reason('OPERATOR_ASSOCIATION_SUSPENDED'));
    return live.tvdeOperatorId;
  }

  // A requested termination is not final: the association remains operational until the other
  // party (or an administrator) confirms it. The UI is told about it as a warning, not a blocker.
  if (live.status === 'TERMINATION_REQUESTED') {
    findings.warnings.push(reason('OPERATOR_ASSOCIATION_TERMINATION_REQUESTED'));
  }

  switch (live.tvdeOperator.status) {
    case 'APPROVED': {
      const { imtLicenceNumber, licenceExpiresAt } = live.tvdeOperator;
      if (!imtLicenceNumber) {
        reasons.push(reason('OPERATOR_LICENCE_MISSING'));
      } else if (licenceExpiresAt === null) {
        gap(findings, policy.requireOperatorLicenceExpiry, 'OPERATOR_LICENCE_EXPIRY_MISSING');
      } else if (isExpired(licenceExpiresAt, now)) {
        reasons.push(reason('OPERATOR_LICENCE_EXPIRED'));
      }
      break;
    }
    case 'SUSPENDED':
      reasons.push(reason('OPERATOR_SUSPENDED'));
      break;
    default:
      reasons.push(reason('OPERATOR_NOT_APPROVED'));
  }
  return live.tvdeOperatorId;
};

const evaluateVehicle = (
  findings: Findings,
  profileId: string,
  assignments: NonNullable<Snapshot['driverProfile']>['vehicleAssignments'],
  operatorId: string | null,
  policy: EligibilityPolicy,
  options: EligibilityOptions,
  now: Date,
): void => {
  const { reasons } = findings;
  const active = assignments.filter((a) => a.status === 'ACTIVE');

  if (active.length === 0) {
    reasons.push(
      assignments.length > 0
        ? reason('VEHICLE_ASSIGNMENT_NOT_ACTIVE')
        : reason('VEHICLE_ASSIGNMENT_MISSING'),
    );
    return;
  }

  const [assignment] = active;
  const { vehicle } = assignment;

  const sharedWithOthers = vehicle.assignments.some((a) => a.driverProfileId !== profileId);
  if (active.length > 1 || sharedWithOthers) reasons.push(reason('ASSIGNMENT_CONFLICT'));

  switch (vehicle.approvalStatus) {
    case 'APPROVED':
      break;
    case 'SUSPENDED':
      reasons.push(reason('VEHICLE_SUSPENDED'));
      break;
    case 'EXPIRED':
      reasons.push(reason('VEHICLE_EXPIRED'));
      break;
    case 'DEACTIVATED':
      reasons.push(reason('VEHICLE_DEACTIVATED'));
      break;
    default:
      reasons.push(reason('VEHICLE_NOT_APPROVED'));
  }

  if (policy.requireApprovedOperator) {
    if (vehicle.tvdeOperatorId === null) {
      reasons.push(reason('VEHICLE_OPERATOR_MISMATCH', 'vehicle has no Operator'));
    } else if (operatorId !== null && vehicle.tvdeOperatorId !== operatorId) {
      reasons.push(reason('VEHICLE_OPERATOR_MISMATCH'));
    }
  }

  const currentDocuments = vehicle.documents;
  const usesDocumentModel = currentDocuments.length > 0;
  if (usesDocumentModel) {
    const categories = MANDATORY_VEHICLE_DOCUMENT_CATEGORIES;

    const byCategory = new Map(
      currentDocuments.map((document) => [document.category, document] as const),
    );

    const missing = categories.filter((category) => !byCategory.has(category));
    if (policy.requireVehicleDocuments && missing.length > 0) {
      reasons.push(reason('VEHICLE_DOCUMENT_MISSING', missing.join(', ')));
    }

    const rejected = categories.filter((category) => {
      const status = byCategory.get(category)?.status;
      return status === 'REJECTED' || status === 'RESUBMISSION_REQUIRED';
    });
    if (rejected.length > 0) {
      reasons.push(reason('VEHICLE_DOCUMENT_REJECTED', rejected.join(', ')));
    }

    const pending = categories.filter((category) => {
      const status = byCategory.get(category)?.status;
      return status === 'SUBMITTED' || status === 'UNDER_REVIEW';
    });
    if (pending.length > 0) {
      reasons.push(reason('VEHICLE_DOCUMENT_PENDING', pending.join(', ')));
    }

    const summaryExpired = [
      [vehicle.registrationExpiryDate, 'registration'],
      [vehicle.insuranceExpiryDate, 'insurance'],
      [vehicle.inspectionExpiryDate, 'inspection'],
      [vehicle.tvdeRegistrationExpiryDate, 'TVDE registration'],
    ]
      .filter(([expiry]) => isExpired(expiry as Date | null, now))
      .map(([, label]) => label as string);

    const expired = categories
      .filter((category) => isExpired(byCategory.get(category)?.expiresAt, now))
      .map((category) => category);
    if (expired.length > 0 || summaryExpired.length > 0) {
      reasons.push(
        reason(
          'VEHICLE_DOCUMENT_EXPIRED',
          [...new Set([...expired, ...summaryExpired])].join(', '),
        ),
      );
    }

    const noExpiry = categories
      .filter((category) => {
        const document = byCategory.get(category);
        return document !== undefined && document.expiresAt === null;
      })
      .map((category) => category);
    if (noExpiry.length > 0) {
      gap(
        findings,
        policy.requireVehicleDocumentExpiry,
        'VEHICLE_DOCUMENT_EXPIRY_MISSING',
        noExpiry.join(', '),
      );
    }

  } else {
    // Legacy vehicles without VehicleDocument rows keep the pre-Part-7 fallback.
    const documents = [
      ['registration', vehicle.registrationDocumentUrl, vehicle.registrationExpiryDate],
      ['insurance', vehicle.insuranceDocumentUrl, vehicle.insuranceExpiryDate],
      ['inspection', vehicle.inspectionDocumentUrl, vehicle.inspectionExpiryDate],
    ] as const;

    const expired = documents
      .filter(([, , expiry]) => isExpired(expiry, now))
      .map(([label]) => label);
    if (expired.length > 0) reasons.push(reason('VEHICLE_DOCUMENT_EXPIRED', expired.join(', ')));

    // A document on file without an expiry date is never passed over silently: it is a reason when
    // the policy requires the date, a warning otherwise.
    const noExpiry = (
      [
        ['registration', vehicle.registrationDocumentUrl, vehicle.registrationExpiryDate],
        ['insurance', vehicle.insuranceDocumentUrl, vehicle.insuranceExpiryDate],
      ] as const
    )
      .filter(([, url, expiry]) => url && expiry === null)
      .map(([label]) => label);
    if (noExpiry.length > 0) {
      gap(
        findings,
        policy.requireVehicleDocumentExpiry,
        'VEHICLE_DOCUMENT_EXPIRY_MISSING',
        noExpiry.join(', '),
      );
    }

    if (policy.requireVehicleDocuments) {
      const missing = (
        [
          ['registration', vehicle.registrationDocumentUrl],
          ['insurance', vehicle.insuranceDocumentUrl],
          ['TVDE registration', vehicle.tvdeRegistrationEvidenceUrl],
        ] as const
      )
        .filter(([, url]) => !url)
        .map(([label]) => label);
      if (missing.length > 0) reasons.push(reason('VEHICLE_DOCUMENT_MISSING', missing.join(', ')));
    }

    if (isExpired(vehicle.tvdeRegistrationExpiryDate, now)) {
      reasons.push(reason('VEHICLE_DOCUMENT_EXPIRED', 'TVDE registration'));
    }
  }

  if (options.vehicleType !== undefined && vehicle.vehicleType !== options.vehicleType) {
    reasons.push(reason('VEHICLE_TYPE_MISMATCH'));
  }
};

const EXEMPTIBLE = new Set<string>(EXEMPTIBLE_REASON_CODES);

const hasText = (value: string | null | undefined): boolean =>
  typeof value === 'string' && value.trim().length > 0;

const CANONICAL_DOCUMENT_TYPES = [
  'DRIVING_LICENCE',
  'IDENTITY_DOCUMENT',
  'DRIVER_SELFIE',
  'PROOF_OF_ADDRESS',
  'TAX_ID',
  'GROUP_2',
  'CMTVDE',
] as const;

const QUALIFICATION_REASON = {
  GROUP_2: 'GROUP_2_QUALIFICATION_INVALID',
  CMTVDE: 'CMTVDE_CERTIFICATE_INVALID',
} as const satisfies Record<QualificationDocumentType, CanonicalEligibilityReasonCode>;

/** Documents a vehicle must hold before anyone may be dispatched in it. */
const missingVehicleEvidence = (
  vehicle: NonNullable<Snapshot['driverProfile']>['vehicleAssignments'][number]['vehicle'],
): string[] => {
  if (vehicle.documents.length > 0) {
    const onFile = new Set(vehicle.documents.map((document) => document.category));
    return MANDATORY_VEHICLE_DOCUMENT_CATEGORIES.filter((category) => !onFile.has(category));
  }
  // Vehicles from before the document model keep their evidence in URL columns.
  return (
    [
      ['VEHICLE_REGISTRATION_CERTIFICATE', vehicle.registrationDocumentUrl],
      ['INSURANCE_CERTIFICATE', vehicle.insuranceDocumentUrl],
      ['PERIODIC_INSPECTION_CERTIFICATE', vehicle.inspectionDocumentUrl],
      ['TVDE_REGISTRATION_EVIDENCE', vehicle.tvdeRegistrationEvidenceUrl],
    ] as const
  )
    .filter(([, url]) => !url)
    .map(([category]) => category);
};

/**
 * Part 9 canonical layer. It keeps the existing detailed engine output and adds the central status
 * and reason vocabulary required by the platform contract.
 */
const buildCanonicalReasons = (
  snapshot: Snapshot | undefined,
  profile: NonNullable<Snapshot['driverProfile']> | null,
  legacyReasons: readonly EligibilityReason[],
  now: Date,
  policy: EligibilityPolicy,
): CanonicalEligibilityReason[] => {
  const reasons = new Map<CanonicalEligibilityReasonCode, CanonicalEligibilityReason>();
  const add = (
    code: CanonicalEligibilityReasonCode,
    severity?: 'BLOCKING' | 'REVIEW' | 'TEMPORARY',
    detail?: string,
  ): void => addCanonicalReason(reasons, canonicalReason(code, { severity, detail }));

  for (const legacy of legacyReasons) {
    if (!STANDING_SCOPES.has(legacy.scope)) continue;
    for (const code of LEGACY_TO_CANONICAL[legacy.code] ?? []) {
      let severity: 'BLOCKING' | 'REVIEW' | 'TEMPORARY' | undefined;
      if (code === 'IDENTITY_DOCUMENT_NOT_VERIFIED') {
        severity =
          legacy.code === 'DRIVER_DOCUMENTS_REJECTED' || legacy.code === 'DRIVER_DOCUMENT_EXPIRED'
            ? 'BLOCKING'
            : 'REVIEW';
      }
      if (code === 'COMPLIANCE_RESTRICTION_ACTIVE') {
        severity =
          legacy.code === 'DRIVER_BLOCKED' || legacy.code === 'DRIVER_MANUALLY_BLOCKED'
            ? 'TEMPORARY'
            : 'BLOCKING';
      }
      if (code === 'DRIVER_OPERATOR_ASSOCIATION_INACTIVE') {
        severity =
          legacy.code === 'OPERATOR_ASSOCIATION_PENDING' ||
          legacy.code === 'OPERATOR_ASSOCIATION_MISSING'
            ? 'REVIEW'
            : 'BLOCKING';
      }
      add(code, severity, legacy.message);
    }
  }

  if (!snapshot) {
    add('DRIVER_ACCOUNT_INACTIVE', 'BLOCKING');
    return [...reasons.values()];
  }

  if (snapshot.role !== 'DRIVER' || snapshot.status !== 'ACTIVE' || snapshot.isDeleted) {
    add('DRIVER_ACCOUNT_INACTIVE', 'BLOCKING');
  }

  if (!profile) {
    add('REGISTRATION_INCOMPLETE', 'BLOCKING');
    return [...reasons.values()];
  }

  // Registration and required personal information. Legacy Drivers without a registration row use
  // the profile/account data path; the registration contract applies when the flow created a row.
  if (profile.registration) {
    if (profile.registration.status !== 'COMPLETED') {
      add('REGISTRATION_INCOMPLETE', 'REVIEW');
    }
    const personalMissing =
      !hasText(snapshot.firstName) ||
      !hasText(snapshot.lastName) ||
      !hasText(snapshot.email) ||
      !hasText(snapshot.phone) ||
      profile.dateOfBirth === null ||
      !hasText(profile.nationality) ||
      !hasText(profile.nif) ||
      profile.address === null;
    if (personalMissing) add('PERSONAL_INFORMATION_MISSING', 'REVIEW');
  }

  // Identity and documents.
  if (!profile.document) {
    add('IDENTITY_DOCUMENT_NOT_VERIFIED', 'REVIEW');
  } else {
    switch (profile.document.verificationStatus) {
      case 'APPROVED':
        break;
      case 'PENDING':
        add('IDENTITY_DOCUMENT_NOT_VERIFIED', 'REVIEW');
        break;
      case 'REJECTED':
        add('IDENTITY_DOCUMENT_NOT_VERIFIED', 'BLOCKING');
        break;
      case 'SUSPENDED':
        add('COMPLIANCE_RESTRICTION_ACTIVE', 'BLOCKING');
        break;
      case 'TEMPORARILY_BLOCKED':
        add('COMPLIANCE_RESTRICTION_ACTIVE', 'TEMPORARY');
        break;
    }
    const missingIdentityFields = [
      ['driving licence', profile.document.drivingLicenseUrl],
      ['national identity document', profile.document.nationalIdUrl],
      ['driver selfie', profile.document.driverSelfieUrl],
      ['proof of address', profile.document.proofOfAddressUrl],
      ['tax ID', profile.document.taxIdUrl],
    ]
      .filter(([, value]) => !value)
      .map(([label]) => label);
    if (missingIdentityFields.length > 0) {
      add('IDENTITY_DOCUMENT_NOT_VERIFIED', 'REVIEW', missingIdentityFields.join(', '));
    }
  }

  // A Driver who only has qualification certificates as versioned records still has their identity
  // documents on the legacy row.
  if (profile.documentRecords.some((row) => !isQualificationType(row.type))) {
    for (const type of CANONICAL_DOCUMENT_TYPES) {
      if (isQualificationType(type)) continue;
      const record = profile.documentRecords.find((row) => row.type === type);
      if (!record) {
        add('IDENTITY_DOCUMENT_NOT_VERIFIED', 'REVIEW', type);
        continue;
      }
      if (record.reconciliationRequired) {
        add('IDENTITY_DOCUMENT_NOT_VERIFIED', 'REVIEW', `${type} reconciliation required`);
        continue;
      }
      if (record.status !== 'VERIFIED') {
        const blocking =
          record.status === 'REJECTED' ||
          record.status === 'RESUBMISSION_REQUIRED' ||
          record.status === 'EXPIRED';
        if (type === 'DRIVING_LICENCE' && blocking) {
          add('DRIVING_LICENCE_EXPIRED', 'BLOCKING', `document is ${record.status}`);
        } else {
          add('IDENTITY_DOCUMENT_NOT_VERIFIED', blocking ? 'BLOCKING' : 'REVIEW', type);
        }
        continue;
      }
      if (isExpired(record.expiresAt, now)) {
        if (type === 'DRIVING_LICENCE') add('DRIVING_LICENCE_EXPIRED', 'BLOCKING');
        else add('IDENTITY_DOCUMENT_NOT_VERIFIED', 'BLOCKING', `${type} expired`);
      }
    }
  }

  // Professional qualifications. Group 2 and CMTVDE/CMT are each a verified certificate with an
  // issue and an expiry date; the IMT TVDE registration is a number plus an Admin-verified expiry.
  if (!hasText(profile.licenseNumber)) {
    add('GROUP_2_QUALIFICATION_INVALID', 'BLOCKING', 'licenseNumber is missing');
  }
  for (const type of QUALIFICATION_DOCUMENT_TYPES) {
    const problem = qualificationProblem(profile.documentRecords, type, now);
    if (problem) add(QUALIFICATION_REASON[type], 'BLOCKING', problem);
  }
  const licenceExpiry = profile.document?.drivingLicenseExpiresAt ?? profile.licenseExpiresAt;
  if (licenceExpiry === null) {
    add('DRIVING_LICENCE_EXPIRED', 'BLOCKING', 'no expiry date on file');
  } else if (isExpired(licenceExpiry, now)) {
    add('DRIVING_LICENCE_EXPIRED', 'BLOCKING');
  }
  if (!hasText(profile.imtDriverRegistrationNumber)) {
    add('IMT_REGISTRATION_INVALID', 'BLOCKING', 'IMT registration number is missing');
  } else if (profile.imtRegistrationExpiresAt === null) {
    add('IMT_REGISTRATION_INVALID', 'BLOCKING', 'IMT registration expiry has not been verified');
  } else if (isExpired(profile.imtRegistrationExpiresAt, now)) {
    add('IMT_REGISTRATION_INVALID', 'BLOCKING');
  }

  // Criminal-record / equivalent check. An Admin records the outcome; until then it is unverified.
  // NOT_REQUIRED is the explicit way to say a market does not ask for it.
  const criminalStatus = profile.criminalRecordStatus;
  if (
    criminalStatus === null ||
    criminalStatus === 'PENDING' ||
    (criminalStatus === 'VALID' && profile.criminalRecordValidUntil === null)
  ) {
    add('CRIMINAL_RECORD_CHECK_REQUIRED', 'REVIEW');
  } else if (
    criminalStatus === 'EXPIRED' ||
    criminalStatus === 'REJECTED' ||
    (criminalStatus === 'VALID' && isExpired(profile.criminalRecordValidUntil, now))
  ) {
    add('CRIMINAL_RECORD_CHECK_REQUIRED', 'BLOCKING');
  }

  // Operator, association and contract.
  const liveAssociation = profile.operatorAssociations.find(
    (association) =>
      association.status === 'ACTIVE' ||
      association.status === 'SUSPENDED' ||
      association.status === 'TERMINATION_REQUESTED',
  );
  if (policy.requireApprovedOperator) {
    if (!liveAssociation) {
      add('DRIVER_OPERATOR_ASSOCIATION_INACTIVE', 'BLOCKING');
    } else {
      if (liveAssociation.status === 'SUSPENDED') {
        add('DRIVER_OPERATOR_ASSOCIATION_INACTIVE', 'BLOCKING');
      }
      switch (liveAssociation.tvdeOperator.status) {
        case 'APPROVED':
          break;
        case 'SUSPENDED':
          add('OPERATOR_SUSPENDED', 'BLOCKING');
          break;
        default:
          add('OPERATOR_NOT_APPROVED', 'BLOCKING');
      }
      if (liveAssociation.tvdeOperator.licenceExpiresAt !== null) {
        if (isExpired(liveAssociation.tvdeOperator.licenceExpiresAt, now)) {
          add('OPERATOR_LICENCE_EXPIRED', 'BLOCKING');
        }
      }
      if (liveAssociation.contractRequired) {
        if (liveAssociation.contractStatus === 'NOT_PROVIDED') {
          add('CONTRACT_MISSING', 'BLOCKING');
        } else if (
          liveAssociation.contractStatus === 'EXPIRED' ||
          liveAssociation.contractStatus === 'TERMINATED'
        ) {
          add('CONTRACT_EXPIRED', 'BLOCKING');
        } else if (
          liveAssociation.contractEndDate !== null &&
          isExpired(liveAssociation.contractEndDate, now)
        ) {
          add('CONTRACT_EXPIRED', 'BLOCKING');
        } else if (
          liveAssociation.contractStatus === 'DRAFT' ||
          liveAssociation.contractStatus === 'PENDING_SIGNATURE'
        ) {
          add('CONTRACT_MISSING', 'BLOCKING', `contract is ${liveAssociation.contractStatus}`);
        }
      }
    }
  }

  // Vehicle and assignment.
  let missingEvidence: string[] = [];
  const activeAssignments = profile.vehicleAssignments.filter(
    (assignment) => assignment.status === 'ACTIVE',
  );
  if (activeAssignments.length === 0) {
    add('DRIVER_VEHICLE_ASSIGNMENT_MISSING', 'BLOCKING');
  } else {
    const assignment = activeAssignments[0];
    const vehicle = assignment.vehicle;
    missingEvidence = missingVehicleEvidence(vehicle);
    if (vehicle.approvalStatus !== 'APPROVED') add('VEHICLE_NOT_APPROVED', 'BLOCKING');
    if (vehicle.insuranceExpiryDate !== null && isExpired(vehicle.insuranceExpiryDate, now)) {
      add('VEHICLE_INSURANCE_EXPIRED', 'BLOCKING');
    }
    if (vehicle.inspectionExpiryDate !== null && isExpired(vehicle.inspectionExpiryDate, now)) {
      add('VEHICLE_INSPECTION_EXPIRED', 'BLOCKING');
    }
    if (vehicle.registrationExpiryDate !== null && isExpired(vehicle.registrationExpiryDate, now)) {
      add('VEHICLE_DOCUMENT_EXPIRED', 'BLOCKING', 'registration');
    }
    if (
      vehicle.tvdeRegistrationExpiryDate !== null &&
      isExpired(vehicle.tvdeRegistrationExpiryDate, now)
    ) {
      add('VEHICLE_DOCUMENT_EXPIRED', 'BLOCKING', 'TVDE registration');
    }
    if (
      vehicle.documents.some(
        (document) =>
          document.status === 'EXPIRED' ||
          document.status === 'REJECTED' ||
          document.status === 'RESUBMISSION_REQUIRED',
      )
    ) {
      add('VEHICLE_DOCUMENT_EXPIRED', 'BLOCKING');
    }
    if (
      liveAssociation &&
      vehicle.tvdeOperatorId !== null &&
      vehicle.tvdeOperatorId !== liveAssociation.tvdeOperatorId
    ) {
      add('DRIVER_VEHICLE_ASSIGNMENT_INVALID', 'BLOCKING', 'Vehicle belongs to another Operator');
    }
    if (
      activeAssignments.length > 1 ||
      vehicle.assignments.some((row) => row.driverProfileId !== profile.id)
    ) {
      add('DRIVER_VEHICLE_ASSIGNMENT_INVALID', 'BLOCKING', 'conflicting active assignment');
    }
  }

  // Active overrides are applied last so they can also suppress canonical checks derived directly
  // from the underlying data.
  for (const override of profile.eligibilityOverrides) {
    if (!isOverrideActive(override, now)) continue;
    if (override.kind === 'BLOCK') {
      add('COMPLIANCE_RESTRICTION_ACTIVE', 'TEMPORARY', override.reason);
      continue;
    }
    for (const exempted of override.reasonCodes) {
      for (const canonical of EXEMPTION_CANONICAL_REMOVALS[exempted] ??
        LEGACY_TO_CANONICAL[exempted] ??
        []) {
        reasons.delete(canonical);
      }
    }
  }

  // Added after the overrides: an exemption covers a lapsed date, never a document that was
  // never provided.
  if (missingEvidence.length > 0) {
    add('VEHICLE_DOCUMENT_EXPIRED', 'BLOCKING', `missing ${missingEvidence.join(', ')}`);
  }

  return [...reasons.values()];
};

const isOverrideActive = (
  override: { startsAt: Date; expiresAt: Date | null },
  now: Date,
): boolean =>
  override.startsAt.getTime() <= now.getTime() &&
  (override.expiresAt === null || override.expiresAt.getTime() > now.getTime());

/** Pure: turns what the database holds into a verdict. */
const evaluateSnapshot = (
  driverUserId: string,
  snapshot: Snapshot | undefined,
  options: EligibilityOptions,
): EligibilityResult => {
  const policy = currentPolicy(options.policy);
  const now = options.now ?? new Date();
  const findings: Findings = { reasons: [], warnings: [] };
  const { reasons } = findings;
  const profile = snapshot?.driverProfile ?? null;
  const appliedOverrides: AppliedEligibilityOverride[] = [];

  if (!snapshot) {
    reasons.push(reason('USER_NOT_FOUND'));
  } else {
    if (snapshot.role !== 'DRIVER') reasons.push(reason('USER_NOT_DRIVER'));
    if (snapshot.status === 'SUSPENDED') reasons.push(reason('USER_SUSPENDED'));
    else if (snapshot.status !== 'ACTIVE') reasons.push(reason('USER_NOT_ACTIVE'));

    if (!profile) {
      reasons.push(reason('DRIVER_PROFILE_MISSING'));
    } else if (profile.isDeleted) {
      reasons.push(reason('DRIVER_PROFILE_DELETED'));
    } else {
      if (profile.kycStatus === 'SUSPENDED') reasons.push(reason('DRIVER_SUSPENDED'));
      else if (profile.kycStatus !== 'APPROVED') reasons.push(reason('KYC_NOT_APPROVED'));

      evaluateDocuments(findings, profile.document, profile.licenseExpiresAt, now);

      const operatorId = policy.requireApprovedOperator
        ? evaluateOperator(findings, profile.operatorAssociations, policy, now)
        : null;

      evaluateVehicle(
        findings,
        profile.id,
        profile.vehicleAssignments,
        operatorId,
        policy,
        options,
        now,
      );

      if (!options.ignoreActiveRide && profile.rides.length > 0) {
        reasons.push(reason('DRIVER_HAS_ACTIVE_RIDE'));
      }

      for (const override of profile.eligibilityOverrides) {
        if (!isOverrideActive(override, now)) continue;

        if (override.kind === 'BLOCK') {
          appliedOverrides.push({
            id: override.id,
            kind: override.kind,
            reasonCodes: [],
            reason: override.reason,
            expiresAt: override.expiresAt,
          });
          reasons.push(reason('DRIVER_MANUALLY_BLOCKED', override.reason));
          continue;
        }

        const exemptible = override.reasonCodes.filter((code) => EXEMPTIBLE.has(code));
        if (exemptible.length === 0) continue;
        appliedOverrides.push({
          id: override.id,
          kind: override.kind,
          reasonCodes: exemptible,
          reason: override.reason,
          expiresAt: override.expiresAt,
        });
        for (let index = reasons.length - 1; index >= 0; index -= 1) {
          if (exemptible.includes(reasons[index].code)) reasons.splice(index, 1);
        }
      }
    }
  }

  // The same code can arise from two sources (e.g. a suspended KYC and a suspended document).
  const unique = (list: EligibilityReason[]): EligibilityReason[] =>
    list.filter((r, i) => list.findIndex((o) => o.code === r.code) === i);
  const uniqueReasons = unique(reasons);
  const canonicalReasons = buildCanonicalReasons(snapshot, profile, uniqueReasons, now, policy);
  const status = canonicalStatusFor(canonicalReasons);

  return {
    driverUserId,
    driverProfileId: profile?.id ?? null,
    eligible: uniqueReasons.length === 0 && status === 'ELIGIBLE',
    qualified: status === 'ELIGIBLE',
    isAvailable: profile?.isAvailable ?? false,
    reasons: uniqueReasons,
    warnings: unique(findings.warnings),
    appliedOverrides,
    status,
    reasonCodes: canonicalReasons.map((reason) => reason.code),
    canonicalReasons,
    calculatedAt: now,
  };
};

/** Evaluates many drivers with ONE database round trip. Missing users get USER_NOT_FOUND. */
const evaluate = async (
  db: Db,
  driverUserIds: readonly string[],
  options: EligibilityOptions = {},
): Promise<Map<string, EligibilityResult>> => {
  const ids = [...new Set(driverUserIds)];
  const results = new Map<string, EligibilityResult>();
  if (ids.length === 0) return results;

  const snapshots = await db.user.findMany({
    where: { id: { in: ids } },
    select: snapshotSelect,
  });
  const byId = new Map(snapshots.map((s) => [s.id, s]));

  for (const id of ids) results.set(id, evaluateSnapshot(id, byId.get(id), options));
  return results;
};

const evaluateOne = async (
  db: Db,
  driverUserId: string,
  options: EligibilityOptions = {},
): Promise<EligibilityResult> => {
  const results = await evaluate(db, [driverUserId], options);
  const result = results.get(driverUserId);
  if (!result) throw new Error('evaluate() returned no result for a requested driver');
  return result;
};

/** Only standing reasons are history: they are what changed about the driver, not about a request. */
const standingCodes = (result: EligibilityResult): string[] =>
  result.reasons
    .filter((r) => STANDING_SCOPES.has(r.scope))
    .map((r) => r.code)
    .sort();

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === 'P2002';

const HISTORY_WRITE_ATTEMPTS = 5;

/**
 * Appends one history row if (and only if) the driver's standing state differs from their latest
 * row. Concurrency: rows are numbered per driver (`seq`) under a unique (driver, seq) index, so
 * two writers that both saw the same latest row cannot both append: the loser gets a unique
 * violation, re-reads, finds the state already recorded and writes nothing (or, if the state
 * moved on in between, appends the next transition on top of the new latest row). The history
 * therefore stays a gapless chain without repeated identical states.
 */
const appendHistoryIfChanged = async (
  result: EligibilityResult & { driverProfileId: string },
  trigger: EligibilityTriggerName,
): Promise<void> => {
  const codes = standingCodes(result);

  for (let attempt = 0; attempt < HISTORY_WRITE_ATTEMPTS; attempt += 1) {
    const latest = await prisma.driverEligibilityHistory.findFirst({
      where: { driverProfileId: result.driverProfileId },
      orderBy: { seq: 'desc' },
      select: { seq: true, eligible: true, status: true, reasonCodes: true },
    });

    const unchanged =
      latest !== null &&
      (latest.status ?? (latest.eligible ? 'ELIGIBLE' : 'NOT_ELIGIBLE')) === result.status &&
      [...latest.reasonCodes].sort().join(',') === codes.join(',');
    if (unchanged) return;

    try {
      await prisma.driverEligibilityHistory.create({
        data: {
          driverProfileId: result.driverProfileId,
          seq: (latest?.seq ?? 0) + 1,
          previousEligible: latest?.eligible ?? null,
          eligible: result.qualified,
          previousStatus: latest?.status ?? null,
          status: result.status,
          reasonCodes: codes,
          reasons: result.canonicalReasons as unknown as Prisma.InputJsonValue,
          calculatedAt: result.calculatedAt,
          trigger,
        },
      });
      return;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Someone appended first: look again.
    }
  }

  throw new Error('eligibility history kept changing while it was being written');
};

/**
 * Records changes in standing eligibility (see appendHistoryIfChanged) and switches a driver who
 * is no longer qualified offline. Never throws: this is bookkeeping and must not break dispatch.
 */
const observe = async (
  results: readonly EligibilityResult[],
  trigger: EligibilityTriggerName,
): Promise<void> => {
  const withProfile = results.filter(
    (r): r is EligibilityResult & { driverProfileId: string } => r.driverProfileId !== null,
  );

  for (const result of withProfile) {
    try {
      await appendHistoryIfChanged(result, trigger);
    } catch (err) {
      console.error('[Eligibility] Could not record eligibility history:', err);
    }

    try {
      const previous = await prisma.driverEligibility.findUnique({
        where: { driverProfileId: result.driverProfileId },
        select: { status: true },
      });
      await prisma.driverEligibility.upsert({
        where: { driverProfileId: result.driverProfileId },
        create: {
          driverProfileId: result.driverProfileId,
          status: result.status,
          reasonCodes: result.reasonCodes,
          reasons: result.canonicalReasons as unknown as Prisma.InputJsonValue,
          calculatedAt: result.calculatedAt,
          trigger,
        },
        update: {
          status: result.status,
          reasonCodes: result.reasonCodes,
          reasons: result.canonicalReasons as unknown as Prisma.InputJsonValue,
          calculatedAt: result.calculatedAt,
          trigger,
        },
      });
      if (previous && previous.status !== result.status) {
        await prisma.driverEligibilityAudit.create({
          data: {
            driverProfileId: result.driverProfileId,
            action: 'STATUS_CHANGED',
            actorRole: 'SYSTEM',
            reason: `Eligibility changed from ${previous.status} to ${result.status}`,
            metadata: {
              previousStatus: previous.status,
              status: result.status,
              reasonCodes: result.reasonCodes,
              trigger,
              calculatedAt: result.calculatedAt.toISOString(),
            },
          },
        });
      }

      // Part 10 — Dispatch Integration: keep Redis availability/location records and the dispatch
      // audit in step with the standing verdict. Runs only when the stored status changed (or on
      // the very first calculation), so repeated checks with the same outcome do nothing here.
      const statusChanged = previous === null || previous.status !== result.status;
      if (statusChanged) {
        await syncEligibilityDispatchState({
          driverUserId: result.driverUserId,
          driverProfileId: result.driverProfileId,
          previousStatus: previous?.status ?? null,
          status: result.status,
          reasonCodes: result.reasonCodes,
          trigger,
          calculatedAt: result.calculatedAt,
        });
      }
    } catch (err) {
      console.error('[Eligibility] Could not persist the current eligibility state:', err);
    }
  }

  // A driver who is no longer qualified cannot stay online, whatever they switched on earlier,
  // and does not come back on their own either. Their Redis availability/location records are
  // removed idempotently so a stale entry can never make an ineligible Driver dispatchable.
  const toOffline = withProfile.filter((r) => !r.qualified);
  if (toOffline.length === 0) return;
  try {
    await prisma.driverProfile.updateMany({
      where: {
        id: { in: toOffline.map((r) => r.driverProfileId) },
        OR: [{ isAvailable: true }, { resumeOnlineAfterRide: true }],
      },
      data: { isAvailable: false, resumeOnlineAfterRide: false },
    });
    await Promise.all(
      toOffline.map((r) =>
        clearDriverDispatchState(r.driverUserId).catch(() => undefined),
      ),
    );
  } catch (err) {
    console.error('[Eligibility] Could not switch an unqualified driver offline:', err);
  }
};

/** The authoritative check before any NEW offer or assignment. Throws with the reasons. */
const assertEligible = async (
  db: Db,
  driverUserId: string,
  options: EligibilityOptions = {},
): Promise<EligibilityResult> => {
  const result = await evaluateOne(db, driverUserId, options);
  if (!result.eligible) throw new DriverNotEligibleError(result);
  return result;
};

export interface DispatchEligibilityValidation {
  eligible: boolean;
  status: DriverEligibilityStatus;
  reasons: CanonicalEligibilityReason[];
  legacyReasons: EligibilityReason[];
  result?: EligibilityResult;
  error?: string;
}

/**
 * The fail-closed check used by ride booking and dispatch. Unlike `assertEligible`, a database or
 * data-read failure returns NOT_ELIGIBLE instead of propagating an error that a caller might treat
 * as permission to continue.
 */
const validateDriverForDispatch = async (
  driverUserId: string,
  options: EligibilityOptions = {},
  db: Db = prisma,
): Promise<DispatchEligibilityValidation> => {
  try {
    const result = await evaluateOne(db, driverUserId, options);
    await observe([result], 'DISPATCH_CHECK');
    return {
      eligible: result.eligible,
      status: result.status,
      reasons: result.canonicalReasons,
      legacyReasons: result.reasons,
      result,
    };
  } catch (err) {
    console.error('[Eligibility] Dispatch validation failed closed:', err);
    return {
      eligible: false,
      status: 'NOT_ELIGIBLE',
      reasons: [canonicalReason('ELIGIBILITY_DATA_UNAVAILABLE', { severity: 'BLOCKING' })],
      legacyReasons: [],
      error: err instanceof Error ? err.message : 'Eligibility data is unavailable',
    };
  }
};

/**
 * Candidate discovery: of the user IDs Redis proposed, those that are online AND eligible for
 * this request. Redis only narrows the field; the database decides.
 */
const filterEligible = async (
  candidateUserIds: readonly string[],
  trigger: EligibilityTriggerName,
  options: EligibilityOptions = {},
): Promise<string[]> => {
  const results = await evaluate(prisma, candidateUserIds, options);
  const all = [...results.values()];
  await observe(all, trigger);
  return all.filter((r) => r.eligible && r.isAvailable).map((r) => r.driverUserId);
};

/** The driver's own availability switch. Going offline is always allowed and cancels nothing. */
const setAvailability = async (driverUserId: string, available: boolean): Promise<void> => {
  const profile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: { id: true },
  });
  if (!profile) return;

  if (!available) {
    // An explicit offline choice, also during a ride: it must survive the end of that ride.
    await prisma.driverProfile.update({
      where: { id: profile.id },
      data: { isAvailable: false, resumeOnlineAfterRide: false },
    });
    // The Driver is offline: their Redis availability/location records are removed idempotently so
    // they are never rediscovered while they are intentionally offline.
    await clearDriverDispatchState(driverUserId).catch(() => undefined);
    return;
  }

  const result = await evaluateOne(prisma, driverUserId);
  // Capture whether a stale Redis record existed before observe performs its own cleanup, so the
  // go-online block can record the standalone invalidation as its own audit action.
  const staleRedis = result.eligible
    ? false
    : await hasDriverDispatchState(driverUserId).catch(() => false);
  await observe([result], 'AVAILABILITY_REQUEST');
  if (!result.eligible) {
    // Blocked from going online: preserve the structured reasons and make sure no stale Redis
    // record can resurface this Driver. The invalidation is audited only when something existed.
    if (staleRedis) {
      await clearDriverDispatchState(driverUserId).catch(() => undefined);
      if (result.driverProfileId) {
        await recordDispatchAudit({
          driverProfileId: result.driverProfileId,
          action: 'REDIS_INVALIDATED',
          reason: `Driver attempted to go online while ${result.status}`,
          metadata: {
            status: result.status,
            reasonCodes: result.reasonCodes,
            trigger: 'AVAILABILITY_REQUEST',
          },
        });
      }
    }
    throw new DriverNotEligibleError(result);
  }

  // Guarded again at write time: a ride that was accepted in between keeps the driver offline.
  await prisma.driverProfile.updateMany({
    where: {
      id: profile.id,
      rides: { none: { status: { in: [...ACTIVE_DRIVER_RIDE_STATUSES] } } },
    },
    data: { isAvailable: true, resumeOnlineAfterRide: false },
  });
  // The Driver is now online: record the explicit Redis availability signal.
  await markDriverAvailable(driverUserId).catch(() => undefined);
};

/**
 * Called inside the transaction that closes a ride (completed or cancelled). The driver goes back
 * online only if BOTH hold: they were online when they took the ride and did not switch themselves
 * offline since (`resumeOnlineAfterRide`), AND they are still eligible. Otherwise they stay
 * offline and must ask to go online, which runs the eligibility check again.
 */
const resumeAvailabilityAfterRide = async (
  tx: Db,
  driverUserId: string,
  driverProfileId: string,
): Promise<EligibilityResult> => {
  const [result, profile] = await Promise.all([
    evaluateOne(tx, driverUserId),
    tx.driverProfile.findUnique({
      where: { id: driverProfileId },
      select: { resumeOnlineAfterRide: true },
    }),
  ]);
  const resume = result.eligible && profile?.resumeOnlineAfterRide === true;

  await tx.driverProfile.update({
    where: { id: driverProfileId },
    data: { isAvailable: resume, resumeOnlineAfterRide: false },
  });

  // Keep the Redis availability record in step with the resume decision. Redis is outside the
  // transaction, so this is best-effort and never fails the ride close.
  if (resume) {
    void markDriverAvailable(driverUserId).catch(() => undefined);
  } else {
    void clearDriverDispatchState(driverUserId).catch(() => undefined);
  }
  return result;
};

/**
 * Re-evaluates a set of Driver profiles and records any standing change. Used after upstream
 * mutations (KYC, documents, associations, Operator, Vehicle, assignment) so the history is current
 * even when no dispatch or availability request happens. Never throws to the caller.
 */
const observeDriverProfiles = async (
  driverProfileIds: readonly string[],
  trigger: EligibilityTriggerName,
): Promise<void> => {
  const ids = [...new Set(driverProfileIds)];
  if (ids.length === 0) return;

  try {
    const profiles = await prisma.driverProfile.findMany({
      where: { id: { in: ids } },
      select: { userId: true },
    });
    if (profiles.length === 0) return;
    const results = await evaluate(
      prisma,
      profiles.map((profile) => profile.userId),
    );
    await observe([...results.values()], trigger);
  } catch (err) {
    console.error('[Eligibility] Could not re-evaluate Drivers after a change:', err);
  }
};

const observeDriverByProfileId = async (
  driverProfileId: string,
  trigger: EligibilityTriggerName,
): Promise<void> => observeDriverProfiles([driverProfileId], trigger);

const observeDriverByUserId = async (
  driverUserId: string,
  trigger: EligibilityTriggerName,
): Promise<void> => {
  try {
    const profile = await prisma.driverProfile.findUnique({
      where: { userId: driverUserId },
      select: { id: true },
    });
    if (!profile) return;
    await observeDriverProfiles([profile.id], trigger);
  } catch (err) {
    console.error('[Eligibility] Could not re-evaluate a Driver after a change:', err);
  }
};

/** Every Driver whose association with the Operator is still live. */
const observeDriversForOperator = async (
  operatorId: string,
  trigger: EligibilityTriggerName,
): Promise<void> => {
  const profiles = await prisma.driverProfile.findMany({
    where: {
      operatorAssociations: {
        some: {
          tvdeOperatorId: operatorId,
          status: { in: ['ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED'] },
        },
      },
    },
    select: { id: true },
  });
  await observeDriverProfiles(
    profiles.map((profile) => profile.id),
    trigger,
  );
};

/** Every Driver with a live assignment to the Vehicle. */
const observeDriversForVehicle = async (
  vehicleId: string,
  trigger: EligibilityTriggerName,
): Promise<void> => {
  const profiles = await prisma.driverProfile.findMany({
    where: { vehicleAssignments: { some: { vehicleId, status: { in: ['ACTIVE', 'SUSPENDED'] } } } },
    select: { id: true },
  });
  await observeDriverProfiles(
    profiles.map((profile) => profile.id),
    trigger,
  );
};

export const EligibilityService = {
  evaluate,
  evaluateOne,
  evaluateSnapshot,
  assertEligible,
  validateDriverForDispatch,
  filterEligible,
  observe,
  observeDriverProfiles,
  observeDriverByProfileId,
  observeDriverByUserId,
  observeDriversForOperator,
  observeDriversForVehicle,
  setAvailability,
  resumeAvailabilityAfterRide,
};
