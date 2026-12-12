/**
 * Keeps Driver-Vehicle assignments consistent with the Driver-Operator association they depend on.
 * Both functions must be called inside the caller's transaction.
 */
import type { TransactionClient } from '../../config/db';
import { LIVE_ASSIGNMENT_STATUSES } from './assignment.constant';

/**
 * Holds the Driver's association rows with this Operator until the transaction ends. Writing an
 * ACTIVE assignment takes this first, so it cannot interleave with a suspension or termination:
 * either the association change commits first and is seen here, or it waits and then closes the
 * assignment that was just written.
 */
export const lockDriverAssociation = async (
  tx: TransactionClient,
  driverProfileId: string,
  tvdeOperatorId: string,
): Promise<void> => {
  await tx.$queryRaw`
    SELECT "id" FROM "driver_operator_associations"
    WHERE "driverProfileId" = ${driverProfileId} AND "tvdeOperatorId" = ${tvdeOperatorId}
    FOR SHARE
  `;
};

/**
 * Terminates the live assignment(s) between a Driver and an Operator's Vehicle when their
 * association stops being ACTIVE, which frees both the Driver and the Vehicle. History is written
 * for each one.
 */
export const closeAssignmentsForAssociation = async (
  tx: TransactionClient,
  params: {
    driverProfileId: string;
    tvdeOperatorId: string;
    actor: { id: string; role: string };
    reason: string;
  },
): Promise<number> => {
  const { driverProfileId, tvdeOperatorId, actor, reason } = params;
  const live = await tx.driverVehicleAssignment.findMany({
    where: {
      driverProfileId,
      // Legacy rows without an Operator belong to whoever owns the Vehicle.
      OR: [{ tvdeOperatorId }, { tvdeOperatorId: null, vehicle: { tvdeOperatorId } }],
      status: { in: LIVE_ASSIGNMENT_STATUSES },
    },
    select: { id: true, status: true },
  });

  let closed = 0;
  for (const assignment of live) {
    const updated = await tx.driverVehicleAssignment.updateMany({
      where: { id: assignment.id, status: assignment.status },
      data: {
        status: 'TERMINATED',
        terminatedAt: new Date(),
        terminatedById: actor.id,
        terminationReason: reason,
      },
    });
    if (updated.count === 0) continue;
    closed += 1;
    await tx.driverVehicleAssignmentHistory.create({
      data: {
        assignmentId: assignment.id,
        action: 'TERMINATED',
        fromStatus: assignment.status,
        toStatus: 'TERMINATED',
        actorId: actor.id,
        actorRole: actor.role,
        reason,
        metadata: { previousStatus: assignment.status, cause: 'ASSOCIATION_CHANGE' },
      },
    });
  }
  return closed;
};
