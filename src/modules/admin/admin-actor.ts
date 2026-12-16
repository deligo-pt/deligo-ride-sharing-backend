import type { Request } from 'express';
// Loads the `Request.user` / `Request.auth` augmentation for tools that only follow imports.
import type {} from '../../types/auth.types';
import { UnauthorizedError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import type { AdminAuditActor, AdminAuditStepUp } from './admin-audit.service';

/** Who is performing an administrative action, as a controller hands it to a service. */
export interface AdminActionContext {
  userId: string;
  role: 'ADMIN' | 'SUPER_ADMIN';
  sessionId?: string | null;
  stepUp?: AdminAuditStepUp | null;
  requestId?: string | null;
  correlationId?: string;
}

/** For routes an administrator reached. Refuses anyone else. */
export const adminActionContext = (req: Request): AdminActionContext => {
  const role = req.user?.role;
  if (!req.user || !role || !isAdminRole(role)) {
    throw new UnauthorizedError('Administrator authentication required');
  }
  return {
    userId: req.user.id,
    role,
    sessionId: req.user.sessionId ?? null,
    stepUp: req.auth?.stepUp ?? null,
    requestId: req.auth?.requestId || null,
    correlationId: req.auth?.correlationId || undefined,
  };
};

/** The part of an audit entry that says who acted. */
export const adminAuditContext = (
  actor: AdminActionContext,
): {
  actor: AdminAuditActor;
  stepUp: AdminAuditStepUp | null;
  requestId: string | null;
  correlationId?: string;
} => ({
  actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
  stepUp: actor.stepUp ?? null,
  requestId: actor.requestId ?? null,
  correlationId: actor.correlationId,
});
