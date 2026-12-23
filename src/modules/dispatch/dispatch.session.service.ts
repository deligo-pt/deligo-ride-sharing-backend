import type { DispatchSession, DispatchSessionStatus, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { loadDispatchConfig, type DispatchRuntimeConfig } from './dispatch.config';
import { isRidePrepaid } from '../ride/ride.prepayment';
import { DispatchErrors } from './dispatch.errors';
import { RideErrors } from '../ride/ride.errors';
import {
  enqueueDispatchEvent,
  flushDispatchEvents,
  recordDispatchHistory,
} from './dispatch.events';
import { DispatchMetrics, logDispatch } from './dispatch.observability';

type Db = TransactionClient | typeof prisma;

export const ACTIVE_DISPATCH_SESSION_STATUSES: readonly DispatchSessionStatus[] = [
  'PENDING',
  'SEARCHING',
  'OFFER_SENT',
  'WAITING_FOR_RESPONSE',
  'REASSIGNING',
];

export const TERMINAL_DISPATCH_SESSION_STATUSES: readonly DispatchSessionStatus[] = [
  'ASSIGNED',
  'NO_DRIVER_FOUND',
  'CANCELLED',
  'FAILED',
];

export const computeRadiusForRound = (round: number, dispatchConfig: DispatchRuntimeConfig): number =>
  Math.min(
    dispatchConfig.initialRadiusKm +
      dispatchConfig.radiusStepKm * Math.max(0, round - 1),
    dispatchConfig.maxRadiusKm,
  );

export interface SessionTransitionOptions {
  reason?: string | null;
  failureReason?: string | null;
  metadata?: Prisma.InputJsonValue;
  actorId?: string | null;
  actorRole?: string | null;
  correlationId?: string | null;
  action?: string;
  attemptId?: string | null;
  offerId?: string | null;
  nextActionAt?: Date | null;
  leaseExpiresAt?: Date | null;
  searchRound?: number;
  currentRadiusKm?: number;
}

export const transitionSession = async (
  tx: Db,
  session: Pick<DispatchSession, 'id' | 'rideId' | 'status'>,
  toStatus: DispatchSessionStatus,
  options: SessionTransitionOptions = {},
): Promise<DispatchSession | null> => {
  const now = new Date();
  const isTerminal = TERMINAL_DISPATCH_SESSION_STATUSES.includes(toStatus);
  const isStarting = toStatus === 'SEARCHING' || toStatus === 'REASSIGNING';
  const data: Prisma.DispatchSessionUpdateManyMutationInput = {
    status: toStatus,
    lastActionAt: now,
    ...(options.failureReason !== undefined ? { failureReason: options.failureReason } : {}),
    ...(options.nextActionAt !== undefined ? { nextActionAt: options.nextActionAt } : {}),
    ...(options.leaseExpiresAt !== undefined ? { leaseExpiresAt: options.leaseExpiresAt } : {}),
    ...(options.searchRound !== undefined ? { searchRound: options.searchRound } : {}),
    ...(options.currentRadiusKm !== undefined ? { currentRadiusKm: options.currentRadiusKm } : {}),
    ...(isTerminal ? { completedAt: now, nextActionAt: null, leaseExpiresAt: null } : {}),
  };

  const updated = await tx.dispatchSession.updateMany({
    where: {
      id: session.id,
      status: session.status,
      ...(isStarting ? {} : {}),
    },
    data,
  });
  if (updated.count === 0) return null;

  if (isStarting) {
    await tx.dispatchSession.updateMany({
      where: { id: session.id, startedAt: null },
      data: { startedAt: now },
    });
  }

  await recordDispatchHistory(tx, {
    dispatchSessionId: session.id,
    rideId: session.rideId,
    action: options.action ?? `SESSION_${toStatus}`,
    fromStatus: session.status,
    toStatus,
    actorId: options.actorId ?? null,
    actorRole: options.actorRole ?? null,
    reason: options.reason ?? options.failureReason ?? null,
    metadata: options.metadata,
    correlationId: options.correlationId ?? null,
    attemptId: options.attemptId ?? null,
    offerId: options.offerId ?? null,
  });

  return tx.dispatchSession.findUnique({ where: { id: session.id } });
};

export const getActiveSessionForRide = async (
  rideId: string,
  db: Db = prisma,
): Promise<DispatchSession | null> =>
  db.dispatchSession.findFirst({
    where: { rideId, status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
    orderBy: { createdAt: 'desc' },
  });

export const findActiveSessionById = async (
  sessionId: string,
  db: Db = prisma,
): Promise<DispatchSession | null> => db.dispatchSession.findUnique({ where: { id: sessionId } });

export interface EnsureSessionInput {
  rideId: string;
  correlationId?: string | null;
  previousDriverProfileId?: string | null;
  restartedFromSessionId?: string | null;
  forceRestart?: boolean;
  metadata?: Prisma.InputJsonValue;
  /** Runs inside the transaction that creates the session, for an audit entry. */
  onCreated?: (tx: TransactionClient, session: DispatchSession) => Promise<void>;
}

export interface EnsureSessionResult {
  session: DispatchSession;
  created: boolean;
  pausedByAdmin?: boolean;
}

const isAdminPausedSession = (session: DispatchSession): boolean => {
  const meta = session.metadata as Record<string, unknown> | null;
  return (
    session.status === 'CANCELLED' &&
    (meta?.adminStopped === true ||
      (session.failureReason ?? '').toUpperCase().startsWith('ADMIN_STOPPED'))
  );
};

export const ensureDispatchSessionForRide = async (
  input: EnsureSessionInput,
): Promise<EnsureSessionResult> => {
  const ride = await prisma.ride.findUnique({
    where: { id: input.rideId },
    select: { id: true, status: true, isDeleted: true },
  });
  if (!ride || ride.isDeleted) throw new Error(`Ride ${input.rideId} not found`);
  if (ride.status !== 'SEARCHING') {
    throw DispatchErrors.notRetryable(`Ride is ${ride.status}; dispatch requires SEARCHING.`);
  }
  if (!(await isRidePrepaid(prisma, ride.id))) {
    throw DispatchErrors.notRetryable('The Ride has no confirmed payment.');
  }

  const dispatchConfig = await loadDispatchConfig();

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dispatch:ride:${input.rideId}`}))`;

    const active = await dbActiveSession(tx, input.rideId);
    if (active) return { session: active, created: false as const };

    const latest = await tx.dispatchSession.findFirst({
      where: { rideId: input.rideId },
      orderBy: { createdAt: 'desc' },
    });
    if (latest && isAdminPausedSession(latest) && !input.forceRestart) {
      return { session: latest, created: false as const, pausedByAdmin: true as const };
    }

    const now = new Date();
    const session = await tx.dispatchSession.create({
      data: {
        rideId: input.rideId,
        status: 'SEARCHING',
        searchRound: 1,
        currentRadiusKm: computeRadiusForRound(1, dispatchConfig),
        startedAt: now,
        lastActionAt: now,
        nextActionAt: now,
        correlationId: input.correlationId ?? null,
        previousDriverProfileId: input.previousDriverProfileId ?? null,
        restartedFromSessionId: input.restartedFromSessionId ?? null,
        metadata: input.metadata,
      },
    });

    await recordDispatchHistory(tx, {
      dispatchSessionId: session.id,
      rideId: input.rideId,
      action: 'SESSION_CREATED',
      fromStatus: null,
      toStatus: 'SEARCHING',
      actorId: null,
      actorRole: 'DISPATCH',
      reason: input.forceRestart ? 'Dispatch restarted' : 'Dispatch search started',
      metadata: { searchRound: 1, radiusKm: session.currentRadiusKm },
      correlationId: input.correlationId ?? null,
    });

    await enqueueDispatchEvent(tx, {
      eventType: input.forceRestart ? 'DISPATCH_RESTARTED' : 'DISPATCH_STARTED',
      rideId: input.rideId,
      sessionId: session.id,
      driverProfileId: input.previousDriverProfileId ?? null,
      idempotencyKey: `${input.forceRestart ? 'dispatch.restarted' : 'dispatch.started'}:${
        session.id
      }`,
      payload: {
        eventId: null,
        version: 1,
        timestamp: now.toISOString(),
        correlationId: input.correlationId ?? null,
        rideId: input.rideId,
        sessionId: session.id,
        searchRound: 1,
        radiusKm: session.currentRadiusKm,
        restarted: input.forceRestart === true,
        previousDriverProfileId: input.previousDriverProfileId ?? null,
      },
      correlationId: input.correlationId ?? null,
    });
    await input.onCreated?.(tx, session);

    return { session, created: true as const };
  });

  if (result.created) {
    DispatchMetrics.increment('sessionsStarted');
    if (input.forceRestart) DispatchMetrics.increment('retries');
  }
  logDispatch('info', {
    operation: input.forceRestart ? 'restart_session' : 'start_session',
    rideId: input.rideId,
    sessionId: result.session.id,
    correlationId: input.correlationId,
    metadata: { created: result.created },
  });
  return result;
};

const dbActiveSession = async (tx: TransactionClient, rideId: string) =>
  tx.dispatchSession.findFirst({
    where: { rideId, status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
    orderBy: { createdAt: 'desc' },
  });

export const listSessions = async (query: {
  page: number;
  limit: number;
  status?: DispatchSessionStatus;
  rideId?: string;
}) => {
  const where: Prisma.DispatchSessionWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.rideId ? { rideId: query.rideId } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.dispatchSession.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: {
        ride: { select: { id: true, rideReference: true, status: true, vehicleType: true } },
        _count: { select: { attempts: true, offers: true } },
      },
    }),
    prisma.dispatchSession.count({ where }),
  ]);
  return { rows, total };
};

export const getSessionDetails = async (sessionId: string) => {
  const session = await prisma.dispatchSession.findUnique({
    where: { id: sessionId },
    include: {
      ride: {
        select: {
          id: true,
          rideReference: true,
          status: true,
          vehicleType: true,
          vehicleClass: true,
          passengerCount: true,
        },
      },
      attempts: {
        orderBy: { createdAt: 'asc' },
        include: {
          driverProfile: { select: { id: true, userId: true } },
          offer: true,
        },
      },
      offers: { orderBy: { offeredAt: 'asc' } },
      history: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!session) throw DispatchErrors.sessionNotFound(sessionId);
  return session;
};

export const getRideAttempts = async (rideId: string) => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: { id: true, isDeleted: true, rideReference: true, status: true },
  });
  if (!ride || ride.isDeleted) {
    throw RideErrors.notFound(rideId);
  }
  const attempts = await prisma.dispatchAttempt.findMany({
    where: { rideId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      dispatchSession: { select: { id: true, status: true, searchRound: true } },
      driverProfile: { select: { id: true, userId: true } },
      offer: true,
    },
  });
  return { ride, attempts };
};

export const flushSessionEvents = async (sessionId: string): Promise<void> => {
  await flushDispatchEvents({ sessionId });
};
