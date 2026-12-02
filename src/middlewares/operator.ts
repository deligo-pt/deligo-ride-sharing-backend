import { Request, Response, NextFunction } from 'express';
import prisma from '../config/db';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';

/** The signed-in TVDE_OPERATOR must own an APPROVED Operator. */
export async function requireApprovedOperator(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    if (req.user.role !== 'TVDE_OPERATOR') {
      throw new ForbiddenError('Access denied. Required role: TVDE_OPERATOR');
    }

    const operator = await prisma.tvdeOperator.findUnique({
      where: { userId: req.user.id },
      select: { status: true },
    });

    if (!operator || operator.status !== 'APPROVED') {
      throw new ForbiddenError('Your Operator account must be approved to perform this action');
    }

    next();
  } catch (err) {
    next(err);
  }
}

/**
 * The signed-in FLEET_MANAGER must hold an ACTIVE membership of an APPROVED Operator.
 * The Operator id is exposed on `req.operatorId` for operator-scoped queries.
 */
export async function requireActiveFleetMember(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    if (req.user.role !== 'FLEET_MANAGER') {
      throw new ForbiddenError('Access denied. Required role: FLEET_MANAGER');
    }

    const membership = await prisma.operatorMember.findFirst({
      where: { userId: req.user.id, status: 'ACTIVE' },
      select: { tvdeOperatorId: true, tvdeOperator: { select: { status: true } } },
    });

    if (!membership || membership.tvdeOperator.status !== 'APPROVED') {
      throw new ForbiddenError(
        'Your Fleet Manager membership must be active under an approved Operator',
      );
    }

    req.operatorId = membership.tvdeOperatorId;
    next();
  } catch (err) {
    next(err);
  }
}
