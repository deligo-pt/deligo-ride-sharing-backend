import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const PAYMENT_MAINTENANCE_QUEUE_NAME = 'payment-maintenance';
export const PAYMENT_MAINTENANCE_SCHEDULER_ID = 'payment-maintenance-schedule';

export const paymentMaintenanceQueue = new Queue(PAYMENT_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

export async function schedulePaymentMaintenance(): Promise<void> {
  const everyMs = Math.max(5, config.payment.maintenanceIntervalSeconds) * 1_000;
  await paymentMaintenanceQueue.upsertJobScheduler(
    PAYMENT_MAINTENANCE_SCHEDULER_ID,
    { every: everyMs },
    { name: 'payment-maintenance' },
  );
}
