/**
 * Reads and writes document versions. Every function runs inside the caller's transaction, which
 * must already hold the driver's user-row lock: that lock is what keeps concurrent submissions and
 * reviews from producing the same version number or two current versions. The database's unique
 * indexes stand behind it. Nothing is ever deleted.
 */
import type { DriverDocument, Prisma } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { expiryInstant, type DocumentVersion, type SubmissionPlan } from './driver-document.policy';
import { projectLegacyDocument, type LegacyProjectionResult } from './driver-document.projection';
import {
  planLegacyReview,
  planLegacySubmission,
  type LegacyReviewChange,
  type LegacySubmittedDocument,
} from './driver-document.legacy';

export const loadHistory = async (
  tx: TransactionClient,
  driverProfileId: string,
): Promise<DocumentVersion[]> =>
  tx.driverDocumentRecord.findMany({
    where: { driverProfileId },
    include: { files: true },
  });

/** In the given order: a version stops being current before another one starts. */
export const applyChanges = async (
  tx: TransactionClient,
  changes: readonly LegacyReviewChange[],
): Promise<void> => {
  for (const { id, status, isCurrent, review, reconciliationReason } of changes) {
    await tx.driverDocumentRecord.update({
      where: { id },
      data: { status, isCurrent, ...review, reconciliationReason },
    });
  }
};

export const createVersion = async (
  tx: TransactionClient,
  version: SubmissionPlan['create'],
  details: {
    uploadedById: string;
    submittedAt: Date;
    reconciliationReason?: string | null;
    documentNumber?: string | null;
    issuedAt?: Date | null;
    files: Omit<Prisma.DriverDocumentFileCreateWithoutDocumentRecordInput, 'uploadedBy'>[];
  },
) => {
  const { uploadedById, submittedAt, reconciliationReason, files } = details;
  const { documentNumber = null, issuedAt = null } = details;
  return tx.driverDocumentRecord.create({
    data: {
      driverProfileId: version.driverProfileId,
      type: version.type,
      version: version.version,
      status: version.status,
      isCurrent: version.isCurrent,
      expiresAt: version.expiresAt === null ? null : expiryInstant(version.expiresAt),
      submittedAt,
      documentNumber,
      issuedAt,
      uploadedById,
      reconciliationRequired: Boolean(reconciliationReason),
      reconciliationReason: reconciliationReason ?? null,
      files: { createMany: { data: files.map((file) => ({ ...file, uploadedById })) } },
    },
    include: { files: true },
  });
};

/**
 * Brings the legacy row, which EligibilityService and the expiry reminders read, up to date with
 * the versions, creating it once every document has one. When the projection cannot be built the
 * stored row is left exactly as it is.
 */
export const writeLegacyProjection = async (
  tx: TransactionClient,
  driverProfileId: string,
  existing: DriverDocument | null,
  now: Date,
): Promise<LegacyProjectionResult> => {
  const history = await loadHistory(tx, driverProfileId);
  const result = projectLegacyDocument({ history, existing, now });
  if (result.outcome === 'PROJECTED') {
    await tx.driverDocument.upsert({
      where: { driverProfileId },
      create: { driverProfileId, ...result.projection },
      update: result.projection,
    });
  }
  return result;
};

export const recordLegacySubmission = async (
  tx: TransactionClient,
  submission: {
    driverProfileId: string;
    userId: string;
    documents: readonly LegacySubmittedDocument[];
    now: Date;
  },
): Promise<void> => {
  const history = await loadHistory(tx, submission.driverProfileId);
  const plan = planLegacySubmission(history, submission.driverProfileId, submission.documents);

  await applyChanges(tx, plan.supersede);
  for (const { url, reconciliationReason, ...version } of plan.create) {
    await createVersion(tx, version, {
      uploadedById: submission.userId,
      submittedAt: submission.now,
      reconciliationReason,
      files: [{ role: 'SINGLE', legacyUrl: url }],
    });
  }
};

export const recordLegacyReview = async (
  tx: TransactionClient,
  row: DriverDocument,
  decision: 'APPROVE' | 'REJECT',
  review: { reviewedById: string | null; reason?: string | null; now: Date },
): Promise<void> => {
  const history = await loadHistory(tx, row.driverProfileId);
  await applyChanges(tx, planLegacyReview(history, row, decision, review));
};
