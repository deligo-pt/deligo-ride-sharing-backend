import type { DispatchSession, Ride } from '@prisma/client';
import prisma from '../../config/db';
import { DispatchRedis } from '../../utils/redis';
import { EligibilityService } from '../driver/eligibility.service';
import { DispatchEligibilityService } from './dispatch.service';
import { markExpired, markNoDriverFound } from '../ride/ride.assignment.service';
import { dispatchRuntimeConfig } from './dispatch.config';
import { DispatchErrors } from './dispatch.errors';
import { discoverCandidatesForRide } from './dispatch.discovery.service';
import {
  createPendingDispatchOffer,
  deliverDispatchOffer,
} from './dispatch.offer.service';
import {
  enqueueDispatchEvent,
  flushDispatchEvents,
  recordDispatchHistory,
} from './dispatch.events';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import {
  ACTIVE_DISPATCH_SESSION_STATUSES,
  computeRadiusForRound,
  ensureDispatchSessionForRide,
  getActiveSessionForRide,
  transitionSession,
} from './dispatch.session.service';
import {
  closeActiveSessionsInTx,
  syncDispatchAfterAssignment,
  syncDispatchAfterTerminal,
  withdrawOutstandingOffersInTx,
} from './dispatch.sync.service';

export interface AdvanceResult {
  sessionId: string | null;
  status: string | null;
  offeredDriverUserIds: string[];
  outcome?: 'WAITING' | 'NO_CANDIDATES' | 'NO_DRIVER_FOUND' | 'EXPIRED' | 'SKIPPED';
}

const activeLiveOffersForSession = async (sessionId: string, now: Date) =>
  prisma.rideOffer.findMany({
    where: {
      dispatchSessionId: sessionId,
      status: { in: ['PENDING', 'SENT'] },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    include: { driverProfile: { select: { userId: true } } },
  });

const scheduleNextRoundOrFinalize = async (
  session: DispatchSession,
  ride: Ride,
  now: Date,
  reason: string,
): Promise<AdvanceResult> => {
  const startedAt = session.startedAt ?? session.createdAt;
  const timedOut =
    now.getTime() - startedAt.getTime() >= dispatchRuntimeConfig.maxDurationSeconds * 1_000;
  const roundsExhausted = session.searchRound >= dispatchRuntimeConfig.maxSearchRounds;

  if (timedOut || roundsExhausted) {
    const outcome = await finalizeExhaustedSession(
      session,
      ride,
      timedOut
        ? `DISPATCH_TIMEOUT: maximum dispatch duration reached (${reason})`
        : `DISPATCH_TIMEOUT: maximum search rounds reached (${reason})`,
    );
    return {
      sessionId: session.id,
      status: outcome.sessionStatus,
      offeredDriverUserIds: [],
      outcome: outcome.rideOutcome === 'EXPIRED' ? 'EXPIRED' : 'NO_DRIVER_FOUND',
    };
  }

  const nextRound = session.searchRound + 1;
  const radius = computeRadiusForRound(nextRound);
  const nextActionAt = new Date(now.getTime() + dispatchRuntimeConfig.retryDelaySeconds * 1_000);
  const updated = await prisma.$transaction(async (tx) => {
    const fresh = await tx.dispatchSession.findUnique({ where: { id: session.id } });
    if (!fresh || !ACTIVE_DISPATCH_SESSION_STATUSES.includes(fresh.status)) return null;
    const transitioned = await transitionSession(tx, fresh, 'SEARCHING', {
      reason,
      actorRole: 'DISPATCH',
      action: 'SEARCH_ROUND_ADVANCED',
      searchRound: nextRound,
      currentRadiusKm: radius,
      nextActionAt,
      metadata: { previousRound: session.searchRound, nextRound, radiusKm: radius },
    });
    if (!transitioned) return null;
    await recordDispatchHistory(tx, {
      dispatchSessionId: fresh.id,
      rideId: ride.id,
      action: 'ROUND_EXPANDED',
      fromStatus: fresh.status,
      toStatus: 'SEARCHING',
      actorRole: 'DISPATCH',
      reason,
      metadata: { nextRound, radiusKm: radius },
    });
    return transitioned;
  });

  if (updated) {
    logDispatch('info', {
      operation: 'advance_search_round',
      rideId: ride.id,
      sessionId: session.id,
      previousStatus: session.status,
      newStatus: 'SEARCHING',
      metadata: { nextRound, radiusKm: radius, nextActionAt: nextActionAt.toISOString() },
    });
  }
  return {
    sessionId: session.id,
    status: 'SEARCHING',
    offeredDriverUserIds: [],
    outcome: 'NO_CANDIDATES',
  };
};

const finalizeExhaustedSession = async (
  session: DispatchSession,
  ride: Ride,
  reason: string,
): Promise<{ rideOutcome: 'NO_DRIVER_FOUND' | 'EXPIRED'; sessionStatus: string }> => {
  const freshRide = await prisma.ride.findUnique({
    where: { id: ride.id },
    select: { id: true, status: true, isDeleted: true, _count: { select: { offers: true } } },
  });
  if (!freshRide || freshRide.isDeleted) {
    return { rideOutcome: 'EXPIRED', sessionStatus: 'FAILED' };
  }
  if (freshRide.status !== 'SEARCHING') {
    // A concurrent accept/cancel won; reconcile dispatch state without touching the Ride.
    const fullRide = await prisma.ride.findUnique({ where: { id: ride.id } });
    if (fullRide?.driverProfileId && ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS'].includes(fullRide.status)) {
      await syncDispatchAfterAssignment({
        rideId: fullRide.id,
        winningDriverProfileId: fullRide.driverProfileId,
      });
    } else if (fullRide) {
      await syncDispatchAfterTerminal({
        rideId: fullRide.id,
        rideStatus: fullRide.status,
        reason,
      });
    }
    return { rideOutcome: 'EXPIRED', sessionStatus: 'FAILED' };
  }

  const hasOffers = freshRide._count.offers > 0;
  const rideOutcome: 'NO_DRIVER_FOUND' | 'EXPIRED' = hasOffers ? 'EXPIRED' : 'NO_DRIVER_FOUND';

  try {
    if (hasOffers) {
      await markExpired({ rideId: ride.id, reason });
    } else {
      await markNoDriverFound({ rideId: ride.id, reason });
    }
  } catch (err) {
    logDispatch('warn', {
      operation: 'finalize_exhausted',
      rideId: ride.id,
      sessionId: session.id,
      code: 'FINALIZE_SKIPPED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
    const latest = await prisma.ride.findUnique({ where: { id: ride.id } });
    if (latest?.driverProfileId) {
      await syncDispatchAfterAssignment({
        rideId: ride.id,
        winningDriverProfileId: latest.driverProfileId,
      });
    } else if (latest) {
      await syncDispatchAfterTerminal({ rideId: ride.id, rideStatus: latest.status, reason });
    }
    return { rideOutcome, sessionStatus: 'FAILED' };
  }

  await prisma.$transaction(async (tx) => {
    await withdrawOutstandingOffersInTx(tx, ride.id, reason, {
      actorRole: 'SYSTEM',
    });
    const current = await tx.dispatchSession.findUnique({ where: { id: session.id } });
    if (current && ACTIVE_DISPATCH_SESSION_STATUSES.includes(current.status)) {
      const closed = await transitionSession(tx, current, 'NO_DRIVER_FOUND', {
        reason,
        failureReason: reason,
        actorRole: 'SYSTEM',
        action: 'SESSION_EXHAUSTED',
        metadata: { rideOutcome },
      });
      if (closed) {
        await enqueueDispatchEvent(tx, {
          eventType: 'DISPATCH_FAILED',
          rideId: ride.id,
          sessionId: closed.id,
          idempotencyKey: `dispatch.failed:${closed.id}:${rideOutcome}`,
          payload: {
            version: 1,
            timestamp: new Date().toISOString(),
            rideId: ride.id,
            sessionId: closed.id,
            outcome: rideOutcome,
            reason,
          },
        });
      }
    } else {
      await closeActiveSessionsInTx(tx, ride.id, 'NO_DRIVER_FOUND', {
        reason,
        failureReason: reason,
        actorRole: 'SYSTEM',
        action: 'SESSION_EXHAUSTED',
        metadata: { rideOutcome },
      });
    }
  });

  DispatchMetrics.increment('noDriverFound');
  void flushDispatchEvents({ rideId: ride.id }).catch(() => undefined);
  logDispatch('info', {
    operation: 'finalize_exhausted',
    rideId: ride.id,
    sessionId: session.id,
    previousStatus: session.status,
    newStatus: 'NO_DRIVER_FOUND',
    metadata: { rideOutcome },
  });
  return { rideOutcome, sessionStatus: 'NO_DRIVER_FOUND' };
};

export const advanceDispatchSession = async (
  sessionId: string,
  options: { now?: Date; correlationId?: string | null } = {},
): Promise<AdvanceResult> => {
  const now = options.now ?? new Date();
  const session = await prisma.dispatchSession.findUnique({ where: { id: sessionId } });
  if (!session) return { sessionId: null, status: null, offeredDriverUserIds: [], outcome: 'SKIPPED' };
  if (!ACTIVE_DISPATCH_SESSION_STATUSES.includes(session.status)) {
    return {
      sessionId: session.id,
      status: session.status,
      offeredDriverUserIds: [],
      outcome: 'SKIPPED',
    };
  }

  const ride = await prisma.ride.findUnique({ where: { id: session.rideId } });
  if (!ride || ride.isDeleted) {
    return { sessionId: session.id, status: session.status, offeredDriverUserIds: [], outcome: 'SKIPPED' };
  }
  if (ride.status !== 'SEARCHING') {
    if (ride.driverProfileId) {
      await syncDispatchAfterAssignment({
        rideId: ride.id,
        winningDriverProfileId: ride.driverProfileId,
      });
    } else {
      await syncDispatchAfterTerminal({
        rideId: ride.id,
        rideStatus: ride.status,
        correlationId: options.correlationId ?? null,
      });
    }
    return { sessionId: session.id, status: 'SKIPPED', offeredDriverUserIds: [], outcome: 'SKIPPED' };
  }

  // Max duration guard applies even when an offer is still outstanding.
  const startedAt = session.startedAt ?? session.createdAt;
  if (
    now.getTime() - startedAt.getTime() >=
    dispatchRuntimeConfig.maxDurationSeconds * 1_000
  ) {
    const outcome = await finalizeExhaustedSession(
      session,
      ride,
      `DISPATCH_TIMEOUT: maximum dispatch duration reached`,
    );
    return {
      sessionId: session.id,
      status: outcome.sessionStatus,
      offeredDriverUserIds: [],
      outcome: outcome.rideOutcome === 'EXPIRED' ? 'EXPIRED' : 'NO_DRIVER_FOUND',
    };
  }

  const liveOffers = await activeLiveOffersForSession(session.id, now);
  if (liveOffers.length > 0) {
    // Ensure a crashed delivery step is retried for PENDING rows.
    for (const offer of liveOffers) {
      if (offer.status === 'PENDING') {
        await deliverDispatchOffer(offer.id, { now, correlationId: options.correlationId }).catch(
          () => undefined,
        );
      }
    }
    const refreshed = await activeLiveOffersForSession(session.id, now);
    return {
      sessionId: session.id,
      status: session.status,
      offeredDriverUserIds: refreshed.map((offer) => offer.driverProfile.userId),
      outcome: 'WAITING',
    };
  }

  if (session.nextActionAt && session.nextActionAt.getTime() > now.getTime()) {
    return {
      sessionId: session.id,
      status: session.status,
      offeredDriverUserIds: [],
      outcome: 'WAITING',
    };
  }

  let candidates;
  try {
    candidates = await discoverCandidatesForRide({ ride, session, now });
  } catch (err) {
    if (err instanceof Error && (err as { code?: string }).code === 'DISPATCH_REDIS_UNAVAILABLE') {
      const nextActionAt = new Date(
        now.getTime() + dispatchRuntimeConfig.retryDelaySeconds * 1_000,
      );
      await prisma.dispatchSession.updateMany({
        where: { id: session.id, status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
        data: { nextActionAt, lastActionAt: now },
      });
      logDispatch('warn', {
        operation: 'advance_session:redis_unavailable',
        rideId: ride.id,
        sessionId: session.id,
        code: 'DISPATCH_REDIS_UNAVAILABLE',
        metadata: { nextActionAt: nextActionAt.toISOString() },
      });
      return {
        sessionId: session.id,
        status: session.status,
        offeredDriverUserIds: [],
        outcome: 'WAITING',
      };
    }
    throw err;
  }

  if (candidates.length === 0) {
    return scheduleNextRoundOrFinalize(session, ride, now, 'No eligible driver found in radius');
  }

  const gate = await DispatchEligibilityService.gateCandidates(
    candidates.map((candidate) => candidate.driverUserId),
    { vehicleType: ride.vehicleType, rideId: ride.id },
  );
  const eligibleSet = new Set(gate.eligibleUserIds);
  const eligibleCandidates = candidates.filter((candidate) =>
    eligibleSet.has(candidate.driverUserId),
  );

  if (eligibleCandidates.length === 0) {
    return scheduleNextRoundOrFinalize(
      session,
      ride,
      now,
      'All discovered candidates failed authoritative eligibility validation',
    );
  }

  const offeredDriverUserIds: string[] = [];
  let createdCount = 0;
  for (const candidate of eligibleCandidates) {
    if (createdCount >= dispatchRuntimeConfig.offerBatchSize) break;
    const created = await createPendingDispatchOffer({
      ride,
      session: {
        id: session.id,
        rideId: session.rideId,
        status: session.status,
        searchRound: session.searchRound,
      },
      candidate,
      correlationId: options.correlationId ?? null,
    });
    if (!created) continue;
    createdCount += 1;
    await deliverDispatchOffer(created.offerId, {
      now,
      correlationId: options.correlationId ?? null,
    }).catch((err: unknown) => {
      DispatchMetrics.increment('offerDeliveryFailures');
      logDispatch('error', {
        operation: 'deliver_created_offer',
        rideId: ride.id,
        sessionId: session.id,
        offerId: created.offerId,
        code: 'OFFER_DELIVERY_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    });
    offeredDriverUserIds.push(created.driverUserId);
  }

  if (createdCount === 0) {
    return scheduleNextRoundOrFinalize(
      session,
      ride,
      now,
      'Discovered candidates were unavailable or already reserved',
    );
  }

  void flushDispatchEvents({ rideId: ride.id }).catch(() => undefined);
  return {
    sessionId: session.id,
    status: 'WAITING_FOR_RESPONSE',
    offeredDriverUserIds,
    outcome: 'WAITING',
  };
};

export const advanceDispatchForRide = async (
  rideId: string,
  options: { now?: Date; correlationId?: string | null } = {},
): Promise<AdvanceResult> => {
  const session = await getActiveSessionForRide(rideId);
  if (!session) {
    return { sessionId: null, status: null, offeredDriverUserIds: [], outcome: 'SKIPPED' };
  }
  return advanceDispatchSession(session.id, options);
};

/**
 * Durable dispatch start entry point. Idempotent: a repeated call for a Ride with an active
 * session resumes that session instead of creating a duplicate offer/session.
 */
export const startDispatchForRide = async (
  rideId: string,
  options: { correlationId?: string | null; forceRestart?: boolean } = {},
): Promise<{ sessionId: string | null; offeredDriverUserIds: string[] }> => {
  try {
    const ensured = await ensureDispatchSessionForRide({
      rideId,
      correlationId: options.correlationId ?? null,
      forceRestart: options.forceRestart,
    });
    if (ensured.pausedByAdmin) {
      return { sessionId: ensured.session.id, offeredDriverUserIds: [] };
    }
    const advanced = await advanceDispatchSession(ensured.session.id, {
      correlationId: options.correlationId ?? null,
    });
    await flushDispatchEvents({ rideId }).catch(() => undefined);
    return {
      sessionId: ensured.session.id,
      offeredDriverUserIds: advanced.offeredDriverUserIds,
    };
  } catch (err) {
    if ((err as { code?: string }).code === 'DISPATCH_NOT_RETRYABLE') {
      return { sessionId: null, offeredDriverUserIds: [] };
    }
    throw err;
  }
};

export const reconcileStuckDispatchSessions = async (
  options: { now?: Date; limit?: number } = {},
): Promise<{ scanned: number; advanced: number }> => {
  const now = options.now ?? new Date();
  const staleBefore = new Date(
    now.getTime() - dispatchRuntimeConfig.stuckSessionGraceSeconds * 1_000,
  );
  const sessions = await prisma.dispatchSession.findMany({
    where: {
      status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] },
      OR: [
        { nextActionAt: { lte: now } },
        { nextActionAt: null, updatedAt: { lte: staleBefore } },
        { leaseExpiresAt: { lt: now } },
      ],
    },
    orderBy: { updatedAt: 'asc' },
    take: options.limit ?? 100,
    select: { id: true },
  });

  let advanced = 0;
  for (const session of sessions) {
    try {
      const result = await advanceDispatchSession(session.id, { now });
      if (result.outcome !== 'SKIPPED') advanced += 1;
    } catch (err) {
      DispatchMetrics.increment('workerErrors');
      logDispatch('error', {
        operation: 'reconcile_stuck_session',
        sessionId: session.id,
        code: 'WORKER_ERROR',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }
  return { scanned: sessions.length, advanced };
};

export const recoverUnstartedDispatchRides = async (
  options: { limit?: number; correlationId?: string | null } = {},
): Promise<{ scanned: number; started: number }> => {
  const rides = await prisma.ride.findMany({
    where: {
      status: 'SEARCHING',
      isDeleted: false,
      dispatchSessions: {
        none: { status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
      },
    },
    orderBy: [{ searchStartedAt: 'asc' }, { requestedAt: 'asc' }],
    take: options.limit ?? 100,
    select: { id: true },
  });

  let started = 0;
  for (const ride of rides) {
    try {
      const latest = await prisma.dispatchSession.findFirst({
        where: { rideId: ride.id },
        orderBy: { createdAt: 'desc' },
      });
      if (latest) {
        const meta = latest.metadata as Record<string, unknown> | null;
        const adminStopped =
          latest.status === 'CANCELLED' &&
          (meta?.adminStopped === true ||
            (latest.failureReason ?? '').toUpperCase().startsWith('ADMIN_STOPPED'));
        // FAILED/CANCELLED sessions are retried only by the authorized Admin retry endpoint.
        if (adminStopped || ['FAILED', 'CANCELLED', 'NO_DRIVER_FOUND', 'ASSIGNED'].includes(latest.status)) {
          continue;
        }
      }
      const result = await startDispatchForRide(ride.id, {
        correlationId: options.correlationId ?? null,
      });
      if (result.sessionId) started += 1;
    } catch (err) {
      DispatchMetrics.increment('workerErrors');
      logDispatch('error', {
        operation: 'recover_dispatch_start',
        rideId: ride.id,
        code: 'WORKER_ERROR',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }
  return { scanned: rides.length, started };
};

export const reconcileEligibilityForActiveOffers = async (
  options: { now?: Date; limit?: number } = {},
): Promise<{ checked: number; withdrawn: number; rideIds: string[] }> => {
  const now = options.now ?? new Date();
  const offers = await prisma.rideOffer.findMany({
    where: {
      status: { in: ['PENDING', 'SENT'] },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { offeredAt: 'asc' },
    take: options.limit ?? 100,
    include: {
      ride: { select: { id: true, vehicleType: true } },
      driverProfile: { select: { id: true, userId: true } },
    },
  });

  const rideIds = new Set<string>();
  let withdrawn = 0;
  for (const offer of offers) {
    const qualified = await (async (): Promise<boolean> => {
      try {
        const validation = await EligibilityService.validateDriverForDispatch(
          offer.driverProfile.userId,
          { vehicleType: offer.ride.vehicleType },
        );
        return validation.result?.qualified ?? validation.status === 'ELIGIBLE';
      } catch {
        return false;
      }
    })();
    if (qualified) continue;

    const result = await prisma.$transaction(async (tx) => {
      const changed = await tx.rideOffer.updateMany({
        where: { id: offer.id, status: { in: ['PENDING', 'SENT'] } },
        data: {
          status: 'WITHDRAWN',
          withdrawnAt: now,
          respondedAt: now,
          rejectionReason: 'Driver became ineligible',
        },
      });
      if (changed.count === 0) return false;
      await tx.dispatchAttempt.updateMany({
        where: { offerId: offer.id, status: { in: ['PENDING', 'SENT'] } },
        data: {
          status: 'WITHDRAWN',
          respondedAt: now,
          rejectionReason: 'Driver became ineligible',
        },
      });
      if (offer.dispatchSessionId) {
        await recordDispatchHistory(tx, {
          dispatchSessionId: offer.dispatchSessionId,
          rideId: offer.rideId,
          offerId: offer.id,
          action: 'OFFER_WITHDRAWN_INELIGIBLE',
          fromStatus: offer.status,
          toStatus: 'WITHDRAWN',
          actorRole: 'SYSTEM',
          reason: 'Driver eligibility changed',
        });
        const session = await tx.dispatchSession.findUnique({
          where: { id: offer.dispatchSessionId },
        });
        const remaining = await tx.rideOffer.count({
          where: {
            dispatchSessionId: offer.dispatchSessionId,
            status: { in: ['PENDING', 'SENT'] },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        });
        if (session && ACTIVE_DISPATCH_SESSION_STATUSES.includes(session.status) && remaining === 0) {
          await transitionSession(tx, session, 'SEARCHING', {
            reason: 'Offered Driver became ineligible; continuing dispatch',
            actorRole: 'SYSTEM',
            action: 'ELIGIBILITY_RECONCILIATION',
            offerId: offer.id,
            nextActionAt: now,
          });
        }
      }
      await enqueueDispatchEvent(tx, {
        eventType: 'DRIVER_ELIGIBILITY_CHANGED',
        rideId: offer.rideId,
        sessionId: offer.dispatchSessionId,
        offerId: offer.id,
        driverProfileId: offer.driverProfileId,
        idempotencyKey: `driver.eligibility.changed:${offer.id}`,
        payload: {
          version: 1,
          timestamp: now.toISOString(),
          rideId: offer.rideId,
          offerId: offer.id,
          driverProfileId: offer.driverProfileId,
          standingEligible: false,
        },
      });
      return true;
    });
    if (result) {
      withdrawn += 1;
      rideIds.add(offer.rideId);
      DispatchMetrics.increment('offersWithdrawn');
      try {
        await DispatchRedis.clearOffer(offer.id, offer.driverProfileId);
      } catch {
        // best effort
      }
    }
  }
  return { checked: offers.length, withdrawn, rideIds: [...rideIds] };
};

export interface StaleSearchFinalizationResult {
  scanned: number;
  expired: number;
  noDriverFound: number;
  skipped: number;
}

/**
 * Part 14 §10/§13 — the single authoritative stale-search exhaustion sweep. Part 13's legacy
 * maintenance function delegates here so there is never a second process independently deciding
 * NO_DRIVER_FOUND / EXPIRED.
 */
export const finalizeStaleDispatchSearches = async (
  options: { now?: Date; limit?: number } = {},
): Promise<StaleSearchFinalizationResult> => {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 100;
  const cutoff = new Date(now.getTime() - dispatchRuntimeConfig.maxDurationSeconds * 1_000);

  const rides = await prisma.ride.findMany({
    where: {
      status: 'SEARCHING',
      isDeleted: false,
      OR: [
        { searchStartedAt: { lte: cutoff } },
        { searchStartedAt: null, requestedAt: { lte: cutoff } },
      ],
    },
    orderBy: [{ searchStartedAt: 'asc' }, { requestedAt: 'asc' }],
    take: limit,
    select: {
      id: true,
      rideReference: true,
      customerProfile: { select: { userId: true } },
      _count: { select: { offers: true } },
      dispatchSessions: {
        where: { status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
        select: { id: true },
        take: 1,
      },
    },
  });

  const result: StaleSearchFinalizationResult = {
    scanned: rides.length,
    expired: 0,
    noDriverFound: 0,
    skipped: 0,
  };

  for (const ride of rides) {
    try {
      const activeSession = ride.dispatchSessions[0];
      if (activeSession) {
        // The session engine owns the outcome; its max-duration guard finalizes when due.
        await advanceDispatchSession(activeSession.id, { now });
        result.skipped += 1;
        continue;
      }
      const latestSession = await prisma.dispatchSession.findFirst({
        where: { rideId: ride.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (latestSession) {
        // A closed session exists (e.g. admin-stopped): Part 14 sweep still ensures the Ride does
        // not stay SEARCHING forever once its dispatch window has elapsed.
      }
      const reason =
        ride._count.offers === 0
          ? 'DISPATCH_TIMEOUT: no eligible driver was offered this ride'
          : 'DISPATCH_TIMEOUT: no driver accepted the ride before the search window closed';
      if (ride._count.offers === 0) {
        await markNoDriverFound({ rideId: ride.id, reason });
        result.noDriverFound += 1;
      } else {
        await markExpired({ rideId: ride.id, reason });
        result.expired += 1;
      }
      await syncDispatchAfterTerminal({
        rideId: ride.id,
        rideStatus: ride._count.offers === 0 ? 'NO_DRIVER_FOUND' : 'EXPIRED',
        reason,
      });
      logDispatch('info', {
        operation: 'maintenance:stale_search',
        rideId: ride.id,
        rideReference: ride.rideReference,
        previousStatus: 'SEARCHING',
        newStatus: ride._count.offers === 0 ? 'NO_DRIVER_FOUND' : 'EXPIRED',
      });
    } catch (err) {
      result.skipped += 1;
      logDispatch('warn', {
        operation: 'maintenance:stale_search',
        rideId: ride.id,
        rideReference: ride.rideReference,
        code: 'SWEEP_SKIPPED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }
  return result;
};

export { DispatchErrors };
