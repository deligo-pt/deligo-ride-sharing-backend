import { createWorker } from '../infrastructure/queue/worker.factory';
import { CancellationRefundMaintenanceService } from '../modules/cancellation-refund/cancellation-refund.maintenance.service';
import {
  CANCELLATION_REFUND_MAINTENANCE_QUEUE_NAME,
  scheduleCancellationRefundMaintenance,
} from './cancellation-refund-maintenance.queue';
import { bullmqConnection } from './ride.queue';

const message = (err: unknown): string =>
  err instanceof Error ? err.message.slice(0, 200) : 'unknown';

export const startCancellationRefundMaintenanceWorker = async (): Promise<{
  close: () => Promise<void>;
}> => {
  const worker = createWorker(
    CANCELLATION_REFUND_MAINTENANCE_QUEUE_NAME,
    async () => {
      const result = await CancellationRefundMaintenanceService.run();
      if (result && Object.values(result).some((value) => value > 0)) {
        console.info('[cancellation-refund] maintenance cycle', JSON.stringify(result));
      }
    },
    { connection: bullmqConnection, concurrency: 1, lockDuration: 120_000 },
  );
  worker.on('failed', (job, err) => {
    console.warn(
      '[cancellation-refund] maintenance job failed',
      job?.id ?? 'unknown',
      message(err),
    );
  });
  worker.on('error', (err) => {
    console.warn('[cancellation-refund] maintenance worker error', message(err));
  });
  await scheduleCancellationRefundMaintenance();
  console.info('Cancellation and refund maintenance worker scheduled');
  return { close: () => worker.close() };
};
