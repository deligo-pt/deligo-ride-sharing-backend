import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const CANCELLATION_REFUND_MAINTENANCE_QUEUE_NAME = 'cancellation-refund-maintenance';

const cancellationRefundMaintenanceQueue = new Queue(CANCELLATION_REFUND_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

export async function scheduleCancellationRefundMaintenance(): Promise<void> {
  await cancellationRefundMaintenanceQueue.upsertJobScheduler(
    'cancellation-refund-maintenance-schedule',
    { every: config.cancellationRefund.maintenanceIntervalSeconds * 1_000 },
    { name: 'cancellation-refund-maintenance' },
  );
}
