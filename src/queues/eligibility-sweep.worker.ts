import { createWorker } from '../infrastructure/queue/worker.factory';
import { EligibilitySweepService } from '../modules/eligibility/eligibility.sweep';
import { ELIGIBILITY_SWEEP_QUEUE_NAME, scheduleEligibilitySweep } from './eligibility-sweep.queue';
import { bullmqConnection } from './ride.queue';

export const startEligibilitySweepWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    ELIGIBILITY_SWEEP_QUEUE_NAME,
    async () => {
      const result = await EligibilitySweepService.run();
      console.info(
        `[EligibilitySweep] re-evaluated ${result.reevaluated} driver(s), expired overrides for ${result.overrideDrivers}.`,
      );
    },
    { connection: bullmqConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => {
    console.error(`[EligibilitySweep] job ${job?.id ?? 'unknown'} failed:`, err.message);
  });
  worker.on('error', (err) => {
    console.error('[EligibilitySweep] worker error:', err.message);
  });

  await scheduleEligibilitySweep();
  console.info('🗓️ Eligibility expiry sweep scheduled');
  return { close: () => worker.close() };
};
