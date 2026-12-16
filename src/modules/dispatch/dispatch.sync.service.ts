import type { DispatchSessionStatus, Prisma, RideStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { DispatchRedis, redis } from '../../utils/redis';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { enqueueDispatchEvent, recordDispatchHistory } from './dispatch.events';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import { ACTIVE_DISPATCH_SESSION_STATUSES, transitionSession } from './dispatch.session.service';
import { driverUserId } from '../driver/driver.identity';
import { enqueueOutboxEvent } from '../../utils/outbox';

type Db = TransactionClient | typeof prisma;

export interface WithdrawnOfferNotice {
  offerId: string;
  driverProfileId: string;
  driverUserId: string;
}

export const findOutstandingOffers = async (db: Db, rideId: string) =>
  db.rideOffer.findMany({
    where: { rideId, status: { in: ['PENDING', 'SENT'] } },
    select: {
      id: true,
      dispatchSessionId: true,
      driverProfileId: true,
      driverProfile: { select: { userId: true } },
    },
  });

export const withdrawOutstandingOffersInTx = async (
  tx: TransactionClient,
  rideId: string,
  reason: string,
  options: {
    actorId?: string | null;
    actorRole?: string | null;
    correlationId?: string | null;
  } = {},
): Promise<WithdrawnOfferNotice[]> => {
  const outstanding = await findOutstandingOffers(tx, rideId);
  if (outstanding.length === 0) return [];

  const now = new Date();
  await tx.rideOffer.updateMany({
    where: { rideId, status: { in: ['PENDING', 'SENT'] } },
    data: {
      status: 'WITHDRAWN',
      withdrawnAt: now,
      respondedAt: now,
      rejectionReason: reason,
    },
  });
  await tx.dispatchAttempt.updateMany({
    where: { rideId, status: { in: ['PENDING', 'SENT'] } },
    data: { status: 'WITHDRAWN', respondedAt: now, rejectionReason: reason },
  });

  for (const offer of outstanding) {
    if (offer.dispatchSessionId) {
      await recordDispatchHistory(tx, {
        dispatchSessionId: offer.dispatchSessionId,
        rideId,
        offerId: offer.id,
        action: 'OFFER_WITHDRAWN',
        fromStatus: 'SENT',
        toStatus: 'WITHDRAWN',
        actorId: options.actorId ?? null,
        actorRole: options.actorRole ?? 'SYSTEM',
        reason,
        correlationId: options.correlationId ?? null,
      });
      await enqueueDispatchEvent(tx, {
        eventType: 'DRIVER_OFFER_WITHDRAWN',
        rideId,
        sessionId: offer.dispatchSessionId,
        offerId: offer.id,
        driverProfileId: offer.driverProfileId,
        idempotencyKey: `driver.offer.withdrawn:${offer.id}:${offer.dispatchSessionId}`,
        payload: {
          version: 1,
          timestamp: now.toISOString(),
          correlationId: options.correlationId ?? null,
          rideId,
          sessionId: offer.dispatchSessionId,
          offerId: offer.id,
          driverProfileId: offer.driverProfileId,
          reason,
        },
        correlationId: options.correlationId ?? null,
      });
    }
  }
  DispatchMetrics.increment('offersWithdrawn', outstanding.length);

  return outstanding.map((offer) => ({
    offerId: offer.id,
    driverProfileId: offer.driverProfileId,
    driverUserId: driverUserId(offer.driverProfile),
  }));
};

export const closeActiveSessionsInTx = async (
  tx: TransactionClient,
  rideId: string,
  toStatus: DispatchSessionStatus,
  options: {
    reason?: string | null;
    failureReason?: string | null;
    metadata?: Prisma.InputJsonValue;
    actorId?: string | null;
    actorRole?: string | null;
    correlationId?: string | null;
    action?: string;
  } = {},
): Promise<string[]> => {
  const sessions = await tx.dispatchSession.findMany({
    where: { rideId, status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
    select: { id: true, rideId: true, status: true, searchRound: true, currentRadiusKm: true },
  });
  const closed: string[] = [];
  for (const session of sessions) {
    const updated = await transitionSession(tx, session, toStatus, {
      reason: options.reason ?? options.failureReason ?? null,
      failureReason: options.failureReason ?? options.reason ?? null,
      metadata: options.metadata,
      actorId: options.actorId ?? null,
      actorRole: options.actorRole ?? 'SYSTEM',
      correlationId: options.correlationId ?? null,
      action: options.action ?? `SESSION_${toStatus}`,
    });
    if (updated) closed.push(updated.id);
  }
  return closed;
};

export interface CancelDispatchSyncInput {
  rideId: string;
  reason: string;
  actorId?: string | null;
  actorRole?: string | null;
  correlationId?: string | null;
}

export interface CancelDispatchSyncResult {
  outstandingOffers: WithdrawnOfferNotice[];
  closedSessionIds: string[];
}

export const syncDispatchCancellationInTx = async (
  tx: TransactionClient,
  input: CancelDispatchSyncInput,
): Promise<CancelDispatchSyncResult> => {
  const outstandingOffers = await withdrawOutstandingOffersInTx(tx, input.rideId, input.reason, {
    actorId: input.actorId,
    actorRole: input.actorRole,
    correlationId: input.correlationId,
  });
  const closedSessionIds = await closeActiveSessionsInTx(tx, input.rideId, 'CANCELLED', {
    reason: input.reason,
    failureReason: input.reason,
    actorId: input.actorId,
    actorRole: input.actorRole,
    correlationId: input.correlationId,
    action: 'SESSION_CANCELLED',
  });
  if (closedSessionIds.length > 0) {
    for (const sessionId of closedSessionIds) {
      await enqueueDispatchEvent(tx, {
        eventType: 'DISPATCH_FAILED',
        rideId: input.rideId,
        sessionId,
        idempotencyKey: `dispatch.failed:${sessionId}:cancelled`,
        payload: {
          version: 1,
          timestamp: new Date().toISOString(),
          correlationId: input.correlationId ?? null,
          rideId: input.rideId,
          sessionId,
          reason: input.reason,
          outcome: 'CANCELLED',
        },
        correlationId: input.correlationId ?? null,
      });
    }
    DispatchMetrics.increment('cancellations');
  }
  return { outstandingOffers, closedSessionIds };
};

export interface AssignmentSyncResult {
  sessionId: string | null;
  winningAttemptId: string | null;
  withdrawnDriverUserIds: string[];
  winningDriverUserId: string | null;
  offerIdsToClear: Array<{ offerId: string; driverProfileId: string }>;
  rideSessionWasActive: boolean;
}

export const syncDispatchAfterAssignment = async (input: {
  rideId: string;
  winningDriverProfileId: string;
  correlationId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
}): Promise<AssignmentSyncResult> => {
  const result = await prisma.$transaction(async (tx) => {
    const activeSessions = await tx.dispatchSession.findMany({
      where: { rideId: input.rideId, status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
      orderBy: { createdAt: 'desc' },
    });
    const latestSession =
      activeSessions[0] ??
      (await tx.dispatchSession.findFirst({
        where: { rideId: input.rideId },
        orderBy: { createdAt: 'desc' },
      }));

    const offers = await tx.rideOffer.findMany({
      where: { rideId: input.rideId },
      select: {
        id: true,
        driverProfileId: true,
        dispatchSessionId: true,
        status: true,
        driverProfile: { select: { userId: true } },
      },
    });

    const winningOffer = offers.find(
      (offer) => offer.driverProfileId === input.winningDriverProfileId,
    );
    const now = new Date();

    // Ensure the winning offer is ACCEPTED even for legacy/direct assignment paths.
    if (winningOffer && winningOffer.status !== 'ACCEPTED') {
      await tx.rideOffer.update({
        where: { id: winningOffer.id },
        data: {
          status: 'ACCEPTED',
          respondedAt: now,
          withdrawnAt: null,
          deliveryStatus: 'ACKNOWLEDGED',
          acknowledgedAt: now,
        },
      });
    }

    // Any still-live competing offer/attempt is withdrawn idempotently. Part 13's assignment
    // transaction may already have flipped the competing RideOffer rows to WITHDRAWN, so inspect
    // live competing attempts as well to keep DispatchAttempt in exact step with the offer row.
    const liveCompetingAttempts = await tx.dispatchAttempt.findMany({
      where: {
        rideId: input.rideId,
        status: { in: ['PENDING', 'SENT'] },
        driverProfileId: { not: input.winningDriverProfileId },
      },
      select: { driverProfileId: true },
    });
    const liveCompetingProfileIds = new Set(
      liveCompetingAttempts.map((attempt) => attempt.driverProfileId),
    );
    const competingOffers = offers.filter(
      (offer) =>
        offer.driverProfileId !== input.winningDriverProfileId &&
        (['PENDING', 'SENT'].includes(offer.status) ||
          liveCompetingProfileIds.has(offer.driverProfileId)),
    );
    if (competingOffers.length > 0) {
      await tx.rideOffer.updateMany({
        where: {
          id: { in: competingOffers.map((offer) => offer.id) },
          status: { in: ['PENDING', 'SENT'] },
        },
        data: { status: 'WITHDRAWN', withdrawnAt: now, respondedAt: now },
      });
      await tx.dispatchAttempt.updateMany({
        where: {
          rideId: input.rideId,
          status: { in: ['PENDING', 'SENT'] },
          driverProfileId: { not: input.winningDriverProfileId },
        },
        data: { status: 'WITHDRAWN', respondedAt: now },
      });
    } else {
      await tx.dispatchAttempt.updateMany({
        where: {
          rideId: input.rideId,
          status: { in: ['PENDING', 'SENT'] },
          driverProfileId: { not: input.winningDriverProfileId },
        },
        data: { status: 'WITHDRAWN', respondedAt: now },
      });
    }

    const winningAttempt = await tx.dispatchAttempt.findFirst({
      where: {
        rideId: input.rideId,
        driverProfileId: input.winningDriverProfileId,
        status: { in: ['PENDING', 'SENT', 'ACCEPTED'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (winningAttempt && winningAttempt.status !== 'ACCEPTED') {
      await tx.dispatchAttempt.update({
        where: { id: winningAttempt.id },
        data: { status: 'ACCEPTED', respondedAt: now, sentAt: winningAttempt.sentAt ?? now },
      });
      if (winningAttempt.dispatchSessionId) {
        await recordDispatchHistory(tx, {
          dispatchSessionId: winningAttempt.dispatchSessionId,
          rideId: input.rideId,
          attemptId: winningAttempt.id,
          offerId: winningAttempt.offerId,
          action: 'OFFER_ACCEPTED',
          fromStatus: winningAttempt.status,
          toStatus: 'ACCEPTED',
          actorId: input.actorId ?? null,
          actorRole: input.actorRole ?? 'DRIVER',
          reason: 'Driver accepted dispatch offer',
          correlationId: input.correlationId ?? null,
        });
        await enqueueDispatchEvent(tx, {
          eventType: 'DRIVER_OFFER_ACCEPTED',
          rideId: input.rideId,
          sessionId: winningAttempt.dispatchSessionId,
          offerId: winningAttempt.offerId,
          driverProfileId: input.winningDriverProfileId,
          idempotencyKey: `driver.offer.accepted:${winningAttempt.id}`,
          payload: {
            version: 1,
            timestamp: now.toISOString(),
            correlationId: input.correlationId ?? null,
            rideId: input.rideId,
            sessionId: winningAttempt.dispatchSessionId,
            offerId: winningAttempt.offerId,
            attemptId: winningAttempt.id,
            driverProfileId: input.winningDriverProfileId,
          },
          correlationId: input.correlationId ?? null,
        });
      }
      DispatchMetrics.increment('offersAccepted');
    }

    let closedSessionId: string | null = null;
    for (const session of activeSessions) {
      const closed = await transitionSession(tx, session, 'ASSIGNED', {
        reason: 'Driver assigned',
        actorId: input.actorId ?? null,
        actorRole: input.actorRole ?? 'DISPATCH',
        correlationId: input.correlationId ?? null,
        action: 'SESSION_ASSIGNED',
        metadata: { winningDriverProfileId: input.winningDriverProfileId },
      });
      if (closed) {
        closedSessionId = closed.id;
        await enqueueOutboxEvent(tx, {
          eventName: 'dispatch.assigned',
          aggregateType: 'RIDE',
          aggregateId: input.rideId,
          correlationId: input.correlationId,
          payload: {
            rideId: input.rideId,
            sessionId: closed.id,
            driverId: input.winningDriverProfileId,
          },
        });
      }
    }
    if (!closedSessionId && latestSession?.status === 'ASSIGNED') {
      closedSessionId = latestSession.id;
    }

    for (const offer of competingOffers) {
      if (!offer.dispatchSessionId) continue;
      await enqueueDispatchEvent(tx, {
        eventType: 'DRIVER_OFFER_WITHDRAWN',
        rideId: input.rideId,
        sessionId: offer.dispatchSessionId,
        offerId: offer.id,
        driverProfileId: offer.driverProfileId,
        idempotencyKey: `driver.offer.withdrawn:${offer.id}:${offer.dispatchSessionId}:assigned`,
        payload: {
          version: 1,
          timestamp: now.toISOString(),
          correlationId: input.correlationId ?? null,
          rideId: input.rideId,
          offerId: offer.id,
          driverProfileId: offer.driverProfileId,
          reason: 'Ride assigned to another driver',
        },
        correlationId: input.correlationId ?? null,
      });
    }

    DispatchMetrics.increment('assignments');
    const activeSessionId = activeSessions[0]?.id ?? null;
    return {
      sessionId: activeSessionId ?? closedSessionId,
      winningAttemptId: winningAttempt?.id ?? null,
      withdrawnDriverUserIds: competingOffers.map((offer) => driverUserId(offer.driverProfile)),
      winningDriverUserId: winningOffer?.driverProfile.userId ?? null,
      offerIdsToClear: offers.map((offer) => ({
        offerId: offer.id,
        driverProfileId: offer.driverProfileId,
      })),
      rideSessionWasActive: activeSessions.length > 0,
      changed: activeSessions.length > 0 || competingOffers.length > 0 || Boolean(winningAttempt),
    };
  });

  // Redis is a performance/discovery layer only; clear it best-effort after the DB commit.
  await cleanupRedisAfterAssignment(input.rideId, result);

  if (result.withdrawnDriverUserIds.length > 0) {
    for (const userId of result.withdrawnDriverUserIds) {
      void NotificationService.dispatch(
        {
          userId,
          type: 'RIDE_UPDATE',
          title: 'Ride no longer available',
          message: 'This ride has been assigned to another driver.',
          data: { rideId: input.rideId, status: 'ASSIGNED' },
        },
        ['IN_APP', 'WEBSOCKET'],
      ).catch(logNotificationFailure('dispatch-offer-withdrawn'));
    }
  }

  logDispatch('info', {
    operation: 'sync_assignment',
    rideId: input.rideId,
    sessionId: result.sessionId,
    correlationId: input.correlationId,
    metadata: { withdrawnCompetingOffers: result.withdrawnDriverUserIds.length },
  });

  return result;
};

export const cleanupRedisAfterAssignment = async (
  rideId: string,
  result: Pick<AssignmentSyncResult, 'offerIdsToClear'> & {
    winningDriverUserId?: string | null;
  },
): Promise<void> => {
  try {
    const tasks: Promise<unknown>[] = [DispatchRedis.clearRideSession(rideId)];
    for (const entry of result.offerIdsToClear) {
      tasks.push(DispatchRedis.clearOffer(entry.offerId, entry.driverProfileId));
    }
    await Promise.allSettled(tasks);
  } catch (err) {
    logDispatch('warn', {
      operation: 'redis:cleanup_assignment',
      rideId,
      code: 'DISPATCH_REDIS_CLEANUP_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }
};

export const syncDispatchAfterTerminal = async (input: {
  rideId: string;
  rideStatus: RideStatus;
  reason?: string | null;
  correlationId?: string | null;
}): Promise<void> => {
  const reason =
    input.reason ??
    (input.rideStatus === 'EXPIRED'
      ? 'Ride request expired without an assignment'
      : 'No eligible driver was found');
  const result = await prisma.$transaction(async (tx) => {
    const outstandingOffers = await withdrawOutstandingOffersInTx(tx, input.rideId, reason, {
      actorRole: 'SYSTEM',
      correlationId: input.correlationId,
    });
    const closedSessionIds = await closeActiveSessionsInTx(tx, input.rideId, 'NO_DRIVER_FOUND', {
      reason,
      failureReason: reason,
      actorRole: 'SYSTEM',
      correlationId: input.correlationId,
      action: 'SESSION_NO_DRIVER_FOUND',
      metadata: { rideStatus: input.rideStatus },
    });
    for (const sessionId of closedSessionIds) {
      await enqueueDispatchEvent(tx, {
        eventType: 'DISPATCH_FAILED',
        rideId: input.rideId,
        sessionId,
        idempotencyKey: `dispatch.failed:${sessionId}:${input.rideStatus}`,
        payload: {
          version: 1,
          timestamp: new Date().toISOString(),
          correlationId: input.correlationId ?? null,
          rideId: input.rideId,
          sessionId,
          reason,
          outcome: input.rideStatus,
        },
        correlationId: input.correlationId ?? null,
      });
    }
    const offers = await tx.rideOffer.findMany({
      where: { rideId: input.rideId },
      select: { id: true, driverProfileId: true },
    });
    return { outstandingOffers, closedSessionIds, offers };
  });

  if (result.closedSessionIds.length > 0) DispatchMetrics.increment('noDriverFound');
  try {
    await Promise.allSettled([
      DispatchRedis.clearRideSession(input.rideId),
      ...result.offers.map((offer) => DispatchRedis.clearOffer(offer.id, offer.driverProfileId)),
    ]);
  } catch {
    // Best effort only.
  }
};

export const cleanupRedisForRideOffers = async (
  rideId: string,
  offers: Array<{ offerId: string; driverProfileId: string }>,
): Promise<void> => {
  try {
    await DispatchRedis.clearRideSession(rideId);
    await Promise.allSettled(
      offers.map((offer) => DispatchRedis.clearOffer(offer.offerId, offer.driverProfileId)),
    );
  } catch {
    // Best effort only.
  }
};

export const clearOfferAndRideRedis = async (input: {
  offerId: string;
  driverProfileId: string;
  rideId?: string;
}): Promise<void> => {
  try {
    await DispatchRedis.clearOffer(input.offerId, input.driverProfileId);
    if (input.rideId) await DispatchRedis.clearRideSession(input.rideId);
  } catch (err) {
    logDispatch('warn', {
      operation: 'redis:cleanup_offer',
      rideId: input.rideId,
      offerId: input.offerId,
      code: 'DISPATCH_REDIS_CLEANUP_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }
};

export const readDispatchRedisValue = async (key: string): Promise<string | null> => {
  try {
    return await redis.get(key);
  } catch {
    return null;
  }
};
