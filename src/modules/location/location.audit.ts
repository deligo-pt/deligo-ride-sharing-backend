import type { Prisma, UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AdminAuditService } from '../admin/admin-audit.service';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';

type Db = TransactionClient | typeof prisma;

export interface LocationAuditInput {
  actorId?: string | null;
  actorRole?: UserRole | null;
  action: string;
  resourceType?: string;
  resourceId: string;
  rideId?: string | null;
  description?: string;
  metadata?: Prisma.InputJsonValue;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Privileged location access audit written to the platform `AuditLog` (Operator, Fleet Manager and
 * tracking lifecycle/security events). Coordinates are never passed to this writer.
 */
export const recordLocationAudit = async (db: Db, input: LocationAuditInput): Promise<void> => {
  await db.auditLog.create({
    data: {
      actorId: input.actorId ?? null,
      actorRole: input.actorRole ?? null,
      action: input.action,
      resourceType: input.resourceType ?? 'DRIVER_LOCATION',
      resourceId: input.resourceId,
      rideId: input.rideId ?? null,
      description: input.description,
      metadata: input.metadata,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    },
  });
};

export interface AdminLocationAuditInput {
  eventType: string;
  permissionCode: string;
  resourceType: string;
  resourceId: string;
  targetUserId?: string | null;
  reason?: string | null;
  changedFields?: readonly string[];
  before?: unknown;
  after?: unknown;
}

/**
 * Administrative location access is auditable through the existing AdminAuditLog service. `before`
 * and `after` must never contain raw coordinates; callers pass IDs, filters and counts only.
 */
export const recordAdminLocationAudit = async (
  context: AdminActionContext,
  input: AdminLocationAuditInput,
): Promise<void> => {
  const auditCtx = adminAuditContext(context);
  await AdminAuditService.record(prisma, {
    actor: auditCtx.actor,
    stepUp: auditCtx.stepUp,
    requestId: auditCtx.requestId,
    correlationId: auditCtx.correlationId,
    module: 'location',
    eventType: input.eventType,
    action: 'EXECUTE',
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    targetUserId: input.targetUserId ?? null,
    permissionCode: input.permissionCode,
    reason: input.reason ?? 'Authorized administrative location access',
    changedFields: input.changedFields,
    before: input.before,
    after: input.after,
  });
};
