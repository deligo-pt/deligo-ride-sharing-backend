import type { RequestHandler } from 'express';
import type { UserRole } from '@prisma/client';
import { authenticate, authenticateOnboarding, authorize } from './auth';
import { requireAdminPermission, requirePermissionForAdmins } from './adminPermission';
import { requireOperatorScope, type OperatorScopeOptions } from './operatorScope';
import { requireOwnership, type OwnershipOptions } from './ownership';
import { requireStepUp } from './stepUp';
import type { OwnershipResolver, StepUpScope } from '../types/auth-context';

export interface ProtectSpec {
  roles: UserRole[];
  permission?: string | string[];
  permissionMode?: 'ALL' | 'ANY';
  operator?: OperatorScopeOptions;
  ownership: OwnershipResolver | 'NONE';
  ownershipOptions?: OwnershipOptions;
  stepUp?: StepUpScope;
  allowPendingVerification?: boolean;
}

const ADMIN_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['ADMIN', 'SUPER_ADMIN']);

export function protect(spec: ProtectSpec): RequestHandler[] {
  if (spec.roles.length === 0) throw new Error('protect() needs at least one role');
  if (spec.ownership === undefined) {
    throw new Error("protect() needs an ownership declaration (a resolver or 'NONE')");
  }
  const adminRoles = spec.roles.filter((role) => ADMIN_ROLES.has(role));
  if (spec.roles.includes('ADMIN') && !spec.permission) {
    throw new Error('protect() needs a permission code for a route open to ADMIN');
  }
  if (spec.permission && adminRoles.length === 0) {
    throw new Error('protect() was given an admin permission for a route no administrator reaches');
  }

  const chain: RequestHandler[] = [
    spec.allowPendingVerification ? authenticateOnboarding : authenticate,
    authorize(...spec.roles),
  ];
  if (spec.permission) {
    const options = { mode: spec.permissionMode };
    chain.push(
      adminRoles.length === spec.roles.length
        ? requireAdminPermission(spec.permission, options)
        : requirePermissionForAdmins(spec.permission, options),
    );
  }
  if (spec.stepUp) chain.push(requireStepUp(spec.stepUp));
  if (spec.operator) chain.push(requireOperatorScope(spec.operator));
  chain.push(requireOwnership(spec.ownership, spec.ownershipOptions));
  return chain;
}

export const adminRoute = (
  code: string | string[],
  options: { mode?: 'ALL' | 'ANY' } = {},
): RequestHandler[] =>
  protect({
    roles: ['ADMIN'],
    permission: code,
    permissionMode: options.mode,
    ownership: 'NONE',
  });
