import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';

export const ELIGIBILITY_SWEEP_QUEUE_NAME = 'eligibility-sweep';
export const ELIGIBILITY_SWEEP_SCHEDULER_ID = 'eligibility-sweep-schedule';
/** Hourly: the longest a time-based expiry goes unrecorded when nothing else looks at the Driver. */
export const ELIGIBILITY_SWEEP_CRON = '0 * * * *';

export const eligibilitySweepQueue = new Queue(ELIGIBILITY_SWEEP_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 7 * 86_400, count: 50 },
    removeOnFail: { age: 30 * 86_400, count: 100 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 30_000 },
  },
});

/** Registered under a fixed scheduler id, so every server and worker start keeps one schedule. */
export async function scheduleEligibilitySweep(): Promise<void> {
  await eligibilitySweepQueue.upsertJobScheduler(
    ELIGIBILITY_SWEEP_SCHEDULER_ID,
    { pattern: ELIGIBILITY_SWEEP_CRON },
    { name: 'eligibility-sweep' },
  );
}
