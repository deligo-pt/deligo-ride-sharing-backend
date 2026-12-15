import { redis } from '../../utils/redis';
import { setRideEventTransport } from '../ride/ride.events';
import {
  setDispatchEventTransport,
  type DispatchOutboxRow,
} from './dispatch.events';
import { consumeRideDomainEvent } from './dispatch.event-consumer';

const DISPATCH_STREAM = 'deligo:dispatch-events';

/**
 * Production outbox transport: dispatch events are published to a Redis stream (actual transport
 * delivery). A failed XADD throws so the dispatcher keeps the row retryable and never marks it
 * PUBLISHED falsely.
 */
export const publishDispatchEventToStream = async (event: DispatchOutboxRow): Promise<void> => {
  await redis.xadd(
    DISPATCH_STREAM,
    '*',
    'eventId',
    event.eventId,
    'idempotencyKey',
    event.idempotencyKey,
    'eventType',
    event.eventType,
    'version',
    String(event.version),
    'rideId',
    event.rideId ?? '',
    'sessionId',
    event.sessionId ?? '',
    'offerId',
    event.offerId ?? '',
    'driverProfileId',
    event.driverProfileId ?? '',
    'correlationId',
    event.correlationId ?? '',
    'payload',
    JSON.stringify(event.payload),
  );
};

let registered = false;

/**
 * Registers the real transports for both transactional outboxes. Called once by the server and
 * dedicated worker bootstraps; tests may override transports to simulate outages.
 */
export const registerDomainEventTransports = (): void => {
  if (registered) return;
  registered = true;

  setRideEventTransport(async (event) => {
    await consumeRideDomainEvent(event);
  });
  setDispatchEventTransport(async (event) => {
    await publishDispatchEventToStream(event);
  });
};

export const resetDomainEventTransportsForTests = (): void => {
  registered = false;
  setRideEventTransport(null);
  setDispatchEventTransport(null);
};
