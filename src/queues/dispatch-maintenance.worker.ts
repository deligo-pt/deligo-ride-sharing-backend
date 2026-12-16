import { Worker } from 'bullmq';
import { runDispatchMaintenance } from '../modules/dispatch/dispatch.maintenance.service';
import { DispatchMetrics, logDispatch } from '../modules/dispatch/dispatch.observability';
import {
  DISPATCH_MAINTENANCE_QUEUE_NAME,
  scheduleDispatchMaintenance,
} from './dispatch-maintenance.queue';
import { bullmqConnection } from './ride.queue';

/**
 * Part 14 §13 — idempotent dispatch maintenance worker: durable dispatch-start recovery, offer
 * expiration, stale presence cleanup, stuck-session recovery, eligibility reconciliation and
 * dispatch outbox retry. Safe on multiple worker instances because every transition is guarded in
 * PostgreSQL.
 */
export const startDispatchMaintenanceWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = new Worker(
    DISPATCH_MAINTENANCE_QUEUE_NAME,
    async () => {
      try {
        const result = await runDispatchMaintenance();
        if (
          result.expiredOffers > 0 ||
          result.pendingOffersRecovered > 0 ||
          result.sessionsAdvanced > 0 ||
          result.unstartedRidesStarted > 0 ||
          result.eligibilityOffersWithdrawn > 0 ||
          result.dispatchOutboxRowsAttempted > 0 ||
          result.workerErrors > 0
        ) {
          logDispatch('info', {
            operation: 'maintenance:cycle',
            metadata: {
              expiredOffers: result.expiredOffers,
              pendingOffersRecovered: result.pendingOffersRecovered,
              sessionsScanned: result.sessionsScanned,
              sessionsAdvanced: result.sessionsAdvanced,
              unstartedStarted: result.unstartedRidesStarted,
              eligibilityWithdrawn: result.eligibilityOffersWithdrawn,
              stalePresenceRemoved: result.stalePresenceRemoved,
              dispatchOutboxRowsAttempted: result.dispatchOutboxRowsAttempted,
              outboxBacklog: result.outboxBacklog,
              workerErrors: result.workerErrors,
            },
          });
        }
      } catch (err) {
        DispatchMetrics.increment('workerErrors');
        logDispatch('error', {
          operation: 'maintenance:cycle',
          code: 'WORKER_ERROR',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
        throw err;
      }
    },
    { connection: bullmqConnection, concurrency: 1 },
  );

  worker.on('failed', (job, err) => {
    console.error(`[DispatchMaintenance] job ${job?.id ?? 'unknown'} failed:`, err.message);
  });
  worker.on('error', (err) => {
    console.error('[DispatchMaintenance] worker error:', err.message);
  });

  await scheduleDispatchMaintenance();
  console.info('Dispatch maintenance worker scheduled');
  return { close: () => worker.close() };
};
