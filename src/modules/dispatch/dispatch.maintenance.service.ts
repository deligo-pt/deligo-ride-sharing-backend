import { LocationService } from '../../utils/redis';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import {
  expireDueDispatchOffers,
  recoverPendingDispatchOffers,
} from './dispatch.offer.service';
import {
  advanceDispatchForRide,
  reconcileEligibilityForActiveOffers,
  reconcileStuckDispatchSessions,
  recoverUnstartedDispatchRides,
} from './dispatch.orchestrator.service';
import {
  flushPendingDispatchEvents,
  getDispatchEventBacklog,
  requeueFailedDispatchEvents,
} from './dispatch.events';

export interface DispatchMaintenanceResult {
  expiredOffers: number;
  pendingOffersRecovered: number;
  sessionsScanned: number;
  sessionsAdvanced: number;
  unstartedRidesScanned: number;
  unstartedRidesStarted: number;
  eligibilityOffersChecked: number;
  eligibilityOffersWithdrawn: number;
  stalePresenceRemoved: number;
  dispatchOutboxRowsAttempted: number;
  dispatchOutboxRequeued: number;
  outboxBacklog: number;
  workerErrors: number;
}

export const runDispatchMaintenance = async (
  options: { now?: Date; limit?: number } = {},
): Promise<DispatchMaintenanceResult> => {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 100;
  let workerErrors = 0;

  const expired = await expireDueDispatchOffers({ now, limit }).catch((err: unknown) => {
    workerErrors += 1;
    DispatchMetrics.increment('workerErrors');
    logDispatch('error', {
      operation: 'maintenance:expire_offers',
      code: 'WORKER_ERROR',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
    return { expiredOfferIds: [], rideIds: [] as string[] };
  });
  for (const rideId of expired.rideIds) {
    await advanceDispatchForRide(rideId, { now }).catch(() => undefined);
  }

  const pendingOffersRecovered = await recoverPendingDispatchOffers({ limit }).catch(
    (err: unknown) => {
      workerErrors += 1;
      DispatchMetrics.increment('workerErrors');
      logDispatch('error', {
        operation: 'maintenance:recover_pending_offers',
        code: 'WORKER_ERROR',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
      return [];
    },
  );

  const stuck = await reconcileStuckDispatchSessions({ now, limit }).catch((err: unknown) => {
    workerErrors += 1;
    DispatchMetrics.increment('workerErrors');
    logDispatch('error', {
      operation: 'maintenance:stuck_sessions',
      code: 'WORKER_ERROR',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
    return { scanned: 0, advanced: 0 };
  });

  const unstarted = await recoverUnstartedDispatchRides({ limit }).catch((err: unknown) => {
    workerErrors += 1;
    DispatchMetrics.increment('workerErrors');
    logDispatch('error', {
      operation: 'maintenance:unstarted_rides',
      code: 'WORKER_ERROR',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
    return { scanned: 0, started: 0 };
  });

  const eligibility = await reconcileEligibilityForActiveOffers({ now, limit }).catch(
    (err: unknown) => {
      workerErrors += 1;
      DispatchMetrics.increment('workerErrors');
      logDispatch('error', {
        operation: 'maintenance:eligibility_reconciliation',
        code: 'WORKER_ERROR',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
      return { checked: 0, withdrawn: 0, rideIds: [] as string[] };
    },
  );
  for (const rideId of eligibility.rideIds) {
    await advanceDispatchForRide(rideId, { now }).catch(() => undefined);
  }

  let stalePresenceRemoved = 0;
  try {
    stalePresenceRemoved = await LocationService.cleanupStalePresence();
    if (stalePresenceRemoved > 0) {
      DispatchMetrics.increment('stalePresenceRemovals', stalePresenceRemoved);
    }
  } catch (err) {
    workerErrors += 1;
    DispatchMetrics.increment('redisFailures');
    logDispatch('warn', {
      operation: 'maintenance:cleanup_presence',
      code: 'DISPATCH_REDIS_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  const outboxRequeued = await requeueFailedDispatchEvents(limit, { now }).catch(() => 0);
  const outboxRowsAttempted = await flushPendingDispatchEvents(limit).catch(() => 0);
  const outboxBacklog = await getDispatchEventBacklog().catch(() => 0);

  return {
    expiredOffers: expired.expiredOfferIds.length,
    pendingOffersRecovered: pendingOffersRecovered.length,
    sessionsScanned: stuck.scanned,
    sessionsAdvanced: stuck.advanced,
    unstartedRidesScanned: unstarted.scanned,
    unstartedRidesStarted: unstarted.started,
    eligibilityOffersChecked: eligibility.checked,
    eligibilityOffersWithdrawn: eligibility.withdrawn,
    stalePresenceRemoved,
    dispatchOutboxRowsAttempted: outboxRowsAttempted,
    dispatchOutboxRequeued: outboxRequeued,
    outboxBacklog,
    workerErrors,
  };
};
