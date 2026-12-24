import { Prisma, type OutboxEvent } from '@prisma/client';
import prisma from '../../config/db';
import { backgroundContext, runInContext } from '../../infrastructure/monitoring/execution-context';
import { outboxEvents } from '../../infrastructure/monitoring/metrics';
import { withSpan } from '../../infrastructure/monitoring/tracing';
import { redis } from '../../utils/redis';

/**
 * Publishes `outbox_events` (Platform Event Catalogue §3). Delivery is at-least-once: a row is
 * marked PUBLISHED only after every in-process subscriber and the transport succeeded, so every
 * consumer must be idempotent and de-duplicate on `eventId`. Order is not guaranteed once a row
 * has had to be retried.
 */

export const DOMAIN_EVENT_STREAM = 'deligo:domain-events';
const STREAM_MAX_LENGTH = 100_000;
const CLAIM_LEASE_SECONDS = 30;
export const OUTBOX_MAX_ATTEMPTS = 10;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 5 * 60_000;
/** After the last attempt the row waits this long and then gets a fresh set. */
const FAILED_REQUEUE_MS = 15 * 60_000;

export interface DomainEventEnvelope {
  eventId: string;
  eventName: string;
  eventVersion: number;
  occurredAt: string;
  correlationId: string | null;
  actorType: string | null;
  actorId: string | null;
  aggregateType: string;
  aggregateId: string;
  payload: Prisma.JsonValue;
}

export type DomainEventTransport = (event: DomainEventEnvelope) => Promise<void>;
export type DomainEventSubscriber = (event: DomainEventEnvelope) => Promise<void>;

const redisStreamTransport: DomainEventTransport = async (event) => {
  await redis.xadd(
    DOMAIN_EVENT_STREAM,
    'MAXLEN',
    '~',
    STREAM_MAX_LENGTH,
    '*',
    'eventId',
    event.eventId,
    'eventName',
    event.eventName,
    'envelope',
    JSON.stringify(event),
  );
};

let transport: DomainEventTransport = redisStreamTransport;
const subscribers = new Map<string, Set<DomainEventSubscriber>>();

export const setDomainEventTransport = (next: DomainEventTransport | null): void => {
  transport = next ?? redisStreamTransport;
};

export const subscribeDomainEvent = (
  eventName: string,
  subscriber: DomainEventSubscriber,
): void => {
  const set = subscribers.get(eventName) ?? new Set<DomainEventSubscriber>();
  set.add(subscriber);
  subscribers.set(eventName, set);
};

const toEnvelope = (row: OutboxEvent): DomainEventEnvelope => ({
  eventId: row.id,
  eventName: row.eventName,
  eventVersion: row.eventVersion,
  occurredAt: row.occurredAt.toISOString(),
  correlationId: row.correlationId,
  actorType: row.actorType,
  actorId: row.actorId,
  aggregateType: row.aggregateType,
  aggregateId: row.aggregateId,
  payload: row.payload,
});

/**
 * Takes due rows by pushing `availableAt` into the future, so concurrent relays never take the
 * same row and a crashed one releases it when the lease runs out. A FAILED row is due again after
 * its cooldown.
 */
const claim = (limit: number): Promise<{ id: string }[]> =>
  prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    UPDATE "outbox_events"
       SET "availableAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${CLAIM_LEASE_SECONDS}),
           "attempts" = CASE WHEN "status" = 'FAILED' THEN 0 ELSE "attempts" END,
           "status" = 'PENDING'
     WHERE "id" IN (
       SELECT "id" FROM "outbox_events"
        WHERE "status" IN ('PENDING', 'FAILED') AND "availableAt" <= (now() AT TIME ZONE 'UTC')
        ORDER BY "createdAt", "id"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED)
    RETURNING "id"`);

const fail = async (row: OutboxEvent, err: unknown): Promise<void> => {
  const attempts = row.attempts + 1;
  const failed = attempts >= OUTBOX_MAX_ATTEMPTS;
  const delay = failed
    ? FAILED_REQUEUE_MS
    : Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
  const message = err instanceof Error ? err.message.split('\n')[0] : String(err);
  await prisma.outboxEvent.update({
    where: { id: row.id },
    data: {
      status: failed ? 'FAILED' : 'PENDING',
      attempts,
      availableAt: new Date(Date.now() + delay),
      lastError: message.slice(0, 500),
    },
  });
  console.error(`[outbox] ${row.eventName} ${row.id} attempt ${attempts} failed`);
};

/** One relay cycle. Never throws for a delivery failure. */
export const relayOutboxEvents = async (
  limit = 100,
): Promise<{ published: number; failed: number }> => {
  const claimed = await claim(limit);
  if (claimed.length === 0) return { published: 0, failed: 0 };

  const rows = await prisma.outboxEvent.findMany({
    where: { id: { in: claimed.map((row) => row.id) } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  let published = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const envelope = toEnvelope(row);
      await runInContext(backgroundContext(row.correlationId ?? row.id), () =>
        withSpan('event.consume', { eventName: row.eventName }, async () => {
          for (const subscriber of subscribers.get(row.eventName) ?? []) await subscriber(envelope);
          await transport(envelope);
        }),
      );
      await prisma.outboxEvent.update({
        where: { id: row.id },
        data: {
          status: 'PUBLISHED',
          publishedAt: new Date(),
          attempts: { increment: 1 },
          lastError: null,
        },
      });
      published += 1;
      outboxEvents.inc({ result: 'published' });
    } catch (err) {
      failed += 1;
      outboxEvents.inc({ result: 'failed' });
      await fail(row, err);
    }
  }
  return { published, failed };
};
