import { Worker } from 'bullmq';
import { ReferralService } from '../modules/referral/referral.service';
import { REFERRAL_SWEEP_QUEUE_NAME, scheduleReferralSweep } from './referral-sweep.queue';
import { bullmqConnection } from './ride.queue';

/**
 * Expires referrals past their window and pays the ones that qualified but were never paid. Safe to
 * run on several instances at once: the sweep only takes row locks and every payout is idempotent.
 */
export const startReferralSweepWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = new Worker(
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
