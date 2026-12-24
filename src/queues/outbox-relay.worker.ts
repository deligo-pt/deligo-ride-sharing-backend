import { createWorker } from '../infrastructure/queue/worker.factory';
import { relayOutboxEvents } from '../modules/events/outbox.relay';
import { registerDomainEventSubscribers } from '../modules/events/subscribers';
import { OUTBOX_RELAY_QUEUE_NAME, scheduleOutboxRelay } from './outbox-relay.queue';
import { bullmqConnection } from './ride.queue';

export const startOutboxRelayWorker = async (): Promise<{ close: () => Promise<void> }> => {
  registerDomainEventSubscribers();
  const worker = createWorker(OUTBOX_RELAY_QUEUE_NAME, () => relayOutboxEvents(), {
    connection: bullmqConnection,
    concurrency: 1,
  });

  worker.on('failed', (job, err) => {
    console.error(`[OutboxRelay] job ${job?.id ?? 'unknown'} failed:`, err.message);
  });
  worker.on('error', (err) => {
    console.error('[OutboxRelay] worker error:', err.message);
  });

  await scheduleOutboxRelay();
  console.info('Outbox relay worker scheduled');
  return { close: () => worker.close() };
};
