import { Worker } from 'bullmq';
import { RIDE_QUEUE_NAME, ScheduledRideJobData, bullmqConnection } from './ride.queue';
import { processScheduledRide } from './ride.processor';

export const rideWorker = new Worker<ScheduledRideJobData>(
  RIDE_QUEUE_NAME,
  (job) => processScheduledRide(job),
  {
    connection: bullmqConnection,
    concurrency: 5,
  },
);

rideWorker.on('completed', (job) => {
  console.info(`[RideWorker] Job ${job.id} completed successfully.`);
});

rideWorker.on('failed', (job, err) => {
  console.error(`[RideWorker] Job ${job?.id} failed:`, err.message);
});

rideWorker.on('error', (err) => {
  console.error('[RideWorker] Worker error:', err.message);
});

console.info('[RideWorker] Worker started and listening on queue:', RIDE_QUEUE_NAME);
