import type {
  DriverDocumentType,
  DriverVehicleAssignmentStatus,
  Prisma,
  VehicleDocumentCategory,
} from '@prisma/client';
import {
  MANDATORY_DOCUMENT_TYPES,
  isAwaitingReview,
  isRefused,
  requiresExpiry,
} from '../driver-document/driver-document.policy';
import {
  QUALIFICATION_DOCUMENT_TYPES,
  isQualificationType,
  qualificationProblem,
} from '../driver-document/driver-document.qualification';
import { MANDATORY_VEHICLE_DOCUMENT_CATEGORIES } from '../vehicle/vehicle.constant';
import {
  vehicleBaseSelect,
  vehicleDocumentSelect,
} from '../vehicle/vehicle.util';
import { REQUIRE_DRIVER_IMT_REGISTRATION } from './assignment.constant';

/**
 * The Driver snapshot needed to decide whether the Driver may receive a Vehicle assignment.
 * It deliberately includes both document models: the current versioned records and the legacy
 * flattened KYC row, because Drivers onboarded before Part 7/8 still only have the latter.
 */
export const driverAssessmentSelect = {
  id: true,
  userId: true,
  kycStatus: true,
  isDeleted: true,
  isAvailable: true,
  licenseNumber: true,
  licenseExpiresAt: true,
  imtDriverRegistrationNumber: true,
  imtRegistrationExpiresAt: true,
  criminalRecordStatus: true,
  criminalRecordValidUntil: true,
  user: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      role: true,
      status: true,
      isDeleted: true,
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
  documentRecords: {
    orderBy: [{ type: 'asc' }, { version: 'desc' }],
    select: {
      id: true,
      driverProfileId: true,
      type: true,
      version: true,
      isCurrent: true,
      status: true,
      issuedAt: true,
      expiresAt: true,
      reviewedAt: true,
      rejectionReason: true,
      reconciliationRequired: true,
      files: { select: { role: true, storageKey: true, legacyUrl: true } },
    },
  },
  operatorAssociations: {
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      status: true,
      tvdeOperatorId: true,
      tvdeOperator: {
        select: {
          id: true,
          status: true,
          imtLicenceNumber: true,
          licenceExpiresAt: true,
        },
      },
    },
  },
} as const satisfies Prisma.DriverProfileSelect;

export type DriverAssessmentRow = Prisma.DriverProfileGetPayload<{
  select: typeof driverAssessmentSelect;
}>;

export const vehicleAssignmentAssessmentSelect = {
  ...vehicleBaseSelect,
  documents: {
    orderBy: [{ category: 'asc' }, { version: 'desc' }],
    select: vehicleDocumentSelect,
  },
} as const satisfies Prisma.VehicleSelect;

export type VehicleAssignmentAssessmentRow = Prisma.VehicleGetPayload<{
  select: typeof vehicleAssignmentAssessmentSelect;
}>;

export const ASSIGNMENT_REASONS = {
  USER_NOT_DRIVER: 'The account is not a Driver',
  USER_NOT_ACTIVE: 'The Driver account is not active',
  USER_SUSPENDED: 'The Driver account is suspended',
  USER_DELETED: 'The Driver account is deleted',
  DRIVER_PROFILE_MISSING: 'The Driver profile does not exist',
  DRIVER_PROFILE_DELETED: 'The Driver profile is deleted',
  DRIVER_SUSPENDED: 'The Driver is suspended',
  KYC_NOT_APPROVED: 'The Driver KYC verification is not approved',
  DRIVER_LICENCE_NUMBER_MISSING:
    'The Driver has no professional driving licence number on file (Group 2 evidence)',
  DRIVER_IMT_REGISTRATION_MISSING:
    'The Driver has no CMTVDE/CMT (IMT) registration number on file',
  DRIVER_IMT_REGISTRATION_EXPIRED:
    'The Driver CMTVDE/CMT (IMT) registration has expired or its expiry is not verified',
  DRIVER_GROUP_2_INVALID: 'The Driver Group 2 qualification is not valid',
  DRIVER_CMTVDE_INVALID: 'The Driver CMTVDE/CMT certificate is not valid',
  CRIMINAL_RECORD_CHECK_REQUIRED:
    'The Driver criminal-record / equivalent compliance check is required or invalid',
  DRIVER_DOCUMENTS_MISSING: 'Required Driver documents are missing',
  DRIVER_DOCUMENTS_PENDING: 'Required Driver documents are awaiting review',
  DRIVER_DOCUMENTS_REJECTED: 'Required Driver documents were rejected',
  DRIVER_DOCUMENT_EXPIRED: 'A required Driver document has expired',
  DRIVER_DOCUMENT_EXPIRY_MISSING: 'A required Driver document has no expiry date',
  DRIVER_LICENCE_EXPIRED: 'The driving licence has expired',
  OPERATOR_MISSING: 'The assignment has no Operator',
  OPERATOR_ASSOCIATION_MISSING: 'The Driver has no association with the target Operator',
  OPERATOR_ASSOCIATION_NOT_ACTIVE: 'The Driver association with the target Operator is not ACTIVE',
  OPERATOR_ASSOCIATION_SUSPENDED: 'The Driver association with the target Operator is suspended',
  OPERATOR_ASSOCIATION_TERMINATION_REQUESTED:
    'The Driver association has a pending termination request',
  OPERATOR_NOT_APPROVED: 'The Operator is not approved',
  OPERATOR_SUSPENDED: 'The Operator is suspended',
  OPERATOR_LICENCE_MISSING: 'The Operator has no IMT licence number on file',
  OPERATOR_LICENCE_EXPIRED: 'The Operator licence has expired',
  OPERATOR_LICENCE_EXPIRY_MISSING: 'The Operator licence has no expiry date on file',
  VEHICLE_OPERATOR_MISMATCH: 'The Vehicle does not belong to the target Operator',
  VEHICLE_NOT_APPROVED: 'The Vehicle is not approved',
  VEHICLE_SUSPENDED: 'The Vehicle is suspended',
  VEHICLE_DEACTIVATED: 'The Vehicle is deactivated',
  VEHICLE_EXPIRED: 'The Vehicle has expired compliance evidence',
  VEHICLE_REGISTRATION_MISSING: 'The Vehicle registration expiry is missing',
  VEHICLE_REGISTRATION_EXPIRED: 'The Vehicle registration has expired',
  VEHICLE_INSURANCE_MISSING: 'The Vehicle insurance expiry is missing',
  VEHICLE_INSURANCE_EXPIRED: 'The Vehicle insurance has expired',
  VEHICLE_INSPECTION_MISSING: 'The Vehicle periodic inspection expiry is missing',
  VEHICLE_INSPECTION_EXPIRED: 'The Vehicle periodic inspection has expired',
  VEHICLE_TVDE_REGISTRATION_MISSING: 'The Vehicle TVDE registration expiry is missing',
  VEHICLE_TVDE_REGISTRATION_EXPIRED: 'The Vehicle TVDE registration has expired',
  VEHICLE_DOCUMENT_MISSING: 'A required Vehicle document is missing',
  VEHICLE_DOCUMENT_NOT_VERIFIED: 'A required Vehicle document is not verified',
  VEHICLE_DOCUMENT_EXPIRY_MISSING: 'A required Vehicle document has no expiry date',
  VEHICLE_DOCUMENT_EXPIRED: 'A required Vehicle document has expired',
  ASSIGNMENT_NOT_ACTIVE: 'The assignment is not ACTIVE',
  ASSIGNMENT_PENDING: 'The assignment is still PENDING',
  ASSIGNMENT_SUSPENDED: 'The assignment is suspended',
  ASSIGNMENT_TERMINATED: 'The assignment is terminated',
  ASSIGNMENT_REPLACED: 'The assignment was replaced by a newer assignment',
  ASSIGNMENT_DRIVER_MISSING: 'The assigned Driver no longer exists',
  ASSIGNMENT_VEHICLE_MISSING: 'The assigned Vehicle no longer exists',
} as const;

export type AssignmentReasonCode = keyof typeof ASSIGNMENT_REASONS;

export interface AssignmentReason {
  code: AssignmentReasonCode;
  message: string;
}

export interface AssignmentAssessment {
  eligible: boolean;
  reasons: AssignmentReason[];
  warnings: AssignmentReason[];
}

const reason = (code: AssignmentReasonCode, detail?: string): AssignmentReason => ({
  code,
  message: detail ? `${ASSIGNMENT_REASONS[code]}: ${detail}` : ASSIGNMENT_REASONS[code],
});

const isExpired = (date: Date | null | undefined, now: Date): boolean =>
  date !== null && date !== undefined && date.getTime() <= now.getTime();

const DRIVER_DOCUMENT_LABEL: Record<DriverDocumentType, string> = {
  DRIVING_LICENCE: 'driving licence',
  IDENTITY_DOCUMENT: 'identity document',
  DRIVER_SELFIE: 'driver selfie',
  PROOF_OF_ADDRESS: 'proof of address',
  TAX_ID: 'tax ID',
  GROUP_2: 'Group 2 certificate',
  CMTVDE: 'CMTVDE certificate',
};

const VEHICLE_DOCUMENT_LABEL: Record<VehicleDocumentCategory, string> = {
  VEHICLE_REGISTRATION_CERTIFICATE: 'vehicle registration certificate',
  INSURANCE_CERTIFICATE: 'insurance certificate',
  PERIODIC_INSPECTION_CERTIFICATE: 'periodic inspection certificate',
  TVDE_REGISTRATION_EVIDENCE: 'TVDE registration evidence',
  OTHER: 'other vehicle document',
};

const addDocumentStatusReason = (
  reasons: AssignmentReason[],
  status: string,
  label: string,
): void => {
  switch (status) {
    case 'PENDING':
    case 'SUBMITTED':
    case 'UNDER_REVIEW':
      reasons.push(reason('DRIVER_DOCUMENTS_PENDING', label));
      break;
    case 'REJECTED':
    case 'RESUBMISSION_REQUIRED':
      reasons.push(reason('DRIVER_DOCUMENTS_REJECTED', label));
      break;
    case 'SUSPENDED':
    case 'TEMPORARILY_BLOCKED':
      reasons.push(reason('DRIVER_SUSPENDED', label));
      break;
    case 'EXPIRED':
      reasons.push(reason('DRIVER_DOCUMENT_EXPIRED', label));
      break;
    default:
      reasons.push(reason('DRIVER_DOCUMENTS_MISSING', label));
  }
};

const assessDriverDocuments = (
  reasons: AssignmentReason[],
  driver: DriverAssessmentRow,
  now: Date,
): void => {
  const records = driver.documentRecords;
  // Qualification certificates alone do not move a Driver off the legacy identity row.
  const usesVersionedRecords = records.some((record) => !isQualificationType(record.type));

  if (usesVersionedRecords) {
    for (const type of MANDATORY_DOCUMENT_TYPES) {
      const label = DRIVER_DOCUMENT_LABEL[type];
      // Records are sorted by type then version descending, so the first match is the latest.
      const latest = records.find((record) => record.type === type);
      const current = records.find((record) => record.type === type && record.isCurrent);

      if (!current) {
        if (!latest) {
          reasons.push(reason('DRIVER_DOCUMENTS_MISSING', label));
        } else if (isAwaitingReview(latest.status)) {
          reasons.push(reason('DRIVER_DOCUMENTS_PENDING', label));
        } else if (isRefused(latest.status)) {
          reasons.push(reason('DRIVER_DOCUMENTS_REJECTED', label));
        } else {
          reasons.push(reason('DRIVER_DOCUMENTS_MISSING', `${label} has no current verified version`));
        }
        continue;
      }

      if (current.reconciliationRequired) {
        reasons.push(reason('DRIVER_DOCUMENTS_MISSING', `${label} needs reconciliation`));
        continue;
      }
      if (current.status !== 'VERIFIED') {
        addDocumentStatusReason(reasons, current.status, label);
        continue;
      }
      if (current.expiresAt === null) {
        if (requiresExpiry(type)) {
          reasons.push(reason('DRIVER_DOCUMENT_EXPIRY_MISSING', label));
        }
      } else if (isExpired(current.expiresAt, now)) {
        reasons.push(
          type === 'DRIVING_LICENCE'
            ? reason('DRIVER_LICENCE_EXPIRED')
            : reason('DRIVER_DOCUMENT_EXPIRED', label),
        );
      }
    }
    return;
  }

  // Legacy flattened KYC row. This is the source used by EligibilityService and by Drivers who
  // onboarded before versioned document records were introduced.
  const document = driver.document;
  if (!document) {
    reasons.push(reason('DRIVER_DOCUMENTS_MISSING', 'no documents submitted'));
    return;
  }

  const missing = (
    [
      [document.drivingLicenseUrl, 'driving licence'],
      [document.nationalIdUrl, 'national identity document'],
      [document.driverSelfieUrl, 'driver selfie'],
      [document.proofOfAddressUrl, 'proof of address'],
      [document.taxIdUrl, 'tax ID'],
    ] as const
  )
    .filter(([url]) => !url)
    .map(([, label]) => label);

  if (missing.length > 0) {
    reasons.push(reason('DRIVER_DOCUMENTS_MISSING', missing.join(', ')));
  }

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
      reasons.push(reason('DRIVER_SUSPENDED', 'documents temporarily blocked'));
      break;
  }

  const licenceExpiry = document.drivingLicenseExpiresAt ?? driver.licenseExpiresAt;
  if (!licenceExpiry) {
    reasons.push(reason('DRIVER_LICENCE_EXPIRED', 'no driving licence expiry date on file'));
  } else if (isExpired(licenceExpiry, now)) {
    reasons.push(reason('DRIVER_LICENCE_EXPIRED'));
  }

  const expired = (
    [
      [document.nationalIdExpiresAt, 'national identity document'],
      [document.proofOfAddressExpiresAt, 'proof of address'],
      [document.taxIdExpiresAt, 'tax ID'],
    ] as const
  )
    .filter(([date]) => isExpired(date, now))
    .map(([, label]) => label);

  if (expired.length > 0) {
    reasons.push(reason('DRIVER_DOCUMENT_EXPIRED', [...new Set(expired)].join(', ')));
  }
};

/**
 * Pure Driver assessment. It answers the Part 8 pre-assignment questions about the Driver,
 * the Operator association and the documents. Conflict checks are separate because they depend on
 * which assignment is being replaced.
 */
export const assessDriverForAssignment = (
  driver: DriverAssessmentRow,
  operatorId: string,
  now: Date = new Date(),
): AssignmentAssessment => {
  const reasons: AssignmentReason[] = [];
  const warnings: AssignmentReason[] = [];

  if (driver.user.role !== 'DRIVER') reasons.push(reason('USER_NOT_DRIVER'));
  if (driver.user.isDeleted) reasons.push(reason('USER_DELETED'));
  if (driver.user.status === 'SUSPENDED') reasons.push(reason('USER_SUSPENDED'));
  else if (driver.user.status !== 'ACTIVE') reasons.push(reason('USER_NOT_ACTIVE'));
  if (driver.isDeleted) reasons.push(reason('DRIVER_PROFILE_DELETED'));
  if (driver.kycStatus === 'SUSPENDED') reasons.push(reason('DRIVER_SUSPENDED'));
  else if (driver.kycStatus !== 'APPROVED') reasons.push(reason('KYC_NOT_APPROVED'));

  if (!driver.licenseNumber) reasons.push(reason('DRIVER_LICENCE_NUMBER_MISSING'));
  if (!driver.imtDriverRegistrationNumber) {
    const missingImt = reason('DRIVER_IMT_REGISTRATION_MISSING');
    if (REQUIRE_DRIVER_IMT_REGISTRATION) reasons.push(missingImt);
    else warnings.push(missingImt);
  } else if (driver.imtRegistrationExpiresAt === null) {
    reasons.push(reason('DRIVER_IMT_REGISTRATION_EXPIRED', 'expiry not verified'));
  } else if (isExpired(driver.imtRegistrationExpiresAt, now)) {
    // The CMTVDE/CMT (IMT) registration must still be valid, not merely present.
    reasons.push(reason('DRIVER_IMT_REGISTRATION_EXPIRED'));
  }

  const currentRecords = driver.documentRecords.filter((record) => record.isCurrent);
  for (const type of QUALIFICATION_DOCUMENT_TYPES) {
    const problem = qualificationProblem(currentRecords, type, now);
    if (problem) {
      reasons.push(
        reason(type === 'GROUP_2' ? 'DRIVER_GROUP_2_INVALID' : 'DRIVER_CMTVDE_INVALID', problem),
      );
    }
  }

  // Criminal-record / equivalent compliance check, where the market records one. Mirrors the
  // centralized eligibility engine: a lapsed or invalid check blocks assignment.
  const criminalStatus = driver.criminalRecordStatus;
  if (
    criminalStatus === null ||
    criminalStatus === 'PENDING' ||
    (criminalStatus === 'VALID' && driver.criminalRecordValidUntil === null) ||
    criminalStatus === 'EXPIRED' ||
    criminalStatus === 'REJECTED' ||
    (criminalStatus === 'VALID' && isExpired(driver.criminalRecordValidUntil, now))
  ) {
    reasons.push(reason('CRIMINAL_RECORD_CHECK_REQUIRED'));
  }

  const association = driver.operatorAssociations.find(
    (candidate) => candidate.tvdeOperatorId === operatorId,
  );

  if (!association) {
    reasons.push(reason('OPERATOR_ASSOCIATION_MISSING'));
  } else if (association.status === 'SUSPENDED') {
    reasons.push(reason('OPERATOR_ASSOCIATION_SUSPENDED'));
  } else if (association.status === 'TERMINATION_REQUESTED') {
    // A requested termination is not final: the association remains operationally valid until the
    // other party (or an administrator) confirms it. Reported as a warning, consistent with the
    // association lifecycle and the dispatch eligibility engine.
    warnings.push(reason('OPERATOR_ASSOCIATION_TERMINATION_REQUESTED'));
  } else if (association.status !== 'ACTIVE') {
    reasons.push(reason('OPERATOR_ASSOCIATION_NOT_ACTIVE'));
  }

  if (association) {
    const operator = association.tvdeOperator;
    if (operator.status === 'SUSPENDED') reasons.push(reason('OPERATOR_SUSPENDED'));
    else if (operator.status !== 'APPROVED') reasons.push(reason('OPERATOR_NOT_APPROVED'));

    if (!operator.imtLicenceNumber) {
      reasons.push(reason('OPERATOR_LICENCE_MISSING'));
    } else if (operator.licenceExpiresAt === null) {
      reasons.push(reason('OPERATOR_LICENCE_EXPIRY_MISSING'));
    } else if (isExpired(operator.licenceExpiresAt, now)) {
      reasons.push(reason('OPERATOR_LICENCE_EXPIRED'));
    }
  }

  assessDriverDocuments(reasons, driver, now);

  return { eligible: reasons.length === 0, reasons, warnings };
};

const assessVehicleDocuments = (
  reasons: AssignmentReason[],
  vehicle: VehicleAssignmentAssessmentRow,
  now: Date,
): void => {
  const current = vehicle.documents.filter((document) => document.isCurrent);
  for (const category of MANDATORY_VEHICLE_DOCUMENT_CATEGORIES) {
    const label = VEHICLE_DOCUMENT_LABEL[category];
    const document = current.find((row) => row.category === category);

    if (!document) {
      reasons.push(reason('VEHICLE_DOCUMENT_MISSING', label));
      continue;
    }
    if (document.status !== 'VERIFIED') {
      reasons.push(reason('VEHICLE_DOCUMENT_NOT_VERIFIED', `${label} is ${document.status}`));
      continue;
    }
    if (document.expiresAt === null) {
      reasons.push(reason('VEHICLE_DOCUMENT_EXPIRY_MISSING', label));
      continue;
    }
    if (isExpired(document.expiresAt, now)) {
      reasons.push(reason('VEHICLE_DOCUMENT_EXPIRED', label));
    }
  }
};

/**
 * Pure Vehicle assessment. APPROVED is necessary but not sufficient: the vehicle must still belong
 * to the Operator, carry verified documents, and every compliance date must still be valid.
 */
export const assessVehicleForAssignment = (
  vehicle: VehicleAssignmentAssessmentRow,
  operatorId: string,
  now: Date = new Date(),
): AssignmentAssessment => {
  const reasons: AssignmentReason[] = [];
  const warnings: AssignmentReason[] = [];

  if (!vehicle.tvdeOperatorId || vehicle.tvdeOperatorId !== operatorId) {
    reasons.push(reason('VEHICLE_OPERATOR_MISMATCH'));
  }

  switch (vehicle.approvalStatus) {
    case 'APPROVED':
      break;
    case 'SUSPENDED':
      reasons.push(reason('VEHICLE_SUSPENDED'));
      break;
    case 'DEACTIVATED':
      reasons.push(reason('VEHICLE_DEACTIVATED'));
      break;
    case 'EXPIRED':
      reasons.push(reason('VEHICLE_EXPIRED'));
      break;
    default:
      reasons.push(reason('VEHICLE_NOT_APPROVED'));
  }

  const registration = [
    [vehicle.registrationExpiryDate, 'VEHICLE_REGISTRATION_MISSING', 'VEHICLE_REGISTRATION_EXPIRED'],
  ] as const;
  const insurance = [
    [vehicle.insuranceExpiryDate, 'VEHICLE_INSURANCE_MISSING', 'VEHICLE_INSURANCE_EXPIRED'],
  ] as const;
  const inspection = [
    [vehicle.inspectionExpiryDate, 'VEHICLE_INSPECTION_MISSING', 'VEHICLE_INSPECTION_EXPIRED'],
  ] as const;

  const dateChecks: ReadonlyArray<readonly [Date | null, AssignmentReasonCode, AssignmentReasonCode]> =
    [
      registration[0],
      insurance[0],
      inspection[0],
      [
        vehicle.tvdeRegistrationExpiryDate,
        'VEHICLE_TVDE_REGISTRATION_MISSING',
        'VEHICLE_TVDE_REGISTRATION_EXPIRED',
      ],
    ];

  for (const [date, missingCode, expiredCode] of dateChecks) {
    if (date === null) reasons.push(reason(missingCode));
    else if (isExpired(date, now)) reasons.push(reason(expiredCode));
  }

  assessVehicleDocuments(reasons, vehicle, now);

  return { eligible: reasons.length === 0, reasons, warnings };
};

export interface OperationalValidityInput {
  status: DriverVehicleAssignmentStatus;
  tvdeOperatorId: string | null;
  driverProfile: DriverAssessmentRow | null;
  vehicle: VehicleAssignmentAssessmentRow | null;
}

export interface OperationalValidity {
  isOperationallyValid: boolean;
  invalidityReasons: AssignmentReason[];
}

const assignmentStatusReason = (
  status: DriverVehicleAssignmentStatus,
): AssignmentReason | null => {
  switch (status) {
    case 'ACTIVE':
      return null;
    case 'PENDING':
      return reason('ASSIGNMENT_PENDING');
    case 'SUSPENDED':
      return reason('ASSIGNMENT_SUSPENDED');
    case 'TERMINATED':
      return reason('ASSIGNMENT_TERMINATED');
    case 'REPLACED':
      return reason('ASSIGNMENT_REPLACED');
    default:
      return reason('ASSIGNMENT_NOT_ACTIVE');
  }
};

const dedupe = (reasons: AssignmentReason[]): AssignmentReason[] => {
  const seen = new Set<string>();
  return reasons.filter((entry) => {
    const key = `${entry.code}:${entry.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * Dynamic operational validity. It is evaluated on every read; a stored ACTIVE assignment becomes
 * operationally invalid if the Driver association, Operator, Vehicle approval or any compliance
 * date later changes. The row itself is never rewritten by this evaluation.
 */
export const assessOperationalValidity = (
  input: OperationalValidityInput,
  now: Date = new Date(),
): OperationalValidity => {
  const statusReason = assignmentStatusReason(input.status);
  if (statusReason) {
    return { isOperationallyValid: false, invalidityReasons: [statusReason] };
  }

  const reasons: AssignmentReason[] = [];
  if (!input.tvdeOperatorId) {
    reasons.push(reason('OPERATOR_MISSING'));
  } else if (!input.driverProfile) {
    reasons.push(reason('ASSIGNMENT_DRIVER_MISSING'));
  } else if (!input.vehicle) {
    reasons.push(reason('ASSIGNMENT_VEHICLE_MISSING'));
  } else {
    reasons.push(
      ...assessDriverForAssignment(input.driverProfile, input.tvdeOperatorId, now).reasons,
      ...assessVehicleForAssignment(input.vehicle, input.tvdeOperatorId, now).reasons,
    );
  }

  const unique = dedupe(reasons);
  return { isOperationallyValid: unique.length === 0, invalidityReasons: unique };
};
