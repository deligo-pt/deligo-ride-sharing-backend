import type { NextFunction, Request, Response } from 'express';
import { AccessDeniedError, NotFoundError, UnauthorizedError } from '../utils/errors';
import { isAdminRole } from '../utils/roles';
import type { OwnershipResolver } from '../types/auth-context';

/**
 * Layer 4 (Authentication spec 6.5). Every protected route declares either a resolver supplied by
 * the owning module or, after review, `'NONE'`. Administrators are decided by their permission.
 */

export interface OwnershipOptions {
  /** Answer 404 instead of 403, for resources whose existence must not leak. */
  hideExistence?: boolean;
}

export function requireOwnership(
  resolver: OwnershipResolver | 'NONE',
  options: OwnershipOptions = {},
) {
  if (resolver !== 'NONE' && typeof resolver !== 'function') {
    throw new Error("requireOwnership needs a resolver, or an explicit 'NONE'");
  }

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user || !req.auth) throw new UnauthorizedError('Authentication required');
      if (resolver !== 'NONE' && !isAdminRole(req.user.role)) {
        if ((await resolver(req.auth, req)) !== true) {
          throw options.hideExistence
            ? new NotFoundError('Resource')
            : new AccessDeniedError('RBAC_RESOURCE_FORBIDDEN');
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
