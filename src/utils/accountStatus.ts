import type { UserRole, UserStatus } from '@prisma/client';
import { ForbiddenError } from './errors';

/**
 * The one policy for "may this account hold a usable session?". Password login, OTP verification,
 * social login, refresh-token rotation and the access-token middleware all go through it, so a
 * status can never be honoured by one entry point and ignored by another.
 *
 *  - ACTIVE                        usable.
 *  - PENDING_VERIFICATION          usable only by roles that must sign in to finish onboarding
 *                                  (a Driver submitting KYC, an Operator submitting documents).
 *                                  Any other role in this state has not finished activation.
 *  - SUSPENDED / DEACTIVATED       never usable. Only an administrator can lift them.
 *  - soft-deleted                  never usable.
 */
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

/** Throws a 403 with the status-specific message when the account may not sign in. */
export const assertAccountMaySignIn = (account: AccountStanding | null): void => {
  const block = getAccountBlock(account);
  if (block) throw new ForbiddenError(ACCOUNT_BLOCK_MESSAGES[block]);
};

/**
 * Whether a password reset may start for this account. Wider than the sign-in policy in one way
 * only: it must have a password to reset (checked by the caller), and it is never offered to a
 * suspended, deactivated or deleted account.
 */
export const mayRecoverPassword = (account: AccountStanding): boolean =>
  getAccountBlock(account) === null;

/** Role groups that share one web portal, and therefore one refresh cookie. */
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
