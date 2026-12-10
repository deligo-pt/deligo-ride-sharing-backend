import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';

export const REFERRAL_SWEEP_QUEUE_NAME = 'referral-sweep';
export const REFERRAL_SWEEP_SCHEDULER_ID = 'referral-sweep-schedule';
/** Every 10 minutes: also the longest an unpaid reward waits after a crash. */
export const REFERRAL_SWEEP_CRON = '*/10 * * * *';

export const referralSweepQueue = new Queue(REFERRAL_SWEEP_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 86_400, count: 50 },
    removeOnFail: { age: 7 * 86_400, count: 100 },
  },
});

/**
 * Registers the repeatable sweep under a fixed scheduler id, so calling it from every server and
 * worker start keeps exactly one schedule.
 */
export async function scheduleReferralSweep(): Promise<void> {
  await referralSweepQueue.upsertJobScheduler(
    REFERRAL_SWEEP_SCHEDULER_ID,
    { pattern: REFERRAL_SWEEP_CRON },
    { name: 'referral-sweep' },
  );
}
