/**
 * Submission and review of privately stored documents, one document at a time.
 *
 * The legacy `DriverDocument` row is never written here. It holds URLs, a private file has none, and
 * EligibilityService reads that row. So until a future change lets eligibility read the versions:
 *  - while the row is APPROVED (the driver can be working), approving a private version is held,
 *    because the row could then no longer truthfully stay approved;
 *  - otherwise a version can be approved, but the row is not approved and the account is not
 *    activated by it.
 * Responses carry the projection outcome, so the gap is visible rather than silent.
 */
import type { DriverDocumentFileRole, DriverDocumentType, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AuthService } from '../auth/auth.service';
import { SUSPENDED_DOCUMENT_STATUSES } from '../kyc/kyc.policy';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { AppError, BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import { headPrivateObject, requirePrivateBucket } from '../../utils/private-storage.util';
import {
  assessMandatoryDocuments,
  planApproval,
  planRejection,
  planSubmission,
  type DocumentPlan,
} from './driver-document.policy';
import { projectLegacyDocument, type ProjectionProblem } from './driver-document.projection';
import { isPrivateVersion } from './driver-document.legacy';
import { applyChanges, createVersion, loadHistory } from './driver-document.store';
import type {
  PendingVersionsQuery,
  ReviewVersionInput,
  SubmitDocumentInput,
} from './driver-document.validation';

/** What a client sees of a version. Never a storage key. */
const versionSelect = {
  id: true,
  driverProfileId: true,
  type: true,
  version: true,
  status: true,
  isCurrent: true,
  expiresAt: true,
  submittedAt: true,
  reviewedAt: true,
  rejectionReason: true,
  files: { select: { id: true, role: true, mimeType: true, sizeBytes: true } },
} as const satisfies Prisma.DriverDocumentRecordSelect;

type VersionView = Prisma.DriverDocumentRecordGetPayload<{ select: typeof versionSelect }>;

export interface LegacyProjectionSummary {
  outcome: 'PROJECTED' | 'RECONCILIATION_REQUIRED';
  problems: ProjectionProblem[];
}

export interface VersionResult {
  record: VersionView;
  /** Approval of private documents is on hold for this driver. */
  approvalHeld: boolean;
  legacyProjection: LegacyProjectionSummary;
}

/** Locks the user row (as every KYC change does), then reads the driver's standing under it. */
const lockDriver = async (tx: TransactionClient, userId: string, action: string) => {
  await AuthService.lockUserSessions(tx, userId);
  const user = await tx.user.findFirst({
    where: { id: userId, isDeleted: false },
    select: { status: true, driverProfile: { include: { document: true } } },
  });
  const profile = user?.driverProfile;
  if (!user || !profile || profile.isDeleted) throw new NotFoundError('Driver profile');
  if (user.status === 'SUSPENDED' || user.status === 'DEACTIVATED') {
    throw new ConflictError(
      `Cannot ${action}: the account is ${user.status.toLowerCase()}. It must be unblocked by an administrator first.`,
    );
  }
  return { profile, row: profile.document };
};

const describe = async (
  tx: TransactionClient,
  recordId: string,
  driver: Awaited<ReturnType<typeof lockDriver>>,
  now: Date,
): Promise<VersionResult> => {
  const history = await loadHistory(tx, driver.profile.id);
  const projection = projectLegacyDocument({ history, existing: driver.row, now });
  return {
    record: await tx.driverDocumentRecord.findUniqueOrThrow({
      where: { id: recordId },
      select: versionSelect,
    }),
    approvalHeld: driver.row?.verificationStatus === 'APPROVED',
    // The problems only: a projection would carry URLs, and nothing is written from it here.
    legacyProjection: {
      outcome: projection.outcome,
      problems: projection.outcome === 'PROJECTED' ? [] : projection.problems,
    },
  };
};

/**
 * The upload endpoint put the owner, type, side and checksum on the object, so none of them is
 * taken from the client's word here.
 */
const readUploadedFile = async (
  userId: string,
  driverProfileId: string,
  type: DriverDocumentType,
  file: { role: DriverDocumentFileRole; storageKey: string },
) => {
  const unknown = () =>
    new BadRequestError(
      `The ${file.role} file is not an upload of yours for ${type}.`,
      undefined,
      'UNKNOWN_FILE',
    );
  if (!file.storageKey.startsWith(`driver-documents/${driverProfileId}/${type}/`)) throw unknown();

  const stored = await headPrivateObject(file.storageKey);
  if (
    !stored?.contentType ||
    !stored.sizeBytes ||
    stored.metadata['uploaded-by'] !== userId ||
    stored.metadata['document-type'] !== type ||
    stored.metadata['file-role'] !== file.role
  ) {
    throw unknown();
  }
  return {
    role: file.role,
    storageKey: file.storageKey,
    mimeType: stored.contentType,
    sizeBytes: stored.sizeBytes,
    contentSha256: stored.metadata.sha256 || null,
  };
};

const submitDocument = async (
  userId: string,
  input: SubmitDocumentInput,
): Promise<VersionResult> => {
  requirePrivateBucket();
  const profile = await prisma.driverProfile.findUnique({
    where: { userId },
    select: { id: true, isDeleted: true },
  });
  if (!profile || profile.isDeleted) throw new NotFoundError('Driver profile');

  const type = input.documentType;
  // Storage is read before the transaction, so no row lock is held over the network.
  const files = await Promise.all(
    input.files.map((file) => readUploadedFile(userId, profile.id, type, file)),
  );

  return prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'submit documents');
    const now = new Date();

    const used = await tx.driverDocumentFile.findFirst({
      where: { storageKey: { in: files.map((file) => file.storageKey) } },
      select: { id: true },
    });
    if (used) throw new ConflictError('One of these files has already been submitted.');

    const history = await loadHistory(tx, profile.id);
    const plan = planSubmission(history, {
      driverProfileId: profile.id,
      type,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    });
    await applyChanges(tx, plan.supersede);
    const record = await createVersion(tx, plan.create, {
      uploadedById: userId,
      submittedAt: now,
      files,
    });

    // A driver still onboarding moves into the review queue; an approved one is left alone.
    if (['NOT_SUBMITTED', 'PENDING_DOCS', 'REJECTED'].includes(driver.profile.kycStatus)) {
      const { submissionComplete } = assessMandatoryDocuments(
        await loadHistory(tx, profile.id),
        now,
      );
      await tx.driverProfile.update({
        where: { id: profile.id },
        data: { kycStatus: submissionComplete ? 'UNDER_REVIEW' : 'PENDING_DOCS' },
      });
    }

    return describe(tx, record.id, driver, now);
  });
};

const getPendingVersions = async ({ page, limit }: PendingVersionsQuery) => {
  const where: Prisma.DriverDocumentRecordWhereInput = {
    status: { in: ['SUBMITTED', 'UNDER_REVIEW'] },
    reviewedAt: null,
    files: { some: { storageKey: { not: null } } },
    driverProfile: { isDeleted: false },
  };
  const [total, rows] = await prisma.$transaction([
    prisma.driverDocumentRecord.count({ where }),
    prisma.driverDocumentRecord.findMany({
      where,
      select: {
        ...versionSelect,
        driverProfile: {
          select: { userId: true, document: { select: { verificationStatus: true } } },
        },
      },
      orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    items: rows.map(({ driverProfile, ...record }) => ({
      ...record,
      userId: driverProfile.userId,
      approvalHeld: driverProfile.document?.verificationStatus === 'APPROVED',
    })),
    meta: { page, limit, total, totalPages, totalPage: totalPages },
  };
};

const reviewVersion = async (
  reviewerId: string,
  recordId: string,
  input: ReviewVersionInput,
): Promise<VersionResult & { outcome: DocumentPlan['outcome'] }> => {
  // Whose record it is never changes; everything else is read under the lock.
  const owner = await prisma.driverDocumentRecord.findUnique({
    where: { id: recordId },
    select: { driverProfile: { select: { userId: true } } },
  });
  if (!owner) throw new NotFoundError('Document version');
  const { userId } = owner.driverProfile;

  const result = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'review this document');
    if (driver.row && SUSPENDED_DOCUMENT_STATUSES.has(driver.row.verificationStatus)) {
      throw new ConflictError(
        'Cannot review: the documents are suspended. Unblock the driver first.',
      );
    }
    const now = new Date();
    const history = await loadHistory(tx, driver.profile.id);
    const target = history.find((record) => record.id === recordId);
    if (!target) throw new NotFoundError('Document version');
    if (!isPrivateVersion(target)) {
      throw new ConflictError(
        'This is a legacy document. Review it through the KYC review routes.',
      );
    }

    const review = { reviewedById: reviewerId, now };
    const plan =
      input.decision === 'APPROVED'
        ? planApproval(history, recordId, review)
        : planRejection(history, recordId, { ...review, reason: input.rejectionReason ?? '' });

    if (plan.outcome === 'APPLIED') {
      if (input.decision === 'APPROVED' && driver.row?.verificationStatus === 'APPROVED') {
        throw new AppError(
          'Approval is on hold: ride eligibility cannot read private documents yet, so approving ' +
            'this would stop an approved driver receiving rides. The document stays pending.',
          409,
          'APPROVAL_HELD',
        );
      }
      await applyChanges(tx, plan.changes);

      // A refused document sends an onboarding driver back to act. An approved driver is untouched.
      if (
        input.decision === 'REJECTED' &&
        driver.row?.verificationStatus !== 'APPROVED' &&
        (driver.profile.kycStatus === 'UNDER_REVIEW' || driver.profile.kycStatus === 'PENDING_DOCS')
      ) {
        await tx.driverProfile.update({
          where: { id: driver.profile.id },
          data: { kycStatus: 'REJECTED' },
        });
      }
    }

    return { ...(await describe(tx, recordId, driver, now)), outcome: plan.outcome };
  });

  if (result.outcome === 'APPLIED') {
    console.info(
      `[kyc] driver document ${input.decision} record=${recordId} user=${userId} reviewer=${reviewerId}`,
    );
    const approved = input.decision === 'APPROVED';
    void NotificationService.dispatch({
      userId,
      type: 'SYSTEM',
      title: approved ? 'Document approved' : 'Document rejected',
      message: approved
        ? 'One of your documents was approved.'
        : `One of your documents was rejected. Reason: ${input.rejectionReason} Please submit it again.`,
      data: { documentRecordId: recordId, documentType: result.record.type },
    }).catch(logNotificationFailure('driver-document-review'));
  }

  return result;
};

export const DriverDocumentVersionService = {
  submitDocument,
  getPendingVersions,
  reviewVersion,
};
