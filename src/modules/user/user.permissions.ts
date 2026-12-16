import type { Request } from 'express';
import type { UserRole } from '@prisma/client';
import prisma from '../../config/db';

type Action = 'suspend' | 'reactivate' | 'deactivate';

const ACTION_BY_STATUS: Record<string, Action> = {
  SUSPENDED: 'suspend',
  ACTIVE: 'reactivate',
  DEACTIVATED: 'deactivate',
};

/**
 * The code follows the TARGET's role, so the generic status route is never a weaker way to do what
 * the role-specific code protects (suspending a Driver needs `admin:driver:suspend`, not only
 * `admin:user:suspend`).
 */
const CODES: Record<UserRole, Record<Action, string>> = {
  CUSTOMER: {
    suspend: 'admin:customer:suspend',
    reactivate: 'admin:customer:reactivate',
    deactivate: 'admin:customer:deactivate',
  },
  DRIVER: {
    suspend: 'admin:driver:suspend',
    reactivate: 'admin:driver:reactivate',
    deactivate: 'admin:driver:deactivate',
  },
  TVDE_OPERATOR: {
    suspend: 'admin:operator:suspend',
    reactivate: 'admin:operator:reactivate',
    deactivate: 'admin:operator:deactivate',
  },
  FLEET_MANAGER: {
    suspend: 'admin:fleet-manager:suspend',
    reactivate: 'admin:fleet-manager:reactivate',
    deactivate: 'admin:user:deactivate',
  },
  // SUPER_ADMIN only.
  ADMIN: {
    suspend: 'admin:account:manage-status',
    reactivate: 'admin:account:manage-status',
    deactivate: 'admin:account:manage-status',
  },
  SUPER_ADMIN: {
    suspend: 'admin:account:manage-status',
    reactivate: 'admin:account:manage-status',
    deactivate: 'admin:account:manage-status',
  },
};

export const UserStatusPermissions = {
  declared: [...new Set(Object.values(CODES).flatMap((byAction) => Object.values(byAction)))],

  /** The code that authorises moving an account with `role` to `status`. */
  codeFor: (role: UserRole, status: string): string => CODES[role][ACTION_BY_STATUS[status]],

  /** Null when the body or the target is unusable; the handler then answers 400 / 404. */
  pick: async (req: Request): Promise<string | null> => {
    const status = (req.body as { status?: unknown } | undefined)?.status;
    const action = typeof status === 'string' ? ACTION_BY_STATUS[status] : undefined;
    const userId = req.params.userId;
    if (!action || typeof userId !== 'string') return null;
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    return target ? CODES[target.role][action] : null;
  },
};
