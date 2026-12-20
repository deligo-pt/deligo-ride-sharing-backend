import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const WALLET_MAINTENANCE_QUEUE_NAME = 'wallet-maintenance';
export const WALLET_MAINTENANCE_SCHEDULER_ID = 'wallet-maintenance-schedule';

export const walletMaintenanceQueue = new Queue(WALLET_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

export async function scheduleWalletMaintenance(): Promise<void> {
  const everyMs = Math.max(5, config.wallet.maintenanceIntervalSeconds) * 1_000;
  await walletMaintenanceQueue.upsertJobScheduler(
    WALLET_MAINTENANCE_SCHEDULER_ID,
    { every: everyMs },
    { name: 'wallet-maintenance' },
  );
}
