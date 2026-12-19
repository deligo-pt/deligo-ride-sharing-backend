import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const PRICING_MAINTENANCE_QUEUE_NAME = 'pricing-maintenance';
export const PRICING_MAINTENANCE_SCHEDULER_ID = 'pricing-maintenance-schedule';

export const pricingMaintenanceQueue = new Queue(PRICING_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

export async function schedulePricingMaintenance(): Promise<void> {
  const everyMs = Math.max(5, config.pricing.maintenanceIntervalSeconds) * 1_000;
  await pricingMaintenanceQueue.upsertJobScheduler(
    PRICING_MAINTENANCE_SCHEDULER_ID,
    { every: everyMs },
    { name: 'pricing-maintenance' },
  );
}
