import type { DriverDocument, KycStatus, OperatorStatus, Prisma, UserStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { AuthService } from '../auth/auth.service';
import {
  isoUtcDatetimeSchema,
  PendingKycQueryInput,
  RejectUserInput,
  ReviewDocumentInput,
  ReviewKycInput,
  SetOperatorLicenceExpiryInput,
} from './kyc.validation';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { deleteFromRustFSInBackground } from '../../utils/rustfs.util';
import type {
  ApplyKycDecisionParams,
  FlattenedKycDocuments,
  KycRequirementItem,
  OperatorLicenceExpiryResponse,
  SingleDocumentPayload,
  UserKycActionResponse,
} from './kyc.interface';
import {
  EXPIRY_REQUIRED_TYPES,
  KYC_OUTCOMES,
  OPERATOR_LICENCE_EXPIRED_WARNING,
  OPERATOR_LICENCE_EXPIRY_SETTABLE_STATUSES,
  REQUIRED_KYC_DOCUMENTS,
} from './kyc.constant';
import { activeAssignmentArgs, withCurrentVehicle } from '../vehicle/vehicle.util';
import { currentDocumentsInclude } from '../operator/operator.service';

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

const submitAllDocuments = async (
  userId: string,
  documents: SingleDocumentPayload[],
): Promise<DriverDocument> => {
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId },
  });

  if (!driverProfile) {
    throw new NotFoundError('Driver profile', {
      message: 'Driver profile not found. Only registered drivers can submit KYC documents.',
    });
  }

  const flattenedData = buildFlattenedData(documents);

  const previous = await prisma.driverDocument.findUnique({
    where: { driverProfileId: driverProfile.id },
  });

  const upserted = await prisma.$transaction(async (tx) => {
    const { status } = await lockAccountStatus(tx, userId);
    // A suspended or deactivated account cannot put itself back into review.
    assertKycMayChangeStatus(status, 'submit documents');

    const document = await tx.driverDocument.upsert({
      where: { driverProfileId: driverProfile.id },
      create: {
        driverProfileId: driverProfile.id,
        verificationStatus: 'PENDING',
        ...flattenedData,
      },
      update: {
        verificationStatus: 'PENDING',
        reviewNote: null,
        rejectionReason: null,
        reviewedAt: null,
        ...flattenedData,
      },
    });
    await tx.driverProfile.update({
      where: { id: driverProfile.id },
      data: { kycStatus: 'UNDER_REVIEW' },
    });
    await tx.user.update({ where: { id: userId }, data: { status: 'PENDING_VERIFICATION' } });

    return document;
  });

  // Drop superseded objects in the background, but never one that was just re-submitted.
  if (previous) {
    const kept = new Set(documents.map((d) => d.documentUrl));
    deleteFromRustFSInBackground(
      ...[
        previous.drivingLicenseUrl,
        previous.nationalIdUrl,
        previous.driverSelfieUrl,
        previous.proofOfAddressUrl,
        previous.taxIdUrl,
      ].filter((url) => url && !kept.has(url)),
    );
  }

  return upserted;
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

const applyKycDecision = async (
  params: ApplyKycDecisionParams,
): Promise<ApplyKycDecisionResult> => {
  const { driverProfileId, userId, decision } = params;
  const outcome = KYC_OUTCOMES[decision];

  const { document, profile, user } = await prisma.$transaction(async (tx) => {
    const { status } = await lockAccountStatus(tx, userId);
    // Approving or rejecting a review must not lift a suspension. Suspending is always allowed.
    if (outcome.userStatus !== 'SUSPENDED') {
      assertKycMayChangeStatus(status, `${decision.toLowerCase()} this review`);
    }

    const document = await tx.driverDocument.update({
      where: { driverProfileId },
      data: {
        verificationStatus: decision,
        reviewNote: params.reviewNote ?? null,
        rejectionReason: decision === 'APPROVED' ? null : (params.rejectionReason ?? null),
        reviewedAt: new Date(),
      },
    });
    const profile = await tx.driverProfile.update({
      where: { id: driverProfileId },
      data: { kycStatus: outcome.kycStatus, isAvailable: false, resumeOnlineAfterRide: false },
      select: { id: true, kycStatus: true, isAvailable: true },
    });
    const user = await tx.user.update({
      where: { id: userId },
      data: {
        status: outcome.userStatus,
        // Remember where the account was, so that an unblock can put it back.
        ...(outcome.userStatus === 'SUSPENDED' && status !== 'SUSPENDED'
          ? { previousStatus: status }
          : {}),
      },
      select: { id: true, status: true },
    });

    return { document, profile, user };
  });

  const reason = params.rejectionReason ?? params.reviewNote ?? null;
  const reasonText = reason ? ` Reason: ${reason}` : '';
  const notice =
    decision === 'APPROVED'
      ? {
          type: 'SYSTEM' as const,
          title: 'KYC approved',
          message: 'Your documents were approved. You can now go online and accept rides.',
        }
      : decision === 'REJECTED'
        ? {
            type: 'SYSTEM' as const,
            title: 'KYC rejected',
            message: `Your KYC submission was rejected.${reasonText} Please update your documents and resubmit.`,
          }
        : {
            type: 'SECURITY' as const,
            title: 'Driver account suspended',
            message: `Your driver account was suspended after review.${reasonText}`,
          };

  void NotificationService.dispatch({
    userId,
    ...notice,
    data: { kycStatus: outcome.kycStatus, decision, reason },
  }).catch(logNotificationFailure('kyc-review'));

  if (outcome.userStatus !== 'ACTIVE') {
    await AuthService.revokeAllUserSessions(userId);
  }

  return { document, profile, user };
};

const reviewDocument = async (
  documentId: string,
  payload: ReviewDocumentInput,
): Promise<DriverDocument> => {
  const existing = await prisma.driverDocument.findUnique({
    where: { id: documentId },
    include: {
      driverProfile: {
        select: { userId: true, id: true },
      },
    },
  });

  if (!existing) {
    throw new NotFoundError('Document set');
  }

  if (existing.verificationStatus === payload.verificationStatus) {
    throw new BadRequestError(`Document set is already ${existing.verificationStatus}.`);
  }

  const { document } = await applyKycDecision({
    driverProfileId: existing.driverProfile.id,
    userId: existing.driverProfile.userId,
    decision: payload.verificationStatus,
    reviewNote: payload.reviewNote,
    rejectionReason: payload.rejectionReason,
  });

  return document;
};

export const driverProfileKycSelect = {
  id: true,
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
): Promise<ReviewDriverKycResult> => {
  const profile = await prisma.driverProfile.findUnique({
    where: { id: driverProfileId },
    include: { document: true, user: { select: { id: true } } },
  });

  if (!profile) {
    throw new NotFoundError('DriverProfile');
  }

  if (!profile.document) {
    throw new BadRequestError('This driver has not submitted any KYC documents yet.');
  }

  const { document } = await applyKycDecision({
    driverProfileId,
    userId: profile.user.id,
    decision: payload.kycStatus,
    reviewNote: payload.reviewNote,
    rejectionReason: payload.rejectionReason,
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

const acceptUser = async (adminId: string, userId: string): Promise<UserKycActionResponse> => {
  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: {
      driverProfile: {
        include: { document: true },
      },
      tvdeOperatorProfile: true,
    },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be reviewed via KYC.');
  }

  await prisma.$transaction(async (tx) => {
    const { status } = await lockAccountStatus(tx, userId);
    assertKycMayChangeStatus(status, 'approve this account');

    await tx.user.update({
      where: { id: userId },
      data: { status: 'ACTIVE', previousStatus: null },
    });

    if (user.role === 'DRIVER') {
      if (!user.driverProfile || !user.driverProfile.document) {
        throw new BadRequestError('Driver has not submitted KYC documents yet.');
      }

      await tx.driverProfile.update({
        where: { id: user.driverProfile.id },
        data: { kycStatus: 'APPROVED', previousKycStatus: null },
      });

      await tx.driverDocument.update({
        where: { id: user.driverProfile.document.id },
        data: {
          verificationStatus: 'APPROVED',
          previousVerificationStatus: null,
          rejectionReason: null,
          reviewedAt: new Date(),
        },
      });
    } else {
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
          status: 'APPROVED',
          previousStatus: null,
          rejectionReason: null,
          suspensionReason: null,
          reviewedAt,
          reviewedById: adminId,
          lastVerifiedAt: reviewedAt,
        },
      });

      await tx.tvdeOperatorDocument.updateMany({
        where: { operatorId: operator.id, isCurrent: true, status: { not: 'EXPIRED' } },
        data: {
          status: 'VERIFIED',
          rejectionReason: null,
          reviewedAt,
          reviewedById: adminId,
        },
      });
    }
  });

  void NotificationService.dispatch({
    userId,
    type: 'SYSTEM',
    title: 'KYC Approved',
    message:
      user.role === 'DRIVER'
        ? 'Your KYC documents were approved. You can now go online and accept rides.'
        : 'Your Operator profile has been verified and approved.',
    data: { role: user.role, status: 'ACTIVE' },
  }).catch(logNotificationFailure('accept-user'));

  return {
    message: `${user.role === 'DRIVER' ? 'Driver' : 'Operator'} KYC approved successfully`,
    userId,
    role: user.role,
    status: 'ACTIVE',
  };
};

const rejectUser = async (
  adminId: string,
  userId: string,
  payload: RejectUserInput,
): Promise<UserKycActionResponse> => {
  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: {
      driverProfile: {
        include: { document: true },
      },
      tvdeOperatorProfile: true,
    },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be reviewed via KYC.');
  }

  await prisma.$transaction(async (tx) => {
    const { status } = await lockAccountStatus(tx, userId);
    assertKycMayChangeStatus(status, 'reject this account');

    await tx.user.update({
      where: { id: userId },
      data: { status: 'PENDING_VERIFICATION' },
    });

    if (user.role === 'DRIVER') {
      if (!user.driverProfile || !user.driverProfile.document) {
        throw new BadRequestError('Driver has not submitted KYC documents yet.');
      }

      await tx.driverProfile.update({
        where: { id: user.driverProfile.id },
        data: { kycStatus: 'REJECTED', isAvailable: false, resumeOnlineAfterRide: false },
      });

      await tx.driverDocument.update({
        where: { id: user.driverProfile.document.id },
        data: {
          verificationStatus: 'REJECTED',
          rejectionReason: payload.rejectionReason,
          reviewedAt: new Date(),
        },
      });
    } else {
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
    }
  });

  void NotificationService.dispatch({
    userId,
    type: 'SYSTEM',
    title: 'KYC Rejected',
    message: `Your KYC submission was rejected. Reason: ${payload.rejectionReason}. Please update your details and resubmit.`,
    data: { role: user.role, status: 'PENDING_VERIFICATION', reason: payload.rejectionReason },
  }).catch(logNotificationFailure('reject-user'));

  return {
    message: `${user.role === 'DRIVER' ? 'Driver' : 'Operator'} KYC rejected successfully`,
    userId,
    role: user.role,
    status: 'PENDING_VERIFICATION',
  };
};

const blockUser = async (adminId: string, userId: string): Promise<UserKycActionResponse> => {
  if (adminId === userId) {
    throw new ForbiddenError('You cannot block your own account.');
  }

  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: {
      driverProfile: {
        include: { document: true },
      },
      tvdeOperatorProfile: true,
    },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be blocked here.');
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

    if (user.role === 'DRIVER' && user.driverProfile) {
      await tx.driverProfile.update({
        where: { id: user.driverProfile.id },
        data: {
          previousKycStatus: user.driverProfile.kycStatus,
          kycStatus: 'SUSPENDED',
          isAvailable: false,
          resumeOnlineAfterRide: false,
        },
      });

      if (user.driverProfile.document) {
        await tx.driverDocument.update({
          where: { id: user.driverProfile.document.id },
          data: {
            previousVerificationStatus: user.driverProfile.document.verificationStatus,
            verificationStatus: 'SUSPENDED',
          },
        });
      }
    } else if (user.role === 'TVDE_OPERATOR' && user.tvdeOperatorProfile) {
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
  });

  await AuthService.revokeAllUserSessions(userId);

  void NotificationService.dispatch({
    userId,
    type: 'SECURITY',
    title: 'Account Blocked',
    message: 'Your account has been suspended by an administrator. Please contact support.',
    data: { status: 'SUSPENDED' },
  }).catch(logNotificationFailure('block-user'));

  return {
    message: `${user.role === 'DRIVER' ? 'Driver' : 'Operator'} blocked successfully`,
    userId,
    role: user.role,
    status: 'SUSPENDED',
  };
};

const unblockUser = async (adminId: string, userId: string): Promise<UserKycActionResponse> => {
  const user = await prisma.user.findFirst({
    where: { id: userId, isDeleted: false },
    include: {
      driverProfile: {
        include: { document: true },
      },
      tvdeOperatorProfile: true,
    },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  if (user.role !== 'DRIVER' && user.role !== 'TVDE_OPERATOR') {
    throw new BadRequestError('Only DRIVER or TVDE_OPERATOR accounts can be unblocked here.');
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

    if (user.role === 'DRIVER' && user.driverProfile) {
      const restoredKyc = user.driverProfile.previousKycStatus ?? 'PENDING_DOCS';
      await tx.driverProfile.update({
        where: { id: user.driverProfile.id },
        data: {
          kycStatus: restoredKyc,
          previousKycStatus: null,
        },
      });

      if (user.driverProfile.document) {
        const restoredDoc = user.driverProfile.document.previousVerificationStatus ?? 'PENDING';
        await tx.driverDocument.update({
          where: { id: user.driverProfile.document.id },
          data: {
            verificationStatus: restoredDoc,
            previousVerificationStatus: null,
          },
        });
      }
    } else if (user.role === 'TVDE_OPERATOR' && user.tvdeOperatorProfile) {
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
  });

  void NotificationService.dispatch({
    userId,
    type: 'SECURITY',
    title: 'Account Unblocked',
    message: 'Your account has been unblocked. Welcome back!',
    data: { status: restoredUserStatus },
  }).catch(logNotificationFailure('unblock-user'));

  return {
    message: `${user.role === 'DRIVER' ? 'Driver' : 'Operator'} unblocked successfully`,
    userId,
    role: user.role,
    status: restoredUserStatus,
  };
};

const setOperatorLicenceExpiry = async (
  adminId: string,
  userId: string,
  input: SetOperatorLicenceExpiryInput,
): Promise<OperatorLicenceExpiryResponse> => {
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

    return { previous: current.licenceExpiresAt, updated: row };
  });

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

export const KycService = {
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
