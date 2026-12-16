import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';

export const OUTBOX_RELAY_QUEUE_NAME = 'outbox-relay';
export const OUTBOX_RELAY_SCHEDULER_ID = 'outbox-relay-schedule';
const RELAY_EVERY_MS = 2_000;

export const outboxRelayQueue = new Queue(OUTBOX_RELAY_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 600, count: 100 },
    removeOnFail: { age: 7 * 86_400, count: 200 },
  },
});

/** Registered under a fixed scheduler id, so restarts keep exactly one schedule. */
export async function scheduleOutboxRelay(): Promise<void> {
  await outboxRelayQueue.upsertJobScheduler(
    OUTBOX_RELAY_SCHEDULER_ID,
    { every: RELAY_EVERY_MS },
    { name: 'outbox-relay' },
  );
}
