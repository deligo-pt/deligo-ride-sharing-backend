import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const DISPATCH_MAINTENANCE_QUEUE_NAME = 'dispatch-maintenance';
export const DISPATCH_MAINTENANCE_SCHEDULER_ID = 'dispatch-maintenance-schedule';

export const dispatchMaintenanceQueue = new Queue(DISPATCH_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

/** Registered under a fixed scheduler id, so restarts keep exactly one schedule. */
export async function scheduleDispatchMaintenance(): Promise<void> {
  const everyMs = Math.max(1, config.dispatch.maintenanceIntervalSeconds) * 1_000;
  await dispatchMaintenanceQueue.upsertJobScheduler(
    DISPATCH_MAINTENANCE_SCHEDULER_ID,
    { every: everyMs },
    { name: 'dispatch-maintenance' },
  );
}
