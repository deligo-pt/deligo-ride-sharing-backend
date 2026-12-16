import type { DispatchEventType, Prisma, RideEventType } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';

/**
 * Ride and dispatch events as the Platform Event Catalogue names them (ADR-004). The Ride and
 * Dispatch modules keep their own outboxes as work queues for their in-process consumers; each row
 * they add is mirrored here, in the same transaction, as the platform domain event.
 *
 * A payload is built from ids and codes only. Free text (reasons, notes) stays in the module.
 */

type Db = TransactionClient | typeof prisma;

/** `RIDE_DRIVER_ARRIVING` has no catalogue name, so it is not a domain event. */
export const RIDE_EVENT_NAMES: Partial<Record<RideEventType, string>> = {
  RIDE_REQUESTED: 'ride.requested',
  RIDE_SEARCH_STARTED: 'ride.search.started',
  RIDE_DRIVER_ASSIGNED: 'ride.driver.assigned',
  RIDE_DRIVER_REASSIGNED: 'ride.driver.reassigned',
  RIDE_DRIVER_ARRIVED: 'ride.driver.arrived',
  RIDE_STARTED: 'ride.started',
  RIDE_COMPLETED: 'ride.completed',
  RIDE_CANCELLED: 'ride.cancelled',
  RIDE_NO_DRIVER_FOUND: 'ride.no_driver_found',
  RIDE_EXPIRED: 'ride.expired',
};

/** `DRIVER_ELIGIBILITY_CHANGED` belongs to Part 9, which publishes `driver.eligibility.changed`. */
export const DISPATCH_EVENT_NAMES: Partial<Record<DispatchEventType, string>> = {
  DISPATCH_STARTED: 'dispatch.started',
  DRIVER_OFFER_CREATED: 'dispatch.offer.created',
  DRIVER_OFFER_SENT: 'dispatch.offer.sent',
  DRIVER_OFFER_ACCEPTED: 'dispatch.offer.accepted',
  DRIVER_OFFER_REJECTED: 'dispatch.offer.rejected',
  DRIVER_OFFER_EXPIRED: 'dispatch.offer.expired',
  DRIVER_OFFER_WITHDRAWN: 'dispatch.offer.withdrawn',
  DISPATCH_FAILED: 'dispatch.failed',
  DISPATCH_RESTARTED: 'dispatch.restarted',
  DRIVER_AVAILABILITY_CHANGED: 'driver.availability.changed',
};

/** Values a ride payload may pass on: codes, ids, references and timestamps. */
const RIDE_PAYLOAD_KEYS = [
  'rideReference',
  'previousStatus',
  'actorType',
  'terminationType',
  'cancelledByRole',
  'cancellationFeeReference',
  'refundRequested',
  'startedAt',
  'completedAt',
] as const;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export const publishRideDomainEvent = async (
  db: Db,
  event: { rideId: string; eventType: RideEventType; payload: Prisma.InputJsonValue },
): Promise<void> => {
  const eventName = RIDE_EVENT_NAMES[event.eventType];
  if (!eventName) return;

  const ride = await db.ride.findUnique({
    where: { id: event.rideId },
    select: { customerId: true, driverProfileId: true, operatorId: true, status: true },
  });
  if (!ride) return;

  const source = (event.payload ?? {}) as Record<string, unknown>;
  const payload: Record<string, Prisma.InputJsonValue | null> = {
    rideId: event.rideId,
    customerId: ride.customerId,
    driverId: ride.driverProfileId,
    operatorId: ride.operatorId,
    status: ride.status,
  };
  for (const key of RIDE_PAYLOAD_KEYS) {
    const value = source[key];
    if (value !== undefined && value !== null) payload[key] = value;
  }
  if (source.previousDriverProfileId) {
    payload.previousDriverId = text(source.previousDriverProfileId);
  }

  await enqueueOutboxEvent(db, {
    eventName,
    aggregateType: 'RIDE',
    aggregateId: event.rideId,
    actorType: text(source.actorType) ?? text(source.cancelledByRole) ?? undefined,
    actorId: text(source.cancelledBy),
    payload,
  });
};

export const publishDispatchDomainEvent = async (
  db: Db,
  event: {
    eventType: DispatchEventType;
    rideId?: string | null;
    sessionId?: string | null;
    offerId?: string | null;
    driverProfileId?: string | null;
    correlationId?: string | null;
  },
): Promise<void> => {
  const eventName = DISPATCH_EVENT_NAMES[event.eventType];
  if (!eventName) return;

  const aboutDriver = eventName === 'driver.availability.changed';
  await enqueueOutboxEvent(db, {
    eventName,
    aggregateType: aboutDriver ? 'DRIVER' : 'RIDE',
    aggregateId: (aboutDriver ? event.driverProfileId : event.rideId) ?? 'unknown',
    correlationId: event.correlationId,
    payload: {
      rideId: event.rideId ?? null,
      sessionId: event.sessionId ?? null,
      offerId: event.offerId ?? null,
      driverId: event.driverProfileId ?? null,
    },
  });
};
