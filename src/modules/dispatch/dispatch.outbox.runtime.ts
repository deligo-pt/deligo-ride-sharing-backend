import { redis } from '../../utils/redis';
import { setRideEventTransport } from '../ride/ride.events';
import { setDispatchEventTransport, type DispatchOutboxRow } from './dispatch.events';
import { consumeRideDomainEvent } from './dispatch.event-consumer';

const DISPATCH_STREAM = 'deligo:dispatch-events';
const STREAM_MAX_LENGTH = 100_000;

export const publishDispatchEventToStream = async (event: DispatchOutboxRow): Promise<void> => {
  await redis.xadd(
    DISPATCH_STREAM,
    'MAXLEN',
    '~',
    STREAM_MAX_LENGTH,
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
