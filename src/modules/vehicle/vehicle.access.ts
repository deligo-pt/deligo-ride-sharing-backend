import type { FleetManagerPermission, OperatorStatus } from '@prisma/client';
import prisma from '../../config/db';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import { findActiveMembership } from '../operator/operator-membership';
import type { AdminActionContext } from '../admin/admin-actor';

export interface VehicleActor {
  id: string;
  role: string;
  /** The Operator the request is scoped to (layer 3). */
  operatorId?: string;
  /** Set on administrator routes, so the audit entry carries the session and step-up. */
  admin?: AdminActionContext;
}

export interface OperatorVehicleContext {
  operatorId: string;
  operatorUserId: string;
  operatorStatus: OperatorStatus;
  permissions: FleetManagerPermission[] | 'ALL';
}

const operatorSelect = {
  id: true,
  userId: true,
  status: true,
} as const;

/**
 * Who may manage which Operator's vehicles.
 *
 *  - TVDE_OPERATOR: only the Operator whose `userId` is the actor.
 *  - FLEET_MANAGER: only an ACTIVE membership of that Operator, with the granted permission.
 *  - ADMIN/SUPER_ADMIN: separate admin routes; they do not use Fleet Manager permissions.
 *
 * The role is re-checked in the same query that proves ownership/membership, so an old token
 * cannot be used after a role or membership change.
 */
const getOperatorContext = async (
  actor: VehicleActor,
  options: { requireApproved?: boolean } = {},
): Promise<OperatorVehicleContext> => {
  const requireApproved = options.requireApproved ?? true;

  if (actor.role === 'TVDE_OPERATOR') {
    const operator = await prisma.tvdeOperator.findFirst({
      where: {
        userId: actor.id,
        user: { role: 'TVDE_OPERATOR', isDeleted: false },
      },
      select: operatorSelect,
    });

    if (!operator) {
      throw new NotFoundError('Operator profile', {
        message: 'No Operator profile is linked to this account.',
      });
    }

    if (requireApproved && operator.status !== 'APPROVED') {
      throw new ForbiddenError('Vehicles can only be managed by an approved Operator.');
    }

    return {
      operatorId: operator.id,
      operatorUserId: operator.userId,
      operatorStatus: operator.status,
      permissions: 'ALL',
    };
  }

  if (actor.role === 'FLEET_MANAGER') {
    const membership = await findActiveMembership(actor.id, { operatorId: actor.operatorId });

    if (!membership) {
      throw new ForbiddenError(
        'Your Fleet Manager membership must be active under an Operator to manage vehicles.',
      );
    }

    if (requireApproved && membership.tvdeOperator.status !== 'APPROVED') {
      throw new ForbiddenError('Vehicles can only be managed by an approved Operator.');
    }

    return {
      operatorId: membership.tvdeOperator.id,
      operatorUserId: membership.tvdeOperator.userId,
      operatorStatus: membership.tvdeOperator.status,
      permissions: membership.permissions,
    };
  }

  throw new ForbiddenError('You do not have access to Operator vehicle resources.');
};

const hasPermission = (
  context: OperatorVehicleContext,
  permission: FleetManagerPermission,
): boolean => context.permissions === 'ALL' || context.permissions.includes(permission);

const requirePermission = (
  context: OperatorVehicleContext,
  permission: FleetManagerPermission,
): void => {
  if (!hasPermission(context, permission)) {
    throw new ForbiddenError(
      `Your Operator has not granted you the ${permission} permission for vehicle management.`,
    );
  }
};

const assertAdmin = (actor: VehicleActor): void => {
  if (!isAdminRole(actor.role)) {
    throw new ForbiddenError('Administrator access is required.');
  }
};

export const VehicleAccess = {
  getOperatorContext,
  hasPermission,
  requirePermission,
  assertAdmin,
};
