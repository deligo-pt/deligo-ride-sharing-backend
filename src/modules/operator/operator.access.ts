import type { TransactionClient } from '../../config/db';
import prisma from '../../config/db';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';

/**
 * Who may act for which Operator. This is the one place that answers it, so every service that
 * takes or implies an Operator id asks here instead of trusting the client or the route.
 *
 *  - TVDE_OPERATOR   only the Operator whose `userId` is the actor.
 *  - FLEET_MANAGER   only an Operator they hold an ACTIVE membership of (a PENDING, SUSPENDED or
 *                    REMOVED membership gives nothing, and takes effect on the very next call).
 *  - ADMIN, SUPER_ADMIN   any Operator: they run the platform, not a fleet.
 *  - everyone else   nothing.
 *
 * The role is re-checked against the database in the same query that proves ownership, so a token
 * that still carries an old role cannot be used to reach an Operator.
 *
 * An Operator that exists but is not the actor's answers exactly like one that does not exist, so
 * Operator ids cannot be probed.
 */
type Db = typeof prisma | TransactionClient;

export interface OperatorActor {
  id: string;
  role: string;
}

export interface OperatorAccessOptions {
  /** Also require the Operator to be APPROVED (for anything that acts on the platform's behalf). */
  requireApproved?: boolean;
  db?: Db;
}

const notFound = (): NotFoundError => new NotFoundError('Operator');

/** The Operator the actor belongs to or owns, or null when they have none (or are an admin). */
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
    const membership = await db.operatorMember.findFirst({
      where: {
        userId: actor.id,
        status: 'ACTIVE',
        user: { role: 'FLEET_MANAGER', isDeleted: false },
        tvdeOperator: approved,
      },
      select: { tvdeOperatorId: true },
    });
    return membership?.tvdeOperatorId ?? null;
  }

  return null;
};

/** Throws unless the actor may act for `operatorId`. */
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

  const own = await findOwnOperatorId(actor, options);
  if (own !== operatorId) throw notFound();
};

/**
 * The Operator a request is about. A client may name one (`requestedOperatorId`), and it is
 * honoured only if the actor may act for it; without one, an Operator or Fleet Manager acts for
 * their own, and an administrator must say which.
 */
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
