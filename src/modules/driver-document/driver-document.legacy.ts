/**
 * How the old URL-based KYC flow (`POST /kyc/documents` and the KYC review routes) maps onto
 * document versions. Pure, like `driver-document.policy`.
 *
 * The old flow keeps behaving as it did on the legacy row. Beside it:
 *  - each submitted URL becomes a version with one SINGLE file;
 *  - a licence or identity version has no identified front and back, so it is flagged for
 *    reconciliation and is never marked VERIFIED, though an admin's approval is recorded on it;
 *  - KYC review decides URL-based versions only. Private versions have their own review.
 */
import type { DriverDocument, DriverDocumentType } from '@prisma/client';
import { ConflictError } from '../../utils/errors';
import {
  MANDATORY_DOCUMENT_TYPES,
  REQUIRED_FILE_ROLES,
  assertValidHistory,
  currentVersion,
  expiryInstant,
  isAwaitingReview,
  isExpired,
  planApproval,
  planRejection,
  planSubmission,
  versionsOfType,
  type DocumentChange,
  type DocumentVersion,
  type SubmissionPlan,
} from './driver-document.policy';
import { LEGACY_COLUMNS } from './driver-document.projection';

export const LEGACY_UNIDENTIFIED_SIDES =
  'Legacy single file: the front and back are not identified.';
export const LEGACY_ACCEPTED_UNIDENTIFIED_SIDES =
  'Approved in KYC review as a single legacy file; the front and back are not identified.';

export const isPrivateVersion = (record: DocumentVersion): boolean =>
  record.files.some((file) => file.storageKey !== null);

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

  const standing = MANDATORY_DOCUMENT_TYPES.flatMap((type) => {
    const record = standingVersion(history, type);
    return record ? [record] : [];
  });
  const hasPrivate = standing.some(isPrivateVersion);
  // The versions that hold the very files the legacy row shows the reviewer.
  const shown = standing.filter(
    (record) =>
      !isPrivateVersion(record) &&
      record.files.length === 1 &&
      record.files[0].legacyUrl === row[LEGACY_COLUMNS[record.type].url],
  );
  const pending = shown.filter(
    (record) => isAwaitingReview(record.status) && record.reviewedAt === null,
  );

  if (decision === 'REJECT') {
    if (pending.length === 0 && hasPrivate) {
      throw new ConflictError(
        'Cannot reject here: the documents awaiting review are private. Review them individually.',
      );
    }
    return pending.flatMap(
      (record) =>
        planRejection(history, record.id, {
          reviewedById: review.reviewedById,
          now: review.now,
          reason: review.reason?.trim() || 'Rejected in KYC review',
        }).changes,
    );
  }

  // The legacy row cannot show a private file, so approving it would approve something else.
  if (hasPrivate) {
    throw new ConflictError(
      'Cannot approve here: this driver has private documents. Review them individually.',
    );
  }
  const expired = shown.filter((record) => isExpired(record.expiresAt, review.now));
  if (expired.length > 0) {
    throw new ConflictError(
      `Cannot approve: expired document(s): ${expired.map((record) => record.type).join(', ')}.`,
    );
  }

  return pending.flatMap((record): LegacyReviewChange[] => {
    if (!needsBothSides(record.type)) {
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
        reconciliationReason: LEGACY_ACCEPTED_UNIDENTIFIED_SIDES,
      },
    ];
  });
};
