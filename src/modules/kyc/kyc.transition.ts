import type { DriverDocument, DriverProfile, KycStatus, UserStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AuthService } from '../auth/auth.service';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import {
  planDriverReactivation,
  planDriverTransition,
  type DriverKycAction,
  type DriverKycPlan,
  type DriverKycState,
} from './kyc.policy';
import { recordLegacyReview } from '../driver-document/driver-document.store';
import { EligibilityService } from '../driver/eligibility.service';

/**
 * The canonical Driver KYC transition. Every route that changes a Driver's review or suspension
 * standing goes through `transitionDriverKyc`; the routes are thin adapters that choose the action
 * and shape the response.
 *
 * Inside one transaction it: takes the user-row lock (the lock sign-in, sign-out, suspension and
 * submission also take), only then reads the User, DriverProfile and legacy DriverDocument, asks
 * `kyc.policy` for the target state, and writes it. After the commit it sends one notification and
 * revokes sessions by one rule. Nothing mutable is read before the lock.
 *
 * An approval or rejection also decides the URL-based document versions, in the same transaction.
 * Suspension and unblock change the legacy row only: they never rewrite document history.
 */

export interface DriverTransitionParams {
  userId: string;
  /** When given, the profile read under the lock must be this one. */
  driverProfileId?: string;
  action: DriverKycAction;
  /** The administrator acting. Stored on document versions; the legacy row has no column for it. */
  reviewerId?: string | null;
  reviewNote?: string | null;
  /** Rejection reason, or suspension reason. */
  reason?: string | null;
  /** Completes "Cannot <actionLabel>: the account is suspended" for review decisions. */
  actionLabel: string;
  /** The route, for the audit log. */
  source: string;
  /** Refuse (400) a Driver with no document row before anything is planned. */
  requireDocument?: boolean;
  /** Runs inside the transaction once a change has been written, for its audit entry. */
  onApplied?: (
    tx: TransactionClient,
    change: { before: DriverKycState; result: DriverTransitionResult },
  ) => Promise<void>;
}

export interface DriverTransitionResult {
  outcome: DriverKycPlan['outcome'];
  reconciliationRequired: boolean;
  note: string | null;
  user: { id: string; status: UserStatus };
  profile: { id: string; kycStatus: KycStatus; isAvailable: boolean };
  /** null when the Driver has no document row. */
  document: DriverDocument | null;
}

const toState = (
  user: { status: UserStatus; previousStatus: UserStatus | null },
  profile: DriverProfile,
  document: DriverDocument | null,
): DriverKycState => ({
  userStatus: user.status,
  previousUserStatus: user.previousStatus,
  kycStatus: profile.kycStatus,
  previousKycStatus: profile.previousKycStatus,
  documentStatus: document?.verificationStatus ?? null,
  previousDocumentStatus: document?.previousVerificationStatus ?? null,
});

/** Locks the user row, then reads the Driver's whole standing under that lock. */
const readLockedDriver = async (
  tx: TransactionClient,
  userId: string,
  driverProfileId?: string,
): Promise<{
  user: { id: string; status: UserStatus; previousStatus: UserStatus | null };
  profile: DriverProfile;
  document: DriverDocument | null;
}> => {
  await AuthService.lockUserSessions(tx, userId);

  const user = await tx.user.findFirst({
    where: { id: userId, isDeleted: false },
    select: { id: true, role: true, status: true, previousStatus: true },
  });
  if (!user) throw new NotFoundError('User');
  if (user.role !== 'DRIVER') {
    throw new BadRequestError('Only DRIVER accounts can be reviewed here.');
  }

  const profile = await tx.driverProfile.findUnique({
    where: { userId },
    include: { document: true },
  });
  if (!profile || (driverProfileId !== undefined && profile.id !== driverProfileId)) {
    throw new NotFoundError('DriverProfile');
  }

  const { document, ...driverProfile } = profile;
  return { user, profile: driverProfile, document };
};

/** Writes a plan's target. Returns the rows as they are after the write. */
const writeTarget = async (
  tx: TransactionClient,
  params: Pick<DriverTransitionParams, 'userId' | 'action' | 'reviewNote' | 'reason'>,
  plan: DriverKycPlan,
  profile: DriverProfile,
  document: DriverDocument | null,
): Promise<Pick<DriverTransitionResult, 'user' | 'profile' | 'document'>> => {
  const { target } = plan;

  const user = await tx.user.update({
    where: { id: params.userId },
    data: { status: target.userStatus, previousStatus: target.previousUserStatus },
    select: { id: true, status: true },
  });

  const updatedProfile = await tx.driverProfile.update({
    where: { id: profile.id },
    data: {
      kycStatus: target.kycStatus,
      previousKycStatus: target.previousKycStatus,
      ...(target.takeOffline ? { isAvailable: false, resumeOnlineAfterRide: false } : {}),
    },
    select: { id: true, kycStatus: true, isAvailable: true },
  });

  let updatedDocument: DriverDocument | null = null;
  if (document && target.documentStatus !== null) {
    const { action } = params;
    updatedDocument = await tx.driverDocument.update({
      where: { id: document.id },
      data: {
        verificationStatus: target.documentStatus,
        previousVerificationStatus: target.previousDocumentStatus,
        ...(target.stampReview ? { reviewedAt: new Date() } : {}),
        ...(action.type === 'APPROVE'
          ? { reviewNote: params.reviewNote ?? null, rejectionReason: null }
          : action.type === 'REJECT'
            ? { reviewNote: params.reviewNote ?? null, rejectionReason: params.reason ?? null }
            : action.type === 'SUSPEND'
              ? {
                  ...(params.reviewNote ? { reviewNote: params.reviewNote } : {}),
                  ...(params.reason ? { rejectionReason: params.reason } : {}),
                }
              : // Unblock: a restored approval must not keep a suspension reason.
                target.documentStatus === 'REJECTED'
                ? {}
                : { rejectionReason: null }),
      },
    });
  }

  return { user, profile: updatedProfile, document: updatedDocument ?? document };
};

const logTransition = (
  params: DriverTransitionParams,
  plan: DriverKycPlan,
  before: DriverKycState,
): void => {
  // The legacy DriverDocument has no reviewer column, and suspensions write no document version,
  // so this log is the audit trail of who decided.
  // Identifiers only: no names, e-mail addresses, reasons or document URLs.
  try {
    const t = plan.target;
    console.info(
      `[kyc] driver ${params.action.type} ${plan.outcome} source=${params.source} ` +
        `user=${params.userId} reviewer=${params.reviewerId ?? 'none'} ` +
        `from=${before.userStatus}/${before.kycStatus}/${before.documentStatus ?? 'none'} ` +
        `to=${t.userStatus}/${t.kycStatus}/${t.documentStatus ?? 'none'}` +
        (plan.reconciliationRequired ? ' RECONCILIATION_REQUIRED' : ''),
    );
  } catch {
    // A failing log sink must not turn a committed decision into an error response.
  }
};

const noticeFor = (
  params: DriverTransitionParams,
  plan: DriverKycPlan,
): { type: 'SYSTEM' | 'SECURITY'; title: string; message: string } => {
  const reasonText = params.reason ? ` Reason: ${params.reason}` : '';
  switch (params.action.type) {
    case 'APPROVE':
      return {
        type: 'SYSTEM',
        title: 'KYC approved',
        message: 'Your documents were approved. You can now go online and accept rides.',
      };
    case 'REJECT':
      return {
        type: 'SYSTEM',
        title: 'KYC rejected',
        message: `Your KYC submission was rejected.${reasonText} Please update your documents and resubmit.`,
      };
    case 'SUSPEND':
      return {
        type: 'SECURITY',
        title: 'Driver account suspended',
        message: `Your driver account was suspended by an administrator.${reasonText} Please contact support.`,
      };
    case 'UNBLOCK':
      return plan.target.userStatus === 'ACTIVE'
        ? {
            type: 'SECURITY',
            title: 'Account unblocked',
            message: 'Your account has been unblocked. Welcome back!',
          }
        : {
            type: 'SECURITY',
            title: 'Account unblocked',
            message:
              'Your account has been unblocked. Your documents must be reviewed again before you can go online.',
          };
  }
};

/**
 * The one post-commit policy. Applied only when something changed:
 *  - one notification, from the action;
 *  - every session is revoked whenever the account is not ACTIVE afterwards (rejected or
 *    suspended), so no token outlives the standing it was issued for.
 */
const afterCommit = async (
  params: DriverTransitionParams,
  plan: DriverKycPlan,
  result: DriverTransitionResult,
): Promise<void> => {
  const notice = noticeFor(params, plan);
  // Revocation below clears the FID and the notice is sent without waiting, so read it first.
  const noticeFid = (
    await prisma.user.findUnique({ where: { id: params.userId }, select: { fid: true } })
  )?.fid;
  void NotificationService.dispatch({
    userId: params.userId,
    fid: noticeFid,
    ...notice,
    data: {
      kycStatus: result.profile.kycStatus,
      status: result.user.status,
      action: params.action.type,
      reason: params.reason ?? null,
    },
  }).catch(logNotificationFailure(`kyc-${params.source}`));

  if (result.user.status !== 'ACTIVE') {
    await AuthService.revokeAllUserSessions(params.userId);
  }

  // KYC approval, rejection, suspension and unblocking all change standing eligibility. Record the
  // transition now instead of waiting for the next availability or dispatch request.
  void EligibilityService.observeDriverByUserId(params.userId, 'KYC_REVIEW');
};

export const transitionDriverKyc = async (
  params: DriverTransitionParams,
): Promise<DriverTransitionResult> => {
  const { plan, before, result } = await prisma.$transaction(async (tx) => {
    const locked = await readLockedDriver(tx, params.userId, params.driverProfileId);
    if (params.requireDocument && !locked.document) {
      throw new BadRequestError('This driver has not submitted any KYC documents yet.');
    }
    const state = toState(locked.user, locked.profile, locked.document);
    const planned = planDriverTransition(state, params.action, { actionLabel: params.actionLabel });

    if (planned.outcome === 'UNCHANGED') {
      return {
        plan: planned,
        before: state,
        result: {
          outcome: planned.outcome,
          reconciliationRequired: false,
          note: null,
          user: { id: locked.user.id, status: locked.user.status },
          profile: {
            id: locked.profile.id,
            kycStatus: locked.profile.kycStatus,
            isAvailable: locked.profile.isAvailable,
          },
          document: locked.document,
        } satisfies DriverTransitionResult,
      };
    }

    const { action } = params;
    if (locked.document && (action.type === 'APPROVE' || action.type === 'REJECT')) {
      await recordLegacyReview(tx, locked.document, action.type, {
        reviewedById: params.reviewerId ?? null,
        reason: params.reason,
        now: new Date(),
      });
    }

    const written = await writeTarget(tx, params, planned, locked.profile, locked.document);
    const applied = {
      outcome: planned.outcome,
      reconciliationRequired: planned.reconciliationRequired,
      note: planned.note,
      ...written,
    } satisfies DriverTransitionResult;
    await params.onApplied?.(tx, { before: state, result: applied });
    return { plan: planned, before: state, result: applied };
  });

  logTransition(params, plan, before);
  if (result.outcome === 'APPLIED') await afterCommit(params, plan, result);
  return result;
};

/**
 * Runs inside the caller's transaction (which already holds the user-row lock): brings a Driver
 * back from SUSPENDED or DEACTIVATED through the admin status route, with the same restore rules as
 * an unblock. Restores KYC and document if a KYC suspension changed them, and returns the account
 * status to write. The caller writes `User.status` itself.
 */
export const restoreDriverStanding = async (
  tx: TransactionClient,
  user: { id: string; status: UserStatus; previousStatus: UserStatus | null },
): Promise<{ userStatus: UserStatus; reconciliationRequired: boolean; note: string | null }> => {
  const profile = await tx.driverProfile.findUnique({
    where: { userId: user.id },
    include: { document: true },
  });
  // A Driver without a profile has no KYC to restore: the account standing alone applies.
  if (!profile) {
    return {
      userStatus: user.previousStatus ?? 'PENDING_VERIFICATION',
      reconciliationRequired: false,
      note: null,
    };
  }

  const { document, ...driverProfile } = profile;
  const state = toState(user, driverProfile, document);
  const plan = planDriverReactivation(state);
  const { target } = plan;

  await tx.driverProfile.update({
    where: { id: profile.id },
    data: {
      kycStatus: target.kycStatus,
      previousKycStatus: target.previousKycStatus,
      ...(target.takeOffline ? { isAvailable: false, resumeOnlineAfterRide: false } : {}),
    },
  });
  if (document && target.documentStatus !== null) {
    await tx.driverDocument.update({
      where: { id: document.id },
      data: {
        verificationStatus: target.documentStatus,
        previousVerificationStatus: target.previousDocumentStatus,
        ...(target.documentStatus === 'REJECTED' ? {} : { rejectionReason: null }),
      },
    });
  }

  return {
    userStatus: target.userStatus,
    reconciliationRequired: plan.reconciliationRequired,
    note: plan.note,
  };
};
