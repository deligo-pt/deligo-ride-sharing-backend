import type { FleetManagerPermission, OperatorStatus } from '@prisma/client';
import prisma from '../../config/db';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';

export interface AssociationActor {
  id: string;
  role: string;
}

/**
 * Who is acting for which Operator, and what they may do.
 *
 *  - TVDE_OPERATOR: the Operator whose `userId` is the actor. Holds every permission.
 *  - FLEET_MANAGER: only an Operator they hold an ACTIVE membership of, with the permissions the
 *    owner granted. A PENDING, SUSPENDED or REMOVED membership gives nothing.
 *
 * The role is re-checked against the database in the same query that proves the relationship, so a
 * token that still carries an old role cannot be used to reach an Operator.
 */
export interface OperatorContext {
  operatorId: string;
  operatorUserId: string;
  operatorStatus: OperatorStatus;
  imtLicenceNumber: string | null;
  licenceExpiresAt: Date | null;
  permissions: FleetManagerPermission[] | 'ALL';
}

const operatorSelect = {
  id: true,
  userId: true,
  status: true,
  imtLicenceNumber: true,
  licenceExpiresAt: true,
} as const;

const getOperatorContext = async (actor: AssociationActor): Promise<OperatorContext> => {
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

    return {
      operatorId: operator.id,
      operatorUserId: operator.userId,
      operatorStatus: operator.status,
      imtLicenceNumber: operator.imtLicenceNumber,
      licenceExpiresAt: operator.licenceExpiresAt,
      permissions: 'ALL',
    };
  }

  if (actor.role === 'FLEET_MANAGER') {
    const membership = await prisma.operatorMember.findFirst({
      where: {
        userId: actor.id,
        status: 'ACTIVE',
        user: { role: 'FLEET_MANAGER', isDeleted: false },
      },
      select: {
        permissions: true,
        tvdeOperator: { select: operatorSelect },
      },
    });

    if (!membership) {
      throw new ForbiddenError(
        'Your Fleet Manager membership must be active under an Operator to manage associations.',
      );
    }

    return {
      operatorId: membership.tvdeOperator.id,
      operatorUserId: membership.tvdeOperator.userId,
      operatorStatus: membership.tvdeOperator.status,
      imtLicenceNumber: membership.tvdeOperator.imtLicenceNumber,
      licenceExpiresAt: membership.tvdeOperator.licenceExpiresAt,
      permissions: membership.permissions,
    };
  }

  throw new ForbiddenError('You do not have access to Operator resources.');
};

const hasPermission = (
  context: OperatorContext,
  permission: FleetManagerPermission,
): boolean =>
  context.permissions === 'ALL' || context.permissions.includes(permission);

const requirePermission = (
  context: OperatorContext,
  permission: FleetManagerPermission,
): void => {
  if (!hasPermission(context, permission)) {
    throw new ForbiddenError(
      `Your Operator has not granted you the ${permission} permission for Driver associations.`,
    );
  }
};

const requireAnyPermission = (
  context: OperatorContext,
  permissions: FleetManagerPermission[],
): void => {
  if (!permissions.some((permission) => hasPermission(context, permission))) {
    throw new ForbiddenError(
      `Your Operator has not granted you any of the required permissions: ${permissions.join(', ')}.`,
    );
  }
};

/** Admin oversight routes. Admins may view and force-suspend/terminate, never approve. */
const assertAdmin = (actor: AssociationActor): void => {
  if (!isAdminRole(actor.role)) {
    throw new ForbiddenError('Administrator access is required.');
  }
};

export const AssociationAccess = {
  getOperatorContext,
  hasPermission,
  requirePermission,
  requireAnyPermission,
  assertAdmin,
};
