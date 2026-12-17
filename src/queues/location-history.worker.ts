import { Worker } from 'bullmq';
import prisma from '../config/db';
import { LocationHistoryService } from '../modules/location/location.history.service';
import { logLocation } from '../modules/location/location.observability';
import { bullmqConnection } from './ride.queue';
import {
  LOCATION_HISTORY_QUEUE_NAME,
  type LocationHistoryRetryJob,
} from './location-history.queue';

export const startLocationHistoryWorker = (): Promise<{ close: () => Promise<void> }> => {
  const worker = new Worker<LocationHistoryRetryJob>(
    LOCATION_HISTORY_QUEUE_NAME,
    async (job) => {
      const data = job.data;
      // The retry path re-uses the same dedupe key. If the row has since been written the
      // createMany(skipDuplicates) is a no-op.
      try {
        await prisma.driverLocationHistory.createMany({
          data: [
            {
              driverProfileId: data.driverId,
              rideId: data.rideId,
              latitude: data.latitude,
              longitude: data.longitude,
              accuracy: data.accuracy,
              altitude: data.altitude,
              heading: data.heading,
              speed: data.speed,
              recordedAt: new Date(data.recordedAt),
              receivedAt: new Date(data.receivedAt),
              sequence: data.sequence,
              source: data.source as never,
              deviceId: data.deviceId,
              sessionId: data.sessionId,
              dedupeKey: LocationHistoryService.dedupeKeyForJob(data),
            },
          ],
          skipDuplicates: true,
        });
      } catch (err) {
        logLocation('warn', {
          operation: 'history:retry-job',
          driverId: data.driverId,
          rideId: data.rideId,
          code: 'LOCATION_HISTORY_WRITE_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
        throw err;
      }
    },
    { connection: bullmqConnection, concurrency: 2 },
  );
  worker.on('failed', (job, err) => {
    logLocation('warn', {
      operation: 'history:retry-worker',
      code: 'LOCATION_HISTORY_RETRY_FAILED',
      metadata: { jobId: job?.id ?? 'unknown', message: err.message.slice(0, 200) },
    });
  });
  worker.on('error', (err) => {
    logLocation('warn', {
      operation: 'history:worker-error',
      code: 'LOCATION_HISTORY_WORKER_ERROR',
      metadata: { message: err.message.slice(0, 200) },
    });
  });
  return Promise.resolve({ close: () => worker.close() });
};
