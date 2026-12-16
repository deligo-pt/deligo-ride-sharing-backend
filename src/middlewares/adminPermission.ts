import type { NextFunction, Request, Response } from 'express';
import prisma from '../config/db';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';
import {
  declareAdminPermissionUsage,
  getEffectivePermissionRisk,
} from '../modules/admin/admin-permission.registry';
import { AdminAuditService } from '../modules/admin/admin-audit.service';
import { PermissionService } from '../modules/permission/permission.service';

/**
 * Layer 2 for admin routes (Authentication spec 6.3, Admin spec 4.4):
 *  - SUPER_ADMIN passes for any code that is not unclassified. It is still bound by step-up and audit,
 *    which are separate layers.
 *  - ADMIN passes only with an active `UserPermission` for the code. The role alone grants nothing.
 *    A SUPER_ADMIN-only code is never satisfied by an ADMIN, whatever rows exist.
 *  - Any other role is refused.
 *
 * The code is checked against the catalogue when the guard is BUILT, which happens while the route
 * file loads, so an unregistered code stops the application from starting.
 *
 * Reads `UserPermission` on every request (no cache), so a revocation holds on the next request.
 * Denied Tier 2/3 attempts are recorded best effort and never delay the response.
 *
 * Use after `authenticate`. It does not replace the account-status layer.
 */
/** The matched route pattern (never the concrete URL, which may carry ids). */
const routePathOf = (req: Request): string => {
  const route = req.route as { path?: unknown } | undefined;
  return typeof route?.path === 'string' ? route.path : '';
};

export function requireAdminPermission(
  codes: string | string[],
  opts: { mode?: 'ALL' | 'ANY' } = {},
) {
  const list = Array.isArray(codes) ? codes : [codes];
  if (list.length === 0) {
    throw new Error('requireAdminPermission needs at least one permission code');
  }
  const where = `requireAdminPermission(${list.join(', ')})`;
  for (const code of list) declareAdminPermissionUsage(code, where);
  const mode = opts.mode ?? 'ALL';

  const holds = async (userId: string, role: string, code: string): Promise<boolean> => {
    const risk = getEffectivePermissionRisk(code);
    if (risk.unclassified) return false;
    if (role === 'SUPER_ADMIN') return true;
    if (role !== 'ADMIN' || risk.superAdminOnly) return false;
    return PermissionService.hasAdminPermission(userId, code, prisma);
  };

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new UnauthorizedError('Authentication required');
      const { id, role, sessionId } = req.user;

      const results = await Promise.all(list.map((code) => holds(id, role, code)));
      const allowed = mode === 'ANY' ? results.some(Boolean) : results.every(Boolean);

      if (!allowed) {
        // Fire and forget: a denial must not slow down or fail the response.
        const denied = list.filter((_, index) => !results[index]);
        for (const code of denied) {
          if (role === 'ADMIN' || role === 'SUPER_ADMIN') {
            void AdminAuditService.recordDenied({
              actor: { type: role, userId: id, sessionId },
              module: 'admin',
              eventType: 'admin.access.denied',
              resourceType: 'ROUTE',
              resourceId: `${req.method} ${req.baseUrl}${routePathOf(req)}`,
              permissionCode: code,
            });
          }
        }
        throw new ForbiddenError('You do not have the permission required for this action.');
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
