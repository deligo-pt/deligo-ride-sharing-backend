import { createWorker } from '../infrastructure/queue/worker.factory';
import { OperatorFinanceMaintenanceService } from '../modules/operator-finance/operator-finance.maintenance.service';
import {
  OPERATOR_FINANCE_MAINTENANCE_QUEUE_NAME,
  scheduleOperatorFinanceMaintenance,
} from './operator-finance-maintenance.queue';
import { bullmqConnection } from './ride.queue';

const message = (err: unknown): string =>
  err instanceof Error ? err.message.slice(0, 200) : 'unknown';

export const startOperatorFinanceMaintenanceWorker = async (): Promise<{
  close: () => Promise<void>;
}> => {
  const worker = createWorker(
    OPERATOR_FINANCE_MAINTENANCE_QUEUE_NAME,
    async () => {
      const result = await OperatorFinanceMaintenanceService.run();
      if (result && Object.values(result).some((value) => value > 0)) {
        console.info('[operator-finance] maintenance cycle', JSON.stringify(result));
      }
    },
    { connection: bullmqConnection, concurrency: 1, lockDuration: 120_000 },
  );
  worker.on('failed', (job, err) => {
    console.warn('[operator-finance] maintenance job failed', job?.id ?? 'unknown', message(err));
  });
  worker.on('error', (err) => {
    console.warn('[operator-finance] maintenance worker error', message(err));
  });
  await scheduleOperatorFinanceMaintenance();
  console.info('Operator finance maintenance worker scheduled');
  return { close: () => worker.close() };
};
