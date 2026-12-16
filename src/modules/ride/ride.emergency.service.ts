import type { Ride, RideStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { NotificationService } from '../notification/notification.service';
import { transitionRide, type RideTransitionActor } from './ride.lifecycle.service';
import { logRide } from './ride.observability';

/**
 * EMERGENCY is where an SOS parks a ride. It is left when the last alert on the ride is closed: the
 * ride returns to the status it was in, and continues or is cancelled under the usual rules (a
 * started ride is still locked by ADR-015). The alert service and the maintenance job use this.
 */

/** Serialises raising and closing alerts on one ride. */
export const lockRideRow = async (tx: TransactionClient, rideId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "rides" WHERE "id" = ${rideId} FOR UPDATE`;
};

const statusBeforeEmergency = async (tx: TransactionClient, ride: Ride): Promise<RideStatus> => {
  const escalation = await tx.rideStatusHistory.findFirst({
    where: { rideId: ride.id, newStatus: 'EMERGENCY' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { previousStatus: true },
  });
  if (escalation?.previousStatus) return escalation.previousStatus;
  if (ride.startedAt) return 'IN_PROGRESS';
  return ride.driverProfileId ? 'DRIVER_ASSIGNED' : 'SEARCHING';
};

/**
 * Restores the ride if it is in EMERGENCY and no alert on it is still open. The caller holds the
 * row lock (`lockRideRow`). Returns the restored ride, or null when nothing changed.
 */
export const restoreFromEmergencyInTx = async (
  tx: TransactionClient,
  rideId: string,
  actor: RideTransitionActor,
  reason: string,
): Promise<Ride | null> => {
  const ride = await tx.ride.findUnique({ where: { id: rideId } });
  if (!ride || ride.isDeleted || ride.status !== 'EMERGENCY') return null;
  const open = await tx.emergencyAlert.count({ where: { rideId, status: 'ACTIVE' } });
  if (open > 0) return null;

  const { ride: restored } = await transitionRide({
    tx,
    ride,
    action: 'RESTORE_FROM_EMERGENCY',
    to: await statusBeforeEmergency(tx, ride),
    actor,
    source: actor.role === 'SYSTEM' ? 'SYSTEM' : 'ADMIN_API',
    reason,
  });
  return restored;
};

/** After the restore has committed: tell the ride room. */
export const announceEmergencyRestore = (ride: Ride): void => {
  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: ride.status,
    updatedBy: 'ADMIN',
  });
};

/**
 * Catches rides whose alerts were closed without the ride moving, including those stranded before
 * this existed. A ride with no alert at all is left for a person to look at.
 */
export const restoreResolvedEmergencies = async (): Promise<string[]> => {
  const stranded = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT r."id" FROM "rides" r
    WHERE r."status" = 'EMERGENCY' AND r."isDeleted" = false
      AND EXISTS (SELECT 1 FROM "emergency_alerts" a WHERE a."rideId" = r."id")
      AND NOT EXISTS (
        SELECT 1 FROM "emergency_alerts" a WHERE a."rideId" = r."id" AND a."status" = 'ACTIVE'
      )
    LIMIT 100`;

  const restored: string[] = [];
  for (const { id } of stranded) {
    try {
      const ride = await prisma.$transaction(async (tx) => {
        await lockRideRow(tx, id);
        return restoreFromEmergencyInTx(
          tx,
          id,
          { id: null, role: 'SYSTEM' },
          'No safety alert on this ride is still open',
        );
      });
      if (!ride) continue;
      announceEmergencyRestore(ride);
      restored.push(id);
    } catch (err) {
      logRide('error', {
        operation: 'restore_emergency',
        rideId: id,
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : null },
      });
    }
  }
  return restored;
};
