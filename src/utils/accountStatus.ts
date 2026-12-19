import type { UserRole, UserStatus } from '@prisma/client';
import { ForbiddenError } from './errors';

export const ONBOARDING_ROLES: ReadonlySet<UserRole> = new Set<UserRole>([
  'DRIVER',
  'TVDE_OPERATOR',
]);

export interface AccountStanding {
  role: UserRole;
  status: UserStatus;
  isDeleted: boolean;
}

export type AccountBlock = 'DELETED' | 'SUSPENDED' | 'DEACTIVATED' | 'NOT_ACTIVE';

export const getAccountBlock = (account: AccountStanding | null): AccountBlock | null => {
  if (!account || account.isDeleted) return 'DELETED';
  if (account.status === 'SUSPENDED') return 'SUSPENDED';
  if (account.status === 'DEACTIVATED') return 'DEACTIVATED';
  if (account.status === 'ACTIVE') return null;
  if (account.status === 'PENDING_VERIFICATION' && ONBOARDING_ROLES.has(account.role)) return null;
  return 'NOT_ACTIVE';
};

export const ACCOUNT_BLOCK_MESSAGES: Record<AccountBlock, string> = {
  DELETED: 'This account is not available.',
  SUSPENDED: 'Your account has been suspended. Please contact customer support.',
  DEACTIVATED: 'Your account has been deactivated.',
  NOT_ACTIVE: 'Your account is not active yet. Please complete verification first.',
};

export const assertAccountMaySignIn = (account: AccountStanding | null): void => {
  const block = getAccountBlock(account);
  if (block) throw new ForbiddenError(ACCOUNT_BLOCK_MESSAGES[block]);
};

export const mayRecoverPassword = (account: AccountStanding): boolean =>
  getAccountBlock(account) === null;

export const PORTALS = ['customer', 'driver', 'operator', 'admin'] as const;
export type Portal = (typeof PORTALS)[number];

export const portalForRole = (role: string): Portal => {
  switch (role) {
    case 'ADMIN':
    case 'SUPER_ADMIN':
      return 'admin';
    case 'TVDE_OPERATOR':
    case 'FLEET_MANAGER':
      return 'operator';
    case 'DRIVER':
      return 'driver';
    default:
      return 'customer';
  }
};
