import { Prisma, type DispatchEventType } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { dispatchWorkerConfig } from './dispatch.config';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import { publishDispatchDomainEvent } from '../events/domain-events';

type Db = TransactionClient | typeof prisma;

export interface DispatchHistoryInput {
  dispatchSessionId: string;
  rideId: string;
  attemptId?: string | null;
  offerId?: string | null;
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  reason?: string | null;
  metadata?: Prisma.InputJsonValue;
  correlationId?: string | null;
}

export const recordDispatchHistory = async (db: Db, input: DispatchHistoryInput): Promise<void> => {
  await db.dispatchHistory.create({
    data: {
      dispatchSessionId: input.dispatchSessionId,
      rideId: input.rideId,
      attemptId: input.attemptId ?? null,
      offerId: input.offerId ?? null,
      action: input.action,
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus ?? null,
      actorId: input.actorId ?? null,
      actorRole: input.actorRole ?? null,
      reason: input.reason ?? null,
      metadata: input.metadata,
      correlationId: input.correlationId ?? null,
    },
  });
};

export interface DispatchEventInput {
  eventType: DispatchEventType;
  rideId?: string | null;
  sessionId?: string | null;
  offerId?: string | null;
  driverProfileId?: string | null;
  payload: Prisma.InputJsonValue;
  idempotencyKey: string;
  version?: number;
  correlationId?: string | null;
}

export const enqueueDispatchEvent = async (
  db: Db,
  input: DispatchEventInput,
): Promise<boolean> => {
  // skipDuplicates avoids aborting the enclosing PostgreSQL transaction on an idempotent repeat.
  const result = await db.dispatchEventOutbox.createMany({
    data: [
      {
        eventType: input.eventType,
        rideId: input.rideId ?? null,
        sessionId: input.sessionId ?? null,
        offerId: input.offerId ?? null,
        driverProfileId: input.driverProfileId ?? null,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload,
        version: input.version ?? 1,
        correlationId: input.correlationId ?? null,
      },
    ],
    skipDuplicates: true,
  });
  if (result.count > 0) await publishDispatchDomainEvent(db, input);
  return result.count > 0;
};

export interface DispatchOutboxRow {
  id: string;
  eventId: string;
  eventType: DispatchEventType;
  version: number;
  rideId: string | null;
  sessionId: string | null;
  offerId: string | null;
  driverProfileId: string | null;
  idempotencyKey: string;
  payload: Prisma.JsonValue;
  correlationId: string | null;
  attempts: number;
  lastError: string | null;
}

export type DispatchEventTransport = (event: DispatchOutboxRow) => Promise<void> | void;

let transport: DispatchEventTransport | null = null;

export const setDispatchEventTransport = (next: DispatchEventTransport | null): void => {
  transport = next;
};

export const getDispatchEventTransport = (): DispatchEventTransport | null => transport;

export const DISPATCH_EVENT_TRANSPORT_MISSING = 'DISPATCH_EVENT_TRANSPORT_NOT_CONFIGURED';

const CLAIM_LEASE_MS = 30_000;

const retryDelayMs = (attempts: number): number =>
  Math.min(
    dispatchWorkerConfig.outboxRetryBaseMs * 2 ** Math.max(0, attempts - 1),
    dispatchWorkerConfig.outboxRetryMaxMs,
  );

const outboxSelect = {
  id: true,
  eventId: true,
  eventType: true,
  version: true,
  rideId: true,
  sessionId: true,
  offerId: true,
  driverProfileId: true,
  idempotencyKey: true,
  payload: true,
  correlationId: true,
  attempts: true,
  lastError: true,
} as const;

const claimRow = async (id: string, now: Date): Promise<boolean> => {
  const claimed = await prisma.dispatchEventOutbox.updateMany({
    where: {
      id,
      availableAt: { lte: now },
      OR: [
        { status: 'PENDING' },
        {
          status: 'FAILED',
          attempts: { lt: dispatchWorkerConfig.outboxMaxAttempts },
        },
      ],
      AND: [{ OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] }],
    },
    data: { lockedUntil: new Date(now.getTime() + CLAIM_LEASE_MS) },
  });
  return claimed.count === 1;
};

const deliverRow = async (raw: DispatchOutboxRow, now: Date): Promise<void> => {
  if (!(await claimRow(raw.id, now))) return;

  if (!transport) {
    await prisma.dispatchEventOutbox
      .update({
        where: { id: raw.id },
        data: { lastError: DISPATCH_EVENT_TRANSPORT_MISSING, lockedUntil: null },
      })
      .catch(() => undefined);
    return;
  }

  try {
    await transport(raw);
    await prisma.dispatchEventOutbox.updateMany({
      where: { id: raw.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: new Date(),
        attempts: { increment: 1 },
        lockedUntil: null,
        lastError: null,
      },
    });
    logDispatch('info', {
      operation: 'publish_event',
      rideId: raw.rideId,
      sessionId: raw.sessionId,
      offerId: raw.offerId,
      eventId: raw.eventId,
      newStatus: raw.eventType,
    });
  } catch (err) {
    DispatchMetrics.increment('outboxPublishingFailures');
    const attempts = raw.attempts + 1;
    const failed = attempts >= dispatchWorkerConfig.outboxMaxAttempts;
    await prisma.dispatchEventOutbox
      .update({
        where: { id: raw.id },
        data: {
          status: failed ? 'FAILED' : 'PENDING',
          attempts,
          availableAt: new Date(
            Date.now() +
              (failed
                ? dispatchWorkerConfig.outboxFailedRequeueMs
                : retryDelayMs(attempts)),
          ),
          lockedUntil: null,
          lastError: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
        },
      })
      .catch(() => undefined);
    logDispatch('error', {
      operation: 'publish_event',
      rideId: raw.rideId,
      sessionId: raw.sessionId,
      offerId: raw.offerId,
      eventId: raw.eventId,
      code: 'OUTBOX_PUBLISH_FAILED',
      metadata: { attempts, failed },
    });
  }
};

export const flushDispatchEvents = async (
  options: { rideId?: string; sessionId?: string; limit?: number } = {},
): Promise<number> => {
  const now = new Date();
  const where: Prisma.DispatchEventOutboxWhereInput = {
    availableAt: { lte: now },
    OR: [
      { status: 'PENDING' },
      { status: 'FAILED', attempts: { lt: dispatchWorkerConfig.outboxMaxAttempts } },
    ],
  };
  if (options.rideId) where.rideId = options.rideId;
  if (options.sessionId) where.sessionId = options.sessionId;
  const rows = await prisma.dispatchEventOutbox.findMany({
    where,
    orderBy: { createdAt: 'asc' },
    take: options.limit ?? 100,
    select: outboxSelect,
  });
  for (const row of rows) await deliverRow(row, now);
  return rows.length;
};

export const flushPendingDispatchEvents = async (limit = 100): Promise<number> => {
  return flushDispatchEvents({ limit });
};

export const requeueFailedDispatchEvents = async (
  limit = 100,
  options: { now?: Date } = {},
): Promise<number> => {
  const now = options.now ?? new Date();
  const rows = await prisma.dispatchEventOutbox.findMany({
    where: { status: 'FAILED', availableAt: { lte: now } },
    orderBy: { availableAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  if (rows.length === 0) return 0;
  const result = await prisma.dispatchEventOutbox.updateMany({
    where: { id: { in: rows.map((row) => row.id) }, status: 'FAILED' },
    data: { status: 'PENDING', attempts: 0, availableAt: now, lockedUntil: null },
  });
  return result.count;
};

export const getDispatchEventBacklog = async (): Promise<number> => {
  return prisma.dispatchEventOutbox.count({
    where: {
      OR: [{ status: 'PENDING' }, { status: 'FAILED' }],
    },
  });
};
