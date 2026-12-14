import { Prisma, type RideEventType } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import {
  RIDE_OUTBOX_FAILED_REQUEUE_MS,
  RIDE_OUTBOX_MAX_ATTEMPTS,
  RIDE_OUTBOX_RETRY_BASE_MS,
  RIDE_OUTBOX_RETRY_MAX_MS,
} from './ride.constant';
import { RideMetrics, logRide } from './ride.observability';

/**
 * Part 13 §17.4 — transactional outbox.
 *
 * A domain event is inserted in the same transaction as the state change, so a committed Ride can
 * never lose its event and a rolled-back Ride can never publish one. The unique idempotencyKey
 * makes a repeated transition (duplicate completion, retried cancellation) a no-op.
 *
 * Consumers (Dispatch, Payments, Earnings, Notifications) read `ride_event_outbox` by eventType.
 * `flushRideEvents` marks a row PUBLISHED only after a configured transport succeeds. A missing
 * transport leaves it PENDING with an explanatory lastError; failures are retryable and observable.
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
  lastError?: string | null;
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

export const RIDE_EVENT_TRANSPORT_MISSING = 'RIDE_EVENT_TRANSPORT_NOT_CONFIGURED';

/** Exponential backoff, capped so a long outage does not push recovery hours away. */
const retryDelayMs = (attempts: number): number =>
  Math.min(RIDE_OUTBOX_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RIDE_OUTBOX_RETRY_MAX_MS);

/**
 * Publishes every retryable event for a Ride. Never throws: the Ride state is already committed and
 * a delivery failure must not undo it.
 *
 * A missing transport is NOT a successful delivery: the row stays PENDING with an explanatory
 * lastError. Transport failures are retried with backoff and become FAILED after the attempt limit;
 * `requeueFailedRideEvents` recovers them after the cooldown.
 */
export const flushRideEvents = async (rideId: string): Promise<void> => {
  const now = new Date();
  const events = await prisma.rideEventOutbox.findMany({
    where: {
      rideId,
      availableAt: { lte: now },
      OR: [
        { status: 'PENDING' },
        { status: 'FAILED', attempts: { lt: RIDE_OUTBOX_MAX_ATTEMPTS } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      rideId: true,
      eventType: true,
      idempotencyKey: true,
      payload: true,
      attempts: true,
      lastError: true,
    },
  });

  for (const event of events) {
    if (!transport) {
      if (event.lastError !== RIDE_EVENT_TRANSPORT_MISSING) {
        await prisma.rideEventOutbox
          .update({
            where: { id: event.id },
            data: { lastError: RIDE_EVENT_TRANSPORT_MISSING },
          })
          .catch(() => undefined);
        logRide('warn', {
          operation: 'publish_event',
          rideId,
          eventId: event.id,
          code: RIDE_EVENT_TRANSPORT_MISSING,
          metadata: { eventType: event.eventType },
        });
      }
      continue;
    }

    try {
      await transport(event);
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
      const failed = attempts >= RIDE_OUTBOX_MAX_ATTEMPTS;
      await prisma.rideEventOutbox
        .update({
          where: { id: event.id },
          data: {
            status: failed ? 'FAILED' : 'PENDING',
            attempts,
            availableAt: new Date(
              Date.now() + (failed ? RIDE_OUTBOX_FAILED_REQUEUE_MS : retryDelayMs(attempts)),
            ),
            lastError: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
          },
        })
        .catch(() => undefined);
      logRide('error', {
        operation: 'publish_event',
        rideId,
        eventId: event.id,
        code: 'OUTBOX_PUBLISH_FAILED',
        metadata: { eventType: event.eventType, attempts, failed },
      });
    }
  }
};

/** Retry hook for a worker/cron. Returns how many Rides had retryable rows attempted. */
export const flushPendingRideEvents = async (limit = 100): Promise<number> => {
  const rows = await prisma.rideEventOutbox.findMany({
    where: {
      availableAt: { lte: new Date() },
      OR: [
        { status: 'PENDING' },
        { status: 'FAILED', attempts: { lt: RIDE_OUTBOX_MAX_ATTEMPTS } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { rideId: true },
  });
  const rideIds = [...new Set(rows.map((row) => row.rideId))];
  for (const rideId of rideIds) await flushRideEvents(rideId);
  return rideIds.length;
};

/**
 * Recovery after the retry limit: a FAILED row whose cooldown has elapsed becomes PENDING again
 * with a fresh attempt budget, so an event is not permanently stranded after an outage.
 */
export const requeueFailedRideEvents = async (
  limit = 100,
  options: { now?: Date } = {},
): Promise<number> => {
  const now = options.now ?? new Date();
  const rows = await prisma.rideEventOutbox.findMany({
    where: { status: 'FAILED', availableAt: { lte: now } },
    orderBy: { availableAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  if (rows.length === 0) return 0;

  const result = await prisma.rideEventOutbox.updateMany({
    // Re-check FAILED in the write so a row another worker published/requeued in between is not
    // dragged back to PENDING and delivered again.
    where: { id: { in: rows.map((row) => row.id) }, status: 'FAILED' },
    data: { status: 'PENDING', attempts: 0, availableAt: now },
  });
  logRide('warn', {
    operation: 'outbox:requeue',
    code: 'OUTBOX_REQUEUED',
    metadata: { count: result.count },
  });
  return result.count;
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
