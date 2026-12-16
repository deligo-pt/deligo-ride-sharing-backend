import { Prisma } from '@prisma/client';
import { loadScheduledRideConfig } from '../modules/ride/ride.config';
import prisma from '../config/db';
import {
  NotificationService,
  logNotificationFailure,
} from '../modules/notification/notification.service';
import { PromotionService } from '../modules/promotion/promotion.service';
import { addBusyRetryJob, type ScheduledRideJobData } from './ride.queue';
import { transitionRide } from '../modules/ride/ride.lifecycle.service';
import { enqueueRideEvent } from '../modules/ride/ride.events';
import { RideMetrics } from '../modules/ride/ride.observability';
import { startDispatchForRide } from '../modules/dispatch/dispatch.orchestrator.service';

/** What the processor needs from a BullMQ job (so it can be run without a queue). */
export interface ScheduledRideJob {
  data: ScheduledRideJobData;
  /** How many earlier attempts of THIS job failed. 0 on the first run. */
  attemptsMade: number;
}

export type ScheduledRideOutcome =
  | 'DISPATCHED'
  | 'REDISPATCHED'
  | 'SKIPPED_NOT_FOUND'
  | 'SKIPPED_NOT_SCHEDULED'
  /** The customer has another open ride: dispatch was deferred to a later attempt. */
  | 'RETRY_SCHEDULED'
  /** The pickup window passed or the retries ran out: the ride was cancelled, never dispatched. */
  | 'EXPIRED';

/** Seams for tests; production uses the defaults. */
export interface ScheduledRideDeps {
  now: () => Date;
  scheduleBusyRetry: (rideId: string, busyRetry: number, delayMs: number) => Promise<void>;
}

const defaultDeps: ScheduledRideDeps = {
  now: () => new Date(),
  scheduleBusyRetry: addBusyRetryJob,
};

export type ScheduledRideExpiryReason =
  | 'DISPATCH_WINDOW_PASSED'
  | 'CUSTOMER_BUSY_RETRIES_EXHAUSTED';

const EXPIRY_TEXT: Record<ScheduledRideExpiryReason, { reason: string; message: string }> = {
  DISPATCH_WINDOW_PASSED: {
    reason: 'SCHEDULED_DISPATCH_EXPIRED: the pickup time passed before a driver search could start',
    message:
      'We could not start looking for a driver in time, so your scheduled ride was cancelled. You were not charged.',
  },
  CUSTOMER_BUSY_RETRIES_EXHAUSTED: {
    reason:
      'SCHEDULED_DISPATCH_EXPIRED: another ride of the customer was still open at pickup time',
    message:
      'Your scheduled ride could not start because you still had another ride open, so it was cancelled. You were not charged.',
  },
};

/**
 * Terminal handling: guarded `SCHEDULED -> CANCELLED` (only one run can win it), the promo code is
 * released, and the customer is told once, by the run that actually cancelled.
 */
const expireScheduledRide = async (
  ride: { id: string; customerUserId: string },
  why: ScheduledRideExpiryReason,
  now: Date,
): Promise<ScheduledRideOutcome> => {
  const cancelled = await prisma.$transaction(async (tx) => {
    const current = await tx.ride.findUnique({
      where: { id: ride.id },
      select: { id: true, status: true, version: true, isDeleted: true },
    });
    if (!current || current.isDeleted || current.status !== 'SCHEDULED') return false;

    try {
      await transitionRide({
        tx,
        ride: current,
        action: 'CANCEL',
        actor: { id: null, role: 'SYSTEM' },
        source: 'SCHEDULER',
        reason: EXPIRY_TEXT[why].reason,
        metadata: { scheduledExpiry: why },
        data: {
          cancelledAt: now,
          cancellationReason: EXPIRY_TEXT[why].reason,
          promoDiscount: 0,
        },
      });
    } catch {
      // A concurrent activation/cancel already moved the ride: this run loses cleanly.
      return false;
    }

    await PromotionService.releaseRidePromo(tx, ride.id);
    await enqueueRideEvent(tx, {
      rideId: ride.id,
      eventType: 'RIDE_CANCELLED',
      payload: {
        rideId: ride.id,
        previousStatus: 'SCHEDULED',
        cancelledBy: null,
        cancelledByRole: 'SYSTEM',
        actorType: 'SYSTEM',
        reason: EXPIRY_TEXT[why].reason,
        refundRequested: true,
        stoppedDispatch: true,
      },
    });
    return true;
  });

  if (!cancelled) return 'SKIPPED_NOT_SCHEDULED';

  console.warn(
    `[RideWorker] Scheduled ride ${ride.id} expired (${why}); cancelled, not dispatched.`,
  );
  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: 'CANCELLED',
    updatedBy: 'SYSTEM',
    reason: EXPIRY_TEXT[why].reason,
  });
  void NotificationService.dispatch({
    userId: ride.customerUserId,
    type: 'RIDE_CANCELLED',
    title: 'Scheduled ride cancelled',
    message: EXPIRY_TEXT[why].message,
    data: { rideId: ride.id },
  }).catch(logNotificationFailure('scheduled-ride-expired'));
  return 'EXPIRED';
};

/**
 * Part 14 — the scheduled Ride was committed into SEARCHING (or an older REQUESTED row is being
 * retried). Start/resume the durable Part 14 dispatch session instead of running a local discovery
 * loop inside the processor.
 */
const startScheduledDispatch = async (rideId: string): Promise<void> => {
  const result = await startDispatchForRide(rideId);
  console.info(
    `[RideWorker] Ride ${rideId} dispatched through Part 14 to ${result.offeredDriverUserIds.length} driver(s)`,
  );
};

/**
 * Dispatches a SCHEDULED ride. Safe to run twice (duplicate delivery, stalled-job recovery, manual
 * re-add): every state change is a guarded update on the status the run expects, so a ride that
 * has already moved on (REQUESTED, ACCEPTED, IN_PROGRESS, CANCELLED, ...) is never touched, and
 * drivers are only notified by the run that made the transition.
 *
 * Customer busy: the ride stays SCHEDULED and the next attempt is queued (bounded by the retry
 * limit and by the pickup window, the rides.scheduled.* settings). When the window has passed or the
 * retries are used up, the ride is cancelled and the customer told: it is never dispatched late.
 *
 * A retry after a FAILED attempt (attemptsMade > 0) may notify again for a ride that is still
 * REQUESTED without a driver, because the failure may have happened before anyone was notified.
 */
export async function processScheduledRide(
  job: ScheduledRideJob,
  deps: ScheduledRideDeps = defaultDeps,
): Promise<ScheduledRideOutcome> {
  const { rideId } = job.data;

  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      id: true,
      status: true,
      driverProfileId: true,
      scheduledAt: true,
      pickupLatitude: true,
      pickupLongitude: true,
      vehicleType: true,
      pickupAddress: true,
      customerProfile: { select: { userId: true } },
    },
  });

  if (!ride) {
    console.warn(`[RideWorker] Ride ${rideId} not found. Skipping.`);
    return 'SKIPPED_NOT_FOUND';
  }

  if (ride.status !== 'SCHEDULED') {
    if (job.attemptsMade > 0 && ride.status === 'REQUESTED' && ride.driverProfileId === null) {
      await prisma.$transaction(async (tx) => {
        const current = await tx.ride.findUnique({
          where: { id: rideId },
          select: { id: true, status: true, version: true, isDeleted: true, rideReference: true },
        });
        if (!current || current.isDeleted || current.status !== 'REQUESTED') return;
        const started = await transitionRide({
          tx,
          ride: current,
          action: 'START_SEARCH',
          actor: { id: null, role: 'SYSTEM' },
          source: 'SCHEDULER',
          reason: 'Scheduled ride retry moved to driver search',
          idempotent: true,
        });
        if (started.changed) {
          await enqueueRideEvent(tx, {
            rideId,
            eventType: 'RIDE_SEARCH_STARTED',
            payload: { rideId, rideReference: current.rideReference },
          });
        }
      });
      await startScheduledDispatch(rideId);
      return 'REDISPATCHED';
    }
    console.info(
      `[RideWorker] Ride ${rideId} is ${ride.status}, not SCHEDULED. Skipping (duplicate or already handled).`,
    );
    return 'SKIPPED_NOT_SCHEDULED';
  }

  const now = deps.now();
  const { dispatchGraceMs, busyRetryDelayMs, maxBusyRetries } = await loadScheduledRideConfig();
  const deadline = ride.scheduledAt ? ride.scheduledAt.getTime() + dispatchGraceMs : null;
  const expiring = { id: ride.id, customerUserId: ride.customerProfile.userId };

  if (deadline !== null && now.getTime() > deadline) {
    return expireScheduledRide(expiring, 'DISPATCH_WINDOW_PASSED', now);
  }

  let activated: boolean;
  try {
    activated = await prisma.$transaction(async (tx) => {
      const current = await tx.ride.findUnique({
        where: { id: rideId },
        select: { id: true, status: true, version: true, isDeleted: true },
      });
      if (!current || current.isDeleted || current.status !== 'SCHEDULED') return false;

      try {
        const activated = await transitionRide({
          tx,
          ride: current,
          action: 'ACTIVATE',
          actor: { id: null, role: 'SYSTEM' },
          source: 'SCHEDULER',
          reason: 'Scheduled pickup window reached',
          metadata: { scheduledAt: ride.scheduledAt?.toISOString() ?? null },
          data: { requestedAt: now },
          idempotent: true,
        });
        if (!activated.changed) return false;

        // Part 14 §5: Part 13 commits the Ride in SEARCHING before handing off to dispatch.
        const searching = await transitionRide({
          tx,
          ride: activated.ride,
          action: 'START_SEARCH',
          actor: { id: null, role: 'SYSTEM' },
          source: 'SCHEDULER',
          reason: 'Scheduled ride activated; driver search started',
          idempotent: true,
        });
        await enqueueRideEvent(tx, {
          rideId,
          eventType: 'RIDE_SEARCH_STARTED',
          payload: {
            rideId,
            rideReference: activated.ride.rideReference,
            vehicleType: activated.ride.vehicleType,
            pickup: {
              lat: activated.ride.pickupLatitude,
              lng: activated.ride.pickupLongitude,
            },
          },
        });
        return searching.changed || activated.changed;
      } catch (err) {
        // A concurrent duplicate job already moved the Ride out of SCHEDULED; this run loses
        // cleanly instead of surfacing a conflict from the guarded transition.
        if (
          err &&
          typeof err === 'object' &&
          'code' in err &&
          ['RIDE_OPERATION_CONFLICT', 'INVALID_RIDE_TRANSITION'].includes(
            String((err as { code?: string }).code),
          )
        ) {
          return false;
        }
        throw err;
      }
    });
  } catch (err) {
    // rides_customerId_active_key: the customer already has a ride in progress or waiting.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;

    const nextRetry = (job.data.busyRetry ?? 0) + 1;
    const nextAt = now.getTime() + busyRetryDelayMs;
    if (nextRetry > maxBusyRetries || (deadline !== null && nextAt > deadline)) {
      return expireScheduledRide(expiring, 'CUSTOMER_BUSY_RETRIES_EXHAUSTED', now);
    }

    // Idempotent: the job ID is fixed per (ride, retry number). If this throws, the queue's own
    // attempts re-run this job and arrive here again; the ride is still SCHEDULED.
    await deps.scheduleBusyRetry(rideId, nextRetry, busyRetryDelayMs);
    console.info(
      `[RideWorker] Ride ${rideId}: customer has another open ride. Retry ${nextRetry}/${maxBusyRetries} queued.`,
    );
    return 'RETRY_SCHEDULED';
  }

  if (activated) {
    try {
      await startScheduledDispatch(ride.id);
    } catch (err) {
      RideMetrics.increment('dispatchIntegrationFailures');
      throw err;
    }
    return 'DISPATCHED';
  }

  // Lost the race: another run or a cancellation changed the ride between our read and our write.
  return 'SKIPPED_NOT_SCHEDULED';
}
