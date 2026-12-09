import type { FleetManagerPermission } from '@prisma/client';
import {
  AssociationAccess,
  type AssociationActor,
  type OperatorContext,
} from '../association/association.access';
import { ForbiddenError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';

export type AssignmentActor = AssociationActor;
export type AssignmentOperatorContext = OperatorContext;

const getOperatorContext = async (actor: AssignmentActor): Promise<AssignmentOperatorContext> =>
  AssociationAccess.getOperatorContext(actor);

const hasPermission = (
  context: AssignmentOperatorContext,
  permission: FleetManagerPermission,
): boolean => AssociationAccess.hasPermission(context, permission);

/**
 * Part 8 authorization. The Operator is resolved from the authenticated owner/membership; the
 * client never supplies operatorId. A Fleet Manager needs an ACTIVE Operator membership and the
 * specific assignment permission.
 */
const requirePermission = (
  context: AssignmentOperatorContext,
  permission: FleetManagerPermission,
): void => {
  if (!hasPermission(context, permission)) {
    throw new ForbiddenError(
      `Your Operator has not granted you the ${permission} permission for Driver-Vehicle assignments.`,
    );
  }
};

const requireApprovedOperator = (context: AssignmentOperatorContext): void => {
  if (context.operatorStatus !== 'APPROVED') {
    throw new ForbiddenError('Assignments can only be managed by an Approved TVDE Operator.');
  }
};

const assertAdmin = (actor: AssignmentActor): void => {
  if (!isAdminRole(actor.role)) {
    throw new ForbiddenError('Administrator access is required.');
  }
};

export const AssignmentAccess = {
  getOperatorContext,
  hasPermission,
  requirePermission,
  requireApprovedOperator,
  assertAdmin,
};
