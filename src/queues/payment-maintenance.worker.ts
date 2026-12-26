import { createWorker } from '../infrastructure/queue/worker.factory';
import { runPaymentMaintenance } from '../modules/payment/payment.maintenance.service';
import { PaymentMetrics, logPayment } from '../modules/payment/payment.observability';
import {
  PAYMENT_MAINTENANCE_QUEUE_NAME,
  schedulePaymentMaintenance,
} from './payment-maintenance.queue';
import { bullmqConnection } from './ride.queue';

export const startPaymentMaintenanceWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    PAYMENT_MAINTENANCE_QUEUE_NAME,
    async () => {
      try {
        const result = await runPaymentMaintenance();
        if (Object.values(result).some((value) => value > 0)) {
          logPayment('info', {
            operation: 'maintenance:cycle',
            metadata: result as unknown as Record<string, unknown>,
          });
        }
      } catch (err) {
        PaymentMetrics.increment('backgroundJobFailures');
        logPayment('error', {
          operation: 'maintenance:cycle',
          code: 'PAYMENT_MAINTENANCE_ERROR',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
        throw err;
      }
    },
    { connection: bullmqConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => {
    logPayment('warn', {
      operation: 'maintenance:worker-failed',
      code: 'PAYMENT_MAINTENANCE_ERROR',
      metadata: { jobId: job?.id ?? 'unknown', message: err.message.slice(0, 200) },
    });
  });
  worker.on('error', (err) => {
    logPayment('warn', {
      operation: 'maintenance:worker-error',
      code: 'PAYMENT_MAINTENANCE_ERROR',
      metadata: { message: err.message.slice(0, 200) },
    });
  });
  await schedulePaymentMaintenance();
  console.info('Payment maintenance worker scheduled');
  return { close: () => worker.close() };
};
