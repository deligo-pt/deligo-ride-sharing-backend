import { createWorker } from '../infrastructure/queue/worker.factory';
import { runLocationMaintenance } from '../modules/location/location.maintenance.service';
import { LocationMetrics, logLocation } from '../modules/location/location.observability';
import {
  LOCATION_MAINTENANCE_QUEUE_NAME,
  scheduleLocationMaintenance,
} from './location-maintenance.queue';
import { bullmqConnection } from './ride.queue';

export const startLocationMaintenanceWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    LOCATION_MAINTENANCE_QUEUE_NAME,
    async () => {
      try {
        const result = await runLocationMaintenance();
        if (
          result.staleDriversMarked > 0 ||
          result.sessionsClosed > 0 ||
          result.cacheEntriesRebuilt > 0 ||
          result.trackingKeysRebuilt > 0 ||
          result.orphanedTrackingKeysRemoved > 0 ||
          result.historyRecordsDeleted > 0 ||
          result.workerErrors > 0
        ) {
          logLocation('info', {
            operation: 'maintenance:cycle',
            metadata: {
              staleDriversMarked: result.staleDriversMarked,
              sessionsClosed: result.sessionsClosed,
              cacheEntriesRebuilt: result.cacheEntriesRebuilt,
              trackingKeysRebuilt: result.trackingKeysRebuilt,
              orphanedTrackingKeysRemoved: result.orphanedTrackingKeysRemoved,
              historyRecordsDeleted: result.historyRecordsDeleted,
              redisAvailable: result.redisAvailable,
              workerErrors: result.workerErrors,
            },
          });
        }
      } catch (err) {
        LocationMetrics.increment('backgroundJobFailures');
        logLocation('error', {
          operation: 'maintenance:cycle',
          code: 'LOCATION_MAINTENANCE_ERROR',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
        throw err;
      }
    },
    { connection: bullmqConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => {
    logLocation('warn', {
      operation: 'maintenance:worker-failed',
      code: 'LOCATION_MAINTENANCE_ERROR',
      metadata: { jobId: job?.id ?? 'unknown', message: err.message.slice(0, 200) },
    });
  });
  worker.on('error', (err) => {
    logLocation('warn', {
      operation: 'maintenance:worker-error',
      code: 'LOCATION_MAINTENANCE_ERROR',
      metadata: { message: err.message.slice(0, 200) },
    });
  });
  await scheduleLocationMaintenance();
  console.info('Location maintenance worker scheduled');
  return { close: () => worker.close() };
};
