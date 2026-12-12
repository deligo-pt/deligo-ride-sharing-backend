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
 * A URL column gets a record's `legacyUrl`, or for a private document an opaque reference to the
 * file row (never anything derived from the storage key).
 *
 * Once a driver has any private version, a slot the stored row already fills is kept as it is
 * unless a private version replaces it: the URL-based flow writes the row itself, and its licence
 * and identity versions can never be VERIFIED, so they cannot be rebuilt from the records.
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
  isPrivateVersion,
  isRefused,
  latestVersion,
  privateRefOf,
  requiresExpiry,
  versionsOfType,
  type DocumentVersion,
} from './driver-document.policy';
import type { KycDocumentRecordType } from './driver-document.qualification';

type UrlColumn =
  'drivingLicenseUrl' | 'nationalIdUrl' | 'driverSelfieUrl' | 'proofOfAddressUrl' | 'taxIdUrl';

type ExpiryColumn =
  'drivingLicenseExpiresAt' | 'nationalIdExpiresAt' | 'proofOfAddressExpiresAt' | 'taxIdExpiresAt';

export const LEGACY_COLUMNS: Readonly<
  Record<KycDocumentRecordType, { url: UrlColumn; expiry: ExpiryColumn | null }>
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
  | 'PRIVATE_FILE_HAS_NO_REFERENCE'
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
  | {
      outcome: 'PROJECTED';
      projection: LegacyDocumentProjection;
      /** A shown document is refused: the driver has something left to resubmit. */
      hasRejectedDocument: boolean;
    }
  | { outcome: 'RECONCILIATION_REQUIRED'; problems: ProjectionProblem[] };

interface Selected {
  type: KycDocumentRecordType;
  url: string;
  expiresAt: Date | null;
  status: 'APPROVED' | 'PENDING' | 'REJECTED';
  reviewedAt: Date | null;
  rejectionReason: string | null;
}

/** The row's status before any suspension. */
const baseStatus = (row: LegacyDocumentProjection): DocumentStatus =>
  SUSPENDED_DOCUMENT_STATUSES.has(row.verificationStatus)
    ? (row.previousVerificationStatus ?? 'PENDING')
    : row.verificationStatus;

/** A slot the stored row keeps, with the standing of the URL it holds. */
const keptSlot = (
  history: readonly DocumentVersion[],
  type: KycDocumentRecordType,
  existing: LegacyDocumentProjection,
  url: string,
): Selected => {
  const record = versionsOfType(history, type)
    .filter((r) => r.files.some((file) => file.legacyUrl === url))
    .at(-1);
  const base = baseStatus(existing);
  let status: Selected['status'] =
    base === 'APPROVED' || base === 'REJECTED' ? base : ('PENDING' as const);
  if (record && base !== 'APPROVED') {
    // `reviewedAt` on a version still awaiting review: accepted in KYC review, never VERIFIED.
    status = isRefused(record.status)
      ? 'REJECTED'
      : record.isCurrent || record.reviewedAt
        ? 'APPROVED'
        : 'PENDING';
  }
  const { expiry } = LEGACY_COLUMNS[type];
  return {
    type,
    url,
    expiresAt: expiry === null ? null : existing[expiry],
    status,
    reviewedAt: status === 'PENDING' ? null : existing.reviewedAt,
    rejectionReason: status === 'REJECTED' ? existing.rejectionReason : null,
  };
};

/** The private version that takes over a slot the row already fills, or null to keep the slot. */
const privateReplacement = (
  history: readonly DocumentVersion[],
  type: KycDocumentRecordType,
  existing: LegacyDocumentProjection,
): DocumentVersion | null => {
  const versions = versionsOfType(history, type);
  const current = currentVersion(history, type);
  // A later URL-based submission has already rewritten the slot an older current version held.
  const outdated =
    current !== null && versions.some((r) => !isPrivateVersion(r) && r.version > current.version);
  if (current && !outdated) return isPrivateVersion(current) ? current : null;

  const latest = latestVersion(history, type);
  if (!latest || !isPrivateVersion(latest)) return null;
  // Nothing unverified ever takes the place of an approved document.
  return baseStatus(existing) === 'APPROVED' ? null : latest;
};

const selectForType = (
  history: readonly DocumentVersion[],
  type: KycDocumentRecordType,
  existing: LegacyDocumentProjection | null,
  now: Date,
): Selected | ProjectionProblemCode => {
  const columns = LEGACY_COLUMNS[type];
  const current = currentVersion(history, type);
  let record = current ?? latestVersion(history, type);

  const storedUrl = existing?.[columns.url] ?? null;
  if (existing && storedUrl !== null && history.some(isPrivateVersion)) {
    const replacement = privateReplacement(history, type, existing);
    if (!replacement) return keptSlot(history, type, existing, storedUrl);
    record = replacement;
  }

  if (!record) return 'NO_DOCUMENT';
  if (record.reconciliationRequired) return 'RECORD_FLAGGED';
  const shownAsCurrent = record.isCurrent;
  if (!shownAsCurrent && !isAwaitingReview(record.status) && !isRefused(record.status)) {
    return 'INCONSISTENT_STATUS';
  }

  if (record.files.length === 0) return 'NO_FILE';
  let url: string | null;
  if (isPrivateVersion(record)) {
    url = privateRefOf(record);
    if (url === null) return 'PRIVATE_FILE_HAS_NO_REFERENCE';
  } else {
    // The legacy column holds one URL: which of a front and a back is meant would be a guess.
    url = record.files.length === 1 ? record.files[0].legacyUrl : null;
    if (url === null) return 'SEVERAL_FILES';
  }

  const expiresAt = record.expiresAt === null ? null : expiryInstant(record.expiresAt);

  if (shownAsCurrent) {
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
    storedUrl === url &&
    storedExpiry.getTime() !== expiresAt?.getTime()
  ) {
    return 'EXPIRY_CONFLICT';
  }

  const status = shownAsCurrent ? 'APPROVED' : isRefused(record.status) ? 'REJECTED' : 'PENDING';
  return {
    type,
    url,
    expiresAt,
    status,
    reviewedAt: record.reviewedAt,
    rejectionReason: record.rejectionReason,
  };
};

/** The status of the documents themselves, before any suspension. */
const documentsStatus = (selected: readonly Selected[]): DocumentStatus => {
  if (selected.some((slot) => slot.status === 'REJECTED')) return 'REJECTED';
  return selected.every((slot) => slot.status === 'APPROVED') ? 'APPROVED' : 'PENDING';
};

const reviewFields = (
  selected: readonly Selected[],
  status: DocumentStatus,
): Pick<LegacyDocumentProjection, 'rejectionReason' | 'reviewedAt'> => {
  const decided =
    status === 'APPROVED'
      ? selected
      : status === 'REJECTED'
        ? selected.filter((slot) => slot.status === 'REJECTED')
        : [];
  const times = decided.flatMap((slot) => (slot.reviewedAt ? [slot.reviewedAt.getTime()] : []));
  const reasons =
    status === 'REJECTED'
      ? decided.flatMap((slot) => (slot.rejectionReason ? [slot.rejectionReason] : []))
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

  const computed = documentsStatus(selected);
  const sameDocuments =
    existing !== null &&
    history.some(isPrivateVersion) &&
    selected.every(({ type, url }) => existing[LEGACY_COLUMNS[type].url] === url);
  // A rejected row stays rejected (a rejection of the driver's whole set may name no version) until
  // a document it shows changes, which for a replacement of a verified one means its approval.
  const standingRejection =
    sameDocuments && existing.verificationStatus === 'REJECTED' && computed !== 'REJECTED';
  // An approval of the same documents keeps when it was given.
  const standingApproval =
    sameDocuments && existing.verificationStatus === 'APPROVED' && computed === 'APPROVED';
  const status = standingRejection ? 'REJECTED' : computed;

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
  const url = (type: KycDocumentRecordType): string => byType.get(type)!.url;
  const expiry = (type: KycDocumentRecordType): Date | null => byType.get(type)!.expiresAt;

  return {
    outcome: 'PROJECTED',
    hasRejectedDocument: computed === 'REJECTED',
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
        ...(standingRejection || standingApproval
          ? { rejectionReason: existing.rejectionReason, reviewedAt: existing.reviewedAt }
          : reviewFields(selected, status)),
      }),
    },
  };
};
