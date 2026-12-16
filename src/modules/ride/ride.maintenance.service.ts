import { rideRuntimeConfig } from './ride.config';
import { flushPendingRideEvents, requeueFailedRideEvents } from './ride.events';
import { logRide } from './ride.observability';
import { finalizeStaleDispatchSearches } from '../dispatch/dispatch.orchestrator.service';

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
  // Part 14 §10/§13 — delegated to the single Part 14 dispatch exhaustion authority. Part 13 keeps
  // this compatibility export so existing maintenance jobs and callers do not compete with dispatch.
  void rideRuntimeConfig;
  return finalizeStaleDispatchSearches(options);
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
