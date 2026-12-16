import type { OperatorStatus, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { BadRequestError } from '../../utils/errors';

/**
 * A Fleet Manager may hold active memberships of several Operators at once (ADR-014). Every place
 * that needs "the Fleet Manager's Operator" asks here, so none of them can pick one arbitrarily.
 */

const select = {
  id: true,
  tvdeOperatorId: true,
  permissions: true,
  tvdeOperator: {
    select: {
      id: true,
      userId: true,
      status: true,
      imtLicenceNumber: true,
      licenceExpiresAt: true,
    },
  },
} satisfies Prisma.OperatorMemberSelect;

export type ActiveMembership = Prisma.OperatorMemberGetPayload<{ select: typeof select }>;

export interface MembershipQuery {
  /** The Operator the request named. Required once there is more than one membership. */
  operatorId?: string | null;
  operatorStatus?: OperatorStatus;
  db?: TransactionClient;
}

/**
 * The ACTIVE membership the user is acting through, or null. Throws
 * `RBAC_OPERATOR_SCOPE_REQUIRED` when several qualify and no Operator was named.
 */
export const findActiveMembership = async (
  userId: string,
  { operatorId, operatorStatus, db = prisma }: MembershipQuery = {},
): Promise<ActiveMembership | null> => {
  const memberships = await db.operatorMember.findMany({
    where: {
      userId,
      status: 'ACTIVE',
      user: { role: 'FLEET_MANAGER', isDeleted: false },
      ...(operatorId ? { tvdeOperatorId: operatorId } : {}),
      ...(operatorStatus ? { tvdeOperator: { status: operatorStatus } } : {}),
    },
    select,
    take: 2,
  });
  if (memberships.length > 1) {
    throw new BadRequestError(
      'Say which Operator you are acting for with the X-Operator-Id header.',
      undefined,
      'RBAC_OPERATOR_SCOPE_REQUIRED',
    );
  }
  return memberships[0] ?? null;
};
