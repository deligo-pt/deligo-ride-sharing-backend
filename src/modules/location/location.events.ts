import prisma, { type TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { logLocation } from './location.observability';

export interface LocationDomainEventInput {
  eventName:
    | 'location.updated'
    | 'driver.location.stale'
    | 'driver.location.invalid'
    | 'driver.location.suspicious'
    | 'driver.tracking.started'
    | 'driver.tracking.stopped'
    | 'ride.tracking.started'
    | 'ride.tracking.completed'
    | 'ride.tracking.revoked'
    | 'location.geofence.entered'
    | 'location.geofence.exited';
  aggregateType: 'DRIVER' | 'RIDE' | 'GEOFENCE' | 'LOCATION';
  aggregateId: string;
  payload: Record<string, string | number | boolean | null>;
  actorType?: string;
  actorId?: string | null;
  correlationId?: string | null;
  tx?: TransactionClient;
}

/**
 * Publishes a Part 15 internal system event through the existing platform transactional outbox.
 * Payloads carry identifiers and codes only; coordinates are never written to the event payload.
 */
export const publishLocationEvent = async (input: LocationDomainEventInput): Promise<void> => {
  const executor = input.tx ?? prisma;
  try {
    await enqueueOutboxEvent(executor, {
      eventName: input.eventName,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      payload: input.payload,
      actorType: input.actorType,
      actorId: input.actorId,
      correlationId: input.correlationId ?? null,
    });
  } catch (err) {
    logLocation('warn', {
      operation: `event:${input.eventName}`,
      rideId: input.aggregateType === 'RIDE' ? input.aggregateId : null,
      driverId: input.aggregateType === 'DRIVER' ? input.aggregateId : null,
      code: 'LOCATION_EVENT_ENQUEUE_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }
};
