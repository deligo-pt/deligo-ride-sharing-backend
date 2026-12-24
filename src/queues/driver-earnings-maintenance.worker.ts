import { createWorker } from '../infrastructure/queue/worker.factory';
import { EarningMaintenanceService } from '../modules/earning/earning.maintenance.service';
import {
  DRIVER_EARNINGS_MAINTENANCE_QUEUE_NAME,
  scheduleDriverEarningsMaintenance,
} from './driver-earnings-maintenance.queue';
import { bullmqConnection } from './ride.queue';

const message = (err: unknown): string =>
  err instanceof Error ? err.message.slice(0, 200) : 'unknown';

export const startDriverEarningsMaintenanceWorker = async (): Promise<{
  close: () => Promise<void>;
}> => {
  const worker = createWorker(
    DRIVER_EARNINGS_MAINTENANCE_QUEUE_NAME,
    async () => {
      const result = await EarningMaintenanceService.run();
      if (result && Object.values(result).some((value) => value > 0)) {
        console.info('[driver-earnings] maintenance cycle', JSON.stringify(result));
      }
    },
    { connection: bullmqConnection, concurrency: 1, lockDuration: 120_000 },
  );
  worker.on('failed', (job, err) => {
    console.warn('[driver-earnings] maintenance job failed', job?.id ?? 'unknown', message(err));
  });
  worker.on('error', (err) => {
    console.warn('[driver-earnings] maintenance worker error', message(err));
  });
  await scheduleDriverEarningsMaintenance();
  console.info('Driver earnings maintenance worker scheduled');
  return { close: () => worker.close() };
};
