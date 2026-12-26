import { createWorker } from '../infrastructure/queue/worker.factory';
import { runPricingMaintenance } from '../modules/pricing/pricing.maintenance.service';
import { PricingMetrics, logPricing } from '../modules/pricing/pricing.observability';
import {
  PRICING_MAINTENANCE_QUEUE_NAME,
  schedulePricingMaintenance,
} from './pricing-maintenance.queue';
import { bullmqConnection } from './ride.queue';

export const startPricingMaintenanceWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    PRICING_MAINTENANCE_QUEUE_NAME,
    async () => {
      try {
        const result = await runPricingMaintenance();
        if (
          result.quotesExpired > 0 ||
          result.scheduledConfigsActivated > 0 ||
          result.scheduledConfigsFailed > 0 ||
          result.recoveredFinalFares > 0 ||
          result.recoveryAttempts > 0 ||
          result.adjustmentsRepaired > 0 ||
          result.reconciliationIssuesCreated > 0 ||
          result.workerErrors > 0
        ) {
          logPricing('info', {
            operation: 'maintenance:cycle',
            metadata: result as unknown as Record<string, unknown>,
          });
        }
      } catch (err) {
        PricingMetrics.increment('backgroundJobFailures');
        logPricing('error', {
          operation: 'maintenance:cycle',
          code: 'PRICING_MAINTENANCE_ERROR',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
        throw err;
      }
    },
    { connection: bullmqConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => {
    logPricing('warn', {
      operation: 'maintenance:worker-failed',
      code: 'PRICING_MAINTENANCE_ERROR',
      metadata: { jobId: job?.id ?? 'unknown', message: err.message.slice(0, 200) },
    });
  });
  worker.on('error', (err) => {
    logPricing('warn', {
      operation: 'maintenance:worker-error',
      code: 'PRICING_MAINTENANCE_ERROR',
      metadata: { message: err.message.slice(0, 200) },
    });
  });
  await schedulePricingMaintenance();
  console.info('Pricing maintenance worker scheduled');
  return { close: () => worker.close() };
};
