import { Prisma, type Ride } from '@prisma/client';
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
import { isRidePrepaid } from '../modules/ride/ride.prepayment';
import { CancellationRecorder } from '../modules/cancellation-refund/cancellation.recorder';
import { startDispatchForRide } from '../modules/dispatch/dispatch.orchestrator.service';

export interface ScheduledRideJob {
  data: ScheduledRideJobData;
  attemptsMade: number;
}

export type ScheduledRideOutcome =
  | 'DISPATCHED'
  | 'AWAITING_PAYMENT'
  | 'REDISPATCHED'
  | 'SKIPPED_NOT_FOUND'
  | 'SKIPPED_NOT_SCHEDULED'
  | 'RETRY_SCHEDULED'
  | 'EXPIRED';
export interface ScheduledRideDeps {
  now: () => Date;
  scheduleBusyRetry: (rideId: string, busyRetry: number, delayMs: number) => Promise<void>;
}

const defaultDeps: ScheduledRideDeps = {
  now: () => new Date(),
  scheduleBusyRetry: addBusyRetryJob,
};

export type ScheduledRideExpiryReason =
  'DISPATCH_WINDOW_PASSED' | 'CUSTOMER_BUSY_RETRIES_EXHAUSTED';

const EXPIRY_TEXT: Record<ScheduledRideExpiryReason, { reason: string; message: string }> = {
  DISPATCH_WINDOW_PASSED: {
    reason: 'SCHEDULED_DISPATCH_EXPIRED: the pickup time passed before a driver search could start',
    message:
      'We could not start looking for a driver in time, so your scheduled ride was cancelled.',
  },
  CUSTOMER_BUSY_RETRIES_EXHAUSTED: {
    reason:
      'SCHEDULED_DISPATCH_EXPIRED: another ride of the customer was still open at pickup time',
    message:
      'Your scheduled ride could not start because you still had another ride open, so it was cancelled.',
  },
};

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

    let updated: Ride;
    try {
      ({ ride: updated } = await transitionRide({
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
      }));
    } catch {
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
    await CancellationRecorder.recordSystemInTx(tx, {
      ride: updated,
      previousStatus: 'SCHEDULED',
      reasonCode: 'REQUEST_EXPIRED',
      description: EXPIRY_TEXT[why].reason,
      at: now,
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
  const paid = await isRidePrepaid(prisma, ride.id);
  void NotificationService.dispatch({
    userId: ride.customerUserId,
    type: 'RIDE_CANCELLED',
    title: 'Scheduled ride cancelled',
    message: `${EXPIRY_TEXT[why].message} ${
      paid ? 'Your payment is being refunded.' : 'You were not charged.'
    }`,
    data: { rideId: ride.id },
  }).catch(logNotificationFailure('scheduled-ride-expired'));
  return 'EXPIRED';
};

const startScheduledDispatch = async (rideId: string): Promise<void> => {
  const result = await startDispatchForRide(rideId);
  console.info(
    `[RideWorker] Ride ${rideId} dispatched through Part 14 to ${result.offeredDriverUserIds.length} driver(s)`,
  );
};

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
    if (
      job.attemptsMade > 0 &&
      ride.status === 'REQUESTED' &&
      ride.driverProfileId === null &&
      (await isRidePrepaid(prisma, rideId))
    ) {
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
        // Unpaid: it waits in REQUESTED, and the payment or the unpaid sweep moves it on.
        if (!(await isRidePrepaid(tx, rideId))) return true;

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
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;

    const nextRetry = (job.data.busyRetry ?? 0) + 1;
    const nextAt = now.getTime() + busyRetryDelayMs;
    if (nextRetry > maxBusyRetries || (deadline !== null && nextAt > deadline)) {
      return expireScheduledRide(expiring, 'CUSTOMER_BUSY_RETRIES_EXHAUSTED', now);
    }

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

  return 'SKIPPED_NOT_SCHEDULED';
}
