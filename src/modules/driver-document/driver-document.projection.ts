/**
 * Builds the legacy `DriverDocument` row from the versioned records. Pure, like
 * `driver-document.policy`. The legacy row is what the existing KYC API returns and what
 * EligibilityService and the expiry reminders read, so it is either built completely and safely or
 * not at all: on anything missing or ambiguous the result is RECONCILIATION_REQUIRED with no
 * fields, and the caller must leave the stored row as it is.
 *
 * Per document type the row shows the current version; with no current version, the newest one.
 * So a replacement that is pending or rejected does not disturb a verified document.
 *
 * A URL is only ever copied from a record's `legacyUrl`. Nothing is derived from a storage key, so
 * a document held in private storage cannot be projected.
 */
import type { DocumentStatus, DriverDocument, DriverDocumentType } from '@prisma/client';
import { SUSPENDED_DOCUMENT_STATUSES } from '../kyc/kyc.policy';
import {
  MANDATORY_DOCUMENT_TYPES,
  assertValidHistory,
  currentVersion,
  expiryInstant,
  isAwaitingReview,
  isExpired,
  isRefused,
  latestVersion,
  requiresExpiry,
  type DocumentVersion,
} from './driver-document.policy';

type UrlColumn =
  'drivingLicenseUrl' | 'nationalIdUrl' | 'driverSelfieUrl' | 'proofOfAddressUrl' | 'taxIdUrl';

type ExpiryColumn =
  'drivingLicenseExpiresAt' | 'nationalIdExpiresAt' | 'proofOfAddressExpiresAt' | 'taxIdExpiresAt';

export const LEGACY_COLUMNS: Readonly<
  Record<DriverDocumentType, { url: UrlColumn; expiry: ExpiryColumn | null }>
> = {
  DRIVING_LICENCE: { url: 'drivingLicenseUrl', expiry: 'drivingLicenseExpiresAt' },
  IDENTITY_DOCUMENT: { url: 'nationalIdUrl', expiry: 'nationalIdExpiresAt' },
  DRIVER_SELFIE: { url: 'driverSelfieUrl', expiry: null },
  PROOF_OF_ADDRESS: { url: 'proofOfAddressUrl', expiry: 'proofOfAddressExpiresAt' },
  TAX_ID: { url: 'taxIdUrl', expiry: 'taxIdExpiresAt' },
};

/** The legacy columns the records can speak for. `reviewNote` has no source and is not touched. */
export type LegacyDocumentProjection = Pick<
  DriverDocument,
  | UrlColumn
  | ExpiryColumn
  | 'verificationStatus'
  | 'previousVerificationStatus'
  | 'rejectionReason'
  | 'reviewedAt'
>;

export type ProjectionProblemCode =
  | 'NO_DOCUMENT'
  | 'RECORD_FLAGGED'
  | 'INCONSISTENT_STATUS'
  | 'NO_FILE'
  | 'PRIVATE_FILE_HAS_NO_URL'
  | 'SEVERAL_FILES'
  | 'EXPIRY_MISSING'
  | 'EXPIRY_NOT_REPRESENTABLE'
  | 'EXPIRY_CONFLICT'
  | 'SUSPENSION_WOULD_RESTORE_APPROVAL';

export interface ProjectionProblem {
  /** Null when the problem is with the row as a whole. */
  type: DriverDocumentType | null;
  code: ProjectionProblemCode;
}

export type LegacyProjectionResult =
  | { outcome: 'PROJECTED'; projection: LegacyDocumentProjection }
  | { outcome: 'RECONCILIATION_REQUIRED'; problems: ProjectionProblem[] };

interface Selected {
  type: DriverDocumentType;
  record: DocumentVersion;
  url: string;
  expiresAt: Date | null;
}

const selectForType = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
  existing: LegacyDocumentProjection | null,
  now: Date,
): Selected | ProjectionProblemCode => {
  const current = currentVersion(history, type);
  const record = current ?? latestVersion(history, type);
  if (!record) return 'NO_DOCUMENT';
  if (record.reconciliationRequired) return 'RECORD_FLAGGED';
  if (!current && !isAwaitingReview(record.status) && !isRefused(record.status)) {
    return 'INCONSISTENT_STATUS';
  }

  if (record.files.length === 0) return 'NO_FILE';
  if (record.files.some((file) => file.storageKey !== null)) return 'PRIVATE_FILE_HAS_NO_URL';
  // The legacy column holds one URL: which of a front and a back is meant would be a guess.
  const url = record.files.length === 1 ? record.files[0].legacyUrl : null;
  if (url === null) return 'SEVERAL_FILES';

  const columns = LEGACY_COLUMNS[type];
  const expiresAt = record.expiresAt === null ? null : expiryInstant(record.expiresAt);

  if (current) {
    if (expiresAt === null && requiresExpiry(type)) return 'EXPIRY_MISSING';
    const expired = isExpired(record.expiresAt, now);
    if (record.status === 'EXPIRED' && !expired) return 'INCONSISTENT_STATUS';
    // An approved row says nothing about expiry unless it has a column to put the date in.
    if (expired && columns.expiry === null) return 'EXPIRY_NOT_REPRESENTABLE';
  }

  // The same file with a different date on the legacy row: neither can be assumed right, and
  // clearing or moving the date could let an expired document pass eligibility.
  const storedExpiry = columns.expiry === null ? null : (existing?.[columns.expiry] ?? null);
  if (
    storedExpiry !== null &&
    existing?.[columns.url] === url &&
    storedExpiry.getTime() !== expiresAt?.getTime()
  ) {
    return 'EXPIRY_CONFLICT';
  }

  return { type, record, url, expiresAt };
};

/** The status of the documents themselves, before any suspension. */
const documentsStatus = (selected: readonly Selected[]): DocumentStatus => {
  if (selected.every(({ record }) => record.isCurrent)) return 'APPROVED';
  return selected.some(({ record }) => !record.isCurrent && isRefused(record.status))
    ? 'REJECTED'
    : 'PENDING';
};

const reviewFields = (
  selected: readonly Selected[],
  status: DocumentStatus,
): Pick<LegacyDocumentProjection, 'rejectionReason' | 'reviewedAt'> => {
  const decided =
    status === 'APPROVED'
      ? selected
      : status === 'REJECTED'
        ? selected.filter(({ record }) => !record.isCurrent && isRefused(record.status))
        : [];
  const times = decided.flatMap(({ record }) =>
    record.reviewedAt ? [record.reviewedAt.getTime()] : [],
  );
  const reasons =
    status === 'REJECTED'
      ? decided.flatMap(({ record }) => (record.rejectionReason ? [record.rejectionReason] : []))
      : [];

  return {
    rejectionReason: reasons.length > 0 ? [...new Set(reasons)].join('; ') : null,
    reviewedAt: times.length > 0 ? new Date(Math.max(...times)) : null,
  };
};

/**
 * Keeps a suspension or temporary block on the row. Its status, the status to restore, and the
 * reason and time recorded with it stay exactly as stored.
 */
export const applySuspensionOverlay = (
  existing: LegacyDocumentProjection | null,
  base: Pick<LegacyDocumentProjection, 'verificationStatus' | 'rejectionReason' | 'reviewedAt'>,
): Pick<
  LegacyDocumentProjection,
  'verificationStatus' | 'previousVerificationStatus' | 'rejectionReason' | 'reviewedAt'
> => {
  if (existing && SUSPENDED_DOCUMENT_STATUSES.has(existing.verificationStatus)) {
    return {
      verificationStatus: existing.verificationStatus,
      previousVerificationStatus: existing.previousVerificationStatus,
      rejectionReason: existing.rejectionReason,
      reviewedAt: existing.reviewedAt,
    };
  }
  return { ...base, previousVerificationStatus: null };
};

export const projectLegacyDocument = (input: {
  history: readonly DocumentVersion[];
  /** The stored legacy row, if there is one. */
  existing: LegacyDocumentProjection | null;
  now: Date;
}): LegacyProjectionResult => {
  const { history, existing, now } = input;
  assertValidHistory(history);

  const selected: Selected[] = [];
  const problems: ProjectionProblem[] = [];
  for (const type of MANDATORY_DOCUMENT_TYPES) {
    const result = selectForType(history, type, existing, now);
    if (typeof result === 'string') problems.push({ type, code: result });
    else selected.push(result);
  }
  if (problems.length > 0) return { outcome: 'RECONCILIATION_REQUIRED', problems };

  const status = documentsStatus(selected);

  // Lifting a suspension restores the recorded status. It must not restore an approval that the
  // documents no longer support.
  if (
    existing &&
    SUSPENDED_DOCUMENT_STATUSES.has(existing.verificationStatus) &&
    existing.previousVerificationStatus === 'APPROVED' &&
    status !== 'APPROVED'
  ) {
    return {
      outcome: 'RECONCILIATION_REQUIRED',
      problems: [{ type: null, code: 'SUSPENSION_WOULD_RESTORE_APPROVAL' }],
    };
  }

  const byType = new Map(selected.map((entry) => [entry.type, entry]));
  const url = (type: DriverDocumentType): string => byType.get(type)!.url;
  const expiry = (type: DriverDocumentType): Date | null => byType.get(type)!.expiresAt;

  return {
    outcome: 'PROJECTED',
    projection: {
      drivingLicenseUrl: url('DRIVING_LICENCE'),
      drivingLicenseExpiresAt: expiry('DRIVING_LICENCE'),
      nationalIdUrl: url('IDENTITY_DOCUMENT'),
      nationalIdExpiresAt: expiry('IDENTITY_DOCUMENT'),
      driverSelfieUrl: url('DRIVER_SELFIE'),
      proofOfAddressUrl: url('PROOF_OF_ADDRESS'),
      proofOfAddressExpiresAt: expiry('PROOF_OF_ADDRESS'),
      taxIdUrl: url('TAX_ID'),
      taxIdExpiresAt: expiry('TAX_ID'),
      ...applySuspensionOverlay(existing, {
        verificationStatus: status,
        ...reviewFields(selected, status),
      }),
    },
  };
};
