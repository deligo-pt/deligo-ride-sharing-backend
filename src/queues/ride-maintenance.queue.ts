import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';

export const RIDE_MAINTENANCE_QUEUE_NAME = 'ride-maintenance';
export const RIDE_MAINTENANCE_SCHEDULER_ID = 'ride-maintenance-schedule';
/** Every minute: dispatch expiry is minute-granular and outbox retries should recover promptly. */
export const RIDE_MAINTENANCE_CRON = '* * * * *';

export const rideMaintenanceQueue = new Queue(RIDE_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 60 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

/** Registered under a fixed scheduler id, so server and worker restarts keep exactly one schedule. */
export async function scheduleRideMaintenance(): Promise<void> {
  await rideMaintenanceQueue.upsertJobScheduler(
    RIDE_MAINTENANCE_SCHEDULER_ID,
    { pattern: RIDE_MAINTENANCE_CRON },
    { name: 'ride-maintenance' },
  );
}
