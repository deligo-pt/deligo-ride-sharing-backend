import type {
  DocumentStatus,
  DriverDocumentFileRole,
  DriverDocumentType,
  Prisma,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AuthService } from '../auth/auth.service';
import { AdminAuditService, validateAuditReason } from '../admin/admin-audit.service';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import { config } from '../../config';
import { SUSPENDED_DOCUMENT_STATUSES } from '../kyc/kyc.policy';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import { headPrivateObject, requirePrivateBucket } from '../../utils/private-storage.util';
import {
  currentVersion,
  isPrivateVersion,
  planApproval,
  planRejection,
  planSubmission,
  type DocumentPlan,
} from './driver-document.policy';
import { isQualificationType } from './driver-document.qualification';
import {
  projectLegacyDocument,
  type LegacyProjectionResult,
  type ProjectionProblem,
} from './driver-document.projection';
import {
  applyChanges,
  createVersion,
  loadHistory,
  writeLegacyProjection,
} from './driver-document.store';
import { planReconciliation } from './driver-document.legacy';
import { auditDocumentReconciliation } from './driver-document.audit';
import { EligibilityService } from '../driver/eligibility.service';
import { presentForAdmin, recordSelect } from './driver-document.query.service';
import { latestSubmittableUploadAge } from './driver-document.cleanup';
import type {
  PendingVersionsQuery,
  ReconcileInput,
  ReviewVersionInput,
  SubmitDocumentInput,
} from './driver-document.validation';
import { driverUserId } from '../driver/driver.identity';
import { DriverAccountReader } from '../driver/driver-account.reader';

const versionSelect = {
  id: true,
  driverProfileId: true,
  type: true,
  version: true,
  status: true,
  isCurrent: true,
  expiresAt: true,
  documentNumber: true,
  issuedAt: true,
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
  legacyProjection: LegacyProjectionSummary;
}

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

const assertDocumentsNotSuspended = (
  row: { verificationStatus: DocumentStatus } | null,
  action: string,
): void => {
  if (row && SUSPENDED_DOCUMENT_STATUSES.has(row.verificationStatus)) {
    throw new ConflictError(
      `Cannot ${action}: the documents are suspended. Unblock the driver first.`,
    );
  }
};

const describe = async (
  tx: TransactionClient,
  recordId: string,
  projection: LegacyProjectionResult,
): Promise<VersionResult> => ({
  record: await tx.driverDocumentRecord.findUniqueOrThrow({
    where: { id: recordId },
    select: versionSelect,
  }),
  legacyProjection: {
    outcome: projection.outcome,
    problems: projection.outcome === 'PROJECTED' ? [] : projection.problems,
  },
});

const isSubmissionComplete = (projection: LegacyProjectionResult): boolean =>
  projection.outcome === 'PROJECTED' && !projection.hasRejectedDocument;

const ONBOARDING_KYC_STATUSES = new Set(['NOT_SUBMITTED', 'PENDING_DOCS', 'REJECTED']);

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
  // The orphan cleanup may delete an older upload that nothing refers to yet.
  const age = stored.lastModified ? Date.now() - stored.lastModified.getTime() : Infinity;
  if (age >= latestSubmittableUploadAge()) {
    throw new BadRequestError(
      `The ${file.role} upload is older than ${config.rustfs.orphanRetentionHours - 1} hours. Upload the file again.`,
      undefined,
      'UPLOAD_EXPIRED',
    );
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

  const submitted = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'submit documents');
    await DriverAccountReader.assertCapability(driver.profile.id, 'UPLOAD_DOCUMENT', tx);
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
      documentNumber: input.documentNumber,
      issuedAt: input.issuedAt ? new Date(input.issuedAt) : null,
      files,
    });
    const projection = await writeLegacyProjection(tx, profile.id, driver.row, now);

    // A driver still onboarding moves into the review queue; an approved one is left alone.
    // Qualification certificates are not part of onboarding, so they move nobody.
    if (!isQualificationType(type) && ONBOARDING_KYC_STATUSES.has(driver.profile.kycStatus)) {
      await tx.driverProfile.update({
        where: { id: profile.id },
        data: {
          kycStatus: isSubmissionComplete(projection) ? 'UNDER_REVIEW' : 'PENDING_DOCS',
        },
      });
    }

    return describe(tx, record.id, projection);
  });

  void EligibilityService.observeDriverByUserId(userId, 'DOCUMENT_REVIEW');
  return submitted;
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
      select: { ...versionSelect, driverProfile: { select: { userId: true } } },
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
    })),
    meta: { page, limit, total, totalPages, totalPage: totalPages },
  };
};

const reviewVersion = async (
  actor: AdminActionContext,
  recordId: string,
  input: ReviewVersionInput,
): Promise<VersionResult & { outcome: DocumentPlan['outcome'] }> => {
  const reviewerId = actor.userId;
  // Whose record it is never changes; everything else is read under the lock.
  const owner = await prisma.driverDocumentRecord.findUnique({
    where: { id: recordId },
    select: { driverProfile: { select: { userId: true } } },
  });
  if (!owner) throw new NotFoundError('Document version');
  const userId = driverUserId(owner.driverProfile);

  const result = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'review this document');
    assertDocumentsNotSuspended(driver.row, 'review');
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

    if (plan.outcome === 'UNCHANGED') {
      const projection = projectLegacyDocument({ history, existing: driver.row, now });
      return { ...(await describe(tx, recordId, projection)), outcome: plan.outcome };
    }

    await applyChanges(tx, plan.changes);
    const projection = await writeLegacyProjection(tx, driver.profile.id, driver.row, now);
    const reason = input.rejectionReason;
    await AdminAuditService.record(tx, {
      ...adminAuditContext(actor),
      module: 'kyc',
      eventType: 'kyc.driver_document.reviewed',
      action: input.decision === 'APPROVED' ? 'APPROVE' : 'REJECT',
      resourceType: 'DRIVER_DOCUMENT',
      resourceId: recordId,
      targetUserId: userId,
      permissionCode: 'admin:driver-document:verify',
      // Tier 1: the reason stays on the record; the log takes it only without personal data.
      reason: reason && validateAuditReason(reason) === null ? reason : null,
      before: { status: target.status },
      after: { status: input.decision },
    });

    const { kycStatus } = driver.profile;
    if (isQualificationType(target.type)) {
      // Affects ride eligibility only, never the KYC standing.
    } else if (input.decision === 'REJECTED') {
      // A refused document sends an onboarding driver back to act, unless a verified version of it
      // still stands. An approved driver is untouched.
      if (
        driver.row?.verificationStatus !== 'APPROVED' &&
        !currentVersion(history, target.type) &&
        (kycStatus === 'UNDER_REVIEW' || kycStatus === 'PENDING_DOCS')
      ) {
        await tx.driverProfile.update({
          where: { id: driver.profile.id },
          data: { kycStatus: 'REJECTED' },
        });
      }
    } else if (ONBOARDING_KYC_STATUSES.has(kycStatus) && isSubmissionComplete(projection)) {
      await tx.driverProfile.update({
        where: { id: driver.profile.id },
        data: { kycStatus: 'UNDER_REVIEW' },
      });
    }

    return { ...(await describe(tx, recordId, projection)), outcome: plan.outcome };
  });

  if (result.outcome === 'APPLIED') {
    void EligibilityService.observeDriverByUserId(userId, 'DOCUMENT_REVIEW');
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

const reconcileRecord = async (
  actor: AdminActionContext,
  recordId: string,
  input: ReconcileInput,
) => {
  const reviewerId = actor.userId;
  const owner = await prisma.driverDocumentRecord.findUnique({
    where: { id: recordId },
    select: { driverProfile: { select: { userId: true } } },
  });
  if (!owner) throw new NotFoundError('Document version');

  const { plan, record } = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, driverUserId(owner.driverProfile), 'reconcile this document');
    assertDocumentsNotSuspended(driver.row, 'reconcile');
    const now = new Date();
    const history = await loadHistory(tx, driver.profile.id);
    const details = await tx.driverDocumentRecord.findUniqueOrThrow({
      where: { id: recordId },
      select: {
        id: true,
        documentNumber: true,
        issuedAt: true,
        reviewedById: true,
        reconciliationReason: true,
      },
    });
    const planned = planReconciliation(
      history,
      details,
      driver.row,
      {
        documentNumber: input.documentNumber,
        issuedAt: input.issuedAt ? new Date(input.issuedAt) : undefined,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : undefined,
        note: input.reconciliationNote,
      },
      { reviewedById: reviewerId, now },
    );

    if (planned.outcome === 'APPLIED') {
      // First, so there are never two current versions.
      if (planned.demote) {
        await tx.driverDocumentRecord.update({
          where: { id: planned.demote },
          data: { isCurrent: false },
        });
      }
      await tx.driverDocumentRecord.update({ where: { id: recordId }, data: planned.data });
      if (planned.rowExpiry) {
        await tx.driverDocument.update({
          where: { driverProfileId: driver.profile.id },
          data: planned.rowExpiry,
        });
      }
      await AdminAuditService.record(tx, {
        ...adminAuditContext(actor),
        module: 'kyc',
        eventType: 'kyc.driver_document.reconciled',
        action: 'UPDATE',
        resourceType: 'DRIVER_DOCUMENT',
        resourceId: recordId,
        targetUserId: driverUserId(owner.driverProfile),
        permissionCode: 'admin:driver-document:verify',
        changedFields: planned.changedFields,
      });
    }

    return {
      plan: planned,
      record: await tx.driverDocumentRecord.findUniqueOrThrow({
        where: { id: recordId },
        select: recordSelect,
      }),
    };
  });

  const legacyRowUpdated = plan.outcome === 'APPLIED' && plan.rowExpiry !== null;
  if (plan.outcome === 'APPLIED') {
    void EligibilityService.observeDriverByUserId(driverUserId(owner.driverProfile), 'DOCUMENT_REVIEW');
    auditDocumentReconciliation({
      actorId: reviewerId,
      documentRecordId: recordId,
      driverProfileId: record.driverProfileId,
      documentType: record.type,
      changedFields: plan.changedFields,
      becameCurrent: plan.becameCurrent,
      legacyRowUpdated,
    });
  }

  return { outcome: plan.outcome, record: presentForAdmin(record, new Date()), legacyRowUpdated };
};

export const DriverDocumentVersionService = {
  reconcileRecord,
  submitDocument,
  getPendingVersions,
  reviewVersion,
};
