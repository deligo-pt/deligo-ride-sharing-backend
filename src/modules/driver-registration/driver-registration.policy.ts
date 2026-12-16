/**
 * What makes a Driver registration complete. Pure, like `driver-document.policy`: no database, no
 * clock (`now` is an argument), nothing written.
 *
 * Registration is not KYC and not dispatch eligibility: nothing here approves a driver.
 */
import type {
  DriverAddress,
  DriverDocument,
  DriverDocumentType,
  DrivingLicenceCategory,
  KycStatus,
} from '@prisma/client';
import { getLisbonToday, parseLisbonDate } from '../expiry-reminder/expiry-reminder.date';
import { SUSPENDED_DOCUMENT_STATUSES } from '../kyc/kyc.policy';
import {
  MANDATORY_DOCUMENT_TYPES,
  currentVersion,
  evaluateValidity,
  isAwaitingReview,
  isExpired,
  isRefused,
  latestVersion,
  requiresExpiry,
  type DocumentVersion,
} from '../driver-document/driver-document.policy';
import { LEGACY_COLUMNS } from '../driver-document/driver-document.projection';
import type { KycDocumentRecordType } from '../driver-document/driver-document.qualification';

export const MINIMUM_DRIVER_AGE = 18;
export const PORTUGUESE_POSTAL_CODE = /^\d{4}-\d{3}$/;

/** Nine digits, not starting with 0, whose last digit is the modulo-11 check digit. */
export const isValidNif = (nif: string): boolean => {
  if (!/^[1-9]\d{8}$/.test(nif)) return false;
  const sum = [...nif.slice(0, 8)].reduce((total, digit, i) => total + Number(digit) * (9 - i), 0);
  const check = 11 - (sum % 11);
  return Number(nif[8]) === (check >= 10 ? 0 : check);
};

export type DateOfBirthProblem = 'INVALID' | 'UNDERAGE';

/** `YYYY-MM-DD`. The age is counted in Europe/Lisbon calendar days. */
export const dateOfBirthProblem = (value: string, now: Date): DateOfBirthProblem | null => {
  try {
    parseLisbonDate(value);
  } catch {
    return 'INVALID';
  }
  const today = getLisbonToday(now);
  if (value < '1900-01-01' || value > today) return 'INVALID';
  const latest = `${Number(today.slice(0, 4)) - MINIMUM_DRIVER_AGE}${today.slice(4)}`;
  return value > latest ? 'UNDERAGE' : null;
};

/** `YYYY-MM-DD`, not after today in Europe/Lisbon. */
export const licenceIssueDateProblem = (value: string, now: Date): 'INVALID' | null => {
  try {
    parseLisbonDate(value);
  } catch {
    return 'INVALID';
  }
  return value < '1900-01-01' || value > getLisbonToday(now) ? 'INVALID' : null;
};

// ---- documents -----------------------------------------------------------------------------------

export type RegistrationDocumentState =
  | 'VERIFIED'
  | 'PENDING'
  | 'MISSING'
  | 'REJECTED'
  | 'EXPIRED'
  | 'EXPIRY_MISSING'
  | 'RECONCILIATION_REQUIRED';

export interface DocumentReadiness {
  type: DriverDocumentType;
  state: RegistrationDocumentState;
  /** Good enough to submit the registration with. */
  submittable: boolean;
  /** Good enough to complete it. */
  verified: boolean;
}

interface DocumentSources {
  history: readonly DocumentVersion[];
  row: DriverDocument | null;
  /** The older licence date on the profile, which EligibilityService also reads. */
  licenseExpiresAt: Date | null;
}

/** The standing of an approval recorded only on the legacy row, or null when there is none. */
const legacyApproval = (
  type: KycDocumentRecordType,
  { row, licenseExpiresAt }: DocumentSources,
  now: Date,
): 'VERIFIED' | 'EXPIRED' | 'EXPIRY_MISSING' | null => {
  if (!row || row.verificationStatus !== 'APPROVED') return null;
  const { url, expiry } = LEGACY_COLUMNS[type];
  if (!row[url]?.trim()) return null;
  const dates = [
    expiry ? row[expiry] : null,
    type === 'DRIVING_LICENCE' ? licenseExpiresAt : null,
  ].filter((date): date is Date => date !== null);
  if (dates.some((date) => isExpired(date, now))) return 'EXPIRED';
  return requiresExpiry(type) && dates.length === 0 ? 'EXPIRY_MISSING' : 'VERIFIED';
};

const stateOf = (
  type: KycDocumentRecordType,
  sources: DocumentSources,
  now: Date,
): [RegistrationDocumentState, boolean?] => {
  const { history, row } = sources;
  const current = currentVersion(history, type);
  if (current && evaluateValidity(current, now).valid) return ['VERIFIED'];

  // A standing approval is not disturbed by a replacement that is pending or was refused.
  const legacy = legacyApproval(type, sources, now);
  if (legacy === 'VERIFIED') return ['VERIFIED'];

  const lapsed = (record: DocumentVersion): 'EXPIRED' | 'EXPIRY_MISSING' | null => {
    if (record.status === 'EXPIRED' || isExpired(record.expiresAt, now)) return 'EXPIRED';
    return record.expiresAt === null && requiresExpiry(type) ? 'EXPIRY_MISSING' : null;
  };

  const latest = latestVersion(history, type);
  if (latest && isAwaitingReview(latest.status)) return [lapsed(latest) ?? 'PENDING'];
  // Verified but flagged: it can be submitted, but an administrator must reconcile it.
  if (current?.reconciliationRequired && !lapsed(current)) return ['RECONCILIATION_REQUIRED', true];
  if (latest && isRefused(latest.status)) return ['REJECTED'];
  if (current) return [lapsed(current) ?? 'RECONCILIATION_REQUIRED'];
  if (latest) return [lapsed(latest) ?? 'RECONCILIATION_REQUIRED'];

  if (legacy) return [legacy];
  const refusedOnRow = row?.verificationStatus === 'REJECTED' && row[LEGACY_COLUMNS[type].url];
  return [refusedOnRow ? 'REJECTED' : 'MISSING'];
};

export const assessDocuments = (sources: DocumentSources, now: Date): DocumentReadiness[] =>
  MANDATORY_DOCUMENT_TYPES.map((type) => {
    const [state, flaggedButSubmittable = false] = stateOf(type, sources, now);
    return {
      type,
      state,
      submittable: state === 'VERIFIED' || state === 'PENDING' || flaggedButSubmittable,
      verified: state === 'VERIFIED',
    };
  });

// ---- the whole registration ----------------------------------------------------------------------

export interface MissingItem {
  path: string;
  message: string;
}

export interface RegistrationFacts extends DocumentSources {
  firstName: string | null;
  lastName: string | null;
  profilePicture: string | null;
  dateOfBirth: Date | null;
  nationality: string | null;
  nif: string | null;
  imtDriverRegistrationNumber: string | null;
  licenseNumber: string | null;
  licenseCategory: DrivingLicenceCategory | null;
  licenseIssueDate: Date | null;
  address: DriverAddress | null;
  kycStatus: KycStatus;
}

const PERSONAL_FIELDS = [
  'firstName',
  'lastName',
  'profilePicture',
  'dateOfBirth',
  'nationality',
  'nif',
  'imtDriverRegistrationNumber',
  'licenseNumber',
  'licenseCategory',
  'licenseIssueDate',
] as const;

type PersonalField = (typeof PERSONAL_FIELDS)[number];

/**
 * A Driver whose registration can no longer be edited may still supply these while they are blank:
 * registrations submitted before the licence was collected would otherwise never complete.
 */
export const LICENCE_FIELDS: readonly string[] = [
  'licenseNumber',
  'licenseCategory',
  'licenseIssueDate',
];

/**
 * The identity fields an approved driver is trying to change. A value on file is locked; a blank one
 * may still be filled in, or drivers approved before these fields existed could never register.
 * Sending the stored value again is not a change.
 */
export const lockedIdentityChanges = (
  stored: Record<PersonalField, string | null>,
  input: Partial<Record<PersonalField, string>>,
): PersonalField[] =>
  PERSONAL_FIELDS.filter((field) => {
    const current = stored[field]?.trim();
    return input[field] !== undefined && !!current && input[field] !== current;
  });

const ADDRESS_FIELDS = ['streetName', 'buildingNumber', 'postalCode', 'city'] as const;

const missingPersonal = (facts: RegistrationFacts): MissingItem[] =>
  PERSONAL_FIELDS.filter((field) => {
    const value = facts[field];
    return value === null || (typeof value === 'string' && !value.trim());
  }).map((field) => ({ path: `personalInfo.${field}`, message: `${field} is required` }));

const missingAddress = ({ address }: RegistrationFacts): MissingItem[] => {
  if (!address) return [{ path: 'address', message: 'A Portuguese address is required' }];
  return [
    ...ADDRESS_FIELDS.filter((field) => !address[field].trim()).map((field) => ({
      path: `address.${field}`,
      message: `${field} is required`,
    })),
    ...(address.countryCode === 'PT'
      ? []
      : [{ path: 'address.countryCode', message: 'The address must be in Portugal (PT)' }]),
  ];
};

const DOCUMENT_MESSAGES: Record<RegistrationDocumentState, string> = {
  VERIFIED: 'verified',
  PENDING: 'is still awaiting verification',
  MISSING: 'has not been submitted',
  REJECTED: 'was rejected: submit it again',
  EXPIRED: 'has expired: submit a new one',
  EXPIRY_MISSING: 'has no expiry date',
  RECONCILIATION_REQUIRED: 'must be reconciled by an administrator',
};

const documentItems = (documents: DocumentReadiness[]): MissingItem[] =>
  documents.map(({ type, state }) => ({
    path: `documents.${type}`,
    message: `${type} ${DOCUMENT_MESSAGES[state]}`,
  }));

export const assessRegistration = (facts: RegistrationFacts, now: Date) => {
  const personal = missingPersonal(facts);
  const address = missingAddress(facts);
  const documents = assessDocuments(facts, now);
  const unsubmitted = documentItems(documents.filter((d) => !d.submittable));

  // A rejection or suspension of the whole set, which may name no single document.
  const rowStatus = facts.row?.verificationStatus;
  const setRefused =
    facts.kycStatus === 'REJECTED' ||
    facts.kycStatus === 'SUSPENDED' ||
    rowStatus === 'REJECTED' ||
    (rowStatus !== undefined && SUSPENDED_DOCUMENT_STATUSES.has(rowStatus));

  return {
    documents,
    checklist: {
      personalInfoComplete: personal.length === 0,
      addressComplete: address.length === 0,
      documentsComplete: unsubmitted.length === 0,
      missingItems: [...personal, ...address, ...unsubmitted],
    },
    completionBlockers: [
      ...personal,
      ...address,
      ...documentItems(documents.filter((d) => !d.verified)),
      ...(setRefused
        ? [{ path: 'kyc', message: 'The KYC review has refused or suspended these documents' }]
        : []),
    ],
    /** Something was refused, so a submitted or completed registration may be corrected. */
    returned: facts.kycStatus === 'REJECTED' || documents.some((d) => d.state === 'REJECTED'),
  };
};
