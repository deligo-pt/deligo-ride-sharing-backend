/**
 * The Driver document version lifecycle: versioning, verification, current-version selection,
 * validity and completeness. Pure: no database, storage, Redis, network or notification, no system
 * clock (`now` is always an argument), and no input is mutated. Nothing here writes: the `plan*`
 * functions return the changes a caller would persist, under the user-row lock, in one transaction.
 *
 * The rules:
 *  - a submitted version is not current; it becomes current only when it is verified;
 *  - while a replacement is awaiting review, the verified version before it stays current;
 *  - approving the replacement makes it current; the earlier version stays VERIFIED;
 *  - rejecting it changes that one record and nothing else;
 *  - an expired version is never valid, current or not;
 *  - nothing is deleted.
 *
 * Whether the account may submit or be reviewed at all (suspended, deactivated) is not decided
 * here: that stays with `kyc.policy` and the account-status guards.
 */
import type {
  DocumentVerificationStatus,
  DriverDocumentFileRole,
  DriverDocumentType,
} from '@prisma/client';
import {
  addLisbonDays,
  getLisbonDayStart,
  parseLisbonDate,
} from '../expiry-reminder/expiry-reminder.date';
import { EXPIRY_REQUIRED_TYPES, REQUIRED_DOCUMENT_TYPES } from '../kyc/kyc.constant';
import type { DocumentType } from '../kyc/kyc.interface';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import {
  QUALIFICATION_DOCUMENT_TYPES,
  type KycDocumentRecordType,
} from './driver-document.qualification';

/**
 * Either the stored instant (UTC), or a calendar date `YYYY-MM-DD` with no time of day, which means
 * a Europe/Lisbon date: the document is good through the end of that day.
 */
export type DocumentExpiry = Date | string;

export interface DocumentFileRef {
  /** The file row's id. Needed to refer to a private file. */
  id?: string;
  role: DriverDocumentFileRole;
  storageKey: string | null;
  legacyUrl: string | null;
}

export interface DocumentVersion {
  id: string;
  driverProfileId: string;
  type: DriverDocumentType;
  version: number;
  isCurrent: boolean;
  status: DocumentVerificationStatus;
  expiresAt: DocumentExpiry | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  reconciliationRequired: boolean;
  files: readonly DocumentFileRef[];
}

/** The record type for each document type the existing KYC API names. */
export const RECORD_TYPE_BY_KYC_TYPE: Readonly<Record<DocumentType, KycDocumentRecordType>> = {
  DRIVING_LICENSE: 'DRIVING_LICENCE',
  NATIONAL_ID: 'IDENTITY_DOCUMENT',
  DRIVER_SELFIE: 'DRIVER_SELFIE',
  PROOF_OF_ADDRESS: 'PROOF_OF_ADDRESS',
  TAX_ID: 'TAX_ID',
};

/** Derived from the KYC constants, so the two cannot list different documents. */
export const MANDATORY_DOCUMENT_TYPES: readonly KycDocumentRecordType[] = REQUIRED_DOCUMENT_TYPES.map(
  (type) => RECORD_TYPE_BY_KYC_TYPE[type],
);

/**
 * Every type a Driver may upload: the KYC documents plus the qualification certificates.
 * Completeness for onboarding still looks at MANDATORY_DOCUMENT_TYPES only.
 */
export const SUBMITTABLE_DOCUMENT_TYPES: readonly DriverDocumentType[] = [
  ...MANDATORY_DOCUMENT_TYPES,
  ...QUALIFICATION_DOCUMENT_TYPES,
];

const TYPES_REQUIRING_EXPIRY: ReadonlySet<DriverDocumentType> = new Set([
  ...EXPIRY_REQUIRED_TYPES.map((type) => RECORD_TYPE_BY_KYC_TYPE[type]),
  ...QUALIFICATION_DOCUMENT_TYPES,
]);

export const requiresExpiry = (type: DriverDocumentType): boolean =>
  TYPES_REQUIRING_EXPIRY.has(type);

/** The files a version needs before it can be verified. */
export const REQUIRED_FILE_ROLES: Readonly<
  Record<DriverDocumentType, readonly DriverDocumentFileRole[]>
> = {
  DRIVING_LICENCE: ['FRONT', 'BACK'],
  IDENTITY_DOCUMENT: ['FRONT', 'BACK'],
  DRIVER_SELFIE: ['SINGLE'],
  PROOF_OF_ADDRESS: ['SINGLE'],
  TAX_ID: ['SINGLE'],
  GROUP_2: ['SINGLE'],
  CMTVDE: ['SINGLE'],
};

export const hasRequiredFiles = (record: DocumentVersion): boolean =>
  REQUIRED_FILE_ROLES[record.type].every((role) => record.files.some((file) => file.role === role));

const AWAITING_REVIEW: ReadonlySet<DocumentVerificationStatus> = new Set([
  'SUBMITTED',
  'UNDER_REVIEW',
]);

const REFUSED: ReadonlySet<DocumentVerificationStatus> = new Set([
  'REJECTED',
  'RESUBMISSION_REQUIRED',
]);

/** A current version must have been verified. EXPIRED is a verified version marked as lapsed. */
const MAY_BE_CURRENT: ReadonlySet<DocumentVerificationStatus> = new Set(['VERIFIED', 'EXPIRED']);

export const isAwaitingReview = (status: DocumentVerificationStatus): boolean =>
  AWAITING_REVIEW.has(status);

export const isRefused = (status: DocumentVerificationStatus): boolean => REFUSED.has(status);

// ---- private files -------------------------------------------------------------------------------

export const isPrivateVersion = (record: DocumentVersion): boolean =>
  record.files.some((file) => file.storageKey !== null);

/**
 * What the legacy row holds in a URL column for a private document: not a URL and not a storage
 * key, only the file row's id, which `GET /driver-documents/files/:fileId/download-url` accepts.
 */
export const PRIVATE_REF_PREFIX = 'private-document:';

export const isPrivateRef = (value: string | null | undefined): boolean =>
  value?.startsWith(PRIVATE_REF_PREFIX) ?? false;

/** The reference to a private version (its front, or its only file), or null when it has none. */
export const privateRefOf = (record: DocumentVersion): string | null => {
  const file = record.files.find((f) => f.storageKey !== null && f.role !== 'BACK');
  return file?.id ? `${PRIVATE_REF_PREFIX}${file.id}` : null;
};

// ---- expiry --------------------------------------------------------------------------------------

/**
 * The first instant at which the document is expired. A stored instant is used as it is, which is
 * how EligibilityService reads it (`expiresAt <= now` is expired). A calendar date lapses at the
 * start of the following Lisbon day.
 */
export const expiryInstant = (expiry: DocumentExpiry): Date => {
  if (typeof expiry === 'string') {
    try {
      return getLisbonDayStart(addLisbonDays(parseLisbonDate(expiry), 1));
    } catch {
      throw new BadRequestError('A document expiry date must be a real date (YYYY-MM-DD).');
    }
  }
  if (!(expiry instanceof Date) || Number.isNaN(expiry.getTime())) {
    throw new BadRequestError('A document expiry must be a valid date.');
  }
  return new Date(expiry.getTime());
};

const assertNow = (now: Date): void => {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError('now must be a valid Date');
  }
};

export const isExpired = (expiry: DocumentExpiry | null, now: Date): boolean => {
  assertNow(now);
  return expiry !== null && expiryInstant(expiry).getTime() <= now.getTime();
};

// ---- state checks --------------------------------------------------------------------------------

/**
 * Refuses a history that cannot be reasoned about: another driver's record, a repeated or invalid
 * version, two current versions of one type, a current version that was never verified, or a file
 * without exactly one location.
 */
export const assertValidHistory = (history: readonly DocumentVersion[]): void => {
  const ids = new Set<string>();
  const versions = new Set<string>();
  const currentTypes = new Set<DriverDocumentType>();

  for (const record of history) {
    if (record.driverProfileId !== history[0].driverProfileId) {
      throw new ConflictError('Document history mixes records of different drivers.');
    }
    if (ids.has(record.id)) throw new ConflictError('Document history repeats a record.');
    ids.add(record.id);

    if (!SUBMITTABLE_DOCUMENT_TYPES.includes(record.type)) {
      throw new ConflictError(`Unknown document type: ${record.type}.`);
    }
    if (!Number.isInteger(record.version) || record.version < 1) {
      throw new ConflictError(`Invalid ${record.type} version: ${record.version}.`);
    }
    const key = `${record.type}:${record.version}`;
    if (versions.has(key)) {
      throw new ConflictError(`Duplicate ${record.type} version ${record.version}.`);
    }
    versions.add(key);

    if (record.isCurrent) {
      if (!MAY_BE_CURRENT.has(record.status)) {
        throw new ConflictError(`A ${record.status} ${record.type} version cannot be current.`);
      }
      if (currentTypes.has(record.type)) {
        throw new ConflictError(`More than one current ${record.type} version.`);
      }
      currentTypes.add(record.type);
    }

    if (record.expiresAt !== null) expiryInstant(record.expiresAt);

    const roles = new Set<DriverDocumentFileRole>();
    for (const file of record.files) {
      if (Boolean(file.storageKey?.trim()) === Boolean(file.legacyUrl?.trim())) {
        throw new ConflictError(`A ${record.type} file must have exactly one location.`);
      }
      if (roles.has(file.role)) {
        throw new ConflictError(`Duplicate ${file.role} file on a ${record.type} version.`);
      }
      roles.add(file.role);
    }
  }
};

// ---- selection -----------------------------------------------------------------------------------

export const versionsOfType = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
): DocumentVersion[] =>
  history.filter((record) => record.type === type).sort((a, b) => a.version - b.version);

export const latestVersion = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
): DocumentVersion | null => versionsOfType(history, type).at(-1) ?? null;

export const currentVersion = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
): DocumentVersion | null =>
  history.find((record) => record.type === type && record.isCurrent) ?? null;

export const nextDocumentVersion = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
): number => {
  assertValidHistory(history);
  return (latestVersion(history, type)?.version ?? 0) + 1;
};

// ---- validity ------------------------------------------------------------------------------------

export type DocumentInvalidReason =
  'NOT_CURRENT' | 'NOT_VERIFIED' | 'RECONCILIATION_REQUIRED' | 'EXPIRY_MISSING' | 'EXPIRED';

export type DocumentValidity = { valid: true } | { valid: false; reason: DocumentInvalidReason };

export const evaluateValidity = (record: DocumentVersion, now: Date): DocumentValidity => {
  assertNow(now);
  const invalid = (reason: DocumentInvalidReason): DocumentValidity => ({ valid: false, reason });

  if (record.status === 'EXPIRED') return invalid('EXPIRED');
  if (record.status !== 'VERIFIED') return invalid('NOT_VERIFIED');
  if (!record.isCurrent) return invalid('NOT_CURRENT');
  if (record.reconciliationRequired) return invalid('RECONCILIATION_REQUIRED');
  if (record.expiresAt === null) {
    return requiresExpiry(record.type) ? invalid('EXPIRY_MISSING') : { valid: true };
  }
  return isExpired(record.expiresAt, now) ? invalid('EXPIRED') : { valid: true };
};

/**
 * The verified document in force for a type, or null. Only the current version counts: neither a
 * pending replacement nor an older verified version ever stands in for it.
 */
export const effectiveVerifiedDocument = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
  now: Date,
): DocumentVersion | null => {
  assertValidHistory(history);
  const current = currentVersion(history, type);
  return current && evaluateValidity(current, now).valid ? current : null;
};

// ---- planning ------------------------------------------------------------------------------------

export interface DocumentChange {
  id: string;
  status: DocumentVerificationStatus;
  isCurrent: boolean;
  /** Present only for a review decision. */
  review?: { reviewedById: string | null; reviewedAt: Date; rejectionReason: string | null };
}

export interface DocumentPlan {
  outcome: 'APPLIED' | 'UNCHANGED';
  /** In write order: a version stops being current before another one starts. */
  changes: DocumentChange[];
}

export interface SubmissionPlan {
  create: {
    driverProfileId: string;
    type: DriverDocumentType;
    version: number;
    status: 'SUBMITTED';
    isCurrent: false;
    expiresAt: DocumentExpiry | null;
  };
  /** Earlier versions nobody has reviewed yet, which the new one replaces. Never the current one. */
  supersede: DocumentChange[];
}

export const planSubmission = (
  history: readonly DocumentVersion[],
  submission: {
    driverProfileId: string;
    type: DriverDocumentType;
    expiresAt: DocumentExpiry | null;
  },
): SubmissionPlan => {
  assertValidHistory(history);
  const { driverProfileId, type, expiresAt } = submission;

  if (history.some((record) => record.driverProfileId !== driverProfileId)) {
    throw new ConflictError('The document history belongs to another driver.');
  }
  if (!SUBMITTABLE_DOCUMENT_TYPES.includes(type)) {
    throw new BadRequestError(`Unknown document type: ${type}.`);
  }
  if (expiresAt === null) {
    if (requiresExpiry(type)) {
      throw new BadRequestError(`An expiry date is required for ${type}.`);
    }
  } else {
    expiryInstant(expiresAt);
  }

  return {
    create: {
      driverProfileId,
      type,
      version: nextDocumentVersion(history, type),
      status: 'SUBMITTED',
      isCurrent: false,
      expiresAt,
    },
    supersede: versionsOfType(history, type)
      .filter((record) => isAwaitingReview(record.status) && record.reviewedAt === null)
      .map((record) => ({ id: record.id, status: 'SUPERSEDED', isCurrent: false })),
  };
};

export type CurrentBlocker =
  | 'NOT_AWAITING_REVIEW'
  | 'NEWER_VERSION_EXISTS'
  | 'RECONCILIATION_REQUIRED'
  | 'MISSING_REQUIRED_FILES'
  | 'EXPIRY_MISSING'
  | 'EXPIRED';

const findVersion = (history: readonly DocumentVersion[], id: string): DocumentVersion => {
  const record = history.find((candidate) => candidate.id === id);
  if (!record) throw new NotFoundError('Document version');
  return record;
};

/** Why verifying this version may not make it current, or null when it may. */
export const currentBlocker = (
  history: readonly DocumentVersion[],
  id: string,
  now: Date,
): CurrentBlocker | null => {
  assertValidHistory(history);
  assertNow(now);
  const record = findVersion(history, id);

  if (!isAwaitingReview(record.status)) return 'NOT_AWAITING_REVIEW';
  if (latestVersion(history, record.type)?.id !== record.id) return 'NEWER_VERSION_EXISTS';
  if (record.reconciliationRequired) return 'RECONCILIATION_REQUIRED';
  if (!hasRequiredFiles(record)) return 'MISSING_REQUIRED_FILES';
  if (record.expiresAt === null) return requiresExpiry(record.type) ? 'EXPIRY_MISSING' : null;
  return isExpired(record.expiresAt, now) ? 'EXPIRED' : null;
};

const BLOCKER_MESSAGES: Record<CurrentBlocker, string> = {
  NOT_AWAITING_REVIEW: 'this version is not awaiting review',
  NEWER_VERSION_EXISTS: 'a newer version has been submitted',
  RECONCILIATION_REQUIRED: 'this version must be reconciled first',
  MISSING_REQUIRED_FILES: 'a required file is missing (licence and ID need FRONT and BACK)',
  EXPIRY_MISSING: 'this document needs an expiry date',
  EXPIRED: 'this document has expired',
};

/** Null records a decision whose reviewer is unknown; a blank id is a mistake. */
const assertReviewer = (reviewedById: string | null): void => {
  if (reviewedById !== null && !reviewedById.trim()) {
    throw new BadRequestError('A reviewer is required.');
  }
};

export const planApproval = (
  history: readonly DocumentVersion[],
  id: string,
  review: { reviewedById: string | null; now: Date },
): DocumentPlan => {
  assertValidHistory(history);
  assertReviewer(review.reviewedById);
  const record = findVersion(history, id);

  if (record.isCurrent && record.status === 'VERIFIED')
    return { outcome: 'UNCHANGED', changes: [] };

  const blocker = currentBlocker(history, id, review.now);
  if (blocker) throw new ConflictError(`Cannot approve: ${BLOCKER_MESSAGES[blocker]}.`);

  const previous = currentVersion(history, record.type);
  return {
    outcome: 'APPLIED',
    changes: [
      // The earlier version keeps the status it earned; it only stops being current.
      ...(previous ? [{ id: previous.id, status: previous.status, isCurrent: false }] : []),
      {
        id: record.id,
        status: 'VERIFIED',
        isCurrent: true,
        review: {
          reviewedById: review.reviewedById,
          reviewedAt: new Date(review.now.getTime()),
          rejectionReason: null,
        },
      },
    ],
  };
};

/** Rejects a version awaiting review. Withdrawing an already verified version is not this. */
export const planRejection = (
  history: readonly DocumentVersion[],
  id: string,
  review: { reviewedById: string | null; now: Date; reason: string },
): DocumentPlan => {
  assertValidHistory(history);
  assertReviewer(review.reviewedById);
  assertNow(review.now);
  const reason = review.reason.trim();
  if (!reason) throw new BadRequestError('A rejection reason is required.');
  const record = findVersion(history, id);

  if (record.status === 'REJECTED') return { outcome: 'UNCHANGED', changes: [] };
  if (!isAwaitingReview(record.status)) {
    throw new ConflictError(`Cannot reject: ${BLOCKER_MESSAGES.NOT_AWAITING_REVIEW}.`);
  }

  return {
    outcome: 'APPLIED',
    changes: [
      {
        id: record.id,
        status: 'REJECTED',
        isCurrent: false,
        review: {
          reviewedById: review.reviewedById,
          reviewedAt: new Date(review.now.getTime()),
          rejectionReason: reason,
        },
      },
    ],
  };
};

// ---- completeness --------------------------------------------------------------------------------

export type DocumentTypeState =
  | 'VALID'
  | 'MISSING'
  | 'PENDING'
  | 'REJECTED'
  | 'EXPIRED'
  | 'EXPIRY_MISSING'
  | 'RECONCILIATION_REQUIRED';

export interface DocumentTypeAssessment {
  type: DriverDocumentType;
  state: DocumentTypeState;
  /** The newest version is awaiting review. */
  awaitingReview: boolean;
}

export interface MandatoryDocumentsAssessment {
  documents: DocumentTypeAssessment[];
  /** Every mandatory document is either valid or awaiting review: nothing is left to upload. */
  submissionComplete: boolean;
  /** Every mandatory document is valid now. */
  verificationComplete: boolean;
}

const stateOfType = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
  now: Date,
): DocumentTypeState => {
  const current = currentVersion(history, type);
  if (current) {
    const validity = evaluateValidity(current, now);
    if (validity.valid) return 'VALID';
    return validity.reason === 'EXPIRED' || validity.reason === 'EXPIRY_MISSING'
      ? validity.reason
      : 'RECONCILIATION_REQUIRED';
  }

  const latest = latestVersion(history, type);
  if (!latest) return 'MISSING';
  if (isAwaitingReview(latest.status)) return 'PENDING';
  if (isRefused(latest.status)) return 'REJECTED';
  // Verified, expired or superseded, yet nothing is current.
  return 'RECONCILIATION_REQUIRED';
};

export const assessMandatoryDocuments = (
  history: readonly DocumentVersion[],
  now: Date,
): MandatoryDocumentsAssessment => {
  assertValidHistory(history);
  assertNow(now);

  const documents = MANDATORY_DOCUMENT_TYPES.map((type): DocumentTypeAssessment => {
    const latest = latestVersion(history, type);
    return {
      type,
      state: stateOfType(history, type, now),
      awaitingReview: latest !== null && isAwaitingReview(latest.status),
    };
  });

  return {
    documents,
    submissionComplete: documents.every((d) => d.state === 'VALID' || d.awaitingReview),
    verificationComplete: documents.every((d) => d.state === 'VALID'),
  };
};
