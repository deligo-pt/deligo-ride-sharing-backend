import prisma from '../../config/db';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import {
  AssociationAccess,
  type AssociationActor,
  type OperatorContext,
} from '../association/association.access';

export type EligibilityActor = AssociationActor;
export type EligibilityOperatorContext = OperatorContext;

const LIVE_ASSOCIATION_STATUSES = ['ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED'] as const;

const getOperatorContext = async (actor: EligibilityActor): Promise<EligibilityOperatorContext> => {
  const context = await AssociationAccess.getOperatorContext(actor);
  requireView(context);
  return context;
};

const hasPermission = (
  context: EligibilityOperatorContext,
  permission: 'DRIVER_VIEW',
): boolean => AssociationAccess.hasPermission(context, permission);

const requireView = (context: EligibilityOperatorContext): void => {
  if (!hasPermission(context, 'DRIVER_VIEW')) {
    throw new ForbiddenError(
      'Your Operator has not granted you the DRIVER_VIEW permission for Driver eligibility.',
    );
  }
};

const assertAdmin = (actor: EligibilityActor): void => {
  if (!isAdminRole(actor.role)) {
    throw new ForbiddenError('Administrator access is required.');
  }
};

/**
 * An Operator may see only a Driver that is still part of its fleet. A terminated association or
 * another Operator's Driver answers 404, not 403, to prevent ID probing.
 */
const assertDriverInOperatorScope = async (
  driverProfileId: string,
  operatorId: string,
): Promise<void> => {
  const association = await prisma.driverOperatorAssociation.findFirst({
    where: {
      driverProfileId,
      tvdeOperatorId: operatorId,
      status: { in: [...LIVE_ASSOCIATION_STATUSES] },
    },
    select: { id: true },
  });
  if (!association) {
    throw new NotFoundError('Driver eligibility', {
      message: 'The Driver is not part of this Operator.',
    });
  }
};

export const EligibilityAccess = {
  getOperatorContext,
  hasPermission,
  requireView,
  assertAdmin,
  assertDriverInOperatorScope,
};
