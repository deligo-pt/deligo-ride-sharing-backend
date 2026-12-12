import type { Prisma, UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';

/**
 * Platform-wide audit writer used for privileged Ride operations (Admin cancellation,
 * reassignment, exceptional correction). Domain trails (RideStatusHistory) stay in their module;
 * this row is what a security reviewer reads across modules.
 *
 * `before`/`after` must already be redacted snapshots: never credentials, contact details or raw
 * location. Callers pass only the fields relevant to the decision.
 */
export interface RideAuditInput {
  actorId?: string | null;
  actorRole?: UserRole | null;
  action: string;
  rideId?: string | null;
  resourceType?: string;
  resourceId: string;
  description?: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  metadata?: Prisma.InputJsonValue;
  ipAddress?: string | null;
  userAgent?: string | null;
}

type Db = TransactionClient | typeof prisma;

export const recordRideAudit = async (db: Db, input: RideAuditInput): Promise<void> => {
  const resourceType = input.resourceType ?? 'RIDE';
  const rideId = input.rideId ?? (resourceType === 'RIDE' ? input.resourceId : null);

  await db.auditLog.create({
    data: {
      actorId: input.actorId ?? null,
      actorRole: input.actorRole ?? null,
      action: input.action,
      resourceType,
      resourceId: input.resourceId,
      rideId,
      description: input.description,
      before: input.before,
      after: input.after,
      metadata: input.metadata,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    },
  });
};
