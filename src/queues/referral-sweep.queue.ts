import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';

export const REFERRAL_SWEEP_QUEUE_NAME = 'referral-sweep';
export const REFERRAL_SWEEP_SCHEDULER_ID = 'referral-sweep-schedule';
export const REFERRAL_SWEEP_CRON = '*/10 * * * *';

export const referralSweepQueue = new Queue(REFERRAL_SWEEP_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 86_400, count: 50 },
    removeOnFail: { age: 7 * 86_400, count: 100 },
  },
});

export async function scheduleReferralSweep(): Promise<void> {
  await referralSweepQueue.upsertJobScheduler(
    REFERRAL_SWEEP_SCHEDULER_ID,
    { pattern: REFERRAL_SWEEP_CRON },
    { name: 'referral-sweep' },
  );
}
