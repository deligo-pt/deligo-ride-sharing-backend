import prisma from '../../config/db';
import { DispatchRedis } from '../../utils/redis';
import { asDriverId } from '../../types/identity';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { releaseRideAssignmentForReassignment } from '../ride/ride.assignment.service';
import type { RideTransitionActor } from '../ride/ride.lifecycle.service';
import { flushDispatchEvents } from './dispatch.events';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import { startDispatchForRide } from './dispatch.orchestrator.service';
import { ensureDispatchSessionForRide, transitionSession } from './dispatch.session.service';
import { ACTIVE_DISPATCH_SESSION_STATUSES } from './dispatch.session.service';

export interface ReassignRideInput {
  rideId: string;
  actor: RideTransitionActor;
  reason: string;
  correlationId?: string | null;
  excludePreviousDriver?: boolean;
}

export interface ReassignRideResult {
  rideId: string;
  previousDriverProfileId: string;
  sessionId: string | null;
  offeredDriverUserIds: string[];
}

/**
 * Part 14 §9 — authorized pre-pickup reassignment orchestration:
 *  1. Part 13 release validates permission/Ride state, records actor/reason and preserves history.
 *  2. Stale arrival state is cleared and the previous Driver's availability is reconciled by Part 13.
 *  3. A new DispatchSession/round starts, excluding the previous Driver when appropriate.
 *  4. Customer and affected Driver are notified.
 */
export const reassignRideWithNewDispatch = async (
  input: ReassignRideInput,
): Promise<ReassignRideResult> => {
  const released = await releaseRideAssignmentForReassignment({
    rideId: input.rideId,
    actor: input.actor,
    reason: input.reason,
    correlationId: input.correlationId ?? undefined,
  });

  // Close any still-active session from the old assignment epoch before starting a new one.
  const latestSession = await prisma.dispatchSession.findFirst({
    where: { rideId: input.rideId },
    orderBy: { createdAt: 'desc' },
  });
  const activeSessions = await prisma.dispatchSession.findMany({
    where: { rideId: input.rideId, status: { in: [...ACTIVE_DISPATCH_SESSION_STATUSES] } },
    select: { id: true, rideId: true, status: true },
  });
  for (const session of activeSessions) {
    await prisma.$transaction(async (tx) => {
      const current = await tx.dispatchSession.findUnique({ where: { id: session.id } });
      if (!current) return;
      await transitionSession(tx, current, 'CANCELLED', {
        reason: `Reassignment: ${input.reason}`,
        failureReason: 'REASSIGNED_TO_NEW_SEARCH',
        actorId: input.actor.id,
        actorRole: input.actor.role,
        correlationId: input.correlationId ?? null,
        action: 'SESSION_CLOSED_FOR_REASSIGNMENT',
      });
    });
  }

  // Clear Redis reservation/orchestration state for the released Ride and previous Driver.
  try {
    const offers = await prisma.rideOffer.findMany({
      where: { rideId: input.rideId },
      select: { id: true, driverProfileId: true },
    });
    await DispatchRedis.clearRideSession(input.rideId).catch(() => undefined);
    if (released.previousDriverProfileId) {
      await DispatchRedis.clearActiveRide(asDriverId(released.previousDriverProfileId)).catch(
        () => undefined,
      );
    }
    await Promise.allSettled(
      offers.map((offer) => DispatchRedis.clearOffer(offer.id, offer.driverProfileId)),
    );
  } catch {
    // Best effort.
  }

  const excludePrevious = input.excludePreviousDriver !== false;
  const ensured = await ensureDispatchSessionForRide({
    rideId: input.rideId,
    correlationId: input.correlationId ?? null,
    previousDriverProfileId: excludePrevious ? released.previousDriverProfileId : null,
    restartedFromSessionId: latestSession?.id ?? null,
    forceRestart: true,
    metadata: { reassignment: true, reason: input.reason },
  });

  const started = await startDispatchForRide(input.rideId, {
    correlationId: input.correlationId ?? null,
  });

  const ride = await prisma.ride.findUnique({
    where: { id: input.rideId },
    select: { customerProfile: { select: { userId: true } } },
  });
  if (ride) {
    void NotificationService.dispatch(
      {
        userId: ride.customerProfile.userId,
        type: 'RIDE_UPDATE',
        title: 'Looking for another driver',
        message: 'Your driver assignment changed. We are searching for another available driver.',
        data: { rideId: input.rideId, status: 'SEARCHING' },
      },
      ['IN_APP', 'WEBSOCKET', 'PUSH'],
    ).catch(logNotificationFailure('ride-reassignment-customer'));
  }
  if (released.previousDriverUserId) {
    void NotificationService.dispatch(
      {
        userId: released.previousDriverUserId,
        type: 'RIDE_UPDATE',
        title: 'Ride assignment released',
        message: 'Your assignment for this ride was released by dispatch.',
        data: { rideId: input.rideId },
      },
      ['IN_APP', 'WEBSOCKET'],
    ).catch(logNotificationFailure('ride-reassignment-previous-driver'));
  }

  DispatchMetrics.increment('reassignments');
  await flushDispatchEvents({ rideId: input.rideId }).catch(() => undefined);
  logDispatch('info', {
    operation: 'reassign_ride',
    rideId: input.rideId,
    sessionId: ensured.session.id,
    correlationId: input.correlationId,
    actorId: input.actor.id,
    actorRole: input.actor.role,
    metadata: {
      previousDriverProfileId: released.previousDriverProfileId,
      offeredDrivers: started.offeredDriverUserIds.length,
    },
  });

  return {
    rideId: input.rideId,
    previousDriverProfileId: released.previousDriverProfileId,
    sessionId: ensured.session.id,
    offeredDriverUserIds: started.offeredDriverUserIds,
  };
};
