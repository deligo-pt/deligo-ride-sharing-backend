import prisma from '../../config/db';
import { rideRuntimeConfig } from './ride.config';
import { flushPendingRideEvents, requeueFailedRideEvents } from './ride.events';
import { markExpired, markNoDriverFound } from './ride.assignment.service';
import { logRide } from './ride.observability';

/**
 * Part 13 maintenance sweep.
 *
 * Two background concerns share one repeatable job:
 *
 * 1. A ride that has been SEARCHING longer than `RIDE_DISPATCH_EXPIRY_MINUTES` is closed. If it was
 *    never offered to anyone it becomes NO_DRIVER_FOUND; if offers existed but nobody accepted it
 *    becomes EXPIRED. Both paths use the centralized lifecycle (history + outbox + notification).
 * 2. PENDING/FAILED outbox events are retried, so a transient downstream failure recovers without
 *    a manual call.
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
}

export const sweepStaleSearches = async (
  options: {
    now?: Date;
    limit?: number;
  } = {},
): Promise<StaleSearchSweepResult> => {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 100;
  const cutoff = new Date(now.getTime() - rideRuntimeConfig.dispatchExpiryMinutes * 60_000);

  const rides = await prisma.ride.findMany({
    where: {
      status: 'SEARCHING',
      isDeleted: false,
      OR: [
        { searchStartedAt: { lte: cutoff } },
        { searchStartedAt: null, requestedAt: { lte: cutoff } },
      ],
    },
    orderBy: [{ searchStartedAt: 'asc' }, { requestedAt: 'asc' }],
    take: limit,
    select: {
      id: true,
      rideReference: true,
      searchStartedAt: true,
      requestedAt: true,
      _count: { select: { offers: true } },
    },
  });

  const result: StaleSearchSweepResult = {
    scanned: rides.length,
    expired: 0,
    noDriverFound: 0,
    skipped: 0,
  };

  for (const ride of rides) {
    const reason =
      ride._count.offers === 0
        ? 'DISPATCH_TIMEOUT: no eligible driver was offered this ride'
        : 'DISPATCH_TIMEOUT: no driver accepted the ride before the search window closed';

    try {
      if (ride._count.offers === 0) {
        await markNoDriverFound({ rideId: ride.id, reason });
        result.noDriverFound += 1;
      } else {
        await markExpired({ rideId: ride.id, reason });
        result.expired += 1;
      }
      logRide('info', {
        operation: 'maintenance:sweep',
        rideId: ride.id,
        rideReference: ride.rideReference,
        previousStatus: 'SEARCHING',
        newStatus: ride._count.offers === 0 ? 'NO_DRIVER_FOUND' : 'EXPIRED',
      });
    } catch (err) {
      // A concurrent accept/cancel may have moved the ride between the read and the transition.
      result.skipped += 1;
      logRide('warn', {
        operation: 'maintenance:sweep',
        rideId: ride.id,
        rideReference: ride.rideReference,
        code: 'SWEEP_SKIPPED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }

  return result;
};

export const runRideMaintenance = async (options: { now?: Date; limit?: number } = {}) => {
  const sweep = await sweepStaleSearches(options);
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
  } satisfies RideMaintenanceResult;
};
