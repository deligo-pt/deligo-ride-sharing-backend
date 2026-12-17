import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const LOCATION_MAINTENANCE_QUEUE_NAME = 'location-maintenance';
export const LOCATION_MAINTENANCE_SCHEDULER_ID = 'location-maintenance-schedule';

export const locationMaintenanceQueue = new Queue(LOCATION_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

export async function scheduleLocationMaintenance(): Promise<void> {
  const everyMs = Math.max(5, config.location.maintenanceIntervalSeconds) * 1_000;
  await locationMaintenanceQueue.upsertJobScheduler(
    LOCATION_MAINTENANCE_SCHEDULER_ID,
    { every: everyMs },
    { name: 'location-maintenance' },
  );
}
