import { createWorker } from '../infrastructure/queue/worker.factory';
import { ReferralService } from '../modules/referral/referral.service';
import { REFERRAL_SWEEP_QUEUE_NAME, scheduleReferralSweep } from './referral-sweep.queue';
import { bullmqConnection } from './ride.queue';

export const startReferralSweepWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    REFERRAL_SWEEP_QUEUE_NAME,
    async () => {
      const result = await ReferralService.sweep();
      console.info(
        `[ReferralSweep] expired ${result.expired}, rewarded ${result.rewarded}, voided ${result.voided}, failed ${result.failed}${result.paymentsPaused ? ' (payments paused: program is off)' : ''}.`,
      );
    },
    { connection: bullmqConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => {
    console.error(`[ReferralSweep] job ${job?.id ?? 'unknown'} failed:`, err.message);
  });
  worker.on('error', (err) => {
    console.error('[ReferralSweep] worker error:', err.message);
  });

  await scheduleReferralSweep();
  console.info('🗓️ Referral sweep scheduled');
  return { close: () => worker.close() };
};
