import type { FleetManagerPermission, Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import { RideErrors } from './ride.errors';
import { findActiveMembership } from '../operator/operator-membership';

/**
 * Part 13 §14 — resource-level authorization.
 *
 * A Customer only ever sees their own rides. A Driver only sees rides assigned to them (offers are
 * a Dispatch concern). An Operator or Fleet Manager sees rides belonging to their Operator, and a
 * Fleet Manager additionally needs the DRIVER_VIEW permission granted by the Operator owner.
 */

export interface RideActor {
  id: string;
  role: string;
  /** The Operator the request is scoped to (layer 3). */
  operatorId?: string;
}

export interface RideOperatorContext {
  operatorId: string;
  permissions: FleetManagerPermission[] | 'ALL';
}

export const assertAdmin = (actor: RideActor): void => {
  if (!isAdminRole(actor.role)) throw new ForbiddenError('Administrator access is required.');
};

const operatorSelect = {
  id: true,
  status: true,
  user: { select: { role: true, isDeleted: true } },
} as const;

/** Resolves the Operator a TVDE_OPERATOR / FLEET_MANAGER acts for, with its permissions. */
export const resolveRideOperator = async (actor: RideActor): Promise<RideOperatorContext> => {
  if (actor.role === 'TVDE_OPERATOR') {
    const operator = await prisma.tvdeOperator.findFirst({
      where: { userId: actor.id, user: { isDeleted: false } },
      select: operatorSelect,
    });
    if (!operator) {
      throw new NotFoundError('Operator profile', {
        message: 'No Operator profile is linked to this account.',
      });
    }
    if (operator.status !== 'APPROVED') {
      throw new ForbiddenError('Your Operator account must be approved to view rides.');
    }
    return { operatorId: operator.id, permissions: 'ALL' };
  }

  if (actor.role === 'FLEET_MANAGER') {
    const membership = await findActiveMembership(actor.id, { operatorId: actor.operatorId });
    if (!membership) {
      throw new ForbiddenError(
        'Your Fleet Manager membership must be active under an Operator to view rides.',
      );
    }
    if (membership.tvdeOperator.status !== 'APPROVED') {
      throw new ForbiddenError('Your Operator account must be approved to view rides.');
    }
    if (!membership.permissions.includes('DRIVER_VIEW')) {
      throw new ForbiddenError(
        'Your Operator has not granted you the DRIVER_VIEW permission required to view rides.',
      );
    }
    return { operatorId: membership.tvdeOperator.id, permissions: membership.permissions };
  }

  throw new ForbiddenError('You do not have access to Operator ride records.');
};

/** The Prisma scope for Operator ride reads. Legitimately historical rides stay visible. */
export const operatorRideScope = (operatorId: string): Prisma.RideWhereInput => ({
  isDeleted: false,
  OR: [
    { operatorId },
    {
      operatorId: null,
      driverProfile: {
        operatorAssociations: {
          some: { tvdeOperatorId: operatorId },
        },
      },
    },
  ],
});

/**
 * Socket.IO `join_ride` authorization. The room broadcasts private ride data, so the same
 * resource-level rules as the REST API apply: participant, Admin, or the ride's own Operator
 * (Fleet Managers additionally need DRIVER_VIEW).
 */
export const canAccessRideRoom = async (
  actor: RideActor,
  rideId: string,
): Promise<boolean> => {
  if (isAdminRole(actor.role)) return true;

  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: {
      id: true,
      operatorId: true,
      driverProfileId: true,
      customerProfile: { select: { userId: true } },
      driverProfile: { select: { userId: true } },
    },
  });
  if (!ride) return false;

  if (ride.customerProfile.userId === actor.id) return true;
  if (ride.driverProfile?.userId === actor.id) return true;

  if (actor.role !== 'TVDE_OPERATOR' && actor.role !== 'FLEET_MANAGER') return false;

  // A socket names no Operator, so the ride's own Operators decide (Authentication spec 6.4).
  let operatorIds: string[] = [];
  if (ride.operatorId) {
    operatorIds = [ride.operatorId];
  } else if (ride.driverProfileId) {
    const associations = await prisma.driverOperatorAssociation.findMany({
      where: { driverProfileId: ride.driverProfileId },
      select: { tvdeOperatorId: true },
      distinct: ['tvdeOperatorId'],
    });
    operatorIds = associations.map((association) => association.tvdeOperatorId);
  }

  for (const operatorId of operatorIds) {
    try {
      const context = await resolveRideOperator({ ...actor, operatorId });
      if (context.operatorId === operatorId) return true;
    } catch {
      // Not a member of this one.
    }
  }
  return false;
};

/** Throws RIDE_ACCESS_DENIED when the Ride does not belong to the Operator. */
export const assertOperatorCanViewRide = async (
  operatorId: string,
  rideId: string,
): Promise<void> => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: { id: true, operatorId: true, driverProfileId: true },
  });
  if (!ride) throw RideErrors.notFound(rideId);

  if (ride.operatorId === operatorId) return;

  if (ride.operatorId === null && ride.driverProfileId) {
    const association = await prisma.driverOperatorAssociation.findFirst({
      where: { driverProfileId: ride.driverProfileId, tvdeOperatorId: operatorId },
      select: { id: true },
    });
    if (association) return;
  }

  throw RideErrors.accessDenied('This ride does not belong to your Operator.');
};
