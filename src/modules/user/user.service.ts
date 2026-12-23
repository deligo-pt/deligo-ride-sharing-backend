import type { UserStatus } from '@prisma/client';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import prisma from '../../config/db';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../utils/errors';
import { ONBOARDING_ROLES } from '../../utils/accountStatus';
import { buildPaginationMeta } from '../../types/api.types';
import { AuthService } from '../auth/auth.service';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import type { ListUsersQuery, UpdateUserStatusInput } from './user.validation';
import { activeAssignmentArgs, flattenCurrentVehicle } from '../vehicle/vehicle.util';
import { isAdminRole } from '../../utils/roles';
import { restoreDriverStanding } from '../kyc/kyc.transition';
import { AdminAuditService } from '../admin/admin-audit.service';
import { USER_ACCOUNT_RESOURCE } from '../admin/admin-audit.projection';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import { UserStatusPermissions } from './user.permissions';
import { EligibilityService } from '../driver/eligibility.service';
import { ProfileReference } from '../profile/profile.reference';

const saveFid = async (
  userId: string,
  sessionId: string | undefined,
  fid: string,
): Promise<{ message: string }> => {
  await prisma.$transaction(async (tx) => {
    // The lock that revocation takes, so a request already in flight cannot put a FID back on an
    // account whose session was just revoked.
    await AuthService.lockUserSessions(tx, userId);
    const session = await tx.session.findFirst({
      where: { id: sessionId ?? '', userId },
      select: { isRevoked: true },
    });
    // Rotated sessions are refused too: revoking one session or logging out marks only the newest.
    if (!session || session.isRevoked) {
      throw new UnauthorizedError('Session has been revoked. Please sign in again.');
    }

    await tx.user.updateMany({ where: { fid, id: { not: userId } }, data: { fid: null } });
    await tx.user.update({ where: { id: userId }, data: { fid } });
  });

  return { message: 'FID saved successfully.' };
};

const listUsers = async (query: ListUsersQuery) => {
  const { role, status, page, limit } = query;
  const skip = (page - 1) * limit;

  const where = {
    ...(role && { role }),
    ...(status && { status }),
  };

  const [users, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      skip,
      take: limit,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        email: true,
        phone: true,
        firstName: true,
        lastName: true,
        role: true,
        status: true,
        driverProfile:
          role === 'DRIVER'
            ? {
                select: {
                  id: true,
                  licenseNumber: true,
                  kycStatus: true,
                  isAvailable: true,
                  averageRating: true,
                  totalRides: true,
                  vehicleAssignments: {
                    ...activeAssignmentArgs,
                    select: {
                      vehicle: {
                        select: {
                          brand: true,
                          model: true,
                          licensePlate: true,
                          vehicleType: true,
                          vehicleClass: true,
                          approvalStatus: true,
                        },
                      },
                    },
                  },
                },
              }
            : false,
        customerProfile:
          role === 'CUSTOMER'
            ? {
                select: {
                  id: true,
                  totalRides: true,
                  averageRating: true,
                  homeAddress: true,
                },
              }
            : false,
      },
    }),
    prisma.user.count({ where }),
  ]);

  const referenceCodes = await ProfileReference.findReferenceCodes(users);

  return {
    users: users.map(({ driverProfile, ...user }) => ({
      ...user,
      referenceCode: referenceCodes.get(user.id) ?? null,
      driverProfile: driverProfile ? flattenCurrentVehicle(driverProfile) : driverProfile,
    })),
    meta: buildPaginationMeta(total, page, limit),
  };
};

/** Serialises every change that could leave the system without an active SUPER_ADMIN. */
const SUPER_ADMIN_LOCK = 'deligo:super-admin-status';

const updateUserStatus = async (
  actor: AdminActionContext,
  userId: string,
  payload: UpdateUserStatusInput,
) => {
  if (actor.userId === userId) {
    throw new ForbiddenError('You cannot change your own account status.');
  }

  let operatorProfileId: string | null = null;

  const updated = await prisma.$transaction(async (tx) => {
    // Ordered locks (the shared super-admin lock, then the target's row) so concurrent changes
    // queue up instead of each seeing the other's old state.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${SUPER_ADMIN_LOCK}))`;
    await AuthService.lockUserSessions(tx, userId);

    const user = await tx.user.findUnique({
      where: { id: userId },
      include: {
        tvdeOperatorProfile: {
          select: { id: true, status: true, previousStatus: true, suspensionReason: true },
        },
      },
    });
    if (!user) {
      throw new NotFoundError('User');
    }
    operatorProfileId = user.tvdeOperatorProfile?.id ?? null;

    // Who is acting is read from the database, not from the token.
    const actorUser = await tx.user.findUnique({
      where: { id: actor.userId },
      select: { role: true, status: true, isDeleted: true },
    });
    if (!actorUser || actorUser.isDeleted || actorUser.status !== 'ACTIVE') {
      throw new ForbiddenError('Your account may not perform this action.');
    }

    if (isAdminRole(user.role) && actorUser.role !== 'SUPER_ADMIN') {
      throw new ForbiddenError(
        "Only a SUPER_ADMIN can change another administrator's account status.",
      );
    }

    if (user.status === payload.status) {
      throw new BadRequestError(`User is already ${payload.status}.`);
    }

    if (user.role === 'SUPER_ADMIN' && payload.status !== 'ACTIVE') {
      const otherActive = await tx.user.count({
        where: { role: 'SUPER_ADMIN', status: 'ACTIVE', isDeleted: false, id: { not: userId } },
      });
      if (otherActive === 0) {
        throw new ForbiddenError(
          'This is the last active SUPER_ADMIN. Appoint another SUPER_ADMIN before suspending or deactivating this one.',
        );
      }
    }

    const leaving = payload.status !== 'ACTIVE';
    const wasBarred = user.status === 'SUSPENDED' || user.status === 'DEACTIVATED';
    let nextStatus: UserStatus = payload.status;

    if (payload.status === 'ACTIVE') {
      // This action lifts a suspension or deactivation. Approving a new account is a review
      // decision (KYC / invitation), never a side effect of a status edit.
      if (!wasBarred) {
        throw new BadRequestError(
          'Only a suspended or deactivated account can be reactivated here. Accounts waiting for verification are approved through KYC review.',
        );
      }
      if (user.role === 'DRIVER') {
        // A Driver is restored from the standing recorded when it was suspended, and only to
        // ACTIVE if KYC and the document are both APPROVED. Anything else goes back to review.
        const restored = await restoreDriverStanding(tx, user);
        nextStatus = restored.userStatus;
      } else {
        // An onboarding account goes back to where it was, not past its review.
        nextStatus = ONBOARDING_ROLES.has(user.role)
          ? (user.previousStatus ?? 'PENDING_VERIFICATION')
          : 'ACTIVE';
      }
    }

    const result = await tx.user.update({
      where: { id: userId },
      data: {
        status: nextStatus,
        // Remember the standing to restore; forget it once restored.
        previousStatus: leaving ? (wasBarred ? user.previousStatus : user.status) : null,
        // Authentication spec 3.2: every transition records who, why and when. `statusChangedAt` and
        // `version` are stamped by the database trigger `users_status_change_stamp`.
        statusReason: leaving ? (payload.reason ?? null) : null,
        statusChangedByUserId: actor.userId,
      },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
      },
    });

    await AdminAuditService.record(tx, {
      ...adminAuditContext(actor),
      module: 'user',
      eventType: 'user.account.status_changed',
      action: 'STATUS_CHANGE',
      resourceType: USER_ACCOUNT_RESOURCE,
      resourceId: userId,
      targetUserId: userId,
      permissionCode: UserStatusPermissions.codeFor(user.role, payload.status),
      reason: payload.reason,
      changedFields: ['status'],
      before: { role: user.role, status: user.status },
      after: { role: user.role, status: nextStatus },
    });

    if (leaving && user.role === 'DRIVER') {
      // The driver stops receiving rides. A ride already in progress is deliberately left alone:
      // it ends normally, and only future eligibility is lost.
      await tx.driverProfile.updateMany({
        where: { userId },
        data: { isAvailable: false, resumeOnlineAfterRide: false },
      });
    }

    // Mirror a TVDE_OPERATOR account status onto its Operator profile, so suspending or
    // deactivating an operator through this admin route also stops its fleet from being
    // dispatch-eligible (the KYC block/unblock path already does this). Reactivation restores the
    // Operator's previous standing.
    if (user.role === 'TVDE_OPERATOR' && user.tvdeOperatorProfile) {
      if (leaving) {
        const operatorStatus = payload.status === 'DEACTIVATED' ? 'DEACTIVATED' : 'SUSPENDED';
        await tx.tvdeOperator.update({
          where: { id: user.tvdeOperatorProfile.id },
          data: {
            previousStatus: user.tvdeOperatorProfile.status,
            status: operatorStatus,
            suspensionReason: payload.reason ?? user.tvdeOperatorProfile.suspensionReason,
            reviewedAt: new Date(),
          },
        });
      } else {
        await tx.tvdeOperator.update({
          where: { id: user.tvdeOperatorProfile.id },
          data: {
            status: user.tvdeOperatorProfile.previousStatus ?? 'DRAFT',
            previousStatus: null,
            suspensionReason: null,
            reviewedAt: new Date(),
          },
        });
      }
    }

    return result;
  });

  let noticeFid: string | null | undefined;

  if (payload.status !== 'ACTIVE') {
    // Revocation clears the FID, so keep it for the notice below.
    noticeFid = (await prisma.user.findUnique({ where: { id: userId }, select: { fid: true } }))
      ?.fid;
    await AuthService.revokeAllUserSessions(userId, {
      keepRideCancel: payload.status === 'SUSPENDED',
    });
    // Admin spec 3.8: a departing administrator's pending approval requests are withdrawn.
    if (updated.role === 'ADMIN' || updated.role === 'SUPER_ADMIN') {
      await MakerCheckerService.cancelForMaker(userId);
    }
  }

  if (updated.role === 'DRIVER') {
    void EligibilityService.observeDriverByUserId(userId, 'USER_STATUS_CHANGE');
  } else if (updated.role === 'TVDE_OPERATOR' && operatorProfileId) {
    // An Operator status change affects the eligibility of every Driver it is associated with.
    void EligibilityService.observeDriversForOperator(operatorProfileId, 'OPERATOR_CHANGE');
  }

  const reason = payload.reason ? ` Reason: ${payload.reason}` : '';
  const notice = {
    ACTIVE: {
      title: 'Account reactivated',
      message: 'Your account has been reactivated. Welcome back!',
    },
    SUSPENDED: { title: 'Account suspended', message: `Your account has been suspended.${reason}` },
    DEACTIVATED: {
      title: 'Account deactivated',
      message: `Your account has been deactivated.${reason}`,
    },
  }[payload.status];

  void NotificationService.dispatch({
    userId,
    type: 'SECURITY',
    ...notice,
    fid: noticeFid,
    data: { status: payload.status },
  }).catch(logNotificationFailure('user-status'));

  return updated;
};

export const UserService = {
  listUsers,
  updateUserStatus,
  saveFid,
};
