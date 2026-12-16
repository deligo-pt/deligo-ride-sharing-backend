import type { NextFunction, Request, Response } from 'express';
import prisma from '../config/db';
import { AccessDeniedError, UnauthorizedError } from '../utils/errors';
import {
  declareAdminPermissionUsage,
  getEffectivePermissionRisk,
} from '../modules/admin/admin-permission.registry';
import { ADMIN_PERMISSION_CATALOGUE } from '../modules/admin/admin-permission-catalogue';
import { AdminAuditService } from '../modules/admin/admin-audit.service';
import { PermissionService } from '../modules/permission/permission.service';
import { isAdminRole } from '../utils/roles';
import { assertStepUp } from './stepUp';
import type { StepUpScope } from '../types/auth-context';

/**
 * Layer 2 for admin routes (Authentication spec 6.3, Admin spec 4.4):
 *  - SUPER_ADMIN passes for any code that is not unclassified. It is still bound by step-up and audit,
 *    which are separate layers.
 *  - ADMIN passes only with an active `UserPermission` for the code. The role alone grants nothing.
 *    A SUPER_ADMIN-only code is never satisfied by an ADMIN, whatever rows exist.
 *  - Any other role is refused.
 *  - A code the catalogue marks with a step-up scope also needs a step-up proof (see `stepUp.ts`).
 *
 * The code is checked against the catalogue when the guard is BUILT, which happens while the route
 * file loads, so an unregistered code stops the application from starting.
 *
 * Reads `UserPermission` on every request (no cache), so a revocation holds on the next request.
 * Denied Tier 2/3 attempts are recorded best effort and never delay the response.
 *
 * Use after `authenticate`. It does not replace the account-status layer.
 */

export interface AdminPermissionOptions {
  mode?: 'ALL' | 'ANY';
}

/** The matched route pattern (never the concrete URL, which may carry ids). */
const routePathOf = (req: Request): string => {
  const route = req.route as { path?: unknown } | undefined;
  return typeof route?.path === 'string' ? route.path : '';
};

const stepUpScopesOf = (code: string): readonly StepUpScope[] =>
  ADMIN_PERMISSION_CATALOGUE.find((entry) => entry.code === code)?.stepUp ?? [];

/** Whether an administrator holds `code`. Also used outside HTTP routes (sockets). */
export async function holdsAdminPermission(
  userId: string,
  role: string,
  code: string,
): Promise<boolean> {
  const risk = getEffectivePermissionRisk(code);
  if (risk.unclassified) return false;
  if (role === 'SUPER_ADMIN') return true;
  if (role !== 'ADMIN' || risk.superAdminOnly) return false;
  return PermissionService.hasAdminPermission(userId, code, prisma);
}

async function enforce(req: Request, list: readonly string[], mode: 'ALL' | 'ANY'): Promise<void> {
  if (!req.user) throw new UnauthorizedError('Authentication required');
  const { id, role, sessionId } = req.user;

  const results = await Promise.all(list.map((code) => holdsAdminPermission(id, role, code)));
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
    throw new AccessDeniedError(
      'RBAC_PERMISSION_DENIED',
      'You do not have the permission required for this action.',
    );
  }

  const held = list.filter((_, index) => results[index]);
  if (req.auth) {
    req.auth.adminPermissions ??= new Set();
    for (const code of held) req.auth.adminPermissions.add(code);
  }

  // With ANY, one held code is enough, so the least demanding of the held codes decides.
  if (mode === 'ANY') {
    if (held.every((code) => stepUpScopesOf(code).length > 0)) {
      await assertStepUp(req, held.flatMap(stepUpScopesOf));
    }
  } else {
    for (const code of held) await assertStepUp(req, stepUpScopesOf(code));
  }
}

const declare = (list: readonly string[], guard: string): void => {
  if (list.length === 0) throw new Error(`${guard} needs at least one permission code`);
  const where = `${guard}(${list.join(', ')})`;
  for (const code of list) declareAdminPermissionUsage(code, where);
};

const guardFor =
  (pick: (req: Request) => Promise<{ codes: readonly string[]; mode: 'ALL' | 'ANY' } | null>) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const needed = await pick(req);
      if (needed) await enforce(req, needed.codes, needed.mode);
      next();
    } catch (err) {
      next(err);
    }
  };

/** Admin-only routes: refuses every other role. */
export function requireAdminPermission(codes: string | string[], opts: AdminPermissionOptions = {}) {
  const list = Array.isArray(codes) ? codes : [codes];
  declare(list, 'requireAdminPermission');
  const mode = opts.mode ?? 'ALL';
  return guardFor(() => Promise.resolve({ codes: list, mode }));
}

/**
 * Routes shared with non-admin roles: an ADMIN or SUPER_ADMIN must hold the code, everyone else
 * passes through. The route's `authorize(...)` must already have limited who those others are.
 */
export function requirePermissionForAdmins(
  codes: string | string[],
  opts: AdminPermissionOptions = {},
) {
  const list = Array.isArray(codes) ? codes : [codes];
  declare(list, 'requirePermissionForAdmins');
  const mode = opts.mode ?? 'ALL';
  return guardFor((req) =>
    Promise.resolve(req.user && isAdminRole(req.user.role) ? { codes: list, mode } : null),
  );
}

/**
 * Admin-only routes whose code depends on the request (for example on the target's role).
 * `declared` lists every code `pick` can return. When `pick` cannot tell, it returns null and any
 * one declared code is required; the handler then rejects the request itself.
 */
export function requireAdminPermissionBy(
  declared: string[],
  pick: (req: Request) => Promise<string | null>,
) {
  declare(declared, 'requireAdminPermissionBy');
  return guardFor(async (req) => {
    if (!req.user || !isAdminRole(req.user.role)) return { codes: declared, mode: 'ALL' };
    const code = await pick(req);
    if (code !== null && !declared.includes(code)) {
      throw new Error(`Permission "${code}" was not declared for this route`);
    }
    return code === null ? { codes: declared, mode: 'ANY' } : { codes: [code], mode: 'ALL' };
  });
}
