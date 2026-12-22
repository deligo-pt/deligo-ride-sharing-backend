import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const DRIVER_EARNINGS_MAINTENANCE_QUEUE_NAME = 'driver-earnings-maintenance';

const driverEarningsMaintenanceQueue = new Queue(DRIVER_EARNINGS_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

export async function scheduleDriverEarningsMaintenance(): Promise<void> {
  await driverEarningsMaintenanceQueue.upsertJobScheduler(
    'driver-earnings-maintenance-schedule',
    { every: config.driverEarnings.maintenanceIntervalSeconds * 1_000 },
    { name: 'driver-earnings-maintenance' },
  );
}
