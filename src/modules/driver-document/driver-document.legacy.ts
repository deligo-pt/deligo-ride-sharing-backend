/**
 * How the old URL-based KYC flow (`POST /kyc/documents` and the KYC review routes) maps onto
 * document versions. Pure, like `driver-document.policy`.
 *
 * The old flow keeps behaving as it did on the legacy row. Beside it:
 *  - each submitted URL becomes a version with one SINGLE file;
 *  - a licence or identity version has no identified front and back, so it is flagged for
 *    reconciliation and is never marked VERIFIED, though an admin's approval is recorded on it;
 *    the same goes for any other version already flagged (the backfill can flag one);
 *  - KYC review decides what the legacy row shows. A private document is verified only by its own
 *    review, so approval waits for that; rejection also rejects the shown ones still pending.
 */
import type { DriverDocument, DriverDocumentType } from '@prisma/client';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import {
  MANDATORY_DOCUMENT_TYPES,
  REQUIRED_FILE_ROLES,
  assertValidHistory,
  currentVersion,
  expiryInstant,
  isAwaitingReview,
  isExpired,
  isPrivateRef,
  isPrivateVersion,
  requiresExpiry,
  planApproval,
  planRejection,
  planSubmission,
  privateRefOf,
  versionsOfType,
  type DocumentChange,
  type DocumentVersion,
  type SubmissionPlan,
} from './driver-document.policy';
import {
  isQualificationType,
  type KycDocumentRecordType,
} from './driver-document.qualification';
import { LEGACY_COLUMNS } from './driver-document.projection';

export const LEGACY_UNIDENTIFIED_SIDES =
  'Legacy single file: the front and back are not identified.';
export const LEGACY_ACCEPTED_UNIDENTIFIED_SIDES =
  'Approved in KYC review as a single legacy file; the front and back are not identified.';

/** The newest version of a type that is current or awaiting review. */
export const standingVersion = (
  history: readonly DocumentVersion[],
  type: DriverDocumentType,
): DocumentVersion | null =>
  versionsOfType(history, type)
    .filter((record) => record.isCurrent || isAwaitingReview(record.status))
    .at(-1) ?? null;

const needsBothSides = (type: DriverDocumentType): boolean => REQUIRED_FILE_ROLES[type].length > 1;

const sameExpiry = (a: DocumentVersion['expiresAt'], b: Date | null): boolean =>
  (a === null ? null : expiryInstant(a).getTime()) === (b === null ? null : b.getTime());

export interface LegacySubmittedDocument {
  type: DriverDocumentType;
  url: string;
  expiresAt: Date | null;
}

export interface LegacySubmissionPlan {
  create: (SubmissionPlan['create'] & { url: string; reconciliationReason: string | null })[];
  supersede: DocumentChange[];
}

/**
 * A URL-based submission always carries every document. One that repeats the URL and date already
 * standing for its type is not a renewal of it and creates no version.
 */
export const planLegacySubmission = (
  history: readonly DocumentVersion[],
  driverProfileId: string,
  documents: readonly LegacySubmittedDocument[],
): LegacySubmissionPlan => {
  assertValidHistory(history);
  const plan: LegacySubmissionPlan = { create: [], supersede: [] };

  for (const { type, url, expiresAt } of documents) {
    const standing = standingVersion(history, type);
    if (
      standing &&
      !isPrivateVersion(standing) &&
      standing.files.length === 1 &&
      standing.files[0].legacyUrl === url &&
      sameExpiry(standing.expiresAt, expiresAt)
    ) {
      continue;
    }
    const { create, supersede } = planSubmission(history, { driverProfileId, type, expiresAt });
    plan.create.push({
      ...create,
      url,
      reconciliationReason: needsBothSides(type) ? LEGACY_UNIDENTIFIED_SIDES : null,
    });
    plan.supersede.push(...supersede);
  }
  return plan;
};

export type LegacyReviewChange = DocumentChange & { reconciliationReason?: string };

export type LegacyUrls = Pick<
  DriverDocument,
  (typeof LEGACY_COLUMNS)[keyof typeof LEGACY_COLUMNS]['url']
>;

/**
 * The version changes that go with a KYC review of the legacy row. Throws when the decision may not
 * be taken. An already verified version is never changed to REJECTED.
 */
export const planLegacyReview = (
  history: readonly DocumentVersion[],
  row: LegacyUrls,
  decision: 'APPROVE' | 'REJECT',
  review: { reviewedById: string | null; now: Date; reason?: string | null },
): LegacyReviewChange[] => {
  assertValidHistory(history);

  /** The versions that hold the very files the legacy row shows the reviewer. */
  const shown: DocumentVersion[] = [];
  /** Types for which the row does not show what would be approved. */
  const unverified: DriverDocumentType[] = [];

  for (const type of MANDATORY_DOCUMENT_TYPES) {
    const value = row[LEGACY_COLUMNS[type].url];
    if (isPrivateRef(value)) {
      const record = versionsOfType(history, type).find((r) => privateRefOf(r) === value);
      if (record) shown.push(record);
      if (!record?.isCurrent) unverified.push(type);
      continue;
    }
    const standing = standingVersion(history, type);
    if (!standing) continue;
    if (isPrivateVersion(standing)) {
      // A newer private file the row does not show yet: this approval would not cover it.
      if (!standing.isCurrent) unverified.push(type);
    } else if (standing.files.length === 1 && standing.files[0].legacyUrl === value) {
      shown.push(standing);
    }
  }
  const pending = shown.filter(
    (record) => isAwaitingReview(record.status) && record.reviewedAt === null,
  );
  const rejectionOf = (record: DocumentVersion): DocumentChange[] =>
    planRejection(history, record.id, {
      reviewedById: review.reviewedById,
      now: review.now,
      reason: review.reason?.trim() || 'Rejected in KYC review',
    }).changes;

  if (decision === 'REJECT') return pending.flatMap(rejectionOf);

  if (unverified.length > 0) {
    throw new ConflictError(
      `Cannot approve yet: private document(s) not verified: ${unverified.join(', ')}. Review them individually first.`,
    );
  }
  const expired = shown.filter((record) => isExpired(record.expiresAt, review.now));
  if (expired.length > 0) {
    throw new ConflictError(
      `Cannot approve: expired document(s): ${expired.map((record) => record.type).join(', ')}.`,
    );
  }

  return pending.flatMap((record): LegacyReviewChange[] => {
    const bothSides = needsBothSides(record.type);
    if (!bothSides && !record.reconciliationRequired) {
      return planApproval(history, record.id, review).changes;
    }
    // Accepted, but not VERIFIED. An older current version is no longer what is accepted.
    const previous = currentVersion(history, record.type);
    return [
      ...(previous ? [{ id: previous.id, status: previous.status, isCurrent: false }] : []),
      {
        id: record.id,
        status: record.status,
        isCurrent: false,
        review: {
          reviewedById: review.reviewedById,
          reviewedAt: new Date(review.now.getTime()),
          rejectionReason: null,
        },
        // A version flagged for another cause keeps its own reason.
        ...(bothSides ? { reconciliationReason: LEGACY_ACCEPTED_UNIDENTIFIED_SIDES } : {}),
      },
    ];
  });
};

// ---- reconciliation ------------------------------------------------------------------------------

export interface ReconcilableDetails {
  id: string;
  documentNumber: string | null;
  issuedAt: Date | null;
  reviewedById: string | null;
  reconciliationReason: string | null;
}

export interface ReconciliationInput {
  documentNumber?: string;
  issuedAt?: Date;
  expiresAt?: Date;
  note?: string;
}

type ExpiryColumn = NonNullable<(typeof LEGACY_COLUMNS)[KycDocumentRecordType]['expiry']>;

export type ReconciliationRow = LegacyUrls &
  Pick<DriverDocument, ExpiryColumn | 'verificationStatus'>;

export type ReconciliationPlan =
  | { outcome: 'UNCHANGED' }
  | {
      outcome: 'APPLIED';
      becameCurrent: boolean;
      /** The version that stops being current because this one takes its place. */
      demote: string | null;
      data: {
        status: DocumentVersion['status'];
        isCurrent: boolean;
        reconciliationRequired: false;
        reconciliationReason: string;
        reviewedById?: string;
        reviewedAt?: Date;
        documentNumber?: string;
        issuedAt?: Date;
        expiresAt?: Date;
      };
      /** A corrected expiry for the file the legacy row shows. Nothing else on the row changes. */
      rowExpiry: Partial<Record<ExpiryColumn, Date>> | null;
      changedFields: string[];
    };

const asText = (value: string | Date | null): string =>
  value === null ? 'none' : value instanceof Date ? value.toISOString() : value;

/**
 * An administrator's resolution of a flagged version. It does not decide a document nobody has
 * reviewed. A licence or identity version accepted in KYC review becomes the VERIFIED current one
 * if the approved row still shows it. The earlier reason and review stay in the reason text.
 */
export const planReconciliation = (
  history: readonly DocumentVersion[],
  details: ReconcilableDetails,
  row: ReconciliationRow | null,
  input: ReconciliationInput,
  review: { reviewedById: string; now: Date },
): ReconciliationPlan => {
  assertValidHistory(history);
  const record = history.find((candidate) => candidate.id === details.id);
  if (!record) throw new NotFoundError('Document version');

  const oldExpiry = record.expiresAt === null ? null : expiryInstant(record.expiresAt);
  const changed = (
    [
      ['documentNumber', details.documentNumber, input.documentNumber],
      ['issuedAt', details.issuedAt, input.issuedAt],
      ['expiresAt', oldExpiry, input.expiresAt],
    ] as const
  ).filter(([, before, after]) => after !== undefined && asText(after) !== asText(before));

  if (!record.reconciliationRequired) {
    if (changed.length === 0) return { outcome: 'UNCHANGED' };
    throw new ConflictError('This document is not flagged for reconciliation.');
  }
  const awaiting = isAwaitingReview(record.status);
  if (awaiting && record.reviewedAt === null) {
    throw new ConflictError('This document has not been reviewed. Decide it first.');
  }

  // A qualification certificate has no column on the legacy row.
  const columns = isQualificationType(record.type) ? null : LEGACY_COLUMNS[record.type];
  const urlColumn = columns?.url ?? null;
  const expiryColumn = columns?.expiry ?? null;
  if (input.expiresAt && columns !== null && expiryColumn === null) {
    throw new BadRequestError(`${record.type} has no expiry date.`);
  }
  const expiresAt = input.expiresAt ?? oldExpiry;
  const issuedAt = input.issuedAt ?? details.issuedAt;
  if (issuedAt && expiresAt && expiresAt.getTime() <= issuedAt.getTime()) {
    throw new BadRequestError('expiresAt must be after issuedAt.');
  }

  const shownUrl = urlColumn === null ? null : (row?.[urlColumn] ?? null);
  const shown =
    shownUrl !== null &&
    versionsOfType(history, record.type)
      .filter((r) => r.files.some((file) => file.legacyUrl === shownUrl))
      .at(-1)?.id === record.id;
  const current = currentVersion(history, record.type);
  const promote =
    awaiting &&
    shown &&
    row?.verificationStatus === 'APPROVED' &&
    !(current && current.version > record.version);

  if (record.isCurrent || promote) {
    if (expiresAt === null && requiresExpiry(record.type)) {
      throw new ConflictError('This document needs an expiry date: send expiresAt.');
    }
    if (isExpired(expiresAt, review.now)) {
      throw new ConflictError(
        'This document has expired: send a corrected expiresAt, or the driver must submit a new one.',
      );
    }
  }

  const trail = [
    `Reconciled ${review.now.toISOString()} by ${review.reviewedById}.`,
    `Reviewed before: ${asText(record.reviewedAt)} by ${details.reviewedById ?? 'unknown'}.`,
    ...changed.map(([field, before, after]) => `${field}: ${asText(before)} -> ${asText(after!)}.`),
    ...(input.note ? [`Note: ${input.note}`] : []),
  ].join(' ');
  // A superseded version nobody reviewed must not start to look reviewed.
  const wasReviewed = record.status !== 'SUPERSEDED' || record.reviewedAt !== null;

  return {
    outcome: 'APPLIED',
    becameCurrent: promote,
    demote: promote && current && current.id !== record.id ? current.id : null,
    data: {
      status: promote ? 'VERIFIED' : record.status,
      isCurrent: promote || record.isCurrent,
      reconciliationRequired: false,
      reconciliationReason: [details.reconciliationReason, trail].filter(Boolean).join('\n'),
      ...(wasReviewed ? { reviewedById: review.reviewedById, reviewedAt: review.now } : {}),
      documentNumber: input.documentNumber,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
    },
    rowExpiry:
      input.expiresAt && shown && expiryColumn ? { [expiryColumn]: input.expiresAt } : null,
    changedFields: changed.map(([field]) => field),
  };
};
