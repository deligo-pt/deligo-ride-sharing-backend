import { Prisma, type RideEventType } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { RideMetrics, logRide } from './ride.observability';

/**
 * Part 13 §17.4 — transactional outbox.
 *
 * A domain event is inserted in the same transaction as the state change, so a committed Ride can
 * never lose its event and a rolled-back Ride can never publish one. The unique idempotencyKey
 * makes a repeated transition (duplicate completion, retried cancellation) a no-op.
 *
 * Consumers (Dispatch, Payments, Earnings, Notifications) read `ride_event_outbox` by eventType.
 * `flushRideEvents` marks the rows PUBLISHED after the in-process transports have run; failures
 * are retryable and observable.
 */

type Db = TransactionClient | typeof prisma;

export interface RideEventInput {
  rideId: string;
  eventType: RideEventType;
  payload: Prisma.InputJsonValue;
  /** Defaults to `${eventType}:${rideId}`, which is correct for one-shot lifecycle events. */
  idempotencyKey?: string;
}

export const rideEventKey = (eventType: RideEventType, rideId: string, suffix?: string): string =>
  `${eventType}:${rideId}${suffix ? `:${suffix}` : ''}`;

/** Returns true when a new row was inserted, false when the event already existed. */
export const enqueueRideEvent = async (db: Db, input: RideEventInput): Promise<boolean> => {
  const idempotencyKey = input.idempotencyKey ?? rideEventKey(input.eventType, input.rideId);
  try {
    await db.rideEventOutbox.create({
      data: {
        rideId: input.rideId,
        eventType: input.eventType,
        idempotencyKey,
        payload: input.payload,
      },
    });
    return true;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
    throw err;
  }
};

export interface RideOutboxRow {
  id: string;
  rideId: string;
  eventType: RideEventType;
  idempotencyKey: string;
  payload: Prisma.JsonValue;
  attempts: number;
}

/**
 * In-process transport. This module does not own notification delivery; it emits the event to the
 * Ride room through the transport hook that the service supplies. A missing hook is not an error:
 * the row stays durable for an external consumer.
 */
export type RideEventTransport = (event: RideOutboxRow) => Promise<void> | void;

let transport: RideEventTransport | null = null;

export const setRideEventTransport = (next: RideEventTransport | null): void => {
  transport = next;
};

const MAX_INLINE_ATTEMPTS = 3;

/**
 * Publishes every PENDING event for a Ride. Never throws: the Ride state is already committed and
 * a delivery failure must not undo it. Failed rows remain FAILED with attempts/lastError for a
 * scheduled retry (see flushPendingRideEvents).
 */
export const flushRideEvents = async (rideId: string): Promise<void> => {
  const events = await prisma.rideEventOutbox.findMany({
    where: { rideId, status: 'PENDING', availableAt: { lte: new Date() } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      rideId: true,
      eventType: true,
      idempotencyKey: true,
      payload: true,
      attempts: true,
    },
  });

  for (const event of events) {
    try {
      if (transport) await transport(event);
      await prisma.rideEventOutbox.update({
        where: { id: event.id },
        data: { status: 'PUBLISHED', publishedAt: new Date(), attempts: { increment: 1 } },
      });
      logRide('info', {
        operation: 'publish_event',
        rideId,
        eventId: event.id,
        newStatus: event.eventType,
      });
    } catch (err) {
      RideMetrics.increment('outboxPublishingFailures');
      RideMetrics.increment('downstreamFailures');
      const attempts = event.attempts + 1;
      await prisma.rideEventOutbox
        .update({
          where: { id: event.id },
          data: {
            status: attempts >= MAX_INLINE_ATTEMPTS ? 'FAILED' : 'PENDING',
            attempts,
            lastError: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
          },
        })
        .catch(() => undefined);
      logRide('error', {
        operation: 'publish_event',
        rideId,
        eventId: event.id,
        code: 'OUTBOX_PUBLISH_FAILED',
        metadata: { eventType: event.eventType },
      });
    }
  }
};

/** Retry hook for a worker/cron. Returns how many rows were attempted. */
export const flushPendingRideEvents = async (limit = 100): Promise<number> => {
  const rows = await prisma.rideEventOutbox.findMany({
    where: {
      status: { in: ['PENDING', 'FAILED'] },
      availableAt: { lte: new Date() },
      attempts: { lt: MAX_INLINE_ATTEMPTS },
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { rideId: true },
  });
  const rideIds = [...new Set(rows.map((row) => row.rideId))];
  for (const rideId of rideIds) await flushRideEvents(rideId);
  return rideIds.length;
};

export const getRideEvents = async (rideId: string) =>
  prisma.rideEventOutbox.findMany({
    where: { rideId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      eventType: true,
      status: true,
      attempts: true,
      publishedAt: true,
      createdAt: true,
    },
  });
