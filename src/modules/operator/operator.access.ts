import type { TransactionClient } from '../../config/db';
import prisma from '../../config/db';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import { findActiveMembership } from './operator-membership';

type Db = typeof prisma | TransactionClient;

export interface OperatorActor {
  id: string;
  role: string;
  /** The Operator the request is scoped to (layer 3). */
  operatorId?: string;
}

export interface OperatorAccessOptions {
  requireApproved?: boolean;
  db?: Db;
}

const notFound = (): NotFoundError => new NotFoundError('Operator');

const findOwnOperatorId = async (
  actor: OperatorActor,
  options: OperatorAccessOptions = {},
): Promise<string | null> => {
  const db = options.db ?? prisma;
  const approved = options.requireApproved ? { status: 'APPROVED' as const } : {};

  if (actor.role === 'TVDE_OPERATOR') {
    const operator = await db.tvdeOperator.findFirst({
      where: { userId: actor.id, ...approved, user: { role: 'TVDE_OPERATOR', isDeleted: false } },
      select: { id: true },
    });
    return operator?.id ?? null;
  }

  if (actor.role === 'FLEET_MANAGER') {
    const membership = await findActiveMembership(actor.id, {
      operatorId: actor.operatorId,
      operatorStatus: options.requireApproved ? 'APPROVED' : undefined,
      db,
    });
    return membership?.tvdeOperatorId ?? null;
  }

  return null;
};

const assertCanAccessOperator = async (
  actor: OperatorActor,
  operatorId: string,
  options: OperatorAccessOptions = {},
): Promise<void> => {
  const db = options.db ?? prisma;

  if (isAdminRole(actor.role)) {
    const exists = await db.tvdeOperator.findUnique({
      where: { id: operatorId },
      select: { id: true },
    });
    if (!exists) throw notFound();
    return;
  }

  if (actor.role !== 'TVDE_OPERATOR' && actor.role !== 'FLEET_MANAGER') {
    throw new ForbiddenError('You do not have access to Operator resources.');
  }

  // The membership that matters is the one of the Operator being accessed.
  const own = await findOwnOperatorId({ ...actor, operatorId }, options);
  if (own !== operatorId) throw notFound();
};

const resolveOperatorScope = async (
  actor: OperatorActor,
  requestedOperatorId?: string | null,
  options: OperatorAccessOptions = {},
): Promise<string> => {
  if (requestedOperatorId) {
    await assertCanAccessOperator(actor, requestedOperatorId, options);
    return requestedOperatorId;
  }

  if (isAdminRole(actor.role)) {
    throw new BadRequestError('operatorId is required for administrators');
  }
  if (actor.role !== 'TVDE_OPERATOR' && actor.role !== 'FLEET_MANAGER') {
    throw new ForbiddenError('You do not have access to Operator resources.');
  }

  const own = await findOwnOperatorId(actor, options);
  if (!own) throw notFound();
  return own;
};

export const OperatorAccess = {
  findOwnOperatorId,
  assertCanAccessOperator,
  resolveOperatorScope,
};
