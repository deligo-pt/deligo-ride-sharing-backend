import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';

export const APPROVAL_EXPIRY_QUEUE_NAME = 'approval-maintenance';
export const APPROVAL_EXPIRY_JOB_NAME = 'admin.approval.expire';
export const APPROVAL_EXPIRY_SCHEDULER_ID = 'admin.approval.expire-schedule';
const EVERY_MS = 5 * 60_000;

export const approvalExpiryQueue = new Queue(APPROVAL_EXPIRY_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: { age: 86_400, count: 100 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
  },
});

/** Registered under a fixed scheduler id, so restarts keep exactly one schedule. */
export async function scheduleApprovalExpiry(): Promise<void> {
  await approvalExpiryQueue.upsertJobScheduler(
    APPROVAL_EXPIRY_SCHEDULER_ID,
    { every: EVERY_MS },
    { name: APPROVAL_EXPIRY_JOB_NAME },
  );
}
