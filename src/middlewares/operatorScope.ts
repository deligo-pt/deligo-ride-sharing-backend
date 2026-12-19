import type { NextFunction, Request, Response } from 'express';
import type { FleetManagerPermission } from '@prisma/client';
import prisma from '../config/db';
import { AccessDeniedError, BadRequestError, UnauthorizedError } from '../utils/errors';
import { isAdminRole } from '../utils/roles';

export const OPERATOR_HEADER = 'x-operator-id';

export interface OperatorScopeOptions {
  param?: string;
  resource?: (req: Request) => Promise<string | null>;
  operatorStatus?: 'APPROVED' | 'ANY';
  permission?: FleetManagerPermission | FleetManagerPermission[];
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

async function requestedOperatorId(
  req: Request,
  options: OperatorScopeOptions,
): Promise<string | undefined> {
  const body = req.body as { operatorId?: unknown } | undefined;
  const named = [
    text(req.params[options.param ?? 'operatorId']),
    options.resource ? text(await options.resource(req)) : undefined,
    text(req.headers[OPERATOR_HEADER]),
    text(req.query?.operatorId),
    text(body?.operatorId),
  ].filter((value): value is string => value !== undefined);

  if (new Set(named).size > 1) {
    throw new BadRequestError(
      'The request names more than one Operator.',
      undefined,
      'RBAC_OPERATOR_SCOPE_CONFLICT',
    );
  }
  return named[0];
}

const operatorInactive = () =>
  new AccessDeniedError('RBAC_OPERATOR_INACTIVE', 'This Operator account is not active.');

export async function resolveOperatorContext(
  req: Request,
  options: OperatorScopeOptions = {},
): Promise<void> {
  if (!req.user) throw new UnauthorizedError('Authentication required');
  const { id: userId, role } = req.user;

  if (isAdminRole(role)) return;

  const approvedOnly = (options.operatorStatus ?? 'APPROVED') === 'APPROVED';
  const requested = await requestedOperatorId(req, options);
  const required = ([] as FleetManagerPermission[]).concat(options.permission ?? []);

  if (role === 'TVDE_OPERATOR') {
    const operator = await prisma.tvdeOperator.findUnique({
      where: { userId },
      select: { id: true, status: true },
    });
    if (requested && requested !== operator?.id) {
      throw new AccessDeniedError('RBAC_RESOURCE_FORBIDDEN');
    }
    if (!operator || (approvedOnly && operator.status !== 'APPROVED')) throw operatorInactive();
    setScope(req, { operatorId: operator.id, operatorStatus: operator.status });
    return;
  }

  if (role !== 'FLEET_MANAGER') throw new AccessDeniedError('RBAC_ROLE_FORBIDDEN');

  const memberships = await prisma.operatorMember.findMany({
    where: { userId, status: 'ACTIVE', ...(requested && { tvdeOperatorId: requested }) },
    select: {
      id: true,
      tvdeOperatorId: true,
      permissions: true,
      tvdeOperator: { select: { status: true } },
    },
    take: 2,
  });

  if (memberships.length === 0) {
    throw new AccessDeniedError(
      'RBAC_MEMBERSHIP_INACTIVE',
      'You are not an active Fleet Manager of this Operator.',
    );
  }
  if (memberships.length > 1) {
    throw new BadRequestError(
      'Say which Operator you are acting for.',
      undefined,
      'RBAC_OPERATOR_SCOPE_REQUIRED',
    );
  }

  const [membership] = memberships;
  if (approvedOnly && membership.tvdeOperator.status !== 'APPROVED') throw operatorInactive();
  if (!required.every((permission) => membership.permissions.includes(permission))) {
    throw new AccessDeniedError('RBAC_PERMISSION_DENIED');
  }
  setScope(req, {
    operatorId: membership.tvdeOperatorId,
    operatorMemberId: membership.id,
    operatorStatus: membership.tvdeOperator.status,
    permissions: new Set<string>(membership.permissions),
  });
}

function setScope(req: Request, scope: NonNullable<NonNullable<Request['auth']>['operatorScope']>) {
  if (req.auth) req.auth.operatorScope = scope;
  req.operatorId = scope.operatorId;
}

export function requireOperatorScope(options: OperatorScopeOptions = {}) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      await resolveOperatorContext(req, options);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const scopeFleetManager = async (
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (req.user?.role === 'FLEET_MANAGER') {
      await resolveOperatorContext(req, { operatorStatus: 'ANY' });
    }
    next();
  } catch (err) {
    next(err);
  }
};
