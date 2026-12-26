import prisma from '../../config/db';
import { DISPATCH_LEAD_TIME_MS, restoreScheduledRideJob } from '../../queues/ride.queue';
import { flushPendingRideEvents, requeueFailedRideEvents } from './ride.events';
import { logRide } from './ride.observability';
import { RidePrepaymentService } from './ride.prepayment.service';
import { releaseRidesOfIneligibleDrivers } from './ride.suspension.service';
import { restoreResolvedEmergencies } from './ride.emergency.service';
import { finalizeStaleDispatchSearches } from '../dispatch/dispatch.orchestrator.service';

/**
 * Part 13 maintenance sweep.
 *
 * These background concerns share one repeatable job:
 *
 * 1. A ride that has been SEARCHING longer than `RIDE_DISPATCH_EXPIRY_MINUTES` is closed. If it was
 *    never offered to anyone it becomes NO_DRIVER_FOUND; if offers existed but nobody accepted it
 *    becomes EXPIRED. Both paths use the centralized lifecycle (history + outbox + notification).
 * 2. PENDING/FAILED outbox events are retried, so a transient downstream failure recovers without
 *    a manual call.
 * 3. An EMERGENCY ride whose alerts are all closed goes back to where it was.
 * 4. A ride not yet started is released from a Driver who is no longer eligible. Expiry by date
 *    raises no event of its own, so this is what catches it.
 * 5. A ride waiting for payment is searched once paid, or cancelled when it is left unpaid.
 * 6. A scheduled ride that is due but has no job, because Redis lost it, gets a new one.
 *
 * A paid ride that ended without a trip is refunded by the Part 21 maintenance job.
 */

export interface StaleSearchSweepResult {
  scanned: number;
  expired: number;
  noDriverFound: number;
  skipped: number;
}

export interface RideMaintenanceResult extends StaleSearchSweepResult {
  outboxRideIdsRetried: number;
  outboxRequeued: number;
  emergenciesRestored: number;
  ineligibleReleased: number;
  awaitingPaymentSettled: number;
  scheduledRidesRestored: number;
}

export const sweepStaleSearches = async (
  options: {
    now?: Date;
    limit?: number;
  } = {},
): Promise<StaleSearchSweepResult> => {
  // Part 14 §10/§13 — delegated to the single Part 14 dispatch exhaustion authority. Part 13 keeps
  // this compatibility export so existing maintenance jobs and callers do not compete with dispatch.
  return finalizeStaleDispatchSearches(options);
};

/** Leaves the regular job a minute, so that only a missing one is replaced. */
const SCHEDULED_JOB_GRACE_MS = 60_000;

export const restoreLostScheduledRides = async (now = new Date()): Promise<string[]> => {
  const due = await prisma.ride.findMany({
    where: {
      status: 'SCHEDULED',
      isDeleted: false,
      scheduledAt: {
        lte: new Date(now.getTime() + DISPATCH_LEAD_TIME_MS - SCHEDULED_JOB_GRACE_MS),
      },
    },
    orderBy: { scheduledAt: 'asc' },
    take: 100,
    select: { id: true, scheduledAt: true },
  });
  const restored: string[] = [];
  for (const { id, scheduledAt } of due) {
    if (scheduledAt && (await restoreScheduledRideJob(id, scheduledAt))) restored.push(id);
  }
  return restored;
};

export const runRideMaintenance = async (options: { now?: Date; limit?: number } = {}) => {
  const sweep = await sweepStaleSearches(options);
  const attempt = async (operation: string, run: () => Promise<string[]>): Promise<number> => {
    try {
      return (await run()).length;
    } catch (err) {
      logRide('error', {
        operation: `maintenance:${operation}`,
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
      return 0;
    }
  };
  // Restored first, so that a ride returned to a pre-start status is checked in the same run.
  const emergenciesRestored = await attempt('emergency_restore', restoreResolvedEmergencies);
  const ineligibleReleased = await attempt('release_ineligible', () =>
    releaseRidesOfIneligibleDrivers(),
  );
  const awaitingPaymentSettled = await attempt('awaiting_payment', () =>
    RidePrepaymentService.settleAwaitingPayment(options.now),
  );
  const scheduledRidesRestored = await attempt('scheduled_restore', () =>
    restoreLostScheduledRides(options.now),
  );
  let outboxRideIdsRetried = 0;
  let outboxRequeued = 0;
  try {
    outboxRequeued = await requeueFailedRideEvents(undefined, { now: options.now });
    outboxRideIdsRetried = await flushPendingRideEvents();
  } catch (err) {
    logRide('error', {
      operation: 'maintenance:outbox',
      code: 'OUTBOX_RETRY_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }
  return {
    ...sweep,
    outboxRideIdsRetried,
    outboxRequeued,
    emergenciesRestored,
    ineligibleReleased,
    awaitingPaymentSettled,
    scheduledRidesRestored,
  } satisfies RideMaintenanceResult;
};
