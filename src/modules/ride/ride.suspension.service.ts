import type { RideStatus } from '@prisma/client';
import prisma from '../../config/db';
import { reassignRideWithNewDispatch } from '../dispatch/dispatch.reassignment.service';
import { EligibilityService } from '../driver/eligibility.service';
import { logRide } from './ride.observability';

/**
 * ADR-005: a ride that has not started is released from a suspended Driver, Vehicle or Operator and
 * goes back to dispatch. A ride in progress is never cancelled or reassigned here.
 */

const BEFORE_IN_PROGRESS: RideStatus[] = [
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'ACCEPTED',
];

/** Eligibility reasons that mean suspension. An expired document is not one. */
export const SUSPENSION_CODES: ReadonlySet<string> = new Set([
  'USER_SUSPENDED',
  'DRIVER_SUSPENDED',
  'DRIVER_BLOCKED',
  'DRIVER_MANUALLY_BLOCKED',
  'VEHICLE_SUSPENDED',
  'OPERATOR_SUSPENDED',
]);

const CLOSED_ACCOUNT = new Set(['SUSPENDED', 'DEACTIVATED', 'DELETED_ANONYMIZED']);

/** Why this Driver may not keep a ride that has not started, read now, or null. */
const suspensionOf = async (driverId: string): Promise<string | null> => {
  const driver = await prisma.driverProfile.findUnique({
    where: { id: driverId },
    select: { userId: true, accountStatus: true },
  });
  if (!driver?.userId) return null;
  if (CLOSED_ACCOUNT.has(driver.accountStatus)) return `DRIVER_ACCOUNT_${driver.accountStatus}`;
  const result = await EligibilityService.evaluateOne(prisma, driver.userId);
  return result.reasons.find((reason) => SUSPENSION_CODES.has(reason.code))?.code ?? null;
};

/**
 * Safe to repeat: a released ride no longer points at the Driver. The ride's own Vehicle and
 * Operator count too, not only the Driver's current assignment.
 */
export const releaseRidesOfSuspendedDrivers = async (
  driverIds: readonly string[],
): Promise<string[]> => {
  const rides = await prisma.ride.findMany({
    where: {
      driverProfileId: { in: [...driverIds] },
      status: { in: BEFORE_IN_PROGRESS },
      isDeleted: false,
    },
    select: {
      id: true,
      driverProfileId: true,
      vehicle: { select: { approvalStatus: true } },
      operator: { select: { status: true } },
    },
  });

  const released: string[] = [];
  const driverReasons = new Map<string, string | null>();
  for (const ride of rides) {
    const driverId = ride.driverProfileId!;
    if (!driverReasons.has(driverId)) driverReasons.set(driverId, await suspensionOf(driverId));
    const reason =
      driverReasons.get(driverId) ??
      (ride.vehicle?.approvalStatus === 'SUSPENDED' ? 'VEHICLE_SUSPENDED' : null) ??
      (ride.operator?.status === 'SUSPENDED' ? 'OPERATOR_SUSPENDED' : null);
    if (!reason) continue;

    try {
      await reassignRideWithNewDispatch({
        rideId: ride.id,
        actor: { id: null, role: 'SYSTEM' },
        reason,
      });
      released.push(ride.id);
      logRide('warn', {
        operation: 'release_suspended_driver',
        rideId: ride.id,
        metadata: { driverId, reason },
      });
    } catch (err) {
      const current = await prisma.ride.findUnique({
        where: { id: ride.id },
        select: { status: true, driverProfileId: true },
      });
      // Still held by the suspended Driver: the outbox retries the event.
      if (current?.driverProfileId === driverId && BEFORE_IN_PROGRESS.includes(current.status)) {
        throw err;
      }
      // Otherwise it moved on, or it was released and only the new search failed to start.
      logRide('warn', {
        operation: 'release_suspended_driver:after_release',
        rideId: ride.id,
        metadata: { driverId, message: err instanceof Error ? err.message.slice(0, 200) : null },
      });
    }
  }
  return released;
};
