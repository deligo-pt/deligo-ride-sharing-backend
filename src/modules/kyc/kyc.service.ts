import type {
  DocumentVerificationStatus,
  DriverDocument,
  KycStatus,
  OperatorStatus,
  Prisma,
  UserStatus,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { AuthService } from '../auth/auth.service';
import { EligibilityService } from '../driver/eligibility.service';
import {
  isoUtcDatetimeSchema,
  PendingKycQueryInput,
  RejectUserInput,
  ReviewDocumentInput,
  ReviewKycInput,
  SetOperatorLicenceExpiryInput,
  type LicenceRenewalListQuery,
  type ReviewLicenceRenewalInput,
  type AccountActionInput,
  type BlockUserInput,
} from './kyc.validation';
import { auditableReason, recordKycAudit } from './kyc.audit';
import { KycPermissions } from './kyc.permissions';
import type { AdminActionContext } from '../admin/admin-actor';
import { writeOperatorAudit } from '../operator/operator.audit';
import { buildPaginationMeta } from '../../types/api.types';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../utils/errors';
import type {
  ApplyKycDecisionParams,
  FlattenedKycDocuments,
  KycDecision,
  KycRequirementItem,
  OperatorLicenceExpiryResponse,
  SingleDocumentPayload,
  UserKycActionResponse,
} from './kyc.interface';
import {
  EXPIRY_REQUIRED_TYPES,
  OPERATOR_LICENCE_EXPIRED_WARNING,
  OPERATOR_LICENCE_EXPIRY_SETTABLE_STATUSES,
  REQUIRED_KYC_DOCUMENTS,
} from './kyc.constant';
import { activeAssignmentArgs, withCurrentVehicle } from '../vehicle/vehicle.util';
import { currentDocumentsInclude } from '../operator/operator.service';
import { REQUIRED_ONBOARDING_DOCUMENT_TYPES } from '../operator/operator.constant';
import type { DriverKycAction } from './kyc.policy';
import {
  transitionDriverKyc,
  type DriverTransitionParams,
  type DriverTransitionResult,
} from './kyc.transition';
import { isPrivateRef, RECORD_TYPE_BY_KYC_TYPE } from '../driver-document/driver-document.policy';
import { LEGACY_COLUMNS } from '../driver-document/driver-document.projection';
import { recordLegacySubmission } from '../driver-document/driver-document.store';
import { driverUser, driverUserId } from '../driver/driver.identity';
import { DriverAccountReader } from '../driver/driver-account.reader';

export const documentSelect = {
  id: true,
  drivingLicenseUrl: true,
  drivingLicenseExpiresAt: true,
  nationalIdUrl: true,
  nationalIdExpiresAt: true,
  driverSelfieUrl: true,
  proofOfAddressUrl: true,
  proofOfAddressExpiresAt: true,
  taxIdUrl: true,
  taxIdExpiresAt: true,
  verificationStatus: true,
  reviewNote: true,
  rejectionReason: true,
  reviewedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Locks the user row (the lock suspension, sign-in and sign-out take) and returns the status as it
 * is under that lock. Every KYC decision reads status here and not from an earlier query, so a
 * suspension that commits while a decision is in flight is never overwritten by it.
 */
const lockAccountStatus = async (
  tx: TransactionClient,
  userId: string,
): Promise<{ status: UserStatus; previousStatus: UserStatus | null }> => {
  await AuthService.lockUserSessions(tx, userId);
  return tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { status: true, previousStatus: true },
  });
};

/**
 * KYC moves an account between ACTIVE and PENDING_VERIFICATION. It has no authority over a
 * suspension or deactivation: only the explicit unblock / reactivate actions lift those.
 */
const assertKycMayChangeStatus = (status: UserStatus, action: string): void => {
  if (status === 'SUSPENDED' || status === 'DEACTIVATED') {
    throw new ConflictError(
      `Cannot ${action}: the account is ${status.toLowerCase()}. It must be unblocked by an administrator first.`,
    );
  }
};

export type KycDocumentPayload = Prisma.DriverDocumentGetPayload<{ select: typeof documentSelect }>;

export const driverDocumentListSelect = {
  id: true,
  driverReference: true,
  licenseNumber: true,
  user: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      status: true,
    },
  },
  document: {
    select: documentSelect,
  },
} as const;

export type DriverWithDocumentPayload = Prisma.DriverProfileGetPayload<{
  select: typeof driverDocumentListSelect;
}>;

export interface KycStatusResponse {
  isComplete: boolean;
  isFullyApproved: boolean;
  document: KycDocumentPayload | null;
}

export interface ApplyKycDecisionResult {
  /** UNCHANGED: the Driver was already in the requested state and nothing was written. */
  outcome: 'APPLIED' | 'UNCHANGED';
  document: DriverDocument;
  profile: {
    id: string;
    kycStatus: KycStatus;
    isAvailable: boolean;
  };
  user: {
    id: string;
    status: UserStatus;
  };
}

const assertRequiredExpiries = (documents: SingleDocumentPayload[]): void => {
  for (const type of EXPIRY_REQUIRED_TYPES) {
    const value = documents.find((d) => d.documentType === type)?.expiryDate;
    if (!isoUtcDatetimeSchema.safeParse(value).success) {
      throw new BadRequestError(
        `expiryDate is required for ${type} and must be an ISO 8601 UTC datetime (e.g. 2030-12-31T00:00:00Z)`,
        { documentType: type },
      );
    }
  }
};

const buildFlattenedData = (documents: SingleDocumentPayload[]): FlattenedKycDocuments => {
  assertRequiredExpiries(documents);
  const map = new Map(documents.map((d) => [d.documentType, d]));

  return {
    drivingLicenseUrl: map.get('DRIVING_LICENSE')?.documentUrl as string,
    drivingLicenseExpiresAt: new Date(map.get('DRIVING_LICENSE')?.expiryDate as string),
    nationalIdUrl: map.get('NATIONAL_ID')?.documentUrl as string,
    driverSelfieUrl: map.get('DRIVER_SELFIE')?.documentUrl as string,
    proofOfAddressUrl: map.get('PROOF_OF_ADDRESS')?.documentUrl as string,
    taxIdUrl: map.get('TAX_ID')?.documentUrl as string,
  };
};

/**
 * The old flow sets only the licence date on the row. Where the slot it replaces held a private
 * document, that document's expiry date must not stay behind on the new file.
 */
const replacedPrivateExpiries = (
  row: DriverDocument | null,
  documents: SingleDocumentPayload[],
): Prisma.DriverDocumentUncheckedUpdateInput =>
  Object.fromEntries(
    documents.flatMap(({ documentType, expiryDate }) => {
      const { url, expiry } = LEGACY_COLUMNS[RECORD_TYPE_BY_KYC_TYPE[documentType]];
      return expiry && isPrivateRef(row?.[url])
        ? [[expiry, expiryDate ? new Date(expiryDate) : null]]
        : [];
    }),
  );

const submitAllDocuments = async (
  userId: string,
  documents: SingleDocumentPayload[],
): Promise<DriverDocument> => {
  // Only the profile's id is read here: it never changes. The account status can, so it is read
  // below, after the user-row lock.
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId },
    select: { id: true },
  });

  if (!driverProfile) {
    throw new NotFoundError('Driver profile', {
      message: 'Driver profile not found. Only registered drivers can submit KYC documents.',
    });
  }

  const flattenedData = buildFlattenedData(documents);

  // Files that this submission replaces stay in storage: KYC documents are retained, and the
  // submission path never deletes one. The legacy row is overwritten in place; the document
  // versions written beside it keep the history.
  const saved = await prisma.$transaction(async (tx) => {
    const { status } = await lockAccountStatus(tx, userId);
    // A suspended or deactivated account cannot put itself back into review.
    assertKycMayChangeStatus(status, 'submit documents');
    await DriverAccountReader.assertCapability(driverProfile.id, 'UPLOAD_DOCUMENT', tx);

    await recordLegacySubmission(tx, {
      driverProfileId: driverProfile.id,
      userId,
      now: new Date(),
      documents: documents.map((d) => ({
        type: RECORD_TYPE_BY_KYC_TYPE[d.documentType],
        url: d.documentUrl,
        expiresAt: d.expiryDate ? new Date(d.expiryDate) : null,
      })),
    });

    const existing = await tx.driverDocument.findUnique({
      where: { driverProfileId: driverProfile.id },
    });

    const document = await tx.driverDocument.upsert({
      where: { driverProfileId: driverProfile.id },
      create: {
        driverProfileId: driverProfile.id,
        verificationStatus: 'PENDING',
        ...flattenedData,
      },
      update: {
        verificationStatus: 'PENDING',
        previousVerificationStatus: null,
        reviewNote: null,
        rejectionReason: null,
        reviewedAt: null,
        ...flattenedData,
        ...replacedPrivateExpiries(existing, documents),
      },
    });
    await tx.driverProfile.update({
      where: { id: driverProfile.id },
      data: { kycStatus: 'UNDER_REVIEW', previousKycStatus: null },
    });
    await tx.user.update({
      where: { id: userId },
      data: { status: 'PENDING_VERIFICATION', previousStatus: null },
    });

    return document;
  });

  // The account just left ACTIVE: the Driver must stop being offered rides now.
  void EligibilityService.observeDriverByUserId(userId, 'DOCUMENT_REVIEW');
  return saved;
};

const getKycStatus = async (userId: string): Promise<KycStatusResponse> => {
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId },
    include: {
      document: { select: documentSelect },
    },
  });

  if (!driverProfile) {
    throw new NotFoundError('Driver profile');
  }

  const doc = driverProfile.document;

  return {
    isComplete: !!doc,
    isFullyApproved: doc?.verificationStatus === 'APPROVED',
    document: doc || null,
  };
};

const getPendingDocuments = async (): Promise<DriverWithDocumentPayload[]> => {
  return await prisma.driverProfile.findMany({
    where: {
      document: { verificationStatus: 'PENDING' },
    },
    select: driverDocumentListSelect,
    orderBy: { createdAt: 'desc' },
  });
};

const getAllDocuments = async (): Promise<DriverWithDocumentPayload[]> => {
  return await prisma.driverProfile.findMany({
    where: {
      document: { isNot: null },
    },
    select: driverDocumentListSelect,
    orderBy: { createdAt: 'desc' },
  });
};

const DECISION_ACTIONS: Record<KycDecision, DriverKycAction> = {
  APPROVED: { type: 'APPROVE' },
  REJECTED: { type: 'REJECT' },
  SUSPENDED: { type: 'SUSPEND', decision: 'SUSPENDED' },
  TEMPORARILY_BLOCKED: { type: 'SUSPEND', decision: 'TEMPORARILY_BLOCKED' },
};

/**
 * A review decision on a Driver's document set. A thin adapter over the canonical transition: the
 * rules, the lock, the reads under it, the notification and the session revocation are all there.
 */
const applyKycDecision = async (
  params: ApplyKycDecisionParams,
): Promise<ApplyKycDecisionResult> => {
  const { driverProfileId, userId, decision } = params;

  const result = await transitionDriverKyc({
    userId,
    driverProfileId,
    action: DECISION_ACTIONS[decision],
    reviewerId: params.actor.userId,
    onApplied: (tx, { before, result: applied }) =>
      recordKycAudit(tx, params.actor, {
        eventType: 'kyc.driver.reviewed',
        action:
          decision === 'APPROVED'
            ? 'APPROVE'
            : decision === 'REJECTED'
              ? 'REJECT'
              : 'STATUS_CHANGE',
        resourceType: 'DRIVER_KYC',
        resourceId: driverProfileId,
        targetUserId: userId,
        permissionCode: 'admin:driver-document:verify',
        reason: auditableReason(params.rejectionReason),
        before: { status: before.userStatus, kycStatus: before.kycStatus },
        after: { status: applied.user.status, kycStatus: applied.profile.kycStatus },
      }),
    reviewNote: params.reviewNote ?? null,
    reason: params.rejectionReason ?? null,
    // "Cannot approved this review" is the long-standing wording callers match on.
    actionLabel: `${decision.toLowerCase()} this review`,
    source: 'review',
    requireDocument: true,
  });

  if (!result.document) {
    throw new BadRequestError('This driver has not submitted any KYC documents yet.');
  }

  return {
    outcome: result.outcome,
    document: result.document,
    profile: result.profile,
    user: result.user,
  };
};

const reviewDocument = async (
  documentId: string,
  payload: ReviewDocumentInput,
  actor: AdminActionContext,
): Promise<DriverDocument> => {
  // The ids are read to find whose document this is; they never change. Whether the decision may
  // apply is decided under the lock, in the transition.
  const existing = await prisma.driverDocument.findUnique({
    where: { id: documentId },
    select: { driverProfile: { select: { userId: true, id: true } } },
  });

  if (!existing) {
    throw new NotFoundError('Document set');
  }

  const { document, outcome } = await applyKycDecision({
    driverProfileId: existing.driverProfile.id,
    userId: driverUserId(existing.driverProfile),
    decision: payload.verificationStatus,
    reviewNote: payload.reviewNote,
    rejectionReason: payload.rejectionReason,
    actor,
  });

  if (outcome === 'UNCHANGED') {
    throw new BadRequestError(`Document set is already ${document.verificationStatus}.`);
  }

  return document;
};

export const driverProfileKycSelect = {
  id: true,
  driverReference: true,
  licenseNumber: true,
  kycStatus: true,
  isAvailable: true,
  averageRating: true,
  totalRides: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      status: true,
    },
  },
  document: { select: documentSelect },
  vehicleAssignments: {
    ...activeAssignmentArgs,
    select: {
      vehicle: {
        select: {
          id: true,
          vehicleClass: true,
          vehicleType: true,
          brand: true,
          model: true,
          licensePlate: true,
          approvalStatus: true,
        },
      },
    },
  },
} as const;

type DriverProfileKycRow = Prisma.DriverProfileGetPayload<{
  select: typeof driverProfileKycSelect;
}>;

export type DriverProfileKycPayload = Omit<DriverProfileKycRow, 'vehicleAssignments'> & {
  vehicle: DriverProfileKycRow['vehicleAssignments'][number]['vehicle'] | null;
};

const presentDriverKyc = (row: DriverProfileKycRow): DriverProfileKycPayload =>
  withCurrentVehicle(row);

export interface ReviewDriverKycResult {
  document: DriverDocument;
  profile: DriverProfileKycPayload;
}

const getPendingKycProfiles = async (): Promise<DriverProfileKycPayload[]> => {
  const profiles = await prisma.driverProfile.findMany({
    where: {
      kycStatus: { in: ['UNDER_REVIEW', 'PENDING_DOCS'] },
    },
    select: driverProfileKycSelect,
    orderBy: { createdAt: 'asc' },
  });
  return profiles.map(presentDriverKyc);
};

const reviewDriverKyc = async (
  driverProfileId: string,
  payload: ReviewKycInput,
  actor: AdminActionContext,
): Promise<ReviewDriverKycResult> => {
  // The ids and whether a document exists are read to answer 404/400 early; the decision itself is
  // validated again under the lock, in the transition.
  const profile = await prisma.driverProfile.findUnique({
    where: { id: driverProfileId },
    select: { user: { select: { id: true } }, document: { select: { id: true } } },
  });

  if (!profile) {
    throw new NotFoundError('DriverProfile');
  }

  if (!profile.document) {
    throw new BadRequestError('This driver has not submitted any KYC documents yet.');
  }

  const { document } = await applyKycDecision({
    driverProfileId,
    userId: driverUser(profile).id,
    decision: payload.kycStatus,
    reviewNote: payload.reviewNote,
    rejectionReason: payload.rejectionReason,
    actor,
  });

  const updatedProfile = await prisma.driverProfile.findUniqueOrThrow({
    where: { id: driverProfileId },
    select: driverProfileKycSelect,
  });

  return { document, profile: presentDriverKyc(updatedProfile) };
};

const getMyDocuments = async (userId: string): Promise<KycDocumentPayload | null> => {
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId },
  });

  if (!driverProfile) {
    throw new NotFoundError('Driver profile');
  }

  return await prisma.driverDocument.findUnique({
    where: { driverProfileId: driverProfile.id },
    select: documentSelect,
  });
};

const getKycRequirements = (): KycRequirementItem[] => {
  return REQUIRED_KYC_DOCUMENTS.map((doc) => ({
    documentType: doc.type,
    label: doc.label,
    description: doc.description,
    requiresExpiry: doc.requiresExpiry,
  }));
};

export const pendingKycSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  createdAt: true,
  driverProfile: {
    select: {
      id: true,
      driverReference: true,
      licenseNumber: true,
      licenseExpiresAt: true,
      kycStatus: true,
      createdAt: true,
      document: { select: documentSelect },
      vehicleAssignments: {
        ...activeAssignmentArgs,
        select: {
          vehicle: {
            select: {
              id: true,
              brand: true,
              model: true,
              licensePlate: true,
              approvalStatus: true,
            },
          },
        },
      },
    },
  },
  tvdeOperatorProfile: {
    select: {
      id: true,
      operatorReference: true,
      tradingName: true,
      legalCompanyName: true,
      imtLicenceNumber: true,
      licenceExpiresAt: true,
      nif: true,
      contactEmail: true,
      contactPhone: true,
      status: true,
      submittedAt: true,
      createdAt: true,
      photoUrl: true,
      documents: currentDocumentsInclude,
    },
  },
} as const;

type PendingKycRow = Prisma.UserGetPayload<{ select: typeof pendingKycSelect }>;

type PendingKycDriver = NonNullable<PendingKycRow['driverProfile']>;

export type PendingKycItem = Omit<PendingKycRow, 'driverProfile'> & {
  driverProfile:
    | (Omit<PendingKycDriver, 'vehicleAssignments'> & {
        vehicle: PendingKycDriver['vehicleAssignments'][number]['vehicle'] | null;
      })
    | null;
};

const presentPendingKyc = ({ driverProfile, ...user }: PendingKycRow): PendingKycItem => ({
  ...user,
  driverProfile: driverProfile ? withCurrentVehicle(driverProfile) : null,
});

export interface PendingKycResponse {
  items: PendingKycItem[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    totalPage: number;
  };
}

/** Operators waiting for an admin decision. */
const PENDING_OPERATOR_STATUSES: OperatorStatus[] = ['SUBMITTED', 'UNDER_REVIEW'];

const getPendingKyc = async (query: PendingKycQueryInput): Promise<PendingKycResponse> => {
  const { role, page = 1, limit = 20 } = query;
  const skip = (page - 1) * limit;

  const where: Prisma.UserWhereInput = {
    isDeleted: false,
  };

  if (role === 'DRIVER') {
    where.role = 'DRIVER';
    where.driverProfile = {
      kycStatus: { in: ['UNDER_REVIEW', 'PENDING_DOCS'] },
    };
  } else if (role === 'TVDE_OPERATOR') {
    where.role = 'TVDE_OPERATOR';
    where.tvdeOperatorProfile = {
      status: { in: PENDING_OPERATOR_STATUSES },
    };
  } else {
    where.OR = [
      {
        role: 'DRIVER',
        driverProfile: {
          kycStatus: { in: ['UNDER_REVIEW', 'PENDING_DOCS'] },
        },
      },
      {
        role: 'TVDE_OPERATOR',
        tvdeOperatorProfile: {
          status: { in: PENDING_OPERATOR_STATUSES },
        },
      },
    ];
  }

  const [total, items] = await prisma.$transaction([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      select: pendingKycSelect,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;

  return {
    items: items.map(presentPendingKyc),
    meta: {
      page,
      limit,
      total,
      totalPages,
      totalPage: totalPages,
    },
  };
};

const driverActionResponse = (
  message: string,
  userId: string,
  result: DriverTransitionResult,
): UserKycActionResponse => ({
  message,
  userId,
  role: 'DRIVER',
  status: result.user.status,
  ...(result.reconciliationRequired ? { reconciliationRequired: true } : {}),
  ...(result.note ? { note: result.note } : {}),
});

type AccountAction = 'accept' | 'reject' | 'block' | 'unblock';
type DriverAccountChange = Parameters<NonNullable<DriverTransitionParams['onApplied']>>[1];

const ACCOUNT_AUDIT = {
  accept: { eventType: 'kyc.account.approved', action: 'APPROVE' },
  reject: { eventType: 'kyc.account.rejected', action: 'REJECT' },
  block: { eventType: 'kyc.account.suspended', action: 'STATUS_CHANGE' },
  unblock: { eventType: 'kyc.account.unblocked', action: 'STATUS_CHANGE' },
} as const;

const recordAccountAudit = (
  tx: TransactionClient,
  actor: AdminActionContext,
  kind: AccountAction,
  target: { userId: string; role: 'DRIVER' | 'TVDE_OPERATOR' },
  change: { from: UserStatus; to: UserStatus; reason?: string | null },
): Promise<void> => {
  const codes = KycPermissions[kind];
  const permissionCode = codes.declared[target.role === 'DRIVER' ? 0 : 1];
  const tierOne = permissionCode === 'admin:driver-document:verify';
  return recordKycAudit(tx, actor, {
    ...ACCOUNT_AUDIT[kind],
    resourceType: 'USER_ACCOUNT',
    resourceId: target.userId,
    targetUserId: target.userId,
    permissionCode,
    reason: tierOne ? auditableReason(change.reason) : change.reason,
    before: { role: target.role, status: change.from },
    after: { role: target.role, status: change.to },
  });
};

const driverAccountAudit =
  (actor: AdminActionContext, kind: AccountAction, userId: string, reason?: string | null) =>
  (tx: TransactionClient, change: DriverAccountChange): Promise<void> =>
    recordAccountAudit(
      tx,
      actor,
      kind,
      { userId, role: 'DRIVER' },
      { from: change.before.userStatus, to: change.result.user.status, reason },
    );

const APPROVABLE_OPERATOR_STATUSES: readonly OperatorStatus[] = ['SUBMITTED', 'UNDER_REVIEW'];
const APPROVABLE_DOCUMENT_STATUSES: DocumentVerificationStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'VERIFIED',
];

/**
 * Part 2: an Operator is approved only from a review status, with an unexpired TVDE licence and every
 * required document on file and usable. Call under the account lock.
 */
const assertOperatorApprovable = async (
  tx: TransactionClient,
  operatorId: string,
  now: Date,
): Promise<void> => {
  const operator = await tx.tvdeOperator.findUniqueOrThrow({
    where: { id: operatorId },
    select: {
      status: true,
      imtLicenceNumber: true,
      licenceExpiresAt: true,
      documents: {
        where: { isCurrent: true },
        select: { type: true, status: true, expiresAt: true },
      },
    },
  });

  if (operator.status === 'DRAFT') {
    throw new BadRequestError('Operator has not submitted onboarding yet.');
  }
  if (!APPROVABLE_OPERATOR_STATUSES.includes(operator.status)) {
    throw new AppError(
      `The Operator cannot be approved while it is ${operator.status}.`,
      409,
      'OPERATOR_NOT_AWAITING_REVIEW',
    );
  }
  if (
    !operator.imtLicenceNumber ||
    !operator.licenceExpiresAt ||
    operator.licenceExpiresAt <= now
  ) {
    throw new AppError(
      'The Operator needs a TVDE licence number and an unexpired licence expiry date before approval.',
      409,
      'OPERATOR_LICENCE_INVALID',
    );
  }

  const unusable = REQUIRED_ONBOARDING_DOCUMENT_TYPES.flatMap((type) => {
    const document = operator.documents.find((row) => row.type === type);
    if (!document) return [{ type, problem: 'MISSING' }];
    if (!APPROVABLE_DOCUMENT_STATUSES.includes(document.status)) {
      return [{ type, problem: document.status }];
    }
    if (document.expiresAt && document.expiresAt <= now) return [{ type, problem: 'EXPIRED' }];
    return [];
  });
  if (unusable.length > 0) {
    throw new AppError(
      'Required Operator documents are missing, rejected or expired.',
      409,
      'OPERATOR_DOCUMENTS_INCOMPLETE',
      { documents: unusable },
    );
  }
};

const acceptUser = async (
  actor: AdminActionContext,
  userId: string,
  input: AccountActionInput = {},
): Promise<UserKycActionResponse> => {
  const adminId = actor.userId;
  // Only the role and, for an Operator, its profile are read here. A Driver's standing is read in
  // the transition, under the lock.
  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: { tvdeOperatorProfile: true },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be reviewed via KYC.');
  }

  if (user.role === 'DRIVER') {
    const result = await transitionDriverKyc({
      userId,
      action: { type: 'APPROVE' },
      reviewerId: adminId,
      actionLabel: 'approve this account',
      source: 'accept-user',
      onApplied: driverAccountAudit(actor, 'accept', userId, input.reason),
    });
    return driverActionResponse('Driver KYC approved successfully', userId, result);
  }

  await prisma.$transaction(async (tx) => {
    const { status } = await lockAccountStatus(tx, userId);
    assertKycMayChangeStatus(status, 'approve this account');

    const operator = user.tvdeOperatorProfile;
    if (!operator) {
      throw new BadRequestError('Operator profile not found.');
    }
    const reviewedAt = new Date();
    await assertOperatorApprovable(tx, operator.id, reviewedAt);

    await tx.user.update({
      where: { id: userId },
      data: { status: 'ACTIVE', previousStatus: null },
    });

    await tx.tvdeOperator.update({
      where: { id: operator.id },
      data: {
        status: 'APPROVED',
        previousStatus: null,
        rejectionReason: null,
        suspensionReason: null,
        reviewedAt,
        reviewedById: adminId,
        lastVerifiedAt: reviewedAt,
      },
    });

    await recordAccountAudit(
      tx,
      actor,
      'accept',
      { userId, role: 'TVDE_OPERATOR' },
      { from: status, to: 'ACTIVE', reason: input.reason },
    );

    // Only documents awaiting review are verified. A rejected one stays rejected.
    await tx.tvdeOperatorDocument.updateMany({
      where: {
        operatorId: operator.id,
        isCurrent: true,
        status: { in: ['SUBMITTED', 'UNDER_REVIEW'] },
        OR: [{ expiresAt: null }, { expiresAt: { gt: reviewedAt } }],
      },
      data: {
        status: 'VERIFIED',
        rejectionReason: null,
        reviewedAt,
        reviewedById: adminId,
      },
    });
  });

  if (user.tvdeOperatorProfile) {
    void EligibilityService.observeDriversForOperator(
      user.tvdeOperatorProfile.id,
      'OPERATOR_CHANGE',
    );
  }

  void NotificationService.dispatch({
    userId,
    type: 'SYSTEM',
    title: 'KYC Approved',
    message: 'Your Operator profile has been verified and approved.',
    data: { role: user.role, status: 'ACTIVE' },
  }).catch(logNotificationFailure('accept-user'));

  return {
    message: 'Operator KYC approved successfully',
    userId,
    role: user.role,
    status: 'ACTIVE',
  };
};

const rejectUser = async (
  actor: AdminActionContext,
  userId: string,
  payload: RejectUserInput,
): Promise<UserKycActionResponse> => {
  const adminId = actor.userId;
  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: { tvdeOperatorProfile: true },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be reviewed via KYC.');
  }

  if (user.role === 'DRIVER') {
    const result = await transitionDriverKyc({
      userId,
      action: { type: 'REJECT' },
      reviewerId: adminId,
      reason: payload.rejectionReason,
      actionLabel: 'reject this account',
      source: 'reject-user',
      onApplied: driverAccountAudit(actor, 'reject', userId, payload.rejectionReason),
    });
    return driverActionResponse('Driver KYC rejected successfully', userId, result);
  }

  await prisma.$transaction(async (tx) => {
    const { status } = await lockAccountStatus(tx, userId);
    assertKycMayChangeStatus(status, 'reject this account');

    await tx.user.update({
      where: { id: userId },
      data: { status: 'PENDING_VERIFICATION' },
    });

    const operator = user.tvdeOperatorProfile;
    if (!operator) {
      throw new BadRequestError('Operator profile not found.');
    }
    if (operator.status === 'DRAFT') {
      throw new BadRequestError('Operator has not submitted onboarding yet.');
    }

    const reviewedAt = new Date();
    await tx.tvdeOperator.update({
      where: { id: operator.id },
      data: {
        status: 'REJECTED',
        rejectionReason: payload.rejectionReason,
        reviewedAt,
        reviewedById: adminId,
      },
    });

    await tx.tvdeOperatorDocument.updateMany({
      where: {
        operatorId: operator.id,
        isCurrent: true,
        status: { in: ['SUBMITTED', 'UNDER_REVIEW'] },
      },
      data: {
        status: 'REJECTED',
        rejectionReason: payload.rejectionReason,
        reviewedAt,
        reviewedById: adminId,
      },
    });

    await recordAccountAudit(
      tx,
      actor,
      'reject',
      { userId, role: 'TVDE_OPERATOR' },
      {
        from: status,
        to: 'PENDING_VERIFICATION',
        reason: auditableReason(payload.rejectionReason),
      },
    );
  });

  if (user.tvdeOperatorProfile) {
    void EligibilityService.observeDriversForOperator(
      user.tvdeOperatorProfile.id,
      'OPERATOR_CHANGE',
    );
  }

  void NotificationService.dispatch({
    userId,
    type: 'SYSTEM',
    title: 'KYC Rejected',
    message: `Your KYC submission was rejected. Reason: ${payload.rejectionReason}. Please update your details and resubmit.`,
    data: { role: user.role, status: 'PENDING_VERIFICATION', reason: payload.rejectionReason },
  }).catch(logNotificationFailure('reject-user'));

  return {
    message: 'Operator KYC rejected successfully',
    userId,
    role: user.role,
    status: 'PENDING_VERIFICATION',
  };
};

const blockUser = async (
  actor: AdminActionContext,
  userId: string,
  input: BlockUserInput,
): Promise<UserKycActionResponse> => {
  const adminId = actor.userId;
  if (adminId === userId) {
    throw new ForbiddenError('You cannot block your own account.');
  }

  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: { tvdeOperatorProfile: true },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be blocked here.');
  }

  if (user.role === 'DRIVER') {
    const result = await transitionDriverKyc({
      userId,
      action: { type: 'SUSPEND', decision: 'SUSPENDED', failIfSuspended: true },
      reviewerId: adminId,
      actionLabel: 'block this account',
      source: 'block-user',
      onApplied: driverAccountAudit(actor, 'block', userId, input.reason),
    });
    return driverActionResponse('Driver blocked successfully', userId, result);
  }

  if (user.status === 'SUSPENDED') {
    throw new BadRequestError('User is already blocked.');
  }

  await prisma.$transaction(async (tx) => {
    // The status is read again under the lock, so two administrators blocking at once cannot
    // record the already-suspended state as the one to restore.
    const locked = await lockAccountStatus(tx, userId);
    if (locked.status === 'SUSPENDED') {
      throw new BadRequestError('User is already blocked.');
    }
    await tx.user.update({
      where: { id: userId },
      data: {
        previousStatus: locked.status,
        status: 'SUSPENDED',
      },
    });

    if (user.tvdeOperatorProfile) {
      await tx.tvdeOperator.update({
        where: { id: user.tvdeOperatorProfile.id },
        data: {
          previousStatus: user.tvdeOperatorProfile.status,
          status: 'SUSPENDED',
          reviewedAt: new Date(),
          reviewedById: adminId,
        },
      });
    }

    await recordAccountAudit(
      tx,
      actor,
      'block',
      { userId, role: 'TVDE_OPERATOR' },
      { from: locked.status, to: 'SUSPENDED', reason: input.reason },
    );
  });

  // Revocation clears the FID, so keep it for the notice below.
  const noticeFid = (await prisma.user.findUnique({ where: { id: userId }, select: { fid: true } }))
    ?.fid;
  await AuthService.revokeAllUserSessions(userId);

  if (user.tvdeOperatorProfile) {
    void EligibilityService.observeDriversForOperator(
      user.tvdeOperatorProfile.id,
      'OPERATOR_CHANGE',
    );
  }

  void NotificationService.dispatch({
    userId,
    type: 'SECURITY',
    fid: noticeFid,
    title: 'Account Blocked',
    message: 'Your account has been suspended by an administrator. Please contact support.',
    data: { status: 'SUSPENDED' },
  }).catch(logNotificationFailure('block-user'));

  return {
    message: 'Operator blocked successfully',
    userId,
    role: user.role,
    status: 'SUSPENDED',
  };
};

const unblockUser = async (
  actor: AdminActionContext,
  userId: string,
  input: AccountActionInput = {},
): Promise<UserKycActionResponse> => {
  const adminId = actor.userId;
  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: { tvdeOperatorProfile: true },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be unblocked here.');
  }

  if (user.role === 'DRIVER') {
    const result = await transitionDriverKyc({
      userId,
      action: { type: 'UNBLOCK' },
      reviewerId: adminId,
      actionLabel: 'unblock this account',
      source: 'unblock-user',
      onApplied: driverAccountAudit(actor, 'unblock', userId, input.reason),
    });
    return driverActionResponse('Driver unblocked successfully', userId, result);
  }

  if (user.status !== 'SUSPENDED') {
    throw new BadRequestError('User is not currently blocked.');
  }

  let restoredUserStatus: UserStatus = user.previousStatus ?? 'PENDING_VERIFICATION';

  await prisma.$transaction(async (tx) => {
    const locked = await lockAccountStatus(tx, userId);
    if (locked.status !== 'SUSPENDED') {
      throw new BadRequestError('User is not currently blocked.');
    }
    restoredUserStatus = locked.previousStatus ?? 'PENDING_VERIFICATION';
    await tx.user.update({
      where: { id: userId },
      data: {
        status: restoredUserStatus,
        previousStatus: null,
      },
    });

    if (user.tvdeOperatorProfile) {
      const restoredOperatorStatus = user.tvdeOperatorProfile.previousStatus ?? 'DRAFT';
      await tx.tvdeOperator.update({
        where: { id: user.tvdeOperatorProfile.id },
        data: {
          status: restoredOperatorStatus,
          previousStatus: null,
          suspensionReason: null,
          reviewedAt: new Date(),
          reviewedById: adminId,
        },
      });
    }

    await recordAccountAudit(
      tx,
      actor,
      'unblock',
      { userId, role: 'TVDE_OPERATOR' },
      { from: locked.status, to: restoredUserStatus, reason: input.reason },
    );
  });

  if (user.tvdeOperatorProfile) {
    void EligibilityService.observeDriversForOperator(
      user.tvdeOperatorProfile.id,
      'OPERATOR_CHANGE',
    );
  }

  void NotificationService.dispatch({
    userId,
    type: 'SECURITY',
    title: 'Account Unblocked',
    message: 'Your account has been unblocked. Welcome back!',
    data: { status: restoredUserStatus },
  }).catch(logNotificationFailure('unblock-user'));

  return {
    message: 'Operator unblocked successfully',
    userId,
    role: user.role,
    status: restoredUserStatus,
  };
};

const setOperatorLicenceExpiry = async (
  actor: AdminActionContext,
  userId: string,
  input: SetOperatorLicenceExpiryInput,
): Promise<OperatorLicenceExpiryResponse> => {
  const adminId = actor.userId;
  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    select: { id: true, role: true, tvdeOperatorProfile: { select: { id: true } } },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only a TVDE_OPERATOR account has a licence expiry date.');
  }

  if (!user.tvdeOperatorProfile) {
    throw new NotFoundError('Operator profile');
  }

  const operatorId = user.tvdeOperatorProfile.id;
  const licenceExpiresAt = new Date(input.licenceExpiresAt);

  const { previous, updated } = await prisma.$transaction(async (tx) => {
    // Same row lock the block, unblock and review actions take, so this cannot interleave with them.
    await lockAccountStatus(tx, userId);

    // The status is read under the lock: it may have changed since the lookup above.
    const current = await tx.tvdeOperator.findUniqueOrThrow({
      where: { id: operatorId },
      select: { status: true, licenceExpiresAt: true },
    });

    if (current.status === 'DRAFT') {
      throw new BadRequestError('Operator has not submitted onboarding yet.');
    }
    if (!OPERATOR_LICENCE_EXPIRY_SETTABLE_STATUSES.includes(current.status)) {
      throw new ConflictError(
        `The licence expiry cannot be set while the Operator is ${current.status}.`,
      );
    }

    const row = await tx.tvdeOperator.update({
      where: { id: operatorId },
      data: { licenceExpiresAt },
      select: {
        id: true,
        tradingName: true,
        imtLicenceNumber: true,
        status: true,
        licenceExpiresAt: true,
        updatedAt: true,
      },
    });

    // An Admin's own entry is the newer word: a request still waiting must not overwrite it later.
    await tx.operatorLicenceRenewal.updateMany({
      where: { tvdeOperatorId: operatorId, status: 'PENDING' },
      data: { status: 'SUPERSEDED' },
    });
    await writeOperatorAudit(tx, {
      tvdeOperatorId: operatorId,
      action: 'LICENCE_EXPIRY_SET_BY_ADMIN',
      actorId: adminId,
      actorRole: 'ADMIN',
      metadata: {
        previousExpiresAt: current.licenceExpiresAt?.toISOString() ?? null,
        expiresAt: licenceExpiresAt.toISOString(),
      },
    });
    await recordKycAudit(tx, actor, {
      eventType: 'kyc.operator_licence.set',
      action: 'UPDATE',
      resourceType: 'OPERATOR_LICENCE',
      resourceId: operatorId,
      targetUserId: userId,
      permissionCode: 'admin:operator:approve',
      reason: input.reason,
      before: { licenceExpiresAt: current.licenceExpiresAt },
      after: { licenceExpiresAt },
    });

    return { previous: current.licenceExpiresAt, updated: row };
  });

  void EligibilityService.observeDriversForOperator(operatorId, 'OPERATOR_CHANGE');

  // The update is already committed here. A failing log sink must not turn it into an error response.
  try {
    console.info(
      `[kyc] Operator licence expiry set by admin ${adminId} for operator ${operatorId}: ` +
        `${previous ? previous.toISOString() : 'none'} -> ${licenceExpiresAt.toISOString()}`,
    );
  } catch {
    // Nothing useful to do: the change is saved and the caller must see that.
  }

  return {
    message: 'Operator licence expiry updated successfully',
    userId,
    operator: { ...updated, licenceExpiresAt },
    previousLicenceExpiresAt: previous,
    warning: licenceExpiresAt.getTime() <= Date.now() ? OPERATOR_LICENCE_EXPIRED_WARNING : null,
  };
};

const listLicenceRenewals = async ({ status, page, limit }: LicenceRenewalListQuery) => {
  const where: Prisma.OperatorLicenceRenewalWhereInput = { status };
  const [total, items] = await prisma.$transaction([
    prisma.operatorLicenceRenewal.count({ where }),
    prisma.operatorLicenceRenewal.findMany({
      where,
      orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
      include: {
        tvdeOperator: {
          select: {
            userId: true,
            tradingName: true,
            imtLicenceNumber: true,
            status: true,
            licenceExpiresAt: true,
          },
        },
      },
    }),
  ]);

  return { items, meta: buildPaginationMeta(total, page, limit) };
};

/** The only way an Operator's own licence request reaches the dates eligibility reads. */
const reviewLicenceRenewal = async (
  actor: AdminActionContext,
  requestId: string,
  input: ReviewLicenceRenewalInput,
) => {
  const adminId = actor.userId;
  const owner = await prisma.operatorLicenceRenewal.findUnique({
    where: { id: requestId },
    select: { tvdeOperator: { select: { userId: true } } },
  });
  if (!owner) throw new NotFoundError('Licence renewal request');
  const { userId } = owner.tvdeOperator;

  const request = await prisma.$transaction(async (tx) => {
    await lockAccountStatus(tx, userId);
    const current = await tx.operatorLicenceRenewal.findUniqueOrThrow({
      where: { id: requestId },
      include: { tvdeOperator: { select: { status: true, licenceExpiresAt: true } } },
    });
    if (current.status !== 'PENDING') {
      throw new ConflictError(`This request has already been closed (${current.status}).`);
    }

    const approved = input.decision === 'APPROVED';
    if (approved) {
      if (current.tvdeOperator.status !== 'APPROVED') {
        throw new ConflictError(
          `The licence cannot be renewed while the Operator is ${current.tvdeOperator.status}.`,
        );
      }
      if (current.licenceExpiresAt.getTime() <= Date.now()) {
        throw new ConflictError('The requested expiry date has already passed.');
      }
      await tx.tvdeOperator.update({
        where: { id: current.tvdeOperatorId },
        data: {
          licenceExpiresAt: current.licenceExpiresAt,
          ...(current.licenceIssuedAt && { licenceIssuedAt: current.licenceIssuedAt }),
        },
      });
    }

    const reviewed = await tx.operatorLicenceRenewal.update({
      where: { id: current.id },
      data: {
        status: input.decision,
        reviewedById: adminId,
        reviewedAt: new Date(),
        rejectionReason: approved ? null : (input.rejectionReason ?? null),
      },
    });
    await writeOperatorAudit(tx, {
      tvdeOperatorId: current.tvdeOperatorId,
      action: approved ? 'LICENCE_RENEWAL_APPROVED' : 'LICENCE_RENEWAL_REJECTED',
      actorId: adminId,
      actorRole: 'ADMIN',
      metadata: {
        renewalId: current.id,
        previousExpiresAt: current.tvdeOperator.licenceExpiresAt?.toISOString() ?? null,
        requestedExpiresAt: current.licenceExpiresAt.toISOString(),
        rejectionReason: approved ? null : (input.rejectionReason ?? null),
      },
    });
    await recordKycAudit(tx, actor, {
      eventType: 'kyc.licence_renewal.reviewed',
      action: approved ? 'APPROVE' : 'REJECT',
      resourceType: 'OPERATOR_LICENCE',
      resourceId: current.tvdeOperatorId,
      targetUserId: userId,
      permissionCode: 'admin:operator:approve',
      reason: input.reason ?? input.rejectionReason ?? null,
      before: { licenceExpiresAt: current.tvdeOperator.licenceExpiresAt, renewalStatus: 'PENDING' },
      after: {
        licenceExpiresAt: approved
          ? current.licenceExpiresAt
          : current.tvdeOperator.licenceExpiresAt,
        renewalStatus: input.decision,
      },
    });

    return reviewed;
  });

  if (request.status === 'APPROVED') {
    void EligibilityService.observeDriversForOperator(request.tvdeOperatorId, 'OPERATOR_CHANGE');
  }
  void NotificationService.dispatch({
    userId,
    type: 'SYSTEM',
    title: request.status === 'APPROVED' ? 'Licence renewal approved' : 'Licence renewal rejected',
    message:
      request.status === 'APPROVED'
        ? 'Your new IMT licence dates are now on record.'
        : `Your IMT licence renewal was rejected. Reason: ${input.rejectionReason}`,
    data: { renewalId: request.id },
  }).catch(logNotificationFailure('licence-renewal-review'));

  return request;
};

export const KycService = {
  listLicenceRenewals,
  reviewLicenceRenewal,
  submitAllDocuments,
  getKycStatus,
  getPendingDocuments,
  getAllDocuments,
  reviewDocument,
  applyKycDecision,
  getPendingKycProfiles,
  reviewDriverKyc,
  getMyDocuments,
  getKycRequirements,
  getPendingKyc,
  acceptUser,
  rejectUser,
  blockUser,
  unblockUser,
  setOperatorLicenceExpiry,
};
