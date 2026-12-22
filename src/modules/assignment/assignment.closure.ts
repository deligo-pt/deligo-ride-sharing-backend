import type { TransactionClient } from '../../config/db';
import { LIVE_ASSIGNMENT_STATUSES } from './assignment.constant';

export const lockDriverAssociation = async (
  tx: TransactionClient,
  driverProfileId: string,
  tvdeOperatorId: string,
): Promise<void> => {
  await tx.$queryRaw`
    SELECT "id" FROM "driver_operator_associations"
    WHERE "driverProfileId" = ${driverProfileId} AND "tvdeOperatorId" = ${tvdeOperatorId}
      AND "status" IN ('ACTIVE', 'TERMINATION_REQUESTED')
    FOR SHARE
  `;
};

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
