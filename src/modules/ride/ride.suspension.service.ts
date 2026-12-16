import type { RideStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { reassignRideWithNewDispatch } from '../dispatch/dispatch.reassignment.service';
import { EligibilityService } from '../driver/eligibility.service';
import { logRide } from './ride.observability';

/**
 * ADR-005 and Part 13 §6.5: a ride that has not started is released from a Driver, Vehicle or
 * Operator that is suspended or no longer eligible, and goes back to dispatch. A ride in progress
 * is never cancelled or reassigned here.
 */

const BEFORE_IN_PROGRESS: RideStatus[] = [
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'ACCEPTED',
];

/** Named first in the release reason: a suspension says more than the reasons that follow from it. */
const SUSPENSION_CODES: ReadonlySet<string> = new Set([
  'USER_SUSPENDED',
  'DRIVER_SUSPENDED',
  'DRIVER_BLOCKED',
  'DRIVER_MANUALLY_BLOCKED',
  'VEHICLE_SUSPENDED',
  'OPERATOR_SUSPENDED',
]);

const CLOSED_ACCOUNT = new Set(['SUSPENDED', 'DEACTIVATED', 'DELETED_ANONYMIZED']);

export interface AssignedRideRef {
  driverProfileId: string | null;
  vehicleId: string | null;
  operatorId: string | null;
}

/**
 * Why the assigned Driver may not keep (or start) this ride, read now through `db`, or null. An
 * eligibility read that fails throws: an unknown answer never releases a ride.
 */
export const assignedRideIneligibility = async (
  db: TransactionClient,
  ride: AssignedRideRef,
): Promise<string | null> => {
  const driverProfileId = ride.driverProfileId;
  if (!driverProfileId) return null;
  const driver = await db.driverProfile.findUnique({
    where: { id: driverProfileId },
    select: {
      userId: true,
      accountStatus: true,
      vehicleAssignments: { where: { status: 'ACTIVE' }, select: { vehicleId: true } },
    },
  });
  if (!driver?.userId) return null;
  if (CLOSED_ACCOUNT.has(driver.accountStatus)) return `DRIVER_ACCOUNT_${driver.accountStatus}`;

  // `qualified` is standing only: being busy with this very ride does not count against it.
  const result = await EligibilityService.evaluateOne(db, driver.userId);
  if (!result.qualified) {
    return (
      result.reasons.find((reason) => SUSPENSION_CODES.has(reason.code))?.code ??
      result.reasonCodes[0] ??
      'DRIVER_NOT_ELIGIBLE'
    );
  }

  // The ride keeps the Vehicle and Operator it was assigned with, which may no longer be the
  // Driver's current ones.
  if (ride.vehicleId) {
    if (!driver.vehicleAssignments.some((row) => row.vehicleId === ride.vehicleId)) {
      return 'DRIVER_VEHICLE_ASSIGNMENT_CHANGED';
    }
    const vehicle = await db.vehicle.findUnique({
      where: { id: ride.vehicleId },
      select: { approvalStatus: true },
    });
    if (vehicle?.approvalStatus === 'SUSPENDED') return 'VEHICLE_SUSPENDED';
    if (vehicle && vehicle.approvalStatus !== 'APPROVED') return 'VEHICLE_NOT_APPROVED';
  }
  if (ride.operatorId) {
    const operator = await db.tvdeOperator.findUnique({
      where: { id: ride.operatorId },
      select: { status: true },
    });
    if (operator?.status === 'SUSPENDED') return 'OPERATOR_SUSPENDED';
    if (config.dispatch.requireApprovedOperator && operator && operator.status !== 'APPROVED') {
      return 'OPERATOR_NOT_APPROVED';
    }
  }
  return null;
};

/**
 * Releases every ride not yet started whose Driver may no longer keep it; `driverIds` narrows the
 * check, and without it every such ride is checked. Safe to repeat: a released ride no longer
 * points at the Driver.
 */
export const releaseRidesOfIneligibleDrivers = async (
  driverIds?: readonly string[],
): Promise<string[]> => {
  const rides = await prisma.ride.findMany({
    where: {
      driverProfileId: driverIds ? { in: [...driverIds] } : { not: null },
      status: { in: BEFORE_IN_PROGRESS },
      isDeleted: false,
    },
    select: { id: true, driverProfileId: true, vehicleId: true, operatorId: true },
  });

  const released: string[] = [];
  let failure: Error | undefined;
  for (const ride of rides) {
    const driverId = ride.driverProfileId!;
    let reason: string | null = null;
    try {
      reason = await assignedRideIneligibility(prisma, ride);
      if (!reason) continue;
      await reassignRideWithNewDispatch({
        rideId: ride.id,
        actor: { id: null, role: 'SYSTEM' },
        reason,
      });
      released.push(ride.id);
      logRide('warn', {
        operation: 'release_ineligible_driver',
        rideId: ride.id,
        metadata: { driverId, reason },
      });
    } catch (err) {
      const current = await prisma.ride.findUnique({
        where: { id: ride.id },
        select: { status: true, driverProfileId: true },
      });
      // Still held by the Driver: reported once the other rides have been dealt with, so the
      // caller (the outbox or the maintenance job) retries.
      if (current?.driverProfileId === driverId && BEFORE_IN_PROGRESS.includes(current.status)) {
        failure ??= err instanceof Error ? err : new Error(String(err));
      }
      logRide('warn', {
        operation: 'release_ineligible_driver:failed',
        rideId: ride.id,
        metadata: {
          driverId,
          reason,
          message: err instanceof Error ? err.message.slice(0, 200) : null,
        },
      });
    }
  }
  if (failure) throw failure;
  return released;
};
