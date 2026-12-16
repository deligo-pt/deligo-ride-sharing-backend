import { AdminAuditService, validateAuditReason } from '../admin/admin-audit.service';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import prisma from '../../config/db';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { recordRideAudit } from '../ride/ride.audit';
import { RideErrors } from '../ride/ride.errors';
import { DispatchErrors } from './dispatch.errors';
import { flushDispatchEvents, enqueueDispatchEvent } from './dispatch.events';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import { advanceDispatchForRide } from './dispatch.orchestrator.service';
import {
  ensureDispatchSessionForRide,
  getActiveSessionForRide,
  getRideAttempts,
  getSessionDetails,
  listSessions,
  transitionSession,
} from './dispatch.session.service';
import { cleanupRedisForRideOffers, withdrawOutstandingOffersInTx } from './dispatch.sync.service';
import { presentAttemptAdmin, presentSessionAdmin } from './dispatch.presenter';

export const listDispatchSessionsAdmin = async (query: {
  page: number;
  limit: number;
  status?: Parameters<typeof listSessions>[0]['status'];
  rideId?: string;
}) => {
  const { rows, total } = await listSessions(query);
  return {
    sessions: rows.map((row) => presentSessionAdmin(row)),
    total,
  };
};

export const getDispatchSessionAdmin = async (sessionId: string) => {
  const session = await getSessionDetails(sessionId);
  return presentSessionAdmin(session);
};

export const getDispatchRideAttemptsAdmin = async (rideId: string) => {
  const { ride, attempts } = await getRideAttempts(rideId);
  return {
    ride: { id: ride.id, rideReference: ride.rideReference, status: ride.status },
    attempts: attempts.map((attempt) => presentAttemptAdmin(attempt)),
  };
};

export const retryDispatchForRideAdmin = async (input: {
  rideId: string;
  actor: AdminActionContext;
  reason?: string;
  correlationId?: string | null;
}) => {
  const ride = await prisma.ride.findUnique({
    where: { id: input.rideId },
    select: { id: true, status: true, isDeleted: true },
  });
  if (!ride || ride.isDeleted) throw RideErrors.notFound(input.rideId);
  if (ride.status !== 'SEARCHING') {
    throw DispatchErrors.notRetryable(
      `Dispatch retry is only allowed for an active SEARCHING ride; this ride is ${ride.status}.`,
    );
  }
  const active = await getActiveSessionForRide(ride.id);
  if (active) throw DispatchErrors.alreadyActive();

  const latest = await prisma.dispatchSession.findFirst({
    where: { rideId: ride.id },
    orderBy: { createdAt: 'desc' },
    select: { id: true, previousDriverProfileId: true },
  });

  const reason = input.reason?.trim() || 'Authorized dispatch retry';
  const ensured = await ensureDispatchSessionForRide({
    rideId: ride.id,
    correlationId: input.correlationId ?? null,
    previousDriverProfileId: latest?.previousDriverProfileId ?? null,
    restartedFromSessionId: latest?.id ?? null,
    forceRestart: true,
    metadata: { adminRetry: true, reason, actorId: input.actor.userId },
    onCreated: (tx, session) =>
      AdminAuditService.record(tx, {
        ...adminAuditContext(input.actor),
        module: 'dispatch',
        eventType: 'dispatch.ride.retried',
        action: 'EXECUTE',
        resourceType: 'RIDE',
        resourceId: ride.id,
        permissionCode: 'admin:dispatch:retry',
        reason: input.reason && validateAuditReason(input.reason) === null ? input.reason : null,
        after: { sessionStatus: session.status, rideStatus: ride.status },
      }).then(() => undefined),
  });

  await recordRideAudit(prisma, {
    actorId: input.actor.userId,
    actorRole: input.actor.role,
    action: 'DISPATCH_RETRIED',
    resourceType: 'RIDE',
    resourceId: ride.id,
    rideId: ride.id,
    description: reason,
    before: { status: ride.status },
    after: { status: 'SEARCHING', sessionId: ensured.session.id },
    metadata: {
      reason,
      sessionId: ensured.session.id,
      previousSessionId: latest?.id ?? null,
      correlationId: input.correlationId ?? null,
    },
  });

  await advanceDispatchForRide(ride.id, { correlationId: input.correlationId ?? null });
  await flushDispatchEvents({ rideId: ride.id }).catch(() => undefined);
  DispatchMetrics.increment('retries');
  logDispatch('info', {
    operation: 'admin_retry_dispatch',
    rideId: ride.id,
    sessionId: ensured.session.id,
    actorId: input.actor.userId,
    actorRole: input.actor.role,
    correlationId: input.correlationId,
  });

  const details = await getSessionDetails(ensured.session.id);
  return presentSessionAdmin(details);
};

export const stopDispatchForRideAdmin = async (input: {
  rideId: string;
  actor: AdminActionContext;
  reason?: string;
  correlationId?: string | null;
}) => {
  const ride = await prisma.ride.findUnique({
    where: { id: input.rideId },
    select: { id: true, status: true, isDeleted: true },
  });
  if (!ride || ride.isDeleted) throw RideErrors.notFound(input.rideId);

  const active = await getActiveSessionForRide(ride.id);
  if (!active) {
    const latest = await prisma.dispatchSession.findFirst({
      where: { rideId: ride.id },
      orderBy: { createdAt: 'desc' },
    });
    if (!latest) throw DispatchErrors.sessionNotFound();
    const details = await getSessionDetails(latest.id);
    return presentSessionAdmin(details);
  }

  const reason = input.reason?.trim() || 'Dispatch stopped by admin';
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const session = await tx.dispatchSession.findUnique({ where: { id: active.id } });
    if (!session)
      return {
        sessionId: active.id,
        notices: [],
        offers: [] as Array<{ id: string; driverProfileId: string }>,
      };
    const outstanding = await withdrawOutstandingOffersInTx(tx, ride.id, reason, {
      actorId: input.actor.userId,
      actorRole: input.actor.role,
      correlationId: input.correlationId ?? null,
    });
    const closed = await transitionSession(tx, session, 'CANCELLED', {
      reason,
      failureReason: `ADMIN_STOPPED: ${reason}`,
      actorId: input.actor.userId,
      actorRole: input.actor.role,
      correlationId: input.correlationId ?? null,
      action: 'SESSION_STOPPED_BY_ADMIN',
      metadata: { adminStopped: true, reason, stoppedAt: now.toISOString() },
    });
    await enqueueDispatchEvent(tx, {
      eventType: 'DISPATCH_FAILED',
      rideId: ride.id,
      sessionId: active.id,
      idempotencyKey: `dispatch.failed:${active.id}:admin_stopped`,
      payload: {
        version: 1,
        timestamp: now.toISOString(),
        correlationId: input.correlationId ?? null,
        rideId: ride.id,
        sessionId: active.id,
        reason,
        outcome: 'ADMIN_STOPPED',
      },
      correlationId: input.correlationId ?? null,
    });
    const offers = await tx.rideOffer.findMany({
      where: { rideId: ride.id },
      select: { id: true, driverProfileId: true },
    });
    void closed;
    await AdminAuditService.record(tx, {
      ...adminAuditContext(input.actor),
      module: 'dispatch',
      eventType: 'dispatch.ride.stopped',
      action: 'CANCEL',
      resourceType: 'RIDE',
      resourceId: ride.id,
      permissionCode: 'admin:dispatch:stop',
      reason: input.reason,
      before: { sessionStatus: active.status, rideStatus: ride.status },
      after: { sessionStatus: 'CANCELLED', rideStatus: ride.status },
    });
    return {
      sessionId: active.id,
      notices: outstanding,
      offers,
    };
  });

  await recordRideAudit(prisma, {
    actorId: input.actor.userId,
    actorRole: input.actor.role,
    action: 'DISPATCH_STOPPED',
    resourceType: 'RIDE',
    resourceId: ride.id,
    rideId: ride.id,
    description: reason,
    before: { sessionStatus: active.status },
    after: { sessionStatus: 'CANCELLED', rideStatus: ride.status },
    metadata: {
      sessionId: active.id,
      reason,
      withdrawnOffers: result.notices.length,
      correlationId: input.correlationId ?? null,
    },
  });

  await cleanupRedisForRideOffers(
    ride.id,
    result.offers.map((offer) => ({ offerId: offer.id, driverProfileId: offer.driverProfileId })),
  );

  for (const notice of result.notices) {
    void NotificationService.dispatch(
      {
        userId: notice.driverUserId,
        type: 'RIDE_UPDATE',
        title: 'Ride no longer available',
        message: 'Dispatch for this ride was stopped before you accepted it.',
        data: { rideId: ride.id, offerId: notice.offerId },
      },
      ['IN_APP', 'WEBSOCKET'],
    ).catch(logNotificationFailure('dispatch-admin-stop-offer-withdrawn'));
  }

  await flushDispatchEvents({ rideId: ride.id }).catch(() => undefined);
  DispatchMetrics.increment('cancellations');
  logDispatch('info', {
    operation: 'admin_stop_dispatch',
    rideId: ride.id,
    sessionId: active.id,
    actorId: input.actor.userId,
    actorRole: input.actor.role,
    correlationId: input.correlationId,
    newStatus: 'CANCELLED',
  });

  const details = await getSessionDetails(result.sessionId);
  return presentSessionAdmin(details);
};
