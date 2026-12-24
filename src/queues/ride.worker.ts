import { createWorker } from '../infrastructure/queue/worker.factory';
import { processScheduledRide, type ScheduledRideOutcome } from './ride.processor';
import { RIDE_QUEUE_NAME, bullmqConnection, type ScheduledRideJobData } from './ride.queue';

export const startRideWorker = (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker<ScheduledRideJobData, ScheduledRideOutcome>(
    RIDE_QUEUE_NAME,
    (job) => processScheduledRide(job),
    { connection: bullmqConnection, concurrency: 5 },
  );
  worker.on('completed', (job) => {
    console.info(`[RideWorker] Job ${job.id} completed successfully.`);
  });
  worker.on('error', (err) => {
    console.error('[RideWorker] Worker error:', err.message);
  });
  console.info('[RideWorker] Worker started and listening on queue:', RIDE_QUEUE_NAME);
  return Promise.resolve({ close: () => worker.close() });
};
