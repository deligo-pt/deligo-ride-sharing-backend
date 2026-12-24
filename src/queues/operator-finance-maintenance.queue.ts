import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';
import { config } from '../config';

export const OPERATOR_FINANCE_MAINTENANCE_QUEUE_NAME = 'operator-finance-maintenance';

const operatorFinanceMaintenanceQueue = new Queue(OPERATOR_FINANCE_MAINTENANCE_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 3_600, count: 120 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

export async function scheduleOperatorFinanceMaintenance(): Promise<void> {
  await operatorFinanceMaintenanceQueue.upsertJobScheduler(
    'operator-finance-maintenance-schedule',
    { every: config.operatorFinance.maintenanceIntervalSeconds * 1_000 },
    { name: 'operator-finance-maintenance' },
  );
}
